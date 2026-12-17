import { formatBuyerTagsForPrompt, hasHighIntentTag } from './buyer-tags.js';
import {
  classifyTopicMessage,
  dedupeTopicRecords,
  inferStoreAnchorRecords,
  isStaffOrAutoReplyRecord,
} from './insights.js';
import { formatDateKey, generateId } from './presets.js';
import type {
  CloudLiveProductRecord,
  CloudLiveProductSummary,
  CloudTopicRecord,
  LiveConsoleProductItem,
  LiveProductAnalyticsItem,
  LiveProductFunnelDiagnosis,
  LiveProductHeatLevel,
  ProductItem,
} from './types.js';
import type { WarmupFilterContext } from './warmup-filter.js';

const CHINESE_DIGITS: Record<string, number> = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

function parseChineseInt(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (s === '十') return 10;
  if (s.includes('十')) {
    const [left, right] = s.split('十');
    const tens = left ? CHINESE_DIGITS[left] : 1;
    const ones = right ? CHINESE_DIGITS[right] : 0;
    if (tens === undefined || ones === undefined) return null;
    return tens * 10 + ones;
  }
  if (s.length === 1 && CHINESE_DIGITS[s] !== undefined) {
    return CHINESE_DIGITS[s];
  }
  return null;
}

/**
 * 从弹幕内容中提取提及的直播间商品链接编号（支持 1~300 号，阿拉伯与中文数字）。
 * 避免将尺寸（如 1.4米、160cm）、时长（48小时）、厚度（1.2公分）误判为链接编号。
 */
