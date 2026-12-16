import { normalizeText } from './matcher.js';
import type {
  CloudQuestionInsight,
  CloudTopicInsights,
  CloudTopicRecord,
  TopicMessageKind,
} from './types.js';

interface QuestionBucket {
  text: string;
  normalizedText: string;
  count: number;
  latestTimestamp: number;
  topics: Set<string>;
  matchedFaqId?: string;
  matchedFaqQuestion?: string;
  filledCount: number;
  unmatchedCount: number;
  operatorNames: Set<string>;
  storeNames: Set<string>;
}

function toInsight(bucket: QuestionBucket): CloudQuestionInsight {
  return {
    text: bucket.text,
    normalizedText: bucket.normalizedText,
    count: bucket.count,
    latestTimestamp: bucket.latestTimestamp,
    topics: [...bucket.topics],
    matchedFaqId: bucket.matchedFaqId,
    matchedFaqQuestion: bucket.matchedFaqQuestion,
    filledCount: bucket.filledCount,
    unmatchedCount: bucket.unmatchedCount,
    operatorNames: [...bucket.operatorNames],
    storeNames: [...bucket.storeNames],
  };
}

export function classifyTopicMessage(
  record: Pick<CloudTopicRecord, 'text' | 'isQuestion' | 'isAnchor' | 'isSystem'>,
): TopicMessageKind {
  if (record.isSystem) return 'system';
  if (record.isAnchor) return 'anchor';
  const compact = (record.text || '').toLowerCase().replace(/\s+/g, '');
  if (!compact) return 'chat';
  const pureSpam = /^(扣[0-9一二三四五六七八九十]+|666+|打卡|来了|来啦|支持|想要|已拍|已下单|拍了|冲|冲冲冲|福袋|抽奖|中奖|求中|参与|抢|111+)$/.test(
    compact,
  );
  const luckyBagPhrase =
    /(福袋|抽奖|中奖|必中|来福袋|抢福袋|抽我|扣1|扣2|扣3|已拍|已下单|666|主播大气|冲冲冲)/.test(
      compact,
    );
  if (pureSpam || (luckyBagPhrase && !record.isQuestion)) return 'lucky_bag_spam';
  return record.isQuestion ? 'question' : 'chat';
}

export function filterTopicRecordsBySender(
  records: CloudTopicRecord[],
  senderType?: string,
): CloudTopicRecord[] {
  if (!senderType || senderType === 'all') return records;
  return records.filter((record) => {
    if (senderType === 'buyer') return !record.isAnchor && !record.isSystem;
    if (senderType === 'staff') return Boolean(record.isAnchor);
    if (senderType === 'system') return Boolean(record.isSystem);
    return true;
  });
}

function authorMatchesStorePrefix(
  author?: string,
  storeName?: string,
  roomTitle?: string,
): boolean {
  const trimmed = String(author || '').trim();
  const maskedMatch = trimmed.match(/^([\u4e00-\u9fa5A-Za-z0-9])\*{2,}$/);
  if (!maskedMatch) return false;
  const prefix = maskedMatch[1].toLowerCase();
  const candidates = [storeName, roomTitle]
    .map((v) => String(v || '').trim())
    .filter((v) => v && v !== '未绑定店铺' && v !== '默认店铺');
  return candidates.some((candidate) => candidate.charAt(0).toLowerCase() === prefix);
}

const STORE_ANCHOR_BROADCAST_RE =
  /(不要拍\d*号?原价|免费升级|点关注有福利|店铺大额补贴|爆款榜第|我们不是市面上|我们直播\d+年|个人店铺.{0,12}关店|黑标保障|黑标旗舰|直播间这款|升级名额有限|价值\d+.*赠品|错过等一年|卖了[\d.一二三四五六七八九十万]+套)/;
const STORE_ANCHOR_MENTION_RE =
  /(免费升级|店铺.*补贴|直播间这款|拍下|黑金岩板|滑轨|官方|旗舰)/;

