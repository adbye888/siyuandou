import { describe, expect, it } from 'vitest';
import {
  applyConfigBundleImport,
  applyStoreToState,
  buildBuyerJourneySequence,
  buildBuyerJourneyVersions,
  buildWarmupMessages,
  BUYER_WARMUP_PERSPECTIVE_RULE,
  classifyWarmupJourneyStage,
  createDefaultStateBundle,
  createStoreProfile,
  detectStoreProductDomain,
  exportConfigBundle,
  getBuiltinStorePreset,
  normalizeStateBundle,
  parseBuyerJourneyVersions,
  parseConfigBundle,
  parseDraftReplies,
  sanitizeBuyerJourneyVersionsForStore,
  syncActiveStoreFromState,
  wrapAiRepliesAsBuyerJourney,
  type BuyerJourneyVersion,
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
      { focusPreferredLink: false },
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

function makeJourneyScript(
  id: string,
  title: string,
  linkNo: string,
  firstText: string,
  source: 'local' | 'ai' = 'ai',
): BuyerJourneyVersion {
  return {
    id,
    title,
    shortLabel: title.slice(0, 8),
    persona: 'style',
    personaLabel: '颜值配色控',
    targetLinkNo: linkNo,
    source,
    steps: [
      {
        stage: 'entry',
        stageLabel: '进房破冰',
        item: { id: `${id}_s1`, category: '进房破冰', text: firstText, enabled: true },
      },
      {
        stage: 'specs',
        stageLabel: '材质尺寸',
        item: { id: `${id}_s2`, category: '材质尺寸', text: `${linkNo}什么材质`, enabled: true },
      },
      {
        stage: 'concerns',
        stageLabel: '细节顾虑',
        item: { id: `${id}_s3`, category: '细节顾虑', text: `${linkNo}稳不稳`, enabled: true },
      },
      {
        stage: 'trust',
        stageLabel: '价格售后',
        item: { id: `${id}_s4`, category: '价格售后', text: `${linkNo}有运费险吗`, enabled: true },
      },
      {
        stage: 'closing',
        stageLabel: '拍下收口',
        item: { id: `${id}_s5`, category: '拍下收口', text: `那拍${linkNo}`, enabled: true },
      },
    ],
  };
}

describe('store-scoped buyerJourneyScripts persistence & cloud bundle sync', () => {
  it('normalizeStateBundle preserves and sanitizes buyerJourneyScripts per store', () => {
    const base = createDefaultStateBundle();
    const validScriptA = makeJourneyScript('bj_a1', 'A店颜值剧本', '2号', '2号有奶白吗');
    const validScriptB = makeJourneyScript('bj_b1', 'B店尺寸剧本', '5号', '5号多宽呀', 'local');

    const storeA = {
      ...createStoreProfile({ id: 'store_a', name: 'A店', isDefault: true, cloneFrom: base }),
      buyerJourneyScripts: [
        validScriptA,
        // Invalid version with empty steps should be filtered out
        {
          id: 'bj_invalid_empty',
          title: '无效剧本',
          shortLabel: '无效',
          persona: 'style' as const,
          personaLabel: '颜值配色控',
          source: 'ai' as const,
          steps: [],
        },
        // Invalid version with only blank text steps should be filtered out
        {
          id: 'bj_invalid_blank',
          title: '空白步骤剧本',
          shortLabel: '空白',
          persona: 'size' as const,
          personaLabel: '尺寸空间党',
          source: 'ai' as const,
          steps: [
            {
              stage: 'entry' as const,
              stageLabel: '进房破冰',
              item: { id: 'bad_step', category: '破冰', text: '   ', enabled: true },
            },
          ],
        },
      ],
    };
    const storeB = {
      ...createStoreProfile({ id: 'store_b', name: 'B店', cloneFrom: base }),
      buyerJourneyScripts: [validScriptB],
    };

    // Omitting top-level buyerJourneyScripts should sync from the active store (store_a)
    const { buyerJourneyScripts: _omitTop, ...restBase } = base;
    const normalized = normalizeStateBundle({
      ...restBase,
      stores: [storeA, storeB],
      activeStoreId: 'store_a',
    });

    expect(normalized.buyerJourneyScripts).toHaveLength(1);
    expect(normalized.buyerJourneyScripts?.[0].id).toBe('bj_a1');
    expect(normalized.stores.find((s) => s.id === 'store_a')?.buyerJourneyScripts).toHaveLength(1);
    expect(normalized.stores.find((s) => s.id === 'store_b')?.buyerJourneyScripts).toHaveLength(1);
    expect(normalized.stores.find((s) => s.id === 'store_b')?.buyerJourneyScripts?.[0].id).toBe(
      'bj_b1',
    );

    // Omitting buyerJourneyScripts everywhere defaults safely to []
    const legacyNormalized = normalizeStateBundle({
      ...restBase,
      stores: [createStoreProfile({ id: 'store_legacy', name: '旧版店铺', cloneFrom: base })],
      activeStoreId: 'store_legacy',
    });
    expect(legacyNormalized.buyerJourneyScripts).toEqual([]);
    expect(legacyNormalized.stores[0].buyerJourneyScripts).toEqual([]);
  });

  it('switching stores via applyStoreToState and syncActiveStoreFromState isolates buyerJourneyScripts per store', () => {
    const base = createDefaultStateBundle();
    const scriptA = makeJourneyScript('bj_a', '敬杰专属剧本', '3号', '3号纯实木吗');
    const scriptB = makeJourneyScript('bj_b', '振林专属剧本', '1号', '1号黑金岩板吗');

    const storeA = createStoreProfile({
      id: 'store_a',
      name: '敬杰店铺',
      isDefault: true,
      cloneFrom: { ...base, buyerJourneyScripts: [scriptA] },
    });
    const storeB = createStoreProfile({
      id: 'store_b',
      name: '振林店铺',
      cloneFrom: { ...base, buyerJourneyScripts: [scriptB] },
    });

    const initial = normalizeStateBundle({
      ...base,
      stores: [storeA, storeB],
      activeStoreId: 'store_a',
      buyerJourneyScripts: [scriptA],
    });

    // Switch to Store B -> Store B receives only Store B scripts, never Store A's
    const onStoreB = applyStoreToState(initial, 'store_b');
    expect(onStoreB.activeStoreId).toBe('store_b');
    expect(onStoreB.buyerJourneyScripts?.map((v) => v.id)).toEqual(['bj_b']);

    // Mutate top-level buyerJourneyScripts on Store B and sync, then switch back to Store A
    const extraB = makeJourneyScript('bj_b2', '振林新增剧本', '4号', '4号带洞洞板吗');
    const syncedB = syncActiveStoreFromState({
      ...onStoreB,
      buyerJourneyScripts: [scriptB, extraB],
    });
    expect(syncedB.stores.find((s) => s.id === 'store_b')?.buyerJourneyScripts).toHaveLength(2);
    expect(syncedB.stores.find((s) => s.id === 'store_a')?.buyerJourneyScripts?.map((v) => v.id)).toEqual([
      'bj_a',
    ]);

    const backToA = applyStoreToState(syncedB, 'store_a');
    expect(backToA.activeStoreId).toBe('store_a');
    expect(backToA.buyerJourneyScripts?.map((v) => v.id)).toEqual(['bj_a']);
    expect(backToA.stores.find((s) => s.id === 'store_b')?.buyerJourneyScripts?.map((v) => v.id)).toEqual([
      'bj_b',
      'bj_b2',
    ]);
  });

  it('exportConfigBundle + importConfigBundle syncs buyerJourneyScripts in merge/overwrite and preserves legacy bundles', () => {
    const base = createDefaultStateBundle();
    const localA = makeJourneyScript('bj_shared', 'A店共享标题', '2号', '旧版A文案');
    const localOnlyA = makeJourneyScript('bj_local_only', 'A店本地独有剧本', '2号', '本地独有开场');
    const localB = makeJourneyScript('bj_b_local', 'B店本地剧本', '5号', 'B店旧文案');

    const clientStoreA = {
      ...createStoreProfile({ id: 'store_a', name: 'A店', isDefault: true, cloneFrom: base }),
      buyerJourneyScripts: [localA, localOnlyA],
    };
    const clientStoreB = {
      ...createStoreProfile({ id: 'store_b', name: 'B店', cloneFrom: base }),
      buyerJourneyScripts: [localB],
    };
    const clientState = normalizeStateBundle({
      ...base,
      stores: [clientStoreA, clientStoreB],
      activeStoreId: 'store_a',
      buyerJourneyScripts: [localA, localOnlyA],
    });

    // Server updates shared script (same id, new text) + adds new script for A, and clears B's scripts
    const incomingAUpdated = makeJourneyScript('bj_shared', 'A店共享标题', '2号', '服务端新版A文案');
    const incomingANew = makeJourneyScript('bj_server_new', '服务端新增剧本', '3号', '服务端新开场');

    const serverStoreA = {
      ...createStoreProfile({ id: 'store_a', name: 'A店', isDefault: true, cloneFrom: base }),
      buyerJourneyScripts: [incomingAUpdated, incomingANew],
    };
    const serverStoreB = {
      ...createStoreProfile({ id: 'store_b', name: 'B店', cloneFrom: base }),
      buyerJourneyScripts: [],
    };
    const serverState = normalizeStateBundle({
      ...base,
      stores: [serverStoreA, serverStoreB],
      activeStoreId: 'store_a',
      buyerJourneyScripts: [incomingAUpdated, incomingANew],
    });

    const exported = exportConfigBundle(serverState, { sections: ['warmups', 'stores'] });
    expect(exported.data.buyerJourneyScripts).toHaveLength(2);
    const parsed = parseConfigBundle(JSON.stringify(exported));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    // 1. Merge mode: incoming overwrites matching id/title, keeps unique local scripts
    const merged = applyConfigBundleImport(clientState, parsed.bundle, { mode: 'merge' });
    const mergedA = merged.nextState.stores.find((s) => s.id === 'store_a')?.buyerJourneyScripts || [];
    expect(mergedA.map((s) => s.id)).toEqual(['bj_server_new', 'bj_shared', 'bj_local_only']);
    expect(mergedA.find((s) => s.id === 'bj_shared')?.steps[0].item.text).toBe('服务端新版A文案');
    expect(merged.nextState.buyerJourneyScripts?.map((s) => s.id)).toEqual([
      'bj_server_new',
      'bj_shared',
      'bj_local_only',
    ]);
    // Store B keeps its local script in merge mode even when server B has []
    expect(
      merged.nextState.stores.find((s) => s.id === 'store_b')?.buyerJourneyScripts?.map((s) => s.id),
    ).toEqual(['bj_b_local']);

    // 2. Overwrite mode: replaces Store A and explicitly clears Store B when incoming has []
    const overwritten = applyConfigBundleImport(clientState, parsed.bundle, { mode: 'overwrite' });
    const overA =
      overwritten.nextState.stores.find((s) => s.id === 'store_a')?.buyerJourneyScripts || [];
    expect(overA.map((s) => s.id)).toEqual(['bj_shared', 'bj_server_new']);
    expect(overwritten.nextState.buyerJourneyScripts?.map((s) => s.id)).toEqual([
      'bj_shared',
      'bj_server_new',
    ]);
    expect(
      overwritten.nextState.stores.find((s) => s.id === 'store_b')?.buyerJourneyScripts,
    ).toEqual([]);

    // 3. Legacy payload without buyerJourneyScripts preserves existing scripts in overwrite mode
    const legacyBundle = structuredClone(parsed.bundle);
    delete legacyBundle.data.buyerJourneyScripts;
    legacyBundle.data.stores = legacyBundle.data.stores?.map((s) => {
      const { buyerJourneyScripts: _drop, ...rest } = s;
      return rest;
    });
    const legacyApplied = applyConfigBundleImport(clientState, legacyBundle, { mode: 'overwrite' });
    expect(legacyApplied.nextState.buyerJourneyScripts?.map((s) => s.id)).toEqual([
      'bj_shared',
      'bj_local_only',
    ]);
    expect(
      legacyApplied.nextState.stores
        .find((s) => s.id === 'store_a')
        ?.buyerJourneyScripts?.map((s) => s.id),
    ).toEqual(['bj_shared', 'bj_local_only']);
    expect(
      legacyApplied.nextState.stores
        .find((s) => s.id === 'store_b')
        ?.buyerJourneyScripts?.map((s) => s.id),
    ).toEqual(['bj_b_local']);

    // 4. Warmups-only partial bundle push syncs target store's buyerJourneyScripts cleanly
    const partialBundle = exportConfigBundle(serverState, { sections: ['warmups'] });
    expect(partialBundle.data.buyerJourneyScripts).toHaveLength(2);
    const partialMerged = applyConfigBundleImport(clientState, partialBundle, { mode: 'merge' });
    expect(partialMerged.nextState.buyerJourneyScripts?.map((s) => s.id)).toEqual([
      'bj_server_new',
      'bj_shared',
      'bj_local_only',
    ]);
    const partialOverwritten = applyConfigBundleImport(clientState, partialBundle, {
      mode: 'overwrite',
    });
    expect(partialOverwritten.nextState.buyerJourneyScripts?.map((s) => s.id)).toEqual([
      'bj_shared',
      'bj_server_new',
    ]);
    // Store B remains untouched by Store A's warmups-only push
    expect(
      partialOverwritten.nextState.stores
        .find((s) => s.id === 'store_b')
        ?.buyerJourneyScripts?.map((s) => s.id),
    ).toEqual(['bj_b_local']);
  });

  it('full merge bundle import (including stores-only without section filter) merges buyerJourneyScripts instead of overwriting', () => {
    const base = createDefaultStateBundle();
    const scriptA = makeJourneyScript('bj_existing_a', '现有店铺剧本A', '2号', '2号有奶白吗');
    const scriptB = makeJourneyScript('bj_incoming_b', '导入店铺剧本B', '5号', '5号承重多少');

    const clientStore = {
      ...createStoreProfile({ id: 'store_a', name: '主店铺', isDefault: true, cloneFrom: base }),
      buyerJourneyScripts: [scriptA],
    };
    const clientState = normalizeStateBundle({
      ...base,
      stores: [clientStore],
      activeStoreId: 'store_a',
      buyerJourneyScripts: [scriptA],
    });

    const serverStore = {
      ...createStoreProfile({ id: 'store_a', name: '主店铺', isDefault: true, cloneFrom: base }),
      buyerJourneyScripts: [scriptB],
    };
    const serverState = normalizeStateBundle({
      ...base,
      stores: [serverStore],
      activeStoreId: 'store_a',
      buyerJourneyScripts: [scriptB],
    });

    // Case 1: stores-only bundle (scopedFilter is empty -> !filterActive branch in mergeSingleStore)
    const storesOnlyBundle = exportConfigBundle(serverState, { sections: ['stores'] });
    const parsedStoresOnly = parseConfigBundle(JSON.stringify(storesOnlyBundle));
    expect(parsedStoresOnly.ok).toBe(true);
    if (!parsedStoresOnly.ok) return;

    const mergedStoresOnly = applyConfigBundleImport(clientState, parsedStoresOnly.bundle, {
      mode: 'merge',
    });
    expect(
      mergedStoresOnly.nextState.stores
        .find((s) => s.id === 'store_a')
        ?.buyerJourneyScripts?.map((s) => s.id),
    ).toEqual(['bj_incoming_b', 'bj_existing_a']);
    expect(mergedStoresOnly.nextState.buyerJourneyScripts?.map((s) => s.id)).toEqual([
      'bj_incoming_b',
      'bj_existing_a',
    ]);

    // Case 2: full bundle export (all sections including stores) in merge mode
    const fullBundle = exportConfigBundle(serverState);
    const parsedFull = parseConfigBundle(JSON.stringify(fullBundle));
    expect(parsedFull.ok).toBe(true);
    if (!parsedFull.ok) return;

    const mergedFull = applyConfigBundleImport(clientState, parsedFull.bundle, {
      mode: 'merge',
    });
    expect(
      mergedFull.nextState.stores
        .find((s) => s.id === 'store_a')
        ?.buyerJourneyScripts?.map((s) => s.id),
    ).toEqual(['bj_incoming_b', 'bj_existing_a']);
    expect(mergedFull.nextState.buyerJourneyScripts?.map((s) => s.id)).toEqual([
      'bj_incoming_b',
      'bj_existing_a',
    ]);
  });

  it('uses versions JSON instruction for custom warmupUserPromptTemplate in cache-optimized multi-version journey mode', () => {
    const state = createDefaultStateBundle();
    const msgs = buildWarmupMessages(
      state.products,
      state.faqs,
      [],
      [],
      {
        ...state.llmConfig,
        promptCacheOptimized: true,
        warmupUserPromptTemplate: '商品：{{product_catalog}}\n字数：{{max_chars}}',
      },
      state.knowledgeDocs,
      { journeyMode: true, targetLinkNo: '2号链接', versionCount: 3 },
    );
    expect(msgs[1].content).toContain('"versions"');
    expect(msgs[1].content).not.toContain('{"replies": ["第1步破冰"');
  });
});

describe('store product domain isolation & cross-domain sanitization', () => {
  it('detectStoreProductDomain classifies cabinet, coat_rack, and empty/mixed stores accurately', () => {
    const zhenlin = getBuiltinStorePreset('zhenlin_sideboard')!;
    const jiaoshe = getBuiltinStorePreset('jiaoshe_luxury_metal_rack')!;
    const jingjie = getBuiltinStorePreset('jingjie_solid_wood_rack')!;

    expect(detectStoreProductDomain(zhenlin.products, zhenlin.warmups)).toBe('cabinet');
    expect(detectStoreProductDomain(jiaoshe.products, jiaoshe.warmups)).toBe('coat_rack');
    expect(detectStoreProductDomain(jingjie.products, jingjie.warmups)).toBe('coat_rack');

    expect(detectStoreProductDomain([], [])).toBe('general');
    expect(
      detectStoreProductDomain(
        [
          { ...zhenlin.products[0], name: '实木餐边柜', productType: '餐边柜', sellingPoints: '', material: '实木' },
          { ...jiaoshe.products[0], name: '落地衣帽架', productType: '衣帽架', sellingPoints: '', material: '不锈钢' },
        ],
        [],
      ),
    ).toBe('general');
  });

  it('buildBuyerJourneyVersions for cabinet store filters out coat-rack/hanger items and emits cabinet-native fallbacks', () => {
    const zhenlin = getBuiltinStorePreset('zhenlin_sideboard')!;
    const contaminatedWarmups = [
      { id: 'wu_bad_1', category: '赠品', text: '今天下单送什么赠品？摆件或者衣架有吗？', enabled: true },
      { id: 'wu_bad_2', category: '承重', text: '4号挂满冬衣会晃吗', enabled: true },
      { id: 'wu_clean_1', category: '找款', text: '4号矮柜看看细节', enabled: true },
    ];
    const contaminatedFaqs = [
      {
        id: 'faq_bad_1',
        category: '赠品活动',
        question: '今天下单送什么赠品？摆件或者衣架怎么发？',
        keywords: ['赠品'],
        answer: '以直播间为准',
        enabled: true,
      },
    ];
    const cabinetProducts = [
      {
        ...zhenlin.products[0],
        id: 'zl_4',
        linkNo: '4号链接',
        name: '振林实木餐边柜矮柜款',
        enabled: true,
      },
    ];

    const versions = buildBuyerJourneyVersions(
      contaminatedWarmups,
      contaminatedFaqs,
      cabinetProducts,
      [],
      '',
      '4号链接',
      6,
      { focusPreferredLink: true },
    );

    expect(versions).toHaveLength(6);
    const allTexts = versions.flatMap((v) => v.steps.map((s) => s.item.text));
    for (const txt of allTexts) {
      expect(txt).not.toContain('挂满冬衣');
      expect(txt).not.toContain('长风衣');
      expect(txt).not.toContain('轮子');
      expect(txt).not.toContain('衣架');
    }

    expect(allTexts).toContain('4号承重稳不稳台面耐烫吗');
    expect(allTexts).toContain('4号台面深度够放小家电吗');
    expect(allTexts).toContain('4号柜体和台面是什么材质');
    expect(allTexts).toContain('4号放餐厅客厅显不显乱');
    expect(allTexts).toContain('4号运输磕碰或岩板破损包赔吗');
  });

  it('buildBuyerJourneyVersions for coat_rack store emits coat-rack fallbacks and filters out cabinet items', () => {
    const jiaoshe = getBuiltinStorePreset('jiaoshe_luxury_metal_rack')!;
    const warmups = [
      { id: 'wu_cab_1', category: '找款', text: '2号矮柜在几号', enabled: true },
      { id: 'wu_cab_2', category: '配置', text: '2号带电力滑轨吗', enabled: true },
      { id: 'wu_ok', category: '看款', text: '2号看看配色', enabled: true },
    ];
    const rackProducts = [
      {
        ...jiaoshe.products[0],
        id: 'js_2',
        linkNo: '2号链接',
        name: '轻奢落地衣帽架',
        enabled: true,
      },
    ];

    const versions = buildBuyerJourneyVersions(
      warmups,
      [],
      rackProducts,
      [],
      '',
      '2号链接',
      6,
      { focusPreferredLink: true },
    );

    const allTexts = versions.flatMap((v) => v.steps.map((s) => s.item.text));
    for (const txt of allTexts) {
      expect(txt).not.toContain('餐边柜');
      expect(txt).not.toContain('矮柜');
      expect(txt).not.toContain('电力滑轨');
    }

    expect(allTexts).toContain('2号挂满冬衣会晃吗');
    expect(allTexts).toContain('2号挂长风衣拖地吗');
  });

  it('sanitizeBuyerJourneyVersionsForStore cleans contaminated steps for cabinet stores while keeping clean steps untouched', () => {
    const zhenlin = getBuiltinStorePreset('zhenlin_sideboard')!;
    const dirtySaved: BuyerJourneyVersion[] = [
      {
        id: 'old_dirty_1',
        title: '材质承重控（4号）',
        shortLabel: 'V3 材质·4号',
        persona: 'quality',
        personaLabel: '材质承重控',
        targetLinkNo: '4号',
        source: 'local',
        steps: [
          {
            stage: 'entry',
            stageLabel: '进房破冰',
            item: { id: 's1', category: '破冰', text: '4号矮柜看看细节', enabled: true },
          },
          {
            stage: 'specs',
            stageLabel: '材质尺寸',
            item: { id: 's2', category: '材质', text: '4号黑金岩板是哪一块', enabled: true },
          },
          {
            stage: 'concerns',
            stageLabel: '细节顾虑',
            item: { id: 's3', category: '材质', text: '4号挂满冬衣会晃吗', enabled: true },
          },
          {
            stage: 'trust',
            stageLabel: '价格售后',
            item: {
              id: 's4',
              category: '赠品',
              text: '今天下单送什么赠品？摆件或者衣架有吗？',
              enabled: true,
            },
          },
          {
            stage: 'closing',
            stageLabel: '拍下收口',
            item: { id: 's5', category: '下单', text: '4号直接拍就行吗', enabled: true },
          },
        ],
      },
    ];

    const sanitized = sanitizeBuyerJourneyVersionsForStore(
      dirtySaved,
      zhenlin.products,
      zhenlin.warmups,
    );

    expect(sanitized).toHaveLength(1);
    const steps = sanitized[0].steps;
    expect(steps[0].item.text).toBe('4号矮柜看看细节');
    expect(steps[1].item.text).toBe('4号黑金岩板是哪一块');
    expect(steps[2].item.id).toBe('s3');
    expect(steps[2].stage).toBe('concerns');
    expect(steps[2].stageLabel).toBe('细节顾虑');
    expect(steps[2].item.text).toBe('4号承重稳不稳台面耐烫吗');
    expect(steps[3].item.id).toBe('s4');
    expect(steps[3].stage).toBe('trust');
    expect(steps[3].item.text).toBe('4号质保几年掉漆管吗');
    expect(steps[4].item.text).toBe('4号直接拍就行吗');
  });
});
