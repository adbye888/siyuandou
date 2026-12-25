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
    expect(h.chooseDesktopMedia.mock.calls[0]?.[0]).toEqual(['tab']);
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
});
