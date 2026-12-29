import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  canAdminManageAsrAccounts,
  canAdminManageAudioScripts,
  canUserRecordLiveAudio,
  formatDateKey,
  generateId,
  inferStoreAnchorRecords,
  matchStoreForRoom,
  type AsrAccountQuotas,
  type AsrEngineKind,
  type AsrRoutingConfig,
  type AudioChunkRecord,
  type AudioExplainingProductMeta,
  type AudioRecordingMode,
  type AudioScriptAnalysisJob,
  type AudioSessionStatus,
  type CloudUserPublic,
  type ConfigBundleImportMode,
  type ConfigBundleSectionKey,
} from '@douyin-assistant/shared';
import { analyzeAudioSessionWithLlm } from './audio-script-analysis.js';
import { AudioSessionsStore } from './audio-sessions-store.js';
import {
  AsrPoolExhaustedError,
  AsrPoolManager,
  AsrTransientError,
} from './asr-pool.js';
import type { CloudTokenClaims } from './auth.js';
import type { executeCloudChatCompletion } from './llm-executor.js';
import { CloudDataStore, toPublicUser } from './store.js';
import { validateWavBuffer } from './tencent-asr.js';

const MAX_AUDIO_CHUNK_JSON_BYTES = 6 * 1024 * 1024;
const MAX_AUDIO_CHUNK_WAV_BYTES = 5 * 1024 * 1024;
const MAX_AUDIO_ANALYSIS_JOBS = 100;
const BASE64_STRICT_RE = /^[A-Za-z0-9+/]+={0,2}$/;

export interface InFlightAudioChunkOutcome {
  status: number;
  body: Record<string, unknown>;
}

const fallbackInFlightAudioChunks = new Map<string, Promise<InFlightAudioChunkOutcome>>();

const VALID_RECORDING_MODES = new Set<AudioRecordingMode>([
  'own_review',
  'competitor_deconstruct',
]);

const VALID_FINISH_STATUSES = new Set<AudioSessionStatus>([
  'completed',
  'stopped_quota_exhausted',
  'stopped_silence',
  'stopped_max_duration',
  'failed',
]);

export interface AudioRoutesContext {
  req: IncomingMessage;
  res: ServerResponse;
  pathname: string;
  reqUrl: URL;
  store: CloudDataStore;
  asrPool: AsrPoolManager;
  audioSessionsStore: AudioSessionsStore;
  audioAnalysisJobs: Map<string, AudioScriptAnalysisJob>;
  inFlightAudioChunks?: Map<string, Promise<InFlightAudioChunkOutcome>>;
  audioChatExecutor?: typeof executeCloudChatCompletion;
  authenticateRequest: (
    req: IncomingMessage,
    res: ServerResponse,
    requireAdmin?: boolean,
    urlToken?: string | null,
  ) => { claims: CloudTokenClaims; freshToken?: string } | null;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  readJsonBody: <T>(req: IncomingMessage, limitBytes?: number) => Promise<T>;
  isPayloadTooLargeError: (err: unknown) => boolean;
  pushConfigToConnectedUsers: (options: {
    targetUserIds?: string[];
    sections?: ConfigBundleSectionKey[];
    mode: ConfigBundleImportMode;
    pushedBy: string;
    notice?: string;
  }) => number;
}

function decodeStrictWavBase64(rawBase64: unknown): Buffer | null {
  if (typeof rawBase64 !== 'string') return null;
  const stripped = rawBase64
    .trim()
    .replace(/^data:[^;]+;base64,/i, '')
    .replace(/\s+/g, '');
  if (!stripped || stripped.length % 4 !== 0 || !BASE64_STRICT_RE.test(stripped)) {
    return null;
  }
  return Buffer.from(stripped, 'base64');
}

function sanitizeExplainingProduct(raw: unknown): AudioExplainingProductMeta | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const linkNo = typeof obj.linkNo === 'string' ? obj.linkNo.trim().slice(0, 32) : '';
  const linkIndex =
    typeof obj.linkIndex === 'number' && Number.isFinite(obj.linkIndex) && obj.linkIndex > 0
      ? Math.round(obj.linkIndex)
      : undefined;
  const productId =
    typeof obj.productId === 'string' ? obj.productId.trim().slice(0, 80) : undefined;
  const title = typeof obj.title === 'string' ? obj.title.trim().slice(0, 160) : undefined;
  if (!linkNo && !title && !productId) return undefined;
  return {
    ...(linkIndex !== undefined ? { linkIndex } : {}),
    linkNo: linkNo || (linkIndex !== undefined ? `${linkIndex}号` : ''),
    ...(productId ? { productId } : {}),
    ...(title ? { title } : {}),
  };
}

