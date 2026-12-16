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
