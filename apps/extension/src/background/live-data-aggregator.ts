import {
  isPlaceholderRoomId,
  normalizeLiveAutomationLocalRuntime,
  normalizeText,
  reconcileLocalRuntimeWithCloudPush,
  type AssistantStateBundle,
  type AutoCommentGroup,
  type ConfigBundleImportMode,
  type ConfigBundlePackage,
  type ConfigBundleSectionKey,
  type LiveAggregatedScreenData,
  type LiveAutomationLocalRuntime,
  type LiveConsoleMetricsSnapshot,
  type LiveConsoleProductItem,
  type LiveDataMetricKey,
  type LiveDataOnlinePoint,
  type LiveDataQianchuanFunnel,
  type LiveDataQianchuanTrendPoint,
  type LiveDataTrafficChannel,
} from '@douyin-assistant/shared';

export const QC_STAT_TEMPLATES_STORAGE_KEY = 'jjzl_qc_stat_templates_v1';
export const QC_META_STORAGE_KEY = 'jjzl_qc_meta_v1';
export const LIVE_DATA_ROOMS_SESSION_STORAGE_KEY = 'jjzl_live_data_rooms_session_v1';
export const LIVE_AUTOMATION_RUNTIME_STORAGE_KEY = 'jjzl_live_automation_runtime_v1';
export const LIVE_DATA_DNR_RULE_COMPASS_ID = 2001;
export const LIVE_DATA_DNR_RULE_QIANCHUAN_ID = 2002;

const MAX_TREND_POINTS = 240;
const MAX_QC_TREND_POINTS = 120;
const MAX_CACHED_ANCHOR_ROOMS = 50;
const MAX_QIANCHUAN_ATTEMPTED_ROOMS = 50;
const MAX_AAVID_DISCOVERY_PROBES = 5;
const AAVID_DISCOVERY_FAILURE_COOLDOWN_MS = 60_000;
const MAX_PERSISTED_SESSION_ROOMS = 10;
const SESSION_SNAPSHOT_TTL_MS = 12 * 3600_000;
const SESSION_PERSIST_DEBOUNCE_MS = 250;
const QC_DIRECT_REQ_FROMS = [
  'commonMetricCard',
  'sourceChannel',
  'funnelModule',
  'totalTrend',
] as const;
const CHANNEL_COLORS = ['#7c5cff', '#3b82f6', '#10b981', '#f59e0b', '#ec4899', '#06b6d4', '#8b5cf6'];

const COMPASS_METRIC_MAP: Record<string, LiveDataMetricKey> = {
  pay_amt: 'user_pay_amt',
  pay_amt_all: 'gmv',
  total_pay_amt: 'gmv',
  live_pay_amt: 'gmv',
  watch_pay_ucnt_ratio: 'watch_pay_rate',
  click_pay_ucnt_ratio: 'click_pay_rate',
  product_click_pay_ucnt_ratio: 'click_pay_rate',
  show_watch_ucnt_ratio: 'exposure_watch_rate',
  watch_cnt_show_ratio: 'exposure_watch_rate',
  exposure_watch_ratio: 'exposure_watch_rate',
  avg_watch_duration: 'avg_watch_duration',
  live_follow_ucnt: 'new_fans',
  follow_anchor_ucnt: 'new_fans',
  incr_fans_cnt: 'new_fans',
  new_fans_cnt: 'new_fans',
  pay_ucnt: 'pay_users',
  gpm: 'gpm',
  live_gpm: 'gpm',
  live_online_ucnt: 'online_users',
  online_user_cnt: 'online_users',
  current_cnt: 'online_users',
  stat_cost: 'qc_cost',
  real_refund_amt: 'refund_amt',
  real_refund_amt_ratio: 'refund_rate',
  pay_combo_cnt: 'pay_items',
  pay_cnt: 'pay_items',
  old_fans_pay_ucnt_ratio: 'old_fans_pay_ratio',
  pay_fans_ratio: 'old_fans_pay_ratio',
  use_coupon_pay_amt: 'coupon_pay_amt',
  product_click_to_pay_rate: 'click_pay_rate',
  live_show_cnt: 'exposure_count',
  live_show_ucnt: 'exposure_count',
};

const QC_ENTRANCE_NAME_FALLBACK: Record<string, string> = {
  '1': '直播推荐',
  '2': '关注tab',
  '3': '搜索',
  '4': '商城',
  '5': '短视频引流',
  '6': '主页',
  '7': '千川付费',
  '8': '其他',
};

export interface CompassBridgePayload {
  kind:
    | 'core_data'
    | 'basic_base_info'
    | 'blend_trend_v3'
    | 'live_base_info'
    | 'product'
    | 'traffic_channels'
    | 'unknown';
  source?: 'api' | 'dom';
  url?: string;
  roomId?: string;
  data: unknown;
  capturedAt?: number;
}

export interface QianchuanBridgePayload {
  reqFrom: string;
  url?: string;
  aavid?: string;
  roomId?: string;
  requestBody?: unknown;
  data: unknown;
  capturedAt?: number;
}

interface StoredQcTemplate {
  body: Record<string, unknown>;
  capturedRoomId?: string;
  capturedAavid?: string;
  capturedAt: number;
}

interface RoomAggregateState {
  roomId: string;
  roomTitle?: string;
  anchorNickname?: string;
  liveStatus?: string;
  liveStartTime?: string;
  liveControlMetrics: Partial<Record<LiveDataMetricKey, number>>;
  qianchuanFunnelMetrics: Partial<Record<LiveDataMetricKey, number>>;
  qianchuanMetrics: Partial<Record<LiveDataMetricKey, number>>;
  compassFlowMetrics: Partial<Record<LiveDataMetricKey, number>>;
  compassBasicMetrics: Partial<Record<LiveDataMetricKey, number>>;
  compassMetrics: Partial<Record<LiveDataMetricKey, number>>;
  compassWatchUcnt?: number;
  compassBasicWatchUcnt?: number;
  liveControlPayUsersExact?: boolean;
  qcPayUsersExact?: boolean;
  qcSourceTotalGmv?: number;
  onlineTrend: LiveDataOnlinePoint[];
  qianchuanTrend: LiveDataQianchuanTrendPoint[];
  compassChannels: LiveDataTrafficChannel[];
  compassChannelsSource: 'api' | 'dom' | 'none';
  qianchuanChannels: LiveDataTrafficChannel[];
  qianchuanFunnel?: LiveDataQianchuanFunnel;
  sources: LiveAggregatedScreenData['sources'];
  compassTabId?: number;
  qianchuanTabId?: number;
  lastError?: string;
  updatedAt: number;
}

interface PersistedSessionSnapshotsPayload {
  activeRoomId: string;
  detectedQianchuanAavid?: string;
  rooms: Array<Omit<RoomAggregateState, 'compassTabId' | 'qianchuanTabId'>>;
  savedAt: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function round2(value: number): number {
  return Number(value.toFixed(2));
}

function toFiniteNumber(raw: unknown): number | undefined {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : undefined;
  }
  if (typeof raw === 'string') {
    const cleaned = raw.trim().replace(/[,¥￥元%\s]/g, '');
    if (!cleaned) return undefined;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function inferUnitFromRawString(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.includes('%')) return '%';
  if (/[¥￥元]/.test(trimmed)) return '元';
  return '';
}

function parseCompassTypedValue(raw: unknown): { num: number; unit: string } | null {
  if (isRecord(raw) && 'value' in raw) {
    const inferredUnit = inferUnitFromRawString(raw.value);
    const num = toFiniteNumber(raw.value);
    if (num === undefined) return null;
    const explicitUnit = typeof raw.unit === 'string' ? raw.unit.trim().toLowerCase() : '';
    return { num, unit: inferredUnit || explicitUnit };
  }
  const inferredUnit = inferUnitFromRawString(raw);
  const num = toFiniteNumber(raw);
  if (num === undefined) return null;
  return { num, unit: inferredUnit };
}

function convertCompassValue(metricKey: LiveDataMetricKey, raw: unknown): number | undefined {
  const parsed = parseCompassTypedValue(raw);
  if (!parsed) return undefined;
  const { num, unit } = parsed;

  if (unit === 'price' || unit === 'fen') {
    return round2(num / 100);
  }
  if (unit === 'ratio' || unit === 'rate') {
    return round2(num * 100);
  }
  if (unit === 'time' || unit === 'second' || unit === 'seconds') {
    return Math.round(num);
  }
  if (unit === 'yuan' || unit === '元' || unit === 'percent' || unit === 'pct' || unit === '%') {
    return round2(num);
  }

  // Fallback by semantic metric when API omits explicit `unit`
  if (
    metricKey === 'gmv' ||
    metricKey === 'user_pay_amt' ||
    metricKey === 'gpm' ||
    metricKey === 'qc_cost' ||
    metricKey === 'refund_amt' ||
    metricKey === 'coupon_pay_amt'
  ) {
    return round2(num / 100);
  }
  if (
    metricKey === 'watch_pay_rate' ||
    metricKey === 'click_pay_rate' ||
    metricKey === 'exposure_watch_rate' ||
    metricKey === 'refund_rate' ||
    metricKey === 'old_fans_pay_ratio'
  ) {
    return num > 0 && num <= 1 ? round2(num * 100) : round2(num);
  }
  if (metricKey === 'avg_watch_duration') {
    return Math.round(num);
  }
  return Math.round(num * 100) / 100;
}

function formatTrendLabel(tsMs: number): string {
  const date = new Date(tsMs);
  if (Number.isNaN(date.getTime())) return '';
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function extractTrendLabelFromHorizontal(horizontal: unknown, tsMs: number): string {
  if (typeof horizontal === 'string') {
    const match = horizontal.match(/\b(\d{1,2}:\d{2})(?::\d{2})?\b/);
    if (match?.[1]) {
      const [hh, mm] = match[1].split(':');
      return `${hh.padStart(2, '0')}:${mm}`;
    }
  }
  return formatTrendLabel(tsMs);
}

function normalizeTimestampMs(raw: unknown, fallbackMs: number): number {
  const num = toFiniteNumber(raw);
  if (num === undefined || num <= 0) return fallbackMs;
  return num < 1e12 ? Math.round(num * 1000) : Math.round(num);
}

function normalizeRatioValue(raw: unknown): number | undefined {
  const parsed = parseCompassTypedValue(raw);
  if (!parsed) return undefined;
  if (parsed.unit === 'nan') {
    return 0;
  }
  if (parsed.unit === 'percent' || parsed.unit === 'pct' || parsed.unit === '%') {
    return round2(Math.max(0, parsed.num));
  }
  if (parsed.num > 0 && parsed.num <= 1) {
    return round2(parsed.num * 100);
  }
  return round2(Math.max(0, parsed.num));
}

function normalizeRatiosTo100(values: number[]): number[] {
  const clean = values.map((v) => (Number.isFinite(v) && v > 0 ? v : 0));
  const total = clean.reduce((sum, v) => sum + v, 0);
  if (total <= 0) return clean.map(() => 0);

  const rounded = clean.map((v) => round2((v / total) * 100));
  const diff = round2(100 - rounded.reduce((sum, v) => sum + v, 0));
  if (diff !== 0) {
    let adjustIdx = -1;
    let maxVal = -1;
    for (let i = 0; i < clean.length; i += 1) {
      if (clean[i] > maxVal) {
        maxVal = clean[i];
        adjustIdx = i;
      }
    }
    if (adjustIdx >= 0) {
      rounded[adjustIdx] = round2(Math.max(0, rounded[adjustIdx] + diff));
    }
  }
  return rounded;
}

function extractQcNumber(obj: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    if (!(key in obj)) continue;
    const raw = obj[key];
    if (isRecord(raw)) {
      const fromVal = toFiniteNumber(raw.Value ?? raw.value);
      if (fromVal !== undefined) return fromVal;
      const fromStr = toFiniteNumber(raw.ValueStr ?? raw.value_str ?? raw.label);
      if (fromStr !== undefined) return fromStr;
    } else {
      const direct = toFiniteNumber(raw);
      if (direct !== undefined) return direct;
    }
  }
  return undefined;
}

function extractQcString(obj: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    if (!(key in obj)) continue;
    const raw = obj[key];
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
    if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
    if (isRecord(raw)) {
      for (const field of ['ValueStr', 'value_str', 'label', 'name', 'Value', 'value']) {
        const inner = raw[field];
        if (typeof inner === 'string' && inner.trim()) return inner.trim();
        if (typeof inner === 'number' && Number.isFinite(inner)) return String(inner);
      }
    }
  }
  return undefined;
}

function extractQcId(obj: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    if (!(key in obj)) continue;
    const raw = obj[key];
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
    if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
    if (isRecord(raw)) {
      for (const field of ['Value', 'value', 'ValueStr', 'value_str']) {
        const inner = raw[field];
        if (typeof inner === 'string' && inner.trim()) return inner.trim();
        if (typeof inner === 'number' && Number.isFinite(inner)) return String(inner);
      }
    }
  }
  return undefined;
}

function extractAnchorIdFromBody(body: unknown): string | undefined {
  if (!isRecord(body)) return undefined;
  if (typeof body.anchor_id === 'string' && body.anchor_id.trim()) {
    return body.anchor_id.trim();
  }
  if (typeof body.anchor_id === 'number' && Number.isFinite(body.anchor_id)) {
    return String(body.anchor_id);
  }
  const filters = isRecord(body.Filters) ? body.Filters : undefined;
  const conditions = Array.isArray(filters?.Conditions) ? filters.Conditions : [];
  for (const cond of conditions) {
    if (!isRecord(cond)) continue;
    const field = typeof cond.Field === 'string' ? cond.Field.trim() : '';
    if (!/^(?:anchor_id|room_with_anchor_id)$/i.test(field)) continue;
    if (Array.isArray(cond.Values) && cond.Values[0] !== undefined && cond.Values[0] !== null) {
      const val = String(cond.Values[0]).trim();
      if (val && val !== '0' && val !== '-1') return val;
    }
  }
  return undefined;
}

function formatLocalYmd(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatLocalDateTime(date: Date = new Date()): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${formatLocalYmd(date)} ${hh}:${mm}:${ss}`;
}

function normalizeLiveStartTime(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const dtMatch = trimmed.match(
      /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/,
    );
    if (dtMatch) {
      const [, y, mo, d, hh, mi, ss = '00'] = dtMatch;
      return `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')} ${hh.padStart(2, '0')}:${mi}:${ss}`;
    }
    const asNum = Number(trimmed);
    if (Number.isFinite(asNum) && asNum >= 1e9) {
      const ts = normalizeTimestampMs(asNum, 0);
      if (ts > 0) return formatLocalDateTime(new Date(ts));
    }
    return undefined;
  }
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 1e9) {
    const ts = normalizeTimestampMs(raw, 0);
    if (ts > 0) return formatLocalDateTime(new Date(ts));
  }
  return undefined;
}

export function parseQc5MinTimestamp(
  rawDim: unknown,
  now: Date = new Date(),
): { ts: number; label: string } | null {
  const candidates: unknown[] = [];
  if (isRecord(rawDim)) {
    candidates.push(rawDim.Value, rawDim.value, rawDim.ValueStr, rawDim.value_str, rawDim.label);
  } else {
    candidates.push(rawDim);
  }

  let explicitLabel = '';
  for (const c of candidates) {
    if (typeof c === 'string') {
      const m = c.trim().match(/\b(\d{1,2}):(\d{2})(?::\d{2})?\b/);
      if (m) {
        explicitLabel = `${m[1].padStart(2, '0')}:${m[2]}`;
        break;
      }
    }
  }

  for (const c of candidates) {
    if (typeof c === 'string') {
      const trimmed = c.trim();
      if (!trimmed) continue;
      const dtMatch = trimmed.match(
        /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/,
      );
      if (dtMatch) {
        const [, y, mo, d, hh, mi, ss = '0'] = dtMatch;
        const ts = new Date(
          Number(y),
          Number(mo) - 1,
          Number(d),
          Number(hh),
          Number(mi),
          Number(ss),
        ).getTime();
        if (Number.isFinite(ts) && ts > 0) {
          return { ts, label: `${hh.padStart(2, '0')}:${mi}` };
        }
      }
      if (/^\d{9,13}$/.test(trimmed)) {
        const ts = normalizeTimestampMs(Number(trimmed), 0);
        if (ts > 0) {
          return { ts, label: explicitLabel || formatTrendLabel(ts) };
        }
      }
    } else if (typeof c === 'number' && Number.isFinite(c) && c >= 1e9) {
      const ts = normalizeTimestampMs(c, 0);
      if (ts > 0) {
        return { ts, label: explicitLabel || formatTrendLabel(ts) };
      }
    }
  }

  if (explicitLabel) {
    const [hh, mi] = explicitLabel.split(':').map(Number);
    let ts = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mi, 0).getTime();
    if (ts > now.getTime() + 10 * 60_000) {
      ts -= 86_400_000;
    }
    return { ts, label: explicitLabel };
  }

  return null;
}

function buildDefaultQianchuanInitBody(
  roomId: string,
  aavid: string,
  now: Date = new Date(),
): Record<string, unknown> {
  const ymd = formatLocalYmd(now);
  return {
    DataSetKey: 'board_room_detail',
    Metrics: ['stat_cost'],
    Dimensions: ['room_status', 'room_with_anchor_id', 'room_with_anchor_name'],
    StartTime: `${ymd} 00:00:00`,
    EndTime: `${ymd} 23:59:59`,
    Filters: {
      ConditionRelationshipType: 1,
      Conditions: [
        { Field: 'time_filter', Operator: 7, Values: ['2'] },
        { Field: 'room_id', Operator: 7, Values: [roomId] },
        { Field: 'advertiser_id', Operator: 7, Values: [aavid] },
      ],
    },
    PageParams: { Offset: 0, Limit: 1 },
  };
}

function buildDefaultQianchuanStatBody(
  reqFrom: (typeof QC_DIRECT_REQ_FROMS)[number],
  roomId: string,
  aavid: string,
  anchorId?: string,
  liveStartTime?: string,
  now: Date = new Date(),
): Record<string, unknown> {
  if (reqFrom === 'totalTrend') {
    return {
      DataSetKey: 'board_roi2_total_trend_next',
      StartTime: liveStartTime || `${formatLocalYmd(now)} 00:00:00`,
      EndTime: formatLocalDateTime(now),
      Metrics: [
        'total_order_settle_amount_realtime_for_roi2_1h',
        'real_total_prepay_and_pay_settle_realtime_overall_roi2_1h',
      ],
      Dimensions: ['stat_time_5_minute'],
      PageParams: { Offset: 0, Limit: -1 },
      Filters: {
        ConditionRelationshipType: 1,
        Conditions: [
          { Field: 'advertiser_id', Operator: 7, Values: [aavid] },
          { Field: 'room_id', Operator: 7, Values: [roomId] },
        ],
      },
      OrderBy: [{ Field: 'stat_time_5_minute', Type: 1 }],
    };
  }

  if (reqFrom === 'commonMetricCard') {
    const conditions: Array<{ Field: string; Operator: number; Values: string[] }> = [
      { Field: 'advertiser_id', Operator: 7, Values: [aavid] },
      { Field: 'room_id', Operator: 7, Values: [roomId] },
    ];
    if (anchorId) {
      conditions.push({ Field: 'anchor_id', Operator: 7, Values: [anchorId] });
    }
    return {
      DataSetKey: 'board_roi2_overview_conf_next',
      Metrics: [
        'total_pay_order_count_realtime_for_roi2',
        'total_live_pay_order_gpm_realtime_for_roi2',
        'live_watch_to_pay_rate_for_roi2',
        'total_cost_per_pay_order_realtime_for_roi2',
        'room_pack_online_user_count',
        'total_show_to_watch_rate_for_roi2',
        'live_watch_ucount_for_roi2',
        'stat_cost_for_overall_roi2',
        'total_prepay_and_pay_settle_realtime_overall_roi2_1h',
        'total_order_settle_amount_realtime_for_overall_roi2_1h',
      ],
      Dimensions: [],
      PageParams: { Offset: 0, Limit: -1 },
      Filters: {
        ConditionRelationshipType: 1,
        Conditions: conditions,
      },
    };
  }

  if (reqFrom === 'sourceChannel') {
    const conditions: Array<{ Field: string; Operator: number; Values: string[] }> = [
      { Field: 'advertiser_id', Operator: 7, Values: [aavid] },
    ];
    if (anchorId) {
      conditions.push({ Field: 'anchor_id', Operator: 7, Values: [anchorId] });
    }
    conditions.push(
      { Field: 'room_id', Operator: 7, Values: [roomId] },
      { Field: 'ignore_zero_dimension_with_fill_dimension', Operator: 7, Values: ['on'] },
    );
    return {
      DataSetKey: 'board_roi2_source',
      Dimensions: ['combined_first_compass_entrance_code'],
      Metrics: ['total_live_watch_cnt_for_roi2', 'total_live_pay_amt_for_roi2'],
      PageParams: { Offset: 0, Limit: -1 },
      Filters: {
        ConditionRelationshipType: 1,
        Conditions: conditions,
      },
    };
  }

  const conditions: Array<{ Field: string; Operator: number; Values: string[] }> = [
    { Field: 'advertiser_id', Operator: 7, Values: [aavid] },
    { Field: 'room_id', Operator: 7, Values: [roomId] },
  ];
  if (anchorId) {
    conditions.push({ Field: 'anchor_id', Operator: 7, Values: [anchorId] });
  }
  return {
    DataSetKey: 'board_roi2_funnel_core',
    Dimensions: [],
    Metrics: [
      'live_show_count_for_roi2',
      'total_show_to_watch_rate_for_roi2',
      'live_watch_count_for_roi2',
      'total_watch_to_product_click_rate_for_roi2',
      'total_watch_to_pay_rate_realtime_for_roi2',
      'live_product_click_count_for_roi2',
      'total_product_click_to_pay_rate_realtime_for_roi2',
      'total_pay_order_count_for_roi2',
    ],
    PageParams: { Offset: 0, Limit: -1 },
    Filters: {
      ConditionRelationshipType: 1,
      Conditions: conditions,
    },
  };
}

