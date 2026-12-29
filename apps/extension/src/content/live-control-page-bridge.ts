/**
 * 运行在 MAIN world 的中控台数据桥：仅在 fxg.jinritemai.com / buyin.jinritemai.com 中控台激活。
 * 1) 读取页面 React 挂车商品列表中公开展示给中控操作员的字段；
 * 2) 通过页面自身 secsdk 包裹的 window.fetch（携带 X-Ecom-Platform-Source: fxg|live）分页查询超级福袋；
 * 3) 被动观察原生福袋写接口模板，仅在已捕获已验证模板时执行签发/复制/删除，否则交回原生抽屉兜底。
 * 严禁逆向或伪造任何 a_bogus / msToken / verifyFp 签名。
 */
import type { LuckyBagActivityRaw } from '@douyin-assistant/shared';

export type LuckyBagWriteAction = 'launch' | 'copy' | 'delete';

export interface CapturedWriteTemplate {
  action: LuckyBagWriteAction;
  url: string;
  contentType: string;
  bodyTemplate: Record<string, unknown>;
  activityIdField: string;
  isArrayField: boolean;
  capturedAt: number;
}

const API_STATUS_KEYS = ['st', 'code', 'status_code', 'err_no', 'errno'] as const;

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseJsonValueSafe(raw: unknown): unknown {
  if (typeof raw !== 'string') return isRecordValue(raw) ? raw : undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
}

function cloneJsonValueSafe<T>(value: T): T | null {
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return null;
  }
}

function round2(value: number): number {
  return Number(value.toFixed(2));
}

function toFiniteNumberValue(raw: unknown): number | undefined {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : undefined;
  if (typeof raw === 'string') {
    const cleaned = raw.trim().replace(/[,¥￥%\s]/g, '');
    if (!cleaned) return undefined;
    const num = Number(cleaned);
    return Number.isFinite(num) ? num : undefined;
  }
  return undefined;
}

function normalizeTimestampMsValue(raw: unknown): number | undefined {
  const num = toFiniteNumberValue(raw);
  if (num === undefined || num <= 0) return undefined;
  return num < 1e12 ? Math.round(num * 1000) : Math.round(num);
}

function firstNonEmptyString(...values: unknown[]): string {
  for (const val of values) {
    if (typeof val === 'string' && val.trim()) return val.trim();
    if (typeof val === 'number' && Number.isFinite(val)) {
      const str = String(val).trim();
      if (str) return str;
    }
  }
  return '';
}

function firstPositiveNumber(...values: unknown[]): number | undefined {
  for (const val of values) {
    const num = toFiniteNumberValue(val);
    if (num !== undefined && num > 0) return num;
  }
  return undefined;
}

function firstTimestampMs(...values: unknown[]): number | undefined {
  for (const val of values) {
    const ts = normalizeTimestampMsValue(val);
    if (ts !== undefined) return ts;
  }
  return undefined;
}

export function extractLuckyBagListAndTotal(json: unknown): {
  list: Record<string, unknown>[];
  total?: number;
} {
  if (!isRecordValue(json)) return { list: [] };
  const data = isRecordValue(json.data) ? json.data : json;
  const rawList =
    (Array.isArray(data.draws) && data.draws) ||
    (Array.isArray(data.list) && data.list) ||
    (Array.isArray(data.activities) && data.activities) ||
    (Array.isArray(data.draw_list) && data.draw_list) ||
    (Array.isArray(data.records) && data.records) ||
    (Array.isArray(data.items) && data.items) ||
    (Array.isArray(json.data) && json.data) ||
    [];
  const list = rawList.filter((item): item is Record<string, unknown> => isRecordValue(item));
  const total = toFiniteNumberValue(
    data.total ??
      data.total_count ??
      data.count ??
      (isRecordValue(data.page_info) ? data.page_info.total : undefined),
  );
  return { list, total };
}

export function extractLuckyBagList(json: unknown): Record<string, unknown>[] {
  return extractLuckyBagListAndTotal(json).list;
}

