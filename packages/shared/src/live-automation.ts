import { normalizeText } from './matcher.js';
import { generateId } from './presets.js';
import type {
  AutoCommentGroup,
  AutoLuckyBagTemplateConfig,
  ExplainCarouselTemplateConfig,
  LiveAggregatedScreenData,
  LiveAutomationConfig,
  LiveAutomationLocalRuntime,
  LiveConsoleProductItem,
  LiveDataAlertConfig,
  LiveDataAlertItem,
  LiveDataMetricKey,
  LuckyBagActivityRaw,
  LuckyBagTemplateGroup,
} from './types.js';

export const MAX_SECONDARY_METRICS = 18;

export const LIVE_DATA_METRIC_META: Record<
  LiveDataMetricKey,
  {
    label: string;
    shortLabel: string;
    format: 'currency' | 'duration' | 'integer' | 'percent' | 'decimal2';
  }
> = {
  gmv: { label: '成交金额', shortLabel: '成交', format: 'currency' },
  user_pay_amt: { label: '用户支付金额', shortLabel: '支付金额', format: 'currency' },
  avg_watch_duration: { label: '人均观看时长', shortLabel: '人均停留', format: 'duration' },
  new_fans: { label: '新增粉丝数', shortLabel: '涨粉', format: 'integer' },
  pay_users: { label: '成交人数', shortLabel: '成交人数', format: 'integer' },
  gpm: { label: '千次观看成交金额', shortLabel: 'GPM', format: 'currency' },
  online_users: { label: '实时在线人数', shortLabel: '在线', format: 'integer' },
  watch_pay_rate: { label: '观看成交转化率', shortLabel: '观转率', format: 'percent' },
  click_pay_rate: { label: '商品点击转化率', shortLabel: '点转率', format: 'percent' },
  exposure_watch_rate: { label: '曝光观看率', shortLabel: '曝光率', format: 'percent' },
  qc_cost: { label: '千川消耗', shortLabel: '千川消耗', format: 'currency' },
  qc_roi_1h: { label: '1h净成交ROI', shortLabel: '1h ROI', format: 'decimal2' },
  qc_pay_amt_1h: { label: '1h净成交金额', shortLabel: '1h净成交', format: 'currency' },
  qc_order_cost: { label: '成交订单成本', shortLabel: '订单成本', format: 'currency' },
  refund_amt: { label: '退款金额', shortLabel: '退款', format: 'currency' },
  refund_rate: { label: '退款占比', shortLabel: '退款率', format: 'percent' },
  pay_items: { label: '成交件数', shortLabel: '件数', format: 'integer' },
  avg_order_value: { label: '客单价', shortLabel: '客单价', format: 'currency' },
  old_fans_pay_ratio: { label: '老粉成交占比', shortLabel: '老粉占比', format: 'percent' },
  coupon_pay_amt: { label: '消费券引导成交', shortLabel: '消费券', format: 'currency' },
  exposure_count: { label: '直播间曝光次数', shortLabel: '曝光次数', format: 'integer' },
  watch_count: { label: '累计观看人次', shortLabel: '观看人次', format: 'integer' },
  product_click_count: { label: '商品点击次数', shortLabel: '商品点击', format: 'integer' },
  watch_click_rate: { label: '观看商品点击率', shortLabel: '看点率', format: 'percent' },
  pay_orders: { label: '成交订单数', shortLabel: '成交单数', format: 'integer' },
};

export interface LiveDataMetricGroup {
  id: 'core_sales' | 'traffic_conversion' | 'qianchuan' | 'refund_audience';
  label: string;
  keys: LiveDataMetricKey[];
}

export const LIVE_DATA_METRIC_GROUPS: readonly LiveDataMetricGroup[] = [
  {
    id: 'core_sales',
    label: '核心成交',
    keys: [
      'gmv',
      'user_pay_amt',
      'pay_users',
      'pay_orders',
      'pay_items',
      'avg_order_value',
      'gpm',
      'coupon_pay_amt',
    ],
  },
  {
    id: 'traffic_conversion',
    label: '流量转化',
    keys: [
      'online_users',
      'exposure_count',
      'exposure_watch_rate',
      'watch_count',
      'avg_watch_duration',
      'product_click_count',
      'watch_click_rate',
      'click_pay_rate',
      'watch_pay_rate',
    ],
  },
  {
    id: 'qianchuan',
    label: '千川投放',
    keys: ['qc_cost', 'qc_roi_1h', 'qc_pay_amt_1h', 'qc_order_cost'],
  },
  {
    id: 'refund_audience',
    label: '退款与客群',
    keys: ['new_fans', 'old_fans_pay_ratio', 'refund_amt', 'refund_rate'],
  },
];

export const SECONDARY_METRIC_PRESETS: Record<
  'default6' | 'balanced12' | 'full18',
  readonly LiveDataMetricKey[]
> = {
  default6: [
    'avg_watch_duration',
    'new_fans',
    'pay_users',
    'gpm',
    'qc_cost',
    'qc_roi_1h',
  ],
  balanced12: [
    'avg_watch_duration',
    'new_fans',
    'pay_users',
    'gpm',
    'qc_cost',
    'qc_roi_1h',
    'online_users',
    'watch_pay_rate',
    'click_pay_rate',
    'exposure_watch_rate',
    'qc_pay_amt_1h',
    'avg_order_value',
  ],
  full18: [
    'avg_watch_duration',
    'new_fans',
    'pay_users',
    'pay_orders',
    'gpm',
    'online_users',
    'exposure_count',
    'exposure_watch_rate',
    'watch_count',
    'product_click_count',
    'watch_click_rate',
    'click_pay_rate',
    'watch_pay_rate',
    'qc_cost',
    'qc_roi_1h',
    'qc_pay_amt_1h',
    'qc_order_cost',
    'avg_order_value',
  ],
};

