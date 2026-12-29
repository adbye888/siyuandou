import {
  classifyTopics,
  computeOrderDeltas,
  detectQuestion,
  generateId,
  hasQuestionIntentTag,
  normalizeBuyerTags,
  normalizeText,
  parseChineseAmountYuan,
  parseChineseDurationSec,
  parseIntegerCount,
  parsePercentNumber,
  type CommentItem,
  type ConsoleVideoMode,
  type LiveConsoleMetricsSnapshot,
  type LiveConsoleProductItem,
  type LiveMetricsGranularity,
} from '@douyin-assistant/shared';
import { isAnchorBadgeLabel } from './douyin-observer.js';
import {
  detectCurrentDomExplainingLink,
  getRowExplainState,
  getRowLinkIndex,
} from './live-control-actions.js';

export interface LiveControlRoomMeta {
  roomId: string;
  roomTitle: string;
  url: string;
  pageMode: 'live_control';
  consoleVideoMode: ConsoleVideoMode;
}

export interface LiveControlObserverCallbacks {
  onComment: (comment: CommentItem) => void;
  onRoomChange?: (room: LiveControlRoomMeta) => void;
  onProductsChange?: (
    products: LiveConsoleProductItem[],
    room: LiveControlRoomMeta,
  ) => void;
  onMetricsSnapshot?: (
    snapshot: LiveConsoleMetricsSnapshot,
    room: LiveControlRoomMeta,
  ) => void;
}

const REQ_SOURCE = 'jjzl-ext-req';
const RES_SOURCE = 'jjzl-ext-res';
const ACTION_SNAPSHOT = 'SNAPSHOT_LIVE_CONTROL_GOODS';
const ACTION_SNAPSHOT_ROOM_STATS = 'SNAPSHOT_LIVE_CONTROL_ROOM_STATS';

const NAV_TEXT_BLACKLIST = new Set([
  '返回首页',
  '巨量千川',
  '精选联盟',
  '电商罗盘',
  '服务市场',
  '学习中心',
  '直播中控台',
  '直播中控',
  '旗舰店',
  '专卖店',
  '普通店',
  '企业店',
  '营业中',
  '正常营业',
  '抖店',
]);

export function isNewMessagesFoldBadgeText(raw: string): boolean {
  const compact = String(raw || '')
    .replace(/[\u200B-\u200D\uFEFF\s⌄︾∨»›]+/g, '')
    .trim();
  if (!compact) return false;
  return /^(?:\d+\+?条新消息|查看最新消息|回到最新消息)$/.test(compact);
}

export function detectConsoleVideoModeFromSignals(signals: {
  hasVideoBgClass: boolean;
  hasVisibleVideo: boolean;
}): ConsoleVideoMode {
  return signals.hasVideoBgClass || signals.hasVisibleVideo ? 'video' : 'no_video';
}

export function extractConsoleShopName(candidates: string[]): string {
  const cleanedList = candidates
    .map((s) => String(s || '').replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 2 && s.length <= 36 && !NAV_TEXT_BLACKLIST.has(s));

  const storeNamed = cleanedList.find((s) => /(?:旗舰店|专卖店|家居店|官方店|超市|店)$/.test(s));
  if (storeNamed) return storeNamed;
  return cleanedList[0] || '';
}