function extractLuckyBagConditionText(raw: Record<string, unknown>): string {
  if (typeof raw.condition === 'string' && raw.condition.trim()) {
    return raw.condition.trim();
  }
  const taskMeta = isRecordValue(raw.task_meta_info) ? raw.task_meta_info : null;
  const commentTask =
    taskMeta && isRecordValue(taskMeta.comment_task_info) ? taskMeta.comment_task_info : null;
  if (
    commentTask &&
    typeof commentTask.comment_info === 'string' &&
    commentTask.comment_info.trim()
  ) {
    return commentTask.comment_info.trim();
  }
  for (const key of [
    'condition_text',
    'command',
    'comment_content',
    'task_desc',
    'draw_condition',
    'rule_desc',
    'join_condition_text',
  ]) {
    const val = raw[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  if (Array.isArray(raw.conditions)) {
    const joined = raw.conditions
      .map((c) =>
        typeof c === 'string'
          ? c.trim()
          : isRecordValue(c)
            ? String(c.text ?? c.desc ?? c.name ?? '').trim()
            : '',
      )
      .filter(Boolean)
      .join(' / ');
    if (joined) return joined;
  }
  if (isRecordValue(raw.condition)) {
    const inner = String(
      raw.condition.text ?? raw.condition.command ?? raw.condition.desc ?? '',
    ).trim();
    if (inner) return inner;
  }
  return '';
}

export function normalizeLuckyBagRawItem(
  raw: Record<string, unknown>,
  defaultStatus: 1 | 2 = 1,
  nowMs: number = Date.now(),
): LuckyBagActivityRaw | null {
  const activityId = firstNonEmptyString(raw.activity_id, raw.id, raw.draw_id);
  if (!activityId) return null;

  const prizeInfo = isRecordValue(raw.prize_info) ? raw.prize_info : null;
  const redpackPrizeInfo = isRecordValue(raw.redpack_prize_info) ? raw.redpack_prize_info : null;
  const prizeObj = isRecordValue(raw.prize)
    ? raw.prize
    : isRecordValue(raw.award)
      ? raw.award
      : null;
  const openTimeInfo = isRecordValue(raw.open_time_info) ? raw.open_time_info : null;

  const prizeId = firstNonEmptyString(
    prizeInfo?.prize_id,
    redpackPrizeInfo?.prize_id,
    raw.prize_id,
    prizeObj?.prize_id,
    prizeObj?.id,
  );

  const prizeName =
    firstNonEmptyString(
      prizeInfo?.prize_name,
      redpackPrizeInfo?.redpack_name,
      raw.prize_name,
      raw.activity_name,
      raw.award_name,
      raw.name,
      raw.title,
      prizeObj?.name,
      prizeObj?.title,
    ) || '未知奖品';

  const prizeImageUrl =
    firstNonEmptyString(
      prizeInfo?.img_url,
      redpackPrizeInfo?.img_url,
      raw.img_url,
      raw.prize_image,
      raw.prize_img,
      raw.image_url,
      raw.cover,
      prizeObj?.image,
      prizeObj?.img_url,
      prizeObj?.cover,
    ) || undefined;

  const conditionText = extractLuckyBagConditionText(raw);
  const startTimeMs = firstTimestampMs(raw.start_time, raw.begin_time, raw.start_ts);
  const endTimeMs = firstTimestampMs(
    raw.end_time,
    openTimeInfo?.open_time,
    raw.open_time,
    raw.draw_time_ts,
    raw.lottery_time,
    raw.end_ts,
  );

  let drawDurationMin = firstPositiveNumber(raw.draw_duration_min, raw.duration_min);
  if (drawDurationMin !== undefined) {
    drawDurationMin = Math.max(0, Math.round(drawDurationMin));
  } else {
    const durSec = firstPositiveNumber(
      openTimeInfo?.open_time_duration,
      raw.draw_duration_sec,
      raw.open_duration,
      raw.lottery_duration,
    );
    if (durSec !== undefined) {
      drawDurationMin = Math.max(1, Math.round(durSec / 60));
    } else {
      const genericDur = firstPositiveNumber(raw.draw_duration, raw.duration);
      if (genericDur !== undefined) {
        drawDurationMin =
          genericDur >= 60 ? Math.max(1, Math.round(genericDur / 60)) : Math.round(genericDur);
      } else if (startTimeMs && endTimeMs && endTimeMs > startTimeMs) {
        drawDurationMin = Math.max(1, Math.round((endTimeMs - startTimeMs) / 60_000));
      } else {
        drawDurationMin = 0;
      }
    }
  }

  const drawTimeText =
    firstNonEmptyString(raw.draw_time_text, raw.open_time_text, raw.draw_time) || undefined;

  let prizeValueYuan: number;
  const redpackAmountFen = firstPositiveNumber(redpackPrizeInfo?.redpack_amount);
  const prizeInfoPriceFen = firstPositiveNumber(prizeInfo?.price);
  if (redpackAmountFen !== undefined) {
    prizeValueYuan = round2(redpackAmountFen / 100);
  } else if (prizeInfoPriceFen !== undefined) {
    prizeValueYuan = round2(prizeInfoPriceFen / 100);
  } else {
    const explicitYuan = toFiniteNumberValue(raw.prize_value_yuan ?? prizeObj?.value_yuan);
    if (explicitYuan !== undefined) {
      prizeValueYuan = round2(explicitYuan);
    } else {
      const fenVal = toFiniteNumberValue(
        raw.prize_price_fen ?? raw.prize_amount_fen ?? raw.amount_fen ?? prizeObj?.price_fen,
      );
      if (fenVal !== undefined) {
        prizeValueYuan = round2(fenVal / 100);
      } else {
        const rawVal = toFiniteNumberValue(
          raw.prize_value ??
            raw.prize_amount ??
            raw.prize_price ??
            raw.total_amount ??
            prizeObj?.value ??
            prizeObj?.price,
        );
        prizeValueYuan = rawVal !== undefined ? round2(rawVal) : 0;
      }
    }
  }

  const prizeCountRaw = firstPositiveNumber(
    prizeInfo?.prize_num,
    raw.limit_win_num,
    raw.prize_count,
    raw.award_count,
    raw.stock_num,
    raw.total_num,
    prizeObj?.count,
  );
  const prizeCount = prizeCountRaw !== undefined ? Math.round(prizeCountRaw) : 1;

  const actStatusRaw = toFiniteNumberValue(raw.act_status ?? raw.status);
  const actStatus: LuckyBagActivityRaw['actStatus'] =
    actStatusRaw === 1 || actStatusRaw === 2 ? actStatusRaw : defaultStatus;

  let countdownSec = toFiniteNumberValue(
    raw.countdown_sec ??
      raw.left_seconds ??
      raw.remain_seconds ??
      raw.left_time ??
      raw.remain_time,
  );
  if (countdownSec === undefined && endTimeMs !== undefined && actStatus === 2) {
    countdownSec = Math.max(0, Math.ceil((endTimeMs - nowMs) / 1000));
  } else if (countdownSec !== undefined) {
    countdownSec = Math.max(0, Math.floor(countdownSec));
  }

  return {
    activityId,
    ...(prizeId ? { prizeId } : {}),
    prizeName,
    ...(prizeImageUrl ? { prizeImageUrl } : {}),
    conditionText,
    drawDurationMin,
    ...(drawTimeText ? { drawTimeText } : {}),
    prizeValueYuan,
    prizeCount,
    actStatus,
    ...(countdownSec !== undefined ? { countdownSec } : {}),
    ...(startTimeMs !== undefined ? { startTimeMs } : {}),
    ...(endTimeMs !== undefined ? { endTimeMs } : {}),
  };
}

export function getLuckyBagApiErrorMessage(json: unknown): string | null {
  if (!isRecordValue(json)) return '响应格式异常';
  for (const key of API_STATUS_KEYS) {
    if (!(key in json) || json[key] === undefined || json[key] === null) continue;
    const val = json[key];
    if (val !== 0 && val !== '0') {
      const msg =
        (typeof json.msg === 'string' && json.msg) ||
        (typeof json.message === 'string' && json.message) ||
        (typeof json.err_tips === 'string' && json.err_tips) ||
        (typeof json.status_msg === 'string' && json.status_msg) ||
        (typeof json.err_msg === 'string' && json.err_msg) ||
        '';
      return msg ? `${String(val)}: ${msg}` : String(val);
    }
  }
  return null;
}

export function isLuckyBagApiSuccessJson(json: unknown): boolean {
  if (!isRecordValue(json)) return false;
  const hasStatusKey = API_STATUS_KEYS.some(
    (key) => key in json && json[key] !== undefined && json[key] !== null,
  );
  if (!hasStatusKey) return false;
  return getLuckyBagApiErrorMessage(json) === null;
}

export function isDrawWriteUrl(
  urlStr: string,
  baseOrigin = 'https://fxg.jinritemai.com',
): boolean {
  let pathname = '';
  try {
    pathname = new URL(urlStr, baseOrigin).pathname.toLowerCase();
  } catch {
    pathname = urlStr.toLowerCase();
  }
  if (
    !pathname.includes('/api/buyin/marketing/draw/') &&
    !pathname.includes('/api/anchor/draw/')
  ) {
    return false;
  }
  return !/\/(search|detail|list|info|query|stat|get)\b/.test(pathname);
}

export function classifyDrawWriteAction(
  urlStr: string,
  baseOrigin = 'https://fxg.jinritemai.com',
): LuckyBagWriteAction | null {
  let pathname = '';
  try {
    pathname = new URL(urlStr, baseOrigin).pathname.toLowerCase();
  } catch {
    pathname = urlStr.toLowerCase();
  }
  if (/(start|launch|begin|open|publish)/.test(pathname)) return 'launch';
  if (/(copy|clone|duplicate)/.test(pathname)) return 'copy';
  if (/(delete|remove|cancel)/.test(pathname)) return 'delete';
  return null;
}

function detectActivityIdFieldInBody(body: Record<string, unknown>): {
  field: string;
  isArray: boolean;
  activityId: string;
} | null {
  for (const key of ['activity_id', 'activityId', 'draw_id', 'id']) {
    const val = body[key];
    if (typeof val === 'string' && val.trim()) {
      return { field: key, isArray: false, activityId: val.trim() };
    }
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      return { field: key, isArray: false, activityId: String(val) };
    }
  }
  for (const key of ['activity_ids', 'activityIds', 'draw_ids', 'ids']) {
    const val = body[key];
    if (Array.isArray(val) && val.length === 1 && val[0] !== undefined && val[0] !== null) {
      const idStr = String(val[0]).trim();
      if (idStr) {
        return { field: key, isArray: true, activityId: idStr };
      }
    }
  }
  return null;
}

export function urlContainsCapturedActivityId(
  urlStr: string,
  capturedActivityId: string,
  baseOrigin = 'https://fxg.jinritemai.com',
): boolean {
  const cleanId = String(capturedActivityId || '').trim();
  if (!cleanId) return false;
  const encodedId = encodeURIComponent(cleanId);
  try {
    const parsed = new URL(urlStr, baseOrigin);
    if (parsed.pathname.includes(cleanId) || parsed.pathname.includes(encodedId)) {
      return true;
    }
    if (parsed.search.includes(cleanId) || parsed.search.includes(encodedId)) {
      return true;
    }
    for (const [, val] of parsed.searchParams.entries()) {
      if (val === cleanId || val.includes(cleanId)) {
        return true;
      }
    }
    return false;
  } catch {
    return urlStr.includes(cleanId) || urlStr.includes(encodedId);
  }
}

const VOLATILE_SIGNATURE_QUERY_PARAMS = new Set([
  'a_bogus',
  'x-bogus',
  'x_bogus',
  'mstoken',
  'verifyfp',
  'fp',
  '_signature',
  's_v_web_id',
]);

export function stripVolatileSignatureQueryParams(
  urlStr: string,
  baseOrigin = 'https://fxg.jinritemai.com',
): string {
  try {
    const isAbsolute = /^https?:\/\//i.test(urlStr);
    const parsed = new URL(urlStr, baseOrigin);
    for (const key of [...parsed.searchParams.keys()]) {
      if (VOLATILE_SIGNATURE_QUERY_PARAMS.has(key.toLowerCase())) {
        parsed.searchParams.delete(key);
      }
    }
    return isAbsolute ? parsed.toString() : `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return urlStr;
  }
}

export function buildCapturedWriteTemplate(
  method: string,
  urlStr: string,
  contentType: string,
  reqBody: unknown,
  respJson: unknown,
  baseOrigin = 'https://fxg.jinritemai.com',
): CapturedWriteTemplate | null {
  if (method.toUpperCase() !== 'POST') return null;
  if (!isDrawWriteUrl(urlStr, baseOrigin)) return null;
  if (!isLuckyBagApiSuccessJson(respJson)) return null;
  const action = classifyDrawWriteAction(urlStr, baseOrigin);
  if (!action) return null;
  const parsedBody = parseJsonValueSafe(reqBody);
  if (!isRecordValue(parsedBody)) return null;
  const detected = detectActivityIdFieldInBody(parsedBody);
  if (!detected) return null;
  if (urlContainsCapturedActivityId(urlStr, detected.activityId, baseOrigin)) {
    return null;
  }
  const clonedBody = cloneJsonValueSafe(parsedBody);
  if (!clonedBody) return null;
  const cleanUrl = stripVolatileSignatureQueryParams(urlStr, baseOrigin);

  return {
    action,
    url: cleanUrl,
    contentType: contentType || 'application/json',
    bodyTemplate: clonedBody,
    activityIdField: detected.field,
    isArrayField: detected.isArray,
    capturedAt: Date.now(),
  };
}

export function buildCapturedReplayBody(
  template: CapturedWriteTemplate,
  activityId: string,
  meta: { ompActivityId: string; productId: string },
): Record<string, unknown> | null {
  const nextBody = cloneJsonValueSafe(template.bodyTemplate);
  if (!nextBody) return null;
  nextBody[template.activityIdField] = template.isArrayField ? [activityId] : activityId;
  if ('omp_activity_id' in nextBody) {
    nextBody.omp_activity_id = meta.ompActivityId || '0';
  }
  if ('product_id' in nextBody) {
    if (meta.productId) {
      nextBody.product_id = meta.productId;
    } else {
      delete nextBody.product_id;
    }
  }
  return nextBody;
}

export function evaluateLuckyBagExecResponse(
  respOk: boolean,
  status: number,
  json: unknown,
): { ok: boolean; fallbackRequired?: boolean; message: string } {
  if (!respOk) {
    return { ok: false, fallbackRequired: true, message: `HTTP ${status}` };
  }
  if (!isLuckyBagApiSuccessJson(json)) {
    const apiErr = getLuckyBagApiErrorMessage(json);
    return {
      ok: false,
      fallbackRequired: true,
      message: apiErr || '写接口响应缺少成功状态码',
    };
  }
  return { ok: true, message: '已通过页面签名接口执行' };
}

export function evaluateLuckyBagCreateResponse(
  respOk: boolean,
  status: number,
  json: unknown,
): { ok: boolean; fallbackRequired: false; message: string; activityId?: string } {
  if (!respOk) {
    return { ok: false, fallbackRequired: false, message: `HTTP ${status}` };
  }
  if (!isLuckyBagApiSuccessJson(json)) {
    const apiErr = getLuckyBagApiErrorMessage(json);
    return {
      ok: false,
      fallbackRequired: false,
      message: apiErr || '创建福袋接口返回异常状态码',
    };
  }
  const data = isRecordValue(json) && isRecordValue(json.data) ? json.data : null;
  const newActivityId = data ? firstNonEmptyString(data.activity_id) : '';
  if (!newActivityId) {
    return {
      ok: false,
      fallbackRequired: false,
      message: '创建福袋接口未返回新活动 ID',
    };
  }
  return {
    ok: true,
    fallbackRequired: false,
    activityId: newActivityId,
    message: `已复制创建新福袋（${newActivityId}）`,
  };
}

function stripTaskMetaIds(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stripTaskMetaIds(item));
  }
  if (!isRecordValue(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === 'sub_task_id' || k === 'task_meta_id') continue;
    out[k] = stripTaskMetaIds(v);
  }
  return out;
}

function createDefaultPrizeMetaInfoList(): Record<string, unknown>[] {
  return [1, 2, 3].map((level) => ({
    rel_product_id: '0',
    right_circulate_id: '',
    redpack_prize_info: { redpack_amount: 0 },
    limit_user_num: 1,
    limit_win_num: 1,
    prize_type: 1,
    level,
  }));
}

export function buildLuckyBagCreatePayloadFromRaw(
  raw: Record<string, unknown>,
): Record<string, unknown> | null {
  if (!isRecordValue(raw)) return null;

  const redpackRaw = isRecordValue(raw.redpack_prize_info) ? raw.redpack_prize_info : null;
  const prizeInfoRaw = isRecordValue(raw.prize_info) ? raw.prize_info : null;

  const redpackAmount = firstPositiveNumber(redpackRaw?.redpack_amount) ?? 0;
  const isRedpack = redpackAmount > 0;

  const rawRelProductId =
    firstNonEmptyString(
      prizeInfoRaw?.rel_product_id,
      prizeInfoRaw?.product_id,
      raw.rel_product_id,
      raw.product_id,
    ) || '0';
  const rightCirculateId = firstNonEmptyString(
    raw.right_circulate_id,
    prizeInfoRaw?.right_circulate_id,
  );
  const physicalPrizeId = firstNonEmptyString(prizeInfoRaw?.prize_id, raw.prize_id);
  const physicalPrizeNum = firstPositiveNumber(prizeInfoRaw?.prize_num);
  const physicalPrizeName = firstNonEmptyString(prizeInfoRaw?.prize_name);
  const hasCustomPrizeMetaList =
    Array.isArray(raw.prize_meta_info_list) && raw.prize_meta_info_list.length > 0;

  const hasPhysicalPrize =
    (rawRelProductId !== '' && rawRelProductId !== '0') ||
    Boolean(rightCirculateId) ||
    (!isRedpack && (Boolean(physicalPrizeId) || physicalPrizeNum !== undefined));

  if (!isRedpack && !hasPhysicalPrize && !hasCustomPrizeMetaList) {
    return null;
  }

  const taskType = toFiniteNumberValue(raw.task_type) ?? 99;
  const strippedTaskMeta = isRecordValue(raw.task_meta_info)
    ? (stripTaskMetaIds(cloneJsonValueSafe(raw.task_meta_info) ?? {}) as Record<string, unknown>)
    : {};

  if (isRecordValue(strippedTaskMeta.comment_task_info)) {
    const cti = strippedTaskMeta.comment_task_info;
    const commentInfo = firstNonEmptyString(cti.comment_info);
    const priority = firstPositiveNumber(cti.priority) ?? 30;
    if (taskType === 99) {
      strippedTaskMeta.comment_task_info = {
        comment_info: commentInfo,
        priority: Math.round(priority),
      };
    } else {
      strippedTaskMeta.comment_task_info = {
        ...cti,
        comment_info: commentInfo,
        priority: Math.round(priority),
      };
    }
  } else if (taskType === 99) {
    const condText = extractLuckyBagConditionText(raw);
    const quotedMatch = condText.match(/评论["“]([^"”]+)["”]/);
    const commentInfo = (quotedMatch?.[1] || condText).trim();
    if (commentInfo) {
      strippedTaskMeta.comment_task_info = {
        comment_info: commentInfo,
        priority: 30,
      };
    }
  }

  const openTimeType = toFiniteNumberValue(raw.open_time_type) ?? 1;
  const rawOpenTimeInfo = isRecordValue(raw.open_time_info) ? raw.open_time_info : null;
  const openTimeDuration =
    firstPositiveNumber(rawOpenTimeInfo?.open_time_duration, raw.draw_duration_sec) ?? 600;

  const limitWinNum = Math.round(firstPositiveNumber(raw.limit_win_num, physicalPrizeNum) ?? 1);
  const limitUserNum = Math.round(firstPositiveNumber(raw.limit_user_num, limitWinNum) ?? 1);
  const actType = toFiniteNumberValue(raw.act_type) ?? (isRedpack ? 20 : 1);

  const rawDrawUser = isRecordValue(raw.draw_user) ? raw.draw_user : null;
  const drawUser: Record<string, unknown> = {
    draw_user_type: toFiniteNumberValue(rawDrawUser?.draw_user_type) ?? 1,
  };
  if (rawDrawUser) {
    for (const [k, v] of Object.entries(rawDrawUser)) {
      if (k === 'draw_user_type') continue;
      if (k === 'level_limit' && (v === 0 || v === '0' || v === null || v === undefined)) {
        continue;
      }
      if (v !== undefined && v !== null) {
        drawUser[k] = cloneJsonValueSafe(v);
      }
    }
  }

  const playTemplate =
    toFiniteNumberValue(raw.draw_play_template ?? raw.play_template) ?? 1;
  const ompActivityId =
    typeof raw.omp_activity_id === 'string' && raw.omp_activity_id.trim()
      ? raw.omp_activity_id.trim()
      : '0';

  const payload: Record<string, unknown> = {
    activity_id: '0',
    task_type: taskType,
    task_meta_info: strippedTaskMeta,
    open_time_type: openTimeType,
    open_time_info: {
      open_time_duration: Math.round(openTimeDuration),
      open_time: 946656000,
    },
    limit_user_num: limitUserNum,
    limit_win_num: limitWinNum,
    rel_product_id: isRedpack ? '0' : rawRelProductId,
    act_type: actType,
    right_circulate_id: rightCirculateId,
    is_new_draw_activity: raw.is_new_draw_activity !== false,
    draw_user: drawUser,
    allow_protocol: true,
    from_page: 'pc',
    play_template: playTemplate,
    omp_activity_id: ompActivityId,
  };

  if (isRedpack) {
    const validDays = firstPositiveNumber(redpackRaw?.redpack_valid_days) ?? 3;
    payload.redpack_prize_info = {
      redpack_amount: Math.round(redpackAmount),
      redpack_valid_days: Math.round(validDays),
    };
  } else if (prizeInfoRaw) {
    const cleanPrizeInfo: Record<string, unknown> = {};
    const pRelProd = firstNonEmptyString(prizeInfoRaw.rel_product_id, prizeInfoRaw.product_id);
    if (pRelProd && pRelProd !== '0') cleanPrizeInfo.rel_product_id = pRelProd;
    if (physicalPrizeId) cleanPrizeInfo.prize_id = physicalPrizeId;
    if (physicalPrizeNum !== undefined) cleanPrizeInfo.prize_num = Math.round(physicalPrizeNum);
    if (physicalPrizeName) cleanPrizeInfo.prize_name = physicalPrizeName;
    if (Object.keys(cleanPrizeInfo).length > 0) {
      payload.prize_info = cleanPrizeInfo;
    }
  }

  if (hasCustomPrizeMetaList) {
    payload.prize_meta_info_list = cloneJsonValueSafe(raw.prize_meta_info_list) ?? [];
  } else if (playTemplate === 1) {
    payload.prize_meta_info_list = createDefaultPrizeMetaInfoList();
  }

  return payload;
}

export const LUCKY_BAG_PAGE_SIZE = 20;
export const LUCKY_BAG_MAX_PAGES = 25;
export const LUCKY_BAG_MAX_PENDING = 500;
export const DRAW_CACHE_MAX_SIZE = 600;

export function isLuckyBagSnapshotTruncatedAtCap(
  pendingCount: number,
  lastTotal: number | undefined,
  pageListLength: number,
  pageSize: number = LUCKY_BAG_PAGE_SIZE,
): boolean {
  return lastTotal !== undefined ? pendingCount < lastTotal : pageListLength >= pageSize;
}

export interface LiveControlRoomStatsParsed {
  ok: boolean;
  gmvYuan?: number;
  userPayAmtYuan?: number;
  onlineUsers?: number;
  watchUcnt?: number;
  watchPayRatePct?: number;
  uvValueYuan?: number;
  newFansCount?: number;
  avgWatchDurationSec?: number;
  exactPayUsers?: number;
}

function readLatestBucketNumber(field: unknown): number | undefined {
  if (typeof field === 'number') {
    return Number.isFinite(field) ? field : undefined;
  }
  if (typeof field === 'string') {
    return toFiniteNumberValue(field);
  }
  if (!isRecordValue(field)) return undefined;

  let bestKey = -Infinity;
  let bestVal: number | undefined;
  for (const [rawKey, rawVal] of Object.entries(field)) {
    const trimmedKey = rawKey.trim();
    if (!trimmedKey) continue;
    const tsKey = Number(trimmedKey);
    if (!Number.isFinite(tsKey)) continue;
    const numVal = toFiniteNumberValue(rawVal);
    if (numVal === undefined) continue;
    if (tsKey > bestKey) {
      bestKey = tsKey;
      bestVal = numVal;
    }
  }
  return bestVal;
}

export function parseLiveControlRoomStatsPayload(json: unknown): LiveControlRoomStatsParsed {
  if (!isRecordValue(json) || getLuckyBagApiErrorMessage(json) !== null || !isRecordValue(json.data)) {
    return { ok: false };
  }
  const data = json.data;

  const rawGmvFen = readLatestBucketNumber(data.pay_order_gmv);
  const gmvYuan =
    rawGmvFen !== undefined && rawGmvFen >= 0 ? round2(rawGmvFen / 100) : undefined;
  const userPayAmtYuan = gmvYuan;

  const rawWatchUcnt = readLatestBucketNumber(data.online_user_cnt);
  const watchUcnt =
    rawWatchUcnt !== undefined && rawWatchUcnt >= 0
      ? Math.max(0, Math.round(rawWatchUcnt))
      : undefined;

  const rawWatchSoldRate = readLatestBucketNumber(data.watch_sold_rate);
  const watchPayRatePct =
    rawWatchSoldRate !== undefined && rawWatchSoldRate >= 0
      ? round2(rawWatchSoldRate * 100)
      : undefined;

  const rawUvValueFen = readLatestBucketNumber(data.uv_value);
  const uvValueYuan =
    rawUvValueFen !== undefined && rawUvValueFen >= 0
      ? round2(rawUvValueFen / 100)
      : undefined;

  const rawNewFans = readLatestBucketNumber(data.new_fans_ucnt);
  const newFansCount =
    rawNewFans !== undefined && rawNewFans >= 0 ? Math.max(0, Math.round(rawNewFans)) : undefined;

  const rawAvgWatchDuration = readLatestBucketNumber(data.avg_watch_duration);
  const avgWatchDurationSec =
    rawAvgWatchDuration !== undefined && rawAvgWatchDuration >= 0
      ? Math.max(0, Math.round(rawAvgWatchDuration))
      : undefined;

  const rawOnlineUsers = readLatestBucketNumber(data.current_user_cnt);
  const onlineUsers =
    rawOnlineUsers !== undefined && rawOnlineUsers >= 0
      ? Math.max(0, Math.round(rawOnlineUsers))
      : undefined;

  let exactPayUsers: number | undefined;
  if (
    watchUcnt !== undefined &&
    watchUcnt > 0 &&
    rawWatchSoldRate !== undefined &&
    rawWatchSoldRate >= 0
  ) {
    const rawProduct = watchUcnt * rawWatchSoldRate;
    const rounded = Math.round(rawProduct);
    if (Math.abs(rawProduct - rounded) <= 0.02) {
      exactPayUsers = Math.max(0, rounded);
    }
  }

  const hasCoreMetric =
    gmvYuan !== undefined ||
    onlineUsers !== undefined ||
    watchUcnt !== undefined ||
    watchPayRatePct !== undefined ||
    uvValueYuan !== undefined;

  if (!hasCoreMetric) {
    return { ok: false };
  }

  return {
    ok: true,
    ...(gmvYuan !== undefined ? { gmvYuan } : {}),
    ...(userPayAmtYuan !== undefined ? { userPayAmtYuan } : {}),
    ...(onlineUsers !== undefined ? { onlineUsers } : {}),
    ...(watchUcnt !== undefined ? { watchUcnt } : {}),
    ...(watchPayRatePct !== undefined ? { watchPayRatePct } : {}),
    ...(uvValueYuan !== undefined ? { uvValueYuan } : {}),
    ...(newFansCount !== undefined ? { newFansCount } : {}),
    ...(avgWatchDurationSec !== undefined ? { avgWatchDurationSec } : {}),
    ...(exactPayUsers !== undefined ? { exactPayUsers } : {}),
  };
}

(() => {
  if (typeof window === 'undefined') return;
  const FLAG = '__jjzlLiveControlPageBridgeInstalled';
  if ((window as unknown as Record<string, unknown>)[FLAG]) return;
  (window as unknown as Record<string, unknown>)[FLAG] = true;

  const REQ_SOURCE = 'jjzl-ext-req';
  const RES_SOURCE = 'jjzl-ext-res';
  const ACTION_SNAPSHOT = 'SNAPSHOT_LIVE_CONTROL_GOODS';
  const ACTION_SNAPSHOT_ROOM_STATS = 'SNAPSHOT_LIVE_CONTROL_ROOM_STATS';
  const ACTION_SNAPSHOT_LUCKY_BAGS = 'SNAPSHOT_LUCKY_BAGS';
  const ACTION_EXEC_LUCKY_BAG = 'EXEC_LUCKY_BAG_ACTION';
  const LUCKY_BAG_PLATFORM_HEADER = 'fxg|live';

  interface BridgeRawItem {
    index?: number | string;
    product_id?: string | number;
    promotion_id?: string | number;
    title?: string;
    cover?: string;
    min_price?: number;
    max_price?: number;
    price_text?: string;
    pay_order_gmv?: number;
    pay_order_num?: number;
    stock_num?: number;
    in_prompt?: boolean;
    elastic_title?: string;
    has_prompt?: boolean;
    funnel_detail_info?: {
      exposure_ucnt_in_live?: number;
      click_ucnt_in_live?: number;
      create_ucnt_in_live?: number;
      pay_ucnt_in_live?: number;
    };
  }

  const capturedWriteTemplates = new Map<LuckyBagWriteAction, CapturedWriteTemplate>();
  const rawDrawCache = new Map<string, Record<string, unknown>>();
  const drawDetailCache = new Map<string, Record<string, unknown>>();
  let suppressCaptureDepth = 0;

  function putBoundedDrawCache(
    cache: Map<string, Record<string, unknown>>,
    activityId: string,
    raw: Record<string, unknown>,
  ): void {
    if (!activityId) return;
    if (cache.has(activityId)) {
      cache.delete(activityId);
    } else if (cache.size >= DRAW_CACHE_MAX_SIZE) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) {
        cache.delete(oldestKey);
      }
    }
    cache.set(activityId, raw);
  }

  const isRecord = isRecordValue;
  const parseJsonSafe = parseJsonValueSafe;
  const cloneJsonSafe = cloneJsonValueSafe;
  const getApiErrorMessage = getLuckyBagApiErrorMessage;

  function maybeRecordWriteTemplate(
    method: string,
    urlStr: string,
    contentType: string,
    reqBody: unknown,
    respJson: unknown,
  ): void {
    const template = buildCapturedWriteTemplate(
      method,
      urlStr,
      contentType,
      reqBody,
      respJson,
      location.origin,
    );
    if (!template) return;
    capturedWriteTemplates.set(template.action, template);
  }

  function installPassiveDrawWriteObserver(): void {
    const origFetch = window.fetch;
    if (typeof origFetch === 'function') {
      window.fetch = function wrappedDrawFetch(
        input: RequestInfo | URL,
        init?: RequestInit,
      ): Promise<Response> {
        const shouldInspect = suppressCaptureDepth === 0;
        const urlStr =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : input?.url || '';
        const method =
          init?.method ||
          (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET');
        const isTarget =
          shouldInspect &&
          method.toUpperCase() === 'POST' &&
          isDrawWriteUrl(urlStr, location.origin);

        let contentType = 'application/json';
        let reqBodyPromise: Promise<unknown> = Promise.resolve(undefined);
        if (isTarget) {
          const hdrs = init?.headers;
          if (hdrs instanceof Headers) {
            contentType = hdrs.get('content-type') || contentType;
          } else if (Array.isArray(hdrs)) {
            const match = hdrs.find(([k]) => k.toLowerCase() === 'content-type');
            if (match?.[1]) contentType = match[1];
          } else if (isRecord(hdrs)) {
            const matchKey = Object.keys(hdrs).find((k) => k.toLowerCase() === 'content-type');
            if (matchKey && typeof hdrs[matchKey] === 'string') {
              contentType = hdrs[matchKey] as string;
            }
          }
          if (init?.body !== undefined) {
            reqBodyPromise = Promise.resolve(parseJsonSafe(init.body));
          } else if (typeof Request !== 'undefined' && input instanceof Request) {
            reqBodyPromise = input
              .clone()
              .text()
              .then((txt) => parseJsonSafe(txt))
              .catch(() => undefined);
          }
        }

        const promise = origFetch.call(this, input, init);
        if (isTarget) {
          promise
            .then((resp) => {
              if (!resp || !resp.ok) return;
              Promise.all([reqBodyPromise, resp.clone().json().catch(() => undefined)])
                .then(([reqBody, json]) => {
                  maybeRecordWriteTemplate(method, urlStr, contentType, reqBody, json);
                })
                .catch(() => undefined);
            })
            .catch(() => undefined);
        }
        return promise;
      };
    }

    const origOpen = XMLHttpRequest.prototype.open;
    const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
    const origSend = XMLHttpRequest.prototype.send;
    const xhrMetaMap = new WeakMap<
      XMLHttpRequest,
      { method: string; url: string; contentType: string; isTarget: boolean }
    >();

    XMLHttpRequest.prototype.open = function wrappedDrawOpen(
      this: XMLHttpRequest,
      method: string,
      url: string | URL,
      ...rest: unknown[]
    ): void {
      const urlStr = typeof url === 'string' ? url : url?.toString?.() || '';
      const isTarget =
        suppressCaptureDepth === 0 &&
        method.toUpperCase() === 'POST' &&
        isDrawWriteUrl(urlStr, location.origin);
      xhrMetaMap.set(this, {
        method,
        url: urlStr,
        contentType: 'application/json',
        isTarget,
      });
      return (origOpen as unknown as (...args: unknown[]) => void).call(
        this,
        method,
        url,
        ...rest,
      );
    };

    XMLHttpRequest.prototype.setRequestHeader = function wrappedDrawSetHeader(
      this: XMLHttpRequest,
      name: string,
      value: string,
    ): void {
      const meta = xhrMetaMap.get(this);
      if (meta && name.toLowerCase() === 'content-type' && value) {
        meta.contentType = value;
      }
      return origSetHeader.call(this, name, value);
    };

    XMLHttpRequest.prototype.send = function wrappedDrawSend(
      this: XMLHttpRequest,
      body?: Document | XMLHttpRequestBodyInit | null,
    ): void {
      const meta = xhrMetaMap.get(this);
      if (meta?.isTarget) {
        const reqBody = parseJsonSafe(body);
        const { method, url, contentType } = meta;
        this.addEventListener(
          'load',
          () => {
            if (this.status < 200 || this.status >= 300) return;
            try {
              const json =
                this.responseType === 'json'
                  ? this.response
                  : parseJsonSafe(this.responseText);
              maybeRecordWriteTemplate(method, url, contentType, reqBody, json);
            } catch {
              // Ignore non-JSON responses
            }
          },
          { once: true },
        );
      }
      return origSend.call(this, body);
    };
  }

  async function snapshotRoomStats(): Promise<LiveControlRoomStatsParsed> {
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 4_000);
    suppressCaptureDepth += 1;
    let promise: Promise<Response>;
    try {
      promise = window.fetch('/api/anchor/livepc/room_stats?time_delta=3&last_room=false', {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        headers: {
          'X-Ecom-Platform-Source': LUCKY_BAG_PLATFORM_HEADER,
        },
        signal: controller.signal,
      });
    } catch {
      suppressCaptureDepth = Math.max(0, suppressCaptureDepth - 1);
      window.clearTimeout(timeoutId);
      return { ok: false };
    }
    suppressCaptureDepth = Math.max(0, suppressCaptureDepth - 1);

    try {
      const resp = await promise;
      if (!resp.ok) {
        return { ok: false };
      }
      const json = (await resp.json()) as unknown;
      return parseLiveControlRoomStatsPayload(json);
    } catch {
      return { ok: false };
    } finally {
      window.clearTimeout(timeoutId);
    }
  }

  async function fetchDrawSearchPage(url: string): Promise<{
    ok: boolean;
    json?: unknown;
    error?: string;
  }> {
    suppressCaptureDepth += 1;
    let promise: Promise<Response>;
    try {
      promise = window.fetch(url, {
        method: 'GET',
        credentials: 'include',
        headers: {
          'X-Ecom-Platform-Source': LUCKY_BAG_PLATFORM_HEADER,
        },
      });
    } catch (err) {
      suppressCaptureDepth = Math.max(0, suppressCaptureDepth - 1);
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    suppressCaptureDepth = Math.max(0, suppressCaptureDepth - 1);

    try {
      const resp = await promise;
      if (!resp.ok) {
        return { ok: false, error: `HTTP ${resp.status}` };
      }
      const json = (await resp.json()) as unknown;
      const apiErr = getApiErrorMessage(json);
      if (apiErr) {
        return { ok: false, error: apiErr };
      }
      return { ok: true, json };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async function snapshotLuckyBags(): Promise<{
    ok: boolean;
    pending: LuckyBagActivityRaw[];
    running: LuckyBagActivityRaw[];
    truncated?: boolean;
    error?: string;
  }> {
    const nowMs = Date.now();
    const pending: LuckyBagActivityRaw[] = [];
    const seenPending = new Set<string>();
    let fetchedRawCount = 0;
    let truncated = false;
    let lastTotal: number | undefined;

    for (let page = 1; page <= LUCKY_BAG_MAX_PAGES; page += 1) {
      const pendingUrl = `/api/buyin/marketing/draw/search?_bid=mcenter_buyin&_luckybag_bid=buyin_luckybag&from_platform=pc&page=${page}&size=${LUCKY_BAG_PAGE_SIZE}&activity_id=&act_status=1&prize_name=&act_type=100`;
      const pageRes = await fetchDrawSearchPage(pendingUrl);
      if (!pageRes.ok) {
        return { ok: false, pending: [], running: [], error: pageRes.error || '查询待开始福袋失败' };
      }
      const { list, total } = extractLuckyBagListAndTotal(pageRes.json);
      if (total !== undefined && total > 0) {
        lastTotal = total;
      }
      if (list.length === 0) break;
      fetchedRawCount += list.length;

      for (const raw of list) {
        const normalized = normalizeLuckyBagRawItem(raw, 1, nowMs);
        if (!normalized || seenPending.has(normalized.activityId)) continue;
        seenPending.add(normalized.activityId);
        putBoundedDrawCache(rawDrawCache, normalized.activityId, raw);
        pending.push(normalized);
        if (pending.length >= LUCKY_BAG_MAX_PENDING) {
          if (isLuckyBagSnapshotTruncatedAtCap(pending.length, lastTotal, list.length)) {
            truncated = true;
          }
          break;
        }
      }

      if (pending.length >= LUCKY_BAG_MAX_PENDING) {
        break;
      }
      if (
        list.length < LUCKY_BAG_PAGE_SIZE ||
        (total !== undefined &&
          total > 0 &&
          (fetchedRawCount >= total || page * LUCKY_BAG_PAGE_SIZE >= total))
      ) {
        break;
      }
      if (page === LUCKY_BAG_MAX_PAGES) {
        truncated = true;
      }
    }

    const runningUrl =
      '/api/buyin/marketing/draw/search?_bid=mcenter_buyin&_luckybag_bid=buyin_luckybag&from_platform=pc&page=1&size=10&activity_id=&act_status=2&act_type=0&search_scene=1';
    const runningRes = await fetchDrawSearchPage(runningUrl);
    if (!runningRes.ok) {
      return { ok: false, pending: [], running: [], error: runningRes.error || '查询投放中福袋失败' };
    }

    const { list: runningRawList } = extractLuckyBagListAndTotal(runningRes.json);
    const running: LuckyBagActivityRaw[] = [];
    const seenRunning = new Set<string>();
    for (const raw of runningRawList) {
      const normalized = normalizeLuckyBagRawItem(raw, 2, nowMs);
      if (!normalized || seenRunning.has(normalized.activityId)) continue;
      seenRunning.add(normalized.activityId);
      putBoundedDrawCache(rawDrawCache, normalized.activityId, raw);
      running.push(normalized);
    }

    return { ok: true, pending, running, ...(truncated ? { truncated: true } : {}) };
  }

  async function fetchDrawDetail(activityId: string): Promise<Record<string, unknown> | null> {
    const cachedDetail = drawDetailCache.get(activityId);
    if (cachedDetail) return cachedDetail;

    const getUrl = `/api/buyin/marketing/draw/get?_bid=mcenter_buyin&_luckybag_bid=buyin_luckybag&from_platform=pc&activity_id=${encodeURIComponent(activityId)}`;
    const getRes = await fetchDrawSearchPage(getUrl);
    if (getRes.ok && isRecord(getRes.json) && isRecord(getRes.json.data)) {
      putBoundedDrawCache(drawDetailCache, activityId, getRes.json.data);
      return getRes.json.data;
    }
    return rawDrawCache.get(activityId) ?? null;
  }

  async function postDrawEndpoint(
    url: string,
    body: Record<string, unknown>,
    contentType = 'application/json',
  ): Promise<{ ok: boolean; status: number; json: unknown; networkError?: string }> {
    suppressCaptureDepth += 1;
    let promise: Promise<Response>;
    try {
      promise = window.fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': contentType,
          'X-Ecom-Platform-Source': LUCKY_BAG_PLATFORM_HEADER,
        },
        body: JSON.stringify(body),
      });
    } catch (err) {
      suppressCaptureDepth = Math.max(0, suppressCaptureDepth - 1);
      return {
        ok: false,
        status: 0,
        json: null,
        networkError: err instanceof Error ? err.message : String(err),
      };
    }
    suppressCaptureDepth = Math.max(0, suppressCaptureDepth - 1);

    try {
      const resp = await promise;
      const json = resp.ok ? ((await resp.json().catch(() => null)) as unknown) : null;
      return { ok: resp.ok, status: resp.status, json };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        json: null,
        networkError: err instanceof Error ? err.message : String(err),
      };
    }
  }

  function getCachedDrawMeta(activityId: string): { ompActivityId: string; productId: string } {
    const raw = drawDetailCache.get(activityId) ?? rawDrawCache.get(activityId);
    const ompActivityId =
      typeof raw?.omp_activity_id === 'string' && raw.omp_activity_id.trim()
        ? raw.omp_activity_id.trim()
        : '0';
    const prizeInfo = isRecord(raw?.prize_info) ? raw.prize_info : null;
    const rawProd = firstNonEmptyString(
      prizeInfo?.rel_product_id,
      prizeInfo?.product_id,
      raw?.rel_product_id,
      raw?.product_id,
    );
    return {
      ompActivityId,
      productId: rawProd && rawProd !== '0' ? rawProd : '',
    };
  }

  async function execLuckyBagAction(payload?: {
    action?: LuckyBagWriteAction;
    activityId?: string;
  }): Promise<{ ok: boolean; fallbackRequired?: boolean; message: string }> {
    const action = payload?.action;
    const activityId = String(payload?.activityId || '').trim();
    if (!action || !activityId) {
      return {
        ok: false,
        fallbackRequired: action === 'launch',
        message: '缺少福袋操作参数',
      };
    }

    const BUILTIN_LAUNCH_PATHNAME = '/api/buyin/marketing/draw/launch';
    const template = capturedWriteTemplates.get(action);
    if (template) {
      let templateTargetedBuiltinLaunch = false;
      if (action === 'launch') {
        try {
          const tplPathname = new URL(template.url, location.origin).pathname
            .toLowerCase()
            .replace(/\/+$/, '');
          templateTargetedBuiltinLaunch = tplPathname === BUILTIN_LAUNCH_PATHNAME;
        } catch {
          templateTargetedBuiltinLaunch = false;
        }
      }
      const nextBody = buildCapturedReplayBody(template, activityId, getCachedDrawMeta(activityId));
      if (nextBody) {
        const posted = await postDrawEndpoint(
          template.url,
          nextBody,
          template.contentType || 'application/json',
        );
        if (!posted.networkError) {
          const evaluated = evaluateLuckyBagExecResponse(posted.ok, posted.status, posted.json);
          if (evaluated.ok) {
            if (action === 'delete') {
              rawDrawCache.delete(activityId);
              drawDetailCache.delete(activityId);
            }
            return action === 'launch'
              ? evaluated
              : { ok: evaluated.ok, fallbackRequired: false, message: evaluated.message };
          }
          capturedWriteTemplates.delete(action);
          if (action === 'launch' && templateTargetedBuiltinLaunch) {
            return evaluated;
          }
        } else {
          capturedWriteTemplates.delete(action);
          if (action === 'launch' && templateTargetedBuiltinLaunch) {
            return { ok: false, fallbackRequired: true, message: posted.networkError };
          }
        }
      } else {
        // Captured template replay could not be built: evict and fall through to built-in endpoint.
        capturedWriteTemplates.delete(action);
      }
    }

    if (action === 'copy') {
      const raw = await fetchDrawDetail(activityId);
      if (!raw) {
        return {
          ok: false,
          fallbackRequired: false,
          message: '未获取到该福袋配置详情，请先刷新列表后重试',
        };
      }
      const createPayload = buildLuckyBagCreatePayloadFromRaw(raw);
      if (!createPayload) {
        return {
          ok: false,
          fallbackRequired: false,
          message: '该福袋缺少可复制的奖品配置信息',
        };
      }
      const createUrl =
        '/api/buyin/marketing/draw/create?_bid=mcenter_buyin&_luckybag_bid=buyin_luckybag&from_platform=pc';
      const posted = await postDrawEndpoint(createUrl, createPayload);
      if (posted.networkError) {
        return { ok: false, fallbackRequired: false, message: posted.networkError };
      }
      const evaluated = evaluateLuckyBagCreateResponse(posted.ok, posted.status, posted.json);
      return {
        ok: evaluated.ok,
        fallbackRequired: false,
        message: evaluated.message,
      };
    }

    if (action === 'delete') {
      const { ompActivityId, productId } = getCachedDrawMeta(activityId);
      const deleteUrl =
        '/api/buyin/marketing/draw/delete?_bid=mcenter_buyin&_luckybag_bid=buyin_luckybag&from_platform=pc';
      const deleteBody: Record<string, unknown> = {
        activity_id: activityId,
        is_from_live: true,
        from_page: 'pc',
        omp_activity_id: ompActivityId || '0',
        ...(productId ? { product_id: productId } : {}),
      };
      const posted = await postDrawEndpoint(deleteUrl, deleteBody);
      if (posted.networkError) {
        return { ok: false, fallbackRequired: false, message: posted.networkError };
      }
      if (!posted.ok) {
        return { ok: false, fallbackRequired: false, message: `HTTP ${posted.status}` };
      }
      if (!isLuckyBagApiSuccessJson(posted.json)) {
        const apiErr = getApiErrorMessage(posted.json);
        return {
          ok: false,
          fallbackRequired: false,
          message: apiErr || '删除福袋接口返回失败',
        };
      }
      rawDrawCache.delete(activityId);
      drawDetailCache.delete(activityId);
      return { ok: true, fallbackRequired: false, message: '已删除福袋' };
    }

    // action === 'launch'
    const { ompActivityId } = getCachedDrawMeta(activityId);
    const launchUrl =
      '/api/buyin/marketing/draw/launch?_bid=mcenter_buyin&_luckybag_bid=buyin_luckybag&from_platform=pc';
    const posted = await postDrawEndpoint(launchUrl, {
      activity_id: activityId,
      from_page: 'pc',
      omp_activity_id: ompActivityId || '0',
    });
    if (posted.networkError) {
      return { ok: false, fallbackRequired: true, message: posted.networkError };
    }
    return evaluateLuckyBagExecResponse(posted.ok, posted.status, posted.json);
  }

  function extractLiveControlSnapshot(): {
    ok: boolean;
    curRoomId?: string;
    livingPromotionId?: string;
    shopId?: string;
    shopName?: string;
    items: BridgeRawItem[];
  } {
    try {
      const rowEls = Array.from(
        document.querySelectorAll<HTMLElement>(
          '.rpa_lc__live-goods__goods-item, [class*="goodsItem-"]',
        ),
      );
      if (rowEls.length === 0) {
        return { ok: false, items: [] };
      }

      const byProductKey = new Map<string, BridgeRawItem>();
      let fullList: BridgeRawItem[] | null = null;
      let curRoomId = '';
      let livingPromotionId = '';
      let shopId = '';
      let shopName = '';

      for (const el of rowEls) {
        const fiberKey = Object.keys(el).find(
          (k) => k.startsWith('__reactFiber') || k.startsWith('__reactInternalInstance'),
        );
        if (!fiberKey) continue;
        let cur = (el as unknown as Record<string, any>)[fiberKey];
        for (let depth = 0; depth < 24 && cur; depth += 1) {
          const props = cur.memoizedProps || cur.pendingProps;
          if (props && typeof props === 'object') {
            if (!fullList && props.data && typeof props.data === 'object') {
              const d = props.data;
              if (typeof d.curRoomId === 'string' && d.curRoomId) curRoomId = d.curRoomId;
              if (
                (typeof d.livingPromotionId === 'string' &&
                  d.livingPromotionId.trim() &&
                  d.livingPromotionId.trim() !== '0') ||
                (typeof d.livingPromotionId === 'number' &&
                  Number.isFinite(d.livingPromotionId) &&
                  d.livingPromotionId > 0)
              ) {
                livingPromotionId = String(d.livingPromotionId).trim();
              }
              if (d.userInfo && typeof d.userInfo === 'object') {
                if (d.userInfo.doudian_shop_id) {
                  shopId = String(d.userInfo.doudian_shop_id);
                }
              }
              if (Array.isArray(d.list) && d.list.length > 0) {
                fullList = d.list;
              }
            }
            if (props.user && typeof props.user === 'object' && props.user.data) {
              if (!shopName && typeof props.user.data.shop_name === 'string') {
                shopName = props.user.data.shop_name;
              }
              if (!shopId && props.user.data.id) {
                shopId = String(props.user.data.id);
              }
            }
            const item = props.item;
            if (item && typeof item === 'object' && (item.product_id || item.promotion_id)) {
              const key = String(item.product_id || item.promotion_id);
              if (!byProductKey.has(key)) {
                byProductKey.set(key, item as BridgeRawItem);
              }
            }
          }
          cur = cur.return;
        }
        if (fullList) break;
      }

      const sourceList = fullList && fullList.length > 0 ? fullList : [...byProductKey.values()];
      const items: BridgeRawItem[] = sourceList.map((raw, idx) => ({
        index: raw?.index ?? idx + 1,
        product_id: raw?.product_id !== undefined ? String(raw.product_id) : '',
        promotion_id: raw?.promotion_id !== undefined ? String(raw.promotion_id) : '',
        title: typeof raw?.title === 'string' ? raw.title : '',
        cover: typeof raw?.cover === 'string' ? raw.cover : '',
        min_price: typeof raw?.min_price === 'number' ? raw.min_price : Number(raw?.min_price || 0),
        max_price: typeof raw?.max_price === 'number' ? raw.max_price : Number(raw?.max_price || 0),
        price_text: typeof raw?.price_text === 'string' ? raw.price_text : '到手价',
        pay_order_gmv:
          typeof raw?.pay_order_gmv === 'number' ? raw.pay_order_gmv : Number(raw?.pay_order_gmv || 0),
        pay_order_num:
          typeof raw?.pay_order_num === 'number' ? raw.pay_order_num : Number(raw?.pay_order_num || 0),
        stock_num:
          raw?.stock_num !== undefined ? Number(raw.stock_num) : undefined,
        in_prompt: Boolean(raw?.in_prompt),
        elastic_title: typeof raw?.elastic_title === 'string' ? raw.elastic_title : undefined,
        has_prompt: raw?.has_prompt !== undefined ? Boolean(raw.has_prompt) : undefined,
        funnel_detail_info: raw?.funnel_detail_info
          ? {
              exposure_ucnt_in_live: Number(raw.funnel_detail_info.exposure_ucnt_in_live || 0),
              click_ucnt_in_live: Number(raw.funnel_detail_info.click_ucnt_in_live || 0),
              create_ucnt_in_live: Number(raw.funnel_detail_info.create_ucnt_in_live || 0),
              pay_ucnt_in_live: Number(raw.funnel_detail_info.pay_ucnt_in_live || 0),
            }
          : undefined,
      }));

      return {
        ok: items.length > 0,
        curRoomId: curRoomId || undefined,
        livingPromotionId: livingPromotionId || undefined,
        shopId: shopId || undefined,
        shopName: shopName || undefined,
        items,
      };
    } catch {
      return { ok: false, items: [] };
    }
  }

  installPassiveDrawWriteObserver();

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window) return;
    const data = event.data as {
      source?: string;
      type?: string;
      requestId?: string;
      payload?: unknown;
    } | null;
    if (!data || data.source !== REQ_SOURCE || !data.type || !data.requestId) {
      return;
    }

    if (data.type === ACTION_SNAPSHOT) {
      const payload = extractLiveControlSnapshot();
      window.postMessage(
        {
          source: RES_SOURCE,
          type: ACTION_SNAPSHOT,
          requestId: data.requestId,
          payload,
        },
        '*',
      );
      return;
    }

    if (data.type === ACTION_SNAPSHOT_ROOM_STATS) {
      const requestId = data.requestId;
      void snapshotRoomStats().then((payload) => {
        window.postMessage(
          {
            source: RES_SOURCE,
            type: ACTION_SNAPSHOT_ROOM_STATS,
            requestId,
            payload,
          },
          '*',
        );
      });
      return;
    }

    if (data.type === ACTION_SNAPSHOT_LUCKY_BAGS) {
      const requestId = data.requestId;
      void snapshotLuckyBags().then((payload) => {
        window.postMessage(
          {
            source: RES_SOURCE,
            type: ACTION_SNAPSHOT_LUCKY_BAGS,
            requestId,
            payload,
          },
          '*',
        );
      });
      return;
    }

    if (data.type === ACTION_EXEC_LUCKY_BAG) {
      const requestId = data.requestId;
      void execLuckyBagAction(
        data.payload as { action?: LuckyBagWriteAction; activityId?: string } | undefined,
      ).then((payload) => {
        window.postMessage(
          {
            source: RES_SOURCE,
            type: ACTION_EXEC_LUCKY_BAG,
            requestId,
            payload,
          },
          '*',
        );
      });
    }
  });
})();