const VALID_METRIC_KEYS = new Set<string>(Object.keys(LIVE_DATA_METRIC_META));
const PLACEHOLDER_ROOM_IDS = new Set(['live-control', 'live_control', 'unknown', 'default']);

export function isPlaceholderRoomId(roomId?: string): boolean {
  const clean = String(roomId ?? '').trim().toLowerCase();
  if (!clean) return true;
  if (PLACEHOLDER_ROOM_IDS.has(clean)) return true;
  return clean.startsWith('live-control:') || clean.startsWith('live_control:');
}

const DEFAULT_SECONDARY_METRICS: Array<LiveDataMetricKey | null> = [
  'avg_watch_duration',
  'new_fans',
  'pay_users',
  'gpm',
  'qc_cost',
  'qc_roi_1h',
];

export const DEFAULT_LIVE_DATA_ALERT_CONFIG: LiveDataAlertConfig = {
  enabled: true,
  soundEnabled: false,
  minRoi1h: 0,
  minOnlineUsers: 0,
  minLuckyBagRemaining: 5,
  maxQcCostYuan: 0,
};

export const DEFAULT_LIVE_AUTOMATION_CONFIG: LiveAutomationConfig = {
  dataPanel: {
    primaryMetric: 'gmv',
    secondaryMetrics: [...DEFAULT_SECONDARY_METRICS],
    defaultDetailTab: 'traffic',
    autoRefreshEnabled: true,
    refreshIntervalSec: 30,
    alerts: { ...DEFAULT_LIVE_DATA_ALERT_CONFIG },
  },
  commentGroups: [],
  autoComment: {
    persistent: false,
    intervalSec: 60,
    cycleIntervalSec: 60,
    order: 'sequential',
    activeGroupId: '',
    autoPinIndices: [],
  },
  explainCarousel: {
    persistent: false,
    singleMode: 'periodic',
    intervalSec: 10,
    durationSec: 9,
    autoPromptBoard: false,
    autoSendSellingPoint: false,
    autoPinSellingPoint: false,
    multiEnabled: false,
    order: 'sequential',
    loopRestart: true,
    selectionMode: 'by_index',
    selectedProductIds: [],
    selectedIndices: [],
    interleaveWithAiExplain: true,
  },
  autoLuckyBag: {
    persistent: false,
    intervalSec: 3,
    mode: 'multi_loop',
    maxConcurrent: 2,
  },
};

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function clampDecimal2(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.min(max, Math.max(min, n));
  return Number(clamped.toFixed(2));
}

function isMetricKey(value: unknown): value is LiveDataMetricKey {
  return typeof value === 'string' && VALID_METRIC_KEYS.has(value);
}

function sanitizeCommentGroups(raw: unknown): AutoCommentGroup[] {
  if (!Array.isArray(raw)) return [];
  const seenIds = new Set<string>();
  const result: AutoCommentGroup[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const src = entry as Partial<AutoCommentGroup>;
    const items = Array.isArray(src.items)
      ? src.items.map((line) => String(line ?? '').trim()).filter((line) => line.length > 0)
      : [];
    const name = String(src.name ?? '').trim() || '未命名分组';
    let id = typeof src.id === 'string' && src.id.trim() ? src.id.trim() : generateId('cg');
    if (seenIds.has(id)) {
      id = generateId('cg');
    }
    seenIds.add(id);
    const updatedAt =
      typeof src.updatedAt === 'number' && Number.isFinite(src.updatedAt) && src.updatedAt >= 0
        ? src.updatedAt
        : Date.now();
    result.push({ id, name, items, updatedAt });
  }
  return result;
}

function sanitizeStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    const clean = String(item ?? '').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    result.push(clean);
  }
  return result;
}

function sanitizePositiveIntList(raw: unknown, sortAscending: boolean): number[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<number>();
  const result: number[] = [];
  for (const item of raw) {
    const n = Number(item);
    if (!Number.isInteger(n) || n < 1 || seen.has(n)) continue;
    seen.add(n);
    result.push(n);
  }
  return sortAscending ? result.sort((a, b) => a - b) : result;
}

export function createDefaultLiveAutomationConfig(): LiveAutomationConfig {
  return {
    dataPanel: {
      ...DEFAULT_LIVE_AUTOMATION_CONFIG.dataPanel,
      secondaryMetrics: [...DEFAULT_LIVE_AUTOMATION_CONFIG.dataPanel.secondaryMetrics],
      alerts: { ...DEFAULT_LIVE_DATA_ALERT_CONFIG },
    },
    commentGroups: [],
    autoComment: {
      ...DEFAULT_LIVE_AUTOMATION_CONFIG.autoComment,
      autoPinIndices: [],
    },
    explainCarousel: {
      ...DEFAULT_LIVE_AUTOMATION_CONFIG.explainCarousel,
      selectedProductIds: [],
      selectedIndices: [],
    },
    autoLuckyBag: {
      ...DEFAULT_LIVE_AUTOMATION_CONFIG.autoLuckyBag,
    },
  };
}

