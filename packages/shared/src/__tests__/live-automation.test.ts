import { describe, expect, it } from 'vitest';
import {
  applyConfigBundleImport,
  applyRoomSessionTransition,
  buildCommentSendOrder,
  buildLuckyBagTemplateKey,
  createDefaultLiveAutomationConfig,
  createDefaultLiveAutomationLocalRuntime,
  createDefaultStateBundle,
  createStoreProfile,
  evaluateLiveDataAlerts,
  exportConfigBundle,
  findSimilarLuckyBagTemplateDiffs,
  formatLiveDataMetricValue,
  groupLuckyBagsByTemplate,
  isPlaceholderRoomId,
  LIVE_DATA_METRIC_GROUPS,
  LIVE_DATA_METRIC_META,
  MAX_SECONDARY_METRICS,
  normalizeLiveAutomationConfig,
  normalizeLiveAutomationLocalRuntime,
  parseConfigBundle,
  reconcileLocalRuntimeWithCloudPush,
  resolveEffectiveCommentGroups,
  resolveExplainCarouselTargets,
  SECONDARY_METRIC_PRESETS,
  selectNextLuckyBagToLaunch,
  type LiveAggregatedScreenData,
  type LiveConsoleProductItem,
  type LuckyBagActivityRaw,
} from '../index.js';

function makeProduct(linkIndex: number, productId: string, title = `商品${linkIndex}`): LiveConsoleProductItem {
  return {
    linkIndex,
    linkNo: `${linkIndex}号链接`,
    productId,
    title,
    thumbnailUrl: `https://example.com/${productId}.jpg`,
    minPriceYuan: 100 + linkIndex,
    payOrderGmvYuan: 0,
    payOrderNum: 0,
    hasPrompt: true,
    updatedAt: 1000,
  };
}

function makeLuckyBag(overrides: Partial<LuckyBagActivityRaw> & { activityId: string }): LuckyBagActivityRaw {
  return {
    prizeName: '10元店铺红包',
    conditionText: '关注主播并发送口令',
    drawDurationMin: 5,
    prizeValueYuan: 10,
    prizeCount: 1,
    actStatus: 1,
    ...overrides,
  };
}

