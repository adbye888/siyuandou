import {
  applyRoomSessionTransition,
  buildTopicRecordFromComment,
  collectAllStoreWarmupTexts,
  collectAllWarmupAccountNicknames,
  createDefaultLiveAutomationLocalRuntime,
  createDefaultStateBundle,
  DEFAULT_DOUYIN_SELECTORS,
  generateId,
  isLikelyUnmaskedNickname,
  isPlaceholderRoomId,
  isWarmupAccountMessage,
  matchFaqs,
  normalizeLiveAutomationConfig,
  normalizeLiveAutomationLocalRuntime,
  normalizeStateBundle,
  resolveEffectiveCommentGroups,
  type AssistantStateBundle,
  type AutoAiQueueStatus,
  type CloudClientStatus,
  type CommentItem,
  type ExtensionUpdateInfo,
  type FillResult,
  type LiveAutoCommand,
  type LiveAutoLogEntry,
  type LiveAutomationConfig,
  type LiveAutomationLocalRuntime,
  type LiveAutoUiSnapshot,
  type LiveConsoleMetricsSnapshot,
  type LiveConsoleProductItem,
  type LlmConfig,
  type LlmDraftResult,
  type LlmTestResult,
  type PageMode,
  type TopicRecord,
  type VisionVerifyResult,
} from '@douyin-assistant/shared';
import {
  AutoCommentController,
  detectLiveControlCaptcha,
} from './auto-comment-controller.js';
import { AutoExplainController } from './auto-explain-controller.js';
import { AutoLuckyBagController } from './auto-luckybag-controller.js';
import { AssistantDrawer, SHOW_IN_PAGE_DRAWER_STORAGE_KEY } from './drawer.js';
import { DouyinEcomObserver } from './douyin-ecom-observer.js';
import { DouyinChatObserver } from './douyin-observer.js';
import { ExplainArbitrator } from './explain-arbitrator.js';
import { ExplainCarouselController } from './explain-carousel-controller.js';
import {
  clickLiveControlExplainButton,
  detectCurrentDomExplainingLink,
} from './live-control-actions.js';
import {
  fillLiveControlChatInput,
  installLiveControlHumanInputTracker,
  publishLiveControlAiReply,
  selectLiveControlCommentElement,
} from './live-control-filler.js';
import { LiveControlObserver } from './live-control-observer.js';
import { fillDouyinChatInput, sendPrefilledDouyinChat } from './slate-filler.js';
import { DouyinStreamKeepalive } from './stream-keepalive.js';
import { detectPageMode, isSupportedExtensionUrl } from '../domain.js';

const LIVE_AUTOMATION_RUNTIME_STORAGE_KEY = 'jjzl_live_automation_runtime_v1';
const AUTO_AI_SEND_COOLDOWN_MS = 3000;
const AUTO_AI_SENT_IDS_MAX = 200;

let currentState: AssistantStateBundle = createDefaultStateBundle();
const autoSentCommentIds = new Set<string>();
let lastAutoAiSendAt = 0;
let autoAiSendInFlight = false;

function rememberAutoSentCommentId(commentId?: string): void {
  if (!commentId) return;
  autoSentCommentIds.add(commentId);
  while (autoSentCommentIds.size > AUTO_AI_SENT_IDS_MAX) {
    const oldest = autoSentCommentIds.values().next().value;
    if (!oldest) break;
    autoSentCommentIds.delete(oldest);
  }
}
let activePageMode: PageMode | null = null;
let port: chrome.runtime.Port | null = null;
let drawer: AssistantDrawer | null = null;
let douyinObserver: DouyinChatObserver | null = null;
let douyinEcomObserver: DouyinEcomObserver | null = null;
let liveControlObserver: LiveControlObserver | null = null;
let autoExplainController: AutoExplainController | null = null;
let explainArbitrator: ExplainArbitrator | null = null;
let autoCommentController: AutoCommentController | null = null;
let explainCarouselController: ExplainCarouselController | null = null;
let autoLuckyBagController: AutoLuckyBagController | null = null;
let disposeHumanInputTracker: (() => void) | null = null;
let keepalive: DouyinStreamKeepalive | null = null;
let heartbeatTimer: number | null = null;
let reconnectTimer: number | null = null;
let invalidated = false;
let bootstrapped = false;
let spaWatcherStarted = false;
let warmupKeyListenerBound = false;

type LiveAutoModuleKey = 'autoComment' | 'explainCarousel' | 'autoLuckyBag';

let liveAutoRuntime: LiveAutomationLocalRuntime = createDefaultLiveAutomationLocalRuntime();
let liveAutoStoreId = 'default';
let liveAutoStoreLoading = false;
let liveAutoStoreSwitchSeq = 0;
let liveAutoLogs: LiveAutoLogEntry[] = [];
let latestLiveControlProducts: LiveConsoleProductItem[] = [];
let latestLiveControlStatus: string | undefined;
let liveAutoInitialRoomResolved = false;
const liveAutoManualToggledModules = new Set<LiveAutoModuleKey>();
let lastPersistedCommentCursor: number | null = null;
let lastPersistedCarouselCursor: number | null = null;
let liveAutoRuntimeWriteChain: Promise<void> = Promise.resolve();

function getActiveStoreId(): string {
  return currentState.activeStoreId || 'default';
}

