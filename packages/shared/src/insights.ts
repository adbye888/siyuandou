import { normalizeText } from './matcher.js';
import type {
  CloudQuestionInsight,
  CloudTopicInsights,
  CloudTopicRecord,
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

export function aggregateTopicInsights(records: CloudTopicRecord[]): CloudTopicInsights {
  let totalQuestions = 0;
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

    if (rec.aiDrafts?.length) aiAssistedCount += 1;
    if (rec.filledAt) answeredQuestions += 1;

    for (const topic of rec.topics || []) {
      if (!topic.trim()) continue;
      topicMap.set(topic, (topicMap.get(topic) || 0) + 1);
    }

    if (rec.isQuestion || rec.aiDrafts?.length || rec.matchedFaqId) {
      const isQuestion = rec.isQuestion || Boolean(rec.aiDrafts?.length);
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