export function normalizeLiveAutomationConfig(
  raw?: Partial<LiveAutomationConfig> | null,
): LiveAutomationConfig {
  const defaults = createDefaultLiveAutomationConfig();
  if (!raw || typeof raw !== 'object') return defaults;

  const rawData = raw.dataPanel;
  let secondaryMetrics: Array<LiveDataMetricKey | null>;
  if (!Array.isArray(rawData?.secondaryMetrics)) {
    secondaryMetrics = [...defaults.dataPanel.secondaryMetrics];
  } else {
    const rawList = rawData.secondaryMetrics;
    const preserveNullSlots = rawList.length <= 6 && rawList.some((entry) => entry === null);
    const seen = new Set<LiveDataMetricKey>();
    secondaryMetrics = [];
    for (const candidate of rawList) {
      if (secondaryMetrics.length >= MAX_SECONDARY_METRICS) break;
      if (candidate === null) {
        if (preserveNullSlots) secondaryMetrics.push(null);
        continue;
      }
      if (isMetricKey(candidate)) {
        if (seen.has(candidate)) {
          if (preserveNullSlots) secondaryMetrics.push(null);
          continue;
        }
        seen.add(candidate);
        secondaryMetrics.push(candidate);
      } else if (preserveNullSlots) {
        secondaryMetrics.push(null);
      }
    }
  }
  const qianchuanAavid =
    typeof rawData?.qianchuanAavid === 'string' && rawData.qianchuanAavid.trim()
      ? rawData.qianchuanAavid.trim()
      : undefined;

  const commentGroups = sanitizeCommentGroups(raw.commentGroups);
  const rawComment = raw.autoComment;
  const activeGroupId =
    typeof rawComment?.activeGroupId === 'string' &&
    commentGroups.some((g) => g.id === rawComment.activeGroupId)
      ? rawComment.activeGroupId
      : commentGroups[0]?.id || '';

  const rawExplain = raw.explainCarousel;
  const rawBag = raw.autoLuckyBag;
  const rawAlerts = rawData?.alerts;
  const defaultAlerts = defaults.dataPanel.alerts ?? DEFAULT_LIVE_DATA_ALERT_CONFIG;

  return {
    dataPanel: {
      primaryMetric: isMetricKey(rawData?.primaryMetric)
        ? rawData.primaryMetric
        : defaults.dataPanel.primaryMetric,
      secondaryMetrics,
      defaultDetailTab:
        rawData?.defaultDetailTab === 'traffic' ||
        rawData?.defaultDetailTab === 'sales' ||
        rawData?.defaultDetailTab === 'qianchuan'
          ? rawData.defaultDetailTab
          : defaults.dataPanel.defaultDetailTab,
      ...(qianchuanAavid ? { qianchuanAavid } : {}),
      autoRefreshEnabled: rawData?.autoRefreshEnabled !== false,
      refreshIntervalSec: clampInt(
        rawData?.refreshIntervalSec,
        3,
        120,
        defaults.dataPanel.refreshIntervalSec,
      ),
      alerts: {
        enabled: rawAlerts?.enabled !== false,
        soundEnabled: Boolean(rawAlerts?.soundEnabled),
        minRoi1h: clampDecimal2(rawAlerts?.minRoi1h, 0, 100, defaultAlerts.minRoi1h),
        minOnlineUsers: clampInt(rawAlerts?.minOnlineUsers, 0, 100000, defaultAlerts.minOnlineUsers),
        minLuckyBagRemaining: clampInt(
          rawAlerts?.minLuckyBagRemaining,
          0,
          500,
          defaultAlerts.minLuckyBagRemaining,
        ),
        maxQcCostYuan: clampDecimal2(
          rawAlerts?.maxQcCostYuan,
          0,
          1000000,
          defaultAlerts.maxQcCostYuan,
        ),
      },
    },
    commentGroups,
    autoComment: {
      persistent: Boolean(rawComment?.persistent),
      intervalSec: clampInt(rawComment?.intervalSec, 5, 600, defaults.autoComment.intervalSec),
      cycleIntervalSec: clampInt(
        rawComment?.cycleIntervalSec,
        5,
        1800,
        defaults.autoComment.cycleIntervalSec,
      ),
      order: rawComment?.order === 'random' ? 'random' : 'sequential',
      activeGroupId,
      autoPinIndices: sanitizePositiveIntList(rawComment?.autoPinIndices, true),
    },
    explainCarousel: {
      persistent: Boolean(rawExplain?.persistent),
      singleMode: rawExplain?.singleMode === 'continuous' ? 'continuous' : 'periodic',
      intervalSec: clampInt(
        rawExplain?.intervalSec,
        3,
        300,
        defaults.explainCarousel.intervalSec,
      ),
      durationSec: clampInt(
        rawExplain?.durationSec,
        3,
        300,
        defaults.explainCarousel.durationSec,
      ),
      autoPromptBoard: Boolean(rawExplain?.autoPromptBoard),
      autoSendSellingPoint: Boolean(rawExplain?.autoSendSellingPoint),
      autoPinSellingPoint: Boolean(rawExplain?.autoPinSellingPoint),
      multiEnabled: Boolean(rawExplain?.multiEnabled),
      order: rawExplain?.order === 'random' ? 'random' : 'sequential',
      loopRestart:
        typeof rawExplain?.loopRestart === 'boolean'
          ? rawExplain.loopRestart
          : defaults.explainCarousel.loopRestart,
      selectionMode: rawExplain?.selectionMode === 'by_product' ? 'by_product' : 'by_index',
      selectedProductIds: sanitizeStringList(rawExplain?.selectedProductIds),
      selectedIndices: sanitizePositiveIntList(rawExplain?.selectedIndices, false),
      interleaveWithAiExplain: rawExplain?.interleaveWithAiExplain !== false,
    },
    autoLuckyBag: {
      persistent: Boolean(rawBag?.persistent),
      intervalSec: clampInt(rawBag?.intervalSec, 1, 120, defaults.autoLuckyBag.intervalSec),
      mode:
        rawBag?.mode === 'single_loop' ||
        rawBag?.mode === 'multi_loop' ||
        rawBag?.mode === 'list_loop'
          ? rawBag.mode
          : defaults.autoLuckyBag.mode,
      maxConcurrent: clampInt(rawBag?.maxConcurrent, 1, 2, defaults.autoLuckyBag.maxConcurrent),
    },
  };
}