describe('live automation schema & normalization', () => {
  it('clamps bounds, supports customizable 0-18 secondary metrics, strips empty comment lines, and deduplicates 1-based autoPinIndices', () => {
    const defaults = createDefaultLiveAutomationConfig();
    expect(defaults.dataPanel.secondaryMetrics).toHaveLength(6);
    expect(defaults.dataPanel.autoRefreshEnabled).toBe(true);
    expect(defaults.dataPanel.refreshIntervalSec).toBe(30);
    expect(defaults.autoComment.intervalSec).toBe(60);
    expect(defaults.autoComment.cycleIntervalSec).toBe(60);
    expect(defaults.explainCarousel.intervalSec).toBe(10);
    expect(defaults.explainCarousel.durationSec).toBe(9);
    expect(defaults.autoLuckyBag.intervalSec).toBe(3);
    expect(defaults.autoLuckyBag.maxConcurrent).toBe(2);
    expect(defaults.autoLuckyBag.mode).toBe('multi_loop');

    const normalized = normalizeLiveAutomationConfig({
      dataPanel: {
        primaryMetric: 'gmv',
        secondaryMetrics: ['new_fans', 'gpm'],
        defaultDetailTab: 'traffic',
        qianchuanAavid: ' 1737597317264398 ',
        refreshIntervalSec: 1,
      },
      commentGroups: [
        {
          id: 'cg_1',
          name: ' 主推组 ',
          items: ['  第一条评论  ', '', '   ', '第二条评论'],
          updatedAt: 1234,
        },
      ],
      autoComment: {
        persistent: true,
        intervalSec: 1,
        cycleIntervalSec: 9999,
        order: 'random',
        activeGroupId: 'missing_id',
        autoPinIndices: [0, -2, 3, 1, 3, 1.5, 2],
      },
      explainCarousel: {
        persistent: false,
        singleMode: 'periodic',
        intervalSec: 999,
        durationSec: 1,
        autoPromptBoard: true,
        autoSendSellingPoint: true,
        autoPinSellingPoint: false,
        multiEnabled: true,
        order: 'sequential',
        loopRestart: true,
        selectionMode: 'by_index',
        selectedProductIds: ['p2', ' p2 ', '', 'p1'],
        selectedIndices: [4, 0, 2, 4, 1],
        interleaveWithAiExplain: true,
      },
      autoLuckyBag: {
        persistent: false,
        intervalSec: 500,
        mode: 'multi_loop',
        maxConcurrent: 9,
      },
    });

    expect(normalized.dataPanel.autoRefreshEnabled).toBe(true);
    expect(normalized.dataPanel.refreshIntervalSec).toBe(3);
    expect(normalized.dataPanel.qianchuanAavid).toBe('1737597317264398');
    expect(normalized.dataPanel.secondaryMetrics).toEqual(['new_fans', 'gpm']);

    expect(normalized.commentGroups).toHaveLength(1);
    expect(normalized.commentGroups[0].name).toBe('主推组');
    expect(normalized.commentGroups[0].items).toEqual(['第一条评论', '第二条评论']);
    expect(normalized.autoComment.intervalSec).toBe(5);
    expect(normalized.autoComment.cycleIntervalSec).toBe(1800);
    expect(normalized.autoComment.activeGroupId).toBe('cg_1');
    expect(normalized.autoComment.autoPinIndices).toEqual([1, 2, 3]);

    expect(normalized.explainCarousel.intervalSec).toBe(300);
    expect(normalized.explainCarousel.durationSec).toBe(3);
    expect(normalized.explainCarousel.selectedProductIds).toEqual(['p2', 'p1']);
    expect(normalized.explainCarousel.selectedIndices).toEqual([4, 2, 1]);

    expect(normalized.autoLuckyBag.intervalSec).toBe(120);
    expect(normalized.autoLuckyBag.maxConcurrent).toBe(2);

    const upperClamped = normalizeLiveAutomationConfig({
      dataPanel: {
        primaryMetric: 'gmv',
        secondaryMetrics: ['gmv', 'gpm', 'new_fans', 'pay_users', 'qc_cost', 'qc_roi_1h', 'qc_order_cost'],
        defaultDetailTab: 'qianchuan',
        autoRefreshEnabled: false,
        refreshIntervalSec: 999,
      },
      autoComment: {
        persistent: false,
        intervalSec: 999,
        cycleIntervalSec: 1,
        order: 'sequential',
        activeGroupId: '',
        autoPinIndices: [],
      },
      explainCarousel: {
        persistent: false,
        singleMode: 'continuous',
        intervalSec: 1,
        durationSec: 999,
        autoPromptBoard: false,
        autoSendSellingPoint: false,
        autoPinSellingPoint: false,
        multiEnabled: false,
        order: 'sequential',
        loopRestart: false,
        selectionMode: 'by_product',
        selectedProductIds: [],
        selectedIndices: [],
        interleaveWithAiExplain: false,
      },
      autoLuckyBag: {
        persistent: true,
        intervalSec: 0,
        mode: 'single_loop',
        maxConcurrent: 0,
      },
    });
    expect(upperClamped.dataPanel.autoRefreshEnabled).toBe(false);
    expect(upperClamped.dataPanel.refreshIntervalSec).toBe(120);
    expect(
      normalizeLiveAutomationConfig({
        dataPanel: {
          primaryMetric: 'gmv',
          secondaryMetrics: ['gmv'],
          defaultDetailTab: 'traffic',
          refreshIntervalSec: 60,
        },
      }).dataPanel.refreshIntervalSec,
    ).toBe(60);
    expect(upperClamped.dataPanel.secondaryMetrics).toHaveLength(7);
    expect(upperClamped.autoComment.intervalSec).toBe(600);
    expect(upperClamped.autoComment.cycleIntervalSec).toBe(5);
    expect(upperClamped.explainCarousel.intervalSec).toBe(3);
    expect(upperClamped.explainCarousel.durationSec).toBe(300);
    expect(upperClamped.explainCarousel.interleaveWithAiExplain).toBe(false);
    expect(upperClamped.autoLuckyBag.intervalSec).toBe(1);
    expect(upperClamped.autoLuckyBag.maxConcurrent).toBe(1);
  });

  it('normalizes local runtime defaults and caps copy logs to 50', () => {
    const logs = Array.from({ length: 65 }, (_, i) => ({
      id: `log_${i}`,
      timestamp: i,
      prizeName: '红包',
      requestedCount: 2,
      succeededCount: 2,
      failedCount: 0,
      status: 'done' as const,
    }));
    const rt = normalizeLiveAutomationLocalRuntime({
      defaultConsoleTab: 'data',
      luckyBagCopyLogs: logs,
      sessionOverrides: {
        selectedLuckyBagTemplateKeys: ['k1', 'k1', ' '],
        commentCursor: -3,
        carouselCursor: 2.7,
      },
    });
    expect(rt.defaultConsoleTab).toBe('data');
    expect(rt.luckyBagCopyLogs).toHaveLength(50);
    expect(rt.sessionOverrides.selectedLuckyBagTemplateKeys).toEqual(['k1']);
    expect(rt.sessionOverrides.commentCursor).toBe(0);
    expect(rt.sessionOverrides.carouselCursor).toBe(3);
  });

  it('supports 0/9/12/18 secondary metrics, clamps >18, deduplicates keys, and preserves explicit <=6 null slots', () => {
    expect(MAX_SECONDARY_METRICS).toBe(18);
    expect(SECONDARY_METRIC_PRESETS.default6).toHaveLength(6);
    expect(SECONDARY_METRIC_PRESETS.balanced12).toHaveLength(12);
    expect(SECONDARY_METRIC_PRESETS.full18).toHaveLength(18);

    // Every metric key appears in LIVE_DATA_METRIC_GROUPS exactly once across 4 groups
    expect(LIVE_DATA_METRIC_GROUPS.map((g) => g.label)).toEqual([
      '核心成交',
      '流量转化',
      '千川投放',
      '退款与客群',
    ]);
    const groupedKeys = LIVE_DATA_METRIC_GROUPS.flatMap((g) => g.keys);
    expect(groupedKeys).toHaveLength(25);
    expect(new Set(groupedKeys).size).toBe(25);
    expect(new Set(groupedKeys)).toEqual(new Set(Object.keys(LIVE_DATA_METRIC_META)));

    // 0 items
    const zero = normalizeLiveAutomationConfig({
      dataPanel: {
        primaryMetric: 'gmv',
        secondaryMetrics: [],
        defaultDetailTab: 'traffic',
        refreshIntervalSec: 30,
      },
    });
    expect(zero.dataPanel.secondaryMetrics).toEqual([]);

    // 9, 12, 18 items
    const nine = normalizeLiveAutomationConfig({
      dataPanel: {
        primaryMetric: 'gmv',
        secondaryMetrics: [...SECONDARY_METRIC_PRESETS.balanced12.slice(0, 9)],
        defaultDetailTab: 'traffic',
        refreshIntervalSec: 30,
      },
    });
    expect(nine.dataPanel.secondaryMetrics).toHaveLength(9);

    const twelve = normalizeLiveAutomationConfig({
      dataPanel: {
        primaryMetric: 'gmv',
        secondaryMetrics: [...SECONDARY_METRIC_PRESETS.balanced12],
        defaultDetailTab: 'traffic',
        refreshIntervalSec: 30,
      },
    });
    expect(twelve.dataPanel.secondaryMetrics).toHaveLength(12);

    const eighteen = normalizeLiveAutomationConfig({
      dataPanel: {
        primaryMetric: 'gmv',
        secondaryMetrics: [...SECONDARY_METRIC_PRESETS.full18],
        defaultDetailTab: 'traffic',
        refreshIntervalSec: 30,
      },
    });
    expect(eighteen.dataPanel.secondaryMetrics).toHaveLength(18);

    // >18 clamped to 18 and duplicates dropped
    const allKeys = Object.keys(LIVE_DATA_METRIC_META) as Array<keyof typeof LIVE_DATA_METRIC_META>;
    const over = normalizeLiveAutomationConfig({
      dataPanel: {
        primaryMetric: 'gmv',
        secondaryMetrics: ['gpm', 'gpm', ...allKeys],
        defaultDetailTab: 'traffic',
        refreshIntervalSec: 30,
      },
    });
    expect(over.dataPanel.secondaryMetrics).toHaveLength(18);
    expect(new Set(over.dataPanel.secondaryMetrics).size).toBe(18);
    expect(over.dataPanel.secondaryMetrics[0]).toBe('gpm');

    // Backwards-compatible explicit null slots when input length <= 6
    const withNulls = normalizeLiveAutomationConfig({
      dataPanel: {
        primaryMetric: 'gmv',
        secondaryMetrics: [null, 'gpm', null, 'new_fans', 'gpm'],
        defaultDetailTab: 'traffic',
        refreshIntervalSec: 30,
      },
    });
    expect(withNulls.dataPanel.secondaryMetrics).toEqual([null, 'gpm', null, 'new_fans', null]);
  });

  it('formats all LiveDataMetricKey entries cleanly', () => {
    expect(Object.keys(LIVE_DATA_METRIC_META)).toHaveLength(25);
    expect(formatLiveDataMetricValue('gmv', 19801)).toBe('¥19,801');
    expect(formatLiveDataMetricValue('user_pay_amt', 17719.01)).toBe('¥17,719.01');
    expect(formatLiveDataMetricValue('avg_watch_duration', 139)).toBe('2分19秒');
    expect(formatLiveDataMetricValue('avg_watch_duration', 45)).toBe('45秒');
    expect(formatLiveDataMetricValue('new_fans', 1234)).toBe('1,234');
    expect(formatLiveDataMetricValue('watch_pay_rate', 0.6757)).toBe('0.68%');
    expect(formatLiveDataMetricValue('qc_roi_1h', 4.567)).toBe('4.57');
    expect(formatLiveDataMetricValue('refund_amt', 1234.5)).toBe('¥1,234.50');
    expect(formatLiveDataMetricValue('refund_rate', 8.456)).toBe('8.46%');
    expect(formatLiveDataMetricValue('pay_items', 38.4)).toBe('38');
    expect(formatLiveDataMetricValue('avg_order_value', 1688.88)).toBe('¥1,688.88');
    expect(formatLiveDataMetricValue('old_fans_pay_ratio', 32.1)).toBe('32.10%');
    expect(formatLiveDataMetricValue('coupon_pay_amt', 5600)).toBe('¥5,600');
    expect(formatLiveDataMetricValue('exposure_count', 25000)).toBe('25,000');
    expect(formatLiveDataMetricValue('watch_count', 2100)).toBe('2,100');
    expect(formatLiveDataMetricValue('product_click_count', 346)).toBe('346');
    expect(formatLiveDataMetricValue('watch_click_rate', 16.54)).toBe('16.54%');
    expect(formatLiveDataMetricValue('pay_orders', 14)).toBe('14');
    expect(formatLiveDataMetricValue('gmv', null)).toBe('--');
    expect(formatLiveDataMetricValue('gmv', Number.NaN)).toBe('--');
  });

  it('normalizes dataPanel.alerts defaults and bounds cleanly', () => {
    const defaults = createDefaultLiveAutomationConfig();
    expect(defaults.dataPanel.alerts).toEqual({
      enabled: true,
      soundEnabled: false,
      minRoi1h: 0,
      minOnlineUsers: 0,
      minLuckyBagRemaining: 5,
      maxQcCostYuan: 0,
    });

    const clamped = normalizeLiveAutomationConfig({
      dataPanel: {
        primaryMetric: 'gmv',
        secondaryMetrics: ['refund_amt', 'refund_rate', 'pay_items', 'avg_order_value', 'old_fans_pay_ratio', 'coupon_pay_amt'],
        defaultDetailTab: 'traffic',
        refreshIntervalSec: 30,
        alerts: {
          enabled: false,
          soundEnabled: true,
          minRoi1h: 123.456,
          minOnlineUsers: -10,
          minLuckyBagRemaining: 999,
          maxQcCostYuan: 5432.189,
        },
      },
    });
    expect(clamped.dataPanel.secondaryMetrics).toEqual([
      'refund_amt',
      'refund_rate',
      'pay_items',
      'avg_order_value',
      'old_fans_pay_ratio',
      'coupon_pay_amt',
    ]);
    expect(clamped.dataPanel.alerts).toEqual({
      enabled: false,
      soundEnabled: true,
      minRoi1h: 100,
      minOnlineUsers: 0,
      minLuckyBagRemaining: 500,
      maxQcCostYuan: 5432.19,
    });

    const precision = normalizeLiveAutomationConfig({
      dataPanel: {
        primaryMetric: 'gmv',
        secondaryMetrics: [],
        defaultDetailTab: 'traffic',
        refreshIntervalSec: 30,
        alerts: {
          enabled: true,
          soundEnabled: false,
          minRoi1h: 5.456,
          minOnlineUsers: 120000,
          minLuckyBagRemaining: 3.6,
          maxQcCostYuan: 2000000,
        },
      },
    });
    expect(precision.dataPanel.alerts).toEqual({
      enabled: true,
      soundEnabled: false,
      minRoi1h: 5.46,
      minOnlineUsers: 100000,
      minLuckyBagRemaining: 4,
      maxQcCostYuan: 1000000,
    });
  });

  it('evaluates live data alerts accurately across ROI, online users, lucky bags, and Qianchuan cost', () => {
    const baseData: LiveAggregatedScreenData = {
      roomId: 'room_1',
      liveStatus: '直播中',
      metrics: {
        qc_roi_1h: 5.2,
        qc_cost: 3500,
        online_users: 18,
      },
      onlineTrend: [],
      trafficChannels: [],
      channelSource: 'none',
      sources: { compassTabOpen: false, qianchuanConnected: true },
      updatedAt: 1000,
    };

    const cfg = {
      enabled: true,
      soundEnabled: false,
      minRoi1h: 6,
      minOnlineUsers: 30,
      minLuckyBagRemaining: 5,
      maxQcCostYuan: 3000,
    };

    // Disabled config yields empty
    expect(evaluateLiveDataAlerts({ data: baseData, luckyBagRemaining: 2, config: { ...cfg, enabled: false } })).toEqual([]);
    expect(evaluateLiveDataAlerts({ data: baseData, luckyBagRemaining: 2, config: null })).toEqual([]);

    // All 4 alerts triggered
    const all = evaluateLiveDataAlerts({ data: baseData, luckyBagRemaining: 2, config: cfg });
    expect(all.map((a) => a.id)).toEqual(['low_roi', 'low_online', 'low_lucky_bag', 'high_qc_cost']);
    expect(all[0]).toMatchObject({ id: 'low_roi', severity: 'danger', title: '1h ROI 低于预警线' });
    expect(all[0].detail).toContain('5.20');
    expect(all[0].detail).toContain('6.00');
    expect(all[1]).toMatchObject({ id: 'low_online', severity: 'warning', title: '实时在线人数偏低' });
    expect(all[2]).toMatchObject({ id: 'low_lucky_bag', severity: 'warning', title: '待发福袋库存告急' });
    expect(all[3]).toMatchObject({ id: 'high_qc_cost', severity: 'warning', title: '千川消耗触达上限' });

    // 0 remaining lucky bags escalates severity to danger
    const zeroBag = evaluateLiveDataAlerts({ data: baseData, luckyBagRemaining: 0, config: cfg });
    expect(zeroBag.find((a) => a.id === 'low_lucky_bag')?.severity).toBe('danger');

    // Off-air status suppresses low_online; zero qc_cost suppresses low_roi
    const offAir = evaluateLiveDataAlerts({
      data: {
        ...baseData,
        liveStatus: '已下播',
        metrics: { ...baseData.metrics, qc_cost: 0 },
      },
      luckyBagRemaining: 10,
      config: cfg,
    });
    expect(offAir).toEqual([]);
  });

  it('detects near-duplicate lucky bag condition typos (e.g. 返场 vs 返厂) within the same prizeName', () => {
    const groups = groupLuckyBagsByTemplate(
      [
        makeLuckyBag({ activityId: 'a1', prizeName: '10元店铺红包', conditionText: '关注主播发返场福利' }),
        makeLuckyBag({ activityId: 'a2', prizeName: '10元店铺红包', conditionText: '关注主播发返厂福利' }),
        makeLuckyBag({ activityId: 'b1', prizeName: '20元无门槛券', conditionText: '关注主播发返场福利' }),
        makeLuckyBag({ activityId: 'c1', prizeName: '5元券', conditionText: '短口令1' }),
        makeLuckyBag({ activityId: 'c2', prizeName: '5元券', conditionText: '短口令2' }),
      ],
      [],
    );

    const diffs = findSimilarLuckyBagTemplateDiffs(groups);
    const keyA1 = buildLuckyBagTemplateKey({
      prizeName: '10元店铺红包',
      conditionText: '关注主播发返场福利',
      drawDurationMin: 5,
      prizeValueYuan: 10,
      prizeCount: 1,
    });
    const keyA2 = buildLuckyBagTemplateKey({
      prizeName: '10元店铺红包',
      conditionText: '关注主播发返厂福利',
      drawDurationMin: 5,
      prizeValueYuan: 10,
      prizeCount: 1,
    });
    const keyB1 = buildLuckyBagTemplateKey({
      prizeName: '20元无门槛券',
      conditionText: '关注主播发返场福利',
      drawDurationMin: 5,
      prizeValueYuan: 10,
      prizeCount: 1,
    });

    expect(diffs[keyA1]).toEqual({
      peerTemplateKey: keyA2,
      diffIndices: [6],
      diffCount: 1,
      summary: '与同奖品另一组口令仅差 1 字（疑似错字）',
    });
    expect(diffs[keyA2]).toEqual({
      peerTemplateKey: keyA1,
      diffIndices: [6],
      diffCount: 1,
      summary: '与同奖品另一组口令仅差 1 字（疑似错字）',
    });
    // Different prizeName or short condition (<6 chars) must not be flagged
    expect(diffs[keyB1]).toBeUndefined();
    expect(Object.keys(diffs)).toHaveLength(2);

    // Length difference of 1-2 chars is also detected
    const lenDiffGroups = groupLuckyBagsByTemplate(
      [
        makeLuckyBag({ activityId: 'd1', prizeName: '30元券', conditionText: '关注主播发送返场大吉' }),
        makeLuckyBag({ activityId: 'd2', prizeName: '30元券', conditionText: '关注主播发送返场大' }),
      ],
      [],
    );
    const lenDiffs = findSimilarLuckyBagTemplateDiffs(lenDiffGroups);
    expect(Object.keys(lenDiffs)).toHaveLength(2);
    const d1Info = Object.values(lenDiffs).find((v) => v.diffIndices.length === 1);
    expect(d1Info?.diffCount).toBe(1);
    expect(d1Info?.diffIndices).toEqual([9]);
  });
});

