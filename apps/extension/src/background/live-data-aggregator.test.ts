import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultLiveAutomationConfig,
  type ConfigBundlePackage,
  type LiveAutomationLocalRuntime,
  type LiveConsoleMetricsSnapshot,
  type LiveConsoleProductItem,
  type StoreProfile,
} from '@douyin-assistant/shared';
import {
  LIVE_DATA_DNR_RULE_COMPASS_ID,
  LIVE_DATA_DNR_RULE_QIANCHUAN_ID,
  LIVE_DATA_ROOMS_SESSION_STORAGE_KEY,
  QC_META_STORAGE_KEY,
  QC_STAT_TEMPLATES_STORAGE_KEY,
  LiveDataAggregator,
  buildLiveDataScreenUrl,
  parseQc5MinTimestamp,
  preserveLocalAutomationOnCloudConfig,
  rankQianchuanAccountCandidates,
  resolveCloudLiveAutomationTargetStoreIds,
} from './live-data-aggregator.js';
import {
  buildCompassRefreshUrls,
  classifyCompassUrl,
  COMPASS_CORE_DATA_INDEXES,
  COMPASS_EXTENDED_CORE_DATA_INDEXES,
} from '../content/compass-page-bridge.js';

const ROOM_ID = '7724153917747055387';
const AAVID = '1737597317264398';

