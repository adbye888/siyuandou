import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type {
  AsrAccountPublic,
  AsrPoolOverview,
  AudioScriptAnalysisJob,
  AudioScriptAnalysisResult,
  AudioSessionRecord,
  AudioSessionSummary,
  ClientAudioQuotaSummary,
  CloudUserPublic,
  CloudWsServerMessage,
} from '@douyin-assistant/shared';
import type { AsrExecutorFn } from './asr-pool.js';
import { AudioSessionsStore } from './audio-sessions-store.js';
import { createCloudServer } from './index.js';
import { generateSilentWav16k } from './tencent-asr.js';

const cleanupDirs: string[] = [];

afterEach(() => {
  for (const dir of cleanupDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

interface HttpResult<T> {
  status: number;
  body: T;
  rawText: string;
}

async function apiRequest<T>(
  url: string,
  options: RequestInit & { token?: string } = {},
): Promise<HttpResult<T>> {
  const { token, ...init } = options;
  const resp = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers || {}),
    },
  });
  const rawText = await resp.text();
  return {
    status: resp.status,
    body: JSON.parse(rawText) as T,
    rawText,
  };
}

function collectFilesRecursive(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursive(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

async function connectWs(url: string): Promise<{
  ws: WebSocket;
  messages: CloudWsServerMessage[];
  waitForMessage: (
    predicate: (msg: CloudWsServerMessage) => boolean,
    timeoutMs?: number,
  ) => Promise<CloudWsServerMessage>;
}> {
  const ws = new WebSocket(url);
  const messages: CloudWsServerMessage[] = [];
  const waiters: Array<{
    predicate: (msg: CloudWsServerMessage) => boolean;
    resolve: (msg: CloudWsServerMessage) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  ws.on('message', (raw) => {
    const parsed = JSON.parse(String(raw)) as CloudWsServerMessage;
    messages.push(parsed);
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      const w = waiters[i];
      if (w.predicate(parsed)) {
        clearTimeout(w.timer);
        waiters.splice(i, 1);
        w.resolve(parsed);
      }
    }
  });

  await new Promise<void>((resolveOpen, rejectOpen) => {
    ws.once('open', () => resolveOpen());
    ws.once('error', (err) => rejectOpen(err));
  });

  const waitForMessage = (
    predicate: (msg: CloudWsServerMessage) => boolean,
    timeoutMs = 3000,
  ) => {
    const existing = messages.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise<CloudWsServerMessage>((resolveMsg, rejectMsg) => {
      const timer = setTimeout(() => {
        const idx = waiters.findIndex((w) => w.resolve === resolveMsg);
        if (idx >= 0) waiters.splice(idx, 1);
        rejectMsg(new Error(`Timed out waiting for WS message (${timeoutMs}ms)`));
      }, timeoutMs);
      waiters.push({ predicate, resolve: resolveMsg, reject: rejectMsg, timer });
    });
  };

  return { ws, messages, waitForMessage };
}

describe('cloud-server RBAC audio recording, ASR pool, and script studio API', () => {
  it('enforces RBAC, syncs permissions via WS, transcribes in-memory WAV chunks, handles 503/429, and re-checks forbidden phrases on apply-to-library', async () => {
    const tempRoot = mkdtempSync(resolve(tmpdir(), 'jjzl-audio-api-'));
    cleanupDirs.push(tempRoot);
    const dataDir = resolve(tempRoot, 'cloud-data');

    let asrCalls = 0;
    let asrMode: 'ok' | 'transient' | 'quota_exhausted' = 'ok';
    const asrExecutor: AsrExecutorFn = async (engine) => {
      asrCalls += 1;
      if (asrMode === 'transient') {
        return {
          ok: false,
          engine,
          errorClass: 'rate_limited',
          errorCode: 'RequestLimitExceeded',
          errorMessage: '并发限流，请稍后再试',
          latencyMs: 12,
        };
      }
      if (asrMode === 'quota_exhausted') {
        return {
          ok: false,
          engine,
          errorClass: 'quota_exhausted',
          errorCode: 'FailedOperation.UserQuotaExhausted',
          errorMessage: '本月免费额度已用完',
          latencyMs: 15,
        };
      }
      return {
        ok: true,
        engine,
        text: '实木衣帽架承重200斤，今天拍下全国包邮。',
        audioDurationSec: 1,
        latencyMs: 18,
      };
    };

    const audioChatExecutor = async () => ({
      ok: true,
      status: 200,
      latencyMs: 25,
      thinkingEnabled: false,
      streamed: false,
      url: 'http://mock-llm/v1/chat/completions',
      finishReason: 'stop',
      rawText: JSON.stringify({
        summary: '主播卖点突出，可补充材质对比与售后打消顾虑话术。',
        structureBreakdown: [
          {
            stage: '痛点承接',
            originalExcerpt: '实木衣帽架承重200斤',
            technique: '数字量化承重',
            strengthOrIssue: '直观可信，可衔接尺寸提示',
          },
        ],
        diagnosis: [
          {
            category: '成交转化',
            title: '缺少尺码对照引导',
            detail: '说完承重后可直接给出玄关宽度适配建议。',
          },
        ],
        rewrittenScripts: [
          {
            title: '承重与玄关适配话术',
            productLinkNo: '1号',
            productName: '胡桃木衣帽架',
            scenarioTag: '承重痛点',
            durationHint: '25秒',
            scriptBody: '整根北美黑胡桃实木主杆，挂冬装厚大衣稳稳不晃。',
          },
        ],
        suggestedFaqs: [
          {
            category: '材质承重',
            question: '冬装大衣能挂多少件',
            keywords: ['承重', '大衣', '多少件'],
            answer: '加粗实木挂杆日常挂十几件厚冬装大衣都没问题，底座加厚不晃。',
          },
          {
            category: '违禁测试',
            question: '是不是最低价',
            keywords: ['最低价', '退款'],
            answer: '放心拍，不满意包退全款还送延保。',
          },
        ],
        suggestedShortcuts: [
          {
            category: '物流售后',
            title: '实木包邮发货说明',
            content: '顺丰包邮发出，收到有破损免费补发配件。',
          },
          {
            category: '违禁测试',
            title: '违规退款承诺',
            content: '拍下不满意直接包退全款，无理由退。',
          },
        ],
      }),
    });

    const app = createCloudServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      adminDistDir: resolve(tempRoot, 'admin-dist'),
      extensionDistDir: resolve(tempRoot, 'extension-dist'),
      jwtSecret: 'audio-api-test-secret-key-123456',
      adminPassword: 'super-admin-pass',
      asrExecutor,
      audioChatExecutor,
    });
    const { port } = await app.start();
    const base = `http://127.0.0.1:${port}`;
    const wsBase = `ws://127.0.0.1:${port}`;

    try {
      // 1. Login super-admin and create normal admin + operator
      const superLogin = await apiRequest<{ ok: boolean; token: string; user: CloudUserPublic }>(
        `${base}/api/auth/login`,
        {
          method: 'POST',
          body: JSON.stringify({ username: 'admin', password: 'super-admin-pass' }),
        },
      );
      expect(superLogin.status).toBe(200);
      expect(superLogin.body.user.isSuperAdmin).toBe(true);
      expect(superLogin.body.user.featurePermissions?.canRecordLiveAudio).toBe(true);
      expect(superLogin.body.user.featurePermissions?.canAutoSendAiReply).toBe(true);
      const superToken = superLogin.body.token;

      const normalAdminRes = await apiRequest<{ ok: boolean; user: CloudUserPublic }>(
        `${base}/api/admin/users`,
        {
          method: 'POST',
          token: superToken,
          body: JSON.stringify({
            username: 'ops_manager',
            password: 'manager-pass',
            displayName: '运营主管',
            role: 'admin',
            adminPermissions: {
              canManageAudioScripts: true,
              canManageAsrAccounts: false,
            },
          }),
        },
      );
      expect(normalAdminRes.status).toBe(200);
      expect(normalAdminRes.body.user.adminPermissions?.canManageAsrAccounts).toBe(false);
      expect(normalAdminRes.body.user.adminPermissions?.canManageAudioScripts).toBe(true);
      expect(normalAdminRes.body.user.featurePermissions?.canAutoSendAiReply).toBe(true);

      const opRes = await apiRequest<{ ok: boolean; user: CloudUserPublic }>(
        `${base}/api/admin/users`,
        {
          method: 'POST',
          token: superToken,
          body: JSON.stringify({
            username: 'anchor_op',
            password: 'op-pass-123',
            displayName: '中控小王',
            role: 'operator',
          }),
        },
      );
      expect(opRes.status).toBe(200);
      expect(opRes.body.user.featurePermissions?.canRecordLiveAudio).toBe(false);
      expect(opRes.body.user.featurePermissions?.canAutoSendAiReply).toBe(false);
      const operatorId = opRes.body.user.id;

      const op2Res = await apiRequest<{ ok: boolean; user: CloudUserPublic }>(
        `${base}/api/admin/users`,
        {
          method: 'POST',
          token: superToken,
          body: JSON.stringify({
            username: 'anchor_op_2',
            password: 'op2-pass-123',
            displayName: '中控小赵',
            role: 'operator',
            featurePermissions: { canRecordLiveAudio: true },
          }),
        },
      );
      expect(op2Res.status).toBe(200);
      expect(op2Res.body.user.featurePermissions?.canRecordLiveAudio).toBe(true);
      expect(op2Res.body.user.featurePermissions?.canAutoSendAiReply).toBe(false);

      const normalAdminLogin = await apiRequest<{ ok: boolean; token: string }>(
        `${base}/api/auth/login`,
        {
          method: 'POST',
          body: JSON.stringify({ username: 'ops_manager', password: 'manager-pass' }),
        },
      );
      const normalAdminToken = normalAdminLogin.body.token;

      const opLogin = await apiRequest<{ ok: boolean; token: string }>(
        `${base}/api/auth/login`,
        {
          method: 'POST',
          body: JSON.stringify({ username: 'anchor_op', password: 'op-pass-123' }),
        },
      );
      const opToken = opLogin.body.token;

      const op2Login = await apiRequest<{ ok: boolean; token: string }>(
        `${base}/api/auth/login`,
        {
          method: 'POST',
          body: JSON.stringify({ username: 'anchor_op_2', password: 'op2-pass-123' }),
        },
      );
      const op2Token = op2Login.body.token;

      // 2. Operator default denied on client audio & admin routes
      expect(
        (await apiRequest(`${base}/api/client/audio/quota-summary`, { token: opToken })).status,
      ).toBe(403);
      expect(
        (
          await apiRequest(`${base}/api/client/audio/sessions`, {
            method: 'POST',
            token: opToken,
            body: JSON.stringify({ mode: 'own_review', roomId: 'r1', roomTitle: '直播间1' }),
          })
        ).status,
      ).toBe(403);
      expect(
        (await apiRequest(`${base}/api/admin/audio/sessions`, { token: opToken })).status,
      ).toBe(403);
      expect(
        (await apiRequest(`${base}/api/admin/asr/overview`, { token: opToken })).status,
      ).toBe(403);

      // 3. Normal admin allowed on /api/admin/audio/sessions, denied on ASR & adminPermissions escalation
      const adminSessionsRes = await apiRequest<{ ok: boolean; sessions: AudioSessionSummary[] }>(
        `${base}/api/admin/audio/sessions`,
        { token: normalAdminToken },
      );
      expect(adminSessionsRes.status).toBe(200);
      expect(adminSessionsRes.body.sessions).toEqual([]);

      expect(
        (await apiRequest(`${base}/api/admin/asr/overview`, { token: normalAdminToken })).status,
      ).toBe(403);
      expect(
        (
          await apiRequest(`${base}/api/admin/asr/accounts`, {
            method: 'POST',
            token: normalAdminToken,
            body: JSON.stringify({
              name: '偷加账号',
              appId: '1',
              secretId: 'AKID1',
              secretKey: 'SEC1',
            }),
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await apiRequest(`${base}/api/admin/users`, {
            method: 'POST',
            token: normalAdminToken,
            body: JSON.stringify({
              username: 'rogue_admin',
              password: 'pass1234',
              displayName: '越权管理员',
              role: 'admin',
              adminPermissions: { canManageAsrAccounts: true },
            }),
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await apiRequest(`${base}/api/admin/users/${normalAdminRes.body.user.id}`, {
            method: 'PUT',
            token: normalAdminToken,
            body: JSON.stringify({
              adminPermissions: { canManageAsrAccounts: true },
            }),
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await apiRequest(`${base}/api/admin/users/${normalAdminRes.body.user.id}`, {
            method: 'PUT',
            token: normalAdminToken,
            body: JSON.stringify({
              featurePermissions: { canRecordLiveAudio: false },
            }),
          })
        ).status,
      ).toBe(403);

      // Super-admin revoking normal admin's canManageAudioScripts -> 403 on /api/admin/audio/*, then restoring
      const revokeAudioPerm = await apiRequest<{ ok: boolean; user: CloudUserPublic }>(
        `${base}/api/admin/users/${normalAdminRes.body.user.id}`,
        {
          method: 'PUT',
          token: superToken,
          body: JSON.stringify({
            adminPermissions: { canManageAudioScripts: false },
          }),
        },
      );
      expect(revokeAudioPerm.status).toBe(200);
      expect(
        (await apiRequest(`${base}/api/admin/audio/sessions`, { token: normalAdminToken })).status,
      ).toBe(403);
      await apiRequest(`${base}/api/admin/users/${normalAdminRes.body.user.id}`, {
        method: 'PUT',
        token: superToken,
        body: JSON.stringify({
          adminPermissions: { canManageAudioScripts: true },
        }),
      });

      // 4. Operator connects WS, normal admin grants canRecordLiveAudio -> WS USER_PERMISSIONS_UPDATED received
      const opWs = await connectWs(
        `${wsBase}/ws/cloud?token=${encodeURIComponent(opToken)}&clientType=extension`,
      );
      try {
        const permPromise = opWs.waitForMessage(
          (m) => m.type === 'USER_PERMISSIONS_UPDATED',
        );
        const grantRes = await apiRequest<{ ok: boolean; user: CloudUserPublic }>(
          `${base}/api/admin/users/${operatorId}`,
          {
            method: 'PUT',
            token: normalAdminToken,
            body: JSON.stringify({
              featurePermissions: { canRecordLiveAudio: true },
            }),
          },
        );
        expect(grantRes.status).toBe(200);
        expect(grantRes.body.user.featurePermissions?.canRecordLiveAudio).toBe(true);

        const wsPermMsg = await permPromise;
        expect(wsPermMsg.type).toBe('USER_PERMISSIONS_UPDATED');
        if (wsPermMsg.type === 'USER_PERMISSIONS_UPDATED') {
          expect(wsPermMsg.payload.user.id).toBe(operatorId);
          expect(wsPermMsg.payload.user.featurePermissions?.canRecordLiveAudio).toBe(true);
          expect(wsPermMsg.payload.user.featurePermissions?.canAutoSendAiReply).toBe(false);
        }

        // Normal admin grants and then revokes canAutoSendAiReply -> WS USER_PERMISSIONS_UPDATED reflects both
        opWs.messages.length = 0;
        const grantAutoSendPromise = opWs.waitForMessage(
          (m) =>
            m.type === 'USER_PERMISSIONS_UPDATED' &&
            m.payload.user.featurePermissions?.canAutoSendAiReply === true,
        );
        const grantAutoSendRes = await apiRequest<{ ok: boolean; user: CloudUserPublic }>(
          `${base}/api/admin/users/${operatorId}`,
          {
            method: 'PUT',
            token: normalAdminToken,
            body: JSON.stringify({
              featurePermissions: { canAutoSendAiReply: true },
            }),
          },
        );
        expect(grantAutoSendRes.status).toBe(200);
        expect(grantAutoSendRes.body.user.featurePermissions?.canAutoSendAiReply).toBe(true);
        expect(grantAutoSendRes.body.user.featurePermissions?.canRecordLiveAudio).toBe(true);

        const wsGrantAutoSend = await grantAutoSendPromise;
        expect(wsGrantAutoSend.type).toBe('USER_PERMISSIONS_UPDATED');
        if (wsGrantAutoSend.type === 'USER_PERMISSIONS_UPDATED') {
          expect(wsGrantAutoSend.payload.user.id).toBe(operatorId);
          expect(wsGrantAutoSend.payload.user.featurePermissions?.canAutoSendAiReply).toBe(true);
          expect(wsGrantAutoSend.payload.user.featurePermissions?.canRecordLiveAudio).toBe(true);
        }

        opWs.messages.length = 0;
        const revokeAutoSendPromise = opWs.waitForMessage(
          (m) =>
            m.type === 'USER_PERMISSIONS_UPDATED' &&
            m.payload.user.featurePermissions?.canAutoSendAiReply === false,
        );
        const revokeAutoSendRes = await apiRequest<{ ok: boolean; user: CloudUserPublic }>(
          `${base}/api/admin/users/${operatorId}`,
          {
            method: 'PUT',
            token: normalAdminToken,
            body: JSON.stringify({
              featurePermissions: { canAutoSendAiReply: false },
            }),
          },
        );
        expect(revokeAutoSendRes.status).toBe(200);
        expect(revokeAutoSendRes.body.user.featurePermissions?.canAutoSendAiReply).toBe(false);
        expect(revokeAutoSendRes.body.user.featurePermissions?.canRecordLiveAudio).toBe(true);

        const wsRevokeAutoSend = await revokeAutoSendPromise;
        expect(wsRevokeAutoSend.type).toBe('USER_PERMISSIONS_UPDATED');
        if (wsRevokeAutoSend.type === 'USER_PERMISSIONS_UPDATED') {
          expect(wsRevokeAutoSend.payload.user.id).toBe(operatorId);
          expect(wsRevokeAutoSend.payload.user.featurePermissions?.canAutoSendAiReply).toBe(false);
          expect(wsRevokeAutoSend.payload.user.featurePermissions?.canRecordLiveAudio).toBe(true);
        }

        // 5. Before ASR accounts exist, quota-summary is exhausted and start session returns 429 ASR_POOL_EXHAUSTED
        const emptyQuota = await apiRequest<{ ok: boolean; quotaSummary: ClientAudioQuotaSummary }>(
          `${base}/api/client/audio/quota-summary`,
          { token: opToken },
        );
        expect(emptyQuota.status).toBe(200);
        expect(emptyQuota.body.quotaSummary.status).toBe('exhausted');

        const exhaustedStart = await apiRequest<{ ok: boolean; code: string }>(
          `${base}/api/client/audio/sessions`,
          {
            method: 'POST',
            token: opToken,
            body: JSON.stringify({
              mode: 'own_review',
              roomId: 'room_1001',
              roomTitle: '轻奢实木旗舰店',
            }),
          },
        );
        expect(exhaustedStart.status).toBe(429);
        expect(exhaustedStart.body.code).toBe('ASR_POOL_EXHAUSTED');

        // 6. Super-admin manages ASR accounts (secretKey never echoed)
        const rawSecretKey = 'SUPER_SECRET_TENCENT_ASR_KEY_9988';
        const createAccRes = await apiRequest<{
          ok: boolean;
          account: AsrAccountPublic;
          overview: AsrPoolOverview;
        }>(`${base}/api/admin/asr/accounts`, {
          method: 'POST',
          token: superToken,
          body: JSON.stringify({
            name: '主账号-1',
            appId: '1300001111',
            secretId: 'AKIDMAIN11112222',
            secretKey: rawSecretKey,
            priority: 1,
          }),
        });
        expect(createAccRes.status).toBe(200);
        expect(createAccRes.body.account.hasSecretKey).toBe(true);
        expect(createAccRes.body.account.secretIdMasked).toContain('****');
        expect(createAccRes.rawText).not.toContain(rawSecretKey);

        const asrAccountId = createAccRes.body.account.id;
        const overviewRes = await apiRequest<{ ok: boolean; overview: AsrPoolOverview }>(
          `${base}/api/admin/asr/overview`,
          { token: superToken },
        );
        expect(overviewRes.status).toBe(200);
        expect(overviewRes.rawText).not.toContain(rawSecretKey);
        expect(overviewRes.body.overview.accounts).toHaveLength(1);

        const routingRes = await apiRequest<{ ok: boolean; routing: { strategy: string } }>(
          `${base}/api/admin/asr/routing`,
          {
            method: 'PUT',
            token: superToken,
            body: JSON.stringify({ strategy: 'priority_cascade', warningThresholdPct: 80 }),
          },
        );
        expect(routingRes.status).toBe(200);
        expect(routingRes.body.routing.strategy).toBe('priority_cascade');

        const testAccRes = await apiRequest<{
          ok: boolean;
          result: { ok: boolean; engine: string };
        }>(`${base}/api/admin/asr/accounts/${asrAccountId}/test`, {
          method: 'POST',
          token: superToken,
          body: JSON.stringify({ engine: 'flash' }),
        });
        expect(testAccRes.status).toBe(200);
        expect(testAccRes.body.result.ok).toBe(true);
        // Reset asrCalls counter after testAccount
        asrCalls = 0;

        // 7. Operator starts session & uploads valid WAV chunk (no .wav written to disk)
        const startRes = await apiRequest<{
          ok: boolean;
          session: AudioSessionRecord;
          quotaSummary: ClientAudioQuotaSummary;
        }>(`${base}/api/client/audio/sessions`, {
          method: 'POST',
          token: opToken,
          body: JSON.stringify({
            mode: 'own_review',
            roomId: 'room_1001',
            roomTitle: '轻奢实木旗舰店',
          }),
        });
        expect(startRes.status).toBe(200);
        expect(startRes.body.quotaSummary.status).toBe('available');
        const sessionId = startRes.body.session.id;

        const validWavBase64 = generateSilentWav16k(1).toString('base64');
        const chunkRes = await apiRequest<{
          ok: boolean;
          chunk: { chunkIndex: number; transcriptText: string; asrEngine: string };
          quotaSummary: ClientAudioQuotaSummary;
        }>(`${base}/api/client/audio/sessions/${sessionId}/chunks`, {
          method: 'POST',
          token: opToken,
          body: JSON.stringify({
            chunkIndex: 0,
            startOffsetSec: 0,
            endOffsetSec: 1,
            durationSec: 1,
            wavBase64: validWavBase64,
            explainingProduct: { linkIndex: 1, linkNo: '1号', title: '胡桃木衣帽架' },
          }),
        });
        expect(chunkRes.status).toBe(200);
        expect(chunkRes.body.chunk.transcriptText).toContain('实木衣帽架');
        expect(asrCalls).toBe(1);

        // Verify zero .wav files exist under dataDir
        const allFiles = collectFilesRecursive(dataDir);
        expect(allFiles.some((f) => f.toLowerCase().endsWith('.wav'))).toBe(false);

        // Other operator cannot upload into this session
        const hijackRes = await apiRequest(
          `${base}/api/client/audio/sessions/${sessionId}/chunks`,
          {
            method: 'POST',
            token: op2Token,
            body: JSON.stringify({
              chunkIndex: 1,
              startOffsetSec: 1,
              endOffsetSec: 2,
              durationSec: 1,
              wavBase64: validWavBase64,
            }),
          },
        );
        expect(hijackRes.status).toBe(403);

        // 8. Corrupt base64 / truncated WAV returns 400 WITHOUT calling asrExecutor
        const callsBeforeBad = asrCalls;
        const badB64Res = await apiRequest<{ ok: boolean; error: string }>(
          `${base}/api/client/audio/sessions/${sessionId}/chunks`,
          {
            method: 'POST',
            token: opToken,
            body: JSON.stringify({
              chunkIndex: 1,
              startOffsetSec: 1,
              endOffsetSec: 2,
              durationSec: 1,
              wavBase64: 'not-valid-base64!!!',
            }),
          },
        );
        expect(badB64Res.status).toBe(400);
        expect(asrCalls).toBe(callsBeforeBad);

        const truncatedWavRes = await apiRequest<{ ok: boolean; error: string }>(
          `${base}/api/client/audio/sessions/${sessionId}/chunks`,
          {
            method: 'POST',
            token: opToken,
            body: JSON.stringify({
              chunkIndex: 1,
              startOffsetSec: 1,
              endOffsetSec: 2,
              durationSec: 1,
              wavBase64: Buffer.from('RIFF1234').toString('base64'),
            }),
          },
        );
        expect(truncatedWavRes.status).toBe(400);
        expect(asrCalls).toBe(callsBeforeBad);

        // >6MB chunk payload -> 413 without calling asrExecutor
        const oversizedRes = await apiRequest<{ ok: boolean; error: string }>(
          `${base}/api/client/audio/sessions/${sessionId}/chunks`,
          {
            method: 'POST',
            token: opToken,
            body: JSON.stringify({
              chunkIndex: 1,
              wavBase64: 'A'.repeat(6 * 1024 * 1024 + 1024),
            }),
          },
        );
        expect(oversizedRes.status).toBe(413);
        expect(asrCalls).toBe(callsBeforeBad);

        // 9. Transient ASR error -> 503 ASR_TEMPORARY_UNAVAILABLE (NOT ASR_POOL_EXHAUSTED)
        asrMode = 'transient';
        const transientRes = await apiRequest<{ ok: boolean; code: string }>(
          `${base}/api/client/audio/sessions/${sessionId}/chunks`,
          {
            method: 'POST',
            token: opToken,
            body: JSON.stringify({
              chunkIndex: 1,
              startOffsetSec: 1,
              endOffsetSec: 2,
              durationSec: 1,
              wavBase64: validWavBase64,
            }),
          },
        );
        expect(transientRes.status).toBe(503);
        expect(transientRes.body.code).toBe('ASR_TEMPORARY_UNAVAILABLE');

        // Clear cooldown via calibrate so next call tests quota_exhausted -> 429
        await apiRequest(`${base}/api/admin/asr/accounts/${asrAccountId}/calibrate`, {
          method: 'POST',
          token: superToken,
          body: JSON.stringify({ resetExhausted: true }),
        });

        asrMode = 'quota_exhausted';
        const exhaustedChunkRes = await apiRequest<{ ok: boolean; code: string }>(
          `${base}/api/client/audio/sessions/${sessionId}/chunks`,
          {
            method: 'POST',
            token: opToken,
            body: JSON.stringify({
              chunkIndex: 1,
              startOffsetSec: 1,
              endOffsetSec: 2,
              durationSec: 1,
              wavBase64: validWavBase64,
            }),
          },
        );
        expect(exhaustedChunkRes.status).toBe(429);
        expect(exhaustedChunkRes.body.code).toBe('ASR_POOL_EXHAUSTED');

        // Finish session -> subsequent upload blocked
        const finishRes = await apiRequest<{ ok: boolean; session: AudioSessionRecord }>(
          `${base}/api/client/audio/sessions/${sessionId}/finish`,
          {
            method: 'POST',
            token: opToken,
            body: JSON.stringify({ status: 'completed', stopReason: '主播下播' }),
          },
        );
        expect(finishRes.status).toBe(200);
        expect(finishRes.body.session.status).toBe('completed');

        // Upload after finish is rejected (409)
        const postFinishChunk = await apiRequest(
          `${base}/api/client/audio/sessions/${sessionId}/chunks`,
          {
            method: 'POST',
            token: opToken,
            body: JSON.stringify({
              chunkIndex: 2,
              startOffsetSec: 2,
              endOffsetSec: 3,
              durationSec: 1,
              wavBase64: validWavBase64,
            }),
          },
        );
        expect(postFinishChunk.status).toBe(409);

        // 10. Admin edits chunk transcript, runs analyze-jobs, and applies safe suggestions to library
        const editChunkRes = await apiRequest<{ ok: boolean; session: AudioSessionRecord }>(
          `${base}/api/admin/audio/sessions/${sessionId}/chunks/0`,
          {
            method: 'PATCH',
            token: normalAdminToken,
            body: JSON.stringify({ editedText: '北美黑胡桃实木衣帽架承重200斤，全国包邮。' }),
          },
        );
        expect(editChunkRes.status).toBe(200);
        expect(editChunkRes.body.session.chunks[0].editedText).toContain('北美黑胡桃');

        // Configure team LLM key (initially without '包退全款' in forbiddenPhrases so analysis includes it)
        const teamCfgRes = await apiRequest<{
          ok: boolean;
          state: { activeStoreId: string; llmConfig: Record<string, unknown> };
        }>(`${base}/api/admin/config`, {
          method: 'GET',
          token: normalAdminToken,
        });
        const activeStoreId = teamCfgRes.body.state.activeStoreId;
        await apiRequest(`${base}/api/admin/config`, {
          method: 'PUT',
          token: normalAdminToken,
          body: JSON.stringify({
            state: {
              llmConfig: {
                ...teamCfgRes.body.state.llmConfig,
                apiKey: 'mock-llm-api-key',
                forbiddenPhrases: ['绝对最低价'],
              },
            },
          }),
        });

        const startJobRes = await apiRequest<{ ok: boolean; job: AudioScriptAnalysisJob }>(
          `${base}/api/admin/audio/analyze-jobs`,
          {
            method: 'POST',
            token: normalAdminToken,
            body: JSON.stringify({
              sessionId,
              targetStoreId: activeStoreId,
            }),
          },
        );
        expect(startJobRes.status).toBe(202);
        const jobId = startJobRes.body.job.id;

        let finalJob: AudioScriptAnalysisJob | null = null;
        for (let i = 0; i < 30; i += 1) {
          const poll = await apiRequest<{ ok: boolean; job: AudioScriptAnalysisJob }>(
            `${base}/api/admin/audio/analyze-jobs/${jobId}`,
            { token: normalAdminToken },
          );
          expect(poll.status).toBe(200);
          if (poll.body.job.status !== 'running') {
            finalJob = poll.body.job;
            break;
          }
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(finalJob?.status).toBe('success');
        const analysisId = finalJob?.result?.id;
        expect(analysisId).toBeTruthy();

        const analysesRes = await apiRequest<{
          ok: boolean;
          analyses: AudioScriptAnalysisResult[];
        }>(`${base}/api/admin/audio/analyses`, { token: normalAdminToken });
        expect(analysesRes.status).toBe(200);
        expect(analysesRes.body.analyses.some((a) => a.id === analysisId)).toBe(true);

        // Non-array faqIndexes / shortcutIndexes must return 400
        const badFaqIdxRes = await apiRequest<{ ok: boolean; error: string }>(
          `${base}/api/admin/audio/analyses/${analysisId}/apply-to-library`,
          {
            method: 'POST',
            token: normalAdminToken,
            body: JSON.stringify({ storeId: activeStoreId, faqIndexes: '0' }),
          },
        );
        expect(badFaqIdxRes.status).toBe(400);
        expect(badFaqIdxRes.body.ok).toBe(false);
        expect(badFaqIdxRes.body.error).toContain('数组');

        const badShortcutIdxRes = await apiRequest<{ ok: boolean; error: string }>(
          `${base}/api/admin/audio/analyses/${analysisId}/apply-to-library`,
          {
            method: 'POST',
            token: normalAdminToken,
            body: JSON.stringify({ storeId: activeStoreId, shortcutIndexes: 123 }),
          },
        );
        expect(badShortcutIdxRes.status).toBe(400);
        expect(badShortcutIdxRes.body.ok).toBe(false);
        expect(badShortcutIdxRes.body.error).toContain('数组');

        // Add '包退全款' to forbiddenPhrases BEFORE apply-to-library to test server-side re-validation
        await apiRequest(`${base}/api/admin/config`, {
          method: 'PUT',
          token: normalAdminToken,
          body: JSON.stringify({
            state: {
              llmConfig: {
                ...teamCfgRes.body.state.llmConfig,
                apiKey: 'mock-llm-api-key',
                forbiddenPhrases: ['绝对最低价', '包退全款'],
              },
            },
          }),
        });

        const configPushPromise = opWs.waitForMessage(
          (m) => m.type === 'REMOTE_CONFIG_PUSH',
        );
        const applyRes = await apiRequest<{
          ok: boolean;
          addedFaqs: Array<{ question: string; answer: string }>;
          addedShortcuts: Array<{ title: string; content: string }>;
          skippedBlockedCount: number;
          configVersion: number;
          pushedClients: number;
        }>(`${base}/api/admin/audio/analyses/${analysisId}/apply-to-library`, {
          method: 'POST',
          token: normalAdminToken,
          body: JSON.stringify({
            storeId: activeStoreId,
            pushToClients: true,
          }),
        });
        expect(applyRes.status).toBe(200);
        expect(applyRes.body.addedFaqs).toHaveLength(1);
        expect(applyRes.body.addedFaqs[0].answer).toContain('厚冬装大衣');
        expect(applyRes.body.addedShortcuts).toHaveLength(1);
        expect(applyRes.body.addedShortcuts[0].content).toContain('顺丰包邮');
        expect(applyRes.body.skippedBlockedCount).toBe(2);
        expect(applyRes.body.pushedClients).toBeGreaterThanOrEqual(1);

        const pushedMsg = await configPushPromise;
        expect(pushedMsg.type).toBe('REMOTE_CONFIG_PUSH');
        if (pushedMsg.type === 'REMOTE_CONFIG_PUSH') {
          expect(pushedMsg.payload.configVersion).toBe(
            applyRes.body.configVersion * 10_000,
          );
          expect(
            pushedMsg.payload.bundle.data.faqs?.some((f) => f.answer.includes('厚冬装大衣')),
          ).toBe(true);
          expect(
            pushedMsg.payload.bundle.data.scripts?.some((s) => s.content.includes('顺丰包邮')),
          ).toBe(true);
        }

        // Cleanup endpoints check
        expect(
          (
            await apiRequest(`${base}/api/admin/audio/analyses/${analysisId}`, {
              method: 'DELETE',
              token: normalAdminToken,
            })
          ).status,
        ).toBe(200);
        expect(
          (
            await apiRequest(`${base}/api/admin/audio/sessions/${sessionId}`, {
              method: 'DELETE',
              token: normalAdminToken,
            })
          ).status,
        ).toBe(200);
      } finally {
        opWs.ws.close();
      }
    } finally {
      await app.close();
    }
  });

  it('validates session existence/ownership/status before buffering 6MB and handles session deletion/finish while ASR is in flight', async () => {
    const tempRoot = mkdtempSync(resolve(tmpdir(), 'jjzl-audio-race-'));
    cleanupDirs.push(tempRoot);
    const dataDir = resolve(tempRoot, 'cloud-data');

    let inFlightArrived: (() => void) | null = null;
    let resolveGateRef: (() => void) | null = null;

    const gatedAsrExecutor: AsrExecutorFn = async (engine) => {
      if (inFlightArrived) {
        inFlightArrived();
        inFlightArrived = null;
      }
      await new Promise<void>((resolveGate) => {
        resolveGateRef = resolveGate;
      });
      return {
        ok: true,
        engine,
        text: '延迟返回的转写文本',
        audioDurationSec: 1,
        latencyMs: 20,
      };
    };

    const app = createCloudServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      adminDistDir: resolve(tempRoot, 'admin-dist'),
      extensionDistDir: resolve(tempRoot, 'extension-dist'),
      jwtSecret: 'audio-race-test-secret-key-123456',
      adminPassword: 'super-admin-pass',
      asrExecutor: gatedAsrExecutor,
    });
    const { port } = await app.start();
    const base = `http://127.0.0.1:${port}`;

    try {
      const superLogin = await apiRequest<{ ok: boolean; token: string }>(
        `${base}/api/auth/login`,
        {
          method: 'POST',
          body: JSON.stringify({ username: 'admin', password: 'super-admin-pass' }),
        },
      );
      const superToken = superLogin.body.token;

      // Seed one ASR account directly via API (unblocked testAccount not needed; add via pool)
      const accRes = await apiRequest<{ ok: boolean }>(
        `${base}/api/admin/asr/accounts`,
        {
          method: 'POST',
          token: superToken,
          body: JSON.stringify({
            name: '主账号',
            appId: '1300001111',
            secretId: 'AKIDRACE11112222',
            secretKey: 'RACE_SECRET_KEY',
            priority: 1,
          }),
        },
      );
      expect(accRes.status).toBe(200);

      // Create two operators with recording permission
      const op1Res = await apiRequest<{ ok: boolean; user: CloudUserPublic }>(
        `${base}/api/admin/users`,
        {
          method: 'POST',
          token: superToken,
          body: JSON.stringify({
            username: 'race_op1',
            password: 'op1-pass',
            displayName: '录制员1',
            role: 'operator',
            featurePermissions: { canRecordLiveAudio: true },
          }),
        },
      );
      expect(op1Res.status).toBe(200);

      const op2Res = await apiRequest<{ ok: boolean; user: CloudUserPublic }>(
        `${base}/api/admin/users`,
        {
          method: 'POST',
          token: superToken,
          body: JSON.stringify({
            username: 'race_op2',
            password: 'op2-pass',
            displayName: '录制员2',
            role: 'operator',
            featurePermissions: { canRecordLiveAudio: true },
          }),
        },
      );
      expect(op2Res.status).toBe(200);

      const op1Token = (
        await apiRequest<{ ok: boolean; token: string }>(`${base}/api/auth/login`, {
          method: 'POST',
          body: JSON.stringify({ username: 'race_op1', password: 'op1-pass' }),
        })
      ).body.token;
      const op2Token = (
        await apiRequest<{ ok: boolean; token: string }>(`${base}/api/auth/login`, {
          method: 'POST',
          body: JSON.stringify({ username: 'race_op2', password: 'op2-pass' }),
        })
      ).body.token;

      const validWavBase64 = generateSilentWav16k(1).toString('base64');
      const hugeBody = JSON.stringify({
        chunkIndex: 0,
        wavBase64: 'A'.repeat(6 * 1024 * 1024 + 1024),
      });

      // 1. Missing session with >6MB body returns 404 (not 413)
      const missingHugeRes = await apiRequest(
        `${base}/api/client/audio/sessions/audio_sess_missing_999/chunks`,
        { method: 'POST', token: op1Token, body: hugeBody },
      );
      expect(missingHugeRes.status).toBe(404);

      // Start session A for ownership + finished pre-body checks + delete-in-flight race
      const sessARes = await apiRequest<{ ok: boolean; session: AudioSessionRecord }>(
        `${base}/api/client/audio/sessions`,
        {
          method: 'POST',
          token: op1Token,
          body: JSON.stringify({ mode: 'own_review', roomId: 'r_a', roomTitle: '房间A' }),
        },
      );
      expect(sessARes.status).toBe(200);
      const sessAId = sessARes.body.session.id;

      // 2. Unauthorized operator with >6MB body returns 403 (not 413)
      const unauthHugeRes = await apiRequest(
        `${base}/api/client/audio/sessions/${sessAId}/chunks`,
        { method: 'POST', token: op2Token, body: hugeBody },
      );
      expect(unauthHugeRes.status).toBe(403);

      // 3. (a) Session deleted while ASR is in flight -> returns 404
      const asrEnteredA = new Promise<void>((r) => {
        inFlightArrived = r;
      });
      const uploadPromiseA = apiRequest<{ ok: boolean; error: string }>(
        `${base}/api/client/audio/sessions/${sessAId}/chunks`,
        {
          method: 'POST',
          token: op1Token,
          body: JSON.stringify({
            chunkIndex: 0,
            startOffsetSec: 0,
            endOffsetSec: 1,
            durationSec: 1,
            wavBase64: validWavBase64,
          }),
        },
      );
      await asrEnteredA;

      const delRes = await apiRequest(`${base}/api/admin/audio/sessions/${sessAId}`, {
        method: 'DELETE',
        token: superToken,
      });
      expect(delRes.status).toBe(200);
      resolveGateRef!();
      resolveGateRef = null;

      const uploadResultA = await uploadPromiseA;
      expect(uploadResultA.status).toBe(404);
      expect(uploadResultA.body.ok).toBe(false);

      // 4. (b) Session completed while ASR is in flight (within 30s grace window) -> still appends paid ASR transcript
      const sessBRes = await apiRequest<{ ok: boolean; session: AudioSessionRecord }>(
        `${base}/api/client/audio/sessions`,
        {
          method: 'POST',
          token: op1Token,
          body: JSON.stringify({ mode: 'own_review', roomId: 'r_b', roomTitle: '房间B' }),
        },
      );
      expect(sessBRes.status).toBe(200);
      const sessBId = sessBRes.body.session.id;

      const asrEnteredB = new Promise<void>((r) => {
        inFlightArrived = r;
      });
      const uploadPromiseB = apiRequest<{ ok: boolean; error?: string }>(
        `${base}/api/client/audio/sessions/${sessBId}/chunks`,
        {
          method: 'POST',
          token: op1Token,
          body: JSON.stringify({
            chunkIndex: 0,
            startOffsetSec: 0,
            endOffsetSec: 1,
            durationSec: 1,
            wavBase64: validWavBase64,
          }),
        },
      );
      await asrEnteredB;

      const finRes = await apiRequest(`${base}/api/client/audio/sessions/${sessBId}/finish`, {
        method: 'POST',
        token: op1Token,
        body: JSON.stringify({ status: 'completed', stopReason: '主动结束' }),
      });
      expect(finRes.status).toBe(200);
      resolveGateRef!();
      resolveGateRef = null;

      const uploadResultB = await uploadPromiseB;
      expect(uploadResultB.status).toBe(200);
      expect(uploadResultB.body.ok).toBe(true);

      const getBRes = await apiRequest<{ ok: boolean; session: AudioSessionRecord }>(
        `${base}/api/admin/audio/sessions/${sessBId}`,
        { token: superToken },
      );
      expect(getBRes.status).toBe(200);
      expect(getBRes.body.session.status).toBe('completed');
      expect(getBRes.body.session.chunks).toHaveLength(1);
      expect(getBRes.body.session.chunkCount).toBe(1);

      // 5. Finished session rejects new uploads with >6MB body as 409 (not 413)
      const finishedHugeRes = await apiRequest(
        `${base}/api/client/audio/sessions/${sessBId}/chunks`,
        { method: 'POST', token: op1Token, body: hugeBody },
      );
      expect(finishedHugeRes.status).toBe(409);
    } finally {
      if (resolveGateRef) {
        (resolveGateRef as () => void)();
      }
      await app.close();
    }
  });

  it('rejects sessionId="index", handles duplicate chunkIndex idempotently, and enforces server-side max session duration', async () => {
    const tempRoot = mkdtempSync(resolve(tmpdir(), 'jjzl-audio-r3-'));
    cleanupDirs.push(tempRoot);
    const dataDir = resolve(tempRoot, 'cloud-data');

    // Direct store check: reserved id "index" is rejected and cannot wipe index.json
    const directStoreDir = resolve(tempRoot, 'direct-store');
    const directStore = new AudioSessionsStore(directStoreDir);
    const seeded = directStore.createSession({
      mode: 'own_review',
      createdByUserId: 'u1',
      createdByName: '运营1',
      roomId: 'r1',
      roomTitle: '测试直播间',
    });
    expect(() =>
      directStore.createSession({
        id: 'index',
        mode: 'own_review',
        createdByUserId: 'u1',
        createdByName: '运营1',
        roomId: 'r1',
        roomTitle: '非法ID',
      }),
    ).toThrow(/index/i);
    expect(() =>
      directStore.createSession({
        id: 'INDEX',
        mode: 'own_review',
        createdByUserId: 'u1',
        createdByName: '运营1',
        roomId: 'r1',
        roomTitle: '非法大写ID',
      }),
    ).toThrow(/index/i);
    expect(directStore.getSession('index')).toBeNull();
    expect(directStore.deleteSession('index')).toBe(false);
    expect(directStore.listSessions().some((s) => s.id === seeded.id)).toBe(true);
    expect(existsSync(resolve(directStoreDir, 'audio-sessions', 'index.json'))).toBe(true);

    let asrCalls = 0;
    let releaseFirstAsr: (() => void) | null = null;
    let firstAsrEntered: (() => void) | null = null;
    const asrExecutor: AsrExecutorFn = async (engine) => {
      asrCalls += 1;
      if (asrCalls === 1 && releaseFirstAsr === null) {
        firstAsrEntered?.();
        await new Promise<void>((resolveGate) => {
          releaseFirstAsr = resolveGate;
        });
      }
      return {
        ok: true,
        engine,
        text: `第${asrCalls}次转写文本`,
        audioDurationSec: 60,
        latencyMs: 15,
      };
    };

    const app = createCloudServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      adminDistDir: resolve(tempRoot, 'admin-dist'),
      extensionDistDir: resolve(tempRoot, 'extension-dist'),
      jwtSecret: 'audio-r3-test-secret-key-123456',
      adminPassword: 'super-admin-pass',
      asrExecutor,
    });
    const { port } = await app.start();
    const base = `http://127.0.0.1:${port}`;

    try {
      const superToken = (
        await apiRequest<{ ok: boolean; token: string }>(`${base}/api/auth/login`, {
          method: 'POST',
          body: JSON.stringify({ username: 'admin', password: 'super-admin-pass' }),
        })
      ).body.token;

      await apiRequest(`${base}/api/admin/asr/accounts`, {
        method: 'POST',
        token: superToken,
        body: JSON.stringify({
          name: '主账号',
          appId: '1300001111',
          secretId: 'AKIDR311112222',
          secretKey: 'R3_SECRET_KEY',
          priority: 1,
        }),
      });

      // Set maxSessionDurationMin = 1 (60s) to verify server-side enforcement
      const routingRes = await apiRequest<{ ok: boolean }>(`${base}/api/admin/asr/routing`, {
        method: 'PUT',
        token: superToken,
        body: JSON.stringify({ maxSessionDurationMin: 1 }),
      });
      expect(routingRes.status).toBe(200);

      // Start a real session first so audio-sessions/index.json exists
      const startRes = await apiRequest<{ ok: boolean; session: AudioSessionRecord }>(
        `${base}/api/client/audio/sessions`,
        {
          method: 'POST',
          token: superToken,
          body: JSON.stringify({ mode: 'own_review', roomId: 'r_r3', roomTitle: '直播间R3' }),
        },
      );
      expect(startRes.status).toBe(200);
      const sessionId = startRes.body.session.id;

      // HTTP requests targeting sessionId="index" must 404 and preserve index.json
      const indexPath = resolve(dataDir, 'audio-sessions', 'index.json');
      const indexBefore = readFileSync(indexPath, 'utf8');
      expect(
        (await apiRequest(`${base}/api/admin/audio/sessions/index`, { token: superToken })).status,
      ).toBe(404);
      expect(
        (
          await apiRequest(`${base}/api/admin/audio/sessions/index`, {
            method: 'DELETE',
            token: superToken,
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await apiRequest(`${base}/api/client/audio/sessions/index/chunks`, {
            method: 'POST',
            token: superToken,
            body: JSON.stringify({ chunkIndex: 0, wavBase64: generateSilentWav16k(1).toString('base64') }),
          })
        ).status,
      ).toBe(404);
      expect(readFileSync(indexPath, 'utf8')).toBe(indexBefore);

      // Concurrent duplicate chunkIndex=0 uploads must deduplicate in-flight and call ASR only once
      const validWavBase64 = generateSilentWav16k(1).toString('base64');
      const enteredPromise = new Promise<void>((r) => {
        firstAsrEntered = r;
      });
      const req1 = apiRequest<{
        ok: boolean;
        chunk: { chunkIndex: number; transcriptText: string };
      }>(`${base}/api/client/audio/sessions/${sessionId}/chunks`, {
        method: 'POST',
        token: superToken,
        body: JSON.stringify({
          chunkIndex: 0,
          startOffsetSec: 0,
          endOffsetSec: 60,
          durationSec: 60,
          wavBase64: validWavBase64,
        }),
      });
      await enteredPromise;
      const req2 = apiRequest<{
        ok: boolean;
        deduplicated?: boolean;
        chunk: { chunkIndex: number; transcriptText: string };
      }>(`${base}/api/client/audio/sessions/${sessionId}/chunks`, {
        method: 'POST',
        token: superToken,
        body: JSON.stringify({
          chunkIndex: 0,
          startOffsetSec: 0,
          endOffsetSec: 60,
          durationSec: 60,
          wavBase64: validWavBase64,
        }),
      });
      // Allow req2 to reach in-flight check before releasing req1
      await new Promise((r) => setTimeout(r, 25));
      releaseFirstAsr!();
      releaseFirstAsr = null;

      const [res1, res2] = await Promise.all([req1, req2]);
      expect(res1.status).toBe(200);
      expect(res2.status).toBe(200);
      expect(res2.body.deduplicated).toBe(true);
      expect(res2.body.chunk.transcriptText).toBe(res1.body.chunk.transcriptText);
      expect(asrCalls).toBe(1);

      // Post-completion retry of chunkIndex=0 returns existing chunk idempotently without calling ASR
      const req3 = await apiRequest<{
        ok: boolean;
        deduplicated?: boolean;
        chunk: { chunkIndex: number; transcriptText: string };
      }>(`${base}/api/client/audio/sessions/${sessionId}/chunks`, {
        method: 'POST',
        token: superToken,
        body: JSON.stringify({
          chunkIndex: 0,
          startOffsetSec: 0,
          endOffsetSec: 60,
          durationSec: 60,
          wavBase64: validWavBase64,
        }),
      });
      expect(req3.status).toBe(200);
      expect(req3.body.deduplicated).toBe(true);
      expect(req3.body.chunk.transcriptText).toBe(res1.body.chunk.transcriptText);
      expect(asrCalls).toBe(1);

      // Next chunk (chunkIndex=1) hits totalDurationSec (60s) >= maxSessionDurationMin*60 (60s) -> 409 & auto-finish
      const overCapRes = await apiRequest<{
        ok: boolean;
        code?: string;
        session?: AudioSessionRecord;
      }>(`${base}/api/client/audio/sessions/${sessionId}/chunks`, {
        method: 'POST',
        token: superToken,
        body: JSON.stringify({
          chunkIndex: 1,
          startOffsetSec: 60,
          endOffsetSec: 61,
          durationSec: 1,
          wavBase64: validWavBase64,
        }),
      });
      expect(overCapRes.status).toBe(409);
      expect(overCapRes.body.code).toBe('MAX_SESSION_DURATION_REACHED');
      expect(overCapRes.body.session?.status).toBe('stopped_max_duration');
      expect(asrCalls).toBe(1);
    } finally {
      if (releaseFirstAsr) {
        (releaseFirstAsr as () => void)();
      }
      await app.close();
    }
  });
});