const OPTIONAL_COMPASS_EXTENDED_INDEXES = new Set([
  'real_refund_amt',
  'real_refund_amt_ratio',
  'old_fans_pay_ucnt_ratio',
  'watch_ucnt',
  'live_show_cnt',
]);

function isOptionalCompassExtendedCoreUrl(url?: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url, 'https://compass.jinritemai.com');
    const selected = (parsed.searchParams.get('index_selected') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return (
      selected.length > 0 && selected.every((key) => OPTIONAL_COMPASS_EXTENDED_INDEXES.has(key))
    );
  } catch {
    return false;
  }
}

function hasApiError(raw: unknown): string | null {
  if (!isRecord(raw)) return null;
  if ('st' in raw) {
    const st = raw.st;
    if (st !== 0 && st !== '0' && st !== undefined && st !== null) {
      const msg = typeof raw.msg === 'string' ? raw.msg : typeof raw.message === 'string' ? raw.message : '';
      return msg ? `${String(st)}: ${msg}` : String(st);
    }
  }
  if ('code' in raw) {
    const code = raw.code;
    if (code !== 0 && code !== '0' && code !== undefined && code !== null) {
      const msg =
        typeof raw.message === 'string'
          ? raw.message
          : typeof raw.msg === 'string'
            ? raw.msg
            : '';
      return msg ? `${String(code)}: ${msg}` : String(code);
    }
  }
  if ('status_code' in raw) {
    const sc = raw.status_code;
    if (sc !== 0 && sc !== '0' && sc !== undefined && sc !== null) {
      return String(sc);
    }
  }
  return null;
}

function mapCompassLiveStatus(rawStatus: unknown): string | undefined {
  const num = toFiniteNumber(rawStatus);
  if (num === 2) return '直播中';
  if (num === 4 || num === 3) return '已下播';
  if (num === 1) return '未开播';
  if (typeof rawStatus === 'string' && rawStatus.trim()) return rawStatus.trim();
  return undefined;
}

function replaceTemplateIdentifiers(
  node: unknown,
  roomId: string,
  aavid: string,
  oldRoomId?: string,
  oldAavid?: string,
  anchorId?: string,
  oldAnchorId?: string,
): unknown {
  if (Array.isArray(node)) {
    return node.map((item) =>
      replaceTemplateIdentifiers(item, roomId, aavid, oldRoomId, oldAavid, anchorId, oldAnchorId),
    );
  }
  if (isRecord(node)) {
    const out: Record<string, unknown> = {};
    const fieldName = typeof node.Field === 'string' ? node.Field : '';
    const isRoomField = /room_id/i.test(fieldName);
    const isAavidField = /aavid|advertiser_id/i.test(fieldName);
    const isAnchorField = /^anchor_id$/i.test(fieldName);
    const isCrossRoomWithoutAnchor = Boolean(oldRoomId && roomId && oldRoomId !== roomId && !anchorId);

    for (const [k, v] of Object.entries(node)) {
      if (k === 'Conditions' && Array.isArray(v) && isCrossRoomWithoutAnchor) {
        out[k] = v
          .filter(
            (item) =>
              !(isRecord(item) && typeof item.Field === 'string' && /^anchor_id$/i.test(item.Field)),
          )
          .map((item) =>
            replaceTemplateIdentifiers(
              item,
              roomId,
              aavid,
              oldRoomId,
              oldAavid,
              anchorId,
              oldAnchorId,
            ),
          );
        continue;
      }
      if (k === 'Values' && Array.isArray(v)) {
        if (isRoomField && roomId) {
          out[k] = [roomId];
          continue;
        }
        if (isAavidField && aavid) {
          out[k] = [aavid];
          continue;
        }
        if (isAnchorField && anchorId) {
          out[k] = [anchorId];
          continue;
        }
      }
      if (/^(live_room_id|room_id|roomId)$/i.test(k) && roomId) {
        out[k] = roomId;
        continue;
      }
      if (/^(aavid|advertiser_id)$/i.test(k) && aavid) {
        out[k] = aavid;
        continue;
      }
      if (/^(anchor_id|anchorId)$/i.test(k) && anchorId) {
        out[k] = anchorId;
        continue;
      }
      out[k] = replaceTemplateIdentifiers(
        v,
        roomId,
        aavid,
        oldRoomId,
        oldAavid,
        anchorId,
        oldAnchorId,
      );
    }
    return out;
  }
  if (typeof node === 'string') {
    if (oldRoomId && roomId && node === oldRoomId) return roomId;
    if (oldAavid && aavid && node === oldAavid) return aavid;
    if (oldAnchorId && anchorId && node === oldAnchorId) return anchorId;
  }
  return node;
}

export interface QianchuanAccountCandidate {
  id: string;
  name?: string;
}

export interface RankedQianchuanAccountCandidate {
  id: string;
  name: string;
  matchRank: 0 | 1 | 2;
}

function normalizeAccountMatchName(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase().replace(/\s+/g, '') : '';
}

export function rankQianchuanAccountCandidates(
  accounts: ReadonlyArray<QianchuanAccountCandidate>,
  preferredNames?: ReadonlyArray<string | undefined | null>,
): RankedQianchuanAccountCandidate[] {
  const targets = Array.from(
    new Set((preferredNames || []).map((name) => normalizeAccountMatchName(name)).filter(Boolean)),
  );

  const seenIds = new Set<string>();
  const scored: Array<{
    id: string;
    name: string;
    matchRank: 0 | 1 | 2;
    lengthDelta: number;
    originalIndex: number;
  }> = [];

  for (let i = 0; i < accounts.length; i += 1) {
    const acc = accounts[i];
    if (!acc) continue;
    const id = String(acc.id ?? '').trim();
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);

    const name = String(acc.name ?? '').trim();
    const accNorm = normalizeAccountMatchName(name);
    let matchRank: 0 | 1 | 2 = 2;
    let lengthDelta = Number.MAX_SAFE_INTEGER;

    if (accNorm && targets.length > 0) {
      if (targets.includes(accNorm)) {
        matchRank = 0;
        lengthDelta = 0;
      } else {
        for (const targetNorm of targets) {
          if (accNorm.includes(targetNorm) || targetNorm.includes(accNorm)) {
            matchRank = 1;
            const delta = Math.abs(accNorm.length - targetNorm.length);
            if (delta < lengthDelta) {
              lengthDelta = delta;
            }
          }
        }
      }
    }

    scored.push({
      id,
      name,
      matchRank,
      lengthDelta,
      originalIndex: i,
    });
  }

  scored.sort((a, b) => {
    if (a.matchRank !== b.matchRank) return a.matchRank - b.matchRank;
    if (a.matchRank === 1 && a.lengthDelta !== b.lengthDelta) {
      return a.lengthDelta - b.lengthDelta;
    }
    return a.originalIndex - b.originalIndex;
  });

  return scored.map(({ id, name, matchRank }) => ({ id, name, matchRank }));
}

export function buildLiveDataScreenUrl(
  target: 'compass' | 'qianchuan',
  roomId: string,
  aavid?: string,
): string {
  const cleanRoomId = encodeURIComponent(String(roomId ?? '').trim());
  if (target === 'compass') {
    return `https://compass.jinritemai.com/screen/live/shop?live_room_id=${cleanRoomId}&source=dd#data`;
  }
  const cleanAavid = String(aavid ?? '').trim();
  const aavidQuery = cleanAavid ? `&aavid=${encodeURIComponent(cleanAavid)}` : '';
  return `https://qianchuan.jinritemai.com/board-next?live_room_id=${cleanRoomId}${aavidQuery}&ad_origin=1&fromScene=luopan`;
}

export function resolveCloudLiveAutomationTargetStoreIds(params: {
  prevState: Pick<AssistantStateBundle, 'activeStoreId' | 'stores'>;
  nextState: Pick<AssistantStateBundle, 'activeStoreId' | 'stores'>;
  bundle: ConfigBundlePackage;
  appliedSections: readonly ConfigBundleSectionKey[];
}): {
  includesLiveAutomation: boolean;
  targetStoreIds: Set<string>;
} {
  const targetStoreIds = new Set<string>();
  const applied = new Set(params.appliedSections);
  const hasStores = applied.has('stores') && Array.isArray(params.bundle.data?.stores);
  const hasLiveAutomation = applied.has('liveAutomation');

  if (hasStores) {
    const hasOtherScopedSections = params.appliedSections.some(
      (sec) => sec !== 'stores' && sec !== 'llmProviders',
    );
    if (hasOtherScopedSections && !hasLiveAutomation) {
      return { includesLiveAutomation: false, targetStoreIds };
    }

    for (const incStore of params.bundle.data.stores || []) {
      if (incStore.liveAutomationConfig === undefined) continue;
      const incNameNorm = normalizeText(incStore.name);
      if (incStore.id) targetStoreIds.add(incStore.id);
      const matchedPrev = params.prevState.stores.find(
        (s) => s.id === incStore.id || (incNameNorm && normalizeText(s.name) === incNameNorm),
      );
      if (matchedPrev?.id) targetStoreIds.add(matchedPrev.id);
      const matchedNext = params.nextState.stores.find(
        (s) => s.id === incStore.id || (incNameNorm && normalizeText(s.name) === incNameNorm),
      );
      if (matchedNext?.id) targetStoreIds.add(matchedNext.id);
    }

    return {
      includesLiveAutomation: targetStoreIds.size > 0,
      targetStoreIds,
    };
  }

  if (!hasLiveAutomation || !params.bundle.data?.liveAutomationConfig) {
    return { includesLiveAutomation: false, targetStoreIds };
  }

  const sourceNameNorm = params.bundle.sourceStoreName
    ? normalizeText(params.bundle.sourceStoreName)
    : '';
  const matchedStore =
    (params.bundle.data.activeStoreId &&
      params.prevState.stores.find((s) => s.id === params.bundle.data.activeStoreId)) ||
    (sourceNameNorm
      ? params.prevState.stores.find((s) => normalizeText(s.name) === sourceNameNorm)
      : undefined);
  const targetId = matchedStore?.id || params.prevState.activeStoreId;
  if (targetId) {
    targetStoreIds.add(targetId);
  }

  return {
    includesLiveAutomation: targetStoreIds.size > 0,
    targetStoreIds,
  };
}

export function preserveLocalAutomationOnCloudConfig(
  runtimeMap: Record<string, Partial<LiveAutomationLocalRuntime> | undefined> | undefined | null,
  incomingCloudVersion: number,
  pushMode: ConfigBundleImportMode,
  includesLiveAutomation: boolean,
  targetStoreIds?: ReadonlySet<string>,
  cloudGroupsByStoreId?: ReadonlyMap<string, readonly AutoCommentGroup[]>,
  prevCloudGroupsByStoreId?: ReadonlyMap<string, readonly AutoCommentGroup[]>,
): {
  nextRuntimeMap: Record<string, LiveAutomationLocalRuntime>;
  clearedStoreIds: string[];
  mergedStoreIds: string[];
} {
  const nextRuntimeMap: Record<string, LiveAutomationLocalRuntime> = {};
  const clearedStoreIds: string[] = [];
  const mergedStoreIds: string[] = [];
  if (!runtimeMap || typeof runtimeMap !== 'object') {
    return { nextRuntimeMap, clearedStoreIds, mergedStoreIds };
  }

  for (const [storeId, rawRuntime] of Object.entries(runtimeMap)) {
    const normalized = normalizeLiveAutomationLocalRuntime(rawRuntime);
    if (targetStoreIds && !targetStoreIds.has(storeId)) {
      nextRuntimeMap[storeId] = normalized;
      continue;
    }
    const reconciled = reconcileLocalRuntimeWithCloudPush(
      normalized,
      incomingCloudVersion,
      pushMode,
      includesLiveAutomation,
      cloudGroupsByStoreId?.get(storeId),
      prevCloudGroupsByStoreId?.get(storeId),
    );
    nextRuntimeMap[storeId] = reconciled.runtime;
    if (reconciled.clearedLocalGroupsOverride) {
      clearedStoreIds.push(storeId);
    }
    if (reconciled.mergedLocalGroupsOverride) {
      mergedStoreIds.push(storeId);
    }
  }

  return { nextRuntimeMap, clearedStoreIds, mergedStoreIds };
}

const CHANNEL_NAME_KEYS = [
  'name',
  'label',
  'entrance_name',
  'channel_name',
  'index_display',
  'title',
] as const;

const CHANNEL_METRIC_KEYS = [
  'watch_cnt',
  'traffic_cnt',
  'flow_cnt',
  'trafficCount',
  'watch_ucnt',
  'traffic_ratio',
  'watch_ratio',
  'flow_ratio',
  'trafficRatioPct',
  'gmv_ratio',
  'pay_amt_ratio',
  'pay_ratio',
  'gmvRatioPct',
  'pay_amt',
  'gmv',
  'pay_amt_all',
  'trade_amt',
  'gmvYuan',
  'children',
  'sub_channels',
  'sub_flow',
  'sub_channel',
  'sub_list',
  'second_list',
  'detail_list',
] as const;

function hasChannelMetricFields(entry: Record<string, unknown>): boolean {
  return CHANNEL_METRIC_KEYS.some((key) => key in entry && entry[key] !== undefined && entry[key] !== null);
}

function isCompassChannelsFull(
  channels: LiveDataTrafficChannel[],
  source: 'api' | 'dom' | 'none',
): boolean {
  if (channels.length === 0) return false;
  if (channels.some((ch) => (ch.children?.length ?? 0) > 0)) return true;
  if (source !== 'api') return false;
  const hasTraffic = channels.some((ch) => ch.trafficCount > 0 || ch.trafficRatioPct > 0);
  const hasGmv = channels.some((ch) => ch.gmvYuan > 0 || ch.gmvRatioPct > 0);
  return hasTraffic && hasGmv;
}

function createTimeoutAbort(timeoutMs: number): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`request timeout after ${timeoutMs}ms`));
  }, timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => clearTimeout(timer),
  };
}

export class LiveDataAggregator {
  private readonly rooms = new Map<string, RoomAggregateState>();
  private readonly qcTemplates: Record<string, StoredQcTemplate> = {};
  private readonly anchorIdByRoom: Record<string, string> = {};
  private readonly inFlightRefreshes = new Map<string, Promise<LiveAggregatedScreenData | null>>();
  private readonly inFlightAavidDiscovery = new Map<string, Promise<string | undefined>>();
  private readonly lastAavidDiscoveryFailedAtByKey = new Map<string, number>();
  private readonly qianchuanRefreshAttemptedRooms = new Set<string>();
  private lastAavidDiscoveryGlobalUnauthAt = 0;
  private dnrRulesSynced = false;
  private dnrSyncPromise: Promise<void> | null = null;
  private activeRoomId = '';
  private detectedQianchuanAavid?: string;
  private detectedQianchuanRoomId?: string;
  private detectedQianchuanTabId?: number;
  private templatesHydrated = false;
  private hydratePromise: Promise<void> | null = null;
  private sessionHydrated = false;
  private sessionHydratePromise: Promise<void> | null = null;
  private sessionPersistTimer: ReturnType<typeof setTimeout> | null = null;

  private getOrCreateRoom(roomId: string, makeActive = false): RoomAggregateState {
    const clean = String(roomId ?? '').trim();
    let state = this.rooms.get(clean);
    if (!state) {
      state = {
        roomId: clean,
        liveControlMetrics: {},
        qianchuanFunnelMetrics: {},
        qianchuanMetrics: {},
        compassFlowMetrics: {},
        compassBasicMetrics: {},
        compassMetrics: {},
        onlineTrend: [],
        qianchuanTrend: [],
        compassChannels: [],
        compassChannelsSource: 'none',
        qianchuanChannels: [],
        sources: {
          compassTabOpen: false,
          qianchuanConnected: false,
        },
        updatedAt: Date.now(),
      };
      this.rooms.set(clean, state);
    }
    const cleanIsPlaceholder = isPlaceholderRoomId(clean);
    const activeIsPlaceholder = isPlaceholderRoomId(this.activeRoomId);
    if (
      clean &&
      !cleanIsPlaceholder &&
      (makeActive || !this.activeRoomId || activeIsPlaceholder)
    ) {
      this.activeRoomId = clean;
    } else if (!this.activeRoomId && clean) {
      this.activeRoomId = clean;
    }
    return state;
  }

  getActiveRoomId(): string {
    return this.activeRoomId;
  }

  hasCompletedTier2Sync(roomId?: string): boolean {
    const key = String(roomId || this.activeRoomId || '').trim();
    if (!key || isPlaceholderRoomId(key)) return false;
    const state = this.rooms.get(key);
    if (!state) return false;
    return (
      typeof state.sources.qianchuanUpdatedAt === 'number' ||
      state.qianchuanTrend.length > 0 ||
      (state.onlineTrend.length > 0 && this.qianchuanRefreshAttemptedRooms.has(key))
    );
  }

  private markQianchuanRefreshAttempted(roomId: string): void {
    const clean = String(roomId ?? '').trim();
    if (!clean || isPlaceholderRoomId(clean)) return;
    if (this.qianchuanRefreshAttemptedRooms.has(clean)) {
      this.qianchuanRefreshAttemptedRooms.delete(clean);
    } else if (this.qianchuanRefreshAttemptedRooms.size >= MAX_QIANCHUAN_ATTEMPTED_ROOMS) {
      const oldest = this.qianchuanRefreshAttemptedRooms.values().next().value;
      if (oldest !== undefined) {
        this.qianchuanRefreshAttemptedRooms.delete(oldest);
      }
    }
    this.qianchuanRefreshAttemptedRooms.add(clean);
  }

  private recordAavidDiscoveryRoomFailure(key: string): void {
    if (this.lastAavidDiscoveryFailedAtByKey.has(key)) {
      this.lastAavidDiscoveryFailedAtByKey.delete(key);
    } else if (this.lastAavidDiscoveryFailedAtByKey.size >= MAX_CACHED_ANCHOR_ROOMS) {
      const oldest = this.lastAavidDiscoveryFailedAtByKey.keys().next().value;
      if (oldest !== undefined) {
        this.lastAavidDiscoveryFailedAtByKey.delete(oldest);
      }
    }
    this.lastAavidDiscoveryFailedAtByKey.set(key, Date.now());
  }