function getEffectiveLiveAutomationConfig(): LiveAutomationConfig {
  const activeStore = currentState.stores?.find((s) => s.id === currentState.activeStoreId);
  return normalizeLiveAutomationConfig(
    currentState.liveAutomationConfig || activeStore?.liveAutomationConfig,
  );
}

function isRealRoomId(roomId?: string): boolean {
  return !isPlaceholderRoomId(roomId);
}

function getCurrentLiveControlRoomId(): string {
  const roomId = liveControlObserver?.getRoomMeta().roomId || '';
  if (isRealRoomId(roomId)) return roomId;
  return isRealRoomId(liveAutoRuntime.lastRoomId) ? liveAutoRuntime.lastRoomId : '';
}

async function readLiveAutoRuntime(storeId: string): Promise<LiveAutomationLocalRuntime> {
  await liveAutoRuntimeWriteChain.catch(() => undefined);
  try {
    const res = await chrome.storage.local.get(LIVE_AUTOMATION_RUNTIME_STORAGE_KEY);
    const rawMap = res?.[LIVE_AUTOMATION_RUNTIME_STORAGE_KEY];
    if (rawMap && typeof rawMap === 'object') {
      const entry = (rawMap as Record<string, Partial<LiveAutomationLocalRuntime> | undefined>)[
        storeId
      ];
      return normalizeLiveAutomationLocalRuntime(entry ?? null);
    }
  } catch {
    // ignore storage read errors
  }
  return createDefaultLiveAutomationLocalRuntime();
}

function persistLiveAutoRuntimePatch(
  mutator: (current: LiveAutomationLocalRuntime) => LiveAutomationLocalRuntime,
  storeIdOverride?: string,
): Promise<LiveAutomationLocalRuntime> {
  const targetStoreId = storeIdOverride || getActiveStoreId();
  let nextResult = liveAutoRuntime;
  liveAutoRuntimeWriteChain = liveAutoRuntimeWriteChain
    .catch(() => undefined)
    .then(async () => {
      try {
        const res = await chrome.storage.local.get(LIVE_AUTOMATION_RUNTIME_STORAGE_KEY);
        const rawMap =
          res?.[LIVE_AUTOMATION_RUNTIME_STORAGE_KEY] &&
          typeof res[LIVE_AUTOMATION_RUNTIME_STORAGE_KEY] === 'object'
            ? {
                ...(res[LIVE_AUTOMATION_RUNTIME_STORAGE_KEY] as Record<
                  string,
                  Partial<LiveAutomationLocalRuntime> | undefined
                >),
              }
            : {};
        const existing = normalizeLiveAutomationLocalRuntime(rawMap[targetStoreId] ?? null);
        const updated = normalizeLiveAutomationLocalRuntime(mutator(existing));
        rawMap[targetStoreId] = updated;
        if (targetStoreId === getActiveStoreId()) {
          liveAutoRuntime = updated;
        }
        nextResult = updated;
        await chrome.storage.local.set({ [LIVE_AUTOMATION_RUNTIME_STORAGE_KEY]: rawMap });
      } catch {
        // ignore storage write errors
      }
    });
  return liveAutoRuntimeWriteChain.then(() => nextResult);
}

function pushLiveAutoLog(
  module: LiveAutoLogEntry['module'],
  level: LiveAutoLogEntry['level'],
  message: string,
): void {
  const clean = String(message || '').trim();
  if (!clean) return;
  liveAutoLogs = [
    {
      id: generateId('lauto'),
      timestamp: Date.now(),
      module,
      level,
      message: clean,
    },
    ...liveAutoLogs,
  ].slice(0, 50);
  emitLiveAutoSnapshot();
}

function buildLiveAutoUiSnapshot(): LiveAutoUiSnapshot | null {
  if (
    activePageMode !== 'live_control' ||
    !autoCommentController ||
    !explainCarouselController ||
    !autoLuckyBagController
  ) {
    return null;
  }
  return {
    roomId: getCurrentLiveControlRoomId(),
    ...(latestLiveControlStatus ? { liveStatus: latestLiveControlStatus } : {}),
    autoComment: autoCommentController.getSnapshot(),
    explainCarousel: explainCarouselController.getSnapshot(),
    autoLuckyBag: autoLuckyBagController.getSnapshot(),
    logs: [...liveAutoLogs],
    updatedAt: Date.now(),
  };
}

function emitLiveAutoSnapshot(): void {
  const snap = buildLiveAutoUiSnapshot();
  if (!snap || !port) return;
  try {
    port.postMessage({ type: 'LIVE_AUTO_SNAPSHOT', payload: snap });
  } catch {
    // wait for reconnect
  }
}

