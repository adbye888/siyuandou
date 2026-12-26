import {
  buildTopicRecordFromComment,
  collectAllStoreWarmupTexts,
  collectAllWarmupAccountNicknames,
  createDefaultStateBundle,
  DEFAULT_DOUYIN_SELECTORS,
  isLikelyUnmaskedNickname,
  isWarmupAccountMessage,
  matchFaqs,
  type AssistantStateBundle,
  type AutoAiQueueStatus,
  type CloudClientStatus,
  type CommentItem,
  type ExtensionUpdateInfo,
  type FillResult,
  type LiveConsoleMetricsSnapshot,
  type LiveConsoleProductItem,
  type LlmConfig,
  type LlmDraftResult,
  type LlmTestResult,
  type PageMode,
  type TopicRecord,
  type VisionVerifyResult,
} from '@douyin-assistant/shared';
import { AutoExplainController } from './auto-explain-controller.js';
import { AssistantDrawer, SHOW_IN_PAGE_DRAWER_STORAGE_KEY } from './drawer.js';
import { DouyinEcomObserver } from './douyin-ecom-observer.js';
import { DouyinChatObserver } from './douyin-observer.js';
import {
  fillLiveControlChatInput,
  selectLiveControlCommentElement,
} from './live-control-filler.js';
import { LiveControlObserver } from './live-control-observer.js';
import { fillDouyinChatInput, sendPrefilledDouyinChat } from './slate-filler.js';
import { DouyinStreamKeepalive } from './stream-keepalive.js';
import { detectPageMode, isSupportedExtensionUrl } from '../domain.js';

let currentState: AssistantStateBundle = createDefaultStateBundle();
let activePageMode: PageMode | null = null;
let port: chrome.runtime.Port | null = null;
let drawer: AssistantDrawer | null = null;
let douyinObserver: DouyinChatObserver | null = null;
let douyinEcomObserver: DouyinEcomObserver | null = null;
let liveControlObserver: LiveControlObserver | null = null;
let autoExplainController: AutoExplainController | null = null;
let keepalive: DouyinStreamKeepalive | null = null;
let heartbeatTimer: number | null = null;
let invalidated = false;
let bootstrapped = false;
let spaWatcherStarted = false;
let warmupKeyListenerBound = false;

function markCommentWarmupStatus(comment: CommentItem): CommentItem {
  if (comment.isSystem || comment.isAnchor) return comment;
  const isLiveRoomUnmaskedSelf =
    activePageMode === 'live_room' && isLikelyUnmaskedNickname(comment.author);
  const matched =
    isLiveRoomUnmaskedSelf ||
    isWarmupAccountMessage(comment, {
      warmupNicknames: collectAllWarmupAccountNicknames(currentState),
      warmupTexts: collectAllStoreWarmupTexts(currentState),
    });
  if (!matched) return comment;
  return {
    ...comment,
    isWarmupAccount: true,
    isQuestion: false,
  };
}

function reportWarmupTextSubmitted(text: string): void {
  const clean = (text || '').replace(/\u200B/g, '').trim();
  if (clean.length < 2) return;
  const meta = getCurrentRoomMetaPayload();
  const payload = {
    text: clean,
    roomId: meta.roomId,
    timestamp: Date.now(),
  };
  if (port) {
    try {
      port.postMessage({ type: 'WARMUP_TEXT_SUBMITTED', payload });
      return;
    } catch {
      // fall back to runtime message below
    }
  }
  void sendRuntimeMessage('WARMUP_TEXT_SUBMITTED', payload);
}

