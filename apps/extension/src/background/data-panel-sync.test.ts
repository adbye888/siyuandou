import { describe, expect, it } from 'vitest';
import {
  createDefaultStateBundle,
  normalizeLiveAutomationConfig,
  type LiveDataMetricKey,
} from '@douyin-assistant/shared';
import {
  extractSyncableDataPanel,
  hasDataPanelPrefChanged,
  overlayPendingDataPanelPrefs,
  type PendingDataPanelSyncEntry,
} from './data-panel-sync.js';

const EIGHTEEN_METRICS: LiveDataMetricKey[] = [
  'online_users',
  'user_pay_amt',
  'pay_users',
  'pay_orders',
  'pay_items',
  'avg_order_value',
  'gpm',
  'exposure_count',
  'exposure_watch_rate',
  'watch_count',
  'avg_watch_duration',
  'product_click_count',
  'watch_click_rate',
  'click_pay_rate',
  'watch_pay_rate',
  'qc_cost',
  'qc_roi_1h',
  'new_fans',
];

describe('data-panel-sync helpers', () => {
  it('extractSyncableDataPanel normalizes up to 18 metrics and strips qianchuanAavid', () => {
    const syncable = extractSyncableDataPanel({
      primaryMetric: 'user_pay_amt',
      secondaryMetrics: EIGHTEEN_METRICS,
      defaultDetailTab: 'sales',
      qianchuanAavid: '1800123456789',
      autoRefreshEnabled: false,
      refreshIntervalSec: 10,
      alerts: {
        enabled: true,
        soundEnabled: true,
        minRoi1h: 2.5,
        minOnlineUsers: 35,
        minLuckyBagRemaining: 12,
        maxQcCostYuan: 3200,
      },
    });

    expect('qianchuanAavid' in syncable).toBe(false);
    expect(syncable.primaryMetric).toBe('user_pay_amt');
    expect(syncable.secondaryMetrics).toEqual(EIGHTEEN_METRICS);
    expect(syncable.secondaryMetrics).toHaveLength(18);
    expect(syncable.defaultDetailTab).toBe('sales');
    expect(syncable.autoRefreshEnabled).toBe(false);
    expect(syncable.refreshIntervalSec).toBe(10);
    expect(syncable.alerts).toEqual({
      enabled: true,
      soundEnabled: true,
      minRoi1h: 2.5,
      minOnlineUsers: 35,
      minLuckyBagRemaining: 12,
      maxQcCostYuan: 3200,
    });
  });

  it('hasDataPanelPrefChanged ignores qianchuanAavid-only diffs and detects metric/order/refresh/alert diffs', () => {
    const base = normalizeLiveAutomationConfig({
      dataPanel: {
        primaryMetric: 'gmv',
        secondaryMetrics: ['online_users', 'pay_users', 'gpm'],
        defaultDetailTab: 'traffic',
        qianchuanAavid: '111111',
        autoRefreshEnabled: true,
        refreshIntervalSec: 30,
        alerts: {
          enabled: true,
          soundEnabled: false,
          minRoi1h: 1.5,
          minOnlineUsers: 20,
          minLuckyBagRemaining: 15,
          maxQcCostYuan: 5000,
        },
      },
    }).dataPanel;

    expect(
      hasDataPanelPrefChanged(base, {
        ...base,
        qianchuanAavid: '999999',
      }),
    ).toBe(false);

    expect(
      hasDataPanelPrefChanged(base, {
        ...base,
        secondaryMetrics: ['pay_users', 'online_users', 'gpm'],
      }),
    ).toBe(true);

    expect(
      hasDataPanelPrefChanged(base, {
        ...base,
        primaryMetric: 'online_users',
      }),
    ).toBe(true);

    expect(
      hasDataPanelPrefChanged(base, {
        ...base,
        refreshIntervalSec: 10,
      }),
    ).toBe(true);

    expect(
      hasDataPanelPrefChanged(base, {
        ...base,
        autoRefreshEnabled: false,
      }),
    ).toBe(true);

    expect(
      hasDataPanelPrefChanged(base, {
        ...base,
        defaultDetailTab: 'qianchuan',
      }),
    ).toBe(true);

    expect(
      hasDataPanelPrefChanged(base, {
        ...base,
        alerts: {
          ...base.alerts!,
          minRoi1h: 2.8,
        },
      }),
    ).toBe(true);
  });

  it('overlayPendingDataPanelPrefs preserves unsynced 18 metrics & 10s refresh while keeping incoming qianchuanAavid', () => {
    const incomingState = createDefaultStateBundle();
    const activeStore = incomingState.stores[0];
    const storeB = {
      ...activeStore,
      id: 'store_b',
      name: '二号旗舰店',
      isDefault: false,
      liveAutomationConfig: normalizeLiveAutomationConfig({
        dataPanel: {
          primaryMetric: 'gmv',
          secondaryMetrics: ['online_users', 'gpm'],
          defaultDetailTab: 'traffic',
          qianchuanAavid: '2222222222',
          autoRefreshEnabled: true,
          refreshIntervalSec: 30,
        },
      }),
    };
    incomingState.stores = [
      {
        ...activeStore,
        liveAutomationConfig: normalizeLiveAutomationConfig({
          dataPanel: {
            primaryMetric: 'gmv',
            secondaryMetrics: ['online_users', 'pay_users', 'gpm'],
            defaultDetailTab: 'traffic',
            qianchuanAavid: '1888888888',
            autoRefreshEnabled: true,
            refreshIntervalSec: 30,
          },
        }),
      },
      storeB,
    ];
    incomingState.activeStoreId = activeStore.id;
    incomingState.liveAutomationConfig = incomingState.stores[0].liveAutomationConfig;

    const pendingMap: Record<string, PendingDataPanelSyncEntry> = {
      [activeStore.id]: {
        storeId: activeStore.id,
        storeName: activeStore.name,
        dataPanel: extractSyncableDataPanel({
          primaryMetric: 'user_pay_amt',
          secondaryMetrics: EIGHTEEN_METRICS,
          defaultDetailTab: 'qianchuan',
          autoRefreshEnabled: true,
          refreshIntervalSec: 10,
          alerts: {
            enabled: true,
            soundEnabled: true,
            minRoi1h: 3.1,
            minOnlineUsers: 50,
            minLuckyBagRemaining: 8,
            maxQcCostYuan: 2500,
          },
        }),
        updatedAt: 1700000000000,
      },
      // Match storeB by fallback storeName when storeId changed
      legacy_store_b_id: {
        storeId: 'legacy_store_b_id',
        storeName: '二号旗舰店',
        dataPanel: extractSyncableDataPanel({
          primaryMetric: 'qc_roi_1h',
          secondaryMetrics: [],
          defaultDetailTab: 'sales',
          autoRefreshEnabled: false,
          refreshIntervalSec: 15,
        }),
        updatedAt: 1700000000100,
      },
    };

    const overlaid = overlayPendingDataPanelPrefs(incomingState, pendingMap);

    // Active store + top-level liveAutomationConfig preserve unsynced 18 metrics & 10s AND keep incoming qianchuanAavid
    expect(overlaid.liveAutomationConfig?.dataPanel.primaryMetric).toBe('user_pay_amt');
    expect(overlaid.liveAutomationConfig?.dataPanel.secondaryMetrics).toEqual(EIGHTEEN_METRICS);
    expect(overlaid.liveAutomationConfig?.dataPanel.refreshIntervalSec).toBe(10);
    expect(overlaid.liveAutomationConfig?.dataPanel.defaultDetailTab).toBe('qianchuan');
    expect(overlaid.liveAutomationConfig?.dataPanel.alerts?.minRoi1h).toBe(3.1);
    expect(overlaid.liveAutomationConfig?.dataPanel.qianchuanAavid).toBe('1888888888');

    const overlaidActiveStore = overlaid.stores.find((s) => s.id === activeStore.id)!;
    expect(overlaidActiveStore.liveAutomationConfig?.dataPanel.secondaryMetrics).toEqual(
      EIGHTEEN_METRICS,
    );
    expect(overlaidActiveStore.liveAutomationConfig?.dataPanel.refreshIntervalSec).toBe(10);
    expect(overlaidActiveStore.liveAutomationConfig?.dataPanel.qianchuanAavid).toBe('1888888888');

    // Sibling store matched by storeName preserves 0 secondaryMetrics & keeps its own qianchuanAavid
    const overlaidStoreB = overlaid.stores.find((s) => s.id === 'store_b')!;
    expect(overlaidStoreB.liveAutomationConfig?.dataPanel.primaryMetric).toBe('qc_roi_1h');
    expect(overlaidStoreB.liveAutomationConfig?.dataPanel.secondaryMetrics).toEqual([]);
    expect(overlaidStoreB.liveAutomationConfig?.dataPanel.autoRefreshEnabled).toBe(false);
    expect(overlaidStoreB.liveAutomationConfig?.dataPanel.refreshIntervalSec).toBe(15);
    expect(overlaidStoreB.liveAutomationConfig?.dataPanel.qianchuanAavid).toBe('2222222222');
  });

  it('overlayPendingDataPanelPrefs returns original reference when pendingMap is empty and applies __default__ to active store', () => {
    const state = createDefaultStateBundle();
    expect(overlayPendingDataPanelPrefs(state, {})).toBe(state);

    const activeStoreId = state.activeStoreId;
    const withDefault = overlayPendingDataPanelPrefs(state, {
      __default__: {
        storeId: '__default__',
        dataPanel: extractSyncableDataPanel({
          primaryMetric: 'gpm',
          secondaryMetrics: ['online_users', 'qc_roi_1h'],
          refreshIntervalSec: 12,
        }),
        updatedAt: 1700000000200,
      },
    });
    expect(withDefault.liveAutomationConfig?.dataPanel.primaryMetric).toBe('gpm');
    expect(withDefault.liveAutomationConfig?.dataPanel.refreshIntervalSec).toBe(12);
    const active = withDefault.stores.find((s) => s.id === activeStoreId)!;
    expect(active.liveAutomationConfig?.dataPanel.primaryMetric).toBe('gpm');
    expect(active.liveAutomationConfig?.dataPanel.refreshIntervalSec).toBe(12);
  });

  it('overlayPendingDataPanelPrefs skips entries belonging to a different userId', () => {
    const state = createDefaultStateBundle();
    const activeStore = state.stores[0];
    const storeB = {
      ...activeStore,
      id: 'store_b',
      name: '二号店铺',
      isDefault: false,
      liveAutomationConfig: normalizeLiveAutomationConfig({
        dataPanel: {
          primaryMetric: 'gmv',
          secondaryMetrics: ['online_users', 'pay_users'],
          defaultDetailTab: 'traffic',
          refreshIntervalSec: 30,
        },
      }),
    };
    state.stores = [activeStore, storeB];

    const pendingMap: Record<string, PendingDataPanelSyncEntry> = {
      [activeStore.id]: {
        storeId: activeStore.id,
        storeName: activeStore.name,
        userId: 'user_other',
        dataPanel: extractSyncableDataPanel({
          primaryMetric: 'qc_cost',
          secondaryMetrics: EIGHTEEN_METRICS,
          refreshIntervalSec: 10,
        }),
        updatedAt: 1700000001000,
      },
      __default__: {
        storeId: '__default__',
        userId: 'user_other',
        dataPanel: extractSyncableDataPanel({
          primaryMetric: 'refund_amt',
          secondaryMetrics: [],
          refreshIntervalSec: 5,
        }),
        updatedAt: 1700000001001,
      },
      store_b: {
        storeId: 'store_b',
        storeName: '二号店铺',
        userId: 'user_current',
        dataPanel: extractSyncableDataPanel({
          primaryMetric: 'qc_roi_1h',
          secondaryMetrics: ['online_users', 'gpm', 'new_fans'],
          refreshIntervalSec: 12,
        }),
        updatedAt: 1700000001002,
      },
    };

    const result = overlayPendingDataPanelPrefs(state, pendingMap, 'user_current');

    // Active store & top-level must NOT receive user_other's pending prefs
    expect(result.liveAutomationConfig?.dataPanel.primaryMetric).toBe('gmv');
    expect(result.liveAutomationConfig?.dataPanel.refreshIntervalSec).toBe(30);
    const activeAfter = result.stores.find((s) => s.id === activeStore.id)!;
    expect(activeAfter.liveAutomationConfig?.dataPanel.primaryMetric).toBe('gmv');
    expect(activeAfter.liveAutomationConfig?.dataPanel.refreshIntervalSec).toBe(30);

    // Store B matches user_current and IS overlaid
    const storeBAfter = result.stores.find((s) => s.id === 'store_b')!;
    expect(storeBAfter.liveAutomationConfig?.dataPanel.primaryMetric).toBe('qc_roi_1h');
    expect(storeBAfter.liveAutomationConfig?.dataPanel.secondaryMetrics).toEqual([
      'online_users',
      'gpm',
      'new_fans',
    ]);
    expect(storeBAfter.liveAutomationConfig?.dataPanel.refreshIntervalSec).toBe(12);
  });
});