describe('room session transition & cloud push reconciliation', () => {
  it('applies persistent flags on real room change and no-ops on same room or live-control fallback', () => {
    const config = normalizeLiveAutomationConfig({
      autoComment: { persistent: true, intervalSec: 60, cycleIntervalSec: 60, order: 'sequential', activeGroupId: '', autoPinIndices: [] },
      explainCarousel: { persistent: false, singleMode: 'periodic', intervalSec: 10, durationSec: 9, autoPromptBoard: false, autoSendSellingPoint: false, autoPinSellingPoint: false, multiEnabled: false, order: 'sequential', loopRestart: true, selectionMode: 'by_index', selectedProductIds: [], selectedIndices: [], interleaveWithAiExplain: true },
      autoLuckyBag: { persistent: false, intervalSec: 3, mode: 'multi_loop', maxConcurrent: 2 },
    });
    const runtime = {
      ...createDefaultLiveAutomationLocalRuntime(),
      lastRoomId: 'room_1',
      running: {
        autoComment: true,
        explainCarousel: true,
        autoLuckyBag: true,
      },
      sessionOverrides: {
        selectedLuckyBagTemplateKeys: ['tpl_old'],
        commentCursor: 4,
        carouselCursor: 2,
      },
    };

    const sameRoom = applyRoomSessionTransition(runtime, config, 'room_1');
    expect(sameRoom.changed).toBe(false);
    expect(sameRoom.runtime.running).toEqual({ autoComment: true, explainCarousel: true, autoLuckyBag: true });

    const fallbackRoom = applyRoomSessionTransition(runtime, config, 'live-control');
    expect(fallbackRoom.changed).toBe(false);
    expect(fallbackRoom.runtime.lastRoomId).toBe('room_1');
    expect(fallbackRoom.runtime.running).toEqual({ autoComment: true, explainCarousel: true, autoLuckyBag: true });

    expect(isPlaceholderRoomId('live-control:振林家具旗舰店')).toBe(true);
    expect(isPlaceholderRoomId('LIVE_CONTROL:shopA')).toBe(true);
    expect(isPlaceholderRoomId('7451234567890')).toBe(false);

    const shopPlaceholderRoom = applyRoomSessionTransition(
      runtime,
      config,
      'live-control:振林家具旗舰店',
    );
    expect(shopPlaceholderRoom.changed).toBe(false);
    expect(shopPlaceholderRoom.runtime.lastRoomId).toBe('room_1');
    expect(shopPlaceholderRoom.runtime.running).toEqual({
      autoComment: true,
      explainCarousel: true,
      autoLuckyBag: true,
    });

    const underscorePlaceholderRoom = applyRoomSessionTransition(
      runtime,
      config,
      'live_control:振林家具旗舰店',
    );
    expect(underscorePlaceholderRoom.changed).toBe(false);
    expect(underscorePlaceholderRoom.runtime.lastRoomId).toBe('room_1');

    // First-ever seed ('' -> 'room_1') keeps running flags; subsequent 'room_1' -> 'room_2' applies persistent rules
    const brandNewRuntime = {
      ...createDefaultLiveAutomationLocalRuntime(),
      lastRoomId: '',
      running: { autoComment: true, explainCarousel: true, autoLuckyBag: true },
    };
    const seeded = applyRoomSessionTransition(brandNewRuntime, config, 'room_1');
    expect(seeded.changed).toBe(true);
    expect(seeded.runtime.lastRoomId).toBe('room_1');
    expect(seeded.runtime.running).toEqual({
      autoComment: true,
      explainCarousel: true,
      autoLuckyBag: true,
    });
    const afterSeedSwitch = applyRoomSessionTransition(seeded.runtime, config, 'room_2');
    expect(afterSeedSwitch.changed).toBe(true);
    expect(afterSeedSwitch.runtime.lastRoomId).toBe('room_2');
    expect(afterSeedSwitch.runtime.running).toEqual({
      autoComment: true,
      explainCarousel: false,
      autoLuckyBag: false,
    });

    const switched = applyRoomSessionTransition(runtime, config, 'room_2');
    expect(switched.changed).toBe(true);
    expect(switched.runtime.lastRoomId).toBe('room_2');
    expect(switched.runtime.running).toEqual({
      autoComment: true,
      explainCarousel: false,
      autoLuckyBag: false,
    });
    expect(switched.runtime.sessionOverrides.selectedLuckyBagTemplateKeys).toEqual([]);
    expect(switched.runtime.sessionOverrides.commentCursor).toBe(0);
    expect(switched.runtime.sessionOverrides.carouselCursor).toBe(0);
  });

  it('clears stale localCommentGroupsOverride on liveAutomation overwrite while preserving switches and tab preferences', () => {
    const config = normalizeLiveAutomationConfig({
      commentGroups: [{ id: 'cloud_1', name: '云端组', items: ['云端话术'], updatedAt: 100 }],
    });
    const runtime = {
      ...createDefaultLiveAutomationLocalRuntime(),
      defaultConsoleTab: 'data' as const,
      running: { autoComment: true, explainCarousel: false, autoLuckyBag: true },
      lastRoomId: 'room_1',
      localCommentGroupsOverride: {
        baseCloudVersion: 3,
        groups: [{ id: 'local_1', name: '临时组', items: ['现场临时话术'], updatedAt: 200 }],
      },
      sessionOverrides: {
        selectedLuckyBagTemplateKeys: ['bag_tpl_1'],
        commentCursor: 1,
        carouselCursor: 0,
      },
    };

    expect(resolveEffectiveCommentGroups(config, runtime)).toEqual({
      groups: runtime.localCommentGroupsOverride.groups,
      isLocalOverride: true,
    });

    const excluded = reconcileLocalRuntimeWithCloudPush(runtime, 5, 'overwrite', false);
    expect(excluded.clearedLocalGroupsOverride).toBe(false);
    expect(excluded.runtime.localCommentGroupsOverride).toBeDefined();

    const merged = reconcileLocalRuntimeWithCloudPush(runtime, 5, 'merge', true);
    expect(merged.clearedLocalGroupsOverride).toBe(false);
    expect(merged.runtime.localCommentGroupsOverride).toBeDefined();

    const overwritten = reconcileLocalRuntimeWithCloudPush(runtime, 5, 'overwrite', true);
    expect(overwritten.clearedLocalGroupsOverride).toBe(true);
    expect(overwritten.runtime.localCommentGroupsOverride).toBeUndefined();
    expect(overwritten.runtime.running).toEqual({ autoComment: true, explainCarousel: false, autoLuckyBag: true });
    expect(overwritten.runtime.defaultConsoleTab).toBe('data');
    expect(overwritten.runtime.sessionOverrides.selectedLuckyBagTemplateKeys).toEqual(['bag_tpl_1']);

    expect(resolveEffectiveCommentGroups(config, overwritten.runtime)).toEqual({
      groups: config.commentGroups,
      isLocalOverride: false,
    });
  });

  it('clears localCommentGroupsOverride on same-version overwrite push while preserving runtime preferences', () => {
    const runtime = {
      ...createDefaultLiveAutomationLocalRuntime(),
      defaultConsoleTab: 'automation' as const,
      running: { autoComment: true, explainCarousel: true, autoLuckyBag: false },
      lastRoomId: 'room_same_ver',
      localCommentGroupsOverride: {
        baseCloudVersion: 7,
        groups: [{ id: 'local_1', name: '临时组', items: ['旧临时话术'], updatedAt: 200 }],
      },
      sessionOverrides: {
        selectedLuckyBagTemplateKeys: ['bag_same_1'],
        commentCursor: 3,
        carouselCursor: 1,
      },
      luckyBagCopyLogs: [
        {
          id: 'log_1',
          timestamp: 1000,
          prizeName: '10元红包',
          requestedCount: 2,
          succeededCount: 2,
          failedCount: 0,
          status: 'done' as const,
        },
      ],
    };

    const res = reconcileLocalRuntimeWithCloudPush(runtime, 7, 'overwrite', true);
    expect(res.clearedLocalGroupsOverride).toBe(true);
    expect(res.mergedLocalGroupsOverride).toBe(false);
    expect(res.runtime.localCommentGroupsOverride).toBeUndefined();
    expect(res.runtime.running).toEqual({
      autoComment: true,
      explainCarousel: true,
      autoLuckyBag: false,
    });
    expect(res.runtime.defaultConsoleTab).toBe('automation');
    expect(res.runtime.lastRoomId).toBe('room_same_ver');
    expect(res.runtime.sessionOverrides).toEqual({
      selectedLuckyBagTemplateKeys: ['bag_same_1'],
      commentCursor: 3,
      carouselCursor: 1,
    });
    expect(res.runtime.luckyBagCopyLogs).toHaveLength(1);
  });

  it('merges new and modified cloud comment groups into localCommentGroupsOverride on newer merge push without clobbering unchanged groups or same-version edits', () => {
    const prevCloudGroups = [
      { id: 'cg_unchanged', name: '默认暖场组', items: ['云端旧暖场'], updatedAt: 100 },
      { id: 'cg_changed', name: '热卖促单组', items: ['云端旧促单'], updatedAt: 100 },
    ];
    const runtime = {
      ...createDefaultLiveAutomationLocalRuntime(),
      defaultConsoleTab: 'data' as const,
      running: { autoComment: true, explainCarousel: false, autoLuckyBag: true },
      lastRoomId: 'room_merge_1',
      localCommentGroupsOverride: {
        baseCloudVersion: 4,
        groups: [
          { id: 'cg_unchanged', name: '默认暖场组', items: ['运营本机微调话术'], updatedAt: 300 },
          { id: 'cg_changed', name: '热卖促单组', items: ['运营旧微调'], updatedAt: 300 },
          { id: 'cg_local_only', name: '主播专属临时组', items: ['本机独有话术'], updatedAt: 300 },
        ],
      },
      sessionOverrides: {
        selectedLuckyBagTemplateKeys: ['tpl_keep'],
        commentCursor: 2,
        carouselCursor: 1,
      },
    };

    // 1) Unrelated push (e.g. FAQ-only bump) where cloud commentGroups are identical to prevCloudGroups:
    // must NOT clobber local edits and must return mergedLocalGroupsOverride=false
    const unchangedPush = reconcileLocalRuntimeWithCloudPush(
      runtime,
      5,
      'merge',
      true,
      prevCloudGroups,
      prevCloudGroups,
    );
    expect(unchangedPush.clearedLocalGroupsOverride).toBe(false);
    expect(unchangedPush.mergedLocalGroupsOverride).toBe(false);
    expect(unchangedPush.runtime).toBe(runtime);
    expect(unchangedPush.runtime.localCommentGroupsOverride?.groups[0].items).toEqual([
      '运营本机微调话术',
    ]);

    // 2) Newer merge push with one modified cloud group and one brand-new cloud group:
    // updates modified group, appends new group, preserves unchanged group's local edit & local-only group
    const incomingCloudGroups = [
      { id: 'cg_unchanged', name: '默认暖场组', items: ['云端旧暖场'], updatedAt: 100 },
      { id: 'cg_changed', name: '热卖促单组（升级版）', items: ['云端新促单1', '云端新促单2'], updatedAt: 500 },
      { id: 'cg_brand_new', name: '云端新增福利组', items: ['云端福利话术'], updatedAt: 500 },
    ];
    const mergedPush = reconcileLocalRuntimeWithCloudPush(
      runtime,
      5,
      'merge',
      true,
      incomingCloudGroups,
      prevCloudGroups,
    );
    expect(mergedPush.clearedLocalGroupsOverride).toBe(false);
    expect(mergedPush.mergedLocalGroupsOverride).toBe(true);
    expect(mergedPush.runtime.localCommentGroupsOverride?.baseCloudVersion).toBe(5);
    expect(mergedPush.runtime.localCommentGroupsOverride?.groups).toEqual([
      { id: 'cg_unchanged', name: '默认暖场组', items: ['运营本机微调话术'], updatedAt: 300 },
      { id: 'cg_changed', name: '热卖促单组（升级版）', items: ['云端新促单1', '云端新促单2'], updatedAt: 500 },
      { id: 'cg_local_only', name: '主播专属临时组', items: ['本机独有话术'], updatedAt: 300 },
      { id: 'cg_brand_new', name: '云端新增福利组', items: ['云端福利话术'], updatedAt: 500 },
    ]);
    expect(mergedPush.runtime.running).toEqual({
      autoComment: true,
      explainCarousel: false,
      autoLuckyBag: true,
    });
    expect(mergedPush.runtime.sessionOverrides.selectedLuckyBagTemplateKeys).toEqual(['tpl_keep']);

    // 3) Same-version re-sync in merge mode must NOT clobber fresh local edits
    const sameVersionMerge = reconcileLocalRuntimeWithCloudPush(
      runtime,
      4,
      'merge',
      true,
      incomingCloudGroups,
      prevCloudGroups,
    );
    expect(sameVersionMerge.clearedLocalGroupsOverride).toBe(false);
    expect(sameVersionMerge.mergedLocalGroupsOverride).toBe(false);
    expect(sameVersionMerge.runtime).toBe(runtime);

    // 4) Name match when another local entry already holds cloudGroup.id keeps matched entry's id
    const collisionRuntime = {
      ...createDefaultLiveAutomationLocalRuntime(),
      localCommentGroupsOverride: {
        baseCloudVersion: 2,
        groups: [
          { id: 'cg_cloud_new_id', name: '占用ID的本地组', items: ['本地占位'], updatedAt: 200 },
          { id: 'cg_local_alias', name: '热卖组', items: ['旧热卖'], updatedAt: 200 },
        ],
      },
    };
    const collisionMerged = reconcileLocalRuntimeWithCloudPush(
      collisionRuntime,
      3,
      'merge',
      true,
      [{ id: 'cg_cloud_new_id', name: ' 热卖组 ', items: ['云端新热卖'], updatedAt: 400 }],
      [],
    );
    expect(collisionMerged.mergedLocalGroupsOverride).toBe(true);
    expect(collisionMerged.runtime.localCommentGroupsOverride?.groups).toEqual([
      { id: 'cg_cloud_new_id', name: ' 热卖组 ', items: ['云端新热卖'], updatedAt: 400 },
      { id: 'cg_local_alias', name: '热卖组', items: ['旧热卖'], updatedAt: 200 },
    ]);
    // Name match aligns id to cloudGroup.id when no other local entry holds cloudGroup.id
    const nameCollisionRuntime = {
      ...createDefaultLiveAutomationLocalRuntime(),
      localCommentGroupsOverride: {
        baseCloudVersion: 2,
        groups: [
          { id: 'cg_local_alias', name: '热卖组', items: ['旧热卖'], updatedAt: 200 },
        ],
      },
    };
    const nameAligned = reconcileLocalRuntimeWithCloudPush(
      nameCollisionRuntime,
      3,
      'merge',
      true,
      [{ id: 'cg_cloud_new_id', name: '热卖组', items: ['云端新热卖'], updatedAt: 400 }],
      [],
    );
    expect(nameAligned.mergedLocalGroupsOverride).toBe(true);
    expect(nameAligned.runtime.localCommentGroupsOverride?.groups).toEqual([
      { id: 'cg_cloud_new_id', name: '热卖组', items: ['云端新热卖'], updatedAt: 400 },
    ]);
  });
});