export function createDefaultLiveAutomationLocalRuntime(): LiveAutomationLocalRuntime {
  return {
    defaultConsoleTab: 'workspace',
    running: {
      autoComment: false,
      explainCarousel: false,
      autoLuckyBag: false,
    },
    lastRoomId: '',
    sessionOverrides: {
      selectedLuckyBagTemplateKeys: [],
      commentCursor: 0,
      carouselCursor: 0,
    },
    luckyBagCopyLogs: [],
  };
}

export function normalizeLiveAutomationLocalRuntime(
  raw?: Partial<LiveAutomationLocalRuntime> | null,
): LiveAutomationLocalRuntime {
  const defaults = createDefaultLiveAutomationLocalRuntime();
  if (!raw || typeof raw !== 'object') return defaults;

  const defaultConsoleTab =
    raw.defaultConsoleTab === 'data' ||
    raw.defaultConsoleTab === 'automation' ||
    raw.defaultConsoleTab === 'workspace'
      ? raw.defaultConsoleTab
      : defaults.defaultConsoleTab;

  const rawOverride = raw.localCommentGroupsOverride;
  const localCommentGroupsOverride =
    rawOverride &&
    typeof rawOverride === 'object' &&
    typeof rawOverride.baseCloudVersion === 'number' &&
    Number.isFinite(rawOverride.baseCloudVersion) &&
    rawOverride.baseCloudVersion >= 0 &&
    Array.isArray(rawOverride.groups)
      ? {
          baseCloudVersion: Math.floor(rawOverride.baseCloudVersion),
          groups: sanitizeCommentGroups(rawOverride.groups),
        }
      : undefined;

  const rawSession = raw.sessionOverrides;
  const singleExplainProductId =
    typeof rawSession?.singleExplainProductId === 'string' &&
    rawSession.singleExplainProductId.trim()
      ? rawSession.singleExplainProductId.trim()
      : undefined;
  const singleExplainLinkIndex =
    typeof rawSession?.singleExplainLinkIndex === 'number' &&
    Number.isInteger(rawSession.singleExplainLinkIndex) &&
    rawSession.singleExplainLinkIndex >= 1
      ? rawSession.singleExplainLinkIndex
      : undefined;

  const luckyBagCopyLogs: LiveAutomationLocalRuntime['luckyBagCopyLogs'] = Array.isArray(
    raw.luckyBagCopyLogs,
  )
    ? raw.luckyBagCopyLogs
        .filter((entry): entry is LiveAutomationLocalRuntime['luckyBagCopyLogs'][number] =>
          Boolean(entry && typeof entry === 'object'),
        )
        .slice(0, 50)
        .map((entry) => ({
          id: typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : generateId('baglog'),
          timestamp:
            typeof entry.timestamp === 'number' && Number.isFinite(entry.timestamp)
              ? entry.timestamp
              : Date.now(),
          prizeName: String(entry.prizeName ?? '').trim(),
          requestedCount: clampInt(entry.requestedCount, 0, 1000, 0),
          succeededCount: clampInt(entry.succeededCount, 0, 1000, 0),
          failedCount: clampInt(entry.failedCount, 0, 1000, 0),
          status:
            entry.status === 'aborted' || entry.status === 'failed' ? entry.status : 'done',
        }))
    : [];

  return {
    defaultConsoleTab,
    running: {
      autoComment: Boolean(raw.running?.autoComment),
      explainCarousel: Boolean(raw.running?.explainCarousel),
      autoLuckyBag: Boolean(raw.running?.autoLuckyBag),
    },
    lastRoomId: typeof raw.lastRoomId === 'string' ? raw.lastRoomId.trim() : '',
    ...(localCommentGroupsOverride ? { localCommentGroupsOverride } : {}),
    sessionOverrides: {
      ...(singleExplainProductId ? { singleExplainProductId } : {}),
      ...(singleExplainLinkIndex !== undefined ? { singleExplainLinkIndex } : {}),
      selectedLuckyBagTemplateKeys: sanitizeStringList(rawSession?.selectedLuckyBagTemplateKeys),
      commentCursor: clampInt(rawSession?.commentCursor, 0, Number.MAX_SAFE_INTEGER, 0),
      carouselCursor: clampInt(rawSession?.carouselCursor, 0, Number.MAX_SAFE_INTEGER, 0),
    },
    luckyBagCopyLogs,
  };
}

export function applyRoomSessionTransition(
  runtime: LiveAutomationLocalRuntime,
  config: LiveAutomationConfig,
  nextRoomId: string,
): { runtime: LiveAutomationLocalRuntime; changed: boolean } {
  const cleanNext = String(nextRoomId ?? '').trim();
  if (isPlaceholderRoomId(cleanNext) || cleanNext === runtime.lastRoomId) {
    return { runtime, changed: false };
  }

  if (!runtime.lastRoomId || isPlaceholderRoomId(runtime.lastRoomId)) {
    return {
      runtime: {
        ...runtime,
        lastRoomId: cleanNext,
      },
      changed: true,
    };
  }

  return {
    runtime: {
      ...runtime,
      lastRoomId: cleanNext,
      running: {
        autoComment: config.autoComment.persistent ? runtime.running.autoComment : false,
        explainCarousel: config.explainCarousel.persistent ? runtime.running.explainCarousel : false,
        autoLuckyBag: config.autoLuckyBag.persistent ? runtime.running.autoLuckyBag : false,
      },
      sessionOverrides: {
        selectedLuckyBagTemplateKeys: [],
        commentCursor: 0,
        carouselCursor: 0,
      },
    },
    changed: true,
  };
}