function requireAudioRecorderUser(
  ctx: AudioRoutesContext,
): { claims: CloudTokenClaims; user: CloudUserPublic } | null {
  const auth = ctx.authenticateRequest(ctx.req, ctx.res, false);
  if (!auth) return null;
  const record = ctx.store.findUserById(auth.claims.sub);
  if (!record) {
    ctx.sendJson(ctx.res, 401, { ok: false, error: '用户不存在' });
    return null;
  }
  const user = toPublicUser(record);
  if (!canUserRecordLiveAudio(user)) {
    ctx.sendJson(ctx.res, 403, {
      ok: false,
      error: '当前账号未开通直播间音频录制权限，请联系管理员在账号管理中授权',
    });
    return null;
  }
  return { claims: auth.claims, user };
}

function requireAudioScriptAdmin(
  ctx: AudioRoutesContext,
): { claims: CloudTokenClaims; user: CloudUserPublic } | null {
  const auth = ctx.authenticateRequest(ctx.req, ctx.res, true);
  if (!auth) return null;
  const record = ctx.store.findUserById(auth.claims.sub);
  if (!record) {
    ctx.sendJson(ctx.res, 401, { ok: false, error: '用户不存在' });
    return null;
  }
  const user = toPublicUser(record);
  if (!canAdminManageAudioScripts(user)) {
    ctx.sendJson(ctx.res, 403, {
      ok: false,
      error: '当前管理员账号未开通“直播录音与话术复盘”权限，请联系超级管理员授权',
    });
    return null;
  }
  return { claims: auth.claims, user };
}

function requireAsrPoolAdmin(
  ctx: AudioRoutesContext,
): { claims: CloudTokenClaims; user: CloudUserPublic } | null {
  const auth = ctx.authenticateRequest(ctx.req, ctx.res, true);
  if (!auth) return null;
  const record = ctx.store.findUserById(auth.claims.sub);
  if (!record) {
    ctx.sendJson(ctx.res, 401, { ok: false, error: '用户不存在' });
    return null;
  }
  const user = toPublicUser(record);
  if (!canAdminManageAsrAccounts(user)) {
    ctx.sendJson(ctx.res, 403, {
      ok: false,
      error: '当前账号无权管理腾讯云 ASR 账号池（仅超级管理员或授权管理员可操作）',
    });
    return null;
  }
  return { claims: auth.claims, user };
}