  hasApiCompassChannels(roomId?: string): boolean {
    const key = String(roomId || this.activeRoomId || '').trim();
    if (!key) return false;
    const state = this.rooms.get(key);
    return Boolean(state && state.compassChannelsSource === 'api' && state.compassChannels.length > 0);
  }

  isTabConnectedForRoom(
    target: 'compass' | 'qianchuan',
    roomId: string,
    tabId: number,
  ): boolean {
    const cleanRoomId = String(roomId || this.activeRoomId || '').trim();
    if (!cleanRoomId || typeof tabId !== 'number') return false;
    const state = this.rooms.get(cleanRoomId);
    if (!state) return false;
    if (target === 'compass') {
      return Boolean(state.sources.compassTabOpen && state.compassTabId === tabId);
    }
    return Boolean(state.sources.qianchuanConnected && state.qianchuanTabId === tabId);
  }

  getConnectedCompassTabId(roomId?: string): number | undefined {
    const cleanRoomId = String(roomId || this.activeRoomId || '').trim();
    if (!cleanRoomId) return undefined;
    const state = this.rooms.get(cleanRoomId);
    if (!state || !state.sources.compassTabOpen || typeof state.compassTabId !== 'number') {
      return undefined;
    }
    return state.compassTabId;
  }

  private buildSnapshot(state: RoomAggregateState): LiveAggregatedScreenData {
    // Priority: Tier 3 Compass > Tier 2 Compass basic_base_info > Tier 2 Compass flow_distribution > Tier 2 Qianchuan commonMetricCard > Tier 2 Qianchuan funnelModule > Tier 1 Live Control.
    // Qianchuan-specific keys (qc_*) are only emitted by Qianchuan parser so they remain preserved.
    const metrics: Partial<Record<LiveDataMetricKey, number>> = {
      ...state.liveControlMetrics,
      ...state.qianchuanFunnelMetrics,
      ...state.qianchuanMetrics,
      ...state.compassFlowMetrics,
      ...state.compassBasicMetrics,
      ...state.compassMetrics,
    };

    // Protect whole-room live metrics from frozen Qianchuan *_for_roi2 values
    // (which pause when ROI2 stops delivering) whenever Tier-3 Compass hasn't provided that metric.
    if (state.compassMetrics.gmv === undefined) {
      const gmvCandidates = [state.compassBasicMetrics.gmv, state.liveControlMetrics.gmv].filter(
        (v): v is number => typeof v === 'number' && Number.isFinite(v),
      );
      if (gmvCandidates.length > 0) {
        const wholeGmvCandidate = Math.max(...gmvCandidates);
        if (
          state.qianchuanMetrics.gmv === undefined ||
          wholeGmvCandidate >= state.qianchuanMetrics.gmv
        ) {
          metrics.gmv = wholeGmvCandidate;
        }
      }
    }

    if (state.compassMetrics.user_pay_amt !== undefined) {
      metrics.user_pay_amt = state.compassMetrics.user_pay_amt;
    } else {
      const userPayCandidates = [
        state.compassBasicMetrics.user_pay_amt,
        state.compassFlowMetrics.user_pay_amt,
        state.liveControlMetrics.user_pay_amt,
      ].filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      if (userPayCandidates.length > 0) {
        metrics.user_pay_amt = Math.max(...userPayCandidates);
      }
    }

    if (
      state.compassMetrics.pay_orders === undefined &&
      state.liveControlMetrics.pay_orders !== undefined
    ) {
      const qcOrders = state.qianchuanMetrics.pay_orders ?? state.qianchuanFunnelMetrics.pay_orders;
      if (qcOrders === undefined || state.liveControlMetrics.pay_orders >= qcOrders) {
        metrics.pay_orders = state.liveControlMetrics.pay_orders;
      }
    }

    if (state.compassMetrics.pay_items !== undefined) {
      metrics.pay_items = state.compassMetrics.pay_items;
    } else if (state.compassBasicMetrics.pay_items !== undefined) {
      metrics.pay_items = state.compassBasicMetrics.pay_items;
    } else if (state.liveControlMetrics.pay_items !== undefined) {
      metrics.pay_items = state.liveControlMetrics.pay_items;
    }

    if (state.compassMetrics.gpm !== undefined) {
      metrics.gpm = state.compassMetrics.gpm;
    } else if (state.compassBasicMetrics.gpm !== undefined) {
      metrics.gpm = state.compassBasicMetrics.gpm;
    } else if (state.compassFlowMetrics.gpm !== undefined) {
      metrics.gpm = state.compassFlowMetrics.gpm;
    } else if (state.qianchuanMetrics.gpm !== undefined) {
      metrics.gpm = state.qianchuanMetrics.gpm;
    }

    let compassDerivedWatchCount: number | undefined;
    if (
      state.compassMetrics.exposure_count !== undefined &&
      state.compassMetrics.exposure_count > 0 &&
      state.compassMetrics.exposure_watch_rate !== undefined &&
      state.compassMetrics.exposure_watch_rate > 0
    ) {
      compassDerivedWatchCount = Math.max(
        1,
        Math.round(
          state.compassMetrics.exposure_count * (state.compassMetrics.exposure_watch_rate / 100),
        ),
      );
    } else if (
      state.compassMetrics.user_pay_amt !== undefined &&
      state.compassMetrics.user_pay_amt > 0 &&
      state.compassMetrics.gpm !== undefined &&
      state.compassMetrics.gpm > 0
    ) {
      compassDerivedWatchCount = Math.max(
        1,
        Math.round((state.compassMetrics.user_pay_amt / state.compassMetrics.gpm) * 1000),
      );
    }

    const compassBasicDerivedWatchCount =
      state.compassBasicMetrics.user_pay_amt !== undefined &&
      state.compassBasicMetrics.user_pay_amt > 0 &&
      state.compassBasicMetrics.gpm !== undefined &&
      state.compassBasicMetrics.gpm > 0
        ? Math.max(
            1,
            Math.round(
              (state.compassBasicMetrics.user_pay_amt / state.compassBasicMetrics.gpm) * 1000,
            ),
          )
        : undefined;

    const qcWatch =
      state.qianchuanMetrics.watch_count ?? state.qianchuanFunnelMetrics.watch_count;
    if (state.compassMetrics.watch_count !== undefined) {
      metrics.watch_count = state.compassMetrics.watch_count;
    } else if (compassDerivedWatchCount !== undefined) {
      metrics.watch_count = compassDerivedWatchCount;
    } else if (
      state.compassFlowMetrics.watch_count !== undefined &&
      state.compassFlowMetrics.watch_count > 0
    ) {
      metrics.watch_count = state.compassFlowMetrics.watch_count;
    } else if (compassBasicDerivedWatchCount !== undefined) {
      metrics.watch_count = compassBasicDerivedWatchCount;
    } else if (
      state.liveControlMetrics.watch_count !== undefined &&
      (qcWatch === undefined || state.liveControlMetrics.watch_count >= qcWatch)
    ) {
      metrics.watch_count = state.liveControlMetrics.watch_count;
    } else if (qcWatch !== undefined) {
      metrics.watch_count = qcWatch;
    }

    const effectiveCompassPayUsers =
      state.compassMetrics.pay_users ?? state.compassBasicMetrics.pay_users;
    const effectiveCompassClickPayRate =
      state.compassMetrics.click_pay_rate ?? state.compassBasicMetrics.click_pay_rate;
    const effectiveCompassWatchUcnt = state.compassWatchUcnt ?? state.compassBasicWatchUcnt;

    let compassDerivedProductClickCount = false;
    let compassDerivedWatchClickRate = false;
    if (
      effectiveCompassPayUsers !== undefined &&
      effectiveCompassPayUsers > 0 &&
      effectiveCompassClickPayRate !== undefined &&
      effectiveCompassClickPayRate > 0
    ) {
      const compassClicks = Math.max(
        effectiveCompassPayUsers,
        Math.round(effectiveCompassPayUsers / (effectiveCompassClickPayRate / 100)),
      );
      metrics.product_click_count = compassClicks;
      compassDerivedProductClickCount = true;
      if (effectiveCompassWatchUcnt !== undefined && effectiveCompassWatchUcnt > 0) {
        metrics.watch_click_rate = round2(
          Math.min(100, (compassClicks / effectiveCompassWatchUcnt) * 100),
        );
        compassDerivedWatchClickRate = true;
      }
    }

    if (state.compassMetrics.watch_pay_rate !== undefined) {
      metrics.watch_pay_rate = state.compassMetrics.watch_pay_rate;
    } else if (state.liveControlMetrics.watch_pay_rate !== undefined) {
      metrics.watch_pay_rate = state.liveControlMetrics.watch_pay_rate;
    } else if (
      effectiveCompassPayUsers !== undefined &&
      effectiveCompassPayUsers > 0 &&
      effectiveCompassWatchUcnt !== undefined &&
      effectiveCompassWatchUcnt > 0
    ) {
      metrics.watch_pay_rate = round2(
        (effectiveCompassPayUsers / effectiveCompassWatchUcnt) * 100,
      );
    }

    if (state.compassMetrics.online_users === undefined) {
      if (state.liveControlMetrics.online_users !== undefined) {
        if (state.compassBasicMetrics.online_users !== undefined) {
          metrics.online_users =
            (state.sources.liveControlUpdatedAt ?? 0) >= (state.sources.compassUpdatedAt ?? 0)
              ? state.liveControlMetrics.online_users
              : state.compassBasicMetrics.online_users;
        } else if (state.qianchuanMetrics.online_users !== undefined) {
          metrics.online_users =
            (state.sources.liveControlUpdatedAt ?? 0) >= (state.sources.qianchuanUpdatedAt ?? 0)
              ? state.liveControlMetrics.online_users
              : state.qianchuanMetrics.online_users;
        } else {
          metrics.online_users = state.liveControlMetrics.online_users;
        }
      } else if (state.compassBasicMetrics.online_users !== undefined) {
        metrics.online_users = state.compassBasicMetrics.online_users;
      } else if (state.qianchuanMetrics.online_users !== undefined) {
        metrics.online_users = state.qianchuanMetrics.online_users;
      }
    }

    let payUsersSource: LiveAggregatedScreenData['sources']['payUsersSource'];
    if (state.compassMetrics.pay_users !== undefined) {
      metrics.pay_users = state.compassMetrics.pay_users;
      payUsersSource = 'compass';
    } else if (state.compassBasicMetrics.pay_users !== undefined) {
      metrics.pay_users = Math.max(
        state.compassBasicMetrics.pay_users,
        state.liveControlPayUsersExact && state.liveControlMetrics.pay_users !== undefined
          ? state.liveControlMetrics.pay_users
          : 0,
      );
      payUsersSource = 'compass';
    } else if (
      state.liveControlMetrics.pay_users !== undefined &&
      state.liveControlPayUsersExact === true
    ) {
      metrics.pay_users = state.liveControlMetrics.pay_users;
      payUsersSource = 'live_control_exact';
    } else if (
      state.qianchuanMetrics.pay_users !== undefined &&
      state.qcPayUsersExact === true &&
      !(
        state.liveControlMetrics.pay_users !== undefined &&
        state.liveControlMetrics.pay_users > state.qianchuanMetrics.pay_users
      )
    ) {
      metrics.pay_users = state.qianchuanMetrics.pay_users;
      payUsersSource = 'qianchuan_exact';
    } else if (state.liveControlMetrics.pay_users !== undefined) {
      metrics.pay_users = state.liveControlMetrics.pay_users;
      payUsersSource = 'live_control_est';
    } else if (state.qianchuanMetrics.pay_users !== undefined) {
      metrics.pay_users = state.qianchuanMetrics.pay_users;
      payUsersSource = 'qianchuan_est';
    }

    if (metrics.avg_order_value === undefined) {
      const baseAmt = metrics.user_pay_amt ?? metrics.gmv;
      const divisor =
        typeof metrics.pay_users === 'number' && metrics.pay_users > 0
          ? metrics.pay_users
          : typeof metrics.pay_orders === 'number' && metrics.pay_orders > 0
            ? metrics.pay_orders
            : 0;
      if (typeof baseAmt === 'number' && Number.isFinite(baseAmt) && baseAmt > 0 && divisor > 0) {
        metrics.avg_order_value = round2(baseAmt / divisor);
      }
    }

    const qcOrders = state.qianchuanMetrics.pay_orders ?? state.qianchuanFunnelMetrics.pay_orders;
    const wholeOrders =
      state.liveControlMetrics.pay_orders ??
      state.compassMetrics.pay_items ??
      state.compassBasicMetrics.pay_items;
    const qcWatchForDiverge =
      state.qianchuanFunnelMetrics.watch_count ?? state.qianchuanMetrics.watch_count;
    const wholeWatch = metrics.watch_count;
    const qcGmv = state.qianchuanMetrics.gmv ?? state.qcSourceTotalGmv;
    const wholeGmv = metrics.gmv;

    const roi2Diverged =
      (wholeOrders !== undefined &&
        wholeOrders >= 3 &&
        qcOrders !== undefined &&
        wholeOrders > qcOrders * 1.5) ||
      (wholeWatch !== undefined &&
        wholeWatch >= 50 &&
        qcWatchForDiverge !== undefined &&
        wholeWatch > qcWatchForDiverge * 1.5) ||
      (wholeGmv !== undefined &&
        wholeGmv >= 500 &&
        qcGmv !== undefined &&
        qcGmv > 0 &&
        wholeGmv > qcGmv * 1.5);

    const roi2FallbackCandidates: LiveDataMetricKey[] = [
      'exposure_count',
      'exposure_watch_rate',
      'product_click_count',
      'watch_click_rate',
      'click_pay_rate',
      'gpm',
    ];
    const roi2FallbackMetrics: LiveDataMetricKey[] = [];
    if (roi2Diverged) {
      for (const key of roi2FallbackCandidates) {
        if (metrics[key] === undefined) continue;
        const providedByCompass =
          state.compassMetrics[key] !== undefined ||
          state.compassBasicMetrics[key] !== undefined ||
          state.compassFlowMetrics[key] !== undefined ||
          (key === 'product_click_count' && compassDerivedProductClickCount) ||
          (key === 'watch_click_rate' && compassDerivedWatchClickRate);
        if (!providedByCompass) {
          roi2FallbackMetrics.push(key);
        }
      }
    }

    const hasFullCompass = isCompassChannelsFull(
      state.compassChannels,
      state.compassChannelsSource,
    );

    let trafficChannels: LiveDataTrafficChannel[] = [];
    let channelSource: LiveAggregatedScreenData['channelSource'] = 'none';
    if (hasFullCompass) {
      trafficChannels = state.compassChannels;
      channelSource = 'compass_full';
    } else if (state.qianchuanChannels.length > 0) {
      trafficChannels = state.qianchuanChannels;
      channelSource = 'qianchuan_primary';
    } else if (state.compassChannels.length > 0) {
      trafficChannels = state.compassChannels;
      channelSource = 'none';
    }

    return {
      roomId: state.roomId,
      ...(state.roomTitle ? { roomTitle: state.roomTitle } : {}),
      ...(state.liveStatus ? { liveStatus: state.liveStatus } : {}),
      metrics,
      onlineTrend: state.onlineTrend,
      qianchuanTrend: state.qianchuanTrend,
      trafficChannels,
      channelSource,
      ...(state.qianchuanFunnel ? { qianchuanFunnel: state.qianchuanFunnel } : {}),
      sources: {
        ...state.sources,
        ...(payUsersSource ? { payUsersSource } : {}),
        ...(roi2Diverged ? { roi2Diverged: true } : {}),
        ...(roi2FallbackMetrics.length > 0 ? { roi2FallbackMetrics } : {}),
      },
      ...(this.detectedQianchuanAavid ? { detectedQianchuanAavid: this.detectedQianchuanAavid } : {}),
      ...(this.detectedQianchuanRoomId ? { detectedQianchuanRoomId: this.detectedQianchuanRoomId } : {}),
      ...(state.lastError ? { lastError: state.lastError } : {}),
      updatedAt: state.updatedAt,
    };
  }

