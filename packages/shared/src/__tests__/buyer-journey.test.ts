import { describe, expect, it } from 'vitest';
import {
  buildBuyerJourneySequence,
  buildWarmupMessages,
  BUYER_WARMUP_PERSPECTIVE_RULE,
  classifyWarmupJourneyStage,
  createDefaultStateBundle,
  normalizeStateBundle,
  wrapAiRepliesAsBuyerJourney,
} from '../index.js';

describe('buyer journey warmup flow', () => {
  it('defaults warmupMode to journey and preserves explicit random mode during normalization', () => {
    const defaults = createDefaultStateBundle();
    expect(defaults.idleWarmupConfig.warmupMode).toBe('journey');

    const randomState = normalizeStateBundle({
      ...defaults,
      idleWarmupConfig: {
        ...defaults.idleWarmupConfig,
        warmupMode: 'random',
      },
    });
    expect(randomState.idleWarmupConfig.warmupMode).toBe('random');
  });

  it('classifies real livestream furniture warmups into coherent journey stages', () => {
    expect(classifyWarmupJourneyStage({ category: '其他咨询', text: '3号看看' })).toBe('entry');
    expect(classifyWarmupJourneyStage({ category: '材质工艺', text: '挂钩什么材质的' })).toBe('specs');
    expect(classifyWarmupJourneyStage({ category: '承重测试', text: '挂满冬衣会晃吗' })).toBe('concerns');
    expect(classifyWarmupJourneyStage({ category: '价格优惠', text: '3号多少钱？' })).toBe('trust');
    expect(classifyWarmupJourneyStage({ category: '售后破损', text: '岩板压裂了包赔吗' })).toBe('trust');
    expect(classifyWarmupJourneyStage({ category: '下单引导', text: '那拍几号规格呀' })).toBe('closing');
  });

  it('builds a 5-step sequence anchored to the same link without jumping between 1号 and 3号', () => {
    const warmups = [
      { id: 'w1', category: '看货', text: '1号看看细节', enabled: true },
      { id: 'w2', category: '价格', text: '1号到手多少', enabled: true },
      { id: 'w3', category: '看货', text: '3号有黑色吗', enabled: true },
      { id: 'w4', category: '材质', text: '3号框架是什么材质', enabled: true },
      { id: 'w5', category: '安装', text: '收到要自己装吗', enabled: true },
      { id: 'w6', category: '价格', text: '3号多少钱？', enabled: true },
      { id: 'w7', category: '售后', text: '有运费险吗', enabled: true },
    ];

    const firstBuyer = buildBuyerJourneySequence(warmups, [], [], '', '3号链接');
    expect(firstBuyer.map((s) => s.stage)).toEqual([
      'entry',
      'specs',
      'concerns',
      'trust',
      'closing',
    ]);
    for (const step of firstBuyer) {
      expect(step.item.text).not.toContain('1号');
    }
    expect(firstBuyer[0].item.text).toBe('3号有黑色吗');
    expect(firstBuyer[1].item.text).toBe('3号框架是什么材质');
    expect(firstBuyer[2].item.text).toBe('收到要自己装吗');
    expect(firstBuyer[3].item.text).toBe('3号多少钱？');
    expect(firstBuyer[4].item.text).toContain('3号');

    // Second buyer avoids repeating buyer #1's trust line when alternatives exist
    const secondBuyer = buildBuyerJourneySequence(
      warmups,
      [],
      firstBuyer.map((s) => s.item.text),
      '',
      '3号链接',
    );
    expect(secondBuyer[3].item.text).toBe('有运费险吗');
  });

  it('builds a coherent 5-step buyer-journey AI prompt in both cache-optimized and standard modes', () => {
    const state = createDefaultStateBundle();
    const cachedMsgs = buildWarmupMessages(
      state.products,
      state.faqs,
      ['3号有黑色吗'],
      ['材质工艺'],
      { ...state.llmConfig, promptCacheOptimized: true },
      state.knowledgeDocs,
      { journeyMode: true, targetLinkNo: '2号链接', explainingSummary: '2号链接衣帽架' },
    );
    expect(cachedMsgs[0].content).toContain(BUYER_WARMUP_PERSPECTIVE_RULE);
    expect(cachedMsgs[0].content).toContain('连贯新买家剧本模式');
    expect(cachedMsgs[1].content).toContain('5 条');
    expect(cachedMsgs[1].content).toContain('第5步拍下收口');

    const plainMsgs = buildWarmupMessages(
      state.products,
      state.faqs,
      [],
      [],
      { ...state.llmConfig, promptCacheOptimized: false },
      state.knowledgeDocs,
      { journeyMode: true, targetLinkNo: '2号链接' },
    );
    expect(plainMsgs[0].content).toContain('连贯新买家剧本模式');
    expect(plainMsgs[1].content).toContain('第5步拍下收口');

    const wrapped = wrapAiRepliesAsBuyerJourney(['看看2号', '什么材质', '晃不晃', '券后多少', '那拍2号了']);
    expect(wrapped.map((s) => s.stage)).toEqual([
      'entry',
      'specs',
      'concerns',
      'trust',
      'closing',
    ]);
  });
});