async function handleClientAudioRoutes(ctx: AudioRoutesContext): Promise<boolean> {
  const { req, res, pathname, store, asrPool, audioSessionsStore, sendJson, readJsonBody } = ctx;
  const method = req.method || 'GET';

  if (pathname === '/api/client/audio/quota-summary' && method === 'GET') {
    if (!requireAudioRecorderUser(ctx)) return true;
    sendJson(res, 200, {
      ok: true,
      quotaSummary: asrPool.getClientQuotaSummary(),
    });
    return true;
  }

  if (pathname === '/api/client/audio/sessions' && method === 'POST') {
    const actor = requireAudioRecorderUser(ctx);
    if (!actor) return true;

    const quotaSummary = asrPool.getClientQuotaSummary();
    if (quotaSummary.status === 'exhausted') {
      sendJson(res, 429, {
        ok: false,
        code: 'ASR_POOL_EXHAUSTED',
        error: '腾讯云语音识别池本月可用额度已全部耗尽，请联系超级管理员扩容或等待次月重置',
        quotaSummary,
      });
      return true;
    }

    const body = await readJsonBody<{
      mode?: AudioRecordingMode;
      storeId?: string;
      storeName?: string;
      competitorLabel?: string;
      roomId?: string;
      roomTitle?: string;
      roomUrl?: string;
      startedAt?: number;
    }>(req);

    const mode: AudioRecordingMode = body.mode ?? 'own_review';
    if (!VALID_RECORDING_MODES.has(mode)) {
      sendJson(res, 400, { ok: false, error: '无效的录制模式 mode' });
      return true;
    }

    const roomId = String(body.roomId || '').trim().slice(0, 120) || 'unknown-room';
    const roomTitle = String(body.roomTitle || '').trim().slice(0, 160) || '抖音直播间';
    const roomUrl =
      typeof body.roomUrl === 'string' && body.roomUrl.trim()
        ? body.roomUrl.trim().slice(0, 500)
        : undefined;
    const competitorLabel =
      typeof body.competitorLabel === 'string' && body.competitorLabel.trim()
        ? body.competitorLabel.trim().slice(0, 120)
        : undefined;

    const teamStores = store.getTeamRawState().state.stores || [];
    const requestedStoreId = typeof body.storeId === 'string' ? body.storeId.trim() : '';
    const matchedRoomStore = matchStoreForRoom(teamStores, {
      roomId,
      roomTitle,
      url: roomUrl || '',
    })?.store;
    const resolvedStore =
      (requestedStoreId ? teamStores.find((s) => s.id === requestedStoreId) : undefined) ||
      (mode === 'own_review'
        ? matchedRoomStore ||
          (actor.user.boundStoreId
            ? teamStores.find((s) => s.id === actor.user.boundStoreId)
            : undefined)
        : undefined);

    const storeId = resolvedStore?.id || (requestedStoreId || undefined);
    const storeName =
      resolvedStore?.name ||
      (typeof body.storeName === 'string' && body.storeName.trim()
        ? body.storeName.trim().slice(0, 120)
        : undefined);

    const session = audioSessionsStore.createSession({
      mode,
      createdByUserId: actor.user.id,
      createdByName: actor.user.displayName,
      storeId,
      storeName,
      competitorLabel,
      roomId,
      roomTitle,
      roomUrl,
      startedAt:
        typeof body.startedAt === 'number' && Number.isFinite(body.startedAt)
          ? body.startedAt
          : undefined,
    });

    sendJson(res, 200, {
      ok: true,
      session,
      quotaSummary,
    });
    return true;
  }

  const chunkMatch = pathname.match(/^\/api\/client\/audio\/sessions\/([^/]+)\/chunks$/);
  if (chunkMatch && method === 'POST') {
    const actor = requireAudioRecorderUser(ctx);
    if (!actor) return true;

    let sessionId: string;
    try {
      sessionId = decodeURIComponent(chunkMatch[1]).trim();
    } catch {
      sendJson(res, 400, { ok: false, error: '无效的录音会话 ID' });
      return true;
    }
    if (!sessionId) {
      sendJson(res, 400, { ok: false, error: '缺少录音会话 ID' });
      return true;
    }

    const session = audioSessionsStore.getSession(sessionId);
    if (!session) {
      sendJson(res, 404, { ok: false, error: '录音会话不存在' });
      return true;
    }
    if (session.createdByUserId !== actor.user.id && actor.user.role !== 'admin') {
      sendJson(res, 403, { ok: false, error: '无权向他人录音会话上传音频切片' });
      return true;
    }
    if (session.status !== 'recording') {
      sendJson(res, 409, {
        ok: false,
        error: `录音会话已结束（状态：${session.status}），无法继续上传切片`,
      });
      return true;
    }

    let body: {
      chunkIndex?: number;
      startOffsetSec?: number;
      endOffsetSec?: number;
      durationSec?: number;
      wavBase64?: string;
      explainingProduct?: unknown;
    };
    try {
      body = await readJsonBody(req, MAX_AUDIO_CHUNK_JSON_BYTES);
    } catch (err) {
      if (ctx.isPayloadTooLargeError(err)) {
        sendJson(res, 413, { ok: false, error: '音频切片请求体过大（上限 6MB）' });
        return true;
      }
      sendJson(res, 400, { ok: false, error: '音频切片请求体不是合法 JSON' });
      return true;
    }

    if (
      typeof body.chunkIndex !== 'number' ||
      !Number.isInteger(body.chunkIndex) ||
      body.chunkIndex < 0
    ) {
      sendJson(res, 400, { ok: false, error: '缺少有效的 chunkIndex（须为非负整数）' });
      return true;
    }

    const chunkIndex = body.chunkIndex;
    const existingChunk = session.chunks.find(
      (c) => c.chunkIndex === chunkIndex && c.status !== 'failed',
    );
    if (existingChunk) {
      sendJson(res, 200, {
        ok: true,
        chunk: existingChunk,
        deduplicated: true,
        quotaSummary: asrPool.getClientQuotaSummary(),
      });
      return true;
    }

    const inFlightMap = ctx.inFlightAudioChunks ?? fallbackInFlightAudioChunks;
    const chunkKey = `${session.id}:${chunkIndex}`;
    const existingInFlight = inFlightMap.get(chunkKey);
    if (existingInFlight) {
      const shared = await existingInFlight;
      sendJson(
        res,
        shared.status,
        shared.status === 200 ? { ...shared.body, deduplicated: true } : shared.body,
      );
      return true;
    }

    const maxSessionDurationMin = asrPool.getRoutingConfig().maxSessionDurationMin;
    const maxSessionDurationSec = maxSessionDurationMin * 60;
    if (session.totalDurationSec >= maxSessionDurationSec) {
      const finished = audioSessionsStore.finishSession(
        session.id,
        'stopped_max_duration',
        `已达到单场最长录屏上限（${maxSessionDurationMin} 分钟），服务端自动结束录制`,
      );
      sendJson(res, 409, {
        ok: false,
        code: 'MAX_SESSION_DURATION_REACHED',
        error: `已达到单场最长录屏上限（${maxSessionDurationMin} 分钟），录音已自动结束`,
        session: finished,
        quotaSummary: asrPool.getClientQuotaSummary(),
      });
      return true;
    }

    const wavBuffer = decodeStrictWavBase64(body.wavBase64);
    if (!wavBuffer) {
      sendJson(res, 400, { ok: false, error: 'wavBase64 格式无效或为空' });
      return true;
    }

    const wavCheck = validateWavBuffer(wavBuffer, MAX_AUDIO_CHUNK_WAV_BYTES);
    if (!wavCheck.ok) {
      sendJson(res, 400, { ok: false, error: wavCheck.error });
      return true;
    }

    const workPromise: Promise<InFlightAudioChunkOutcome> = (async () => {
      try {
        const asrResult = await asrPool.transcribeWithFailover(wavBuffer, {
          sessionId: session.id,
          userId: actor.user.id,
          displayName: actor.user.displayName,
          mode: session.mode,
          chunkIndex,
        });

        const latestSession = audioSessionsStore.getSession(session.id);
        if (!latestSession) {
          return { status: 404, body: { ok: false, error: '录音会话不存在或已被删除' } };
        }
        const finishedAtTs = latestSession.endedAt ?? latestSession.updatedAt;
        const withinCompletionGraceWindow =
          latestSession.status === 'completed' &&
          typeof finishedAtTs === 'number' &&
          Date.now() - finishedAtTs <= 30_000;
        if (latestSession.status !== 'recording' && !withinCompletionGraceWindow) {
          return { status: 409, body: { ok: false, error: '录音会话已结束，无法追加切片' } };
        }

        const startOffsetSec =
          typeof body.startOffsetSec === 'number' &&
          Number.isFinite(body.startOffsetSec) &&
          body.startOffsetSec >= 0
            ? body.startOffsetSec
            : 0;
        const durationSec =
          typeof body.durationSec === 'number' &&
          Number.isFinite(body.durationSec) &&
          body.durationSec > 0
            ? body.durationSec
            : asrResult.audioDurationSec || wavCheck.durationSec;
        const endOffsetSec =
          typeof body.endOffsetSec === 'number' &&
          Number.isFinite(body.endOffsetSec) &&
          body.endOffsetSec >= startOffsetSec
            ? body.endOffsetSec
            : Number((startOffsetSec + durationSec).toFixed(3));
        const explainingProduct = sanitizeExplainingProduct(body.explainingProduct);

        const chunk: AudioChunkRecord = {
          chunkIndex,
          startOffsetSec,
          endOffsetSec,
          durationSec,
          transcriptText: asrResult.text,
          ...(explainingProduct ? { explainingProduct } : {}),
          asrAccountId: asrResult.accountId,
          asrAccountName: asrResult.accountName,
          asrEngine: asrResult.engine,
          failoverCount: asrResult.failoverCount,
          ...(asrResult.failoverReason ? { failoverReason: asrResult.failoverReason } : {}),
          latencyMs: asrResult.latencyMs,
          status: 'transcribed',
          createdAt: Date.now(),
        };

        const updatedSession = audioSessionsStore.appendChunk(session.id, chunk);
        if (!updatedSession) {
          return { status: 404, body: { ok: false, error: '录音会话不存在或已被删除' } };
        }
        return {
          status: 200,
          body: {
            ok: true,
            chunk,
            quotaSummary: asrPool.getClientQuotaSummary(),
          },
        };
      } catch (err) {
        if (err instanceof AsrPoolExhaustedError) {
          return {
            status: 429,
            body: {
              ok: false,
              code: err.code,
              error: err.message,
              quotaSummary: asrPool.getClientQuotaSummary(),
            },
          };
        }
        if (err instanceof AsrTransientError) {
          return {
            status: 503,
            body: {
              ok: false,
              code: err.code,
              error: err.message,
            },
          };
        }
        return {
          status: 500,
          body: {
            ok: false,
            error: err instanceof Error ? err.message : '音频识别失败',
          },
        };
      }
    })();

    inFlightMap.set(chunkKey, workPromise);
    try {
      const outcome = await workPromise;
      sendJson(res, outcome.status, outcome.body);
    } finally {
      if (inFlightMap.get(chunkKey) === workPromise) {
        inFlightMap.delete(chunkKey);
      }
    }
    return true;
  }

  const finishMatch = pathname.match(/^\/api\/client\/audio\/sessions\/([^/]+)\/finish$/);
  if (finishMatch && method === 'POST') {
    const actor = requireAudioRecorderUser(ctx);
    if (!actor) return true;

    const sessionId = decodeURIComponent(finishMatch[1]);
    const session = audioSessionsStore.getSession(sessionId);
    if (!session) {
      sendJson(res, 404, { ok: false, error: '录音会话不存在' });
      return true;
    }
    if (session.createdByUserId !== actor.user.id && actor.user.role !== 'admin') {
      sendJson(res, 403, { ok: false, error: '无权结束他人录音会话' });
      return true;
    }

    const body = await readJsonBody<{
      status?: AudioSessionStatus;
      stopReason?: string;
      note?: string;
    }>(req);

    const status: AudioSessionStatus =
      body.status && VALID_FINISH_STATUSES.has(body.status) ? body.status : 'completed';
    const note =
      typeof body.stopReason === 'string'
        ? body.stopReason.trim().slice(0, 200)
        : typeof body.note === 'string'
          ? body.note.trim().slice(0, 200)
          : undefined;

    const finished = audioSessionsStore.finishSession(session.id, status, note);
    sendJson(res, 200, {
      ok: true,
      session: finished,
      quotaSummary: asrPool.getClientQuotaSummary(),
    });
    return true;
  }

  return false;
}

