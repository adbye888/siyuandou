import { describe, expect, it } from 'vitest';
import {
  ALL_BUNDLE_SECTION_KEYS,
  APP_BRAND_NAME,
  APP_FULL_TITLE,
  APP_VERSION_TAG,
  BUILTIN_STORE_PRESETS,
  BUYER_WARMUP_PERSPECTIVE_RULE,
  analyzeLiveProducts,
  analyzeStoreKnowledgeHealth,
  applyBuiltinWarmupsOnlyToState,
  applyConfigBundleImport,
  applyStoreToState,
  buildChatCompletionBody,
  buildChatCompletionUrl,
  buildDailyDigestWebhookPayload,
  buildLiveTimelineAnalytics,
  buildLlmHeaders,
  buildModeratorMessages,
  buildTopicRecordFromComment,
  buildWarmupMessages,
  classifyAnchorMessageRole,
  classifyFillActionType,
  classifyTopics,
  computeOperatorKpi,
  computeOrderDeltas,
  computePromptPrefixSignature,
  convertLiveProductToKnowledgeItem,
  copyStoreLibraryBetweenStores,
  createDefaultLlmConfig,
  createDefaultStateBundle,
  createStoreProfile,
  createWarmupFromQuestion,
  dedupeTopicRecords,
  detectHostVoiceWarmupReason,
  detectQuestion,
  detectWebhookPlatform,
  estimateStorePromptTokens,
  evaluateCommentFilter,
  exportConfigBundle,
  exportFaqsToCsv,
  exportOperatorEventsToCsv,
  exportOperatorKpiToCsv,
  exportTopicsToCsv,
  exportTopicsToMarkdown,
  extractCachedPromptTokens,
  extractCompletionResponse,
  extractMentionedLinkNumbers,
  extractUserContext,
  filterRepliesByForbiddenPhrases,
  filterWarmupsByBuyerPerspective,
  findForbiddenPhraseHits,
  formatDateKey,
  formatEmptyCompletionDiagnostic,
  getWarmupGroups,
  hasQuestionIntentTag,
  hasSimilarWarmup,
  inferStoreAnchorRecords,
  isStaffOrAutoReplyRecord,
  isTrivialAckComment,
  KNOWN_BUYER_TAG_LABELS,
  matchFaqs,
  matchStoreForRoom,
  aggregateTopicInsights,
  buildDailyDigestReport,
  detectWarmupAccountNicknameFromMessage,
  evaluateWarmupCandidateEligibility,
  extractContextualQaExchanges,
  migrateLegacyBuiltinWarmupsInState,
  normalizeBuyerTags,
  sanitizeWarmupAccountNicknames,
  normalizeForbiddenPhrases,
  normalizeStateBundle,
  parseChineseAmountYuan,
  parseChineseDurationSec,
  parseConfigBundle,
  parseDraftReplies,
  parseFaqCsv,
  parseFaqText,
  parseOpenAiCompletionContent,
  parseSseStream,
  parseWarmupText,
  pickWarmupSuggestions,
  previewConfigBundleImport,
  renderPromptTemplate,
  selectRelevantProductsForComment,
  stripThinkTags,
  summarizeLlmMetrics,
  summarizePauseSamples,
  summarizeTopics,
  type CloudTopicRecord,
  type OperatorActionEvent,
} from '../index.js';

describe('matcher & question detection', () => {
  it('detects real Douyin livestream questions and ignores non-questions', () => {
    expect(detectQuestion('有金色的杆吗')).toBe(true);
    expect(detectQuestion('灰色看看')).toBe(true);
    expect(detectQuestion('是橡胶吗')).toBe(true);
    expect(detectQuestion('承重多少斤？')).toBe(true);
    expect(detectQuestion('666')).toBe(false);
    expect(detectQuestion('路过支持一下')).toBe(false);
  });

  it('classifies topics and matches default luxury FAQs accurately', () => {
    const state = createDefaultStateBundle();
    const goldMatches = matchFaqs('有金色的杆吗', state.faqs);
    expect(goldMatches.length).toBeGreaterThan(0);
    expect(goldMatches[0].faq.id).toBe('faq_color');
    expect(classifyTopics('有金色的杆吗', goldMatches[0].faq.category)).toContain('风格搭配');

    const rubberMatches = matchFaqs('是橡胶吗', state.faqs);
    expect(rubberMatches.length).toBeGreaterThan(0);
    expect(rubberMatches[0].faq.id).toBe('faq_leather');
    expect(classifyTopics('是橡胶吗')).toContain('材质工艺');

    const valueMatches = matchFaqs('为什么卖一千多跟一百多的区别', state.faqs);
    expect(valueMatches[0].faq.id).toBe('faq_value');

    const plateMatches = matchFaqs('电镀的会掉色氧化吗', state.faqs);
    expect(plateMatches[0].faq.id).toBe('faq_electroplate');

    const floorMatches = matchFaqs('岩板底座会刮花木地板吗', state.faqs);
    expect(floorMatches[0].faq.id).toBe('faq_floor');

    const coatMatches = matchFaqs('挂长款大衣拖地吗', state.faqs);
    expect(coatMatches[0].faq.id).toBe('faq_long_coat');
  });

  it('rotates warmup suggestions without repeating recently used items', () => {
    const state = createDefaultStateBundle();
    const first = pickWarmupSuggestions(state.warmups, state.faqs, [], 2);
    expect(first).toHaveLength(2);

    const second = pickWarmupSuggestions(
      state.warmups,
      state.faqs,
      first.map((x) => x.text),
      2,
    );
    expect(second).toHaveLength(2);
    expect(second[0].text).not.toBe(first[0].text);
    expect(second[1].text).not.toBe(first[1].text);
  });
});

describe('import/export & topic summary', () => {
  it('parses CSV with quotes/BOM and round-trips with UTF-8 BOM', () => {
    const state = createDefaultStateBundle();
    const csv = exportFaqsToCsv(state.faqs.slice(0, 2));
    expect(csv.startsWith('\uFEFF')).toBe(true);

    const imported = parseFaqCsv(csv);
    expect(imported).toHaveLength(2);
    expect(imported[0].category).toBe(state.faqs[0].category);
    expect(imported[0].keywords).toEqual(state.faqs[0].keywords);
    expect(imported[0].answer).toBe(state.faqs[0].answer);
  });

  it('parses pipe, tab, and Q/A formatted FAQ text and warmup lines', () => {
    const pipeFaqs = parseFaqText('材质 | 是什么材质 | 材质,合金 | 电镀合金不生锈');
    expect(pipeFaqs).toHaveLength(1);
    expect(pipeFaqs[0].category).toBe('材质');
    expect(pipeFaqs[0].keywords).toEqual(['材质', '合金']);

    const tabFaqs = parseFaqText('颜色\t有金色吗\t金色|香槟\t有香槟金色可选');
    expect(tabFaqs).toHaveLength(1);
    expect(tabFaqs[0].keywords).toEqual(['金色', '香槟']);

    const qaFaqs = parseFaqText('Q: 包邮吗？\nA: 全国大部分地区包邮\n\nQ: 怎么安装？\nA: 配说明书');
    expect(qaFaqs).toHaveLength(2);
    expect(qaFaqs[1].answer).toBe('配说明书');

    const warmups = parseWarmupText('尺寸 | 60cm和80cm怎么选？\n能展示一下底盘吗？');
    expect(warmups).toHaveLength(2);
    expect(warmups[0].category).toBe('尺寸');
    expect(warmups[1].category).toBe('暖场引导');
  });

  it('summarizes topics and exports CSV (with BOM) and Markdown reports', () => {
    const state = createDefaultStateBundle();
    const now = new Date('2026-12-15T21:15:00+08:00').getTime();

    const r1 = buildTopicRecordFromComment(
      {
        id: 'c1',
        roomId: '527623221862',
        roomTitle: '测试直播间',
        author: '晗*****',
        text: '有金色的杆吗',
        isAnchor: false,
        isSystem: false,
        isQuestion: true,
        topics: ['颜色外观'],
        timestamp: now,
      },
      matchFaqs('有金色的杆吗', state.faqs),
    );
    r1.filledText = state.faqs[0].answer;
    r1.filledAt = now + 2000;

    const r2 = buildTopicRecordFromComment(
      {
        id: 'c2',
        roomId: '527623221862',
        roomTitle: '测试直播间',
        author: '李*****',
        text: '底盘轮子可以拆吗？',
        isAnchor: false,
        isSystem: false,
        isQuestion: true,
        topics: ['安装使用'],
        timestamp: now + 5000,
      },
      [],
    );

    const r3 = buildTopicRecordFromComment(
      {
        id: 'c3',
        roomId: '527623221862',
        roomTitle: '测试直播间',
        author: '王*****',
        text: '底盘轮子可以拆吗？',
        isAnchor: false,
        isSystem: false,
        isQuestion: true,
        topics: ['安装使用'],
        timestamp: now + 9000,
      },
      [],
    );

    const summary = summarizeTopics([r1, r2, r3], '2026-12-15');
    expect(summary.totalMessages).toBe(3);
    expect(summary.questionCount).toBe(3);
    expect(summary.faqHitCount).toBe(1);
    expect(summary.unmatchedQuestionCount).toBe(2);
    expect(summary.filledCount).toBe(1);
    expect(summary.topUnmatchedQuestions[0].text).toBe('底盘轮子可以拆吗？');
    expect(summary.topUnmatchedQuestions[0].count).toBe(2);

    const csv = exportTopicsToCsv([r1, r2, r3]);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('时间,直播间,昵称,弹幕内容,是否提问,识别话题,命中FAQ,AI起草,已填入回复');
    expect(csv).toContain('有金色的杆吗');

    const md = exportTopicsToMarkdown([r1, r2, r3], summary);
    expect(md).toContain('# 直播间观众话题分析报告（2026-12-15）');
    expect(md).toContain('底盘轮子可以拆吗？');
    expect(md).toContain('33%');
  });
});