function createExplainCarouselInstance(
  cfg: LiveAutomationConfig,
  runtime: LiveAutomationLocalRuntime,
): ExplainCarouselController {
  const ctrl = new ExplainCarouselController({
    initialConfig: cfg.explainCarousel,
    initialSingleLinkIndex: runtime.sessionOverrides.singleExplainLinkIndex,
    initialSingleProductId: runtime.sessionOverrides.singleExplainProductId,
    initialCursor: runtime.sessionOverrides.carouselCursor,
    initialLiveStatus: latestLiveControlStatus,
    arbitrator: explainArbitrator ?? undefined,
    detectLiveDomExplaining: () => detectCurrentDomExplainingLink(),
    onSnapshot: (snap) => {
      const nextCursor = Math.max(0, Math.floor(Number(snap.cursorIndex) || 0));
      if (
        !liveAutoStoreLoading &&
        liveAutoStoreId === getActiveStoreId() &&
        lastPersistedCarouselCursor !== nextCursor
      ) {
        lastPersistedCarouselCursor = nextCursor;
        const targetStoreId = liveAutoStoreId;
        void persistLiveAutoRuntimePatch(
          (cur) => ({
            ...cur,
            sessionOverrides: {
              ...cur.sessionOverrides,
              carouselCursor: nextCursor,
            },
          }),
          targetStoreId,
        );
      }
      emitLiveAutoSnapshot();
    },
    onLog: (level, message) => pushLiveAutoLog('explainCarousel', level, message),
    onError: (message) => drawer?.showExternalToast(message, true),
    onRunningChange: (running) => {
      void persistLiveAutoRuntimePatch((cur) => ({
        ...cur,
        running: { ...cur.running, explainCarousel: running },
      }));
    },
  });
  if (latestLiveControlProducts.length > 0 || currentState.products.length > 0) {
    ctrl.setProducts(latestLiveControlProducts, currentState.products);
  }
  return ctrl;
}

function syncControllersFromStateChange(): void {
  if (activePageMode !== 'live_control') return;
  const nextStoreId = getActiveStoreId();

  const applyConfigs = (runtime: LiveAutomationLocalRuntime, cfg: LiveAutomationConfig) => {
    const resolved = resolveEffectiveCommentGroups(cfg, runtime);
    autoCommentController?.updateConfig(cfg.autoComment, resolved.groups, {
      isLocalOverride: resolved.isLocalOverride,
    });
    explainCarouselController?.updateConfig(cfg.explainCarousel);
    explainCarouselController?.setProducts(latestLiveControlProducts, currentState.products);
    autoLuckyBagController?.updateConfig(
      cfg.autoLuckyBag,
      runtime.sessionOverrides.selectedLuckyBagTemplateKeys,
    );
    emitLiveAutoSnapshot();
  };

  if (nextStoreId !== liveAutoStoreId) {
    liveAutoStoreId = nextStoreId;
    liveAutoStoreLoading = true;
    const switchSeq = ++liveAutoStoreSwitchSeq;
    liveAutoInitialRoomResolved = false;
    liveAutoManualToggledModules.clear();

    autoCommentController?.setRunning(false);
    explainCarouselController?.setRunning(false);
    autoLuckyBagController?.setCopyLogs([]);
    autoLuckyBagController?.abortBatchCopy();
    autoLuckyBagController?.abortBatchDelete();
    autoLuckyBagController?.setRunning(false);

    void readLiveAutoRuntime(nextStoreId).then((loaded) => {
      if (invalidated || switchSeq !== liveAutoStoreSwitchSeq || getActiveStoreId() !== nextStoreId) {
        return;
      }
      liveAutoStoreLoading = false;
      liveAutoRuntime = loaded;
      lastPersistedCommentCursor = loaded.sessionOverrides.commentCursor ?? 0;
      lastPersistedCarouselCursor = loaded.sessionOverrides.carouselCursor ?? 0;
      const freshCfg = getEffectiveLiveAutomationConfig();

      autoCommentController?.setRoomId(loaded.lastRoomId);
      autoLuckyBagController?.setRoomId(loaded.lastRoomId);
      autoLuckyBagController?.setCopyLogs(loaded.luckyBagCopyLogs);
      explainCarouselController?.destroy();
      explainCarouselController = createExplainCarouselInstance(freshCfg, loaded);

      applyConfigs(loaded, freshCfg);

      const currentRoomId = liveControlObserver?.getRoomMeta().roomId || '';
      if (isRealRoomId(currentRoomId)) {
        void handleLiveAutoRoomChange(currentRoomId);
      }
    });
    return;
  }

  if (liveAutoStoreLoading) return;
  applyConfigs(liveAutoRuntime, getEffectiveLiveAutomationConfig());
}