function cleanConsoleAuthorName(rawNickname: string, tagTexts: string[]): string {
  let clean = String(rawNickname || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  for (const t of tagTexts) {
    const cleanTag = String(t || '').trim();
    if (cleanTag && clean.startsWith(cleanTag)) {
      clean = clean.slice(cleanTag.length).trim();
    }
  }
  clean = clean.replace(/[：:]\s*$/, '').replace(/\s+/g, ' ').trim();
  return clean;
}

export function parseLiveControlCommentData(input: {
  nicknameText: string;
  tagTexts: string[];
  descriptionText: string;
  roomId: string;
  roomTitle: string;
  timestamp?: number;
}): CommentItem | null {
  const text = String(input.descriptionText || '').replace(/\s+/g, ' ').trim();
  if (!text) return null;

  const rawTags = (input.tagTexts || [])
    .map((t) => String(t || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim())
    .filter(Boolean);

  const cleanAuthor = cleanConsoleAuthorName(input.nicknameText, rawTags);
  const compactRawNick = String(input.nicknameText || '')
    .replace(/[\u200B-\u200D\uFEFF\s]+/g, '')
    .trim();
  const hasAnchorBadge = rawTags.some((t) => isAnchorBadgeLabel(t));
  const isAnchor =
    hasAnchorBadge ||
    cleanAuthor === '我' ||
    cleanAuthor === '主播' ||
    /^(?:主播我?|自动回复我?|自动发评|智能回复|智能客服|管理员|房管|场控)$/.test(cleanAuthor) ||
    /^(?:主播|自动回复|自动发评|智能回复|智能客服|管理员|房管|场控)/.test(cleanAuthor) ||
    /^(?:主播|自动回复)\S*我?[：:]?$/.test(compactRawNick);
  const author = cleanAuthor || (isAnchor ? '我' : '观众');
  const userTags = isAnchor ? [] : normalizeBuyerTags(rawTags);
  const isSystem =
    !isAnchor &&
    rawTags.length === 0 &&
    !input.nicknameText.trim() &&
    /(来了|点赞了|送出了|关注了主播|加入了粉丝团|分享了直播间|欢迎来到直播间)/.test(text);

  const isQuestion =
    !isAnchor && !isSystem && (detectQuestion(text) || hasQuestionIntentTag(userTags));

  const topics = isSystem ? ['系统动态'] : classifyTopics(text);
  if (!isSystem && !isAnchor) {
    if (userTags.includes('求讲解') && !topics.includes('看货展示')) {
      topics.push('看货展示');
    }
    if (userTags.includes('求补货') && !topics.includes('求补货')) {
      topics.push('求补货');
    }
  }

  return {
    id: generateId('cmt'),
    roomId: input.roomId,
    roomTitle: input.roomTitle,
    author,
    userTags: userTags.length > 0 ? userTags : undefined,
    text,
    isAnchor,
    isSystem,
    isQuestion,
    topics,
    timestamp: input.timestamp ?? Date.now(),
  };
}

export interface BridgeRawProductInput {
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

export function normalizeLiveControlProductFromRaw(
  raw: BridgeRawProductInput,
  livingPromotionId?: string,
  now = Date.now(),
  fallbackIndex = 0,
): LiveConsoleProductItem | null {
  const title = String(raw.title || '').trim();
  const productId = String(raw.product_id || raw.promotion_id || '').trim();
  if (!title && !productId) return null;

  const parsedIdx = Number(raw.index);
  const linkIndex =
    Number.isFinite(parsedIdx) && parsedIdx > 0 ? Math.round(parsedIdx) : fallbackIndex;
  const linkNo = linkIndex > 0 ? `${linkIndex}号链接` : '未编号';

  const minPriceYuan = Number(((Number(raw.min_price) || 0) / 100).toFixed(2));
  const maxPriceRaw = Number(((Number(raw.max_price) || 0) / 100).toFixed(2));
  const maxPriceYuan = maxPriceRaw > minPriceYuan ? maxPriceRaw : undefined;
  const payOrderGmvYuan = Number(((Number(raw.pay_order_gmv) || 0) / 100).toFixed(2));
  const payOrderNum = Math.max(0, Math.round(Number(raw.pay_order_num) || 0));
  const stockNum =
    raw.stock_num !== undefined && Number.isFinite(Number(raw.stock_num))
      ? Math.max(0, Math.round(Number(raw.stock_num)))
      : undefined;

  const exposureUcnt = raw.funnel_detail_info?.exposure_ucnt_in_live;
  const clickUcnt = raw.funnel_detail_info?.click_ucnt_in_live;
  const createUcnt = raw.funnel_detail_info?.create_ucnt_in_live;
  const payUcnt = raw.funnel_detail_info?.pay_ucnt_in_live;
  const conversionRatePct =
    exposureUcnt && exposureUcnt > 0 && payUcnt !== undefined
      ? Number(((payUcnt / exposureUcnt) * 100).toFixed(2))
      : undefined;

  const promotionId = raw.promotion_id ? String(raw.promotion_id).trim() : undefined;
  const isExplaining =
    Boolean(raw.in_prompt) ||
    Boolean(livingPromotionId && promotionId && livingPromotionId === promotionId) ||
    Boolean(livingPromotionId && productId && livingPromotionId === productId);
  const sellingPointNote =
    typeof raw.elastic_title === 'string' && raw.elastic_title.trim()
      ? raw.elastic_title.trim()
      : undefined;
  const hasPrompt = raw.has_prompt !== undefined ? Boolean(raw.has_prompt) : undefined;

  return {
    linkIndex,
    linkNo,
    productId: productId || `dom_${linkIndex}`,
    promotionId,
    title: title || `商品 ${linkNo}`,
    thumbnailUrl: String(raw.cover || '').trim(),
    minPriceYuan,
    maxPriceYuan,
    priceText: String(raw.price_text || '到手价').trim() || '到手价',
    payOrderGmvYuan,
    payOrderNum,
    stockNum,
    exposureUcnt,
    clickUcnt,
    createUcnt,
    payUcnt,
    conversionRatePct,
    isExplaining,
    hasPrompt,
    sellingPointNote,
    updatedAt: now,
  };
}

export function reconcileExplainingFlags(
  products: LiveConsoleProductItem[],
  livingPromotionId?: string,
  domRowStates?: ReadonlyMap<number, boolean>,
): LiveConsoleProductItem[] {
  const result = products.map((p) => ({ ...p }));
  const cleanLivingId = String(livingPromotionId || '').trim();
  if (cleanLivingId && cleanLivingId !== '0') {
    const hasMatch = result.some(
      (p) =>
        (Boolean(p.promotionId) && p.promotionId === cleanLivingId) ||
        (Boolean(p.productId) && p.productId === cleanLivingId),
    );
    if (hasMatch) {
      for (const p of result) {
        p.isExplaining = Boolean(
          (p.promotionId && p.promotionId === cleanLivingId) ||
            (p.productId && p.productId === cleanLivingId),
        );
      }
    }
  }

  if (domRowStates && domRowStates.size > 0) {
    let domExplainingIdx = 0;
    for (const [linkIndex, isExp] of domRowStates.entries()) {
      if (isExp && linkIndex > 0) {
        domExplainingIdx = linkIndex;
        break;
      }
    }
    if (domExplainingIdx > 0) {
      for (const p of result) {
        p.isExplaining = p.linkIndex === domExplainingIdx;
      }
    } else {
      for (const p of result) {
        if (domRowStates.has(p.linkIndex) && domRowStates.get(p.linkIndex) === false) {
          p.isExplaining = false;
        }
      }
    }
  }

  return result;
}

export function parseLiveControlProductFromDomText(input: {
  indexText: string;
  title: string;
  productId?: string;
  thumbnailUrl?: string;
  metricsText: string;
  sellingPointText?: string;
  isExplaining?: boolean;
  now?: number;
}): LiveConsoleProductItem | null {
  const title = String(input.title || '').replace(/\s+/g, ' ').trim();
  const linkIndex = Math.max(0, Math.round(Number(String(input.indexText || '').replace(/[^\d]/g, '')) || 0));
  if (!title && !input.productId) return null;

  const mText = String(input.metricsText || '').replace(/\s+/g, ' ').trim();
  const priceMatch = mText.match(/([¥￥]?[\d.,]+\s*(?:万|亿)?)\s*(?:到手价|直播价|活动价|秒杀价)/);
  const gmvMatch = mText.match(/([¥￥]?[\d.,]+\s*(?:万|亿)?)\s*成交金额/);
  const soldStockMatch = mText.match(/([\d.,]+万?)\s*\/\s*([\d.,]+万?)\s*售出\/库存/);
  const convMatch = mText.match(/([\d.]+)\s*%\s*曝光成交率/);

  const minPriceYuan = priceMatch ? parseChineseAmountYuan(priceMatch[1]) : 0;
  const payOrderGmvYuan = gmvMatch ? parseChineseAmountYuan(gmvMatch[1]) : 0;
  const payOrderNum = soldStockMatch ? parseIntegerCount(soldStockMatch[1]) : 0;
  const stockNum = soldStockMatch ? parseIntegerCount(soldStockMatch[2]) : undefined;
  const conversionRatePct = convMatch ? parsePercentNumber(convMatch[1]) : undefined;

  const productId = (input.productId || '').trim() || `link_${linkIndex || normalizeText(title).slice(0, 12)}`;
  const linkNo = linkIndex > 0 ? `${linkIndex}号链接` : '未编号';

  return {
    linkIndex,
    linkNo,
    productId,
    title: title || `商品 ${linkNo}`,
    thumbnailUrl: String(input.thumbnailUrl || '').trim(),
    minPriceYuan,
    priceText: '到手价',
    payOrderGmvYuan,
    payOrderNum,
    stockNum,
    conversionRatePct,
    isExplaining: Boolean(input.isExplaining),
    sellingPointNote: input.sellingPointText?.trim() || undefined,
    updatedAt: input.now ?? Date.now(),
  };
}

export function parseLiveControlBoardMetricsText(
  boardText: string,
  activeGranularityText?: string,
  productStats?: { totalGmvYuan?: number; totalOrders?: number },
  timestamp = Date.now(),
): LiveConsoleMetricsSnapshot | null {
  const clean = String(boardText || '').replace(/\s+/g, ' ').trim();
  if (!clean) return null;

  let granularity: LiveMetricsGranularity = 'unknown';
  const granSrc = String(activeGranularityText || '').trim();
  if (granSrc.includes('累计')) granularity = 'cumulative';
  else if (granSrc.includes('1分钟')) granularity = '1m';
  else if (granSrc.includes('5分钟')) granularity = '5m';
  else if (clean.includes('累计成交金额')) granularity = 'cumulative';

  const gmvMatch = clean.match(
    /(?:累计成交金额|成交金额)[^\d¥￥]{0,12}([¥￥]?\s*[\d.,]+\s*(?:万|亿)?)/,
  );
  const onlineMatch = clean.match(
    /(?:实时在线人数|平均在线人数)[^\d]{0,12}([\d.,]+\s*万?)/,
  );
  const watchPayMatch = clean.match(/观看成交率[^\d]{0,12}([\d.]+)\s*%/);
  const uvMatch = clean.match(/UV价值[^\d¥￥]{0,12}([¥￥]?\s*[\d.,]+\s*(?:万|亿)?)/);
  const fansMatch = clean.match(/新增粉丝数[^\d]{0,12}([\d.,]+\s*万?)/);
  const durationMatch = clean.match(/人均看播时长[^\d]{0,12}([^\s]+(?:\s*\d+\s*秒)?)/);
  const updateTimeMatch = clean.match(/(\d{1,2}:\d{2})\s*更新/);
  const liveStatus = clean.includes('未开播')
    ? '未开播'
    : clean.includes('已下播')
      ? '已下播'
      : clean.includes('已结束')
        ? '已结束'
        : /直播中(?!控)/.test(clean)
          ? '直播中'
          : undefined;

  if (!gmvMatch && !onlineMatch && !watchPayMatch && !uvMatch) {
    return null;
  }

  return {
    timestamp,
    granularity,
    liveStatus,
    sourceUpdateTime: updateTimeMatch?.[1],
    cumulativeGmvYuan: gmvMatch ? parseChineseAmountYuan(gmvMatch[1]) : 0,
    onlineUserCount: onlineMatch ? parseIntegerCount(onlineMatch[1]) : 0,
    watchPayRatePct: watchPayMatch ? parsePercentNumber(watchPayMatch[1]) : 0,
    uvValueYuan: uvMatch ? parseChineseAmountYuan(uvMatch[1]) : 0,
    newFansCount: fansMatch ? parseIntegerCount(fansMatch[1]) : 0,
    avgWatchDurationSec: durationMatch ? parseChineseDurationSec(durationMatch[1]) : 0,
    productTotalGmvYuan: productStats?.totalGmvYuan,
    productTotalOrders: productStats?.totalOrders,
  };
}

function readCleanNicknameText(nickEl: Element): { nicknameText: string; tagTexts: string[] } {
  const tagNodes = [
    ...nickEl.querySelectorAll('[class*="tag-"], [class*="tagItem-"]'),
  ].filter((node) => !node.querySelector('[class*="tag-"]'));

  const tagTexts: string[] = [];
  for (const tagNode of tagNodes) {
    const t = (tagNode.textContent || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
    if (t && !tagTexts.includes(t)) tagTexts.push(t);
  }

  const clone = nickEl.cloneNode(true) as Element;
  clone
    .querySelectorAll('[class*="commentLabels-"], [class*="taglist-"], [class*="tag-"]')
    .forEach((n) => n.remove());
  const nicknameText = (clone.textContent || '').replace(/\s+/g, ' ').trim();
  return { nicknameText, tagTexts };
}

export class LiveControlObserver {
  private callbacks: LiveControlObserverCallbacks;
  private mutationObserver: MutationObserver | null = null;
  private observedContainer: Element | null = null;
  private trackedScrollContainers = new WeakSet<Element>();
  private pollTimer: number | null = null;
  private keepLatestTimer: number | null = null;
  private captureTimer: number | null = null;
  private initialCaptureTimer: number | null = null;
  private captureInFlight = false;
  private productsCaptureSeq = 0;
  private granularityClickHandler: ((ev: Event) => void) | null = null;
  private explainClickHandler: ((ev: Event) => void) | null = null;
  private explainClickTimers: number[] = [];
  private seenElements = new WeakSet<Element>();
  private recentDedup = new Map<string, number>();
  private commentElements = new Map<
    string,
    { el: WeakRef<HTMLElement>; author: string; text: string }
  >();

  private bridgeCurRoomId = '';
  private bridgeShopName = '';
  private lastUrl = '';
  private lastRoomKey = '';
  private lastProductsSignature = '';
  private latestProducts: LiveConsoleProductItem[] = [];
  private lastMetricsSnapProducts: LiveConsoleProductItem[] = [];
  private userPausedCumulativeUntil = 0;
  private userBrowsingPauseUntil = 0;
  private autoKeepLatestMessages = true;
  private lastKeepLatestActionAt = 0;
  private lastProductsSyncAt = 0;
  private lastRefreshNowAt = 0;

  constructor(callbacks: LiveControlObserverCallbacks) {
    this.callbacks = callbacks;
  }

  start(): void {
    this.lastUrl = location.href;
    this.attachGranularityClickTracker();
    this.attachExplainClickTracker();
    this.attachIfReady(true);
    this.notifyRoomIfChanged();

    this.pollTimer = window.setInterval(() => {
      if (location.href !== this.lastUrl) {
        this.lastUrl = location.href;
        this.detachObserver();
      }
      if (!this.observedContainer || !document.contains(this.observedContainer)) {
        this.attachIfReady(true);
      }
      this.notifyRoomIfChanged();
      this.checkDomExplainingDrift();
      this.pruneDedup();
    }, 1500);

    // Ensure "累计" is automatically selected shortly after page loads
    this.initialCaptureTimer = window.setTimeout(() => {
      this.initialCaptureTimer = null;
      void this.ensureCumulativeSelected().then(() => this.captureAllOnce(true));
    }, 1800);

    this.captureTimer = window.setInterval(() => {
      void this.captureAllOnce(false);
    }, 20_000);

    this.keepLatestTimer = window.setInterval(() => {
      this.keepLatestMessagesIfIdle();
    }, 1200);
  }

  stop(): void {
    this.detachObserver();
    if (this.granularityClickHandler) {
      document.removeEventListener('click', this.granularityClickHandler, true);
      this.granularityClickHandler = null;
    }
    if (this.explainClickHandler) {
      document.removeEventListener('click', this.explainClickHandler, true);
      this.explainClickHandler = null;
    }
    this.clearExplainClickTimers();
    if (this.initialCaptureTimer !== null) {
      window.clearTimeout(this.initialCaptureTimer);
      this.initialCaptureTimer = null;
    }
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.captureTimer !== null) {
      window.clearInterval(this.captureTimer);
      this.captureTimer = null;
    }
    if (this.keepLatestTimer !== null) {
      window.clearInterval(this.keepLatestTimer);
      this.keepLatestTimer = null;
    }
  }

  setAutoKeepLatest(enabled: boolean): void {
    this.autoKeepLatestMessages = Boolean(enabled);
    if (this.autoKeepLatestMessages) {
      this.userBrowsingPauseUntil = 0;
      this.keepLatestMessagesNow();
    }
  }

  getAutoKeepLatest(): boolean {
    return this.autoKeepLatestMessages;
  }

  pauseAutoKeepLatestTemporarily(ms = 1800): void {
    this.userBrowsingPauseUntil = Math.max(this.userBrowsingPauseUntil, Date.now() + ms);
  }

  keepLatestMessagesNow(): boolean {
    const scopeRoot =
      document.querySelector('[class*="commentV2-"]') ||
      document.querySelector('[class*="contentArea-"]');
    if (!scopeRoot) return false;

    let acted = false;

    // 1. Click collapsed "N条新消息" pill inside comment section (prefer compact inner clickable node)
    const candidates = [...scopeRoot.querySelectorAll<HTMLElement>('button, div, span')].filter(
      (node) => {
        const text = (node.textContent || '').trim();
        if (!text || text.length > 24) return false;
        if (!isNewMessagesFoldBadgeText(text)) return false;
        const rect = node.getBoundingClientRect();
        return rect.width > 20 && rect.width < 260 && rect.height > 12 && rect.height < 64;
      },
    );

    if (candidates.length > 0) {
      // Pick the smallest (innermost) visible badge element
      candidates.sort((a, b) => {
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        return ra.width * ra.height - rb.width * rb.height;
      });
      const target = candidates[0];
      const clickEl = target.closest('button') || target;
      if (clickEl instanceof HTMLElement) {
        clickEl.click();
        acted = true;
      }
    }

    // 2. Ensure comment list stays scrolled to bottom so virtual/live feed never freezes
    const listEl = document.querySelector<HTMLElement>('[class*="commentList-"]');
    if (listEl) {
      const distanceToBottom = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight;
      if (distanceToBottom > 36) {
        listEl.scrollTop = listEl.scrollHeight;
        acted = true;
      }
    }

    if (acted) {
      this.lastKeepLatestActionAt = Date.now();
    }
    return acted;
  }

  private keepLatestMessagesIfIdle(): void {
    if (!this.autoKeepLatestMessages) return;
    const now = Date.now();
    if (now < this.userBrowsingPauseUntil) return;
    if (now - this.lastKeepLatestActionAt < 900) return;
    this.keepLatestMessagesNow();
  }

  async refreshSnapshotNow(): Promise<void> {
    const now = Date.now();
    if (now - this.lastRefreshNowAt < 2_000) return;
    this.lastRefreshNowAt = now;
    await this.captureAllOnce(true);
  }

  getVideoMode(): ConsoleVideoMode {
    const commentV2 = document.querySelector('[class*="commentV2-"]');
    const hasVideoBgClass = Boolean(
      commentV2 && /videoBg|videobg/i.test(String(commentV2.className || '')),
    );
    const hasVisibleVideo = [...document.querySelectorAll('video')].some((v) => {
      const rect = v.getBoundingClientRect();
      return rect.width >= 120 && rect.height >= 120;
    });
    return detectConsoleVideoModeFromSignals({ hasVideoBgClass, hasVisibleVideo });
  }

  detectShopName(): string {
    if (this.bridgeShopName) return this.bridgeShopName;
    const candidates: string[] = [];
    document
      .querySelectorAll(
        '[class*="userName"], [class*="shopName"], header [class*="name"], [class*="header"] [class*="title"]',
      )
      .forEach((node) => {
        if (node.children.length === 0 || (node.textContent || '').trim().length <= 40) {
          const text = (node.textContent || '').trim();
          if (text) candidates.push(text);
        }
      });
    return extractConsoleShopName(candidates);
  }

  getRoomMeta(): LiveControlRoomMeta {
    const shopName = this.detectShopName();
    const roomId = this.bridgeCurRoomId || (shopName ? `live-control:${shopName}` : 'live-control');
    const roomTitle = shopName ? `${shopName} · 直播中控台` : '抖音直播中控台';
    return {
      roomId,
      roomTitle,
      url: location.href,
      pageMode: 'live_control',
      consoleVideoMode: this.getVideoMode(),
    };
  }

  getLatestProducts(): LiveConsoleProductItem[] {
    return this.latestProducts;
  }

  /**
   * 在中控台商品列表中滚动定位到指定编号/ID 的商品行并短暂高亮闪烁。
   */
  scrollToProductRow(linkIndex: number, productId?: string, title?: string): boolean {
    const rows = [...document.querySelectorAll<HTMLElement>('.rpa_lc__live-goods__goods-item')];
    if (rows.length === 0) return false;

    const normTitle = title ? normalizeText(title).slice(0, 12) : '';

    const matchedRow =
      rows.find((row) => {
        if (productId && (row.textContent || '').includes(productId)) return true;
        const idxInput = row.querySelector<HTMLInputElement>('[class*="indexWrapper-"] input');
        const idxDigits = (
          idxInput?.value ||
          row.querySelector('[class*="indexWrapper-"]')?.textContent ||
          ''
        ).replace(/[^\d]/g, '');
        const rowIdx = idxDigits ? Number(idxDigits) : 0;
        if (linkIndex > 0 && rowIdx > 0) {
          return rowIdx === linkIndex;
        }
        if (normTitle && normTitle.length >= 4) {
          const rowTitle = normalizeText(row.querySelector('[class*="title-"]')?.textContent || '');
          if (rowTitle.includes(normTitle)) return true;
        }
        return false;
      }) || null;

    if (!matchedRow) return false;

    try {
      matchedRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch {
      matchedRow.scrollIntoView();
    }

    const prevOutline = matchedRow.style.outline;
    const prevOutlineOffset = matchedRow.style.outlineOffset;
    const prevTransition = matchedRow.style.transition;
    matchedRow.style.transition = 'outline 0.2s ease';
    matchedRow.style.outline = '2px solid #3b82f6';
    matchedRow.style.outlineOffset = '-2px';
    window.setTimeout(() => {
      matchedRow.style.outline = prevOutline;
      matchedRow.style.outlineOffset = prevOutlineOffset;
      matchedRow.style.transition = prevTransition;
    }, 2200);
    return true;
  }

  getCommentElement(
    commentId?: string,
    author?: string,
    text?: string,
  ): HTMLElement | null {
    if (commentId) {
      const cached = this.commentElements.get(commentId);
      const refEl = cached?.el.deref();
      if (refEl && refEl.isConnected) {
        return refEl;
      }
    }

    const normTargetText = normalizeText(text || '');
    const normTargetAuthor = normalizeText(author || '');
    if (!normTargetText) return null;

    const items = [...document.querySelectorAll<HTMLElement>('[class*="commentItem-"]')].reverse();
    for (const item of items) {
      const desc = item.querySelector('[class*="description-"]');
      const descText = normalizeText(desc?.textContent || '');
      if (!descText || descText !== normTargetText) continue;
      if (normTargetAuthor && normTargetAuthor !== '观众') {
        const nickEl = item.querySelector('[class*="nickname-"]');
        const { nicknameText, tagTexts } = nickEl
          ? readCleanNicknameText(nickEl)
          : { nicknameText: '', tagTexts: [] };
        const cleanAuthor = normalizeText(cleanConsoleAuthorName(nicknameText, tagTexts));
        if (cleanAuthor && cleanAuthor !== normTargetAuthor) continue;
      }
      return item;
    }
    return null;
  }

  private notifyRoomIfChanged(): void {
    const meta = this.getRoomMeta();
    const key = `${meta.roomId}|${meta.roomTitle}|${meta.consoleVideoMode}`;
    if (key !== this.lastRoomKey) {
      this.lastRoomKey = key;
      this.callbacks.onRoomChange?.(meta);
    }
  }

  private attachGranularityClickTracker(): void {
    if (this.granularityClickHandler) {
      document.removeEventListener('click', this.granularityClickHandler, true);
    }
    this.granularityClickHandler = (ev: Event) => {
      if (!ev.isTrusted) return;
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target) return;
      const item = target.closest('[class*="multiSwitch-"] [class*="optionItem-"]');
      if (!item) return;
      const label = (item.textContent || '').trim();
      if (label === '每1分钟' || label === '每5分钟') {
        this.userPausedCumulativeUntil = Date.now() + 2 * 60_000;
      } else if (label === '累计') {
        this.userPausedCumulativeUntil = 0;
      }
    };
    document.addEventListener('click', this.granularityClickHandler, true);
  }

  private clearExplainClickTimers(): void {
    for (const id of this.explainClickTimers) {
      window.clearTimeout(id);
    }
    this.explainClickTimers = [];
  }

  private scheduleFastExplainCapture(): void {
    this.clearExplainClickTimers();
    for (const delayMs of [450, 1200]) {
      const id = window.setTimeout(() => {
        this.explainClickTimers = this.explainClickTimers.filter((t) => t !== id);
        void this.captureProductsAndCheckOrders();
      }, delayMs);
      this.explainClickTimers.push(id);
    }
  }

  private attachExplainClickTracker(): void {
    if (this.explainClickHandler) {
      document.removeEventListener('click', this.explainClickHandler, true);
    }
    this.explainClickHandler = (ev: Event) => {
      if (!ev.isTrusted) return;
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target) return;
      const row = target.closest('.rpa_lc__live-goods__goods-item');
      if (!row) return;
      const btnOrTarget = target.closest('button, [role="button"]') || target;
      if (btnOrTarget === row) return;
      const label = (btnOrTarget.textContent || '').replace(/\s+/g, '').trim();
      if (!label || label.length > 12 || !label.includes('讲解')) return;
      this.scheduleFastExplainCapture();
    };
    document.addEventListener('click', this.explainClickHandler, true);
  }

  private readMountedDomExplainingStates(): Map<number, boolean> {
    const map = new Map<number, boolean>();
    if (typeof document === 'undefined') return map;
    const rows = document.querySelectorAll<HTMLElement>('.rpa_lc__live-goods__goods-item');
    for (const row of rows) {
      const linkIndex = getRowLinkIndex(row);
      if (linkIndex > 0) {
        map.set(linkIndex, getRowExplainState(row).isExplaining);
      }
    }
    return map;
  }

  private checkDomExplainingDrift(): void {
    if (this.latestProducts.length === 0) return;
    const domExplaining = detectCurrentDomExplainingLink();
    const cachedExplainingIdx = this.latestProducts.find((p) => p.isExplaining)?.linkIndex ?? 0;

    if (domExplaining && domExplaining.linkIndex !== cachedExplainingIdx) {
      void this.captureProductsAndCheckOrders();
      return;
    }

    if (!domExplaining && cachedExplainingIdx > 0) {
      const domRowStates = this.readMountedDomExplainingStates();
      if (domRowStates.get(cachedExplainingIdx) === false) {
        void this.captureProductsAndCheckOrders();
      }
    }
  }

  private async ensureCumulativeSelected(): Promise<boolean> {
    if (Date.now() < this.userPausedCumulativeUntil) {
      return false;
    }
    const items = [...document.querySelectorAll<HTMLElement>('[class*="multiSwitch-"] [class*="optionItem-"]')];
    const cumBtn = items.find((el) => (el.textContent || '').trim() === '累计');
    if (!cumBtn) return false;
    const isActive = String(cumBtn.className || '').includes('active-');
    if (isActive) return true;
    cumBtn.click();
    await new Promise((resolve) => window.setTimeout(resolve, 600));
    return true;
  }

  private detachObserver(): void {
    this.mutationObserver?.disconnect();
    this.mutationObserver = null;
    this.observedContainer = null;
  }

  private attachIfReady(scanExisting: boolean): void {
    const container =
      document.querySelector('[class*="commentList-"]') ||
      document.querySelector('[class*="commentListViewport-"]');
    if (!container) return;

    this.observedContainer = container;
    if (!this.trackedScrollContainers.has(container)) {
      this.trackedScrollContainers.add(container);
      const pauseForUser = (ev: Event) => {
        if (!ev.isTrusted) return;
        this.pauseAutoKeepLatestTemporarily(4500);
      };
      container.addEventListener('wheel', pauseForUser, { passive: true });
      container.addEventListener('pointerdown', pauseForUser, { passive: true });
    }
    this.notifyRoomIfChanged();

    if (scanExisting) {
      const existing = [...container.querySelectorAll('[class*="commentItem-"]')];
      const recent = existing.slice(-25);
      recent.forEach((el, idx) => {
        const tsOffset = (recent.length - idx) * 150;
        this.processCommentElement(el, Date.now() - tsOffset);
      });
    }

    this.mutationObserver = new MutationObserver((mutations) => {
      try {
        for (const m of mutations) {
          for (const node of m.addedNodes) {
            if (!(node instanceof Element)) continue;
            if (node.matches('[class*="commentItem-"]')) {
              this.processCommentElement(node, Date.now());
            } else {
              node
                .querySelectorAll('[class*="commentItem-"]')
                .forEach((el) => this.processCommentElement(el, Date.now()));
            }
          }
        }
      } catch {
        // Ignore transient DOM mutation errors
      }
    });

    this.mutationObserver.observe(container, { childList: true, subtree: true });
  }

  private pruneDedup(): void {
    const cutoff = Date.now() - 25_000;
    for (const [k, ts] of this.recentDedup.entries()) {
      if (ts < cutoff) this.recentDedup.delete(k);
    }
    if (this.commentElements.size > 300) {
      const keys = [...this.commentElements.keys()];
      for (const k of keys.slice(0, this.commentElements.size - 250)) {
        this.commentElements.delete(k);
      }
    }
  }

  private processCommentElement(el: Element, timestamp: number): void {
    if (this.seenElements.has(el)) return;
    this.seenElements.add(el);

    const nickEl = el.querySelector('[class*="nickname-"]');
    const descEl = el.querySelector('[class*="description-"]');
    const { nicknameText, tagTexts } = nickEl
      ? readCleanNicknameText(nickEl)
      : { nicknameText: '', tagTexts: [] };

    const descriptionText = descEl
      ? (descEl.textContent || '').trim()
      : (el.textContent || '').replace(nicknameText, '').trim();

    const meta = this.getRoomMeta();
    const comment = parseLiveControlCommentData({
      nicknameText,
      tagTexts,
      descriptionText,
      roomId: meta.roomId,
      roomTitle: meta.roomTitle,
      timestamp,
    });
    if (!comment) return;

    const dedupKey = `${normalizeText(comment.author)}::${normalizeText(comment.text)}`;
    const prevTs = this.recentDedup.get(dedupKey);
    if (prevTs !== undefined && Math.abs(timestamp - prevTs) < 25_000) return;

    this.recentDedup.set(dedupKey, timestamp);
    if (this.recentDedup.size > 500) this.pruneDedup();

    if (el instanceof HTMLElement) {
      this.commentElements.set(comment.id, {
        el: new WeakRef(el),
        author: comment.author,
        text: comment.text,
      });
    }

    this.callbacks.onComment(comment);
  }

  private requestMainWorldProductsSnapshot(): Promise<{
    ok: boolean;
    curRoomId?: string;
    livingPromotionId?: string;
    shopName?: string;
    items: BridgeRawProductInput[];
  }> {
    return new Promise((resolve) => {
      const requestId = `goods_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const timeout = window.setTimeout(() => {
        window.removeEventListener('message', onMsg);
        resolve({ ok: false, items: [] });
      }, 900);

      const onMsg = (ev: MessageEvent) => {
        if (ev.source !== window) return;
        const data = ev.data as {
          source?: string;
          type?: string;
          requestId?: string;
          payload?: {
            ok: boolean;
            curRoomId?: string;
            livingPromotionId?: string;
            shopName?: string;
            items: BridgeRawProductInput[];
          };
        } | null;
        if (
          !data ||
          data.source !== RES_SOURCE ||
          data.type !== ACTION_SNAPSHOT ||
          data.requestId !== requestId
        ) {
          return;
        }
        window.removeEventListener('message', onMsg);
        window.clearTimeout(timeout);
        resolve(data.payload || { ok: false, items: [] });
      };

      window.addEventListener('message', onMsg);
      window.postMessage({ source: REQ_SOURCE, type: ACTION_SNAPSHOT, requestId }, '*');
    });
  }

  private requestMainWorldRoomStatsSnapshot(): Promise<{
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
  }> {
    return new Promise((resolve) => {
      const requestId = `room_stats_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const timeout = window.setTimeout(() => {
        window.removeEventListener('message', onMsg);
        resolve({ ok: false });
      }, 1800);

      const onMsg = (ev: MessageEvent) => {
        if (ev.source !== window) return;
        const data = ev.data as {
          source?: string;
          type?: string;
          requestId?: string;
          payload?: {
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
          };
        } | null;
        if (
          !data ||
          data.source !== RES_SOURCE ||
          data.type !== ACTION_SNAPSHOT_ROOM_STATS ||
          data.requestId !== requestId
        ) {
          return;
        }
        window.removeEventListener('message', onMsg);
        window.clearTimeout(timeout);
        resolve(data.payload || { ok: false });
      };

      window.addEventListener('message', onMsg);
      window.postMessage(
        { source: REQ_SOURCE, type: ACTION_SNAPSHOT_ROOM_STATS, requestId },
        '*',
      );
    });
  }

  private scrapeDomProductsFallback(now: number): LiveConsoleProductItem[] {
    const rows = [...document.querySelectorAll<HTMLElement>('.rpa_lc__live-goods__goods-item')];
    const parsed: LiveConsoleProductItem[] = [];
    for (const row of rows) {
      const idxInput = row.querySelector<HTMLInputElement>('[class*="indexWrapper-"] input');
      const idxText = idxInput?.value || row.querySelector('[class*="indexWrapper-"]')?.textContent || '';
      const title = row.querySelector('[class*="title-"]')?.textContent || '';
      const img = row.querySelector<HTMLImageElement>('img[src*="ecom"], img');
      const thumbnailUrl = img?.currentSrc || img?.getAttribute('src') || '';
      const metricsCol =
        row.querySelector('.auxo-col-13') ||
        row.querySelector('[class*="upper-"] > div:last-child') ||
        row;
      const metricsText = metricsCol.textContent || '';
      const isExplaining = (row.textContent || '').includes('讲解中');
      const item = parseLiveControlProductFromDomText({
        indexText: idxText,
        title,
        thumbnailUrl,
        metricsText,
        isExplaining,
        now,
      });
      if (item) parsed.push(item);
    }
    return parsed;
  }

  private async captureAllOnce(forceMetrics: boolean): Promise<void> {
    if (this.captureInFlight) return;
    this.captureInFlight = true;
    try {
      const capturedOnSpike = await this.captureProductsAndCheckOrders();
      if (!capturedOnSpike || forceMetrics) {
        await this.captureBoardMetrics(forceMetrics);
      }
    } finally {
      this.captureInFlight = false;
    }
  }

  private async captureProductsAndCheckOrders(): Promise<boolean> {
    const seq = ++this.productsCaptureSeq;
    const now = Date.now();
    const bridgeRes = await this.requestMainWorldProductsSnapshot();
    if (seq !== this.productsCaptureSeq) return false;
    if (bridgeRes.curRoomId && bridgeRes.curRoomId !== this.bridgeCurRoomId) {
      this.bridgeCurRoomId = bridgeRes.curRoomId;
    }
    if (bridgeRes.shopName && bridgeRes.shopName !== this.bridgeShopName) {
      this.bridgeShopName = bridgeRes.shopName;
    }
    this.notifyRoomIfChanged();

    let products: LiveConsoleProductItem[] = [];
    if (bridgeRes.ok && bridgeRes.items.length > 0) {
      products = bridgeRes.items
        .map((raw, idx) =>
          normalizeLiveControlProductFromRaw(raw, bridgeRes.livingPromotionId, now, idx + 1),
        )
        .filter((x): x is LiveConsoleProductItem => Boolean(x));
    }

    if (products.length === 0) {
      products = this.scrapeDomProductsFallback(now);
    }

    if (products.length === 0) return false;

    const domRowStates = this.readMountedDomExplainingStates();
    products = reconcileExplainingFlags(products, bridgeRes.livingPromotionId, domRowStates);

    products.sort((a, b) => a.linkIndex - b.linkIndex);
    const sig = products
      .map(
        (p) =>
          `${p.linkIndex}:${p.productId}:${p.minPriceYuan}:${p.payOrderGmvYuan}:${p.payOrderNum}:${p.stockNum ?? ''}:${p.isExplaining ? 1 : 0}:${p.hasPrompt ? 1 : 0}:${p.sellingPointNote ?? ''}`,
      )
      .join('|');

    const deltas = computeOrderDeltas(this.lastMetricsSnapProducts, products);
    this.latestProducts = products;

    if (sig !== this.lastProductsSignature || now - this.lastProductsSyncAt >= 60_000) {
      this.lastProductsSignature = sig;
      this.lastProductsSyncAt = now;
      this.callbacks.onProductsChange?.(products, this.getRoomMeta());
    }

    // Immediate order-spike snapshot when any link gains orders or GMV!
    if (deltas.deltaOrders > 0 || deltas.deltaGmvYuan > 0) {
      await this.captureBoardMetrics(true, deltas);
      return true;
    }

    return false;
  }

  private async captureBoardMetrics(
    _force: boolean,
    precomputedDeltas?: {
      deltaOrders: number;
      deltaGmvYuan: number;
      newOrderLinks: ReturnType<typeof computeOrderDeltas>['newOrderLinks'];
    },
  ): Promise<void> {
    const roomStats = await this.requestMainWorldRoomStatsSnapshot();
    if (!roomStats.ok) {
      await this.ensureCumulativeSelected();
    }

    const navHeader = document.querySelector('[class*="navHeader-"]');
    const boardRoot = navHeader?.parentElement;
    const activeGranularityText =
      document
        .querySelector('[class*="multiSwitch-"] [class*="optionItem-"][class*="active-"]')
        ?.textContent?.trim() || '';

    const liveDataEl = boardRoot?.querySelector('[class*="liveData-"]') || boardRoot;
    const headerPrefix = (navHeader?.textContent || '').replace(/\s+/g, ' ').trim();
    const dataText = (liveDataEl?.textContent || '').replace(/\s+/g, ' ').trim();
    const combinedText = dataText.includes(headerPrefix) ? dataText : `${headerPrefix} ${dataText}`;

    const totalGmvYuan = Number(
      this.latestProducts.reduce((sum, p) => sum + (Number(p.payOrderGmvYuan) || 0), 0).toFixed(2),
    );
    const totalOrders = this.latestProducts.reduce(
      (sum, p) => sum + (Number(p.payOrderNum) || 0),
      0,
    );
    const now = Date.now();
    const hasProducts = this.latestProducts.length > 0;
    const domParsed = parseLiveControlBoardMetricsText(
      combinedText,
      activeGranularityText,
      hasProducts ? { totalGmvYuan, totalOrders } : undefined,
      now,
    );

    const domLiveStatus =
      domParsed?.liveStatus ||
      (combinedText.includes('未开播')
        ? '未开播'
        : combinedText.includes('已下播')
          ? '已下播'
          : combinedText.includes('已结束')
            ? '已结束'
            : /直播中(?!控)/.test(combinedText)
              ? '直播中'
              : undefined);

    let parsed: LiveConsoleMetricsSnapshot | null = null;
    if (roomStats.ok) {
      const domCum =
        domParsed && (domParsed.granularity === 'cumulative' || domParsed.granularity === 'unknown')
          ? domParsed
          : null;
      const liveStatus =
        domLiveStatus || ((roomStats.onlineUsers ?? 0) > 0 ? '直播中' : undefined);
      parsed = {
        timestamp: now,
        granularity: 'cumulative',
        ...(liveStatus ? { liveStatus } : {}),
        ...(domParsed?.sourceUpdateTime ? { sourceUpdateTime: domParsed.sourceUpdateTime } : {}),
        cumulativeGmvYuan: roomStats.gmvYuan ?? domCum?.cumulativeGmvYuan ?? 0,
        ...(roomStats.userPayAmtYuan !== undefined
          ? { userPayAmtYuan: roomStats.userPayAmtYuan }
          : {}),
        onlineUserCount: roomStats.onlineUsers ?? domParsed?.onlineUserCount ?? 0,
        watchPayRatePct: roomStats.watchPayRatePct ?? domCum?.watchPayRatePct ?? 0,
        uvValueYuan: roomStats.uvValueYuan ?? domCum?.uvValueYuan ?? 0,
        newFansCount: roomStats.newFansCount ?? domCum?.newFansCount ?? 0,
        avgWatchDurationSec: roomStats.avgWatchDurationSec ?? domCum?.avgWatchDurationSec ?? 0,
        ...(roomStats.watchUcnt !== undefined ? { exactWatchUcnt: roomStats.watchUcnt } : {}),
        ...(roomStats.exactPayUsers !== undefined
          ? { exactPayUsers: roomStats.exactPayUsers }
          : {}),
        ...(hasProducts
          ? { productTotalGmvYuan: totalGmvYuan, productTotalOrders: totalOrders }
          : {}),
      };
    } else {
      parsed = domParsed;
    }

    if (!parsed) return;

    const deltas =
      precomputedDeltas || computeOrderDeltas(this.lastMetricsSnapProducts, this.latestProducts);
    if (this.latestProducts.length > 0) {
      this.lastMetricsSnapProducts = this.latestProducts.map((item) => ({ ...item }));
    }

    const explainingItem = this.latestProducts.find((p) => p.isExplaining);

    const snapshot: LiveConsoleMetricsSnapshot = {
      ...parsed,
      deltaOrders: deltas.deltaOrders > 0 ? deltas.deltaOrders : undefined,
      deltaGmvYuan: deltas.deltaGmvYuan > 0 ? deltas.deltaGmvYuan : undefined,
      newOrderLinks: deltas.newOrderLinks.length > 0 ? deltas.newOrderLinks : undefined,
      explainingLinkNo: explainingItem?.linkNo,
      explainingProductId: explainingItem?.productId,
      explainingTitle: explainingItem?.title,
    };

    this.callbacks.onMetricsSnapshot?.(snapshot, this.getRoomMeta());
  }
}
