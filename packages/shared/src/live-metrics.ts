import { formatDateKey } from './presets.js';
import type {
  CloudLiveMetricsRecord,
  CloudLiveTimelineAnalytics,
  CloudTopicRecord,
  LiveConsoleProductItem,
  LiveOrderDeltaItem,
  LiveOrderSpikeEvent,
  LiveTimelineBucket,
} from './types.js';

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

export function buildLiveTimelineAnalytics(
  snapshots: CloudLiveMetricsRecord[],
  topics: CloudTopicRecord[],
  options?: { date?: string; bucketMinutes?: number },
): CloudLiveTimelineAnalytics {
  const bucketMinutes = Math.max(5, Math.min(120, Math.round(options?.bucketMinutes || 30)));
  const bucketMs = bucketMinutes * 60_000;
  const date =
    options?.date || snapshots[0]?.date || topics[0]?.date || formatDateKey();

  const sortedSnaps = [...snapshots].sort((a, b) => a.timestamp - b.timestamp);
  const buyerTopics = topics.filter((t) => !t.isSystem && !t.isAnchor);

  const bucketMap = new Map<
    number,
    {
      snaps: CloudLiveMetricsRecord[];
      comments: CloudTopicRecord[];
    }
  >();

  const ensureBucket = (ts: number) => {
    const start = Math.floor(ts / bucketMs) * bucketMs;
    let entry = bucketMap.get(start);
    if (!entry) {
      entry = { snaps: [], comments: [] };
      bucketMap.set(start, entry);
    }
    return entry;
  };

  for (const snap of sortedSnaps) {
    ensureBucket(snap.timestamp).snaps.push(snap);
  }
  for (const t of buyerTopics) {
    ensureBucket(t.timestamp).comments.push(t);
  }

  const bucketStarts = [...bucketMap.keys()].sort((a, b) => a - b);
  let prevCumulativeGmv: number | null = null;
  let prevFans: number | null = null;

  const buckets: LiveTimelineBucket[] = bucketStarts.map((bucketStart) => {
    const bucketEnd = bucketStart + bucketMs;
    const entry = bucketMap.get(bucketStart)!;
    const snaps = entry.snaps;
    const comments = entry.comments;

    const lastSnap = snaps[snaps.length - 1];
    const latestCumGmv = lastSnap ? Number(lastSnap.cumulativeGmvYuan) || 0 : prevCumulativeGmv || 0;
    const snapDeltaOrders = snaps.reduce((sum, s) => sum + (Number(s.deltaOrders) || 0), 0);
    const snapDeltaGmv = Number(
      snaps.reduce((sum, s) => sum + (Number(s.deltaGmvYuan) || 0), 0).toFixed(2),
    );
    const boardDeltaGmv =
      lastSnap && prevCumulativeGmv !== null && latestCumGmv > prevCumulativeGmv
        ? Number((latestCumGmv - prevCumulativeGmv).toFixed(2))
        : 0;
    const deltaGmvYuan = snapDeltaGmv > 0 ? snapDeltaGmv : boardDeltaGmv;

    if (lastSnap) {
      prevCumulativeGmv = latestCumGmv;
    }

    const latestFans = lastSnap ? Number(lastSnap.newFansCount) || 0 : prevFans || 0;
    const newFansDelta =
      lastSnap && prevFans !== null && latestFans >= prevFans ? latestFans - prevFans : 0;
    if (lastSnap) {
      prevFans = latestFans;
    }

    const avgOnlineUsers =
      snaps.length > 0
        ? Math.round(snaps.reduce((s, x) => s + (Number(x.onlineUserCount) || 0), 0) / snaps.length)
        : 0;
    const maxOnlineUsers =
      snaps.length > 0
        ? Math.max(...snaps.map((x) => Number(x.onlineUserCount) || 0))
        : 0;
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
    for (const snap of snaps) {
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

    const buyerCommentCount = comments.length;
    const buyerQuestionCount = comments.filter((c) => c.isQuestion).length;
    const repliedCount = comments.filter((c) => Boolean(c.filledText)).length;
    const replyRatePct =
      buyerQuestionCount > 0
        ? Math.min(100, Math.round((repliedCount / buyerQuestionCount) * 100))
        : buyerCommentCount > 0
          ? Math.min(100, Math.round((repliedCount / buyerCommentCount) * 100))
          : 0;

    return {
      bucketStart,
      bucketEnd,
      label: `${formatClockHm(bucketStart)}-${formatClockHm(bucketEnd)}`,
      snapshotCount: snaps.length,
      cumulativeGmvYuan: latestCumGmv,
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
      orderedLinks: [...linkMap.values()].sort((a, b) => b.gmvYuan - a.gmvYuan),
    };
  });

  // Order spike events (exact timestamps where new orders/GMV occurred + nearby 5min comments)
  const orderSpikes: LiveOrderSpikeEvent[] = [];
  for (const snap of sortedSnaps) {
    const dOrders = Number(snap.deltaOrders) || 0;
    const dGmv = Number(snap.deltaGmvYuan) || 0;
    if (dOrders <= 0 && dGmv <= 0) continue;

    const windowStart = snap.timestamp - 5 * 60_000;
    const nearbyComments = buyerTopics.filter(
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

  return {
    date,
    bucketMinutes,
    snapshotCount: sortedSnaps.length,
    latestSnapshot: sortedSnaps[sortedSnaps.length - 1],
    totalDeltaOrders: buckets.reduce((sum, b) => sum + b.deltaOrders, 0),
    totalDeltaGmvYuan: Number(buckets.reduce((sum, b) => sum + b.deltaGmvYuan, 0).toFixed(2)),
    peakGmvBucket: peakGmvBucketRaw
      ? {
          label: peakGmvBucketRaw.label,
          deltaGmvYuan: peakGmvBucketRaw.deltaGmvYuan,
          deltaOrders: peakGmvBucketRaw.deltaOrders,
        }
      : undefined,
    peakCommentBucket: peakCommentBucketRaw
      ? {
          label: peakCommentBucketRaw.label,
          buyerCommentCount: peakCommentBucketRaw.buyerCommentCount,
          buyerQuestionCount: peakCommentBucketRaw.buyerQuestionCount,
          replyRatePct: peakCommentBucketRaw.replyRatePct,
        }
      : undefined,
    peakConversionBucket: peakConvBucketRaw
      ? {
          label: peakConvBucketRaw.label,
          avgWatchPayRatePct: peakConvBucketRaw.avgWatchPayRatePct,
          avgUvValueYuan: peakConvBucketRaw.avgUvValueYuan,
          avgOnlineUsers: peakConvBucketRaw.avgOnlineUsers,
        }
      : undefined,
    buckets,
    orderSpikes,
  };
}