function normalizeGroupName(name: string): string {
  return String(name ?? '').trim().toLowerCase();
}

function sameGroupContent(a: AutoCommentGroup, b: AutoCommentGroup): boolean {
  return (
    a.name.trim() === b.name.trim() &&
    a.items.length === b.items.length &&
    a.items.every((item, i) => item === b.items[i])
  );
}

export function reconcileLocalRuntimeWithCloudPush(
  runtime: LiveAutomationLocalRuntime,
  incomingCloudVersion: number,
  pushMode: 'merge' | 'overwrite',
  includesLiveAutomation: boolean,
  incomingCloudGroups?: readonly AutoCommentGroup[],
  prevCloudGroups?: readonly AutoCommentGroup[],
): {
  runtime: LiveAutomationLocalRuntime;
  clearedLocalGroupsOverride: boolean;
  mergedLocalGroupsOverride: boolean;
} {
  if (!includesLiveAutomation || !runtime.localCommentGroupsOverride) {
    return {
      runtime,
      clearedLocalGroupsOverride: false,
      mergedLocalGroupsOverride: false,
    };
  }

  if (pushMode === 'overwrite') {
    if (runtime.localCommentGroupsOverride.baseCloudVersion <= incomingCloudVersion) {
      const { localCommentGroupsOverride: _removed, ...rest } = runtime;
      return {
        runtime: {
          ...rest,
          running: { ...runtime.running },
          sessionOverrides: {
            ...runtime.sessionOverrides,
            selectedLuckyBagTemplateKeys: [...runtime.sessionOverrides.selectedLuckyBagTemplateKeys],
          },
        },
        clearedLocalGroupsOverride: true,
        mergedLocalGroupsOverride: false,
      };
    }
    return {
      runtime,
      clearedLocalGroupsOverride: false,
      mergedLocalGroupsOverride: false,
    };
  }

  if (!Array.isArray(incomingCloudGroups) || incomingCloudGroups.length === 0) {
    return {
      runtime,
      clearedLocalGroupsOverride: false,
      mergedLocalGroupsOverride: false,
    };
  }

  if (!(runtime.localCommentGroupsOverride.baseCloudVersion < incomingCloudVersion)) {
    return {
      runtime,
      clearedLocalGroupsOverride: false,
      mergedLocalGroupsOverride: false,
    };
  }

  const nextLocalGroups: AutoCommentGroup[] = runtime.localCommentGroupsOverride.groups.map(
    (g) => ({
      ...g,
      items: [...g.items],
    }),
  );
  let anyGroupMerged = false;

  for (const cloudGroup of incomingCloudGroups) {
    const cloudNameNorm = normalizeGroupName(cloudGroup.name);
    if (Array.isArray(prevCloudGroups)) {
      const prevMatch =
        prevCloudGroups.find((g) => g.id === cloudGroup.id) ||
        (cloudNameNorm
          ? prevCloudGroups.find((g) => normalizeGroupName(g.name) === cloudNameNorm)
          : undefined);
      if (prevMatch && sameGroupContent(prevMatch, cloudGroup)) {
        continue;
      }
    }

    let matchedIdx = nextLocalGroups.findIndex((g) => g.id === cloudGroup.id);
    if (matchedIdx === -1 && cloudNameNorm) {
      matchedIdx = nextLocalGroups.findIndex(
        (g) => normalizeGroupName(g.name) === cloudNameNorm,
      );
    }

    if (matchedIdx !== -1) {
      const existing = nextLocalGroups[matchedIdx];
      const idCollisionElsewhere = nextLocalGroups.some(
        (g, idx) => idx !== matchedIdx && g.id === cloudGroup.id,
      );
      nextLocalGroups[matchedIdx] = {
        ...cloudGroup,
        id: idCollisionElsewhere ? existing.id : cloudGroup.id,
        items: [...cloudGroup.items],
      };
    } else {
      nextLocalGroups.push({
        ...cloudGroup,
        items: [...cloudGroup.items],
      });
    }
    anyGroupMerged = true;
  }

  if (!anyGroupMerged) {
    return {
      runtime,
      clearedLocalGroupsOverride: false,
      mergedLocalGroupsOverride: false,
    };
  }

  return {
    runtime: {
      ...runtime,
      running: { ...runtime.running },
      sessionOverrides: {
        ...runtime.sessionOverrides,
        selectedLuckyBagTemplateKeys: [...runtime.sessionOverrides.selectedLuckyBagTemplateKeys],
      },
      localCommentGroupsOverride: {
        baseCloudVersion: incomingCloudVersion,
        groups: nextLocalGroups,
      },
    },
    clearedLocalGroupsOverride: false,
    mergedLocalGroupsOverride: true,
  };
}

export function resolveEffectiveCommentGroups(
  config: LiveAutomationConfig,
  runtime: LiveAutomationLocalRuntime,
): { groups: AutoCommentGroup[]; isLocalOverride: boolean } {
  if (runtime.localCommentGroupsOverride && Array.isArray(runtime.localCommentGroupsOverride.groups)) {
    return {
      groups: runtime.localCommentGroupsOverride.groups,
      isLocalOverride: true,
    };
  }
  return {
    groups: config.commentGroups,
    isLocalOverride: false,
  };
}