async function handleLiveAutoRoomChange(nextRoomId: string): Promise<void> {
  if (activePageMode !== 'live_control' || liveAutoStoreLoading || !isRealRoomId(nextRoomId)) return;
  const targetStoreId = getActiveStoreId();
  const switchSeq = liveAutoStoreSwitchSeq;
  const cfg = getEffectiveLiveAutomationConfig();
  const wasPendingInitialCheck = !liveAutoInitialRoomResolved;
  liveAutoInitialRoomResolved = true;

  let transitionChanged = false;
  let previousRoomId = '';
  const updated = await persistLiveAutoRuntimePatch((cur) => {
    previousRoomId = cur.lastRoomId;
    const res = applyRoomSessionTransition(cur, cfg, nextRoomId);
    transitionChanged = res.changed;
    return res.runtime;
  }, targetStoreId);

  if (invalidated || switchSeq !== liveAutoStoreSwitchSeq || getActiveStoreId() !== targetStoreId) {
    return;
  }

  const hadRealPreviousRoom = isRealRoomId(previousRoomId);
  if (transitionChanged && hadRealPreviousRoom) {
    liveAutoManualToggledModules.clear();
    lastPersistedCommentCursor = updated.sessionOverrides.commentCursor ?? 0;
    lastPersistedCarouselCursor = updated.sessionOverrides.carouselCursor ?? 0;
  }

  if (wasPendingInitialCheck) {
    if (transitionChanged) {
      autoCommentController?.onRoomChanged(nextRoomId);
      autoLuckyBagController?.onRoomChanged(nextRoomId);
      if (hadRealPreviousRoom) {
        explainCarouselController?.destroy();
        explainCarouselController = createExplainCarouselInstance(cfg, updated);
        pushLiveAutoLog('system', 'info', '检测到进入新直播间，已按常驻规则同步自动化开关');
      }
    }
    if (
      !liveAutoManualToggledModules.has('autoComment') &&
      updated.running.autoComment &&
      !autoCommentController?.getSnapshot().running
    ) {
      autoCommentController?.setRunning(true);
    }
    if (
      !liveAutoManualToggledModules.has('explainCarousel') &&
      updated.running.explainCarousel &&
      !explainCarouselController?.getSnapshot().running
    ) {
      explainCarouselController?.setRunning(true);
    }
    if (
      !liveAutoManualToggledModules.has('autoLuckyBag') &&
      updated.running.autoLuckyBag &&
      !autoLuckyBagController?.getSnapshot().running
    ) {
      autoLuckyBagController?.setRunning(true);
    }
    emitLiveAutoSnapshot();
    return;
  }

  if (!transitionChanged) return;
  autoCommentController?.onRoomChanged(nextRoomId);
  autoLuckyBagController?.onRoomChanged(nextRoomId);
  if (hadRealPreviousRoom) {
    const carouselWasRunning = Boolean(explainCarouselController?.getSnapshot().running);
    explainCarouselController?.destroy();
    explainCarouselController = createExplainCarouselInstance(cfg, updated);
    if (updated.running.explainCarousel) {
      explainCarouselController.setRunning(true);
    } else if (carouselWasRunning && !cfg.explainCarousel.persistent) {
      pushLiveAutoLog('explainCarousel', 'info', '进入新直播间且未开启常驻，自动讲解轮播已停止');
    }
  }
  emitLiveAutoSnapshot();
}

