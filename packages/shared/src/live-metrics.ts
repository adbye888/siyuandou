import { CONSOLE_BUYER_TAGS, getBuyerTagMeta, hasHighIntentTag } from './buyer-tags.js';
import {
  classifyAnchorMessageRole,
  classifyTopicMessage,
  dedupeTopicRecords,
  inferStoreAnchorRecords,
} from './insights.js';
import {
  analyzeLiveProducts,
  extractMentionedLinkNumbers,
  isLookOrDetailRequest,
} from './live-products.js';
import { formatDateKey } from './presets.js';
import type {
  CloudLiveMetricsRecord,
  CloudLiveProductRecord,
  CloudLiveTimelineAnalytics,
  CloudTopicRecord,
  LiveBuyerTagSummaryItem,
  LiveConsoleProductItem,
  LiveDiagnosticInsight,
  LiveMessageBreakdown,
  LiveOperatorCorrelation,
  LiveOrderDeltaItem,
  LiveOrderSpikeEvent,
  LiveRoomLatestSummary,
  LiveRoomOption,
  LiveTimelineBucket,
  LiveUnrepliedHighIntentAlert,
  OperatorActionEvent,
  ProductItem,
} from './types.js';
import type { WarmupFilterContext } from './warmup-filter.js';

export function parseChineseAmountYuan(raw: string): number {
  const s = String(raw || '')
    .replace(/[¥￥,\s]/g, '')
    .trim();
  if (!s) return 0;
  const match = s.match(/(-?\d+(?:\.\d+)?)\s*(万|亿)?/);
  if (!match) return 0;
  const num = Number(match[1]);
  if (!Number.isFinite(num)) return 0;
  const unit = match[2];
  if (unit === '亿') return Number((num * 100_000_000).toFixed(2));
  if (unit === '万') return Number((num * 10_000).toFixed(2));
  return Number(num.toFixed(2));
}

export function parseIntegerCount(raw: string): number {
  const s = String(raw || '')
    .replace(/[,\s人件单]/g, '')
    .trim();
  if (!s) return 0;
  const match = s.match(/(-?\d+(?:\.\d+)?)\s*(万|亿)?/);
  if (!match) return 0;
  const num = Number(match[1]);
  if (!Number.isFinite(num)) return 0;
  if (match[2] === '亿') return Math.round(num * 100_000_000);
  if (match[2] === '万') return Math.round(num * 10_000);
  return Math.round(num);
}

export function parsePercentNumber(raw: string): number {
  const s = String(raw || '')
    .replace(/[%\s]/g, '')
    .trim();
  const num = Number(s);
  return Number.isFinite(num) ? Number(num.toFixed(2)) : 0;
}

export function parseChineseDurationSec(raw: string): number {
  const s = String(raw || '').trim();
  if (!s) return 0;

  const hmsMatch = s.match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})$/);
  if (hmsMatch) {
    const h = Number(hmsMatch[1] || 0);
    const m = Number(hmsMatch[2] || 0);
    const sec = Number(hmsMatch[3] || 0);
    return h * 3600 + m * 60 + sec;
  }

  let total = 0;
  const hMatch = s.match(/(\d+(?:\.\d+)?)\s*(?:小时|时|h)/i);
  const mMatch = s.match(/(\d+(?:\.\d+)?)\s*(?:分钟|分|m(?!s))/i);
  const sMatch = s.match(/(\d+(?:\.\d+)?)\s*(?:秒钟|秒|s)/i);
  if (hMatch) total += Math.round(Number(hMatch[1]) * 3600);
  if (mMatch) total += Math.round(Number(mMatch[1]) * 60);
  if (sMatch) total += Math.round(Number(sMatch[1]));
  if (total > 0) return total;

  const plain = Number(s.replace(/[^\d.]/g, ''));
  return Number.isFinite(plain) ? Math.round(plain) : 0;
}

export function computeOrderDeltas(
  prevProducts: LiveConsoleProductItem[],
  nextProducts: LiveConsoleProductItem[],
): {
  deltaOrders: number;
  deltaGmvYuan: number;
  newOrderLinks: LiveOrderDeltaItem[];
} {
  if (prevProducts.length === 0 || nextProducts.length === 0) {
    return { deltaOrders: 0, deltaGmvYuan: 0, newOrderLinks: [] };
  }

  const prevById = new Map<string, LiveConsoleProductItem>();
  for (const item of prevProducts) {
    const key = item.productId || `idx:${item.linkIndex}`;
    prevById.set(key, item);
  }

  let deltaOrders = 0;
  let deltaGmvYuan = 0;
  const newOrderLinks: LiveOrderDeltaItem[] = [];

  for (const cur of nextProducts) {
    const key = cur.productId || `idx:${cur.linkIndex}`;
    const prev = prevById.get(key);
    if (!prev) continue;
    const dOrders = Math.max(0, (Number(cur.payOrderNum) || 0) - (Number(prev.payOrderNum) || 0));
    const dGmv = Math.max(
      0,
      Number(((Number(cur.payOrderGmvYuan) || 0) - (Number(prev.payOrderGmvYuan) || 0)).toFixed(2)),
    );
    if (dOrders > 0 || dGmv > 0.01) {
      deltaOrders += dOrders;
      deltaGmvYuan = Number((deltaGmvYuan + dGmv).toFixed(2));
      newOrderLinks.push({
        linkIndex: cur.linkIndex,
        linkNo: cur.linkNo || `${cur.linkIndex}号链接`,
        productId: cur.productId,
        title: cur.title,
        deltaOrders: dOrders,
        deltaGmvYuan: dGmv,
        totalOrders: Number(cur.payOrderNum) || 0,
        totalGmvYuan: Number(cur.payOrderGmvYuan) || 0,
      });
    }
  }

  newOrderLinks.sort((a, b) => b.deltaGmvYuan - a.deltaGmvYuan || b.deltaOrders - a.deltaOrders);
  return { deltaOrders, deltaGmvYuan, newOrderLinks };
}