describe('LiveDataAggregator', () => {
  let aggregator: LiveDataAggregator;

  beforeEach(() => {
    aggregator = new LiveDataAggregator();
  });

  it('parses Compass core_data units (fen->yuan, ratio->pct, time->sec)', () => {
    const rawCompassCore = {
      st: 0,
      data: {
        pay_amt_all: 2050000,
        pay_amt: 1980100,
        real_pay_amt: 1980100,
        core_data: [
          {
            index_name: 'pay_amt',
            index_display: '用户支付金额',
            value: { unit: 'price', value: 1771901 },
          },
          {
            index_name: 'watch_pay_ucnt_ratio',
            index_display: '观看成交转化率',
            value: { unit: 'ratio', value: 0.006757 },
          },
          {
            index_name: 'avg_watch_duration',
            index_display: '人均观看时长',
            value: { unit: 'time', value: 139 },
          },
          {
            index_name: 'live_follow_ucnt',
            index_display: '新增粉丝数',
            value: { unit: 'count', value: 84 },
          },
          {
            index_name: 'pay_ucnt',
            index_display: '成交人数',
            value: { unit: 'count', value: 12 },
          },
          {
            index_name: 'gpm',
            index_display: '千次观看成交金额',
            value: { unit: 'price', value: 42350 },
          },
          {
            index_name: 'live_online_ucnt',
            index_display: '实时在线人数',
            value: { unit: 'count', value: 46 },
          },
        ],
      },
    };

    const metrics = aggregator.parseCompassCoreData(rawCompassCore);
    expect(metrics.user_pay_amt).toBe(17719.01);
    expect(metrics.watch_pay_rate).toBe(0.68);
    expect(metrics.avg_watch_duration).toBe(139);
    expect(metrics.gmv).toBe(19801);
    expect(metrics.new_fans).toBe(84);
    expect(metrics.pay_users).toBe(12);
    expect(metrics.gpm).toBe(423.5);
    expect(metrics.online_users).toBe(46);

    // Non-zero st should be ignored gracefully
    expect(aggregator.parseCompassCoreData({ st: 11001, data: { pay_amt_all: 999900 } })).toEqual({});
  });

  it('parses Compass blend_trend_v3 and nested traffic channels', () => {
    const trendRaw = {
      st: 0,
      data: {
        intervals: [1735376400, 1735376460],
        trends: {
          online_user_cnt: [31, 45],
          new_pay_amt: [120000, 50500],
        },
      },
    };
    const points = aggregator.parseCompassTrendSeries(trendRaw);
    expect(points).toHaveLength(2);
    expect(points[0].onlineUsers).toBe(31);
    expect(points[0].newPayAmtYuan).toBe(1200);
    expect(points[1].onlineUsers).toBe(45);
    expect(points[1].newPayAmtYuan).toBe(505);
    expect(points[0].label).toMatch(/^\d{2}:\d{2}$/);

    const channelRaw = {
      st: 0,
      data: {
        channels: [
          {
            id: 'live_rec',
            name: '直播推荐',
            watch_cnt: 800,
            pay_amt: 1500000,
            children: [
              { id: 'feed', name: '推荐feed', watch_cnt: 600, pay_amt: 1200000 },
              { id: 'square', name: '直播广场', watch_cnt: 200, pay_amt: 300000 },
            ],
          },
          { id: 'search', name: '搜索', watch_cnt: 200, pay_amt: 500000 },
        ],
      },
    };
    const channels = aggregator.parseCompassTrafficChannels(channelRaw);
    expect(channels).toHaveLength(2);
    expect(channels[0].trafficRatioPct).toBe(80);
    expect(channels[0].gmvYuan).toBe(15000);
    expect(channels[0].gmvRatioPct).toBe(75);
    expect(channels[0].children).toHaveLength(2);
    expect(channels[0].children?.[0].name).toBe('推荐feed');
    expect(channels[0].children?.[0].trafficRatioPct).toBe(75);
    expect(channels[0].children?.[1].trafficRatioPct).toBe(25);
  });

  it('parses Qianchuan statQuery responses (commonMetricCard, sourceChannel, funnelModule)', () => {
    const metricCardRaw = {
      code: 0,
      data: {
        StatsData: {
          Totals: {
            stat_cost_for_overall_roi2: { Value: 2085.06 },
            live_watch_to_pay_rate_for_roi2: { Value: 0.65 },
            room_pack_online_user_count: { Value: 39 },
            total_cost_per_pay_order_realtime_for_roi2: { Value: 189.55 },
            total_live_pay_order_gpm_realtime_for_roi2: { Value: 512.4 },
            total_show_to_watch_rate_for_roi2: { Value: 8.42 },
            total_prepay_and_pay_order_roi2_1h: { Value: 6.32 },
            total_prepay_and_pay_order_gmv_1h: { Value: 13177.58 },
          },
        },
      },
    };

    const metricParsed = aggregator.parseQianchuanStatQuery('commonMetricCard', metricCardRaw);
    expect(metricParsed.metrics).toMatchObject({
      qc_cost: 2085.06,
      watch_pay_rate: 0.65,
      online_users: 39,
      qc_order_cost: 189.55,
      gpm: 512.4,
      exposure_watch_rate: 8.42,
      qc_roi_1h: 6.32,
      qc_pay_amt_1h: 13177.58,
    });

    const sourceChannelRaw = {
      code: 0,
      data: {
        StatsData: {
          Rows: [
            {
              Dimensions: {
                combined_first_compass_entrance_code: { Value: '1', ValueStr: '直播推荐' },
              },
              Metrics: {
                total_live_watch_cnt_for_roi2: { Value: 700 },
                total_live_pay_amt_for_roi2: { Value: 12000 },
              },
            },
            {
              Dimensions: {
                combined_first_compass_entrance_code: { Value: '2', ValueStr: '关注tab' },
              },
              Metrics: {
                total_live_watch_cnt_for_roi2: { Value: 200 },
                total_live_pay_amt_for_roi2: { Value: 5000 },
              },
            },
            {
              Dimensions: {
                combined_first_compass_entrance_code: { Value: '3', ValueStr: '搜索' },
              },
              Metrics: {
                total_live_watch_cnt_for_roi2: { Value: 100 },
                total_live_pay_amt_for_roi2: { Value: 3000 },
              },
            },
          ],
        },
      },
    };

    const sourceParsed = aggregator.parseQianchuanStatQuery('sourceChannel', sourceChannelRaw);
    expect(sourceParsed.channels).toHaveLength(3);
    const trafficSum = sourceParsed.channels!.reduce((s, c) => s + c.trafficRatioPct, 0);
    const gmvSum = sourceParsed.channels!.reduce((s, c) => s + c.gmvRatioPct, 0);
    expect(Number(trafficSum.toFixed(2))).toBe(100);
    expect(Number(gmvSum.toFixed(2))).toBe(100);
    expect(sourceParsed.channels![0]).toMatchObject({
      name: '直播推荐',
      trafficCount: 700,
      trafficRatioPct: 70,
      gmvYuan: 12000,
      gmvRatioPct: 60,
    });

    const funnelRaw = {
      code: 0,
      data: {
        StatsData: {
          Totals: {
            total_show_cnt_for_roi2: { Value: 25000 },
            total_show_to_watch_rate_for_roi2: { Value: 8.4 },
            live_watch_cnt_for_roi2: { Value: 2100 },
            live_watch_to_product_click_rate_for_roi2: { Value: 16.5 },
            live_product_click_to_pay_rate_for_roi2: { Value: 3.17 },
            total_pay_order_count_realtime_for_roi2: { Value: 11 },
          },
        },
      },
    };

    const funnelParsed = aggregator.parseQianchuanStatQuery('funnelModule', funnelRaw);
    expect(funnelParsed.funnel).toEqual({
      exposureCount: 25000,
      exposureWatchRatePct: 8.4,
      watchCount: 2100,
      productClickRatePct: 16.5,
      clickPayRatePct: 3.17,
      payOrderCount: 11,
    });
  });

  it('merges tiers by priority and degrades channelSource gracefully', () => {
    const liveMetrics: LiveConsoleMetricsSnapshot = {
      timestamp: 1000,
      granularity: 'cumulative',
      liveStatus: '直播中',
      cumulativeGmvYuan: 18500,
      onlineUserCount: 35,
      watchPayRatePct: 0.52,
      uvValueYuan: 1.9,
      newFansCount: 60,
      avgWatchDurationSec: 120,
    };
    const products: LiveConsoleProductItem[] = [];

    // Tier 1 only
    let snap = aggregator.ingestLiveControl(ROOM_ID, liveMetrics, products);
    expect(snap.metrics.gmv).toBe(18500);
    expect(snap.channelSource).toBe('none');

    // Tier 2 Qianchuan adds qc_* + primary channels
    snap = aggregator.ingestQianchuanPayload(
      ROOM_ID,
      {
        reqFrom: 'commonMetricCard',
        aavid: AAVID,
        roomId: ROOM_ID,
        data: {
          code: 0,
          data: {
            StatsData: {
              Totals: {
                stat_cost_for_overall_roi2: { Value: 2085.06 },
                total_prepay_and_pay_order_roi2_1h: { Value: 6.32 },
              },
            },
          },
        },
      },
      12,
    );
    expect(snap.metrics.qc_cost).toBe(2085.06);
    expect(snap.metrics.qc_roi_1h).toBe(6.32);
    expect(snap.detectedQianchuanAavid).toBe(AAVID);
    expect(snap.detectedQianchuanRoomId).toBe(ROOM_ID);

    snap = aggregator.ingestQianchuanPayload(ROOM_ID, {
      reqFrom: 'sourceChannel',
      aavid: AAVID,
      roomId: ROOM_ID,
      data: {
        code: 0,
        data: {
          StatsData: {
            Rows: [
              {
                Dimensions: {
                  combined_first_compass_entrance_code: { Value: '1', ValueStr: '直播推荐' },
                },
                Metrics: {
                  total_live_watch_cnt_for_roi2: { Value: 500 },
                  total_live_pay_amt_for_roi2: { Value: 9000 },
                },
              },
            ],
          },
        },
      },
    });
    expect(snap.channelSource).toBe('qianchuan_primary');
    expect(snap.trafficChannels).toHaveLength(1);
    expect(snap.sources.compassTabOpen).toBe(false);

    // Tier 3 Compass core_data overrides gmv while preserving qc_cost/qc_roi_1h
    snap = aggregator.ingestCompassPayload(
      ROOM_ID,
      {
        kind: 'core_data',
        roomId: ROOM_ID,
        data: {
          st: 0,
          data: {
            pay_amt_all: 1980100,
            core_data: [
              {
                index_name: 'pay_amt',
                index_display: '用户支付金额',
                value: { unit: 'price', value: 1771901 },
              },
            ],
          },
        },
      },
      25,
    );
    expect(snap.metrics.gmv).toBe(19801);
    expect(snap.metrics.user_pay_amt).toBe(17719.01);
    expect(snap.metrics.qc_cost).toBe(2085.06);
    expect(snap.metrics.qc_roi_1h).toBe(6.32);
    expect(snap.sources.compassTabOpen).toBe(true);

    // Subsequent Tier 1 update must NOT clobber Compass gmv
    snap = aggregator.ingestLiveControl(ROOM_ID, { ...liveMetrics, cumulativeGmvYuan: 18600 }, []);
    expect(snap.metrics.gmv).toBe(19801);

    // Compass two-level channels upgrade channelSource to compass_full
    snap = aggregator.ingestCompassPayload(
      ROOM_ID,
      {
        kind: 'traffic_channels',
        roomId: ROOM_ID,
        data: {
          st: 0,
          data: {
            channels: [
              {
                id: 'live_rec',
                name: '直播推荐',
                watch_cnt: 800,
                pay_amt: 1500000,
                children: [{ id: 'feed', name: '推荐feed', watch_cnt: 800, pay_amt: 1500000 }],
              },
            ],
          },
        },
      },
      25,
    );
    expect(snap.channelSource).toBe('compass_full');
    expect(snap.trafficChannels[0].children).toHaveLength(1);
  });

  it('refreshDirectTier2 swallows non-200 and 10001010A without erasing good metrics', async () => {
    aggregator.ingestQianchuanPayload(ROOM_ID, {
      reqFrom: 'commonMetricCard',
      aavid: AAVID,
      roomId: ROOM_ID,
      requestBody: {
        DataSetKey: 'board_roi2_overview_conf_next',
        Filters: {
          Conditions: [
            { Field: 'live_room_id', Operator: 7, Values: [ROOM_ID] },
            { Field: 'aavid', Operator: 7, Values: [AAVID] },
          ],
        },
      },
      data: {
        code: 0,
        data: {
          StatsData: {
            Totals: {
              stat_cost_for_overall_roi2: { Value: 2085.06 },
              total_prepay_and_pay_order_roi2_1h: { Value: 6.32 },
            },
          },
        },
      },
    });

    const failingFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('live_base_info')) {
        return new Response(JSON.stringify({ st: 0, msg: 'ok', data: { live_status: 2 } }), {
          status: 200,
        });
      }
      if (url.includes('blend_trend_v3')) {
        return new Response('Service Unavailable', { status: 503 });
      }
      return new Response(
        JSON.stringify({ code: '10001010A', message: '当前环境存在风险' }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const result = await aggregator.refreshDirectTier2(ROOM_ID, AAVID, failingFetch);
    expect(result).not.toBeNull();
    expect(result?.metrics.qc_cost).toBe(2085.06);
    expect(result?.metrics.qc_roi_1h).toBe(6.32);
    expect(result?.liveStatus).toBe('直播中');
    expect(result?.lastError).toMatch(/10001010A|503/);
  });

  it('preserveLocalAutomationOnCloudConfig keeps running/tab/bags while clearing stale comment override', () => {
    const runtimeMap: Record<string, LiveAutomationLocalRuntime> = {
      store_a: {
        defaultConsoleTab: 'data',
        running: {
          autoComment: true,
          explainCarousel: false,
          autoLuckyBag: true,
        },
        lastRoomId: ROOM_ID,
        localCommentGroupsOverride: {
          baseCloudVersion: 3,
          groups: [{ id: 'g_local', name: '本地临时组', items: ['临时话术'], updatedAt: 100 }],
        },
        sessionOverrides: {
          selectedLuckyBagTemplateKeys: ['福袋A|666|5|10|1'],
          commentCursor: 2,
          carouselCursor: 1,
        },
        luckyBagCopyLogs: [],
      },
    };

    const { nextRuntimeMap, clearedStoreIds } = preserveLocalAutomationOnCloudConfig(
      runtimeMap,
      5,
      'overwrite',
      true,
    );

    expect(clearedStoreIds).toEqual(['store_a']);
    expect(nextRuntimeMap.store_a.defaultConsoleTab).toBe('data');
    expect(nextRuntimeMap.store_a.running).toEqual({
      autoComment: true,
      explainCarousel: false,
      autoLuckyBag: true,
    });
    expect(nextRuntimeMap.store_a.sessionOverrides.selectedLuckyBagTemplateKeys).toEqual([
      '福袋A|666|5|10|1',
    ]);
    expect(nextRuntimeMap.store_a.localCommentGroupsOverride).toBeUndefined();
  });

  it('builds Spec 3.2 screen URLs and uses non-colliding DNR rule IDs 2001/2002', () => {
    expect(LIVE_DATA_DNR_RULE_COMPASS_ID).toBe(2001);
    expect(LIVE_DATA_DNR_RULE_QIANCHUAN_ID).toBe(2002);
    expect(buildLiveDataScreenUrl('compass', ROOM_ID)).toBe(
      `https://compass.jinritemai.com/screen/live/shop?live_room_id=${ROOM_ID}&source=dd#data`,
    );
    expect(buildLiveDataScreenUrl('qianchuan', ROOM_ID, AAVID)).toBe(
      `https://qianchuan.jinritemai.com/board-next?live_room_id=${ROOM_ID}&aavid=${AAVID}&ad_origin=1&fromScene=luopan`,
    );
  });

  it('scopes DNR rules 2001/2002 strictly to background extension fetches', async () => {
    const updateSessionRules = vi.fn(async () => undefined);
    const prevChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      tabs: { TAB_ID_NONE: -1 },
      declarativeNetRequest: {
        RuleActionType: { MODIFY_HEADERS: 'modifyHeaders' },
        HeaderOperation: { SET: 'set', REMOVE: 'remove' },
        ResourceType: { XMLHTTPREQUEST: 'xmlhttprequest', OTHER: 'other' },
        updateSessionRules,
      },
    };

    try {
      await aggregator.syncLiveDataDnrRules();
      expect(updateSessionRules).toHaveBeenCalledTimes(1);
      const callArg = (updateSessionRules.mock.calls[0] as unknown[])[0] as {
        removeRuleIds: number[];
        addRules: Array<{
          id: number;
          condition: { tabIds?: number[]; excludedInitiatorDomains?: string[] };
        }>;
      };
      expect(callArg.removeRuleIds).toEqual([2001, 2002]);
      expect(callArg.addRules).toHaveLength(2);
      for (const rule of callArg.addRules) {
        expect(rule.condition.tabIds).toEqual([-1]);
        expect(rule.condition.excludedInitiatorDomains).toEqual([
          'compass.jinritemai.com',
          'qianchuan.jinritemai.com',
        ]);
      }
    } finally {
      (globalThis as { chrome?: unknown }).chrome = prevChrome;
    }
  });

  it('matches Compass URLs on pathname only and rejects unrelated/query-string endpoints', () => {
    expect(
      classifyCompassUrl(
        `https://compass.jinritemai.com/compass_api/shop/live/live_screen/other_panel?room_id=${ROOM_ID}&source=dd`,
      ),
    ).toBeNull();
    expect(
      classifyCompassUrl(
        `https://compass.jinritemai.com/compass_api/shop/live/live_screen/flow_video?room_id=${ROOM_ID}`,
      ),
    ).toBeNull();
    expect(
      classifyCompassUrl(
        `https://compass.jinritemai.com/compass_api/shop/live/live_screen/flow_factors_detail?room_id=${ROOM_ID}`,
      ),
    ).toBeNull();
    expect(
      classifyCompassUrl(
        `https://compass.jinritemai.com/compass_api/shop/live/live_screen/flow_diagnosis_v2?room_id=${ROOM_ID}`,
      ),
    ).toBeNull();
    expect(
      classifyCompassUrl(
        `https://compass.jinritemai.com/compass_api/shop/live/live_screen/core_data?room_id=${ROOM_ID}&source=dd`,
      ),
    ).toBe('core_data');
    expect(
      classifyCompassUrl(
        `https://compass.jinritemai.com/compass_api/shop/live/live_screen/traffic_structure?room_id=${ROOM_ID}`,
      ),
    ).toBe('traffic_channels');

    // Generic `list`/`items` or rows lacking real channel metric fields must not parse
    expect(
      aggregator.parseCompassTrafficChannels({
        st: 0,
        data: { list: [{ name: '商品A', value: 999 }] },
      }),
    ).toEqual([]);
    expect(
      aggregator.parseCompassTrafficChannels({
        st: 0,
        data: { channels: [{ name: '无关节点', id: 'x' }] },
      }),
    ).toEqual([]);
  });

  it('prevents background tabs from hijacking activeRoomId or detectedQianchuanRoomId', () => {
    const activeRoom = '7724153917747055387';
    const bgRoom = '9999999999999999999';

    aggregator.ingestLiveControl(
      activeRoom,
      {
        timestamp: 1000,
        granularity: 'cumulative',
        cumulativeGmvYuan: 5000,
        onlineUserCount: 20,
        watchPayRatePct: 0.5,
        uvValueYuan: 1.2,
        newFansCount: 10,
        avgWatchDurationSec: 60,
      },
      [],
    );
    expect(aggregator.getActiveRoomId()).toBe(activeRoom);

    aggregator.ingestCompassPayload(
      bgRoom,
      {
        kind: 'core_data',
        roomId: bgRoom,
        data: { st: 0, data: { pay_amt_all: 999900 } },
      },
      88,
    );
    expect(aggregator.getActiveRoomId()).toBe(activeRoom);
    expect(aggregator.getSnapshot()?.roomId).toBe(activeRoom);
    expect(aggregator.getSnapshot()?.metrics.gmv).toBe(5000);

    // Fallback/non-tab Qianchuan ingest must not overwrite detectedQianchuanRoomId
    aggregator.ingestQianchuanPayload(bgRoom, {
      reqFrom: 'commonMetricCard',
      aavid: AAVID,
      data: { code: 0, data: { StatsData: { Totals: { stat_cost_for_overall_roi2: { Value: 100 } } } } },
    });
    expect(aggregator.getActiveRoomId()).toBe(activeRoom);
    expect(aggregator.getDetectedQianchuanInfo().roomId).toBeUndefined();

    // Actual Qianchuan tab with explicit payload.roomId DOES update detectedQianchuanRoomId
    aggregator.ingestQianchuanPayload(
      activeRoom,
      {
        reqFrom: 'meta',
        aavid: AAVID,
        roomId: activeRoom,
        data: null,
      },
      99,
    );
    expect(aggregator.getDetectedQianchuanInfo()).toEqual({ aavid: AAVID, roomId: activeRoom });
  });

  it('hydrates and preserves existing Qianchuan templates on cold start and rejects empty/error templates', async () => {
    const store = new Map<string, unknown>([
      [
        QC_STAT_TEMPLATES_STORAGE_KEY,
        {
          funnelModule: {
            body: { DataSetKey: 'board_roi2_funnel_core' },
            capturedRoomId: ROOM_ID,
            capturedAavid: AAVID,
            capturedAt: 1000,
          },
        },
      ],
    ]);
    const prevChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: {
          get: vi.fn(async (key: string) => ({ [key]: store.get(key) })),
          set: vi.fn(async (obj: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(obj)) store.set(k, v);
          }),
        },
      },
    };

    try {
      const fresh = new LiveDataAggregator();
      // Cold-start ingest arrives before explicit hydrateTemplates() finishes
      fresh.ingestQianchuanPayload(
        ROOM_ID,
        {
          reqFrom: 'commonMetricCard',
          aavid: AAVID,
          roomId: ROOM_ID,
          requestBody: { DataSetKey: 'board_roi2_overview_conf_next' },
          data: {
            code: 0,
            data: { StatsData: { Totals: { stat_cost_for_overall_roi2: { Value: 500 } } } },
          },
        },
        12,
      );
      // Empty body & API error response must NOT be saved or overwrite good templates
      fresh.ingestQianchuanPayload(
        ROOM_ID,
        {
          reqFrom: 'commonMetricCard',
          aavid: AAVID,
          roomId: ROOM_ID,
          requestBody: {},
          data: { code: 0, data: {} },
        },
        12,
      );
      fresh.ingestQianchuanPayload(
        ROOM_ID,
        {
          reqFrom: 'commonMetricCard',
          aavid: AAVID,
          roomId: ROOM_ID,
          requestBody: { DataSetKey: 'bad_template' },
          data: { code: '10001010A', message: '风险' },
        },
        12,
      );

      await new Promise((resolve) => setTimeout(resolve, 20));
      const saved = store.get(QC_STAT_TEMPLATES_STORAGE_KEY) as Record<
        string,
        { body: Record<string, unknown> }
      >;
      expect(saved.funnelModule?.body.DataSetKey).toBe('board_roi2_funnel_core');
      expect(saved.commonMetricCard?.body.DataSetKey).toBe('board_roi2_overview_conf_next');
    } finally {
      (globalThis as { chrome?: unknown }).chrome = prevChrome;
    }
  });

  it('deduplicates overlapping refreshDirectTier2 calls with an in-flight guard and passes AbortSignal', async () => {
    let seenSignal: AbortSignal | undefined;
    let resolveFetch!: () => void;
    const gate = new Promise<void>((resolve) => {
      resolveFetch = resolve;
    });
    const slowFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      seenSignal = init?.signal ?? undefined;
      await gate;
      return new Response(JSON.stringify({ st: 0, data: { live_status: 2 } }), { status: 200 });
    }) as unknown as typeof fetch;

    const p1 = aggregator.refreshDirectTier2(ROOM_ID, undefined, slowFetch, 5000);
    const p2 = aggregator.refreshDirectTier2(ROOM_ID, undefined, slowFetch, 5000);
    expect(p1).toBe(p2);

    resolveFetch();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1?.liveStatus).toBe('直播中');
    expect(r2?.liveStatus).toBe('直播中');
    expect(seenSignal).toBeInstanceOf(AbortSignal);
    // Only 1 batch of 5 requests (live_base_info + blend_trend_v3 + flow_distribution + basic_live_screen/base_info + account/user-list auto-discovery) was issued
    expect(slowFetch).toHaveBeenCalledTimes(5);
  });

  it('keeps richer Qianchuan primary channels instead of letting flat DOM-scraped Compass channels claim compass_full', () => {
    aggregator.ingestQianchuanPayload(ROOM_ID, {
      reqFrom: 'sourceChannel',
      aavid: AAVID,
      roomId: ROOM_ID,
      data: {
        code: 0,
        data: {
          StatsData: {
            Rows: [
              {
                Dimensions: {
                  combined_first_compass_entrance_code: { Value: '1', ValueStr: '直播推荐' },
                },
                Metrics: {
                  total_live_watch_cnt_for_roi2: { Value: 700 },
                  total_live_pay_amt_for_roi2: { Value: 12000 },
                },
              },
              {
                Dimensions: {
                  combined_first_compass_entrance_code: { Value: '3', ValueStr: '搜索' },
                },
                Metrics: {
                  total_live_watch_cnt_for_roi2: { Value: 300 },
                  total_live_pay_amt_for_roi2: { Value: 8000 },
                },
              },
            ],
          },
        },
      },
    });

    const afterDom = aggregator.ingestCompassPayload(
      ROOM_ID,
      {
        kind: 'traffic_channels',
        source: 'dom',
        roomId: ROOM_ID,
        data: {
          channels: [
            { id: '直播推荐', name: '直播推荐', trafficRatioPct: 75, gmvRatioPct: 0, trafficCount: 0, gmvYuan: 0 },
            { id: '搜索', name: '搜索', trafficRatioPct: 25, gmvRatioPct: 0, trafficCount: 0, gmvYuan: 0 },
          ],
        },
      },
      25,
    );

    expect(afterDom.channelSource).toBe('qianchuan_primary');
    expect(afterDom.trafficChannels[0].gmvYuan).toBe(12000);
    expect(aggregator.hasApiCompassChannels(ROOM_ID)).toBe(false);

    // Real API 2-level Compass channels DO upgrade to compass_full and reject subsequent DOM overwrite
    const afterApi = aggregator.ingestCompassPayload(
      ROOM_ID,
      {
        kind: 'traffic_channels',
        source: 'api',
        roomId: ROOM_ID,
        data: {
          st: 0,
          data: {
            channels: [
              {
                id: 'live_rec',
                name: '直播推荐',
                watch_cnt: 800,
                pay_amt: 1500000,
                children: [{ id: 'feed', name: '推荐feed', watch_cnt: 800, pay_amt: 1500000 }],
              },
            ],
          },
        },
      },
      25,
    );
    expect(afterApi.channelSource).toBe('compass_full');
    expect(aggregator.hasApiCompassChannels(ROOM_ID)).toBe(true);

    const afterLateDom = aggregator.ingestCompassPayload(
      ROOM_ID,
      {
        kind: 'traffic_channels',
        source: 'dom',
        roomId: ROOM_ID,
        data: {
          channels: [{ id: 'x', name: '旧DOM', trafficRatioPct: 100, gmvRatioPct: 0, trafficCount: 0, gmvYuan: 0 }],
        },
      },
      25,
    );
    expect(afterLateDom.channelSource).toBe('compass_full');
    expect(afterLateDom.trafficChannels[0].name).toBe('直播推荐');
  });

  it('scopes preserveLocalAutomationOnCloudConfig to targetStoreIds so sibling stores keep localCommentGroupsOverride', () => {
    const runtimeMap: Record<string, LiveAutomationLocalRuntime> = {
      'store-a': {
        defaultConsoleTab: 'automation',
        running: { autoComment: true, explainCarousel: false, autoLuckyBag: false },
        lastRoomId: ROOM_ID,
        localCommentGroupsOverride: {
          baseCloudVersion: 2,
          groups: [{ id: 'g_a', name: '店铺A本地组', items: ['A话术'], updatedAt: 100 }],
        },
        sessionOverrides: {
          selectedLuckyBagTemplateKeys: [],
          commentCursor: 0,
          carouselCursor: 0,
        },
        luckyBagCopyLogs: [],
      },
      'store-b': {
        defaultConsoleTab: 'data',
        running: { autoComment: false, explainCarousel: true, autoLuckyBag: false },
        lastRoomId: ROOM_ID,
        localCommentGroupsOverride: {
          baseCloudVersion: 2,
          groups: [{ id: 'g_b', name: '店铺B本地组', items: ['B话术'], updatedAt: 200 }],
        },
        sessionOverrides: {
          selectedLuckyBagTemplateKeys: [],
          commentCursor: 1,
          carouselCursor: 2,
        },
        luckyBagCopyLogs: [],
      },
    };

    const { nextRuntimeMap, clearedStoreIds } = preserveLocalAutomationOnCloudConfig(
      runtimeMap,
      5,
      'overwrite',
      true,
      new Set(['store-a']),
    );

    expect(clearedStoreIds).toEqual(['store-a']);
    expect(nextRuntimeMap['store-a'].localCommentGroupsOverride).toBeUndefined();
    expect(nextRuntimeMap['store-b'].localCommentGroupsOverride).toEqual({
      baseCloudVersion: 2,
      groups: [{ id: 'g_b', name: '店铺B本地组', items: ['B话术'], updatedAt: 200 }],
    });

    const mkStore = (id: string, name: string, withAuto: boolean): StoreProfile =>
      ({
        id,
        name,
        ...(withAuto ? { liveAutomationConfig: createDefaultLiveAutomationConfig() } : {}),
      }) as StoreProfile;

    const prevState = {
      activeStoreId: 'store-b',
      stores: [mkStore('store-a', '店铺A', true), mkStore('store-b', '店铺B', true)],
    };

    // Single-store 'liveAutomation' overwrite targets only store-a
    const singleBundle: ConfigBundlePackage = {
      bundleFormat: 'jjzl-douyin-assistant-bundle',
      bundleVersion: 1,
      appVersion: '1.0.0',
      exportedAt: 1000,
      sourceStoreName: '店铺A',
      includeApiKeys: false,
      sections: ['liveAutomation'],
      data: {
        activeStoreId: 'store-a',
        liveAutomationConfig: createDefaultLiveAutomationConfig(),
      },
    };
    const singleScope = resolveCloudLiveAutomationTargetStoreIds({
      prevState,
      nextState: prevState,
      bundle: singleBundle,
      appliedSections: ['liveAutomation'],
    });
    expect(singleScope.includesLiveAutomation).toBe(true);
    expect([...singleScope.targetStoreIds]).toEqual(['store-a']);

    // Multi-store 'stores' overwrite detects stores carrying liveAutomationConfig
    const storesBundle: ConfigBundlePackage = {
      bundleFormat: 'jjzl-douyin-assistant-bundle',
      bundleVersion: 1,
      appVersion: '1.0.0',
      exportedAt: 1000,
      includeApiKeys: false,
      sections: ['stores'],
      data: {
        stores: [mkStore('store-a', '店铺A', true), mkStore('store-b', '店铺B', false)],
      },
    };
    const storesScope = resolveCloudLiveAutomationTargetStoreIds({
      prevState,
      nextState: prevState,
      bundle: storesBundle,
      appliedSections: ['stores'],
    });
    expect(storesScope.includesLiveAutomation).toBe(true);
    expect([...storesScope.targetStoreIds]).toEqual(['store-a']);

    // Partial 'stores' + 'faqs' overwrite leaves liveAutomationConfig untouched
    const partialNoAutoScope = resolveCloudLiveAutomationTargetStoreIds({
      prevState,
      nextState: prevState,
      bundle: { ...storesBundle, sections: ['stores', 'faqs'] },
      appliedSections: ['stores', 'faqs'],
    });
    expect(partialNoAutoScope.includesLiveAutomation).toBe(false);
    expect(partialNoAutoScope.targetStoreIds.size).toBe(0);
  });

  it('merges changed/new cloud comment groups per targetStoreId in merge mode without clobbering unchanged groups or sibling stores', () => {
    const runtimeMap: Record<string, LiveAutomationLocalRuntime> = {
      'store-a': {
        defaultConsoleTab: 'automation',
        running: { autoComment: true, explainCarousel: false, autoLuckyBag: false },
        lastRoomId: ROOM_ID,
        localCommentGroupsOverride: {
          baseCloudVersion: 2,
          groups: [
            { id: 'cg_same', name: '保留暖场组', items: ['店铺A本机微调'], updatedAt: 100 },
            { id: 'cg_upd', name: '促销组', items: ['旧本地促销'], updatedAt: 100 },
            { id: 'cg_local', name: '本机临时组', items: ['仅本机'], updatedAt: 100 },
          ],
        },
        sessionOverrides: {
          selectedLuckyBagTemplateKeys: [],
          commentCursor: 0,
          carouselCursor: 0,
        },
        luckyBagCopyLogs: [],
      },
      'store-b': {
        defaultConsoleTab: 'data',
        running: { autoComment: false, explainCarousel: true, autoLuckyBag: false },
        lastRoomId: ROOM_ID,
        localCommentGroupsOverride: {
          baseCloudVersion: 2,
          groups: [{ id: 'g_b', name: '店铺B本地组', items: ['B话术'], updatedAt: 200 }],
        },
        sessionOverrides: {
          selectedLuckyBagTemplateKeys: [],
          commentCursor: 1,
          carouselCursor: 2,
        },
        luckyBagCopyLogs: [],
      },
    };

    const prevCloudGroupsByStoreId = new Map([
      [
        'store-a',
        [
          { id: 'cg_same', name: '保留暖场组', items: ['云端旧暖场'], updatedAt: 50 },
          { id: 'cg_upd', name: '促销组', items: ['云端旧促销'], updatedAt: 50 },
        ],
      ],
      [
        'store-b',
        [{ id: 'g_b', name: '店铺B本地组', items: ['B旧云端'], updatedAt: 50 }],
      ],
    ]);

    const nextCloudGroupsByStoreId = new Map([
      [
        'store-a',
        [
          { id: 'cg_same', name: '保留暖场组', items: ['云端旧暖场'], updatedAt: 50 },
          { id: 'cg_upd', name: '促销组', items: ['云端新版促销'], updatedAt: 500 },
          { id: 'cg_new', name: '云端新增组', items: ['云端新增话术'], updatedAt: 500 },
        ],
      ],
      [
        'store-b',
        [{ id: 'g_b_new', name: '店铺B云端新组', items: ['不应影响B'], updatedAt: 500 }],
      ],
    ]);

    const result = preserveLocalAutomationOnCloudConfig(
      runtimeMap,
      5,
      'merge',
      true,
      new Set(['store-a']),
      nextCloudGroupsByStoreId,
      prevCloudGroupsByStoreId,
    );

    expect(result.clearedStoreIds).toEqual([]);
    expect(result.mergedStoreIds).toEqual(['store-a']);
    expect(result.nextRuntimeMap['store-a'].localCommentGroupsOverride).toEqual({
      baseCloudVersion: 5,
      groups: [
        { id: 'cg_same', name: '保留暖场组', items: ['店铺A本机微调'], updatedAt: 100 },
        { id: 'cg_upd', name: '促销组', items: ['云端新版促销'], updatedAt: 500 },
        { id: 'cg_local', name: '本机临时组', items: ['仅本机'], updatedAt: 100 },
        { id: 'cg_new', name: '云端新增组', items: ['云端新增话术'], updatedAt: 500 },
      ],
    });
    expect(result.nextRuntimeMap['store-b'].localCommentGroupsOverride).toEqual({
      baseCloudVersion: 2,
      groups: [{ id: 'g_b', name: '店铺B本地组', items: ['B话术'], updatedAt: 200 }],
    });
  });

  it('handleTabClosed on an inactive room tab clears old tab state without returning an inactive snapshot over the active room', () => {
    const oldRoom = '7724153917747055387';
    const activeRoom = '8824153917747055999';

    aggregator.ingestLiveControl(
      oldRoom,
      {
        timestamp: 1000,
        granularity: 'cumulative',
        cumulativeGmvYuan: 5000,
        onlineUserCount: 18,
        watchPayRatePct: 0.4,
        uvValueYuan: 1.1,
        newFansCount: 5,
        avgWatchDurationSec: 60,
      },
      [],
    );
    aggregator.ingestCompassPayload(
      oldRoom,
      {
        kind: 'core_data',
        roomId: oldRoom,
        data: { st: 0, data: { pay_amt_all: 600000 } },
      },
      101,
    );
    expect(aggregator.getSnapshot(oldRoom)?.sources.compassTabOpen).toBe(true);

    // Switch active room to activeRoom and open its own compass tab
    aggregator.ingestLiveControl(
      activeRoom,
      {
        timestamp: 2000,
        granularity: 'cumulative',
        cumulativeGmvYuan: 9800,
        onlineUserCount: 42,
        watchPayRatePct: 0.7,
        uvValueYuan: 2.3,
        newFansCount: 19,
        avgWatchDurationSec: 95,
      },
      [],
    );
    aggregator.ingestCompassPayload(
      activeRoom,
      {
        kind: 'core_data',
        roomId: activeRoom,
        data: { st: 0, data: { pay_amt_all: 1200000 } },
      },
      202,
    );
    expect(aggregator.getActiveRoomId()).toBe(activeRoom);

    // Closing the old room's tab must clear oldRoom's connection state but NOT return oldRoom over activeRoom
    const closedOldResult = aggregator.handleTabClosed(101);
    expect(closedOldResult).toBeNull();
    expect(aggregator.getSnapshot(oldRoom)?.sources.compassTabOpen).toBe(false);
    expect(aggregator.getSnapshot()?.roomId).toBe(activeRoom);
    expect(aggregator.getSnapshot()?.sources.compassTabOpen).toBe(true);

    // Closing the active room's tab returns the active room's updated snapshot
    const closedActiveResult = aggregator.handleTabClosed(202);
    expect(closedActiveResult).not.toBeNull();
    expect(closedActiveResult?.roomId).toBe(activeRoom);
    expect(closedActiveResult?.sources.compassTabOpen).toBe(false);
  });

  it('parses real Compass blend_trend_v3 long-format { date_time, point_name, vertical, horizontal } rows', () => {
    const longFormatTrendRaw = {
      st: 0,
      msg: '',
      data: {
        trends: [
          {
            date_time: 1798430220,
            display_name: '成交金额',
            horizontal: '2026/12/28 11:57',
            point_name: 'new_pay_amt',
            vertical: 1680.5,
          },
          {
            date_time: 1798430160,
            display_name: '在线人数',
            horizontal: '2026/12/28 11:56',
            point_name: 'online_user_cnt',
            vertical: 36,
          },
          {
            date_time: 1798430160,
            display_name: '成交金额',
            horizontal: '2026/12/28 11:56',
            point_name: 'new_pay_amt',
            vertical: 0,
          },
          {
            date_time: 1798430220,
            display_name: '在线人数',
            horizontal: '2026/12/28 11:57',
            point_name: 'online_user_cnt',
            vertical: 52.4,
          },
        ],
      },
    };

    const points = aggregator.parseCompassTrendSeries(longFormatTrendRaw);
    expect(points).toEqual([
      {
        ts: 1798430160 * 1000,
        label: '11:56',
        onlineUsers: 36,
        newPayAmtYuan: 0,
      },
      {
        ts: 1798430220 * 1000,
        label: '11:57',
        onlineUsers: 52,
        newPayAmtYuan: 1680.5,
      },
    ]);
  });

  it('parses real Compass core_data index_names including current_cnt, follow_anchor_ucnt, watch_cnt_show_ratio, product_click_pay_ucnt_ratio, and stat_cost', () => {
    const realCompassCore = {
      st: 0,
      data: {
        pay_amt_all: 2560000,
        core_data: [
          { index_name: 'current_cnt', value: { unit: 'count', value: 64 } },
          { index_name: 'follow_anchor_ucnt', value: { unit: 'count', value: 128 } },
          { index_name: 'watch_cnt_show_ratio', value: { unit: 'ratio', value: 0.0875 } },
          { index_name: 'product_click_pay_ucnt_ratio', value: { unit: 'ratio', value: 0.0317 } },
          { index_name: 'stat_cost', value: { unit: 'price', value: 325480 } },
          { index_name: 'pay_amt', value: { unit: 'price', value: 2180500 } },
        ],
      },
    };

    const parsed = aggregator.parseCompassCoreData(realCompassCore);
    expect(parsed).toMatchObject({
      gmv: 25600,
      user_pay_amt: 21805,
      online_users: 64,
      new_fans: 128,
      exposure_watch_rate: 8.75,
      click_pay_rate: 3.17,
      qc_cost: 3254.8,
    });

    // Unit-less stat_cost should also fall back to fen -> yuan
    const fallbackCost = aggregator.parseCompassCoreData({
      st: 0,
      data: {
        core_data: [{ index_name: 'stat_cost', value: 102500 }],
      },
    });
    expect(fallbackCost.qc_cost).toBe(1025);
  });

  it('parses real Qianchuan settle 1h ROI/pay keys and live_show_count/live_watch_count/total_watch_to_product_click_rate funnel keys', () => {
    const metricCardReal = {
      code: 0,
      data: {
        StatsData: {
          Totals: {
            stat_cost_for_overall_roi2: { Value: 4120.5 },
            total_prepay_and_pay_settle_realtime_overall_roi2_1h: { Value: 7.45 },
            total_order_settle_amount_realtime_for_overall_roi2_1h: { Value: 30697.72 },
            total_product_click_to_pay_rate_for_roi2: { Value: 4.18 },
          },
        },
      },
    };
    const metricParsed = aggregator.parseQianchuanStatQuery('commonMetricCard', metricCardReal);
    expect(metricParsed.metrics).toMatchObject({
      qc_cost: 4120.5,
      qc_roi_1h: 7.45,
      qc_pay_amt_1h: 30697.72,
      click_pay_rate: 4.18,
    });

    const funnelReal = {
      code: 0,
      data: {
        StatsData: {
          Totals: {
            live_show_count_for_roi2: { Value: 48200 },
            total_show_to_watch_rate_for_roi2: { Value: 9.15 },
            live_watch_count_for_roi2: { Value: 4410 },
            total_watch_to_product_click_rate_for_roi2: { Value: 18.2 },
            total_product_click_to_pay_rate_for_roi2: { Value: 3.85 },
            total_pay_order_count_realtime_for_roi2: { Value: 29 },
          },
        },
      },
    };
    const funnelParsed = aggregator.parseQianchuanStatQuery('funnelModule', funnelReal);
    expect(funnelParsed.funnel).toEqual({
      exposureCount: 48200,
      exposureWatchRatePct: 9.15,
      watchCount: 4410,
      productClickRatePct: 18.2,
      clickPayRatePct: 3.85,
      payOrderCount: 29,
    });
    expect(funnelParsed.metrics).toMatchObject({
      exposure_watch_rate: 9.15,
      click_pay_rate: 3.85,
    });
  });

  it('tracks connected Compass and Qianchuan tabs per room via isTabConnectedForRoom and getConnectedCompassTabId', () => {
    expect(aggregator.isTabConnectedForRoom('compass', ROOM_ID, 55)).toBe(false);
    expect(aggregator.isTabConnectedForRoom('qianchuan', ROOM_ID, 77)).toBe(false);
    expect(aggregator.getConnectedCompassTabId(ROOM_ID)).toBeUndefined();

    // Direct Tier 2 Qianchuan ingest without a tabId must NOT treat a pre-existing tab as connected
    aggregator.ingestQianchuanPayload(ROOM_ID, {
      reqFrom: 'commonMetricCard',
      aavid: AAVID,
      roomId: ROOM_ID,
      data: { code: 0, data: { StatsData: { Totals: { stat_cost_for_overall_roi2: { Value: 100 } } } } },
    });
    expect(aggregator.getSnapshot(ROOM_ID)?.sources.qianchuanConnected).toBe(true);
    expect(aggregator.isTabConnectedForRoom('qianchuan', ROOM_ID, 77)).toBe(false);

    // Compass tab bridge reports -> tracked for ROOM_ID + tab 55 only
    aggregator.ingestCompassPayload(
      ROOM_ID,
      {
        kind: 'core_data',
        roomId: ROOM_ID,
        data: { st: 0, data: { pay_amt_all: 100000 } },
      },
      55,
    );
    expect(aggregator.isTabConnectedForRoom('compass', ROOM_ID, 55)).toBe(true);
    expect(aggregator.isTabConnectedForRoom('compass', ROOM_ID, 56)).toBe(false);
    expect(aggregator.isTabConnectedForRoom('compass', 'other_room', 55)).toBe(false);
    expect(aggregator.isTabConnectedForRoom('qianchuan', ROOM_ID, 55)).toBe(false);
    expect(aggregator.getConnectedCompassTabId(ROOM_ID)).toBe(55);

    // Qianchuan tab bridge reports -> tracked for ROOM_ID + tab 77 only
    aggregator.ingestQianchuanPayload(
      ROOM_ID,
      {
        reqFrom: 'meta',
        aavid: AAVID,
        roomId: ROOM_ID,
        data: null,
      },
      77,
    );
    expect(aggregator.isTabConnectedForRoom('qianchuan', ROOM_ID, 77)).toBe(true);
    expect(aggregator.isTabConnectedForRoom('qianchuan', ROOM_ID, 78)).toBe(false);
    expect(aggregator.isTabConnectedForRoom('compass', ROOM_ID, 77)).toBe(false);

    // Closing tabs clears tracking cleanly
    aggregator.handleTabClosed(55);
    expect(aggregator.isTabConnectedForRoom('compass', ROOM_ID, 55)).toBe(false);
    expect(aggregator.getConnectedCompassTabId(ROOM_ID)).toBeUndefined();

    aggregator.handleTabClosed(77);
    expect(aggregator.isTabConnectedForRoom('qianchuan', ROOM_ID, 77)).toBe(false);
  });

  it('parses live-verified funnelModule keys (total_product_click_to_pay_rate_realtime_for_roi2 & total_pay_order_count_for_roi2) and init board_room_detail', () => {
    const funnelLive = {
      status_code: 0,
      data: {
        StatsData: {
          Totals: {
            live_show_count_for_roi2: { Value: 125000 },
            total_show_to_watch_rate_for_roi2: { Value: 7.25 },
            live_watch_count_for_roi2: { Value: 9062 },
            total_watch_to_product_click_rate_for_roi2: { Value: 14.8 },
            total_product_click_to_pay_rate_realtime_for_roi2: { Value: 5.42 },
            total_pay_order_count_for_roi2: { Value: 73 },
          },
        },
      },
    };
    const parsedFunnel = aggregator.parseQianchuanStatQuery('funnelModule', funnelLive);
    expect(parsedFunnel.funnel).toEqual({
      exposureCount: 125000,
      exposureWatchRatePct: 7.25,
      watchCount: 9062,
      productClickRatePct: 14.8,
      clickPayRatePct: 5.42,
      payOrderCount: 73,
    });
    expect(parsedFunnel.metrics).toMatchObject({
      exposure_watch_rate: 7.25,
      click_pay_rate: 5.42,
    });

    const initLive = {
      status_code: 0,
      data: {
        StatsData: {
          Rows: [
            {
              Dimensions: {
                room_status: { Value: '2', ValueStr: '直播中' },
                room_with_anchor_id: { Value: '2309439268861085', ValueStr: '2309439268861085' },
                room_with_anchor_name: { Value: '测试主播间', ValueStr: '测试主播间' },
              },
              Metrics: { stat_cost: { Value: 100 } },
            },
          ],
        },
      },
    };
    const parsedInit = aggregator.parseQianchuanStatQuery('init', initLive);
    expect(parsedInit.anchorId).toBe('2309439268861085');
    expect(parsedInit.liveStatus).toBe('直播中');
  });

  it('uses built-in Qianchuan templates without pre-captured qcTemplates, resolves anchor_id via init once, and gracefully handles init failure', async () => {
    const ANCHOR_ID = '2309439268861085';
    const seenPosts: Array<{ reqFrom: string; body: Record<string, unknown> }> = [];

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('live_base_info')) {
        return new Response(JSON.stringify({ st: 0, data: { live_status: 2 } }), { status: 200 });
      }
      if (url.includes('blend_trend_v3')) {
        return new Response(JSON.stringify({ st: 0, data: { trends: [] } }), { status: 200 });
      }
      if (url.includes('flow_distribution')) {
        return new Response(
          JSON.stringify({ st: 0, data: { natural_data: [], pay_data: [] } }),
          { status: 200 },
        );
      }
      if (url.includes('basic_live_screen/base_info')) {
        return new Response(JSON.stringify({ st: 0, data: {} }), { status: 200 });
      }
      const parsedUrl = new URL(url);
      const reqFrom = parsedUrl.searchParams.get('reqFrom') || '';
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      seenPosts.push({ reqFrom, body });

      if (reqFrom === 'init') {
        return new Response(
          JSON.stringify({
            status_code: 0,
            data: {
              StatsData: {
                Rows: [
                  {
                    Dimensions: {
                      room_status: { Value: '2', ValueStr: '直播中' },
                      room_with_anchor_id: { Value: ANCHOR_ID, ValueStr: ANCHOR_ID },
                    },
                    Metrics: { stat_cost: { Value: 0 } },
                  },
                ],
              },
            },
          }),
          { status: 200 },
        );
      }
      if (reqFrom === 'commonMetricCard') {
        return new Response(
          JSON.stringify({
            status_code: 0,
            data: {
              StatsData: {
                Totals: {
                  stat_cost_for_overall_roi2: { Value: 1520.4 },
                  total_prepay_and_pay_settle_realtime_overall_roi2_1h: { Value: 5.88 },
                  total_order_settle_amount_realtime_for_overall_roi2_1h: { Value: 8939.95 },
                  total_cost_per_pay_order_realtime_for_roi2: { Value: 126.7 },
                },
              },
            },
          }),
          { status: 200 },
        );
      }
      if (reqFrom === 'sourceChannel') {
        return new Response(
          JSON.stringify({
            status_code: 0,
            data: {
              StatsData: {
                Rows: [
                  {
                    Dimensions: {
                      combined_first_compass_entrance_code: { Value: '1', ValueStr: '直播推荐' },
                    },
                    Metrics: {
                      total_live_watch_cnt_for_roi2: { Value: 1000 },
                      total_live_pay_amt_for_roi2: { Value: 12000 },
                    },
                  },
                ],
              },
            },
          }),
          { status: 200 },
        );
      }
      if (reqFrom === 'funnelModule') {
        return new Response(
          JSON.stringify({
            status_code: 0,
            data: {
              StatsData: {
                Totals: {
                  live_show_count_for_roi2: { Value: 50000 },
                  total_show_to_watch_rate_for_roi2: { Value: 8.5 },
                  live_watch_count_for_roi2: { Value: 4250 },
                  total_watch_to_product_click_rate_for_roi2: { Value: 16.0 },
                  total_product_click_to_pay_rate_realtime_for_roi2: { Value: 4.5 },
                  total_pay_order_count_for_roi2: { Value: 31 },
                },
              },
            },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ status_code: 0, data: {} }), { status: 200 });
    }) as unknown as typeof fetch;

    const first = await aggregator.refreshDirectTier2(ROOM_ID, AAVID, mockFetch);
    expect(first).not.toBeNull();
    expect(first?.lastError).toBeUndefined();
    expect(first?.metrics.qc_cost).toBe(1520.4);
    expect(first?.metrics.qc_roi_1h).toBe(5.88);
    expect(first?.metrics.qc_pay_amt_1h).toBe(8939.95);
    expect(first?.channelSource).toBe('qianchuan_primary');
    expect(first?.trafficChannels).toHaveLength(1);
    expect(first?.qianchuanFunnel).toMatchObject({
      exposureCount: 50000,
      watchCount: 4250,
      clickPayRatePct: 4.5,
      payOrderCount: 31,
      costYuan: 1520.4,
      roi1h: 5.88,
    });

    // Verify init ran first and downstream built-in templates received anchor_id + exact funnel keys
    expect(seenPosts[0].reqFrom).toBe('init');
    expect(seenPosts[0].body.DataSetKey).toBe('board_room_detail');
    const funnelPost = seenPosts.find((p) => p.reqFrom === 'funnelModule');
    expect(funnelPost?.body.DataSetKey).toBe('board_roi2_funnel_core');
    expect(funnelPost?.body.Metrics).toContain('total_product_click_to_pay_rate_realtime_for_roi2');
    expect(funnelPost?.body.Metrics).toContain('total_pay_order_count_for_roi2');
    const funnelConds = (funnelPost?.body.Filters as { Conditions: Array<{ Field: string; Values: string[] }> }).Conditions;
    expect(funnelConds).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ Field: 'advertiser_id', Values: [AAVID] }),
        expect.objectContaining({ Field: 'room_id', Values: [ROOM_ID] }),
        expect.objectContaining({ Field: 'anchor_id', Values: [ANCHOR_ID] }),
      ]),
    );

    // Second call must reuse cached anchor_id and NOT call init again
    seenPosts.length = 0;
    await aggregator.refreshDirectTier2(ROOM_ID, AAVID, mockFetch);
    expect(seenPosts.map((p) => p.reqFrom)).not.toContain('init');
    expect(seenPosts.map((p) => p.reqFrom).sort()).toEqual([
      'commonMetricCard',
      'funnelModule',
      'sourceChannel',
      'totalTrend',
    ]);

    // If init fails on a brand-new room, downstream built-in queries still run gracefully
    const freshAgg = new LiveDataAggregator();
    const initFailsFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('reqFrom=init')) {
        return new Response('Internal Server Error', { status: 500 });
      }
      return mockFetch(input, init);
    }) as unknown as typeof fetch;

    const degraded = await freshAgg.refreshDirectTier2('8888888888888888888', AAVID, initFailsFetch);
    expect(degraded?.metrics.qc_cost).toBe(1520.4);
    expect(degraded?.qianchuanFunnel?.payOrderCount).toBe(31);
  });

  it('persists and reuses setDetectedQianchuanAavid and anchorIdByRoom across aggregator instances, and substitutes anchor_id for cross-room templates', async () => {
    const ANCHOR_A = '2309439268861085';
    const ROOM_B = '7724153917747099999';
    const ANCHOR_B = '9900112233445566';
    const store = new Map<string, unknown>();
    const prevChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: {
          get: vi.fn(async (key: string) => ({ [key]: store.get(key) })),
          set: vi.fn(async (obj: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(obj)) store.set(k, v);
          }),
        },
      },
    };

    try {
      const agg1 = new LiveDataAggregator();
      agg1.setDetectedQianchuanAavid(AAVID);
      agg1.ingestQianchuanPayload(
        ROOM_ID,
        {
          reqFrom: 'commonMetricCard',
          aavid: AAVID,
          roomId: ROOM_ID,
          requestBody: {
            DataSetKey: 'board_roi2_overview_conf_next',
            Filters: {
              ConditionRelationshipType: 1,
              Conditions: [
                { Field: 'advertiser_id', Operator: 7, Values: [AAVID] },
                { Field: 'room_id', Operator: 7, Values: [ROOM_ID] },
                { Field: 'anchor_id', Operator: 7, Values: [ANCHOR_A] },
              ],
            },
          },
          data: {
            status_code: 0,
            data: { StatsData: { Totals: { stat_cost_for_overall_roi2: { Value: 500 } } } },
          },
        },
        10,
      );
      await new Promise((resolve) => setTimeout(resolve, 20));

      const savedMeta = store.get(QC_META_STORAGE_KEY) as {
        detectedQianchuanAavid?: string;
        anchorIdByRoom?: Record<string, string>;
      };
      expect(savedMeta?.detectedQianchuanAavid).toBe(AAVID);
      expect(savedMeta?.anchorIdByRoom?.[ROOM_ID]).toBe(ANCHOR_A);

      // Fresh instance hydrates both aavid and anchorIdByRoom without explicit aavid param
      const agg2 = new LiveDataAggregator();
      const seenUrls: string[] = [];
      const seenBodies: Record<string, Record<string, unknown>> = {};
      const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        seenUrls.push(url);
        if (url.includes('live_base_info')) {
          return new Response(JSON.stringify({ st: 0, data: { live_status: 2 } }), { status: 200 });
        }
        if (url.includes('blend_trend_v3')) {
          return new Response(JSON.stringify({ st: 0, data: { trends: [] } }), { status: 200 });
        }
        const reqFrom = new URL(url).searchParams.get('reqFrom') || '';
        if (init?.body) {
          seenBodies[reqFrom] = JSON.parse(String(init.body)) as Record<string, unknown>;
        }
        if (reqFrom === 'init') {
          return new Response(
            JSON.stringify({
              status_code: 0,
              data: {
                StatsData: {
                  Rows: [
                    {
                      Dimensions: {
                        room_with_anchor_id: { Value: ANCHOR_B },
                        room_status: { Value: '2', ValueStr: '直播中' },
                      },
                    },
                  ],
                },
              },
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            status_code: 0,
            data: { StatsData: { Totals: { stat_cost_for_overall_roi2: { Value: 888 } } } },
          }),
          { status: 200 },
        );
      }) as unknown as typeof fetch;

      const snapA = await agg2.refreshDirectTier2(ROOM_ID, undefined, fetcher);
      expect(snapA?.metrics.qc_cost).toBe(888);
      expect(agg2.getDetectedQianchuanInfo().aavid).toBe(AAVID);
      expect(seenUrls.some((u) => u.includes('reqFrom=init'))).toBe(false);
      expect(seenUrls.some((u) => u.includes(`aavid=${AAVID}`))).toBe(true);

      // Cross-room call on ROOM_B resolves ANCHOR_B via init and substitutes anchor_id into captured template
      seenUrls.length = 0;
      await agg2.refreshDirectTier2(ROOM_B, undefined, fetcher);
      expect(seenUrls.some((u) => u.includes('reqFrom=init'))).toBe(true);
      const cardConds = (
        seenBodies.commonMetricCard?.Filters as {
          Conditions: Array<{ Field: string; Values: string[] }>;
        }
      )?.Conditions;
      expect(cardConds).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ Field: 'room_id', Values: [ROOM_B] }),
          expect.objectContaining({ Field: 'anchor_id', Values: [ANCHOR_B] }),
        ]),
      );
    } finally {
      (globalThis as { chrome?: unknown }).chrome = prevChrome;
    }
  });

  it('derives exact pay_users from live_watch_ucount_for_roi2 * live_watch_to_pay_rate_for_roi2 while letting direct keys and Tier-3 Compass pay_ucnt override', () => {
    const snap1 = aggregator.parseQianchuanStatQuery('commonMetricCard', {
      status_code: 0,
      data: {
        StatsData: {
          Totals: {
            live_watch_ucount_for_roi2: { Value: 1706 },
            live_watch_to_pay_rate_for_roi2: { Value: 0.7 },
          },
        },
      },
    });
    expect(snap1.metrics?.pay_users).toBe(12);

    const snap2 = aggregator.parseQianchuanStatQuery('commonMetricCard', {
      status_code: 0,
      data: {
        StatsData: {
          Totals: {
            live_watch_ucount_for_roi2: { Value: 1644 },
            live_watch_to_pay_rate_for_roi2: { Value: 0.67 },
          },
        },
      },
    });
    expect(snap2.metrics?.pay_users).toBe(11);

    // Direct pay_users keys (e.g. live_pay_ucount_for_roi2 / pay_ucnt) win over derived calculation
    const directKey = aggregator.parseQianchuanStatQuery('commonMetricCard', {
      status_code: 0,
      data: {
        StatsData: {
          Totals: {
            live_pay_ucount_for_roi2: { Value: 19 },
            live_watch_ucount_for_roi2: { Value: 1706 },
            live_watch_to_pay_rate_for_roi2: { Value: 0.7 },
          },
        },
      },
    });
    expect(directKey.metrics?.pay_users).toBe(19);

    // Tier-3 Compass pay_ucnt still overrides Qianchuan derived pay_users when Compass connects
    const afterQc = aggregator.ingestQianchuanPayload(ROOM_ID, {
      reqFrom: 'commonMetricCard',
      aavid: AAVID,
      roomId: ROOM_ID,
      data: {
        status_code: 0,
        data: {
          StatsData: {
            Totals: {
              live_watch_ucount_for_roi2: { Value: 1706 },
              live_watch_to_pay_rate_for_roi2: { Value: 0.7 },
            },
          },
        },
      },
    });
    expect(afterQc.metrics.pay_users).toBe(12);

    const afterCompass = aggregator.ingestCompassPayload(
      ROOM_ID,
      {
        kind: 'core_data',
        roomId: ROOM_ID,
        data: {
          st: 0,
          data: {
            core_data: [{ index_name: 'pay_ucnt', value: { unit: 'count', value: 15 } }],
          },
        },
      },
      42,
    );
    expect(afterCompass.metrics.pay_users).toBe(15);
  });

  it('extracts exact productClickCount from funnelModule live_product_click_count_for_roi2', () => {
    const funnelRaw = {
      status_code: 0,
      data: {
        StatsData: {
          Totals: {
            live_show_count_for_roi2: { Value: 32000 },
            total_show_to_watch_rate_for_roi2: { Value: 8.2 },
            live_watch_count_for_roi2: { Value: 2624 },
            live_product_click_count_for_roi2: { Value: 418 },
            total_watch_to_product_click_rate_for_roi2: { Value: 15.93 },
            total_product_click_to_pay_rate_realtime_for_roi2: { Value: 2.87 },
            total_pay_order_count_for_roi2: { Value: 12 },
          },
        },
      },
    };
    const parsed = aggregator.parseQianchuanStatQuery('funnelModule', funnelRaw);
    expect(parsed.funnel).toEqual({
      exposureCount: 32000,
      exposureWatchRatePct: 8.2,
      watchCount: 2624,
      productClickCount: 418,
      productClickRatePct: 15.93,
      clickPayRatePct: 2.87,
      payOrderCount: 12,
    });
  });

  it('refreshDirectTier2 passes cache: no-store on all requests and does not advance updatedAt when all calls fail', async () => {
    const initialSnap = aggregator.ingestQianchuanPayload(ROOM_ID, {
      reqFrom: 'commonMetricCard',
      aavid: AAVID,
      roomId: ROOM_ID,
      capturedAt: 1_700_000_000_000,
      data: {
        status_code: 0,
        data: {
          StatsData: {
            Totals: {
              stat_cost_for_overall_roi2: { Value: 1200 },
            },
          },
        },
      },
    });
    expect(initialSnap.updatedAt).toBe(1_700_000_000_000);

    const seenCaches: Array<{ url: string; cache: RequestCache | undefined }> = [];
    const allFailFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seenCaches.push({ url: String(input), cache: init?.cache });
      return new Response('Upstream error', { status: 502 });
    }) as unknown as typeof fetch;

    const failedSnap = await aggregator.refreshDirectTier2(ROOM_ID, AAVID, allFailFetch);
    expect(failedSnap).not.toBeNull();
    // All 9 requests (live_base_info, blend_trend_v3, flow_distribution, basic_live_screen/base_info, init, commonMetricCard, sourceChannel, funnelModule, totalTrend) must use cache: 'no-store'
    expect(seenCaches.length).toBe(9);
    for (const entry of seenCaches) {
      expect(entry.cache).toBe('no-store');
    }
    // updatedAt MUST stay at the previous known-good timestamp when every call failed
    expect(failedSnap?.updatedAt).toBe(1_700_000_000_000);
    expect(failedSnap?.metrics.qc_cost).toBe(1200);
    expect(failedSnap?.lastError).toMatch(/502/);
  });

  it('protects real activeRoomId from placeholder live-control rooms, migrates placeholder metrics, and reports hasCompletedTier2Sync', () => {
    const placeholder = 'live-control:振林家具旗舰店';
    const liveMetrics: LiveConsoleMetricsSnapshot = {
      timestamp: 1000,
      granularity: 'cumulative',
      liveStatus: '直播中',
      cumulativeGmvYuan: 6600,
      onlineUserCount: 28,
      watchPayRatePct: 0.72,
      uvValueYuan: 2.1,
      newFansCount: 42,
      avgWatchDurationSec: 105,
    };

    // Start on placeholder -> not yet Tier 2 synced
    aggregator.ingestLiveControl(placeholder, liveMetrics, [], '振林家具旗舰店');
    expect(aggregator.getActiveRoomId()).toBe(placeholder);
    expect(aggregator.hasCompletedTier2Sync(placeholder)).toBe(false);

    // Transition placeholder -> real roomId migrates liveControlMetrics cleanly
    const afterReal = aggregator.ingestLiveControl(ROOM_ID, null, [], '振林家具旗舰店');
    expect(aggregator.getActiveRoomId()).toBe(ROOM_ID);
    expect(afterReal.roomId).toBe(ROOM_ID);
    expect(afterReal.metrics.gmv).toBe(6600);
    expect(afterReal.metrics.online_users).toBe(28);
    expect(afterReal.metrics.new_fans).toBe(42);
    expect(aggregator.hasCompletedTier2Sync(ROOM_ID)).toBe(false);

    // Tier 2 Qianchuan data arrives -> hasCompletedTier2Sync becomes true
    aggregator.ingestQianchuanPayload(ROOM_ID, {
      reqFrom: 'commonMetricCard',
      aavid: AAVID,
      roomId: ROOM_ID,
      data: {
        code: 0,
        data: {
          StatsData: {
            Totals: {
              stat_cost_for_overall_roi2: { Value: 1800 },
              total_prepay_and_pay_settle_realtime_overall_roi2_1h: { Value: 6.4 },
            },
          },
        },
      },
    });
    expect(aggregator.hasCompletedTier2Sync(ROOM_ID)).toBe(true);

    // Subsequent placeholder live-control push must NOT overwrite activeRoomId or wipe Qianchuan metrics
    const afterStalePlaceholder = aggregator.ingestLiveControl(
      placeholder,
      { ...liveMetrics, onlineUserCount: 33 },
      [],
      '振林家具旗舰店',
    );
    expect(aggregator.getActiveRoomId()).toBe(ROOM_ID);
    expect(afterStalePlaceholder.roomId).toBe(ROOM_ID);
    expect(afterStalePlaceholder.metrics.qc_cost).toBe(1800);
    expect(afterStalePlaceholder.metrics.qc_roi_1h).toBe(6.4);
    expect(afterStalePlaceholder.metrics.online_users).toBe(33);
  });

  it('parses totalTrend (board_roi2_total_trend_next) and refreshes StartTime/EndTime dynamically', async () => {
    const trendRaw = {
      status_code: 0,
      data: {
        StatsData: {
          Rows: [
            {
              Dimensions: {
                stat_time_5_minute: { Value: '2026-12-28 20:15:00', ValueStr: '2026-12-28 20:15:00' },
              },
              Metrics: {
                total_order_settle_amount_realtime_for_roi2_1h: { Value: 12450.5 },
                real_total_prepay_and_pay_settle_realtime_overall_roi2_1h: { Value: 6.85 },
              },
            },
            {
              Dimensions: {
                stat_time_5_minute: { Value: '2026-12-28 20:10:00', ValueStr: '2026-12-28 20:10:00' },
              },
              Metrics: {
                total_order_settle_amount_realtime_for_roi2_1h: { Value: 9800.25 },
                real_total_prepay_and_pay_settle_realtime_overall_roi2_1h: { Value: 5.92 },
              },
            },
          ],
        },
      },
    };

    const parsed = aggregator.parseQianchuanStatQuery('totalTrend', trendRaw);
    expect(parsed.qianchuanTrend).toHaveLength(2);
    expect(parsed.qianchuanTrend?.[0]).toMatchObject({
      label: '20:10',
      payAmt1hYuan: 9800.25,
      roi1h: 5.92,
    });
    expect(parsed.qianchuanTrend?.[1]).toMatchObject({
      label: '20:15',
      payAmt1hYuan: 12450.5,
      roi1h: 6.85,
    });
    expect((parsed.qianchuanTrend?.[0].ts ?? 0) < (parsed.qianchuanTrend?.[1].ts ?? 0)).toBe(true);

    // Seed live_start_time via live_base_info, then verify refreshDirectTier2 builds built-in totalTrend with StartTime=liveStartTime
    aggregator.ingestCompassPayload(ROOM_ID, {
      kind: 'live_base_info',
      roomId: ROOM_ID,
      data: {
        st: 0,
        data: { live_status: 2, live_start_time: '2026-12-28 19:30:00' },
      },
    });

    const seenBodies: Record<string, Record<string, unknown>> = {};
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('live_base_info')) {
        return new Response(
          JSON.stringify({ st: 0, data: { live_status: 2, live_start_time: '2026-12-28 19:30:00' } }),
          { status: 200 },
        );
      }
      if (url.includes('blend_trend_v3')) {
        return new Response(JSON.stringify({ st: 0, data: { trends: [] } }), { status: 200 });
      }
      const reqFrom = new URL(url).searchParams.get('reqFrom') || '';
      if (init?.body) {
        seenBodies[reqFrom] = JSON.parse(String(init.body)) as Record<string, unknown>;
      }
      if (reqFrom === 'totalTrend') {
        return new Response(JSON.stringify(trendRaw), { status: 200 });
      }
      return new Response(JSON.stringify({ status_code: 0, data: {} }), { status: 200 });
    }) as unknown as typeof fetch;

    const snap = await aggregator.refreshDirectTier2(ROOM_ID, AAVID, mockFetch);
    expect(snap?.qianchuanTrend).toHaveLength(2);
    expect(seenBodies.totalTrend?.DataSetKey).toBe('board_roi2_total_trend_next');
    expect(seenBodies.totalTrend?.StartTime).toBe('2026-12-28 19:30:00');
    expect(String(seenBodies.totalTrend?.EndTime || '')).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(seenBodies.totalTrend?.Dimensions).toEqual(['stat_time_5_minute']);

    // Captured stale totalTrend template from another room must refresh StartTime and EndTime
    aggregator.ingestQianchuanPayload('old_room', {
      reqFrom: 'totalTrend',
      aavid: AAVID,
      roomId: 'old_room',
      requestBody: {
        DataSetKey: 'board_roi2_total_trend_next',
        StartTime: '2025-01-01 00:00:00',
        EndTime: '2025-01-01 01:00:00',
        Metrics: [
          'total_order_settle_amount_realtime_for_roi2_1h',
          'real_total_prepay_and_pay_settle_realtime_overall_roi2_1h',
        ],
        Dimensions: ['stat_time_5_minute'],
        Filters: {
          ConditionRelationshipType: 1,
          Conditions: [
            { Field: 'advertiser_id', Operator: 7, Values: [AAVID] },
            { Field: 'room_id', Operator: 7, Values: ['old_room'] },
          ],
        },
      },
      data: trendRaw,
    });
    await aggregator.refreshDirectTier2(ROOM_ID, AAVID, mockFetch);
    expect(seenBodies.totalTrend?.StartTime).toBe('2026-12-28 19:30:00');
    expect(seenBodies.totalTrend?.EndTime).not.toBe('2025-01-01 01:00:00');
  });

  it('parses the 5 new Compass metrics, auto-derives avg_order_value, and tracks payUsersSource accurately', () => {
    // 1. Estimated pay_users from Qianchuan watch_ucount * watch_pay_rate
    const afterQcEst = aggregator.ingestQianchuanPayload(ROOM_ID, {
      reqFrom: 'commonMetricCard',
      aavid: AAVID,
      roomId: ROOM_ID,
      data: {
        status_code: 0,
        data: {
          StatsData: {
            Totals: {
              total_pay_order_gmv_realtime_for_roi2: { Value: 24000 },
              live_watch_ucount_for_roi2: { Value: 1706 },
              live_watch_to_pay_rate_for_roi2: { Value: 0.7 },
            },
          },
        },
      },
    });
    expect(afterQcEst.metrics.pay_users).toBe(12);
    expect(afterQcEst.metrics.avg_order_value).toBe(2000);
    expect(afterQcEst.sources.payUsersSource).toBe('qianchuan_est');

    // 2. Direct Qianchuan pay_users upgrades payUsersSource to qianchuan_exact
    const afterQcExact = aggregator.ingestQianchuanPayload(ROOM_ID, {
      reqFrom: 'commonMetricCard',
      aavid: AAVID,
      roomId: ROOM_ID,
      data: {
        status_code: 0,
        data: {
          StatsData: {
            Totals: {
              total_pay_order_gmv_realtime_for_roi2: { Value: 24000 },
              live_pay_ucount_for_roi2: { Value: 15 },
            },
          },
        },
      },
    });
    expect(afterQcExact.metrics.pay_users).toBe(15);
    expect(afterQcExact.metrics.avg_order_value).toBe(1600);
    expect(afterQcExact.sources.payUsersSource).toBe('qianchuan_exact');

    // 3. Tier-3 Compass provides 5 new metrics + exact pay_ucnt -> payUsersSource becomes 'compass'
    const afterCompass = aggregator.ingestCompassPayload(
      ROOM_ID,
      {
        kind: 'core_data',
        roomId: ROOM_ID,
        data: {
          st: 0,
          data: {
            pay_amt: 3100000,
            pay_amt_all: 3200000,
            core_data: [
              { index_name: 'pay_amt', value: { unit: 'price', value: 3000000 } },
              { index_name: 'pay_ucnt', value: { unit: 'count', value: 20 } },
              { index_name: 'real_refund_amt', value: { unit: 'price', value: 250000 } },
              { index_name: 'real_refund_amt_ratio', value: { unit: 'ratio', value: 0.0833 } },
              { index_name: 'pay_combo_cnt', value: { unit: 'count', value: 24 } },
              { index_name: 'old_fans_pay_ucnt_ratio', value: { unit: 'ratio', value: 0.352 } },
              { index_name: 'use_coupon_pay_amt', value: { unit: 'price', value: 1280000 } },
            ],
          },
        },
      },
      42,
    );
    expect(afterCompass.metrics).toMatchObject({
      user_pay_amt: 30000,
      pay_users: 20,
      avg_order_value: 1500,
      refund_amt: 2500,
      refund_rate: 8.33,
      pay_items: 24,
      old_fans_pay_ratio: 35.2,
      coupon_pay_amt: 12800,
    });
    expect(afterCompass.sources.payUsersSource).toBe('compass');

    // Unit-less fallback conversion for refund_amt / coupon_pay_amt (fen->yuan) & refund_rate / old_fans_pay_ratio (ratio->pct)
    const fallbackParsed = aggregator.parseCompassCoreData({
      st: 0,
      data: {
        core_data: [
          { index_name: 'real_refund_amt', value: 150000 },
          { index_name: 'real_refund_amt_ratio', value: 0.05 },
          { index_name: 'old_fans_pay_ucnt_ratio', value: 0.4 },
          { index_name: 'use_coupon_pay_amt', value: 890000 },
        ],
      },
    });
    expect(fallbackParsed).toMatchObject({
      refund_amt: 1500,
      refund_rate: 5,
      old_fans_pay_ratio: 40,
      coupon_pay_amt: 8900,
    });
  });

  it('populates the 5 new Qianchuan funnel/metricCard metrics and falls back avg_order_value to pay_orders', () => {
    const afterFunnel = aggregator.ingestQianchuanPayload(ROOM_ID, {
      reqFrom: 'funnelModule',
      aavid: AAVID,
      roomId: ROOM_ID,
      data: {
        status_code: 0,
        data: {
          StatsData: {
            Totals: {
              live_show_count_for_roi2: { Value: 32000 },
              live_watch_count_for_roi2: { Value: 2400 },
              live_product_click_count_for_roi2: { Value: 360 },
              total_watch_to_product_click_rate_for_roi2: { Value: 15.0 },
              total_pay_order_count_for_roi2: { Value: 16 },
            },
          },
        },
      },
    });
    expect(afterFunnel.metrics).toMatchObject({
      exposure_count: 32000,
      watch_count: 2400,
      product_click_count: 360,
      watch_click_rate: 15,
      pay_orders: 16,
    });

    // When pay_users is unavailable (e.g. uvValueYuan not available), avg_order_value derives from gmv / pay_orders
    const afterGmv = aggregator.ingestLiveControl(
      ROOM_ID,
      {
        timestamp: 2000,
        granularity: 'cumulative',
        cumulativeGmvYuan: 24000,
        onlineUserCount: 30,
        watchPayRatePct: 0.5,
        uvValueYuan: 0,
        newFansCount: 10,
        avgWatchDurationSec: 90,
      },
      [],
    );
    expect(afterGmv.metrics.pay_users).toBeUndefined();
    expect(afterGmv.metrics.avg_order_value).toBe(1500);

    // commonMetricCard also maps pay_orders and watch_count
    const cardParsed = aggregator.parseQianchuanStatQuery('commonMetricCard', {
      status_code: 0,
      data: {
        StatsData: {
          Totals: {
            total_pay_order_count_realtime_for_roi2: { Value: 22 },
            live_watch_ucount_for_roi2: { Value: 3100 },
          },
        },
      },
    });
    expect(cardParsed.metrics).toMatchObject({
      pay_orders: 22,
      watch_count: 3100,
    });
  });

  it('splits Compass extended core_data from verified primary core_data and ignores optional extended errors', () => {
    expect(COMPASS_CORE_DATA_INDEXES).toContain('pay_ucnt');
    expect(COMPASS_CORE_DATA_INDEXES).not.toContain('real_refund_amt');
    expect(COMPASS_CORE_DATA_INDEXES).not.toContain('real_refund_amt_ratio');
    expect(COMPASS_CORE_DATA_INDEXES).not.toContain('old_fans_pay_ucnt_ratio');
    expect([...COMPASS_EXTENDED_CORE_DATA_INDEXES]).toEqual([
      'real_refund_amt',
      'real_refund_amt_ratio',
      'old_fans_pay_ucnt_ratio',
      'watch_ucnt',
      'live_show_cnt',
    ]);

    const urls = buildCompassRefreshUrls(ROOM_ID);
    expect(urls.coreUrl).toContain('pay_ucnt');
    expect(urls.coreUrl).not.toContain('real_refund_amt');
    expect(urls.extendedCoreUrl).toContain(
      'real_refund_amt,real_refund_amt_ratio,old_fans_pay_ucnt_ratio,watch_ucnt,live_show_cnt',
    );

    // Primary core_data succeeds with exact pay_ucnt
    const primarySnap = aggregator.ingestCompassPayload(
      ROOM_ID,
      {
        kind: 'core_data',
        url: urls.coreUrl,
        roomId: ROOM_ID,
        data: {
          st: 0,
          data: {
            pay_amt: 1980000,
            core_data: [{ index_name: 'pay_ucnt', value: { unit: 'count', value: 18 } }],
          },
        },
      },
      55,
    );
    expect(primarySnap.metrics.pay_users).toBe(18);
    expect(primarySnap.sources.payUsersSource).toBe('compass');
    expect(primarySnap.lastError).toBeUndefined();

    // Optional extended core_data returns an API error -> must NOT wipe pay_users or set lastError
    const afterExtendedErr = aggregator.ingestCompassPayload(
      ROOM_ID,
      {
        kind: 'core_data',
        url: urls.extendedCoreUrl,
        roomId: ROOM_ID,
        data: { st: 10001, msg: 'invalid index_selected' },
      },
      55,
    );
    expect(afterExtendedErr.metrics.pay_users).toBe(18);
    expect(afterExtendedErr.sources.payUsersSource).toBe('compass');
    expect(afterExtendedErr.lastError).toBeUndefined();
  });

  it('ignores unknown Qianchuan statQuery reqFrom and skips redundant template storage writes', async () => {
    const store = new Map<string, unknown>();
    const setMock = vi.fn(async (obj: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(obj)) store.set(k, v);
    });
    const prevChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: {
          get: vi.fn(async (key: string) => ({ [key]: store.get(key) })),
          set: setMock,
        },
      },
    };

    try {
      const agg = new LiveDataAggregator();
      // Valid commonMetricCard sets whole-room metrics
      const cardBody = { DataSetKey: 'board_roi2_overview_conf_next', Metrics: ['stat_cost_for_overall_roi2'] };
      const snap1 = agg.ingestQianchuanPayload(ROOM_ID, {
        reqFrom: 'commonMetricCard',
        aavid: AAVID,
        roomId: ROOM_ID,
        requestBody: cardBody,
        data: {
          code: 0,
          data: {
            StatsData: {
              Totals: {
                stat_cost_for_overall_roi2: { Value: 3200.5 },
                total_pay_order_gmv_realtime_for_roi2: { Value: 28000 },
                total_pay_order_count_realtime_for_roi2: { Value: 24 },
                live_watch_ucount_for_roi2: { Value: 4100 },
              },
            },
          },
        },
      });
      expect(snap1.metrics.qc_cost).toBe(3200.5);
      expect(snap1.metrics.gmv).toBe(28000);

      await new Promise((r) => setTimeout(r, 20));
      const templateWritesAfterFirst = setMock.mock.calls.filter(
        ([arg]) => QC_STAT_TEMPLATES_STORAGE_KEY in (arg as Record<string, unknown>),
      ).length;
      expect(templateWritesAfterFirst).toBe(1);

      // Identical commonMetricCard template must NOT trigger another storage write
      agg.ingestQianchuanPayload(ROOM_ID, {
        reqFrom: 'commonMetricCard',
        aavid: AAVID,
        roomId: ROOM_ID,
        requestBody: { ...cardBody },
        data: {
          code: 0,
          data: {
            StatsData: {
              Totals: {
                stat_cost_for_overall_roi2: { Value: 3250.5 },
              },
            },
          },
        },
      });
      await new Promise((r) => setTimeout(r, 20));
      const templateWritesAfterDuplicate = setMock.mock.calls.filter(
        ([arg]) => QC_STAT_TEMPLATES_STORAGE_KEY in (arg as Record<string, unknown>),
      ).length;
      expect(templateWritesAfterDuplicate).toBe(1);

      // Unrelated statQuery reqFrom (plan/product/creative table) must be ignored completely
      expect(
        agg.parseQianchuanStatQuery('planTableList', {
          code: 0,
          data: {
            StatsData: {
              Totals: {
                stat_cost_for_overall_roi2: { Value: 99 },
                total_pay_order_gmv_realtime_for_roi2: { Value: 100 },
                total_pay_order_count_realtime_for_roi2: { Value: 1 },
                live_watch_ucount_for_roi2: { Value: 10 },
              },
            },
          },
        }),
      ).toEqual({});

      const afterUnknown = agg.ingestQianchuanPayload(ROOM_ID, {
        reqFrom: 'productListTable',
        aavid: AAVID,
        roomId: ROOM_ID,
        requestBody: { DataSetKey: 'board_roi2_product_list' },
        data: {
          code: 0,
          data: {
            StatsData: {
              Totals: {
                stat_cost_for_overall_roi2: { Value: 12 },
                total_pay_order_gmv_realtime_for_roi2: { Value: 50 },
                live_watch_ucount_for_roi2: { Value: 5 },
              },
            },
          },
        },
      });
      expect(afterUnknown.metrics.qc_cost).toBe(3250.5);
      expect(afterUnknown.metrics.gmv).toBe(28000);
      expect(afterUnknown.metrics.watch_count).toBe(4100);

      await new Promise((r) => setTimeout(r, 20));
      const savedTemplates = store.get(QC_STAT_TEMPLATES_STORAGE_KEY) as Record<string, unknown>;
      expect(savedTemplates.productListTable).toBeUndefined();
      expect(savedTemplates.commonMetricCard).toBeDefined();
    } finally {
      (globalThis as { chrome?: unknown }).chrome = prevChrome;
    }
  });

  it('handles overnight midnight rollover in parseQc5MinTimestamp for HH:MM-only labels', () => {
    const afterMidnight = new Date(2026, 11, 29, 0, 15, 0); // 2026-12-29 00:15:00 local
    const beforeMidnight = parseQc5MinTimestamp({ Value: '23:50' }, afterMidnight);
    const earlyMorning = parseQc5MinTimestamp({ Value: '00:10' }, afterMidnight);
    const slightlyAhead = parseQc5MinTimestamp({ Value: '00:20' }, afterMidnight);

    expect(beforeMidnight).not.toBeNull();
    expect(earlyMorning).not.toBeNull();
    expect(slightlyAhead).not.toBeNull();
    expect(beforeMidnight!.label).toBe('23:50');
    expect(earlyMorning!.label).toBe('00:10');
    // 23:50 must be rolled back to Dec 28, strictly earlier than Dec 29 00:10
    expect(beforeMidnight!.ts).toBeLessThan(earlyMorning!.ts);
    expect(new Date(beforeMidnight!.ts).getDate()).toBe(28);
    expect(new Date(earlyMorning!.ts).getDate()).toBe(29);
    // 00:20 is within +10m tolerance, stays on Dec 29
    expect(new Date(slightlyAhead!.ts).getDate()).toBe(29);
  });

  it('gives commonMetricCard deterministic priority over funnelModule with zero UV/PV oscillation', () => {
    const cardPayload = {
      reqFrom: 'commonMetricCard',
      aavid: AAVID,
      roomId: ROOM_ID,
      data: {
        status_code: 0,
        data: {
          StatsData: {
            Totals: {
              live_watch_ucount_for_roi2: { Value: 1800 },
              total_pay_order_count_realtime_for_roi2: { Value: 25 },
              total_show_to_watch_rate_for_roi2: { Value: 9.2 },
              total_product_click_to_pay_rate_realtime_for_roi2: { Value: 4.5 },
            },
          },
        },
      },
    };
    const funnelPayload = {
      reqFrom: 'funnelModule',
      aavid: AAVID,
      roomId: ROOM_ID,
      data: {
        status_code: 0,
        data: {
          StatsData: {
            Totals: {
              live_show_count_for_roi2: { Value: 30000 },
              live_watch_count_for_roi2: { Value: 2650 }, // PV differs from UV 1800
              live_product_click_count_for_roi2: { Value: 420 },
              total_watch_to_product_click_rate_for_roi2: { Value: 15.8 },
              total_show_to_watch_rate_for_roi2: { Value: 8.83 },
              total_product_click_to_pay_rate_realtime_for_roi2: { Value: 3.9 },
              total_pay_order_count_for_roi2: { Value: 23 },
            },
          },
        },
      },
    };

    // Order A: commonMetricCard first, then funnelModule -> commonMetricCard MUST win overlapping keys
    const afterCard = aggregator.ingestQianchuanPayload(ROOM_ID, cardPayload);
    expect(afterCard.metrics.watch_count).toBe(1800);
    const afterFunnel = aggregator.ingestQianchuanPayload(ROOM_ID, funnelPayload);
    expect(afterFunnel.metrics).toMatchObject({
      watch_count: 1800,
      pay_orders: 25,
      exposure_watch_rate: 9.2,
      click_pay_rate: 4.5,
      // Non-overlapping funnel metrics are still preserved
      exposure_count: 30000,
      product_click_count: 420,
      watch_click_rate: 15.8,
    });
    expect(afterFunnel.qianchuanFunnel?.watchCount).toBe(2650);

    // Order B: funnelModule first, then commonMetricCard -> identical final metrics
    const agg2 = new LiveDataAggregator();
    agg2.ingestQianchuanPayload(ROOM_ID, funnelPayload);
    const finalB = agg2.ingestQianchuanPayload(ROOM_ID, cardPayload);
    expect(finalB.metrics).toEqual(afterFunnel.metrics);
  });

  it('cleans up tab ownership across rooms on handleTabUpdated and handleTabClosed', () => {
    const roomA = '7724153917747055387';
    const roomB = '7724153917747059999';

    // Tab 10 opens Compass for roomA, Tab 20 opens Qianchuan for roomA
    aggregator.ingestLiveControl(roomA, null, [], '直播间A');
    aggregator.ingestCompassPayload(
      roomA,
      { kind: 'core_data', roomId: roomA, data: { st: 0, data: { pay_amt_all: 100000 } } },
      10,
    );
    aggregator.ingestQianchuanPayload(
      roomA,
      { reqFrom: 'meta', aavid: AAVID, roomId: roomA, data: null },
      20,
    );
    expect(aggregator.getSnapshot(roomA)?.sources.compassTabOpen).toBe(true);
    expect(aggregator.getSnapshot(roomA)?.sources.qianchuanConnected).toBe(true);
    expect(aggregator.getDetectedQianchuanInfo().roomId).toBe(roomA);

    // Same Compass tab 10 reports roomB -> roomA compass ownership is cleared
    aggregator.ingestCompassPayload(
      roomB,
      { kind: 'core_data', roomId: roomB, data: { st: 0, data: { pay_amt_all: 200000 } } },
      10,
    );
    expect(aggregator.getSnapshot(roomA)?.sources.compassTabOpen).toBe(false);
    expect(aggregator.getSnapshot(roomB)?.sources.compassTabOpen).toBe(true);

    // Tab 10 navigates away from Compass live screen -> roomB compassTabOpen cleared
    aggregator.handleTabUpdated(10, 'https://compass.jinritemai.com/home');
    expect(aggregator.getSnapshot(roomB)?.sources.compassTabOpen).toBe(false);

    // Tab 20 navigates to a different room on Qianchuan -> roomA qianchuanConnected & detectedQianchuanRoomId cleared
    const updatedAfterQcNav = aggregator.handleTabUpdated(
      20,
      `https://qianchuan.jinritemai.com/board-next?live_room_id=${roomB}&aavid=${AAVID}`,
    );
    expect(updatedAfterQcNav?.roomId).toBe(roomA);
    expect(updatedAfterQcNav?.sources.qianchuanConnected).toBe(false);
    expect(aggregator.getDetectedQianchuanInfo().roomId).toBeUndefined();

    // Closing owning Qianchuan tab also clears detectedQianchuanRoomId
    aggregator.ingestQianchuanPayload(
      roomA,
      { reqFrom: 'meta', aavid: AAVID, roomId: roomA, data: null },
      21,
    );
    expect(aggregator.getDetectedQianchuanInfo().roomId).toBe(roomA);
    const updatedAfterClose = aggregator.handleTabClosed(21);
    expect(updatedAfterClose?.sources.qianchuanConnected).toBe(false);
    expect(aggregator.getDetectedQianchuanInfo().roomId).toBeUndefined();
  });

  it('parses Compass string units (%, ¥, 元) accurately and ignores product payloads', () => {
    const parsed = aggregator.parseCompassCoreData({
      st: 0,
      data: {
        core_data: [
          { index_name: 'watch_pay_ucnt_ratio', value: '0.65%' },
          { index_name: 'click_pay_ucnt_ratio', value: { unit: '%', value: 3.45 } },
          { index_name: 'pay_amt', value: '¥128.50' },
          { index_name: 'pay_amt_all', value: '256.80元' },
          { index_name: 'gpm', value: { unit: '元', value: 412.3 } },
          { index_name: 'real_refund_amt', value: '￥88.50' },
        ],
      },
    });
    expect(parsed).toMatchObject({
      watch_pay_rate: 0.65,
      click_pay_rate: 3.45,
      user_pay_amt: 128.5,
      gmv: 256.8,
      gpm: 412.3,
      refund_amt: 88.5,
    });

    expect(
      classifyCompassUrl(
        `https://compass.jinritemai.com/compass_api/shop/live/live_screen/product?room_id=${ROOM_ID}`,
      ),
    ).toBeNull();

    aggregator.ingestCompassPayload(
      ROOM_ID,
      { kind: 'core_data', roomId: ROOM_ID, data: { st: 0, data: { pay_amt_all: 150000 } } },
      15,
    );
    const afterProductErr = aggregator.ingestCompassPayload(
      ROOM_ID,
      { kind: 'product', roomId: ROOM_ID, data: { st: 99999, msg: 'ignored error' } },
      15,
    );
    expect(afterProductErr.metrics.gmv).toBe(1500);
    expect(afterProductErr.lastError).toBeUndefined();
  });

  it('persists and hydrates room snapshots across MV3 session restarts without stale tab IDs', async () => {
    const sessionStore = new Map<string, unknown>();
    const prevChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        session: {
          get: vi.fn(async (key: string) => ({ [key]: sessionStore.get(key) })),
          set: vi.fn(async (obj: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(obj)) sessionStore.set(k, v);
          }),
        },
      },
    };

    try {
      const agg1 = new LiveDataAggregator();
      agg1.ingestLiveControl(
        ROOM_ID,
        {
          timestamp: 1000,
          granularity: 'cumulative',
          liveStatus: '直播中',
          cumulativeGmvYuan: 12000,
          onlineUserCount: 44,
          watchPayRatePct: 0.85,
          uvValueYuan: 2.2,
          newFansCount: 30,
          avgWatchDurationSec: 110,
        },
        [],
        '测试直播间',
      );
      agg1.ingestCompassPayload(
        ROOM_ID,
        {
          kind: 'core_data',
          roomId: ROOM_ID,
          data: { st: 0, data: { pay_amt_all: 1980100 } },
        },
        77,
      );
      agg1.ingestQianchuanPayload(
        ROOM_ID,
        {
          reqFrom: 'commonMetricCard',
          aavid: AAVID,
          roomId: ROOM_ID,
          data: {
            code: 0,
            data: {
              StatsData: {
                Totals: {
                  stat_cost_for_overall_roi2: { Value: 2100 },
                  total_prepay_and_pay_settle_realtime_overall_roi2_1h: { Value: 7.2 },
                },
              },
            },
          },
        },
        88,
      );

      await agg1.flushSessionPersistence();
      expect(sessionStore.has(LIVE_DATA_ROOMS_SESSION_STORAGE_KEY)).toBe(true);

      // Simulate MV3 SW cold start with a brand-new LiveDataAggregator instance
      const agg2 = new LiveDataAggregator();
      await agg2.hydrateSessionSnapshots();

      expect(agg2.getActiveRoomId()).toBe(ROOM_ID);
      const restored = agg2.getSnapshot();
      expect(restored).not.toBeNull();
      expect(restored?.roomId).toBe(ROOM_ID);
      expect(restored?.roomTitle).toBe('测试直播间');
      expect(restored?.metrics.gmv).toBe(19801);
      expect(restored?.metrics.qc_cost).toBe(2100);
      expect(restored?.metrics.qc_roi_1h).toBe(7.2);
      expect(restored?.detectedQianchuanAavid).toBe(AAVID);
      // Stale tab IDs must NOT be carried over across SW restart
      expect(agg2.getConnectedCompassTabId(ROOM_ID)).toBeUndefined();
      expect(agg2.isTabConnectedForRoom('compass', ROOM_ID, 77)).toBe(false);
      expect(agg2.isTabConnectedForRoom('qianchuan', ROOM_ID, 88)).toBe(false);
      expect(restored?.sources.compassTabOpen).toBe(false);
    } finally {
      (globalThis as { chrome?: unknown }).chrome = prevChrome;
    }
  });

  it('merges persisted Compass/Qianchuan data underneath liveControlMetrics on cold-wake race and hydrates before flushing', async () => {
    const sessionStore = new Map<string, unknown>();
    const prevChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        session: {
          get: vi.fn(async (key: string) => ({ [key]: sessionStore.get(key) })),
          set: vi.fn(async (obj: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(obj)) sessionStore.set(k, v);
          }),
        },
      },
    };

    try {
      const agg1 = new LiveDataAggregator();
      agg1.ingestLiveControl(
        ROOM_ID,
        {
          timestamp: 1000,
          granularity: 'cumulative',
          liveStatus: '直播中',
          cumulativeGmvYuan: 15000,
          onlineUserCount: 30,
          watchPayRatePct: 0.5,
          uvValueYuan: 1.5,
          newFansCount: 40,
          avgWatchDurationSec: 90,
        },
        [],
        '冷启动测试直播间',
      );
      agg1.ingestCompassPayload(
        ROOM_ID,
        {
          kind: 'core_data',
          roomId: ROOM_ID,
          data: {
            st: 0,
            data: {
              pay_amt_all: 2200000,
              core_data: [
                {
                  index_name: 'pay_amt',
                  value: { unit: 'price', value: 2100000 },
                },
              ],
            },
          },
        },
        77,
      );
      agg1.ingestCompassPayload(
        ROOM_ID,
        {
          kind: 'blend_trend_v3',
          roomId: ROOM_ID,
          data: {
            st: 0,
            data: {
              intervals: [1735376400, 1735376460],
              trends: {
                online_user_cnt: [32, 48],
                new_pay_amt: [50000, 80000],
              },
            },
          },
        },
        77,
      );
      agg1.ingestCompassPayload(
        ROOM_ID,
        {
          kind: 'traffic_channels',
          source: 'api',
          roomId: ROOM_ID,
          data: {
            st: 0,
            data: {
              channels: [
                {
                  id: 'live_rec',
                  name: '直播推荐',
                  watch_cnt: 800,
                  pay_amt: 1500000,
                  children: [{ id: 'feed', name: '推荐feed', watch_cnt: 800, pay_amt: 1500000 }],
                },
              ],
            },
          },
        },
        77,
      );
      agg1.ingestQianchuanPayload(
        ROOM_ID,
        {
          reqFrom: 'commonMetricCard',
          aavid: AAVID,
          roomId: ROOM_ID,
          data: {
            code: 0,
            data: {
              StatsData: {
                Totals: {
                  stat_cost_for_overall_roi2: { Value: 3200 },
                  total_prepay_and_pay_settle_realtime_overall_roi2_1h: { Value: 6.8 },
                },
              },
            },
          },
        },
        88,
      );
      agg1.ingestQianchuanPayload(
        ROOM_ID,
        {
          reqFrom: 'funnelModule',
          aavid: AAVID,
          roomId: ROOM_ID,
          data: {
            code: 0,
            data: {
              StatsData: {
                Totals: {
                  total_show_cnt_for_roi2: { Value: 30000 },
                  total_show_to_watch_rate_for_roi2: { Value: 9.1 },
                  live_watch_cnt_for_roi2: { Value: 2730 },
                  live_watch_to_product_click_rate_for_roi2: { Value: 18.2 },
                  live_product_click_to_pay_rate_for_roi2: { Value: 3.5 },
                  total_pay_order_count_realtime_for_roi2: { Value: 17 },
                },
              },
            },
          },
        },
        88,
      );
      await agg1.flushSessionPersistence();

      // Cold-wake race: brand-new aggregator receives ingestLiveControl BEFORE hydrateSessionSnapshots()
      const agg2 = new LiveDataAggregator();
      agg2.ingestLiveControl(
        ROOM_ID,
        {
          timestamp: 2000,
          granularity: 'cumulative',
          liveStatus: '直播中',
          cumulativeGmvYuan: 16200,
          onlineUserCount: 55,
          watchPayRatePct: 0.7,
          uvValueYuan: 1.8,
          newFansCount: 65,
          avgWatchDurationSec: 115,
        },
        [],
      );

      // Even if flushSessionPersistence fires before explicit hydrateSessionSnapshots, it hydrates first!
      await agg2.flushSessionPersistence();

      const merged = agg2.getSnapshot(ROOM_ID);
      expect(merged).not.toBeNull();
      // Newer liveControl metrics are preserved where Compass/QC didn't override
      expect(merged?.metrics.new_fans).toBe(65);
      expect(merged?.metrics.online_users).toBe(55);
      // Persisted Compass & Qianchuan metrics/trends/channels/funnel are merged underneath!
      expect(merged?.metrics.gmv).toBe(22000);
      expect(merged?.metrics.user_pay_amt).toBe(21000);
      expect(merged?.metrics.qc_cost).toBe(3200);
      expect(merged?.metrics.qc_roi_1h).toBe(6.8);
      expect(merged?.onlineTrend).toHaveLength(2);
      expect(merged?.channelSource).toBe('compass_full');
      expect(merged?.trafficChannels[0]?.children).toHaveLength(1);
      expect(merged?.qianchuanFunnel?.exposureCount).toBe(30000);
      expect(merged?.roomTitle).toBe('冷启动测试直播间');
      expect(merged?.detectedQianchuanAavid).toBe(AAVID);
    } finally {
      (globalThis as { chrome?: unknown }).chrome = prevChrome;
    }
  });

  it('rankQianchuanAccountCandidates ranks exact > substring (shorter delta) > fallback and deduplicates by id', () => {
    const ranked = rankQianchuanAccountCandidates(
      [
        { id: '', name: '空ID账号' },
        { id: '   ', name: '空白ID账号' },
        { id: '100', name: '其他店铺' },
        { id: '200', name: '振林家具旗舰店官方直播间' },
        { id: '300', name: '振林家具店' },
        { id: '400', name: ' 振林家具 旗舰店 ' },
        { id: '400', name: '重复ID应被忽略' },
        { id: '500', name: '' },
        { id: '600', name: '振林家具' },
      ],
      ['振林家具旗舰店'],
    );

    expect(ranked).toEqual([
      { id: '400', name: '振林家具 旗舰店', matchRank: 0 },
      { id: '600', name: '振林家具', matchRank: 1 }, // delta = |4 - 7| = 3
      { id: '200', name: '振林家具旗舰店官方直播间', matchRank: 1 }, // delta = |12 - 7| = 5
      { id: '100', name: '其他店铺', matchRank: 2 },
      { id: '300', name: '振林家具店', matchRank: 2 },
      { id: '500', name: '', matchRank: 2 },
    ]);

    // Substring match tie-breaks by length delta first, then original API order
    const subRanked = rankQianchuanAccountCandidates(
      [
        { id: 'a', name: '振林家具官方旗舰店' }, // len 9, delta 5
        { id: 'b', name: '振林家具专营' }, // len 6, delta 2
        { id: 'c', name: '振林家具二店' }, // len 6, delta 2 (after b)
        { id: 'd', name: '振林家具店' }, // len 5, delta 1
      ],
      ['振林家具'],
    );
    expect(subRanked.map((x) => x.id)).toEqual(['d', 'b', 'c', 'a']);
    expect(subRanked.every((x) => x.matchRank === 1)).toBe(true);
  });

  it('auto-discovers Qianchuan aavid via live_base_info nickname + user-list + init and fetches metrics in the same refresh cycle', async () => {
    const ANCHOR_ID = '2309439268861085';
    const OTHER_AAVID = '1700000000000001';
    // Even if liveControl already populated a broadcast roomTitle different from shop nickname,
    // live_base_info nickname must still be used to rank candidates accurately.
    aggregator.ingestLiveControl(ROOM_ID, null, [], '轻奢衣帽架专场特惠');

    const callLog: string[] = [];
    let liveBaseResolved = false;
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      callLog.push(url);
      if (url.includes('live_base_info')) {
        await new Promise((r) => setTimeout(r, 10));
        liveBaseResolved = true;
        return new Response(
          JSON.stringify({
            st: 0,
            data: {
              live_status: 2,
              nickname: '振林家具旗舰店',
              live_start_time: '2026-12-29 10:00:00',
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('blend_trend_v3')) {
        return new Response(
          JSON.stringify({
            st: 0,
            data: {
              intervals: [1735376400],
              trends: { online_user_cnt: [42], new_pay_amt: [80000] },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/ad/api/v1/account/user-list')) {
        expect(liveBaseResolved).toBe(true);
        expect(init?.credentials).toBe('include');
        expect(init?.cache).toBe('no-store');
        return new Response(
          JSON.stringify({
            status_code: 0,
            message: 'success',
            data: {
              userAccountInfos: [
                { id: OTHER_AAVID, clueRole: 100, name: '其他家具店', qcVersion: 'Prof' },
                { id: AAVID, clueRole: 100, name: '振林家具旗舰店', qcVersion: 'Prof' },
              ],
            },
          }),
          { status: 200 },
        );
      }
      const parsedUrl = new URL(url);
      const reqFrom = parsedUrl.searchParams.get('reqFrom') || '';
      const reqAavid = parsedUrl.searchParams.get('aavid') || '';
      if (reqFrom === 'init') {
        // Exact-matched candidate AAVID must be probed first
        expect(reqAavid).toBe(AAVID);
        return new Response(
          JSON.stringify({
            status_code: 0,
            data: {
              StatsData: {
                Rows: [
                  {
                    Dimensions: {
                      room_with_anchor_id: { Value: ANCHOR_ID },
                      room_status: { Value: '2', ValueStr: '直播中' },
                    },
                  },
                ],
              },
            },
          }),
          { status: 200 },
        );
      }
      if (reqFrom === 'commonMetricCard') {
        expect(reqAavid).toBe(AAVID);
        return new Response(
          JSON.stringify({
            status_code: 0,
            data: {
              StatsData: {
                Totals: {
                  total_live_pay_ucount_for_roi2: { Value: 19 },
                  total_live_pay_order_gpm_realtime_for_roi2: { Value: 512.4 },
                  stat_cost_for_overall_roi2: { Value: 2450.5 },
                  total_prepay_and_pay_settle_realtime_overall_roi2_1h: { Value: 6.75 },
                },
              },
            },
          }),
          { status: 200 },
        );
      }
      if (reqFrom === 'sourceChannel') {
        return new Response(
          JSON.stringify({
            status_code: 0,
            data: {
              StatsData: {
                Rows: [
                  {
                    Dimensions: {
                      combined_first_compass_entrance_code: { Value: '7', ValueStr: '千川付费' },
                    },
                    Metrics: {
                      total_live_watch_cnt_for_roi2: { Value: 900 },
                      total_live_pay_amt_for_roi2: { Value: 18000 },
                    },
                  },
                ],
              },
            },
          }),
          { status: 200 },
        );
      }
      if (reqFrom === 'funnelModule') {
        return new Response(
          JSON.stringify({
            status_code: 0,
            data: {
              StatsData: {
                Totals: {
                  live_show_count_for_roi2: { Value: 25000 },
                  live_watch_count_for_roi2: { Value: 2100 },
                  total_pay_order_count_for_roi2: { Value: 20 },
                },
              },
            },
          }),
          { status: 200 },
        );
      }
      if (reqFrom === 'totalTrend') {
        return new Response(
          JSON.stringify({
            status_code: 0,
            data: {
              StatsData: {
                Rows: [
                  {
                    Dimensions: {
                      stat_time_5_minute: { Value: '2026-12-29 10:15:00' },
                    },
                    Metrics: {
                      total_order_settle_amount_realtime_for_roi2_1h: { Value: 15000 },
                      real_total_prepay_and_pay_settle_realtime_overall_roi2_1h: { Value: 6.75 },
                    },
                  },
                ],
              },
            },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ status_code: 0, data: {} }), { status: 200 });
    }) as unknown as typeof fetch;

    const snap = await aggregator.refreshDirectTier2(ROOM_ID, undefined, mockFetch);
    expect(snap).not.toBeNull();
    expect(snap?.lastError).toBeUndefined();
    expect(snap?.detectedQianchuanAavid).toBe(AAVID);
    expect(snap?.sources.qianchuanConnected).toBe(true);
    expect(snap?.metrics.pay_users).toBe(19);
    expect(snap?.metrics.gpm).toBe(512.4);
    expect(snap?.metrics.qc_cost).toBe(2450.5);
    expect(snap?.metrics.qc_roi_1h).toBe(6.75);
    expect(snap?.channelSource).toBe('qianchuan_primary');
    expect(snap?.qianchuanTrend).toHaveLength(1);
    expect(callLog.filter((u) => u.includes('reqFrom=init'))).toHaveLength(1);
    expect(callLog.filter((u) => u.includes('account/user-list'))).toHaveLength(1);
  });

  it('rediscovers Store B aavid when cached detectedQianchuanAavid belongs to Store A (multi-store switch fallback)', async () => {
    const AAVID_A = '1711111111111111';
    const AAVID_B = '1722222222222222';
    const ROOM_B = '7724153917747098888';
    const ANCHOR_B = '9988776655443322';

    // Cached detectedQianchuanAavid points to Store A
    aggregator.setDetectedQianchuanAavid(AAVID_A);

    const seenStatAavids: Array<{ reqFrom: string; aavid: string }> = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('live_base_info')) {
        return new Response(
          JSON.stringify({ st: 0, data: { live_status: 2, nickname: '轻奢家居二号店' } }),
          { status: 200 },
        );
      }
      if (url.includes('blend_trend_v3')) {
        return new Response(JSON.stringify({ st: 0, data: { trends: [] } }), { status: 200 });
      }
      if (url.includes('/ad/api/v1/account/user-list')) {
        return new Response(
          JSON.stringify({
            status_code: 0,
            data: {
              userAccountInfos: [
                { id: AAVID_A, name: '振林家具旗舰店' },
                { id: AAVID_B, name: '轻奢家居二号店' },
              ],
            },
          }),
          { status: 200 },
        );
      }
      const parsedUrl = new URL(url);
      const reqFrom = parsedUrl.searchParams.get('reqFrom') || '';
      const reqAavid = parsedUrl.searchParams.get('aavid') || '';
      seenStatAavids.push({ reqFrom, aavid: reqAavid });
      if (reqFrom === 'init') {
        if (reqAavid === AAVID_A) {
          // Store A does not own ROOM_B -> empty rows
          return new Response(
            JSON.stringify({ status_code: 0, data: { StatsData: { Rows: [] } } }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            status_code: 0,
            data: {
              StatsData: {
                Rows: [
                  {
                    Dimensions: {
                      room_with_anchor_id: { Value: ANCHOR_B },
                      room_status: { Value: '2', ValueStr: '直播中' },
                    },
                  },
                ],
              },
            },
          }),
          { status: 200 },
        );
      }
      if (reqFrom === 'commonMetricCard') {
        return new Response(
          JSON.stringify({
            status_code: 0,
            data: {
              StatsData: {
                Totals: {
                  stat_cost_for_overall_roi2: { Value: 3320 },
                  total_prepay_and_pay_settle_realtime_overall_roi2_1h: { Value: 5.4 },
                },
              },
            },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ status_code: 0, data: {} }), { status: 200 });
    }) as unknown as typeof fetch;

    const snap = await aggregator.refreshDirectTier2(ROOM_B, undefined, mockFetch, 8_000, {
      preferredNames: ['轻奢家居二号店'],
    });
    expect(snap).not.toBeNull();
    expect(snap?.detectedQianchuanAavid).toBe(AAVID_B);
    expect(snap?.metrics.qc_cost).toBe(3320);
    expect(snap?.metrics.qc_roi_1h).toBe(5.4);
    expect(snap?.sources.qianchuanConnected).toBe(true);
    // Downstream metric queries must run against rediscovered AAVID_B
    const cardCall = seenStatAavids.find((c) => c.reqFrom === 'commonMetricCard');
    expect(cardCall?.aavid).toBe(AAVID_B);
  });

  it('cools down failed user-list discovery for 60s, honors forceDiscoverAavid, keeps Compass clean, and hardens hasCompletedTier2Sync', async () => {
    // 1. Compass-only onlineTrend ingestion before any Qianchuan refresh attempt -> hasCompletedTier2Sync MUST stay false
    aggregator.ingestCompassPayload(ROOM_ID, {
      kind: 'blend_trend_v3',
      roomId: ROOM_ID,
      data: {
        st: 0,
        data: {
          intervals: [1735376400],
          trends: { online_user_cnt: [25] },
        },
      },
    });
    expect(aggregator.hasCompletedTier2Sync(ROOM_ID)).toBe(false);

    let userListCalls = 0;
    const unauthFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('live_base_info')) {
        return new Response(JSON.stringify({ st: 0, data: { live_status: 2 } }), { status: 200 });
      }
      if (url.includes('blend_trend_v3')) {
        return new Response(
          JSON.stringify({
            st: 0,
            data: {
              intervals: [1735376400, 1735376460],
              trends: { online_user_cnt: [25, 38] },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/ad/api/v1/account/user-list')) {
        userListCalls += 1;
        return new Response(JSON.stringify({ status_code: 40001, message: 'not logged in' }), {
          status: 200,
        });
      }
      return new Response('unexpected', { status: 500 });
    }) as unknown as typeof fetch;

    // First refresh attempts user-list (fails unauth), Compass onlineTrend succeeds cleanly with no noisy lastError
    const first = await aggregator.refreshDirectTier2(ROOM_ID, undefined, unauthFetch);
    expect(first).not.toBeNull();
    expect(first?.onlineTrend).toHaveLength(2);
    expect(first?.lastError).toBeUndefined();
    expect(userListCalls).toBe(1);
    // Now that Qianchuan was attempted and Compass onlineTrend is populated, Tier-2 sync is considered completed
    expect(aggregator.hasCompletedTier2Sync(ROOM_ID)).toBe(true);

    // Second refresh within 60s must NOT spam user-list
    const second = await aggregator.refreshDirectTier2(ROOM_ID, undefined, unauthFetch);
    expect(second?.lastError).toBeUndefined();
    expect(userListCalls).toBe(1);

    // Explicit forceDiscoverAavid: true bypasses the 60s cooldown
    const forced = await aggregator.refreshDirectTier2(ROOM_ID, undefined, unauthFetch, 8_000, {
      forceDiscoverAavid: true,
    });
    expect(forced?.lastError).toBeUndefined();
    expect(userListCalls).toBe(2);
  });

  it('ensureLiveDataDnrRules runs before first fetch in refreshDirectTier2, deduplicates concurrent calls, and retries after errors', async () => {
    const events: string[] = [];
    let shouldFail = true;
    const updateSessionRules = vi.fn(async () => {
      events.push('dnr:start');
      await new Promise((r) => setTimeout(r, 15));
      if (shouldFail) {
        events.push('dnr:fail');
        throw new Error('DNR temporarily unavailable');
      }
      events.push('dnr:ok');
    });

    const prevChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      tabs: { TAB_ID_NONE: -1 },
      declarativeNetRequest: {
        RuleActionType: { MODIFY_HEADERS: 'modifyHeaders' },
        HeaderOperation: { SET: 'set', REMOVE: 'remove' },
        ResourceType: { XMLHTTPREQUEST: 'xmlhttprequest', OTHER: 'other' },
        updateSessionRules,
      },
    };

    try {
      const agg = new LiveDataAggregator();
      // 1. Concurrent calls while failing: deduplicated to 1 call, both reject, state stays unsynced
      const [r1, r2] = await Promise.allSettled([
        agg.ensureLiveDataDnrRules(),
        agg.ensureLiveDataDnrRules(),
      ]);
      expect(r1.status).toBe('rejected');
      expect(r2.status).toBe('rejected');
      expect(updateSessionRules).toHaveBeenCalledTimes(1);

      // 2. Subsequent refreshDirectTier2 retries DNR and awaits completion BEFORE first fetch
      shouldFail = false;
      events.length = 0;
      const orderedFetch = vi.fn(async (input: RequestInfo | URL) => {
        events.push(`fetch:${String(input)}`);
        if (String(input).includes('live_base_info')) {
          return new Response(JSON.stringify({ st: 0, data: { live_status: 2 } }), { status: 200 });
        }
        return new Response(JSON.stringify({ st: 0, data: {} }), { status: 200 });
      }) as unknown as typeof fetch;

      await agg.refreshDirectTier2(ROOM_ID, undefined, orderedFetch);
      expect(updateSessionRules).toHaveBeenCalledTimes(2);
      expect(events[0]).toBe('dnr:start');
      expect(events[1]).toBe('dnr:ok');
      expect(events[2]).toMatch(/^fetch:/);

      // 3. Once synced, subsequent ensureLiveDataDnrRules() calls are no-ops
      await Promise.all([agg.ensureLiveDataDnrRules(), agg.ensureLiveDataDnrRules()]);
      expect(updateSessionRules).toHaveBeenCalledTimes(2);
    } finally {
      (globalThis as { chrome?: unknown }).chrome = prevChrome;
    }
  });

  it('discoverQianchuanAavid deduplicates concurrent calls, handles fallback rules when init returns no rows, and enforces room cooldown', async () => {
    // 1. Concurrent calls deduplicate and fallback to single account when init has no rows yet
    let resolveList!: () => void;
    const gate = new Promise<void>((r) => {
      resolveList = r;
    });
    let listCalls = 0;
    const singleAccountFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/account/user-list')) {
        listCalls += 1;
        await gate;
        return new Response(
          JSON.stringify({
            status_code: 0,
            data: { userAccountInfos: [{ id: 1737597317264398, name: '唯一账号' }] },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ status_code: 0, data: { StatsData: { Rows: [] } } }), {
        status: 200,
      });
    }) as unknown as typeof fetch;

    const p1 = aggregator.discoverQianchuanAavid(ROOM_ID, [], singleAccountFetch);
    const p2 = aggregator.discoverQianchuanAavid(ROOM_ID, [], singleAccountFetch);
    expect(p1).toBe(p2);
    resolveList();
    expect(await p1).toBe('1737597317264398');
    expect(listCalls).toBe(1);
    expect(aggregator.getDetectedQianchuanInfo().aavid).toBe('1737597317264398');

    // 2. Multiple unmatched accounts with empty init rows -> returns undefined & sets room cooldown; force bypasses cooldown
    const agg2 = new LiveDataAggregator();
    let multiListCalls = 0;
    const multiUnmatchedFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/account/user-list')) {
        multiListCalls += 1;
        return new Response(
          JSON.stringify({
            status_code: 0,
            data: {
              userAccountInfos: [
                { id: '1001', name: '店铺甲' },
                { id: '1002', name: '店铺乙' },
              ],
            },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ status_code: 0, data: { StatsData: { Rows: [] } } }), {
        status: 200,
      });
    }) as unknown as typeof fetch;

    expect(await agg2.discoverQianchuanAavid(ROOM_ID, ['完全不匹配'], multiUnmatchedFetch)).toBeUndefined();
    expect(multiListCalls).toBe(1);
    // Within cooldown -> skipped
    expect(await agg2.discoverQianchuanAavid(ROOM_ID, ['完全不匹配'], multiUnmatchedFetch)).toBeUndefined();
    expect(multiListCalls).toBe(1);
    // force=true with matching preferredName -> bypasses cooldown and falls back to matchRank <= 1 candidate
    expect(
      await agg2.discoverQianchuanAavid(ROOM_ID, ['店铺乙'], multiUnmatchedFetch, 8_000, true),
    ).toBe('1002');
    expect(multiListCalls).toBe(2);
  });

  it('parses live Compass flow_distribution payload (natural_data, pay_data, sub_flow, sub_channel, unit=nan, id collisions)', () => {
    const livePayload = {
      data: {
        ad_roi_info: { start_time: 1798506230, version: 2 },
        natural_data: [
          {
            channel_name: '直播推荐',
            gpm: { unit: 'price', value: 0 },
            pay_amt: { unit: 'price', value: 0 },
            pay_ratio: { unit: 'ratio', value: 0 },
            sub_flow: [
              {
                channel_name: '推荐feed',
                gpm: { unit: 'nan', value: 0 },
                pay_amt: { unit: 'nan', value: 0 },
                pay_ratio: { unit: 'nan', value: 0 },
                watch_ratio: { unit: 'ratio', value: 0.2403 },
              },
              {
                channel_name: '直播广场',
                gpm: { unit: 'nan', value: 0 },
                pay_amt: { unit: 'nan', value: 0 },
                pay_ratio: { unit: 'nan', value: 0 },
                watch_ratio: { unit: 'ratio', value: 0.0081 },
              },
              {
                channel_name: '其他推荐场景',
                gpm: { unit: 'nan', value: 0 },
                pay_amt: { unit: 'nan', value: 0 },
                pay_ratio: { unit: 'nan', value: 0 },
                watch_ratio: { unit: 'ratio', value: 0.0016 },
              },
              {
                channel_name: '同城',
                gpm: { unit: 'nan', value: 0 },
                pay_amt: { unit: 'nan', value: 0 },
                pay_ratio: { unit: 'nan', value: 0 },
                watch_ratio: { unit: 'nan', value: 0 },
              },
            ],
            watch_ratio: { unit: 'ratio', value: 0.25 },
          },
          {
            channel_name: '抖音商城推荐',
            gpm: { unit: 'price', value: 21900000 },
            pay_amt: { unit: 'price', value: 919800 },
            pay_ratio: { unit: 'ratio', value: 0.7861 },
            watch_ratio: { unit: 'ratio', value: 0.0682 },
          },
        ],
        pay_data: [],
        pie_chart: [],
      },
      msg: '',
      st: 0,
    };

    const snap = aggregator.ingestCompassPayload(ROOM_ID, {
      kind: 'traffic_channels',
      source: 'api',
      url: `https://compass.jinritemai.com/compass_api/content_live/shop/live_screen/flow_distribution?room_id=${ROOM_ID}`,
      roomId: ROOM_ID,
      data: livePayload,
    });

    expect(snap.channelSource).toBe('compass_full');
    expect(snap.trafficChannels).toHaveLength(2);
    expect(snap.trafficChannels[0]).toMatchObject({
      id: '直播推荐',
      name: '直播推荐',
      trafficRatioPct: 25,
      gmvRatioPct: 0,
      gmvYuan: 0,
    });
    expect(snap.trafficChannels[0].children).toHaveLength(4);
    expect(snap.trafficChannels[0].children).toEqual([
      expect.objectContaining({
        name: '推荐feed',
        trafficRatioPct: 24.03,
        gmvRatioPct: 0,
        gmvYuan: 0,
      }),
      expect.objectContaining({
        name: '直播广场',
        trafficRatioPct: 0.81,
        gmvRatioPct: 0,
        gmvYuan: 0,
      }),
      expect.objectContaining({
        name: '其他推荐场景',
        trafficRatioPct: 0.16,
        gmvRatioPct: 0,
        gmvYuan: 0,
      }),
      expect.objectContaining({
        name: '同城',
        trafficRatioPct: 0,
        gmvRatioPct: 0,
        gmvYuan: 0,
      }),
    ]);
    expect(snap.trafficChannels[1]).toMatchObject({
      id: '抖音商城推荐',
      name: '抖音商城推荐',
      trafficRatioPct: 6.82,
      gmvRatioPct: 78.61,
      gmvYuan: 9198,
    });

    // Non-empty pay_data with both colliding and non-colliding channel names, sub_channel, and duplicate IDs
    const combinedChannels = aggregator.parseCompassTrafficChannels({
      st: 0,
      msg: '',
      data: {
        natural_data: [
          {
            channel_name: '直播推荐',
            pay_amt: { unit: 'price', value: 100000 },
            pay_ratio: { unit: 'ratio', value: 0.2 },
            watch_ratio: { unit: 'ratio', value: 0.3 },
          },
          {
            channel_name: '短视频',
            pay_amt: { unit: 'price', value: 50000 },
            pay_ratio: { unit: 'ratio', value: 0.1 },
            watch_ratio: { unit: 'ratio', value: 0.15 },
          },
          {
            channel_name: '短视频',
            pay_amt: { unit: 'price', value: 25000 },
            pay_ratio: { unit: 'ratio', value: 0.05 },
            watch_ratio: { unit: 'ratio', value: 0.05 },
          },
        ],
        pay_data: [
          {
            channel_name: '直播推荐',
            pay_amt: { unit: 'price', value: 300000 },
            pay_ratio: { unit: 'ratio', value: 0.45 },
            watch_ratio: { unit: 'ratio', value: 0.35 },
            sub_channel: [
              {
                channel_name: '千川直投',
                pay_amt: { unit: 'price', value: 300000 },
                pay_ratio: { unit: 'ratio', value: 0.45 },
                watch_ratio: { unit: 'ratio', value: 0.35 },
              },
            ],
          },
          {
            channel_name: '千川推广',
            pay_amt: { unit: 'price', value: 200000 },
            pay_ratio: { unit: 'ratio', value: 0.2 },
            watch_ratio: { unit: 'ratio', value: 0.15 },
          },
        ],
      },
    });

    expect(combinedChannels).toHaveLength(5);
    expect(combinedChannels.map((c) => c.name)).toEqual([
      '直播推荐',
      '短视频',
      '短视频',
      '直播推荐（付费）',
      '千川推广',
    ]);
    expect(new Set(combinedChannels.map((c) => c.id)).size).toBe(5);
    expect(combinedChannels[3]).toMatchObject({
      id: 'pay_直播推荐',
      name: '直播推荐（付费）',
      gmvYuan: 3000,
      gmvRatioPct: 45,
      trafficRatioPct: 35,
    });
    expect(combinedChannels[3].children).toHaveLength(1);
    expect(combinedChannels[3].children?.[0]).toMatchObject({
      name: '千川直投',
      gmvYuan: 3000,
      gmvRatioPct: 45,
      trafficRatioPct: 35,
    });
    expect(combinedChannels[4]).toMatchObject({
      id: '千川推广',
      name: '千川推广',
      gmvYuan: 2000,
      gmvRatioPct: 20,
      trafficRatioPct: 15,
    });
  });

  it('refreshDirectTier2 auto-fetches flow_distribution without a Compass tab and upgrades to compass_full with children', async () => {
    const seenFlowInit: Array<{ url: string; init?: RequestInit }> = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('live_base_info')) {
        return new Response(JSON.stringify({ st: 0, data: { live_status: 2 } }), { status: 200 });
      }
      if (url.includes('blend_trend_v3')) {
        return new Response(JSON.stringify({ st: 0, data: { trends: [] } }), { status: 200 });
      }
      if (url.includes('/compass_api/content_live/shop/live_screen/flow_distribution')) {
        seenFlowInit.push({ url, init });
        return new Response(
          JSON.stringify({
            st: 0,
            msg: '',
            data: {
              natural_data: [
                {
                  channel_name: '直播推荐',
                  pay_amt: { unit: 'price', value: 0 },
                  pay_ratio: { unit: 'ratio', value: 0 },
                  watch_ratio: { unit: 'ratio', value: 0.25 },
                  sub_flow: [
                    {
                      channel_name: '推荐feed',
                      pay_amt: { unit: 'nan', value: 0 },
                      pay_ratio: { unit: 'nan', value: 0 },
                      watch_ratio: { unit: 'ratio', value: 0.2403 },
                    },
                    {
                      channel_name: '直播广场',
                      pay_amt: { unit: 'nan', value: 0 },
                      pay_ratio: { unit: 'nan', value: 0 },
                      watch_ratio: { unit: 'ratio', value: 0.0081 },
                    },
                  ],
                },
                {
                  channel_name: '抖音商城推荐',
                  pay_amt: { unit: 'price', value: 919800 },
                  pay_ratio: { unit: 'ratio', value: 0.7861 },
                  watch_ratio: { unit: 'ratio', value: 0.0682 },
                },
              ],
              pay_data: [],
            },
          }),
          { status: 200 },
        );
      }
      const reqFrom = new URL(url).searchParams.get('reqFrom') || '';
      if (reqFrom === 'sourceChannel') {
        return new Response(
          JSON.stringify({
            status_code: 0,
            data: {
              StatsData: {
                Rows: [
                  {
                    Dimensions: {
                      combined_first_compass_entrance_code: { Value: '1', ValueStr: '直播推荐' },
                    },
                    Metrics: {
                      total_live_watch_cnt_for_roi2: { Value: 500 },
                      total_live_pay_amt_for_roi2: { Value: 3000 },
                    },
                  },
                ],
              },
            },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ status_code: 0, data: {} }), { status: 200 });
    }) as unknown as typeof fetch;

    const snap = await aggregator.refreshDirectTier2(ROOM_ID, AAVID, mockFetch);
    expect(snap).not.toBeNull();
    expect(seenFlowInit).toHaveLength(1);
    expect(seenFlowInit[0].url).toBe(
      `https://compass.jinritemai.com/compass_api/content_live/shop/live_screen/flow_distribution?room_id=${ROOM_ID}`,
    );
    expect(seenFlowInit[0].init?.credentials).toBe('include');
    expect(seenFlowInit[0].init?.cache).toBe('no-store');
    expect(seenFlowInit[0].init?.signal).toBeInstanceOf(AbortSignal);

    expect(snap?.sources.compassTabOpen).toBe(false);
    expect(snap?.channelSource).toBe('compass_full');
    expect(snap?.lastError).toBeUndefined();
    expect(aggregator.hasApiCompassChannels(ROOM_ID)).toBe(true);
    expect(snap?.trafficChannels).toHaveLength(2);
    expect(snap?.trafficChannels[0].name).toBe('直播推荐');
    expect(snap?.trafficChannels[0].children?.map((c) => [c.name, c.trafficRatioPct])).toEqual([
      ['推荐feed', 24.03],
      ['直播广场', 0.81],
    ]);
    expect(snap?.trafficChannels[1]).toMatchObject({
      name: '抖音商城推荐',
      gmvYuan: 9198,
      gmvRatioPct: 78.61,
      trafficRatioPct: 6.82,
    });
  });

  it('refreshDirectTier2 silently falls back to Qianchuan primary channels when flow_distribution fails with st=11001, HTTP error, or network error', async () => {
    const makeFallbackFetch = (
      mode: 'st_11001' | 'http_500' | 'network_err',
      onFlowCalled: () => void,
    ): typeof fetch =>
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('live_base_info')) {
          return new Response(JSON.stringify({ st: 0, data: { live_status: 2 } }), { status: 200 });
        }
        if (url.includes('blend_trend_v3')) {
          return new Response(JSON.stringify({ st: 0, data: { trends: [] } }), { status: 200 });
        }
        if (url.includes('flow_distribution')) {
          onFlowCalled();
          if (mode === 'st_11001') {
            return new Response(JSON.stringify({ st: 11001, msg: 'signature required' }), {
              status: 200,
            });
          }
          if (mode === 'http_500') {
            return new Response('Internal Server Error', { status: 500 });
          }
          throw new Error('network timeout');
        }
        const reqFrom = new URL(url).searchParams.get('reqFrom') || '';
        if (reqFrom === 'sourceChannel') {
          return new Response(
            JSON.stringify({
              status_code: 0,
              data: {
                StatsData: {
                  Rows: [
                    {
                      Dimensions: {
                        combined_first_compass_entrance_code: { Value: '1', ValueStr: '直播推荐' },
                      },
                      Metrics: {
                        total_live_watch_cnt_for_roi2: { Value: 700 },
                        total_live_pay_amt_for_roi2: { Value: 12000 },
                      },
                    },
                  ],
                },
              },
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ status_code: 0, data: {} }), { status: 200 });
      }) as unknown as typeof fetch;

    for (const mode of ['st_11001', 'http_500', 'network_err'] as const) {
      let flowCalled = false;
      const agg = new LiveDataAggregator();
      const snap = await agg.refreshDirectTier2(
        ROOM_ID,
        AAVID,
        makeFallbackFetch(mode, () => {
          flowCalled = true;
        }),
      );
      expect(flowCalled).toBe(true);
      expect(snap).not.toBeNull();
      expect(snap?.channelSource).toBe('qianchuan_primary');
      expect(snap?.trafficChannels).toHaveLength(1);
      expect(snap?.trafficChannels[0]).toMatchObject({
        name: '直播推荐',
        gmvYuan: 12000,
      });
      expect(snap?.lastError).toBeUndefined();
      expect(agg.hasApiCompassChannels(ROOM_ID)).toBe(false);
    }
  });

  it('classifies flow_distribution as traffic_channels, ignores flow_trend, and includes flowDistributionUrl in buildCompassRefreshUrls', () => {
    expect(
      classifyCompassUrl(
        `https://compass.jinritemai.com/compass_api/content_live/shop/live_screen/flow_distribution?room_id=${ROOM_ID}`,
      ),
    ).toBe('traffic_channels');
    expect(
      classifyCompassUrl(
        `https://compass.jinritemai.com/compass_api/content_live/shop/live_screen/flow_trend?room_id=${ROOM_ID}`,
      ),
    ).toBeNull();
    expect(
      classifyCompassUrl(
        `https://compass.jinritemai.com/compass_api/shop/live/live_screen/flow_trend_v2?room_id=${ROOM_ID}`,
      ),
    ).toBeNull();

    const urls = buildCompassRefreshUrls(ROOM_ID);
    expect(urls.flowDistributionUrl).toBe(
      `/compass_api/content_live/shop/live_screen/flow_distribution?room_id=${ROOM_ID}`,
    );
  });

  it('derives live whole-room pay_users/watch_count/pay_orders from Live Control and prevents frozen Qianchuan ROI2 from overriding them', () => {
    const tNoon = Date.now() - 60_000;

    // Noon: Qianchuan ROI2 was active, then paused and froze at 412 watch / 0.73% / 4 orders / 3 est pay_users / 7500 GMV
    const afterFrozenQc = aggregator.ingestQianchuanPayload(ROOM_ID, {
      reqFrom: 'commonMetricCard',
      aavid: AAVID,
      roomId: ROOM_ID,
      capturedAt: tNoon,
      data: {
        status_code: 0,
        data: {
          StatsData: {
            Totals: {
              total_pay_order_gmv_realtime_for_roi2: { Value: 7500 },
              total_pay_order_count_realtime_for_roi2: { Value: 4 },
              live_watch_ucount_for_roi2: { Value: 412 },
              live_watch_to_pay_rate_for_roi2: { Value: 0.73 },
              room_pack_online_user_count: { Value: 18 },
              stat_cost_for_overall_roi2: { Value: 620.5 },
            },
          },
        },
      },
    });
    expect(afterFrozenQc.metrics.pay_users).toBe(3);
    expect(afterFrozenQc.sources.payUsersSource).toBe('qianchuan_est');
    expect(afterFrozenQc.metrics.pay_orders).toBe(4);
    expect(afterFrozenQc.metrics.watch_count).toBe(412);
    expect(afterFrozenQc.metrics.watch_pay_rate).toBe(0.73);

    // 19:36 broadcast: Live Control updates with real whole-room cumulative metrics
    const afterLiveControl = aggregator.ingestLiveControl(
      ROOM_ID,
      {
        timestamp: tNoon + 60_000,
        granularity: 'cumulative',
        liveStatus: '直播中',
        cumulativeGmvYuan: 39800,
        productTotalGmvYuan: 39790.9,
        productTotalOrders: 22,
        onlineUserCount: 64,
        watchPayRatePct: 1.06,
        uvValueYuan: 30.26,
        newFansCount: 95,
        avgWatchDurationSec: 142,
      },
      [],
      '轻奢家具专场',
    );
    expect(afterLiveControl.metrics.pay_users).toBe(14);
    expect(afterLiveControl.sources.payUsersSource).toBe('live_control_est');
    expect(afterLiveControl.metrics.pay_orders).toBe(22);
    expect(afterLiveControl.metrics.watch_count).toBe(1315);
    expect(afterLiveControl.metrics.watch_pay_rate).toBe(1.06);
    expect(afterLiveControl.metrics.gmv).toBe(39800);
    expect(afterLiveControl.metrics.online_users).toBe(64);
    expect(afterLiveControl.metrics.qc_cost).toBe(620.5);
    expect(afterLiveControl.metrics.avg_order_value).toBe(2842.86);

    // Even if Qianchuan polls again with the same frozen ROI2 numbers, whole-room live metrics must stay unfrozen
    const afterStaleQcPoll = aggregator.ingestQianchuanPayload(ROOM_ID, {
      reqFrom: 'funnelModule',
      aavid: AAVID,
      roomId: ROOM_ID,
      capturedAt: tNoon + 70_000,
      data: {
        status_code: 0,
        data: {
          StatsData: {
            Totals: {
              live_show_count_for_roi2: { Value: 6000 },
              live_watch_count_for_roi2: { Value: 412 },
              total_pay_order_count_for_roi2: { Value: 4 },
            },
          },
        },
      },
    });
    expect(afterStaleQcPoll.metrics.pay_users).toBe(14);
    expect(afterStaleQcPoll.sources.payUsersSource).toBe('live_control_est');
    expect(afterStaleQcPoll.metrics.pay_orders).toBe(22);
    expect(afterStaleQcPoll.metrics.watch_count).toBe(1315);
    expect(afterStaleQcPoll.metrics.watch_pay_rate).toBe(1.06);
    expect(afterStaleQcPoll.metrics.gmv).toBe(39800);

    // Subsequent Live Control growth continues updating dynamically
    const afterGrowth = aggregator.ingestLiveControl(
      ROOM_ID,
      {
        timestamp: tNoon + 120_000,
        granularity: 'cumulative',
        liveStatus: '直播中',
        cumulativeGmvYuan: 52000,
        productTotalOrders: 30,
        onlineUserCount: 78,
        watchPayRatePct: 1.1,
        uvValueYuan: 26,
        newFansCount: 120,
        avgWatchDurationSec: 150,
      },
      [],
    );
    expect(afterGrowth.metrics.gmv).toBe(52000);
    expect(afterGrowth.metrics.watch_count).toBe(2000);
    expect(afterGrowth.metrics.pay_users).toBe(22);
    expect(afterGrowth.sources.payUsersSource).toBe('live_control_est');
    expect(afterGrowth.metrics.pay_orders).toBe(30);
    expect(afterGrowth.metrics.watch_pay_rate).toBe(1.1);
  });

  it('guards cumulative Live Control metrics against 1m/5m granularity snapshots while updating online_users', () => {
    const base = aggregator.ingestLiveControl(
      ROOM_ID,
      {
        timestamp: 1000,
        granularity: 'cumulative',
        liveStatus: '直播中',
        cumulativeGmvYuan: 39800,
        productTotalGmvYuan: 39790.9,
        productTotalOrders: 22,
        onlineUserCount: 50,
        watchPayRatePct: 1.06,
        uvValueYuan: 30.26,
        newFansCount: 80,
        avgWatchDurationSec: 130,
      },
      [],
    );
    expect(base.metrics.gmv).toBe(39800);
    expect(base.metrics.watch_count).toBe(1315);
    expect(base.metrics.pay_users).toBe(14);
    expect(base.metrics.online_users).toBe(50);

    // Temporary 1m snapshot must NOT overwrite cumulative gmv/pay_users/watch_count/watch_pay_rate, but DOES update online_users
    const after1m = aggregator.ingestLiveControl(
      ROOM_ID,
      {
        timestamp: 2000,
        granularity: '1m',
        liveStatus: '直播中',
        cumulativeGmvYuan: 1200,
        onlineUserCount: 72,
        watchPayRatePct: 0.4,
        uvValueYuan: 4.5,
        newFansCount: 2,
        avgWatchDurationSec: 45,
      },
      [],
    );
    expect(after1m.metrics.gmv).toBe(39800);
    expect(after1m.metrics.watch_count).toBe(1315);
    expect(after1m.metrics.pay_users).toBe(14);
    expect(after1m.metrics.watch_pay_rate).toBe(1.06);
    expect(after1m.metrics.new_fans).toBe(80);
    expect(after1m.metrics.avg_watch_duration).toBe(130);
    expect(after1m.metrics.online_users).toBe(72);

    // Temporary 5m snapshot similarly preserves cumulative metrics while updating online_users and liveStatus
    const after5m = aggregator.ingestLiveControl(
      ROOM_ID,
      {
        timestamp: 3000,
        granularity: '5m',
        liveStatus: '直播中',
        cumulativeGmvYuan: 3600,
        onlineUserCount: 85,
        watchPayRatePct: 0.5,
        uvValueYuan: 6.0,
        newFansCount: 5,
        avgWatchDurationSec: 60,
      },
      [],
    );
    expect(after5m.metrics.gmv).toBe(39800);
    expect(after5m.metrics.watch_count).toBe(1315);
    expect(after5m.metrics.pay_users).toBe(14);
    expect(after5m.metrics.online_users).toBe(85);
  });

  it('upgrades payUsersSource from live_control_est to compass immediately on Compass core_data and handles products sum, clamps, and frozen qianchuan_exact', () => {
    // 1. Products array fallback for payOrderNum / payOrderGmvYuan + clamp & floor guards
    const fromProducts = aggregator.ingestLiveControl(
      ROOM_ID,
      {
        timestamp: 1000,
        granularity: 'cumulative',
        cumulativeGmvYuan: 40000,
        onlineUserCount: 40,
        watchPayRatePct: 1.06,
        uvValueYuan: 30.26,
        newFansCount: 10,
        avgWatchDurationSec: 100,
      },
      [
        {
          linkIndex: 1,
          linkNo: '1',
          productId: 'p1',
          title: '衣帽架A',
          thumbnailUrl: '',
          minPriceYuan: 1800,
          payOrderGmvYuan: 25000,
          payOrderNum: 12,
          updatedAt: 1000,
        },
        {
          linkIndex: 2,
          linkNo: '2',
          productId: 'p2',
          title: '衣帽架B',
          thumbnailUrl: '',
          minPriceYuan: 1500,
          payOrderGmvYuan: 14790.9,
          payOrderNum: 10,
          updatedAt: 1000,
        },
      ],
    );
    expect(fromProducts.metrics.pay_orders).toBe(22);
    expect(fromProducts.metrics.watch_count).toBe(1315);
    expect(fromProducts.metrics.pay_users).toBe(14);
    expect(fromProducts.sources.payUsersSource).toBe('live_control_est');

    // 2. Frozen qianchuan_exact (smaller than Live Control) must NOT override growing live_control_est
    const afterFrozenQcExact = aggregator.ingestQianchuanPayload(ROOM_ID, {
      reqFrom: 'commonMetricCard',
      aavid: AAVID,
      roomId: ROOM_ID,
      data: {
        status_code: 0,
        data: {
          StatsData: {
            Totals: {
              live_pay_ucount_for_roi2: { Value: 4 },
            },
          },
        },
      },
    });
    expect(afterFrozenQcExact.metrics.pay_users).toBe(14);
    expect(afterFrozenQcExact.sources.payUsersSource).toBe('live_control_est');

    // 3. Active qianchuan_exact (>= Live Control) wins as qianchuan_exact
    const afterActiveQcExact = aggregator.ingestQianchuanPayload(ROOM_ID, {
      reqFrom: 'commonMetricCard',
      aavid: AAVID,
      roomId: ROOM_ID,
      data: {
        status_code: 0,
        data: {
          StatsData: {
            Totals: {
              live_pay_ucount_for_roi2: { Value: 15 },
            },
          },
        },
      },
    });
    expect(afterActiveQcExact.metrics.pay_users).toBe(15);
    expect(afterActiveQcExact.sources.payUsersSource).toBe('qianchuan_exact');

    // 4. Tier-3 Compass core_data with pay_ucnt: 14 immediately upgrades payUsersSource to 'compass' and overrides estimates
    const afterCompass = aggregator.ingestCompassPayload(
      ROOM_ID,
      {
        kind: 'core_data',
        roomId: ROOM_ID,
        data: {
          st: 0,
          data: {
            pay_amt_all: 3979090,
            core_data: [
              { index_name: 'pay_ucnt', value: { unit: 'count', value: 14 } },
              { index_name: 'watch_pay_ucnt_ratio', value: { unit: 'ratio', value: 0.0108 } },
            ],
          },
        },
      },
      55,
    );
    expect(afterCompass.metrics.pay_users).toBe(14);
    expect(afterCompass.sources.payUsersSource).toBe('compass');
    expect(afterCompass.metrics.watch_pay_rate).toBe(1.08);
    expect(afterCompass.metrics.gmv).toBe(39790.9);

    // 5. Edge clamps on a fresh room: floor to 1 when rate>0 & orders>0, clamp to pay_orders when derived > pay_orders, and >15% product GMV deviation falls back to cumulativeGmvYuan
    const edgeRoom = '7724153917747091111';
    const floorSnap = aggregator.ingestLiveControl(
      edgeRoom,
      {
        timestamp: 1000,
        granularity: 'cumulative',
        cumulativeGmvYuan: 500,
        productTotalOrders: 1,
        onlineUserCount: 5,
        watchPayRatePct: 0.2,
        uvValueYuan: 5, // watch=100, raw pay_users=0.2 -> rounds to 0, floored to 1
        newFansCount: 0,
        avgWatchDurationSec: 30,
      },
      [],
    );
    expect(floorSnap.metrics.pay_users).toBe(1);

    const clampSnap = aggregator.ingestLiveControl(
      edgeRoom,
      {
        timestamp: 2000,
        granularity: 'cumulative',
        cumulativeGmvYuan: 10000,
        productTotalGmvYuan: 1000, // >15% deviation from 10000 -> must fall back to 10000
        productTotalOrders: 3,
        onlineUserCount: 12,
        watchPayRatePct: 5,
        uvValueYuan: 10, // watch=1000, raw pay_users=50 -> clamped to pay_orders=3
        newFansCount: 0,
        avgWatchDurationSec: 30,
      },
      [],
    );
    expect(clampSnap.metrics.watch_count).toBe(1000);
    expect(clampSnap.metrics.pay_users).toBe(3);
  });

  it('derives user_pay_amt, watch_count, and gpm from real Compass flow_distribution (api only, no sub_flow double-count)', () => {
    const flowPayload2153 = {
      st: 0,
      msg: '',
      data: {
        natural_data: [
          {
            channel_name: '直播推荐',
            gpm: { unit: 'price', value: 1850000 }, // ¥18,500
            pay_amt: { unit: 'price', value: 2220000 }, // ¥22,200 -> PV = 1200
            pay_ratio: { unit: 'ratio', value: 0.4142 },
            watch_ratio: { unit: 'ratio', value: 0.5 },
            sub_flow: [
              {
                channel_name: '推荐feed',
                gpm: { unit: 'price', value: 1850000 },
                pay_amt: { unit: 'price', value: 2220000 },
                pay_ratio: { unit: 'ratio', value: 0.4142 },
                watch_ratio: { unit: 'ratio', value: 0.5 },
              },
            ],
          },
          {
            channel_name: '抖音商城推荐',
            gpm: { unit: 'price', value: 3140156 }, // ¥31,401.56
            pay_amt: { unit: 'price', value: 1884094 }, // ¥18,840.94 -> PV = 600
            pay_ratio: { unit: 'ratio', value: 0.3515 },
            watch_ratio: { unit: 'ratio', value: 0.25 },
          },
          {
            channel_name: '其他',
            gpm: { unit: 'nan', value: 0 },
            pay_amt: { unit: 'nan', value: 0 },
            pay_ratio: { unit: 'nan', value: 0 },
            watch_ratio: { unit: 'ratio', value: 0.1 },
          },
        ],
        pay_data: [
          {
            channel_name: '千川推广',
            gpm: { unit: 'price', value: 3489061 }, // ¥34,890.61
            pay_amt: { unit: 'price', value: 1256062 }, // ¥12,560.62 -> PV = 360
            pay_ratio: { unit: 'ratio', value: 0.2343 },
            watch_ratio: { unit: 'ratio', value: 0.15 },
          },
        ],
      },
    };

    // DOM source must NEVER produce compassFlowMetrics
    const domSnap = aggregator.ingestCompassPayload(ROOM_ID, {
      kind: 'traffic_channels',
      source: 'dom',
      roomId: ROOM_ID,
      data: flowPayload2153,
    });
    expect(domSnap.metrics.user_pay_amt).toBeUndefined();
    expect(domSnap.metrics.gpm).toBeUndefined();
    expect(domSnap.metrics.watch_count).toBeUndefined();

    // API source derives user_pay_amt, watch_count, and gpm accurately without double-counting sub_flow
    const apiSnap = aggregator.ingestCompassPayload(ROOM_ID, {
      kind: 'traffic_channels',
      source: 'api',
      roomId: ROOM_ID,
      data: flowPayload2153,
    });
    // sumChannelPv = 1200 + 600 + 360 = 2160, sumCoveredWatchRatio = 0.5 + 0.25 + 0.15 = 0.90
    // totalPv = round(2160 / 0.90) = 2400
    // totalPayAmt = 22200 + 18840.94 + 12560.62 = 53601.56
    // gpm = round2((53601.56 / 2400) * 1000) = 22333.98
    expect(apiSnap.metrics.user_pay_amt).toBe(53601.56);
    expect(apiSnap.metrics.watch_count).toBe(2400);
    expect(apiSnap.metrics.gpm).toBe(22333.98);

    // Watch ratio sum outside [0.85, 1.15] is ignored
    const partialFlow = aggregator.parseCompassFlowMetrics({
      st: 0,
      data: {
        natural_data: [
          {
            channel_name: '抖音商城推荐',
            gpm: { unit: 'price', value: 21900000 },
            pay_amt: { unit: 'price', value: 919800 },
            watch_ratio: { unit: 'ratio', value: 0.3 },
          },
        ],
        pay_data: [],
      },
    });
    expect(partialFlow).toEqual({});
  });

  it('prefers top-level real_pay_amt/pay_amt over pay_amt_all for official GMV and prevents extendedCoreUrl from clobbering user_pay_amt', () => {
    const urls = buildCompassRefreshUrls(ROOM_ID);

    // Primary core_data: official GMV 59435 (excludes abnormal trades 61521.08), user_pay_amt 53601.56
    const afterPrimary = aggregator.ingestCompassPayload(
      ROOM_ID,
      {
        kind: 'core_data',
        url: urls.coreUrl,
        roomId: ROOM_ID,
        data: {
          st: 0,
          data: {
            pay_amt: 5943500,
            real_pay_amt: 5943500,
            pay_amt_all: 6152108,
            core_data: [
              { index_name: 'pay_amt', value: { unit: 'price', value: 5360156 } },
              { index_name: 'pay_ucnt', value: { unit: 'count', value: 19 } },
              { index_name: 'gpm', value: { unit: 'price', value: 2233400 } },
              { index_name: 'watch_cnt_show_ratio', value: { unit: 'ratio', value: 0.052 } },
              { index_name: 'product_click_pay_ucnt_ratio', value: { unit: 'ratio', value: 0.04 } },
            ],
          },
        },
      },
      71,
    );
    expect(afterPrimary.metrics.gmv).toBe(59435);
    expect(afterPrimary.metrics.user_pay_amt).toBe(53601.56);

    // Extended core_data arrives WITHOUT pay_amt in core_data, WITH top-level pay_amt=5943500 & pay_amt_all=6152108
    const afterExtended = aggregator.ingestCompassPayload(
      ROOM_ID,
      {
        kind: 'core_data',
        url: urls.extendedCoreUrl,
        roomId: ROOM_ID,
        data: {
          st: 0,
          data: {
            pay_amt: 5943500,
            real_pay_amt: 5943500,
            pay_amt_all: 6152108,
            core_data: [
              { index_name: 'real_refund_amt', value: { unit: 'price', value: 320000 } },
              { index_name: 'real_refund_amt_ratio', value: { unit: 'ratio', value: 0.0538 } },
              { index_name: 'old_fans_pay_ucnt_ratio', value: { unit: 'ratio', value: 0.2105 } },
              { index_name: 'watch_ucnt', value: { unit: 'count', value: 1602 } },
              { index_name: 'live_show_cnt', value: { unit: 'count', value: 48000 } },
            ],
          },
        },
      },
      71,
    );

    // user_pay_amt MUST stay 53601.56 (NEVER clobbered to 59435!)
    expect(afterExtended.metrics.user_pay_amt).toBe(53601.56);
    expect(afterExtended.metrics.gmv).toBe(59435);
    expect(afterExtended.metrics.refund_amt).toBe(3200);
    expect(afterExtended.metrics.refund_rate).toBe(5.38);
    expect(afterExtended.metrics.old_fans_pay_ratio).toBe(21.05);
    expect(afterExtended.metrics.exposure_count).toBe(48000);
    // Tier-3 Compass derived whole-room watch_count = round(48000 * 5.2%) = 2496
    expect(afterExtended.metrics.watch_count).toBe(2496);
    // Tier-3 Compass derived product_click_count = round(19 / 0.04) = 475
    expect(afterExtended.metrics.product_click_count).toBe(475);
    // Tier-3 Compass derived watch_click_rate = round2((475 / 1602) * 100) = 29.65
    expect(afterExtended.metrics.watch_click_rate).toBe(29.65);

    // Fallback: when live_show_cnt is absent, Tier-3 watch_count derives from user_pay_amt / gpm * 1000
    const gpmFallbackRoom = '7724525201890757499';
    const gpmSnap = aggregator.ingestCompassPayload(
      gpmFallbackRoom,
      {
        kind: 'core_data',
        roomId: gpmFallbackRoom,
        data: {
          st: 0,
          data: {
            pay_amt_all: 5943500,
            core_data: [
              { index_name: 'pay_amt', value: { unit: 'price', value: 5360156 } },
              { index_name: 'gpm', value: { unit: 'price', value: 2233398 } },
            ],
          },
        },
      },
      72,
    );
    expect(gpmSnap.metrics.gmv).toBe(59435);
    expect(gpmSnap.metrics.watch_count).toBe(2400);
  });

  it('supports live_control_exact pay_users/user_pay_amt/pay_items, tracks roi2Diverged & roi2FallbackMetrics, and clears fallbacks as Compass connects', () => {
    const t0 = Date.now() - 120_000;

    // 1. Frozen Qianchuan ROI2 from earlier in the session
    aggregator.ingestQianchuanPayload(ROOM_ID, {
      reqFrom: 'commonMetricCard',
      aavid: AAVID,
      roomId: ROOM_ID,
      capturedAt: t0,
      data: {
        status_code: 0,
        data: {
          StatsData: {
            Totals: {
              total_pay_order_gmv_realtime_for_roi2: { Value: 7500 },
              total_pay_order_count_realtime_for_roi2: { Value: 4 },
              live_watch_ucount_for_roi2: { Value: 412 },
              live_watch_to_pay_rate_for_roi2: { Value: 0.73 },
              total_live_pay_order_gpm_realtime_for_roi2: { Value: 18200 },
              total_show_to_watch_rate_for_roi2: { Value: 6.5 },
              total_product_click_to_pay_rate_realtime_for_roi2: { Value: 3.1 },
              stat_cost_for_overall_roi2: { Value: 620.5 },
            },
          },
        },
      },
    });
    aggregator.ingestQianchuanPayload(ROOM_ID, {
      reqFrom: 'funnelModule',
      aavid: AAVID,
      roomId: ROOM_ID,
      capturedAt: t0,
      data: {
        status_code: 0,
        data: {
          StatsData: {
            Totals: {
              live_show_count_for_roi2: { Value: 6300 },
              live_watch_count_for_roi2: { Value: 412 },
              live_product_click_count_for_roi2: { Value: 95 },
              total_watch_to_product_click_rate_for_roi2: { Value: 23.06 },
              total_product_click_to_pay_rate_realtime_for_roi2: { Value: 3.1 },
              total_pay_order_count_for_roi2: { Value: 4 },
            },
          },
        },
      },
    });
    aggregator.ingestQianchuanPayload(ROOM_ID, {
      reqFrom: 'sourceChannel',
      aavid: AAVID,
      roomId: ROOM_ID,
      capturedAt: t0,
      data: {
        status_code: 0,
        data: {
          StatsData: {
            Totals: { total_live_pay_amt_for_roi2: { Value: 7500 } },
            Rows: [
              {
                Dimensions: { combined_first_compass_entrance_code: { Value: '1', ValueStr: '直播推荐' } },
                Metrics: {
                  total_live_watch_cnt_for_roi2: { Value: 412 },
                  total_live_pay_amt_for_roi2: { Value: 7500 },
                },
              },
            ],
          },
        },
      },
    });

    // 2. Live Control room_stats brings exact whole-room metrics (19 exact pay users, 1602 watch UV, 53601.56 user_pay_amt, 22 pay_items)
    const afterLcExact = aggregator.ingestLiveControl(
      ROOM_ID,
      {
        timestamp: t0 + 60_000,
        granularity: 'cumulative',
        liveStatus: '直播中',
        cumulativeGmvYuan: 53601.56,
        userPayAmtYuan: 53601.56,
        onlineUserCount: 45,
        watchPayRatePct: 1.19,
        uvValueYuan: 33.46,
        newFansCount: 24,
        avgWatchDurationSec: 168,
        exactWatchUcnt: 1602,
        exactPayUsers: 19,
        productTotalGmvYuan: 53601.56,
        productTotalOrders: 22,
      },
      [],
    );

    expect(afterLcExact.metrics.pay_users).toBe(19);
    expect(afterLcExact.sources.payUsersSource).toBe('live_control_exact');
    expect(afterLcExact.metrics.user_pay_amt).toBe(53601.56);
    expect(afterLcExact.metrics.watch_count).toBe(1602);
    expect(afterLcExact.metrics.pay_orders).toBe(22);
    expect(afterLcExact.metrics.pay_items).toBe(22);
    expect(afterLcExact.sources.roi2Diverged).toBe(true);
    expect(afterLcExact.sources.roi2FallbackMetrics).toEqual([
      'exposure_count',
      'exposure_watch_rate',
      'product_click_count',
      'watch_click_rate',
      'click_pay_rate',
      'gpm',
    ]);

    // 3. Tier-2 flow_distribution arrives -> GPM & watch_count upgrade to Compass flow metrics, clearing 'gpm' from roi2FallbackMetrics
    const afterFlow = aggregator.ingestCompassPayload(ROOM_ID, {
      kind: 'traffic_channels',
      source: 'api',
      roomId: ROOM_ID,
      data: {
        st: 0,
        data: {
          natural_data: [
            {
              channel_name: '直播推荐',
              gpm: { unit: 'price', value: 2680078 },
              pay_amt: { unit: 'price', value: 5360156 },
              watch_ratio: { unit: 'ratio', value: 1.0 },
            },
          ],
          pay_data: [],
        },
      },
    });
    expect(afterFlow.metrics.gpm).toBe(26800.78);
    expect(afterFlow.metrics.watch_count).toBe(2000);
    expect(afterFlow.sources.roi2Diverged).toBe(true);
    expect(afterFlow.sources.roi2FallbackMetrics).toEqual([
      'exposure_count',
      'exposure_watch_rate',
      'product_click_count',
      'watch_click_rate',
      'click_pay_rate',
    ]);

    // 4. Full Tier-3 Compass core_data + extendedCoreUrl arrives -> all 6 fallback metrics clear!
    const urls = buildCompassRefreshUrls(ROOM_ID);
    aggregator.ingestCompassPayload(
      ROOM_ID,
      {
        kind: 'core_data',
        url: urls.coreUrl,
        roomId: ROOM_ID,
        data: {
          st: 0,
          data: {
            pay_amt: 5943500,
            real_pay_amt: 5943500,
            pay_amt_all: 6152108,
            core_data: [
              { index_name: 'pay_amt', value: { unit: 'price', value: 5360156 } },
              { index_name: 'pay_ucnt', value: { unit: 'count', value: 19 } },
              { index_name: 'gpm', value: { unit: 'price', value: 2680078 } },
              { index_name: 'watch_cnt_show_ratio', value: { unit: 'ratio', value: 0.05 } },
              { index_name: 'product_click_pay_ucnt_ratio', value: { unit: 'ratio', value: 0.05 } },
            ],
          },
        },
      },
      91,
    );
    const afterFullCompass = aggregator.ingestCompassPayload(
      ROOM_ID,
      {
        kind: 'core_data',
        url: urls.extendedCoreUrl,
        roomId: ROOM_ID,
        data: {
          st: 0,
          data: {
            pay_amt: 5943500,
            real_pay_amt: 5943500,
            pay_amt_all: 6152108,
            core_data: [
              { index_name: 'watch_ucnt', value: { unit: 'count', value: 1602 } },
              { index_name: 'live_show_cnt', value: { unit: 'count', value: 42000 } },
            ],
          },
        },
      },
      91,
    );
    expect(afterFullCompass.sources.payUsersSource).toBe('compass');
    expect(afterFullCompass.sources.roi2Diverged).toBe(true);
    expect(afterFullCompass.sources.roi2FallbackMetrics).toBeUndefined();
    expect(afterFullCompass.metrics.exposure_count).toBe(42000);
    expect(afterFullCompass.metrics.watch_count).toBe(2100);
    expect(afterFullCompass.metrics.product_click_count).toBe(380);
    expect(afterFullCompass.metrics.watch_click_rate).toBe(23.72);
  });

  it('persists and hydrates compassFlowMetrics, compassWatchUcnt, liveControlPayUsersExact, and qcSourceTotalGmv across session restart', async () => {
    const sessionStore = new Map<string, unknown>();
    const prevChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        session: {
          get: vi.fn(async (key: string) => ({ [key]: sessionStore.get(key) })),
          set: vi.fn(async (obj: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(obj)) sessionStore.set(k, v);
          }),
        },
      },
    };

    try {
      const agg1 = new LiveDataAggregator();
      agg1.ingestLiveControl(
        ROOM_ID,
        {
          timestamp: 1000,
          granularity: 'cumulative',
          liveStatus: '直播中',
          cumulativeGmvYuan: 53601.56,
          userPayAmtYuan: 53601.56,
          onlineUserCount: 45,
          watchPayRatePct: 1.19,
          uvValueYuan: 33.46,
          newFansCount: 24,
          avgWatchDurationSec: 168,
          exactWatchUcnt: 1602,
          exactPayUsers: 19,
        },
        [],
      );
      agg1.ingestQianchuanPayload(ROOM_ID, {
        reqFrom: 'sourceChannel',
        aavid: AAVID,
        roomId: ROOM_ID,
        data: {
          status_code: 0,
          data: {
            StatsData: {
              Totals: { total_live_pay_amt_for_roi2: { Value: 5000 } },
              Rows: [
                {
                  Dimensions: { combined_first_compass_entrance_code: { Value: '1', ValueStr: '直播推荐' } },
                  Metrics: {
                    total_live_watch_cnt_for_roi2: { Value: 200 },
                    total_live_pay_amt_for_roi2: { Value: 5000 },
                  },
                },
              ],
            },
          },
        },
      });
      agg1.ingestCompassPayload(ROOM_ID, {
        kind: 'traffic_channels',
        source: 'api',
        roomId: ROOM_ID,
        data: {
          st: 0,
          data: {
            natural_data: [
              {
                channel_name: '直播推荐',
                gpm: { unit: 'price', value: 2500000 },
                pay_amt: { unit: 'price', value: 5000000 },
                watch_ratio: { unit: 'ratio', value: 1.0 },
              },
            ],
            pay_data: [],
          },
        },
      });
      agg1.ingestCompassPayload(
        ROOM_ID,
        {
          kind: 'core_data',
          roomId: ROOM_ID,
          data: {
            st: 0,
            data: {
              core_data: [
                { index_name: 'watch_ucnt', value: { unit: 'count', value: 1602 } },
                { index_name: 'product_click_pay_ucnt_ratio', value: { unit: 'ratio', value: 0.05 } },
              ],
            },
          },
        },
        77,
      );

      await agg1.flushSessionPersistence();

      const agg2 = new LiveDataAggregator();
      await agg2.hydrateSessionSnapshots();
      const restored = agg2.getSnapshot(ROOM_ID);
      expect(restored).not.toBeNull();
      expect(restored?.sources.payUsersSource).toBe('live_control_exact');
      expect(restored?.sources.roi2Diverged).toBe(true);
      expect(restored?.metrics.gpm).toBe(25000);
      expect(restored?.metrics.watch_count).toBe(2000);

      // Sending compass pay_ucnt after restart uses restored compassWatchUcnt (1602) to derive watch_click_rate
      const afterPayUcnt = agg2.ingestCompassPayload(
        ROOM_ID,
        {
          kind: 'core_data',
          roomId: ROOM_ID,
          data: {
            st: 0,
            data: {
              core_data: [{ index_name: 'pay_ucnt', value: { unit: 'count', value: 19 } }],
            },
          },
        },
        78,
      );
      expect(afterPayUcnt.metrics.product_click_count).toBe(380);
      expect(afterPayUcnt.metrics.watch_click_rate).toBe(23.72);
    } finally {
      (globalThis as { chrome?: unknown }).chrome = prevChrome;
    }
  });

  it('derives pay_users from exactWatchUcnt even when uvValueYuan is 0, and prefers Math.max(flow, liveControl) for user_pay_amt before Compass core_data', () => {
    const edgeRoom = '7724525201890757488';

    // 1. exactWatchUcnt known (1000), exactPayUsers omitted (e.g. >0.02 deviation), uvValueYuan === 0
    const snap1 = aggregator.ingestLiveControl(
      edgeRoom,
      {
        timestamp: 1000,
        granularity: 'cumulative',
        liveStatus: '直播中',
        cumulativeGmvYuan: 53601.56,
        userPayAmtYuan: 53601.56,
        onlineUserCount: 40,
        watchPayRatePct: 1.35,
        uvValueYuan: 0,
        newFansCount: 18,
        avgWatchDurationSec: 120,
        exactWatchUcnt: 1000,
      },
      [],
    );
    expect(snap1.metrics.watch_count).toBe(1000);
    expect(snap1.metrics.pay_users).toBe(14);
    expect(snap1.sources.payUsersSource).toBe('live_control_est');
    expect(snap1.metrics.user_pay_amt).toBe(53601.56);

    // 2. Stale flow_distribution (50000) must NOT regress newer Live Control user_pay_amt (53601.56)
    const afterOlderFlow = aggregator.ingestCompassPayload(edgeRoom, {
      kind: 'traffic_channels',
      source: 'api',
      roomId: edgeRoom,
      data: {
        st: 0,
        data: {
          natural_data: [
            {
              channel_name: '直播推荐',
              gpm: { unit: 'price', value: 2500000 },
              pay_amt: { unit: 'price', value: 5000000 },
              watch_ratio: { unit: 'ratio', value: 1.0 },
            },
          ],
          pay_data: [],
        },
      },
    });
    expect(afterOlderFlow.metrics.user_pay_amt).toBe(53601.56);

    // 3. Fresher flow_distribution (56000) advances user_pay_amt via Math.max
    const afterNewerFlow = aggregator.ingestCompassPayload(edgeRoom, {
      kind: 'traffic_channels',
      source: 'api',
      roomId: edgeRoom,
      data: {
        st: 0,
        data: {
          natural_data: [
            {
              channel_name: '直播推荐',
              gpm: { unit: 'price', value: 2800000 },
              pay_amt: { unit: 'price', value: 5600000 },
              watch_ratio: { unit: 'ratio', value: 1.0 },
            },
          ],
          pay_data: [],
        },
      },
    });
    expect(afterNewerFlow.metrics.user_pay_amt).toBe(56000);
  });

  it('auto-fetches unsigned Compass basic_live_screen/base_info in refreshDirectTier2 without Compass tab open, populates whole-room metrics, and clears roi2 fallbacks', async () => {
    const liveRoom = '7724525201890757402';
    const basicPayload = {
      st: 0,
      msg: '',
      data: {
        gmv: 5593578,
        gmv_all: 5906164,
        live_status: 2,
        title: '敬杰振林实木家具专场',
        start_time: '2026-12-29 19:00:00',
        online_user_ucnt: 1688,
        pay_ucnt: 20,
        pay_cnt: 30,
        product_click_to_pay_rate: 0.046189,
        pay_fans_ratio: 0.2,
        gpm: 2264606.4777,
        core_data: [
          { index_name: 'pay_cnt', value: { unit: 'count', value: 30 } },
          { index_name: 'pay_ucnt', value: { unit: 'count', value: 20 } },
          { index_name: 'product_click_to_pay_rate', value: { unit: 'ratio', value: 0.046189 } },
          { index_name: 'gpm', value: { unit: 'price', value: 2264606.4777 } },
          { index_name: 'pay_fans_ratio', value: { unit: 'ratio', value: 0.2 } },
          { index_name: 'use_coupon_pay_amt', value: { unit: 'price', value: 5132459 } },
          { index_name: 'online_user_cnt', value: { unit: 'count', value: 37 } },
          { index_name: 'online_user_ucnt', value: { unit: 'count', value: 1688 } },
          { index_name: 'incr_fans_cnt', value: { unit: 'count', value: 25 } },
          { index_name: 'avg_watch_duration', value: { unit: 'time', value: 173.6171875 } },
        ],
      },
    };

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('live_base_info')) {
        return new Response(JSON.stringify({ st: 0, data: { live_status: 2 } }), { status: 200 });
      }
      if (url.includes('blend_trend_v3')) {
        return new Response(JSON.stringify({ st: 0, data: { trends: [] } }), { status: 200 });
      }
      if (url.includes('flow_distribution')) {
        return new Response(JSON.stringify({ st: 0, data: { natural_data: [], pay_data: [] } }), {
          status: 200,
        });
      }
      if (url.includes('/compass_api/shop/live/basic_live_screen/base_info')) {
        return new Response(JSON.stringify(basicPayload), { status: 200 });
      }
      const reqFrom = new URL(url).searchParams.get('reqFrom') || '';
      if (reqFrom === 'commonMetricCard') {
        return new Response(
          JSON.stringify({
            status_code: 0,
            data: {
              StatsData: {
                Totals: {
                  total_pay_order_gmv_realtime_for_roi2: { Value: 7500 },
                  total_pay_order_count_realtime_for_roi2: { Value: 4 },
                  live_watch_ucount_for_roi2: { Value: 412 },
                  total_live_pay_order_gpm_realtime_for_roi2: { Value: 18200 },
                  total_show_to_watch_rate_for_roi2: { Value: 6.5 },
                  total_product_click_to_pay_rate_realtime_for_roi2: { Value: 3.1 },
                },
              },
            },
          }),
          { status: 200 },
        );
      }
      if (reqFrom === 'funnelModule') {
        return new Response(
          JSON.stringify({
            status_code: 0,
            data: {
              StatsData: {
                Totals: {
                  live_show_count_for_roi2: { Value: 6300 },
                  live_watch_count_for_roi2: { Value: 412 },
                  live_product_click_count_for_roi2: { Value: 95 },
                  total_watch_to_product_click_rate_for_roi2: { Value: 23.06 },
                  total_product_click_to_pay_rate_realtime_for_roi2: { Value: 3.1 },
                  total_pay_order_count_for_roi2: { Value: 4 },
                },
              },
            },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ status_code: 0, data: {} }), { status: 200 });
    }) as unknown as typeof fetch;

    const snap = await aggregator.refreshDirectTier2(liveRoom, AAVID, mockFetch);
    expect(snap).not.toBeNull();
    expect(snap?.sources.compassTabOpen).toBe(false);
    expect(snap?.sources.payUsersSource).toBe('compass');
    expect(snap?.metrics).toMatchObject({
      gmv: 55935.78,
      user_pay_amt: 55935.78,
      click_pay_rate: 4.62,
      old_fans_pay_ratio: 20,
      coupon_pay_amt: 51324.59,
      gpm: 22646.06,
      pay_users: 20,
      pay_items: 30,
      online_users: 37,
      new_fans: 25,
      avg_watch_duration: 174,
      product_click_count: 433,
      watch_click_rate: 25.65,
      watch_pay_rate: 1.18,
    });
    expect(snap?.sources.roi2Diverged).toBe(true);
    expect(snap?.sources.roi2FallbackMetrics).toEqual(['exposure_count', 'exposure_watch_rate']);
    expect(snap?.sources.roi2FallbackMetrics).not.toContain('click_pay_rate');
    expect(snap?.sources.roi2FallbackMetrics).not.toContain('product_click_count');
    expect(snap?.sources.roi2FallbackMetrics).not.toContain('watch_click_rate');
    expect(snap?.sources.roi2FallbackMetrics).not.toContain('gpm');
  });

  it('allows signed Compass core_data to override compassBasicMetrics and fill refund_amt/refund_rate when Compass tab opens', () => {
    const liveRoom = '7724525201890757402';
    const afterBasic = aggregator.ingestCompassPayload(liveRoom, {
      kind: 'basic_base_info',
      source: 'api',
      roomId: liveRoom,
      data: {
        st: 0,
        data: {
          gmv: 5593578,
          core_data: [
            { index_name: 'pay_cnt', value: { unit: 'count', value: 30 } },
            { index_name: 'pay_ucnt', value: { unit: 'count', value: 20 } },
            { index_name: 'gpm', value: { unit: 'price', value: 2264606 } },
            { index_name: 'product_click_to_pay_rate', value: { unit: 'ratio', value: 0.0462 } },
            { index_name: 'pay_fans_ratio', value: { unit: 'ratio', value: 0.2 } },
            { index_name: 'online_user_ucnt', value: { unit: 'count', value: 1688 } },
          ],
        },
      },
    });
    expect(afterBasic.sources.compassTabOpen).toBe(false);
    expect(afterBasic.metrics.refund_amt).toBeUndefined();
    expect(afterBasic.metrics.refund_rate).toBeUndefined();
    expect(afterBasic.metrics.pay_users).toBe(20);
    expect(afterBasic.metrics.gmv).toBe(55935.78);

    // Compass tab opens and delivers signed primary + extended core_data
    const urls = buildCompassRefreshUrls(liveRoom);
    aggregator.ingestCompassPayload(
      liveRoom,
      {
        kind: 'core_data',
        url: urls.coreUrl,
        roomId: liveRoom,
        data: {
          st: 0,
          data: {
            pay_amt: 5943500,
            real_pay_amt: 5943500,
            pay_amt_all: 6152108,
            core_data: [
              { index_name: 'pay_amt', value: { unit: 'price', value: 5620000 } },
              { index_name: 'pay_ucnt', value: { unit: 'count', value: 21 } },
              { index_name: 'gpm', value: { unit: 'price', value: 2310000 } },
              { index_name: 'pay_combo_cnt', value: { unit: 'count', value: 32 } },
            ],
          },
        },
      },
      99,
    );
    const afterSigned = aggregator.ingestCompassPayload(
      liveRoom,
      {
        kind: 'core_data',
        url: urls.extendedCoreUrl,
        roomId: liveRoom,
        data: {
          st: 0,
          data: {
            pay_amt: 5943500,
            real_pay_amt: 5943500,
            pay_amt_all: 6152108,
            core_data: [
              { index_name: 'real_refund_amt', value: { unit: 'price', value: 420000 } },
              { index_name: 'real_refund_amt_ratio', value: { unit: 'ratio', value: 0.0706 } },
              { index_name: 'old_fans_pay_ucnt_ratio', value: { unit: 'ratio', value: 0.238 } },
            ],
          },
        },
      },
      99,
    );
    expect(afterSigned.sources.compassTabOpen).toBe(true);
    expect(afterSigned.metrics.gmv).toBe(59435);
    expect(afterSigned.metrics.user_pay_amt).toBe(56200);
    expect(afterSigned.metrics.pay_users).toBe(21);
    expect(afterSigned.metrics.pay_items).toBe(32);
    expect(afterSigned.metrics.gpm).toBe(23100);
    expect(afterSigned.metrics.old_fans_pay_ratio).toBe(23.8);
    expect(afterSigned.metrics.refund_amt).toBe(4200);
    expect(afterSigned.metrics.refund_rate).toBe(7.06);
  });

  it('persists and hydrates compassBasicMetrics and compassBasicWatchUcnt across session restarts', async () => {
    const sessionStore = new Map<string, unknown>();
    const prevChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        session: {
          get: vi.fn(async (key: string) => ({ [key]: sessionStore.get(key) })),
          set: vi.fn(async (obj: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(obj)) sessionStore.set(k, v);
          }),
        },
      },
    };

    try {
      const agg1 = new LiveDataAggregator();
      agg1.ingestCompassPayload(ROOM_ID, {
        kind: 'basic_base_info',
        source: 'api',
        roomId: ROOM_ID,
        data: {
          st: 0,
          data: {
            gmv: 5593578,
            core_data: [
              { index_name: 'pay_cnt', value: { unit: 'count', value: 30 } },
              { index_name: 'pay_ucnt', value: { unit: 'count', value: 20 } },
              { index_name: 'product_click_to_pay_rate', value: { unit: 'ratio', value: 0.046189 } },
              { index_name: 'gpm', value: { unit: 'price', value: 2264606.4777 } },
              { index_name: 'pay_fans_ratio', value: { unit: 'ratio', value: 0.2 } },
              { index_name: 'use_coupon_pay_amt', value: { unit: 'price', value: 5132459 } },
              { index_name: 'online_user_ucnt', value: { unit: 'count', value: 1688 } },
            ],
          },
        },
      });
      await agg1.flushSessionPersistence();

      const agg2 = new LiveDataAggregator();
      await agg2.hydrateSessionSnapshots();
      const restored = agg2.getSnapshot(ROOM_ID);
      expect(restored).not.toBeNull();
      expect(restored?.sources.compassTabOpen).toBe(false);
      expect(restored?.sources.payUsersSource).toBe('compass');
      expect(restored?.metrics).toMatchObject({
        gmv: 55935.78,
        user_pay_amt: 55935.78,
        click_pay_rate: 4.62,
        old_fans_pay_ratio: 20,
        coupon_pay_amt: 51324.59,
        gpm: 22646.06,
        pay_users: 20,
        pay_items: 30,
        product_click_count: 433,
        watch_click_rate: 25.65,
      });
    } finally {
      (globalThis as { chrome?: unknown }).chrome = prevChrome;
    }
  });
});
