import { describe, expect, it } from 'vitest';
import { aggregateTopicInsights, inferStoreAnchorRecords } from '../insights.js';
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

  it('infers missed store anchor broadcasts via cross-operator match and store-prefix heuristics', () => {
    const baseTs = 1_700_000_100_000;
    const processed = inferStoreAnchorRecords([
      makeRecord({
        id: 'a1',
        roomId: '941236185866',
        roomTitle: '振林家具旗舰店的抖音直播间',
        storeName: '振林家具旗舰店',
        author: '振*****',
        text: '不要拍3号原价！今天拍1 2 4号都免费升级到3号的1.2公分黑金岩板和电力滑轨，升级名额有限！',
        isQuestion: false,
        isAnchor: false,
        operatorName: '张强',
        timestamp: baseTs,
      }),
      makeRecord({
        id: 'a2',
        roomId: '942848568655',
        roomTitle: '敬杰家具旗舰店的抖音直播间',
        storeName: '敬杰家具旗舰店',
        author: '敬*****',
        text: '我们直播5年，卖了一万多套家具',
        isQuestion: false,
        isAnchor: true,
        operatorName: '廖鑫荣',
        timestamp: baseTs,
      }),
      makeRecord({
        id: 'a3',
        roomId: '942848568655',
        roomTitle: '敬杰家具旗舰店的抖音直播间',
        storeName: '敬杰家具旗舰店',
        author: '敬*****',
        text: '我们直播5年，卖了一万多套家具',
        isQuestion: false,
        isAnchor: false,
        operatorName: '张强',
        timestamp: baseTs + 1000,
      }),
      makeRecord({
        id: 'b1',
        roomId: '941236185866',
        roomTitle: '振林家具旗舰店的抖音直播间',
        storeName: '振林家具旗舰店',
        author: '振*****',
        text: '1.4米白色什么时候发货？',
        isQuestion: true,
        isAnchor: false,
        operatorName: '张强',
        timestamp: baseTs + 2000,
      }),
    ]);

    expect(processed[0].isAnchor).toBe(true);
    expect(processed[0].messageKind).toBe('anchor');
    expect(processed[1].isAnchor).toBe(true);
    expect(processed[2].isAnchor).toBe(true);
    expect(processed[2].messageKind).toBe('anchor');
    expect(processed[3].isAnchor).toBe(false);
    expect(processed[3].messageKind).toBe('question');
  });
});
