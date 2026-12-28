import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  LiveAutomationLocalRuntime,
  LiveConsoleMetricsSnapshot,
  LiveConsoleProductItem,
} from '@douyin-assistant/shared';
import {
  LIVE_DATA_DNR_RULE_COMPASS_ID,
  LIVE_DATA_DNR_RULE_QIANCHUAN_ID,
  LiveDataAggregator,
  buildLiveDataScreenUrl,
  preserveLocalAutomationOnCloudConfig,
} from './live-data-aggregator.js';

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
        pay_amt_all: 1980100,
        pay_amt: 1771901,
        real_pay_amt: 1771901,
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
});
