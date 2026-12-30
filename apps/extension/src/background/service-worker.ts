import {
  ALL_BUNDLE_SECTION_KEYS,
  APP_SEMVER,
  EXPLAINING_SOURCE_LABELS,
  applyConfigBundleImport,
  applyStoreToState,
  buildChatCompletionBody,
  buildChatCompletionUrl,
  buildLlmAttemptPlan,
  buildLlmHeaders,
  buildModeratorMessages,
  buildTopicRecordFromComment,
  buildVisionVerifyMessages,
  buildWarmupMessages,
  canUserAutoSendAiReply,
  parseBuyerJourneyVersions,
  classifyFillActionType,
  collectAllStoreWarmupTexts,
  collectAllWarmupAccountNicknames,
  computeOperatorKpi,
  computePromptPrefixSignature,
  convertLiveProductToKnowledgeItem,
  detectQuestion,
  detectWarmupAccountNicknameFromMessage,
  evaluateAutoSendReplySafety,
  evaluateCommentFilter,
  exportConfigBundle,
  extractExplainingLinkFromSpeech,
  extractUserContext,
  filterRepliesByForbiddenPhrases,
  filterWarmupsByBuyerPerspective,
  formatDateKey,
  formatEmptyCompletionDiagnostic,
  fuseExplainingSignals,
  generateId,
  isActiveOperatorAction,
  isLikelyUnmaskedNickname,
  isPlaceholderRoomId,
  isWarmupAccountMessage,
  matchFaqs,
  matchPopcardToProduct,
  matchStoreForRoom,
  migrateLegacyBuiltinWarmupsInState,
  normalizeLiveAutomationConfig,
  normalizeStateBundle,
  normalizeText,
  normalizeWarmupNickname,
  parseConfigBundle,
  parseDraftReplies,
  parseSseStream,
  parseVisionVerifyResponse,
  sanitizeAiMemories,
  sanitizeWarmupAccountNicknames,
  selectRelevantProductsForComment,
  syncActiveStoreFromState,
  type AiMemoryItem,
  type AssistantStateBundle,
  type AudioExplainingProductMeta,
  type AutoAiQueueStatus,
  type AutoCommentGroup,
  type AutoExplainUiSnapshot,
  type BridgeWsMessage,
  type ChatMessagePayload,
  type CloudClientStatus,
  type CloudUserPublic,
  type CloudWsClientMessage,
  type CloudWsServerMessage,
  type CommentItem,
  type ConfigBundleImportMode,
  type ConfigBundleSectionKey,
  type ConsoleVideoMode,
  type DouyinPopcardRaw,
  type ExplainingDetectionResult,
  type ExplainingSignalSource,
  type ExtensionBuildInfo,
  type ExtensionPreconfig,
  type ExtensionUpdateInfo,
  type FillResult,
  type KpiTargetsConfig,
  type LiveAggregatedScreenData,
  type LiveAutoUiSnapshot,
  type LiveAutomationLocalRuntime,
  type LiveConsoleMetricsSnapshot,
  type LiveConsoleProductItem,
  type LiveDataPanelDefaults,
  type LlmCacheTestResult,
  type LlmConfig,
  type LlmDraftResult,
  type LlmLogEntry,
  type LlmTestResult,
  type OperatorActionEvent,
  type OperatorActionType,
  type OperatorInspectMode,
  type OperatorInspectResult,
  type PageMode,
  type ProductItem,
  type RemoteNoticePayload,
  type RoomStatus,
  type StreamKeepaliveStatus,
  type StreamPauseSample,
  type TopicRecord,
  type UserContextTurn,
  type VisionVerifyResult,
  type WorkspaceRoleMode,
} from '@douyin-assistant/shared';
import { isSupportedExtensionUrl } from '../domain.js';
import { sanitizeInspectUrl, summarizeInspectTabs } from '../inspect.js';
import {
  AutoAiDraftQueue,
  computeAutoAiPriority,
  sanitizeUnauthorizedAutoSend,
  shouldAutoSendAiReply,
  type AutoAiQueuedWorkItem,
} from '../auto-ai-queue.js';
import {
  AudioRecordingController,
  type AudioRecordingStartParams,
  type AudioRecordingStopReason,
  type OffscreenAudioChunkPayload,
  type OffscreenAudioLevelPayload,
} from './audio-recording-controller.js';
import {
  LIVE_AUTOMATION_RUNTIME_STORAGE_KEY,
  LiveDataAggregator,
  buildLiveDataScreenUrl,
  preserveLocalAutomationOnCloudConfig,
  resolveCloudLiveAutomationTargetStoreIds,
  type CompassBridgePayload,
  type QianchuanBridgePayload,
} from './live-data-aggregator.js';
import {
  extractSyncableDataPanel,
  hasDataPanelPrefChanged,
  overlayPendingDataPanelPrefs,
  type PendingDataPanelSyncEntry,
} from './data-panel-sync.js';
import type { DouyinEcomSnapshot } from '../content/douyin-ecom-observer.js';

const STORAGE_KEYS = {
  state: 'assistantState',
  topics: 'topicRecords',
  comments: 'recentComments',
  logs: 'llmLogs',
  room: 'roomStatus',
  cloudAuth: 'cloudAuthData',
  kpiEvents: 'kpiEventsData',
  preconfigApplied: 'preconfigAppliedData',
  pendingDataPanelSync: 'pendingDataPanelSyncData',
} as const;

const SESSION_LIVE_PRODUCTS_KEY = 'douyin_live_products_cache_v1';
const SESSION_LIVE_METRICS_KEY = 'douyin_live_metrics_cache_v1';
const SESSION_BRIDGE_CLOUD_USER_KEY = 'jjzl_bridge_cloud_user_v1';
const SESSION_CACHE_TTL_MS = 12 * 3600_000;
const SW_KEEPALIVE_ALARM_NAME = 'jjzl_sw_keepalive_tick';

const storageLocks = new Map<string, Promise<unknown>>();

function withStorageLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = storageLocks.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.then(
    () => {
      if (storageLocks.get(key) === tail) storageLocks.delete(key);
    },
    () => {
      if (storageLocks.get(key) === tail) storageLocks.delete(key);
    },
  );
  storageLocks.set(key, tail);
  return next;
}

function withCloudAuthLock<T>(fn: () => Promise<T>): Promise<T> {
  return withStorageLock('cloudAuth', fn);
}

function withTopicsLock<T>(fn: () => Promise<T>): Promise<T> {
  return withStorageLock('topics', fn);
}

function withStateLock<T>(fn: () => Promise<T>): Promise<T> {
  return withStorageLock('state', fn);
}

const DNR_RULE_ID = 9001;
const liveDataAggregator = new LiveDataAggregator();
let liveDataAutoRefreshTimer: ReturnType<typeof setInterval> | null = null;
let liveDataAutoRefreshTickRunning = false;
let lastLiveDataAutoRefreshAt = 0;
let activeLiveDataPollIntervalMs = 30_000;
let activeLiveDataAutoRefreshEnabled = true;
let liveDataPollConfigHydrated = false;
let liveDataPollSyncSeq = 0;
const lastTier2InitialAttemptByRoom = new Map<string, number>();
const INITIAL_TIER2_RETRY_COOLDOWN_MS = 8_000;

function ensureKeepaliveAlarm(): void {
  try {
    if (!chrome.alarms?.create) return;
    if (typeof chrome.alarms.get === 'function') {
      void Promise.resolve(chrome.alarms.get(SW_KEEPALIVE_ALARM_NAME))
        .then((existing) => {
          if (!existing) {
            chrome.alarms.create(SW_KEEPALIVE_ALARM_NAME, { periodInMinutes: 1 });
          }
        })
        .catch(() => undefined);
      return;
    }
    chrome.alarms.create(SW_KEEPALIVE_ALARM_NAME, { periodInMinutes: 1 });
  } catch {
    // Ignore alarms API errors in restricted environments
  }
}

async function hasOpenDouyinRelatedTab(): Promise<boolean> {
  try {
    const tabs = await chrome.tabs.query({
      url: [
        'https://douyin.com/*',
        'https://*.douyin.com/*',
        'https://fxg.jinritemai.com/*',
        'https://buyin.jinritemai.com/*',
        'https://compass.jinritemai.com/*',
        'https://qianchuan.jinritemai.com/*',
      ],
    });
    return tabs.length > 0;
  } catch {
    return false;
  }
}

async function hydrateLiveDataState(): Promise<void> {
  await Promise.all([
    ensureLiveConsoleCachesLoaded(),
    liveDataAggregator.hydrateTemplates(),
    liveDataAggregator.hydrateSessionSnapshots(),
  ]);
  if (liveMetricsCache?.roomId && liveMetricsCache.snapshot) {
    const existingSnap = liveDataAggregator.getSnapshot(liveMetricsCache.roomId);
    if (!existingSnap) {
      liveDataAggregator.ingestLiveControl(
        liveMetricsCache.roomId,
        liveMetricsCache.snapshot,
        liveProductsCache?.roomId === liveMetricsCache.roomId ? liveProductsCache.products : [],
        liveMetricsCache.roomTitle,
      );
    }
  }
}

function broadcastLiveAggregatedData(data: LiveAggregatedScreenData): void {
  broadcastToUi({
    type: 'LIVE_AGGREGATED_DATA_UPDATE',
    payload: data,
  });
}

function shouldBroadcastRoomSnapshot(prevActiveRoomId: string, roomId: string): boolean {
  if (!roomId) return false;
  if (!prevActiveRoomId || isPlaceholderRoomId(prevActiveRoomId)) return true;
  return roomId === prevActiveRoomId;
}

function hasConnectedLiveControlTab(): boolean {
  for (const meta of liveTabMeta.values()) {
    if (meta.pageMode === 'live_control') return true;
  }
  return false;
}

function resolveActiveDataPanelRefreshConfig(state: AssistantStateBundle): {
  autoRefreshEnabled: boolean;
  refreshIntervalSec: number;
  intervalMs: number;
} {
  const activeStore = state.stores.find((s) => s.id === state.activeStoreId);
  const dataPanel =
    activeStore?.liveAutomationConfig?.dataPanel || state.liveAutomationConfig?.dataPanel;
  const autoRefreshEnabled = dataPanel?.autoRefreshEnabled !== false;
  const rawSec = Number(dataPanel?.refreshIntervalSec);
  const refreshIntervalSec = Number.isFinite(rawSec)
    ? Math.min(120, Math.max(3, Math.round(rawSec)))
    : 30;
  return {
    autoRefreshEnabled,
    refreshIntervalSec,
    intervalMs: refreshIntervalSec * 1000,
  };
}

async function resolveActiveLiveDataRoomId(explicitRoomId?: string): Promise<string> {
  await hydrateLiveDataState();
  const explicit = String(explicitRoomId ?? '').trim();
  if (explicit && !isPlaceholderRoomId(explicit)) return explicit;
  const liveControlMeta = [...liveTabMeta.values()].find((m) => m.pageMode === 'live_control');
  const candidates = [
    liveControlMeta?.roomId,
    liveMetricsCache?.roomId,
    liveDataAggregator.getActiveRoomId(),
    (await getRoomStatus()).roomId,
  ];
  for (const candidate of candidates) {
    const clean = String(candidate ?? '').trim();
    if (clean && !isPlaceholderRoomId(clean)) return clean;
  }
  return '';
}

async function discoverQianchuanAavidFromTabs(roomId?: string): Promise<string> {
  try {
    const tabs = await chrome.tabs.query({ url: ['https://qianchuan.jinritemai.com/*'] });
    const cleanRoomId = String(roomId ?? '').trim();
    let fallbackAavid = '';
    for (const tab of tabs) {
      if (!tab.url) continue;
      try {
        const parsed = new URL(tab.url);
        const aavid = (parsed.searchParams.get('aavid') || '').trim();
        if (!aavid) continue;
        const tabRoomId = (
          parsed.searchParams.get('live_room_id') ||
          parsed.searchParams.get('room_id') ||
          ''
        ).trim();
        if (cleanRoomId && tabRoomId === cleanRoomId) {
          liveDataAggregator.setDetectedQianchuanAavid(aavid);
          return aavid;
        }
        if (!fallbackAavid) {
          fallbackAavid = aavid;
        }
      } catch {
        // Ignore malformed URL
      }
    }
    if (fallbackAavid) {
      liveDataAggregator.setDetectedQianchuanAavid(fallbackAavid);
    }
    return fallbackAavid;
  } catch {
    return '';
  }
}

async function pingCompassTabForRoom(roomId: string): Promise<boolean> {
  const cleanRoomId = String(roomId ?? '').trim();
  if (!cleanRoomId) return false;
  const triedTabIds = new Set<number>();

  const connectedTabId = liveDataAggregator.getConnectedCompassTabId(cleanRoomId);
  if (typeof connectedTabId === 'number') {
    triedTabIds.add(connectedTabId);
    try {
      await chrome.tabs.sendMessage(connectedTabId, { type: 'COMPASS_TRIGGER_REFRESH' });
      return true;
    } catch {
      // Fall through to query matching Compass tabs without reloading them
    }
  }

  try {
    const tabs = await chrome.tabs.query({
      url: ['https://compass.jinritemai.com/screen/live/*'],
    });
    for (const tab of tabs) {
      if (typeof tab.id !== 'number' || triedTabIds.has(tab.id) || !tab.url) continue;
      try {
        const parsed = new URL(tab.url);
        const tabRoomId = (
          parsed.searchParams.get('live_room_id') ||
          parsed.searchParams.get('room_id') ||
          ''
        ).trim();
        if (tabRoomId !== cleanRoomId) continue;
        await chrome.tabs.sendMessage(tab.id, { type: 'COMPASS_TRIGGER_REFRESH' });
        return true;
      } catch {
        // Continue trying other matching tabs if any
      }
    }
  } catch {
    // Ignore tabs query failure
  }
  return false;
}

async function refreshLiveDataTier2ForRoom(
  explicitRoomId?: string,
  explicitAavid?: string,
  options?: { forceDiscoverAavid?: boolean },
): Promise<LiveAggregatedScreenData | null> {
  await liveDataAggregator.hydrateTemplates();
  const [state, roomId] = await Promise.all([
    getState(),
    resolveActiveLiveDataRoomId(explicitRoomId),
  ]);
  if (!roomId) return null;
  const activeStore = state.stores.find((s) => s.id === state.activeStoreId);
  const preferredNames = [
    activeStore?.name,
    liveMetricsCache?.roomTitle,
    liveProductsCache?.roomTitle,
  ].filter((name): name is string => Boolean(name && name.trim()));
  const configuredAavid = String(
    explicitAavid ||
      activeStore?.liveAutomationConfig?.dataPanel.qianchuanAavid ||
      state.liveAutomationConfig?.dataPanel.qianchuanAavid ||
      '',
  ).trim();
  if (!configuredAavid && !liveDataAggregator.getDetectedQianchuanInfo().aavid) {
    await discoverQianchuanAavidFromTabs(roomId);
  }
  const updated = await liveDataAggregator.refreshDirectTier2(
    roomId,
    configuredAavid || undefined,
    fetch,
    8_000,
    {
      preferredNames,
      forceDiscoverAavid: options?.forceDiscoverAavid,
    },
  );
  if (updated && shouldBroadcastRoomSnapshot(liveDataAggregator.getActiveRoomId(), updated.roomId)) {
    broadcastLiveAggregatedData(updated);
  }
  return updated;
}

async function pingLiveControlTabForRefresh(): Promise<boolean> {
  let pinged = false;
  for (const [tabId, meta] of liveTabMeta.entries()) {
    if (meta.pageMode !== 'live_control') continue;
    const port = liveTabPorts.get(tabId);
    if (port) {
      try {
        port.postMessage({ type: 'DOUYIN_REFRESH_CONSOLE_DATA' });
        pinged = true;
        continue;
      } catch {
        // Fall through to chrome.tabs.sendMessage
      }
    }
    try {
      await chrome.tabs.sendMessage(tabId, { type: 'DOUYIN_REFRESH_CONSOLE_DATA' });
      pinged = true;
    } catch {
      // Ignore disconnected or unloaded live_control tabs
    }
  }
  return pinged;
}

async function runLiveDataRefresh(
  explicitRoomId?: string,
  explicitAavid?: string,
  options?: { forceDiscoverAavid?: boolean },
): Promise<LiveAggregatedScreenData | null> {
  ensureKeepaliveAlarm();
  const roomId = await resolveActiveLiveDataRoomId(explicitRoomId);
  if (!roomId) return null;
  const now = Date.now();
  lastLiveDataAutoRefreshAt = now;
  lastTier2InitialAttemptByRoom.set(roomId, now);
  void pingLiveControlTabForRefresh();
  void pingCompassTabForRoom(roomId);
  return refreshLiveDataTier2ForRoom(roomId, explicitAavid, options);
}

function maybeTriggerInitialLiveDataRefresh(roomId?: string, force = false): void {
  const cleanRoomId = String(roomId || '').trim();
  if (!cleanRoomId || isPlaceholderRoomId(cleanRoomId)) return;
  const now = Date.now();
  if (!liveDataAggregator.hasCompletedTier2Sync(cleanRoomId)) {
    const lastAttemptAt = lastTier2InitialAttemptByRoom.get(cleanRoomId) || 0;
    if (force || now - lastAttemptAt >= INITIAL_TIER2_RETRY_COOLDOWN_MS) {
      void runLiveDataRefresh(cleanRoomId);
    }
    return;
  }
  if (
    activeLiveDataAutoRefreshEnabled &&
    now - lastLiveDataAutoRefreshAt >= activeLiveDataPollIntervalMs
  ) {
    void runLiveDataRefresh(cleanRoomId);
  }
}

function scheduleLiveDataRefreshTick(): void {
  if (liveDataAutoRefreshTickRunning) return;
  liveDataAutoRefreshTickRunning = true;
  void runLiveDataRefresh().finally(() => {
    liveDataAutoRefreshTickRunning = false;
  });
}

async function syncLiveDataAutoRefreshPolling(
  stateOverride?: AssistantStateBundle,
): Promise<void> {
  const seq = ++liveDataPollSyncSeq;
  const state = stateOverride ?? (await getState());
  if (seq !== liveDataPollSyncSeq) return;

  const { autoRefreshEnabled, intervalMs } = resolveActiveDataPanelRefreshConfig(state);
  activeLiveDataAutoRefreshEnabled = autoRefreshEnabled;
  liveDataPollConfigHydrated = true;
  const shouldRun =
    autoRefreshEnabled && (hasConnectedLiveControlTab() || sidepanelPorts.size > 0);

  if (!shouldRun) {
    if (liveDataAutoRefreshTimer) {
      clearInterval(liveDataAutoRefreshTimer);
      liveDataAutoRefreshTimer = null;
    }
    activeLiveDataPollIntervalMs = intervalMs;
    return;
  }

  if (liveDataAutoRefreshTimer && activeLiveDataPollIntervalMs === intervalMs) {
    return;
  }

  if (liveDataAutoRefreshTimer) {
    clearInterval(liveDataAutoRefreshTimer);
    liveDataAutoRefreshTimer = null;
  }
  activeLiveDataPollIntervalMs = intervalMs;
  liveDataAutoRefreshTimer = setInterval(() => {
    if (
      !activeLiveDataAutoRefreshEnabled ||
      (!hasConnectedLiveControlTab() && sidepanelPorts.size === 0)
    ) {
      if (liveDataAutoRefreshTimer) {
        clearInterval(liveDataAutoRefreshTimer);
        liveDataAutoRefreshTimer = null;
      }
      return;
    }
    scheduleLiveDataRefreshTick();
  }, intervalMs);
}

async function syncTabExtensionAvailability(tabId: number, url?: string): Promise<void> {
  const allowed = isSupportedExtensionUrl(url);
  try {
    if (allowed) {
      await chrome.action.enable(tabId);
      await chrome.sidePanel.setOptions({
        tabId,
        enabled: true,
        path: 'sidepanel.html',
      });
    } else {
      await chrome.sidePanel.setOptions({ tabId, enabled: false });
      await chrome.action.disable(tabId);
    }
  } catch {
    // The tab may have been closed while the async update was running.
  }
}

async function syncAllTabsExtensionAvailability(): Promise<void> {
  try {
    const tabs = await chrome.tabs.query({});
    await Promise.all(
      tabs
        .filter((tab): tab is chrome.tabs.Tab & { id: number } => typeof tab.id === 'number')
        .map((tab) => syncTabExtensionAvailability(tab.id, tab.url)),
    );
  } catch {
    // Ignore transient tab query failures during browser startup.
  }
}

// Register side panel open behavior on action click (no default_popup in manifest)
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.error('setPanelBehavior error:', err));

void (async () => {
  const hydratePromise = hydrateLiveDataState();
  try {
    await chrome.action.disable();
    await chrome.sidePanel.setOptions({ enabled: false });
  } catch {
    // Per-tab overrides below still protect the extension UI.
  }
  await Promise.all([syncAllTabsExtensionAvailability(), hydratePromise]);
  await liveDataAggregator.ensureLiveDataDnrRules().catch(() => undefined);
  ensureKeepaliveAlarm();
})();

chrome.alarms?.onAlarm?.addListener((alarm) => {
  if (alarm?.name !== SW_KEEPALIVE_ALARM_NAME) return;
  void (async () => {
    const state = await getState();
    if (state.mode === 'standalone' && state.cloudConfig?.enabled) {
      void flushPendingDataPanelSync();
      if (state.cloudConfig.autoLogin) {
        void ensureCloudConnection(state);
      }
    }
    const { autoRefreshEnabled, intervalMs } = resolveActiveDataPanelRefreshConfig(state);
    activeLiveDataAutoRefreshEnabled = autoRefreshEnabled;
    activeLiveDataPollIntervalMs = intervalMs;
    if (autoRefreshEnabled && Date.now() - lastLiveDataAutoRefreshAt >= intervalMs) {
      const hasActiveTarget =
        sidepanelPorts.size > 0 ||
        hasConnectedLiveControlTab() ||
        (await hasOpenDouyinRelatedTab());
      if (hasActiveTarget) {
        const roomId = await resolveActiveLiveDataRoomId();
        if (roomId) {
          scheduleLiveDataRefreshTick();
        }
      }
    }
  })();
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === 'complete') {
    void syncTabExtensionAvailability(tabId, tab.url || changeInfo.url);
  }
  if (changeInfo.url) {
    const updated = liveDataAggregator.handleTabUpdated(tabId, changeInfo.url);
    if (updated && shouldBroadcastRoomSnapshot(liveDataAggregator.getActiveRoomId(), updated.roomId)) {
      broadcastLiveAggregatedData(updated);
    }
  }
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  void chrome.tabs
    .get(tabId)
    .then(async (tab) => {
      await syncTabExtensionAvailability(tabId, tab.url);
      if (liveTabPorts.has(tabId)) {
        activeLiveTabPort = liveTabPorts.get(tabId)!;
        activeLiveTabId = tabId;
        const meta = liveTabMeta.get(tabId);
        if (meta) {
          await setRoomStatus(meta);
          await ensureActiveStoreMatchesRoom(meta);
        }
        if (meta?.pageMode === 'live_control') {
          const tabSnap = liveAutoSnapshotByTab.get(tabId) ?? null;
          latestLiveAutoSnapshot = tabSnap;
          broadcastToUi({ type: 'LIVE_AUTO_SNAPSHOT', payload: tabSnap });
        }
      }
    })
    .catch(() => undefined);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  const removedSnap = liveAutoSnapshotByTab.get(tabId);
  if (removedSnap !== undefined) {
    liveAutoSnapshotByTab.delete(tabId);
    const nextLiveControl = [...liveTabMeta.entries()].find(
      ([id, meta]) => id !== tabId && meta.pageMode === 'live_control',
    );
    if (!nextLiveControl) {
      if (latestLiveAutoSnapshot === removedSnap || activeLiveTabId === tabId) {
        latestLiveAutoSnapshot = null;
        broadcastToUi({ type: 'LIVE_AUTO_SNAPSHOT', payload: null });
      }
    } else if (latestLiveAutoSnapshot === removedSnap || activeLiveTabId === tabId) {
      const fallbackSnap = liveAutoSnapshotByTab.get(nextLiveControl[0]) ?? null;
      latestLiveAutoSnapshot = fallbackSnap;
      broadcastToUi({ type: 'LIVE_AUTO_SNAPSHOT', payload: fallbackSnap });
    }
  }
  const updated = liveDataAggregator.handleTabClosed(tabId);
  if (updated && shouldBroadcastRoomSnapshot(liveDataAggregator.getActiveRoomId(), updated.roomId)) {
    broadcastLiveAggregatedData(updated);
  }
});

chrome.runtime.onInstalled.addListener(() => {
  void syncAllTabsExtensionAvailability();
  void liveDataAggregator.syncLiveDataDnrRules().catch(() => undefined);
  ensureKeepaliveAlarm();
});

chrome.runtime.onStartup.addListener(() => {
  void syncAllTabsExtensionAvailability();
  void liveDataAggregator.syncLiveDataDnrRules().catch(() => undefined);
  ensureKeepaliveAlarm();
});

let activeLiveTabPort: chrome.runtime.Port | null = null;
let activeLiveTabId: number | null = null;
const liveTabPorts = new Map<number, chrome.runtime.Port>();
const liveTabMeta = new Map<number, RoomStatus>();
let liveProductsCache: {
  roomId: string;
  roomTitle: string;
  products: LiveConsoleProductItem[];
  updatedAt: number;
} | null = null;
let liveMetricsCache: {
  roomId: string;
  roomTitle: string;
  snapshot: LiveConsoleMetricsSnapshot;
  updatedAt: number;
} | null = null;
let latestAutoExplainSnapshot: AutoExplainUiSnapshot | null = null;
let latestLiveAutoSnapshot: LiveAutoUiSnapshot | null = null;
const liveAutoSnapshotByTab = new Map<number, LiveAutoUiSnapshot>();
let liveConsoleCachesHydrated = false;

let explainingSignalStore: {
  roomId: string;
  liveControl?: ExplainingDetectionResult | null;
  yellowCartList?: ExplainingDetectionResult | null;
  yellowCartCard?: ExplainingDetectionResult | null;
  audioAsr?: ExplainingDetectionResult | null;
  anchorChat?: ExplainingDetectionResult | null;
  fused: ExplainingDetectionResult | null;
} = { roomId: '', fused: null };
let lastExplainingFusedSig = '';
let lastLiveRoomSignalId = '';
let lastLiveControlSignalId = '';
let lastProcessedAsrKey = '';

function getExplainingSignature(det: ExplainingDetectionResult | null | undefined): string {
  if (!det) return '';
  return [
    det.linkIndex ?? '',
    det.linkNo ?? '',
    det.productId ?? '',
    det.title ?? '',
    det.source,
    det.priceYuan ?? '',
  ].join('|');
}

function recomputeAndBroadcastExplaining(_state?: AssistantStateBundle): void {
  const fused = fuseExplainingSignals({
    liveControl: explainingSignalStore.liveControl,
    yellowCartList: explainingSignalStore.yellowCartList,
    yellowCartCard: explainingSignalStore.yellowCartCard,
    audioAsr: explainingSignalStore.audioAsr,
    anchorChat: explainingSignalStore.anchorChat,
  });
  explainingSignalStore.fused = fused;
  const sig = getExplainingSignature(fused);
  if (sig === lastExplainingFusedSig) return;
  lastExplainingFusedSig = sig;
  const msg = { type: 'EXPLAINING_PRODUCT_UPDATED', payload: fused };
  broadcastToUi(msg);
  broadcastToLiveTabs(msg);
  void audioRecordingController.notifyExplainingProductChanged(
    resolveCurrentExplainingProductMeta(),
  );
}

function resetExplainingSignalsForRoomChange(
  roomId: string,
  pageMode?: PageMode,
  roomTitle?: string,
): void {
  const cleanRoomId = String(roomId || '').trim();
  if (!cleanRoomId || cleanRoomId === 'unknown') return;

  if (pageMode === 'live_control') {
    if (lastLiveControlSignalId && lastLiveControlSignalId !== cleanRoomId) {
      explainingSignalStore.liveControl = null;
      const isDifferentNumericRoom =
        /^\d+$/.test(cleanRoomId) &&
        /^\d+$/.test(lastLiveRoomSignalId) &&
        cleanRoomId !== lastLiveRoomSignalId;
      if (isDifferentNumericRoom) {
        explainingSignalStore.yellowCartList = null;
        explainingSignalStore.yellowCartCard = null;
        explainingSignalStore.audioAsr = null;
        explainingSignalStore.anchorChat = null;
        lastLiveRoomSignalId = cleanRoomId;
      }
      explainingSignalStore.roomId = cleanRoomId;
      lastLiveControlSignalId = cleanRoomId;
      recomputeAndBroadcastExplaining();
      return;
    }
    lastLiveControlSignalId = cleanRoomId;
    if (!explainingSignalStore.roomId) explainingSignalStore.roomId = cleanRoomId;
    return;
  }

  if (lastLiveRoomSignalId && lastLiveRoomSignalId !== cleanRoomId) {
    const controlMatchesNewRoom =
      Boolean(lastLiveControlSignalId) && lastLiveControlSignalId === cleanRoomId;
    explainingSignalStore = {
      roomId: cleanRoomId,
      liveControl: controlMatchesNewRoom ? explainingSignalStore.liveControl : null,
      yellowCartList: null,
      yellowCartCard: null,
      audioAsr: null,
      anchorChat: null,
      fused: null,
    };
    if (!controlMatchesNewRoom && liveProductsCache && liveProductsCache.roomId !== cleanRoomId) {
      const cacheRoomId = String(liveProductsCache.roomId || '').trim();
      const matchesActiveControlShop = (() => {
        if (!cacheRoomId.startsWith('live-control:')) return false;
        const isActiveControl =
          lastLiveControlSignalId === cacheRoomId ||
          Array.from(liveTabMeta.values()).some(
            (meta) => meta.pageMode === 'live_control' && meta.roomId === cacheRoomId,
          );
        if (!isActiveControl) return false;
        const controlShop = cacheRoomId.slice('live-control:'.length).trim();
        const newTitle = String(roomTitle || '').trim();
        return Boolean(
          controlShop &&
            newTitle &&
            (newTitle.includes(controlShop) || controlShop.includes(newTitle)),
        );
      })();
      if (!matchesActiveControlShop) {
        liveProductsCache = null;
        try {
          if (chrome.storage?.session?.remove) {
            void chrome.storage.session.remove(SESSION_LIVE_PRODUCTS_KEY).catch(() => undefined);
          }
        } catch {
          // Ignore session storage errors in restricted environments
        }
        const emptyProdMsg = { type: 'LIVE_PRODUCTS_UPDATED', payload: [] };
        broadcastToUi(emptyProdMsg);
        broadcastToLiveTabs(emptyProdMsg);
      }
    }
    lastLiveRoomSignalId = cleanRoomId;
    recomputeAndBroadcastExplaining();
    return;
  }
  lastLiveRoomSignalId = cleanRoomId;
  explainingSignalStore.roomId = cleanRoomId;
}