async function handleAdminAudioRoutes(ctx: AudioRoutesContext): Promise<boolean> {
  const {
    req,
    res,
    pathname,
    reqUrl,
    store,
    audioSessionsStore,
    audioAnalysisJobs,
    audioChatExecutor,
    sendJson,
    readJsonBody,
    pushConfigToConnectedUsers,
  } = ctx;
  const method = req.method || 'GET';

  if (pathname === '/api/admin/audio/sessions' && method === 'GET') {
    if (!requireAudioScriptAdmin(ctx)) return true;
    const rawMode = reqUrl.searchParams.get('mode') || undefined;
    const mode =
      rawMode && VALID_RECORDING_MODES.has(rawMode as AudioRecordingMode)
        ? (rawMode as AudioRecordingMode)
        : undefined;
    const storeId = reqUrl.searchParams.get('storeId') || undefined;
    const userId = reqUrl.searchParams.get('userId') || undefined;
    const date = reqUrl.searchParams.get('date') || undefined;
    sendJson(res, 200, {
      ok: true,
      sessions: audioSessionsStore.listSessions({ mode, storeId, userId, date }),
    });
    return true;
  }

  const sessionMatch = pathname.match(/^\/api\/admin\/audio\/sessions\/([^/]+)$/);
  if (sessionMatch && method === 'GET') {
    if (!requireAudioScriptAdmin(ctx)) return true;
    const session = audioSessionsStore.getSession(decodeURIComponent(sessionMatch[1]));
    if (!session) {
      sendJson(res, 404, { ok: false, error: '录音会话不存在' });
      return true;
    }
    sendJson(res, 200, { ok: true, session });
    return true;
  }

  if (sessionMatch && method === 'DELETE') {
    if (!requireAudioScriptAdmin(ctx)) return true;
    const deleted = audioSessionsStore.deleteSession(decodeURIComponent(sessionMatch[1]));
    if (!deleted) {
      sendJson(res, 404, { ok: false, error: '录音会话不存在' });
      return true;
    }
    sendJson(res, 200, { ok: true });
    return true;
  }

  const editChunkMatch = pathname.match(
    /^\/api\/admin\/audio\/sessions\/([^/]+)\/chunks\/(\d+)$/,
  );
  if (editChunkMatch && method === 'PATCH') {
    if (!requireAudioScriptAdmin(ctx)) return true;
    const sessionId = decodeURIComponent(editChunkMatch[1]);
    const chunkIndex = Number(editChunkMatch[2]);
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0) {
      sendJson(res, 400, { ok: false, error: '无效的片段序号' });
      return true;
    }
    const body = await readJsonBody<{ editedText?: string }>(req);
    if (typeof body.editedText !== 'string') {
      sendJson(res, 400, { ok: false, error: 'editedText 必须是字符串' });
      return true;
    }
    const updated = audioSessionsStore.updateChunkText(sessionId, chunkIndex, body.editedText);
    if (!updated) {
      sendJson(res, 404, { ok: false, error: '录音会话或片段不存在' });
      return true;
    }
    sendJson(res, 200, { ok: true, session: updated });
    return true;
  }

  if (pathname === '/api/admin/audio/analyses' && method === 'GET') {
    if (!requireAudioScriptAdmin(ctx)) return true;
    const sessionId = reqUrl.searchParams.get('sessionId') || undefined;
    sendJson(res, 200, {
      ok: true,
      analyses: audioSessionsStore.listAnalyses(sessionId),
    });
    return true;
  }

  const analysisMatch = pathname.match(/^\/api\/admin\/audio\/analyses\/([^/]+)$/);
  if (analysisMatch && method === 'DELETE') {
    if (!requireAudioScriptAdmin(ctx)) return true;
    const deleted = audioSessionsStore.deleteAnalysis(decodeURIComponent(analysisMatch[1]));
    if (!deleted) {
      sendJson(res, 404, { ok: false, error: '分析报告不存在' });
      return true;
    }
    sendJson(res, 200, { ok: true });
    return true;
  }

  const applyMatch = pathname.match(
    /^\/api\/admin\/audio\/analyses\/([^/]+)\/apply-to-library$/,
  );
  if (applyMatch && method === 'POST') {
    const actor = requireAudioScriptAdmin(ctx);
    if (!actor) return true;

    const analysisId = decodeURIComponent(applyMatch[1]);
    const analysis = audioSessionsStore.getAnalysis(analysisId);
    if (!analysis) {
      sendJson(res, 404, { ok: false, error: '话术分析报告不存在' });
      return true;
    }

    const body = await readJsonBody<{
      storeId?: string;
      faqIndexes?: unknown;
      shortcutIndexes?: unknown;
      pushToClients?: boolean;
    }>(req);

    if (
      (body.faqIndexes !== undefined && !Array.isArray(body.faqIndexes)) ||
      (body.shortcutIndexes !== undefined && !Array.isArray(body.shortcutIndexes))
    ) {
      sendJson(res, 400, {
        ok: false,
        error: 'faqIndexes / shortcutIndexes 必须为数组',
      });
      return true;
    }

    const applied = store.applyAudioSuggestionsToStore(
      {
        analysis,
        storeId: body.storeId,
        faqIndexes: Array.isArray(body.faqIndexes) ? (body.faqIndexes as number[]) : undefined,
        shortcutIndexes: Array.isArray(body.shortcutIndexes)
          ? (body.shortcutIndexes as number[])
          : undefined,
      },
      actor.user.displayName || actor.user.username,
    );

    if (!applied.ok) {
      sendJson(res, 404, { ok: false, error: applied.error || '写入店铺知识库失败' });
      return true;
    }

    let updatedAnalysis = analysis;
    if (applied.addedFaqs.length > 0 || applied.addedShortcuts.length > 0) {
      updatedAnalysis = {
        ...analysis,
        appliedAt: Date.now(),
        appliedBy: `${actor.user.displayName || actor.user.username}（FAQ ${applied.addedFaqs.length} 条 / 快捷话术 ${applied.addedShortcuts.length} 条）`,
      };
      audioSessionsStore.saveAnalysis(updatedAnalysis);
    }

    let pushedClients = 0;
    if (
      (applied.addedFaqs.length > 0 || applied.addedShortcuts.length > 0) &&
      body.pushToClients !== false
    ) {
      pushedClients = pushConfigToConnectedUsers({
        sections: ['faqs', 'scripts', 'stores'],
        mode: 'merge',
        pushedBy: actor.user.displayName || actor.user.username,
        notice: `管理员从直播话术复盘新增了 ${applied.addedFaqs.length} 条 FAQ、${applied.addedShortcuts.length} 条快捷话术`,
      });
    }

    sendJson(res, 200, {
      ok: true,
      targetStoreId: applied.targetStoreId,
      targetStoreName: applied.targetStoreName,
      addedFaqs: applied.addedFaqs,
      addedShortcuts: applied.addedShortcuts,
      addedFaqCount: applied.addedFaqs.length,
      addedShortcutCount: applied.addedShortcuts.length,
      skippedBlockedCount: applied.skippedBlockedCount,
      skippedDuplicateCount: applied.skippedDuplicateCount,
      configVersion: applied.configVersion,
      pushedClients,
      analysis: updatedAnalysis,
    });
    return true;
  }

  if (pathname === '/api/admin/audio/analyze-jobs' && method === 'GET') {
    if (!requireAudioScriptAdmin(ctx)) return true;
    const sessionId = reqUrl.searchParams.get('sessionId') || undefined;
    const jobs = [...audioAnalysisJobs.values()]
      .filter((job) => !sessionId || job.sessionId === sessionId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 20);
    sendJson(res, 200, { ok: true, jobs });
    return true;
  }

  if (pathname === '/api/admin/audio/analyze-jobs' && method === 'POST') {
    const actor = requireAudioScriptAdmin(ctx);
    if (!actor) return true;

    const body = await readJsonBody<{
      sessionId?: string;
      targetStoreId?: string;
      targetProductIds?: string[];
      selectedChunkIndexes?: number[];
      llmProfileId?: string;
    }>(req);

    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
    if (!sessionId) {
      sendJson(res, 400, { ok: false, error: '缺少 sessionId 参数' });
      return true;
    }
    const session = audioSessionsStore.getSession(sessionId);
    if (!session) {
      sendJson(res, 404, { ok: false, error: '录音会话不存在' });
      return true;
    }

    const teamState = store.getTeamRawState().state;
    const requestedStoreId =
      typeof body.targetStoreId === 'string' ? body.targetStoreId.trim() : '';
    if (requestedStoreId && !teamState.stores.some((s) => s.id === requestedStoreId)) {
      sendJson(res, 404, { ok: false, error: '目标店铺不存在' });
      return true;
    }
    const targetStoreId = requestedStoreId || session.storeId || teamState.activeStoreId;

    const existingRunning = [...audioAnalysisJobs.values()].find(
      (existing) => existing.status === 'running' && existing.sessionId === session.id,
    );
    if (existingRunning) {
      sendJson(res, 202, { ok: true, job: { ...existingRunning }, deduplicated: true });
      return true;
    }

    const now = Date.now();
    for (const [id, existing] of audioAnalysisJobs.entries()) {
      if (existing.status !== 'running' && now - existing.createdAt > 60 * 60_000) {
        audioAnalysisJobs.delete(id);
      }
    }
    if (audioAnalysisJobs.size >= MAX_AUDIO_ANALYSIS_JOBS) {
      const finishedOldest = [...audioAnalysisJobs.entries()]
        .filter(([, existing]) => existing.status !== 'running')
        .sort((a, b) => a[1].createdAt - b[1].createdAt);
      while (audioAnalysisJobs.size >= MAX_AUDIO_ANALYSIS_JOBS && finishedOldest.length > 0) {
        const [oldestId] = finishedOldest.shift()!;
        audioAnalysisJobs.delete(oldestId);
      }
    }

    const job: AudioScriptAnalysisJob = {
      id: generateId('audjob'),
      sessionId: session.id,
      mode: session.mode,
      status: 'running',
      progress: 5,
      stage: '话术分析任务已创建',
      createdAt: now,
      updatedAt: now,
    };
    audioAnalysisJobs.set(job.id, job);
    sendJson(res, 202, { ok: true, job: { ...job } });

    void (async () => {
      try {
        job.progress = 10;
        job.stage = '正在整理录音逐字稿与店铺上下文';
        job.updatedAt = Date.now();

        const sessionDate = formatDateKey(session.startedAt);
        const topics =
          session.mode === 'own_review'
            ? inferStoreAnchorRecords(
                store.queryTopicRecords({ date: sessionDate, storeId: targetStoreId }),
                store.getWarmupFilterContext(),
              )
            : undefined;
        const liveProducts =
          session.mode === 'own_review'
            ? store.queryLiveProducts({ date: sessionDate, storeId: targetStoreId })
            : undefined;

        const analysis = await analyzeAudioSessionWithLlm({
          session,
          state: store.getTeamRawState().state,
          targetStoreId,
          targetProductIds: Array.isArray(body.targetProductIds)
            ? body.targetProductIds
            : undefined,
          selectedChunkIndexes: Array.isArray(body.selectedChunkIndexes)
            ? body.selectedChunkIndexes
            : undefined,
          llmProfileId:
            typeof body.llmProfileId === 'string' && body.llmProfileId.trim()
              ? body.llmProfileId.trim()
              : undefined,
          topics,
          liveProducts,
          createdBy: actor.user.displayName || actor.user.username,
          chatExecutor: audioChatExecutor,
          onProgress: (progress, stage) => {
            job.progress = Math.max(job.progress, Math.min(99, progress));
            job.stage = stage;
            job.updatedAt = Date.now();
          },
        });

        audioSessionsStore.saveAnalysis(analysis);
        job.status = 'success';
        job.progress = 100;
        job.stage = '话术分析完成';
        job.result = analysis;
        job.updatedAt = Date.now();
        job.finishedAt = job.updatedAt;
      } catch (err) {
        job.status = 'failed';
        job.stage = '话术分析失败';
        job.error = err instanceof Error ? err.message : String(err);
        job.updatedAt = Date.now();
        job.finishedAt = job.updatedAt;
      }
    })();

    return true;
  }

  const jobMatch = pathname.match(/^\/api\/admin\/audio\/analyze-jobs\/([^/]+)$/);
  if (jobMatch && method === 'GET') {
    if (!requireAudioScriptAdmin(ctx)) return true;
    const job = audioAnalysisJobs.get(decodeURIComponent(jobMatch[1]));
    if (!job) {
      sendJson(res, 404, { ok: false, error: '分析任务不存在或服务端已重启' });
      return true;
    }
    sendJson(res, 200, { ok: true, job });
    return true;
  }

  return false;
}

