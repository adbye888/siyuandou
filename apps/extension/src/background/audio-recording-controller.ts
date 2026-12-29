import {
  canUserRecordLiveAudio,
  type AsrEngineKind,
  type AudioExplainingProductMeta,
  type AudioRecordingMode,
  type AudioRecordingStateSnapshot,
  type AudioSessionRecord,
  type ClientAudioQuotaSummary,
  type CloudUserPublic,
} from '@douyin-assistant/shared';

export const AUDIO_RECORDING_STATE_STORAGE_KEY = 'jjzl_audio_recording_state_v1';

export type AudioRecordingStopReason =
  | 'manual'
  | 'quota_exhausted'
  | 'silence_timeout'
  | 'max_duration'
  | 'track_ended'
  | 'permission_revoked';

export interface ExtensionAudioRecordingState extends AudioRecordingStateSnapshot {
  lastAlert?: string;
  quotaSummary?: ClientAudioQuotaSummary;
  captureHost?: 'offscreen' | 'sidepanel';
  maxDurationSec?: number;
}

export interface AudioRecordingStartParams {
  mode: AudioRecordingMode;
  storeId?: string;
  storeName?: string;
  competitorLabel?: string;
  mutedMonitor?: boolean;
  preferSidePanelDesktopPicker?: boolean;
  captureHost?: 'offscreen' | 'sidepanel';
  /** Optional per-session recording limit in minutes, clamped to [1, serverMaxSessionDurationMin]. */
  maxDurationMin?: number;
  preAcquiredStreamId?: {
    streamId: string;
    mediaSource: 'desktop';
  };
}

export interface OffscreenAudioChunkPayload {
  chunkIndex: number;
  startOffsetSec: number;
  endOffsetSec: number;
  durationSec: number;
  wavBase64: string;
  explainingProduct?: AudioExplainingProductMeta;
}

export interface OffscreenAudioLevelPayload {
  rmsLevel: number;
  elapsedSec: number;
  silenceWarning: boolean;
}

export interface AudioRecordingAuthContext {
  serverUrl: string;
  token: string;
  user?: CloudUserPublic | null;
  roomMeta?: { roomId?: string; roomTitle?: string; url?: string };
  explainingProduct?: AudioExplainingProductMeta;
  storeId?: string;
  storeName?: string;
}

export interface AudioRecordingControllerDeps {
  sessionStorage: {
    get: (keys: string | string[]) => Promise<Record<string, unknown>>;
    set: (items: Record<string, unknown>) => Promise<void>;
  };
  tabCapture: {
    getMediaStreamId: (options: { targetTabId?: number }) => Promise<string>;
  };
  desktopCapture: {
    chooseDesktopMedia: (
      sources: Array<'tab' | 'window' | 'screen' | 'audio'>,
      targetTab: chrome.tabs.Tab | undefined,
      callback: (streamId: string, options?: { canRequestAudioTrack?: boolean }) => void,
    ) => number | void;
  };
  offscreen: {
    ensureCreated: () => Promise<void>;
    sendCommand: <T = unknown>(type: string, payload?: unknown) => Promise<T>;
    close?: () => Promise<void>;
    hasDocument?: () => Promise<boolean>;
  };
  tabs: {
    queryActive: () => Promise<chrome.tabs.Tab | null>;
    getById?: (tabId: number) => Promise<chrome.tabs.Tab | null>;
  };
  fetch: typeof fetch;
  getAuth: () => Promise<AudioRecordingAuthContext>;
  onStateChange?: (state: ExtensionAudioRecordingState) => void;
  notifyKeepaliveGuard?: (tabId: number, active: boolean) => Promise<void> | void;
  retryDelaysMs?: number[];
}

const DEFAULT_RETRY_DELAYS_MS = [800, 1600];

export function createDefaultRecordingState(): ExtensionAudioRecordingState {
  return {
    phase: 'idle',
    elapsedSec: 0,
    chunkCount: 0,
    uploadedChunks: 0,
    mutedMonitor: false,
    rmsLevel: 0,
    silenceWarning: false,
    recentTranscripts: [],
    updatedAt: Date.now(),
  };
}

function isLiveControlUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.hostname === 'fxg.jinritemai.com' ||
      parsed.hostname === 'buyin.jinritemai.com'
    );
  } catch {
    return false;
  }
}

function isDouyinLiveTabUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.hostname === 'douyin.com' || parsed.hostname.endsWith('.douyin.com');
  } catch {
    return false;
  }
}

function isSameExplainingProduct(
  a?: AudioExplainingProductMeta,
  b?: AudioExplainingProductMeta,
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    (a.linkNo || '') === (b.linkNo || '') &&
    (a.linkIndex ?? 0) === (b.linkIndex ?? 0) &&
    (a.productId || '') === (b.productId || '') &&
    (a.title || '') === (b.title || '')
  );
}

function mapStopReasonToServerStatus(
  reason: AudioRecordingStopReason,
): 'completed' | 'stopped_quota_exhausted' | 'stopped_silence' | 'stopped_max_duration' {
  if (reason === 'quota_exhausted') return 'stopped_quota_exhausted';
  if (reason === 'silence_timeout') return 'stopped_silence';
  if (reason === 'max_duration') return 'stopped_max_duration';
  return 'completed';
}