async function saveLiveProductsCache(
  cache: typeof liveProductsCache,
): Promise<void> {
  try {
    if (!cache || !chrome.storage?.session) return;
    await chrome.storage.session.set({ [SESSION_LIVE_PRODUCTS_KEY]: cache });
  } catch {
    // Ignore session storage errors in restricted environments
  }
}

async function saveLiveMetricsCache(
  cache: typeof liveMetricsCache,
): Promise<void> {
  try {
    if (!cache || !chrome.storage?.session) return;
    await chrome.storage.session.set({ [SESSION_LIVE_METRICS_KEY]: cache });
  } catch {
    // Ignore session storage errors in restricted environments
  }
}

async function ensureLiveConsoleCachesLoaded(): Promise<void> {
  if (liveConsoleCachesHydrated) return;
  liveConsoleCachesHydrated = true;
  try {
    if (!chrome.storage?.session) return;
    const raw = await chrome.storage.session.get([
      SESSION_LIVE_PRODUCTS_KEY,
      SESSION_LIVE_METRICS_KEY,
    ]);
    const now = Date.now();
    const cachedProducts = raw[SESSION_LIVE_PRODUCTS_KEY] as typeof liveProductsCache | undefined;
    if (
      !liveProductsCache &&
      cachedProducts?.products?.length &&
      now - (cachedProducts.updatedAt || 0) < SESSION_CACHE_TTL_MS
    ) {
      liveProductsCache = cachedProducts;
    }
    const cachedMetrics = raw[SESSION_LIVE_METRICS_KEY] as typeof liveMetricsCache | undefined;
    if (
      !liveMetricsCache &&
      cachedMetrics?.snapshot &&
      now - (cachedMetrics.updatedAt || 0) < SESSION_CACHE_TTL_MS
    ) {
      liveMetricsCache = cachedMetrics;
    }
  } catch {
    // Ignore session storage read errors
  }
}
let lastCloudProductsSyncKey = '';
let lastCloudProductsSyncAt = 0;
let lastCloudProductsFetchStoreId = '';
let lastCloudProductsFetchAt = 0;
let latestKeepaliveStatus: StreamKeepaliveStatus | null = null;
let lastAutoAiDiagnostic: AutoAiQueueStatus['lastDiagnostic'] = null;
let lastCommentAt = Date.now();
const swSessionId = generateId('ext_sess');
const sidepanelPorts = new Set<chrome.runtime.Port>();
let sidepanelAudioDisconnectTimer: ReturnType<typeof setTimeout> | null = null;
let lastOffscreenAudioLevelAt = 0;
const pendingSelectRequests = new Map<
  string,
  (res: {
    ok: boolean;
    mentionPrefix?: string;
    replyBannerText?: string;
    error?: string;
  }) => void
>();

interface ExtCloudAuth {
  token: string;
  user?: CloudUserPublic;
  pendingEvents: OperatorActionEvent[];
  pendingTopics: TopicRecord[];
}

let cloudWs: WebSocket | null = null;
let cloudWsConnected = false;
let lastCloudWsRxAt = 0;
let cloudConnectInFlight: Promise<void> | null = null;
let cloudSyncInFlight: Promise<{ ok: boolean; error?: string; state?: AssistantStateBundle }> | null = null;
let cloudHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
let cloudReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let cloudTopicFlushTimer: ReturnType<typeof setTimeout> | null = null;
let cloudLastError = '';
let cachedCloudStatus: CloudClientStatus | null = null;
let bridgeCloudUserHydrated = false;
let sessionBridgeCloudUser: CloudUserPublic | undefined;
let extSessionOps = 0;
let extSessionWarmups = 0;
let extSessionReplies = 0;
let extLastActionAt: number | undefined;
let extLastActionText: string | undefined;
let cloudBootChecked = false;
let preconfigChecked = false;
let localPreconfigPromise: Promise<ExtensionPreconfig | null> | null = null;
let localBuildInfoPromise: Promise<ExtensionBuildInfo | null> | null = null;
let extensionUpdateInfo: ExtensionUpdateInfo | null = null;
let extensionUpdateCheckedAt = 0;
let extensionUpdatePromise: Promise<ExtensionUpdateInfo | null> | null = null;

let wsClient: WebSocket | null = null;
let wsConnected = false;
let wsReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let wsHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
let wsLastPongAt = 0;
let wsBackoffMs = 2000;
const pendingBridgeFills = new Map<
  string,
  { commentId?: string; text: string; source?: string; resolve?: (res: FillResult) => void }
>();

const WARMUP_SUBMITTED_TTL_MS = 15 * 60_000;
const recentSubmittedWarmups: Array<{ text: string; norm: string; at: number }> = [];
let legacyWarmupMigrated = false;

function recordSubmittedWarmupText(text?: string): void {
  const clean = (text || '').replace(/\u200B/g, '').trim();
  if (clean.length < 2) return;
  const norm = normalizeText(clean);
  if (!norm) return;
  const now = Date.now();
  const kept = recentSubmittedWarmups.filter(
    (item) => now - item.at <= WARMUP_SUBMITTED_TTL_MS && item.norm !== norm,
  );
  recentSubmittedWarmups.length = 0;
  recentSubmittedWarmups.push({ text: clean, norm, at: now }, ...kept.slice(0, 39));
}

function getActiveRecentSubmittedWarmupTexts(): string[] {
  const now = Date.now();
  return recentSubmittedWarmups
    .filter((item) => now - item.at <= WARMUP_SUBMITTED_TTL_MS)
    .map((item) => item.text);
}

async function syncWarmupNicknameToCloud(nickname: string, sampleText?: string): Promise<void> {
  const st = await getState();
  if (st.mode !== 'standalone' || !st.cloudConfig?.enabled) return;
  const auth = await getCloudAuth();
  if (!auth.token) return;
  const base = (st.cloudConfig.serverUrl || '').trim().replace(/\/+$/, '');
  if (!base) return;
  try {
    await fetch(`${base}/api/client/warmup-account`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${auth.token}`,
      },
      body: JSON.stringify({ nickname, sampleText }),
    });
  } catch {
    // Retry on subsequent detections if offline
  }
}

async function registerDiscoveredWarmupNickname(
  state: AssistantStateBundle,
  nickname: string,
  sampleText?: string,
): Promise<AssistantStateBundle> {
  const existing = collectAllWarmupAccountNicknames(state);
  if (existing.some((n) => normalizeText(n) === normalizeText(nickname))) {
    return state;
  }
  const { state: saved, changed } = await updateState((cur) => {
    const curExisting = collectAllWarmupAccountNicknames(cur);
    if (curExisting.some((n) => normalizeText(n) === normalizeText(nickname))) {
      return null;
    }
    const mergedGlobal = sanitizeWarmupAccountNicknames([
      ...(cur.filterConfig.warmupAccountNicknames || []),
      nickname,
    ]);
    return {
      ...cur,
      filterConfig: {
        ...cur.filterConfig,
        warmupAccountNicknames: mergedGlobal,
      },
      stores: cur.stores.map((store) => ({
        ...store,
        filterConfig: {
          ...store.filterConfig,
          warmupAccountNicknames: sanitizeWarmupAccountNicknames([
            ...(store.filterConfig.warmupAccountNicknames || []),
            nickname,
          ]),
        },
      })),
    };
  });
  if (!changed) return saved;

  const nickNorm = normalizeText(nickname);
  try {
    const recentList = await getRecentComments();
    let commentsDirty = false;
    for (const item of recentList) {
      if (
        !item.isSystem &&
        !item.isAnchor &&
        !item.isWarmupAccount &&
        normalizeText(item.author) === nickNorm
      ) {
        item.isWarmupAccount = true;
        item.isQuestion = false;
        commentsDirty = true;
      }
    }
    if (commentsDirty) {
      await chrome.storage.local.set({ [STORAGE_KEYS.comments]: recentList });
    }

    const updatedTopics: TopicRecord[] = [];
    await withTopicsLock(async () => {
      const topicList = await getTopics();
      let topicsDirty = false;
      for (const rec of topicList.slice(0, 200)) {
        if (
          !rec.isSystem &&
          !rec.isAnchor &&
          !rec.isWarmupAccount &&
          normalizeText(rec.author) === nickNorm
        ) {
          rec.isWarmupAccount = true;
          rec.isQuestion = false;
          rec.messageKind = 'warmup_account';
          topicsDirty = true;
          updatedTopics.push(rec);
        }
      }
      if (topicsDirty) {
        await chrome.storage.local.set({ [STORAGE_KEYS.topics]: topicList });
      }
    });
    for (const rec of updatedTopics.slice(0, 20)) {
      broadcastToUi({ type: 'TOPIC_UPDATED', payload: rec });
      broadcastToLiveTabs({ type: 'TOPIC_UPDATED', payload: rec });
      await queueCloudTopic(rec);
    }
  } catch {
    // Ignore local backfill failures
  }

  void syncWarmupNicknameToCloud(nickname, sampleText);
  return saved;
}

async function getState(): Promise<AssistantStateBundle> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.state);
  const raw = stored[STORAGE_KEYS.state] as Partial<AssistantStateBundle> | undefined;
  let normalized = normalizeStateBundle(raw);
  let changed = !raw;
  if (!legacyWarmupMigrated) {
    legacyWarmupMigrated = true;
    const migrated = migrateLegacyBuiltinWarmupsInState(normalized);
    if (migrated.replacedCount > 0) {
      normalized = normalizeStateBundle(migrated.state);
      changed = true;
    }
  }
  latestAutoDraftSpacingMs = normalized.llmConfig.autoDraftCooldownMs || 1500;
  if (changed) {
    await chrome.storage.local.set({ [STORAGE_KEYS.state]: normalized });
  }
  return normalized;
}

async function ensureBridgeCloudUserLoaded(): Promise<void> {
  if (bridgeCloudUserHydrated) return;
  bridgeCloudUserHydrated = true;
  try {
    if (!chrome.storage?.session?.get) return;
    const raw = await chrome.storage.session.get(SESSION_BRIDGE_CLOUD_USER_KEY);
    const saved = raw?.[SESSION_BRIDGE_CLOUD_USER_KEY] as CloudUserPublic | undefined;
    if (saved && typeof saved === 'object' && typeof saved.id === 'string') {
      sessionBridgeCloudUser = saved;
    }
  } catch {
    // Ignore session storage errors
  }
}

async function persistBridgeCloudUser(user: CloudUserPublic | undefined): Promise<void> {
  sessionBridgeCloudUser = user;
  bridgeCloudUserHydrated = true;
  try {
    if (!chrome.storage?.session) return;
    if (user) {
      await chrome.storage.session.set({ [SESSION_BRIDGE_CLOUD_USER_KEY]: user });
    } else if (chrome.storage.session.remove) {
      await chrome.storage.session.remove(SESSION_BRIDGE_CLOUD_USER_KEY);
    }
  } catch {
    // Ignore session storage errors
  }
}

function resolveEffectiveCloudUser(
  st: AssistantStateBundle,
  auth: ExtCloudAuth,
): CloudUserPublic | undefined {
  if (st.mode === 'bridge') {
    return cachedCloudStatus !== null ? cachedCloudStatus.user : sessionBridgeCloudUser;
  }
  return auth.user;
}

async function applySavedStateSideEffects(
  normalized: AssistantStateBundle,
  options?: { skipAutoConnect?: boolean },
): Promise<void> {
  latestAutoDraftSpacingMs = normalized.llmConfig.autoDraftCooldownMs || 1500;
  if (normalized.llmConfig.autoDraftMode === 'off') {
    autoAiQueue.clear();
  }
  await syncDnrRules(normalized);
  void syncLiveDataAutoRefreshPolling(normalized);
  broadcastToUi({ type: 'STATE_CHANGED', payload: normalized });
  broadcastToLiveTabs({ type: 'STATE_CHANGED', payload: normalized });
  if (normalized.mode === 'bridge') {
    closeCloudSocket();
    ensureBridgeSocket(normalized);
  } else {
    closeBridgeSocket();
    if (!normalized.cloudConfig?.enabled) {
      closeCloudSocket();
    } else if (normalized.cloudConfig.autoLogin && !options?.skipAutoConnect) {
      void ensureCloudConnection(normalized);
    }
  }
}

async function writeNormalizedStateUnlocked(
  next: AssistantStateBundle,
): Promise<AssistantStateBundle> {
  await ensureBridgeCloudUserLoaded();
  const auth = await getCloudAuth();
  const skipBridgeSanitize =
    next.mode === 'bridge' && cachedCloudStatus === null && sessionBridgeCloudUser === undefined;
  const effectiveUser = resolveEffectiveCloudUser(next, auth);
  const sanitized = skipBridgeSanitize
    ? next
    : sanitizeUnauthorizedAutoSend(next, effectiveUser).state;
  const normalized = normalizeStateBundle(sanitized);
  await chrome.storage.local.set({ [STORAGE_KEYS.state]: normalized });
  return normalized;
}

async function saveState(
  next: AssistantStateBundle,
  options?: { skipAutoConnect?: boolean },
): Promise<AssistantStateBundle> {
  const normalized = await withStateLock(() => writeNormalizedStateUnlocked(next));
  await applySavedStateSideEffects(normalized, options);
  return normalized;
}

async function updateState(
  mutator: (cur: AssistantStateBundle) => Promise<AssistantStateBundle | null> | AssistantStateBundle | null,
  options?: { skipAutoConnect?: boolean },
): Promise<{ state: AssistantStateBundle; changed: boolean }> {
  let changed = false;
  const normalized = await withStateLock(async () => {
    const cur = await getState();
    const next = await mutator(cur);
    if (!next) return cur;
    changed = true;
    return writeNormalizedStateUnlocked(next);
  });
  if (changed) {
    await applySavedStateSideEffects(normalized, options);
  }
  return { state: normalized, changed };
}

async function getCloudAuth(): Promise<ExtCloudAuth> {
  const res = await chrome.storage.local.get(STORAGE_KEYS.cloudAuth);
  const raw = res[STORAGE_KEYS.cloudAuth] as ExtCloudAuth | undefined;
  return {
    token: raw?.token || '',
    user: raw?.user,
    pendingEvents: Array.isArray(raw?.pendingEvents) ? raw!.pendingEvents : [],
    pendingTopics: Array.isArray(raw?.pendingTopics) ? raw!.pendingTopics : [],
  };
}

async function saveCloudAuth(auth: ExtCloudAuth): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.cloudAuth]: auth });
}

async function getKpiEvents(): Promise<OperatorActionEvent[]> {
  const res = await chrome.storage.local.get(STORAGE_KEYS.kpiEvents);
  return Array.isArray(res[STORAGE_KEYS.kpiEvents])
    ? (res[STORAGE_KEYS.kpiEvents] as OperatorActionEvent[])
    : [];
}

async function appendLocalKpiEvent(ev: OperatorActionEvent): Promise<boolean> {
  const list = await getKpiEvents();
  if (list.some((x) => x.id === ev.id)) return false;
  list.unshift(ev);
  if (list.length > 2000) list.length = 2000;
  await chrome.storage.local.set({ [STORAGE_KEYS.kpiEvents]: list });
  return true;
}

async function computeExtCloudStatus(stateOverride?: AssistantStateBundle): Promise<CloudClientStatus> {
  const st = stateOverride || (await getState());
  if (st.mode === 'bridge' && cachedCloudStatus) {
    return cachedCloudStatus;
  }
  const auth = await getCloudAuth();
  const cloud = st.cloudConfig;
  return {
    enabled: Boolean(cloud?.enabled),
    connected: st.mode === 'bridge' ? Boolean(cachedCloudStatus?.connected) : cloudWsConnected,
    loggedIn: st.mode === 'bridge' ? Boolean(cachedCloudStatus?.loggedIn) : Boolean(auth.token && auth.user),
    serverUrl: cloud?.serverUrl || 'http://127.0.0.1:3900',
    user: st.mode === 'bridge' ? cachedCloudStatus?.user : auth.user,
    appliedConfigVersion: cloud?.appliedConfigVersion || 0,
    pendingEventsCount: auth.pendingEvents.length,
    lastSyncAt: cloud?.lastSyncAt,
    lastError: cloudLastError || undefined,
  };
}

function broadcastCloudStatus(status: CloudClientStatus): void {
  cachedCloudStatus = status;
  void persistBridgeCloudUser(status.user);
  broadcastToUi({ type: 'CLOUD_STATUS', payload: status });
  if (activeLiveTabPort) {
    try {
      activeLiveTabPort.postMessage({ type: 'CLOUD_STATUS', payload: status });
    } catch {
      // ignore
    }
  }
}

function broadcastCloudNotice(notice: RemoteNoticePayload): void {
  broadcastToUi({ type: 'CLOUD_NOTICE', payload: notice });
  if (activeLiveTabPort) {
    try {
      activeLiveTabPort.postMessage({ type: 'CLOUD_NOTICE', payload: notice });
    } catch {
      // ignore
    }
  }
}

function closeCloudSocket(): void {
  if (cloudReconnectTimer) {
    clearTimeout(cloudReconnectTimer);
    cloudReconnectTimer = null;
  }
  if (cloudHeartbeatTimer) {
    clearInterval(cloudHeartbeatTimer);
    cloudHeartbeatTimer = null;
  }
  if (cloudWs) {
    try {
      cloudWs.close();
    } catch {
      // ignore
    }
    cloudWs = null;
  }
  cloudWsConnected = false;
}

function sendCloudWs(msg: CloudWsClientMessage): boolean {
  if (!cloudWs || cloudWs.readyState !== WebSocket.OPEN) return false;
  try {
    cloudWs.send(JSON.stringify(msg));
    return true;
  } catch {
    return false;
  }
}

function buildStoreCommentGroupsMap(
  state: Pick<AssistantStateBundle, 'activeStoreId' | 'stores' | 'liveAutomationConfig'>,
): Map<string, AutoCommentGroup[]> {
  const map = new Map<string, AutoCommentGroup[]>();
  for (const store of state.stores || []) {
    if (!store?.id) continue;
    const rawCfg =
      store.id === state.activeStoreId
        ? (state.liveAutomationConfig ?? store.liveAutomationConfig)
        : store.liveAutomationConfig;
    map.set(store.id, normalizeLiveAutomationConfig(rawCfg).commentGroups);
  }
  if (!state.activeStoreId) {
    map.set('default', normalizeLiveAutomationConfig(state.liveAutomationConfig).commentGroups);
  } else if (!map.has(state.activeStoreId)) {
    map.set(
      state.activeStoreId,
      normalizeLiveAutomationConfig(state.liveAutomationConfig).commentGroups,
    );
  }
  return map;
}

async function reconcileAndPersistLiveAutomationRuntime(params: {
  prevState: Pick<AssistantStateBundle, 'activeStoreId' | 'stores' | 'liveAutomationConfig'>;
  nextState: Pick<AssistantStateBundle, 'activeStoreId' | 'stores' | 'liveAutomationConfig'>;
  bundle: Parameters<typeof applyConfigBundleImport>[1];
  appliedSections: readonly ConfigBundleSectionKey[];
  incomingCloudVersion: number;
  mode: ConfigBundleImportMode;
}): Promise<{ cleared: boolean; merged: boolean }> {
  try {
    const scope = resolveCloudLiveAutomationTargetStoreIds({
      prevState: params.prevState,
      nextState: params.nextState,
      bundle: params.bundle,
      appliedSections: params.appliedSections,
    });
    const rawRuntime = await chrome.storage.local.get(LIVE_AUTOMATION_RUNTIME_STORAGE_KEY);
    const existingRuntimeMap = rawRuntime?.[LIVE_AUTOMATION_RUNTIME_STORAGE_KEY] as
      | Record<string, Partial<LiveAutomationLocalRuntime> | undefined>
      | undefined;
    if (existingRuntimeMap && typeof existingRuntimeMap === 'object') {
      const prevCloudGroupsMap = buildStoreCommentGroupsMap(params.prevState);
      const nextCloudGroupsMap = buildStoreCommentGroupsMap(params.nextState);
      const reconciled = preserveLocalAutomationOnCloudConfig(
        existingRuntimeMap,
        params.incomingCloudVersion,
        params.mode,
        scope.includesLiveAutomation,
        scope.targetStoreIds,
        nextCloudGroupsMap,
        prevCloudGroupsMap,
      );
      if (reconciled.clearedStoreIds.length > 0 || reconciled.mergedStoreIds.length > 0) {
        await chrome.storage.local.set({
          [LIVE_AUTOMATION_RUNTIME_STORAGE_KEY]: reconciled.nextRuntimeMap,
        });
        return {
          cleared: reconciled.clearedStoreIds.length > 0,
          merged: reconciled.mergedStoreIds.length > 0,
        };
      }
    }
  } catch {
    // Ignore local runtime reconciliation storage errors
  }
  return { cleared: false, merged: false };
}

async function applyRemoteCloudConfig(payload: {
  configVersion: number;
  mode?: ConfigBundleImportMode;
  bundle: Parameters<typeof applyConfigBundleImport>[1];
  forceRoleMode?: WorkspaceRoleMode;
  assignedStoreId?: string;
  kpiTargets?: KpiTargetsConfig;
  notice?: string;
  pushedBy?: string;
}): Promise<AssistantStateBundle> {
  let reconcileResult = { cleared: false, merged: false };
  const { state: initialSaved } = await updateState(async (curState) => {
    let cur = curState;
    const includesStores = (payload.bundle.sections || []).includes('stores');
    if (
      !includesStores &&
      payload.assignedStoreId &&
      cur.stores.some((s) => s.id === payload.assignedStoreId) &&
      cur.activeStoreId !== payload.assignedStoreId
    ) {
      cur = applyStoreToState(cur, payload.assignedStoreId);
    }
    const res = applyConfigBundleImport(cur, payload.bundle, {
      mode: payload.mode || 'overwrite',
      preserveLocalApiKeys: true,
    });
    let next = res.nextState;
    if (
      includesStores &&
      payload.assignedStoreId &&
      next.stores.some((s) => s.id === payload.assignedStoreId) &&
      next.activeStoreId !== payload.assignedStoreId
    ) {
      next = applyStoreToState(next, payload.assignedStoreId);
    }
    if (payload.forceRoleMode) {
      next = { ...next, roleMode: payload.forceRoleMode };
    }
    if (payload.kpiTargets) {
      next = { ...next, kpiTargets: payload.kpiTargets };
    }
    next = {
      ...next,
      cloudConfig: {
        ...cur.cloudConfig!,
        ...(next.cloudConfig || {}),
        appliedConfigVersion: payload.configVersion,
        lastSyncAt: Date.now(),
      },
    };
    const pendingDataPanelMap = await getPendingDataPanelSyncMap();
    if (Object.keys(pendingDataPanelMap).length > 0) {
      const activeUserId = (await getCloudAuth()).user?.id;
      next = overlayPendingDataPanelPrefs(next, pendingDataPanelMap, activeUserId);
    }
    reconcileResult = await reconcileAndPersistLiveAutomationRuntime({
      prevState: cur,
      nextState: next,
      bundle: payload.bundle,
      appliedSections: res.summary.appliedSections,
      incomingCloudVersion: payload.configVersion,
      mode: payload.mode || 'overwrite',
    });
    return next;
  });
  let saved = initialSaved;
  if (!payload.assignedStoreId) {
    saved = await ensureActiveStoreMatchesRoom(await getRoomStatus(), saved);
  }
  void syncLiveProductsFromCloudIfNeeded(saved);
  void backfillAutoAiForRecentComments(saved, 6);
  sendCloudWs({
    type: 'CONFIG_ACK',
    payload: { configVersion: payload.configVersion, appliedAt: Date.now() },
  });
  if (payload.notice) {
    const activeStore = saved.stores.find((s) => s.id === saved.activeStoreId);
    const activeStoreName = activeStore?.name || '默认店铺';
    const commentGroupCount = normalizeLiveAutomationConfig(
      saved.liveAutomationConfig ?? activeStore?.liveAutomationConfig,
    ).commentGroups.length;
    broadcastCloudNotice({
      id: generateId('notice'),
      message: `${payload.notice}（当前「${activeStoreName}」：暖场 ${saved.warmups.length} 条 · FAQ ${saved.faqs.length} 条 · 发评 ${commentGroupCount} 组）`,
      level: 'info',
      from: payload.pushedBy || '管理员',
      timestamp: Date.now(),
      displayMode: 'toast',
      autoCloseSeconds: 8,
    });
  }
  if (reconcileResult.cleared || reconcileResult.merged) {
    broadcastCloudNotice({
      id: generateId('notice'),
      message: reconcileResult.cleared
        ? '已同步云端最新发评话术组'
        : '已合并同步云端最新发评话术组',
      level: 'info',
      from: payload.pushedBy || '云端配置',
      timestamp: Date.now(),
      displayMode: 'toast',
      autoCloseSeconds: 6,
    });
  }
  broadcastCloudStatus(await computeExtCloudStatus(saved));
  return saved;
}

let pendingDataPanelSyncTimer: ReturnType<typeof setTimeout> | null = null;
let pendingDataPanelFlushInFlight: Promise<void> | null = null;

async function getPendingDataPanelSyncMap(): Promise<Record<string, PendingDataPanelSyncEntry>> {
  const res = await chrome.storage.local.get(STORAGE_KEYS.pendingDataPanelSync);
  const raw = res[STORAGE_KEYS.pendingDataPanelSync];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return { ...(raw as Record<string, PendingDataPanelSyncEntry>) };
}

async function clearPendingDataPanelSync(): Promise<void> {
  if (pendingDataPanelSyncTimer) {
    clearTimeout(pendingDataPanelSyncTimer);
    pendingDataPanelSyncTimer = null;
  }
  await withStorageLock('pendingDataPanelSync', async () => {
    await chrome.storage.local.remove(STORAGE_KEYS.pendingDataPanelSync);
  });
}

async function queuePendingDataPanelSync(
  storeId: string,
  storeName: string | undefined,
  dataPanel: Partial<LiveDataPanelDefaults>,
): Promise<void> {
  const key = (storeId || '').trim() || '__default__';
  const authUserId = (await getCloudAuth()).user?.id;
  await withStorageLock('pendingDataPanelSync', async () => {
    const current = await getPendingDataPanelSyncMap();
    const prevUpdatedAt =
      typeof current[key]?.updatedAt === 'number' && Number.isFinite(current[key].updatedAt)
        ? current[key].updatedAt
        : 0;
    current[key] = {
      storeId: key,
      ...(storeName ? { storeName } : {}),
      ...(authUserId ? { userId: authUserId } : {}),
      dataPanel: extractSyncableDataPanel(dataPanel),
      updatedAt: Math.max(Date.now(), prevUpdatedAt + 1),
    };
    await chrome.storage.local.set({ [STORAGE_KEYS.pendingDataPanelSync]: current });
  });
  if (pendingDataPanelSyncTimer) {
    clearTimeout(pendingDataPanelSyncTimer);
  }
  pendingDataPanelSyncTimer = setTimeout(() => {
    pendingDataPanelSyncTimer = null;
    void flushPendingDataPanelSync();
  }, 350);
}

async function flushPendingDataPanelSync(): Promise<void> {
  if (pendingDataPanelSyncTimer) {
    clearTimeout(pendingDataPanelSyncTimer);
    pendingDataPanelSyncTimer = null;
  }
  if (pendingDataPanelFlushInFlight) {
    await pendingDataPanelFlushInFlight;
  }
  let tracked!: Promise<void>;
  const run = (async () => {
    const st = await getState();
    if (st.mode !== 'standalone' || !st.cloudConfig?.enabled) return;
    const auth = await getCloudAuth();
    const tokenBefore = auth.token;
    const activeUserId = (auth.user?.id || '').trim();
    const base = (st.cloudConfig.serverUrl || '').trim().replace(/\/+$/, '');
    if (!tokenBefore || !base) return;
    const pendingMap = await getPendingDataPanelSyncMap();
    const entries = Object.entries(pendingMap);
    if (entries.length === 0) return;

    for (const [key, entry] of entries) {
      const entryUserId = (entry.userId || '').trim();
      if (activeUserId && entryUserId && entryUserId !== activeUserId) {
        await withStorageLock('pendingDataPanelSync', async () => {
          const latest = await getPendingDataPanelSyncMap();
          if (latest[key]?.updatedAt === entry.updatedAt) {
            delete latest[key];
            await chrome.storage.local.set({ [STORAGE_KEYS.pendingDataPanelSync]: latest });
          }
        });
        continue;
      }
      try {
        const resp = await fetch(`${base}/api/client/data-panel-config`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${tokenBefore}`,
          },
          body: JSON.stringify({
            storeId: entry.storeId,
            storeName: entry.storeName,
            dataPanel: entry.dataPanel,
          }),
        });
        if (resp.ok) {
          await withStorageLock('pendingDataPanelSync', async () => {
            const latest = await getPendingDataPanelSyncMap();
            if (latest[key]?.updatedAt === entry.updatedAt) {
              delete latest[key];
              await chrome.storage.local.set({ [STORAGE_KEYS.pendingDataPanelSync]: latest });
            }
          });
        } else if (resp.status === 401 || resp.status === 403) {
          break;
        }
      } catch {
        // Leave pending entry intact for future retry
      }
    }
  })();
  tracked = run.finally(() => {
    if (pendingDataPanelFlushInFlight === tracked) {
      pendingDataPanelFlushInFlight = null;
    }
  });
  pendingDataPanelFlushInFlight = tracked;
  await tracked;
}

