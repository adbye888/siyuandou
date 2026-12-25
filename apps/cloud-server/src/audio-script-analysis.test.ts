import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultLlmProfile,
  createDefaultStateBundle,
  createStoreProfile,
  formatDateKey,
  type AudioChunkRecord,
  type AudioScriptAnalysisResult,
  type CloudLiveProductRecord,
  type CloudTopicRecord,
} from '@douyin-assistant/shared';
import { AudioSessionsStore } from './audio-sessions-store.js';
import {
  analyzeAudioSessionWithLlm,
  buildAudioScriptPrompt,
  LONG_AUDIO_SINGLE_SHOT_MAX_SEC,
  MAX_MAP_GROUPS,
} from './audio-script-analysis.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('AudioSessionsStore and dual-mode AI script analyzer', () => {
  it('runs single-shot competitor_deconstruct, flags forbidden script phrases, and blocks violating FAQ suggestions', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'audio-store-'));
    tempDirs.push(dir);
    const store = new AudioSessionsStore(dir);
    const session = store.createSession({
      mode: 'competitor_deconstruct',
      createdByUserId: 'user_admin',
      createdByName: '管理员',
      roomId: 'room-peer',
      roomTitle: '同行头部衣帽架直播间',
      competitorLabel: '头部同行A',
    });
    store.appendChunk(session.id, {
      chunkIndex: 0,
      startOffsetSec: 0,
      endOffsetSec: 75,
      durationSec: 75,
      transcriptText: '姐妹们今天最后十单只要99带走，纯橡木的',
      asrAccountId: 'a1',
      asrAccountName: '号1',
      asrEngine: 'flash',
      status: 'transcribed',
      createdAt: Date.now(),
    });
    const fullSession = store.getSession(session.id)!;

    const state = createDefaultStateBundle();
    state.llmConfig.apiKey = 'test-key';
    state.llmConfig.forbiddenPhrases = ['全网最低价', '永久质保'];
    state.products = [
      {
        id: 'prod-1',
        linkNo: '3号链接',
        name: '北美黑胡桃实木衣帽架',
        priceInfo: '到手价 ¥599',
        material: '北美黑胡桃实木',
        dimensions: '175cm',
        colors: '胡桃色',
        weightCapacity: '50kg',
        courier: '顺丰',
        shipFrom: '浙江',
        shipTime: '48小时',
        freeShipping: '包邮',
        installationInfo: '免工具快装',
        afterSales: '7天无理由',
        specs: '',
        shippingInfo: '',
        sellingPoints: '加粗立柱不晃',
        enabled: true,
      },
    ];

    const chatExecutor = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      latencyMs: 100,
      thinkingEnabled: false,
      streamed: false,
      url: 'http://mock',
      rawText: JSON.stringify({
        summary: '同行以紧迫感逼单，但价位偏低端；已替换为我家黑胡桃高客单价值锚点。',
        structureBreakdown: [
          {
            stage: '逼单收口',
            originalExcerpt: '最后十单99',
            technique: '稀缺逼单',
            strengthOrIssue: '不能抄低价',
          },
        ],
        diagnosis: [
          {
            category: 'compliance_risk',
            title: '禁止抄低价',
            detail: '我家客单599需讲材质价值',
            evidence: '到手价 ¥599',
          },
        ],
        rewrittenScripts: [
          {
            title: '2分钟过款版',
            productLinkNo: '3号链接',
            productName: '北美黑胡桃实木衣帽架',
            scenarioTag: '完整过款',
            durationHint: '2分钟',
            scriptBody: '家人们看3号链接北美黑胡桃实木衣帽架，今天全网最低价599包邮带走',
            deliveryTips: '摸木纹近景展示',
            comparisonFromOriginal: '把低价逼单改为材质价值锚定',
          },
        ],
        suggestedFaqs: [
          {
            category: '材质',
            question: '承重多少',
            keywords: ['承重'],
            answer: '亲，这款加粗黑胡桃实木承重50kg很稳的。',
            reason: '承重核心卖点',
          },
          {
            category: '售后',
            question: '保修多久',
            keywords: ['质保'],
            answer: '亲，支持永久质保放心拍。',
            reason: '打消顾虑',
          },
        ],
        suggestedShortcuts: [
          {
            category: '过款',
            title: '材质卖点',
            content: '3号北美黑胡桃实木，承重50kg免工具快装，到手599包邮。',
          },
          {
            category: '承诺',
            title: '违规快捷语',
            content: '今天全网最低价，拍下享永久质保！',
          },
        ],
      }),
    });

    const result = await analyzeAudioSessionWithLlm({
      session: fullSession,
      state,
      targetStoreId: state.activeStoreId,
      targetProductIds: ['prod-1'],
      createdBy: '管理员',
      chatExecutor,
    });

    expect(result.mode).toBe('competitor_deconstruct');
    expect(result.pipelineMode).toBe('single_shot');
    expect(result.rewrittenScripts[0].complianceWarnings).toContain('全网最低价');
    // Violating FAQ ("永久质保") and violating shortcut must be filtered out and counted
    expect(result.suggestedFaqs).toHaveLength(1);
    expect(result.suggestedShortcuts).toHaveLength(1);
    expect(result.blockedComplianceCount).toBe(3);
    expect(chatExecutor).toHaveBeenCalledTimes(1);

    const promptBody = chatExecutor.mock.calls[0][0].messages.map((m: { content: string }) => m.content).join('\n');
    expect(promptBody).toContain('北美黑胡桃实木衣帽架');
    expect(promptBody).toContain('到手价 ¥599');
    expect(promptBody).toContain('100%');
  });

  it('switches to two-stage Map-Reduce automatically when selected chunks exceed 30 minutes (1800s)', async () => {
    expect(LONG_AUDIO_SINGLE_SHOT_MAX_SEC).toBe(1800);
    const dir = mkdtempSync(resolve(tmpdir(), 'audio-long-'));
    tempDirs.push(dir);
    const store = new AudioSessionsStore(dir);
    const session = store.createSession({
      mode: 'own_review',
      createdByUserId: 'user_admin',
      createdByName: '管理员',
      storeId: 'store-1',
      storeName: '主店',
      roomId: 'r1',
      roomTitle: '自家直播间',
    });
    for (let i = 0; i < 25; i++) {
      const chunk: AudioChunkRecord = {
        chunkIndex: i,
        startOffsetSec: i * 80,
        endOffsetSec: (i + 1) * 80,
        durationSec: 80,
        transcriptText: `第${i + 1}段主播讲解实木衣帽架细节与价格`,
        asrAccountId: 'a1',
        asrAccountName: '号1',
        asrEngine: 'flash',
        status: 'transcribed',
        createdAt: Date.now(),
      };
      store.appendChunk(session.id, chunk);
    }
    const state = createDefaultStateBundle();
    state.llmConfig.apiKey = 'test-key';
    const stages: string[] = [];
    const chatExecutor = vi.fn().mockImplementation(async ({ messages }) => {
      const sys = messages[0]?.content || '';
      if (sys.includes('分段提炼')) {
        return {
          ok: true,
          status: 200,
          latencyMs: 20,
          thinkingEnabled: false,
          streamed: false,
          url: 'http://mock',
          rawText: '本段要点：强调了实木材质，缺少安装说明。',
        };
      }
      return {
        ok: true,
        status: 200,
        latencyMs: 30,
        thinkingEnabled: false,
        streamed: false,
        url: 'http://mock',
        rawText: JSON.stringify({
          summary: '整场复盘完成',
          structureBreakdown: [],
          diagnosis: [],
          rewrittenScripts: [
            {
              title: '开场版',
              scenarioTag: '开场留人',
              durationHint: '30秒',
              scriptBody: '欢迎来到直播间，看3号实木衣帽架',
              deliveryTips: '语速明快',
            },
          ],
          suggestedFaqs: [],
          suggestedShortcuts: [],
        }),
      };
    });

    const result = await analyzeAudioSessionWithLlm({
      session: store.getSession(session.id)!,
      state,
      targetStoreId: state.activeStoreId,
      createdBy: '管理员',
      onProgress: (_p, stage) => stages.push(stage),
      chatExecutor,
    });
    expect(result.pipelineMode).toBe('two_stage_map_reduce');
    expect(result.totalAudioDurationSec).toBe(2000);
    expect(chatExecutor.mock.calls.length).toBeGreaterThanOrEqual(3); // >=2 map + 1 reduce
    expect(stages.some((s) => s.includes('分段提炼'))).toBe(true);
  });

  it('supports AudioSessionsStore CRUD, chunk editing, date/store/mode filters, and corrupt JSON quarantine recovery', () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'audio-crud-'));
    tempDirs.push(dir);
    const store = new AudioSessionsStore(dir);

    const tsDay1 = Date.UTC(2026, 11, 24, 12, 0, 0);
    const tsDay2 = Date.UTC(2026, 11, 25, 12, 0, 0);

    const s1 = store.createSession({
      mode: 'own_review',
      createdByUserId: 'u_admin',
      createdByName: '管理员',
      storeId: 'store_a',
      storeName: '店铺A',
      roomId: 'room_a',
      roomTitle: '直播间A',
      startedAt: tsDay1,
    });
    const s2 = store.createSession({
      mode: 'competitor_deconstruct',
      createdByUserId: 'u_op',
      createdByName: '运营B',
      roomId: 'room_b',
      roomTitle: '同行直播间B',
      competitorLabel: '竞品B',
      startedAt: tsDay2,
    });

    store.appendChunk(s1.id, {
      chunkIndex: 0,
      startOffsetSec: 0,
      endOffsetSec: 60,
      durationSec: 60,
      transcriptText: '原始转写文本',
      explainingProduct: { linkNo: '1号链接', title: '胡桃木架', productId: 'p1' },
      asrAccountId: 'acc1',
      asrAccountName: '号1',
      asrEngine: 'flash',
      status: 'transcribed',
      createdAt: tsDay1,
    });

    const edited = store.updateChunkText(s1.id, 0, '人工校对后的精准文本');
    expect(edited?.chunks[0].status).toBe('edited');
    expect(edited?.chunks[0].editedText).toBe('人工校对后的精准文本');
    expect(edited?.totalCharCount).toBe('人工校对后的精准文本'.length);
    expect(edited?.explainingLinks).toEqual(['1号链接']);

    const finished = store.finishSession(s1.id, 'completed', '手动停止');
    expect(finished?.status).toBe('completed');
    expect(finished?.stopReason).toBe('手动停止');
    expect(finished?.endedAt).toBeTypeOf('number');

    expect(store.listSessions({ mode: 'own_review' }).map((s) => s.id)).toEqual([s1.id]);
    expect(store.listSessions({ storeId: 'store_a' }).map((s) => s.id)).toEqual([s1.id]);
    expect(store.listSessions({ userId: 'u_op' }).map((s) => s.id)).toEqual([s2.id]);
    expect(store.listSessions({ date: formatDateKey(tsDay1) }).map((s) => s.id)).toEqual([s1.id]);

    // Save, list, get, delete analysis
    const analysis: AudioScriptAnalysisResult = {
      id: 'ana_1',
      sessionId: s1.id,
      mode: 'own_review',
      pipelineMode: 'single_shot',
      createdAt: tsDay1,
      createdBy: '管理员',
      model: 'mock-model',
      targetStoreId: 'store_a',
      targetStoreName: '店铺A',
      targetProductIds: ['p1'],
      selectedChunkIndexes: [0],
      totalAudioDurationSec: 60,
      summary: '测试分析',
      structureBreakdown: [],
      diagnosis: [],
      rewrittenScripts: [],
      suggestedFaqs: [],
      suggestedShortcuts: [],
      blockedComplianceCount: 0,
    };
    store.saveAnalysis(analysis);
    expect(store.getAnalysis('ana_1')?.summary).toBe('测试分析');
    expect(store.listAnalyses(s1.id)).toHaveLength(1);
    expect(store.listAnalyses(s2.id)).toHaveLength(0);
    expect(store.deleteAnalysis('ana_1')).toBe(true);
    expect(store.getAnalysis('ana_1')).toBeNull();

    // Ensure no WAV files exist anywhere on disk
    const sessionFiles = readdirSync(resolve(dir, 'audio-sessions'));
    expect(sessionFiles.some((f) => f.endsWith('.wav'))).toBe(false);
    expect(readFileSync(resolve(dir, 'audio-sessions', `${s1.id}.json`), 'utf8')).toContain(
      '人工校对后的精准文本',
    );

    expect(store.deleteSession(s2.id)).toBe(true);
    expect(store.getSession(s2.id)).toBeNull();
    expect(store.deleteSession('missing')).toBe(false);

    // Corrupt index.json and audio-analyses.json are quarantined, not silently wiped
    writeFileSync(resolve(dir, 'audio-sessions', 'index.json'), '{bad json', 'utf8');
    writeFileSync(resolve(dir, 'audio-analyses.json'), '{"not":"an array"}', 'utf8');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const recovered = new AudioSessionsStore(dir);
    warnSpy.mockRestore();

    expect(recovered.listSessions()).toEqual([]);
    expect(recovered.listAnalyses()).toEqual([]);
    expect(
      readdirSync(resolve(dir, 'audio-sessions')).some((f) => f.startsWith('index.json.corrupt-')),
    ).toBe(true);
    expect(
      readdirSync(dir).some((f) => f.startsWith('audio-analyses.json.corrupt-')),
    ).toBe(true);
    // Individual session file remains intact on disk
    expect(existsSync(resolve(dir, 'audio-sessions', `${s1.id}.json`))).toBe(true);
  });

  it('injects non-warmup buyer questions, live funnel diagnostics in own_review, and applies llmProfileId override with fallback', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'audio-own-'));
    tempDirs.push(dir);
    const store = new AudioSessionsStore(dir);
    const session = store.createSession({
      mode: 'own_review',
      createdByUserId: 'u_admin',
      createdByName: '管理员',
      storeId: 'store_custom',
      storeName: '极简家居旗舰店',
      roomId: 'room_1',
      roomTitle: '自播测试场',
    });
    store.appendChunk(session.id, {
      chunkIndex: 0,
      startOffsetSec: 0,
      endOffsetSec: 120,
      durationSec: 120,
      transcriptText: '原始错字文本',
      editedText: '校对后自播口播：这款衣帽架放在玄关很省空间',
      asrAccountId: 'a1',
      asrAccountName: '号1',
      asrEngine: 'flash',
      status: 'edited',
      createdAt: Date.now(),
    });

    const baseState = createDefaultStateBundle();
    const customStore = createStoreProfile({
      id: 'store_custom',
      name: '极简家居旗舰店',
      cloneFrom: baseState,
    });
    customStore.products = [
      {
        id: 'p_rack',
        linkNo: '2号链接',
        name: '极简碳钢落地衣帽架',
        priceInfo: '到手价 ¥299',
        material: '加厚碳钢烤漆',
        dimensions: '170x40cm',
        colors: '奶白色/曜石黑',
        weightCapacity: '40kg',
        courier: '中通',
        shipFrom: '广东佛山',
        shipTime: '24小时',
        freeShipping: '全国包邮',
        installationInfo: '10分钟快装送工具',
        afterSales: '质保3年免费补件',
        specs: '',
        shippingInfo: '',
        sellingPoints: '底部大理石配重不倒',
        enabled: true,
      },
    ];
    customStore.filterConfig.warmupAccountNicknames = ['暖场托号'];

    const primaryProfile = {
      ...createDefaultLlmProfile('deepseek'),
      id: 'prof_primary',
      label: '主用DeepSeek',
      apiKey: 'sk-primary',
      model: 'deepseek-chat',
    };
    const fallbackProfile = {
      ...createDefaultLlmProfile('siliconflow'),
      id: 'prof_fallback',
      label: '备用通道',
      apiKey: 'sk-fallback',
      model: 'Qwen/Qwen2.5-72B',
    };
    const state = {
      ...baseState,
      stores: [...baseState.stores, customStore],
      llmProfiles: [...baseState.llmProfiles, primaryProfile, fallbackProfile],
      llmConfig: {
        ...baseState.llmConfig,
        apiKey: 'sk-default',
        fallbackEnabled: true,
        fallbackProfileId: 'prof_fallback',
        retryCount: 0,
        retryDelayMs: 0,
      },
    };

    const topics: CloudTopicRecord[] = [
      {
        id: 't1',
        date: '2026-12-25',
        timestamp: 1000,
        roomId: 'room_1',
        roomTitle: '自播测试场',
        author: '真买家1',
        text: '2号链接安装麻烦吗一个人能装吗',
        isQuestion: true,
        topics: ['安装'],
        operatorId: 'op1',
        operatorName: '场控1',
        storeId: 'store_custom',
      },
      {
        id: 't2',
        date: '2026-12-25',
        timestamp: 2000,
        roomId: 'room_1',
        roomTitle: '自播测试场',
        author: '暖场托号',
        isWarmupAccount: true,
        messageKind: 'warmup_account',
        text: '暖场托发的假问题绝对不能进Prompt',
        isQuestion: true,
        topics: ['测试'],
        operatorId: 'op1',
        operatorName: '场控1',
        storeId: 'store_custom',
      },
    ];

    const liveProducts: CloudLiveProductRecord[] = [
      {
        id: 'lp1',
        date: '2026-12-25',
        roomId: 'room_1',
        roomTitle: '自播测试场',
        storeId: 'store_custom',
        linkIndex: 2,
        linkNo: '2号链接',
        productId: 'dy_prod_2',
        thumbnailUrl: 'https://example.com/thumb.jpg',
        title: '极简碳钢落地衣帽架',
        minPriceYuan: 299,
        exposureUcnt: 500,
        clickUcnt: 90,
        createUcnt: 10,
        payUcnt: 2,
        payOrderNum: 2,
        payOrderGmvYuan: 598,
        updatedAt: 2500,
        syncedAt: 3000,
      },
    ];

    const chatExecutor = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 502,
        latencyMs: 50,
        thinkingEnabled: false,
        streamed: false,
        url: 'http://primary',
        rawText: '',
        error: 'HTTP 502 Bad Gateway',
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        latencyMs: 80,
        thinkingEnabled: false,
        streamed: false,
        url: 'http://fallback',
        rawText: JSON.stringify({
          summary: '已补充安装与下单转化痛点话术',
          structureBreakdown: [],
          diagnosis: [
            {
              category: 'conversion_gap',
              title: '下单未付流失较高',
              detail: '需强调10分钟快装与质保3年',
              evidence: '下单未付流失',
            },
          ],
          rewrittenScripts: [
            {
              title: '防流失版',
              productLinkNo: '2号链接',
              productName: '极简碳钢落地衣帽架',
              scenarioTag: '痛点答疑',
              durationHint: '45秒',
              scriptBody: '姐妹们2号链接自带安装工具，10分钟搞定，还有3年质保免费补件！',
            },
          ],
          suggestedFaqs: [],
          suggestedShortcuts: [],
        }),
      });

    const result = await analyzeAudioSessionWithLlm({
      session: store.getSession(session.id)!,
      state,
      targetStoreId: 'store_custom',
      llmProfileId: 'prof_primary',
      topics,
      liveProducts,
      createdBy: '管理员',
      chatExecutor,
    });

    expect(chatExecutor).toHaveBeenCalledTimes(2);
    // First attempt used prof_primary, second attempt fell back to prof_fallback
    expect(chatExecutor.mock.calls[0][0].config.model).toBe('deepseek-chat');
    expect(chatExecutor.mock.calls[0][0].config.apiKey).toBe('sk-primary');
    expect(chatExecutor.mock.calls[1][0].config.model).toBe('Qwen/Qwen2.5-72B');
    expect(chatExecutor.mock.calls[1][0].config.apiKey).toBe('sk-fallback');
    expect(result.model).toBe('Qwen/Qwen2.5-72B');
    expect(result.llmProfileId).toBe('prof_primary');
    expect(result.targetStoreName).toBe('极简家居旗舰店');

    const promptText = chatExecutor.mock.calls[0][0].messages
      .map((m: { content: string }) => m.content)
      .join('\n');
    expect(promptText).toContain('校对后自播口播：这款衣帽架放在玄关很省空间');
    expect(promptText).not.toContain('原始错字文本');
    expect(promptText).toContain('2号链接安装麻烦吗一个人能装吗');
    expect(promptText).not.toContain('暖场托发的假问题绝对不能进Prompt');
    expect(promptText).toContain('下单未付流失');
    expect(promptText).toContain('加厚碳钢烤漆');
  });

  it('builds prompt cleanly with buildAudioScriptPrompt for both modes', () => {
    const store = new AudioSessionsStore(mkdtempSync(resolve(tmpdir(), 'audio-prompt-')));
    tempDirs.push(store.dataDir);
    const session = store.createSession({
      mode: 'competitor_deconstruct',
      createdByUserId: 'u1',
      createdByName: '管理员',
      roomId: 'r1',
      roomTitle: '同行测试',
      competitorLabel: '同行甲',
    });
    const messages = buildAudioScriptPrompt({
      session,
      chunks: [
        {
          chunkIndex: 0,
          startOffsetSec: 0,
          endOffsetSec: 30,
          durationSec: 30,
          transcriptText: '同行开场话术',
          asrAccountId: 'a1',
          asrAccountName: '号1',
          asrEngine: 'flash',
          status: 'transcribed',
          createdAt: Date.now(),
        },
      ],
      mode: 'competitor_deconstruct',
      targetStoreName: '测试店',
      targetProducts: [],
      forbiddenPhrases: ['第一名'],
    });
    expect(messages).toHaveLength(2);
    expect(messages[0].role).toBe('system');
    expect(messages[1].role).toBe('user');
    expect(messages[0].content).toContain('第一名');
    expect(messages[1].content).toContain('同行甲');
  });

  it('respects selectedChunkIndexes and groups Map stage by explainingProduct when > 1800s', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'audio-select-'));
    tempDirs.push(dir);
    const store = new AudioSessionsStore(dir);
    const session = store.createSession({
      mode: 'own_review',
      createdByUserId: 'u1',
      createdByName: '管理员',
      roomId: 'r1',
      roomTitle: '分品讲解场',
    });
    for (let i = 0; i < 4; i += 1) {
      store.appendChunk(session.id, {
        chunkIndex: i,
        startOffsetSec: i * 600,
        endOffsetSec: (i + 1) * 600,
        durationSec: 600,
        transcriptText: `片段${i}讲解内容`,
        explainingProduct: { linkNo: i < 2 ? '1号链接' : '2号链接', title: i < 2 ? '产品A' : '产品B' },
        asrAccountId: 'a1',
        asrAccountName: '号1',
        asrEngine: 'flash',
        status: 'transcribed',
        createdAt: Date.now(),
      });
    }

    const state = createDefaultStateBundle();
    state.llmConfig.apiKey = 'test-key';

    const chatExecutor = vi.fn().mockImplementation(async ({ messages }) => {
      const sys = messages[0]?.content || '';
      if (sys.includes('分段提炼')) {
        return {
          ok: true,
          status: 200,
          latencyMs: 10,
          thinkingEnabled: false,
          streamed: false,
          url: 'http://mock',
          rawText: '分段摘要要点',
        };
      }
      return {
        ok: true,
        status: 200,
        latencyMs: 10,
        thinkingEnabled: false,
        streamed: false,
        url: 'http://mock',
        rawText: JSON.stringify({
          summary: 'OK',
          structureBreakdown: [],
          diagnosis: [],
          rewrittenScripts: [],
          suggestedFaqs: [],
          suggestedShortcuts: [],
        }),
      };
    });

    // Subset <= 1800s => single_shot
    const shortSubset = await analyzeAudioSessionWithLlm({
      session: store.getSession(session.id)!,
      state,
      targetStoreId: state.activeStoreId,
      selectedChunkIndexes: [0, 1],
      createdBy: '管理员',
      chatExecutor,
    });
    expect(shortSubset.pipelineMode).toBe('single_shot');
    expect(shortSubset.selectedChunkIndexes).toEqual([0, 1]);
    expect(shortSubset.totalAudioDurationSec).toBe(1200);
    expect(chatExecutor).toHaveBeenCalledTimes(1);

    chatExecutor.mockClear();

    // All 4 chunks = 2400s (>1800s) with 2 products => 2 map calls + 1 reduce call = 3
    const fullLong = await analyzeAudioSessionWithLlm({
      session: store.getSession(session.id)!,
      state,
      targetStoreId: state.activeStoreId,
      createdBy: '管理员',
      chatExecutor,
    });
    expect(fullLong.pipelineMode).toBe('two_stage_map_reduce');
    expect(fullLong.totalAudioDurationSec).toBe(2400);
    expect(chatExecutor).toHaveBeenCalledTimes(3);
    expect(chatExecutor.mock.calls[0][0].messages[1].content).toContain('1号链接');
    expect(chatExecutor.mock.calls[1][0].messages[1].content).toContain('2号链接');
  });

  it('safely ignores null/non-object elements in LLM output arrays and omits unknown llmProfileId', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'audio-malformed-'));
    tempDirs.push(dir);
    const store = new AudioSessionsStore(dir);
    const session = store.createSession({
      mode: 'own_review',
      createdByUserId: 'u1',
      createdByName: '管理员',
      roomId: 'r1',
      roomTitle: '测试场',
    });
    store.appendChunk(session.id, {
      chunkIndex: 0,
      startOffsetSec: 0,
      endOffsetSec: 90,
      durationSec: 90,
      transcriptText: '实木衣帽架承重很好',
      asrAccountId: 'a1',
      asrAccountName: '号1',
      asrEngine: 'flash',
      status: 'transcribed',
      createdAt: Date.now(),
    });

    const state = createDefaultStateBundle();
    state.llmConfig.apiKey = 'test-key';

    const chatExecutor = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      latencyMs: 20,
      thinkingEnabled: false,
      streamed: false,
      url: 'http://mock',
      rawText: JSON.stringify({
        summary: '容错测试通过',
        structureBreakdown: [
          null,
          'bad-string',
          ['nested-array'],
          { stage: '开场', originalExcerpt: '承重很好', technique: '卖点前置', strengthOrIssue: '有效' },
        ],
        diagnosis: [null, 123, { category: 'pacing_issue', title: '节奏好', detail: '继续保持' }],
        rewrittenScripts: [
          null,
          ['bad'],
          { title: '精简版', scenarioTag: '过款', durationHint: '30秒', scriptBody: '实木稳固不摇晃' },
        ],
        suggestedFaqs: [
          null,
          { category: '材质', question: '稳不稳', keywords: ['稳'], answer: '亲，很稳不晃。', reason: '高频' },
        ],
        suggestedShortcuts: [
          null,
          'bad',
          { category: '过款', title: '稳固', content: '实木底盘稳固不摇晃', reason: '核心卖点' },
        ],
      }),
    });

    const result = await analyzeAudioSessionWithLlm({
      session: store.getSession(session.id)!,
      state,
      targetStoreId: state.activeStoreId,
      llmProfileId: 'non_existent_profile_id',
      createdBy: '管理员',
      chatExecutor,
    });

    expect(result.structureBreakdown).toHaveLength(1);
    expect(result.diagnosis).toHaveLength(1);
    expect(result.rewrittenScripts).toHaveLength(1);
    expect(result.suggestedFaqs).toHaveLength(1);
    expect(result.suggestedShortcuts).toHaveLength(1);
    expect(result.llmProfileId).toBeUndefined();
  });

  it('coalesces tiny explainingProduct bursts and caps Map-stage calls at MAX_MAP_GROUPS on rapid switching', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'audio-cap-'));
    tempDirs.push(dir);
    const store = new AudioSessionsStore(dir);
    const session = store.createSession({
      mode: 'own_review',
      createdByUserId: 'u1',
      createdByName: '管理员',
      roomId: 'r1',
      roomTitle: '3小时高频切品场',
    });

    // 36 chunks x 300s = 10800s (3 hours), alternating product every chunk (>=180s each so coalescing alone would leave 36 groups)
    for (let i = 0; i < 36; i += 1) {
      store.appendChunk(session.id, {
        chunkIndex: i,
        startOffsetSec: i * 300,
        endOffsetSec: (i + 1) * 300,
        durationSec: 300,
        transcriptText: `第${i + 1}段切品讲解`,
        explainingProduct: { linkNo: `${(i % 5) + 1}号链接`, title: `商品${(i % 5) + 1}` },
        asrAccountId: 'a1',
        asrAccountName: '号1',
        asrEngine: 'flash',
        status: 'transcribed',
        createdAt: Date.now(),
      });
    }

    const state = createDefaultStateBundle();
    state.llmConfig.apiKey = 'test-key';

    const chatExecutor = vi.fn().mockImplementation(async ({ messages }) => {
      const sys = messages[0]?.content || '';
      if (sys.includes('分段提炼')) {
        return {
          ok: true,
          status: 200,
          latencyMs: 5,
          thinkingEnabled: false,
          streamed: false,
          url: 'http://mock',
          rawText: '阶段摘要',
        };
      }
      return {
        ok: true,
        status: 200,
        latencyMs: 5,
        thinkingEnabled: false,
        streamed: false,
        url: 'http://mock',
        rawText: JSON.stringify({
          summary: '长音频封顶完成',
          structureBreakdown: [],
          diagnosis: [],
          rewrittenScripts: [],
          suggestedFaqs: [],
          suggestedShortcuts: [],
        }),
      };
    });

    const result = await analyzeAudioSessionWithLlm({
      session: store.getSession(session.id)!,
      state,
      targetStoreId: state.activeStoreId,
      createdBy: '管理员',
      chatExecutor,
    });

    expect(result.pipelineMode).toBe('two_stage_map_reduce');
    // At most MAX_MAP_GROUPS map calls + 1 reduce call
    expect(chatExecutor.mock.calls.length).toBeLessThanOrEqual(MAX_MAP_GROUPS + 1);
    expect(chatExecutor.mock.calls.length).toBe(MAX_MAP_GROUPS + 1);

    // Also test tiny burst coalescing (<180s groups merge together instead of producing 1 call per chunk)
    const burstSession = store.createSession({
      mode: 'own_review',
      createdByUserId: 'u1',
      createdByName: '管理员',
      roomId: 'r2',
      roomTitle: '短片段切品场',
    });
    for (let i = 0; i < 20; i += 1) {
      store.appendChunk(burstSession.id, {
        chunkIndex: i,
        startOffsetSec: i * 100,
        endOffsetSec: (i + 1) * 100,
        durationSec: 100,
        transcriptText: `短切品${i + 1}`,
        explainingProduct: { linkNo: `${i + 1}号链接` },
        asrAccountId: 'a1',
        asrAccountName: '号1',
        asrEngine: 'flash',
        status: 'transcribed',
        createdAt: Date.now(),
      });
    }
    chatExecutor.mockClear();
    await analyzeAudioSessionWithLlm({
      session: store.getSession(burstSession.id)!,
      state,
      targetStoreId: state.activeStoreId,
      createdBy: '管理员',
      chatExecutor,
    });
    // 20 * 100s = 2000s coalesced into 2 x ~1000-1200s groups => 2 map + 1 reduce = 3 calls
    expect(chatExecutor).toHaveBeenCalledTimes(3);
  });

  it('removes ghost summary from index.json when getSession quarantines a corrupt session file', () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'audio-ghost-'));
    tempDirs.push(dir);
    const store = new AudioSessionsStore(dir);
    const s1 = store.createSession({
      mode: 'own_review',
      createdByUserId: 'u1',
      createdByName: '管理员',
      roomId: 'r1',
      roomTitle: '待损坏场次',
    });
    expect(store.listSessions().map((s) => s.id)).toEqual([s1.id]);

    // Corrupt the individual session file
    writeFileSync(resolve(dir, 'audio-sessions', `${s1.id}.json`), '{broken-json', 'utf8');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const loaded = store.getSession(s1.id);
    warnSpy.mockRestore();

    expect(loaded).toBeNull();
    expect(store.listSessions()).toEqual([]);
    const persistedIndex = JSON.parse(readFileSync(resolve(dir, 'audio-sessions', 'index.json'), 'utf8'));
    expect(persistedIndex).toEqual([]);
    expect(
      readdirSync(resolve(dir, 'audio-sessions')).some((f) => f.startsWith(`${s1.id}.json.corrupt-`)),
    ).toBe(true);
  });
});