function installWarmupEnterListener(): void {
  if (warmupKeyListenerBound) return;
  warmupKeyListenerBound = true;
  document.addEventListener(
    'keydown',
    (event) => {
      if (invalidated || activePageMode !== 'live_room') return;
      if (currentState.roleMode !== 'warmup' && currentState.roleMode !== 'dual') return;
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (!target) return;
      const editorSel =
        currentState.selectors?.editorSelector || DEFAULT_DOUYIN_SELECTORS.editorSelector;
      const contentEditableTarget = target.closest<HTMLElement>(
        `${editorSel}, [data-slate-editor="true"][contenteditable="true"], #chatInput [contenteditable="true"]`,
      );
      const inputTarget =
        !contentEditableTarget &&
        (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT') &&
        target.closest('#chatInput, [class*="chat-input"], [class*="comment"]')
          ? (target as HTMLInputElement | HTMLTextAreaElement)
          : null;
      const editor = contentEditableTarget || inputTarget;
      if (!editor) return;
      const rawText =
        editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement
          ? editor.value
          : editor.textContent || '';
      const clean = rawText.replace(/\u200B/g, '').trim();
      if (clean.length >= 2) {
        reportWarmupTextSubmitted(clean);
      }
    },
    true,
  );
  document.addEventListener(
    'click',
    (event) => {
      if (invalidated || activePageMode !== 'live_room') return;
      if (currentState.roleMode !== 'warmup' && currentState.roleMode !== 'dual') return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (!target) return;
      const containerSel =
        currentState.selectors?.chatInputContainerSelector ||
        DEFAULT_DOUYIN_SELECTORS.chatInputContainerSelector;
      const inChatContainer = target.closest(
        `${containerSel}, #chatInput, [class*="chat-input"]`,
      );
      if (!inChatContainer) return;
      const isSendTrigger = target.closest(
        'button, [role="button"], [class*="send"], [data-e2e*="send"], svg',
      );
      if (!isSendTrigger) return;
      const editorSel =
        currentState.selectors?.editorSelector || DEFAULT_DOUYIN_SELECTORS.editorSelector;
      const editor =
        document.querySelector<HTMLElement>(editorSel) ||
        document.querySelector<HTMLElement>('[data-slate-editor="true"][contenteditable="true"]') ||
        document.querySelector<HTMLElement>('#chatInput [contenteditable="true"]');
      if (!editor) return;
      const clean = (editor.textContent || '').replace(/\u200B/g, '').trim();
      if (clean.length >= 2) {
        reportWarmupTextSubmitted(clean);
      }
    },
    true,
  );
}

function handleExtensionInvalidated(): void {
  if (invalidated) return;
  invalidated = true;
  if (heartbeatTimer !== null) {
    window.clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  douyinObserver?.stop();
  douyinEcomObserver?.stop();
  liveControlObserver?.stop();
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

async function performFillInput(
  text: string,
  options?: {
    onlyIfEmpty?: boolean;
    autoSend?: boolean;
    commentId?: string;
    replyToComment?: boolean;
    commentAuthor?: string;
    commentText?: string;
    pinAfterPublish?: boolean;
  },
): Promise<FillResult> {
  if (activePageMode === 'live_control') {
    if (options?.replyToComment) {
      liveControlObserver?.pauseAutoKeepLatestTemporarily(2500);
    }
    const targetElement = options?.replyToComment
      ? liveControlObserver?.getCommentElement(
          options.commentId,
          options.commentAuthor,
          options.commentText,
        ) || null
      : null;

    return fillLiveControlChatInput(text, {
      onlyIfEmpty: options?.onlyIfEmpty,
      replyToComment: options?.replyToComment,
      targetElement,
      targetAuthor: options?.commentAuthor,
      clearPreviousReply: options?.replyToComment === false,
      pinAfterPublish: options?.pinAfterPublish,
    });
  }

  return fillDouyinChatInput(text, {
    onlyIfEmpty: options?.onlyIfEmpty,
    autoSend: options?.autoSend,
    selectors: currentState.selectors,
  });
}

async function performSelectComment(comment: {
  id?: string;
  author?: string;
  text?: string;
}): Promise<{
  ok: boolean;
  mentionPrefix?: string;
  replyBannerText?: string;
  error?: string;
}> {
  if (activePageMode !== 'live_control') {
    return { ok: false, error: '当前页面不是直播中控台，无法点选回复' };
  }
  liveControlObserver?.pauseAutoKeepLatestTemporarily(2800);
  const el = liveControlObserver?.getCommentElement(comment.id, comment.author, comment.text);
  if (!el) {
    return { ok: false, error: '该条评论已滚出实时公屏列表，请直接填入回复' };
  }
  const sel = await selectLiveControlCommentElement(el, document);
  if (!sel.ok) {
    return { ok: false, error: '未能激活原生回复状态，请尝试直接点击页面评论' };
  }
  return {
    ok: true,
    mentionPrefix: sel.mentionPrefix,
    replyBannerText: sel.replyBannerText,
  };
}

function getCurrentRoomMetaPayload() {
  if (liveControlObserver) return liveControlObserver.getRoomMeta();
  if (douyinObserver) {
    return { ...douyinObserver.getRoomMeta(), pageMode: 'live_room' as const };
  }
  return {
    roomId: 'unknown',
    roomTitle: activePageMode === 'live_control' ? '抖音直播中控台' : '抖音直播间',
    url: location.href,
    pageMode: activePageMode || ('live_room' as const),
  };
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

  port.postMessage({ type: 'ROOM_META', payload: getCurrentRoomMetaPayload() });
  if (liveControlObserver) {
    const products = liveControlObserver.getLatestProducts();
    if (products.length > 0) {
      const meta = liveControlObserver.getRoomMeta();
      port.postMessage({
        type: 'LIVE_PRODUCTS_SYNC',
        payload: { roomId: meta.roomId, roomTitle: meta.roomTitle, products },
      });
    }
  }
  if (douyinEcomObserver) {
    const latestEcom = douyinEcomObserver.getLatestSnapshot();
    if (latestEcom) {
      const meta = douyinObserver?.getRoomMeta() ?? getCurrentRoomMetaPayload();
      port.postMessage({
        type: 'DOUYIN_ECOM_SNAPSHOT',
        payload: { roomId: meta.roomId, roomTitle: meta.roomTitle, ...latestEcom },
      });
    }
  }

  port.onMessage.addListener(async (msg: { type: string; payload?: unknown }) => {
    if (msg.type === 'STATE_CHANGED') {
      currentState = msg.payload as AssistantStateBundle;
      drawer?.setState(currentState);
      douyinObserver?.updateSelectors(currentState.selectors);
      keepalive?.updateConfig(currentState.streamKeepaliveConfig);
    } else if (msg.type === 'STREAM_KEEPALIVE_CMD') {
      const cmd = msg.payload as { action?: 'pulse_now' | 'recover_now' };
      if (cmd?.action === 'pulse_now') {
        void keepalive?.triggerPulseNow();
      } else if (cmd?.action === 'recover_now') {
        void keepalive?.triggerRecoverNow();
      }
    } else if (msg.type === 'AUDIO_RECORDING_KEEPALIVE_GUARD') {
      const active = Boolean((msg.payload as { active?: boolean } | undefined)?.active);
      keepalive?.setRecordingPauseSuppress(active);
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
    } else if (msg.type === 'TOPIC_UPDATED') {
      drawer?.applyTopicUpdate(msg.payload as TopicRecord);
    } else if (msg.type === 'LIVE_PRODUCTS_UPDATED') {
      drawer?.setLiveProducts(
        Array.isArray(msg.payload) ? (msg.payload as LiveConsoleProductItem[]) : [],
      );
    } else if (msg.type === 'LIVE_METRICS_UPDATED') {
      if (msg.payload) {
        drawer?.setLiveMetrics(msg.payload as LiveConsoleMetricsSnapshot);
      }
    } else if (msg.type === 'EXPLAINING_PRODUCT_UPDATED') {
      const extDrawer = drawer as
        | (AssistantDrawer & { setExplainingDetection?: (det: unknown) => void })
        | null;
      extDrawer?.setExplainingDetection?.(msg.payload ?? null);
    } else if (msg.type === 'AUTO_AI_QUEUE_STATUS') {
      drawer?.setAutoAiQueueStatus(msg.payload as AutoAiQueueStatus);
    } else if (msg.type === 'AUTO_AI_PREFILL') {
      const p = msg.payload as {
        commentId?: string;
        text?: string;
        author?: string;
        commentText?: string;
      };
      if (p?.text) {
        const res = await performFillInput(p.text, {
          onlyIfEmpty: true,
          commentId: p.commentId,
          replyToComment: activePageMode === 'live_control',
          commentAuthor: p.author,
          commentText: p.commentText,
        });
        if (res.ok && p.commentId) {
          await sendRuntimeMessage('MARK_TOPIC_FILLED', {
            commentId: p.commentId,
            text: p.text,
            source: 'ai-auto',
          });
        }
      }
    } else if (msg.type === 'INTERACTION_RESET') {
      drawer?.resetInteractionTimer();
    } else if (msg.type === 'DOUYIN_FILL_INPUT') {
      const req = msg.payload as {
        requestId: string;
        text: string;
        onlyIfEmpty?: boolean;
        commentId?: string;
        source?: string;
        replyToComment?: boolean;
        commentAuthor?: string;
        commentText?: string;
      };
      const result = await performFillInput(req.text, {
        onlyIfEmpty: req.onlyIfEmpty,
        commentId: req.commentId,
        replyToComment: req.replyToComment,
        commentAuthor: req.commentAuthor,
        commentText: req.commentText,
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
    } else if (msg.type === 'DOUYIN_SELECT_COMMENT') {
      const req = msg.payload as {
        requestId: string;
        commentId?: string;
        commentAuthor?: string;
        commentText?: string;
      };
      const selRes = await performSelectComment({
        id: req.commentId,
        author: req.commentAuthor,
        text: req.commentText,
      });
      port?.postMessage({
        type: 'DOUYIN_SELECT_RESULT',
        payload: { requestId: req.requestId, ...selRes },
      });
    } else if (msg.type === 'DOUYIN_REFRESH_CONSOLE_DATA') {
      await liveControlObserver?.refreshSnapshotNow();
    } else if (msg.type === 'DOUYIN_SET_AUTO_KEEP_LATEST') {
      const enabled = Boolean((msg.payload as { enabled?: boolean })?.enabled);
      liveControlObserver?.setAutoKeepLatest(enabled);
      drawer?.setAutoKeepLatest(enabled);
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
  if (msg?.type === 'AUDIO_RECORDING_KEEPALIVE_GUARD') {
    const active = Boolean((msg.payload as { active?: boolean } | undefined)?.active);
    keepalive?.setRecordingPauseSuppress(active);
    sendResponse({ ok: true });
    return undefined;
  }
  if (msg?.type === 'DOUYIN_FILL_INPUT') {
    (async () => {
      try {
        const req = msg.payload as {
          text: string;
          onlyIfEmpty?: boolean;
          commentId?: string;
          replyToComment?: boolean;
          commentAuthor?: string;
          commentText?: string;
        };
        const result = await performFillInput(req.text, req);
        if (result.ok) drawer?.resetInteractionTimer();
        sendResponse(result);
      } catch (err) {
        sendResponse({
          ok: false,
          method: 'failed',
          message: err instanceof Error ? err.message : '填入输入框发生异常',
          textLength: 0,
        });
      }
    })();
    return true;
  }
  if (msg?.type === 'DOUYIN_SEND_PREFILLED') {
    (async () => {
      try {
        if (activePageMode === 'live_control') {
          sendResponse({ ok: false, sent: false, message: '中控台模式暂不支持自动发送' });
          return;
        }
        const req = (msg.payload || {}) as { text?: string };
        const res = await sendPrefilledDouyinChat(String(req.text || ''), currentState.selectors);
        if (res.sent) drawer?.resetInteractionTimer();
        sendResponse(res);
      } catch (err) {
        sendResponse({
          ok: false,
          sent: false,
          message: err instanceof Error ? err.message : '触发发送按钮发生异常',
        });
      }
    })();
    return true;
  }
  if (msg?.type === 'DOUYIN_SELECT_COMMENT') {
    (async () => {
      const req = (msg.payload || {}) as {
        commentId?: string;
        commentAuthor?: string;
        commentText?: string;
      };
      const res = await performSelectComment({
        id: req.commentId,
        author: req.commentAuthor,
        text: req.commentText,
      });
      sendResponse(res);
    })();
    return true;
  }
  if (msg?.type === 'DOUYIN_REFRESH_CONSOLE_DATA') {
    (async () => {
      await liveControlObserver?.refreshSnapshotNow();
      sendResponse({ ok: true });
    })();
    return true;
  }
  if (msg?.type === 'DOUYIN_SCAN_YELLOW_CART') {
    (async () => {
      if (!douyinEcomObserver) {
        sendResponse({ ok: false, count: 0, error: '当前页面不是 live.douyin.com 直播间' });
        return;
      }
      const res = await douyinEcomObserver.scanYellowCartNow();
      sendResponse(res);
    })();
    return true;
  }
  if (msg?.type === 'DOUYIN_SET_AUTO_KEEP_LATEST') {
    const enabled = Boolean((msg.payload as { enabled?: boolean })?.enabled);
    liveControlObserver?.setAutoKeepLatest(enabled);
    drawer?.setAutoKeepLatest(enabled);
    sendResponse({ ok: true });
    return undefined;
  }
  if (msg?.type === 'AUTO_EXPLAIN_COMMAND') {
    (async () => {
      if (!autoExplainController) {
        sendResponse({ ok: false, error: '当前页面不是直播中控台' });
        return;
      }
      const cmd = (msg.payload || {}) as Record<string, unknown>;
      const action = String(cmd.action || '');
      if (action === 'update_config' && cmd.patch && typeof cmd.patch === 'object') {
        await autoExplainController.updateConfig(cmd.patch as Record<string, unknown>);
      } else if (action === 'cancel_task') {
        autoExplainController.cancelTask();
      } else if (action === 'trigger_now') {
        await autoExplainController.triggerTaskNow();
      } else if (action === 'return_now') {
        await autoExplainController.returnToDefaultNow();
      } else if (action === 'extend') {
        autoExplainController.extendTask(Number(cmd.seconds) || 30);
      } else if (action === 'set_default_main') {
        const num = Number(cmd.linkIndex);
        await autoExplainController.setDefaultMainLink(num > 0 ? num : null);
      } else if (action === 'confirm_proposal') {
        await autoExplainController.confirmProposal(
          String(cmd.proposalId || ''),
          Number(cmd.linkIndex) || 0,
          cmd.alsoExplain !== false,
        );
      } else if (action === 'dismiss_proposal') {
        autoExplainController.dismissProposal(String(cmd.proposalId || ''));
      } else if (action === 'capture_ref') {
        await autoExplainController.captureRefForProduct(Number(cmd.linkIndex) || 0, 'manual', false);
      } else if (action === 'verify_now') {
        await autoExplainController.triggerManualVerify();
      } else if (action === 'manual_explain') {
        await autoExplainController.manualExplain(Number(cmd.linkIndex) || 0);
      } else if (action === 'clear_refs') {
        await autoExplainController.clearStoreRefs();
      } else if (action === 'delete_ref') {
        await autoExplainController.deleteRef(String(cmd.refId || ''));
      } else if (action === 'set_visual_note') {
        await autoExplainController.setVisualNote(
          Number(cmd.linkIndex) || 0,
          String(cmd.note || ''),
        );
      }
      const snapshot = autoExplainController.getSnapshot();
      try {
        port?.postMessage({ type: 'AUTO_EXPLAIN_SNAPSHOT', payload: snapshot });
      } catch {
        // ignore
      }
      sendResponse({ ok: true, snapshot });
    })();
    return true;
  }
  return undefined;
});

async function bootstrap(): Promise<void> {
  if (bootstrapped) return;
  const pageMode = detectPageMode(location.href);
  if (!pageMode || !isSupportedExtensionUrl(location.href)) {
    watchSpaControlNavigation();
    return;
  }
  bootstrapped = true;
  activePageMode = pageMode;
  if (pageMode === 'live_room') {
    installWarmupEnterListener();
  }

  const init = await sendRuntimeMessage<{
    state?: AssistantStateBundle;
    recentComments?: CommentItem[];
    topicRecords?: TopicRecord[];
    bridgeConnected?: boolean;
    cloudStatus?: CloudClientStatus;
    extensionUpdate?: ExtensionUpdateInfo | null;
    autoAiQueueStatus?: AutoAiQueueStatus;
    liveProducts?: LiveConsoleProductItem[];
    liveMetrics?: LiveConsoleMetricsSnapshot | null;
  }>('GET_INIT_DATA');

  if (init?.state) {
    currentState = init.state;
  }

  drawer = new AssistantDrawer(currentState, {
    onSaveState: async (next) => {
      currentState = next;
      await sendRuntimeMessage('SAVE_STATE', next);
      douyinObserver?.updateSelectors(next.selectors);
      keepalive?.updateConfig(next.streamKeepaliveConfig);
    },
    onFill: async (text, commentId, source, onlyIfEmpty, options) => {
      const result = await performFillInput(text, {
        onlyIfEmpty,
        autoSend: options?.autoSend,
        commentId,
        replyToComment: options?.replyToComment,
        commentAuthor: options?.commentAuthor,
        commentText: options?.commentText,
        pinAfterPublish: options?.pinAfterPublish,
      });
      if (result.ok) {
        if (source === 'warmup' || source === 'ai-warmup') {
          reportWarmupTextSubmitted(text);
        }
        await sendRuntimeMessage('MARK_TOPIC_FILLED', { commentId, text, source });
      }
      return result;
    },
    onSendPrefilled: async (text) => {
      if (activePageMode === 'live_control') {
        return { ok: false, sent: false, message: '中控台模式暂不支持自动发送' };
      }
      const res = await sendPrefilledDouyinChat(text, currentState.selectors);
      if (res.sent) {
        reportWarmupTextSubmitted(text);
      }
      return res;
    },
    onSelectComment: async (comment) => performSelectComment(comment),
    onRefreshConsoleData: async () => {
      await liveControlObserver?.refreshSnapshotNow();
    },
    onSetAutoKeepLatest: async (enabled) => {
      liveControlObserver?.setAutoKeepLatest(enabled);
    },
    onLocateProduct: (linkIndex, productId, title) =>
      liveControlObserver?.scrollToProductRow(linkIndex, productId, title) ?? false,
    onAiDraft: async (comment, userContext) =>
      sendRuntimeMessage<LlmDraftResult>('LLM_DRAFT', { comment, userContext }),
    onAiWarmup: async (recentWarmups, recentViewerTopics, opts) =>
      sendRuntimeMessage<LlmDraftResult>('LLM_WARMUP', {
        recentWarmups,
        recentViewerTopics,
        journeyMode: opts?.journeyMode,
        targetLinkNo: opts?.targetLinkNo,
      }),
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
        douyinObserver?.updateSelectors(res.state.selectors);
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
    onBackfillAutoAi: async () =>
      sendRuntimeMessage<{ ok: boolean; queuedCount?: number }>('BACKFILL_AUTO_AI', { limit: 6 }),
    onSyncCloudProducts: async () =>
      sendRuntimeMessage<{ ok: boolean; products?: LiveConsoleProductItem[] }>(
        'SYNC_CLOUD_LIVE_PRODUCTS',
      ),
    onSaveAiMemory: async (payload) =>
      sendRuntimeMessage<{
        ok: boolean;
        cloudSynced?: boolean;
        error?: string;
        state?: AssistantStateBundle;
      }>('SAVE_AI_MEMORY', payload),
    onAutoExplainUpdateConfig: async (patch) => {
      await autoExplainController?.updateConfig(patch);
    },
    onAutoExplainCancelTask: () => autoExplainController?.cancelTask(),
    onAutoExplainTriggerNow: async () => {
      await autoExplainController?.triggerTaskNow();
    },
    onAutoExplainReturnNow: async () => {
      await autoExplainController?.returnToDefaultNow();
    },
    onAutoExplainExtend: (seconds) => autoExplainController?.extendTask(seconds),
    onAutoExplainSetDefaultMain: async (linkIndex) => {
      await autoExplainController?.setDefaultMainLink(linkIndex);
    },
    onAutoExplainConfirmProposal: async (proposalId, linkIndex, alsoExplain) => {
      await autoExplainController?.confirmProposal(proposalId, linkIndex, alsoExplain);
    },
    onAutoExplainDismissProposal: (proposalId) =>
      autoExplainController?.dismissProposal(proposalId),
    onAutoExplainCaptureRef: async (linkIndex) =>
      (await autoExplainController?.captureRefForProduct(linkIndex, 'manual', false)) ?? false,
    onAutoExplainVerifyNow: async () => {
      await autoExplainController?.triggerManualVerify();
    },
    onAutoExplainManualExplain: async (linkIndex) => {
      await autoExplainController?.manualExplain(linkIndex);
    },
    onAutoExplainClearRefs: async () => {
      await autoExplainController?.clearStoreRefs();
    },
    onAutoExplainDeleteRef: async (refId) => {
      await autoExplainController?.deleteRef(refId);
    },
    onAutoExplainSetVisualNote: async (linkIndex, note) => {
      await autoExplainController?.setVisualNote(linkIndex, note);
    },
  });

  try {
    const pref = await chrome.storage.local.get(SHOW_IN_PAGE_DRAWER_STORAGE_KEY);
    drawer.setHostVisible(Boolean(pref?.[SHOW_IN_PAGE_DRAWER_STORAGE_KEY]));
  } catch {
    drawer.setHostVisible(false);
  }
  try {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === 'local' && SHOW_IN_PAGE_DRAWER_STORAGE_KEY in changes) {
        drawer?.setHostVisible(Boolean(changes[SHOW_IN_PAGE_DRAWER_STORAGE_KEY]?.newValue));
      }
    });
  } catch {
    // ignore storage listener errors
  }

  if (init?.liveProducts?.length) {
    drawer.setLiveProducts(init.liveProducts);
  }
  if (init?.liveMetrics) {
    drawer.setLiveMetrics(init.liveMetrics);
  }

  if (pageMode === 'live_control') {
    autoExplainController = new AutoExplainController({
      getStoreKey: () =>
        currentState.activeStoreId ||
        currentState.stores?.find((s) => s.id === currentState.activeStoreId)?.name ||
        'default',
      onSnapshot: (snap) => {
        drawer?.setAutoExplainSnapshot(snap);
        try {
          port?.postMessage({ type: 'AUTO_EXPLAIN_SNAPSHOT', payload: snap });
        } catch {
          // ignore if disconnected
        }
      },
      onToast: (msg, err) => {
        drawer?.showExternalToast(msg, err);
      },
      onVisionVerify: async (payload) => {
        const res = await sendRuntimeMessage<VisionVerifyResult>('LLM_VERIFY_FRAME', payload);
        return (
          res || {
            ok: false,
            detectedLinkIndex: null,
            confidence: 0,
            topCandidates: [],
            ambiguous: true,
            summary: '扩展通信异常，多模态核对未返回结果',
            usedSource: 'vision',
            error: 'ipc-failed',
          }
        );
      },
      fallbackFetchImageDataUrl: async (url) => {
        const res = await sendRuntimeMessage<{ ok: boolean; dataUrl?: string }>(
          'FETCH_IMAGE_DATA_URL',
          { url },
        );
        return res?.ok ? res.dataUrl || null : null;
      },
    });
    if (init?.liveProducts?.length) {
      autoExplainController.setProducts(init.liveProducts);
    }

    liveControlObserver = new LiveControlObserver({
      onComment: (comment) => {
        const finalComment = markCommentWarmupStatus(comment);
        if (!finalComment.isSystem && !finalComment.isAnchor && !finalComment.isWarmupAccount) {
          keepalive?.notifyCommentReceived(finalComment.timestamp);
          autoExplainController?.handleComment(finalComment);
        }
        if (port) {
          try {
            port.postMessage({ type: 'COMMENT_CAPTURED', payload: finalComment });
          } catch {
            // wait for reconnect
          }
        }
        const matches = matchFaqs(finalComment.text, currentState.faqs);
        const record = buildTopicRecordFromComment(finalComment, matches);
        drawer?.pushComment(finalComment, record);
      },
      onRoomChange: (meta) => {
        drawer?.setRoomMeta(meta);
        try {
          port?.postMessage({ type: 'ROOM_META', payload: meta });
        } catch {
          // ignore
        }
      },
      onProductsChange: (products, meta) => {
        drawer?.setLiveProducts(products);
        autoExplainController?.setProducts(products);
        try {
          port?.postMessage({
            type: 'LIVE_PRODUCTS_SYNC',
            payload: { roomId: meta.roomId, roomTitle: meta.roomTitle, products },
          });
        } catch {
          // ignore
        }
      },
      onMetricsSnapshot: (snapshot, meta) => {
        drawer?.setLiveMetrics(snapshot);
        try {
          port?.postMessage({
            type: 'LIVE_METRICS_SNAPSHOT',
            payload: { roomId: meta.roomId, roomTitle: meta.roomTitle, snapshot },
          });
        } catch {
          // ignore
        }
      },
    });
    drawer.setRoomMeta(liveControlObserver.getRoomMeta());
    if (init?.liveProducts?.length) drawer.setLiveProducts(init.liveProducts);
    if (init?.liveMetrics) drawer.setLiveMetrics(init.liveMetrics);
  }

  drawer.setInitialData(
    currentState,
    init?.recentComments || [],
    init?.topicRecords || [],
    Boolean(init?.bridgeConnected),
    init?.cloudStatus,
  );
  if (init?.autoAiQueueStatus) {
    drawer.setAutoAiQueueStatus(init.autoAiQueueStatus);
  }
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

  if (pageMode === 'live_control') {
    keepalive = new DouyinStreamKeepalive(currentState.streamKeepaliveConfig, {
      pageMode: 'live_control',
      getRoomMeta: () =>
        liveControlObserver?.getRoomMeta() ?? {
          roomId: 'live-control',
          roomTitle: '抖音直播中控台',
          url: location.href,
        },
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
      onRecovered: () => {
        liveControlObserver?.keepLatestMessagesNow();
        void liveControlObserver?.refreshSnapshotNow();
        drawer?.resetInteractionTimer();
      },
    });
    connectPort();
    liveControlObserver?.start();
    keepalive.start();
    return;
  }

  douyinObserver = new DouyinChatObserver(currentState.selectors, {
    onComment: (comment) => {
      const finalComment = markCommentWarmupStatus(comment);
      if (!finalComment.isSystem && !finalComment.isAnchor && !finalComment.isWarmupAccount) {
        keepalive?.notifyCommentReceived(finalComment.timestamp);
      }
      if (port) {
        try {
          port.postMessage({ type: 'COMMENT_CAPTURED', payload: finalComment });
        } catch {
          // wait for reconnect
        }
      }
      const matches = matchFaqs(finalComment.text, currentState.faqs);
      const record = buildTopicRecordFromComment(finalComment, matches);
      drawer?.pushComment(finalComment, record);
    },
    onRoomChange: (meta) => {
      const payload = { ...meta, pageMode: 'live_room' as const };
      drawer?.setRoomMeta(payload);
      try {
        port?.postMessage({ type: 'ROOM_META', payload });
      } catch {
        // ignore
      }
    },
  });

  keepalive = new DouyinStreamKeepalive(currentState.streamKeepaliveConfig, {
    getRoomMeta: () =>
      douyinObserver?.getRoomMeta() ?? { roomId: 'unknown', roomTitle: '抖音直播间', url: location.href },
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

  if (location.hostname.toLowerCase() === 'live.douyin.com') {
    douyinEcomObserver = new DouyinEcomObserver({
      onEcomSnapshot: (snapshot) => {
        const meta = douyinObserver?.getRoomMeta() ?? getCurrentRoomMetaPayload();
        try {
          port?.postMessage({
            type: 'DOUYIN_ECOM_SNAPSHOT',
            payload: {
              roomId: meta.roomId,
              roomTitle: meta.roomTitle,
              ...snapshot,
            },
          });
        } catch {
          // wait for reconnect
        }
      },
    });
  }

  connectPort();
  douyinObserver.start();
  douyinEcomObserver?.start();
  keepalive.start();
}

function watchSpaControlNavigation(): void {
  if (spaWatcherStarted) return;
  const host = location.hostname.toLowerCase();
  if (host !== 'fxg.jinritemai.com' && host !== 'buyin.jinritemai.com') return;
  spaWatcherStarted = true;
  const timer = window.setInterval(() => {
    if (bootstrapped) {
      window.clearInterval(timer);
      return;
    }
    if (isSupportedExtensionUrl(location.href)) {
      window.clearInterval(timer);
      void bootstrap();
    }
  }, 1500);
}

void bootstrap();