async function flushCloudPendingEvents(): Promise<void> {
  const st = await getState();
  if (st.mode !== 'standalone' || !st.cloudConfig?.enabled) return;
  const auth = await getCloudAuth();
  const tokenBefore = auth.token;
  if (!tokenBefore || auth.pendingEvents.length === 0) return;
  const base = (st.cloudConfig.serverUrl || '').trim().replace(/\/+$/, '');
  if (!base) return;
  const batch = auth.pendingEvents.slice(0, 100);
  const sentIds = new Set(batch.map((b) => b.id));
  try {
    const resp = await fetch(`${base}/api/client/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenBefore}`,
      },
      body: JSON.stringify({ events: batch }),
    });
    if (resp.ok) {
      const updated = await withCloudAuthLock(async () => {
        const latestAuth = await getCloudAuth();
        if (!latestAuth.token || latestAuth.token !== tokenBefore) return false;
        latestAuth.pendingEvents = latestAuth.pendingEvents.filter((e) => !sentIds.has(e.id));
        await saveCloudAuth(latestAuth);
        return true;
      });
      if (updated) {
        broadcastCloudStatus(await computeExtCloudStatus(st));
      }
    }
  } catch {
    // retry later
  }
}

async function flushCloudPendingTopics(): Promise<void> {
  if (cloudTopicFlushTimer) {
    clearTimeout(cloudTopicFlushTimer);
    cloudTopicFlushTimer = null;
  }
  const st = await getState();
  if (st.mode !== 'standalone' || !st.cloudConfig?.enabled) return;
  const auth = await getCloudAuth();
  const tokenBefore = auth.token;
  if (!tokenBefore || auth.pendingTopics.length === 0) return;
  const base = (st.cloudConfig.serverUrl || '').trim().replace(/\/+$/, '');
  if (!base) return;
  const batch = auth.pendingTopics.slice(0, 60);
  const sentIds = new Set(batch.map((item) => item.id));
  try {
    const resp = await fetch(`${base}/api/client/topics`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenBefore}`,
      },
      body: JSON.stringify({ records: batch, clientType: 'extension' }),
    });
    if (resp.ok) {
      const remaining = await withCloudAuthLock(async () => {
        const latestAuth = await getCloudAuth();
        if (!latestAuth.token || latestAuth.token !== tokenBefore) return 0;
        latestAuth.pendingTopics = latestAuth.pendingTopics.filter((item) => !sentIds.has(item.id));
        await saveCloudAuth(latestAuth);
        return latestAuth.pendingTopics.length;
      });
      if (remaining > 0) scheduleCloudTopicFlush(1200);
    }
  } catch {
    // retry on next heartbeat
  }
}

function scheduleCloudTopicFlush(delayMs = 2000): void {
  if (cloudTopicFlushTimer) return;
  cloudTopicFlushTimer = setTimeout(() => {
    cloudTopicFlushTimer = null;
    void flushCloudPendingTopics();
  }, delayMs);
}

async function queueCloudTopic(record: TopicRecord): Promise<void> {
  const st = await getState();
  if (st.mode !== 'standalone' || !st.cloudConfig?.enabled) return;
  const queued = await withCloudAuthLock(async () => {
    const auth = await getCloudAuth();
    if (!auth.token) return false;
    auth.pendingTopics = [
      record,
      ...auth.pendingTopics.filter((item) => item.id !== record.id),
    ].slice(0, 500);
    await saveCloudAuth(auth);
    return true;
  });
  if (queued) {
    scheduleCloudTopicFlush(1800);
  }
}

async function uploadLiveProductsToCloud(payload: {
  roomId: string;
  roomTitle: string;
  products: LiveConsoleProductItem[];
}): Promise<void> {
  if (!payload.products.length) return;
  const st = await getState();
  if (st.mode !== 'standalone' || !st.cloudConfig?.enabled) return;
  const auth = await getCloudAuth();
  if (!auth.token) return;
  const base = (st.cloudConfig.serverUrl || '').trim().replace(/\/+$/, '');
  if (!base) return;

  const sig = `${payload.roomId}::${payload.products
    .map((p) => `${p.linkIndex}:${p.productId}:${p.payOrderNum}:${p.payOrderGmvYuan}:${p.minPriceYuan}`)
    .join(',')}`;
  const now = Date.now();
  if (sig === lastCloudProductsSyncKey && now - lastCloudProductsSyncAt < 30_000) {
    return;
  }

  try {
    const resp = await fetch(`${base}/api/client/live-products`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${auth.token}`,
      },
      body: JSON.stringify({
        date: formatDateKey(),
        roomId: payload.roomId,
        roomTitle: payload.roomTitle,
        products: payload.products.slice(0, 200),
        clientType: 'extension',
      }),
    });
    if (resp.ok) {
      lastCloudProductsSyncKey = sig;
      lastCloudProductsSyncAt = now;
    }
  } catch {
    // Retry on next product sync
  }
}

async function uploadLiveMetricsToCloud(payload: {
  roomId: string;
  roomTitle: string;
  snapshot: LiveConsoleMetricsSnapshot;
}): Promise<void> {
  const st = await getState();
  if (st.mode !== 'standalone' || !st.cloudConfig?.enabled) return;
  const auth = await getCloudAuth();
  if (!auth.token) return;
  const base = (st.cloudConfig.serverUrl || '').trim().replace(/\/+$/, '');
  if (!base) return;

  try {
    await fetch(`${base}/api/client/live-metrics`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${auth.token}`,
      },
      body: JSON.stringify({
        date: formatDateKey(payload.snapshot.timestamp),
        roomId: payload.roomId,
        roomTitle: payload.roomTitle,
        snapshot: payload.snapshot,
        clientType: 'extension',
      }),
    });
  } catch {
    // Ignore transient network errors
  }
}

async function syncFromCloud(
  forceApply = false,
  modeOverride?: ConfigBundleImportMode,
): Promise<{ ok: boolean; error?: string; state?: AssistantStateBundle }> {
  if (!forceApply && cloudSyncInFlight) {
    return cloudSyncInFlight;
  }
  const run = (async (): Promise<{ ok: boolean; error?: string; state?: AssistantStateBundle }> => {
    const st = await getState();
    const auth = await getCloudAuth();
    const tokenBefore = auth.token;
    const base = (st.cloudConfig?.serverUrl || '').trim().replace(/\/+$/, '');
    if (!base || !tokenBefore) return { ok: false, error: '尚未登录云端账号' };

    await flushPendingDataPanelSync();

    try {
      const resp = await fetch(`${base}/api/client/bootstrap`, {
        headers: { Authorization: `Bearer ${tokenBefore}` },
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        user?: CloudUserPublic;
        token?: string;
        configVersion?: number;
        mode?: ConfigBundleImportMode;
        bundle?: Parameters<typeof applyConfigBundleImport>[1];
        forceRoleMode?: WorkspaceRoleMode;
        assignedStoreId?: string;
        kpiTargets?: KpiTargetsConfig;
        error?: string;
      };
      if (!resp.ok || !data.ok || !data.bundle) {
        return { ok: false, error: data.error || `HTTP ${resp.status}` };
      }
      const updatedAuth = await withCloudAuthLock(async () => {
        const latestAuth = await getCloudAuth();
        if (!latestAuth.token || latestAuth.token !== tokenBefore) return latestAuth;
        if (data.token) latestAuth.token = data.token;
        if (data.user) latestAuth.user = data.user;
        await saveCloudAuth(latestAuth);
        return latestAuth;
      });

      const serverVer = data.configVersion || 1;
      const latestSt = await getState();
      const localVer = latestSt.cloudConfig?.appliedConfigVersion || 0;
      if (forceApply || serverVer !== localVer) {
        const saved = await applyRemoteCloudConfig({
          configVersion: serverVer,
          mode: modeOverride || data.mode || 'overwrite',
          bundle: data.bundle,
          forceRoleMode: data.forceRoleMode,
          assignedStoreId: data.assignedStoreId,
          kpiTargets: data.kpiTargets,
        });
        return { ok: true, state: saved };
      }
      const effectiveUser = resolveEffectiveCloudUser(latestSt, updatedAuth);
      const sanitized = sanitizeUnauthorizedAutoSend(latestSt, effectiveUser);
      if (sanitized.changed) {
        const saved = await saveState(sanitized.state);
        broadcastCloudStatus(await computeExtCloudStatus(saved));
        return { ok: true, state: saved };
      }
      return { ok: true, state: latestSt };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '同步失败' };
    }
  })();

  if (!forceApply) {
    cloudSyncInFlight = run.finally(() => {
      cloudSyncInFlight = null;
    });
    return cloudSyncInFlight;
  }
  return run;
}

async function readLocalPreconfig(): Promise<ExtensionPreconfig | null> {
  if (!localPreconfigPromise) {
    localPreconfigPromise = (async () => {
      try {
        const resp = await fetch(chrome.runtime.getURL('preconfig.json'), { cache: 'no-store' });
        if (!resp.ok) return null;
        const raw = (await resp.json()) as Partial<ExtensionPreconfig>;
        if (
          raw.format !== 'jjzl-extension-preconfig' ||
          raw.version !== 1 ||
          !raw.serverUrl ||
          !raw.activationKey ||
          !raw.packageId
        ) {
          return null;
        }
        return raw as ExtensionPreconfig;
      } catch {
        return null;
      }
    })();
  }
  return localPreconfigPromise;
}

async function getLocalExtensionBuildInfo(): Promise<ExtensionBuildInfo | null> {
  if (!localBuildInfoPromise) {
    localBuildInfoPromise = (async () => {
      try {
        const resp = await fetch(chrome.runtime.getURL('build-info.json'), { cache: 'no-store' });
        if (!resp.ok) return null;
        const raw = (await resp.json()) as Partial<ExtensionBuildInfo>;
        if (raw.format !== 'jjzl-extension-build' || !raw.buildId) return null;
        return raw as ExtensionBuildInfo;
      } catch {
        return null;
      }
    })();
  }
  return localBuildInfoPromise;
}

function syncExtensionUpdateBadge(info: ExtensionUpdateInfo | null): void {
  try {
    if (info?.updateAvailable) {
      void chrome.action?.setBadgeBackgroundColor?.({ color: '#ef4444' });
      void chrome.action?.setBadgeText?.({ text: 'NEW' });
    } else {
      void chrome.action?.setBadgeText?.({ text: '' });
    }
  } catch {
    // Ignore badge updates in restricted test/browser contexts.
  }
}

function broadcastExtensionUpdate(info: ExtensionUpdateInfo): void {
  broadcastToUi({ type: 'EXTENSION_UPDATE_AVAILABLE', payload: info });
  if (activeLiveTabPort) {
    try {
      activeLiveTabPort.postMessage({ type: 'EXTENSION_UPDATE_AVAILABLE', payload: info });
    } catch {
      // The live page port may have closed.
    }
  }
}

async function checkExtensionUpdate(force = false): Promise<ExtensionUpdateInfo | null> {
  if (!force && extensionUpdateInfo && Date.now() - extensionUpdateCheckedAt < 15 * 60_000) {
    return extensionUpdateInfo;
  }
  if (extensionUpdatePromise) return extensionUpdatePromise;

  extensionUpdatePromise = (async () => {
    const [st, auth, preconfig, buildInfo] = await Promise.all([
      getState(),
      getCloudAuth(),
      readLocalPreconfig(),
      getLocalExtensionBuildInfo(),
    ]);
    const base = (st.cloudConfig?.serverUrl || preconfig?.serverUrl || '')
      .trim()
      .replace(/\/+$/, '');
    if (!base || !auth.token) return extensionUpdateInfo;

    const q = new URLSearchParams({
      currentBuildId: buildInfo?.buildId || 'dev',
    });
    if (preconfig?.packageId) q.set('packageId', preconfig.packageId);
    try {
      const resp = await fetch(`${base}/api/client/extension-update?${q.toString()}`, {
        headers: { Authorization: `Bearer ${auth.token}` },
      });
      const data = (await resp.json()) as { ok?: boolean; update?: ExtensionUpdateInfo };
      if (!resp.ok || !data.ok || !data.update) return extensionUpdateInfo;
      const previous = extensionUpdateInfo;
      extensionUpdateInfo = { ...data.update, checkedAt: Date.now() };
      extensionUpdateCheckedAt = Date.now();
      syncExtensionUpdateBadge(extensionUpdateInfo);
      if (
        (extensionUpdateInfo.updateAvailable &&
          (force ||
            !previous ||
            !previous.updateAvailable ||
            previous.latestBuildId !== extensionUpdateInfo.latestBuildId)) ||
        (previous?.updateAvailable && !extensionUpdateInfo.updateAvailable)
      ) {
        broadcastExtensionUpdate(extensionUpdateInfo);
      }
      return extensionUpdateInfo;
    } catch {
      return extensionUpdateInfo;
    }
  })().finally(() => {
    extensionUpdatePromise = null;
  });

  return extensionUpdatePromise;
}

async function bootstrapPreconfiguredExtension(): Promise<void> {
  if (preconfigChecked) return;
  preconfigChecked = true;
  try {
    const preconfig = await readLocalPreconfig();
    if (!preconfig) return;
    const storedMarker = await chrome.storage.local.get(STORAGE_KEYS.preconfigApplied);
    const marker = storedMarker[STORAGE_KEYS.preconfigApplied] as
      | { packageId?: string; activationKey?: string }
      | undefined;
    if (marker?.packageId === preconfig.packageId && marker?.activationKey === preconfig.activationKey) {
      return;
    }

    const base = preconfig.serverUrl.trim().replace(/\/+$/, '');
    const activateResp = await fetch(`${base}/api/client/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ activationKey: preconfig.activationKey }),
    });
    const data = (await activateResp.json()) as {
      ok?: boolean;
      token?: string;
      user?: CloudUserPublic;
      configVersion?: number;
      bundle?: Parameters<typeof applyConfigBundleImport>[1];
      forceRoleMode?: WorkspaceRoleMode;
      assignedStoreId?: string;
      kpiTargets?: KpiTargetsConfig;
      error?: string;
    };
    if (!activateResp.ok || !data.ok || !data.token || !data.user || !data.bundle) {
      cloudLastError = data.error || `预登录插件激活失败 (HTTP ${activateResp.status})`;
      broadcastCloudStatus(await computeExtCloudStatus());
      preconfigChecked = false;
      return;
    }

    await withCloudAuthLock(async () => {
      const prevAuth = await getCloudAuth();
      await saveCloudAuth({
        token: data.token!,
        user: data.user!,
        pendingEvents: prevAuth.pendingEvents,
        pendingTopics: prevAuth.pendingTopics,
      });
    });
    cloudBootChecked = true;
    cloudLastError = '';

    const { state: saved } = await updateState(async (cur) => {
      const importedRes = applyConfigBundleImport(cur, data.bundle!, {
        mode: 'overwrite',
        preserveLocalApiKeys: false,
      });
      let next = importedRes.nextState;
      if (
        data.assignedStoreId &&
        next.stores.some((s) => s.id === data.assignedStoreId) &&
        next.activeStoreId !== data.assignedStoreId
      ) {
        next = applyStoreToState(next, data.assignedStoreId);
      }
      if (data.forceRoleMode) next = { ...next, roleMode: data.forceRoleMode };
      if (data.kpiTargets) next = { ...next, kpiTargets: data.kpiTargets };
      const effectiveVersion = data.configVersion || preconfig.configVersion || 1;
      next = {
        ...next,
        mode: 'standalone',
        cloudConfig: {
          ...next.cloudConfig!,
          enabled: true,
          serverUrl: base,
          username: data.user!.username,
          displayName: data.user!.displayName,
          role: data.user!.role,
          autoLogin: true,
          autoSyncConfig: true,
          autoReportKpi: true,
          appliedConfigVersion: effectiveVersion,
          lastSyncAt: Date.now(),
        },
      };
      const pendingDataPanelMap = await getPendingDataPanelSyncMap();
      if (Object.keys(pendingDataPanelMap).length > 0) {
        const activeUserId = (await getCloudAuth()).user?.id;
        next = overlayPendingDataPanelPrefs(next, pendingDataPanelMap, activeUserId);
      }
      await reconcileAndPersistLiveAutomationRuntime({
        prevState: cur,
        nextState: next,
        bundle: data.bundle!,
        appliedSections: importedRes.summary.appliedSections,
        incomingCloudVersion: Math.max(
          effectiveVersion,
          (cur.cloudConfig?.appliedConfigVersion || 0) + 1,
        ),
        mode: 'overwrite',
      });
      return next;
    });
    await chrome.storage.local.set({
      [STORAGE_KEYS.preconfigApplied]: {
        packageId: preconfig.packageId,
        activationKey: preconfig.activationKey,
        appliedAt: Date.now(),
      },
    });
    broadcastCloudStatus(await computeExtCloudStatus(saved));
    void flushPendingDataPanelSync();
    void ensureCloudConnection(saved);
    void checkExtensionUpdate(true);
    void syncLiveProductsFromCloudIfNeeded(saved);
    void backfillAutoAiForRecentComments(saved, 6);
  } catch {
    // A regular unpacked build does not include preconfig.json; retry on next service-worker wake.
    preconfigChecked = false;
  }
}