  async hydrateTemplates(): Promise<void> {
    if (this.templatesHydrated) return;
    if (this.hydratePromise) return this.hydratePromise;

    this.hydratePromise = (async () => {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage?.local) {
          const [rawTemplates, rawMeta] = await Promise.all([
            chrome.storage.local.get(QC_STAT_TEMPLATES_STORAGE_KEY),
            chrome.storage.local.get(QC_META_STORAGE_KEY),
          ]);
          const saved = rawTemplates?.[QC_STAT_TEMPLATES_STORAGE_KEY];
          if (isRecord(saved)) {
            for (const [reqFrom, entry] of Object.entries(saved)) {
              // Merge storage underneath any templates captured in memory before hydration finished
              if (reqFrom in this.qcTemplates) continue;
              if (isRecord(entry) && isRecord(entry.body) && Object.keys(entry.body).length > 0) {
                this.qcTemplates[reqFrom] = {
                  body: entry.body,
                  capturedRoomId:
                    typeof entry.capturedRoomId === 'string' ? entry.capturedRoomId : undefined,
                  capturedAavid:
                    typeof entry.capturedAavid === 'string' ? entry.capturedAavid : undefined,
                  capturedAt: toFiniteNumber(entry.capturedAt) ?? Date.now(),
                };
              }
            }
          }
          const savedMeta = rawMeta?.[QC_META_STORAGE_KEY];
          if (isRecord(savedMeta)) {
            if (
              !this.detectedQianchuanAavid &&
              typeof savedMeta.detectedQianchuanAavid === 'string' &&
              savedMeta.detectedQianchuanAavid.trim()
            ) {
              this.detectedQianchuanAavid = savedMeta.detectedQianchuanAavid.trim();
            }
            if (isRecord(savedMeta.anchorIdByRoom)) {
              for (const [rid, aid] of Object.entries(savedMeta.anchorIdByRoom)) {
                const cleanRid = rid.trim();
                const cleanAid = typeof aid === 'string' ? aid.trim() : '';
                if (cleanRid && cleanAid && !(cleanRid in this.anchorIdByRoom)) {
                  this.anchorIdByRoom[cleanRid] = cleanAid;
                }
              }
            }
          }
          if (!this.detectedQianchuanAavid) {
            const latestAavid = Object.values(this.qcTemplates).find(
              (t) => t.capturedAavid,
            )?.capturedAavid;
            if (latestAavid) this.detectedQianchuanAavid = latestAavid;
          }
          for (const tpl of Object.values(this.qcTemplates)) {
            if (tpl.capturedRoomId && !(tpl.capturedRoomId in this.anchorIdByRoom)) {
              const aid = extractAnchorIdFromBody(tpl.body);
              if (aid) this.anchorIdByRoom[tpl.capturedRoomId] = aid;
            }
          }
        }
      } catch {
        // Ignore storage failures during startup
      } finally {
        this.templatesHydrated = true;
        this.hydratePromise = null;
      }
    })();

    return this.hydratePromise;
  }

  async hydrateSessionSnapshots(): Promise<void> {
    if (this.sessionHydrated) return;
    if (this.sessionHydratePromise) return this.sessionHydratePromise;

    this.sessionHydratePromise = (async () => {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage?.session?.get) {
          const raw = await chrome.storage.session.get(LIVE_DATA_ROOMS_SESSION_STORAGE_KEY);
          const saved = raw?.[LIVE_DATA_ROOMS_SESSION_STORAGE_KEY] as
            | Partial<PersistedSessionSnapshotsPayload>
            | undefined;
          if (
            saved &&
            typeof saved === 'object' &&
            Array.isArray(saved.rooms) &&
            Date.now() - (toFiniteNumber(saved.savedAt) ?? 0) < SESSION_SNAPSHOT_TTL_MS
          ) {
            for (const room of saved.rooms) {
              if (!isRecord(room) || typeof room.roomId !== 'string' || !room.roomId.trim()) {
                continue;
              }
              const cleanId = room.roomId.trim();
              const rawSources: Record<string, unknown> = isRecord(room.sources)
                ? room.sources
                : {};
              const restored: RoomAggregateState = {
                roomId: cleanId,
                ...(typeof room.roomTitle === 'string' && room.roomTitle
                  ? { roomTitle: room.roomTitle }
                  : {}),
                ...(typeof room.anchorNickname === 'string' && room.anchorNickname
                  ? { anchorNickname: room.anchorNickname }
                  : {}),
                ...(typeof room.liveStatus === 'string' && room.liveStatus
                  ? { liveStatus: room.liveStatus }
                  : {}),
                ...(typeof room.liveStartTime === 'string' && room.liveStartTime
                  ? { liveStartTime: room.liveStartTime }
                  : {}),
                liveControlMetrics: isRecord(room.liveControlMetrics)
                  ? (room.liveControlMetrics as Partial<Record<LiveDataMetricKey, number>>)
                  : {},
                qianchuanFunnelMetrics: isRecord(room.qianchuanFunnelMetrics)
                  ? (room.qianchuanFunnelMetrics as Partial<Record<LiveDataMetricKey, number>>)
                  : {},
                qianchuanMetrics: isRecord(room.qianchuanMetrics)
                  ? (room.qianchuanMetrics as Partial<Record<LiveDataMetricKey, number>>)
                  : {},
                compassFlowMetrics: isRecord(room.compassFlowMetrics)
                  ? (room.compassFlowMetrics as Partial<Record<LiveDataMetricKey, number>>)
                  : {},
                compassBasicMetrics: isRecord(room.compassBasicMetrics)
                  ? (room.compassBasicMetrics as Partial<Record<LiveDataMetricKey, number>>)
                  : {},
                compassMetrics: isRecord(room.compassMetrics)
                  ? (room.compassMetrics as Partial<Record<LiveDataMetricKey, number>>)
                  : {},
                ...(typeof room.compassWatchUcnt === 'number' &&
                Number.isFinite(room.compassWatchUcnt)
                  ? { compassWatchUcnt: room.compassWatchUcnt }
                  : {}),
                ...(typeof room.compassBasicWatchUcnt === 'number' &&
                Number.isFinite(room.compassBasicWatchUcnt)
                  ? { compassBasicWatchUcnt: room.compassBasicWatchUcnt }
                  : {}),
                ...(typeof room.liveControlPayUsersExact === 'boolean'
                  ? { liveControlPayUsersExact: room.liveControlPayUsersExact }
                  : {}),
                ...(typeof room.qcPayUsersExact === 'boolean'
                  ? { qcPayUsersExact: room.qcPayUsersExact }
                  : {}),
                ...(typeof room.qcSourceTotalGmv === 'number' &&
                Number.isFinite(room.qcSourceTotalGmv)
                  ? { qcSourceTotalGmv: room.qcSourceTotalGmv }
                  : {}),
                onlineTrend: Array.isArray(room.onlineTrend)
                  ? (room.onlineTrend as LiveDataOnlinePoint[])
                  : [],
                qianchuanTrend: Array.isArray(room.qianchuanTrend)
                  ? (room.qianchuanTrend as LiveDataQianchuanTrendPoint[])
                  : [],
                compassChannels: Array.isArray(room.compassChannels)
                  ? (room.compassChannels as LiveDataTrafficChannel[])
                  : [],
                compassChannelsSource:
                  room.compassChannelsSource === 'api' || room.compassChannelsSource === 'dom'
                    ? room.compassChannelsSource
                    : 'none',
                qianchuanChannels: Array.isArray(room.qianchuanChannels)
                  ? (room.qianchuanChannels as LiveDataTrafficChannel[])
                  : [],
                ...(isRecord(room.qianchuanFunnel)
                  ? { qianchuanFunnel: room.qianchuanFunnel as unknown as LiveDataQianchuanFunnel }
                  : {}),
                sources: {
                  ...(typeof rawSources.liveControlUpdatedAt === 'number'
                    ? { liveControlUpdatedAt: rawSources.liveControlUpdatedAt }
                    : {}),
                  ...(typeof rawSources.compassUpdatedAt === 'number'
                    ? { compassUpdatedAt: rawSources.compassUpdatedAt }
                    : {}),
                  ...(typeof rawSources.qianchuanUpdatedAt === 'number'
                    ? { qianchuanUpdatedAt: rawSources.qianchuanUpdatedAt }
                    : {}),
                  compassTabOpen: false,
                  qianchuanConnected: Boolean(
                    rawSources.qianchuanConnected &&
                      typeof rawSources.qianchuanUpdatedAt === 'number' &&
                      Date.now() - rawSources.qianchuanUpdatedAt < 120_000,
                  ),
                },
                compassTabId: undefined,
                qianchuanTabId: undefined,
                ...(typeof room.lastError === 'string' && room.lastError
                  ? { lastError: room.lastError }
                  : {}),
                updatedAt: toFiniteNumber(room.updatedAt) ?? Date.now(),
              };

              const existing = this.rooms.get(cleanId);
              if (!existing) {
                this.rooms.set(cleanId, restored);
                continue;
              }

              if (!existing.roomTitle && restored.roomTitle) {
                existing.roomTitle = restored.roomTitle;
              }
              if (!existing.anchorNickname && restored.anchorNickname) {
                existing.anchorNickname = restored.anchorNickname;
              }
              if (!existing.liveStatus && restored.liveStatus) {
                existing.liveStatus = restored.liveStatus;
              }
              if (!existing.liveStartTime && restored.liveStartTime) {
                existing.liveStartTime = restored.liveStartTime;
              }
              existing.liveControlMetrics = {
                ...restored.liveControlMetrics,
                ...existing.liveControlMetrics,
              };
              existing.compassFlowMetrics = {
                ...restored.compassFlowMetrics,
                ...existing.compassFlowMetrics,
              };
              existing.compassBasicMetrics = {
                ...restored.compassBasicMetrics,
                ...existing.compassBasicMetrics,
              };
              existing.compassMetrics = {
                ...restored.compassMetrics,
                ...existing.compassMetrics,
              };
              existing.qianchuanMetrics = {
                ...restored.qianchuanMetrics,
                ...existing.qianchuanMetrics,
              };
              existing.qianchuanFunnelMetrics = {
                ...restored.qianchuanFunnelMetrics,
                ...existing.qianchuanFunnelMetrics,
              };
              if (
                existing.compassWatchUcnt === undefined &&
                restored.compassWatchUcnt !== undefined
              ) {
                existing.compassWatchUcnt = restored.compassWatchUcnt;
              }
              if (
                existing.compassBasicWatchUcnt === undefined &&
                restored.compassBasicWatchUcnt !== undefined
              ) {
                existing.compassBasicWatchUcnt = restored.compassBasicWatchUcnt;
              }
              if (
                existing.liveControlPayUsersExact === undefined &&
                restored.liveControlPayUsersExact !== undefined
              ) {
                existing.liveControlPayUsersExact = restored.liveControlPayUsersExact;
              }
              if (existing.qcPayUsersExact === undefined && restored.qcPayUsersExact !== undefined) {
                existing.qcPayUsersExact = restored.qcPayUsersExact;
              }
              if (
                existing.qcSourceTotalGmv === undefined &&
                restored.qcSourceTotalGmv !== undefined
              ) {
                existing.qcSourceTotalGmv = restored.qcSourceTotalGmv;
              }
              if (restored.onlineTrend.length > 0) {
                if (existing.onlineTrend.length === 0) {
                  existing.onlineTrend = restored.onlineTrend;
                } else {
                  const byTs = new Map<number, LiveDataOnlinePoint>();
                  for (const pt of restored.onlineTrend) byTs.set(pt.ts, pt);
                  for (const pt of existing.onlineTrend) byTs.set(pt.ts, pt);
                  existing.onlineTrend = [...byTs.values()]
                    .sort((a, b) => a.ts - b.ts)
                    .slice(-MAX_TREND_POINTS);
                }
              }
              if (restored.qianchuanTrend.length > 0) {
                if (existing.qianchuanTrend.length === 0) {
                  existing.qianchuanTrend = restored.qianchuanTrend;
                } else {
                  const byTs = new Map<number, LiveDataQianchuanTrendPoint>();
                  for (const pt of restored.qianchuanTrend) byTs.set(pt.ts, pt);
                  for (const pt of existing.qianchuanTrend) byTs.set(pt.ts, pt);
                  existing.qianchuanTrend = [...byTs.values()]
                    .sort((a, b) => a.ts - b.ts)
                    .slice(-MAX_QC_TREND_POINTS);
                }
              }
              if (existing.compassChannels.length === 0 && restored.compassChannels.length > 0) {
                existing.compassChannels = restored.compassChannels;
                existing.compassChannelsSource = restored.compassChannelsSource;
              } else if (
                existing.compassChannelsSource === 'none' &&
                restored.compassChannelsSource !== 'none'
              ) {
                existing.compassChannelsSource = restored.compassChannelsSource;
              }
              if (existing.qianchuanChannels.length === 0 && restored.qianchuanChannels.length > 0) {
                existing.qianchuanChannels = restored.qianchuanChannels;
              }
              if (!existing.qianchuanFunnel && restored.qianchuanFunnel) {
                existing.qianchuanFunnel = restored.qianchuanFunnel;
              }
              existing.sources = {
                ...restored.sources,
                ...existing.sources,
                liveControlUpdatedAt:
                  existing.sources.liveControlUpdatedAt ?? restored.sources.liveControlUpdatedAt,
                compassUpdatedAt:
                  existing.sources.compassUpdatedAt ?? restored.sources.compassUpdatedAt,
                qianchuanUpdatedAt:
                  existing.sources.qianchuanUpdatedAt ?? restored.sources.qianchuanUpdatedAt,
                compassTabOpen: Boolean(existing.sources.compassTabOpen),
                qianchuanConnected: Boolean(
                  existing.sources.qianchuanConnected || restored.sources.qianchuanConnected,
                ),
              };
              if (!existing.lastError && restored.lastError) {
                existing.lastError = restored.lastError;
              }
              existing.updatedAt = Math.max(existing.updatedAt, restored.updatedAt);
            }
            if (
              typeof saved.activeRoomId === 'string' &&
              saved.activeRoomId.trim() &&
              (!this.activeRoomId || isPlaceholderRoomId(this.activeRoomId))
            ) {
              this.activeRoomId = saved.activeRoomId.trim();
            }
            if (
              !this.detectedQianchuanAavid &&
              typeof saved.detectedQianchuanAavid === 'string' &&
              saved.detectedQianchuanAavid.trim()
            ) {
              this.detectedQianchuanAavid = saved.detectedQianchuanAavid.trim();
            }
          }
        }
      } catch {
        // Ignore session storage failures during startup
      } finally {
        this.sessionHydrated = true;
        this.sessionHydratePromise = null;
      }
    })();

    return this.sessionHydratePromise;
  }

  private scheduleSessionPersist(): void {
    if (typeof chrome === 'undefined' || !chrome.storage?.session?.set) return;
    if (this.sessionPersistTimer) {
      clearTimeout(this.sessionPersistTimer);
    }
    this.sessionPersistTimer = setTimeout(() => {
      this.sessionPersistTimer = null;
      void this.flushSessionPersistence();
    }, SESSION_PERSIST_DEBOUNCE_MS);
  }

  async flushSessionPersistence(): Promise<void> {
    if (this.sessionPersistTimer) {
      clearTimeout(this.sessionPersistTimer);
      this.sessionPersistTimer = null;
    }
    if (typeof chrome === 'undefined' || !chrome.storage?.session?.set) return;
    if (!this.sessionHydrated) {
      await this.hydrateSessionSnapshots();
    }
    try {
      const sortedRooms = [...this.rooms.values()]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, MAX_PERSISTED_SESSION_ROOMS)
        .map(({ compassTabId: _cTab, qianchuanTabId: _qTab, ...rest }) => ({
          ...rest,
          sources: {
            ...rest.sources,
            compassTabOpen: false,
          },
        }));
      const payload: PersistedSessionSnapshotsPayload = {
        activeRoomId: this.activeRoomId,
        ...(this.detectedQianchuanAavid
          ? { detectedQianchuanAavid: this.detectedQianchuanAavid }
          : {}),
        rooms: sortedRooms,
        savedAt: Date.now(),
      };
      await chrome.storage.session.set({ [LIVE_DATA_ROOMS_SESSION_STORAGE_KEY]: payload });
    } catch {
      // Ignore session storage write failures
    }
  }

  private async persistTemplates(): Promise<void> {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
    if (!this.templatesHydrated) {
      await this.hydrateTemplates();
    }
    try {
      await chrome.storage.local.set({ [QC_STAT_TEMPLATES_STORAGE_KEY]: { ...this.qcTemplates } });
    } catch {
      // Ignore quota/storage errors
    }
  }

  private async persistMeta(): Promise<void> {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
    if (!this.templatesHydrated) {
      await this.hydrateTemplates();
    }
    try {
      await chrome.storage.local.set({
        [QC_META_STORAGE_KEY]: {
          ...(this.detectedQianchuanAavid
            ? { detectedQianchuanAavid: this.detectedQianchuanAavid }
            : {}),
          anchorIdByRoom: { ...this.anchorIdByRoom },
        },
      });
    } catch {
      // Ignore quota/storage errors
    }
  }

  setDetectedQianchuanAavid(aavid: string): void {
    const clean = String(aavid ?? '').trim();
    if (!clean || clean === this.detectedQianchuanAavid) return;
    this.detectedQianchuanAavid = clean;
    void this.persistMeta();
  }

  private cacheAnchorId(roomId: string, anchorId: string): void {
    const cleanRoom = String(roomId ?? '').trim();
    const cleanAnchor = String(anchorId ?? '').trim();
    if (!cleanRoom || !cleanAnchor || cleanAnchor === '0' || cleanAnchor === '-1') return;
    if (this.anchorIdByRoom[cleanRoom] === cleanAnchor) return;
    this.anchorIdByRoom[cleanRoom] = cleanAnchor;
    const keys = Object.keys(this.anchorIdByRoom);
    if (keys.length > MAX_CACHED_ANCHOR_ROOMS) {
      for (const oldKey of keys.slice(0, keys.length - MAX_CACHED_ANCHOR_ROOMS)) {
        delete this.anchorIdByRoom[oldKey];
      }
    }
    void this.persistMeta();
  }

  private getCachedAnchorId(roomId: string): string | undefined {
    const cleanRoom = String(roomId ?? '').trim();
    if (!cleanRoom) return undefined;
    if (this.anchorIdByRoom[cleanRoom]) {
      return this.anchorIdByRoom[cleanRoom];
    }
    for (const tpl of Object.values(this.qcTemplates)) {
      if (tpl.capturedRoomId === cleanRoom) {
        const aid = extractAnchorIdFromBody(tpl.body);
        if (aid) {
          this.cacheAnchorId(cleanRoom, aid);
          return aid;
        }
      }
    }
    return undefined;
  }

  parseCompassCoreData(raw: unknown): Partial<Record<LiveDataMetricKey, number>> {
    if (!isRecord(raw) || hasApiError(raw)) return {};
    const data = isRecord(raw.data) ? raw.data : raw;
    const metrics: Partial<Record<LiveDataMetricKey, number>> = {};

    const coreList = Array.isArray(data.core_data) ? data.core_data : [];
    for (const item of coreList) {
      if (!isRecord(item)) continue;
      const indexName = typeof item.index_name === 'string' ? item.index_name.trim() : '';
      const targetKey = COMPASS_METRIC_MAP[indexName];
      if (!targetKey) continue;
      const converted = convertCompassValue(targetKey, item.value);
      if (converted !== undefined) {
        metrics[targetKey] = converted;
      }
    }

    const hasPayAmtAll = 'pay_amt_all' in data;
    if (metrics.gmv === undefined) {
      if ('real_pay_amt' in data && hasPayAmtAll) {
        const gmv =
          convertCompassValue('gmv', data.real_pay_amt) ??
          ('pay_amt' in data ? convertCompassValue('gmv', data.pay_amt) : undefined) ??
          convertCompassValue('gmv', data.pay_amt_all);
        if (gmv !== undefined) metrics.gmv = gmv;
      } else if ('pay_amt' in data && hasPayAmtAll) {
        const gmv =
          convertCompassValue('gmv', data.pay_amt) ??
          convertCompassValue('gmv', data.pay_amt_all);
        if (gmv !== undefined) metrics.gmv = gmv;
      } else if (hasPayAmtAll) {
        const gmv = convertCompassValue('gmv', data.pay_amt_all);
        if (gmv !== undefined) metrics.gmv = gmv;
      }
    }

    if (metrics.user_pay_amt === undefined && coreList.length === 0 && !hasPayAmtAll) {
      if ('pay_amt' in data) {
        const payAmt = convertCompassValue('user_pay_amt', data.pay_amt);
        if (payAmt !== undefined) metrics.user_pay_amt = payAmt;
      }
      if (metrics.user_pay_amt === undefined && 'real_pay_amt' in data) {
        const realPayAmt = convertCompassValue('user_pay_amt', data.real_pay_amt);
        if (realPayAmt !== undefined) metrics.user_pay_amt = realPayAmt;
      }
    }

    return metrics;
  }

  parseCompassCoreWatchUcnt(raw: unknown): number | undefined {
    if (!isRecord(raw) || hasApiError(raw)) return undefined;
    const data = isRecord(raw.data) ? raw.data : raw;
    const coreList = Array.isArray(data.core_data) ? data.core_data : [];
    for (const item of coreList) {
      if (!isRecord(item)) continue;
      const indexName = typeof item.index_name === 'string' ? item.index_name.trim() : '';
      if (indexName !== 'watch_ucnt') continue;
      const parsed = parseCompassTypedValue(item.value);
      if (!parsed || parsed.unit === 'nan') continue;
      const rounded = Math.round(parsed.num);
      if (Number.isFinite(rounded) && rounded > 0) {
        return rounded;
      }
    }
    return undefined;
  }

  parseCompassFlowMetrics(raw: unknown): Partial<Record<LiveDataMetricKey, number>> {
    if (!isRecord(raw) || hasApiError(raw)) return {};
    const data = isRecord(raw.data) ? raw.data : raw;
    const hasNatural = Array.isArray(data.natural_data);
    const hasPay = Array.isArray(data.pay_data);
    if (!hasNatural && !hasPay) return {};

    const topItems = [
      ...(hasNatural ? (data.natural_data as unknown[]) : []),
      ...(hasPay ? (data.pay_data as unknown[]) : []),
    ];

    let totalWatchRatio = 0;
    let totalPayAmtRaw = 0;
    let sumChannelPv = 0;
    let sumCoveredWatchRatio = 0;

    for (const entry of topItems) {
      if (!isRecord(entry)) continue;

      const watchRatioParsed = parseCompassTypedValue(entry.watch_ratio);
      let watchRatio = 0;
      if (watchRatioParsed && watchRatioParsed.unit !== 'nan') {
        watchRatio =
          watchRatioParsed.unit === 'percent' ||
          watchRatioParsed.unit === 'pct' ||
          watchRatioParsed.unit === '%'
            ? Math.max(0, watchRatioParsed.num / 100)
            : Math.max(0, watchRatioParsed.num);
      }

      const payAmtParsed = parseCompassTypedValue(entry.pay_amt);
      let payAmtYuan = 0;
      if (payAmtParsed && payAmtParsed.unit !== 'nan') {
        payAmtYuan =
          payAmtParsed.unit === 'yuan' || payAmtParsed.unit === '元'
            ? Math.max(0, payAmtParsed.num)
            : Math.max(0, payAmtParsed.num / 100);
      }

      const gpmParsed = parseCompassTypedValue(entry.gpm);
      let gpmYuan = 0;
      if (gpmParsed && gpmParsed.unit !== 'nan') {
        gpmYuan =
          gpmParsed.unit === 'yuan' || gpmParsed.unit === '元'
            ? Math.max(0, gpmParsed.num)
            : Math.max(0, gpmParsed.num / 100);
      }

      totalWatchRatio += watchRatio;
      totalPayAmtRaw += payAmtYuan;

      if (payAmtYuan > 0 && gpmYuan > 0 && watchRatio > 0) {
        const channelPv = (payAmtYuan / gpmYuan) * 1000;
        sumChannelPv += channelPv;
        sumCoveredWatchRatio += watchRatio;
      }
    }

    if (totalWatchRatio < 0.85 || totalWatchRatio > 1.15) {
      return {};
    }

    const flowMetrics: Partial<Record<LiveDataMetricKey, number>> = {};
    const totalPayAmtYuan = round2(totalPayAmtRaw);
    if (totalPayAmtYuan > 0) {
      flowMetrics.user_pay_amt = totalPayAmtYuan;
    }

    if (sumChannelPv > 0 && sumCoveredWatchRatio >= 0.05) {
      const totalPv = Math.max(1, Math.round(sumChannelPv / sumCoveredWatchRatio));
      flowMetrics.watch_count = totalPv;
      if (totalPayAmtYuan > 0) {
        flowMetrics.gpm = round2((totalPayAmtYuan / totalPv) * 1000);
      }
    }

    return flowMetrics;
  }

  parseCompassBasicBaseInfo(raw: unknown): {
    metrics: Partial<Record<LiveDataMetricKey, number>>;
    watchUcnt?: number;
    liveStatus?: string;
    roomTitle?: string;
    liveStartTime?: string;
  } {
    if (!isRecord(raw) || hasApiError(raw)) return { metrics: {} };
    const data = isRecord(raw.data) ? raw.data : raw;
    const metrics: Partial<Record<LiveDataMetricKey, number>> = {};
    let watchUcnt: number | undefined;

    const isNanTypedValue = (val: unknown): boolean =>
      isRecord(val) && typeof val.unit === 'string' && val.unit.trim().toLowerCase() === 'nan';

    const extractWatchUcnt = (val: unknown): number | undefined => {
      const parsed = parseCompassTypedValue(val);
      if (!parsed || parsed.unit === 'nan') return undefined;
      const rounded = Math.round(parsed.num);
      return Number.isFinite(rounded) && rounded > 0 ? rounded : undefined;
    };

    const coreList = Array.isArray(data.core_data) ? data.core_data : [];
    for (const item of coreList) {
      if (!isRecord(item)) continue;
      const indexName = typeof item.index_name === 'string' ? item.index_name.trim() : '';
      if (!indexName) continue;
      if (indexName === 'online_user_ucnt') {
        const w = extractWatchUcnt(item.value);
        if (w !== undefined) watchUcnt = w;
        continue;
      }
      if (isNanTypedValue(item.value)) continue;
      const targetKey = COMPASS_METRIC_MAP[indexName];
      if (!targetKey) continue;
      const converted = convertCompassValue(targetKey, item.value);
      if (converted !== undefined) {
        metrics[targetKey] = converted;
      }
    }

    if ('gmv' in data && !isNanTypedValue(data.gmv)) {
      const gmvYuan = convertCompassValue('user_pay_amt', data.gmv);
      if (gmvYuan !== undefined && gmvYuan > 0) {
        if (metrics.user_pay_amt === undefined) metrics.user_pay_amt = gmvYuan;
        if (metrics.gmv === undefined) metrics.gmv = gmvYuan;
      }
    }

    const topLevelFallbacks: Array<[string, LiveDataMetricKey]> = [
      ['gpm', 'gpm'],
      ['pay_ucnt', 'pay_users'],
      ['pay_cnt', 'pay_items'],
      ['product_click_to_pay_rate', 'click_pay_rate'],
      ['pay_fans_ratio', 'old_fans_pay_ratio'],
      ['use_coupon_pay_amt', 'coupon_pay_amt'],
      ['online_user_cnt', 'online_users'],
      ['incr_fans_cnt', 'new_fans'],
      ['avg_watch_duration', 'avg_watch_duration'],
    ];
    for (const [field, metricKey] of topLevelFallbacks) {
      if (metrics[metricKey] !== undefined || !(field in data)) continue;
      if (isNanTypedValue(data[field])) continue;
      const converted = convertCompassValue(metricKey, data[field]);
      if (converted !== undefined) {
        metrics[metricKey] = converted;
      }
    }

    if (watchUcnt === undefined && 'online_user_ucnt' in data) {
      watchUcnt = extractWatchUcnt(data.online_user_ucnt);
    }

    const liveStatus = 'live_status' in data ? mapCompassLiveStatus(data.live_status) : undefined;
    const roomTitle =
      typeof data.title === 'string' && data.title.trim() ? data.title.trim() : undefined;
    const liveStartTime =
      'start_time' in data ? normalizeLiveStartTime(data.start_time) : undefined;

    return {
      metrics,
      ...(watchUcnt !== undefined ? { watchUcnt } : {}),
      ...(liveStatus ? { liveStatus } : {}),
      ...(roomTitle ? { roomTitle } : {}),
      ...(liveStartTime ? { liveStartTime } : {}),
    };
  }

  parseCompassTrendSeries(raw: unknown): LiveDataOnlinePoint[] {
    if (!isRecord(raw) || hasApiError(raw)) return [];
    const data = isRecord(raw.data) ? raw.data : raw;
    const intervals = Array.isArray(data.intervals) ? data.intervals : [];
    const trends = data.trends;
    const nowMs = Date.now();
    const points: LiveDataOnlinePoint[] = [];

    if (Array.isArray(trends)) {
      const isLongFormat = trends.some(
        (entry) => isRecord(entry) && typeof entry.point_name === 'string' && 'vertical' in entry,
      );

      if (isLongFormat) {
        // Long-format rows: { date_time, point_name, vertical, horizontal }
        const grouped = new Map<
          number,
          { ts: number; label: string; onlineUsers?: number; newPayAmtYuan?: number }
        >();
        for (const entry of trends) {
          if (!isRecord(entry) || typeof entry.point_name !== 'string' || !('vertical' in entry)) {
            continue;
          }
          const pointName = entry.point_name.trim();
          const vertical = toFiniteNumber(entry.vertical);
          if (vertical === undefined) continue;
          const rawTs = entry.date_time ?? entry.ts ?? entry.timestamp ?? entry.time;
          const ts = normalizeTimestampMs(rawTs, 0);
          if (ts <= 0) continue;

          let bucket = grouped.get(ts);
          if (!bucket) {
            bucket = {
              ts,
              label: extractTrendLabelFromHorizontal(entry.horizontal, ts),
            };
            grouped.set(ts, bucket);
          } else if (!bucket.label && typeof entry.horizontal === 'string') {
            bucket.label = extractTrendLabelFromHorizontal(entry.horizontal, ts);
          }

          if (
            pointName === 'online_user_cnt' ||
            pointName === 'online_users' ||
            pointName === 'live_online_ucnt'
          ) {
            bucket.onlineUsers = Math.round(vertical);
          } else if (pointName === 'new_pay_amt') {
            bucket.newPayAmtYuan = round2(vertical);
          }
        }
        for (const bucket of grouped.values()) {
          if (bucket.onlineUsers === undefined) continue;
          points.push({
            ts: bucket.ts,
            label: bucket.label || formatTrendLabel(bucket.ts),
            onlineUsers: bucket.onlineUsers,
            ...(bucket.newPayAmtYuan !== undefined ? { newPayAmtYuan: bucket.newPayAmtYuan } : {}),
          });
        }
      } else if (
        // Shape A: array of point objects
        trends.length > 0 &&
        isRecord(trends[0]) &&
        !Array.isArray(trends[0].values) &&
        !Array.isArray(trends[0].data)
      ) {
        trends.forEach((entry, idx) => {
          if (!isRecord(entry)) return;
          const onlineRaw = entry.online_user_cnt ?? entry.online_users ?? entry.live_online_ucnt;
          const online = toFiniteNumber(onlineRaw);
          if (online === undefined) return;
          const ts = normalizeTimestampMs(
            entry.ts ?? entry.timestamp ?? entry.time ?? intervals[idx],
            nowMs - (trends.length - idx) * 60_000,
          );
          const label =
            typeof entry.label === 'string' && entry.label.trim()
              ? entry.label.trim()
              : formatTrendLabel(ts);
          const newPayRaw = entry.new_pay_amt;
          const newPayParsed = parseCompassTypedValue(newPayRaw);
          const newPayAmtYuan =
            newPayParsed !== null
              ? newPayParsed.unit === 'yuan' || newPayParsed.unit === '元'
                ? round2(newPayParsed.num)
                : round2(newPayParsed.num / 100)
              : undefined;
          points.push({
            ts,
            label,
            onlineUsers: Math.round(online),
            ...(newPayAmtYuan !== undefined ? { newPayAmtYuan } : {}),
          });
        });
      } else {
        // Shape B: array of series objects ({ index_name, values/data })
        const seriesMap = new Map<string, unknown[]>();
        for (const s of trends) {
          if (!isRecord(s)) continue;
          const name = typeof s.index_name === 'string' ? s.index_name : typeof s.name === 'string' ? s.name : '';
          const arr = Array.isArray(s.values) ? s.values : Array.isArray(s.data) ? s.data : null;
          if (name && arr) seriesMap.set(name, arr);
        }
        const onlineArr = seriesMap.get('online_user_cnt') ?? seriesMap.get('online_users') ?? [];
        const payArr = seriesMap.get('new_pay_amt') ?? [];
        const len = Math.max(onlineArr.length, intervals.length);
        for (let i = 0; i < len; i += 1) {
          const online = toFiniteNumber(onlineArr[i]);
          if (online === undefined) continue;
          const ts = normalizeTimestampMs(intervals[i], nowMs - (len - i) * 60_000);
          const payParsed = parseCompassTypedValue(payArr[i]);
          const newPayAmtYuan =
            payParsed !== null
              ? payParsed.unit === 'yuan' || payParsed.unit === '元'
                ? round2(payParsed.num)
                : round2(payParsed.num / 100)
              : undefined;
          points.push({
            ts,
            label: formatTrendLabel(ts),
            onlineUsers: Math.round(online),
            ...(newPayAmtYuan !== undefined ? { newPayAmtYuan } : {}),
          });
        }
      }
    } else if (isRecord(trends)) {
      // Shape C: { online_user_cnt: [...], new_pay_amt: [...] }
      const onlineArr = Array.isArray(trends.online_user_cnt)
        ? trends.online_user_cnt
        : Array.isArray(trends.online_users)
          ? trends.online_users
          : [];
      const payArr = Array.isArray(trends.new_pay_amt) ? trends.new_pay_amt : [];
      const len = Math.max(onlineArr.length, intervals.length);
      for (let i = 0; i < len; i += 1) {
        const online = toFiniteNumber(onlineArr[i]);
        if (online === undefined) continue;
        const ts = normalizeTimestampMs(intervals[i], nowMs - (len - i) * 60_000);
        const payParsed = parseCompassTypedValue(payArr[i]);
        const newPayAmtYuan =
          payParsed !== null
            ? payParsed.unit === 'yuan' || payParsed.unit === '元'
              ? round2(payParsed.num)
              : round2(payParsed.num / 100)
            : undefined;
        points.push({
          ts,
          label: formatTrendLabel(ts),
          onlineUsers: Math.round(online),
          ...(newPayAmtYuan !== undefined ? { newPayAmtYuan } : {}),
        });
      }
    }

    return points.sort((a, b) => a.ts - b.ts).slice(-MAX_TREND_POINTS);
  }

  private parseCompassChannelList(items: unknown[]): LiveDataTrafficChannel[] {
    const draft: Array<{
      id: string;
      name: string;
      color?: string;
      trafficCount: number;
      trafficRatioPct?: number;
      gmvYuan: number;
      gmvRatioPct?: number;
      children?: LiveDataTrafficChannel[];
    }> = [];
    const seenIds = new Set<string>();

    items.forEach((entry, idx) => {
      if (!isRecord(entry)) return;
      if (!hasChannelMetricFields(entry)) return;
      const name = String(
        CHANNEL_NAME_KEYS.map((k) => entry[k]).find((v) => v !== undefined && v !== null) ?? '',
      ).trim();
      if (!name) return;
      const baseId =
        String(
          entry.id ??
            entry.code ??
            entry.entrance_code ??
            entry.first_entrance_code ??
            entry.key ??
            name,
        ).trim() || `ch_${idx}`;
      let id = baseId;
      if (seenIds.has(id)) {
        let suffix = 2;
        while (seenIds.has(`${baseId}_${suffix}`)) {
          suffix += 1;
        }
        id = `${baseId}_${suffix}`;
      }
      seenIds.add(id);
      const trafficRaw =
        entry.watch_cnt ??
        entry.traffic_cnt ??
        entry.flow_cnt ??
        entry.trafficCount ??
        entry.watch_ucnt;
      const trafficParsed = parseCompassTypedValue(trafficRaw);
      const trafficCount =
        trafficParsed && trafficParsed.unit !== 'nan'
          ? Math.max(0, Math.round(trafficParsed.num))
          : 0;

      let gmvYuan = 0;
      if ('gmvYuan' in entry) {
        gmvYuan = round2(Math.max(0, toFiniteNumber(entry.gmvYuan) ?? 0));
      } else {
        const gmvRaw = entry.pay_amt ?? entry.gmv ?? entry.pay_amt_all ?? entry.trade_amt;
        const gmvParsed = parseCompassTypedValue(gmvRaw);
        if (gmvParsed && gmvParsed.unit !== 'nan') {
          gmvYuan =
            gmvParsed.unit === 'yuan' || gmvParsed.unit === '元'
              ? round2(Math.max(0, gmvParsed.num))
              : round2(Math.max(0, gmvParsed.num / 100));
        }
      }

      const rawTrafficRatio =
        entry.traffic_ratio ?? entry.watch_ratio ?? entry.flow_ratio ?? entry.ratio ?? entry.trafficRatioPct;
      const rawGmvRatio =
        entry.gmv_ratio ?? entry.pay_amt_ratio ?? entry.pay_ratio ?? entry.gmvRatioPct;

      const trafficRatioPct =
        'trafficRatioPct' in entry
          ? toFiniteNumber(entry.trafficRatioPct)
          : normalizeRatioValue(rawTrafficRatio);
      const gmvRatioPct =
        'gmvRatioPct' in entry
          ? toFiniteNumber(entry.gmvRatioPct)
          : normalizeRatioValue(rawGmvRatio);

      const childArray =
        entry.children ??
        entry.sub_channels ??
        entry.sub_flow ??
        entry.sub_channel ??
        entry.sub_list ??
        entry.second_list ??
        entry.detail_list;
      const children = Array.isArray(childArray)
        ? this.parseCompassChannelList(childArray)
        : undefined;

      draft.push({
        id,
        name,
        color:
          typeof entry.color === 'string' && entry.color.trim()
            ? entry.color.trim()
            : CHANNEL_COLORS[idx % CHANNEL_COLORS.length],
        trafficCount,
        trafficRatioPct,
        gmvYuan,
        gmvRatioPct,
        ...(children && children.length > 0 ? { children } : {}),
      });
    });

    if (draft.length === 0) return [];

    const needTrafficRatios = draft.every((d) => d.trafficRatioPct === undefined || d.trafficRatioPct === 0);
    const needGmvRatios = draft.every((d) => d.gmvRatioPct === undefined || d.gmvRatioPct === 0);
    const computedTrafficRatios = needTrafficRatios
      ? normalizeRatiosTo100(draft.map((d) => d.trafficCount))
      : [];
    const computedGmvRatios = needGmvRatios
      ? normalizeRatiosTo100(draft.map((d) => d.gmvYuan))
      : [];

    return draft.map((d, idx) => ({
      id: d.id,
      name: d.name,
      color: d.color,
      trafficCount: d.trafficCount,
      trafficRatioPct: needTrafficRatios ? computedTrafficRatios[idx] : round2(d.trafficRatioPct ?? 0),
      gmvYuan: d.gmvYuan,
      gmvRatioPct: needGmvRatios ? computedGmvRatios[idx] : round2(d.gmvRatioPct ?? 0),
      ...(d.children ? { children: d.children } : {}),
    }));
  }

  parseCompassTrafficChannels(raw: unknown): LiveDataTrafficChannel[] {
    if (Array.isArray(raw)) {
      return this.parseCompassChannelList(raw);
    }
    if (!isRecord(raw) || hasApiError(raw)) return [];
    const data = isRecord(raw.data) ? raw.data : raw;
    if (Array.isArray(data)) {
      return this.parseCompassChannelList(data);
    }
    for (const key of ['channels', 'flow_source', 'entrance_list', 'source_list']) {
      if (Array.isArray(data[key])) {
        return this.parseCompassChannelList(data[key] as unknown[]);
      }
    }
    if (Array.isArray(data.natural_data) || Array.isArray(data.pay_data)) {
      const naturalItems = Array.isArray(data.natural_data) ? data.natural_data : [];
      const payItems = Array.isArray(data.pay_data) ? data.pay_data : [];

      const getChannelName = (entry: Record<string, unknown>): string =>
        String(
          CHANNEL_NAME_KEYS.map((k) => entry[k]).find((v) => v !== undefined && v !== null) ?? '',
        ).trim();

      const getBaseId = (entry: Record<string, unknown>, name: string): string =>
        String(
          entry.id ??
            entry.code ??
            entry.entrance_code ??
            entry.first_entrance_code ??
            entry.key ??
            name,
        ).trim();

      const naturalNames = new Set<string>();
      for (const item of naturalItems) {
        if (!isRecord(item)) continue;
        const name = getChannelName(item);
        if (name) naturalNames.add(name);
      }

      const normalizedPayItems = payItems.map((item) => {
        if (!isRecord(item)) return item;
        const name = getChannelName(item);
        if (!name || !naturalNames.has(name)) {
          return item;
        }
        const rawId = getBaseId(item, name);
        const nextName = name.endsWith('（付费）') ? name : `${name}（付费）`;
        return {
          ...item,
          id: `pay_${rawId || name}`,
          channel_name: nextName,
          ...(typeof item.name === 'string' ? { name: nextName } : {}),
          ...(typeof item.label === 'string' ? { label: nextName } : {}),
          ...(typeof item.entrance_name === 'string' ? { entrance_name: nextName } : {}),
          ...(typeof item.index_display === 'string' ? { index_display: nextName } : {}),
          ...(typeof item.title === 'string' ? { title: nextName } : {}),
        };
      });

      return this.parseCompassChannelList([...naturalItems, ...normalizedPayItems]);
    }
    return [];
  }

  parseQianchuanStatQuery(
    reqFrom: string,
    raw: unknown,
  ): {
    metrics?: Partial<Record<LiveDataMetricKey, number>>;
    channels?: LiveDataTrafficChannel[];
    sourceTotalGmv?: number;
    funnel?: LiveDataQianchuanFunnel;
    qianchuanTrend?: LiveDataQianchuanTrendPoint[];
    payUsersExact?: boolean;
    anchorId?: string;
    liveStatus?: string;
    roomTitle?: string;
  } {
    if (!isRecord(raw) || hasApiError(raw)) return {};
    const data = isRecord(raw.data) ? raw.data : raw;
    const statsData = isRecord(data.StatsData) ? data.StatsData : isRecord(data.stats_data) ? data.stats_data : data;

    const rows = Array.isArray(statsData.Rows)
      ? statsData.Rows
      : Array.isArray(statsData.rows)
        ? statsData.rows
        : Array.isArray(data.list)
          ? data.list
          : [];
    const totals = isRecord(statsData.Totals)
      ? statsData.Totals
      : isRecord(statsData.totals)
        ? statsData.totals
        : isRecord(data.total)
          ? data.total
          : isRecord(rows[0]) && isRecord((rows[0] as Record<string, unknown>).Metrics)
            ? ((rows[0] as Record<string, unknown>).Metrics as Record<string, unknown>)
            : data;

    const normalizedReq = String(reqFrom ?? '').trim();

    if (normalizedReq === 'init' || normalizedReq === 'board_room_detail') {
      const firstRow = isRecord(rows[0]) ? rows[0] : undefined;
      const dims =
        firstRow && isRecord(firstRow.Dimensions)
          ? firstRow.Dimensions
          : firstRow || (isRecord(totals) ? totals : data);
      const rawAnchor = extractQcId(dims, ['room_with_anchor_id', 'anchor_id']);
      const anchorId =
        rawAnchor && rawAnchor !== '0' && rawAnchor !== '-1' ? rawAnchor : undefined;
      const statusField = dims.room_status;
      let liveStatus: string | undefined;
      if (isRecord(statusField)) {
        const valStr =
          typeof statusField.ValueStr === 'string'
            ? statusField.ValueStr.trim()
            : typeof statusField.value_str === 'string'
              ? statusField.value_str.trim()
              : '';
        if (valStr && !/^\d+$/.test(valStr)) {
          liveStatus = valStr;
        } else {
          liveStatus = mapCompassLiveStatus(statusField.Value ?? statusField.value ?? valStr);
        }
      } else if (statusField !== undefined) {
        liveStatus = mapCompassLiveStatus(statusField);
      }
      const roomTitle = extractQcString(dims, ['room_with_anchor_name', 'anchor_name']);
      return {
        ...(anchorId ? { anchorId } : {}),
        ...(liveStatus ? { liveStatus } : {}),
        ...(roomTitle ? { roomTitle } : {}),
      };
    }

    if (normalizedReq === 'totalTrend' || normalizedReq === 'board_roi2_total_trend_next') {
      const byTs = new Map<number, LiveDataQianchuanTrendPoint>();
      for (const row of rows) {
        if (!isRecord(row)) continue;
        const dims = isRecord(row.Dimensions) ? row.Dimensions : row;
        const mets = isRecord(row.Metrics) ? row.Metrics : row;
        const parsedTime = parseQc5MinTimestamp(dims.stat_time_5_minute);
        if (!parsedTime) continue;
        const payAmt1hYuan = round2(
          Math.max(
            0,
            extractQcNumber(mets, [
              'total_order_settle_amount_realtime_for_roi2_1h',
              'total_order_settle_amount_realtime_for_overall_roi2_1h',
            ]) ?? 0,
          ),
        );
        const roi1h = round2(
          Math.max(
            0,
            extractQcNumber(mets, [
              'real_total_prepay_and_pay_settle_realtime_overall_roi2_1h',
              'total_prepay_and_pay_settle_realtime_overall_roi2_1h',
            ]) ?? 0,
          ),
        );
        byTs.set(parsedTime.ts, {
          ts: parsedTime.ts,
          label: parsedTime.label,
          payAmt1hYuan,
          roi1h,
        });
      }
      const qianchuanTrend = Array.from(byTs.values())
        .sort((a, b) => a.ts - b.ts)
        .slice(-MAX_QC_TREND_POINTS);
      return qianchuanTrend.length > 0 ? { qianchuanTrend } : {};
    }

    if (normalizedReq === 'sourceChannel' || normalizedReq === 'board_roi2_source') {
      const parsedRows: Array<{
        id: string;
        name: string;
        trafficCount: number;
        gmvYuan: number;
      }> = [];
      rows.forEach((row, idx) => {
        if (!isRecord(row)) return;
        const dims = isRecord(row.Dimensions) ? row.Dimensions : row;
        const mets = isRecord(row.Metrics) ? row.Metrics : row;
        const rawCode = extractQcString(dims, ['combined_first_compass_entrance_code', 'entrance_code', 'id']);
        const rawName = isRecord(dims.combined_first_compass_entrance_code)
          ? extractQcString(dims.combined_first_compass_entrance_code, ['ValueStr', 'label', 'name'])
          : undefined;
        const name =
          rawName ||
          (rawCode && QC_ENTRANCE_NAME_FALLBACK[rawCode]) ||
          extractQcString(dims, ['entrance_name', 'channel_name', 'name']) ||
          rawCode ||
          `渠道${idx + 1}`;
        const id = rawCode || name;
        const trafficCount = Math.max(
          0,
          Math.round(
            extractQcNumber(mets, ['total_live_watch_cnt_for_roi2', 'live_watch_cnt_for_roi2', 'watch_cnt']) ?? 0,
          ),
        );
        const gmvYuan = round2(
          Math.max(
            0,
            extractQcNumber(mets, ['total_live_pay_amt_for_roi2', 'live_pay_amt_for_roi2', 'pay_amt']) ?? 0,
          ),
        );
        parsedRows.push({ id, name, trafficCount, gmvYuan });
      });

      if (parsedRows.length === 0) return {};
      const trafficRatios = normalizeRatiosTo100(parsedRows.map((r) => r.trafficCount));
      const gmvRatios = normalizeRatiosTo100(parsedRows.map((r) => r.gmvYuan));

      const channels: LiveDataTrafficChannel[] = parsedRows.map((row, idx) => ({
        id: row.id,
        name: row.name,
        color: CHANNEL_COLORS[idx % CHANNEL_COLORS.length],
        trafficCount: row.trafficCount,
        trafficRatioPct: trafficRatios[idx],
        gmvYuan: row.gmvYuan,
        gmvRatioPct: gmvRatios[idx],
      }));
      const totalsGmv = extractQcNumber(totals, [
        'total_live_pay_amt_for_roi2',
        'live_pay_amt_for_roi2',
        'pay_amt',
      ]);
      const sourceTotalGmv =
        totalsGmv !== undefined && totalsGmv >= 0
          ? round2(totalsGmv)
          : round2(parsedRows.reduce((sum, r) => sum + r.gmvYuan, 0));
      return { channels, sourceTotalGmv };
    }

    if (normalizedReq === 'funnelModule' || normalizedReq === 'board_roi2_funnel_core') {
      const rawExposureCount = extractQcNumber(totals, [
        'live_show_count_for_roi2',
        'total_show_cnt_for_roi2',
        'total_live_show_cnt_for_roi2',
        'live_show_cnt_for_roi2',
        'exposure_count',
        'show_cnt',
      ]);
      const exposureCount = Math.max(0, Math.round(rawExposureCount ?? 0));
      const rawWatchCount = extractQcNumber(totals, [
        'live_watch_count_for_roi2',
        'live_watch_cnt_for_roi2',
        'total_live_watch_cnt_for_roi2',
        'live_watch_ucount_for_roi2',
        'watch_count',
      ]);
      const watchCount = Math.max(0, Math.round(rawWatchCount ?? 0));
      const rawExposureWatchRate = extractQcNumber(totals, [
        'total_show_to_watch_rate_for_roi2',
        'exposure_watch_rate',
        'show_to_watch_rate',
      ]);
      const exposureWatchRatePct =
        rawExposureWatchRate !== undefined
          ? round2(rawExposureWatchRate)
          : exposureCount > 0
            ? round2((watchCount / exposureCount) * 100)
            : 0;
      const productClickCount = extractQcNumber(totals, [
        'live_product_click_count_for_roi2',
        'product_click_count',
      ]);
      const productClickRatePct = extractQcNumber(totals, [
        'total_watch_to_product_click_rate_for_roi2',
        'live_watch_to_product_click_rate_for_roi2',
        'product_click_rate',
        'click_rate',
      ]);
      const clickPayRatePct = extractQcNumber(totals, [
        'total_product_click_to_pay_rate_realtime_for_roi2',
        'total_product_click_to_pay_rate_for_roi2',
        'live_product_click_to_pay_rate_for_roi2',
        'click_to_pay_rate_for_roi2',
        'click_pay_rate',
      ]);
      const rawPayOrderCount = extractQcNumber(totals, [
        'total_pay_order_count_for_roi2',
        'total_pay_order_count_realtime_for_roi2',
        'total_pay_order_cnt_for_roi2',
        'pay_order_count',
      ]);
      const payOrderCount = Math.max(0, Math.round(rawPayOrderCount ?? 0));

      const funnel: LiveDataQianchuanFunnel = {
        exposureCount,
        exposureWatchRatePct,
        watchCount,
        ...(productClickCount !== undefined
          ? { productClickCount: Math.max(0, Math.round(productClickCount)) }
          : {}),
        ...(productClickRatePct !== undefined ? { productClickRatePct: round2(productClickRatePct) } : {}),
        ...(clickPayRatePct !== undefined ? { clickPayRatePct: round2(clickPayRatePct) } : {}),
        payOrderCount,
      };
      const metrics: Partial<Record<LiveDataMetricKey, number>> = {};
      if (rawExposureCount !== undefined) metrics.exposure_count = exposureCount;
      if (rawWatchCount !== undefined) metrics.watch_count = watchCount;
      if (productClickCount !== undefined) {
        metrics.product_click_count = Math.max(0, Math.round(productClickCount));
      }
      if (productClickRatePct !== undefined) metrics.watch_click_rate = round2(productClickRatePct);
      if (rawPayOrderCount !== undefined) metrics.pay_orders = payOrderCount;
      if (exposureWatchRatePct > 0) metrics.exposure_watch_rate = exposureWatchRatePct;
      if (clickPayRatePct !== undefined) metrics.click_pay_rate = round2(clickPayRatePct);
      return {
        funnel,
        ...(Object.keys(metrics).length > 0 ? { metrics } : {}),
      };
    }

    // Explicit allowlist for overview metric card to prevent unrelated statQuery tables
    // (plan/product/creative) from overwriting whole-room metrics.
    if (normalizedReq !== 'commonMetricCard' && normalizedReq !== 'board_roi2_overview_conf_next') {
      return {};
    }

    // commonMetricCard (`board_roi2_overview_conf_next`)
    const metrics: Partial<Record<LiveDataMetricKey, number>> = {};
    const assignments: Array<[LiveDataMetricKey, string[], 'round2' | 'int']> = [
      ['qc_cost', ['stat_cost_for_overall_roi2', 'stat_cost'], 'round2'],
      [
        'qc_order_cost',
        ['total_cost_per_pay_order_realtime_for_roi2', 'cost_per_pay_order'],
        'round2',
      ],
      [
        'gpm',
        ['total_live_pay_order_gpm_realtime_for_roi2', 'live_pay_order_gpm'],
        'round2',
      ],
      ['watch_pay_rate', ['live_watch_to_pay_rate_for_roi2'], 'round2'],
      ['online_users', ['room_pack_online_user_count', 'live_online_ucnt'], 'int'],
      ['exposure_watch_rate', ['total_show_to_watch_rate_for_roi2'], 'round2'],
      [
        'click_pay_rate',
        [
          'total_product_click_to_pay_rate_realtime_for_roi2',
          'total_product_click_to_pay_rate_for_roi2',
          'live_product_click_to_pay_rate_for_roi2',
          'click_to_pay_rate_for_roi2',
        ],
        'round2',
      ],
      [
        'qc_roi_1h',
        [
          'total_prepay_and_pay_settle_realtime_overall_roi2_1h',
          'total_prepay_and_pay_order_roi2_1h',
          'net_roi_1h',
          'overall_roi_1h',
          'roi2_1h',
          'total_pay_order_roi_1h',
        ],
        'round2',
      ],
      [
        'qc_pay_amt_1h',
        [
          'total_order_settle_amount_realtime_for_overall_roi2_1h',
          'total_prepay_and_pay_order_gmv_1h',
          'live_watch_pay_amt_1h',
          'total_pay_order_gmv_for_roi2_1h',
          'net_pay_amt_1h',
        ],
        'round2',
      ],
      [
        'gmv',
        ['total_pay_order_gmv_realtime_for_roi2', 'total_live_pay_amt_for_roi2'],
        'round2',
      ],
      [
        'pay_users',
        ['total_live_pay_ucount_for_roi2', 'live_pay_ucount_for_roi2', 'pay_ucnt', 'pay_ucount'],
        'int',
      ],
      [
        'pay_orders',
        ['total_pay_order_count_realtime_for_roi2', 'total_pay_order_count_for_roi2'],
        'int',
      ],
      ['watch_count', ['live_watch_ucount_for_roi2', 'live_watch_count_for_roi2'], 'int'],
    ];

    for (const [metricKey, keys, mode] of assignments) {
      const value = extractQcNumber(totals, keys);
      if (value !== undefined) {
        metrics[metricKey] = mode === 'int' ? Math.round(value) : round2(value);
      }
    }

    let payUsersExact: boolean | undefined;
    if (metrics.pay_users !== undefined) {
      payUsersExact = true;
    } else {
      const watchUcount = extractQcNumber(totals, ['live_watch_ucount_for_roi2']);
      const watchPayRatePct = metrics.watch_pay_rate;
      if (
        watchUcount !== undefined &&
        watchUcount > 0 &&
        watchPayRatePct !== undefined &&
        watchPayRatePct >= 0
      ) {
        metrics.pay_users = Math.round((watchUcount * watchPayRatePct) / 100);
        payUsersExact = false;
      }
    }

    return Object.keys(metrics).length > 0
      ? {
          metrics,
          ...(payUsersExact !== undefined ? { payUsersExact } : {}),
        }
      : {};
  }

  ingestLiveControl(
    roomId: string,
    metrics: LiveConsoleMetricsSnapshot | null,
    products: LiveConsoleProductItem[],
    roomTitle?: string,
  ): LiveAggregatedScreenData {
    const cleanRoomId = String(roomId ?? '').trim();
    const incomingIsPlaceholder = isPlaceholderRoomId(cleanRoomId);
    const hasRealActiveRoom = Boolean(this.activeRoomId && !isPlaceholderRoomId(this.activeRoomId));

    let targetRoomId = cleanRoomId;
    let migratedPlaceholderMetrics: Partial<Record<LiveDataMetricKey, number>> | undefined;
    let migratedLiveControlPayUsersExact: boolean | undefined;
    let migratedLiveStatus: string | undefined;
    let migratedRoomTitle: string | undefined;
    let migratedLiveControlUpdatedAt: number | undefined;

    if (incomingIsPlaceholder && hasRealActiveRoom) {
      targetRoomId = this.activeRoomId;
    } else if (
      !incomingIsPlaceholder &&
      this.activeRoomId &&
      isPlaceholderRoomId(this.activeRoomId)
    ) {
      const placeholderState = this.rooms.get(this.activeRoomId);
      if (placeholderState) {
        migratedPlaceholderMetrics = { ...placeholderState.liveControlMetrics };
        migratedLiveControlPayUsersExact = placeholderState.liveControlPayUsersExact;
        migratedLiveStatus = placeholderState.liveStatus;
        migratedRoomTitle = placeholderState.roomTitle;
        migratedLiveControlUpdatedAt = placeholderState.sources.liveControlUpdatedAt;
        this.rooms.delete(this.activeRoomId);
      }
    }

    const state = this.getOrCreateRoom(targetRoomId, true);
    const now = Date.now();
    if (migratedPlaceholderMetrics) {
      state.liveControlMetrics = {
        ...migratedPlaceholderMetrics,
        ...state.liveControlMetrics,
      };
    }
    if (
      migratedLiveControlPayUsersExact !== undefined &&
      state.liveControlPayUsersExact === undefined
    ) {
      state.liveControlPayUsersExact = migratedLiveControlPayUsersExact;
    }
    if (migratedLiveStatus && !state.liveStatus) {
      state.liveStatus = migratedLiveStatus;
    }
    if (migratedRoomTitle && !state.roomTitle) {
      state.roomTitle = migratedRoomTitle;
    }
    if (migratedLiveControlUpdatedAt && !state.sources.liveControlUpdatedAt) {
      state.sources.liveControlUpdatedAt = migratedLiveControlUpdatedAt;
    }
    if (roomTitle) state.roomTitle = roomTitle;

    const isCumulative =
      !metrics?.granularity ||
      metrics.granularity === 'cumulative' ||
      metrics.granularity === 'unknown';

    if (metrics) {
      if (metrics.liveStatus) {
        state.liveStatus = metrics.liveStatus;
      }
      if (Number.isFinite(metrics.onlineUserCount)) {
        state.liveControlMetrics.online_users = Math.round(metrics.onlineUserCount);
      }
    }

    const productsPayOrdersSum =
      Array.isArray(products) && products.length > 0
        ? Math.round(
            products.reduce(
              (sum, item) =>
                sum +
                (Number.isFinite(item?.payOrderNum) && item.payOrderNum > 0
                  ? item.payOrderNum
                  : 0),
              0,
            ),
          )
        : undefined;
    let lcPayOrders: number | undefined;
    if (
      typeof metrics?.productTotalOrders === 'number' &&
      Number.isFinite(metrics.productTotalOrders) &&
      metrics.productTotalOrders >= 0
    ) {
      lcPayOrders =
        metrics.productTotalOrders === 0 &&
        productsPayOrdersSum !== undefined &&
        productsPayOrdersSum > 0
          ? productsPayOrdersSum
          : Math.round(metrics.productTotalOrders);
    } else if (productsPayOrdersSum !== undefined) {
      lcPayOrders = productsPayOrdersSum;
    }
    if (
      lcPayOrders !== undefined &&
      (lcPayOrders > 0 || state.liveControlMetrics.pay_orders === undefined)
    ) {
      state.liveControlMetrics.pay_orders = lcPayOrders;
    }
    if (
      lcPayOrders !== undefined &&
      (lcPayOrders > 0 || state.liveControlMetrics.pay_items === undefined)
    ) {
      state.liveControlMetrics.pay_items = lcPayOrders;
    }

    if (metrics && isCumulative) {
      if (Number.isFinite(metrics.cumulativeGmvYuan)) {
        state.liveControlMetrics.gmv = round2(metrics.cumulativeGmvYuan);
      }
      if (
        typeof metrics.userPayAmtYuan === 'number' &&
        Number.isFinite(metrics.userPayAmtYuan) &&
        metrics.userPayAmtYuan >= 0
      ) {
        state.liveControlMetrics.user_pay_amt = round2(metrics.userPayAmtYuan);
      }
      if (Number.isFinite(metrics.watchPayRatePct)) {
        state.liveControlMetrics.watch_pay_rate = round2(metrics.watchPayRatePct);
      }
      if (Number.isFinite(metrics.newFansCount)) {
        state.liveControlMetrics.new_fans = Math.round(metrics.newFansCount);
      }
      if (Number.isFinite(metrics.avgWatchDurationSec)) {
        state.liveControlMetrics.avg_watch_duration = Math.round(metrics.avgWatchDurationSec);
      }

      const hasExactWatch =
        typeof metrics.exactWatchUcnt === 'number' &&
        Number.isFinite(metrics.exactWatchUcnt) &&
        metrics.exactWatchUcnt > 0;
      if (hasExactWatch) {
        state.liveControlMetrics.watch_count = Math.round(metrics.exactWatchUcnt!);
      }

      const hasExactPayUsers =
        typeof metrics.exactPayUsers === 'number' &&
        Number.isFinite(metrics.exactPayUsers) &&
        metrics.exactPayUsers >= 0;
      if (hasExactPayUsers) {
        state.liveControlMetrics.pay_users = Math.round(metrics.exactPayUsers!);
        state.liveControlPayUsersExact = true;
      }

      if (!hasExactWatch || !hasExactPayUsers) {
        let watchBase = hasExactWatch ? Math.round(metrics.exactWatchUcnt!) : 0;

        if (!hasExactWatch) {
          const productsGmvSum =
            Array.isArray(products) && products.length > 0
              ? round2(
                  products.reduce(
                    (sum, item) =>
                      sum +
                      (Number.isFinite(item?.payOrderGmvYuan) && item.payOrderGmvYuan > 0
                        ? item.payOrderGmvYuan
                        : 0),
                    0,
                  ),
                )
              : 0;
          const productGmvCandidate =
            typeof metrics.productTotalGmvYuan === 'number' &&
            Number.isFinite(metrics.productTotalGmvYuan) &&
            metrics.productTotalGmvYuan > 0
              ? metrics.productTotalGmvYuan
              : productsGmvSum;
          const cumulativeGmv =
            Number.isFinite(metrics.cumulativeGmvYuan) && metrics.cumulativeGmvYuan > 0
              ? metrics.cumulativeGmvYuan
              : 0;
          const useProductGmv =
            productGmvCandidate > 0 &&
            (cumulativeGmv <= 0 ||
              Math.abs(productGmvCandidate - cumulativeGmv) / cumulativeGmv <= 0.15);
          const gmvForIdentity = useProductGmv ? productGmvCandidate : cumulativeGmv;

          if (
            gmvForIdentity > 0 &&
            Number.isFinite(metrics.uvValueYuan) &&
            metrics.uvValueYuan > 0
          ) {
            watchBase = gmvForIdentity / metrics.uvValueYuan;
            state.liveControlMetrics.watch_count = Math.max(1, Math.round(watchBase));
          }
        }

        if (
          !hasExactPayUsers &&
          watchBase > 0 &&
          Number.isFinite(metrics.watchPayRatePct) &&
          metrics.watchPayRatePct >= 0
        ) {
          let derivedPayUsers = Math.round(watchBase * (metrics.watchPayRatePct / 100));
          if (
            derivedPayUsers === 0 &&
            metrics.watchPayRatePct > 0 &&
            (state.liveControlMetrics.pay_orders ?? 0) > 0
          ) {
            derivedPayUsers = 1;
          }
          if (
            (state.liveControlMetrics.pay_orders ?? 0) > 0 &&
            derivedPayUsers > state.liveControlMetrics.pay_orders!
          ) {
            derivedPayUsers = state.liveControlMetrics.pay_orders!;
          }
          state.liveControlMetrics.pay_users = Math.max(0, derivedPayUsers);
          state.liveControlPayUsersExact = false;
        }
      }
    }

    state.sources.liveControlUpdatedAt = now;
    state.updatedAt = now;
    this.scheduleSessionPersist();
    return this.buildSnapshot(state);
  }

  ingestCompassPayload(
    roomId: string,
    payload: CompassBridgePayload,
    tabId?: number,
  ): LiveAggregatedScreenData {
    const effectiveRoomId = String(payload.roomId || roomId || this.activeRoomId).trim();
    const state = this.getOrCreateRoom(effectiveRoomId, false);
    if (payload.kind === 'product') {
      return this.buildSnapshot(state);
    }
    const now = payload.capturedAt ?? Date.now();

    if (typeof tabId === 'number') {
      for (const other of this.rooms.values()) {
        if (other.roomId !== state.roomId && other.compassTabId === tabId) {
          other.compassTabId = undefined;
          other.sources.compassTabOpen = false;
        }
      }
      state.compassTabId = tabId;
      state.sources.compassTabOpen = true;
    }

    const apiErr = hasApiError(payload.data);
    if (apiErr) {
      if (!(payload.kind === 'core_data' && isOptionalCompassExtendedCoreUrl(payload.url))) {
        state.lastError = `compass(${payload.kind}): ${apiErr}`;
      }
      state.updatedAt = now;
      this.scheduleSessionPersist();
      return this.buildSnapshot(state);
    }

    if (payload.kind === 'core_data') {
      const parsed = this.parseCompassCoreData(payload.data);
      const watchUcnt = this.parseCompassCoreWatchUcnt(payload.data);
      if (Object.keys(parsed).length > 0 || watchUcnt !== undefined) {
        if (Object.keys(parsed).length > 0) {
          state.compassMetrics = { ...state.compassMetrics, ...parsed };
        }
        if (watchUcnt !== undefined) {
          state.compassWatchUcnt = watchUcnt;
        }
        state.sources.compassUpdatedAt = now;
        state.lastError = undefined;
      }
    } else if (payload.kind === 'basic_base_info') {
      const parsed = this.parseCompassBasicBaseInfo(payload.data);
      let updatedBasic = false;
      if (Object.keys(parsed.metrics).length > 0) {
        state.compassBasicMetrics = { ...state.compassBasicMetrics, ...parsed.metrics };
        updatedBasic = true;
      }
      if (parsed.watchUcnt !== undefined) {
        state.compassBasicWatchUcnt = parsed.watchUcnt;
        updatedBasic = true;
      }
      if (parsed.liveStatus && !state.liveStatus) {
        state.liveStatus = parsed.liveStatus;
        updatedBasic = true;
      }
      if (parsed.roomTitle && !state.roomTitle) {
        state.roomTitle = parsed.roomTitle;
        updatedBasic = true;
      }
      if (parsed.liveStartTime && !state.liveStartTime) {
        state.liveStartTime = parsed.liveStartTime;
        updatedBasic = true;
      }
      if (updatedBasic) {
        state.sources.compassUpdatedAt = now;
        state.lastError = undefined;
      }
    } else if (payload.kind === 'blend_trend_v3') {
      const points = this.parseCompassTrendSeries(payload.data);
      if (points.length > 0) {
        state.onlineTrend = points;
        state.sources.compassUpdatedAt = now;
        state.lastError = undefined;
      }
    } else if (payload.kind === 'live_base_info') {
      if (isRecord(payload.data)) {
        const inner = isRecord(payload.data.data) ? payload.data.data : payload.data;
        const statusText = mapCompassLiveStatus(inner.live_status);
        if (statusText) state.liveStatus = statusText;
        const parsedStartTime = normalizeLiveStartTime(inner.live_start_time);
        if (parsedStartTime) state.liveStartTime = parsedStartTime;
        if (typeof inner.nickname === 'string' && inner.nickname.trim()) {
          const trimmedNickname = inner.nickname.trim();
          state.anchorNickname = trimmedNickname;
          if (!state.roomTitle) {
            state.roomTitle = trimmedNickname;
          }
        }
        state.sources.compassUpdatedAt = now;
        state.lastError = undefined;
      }
    } else if (payload.kind === 'traffic_channels') {
      const incomingSource = payload.source === 'dom' ? 'dom' : 'api';
      let updatedTraffic = false;
      if (incomingSource === 'api') {
        const flowMetrics = this.parseCompassFlowMetrics(payload.data);
        if (Object.keys(flowMetrics).length > 0) {
          state.compassFlowMetrics = { ...state.compassFlowMetrics, ...flowMetrics };
          updatedTraffic = true;
        }
      }
      const channels = this.parseCompassTrafficChannels(payload.data);
      if (channels.length > 0) {
        // Never allow flat DOM fallback scrape to overwrite real API channels
        if (incomingSource === 'api' || state.compassChannelsSource !== 'api') {
          state.compassChannels = channels;
          state.compassChannelsSource = incomingSource;
          updatedTraffic = true;
        }
      }
      if (updatedTraffic) {
        state.sources.compassUpdatedAt = now;
        state.lastError = undefined;
      }
    }

    state.updatedAt = now;
    this.scheduleSessionPersist();
    return this.buildSnapshot(state);
  }

  ingestQianchuanPayload(
    roomId: string,
    payload: QianchuanBridgePayload,
    tabId?: number,
  ): LiveAggregatedScreenData {
    const cleanAavid = String(payload.aavid || '').trim();
    const explicitPayloadRoomId = typeof payload.roomId === 'string' ? payload.roomId.trim() : '';
    const cleanRoomId = String(explicitPayloadRoomId || roomId || this.activeRoomId).trim();
    if (cleanAavid) this.setDetectedQianchuanAavid(cleanAavid);
    // Only record detected Qianchuan room when reported directly by an open Qianchuan tab
    if (typeof tabId === 'number' && explicitPayloadRoomId) {
      this.detectedQianchuanRoomId = explicitPayloadRoomId;
      this.detectedQianchuanTabId = tabId;
    }

    const state = this.getOrCreateRoom(cleanRoomId || this.activeRoomId || 'default', false);
    const now = payload.capturedAt ?? Date.now();

    if (typeof tabId === 'number') {
      for (const other of this.rooms.values()) {
        if (other.roomId !== state.roomId && other.qianchuanTabId === tabId) {
          other.qianchuanTabId = undefined;
          const recentDirect =
            typeof other.sources.qianchuanUpdatedAt === 'number' &&
            now - other.sources.qianchuanUpdatedAt < 120_000;
          if (!recentDirect) {
            other.sources.qianchuanConnected = false;
          }
        }
      }
      state.qianchuanTabId = tabId;
      state.sources.qianchuanConnected = true;
    }

    const apiErr =
      payload.reqFrom !== 'meta' && payload.data !== null && payload.data !== undefined
        ? hasApiError(payload.data)
        : null;

    const isStorableTemplateReq =
      (QC_DIRECT_REQ_FROMS as readonly string[]).includes(payload.reqFrom) ||
      payload.reqFrom === 'init';

    if (
      isStorableTemplateReq &&
      !apiErr &&
      payload.data !== null &&
      payload.data !== undefined &&
      isRecord(payload.requestBody) &&
      Object.keys(payload.requestBody).length > 0
    ) {
      const bodyAnchorId = extractAnchorIdFromBody(payload.requestBody);
      if (bodyAnchorId && cleanRoomId) {
        this.cacheAnchorId(cleanRoomId, bodyAnchorId);
      }
      const nextRoomId = cleanRoomId || undefined;
      const nextAavid = cleanAavid || undefined;
      const prevTpl = this.qcTemplates[payload.reqFrom];
      const unchanged =
        Boolean(prevTpl) &&
        prevTpl.capturedRoomId === nextRoomId &&
        prevTpl.capturedAavid === nextAavid &&
        JSON.stringify(prevTpl.body) === JSON.stringify(payload.requestBody);
      if (!unchanged) {
        this.qcTemplates[payload.reqFrom] = {
          body: payload.requestBody,
          capturedRoomId: nextRoomId,
          capturedAavid: nextAavid,
          capturedAt: now,
        };
        void this.persistTemplates();
      }
    }

    if (payload.reqFrom === 'meta' || payload.data === null || payload.data === undefined) {
      state.updatedAt = now;
      this.scheduleSessionPersist();
      return this.buildSnapshot(state);
    }

    if (apiErr) {
      state.lastError = `qianchuan(${payload.reqFrom}): ${apiErr}`;
      state.updatedAt = now;
      this.scheduleSessionPersist();
      return this.buildSnapshot(state);
    }

    const parsed = this.parseQianchuanStatQuery(payload.reqFrom, payload.data);
    const isFunnelReq =
      payload.reqFrom === 'funnelModule' || payload.reqFrom === 'board_roi2_funnel_core';
    let updatedAny = false;
    if (parsed.anchorId && cleanRoomId) {
      this.cacheAnchorId(cleanRoomId, parsed.anchorId);
      updatedAny = true;
    }
    if (parsed.liveStatus) {
      state.liveStatus = parsed.liveStatus;
      updatedAny = true;
    }
    if (parsed.roomTitle && !state.roomTitle) {
      state.roomTitle = parsed.roomTitle;
    }
    if (parsed.metrics && Object.keys(parsed.metrics).length > 0) {
      if (isFunnelReq) {
        state.qianchuanFunnelMetrics = { ...state.qianchuanFunnelMetrics, ...parsed.metrics };
      } else {
        state.qianchuanMetrics = { ...state.qianchuanMetrics, ...parsed.metrics };
        if (parsed.metrics.pay_users !== undefined && parsed.payUsersExact !== undefined) {
          state.qcPayUsersExact = parsed.payUsersExact;
        }
      }
      updatedAny = true;
    }
    if (parsed.qianchuanTrend && parsed.qianchuanTrend.length > 0) {
      state.qianchuanTrend = parsed.qianchuanTrend;
      updatedAny = true;
    }
    if (parsed.channels && parsed.channels.length > 0) {
      state.qianchuanChannels = parsed.channels;
      updatedAny = true;
    }
    if (typeof parsed.sourceTotalGmv === 'number' && Number.isFinite(parsed.sourceTotalGmv)) {
      state.qcSourceTotalGmv = parsed.sourceTotalGmv;
      updatedAny = true;
    }
    if (parsed.funnel) {
      state.qianchuanFunnel = {
        ...parsed.funnel,
        ...(state.qianchuanMetrics.qc_cost !== undefined ? { costYuan: state.qianchuanMetrics.qc_cost } : {}),
        ...(state.qianchuanMetrics.qc_roi_1h !== undefined ? { roi1h: state.qianchuanMetrics.qc_roi_1h } : {}),
        ...(state.qianchuanMetrics.qc_pay_amt_1h !== undefined
          ? { payAmt1hYuan: state.qianchuanMetrics.qc_pay_amt_1h }
          : {}),
        ...(state.qianchuanMetrics.qc_order_cost !== undefined
          ? { orderCostYuan: state.qianchuanMetrics.qc_order_cost }
          : {}),
      };
      updatedAny = true;
    } else if (state.qianchuanFunnel && parsed.metrics) {
      state.qianchuanFunnel = {
        ...state.qianchuanFunnel,
        ...(state.qianchuanMetrics.qc_cost !== undefined ? { costYuan: state.qianchuanMetrics.qc_cost } : {}),
        ...(state.qianchuanMetrics.qc_roi_1h !== undefined ? { roi1h: state.qianchuanMetrics.qc_roi_1h } : {}),
        ...(state.qianchuanMetrics.qc_pay_amt_1h !== undefined
          ? { payAmt1hYuan: state.qianchuanMetrics.qc_pay_amt_1h }
          : {}),
        ...(state.qianchuanMetrics.qc_order_cost !== undefined
          ? { orderCostYuan: state.qianchuanMetrics.qc_order_cost }
          : {}),
      };
    }

    if (updatedAny) {
      state.sources.qianchuanUpdatedAt = now;
      state.sources.qianchuanConnected = true;
      state.lastError = undefined;
    }
    state.updatedAt = now;
    this.scheduleSessionPersist();
    return this.buildSnapshot(state);
  }

  discoverQianchuanAavid(
    roomId: string,
    preferredNames?: string[],
    fetcher: typeof fetch = fetch,
    timeoutMs = 8_000,
    force = false,
  ): Promise<string | undefined> {
    const cleanRoomId = String(roomId ?? '').trim();
    const hasRealRoom = Boolean(cleanRoomId && !isPlaceholderRoomId(cleanRoomId));
    const dedupeKey = hasRealRoom ? cleanRoomId : '__default__';

    const existing = this.inFlightAavidDiscovery.get(dedupeKey);
    if (existing) {
      return existing;
    }

    if (!force) {
      const now = Date.now();
      if (now - this.lastAavidDiscoveryGlobalUnauthAt < AAVID_DISCOVERY_FAILURE_COOLDOWN_MS) {
        return Promise.resolve(undefined);
      }
      const roomFailedAt = this.lastAavidDiscoveryFailedAtByKey.get(dedupeKey) ?? 0;
      if (now - roomFailedAt < AAVID_DISCOVERY_FAILURE_COOLDOWN_MS) {
        return Promise.resolve(undefined);
      }
    }

    const run = (async (): Promise<string | undefined> => {
      await this.ensureLiveDataDnrRules().catch(() => undefined);

      const listUrl =
        'https://qianchuan.jinritemai.com/ad/api/v1/account/user-list?keyword=&limit=100&page=1';
      const listTimeout = createTimeoutAbort(timeoutMs);
      let accounts: QianchuanAccountCandidate[] = [];
      try {
        const resp = await fetcher(listUrl, {
          credentials: 'include',
          cache: 'no-store',
          signal: listTimeout.signal,
        });
        if (!resp.ok) {
          this.lastAavidDiscoveryGlobalUnauthAt = Date.now();
          return undefined;
        }
        const json = (await resp.json()) as unknown;
        if (hasApiError(json)) {
          this.lastAavidDiscoveryGlobalUnauthAt = Date.now();
          return undefined;
        }
        const dataObj = isRecord(json) && isRecord(json.data) ? json.data : json;
        const rawList =
          isRecord(dataObj) && Array.isArray(dataObj.userAccountInfos)
            ? dataObj.userAccountInfos
            : [];
        accounts = rawList
          .map((entry): QianchuanAccountCandidate | null => {
            if (!isRecord(entry)) return null;
            const rawId = entry.id;
            const id =
              typeof rawId === 'string'
                ? rawId.trim()
                : typeof rawId === 'number' && Number.isFinite(rawId)
                  ? String(rawId)
                  : '';
            if (!id) return null;
            const name = typeof entry.name === 'string' ? entry.name.trim() : '';
            return { id, name };
          })
          .filter((item): item is QianchuanAccountCandidate => item !== null);
      } catch {
        this.lastAavidDiscoveryGlobalUnauthAt = Date.now();
        return undefined;
      } finally {
        listTimeout.cleanup();
      }

      if (accounts.length === 0) {
        this.lastAavidDiscoveryGlobalUnauthAt = Date.now();
        return undefined;
      }

      const roomState = hasRealRoom ? this.rooms.get(cleanRoomId) : undefined;
      const mergedPreferredNames = [
        ...(preferredNames || []),
        ...(roomState?.anchorNickname ? [roomState.anchorNickname] : []),
        ...(roomState?.roomTitle ? [roomState.roomTitle] : []),
      ];
      const ranked = rankQianchuanAccountCandidates(accounts, mergedPreferredNames);
      if (ranked.length === 0) {
        this.lastAavidDiscoveryGlobalUnauthAt = Date.now();
        return undefined;
      }

      if (hasRealRoom) {
        for (const cand of ranked.slice(0, MAX_AAVID_DISCOVERY_PROBES)) {
          const initUrl = `https://qianchuan.jinritemai.com/ad/api/data/v1/common/statQuery?reqFrom=init&aavid=${encodeURIComponent(cand.id)}&gfversion=1.0.0.435`;
          const initBody = buildDefaultQianchuanInitBody(cleanRoomId, cand.id);
          const initTimeout = createTimeoutAbort(timeoutMs);
          try {
            const resp = await fetcher(initUrl, {
              method: 'POST',
              credentials: 'include',
              cache: 'no-store',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(initBody),
              signal: initTimeout.signal,
            });
            if (!resp.ok) continue;
            const json = (await resp.json()) as unknown;
            if (hasApiError(json)) continue;
            const parsed = this.parseQianchuanStatQuery('init', json);
            if (parsed.anchorId) {
              this.ingestQianchuanPayload(cleanRoomId, {
                reqFrom: 'init',
                url: initUrl,
                aavid: cand.id,
                roomId: cleanRoomId,
                data: json,
              });
              this.lastAavidDiscoveryGlobalUnauthAt = 0;
              this.lastAavidDiscoveryFailedAtByKey.delete(dedupeKey);
              return cand.id;
            }
          } catch {
            // Try next candidate
          } finally {
            initTimeout.cleanup();
          }
        }
      }

      if (ranked[0] && (ranked[0].matchRank <= 1 || ranked.length === 1)) {
        this.setDetectedQianchuanAavid(ranked[0].id);
        this.lastAavidDiscoveryGlobalUnauthAt = 0;
        this.lastAavidDiscoveryFailedAtByKey.delete(dedupeKey);
        return ranked[0].id;
      }

      this.recordAavidDiscoveryRoomFailure(dedupeKey);
      return undefined;
    })();

    const tracked = run.finally(() => {
      if (this.inFlightAavidDiscovery.get(dedupeKey) === tracked) {
        this.inFlightAavidDiscovery.delete(dedupeKey);
      }
    });
    this.inFlightAavidDiscovery.set(dedupeKey, tracked);
    return tracked;
  }

  refreshDirectTier2(
    roomId: string,
    aavid?: string,
    fetcher: typeof fetch = fetch,
    timeoutMs = 8_000,
    options?: { preferredNames?: string[]; forceDiscoverAavid?: boolean },
  ): Promise<LiveAggregatedScreenData | null> {
    const cleanRoomId = String(roomId ?? '').trim();
    if (!cleanRoomId) return Promise.resolve(null);

    const existingInFlight = this.inFlightRefreshes.get(cleanRoomId);
    if (existingInFlight) {
      return existingInFlight;
    }

    const run = (async (): Promise<LiveAggregatedScreenData | null> => {
      await this.hydrateTemplates();
      await this.ensureLiveDataDnrRules().catch(() => undefined);
      const hadExisting = this.rooms.has(cleanRoomId);
      const errors: string[] = [];
      let anySucceeded = false;
      let anyQianchuanSucceeded = false;

      const tasks: Array<Promise<void>> = [];

      // 1. Compass live_base_info (no signature required)
      const liveBaseInfoPromise = (async () => {
        const url = `https://compass.jinritemai.com/compass_api/shop/live/live_screen/live_base_info?room_id=${encodeURIComponent(cleanRoomId)}`;
        const timeout = createTimeoutAbort(timeoutMs);
        try {
          const resp = await fetcher(url, {
            credentials: 'include',
            cache: 'no-store',
            signal: timeout.signal,
          });
          if (!resp.ok) {
            errors.push(`live_base_info HTTP ${resp.status}`);
            return;
          }
          const json = (await resp.json()) as unknown;
          const apiErr = hasApiError(json);
          if (apiErr) {
            errors.push(`live_base_info ${apiErr}`);
            return;
          }
          this.ingestCompassPayload(cleanRoomId, {
            kind: 'live_base_info',
            source: 'api',
            url,
            roomId: cleanRoomId,
            data: json,
          });
          anySucceeded = true;
        } catch (err) {
          errors.push(`live_base_info ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          timeout.cleanup();
        }
      })();
      tasks.push(liveBaseInfoPromise);

      // 2. Compass blend_trend_v3 (no signature required)
      tasks.push(
        (async () => {
          const url = `https://compass.jinritemai.com/compass_api/content_live/shop/live_screen/blend_trend_v3?date_type=16&room_id=${encodeURIComponent(cleanRoomId)}&index_selected=online_user_cnt,new_pay_amt&vertical_order=anchor,warn,record,bless,product,ad&version=qc`;
          const timeout = createTimeoutAbort(timeoutMs);
          try {
            const resp = await fetcher(url, {
              credentials: 'include',
              cache: 'no-store',
              signal: timeout.signal,
            });
            if (!resp.ok) {
              errors.push(`blend_trend_v3 HTTP ${resp.status}`);
              return;
            }
            const json = (await resp.json()) as unknown;
            const apiErr = hasApiError(json);
            if (apiErr) {
              errors.push(`blend_trend_v3 ${apiErr}`);
              return;
            }
            this.ingestCompassPayload(cleanRoomId, {
              kind: 'blend_trend_v3',
              source: 'api',
              url,
              roomId: cleanRoomId,
              data: json,
            });
            anySucceeded = true;
          } catch (err) {
            errors.push(`blend_trend_v3 ${err instanceof Error ? err.message : String(err)}`);
          } finally {
            timeout.cleanup();
          }
        })(),
      );

      // 2b. Compass flow_distribution (best-effort; silent fallback on failure so Qianchuan channels stay clean)
      tasks.push(
        (async () => {
          const url = `https://compass.jinritemai.com/compass_api/content_live/shop/live_screen/flow_distribution?room_id=${encodeURIComponent(cleanRoomId)}`;
          const timeout = createTimeoutAbort(timeoutMs);
          try {
            const resp = await fetcher(url, {
              credentials: 'include',
              cache: 'no-store',
              signal: timeout.signal,
            });
            if (!resp.ok) {
              return;
            }
            const json = (await resp.json()) as unknown;
            if (hasApiError(json)) {
              return;
            }
            if (this.parseCompassTrafficChannels(json).length === 0) {
              return;
            }
            this.ingestCompassPayload(cleanRoomId, {
              kind: 'traffic_channels',
              source: 'api',
              url,
              roomId: cleanRoomId,
              data: json,
            });
            if (this.hasApiCompassChannels(cleanRoomId)) {
              anySucceeded = true;
            }
          } catch {
            // Silent fallback: keep Qianchuan primary channels without showing a warning strip
          } finally {
            timeout.cleanup();
          }
        })(),
      );

      // 2c. Compass basic_live_screen/base_info (unsigned whole-room metrics; silent fallback on failure)
      tasks.push(
        (async () => {
          const url = `https://compass.jinritemai.com/compass_api/shop/live/basic_live_screen/base_info?room_id=${encodeURIComponent(cleanRoomId)}`;
          const timeout = createTimeoutAbort(timeoutMs);
          try {
            const resp = await fetcher(url, {
              credentials: 'include',
              cache: 'no-store',
              signal: timeout.signal,
            });
            if (!resp.ok) {
              return;
            }
            const json = (await resp.json()) as unknown;
            if (hasApiError(json)) {
              return;
            }
            const parsed = this.parseCompassBasicBaseInfo(json);
            const hasMetrics = Object.keys(parsed.metrics).length > 0;
            if (
              !hasMetrics &&
              parsed.watchUcnt === undefined &&
              !parsed.liveStatus &&
              !parsed.roomTitle &&
              !parsed.liveStartTime
            ) {
              return;
            }
            this.ingestCompassPayload(cleanRoomId, {
              kind: 'basic_base_info',
              source: 'api',
              url,
              roomId: cleanRoomId,
              data: json,
            });
            if (hasMetrics || parsed.watchUcnt !== undefined) {
              anySucceeded = true;
            }
          } catch {
            // Silent fallback: keep Live Control & Qianchuan metrics without showing a warning strip
          } finally {
            timeout.cleanup();
          }
        })(),
      );

      // 3. Qianchuan statQuery (auto-discovers aavid when missing/mismatched, resolves anchor_id via init, then runs templates)
      tasks.push(
        (async () => {
          try {
            const explicitAavid = String(aavid || '').trim();
            let effectiveAavid = explicitAavid || String(this.detectedQianchuanAavid || '').trim();
            const collectPreferredNames = (): string[] => {
              const roomState = this.rooms.get(cleanRoomId);
              return [
                ...(options?.preferredNames || []),
                ...(roomState?.anchorNickname ? [roomState.anchorNickname] : []),
                ...(roomState?.roomTitle ? [roomState.roomTitle] : []),
              ].filter((name) => Boolean(name && name.trim()));
            };

            if (!effectiveAavid) {
              if (!this.rooms.get(cleanRoomId)?.anchorNickname) {
                await liveBaseInfoPromise;
              }
              const hadAnchorBeforeDiscover = Boolean(this.getCachedAnchorId(cleanRoomId));
              const discovered = await this.discoverQianchuanAavid(
                cleanRoomId,
                collectPreferredNames(),
                fetcher,
                timeoutMs,
                Boolean(options?.forceDiscoverAavid),
              );
              if (discovered) {
                effectiveAavid = discovered;
                if (!hadAnchorBeforeDiscover && this.getCachedAnchorId(cleanRoomId)) {
                  anySucceeded = true;
                  anyQianchuanSucceeded = true;
                }
              }
            }

            if (!effectiveAavid) {
              return;
            }

            let anchorId = this.getCachedAnchorId(cleanRoomId);
            if (!anchorId) {
              const initUrl = `https://qianchuan.jinritemai.com/ad/api/data/v1/common/statQuery?reqFrom=init&aavid=${encodeURIComponent(effectiveAavid)}&gfversion=1.0.0.435`;
              const initBody = buildDefaultQianchuanInitBody(cleanRoomId, effectiveAavid);
              const initTimeout = createTimeoutAbort(timeoutMs);
              try {
                const resp = await fetcher(initUrl, {
                  method: 'POST',
                  credentials: 'include',
                  cache: 'no-store',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(initBody),
                  signal: initTimeout.signal,
                });
                if (resp.ok) {
                  const json = (await resp.json()) as unknown;
                  if (!hasApiError(json)) {
                    const parsedInit = this.parseQianchuanStatQuery('init', json);
                    if (parsedInit.anchorId || parsedInit.liveStatus || parsedInit.roomTitle) {
                      this.ingestQianchuanPayload(cleanRoomId, {
                        reqFrom: 'init',
                        url: initUrl,
                        aavid: effectiveAavid,
                        roomId: cleanRoomId,
                        data: json,
                      });
                      anchorId = this.getCachedAnchorId(cleanRoomId);
                      if (parsedInit.anchorId || parsedInit.liveStatus) {
                        anySucceeded = true;
                        anyQianchuanSucceeded = true;
                      }
                    }
                  }
                }
              } catch {
                // Do not fail downstream Qianchuan queries if init fails
              } finally {
                initTimeout.cleanup();
              }
            }

            if (!anchorId && !explicitAavid) {
              if (!this.rooms.get(cleanRoomId)?.anchorNickname) {
                await liveBaseInfoPromise;
              }
              const rediscovered = await this.discoverQianchuanAavid(
                cleanRoomId,
                collectPreferredNames(),
                fetcher,
                timeoutMs,
                Boolean(options?.forceDiscoverAavid),
              );
              if (rediscovered && rediscovered !== effectiveAavid) {
                effectiveAavid = rediscovered;
                anchorId = this.getCachedAnchorId(cleanRoomId);
                if (anchorId) {
                  anySucceeded = true;
                  anyQianchuanSucceeded = true;
                }
              }
            }

            await Promise.all(
              QC_DIRECT_REQ_FROMS.map(async (reqFrom) => {
                if (reqFrom === 'totalTrend' && !this.rooms.get(cleanRoomId)?.liveStartTime) {
                  await liveBaseInfoPromise;
                }
                const tpl = this.qcTemplates[reqFrom];
                const url = `https://qianchuan.jinritemai.com/ad/api/data/v1/common/statQuery?reqFrom=${encodeURIComponent(reqFrom)}&aavid=${encodeURIComponent(effectiveAavid)}&gfversion=1.0.0.435`;
                const liveStartTime = this.rooms.get(cleanRoomId)?.liveStartTime;
                let body: Record<string, unknown>;
                if (tpl) {
                  body = replaceTemplateIdentifiers(
                    tpl.body,
                    cleanRoomId,
                    effectiveAavid,
                    tpl.capturedRoomId,
                    tpl.capturedAavid,
                    anchorId,
                    extractAnchorIdFromBody(tpl.body),
                  ) as Record<string, unknown>;
                  const hasStartTime = typeof body.StartTime === 'string';
                  const hasEndTime = typeof body.EndTime === 'string';
                  if (reqFrom === 'totalTrend' || hasStartTime || hasEndTime) {
                    const now = new Date();
                    const isDifferentRoom = Boolean(
                      tpl.capturedRoomId && tpl.capturedRoomId !== cleanRoomId,
                    );
                    if (reqFrom === 'totalTrend' || hasStartTime) {
                      if (liveStartTime) {
                        body = { ...body, StartTime: liveStartTime };
                      } else if (
                        isDifferentRoom ||
                        typeof body.StartTime !== 'string' ||
                        !body.StartTime.trim()
                      ) {
                        body = { ...body, StartTime: `${formatLocalYmd(now)} 00:00:00` };
                      }
                    }
                    if (reqFrom === 'totalTrend' || hasEndTime) {
                      body = { ...body, EndTime: formatLocalDateTime(now) };
                    }
                  }
                } else {
                  body = buildDefaultQianchuanStatBody(
                    reqFrom,
                    cleanRoomId,
                    effectiveAavid,
                    anchorId,
                    liveStartTime,
                  );
                }
                const timeout = createTimeoutAbort(timeoutMs);
                try {
                  const resp = await fetcher(url, {
                    method: 'POST',
                    credentials: 'include',
                    cache: 'no-store',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body),
                    signal: timeout.signal,
                  });
                  if (!resp.ok) {
                    errors.push(`${reqFrom} HTTP ${resp.status}`);
                    return;
                  }
                  const json = (await resp.json()) as unknown;
                  const apiErr = hasApiError(json);
                  if (apiErr) {
                    errors.push(`${reqFrom} ${apiErr}`);
                    return;
                  }
                  this.ingestQianchuanPayload(cleanRoomId, {
                    reqFrom,
                    url,
                    aavid: effectiveAavid,
                    roomId: cleanRoomId,
                    data: json,
                  });
                  anySucceeded = true;
                  anyQianchuanSucceeded = true;
                } catch (err) {
                  errors.push(`${reqFrom} ${err instanceof Error ? err.message : String(err)}`);
                } finally {
                  timeout.cleanup();
                }
              }),
            );
          } finally {
            this.markQianchuanRefreshAttempted(cleanRoomId);
          }
        })(),
      );

      await Promise.all(tasks);

      if (!anySucceeded && !hadExisting) {
        return null;
      }

      const state = this.getOrCreateRoom(cleanRoomId, false);
      if (
        !anyQianchuanSucceeded &&
        state.qianchuanTabId === undefined &&
        (!state.sources.qianchuanUpdatedAt ||
          Date.now() - state.sources.qianchuanUpdatedAt > 120_000)
      ) {
        state.sources.qianchuanConnected = false;
      }
      if (errors.length > 0) {
        state.lastError = errors.join('; ');
      } else if (anySucceeded) {
        state.lastError = undefined;
      }
      if (anySucceeded) {
        state.updatedAt = Date.now();
      }
      this.scheduleSessionPersist();
      return this.buildSnapshot(state);
    })();

    const tracked = run.finally(() => {
      this.inFlightRefreshes.delete(cleanRoomId);
    });
    this.inFlightRefreshes.set(cleanRoomId, tracked);
    return tracked;
  }

  handleTabUpdated(tabId: number, url?: string): LiveAggregatedScreenData | null {
    let isCompassScreen = false;
    let isQianchuanBoard = false;
    let urlRoomId = '';
    if (url) {
      try {
        const parsed = new URL(url);
        isCompassScreen =
          parsed.hostname === 'compass.jinritemai.com' &&
          parsed.pathname.startsWith('/screen/live/');
        isQianchuanBoard =
          parsed.hostname === 'qianchuan.jinritemai.com' &&
          parsed.pathname.startsWith('/board-next');
        urlRoomId = (
          parsed.searchParams.get('live_room_id') ||
          parsed.searchParams.get('room_id') ||
          ''
        ).trim();
      } catch {
        // Malformed URL treated as navigated away
      }
    }

    let activeUpdated: LiveAggregatedScreenData | null = null;
    let anyChanged = false;
    const hasSpecificActiveRoom = Boolean(
      this.activeRoomId && !isPlaceholderRoomId(this.activeRoomId),
    );

    if (
      this.detectedQianchuanTabId === tabId &&
      (!isQianchuanBoard || (urlRoomId && urlRoomId !== this.detectedQianchuanRoomId))
    ) {
      this.detectedQianchuanRoomId = undefined;
      this.detectedQianchuanTabId = undefined;
      anyChanged = true;
    }

    for (const state of this.rooms.values()) {
      let changed = false;
      if (
        state.compassTabId === tabId &&
        (!isCompassScreen || (urlRoomId && urlRoomId !== state.roomId))
      ) {
        state.compassTabId = undefined;
        state.sources.compassTabOpen = false;
        changed = true;
      }
      if (
        state.qianchuanTabId === tabId &&
        (!isQianchuanBoard || (urlRoomId && urlRoomId !== state.roomId))
      ) {
        state.qianchuanTabId = undefined;
        if (this.detectedQianchuanRoomId === state.roomId) {
          this.detectedQianchuanRoomId = undefined;
          this.detectedQianchuanTabId = undefined;
        }
        const recentDirect =
          typeof state.sources.qianchuanUpdatedAt === 'number' &&
          Date.now() - state.sources.qianchuanUpdatedAt < 120_000;
        if (!recentDirect) {
          state.sources.qianchuanConnected = false;
        }
        changed = true;
      }
      if (changed) {
        anyChanged = true;
        state.updatedAt = Date.now();
        if (!hasSpecificActiveRoom || state.roomId === this.activeRoomId) {
          activeUpdated = this.buildSnapshot(state);
        }
      }
    }

    if (anyChanged) {
      this.scheduleSessionPersist();
    }
    return activeUpdated;
  }

  handleTabClosed(tabId: number): LiveAggregatedScreenData | null {
    let activeUpdated: LiveAggregatedScreenData | null = null;
    let anyChanged = false;
    const hasSpecificActiveRoom = Boolean(
      this.activeRoomId && !isPlaceholderRoomId(this.activeRoomId),
    );
    if (this.detectedQianchuanTabId === tabId) {
      this.detectedQianchuanRoomId = undefined;
      this.detectedQianchuanTabId = undefined;
      anyChanged = true;
    }
    for (const state of this.rooms.values()) {
      let changed = false;
      if (state.compassTabId === tabId) {
        state.compassTabId = undefined;
        state.sources.compassTabOpen = false;
        changed = true;
      }
      if (state.qianchuanTabId === tabId) {
        state.qianchuanTabId = undefined;
        if (this.detectedQianchuanRoomId === state.roomId) {
          this.detectedQianchuanRoomId = undefined;
          this.detectedQianchuanTabId = undefined;
        }
        const recentDirect =
          typeof state.sources.qianchuanUpdatedAt === 'number' &&
          Date.now() - state.sources.qianchuanUpdatedAt < 120_000;
        if (!recentDirect) {
          state.sources.qianchuanConnected = false;
        }
        changed = true;
      }
      if (changed) {
        anyChanged = true;
        state.updatedAt = Date.now();
        if (!hasSpecificActiveRoom || state.roomId === this.activeRoomId) {
          activeUpdated = this.buildSnapshot(state);
        }
      }
    }
    if (anyChanged) {
      this.scheduleSessionPersist();
    }
    return activeUpdated;
  }

  getSnapshot(roomId?: string): LiveAggregatedScreenData | null {
    const key = String(roomId || this.activeRoomId || '').trim();
    if (!key) return null;
    const state = this.rooms.get(key);
    return state ? this.buildSnapshot(state) : null;
  }

  getDetectedQianchuanInfo(): { aavid?: string; roomId?: string } {
    return {
      ...(this.detectedQianchuanAavid ? { aavid: this.detectedQianchuanAavid } : {}),
      ...(this.detectedQianchuanRoomId ? { roomId: this.detectedQianchuanRoomId } : {}),
    };
  }

  async ensureLiveDataDnrRules(): Promise<void> {
    if (this.dnrRulesSynced) return;
    if (this.dnrSyncPromise) return this.dnrSyncPromise;
    const pending = this.syncLiveDataDnrRules()
      .catch((err) => {
        this.dnrRulesSynced = false;
        throw err;
      })
      .finally(() => {
        if (this.dnrSyncPromise === pending) {
          this.dnrSyncPromise = null;
        }
      });
    this.dnrSyncPromise = pending;
    return pending;
  }

  async syncLiveDataDnrRules(): Promise<void> {
    if (typeof chrome === 'undefined' || !chrome.declarativeNetRequest?.updateSessionRules) {
      return;
    }
    const backgroundTabId =
      typeof chrome.tabs?.TAB_ID_NONE === 'number' ? chrome.tabs.TAB_ID_NONE : -1;
    const excludedInitiatorDomains = ['compass.jinritemai.com', 'qianchuan.jinritemai.com'];
    const rules: chrome.declarativeNetRequest.Rule[] = [
      {
        id: LIVE_DATA_DNR_RULE_COMPASS_ID,
        priority: 1,
        action: {
          type: chrome.declarativeNetRequest.RuleActionType.MODIFY_HEADERS,
          requestHeaders: [
            {
              header: 'referer',
              operation: chrome.declarativeNetRequest.HeaderOperation.SET,
              value: 'https://compass.jinritemai.com/screen/live/shop',
            },
            {
              header: 'origin',
              operation: chrome.declarativeNetRequest.HeaderOperation.REMOVE,
            },
          ],
        },
        condition: {
          urlFilter: '|https://compass.jinritemai.com/*',
          tabIds: [backgroundTabId],
          excludedInitiatorDomains,
          resourceTypes: [
            chrome.declarativeNetRequest.ResourceType.XMLHTTPREQUEST,
            chrome.declarativeNetRequest.ResourceType.OTHER,
          ],
        },
      },
      {
        id: LIVE_DATA_DNR_RULE_QIANCHUAN_ID,
        priority: 1,
        action: {
          type: chrome.declarativeNetRequest.RuleActionType.MODIFY_HEADERS,
          requestHeaders: [
            {
              header: 'referer',
              operation: chrome.declarativeNetRequest.HeaderOperation.SET,
              value: 'https://qianchuan.jinritemai.com/board-next',
            },
            {
              header: 'origin',
              operation: chrome.declarativeNetRequest.HeaderOperation.REMOVE,
            },
          ],
        },
        condition: {
          urlFilter: '|https://qianchuan.jinritemai.com/*',
          tabIds: [backgroundTabId],
          excludedInitiatorDomains,
          resourceTypes: [
            chrome.declarativeNetRequest.ResourceType.XMLHTTPREQUEST,
            chrome.declarativeNetRequest.ResourceType.OTHER,
          ],
        },
      },
    ];

    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [LIVE_DATA_DNR_RULE_COMPASS_ID, LIVE_DATA_DNR_RULE_QIANCHUAN_ID],
      addRules: rules,
    });
    this.dnrRulesSynced = true;
  }
}
