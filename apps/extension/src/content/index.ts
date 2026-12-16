import {
  buildTopicRecordFromComment,
  createDefaultStateBundle,
  matchFaqs,
  type AssistantStateBundle,
  type CloudClientStatus,
  type CommentItem,
  type ExtensionUpdateInfo,
  type LlmConfig,
  type LlmDraftResult,
  type LlmTestResult,
  type TopicRecord,
} from '@douyin-assistant/shared';
import { AssistantDrawer } from './drawer.js';
import { DouyinChatObserver } from './douyin-observer.js';
import { fillDouyinChatInput } from './slate-filler.js';
import { DouyinStreamKeepalive } from './stream-keepalive.js';
import { isDouyinDomainUrl } from '../domain.js';

let currentState: AssistantStateBundle = createDefaultStateBundle();
let port: chrome.runtime.Port | null = null;
let drawer: AssistantDrawer | null = null;
let observer: DouyinChatObserver | null = null;
let keepalive: DouyinStreamKeepalive | null = null;
let heartbeatTimer: number | null = null;
let invalidated = false;

function handleExtensionInvalidated(): void {
  if (invalidated) return;
  invalidated = true;
  if (heartbeatTimer !== null) {
    window.clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  observer?.stop();
  keepalive?.stop();
  drawer?.showInvalidatedNotice();
}

function sendRuntimeMessage<T>(type: string, payload?: unknown): Promise<T> {
  if (invalidated || !chrome.runtime?.id) {
    handleExtensionInvalidated();
    return Promise.resolve({ ok: false, error: '扩展上下文已失效，请刷新当前标签页' } as T);
  }
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ type, payload }, (response) => {
        if (chrome.runtime.lastError) {
          const msg = chrome.runtime.lastError.message || '';
          if (msg.includes('Extension context invalidated')) {
            handleExtensionInvalidated();
          }
          resolve({ ok: false, error: msg } as T);
          return;
        }
        resolve(response as T);
      });
    } catch (err) {
      if (String(err).includes('Extension context invalidated')) {
        handleExtensionInvalidated();
      }
      resolve({ ok: false, error: String(err) } as T);
    }
  });
}

function connectPort(): void {
  if (invalidated || !chrome.runtime?.id) {
    handleExtensionInvalidated();
    return;
  }

  try {
    port = chrome.runtime.connect({ name: 'douyin-live-tab' });
  } catch (err) {
    if (String(err).includes('Extension context invalidated')) {
      handleExtensionInvalidated();
      return;
    }
    window.setTimeout(connectPort, 2000);
    return;
  }

  if (heartbeatTimer !== null) {
    window.clearInterval(heartbeatTimer);
  }
  heartbeatTimer = window.setInterval(() => {
    if (!chrome.runtime?.id) {
      handleExtensionInvalidated();
      return;
    }
    try {
      port?.postMessage({ type: 'HEARTBEAT', payload: Date.now() });
    } catch {
      // ignore; onDisconnect will reconnect
    }
  }, 20_000);

  if (observer) {
    port.postMessage({ type: 'ROOM_META', payload: observer.getRoomMeta() });
  }

  port.onMessage.addListener(async (msg: { type: string; payload?: unknown }) => {
    if (msg.type === 'STATE_CHANGED') {
      currentState = msg.payload as AssistantStateBundle;
      drawer?.setState(currentState);
      observer?.updateSelectors(currentState.selectors);
      keepalive?.updateConfig(currentState.streamKeepaliveConfig);
    } else if (msg.type === 'STREAM_KEEPALIVE_CMD') {
      const cmd = msg.payload as { action?: 'pulse_now' | 'recover_now' };
      if (cmd?.action === 'pulse_now') {
        void keepalive?.triggerPulseNow();
      } else if (cmd?.action === 'recover_now') {
        void keepalive?.triggerRecoverNow();
      }
    } else if (msg.type === 'BRIDGE_STATUS') {
      const p = msg.payload as { connected: boolean };
      drawer?.setBridgeConnected(p.connected);
    } else if (msg.type === 'CLOUD_STATUS') {
      drawer?.setCloudStatus(msg.payload as CloudClientStatus);
    } else if (msg.type === 'EXTENSION_UPDATE_AVAILABLE') {
      drawer?.showUpdateAvailable(msg.payload as ExtensionUpdateInfo);
    } else if (msg.type === 'CLOUD_NOTICE') {
      const n = msg.payload as Parameters<AssistantDrawer['showRemoteNotice']>[0];
      drawer?.showRemoteNotice(n);
    } else if (msg.type === 'INTERACTION_RESET') {
      drawer?.resetInteractionTimer();
    } else if (msg.type === 'DOUYIN_FILL_INPUT') {
      const req = msg.payload as {
        requestId: string;
        text: string;
        onlyIfEmpty?: boolean;
        commentId?: string;
        source?: string;
      };
      const result = await fillDouyinChatInput(req.text, {
        onlyIfEmpty: req.onlyIfEmpty,
        selectors: currentState.selectors,
      });
      if (result.ok) {
        drawer?.resetInteractionTimer();
      }
      port?.postMessage({
        type: 'DOUYIN_FILL_RESULT',
        payload: {
          requestId: req.requestId,
          result,
          text: req.text,
          commentId: req.commentId,
          source: req.source,
        },
      });
    }
  });

  port.onDisconnect.addListener(() => {
    port = null;
    if (heartbeatTimer !== null) {
      window.clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (!chrome.runtime?.id) {
      handleExtensionInvalidated();
      return;
    }
    window.setTimeout(connectPort, 1500);
  });
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'DOUYIN_FILL_INPUT') {
    (async () => {
      const req = msg.payload as { text: string; onlyIfEmpty?: boolean };
      const result = await fillDouyinChatInput(req.text, {
        onlyIfEmpty: req.onlyIfEmpty,
        selectors: currentState.selectors,
      });
      if (result.ok) drawer?.resetInteractionTimer();
      sendResponse(result);
    })();
    return true;
  }
  return undefined;
});