describe('comment order & explain carousel target resolvers', () => {
  it('builds sequential and deterministic Fisher-Yates random send orders without duplicates', () => {
    expect(buildCommentSendOrder(0, 'sequential')).toEqual([]);
    expect(buildCommentSendOrder(4, 'sequential')).toEqual([0, 1, 2, 3]);
    const rand = buildCommentSendOrder(5, 'random', () => 0.25);
    expect(rand).toHaveLength(5);
    expect([...rand].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4]);
    expect(rand).not.toEqual([0, 1, 2, 3, 4]);
  });

  it('resolves explain carousel targets by_index in exact order (skipping missing) and by_product stably across index shifts', () => {
    const products = [
      makeProduct(1, 'pid_a'),
      makeProduct(2, 'pid_b'),
      makeProduct(4, 'pid_d'),
      makeProduct(5, 'pid_e'),
    ];
    const baseCfg = createDefaultLiveAutomationConfig().explainCarousel;

    const byIdx = resolveExplainCarouselTargets(
      { ...baseCfg, selectionMode: 'by_index', selectedIndices: [5, 1, 3, 2, 4, 1] },
      products,
    );
    expect(byIdx.map((p) => p.linkIndex)).toEqual([5, 1, 2, 4]);

    const shiftedProducts = [
      makeProduct(9, 'pid_d'),
      makeProduct(12, 'pid_b'),
    ];
    const byProd = resolveExplainCarouselTargets(
      { ...baseCfg, selectionMode: 'by_product', selectedProductIds: ['pid_b', 'pid_missing', 'pid_d'] },
      shiftedProducts,
    );
    expect(byProd.map((p) => p.productId)).toEqual(['pid_b', 'pid_d']);
    expect(byProd.map((p) => p.linkIndex)).toEqual([12, 9]);
  });
});