async function handleLiveAutoCommand(
  cmd: LiveAutoCommand,
): Promise<{ ok: boolean; snapshot?: LiveAutoUiSnapshot; error?: string }> {
  if (liveAutoStoreLoading) {
    return { ok: false, error: '正在切换店铺运行态，请稍候重试' };
  }
  if (
    activePageMode !== 'live_control' ||
    !autoCommentController ||
    !explainCarouselController ||
    !autoLuckyBagController
  ) {
    return { ok: false, error: '当前页面不是直播中控台' };
  }
  if (!cmd || typeof cmd !== 'object' || !('type' in cmd)) {
    return { ok: false, error: '无效的自动化指令' };
  }

  const cfg = getEffectiveLiveAutomationConfig();
  const startSwitchSeq = liveAutoStoreSwitchSeq;
  const isStaleStoreContext = (): boolean =>
    invalidated || liveAutoStoreLoading || startSwitchSeq !== liveAutoStoreSwitchSeq;

  switch (cmd.type) {
    case 'toggle_module': {
      liveAutoManualToggledModules.add(cmd.module);
      await persistLiveAutoRuntimePatch((cur) => ({
        ...cur,
        running: {
          ...cur.running,
          [cmd.module]: Boolean(cmd.running),
        },
      }));
      if (isStaleStoreContext()) {
        return { ok: false, error: '店铺已切换，自动化开关操作已取消' };
      }
      if (cmd.module === 'autoComment') {
        autoCommentController.setRunning(Boolean(cmd.running));
      } else if (cmd.module === 'explainCarousel') {
        explainCarouselController.setRunning(Boolean(cmd.running));
      } else if (cmd.module === 'autoLuckyBag') {
        autoLuckyBagController.setRunning(Boolean(cmd.running));
      }
      break;
    }
    case 'update_config': {
      const merged = normalizeLiveAutomationConfig({
        ...cfg,
        ...cmd.patch,
        dataPanel: cmd.patch.dataPanel
          ? { ...cfg.dataPanel, ...cmd.patch.dataPanel }
          : cfg.dataPanel,
        autoComment: cmd.patch.autoComment
          ? { ...cfg.autoComment, ...cmd.patch.autoComment }
          : cfg.autoComment,
        explainCarousel: cmd.patch.explainCarousel
          ? { ...cfg.explainCarousel, ...cmd.patch.explainCarousel }
          : cfg.explainCarousel,
        autoLuckyBag: cmd.patch.autoLuckyBag
          ? { ...cfg.autoLuckyBag, ...cmd.patch.autoLuckyBag }
          : cfg.autoLuckyBag,
        commentGroups: cmd.patch.commentGroups ?? cfg.commentGroups,
      });
      const activeId = currentState.activeStoreId;
      const nextStores = (currentState.stores || []).map((store) =>
        store.id === activeId ? { ...store, liveAutomationConfig: merged } : store,
      );
      currentState = {
        ...currentState,
        liveAutomationConfig: merged,
        stores: nextStores,
      };
      syncControllersFromStateChange();
      await sendRuntimeMessage('SAVE_STATE', currentState);
      if (isStaleStoreContext()) {
        return { ok: false, error: '店铺已切换，配置同步已中止' };
      }
      break;
    }
    case 'update_local_comment_groups': {
      const updated = await persistLiveAutoRuntimePatch((cur) => {
        if (cmd.groups === null) {
          const { localCommentGroupsOverride: _removed, ...rest } = cur;
          return rest;
        }
        return {
          ...cur,
          localCommentGroupsOverride: {
            baseCloudVersion:
              cmd.baseCloudVersion ?? currentState.cloudConfig?.appliedConfigVersion ?? 0,
            groups: cmd.groups,
          },
        };
      });
      if (isStaleStoreContext()) {
        return { ok: false, error: '店铺已切换，发评话术组更新已取消' };
      }
      const resolved = resolveEffectiveCommentGroups(cfg, updated);
      autoCommentController.updateConfig(cfg.autoComment, resolved.groups, {
        isLocalOverride: resolved.isLocalOverride,
      });
      pushLiveAutoLog(
        'autoComment',
        'info',
        cmd.groups === null ? '已恢复云端默认发评话术组' : '已应用本机临时发评话术组',
      );
      break;
    }
    case 'update_session_overrides': {
      const updated = await persistLiveAutoRuntimePatch((cur) => ({
        ...cur,
        sessionOverrides: {
          ...cur.sessionOverrides,
          ...cmd.patch,
        },
      }));
      if (isStaleStoreContext()) {
        return { ok: false, error: '店铺已切换，会话配置更新已取消' };
      }
      if ('selectedLuckyBagTemplateKeys' in cmd.patch) {
        autoLuckyBagController.updateConfig(
          cfg.autoLuckyBag,
          updated.sessionOverrides.selectedLuckyBagTemplateKeys,
        );
      }
      if ('singleExplainLinkIndex' in cmd.patch || 'singleExplainProductId' in cmd.patch) {
        explainCarouselController.setSingleTarget(
          updated.sessionOverrides.singleExplainLinkIndex,
          updated.sessionOverrides.singleExplainProductId,
        );
      }
      break;
    }
    case 'refresh_lucky_bags': {
      await autoLuckyBagController.refreshNow();
      if (isStaleStoreContext()) {
        return { ok: false, error: '店铺已切换，福袋刷新已取消' };
      }
      break;
    }
    case 'start_lucky_bag_now': {
      await autoLuckyBagController.launchTemplateOnce(cmd.templateKey || '', cmd.activityId);
      if (isStaleStoreContext()) {
        return { ok: false, error: '店铺已切换，福袋发放回调已忽略' };
      }
      break;
    }
    case 'batch_copy_lucky_bags': {
      void autoLuckyBagController.batchCopy(cmd.activityId, cmd.prizeName, cmd.count);
      break;
    }
    case 'abort_batch_copy_lucky_bags': {
      autoLuckyBagController.abortBatchCopy();
      break;
    }
    case 'batch_delete_lucky_bags': {
      const targetController = autoLuckyBagController;
      void targetController
        .batchDelete(cmd.activityIds)
        .then(async () => {
          if (isStaleStoreContext() || autoLuckyBagController !== targetController) {
            return;
          }
          const snap = targetController.getSnapshot();
          if (snap.lastPollAt === undefined) {
            return;
          }
          const activeTemplateKeys = new Set(
            snap.templateGroups
              .filter((g) => g.remainingCount > 0 || g.runningCount > 0)
              .map((g) => g.templateKey),
          );
          let pruned = false;
          const updated = await persistLiveAutoRuntimePatch((cur) => {
            const prevKeys = cur.sessionOverrides.selectedLuckyBagTemplateKeys || [];
            const nextKeys = prevKeys.filter((key) => activeTemplateKeys.has(key));
            if (nextKeys.length === prevKeys.length) {
              return cur;
            }
            pruned = true;
            return {
              ...cur,
              sessionOverrides: {
                ...cur.sessionOverrides,
                selectedLuckyBagTemplateKeys: nextKeys,
              },
            };
          });
          if (
            pruned &&
            !isStaleStoreContext() &&
            autoLuckyBagController === targetController
          ) {
            const latestCfg = getEffectiveLiveAutomationConfig();
            targetController.updateConfig(
              latestCfg.autoLuckyBag,
              updated.sessionOverrides.selectedLuckyBagTemplateKeys,
            );
            emitLiveAutoSnapshot();
          }
        })
        .catch(() => undefined);
      break;
    }
    case 'manual_explain': {
      if (autoExplainController && cmd.linkIndex > 0) {
        await autoExplainController.manualExplain(cmd.linkIndex);
      } else {
        const res = await clickLiveControlExplainButton(cmd.linkIndex, cmd.productId, cmd.title);
        drawer?.showExternalToast(res.message, !res.ok);
      }
      if (isStaleStoreContext()) {
        return { ok: false, error: '店铺已切换，手动讲解回调已忽略' };
      }
      break;
    }
    case 'restart_carousel': {
      const wasRunning = explainCarouselController.getSnapshot().running;
      lastPersistedCarouselCursor = 0;
      const updated = await persistLiveAutoRuntimePatch((cur) => ({
        ...cur,
        sessionOverrides: {
          ...cur.sessionOverrides,
          carouselCursor: 0,
        },
      }));
      if (isStaleStoreContext()) {
        return { ok: false, error: '店铺已切换，重启轮播已取消' };
      }
      explainCarouselController.destroy();
      explainCarouselController = createExplainCarouselInstance(cfg, updated);
      if (wasRunning) {
        explainCarouselController.setRunning(true);
      }
      pushLiveAutoLog('explainCarousel', 'info', '已重置轮播游标并重新开始');
      break;
    }
    case 'resume_carousel_now': {
      explainCarouselController.resumeFromAiYieldNow();
      break;
    }
    default: {
      const _exhaustive: never = cmd;
      return { ok: false, error: `未知自动化指令：${String(_exhaustive)}` };
    }
  }

  const snapshot = buildLiveAutoUiSnapshot();
  if (snapshot) {
    emitLiveAutoSnapshot();
    return { ok: true, snapshot };
  }
  return { ok: false, error: '无法生成自动化快照' };
}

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
  if (reconnectTimer !== null) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  disposeHumanInputTracker?.();
  disposeHumanInputTracker = null;
  autoCommentController?.destroy();
  autoCommentController = null;
  explainCarouselController?.destroy();
  explainCarouselController = null;
  autoLuckyBagController?.destroy();
  autoLuckyBagController = null;
  autoExplainController?.destroy();
  autoExplainController = null;
  explainArbitrator?.destroy();
  explainArbitrator = null;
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