function formatClockHm(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

const INTERACTION_EVENT_TYPES = new Set([
  'reply_fill',
  'script_fill',
  'warmup_fill',
  'ai_warmup',
  'ai_draft',
  'reminder_fill',
  'manual_copy',
]);

export function buildLiveTimelineAnalytics(
  snapshots: CloudLiveMetricsRecord[],
  topics: CloudTopicRecord[],
  options?: {
    date?: string;
    bucketMinutes?: number;
    events?: OperatorActionEvent[];
    products?: CloudLiveProductRecord[];
    storeProducts?: ProductItem[];
    warmupCtx?: WarmupFilterContext;
  },
): CloudLiveTimelineAnalytics {
  const bucketMinutes = Math.max(5, Math.min(120, Math.round(options?.bucketMinutes || 30)));
  const bucketMs = bucketMinutes * 60_000;
  const date =
    options?.date || snapshots[0]?.date || topics[0]?.date || formatDateKey();

  const sortedSnaps = [...snapshots].sort((a, b) => a.timestamp - b.timestamp);
  const normalizedTopics = dedupeTopicRecords(
    inferStoreAnchorRecords(topics, options?.warmupCtx),
  );
  const isWarmupRec = (t: CloudTopicRecord) =>
    Boolean(
      t.isWarmupAccount ||
        t.messageKind === 'warmup_account' ||
        classifyTopicMessage(t, options?.warmupCtx) === 'warmup_account',
    );
  const actionEvents = (options?.events || []).filter((ev) =>
    INTERACTION_EVENT_TYPES.has(ev.actionType),
  );

  const bucketMap = new Map<
    number,
    {
      snaps: CloudLiveMetricsRecord[];
      allTopics: CloudTopicRecord[];
      events: OperatorActionEvent[];
    }
  >();

  const ensureBucket = (ts: number) => {
    const start = Math.floor(ts / bucketMs) * bucketMs;
    let entry = bucketMap.get(start);
    if (!entry) {
      entry = { snaps: [], allTopics: [], events: [] };
      bucketMap.set(start, entry);
    }
    return entry;
  };

  for (const snap of sortedSnaps) {
    ensureBucket(snap.timestamp).snaps.push(snap);
  }
  for (const t of normalizedTopics) {
    if (isWarmupRec(t)) continue;
    ensureBucket(t.timestamp).allTopics.push(t);
  }
  for (const ev of actionEvents) {
    ensureBucket(ev.timestamp).events.push(ev);
  }

  const bucketStarts = [...bucketMap.keys()].sort((a, b) => a - b);
  const prevGmvByRoom = new Map<string, number>();
  const prevFansByRoom = new Map<string, number>();
  const runningCumByRoom = new Map<string, number>();

  const operatorAccum = new Map<
    string,
    {
      operatorId: string;
      operatorName: string;
      replyCount: number;
      warmupCount: number;
      aiCount: number;
      totalOps: number;
      latencySumMs: number;
      latencyCount: number;
      bucketLabels: Set<string>;
      coveredQuestions: number;
      coveredGmvDeltaYuan: number;
    }
  >();

  const buckets: LiveTimelineBucket[] = bucketStarts.map((bucketStart) => {
    const bucketEnd = bucketStart + bucketMs;
    const label = `${formatClockHm(bucketStart)}-${formatClockHm(bucketEnd)}`;
    const entry = bucketMap.get(bucketStart)!;
    const snaps = entry.snaps;
    const allTopics = entry.allTopics;
    const bucketEvents = entry.events;

    const roomSnapsInBucket = new Map<string, CloudLiveMetricsRecord[]>();
    for (const s of snaps) {
      const rKey = s.roomId || s.storeId || 'default';
      const arr = roomSnapsInBucket.get(rKey) || [];
      arr.push(s);
      roomSnapsInBucket.set(rKey, arr);
    }

    const snapDeltaOrders = snaps.reduce((sum, s) => sum + (Number(s.deltaOrders) || 0), 0);
    let deltaGmvYuan = 0;
    let newFansDelta = 0;
    let avgOnlineUsers = 0;
    let maxOnlineUsers = 0;

    for (const [rKey, rSnaps] of roomSnapsInBucket.entries()) {
      const rLast = rSnaps[rSnaps.length - 1];
      const rFirst = rSnaps[0];
      const rLastGmv =
        Number(rLast.cumulativeGmvYuan) > 0
          ? Number(rLast.cumulativeGmvYuan)
          : Number(rLast.productTotalGmvYuan) || 0;
      const rFirstGmv =
        Number(rFirst.cumulativeGmvYuan) > 0
          ? Number(rFirst.cumulativeGmvYuan)
          : Number(rFirst.productTotalGmvYuan) || 0;

      const rSnapDelta = Number(
        rSnaps.reduce((sum, x) => sum + (Number(x.deltaGmvYuan) || 0), 0).toFixed(2),
      );
      const prevRoomGmv = prevGmvByRoom.get(rKey);
      const boardDelta =
        prevRoomGmv !== undefined
          ? Math.max(0, Number((rLastGmv - prevRoomGmv).toFixed(2)))
          : rSnaps.length > 1
            ? Math.max(0, Number((rLastGmv - rFirstGmv).toFixed(2)))
            : 0;
      deltaGmvYuan = Number((deltaGmvYuan + Math.max(rSnapDelta, boardDelta)).toFixed(2));
      prevGmvByRoom.set(rKey, Math.max(prevRoomGmv || 0, rLastGmv));
      runningCumByRoom.set(rKey, rLastGmv);

      const rLastFans = Number(rLast.newFansCount) || 0;
      const prevFans = prevFansByRoom.get(rKey);
      if (prevFans !== undefined && rLastFans >= prevFans) {
        newFansDelta += rLastFans - prevFans;
      }
      prevFansByRoom.set(rKey, rLastFans);

      const roomAvgOnline = Math.round(
        rSnaps.reduce((sum, x) => sum + (Number(x.onlineUserCount) || 0), 0) / rSnaps.length,
      );
      const roomMaxOnline = Math.max(...rSnaps.map((x) => Number(x.onlineUserCount) || 0));
      avgOnlineUsers += roomAvgOnline;
      maxOnlineUsers += roomMaxOnline;
    }

    const cumulativeGmvYuan = Number(
      [...runningCumByRoom.values()].reduce((sum, v) => sum + v, 0).toFixed(2),
    );
    const avgWatchPayRatePct =
      snaps.length > 0
        ? Number(
            (
              snaps.reduce((s, x) => s + (Number(x.watchPayRatePct) || 0), 0) / snaps.length
            ).toFixed(2),
          )
        : 0;
    const avgUvValueYuan =
      snaps.length > 0
        ? Number(
            (snaps.reduce((s, x) => s + (Number(x.uvValueYuan) || 0), 0) / snaps.length).toFixed(
              2,
            ),
          )
        : 0;
    const avgWatchDurationSec =
      snaps.length > 0
        ? Math.round(
            snaps.reduce((s, x) => s + (Number(x.avgWatchDurationSec) || 0), 0) / snaps.length,
          )
        : 0;

    const linkMap = new Map<string, { linkNo: string; title: string; orders: number; gmvYuan: number }>();
    const explainingSet = new Set<string>();
    for (const snap of snaps) {
      if (snap.explainingLinkNo) {
        explainingSet.add(snap.explainingLinkNo);
      }
      for (const link of snap.newOrderLinks || []) {
        const key = link.productId || link.linkNo;
        const cur = linkMap.get(key) || {
          linkNo: link.linkNo,
          title: link.title,
          orders: 0,
          gmvYuan: 0,
        };
        cur.orders += link.deltaOrders;
        cur.gmvYuan = Number((cur.gmvYuan + link.deltaGmvYuan).toFixed(2));
        linkMap.set(key, cur);
      }
    }

    const buyerAll: CloudTopicRecord[] = [];
    const buyerNormal: CloudTopicRecord[] = [];
    let luckyBagSpamCount = 0;
    let anchorBroadcastCount = 0;
    let anchorTargetedReplyCount = 0;

    for (const t of allTopics) {
      if (t.isSystem) continue;
      if (t.isAnchor) {
        if (classifyAnchorMessageRole(t) === 'targeted_reply') {
          anchorTargetedReplyCount += 1;
        } else {
          anchorBroadcastCount += 1;
        }
        continue;
      }
      if (t.isWarmupAccount || t.messageKind === 'warmup_account') {
        continue;
      }
      const kind = classifyTopicMessage(t, options?.warmupCtx);
      if (kind === 'warmup_account') {
        continue;
      }
      buyerAll.push(t);
      if (kind === 'lucky_bag_spam') {
        luckyBagSpamCount += 1;
      } else {
        buyerNormal.push(t);
      }
    }

    const buyerCommentCount = buyerAll.length;
    const buyerNormalCommentCount = buyerNormal.length;
    const buyerQuestionCount = buyerAll.filter((c) => c.isQuestion).length;
    const repliedCount = buyerAll.filter((c) => Boolean(c.filledText)).length;
    const replyRatePct =
      buyerQuestionCount > 0
        ? Math.min(100, Math.round((repliedCount / buyerQuestionCount) * 100))
        : buyerCommentCount > 0
          ? Math.min(100, Math.round((repliedCount / buyerCommentCount) * 100))
          : 0;

    let highIntentBuyerCount = 0;
    let faqHitCount = 0;
    let unmatchedQuestionCount = 0;
    const buyerTagCounts: Record<string, number> = {};
    const mentionedMap = new Map<number, { linkNo: string; count: number; lookCount: number }>();

    for (const c of buyerAll) {
      if (hasHighIntentTag(c.userTags)) {
        highIntentBuyerCount += 1;
      }
      if (c.matchedFaqId) {
        faqHitCount += 1;
      } else if (c.isQuestion) {
        unmatchedQuestionCount += 1;
      }
      for (const rawTag of c.userTags || []) {
        buyerTagCounts[rawTag] = (buyerTagCounts[rawTag] || 0) + 1;
      }
    }

    // 仅从非福袋、非主播的正常买家弹幕中统计提及链接
    for (const c of buyerNormal) {
      const nums = extractMentionedLinkNumbers(c.text);
      if (nums.length === 0) continue;
      const isLook = isLookOrDetailRequest(c.text, c.userTags);
      for (const num of nums) {
        const cur = mentionedMap.get(num) || { linkNo: `${num}号`, count: 0, lookCount: 0 };
        cur.count += 1;
        if (isLook) cur.lookCount += 1;
        mentionedMap.set(num, cur);
      }
    }

    let adminEventReplyCount = 0;
    let adminWarmupCount = 0;
    let adminAiDraftCount = 0;
    const bucketOpMap = new Map<
      string,
      { operatorId: string; operatorName: string; replyCount: number; warmupCount: number; aiCount: number }
    >();

    for (const ev of bucketEvents) {
      const isReply = ev.actionType === 'reply_fill' || ev.actionType === 'script_fill';
      const isWarmup = ev.actionType === 'warmup_fill' || ev.actionType === 'ai_warmup';
      const isAi = ev.actionType === 'ai_draft' || ev.actionType === 'ai_warmup';
      if (isReply) adminEventReplyCount += 1;
      if (isWarmup) adminWarmupCount += 1;
      if (ev.actionType === 'ai_draft') adminAiDraftCount += 1;

      const opKey = ev.operatorId || ev.operatorName;
      const curBucketOp = bucketOpMap.get(opKey) || {
        operatorId: ev.operatorId || opKey,
        operatorName: ev.operatorName || '未命名中控',
        replyCount: 0,
        warmupCount: 0,
        aiCount: 0,
      };
      if (isReply) curBucketOp.replyCount += 1;
      if (isWarmup) curBucketOp.warmupCount += 1;
      if (isAi) curBucketOp.aiCount += 1;
      bucketOpMap.set(opKey, curBucketOp);

      const globalOp = operatorAccum.get(opKey) || {
        operatorId: ev.operatorId || opKey,
        operatorName: ev.operatorName || '未命名中控',
        replyCount: 0,
        warmupCount: 0,
        aiCount: 0,
        totalOps: 0,
        latencySumMs: 0,
        latencyCount: 0,
        bucketLabels: new Set<string>(),
        coveredQuestions: 0,
        coveredGmvDeltaYuan: 0,
      };
      if (isReply) globalOp.replyCount += 1;
      if (isWarmup) globalOp.warmupCount += 1;
      if (isAi) globalOp.aiCount += 1;
      globalOp.totalOps += 1;
      if (ev.responseLatencyMs && ev.responseLatencyMs > 0 && ev.responseLatencyMs < 600_000) {
        globalOp.latencySumMs += ev.responseLatencyMs;
        globalOp.latencyCount += 1;
      }
      if (!globalOp.bucketLabels.has(label)) {
        globalOp.bucketLabels.add(label);
        globalOp.coveredQuestions += buyerQuestionCount;
        globalOp.coveredGmvDeltaYuan = Number(
          (globalOp.coveredGmvDeltaYuan + deltaGmvYuan).toFixed(2),
        );
      }
      operatorAccum.set(opKey, globalOp);
    }

    return {
      bucketStart,
      bucketEnd,
      label,
      snapshotCount: snaps.length,
      cumulativeGmvYuan,
      deltaGmvYuan,
      deltaOrders: snapDeltaOrders,
      avgOnlineUsers,
      maxOnlineUsers,
      avgWatchPayRatePct,
      avgUvValueYuan,
      newFansDelta,
      avgWatchDurationSec,
      buyerCommentCount,
      buyerQuestionCount,
      repliedCount,
      replyRatePct,
      buyerNormalCommentCount,
      luckyBagSpamCount,
      highIntentBuyerCount,
      anchorBroadcastCount,
      anchorTargetedReplyCount,
      adminEventReplyCount,
      adminWarmupCount,
      adminAiDraftCount,
      faqHitCount,
      unmatchedQuestionCount,
      mentionedLinks: [...mentionedMap.values()]
        .sort((a, b) => b.count - a.count || b.lookCount - a.lookCount)
        .slice(0, 6),
      explainingLinks: [...explainingSet],
      activeOperators: [...bucketOpMap.values()].sort(
        (a, b) => b.replyCount + b.warmupCount - (a.replyCount + a.warmupCount),
      ),
      buyerTagCounts,
      orderedLinks: [...linkMap.values()].sort((a, b) => b.gmvYuan - a.gmvYuan),
    };
  });

  // Order spike events (exact timestamps where new orders/GMV occurred + nearby 5min buyer comments)
  const buyerTopicsAll = normalizedTopics.filter(
    (t) =>
      !t.isSystem &&
      !t.isAnchor &&
      !t.isWarmupAccount &&
      t.messageKind !== 'warmup_account',
  );
  const orderSpikes: LiveOrderSpikeEvent[] = [];
  for (const snap of sortedSnaps) {
    const dOrders = Number(snap.deltaOrders) || 0;
    const dGmv = Number(snap.deltaGmvYuan) || 0;
    if (dOrders <= 0 && dGmv <= 0) continue;

    const windowStart = snap.timestamp - 5 * 60_000;
    const nearbyComments = buyerTopicsAll.filter(
      (t) => t.timestamp >= windowStart && t.timestamp <= snap.timestamp + 60_000,
    );
    const nearbyRepliedCount = nearbyComments.filter((t) => Boolean(t.filledText)).length;
    const sampleQuestions = nearbyComments
      .filter((t) => t.isQuestion)
      .slice(-4)
      .map((t) => t.text);

    orderSpikes.push({
      timestamp: snap.timestamp,
      timeLabel: formatClockHm(snap.timestamp),
      deltaOrders: dOrders,
      deltaGmvYuan: dGmv,
      links: snap.newOrderLinks || [],
      nearbyCommentCount: nearbyComments.length,
      nearbyRepliedCount,
      nearbySampleQuestions: sampleQuestions,
    });
  }
  orderSpikes.sort((a, b) => b.timestamp - a.timestamp);

  // Build available live rooms list
  const roomMap = new Map<string, LiveRoomOption>();
  for (const snap of sortedSnaps) {
    const rid = snap.roomId || 'live-control';
    const cur = roomMap.get(rid) || {
      roomId: rid,
      roomTitle: snap.roomTitle || rid,
      storeId: snap.storeId,
      storeName: snap.storeName,
      snapshotCount: 0,
      latestGmvYuan: 0,
      latestOnlineUsers: 0,
    };
    cur.snapshotCount += 1;
    cur.latestGmvYuan = Number(snap.cumulativeGmvYuan) || cur.latestGmvYuan;
    cur.latestOnlineUsers = Number(snap.onlineUserCount) || cur.latestOnlineUsers;
    if (snap.roomTitle && snap.roomTitle !== rid) cur.roomTitle = snap.roomTitle;
    if (snap.storeName && snap.storeName !== '未绑定店铺') cur.storeName = snap.storeName;
    if (snap.storeId) cur.storeId = snap.storeId;
    roomMap.set(rid, cur);
  }
  for (const t of normalizedTopics) {
    if (isWarmupRec(t)) continue;
    const rid = t.roomId || 'default';
    if (!roomMap.has(rid)) {
      roomMap.set(rid, {
        roomId: rid,
        roomTitle: t.roomTitle || rid,
        storeId: t.storeId,
        storeName: t.storeName,
        snapshotCount: 0,
        latestGmvYuan: 0,
        latestOnlineUsers: 0,
      });
    }
  }
  const rooms = [...roomMap.values()].sort(
    (a, b) => b.snapshotCount - a.snapshotCount || b.latestGmvYuan - a.latestGmvYuan,
  );

  // Message breakdown
  let buyerNormalCount = 0;
  let buyerQuestionCount = 0;
  let luckyBagSpamCount = 0;
  let anchorBroadcastCount = 0;
  let anchorTargetedReplyCount = 0;
  let systemCount = 0;
  let warmupAccountCount = 0;
  let adminFilledCount = 0;
  let faqHitCount = 0;
  let unmatchedQuestionCount = 0;
  let highIntentBuyerCount = 0;

  for (const t of normalizedTopics) {
    if (t.isSystem) {
      systemCount += 1;
      continue;
    }
    if (t.isAnchor) {
      if (classifyAnchorMessageRole(t) === 'targeted_reply') anchorTargetedReplyCount += 1;
      else anchorBroadcastCount += 1;
      continue;
    }
    if (isWarmupRec(t)) {
      warmupAccountCount += 1;
      continue;
    }
    if (classifyTopicMessage(t, options?.warmupCtx) === 'lucky_bag_spam') {
      luckyBagSpamCount += 1;
    } else {
      buyerNormalCount += 1;
    }
    if (t.isQuestion) buyerQuestionCount += 1;
    if (t.filledText) adminFilledCount += 1;
    if (t.matchedFaqId) faqHitCount += 1;
    else if (t.isQuestion) unmatchedQuestionCount += 1;
    if (hasHighIntentTag(t.userTags)) highIntentBuyerCount += 1;
  }

  const messageBreakdown: LiveMessageBreakdown = {
    totalRaw: topics.length,
    dedupedTotal: Math.max(0, normalizedTopics.length - warmupAccountCount),
    buyerNormalCount,
    buyerQuestionCount,
    luckyBagSpamCount,
    anchorBroadcastCount,
    anchorTargetedReplyCount,
    systemCount,
    warmupAccountCount,
    adminFilledCount,
    adminEventReplyCount: actionEvents.filter(
      (ev) => ev.actionType === 'reply_fill' || ev.actionType === 'script_fill',
    ).length,
    faqHitCount,
    unmatchedQuestionCount,
    highIntentBuyerCount,
  };

  // Buyer 10-tag summary
  const tagMap = new Map<string, LiveBuyerTagSummaryItem>();
  for (const meta of CONSOLE_BUYER_TAGS) {
    tagMap.set(meta.label, {
      tag: meta.label,
      category: meta.category,
      totalCount: 0,
      questionCount: 0,
      repliedCount: 0,
      unmatchedCount: 0,
      sampleQuestions: [],
    });
  }

  const buyerTopicsDesc = [...buyerTopicsAll].sort((a, b) => b.timestamp - a.timestamp);
  for (const t of buyerTopicsDesc) {
    if (!t.userTags?.length) continue;
    const linkNos = extractMentionedLinkNumbers(t.text).map((n) => `${n}号`);
    for (const rawTag of t.userTags) {
      const meta = getBuyerTagMeta(rawTag);
      const entry = tagMap.get(meta.label) || {
        tag: meta.label,
        category: meta.category,
        totalCount: 0,
        questionCount: 0,
        repliedCount: 0,
        unmatchedCount: 0,
        sampleQuestions: [],
      };
      entry.totalCount += 1;
      if (t.isQuestion) entry.questionCount += 1;
      if (t.filledText) entry.repliedCount += 1;
      if (t.isQuestion && !t.matchedFaqId) entry.unmatchedCount += 1;
      if (entry.sampleQuestions.length < 5) {
        entry.sampleQuestions.push({
          id: t.id,
          timestamp: t.timestamp,
          timeLabel: formatClockHm(t.timestamp),
          author: t.author,
          text: t.text,
          linkNos,
          replied: Boolean(t.filledText),
          matchedFaqQuestion: t.matchedFaqQuestion,
          storeName: t.storeName,
        });
      }
      tagMap.set(meta.label, entry);
    }
  }

  const buyerTagSummary = [...tagMap.values()].sort((a, b) => {
    const hasA = a.totalCount > 0 ? 1 : 0;
    const hasB = b.totalCount > 0 ? 1 : 0;
    if (hasA !== hasB) return hasB - hasA;
    if (b.totalCount !== a.totalCount) return b.totalCount - a.totalCount;
    return getBuyerTagMeta(b.tag).priority - getBuyerTagMeta(a.tag).priority;
  });

  // High-intent unreplied recovery queue
  const unrepliedHighIntentAlerts: LiveUnrepliedHighIntentAlert[] = buyerTopicsDesc
    .filter((t) => !t.filledText && hasHighIntentTag(t.userTags))
    .sort((a, b) => {
      const maxPrio = (tags?: string[]) =>
        Math.max(0, ...(tags || []).map((tag) => getBuyerTagMeta(tag).priority));
      const diff = maxPrio(b.userTags) - maxPrio(a.userTags);
      return diff !== 0 ? diff : b.timestamp - a.timestamp;
    })
    .slice(0, 25)
    .map((t) => ({
      id: t.id,
      timestamp: t.timestamp,
      timeLabel: formatClockHm(t.timestamp),
      author: t.author,
      text: t.text,
      userTags: t.userTags || [],
      linkNos: extractMentionedLinkNumbers(t.text).map((n) => `${n}号`),
      matchedFaqQuestion: t.matchedFaqQuestion,
      storeName: t.storeName,
      roomId: t.roomId,
    }));

  // Operator correlations
  const operatorCorrelations: LiveOperatorCorrelation[] = [...operatorAccum.values()]
    .map((op) => ({
      operatorId: op.operatorId,
      operatorName: op.operatorName,
      replyCount: op.replyCount,
      warmupCount: op.warmupCount,
      aiCount: op.aiCount,
      totalOps: op.totalOps,
      avgResponseSec:
        op.latencyCount > 0 ? Number((op.latencySumMs / op.latencyCount / 1000).toFixed(1)) : 0,
      activeBucketLabels: [...op.bucketLabels],
      coveredBuyerQuestions: op.coveredQuestions,
      coveredGmvDeltaYuan: op.coveredGmvDeltaYuan,
    }))
    .sort((a, b) => b.totalOps - a.totalOps || b.replyCount - a.replyCount);

  const gmvCandidates = buckets.filter((b) => b.deltaGmvYuan > 0 || b.deltaOrders > 0);
  const peakGmvBucketRaw = [...gmvCandidates].sort(
    (a, b) => b.deltaGmvYuan - a.deltaGmvYuan || b.deltaOrders - a.deltaOrders,
  )[0];

  const commentCandidates = buckets.filter((b) => b.buyerCommentCount > 0);
  const peakCommentBucketRaw = [...commentCandidates].sort(
    (a, b) => b.buyerCommentCount - a.buyerCommentCount || b.buyerQuestionCount - a.buyerQuestionCount,
  )[0];

  const convCandidates = buckets.filter(
    (b) => b.snapshotCount > 0 && (b.avgWatchPayRatePct > 0 || b.avgUvValueYuan > 0),
  );
  const peakConvBucketRaw = [...convCandidates].sort(
    (a, b) => b.avgWatchPayRatePct - a.avgWatchPayRatePct || b.avgUvValueYuan - a.avgUvValueYuan,
  )[0];

  const onlineCandidates = buckets.filter(
    (b) => b.snapshotCount > 0 && (b.maxOnlineUsers > 0 || b.avgOnlineUsers > 0),
  );
  const peakOnlineBucketRaw = [...onlineCandidates].sort(
    (a, b) =>
      b.maxOnlineUsers - a.maxOnlineUsers ||
      b.avgOnlineUsers - a.avgOnlineUsers ||
      b.buyerCommentCount - a.buyerCommentCount,
  )[0];

  const latestByRoomMap = new Map<string, CloudLiveMetricsRecord>();
  for (const snap of sortedSnaps) {
    const rKey = snap.roomId || snap.storeId || 'default';
    latestByRoomMap.set(rKey, snap);
  }
  const newestSnap = sortedSnaps[sortedSnaps.length - 1];
  const newestTs = newestSnap?.timestamp || 0;
  const roomSnapshots: LiveRoomLatestSummary[] = [...latestByRoomMap.entries()]
    .map(([roomKey, snap]) => ({
      roomKey,
      roomId: snap.roomId,
      roomTitle: snap.roomTitle,
      storeId: snap.storeId,
      storeName: snap.storeName || '未绑定店铺',
      timestamp: snap.timestamp,
      sourceUpdateTime: snap.sourceUpdateTime,
      liveStatus: snap.liveStatus,
      cumulativeGmvYuan: Number(snap.cumulativeGmvYuan) || 0,
      productTotalGmvYuan: Number(snap.productTotalGmvYuan) || 0,
      productTotalOrders: Number(snap.productTotalOrders) || 0,
      onlineUserCount: Number(snap.onlineUserCount) || 0,
      watchPayRatePct: Number(snap.watchPayRatePct) || 0,
      uvValueYuan: Number(snap.uvValueYuan) || 0,
      newFansCount: Number(snap.newFansCount) || 0,
      isRecentLive: newestTs - snap.timestamp <= 20 * 60_000,
    }))
    .sort((a, b) => b.cumulativeGmvYuan - a.cumulativeGmvYuan || b.timestamp - a.timestamp);

  let latestSnapshotAggregated: CloudLiveMetricsRecord | undefined = newestSnap;
  if (roomSnapshots.length > 1 && newestSnap) {
    const recentRooms = roomSnapshots.filter((r) => r.isRecentLive);
    const activeRoomsForLive = recentRooms.length > 0 ? recentRooms : roomSnapshots;
    const avgOf = (vals: number[]) =>
      vals.length > 0 ? vals.reduce((s, v) => s + v, 0) / vals.length : 0;
    const totalGmv = Number(
      roomSnapshots.reduce((s, r) => s + r.cumulativeGmvYuan, 0).toFixed(2),
    );
    const totalProdGmv = Number(
      roomSnapshots.reduce((s, r) => s + r.productTotalGmvYuan, 0).toFixed(2),
    );
    const totalProdOrders = roomSnapshots.reduce((s, r) => s + r.productTotalOrders, 0);
    const totalOnline = activeRoomsForLive.reduce((s, r) => s + r.onlineUserCount, 0);
    const totalFans = roomSnapshots.reduce((s, r) => s + r.newFansCount, 0);
    const payRates = activeRoomsForLive.map((r) => r.watchPayRatePct).filter((v) => v > 0);
    const uvVals = activeRoomsForLive.map((r) => r.uvValueYuan).filter((v) => v > 0);
    const durVals = [...latestByRoomMap.values()]
      .filter((s) => activeRoomsForLive.some((r) => (s.roomId || s.storeId || 'default') === r.roomKey))
      .map((s) => Number(s.avgWatchDurationSec) || 0)
      .filter((v) => v > 0);
    const totalDeltaOrdersVal = buckets.reduce((sum, b) => sum + b.deltaOrders, 0);
    const totalDeltaGmvVal = Number(
      buckets.reduce((sum, b) => sum + b.deltaGmvYuan, 0).toFixed(2),
    );
    latestSnapshotAggregated = {
      ...newestSnap,
      roomTitle: `${roomSnapshots.length} 个直播间汇总`,
      storeName: '全部店铺',
      cumulativeGmvYuan: totalGmv,
      productTotalGmvYuan: totalProdGmv,
      productTotalOrders: totalProdOrders,
      onlineUserCount: totalOnline,
      newFansCount: totalFans,
      watchPayRatePct: Number(avgOf(payRates).toFixed(2)),
      uvValueYuan: Number(avgOf(uvVals).toFixed(2)),
      avgWatchDurationSec: Math.round(avgOf(durVals)),
      deltaOrders: totalDeltaOrdersVal,
      deltaGmvYuan: totalDeltaGmvVal,
    };
  }

  // Actionable full-chain diagnostics
  const diagnostics: LiveDiagnosticInsight[] = [];

  if (unrepliedHighIntentAlerts.length > 0) {
    const urgent = unrepliedHighIntentAlerts[0];
    const bucketStart = Math.floor(urgent.timestamp / bucketMs) * bucketMs;
    diagnostics.push({
      id: 'diag_high_intent',
      level: 'warning',
      title: `待挽单高意向买家 ${unrepliedHighIntentAlerts.length} 条`,
      detail: `包含「${urgent.userTags.join(' / ')}」等高意向买家未填回（最新：${urgent.author}「${urgent.text.slice(0, 28)}」），建议优先点选 @ 回复或转 FAQ`,
      metric: `${unrepliedHighIntentAlerts.length} 条待回复`,
      targetBucketStart: bucketStart,
      targetLinkNo: urgent.linkNos[0],
    });
  }

  if (
    peakCommentBucketRaw &&
    peakCommentBucketRaw.buyerQuestionCount >= 5 &&
    peakCommentBucketRaw.replyRatePct < 35
  ) {
    diagnostics.push({
      id: 'diag_hot_low_reply',
      level: 'warning',
      title: `高峰互动时段 ${peakCommentBucketRaw.label} 答疑承接偏低`,
      detail: `该时段买家提问 ${peakCommentBucketRaw.buyerQuestionCount} 条，中控填回率仅 ${peakCommentBucketRaw.replyRatePct}%，点击可下钻排查未回复问题`,
      metric: `回复率 ${peakCommentBucketRaw.replyRatePct}%`,
      targetBucketStart: peakCommentBucketRaw.bucketStart,
    });
  }

  if (options?.products?.length) {
    const prodSummary = analyzeLiveProducts(
      options.products,
      normalizedTopics,
      options.storeProducts || [],
      options.warmupCtx,
    );
    const checkoutDrop = prodSummary.items.find((i) => i.funnelDiagnosis === 'checkout_drop');
    const topPotential = [...prodSummary.items]
      .filter((i) => i.heatLevel === 'potential')
      .sort((a, b) => b.potentialScore - a.potentialScore)[0];
    const candidate = checkoutDrop || topPotential;
    if (candidate) {
      diagnostics.push({
        id: 'diag_product_opp',
        level: 'opportunity',
        title: `${candidate.linkNo} ${candidate.funnelDiagnosisLabel}`,
        detail: `${candidate.title.slice(0, 26)}：评论提及 ${candidate.mentionCount} 次（求看 ${candidate.lookRequestCount} 次），${candidate.inKnowledgeBase ? '建议主播安排重点过款促成交' : '尚未导入店铺商品库，建议立即导入补齐话术'}`,
        metric: `潜力分 ${candidate.potentialScore}`,
        targetLinkNo: candidate.linkNo,
      });
    }
  }

  if (peakGmvBucketRaw) {
    diagnostics.push({
      id: 'diag_peak_gmv',
      level: 'good',
      title: `出单波峰 ${peakGmvBucketRaw.label}（+¥${peakGmvBucketRaw.deltaGmvYuan.toFixed(0)}）`,
      detail: `共出单 ${peakGmvBucketRaw.deltaOrders} 单，均值在线 ${peakGmvBucketRaw.avgOnlineUsers} 人，观看成交率 ${peakGmvBucketRaw.avgWatchPayRatePct}%，主出单：${peakGmvBucketRaw.orderedLinks.slice(0, 2).map((l) => l.linkNo).join('、') || '多款混合'}`,
      metric: `+${peakGmvBucketRaw.deltaOrders} 单`,
      targetBucketStart: peakGmvBucketRaw.bucketStart,
    });
  } else if (peakConvBucketRaw) {
    diagnostics.push({
      id: 'diag_peak_conv',
      level: 'good',
      title: `最佳转化时段 ${peakConvBucketRaw.label}`,
      detail: `观看成交率达 ${peakConvBucketRaw.avgWatchPayRatePct}%，UV 价值 ¥${peakConvBucketRaw.avgUvValueYuan}，平均在线 ${peakConvBucketRaw.avgOnlineUsers} 人`,
      metric: `UV ¥${peakConvBucketRaw.avgUvValueYuan}`,
      targetBucketStart: peakConvBucketRaw.bucketStart,
    });
  }

  if (anchorBroadcastCount > 0 && buyerNormalCount > 0 && anchorBroadcastCount > buyerNormalCount) {
    diagnostics.push({
      id: 'diag_broadcast_ratio',
      level: 'opportunity',
      title: `主播自动/循环刷屏共 ${anchorBroadcastCount} 条`,
      detail: `公屏刷屏占比高于正常买家互动（${buyerNormalCount} 条），已在图表与商品提及中自动剥离，避免稀释真实回复率与商品热度`,
      metric: `已隔离 ${anchorBroadcastCount} 条`,
    });
  }

  return {
    date,
    bucketMinutes,
    snapshotCount: sortedSnaps.length,
    aggregatedRoomCount: roomSnapshots.length,
    latestSnapshot: latestSnapshotAggregated,
    roomSnapshots,
    totalDeltaOrders: buckets.reduce((sum, b) => sum + b.deltaOrders, 0),
    totalDeltaGmvYuan: Number(buckets.reduce((sum, b) => sum + b.deltaGmvYuan, 0).toFixed(2)),
    peakGmvBucket: peakGmvBucketRaw
      ? {
          label: peakGmvBucketRaw.label,
          bucketStart: peakGmvBucketRaw.bucketStart,
          deltaGmvYuan: peakGmvBucketRaw.deltaGmvYuan,
          deltaOrders: peakGmvBucketRaw.deltaOrders,
        }
      : undefined,
    peakOnlineBucket: peakOnlineBucketRaw
      ? {
          label: peakOnlineBucketRaw.label,
          bucketStart: peakOnlineBucketRaw.bucketStart,
          avgOnlineUsers: peakOnlineBucketRaw.avgOnlineUsers,
          maxOnlineUsers: peakOnlineBucketRaw.maxOnlineUsers,
          deltaGmvYuan: peakOnlineBucketRaw.deltaGmvYuan,
          buyerCommentCount: peakOnlineBucketRaw.buyerCommentCount,
        }
      : undefined,
    peakCommentBucket: peakCommentBucketRaw
      ? {
          label: peakCommentBucketRaw.label,
          bucketStart: peakCommentBucketRaw.bucketStart,
          buyerCommentCount: peakCommentBucketRaw.buyerCommentCount,
          buyerQuestionCount: peakCommentBucketRaw.buyerQuestionCount,
          replyRatePct: peakCommentBucketRaw.replyRatePct,
        }
      : undefined,
    peakConversionBucket: peakConvBucketRaw
      ? {
          label: peakConvBucketRaw.label,
          bucketStart: peakConvBucketRaw.bucketStart,
          avgWatchPayRatePct: peakConvBucketRaw.avgWatchPayRatePct,
          avgUvValueYuan: peakConvBucketRaw.avgUvValueYuan,
          avgOnlineUsers: peakConvBucketRaw.avgOnlineUsers,
        }
      : undefined,
    rooms,
    messageBreakdown,
    buyerTagSummary,
    unrepliedHighIntentAlerts,
    operatorCorrelations,
    diagnostics: diagnostics.slice(0, 5),
    buckets,
    orderSpikes,
  };
}
