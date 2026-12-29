import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyBuiltinStorePresetToState,
  applyStoreToState,
  createDefaultStateBundle,
  createStoreProfile,
  type CloudTopicRecord,
} from '@douyin-assistant/shared';
import {
  analyzeScriptsWithLlm,
  buildScriptAnalysisPrompt,
  parseAnalysisJson,
} from './ai-analysis.js';

describe('parseAnalysisJson', () => {
  it('parses fenced JSON and repairs trailing commas and unescaped newlines', () => {
    const raw = [
      '```json',
      '{',
      '  "summary": "买家关注尺寸',
      '和包邮",',
      '  "buyerPainPoints": [{"topic": "安装", "insight": "担心需要自己装", "evidence": ["需要安装吗"]}],',
      '  "suggestedFaqs": [],',
      '  "suggestedWarmups": [],',
      '  "improvedReplies": [],',
      '}',
      '```',
    ].join('\n');

    const parsed = parseAnalysisJson(raw);
    expect(parsed).not.toBeNull();
    expect(String(parsed?.summary)).toContain('买家关注尺寸');
    expect(Array.isArray(parsed?.buyerPainPoints)).toBe(true);
  });

  it('includes buyer contextual exchanges and operator/anchor replies in prompt', () => {
    const state = createDefaultStateBundle();
    const baseTs = 1_700_000_300_000;
    const records: CloudTopicRecord[] = [
      {
        id: 'q1',
        date: '2026-12-16',
        timestamp: baseTs,
        roomId: 'room_1',
        roomTitle: '振林家具旗舰店的抖音直播间',
        author: '好*****',
        authorKey: 'uid:buyer_good',
        text: '二号一米的优惠完多少钱',
        isQuestion: true,
        topics: ['尺寸规格', '价格优惠'],
        filledText: '亲，2号1米券后以小黄车为准',
        operatorId: 'emp_1',
        operatorName: '小李',
        storeName: '振林家具旗舰店',
      },
      {
        id: 'a1',
        date: '2026-12-16',
        timestamp: baseTs + 5000,
        roomId: 'room_1',
        roomTitle: '振林家具旗舰店的抖音直播间',
        author: '振*****',
        text: '@好*** 今天拍124免费升级1.2公分黑金岩板',
        isQuestion: false,
        isAnchor: true,
        topics: ['价格优惠'],
        operatorId: 'emp_1',
        operatorName: '小李',
        storeName: '振林家具旗舰店',
      },
    ];

    const built = buildScriptAnalysisPrompt({ records, state, scope: 'both' });
    expect(built.messages[1].content).toContain('买家上下文对话与管理员/店铺真实回复样本');
    expect(built.messages[1].content).toContain('亲，2号1米券后以小黄车为准');
    expect(built.messages[1].content).toContain('@好*** 今天拍124免费升级1.2公分黑金岩板');
  });

  it('filters out stale historical matchedFaqQuestion strings that do not belong to the target store library', () => {
    const base = createDefaultStateBundle();
    const jingjieStore = createStoreProfile({
      id: 'store_jj',
      name: '敬杰家具旗舰店',
      cloneFrom: base,
    });
    const jingjieState = applyBuiltinStorePresetToState(
      applyStoreToState(
        { ...base, stores: [...base.stores, jingjieStore], activeStoreId: 'store_default' },
        'store_jj',
      ),
      'jingjie_solid_wood_rack',
    );
    const records: CloudTopicRecord[] = [
      {
        id: 'old_q1',
        date: '2026-12-16',
        timestamp: 1_700_000_300_000,
        roomId: 'room_jj',
        roomTitle: '敬杰家具旗舰店的抖音直播间',
        author: '买*****',
        authorKey: 'uid:buyer_env',
        text: '环保吗',
        isQuestion: true,
        topics: ['环保细节'],
        matchedFaqQuestion: '马鞍皮和粘合工艺有异味吗？新家放卧室环保吗？',
        operatorId: 'emp_1',
        operatorName: '廖鑫荣',
        storeId: 'store_jj',
        storeName: '敬杰家具旗舰店',
      },
      {
        id: 'old_a1',
        date: '2026-12-16',
        timestamp: 1_700_000_304_000,
        roomId: 'room_jj',
        roomTitle: '敬杰家具旗舰店的抖音直播间',
        author: '敬*****',
        text: '@买*** 咱家使用全实木材质，升级母婴级环保水性漆上色',
        isQuestion: false,
        isAnchor: true,
        topics: ['材质工艺'],
        operatorId: 'emp_1',
        operatorName: '廖鑫荣',
        storeId: 'store_jj',
        storeName: '敬杰家具旗舰店',
      },
    ];

    const built = buildScriptAnalysisPrompt({
      records,
      state: jingjieState,
      scope: 'both',
      storeId: 'store_jj',
    });
    expect(built.messages[1].content).toContain('敬杰家具旗舰店');
    expect(built.messages[1].content).toContain('全实木');
    expect(built.messages[1].content).not.toContain('马鞍皮');
  });

  it('injects forbidden phrases into analysis prompt and filters violating suggestions out', async () => {
    const state = createDefaultStateBundle();
    state.llmConfig.baseUrl = 'https://mock.example.com/v1';
    state.llmConfig.model = 'mock-model';
    state.llmConfig.apiKey = 'sk-test-123456';
    state.llmConfig.forbiddenPhrases = ['包终身质保', '全网最低价'];

    const promptBuilt = buildScriptAnalysisPrompt({ records: [], state, scope: 'both' });
    expect(promptBuilt.messages[0].content).toContain('包终身质保');
    expect(promptBuilt.messages[1].content).toContain('全网最低价');

    globalThis.fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  summary: '分析完成',
                  buyerPainPoints: [],
                  suggestedFaqs: [
                    {
                      category: '售后',
                      question: '质保多久',
                      keywords: ['质保'],
                      answer: '亲，咱家包终身质保，放心下单！',
                      reason: '违规示例',
                    },
                    {
                      category: '售后',
                      question: '物流',
                      keywords: ['快递'],
                      answer: '亲，全国大部包邮并享运费险，详情见小黄车',
                      reason: '合规示例',
                    },
                  ],
                  suggestedWarmups: [
                    { category: '暖场', text: '全网最低价抢购中，扣1看看', reason: '违规' },
                    { category: '暖场', text: '主播能把香槟金和枪灰放一起近景看看色泽吗？', reason: '合规' },
                  ],
                  improvedReplies: [
                    {
                      question: '优惠价',
                      improvedAnswer: '今天全网最低价，拍下立减',
                      reason: '违规',
                    },
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const result = await analyzeScriptsWithLlm({
      records: [],
      state,
      scope: 'both',
      createdBy: 'admin',
    });

    expect(result.suggestedFaqs).toHaveLength(1);
    expect(result.suggestedFaqs[0].answer).toContain('运费险');
    expect(result.suggestedWarmups).toHaveLength(1);
    expect(result.suggestedWarmups[0].text).toContain('香槟金和枪灰');
    expect(result.improvedReplies).toHaveLength(0);
    expect(result.summary).toContain('自动拦截 3 条违规建议');
  });

  it('enforces buyer-perspective in script analysis prompt and filters host-voice warmup suggestions', async () => {
    const state = createDefaultStateBundle();
    state.llmConfig.baseUrl = 'https://mock.example.com/v1';
    state.llmConfig.model = 'mock-model';
    state.llmConfig.apiKey = 'sk-test-123456';

    const promptBuilt = buildScriptAnalysisPrompt({ records: [], state, scope: 'warmups' });
    expect(promptBuilt.messages[0].content).toContain('严格区分发言人视角');
    expect(promptBuilt.messages[0].content).toContain('暖场小号假装真实普通买家');
    expect(promptBuilt.messages[1].content).toContain('严禁写成主播/场控反问观众或引导扣字');

    globalThis.fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  summary: '暖场优化完成',
                  buyerPainPoints: [],
                  suggestedFaqs: [],
                  suggestedWarmups: [
                    { category: '尺寸对比', text: '看中镜头这款的家人扣“几号”，主播马上报号并量占地尺寸。', reason: '主播口吻1' },
                    { category: '墙宽实测', text: '家里预留墙宽多少？扣“1米/1米2/1米3”，主播帮你对3号4号。', reason: '主播口吻2' },
                    { category: '镜子演示', text: '想看旋转镜的扣“转镜”，主播现场照全身和左右空间。', reason: '主播口吻3' },
                    { category: '安装确认', text: '问安装的家人报城市和楼层，主播按SKU帮你看整装还是简易安装。', reason: '主播口吻4' },
                    { category: '延迟发货', text: '新房还在装修的扣“延迟”，主播讲先拍锁活动和备注方法。', reason: '主播口吻5' },
                    { category: '尺寸对比', text: '主播镜头前这款是几号呀？卧室墙宽1米2拍3号还是4号合适？', reason: '真实买家视角' },
                  ],
                  improvedReplies: [],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const result = await analyzeScriptsWithLlm({
      records: [],
      state,
      scope: 'warmups',
      createdBy: 'admin',
    });

    expect(result.suggestedWarmups).toHaveLength(1);
    expect(result.suggestedWarmups[0].text).toBe('主播镜头前这款是几号呀？卧室墙宽1米2拍3号还是4号合适？');
    expect(result.summary).toContain('已自动剔除 5 条主播/场控口吻的暖场建议');
  });

  it('safely ignores null and non-object items in LLM output arrays without throwing TypeError', async () => {
    const state = createDefaultStateBundle();
    state.llmConfig.baseUrl = 'https://mock.example.com/v1';
    state.llmConfig.model = 'mock-model';
    state.llmConfig.apiKey = 'sk-test-123456';

    globalThis.fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  summary: '包含空数组元素的容错测试',
                  buyerPainPoints: [
                    null,
                    'bad-string',
                    { topic: '尺寸', insight: '关心玄关占地宽度', evidence: ['多宽'] },
                  ],
                  suggestedFaqs: [
                    null,
                    123,
                    {
                      category: '尺寸',
                      question: '衣帽架多宽',
                      keywords: ['宽度'],
                      answer: '亲，这款底部宽度40厘米，玄关小空间也能放下',
                      reason: '高频提问',
                    },
                  ],
                  suggestedWarmups: [
                    null,
                    [],
                    { category: '尺寸', text: '玄关放得下吗', reason: '真实买家口吻' },
                  ],
                  improvedReplies: [
                    null,
                    false,
                    {
                      question: '包邮吗',
                      improvedAnswer: '亲，全国大部地区包邮，偏远地区以小黄车为准',
                      reason: '更准确',
                    },
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const result = await analyzeScriptsWithLlm({
      records: [],
      state,
      scope: 'both',
      createdBy: 'admin',
    });

    expect(result.buyerPainPoints).toHaveLength(1);
    expect(result.buyerPainPoints[0].topic).toBe('尺寸');
    expect(result.suggestedFaqs).toHaveLength(1);
    expect(result.suggestedFaqs[0].question).toBe('衣帽架多宽');
    expect(result.suggestedWarmups).toHaveLength(1);
    expect(result.suggestedWarmups[0].text).toBe('玄关放得下吗');
    expect(result.improvedReplies).toHaveLength(1);
    expect(result.improvedReplies[0].question).toBe('包邮吗');
  });
});

describe('analyzeScriptsWithLlm failover and retry capping', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('caps per-channel attempts and fails over immediately on non-retryable 4xx', async () => {
    const state = createDefaultStateBundle();
    state.llmConfig.baseUrl = 'https://primary.example.com/v1';
    state.llmConfig.model = 'primary-model';
    state.llmConfig.apiKey = 'sk-primary-123456';
    state.llmConfig.retryCount = 5;
    state.llmConfig.retryDelayMs = 0;
    state.llmConfig.fallbackEnabled = true;
    state.llmConfig.fallbackProfileId = 'profile_siliconflow';
    state.llmProfiles = state.llmProfiles.map((p) =>
      p.id === 'profile_siliconflow'
        ? {
            ...p,
            baseUrl: 'https://fallback.example.com/v1',
            model: 'fallback-model',
            apiKey: 'sk-fallback-123456',
          }
        : p,
    );

    const calledUrls: string[] = [];
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calledUrls.push(url);
      if (url.includes('primary.example.com')) {
        return new Response(JSON.stringify({ error: { message: 'bad request' } }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  summary: '兜底通道分析成功',
                  buyerPainPoints: [{ topic: '包邮', insight: '关心偏远运费', evidence: ['包邮吗'] }],
                  suggestedFaqs: [],
                  suggestedWarmups: [],
                  improvedReplies: [],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const progressUpdates: Array<{ progress: number; stage: string }> = [];
    const result = await analyzeScriptsWithLlm({
      records: [],
      state,
      scope: 'both',
      createdBy: 'admin',
      onProgress: (progress, stage) => progressUpdates.push({ progress, stage }),
    });

    expect(result.model).toBe('fallback-model');
    expect(result.summary).toBe('兜底通道分析成功');
    // 400 from primary should skip remaining primary retries and hit fallback directly (2 calls total instead of 12)
    expect(calledUrls).toHaveLength(2);
    expect(calledUrls[0]).toContain('primary.example.com');
    expect(calledUrls[1]).toContain('fallback.example.com');
    for (let i = 1; i < progressUpdates.length; i += 1) {
      expect(progressUpdates[i].progress).toBeGreaterThanOrEqual(progressUpdates[i - 1].progress);
    }
  });
});