function resolveEffectiveMaxDurationSec(
  requestedMin: number | undefined,
  serverMaxMin: number | undefined,
): number {
  const policyMaxMin =
    typeof serverMaxMin === 'number' && Number.isFinite(serverMaxMin) && serverMaxMin >= 1
      ? Math.floor(serverMaxMin)
      : 180;
  if (typeof requestedMin === 'number' && Number.isFinite(requestedMin) && requestedMin > 0) {
    const clampedMin = Math.max(1, Math.min(Math.round(requestedMin), policyMaxMin));
    return clampedMin * 60;
  }
  return Math.max(60, policyMaxMin * 60);
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class AudioRecordingController {
  private readonly deps: AudioRecordingControllerDeps;
  private readonly retryDelaysMs: number[];
  private state: ExtensionAudioRecordingState = createDefaultRecordingState();
  private hydrated = false;
  private hydratePromise: Promise<ExtensionAudioRecordingState> | null = null;
  private inFlightTransition: 'starting' | 'stopping' | null = null;
  private startGeneration = 0;
  private pendingStartAbort: {
    generation: number;
    reason: AudioRecordingStopReason;
    alertMessage?: string;
  } | null = null;
  private startPromise: Promise<{
    ok: boolean;
    error?: string;
    needsDesktopPicker?: boolean;
    state: ExtensionAudioRecordingState;
  }> | null = null;
  private stopPromise: Promise<{ ok: boolean; state: ExtensionAudioRecordingState }> | null = null;
  private quotaStopPromise: Promise<void> | null = null;
  private uploadQueue: Promise<void> = Promise.resolve();
  private quotaExhaustedStopTriggered = false;
  private latestExplainingProduct: AudioExplainingProductMeta | undefined;
  private lastLevelPersistAt = 0;

  constructor(deps: AudioRecordingControllerDeps) {
    this.deps = deps;
    this.retryDelaysMs = deps.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  }

  getState(): ExtensionAudioRecordingState {
    return {
      ...this.state,
      recentTranscripts: [...this.state.recentTranscripts],
    };
  }

  async ensureHydrated(): Promise<ExtensionAudioRecordingState> {
    if (this.hydrated) {
      return this.getState();
    }
    if (!this.hydratePromise) {
      this.hydratePromise = (async () => {
        try {
          const stored = await this.deps.sessionStorage.get(AUDIO_RECORDING_STATE_STORAGE_KEY);
          const raw = stored?.[AUDIO_RECORDING_STATE_STORAGE_KEY] as
            | Partial<ExtensionAudioRecordingState>
            | undefined;
          if (raw && typeof raw === 'object' && raw.phase) {
            let loaded: ExtensionAudioRecordingState = {
              ...createDefaultRecordingState(),
              ...raw,
              recentTranscripts: Array.isArray(raw.recentTranscripts) ? raw.recentTranscripts : [],
            };
            let needsReconcile = false;
            if (loaded.phase === 'starting' || loaded.phase === 'stopping') {
              needsReconcile = true;
            } else if (
              loaded.phase === 'recording' &&
              loaded.captureHost !== 'sidepanel' &&
              typeof this.deps.offscreen.hasDocument === 'function'
            ) {
              const hasDoc = await this.deps.offscreen.hasDocument().catch(() => true);
              if (!hasDoc) {
                needsReconcile = true;
              }
            }
            if (needsReconcile) {
              loaded = {
                ...loaded,
                phase: 'idle',
                captureHost: undefined,
                sessionId: undefined,
                targetTabId: undefined,
                rmsLevel: 0,
                silenceWarning: false,
                updatedAt: Date.now(),
              };
              this.state = loaded;
              try {
                await this.deps.sessionStorage.set({
                  [AUDIO_RECORDING_STATE_STORAGE_KEY]: this.getState(),
                });
              } catch {
                // Ignore session storage write failures
              }
            } else {
              this.state = loaded;
            }
          }
        } catch {
          // Ignore session storage hydration errors
        } finally {
          this.hydrated = true;
        }
        return this.getState();
      })();
    }
    return this.hydratePromise;
  }

  private async persistState(
    patch: Partial<ExtensionAudioRecordingState>,
    writeStorage = true,
  ): Promise<ExtensionAudioRecordingState> {
    this.state = {
      ...this.state,
      ...patch,
      updatedAt: Date.now(),
    };
    const snap = this.getState();
    if (writeStorage) {
      try {
        await this.deps.sessionStorage.set({
          [AUDIO_RECORDING_STATE_STORAGE_KEY]: snap,
        });
      } catch {
        // Ignore session storage write failures
      }
    }
    this.deps.onStateChange?.(snap);
    return snap;
  }

  async getQuotaSummary(): Promise<{
    ok: boolean;
    quotaSummary?: ClientAudioQuotaSummary;
    error?: string;
  }> {
    const auth = await this.deps.getAuth();
    if (!auth.token || !auth.serverUrl) {
      return { ok: false, error: '请先登录云端账号' };
    }
    if (!canUserRecordLiveAudio(auth.user)) {
      return { ok: false, error: '当前账号未开通直播音频录制权限' };
    }
    const base = auth.serverUrl.trim().replace(/\/+$/, '');
    try {
      const resp = await this.deps.fetch(`${base}/api/client/audio/quota-summary`, {
        headers: { Authorization: `Bearer ${auth.token}` },
      });
      const data = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        quotaSummary?: ClientAudioQuotaSummary;
        error?: string;
      };
      if (!resp.ok || !data.ok || !data.quotaSummary) {
        return { ok: false, error: data.error || `HTTP ${resp.status}` };
      }
      await this.persistState({ quotaSummary: data.quotaSummary }, false);
      return { ok: true, quotaSummary: data.quotaSummary };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : '获取 ASR 额度失败',
      };
    }
  }

  async start(
    params: AudioRecordingStartParams,
  ): Promise<{
    ok: boolean;
    error?: string;
    needsDesktopPicker?: boolean;
    state: ExtensionAudioRecordingState;
  }> {
    if (this.inFlightTransition) {
      return { ok: false, error: '操作进行中，请稍候', state: this.getState() };
    }
    this.inFlightTransition = 'starting';
    const gen = ++this.startGeneration;
    this.pendingStartAbort = null;

    const exec = this.runStart(params, gen).finally(() => {
      if (this.startPromise === exec) {
        this.startPromise = null;
      }
      if (this.inFlightTransition === 'starting' && this.startGeneration === gen) {
        this.inFlightTransition = null;
      }
    });
    this.startPromise = exec;
    return exec;
  }

  private getStartAbortInfo(
    gen: number,
  ): { generation: number; reason: AudioRecordingStopReason; alertMessage?: string } | null {
    if (this.pendingStartAbort && this.pendingStartAbort.generation === gen) {
      return this.pendingStartAbort;
    }
    return null;
  }

  private async runStart(
    params: AudioRecordingStartParams,
    gen: number,
  ): Promise<{
    ok: boolean;
    error?: string;
    needsDesktopPicker?: boolean;
    state: ExtensionAudioRecordingState;
  }> {
    let acquiredTabId: number | undefined;
    let createdSessionId: string | undefined;
    let offscreenStarted = false;
    let authBase = '';
    let authToken = '';

    const abortAndCleanup = async (abortInfo: {
      reason: AudioRecordingStopReason;
      alertMessage?: string;
    }) => {
      if (offscreenStarted) {
        offscreenStarted = false;
        await this.deps.offscreen
          .sendCommand('OFFSCREEN_STOP_RECORDING', { flush: false })
          .catch(() => undefined);
        await this.deps.offscreen.close?.().catch(() => undefined);
      }
      if (createdSessionId && authBase && authToken) {
        const sid = createdSessionId;
        createdSessionId = undefined;
        await this.finishSessionOnServer(
          authBase,
          authToken,
          sid,
          mapStopReasonToServerStatus(abortInfo.reason),
          abortInfo.reason,
        );
      }
      if (acquiredTabId !== undefined) {
        try {
          await this.deps.notifyKeepaliveGuard?.(acquiredTabId, false);
        } catch {
          // ignore
        }
      }
      const msg = abortInfo.alertMessage || '录制启动已取消';
      const state = await this.persistState({
        phase: 'idle',
        sessionId: undefined,
        targetTabId: undefined,
        rmsLevel: 0,
        silenceWarning: false,
        stopReason: abortInfo.reason,
        lastError: msg,
        ...(abortInfo.alertMessage ? { lastAlert: abortInfo.alertMessage } : {}),
      });
      return { ok: false, error: msg, state };
    };

    try {
      await this.ensureHydrated();
      const abortAfterHydrate = this.getStartAbortInfo(gen);
      if (abortAfterHydrate) return abortAndCleanup(abortAfterHydrate);

      if (this.state.phase === 'starting' || this.state.phase === 'stopping') {
        return { ok: false, error: '操作进行中，请稍候', state: this.getState() };
      }
      if (this.state.phase === 'recording') {
        return { ok: false, error: '当前正在录音中', state: this.getState() };
      }

      const auth = await this.deps.getAuth();
      const abortAfterAuth = this.getStartAbortInfo(gen);
      if (abortAfterAuth) return abortAndCleanup(abortAfterAuth);

      if (!canUserRecordLiveAudio(auth.user)) {
        const msg = '仅授权账号可录制直播间音频，请联系管理员在后台开启权限';
        const state = await this.persistState({
          phase: 'idle',
          lastError: msg,
        });
        return { ok: false, error: msg, state };
      }

      if (!auth.token || !auth.serverUrl) {
        const msg = '请先登录云端账号后再录制音频';
        const state = await this.persistState({
          phase: 'idle',
          lastError: msg,
        });
        return { ok: false, error: msg, state };
      }

      if (params.mode === 'competitor_deconstruct' && !String(params.competitorLabel || '').trim()) {
        const msg = '同行拆解模式请填写同行标识（如同行主播/直播间备注）';
        const state = await this.persistState({ phase: 'idle', lastError: msg });
        return { ok: false, error: msg, state };
      }

      const resolvedStoreId =
        params.mode === 'own_review' ? (params.storeId ?? auth.storeId) : params.storeId;
      const resolvedStoreName =
        params.mode === 'own_review' ? (params.storeName ?? auth.storeName) : params.storeName;

      await this.persistState({
        phase: 'starting',
        captureHost: params.captureHost,
        mode: params.mode,
        storeId: resolvedStoreId,
        storeName: resolvedStoreName,
        competitorLabel: params.competitorLabel?.trim() || undefined,
        mutedMonitor: Boolean(params.mutedMonitor),
        lastError: undefined,
        lastAlert: undefined,
        stopReason: undefined,
      });

      const activeTab = await this.deps.tabs.queryActive();
      const abortAfterTab = this.getStartAbortInfo(gen);
      if (abortAfterTab) return abortAndCleanup(abortAfterTab);

      if (!activeTab?.id && params.captureHost !== 'sidepanel') {
        const msg = '未检测到可录制的浏览器标签页';
        const state = await this.persistState({
          phase: 'idle',
          captureHost: undefined,
          lastError: msg,
        });
        return { ok: false, error: msg, state };
      }
      acquiredTabId = activeTab?.id;
      const tabUrl = String(activeTab?.url || '');

      let streamId = '';
      let mediaSource: 'tab' | 'desktop' = 'tab';
      let streamAcquireError = '已取消选择录制标签页';

      authBase = auth.serverUrl.trim().replace(/\/+$/, '');
      authToken = auth.token;
      const roomId = String(auth.roomMeta?.roomId || '').trim() || 'unknown';
      const roomTitle =
        String(auth.roomMeta?.roomTitle || activeTab?.title || '').trim() || '抖音直播间';
      const roomUrl = String(auth.roomMeta?.url || tabUrl || '').trim();
      const startedAt = Date.now();

      const createSessionRequest = () =>
        this.deps.fetch(`${authBase}/api/client/audio/sessions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({
            mode: params.mode,
            storeId: resolvedStoreId,
            storeName: resolvedStoreName,
            competitorLabel: params.competitorLabel?.trim() || undefined,
            roomId,
            roomTitle,
            roomUrl,
            startedAt,
          }),
        });

      const parseCreateSessionResponse = async (createResp: Response) => {
        const createData = (await createResp.json().catch(() => ({}))) as {
          ok?: boolean;
          code?: string;
          error?: string;
          session?: AudioSessionRecord;
          quotaSummary?: ClientAudioQuotaSummary;
        };

        if (!createResp.ok || !createData.ok || !createData.session) {
          const msg =
            createData.error ||
            (createResp.status === 429
              ? '云端 ASR 额度已耗尽，无法开启录制'
              : `创建录音会话失败 (${createResp.status})`);
          const isExhausted =
            createResp.status === 429 || createData.code === 'ASR_POOL_EXHAUSTED';
          const state = await this.persistState({
            phase: 'idle',
            captureHost: undefined,
            lastError: msg,
            ...(isExhausted ? { lastAlert: msg, stopReason: 'quota_exhausted' } : {}),
            ...(createData.quotaSummary ? { quotaSummary: createData.quotaSummary } : {}),
          });
          return { ok: false as const, error: msg, state };
        }

        return {
          ok: true as const,
          session: createData.session,
          quotaSummary: createData.quotaSummary,
        };
      };

      const initCreatedSession = (
        sessionRecord: AudioSessionRecord,
      ) => {
        createdSessionId = sessionRecord.id;
        this.quotaExhaustedStopTriggered = false;
        this.uploadQueue = Promise.resolve();
        this.latestExplainingProduct =
          params.mode === 'own_review' ? auth.explainingProduct : undefined;
      };

      let session: AudioSessionRecord;
      let quotaSummary: ClientAudioQuotaSummary | undefined;

      if (params.captureHost === 'sidepanel') {
        const createResp = await createSessionRequest();
        const parsedCreate = await parseCreateSessionResponse(createResp);
        if (!parsedCreate.ok) {
          const abortAfterCreateFail = this.getStartAbortInfo(gen);
          if (abortAfterCreateFail) return abortAndCleanup(abortAfterCreateFail);
          return { ok: false, error: parsedCreate.error, state: parsedCreate.state };
        }

        session = parsedCreate.session;
        quotaSummary = parsedCreate.quotaSummary;
        initCreatedSession(session);

        const abortAfterCreate = this.getStartAbortInfo(gen);
        if (abortAfterCreate) return abortAndCleanup(abortAfterCreate);

        const effectiveMaxDurationSec = resolveEffectiveMaxDurationSec(
          params.maxDurationMin,
          quotaSummary?.maxSessionDurationMin,
        );

        const recordingState = await this.persistState({
          phase: 'recording',
          captureHost: 'sidepanel',
          maxDurationSec: effectiveMaxDurationSec,
          sessionId: session.id,
          mode: params.mode,
          storeId: session.storeId ?? resolvedStoreId,
          storeName: session.storeName ?? resolvedStoreName,
          competitorLabel: session.competitorLabel ?? params.competitorLabel?.trim(),
          targetTabId: activeTab?.id,
          targetTabTitle: activeTab?.title || roomTitle,
          roomId: session.roomId || roomId,
          roomTitle: session.roomTitle || roomTitle,
          startedAt: session.startedAt || startedAt,
          elapsedSec: 0,
          chunkCount: 0,
          uploadedChunks: 0,
          mutedMonitor: Boolean(params.mutedMonitor),
          rmsLevel: 0,
          silenceWarning: false,
          explainingProduct: params.mode === 'own_review' ? this.latestExplainingProduct : undefined,
          recentTranscripts: [],
          lastError: undefined,
          lastAlert: undefined,
          stopReason: undefined,
          quotaSummary,
        });

        const abortAfterPersist = this.getStartAbortInfo(gen);
        if (abortAfterPersist) return abortAndCleanup(abortAfterPersist);

        if (activeTab?.id !== undefined) {
          await this.deps.notifyKeepaliveGuard?.(activeTab.id, true);
          const abortAfterKeepalive = this.getStartAbortInfo(gen);
          if (abortAfterKeepalive) return abortAndCleanup(abortAfterKeepalive);
        }

        return { ok: true, state: recordingState };
      }

      if (!activeTab?.id) {
        const msg = '未检测到可录制的浏览器标签页';
        const state = await this.persistState({ phase: 'idle', lastError: msg });
        return { ok: false, error: msg, state };
      }

      if (params.preAcquiredStreamId?.streamId) {
        streamId = params.preAcquiredStreamId.streamId;
        mediaSource = params.preAcquiredStreamId.mediaSource;

        const [createOutcome, ensureOutcome] = await Promise.allSettled([
          createSessionRequest(),
          this.deps.offscreen.ensureCreated(),
        ]);

        if (createOutcome.status === 'rejected') {
          throw createOutcome.reason;
        }
        const parsedCreate = await parseCreateSessionResponse(createOutcome.value);
        if (!parsedCreate.ok) {
          const abortAfterCreateFail = this.getStartAbortInfo(gen);
          if (abortAfterCreateFail) return abortAndCleanup(abortAfterCreateFail);
          return { ok: false, error: parsedCreate.error, state: parsedCreate.state };
        }

        session = parsedCreate.session;
        quotaSummary = parsedCreate.quotaSummary;
        initCreatedSession(session);

        const abortAfterCreate = this.getStartAbortInfo(gen);
        if (abortAfterCreate) return abortAndCleanup(abortAfterCreate);

        if (ensureOutcome.status === 'rejected') {
          throw ensureOutcome.reason;
        }
        const abortAfterEnsure = this.getStartAbortInfo(gen);
        if (abortAfterEnsure) return abortAndCleanup(abortAfterEnsure);
      } else if (isDouyinLiveTabUrl(tabUrl) && !isLiveControlUrl(tabUrl)) {
        const createResp = await createSessionRequest();
        const parsedCreate = await parseCreateSessionResponse(createResp);
        if (!parsedCreate.ok) {
          const abortAfterCreateFail = this.getStartAbortInfo(gen);
          if (abortAfterCreateFail) return abortAndCleanup(abortAfterCreateFail);
          return { ok: false, error: parsedCreate.error, state: parsedCreate.state };
        }

        session = parsedCreate.session;
        quotaSummary = parsedCreate.quotaSummary;
        initCreatedSession(session);

        const abortAfterCreate = this.getStartAbortInfo(gen);
        if (abortAfterCreate) return abortAndCleanup(abortAfterCreate);

        await this.deps.offscreen.ensureCreated();
        const abortAfterEnsure = this.getStartAbortInfo(gen);
        if (abortAfterEnsure) return abortAndCleanup(abortAfterEnsure);

        try {
          streamId = await this.deps.tabCapture.getMediaStreamId({ targetTabId: activeTab.id });
          mediaSource = 'tab';
        } catch (captureErr) {
          const abortAfterCaptureErr = this.getStartAbortInfo(gen);
          if (abortAfterCaptureErr) return abortAndCleanup(abortAfterCaptureErr);

          if (params.preferSidePanelDesktopPicker) {
            const sid = createdSessionId;
            createdSessionId = undefined;
            if (sid) {
              const errDetail =
                captureErr instanceof Error
                  ? captureErr.message
                  : 'tabCapture.getMediaStreamId failed';
              await this.finishSessionOnServer(authBase, authToken, sid, 'failed', errDetail);
            }
            const msg = '当前页面需通过浏览器选择标签页音频，请在弹窗中勾选标签页并共享音频';
            const state = await this.persistState({
              phase: 'idle',
              sessionId: undefined,
              targetTabId: undefined,
              rmsLevel: 0,
              silenceWarning: false,
              lastError: msg,
            });
            return { ok: false, needsDesktopPicker: true, error: msg, state };
          }

          const picked = await this.chooseDesktopTabStream(activeTab);
          streamId = picked.streamId;
          if (picked.error) streamAcquireError = picked.error;
          mediaSource = 'desktop';
        }

        const abortAfterStream = this.getStartAbortInfo(gen);
        if (abortAfterStream) return abortAndCleanup(abortAfterStream);

        if (!streamId) {
          const sid = createdSessionId;
          createdSessionId = undefined;
          if (sid) {
            await this.finishSessionOnServer(
              authBase,
              authToken,
              sid,
              'failed',
              streamAcquireError,
            );
          }
          const state = await this.persistState({
            phase: 'idle',
            sessionId: undefined,
            targetTabId: undefined,
            lastError: streamAcquireError,
          });
          return { ok: false, error: streamAcquireError, state };
        }
      } else {
        const picked = await this.chooseDesktopTabStream(activeTab);
        streamId = picked.streamId;
        if (picked.error) streamAcquireError = picked.error;
        mediaSource = 'desktop';

        const abortAfterStream = this.getStartAbortInfo(gen);
        if (abortAfterStream) return abortAndCleanup(abortAfterStream);

        if (!streamId) {
          const state = await this.persistState({ phase: 'idle', lastError: streamAcquireError });
          return { ok: false, error: streamAcquireError, state };
        }

        const createResp = await createSessionRequest();
        const parsedCreate = await parseCreateSessionResponse(createResp);
        if (!parsedCreate.ok) {
          const abortAfterCreateFail = this.getStartAbortInfo(gen);
          if (abortAfterCreateFail) return abortAndCleanup(abortAfterCreateFail);
          return { ok: false, error: parsedCreate.error, state: parsedCreate.state };
        }

        session = parsedCreate.session;
        quotaSummary = parsedCreate.quotaSummary;
        initCreatedSession(session);

        const abortAfterCreate = this.getStartAbortInfo(gen);
        if (abortAfterCreate) return abortAndCleanup(abortAfterCreate);

        await this.deps.offscreen.ensureCreated();
        const abortAfterEnsure = this.getStartAbortInfo(gen);
        if (abortAfterEnsure) return abortAndCleanup(abortAfterEnsure);
      }

      const effectiveMaxDurationSec = resolveEffectiveMaxDurationSec(
        params.maxDurationMin,
        quotaSummary?.maxSessionDurationMin,
      );

      const buildStartRecordingPayload = (
        targetStreamId: string,
        includeDummyVideo: boolean,
      ) => ({
        streamId: targetStreamId,
        mediaSource,
        ...(mediaSource === 'tab' ? { includeDummyVideo } : {}),
        mutedMonitor: Boolean(params.mutedMonitor),
        autoStopSilenceSec: Math.max(60, (quotaSummary?.autoStopSilenceMin ?? 10) * 60),
        maxSessionDurationSec: effectiveMaxDurationSec,
      });

      let offscreenRes = await this.deps.offscreen.sendCommand<{ ok?: boolean; error?: string }>(
        'OFFSCREEN_START_RECORDING',
        buildStartRecordingPayload(streamId, false),
      );

      if (offscreenRes?.ok) {
        offscreenStarted = true;
      }

      const abortAfterOffscreen = this.getStartAbortInfo(gen);
      if (abortAfterOffscreen) return abortAndCleanup(abortAfterOffscreen);

      if (!offscreenRes?.ok && mediaSource === 'tab') {
        try {
          const retryStreamId = await this.deps.tabCapture.getMediaStreamId({
            targetTabId: activeTab.id,
          });
          const abortAfterRetryStream = this.getStartAbortInfo(gen);
          if (abortAfterRetryStream) return abortAndCleanup(abortAfterRetryStream);
          if (retryStreamId) {
            offscreenRes = await this.deps.offscreen.sendCommand<{ ok?: boolean; error?: string }>(
              'OFFSCREEN_START_RECORDING',
              buildStartRecordingPayload(retryStreamId, true),
            );
            if (offscreenRes?.ok) {
              offscreenStarted = true;
            }
            const abortAfterRetryOffscreen = this.getStartAbortInfo(gen);
            if (abortAfterRetryOffscreen) return abortAndCleanup(abortAfterRetryOffscreen);
          }
        } catch {
          const abortAfterRetryErr = this.getStartAbortInfo(gen);
          if (abortAfterRetryErr) return abortAndCleanup(abortAfterRetryErr);
        }
      }

      if (!offscreenRes?.ok) {
        const errMsg = offscreenRes?.error || '启动 Offscreen 音频采集失败';
        const sid = createdSessionId;
        createdSessionId = undefined;
        if (sid) {
          await this.finishSessionOnServer(authBase, authToken, sid, 'failed', errMsg);
        }
        if (mediaSource === 'tab' && params.preferSidePanelDesktopPicker) {
          const pickerMsg = `当前浏览器静默采集标签页失败（${errMsg}），请点击右侧「选标签页录」直接选择直播间标签页并勾选「同时共享标签页音频」`;
          const state = await this.persistState({
            phase: 'idle',
            captureHost: undefined,
            sessionId: undefined,
            targetTabId: undefined,
            rmsLevel: 0,
            silenceWarning: false,
            lastError: pickerMsg,
          });
          return { ok: false, needsDesktopPicker: true, error: pickerMsg, state };
        }
        const state = await this.persistState({
          phase: 'idle',
          captureHost: undefined,
          sessionId: undefined,
          targetTabId: undefined,
          rmsLevel: 0,
          silenceWarning: false,
          lastError: errMsg,
        });
        return { ok: false, error: errMsg, state };
      }

      const recordingState = await this.persistState({
        phase: 'recording',
        captureHost: 'offscreen',
        maxDurationSec: effectiveMaxDurationSec,
        sessionId: session.id,
        mode: params.mode,
        storeId: session.storeId ?? resolvedStoreId,
        storeName: session.storeName ?? resolvedStoreName,
        competitorLabel: session.competitorLabel ?? params.competitorLabel?.trim(),
        targetTabId: activeTab.id,
        targetTabTitle: activeTab.title || roomTitle,
        roomId: session.roomId || roomId,
        roomTitle: session.roomTitle || roomTitle,
        startedAt: session.startedAt || startedAt,
        elapsedSec: 0,
        chunkCount: 0,
        uploadedChunks: 0,
        mutedMonitor: Boolean(params.mutedMonitor),
        rmsLevel: 0,
        silenceWarning: false,
        explainingProduct: params.mode === 'own_review' ? this.latestExplainingProduct : undefined,
        recentTranscripts: [],
        lastError: undefined,
        lastAlert: undefined,
        stopReason: undefined,
        quotaSummary,
      });

      const abortAfterPersist = this.getStartAbortInfo(gen);
      if (abortAfterPersist) return abortAndCleanup(abortAfterPersist);

      await this.deps.notifyKeepaliveGuard?.(activeTab.id, true);
      const abortAfterKeepalive = this.getStartAbortInfo(gen);
      if (abortAfterKeepalive) return abortAndCleanup(abortAfterKeepalive);

      return { ok: true, state: recordingState };
    } catch (err) {
      const msg = err instanceof Error ? err.message : '启动录音失败';
      if (offscreenStarted) {
        offscreenStarted = false;
        await this.deps.offscreen
          .sendCommand('OFFSCREEN_STOP_RECORDING', { flush: false })
          .catch(() => undefined);
        await this.deps.offscreen.close?.().catch(() => undefined);
      }
      if (createdSessionId && authBase && authToken) {
        const sid = createdSessionId;
        createdSessionId = undefined;
        await this.finishSessionOnServer(authBase, authToken, sid, 'failed', msg);
      }
      if (acquiredTabId !== undefined) {
        try {
          await this.deps.notifyKeepaliveGuard?.(acquiredTabId, false);
        } catch {
          // ignore
        }
      }
      const state = await this.persistState({
        phase: 'idle',
        sessionId: undefined,
        targetTabId: undefined,
        lastError: msg,
      });
      return { ok: false, error: msg, state };
    }
  }

  private chooseDesktopTabStream(
    activeTab: chrome.tabs.Tab,
  ): Promise<{ streamId: string; error?: string }> {
    return new Promise<{ streamId: string; error?: string }>((resolve) => {
      try {
        this.deps.desktopCapture.chooseDesktopMedia(['tab', 'audio'], activeTab, (streamId, options) => {
          if (!streamId) {
            resolve({ streamId: '', error: '已取消选择录制标签页' });
            return;
          }
          if (options?.canRequestAudioTrack === false) {
            resolve({
              streamId: '',
              error: '请在共享弹窗中勾选「同时共享标签页音频」',
            });
            return;
          }
          resolve({ streamId });
        });
      } catch {
        resolve({ streamId: '', error: '已取消选择录制标签页' });
      }
    });
  }

  private async normalizeToIdleState(): Promise<void> {
    if (this.state.phase !== 'idle') {
      await this.persistState({
        phase: 'idle',
        captureHost: undefined,
        maxDurationSec: undefined,
        sessionId: undefined,
        targetTabId: undefined,
        rmsLevel: 0,
        silenceWarning: false,
      });
    }
  }

  async stop(
    reason: AudioRecordingStopReason = 'manual',
    alertMessage?: string,
    flushedChunk?: OffscreenAudioChunkPayload | null,
  ): Promise<{ ok: boolean; state: ExtensionAudioRecordingState }> {
    if (this.quotaStopPromise) {
      try {
        await this.quotaStopPromise;
      } catch {
        // ignore
      }
      await this.normalizeToIdleState();
      return { ok: true, state: this.getState() };
    }
    if (this.inFlightTransition === 'starting' && this.startPromise) {
      this.pendingStartAbort = {
        generation: this.startGeneration,
        reason,
        alertMessage,
      };
      await this.startPromise;
      if (this.state.phase === 'idle') {
        return { ok: true, state: this.getState() };
      }
    }
    if (this.inFlightTransition === 'stopping' && this.stopPromise) {
      return this.stopPromise;
    }

    await this.ensureHydrated();

    if (this.quotaStopPromise) {
      try {
        await this.quotaStopPromise;
      } catch {
        // ignore
      }
      await this.normalizeToIdleState();
      return { ok: true, state: this.getState() };
    }
    if (this.inFlightTransition === 'starting' && this.startPromise) {
      this.pendingStartAbort = {
        generation: this.startGeneration,
        reason,
        alertMessage,
      };
      await this.startPromise;
      if (this.state.phase === 'idle') {
        return { ok: true, state: this.getState() };
      }
    }
    if (this.inFlightTransition === 'stopping' && this.stopPromise) {
      return this.stopPromise;
    }
    if (this.state.phase === 'idle') {
      return { ok: true, state: this.getState() };
    }

    this.inFlightTransition = 'stopping';
    const exec = this.runStop(reason, alertMessage, flushedChunk).finally(() => {
      if (this.stopPromise === exec) {
        this.stopPromise = null;
      }
      if (this.inFlightTransition === 'stopping') {
        this.inFlightTransition = null;
      }
    });
    this.stopPromise = exec;
    return exec;
  }

  private async runStop(
    reason: AudioRecordingStopReason,
    alertMessage?: string,
    externalFlushedChunk?: OffscreenAudioChunkPayload | null,
  ): Promise<{ ok: boolean; state: ExtensionAudioRecordingState }> {
    const sessionId = this.state.sessionId;
    const targetTabId = this.state.targetTabId;
    const currentMode = this.state.mode;
    const isSidePanelHost = this.state.captureHost === 'sidepanel';
    const explainingSnapshot =
      currentMode === 'own_review' ? this.state.explainingProduct : undefined;

    if (this.quotaExhaustedStopTriggered || this.quotaStopPromise) {
      try {
        if (this.quotaStopPromise) {
          await this.quotaStopPromise;
        }
        await this.uploadQueue;
      } catch {
        // ignore
      }
      await this.normalizeToIdleState();
      return { ok: true, state: this.getState() };
    }

    await this.persistState({ phase: 'stopping' });

    const finalChunk = isSidePanelHost
      ? externalFlushedChunk ?? null
      : (
          await this.deps.offscreen
            .sendCommand<{ ok?: boolean; flushedChunk?: OffscreenAudioChunkPayload | null }>(
              'OFFSCREEN_STOP_RECORDING',
              { flush: reason !== 'quota_exhausted' },
            )
            .catch(() => ({ ok: false, flushedChunk: null }))
        )?.flushedChunk ?? null;

    if (finalChunk && reason !== 'quota_exhausted' && !this.quotaExhaustedStopTriggered) {
      this.enqueueChunkUpload(finalChunk, explainingSnapshot);
    }

    try {
      if (this.quotaStopPromise) {
        await this.quotaStopPromise;
      }
      await this.uploadQueue;
    } catch {
      // ignore
    }

    if (this.quotaExhaustedStopTriggered) {
      await this.normalizeToIdleState();
      return { ok: true, state: this.getState() };
    }

    if (sessionId) {
      const auth = await this.deps.getAuth();
      const base = auth.serverUrl.trim().replace(/\/+$/, '');
      if (base && auth.token) {
        await this.finishSessionOnServer(
          base,
          auth.token,
          sessionId,
          mapStopReasonToServerStatus(reason),
          reason,
        );
      }
    }

    if (targetTabId !== undefined) {
      try {
        await this.deps.notifyKeepaliveGuard?.(targetTabId, false);
      } catch {
        // ignore
      }
    }

    if (!isSidePanelHost) {
      try {
        await this.deps.offscreen.close?.();
      } catch {
        // ignore
      }
    }

    const finalState = await this.persistState({
      phase: 'idle',
      captureHost: undefined,
      maxDurationSec: undefined,
      sessionId: undefined,
      targetTabId: undefined,
      rmsLevel: 0,
      silenceWarning: false,
      stopReason: reason,
      ...(alertMessage ? { lastAlert: alertMessage, lastError: alertMessage } : {}),
    });
    return { ok: true, state: finalState };
  }

  async setMutedMonitor(muted: boolean): Promise<ExtensionAudioRecordingState> {
    await this.ensureHydrated();
    const next = await this.persistState({ mutedMonitor: Boolean(muted) });
    if (
      this.state.captureHost !== 'sidepanel' &&
      (this.state.phase === 'recording' || this.state.phase === 'starting')
    ) {
      await this.deps.offscreen
        .sendCommand('OFFSCREEN_SET_MUTE', { muted: Boolean(muted) })
        .catch(() => undefined);
    }
    return next;
  }

  async handleLevelFromOffscreen(payload: OffscreenAudioLevelPayload): Promise<void> {
    await this.ensureHydrated();
    if (this.state.phase !== 'recording') return;
    const now = Date.now();
    const shouldWriteStorage = now - this.lastLevelPersistAt >= 5000;
    if (shouldWriteStorage) {
      this.lastLevelPersistAt = now;
    }
    await this.persistState(
      {
        rmsLevel: Number.isFinite(payload.rmsLevel) ? payload.rmsLevel : 0,
        elapsedSec: Number.isFinite(payload.elapsedSec) ? payload.elapsedSec : this.state.elapsedSec,
        silenceWarning: Boolean(payload.silenceWarning),
      },
      shouldWriteStorage,
    );
  }

  async handleChunkFromOffscreen(payload: OffscreenAudioChunkPayload): Promise<void> {
    await this.ensureHydrated();
    const explainingSnapshot =
      this.state.mode === 'own_review'
        ? payload.explainingProduct ?? this.state.explainingProduct ?? this.latestExplainingProduct
        : undefined;
    this.enqueueChunkUpload(payload, explainingSnapshot);
    await this.uploadQueue;
  }

  async handleAutoStopFromOffscreen(
    reason: AudioRecordingStopReason,
    flushedChunk?: OffscreenAudioChunkPayload | null,
  ): Promise<{ ok: boolean; state: ExtensionAudioRecordingState }> {
    await this.ensureHydrated();
    if (this.state.phase === 'idle' || this.inFlightTransition === 'stopping') {
      return { ok: true, state: this.getState() };
    }
    if (flushedChunk && !this.quotaExhaustedStopTriggered) {
      const explainingSnapshot =
        this.state.mode === 'own_review'
          ? this.state.explainingProduct || this.latestExplainingProduct
          : undefined;
      this.enqueueChunkUpload(flushedChunk, explainingSnapshot);
    }
      const maxLabel = this.state.maxDurationSec
        ? `已达设定录制时长（${Math.round(this.state.maxDurationSec / 60)} 分钟），录音已自动停止`
        : '单场录音已达最大时长上限，录音已自动停止';
      const alertByReason: Partial<Record<AudioRecordingStopReason, string>> = {
        silence_timeout: '直播间连续静音已达上限，录音已自动停止',
        max_duration: maxLabel,
        track_ended: '采集标签页音频流已结束，录音已自动停止',
      };
    return this.stop(reason, alertByReason[reason]);
  }

  async notifyExplainingProductChanged(meta?: AudioExplainingProductMeta): Promise<void> {
    this.latestExplainingProduct = meta;
    await this.ensureHydrated();
    if (this.state.phase !== 'recording' || this.state.mode !== 'own_review') {
      return;
    }
    if (isSameExplainingProduct(this.state.explainingProduct, meta)) {
      return;
    }

    if (this.state.captureHost === 'sidepanel') {
      await this.persistState({ explainingProduct: meta });
      return;
    }

    const prevExplaining = this.state.explainingProduct;
    try {
      const flushRes = await this.deps.offscreen.sendCommand<{
        ok?: boolean;
        chunk?: OffscreenAudioChunkPayload | null;
      }>('OFFSCREEN_FLUSH_PRODUCT_SWITCH');

      await this.persistState({ explainingProduct: meta });

      if (flushRes?.chunk && !this.quotaExhaustedStopTriggered) {
        this.enqueueChunkUpload(flushRes.chunk, prevExplaining);
      }
    } catch {
      await this.persistState({ explainingProduct: meta });
    }
  }

  async handleUserPermissionsUpdated(user: CloudUserPublic): Promise<void> {
    await this.ensureHydrated();
    if (
      !canUserRecordLiveAudio(user) &&
      (this.inFlightTransition === 'starting' ||
        this.state.phase === 'recording' ||
        this.state.phase === 'starting')
    ) {
      await this.stop('permission_revoked', '您的直播音频录制权限已被管理员关闭，录音已自动停止');
    }
  }

  private enqueueChunkUpload(
    payload: OffscreenAudioChunkPayload,
    explainingProduct?: AudioExplainingProductMeta,
  ): void {
    this.uploadQueue = this.uploadQueue
      .then(() => this.uploadChunkWithRetry(payload, explainingProduct))
      .catch(() => {
        // Keep queue chain alive across unexpected rejections
      });
  }

  private async uploadChunkWithRetry(
    payload: OffscreenAudioChunkPayload,
    explainingProduct?: AudioExplainingProductMeta,
  ): Promise<void> {
    if (this.quotaExhaustedStopTriggered || !this.state.sessionId) return;
    const sessionId = this.state.sessionId;
    const targetTabId = this.state.targetTabId;
    const auth = await this.deps.getAuth();
    const base = auth.serverUrl.trim().replace(/\/+$/, '');
    if (!base || !auth.token) return;

    const body = JSON.stringify({
      chunkIndex: payload.chunkIndex,
      startOffsetSec: payload.startOffsetSec,
      endOffsetSec: payload.endOffsetSec,
      durationSec: payload.durationSec,
      wavBase64: payload.wavBase64,
      ...(explainingProduct ? { explainingProduct } : {}),
    });

    const maxAttempts = 1 + this.retryDelaysMs.length;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (this.quotaExhaustedStopTriggered) return;

      try {
        const resp = await this.deps.fetch(
          `${base}/api/client/audio/sessions/${encodeURIComponent(sessionId)}/chunks`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${auth.token}`,
            },
            body,
          },
        );

        const data = (await resp.json().catch(() => ({}))) as {
          ok?: boolean;
          code?: string;
          error?: string;
          quotaSummary?: ClientAudioQuotaSummary;
          chunk?: {
            chunkIndex: number;
            transcriptText: string;
            asrAccountName: string;
            asrEngine: AsrEngineKind;
            createdAt: number;
          };
        };

        if (resp.status === 429 && data.code === 'ASR_POOL_EXHAUSTED') {
          await this.handleQuotaExhaustedDuringUpload(
            base,
            auth.token,
            sessionId,
            targetTabId,
            data.error || '云端 ASR 额度已耗尽，录音已自动停止',
            data.quotaSummary,
          );
          return;
        }

        if ((resp.status === 429 || resp.status === 503 || resp.status >= 500) && attempt < maxAttempts - 1) {
          await sleep(this.retryDelaysMs[attempt] ?? 800);
          continue;
        }

        if (!resp.ok || !data.ok) {
          await this.persistState({
            lastError: data.error || `音频切片上传失败 (${resp.status})`,
            ...(data.quotaSummary ? { quotaSummary: data.quotaSummary } : {}),
          });
          return;
        }

        const transcriptEntry = data.chunk
          ? {
              chunkIndex: data.chunk.chunkIndex,
              text: data.chunk.transcriptText || '',
              engine: data.chunk.asrEngine,
              accountName: data.chunk.asrAccountName,
              at: data.chunk.createdAt || Date.now(),
            }
          : null;

        const nextTranscripts = transcriptEntry
          ? [transcriptEntry, ...this.state.recentTranscripts].slice(0, 5)
          : this.state.recentTranscripts;

        await this.persistState({
          chunkCount: Math.max(this.state.chunkCount, payload.chunkIndex + 1),
          uploadedChunks: this.state.uploadedChunks + 1,
          recentTranscripts: nextTranscripts,
          lastError: undefined,
          ...(data.quotaSummary ? { quotaSummary: data.quotaSummary } : {}),
        });
        return;
      } catch (err) {
        if (attempt < maxAttempts - 1) {
          await sleep(this.retryDelaysMs[attempt] ?? 800);
          continue;
        }
        await this.persistState({
          lastError: err instanceof Error ? err.message : '音频切片上传网络失败',
        });
      }
    }
  }

  private async handleQuotaExhaustedDuringUpload(
    base: string,
    token: string,
    sessionId: string,
    targetTabId: number | undefined,
    alertMsg: string,
    quotaSummary?: ClientAudioQuotaSummary,
  ): Promise<void> {
    if (this.quotaStopPromise) {
      return this.quotaStopPromise;
    }
    this.quotaExhaustedStopTriggered = true;
    const isSidePanelHost = this.state.captureHost === 'sidepanel';
    const exec = (async () => {
      if (!isSidePanelHost) {
        try {
          await this.deps.offscreen.sendCommand('OFFSCREEN_STOP_RECORDING', { flush: false });
        } catch {
          // ignore
        }
      }
      await this.finishSessionOnServer(
        base,
        token,
        sessionId,
        'stopped_quota_exhausted',
        'quota_exhausted',
      );
      if (targetTabId !== undefined) {
        try {
          await this.deps.notifyKeepaliveGuard?.(targetTabId, false);
        } catch {
          // ignore
        }
      }
      if (!isSidePanelHost) {
        try {
          await this.deps.offscreen.close?.();
        } catch {
          // ignore
        }
      }
      await this.persistState({
        phase: 'idle',
        captureHost: undefined,
        maxDurationSec: undefined,
        sessionId: undefined,
        targetTabId: undefined,
        rmsLevel: 0,
        silenceWarning: false,
        stopReason: 'quota_exhausted',
        lastError: alertMsg,
        lastAlert: alertMsg,
        ...(quotaSummary ? { quotaSummary } : {}),
      });
    })().finally(() => {
      if (this.quotaStopPromise === exec) {
        this.quotaStopPromise = null;
      }
    });
    this.quotaStopPromise = exec;
    return exec;
  }

  private async finishSessionOnServer(
    base: string,
    token: string,
    sessionId: string,
    status:
      | 'completed'
      | 'stopped_quota_exhausted'
      | 'stopped_silence'
      | 'stopped_max_duration'
      | 'failed',
    stopReason?: string,
  ): Promise<void> {
    try {
      const resp = await this.deps.fetch(
        `${base}/api/client/audio/sessions/${encodeURIComponent(sessionId)}/finish`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            status,
            ...(stopReason ? { stopReason } : {}),
          }),
        },
      );
      const data = (await resp.json().catch(() => ({}))) as {
        quotaSummary?: ClientAudioQuotaSummary;
      };
      if (data.quotaSummary) {
        await this.persistState({ quotaSummary: data.quotaSummary }, false);
      }
    } catch {
      // Best-effort finish on server
    }
  }
}