describe('LLM headers, presets, and prompt builders', () => {
  it('builds OpenCode Go headers, separates forbidden headers for MV3 DNR, and redacts API key', () => {
    const cfg = createDefaultLlmConfig('opencode-go');
    cfg.apiKey = 'opencode_live_1234567890abcd';
    cfg.customHeaders = [
      { id: 'h1', name: 'X-Custom-Client', value: 'studio-v1', enabled: true },
      { id: 'h2', name: 'X-Disabled', value: 'ignored', enabled: false },
      { id: 'h3', name: 'Referer', value: 'https://opencode.ai', enabled: true },
    ];

    expect(buildChatCompletionUrl(cfg)).toBe('https://opencode.ai/zen/go/v1/chat/completions');

    const built = buildLlmHeaders(cfg);
    expect(built.allHeaders['Authorization']).toBe('Bearer opencode_live_1234567890abcd');
    expect(built.allHeaders['x-opencode-session']).toBe(cfg.sessionId);
    expect(built.allHeaders['User-Agent']).toBe('douyin-live-assistant/1.0.0');
    expect(built.allHeaders['X-Custom-Client']).toBe('studio-v1');
    expect(built.allHeaders['X-Disabled']).toBeUndefined();

    // Forbidden browser headers moved out of fetchHeaders
    expect(built.fetchHeaders['User-Agent']).toBeUndefined();
    expect(built.fetchHeaders['Referer']).toBeUndefined();
    expect(built.forbiddenHeaders['User-Agent']).toBe('douyin-live-assistant/1.0.0');
    expect(built.forbiddenHeaders['Referer']).toBe('https://opencode.ai');

    // Redaction masks token tail
    expect(built.redactedHeaders['Authorization']).toBe('Bearer ****abcd');
  });

  it('constructs moderator & warmup prompts and parses JSON/text replies cleanly', () => {
    const state = createDefaultStateBundle();
    const msg = buildModeratorMessages(
      { author: 'k*****', text: '有金色的杆吗', topics: ['颜色外观'] },
      state.faqs,
      state.products,
      state.llmConfig,
    );
    expect(msg).toHaveLength(2);
    expect(msg[1].content).toContain('2号链接');
    expect(msg[1].content).toContain('有金色的杆吗');

    const warmupMsg = buildWarmupMessages(
      state.products,
      state.faqs,
      ['已用暖场1'],
      ['颜色外观', '承重耐用'],
      state.llmConfig,
    );
    expect(warmupMsg[1].content).toContain('已用暖场1');
    expect(warmupMsg[1].content).toContain('颜色外观、承重耐用');

    const jsonReplies = parseDraftReplies('```json\n{"replies": ["亲，这款有香槟金哦~", "2号链接可选颜色"]}\n```', 45);
    expect(jsonReplies).toEqual(['亲，这款有香槟金哦~', '2号链接可选颜色']);

    const openAiText = parseOpenAiCompletionContent({
      choices: [{ message: { content: '1. 请看2号链接\n2. 金色现货可拍' } }],
    });
    expect(parseDraftReplies(openAiText, 45)).toEqual(['请看2号链接', '金色现货可拍']);
  });

  it('extracts chronological same-user context and injects it into moderator prompts', () => {
    const state = createDefaultStateBundle();
    const baseTs = 1_700_000_000_000;
    const history = [
      { id: 'c0', author: '林*****', authorKey: 'uid:lin', text: '半小时前的问题', timestamp: baseTs - 30 * 60_000 },
      { id: 'c1', author: '林*****', authorKey: 'uid:lin', text: '2号链接有香槟金吗？', timestamp: baseTs - 40_000, filledText: '亲，有拉丝香槟金哦~' },
      { id: 'c2', author: '其他***', authorKey: 'uid:other', text: '多少钱', timestamp: baseTs - 20_000 },
      { id: 'c3', author: '林*****', authorKey: 'uid:lin', text: '能挂冬天长款大衣吗？', timestamp: baseTs - 10_000 },
      { id: 'c4', author: '林*****', authorKey: 'uid:lin', text: '会刮花实木地板吗', timestamp: baseTs },
      { id: 'c5', author: '观众', text: '匿名发言', timestamp: baseTs - 5_000 },
    ];

    const ctx = extractUserContext(history[4], history, 5, 15 * 60_000);
    expect(ctx).toHaveLength(2);
    expect(ctx[0].text).toBe('2号链接有香槟金吗？');
    expect(ctx[0].reply).toBe('亲，有拉丝香槟金哦~');
    expect(ctx[1].text).toBe('能挂冬天长款大衣吗？');

    expect(extractUserContext(history[5], history)).toEqual([]);

    const duplicateMaskHistory = [
      { id: 'm1', author: '林*****', authorKey: 'uid:a', text: 'A 的问题', timestamp: baseTs - 30_000 },
      { id: 'm2', author: '林*****', authorKey: 'uid:b', text: 'B 的问题', timestamp: baseTs - 20_000 },
      { id: 'm3', author: '林*****', authorKey: 'uid:a', text: 'A 继续追问', timestamp: baseTs - 10_000 },
    ];
    const duplicateMaskCtx = extractUserContext(duplicateMaskHistory[2], duplicateMaskHistory);
    expect(duplicateMaskCtx.map((turn) => turn.text)).toEqual(['A 的问题']);

    // Masked names without stable identity keys must not be merged.
    expect(
      extractUserContext(
        { id: 'x2', author: '林*****', timestamp: baseTs },
        [{ id: 'x1', author: '林*****', text: '另一个人', timestamp: baseTs - 1000 }],
      ),
    ).toEqual([]);

    expect(
      extractUserContext(
        { id: 'y2', author: '普通昵称', timestamp: baseTs },
        [{ id: 'y1', author: '普通昵称', text: '未脱敏同一昵称', timestamp: baseTs - 1000 }],
      ),
    ).toHaveLength(1);

    const promptMsgs = buildModeratorMessages(
      { author: '林*****', text: '会刮花实木地板吗', topics: ['环保细节'] },
      state.faqs,
      state.products,
      state.llmConfig,
      ctx,
    );
    expect(promptMsgs[0].content).toContain('【店铺标准FAQ话术库（固定前缀缓存）】');
    expect(promptMsgs[1].content).toContain('【该观众近期上下文对话】');
    expect(promptMsgs[1].content).toContain('2号链接有香槟金吗？');
    expect(promptMsgs[1].content).toContain('场控已答：亲，有拉丝香槟金哦~');

    const legacyPromptMsgs = buildModeratorMessages(
      { author: '林*****', text: '会刮花实木地板吗', topics: ['环保细节'] },
      state.faqs,
      state.products,
      { ...state.llmConfig, promptCacheOptimized: false },
      ctx,
    );
    expect(legacyPromptMsgs[1].content).toContain('【优先参考FAQ话术】');
  });

  it('builds provider-specific thinking bodies and enlarged max_tokens safely', () => {
    const msgs = [{ role: 'user' as const, content: '请回复OK' }];

    // OpenCode Go with thinking disabled
    const ocOff = buildChatCompletionBody('test', createDefaultLlmConfig('opencode-go'), msgs, { stream: false });
    expect(ocOff.reasoning_effort).toBe('none');
    expect(ocOff.thinking).toEqual({ type: 'disabled' });
    expect(ocOff.max_tokens).toBeGreaterThanOrEqual(128);
    expect(ocOff.stream).toBe(false);

    // OpenCode Go with thinking enabled
    const ocOn = buildChatCompletionBody(
      'draft',
      { ...createDefaultLlmConfig('opencode-go'), thinkingEnabled: true, thinkingBudget: 1500, reasoningEffort: 'high' },
      msgs,
      { stream: true },
    );
    expect(ocOn.reasoning_effort).toBe('high');
    expect(ocOn.thinking).toEqual({ type: 'enabled' });
    expect(ocOn.max_tokens).toBeGreaterThanOrEqual(2048);
    expect(ocOn.stream).toBe(true);
    expect(ocOn.stream_options).toEqual({ include_usage: true });

    // DeepSeek official
    const dsOff = buildChatCompletionBody('draft', createDefaultLlmConfig('deepseek'), msgs, { stream: false });
    expect(dsOff.thinking).toEqual({ type: 'disabled' });
    expect(dsOff.enable_thinking).toBeUndefined();

    // SiliconFlow
    const sfOn = buildChatCompletionBody(
      'draft',
      { ...createDefaultLlmConfig('siliconflow'), thinkingEnabled: true, thinkingBudget: 2048 },
      msgs,
      { stream: true },
    );
    expect(sfOn.enable_thinking).toBe(true);
    expect(sfOn.thinking_budget).toBe(2048);
  });

  it('strips leaked think tags and diagnoses reasoning exhaustion cleanly', () => {
    const stripped = stripThinkTags('<think>内部推理过程</think>\n{"replies":["亲，2号链接有现货"]}');
    expect(stripped.extractedThinking).toBe('内部推理过程');
    expect(stripped.content).toBe('{"replies":["亲，2号链接有现货"]}');

    const unclosed = stripThinkTags('<think>被max_tokens截断了');
    expect(unclosed.content).toBe('');
    expect(unclosed.extractedThinking).toBe('被max_tokens截断了');

    const extracted = extractCompletionResponse({
      choices: [
        {
          finish_reason: 'length',
          message: { content: '', reasoning_content: '一直在分析岩板材质和快递细节...' },
        },
      ],
    });
    expect(extracted.content).toBe('');
    expect(extracted.reasoning).toContain('岩板材质');
    const err = formatEmptyCompletionDiagnostic(extracted, true);
    expect(err).toContain('深度思考');
    expect(err).toContain('finish_reason=length');
  });

  it('renders customizable prompt templates with variable toggles and structured product/docs', () => {
    const state = createDefaultStateBundle();
    const disabledDocsCfg = {
      ...state.llmConfig,
      promptVariables: ['audience_name', 'audience_message', 'product_catalog'] as typeof state.llmConfig.promptVariables,
    };
    const rendered = renderPromptTemplate(
      '观众={{audience_name}}; 问={{audience_message}}; 参数={{product_catalog}}; 资料={{knowledge_docs}}',
      {
        audience_name: '阿杰',
        audience_message: '哪里发货',
        product_catalog: '2号链接-顺丰',
        knowledge_docs: '应被过滤',
      },
      disabledDocsCfg.promptVariables,
    );
    expect(rendered).toContain('阿杰');
    expect(rendered).toContain('2号链接-顺丰');
    expect(rendered).not.toContain('应被过滤');

    const fullMsgs = buildModeratorMessages(
      { author: '阿杰', text: '发什么快递，从哪里发货？', topics: ['物流发货'] },
      state.faqs,
      state.products,
      state.llmConfig,
      [],
      state.knowledgeDocs,
    );
    expect(fullMsgs[1].content).toContain('大件家具专运物流');
    expect(fullMsgs[0].content).toContain('发货时效、快递承运与破损保障');

    const legacyFullMsgs = buildModeratorMessages(
      { author: '阿杰', text: '发什么快递，从哪里发货？', topics: ['物流发货'] },
      state.faqs,
      state.products,
      { ...state.llmConfig, promptCacheOptimized: false },
      [],
      state.knowledgeDocs,
    );
    expect(legacyFullMsgs[1].content).toContain('发货时效、快递承运与破损保障');
  });

  it('summarizes LLM performance telemetry and migrates v1 state losslessly', () => {
    const metrics = summarizeLlmMetrics([
      {
        id: '1',
        timestamp: 1000,
        kind: 'draft',
        model: 'deepseek-v4.1-flash',
        url: 'https://opencode.ai/zen/go/v1/chat/completions',
        status: 200,
        ok: true,
        latencyMs: 1200,
        ttftMs: 320,
        completionTokens: 60,
        tokensPerSec: 50,
        headerKeys: [],
        redactedHeaders: {},
      },
      {
        id: '2',
        timestamp: 2000,
        kind: 'test',
        model: 'deepseek-chat',
        url: 'https://api.deepseek.com/v1/chat/completions',
        status: 200,
        ok: true,
        latencyMs: 800,
        ttftMs: 280,
        completionTokens: 20,
        tokensPerSec: 25,
        headerKeys: [],
        redactedHeaders: {},
      },
      {
        id: '3',
        timestamp: 3000,
        kind: 'warmup',
        model: 'deepseek-v4.1-flash',
        url: 'https://opencode.ai/zen/go/v1/chat/completions',
        status: 500,
        ok: false,
        latencyMs: 500,
        headerKeys: [],
        redactedHeaders: {},
        error: 'upstream fail',
      },
    ]);
    expect(metrics.totalRequests).toBe(3);
    expect(metrics.successCount).toBe(2);
    expect(metrics.successRate).toBe(67);
    expect(metrics.avgTtftMs).toBe(300);
    expect(metrics.avgTokensPerSec).toBe(37.5);
    expect(metrics.totalCompletionTokens).toBe(80);
    expect(metrics.lastTtftMs).toBe(280);

    // v1 migration preserves existing API key and adds siliconflow + knowledgeDocs
    const migrated = normalizeStateBundle({
      schemaVersion: 1,
      llmConfig: {
        ...createDefaultLlmConfig('opencode-go'),
        apiKey: 'sk-existing-secret',
      },
    });
    expect(migrated.schemaVersion).toBe(4);
    expect(migrated.stores).toHaveLength(1);
    expect(migrated.activeStoreId).toBe('store_default');
    expect(migrated.filterConfig.blockRules.length).toBeGreaterThanOrEqual(8);
    expect(migrated.llmProfiles).toHaveLength(4);
    expect(migrated.llmProfiles.some((p) => p.preset === 'siliconflow')).toBe(true);
    expect(migrated.llmProfiles.find((p) => p.id === migrated.activeLlmProfileId)?.apiKey).toBe('sk-existing-secret');
    expect(migrated.knowledgeDocs.length).toBeGreaterThanOrEqual(3);
  });

  it('aggregates all topQuestions and converts high-frequency questions to deduplicated warmups', () => {
    const state = createDefaultStateBundle();
    const summary = summarizeTopics([
      {
        id: 't1',
        date: '2026-12-15',
        timestamp: 1000,
        roomId: 'r1',
        roomTitle: '直播间',
        author: 'A',
        text: '有香槟金色吗？',
        isQuestion: true,
        topics: ['风格搭配'],
        matchedFaqId: 'faq_color',
      },
      {
        id: 't2',
        date: '2026-12-15',
        timestamp: 2000,
        roomId: 'r1',
        roomTitle: '直播间',
        author: 'B',
        text: '有香槟金色吗',
        isQuestion: true,
        topics: ['风格搭配'],
        matchedFaqId: 'faq_color',
      },
      {
        id: 't3',
        date: '2026-12-15',
        timestamp: 3000,
        roomId: 'r1',
        roomTitle: '直播间',
        author: 'C',
        text: '轮子能拆下来吗？',
        isQuestion: true,
        topics: ['功能收纳'],
      },
    ]);

    expect(summary.topQuestions).toHaveLength(2);
    expect(summary.topQuestions[0].count).toBe(2);
    expect(summary.topQuestions[0].matchedFaqId).toBe('faq_color');
    expect(summary.topUnmatchedQuestions).toHaveLength(1);

    const warmupItem = createWarmupFromQuestion('有香槟金色吗？', ['风格搭配']);
    expect(warmupItem.category).toBe('风格搭配');
    expect(hasSimilarWarmup(state.warmups, warmupItem.text)).toBe(false);
    expect(hasSimilarWarmup([warmupItem, ...state.warmups], '有香槟金色吗')).toBe(true);
  });

  it('summarizes stream pause disconnect samples and computes safe keepalive interval', () => {
    const empty = summarizePauseSamples([]);
    expect(empty.sampleCount).toBe(0);
    expect(empty.recommendedPulseMinutes).toBe(4);

    const summary = summarizePauseSamples([
      {
        id: 'p3',
        timestamp: 3000,
        roomId: 'r1',
        roomTitle: '直播间',
        pausedDurationSec: 360,
        trigger: 'bottom-left-prompt',
        promptText: '继续播放',
        actionTaken: 'clicked',
      },
      {
        id: 'p2',
        timestamp: 2000,
        roomId: 'r1',
        roomTitle: '直播间',
        pausedDurationSec: 300,
        trigger: 'comment-stall',
        actionTaken: 'pulse',
      },
      {
        id: 'p_manual',
        timestamp: 1000,
        roomId: 'r1',
        roomTitle: '直播间',
        pausedDurationSec: 120,
        trigger: 'manual-pulse',
        actionTaken: 'pulse',
      },
    ]);
    expect(summary.sampleCount).toBe(2);
    expect(summary.minTimeoutSec).toBe(300);
    expect(summary.avgTimeoutSec).toBe(330);
    expect(summary.latestTimeoutSec).toBe(360);
    // Math.floor((300 * 0.75) / 60) = Math.floor(3.75) = 3 minutes
    expect(summary.recommendedPulseMinutes).toBe(3);

    const migrated = normalizeStateBundle({
      schemaVersion: 1,
      streamKeepaliveConfig: {
        ...createDefaultStateBundle().streamKeepaliveConfig,
        pulseIntervalMinutes: 3,
      },
    });
    expect(migrated.streamKeepaliveConfig.pulseIntervalMinutes).toBe(3);
    expect(migrated.streamKeepaliveConfig.promptKeywords).toContain('继续播放');
  });

  it('evaluates admin block rules (exact/broad/core) and length/word thresholds accurately', () => {
    expect(APP_FULL_TITLE).toBe(`${APP_BRAND_NAME} ${APP_VERSION_TAG}`);
    expect(APP_FULL_TITLE).toMatch(/^敬杰振林抖音直播中控辅助助手 v\d+\.\d+(\.\d+)?$/);
    const state = createDefaultStateBundle();
    const fc = state.filterConfig;

    // Default noise messages hidden in admin console and skipped by auto AI
    expect(
      evaluateCommentFilter(
        { author: 'A', text: '扣 1', isAnchor: false, isSystem: false, isQuestion: true },
        fc,
      ).visibleInAdmin,
    ).toBe(false);
    expect(
      evaluateCommentFilter(
        { author: 'B', text: '我刚已拍啦', isAnchor: false, isSystem: false, isQuestion: false },
        fc,
      ).visibleInAdmin,
    ).toBe(false);
    expect(
      evaluateCommentFilter(
        { author: 'C', text: '1', isAnchor: false, isSystem: false, isQuestion: false },
        fc,
      ).visibleInAdmin,
    ).toBe(false);

    // Substantive question containing core term must remain visible & auto-AI eligible
    const substantive = evaluateCommentFilter(
      { author: 'D', text: '已拍，请问发什么快递从哪里发货？', isAnchor: false, isSystem: false, isQuestion: true },
      fc,
    );
    expect(substantive.visibleInAdmin).toBe(true);
    expect(substantive.eligibleForAutoAi).toBe(true);

    // Broad & multi-core rules + minDisplayWords / minAiDraftChars gating
    const customFc = {
      ...fc,
      minDisplayChars: 4,
      minAiDraftChars: 8,
      minAiDraftWords: 3,
      blockRules: [
        { id: 'r1', pattern: '加群', mode: 'broad' as const, enabled: true },
        { id: 'r2', pattern: '已拍+催单', mode: 'core' as const, enabled: true },
        { id: 'r3', pattern: '在吗', mode: 'exact' as const, enabled: true },
      ],
    };
    expect(
      evaluateCommentFilter(
        { author: 'E', text: '主播怎么加群啊', isAnchor: false, isSystem: false, isQuestion: true },
        customFc,
      ).visibleInAdmin,
    ).toBe(false);
    expect(
      evaluateCommentFilter(
        { author: 'F', text: '催单，我已拍好几天', isAnchor: false, isSystem: false, isQuestion: true },
        customFc,
      ).visibleInAdmin,
    ).toBe(false);
    const shortQ = evaluateCommentFilter(
      { author: 'G', text: '有金色吗', isAnchor: false, isSystem: false, isQuestion: true },
      customFc,
    );
    expect(shortQ.visibleInAdmin).toBe(true);
    expect(shortQ.charCount).toBe(4);
    expect(shortQ.eligibleForAutoAi).toBe(false);
  });

  it('matches Douyin live rooms to stores by priority and isolates store data while sharing API keys', () => {
    const base = createDefaultStateBundle();
    base.llmProfiles[0].apiKey = 'sk-shared-key';
    base.llmConfig.apiKey = 'sk-shared-key';

    const storeA = createStoreProfile({
      id: 'store_a',
      name: '轻奢家居旗舰店',
      matchRules: { roomIds: ['10001'], titleKeywords: ['蕉舍', '衣帽架'], urlPatterns: [] },
      cloneFrom: base,
    });
    const storeB = createStoreProfile({
      id: 'store_b',
      name: '实木客厅专营店',
      matchRules: { roomIds: ['20002'], titleKeywords: ['客厅家具'], urlPatterns: ['living-room'] },
      cloneFrom: base,
    });
    storeB.faqs = [
      {
        id: 'faq_b1',
        category: '茶几',
        question: '大理石茶几承重多少？',
        keywords: ['茶几'],
        answer: '亲，客厅茶几承重 120kg 以上~',
        enabled: true,
      },
    ];
    storeB.llmOverride.systemPrompt = '你是客厅实木家具店场控助手';

    const multiState = {
      ...base,
      stores: [storeA, storeB],
      activeStoreId: 'store_a',
    };

    // Room ID beats title keyword
    const byId = matchStoreForRoom(multiState.stores, {
      roomId: '20002',
      roomTitle: '蕉舍轻奢衣帽架',
      url: 'https://live.douyin.com/20002',
    });
    expect(byId?.store.id).toBe('store_b');
    expect(byId?.matchedBy).toBe('roomId');

    const byTitle = matchStoreForRoom(multiState.stores, {
      roomId: '99999',
      roomTitle: '蕉舍严选家居店的抖音直播间',
      url: 'https://live.douyin.com/99999',
    });
    expect(byTitle?.store.id).toBe('store_a');
    expect(byTitle?.matchedBy).toBe('titleKeyword');

    // Switching store isolates FAQs/prompt while retaining shared API Key
    const switchedToB = applyStoreToState(multiState, 'store_b');
    expect(switchedToB.activeStoreId).toBe('store_b');
    expect(switchedToB.faqs).toHaveLength(1);
    expect(switchedToB.faqs[0].id).toBe('faq_b1');
    expect(switchedToB.llmConfig.systemPrompt).toBe('你是客厅实木家具店场控助手');
    expect(switchedToB.llmProfiles[0].apiKey).toBe('sk-shared-key');

    // Modify store B and switch back to A -> A retains original FAQs & B keeps modification
    switchedToB.warmups = [];
    const backToA = applyStoreToState(switchedToB, 'store_a');
    expect(backToA.activeStoreId).toBe('store_a');
    expect(backToA.faqs.length).toBeGreaterThan(5);
    expect(backToA.stores.find((s) => s.id === 'store_b')?.warmups).toEqual([]);
  });

  it('copies store library sections with fresh ids and deduplicates appended content', () => {
    const base = createDefaultStateBundle();
    const storeA = createStoreProfile({
      id: 'store_a',
      name: 'A 店',
      cloneFrom: base,
    });
    const storeB = createStoreProfile({
      id: 'store_b',
      name: 'B 店',
      cloneFrom: base,
    });
    storeB.faqs = [
      {
        id: 'faq_b1',
        category: '材质',
        question: 'B 店专属问题？',
        keywords: ['专属'],
        answer: 'B 店专属答复',
        enabled: true,
      },
    ];
    storeB.warmups = [
      {
        id: 'warmup_b1',
        category: '暖场',
        text: 'B 店专属暖场问题',
        enabled: true,
      },
    ];
    const state = {
      ...base,
      stores: [storeA, storeB],
      activeStoreId: 'store_a',
      faqs: storeA.faqs,
      warmups: storeA.warmups,
    };

    const firstCopy = copyStoreLibraryBetweenStores(state, {
      sourceStoreId: 'store_b',
      targetStoreId: 'store_a',
      sections: ['faqs', 'warmups'],
      mode: 'append',
    });
    expect(firstCopy.copied.faqs).toBe(1);
    expect(firstCopy.copied.warmups).toBe(1);
    expect(firstCopy.nextState.faqs.some((faq) => faq.question === 'B 店专属问题？')).toBe(true);
    expect(firstCopy.nextState.faqs.find((faq) => faq.question === 'B 店专属问题？')?.id).not.toBe(
      'faq_b1',
    );
    expect(
      firstCopy.nextState.stores
        .find((store) => store.id === 'store_a')
        ?.faqs.some((faq) => faq.question === 'B 店专属问题？'),
    ).toBe(true);

    const secondCopy = copyStoreLibraryBetweenStores(firstCopy.nextState, {
      sourceStoreId: 'store_b',
      targetStoreId: 'store_a',
      sections: ['faqs', 'warmups'],
      mode: 'append',
    });
    expect(secondCopy.copied.faqs).toBe(0);
    expect(secondCopy.skipped.faqs).toBe(1);
    expect(secondCopy.copied.warmups).toBe(0);
    expect(secondCopy.skipped.warmups).toBe(1);

    const activeToInactive = copyStoreLibraryBetweenStores(firstCopy.nextState, {
      sourceStoreId: 'store_a',
      targetStoreId: 'store_b',
      sections: ['faqs'],
      mode: 'append',
    });
    expect(activeToInactive.copied.faqs).toBeGreaterThan(0);
    expect(
      activeToInactive.nextState.stores
        .find((store) => store.id === 'store_b')
        ?.faqs.some((faq) => faq.question.includes('为什么卖几百到一千多')),
    ).toBe(true);
    expect(activeToInactive.nextState.faqs).toBe(firstCopy.nextState.faqs);
  });

  it('exports partial/full bundles safely and supports incremental merge and selective overwrite', () => {
    const source = createDefaultStateBundle();
    source.llmProfiles[0].apiKey = 'sk-source-secret';
    source.llmConfig.apiKey = 'sk-source-secret';
    source.knowledgeDocs = [
      {
        id: 'doc_new',
        category: '物流',
        title: '新疆西藏发货规则',
        tags: ['偏远', '快递'],
        content: '偏远地区发顺丰航空专线，时效 4-5 天。',
        enabled: true,
      },
      ...source.knowledgeDocs,
    ];
    source.llmConfig.systemPrompt = '远程共享统一提示词模板';

    // Redacted partial export (knowledgeDocs + llmPrompts + llmProviders)
    const redactedBundle = exportConfigBundle(source, {
      sections: ['knowledgeDocs', 'llmPrompts', 'llmProviders'],
      includeApiKeys: false,
      exportedBy: '老板',
    });
    expect(redactedBundle.includeApiKeys).toBe(false);
    expect(redactedBundle.data.llmProviders?.llmProfiles[0].apiKey).toBe('');
    expect(redactedBundle.data.faqs).toBeUndefined();

    const parsed = parseConfigBundle(JSON.stringify(redactedBundle));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const target = createDefaultStateBundle();
    target.llmProfiles[0].apiKey = 'sk-local-keep';
    target.llmConfig.apiKey = 'sk-local-keep';
    const origFaqCount = target.faqs.length;
    target.knowledgeDocs = [
      {
        id: 'doc_local_only',
        category: '本地笔记',
        title: '主播口播注意事项',
        tags: [],
        content: '不要念错颜色名字',
        enabled: true,
      },
    ];

    const preview = previewConfigBundleImport(target, parsed.bundle, { mode: 'merge' });
    expect(preview.previews.find((p) => p.section === 'knowledgeDocs')?.addedCount).toBeGreaterThanOrEqual(4);

    // Merge preserves existing local-only docs, preserves local API key, and updates prompts
    const merged = applyConfigBundleImport(target, parsed.bundle, {
      mode: 'merge',
      preserveLocalApiKeys: true,
    });
    expect(merged.nextState.knowledgeDocs.some((d) => d.id === 'doc_local_only')).toBe(true);
    expect(merged.nextState.knowledgeDocs.some((d) => d.title === '新疆西藏发货规则')).toBe(true);
    expect(merged.nextState.llmProfiles[0].apiKey).toBe('sk-local-keep');
    expect(merged.nextState.llmConfig.apiKey).toBe('sk-local-keep');
    expect(merged.nextState.llmConfig.systemPrompt).toBe('远程共享统一提示词模板');

    // Overwrite on knowledgeDocs only replaces knowledgeDocs without touching FAQs
    const overwritten = applyConfigBundleImport(target, parsed.bundle, {
      mode: 'overwrite',
      selectedSections: ['knowledgeDocs'],
    });
    expect(overwritten.nextState.knowledgeDocs.some((d) => d.id === 'doc_local_only')).toBe(false);
    expect(overwritten.nextState.faqs).toHaveLength(origFaqCount);
  });

  it('groups warmups cleanly and filters pickWarmupSuggestions by group', () => {
    const state = createDefaultStateBundle();
    const groups = getWarmupGroups(state.warmups);
    expect(groups.length).toBeGreaterThanOrEqual(5);
    const chosenGroup = groups[0].name;

    const picked = pickWarmupSuggestions(state.warmups, state.faqs, [], 5, chosenGroup);
    expect(picked.length).toBeGreaterThan(0);
    expect(picked.every((w) => w.category === chosenGroup)).toBe(true);
  });

  it('computes operator KPI metrics, detects slacking idle gaps, and exports BOM CSV', () => {
    expect(classifyFillActionType('warmup', undefined, 'warmup')).toBe('warmup_fill');
    expect(classifyFillActionType('ai', 'c1', 'admin')).toBe('reply_fill');

    const baseTs = new Date('2026-12-15T20:00:00+08:00').getTime();
    const events = [
      // Operator 1: active small Li (5 warmup, 6 replies in ~12 min)
      {
        id: 'e1',
        timestamp: baseTs,
        date: '2026-12-15',
        sessionId: 's_li',
        operatorId: 'emp_li',
        operatorName: '小李',
        roomId: '1001',
        roomTitle: '衣帽间专场',
        roleMode: 'warmup' as const,
        actionType: 'warmup_fill' as const,
        textPreview: '主播能展示一下岩板吗',
      },
      {
        id: 'e2',
        timestamp: baseTs + 2 * 60_000,
        date: '2026-12-15',
        sessionId: 's_li',
        operatorId: 'emp_li',
        operatorName: '小李',
        roomId: '1001',
        roomTitle: '衣帽间专场',
        roleMode: 'admin' as const,
        actionType: 'reply_fill' as const,
        responseLatencyMs: 6000,
        textPreview: '亲，发大件专运',
      },
      {
        id: 'e3',
        timestamp: baseTs + 4 * 60_000,
        date: '2026-12-15',
        sessionId: 's_li',
        operatorId: 'emp_li',
        operatorName: '小李',
        roomId: '1001',
        roomTitle: '衣帽间专场',
        roleMode: 'admin' as const,
        actionType: 'ai_draft' as const,
        textPreview: 'AI起草',
      },
      {
        id: 'e4',
        timestamp: baseTs + 6 * 60_000,
        date: '2026-12-15',
        sessionId: 's_li',
        operatorId: 'emp_li',
        operatorName: '小李',
        roomId: '1001',
        roomTitle: '衣帽间专场',
        roleMode: 'admin' as const,
        actionType: 'reply_fill' as const,
        responseLatencyMs: 4000,
        textPreview: '亲，总高178cm',
      },
      {
        id: 'e5',
        timestamp: baseTs + 8 * 60_000,
        date: '2026-12-15',
        sessionId: 's_li',
        operatorId: 'emp_li',
        operatorName: '小李',
        roomId: '1001',
        roomTitle: '衣帽间专场',
        roleMode: 'warmup' as const,
        actionType: 'warmup_fill' as const,
        textPreview: '看看香槟金色',
      },
      // Operator 2: slacking small Wang (online 18 minutes via heartbeats with 0 active ops)
      {
        id: 'w1',
        timestamp: baseTs,
        date: '2026-12-15',
        sessionId: 's_wang',
        operatorId: 'emp_wang',
        operatorName: '小王',
        roomId: '1002',
        roomTitle: '客厅家具',
        roleMode: 'admin' as const,
        actionType: 'heartbeat' as const,
      },
      {
        id: 'w2',
        timestamp: baseTs + 4 * 60_000,
        date: '2026-12-15',
        sessionId: 's_wang',
        operatorId: 'emp_wang',
        operatorName: '小王',
        roomId: '1002',
        roomTitle: '客厅家具',
        roleMode: 'admin' as const,
        actionType: 'heartbeat' as const,
      },
      {
        id: 'w3',
        timestamp: baseTs + 8 * 60_000,
        date: '2026-12-15',
        sessionId: 's_wang',
        operatorId: 'emp_wang',
        operatorName: '小王',
        roomId: '1002',
        roomTitle: '客厅家具',
        roleMode: 'admin' as const,
        actionType: 'heartbeat' as const,
      },
      {
        id: 'w4',
        timestamp: baseTs + 12 * 60_000,
        date: '2026-12-15',
        sessionId: 's_wang',
        operatorId: 'emp_wang',
        operatorName: '小王',
        roomId: '1002',
        roomTitle: '客厅家具',
        roleMode: 'admin' as const,
        actionType: 'heartbeat' as const,
      },
      {
        id: 'w5',
        timestamp: baseTs + 16 * 60_000,
        date: '2026-12-15',
        sessionId: 's_wang',
        operatorId: 'emp_wang',
        operatorName: '小王',
        roomId: '1002',
        roomTitle: '客厅家具',
        roleMode: 'admin' as const,
        actionType: 'heartbeat' as const,
      },
    ];

    const summary = computeOperatorKpi(events, { slackingIdleMinutes: 10, minOpsPerHour: 20 });
    expect(summary.totalOperators).toBe(2);
    expect(summary.totalOps).toBe(5);
    expect(summary.totalWarmups).toBe(2);
    expect(summary.totalReplies).toBe(2);
    expect(summary.totalAiAssists).toBe(1);
    expect(summary.avgResponseSec).toBe(5);
    expect(summary.slackingOperators).toBe(1);

    const liRow = summary.rows.find((r) => r.operatorId === 'emp_li')!;
    expect(liRow.status).toBe('excellent');
    expect(liRow.onlineMinutes).toBe(8);

    const wangRow = summary.rows.find((r) => r.operatorId === 'emp_wang')!;
    expect(wangRow.status).toBe('slacking');
    expect(wangRow.totalOps).toBe(0);
    expect(wangRow.onlineMinutes).toBe(16);
    expect(wangRow.maxIdleGapMinutes).toBe(16);

    const kpiCsv = exportOperatorKpiToCsv(summary);
    expect(kpiCsv.startsWith('\uFEFF')).toBe(true);
    expect(kpiCsv).toContain('小李');
    expect(kpiCsv).toContain('疑似偷懒');

    const evCsv = exportOperatorEventsToCsv(events);
    expect(evCsv.startsWith('\uFEFF')).toBe(true);
    expect(evCsv).toContain('亲，发大件专运');
  });

  it('normalizes 10 console buyer tags, injects hints into AI prompt, and analyzes live products & timeline', () => {
    expect(KNOWN_BUYER_TAG_LABELS).toHaveLength(10);
    expect(
      normalizeBuyerTags(['潜在新客', '主播', '自动回复', '待支付', '已购买', '待支付']),
    ).toEqual(['待支付', '已购买', '潜在新客']);
    expect(hasQuestionIntentTag(['已加购', '求讲解'])).toBe(true);
    expect(hasQuestionIntentTag(['已购买'])).toBe(false);

    const state = createDefaultStateBundle();
    const taggedMsg = buildModeratorMessages(
      {
        author: 'smile',
        text: '3号有现货吗',
        topics: ['尺寸规格'],
        userTags: ['待支付', '问询'],
      },
      state.faqs,
      state.products,
      state.llmConfig,
    );
    expect(taggedMsg[1].content).toContain('待支付');
    expect(taggedMsg[1].content).toContain('问询');

    expect(extractMentionedLinkNumbers('三号链接什么尺寸？不要拍1 2 4号，高度1.78米')).toEqual([
      3, 1, 2, 4,
    ]);
    expect(extractMentionedLinkNumbers('1.4米48小时发顺丰')).toEqual([]);

    const now = new Date('2026-12-16T20:05:00+08:00').getTime();
    const prevProds = [
      {
        linkIndex: 1,
        linkNo: '1号链接',
        productId: 'p1',
        title: '胡桃木衣帽架',
        thumbnailUrl: 'https://img/1.jpg',
        minPriceYuan: 980,
        payOrderGmvYuan: 4900,
        payOrderNum: 5,
        updatedAt: now - 60_000,
      },
      {
        linkIndex: 3,
        linkNo: '3号链接',
        productId: 'p3',
        title: '旋转全身镜衣帽架',
        thumbnailUrl: 'https://img/3.jpg',
        minPriceYuan: 1625,
        payOrderGmvYuan: 0,
        payOrderNum: 0,
        clickUcnt: 120,
        exposureUcnt: 600,
        updatedAt: now - 60_000,
      },
    ];
    const nextProds = [
      { ...prevProds[0], payOrderNum: 6, payOrderGmvYuan: 5880, updatedAt: now },
      prevProds[1],
    ];
    const delta = computeOrderDeltas(prevProds, nextProds);
    expect(delta.deltaOrders).toBe(1);
    expect(delta.deltaGmvYuan).toBe(980);
    expect(delta.newOrderLinks[0].linkNo).toBe('1号链接');

    const cloudProds = nextProds.map((p) => ({
      ...p,
      id: p.productId,
      date: '2026-12-16',
      roomId: 'r1',
      roomTitle: '敬杰家具旗舰店',
      syncedAt: now,
    }));
    const cloudTopics = [
      {
        id: 't1',
        date: '2026-12-16',
        timestamp: now - 120_000,
        roomId: 'r1',
        roomTitle: '敬杰家具旗舰店',
        author: '买家1',
        userTags: ['求讲解'],
        text: '看看3号链接转起来稳不稳',
        isQuestion: true,
        topics: ['功能收纳'],
        filledText: '1号和3号都很稳哦',
        operatorId: 'u1',
        operatorName: '小张',
      },
      {
        id: 't2',
        date: '2026-12-16',
        timestamp: now - 60_000,
        roomId: 'r1',
        roomTitle: '敬杰家具旗舰店',
        author: '买家2',
        text: '1号链接发什么快递，3号怎么买',
        isQuestion: true,
        topics: ['物流发货'],
        operatorId: 'u1',
        operatorName: '小张',
      },
    ];

    const summary = analyzeLiveProducts(cloudProds, cloudTopics, []);
    expect(summary.hotCount).toBe(1);
    expect(summary.potentialCount).toBe(1);
    expect(summary.items[1].heatLevel).toBe('potential');
    expect(summary.items[1].mentionCount).toBe(2);
    expect(summary.items[1].lookRequestCount).toBe(1);

    const preserved = convertLiveProductToKnowledgeItem(nextProds[0], {
      id: 'kb1',
      linkNo: '1号链接',
      name: '已有自定义名称',
      material: '北美黑胡桃实木',
      specs: '1.78米高',
      priceInfo: '到手980',
      shippingInfo: '顺丰包邮',
      sellingPoints: '稳固不晃',
      enabled: true,
    });
    expect(preserved.material).toBe('北美黑胡桃实木');
    expect(preserved.douyinProductId).toBe('p1');
    expect(preserved.thumbnailUrl).toBe('https://img/1.jpg');

    expect(parseChineseAmountYuan('¥2.96万')).toBe(29600);
    expect(parseChineseDurationSec('1分59秒')).toBe(119);

    const timeline = buildLiveTimelineAnalytics(
      [
        {
          id: 'm1',
          date: '2026-12-16',
          timestamp: now - 300_000,
          roomId: 'r1',
          roomTitle: '敬杰',
          granularity: 'cumulative',
          cumulativeGmvYuan: 26900,
          onlineUserCount: 38,
          watchPayRatePct: 0.7,
          uvValueYuan: 8.54,
          newFansCount: 51,
          avgWatchDurationSec: 119,
        },
        {
          id: 'm2',
          date: '2026-12-16',
          timestamp: now,
          roomId: 'r1',
          roomTitle: '敬杰',
          granularity: 'cumulative',
          cumulativeGmvYuan: 27880,
          onlineUserCount: 45,
          watchPayRatePct: 0.85,
          uvValueYuan: 9.2,
          newFansCount: 55,
          avgWatchDurationSec: 128,
          deltaOrders: delta.deltaOrders,
          deltaGmvYuan: delta.deltaGmvYuan,
          newOrderLinks: delta.newOrderLinks,
        },
      ],
      cloudTopics,
      { date: '2026-12-16', bucketMinutes: 30 },
    );
    expect(timeline.totalDeltaOrders).toBe(1);
    expect(timeline.totalDeltaGmvYuan).toBe(980);
    expect(timeline.orderSpikes).toHaveLength(1);
    expect(timeline.orderSpikes[0].nearbyCommentCount).toBe(2);
    expect(timeline.orderSpikes[0].nearbyRepliedCount).toBe(1);
    expect(timeline.peakGmvBucket?.deltaOrders).toBe(1);
    expect(timeline.peakConversionBucket?.avgWatchPayRatePct).toBeCloseTo(0.77, 2);
  });

  it('strictly filters staff/auto-reply mentions from live product mentions, dedupes cross-operator comments, correlates events, and enforces AI forbidden phrases', () => {
    const now = new Date('2026-12-16T21:10:00+08:00').getTime();

    expect(classifyAnchorMessageRole({ isAnchor: true, text: '@小王 亲看5号细节' })).toBe('targeted_reply');
    expect(classifyAnchorMessageRole({ isAnchor: true, text: '不要拍3号原价！拍1 2 4号' })).toBe('broadcast');
    expect(
      isStaffOrAutoReplyRecord({
        author: '我',
        text: '@买家A 亲，5号链接今天有补贴哦',
        isAnchor: false,
      }),
    ).toBe(true);
    expect(
      isStaffOrAutoReplyRecord({
        author: '自动回复我',
        text: '5号链接现货发出',
        isAnchor: false,
      }),
    ).toBe(true);
    expect(
      isStaffOrAutoReplyRecord({
        author: '小王',
        userTags: ['主播'],
        text: '看看3号',
        isAnchor: false,
      }),
    ).toBe(true);

    const dup1 = {
      id: 'd1',
      date: '2026-12-16',
      timestamp: now - 5000,
      roomId: 'room_dup',
      roomTitle: '敬杰家具旗舰店',
      storeName: '敬杰家具旗舰店',
      author: '实*****',
      userTags: ['待支付'],
      text: '3号实木吗',
      isQuestion: true,
      topics: ['材质工艺'],
      operatorId: 'emp1',
      operatorName: '张强',
    };
    const dup2 = {
      id: 'd2',
      date: '2026-12-16',
      timestamp: now - 3500,
      roomId: 'room_dup',
      roomTitle: '敬杰家具旗舰店',
      storeName: '敬杰家具旗舰店',
      author: '实木家具工厂',
      userTags: ['问询'],
      text: '3号实木吗',
      isQuestion: true,
      topics: ['材质工艺'],
      filledText: '亲，3号全实木哦',
      operatorId: 'emp2',
      operatorName: '廖鑫荣',
    };
    const anchorBroadcast = {
      id: 'ab1',
      date: '2026-12-16',
      timestamp: now - 2000,
      roomId: 'room_dup',
      roomTitle: '敬杰家具旗舰店',
      storeName: '敬杰家具旗舰店',
      author: '我',
      userTags: ['主播'],
      text: '主播我：今天拍3号免费升级！',
      isAnchor: false,
      isQuestion: false,
      topics: ['价格优惠'],
      operatorId: 'emp1',
      operatorName: '张强',
    };
    const autoReplyMention = {
      id: 'ar1',
      date: '2026-12-16',
      timestamp: now - 1000,
      roomId: 'room_dup',
      roomTitle: '敬杰家具旗舰店',
      storeName: '敬杰家具旗舰店',
      author: '自动回复我',
      text: '@实*** 亲，3号是北美白蜡木实木材质，今天下单有优惠',
      isAnchor: false,
      isQuestion: false,
      topics: ['材质工艺'],
      operatorId: 'emp1',
      operatorName: '张强',
    };

    const deduped = dedupeTopicRecords([dup1, dup2]);
    expect(deduped).toHaveLength(1);
    expect(deduped[0].author).toBe('实木家具工厂');
    expect(deduped[0].filledText).toBe('亲，3号全实木哦');
    expect(deduped[0].userTags).toEqual(['待支付', '问询']);

    const productSummary = analyzeLiveProducts(
      [
        {
          id: 'p3',
          date: '2026-12-16',
          roomId: 'room_dup',
          roomTitle: '敬杰家具旗舰店',
          syncedAt: now,
          linkIndex: 3,
          linkNo: '3号链接',
          productId: 'p3',
          title: '旋转衣帽架3号',
          thumbnailUrl: '',
          minPriceYuan: 1625,
          payOrderGmvYuan: 0,
          payOrderNum: 0,
          exposureUcnt: 300,
          clickUcnt: 30,
          createUcnt: 5,
          payUcnt: 1,
          updatedAt: now,
        },
      ],
      [dup1, dup2, anchorBroadcast, autoReplyMention],
      [],
    );
    // Deduped 1 buyer mention; anchorBroadcast and autoReplyMention must NOT count
    expect(productSummary.items[0].mentionCount).toBe(1);
    expect(productSummary.items[0].exposeClickRatePct).toBe(10);
    expect(productSummary.items[0].createToPayRatePct).toBe(20);
    expect(productSummary.items[0].funnelDiagnosis).toBe('checkout_drop');

    const analytics = buildLiveTimelineAnalytics(
      [
        {
          id: 'snap1',
          date: '2026-12-16',
          timestamp: now,
          roomId: 'room_dup',
          roomTitle: '敬杰家具旗舰店',
          granularity: 'cumulative',
          cumulativeGmvYuan: 5000,
          onlineUserCount: 30,
          watchPayRatePct: 0.9,
          uvValueYuan: 11.2,
          newFansCount: 20,
          avgWatchDurationSec: 110,
          explainingLinkNo: '3号链接',
          explainingProductId: 'p3',
        },
      ],
      [dup1, dup2, anchorBroadcast, autoReplyMention],
      {
        date: '2026-12-16',
        bucketMinutes: 30,
        events: [
          {
            id: 'ev1',
            timestamp: now - 2500,
            date: '2026-12-16',
            sessionId: 's1',
            operatorId: 'emp2',
            operatorName: '廖鑫荣',
            roomId: 'room_dup',
            roomTitle: '敬杰家具旗舰店',
            roleMode: 'admin',
            actionType: 'reply_fill',
            responseLatencyMs: 6000,
          },
        ],
      },
    );
    expect(analytics.rooms).toHaveLength(1);
    expect(analytics.messageBreakdown.anchorBroadcastCount).toBe(1);
    expect(analytics.messageBreakdown.anchorTargetedReplyCount).toBe(1);
    expect(analytics.messageBreakdown.buyerNormalCount).toBe(1);
    expect(analytics.buckets[0].explainingLinks).toEqual(['3号链接']);
    expect(analytics.operatorCorrelations[0].replyCount).toBe(1);

    // AI forbidden phrases tests
    const phrases = normalizeForbiddenPhrases('全网最低价\n包终身质保；全网最低价');
    expect(phrases).toEqual(['全网最低价', '包终身质保']);
    expect(findForbiddenPhraseHits('这款绝对全网最低价，放心买！', phrases)).toEqual(['全网最低价']);
    const guard = filterRepliesByForbiddenPhrases(
      ['亲，这款全网最低价哦', '亲，具体以小黄车到手价为准哦'],
      phrases,
    );
    expect(guard.safe).toEqual(['亲，具体以小黄车到手价为准哦']);
    expect(guard.blocked).toHaveLength(1);

    const cfg = createDefaultLlmConfig('opencode-go');
    cfg.forbiddenPhrases = phrases;
    const msgs = buildModeratorMessages(
      { author: '买家', text: '最低多少钱', topics: ['价格优惠'] },
      [],
      [],
      cfg,
    );
    expect(msgs[0].content).toContain('全网最低价');
    expect(msgs[0].content).toContain('包终身质保');
  });

  it('rejects host/moderator voice warmups and keeps all preset buyer-voice warmups intact', () => {
    const hostVoiceSamples = [
      '看中镜头这款的家人扣“几号”，主播马上报号并量占地尺寸。',
      '家里预留墙宽多少？扣“1米/1米2/1米3”，主播帮你对3号4号。',
      '想看旋转镜的扣“转镜”，主播现场照全身和左右空间。',
      '问安装的家人报城市和楼层，主播按SKU帮你看整装还是简易安装。',
      '新房还在装修的扣“延迟”，主播讲先拍锁活动和备注方法。',
      '想看哪个颜色细节扣在公屏~',
    ];
    for (const sample of hostVoiceSamples) {
      expect(detectHostVoiceWarmupReason(sample)).not.toBeNull();
    }

    const validBuyerSamples = [
      '主播镜头前这款是几号呀？占地多大，我家墙宽1米2放得下不？',
      '带旋转镜的款能现场转一圈看看顺不顺滑、照全身变形不？',
      '新房还在装修，现在拍下联系客服备注延迟发货行吗？',
      '你家这款是全实木还是贴皮呀？有环保检测报告吗？',
      ...createDefaultStateBundle().warmups.map((w) => w.text),
      ...BUILTIN_STORE_PRESETS.flatMap((preset) => preset.warmups.map((w) => w.text)),
    ];
    for (const sample of validBuyerSamples) {
      expect(detectHostVoiceWarmupReason(sample), `False positive on: ${sample}`).toBeNull();
    }

    const filtered = filterWarmupsByBuyerPerspective([
      hostVoiceSamples[0],
      validBuyerSamples[0],
      hostVoiceSamples[3],
    ]);
    expect(filtered.safe).toEqual([validBuyerSamples[0]]);
    expect(filtered.blocked).toHaveLength(2);

    const legacyCfg = createDefaultLlmConfig('opencode-go');
    legacyCfg.warmupSystemPrompt = '你是历史保存的暖场提示词';
    const warmupMsgs = buildWarmupMessages([], [], [], ['尺寸规格'], legacyCfg);
    expect(warmupMsgs[0].content).toContain('你是历史保存的暖场提示词');
    expect(warmupMsgs[0].content).toContain(BUYER_WARMUP_PERSPECTIVE_RULE);
  });

  it('filters 100+ product catalogs locally, maximizes prefix cache identity, and parses cached prompt tokens', async () => {
    const state = createDefaultStateBundle();
    const bigCatalog = Array.from({ length: 120 }, (_, i) => {
      const idx = i + 1;
      const isTarget65 = idx === 65;
      return {
        id: `p_${idx}`,
        linkNo: `${idx}号链接`,
        name: isTarget65 ? '意式黑金岩板餐边柜65号' : `现代简约家居单品${idx}号`,
        douyinProductId: `dy_${idx}`,
        productType: isTarget65 ? '餐边柜' : '置物架',
        material: isTarget65 ? '1.2公分黑金岩板+不锈钢电镀框架' : '北美白蜡木',
        dimensions: isTarget65 ? '140×40×85cm (1.4米)' : '80×35×160cm',
        colors: isTarget65 ? '黑金岩板 / 奶油白' : '胡桃色 / 原木色',
        weightCapacity: '120kg',
        courier: '顺丰大件',
        shipFrom: '佛山',
        shipTime: '48小时内',
        freeShipping: '全国包邮',
        installationInfo: '整装发货',
        afterSales: '7天无理由+破损补寄',
        specs: isTarget65 ? '1.4米电动滑轨轨道插座' : '常规标准尺寸',
        priceInfo: '到手价 ¥1680',
        shippingInfo: '顺丰送货上门',
        sellingPoints: idx === 4 ? '热卖主力款' : '日常款',
        enabled: true,
      };
    });

    // 1. Explicit link mention -> exact hit & cap <= 5
    const hit65 = selectRelevantProductsForComment(bigCatalog, '看看65号尺寸多大', {
      maxProducts: 5,
      explainingLinkIndices: [4],
    });
    expect(hit65.filtered).toBe(true);
    expect(hit65.totalEnabled).toBe(120);
    expect(hit65.selected.length).toBeLessThanOrEqual(5);
    expect(hit65.selected.some((p) => p.linkNo === '65号链接')).toBe(true);

    // 2. Deictic camera question -> explaining link prioritized #1
    const hitDeictic = selectRelevantProductsForComment(bigCatalog, '镜头面前这款什么材质？', {
      maxProducts: 5,
      explainingLinkIndices: [4],
    });
    expect(hitDeictic.selected[0].linkNo).toBe('4号链接');

    // 3. Dimension / material semantic match -> hits 65号 without saying "65号"
    const hitSpec = selectRelevantProductsForComment(bigCatalog, '有1.4米黑金岩板餐边柜吗', {
      maxProducts: 5,
    });
    expect(hitSpec.selected.some((p) => p.linkNo === '65号链接')).toBe(true);

    // 4. Generic question -> falls back to <= 3 compact items instead of 120
    const hitGeneric = selectRelevantProductsForComment(bigCatalog, '包邮吗', {
      maxProducts: 5,
      hotProductIds: ['p_10'],
    });
    expect(hitGeneric.selected.length).toBeLessThanOrEqual(3);

    // 5. Prefix cache stability: distinct comments produce identical msg[0].content bytes
    const msgsA = buildModeratorMessages(
      { author: '买家甲', text: '1号什么木头', topics: ['材质工艺'] },
      state.faqs,
      bigCatalog,
      state.llmConfig,
      [],
      state.knowledgeDocs,
    );
    const msgsB = buildModeratorMessages(
      { author: '买家乙', text: '65号有1.4米吗', topics: ['尺寸规格'] },
      state.faqs,
      bigCatalog,
      state.llmConfig,
      [],
      state.knowledgeDocs,
    );
    expect(msgsA[0].content).toBe(msgsB[0].content);
    expect(msgsB[1].content).toContain('65号链接');
    expect(msgsB[1].content).not.toContain('99号链接');

    // 6. Token estimation shows substantial savings & high prefix share on 120-product catalog
    const tokenEst = estimateStorePromptTokens(
      bigCatalog,
      state.faqs,
      state.knowledgeDocs,
      state.llmConfig,
    );
    expect(tokenEst.enabledProductCount).toBe(120);
    expect(tokenEst.savedPct).toBeGreaterThanOrEqual(60);
    expect(tokenEst.estimatedCacheHitPct).toBeGreaterThan(20);

    // 7. Cached token extraction (OpenAI prompt_tokens_details + DeepSeek prompt_cache_hit_tokens + SSE)
    const openaiExtracted = extractCompletionResponse({
      choices: [{ finish_reason: 'stop', message: { content: '{"replies":["亲，有现货"]}' } }],
      usage: {
        prompt_tokens: 1800,
        completion_tokens: 32,
        prompt_tokens_details: { cached_tokens: 1440 },
      },
    });
    expect(openaiExtracted.promptTokens).toBe(1800);
    expect(openaiExtracted.cachedPromptTokens).toBe(1440);

    const dsExtracted = extractCompletionResponse({
      choices: [{ finish_reason: 'stop', message: { content: '{"replies":["亲，包邮的"]}' } }],
      usage: {
        prompt_tokens: 1600,
        completion_tokens: 28,
        prompt_cache_hit_tokens: 1280,
      },
    });
    expect(dsExtracted.cachedPromptTokens).toBe(1280);

    const sseBody = [
      'data: {"choices":[{"delta":{"content":"{\\"replies\\":[\\"亲，65号有1.4米\\"]}"}}]}\n\n',
      'data: {"choices":[{"finish_reason":"stop"}],"usage":{"prompt_tokens":1500,"completion_tokens":20,"prompt_cache_hit_tokens":1200}}\n\n',
      'data: [DONE]\n\n',
    ].join('');
    const sseResp = new Response(sseBody, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    });
    const sseParsed = await parseSseStream(sseResp, Date.now() - 20);
    expect(sseParsed.promptTokens).toBe(1500);
    expect(sseParsed.cachedPromptTokens).toBe(1200);

    const summary = summarizeLlmMetrics([
      {
        id: 'c1',
        timestamp: 1000,
        kind: 'draft',
        model: 'deepseek-chat',
        url: 'https://api.deepseek.com/v1/chat/completions',
        status: 200,
        ok: true,
        latencyMs: 500,
        promptTokens: 2000,
        cachedPromptTokens: 1600,
        completionTokens: 30,
        headerKeys: [],
        redactedHeaders: {},
      },
    ]);
    expect(summary.totalPromptTokens).toBe(2000);
    expect(summary.totalCachedPromptTokens).toBe(1600);
    expect(summary.cacheHitRatePct).toBe(80);
  });

  it('prefers non-zero prompt_cache_hit_tokens over cached_tokens=0, preserves SSE peak, computes prefix signature, and merges console keepalive keywords', async () => {
    // 1. Gateway returns prompt_tokens_details.cached_tokens=0 alongside prompt_cache_hit_tokens=1856
    expect(
      extractCachedPromptTokens({
        prompt_tokens: 2400,
        prompt_tokens_details: { cached_tokens: 0 },
        prompt_cache_hit_tokens: 1856,
      }),
    ).toBe(1856);

    // 2. SSE trailing chunk with cached_tokens=0 must not overwrite earlier 1600 cache hit
    const sseBody = [
      'data: {"choices":[{"delta":{"content":"{\\"replies\\":[\\"亲，有现货\\"]}"}}],"usage":{"prompt_tokens":2200,"prompt_cache_hit_tokens":1600}}\n\n',
      'data: {"choices":[{"finish_reason":"stop"}],"usage":{"prompt_tokens":2200,"completion_tokens":18,"prompt_tokens_details":{"cached_tokens":0}}}\n\n',
      'data: [DONE]\n\n',
    ].join('');
    const sseResp = new Response(sseBody, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    });
    const parsed = await parseSseStream(sseResp, Date.now() - 10);
    expect(parsed.cachedPromptTokens).toBe(1600);

    // 3. computePromptPrefixSignature stays identical across questions and changes on system prompt edit
    const state = createDefaultStateBundle();
    const m1 = buildModeratorMessages(
      { author: '买家A', text: '1号链接尺寸多大？', topics: ['尺寸规格'] },
      state.faqs,
      state.products,
      state.llmConfig,
      [],
      state.knowledgeDocs,
    );
    const m2 = buildModeratorMessages(
      { author: '买家B', text: '2号链接发什么快递？', topics: ['物流发货'] },
      state.faqs,
      state.products,
      state.llmConfig,
      [],
      state.knowledgeDocs,
    );
    const m3 = buildModeratorMessages(
      { author: '买家B', text: '2号链接发什么快递？', topics: ['物流发货'] },
      state.faqs,
      state.products,
      { ...state.llmConfig, systemPrompt: `${state.llmConfig.systemPrompt}\n新增规则` },
      [],
      state.knowledgeDocs,
    );
    const sig1 = computePromptPrefixSignature(m1);
    const sig2 = computePromptPrefixSignature(m2);
    const sig3 = computePromptPrefixSignature(m3);
    expect(sig1.hash).toBeTruthy();
    expect(sig1.hash).toBe(sig2.hash);
    expect(sig1.hash).not.toBe(sig3.hash);

    // 4. Legacy saved streamKeepaliveConfig inherits Live Control protection modal keywords automatically
    const migrated = normalizeStateBundle({
      streamKeepaliveConfig: {
        ...state.streamKeepaliveConfig,
        promptKeywords: ['继续播放'],
      },
    });
    expect(migrated.streamKeepaliveConfig.promptKeywords).toContain('继续播放');
    expect(migrated.streamKeepaliveConfig.promptKeywords).toContain('检测到您长时间未操作');
    expect(migrated.streamKeepaliveConfig.promptKeywords).toContain('自动唤起保护机制');
  });

  it('preserves client active store on stores overwrite and routes partial warmup push to target store', () => {
    const mkWarmups = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, idx) => ({
        id: `${prefix}_w_${idx + 1}`,
        category: '尺寸对比',
        text: `${prefix} 暖场话术 ${idx + 1}`,
        enabled: true,
      }));

    // Build client state with two stores: store_jingjie (active, 10 old warmups) and store_zhenlin (8 old warmups)
    let client = createDefaultStateBundle();
    const storeJingjie = createStoreProfile({ id: 'store_jingjie', name: '敬杰家具旗舰店', isDefault: true });
    storeJingjie.warmups = mkWarmups('敬杰旧', 10);
    const storeZhenlin = createStoreProfile({ id: 'store_zhenlin', name: '振林家具旗舰店' });
    storeZhenlin.warmups = mkWarmups('振林旧', 8);
    client = normalizeStateBundle({
      ...client,
      stores: [storeJingjie, storeZhenlin],
      activeStoreId: 'store_jingjie',
      warmups: storeJingjie.warmups,
    });

    // Server edits store_jingjie down to 4 warmups while server happens to sit on store_zhenlin
    let server = normalizeStateBundle({
      ...client,
      stores: [
        { ...storeJingjie, warmups: mkWarmups('敬杰新', 4) },
        { ...storeZhenlin, warmups: mkWarmups('振林新', 3) },
      ],
      activeStoreId: 'store_zhenlin',
      warmups: mkWarmups('振林新', 3),
    });

    const fullPushBundle = exportConfigBundle(server, { sections: ['warmups', 'stores'] });
    const fullApplied = applyConfigBundleImport(client, fullPushBundle, { mode: 'overwrite' });
    expect(fullApplied.nextState.activeStoreId).toBe('store_jingjie');
    expect(fullApplied.nextState.warmups).toHaveLength(4);
    expect(fullApplied.nextState.warmups[0].text).toBe('敬杰新 暖场话术 1');
    expect(
      fullApplied.nextState.stores.find((s) => s.id === 'store_zhenlin')?.warmups,
    ).toHaveLength(3);

    // Partial-section push ('warmups' ONLY, without 'stores') exported while server active store is store_zhenlin
    server = {
      ...server,
      activeStoreId: 'store_zhenlin',
      warmups: mkWarmups('振林局部更新', 2),
    };
    const partialBundle = exportConfigBundle(normalizeStateBundle(server), {
      sections: ['warmups'],
    });
    expect(partialBundle.data.activeStoreId).toBe('store_zhenlin');

    const partialApplied = applyConfigBundleImport(fullApplied.nextState, partialBundle, {
      mode: 'overwrite',
    });
    // Client remains on store_jingjie with its 4 warmups, while store_zhenlin's warmups cleanly update to 2
    expect(partialApplied.nextState.activeStoreId).toBe('store_jingjie');
    expect(partialApplied.nextState.warmups).toHaveLength(4);
    const updatedZhenlin = partialApplied.nextState.stores.find((s) => s.id === 'store_zhenlin');
    expect(updatedZhenlin?.warmups).toHaveLength(2);
    expect(updatedZhenlin?.warmups[0].text).toBe('振林局部更新 暖场话术 1');
  });

  it('prevents cross-store leakage when stores precedes store-scoped sections in both merge and overwrite modes', () => {
    const storeJiaoshe = createStoreProfile({ id: 'store_jiaoshe', name: '蕉舍旗舰店' });
    storeJiaoshe.warmups = [
      { id: 'js_w_1', category: '暖场', text: '蕉舍衣帽架几号链接承重多少？', enabled: true },
    ];
    storeJiaoshe.faqs = [
      {
        id: 'js_f_1',
        category: '售后',
        question: '蕉舍衣帽架包邮吗',
        keywords: ['衣帽架', '包邮'],
        answer: '蕉舍全国大部分地区顺丰包邮',
        enabled: true,
      },
    ];
    storeJiaoshe.scripts = [
      { id: 'js_s_1', category: '欢迎', title: '蕉舍欢迎语', content: '欢迎来到蕉舍衣帽架直播间', enabled: true },
    ];

    const storeZhenlin = createStoreProfile({ id: 'store_zhenlin', name: '振林家具旗舰店' });
    storeZhenlin.warmups = [
      { id: 'zl_w_1', category: '暖场', text: '矮柜在几号链接？和2号链接怎么选？', enabled: true },
    ];
    storeZhenlin.faqs = [
      {
        id: 'zl_f_1',
        category: '选款',
        question: '振林矮柜尺寸多少',
        keywords: ['矮柜', '尺寸'],
        answer: '振林矮柜长120高85',
        enabled: true,
      },
    ];
    storeZhenlin.scripts = [
      { id: 'zl_s_1', category: '卖点', title: '振林矮柜卖点', content: '振林纯实木矮柜加厚背板', enabled: true },
    ];

    const client = normalizeStateBundle({
      ...createDefaultStateBundle(),
      stores: [storeJiaoshe, storeZhenlin],
      activeStoreId: 'store_jiaoshe',
      warmups: storeJiaoshe.warmups,
      faqs: storeJiaoshe.faqs,
      scripts: storeJiaoshe.scripts,
    });

    const server = normalizeStateBundle({
      ...createDefaultStateBundle(),
      stores: [storeJiaoshe, storeZhenlin],
      activeStoreId: 'store_zhenlin',
      warmups: storeZhenlin.warmups,
      faqs: storeZhenlin.faqs,
      scripts: storeZhenlin.scripts,
    });

    const bundle = exportConfigBundle(server, {
      sections: ['stores', 'warmups', 'faqs', 'scripts'],
    });

    for (const mode of ['merge', 'overwrite'] as const) {
      const res = applyConfigBundleImport(client, bundle, { mode });
      expect(res.nextState.activeStoreId).toBe('store_jiaoshe');
      expect(res.nextState.warmups.some((w) => w.text.includes('矮柜在几号链接'))).toBe(false);
      expect(res.nextState.faqs.some((f) => f.question.includes('振林矮柜'))).toBe(false);
      expect(res.nextState.scripts.some((s) => s.title.includes('振林矮柜'))).toBe(false);

      const savedJiaoshe = res.nextState.stores.find((s) => s.id === 'store_jiaoshe');
      expect(savedJiaoshe?.warmups.some((w) => w.text.includes('矮柜在几号链接'))).toBe(false);
      expect(savedJiaoshe?.faqs.some((f) => f.question.includes('振林矮柜'))).toBe(false);
      expect(savedJiaoshe?.scripts.some((s) => s.title.includes('振林矮柜'))).toBe(false);
    }
  });

  it('overwrites only selected scoped section across stores without wiping untouched store fields or local API keys', () => {
    const mkWarmups = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, idx) => ({
        id: `${prefix}_${idx + 1}`,
        category: '暖场',
        text: `${prefix} 暖场 ${idx + 1}`,
        enabled: true,
      }));

    const clientJiaoshe = createStoreProfile({ id: 'store_jiaoshe', name: '蕉舍旗舰店' });
    clientJiaoshe.warmups = mkWarmups('蕉舍旧污染', 42);
    clientJiaoshe.products = [
      {
        id: 'js_p_1',
        linkNo: '1号',
        name: '蕉舍实木衣帽架',
        specs: '高170cm',
        priceInfo: '399元',
        shippingInfo: '顺丰包邮',
        sellingPoints: '稳固实木',
        enabled: true,
      },
    ];
    clientJiaoshe.faqs = [
      { id: 'js_f_1', category: '售后', question: '蕉舍保修几年', keywords: ['保修'], answer: '三年质保', enabled: true },
    ];
    clientJiaoshe.knowledgeDocs = [
      { id: 'js_d_1', category: '工艺', title: '蕉舍北美黑胡桃工艺', tags: ['工艺'], content: '环保木蜡油', enabled: true },
    ];

    const client = normalizeStateBundle({
      ...createDefaultStateBundle(),
      stores: [clientJiaoshe],
      activeStoreId: 'store_jiaoshe',
      warmups: clientJiaoshe.warmups,
      products: clientJiaoshe.products,
      faqs: clientJiaoshe.faqs,
      knowledgeDocs: clientJiaoshe.knowledgeDocs,
    });
    client.llmProfiles[0].apiKey = 'sk-local-secret-keep';
    client.llmConfig.apiKey = 'sk-local-secret-keep';

    const serverJiaoshe = {
      ...clientJiaoshe,
      warmups: mkWarmups('蕉舍干净', 24),
      products: [],
      faqs: [],
      knowledgeDocs: [],
    };
    const server = normalizeStateBundle({
      ...createDefaultStateBundle(),
      stores: [serverJiaoshe],
      activeStoreId: 'store_jiaoshe',
      warmups: serverJiaoshe.warmups,
      products: [],
      faqs: [],
      knowledgeDocs: [],
    });

    const bundle = exportConfigBundle(server, {
      sections: ['warmups', 'stores'],
      includeApiKeys: false,
    });

    const res = applyConfigBundleImport(client, bundle, {
      mode: 'overwrite',
      preserveLocalApiKeys: true,
    });

    expect(res.nextState.activeStoreId).toBe('store_jiaoshe');
    expect(res.nextState.warmups).toHaveLength(24);
    expect(res.nextState.warmups[0].text).toBe('蕉舍干净 暖场 1');
    expect(res.nextState.products).toHaveLength(1);
    expect(res.nextState.products[0].name).toBe('蕉舍实木衣帽架');
    expect(res.nextState.faqs).toHaveLength(1);
    expect(res.nextState.faqs[0].question).toBe('蕉舍保修几年');
    expect(res.nextState.knowledgeDocs).toHaveLength(1);
    expect(res.nextState.knowledgeDocs[0].title).toBe('蕉舍北美黑胡桃工艺');
    expect(res.nextState.llmProfiles[0].apiKey).toBe('sk-local-secret-keep');
    expect(res.nextState.llmConfig.apiKey).toBe('sk-local-secret-keep');
  });

  it('skips store-scoped sections without stores when source store does not exist on named client store', () => {
    const storeJiaoshe = createStoreProfile({ id: 'store_jiaoshe', name: '蕉舍旗舰店' });
    storeJiaoshe.warmups = [
      { id: 'js_w_1', category: '暖场', text: '蕉舍衣帽架承重测试', enabled: true },
    ];
    const client = normalizeStateBundle({
      ...createDefaultStateBundle(),
      stores: [storeJiaoshe],
      activeStoreId: 'store_jiaoshe',
      warmups: storeJiaoshe.warmups,
    });

    const storeZhenlin = createStoreProfile({ id: 'store_zhenlin', name: '振林家具旗舰店' });
    storeZhenlin.warmups = [
      { id: 'zl_w_1', category: '暖场', text: '矮柜在几号链接？和2号链接怎么选？', enabled: true },
    ];
    const server = normalizeStateBundle({
      ...createDefaultStateBundle(),
      stores: [storeZhenlin],
      activeStoreId: 'store_zhenlin',
      warmups: storeZhenlin.warmups,
    });

    const partialZhenlinBundle = exportConfigBundle(server, {
      sections: ['warmups'],
    });

    for (const mode of ['merge', 'overwrite'] as const) {
      const res = applyConfigBundleImport(client, partialZhenlinBundle, { mode });
      expect(res.nextState.activeStoreId).toBe('store_jiaoshe');
      expect(res.nextState.warmups).toHaveLength(1);
      expect(res.nextState.warmups[0].text).toBe('蕉舍衣帽架承重测试');
      expect(res.nextState.stores[0].warmups).toHaveLength(1);
    }
  });

  it('isolates per-store llmPrompts across ALL_BUNDLE_SECTION_KEYS and [llmPrompts, stores] in both merge and overwrite modes', () => {
    const baseClient = createDefaultStateBundle();
    const clientJiaoshe = createStoreProfile({ id: 'store_jiaoshe', name: '蕉舍旗舰店' });
    clientJiaoshe.llmOverride = {
      ...clientJiaoshe.llmOverride,
      systemPrompt: '蕉舍旧系统提示词',
      warmupSystemPrompt: '蕉舍旧暖场提示词',
      forbiddenPhrases: ['蕉舍旧红线'],
    };
    const clientZhenlin = createStoreProfile({ id: 'store_zhenlin', name: '振林家具旗舰店' });
    clientZhenlin.llmOverride = {
      ...clientZhenlin.llmOverride,
      systemPrompt: '振林旧系统提示词',
      warmupSystemPrompt: '振林旧暖场提示词',
      forbiddenPhrases: ['振林旧红线'],
    };
    const client = normalizeStateBundle({
      ...baseClient,
      stores: [clientJiaoshe, clientZhenlin],
      activeStoreId: 'store_jiaoshe',
      llmConfig: {
        ...baseClient.llmConfig,
        apiKey: 'sk-local-keep',
        systemPrompt: clientJiaoshe.llmOverride.systemPrompt,
        warmupSystemPrompt: clientJiaoshe.llmOverride.warmupSystemPrompt,
        forbiddenPhrases: clientJiaoshe.llmOverride.forbiddenPhrases,
      },
    });

    const serverJiaoshe = createStoreProfile({ id: 'store_jiaoshe', name: '蕉舍旗舰店' });
    serverJiaoshe.llmOverride = {
      ...serverJiaoshe.llmOverride,
      systemPrompt: '蕉舍新系统提示词（衣帽架专属）',
      warmupSystemPrompt: '蕉舍新暖场提示词（衣帽架）',
      forbiddenPhrases: ['蕉舍禁止词'],
    };
    const serverZhenlin = createStoreProfile({ id: 'store_zhenlin', name: '振林家具旗舰店' });
    serverZhenlin.llmOverride = {
      ...serverZhenlin.llmOverride,
      systemPrompt: '振林新系统提示词（矮柜专属）',
      warmupSystemPrompt: '振林新暖场提示词（矮柜在几号链接）',
      forbiddenPhrases: ['振林矮柜红线'],
    };
    const server = normalizeStateBundle({
      ...createDefaultStateBundle(),
      stores: [serverJiaoshe, serverZhenlin],
      activeStoreId: 'store_zhenlin',
      llmConfig: {
        ...createDefaultStateBundle().llmConfig,
        systemPrompt: serverZhenlin.llmOverride.systemPrompt,
        warmupSystemPrompt: serverZhenlin.llmOverride.warmupSystemPrompt,
        forbiddenPhrases: serverZhenlin.llmOverride.forbiddenPhrases,
      },
    });

    for (const sections of [ALL_BUNDLE_SECTION_KEYS, ['llmPrompts', 'stores']] as const) {
      const bundle = exportConfigBundle(server, {
        sections: [...sections],
        includeApiKeys: false,
      });

      for (const mode of ['merge', 'overwrite'] as const) {
        const res = applyConfigBundleImport(client, bundle, {
          mode,
          preserveLocalApiKeys: true,
        });
        expect(res.nextState.activeStoreId).toBe('store_jiaoshe');
        expect(res.nextState.llmConfig.apiKey).toBe('sk-local-keep');

        // Client active store (蕉舍) MUST receive 蕉舍's prompts, NEVER 振林's
        expect(res.nextState.llmConfig.systemPrompt).toBe('蕉舍新系统提示词（衣帽架专属）');
        expect(res.nextState.llmConfig.warmupSystemPrompt).toBe('蕉舍新暖场提示词（衣帽架）');
        expect(res.nextState.llmConfig.forbiddenPhrases).toEqual(['蕉舍禁止词']);

        const savedJiaoshe = res.nextState.stores.find((s) => s.id === 'store_jiaoshe');
        expect(savedJiaoshe?.llmOverride.systemPrompt).toBe('蕉舍新系统提示词（衣帽架专属）');
        expect(savedJiaoshe?.llmOverride.warmupSystemPrompt).toBe('蕉舍新暖场提示词（衣帽架）');
        expect(savedJiaoshe?.llmOverride.forbiddenPhrases).toEqual(['蕉舍禁止词']);

        // Sibling store (振林) inside client.stores MUST still receive 振林's updated llmOverride
        const savedZhenlin = res.nextState.stores.find((s) => s.id === 'store_zhenlin');
        expect(savedZhenlin?.llmOverride.systemPrompt).toBe('振林新系统提示词（矮柜专属）');
        expect(savedZhenlin?.llmOverride.warmupSystemPrompt).toBe('振林新暖场提示词（矮柜在几号链接）');
        expect(savedZhenlin?.llmOverride.forbiddenPhrases).toEqual(['振林矮柜红线']);

        // Previews should include llmPrompts
        expect(res.summary.previews.some((p) => p.section === 'llmPrompts')).toBe(true);
      }
    }
  });

  it('recognizes real fulfillment/contextual buyer messages for Auto-AI while filtering trivial acknowledgements', () => {
    // 1. Expanded question keywords cover stock/warehouse/origin inquiries seen in live streams
    expect(detectQuestion('有现货就行')).toBe(true);
    expect(detectQuestion('上回买的从佛山发的')).toBe(true);
    expect(detectQuestion('666')).toBe(false);
    expect(detectQuestion('路过支持一下')).toBe(false);

    // 2. Trivial acknowledgement helper
    expect(isTrivialAckComment('好的')).toBe(true);
    expect(isTrivialAckComment('对呀')).toBe(true);
    expect(isTrivialAckComment('有现货就行')).toBe(false);
    expect(isTrivialAckComment('110以内')).toBe(false);

    const fc = createDefaultStateBundle().filterConfig;

    // 3. Buyer follow-ups with context or conversion/buyer tags qualify even when phrased without '?' or <= 2 chars like "大号"
    expect(
      evaluateCommentFilter(
        {
          author: '初夏@雨',
          text: '有现货就行',
          userTags: ['已购买'],
          isAnchor: false,
          isSystem: false,
          isQuestion: false,
        },
        fc,
        { hasUserContext: true },
      ).eligibleForAutoAi,
    ).toBe(true);

    expect(
      evaluateCommentFilter(
        {
          author: '梁小乐',
          text: '110以内',
          userTags: ['已加购'],
          isAnchor: false,
          isSystem: false,
          isQuestion: false,
        },
        fc,
        { hasUserContext: true },
      ).eligibleForAutoAi,
    ).toBe(true);

    expect(
      evaluateCommentFilter(
        {
          author: '白玫瑰1',
          text: '大号',
          userTags: ['求讲解'],
          isAnchor: false,
          isSystem: false,
          isQuestion: false,
        },
        { ...fc, minAiDraftChars: 3 },
        { hasUserContext: true },
      ).eligibleForAutoAi,
    ).toBe(true);

    // Trivial acks ("对呀" / "好的") do NOT burn Auto-AI tokens even when user has prior context
    expect(
      evaluateCommentFilter(
        {
          author: '用户185884',
          text: '对呀',
          isAnchor: false,
          isSystem: false,
          isQuestion: false,
        },
        fc,
        { hasUserContext: true },
      ).eligibleForAutoAi,
    ).toBe(false);

    // 4. all_buyer mode covers non-trivial 2+ char buyer comments while skipping spam & trivial acks
    expect(
      evaluateCommentFilter(
        {
          author: '新客',
          text: '卧室刚好放得下',
          isAnchor: false,
          isSystem: false,
          isQuestion: false,
        },
        fc,
        { autoDraftMode: 'all_buyer' },
      ).eligibleForAutoAi,
    ).toBe(true);
    expect(
      evaluateCommentFilter(
        {
          author: '新客',
          text: '好的',
          isAnchor: false,
          isSystem: false,
          isQuestion: false,
        },
        fc,
        { autoDraftMode: 'all_buyer' },
      ).eligibleForAutoAi,
    ).toBe(false);
  });

  it('deduplicates self-context echoes, injects aiMemories/anchorAnnouncements cleanly, checks knowledge health, aggregates multi-room metrics, and applies short buyer warmups', () => {
    const baseTs = new Date('2026-12-16T10:10:00').getTime();

    // 1. extractUserContext skips identical self-text within 60s and collapses consecutive duplicate turns
    const echoHistory = [
      {
        id: 'e1',
        author: '梁*****',
        authorKey: 'uid:liang',
        text: '白色有现货吗',
        timestamp: baseTs - 90_000,
      },
      {
        id: 'e2',
        author: '梁*****',
        authorKey: 'uid:liang',
        text: '白色有现货吗',
        timestamp: baseTs - 80_000,
      },
      {
        id: 'e3',
        author: '梁*****',
        authorKey: 'uid:liang',
        text: '我还在看1.2米和1.4米',
        timestamp: baseTs - 20_000,
      },
      {
        id: 'e4',
        author: '梁*****',
        authorKey: 'uid:liang',
        text: '我还在看1.2米和1.4米',
        timestamp: baseTs,
      },
    ];
    const dedupCtx = extractUserContext(echoHistory[3], echoHistory, 5);
    expect(dedupCtx.map((t) => t.text)).toEqual(['白色有现货吗']);

    // 2. buildModeratorMessages injects aiMemories into static system prefix and recentAnchorAnnouncements into dynamic user message
    const baseState = createDefaultStateBundle();
    const cfgWithMem = {
      ...baseState.llmConfig,
      aiMemories: [
        {
          id: 'mem_1',
          kind: 'correction' as const,
          question: '1号能自己装吗？',
          wrongAnswer: '需要自己看说明书安装',
          preferredAnswer: '亲，1号全实木整装发货，拆箱就能用不用自己装~',
          createdAt: baseTs,
          enabled: true,
        },
      ],
    };
    const msgsA = buildModeratorMessages(
      { author: '买家A', text: '1号需要安装吗', topics: ['安装使用'] },
      baseState.faqs,
      baseState.products,
      cfgWithMem,
      [],
      baseState.knowledgeDocs,
      {
        recentAnchorAnnouncements: ['今天拍1 2 4号免费升级1.2公分黑金岩板'],
      },
    );
    const msgsB = buildModeratorMessages(
      { author: '买家B', text: '2号尺寸多大', topics: ['尺寸规格'] },
      baseState.faqs,
      baseState.products,
      cfgWithMem,
      [],
      baseState.knowledgeDocs,
      {
        recentAnchorAnnouncements: ['主播正在重点演示3号旋转镜'],
      },
    );
    expect(msgsA[0].content).toBe(msgsB[0].content);
    expect(msgsA[0].content).toContain(
      '【店铺人工纠错记忆与金牌范例（最高优先级，遇到同类问题必须严格遵照此口径）】',
    );
    expect(msgsA[0].content).toContain('拆箱就能用不用自己装');
    expect(msgsA[1].content).toContain('【本场直播间主播/公屏最新活动口播（如与常规说明冲突以本场为准）】');
    expect(msgsA[1].content).toContain('免费升级1.2公分黑金岩板');

    // 3. analyzeStoreKnowledgeHealth flags product-vs-FAQ conflicts and missing core fields
    const health = analyzeStoreKnowledgeHealth(
      [
        {
          id: 'p_conflict',
          linkNo: '1号链接',
          name: '整装餐边柜',
          dimensions: '120x40x85cm',
          specs: '120x40x85cm',
          material: '北美白蜡木全实木',
          colors: '原木色/胡桃色',
          installationInfo: '整装发货，免费上门安装，拆箱即用',
          freeShipping: '全国大部分地区包邮到家',
          priceInfo: '以小黄车SKU为准',
          shippingInfo: '大件物流送货上楼',
          sellingPoints: '全实木免安装',
          enabled: true,
        },
        {
          id: 'p_gap',
          linkNo: '2号链接',
          name: '待补全餐边柜',
          specs: '',
          priceInfo: '',
          shippingInfo: '',
          sellingPoints: '',
          enabled: true,
        },
      ],
      [
        {
          id: 'f_conflict',
          category: '安装使用',
          question: '收到需要安装吗',
          keywords: ['安装'],
          answer: '1号链接需自己安装，收到后不包安装哦',
          enabled: true,
        },
      ],
    );
    expect(health.conflictCount).toBeGreaterThanOrEqual(1);
    expect(health.gapCount).toBeGreaterThanOrEqual(1);
    expect(health.issues.some((i) => i.severity === 'conflict')).toBe(true);
    expect(health.issues.some((i) => i.severity === 'gap' && i.linkNo === '2号链接')).toBe(true);

    // 4. Multi-room buildLiveTimelineAnalytics avoids cross-room subtraction, sums latestSnapshot, and finds peakOnlineBucket
    const b1t1 = new Date('2026-12-16T10:05:00').getTime();
    const b1t2 = new Date('2026-12-16T10:15:00').getTime();
    const b2t1 = new Date('2026-12-16T10:40:00').getTime();
    const b2t2 = new Date('2026-12-16T10:50:00').getTime();
    const dateKey = formatDateKey(b1t1);
    const multiRoomTimeline = buildLiveTimelineAnalytics(
      [
        {
          id: 'rA_1',
          date: dateKey,
          timestamp: b1t1,
          roomId: 'room_a',
          roomTitle: '敬杰主号',
          storeName: '敬杰家具旗舰店',
          granularity: 'cumulative',
          cumulativeGmvYuan: 10000,
          onlineUserCount: 30,
          watchPayRatePct: 1.0,
          uvValueYuan: 10,
          newFansCount: 20,
          avgWatchDurationSec: 90,
        },
        {
          id: 'rB_1',
          date: dateKey,
          timestamp: b1t2,
          roomId: 'room_b',
          roomTitle: '振林主号',
          storeName: '振林家具旗舰店',
          granularity: 'cumulative',
          cumulativeGmvYuan: 4000,
          onlineUserCount: 25,
          watchPayRatePct: 0.8,
          uvValueYuan: 8,
          newFansCount: 15,
          avgWatchDurationSec: 80,
        },
        {
          id: 'rA_2',
          date: dateKey,
          timestamp: b2t1,
          roomId: 'room_a',
          roomTitle: '敬杰主号',
          storeName: '敬杰家具旗舰店',
          granularity: 'cumulative',
          cumulativeGmvYuan: 12000,
          onlineUserCount: 65,
          watchPayRatePct: 1.2,
          uvValueYuan: 12,
          newFansCount: 28,
          avgWatchDurationSec: 95,
        },
        {
          id: 'rB_2',
          date: dateKey,
          timestamp: b2t2,
          roomId: 'room_b',
          roomTitle: '振林主号',
          storeName: '振林家具旗舰店',
          granularity: 'cumulative',
          cumulativeGmvYuan: 5500,
          onlineUserCount: 45,
          watchPayRatePct: 1.0,
          uvValueYuan: 9,
          newFansCount: 22,
          avgWatchDurationSec: 85,
        },
      ],
      [],
      { date: dateKey, bucketMinutes: 30 },
    );
    expect(multiRoomTimeline.aggregatedRoomCount).toBe(2);
    expect(multiRoomTimeline.roomSnapshots).toHaveLength(2);
    // Bucket 1 delta: 0; Bucket 2 delta: (12000 - 10000) + (5500 - 4000) = 3500 (never subtracted rA vs rB!)
    expect(multiRoomTimeline.totalDeltaGmvYuan).toBe(3500);
    // Combined latestSnapshot across both rooms: 12000 + 5500 = 17500 GMV, 65 + 45 = 110 online, 28 + 22 = 50 fans
    expect(multiRoomTimeline.latestSnapshot?.cumulativeGmvYuan).toBe(17500);
    expect(multiRoomTimeline.latestSnapshot?.onlineUserCount).toBe(110);
    expect(multiRoomTimeline.latestSnapshot?.newFansCount).toBe(50);
    expect(multiRoomTimeline.peakOnlineBucket?.maxOnlineUsers).toBe(110);
    expect(multiRoomTimeline.peakOnlineBucket?.label).toBe('10:30-11:00');

    // 5. applyBuiltinWarmupsOnlyToState replaces only warmups with realistic short buyer questions (<=16 chars, no host-voice triggers)
    const prodCountBefore = baseState.products.length;
    const faqCountBefore = baseState.faqs.length;
    const promptBefore = baseState.llmConfig.systemPrompt;
    const warmOnly = applyBuiltinWarmupsOnlyToState(baseState, BUILTIN_STORE_PRESETS[0].key);
    expect(warmOnly.products).toHaveLength(prodCountBefore);
    expect(warmOnly.faqs).toHaveLength(faqCountBefore);
    expect(warmOnly.llmConfig.systemPrompt).toBe(promptBefore);
    expect(warmOnly.warmups.length).toBeGreaterThanOrEqual(8);
    for (const w of warmOnly.warmups) {
      expect(w.text.length).toBeLessThanOrEqual(20);
      expect(detectHostVoiceWarmupReason(w.text)).toBeNull();
    }
  });

  it('migrates legacy verbose built-in warmups and excludes warmup accounts + exact warmup matches end to end', () => {
    const legacyTextA = '岩板挺重的，如果快递途中不小心压裂了包不包赔、能不能免费补发？';
    const legacyTextB =
      '主播能拉近镜头对比一下不锈钢真空电镀杆和马鞍皮缝线的细节吗？想看看质感~';
    const customWarmup = '门口通道75cm能进吗';

    const stateBefore = createDefaultStateBundle();
    const withLegacy = {
      ...stateBefore,
      warmups: [
        { id: 'leg_a', text: legacyTextA, category: '售后保障', enabled: true },
        { id: 'leg_b', text: legacyTextB, category: '材质工艺', enabled: true },
        { id: 'cust_1', text: customWarmup, category: '尺寸规格', enabled: true },
      ],
      stores: stateBefore.stores.map((s, idx) =>
        idx === 0
          ? {
              ...s,
              warmups: [
                { id: 's_leg_a', text: legacyTextA, category: '售后保障', enabled: true },
                { id: 's_cust', text: customWarmup, category: '尺寸规格', enabled: true },
              ],
            }
          : s,
      ),
    };

    const migrated = migrateLegacyBuiltinWarmupsInState(withLegacy);
    expect(migrated.replacedCount).toBe(3);
    expect(migrated.state.warmups.some((w) => w.text === legacyTextA)).toBe(false);
    expect(migrated.state.warmups.some((w) => w.text === legacyTextB)).toBe(false);
    expect(migrated.state.warmups.some((w) => w.text === customWarmup)).toBe(true);
    expect(migrated.state.stores[0].warmups.some((w) => w.text === legacyTextA)).toBe(false);
    expect(migrated.state.stores[0].warmups.some((w) => w.text === customWarmup)).toBe(true);

    // Auto-detects unmasked nickname on exact warmup match and ignores masked buyer
    const activeWarmups = ['岩板压裂了包赔吗', '2号和1号有啥区别'];
    expect(
      detectWarmupAccountNicknameFromMessage(
        { author: '芷萱家具', text: '岩板压裂了包赔吗' },
        activeWarmups,
      ),
    ).toBe('芷萱家具');
    expect(
      detectWarmupAccountNicknameFromMessage(
        { author: '小*****', text: '2号和1号有啥区别' },
        activeWarmups,
      ),
    ).toBeNull();
    expect(sanitizeWarmupAccountNicknames('芷萱家具，小号2\n实木家具工厂')).toEqual([
      '芷萱家具',
      '小号2',
      '实木家具工厂',
    ]);

    const ts = new Date('2026-12-17T15:00:00+08:00').getTime();
    const filterCfg = {
      ...stateBefore.filterConfig,
      hideWarmupAccount: true,
      warmupAccountNicknames: ['芷萱家具'],
    };

    // Named warmup account is hidden even for non-script followups
    const vWarmupNick = evaluateCommentFilter(
      {
        author: '芷萱家具',
        text: '3号能发顺丰吗？',
        isAnchor: false,
        isSystem: false,
        isQuestion: true,
      },
      filterCfg,
      { warmupTexts: activeWarmups },
    );
    expect(vWarmupNick.visibleInAdmin).toBe(false);
    expect(vWarmupNick.eligibleForAutoAi).toBe(false);
    expect(vWarmupNick.hiddenReason).toBe('暖场自发账号/话术');

    // Exact long warmup script (>=10 chars) is filtered even from masked author,
    // while short common real-buyer questions (e.g. "3号多少钱") are NOT falsely hidden!
    const vExactLongScript = evaluateCommentFilter(
      {
        author: '小*****',
        text: '2号链接一米是指多少尺寸',
        isAnchor: false,
        isSystem: false,
        isQuestion: true,
      },
      filterCfg,
      { warmupTexts: [...activeWarmups, '2号链接一米是指多少尺寸'] },
    );
    expect(vExactLongScript.visibleInAdmin).toBe(false);
    expect(vExactLongScript.eligibleForAutoAi).toBe(false);

    const vRealBuyerShortQ = evaluateCommentFilter(
      {
        author: '冰*****',
        text: '3号多少钱？',
        isAnchor: false,
        isSystem: false,
        isQuestion: true,
      },
      filterCfg,
      { warmupTexts: [...activeWarmups, '3号多少钱'] },
    );
    expect(vRealBuyerShortQ.visibleInAdmin).toBe(true);

    const topics: Parameters<typeof inferStoreAnchorRecords>[0] = [
      {
        id: 'tp_w1',
        date: '2026-12-17',
        timestamp: ts,
        roomId: 'room_1',
        roomTitle: '敬杰家具旗舰店',
        operatorId: 'op1',
        operatorName: '运营1',
        author: '芷萱家具',
        text: '岩板压裂了包赔吗',
        topics: ['售后保障'],
        isQuestion: true,
      },
      {
        id: 'tp_w2',
        date: '2026-12-17',
        timestamp: ts + 5000,
        roomId: 'room_1',
        roomTitle: '敬杰家具旗舰店',
        operatorId: 'op1',
        operatorName: '运营1',
        author: '芷萱家具',
        text: '3号链接能延迟发货吗？',
        topics: ['物流发货'],
        isQuestion: true,
      },
      {
        id: 'tp_real',
        date: '2026-12-17',
        timestamp: ts + 10_000,
        roomId: 'room_1',
        roomTitle: '敬杰家具旗舰店',
        operatorId: 'op1',
        operatorName: '运营1',
        author: '冰*****',
        text: '3号多少钱？',
        topics: ['价格优惠'],
        isQuestion: true,
      },
    ];

    const inferred = inferStoreAnchorRecords(topics, { warmupTexts: activeWarmups });
    expect(inferred[0].isWarmupAccount).toBe(true);
    expect(inferred[0].messageKind).toBe('warmup_account');
    expect(inferred[1].isWarmupAccount).toBe(true);
    expect(inferred[1].messageKind).toBe('warmup_account');
    expect(inferred[2].isWarmupAccount).toBeFalsy();
    expect(inferred[2].messageKind).toBe('question');

    const insights = aggregateTopicInsights(topics, { warmupTexts: activeWarmups });
    expect(insights.totalMessages).toBe(1);
    expect(insights.byDate[0].totalMessages).toBe(1);
    expect(insights.byStore[0].totalMessages).toBe(1);
    expect(insights.normalBuyerMessageCount).toBe(1);
    expect(insights.totalQuestions).toBe(1);
    expect(insights.warmupAccountMessageCount).toBe(2);
    expect(insights.topQuestions).toHaveLength(1);
    expect(insights.topQuestions[0].text).toBe('3号多少钱？');

    const qaExchanges = extractContextualQaExchanges(topics, 18, {
      warmupTexts: activeWarmups,
    });
    expect(qaExchanges.every((ex) => ex.author !== '芷萱家具')).toBe(true);

    const prodSummary = analyzeLiveProducts(
      [
        {
          id: 'p3',
          date: '2026-12-17',
          roomId: 'room_1',
          roomTitle: '敬杰家具旗舰店',
          linkIndex: 3,
          linkNo: '3号链接',
          productId: 'p3',
          title: '3号黑胡桃衣帽架',
          thumbnailUrl: '',
          minPriceYuan: 1559,
          payOrderGmvYuan: 0,
          payOrderNum: 0,
          updatedAt: ts,
          syncedAt: ts,
        },
      ],
      inferred,
      [],
      { warmupTexts: activeWarmups },
    );
    expect(prodSummary.items[0].mentionCount).toBe(1);

    const timeline = buildLiveTimelineAnalytics(
      [
        {
          id: 'snap_w',
          date: '2026-12-17',
          timestamp: ts + 15_000,
          roomId: 'room_1',
          roomTitle: '敬杰家具旗舰店',
          granularity: 'cumulative',
          cumulativeGmvYuan: 3200,
          onlineUserCount: 28,
          watchPayRatePct: 0.7,
          uvValueYuan: 9.2,
          newFansCount: 12,
          avgWatchDurationSec: 90,
        },
      ],
      inferred,
      { date: '2026-12-17', bucketMinutes: 30, warmupCtx: { warmupTexts: activeWarmups } },
    );
    expect(timeline.messageBreakdown.dedupedTotal).toBe(1);
    expect(timeline.messageBreakdown.buyerNormalCount).toBe(1);
    expect(timeline.messageBreakdown.buyerQuestionCount).toBe(1);
    expect(timeline.messageBreakdown.warmupAccountCount).toBe(2);

    // Early warmup-account-only interval must not create phantom timeline buckets
    const earlyWarmupTopics = inferStoreAnchorRecords(
      [
        ...topics,
        {
          id: 'tp_w_early',
          date: '2026-12-17',
          timestamp: ts - 2 * 3600_000,
          roomId: 'room_1',
          roomTitle: '敬杰家具旗舰店',
          operatorId: 'op1',
          operatorName: '运营1',
          author: '芷萱家具',
          text: '早场暖场自定义试问',
          topics: ['其他咨询'],
          isQuestion: true,
        },
      ],
      { warmupTexts: activeWarmups },
    );
    const timelineNoPhantom = buildLiveTimelineAnalytics(
      [
        {
          id: 'snap_w',
          date: '2026-12-17',
          timestamp: ts + 15_000,
          roomId: 'room_1',
          roomTitle: '敬杰家具旗舰店',
          granularity: 'cumulative',
          cumulativeGmvYuan: 3200,
          onlineUserCount: 28,
          watchPayRatePct: 0.7,
          uvValueYuan: 9.2,
          newFansCount: 12,
          avgWatchDurationSec: 90,
        },
      ],
      earlyWarmupTopics,
      { date: '2026-12-17', bucketMinutes: 30, warmupCtx: { warmupTexts: activeWarmups } },
    );
    expect(timelineNoPhantom.buckets).toHaveLength(1);
    expect(timelineNoPhantom.messageBreakdown.dedupedTotal).toBe(1);
    expect(timelineNoPhantom.messageBreakdown.warmupAccountCount).toBe(3);
  });

  it('builds per-store daily digests with ranked real-buyer warmup & FAQ candidates while excluding own small accounts, filler, and complaints', () => {
    expect(evaluateWarmupCandidateEligibility('多少钱').ok).toBe(false);
    expect(evaluateWarmupCandidateEligibility('发错了申请退款').ok).toBe(false);
    expect(evaluateWarmupCandidateEligibility('家人们扣1主播马上报号').ok).toBe(false);
    expect(evaluateWarmupCandidateEligibility('1号和2号尺寸差多少？').ok).toBe(true);

    const state = createDefaultStateBundle();
    const storeA = state.stores[0];
    state.filterConfig.warmupAccountNicknames = ['芷萱家具'];
    state.stores = state.stores.map((s) => ({
      ...s,
      filterConfig: { ...s.filterConfig, warmupAccountNicknames: ['芷萱家具'] },
    }));

    const ts = new Date('2026-12-17T20:10:00+08:00').getTime();
    const rawTopics: Parameters<typeof buildDailyDigestReport>[0]['topics'] = [
      // Real buyers asking high-value short questions
      {
        id: 'd_r1',
        date: '2026-12-17',
        timestamp: ts,
        roomId: 'room_a',
        roomTitle: `${storeA.name}的直播间`,
        storeId: storeA.id,
        storeName: storeA.name,
        operatorId: 'op1',
        operatorName: '运营1',
        author: '冰*****',
        text: '1号和2号尺寸差多少？',
        userTags: ['已加购'],
        topics: ['尺寸规格'],
        isQuestion: true,
      },
      {
        id: 'd_r2',
        date: '2026-12-17',
        timestamp: ts + 60_000,
        roomId: 'room_a',
        roomTitle: `${storeA.name}的直播间`,
        storeId: storeA.id,
        storeName: storeA.name,
        operatorId: 'op1',
        operatorName: '运营1',
        author: '阿*****',
        text: '1号和2号尺寸差多少',
        topics: ['尺寸规格'],
        isQuestion: true,
      },
      {
        id: 'd_r3',
        date: '2026-12-17',
        timestamp: ts + 80_000,
        roomId: 'room_a',
        roomTitle: `${storeA.name}的直播间`,
        storeId: storeA.id,
        storeName: storeA.name,
        operatorId: 'op1',
        operatorName: '运营1',
        author: '正*****',
        text: '1号背面贴墙稳不稳',
        topics: ['材质工艺'],
        isQuestion: true,
      },
      // Anchor reply to the top question (should enrich suggestedAnswer on FAQ candidate)
      {
        id: 'd_anc',
        date: '2026-12-17',
        timestamp: ts + 15_000,
        roomId: 'room_a',
        roomTitle: `${storeA.name}的直播间`,
        storeId: storeA.id,
        storeName: storeA.name,
        operatorId: 'op1',
        operatorName: '运营1',
        author: `${storeA.name.slice(0, 1)}*****`,
        text: '@冰*** 亲，1号宽1米、2号宽1米2，按家里预留墙宽选就行~',
        isAnchor: true,
        isQuestion: false,
        topics: ['尺寸规格'],
      },
      // Own small account asking repeatedly -> must be strictly excluded!
      {
        id: 'd_alt1',
        date: '2026-12-17',
        timestamp: ts + 100_000,
        roomId: 'room_a',
        roomTitle: `${storeA.name}的直播间`,
        storeId: storeA.id,
        storeName: storeA.name,
        operatorId: 'op1',
        operatorName: '运营1',
        author: '芷萱家具',
        text: '自己小号发的测试问题会排除吗？',
        topics: ['其他咨询'],
        isQuestion: true,
      },
      {
        id: 'd_alt2',
        date: '2026-12-17',
        timestamp: ts + 120_000,
        roomId: 'room_a',
        roomTitle: `${storeA.name}的直播间`,
        storeId: storeA.id,
        storeName: storeA.name,
        operatorId: 'op1',
        operatorName: '运营1',
        author: '芷萱家具',
        text: '自己小号发的测试问题会排除吗？',
        topics: ['其他咨询'],
        isQuestion: true,
      },
      // Vague filler & after-sales complaint -> must be rejected from warmup candidates
      {
        id: 'd_vague',
        date: '2026-12-17',
        timestamp: ts + 140_000,
        roomId: 'room_a',
        roomTitle: `${storeA.name}的直播间`,
        storeId: storeA.id,
        storeName: storeA.name,
        operatorId: 'op1',
        operatorName: '运营1',
        author: '小*****',
        text: '多少钱',
        topics: ['价格优惠'],
        isQuestion: true,
      },
      {
        id: 'd_bad',
        date: '2026-12-17',
        timestamp: ts + 160_000,
        roomId: 'room_a',
        roomTitle: `${storeA.name}的直播间`,
        storeId: storeA.id,
        storeName: storeA.name,
        operatorId: 'op1',
        operatorName: '运营1',
        author: '李*****',
        text: '发错了我要申请退款',
        topics: ['售后保障'],
        isQuestion: true,
      },
    ];

    const digest = buildDailyDigestReport({
      date: '2026-12-17',
      topics: rawTopics,
      teamState: state,
      generatedBy: 'tester',
      trigger: 'manual',
    });

    expect(digest.totalExcludedWarmupMessages).toBe(2);
    expect(digest.stores).toHaveLength(1);
    const st = digest.stores[0];
    expect(st.storeId).toBe(storeA.id);
    expect(st.excludedWarmupAccountCount).toBe(2);
    expect(st.excludedAnchorCount).toBe(1);
    expect(st.totalBuyerQuestions).toBe(5);
    expect(st.warmupCandidates.map((w) => w.text)).toEqual([
      '1号和2号尺寸差多少',
      '1号背面贴墙稳不稳',
    ]);
    expect(st.warmupCandidates[0].askCount).toBe(2);
    expect(st.warmupCandidates[0].uniqueBuyerCount).toBe(2);
    expect(st.warmupCandidates[0].highIntentCount).toBe(1);
    expect(st.warmupCandidates[0].mentionedLinkNos).toEqual(['1号', '2号']);
    expect(
      st.warmupCandidates.some((w) => w.text.includes('自己小号')),
    ).toBe(false);
    expect(st.faqCandidates[0].question).toContain('1号和2号尺寸差多少');
    expect(st.faqCandidates[0].suggestedAnswer).toContain('1号宽1米');

    // Regenerating preserves prior accepted/dismissed decisions
    st.warmupCandidates[0].status = 'accepted';
    st.warmupCandidates[1].status = 'dismissed';
    const regen = buildDailyDigestReport({
      date: '2026-12-17',
      topics: rawTopics,
      teamState: state,
      existingReport: digest,
      generatedBy: 'tester',
      trigger: 'manual',
    });
    expect(regen.stores[0].warmupCandidates[0].status).toBe('accepted');
    expect(regen.stores[0].warmupCandidates[1].status).toBe('dismissed');
    expect(regen.pendingWarmupCount).toBe(0);
  });

  it('links explaining product into user prompt (preserving system KV cache) and prioritizes matching warmups', () => {
    const state = createDefaultStateBundle();
    const llm = createDefaultLlmConfig();
    const comment = {
      id: 'c_exp_1',
      roomId: 'room_1',
      author: '买*****',
      text: '镜头面前这款多大尺寸？',
      timestamp: Date.now(),
      isQuestion: true,
      topics: ['尺寸规格'],
    };

    const msgsBase = buildModeratorMessages(comment, state.faqs, state.products, llm, [], state.knowledgeDocs);
    const msgsExplaining = buildModeratorMessages(
      comment,
      state.faqs,
      state.products,
      llm,
      [],
      state.knowledgeDocs,
      { explainingSummary: '3号链接 · 全实木落地衣帽架（到手价 ¥1559）' },
    );
    expect(msgsExplaining[0].content).toBe(msgsBase[0].content);
    expect(msgsExplaining[1].content).toContain('【主播当前正在讲解】3号链接 · 全实木落地衣帽架');

    const warmupBase = buildWarmupMessages(state.products, state.faqs, [], [], llm, state.knowledgeDocs);
    const warmupExplaining = buildWarmupMessages(
      state.products,
      state.faqs,
      [],
      [],
      llm,
      state.knowledgeDocs,
      { explainingSummary: '3号链接 · 全实木落地衣帽架（到手价 ¥1559）' },
    );
    expect(warmupExplaining[0].content).toBe(warmupBase[0].content);
    expect(warmupExplaining[1].content).toContain('【主播当前正在讲解】3号链接');

    const warmups = [
      { id: 'w1', category: '尺寸', text: '1号链接高度多少？', enabled: true },
      { id: 'w2', category: '材质', text: '5号链接什么木头？', enabled: true },
      { id: 'w3', category: '尺寸', text: '3号链接宽度1米还是1米2？', enabled: true },
      { id: 'w4', category: '发货', text: '一般多久发货？', enabled: true },
    ];
    const picked = pickWarmupSuggestions(warmups, [], [], 2, '', '3号链接');
    expect(picked[0].id).toBe('w3');
  });

  it('computes 90s warmup effectiveness, flags missing-parameter hot links, and formats Feishu/WeCom/DingTalk payloads', () => {
    const state = createDefaultStateBundle();
    const storeA = state.stores[0];
    const customWarmups = [
      { id: 'w_good', category: '尺寸', text: '3号链接高度多少？', enabled: true },
      { id: 'w_bad', category: '凑数', text: '主播今天几点下播？', enabled: true },
    ];
    state.warmups = customWarmups;
    storeA.warmups = customWarmups;
    state.products = [];
    storeA.products = [];
    state.filterConfig.warmupAccountNicknames = ['芷萱家具'];

    const t0 = new Date('2026-12-17T20:00:00+08:00').getTime();
    const topics: CloudTopicRecord[] = [
      // Real buyer triggered within 30s after w_good
      {
        id: 't_real_1',
        date: '2026-12-17',
        timestamp: t0 + 30_000,
        roomId: 'room_1',
        roomTitle: `${storeA.name}直播间`,
        storeId: storeA.id,
        storeName: storeA.name,
        operatorId: 'op1',
        operatorName: '运营1',
        author: '冰*****',
        text: '9号链接多大尺寸什么材质',
        topics: ['尺寸规格', '材质工艺'],
        isQuestion: true,
      },
      {
        id: 't_real_2',
        date: '2026-12-17',
        timestamp: t0 + 45_000,
        roomId: 'room_1',
        roomTitle: `${storeA.name}直播间`,
        storeId: storeA.id,
        storeName: storeA.name,
        operatorId: 'op1',
        operatorName: '运营1',
        author: '阿*****',
        text: '看看9号链接细节',
        topics: ['看货展示'],
        isQuestion: true,
      },
      // Own small account replies right after w_bad -> MUST NOT count as genuine buyer lift!
      {
        id: 't_own_alt',
        date: '2026-12-17',
        timestamp: t0 + 310_000,
        roomId: 'room_1',
        roomTitle: `${storeA.name}直播间`,
        storeId: storeA.id,
        storeName: storeA.name,
        operatorId: 'op1',
        operatorName: '运营1',
        author: '芷萱家具',
        text: '我也想问几点下播',
        topics: ['其他咨询'],
        isQuestion: true,
      },
    ];

    const events: OperatorActionEvent[] = [
      {
        id: 'ev1',
        sessionId: 'sess_1',
        operatorId: 'op1',
        operatorName: '运营1',
        date: '2026-12-17',
        timestamp: t0,
        roomId: 'room_1',
        roomTitle: `${storeA.name}直播间`,
        roleMode: 'warmup',
        storeId: storeA.id,
        storeName: storeA.name,
        actionType: 'warmup_fill',
        source: 'warmup',
        textPreview: '3号链接高度多少？',
      },
      {
        id: 'ev2',
        sessionId: 'sess_1',
        operatorId: 'op1',
        operatorName: '运营1',
        date: '2026-12-17',
        timestamp: t0 + 300_000,
        roomId: 'room_1',
        roomTitle: `${storeA.name}直播间`,
        roleMode: 'warmup',
        storeId: storeA.id,
        storeName: storeA.name,
        actionType: 'warmup_fill',
        source: 'warmup',
        textPreview: '主播今天几点下播？',
      },
      {
        id: 'ev3',
        sessionId: 'sess_1',
        operatorId: 'op1',
        operatorName: '运营1',
        date: '2026-12-17',
        timestamp: t0 + 600_000,
        roomId: 'room_1',
        roomTitle: `${storeA.name}直播间`,
        roleMode: 'warmup',
        storeId: storeA.id,
        storeName: storeA.name,
        actionType: 'warmup_fill',
        source: 'warmup',
        textPreview: '主播今天几点下播？',
      },
    ];

    const digest = buildDailyDigestReport({
      date: '2026-12-17',
      topics,
      events,
      teamState: state,
      generatedBy: 'tester',
      trigger: 'manual',
    });

    const st = digest.stores[0];
    const goodEff = st.warmupEffectiveness?.find((e) => e.inLibraryWarmupId === 'w_good');
    const badEff = st.warmupEffectiveness?.find((e) => e.inLibraryWarmupId === 'w_bad');
    expect(goodEff?.verdict).toBe('high_impact');
    expect(goodEff?.triggeredBuyerCount).toBe(2);
    expect(badEff?.verdict).toBe('low_impact');
    expect(badEff?.triggeredBuyerCount).toBe(0);
    expect(digest.lowImpactWarmupCount).toBe(1);

    const gap9 = st.missingProductGaps?.find((g) => g.linkIndex === 9);
    expect(gap9).toBeDefined();
    expect(gap9?.missingFields.length).toBeGreaterThanOrEqual(4);
    expect(digest.missingProductGapCount).toBeGreaterThanOrEqual(1);

    expect(detectWebhookPlatform('https://open.feishu.cn/open-apis/bot/v2/hook/abc')).toBe('feishu');
    expect(detectWebhookPlatform('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc')).toBe('wecom');
    expect(detectWebhookPlatform('https://oapi.dingtalk.com/robot/send?access_token=abc')).toBe('dingtalk');

    const feishuPayload = buildDailyDigestWebhookPayload(digest, {
      notifyWebhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc',
      notifyAdminBaseUrl: 'http://42.194.206.191:3900',
    });
    expect(feishuPayload.platform).toBe('feishu');
    expect(feishuPayload.body.msg_type).toBe('interactive');

    const wecomPayload = buildDailyDigestWebhookPayload(digest, {
      notifyWebhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc',
    });
    expect(wecomPayload.platform).toBe('wecom');
    expect(wecomPayload.body.msgtype).toBe('markdown');

    const dingPayload = buildDailyDigestWebhookPayload(digest, {
      notifyWebhookUrl: 'https://oapi.dingtalk.com/robot/send?access_token=abc',
    });
    expect(dingPayload.platform).toBe('dingtalk');
    expect(dingPayload.body.msgtype).toBe('markdown');
  });
});