async function handleAdminAsrRoutes(ctx: AudioRoutesContext): Promise<boolean> {
  const { req, res, pathname, reqUrl, asrPool, sendJson, readJsonBody } = ctx;
  const method = req.method || 'GET';

  if (pathname === '/api/admin/asr/overview' && method === 'GET') {
    if (!requireAsrPoolAdmin(ctx)) return true;
    const limitRaw = Number(reqUrl.searchParams.get('limit') || 50);
    const limit = Number.isFinite(limitRaw)
      ? Math.max(1, Math.min(200, Math.round(limitRaw)))
      : 50;
    sendJson(res, 200, {
      ok: true,
      overview: asrPool.getOverview(limit),
    });
    return true;
  }

  if (pathname === '/api/admin/asr/accounts' && method === 'POST') {
    if (!requireAsrPoolAdmin(ctx)) return true;
    const body = await readJsonBody<{
      name?: string;
      appId?: string;
      secretId?: string;
      secretKey?: string;
      priority?: number;
      enabled?: boolean;
      engines?: { flash: boolean; recFile: boolean };
      quotas?: Partial<AsrAccountQuotas>;
      notes?: string;
    }>(req);

    const created = asrPool.createAccount({
      name: String(body.name || ''),
      appId: String(body.appId || ''),
      secretId: String(body.secretId || ''),
      secretKey: String(body.secretKey || ''),
      priority: body.priority,
      enabled: body.enabled,
      engines: body.engines,
      quotas: body.quotas,
      notes: body.notes,
    });
    if (!created.ok) {
      sendJson(res, 400, created);
      return true;
    }
    sendJson(res, 200, {
      ok: true,
      account: created.account,
      overview: asrPool.getOverview(),
    });
    return true;
  }

  const accountMatch = pathname.match(/^\/api\/admin\/asr\/accounts\/([^/]+)$/);
  if (accountMatch && method === 'PUT') {
    if (!requireAsrPoolAdmin(ctx)) return true;
    const accountId = decodeURIComponent(accountMatch[1]);
    const body = await readJsonBody<{
      name?: string;
      appId?: string;
      secretId?: string;
      secretKey?: string;
      priority?: number;
      enabled?: boolean;
      engines?: { flash: boolean; recFile: boolean };
      quotas?: Partial<AsrAccountQuotas>;
      notes?: string;
    }>(req);
    const updated = asrPool.updateAccount(accountId, body);
    if (!updated.ok) {
      sendJson(res, updated.error.includes('不存在') ? 404 : 400, updated);
      return true;
    }
    sendJson(res, 200, {
      ok: true,
      account: updated.account,
      overview: asrPool.getOverview(),
    });
    return true;
  }

  if (accountMatch && method === 'DELETE') {
    if (!requireAsrPoolAdmin(ctx)) return true;
    const deleted = asrPool.deleteAccount(decodeURIComponent(accountMatch[1]));
    if (!deleted.ok) {
      sendJson(res, 404, deleted);
      return true;
    }
    sendJson(res, 200, {
      ok: true,
      overview: asrPool.getOverview(),
    });
    return true;
  }

  const calibrateMatch = pathname.match(/^\/api\/admin\/asr\/accounts\/([^/]+)\/calibrate$/);
  if (calibrateMatch && method === 'POST') {
    if (!requireAsrPoolAdmin(ctx)) return true;
    const accountId = decodeURIComponent(calibrateMatch[1]);
    const body = await readJsonBody<{
      flashManualOffsetSec?: number;
      recFileManualOffsetSec?: number;
      flashExtraPackSec?: number;
      recFileExtraPackSec?: number;
      resetExhausted?: boolean;
      resetAuthError?: boolean;
    }>(req);
    const calibrated = asrPool.calibrateAccount(accountId, body);
    if (!calibrated.ok) {
      sendJson(res, 404, calibrated);
      return true;
    }
    sendJson(res, 200, {
      ok: true,
      account: calibrated.account,
      overview: asrPool.getOverview(),
    });
    return true;
  }

  const testMatch = pathname.match(/^\/api\/admin\/asr\/accounts\/([^/]+)\/test$/);
  if (testMatch && method === 'POST') {
    if (!requireAsrPoolAdmin(ctx)) return true;
    const accountId = decodeURIComponent(testMatch[1]);
    const body = await readJsonBody<{ engine?: AsrEngineKind }>(req);
    const engine: AsrEngineKind | undefined =
      body.engine === 'flash' || body.engine === 'rec_file' ? body.engine : undefined;
    const result = await asrPool.testAccount(accountId, engine);
    if (result.errorCode === 'ACCOUNT_NOT_FOUND') {
      sendJson(res, 404, { ok: false, error: result.errorMessage || 'ASR 账号不存在', result });
      return true;
    }
    sendJson(res, 200, {
      ok: true,
      result,
      overview: asrPool.getOverview(),
    });
    return true;
  }

  if (pathname === '/api/admin/asr/routing' && method === 'PUT') {
    if (!requireAsrPoolAdmin(ctx)) return true;
    const body = await readJsonBody<Partial<AsrRoutingConfig>>(req);
    const routing = asrPool.updateRoutingConfig(body);
    sendJson(res, 200, {
      ok: true,
      routing,
      overview: asrPool.getOverview(),
    });
    return true;
  }

  return false;
}

export async function handleAudioAndAsrRoutes(ctx: AudioRoutesContext): Promise<boolean> {
  if (ctx.pathname.startsWith('/api/client/audio/')) {
    return handleClientAudioRoutes(ctx);
  }
  if (ctx.pathname.startsWith('/api/admin/audio/')) {
    return handleAdminAudioRoutes(ctx);
  }
  if (ctx.pathname.startsWith('/api/admin/asr/')) {
    return handleAdminAsrRoutes(ctx);
  }
  return false;
}
