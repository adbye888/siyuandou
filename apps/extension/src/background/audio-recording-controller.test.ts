import { describe, expect, it, vi } from 'vitest';
import type { CloudUserPublic } from '@douyin-assistant/shared';
import {
  AUDIO_RECORDING_STATE_STORAGE_KEY,
  AudioRecordingController,
  type AudioRecordingControllerDeps,
} from './audio-recording-controller.js';

function makeUser(canRecordLiveAudio: boolean): CloudUserPublic {
  return {
    id: 'u_op_1',
    username: 'op1',
    displayName: '运营一号',
    role: 'operator',
    isSuperAdmin: false,
    enabled: true,
    createdAt: 1000,
    featurePermissions: {
      canRecordLiveAudio,
      canAutoSendAiReply: false,
    },
  };
}

function createHarness(overrides: Partial<{
  user: CloudUserPublic | null;
  activeTab: Partial<chrome.tabs.Tab> | null;
  tabCaptureError: Error | null;
  desktopStreamId: string;
  fetchImpl: typeof fetch;
}> = {}) {
  const storageMap = new Map<string, unknown>();
  const offscreenCommands: Array<{ type: string; payload?: unknown }> = [];
  const stateUpdates: Array<Record<string, unknown>> = [];
  const keepaliveCalls: Array<{ tabId: number; active: boolean }> = [];

  const user = overrides.user === undefined ? makeUser(true) : overrides.user;
  const activeTab: chrome.tabs.Tab | null =
    overrides.activeTab === undefined
      ? ({
          id: 101,
          url: 'https://live.douyin.com/123456',
          title: '测试直播间',
        } as chrome.tabs.Tab)
      : (overrides.activeTab as chrome.tabs.Tab | null);

  const getMediaStreamId = vi.fn(async () => {
    if (overrides.tabCaptureError) {
      throw overrides.tabCaptureError;
    }
    await new Promise((r) => setTimeout(r, 15));
    return 'tab_stream_123';
  });

  const chooseDesktopMedia = vi.fn(
    (
      _sources: Array<'tab' | 'window' | 'screen' | 'audio'>,
      _targetTab: chrome.tabs.Tab | undefined,
      cb: (streamId: string) => void,
    ) => {
      cb(overrides.desktopStreamId ?? 'desktop_stream_456');
      return 1;
    },
  );

  const defaultFetch: typeof fetch = vi.fn(async (input) => {
    const url = String(input);
    if (url.endsWith('/api/client/audio/sessions')) {
      return new Response(
        JSON.stringify({
          ok: true,
          session: {
            id: 'sess_1',
            mode: 'own_review',
            status: 'recording',
            createdByUserId: 'u_op_1',
            createdByName: '运营一号',
            roomId: '123456',
            roomTitle: '测试直播间',
            startedAt: 1000,
            totalDurationSec: 0,
            chunkCount: 0,
            totalCharCount: 0,
            explainingLinks: [],
            updatedAt: 1000,
            chunks: [],
          },
          quotaSummary: {
            status: 'available',
            monthKey: '2026-12',
            totalRemainingSec: 18000,
            flashRemainingSec: 18000,
            recFileRemainingSec: 36000,
            activeAccountCount: 1,
            maxSessionDurationMin: 180,
            autoStopSilenceMin: 10,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/chunks')) {
      return new Response(
        JSON.stringify({
          ok: true,
          chunk: {
            chunkIndex: 0,
            startOffsetSec: 0,
            endOffsetSec: 60,
            durationSec: 60,
            transcriptText: '测试话术文本',
            asrAccountId: 'asr_1',
            asrAccountName: '主账号',
            asrEngine: 'flash',
            status: 'transcribed',
            createdAt: 2000,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/finish')) {
      return new Response(
        JSON.stringify({
          ok: true,
          session: { id: 'sess_1', status: 'completed' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as unknown as typeof fetch;

  const fetchMock = overrides.fetchImpl ?? defaultFetch;

  const deps: AudioRecordingControllerDeps = {
    sessionStorage: {
      get: async (keys) => {
        const list = Array.isArray(keys) ? keys : [keys];
        const out: Record<string, unknown> = {};
        for (const k of list) {
          if (storageMap.has(k)) out[k] = storageMap.get(k);
        }
        return out;
      },
      set: async (items) => {
        for (const [k, v] of Object.entries(items)) {
          storageMap.set(k, v);
        }
      },
    },
    tabCapture: {
      getMediaStreamId,
    },
    desktopCapture: {
      chooseDesktopMedia,
    },
    offscreen: {
      ensureCreated: vi.fn(async () => undefined),
      sendCommand: vi.fn(async (type: string, payload?: unknown) => {
        offscreenCommands.push({ type, payload });
        return { ok: true };
      }) as unknown as AudioRecordingControllerDeps['offscreen']['sendCommand'],
      close: vi.fn(async () => undefined),
    },
    tabs: {
      queryActive: vi.fn(async () => activeTab),
    },
    fetch: fetchMock,
    getAuth: vi.fn(async () => ({
      serverUrl: 'http://127.0.0.1:3900',
      token: 'jwt_test_token',
      user,
      roomMeta: {
        roomId: '123456',
        roomTitle: '测试直播间',
        url: activeTab?.url || '',
      },
      storeId: 'store_1',
      storeName: '默认店铺',
    })),
    onStateChange: (state) => {
      stateUpdates.push({ ...state });
    },
    notifyKeepaliveGuard: (tabId, active) => {
      keepaliveCalls.push({ tabId, active });
    },
    retryDelaysMs: [0, 0],
  };

  const controller = new AudioRecordingController(deps);

  return {
    controller,
    storageMap,
    offscreenCommands,
    stateUpdates,
    keepaliveCalls,
    getMediaStreamId,
    chooseDesktopMedia,
    fetchMock,
  };
}

describe('AudioRecordingController', () => {
  it('rejects start() immediately when !canUserRecordLiveAudio without touching tabCapture or server', async () => {
    const h = createHarness({ user: makeUser(false) });

    const res = await h.controller.start({ mode: 'own_review' });

    expect(res.ok).toBe(false);
    expect(res.error).toContain('授权');
    expect(res.state.phase).toBe('idle');
    expect(h.getMediaStreamId).not.toHaveBeenCalled();
    expect(h.chooseDesktopMedia).not.toHaveBeenCalled();
    expect(h.fetchMock).not.toHaveBeenCalled();
  });

  it('prevents double-click race by locking starting state synchronously so only one tabCapture call runs', async () => {
    const h = createHarness();

    const [r1, r2] = await Promise.all([
      h.controller.start({ mode: 'own_review' }),
      h.controller.start({ mode: 'own_review' }),
    ]);

    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(false);
    expect(r2.error).toContain('操作进行中');
    expect(h.getMediaStreamId).toHaveBeenCalledTimes(1);
    expect(h.keepaliveCalls).toEqual([{ tabId: 101, active: true }]);
    const persisted = h.storageMap.get(AUDIO_RECORDING_STATE_STORAGE_KEY) as { phase?: string };
    expect(persisted?.phase).toBe('recording');
  });

  it('falls back to desktopCapture.chooseDesktopMedia when active tab is buyin.jinritemai.com', async () => {
    const activeTab = {
      id: 202,
      url: 'https://buyin.jinritemai.com/dashboard/live/control',
      title: '百应直播中控台',
    };
    const h = createHarness({ activeTab });

    const res = await h.controller.start({ mode: 'own_review' });

    expect(res.ok).toBe(true);
    expect(h.getMediaStreamId).not.toHaveBeenCalled();
    expect(h.chooseDesktopMedia).toHaveBeenCalledTimes(1);
    expect(h.chooseDesktopMedia.mock.calls[0]?.[0]).toEqual(['tab', 'audio']);
    expect(h.chooseDesktopMedia.mock.calls[0]?.[1]).toEqual(activeTab);

    const startCmd = h.offscreenCommands.find((c) => c.type === 'OFFSCREEN_START_RECORDING');
    expect(startCmd?.payload).toMatchObject({
      streamId: 'desktop_stream_456',
      mediaSource: 'desktop',
    });
  });

  it('falls back to desktopCapture when tabCapture throws "Extension has not been invoked"', async () => {
    const activeTab = {
      id: 303,
      url: 'https://live.douyin.com/999888',
      title: '抖音直播间',
    };
    const h = createHarness({
      activeTab,
      tabCaptureError: new Error('Extension has not been invoked for the current page'),
    });

    const res = await h.controller.start({ mode: 'competitor_deconstruct', competitorLabel: '竞品A' });

    expect(res.ok).toBe(true);
    expect(h.getMediaStreamId).toHaveBeenCalledTimes(1);
    expect(h.chooseDesktopMedia).toHaveBeenCalledTimes(1);
    expect(h.chooseDesktopMedia.mock.calls[0]?.[1]).toEqual(activeTab);

    const startCmd = h.offscreenCommands.find((c) => c.type === 'OFFSCREEN_START_RECORDING');
    expect(startCmd?.payload).toMatchObject({
      streamId: 'desktop_stream_456',
      mediaSource: 'desktop',
    });
  });

  it('retries transient 503 ASR_TEMPORARY_UNAVAILABLE up to 2x and succeeds without stopping recording', async () => {
    let chunkAttempts = 0;
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/client/audio/sessions')) {
        return new Response(
          JSON.stringify({
            ok: true,
            session: { id: 'sess_retry', startedAt: 1000 },
            quotaSummary: {
              status: 'available',
              monthKey: '2026-12',
              totalRemainingSec: 18000,
              flashRemainingSec: 18000,
              recFileRemainingSec: 36000,
              activeAccountCount: 1,
              maxSessionDurationMin: 180,
              autoStopSilenceMin: 10,
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/chunks')) {
        chunkAttempts += 1;
        if (chunkAttempts <= 2) {
          return new Response(
            JSON.stringify({ ok: false, code: 'ASR_TEMPORARY_UNAVAILABLE', error: 'ASR 临时波动' }),
            { status: 503 },
          );
        }
        return new Response(
          JSON.stringify({
            ok: true,
            chunk: {
              chunkIndex: 0,
              transcriptText: '重试成功转写文本',
              asrAccountName: '备用账号',
              asrEngine: 'flash',
              status: 'transcribed',
              createdAt: 3000,
            },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const h = createHarness({ fetchImpl: fetchSpy });
    const started = await h.controller.start({ mode: 'own_review' });
    expect(started.ok).toBe(true);

    await h.controller.handleChunkFromOffscreen({
      chunkIndex: 0,
      startOffsetSec: 0,
      endOffsetSec: 60,
      durationSec: 60,
      wavBase64: 'UklGRg==',
    });

    expect(chunkAttempts).toBe(3);
    const state = h.controller.getState();
    expect(state.phase).toBe('recording');
    expect(state.uploadedChunks).toBe(1);
    expect(state.recentTranscripts[0]?.text).toBe('重试成功转写文本');
  });

  it('immediately stops recording, calls /finish with stopped_quota_exhausted, unlocks state, and sets alert on 429 ASR_POOL_EXHAUSTED', async () => {
    const finishBodies: Array<Record<string, unknown>> = [];
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/client/audio/sessions')) {
        return new Response(
          JSON.stringify({
            ok: true,
            session: { id: 'sess_429', startedAt: 1000 },
            quotaSummary: {
              status: 'warning',
              monthKey: '2026-12',
              totalRemainingSec: 120,
              flashRemainingSec: 120,
              recFileRemainingSec: 0,
              activeAccountCount: 1,
              maxSessionDurationMin: 180,
              autoStopSilenceMin: 10,
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/chunks')) {
        return new Response(
          JSON.stringify({
            ok: false,
            code: 'ASR_POOL_EXHAUSTED',
            error: '本月所有腾讯云 ASR 免费额度已耗尽',
          }),
          { status: 429 },
        );
      }
      if (url.includes('/finish')) {
        finishBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
        return new Response(
          JSON.stringify({
            ok: true,
            session: { id: 'sess_429', status: 'stopped_quota_exhausted' },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const h = createHarness({ fetchImpl: fetchSpy });
    const started = await h.controller.start({ mode: 'own_review' });
    expect(started.ok).toBe(true);

    await h.controller.handleChunkFromOffscreen({
      chunkIndex: 0,
      startOffsetSec: 0,
      endOffsetSec: 60,
      durationSec: 60,
      wavBase64: 'UklGRg==',
    });

    const stopCmd = h.offscreenCommands.find((c) => c.type === 'OFFSCREEN_STOP_RECORDING');
    expect(stopCmd).toBeDefined();
    expect(finishBodies).toHaveLength(1);
    expect(finishBodies[0]?.status).toBe('stopped_quota_exhausted');
    expect(h.keepaliveCalls).toContainEqual({ tabId: 101, active: false });

    const finalState = h.controller.getState();
    expect(finalState.phase).toBe('idle');
    expect(finalState.stopReason).toBe('quota_exhausted');
    expect(finalState.lastAlert).toContain('额度已耗尽');
  });

  it('flushes active chunk with previous explainingProduct on product switch in own_review mode', async () => {
    const chunkBodies: Array<Record<string, unknown>> = [];
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/client/audio/sessions')) {
        return new Response(
          JSON.stringify({
            ok: true,
            session: { id: 'sess_prod', startedAt: 1000 },
            quotaSummary: {
              status: 'available',
              monthKey: '2026-12',
              totalRemainingSec: 18000,
              flashRemainingSec: 18000,
              recFileRemainingSec: 36000,
              activeAccountCount: 1,
              maxSessionDurationMin: 180,
              autoStopSilenceMin: 10,
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/chunks')) {
        chunkBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
        return new Response(
          JSON.stringify({
            ok: true,
            chunk: {
              chunkIndex: 0,
              transcriptText: '一号款讲解',
              asrAccountName: '主账号',
              asrEngine: 'flash',
              status: 'transcribed',
              createdAt: 2000,
            },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const h = createHarness({ fetchImpl: fetchSpy });
    const sendCmd = vi.fn(async (type: string) => {
      if (type === 'OFFSCREEN_FLUSH_PRODUCT_SWITCH') {
        return {
          ok: true,
          chunk: {
            chunkIndex: 0,
            startOffsetSec: 0,
            endOffsetSec: 20,
            durationSec: 20,
            wavBase64: 'UklGRg==',
          },
        };
      }
      return { ok: true };
    });
    // Override offscreen command handler cleanly
    const controller = new AudioRecordingController({
      sessionStorage: {
        get: async (keys) => {
          const list = Array.isArray(keys) ? keys : [keys];
          const out: Record<string, unknown> = {};
          for (const k of list) {
            if (h.storageMap.has(k)) out[k] = h.storageMap.get(k);
          }
          return out;
        },
        set: async (items) => {
          for (const [k, v] of Object.entries(items)) h.storageMap.set(k, v);
        },
      },
      tabCapture: { getMediaStreamId: h.getMediaStreamId },
      desktopCapture: { chooseDesktopMedia: h.chooseDesktopMedia },
      offscreen: {
        ensureCreated: async () => undefined,
        sendCommand: sendCmd as unknown as AudioRecordingControllerDeps['offscreen']['sendCommand'],
      },
      tabs: {
        queryActive: async () =>
          ({ id: 101, url: 'https://live.douyin.com/123456', title: '直播间' }) as chrome.tabs.Tab,
      },
      fetch: fetchSpy,
      getAuth: async () => ({
        serverUrl: 'http://127.0.0.1:3900',
        token: 'jwt_test_token',
        user: makeUser(true),
        explainingProduct: { linkIndex: 1, linkNo: '1号链接', title: '旧款' },
      }),
      retryDelaysMs: [0, 0],
    });

    await controller.start({ mode: 'own_review' });
    await controller.notifyExplainingProductChanged({
      linkIndex: 2,
      linkNo: '2号链接',
      title: '新款',
    });
    await controller.stop('manual');

    expect(sendCmd).toHaveBeenCalledWith('OFFSCREEN_FLUSH_PRODUCT_SWITCH');
    expect(chunkBodies).toHaveLength(1);
    expect(chunkBodies[0]?.explainingProduct).toEqual({
      linkIndex: 1,
      linkNo: '1号链接',
      title: '旧款',
    });
    expect(controller.getState().explainingProduct).toEqual({
      linkIndex: 2,
      linkNo: '2号链接',
      title: '新款',
    });
  });

  it('stops active recording when WS USER_PERMISSIONS_UPDATED revokes canRecordLiveAudio', async () => {
    const h = createHarness();
    const started = await h.controller.start({ mode: 'own_review' });
    expect(started.ok).toBe(true);

    await h.controller.handleUserPermissionsUpdated(makeUser(false));

    expect(h.controller.getState().phase).toBe('idle');
    expect(h.controller.getState().lastAlert).toContain('权限');
  });

  it('shares one ensureHydrated promise across concurrent cold calls and reconciles stale starting/recording locks', async () => {
    const storageMap = new Map<string, unknown>([
      [
        AUDIO_RECORDING_STATE_STORAGE_KEY,
        {
          phase: 'starting',
          sessionId: 'stale_sess',
          elapsedSec: 12,
          chunkCount: 0,
          uploadedChunks: 0,
          mutedMonitor: false,
          rmsLevel: 0,
          silenceWarning: false,
          recentTranscripts: [],
          updatedAt: 500,
        },
      ],
    ]);
    const getSpy = vi.fn(async (keys: string | string[]) => {
      await new Promise((r) => setTimeout(r, 15));
      const list = Array.isArray(keys) ? keys : [keys];
      const out: Record<string, unknown> = {};
      for (const k of list) {
        if (storageMap.has(k)) out[k] = storageMap.get(k);
      }
      return out;
    });
    const setSpy = vi.fn(async (items: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(items)) storageMap.set(k, v);
    });

    const controller = new AudioRecordingController({
      sessionStorage: { get: getSpy, set: setSpy },
      tabCapture: { getMediaStreamId: vi.fn(async () => 's1') },
      desktopCapture: { chooseDesktopMedia: vi.fn() },
      offscreen: {
        ensureCreated: vi.fn(async () => undefined),
        sendCommand: vi.fn(async () => ({ ok: true })) as unknown as AudioRecordingControllerDeps['offscreen']['sendCommand'],
      },
      tabs: { queryActive: vi.fn(async () => null) },
      fetch: vi.fn() as unknown as typeof fetch,
      getAuth: vi.fn(async () => ({ serverUrl: '', token: '', user: makeUser(true) })),
      retryDelaysMs: [0, 0],
    });

    const [s1, s2] = await Promise.all([controller.ensureHydrated(), controller.ensureHydrated()]);
    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(s1.phase).toBe('idle');
    expect(s2.phase).toBe('idle');
    expect((storageMap.get(AUDIO_RECORDING_STATE_STORAGE_KEY) as { phase: string }).phase).toBe('idle');

    // Also reconcile stale 'recording' when offscreen.hasDocument() returns false
    const storageMap2 = new Map<string, unknown>([
      [
        AUDIO_RECORDING_STATE_STORAGE_KEY,
        {
          phase: 'recording',
          sessionId: 'orphan_sess',
          elapsedSec: 50,
          chunkCount: 1,
          uploadedChunks: 1,
          mutedMonitor: false,
          rmsLevel: 0.2,
          silenceWarning: false,
          recentTranscripts: [],
          updatedAt: 500,
        },
      ],
    ]);
    const controller2 = new AudioRecordingController({
      sessionStorage: {
        get: async (keys) => {
          const list = Array.isArray(keys) ? keys : [keys];
          const out: Record<string, unknown> = {};
          for (const k of list) {
            if (storageMap2.has(k)) out[k] = storageMap2.get(k);
          }
          return out;
        },
        set: async (items) => {
          for (const [k, v] of Object.entries(items)) storageMap2.set(k, v);
        },
      },
      tabCapture: { getMediaStreamId: vi.fn(async () => 's1') },
      desktopCapture: { chooseDesktopMedia: vi.fn() },
      offscreen: {
        ensureCreated: vi.fn(async () => undefined),
        hasDocument: vi.fn(async () => false),
        sendCommand: vi.fn(async () => ({ ok: true })) as unknown as AudioRecordingControllerDeps['offscreen']['sendCommand'],
      },
      tabs: { queryActive: vi.fn(async () => null) },
      fetch: vi.fn() as unknown as typeof fetch,
      getAuth: vi.fn(async () => ({ serverUrl: '', token: '', user: makeUser(true) })),
      retryDelaysMs: [0, 0],
    });
    const hydrated2 = await controller2.ensureHydrated();
    expect(hydrated2.phase).toBe('idle');
    expect(hydrated2.sessionId).toBeUndefined();
  });

  it('aborts in-flight start cleanly and finishes server session when permission_revoked arrives mid-start', async () => {
    let resolveFetchSession!: (resp: Response) => void;
    const finishCalls: Array<Record<string, unknown>> = [];
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/client/audio/sessions')) {
        return new Promise<Response>((resolve) => {
          resolveFetchSession = resolve;
        });
      }
      if (url.includes('/finish')) {
        finishCalls.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const h = createHarness({ fetchImpl: fetchSpy });
    const startPromise = h.controller.start({ mode: 'own_review' });

    // Wait until POST /sessions is in-flight
    await vi.waitFor(() => {
      expect(typeof resolveFetchSession).toBe('function');
    });

    const revokePromise = h.controller.handleUserPermissionsUpdated(makeUser(false));
    resolveFetchSession(
      new Response(
        JSON.stringify({
          ok: true,
          session: { id: 'sess_aborted', startedAt: 1000 },
          quotaSummary: {
            status: 'available',
            monthKey: '2026-12',
            totalRemainingSec: 18000,
            flashRemainingSec: 18000,
            recFileRemainingSec: 36000,
            activeAccountCount: 1,
            maxSessionDurationMin: 180,
            autoStopSilenceMin: 10,
          },
        }),
        { status: 200 },
      ),
    );

    const [startRes] = await Promise.all([startPromise, revokePromise]);
    expect(startRes.ok).toBe(false);
    expect(startRes.state.phase).toBe('idle');
    expect(h.controller.getState().phase).toBe('idle');
    expect(h.controller.getState().lastAlert).toContain('权限');
    expect(finishCalls).toHaveLength(1);
    expect(h.offscreenCommands.some((c) => c.type === 'OFFSCREEN_START_RECORDING')).toBe(false);
  });

  it('does not inherit operator storeId/storeName in competitor_deconstruct mode', async () => {
    const createBodies: Array<Record<string, unknown>> = [];
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/client/audio/sessions')) {
        createBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
        return new Response(
          JSON.stringify({
            ok: true,
            session: {
              id: 'sess_comp',
              mode: 'competitor_deconstruct',
              competitorLabel: '竞品直播间B',
              startedAt: 1000,
            },
            quotaSummary: {
              status: 'available',
              monthKey: '2026-12',
              totalRemainingSec: 18000,
              flashRemainingSec: 18000,
              recFileRemainingSec: 36000,
              activeAccountCount: 1,
              maxSessionDurationMin: 180,
              autoStopSilenceMin: 10,
            },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const h = createHarness({ fetchImpl: fetchSpy });
    const res = await h.controller.start({
      mode: 'competitor_deconstruct',
      competitorLabel: '竞品直播间B',
    });

    expect(res.ok).toBe(true);
    expect(createBodies).toHaveLength(1);
    expect(createBodies[0]?.storeId).toBeUndefined();
    expect(createBodies[0]?.storeName).toBeUndefined();
    expect(res.state.storeId).toBeUndefined();
    expect(res.state.storeName).toBeUndefined();
  });

  it('rejects desktopCapture when canRequestAudioTrack is false and accepts preAcquiredStreamId', async () => {
    const h1 = createHarness({
      activeTab: {
        id: 501,
        url: 'https://fxg.jinritemai.com/ffa/live/control',
        title: '抖店中控台',
      },
    });
    h1.chooseDesktopMedia.mockImplementationOnce((_sources, _tab, cb) => {
      (cb as (streamId: string, options?: { canRequestAudioTrack?: boolean }) => void)(
        'desktop_no_audio',
        { canRequestAudioTrack: false },
      );
      return 1;
    });

    const noAudioRes = await h1.controller.start({ mode: 'own_review' });
    expect(noAudioRes.ok).toBe(false);
    expect(noAudioRes.error).toContain('同时共享标签页音频');
    expect(h1.fetchMock).not.toHaveBeenCalled();

    const h2 = createHarness({
      activeTab: {
        id: 502,
        url: 'https://fxg.jinritemai.com/ffa/live/control',
        title: '抖店中控台',
      },
    });
    const preRes = await h2.controller.start({
      mode: 'own_review',
      preAcquiredStreamId: { streamId: 'ext_origin_stream_789', mediaSource: 'desktop' },
    });
    expect(preRes.ok).toBe(true);
    expect(h2.getMediaStreamId).not.toHaveBeenCalled();
    expect(h2.chooseDesktopMedia).not.toHaveBeenCalled();
    const startCmd = h2.offscreenCommands.find((c) => c.type === 'OFFSCREEN_START_RECORDING');
    expect(startCmd?.payload).toMatchObject({
      streamId: 'ext_origin_stream_789',
      mediaSource: 'desktop',
    });
  });

  it('finishes created server session with failed if offscreen.ensureCreated throws', async () => {
    const finishBodies: Array<Record<string, unknown>> = [];
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/client/audio/sessions')) {
        return new Response(
          JSON.stringify({
            ok: true,
            session: { id: 'sess_leak_guard', startedAt: 1000 },
            quotaSummary: {
              status: 'available',
              monthKey: '2026-12',
              totalRemainingSec: 18000,
              flashRemainingSec: 18000,
              recFileRemainingSec: 36000,
              activeAccountCount: 1,
              maxSessionDurationMin: 180,
              autoStopSilenceMin: 10,
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/finish')) {
        finishBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const controller = new AudioRecordingController({
      sessionStorage: {
        get: async () => ({}),
        set: async () => undefined,
      },
      tabCapture: { getMediaStreamId: vi.fn(async () => 'tab_1') },
      desktopCapture: { chooseDesktopMedia: vi.fn() },
      offscreen: {
        ensureCreated: vi.fn(async () => {
          throw new Error('Offscreen creation failed');
        }),
        sendCommand: vi.fn(async () => ({ ok: true })) as unknown as AudioRecordingControllerDeps['offscreen']['sendCommand'],
      },
      tabs: {
        queryActive: vi.fn(async () => ({ id: 101, url: 'https://live.douyin.com/1', title: 'R' }) as chrome.tabs.Tab),
      },
      fetch: fetchSpy,
      getAuth: async () => ({
        serverUrl: 'http://127.0.0.1:3900',
        token: 'jwt_test_token',
        user: makeUser(true),
      }),
      retryDelaysMs: [0, 0],
    });

    const res = await controller.start({ mode: 'own_review' });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('Offscreen creation failed');
    expect(res.state.phase).toBe('idle');
    expect(finishBodies).toHaveLength(1);
    expect(finishBodies[0]?.status).toBe('failed');
  });

  it('guarantees idle cleanup when stop(manual) or permission_revoked arrives during late notifyKeepaliveGuard / persistState', async () => {
    for (const scenario of ['manual', 'permission_revoked'] as const) {
      const finishBodies: Array<Record<string, unknown>> = [];
      const offscreenCommands: Array<{ type: string; payload?: unknown }> = [];
      const keepaliveCalls: Array<{ tabId: number; active: boolean }> = [];
      let releaseKeepalive!: () => void;

      const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/client/audio/sessions')) {
          return new Response(
            JSON.stringify({
              ok: true,
              session: { id: `sess_late_${scenario}`, startedAt: 1000 },
              quotaSummary: {
                status: 'available',
                monthKey: '2026-12',
                totalRemainingSec: 18000,
                flashRemainingSec: 18000,
                recFileRemainingSec: 36000,
                activeAccountCount: 1,
                maxSessionDurationMin: 180,
                autoStopSilenceMin: 10,
              },
            }),
            { status: 200 },
          );
        }
        if (url.includes('/finish')) {
          finishBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as unknown as typeof fetch;

      const storageMap = new Map<string, unknown>();
      const controller = new AudioRecordingController({
        sessionStorage: {
          get: async (keys) => {
            const list = Array.isArray(keys) ? keys : [keys];
            const out: Record<string, unknown> = {};
            for (const k of list) {
              if (storageMap.has(k)) out[k] = storageMap.get(k);
            }
            return out;
          },
          set: async (items) => {
            for (const [k, v] of Object.entries(items)) storageMap.set(k, v);
          },
        },
        tabCapture: { getMediaStreamId: vi.fn(async () => 'tab_late_1') },
        desktopCapture: { chooseDesktopMedia: vi.fn() },
        offscreen: {
          ensureCreated: vi.fn(async () => undefined),
          sendCommand: vi.fn(async (type: string, payload?: unknown) => {
            offscreenCommands.push({ type, payload });
            return { ok: true };
          }) as unknown as AudioRecordingControllerDeps['offscreen']['sendCommand'],
          close: vi.fn(async () => undefined),
        },
        tabs: {
          queryActive: vi.fn(
            async () =>
              ({ id: 101, url: 'https://live.douyin.com/123', title: 'Live' }) as chrome.tabs.Tab,
          ),
        },
        fetch: fetchSpy,
        getAuth: async () => ({
          serverUrl: 'http://127.0.0.1:3900',
          token: 'jwt_test_token',
          user: makeUser(true),
        }),
        notifyKeepaliveGuard: async (tabId, active) => {
          keepaliveCalls.push({ tabId, active });
          if (active) {
            await new Promise<void>((resolve) => {
              releaseKeepalive = resolve;
            });
          }
        },
        retryDelaysMs: [0, 0],
      });

      const startPromise = controller.start({ mode: 'own_review' });
      await vi.waitFor(() => {
        expect(typeof releaseKeepalive).toBe('function');
      });

      const stopPromise =
        scenario === 'manual'
          ? controller.stop('manual')
          : controller.handleUserPermissionsUpdated(makeUser(false));

      releaseKeepalive();

      const [startRes] = await Promise.all([startPromise, stopPromise]);
      expect(startRes.ok).toBe(false);
      expect(controller.getState().phase).toBe('idle');
      expect(controller.getState().sessionId).toBeUndefined();
      expect(offscreenCommands.some((c) => c.type === 'OFFSCREEN_STOP_RECORDING')).toBe(true);
      expect(finishBodies).toHaveLength(1);
      expect(keepaliveCalls).toContainEqual({ tabId: 101, active: false });
      if (scenario === 'permission_revoked') {
        expect(controller.getState().lastAlert).toContain('权限');
      }
    }
  });

  it('returns needsDesktopPicker cleanly in idle on tabCapture failure when preferSidePanelDesktopPicker is true, then succeeds with preAcquiredStreamId', async () => {
    const activeTab = {
      id: 601,
      url: 'https://live.douyin.com/777888',
      title: '抖音直播间',
    };
    const finishBodies: Array<Record<string, unknown>> = [];
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/client/audio/sessions')) {
        return new Response(
          JSON.stringify({
            ok: true,
            session: { id: 'sess_picker_fallback', startedAt: 1000 },
            quotaSummary: {
              status: 'available',
              monthKey: '2026-12',
              totalRemainingSec: 18000,
              flashRemainingSec: 18000,
              recFileRemainingSec: 36000,
              activeAccountCount: 1,
              maxSessionDurationMin: 180,
              autoStopSilenceMin: 10,
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/finish')) {
        finishBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const h = createHarness({
      activeTab,
      tabCaptureError: new Error('Extension has not been invoked for the current page'),
      fetchImpl: fetchSpy,
    });

    const first = await h.controller.start({
      mode: 'own_review',
      preferSidePanelDesktopPicker: true,
    });

    expect(first.ok).toBe(false);
    expect(first.needsDesktopPicker).toBe(true);
    expect(first.state.phase).toBe('idle');
    expect(first.error).toContain('勾选标签页并共享音频');
    expect(h.chooseDesktopMedia).not.toHaveBeenCalled();
    expect(finishBodies).toHaveLength(1);
    expect(finishBodies[0]?.status).toBe('failed');
    expect(h.offscreenCommands.some((c) => c.type === 'OFFSCREEN_START_RECORDING')).toBe(false);

    const retry = await h.controller.start({
      mode: 'own_review',
      preferSidePanelDesktopPicker: true,
      preAcquiredStreamId: { streamId: 'sidepanel_origin_stream_99', mediaSource: 'desktop' },
    });

    expect(retry.ok).toBe(true);
    expect(retry.state.phase).toBe('recording');
    const startCmd = h.offscreenCommands.find((c) => c.type === 'OFFSCREEN_START_RECORDING');
    expect(startCmd?.payload).toMatchObject({
      streamId: 'sidepanel_origin_stream_99',
      mediaSource: 'desktop',
    });
  });

  it('creates session and offscreen BEFORE tabCapture.getMediaStreamId so single-use streamId is consumed immediately, and skips tabCapture on 429', async () => {
    const callOrder: string[] = [];
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/client/audio/sessions')) {
        callOrder.push('create_session');
        return new Response(
          JSON.stringify({
            ok: true,
            session: { id: 'sess_order', startedAt: 1000 },
            quotaSummary: {
              status: 'available',
              monthKey: '2026-12',
              totalRemainingSec: 18000,
              flashRemainingSec: 18000,
              recFileRemainingSec: 36000,
              activeAccountCount: 1,
              maxSessionDurationMin: 180,
              autoStopSilenceMin: 10,
            },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const getMediaStreamId = vi.fn(async () => {
      callOrder.push('get_media_stream_id');
      return 'fresh_stream_1';
    });
    const ensureCreated = vi.fn(async () => {
      callOrder.push('ensure_created');
    });
    const sendCommand = vi.fn(async (type: string) => {
      if (type === 'OFFSCREEN_START_RECORDING') {
        callOrder.push('offscreen_start');
      }
      return { ok: true };
    }) as unknown as AudioRecordingControllerDeps['offscreen']['sendCommand'];

    const controller = new AudioRecordingController({
      sessionStorage: { get: async () => ({}), set: async () => undefined },
      tabCapture: { getMediaStreamId },
      desktopCapture: { chooseDesktopMedia: vi.fn() },
      offscreen: { ensureCreated, sendCommand },
      tabs: {
        queryActive: vi.fn(
          async () =>
            ({ id: 101, url: 'https://live.douyin.com/123456', title: 'Live' }) as chrome.tabs.Tab,
        ),
      },
      fetch: fetchSpy,
      getAuth: async () => ({
        serverUrl: 'http://127.0.0.1:3900',
        token: 'jwt_test',
        user: makeUser(true),
      }),
      retryDelaysMs: [0, 0],
    });

    const res = await controller.start({ mode: 'own_review' });
    expect(res.ok).toBe(true);
    expect(callOrder).toEqual([
      'create_session',
      'ensure_created',
      'get_media_stream_id',
      'offscreen_start',
    ]);

    // Verify 429 quota exhausted never touches ensureCreated or tabCapture
    const getStream429 = vi.fn(async () => 'never');
    const ensure429 = vi.fn(async () => undefined);
    const controller429 = new AudioRecordingController({
      sessionStorage: { get: async () => ({}), set: async () => undefined },
      tabCapture: { getMediaStreamId: getStream429 },
      desktopCapture: { chooseDesktopMedia: vi.fn() },
      offscreen: {
        ensureCreated: ensure429,
        sendCommand: vi.fn(async () => ({ ok: true })) as unknown as AudioRecordingControllerDeps['offscreen']['sendCommand'],
      },
      tabs: {
        queryActive: vi.fn(
          async () =>
            ({ id: 101, url: 'https://live.douyin.com/123456', title: 'Live' }) as chrome.tabs.Tab,
        ),
      },
      fetch: vi.fn(async () =>
        new Response(
          JSON.stringify({ ok: false, code: 'ASR_POOL_EXHAUSTED', error: '额度已耗尽' }),
          { status: 429 },
        ),
      ) as unknown as typeof fetch,
      getAuth: async () => ({
        serverUrl: 'http://127.0.0.1:3900',
        token: 'jwt_test',
        user: makeUser(true),
      }),
      retryDelaysMs: [0, 0],
    });
    const res429 = await controller429.start({ mode: 'own_review' });
    expect(res429.ok).toBe(false);
    expect(res429.state.stopReason).toBe('quota_exhausted');
    expect(ensure429).not.toHaveBeenCalled();
    expect(getStream429).not.toHaveBeenCalled();
  });

  it('retries tabCapture once with fresh streamId and includeDummyVideo: true when first OFFSCREEN_START_RECORDING fails with "Error starting tab capture"', async () => {
    let streamSeq = 0;
    const getMediaStreamId = vi.fn(async () => {
      streamSeq += 1;
      return `tab_stream_${streamSeq}`;
    });
    const startPayloads: Array<Record<string, unknown>> = [];
    const sendCommand = vi.fn(async (type: string, payload?: unknown) => {
      if (type === 'OFFSCREEN_START_RECORDING') {
        const p = (payload || {}) as Record<string, unknown>;
        startPayloads.push(p);
        if (startPayloads.length === 1) {
          return { ok: false, error: 'Error starting tab capture' };
        }
      }
      return { ok: true };
    }) as unknown as AudioRecordingControllerDeps['offscreen']['sendCommand'];

    const h = createHarness();
    const controller = new AudioRecordingController({
      sessionStorage: { get: async () => ({}), set: async () => undefined },
      tabCapture: { getMediaStreamId },
      desktopCapture: { chooseDesktopMedia: h.chooseDesktopMedia },
      offscreen: {
        ensureCreated: vi.fn(async () => undefined),
        sendCommand,
      },
      tabs: {
        queryActive: vi.fn(
          async () =>
            ({ id: 101, url: 'https://live.douyin.com/123456', title: 'Live' }) as chrome.tabs.Tab,
        ),
      },
      fetch: h.fetchMock,
      getAuth: async () => ({
        serverUrl: 'http://127.0.0.1:3900',
        token: 'jwt_test',
        user: makeUser(true),
      }),
      retryDelaysMs: [0, 0],
    });

    const res = await controller.start({ mode: 'own_review', preferSidePanelDesktopPicker: true });

    expect(res.ok).toBe(true);
    expect(res.state.phase).toBe('recording');
    expect(getMediaStreamId).toHaveBeenCalledTimes(2);
    expect(startPayloads).toHaveLength(2);
    expect(startPayloads[0]).toMatchObject({
      streamId: 'tab_stream_1',
      mediaSource: 'tab',
      includeDummyVideo: false,
    });
    expect(startPayloads[1]).toMatchObject({
      streamId: 'tab_stream_2',
      mediaSource: 'tab',
      includeDummyVideo: true,
    });
    expect(h.chooseDesktopMedia).not.toHaveBeenCalled();
  });

  it('finishes server session as failed, resets to idle, and returns needsDesktopPicker when both tabCapture attempts fail with preferSidePanelDesktopPicker: true', async () => {
    let streamSeq = 0;
    const getMediaStreamId = vi.fn(async () => {
      streamSeq += 1;
      return `tab_fail_${streamSeq}`;
    });
    const finishBodies: Array<Record<string, unknown>> = [];
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/client/audio/sessions')) {
        return new Response(
          JSON.stringify({
            ok: true,
            session: { id: 'sess_both_fail', startedAt: 1000 },
            quotaSummary: {
              status: 'available',
              monthKey: '2026-12',
              totalRemainingSec: 18000,
              flashRemainingSec: 18000,
              recFileRemainingSec: 36000,
              activeAccountCount: 1,
              maxSessionDurationMin: 180,
              autoStopSilenceMin: 10,
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/finish')) {
        finishBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const sendCommand = vi.fn(async () => ({
      ok: false,
      error: 'Error starting tab capture',
    })) as unknown as AudioRecordingControllerDeps['offscreen']['sendCommand'];

    const controller = new AudioRecordingController({
      sessionStorage: { get: async () => ({}), set: async () => undefined },
      tabCapture: { getMediaStreamId },
      desktopCapture: { chooseDesktopMedia: vi.fn() },
      offscreen: {
        ensureCreated: vi.fn(async () => undefined),
        sendCommand,
      },
      tabs: {
        queryActive: vi.fn(
          async () =>
            ({ id: 101, url: 'https://live.douyin.com/123456', title: 'Live' }) as chrome.tabs.Tab,
        ),
      },
      fetch: fetchSpy,
      getAuth: async () => ({
        serverUrl: 'http://127.0.0.1:3900',
        token: 'jwt_test',
        user: makeUser(true),
      }),
      retryDelaysMs: [0, 0],
    });

    const res = await controller.start({
      mode: 'own_review',
      preferSidePanelDesktopPicker: true,
    });

    expect(res.ok).toBe(false);
    expect(res.needsDesktopPicker).toBe(true);
    expect(res.state.phase).toBe('idle');
    expect(res.state.sessionId).toBeUndefined();
    expect(res.error).toContain('选标签页录');
    expect(res.error).toContain('Error starting tab capture');
    expect(res.error).toContain('共享标签页音频');
    expect(getMediaStreamId).toHaveBeenCalledTimes(2);
    expect(finishBodies).toHaveLength(1);
    expect(finishBodies[0]?.status).toBe('failed');
  });

  it('supports captureHost: sidepanel without touching tabCapture/desktopCapture/offscreen and uploads flushedChunk on stop', async () => {
    const callOrder: string[] = [];
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/client/audio/sessions')) {
        callOrder.push('create_session');
        return new Response(
          JSON.stringify({
            ok: true,
            session: { id: 'sess_sidepanel', startedAt: 1000 },
            quotaSummary: {
              status: 'available',
              monthKey: '2026-12',
              totalRemainingSec: 18000,
              flashRemainingSec: 18000,
              recFileRemainingSec: 36000,
              activeAccountCount: 1,
              maxSessionDurationMin: 180,
              autoStopSilenceMin: 10,
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/chunks')) {
        const body = JSON.parse(String(init?.body || '{}')) as { chunkIndex?: number };
        callOrder.push(`upload_chunk_${body.chunkIndex}`);
        return new Response(
          JSON.stringify({
            ok: true,
            chunk: {
              chunkIndex: body.chunkIndex ?? 0,
              transcriptText: '侧边栏直采测试转写',
              asrAccountName: '账号A',
              asrEngine: 'flash',
              createdAt: 2000,
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/finish')) {
        callOrder.push('finish_session');
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const getMediaStreamId = vi.fn(async () => 'unused');
    const chooseDesktopMedia = vi.fn();
    const ensureCreated = vi.fn(async () => undefined);
    const sendCommand = vi.fn(async () => ({ ok: true })) as unknown as AudioRecordingControllerDeps['offscreen']['sendCommand'];
    const closeOffscreen = vi.fn(async () => undefined);

    const controller = new AudioRecordingController({
      sessionStorage: { get: async () => ({}), set: async () => undefined },
      tabCapture: { getMediaStreamId },
      desktopCapture: { chooseDesktopMedia },
      offscreen: { ensureCreated, sendCommand, close: closeOffscreen },
      tabs: { queryActive: vi.fn(async () => null) },
      fetch: fetchSpy,
      getAuth: async () => ({
        serverUrl: 'http://127.0.0.1:3900',
        token: 'jwt_test',
        user: makeUser(true),
      }),
      retryDelaysMs: [0, 0],
    });

    const startRes = await controller.start({
      mode: 'own_review',
      captureHost: 'sidepanel',
    });
    expect(startRes.ok).toBe(true);
    expect(startRes.state.phase).toBe('recording');
    expect(startRes.state.captureHost).toBe('sidepanel');
    expect(getMediaStreamId).not.toHaveBeenCalled();
    expect(chooseDesktopMedia).not.toHaveBeenCalled();
    expect(ensureCreated).not.toHaveBeenCalled();
    expect(sendCommand).not.toHaveBeenCalled();

    const stopRes = await controller.stop('manual', undefined, {
      chunkIndex: 0,
      startOffsetSec: 0,
      endOffsetSec: 12,
      durationSec: 12,
      wavBase64: 'UklGRg==',
    });
    expect(stopRes.ok).toBe(true);
    expect(stopRes.state.phase).toBe('idle');
    expect(stopRes.state.captureHost).toBeUndefined();
    expect(closeOffscreen).not.toHaveBeenCalled();
    expect(sendCommand).not.toHaveBeenCalled();
    expect(callOrder).toEqual(['create_session', 'upload_chunk_0', 'finish_session']);
  });

  it('applies and clamps per-session maxDurationMin against server policy for both sidepanel and offscreen hosts, and reports minutes on auto-stop', async () => {
    const startPayloads: Array<Record<string, unknown>> = [];
    const fetchSpy = vi.fn(async () =>
      new Response(
        JSON.stringify({
          ok: true,
          session: { id: 'sess_dur', startedAt: 1000 },
          quotaSummary: {
            status: 'available',
            monthKey: '2026-12',
            totalRemainingSec: 18000,
            flashRemainingSec: 18000,
            recFileRemainingSec: 36000,
            activeAccountCount: 1,
            maxSessionDurationMin: 60,
            autoStopSilenceMin: 10,
          },
        }),
        { status: 200 },
      ),
    ) as unknown as typeof fetch;

    const controller = new AudioRecordingController({
      sessionStorage: { get: async () => ({}), set: async () => undefined },
      tabCapture: { getMediaStreamId: vi.fn(async () => 'tab_dur_1') },
      desktopCapture: { chooseDesktopMedia: vi.fn() },
      offscreen: {
        ensureCreated: vi.fn(async () => undefined),
        sendCommand: vi.fn(async (type: string, payload?: unknown) => {
          if (type === 'OFFSCREEN_START_RECORDING') {
            startPayloads.push((payload || {}) as Record<string, unknown>);
          }
          return { ok: true };
        }) as unknown as AudioRecordingControllerDeps['offscreen']['sendCommand'],
        close: vi.fn(async () => undefined),
      },
      tabs: {
        queryActive: vi.fn(
          async () =>
            ({ id: 301, url: 'https://live.douyin.com/999', title: 'Live' }) as chrome.tabs.Tab,
        ),
      },
      fetch: fetchSpy,
      getAuth: async () => ({
        serverUrl: 'http://127.0.0.1:3900',
        token: 'jwt_test',
        user: makeUser(true),
      }),
      retryDelaysMs: [0, 0],
    });

    const spRes = await controller.start({
      mode: 'own_review',
      captureHost: 'sidepanel',
      maxDurationMin: 15,
    });
    expect(spRes.ok).toBe(true);
    expect(spRes.state.maxDurationSec).toBe(900);

    const autoStopRes = await controller.handleAutoStopFromOffscreen('max_duration', null);
    expect(autoStopRes.ok).toBe(true);
    expect(autoStopRes.state.lastAlert).toContain('15 分钟');
    expect(autoStopRes.state.maxDurationSec).toBeUndefined();

    // Over-limit request clamps down to server policy (60 min = 3600s)
    const offRes = await controller.start({
      mode: 'own_review',
      maxDurationMin: 999,
    });
    expect(offRes.ok).toBe(true);
    expect(offRes.state.maxDurationSec).toBe(3600);
    expect(startPayloads[0]?.maxSessionDurationSec).toBe(3600);
  });

  it('runs POST /sessions and offscreen.ensureCreated concurrently for preAcquiredStreamId and cleans up session if ensureCreated rejects', async () => {
    let ensureCalledBeforeSessionResolved = false;
    let resolveSessionFetch!: (resp: Response) => void;
    const finishBodies: Array<Record<string, unknown>> = [];

    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/client/audio/sessions')) {
        return new Promise<Response>((resolve) => {
          resolveSessionFetch = resolve;
        });
      }
      if (url.includes('/finish')) {
        finishBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    let sessionResolved = false;
    const ensureCreated = vi.fn(async () => {
      ensureCalledBeforeSessionResolved = !sessionResolved;
      throw new Error('Offscreen init error');
    });

    const controller = new AudioRecordingController({
      sessionStorage: { get: async () => ({}), set: async () => undefined },
      tabCapture: { getMediaStreamId: vi.fn(async () => 'unused') },
      desktopCapture: { chooseDesktopMedia: vi.fn() },
      offscreen: {
        ensureCreated,
        sendCommand: vi.fn(async () => ({ ok: true })) as unknown as AudioRecordingControllerDeps['offscreen']['sendCommand'],
      },
      tabs: {
        queryActive: vi.fn(
          async () =>
            ({ id: 701, url: 'https://live.douyin.com/111', title: 'Live' }) as chrome.tabs.Tab,
        ),
      },
      fetch: fetchSpy,
      getAuth: async () => ({
        serverUrl: 'http://127.0.0.1:3900',
        token: 'jwt_test',
        user: makeUser(true),
      }),
      retryDelaysMs: [0, 0],
    });

    const startPromise = controller.start({
      mode: 'own_review',
      preAcquiredStreamId: { streamId: 'pre_1', mediaSource: 'desktop' },
    });

    await vi.waitFor(() => {
      expect(typeof resolveSessionFetch).toBe('function');
      expect(ensureCreated).toHaveBeenCalledTimes(1);
    });

    sessionResolved = true;
    resolveSessionFetch(
      new Response(
        JSON.stringify({
          ok: true,
          session: { id: 'sess_pre_parallel', startedAt: 1000 },
          quotaSummary: {
            status: 'available',
            monthKey: '2026-12',
            totalRemainingSec: 18000,
            flashRemainingSec: 18000,
            recFileRemainingSec: 36000,
            activeAccountCount: 1,
            maxSessionDurationMin: 180,
            autoStopSilenceMin: 10,
          },
        }),
        { status: 200 },
      ),
    );

    const res = await startPromise;
    expect(ensureCalledBeforeSessionResolved).toBe(true);
    expect(res.ok).toBe(false);
    expect(res.error).toContain('Offscreen init error');
    expect(finishBodies).toHaveLength(1);
    expect(finishBodies[0]?.status).toBe('failed');
  });

  it('never wedges in stopping when stop(manual) interleaves with handleQuotaExhaustedDuringUpload', async () => {
    let resolveFinish!: (resp: Response) => void;
    const finishBodies: Array<Record<string, unknown>> = [];
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/client/audio/sessions')) {
        return new Response(
          JSON.stringify({
            ok: true,
            session: { id: 'sess_race_429', startedAt: 1000 },
            quotaSummary: {
              status: 'warning',
              monthKey: '2026-12',
              totalRemainingSec: 60,
              flashRemainingSec: 60,
              recFileRemainingSec: 0,
              activeAccountCount: 1,
              maxSessionDurationMin: 180,
              autoStopSilenceMin: 10,
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/chunks')) {
        return new Response(
          JSON.stringify({
            ok: false,
            code: 'ASR_POOL_EXHAUSTED',
            error: '本月额度已耗尽',
          }),
          { status: 429 },
        );
      }
      if (url.includes('/finish')) {
        finishBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
        return new Promise<Response>((resolve) => {
          resolveFinish = resolve;
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const h = createHarness({ fetchImpl: fetchSpy });
    const started = await h.controller.start({ mode: 'own_review' });
    expect(started.ok).toBe(true);

    const chunkPromise = h.controller.handleChunkFromOffscreen({
      chunkIndex: 0,
      startOffsetSec: 0,
      endOffsetSec: 60,
      durationSec: 60,
      wavBase64: 'UklGRg==',
    });

    await vi.waitFor(() => {
      expect(typeof resolveFinish).toBe('function');
    });

    const manualStopPromise = h.controller.stop('manual');
    resolveFinish(
      new Response(JSON.stringify({ ok: true, session: { id: 'sess_race_429' } }), {
        status: 200,
      }),
    );

    const [, stopRes] = await Promise.all([chunkPromise, manualStopPromise]);
    expect(stopRes.ok).toBe(true);
    expect(stopRes.state.phase).toBe('idle');
    expect(h.controller.getState().phase).toBe('idle');
    expect(h.controller.getState().stopReason).toBe('quota_exhausted');
    expect(finishBodies).toHaveLength(1);
    expect(finishBodies[0]?.status).toBe('stopped_quota_exhausted');
  });

  it('hydrates cold controller in handleLevelFromOffscreen and updates rmsLevel/elapsedSec/silenceWarning', async () => {
    const storageMap = new Map<string, unknown>([
      [
        AUDIO_RECORDING_STATE_STORAGE_KEY,
        {
          phase: 'recording',
          sessionId: 'sess_cold_lvl',
          mode: 'own_review',
          elapsedSec: 12,
          chunkCount: 0,
          uploadedChunks: 0,
          mutedMonitor: false,
          rmsLevel: 0.01,
          silenceWarning: false,
          recentTranscripts: [],
          updatedAt: 500,
        },
      ],
    ]);

    const coldController = new AudioRecordingController({
      sessionStorage: {
        get: async (keys) => {
          const list = Array.isArray(keys) ? keys : [keys];
          const out: Record<string, unknown> = {};
          for (const k of list) {
            if (storageMap.has(k)) out[k] = storageMap.get(k);
          }
          return out;
        },
        set: async (items) => {
          for (const [k, v] of Object.entries(items)) storageMap.set(k, v);
        },
      },
      tabCapture: { getMediaStreamId: vi.fn(async () => 's1') },
      desktopCapture: { chooseDesktopMedia: vi.fn() },
      offscreen: {
        ensureCreated: vi.fn(async () => undefined),
        hasDocument: vi.fn(async () => true),
        sendCommand: vi.fn(async () => ({ ok: true })) as unknown as AudioRecordingControllerDeps['offscreen']['sendCommand'],
      },
      tabs: { queryActive: vi.fn(async () => null) },
      fetch: vi.fn() as unknown as typeof fetch,
      getAuth: vi.fn(async () => ({ serverUrl: '', token: '', user: makeUser(true) })),
      retryDelaysMs: [0, 0],
    });

    await coldController.handleLevelFromOffscreen({
      rmsLevel: 0.42,
      elapsedSec: 38,
      silenceWarning: true,
    });

    const state = coldController.getState();
    expect(state.phase).toBe('recording');
    expect(state.rmsLevel).toBe(0.42);
    expect(state.elapsedSec).toBe(38);
    expect(state.silenceWarning).toBe(true);
  });

  it('treats generic HTTP 429 without ASR_POOL_EXHAUSTED as retryable transient failure without stopping recording', async () => {
    let chunkAttempts = 0;
    const finishCalls: string[] = [];
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/client/audio/sessions')) {
        return new Response(
          JSON.stringify({
            ok: true,
            session: { id: 'sess_generic_429', startedAt: 1000 },
            quotaSummary: {
              status: 'available',
              monthKey: '2026-12',
              totalRemainingSec: 18000,
              flashRemainingSec: 18000,
              recFileRemainingSec: 36000,
              activeAccountCount: 1,
              maxSessionDurationMin: 180,
              autoStopSilenceMin: 10,
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/chunks')) {
        chunkAttempts += 1;
        if (chunkAttempts <= 2) {
          return new Response(JSON.stringify({ ok: false, error: 'Too Many Requests' }), {
            status: 429,
          });
        }
        return new Response(
          JSON.stringify({
            ok: true,
            chunk: {
              chunkIndex: 0,
              transcriptText: '通用429重试成功',
              asrAccountName: '主账号',
              asrEngine: 'flash',
              status: 'transcribed',
              createdAt: 3000,
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/finish')) {
        finishCalls.push(url);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const h = createHarness({ fetchImpl: fetchSpy });
    const started = await h.controller.start({ mode: 'own_review' });
    expect(started.ok).toBe(true);

    await h.controller.handleChunkFromOffscreen({
      chunkIndex: 0,
      startOffsetSec: 0,
      endOffsetSec: 60,
      durationSec: 60,
      wavBase64: 'UklGRg==',
    });

    expect(chunkAttempts).toBe(3);
    expect(finishCalls).toHaveLength(0);
    const state = h.controller.getState();
    expect(state.phase).toBe('recording');
    expect(state.uploadedChunks).toBe(1);
    expect(state.recentTranscripts[0]?.text).toBe('通用429重试成功');
  });

  it('ensureHydrated() preserves active captureHost: sidepanel recording when offscreen.hasDocument() returns false', async () => {
    const storageMap = new Map<string, unknown>([
      [
        AUDIO_RECORDING_STATE_STORAGE_KEY,
        {
          phase: 'recording',
          captureHost: 'sidepanel',
          mode: 'own_review',
          sessionId: 'sidepanel_sess_1',
          targetTabId: 404,
          elapsedSec: 75,
          chunkCount: 2,
          uploadedChunks: 2,
          mutedMonitor: false,
          rmsLevel: 0.15,
          silenceWarning: false,
          recentTranscripts: [],
          updatedAt: 1000,
        },
      ],
    ]);
    const hasDocumentSpy = vi.fn(async () => false);
    const setSpy = vi.fn(async (items: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(items)) storageMap.set(k, v);
    });

    const controller = new AudioRecordingController({
      sessionStorage: {
        get: async (keys) => {
          const list = Array.isArray(keys) ? keys : [keys];
          const out: Record<string, unknown> = {};
          for (const k of list) {
            if (storageMap.has(k)) out[k] = storageMap.get(k);
          }
          return out;
        },
        set: setSpy,
      },
      tabCapture: { getMediaStreamId: vi.fn(async () => 's1') },
      desktopCapture: { chooseDesktopMedia: vi.fn() },
      offscreen: {
        ensureCreated: vi.fn(async () => undefined),
        hasDocument: hasDocumentSpy,
        sendCommand: vi.fn(async () => ({ ok: true })) as unknown as AudioRecordingControllerDeps['offscreen']['sendCommand'],
      },
      tabs: { queryActive: vi.fn(async () => null) },
      fetch: vi.fn() as unknown as typeof fetch,
      getAuth: vi.fn(async () => ({ serverUrl: '', token: '', user: makeUser(true) })),
      retryDelaysMs: [0, 0],
    });

    const hydrated = await controller.ensureHydrated();
    expect(hydrated.phase).toBe('recording');
    expect(hydrated.captureHost).toBe('sidepanel');
    expect(hydrated.sessionId).toBe('sidepanel_sess_1');
    expect(hasDocumentSpy).not.toHaveBeenCalled();
    expect(setSpy).not.toHaveBeenCalled();
  });

  it('handleChunkFromOffscreen prefers explicit payload.explainingProduct over mutated state.explainingProduct', async () => {
    const chunkBodies: Array<Record<string, unknown>> = [];
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/client/audio/sessions')) {
        return new Response(
          JSON.stringify({
            ok: true,
            session: { id: 'sess_sp_prod', startedAt: 1000 },
            quotaSummary: {
              status: 'available',
              monthKey: '2026-12',
              totalRemainingSec: 18000,
              flashRemainingSec: 18000,
              recFileRemainingSec: 36000,
              activeAccountCount: 1,
              maxSessionDurationMin: 180,
              autoStopSilenceMin: 10,
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/chunks')) {
        chunkBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
        return new Response(
          JSON.stringify({
            ok: true,
            chunk: {
              chunkIndex: 0,
              transcriptText: '产品A尾段话术',
              asrAccountName: '主账号',
              asrEngine: 'flash',
              status: 'transcribed',
              createdAt: 2000,
            },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const h = createHarness({ fetchImpl: fetchSpy });
    const started = await h.controller.start({ mode: 'own_review', captureHost: 'sidepanel' });
    expect(started.ok).toBe(true);

    // State advances to Product B before Product A's flushed sidepanel chunk arrives
    await h.controller.notifyExplainingProductChanged({
      linkIndex: 2,
      linkNo: '2号链接',
      title: '商品B',
    });
    expect(h.controller.getState().explainingProduct?.title).toBe('商品B');

    await h.controller.handleChunkFromOffscreen({
      chunkIndex: 0,
      startOffsetSec: 0,
      endOffsetSec: 18,
      durationSec: 18,
      wavBase64: 'UklGRg==',
      explainingProduct: {
        linkIndex: 1,
        linkNo: '1号链接',
        title: '商品A',
      },
    });

    expect(chunkBodies).toHaveLength(1);
    expect(chunkBodies[0]?.explainingProduct).toEqual({
      linkIndex: 1,
      linkNo: '1号链接',
      title: '商品A',
    });
  });

  it('persists captureHost: sidepanel while in phase: starting and clears it if session creation fails', async () => {
    let releaseCreate!: (resp: Response) => void;
    let markCreateStarted!: () => void;
    const waitForCreate = new Promise<void>((resolve) => {
      markCreateStarted = resolve;
    });

    const fetchSpy = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/client/audio/sessions')) {
        markCreateStarted();
        return new Promise<Response>((resolve) => {
          releaseCreate = resolve;
        });
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    }) as unknown as typeof fetch;

    const h = createHarness({ fetchImpl: fetchSpy });
    const startPromise = h.controller.start({ mode: 'own_review', captureHost: 'sidepanel' });

    await waitForCreate;
    const startingState = h.controller.getState();
    expect(startingState.phase).toBe('starting');
    expect(startingState.captureHost).toBe('sidepanel');

    releaseCreate(
      new Response(JSON.stringify({ ok: false, error: '云端创建失败' }), { status: 500 }),
    );
    const res = await startPromise;
    expect(res.ok).toBe(false);
    expect(h.controller.getState().phase).toBe('idle');
    expect(h.controller.getState().captureHost).toBeUndefined();
  });
});
