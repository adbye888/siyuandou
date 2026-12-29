import {
  normalizeLiveAutomationConfig,
  type AssistantStateBundle,
  type LiveDataPanelDefaults,
} from '@douyin-assistant/shared';

export type SyncableDataPanelPref = Omit<LiveDataPanelDefaults, 'qianchuanAavid'>;

export interface PendingDataPanelSyncEntry {
  storeId: string;
  storeName?: string;
  userId?: string;
  dataPanel: SyncableDataPanelPref;
  updatedAt: number;
}

export function extractSyncableDataPanel(
  panel?: Partial<LiveDataPanelDefaults> | null,
): SyncableDataPanelPref {
  const normalized = normalizeLiveAutomationConfig({
    dataPanel: (panel ?? undefined) as LiveDataPanelDefaults | undefined,
  }).dataPanel;
  const { qianchuanAavid: _ignored, ...syncable } = normalized;
  return syncable;
}

export function hasDataPanelPrefChanged(
  prev?: Partial<LiveDataPanelDefaults> | null,
  next?: Partial<LiveDataPanelDefaults> | null,
): boolean {
  return (
    JSON.stringify(extractSyncableDataPanel(prev)) !==
    JSON.stringify(extractSyncableDataPanel(next))
  );
}

export function overlayPendingDataPanelPrefs(
  state: AssistantStateBundle,
  pendingMap: Record<string, PendingDataPanelSyncEntry>,
  activeUserId?: string,
): AssistantStateBundle {
  const normalizedActiveUserId = (activeUserId || '').trim();
  const isEntryForActiveUser = (entry?: PendingDataPanelSyncEntry | null): entry is PendingDataPanelSyncEntry => {
    if (!entry || typeof entry !== 'object' || !entry.dataPanel) return false;
    const entryUserId = (entry.userId || '').trim();
    if (normalizedActiveUserId && entryUserId && entryUserId !== normalizedActiveUserId) {
      return false;
    }
    return true;
  };
  const entries = Object.values(pendingMap || {}).filter(isEntryForActiveUser);
  if (entries.length === 0) return state;

  const defaultEntry = isEntryForActiveUser(pendingMap?.['__default__'])
    ? pendingMap['__default__']
    : undefined;

  const byStoreId = new Map<string, PendingDataPanelSyncEntry>();
  const byStoreName = new Map<string, PendingDataPanelSyncEntry>();
  for (const entry of entries) {
    const sid = (entry.storeId || '').trim();
    if (sid) byStoreId.set(sid, entry);
    const sname = (entry.storeName || '').trim();
    if (sname) {
      const existing = byStoreName.get(sname);
      if (!existing || entry.updatedAt >= existing.updatedAt) {
        byStoreName.set(sname, entry);
      }
    }
  }

  let anyChanged = false;
  const nextStores = (state.stores || []).map((store) => {
    const matched =
      byStoreId.get(store.id) ||
      (store.name ? byStoreName.get(store.name.trim()) : undefined) ||
      (store.id === state.activeStoreId ? defaultEntry : undefined);
    if (!matched) return store;
    const prevCfg = normalizeLiveAutomationConfig(store.liveAutomationConfig);
    const existingAavid = prevCfg.dataPanel.qianchuanAavid;
    anyChanged = true;
    return {
      ...store,
      liveAutomationConfig: {
        ...prevCfg,
        dataPanel: {
          ...extractSyncableDataPanel(matched.dataPanel),
          ...(existingAavid ? { qianchuanAavid: existingAavid } : {}),
        },
      },
    };
  });

  const activeStore = nextStores.find((s) => s.id === state.activeStoreId);
  let nextTopLiveAutomation = state.liveAutomationConfig;
  if (activeStore) {
    const matchedActive =
      byStoreId.get(activeStore.id) ||
      (activeStore.name ? byStoreName.get(activeStore.name.trim()) : undefined) ||
      defaultEntry;
    if (matchedActive) {
      const prevTopCfg = normalizeLiveAutomationConfig(state.liveAutomationConfig);
      const existingTopAavid =
        prevTopCfg.dataPanel.qianchuanAavid ||
        activeStore.liveAutomationConfig?.dataPanel.qianchuanAavid;
      nextTopLiveAutomation = {
        ...prevTopCfg,
        dataPanel: {
          ...extractSyncableDataPanel(matchedActive.dataPanel),
          ...(existingTopAavid ? { qianchuanAavid: existingTopAavid } : {}),
        },
      };
      anyChanged = true;
    }
  } else if (defaultEntry) {
    const prevTopCfg = normalizeLiveAutomationConfig(state.liveAutomationConfig);
    const existingTopAavid = prevTopCfg.dataPanel.qianchuanAavid;
    nextTopLiveAutomation = {
      ...prevTopCfg,
      dataPanel: {
        ...extractSyncableDataPanel(defaultEntry.dataPanel),
        ...(existingTopAavid ? { qianchuanAavid: existingTopAavid } : {}),
      },
    };
    anyChanged = true;
  }

  if (!anyChanged) return state;
  return {
    ...state,
    stores: nextStores,
    liveAutomationConfig: nextTopLiveAutomation,
  };
}