export function extractMentionedLinkNumbers(text: string): number[] {
  const raw = String(text || '').trim();
  if (!raw) return [];

  const hits: Array<{ pos: number; num: number }> = [];
  const pushHit = (pos: number, n: number | null) => {
    if (n !== null && Number.isInteger(n) && n >= 1 && n <= 300) {
      hits.push({ pos, num: n });
    }
  };

  // 1. 阿拉伯数字序号序列，如 "3号"、"12号链接"、"第5号"、"拍1 2 4号"、"1、2号"
  const arabicGroupRe = /(?<![.\d])(\d{1,3}(?:\s*[,，、/和&\s]+\s*\d{1,3})*)\s*号(?!码)/g;
  for (const m of raw.matchAll(arabicGroupRe)) {
    const basePos = m.index ?? 0;
    const body = m[1] || '';
    for (const numMatch of body.matchAll(/\d{1,3}/g)) {
      pushHit(basePos + (numMatch.index ?? 0), Number(numMatch[0]));
    }
  }

  // 2. "小黄车3" / "链接12" / "#3"
  const prefixRe = /(?:小黄车|链接|#)\s*(\d{1,3})(?![.\d万千百元块米cmCm毫分秒年])/g;
  for (const m of raw.matchAll(prefixRe)) {
    pushHit(m.index ?? 0, Number(m[1]));
  }

  // 3. 中文数字 + 号，如 "三号"、"十一号链接"、"一号和二号"
  const cnGroupRe = /([一二两三四五六七八九十]{1,3}(?:\s*[,，、/和&\s]+\s*[一二两三四五六七八九十]{1,3})*)\s*号(?!码)/g;
  for (const m of raw.matchAll(cnGroupRe)) {
    const basePos = m.index ?? 0;
    let offset = 0;
    const parts = (m[1] || '').split(/([,，、/和&\s]+)/).filter(Boolean);
    for (const part of parts) {
      if (!/^[,，、/和&\s]+$/.test(part)) {
        pushHit(basePos + offset, parseChineseInt(part));
      }
      offset += part.length;
    }
  }

  hits.sort((a, b) => a.pos - b.pos);
  const result: number[] = [];
  for (const item of hits) {
    if (!result.includes(item.num)) {
      result.push(item.num);
    }
  }

  return result;
}

export function isLookOrDetailRequest(text: string, userTags?: string[]): boolean {
  if (userTags?.some((t) => t === '求讲解' || t === '求补货')) {
    return true;
  }
  return /(看下|看看|展示|近景|细节|试穿|试挂|讲解|上链接|拿近|转一圈|看颜色|看款式)/.test(
    String(text || ''),
  );
}

function normalizeLinkNoKey(linkNo?: string): string {
  const raw = String(linkNo || '').trim();
  const numMatch = raw.match(/(\d+)/);
  return numMatch ? `${Number(numMatch[1])}号` : raw.toLowerCase();
}

export function analyzeLiveProducts(
  products: CloudLiveProductRecord[],
  topics: CloudTopicRecord[],
  storeProducts: ProductItem[] = [],
  warmupCtx?: WarmupFilterContext,
): CloudLiveProductSummary {
  const dedupedTopics = dedupeTopicRecords(inferStoreAnchorRecords(topics, warmupCtx));
  const byLinkIndex = new Map<
    number,
    {
      mentionCount: number;
      questionCount: number;
      lookRequestCount: number;
      highIntentMentionCount: number;
      unmatchedQuestionCount: number;
      sampleQuestions: string[];
    }
  >();

  for (const t of dedupedTopics) {
    if (
      t.isSystem ||
      t.isAnchor ||
      t.isWarmupAccount ||
      t.messageKind === 'warmup_account' ||
      isStaffOrAutoReplyRecord(t) ||
      classifyTopicMessage(t, warmupCtx) === 'lucky_bag_spam' ||
      classifyTopicMessage(t, warmupCtx) === 'warmup_account'
    ) {
      continue;
    }
    const mentioned = extractMentionedLinkNumbers(t.text);
    if (mentioned.length === 0) continue;
    const isLook = isLookOrDetailRequest(t.text, t.userTags);
    const isHighIntent = hasHighIntentTag(t.userTags);
    const isUnmatched = Boolean(t.isQuestion && !t.matchedFaqId);
    const sampleLine = t.userTags?.length
      ? `[${formatBuyerTagsForPrompt(t.userTags).split('（')[0]}] ${t.text}`
      : t.text;

    for (const idx of mentioned) {
      const prev = byLinkIndex.get(idx) || {
        mentionCount: 0,
        questionCount: 0,
        lookRequestCount: 0,
        highIntentMentionCount: 0,
        unmatchedQuestionCount: 0,
        sampleQuestions: [],
      };
      prev.mentionCount += 1;
      if (t.isQuestion) prev.questionCount += 1;
      if (isLook) prev.lookRequestCount += 1;
      if (isHighIntent) prev.highIntentMentionCount += 1;
      if (isUnmatched) prev.unmatchedQuestionCount += 1;
      if (
        sampleLine.trim() &&
        !prev.sampleQuestions.includes(sampleLine) &&
        prev.sampleQuestions.length < 5
      ) {
        prev.sampleQuestions.push(sampleLine);
      }
      byLinkIndex.set(idx, prev);
    }
  }

  const kbByDouyinId = new Map<string, ProductItem>();
  const kbByLinkKey = new Map<string, ProductItem>();
  for (const sp of storeProducts) {
    if (sp.douyinProductId) kbByDouyinId.set(sp.douyinProductId.trim(), sp);
    const key = normalizeLinkNoKey(sp.linkNo);
    if (key) kbByLinkKey.set(key, sp);
  }

  const analyticsItems: LiveProductAnalyticsItem[] = products.map((p) => {
    const stat = byLinkIndex.get(p.linkIndex) || {
      mentionCount: 0,
      questionCount: 0,
      lookRequestCount: 0,
      highIntentMentionCount: 0,
      unmatchedQuestionCount: 0,
      sampleQuestions: [],
    };
    const gmv = Number(p.payOrderGmvYuan) || 0;
    const orders = Number(p.payOrderNum) || 0;
    const clicks = Number(p.clickUcnt) || 0;
    const exposure = Number(p.exposureUcnt) || 0;
    const createCount = Number(p.createUcnt) || 0;
    const payCount = p.payUcnt !== undefined ? Number(p.payUcnt) || 0 : orders;

    const exposeClickRatePct =
      exposure > 0 && p.clickUcnt !== undefined
        ? Number(((clicks / exposure) * 100).toFixed(2))
        : undefined;
    const clickPayRatePct =
      clicks > 0 ? Number(((orders / clicks) * 100).toFixed(2)) : undefined;
    const createToPayRatePct =
      createCount > 0 ? Number(((payCount / createCount) * 100).toFixed(2)) : undefined;

    const clickScore = Math.min(25, Math.round(clicks / 12));
    const lowOrderBonus =
      orders <= 2 && (stat.mentionCount >= 2 || stat.lookRequestCount >= 1 || clicks >= 40) ? 18 : 0;
    const potentialScore = Math.round(
      stat.mentionCount * 22 +
        stat.lookRequestCount * 26 +
        stat.highIntentMentionCount * 15 +
        stat.questionCount * 10 +
        clickScore +
        lowOrderBonus +
        (exposure > 0 && clicks / Math.max(1, exposure) >= 0.15 ? 8 : 0),
    );

    let heatLevel: LiveProductHeatLevel = 'normal';
    let heatLabel = '常规款';
    let heatReason = '当前提及与成交平稳';

    if ((gmv >= 2000 || orders >= 3) && (stat.mentionCount >= 1 || orders >= 3)) {
      heatLevel = 'hot';
      heatLabel = '爆款热门';
      heatReason = `已成交 ${orders} 单（¥${gmv.toFixed(0)}）且评论提及 ${stat.mentionCount} 次`;
    } else if (
      (stat.mentionCount >= 2 || stat.lookRequestCount >= 1 || (clicks >= 50 && orders <= 1)) &&
      gmv < 2000 &&
      orders <= 2
    ) {
      heatLevel = 'potential';
      heatLabel = '高潜待推';
      heatReason =
        stat.lookRequestCount > 0
          ? `买家主动求看/讲解 ${stat.lookRequestCount} 次，共提及 ${stat.mentionCount} 次，建议主推转化`
          : stat.mentionCount >= 2
            ? `评论高关注（提及 ${stat.mentionCount} 次），尚待放量成交`
            : `点击热度 ${clicks} 次较高，可配合话术促进成单`;
    } else if (stat.mentionCount >= 1 || orders >= 1 || gmv > 0) {
      heatLevel = 'rising';
      heatLabel = '关注上升';
      heatReason =
        orders > 0
          ? `已有 ${orders} 单成交（¥${gmv.toFixed(0)}），评论提及 ${stat.mentionCount} 次`
          : `评论开始提及（${stat.mentionCount} 次），可补充链接话术`;
    }

    let funnelDiagnosis: LiveProductFunnelDiagnosis = 'normal';
    let funnelDiagnosisLabel = '常规平稳';
    if (heatLevel === 'hot') {
      funnelDiagnosis = 'star';
      funnelDiagnosisLabel = '爆款主推';
    } else if (createCount >= 3 && createToPayRatePct !== undefined && createToPayRatePct < 55) {
      funnelDiagnosis = 'checkout_drop';
      funnelDiagnosisLabel = `下单未付流失 (${createCount}单->${payCount}付)`;
    } else if (heatLevel === 'potential') {
      funnelDiagnosis = 'potential';
      funnelDiagnosisLabel = '高潜待推';
    } else if (clicks >= 40 && orders <= 1) {
      funnelDiagnosis = 'low_cvr';
      funnelDiagnosisLabel = '高点低转 · 待补答疑';
    } else if (exposure >= 200 && exposeClickRatePct !== undefined && exposeClickRatePct < 6) {
      funnelDiagnosis = 'low_ctr';
      funnelDiagnosisLabel = '高曝低点 · 优化主图/定价';
    }

    const kbMatch =
      (p.productId ? kbByDouyinId.get(p.productId.trim()) : undefined) ||
      kbByLinkKey.get(normalizeLinkNoKey(p.linkNo || `${p.linkIndex}号链接`));

    return {
      ...p,
      mentionCount: stat.mentionCount,
      questionCount: stat.questionCount,
      lookRequestCount: stat.lookRequestCount,
      highIntentMentionCount: stat.highIntentMentionCount,
      unmatchedQuestionCount: stat.unmatchedQuestionCount,
      exposeClickRatePct,
      clickPayRatePct,
      createToPayRatePct,
      potentialScore,
      heatLevel,
      heatLabel,
      heatReason,
      funnelDiagnosis,
      funnelDiagnosisLabel,
      sampleQuestions: stat.sampleQuestions,
      inKnowledgeBase: Boolean(kbMatch),
      matchedKnowledgeProductId: kbMatch?.id,
    };
  });

  const totalGmvYuan = Number(
    analyticsItems.reduce((sum, item) => sum + (Number(item.payOrderGmvYuan) || 0), 0).toFixed(2),
  );
  const totalOrders = analyticsItems.reduce((sum, item) => sum + (Number(item.payOrderNum) || 0), 0);
  const totalMentions = analyticsItems.reduce((sum, item) => sum + item.mentionCount, 0);
  const hotCount = analyticsItems.filter((item) => item.heatLevel === 'hot').length;
  const potentialCount = analyticsItems.filter((item) => item.heatLevel === 'potential').length;
  const inLibraryCount = analyticsItems.filter((item) => item.inKnowledgeBase).length;
  const lastSyncedAt = analyticsItems.reduce(
    (max, item) => Math.max(max, Number(item.syncedAt) || 0),
    0,
  );

  return {
    date: products[0]?.date || topics[0]?.date || formatDateKey(),
    totalProducts: analyticsItems.length,
    totalGmvYuan,
    totalOrders,
    totalMentions,
    hotCount,
    potentialCount,
    inLibraryCount,
    items: analyticsItems,
    lastSyncedAt: lastSyncedAt > 0 ? lastSyncedAt : undefined,
  };
}

export function convertLiveProductToKnowledgeItem(
  item: LiveConsoleProductItem,
  existing?: ProductItem,
): ProductItem {
  const linkNo =
    (item.linkNo || '').trim() || (item.linkIndex > 0 ? `${item.linkIndex}号链接` : '1号链接');
  const priceLabel =
    item.maxPriceYuan && item.maxPriceYuan > item.minPriceYuan
      ? `直播间${item.priceText || '到手价'} ¥${item.minPriceYuan} - ¥${item.maxPriceYuan}（具体以小黄车SKU为准）`
      : item.minPriceYuan > 0
        ? `直播间${item.priceText || '到手价'} ¥${item.minPriceYuan}起（具体以小黄车为准）`
        : '';

  if (existing) {
    return {
      ...existing,
      linkNo: existing.linkNo || linkNo,
      name: existing.name.trim() ? existing.name : item.title,
      douyinProductId: item.productId || existing.douyinProductId,
      thumbnailUrl: item.thumbnailUrl || existing.thumbnailUrl,
      priceInfo: existing.priceInfo.trim() ? existing.priceInfo : priceLabel,
      sellingPoints:
        existing.sellingPoints.trim() ||
        item.sellingPointNote?.trim() ||
        existing.sellingPoints,
    };
  }

  return {
    id: generateId('prod'),
    linkNo,
    name: item.title,
    douyinProductId: item.productId || undefined,
    thumbnailUrl: item.thumbnailUrl || undefined,
    productType: '',
    material: '',
    dimensions: '',
    colors: '',
    weightCapacity: '',
    courier: '',
    shipFrom: '',
    shipTime: '',
    freeShipping: '',
    installationInfo: '',
    afterSales: '',
    specs: item.stockNum !== undefined ? `中控台当前库存 ${item.stockNum} 件` : '',
    priceInfo: priceLabel,
    shippingInfo: '',
    sellingPoints: item.sellingPointNote?.trim() || '',
    enabled: true,
  };
}