export function inferStoreAnchorRecords(records: CloudTopicRecord[]): CloudTopicRecord[] {
  const anchorKeys = new Map<string, number[]>();
  const prefixRepeatCounts = new Map<string, number>();

  for (const rec of records) {
    const norm = normalizeText(rec.text) || String(rec.text || '').trim();
    if (!norm) continue;
    const key = `${rec.roomId || ''}::${(rec.author || '').trim()}::${norm}`;
    if (rec.isAnchor) {
      const list = anchorKeys.get(key) || [];
      list.push(rec.timestamp || 0);
      anchorKeys.set(key, list);
    }
    if (
      !rec.isSystem &&
      !rec.isQuestion &&
      norm.length >= 14 &&
      !/[?？]/.test(rec.text || '') &&
      authorMatchesStorePrefix(rec.author, rec.storeName, rec.roomTitle)
    ) {
      prefixRepeatCounts.set(key, (prefixRepeatCounts.get(key) || 0) + 1);
    }
  }

  return records.map((rec) => {
    if (rec.isSystem) {
      return {
        ...rec,
        messageKind: classifyTopicMessage(rec),
      };
    }
    if (rec.isAnchor) {
      const next: CloudTopicRecord = {
        ...rec,
        isAnchor: true,
        isQuestion: false,
      };
      next.messageKind = classifyTopicMessage(next);
      return next;
    }

    const text = String(rec.text || '').trim();
    const norm = normalizeText(text) || text;
    const key = `${rec.roomId || ''}::${(rec.author || '').trim()}::${norm}`;
    const anchorTimes = anchorKeys.get(key);
    const matchesCrossOperatorAnchor = Boolean(
      anchorTimes?.some((ts) => Math.abs((rec.timestamp || 0) - ts) <= 120_000),
    );

    const matchesPrefixHeuristic =
      !rec.isQuestion &&
      authorMatchesStorePrefix(rec.author, rec.storeName, rec.roomTitle) &&
      (STORE_ANCHOR_BROADCAST_RE.test(text) ||
        (/^@\S+\s+/.test(text) && STORE_ANCHOR_MENTION_RE.test(text)) ||
        ((prefixRepeatCounts.get(key) || 0) >= 2 &&
          norm.length >= 14 &&
          !/[?？]/.test(text)));

    if (matchesCrossOperatorAnchor || matchesPrefixHeuristic) {
      const next: CloudTopicRecord = {
        ...rec,
        isAnchor: true,
        isQuestion: false,
      };
      next.messageKind = classifyTopicMessage(next);
      return next;
    }

    return {
      ...rec,
      messageKind: classifyTopicMessage(rec),
    };
  });
}