async function handleRemoteInspectRequest(payload: {
  requestId: string;
  mode: OperatorInspectMode;
  douyinOnly?: boolean;
  requestedBy: string;
  timestamp: number;
}): Promise<void> {
  const douyinOnly = payload.douyinOnly !== false;
  const [st, auth] = await Promise.all([getState(), getCloudAuth()]);
  const workOrigins = st.cloudConfig?.serverUrl ? [st.cloudConfig.serverUrl] : [];
  const rawTabs = await chrome.tabs.query({}).catch(() => [] as chrome.tabs.Tab[]);
  const summary = summarizeInspectTabs(
    rawTabs.map((t) => ({
      id: t.id,
      windowId: t.windowId,
      title: t.title,
      url: t.url,
      active: t.active,
      audible: t.audible,
    })),
    workOrigins,
    { douyinOnly },
  );

  let screenshotDataUrl: string | undefined;
  let screenshotError: string | undefined;
  let screenshotBlocked = false;

  if (payload.mode === 'screen' || payload.mode === 'both') {
    try {
      const focusedWindow = await chrome.windows.getLastFocused().catch(() => null);
      const focusedActiveTab =
        typeof focusedWindow?.id === 'number'
          ? rawTabs.find((t) => t.windowId === focusedWindow.id && t.active)
          : undefined;
      const activeTab =
        focusedActiveTab || rawTabs.find((t) => t.active && typeof t.windowId === 'number');
      const targetWindowId = focusedWindow?.id ?? activeTab?.windowId;
      const activeTabSanitized = sanitizeInspectUrl(activeTab?.url || '', workOrigins);

      if (douyinOnly && !activeTabSanitized.isDouyin) {
        screenshotBlocked = true;
        screenshotError = '员工当前激活窗口为非抖音页面，插件已自动屏蔽画面，禁止查看';
      } else if (typeof targetWindowId === 'number') {
        screenshotDataUrl = await chrome.tabs.captureVisibleTab(targetWindowId, {
          format: 'jpeg',
          quality: 60,
        });
      } else {
        screenshotError = '当前未检测到可截图的浏览器窗口';
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      screenshotError = /cannot|permission|chrome:\/\//i.test(msg)
        ? `当前激活页面不支持网页截图（如浏览器内置设置页或窗口最小化）：${msg}`
        : `网页截图失败：${msg}`;
    }
  }

  broadcastCloudNotice({
    id: generateId('inspect_notice'),
    message: douyinOnly
      ? `管理员 ${payload.requestedBy} 已发起抖音页面巡检（非抖音网页已自动屏蔽）`
      : `管理员 ${payload.requestedBy} 已发起值班标签与画面巡检`,
    level: 'info',
    from: payload.requestedBy,
    timestamp: Date.now(),
    displayMode: 'toast',
    autoCloseSeconds: 5,
  });

  const result: OperatorInspectResult = {
    requestId: payload.requestId,
    userId: auth.user?.id || '',
    displayName: auth.user?.displayName,
    mode: payload.mode,
    capturedAt: Date.now(),
    douyinOnly,
    screenshotBlocked,
    maskedTabCount: summary.maskedTabCount,
    activeTabTitle: summary.activeTabTitle,
    activeTabUrl: summary.activeTabUrl,
    tabs: summary.tabs,
    totalTabCount: summary.totalTabCount,
    douyinTabCount: summary.douyinTabCount,
    nonWorkTabCount: summary.nonWorkTabCount,
    ...(screenshotDataUrl ? { screenshotDataUrl } : {}),
    ...(screenshotError ? { screenshotError } : {}),
    note: douyinOnly
      ? '已启用隐私保护：仅允许查看抖音页面画面与抖音标签，其他非抖音网页已由插件端自动屏蔽、禁止查看。'
      : 'Chrome 插件可读取当前浏览器全部打开标签与可见网页截图；受浏览器安全机制限制，无法读取浏览器外部的其他桌面软件窗口。',
  };

  sendCloudWs({
    type: 'CLIENT_INSPECT_RESULT',
    payload: result,
  });
}

async function ensureCloudConnection(stateOverride?: AssistantStateBundle): Promise<void> {
  if (cloudConnectInFlight) return cloudConnectInFlight;
  cloudConnectInFlight = ensureCloudConnectionInner(stateOverride).finally(() => {
    cloudConnectInFlight = null;
  });
  return cloudConnectInFlight;
}

async function ensureCloudConnectionInner(stateOverride?: AssistantStateBundle): Promise<void> {
  const st = stateOverride || (await getState());
  if (st.mode === 'bridge' || !st.cloudConfig?.enabled || !st.cloudConfig.autoLogin) {
    return;
  }
  const auth = await getCloudAuth();
  const base = (st.cloudConfig.serverUrl || '').trim().replace(/\/+$/, '');
  if (!auth.token || !base) return;
  const tokenAtStart = auth.token;

  if (!cloudBootChecked) {
    cloudBootChecked = true;
    try {
      const resp = await fetch(`${base}/api/auth/me`, {
        headers: { Authorization: `Bearer ${tokenAtStart}` },
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        user?: CloudUserPublic;
        token?: string;
        error?: string;
      };
      if (!resp.ok || !data.ok || !data.user) {
        cloudLastError = data.error || '自动登录校验失败';
        let nextState = st;
        if (resp.status === 401 || resp.status === 403) {
          await withCloudAuthLock(async () => {
            const latestAuth = await getCloudAuth();
            if (latestAuth.token && latestAuth.token !== tokenAtStart) return;
            await saveCloudAuth({
              token: '',
              user: undefined,
              pendingEvents: latestAuth.pendingEvents,
              pendingTopics: latestAuth.pendingTopics,
            });
          });
          await chrome.storage.local.remove(STORAGE_KEYS.preconfigApplied);
          preconfigChecked = false;
          const sanitized = sanitizeUnauthorizedAutoSend(st, undefined);
          if (sanitized.changed) {
            nextState = await saveState(sanitized.state);
          }
        }
        broadcastCloudStatus(await computeExtCloudStatus(nextState));
        return;
      }
      await withCloudAuthLock(async () => {
        const latestAuth = await getCloudAuth();
        if (latestAuth.token && latestAuth.token !== tokenAtStart) return;
        if (data.token) latestAuth.token = data.token;
        latestAuth.user = data.user;
        await saveCloudAuth(latestAuth);
      });
      cloudLastError = '';
      const sanitized = sanitizeUnauthorizedAutoSend(st, data.user);
      if (sanitized.changed) {
        await saveState(sanitized.state);
      }
      if (st.cloudConfig.autoSyncConfig !== false) {
        await syncFromCloud(false);
      }
    } catch (err) {
      cloudLastError = err instanceof Error ? err.message : '无法连接云端';
      broadcastCloudStatus(await computeExtCloudStatus(st));
    }
  }

  const latestAuthAfterBoot = await getCloudAuth();
  if (!latestAuthAfterBoot.token) return;

  if (cloudWs && (cloudWs.readyState === WebSocket.OPEN || cloudWs.readyState === WebSocket.CONNECTING)) {
    return;
  }

  const wsBase = base.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
  const sock = new WebSocket(`${wsBase}/ws/cloud?clientType=extension&token=${encodeURIComponent(latestAuthAfterBoot.token)}`);
  cloudWs = sock;

  const sendExtHeartbeat = async () => {
    const [latest, room, buildInfo] = await Promise.all([
      getState(),
      getRoomStatus(),
      getLocalExtensionBuildInfo(),
    ]);
    const store = latest.stores.find((s) => s.id === latest.activeStoreId);
    const detectedQc = liveDataAggregator.getDetectedQianchuanInfo();
    sendCloudWs({
      type: 'CLIENT_HEARTBEAT',
      payload: {
        clientType: 'extension',
        roomId: room.roomId,
        roomTitle: room.roomTitle,
        storeName: store?.name || '默认店铺',
        roleMode: latest.roleMode,
        idleSeconds: Math.round((Date.now() - lastCommentAt) / 1000),
        configVersion: latest.cloudConfig?.appliedConfigVersion || 0,
        sessionOps: extSessionOps,
        sessionWarmups: extSessionWarmups,
        sessionReplies: extSessionReplies,
        lastActionAt: extLastActionAt,
        lastActionText: extLastActionText,
        appVersion: buildInfo?.appVersion || chrome.runtime.getManifest?.().version || APP_SEMVER,
        buildId: buildInfo?.buildId || 'dev',
        ...(detectedQc.aavid ? { detectedQianchuanAavid: detectedQc.aavid } : {}),
        ...(detectedQc.roomId ? { detectedQianchuanRoomId: detectedQc.roomId } : {}),
      },
    });
  };

  sock.addEventListener('open', async () => {
    if (cloudWs !== sock) return;
    if (cloudReconnectTimer) {
      clearTimeout(cloudReconnectTimer);
      cloudReconnectTimer = null;
    }
    cloudWsConnected = true;
    lastCloudWsRxAt = Date.now();
    cloudLastError = '';
    const latestState = await getState();
    if (latestState.cloudConfig?.autoSyncConfig !== false) {
      void syncFromCloud(false);
    }
    void sendExtHeartbeat();
    void flushCloudPendingEvents();
    void flushCloudPendingTopics();
    void flushPendingDataPanelSync();
    void checkExtensionUpdate(true);
    broadcastCloudStatus(await computeExtCloudStatus());
    if (cloudHeartbeatTimer) clearInterval(cloudHeartbeatTimer);
    cloudHeartbeatTimer = setInterval(() => {
      if (cloudWs !== sock || sock.readyState !== WebSocket.OPEN) return;
      if (Date.now() - lastCloudWsRxAt > 70_000) {
        try {
          sock.close();
        } catch {
          // ignore
        }
        return;
      }
      sendCloudWs({ type: 'PING', payload: Date.now() });
      void sendExtHeartbeat();
      void flushCloudPendingEvents();
      void flushCloudPendingTopics();
      void flushPendingDataPanelSync();
      void checkExtensionUpdate(false);
    }, 20_000);
  });

  sock.addEventListener('message', async (ev) => {
    if (cloudWs !== sock) return;
    lastCloudWsRxAt = Date.now();
    let parsedType = '';
    try {
      const msg = JSON.parse(String(ev.data)) as CloudWsServerMessage;
      parsedType = typeof msg?.type === 'string' ? msg.type : '';
      if (msg.type === 'REMOTE_CONFIG_PUSH') {
        await applyRemoteCloudConfig(msg.payload);
      } else if (msg.type === 'REMOTE_NOTICE') {
        broadcastCloudNotice(msg.payload);
      } else if (msg.type === 'REMOTE_INSPECT_REQUEST') {
        void handleRemoteInspectRequest(msg.payload);
      } else if (msg.type === 'USER_PERMISSIONS_UPDATED') {
        const updatedUser = msg.payload?.user;
        if (updatedUser) {
          await withCloudAuthLock(async () => {
            const latestAuth = await getCloudAuth();
            await saveCloudAuth({
              ...latestAuth,
              user: updatedUser,
            });
          });
          if (!canUserAutoSendAiReply(updatedUser)) {
            await updateState((curState) => {
              const sanitized = sanitizeUnauthorizedAutoSend(curState, updatedUser);
              return sanitized.changed ? sanitized.state : null;
            });
          }
          broadcastCloudStatus(await computeExtCloudStatus());
          void audioRecordingController.handleUserPermissionsUpdated(updatedUser);
        }
      }
    } catch (err) {
      console.warn('[cloud-ws] message handling error:', err);
      if (parsedType === 'REMOTE_CONFIG_PUSH') {
        broadcastCloudNotice({
          id: generateId('notice'),
          message: '云端配置同步处理异常，请点击「立即拉取」重试',
          level: 'warning',
          from: '云端同步',
          timestamp: Date.now(),
          displayMode: 'toast',
          autoCloseSeconds: 8,
        });
      }
    }
  });

  sock.addEventListener('close', async () => {
    if (cloudWs !== sock) return;
    cloudWsConnected = false;
    cloudWs = null;
    if (cloudHeartbeatTimer) {
      clearInterval(cloudHeartbeatTimer);
      cloudHeartbeatTimer = null;
    }
    broadcastCloudStatus(await computeExtCloudStatus());
    const latest = await getState();
    if (latest.mode === 'standalone' && latest.cloudConfig?.enabled && (activeLiveTabPort || sidepanelPorts.size > 0)) {
      if (cloudReconnectTimer) {
        clearTimeout(cloudReconnectTimer);
        cloudReconnectTimer = null;
      }
      cloudReconnectTimer = setTimeout(() => {
        cloudReconnectTimer = null;
        void ensureCloudConnection();
      }, 6000);
    }
  });
}

async function recordExtKpiEvent(patch: {
  actionType: OperatorActionType;
  source?: string;
  textPreview?: string;
  commentId?: string;
  commentAuthor?: string;
  commentText?: string;
  responseLatencyMs?: number;
}): Promise<OperatorActionEvent> {
  const [st, room, auth] = await Promise.all([getState(), getRoomStatus(), getCloudAuth()]);
  const store = st.stores.find((s) => s.id === st.activeStoreId);
  const now = Date.now();
  const ev: OperatorActionEvent = {
    id: generateId('kpi'),
    timestamp: now,
    date: formatDateKey(now),
    sessionId: swSessionId,
    operatorId: auth.user?.id || st.cloudConfig?.username || 'local_operator',
    operatorName: auth.user?.displayName || st.cloudConfig?.displayName || '本地中控',
    storeId: st.activeStoreId,
    storeName: store?.name || '默认店铺',
    roomId: room.roomId || 'douyin',
    roomTitle: room.roomTitle || '抖音直播间',
    roleMode: st.roleMode,
    actionType: patch.actionType,
    source: patch.source,
    textPreview: patch.textPreview,
    commentId: patch.commentId,
    commentAuthor: patch.commentAuthor,
    commentText: patch.commentText,
    responseLatencyMs: patch.responseLatencyMs,
  };

  await appendLocalKpiEvent(ev);
  if (isActiveOperatorAction(ev.actionType)) {
    extSessionOps += 1;
    if (ev.actionType === 'warmup_fill') extSessionWarmups += 1;
    if (ev.actionType === 'reply_fill') extSessionReplies += 1;
    extLastActionAt = ev.timestamp;
    extLastActionText = ev.textPreview || ev.actionType;
  }

  if (st.mode === 'bridge') {
    sendWs({ type: 'OPERATOR_KPI_EVENT', payload: ev });
  } else if (st.cloudConfig?.enabled && st.cloudConfig.autoReportKpi !== false && auth.token) {
    if (!sendCloudWs({ type: 'CLIENT_EVENT', payload: ev })) {
      const queued = await withCloudAuthLock(async () => {
        const latestAuth = await getCloudAuth();
        if (!latestAuth.token) return false;
        latestAuth.pendingEvents.push(ev);
        if (latestAuth.pendingEvents.length > 500) {
          latestAuth.pendingEvents = latestAuth.pendingEvents.slice(-500);
        }
        await saveCloudAuth(latestAuth);
        return true;
      });
      if (queued) {
        void flushCloudPendingEvents();
      }
    }
  }
  broadcastToUi({ type: 'KPI_UPDATED', payload: ev });
  return ev;
}

async function pushStateToServerIfBridge(state: AssistantStateBundle): Promise<void> {
  if (state.mode !== 'bridge') return;
  const base = (state.serverUrl || 'http://127.0.0.1:3880').trim().replace(/\/+$/, '');
  try {
    await fetch(`${base}/api/state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(state),
    });
  } catch {
    // local server may not be running
  }
}

async function getTopics(): Promise<TopicRecord[]> {
  const res = await chrome.storage.local.get(STORAGE_KEYS.topics);
  return Array.isArray(res[STORAGE_KEYS.topics]) ? (res[STORAGE_KEYS.topics] as TopicRecord[]) : [];
}

async function appendTopic(record: TopicRecord): Promise<void> {
  await withTopicsLock(async () => {
    const list = await getTopics();
    list.unshift(record);
    if (list.length > 3000) list.length = 3000;
    await chrome.storage.local.set({ [STORAGE_KEYS.topics]: list });
  });
  void queueCloudTopic(record);
}

async function updateTopicRecord(
  commentId: string,
  patch: Partial<TopicRecord>,
): Promise<TopicRecord | null> {
  const updated = await withTopicsLock(async () => {
    const list = await getTopics();
    const idx = list.findIndex((r) => r.id === commentId);
    if (idx === -1) return null;
    list[idx] = { ...list[idx], ...patch };
    await chrome.storage.local.set({ [STORAGE_KEYS.topics]: list });
    return list[idx];
  });
  if (!updated) return null;
  broadcastToUi({ type: 'TOPIC_UPDATED', payload: updated });
  broadcastToLiveTabs({ type: 'TOPIC_UPDATED', payload: updated });
  void queueCloudTopic(updated);
  return updated;
}

async function getRecentComments(): Promise<CommentItem[]> {
  const res = await chrome.storage.local.get(STORAGE_KEYS.comments);
  return Array.isArray(res[STORAGE_KEYS.comments]) ? (res[STORAGE_KEYS.comments] as CommentItem[]) : [];
}

async function appendComment(comment: CommentItem): Promise<void> {
  const list = await getRecentComments();
  list.unshift(comment);
  if (list.length > 250) list.length = 250;
  await chrome.storage.local.set({ [STORAGE_KEYS.comments]: list });
}

async function getLlmLogs(): Promise<LlmLogEntry[]> {
  const res = await chrome.storage.local.get(STORAGE_KEYS.logs);
  return Array.isArray(res[STORAGE_KEYS.logs]) ? (res[STORAGE_KEYS.logs] as LlmLogEntry[]) : [];
}

async function appendLlmLog(entry: LlmLogEntry): Promise<void> {
  const list = await getLlmLogs();
  list.unshift(entry);
  if (list.length > 50) list.length = 50;
  await chrome.storage.local.set({ [STORAGE_KEYS.logs]: list });
  broadcastToUi({ type: 'LLM_LOG_ADDED', payload: entry });
}

async function getRoomStatus(): Promise<RoomStatus> {
  const res = await chrome.storage.local.get(STORAGE_KEYS.room);
  return (
    (res[STORAGE_KEYS.room] as RoomStatus) || {
      connected: false,
      roomId: '',
      roomTitle: '未连接直播间',
      url: '',
      lastUpdated: 0,
    }
  );
}

async function ensureActiveStoreMatchesRoom(
  room: RoomStatus,
  currentState?: AssistantStateBundle,
): Promise<AssistantStateBundle> {
  const state = currentState || (await getState());
  if (!state.autoSwitchStoreByRoom || !room.connected) return state;
  const matched = matchStoreForRoom(state.stores, room);
  if (!matched || matched.store.id === state.activeStoreId) return state;
  autoAiQueue.clear();
  const switched = await saveState(applyStoreToState(state, matched.store.id));
  await pushStateToServerIfBridge(switched);
  void syncLiveProductsFromCloudIfNeeded(switched);
  return switched;
}

async function syncLiveProductsFromCloudIfNeeded(
  currentState?: AssistantStateBundle,
  force = false,
): Promise<void> {
  const state = currentState || (await getState());
  if (state.mode !== 'standalone' || !state.cloudConfig?.enabled) return;
  const room = await getRoomStatus();
  if (room.pageMode === 'live_control' && !force) return;
  const auth = await getCloudAuth();
  const base = (state.cloudConfig.serverUrl || '').trim().replace(/\/+$/, '');
  if (!auth.token || !base) return;
  const now = Date.now();
  const storeKey = state.activeStoreId || '';
  if (
    !force &&
    liveProductsCache &&
    liveProductsCache.products.length > 0 &&
    lastCloudProductsFetchStoreId === storeKey &&
    now - lastCloudProductsFetchAt < 45_000
  ) {
    return;
  }
  lastCloudProductsFetchStoreId = storeKey;
  lastCloudProductsFetchAt = now;
  try {
    const qs = new URLSearchParams({ date: formatDateKey() });
    if (storeKey) qs.set('storeId', storeKey);
    const resp = await fetch(`${base}/api/client/live-products?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${auth.token}` },
    });
    if (!resp.ok) return;
    const data = (await resp.json()) as {
      ok?: boolean;
      products?: LiveConsoleProductItem[];
    };
    if (data.ok && Array.isArray(data.products) && data.products.length > 0) {
      liveProductsCache = {
        roomId: room.roomId || 'cloud-live',
        roomTitle: room.roomTitle || '云端直播商品',
        products: data.products,
        updatedAt: Date.now(),
      };
      await saveLiveProductsCache(liveProductsCache);
      const prodMsg = { type: 'LIVE_PRODUCTS_UPDATED', payload: liveProductsCache.products };
      broadcastToUi(prodMsg);
      broadcastToLiveTabs(prodMsg);
      void audioRecordingController.notifyExplainingProductChanged(
        resolveCurrentExplainingProductMeta(),
      );
    }
  } catch {
    // non-fatal background sync
  }
}

function collectRecentAnchorAnnouncements(
  topics: TopicRecord[],
  now = Date.now(),
): string[] {
  const cutoff = now - 30 * 60_000;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of topics) {
    if (t.timestamp < cutoff) continue;
    if (!t.isAnchor) continue;
    const clean = String(t.text || '').replace(/\s+/g, ' ').trim();
    if (clean.length < 10 || clean.startsWith('@')) continue;
    const norm = normalizeText(clean);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(clean.slice(0, 90));
    if (out.length >= 4) break;
  }
  return out;
}

function resolveEffectiveLlmConfig(state: AssistantStateBundle): LlmConfig {
  const cfg = state.llmConfig;
  if ((cfg.apiKey || '').trim()) return cfg;
  const activeProfile = state.llmProfiles.find(
    (p) => p.id === state.activeLlmProfileId && Boolean((p.apiKey || '').trim()),
  );
  if (activeProfile) {
    return {
      ...cfg,
      apiKey: activeProfile.apiKey.trim(),
      baseUrl: cfg.baseUrl || activeProfile.baseUrl,
      model: cfg.model || activeProfile.model,
    };
  }
  const samePresetProfile = state.llmProfiles.find(
    (p) => p.preset === cfg.preset && Boolean((p.apiKey || '').trim()),
  );
  if (samePresetProfile) {
    return {
      ...cfg,
      apiKey: samePresetProfile.apiKey.trim(),
    };
  }
  return cfg;
}

function getAutoAiQueueStatusWithDiag(): AutoAiQueueStatus {
  return {
    ...autoAiQueue.getStatus(),
    lastDiagnostic: lastAutoAiDiagnostic,
  };
}

function emitAutoAiQueueStatus(): void {
  const payload = { type: 'AUTO_AI_QUEUE_STATUS', payload: getAutoAiQueueStatusWithDiag() };
  broadcastToUi(payload);
  broadcastToLiveTabs(payload);
}

async function setRoomStatus(status: RoomStatus): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.room]: status });
  broadcastToUi({ type: 'ROOM_STATUS', payload: status });
  sendWs({ type: 'ROOM_STATUS', payload: status });
}

function broadcastToUi(msg: Record<string, unknown>): void {
  for (const port of sidepanelPorts) {
    try {
      port.postMessage(msg);
    } catch {
      sidepanelPorts.delete(port);
    }
  }
}

function broadcastToLiveTabs(msg: Record<string, unknown>): void {
  const notifiedPorts = new Set<chrome.runtime.Port>();
  for (const [tabId, tabPort] of liveTabPorts.entries()) {
    notifiedPorts.add(tabPort);
    try {
      tabPort.postMessage(msg);
    } catch {
      liveTabPorts.delete(tabId);
    }
  }
  if (activeLiveTabPort && !notifiedPorts.has(activeLiveTabPort)) {
    try {
      activeLiveTabPort.postMessage(msg);
    } catch {
      // port may have closed
    }
  }
}

let latestAutoDraftSpacingMs = 1500;
let commentCaptureChain: Promise<void> = Promise.resolve();

const autoAiQueue = new AutoAiDraftQueue<AutoAiQueuedWorkItem>({
  getSpacingMs: () => latestAutoDraftSpacingMs,
  maxQueueSize: 15,
  maxAgeMs: 90_000,
  onStatusChange: (status: AutoAiQueueStatus) => {
    const payload = {
      type: 'AUTO_AI_QUEUE_STATUS',
      payload: { ...status, lastDiagnostic: lastAutoAiDiagnostic },
    };
    broadcastToUi(payload);
    broadcastToLiveTabs(payload);
  },
  processor: async (item) => {
    const state = await getState();
    const effectiveLlm = resolveEffectiveLlmConfig(state);
    latestAutoDraftSpacingMs = effectiveLlm.autoDraftCooldownMs || 1500;
    if (state.mode === 'bridge' && wsConnected) return;
    if (effectiveLlm.autoDraftMode === 'off') return;
    if (!effectiveLlm.apiKey.trim()) {
      lastAutoAiDiagnostic = {
        level: 'warn',
        code: 'no_api_key',
        message: '未检测到可用 AI Key，请点击“同步”拉取云端团队配置或在设置中填写',
        at: Date.now(),
      };
      emitAutoAiQueueStatus();
      return;
    }
    const res = await handleLlmDraft({ comment: item.comment });
    if (!res.ok) {
      lastAutoAiDiagnostic = {
        level: 'error',
        code: 'llm_error',
        message: res.error || '自动 AI 分析请求失败，请检查模型配置或网络授权',
        at: Date.now(),
      };
      emitAutoAiQueueStatus();
      return;
    }
    if (lastAutoAiDiagnostic) {
      lastAutoAiDiagnostic = null;
      emitAutoAiQueueStatus();
    }
    if (res.replies.length > 0) {
      const latestState = await getState();
      const latestEffectiveLlm = resolveEffectiveLlmConfig(latestState);
      if (
        latestEffectiveLlm.autoDraftMode === 'off' ||
        latestState.activeStoreId !== state.activeStoreId ||
        (latestState.mode === 'bridge' && wsConnected)
      ) {
        return;
      }

      let targetPort: chrome.runtime.Port | null = null;
      let targetPageMode: PageMode | undefined;
      const isExactSenderTab =
        typeof item.senderTabId === 'number' && liveTabPorts.has(item.senderTabId);
      let exactSenderRoomMatches = false;
      if (isExactSenderTab && typeof item.senderTabId === 'number') {
        targetPort = liveTabPorts.get(item.senderTabId) || null;
        const senderMeta = liveTabMeta.get(item.senderTabId);
        targetPageMode = senderMeta?.pageMode;
        const tabRoomNorm = normalizeText(senderMeta?.roomId || '');
        const commentRoomNorm = normalizeText(item.comment.roomId || '');
        exactSenderRoomMatches = Boolean(
          tabRoomNorm && commentRoomNorm && tabRoomNorm === commentRoomNorm,
        );
      } else if (activeLiveTabPort) {
        targetPort = activeLiveTabPort;
        targetPageMode =
          (typeof activeLiveTabId === 'number'
            ? liveTabMeta.get(activeLiveTabId)?.pageMode
            : undefined) ?? (await getRoomStatus()).pageMode;
      }

      await ensureBridgeCloudUserLoaded();
      const auth = await getCloudAuth();
      const effectiveUser = resolveEffectiveCloudUser(latestState, auth);
      let allowAutoSend =
        isExactSenderTab &&
        exactSenderRoomMatches &&
        shouldAutoSendAiReply({
          autoSendAiReply: latestEffectiveLlm.autoSendAiReply,
          user: effectiveUser,
          pageMode: targetPageMode,
          isBackfill: item.isBackfill,
          commentTimestamp: item.comment.timestamp,
        });

      if (allowAutoSend) {
        const faqMatches = matchFaqs(item.comment.text, latestState.faqs);
        const topFaqScore = faqMatches[0]?.score ?? 0;
        const safety = evaluateAutoSendReplySafety({
          commentText: item.comment.text,
          replyText: res.replies[0],
          faqScore: topFaqScore,
          guardMode: latestEffectiveLlm.autoSendGuardMode,
        });
        if (!safety.allowed) {
          allowAutoSend = false;
        }
      }

      if (targetPort && (latestEffectiveLlm.autoPrefillAiReply || allowAutoSend)) {
        try {
          targetPort.postMessage({
            type: 'AUTO_AI_PREFILL',
            payload: {
              commentId: item.comment.id,
              text: res.replies[0],
              author: item.comment.author,
              commentText: item.comment.text,
              autoSend: allowAutoSend,
            },
          });
        } catch {
          // tab may have navigated or closed
        }
      }
    }
  },
});

async function maybeEnqueueAutoAi(
  comment: CommentItem,
  matches: ReturnType<typeof matchFaqs>,
  state: AssistantStateBundle,
  senderTabId?: number,
  isBackfill = false,
): Promise<boolean> {
  if (comment.isSystem || comment.isAnchor || comment.isWarmupAccount) return false;
  if (state.mode === 'bridge' && wsConnected) return false;

  const tabMeta = typeof senderTabId === 'number' ? liveTabMeta.get(senderTabId) : undefined;
  const isConsole =
    (tabMeta?.pageMode ?? (await getRoomStatus()).pageMode) === 'live_control';
  if (!isConsole && state.roleMode !== 'admin' && state.roleMode !== 'dual') return false;

  const effectiveLlm = resolveEffectiveLlmConfig(state);
  latestAutoDraftSpacingMs = effectiveLlm.autoDraftCooldownMs || 1500;
  if (effectiveLlm.autoDraftMode === 'off') return false;

  const topics = await getTopics();
  const userContext = extractUserContext(comment, topics, effectiveLlm.contextWindowSize || 5);
  const verdict = evaluateCommentFilter(comment, state.filterConfig, {
    hasUserContext: userContext.length > 0,
    autoDraftMode: effectiveLlm.autoDraftMode,
    warmupTexts: collectAllStoreWarmupTexts(state),
    recentSubmittedWarmupTexts: getActiveRecentSubmittedWarmupTexts(),
  });
  if (!verdict.eligibleForAutoAi) return false;
  if (effectiveLlm.autoDraftMode === 'unmatched' && matches.length > 0) return false;

  if (!effectiveLlm.apiKey.trim()) {
    lastAutoAiDiagnostic = {
      level: 'warn',
      code: 'no_api_key',
      message: '当前暂无可用 AI Key（自动AI未触发），请在设置同步云端或填写 Key',
      at: Date.now(),
    };
    emitAutoAiQueueStatus();
    return false;
  }

  return autoAiQueue.enqueue({
    comment,
    senderTabId,
    priority: computeAutoAiPriority(comment, userContext.length > 0),
    isBackfill,
  });
}

async function backfillAutoAiForRecentComments(
  currentState?: AssistantStateBundle,
  limit = 6,
): Promise<number> {
  const state = currentState || (await getState());
  if (state.mode === 'bridge' && wsConnected) return 0;
  const room = await getRoomStatus();
  const isConsole = room.pageMode === 'live_control';
  if (!isConsole && state.roleMode !== 'admin' && state.roleMode !== 'dual') return 0;

  const effectiveLlm = resolveEffectiveLlmConfig(state);
  if (effectiveLlm.autoDraftMode === 'off') return 0;

  const [recentComments, topics] = await Promise.all([getRecentComments(), getTopics()]);
  const topicById = new Map(topics.map((t) => [t.id, t]));
  const cutoff = Date.now() - 10 * 60_000;
  let queued = 0;

  for (const c of recentComments) {
    if (queued >= limit) break;
    if (c.timestamp < cutoff) continue;
    if (c.isSystem || c.isAnchor || c.isWarmupAccount) continue;
    const rec = topicById.get(c.id);
    if (rec?.aiDrafts?.length || rec?.filledText) continue;
    const matches = matchFaqs(c.text, state.faqs);
    const added = await maybeEnqueueAutoAi(c, matches, state, activeLiveTabId ?? undefined, true);
    if (added) queued += 1;
  }
  return queued;
}

function sendWs(msg: BridgeWsMessage): boolean {
  if (!wsClient || wsClient.readyState !== WebSocket.OPEN) return false;
  try {
    wsClient.send(JSON.stringify(msg));
    return true;
  } catch {
    return false;
  }
}

function closeBridgeSocket(): void {
  if (wsReconnectTimer) {
    clearTimeout(wsReconnectTimer);
    wsReconnectTimer = null;
  }
  if (wsHeartbeatTimer) {
    clearInterval(wsHeartbeatTimer);
    wsHeartbeatTimer = null;
  }
  if (wsClient) {
    try {
      wsClient.close();
    } catch {
      // ignore
    }
    wsClient = null;
  }
  if (wsConnected) {
    wsConnected = false;
    broadcastToUi({ type: 'BRIDGE_STATUS', payload: { connected: false } });
    if (activeLiveTabPort) {
      try {
        activeLiveTabPort.postMessage({ type: 'BRIDGE_STATUS', payload: { connected: false } });
      } catch {
        // ignore
      }
    }
  }
}

function buildWsUrl(serverUrl: string): string {
  const clean = (serverUrl || 'http://127.0.0.1:3880').trim().replace(/\/+$/, '');
  const wsBase = clean.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
  return `${wsBase}/ws?role=extension`;
}

async function ensureBridgeSocket(stateOverride?: AssistantStateBundle): Promise<void> {
  const state = stateOverride || (await getState());
  if (state.mode !== 'bridge') {
    closeBridgeSocket();
    return;
  }
  if (wsClient && (wsClient.readyState === WebSocket.OPEN || wsClient.readyState === WebSocket.CONNECTING)) {
    return;
  }

  try {
    const socket = new WebSocket(buildWsUrl(state.serverUrl));
    wsClient = socket;

    socket.addEventListener('open', async () => {
      if (wsClient !== socket) return;
      if (wsReconnectTimer) {
        clearTimeout(wsReconnectTimer);
        wsReconnectTimer = null;
      }
      wsConnected = true;
      wsBackoffMs = 2000;
      wsLastPongAt = Date.now();
      if (wsHeartbeatTimer) clearInterval(wsHeartbeatTimer);
      wsHeartbeatTimer = setInterval(() => {
        if (wsClient !== socket || socket.readyState !== WebSocket.OPEN) return;
        if (Date.now() - wsLastPongAt > 45_000) {
          try {
            socket.close();
          } catch {
            // ignore
          }
          return;
        }
        sendWs({ type: 'PING', payload: Date.now() });
      }, 20_000);

      broadcastToUi({ type: 'BRIDGE_STATUS', payload: { connected: true } });
      if (activeLiveTabPort) {
        try {
          activeLiveTabPort.postMessage({ type: 'BRIDGE_STATUS', payload: { connected: true } });
        } catch {
          // ignore
        }
      }
      const room = await getRoomStatus();
      sendWs({ type: 'ROOM_STATUS', payload: room });
    });

    socket.addEventListener('message', async (ev) => {
      if (wsClient !== socket) return;
      wsLastPongAt = Date.now();
      try {
        const msg = JSON.parse(String(ev.data)) as BridgeWsMessage;
        if (msg.type === 'PONG') return;
        if (msg.type === 'FILL_INPUT') {
          const { requestId, text, onlyIfEmpty, commentId, source } = msg.payload;
          const result = await dispatchFillToLiveTab(text, onlyIfEmpty, commentId, source);
          sendWs({
            type: 'FILL_RESULT',
            payload: { requestId, result, text, commentId, source },
          });
        } else if (msg.type === 'INTERACTION_RESET') {
          broadcastToUi({ type: 'INTERACTION_RESET', payload: msg.payload });
          if (activeLiveTabPort) {
            try {
              activeLiveTabPort.postMessage({ type: 'INTERACTION_RESET', payload: msg.payload });
            } catch {
              // ignore
            }
          }
        } else if (msg.type === 'STATE_UPDATED') {
          await saveState(msg.payload);
        } else if (msg.type === 'STREAM_KEEPALIVE_CMD') {
          if (activeLiveTabPort) {
            try {
              activeLiveTabPort.postMessage({ type: 'STREAM_KEEPALIVE_CMD', payload: msg.payload });
            } catch {
              // ignore
            }
          }
        } else if (msg.type === 'CLOUD_STATUS') {
          broadcastCloudStatus(msg.payload);
          const curState = await getState();
          if (curState.mode === 'bridge') {
            const sanitized = sanitizeUnauthorizedAutoSend(curState, msg.payload?.user);
            if (sanitized.changed) {
              await saveState(sanitized.state);
            }
          }
        } else if (msg.type === 'CLOUD_NOTICE') {
          broadcastCloudNotice(msg.payload);
        }
      } catch {
        // ignore malformed frame
      }
    });

    socket.addEventListener('close', async () => {
      if (wsClient !== socket) return;
      if (wsHeartbeatTimer) {
        clearInterval(wsHeartbeatTimer);
        wsHeartbeatTimer = null;
      }
      wsClient = null;
      if (wsConnected) {
        wsConnected = false;
        broadcastToUi({ type: 'BRIDGE_STATUS', payload: { connected: false } });
        if (activeLiveTabPort) {
          try {
            activeLiveTabPort.postMessage({ type: 'BRIDGE_STATUS', payload: { connected: false } });
          } catch {
            // ignore
          }
        }
      }
      const latest = await getState();
      if (latest.mode === 'bridge' && (activeLiveTabPort || sidepanelPorts.size > 0)) {
        if (wsReconnectTimer) {
          clearTimeout(wsReconnectTimer);
          wsReconnectTimer = null;
        }
        wsReconnectTimer = setTimeout(() => {
          wsReconnectTimer = null;
          void ensureBridgeSocket();
        }, wsBackoffMs);
        wsBackoffMs = Math.min(10_000, Math.round(wsBackoffMs * 1.5));
      }
    });

    socket.addEventListener('error', () => {
      // close event handles reconnect
    });
  } catch {
    // ignore WS constructor errors
  }
}

async function syncDnrRules(state: AssistantStateBundle): Promise<string[]> {
  const configs = [
    state.llmConfig,
    ...buildLlmAttemptPlan(state.llmConfig, state.llmProfiles).attempts.map((item) => item.config),
  ];
  return syncDnrRulesForConfigs(configs);
}

async function syncDnrRulesForConfigs(configs: LlmConfig[]): Promise<string[]> {
  return withStorageLock('dnrRules', async () => {
    const uniqueConfigs = new Map<string, LlmConfig>();
    for (const config of configs) {
      const url = buildChatCompletionUrl(config);
      if (!url) continue;
      const forbiddenHeaders = buildLlmHeaders(config).forbiddenHeaders;
      if (Object.keys(forbiddenHeaders).length === 0) continue;
      uniqueConfigs.set(`${url}::${JSON.stringify(forbiddenHeaders)}`, config);
    }

    const maxRuleId = DNR_RULE_ID + 99;
    const existingRules = await chrome.declarativeNetRequest
      .getSessionRules()
      .catch(() => [] as chrome.declarativeNetRequest.Rule[]);
    const removeRuleIds = existingRules
      .map((r) => r.id)
      .filter((id) => id >= DNR_RULE_ID && id <= maxRuleId);
    const rules: chrome.declarativeNetRequest.Rule[] = [];
    let ruleId = DNR_RULE_ID;
    const movedNonces: string[] = [];

    for (const config of uniqueConfigs.values()) {
      if (ruleId > maxRuleId) break;
      const url = buildChatCompletionUrl(config);
      const forbiddenHeaders = buildLlmHeaders(config).forbiddenHeaders;
      try {
        const parsed = new URL(url);
        const requestHeaders: chrome.declarativeNetRequest.ModifyHeaderInfo[] = Object.entries(
          forbiddenHeaders,
        ).map(([header, value]) => ({
          header: header.toLowerCase(),
          operation: chrome.declarativeNetRequest.HeaderOperation.SET,
          value,
        }));
        rules.push({
          id: ruleId,
          priority: 1,
          action: {
            type: chrome.declarativeNetRequest.RuleActionType.MODIFY_HEADERS,
            requestHeaders,
          },
          condition: {
            urlFilter: `|${parsed.origin}${parsed.pathname}*`,
            resourceTypes: [
              chrome.declarativeNetRequest.ResourceType.XMLHTTPREQUEST,
              chrome.declarativeNetRequest.ResourceType.OTHER,
            ],
          },
        });
        movedNonces.push(...Object.keys(forbiddenHeaders));
        ruleId += 1;
      } catch {
        // Ignore malformed custom URLs until the user fixes them.
      }
    }

    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds,
      addRules: rules,
    });
    return [...new Set(movedNonces)];
  });
}

async function callServerLlm<T>(
  state: AssistantStateBundle,
  endpoint: string,
  body: unknown,
): Promise<T | null> {
  if (state.mode !== 'bridge') return null;
  const base = (state.serverUrl || 'http://127.0.0.1:3880').trim().replace(/\/+$/, '');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 120_000);
  try {
    const resp = await fetch(`${base}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const data = (await resp.json()) as T;
    return data;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function executeSingleDirectLlmRequest(
  kind: 'test' | 'draft' | 'warmup' | 'vision_verify',
  config: LlmConfig,
  messages: ChatMessagePayload[],
  routing?: { channel: 'primary' | 'fallback'; attempt: number },
  extraMeta?: { matchedProductCount?: number; totalCatalogProductCount?: number },
): Promise<{
  ok: boolean;
  status: number;
  latencyMs: number;
  ttftMs?: number;
  completionTokens?: number;
  promptTokens?: number;
  cachedPromptTokens?: number;
  reasoningTokens?: number;
  systemPrefixHash?: string;
  systemPrefixTokens?: number;
  tokensPerSec?: number;
  tokensEstimated?: boolean;
  thinkingEnabled: boolean;
  finishReason?: string;
  reasoningPreview?: string;
  streamed: boolean;
  url: string;
  rawText: string;
  error?: string;
  forbiddenMoved: string[];
  logEntry: LlmLogEntry;
  model: string;
}> {
  const url = buildChatCompletionUrl(config);
  const { fetchHeaders, forbiddenHeaders, redactedHeaders } = buildLlmHeaders(config);
  const forbiddenMoved = Object.keys(forbiddenHeaders);
  const started = Date.now();
  const thinkingEnabled = Boolean(config.thinkingEnabled);
  const prefixSig =
    kind === 'draft' || kind === 'warmup'
      ? computePromptPrefixSignature(messages)
      : { hash: '', tokens: 0 };

  if (!url) {
    const err = '未配置 Base URL 或接口路径';
    const logEntry: LlmLogEntry = {
      id: generateId('log'),
      timestamp: started,
      kind,
      model: config.model,
      url: '',
      status: 0,
      ok: false,
      latencyMs: 0,
      thinkingEnabled,
      headerKeys: Object.keys(redactedHeaders),
      redactedHeaders,
      error: err,
      channel: routing?.channel,
      attempt: routing?.attempt,
    };
    await appendLlmLog(logEntry);
    return {
      ok: false,
      status: 0,
      latencyMs: 0,
      thinkingEnabled,
      streamed: false,
      url: '',
      rawText: '',
      error: err,
      forbiddenMoved: Object.keys(forbiddenHeaders),
      logEntry,
      model: config.model,
    };
  }

  const ctrl = new AbortController();
  const timeoutMs = thinkingEnabled ? 60_000 : 35_000;
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  try {
    const bodyPayload = buildChatCompletionBody(kind, config, messages);
    const resp = await fetch(url, {
      method: 'POST',
      headers: fetchHeaders,
      body: JSON.stringify(bodyPayload),
      signal: ctrl.signal,
    });

    if (!resp.ok) {
      const latencyMs = Math.max(1, Date.now() - started);
      const rawErr = await resp.text();
      const error = `HTTP ${resp.status}: ${rawErr.slice(0, 300)}`;
      const logEntry: LlmLogEntry = {
        id: generateId('log'),
        timestamp: started,
        kind,
        model: config.model,
        url,
        status: resp.status,
        ok: false,
        latencyMs,
        thinkingEnabled,
        streamed: false,
        headerKeys: Object.keys(redactedHeaders),
        redactedHeaders,
        error,
        channel: routing?.channel,
        attempt: routing?.attempt,
      };
      await appendLlmLog(logEntry);
      return {
        ok: false,
        status: resp.status,
        latencyMs,
        thinkingEnabled,
        streamed: false,
        url,
        rawText: '',
        error,
        forbiddenMoved,
        logEntry,
        model: config.model,
      };
    }

    const parsed = await parseSseStream(resp, started);
    const content = parsed.content;
    const ok = Boolean(!parsed.rawError && content.length > 0);
    const error = parsed.rawError
      ? parsed.rawError
      : content
        ? undefined
        : formatEmptyCompletionDiagnostic(parsed, thinkingEnabled);
    const reasoningPreview = parsed.reasoning ? parsed.reasoning.slice(0, 160) : undefined;

    const logEntry: LlmLogEntry = {
      id: generateId('log'),
      timestamp: started,
      kind,
      model: config.model,
      url,
      status: resp.status,
      ok,
      latencyMs: parsed.latencyMs,
      ttftMs: parsed.ttftMs,
      completionTokens: parsed.completionTokens,
      promptTokens: parsed.promptTokens,
      cachedPromptTokens: parsed.cachedPromptTokens,
      reasoningTokens: parsed.reasoningTokens,
      ...(prefixSig.hash
        ? { systemPrefixHash: prefixSig.hash, systemPrefixTokens: prefixSig.tokens }
        : {}),
      ...(extraMeta?.matchedProductCount !== undefined
        ? { matchedProductCount: extraMeta.matchedProductCount }
        : {}),
      ...(extraMeta?.totalCatalogProductCount !== undefined
        ? { totalCatalogProductCount: extraMeta.totalCatalogProductCount }
        : {}),
      tokensPerSec: parsed.tokensPerSec,
      tokensEstimated: parsed.tokensEstimated,
      thinkingEnabled,
      finishReason: parsed.finishReason,
      reasoningPreview,
      streamed: parsed.streamed,
      headerKeys: Object.keys(redactedHeaders),
      redactedHeaders,
      error,
      preview: content.slice(0, 120),
      channel: routing?.channel,
      attempt: routing?.attempt,
    };
    await appendLlmLog(logEntry);

    return {
      ok,
      status: resp.status,
      latencyMs: parsed.latencyMs,
      ttftMs: parsed.ttftMs,
      completionTokens: parsed.completionTokens,
      promptTokens: parsed.promptTokens,
      cachedPromptTokens: parsed.cachedPromptTokens,
      reasoningTokens: parsed.reasoningTokens,
      ...(prefixSig.hash
        ? { systemPrefixHash: prefixSig.hash, systemPrefixTokens: prefixSig.tokens }
        : {}),
      tokensPerSec: parsed.tokensPerSec,
      tokensEstimated: parsed.tokensEstimated,
      thinkingEnabled,
      finishReason: parsed.finishReason,
      reasoningPreview,
      streamed: parsed.streamed,
      url,
      rawText: content,
      error,
      forbiddenMoved,
      logEntry,
      model: config.model,
    };
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - started);
    const message = err instanceof Error ? err.message : String(err);
    const hint = message.includes('Failed to fetch')
      ? `${message}（如使用非内置域名，请先在扩展侧边栏点击“授权该接口域名”或确认网络连通）`
      : message;

    const logEntry: LlmLogEntry = {
      id: generateId('log'),
      timestamp: started,
      kind,
      model: config.model,
      url,
      status: 0,
      ok: false,
      latencyMs,
      thinkingEnabled,
      headerKeys: Object.keys(redactedHeaders),
      redactedHeaders,
      error: hint,
      channel: routing?.channel,
      attempt: routing?.attempt,
    };
    await appendLlmLog(logEntry);

    return {
      ok: false,
      status: 0,
      latencyMs,
      thinkingEnabled,
      streamed: false,
      url,
      rawText: '',
      error: hint,
      forbiddenMoved,
      logEntry,
      model: config.model,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function executeDirectLlmRequest(
  kind: 'test' | 'draft' | 'warmup' | 'vision_verify',
  config: LlmConfig,
  messages: ChatMessagePayload[],
  profiles: AssistantStateBundle['llmProfiles'],
  extraMeta?: { matchedProductCount?: number; totalCatalogProductCount?: number },
) {
  const plan = buildLlmAttemptPlan(config, profiles);
  await syncDnrRulesForConfigs(plan.attempts.map((item) => item.config));
  let last: Awaited<ReturnType<typeof executeSingleDirectLlmRequest>> | null = null;

  for (let index = 0; index < plan.attempts.length; index += 1) {
    const item = plan.attempts[index];
    const result = await executeSingleDirectLlmRequest(
      kind,
      item.config,
      messages,
      {
        channel: item.channel,
        attempt: item.attempt,
      },
      extraMeta,
    );
    last = result;
    if (result.ok) {
      return {
        ...result,
        usedFallback: item.channel === 'fallback',
        channel: item.channel,
        attempts: index + 1,
      };
    }
    if (index < plan.attempts.length - 1 && plan.retryDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, plan.retryDelayMs));
    }
  }

  const channel = last?.logEntry.channel || 'primary';
  return {
    ...(last as Awaited<ReturnType<typeof executeSingleDirectLlmRequest>>),
    usedFallback: channel === 'fallback',
    channel,
    attempts: Math.max(1, plan.attempts.length),
  };
}

async function handleLlmTest(overrideConfig?: LlmConfig): Promise<LlmTestResult> {
  const state = await getState();
  const config = overrideConfig || resolveEffectiveLlmConfig(state);

  if (state.mode === 'bridge') {
    const proxied = await callServerLlm<LlmTestResult>(state, '/api/llm/test', {
      llmConfig: config,
      llmProfiles: state.llmProfiles,
    });
    if (proxied) {
      if (proxied.logEntry) await appendLlmLog(proxied.logEntry);
      return proxied;
    }
  }

  const { redactedHeaders } = buildLlmHeaders(config);
  try {
    const res = await executeDirectLlmRequest(
      'test',
      config,
      [{ role: 'user', content: '请只回复 OK' }],
      state.llmProfiles,
    );

    return {
      ok: res.ok,
      status: res.status,
      latencyMs: res.latencyMs,
      ttftMs: res.ttftMs,
      completionTokens: res.completionTokens,
      promptTokens: res.promptTokens,
      cachedPromptTokens: res.cachedPromptTokens,
      reasoningTokens: res.reasoningTokens,
      tokensPerSec: res.tokensPerSec,
      tokensEstimated: res.tokensEstimated,
      thinkingEnabled: res.thinkingEnabled,
      finishReason: res.finishReason,
      reasoningPreview: res.reasoningPreview,
      streamed: res.streamed,
      url: res.url,
      model: res.model,
      appliedHeaders: redactedHeaders,
      forbiddenHeadersMovedToDnr: res.forbiddenMoved,
      rawReply: res.rawText,
      error: res.error,
      logEntry: res.logEntry,
      usedFallback: res.usedFallback,
      channel: res.channel,
      attempts: res.attempts,
    };
  } finally {
    await syncDnrRules(await getState()).catch(() => undefined);
  }
}

function buildLiveDraftCatalog(storeProducts: ProductItem[]): {
  products: ProductItem[];
  explainingProductIds: string[];
  explainingLinkIndices: number[];
  hotProductIds: string[];
  explainingLinkNo?: string;
  explainingSummary?: string;
} {
  const liveItems = liveProductsCache?.products || [];
  const metricLinkRaw = String(liveMetricsCache?.snapshot?.explainingLinkNo || '').trim();
  const metricLinkMatch = metricLinkRaw.match(/(\d+)/);
  const metricLinkIdx = metricLinkMatch ? Number(metricLinkMatch[1]) : 0;
  const fused = explainingSignalStore.fused;
  const fusedLinkIdx = fused?.linkIndex && fused.linkIndex > 0 ? fused.linkIndex : 0;
  const fusedProductId = fused?.productId?.trim() || '';

  if (liveItems.length === 0) {
    const fallbackIds: string[] = [];
    const fallbackIndices: number[] = [];
    let explainingLinkNo: string | undefined;
    let explainingSummary: string | undefined;
    const effectiveLinkIdx = metricLinkIdx > 0 ? metricLinkIdx : fusedLinkIdx;
    if (effectiveLinkIdx > 0 || fusedProductId || fused?.title) {
      if (effectiveLinkIdx > 0) {
        fallbackIndices.push(effectiveLinkIdx);
        explainingLinkNo = fused?.linkNo || `${effectiveLinkIdx}号链接`;
      } else if (fused?.linkNo) {
        explainingLinkNo = fused.linkNo;
      }
      if (fusedProductId) fallbackIds.push(fusedProductId);
      const matched = storeProducts.find((sp) => {
        if (fusedProductId && sp.douyinProductId?.trim() === fusedProductId) return true;
        if (effectiveLinkIdx > 0) {
          const m = String(sp.linkNo || '').match(/(\d+)/);
          return Boolean(m && Number(m[1]) === effectiveLinkIdx);
        }
        return false;
      });
      if (matched) {
        fallbackIds.push(matched.id);
        if (matched.douyinProductId) fallbackIds.push(matched.douyinProductId.trim());
        const prefix = matched.linkNo || explainingLinkNo || '当前主推';
        explainingSummary = `${prefix} · ${matched.name}${matched.priceInfo ? `（${matched.priceInfo}）` : ''}`;
      } else if (fused?.title) {
        const pricePart = fused.priceYuan && fused.priceYuan > 0 ? `（到手价 ¥${fused.priceYuan}）` : '';
        explainingSummary = `${explainingLinkNo ? `${explainingLinkNo} · ` : ''}${fused.title.slice(0, 36)}${pricePart}`;
      } else if (explainingLinkNo) {
        explainingSummary = `${explainingLinkNo}（主播正在讲解）`;
      }
    }
    return {
      products: storeProducts,
      explainingProductIds: [...new Set(fallbackIds)],
      explainingLinkIndices: fallbackIndices,
      hotProductIds: [],
      explainingLinkNo,
      explainingSummary,
    };
  }

  const merged = storeProducts.map((sp) => ({ ...sp }));
  const byLinkKey = new Map<string, number>();
  const byProductId = new Map<string, number>();
  merged.forEach((p, idx) => {
    const m = p.linkNo.match(/(\d+)/);
    if (m) byLinkKey.set(m[1], idx);
    if (p.douyinProductId) byProductId.set(p.douyinProductId.trim(), idx);
  });

  const hasExplicitExplaining = liveItems.some((lp) => lp.isExplaining);
  const hasAuthoritativeFused = fusedLinkIdx > 0 || Boolean(fusedProductId);
  const explainingProductIds: string[] = [];
  const explainingLinkIndices: number[] = [];
  let explainingLinkNo: string | undefined;
  let explainingSummary: string | undefined;

  for (const lp of liveItems) {
    const matchesFused =
      hasAuthoritativeFused &&
      ((fusedLinkIdx > 0 && lp.linkIndex === fusedLinkIdx) ||
        (Boolean(fusedProductId) &&
          (lp.productId === fusedProductId || lp.promotionId === fusedProductId)));
    const isExplainingNow = hasAuthoritativeFused
      ? matchesFused
      : Boolean(lp.isExplaining) ||
        (!hasExplicitExplaining && metricLinkIdx > 0 && lp.linkIndex === metricLinkIdx);
    if (isExplainingNow) {
      if (lp.productId) explainingProductIds.push(lp.productId.trim());
      if (lp.linkIndex > 0) explainingLinkIndices.push(lp.linkIndex);
      if (!explainingLinkNo) {
        explainingLinkNo = lp.linkNo || (lp.linkIndex > 0 ? `${lp.linkIndex}号链接` : undefined);
      }
      if (!explainingSummary) {
        const pricePart = lp.minPriceYuan > 0 ? `（到手价 ¥${lp.minPriceYuan}）` : '';
        explainingSummary = `${lp.linkNo || `${lp.linkIndex}号链接`} · ${lp.title.slice(0, 36)}${pricePart}`;
      }
    }

    const existingIdx =
      (lp.productId ? byProductId.get(lp.productId.trim()) : undefined) ??
      (lp.linkIndex > 0 ? byLinkKey.get(String(lp.linkIndex)) : undefined);
    if (existingIdx !== undefined) {
      const updated = convertLiveProductToKnowledgeItem(lp, merged[existingIdx]);
      if (isExplainingNow) {
        updated.sellingPoints = updated.sellingPoints.includes('正在讲解')
          ? updated.sellingPoints
          : `【当前直播间镜头正在讲解此款】${updated.sellingPoints ? ` ${updated.sellingPoints}` : ''}`;
        explainingProductIds.push(updated.id);
      }
      merged[existingIdx] = updated;
    } else {
      const converted = convertLiveProductToKnowledgeItem(lp);
      if (isExplainingNow) {
        converted.sellingPoints = `【当前直播间镜头正在讲解此款】${converted.sellingPoints ? ` ${converted.sellingPoints}` : ''}`;
        explainingProductIds.push(converted.id);
      }
      merged.push(converted);
    }
  }

  if (!explainingSummary && fused && (fused.linkNo || fused.title)) {
    if (fusedLinkIdx > 0) explainingLinkIndices.push(fusedLinkIdx);
    if (fusedProductId) explainingProductIds.push(fusedProductId);
    explainingLinkNo = fused.linkNo || (fusedLinkIdx > 0 ? `${fusedLinkIdx}号链接` : undefined);
    const pricePart = fused.priceYuan && fused.priceYuan > 0 ? `（到手价 ¥${fused.priceYuan}）` : '';
    explainingSummary = fused.title
      ? `${explainingLinkNo ? `${explainingLinkNo} · ` : ''}${fused.title.slice(0, 36)}${pricePart}`
      : `${explainingLinkNo}（主播正在讲解）`;
  } else if (!explainingSummary && metricLinkIdx > 0) {
    explainingLinkIndices.push(metricLinkIdx);
    explainingLinkNo = `${metricLinkIdx}号链接`;
    explainingSummary = `${explainingLinkNo}（主播正在讲解）`;
  }

  const hotProductIds = [...liveItems]
    .filter((lp) => lp.payOrderNum > 0 || lp.payOrderGmvYuan > 0)
    .sort((a, b) => b.payOrderNum - a.payOrderNum || b.payOrderGmvYuan - a.payOrderGmvYuan)
    .slice(0, 5)
    .map((lp) => lp.productId.trim())
    .filter(Boolean);

  return {
    products: merged,
    explainingProductIds: [...new Set(explainingProductIds)],
    explainingLinkIndices: [...new Set(explainingLinkIndices)],
    hotProductIds,
    explainingLinkNo,
    explainingSummary,
  };
}

async function handleLlmDraft(
  input: CommentItem | { comment: CommentItem; userContext?: UserContextTurn[] },
): Promise<LlmDraftResult> {
  await ensureLiveConsoleCachesLoaded();
  const comment = 'comment' in input ? input.comment : input;
  const state = await getState();
  await syncLiveProductsFromCloudIfNeeded(state);
  const effectiveLlm = resolveEffectiveLlmConfig(state);
  const allTopics = await getTopics();
  const providedCtx = 'comment' in input ? input.userContext : undefined;
  const userContext =
    providedCtx && providedCtx.length > 0
      ? providedCtx
      : extractUserContext(
          comment,
          allTopics,
          effectiveLlm.contextWindowSize || 5,
        );
  const recentAnchorAnnouncements = collectRecentAnchorAnnouncements(allTopics);
  const catalogMeta = buildLiveDraftCatalog(state.products);
  const combinedQuery = [...userContext.map((u) => u.text), comment.text].join(' ');
  const smartEnabled = effectiveLlm.smartProductFilterEnabled !== false;
  const maxProducts = Math.max(1, Math.min(20, Math.round(effectiveLlm.maxProductsInPrompt ?? 5)));
  const selectionPreview = smartEnabled
    ? selectRelevantProductsForComment(catalogMeta.products, combinedQuery, {
        maxProducts,
        explainingProductIds: catalogMeta.explainingProductIds,
        explainingLinkIndices: catalogMeta.explainingLinkIndices,
        hotProductIds: catalogMeta.hotProductIds,
      })
    : {
        selected: catalogMeta.products.filter((p) => p.enabled),
        totalEnabled: catalogMeta.products.filter((p) => p.enabled).length,
      };
  const matchedProductCount = selectionPreview.selected.length;
  const totalCatalogProductCount = selectionPreview.totalEnabled;

  if (state.mode === 'bridge') {
    const proxied = await callServerLlm<LlmDraftResult>(state, '/api/llm/draft', {
      comment,
      faqs: state.faqs,
      products: selectionPreview.selected,
      knowledgeDocs: state.knowledgeDocs,
      llmConfig: effectiveLlm,
      llmProfiles: state.llmProfiles,
      userContext,
      recentAnchorAnnouncements,
    });
    if (proxied) {
      if (proxied.logEntry) {
        await appendLlmLog({
          ...proxied.logEntry,
          matchedProductCount,
          totalCatalogProductCount,
        });
      }
      if (proxied.ok && proxied.replies.length > 0) {
        await updateTopicRecord(comment.id, { aiDrafts: proxied.replies });
      }
      return {
        ...proxied,
        matchedProductCount,
        totalCatalogProductCount,
      };
    }
  }

  const messages = buildModeratorMessages(
    comment,
    state.faqs,
    catalogMeta.products,
    effectiveLlm,
    userContext,
    state.knowledgeDocs,
    {
      explainingProductIds: catalogMeta.explainingProductIds,
      explainingLinkIndices: catalogMeta.explainingLinkIndices,
      hotProductIds: catalogMeta.hotProductIds,
      explainingSummary: catalogMeta.explainingSummary,
      recentAnchorAnnouncements,
    },
  );
  const res = await executeDirectLlmRequest(
    'draft',
    effectiveLlm,
    messages,
    state.llmProfiles,
    { matchedProductCount, totalCatalogProductCount },
  );
  const rawReplies = parseDraftReplies(res.rawText, effectiveLlm.maxReplyChars);
  const filtered = filterRepliesByForbiddenPhrases(rawReplies, effectiveLlm.forbiddenPhrases);
  const replies = filtered.safe;
  const blockedError =
    filtered.blocked.length > 0 && replies.length === 0
      ? `AI 草稿触发禁用词/禁承诺红线（命中：${filtered.blocked[0].hits.join('、')}），已自动拦截`
      : undefined;
  if (replies.length > 0) {
    await updateTopicRecord(comment.id, { aiDrafts: replies });
    await recordExtKpiEvent({
      actionType: 'ai_draft',
      source: 'ai',
      commentId: comment.id,
      commentAuthor: comment.author,
      commentText: comment.text,
      textPreview: replies[0].slice(0, 60),
    });
  }
  return {
    ok: res.ok && replies.length > 0,
    replies,
    rawText: res.rawText,
    latencyMs: res.latencyMs,
    ttftMs: res.ttftMs,
    completionTokens: res.completionTokens,
    promptTokens: res.promptTokens,
    cachedPromptTokens: res.cachedPromptTokens,
    reasoningTokens: res.reasoningTokens,
    systemPrefixHash: res.systemPrefixHash,
    systemPrefixTokens: res.systemPrefixTokens,
    matchedProductCount,
    totalCatalogProductCount,
    tokensPerSec: res.tokensPerSec,
    tokensEstimated: res.tokensEstimated,
    thinkingEnabled: res.thinkingEnabled,
    finishReason: res.finishReason,
    reasoningPreview: res.reasoningPreview,
    streamed: res.streamed,
    error: res.error || blockedError || (replies.length === 0 ? '模型未返回可用话术' : undefined),
    logEntry: res.logEntry,
    usedFallback: res.usedFallback,
    channel: res.channel,
    attempts: res.attempts,
  };
}

async function handleLlmCacheTest(): Promise<LlmCacheTestResult> {
  await ensureLiveConsoleCachesLoaded();
  const state = await getState();
  const effectiveLlm = resolveEffectiveLlmConfig(state);
  const catalogMeta = buildLiveDraftCatalog(state.products);
  const maxProducts = Math.max(1, Math.min(20, Math.round(effectiveLlm.maxProductsInPrompt ?? 5)));
  const smartEnabled = effectiveLlm.smartProductFilterEnabled !== false;

  const sampleComments: Array<Pick<CommentItem, 'author' | 'text' | 'topics'>> = [
    { author: '缓存测试买家A', text: '1号链接尺寸多大？', topics: ['尺寸规格'] },
    { author: '缓存测试买家B', text: '2号链接发什么快递？', topics: ['物流发货'] },
  ];

  const msgPair = sampleComments.map((sample) =>
    buildModeratorMessages(
      sample,
      state.faqs,
      catalogMeta.products,
      effectiveLlm,
      [],
      state.knowledgeDocs,
      {
        explainingProductIds: catalogMeta.explainingProductIds,
        explainingLinkIndices: catalogMeta.explainingLinkIndices,
        hotProductIds: catalogMeta.hotProductIds,
      },
    ),
  );

  const sig1 = computePromptPrefixSignature(msgPair[0]);
  const sig2 = computePromptPrefixSignature(msgPair[1]);
  const prefixMatched = Boolean(sig1.hash && sig1.hash === sig2.hash);

  const runRound = async (
    idx: 0 | 1,
  ): Promise<{
    ok: boolean;
    promptTokens?: number;
    cachedPromptTokens?: number;
    ttftMs?: number;
    latencyMs: number;
    model: string;
    error?: string;
  }> => {
    const sample = sampleComments[idx];
    const messages = msgPair[idx];
    const sel = smartEnabled
      ? selectRelevantProductsForComment(catalogMeta.products, sample.text, {
          maxProducts,
          explainingProductIds: catalogMeta.explainingProductIds,
          explainingLinkIndices: catalogMeta.explainingLinkIndices,
          hotProductIds: catalogMeta.hotProductIds,
        })
      : {
          selected: catalogMeta.products.filter((p) => p.enabled),
          totalEnabled: catalogMeta.products.filter((p) => p.enabled).length,
        };

    if (state.mode === 'bridge') {
      const proxied = await callServerLlm<LlmDraftResult>(state, '/api/llm/draft', {
        comment: {
          id: generateId('cache_test'),
          timestamp: Date.now(),
          author: sample.author,
          text: sample.text,
          rawText: sample.text,
          isSystem: false,
          isAnchor: false,
          topics: sample.topics,
          confidence: 1,
        },
        faqs: state.faqs,
        products: sel.selected,
        knowledgeDocs: state.knowledgeDocs,
        llmConfig: effectiveLlm,
        llmProfiles: state.llmProfiles,
        userContext: [],
      });
      if (proxied) {
        if (proxied.logEntry) {
          await appendLlmLog({
            ...proxied.logEntry,
            systemPrefixHash: idx === 0 ? sig1.hash : sig2.hash,
            systemPrefixTokens: idx === 0 ? sig1.tokens : sig2.tokens,
            matchedProductCount: sel.selected.length,
            totalCatalogProductCount: sel.totalEnabled,
          });
        }
        return {
          ok: proxied.ok,
          promptTokens: proxied.promptTokens,
          cachedPromptTokens: proxied.cachedPromptTokens,
          ttftMs: proxied.ttftMs,
          latencyMs: proxied.latencyMs,
          model: effectiveLlm.model,
          error: proxied.error,
        };
      }
    }

    const res = await executeDirectLlmRequest(
      'draft',
      effectiveLlm,
      messages,
      state.llmProfiles,
      {
        matchedProductCount: sel.selected.length,
        totalCatalogProductCount: sel.totalEnabled,
      },
    );
    return {
      ok: res.ok,
      promptTokens: res.promptTokens,
      cachedPromptTokens: res.cachedPromptTokens,
      ttftMs: res.ttftMs,
      latencyMs: res.latencyMs,
      model: res.model,
      error: res.error,
    };
  };

  const r1 = await runRound(0);
  if (!r1.ok) {
    return {
      ok: false,
      model: r1.model,
      prefixHash: sig1.hash,
      prefixTokens: sig1.tokens,
      prefixMatched,
      round1: {
        promptTokens: r1.promptTokens,
        cachedPromptTokens: r1.cachedPromptTokens,
        ttftMs: r1.ttftMs,
        latencyMs: r1.latencyMs,
      },
      round2: { latencyMs: 0 },
      hitRatePct: 0,
      error: r1.error,
      diagnosis: `第1轮测试请求失败：${r1.error || '未知错误'}`,
    };
  }

  const r2 = await runRound(1);
  const r2Prompt = r2.promptTokens || 0;
  const r2Cached = Math.min(r2Prompt, r2.cachedPromptTokens || 0);
  const hitRatePct = r2Prompt > 0 ? Math.round((r2Cached / r2Prompt) * 100) : 0;

  let diagnosis: string;
  if (!r2.ok) {
    diagnosis = `第2轮请求失败：${r2.error || '未知错误'}`;
  } else if (r2Cached > 0) {
    diagnosis = `缓存命中成功！第2轮命中 ${r2Cached}/${r2Prompt} tok（${hitRatePct}%），首字耗时 ${r1.ttftMs ?? r1.latencyMs}ms → ${r2.ttftMs ?? r2.latencyMs}ms。`;
  } else if (!prefixMatched) {
    diagnosis = '两轮 system 前缀指纹不一致（提示词模板关闭了系统前缀固定缓存或含动态变量），请检查云端「系统前缀缓存优化」开关。';
  } else {
    diagnosis = `两轮 system 前缀完全一致（#${sig1.hash}，约 ${sig1.tokens} tok），但通道（${r2.model}）仍返回 cached_tokens=0。说明请求体本身无误，问题在该模型通道未启用或未回传隐式前缀缓存（可尝试 DeepSeek 官方或硅基流动 DeepSeek-V3.2）。`;
  }

  return {
    ok: r1.ok && r2.ok,
    model: r2.model || r1.model,
    prefixHash: sig1.hash,
    prefixTokens: sig1.tokens,
    prefixMatched,
    round1: {
      promptTokens: r1.promptTokens,
      cachedPromptTokens: r1.cachedPromptTokens,
      ttftMs: r1.ttftMs,
      latencyMs: r1.latencyMs,
    },
    round2: {
      promptTokens: r2.promptTokens,
      cachedPromptTokens: r2.cachedPromptTokens,
      ttftMs: r2.ttftMs,
      latencyMs: r2.latencyMs,
    },
    hitRatePct,
    error: r2.error,
    diagnosis,
  };
}

async function handleLlmVerifyFrame(payload: {
  currentFrameDataUrl: string;
  referenceCollageDataUrl?: string;
  targetLinkIndex?: number | null;
  pendingLinkIndices?: number[];
  products: LiveConsoleProductItem[];
  refCountByLink?: Record<number, number>;
  visualNotesByLink?: Record<number, string>;
}): Promise<VisionVerifyResult> {
  const state = await getState();
  const effectiveLlm = resolveEffectiveLlmConfig(state);
  if (!payload?.currentFrameDataUrl) {
    return {
      ok: false,
      detectedLinkIndex: null,
      confidence: 0,
      topCandidates: [],
      ambiguous: true,
      summary: '缺少待核对的直播画面帧',
      usedSource: 'vision',
      error: 'missing-frame',
    };
  }
  const messages = buildVisionVerifyMessages({
    currentFrameDataUrl: payload.currentFrameDataUrl,
    referenceCollageDataUrl: payload.referenceCollageDataUrl,
    targetLinkIndex: payload.targetLinkIndex,
    pendingLinkIndices: payload.pendingLinkIndices,
    products: Array.isArray(payload.products) ? payload.products : [],
    refCountByLink: payload.refCountByLink,
    visualNotesByLink: payload.visualNotesByLink,
  });
  const res = await executeDirectLlmRequest(
    'vision_verify',
    effectiveLlm,
    messages,
    state.llmProfiles,
  );
  if (!res.ok) {
    return {
      ok: false,
      detectedLinkIndex: null,
      confidence: 0,
      topCandidates: [],
      ambiguous: true,
      summary: res.error || '多模态模型核对失败，请确认当前模型通道支持图片输入',
      usedSource: 'vision',
      latencyMs: res.latencyMs,
      model: res.model,
      error: res.error,
    };
  }
  const parsed = parseVisionVerifyResponse(res.rawText);
  return {
    ...parsed,
    latencyMs: res.latencyMs,
    model: res.model,
  };
}

async function handleFetchImageDataUrl(url: string): Promise<{ ok: boolean; dataUrl?: string }> {
  if (!url || !/^https?:\/\//i.test(url)) return { ok: false };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5_000);
  try {
    const resp = await fetch(url, { signal: ctrl.signal });
    if (!resp.ok) return { ok: false };
    const blob = await resp.blob();
    const buf = await blob.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = '';
    const chunk = 8192;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    const mime = blob.type || 'image/jpeg';
    return { ok: true, dataUrl: `data:${mime};base64,${btoa(bin)}` };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

async function handleLlmWarmup(payload: {
  recentWarmups?: string[];
  recentViewerTopics?: string[];
  journeyMode?: boolean;
  targetLinkNo?: string;
  versionCount?: number;
}): Promise<LlmDraftResult> {
  await ensureLiveConsoleCachesLoaded();
  const state = await getState();
  await syncLiveProductsFromCloudIfNeeded(state);
  const effectiveLlm = resolveEffectiveLlmConfig(state);
  const catalogMeta = buildLiveDraftCatalog(state.products);
  const recentWarmups = payload.recentWarmups || [];
  const recentViewerTopics = payload.recentViewerTopics || [];
  const journeyMode = Boolean(payload.journeyMode);
  const targetLinkNo = String(payload.targetLinkNo || '').trim() || undefined;
  const versionCount = journeyMode
    ? Math.max(1, Math.min(4, Math.round(payload.versionCount ?? 1)))
    : 1;

  if (state.mode === 'bridge') {
    const proxied = await callServerLlm<LlmDraftResult>(state, '/api/llm/warmup', {
      products: catalogMeta.products,
      faqs: state.faqs,
      knowledgeDocs: state.knowledgeDocs,
      recentWarmups,
      recentViewerTopics,
      explainingSummary: catalogMeta.explainingSummary,
      journeyMode,
      targetLinkNo,
      versionCount,
      llmConfig: effectiveLlm,
      llmProfiles: state.llmProfiles,
    });
    if (proxied) {
      if (proxied.logEntry) await appendLlmLog(proxied.logEntry);
      return proxied;
    }
  }

  const messages = buildWarmupMessages(
    catalogMeta.products,
    state.faqs,
    recentWarmups,
    recentViewerTopics,
    effectiveLlm,
    state.knowledgeDocs,
    {
      explainingProductIds: catalogMeta.explainingProductIds,
      explainingLinkIndices: catalogMeta.explainingLinkIndices,
      hotProductIds: catalogMeta.hotProductIds,
      explainingSummary: catalogMeta.explainingSummary,
      journeyMode,
      targetLinkNo,
      versionCount,
    },
  );
  const res = await executeDirectLlmRequest(
    'warmup',
    effectiveLlm,
    messages,
    state.llmProfiles,
  );
  let journeyVersions: LlmDraftResult['journeyVersions'];
  let rawWarmups: string[];
  if (journeyMode && versionCount > 1) {
    const parsedVersions = parseBuyerJourneyVersions(
      res.rawText,
      Math.min(24, effectiveLlm.maxReplyChars || 24),
      versionCount,
    );
    journeyVersions = parsedVersions
      .map((v) => {
        const safeSteps = v.steps.filter((s) => {
          const f1 = filterRepliesByForbiddenPhrases([s.item.text], effectiveLlm.forbiddenPhrases);
          if (f1.safe.length === 0) return false;
          const f2 = filterWarmupsByBuyerPerspective(f1.safe);
          return f2.safe.length > 0;
        });
        return { ...v, steps: safeSteps };
      })
      .filter((v) => v.steps.length >= 2);
    rawWarmups = journeyVersions[0]?.steps.map((s) => s.item.text) || [];
  } else {
    rawWarmups = parseDraftReplies(res.rawText, effectiveLlm.maxReplyChars, journeyMode ? 5 : 3);
  }
  const filteredWarmups = filterRepliesByForbiddenPhrases(
    rawWarmups,
    effectiveLlm.forbiddenPhrases,
  );
  const perspectiveFiltered = filterWarmupsByBuyerPerspective(filteredWarmups.safe);
  const replies = perspectiveFiltered.safe;
  const blockedWarmupError =
    filteredWarmups.blocked.length > 0 && filteredWarmups.safe.length === 0
      ? `AI 暖场触发禁用词/禁承诺红线（命中：${filteredWarmups.blocked[0].hits.join('、')}），已自动拦截`
      : perspectiveFiltered.blocked.length > 0 && replies.length === 0
        ? `AI 暖场生成了主播/场控口吻话术（${perspectiveFiltered.blocked[0].reason}），已自动拦截，请重试`
        : undefined;
  if (replies.length > 0) {
    await recordExtKpiEvent({
      actionType: 'ai_warmup',
      source: 'warmup',
      textPreview: replies[0].slice(0, 60),
    });
  }
  return {
    ok: res.ok && replies.length > 0,
    replies,
    ...(journeyVersions?.length ? { journeyVersions } : {}),
    rawText: res.rawText,
    latencyMs: res.latencyMs,
    ttftMs: res.ttftMs,
    completionTokens: res.completionTokens,
    promptTokens: res.promptTokens,
    cachedPromptTokens: res.cachedPromptTokens,
    reasoningTokens: res.reasoningTokens,
    tokensPerSec: res.tokensPerSec,
    tokensEstimated: res.tokensEstimated,
    thinkingEnabled: res.thinkingEnabled,
    finishReason: res.finishReason,
    reasoningPreview: res.reasoningPreview,
    streamed: res.streamed,
    error: res.error || blockedWarmupError || (replies.length === 0 ? '模型未返回暖场话术' : undefined),
    logEntry: res.logEntry,
    usedFallback: res.usedFallback,
    channel: res.channel,
    attempts: res.attempts,
  };
}

async function resolvePreferredLiveTarget(): Promise<{
  port: chrome.runtime.Port | null;
  tabId: number | null;
}> {
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (activeTab?.id !== undefined) {
      const matchedPort = liveTabPorts.get(activeTab.id);
      if (matchedPort) {
        return { port: matchedPort, tabId: activeTab.id };
      }
      if (isSupportedExtensionUrl(activeTab.url)) {
        return { port: null, tabId: activeTab.id };
      }
    }
  } catch {
    // Ignore tab query failure
  }

  if (activeLiveTabPort) {
    return { port: activeLiveTabPort, tabId: activeLiveTabId };
  }

  const firstEntry = [...liveTabPorts.entries()][0];
  if (firstEntry) {
    return { tabId: firstEntry[0], port: firstEntry[1] };
  }

  try {
    const tabs = await chrome.tabs.query({
      url: [
        'https://fxg.jinritemai.com/*',
        'https://buyin.jinritemai.com/*',
        'https://douyin.com/*',
        'https://*.douyin.com/*',
      ],
    });
    const matched = tabs.find((t) => isSupportedExtensionUrl(t.url) && t.id !== undefined);
    if (matched?.id !== undefined) {
      return { port: null, tabId: matched.id };
    }
  } catch {
    // Ignore
  }

  return { port: null, tabId: activeLiveTabId };
}

async function resolveLiveControlTarget(): Promise<{
  port: chrome.runtime.Port | null;
  tabId: number | null;
}> {
  const isLiveControlUrl = (url?: string): boolean => {
    if (!url || !isSupportedExtensionUrl(url)) return false;
    try {
      const host = new URL(url).hostname.toLowerCase();
      return host === 'fxg.jinritemai.com' || host === 'buyin.jinritemai.com';
    } catch {
      return false;
    }
  };

  try {
    const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (activeTab?.id !== undefined) {
      const meta = liveTabMeta.get(activeTab.id);
      if (meta?.pageMode === 'live_control' || isLiveControlUrl(activeTab.url)) {
        return {
          port: liveTabPorts.get(activeTab.id) || null,
          tabId: activeTab.id,
        };
      }
    }
  } catch {
    // Ignore tab query failure
  }

  if (
    activeLiveTabId !== null &&
    liveTabMeta.get(activeLiveTabId)?.pageMode === 'live_control'
  ) {
    return {
      port: liveTabPorts.get(activeLiveTabId) || activeLiveTabPort,
      tabId: activeLiveTabId,
    };
  }

  for (const [tabId, meta] of liveTabMeta.entries()) {
    if (meta.pageMode === 'live_control') {
      return {
        port: liveTabPorts.get(tabId) || null,
        tabId,
      };
    }
  }

  try {
    const tabs = await chrome.tabs.query({
      url: ['https://fxg.jinritemai.com/*', 'https://buyin.jinritemai.com/*'],
    });
    const matched = tabs.find((t) => t.id !== undefined && isLiveControlUrl(t.url));
    if (matched?.id !== undefined) {
      return { port: liveTabPorts.get(matched.id) || null, tabId: matched.id };
    }
  } catch {
    // Ignore
  }

  return { port: null, tabId: null };
}

const OFFSCREEN_DOCUMENT_PATH = 'offscreen.html';
const OFFSCREEN_OUTBOUND_COMMANDS = new Set([
  'OFFSCREEN_START_RECORDING',
  'OFFSCREEN_STOP_RECORDING',
  'OFFSCREEN_FLUSH_PRODUCT_SWITCH',
  'OFFSCREEN_SET_MUTE',
]);

function resolveCurrentExplainingProductMeta(): AudioExplainingProductMeta | undefined {
  const fused = explainingSignalStore.fused;
  if (fused && (fused.linkNo || fused.title)) {
    return {
      linkIndex: fused.linkIndex && fused.linkIndex > 0 ? fused.linkIndex : undefined,
      linkNo: fused.linkNo || (fused.title ? fused.title.slice(0, 18) : ''),
      productId: fused.productId || undefined,
      title: fused.title || undefined,
      priceYuan: fused.priceYuan,
      source: fused.source,
    };
  }
  const liveItems = liveProductsCache?.products || [];
  const explainingProd = liveItems.find((p) => p.isExplaining);
  if (explainingProd) {
    return {
      linkIndex: explainingProd.linkIndex > 0 ? explainingProd.linkIndex : undefined,
      linkNo:
        explainingProd.linkNo ||
        (explainingProd.linkIndex > 0 ? `${explainingProd.linkIndex}号链接` : ''),
      productId: explainingProd.productId || undefined,
      title: explainingProd.title || undefined,
    };
  }
  const metricLinkRaw = String(liveMetricsCache?.snapshot?.explainingLinkNo || '').trim();
  const match = metricLinkRaw.match(/(\d+)/);
  const idx = match ? Number(match[1]) : 0;
  if (idx > 0) {
    const matched = liveItems.find((p) => p.linkIndex === idx);
    return {
      linkIndex: idx,
      linkNo: matched?.linkNo || `${idx}号链接`,
      productId: matched?.productId || undefined,
      title: matched?.title || undefined,
    };
  }
  if (metricLinkRaw) {
    return { linkNo: metricLinkRaw };
  }
  return undefined;
}

async function hasOffscreenDocument(): Promise<boolean> {
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH);
  const runtimeAny = chrome.runtime as typeof chrome.runtime & {
    getContexts?: (filter: {
      contextTypes?: string[];
      documentUrls?: string[];
    }) => Promise<Array<{ documentUrl?: string }>>;
  };
  if (typeof runtimeAny.getContexts === 'function') {
    try {
      const contexts = await runtimeAny.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [offscreenUrl],
      });
      if (contexts.length > 0) return true;
      return false;
    } catch {
      // fall through
    }
  }
  const offscreenApi = chrome.offscreen as typeof chrome.offscreen & {
    hasDocument?: () => Promise<boolean>;
  };
  if (typeof offscreenApi.hasDocument === 'function') {
    try {
      return await offscreenApi.hasDocument();
    } catch {
      return false;
    }
  }
  return false;
}

async function ensureOffscreenDocument(): Promise<void> {
  if (await hasOffscreenDocument()) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_DOCUMENT_PATH,
    reasons: [chrome.offscreen.Reason.USER_MEDIA, chrome.offscreen.Reason.AUDIO_PLAYBACK],
    justification: '录制直播间讲解音频并转换为 16kHz WAV 切片上传至云端语音识别',
  });
}

const audioRecordingController = new AudioRecordingController({
  sessionStorage: {
    get: async (keys) => {
      if (!chrome.storage?.session) return {};
      return (await chrome.storage.session.get(keys)) as Record<string, unknown>;
    },
    set: async (items) => {
      if (!chrome.storage?.session) return;
      await chrome.storage.session.set(items);
    },
  },
  tabCapture: {
    getMediaStreamId: (options) =>
      new Promise<string>((resolve, reject) => {
        chrome.tabCapture.getMediaStreamId(options, (streamId) => {
          const lastErr = chrome.runtime.lastError;
          if (lastErr) {
            reject(new Error(lastErr.message));
            return;
          }
          resolve(streamId || '');
        });
      }),
  },
  desktopCapture: {
    chooseDesktopMedia: (sources, targetTab, callback) => {
      if (targetTab) {
        return chrome.desktopCapture.chooseDesktopMedia(sources, targetTab, (streamId, options) => {
          callback(streamId, options);
        });
      }
      return chrome.desktopCapture.chooseDesktopMedia(sources, (streamId, options) => {
        callback(streamId, options);
      });
    },
  },
  offscreen: {
    ensureCreated: ensureOffscreenDocument,
    hasDocument: hasOffscreenDocument,
    sendCommand: <T = unknown>(type: string, payload?: unknown) =>
      chrome.runtime.sendMessage({ type, payload }) as Promise<T>,
    close: async () => {
      try {
        await chrome.offscreen.closeDocument();
      } catch {
        // ignore if already closed
      }
    },
  },
  tabs: {
    queryActive: async () => {
      try {
        const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        if (activeTab?.id !== undefined) return activeTab;
      } catch {
        // ignore
      }
      const fallback = await resolvePreferredLiveTarget();
      if (fallback.tabId !== null) {
        try {
          return await chrome.tabs.get(fallback.tabId);
        } catch {
          return null;
        }
      }
      return null;
    },
    getById: async (tabId) => {
      try {
        return await chrome.tabs.get(tabId);
      } catch {
        return null;
      }
    },
  },
  fetch: globalThis.fetch.bind(globalThis),
  getAuth: async () => {
    const [st, auth, room] = await Promise.all([getState(), getCloudAuth(), getRoomStatus()]);
    const activeStore = st.stores.find((s) => s.id === st.activeStoreId);
    return {
      serverUrl: st.cloudConfig?.serverUrl || '',
      token: auth.token || '',
      user: auth.user,
      roomMeta: {
        roomId: room.roomId,
        roomTitle: room.roomTitle,
        url: room.url,
      },
      explainingProduct: resolveCurrentExplainingProductMeta(),
      storeId: activeStore?.id,
      storeName: activeStore?.name,
    };
  },
  onStateChange: (state) => {
    broadcastToUi({ type: 'AUDIO_RECORDING_STATE', payload: state });
    const latestAsr = state.recentTranscripts?.[0];
    if (latestAsr && latestAsr.text && latestAsr.text.trim()) {
      const asrKey = `${latestAsr.chunkIndex}:${latestAsr.at}`;
      if (asrKey !== lastProcessedAsrKey) {
        lastProcessedAsrKey = asrKey;
        void getState()
          .then((st) => {
            const detected = extractExplainingLinkFromSpeech(
              latestAsr.text,
              st.products,
              liveProductsCache?.products || [],
              'audio_asr',
              latestAsr.at || Date.now(),
            );
            if (detected) {
              explainingSignalStore.audioAsr = detected;
              recomputeAndBroadcastExplaining(st);
            }
          })
          .catch(() => {
            // ignore async ASR detection errors
          });
      }
    }
  },
  notifyKeepaliveGuard: async (tabId, active) => {
    const msg = { type: 'AUDIO_RECORDING_KEEPALIVE_GUARD', payload: { active } };
    const sentTabIds = new Set<number>();
    if (typeof tabId === 'number') {
      sentTabIds.add(tabId);
      const port = liveTabPorts.get(tabId);
      if (port) {
        try {
          port.postMessage(msg);
        } catch {
          // ignore
        }
      }
      try {
        await chrome.tabs.sendMessage(tabId, msg);
      } catch {
        // ignore if tab has no content script or closed
      }
    }
    const targetIsLiveRoom = typeof tabId === 'number' && liveTabMeta.get(tabId)?.pageMode === 'live_room';
    if (!targetIsLiveRoom) {
      for (const [liveTabId, livePort] of liveTabPorts.entries()) {
        if (sentTabIds.has(liveTabId)) continue;
        try {
          livePort.postMessage(msg);
        } catch {
          // ignore
        }
      }
    }
  },
});

async function dispatchFillToLiveTab(
  text: string,
  onlyIfEmpty = false,
  commentId?: string,
  source?: string,
  extra?: {
    replyToComment?: boolean;
    commentAuthor?: string;
    commentText?: string;
  },
): Promise<FillResult> {
  const target = await resolvePreferredLiveTarget();
  const targetPort = target.port;
  const targetTabId = target.tabId;

  const requestId = generateId('fill');
  if (targetPort) {
    return new Promise<FillResult>((resolve) => {
      const timeout = setTimeout(() => {
        pendingBridgeFills.delete(requestId);
        resolve({
          ok: false,
          method: 'failed',
          message: '等待直播间/中控台页面响应超时，请刷新页面重试',
          textLength: text.length,
        });
      }, 4000);

      pendingBridgeFills.set(requestId, {
        commentId,
        text,
        source,
        resolve: (res) => {
          clearTimeout(timeout);
          resolve(res);
        },
      });

      try {
        targetPort.postMessage({
          type: 'DOUYIN_FILL_INPUT',
          payload: {
            requestId,
            text,
            onlyIfEmpty,
            commentId,
            source,
            replyToComment: extra?.replyToComment,
            commentAuthor: extra?.commentAuthor,
            commentText: extra?.commentText,
          },
        });
      } catch {
        clearTimeout(timeout);
        pendingBridgeFills.delete(requestId);
        resolve({
          ok: false,
          method: 'failed',
          message: '页面连接已断开，请刷新直播间或中控台标签页',
          textLength: text.length,
        });
      }
    });
  }

  if (targetTabId !== null) {
    try {
      const res = (await chrome.tabs.sendMessage(targetTabId, {
        type: 'DOUYIN_FILL_INPUT',
        payload: {
          requestId,
          text,
          onlyIfEmpty,
          commentId,
          source,
          replyToComment: extra?.replyToComment,
          commentAuthor: extra?.commentAuthor,
          commentText: extra?.commentText,
        },
      })) as FillResult | undefined;
      if (res?.ok) {
        if (source === 'warmup' || source === 'ai-warmup') {
          recordSubmittedWarmupText(text);
        }
        if (commentId) {
          await updateTopicRecord(commentId, { filledText: text, filledAt: Date.now() });
        }
      }
      return (
        res || {
          ok: false,
          method: 'failed',
          message: '未能连接页面脚本',
          textLength: text.length,
        }
      );
    } catch {
      // fall through
    }
  }

  return {
    ok: false,
    method: 'failed',
    message: '未检测到已打开的抖音直播间或直播中控台标签页',
    textLength: text.length,
  };
}

async function dispatchSelectCommentToLiveTab(payload: {
  commentId?: string;
  commentAuthor?: string;
  commentText?: string;
}): Promise<{ ok: boolean; mentionPrefix?: string; replyBannerText?: string; error?: string }> {
  const target = await resolvePreferredLiveTarget();
  const requestId = generateId('sel');

  if (target.port) {
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        pendingSelectRequests.delete(requestId);
        resolve({ ok: false, error: '点选评论响应超时' });
      }, 3000);
      pendingSelectRequests.set(requestId, (res) => {
        clearTimeout(timeout);
        resolve(res);
      });
      try {
        target.port!.postMessage({
          type: 'DOUYIN_SELECT_COMMENT',
          payload: { requestId, ...payload },
        });
      } catch {
        clearTimeout(timeout);
        pendingSelectRequests.delete(requestId);
        resolve({ ok: false, error: '中控台连接已断开，请刷新页面' });
      }
    });
  }

  if (target.tabId !== null) {
    try {
      return (await chrome.tabs.sendMessage(target.tabId, {
        type: 'DOUYIN_SELECT_COMMENT',
        payload: { requestId, ...payload },
      })) as { ok: boolean; mentionPrefix?: string; replyBannerText?: string; error?: string };
    } catch {
      // fall through
    }
  }

  return { ok: false, error: '未检测到已连接的直播中控台标签页' };
}