describe('lucky bag grouping & multi-loop scheduler', () => {
  it('groups identical 10元店铺红包 pending rows and schedules multi_loop with maxConcurrent=2 and in-flight guard', () => {
    const pendingA = Array.from({ length: 44 }, (_, i) =>
      makeLuckyBag({ activityId: `a_${i}`, prizeName: '10元店铺红包' }),
    );
    const pendingB = [
      makeLuckyBag({ activityId: 'b_0', prizeName: '20元无门槛券', prizeValueYuan: 20 }),
      makeLuckyBag({ activityId: 'b_1', prizeName: '20元无门槛券', prizeValueYuan: 20 }),
    ];
    const runningA = makeLuckyBag({
      activityId: 'r_a',
      prizeName: '10元店铺红包',
      actStatus: 2,
      countdownSec: 18,
    });

    const keyA = buildLuckyBagTemplateKey(pendingA[0]);
    const keyB = buildLuckyBagTemplateKey(pendingB[0]);
    expect(keyA).not.toBe(keyB);

    const groups = groupLuckyBagsByTemplate([...pendingA, ...pendingB], [runningA]);
    const groupA = groups.find((g) => g.templateKey === keyA);
    const groupB = groups.find((g) => g.templateKey === keyB);
    expect(groupA?.remainingCount).toBe(44);
    expect(groupA?.runningCount).toBe(1);
    expect(groupA?.nearestCountdownSec).toBe(18);
    expect(groupB?.remainingCount).toBe(2);
    expect(groupB?.runningCount).toBe(0);

    // Full concurrency (running + inFlight >= 2) returns null and NOT exhausted
    const full = selectNextLuckyBagToLaunch({
      mode: 'multi_loop',
      maxConcurrent: 2,
      pending: [...pendingA, ...pendingB],
      running: [runningA],
      selectedTemplateKeys: [keyA, keyB],
      inFlightActivityIds: new Set(['b_0']),
    });
    expect(full.activity).toBeNull();
    expect(full.exhausted).toBe(false);

    // One running (template A), one slot open: prefers template B which is not running
    const pickB = selectNextLuckyBagToLaunch({
      mode: 'multi_loop',
      maxConcurrent: 2,
      pending: [...pendingA, ...pendingB],
      running: [runningA],
      selectedTemplateKeys: [keyA, keyB],
      inFlightActivityIds: new Set(),
    });
    expect(pickB.exhausted).toBe(false);
    expect(pickB.activity?.activityId).toBe('b_0');

    // Skips in-flight IDs even when another slot is open
    const skipInFlight = selectNextLuckyBagToLaunch({
      mode: 'multi_loop',
      maxConcurrent: 2,
      pending: pendingB,
      running: [],
      selectedTemplateKeys: [keyB],
      inFlightActivityIds: new Set(['b_0']),
    });
    expect(skipInFlight.activity?.activityId).toBe('b_1');
    expect(skipInFlight.exhausted).toBe(false);

    // Selected templates have 0 pending remaining => exhausted
    const empty = selectNextLuckyBagToLaunch({
      mode: 'multi_loop',
      maxConcurrent: 2,
      pending: pendingB,
      running: [],
      selectedTemplateKeys: [keyA],
      inFlightActivityIds: new Set(),
    });
    expect(empty.activity).toBeNull();
    expect(empty.exhausted).toBe(true);
  });
});