export function aggregateTopicInsights(rawRecords: CloudTopicRecord[]): CloudTopicInsights {
  const records = inferStoreAnchorRecords(rawRecords);
  let totalQuestions = 0;
  let normalBuyerMessageCount = 0;
  let luckyBagSpamCount = 0;
  let normalChatCount = 0;
  let anchorMessageCount = 0;
  let systemMessageCount = 0;
  let answeredQuestions = 0;
  let faqHitCount = 0;
  let unmatchedQuestionCount = 0;
  let aiAssistedCount = 0;

  const topicMap = new Map<string, number>();
  const questionMap = new Map<string, QuestionBucket>();
  const dateMap = new Map<
    string,
    { totalMessages: number; questionCount: number; unmatchedCount: number }
  >();
  const storeMap = new Map<
    string,
    { totalMessages: number; questionCount: number; unmatchedCount: number }
  >();

  for (const rec of records) {
    const date = rec.date || '';
    const storeName = rec.storeName || '未绑定店铺';
    const dateStat = dateMap.get(date) || {
      totalMessages: 0,
      questionCount: 0,
      unmatchedCount: 0,
    };
    dateStat.totalMessages += 1;

    const storeStat = storeMap.get(storeName) || {
      totalMessages: 0,
      questionCount: 0,
      unmatchedCount: 0,
    };
    storeStat.totalMessages += 1;

    const kind = classifyTopicMessage(rec);
    if (kind === 'system') systemMessageCount += 1;
    else if (kind === 'anchor') anchorMessageCount += 1;
    else {
      normalBuyerMessageCount += 1;
      if (kind === 'lucky_bag_spam') luckyBagSpamCount += 1;
      else if (kind === 'chat') normalChatCount += 1;
    }

    if (rec.aiDrafts?.length) aiAssistedCount += 1;
    if (rec.filledAt) answeredQuestions += 1;

    for (const topic of rec.topics || []) {
      if (!topic.trim()) continue;
      topicMap.set(topic, (topicMap.get(topic) || 0) + 1);
    }

    if (kind === 'question') {
      const isQuestion = true;
      if (isQuestion) {
        totalQuestions += 1;
        dateStat.questionCount += 1;
        storeStat.questionCount += 1;
      }

      if (rec.matchedFaqId) {
        faqHitCount += 1;
      } else if (isQuestion) {
        unmatchedQuestionCount += 1;
        dateStat.unmatchedCount += 1;
        storeStat.unmatchedCount += 1;
      }

      const norm = normalizeText(rec.text) || rec.text.trim();
      if (!norm) continue;
      let bucket = questionMap.get(norm);
      if (!bucket) {
        bucket = {
          text: rec.text.trim(),
          normalizedText: norm,
          count: 0,
          latestTimestamp: rec.timestamp || 0,
          topics: new Set<string>(),
          matchedFaqId: rec.matchedFaqId,
          matchedFaqQuestion: rec.matchedFaqQuestion,
          filledCount: 0,
          unmatchedCount: 0,
          operatorNames: new Set<string>(),
          storeNames: new Set<string>(),
        };
        questionMap.set(norm, bucket);
      }
      bucket.count += 1;
      if ((rec.timestamp || 0) > bucket.latestTimestamp) {
        bucket.latestTimestamp = rec.timestamp || 0;
        bucket.text = rec.text.trim();
      }
      if (!bucket.matchedFaqId && rec.matchedFaqId) {
        bucket.matchedFaqId = rec.matchedFaqId;
        bucket.matchedFaqQuestion = rec.matchedFaqQuestion;
      }
      if (rec.filledAt) bucket.filledCount += 1;
      if (!rec.matchedFaqId && isQuestion) bucket.unmatchedCount += 1;
      for (const topic of rec.topics || []) {
        if (topic.trim()) bucket.topics.add(topic);
      }
      if (rec.operatorName) bucket.operatorNames.add(rec.operatorName);
      if (rec.storeName) bucket.storeNames.add(rec.storeName);
    }

    dateMap.set(date, dateStat);
    storeMap.set(storeName, storeStat);
  }

  const allQuestions = [...questionMap.values()]
    .sort((a, b) => b.count - a.count || b.latestTimestamp - a.latestTimestamp)
    .map(toInsight);

  const unmatchedQuestions = [...questionMap.values()]
    .filter((item) => item.unmatchedCount > 0)
    .sort((a, b) => b.unmatchedCount - a.unmatchedCount || b.count - a.count)
    .map(toInsight);

  return {
    totalMessages: records.length,
    totalQuestions,
    normalBuyerMessageCount,
    luckyBagSpamCount,
    normalChatCount,
    anchorMessageCount,
    systemMessageCount,
    answeredQuestions,
    faqHitCount,
    unmatchedQuestionCount,
    faqHitRate: totalQuestions > 0 ? faqHitCount / totalQuestions : 0,
    aiAssistedCount,
    topTopics: [...topicMap.entries()]
      .map(([topic, count]) => ({ topic, count }))
      .sort((a, b) => b.count - a.count),
    topQuestions: allQuestions,
    unmatchedQuestions,
    byDate: [...dateMap.entries()]
      .map(([date, stat]) => ({ date, ...stat }))
      .sort((a, b) => b.date.localeCompare(a.date)),
    byStore: [...storeMap.entries()]
      .map(([storeName, stat]) => ({ storeName, ...stat }))
      .sort((a, b) => b.totalMessages - a.totalMessages),
  };
}