async function handleDouyinEcomSnapshot(
  ecomPayload: DouyinEcomSnapshot & { roomId?: string; roomTitle?: string },
  stateOverride?: AssistantStateBundle,
): Promise<void> {
  await ensureLiveConsoleCachesLoaded();
  const state = stateOverride || (await getState());
  const roomId = String(ecomPayload.roomId || '').trim() || 'douyin-live';
  const roomTitle = String(ecomPayload.roomTitle || '').trim() || '抖音直播间';
  const now = Date.now();

  if (Array.isArray(ecomPayload.cartProducts) && ecomPayload.cartProducts.length > 0) {
    const existingProducts = liveProductsCache?.products || [];
    const isSameRoomConsole = (() => {
      if (!liveProductsCache) return false;
      const cacheRoomId = String(liveProductsCache.roomId || '').trim();
      if (!cacheRoomId) return false;
      if (cacheRoomId === roomId) return true;
      if (isPlaceholderRoomId(cacheRoomId) || cacheRoomId === 'cloud-live') {
        const cacheShop = cacheRoomId.startsWith('live-control:')
          ? cacheRoomId.slice('live-control:'.length).trim()
          : String(liveProductsCache.roomTitle || '').trim();
        const incomingTitle = String(roomTitle || '').trim();
        if (
          cacheShop &&
          cacheShop !== '云端直播商品' &&
          incomingTitle &&
          incomingTitle !== '抖音直播间'
        ) {
          const normCache = normalizeText(cacheShop);
          const normTitle = normalizeText(incomingTitle);
          if (
            normCache &&
            normTitle &&
            (normTitle.includes(normCache) || normCache.includes(normTitle))
          ) {
            return true;
          }
        }
        for (const meta of liveTabMeta.values()) {
          if (meta.pageMode === 'live_control' && meta.roomId === roomId) {
            return true;
          }
        }
        return false;
      }
      return false;
    })();
    const existingByPid = new Map<string, LiveConsoleProductItem>();
    const existingByLink = new Map<number, LiveConsoleProductItem>();
    if (isSameRoomConsole) {
      for (const ep of existingProducts) {
        if (ep.productId) existingByPid.set(ep.productId, ep);
        if (ep.promotionId) existingByPid.set(ep.promotionId, ep);
        if (ep.linkIndex > 0) existingByLink.set(ep.linkIndex, ep);
      }
    }

    const hasCartExplaining = Boolean(ecomPayload.explainingCartItem);
    const mergedByKey = new Map<string, LiveConsoleProductItem>();

    for (const cartItem of ecomPayload.cartProducts) {
      const existing =
        (cartItem.productId ? existingByPid.get(cartItem.productId) : undefined) ??
        (cartItem.promotionId ? existingByPid.get(cartItem.promotionId) : undefined) ??
        (cartItem.linkIndex > 0 ? existingByLink.get(cartItem.linkIndex) : undefined);

      const linkIndex = cartItem.linkIndex > 0 ? cartItem.linkIndex : existing?.linkIndex || 0;
      const linkNo = linkIndex > 0 ? `${linkIndex}号链接` : existing?.linkNo || '未编号';
      const productId = cartItem.productId || existing?.productId || `cart_${linkIndex}`;
      const mergedItem: LiveConsoleProductItem = {
        linkIndex,
        linkNo,
        productId,
        promotionId: cartItem.promotionId || existing?.promotionId,
        title: cartItem.title || existing?.title || `商品 ${linkNo}`,
        thumbnailUrl: cartItem.cover || existing?.thumbnailUrl || '',
        minPriceYuan:
          cartItem.minPriceYuan > 0 ? cartItem.minPriceYuan : existing?.minPriceYuan || 0,
        maxPriceYuan: cartItem.maxPriceYuan ?? existing?.maxPriceYuan,
        priceText: cartItem.priceHeader || existing?.priceText || '到手价',
        payOrderGmvYuan: existing?.payOrderGmvYuan ?? 0,
        payOrderNum: existing?.payOrderNum ?? 0,
        stockNum: existing?.stockNum,
        exposureUcnt: existing?.exposureUcnt,
        clickUcnt: existing?.clickUcnt,
        createUcnt: existing?.createUcnt,
        payUcnt: existing?.payUcnt,
        conversionRatePct: existing?.conversionRatePct,
        isExplaining: hasCartExplaining
          ? Boolean(cartItem.isExplaining)
          : Boolean(cartItem.isExplaining || existing?.isExplaining),
        sellingPointNote: existing?.sellingPointNote,
        updatedAt: now,
      };
      mergedByKey.set(`${linkIndex}:${productId}`, mergedItem);
    }

    if (isSameRoomConsole) {
      const coveredKeys = new Set<string>();
      for (const item of mergedByKey.values()) {
        if (item.productId) coveredKeys.add(`pid:${item.productId}`);
        if (item.promotionId) coveredKeys.add(`pid:${item.promotionId}`);
        if (item.linkIndex > 0) coveredKeys.add(`idx:${item.linkIndex}`);
      }
      for (const ep of existingProducts) {
        const covered =
          (ep.productId && coveredKeys.has(`pid:${ep.productId}`)) ||
          (ep.promotionId && coveredKeys.has(`pid:${ep.promotionId}`)) ||
          (ep.linkIndex > 0 && coveredKeys.has(`idx:${ep.linkIndex}`));
        if (!covered) {
          mergedByKey.set(`${ep.linkIndex}:${ep.productId}`, {
            ...ep,
            isExplaining: hasCartExplaining ? false : ep.isExplaining,
          });
        }
      }
    }

    const nextProducts = [...mergedByKey.values()].sort((a, b) => a.linkIndex - b.linkIndex);
    liveProductsCache = {
      roomId: isSameRoomConsole && liveProductsCache?.roomId ? liveProductsCache.roomId : roomId,
      roomTitle:
        isSameRoomConsole && liveProductsCache?.roomTitle
          ? liveProductsCache.roomTitle
          : roomTitle,
      products: nextProducts,
      updatedAt: now,
    };
    void saveLiveProductsCache(liveProductsCache);
    const prodMsg = { type: 'LIVE_PRODUCTS_UPDATED', payload: liveProductsCache.products };
    broadcastToUi(prodMsg);
    broadcastToLiveTabs(prodMsg);
  }

  if (ecomPayload.explainingCartItem && ecomPayload.explainingCartItem.linkIndex > 0) {
    const item = ecomPayload.explainingCartItem;
    const listSource: ExplainingSignalSource = 'yellow_cart_list';
    explainingSignalStore.yellowCartList = {
      linkIndex: item.linkIndex,
      linkNo: `${item.linkIndex}号链接`,
      productId: item.productId || item.promotionId || undefined,
      title: item.title || undefined,
      priceYuan: item.minPriceYuan > 0 ? item.minPriceYuan : undefined,
      source: listSource,
      sourceLabel: EXPLAINING_SOURCE_LABELS[listSource],
      confidence: 0.98,
      matchedBy: 'yellow_cart_list_badge',
      evidenceText: item.title || `${item.linkIndex}号链接`,
      detectedAt: now,
    };
  }

  if (ecomPayload.popcard) {
    explainingSignalStore.yellowCartCard = matchPopcardToProduct(
      ecomPayload.popcard as DouyinPopcardRaw,
      liveProductsCache?.products || [],
      state.products,
      now,
    );
  }

  recomputeAndBroadcastExplaining(state);
}

