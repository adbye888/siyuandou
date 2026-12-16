import { describe, expect, it } from 'vitest';
import { aggregateTopicInsights } from '../insights.js';
import type { CloudTopicRecord } from '../types.js';

function makeRecord(patch: Partial<CloudTopicRecord>): CloudTopicRecord {
  return {
    id: 'topic_1',
    date: '2026-12-16',
    timestamp: 1_700_000_000_000,
    roomId: 'room_1',
    roomTitle: '轻奢衣帽架直播间',
    author: '小王',
    text: '真的会掉色吗',
    isQuestion: true,
    topics: ['材质工艺'],
    operatorId: 'emp_1',
    operatorName: '小李',
    storeName: '一号店',
    ...patch,
  };
}

describe('aggregateTopicInsights', () => {
  it('aggregates repeated questions, unmatched FAQ signals and store/date summaries', () => {
    const insights = aggregateTopicInsights([
      makeRecord({ id: 't1' }),
      makeRecord({ id: 't2', text: '真的会掉色吗？', timestamp: 1_700_000_001_000, filledAt: 1_700_000_002_000 }),
      makeRecord({
        id: 't3',
        text: '能发顺丰吗',
        topics: ['物流售后'],
        matchedFaqId: 'faq_damage',
        matchedFaqQuestion: '发什么快递',
        storeName: '二号店',
        operatorName: '小王',
      }),
      makeRecord({
        id: 't4',
        date: '2026-12-15',
        text: '今天天气不错',
        isQuestion: false,
        topics: [],
      }),
      makeRecord({
        id: 't5',
        text: '扣1福袋冲冲冲',
        isQuestion: false,
        topics: ['福袋互动'],
      }),
    ]);

    expect(insights.totalMessages).toBe(5);
    expect(insights.normalBuyerMessageCount).toBe(5);
    expect(insights.luckyBagSpamCount).toBe(1);
    expect(insights.normalChatCount).toBe(1);
    expect(insights.totalQuestions).toBe(3);
    expect(insights.faqHitCount).toBe(1);
    expect(insights.unmatchedQuestionCount).toBe(2);
    expect(insights.answeredQuestions).toBe(1);
    expect(insights.topQuestions[0].text).toBe('真的会掉色吗？');
    expect(insights.topQuestions[0].count).toBe(2);
    expect(insights.unmatchedQuestions.length).toBeGreaterThan(0);
    expect(insights.byStore.find((s) => s.storeName === '二号店')?.questionCount).toBe(1);
    expect(insights.byDate.find((d) => d.date === '2026-12-15')?.totalMessages).toBe(1);
    expect(insights.faqHitRate).toBeCloseTo(1 / 3);
  });
});