function schedulePortReconnect(delayMs = 1500): void {
  if (invalidated || reconnectTimer !== null) return;
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = null;
    connectPort();
  }, delayMs);
}

function connectPort(): void {
  if (invalidated || !chrome.runtime?.id) {
    handleExtensionInvalidated();
    return;
  }
  if (reconnectTimer !== null) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  let nextPort: chrome.runtime.Port;
  try {
    nextPort = chrome.runtime.connect({ name: 'douyin-live-tab' });
  } catch (err) {
    if (String(err).includes('Extension context invalidated')) {
      handleExtensionInvalidated();
      return;
    }
    schedulePortReconnect(2000);
    return;
  }
  port = nextPort;

  nextPort.onDisconnect.addListener(() => {
    if (port === nextPort) {
      port = null;
    }
    if (heartbeatTimer !== null) {
      window.clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (!chrome.runtime?.id) {
      handleExtensionInvalidated();
      return;
    }
    schedulePortReconnect(1500);
  });

  nextPort.onMessage.addListener(async (msg: { type: string; payload?: unknown }) => {
    try {
      if (msg.type === 'STATE_CHANGED') {
        currentState = msg.payload as AssistantStateBundle;
        drawer?.setState(currentState);
        douyinObserver?.updateSelectors(currentState.selectors);
        keepalive?.updateConfig(currentState.streamKeepaliveConfig);
        syncControllersFromStateChange();
      } else if (msg.type === 'LIVE_AUTO_CMD') {
        await handleLiveAutoCommand(msg.payload as LiveAutoCommand);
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
          autoSend?: boolean;
        };
        if (p?.text) {
          if (p.autoSend && activePageMode === 'live_control') {
            if (p.commentId && autoSentCommentIds.has(p.commentId)) {
              return;
            }
            if (autoAiSendInFlight) {
              return;
            }
            if (Date.now() - lastAutoAiSendAt < AUTO_AI_SEND_COOLDOWN_MS) {
              return;
            }
            if (detectLiveControlCaptcha()) {
              drawer?.showExternalToast('检测到验证码，已跳过自动回复发送', true);
              return;
            }
            autoAiSendInFlight = true;
            try {
              liveControlObserver?.pauseAutoKeepLatestTemporarily(2500);
              const targetElement =
                liveControlObserver?.getCommentElement(p.commentId, p.author, p.commentText) ||
                null;
              const sendRes = await publishLiveControlAiReply(p.text, {
                replyToComment: true,
                targetElement,
                targetAuthor: p.author,
                deferIfHumanActive: true,
              });
              if (sendRes.ok) {
                lastAutoAiSendAt = Date.now();
                rememberAutoSentCommentId(p.commentId);
                drawer?.resetInteractionTimer();
                if (p.commentId) {
                  await sendRuntimeMessage('MARK_TOPIC_FILLED', {
                    commentId: p.commentId,
                    text: p.text,
                    source: 'ai-auto-send',
                  });
                }
                drawer?.showExternalToast(`已自动回复「${p.author || '买家'}」`);
              } else if (!sendRes.deferred) {
                drawer?.showExternalToast(sendRes.message || '自动回复发送未确认', true);
              }
            } finally {
              autoAiSendInFlight = false;
            }
          } else {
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
        try {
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
        } catch {
          // ignore if disconnected
        }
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
        try {
          port?.postMessage({
            type: 'DOUYIN_SELECT_RESULT',
            payload: { requestId: req.requestId, ...selRes },
          });
        } catch {
          // ignore if disconnected
        }
      } else if (msg.type === 'DOUYIN_REFRESH_CONSOLE_DATA') {
        await liveControlObserver?.refreshSnapshotNow();
      } else if (msg.type === 'DOUYIN_SET_AUTO_KEEP_LATEST') {
        const enabled = Boolean((msg.payload as { enabled?: boolean })?.enabled);
        liveControlObserver?.setAutoKeepLatest(enabled);
        drawer?.setAutoKeepLatest(enabled);
      }
    } catch (err) {
      console.warn('[douyin-assistant] port message handler error:', err);
    }
  });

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

  try {
    nextPort.postMessage({ type: 'ROOM_META', payload: getCurrentRoomMetaPayload() });
    if (liveControlObserver) {
      const products = liveControlObserver.getLatestProducts();
      if (products.length > 0) {
        const meta = liveControlObserver.getRoomMeta();
        nextPort.postMessage({
          type: 'LIVE_PRODUCTS_SYNC',
          payload: { roomId: meta.roomId, roomTitle: meta.roomTitle, products },
        });
      }
    }
    if (douyinEcomObserver) {
      const latestEcom = douyinEcomObserver.getLatestSnapshot();
      if (latestEcom) {
        const meta = douyinObserver?.getRoomMeta() ?? getCurrentRoomMetaPayload();
        nextPort.postMessage({
          type: 'DOUYIN_ECOM_SNAPSHOT',
          payload: { roomId: meta.roomId, roomTitle: meta.roomTitle, ...latestEcom },
        });
      }
    }
    const initialLiveAutoSnap = buildLiveAutoUiSnapshot();
    if (initialLiveAutoSnap) {
      nextPort.postMessage({ type: 'LIVE_AUTO_SNAPSHOT', payload: initialLiveAutoSnap });
    }
  } catch (err) {
    if (String(err).includes('Extension context invalidated') || !chrome.runtime?.id) {
      handleExtensionInvalidated();
      return;
    }
    if (port === nextPort) {
      port = null;
    }
    if (heartbeatTimer !== null) {
      window.clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    try {
      nextPort.disconnect();
    } catch {
      // ignore
    }
    schedulePortReconnect(1500);
  }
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
      try {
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
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })();
    return true;
  }
  if (msg?.type === 'DOUYIN_REFRESH_CONSOLE_DATA') {
    (async () => {
      try {
        await liveControlObserver?.refreshSnapshotNow();
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })();
    return true;
  }
  if (msg?.type === 'DOUYIN_SCAN_YELLOW_CART') {
    (async () => {
      try {
        if (!douyinEcomObserver) {
          sendResponse({ ok: false, count: 0, error: '当前页面不是 live.douyin.com 直播间' });
          return;
        }
        const res = await douyinEcomObserver.scanYellowCartNow();
        sendResponse(res);
      } catch (err) {
        sendResponse({
          ok: false,
          count: 0,
          error: err instanceof Error ? err.message : String(err),
        });
      }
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
      try {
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
          await autoExplainController.captureRefForProduct(
            Number(cmd.linkIndex) || 0,
            'manual',
            false,
          );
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
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })();
    return true;
  }
  if (msg?.type === 'GET_LIVE_AUTO_SNAPSHOT') {
    const snapshot = buildLiveAutoUiSnapshot();
    if (!snapshot) {
      sendResponse({ ok: false, error: '当前页面不是直播中控台' });
      return undefined;
    }
    sendResponse({ ok: true, snapshot });
    return undefined;
  }
  if (msg?.type === 'LIVE_AUTO_CMD') {
    (async () => {
      try {
        const res = await handleLiveAutoCommand(msg.payload as LiveAutoCommand);
        sendResponse(res);
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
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
        syncControllersFromStateChange();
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
      if (areaName !== 'local') return;
      if (SHOW_IN_PAGE_DRAWER_STORAGE_KEY in changes) {
        drawer?.setHostVisible(Boolean(changes[SHOW_IN_PAGE_DRAWER_STORAGE_KEY]?.newValue));
      }
      if (changes.assistantState?.newValue && typeof changes.assistantState.newValue === 'object') {
        currentState = normalizeStateBundle(
          changes.assistantState.newValue as AssistantStateBundle,
        );
        drawer?.setState(currentState);
        if (activePageMode === 'live_control') {
          syncControllersFromStateChange();
        }
      }
      if (
        activePageMode === 'live_control' &&
        LIVE_AUTOMATION_RUNTIME_STORAGE_KEY in changes
      ) {
        const nextRaw = changes[LIVE_AUTOMATION_RUNTIME_STORAGE_KEY]?.newValue as
          | Record<string, Partial<LiveAutomationLocalRuntime> | undefined>
          | undefined;
        const storeId = getActiveStoreId();
        if (nextRaw && typeof nextRaw === 'object' && !liveAutoStoreLoading) {
          const prevOverrideSig = JSON.stringify(liveAutoRuntime.localCommentGroupsOverride ?? null);
          const prevBagKeysSig = JSON.stringify(
            liveAutoRuntime.sessionOverrides.selectedLuckyBagTemplateKeys,
          );
          const prevCopyLogsSig = JSON.stringify(liveAutoRuntime.luckyBagCopyLogs);
          liveAutoRuntime = normalizeLiveAutomationLocalRuntime(nextRaw[storeId] ?? null);
          const nextOverrideSig = JSON.stringify(liveAutoRuntime.localCommentGroupsOverride ?? null);
          const nextBagKeysSig = JSON.stringify(
            liveAutoRuntime.sessionOverrides.selectedLuckyBagTemplateKeys,
          );
          const nextCopyLogsSig = JSON.stringify(liveAutoRuntime.luckyBagCopyLogs);
          const cfg = getEffectiveLiveAutomationConfig();
          if (nextOverrideSig !== prevOverrideSig) {
            const resolved = resolveEffectiveCommentGroups(cfg, liveAutoRuntime);
            autoCommentController?.updateConfig(cfg.autoComment, resolved.groups, {
              isLocalOverride: resolved.isLocalOverride,
            });
          }
          if (nextBagKeysSig !== prevBagKeysSig) {
            autoLuckyBagController?.updateConfig(
              cfg.autoLuckyBag,
              liveAutoRuntime.sessionOverrides.selectedLuckyBagTemplateKeys,
            );
          }
          if (nextCopyLogsSig !== prevCopyLogsSig) {
            autoLuckyBagController?.setCopyLogs(liveAutoRuntime.luckyBagCopyLogs);
          }
          if (
            nextOverrideSig !== prevOverrideSig ||
            nextBagKeysSig !== prevBagKeysSig ||
            nextCopyLogsSig !== prevCopyLogsSig
          ) {
            emitLiveAutoSnapshot();
          }
        }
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
    liveAutoStoreId = getActiveStoreId();
    liveAutoRuntime = await readLiveAutoRuntime(liveAutoStoreId);
    lastPersistedCommentCursor = liveAutoRuntime.sessionOverrides.commentCursor ?? 0;
    lastPersistedCarouselCursor = liveAutoRuntime.sessionOverrides.carouselCursor ?? 0;
    latestLiveControlProducts = Array.isArray(init?.liveProducts) ? init.liveProducts : [];
    latestLiveControlStatus = init?.liveMetrics?.liveStatus;

    disposeHumanInputTracker = installLiveControlHumanInputTracker(document);
    explainArbitrator = new ExplainArbitrator();

    autoExplainController = new AutoExplainController({
      getStoreKey: () =>
        currentState.activeStoreId ||
        currentState.stores?.find((s) => s.id === currentState.activeStoreId)?.name ||
        'default',
      arbitrator: explainArbitrator,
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

    const initialAutoCfg = getEffectiveLiveAutomationConfig();
    const resolvedCommentGroups = resolveEffectiveCommentGroups(initialAutoCfg, liveAutoRuntime);

    autoCommentController = new AutoCommentController({
      initialConfig: initialAutoCfg.autoComment,
      initialGroups: resolvedCommentGroups.groups,
      initialIsLocalOverride: resolvedCommentGroups.isLocalOverride,
      initialRoomId: liveAutoRuntime.lastRoomId,
      initialLiveStatus: latestLiveControlStatus,
      initialCursor: liveAutoRuntime.sessionOverrides.commentCursor,
      onSnapshot: (snap) => {
        const nextCursor = Math.max(0, Math.floor(Number(snap.currentIndex) || 0));
        if (
          !liveAutoStoreLoading &&
          liveAutoStoreId === getActiveStoreId() &&
          lastPersistedCommentCursor !== nextCursor
        ) {
          lastPersistedCommentCursor = nextCursor;
          const targetStoreId = liveAutoStoreId;
          void persistLiveAutoRuntimePatch(
            (cur) => ({
              ...cur,
              sessionOverrides: {
                ...cur.sessionOverrides,
                commentCursor: nextCursor,
              },
            }),
            targetStoreId,
          );
        }
        emitLiveAutoSnapshot();
      },
      onLog: (level, message) => pushLiveAutoLog('autoComment', level, message),
      onError: (message) => drawer?.showExternalToast(message, true),
      onRunningChange: (running) => {
        void persistLiveAutoRuntimePatch((cur) => ({
          ...cur,
          running: { ...cur.running, autoComment: running },
        }));
      },
    });

    explainCarouselController = createExplainCarouselInstance(initialAutoCfg, liveAutoRuntime);

    autoLuckyBagController = new AutoLuckyBagController({
      initialConfig: initialAutoCfg.autoLuckyBag,
      initialSelectedTemplateKeys: liveAutoRuntime.sessionOverrides.selectedLuckyBagTemplateKeys,
      initialCopyLogs: liveAutoRuntime.luckyBagCopyLogs,
      initialRoomId: liveAutoRuntime.lastRoomId,
      initialLiveStatus: latestLiveControlStatus,
      onSnapshot: () => emitLiveAutoSnapshot(),
      onLog: (level, message) => pushLiveAutoLog('autoLuckyBag', level, message),
      onToast: (message, isError) => drawer?.showExternalToast(message, isError),
      onRunningChange: (running) => {
        void persistLiveAutoRuntimePatch((cur) => ({
          ...cur,
          running: { ...cur.running, autoLuckyBag: running },
        }));
      },
      onCopyLogsChange: (logs) => {
        if (liveAutoStoreLoading || liveAutoStoreId !== getActiveStoreId()) return;
        const targetStoreId = liveAutoStoreId;
        void persistLiveAutoRuntimePatch(
          (cur) => ({
            ...cur,
            luckyBagCopyLogs: logs,
          }),
          targetStoreId,
        );
      },
    });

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
        void handleLiveAutoRoomChange(meta.roomId);
        try {
          port?.postMessage({ type: 'ROOM_META', payload: meta });
        } catch {
          // ignore
        }
      },
      onProductsChange: (products, meta) => {
        latestLiveControlProducts = products;
        drawer?.setLiveProducts(products);
        autoExplainController?.setProducts(products);
        explainCarouselController?.setProducts(products, currentState.products);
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
        if (snapshot.liveStatus && snapshot.liveStatus.trim()) {
          latestLiveControlStatus = snapshot.liveStatus;
          autoCommentController?.setLiveStatus(snapshot.liveStatus);
          explainCarouselController?.setLiveStatus(snapshot.liveStatus);
          autoLuckyBagController?.setLiveStatus(snapshot.liveStatus);
        }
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