async function resolveLiveDouyinTabId(): Promise<number | null> {
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (
      activeTab?.id !== undefined &&
      typeof activeTab.url === 'string' &&
      /^https:\/\/live\.douyin\.com\//i.test(activeTab.url)
    ) {
      return activeTab.id;
    }
  } catch {
    // Ignore active tab query error
  }
  for (const [tabId, meta] of liveTabMeta.entries()) {
    if (typeof meta.url === 'string' && /^https:\/\/live\.douyin\.com\//i.test(meta.url)) {
      return tabId;
    }
  }
  try {
    const tabs = await chrome.tabs.query({ url: ['https://live.douyin.com/*'] });
    const found =
      tabs.find((t) => t.active && t.id !== undefined) ||
      tabs.find((t) => t.id !== undefined);
    if (found?.id !== undefined) return found.id;
  } catch {
    // Ignore tabs query error
  }
  return null;
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'douyin-live-tab') {
    const senderTabId = port.sender?.tab?.id;
    activeLiveTabPort = port;
    if (typeof senderTabId === 'number') {
      activeLiveTabId = senderTabId;
      liveTabPorts.set(senderTabId, port);
    }
    void checkExtensionUpdate(false).then((info) => {
      if (info?.updateAvailable && activeLiveTabPort) {
        try {
          activeLiveTabPort.postMessage({ type: 'EXTENSION_UPDATE_AVAILABLE', payload: info });
        } catch {
          // port may have closed
        }
      }
    });
    const queueStatus = getAutoAiQueueStatusWithDiag();
    if (queueStatus.processingCommentId || queueStatus.pendingCount > 0) {
      try {
        port.postMessage({ type: 'AUTO_AI_QUEUE_STATUS', payload: queueStatus });
      } catch {
        // port may have closed
      }
    }
    void audioRecordingController.ensureHydrated().then(() => {
      if (audioRecordingController.getState().phase === 'recording') {
        try {
          port.postMessage({ type: 'AUDIO_RECORDING_KEEPALIVE_GUARD', payload: { active: true } });
        } catch {
          // port may have closed
        }
      }
    });

    void ensureBridgeSocket();
    void ensureCloudConnection();

    port.onMessage.addListener(async (msg: { type: string; payload?: unknown }) => {
      if (msg.type === 'HEARTBEAT') {
        void ensureBridgeSocket();
        void ensureCloudConnection();
        if (hasConnectedLiveControlTab() || sidepanelPorts.size > 0) {
          if (!liveDataPollConfigHydrated) {
            void syncLiveDataAutoRefreshPolling().then(() => {
              if (
                activeLiveDataAutoRefreshEnabled &&
                Date.now() - lastLiveDataAutoRefreshAt >= activeLiveDataPollIntervalMs
              ) {
                scheduleLiveDataRefreshTick();
              }
            });
          } else if (activeLiveDataAutoRefreshEnabled) {
            if (!liveDataAutoRefreshTimer) {
              void syncLiveDataAutoRefreshPolling();
            }
            if (Date.now() - lastLiveDataAutoRefreshAt >= activeLiveDataPollIntervalMs) {
              scheduleLiveDataRefreshTick();
            }
          }
        }
      } else if (msg.type === 'ROOM_META') {
        const meta = msg.payload as {
          roomId: string;
          roomTitle: string;
          url: string;
          pageMode?: PageMode;
          consoleVideoMode?: ConsoleVideoMode;
        };
        const prevTabRoomId =
          typeof senderTabId === 'number' ? liveTabMeta.get(senderTabId)?.roomId : undefined;
        const prevRoomId = prevTabRoomId || (await getRoomStatus()).roomId;
        const roomStatusPayload: RoomStatus = {
          connected: true,
          roomId: meta.roomId,
          roomTitle: meta.roomTitle,
          url: meta.url,
          lastUpdated: Date.now(),
          pageMode: meta.pageMode,
          consoleVideoMode: meta.consoleVideoMode,
        };
        if (prevRoomId && roomStatusPayload.roomId && prevRoomId !== roomStatusPayload.roomId) {
          autoAiQueue.clear();
        }
        if (typeof senderTabId === 'number') {
          liveTabMeta.set(senderTabId, roomStatusPayload);
        }
        await setRoomStatus(roomStatusPayload);
        resetExplainingSignalsForRoomChange(
          roomStatusPayload.roomId,
          roomStatusPayload.pageMode,
          roomStatusPayload.roomTitle,
        );
        const matchedState = await ensureActiveStoreMatchesRoom(roomStatusPayload);
        void syncLiveDataAutoRefreshPolling(matchedState);
        if (roomStatusPayload.pageMode !== 'live_control') {
          void syncLiveProductsFromCloudIfNeeded(matchedState);
        } else {
          void runLiveDataRefresh(roomStatusPayload.roomId);
        }
      } else if (msg.type === 'LIVE_PRODUCTS_SYNC') {
        const syncPayload = msg.payload as {
          roomId: string;
          roomTitle: string;
          products: LiveConsoleProductItem[];
        };
        if (Array.isArray(syncPayload?.products)) {
          liveProductsCache = {
            roomId: syncPayload.roomId,
            roomTitle: syncPayload.roomTitle,
            products: syncPayload.products,
            updatedAt: Date.now(),
          };
          void saveLiveProductsCache(liveProductsCache);
          const prodMsg = {
            type: 'LIVE_PRODUCTS_UPDATED',
            payload: liveProductsCache.products,
          };
          broadcastToUi(prodMsg);
          broadcastToLiveTabs(prodMsg);
          broadcastLiveAggregatedData(
            liveDataAggregator.ingestLiveControl(
              syncPayload.roomId,
              liveMetricsCache?.roomId === syncPayload.roomId ? liveMetricsCache.snapshot : null,
              syncPayload.products,
              syncPayload.roomTitle,
            ),
          );
          maybeTriggerInitialLiveDataRefresh(syncPayload.roomId);
          void uploadLiveProductsToCloud(syncPayload);

          const explainingProd = syncPayload.products.find((p) => p.isExplaining);
          if (explainingProd) {
            const lcSource: ExplainingSignalSource = 'live_control';
            explainingSignalStore.liveControl = {
              linkIndex: explainingProd.linkIndex > 0 ? explainingProd.linkIndex : undefined,
              linkNo:
                explainingProd.linkNo ||
                (explainingProd.linkIndex > 0 ? `${explainingProd.linkIndex}号链接` : undefined),
              productId: explainingProd.productId || undefined,
              title: explainingProd.title || undefined,
              priceYuan:
                explainingProd.minPriceYuan > 0 ? explainingProd.minPriceYuan : undefined,
              source: lcSource,
              sourceLabel: EXPLAINING_SOURCE_LABELS[lcSource],
              confidence: 1.0,
              matchedBy: 'live_control_product',
              evidenceText: explainingProd.title || explainingProd.linkNo,
              detectedAt: Date.now(),
            };
          } else if (!liveMetricsCache?.snapshot?.explainingLinkNo) {
            explainingSignalStore.liveControl = null;
          }
          recomputeAndBroadcastExplaining();
          void audioRecordingController.notifyExplainingProductChanged(
            resolveCurrentExplainingProductMeta(),
          );
        }
      } else if (msg.type === 'LIVE_METRICS_SNAPSHOT') {
        const snapPayload = msg.payload as {
          roomId: string;
          roomTitle: string;
          snapshot: LiveConsoleMetricsSnapshot;
        };
        if (snapPayload?.snapshot) {
          liveMetricsCache = {
            roomId: snapPayload.roomId,
            roomTitle: snapPayload.roomTitle,
            snapshot: snapPayload.snapshot,
            updatedAt: Date.now(),
          };
          void saveLiveMetricsCache(liveMetricsCache);
          const metricsMsg = {
            type: 'LIVE_METRICS_UPDATED',
            payload: liveMetricsCache.snapshot,
          };
          broadcastToUi(metricsMsg);
          broadcastToLiveTabs(metricsMsg);
          broadcastLiveAggregatedData(
            liveDataAggregator.ingestLiveControl(
              snapPayload.roomId,
              snapPayload.snapshot,
              liveProductsCache?.roomId === snapPayload.roomId ? liveProductsCache.products : [],
              snapPayload.roomTitle,
            ),
          );
          maybeTriggerInitialLiveDataRefresh(snapPayload.roomId);
          void syncLiveDataAutoRefreshPolling();
          void uploadLiveMetricsToCloud(snapPayload);

          const metricLinkRaw = String(snapPayload.snapshot.explainingLinkNo || '').trim();
          const metricMatch = metricLinkRaw.match(/(\d+)/);
          const metricIdx = metricMatch ? Number(metricMatch[1]) : 0;
          if (metricIdx > 0 || metricLinkRaw) {
            const matchedProd =
              metricIdx > 0
                ? (liveProductsCache?.products || []).find((p) => p.linkIndex === metricIdx)
                : undefined;
            const lcSource: ExplainingSignalSource = 'live_control';
            explainingSignalStore.liveControl = {
              linkIndex: metricIdx > 0 ? metricIdx : undefined,
              linkNo: matchedProd?.linkNo || (metricIdx > 0 ? `${metricIdx}号链接` : metricLinkRaw),
              productId: matchedProd?.productId || undefined,
              title: matchedProd?.title || undefined,
              priceYuan:
                matchedProd && matchedProd.minPriceYuan > 0 ? matchedProd.minPriceYuan : undefined,
              source: lcSource,
              sourceLabel: EXPLAINING_SOURCE_LABELS[lcSource],
              confidence: 0.99,
              matchedBy: 'live_control_metrics',
              evidenceText: matchedProd?.title || metricLinkRaw,
              detectedAt: Date.now(),
            };
            recomputeAndBroadcastExplaining();
          } else if (!(liveProductsCache?.products || []).some((p) => p.isExplaining)) {
            explainingSignalStore.liveControl = null;
            recomputeAndBroadcastExplaining();
          }

          void audioRecordingController.notifyExplainingProductChanged(
            resolveCurrentExplainingProductMeta(),
          );
        }
      } else if (msg.type === 'DOUYIN_ECOM_SNAPSHOT') {
        const ecomPayload = msg.payload as
          | (DouyinEcomSnapshot & { roomId?: string; roomTitle?: string })
          | undefined;
        if (ecomPayload) {
          void handleDouyinEcomSnapshot(ecomPayload);
        }
      } else if (msg.type === 'AUTO_EXPLAIN_SNAPSHOT') {
        const snap = msg.payload as AutoExplainUiSnapshot | undefined;
        if (snap && snap.config) {
          latestAutoExplainSnapshot = snap;
          broadcastToUi({
            type: 'AUTO_EXPLAIN_SNAPSHOT',
            payload: snap,
          });
        }
      } else if (msg.type === 'LIVE_AUTO_SNAPSHOT') {
        const snap = msg.payload as LiveAutoUiSnapshot | undefined;
        if (snap && typeof snap === 'object') {
          if (typeof senderTabId === 'number') {
            liveAutoSnapshotByTab.set(senderTabId, snap);
          }
          const activeIsLiveControl =
            activeLiveTabId !== null &&
            liveTabMeta.get(activeLiveTabId)?.pageMode === 'live_control';
          if (
            !activeIsLiveControl ||
            senderTabId === activeLiveTabId ||
            !latestLiveAutoSnapshot
          ) {
            latestLiveAutoSnapshot = snap;
            broadcastToUi({
              type: 'LIVE_AUTO_SNAPSHOT',
              payload: snap,
            });
          }
        }
      } else if (msg.type === 'DOUYIN_SELECT_RESULT') {
        const resPayload = msg.payload as {
          requestId: string;
          ok: boolean;
          mentionPrefix?: string;
          replyBannerText?: string;
          error?: string;
        };
        const cb = pendingSelectRequests.get(resPayload.requestId);
        if (cb) {
          pendingSelectRequests.delete(resPayload.requestId);
          cb({
            ok: resPayload.ok,
            mentionPrefix: resPayload.mentionPrefix,
            replyBannerText: resPayload.replyBannerText,
            error: resPayload.error,
          });
        }
      } else if (msg.type === 'WARMUP_TEXT_SUBMITTED') {
        const p = msg.payload as { text?: string } | undefined;
        recordSubmittedWarmupText(p?.text);
      } else if (msg.type === 'COMMENT_CAPTURED') {
        const rawComment = msg.payload as CommentItem;
        const capturedComment: CommentItem = {
          ...rawComment,
          isQuestion:
            !rawComment.isSystem &&
            !rawComment.isAnchor &&
            !rawComment.isWarmupAccount &&
            (Boolean(rawComment.isQuestion) || detectQuestion(rawComment.text)),
        };
        commentCaptureChain = commentCaptureChain
          .then(async () => {
            const recentList = await getRecentComments();
            const dupExisting = recentList.slice(0, 35).find(
              (item) =>
                item.roomId === capturedComment.roomId &&
                normalizeText(item.author) === normalizeText(capturedComment.author) &&
                normalizeText(item.text) === normalizeText(capturedComment.text) &&
                Math.abs(capturedComment.timestamp - item.timestamp) < 25_000,
            );
            if (dupExisting) {
              const mergedTags = Array.from(
                new Set([...(dupExisting.userTags || []), ...(capturedComment.userTags || [])]),
              );
              if (mergedTags.length > (dupExisting.userTags?.length || 0)) {
                dupExisting.userTags = mergedTags;
                await chrome.storage.local.set({ [STORAGE_KEYS.comments]: recentList });
                await updateTopicRecord(dupExisting.id, { userTags: mergedTags });
              }
              return;
            }
            const state = await getState();
            const warmupTexts = collectAllStoreWarmupTexts(state);
            const recentSubmittedTexts = getActiveRecentSubmittedWarmupTexts();
            const warmupCtx = {
              warmupNicknames: collectAllWarmupAccountNicknames(state),
              warmupTexts,
              recentSubmittedWarmupTexts: recentSubmittedTexts,
            };
            const senderPageMode =
              typeof senderTabId === 'number'
                ? liveTabMeta.get(senderTabId)?.pageMode
                : undefined;
            let effectiveState = state;
            let detectedWarmupNick: string | null = null;
            let isWarmupAcc = false;
            if (!capturedComment.isSystem && !capturedComment.isAnchor) {
              const liveRoomUnmaskedSelf =
                senderPageMode === 'live_room' &&
                isLikelyUnmaskedNickname(capturedComment.author)
                  ? normalizeWarmupNickname(capturedComment.author)
                  : null;
              detectedWarmupNick =
                liveRoomUnmaskedSelf ||
                detectWarmupAccountNicknameFromMessage(
                  capturedComment,
                  warmupTexts,
                  recentSubmittedTexts,
                ) ||
                (capturedComment.isWarmupAccount &&
                isLikelyUnmaskedNickname(capturedComment.author)
                  ? normalizeWarmupNickname(capturedComment.author)
                  : null);
              isWarmupAcc =
                Boolean(capturedComment.isWarmupAccount) ||
                Boolean(detectedWarmupNick) ||
                isWarmupAccountMessage(capturedComment, warmupCtx);
              if (detectedWarmupNick) {
                effectiveState = await registerDiscoveredWarmupNickname(
                  state,
                  detectedWarmupNick,
                  capturedComment.text,
                );
              }
            }
            const finalComment: CommentItem = isWarmupAcc
              ? { ...capturedComment, isWarmupAccount: true, isQuestion: false }
              : capturedComment;
            if (!finalComment.isSystem && !finalComment.isAnchor && !finalComment.isWarmupAccount) {
              lastCommentAt = Date.now();
            }

            if (finalComment.isAnchor) {
              const anchorDetected = extractExplainingLinkFromSpeech(
                finalComment.text,
                effectiveState.products,
                liveProductsCache?.products || [],
                'anchor_chat',
                finalComment.timestamp || Date.now(),
              );
              if (anchorDetected) {
                explainingSignalStore.anchorChat = anchorDetected;
                recomputeAndBroadcastExplaining(effectiveState);
              }
            }

            const matches = matchFaqs(finalComment.text, effectiveState.faqs);
            const record = buildTopicRecordFromComment(finalComment, matches);

            await appendComment(finalComment);
            await appendTopic(record);
            broadcastToUi({
              type: 'COMMENT_NEW',
              payload: { comment: finalComment, record, matches },
            });
            sendWs({
              type: 'COMMENT_NEW',
              payload: { comment: finalComment, record, matches },
            });
            await maybeEnqueueAutoAi(finalComment, matches, effectiveState, senderTabId);
          })
          .catch(() => {
            // Keep capture chain intact across transient errors
          });
      } else if (msg.type === 'DOUYIN_FILL_RESULT') {
        const data = msg.payload as {
          requestId: string;
          result: FillResult;
          text: string;
          commentId?: string;
          source?: string;
        };
        if (data.result.ok && (data.source === 'warmup' || data.source === 'ai-warmup')) {
          recordSubmittedWarmupText(data.text);
        }
        if (data.result.ok && data.commentId) {
          await updateTopicRecord(data.commentId, {
            filledText: data.text,
            filledAt: Date.now(),
          });
        }
        const pending = pendingBridgeFills.get(data.requestId);
        if (pending?.resolve) {
          pendingBridgeFills.delete(data.requestId);
          pending.resolve(data.result);
        }
        broadcastToUi({ type: 'FILL_RESULT', payload: data });
      } else if (msg.type === 'STREAM_KEEPALIVE_STATUS') {
        latestKeepaliveStatus = msg.payload as StreamKeepaliveStatus;
        broadcastToUi({ type: 'STREAM_KEEPALIVE_STATUS', payload: latestKeepaliveStatus });
        sendWs({ type: 'STREAM_KEEPALIVE_STATUS', payload: latestKeepaliveStatus });
      } else if (msg.type === 'STREAM_KEEPALIVE_SAMPLE') {
        const sample = msg.payload as StreamPauseSample;
        const { state: saved } = await updateState((st) => ({
          ...st,
          streamPauseSamples: [sample, ...(st.streamPauseSamples || [])].slice(0, 30),
        }));
        await pushStateToServerIfBridge(saved);
      }
    });

    port.onDisconnect.addListener(async () => {
      if (typeof senderTabId === 'number' && liveTabPorts.get(senderTabId) === port) {
        liveTabPorts.delete(senderTabId);
        liveTabMeta.delete(senderTabId);
        liveAutoSnapshotByTab.delete(senderTabId);
      }
      const nextLiveControl = [...liveTabMeta.entries()].find(
        ([, meta]) => meta.pageMode === 'live_control',
      );
      if (!nextLiveControl) {
        latestLiveAutoSnapshot = null;
        broadcastToUi({ type: 'LIVE_AUTO_SNAPSHOT', payload: null });
      } else if (typeof senderTabId === 'number' && activeLiveTabId === senderTabId) {
        const fallbackSnap = liveAutoSnapshotByTab.get(nextLiveControl[0]) ?? null;
        latestLiveAutoSnapshot = fallbackSnap;
        broadcastToUi({ type: 'LIVE_AUTO_SNAPSHOT', payload: fallbackSnap });
      }
      void syncLiveDataAutoRefreshPolling();
      if (activeLiveTabPort === port) {
        const nextEntry = [...liveTabPorts.entries()][0];
        if (nextEntry) {
          activeLiveTabId = nextEntry[0];
          activeLiveTabPort = nextEntry[1];
          const nextMeta = liveTabMeta.get(nextEntry[0]);
          if (nextMeta) {
            await setRoomStatus(nextMeta);
            await ensureActiveStoreMatchesRoom(nextMeta);
          }
          return;
        }
        activeLiveTabPort = null;
        activeLiveTabId = null;
        latestKeepaliveStatus = null;
        await setRoomStatus({
          connected: false,
          roomId: '',
          roomTitle: '直播间/中控台已关闭或刷新',
          url: '',
          lastUpdated: Date.now(),
        });
      }
    });
  } else if (port.name === 'sidepanel') {
    if (sidepanelAudioDisconnectTimer) {
      clearTimeout(sidepanelAudioDisconnectTimer);
      sidepanelAudioDisconnectTimer = null;
    }
    sidepanelPorts.add(port);
    void ensureBridgeSocket();
    void ensureCloudConnection();
    if (extensionUpdateInfo?.updateAvailable) {
      try {
        port.postMessage({ type: 'EXTENSION_UPDATE_AVAILABLE', payload: extensionUpdateInfo });
      } catch {
        // port may have closed
      }
    }
    const queueStatus = getAutoAiQueueStatusWithDiag();
    if (queueStatus.processingCommentId || queueStatus.pendingCount > 0) {
      try {
        port.postMessage({ type: 'AUTO_AI_QUEUE_STATUS', payload: queueStatus });
      } catch {
        // port may have closed
      }
    }
    if (latestLiveAutoSnapshot) {
      try {
        port.postMessage({ type: 'LIVE_AUTO_SNAPSHOT', payload: latestLiveAutoSnapshot });
      } catch {
        // port may have closed
      }
    }
    void syncLiveDataAutoRefreshPolling().then(async () => {
      const roomId = await resolveActiveLiveDataRoomId();
      if (roomId) {
        if (!liveDataAggregator.hasCompletedTier2Sync(roomId)) {
          maybeTriggerInitialLiveDataRefresh(roomId, true);
        } else if (
          activeLiveDataAutoRefreshEnabled &&
          Date.now() - lastLiveDataAutoRefreshAt >= activeLiveDataPollIntervalMs
        ) {
          scheduleLiveDataRefreshTick();
        }
      }
    });
    port.onDisconnect.addListener(() => {
      sidepanelPorts.delete(port);
      void syncLiveDataAutoRefreshPolling();
      if (sidepanelPorts.size === 0) {
        if (sidepanelAudioDisconnectTimer) {
          clearTimeout(sidepanelAudioDisconnectTimer);
        }
        sidepanelAudioDisconnectTimer = setTimeout(() => {
          sidepanelAudioDisconnectTimer = null;
          if (sidepanelPorts.size > 0) return;
          if (Date.now() - lastOffscreenAudioLevelAt < 2500) return;
          void audioRecordingController.ensureHydrated().then(() => {
            if (sidepanelPorts.size > 0) return;
            if (Date.now() - lastOffscreenAudioLevelAt < 2500) return;
            const snap = audioRecordingController.getState();
            if (
              (snap.phase === 'recording' || snap.phase === 'starting') &&
              snap.captureHost === 'sidepanel'
            ) {
              void audioRecordingController.stop('track_ended');
            }
          });
        }, 3000);
      }
    });
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (OFFSCREEN_OUTBOUND_COMMANDS.has(String(message?.type || ''))) {
    return undefined;
  }
  (async () => {
    try {
    const type = message?.type as string;
    const payload = message?.payload;

    if (type === 'GET_INIT_DATA') {
      ensureKeepaliveAlarm();
      await hydrateLiveDataState();
      const [state, roomStatus, recentComments, topicRecords, llmLogs, kpiEvents, audioRecordingState] =
        await Promise.all([
          getState(),
          getRoomStatus(),
          getRecentComments(),
          getTopics(),
          getLlmLogs(),
          getKpiEvents(),
          audioRecordingController.ensureHydrated(),
        ]);
      void syncDnrRules(state);
      void liveDataAggregator.ensureLiveDataDnrRules().catch(() => undefined);
      void bootstrapPreconfiguredExtension();
      void checkExtensionUpdate(false);
      if (state.mode === 'bridge') {
        void ensureBridgeSocket(state);
      } else if (state.cloudConfig?.enabled && state.cloudConfig.autoLogin) {
        void ensureCloudConnection(state);
      }
      const [cloudStatus, liveDataRoomId] = await Promise.all([
        computeExtCloudStatus(state),
        resolveActiveLiveDataRoomId(roomStatus.roomId || undefined),
      ]);
      sendResponse({
        state,
        roomStatus,
        recentComments,
        topicRecords,
        llmLogs,
        kpiEvents: kpiEvents.slice(0, 150),
        cloudStatus,
        keepaliveStatus: latestKeepaliveStatus,
        bridgeConnected: wsConnected,
        todayDate: formatDateKey(),
        extensionUpdate: extensionUpdateInfo,
        autoAiQueueStatus: getAutoAiQueueStatusWithDiag(),
        liveProducts: liveProductsCache?.products || [],
        liveMetrics: liveMetricsCache?.snapshot || null,
        liveAggregatedData: liveDataAggregator.getSnapshot(liveDataRoomId || undefined),
        explainingDetection: explainingSignalStore.fused,
        autoExplainSnapshot: latestAutoExplainSnapshot,
        audioRecordingState,
      });
      return;
    }

    if (type === 'CHECK_EXTENSION_UPDATE') {
      const force = Boolean((payload as { force?: boolean } | undefined)?.force);
      const info = await checkExtensionUpdate(force);
      sendResponse({ ok: true, info });
      return;
    }

    if (type === 'DOWNLOAD_EXTENSION_UPDATE') {
      const info = await checkExtensionUpdate(true);
      if (!info?.updateAvailable) {
        sendResponse({ ok: false, error: '当前插件已经是最新版本', info });
        return;
      }
      if (!info.downloadPath) {
        sendResponse({
          ok: false,
          error: '当前登录方式没有可用插件包，请到后台“预配置插件包”重新下载',
          info,
        });
        return;
      }
      const st = await getState();
      const base = (st.cloudConfig?.serverUrl || '').trim().replace(/\/+$/, '');
      if (!base) {
        sendResponse({ ok: false, error: '尚未配置云端服务器地址', info });
        return;
      }
      try {
        const url = /^https?:\/\//i.test(info.downloadPath)
          ? info.downloadPath
          : `${base}${info.downloadPath}`;
        await chrome.tabs.create({ url, active: true });
        sendResponse({ ok: true, info, url });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : '下载更新包失败',
          info,
        });
      }
      return;
    }

    if (type === 'GET_CLOUD_STATUS') {
      sendResponse({ ok: true, status: await computeExtCloudStatus() });
      return;
    }

    if (type === 'CLOUD_LOGIN') {
      const { serverUrl, username, password } = (payload || {}) as {
        serverUrl: string;
        username: string;
        password: string;
      };
      const st = await getState();
      const base = (serverUrl || st.cloudConfig?.serverUrl || '').trim().replace(/\/+$/, '');
      if (st.mode === 'bridge') {
        try {
          const localBase = (st.serverUrl || 'http://127.0.0.1:3880').trim().replace(/\/+$/, '');
          const resp = await fetch(`${localBase}/api/cloud/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ serverUrl: base, username, password }),
          });
          const data = (await resp.json()) as {
            ok: boolean;
            status: CloudClientStatus;
            error?: string;
          };
          if (data.status) broadcastCloudStatus(data.status);
          sendResponse(data);
        } catch (err) {
          sendResponse({ ok: false, error: err instanceof Error ? err.message : '连接本地工作台失败' });
        }
        return;
      }

      if (!base) {
        sendResponse({ ok: false, error: '请填写云端服务器地址' });
        return;
      }
      try {
        const resp = await fetch(`${base}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: (username || '').trim(), password }),
        });
        const data = (await resp.json()) as {
          ok?: boolean;
          token?: string;
          user?: CloudUserPublic;
          error?: string;
        };
        if (!resp.ok || !data.ok || !data.token || !data.user) {
          sendResponse({ ok: false, error: data.error || `HTTP ${resp.status}` });
          return;
        }
        await withCloudAuthLock(async () => {
          const prevAuth = await getCloudAuth();
          await saveCloudAuth({
            token: data.token!,
            user: data.user!,
            pendingEvents: prevAuth.pendingEvents,
            pendingTopics: prevAuth.pendingTopics,
          });
        });
        cloudBootChecked = true;
        cloudLastError = '';
        const { state: updated } = await updateState(
          (curSt) => ({
            ...curSt,
            cloudConfig: {
              ...curSt.cloudConfig!,
              enabled: true,
              serverUrl: base,
              username: data.user!.username,
              displayName: data.user!.displayName,
              role: data.user!.role,
              autoLogin: true,
            },
          }),
          { skipAutoConnect: true },
        );
        if (updated.cloudConfig?.autoSyncConfig !== false) {
          await syncFromCloud(true);
        }
        const latestState = await getState();
        await ensureCloudConnection(latestState);
        void checkExtensionUpdate(true);
        const finalState = await getState();
        const cloudStatus = await computeExtCloudStatus(finalState);
        broadcastCloudStatus(cloudStatus);
        sendResponse({ ok: true, status: cloudStatus, state: finalState });
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : '网络请求失败（请先授权域名权限）' });
      }
      return;
    }

    if (type === 'CLOUD_LOGOUT') {
      await audioRecordingController.ensureHydrated();
      if (audioRecordingController.getState().phase !== 'idle') {
        await audioRecordingController.stop('manual');
      }
      const st = await getState();
      if (st.mode === 'bridge') {
        const localBase = (st.serverUrl || 'http://127.0.0.1:3880').trim().replace(/\/+$/, '');
        try {
          const resp = await fetch(`${localBase}/api/cloud/logout`, { method: 'POST' });
          const data = (await resp.json()) as { ok: boolean; status: CloudClientStatus };
          await withCloudAuthLock(async () => {
            const prevAuth = await getCloudAuth();
            await saveCloudAuth({
              token: '',
              user: undefined,
              pendingEvents: prevAuth.pendingEvents,
              pendingTopics: prevAuth.pendingTopics,
            });
          });
          await clearPendingDataPanelSync();
          if (data.status) broadcastCloudStatus(data.status);
          await updateState((curSt) => {
            const sanitized = sanitizeUnauthorizedAutoSend(curSt, data.status?.user);
            return sanitized.changed ? sanitized.state : null;
          });
          sendResponse(data);
        } catch (err) {
          sendResponse({ ok: false, error: String(err) });
        }
        return;
      }
      closeCloudSocket();
      extensionUpdateInfo = null;
      extensionUpdateCheckedAt = 0;
      syncExtensionUpdateBadge(null);
      await withCloudAuthLock(async () => {
        const prevAuth = await getCloudAuth();
        await saveCloudAuth({
          token: '',
          user: undefined,
          pendingEvents: prevAuth.pendingEvents,
          pendingTopics: prevAuth.pendingTopics,
        });
      });
      await clearPendingDataPanelSync();
      const { state: saved } = await updateState((curSt) => ({
        ...curSt,
        cloudConfig: { ...curSt.cloudConfig!, enabled: false },
      }));
      const status = await computeExtCloudStatus(saved);
      broadcastCloudStatus(status);
      sendResponse({ ok: true, status });
      return;
    }

    if (type === 'CLOUD_SYNC_NOW') {
      const forceOverwrite = Boolean(
        (payload as { forceOverwrite?: boolean } | undefined)?.forceOverwrite,
      );
      const st = await getState();
      if (st.mode === 'bridge') {
        const localBase = (st.serverUrl || 'http://127.0.0.1:3880').trim().replace(/\/+$/, '');
        try {
          const resp = await fetch(`${localBase}/api/cloud/sync-now`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ forceOverwrite }),
          });
          const data = (await resp.json()) as {
            ok: boolean;
            status: CloudClientStatus;
            state?: AssistantStateBundle;
            error?: string;
          };
          if (data.status) broadcastCloudStatus(data.status);
          if (data.state) {
            const prevState = await getState();
            const saved = await saveState(data.state);
            const syntheticBundle = exportConfigBundle(saved, {
              sections: ALL_BUNDLE_SECTION_KEYS,
            });
            await reconcileAndPersistLiveAutomationRuntime({
              prevState,
              nextState: saved,
              bundle: syntheticBundle,
              appliedSections: ALL_BUNDLE_SECTION_KEYS,
              incomingCloudVersion:
                saved.cloudConfig?.appliedConfigVersion ||
                (prevState.cloudConfig?.appliedConfigVersion || 0) + 1,
              mode: forceOverwrite ? 'overwrite' : 'merge',
            });
          }
          sendResponse(data);
        } catch (err) {
          sendResponse({ ok: false, error: String(err) });
        }
        return;
      }
      const res = await syncFromCloud(true, forceOverwrite ? 'overwrite' : undefined);
      sendResponse({ ...res, status: await computeExtCloudStatus() });
      return;
    }

    if (type === 'GET_LOCAL_KPI') {
      const date = ((payload as { date?: string })?.date || formatDateKey()).trim();
      const st = await getState();
      const all = (await getKpiEvents()).filter((e) => e.date === date);
      sendResponse({
        ok: true,
        summary: computeOperatorKpi(all, st.kpiTargets),
        events: all.slice(0, 120),
      });
      return;
    }

    if (type === 'RECORD_KPI_EVENT') {
      const ev = await recordExtKpiEvent(
        payload as {
          actionType: OperatorActionType;
          source?: string;
          textPreview?: string;
          commentId?: string;
          commentAuthor?: string;
          commentText?: string;
        },
      );
      sendResponse({ ok: true, event: ev });
      return;
    }

    if (type === 'EXPORT_BUNDLE') {
      const { sections, includeApiKeys } = (payload || {}) as {
        sections?: ConfigBundleSectionKey[];
        includeApiKeys?: boolean;
      };
      const [st, auth] = await Promise.all([getState(), getCloudAuth()]);
      const bundle = exportConfigBundle(st, {
        sections: sections && sections.length ? sections : ALL_BUNDLE_SECTION_KEYS,
        includeApiKeys: Boolean(includeApiKeys),
        exportedBy: auth.user?.displayName || st.cloudConfig?.displayName || 'Chrome扩展端',
      });
      sendResponse({ ok: true, bundle });
      return;
    }

    if (type === 'IMPORT_BUNDLE') {
      const { rawText, mode, selectedSections, preserveLocalApiKeys } = (payload || {}) as {
        rawText: string;
        mode?: ConfigBundleImportMode;
        selectedSections?: ConfigBundleSectionKey[];
        preserveLocalApiKeys?: boolean;
      };
      const parsed = parseConfigBundle(rawText || '');
      if (!parsed.ok) {
        sendResponse({ ok: false, error: parsed.error });
        return;
      }
      const importMode: ConfigBundleImportMode = mode === 'overwrite' ? 'overwrite' : 'merge';
      let summaryOut: ReturnType<typeof applyConfigBundleImport>['summary'] | undefined;
      const { state: saved } = await updateState(async (cur) => {
        const { nextState, summary } = applyConfigBundleImport(cur, parsed.bundle, {
          mode: importMode,
          selectedSections,
          preserveLocalApiKeys: preserveLocalApiKeys !== false,
        });
        summaryOut = summary;
        if (importMode === 'overwrite') {
          await reconcileAndPersistLiveAutomationRuntime({
            prevState: cur,
            nextState,
            bundle: parsed.bundle,
            appliedSections: summary.appliedSections,
            incomingCloudVersion: Number.MAX_SAFE_INTEGER,
            mode: 'overwrite',
          });
        }
        return nextState;
      });
      await pushStateToServerIfBridge(saved);
      sendResponse({ ok: true, summary: summaryOut, state: saved });
      return;
    }

    if (type === 'SAVE_STATE') {
      const prev = await getState();
      const next = await saveState(payload as AssistantStateBundle);
      if (next.mode === 'standalone' && next.cloudConfig?.enabled) {
        const prevStoresById = new Map((prev.stores || []).map((s) => [s.id, s]));
        const changedPanels: Array<{
          storeId: string;
          storeName?: string;
          dataPanel: LiveDataPanelDefaults;
        }> = [];
        for (const nextStore of next.stores || []) {
          const prevStore = prevStoresById.get(nextStore.id);
          const prevPanel =
            prevStore?.liveAutomationConfig?.dataPanel ??
            (nextStore.id === prev.activeStoreId
              ? prev.liveAutomationConfig?.dataPanel
              : undefined);
          const nextPanel =
            nextStore.id === next.activeStoreId
              ? (next.liveAutomationConfig?.dataPanel ?? nextStore.liveAutomationConfig?.dataPanel)
              : nextStore.liveAutomationConfig?.dataPanel;
          if (nextPanel && hasDataPanelPrefChanged(prevPanel, nextPanel)) {
            changedPanels.push({
              storeId: nextStore.id,
              storeName: nextStore.name,
              dataPanel: nextPanel,
            });
          }
        }
        if (
          changedPanels.length === 0 &&
          (next.stores || []).length === 0 &&
          next.liveAutomationConfig?.dataPanel &&
          hasDataPanelPrefChanged(
            prev.liveAutomationConfig?.dataPanel,
            next.liveAutomationConfig.dataPanel,
          )
        ) {
          changedPanels.push({
            storeId: next.activeStoreId || '__default__',
            dataPanel: next.liveAutomationConfig.dataPanel,
          });
        }
        for (const item of changedPanels) {
          await queuePendingDataPanelSync(item.storeId, item.storeName, item.dataPanel);
        }
      }
      await pushStateToServerIfBridge(next);
      if (
        (next.roleMode !== 'warmup' && prev.roleMode === 'warmup') ||
        (next.llmConfig.autoDraftMode !== 'off' && prev.llmConfig.autoDraftMode === 'off') ||
        Boolean(next.llmConfig.apiKey.trim() && !prev.llmConfig.apiKey.trim())
      ) {
        if (next.llmConfig.apiKey.trim() && lastAutoAiDiagnostic?.code === 'no_api_key') {
          lastAutoAiDiagnostic = null;
          emitAutoAiQueueStatus();
        }
        void backfillAutoAiForRecentComments(next, 6);
      }
      sendResponse({ ok: true, state: next });
      return;
    }

    if (type === 'BACKFILL_AUTO_AI') {
      const limit = Math.max(
        1,
        Math.min(10, Number((payload as { limit?: number } | undefined)?.limit) || 6),
      );
      const queuedCount = await backfillAutoAiForRecentComments(undefined, limit);
      sendResponse({ ok: true, queuedCount, queueStatus: getAutoAiQueueStatusWithDiag() });
      return;
    }

    if (type === 'SYNC_CLOUD_LIVE_PRODUCTS') {
      await syncLiveProductsFromCloudIfNeeded(undefined, true);
      sendResponse({ ok: true, products: liveProductsCache?.products || [] });
      return;
    }

    if (type === 'SAVE_AI_MEMORY') {
      const raw = (payload || {}) as {
        question?: string;
        preferredAnswer?: string;
        wrongAnswer?: string;
        kind?: 'correction' | 'approved_example';
        note?: string;
      };
      const question = String(raw.question || '').trim().slice(0, 140);
      const preferredAnswer = String(raw.preferredAnswer || '').trim().slice(0, 240);
      if (!question || !preferredAnswer) {
        sendResponse({ ok: false, error: '问题与标准答复不能为空' });
        return;
      }
      const auth = await getCloudAuth();
      let createdItem!: AiMemoryItem;
      const { state: saved } = await updateState((st) => {
        const item: AiMemoryItem = {
          id: generateId('aimem'),
          kind: raw.kind === 'approved_example' ? 'approved_example' : 'correction',
          question,
          preferredAnswer,
          wrongAnswer: raw.wrongAnswer ? String(raw.wrongAnswer).trim().slice(0, 240) : undefined,
          note: raw.note ? String(raw.note).trim().slice(0, 120) : undefined,
          createdAt: Date.now(),
          createdBy: auth.user?.displayName || st.cloudConfig?.displayName || '中控操作员',
          enabled: true,
        };
        createdItem = item;
        const nextMemories = sanitizeAiMemories([item, ...(st.llmConfig.aiMemories || [])]);
        return syncActiveStoreFromState({
          ...st,
          llmConfig: {
            ...st.llmConfig,
            aiMemories: nextMemories,
          },
        });
      });
      const item = createdItem;
      await pushStateToServerIfBridge(saved);

      let cloudSynced = false;
      const base = (saved.cloudConfig?.serverUrl || '').trim().replace(/\/+$/, '');
      if (saved.mode === 'standalone' && saved.cloudConfig?.enabled && auth.token && base) {
        try {
          const activeStore = saved.stores.find((s) => s.id === saved.activeStoreId);
          const resp = await fetch(`${base}/api/client/ai-memory`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${auth.token}`,
            },
            body: JSON.stringify({
              storeId: activeStore?.id,
              storeName: activeStore?.name,
              memory: item,
            }),
          });
          cloudSynced = resp.ok;
        } catch {
          // Local memory saved; cloud sync is best-effort
        }
      }
      sendResponse({ ok: true, item, cloudSynced, state: saved });
      return;
    }

    if (type === 'SWITCH_STORE') {
      const { storeId } = (payload || {}) as { storeId?: string };
      if (!storeId) {
        sendResponse({ ok: false, error: '缺少 storeId' });
        return;
      }
      autoAiQueue.clear();
      const { state: switched } = await updateState((st) => applyStoreToState(st, storeId));
      await pushStateToServerIfBridge(switched);
      sendResponse({ ok: true, state: switched });
      return;
    }

    if (type === 'BIND_CURRENT_ROOM_TO_STORE') {
      const { storeId, bindBy } = (payload || {}) as {
        storeId?: string;
        bindBy?: 'roomId' | 'title' | 'both';
      };
      const room = await getRoomStatus();
      const roomId = (room.roomId || '').trim();
      const roomTitle = (room.roomTitle || '').trim();
      const mode = bindBy || 'both';
      const { state: saved } = await updateState((st) => {
        const targetId = storeId || st.activeStoreId;
        const nextStores = st.stores.map((s) => {
          if (s.id !== targetId) return s;
          const roomIds = new Set(s.matchRules.roomIds || []);
          const titleKeywords = new Set(s.matchRules.titleKeywords || []);
          if ((mode === 'roomId' || mode === 'both') && roomId && roomId !== 'unknown') {
            roomIds.add(roomId);
          }
          if ((mode === 'title' || mode === 'both') && roomTitle) {
            titleKeywords.add(roomTitle);
          }
          return {
            ...s,
            matchRules: {
              ...s.matchRules,
              roomIds: [...roomIds],
              titleKeywords: [...titleKeywords],
            },
          };
        });
        return { ...st, stores: nextStores };
      });
      await pushStateToServerIfBridge(saved);
      sendResponse({ ok: true, state: saved });
      return;
    }

    if (type === 'STREAM_KEEPALIVE_CMD') {
      if (!activeLiveTabPort) {
        sendResponse({ ok: false, error: '当前未连接到抖音直播间标签页' });
        return;
      }
      try {
        activeLiveTabPort.postMessage({ type: 'STREAM_KEEPALIVE_CMD', payload });
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return;
    }

    if (type === 'SYNC_PULL_FROM_SERVER') {
      const state = await getState();
      const base = (state.serverUrl || 'http://127.0.0.1:3880').trim().replace(/\/+$/, '');
      try {
        const resp = await fetch(`${base}/api/state`);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const remote = (await resp.json()) as AssistantStateBundle;
        const merged: AssistantStateBundle = {
          ...remote,
          mode: state.mode,
          serverUrl: state.serverUrl,
        };
        await saveState(merged);
        sendResponse({ ok: true, state: merged });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : '无法连接本地工作台',
        });
      }
      return;
    }

    if (type === 'SYNC_PUSH_TO_SERVER') {
      const state = await getState();
      const base = (state.serverUrl || 'http://127.0.0.1:3880').trim().replace(/\/+$/, '');
      try {
        const resp = await fetch(`${base}/api/state`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(state),
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : '无法连接本地工作台',
        });
      }
      return;
    }

    if (type === 'SEND_PREFILLED_LIVE_TAB') {
      const reqText = String((payload as { text?: string } | undefined)?.text || '');
      const target = await resolvePreferredLiveTarget();
      if (target.tabId === null) {
        sendResponse({ ok: false, sent: false, message: '未找到在线直播间标签页' });
        return;
      }
      try {
        const res = (await chrome.tabs.sendMessage(target.tabId, {
          type: 'DOUYIN_SEND_PREFILLED',
          payload: { text: reqText },
        })) as { ok: boolean; sent: boolean; message: string } | undefined;
        if (res?.sent) {
          recordSubmittedWarmupText(reqText);
        }
        sendResponse(res || { ok: false, sent: false, message: '页面未响应发送指令' });
      } catch {
        sendResponse({ ok: false, sent: false, message: '页面连接已断开，请刷新直播间标签页' });
      }
      return;
    }

    if (type === 'FILL_LIVE_TAB') {
      const { text, onlyIfEmpty, commentId, source, replyToComment, commentAuthor, commentText } =
        (payload || {}) as {
          text: string;
          onlyIfEmpty?: boolean;
          commentId?: string;
          source?: string;
          replyToComment?: boolean;
          commentAuthor?: string;
          commentText?: string;
        };
      const result = await dispatchFillToLiveTab(text, Boolean(onlyIfEmpty), commentId, source, {
        replyToComment,
        commentAuthor,
        commentText,
      });
      if (result.ok) {
        if (source === 'warmup' || source === 'ai-warmup') {
          recordSubmittedWarmupText(text);
        }
        let rec: TopicRecord | null = null;
        if (commentId) {
          rec = await updateTopicRecord(commentId, { filledText: text, filledAt: Date.now() });
        }
        const st = await getState();
        const actionType = classifyFillActionType(source, commentId, st.roleMode);
        await recordExtKpiEvent({
          actionType,
          source,
          textPreview: (text || '').slice(0, 80),
          commentId,
          commentAuthor: rec?.author,
          commentText: rec?.text,
          responseLatencyMs: rec ? Math.max(100, Date.now() - rec.timestamp) : undefined,
        });
      }
      sendResponse(result);
      return;
    }

    if (type === 'SELECT_LIVE_COMMENT') {
      const { commentId, commentAuthor, commentText } = (payload || {}) as {
        commentId?: string;
        commentAuthor?: string;
        commentText?: string;
      };
      const res = await dispatchSelectCommentToLiveTab({
        commentId,
        commentAuthor,
        commentText,
      });
      sendResponse(res);
      return;
    }

    if (type === 'REFRESH_CONSOLE_DATA') {
      const target = await resolvePreferredLiveTarget();
      if (target.port) {
        try {
          target.port.postMessage({ type: 'DOUYIN_REFRESH_CONSOLE_DATA' });
          sendResponse({ ok: true });
          return;
        } catch {
          // ignore
        }
      }
      if (target.tabId !== null) {
        try {
          await chrome.tabs.sendMessage(target.tabId, { type: 'DOUYIN_REFRESH_CONSOLE_DATA' });
          sendResponse({ ok: true });
          return;
        } catch {
          // ignore
        }
      }
      sendResponse({ ok: false, error: '未连接到直播中控台页面' });
      return;
    }

    if (type === 'AUTO_EXPLAIN_COMMAND') {
      const liveControlTarget = await resolveLiveControlTarget();
      const target =
        liveControlTarget.tabId !== null
          ? liveControlTarget
          : await resolvePreferredLiveTarget();
      if (target.tabId === null) {
        sendResponse({ ok: false, error: '未找到已连接的直播中控台页签，请先刷新中控台页面' });
        return;
      }
      try {
        const res = (await chrome.tabs.sendMessage(target.tabId, {
          type: 'AUTO_EXPLAIN_COMMAND',
          payload,
        })) as { ok?: boolean; snapshot?: AutoExplainUiSnapshot; error?: string } | undefined;
        if (res?.snapshot) {
          latestAutoExplainSnapshot = res.snapshot;
          broadcastToUi({ type: 'AUTO_EXPLAIN_SNAPSHOT', payload: res.snapshot });
        }
        sendResponse(res || { ok: false, error: '中控台无响应' });
      } catch (err) {
        sendResponse({
          ok: false,
          error: `转发指令到中控台失败：${err instanceof Error ? err.message : String(err)}（请刷新中控台页面后重试）`,
        });
      }
      return;
    }

    if (type === 'GET_LIVE_AUTO_SNAPSHOT') {
      if (latestLiveAutoSnapshot) {
        sendResponse({ ok: true, snapshot: latestLiveAutoSnapshot });
        return;
      }
      const target = await resolveLiveControlTarget();
      if (target.tabId === null) {
        sendResponse({ ok: true, snapshot: null });
        return;
      }
      try {
        const res = (await chrome.tabs.sendMessage(target.tabId, {
          type: 'GET_LIVE_AUTO_SNAPSHOT',
        })) as { ok?: boolean; snapshot?: LiveAutoUiSnapshot; error?: string } | undefined;
        if (res?.snapshot) {
          liveAutoSnapshotByTab.set(target.tabId, res.snapshot);
          latestLiveAutoSnapshot = res.snapshot;
          broadcastToUi({ type: 'LIVE_AUTO_SNAPSHOT', payload: res.snapshot });
        }
        sendResponse({ ok: true, snapshot: res?.snapshot ?? null });
      } catch {
        sendResponse({ ok: true, snapshot: null });
      }
      return;
    }

    if (type === 'LIVE_AUTO_CMD') {
      const target = await resolveLiveControlTarget();
      if (target.tabId === null) {
        sendResponse({ ok: false, error: '未连接直播中控台页面' });
        return;
      }
      try {
        const res = (await chrome.tabs.sendMessage(target.tabId, {
          type: 'LIVE_AUTO_CMD',
          payload,
        })) as { ok?: boolean; snapshot?: LiveAutoUiSnapshot; error?: string } | undefined;
        if (res?.snapshot) {
          liveAutoSnapshotByTab.set(target.tabId, res.snapshot);
          latestLiveAutoSnapshot = res.snapshot;
          broadcastToUi({ type: 'LIVE_AUTO_SNAPSHOT', payload: res.snapshot });
        }
        sendResponse(res || { ok: false, error: '未连接直播中控台页面' });
      } catch {
        sendResponse({ ok: false, error: '未连接直播中控台页面' });
      }
      return;
    }

    if (type === 'SET_AUTO_KEEP_LATEST') {
      const enabled = Boolean((payload as { enabled?: boolean } | undefined)?.enabled);
      const target = await resolvePreferredLiveTarget();
      if (target.port) {
        try {
          target.port.postMessage({
            type: 'DOUYIN_SET_AUTO_KEEP_LATEST',
            payload: { enabled },
          });
          sendResponse({ ok: true });
          return;
        } catch {
          // ignore
        }
      }
      if (target.tabId !== null) {
        try {
          await chrome.tabs.sendMessage(target.tabId, {
            type: 'DOUYIN_SET_AUTO_KEEP_LATEST',
            payload: { enabled },
          });
          sendResponse({ ok: true });
          return;
        } catch {
          // ignore
        }
      }
      sendResponse({ ok: false, error: '未连接到直播中控台页面' });
      return;
    }

    if (type === 'SCAN_DOUYIN_YELLOW_CART') {
      const tabId = await resolveLiveDouyinTabId();
      if (tabId === null) {
        sendResponse({
          ok: false,
          count: 0,
          explaining: explainingSignalStore.fused,
          error: '未检测到已打开的 live.douyin.com 直播间标签页',
        });
        return;
      }
      try {
        const res = (await chrome.tabs.sendMessage(tabId, {
          type: 'DOUYIN_SCAN_YELLOW_CART',
        })) as
          | {
              ok?: boolean;
              count?: number;
              snapshot?: DouyinEcomSnapshot;
              error?: string;
            }
          | undefined;
        if (res?.snapshot) {
          const meta = liveTabMeta.get(tabId);
          await handleDouyinEcomSnapshot({
            roomId: meta?.roomId,
            roomTitle: meta?.roomTitle,
            ...res.snapshot,
          });
        }
        sendResponse({
          ok: Boolean(res?.ok),
          count: res?.count ?? 0,
          explaining: explainingSignalStore.fused,
          error: res?.error,
        });
      } catch (err) {
        sendResponse({
          ok: false,
          count: 0,
          explaining: explainingSignalStore.fused,
          error: err instanceof Error ? err.message : '扫描小黄车失败，请刷新直播间页面后重试',
        });
      }
      return;
    }

    if (type === 'WARMUP_TEXT_SUBMITTED') {
      recordSubmittedWarmupText((payload as { text?: string } | undefined)?.text);
      sendResponse({ ok: true });
      return;
    }

    if (type === 'MARK_TOPIC_FILLED') {
      const { commentId, text, source } = (payload || {}) as {
        commentId?: string;
        text: string;
        source?: string;
      };
      if (source === 'warmup' || source === 'ai-warmup') {
        recordSubmittedWarmupText(text);
      }
      let rec: TopicRecord | null = null;
      if (commentId) {
        rec = await updateTopicRecord(commentId, { filledText: text, filledAt: Date.now() });
      }
      const st = await getState();
      const actionType = classifyFillActionType(source, commentId, st.roleMode);
      await recordExtKpiEvent({
        actionType,
        source,
        textPreview: (text || '').slice(0, 80),
        commentId,
        commentAuthor: rec?.author,
        commentText: rec?.text,
        responseLatencyMs: rec ? Math.max(100, Date.now() - rec.timestamp) : undefined,
      });
      broadcastToUi({ type: 'INTERACTION_RESET', payload: { timestamp: Date.now() } });
      sendResponse({ ok: true });
      return;
    }

    if (type === 'LLM_TEST') {
      const res = await handleLlmTest(payload as LlmConfig | undefined);
      sendResponse(res);
      return;
    }

    if (type === 'LLM_CACHE_TEST') {
      const res = await handleLlmCacheTest();
      sendResponse(res);
      return;
    }

    if (type === 'LLM_DRAFT') {
      const draftInput = payload as
        | CommentItem
        | { comment: CommentItem; userContext?: UserContextTurn[] };
      const targetComment = 'comment' in draftInput ? draftInput.comment : draftInput;
      if (targetComment?.id) {
        autoAiQueue.cancel(targetComment.id);
      }
      const res = await handleLlmDraft(draftInput);
      sendResponse(res);
      return;
    }

    if (type === 'LLM_WARMUP') {
      const res = await handleLlmWarmup(
        (payload || {}) as {
          recentWarmups?: string[];
          recentViewerTopics?: string[];
          journeyMode?: boolean;
          targetLinkNo?: string;
          versionCount?: number;
        },
      );
      sendResponse(res);
      return;
    }

    if (type === 'LLM_VERIFY_FRAME') {
      const res = await handleLlmVerifyFrame(
        (payload || {}) as Parameters<typeof handleLlmVerifyFrame>[0],
      );
      sendResponse(res);
      return;
    }

    if (type === 'FETCH_IMAGE_DATA_URL') {
      const reqUrl = String((payload as { url?: string } | undefined)?.url || '');
      const res = await handleFetchImageDataUrl(reqUrl);
      sendResponse(res);
      return;
    }

    if (type === 'CLEAR_TOPICS') {
      await withTopicsLock(async () => {
        await chrome.storage.local.set({ [STORAGE_KEYS.topics]: [] });
      });
      sendResponse({ ok: true });
      return;
    }

    if (type === 'CLEAR_LOGS') {
      await chrome.storage.local.set({ [STORAGE_KEYS.logs]: [] });
      sendResponse({ ok: true });
      return;
    }

    if (type === 'AUDIO_RECORDING_GET_STATE') {
      const state = await audioRecordingController.ensureHydrated();
      sendResponse({ ok: true, state });
      return;
    }

    if (type === 'AUDIO_RECORDING_START') {
      const res = await audioRecordingController.start((payload || {}) as AudioRecordingStartParams);
      sendResponse(res);
      return;
    }

    if (type === 'AUDIO_RECORDING_STOP') {
      const data = (payload || {}) as {
        reason?: AudioRecordingStopReason;
        flushedChunk?: OffscreenAudioChunkPayload | null;
      };
      const res = await audioRecordingController.stop(
        data.reason || 'manual',
        undefined,
        data.flushedChunk,
      );
      sendResponse(res);
      return;
    }

    if (type === 'AUDIO_RECORDING_SET_MUTE') {
      const muted = Boolean((payload as { muted?: boolean } | undefined)?.muted);
      const state = await audioRecordingController.setMutedMonitor(muted);
      sendResponse({ ok: true, state });
      return;
    }

    if (type === 'AUDIO_RECORDING_QUOTA_SUMMARY') {
      const res = await audioRecordingController.getQuotaSummary();
      sendResponse(res);
      return;
    }

    if (type === 'OFFSCREEN_AUDIO_CHUNK') {
      void audioRecordingController.handleChunkFromOffscreen(payload as OffscreenAudioChunkPayload);
      sendResponse({ ok: true });
      return;
    }

    if (type === 'OFFSCREEN_AUDIO_LEVEL') {
      lastOffscreenAudioLevelAt = Date.now();
      void audioRecordingController.handleLevelFromOffscreen(payload as OffscreenAudioLevelPayload);
      sendResponse({ ok: true });
      return;
    }

    if (type === 'OFFSCREEN_AUTO_STOP') {
      const data = (payload || {}) as {
        reason?: AudioRecordingStopReason;
        flushedChunk?: OffscreenAudioChunkPayload | null;
      };
      await audioRecordingController.handleAutoStopFromOffscreen(
        data.reason || 'manual',
        data.flushedChunk,
      );
      sendResponse({ ok: true });
      return;
    }

    if (type === 'COMPASS_SCREEN_DATA') {
      await hydrateLiveDataState();
      const compassPayload = (payload || {}) as CompassBridgePayload;
      const liveControlMeta = [...liveTabMeta.values()].find((m) => m.pageMode === 'live_control');
      const fallbackRoomId =
        compassPayload.roomId ||
        liveControlMeta?.roomId ||
        liveMetricsCache?.roomId ||
        (await getRoomStatus()).roomId ||
        '';
      if (!fallbackRoomId) {
        sendResponse({ ok: false, error: 'missing roomId' });
        return;
      }
      const prevActiveRoomId = liveDataAggregator.getActiveRoomId();
      const data = liveDataAggregator.ingestCompassPayload(
        fallbackRoomId,
        compassPayload,
        sender.tab?.id,
      );
      if (shouldBroadcastRoomSnapshot(prevActiveRoomId, data.roomId)) {
        broadcastLiveAggregatedData(data);
      }
      const acceptedApiChannels =
        compassPayload.kind === 'traffic_channels' &&
        compassPayload.source !== 'dom' &&
        liveDataAggregator.hasApiCompassChannels(data.roomId);
      sendResponse({ ok: true, data, acceptedApiChannels });
      return;
    }

    if (type === 'QIANCHUAN_SCREEN_DATA') {
      await hydrateLiveDataState();
      const qcPayload = (payload || {}) as QianchuanBridgePayload;
      const liveControlMeta = [...liveTabMeta.values()].find((m) => m.pageMode === 'live_control');
      const fallbackRoomId =
        qcPayload.roomId ||
        liveControlMeta?.roomId ||
        liveMetricsCache?.roomId ||
        (await getRoomStatus()).roomId ||
        '';
      const prevActiveRoomId = liveDataAggregator.getActiveRoomId();
      const data = liveDataAggregator.ingestQianchuanPayload(
        fallbackRoomId,
        qcPayload,
        sender.tab?.id,
      );
      if (shouldBroadcastRoomSnapshot(prevActiveRoomId, data.roomId)) {
        broadcastLiveAggregatedData(data);
      }
      sendResponse({ ok: true, data });
      return;
    }

    if (type === 'GET_LIVE_AGGREGATED_DATA') {
      await hydrateLiveDataState();
      const reqRoomId = String((payload as { roomId?: string } | undefined)?.roomId || '').trim();
      const targetRoomId = await resolveActiveLiveDataRoomId(reqRoomId || undefined);
      if (targetRoomId && !liveDataAggregator.hasCompletedTier2Sync(targetRoomId)) {
        void runLiveDataRefresh(targetRoomId);
      }
      sendResponse({
        ok: true,
        data: liveDataAggregator.getSnapshot(targetRoomId || undefined),
      });
      return;
    }

    if (type === 'REFRESH_LIVE_AGGREGATED_DATA') {
      await hydrateLiveDataState();
      const req = (payload || {}) as { roomId?: string; aavid?: string };
      const data = await runLiveDataRefresh(req.roomId, req.aavid, { forceDiscoverAavid: true });
      sendResponse({ ok: true, data });
      return;
    }

    if (type === 'OPEN_LIVE_DATA_SCREEN') {
      await hydrateLiveDataState();
      const req = (payload || {}) as {
        target?: 'compass' | 'qianchuan';
        roomId?: string;
        aavid?: string;
      };
      const target = req.target === 'qianchuan' ? 'qianchuan' : req.target === 'compass' ? 'compass' : null;
      if (!target) {
        sendResponse({ ok: false, error: '缺少 target' });
        return;
      }
      const cleanRoomId = await resolveActiveLiveDataRoomId(req.roomId || undefined);
      if (!cleanRoomId) {
        sendResponse({
          ok: false,
          error: '尚未识别到真实直播间房号，请等待中控台加载完成或点击刷新',
        });
        return;
      }
      const state = await getState();
      const activeStore = state.stores.find((s) => s.id === state.activeStoreId);
      let aavid = String(
        req.aavid ||
          activeStore?.liveAutomationConfig?.dataPanel.qianchuanAavid ||
          state.liveAutomationConfig?.dataPanel.qianchuanAavid ||
          liveDataAggregator.getDetectedQianchuanInfo().aavid ||
          '',
      ).trim();
      if (!aavid && target === 'qianchuan') {
        aavid = await discoverQianchuanAavidFromTabs(cleanRoomId);
        if (!aavid) {
          const preferredNames = [
            activeStore?.name,
            liveMetricsCache?.roomTitle,
            liveProductsCache?.roomTitle,
          ].filter((name): name is string => Boolean(name && name.trim()));
          aavid =
            (await liveDataAggregator.discoverQianchuanAavid(
              cleanRoomId,
              preferredNames,
              fetch,
              8_000,
              true,
            )) || '';
        }
      }
      const url = buildLiveDataScreenUrl(target, cleanRoomId, aavid || undefined);
      const expectedHost =
        target === 'compass' ? 'compass.jinritemai.com' : 'qianchuan.jinritemai.com';
      const expectedPathPrefix = target === 'compass' ? '/screen/live/' : '/board-next';
      try {
        const existingTabs = await chrome.tabs.query({});
        const match = existingTabs.find((t) => {
          if (!t.url || typeof t.id !== 'number') return false;
          try {
            const parsed = new URL(t.url);
            if (parsed.hostname !== expectedHost) return false;
            if (!parsed.pathname.startsWith(expectedPathPrefix)) return false;
            const tabRoomId =
              parsed.searchParams.get('live_room_id') || parsed.searchParams.get('room_id') || '';
            return tabRoomId === cleanRoomId;
          } catch {
            return false;
          }
        });
        if (match && typeof match.id === 'number') {
          const connected = liveDataAggregator.isTabConnectedForRoom(
            target,
            cleanRoomId,
            match.id,
          );
          if (!connected) {
            await chrome.tabs.reload(match.id);
            sendResponse({
              ok: true,
              tabId: match.id,
              reused: true,
              reloaded: true,
              url: match.url || url,
            });
            return;
          }
          if (target === 'compass') {
            try {
              await chrome.tabs.sendMessage(match.id, { type: 'COMPASS_TRIGGER_REFRESH' });
            } catch {
              // Ignore if content script is temporarily unavailable
            }
          }
          sendResponse({
            ok: true,
            tabId: match.id,
            reused: true,
            reloaded: false,
            url: match.url || url,
          });
          return;
        }
        const created = await chrome.tabs.create({ url, active: false });
        sendResponse({ ok: true, tabId: created.id, reused: false, url });
        return;
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
        return;
      }
    }

    if (type === 'OPEN_SIDEPANEL') {
      try {
        const winId = sender.tab?.windowId;
        if (winId !== undefined) {
          await chrome.sidePanel.open({ windowId: winId });
          sendResponse({ ok: true });
          return;
        }
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
        return;
      }
      sendResponse({ ok: false, error: '无法获取当前窗口 ID' });
      return;
    }

    sendResponse({ ok: false, error: `Unknown message type: ${type}` });
    } catch (err) {
      try {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      } catch {
        // Response channel may already be closed
      }
    }
  })();

  return true;
});

void bootstrapPreconfiguredExtension();
