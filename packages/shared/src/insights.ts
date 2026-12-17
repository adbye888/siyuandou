import { normalizeText } from './matcher.js';
import type {
  CloudQuestionInsight,
  CloudTopicInsights,
  CloudTopicRecord,
  TopicMessageKind,
} from './types.js';
import {
  isExactWarmupTextMatch,
  isLikelyUnmaskedNickname,
  isWarmupAccountMessage,
  normalizeWarmupNickname,
  sanitizeWarmupAccountNicknames,
  type WarmupFilterContext,
} from './warmup-filter.js';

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
  record: Pick<CloudTopicRecord, 'text' | 'isQuestion' | 'isAnchor' | 'isSystem'> &
    Partial<Pick<CloudTopicRecord, 'isWarmupAccount' | 'author' | 'messageKind'>>,
  warmupCtx?: WarmupFilterContext,
): TopicMessageKind {
  if (record.isSystem) return 'system';
  if (record.isAnchor) return 'anchor';
  if (isWarmupAccountMessage(record, warmupCtx)) return 'warmup_account';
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
    const isWarmup = Boolean(record.isWarmupAccount || record.messageKind === 'warmup_account');
    if (senderType === 'buyer') return !record.isAnchor && !record.isSystem && !isWarmup;
    if (senderType === 'warmup') return isWarmup;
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
  /(不要拍\d*号?原价|免费升级|点关注有福利|店铺大额补贴|爆款榜第|我们不是市面上|我们直播\d+年|个人店铺.{0,12}关店|黑标保障|黑标旗舰|直播间这款|升级名额有限|价值\d+.*赠品|错过等一年|卖了[\d.一二三四五六七八九十万]+套|七天无理由|大件运费险|开箱验货|假一赔三|母婴级环保|检测报告|备注双倍赠品|优先发货|库存不多|以小黄车.*为准|主播马上拉近)/;
const STORE_ANCHOR_MENTION_RE =
  /(免费升级|店铺.*补贴|直播间这款|拍下|黑金岩板|滑轨|官方|旗舰|亲，|咱家|我们家|我们厂家|主播马上|小黄车|七天无理由|大件运费险|开箱验货|假一赔三|备注双倍赠品|优先发货|库存不多|检测报告|以小黄车.*为准|感谢关注|安排赠送|高清防爆|加宽加厚|下单备注|包安装|包邮|全实木|质保|退换)/;

const STAFF_AUTHOR_EXACT_SET = new Set([
  '我',
  '主播',
  '主播我',
  '本店主播',
  '店铺主播',
  '官方主播',
  '自动回复',
  '自动回复我',
  '自动发评',
  '智能回复',
  '智能客服',
  '管理员',
  '房管',
  '场控',
  '主播助理',
  '官方',
  '客服',
]);

const STAFF_AUTHOR_PREFIX_RE =
  /^(?:主播我?|自动回复我?|自动发评|智能回复|智能客服|管理员|房管|场控|本店主播|店铺主播|官方客服)/;

const STAFF_TAG_SET = new Set([
  '主播',
  '本店主播',
  '店铺主播',
  '官方主播',
  '主播账号',
  '自动回复',
  '自动发评',
  '智能回复',
  '智能客服',
  '客服',
  '房管',
  '管理员',
  '场控',
  '主播助理',
  '官方',
  '本店',
  '商家',
  '店铺',
]);

/**
 * 识别主播 / 管理员 / 自动回复 / “我” 账号发言（用于后台分析、评论提及与求看统计严格过滤）。
 */
export function isStaffOrAutoReplyRecord(
  rec: Pick<CloudTopicRecord, 'text'> &
    Partial<Pick<CloudTopicRecord, 'author' | 'isAnchor' | 'userTags' | 'storeName' | 'roomTitle'>>,
): boolean {
  if (rec.isAnchor) return true;

  const cleanAuthor = String(rec.author || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[：:]\s*$/, '')
    .replace(/\s+/g, '')
    .trim();

  if (cleanAuthor) {
    if (STAFF_AUTHOR_EXACT_SET.has(cleanAuthor) || STAFF_AUTHOR_PREFIX_RE.test(cleanAuthor)) {
      return true;
    }
    const store = String(rec.storeName || '').trim();
    if (
      store &&
      store !== '未绑定店铺' &&
      store !== '默认店铺' &&
      (cleanAuthor === store || (cleanAuthor.length >= 4 && store.includes(cleanAuthor)))
    ) {
      return true;
    }
  }

  if (Array.isArray(rec.userTags)) {
    for (const rawTag of rec.userTags) {
      const cleanTag = String(rawTag || '')
        .replace(/[\u200B-\u200D\uFEFF\s]+/g, '')
        .trim();
      if (cleanTag && STAFF_TAG_SET.has(cleanTag)) {
        return true;
      }
    }
  }

  const text = String(rec.text || '').trim();
  if (!text) return false;
  if (/^(?:主播我|自动回复我|自动回复|主播)\s*[：:]/.test(text)) {
    return true;
  }
  if (/^@\S+\s+/.test(text) && !/[?？]$/.test(text) && STORE_ANCHOR_MENTION_RE.test(text)) {
    return true;
  }

  return false;
}

export function inferStoreAnchorRecords(
  records: CloudTopicRecord[],
  warmupCtx?: WarmupFilterContext,
): CloudTopicRecord[] {
  const anchorKeys = new Map<string, number[]>();
  const prefixRepeatCounts = new Map<string, number>();
  const discoveredWarmupAuthors = new Set<string>();

  for (const rec of records) {
    const norm = normalizeText(rec.text) || String(rec.text || '').trim();
    if (!norm) continue;
    const key = `${rec.roomId || ''}::${(rec.author || '').trim()}::${norm}`;
    const isStaff = Boolean(rec.isAnchor || isStaffOrAutoReplyRecord(rec));
    if (isStaff) {
      const list = anchorKeys.get(key) || [];
      list.push(rec.timestamp || 0);
      anchorKeys.set(key, list);
    } else if (
      !rec.isSystem &&
      isLikelyUnmaskedNickname(rec.author) &&
      (rec.isWarmupAccount ||
        rec.messageKind === 'warmup_account' ||
        isExactWarmupTextMatch(rec.text, warmupCtx?.warmupTexts, 8) ||
        isExactWarmupTextMatch(rec.text, warmupCtx?.recentSubmittedWarmupTexts, 4))
    ) {
      discoveredWarmupAuthors.add(normalizeWarmupNickname(rec.author));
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

  const mergedWarmupCtx: WarmupFilterContext = {
    warmupNicknames: sanitizeWarmupAccountNicknames([
      ...(warmupCtx?.warmupNicknames || []),
      ...discoveredWarmupAuthors,
    ]),
    warmupTexts: warmupCtx?.warmupTexts,
  };

  return records.map((rec) => {
    if (rec.isSystem) {
      return {
        ...rec,
        messageKind: classifyTopicMessage(rec, mergedWarmupCtx),
      };
    }
    if (isStaffOrAutoReplyRecord(rec)) {
      const next: CloudTopicRecord = {
        ...rec,
        isAnchor: true,
        isQuestion: false,
        isWarmupAccount: undefined,
      };
      next.messageKind = classifyTopicMessage(next, mergedWarmupCtx);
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
        isWarmupAccount: undefined,
      };
      next.messageKind = classifyTopicMessage(next, mergedWarmupCtx);
      return next;
    }

    if (isWarmupAccountMessage(rec, mergedWarmupCtx)) {
      return {
        ...rec,
        isWarmupAccount: true,
        isQuestion: false,
        messageKind: 'warmup_account',
      };
    }

    return {
      ...rec,
      messageKind: classifyTopicMessage(rec, mergedWarmupCtx),
    };
  });
}

export function aggregateTopicInsights(
  rawRecords: CloudTopicRecord[],
  warmupCtx?: WarmupFilterContext,
): CloudTopicInsights {
  const records = inferStoreAnchorRecords(rawRecords, warmupCtx);
  let totalQuestions = 0;
  let normalBuyerMessageCount = 0;
  let luckyBagSpamCount = 0;
  let normalChatCount = 0;
  let anchorMessageCount = 0;
  let systemMessageCount = 0;
  let warmupAccountMessageCount = 0;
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
    const kind = classifyTopicMessage(rec, warmupCtx);
    if (kind === 'warmup_account') {
      warmupAccountMessageCount += 1;
      continue;
    }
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
    totalMessages: Math.max(0, records.length - warmupAccountMessageCount),
    totalQuestions,
    normalBuyerMessageCount,
    luckyBagSpamCount,
    normalChatCount,
    anchorMessageCount,
    systemMessageCount,
    warmupAccountMessageCount,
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

export interface ContextualQaExchange {
  roomId: string;
  storeName: string;
  author: string;
  questionText: string;
  priorContext: string[];
  followUpContext: string[];
  operatorReply?: string;
  anchorReplies: string[];
  matchedFaqQuestion?: string;
  timestamp: number;
}

export interface AnchorReplySample {
  text: string;
  count: number;
  storeName: string;
  isDirectMention: boolean;
}

function isSameBuyerRecord(a: CloudTopicRecord, b: CloudTopicRecord): boolean {
  if (a.authorKey && b.authorKey) return a.authorKey === b.authorKey;
  const authorA = String(a.author || '').trim();
  const authorB = String(b.author || '').trim();
  if (!authorA || !authorB) return false;
  if (authorA === '观众' || authorA === '匿名观众') return false;
  return authorA === authorB;
}

function anchorMentionsBuyer(anchorText: string, buyerAuthor: string): boolean {
  const author = String(buyerAuthor || '').trim();
  if (!author || author === '观众' || author === '匿名观众') return false;
  const firstChar = author.charAt(0);
  const mentionMatch = anchorText.trim().match(/^@([^\s:：]+)/);
  if (!mentionMatch) return false;
  return mentionMatch[1].charAt(0) === firstChar;
}

function sharesTopicOrKeyword(a: CloudTopicRecord, b: CloudTopicRecord): boolean {
  const topicsA = new Set((a.topics || []).filter(Boolean));
  for (const t of b.topics || []) {
    if (t && topicsA.has(t) && t !== '其他咨询' && t !== '系统动态') return true;
  }
  const textA = String(a.text || '');
  const textB = String(b.text || '');
  const linkA = textA.match(/([1-9一二三四五六七八九十]+)\s*号/);
  const linkB = textB.match(/([1-9一二三四五六七八九十]+)\s*号/);
  if (linkA && linkB && linkA[1] === linkB[1]) return true;
  return false;
}

export function extractContextualQaExchanges(
  rawRecords: CloudTopicRecord[],
  limit = 18,
  warmupCtx?: WarmupFilterContext,
): ContextualQaExchange[] {
  const records = inferStoreAnchorRecords(rawRecords, warmupCtx);
  const byRoom = new Map<string, CloudTopicRecord[]>();
  for (const rec of records) {
    const key = rec.roomId || 'default';
    const list = byRoom.get(key) || [];
    list.push(rec);
    byRoom.set(key, list);
  }

  const collected: ContextualQaExchange[] = [];
  for (const [roomId, roomRecords] of byRoom.entries()) {
    roomRecords.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));

    for (let i = 0; i < roomRecords.length; i += 1) {
      const current = roomRecords[i];
      if (
        current.isWarmupAccount ||
        current.messageKind === 'warmup_account' ||
        current.messageKind !== 'question'
      ) {
        continue;
      }

      const priorContext: string[] = [];
      for (let j = i - 1; j >= 0 && priorContext.length < 2; j -= 1) {
        const prev = roomRecords[j];
        if ((current.timestamp || 0) - (prev.timestamp || 0) > 180_000) break;
        if (prev.isSystem || prev.isAnchor || prev.isWarmupAccount || prev.messageKind === 'warmup_account') continue;
        if (isSameBuyerRecord(current, prev)) {
          const t = String(prev.text || '').trim();
          if (t && t !== current.text.trim()) {
            priorContext.unshift(t);
          }
        }
      }

      const followUpContext: string[] = [];
      const anchorReplies: string[] = [];
      const seenAnchorNorm = new Set<string>();

      for (let k = i + 1; k < roomRecords.length; k += 1) {
        const next = roomRecords[k];
        const delta = (next.timestamp || 0) - (current.timestamp || 0);
        if (delta > 180_000) break;
        if (next.isSystem) continue;

        if (!next.isAnchor) {
          if (
            !next.isWarmupAccount &&
            next.messageKind !== 'warmup_account' &&
            followUpContext.length < 2 &&
            isSameBuyerRecord(current, next)
          ) {
            const t = String(next.text || '').trim();
            if (t && t !== current.text.trim()) {
              followUpContext.push(t);
            }
          }
          continue;
        }

        if (anchorReplies.length < 2 && delta <= 90_000) {
          const anchorText = String(next.text || '').trim();
          const norm = normalizeText(anchorText) || anchorText;
          if (!anchorText || seenAnchorNorm.has(norm)) continue;
          const isMention = anchorMentionsBuyer(anchorText, current.author);
          if (isMention || (delta <= 45_000 && sharesTopicOrKeyword(current, next))) {
            seenAnchorNorm.add(norm);
            anchorReplies.push(anchorText);
          }
        }
      }

      const operatorReply = current.filledText?.trim() || undefined;
      const hasContextOrReply =
        priorContext.length > 0 ||
        followUpContext.length > 0 ||
        Boolean(operatorReply) ||
        anchorReplies.length > 0;
      if (!hasContextOrReply) continue;

      collected.push({
        roomId,
        storeName: current.storeName || '未绑定店铺',
        author: current.author || '匿名观众',
        questionText: current.text.trim(),
        priorContext,
        followUpContext,
        operatorReply,
        anchorReplies,
        matchedFaqQuestion: current.matchedFaqQuestion,
        timestamp: current.timestamp || 0,
      });
    }
  }

  const deduped = new Map<string, ContextualQaExchange>();
  for (const item of collected) {
    const key = `${normalizeText(item.questionText)}::${normalizeText(
      item.operatorReply || item.anchorReplies[0] || '',
    )}`;
    const prev = deduped.get(key);
    const curScore =
      (item.operatorReply ? 3 : 0) +
      item.anchorReplies.length * 2 +
      item.priorContext.length +
      item.followUpContext.length;
    const prevScore = prev
      ? (prev.operatorReply ? 3 : 0) +
        prev.anchorReplies.length * 2 +
        prev.priorContext.length +
        prev.followUpContext.length
      : -1;
    if (!prev || curScore > prevScore || (curScore === prevScore && item.timestamp > prev.timestamp)) {
      deduped.set(key, item);
    }
  }

  return [...deduped.values()]
    .sort((a, b) => {
      const scoreA =
        (a.operatorReply ? 4 : 0) +
        a.anchorReplies.length * 3 +
        a.priorContext.length +
        a.followUpContext.length;
      const scoreB =
        (b.operatorReply ? 4 : 0) +
        b.anchorReplies.length * 3 +
        b.priorContext.length +
        b.followUpContext.length;
      return scoreB - scoreA || b.timestamp - a.timestamp;
    })
    .slice(0, limit);
}

export function extractAnchorReplySamples(
  rawRecords: CloudTopicRecord[],
  limit = 15,
  warmupCtx?: WarmupFilterContext,
): AnchorReplySample[] {
  const records = inferStoreAnchorRecords(rawRecords, warmupCtx);
  const map = new Map<
    string,
    { text: string; count: number; storeName: string; isDirectMention: boolean }
  >();
  for (const rec of records) {
    if (!rec.isAnchor) continue;
    const text = String(rec.text || '').trim();
    if (text.length < 6) continue;
    const norm = normalizeText(text) || text;
    const existing = map.get(norm);
    const isDirectMention = /^@\S+/.test(text);
    if (existing) {
      existing.count += 1;
      if (isDirectMention) existing.isDirectMention = true;
    } else {
      map.set(norm, {
        text,
        count: 1,
        storeName: rec.storeName || '默认店铺',
        isDirectMention,
      });
    }
  }
  return [...map.values()]
    .sort(
      (a, b) =>
        Number(b.isDirectMention) - Number(a.isDirectMention) ||
        b.count - a.count ||
        b.text.length - a.text.length,
    )
    .slice(0, limit);
}

/**
 * 区分主播/管理员话术角色：以 @ 开头视为公屏定向回复，否则视为循环/自动广播话术。
 */
export function classifyAnchorMessageRole(
  record: Pick<CloudTopicRecord, 'text' | 'isAnchor'>,
): 'targeted_reply' | 'broadcast' | 'none' {
  if (!record.isAnchor) return 'none';
  return /^@\S+/.test(String(record.text || '').trim()) ? 'targeted_reply' : 'broadcast';
}

function authorsMatchForDedupe(a?: string, b?: string): boolean {
  const ca = String(a || '').trim().toLowerCase();
  const cb = String(b || '').trim().toLowerCase();
  if (ca === cb) return true;
  const maskedRe = /^([\u4e00-\u9fa5a-z0-9])\*{2,}$/;
  const ma = ca.match(maskedRe);
  const mb = cb.match(maskedRe);
  if (ma && cb && cb.startsWith(ma[1])) return true;
  if (mb && ca && ca.startsWith(mb[1])) return true;
  return false;
}

/**
 * 合并同一房间在 15 秒窗口内由多名在线中控同时采集的重复弹幕记录，保留填充状态、FAQ 命中及标签并集。
 */
export function dedupeTopicRecords(
  records: CloudTopicRecord[],
  windowMs = 15_000,
): CloudTopicRecord[] {
  if (records.length <= 1) return records;
  const sorted = [...records].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
  const result: CloudTopicRecord[] = [];
  const bucketsByText = new Map<string, number[]>();

  for (const rec of sorted) {
    const norm = normalizeText(rec.text || '') || String(rec.text || '').trim();
    const key = `${rec.roomId || ''}::${norm}`;
    const indices = bucketsByText.get(key) || [];
    let matchedIdx = -1;

    for (let i = indices.length - 1; i >= 0; i -= 1) {
      const candidateIdx = indices[i];
      const prev = result[candidateIdx];
      if (Math.abs((rec.timestamp || 0) - (prev.timestamp || 0)) > windowMs) {
        break;
      }
      const sameAuthor =
        (Boolean(rec.isAnchor) && Boolean(prev.isAnchor)) ||
        authorsMatchForDedupe(rec.author, prev.author);
      if (sameAuthor) {
        matchedIdx = candidateIdx;
        break;
      }
    }

    if (matchedIdx < 0) {
      const nextIdx = result.length;
      result.push({
        ...rec,
        userTags: rec.userTags ? [...new Set(rec.userTags)] : undefined,
        topics: rec.topics ? [...new Set(rec.topics)] : [],
      });
      indices.push(nextIdx);
      bucketsByText.set(key, indices);
      continue;
    }

    const prev = result[matchedIdx];
    const mergedTags = [
      ...new Set([...(prev.userTags || []), ...(rec.userTags || [])]),
    ];
    const mergedTopics = [...new Set([...(prev.topics || []), ...(rec.topics || [])])];
    const prevAuthor = String(prev.author || '').trim();
    const curAuthor = String(rec.author || '').trim();
    const preferredAuthor =
      (!prevAuthor || /\*{2,}$/.test(prevAuthor) || prevAuthor === '我') &&
      curAuthor &&
      !/\*{2,}$/.test(curAuthor) &&
      curAuthor !== '我'
        ? curAuthor
        : prevAuthor || curAuthor;

    const isAnchor = Boolean(prev.isAnchor || rec.isAnchor);
    const isSystem = !isAnchor && Boolean(prev.isSystem || rec.isSystem);
    const isWarmupAccount =
      !isAnchor &&
      !isSystem &&
      Boolean(
        prev.isWarmupAccount ||
          rec.isWarmupAccount ||
          prev.messageKind === 'warmup_account' ||
          rec.messageKind === 'warmup_account',
      );
    const isQuestion =
      !isAnchor && !isSystem && !isWarmupAccount && Boolean(prev.isQuestion || rec.isQuestion);

    result[matchedIdx] = {
      ...prev,
      author: preferredAuthor,
      userTags: mergedTags.length > 0 ? mergedTags : undefined,
      topics: mergedTopics,
      isAnchor,
      isSystem,
      ...(isWarmupAccount ? { isWarmupAccount: true } : {}),
      isQuestion,
      messageKind: isWarmupAccount ? 'warmup_account' : prev.messageKind || rec.messageKind,
      matchedFaqId: prev.matchedFaqId || rec.matchedFaqId,
      matchedFaqQuestion: prev.matchedFaqQuestion || rec.matchedFaqQuestion,
      filledText: prev.filledText || rec.filledText,
      filledAt: prev.filledAt || rec.filledAt,
      storeId:
        prev.storeId || rec.storeId,
      storeName:
        prev.storeName && prev.storeName !== '未绑定店铺'
          ? prev.storeName
          : rec.storeName || prev.storeName,
    };
  }

  return result;
}