describe('Round-2 shared core fixes (LLM parser, FAQ matcher, KPI idle gaps, bundle providers)', () => {
  it('recovers replies from truncated/malformed JSON without emitting structural JSON lines', async () => {
    const truncated = '{\n  "replies": [\n    "亲，这款香槟金现货发出哦~",\n    "2号链接可选奶油白和香槟金",\n    "截断未闭合的一半';
    const parsed = parseDraftReplies(truncated, 60, 3);
    expect(parsed).toEqual(['亲，这款香槟金现货发出哦~', '2号链接可选奶油白和香槟金']);
    expect(parsed.some((r) => /"?replies"?\s*:|[\[\]{}]/.test(r))).toBe(false);

    const trailingComma = '{"replies": ["亲，48小时内发出~", "支持七天无理由退换",]}';
    expect(parseDraftReplies(trailingComma, 60, 3)).toEqual([
      '亲，48小时内发出~',
      '支持七天无理由退换',
    ]);

    const quotedLines = '{\n"replies": [\n"亲，承重很稳的",\n]\n}';
    expect(parseDraftReplies(quotedLines, 60, 3)).toEqual(['亲，承重很稳的']);

    const errResp = new Response(
      JSON.stringify({ error: { message: 'Upstream quota exceeded' } }),
      { status: 429, headers: { 'Content-Type': 'application/json' } },
    );
    const sseParsed = await parseSseStream(errResp, Date.now() - 10);
    expect(sseParsed.rawError).toBe('Upstream quota exceeded');
  });

  it('does not false-match 1-3 char strings like "怎么" or "好的" in matchFaqs', () => {
    const state = createDefaultStateBundle();
    expect(matchFaqs('怎么', state.faqs)).toEqual([]);
    expect(matchFaqs('好的', state.faqs)).toEqual([]);
    expect(matchFaqs('吗', state.faqs)).toEqual([]);
    // Real full/substantial questions still match accurately
    const matches = matchFaqs('有金色的杆吗', state.faqs);
    expect(matches.length).toBeGreaterThan(0);
    expect(matches[0].faq.id).toBe('faq_color');
  });

  it('detects >2h continuous slacking while online without penalizing offline breaks', () => {
    const t0 = 1_700_000_000_000;
    const events: OperatorActionEvent[] = [];
    // Continuous online span of 2h30m (heartbeats every 5 min) with only 1 op at start & 1 op at end
    events.push({
      id: 'op_start',
      sessionId: 'sess_long_slack',
      operatorId: 'emp_1',
      operatorName: '员工甲',
      date: '2026-12-18',
      timestamp: t0,
      roomId: 'r1',
      roomTitle: '测试间',
      roleMode: 'admin',
      actionType: 'reply_fill',
    });
    for (let m = 5; m <= 145; m += 5) {
      events.push({
        id: `hb_${m}`,
        sessionId: 'sess_long_slack',
        operatorId: 'emp_1',
        operatorName: '员工甲',
        date: '2026-12-18',
        timestamp: t0 + m * 60_000,
        roomId: 'r1',
        roomTitle: '测试间',
        roleMode: 'admin',
        actionType: 'heartbeat',
      });
    }
    events.push({
      id: 'op_end',
      sessionId: 'sess_long_slack',
      operatorId: 'emp_1',
      operatorName: '员工甲',
      date: '2026-12-18',
      timestamp: t0 + 150 * 60_000,
      roomId: 'r1',
      roomTitle: '测试间',
      roleMode: 'admin',
      actionType: 'reply_fill',
    });

    const summary = computeOperatorKpi(events, { slackingIdleMinutes: 10 });
    expect(summary.rows).toHaveLength(1);
    expect(summary.rows[0].maxIdleGapMinutes).toBe(150);
    expect(summary.rows[0].slackingAlertCount).toBeGreaterThanOrEqual(1);
    expect(summary.rows[0].status).toBe('slacking');

    // Offline gap of 4 hours (no heartbeats at all) between two short active spans should NOT count as slacking
    const offlineEvents: OperatorActionEvent[] = [
      {
        id: 'off_1',
        sessionId: 'sess_split',
        operatorId: 'emp_2',
        operatorName: '员工乙',
        date: '2026-12-18',
        timestamp: t0,
        roomId: 'r1',
        roomTitle: '测试间',
        roleMode: 'admin',
        actionType: 'reply_fill',
      },
      {
        id: 'off_2',
        sessionId: 'sess_split',
        operatorId: 'emp_2',
        operatorName: '员工乙',
        date: '2026-12-18',
        timestamp: t0 + 2 * 60_000,
        roomId: 'r1',
        roomTitle: '测试间',
        roleMode: 'admin',
        actionType: 'reply_fill',
      },
      {
        id: 'off_3',
        sessionId: 'sess_split',
        operatorId: 'emp_2',
        operatorName: '员工乙',
        date: '2026-12-18',
        timestamp: t0 + 4 * 3600_000,
        roomId: 'r1',
        roomTitle: '测试间',
        roleMode: 'admin',
        actionType: 'reply_fill',
      },
      {
        id: 'off_4',
        sessionId: 'sess_split',
        operatorId: 'emp_2',
        operatorName: '员工乙',
        date: '2026-12-18',
        timestamp: t0 + 4 * 3600_000 + 2 * 60_000,
        roomId: 'r1',
        roomTitle: '测试间',
        roleMode: 'admin',
        actionType: 'reply_fill',
      },
    ];
    const offlineSummary = computeOperatorKpi(offlineEvents, { slackingIdleMinutes: 10 });
    expect(offlineSummary.rows[0].maxIdleGapMinutes).toBe(2);
    expect(offlineSummary.rows[0].slackingAlertCount).toBe(0);
  });

  it('keeps multiple custom openai-compatible profiles distinct when merging provider bundles', () => {
    const base = createDefaultStateBundle();
    const customA = {
      ...base.llmProfiles[0],
      id: 'custom_a',
      label: '自定义网关A',
      preset: 'openai-compatible' as const,
      baseUrl: 'https://gateway-a.example.com/v1',
      model: 'model-a',
      apiKey: 'sk-local-a',
    };
    const customB = {
      ...base.llmProfiles[0],
      id: 'custom_b',
      label: '自定义网关B',
      preset: 'openai-compatible' as const,
      baseUrl: 'https://gateway-b.example.com/v1',
      model: 'model-b',
      apiKey: 'sk-remote-b',
    };
    const current = {
      ...base,
      llmProfiles: [...base.llmProfiles, customA],
    };
    const exported = exportConfigBundle(
      {
        ...base,
        llmProfiles: [
          ...base.llmProfiles,
          { ...customA, apiKey: '' },
          customB,
        ],
        activeLlmProfileId: 'custom_b',
        llmConfig: {
          ...base.llmConfig,
          preset: 'openai-compatible',
          baseUrl: customB.baseUrl,
          model: customB.model,
          apiKey: customB.apiKey,
        },
      },
      { sections: ['llmProviders'], includeApiKeys: true },
    );

    const merged = applyConfigBundleImport(current, exported, {
      mode: 'merge',
      selectedSections: ['llmProviders'],
      preserveLocalApiKeys: true,
    });
    const profA = merged.nextState.llmProfiles.find((p) => p.id === 'custom_a');
    const profB = merged.nextState.llmProfiles.find((p) => p.id === 'custom_b');
    expect(profA).toBeDefined();
    expect(profB).toBeDefined();
    expect(profA?.baseUrl).toBe('https://gateway-a.example.com/v1');
    expect(profA?.apiKey).toBe('sk-local-a');
    expect(profB?.baseUrl).toBe('https://gateway-b.example.com/v1');
    expect(profB?.apiKey).toBe('sk-remote-b');
  });
});