async function bootstrap(): Promise<void> {
  if (!isDouyinDomainUrl(location.href)) {
    return;
  }
  const init = await sendRuntimeMessage<{
    state?: AssistantStateBundle;
    recentComments?: CommentItem[];
    topicRecords?: TopicRecord[];
    bridgeConnected?: boolean;
    cloudStatus?: CloudClientStatus;
    extensionUpdate?: ExtensionUpdateInfo | null;
  }>('GET_INIT_DATA');

  if (init?.state) {
    currentState = init.state;
  }

  drawer = new AssistantDrawer(currentState, {
    onSaveState: async (next) => {
      currentState = next;
      await sendRuntimeMessage('SAVE_STATE', next);
      observer?.updateSelectors(next.selectors);
      keepalive?.updateConfig(next.streamKeepaliveConfig);
    },
    onFill: async (text, commentId, source, onlyIfEmpty) => {
      const result = await fillDouyinChatInput(text, {
        onlyIfEmpty,
        selectors: currentState.selectors,
      });
      if (result.ok) {
        await sendRuntimeMessage('MARK_TOPIC_FILLED', { commentId, text, source });
      }
      return result;
    },
    onAiDraft: async (comment, userContext) =>
      sendRuntimeMessage<LlmDraftResult>('LLM_DRAFT', { comment, userContext }),
    onAiWarmup: async (recentWarmups, recentViewerTopics) =>
      sendRuntimeMessage<LlmDraftResult>('LLM_WARMUP', { recentWarmups, recentViewerTopics }),
    onLlmTest: async (config: LlmConfig) => sendRuntimeMessage<LlmTestResult>('LLM_TEST', config),
    onSyncPull: async () =>
      sendRuntimeMessage<{ ok: boolean; state?: AssistantStateBundle; error?: string }>(
        'SYNC_PULL_FROM_SERVER',
      ),
    onSyncPush: async () =>
      sendRuntimeMessage<{ ok: boolean; error?: string }>('SYNC_PUSH_TO_SERVER'),
    onClearTopics: async () => {
      await sendRuntimeMessage('CLEAR_TOPICS');
    },
    onOpenSidePanel: async () => {
      await sendRuntimeMessage('OPEN_SIDEPANEL');
    },
    onSwitchStore: async (storeId: string) => {
      const res = await sendRuntimeMessage<{ ok: boolean; state?: AssistantStateBundle }>(
        'SWITCH_STORE',
        { storeId },
      );
      if (res?.state) {
        currentState = res.state;
        observer?.updateSelectors(res.state.selectors);
        keepalive?.updateConfig(res.state.streamKeepaliveConfig);
      }
      return res;
    },
    onBindCurrentRoom: async (storeId: string) => {
      const res = await sendRuntimeMessage<{ ok: boolean; state?: AssistantStateBundle }>(
        'BIND_CURRENT_ROOM_TO_STORE',
        { storeId, bindBy: 'both' },
      );
      if (res?.state) currentState = res.state;
      return res;
    },
    onKeepaliveCmd: async (action: 'pulse_now' | 'recover_now') => {
      if (action === 'pulse_now') {
        await keepalive?.triggerPulseNow();
      } else {
        await keepalive?.triggerRecoverNow();
      }
    },
    onCloudLogin: async (serverUrl, username, password) =>
      sendRuntimeMessage<{
        ok: boolean;
        status?: CloudClientStatus;
        state?: AssistantStateBundle;
        error?: string;
      }>('CLOUD_LOGIN', { serverUrl, username, password }),
    onCloudLogout: async () =>
      sendRuntimeMessage<{ ok: boolean; status?: CloudClientStatus }>('CLOUD_LOGOUT'),
    onCloudSyncNow: async () =>
      sendRuntimeMessage<{
        ok: boolean;
        status?: CloudClientStatus;
        state?: AssistantStateBundle;
        error?: string;
      }>('CLOUD_SYNC_NOW'),
    onDownloadUpdate: async () =>
      sendRuntimeMessage<{ ok: boolean; error?: string }>('DOWNLOAD_EXTENSION_UPDATE'),
    onCheckUpdate: async () =>
      sendRuntimeMessage<{ ok: boolean; info?: ExtensionUpdateInfo | null }>(
        'CHECK_EXTENSION_UPDATE',
        { force: true },
      ),
  });

  drawer.setInitialData(
    currentState,
    init?.recentComments || [],
    init?.topicRecords || [],
    Boolean(init?.bridgeConnected),
    init?.cloudStatus,
  );
  if (init?.extensionUpdate?.updateAvailable) {
    drawer.showUpdateAvailable(init.extensionUpdate);
  }
  void sendRuntimeMessage<{ ok: boolean; info?: ExtensionUpdateInfo | null }>(
    'CHECK_EXTENSION_UPDATE',
    { force: true },
  )
    .then((res) => {
      if (res?.info) drawer?.showUpdateAvailable(res.info);
    })
    .catch(() => {
      // Ignore if the extension context reloaded before completion.
    });

  observer = new DouyinChatObserver(currentState.selectors, {
    onComment: (comment) => {
      keepalive?.notifyCommentReceived(comment.timestamp);
      if (port) {
        try {
          port.postMessage({ type: 'COMMENT_CAPTURED', payload: comment });
        } catch {
          // wait for reconnect
        }
      }
      const matches = matchFaqs(comment.text, currentState.faqs);
      const record = buildTopicRecordFromComment(comment, matches);
      drawer?.pushComment(comment, record);
    },
    onRoomChange: (meta) => {
      try {
        port?.postMessage({ type: 'ROOM_META', payload: meta });
      } catch {
        // ignore
      }
    },
  });

  keepalive = new DouyinStreamKeepalive(currentState.streamKeepaliveConfig, {
    getRoomMeta: () =>
      observer?.getRoomMeta() ?? { roomId: 'unknown', roomTitle: '抖音直播间', url: location.href },
    onStatusChange: (status) => {
      drawer?.setKeepaliveStatus(status);
      try {
        port?.postMessage({ type: 'STREAM_KEEPALIVE_STATUS', payload: status });
      } catch {
        // wait for reconnect
      }
    },
    onSample: (sample) => {
      try {
        port?.postMessage({ type: 'STREAM_KEEPALIVE_SAMPLE', payload: sample });
      } catch {
        // wait for reconnect
      }
    },
  });

  connectPort();
  observer.start();
  keepalive.start();
}

void bootstrap();