export function buildCommentSendOrder(
  itemCount: number,
  order: 'sequential' | 'random',
  rng: () => number = Math.random,
): number[] {
  const count = Math.max(0, Math.floor(itemCount));
  if (count === 0) return [];
  const indices = Array.from({ length: count }, (_, i) => i);
  if (order !== 'random') return indices;
  for (let i = indices.length - 1; i > 0; i -= 1) {
    const sample = Math.min(0.999999999, Math.max(0, rng()));
    const j = Math.floor(sample * (i + 1));
    [indices[i], indices[j]] = [indices[j], indices[i]];
  }
  return indices;
}

export function resolveExplainCarouselTargets(
  config: ExplainCarouselTemplateConfig,
  products: LiveConsoleProductItem[],
): LiveConsoleProductItem[] {
  if (!Array.isArray(products) || products.length === 0) return [];

  if (config.selectionMode === 'by_product') {
    const byProductId = new Map<string, LiveConsoleProductItem>();
    for (const product of products) {
      if (product.productId && !byProductId.has(product.productId)) {
        byProductId.set(product.productId, product);
      }
    }
    const seen = new Set<string>();
    const targets: LiveConsoleProductItem[] = [];
    for (const rawId of config.selectedProductIds || []) {
      const id = String(rawId ?? '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const matched = byProductId.get(id);
      if (matched) targets.push(matched);
    }
    return targets;
  }

  const byLinkIndex = new Map<number, LiveConsoleProductItem>();
  for (const product of products) {
    if (product.linkIndex > 0 && !byLinkIndex.has(product.linkIndex)) {
      byLinkIndex.set(product.linkIndex, product);
    }
  }
  const seen = new Set<number>();
  const targets: LiveConsoleProductItem[] = [];
  for (const rawIdx of config.selectedIndices || []) {
    const idx = Number(rawIdx);
    if (!Number.isInteger(idx) || idx < 1 || seen.has(idx)) continue;
    seen.add(idx);
    const matched = byLinkIndex.get(idx);
    if (matched) targets.push(matched);
  }
  return targets;
}

export function buildLuckyBagTemplateKey(
  raw: Pick<
    LuckyBagActivityRaw,
    'prizeName' | 'conditionText' | 'drawDurationMin' | 'prizeValueYuan' | 'prizeCount'
  >,
): string {
  const prize = normalizeText(String(raw.prizeName ?? ''));
  const condition = normalizeText(String(raw.conditionText ?? ''));
  const duration = Number.isFinite(raw.drawDurationMin) ? Math.round(raw.drawDurationMin) : 0;
  const value = Number.isFinite(raw.prizeValueYuan)
    ? Number(raw.prizeValueYuan.toFixed(2))
    : 0;
  const count = Number.isFinite(raw.prizeCount) ? Math.round(raw.prizeCount) : 0;
  return `${prize}|${condition}|${duration}|${value}|${count}`;
}

export function groupLuckyBagsByTemplate(
  pending: LuckyBagActivityRaw[],
  running: LuckyBagActivityRaw[],
): LuckyBagTemplateGroup[] {
  const map = new Map<string, LuckyBagTemplateGroup>();

  const ensureGroup = (item: LuckyBagActivityRaw): LuckyBagTemplateGroup => {
    const key = buildLuckyBagTemplateKey(item);
    let group = map.get(key);
    if (!group) {
      group = {
        templateKey: key,
        prizeName: item.prizeName,
        prizeImageUrl: item.prizeImageUrl,
        conditionText: item.conditionText,
        drawDurationMin: item.drawDurationMin,
        drawTimeText: item.drawTimeText,
        prizeValueYuan: item.prizeValueYuan,
        prizeCount: item.prizeCount,
        remainingCount: 0,
        runningCount: 0,
        pendingActivityIds: [],
        runningActivityIds: [],
        sampleActivityId: item.activityId,
      };
      map.set(key, group);
    } else if (!group.prizeImageUrl && item.prizeImageUrl) {
      group.prizeImageUrl = item.prizeImageUrl;
    }
    return group;
  };

  for (const item of pending) {
    const group = ensureGroup(item);
    group.pendingActivityIds.push(item.activityId);
    group.remainingCount += 1;
    if (!group.sampleActivityId) group.sampleActivityId = item.activityId;
  }

  for (const item of running) {
    const group = ensureGroup(item);
    group.runningActivityIds.push(item.activityId);
    group.runningCount += 1;
    if (
      typeof item.countdownSec === 'number' &&
      Number.isFinite(item.countdownSec) &&
      (group.nearestCountdownSec === undefined || item.countdownSec < group.nearestCountdownSec)
    ) {
      group.nearestCountdownSec = item.countdownSec;
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    if (a.runningCount > 0 !== b.runningCount > 0) {
      return a.runningCount > 0 ? -1 : 1;
    }
    if (b.remainingCount !== a.remainingCount) {
      return b.remainingCount - a.remainingCount;
    }
    return a.prizeName.localeCompare(b.prizeName, 'zh-CN');
  });
}

export function selectNextLuckyBagToLaunch(params: {
  mode: AutoLuckyBagTemplateConfig['mode'];
  maxConcurrent: number;
  pending: LuckyBagActivityRaw[];
  running: LuckyBagActivityRaw[];
  selectedTemplateKeys: string[];
  inFlightActivityIds: Set<string>;
}): { activity: LuckyBagActivityRaw | null; exhausted: boolean; reason: string } {
  const targetConcurrency =
    params.mode === 'multi_loop' ? clampInt(params.maxConcurrent, 1, 2, 2) : 1;

  const activeIds = new Set<string>();
  const activeCountByTemplate = new Map<string, number>();
  const pendingById = new Map<string, LuckyBagActivityRaw>();
  for (const item of params.pending) {
    pendingById.set(item.activityId, item);
  }

  for (const item of params.running) {
    activeIds.add(item.activityId);
    const key = buildLuckyBagTemplateKey(item);
    activeCountByTemplate.set(key, (activeCountByTemplate.get(key) || 0) + 1);
  }
  for (const id of params.inFlightActivityIds) {
    if (activeIds.has(id)) continue;
    activeIds.add(id);
    const pendingMatch = pendingById.get(id);
    if (pendingMatch) {
      const key = buildLuckyBagTemplateKey(pendingMatch);
      activeCountByTemplate.set(key, (activeCountByTemplate.get(key) || 0) + 1);
    }
  }

  if (activeIds.size >= targetConcurrency) {
    return {
      activity: null,
      exhausted: false,
      reason: `当前已有 ${activeIds.size} 个福袋在投或发放中，已达并发上限 ${targetConcurrency}`,
    };
  }

  const validTemplateKeys = new Set<string>();
  for (const item of params.pending) {
    validTemplateKeys.add(buildLuckyBagTemplateKey(item));
  }
  for (const item of params.running) {
    validTemplateKeys.add(buildLuckyBagTemplateKey(item));
  }

  const rawSelectedList = sanitizeStringList(params.selectedTemplateKeys);
  const selectedList =
    params.mode === 'list_loop'
      ? rawSelectedList.filter((key) => validTemplateKeys.has(key))
      : rawSelectedList;
  const selectedSet = new Set(selectedList);
  if (params.mode !== 'list_loop' && selectedList.length === 0) {
    return {
      activity: null,
      exhausted: true,
      reason: '未勾选待循环发放的福袋模板',
    };
  }

  const matchingPending = params.pending.filter((item) => {
    if (params.running.some((r) => r.activityId === item.activityId)) return false;
    if (selectedSet.size > 0 && !selectedSet.has(buildLuckyBagTemplateKey(item))) return false;
    return true;
  });

  if (matchingPending.length === 0) {
    return {
      activity: null,
      exhausted: true,
      reason: '所选模板待开始福袋已用尽',
    };
  }

  const available = matchingPending.filter((item) => !params.inFlightActivityIds.has(item.activityId));
  if (available.length === 0) {
    return {
      activity: null,
      exhausted: false,
      reason: '剩余候选福袋正在发放中',
    };
  }

  if (params.mode === 'multi_loop' && selectedList.length > 1) {
    const orderByTemplate = new Map<string, number>();
    selectedList.forEach((key, idx) => orderByTemplate.set(key, idx));

    let chosen = available[0];
    let chosenKey = buildLuckyBagTemplateKey(chosen);
    let chosenActive = activeCountByTemplate.get(chosenKey) || 0;
    let chosenOrder = orderByTemplate.get(chosenKey) ?? Number.MAX_SAFE_INTEGER;

    for (let i = 1; i < available.length; i += 1) {
      const candidate = available[i];
      const key = buildLuckyBagTemplateKey(candidate);
      const active = activeCountByTemplate.get(key) || 0;
      const order = orderByTemplate.get(key) ?? Number.MAX_SAFE_INTEGER;
      if (active < chosenActive || (active === chosenActive && order < chosenOrder)) {
        chosen = candidate;
        chosenKey = key;
        chosenActive = active;
        chosenOrder = order;
      }
    }

    return {
      activity: chosen,
      exhausted: false,
      reason: `优先补投模板「${chosen.prizeName}」`,
    };
  }

  return {
    activity: available[0],
    exhausted: false,
    reason: `准备发放「${available[0].prizeName}」`,
  };
}

export function formatLiveDataMetricValue(
  key: LiveDataMetricKey,
  value: number | null | undefined,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '--';
  }
  const format = LIVE_DATA_METRIC_META[key].format;
  switch (format) {
    case 'currency': {
      const isWhole = Number.isInteger(value);
      return `¥${value.toLocaleString('zh-CN', {
        minimumFractionDigits: isWhole ? 0 : 2,
        maximumFractionDigits: 2,
      })}`;
    }
    case 'duration': {
      const totalSec = Math.max(0, Math.round(value));
      if (totalSec < 60) return `${totalSec}秒`;
      const hours = Math.floor(totalSec / 3600);
      const minutes = Math.floor((totalSec % 3600) / 60);
      const seconds = totalSec % 60;
      if (hours > 0) return `${hours}小时${minutes}分${seconds}秒`;
      return `${minutes}分${seconds}秒`;
    }
    case 'integer':
      return Math.round(value).toLocaleString('zh-CN');
    case 'percent':
      return `${value.toFixed(2)}%`;
    case 'decimal2':
      return value.toFixed(2);
  }
}