describe('bundle sync round-trip for liveAutomation', () => {
  it('supports overwrite without mutating faqs/warmups and merges commentGroups by normalized group name', () => {
    const source = createDefaultStateBundle();
    source.faqs = [{ id: 'f_src', category: 'c', question: '源问题', keywords: [], answer: '源答复', enabled: true }];
    source.warmups = [{ id: 'w_src', category: 'c', text: '源暖场', enabled: true }];
    source.liveAutomationConfig = normalizeLiveAutomationConfig({
      dataPanel: {
        primaryMetric: 'qc_roi_1h',
        secondaryMetrics: ['gmv', 'new_fans', 'pay_users', 'gpm', 'qc_cost', 'qc_order_cost'],
        defaultDetailTab: 'qianchuan',
        qianchuanAavid: '1737597317264398',
        refreshIntervalSec: 6,
      },
      commentGroups: [
        { id: 'cg_incoming_hot', name: '热卖组 ', items: ['新版热卖话术1', '新版热卖话术2'], updatedAt: 500 },
        { id: 'cg_incoming_new', name: '上新组', items: ['上新话术'], updatedAt: 500 },
      ],
      autoComment: {
        persistent: true,
        intervalSec: 45,
        cycleIntervalSec: 90,
        order: 'random',
        activeGroupId: 'cg_incoming_hot',
        autoPinIndices: [1],
      },
      explainCarousel: {
        persistent: false,
        singleMode: 'periodic',
        intervalSec: 12,
        durationSec: 8,
        autoPromptBoard: true,
        autoSendSellingPoint: true,
        autoPinSellingPoint: true,
        multiEnabled: true,
        order: 'sequential',
        loopRestart: true,
        selectionMode: 'by_index',
        selectedProductIds: [],
        selectedIndices: [1, 2, 4, 5],
        interleaveWithAiExplain: true,
      },
      autoLuckyBag: {
        persistent: false,
        intervalSec: 4,
        mode: 'multi_loop',
        maxConcurrent: 2,
      },
    });
    source.stores = [
      createStoreProfile({
        id: source.activeStoreId,
        name: '振林家具旗舰店',
        isDefault: true,
        cloneFrom: source,
      }),
    ];

    const target = createDefaultStateBundle();
    target.faqs = [{ id: 'f_tgt', category: 'c', question: '目标问题', keywords: [], answer: '目标答复', enabled: true }];
    target.warmups = [{ id: 'w_tgt', category: 'c', text: '目标暖场', enabled: true }];
    target.liveAutomationConfig = normalizeLiveAutomationConfig({
      commentGroups: [
        { id: 'cg_existing_keep', name: '保留旧组', items: ['旧组话术'], updatedAt: 100 },
        { id: 'cg_existing_hot', name: '热卖组', items: ['旧版热卖话术'], updatedAt: 100 },
      ],
      autoComment: {
        persistent: false,
        intervalSec: 60,
        cycleIntervalSec: 60,
        order: 'sequential',
        activeGroupId: 'cg_existing_keep',
        autoPinIndices: [],
      },
    });
    target.stores = [
      createStoreProfile({
        id: source.activeStoreId,
        name: '振林家具旗舰店',
        isDefault: true,
        cloneFrom: target,
      }),
    ];

    const exported = exportConfigBundle(source, { sections: ['liveAutomation'] });
    const parsed = parseConfigBundle(JSON.stringify(exported));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.bundle.sections).toEqual(['liveAutomation']);

    const overwritten = applyConfigBundleImport(target, parsed.bundle, { mode: 'overwrite' });
    expect(overwritten.nextState.faqs).toEqual(target.faqs);
    expect(overwritten.nextState.warmups).toEqual(target.warmups);
    expect(overwritten.nextState.liveAutomationConfig?.dataPanel.qianchuanAavid).toBe('1737597317264398');
    expect(overwritten.nextState.liveAutomationConfig?.explainCarousel.selectedIndices).toEqual([1, 2, 4, 5]);
    expect(overwritten.nextState.stores[0].liveAutomationConfig?.dataPanel.qianchuanAavid).toBe('1737597317264398');
    expect(overwritten.nextState.liveAutomationConfig?.commentGroups.map((g) => g.name)).toEqual([
      '热卖组',
      '上新组',
    ]);

    const merged = applyConfigBundleImport(target, parsed.bundle, { mode: 'merge' });
    expect(merged.nextState.faqs).toEqual(target.faqs);
    expect(merged.nextState.warmups).toEqual(target.warmups);
    const mergedGroups = merged.nextState.liveAutomationConfig?.commentGroups || [];
    expect(mergedGroups.map((g) => g.name)).toContain('保留旧组');
    expect(mergedGroups.map((g) => g.name)).toContain('热卖组');
    expect(mergedGroups.map((g) => g.name)).toContain('上新组');
    expect(mergedGroups.find((g) => g.name === '热卖组')?.items).toEqual([
      '新版热卖话术1',
      '新版热卖话术2',
    ]);
    expect(mergedGroups.find((g) => g.name === '保留旧组')?.items).toEqual(['旧组话术']);
    expect(mergedGroups.find((g) => g.name === '热卖组')?.id).toBe('cg_existing_hot');
    expect(merged.nextState.liveAutomationConfig?.autoComment.activeGroupId).toBe('cg_existing_hot');
    expect(merged.nextState.stores[0].liveAutomationConfig?.commentGroups).toHaveLength(3);
  });

  it('updates a renamed cloud comment group in place on merge import without duplicating it and keeps activeGroupId valid', () => {
    const local = createDefaultStateBundle();
    local.liveAutomationConfig = normalizeLiveAutomationConfig({
      commentGroups: [
        { id: 'cg_keep', name: '常规组', items: ['常规话术'], updatedAt: 100 },
        { id: 'cg_hot', name: '老热卖组', items: ['旧热卖话术'], updatedAt: 100 },
      ],
      autoComment: {
        persistent: false,
        intervalSec: 60,
        cycleIntervalSec: 60,
        order: 'sequential',
        activeGroupId: 'cg_hot',
        autoPinIndices: [],
      },
    });
    local.stores = [
      createStoreProfile({
        id: local.activeStoreId,
        name: '振林家具旗舰店',
        isDefault: true,
        cloneFrom: local,
      }),
    ];

    const cloud = createDefaultStateBundle();
    cloud.liveAutomationConfig = normalizeLiveAutomationConfig({
      commentGroups: [
        { id: 'cg_hot', name: '新爆款促单组', items: ['新爆款话术1', '新爆款话术2'], updatedAt: 500 },
      ],
      autoComment: {
        persistent: false,
        intervalSec: 45,
        cycleIntervalSec: 60,
        order: 'sequential',
        activeGroupId: 'cg_hot',
        autoPinIndices: [],
      },
    });
    cloud.stores = [
      createStoreProfile({
        id: local.activeStoreId,
        name: '振林家具旗舰店',
        isDefault: true,
        cloneFrom: cloud,
      }),
    ];

    const bundle = exportConfigBundle(cloud, { sections: ['liveAutomation'] });
    const merged = applyConfigBundleImport(local, bundle, { mode: 'merge' }).nextState;
    const groups = merged.liveAutomationConfig?.commentGroups || [];

    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.id)).toEqual(['cg_keep', 'cg_hot']);
    expect(groups.map((g) => g.name)).toEqual(['常规组', '新爆款促单组']);
    expect(groups[1].items).toEqual(['新爆款话术1', '新爆款话术2']);
    expect(merged.liveAutomationConfig?.autoComment.activeGroupId).toBe('cg_hot');
    expect(merged.stores[0].liveAutomationConfig?.commentGroups).toHaveLength(2);
    expect(merged.stores[0].liveAutomationConfig?.commentGroups[1].name).toBe('新爆款促单组');
  });

  it('preserves local autoSendAiReply and autoSendGuardMode when incoming cloud bundle omits them across merge, partial overwrite, and full overwrite', () => {
    const local = createDefaultStateBundle();
    local.llmConfig.autoSendAiReply = true;
    local.llmConfig.autoSendGuardMode = 'all_eligible';
    local.stores = [
      createStoreProfile({
        id: local.activeStoreId,
        name: '振林家具旗舰店',
        isDefault: true,
        cloneFrom: local,
      }),
    ];

    const cloudSource = createDefaultStateBundle();
    cloudSource.llmConfig.systemPrompt = '云端新版提示词';
    cloudSource.stores = [
      createStoreProfile({
        id: local.activeStoreId,
        name: '振林家具旗舰店',
        isDefault: true,
        cloneFrom: cloudSource,
      }),
    ];

    const cloudBundle = exportConfigBundle(cloudSource, {
      sections: ['llmPrompts', 'stores'],
      includeApiKeys: false,
    });
    // Simulate cloud server stripping operator-local auto-send fields
    delete cloudBundle.data.llmPrompts?.autoSendAiReply;
    delete cloudBundle.data.llmPrompts?.autoSendGuardMode;
    for (const s of cloudBundle.data.stores || []) {
      delete s.llmOverride.autoSendAiReply;
      delete s.llmOverride.autoSendGuardMode;
    }

    const merged = applyConfigBundleImport(local, cloudBundle, { mode: 'merge' }).nextState;
    expect(merged.llmConfig.systemPrompt).toBe('云端新版提示词');
    expect(merged.llmConfig.autoSendAiReply).toBe(true);
    expect(merged.llmConfig.autoSendGuardMode).toBe('all_eligible');
    expect(merged.stores[0].llmOverride.autoSendAiReply).toBe(true);
    expect(merged.stores[0].llmOverride.autoSendGuardMode).toBe('all_eligible');

    const partialOverwrite = applyConfigBundleImport(local, cloudBundle, {
      mode: 'overwrite',
      selectedSections: ['llmPrompts', 'stores'],
    }).nextState;
    expect(partialOverwrite.llmConfig.autoSendAiReply).toBe(true);
    expect(partialOverwrite.llmConfig.autoSendGuardMode).toBe('all_eligible');
    expect(partialOverwrite.stores[0].llmOverride.autoSendAiReply).toBe(true);
    expect(partialOverwrite.stores[0].llmOverride.autoSendGuardMode).toBe('all_eligible');

    const fullBundle = exportConfigBundle(cloudSource, { includeApiKeys: false });
    delete fullBundle.data.llmPrompts?.autoSendAiReply;
    delete fullBundle.data.llmPrompts?.autoSendGuardMode;
    for (const s of fullBundle.data.stores || []) {
      delete s.llmOverride.autoSendAiReply;
      delete s.llmOverride.autoSendGuardMode;
    }
    const fullOverwrite = applyConfigBundleImport(local, fullBundle, { mode: 'overwrite' }).nextState;
    expect(fullOverwrite.llmConfig.autoSendAiReply).toBe(true);
    expect(fullOverwrite.llmConfig.autoSendGuardMode).toBe('all_eligible');
    expect(fullOverwrite.stores[0].llmOverride.autoSendAiReply).toBe(true);
    expect(fullOverwrite.stores[0].llmOverride.autoSendGuardMode).toBe('all_eligible');

    // Explicit local JSON bundle export keeps full roundtrip when fields are explicitly provided
    const explicitBundle = exportConfigBundle(cloudSource, { sections: ['llmPrompts'] });
    expect(explicitBundle.data.llmPrompts?.autoSendAiReply).toBe(false);
    const explicitApplied = applyConfigBundleImport(local, explicitBundle, {
      mode: 'overwrite',
    }).nextState;
    expect(explicitApplied.llmConfig.autoSendAiReply).toBe(false);
    expect(explicitApplied.llmConfig.autoSendGuardMode).toBe('faq_and_safe');
  });

  it('preserves local alerts, autoRefreshEnabled, and 18 secondaryMetrics when merging a partial liveAutomation bundle', () => {
    const local = createDefaultStateBundle();
    local.liveAutomationConfig = normalizeLiveAutomationConfig({
      dataPanel: {
        primaryMetric: 'gmv',
        secondaryMetrics: [...SECONDARY_METRIC_PRESETS.full18],
        defaultDetailTab: 'sales',
        autoRefreshEnabled: false,
        refreshIntervalSec: 45,
        alerts: {
          enabled: true,
          soundEnabled: true,
          minRoi1h: 7.5,
          minOnlineUsers: 50,
          minLuckyBagRemaining: 8,
          maxQcCostYuan: 5000,
        },
      },
    });
    local.stores = [
      createStoreProfile({
        id: local.activeStoreId,
        name: '振林家具旗舰店',
        isDefault: true,
        cloneFrom: local,
      }),
    ];

    const partialBundle = {
      bundleFormat: 'jjzl-douyin-assistant-bundle' as const,
      bundleVersion: 1 as const,
      appVersion: '2.0.0',
      exportedAt: Date.now(),
      includeApiKeys: false,
      sections: ['liveAutomation' as const],
      data: {
        activeStoreId: local.activeStoreId,
        liveAutomationConfig: {
          dataPanel: {
            primaryMetric: 'gmv',
            defaultDetailTab: 'traffic',
            qianchuanAavid: '1888999900001111',
            refreshIntervalSec: 30,
          },
          commentGroups: [{ id: 'cg_new', name: '新组', items: ['测试话术'], updatedAt: 1 }],
          autoComment: local.liveAutomationConfig.autoComment,
          explainCarousel: local.liveAutomationConfig.explainCarousel,
          autoLuckyBag: local.liveAutomationConfig.autoLuckyBag,
        } as unknown as NonNullable<typeof local.liveAutomationConfig>,
      },
    };

    const merged = applyConfigBundleImport(local, partialBundle, { mode: 'merge' }).nextState;
    expect(merged.liveAutomationConfig?.dataPanel.qianchuanAavid).toBe('1888999900001111');
    expect(merged.liveAutomationConfig?.dataPanel.autoRefreshEnabled).toBe(false);
    expect(merged.liveAutomationConfig?.dataPanel.secondaryMetrics).toEqual([
      ...SECONDARY_METRIC_PRESETS.full18,
    ]);
    expect(merged.liveAutomationConfig?.dataPanel.alerts).toEqual({
      enabled: true,
      soundEnabled: true,
      minRoi1h: 7.5,
      minOnlineUsers: 50,
      minLuckyBagRemaining: 8,
      maxQcCostYuan: 5000,
    });
  });

  it('suppresses low_lucky_bag and low_roi alerts when liveStatus is off-air (已下播/未开播/已结束)', () => {
    const cfg = {
      enabled: true,
      soundEnabled: false,
      minRoi1h: 6,
      minOnlineUsers: 30,
      minLuckyBagRemaining: 5,
      maxQcCostYuan: 0,
    };
    for (const status of ['已下播', '未开播', '已结束']) {
      const data: LiveAggregatedScreenData = {
        roomId: 'room_off',
        liveStatus: status,
        metrics: { qc_roi_1h: 2.0, qc_cost: 1200, online_users: 0 },
        onlineTrend: [],
        trafficChannels: [],
        channelSource: 'none',
        sources: { compassTabOpen: false, qianchuanConnected: true },
        updatedAt: 1000,
      };
      const alerts = evaluateLiveDataAlerts({ data, luckyBagRemaining: 0, config: cfg });
      expect(alerts).toEqual([]);
    }
  });

  it('ignores deleted ghost template keys in list_loop mode so visible pending bags still launch', () => {
    const bagA = makeLuckyBag({ activityId: 'bag_a1', prizeName: '10元店铺红包' });
    const res = selectNextLuckyBagToLaunch({
      mode: 'list_loop',
      maxConcurrent: 1,
      pending: [bagA],
      running: [],
      selectedTemplateKeys: ['deleted_ghost_template|missing|5|99|1'],
      inFlightActivityIds: new Set(),
    });
    expect(res.exhausted).toBe(false);
    expect(res.activity?.activityId).toBe('bag_a1');
  });
});
