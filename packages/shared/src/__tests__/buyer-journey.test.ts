import { describe, expect, it } from 'vitest';
import {
  buildBuyerJourneySequence,
  buildBuyerJourneyVersions,
  buildWarmupMessages,
  BUYER_WARMUP_PERSPECTIVE_RULE,
  classifyWarmupJourneyStage,
  createDefaultStateBundle,
  normalizeStateBundle,
  parseBuyerJourneyVersions,
  parseDraftReplies,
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

  it('generates 6 distinct buyer-journey versions across hot products and parses multi-version AI JSON', () => {
    const state = createDefaultStateBundle();
    const products = [
      { ...state.products[0], id: 'p1', linkNo: '2号链接', name: '轻奢衣帽架', enabled: true },
      { ...state.products[0], id: 'p2', linkNo: '3号链接', name: '岩板斗柜款', enabled: true },
    ];
    const versions = buildBuyerJourneyVersions(
      state.warmups,
      state.faqs,
      products,
      [],
      '',
      '2号链接',
      6,
    );
    expect(versions).toHaveLength(6);
    expect(new Set(versions.map((v) => v.persona)).size).toBe(6);
    expect(versions[0].targetLinkNo).toBe('2号');
    expect(versions[1].targetLinkNo).toBe('3号');
    for (const v of versions) {
      expect(v.steps).toHaveLength(5);
      expect(v.steps.map((s) => s.stage)).toEqual([
        'entry',
        'specs',
        'concerns',
        'trust',
        'closing',
      ]);
    }
    expect(new Set(versions.map((v) => v.steps[0].item.text)).size).toBeGreaterThanOrEqual(4);

    const fiveJson = JSON.stringify({ replies: ['a1', 'a2', 'a3', 'a4', 'a5'] });
    expect(parseDraftReplies(fiveJson, 20)).toHaveLength(3);
    expect(parseDraftReplies(fiveJson, 20, 5)).toHaveLength(5);

    const multiJson = JSON.stringify({
      versions: [
        {
          title: '颜值配色控·2号',
          persona: 'style',
          targetLinkNo: '2号',
          replies: ['2号有奶白吗', '漆面质感咋样', '放卧室显乱吗', '有运费险吗', '那拍2号奶白'],
        },
        {
          title: '尺寸空间党·3号',
          persona: 'size',
          targetLinkNo: '3号',
          replies: ['3号多宽呀', '净高有多少', '小角落放得下吗', '买错能换吗', '我拍3号80cm'],
        },
      ],
    });
    const parsedMulti = parseBuyerJourneyVersions(multiJson, 24, 3);
    expect(parsedMulti).toHaveLength(2);
    expect(parsedMulti[0].persona).toBe('style');
    expect(parsedMulti[0].steps).toHaveLength(5);
    expect(parsedMulti[1].targetLinkNo).toBe('3号');
    expect(parsedMulti[1].steps).toHaveLength(5);
  });
});