export function evaluateLiveDataAlerts(params: {
  data: LiveAggregatedScreenData | null;
  luckyBagRemaining?: number | null;
  config?: LiveDataAlertConfig | null;
}): LiveDataAlertItem[] {
  const config = params.config;
  if (!config?.enabled) return [];

  const alerts: LiveDataAlertItem[] = [];
  const metrics = params.data?.metrics;
  const liveStatus = String(params.data?.liveStatus ?? '').trim();
  const isOffAir =
    liveStatus === '已下播' || liveStatus === '未开播' || liveStatus === '已结束';

  if (
    config.minRoi1h > 0 &&
    !isOffAir &&
    metrics &&
    typeof metrics.qc_roi_1h === 'number' &&
    Number.isFinite(metrics.qc_roi_1h) &&
    typeof metrics.qc_cost === 'number' &&
    Number.isFinite(metrics.qc_cost) &&
    metrics.qc_cost > 0 &&
    metrics.qc_roi_1h < config.minRoi1h
  ) {
    alerts.push({
      id: 'low_roi',
      severity: 'danger',
      title: '1h ROI 低于预警线',
      detail: `当前 ${metrics.qc_roi_1h.toFixed(2)} < 预警 ${config.minRoi1h.toFixed(2)}`,
    });
  }

  if (
    config.minOnlineUsers > 0 &&
    !isOffAir &&
    metrics &&
    typeof metrics.online_users === 'number' &&
    Number.isFinite(metrics.online_users) &&
    metrics.online_users < config.minOnlineUsers
  ) {
    const online = Math.round(metrics.online_users);
    const min = Math.round(config.minOnlineUsers);
    alerts.push({
      id: 'low_online',
      severity: 'warning',
      title: '实时在线人数偏低',
      detail: `当前 ${online}人 < 预警 ${min}人`,
    });
  }

  if (
    config.minLuckyBagRemaining > 0 &&
    !isOffAir &&
    typeof params.luckyBagRemaining === 'number' &&
    Number.isFinite(params.luckyBagRemaining) &&
    params.luckyBagRemaining >= 0 &&
    params.luckyBagRemaining < config.minLuckyBagRemaining
  ) {
    const rem = Math.round(params.luckyBagRemaining);
    const min = Math.round(config.minLuckyBagRemaining);
    alerts.push({
      id: 'low_lucky_bag',
      severity: rem === 0 ? 'danger' : 'warning',
      title: '待发福袋库存告急',
      detail: `剩余 ${rem} 个 < 预警 ${min} 个`,
    });
  }

  if (
    config.maxQcCostYuan > 0 &&
    metrics &&
    typeof metrics.qc_cost === 'number' &&
    Number.isFinite(metrics.qc_cost) &&
    metrics.qc_cost >= config.maxQcCostYuan
  ) {
    alerts.push({
      id: 'high_qc_cost',
      severity: 'warning',
      title: '千川消耗触达上限',
      detail: `当前 ¥${metrics.qc_cost.toFixed(0)} ≥ 预警 ¥${config.maxQcCostYuan.toFixed(0)}`,
    });
  }

  return alerts;
}

export interface LuckyBagTemplateDiffInfo {
  peerTemplateKey: string;
  diffIndices: number[];
  diffCount: number;
  summary: string;
}

function computeConditionCharDiff(
  charsA: string[],
  charsB: string[],
): { diffIndicesA: number[]; diffIndicesB: number[]; diffCount: number } {
  if (charsA.length === charsB.length) {
    const diffIndices: number[] = [];
    for (let i = 0; i < charsA.length; i += 1) {
      if (charsA[i] !== charsB[i]) {
        diffIndices.push(i);
      }
    }
    return {
      diffIndicesA: diffIndices,
      diffIndicesB: [...diffIndices],
      diffCount: diffIndices.length,
    };
  }

  const minLen = Math.min(charsA.length, charsB.length);
  let prefix = 0;
  while (prefix < minLen && charsA[prefix] === charsB[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    charsA[charsA.length - 1 - suffix] === charsB[charsB.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const diffIndicesA: number[] = [];
  for (let i = prefix; i < charsA.length - suffix; i += 1) {
    diffIndicesA.push(i);
  }
  const diffIndicesB: number[] = [];
  for (let i = prefix; i < charsB.length - suffix; i += 1) {
    diffIndicesB.push(i);
  }

  return {
    diffIndicesA,
    diffIndicesB,
    diffCount: Math.max(diffIndicesA.length, diffIndicesB.length),
  };
}

export function findSimilarLuckyBagTemplateDiffs(
  groups: LuckyBagTemplateGroup[],
): Record<string, LuckyBagTemplateDiffInfo> {
  const byPrize = new Map<string, LuckyBagTemplateGroup[]>();
  for (const group of groups) {
    const prizeKey = normalizeText(String(group.prizeName ?? ''));
    if (!prizeKey) continue;
    const bucket = byPrize.get(prizeKey);
    if (bucket) {
      bucket.push(group);
    } else {
      byPrize.set(prizeKey, [group]);
    }
  }

  const result: Record<string, LuckyBagTemplateDiffInfo> = {};

  for (const bucket of byPrize.values()) {
    if (bucket.length < 2) continue;
    for (let i = 0; i < bucket.length; i += 1) {
      const a = bucket[i];
      const charsA = Array.from(String(a.conditionText ?? ''));
      if (charsA.length < 6) continue;

      for (let j = i + 1; j < bucket.length; j += 1) {
        const b = bucket[j];
        if (a.templateKey === b.templateKey) continue;
        const charsB = Array.from(String(b.conditionText ?? ''));
        if (charsB.length < 6) continue;
        if (Math.abs(charsA.length - charsB.length) > 2) continue;

        const { diffIndicesA, diffIndicesB, diffCount } = computeConditionCharDiff(charsA, charsB);
        if (diffCount < 1 || diffCount > 4) continue;

        const summary = `与同奖品另一组口令仅差 ${diffCount} 字（疑似错字）`;
        const prevA = result[a.templateKey];
        if (!prevA || diffCount < prevA.diffCount) {
          result[a.templateKey] = {
            peerTemplateKey: b.templateKey,
            diffIndices: diffIndicesA,
            diffCount,
            summary,
          };
        }
        const prevB = result[b.templateKey];
        if (!prevB || diffCount < prevB.diffCount) {
          result[b.templateKey] = {
            peerTemplateKey: a.templateKey,
            diffIndices: diffIndicesB,
            diffCount,
            summary,
          };
        }
      }
    }
  }

  return result;
}
