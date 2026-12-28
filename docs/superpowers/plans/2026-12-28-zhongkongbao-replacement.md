# 直播中控台「中控宝替代模块」Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build all four Zhongkongbao replacement modules (Real-Time Live Data Panel, Scheduled Auto-Comment, Auto-Explain Carousel with AI Interleave, and Multi/Single-Loop Auto Lucky Bag) inside the existing Chrome MV3 Side Panel extension (`apps/extension/src/sidepanel/`) with store-scoped cloud management and live WebSocket distribution (`packages/shared`, `apps/cloud-server`, `apps/cloud-admin`).

**Architecture:** Enhance the existing monorepo with a shared `LiveAutomationConfig` schema on `StoreProfile` (cloud templates) strictly separated from per-machine local runtime state (`jjzl_live_automation_runtime_v1` in `chrome.storage.local`). Aggregate real-time live data across 3 tiers in `service-worker.ts` (live-control DOM/React base + direct Qianchuan `statQuery` / Compass `blend_trend_v3` + MAIN-world Compass/Qianchuan tab bridges), execute live-control automations inside `fxg.jinritemai.com` / `buyin.jinritemai.com` content scripts & MAIN-world `secsdk` bridge, and surface all UI inside the Chrome Side Panel React app plus a new `中控自动化` tab in `cloud-admin`.

**Tech Stack:** TypeScript 5, React 18, Chrome Extension MV3 (Side Panel, Service Worker, MAIN-world Content Scripts, `declarativeNetRequest`), Vite + esbuild (`apps/extension/scripts/build.mjs`), Node.js HTTP/WS (`apps/cloud-server`), Vitest (`pnpm test`, `pnpm typecheck`, `pnpm build`).

**Spec:** [docs/superpowers/specs/2026-12-28-zhongkongbao-replacement-design.md](file:///Users/zhangqiang/抖音互动助手/docs/superpowers/specs/2026-12-28-zhongkongbao-replacement-design.md)

## Global Constraints

- **All new plugin UI lives in Chrome Side Panel (`apps/extension/src/sidepanel/`, React)**; do NOT duplicate the new UI inside the hidden-by-default in-page Shadow DOM drawer (`drawer.ts`).
- **Zero signature forging**: never reverse-engineer or fabricate `a_bogus`, `msToken`, or `verifyFp`; Compass `core_data`/secondary flow channels use Compass MAIN-world `window.fetch`, Lucky Bag APIs use `fxg.jinritemai.com` MAIN-world `secsdk` with header `X-Ecom-Platform-Source: fxg|live`, and Qianchuan `statQuery` / Compass `blend_trend_v3` use cookie-authenticated SW fetches guarded by DNR `Referer` rules + tab-bridge fallback.
- **Keep `live.douyin.com` "fill-only, never auto-send" intact**: auto-publish / auto-explain-cancel / auto-lucky-bag actions execute ONLY on merchant live-control pages (`fxg.jinritemai.com`, `buyin.jinritemai.com`) when explicitly toggled on by the operator.
- **No `自动置底` feature** (confirmed unused by user).
- **Cloud templates vs. local runtime isolation**: cloud pushes (`'liveAutomation'` section) NEVER overwrite local `running.*` switches, per-machine `defaultConsoleTab`, or active session `selectedLuckyBagTemplateKeys`.
- **Hard platform limits**: comment text <= 50 chars (`LIVE_CONTROL_MAX_CHARS`), Lucky Bag concurrent active limit <= 2, DNR rule IDs for live-data fetches MUST NOT overlap `DNR_RULE_ID..DNR_RULE_ID+7` (use base `2001`).
- **Verification commands**: `pnpm --filter @douyin-assistant/shared test`, `pnpm test`, `pnpm typecheck`, `pnpm build`.

## Review Focus

1. **Cross-room `persistent` reset + offline gating**: switching from live room `R1` to new room `R2` (initially `未开播`) must force `running=false` for every module where `persistent===false`, preserve `running=true` for `persistent===true` modules, and keep persistent modules paused in `paused_offline` until `liveStatus==='直播中'`. (Pinned in Task 1 & Task 4)
2. **Mid-broadcast cloud `overwrite` push with local temporary edits**: advancing cloud `configVersion` with an `overwrite` `'liveAutomation'` bundle must refresh `commentGroups` and clear stale `localCommentGroupsOverride` while preserving active `running.*`, `defaultConsoleTab`, and `selectedLuckyBagTemplateKeys`. (Pinned in Task 1 & Task 2)
3. **Human typing / `@回复` collision during concurrent auto-comment and explain selling-point**: whenever `#input-comment-block-id textarea` is focused, non-empty, in `replyMode-`, or typed in within 4000ms, auto-publish must defer without modifying textarea text, and non-pinned items must explicitly uncheck `发布后置顶`. (Pinned in Task 4)
4. **AI danmaku preemption + `performReturnToDefault()` suppression + 180s camera-wait cap**: when `AutoExplainController` preempts `ExplainCarouselController` mid-hold, carousel must cancel its pending `取消讲解` timer immediately, `AutoExplainController` must NOT click `defaultMainLinkIndex` on exit while carousel is yielded, `manual_only`/`proposal` must not lock carousel, and `waitingCameraReturn` must release after 180s cap. (Pinned in Task 5)
5. **Lucky bag multi-loop (`maxConcurrent=2`) concurrent race & zero-remaining shutdown**: simultaneous slot openings or in-flight launches must never launch the same `activity_id` twice or exceed 2 active bags; when remaining pending bags reach 0, the controller must flip `running.autoLuckyBag=false` cleanly instead of retrying forever. (Pinned in Task 1 & Task 6)

---

### Task 1: Shared Live Automation Schema, Pure Schedulers & Cloud Bundle Sync (`packages/shared`)

**Files:**
- Create: `packages/shared/src/live-automation.ts`
- Create: `packages/shared/src/__tests__/live-automation.test.ts`
- Modify: `packages/shared/src/types.ts`
- Modify: `packages/shared/src/presets.ts`
- Modify: `packages/shared/src/bundle.ts`
- Modify: `packages/shared/src/index.ts`

**Interfaces:**
- Consumes: Existing `StoreProfile`, `AssistantStateBundle`, `ConfigBundleSectionKey`, `LiveConsoleProductItem`, `normalizeText`, `generateId` in `packages/shared/src/`.
- Produces:
  - Types in `packages/shared/src/types.ts`: `LiveDataMetricKey`, `LiveDataPanelDefaults`, `AutoCommentGroup`, `AutoCommentTemplateConfig`, `ExplainCarouselTemplateConfig`, `AutoLuckyBagTemplateConfig`, `LiveAutomationConfig`, `LiveAutomationLocalRuntime`, `LiveDataTrafficChannel`, `LiveDataOnlinePoint`, `LiveDataQianchuanFunnel`, `LiveAggregatedScreenData`, `LuckyBagActivityRaw`, `LuckyBagTemplateGroup`, `LiveAutoLogEntry`, `AutoCommentRuntimeSnapshot`, `ExplainCarouselRuntimeSnapshot`, `AutoLuckyBagRuntimeSnapshot`, `LiveAutoUiSnapshot`, `LiveAutoCommand`, plus `StoreProfile.liveAutomationConfig?: LiveAutomationConfig`, `AssistantStateBundle.liveAutomationConfig?: LiveAutomationConfig`, `CloudOnlineOperator.detectedQianchuanAavid?: string`, `CloudOnlineOperator.detectedQianchuanRoomId?: string`, `LiveConsoleProductItem.hasPrompt?: boolean`, and `'liveAutomation'` added to `ConfigBundleSectionKey`.
  - Functions & constants in `packages/shared/src/live-automation.ts`:
    - `LIVE_DATA_METRIC_META: Record<LiveDataMetricKey, { label: string; shortLabel: string; format: 'currency' | 'duration' | 'integer' | 'percent' | 'decimal2' }>`
    - `DEFAULT_LIVE_AUTOMATION_CONFIG: LiveAutomationConfig`
    - `createDefaultLiveAutomationConfig(): LiveAutomationConfig`
    - `normalizeLiveAutomationConfig(raw?: Partial<LiveAutomationConfig> | null): LiveAutomationConfig`
    - `createDefaultLiveAutomationLocalRuntime(): LiveAutomationLocalRuntime`
    - `normalizeLiveAutomationLocalRuntime(raw?: Partial<LiveAutomationLocalRuntime> | null): LiveAutomationLocalRuntime`
    - `applyRoomSessionTransition(runtime: LiveAutomationLocalRuntime, config: LiveAutomationConfig, nextRoomId: string): { runtime: LiveAutomationLocalRuntime; changed: boolean }`
    - `reconcileLocalRuntimeWithCloudPush(runtime: LiveAutomationLocalRuntime, incomingCloudVersion: number, pushMode: 'merge' | 'overwrite', includesLiveAutomation: boolean): { runtime: LiveAutomationLocalRuntime; clearedLocalGroupsOverride: boolean }`
    - `resolveEffectiveCommentGroups(config: LiveAutomationConfig, runtime: LiveAutomationLocalRuntime): { groups: AutoCommentGroup[]; isLocalOverride: boolean }`
    - `buildCommentSendOrder(itemCount: number, order: 'sequential' | 'random', rng?: () => number): number[]`
    - `resolveExplainCarouselTargets(config: ExplainCarouselTemplateConfig, products: LiveConsoleProductItem[]): LiveConsoleProductItem[]`
    - `buildLuckyBagTemplateKey(raw: Pick<LuckyBagActivityRaw, 'prizeName' | 'conditionText' | 'drawDurationMin' | 'prizeValueYuan' | 'prizeCount'>): string`
    - `groupLuckyBagsByTemplate(pending: LuckyBagActivityRaw[], running: LuckyBagActivityRaw[]): LuckyBagTemplateGroup[]`
    - `selectNextLuckyBagToLaunch(params: { mode: AutoLuckyBagTemplateConfig['mode']; maxConcurrent: number; pending: LuckyBagActivityRaw[]; running: LuckyBagActivityRaw[]; selectedTemplateKeys: string[]; inFlightActivityIds: Set<string> }): { activity: LuckyBagActivityRaw | null; exhausted: boolean; reason: string }`
    - `formatLiveDataMetricValue(key: LiveDataMetricKey, value: number | null | undefined): string`

- [ ] **Step 1: Write the failing unit tests in `packages/shared/src/__tests__/live-automation.test.ts`**

Write tests asserting:
1. `normalizeLiveAutomationConfig` clamps `autoComment.intervalSec` (`5..600`, default `60`), `cycleIntervalSec` (`5..1800`, default `60`), `explainCarousel.intervalSec` (`3..300`, default `10`), `durationSec` (`3..300`, default `9`), `autoLuckyBag.intervalSec` (`1..120`, default `3`), `autoLuckyBag.maxConcurrent` (`1..2`, default `2`), enforces `secondaryMetrics.length === 6`, strips empty comment lines, and deduplicates 1-based `autoPinIndices`.
2. **Review Focus #1**: `applyRoomSessionTransition(runtime, config, 'room_2')` when `lastRoomId === 'room_1'`, `running = { autoComment: true, explainCarousel: true, autoLuckyBag: true }`, `autoComment.persistent = true`, `explainCarousel.persistent = false`, `autoLuckyBag.persistent = false` returns `running = { autoComment: true, explainCarousel: false, autoLuckyBag: false }`, `lastRoomId = 'room_2'`, and is a no-op when `nextRoomId === 'room_1'` or non-numeric fallback `'live-control'`.
3. **Review Focus #2**: `reconcileLocalRuntimeWithCloudPush(runtime, 5, 'overwrite', true)` clears `localCommentGroupsOverride` when `baseCloudVersion < 5` while preserving `running`, `defaultConsoleTab`, and `sessionOverrides.selectedLuckyBagTemplateKeys`; when `includesLiveAutomation === false`, preserves `localCommentGroupsOverride`.
4. `resolveExplainCarouselTargets`: `by_index` with `[1, 2, 4, 5]` maps in exact requested order and skips missing indices; `by_product` matches stable `productId` even when cart indices change.
5. **Review Focus #5**: `groupLuckyBagsByTemplate` groups identical `10元店铺红包` pending rows with `remainingCount: 44`; `selectNextLuckyBagToLaunch` with `mode: 'multi_loop'`, `maxConcurrent: 2` returns `null` (not exhausted) when `running.length + inFlightActivityIds.size >= 2`, skips any ID in `inFlightActivityIds`, prefers an unselected-running template when 2 templates are selected, and returns `{ activity: null, exhausted: true }` when all selected templates have 0 remaining pending bags.
6. Bundle sync round-trip in `bundle.ts`: `exportConfigBundle(state, ['liveAutomation'])` → `applyConfigBundleImport(target, bundle, { mode: 'overwrite' })` updates `stores[i].liveAutomationConfig` and top-level `state.liveAutomationConfig` without mutating `faqs`/`warmups`, and `mode: 'merge'` merges `commentGroups` by normalized group name without losing existing groups.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm --filter @douyin-assistant/shared test -- live-automation`
Expected: FAIL with missing module `./live-automation.js` / missing exports.

- [ ] **Step 3: Implement shared types, pure functions, preset wiring, and bundle sync**

1. Add the types listed in **Interfaces** to `packages/shared/src/types.ts` and export `'./live-automation.js'` from `packages/shared/src/index.ts`.
2. Implement `packages/shared/src/live-automation.ts` matching every exported signature and clamping rule from Spec §5.1.
3. Wire `liveAutomationConfig` into `packages/shared/src/presets.ts`: `createStoreProfile`, `extractStoreFromState`, `applyStoreToState`, `createDefaultStateBundle`, and `normalizeStateBundle`.
4. Wire `'liveAutomation'` into `packages/shared/src/bundle.ts`: `BUNDLE_SECTIONS` metadata (`label: '中控自动化'`), `exportConfigBundle`, `detectSectionsFromData`, `parseConfigBundle`, `mergeSingleStore`, `overwriteStoreScopedFields`, `buildScopedStorePreview`, and `applyConfigBundleImport`.

- [ ] **Step 4: Run shared tests and typecheck to verify they pass**

Run: `pnpm --filter @douyin-assistant/shared test && pnpm --filter @douyin-assistant/shared build`
Expected: PASS (all existing + new `live-automation.test.ts` tests green, zero TS errors).

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/types.ts packages/shared/src/live-automation.ts packages/shared/src/presets.ts packages/shared/src/bundle.ts packages/shared/src/index.ts packages/shared/src/__tests__/live-automation.test.ts
git commit -m "feat(shared): add liveAutomation schema, schedulers, and bundle sync"
```

---

### Task 2: Live Data Bridges (Compass & Qianchuan) & 3-Tier `LiveDataAggregator` in Service Worker (`apps/extension`)

**Files:**
- Create: `apps/extension/src/content/compass-page-bridge.ts`
- Create: `apps/extension/src/content/compass-content.ts`
- Create: `apps/extension/src/content/qianchuan-page-bridge.ts`
- Create: `apps/extension/src/content/qianchuan-content.ts`
- Create: `apps/extension/src/background/live-data-aggregator.ts`
- Create: `apps/extension/src/background/live-data-aggregator.test.ts`
- Modify: `apps/extension/public/manifest.json`
- Modify: `apps/extension/scripts/build.mjs`
- Modify: `apps/extension/src/background/service-worker.ts`

**Interfaces:**
- Consumes: `LiveAggregatedScreenData`, `LiveDataMetricKey`, `LiveDataTrafficChannel`, `LiveDataOnlinePoint`, `LiveDataQianchuanFunnel`, `LiveConsoleMetricsSnapshot`, `LiveConsoleProductItem`, `reconcileLocalRuntimeWithCloudPush`, `normalizeLiveAutomationLocalRuntime` from `@douyin-assistant/shared`.
- Produces:
  - `LiveDataAggregator` class in `apps/extension/src/background/live-data-aggregator.ts`:
    - `ingestLiveControl(roomId: string, metrics: LiveConsoleMetricsSnapshot | null, products: LiveConsoleProductItem[]): LiveAggregatedScreenData`
    - `ingestCompassPayload(roomId: string, payload: CompassBridgePayload, tabId?: number): LiveAggregatedScreenData`
    - `ingestQianchuanPayload(roomId: string, payload: QianchuanBridgePayload, tabId?: number): LiveAggregatedScreenData`
    - `parseCompassCoreData(raw: unknown): Partial<Record<LiveDataMetricKey, number>>` (handles fen→yuan `/100`, ratio→pct `*100`, time→sec)
    - `parseCompassTrendSeries(raw: unknown): LiveDataOnlinePoint[]`
    - `parseCompassTrafficChannels(raw: unknown): LiveDataTrafficChannel[]`
    - `parseQianchuanStatQuery(reqFrom: string, raw: unknown): { metrics?: Partial<Record<LiveDataMetricKey, number>>; channels?: LiveDataTrafficChannel[]; funnel?: LiveDataQianchuanFunnel }`
    - `refreshDirectTier2(roomId: string, aavid?: string, fetcher?: typeof fetch): Promise<LiveAggregatedScreenData | null>`
    - `getSnapshot(roomId?: string): LiveAggregatedScreenData | null`
    - `getDetectedQianchuanInfo(): { aavid?: string; roomId?: string }`
    - `syncLiveDataDnrRules(): Promise<void>` (uses session rule IDs `2001` & `2002` — sets `Referer` and removes `Origin` for `compass.jinritemai.com` & `qianchuan.jinritemai.com` XMLHTTPREQUEST/OTHER)
  - SW Runtime Messages handled in `service-worker.ts`:
    - `COMPASS_SCREEN_DATA`, `QIANCHUAN_SCREEN_DATA`, `GET_LIVE_AGGREGATED_DATA`, `REFRESH_LIVE_AGGREGATED_DATA`, `OPEN_LIVE_DATA_SCREEN` (`{ target: 'compass' | 'qianchuan', roomId: string, aavid?: string }`)
    - Broadcast to Side Panel: `LIVE_AGGREGATED_DATA_UPDATE` (`LiveAggregatedScreenData`)
    - `CLIENT_HEARTBEAT` extended with `detectedQianchuanAavid` and `detectedQianchuanRoomId`
    - `applyRemoteCloudConfig` invokes `reconcileLocalRuntimeWithCloudPush` so local runtime switches and `defaultConsoleTab` are preserved on cloud push.

- [ ] **Step 1: Write the failing unit tests in `apps/extension/src/background/live-data-aggregator.test.ts`**

Write tests using exact real response shapes captured in Spec §3.2:
1. `parseCompassCoreData`: `pay_amt: { unit: 'price', value: 1771901 }` → `user_pay_amt = 17719.01`; `watch_pay_ucnt_ratio: { unit: 'ratio', value: 0.006757 }` → `watch_pay_rate = 0.68`; `avg_watch_duration: { unit: 'time', value: 139 }` → `avg_watch_duration = 139`; `pay_amt_all: 1980100` → `gmv = 19801`.
2. `parseQianchuanStatQuery`: `commonMetricCard` parses `stat_cost_for_overall_roi2: 2085.06`, `live_watch_to_pay_rate_for_roi2: 0.65`, `room_pack_online_user_count: 39`, `total_cost_per_pay_order_realtime_for_roi2: 189.55`; `sourceChannel` (`board_roi2_source`) computes `trafficRatioPct` & `gmvRatioPct` summing cleanly to 100%; `funnelModule` (`board_roi2_funnel_core`) parses exposure/watch/click/order counts and rates.
3. Priority & degradation merge: Tier 3 Compass `core_data` overrides Tier 1 live-control `gmv`, while Tier 2 Qianchuan `qc_cost`/`qc_roi_1h` remain populated; when Compass tab is absent, `trafficChannels` gracefully falls back to Qianchuan Tier 2 primary channels with `channelSource: 'qianchuan_primary'`; when Compass two-level channels arrive, upgrades to `channelSource: 'compass_full'`.
4. `refreshDirectTier2` gracefully swallows non-200 or `10001010A` responses without throwing or erasing previously good metrics.
5. **Review Focus #2 (SW cloud push preservation)**: verify helper `preserveLocalAutomationOnCloudConfig` keeps `running`, `defaultConsoleTab`, and `selectedLuckyBagTemplateKeys` intact across an `overwrite` push of `'liveAutomation'` while clearing stale `localCommentGroupsOverride`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run apps/extension/src/background/live-data-aggregator.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `LiveDataAggregator`, Compass/Qianchuan bridges, manifest, build config, and SW wiring**

1. Implement `apps/extension/src/background/live-data-aggregator.ts` with all parsers, 3-tier merge logic, cached Qianchuan `statQuery` request templates (captured from Qianchuan page visits and persisted in `chrome.storage.local` key `jjzl_qc_stat_templates_v1`), direct Tier-2 fetcher, and DNR rule installer (IDs `2001..2002`).
2. Create `apps/extension/src/content/compass-page-bridge.ts` (MAIN world, `run_at: document_start`): wrap `window.fetch` and `XMLHttpRequest` non-invasively to passively forward JSON responses from `core_data`, `blend_trend_v3`, `live_base_info`, `product`, and any flow/channel/source analysis endpoints via `window.postMessage({ source: 'jjzl-compass-bridge', ... })`; also expose a 10s signed `window.fetch` refresher for `core_data` and `blend_trend_v3` using the page's `room_id`.
3. Create `apps/extension/src/content/compass-content.ts` (ISOLATED): listen for `'jjzl-compass-bridge'` messages (plus DOM fallback scrape of visible `全场流量结构` channel rows if API path changes) and forward to SW via `chrome.runtime.sendMessage({ type: 'COMPASS_SCREEN_DATA', payload })`.
4. Create `apps/extension/src/content/qianchuan-page-bridge.ts` (MAIN world, `run_at: document_start`): wrap `window.fetch` and `XMLHttpRequest` non-invasively to capture both request bodies (saved as reusable templates for Tier-2 SW direct fetch!) and JSON responses for `/ad/api/data/v1/common/statQuery`, forwarding via `window.postMessage({ source: 'jjzl-qc-bridge', ... })`.
5. Create `apps/extension/src/content/qianchuan-content.ts` (ISOLATED): extract `aavid` and `live_room_id` from `location.search`, forward `QIANCHUAN_SCREEN_DATA` to SW.
6. Update `apps/extension/public/manifest.json` (`host_permissions` + 4 new `content_scripts` entries for `compass.jinritemai.com/screen/live/*` and `qianchuan.jinritemai.com/board-next*`) and `apps/extension/scripts/build.mjs` (4 new esbuild IIFE bundles).
7. Wire `LiveDataAggregator` into `apps/extension/src/background/service-worker.ts`: ingest live-control metrics/products, handle `COMPASS_SCREEN_DATA` / `QIANCHUAN_SCREEN_DATA` / `GET_LIVE_AGGREGATED_DATA` / `REFRESH_LIVE_AGGREGATED_DATA` / `OPEN_LIVE_DATA_SCREEN` (opens background tab `active: false` using Spec §3.2 URLs), run 10s Tier-2 poll while a `live_control` tab is connected, report `detectedQianchuanAavid`/`detectedQianchuanRoomId` on `CLIENT_HEARTBEAT`, and run `reconcileLocalRuntimeWithCloudPush` inside `applyRemoteCloudConfig`.

- [ ] **Step 4: Run tests, typecheck, and extension build**

Run: `pnpm vitest run apps/extension/src/background/live-data-aggregator.test.ts && pnpm --filter @douyin-assistant/extension build`
Expected: PASS, and `apps/extension/dist/` contains `compass-page-bridge.js`, `compass-content.js`, `qianchuan-page-bridge.js`, `qianchuan-content.js`.

- [ ] **Step 5: Commit**

```bash
git add apps/extension/src/content/compass-page-bridge.ts apps/extension/src/content/compass-content.ts apps/extension/src/content/qianchuan-page-bridge.ts apps/extension/src/content/qianchuan-content.ts apps/extension/src/background/live-data-aggregator.ts apps/extension/src/background/live-data-aggregator.test.ts apps/extension/public/manifest.json apps/extension/scripts/build.mjs apps/extension/src/background/service-worker.ts
git commit -m "feat(extension): add Compass/Qianchuan bridges and 3-tier LiveDataAggregator"
```

---

### Task 3: Side Panel 3-Tab Shell (`LiveConsoleTopStrip`) & Module 1 Real-Time Data Panel (`LiveDataPanel`)

**Files:**
- Create: `apps/extension/src/sidepanel/LiveConsoleTopStrip.tsx`
- Create: `apps/extension/src/sidepanel/LiveDataPanel.tsx`
- Modify: `apps/extension/src/sidepanel/main.tsx`
- Modify: `apps/extension/src/sidepanel/sidepanel.css`

**Interfaces:**
- Consumes: `LiveAggregatedScreenData`, `LiveDataPanelDefaults`, `LiveDataMetricKey`, `LIVE_DATA_METRIC_META`, `formatLiveDataMetricValue`, `LiveAutoUiSnapshot`, `LiveConsoleProductItem` from `@douyin-assistant/shared`.
- Produces:
  - `LiveConsoleTopStrip` props: `{ data: LiveAggregatedScreenData | null; autoSnap: LiveAutoUiSnapshot | null; activeConsoleTab: 'data' | 'automation' | 'workspace'; onSelectTab: (tab: 'data' | 'automation' | 'workspace') => void; onToggleModule: (mod: 'autoComment' | 'explainCarousel' | 'autoLuckyBag', next: boolean) => void }`
  - `LiveDataPanel` props: `{ data: LiveAggregatedScreenData | null; products: LiveConsoleProductItem[]; config: LiveDataPanelDefaults; roomId: string; onUpdateDataPanelConfig: (patch: Partial<LiveDataPanelDefaults>) => void; onOpenScreen: (target: 'compass' | 'qianchuan') => void; onRefreshNow: () => void; onManualExplain: (linkIndex: number) => void }`
  - Extended `PageKey` in `main.tsx`: `'workspace' | 'data' | 'automation' | 'topics' | 'settings'` (with `data` & `automation` tabs rendered in `live_control` mode and `defaultConsoleTab` configurable in `settings`).

- [ ] **Step 1: Implement `LiveConsoleTopStrip.tsx` and `LiveDataPanel.tsx`**

1. `LiveConsoleTopStrip.tsx`:
   - Mini persistent KPI bar across all live-control tabs: formatted `成交金额` | `在线人数` | `千川1h ROI` (fallback `消耗`) + source connection status dot (`罗盘+千川` green / `基础+千川` blue / `仅中控台` amber).
   - 3 one-click status toggle pills `[● 发评]` `[● 讲解]` `[○ 福袋]` reflecting live `autoSnap` running/paused/error status.
   - 3-tab primary bar: `实时数据` | `中控自动化` | `互动答疑`.
2. `LiveDataPanel.tsx` (matching Figure 1 dark purple/slate visual layout cleanly within 340–420px Side Panel width):
   - Purple-gradient primary hero metric card with `选择指标` inline selector (choose primary metric + 6 secondary slots from all 14 `LiveDataMetricKey` options).
   - 2×3 secondary metric grid.
   - Inline SVG `在线人数` sparkline card with min/max/latest readout and hover point tooltip (no external charting dependencies).
   - Sub-tab switcher: `流量渠道` (two-column `流量占比 | 成交占比` with colored channel dots + collapsible sub-channels under `直播推荐` + banner prompt to connect Compass if currently in Qianchuan-only fallback), `销售量` (ranked `LiveConsoleProductItem[]` with index, title, sold/stock, GMV, and quick `讲解` button), `千川投放` (综合成本、1h ROI、1h 净成交、订单成本 + 4-stage core funnel bar).
   - Footer/header connection strip with 「后台挂罗盘大屏」「打开千川大屏」「刷新」 buttons and last-updated timestamp.

- [ ] **Step 2: Integrate into `apps/extension/src/sidepanel/main.tsx` and `sidepanel.css`**

1. Subscribe to `LIVE_AGGREGATED_DATA_UPDATE` and `LIVE_AUTO_SNAPSHOT` from SW port; load initial data via `GET_LIVE_AGGREGATED_DATA` and `GET_LIVE_AUTO_SNAPSHOT`; auto-land on local `defaultConsoleTab` when `roomStatus.pageMode === 'live_control'`.
2. Add per-machine 「中控台默认首屏页签 (`实时数据` / `中控自动化` / `互动答疑`)」 selector in `settings` page (stored in local runtime storage, never overwritten by cloud).
3. Add dark-theme scoped `.zkb-*` styles in `sidepanel.css` matching Figure 1 cards, sparkline, traffic table, and status pills.

- [ ] **Step 3: Build extension and run typecheck**

Run: `pnpm --filter @douyin-assistant/extension typecheck && pnpm --filter @douyin-assistant/extension build`
Expected: Zero TypeScript errors, clean Vite + esbuild output.

- [ ] **Step 4: Commit**

```bash
git add apps/extension/src/sidepanel/LiveConsoleTopStrip.tsx apps/extension/src/sidepanel/LiveDataPanel.tsx apps/extension/src/sidepanel/main.tsx apps/extension/src/sidepanel/sidepanel.css
git commit -m "feat(extension): add Side Panel 3-tab live console shell and real-time Data Panel"
```

---

### Task 4: Module 2 — Scheduled Auto-Comment Executor, Human-Collision Guard & Controller (`apps/extension`)

**Files:**
- Create: `apps/extension/src/content/auto-comment-controller.ts`
- Create: `apps/extension/src/content/auto-comment-controller.test.ts`
- Modify: `apps/extension/src/content/live-control-filler.ts`
- Modify: `apps/extension/src/content/live-control.test.ts`

**Interfaces:**
- Consumes: `AutoCommentTemplateConfig`, `AutoCommentGroup`, `AutoCommentRuntimeSnapshot`, `LiveAutomationLocalRuntime`, `buildCommentSendOrder`, `applyRoomSessionTransition`, `resolveEffectiveCommentGroups` from `@douyin-assistant/shared`; `findLiveControlTextarea`, `fitLiveControlReplyText`, `setLiveControlPinAfterPublish`, `stripLeadingMentionPrefix` from `./live-control-filler.js`.
- Produces:
  - In `apps/extension/src/content/live-control-filler.ts`:
    - `recordHumanCommentInputActivity(ts?: number): void`
    - `isHumanEditingLiveControlComment(doc?: Document, now?: number, idleWindowMs?: number): { busy: boolean; reason?: string }`
    - `pinLatestOwnCommentInDom(expectedText: string, doc?: Document): Promise<boolean>` (hover + click `置顶` icon matching user screenshot)
    - `publishLiveControlComment(rawText: string, options?: { pinAfterPublish?: boolean; deferIfHumanActive?: boolean; doc?: Document }): Promise<{ ok: boolean; deferred?: boolean; pinned?: boolean; reason?: string; message: string }>`
  - `AutoCommentController` class in `apps/extension/src/content/auto-comment-controller.ts`:
    - `constructor(deps: AutoCommentControllerDeps)`
    - `setRunning(running: boolean): void`
    - `updateConfig(config: AutoCommentTemplateConfig, groups: AutoCommentGroup[]): void`
    - `setLiveStatus(liveStatus?: string): void`
    - `onRoomChanged(nextRoomId: string): void`
    - `getSnapshot(): AutoCommentRuntimeSnapshot`
    - `destroy(): void`

- [ ] **Step 1: Write failing tests in `apps/extension/src/content/auto-comment-controller.test.ts` and `live-control.test.ts`**

Write tests asserting:
1. **Review Focus #3 (Human collision & exact pin toggle)**:
   - `publishLiveControlComment` returns `{ ok: false, deferred: true, reason: 'human_active' }` and leaves textarea untouched when (a) textarea is focused, (b) textarea has non-empty text, (c) `#input-comment-block-id` has `replyMode-` class, or (d) `recordHumanCommentInputActivity(now - 1000)` occurred within 4000ms.
   - When idle & empty, sending item #1 with `autoPinIndices: [1]` checks `发布后置顶` before clicking `.inputSuffix-d44d4b`; sending item #2 explicitly **unchecks** `发布后置顶` before clicking publish.
   - When `发布后置顶` checkbox is absent in DOM, falls back to `pinLatestOwnCommentInDom` (hovering the newly added own comment and clicking its `置顶` button).
2. Sequential & random loop timing: sends item 0 → waits `intervalSec` → sends item 1 → after last item waits `cycleIntervalSec` → loops without repeating within a random round.
3. **Review Focus #1 (Offline gating & circuit breaker)**:
   - When `liveStatus === '未开播'`, enters `paused_offline` and performs 0 sends even if `running === true`; resumes automatically when `liveStatus` flips to `'直播中'`.
   - 3 consecutive non-deferred publish failures (or captcha flag) trips circuit breaker → sets `running = false`, status `'error_paused'`, emits error callback.
4. Hot reload of `groups` while running updates the script list cleanly without crashing or toggling `running`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run apps/extension/src/content/auto-comment-controller.test.ts apps/extension/src/content/live-control.test.ts`
Expected: FAIL with missing exports / module not found.

- [ ] **Step 3: Implement `publishLiveControlComment` and `AutoCommentController`**

1. Extend `apps/extension/src/content/live-control-filler.ts` with `recordHumanCommentInputActivity`, `isHumanEditingLiveControlComment`, `pinLatestOwnCommentInDom`, and `publishLiveControlComment` (strictly isolated from `fillLiveControlChatInput`, respecting 50-char limit and verifying textarea clear within 1.5s).
2. Implement `apps/extension/src/content/auto-comment-controller.ts` with clean injectable clock/publisher deps for deterministic testing, 3s human-defer retry, offline pause, and 3-failure circuit breaker.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm vitest run apps/extension/src/content/auto-comment-controller.test.ts apps/extension/src/content/live-control.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/extension/src/content/live-control-filler.ts apps/extension/src/content/auto-comment-controller.ts apps/extension/src/content/auto-comment-controller.test.ts apps/extension/src/content/live-control.test.ts
git commit -m "feat(extension): implement scheduled auto-comment controller with human-collision guard and pin support"
```

---

### Task 5: Module 3 — Auto-Explain Carousel, Selling-Point/Prompt Actions & `ExplainArbitrator` AI Interleave (`apps/extension`)

**Files:**
- Create: `apps/extension/src/content/explain-arbitrator.ts`
- Create: `apps/extension/src/content/explain-carousel-controller.ts`
- Create: `apps/extension/src/content/explain-carousel-controller.test.ts`
- Modify: `apps/extension/src/content/live-control-page-bridge.ts`
- Modify: `apps/extension/src/content/live-control-observer.ts`
- Modify: `apps/extension/src/content/live-control-actions.ts`
- Modify: `apps/extension/src/content/auto-explain-controller.ts`

**Interfaces:**
- Consumes: `ExplainCarouselTemplateConfig`, `ExplainCarouselRuntimeSnapshot`, `LiveConsoleProductItem`, `ProductItem`, `resolveExplainCarouselTargets` from `@douyin-assistant/shared`; `clickLiveControlExplainButton` from `./live-control-actions.js`; `publishLiveControlComment` from `./live-control-filler.js`.
- Produces:
  - In `apps/extension/src/content/live-control-actions.ts`:
    - `clickLiveControlCancelExplainButton(linkIndex?: number, productId?: string, title?: string): Promise<ClickExplainResult>`
    - `sendLiveControlAnchorPromptBoard(text: string): Promise<{ ok: boolean; message: string }>`
  - `ExplainArbitrator` class in `apps/extension/src/content/explain-arbitrator.ts`:
    - `claimAiOwnership(info: { linkIndex: number; reason: string; waitingCameraReturn?: boolean }): void`
    - `releaseAiOwnership(): void`
    - `isAiOwning(): boolean`
    - `isCarouselActive(): boolean`
    - `setCarouselActive(active: boolean): void`
    - `shouldSuppressAiAutoReturn(): boolean` (returns `true` whenever carousel is active & interleave enabled)
    - `forceResumeCarousel(): void`
    - `subscribe(cb: (state: ExplainArbitratorState) => void): () => void`
  - `ExplainCarouselController` class in `apps/extension/src/content/explain-carousel-controller.ts`:
    - `setRunning(running: boolean): void`
    - `updateConfig(config: ExplainCarouselTemplateConfig): void`
    - `setProducts(liveProducts: LiveConsoleProductItem[], storeProducts?: ProductItem[]): void`
    - `setLiveStatus(liveStatus?: string): void`
    - `resumeFromAiYieldNow(): void`
    - `getSnapshot(): ExplainCarouselRuntimeSnapshot`
    - `destroy(): void`

- [ ] **Step 1: Write failing tests in `apps/extension/src/content/explain-carousel-controller.test.ts`**

Write tests asserting:
1. **Verified periodic timing**: with `singleMode: 'periodic'`, `durationSec: 9`, `intervalSec: 10`, `multiEnabled: true`, `selectedIndices: [1, 2, 4, 5]`: calls `startExplain(1)` → holds 9s → calls `cancelExplain(1)` → waits 10s → calls `startExplain(2)` → ... → loops back to `1` when `loopRestart: true`, stops after `5` when `loopRestart: false`.
2. **Continuous mode & single-product lock**: with `multiEnabled: false`, `singleMode: 'continuous'`, locks onto currently explaining product when toggled on (or explicit single pick); if operator manually switches to link 3 while controller did NOT cancel, updates lock to link 3.
3. **Selling-point & prompt-board anti-spam throttle**: with `singleMode: 'periodic'`, `autoSendSellingPoint: true`, `autoPinSellingPoint: true`, `autoPromptBoard: true`:
   - In multi-product rotation (`1 → 2`), fires selling point (`elastic_title`, fallback `storeProducts[].sellingPoints`, fallback `title`) and prompt board on product change.
   - In single-product 19s periodic repeat (`1 → 1 → 1`), fires once immediately, skips repeats within `60s`, and fires again only after `>= 60s` elapsed.
4. **Review Focus #4 (`ExplainArbitrator` interleave & deadlock prevention)**:
   - While carousel is mid-hold (e.g. 4s into a 9s hold on link 1), `arbitrator.claimAiOwnership({ linkIndex: 8, reason: '买家求讲 8号' })` immediately transitions carousel to `yielded_to_ai` and cancels the pending 9s `cancelExplain` timer (verify `cancelExplain` is NEVER called on link 8!).
   - `arbitrator.shouldSuppressAiAutoReturn()` returns `true` while carousel is active, verifying `AutoExplainController.performReturnToDefault()` skips clicking `defaultMainLinkIndex` and releases ownership instead.
   - `manual_only` countdown and passive `proposal` do NOT call `claimAiOwnership`.
   - `waitingCameraReturn` exceeding `180s` cap (or `resumeFromAiYieldNow()`) releases ownership and resumes carousel cleanly after 3s settle grace period from saved cursor.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run apps/extension/src/content/explain-carousel-controller.test.ts`
Expected: FAIL with missing modules.

- [ ] **Step 3: Implement bridge fields, cancel/prompt actions, `ExplainArbitrator`, `AutoExplainController` hook, and `ExplainCarouselController`**

1. Extend `live-control-page-bridge.ts` (`elastic_title`, `has_prompt`) and `live-control-observer.ts` (`normalizeLiveControlProductFromRaw` maps `elastic_title` → `sellingPointNote`, `has_prompt` → `hasPrompt`).
2. Add `clickLiveControlCancelExplainButton` and `sendLiveControlAnchorPromptBoard` to `apps/extension/src/content/live-control-actions.ts`.
3. Create `apps/extension/src/content/explain-arbitrator.ts` with 180s `waitingCameraReturn` safety cap and 3s resume grace timer.
4. Update `apps/extension/src/content/auto-explain-controller.ts` to accept optional `arbitrator?: ExplainArbitrator` in callbacks: claim ownership only on active execution phases (`countdown` when `actionMode !== 'manual_only'`, `holding`, `verifying`), suppress `clickLiveControlExplainButton(fallbackLink)` inside `performReturnToDefault()` when `arbitrator.shouldSuppressAiAutoReturn()` is true (still clearing task & releasing ownership), and release ownership on task end/cancel.
5. Create `apps/extension/src/content/explain-carousel-controller.ts` implementing continuous/periodic single & multi-product rotation, 60s same-product selling-point/prompt throttle, offline pause, and 3-failure circuit breaker.

- [ ] **Step 4: Run tests and verify no regressions in existing auto-explain tests**

Run: `pnpm vitest run apps/extension/src/content/explain-carousel-controller.test.ts packages/shared/src/__tests__/auto-explain.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/extension/src/content/explain-arbitrator.ts apps/extension/src/content/explain-carousel-controller.ts apps/extension/src/content/explain-carousel-controller.test.ts apps/extension/src/content/live-control-page-bridge.ts apps/extension/src/content/live-control-observer.ts apps/extension/src/content/live-control-actions.ts apps/extension/src/content/auto-explain-controller.ts
git commit -m "feat(extension): add explain carousel controller and ExplainArbitrator AI interleave"
```

---

### Task 6: Module 4 — Auto Lucky Bag Bridge, Dual-Path Executor, Multi-Loop Controller & Content/SW Wiring (`apps/extension`)

**Files:**
- Create: `apps/extension/src/content/live-control-luckybag-actions.ts`
- Create: `apps/extension/src/content/auto-luckybag-controller.ts`
- Create: `apps/extension/src/content/auto-luckybag-controller.test.ts`
- Modify: `apps/extension/src/content/live-control-page-bridge.ts`
- Modify: `apps/extension/src/content/index.ts`
- Modify: `apps/extension/src/background/service-worker.ts`

**Interfaces:**
- Consumes: `AutoLuckyBagTemplateConfig`, `AutoLuckyBagRuntimeSnapshot`, `LuckyBagActivityRaw`, `LuckyBagTemplateGroup`, `LiveAutomationConfig`, `LiveAutomationLocalRuntime`, `LiveAutoCommand`, `groupLuckyBagsByTemplate`, `selectNextLuckyBagToLaunch`, `applyRoomSessionTransition` from `@douyin-assistant/shared`; `AutoCommentController`, `ExplainArbitrator`, `ExplainCarouselController` from Tasks 4–5.
- Produces:
  - In `live-control-page-bridge.ts`:
    - Request/response postMessage actions: `SNAPSHOT_LUCKY_BAGS` (calls paginated `act_status=1` & `act_status=2` via page's `secsdk`-wrapped XHR/fetch with header `X-Ecom-Platform-Source: fxg|live`), plus passive write-endpoint detector & `EXEC_LUCKY_BAG_ACTION` (`launch` / `copy` / `delete`).
  - In `live-control-luckybag-actions.ts`:
    - `fetchLuckyBagSnapshot(): Promise<{ ok: boolean; pending: LuckyBagActivityRaw[]; running: LuckyBagActivityRaw[]; error?: string }>`
    - `launchLuckyBagActivity(activityId: string): Promise<{ ok: boolean; verified?: boolean; message: string }>` (primary: signed bridge if captured; fallback: native `.index-superLuckyBagDrawer--pqiAJ` DOM click on matching `activityId` row's `开始活动` + confirm + close drawer)
    - `copyLuckyBagActivity(activityId: string, count: number, onProgress?: (p: { done: number; total: number; failed: number }) => void, signal?: AbortSignal): Promise<{ succeeded: number; failed: number; aborted: boolean }>`
    - `deleteLuckyBagActivities(activityIds: string[], signal?: AbortSignal): Promise<{ succeeded: number; failed: number }>`
  - `AutoLuckyBagController` class in `apps/extension/src/content/auto-luckybag-controller.ts`:
    - `setRunning(running: boolean): void`, `updateConfig(cfg: AutoLuckyBagTemplateConfig, selectedTemplateKeys: string[]): void`, `setLiveStatus(liveStatus?: string): void`, `refreshNow(): Promise<void>`, `launchTemplateOnce(templateKey: string): Promise<void>`, `batchCopy(activityId: string, prizeName: string, count: number): Promise<void>`, `abortBatchCopy(): void`, `batchDelete(activityIds: string[]): Promise<void>`, `getSnapshot(): AutoLuckyBagRuntimeSnapshot`, `destroy(): void`.
  - Unified `LIVE_AUTO_CMD` / `LIVE_AUTO_SNAPSHOT` routing across `content/index.ts` ↔ `service-worker.ts` ↔ Side Panel.

- [ ] **Step 1: Write failing tests in `apps/extension/src/content/auto-luckybag-controller.test.ts`**

Write tests asserting:
1. **Review Focus #5 (Multi-loop concurrency ≤ 2 & race prevention)**:
   - With `mode: 'multi_loop'`, `maxConcurrent: 2`, `intervalSec: 3`, and 0 currently running bags: launches bag 1 after 3s delay, waits for verification, then launches bag 2 (total running = 2), and stops launching while running === 2.
   - If a poll fires while bag 1's launch promise is still in-flight, does NOT launch bag 1 a second time or exceed 2 concurrent launches.
   - When 1 of the 2 running bags ends (remaining countdown ≤ 3s speeds up poll), waits `intervalSec` (3s), re-verifies slot is still open, and launches bag 3.
2. **Exhaustion auto-stop**: when all selected templates have 0 pending bags remaining, sets `running = false`, appends log `'循环福袋已用尽，自动发福袋开关已自动关闭'`, and emits toast.
3. **Batch copy throttle & abort**: `batchCopy(id, '10元店铺红包', 5)` executes serially with throttle, respects `abortBatchCopy()` cleanly mid-run, and appends a structured `luckyBagCopyLogs` record.
4. **Offline & 3-failure breaker**: pauses when `liveStatus === '未开播'`; 3 consecutive launch errors auto-pause with error toast.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run apps/extension/src/content/auto-luckybag-controller.test.ts`
Expected: FAIL with missing modules.

- [ ] **Step 3: Implement lucky-bag bridge, dual-path actions, controller, and full content/SW wiring**

1. Extend `apps/extension/src/content/live-control-page-bridge.ts` with `SNAPSHOT_LUCKY_BAGS` (paginating `act_status=1` up to 10 pages / 200 items + `act_status=2`, passing `X-Ecom-Platform-Source: fxg|live` through the page's `secsdk`-wrapped XHR/fetch) and optional passive capture of launch/copy/delete endpoints if the user interacts with the native drawer.
2. Implement `apps/extension/src/content/live-control-luckybag-actions.ts` with dual-path execution (signed API when verified, native `.index-superLuckyBagDrawer--pqiAJ` drawer automation fallback with clean open → locate `activityId` → click → confirm → close).
3. Implement `apps/extension/src/content/auto-luckybag-controller.ts` with multi/single/list loop scheduling, 5s normal / 1.5s near-expiry adaptive polling, 3s slot-recheck guard, exhaustion auto-stop, and batch copy/delete with abort support.
4. Wire all 4 controllers + `ExplainArbitrator` + `jjzl_live_automation_runtime_v1` persistence + `applyRoomSessionTransition` into `apps/extension/src/content/index.ts` (activated only when `activePageMode === 'live_control'`), and add `LIVE_AUTO_CMD` / `GET_LIVE_AUTO_SNAPSHOT` / `LIVE_AUTO_SNAPSHOT` routing in `apps/extension/src/background/service-worker.ts`.

- [ ] **Step 4: Run tests and build extension**

Run: `pnpm vitest run apps/extension/src/content/auto-luckybag-controller.test.ts && pnpm --filter @douyin-assistant/extension build`
Expected: PASS, clean build.

- [ ] **Step 5: Commit**

```bash
git add apps/extension/src/content/live-control-page-bridge.ts apps/extension/src/content/live-control-luckybag-actions.ts apps/extension/src/content/auto-luckybag-controller.ts apps/extension/src/content/auto-luckybag-controller.test.ts apps/extension/src/content/index.ts apps/extension/src/background/service-worker.ts
git commit -m "feat(extension): add auto lucky-bag controller and wire all 4 live automation engines"
```

---

### Task 7: Side Panel Automation UI (`LiveAutomationPanel`) (`apps/extension`)

**Files:**
- Create: `apps/extension/src/sidepanel/LiveAutomationPanel.tsx`
- Modify: `apps/extension/src/sidepanel/main.tsx`
- Modify: `apps/extension/src/sidepanel/sidepanel.css`

**Interfaces:**
- Consumes: `LiveAutomationConfig`, `LiveAutomationLocalRuntime`, `LiveAutoUiSnapshot`, `LiveAutoCommand`, `LiveConsoleProductItem`, `AutoCommentGroup`, `CloudClientStatus` from `@douyin-assistant/shared`.
- Produces:
  - `LiveAutomationPanel` props: `{ config: LiveAutomationConfig; runtime: LiveAutomationLocalRuntime; snap: LiveAutoUiSnapshot | null; products: LiveConsoleProductItem[]; cloudStatus: CloudClientStatus | null; onDispatchCmd: (cmd: LiveAutoCommand) => Promise<void>; onSaveConfigPatch: (patch: Partial<LiveAutomationConfig>) => Promise<void>; onSaveLocalCommentGroups: (groups: AutoCommentGroup[] | null) => Promise<void>; onOpenCloudAdminAutomation: () => void }`

- [ ] **Step 1: Implement `apps/extension/src/sidepanel/LiveAutomationPanel.tsx`**

Implement a clean 3-section accordion/sub-tab UI inside Side Panel faithful to Figures 4, 6, 7:
1. **定时自动发评（图 4/5）**：
   - 自动发评开关、是否常驻开关、评论间隔（秒）、循环间隔时长（秒）、发评顺序（按序/随机）、使用发评组下拉 + `去后台管理发评组 >` 链接 + `本机临时编辑` / `恢复云端默认`（若当前为本机微调则显示明确徽标）、选择自动置顶 N 号评论多选标签、每条评论实时显示 `N/50` 字数提醒（超 50 字标红）。
2. **自动讲解设置（图 6）**：
   - 自动讲解开关、是否常驻、单商品讲解设置（`一直讲` vs `每 X 秒弹一次，一次持续 Y 秒`）、`自动提词` / `自动发送卖点` / `自动置顶` 开关、`多商品自动轮播`（按序/随机、重新轮播、`指定商品轮播讲解` vs `指定序号轮播讲解` 1..N 编号点选网格 + 讲解顺序 chips + 全选/全删）、`插队协作` 开关及当前状态条（若正让位给 AI 弹幕求讲，显示「已让位给 X 号求讲」+ `立即恢复轮播` 按钮）。
3. **自动发福袋（图 7）**：
   - 子页签 `福袋列表` / `批量复制记录`；自动发放开关、是否常驻、间隔时间（秒）、发放方式（`多循环发放` [默认, 最多同时 2 个] / `单循环发放` / `旧版按列表循环`）、`刷新列表`、`批量复制`（弹窗选份数 1~50，展示实时进度与中止按钮）、`批量删除`（二次确认弹窗）；分组卡片列表显示奖品图、标题、中奖条件、开奖时间、奖品价值/数、`剩余福袋数量: N`、勾选框与单条 `开始发放`。
4. 底部紧凑**统一运行日志**（展示最近 30 条发评/讲解/福袋/熔断事件）。

- [ ] **Step 2: Wire `LiveAutomationPanel` into `apps/extension/src/sidepanel/main.tsx` and `sidepanel.css`**

1. Render `LiveAutomationPanel` on `page === 'automation'` when `roomStatus.pageMode === 'live_control'`.
2. Connect `onOpenCloudAdminAutomation` to open `{cloudServerUrl}/#library?tab=liveAutomation` when cloud-logged-in (or toggle local group editor directly when offline).
3. Add clean form/grid/chip/modal styles in `sidepanel.css`.

- [ ] **Step 3: Typecheck and build extension**

Run: `pnpm --filter @douyin-assistant/extension typecheck && pnpm --filter @douyin-assistant/extension build`
Expected: PASS, zero TS errors.

- [ ] **Step 4: Commit**

```bash
git add apps/extension/src/sidepanel/LiveAutomationPanel.tsx apps/extension/src/sidepanel/main.tsx apps/extension/src/sidepanel/sidepanel.css
git commit -m "feat(extension): add Side Panel LiveAutomationPanel for comments, explain carousel, and lucky bags"
```

---

### Task 8: Cloud Server Validation/Heartbeat & Cloud Admin「中控自动化」Portal (`apps/cloud-server`, `apps/cloud-admin`)

**Files:**
- Create: `apps/cloud-admin/src/components/LiveAutomationEditor.tsx`
- Modify: `apps/cloud-server/src/index.ts`
- Modify: `apps/cloud-server/src/store.ts`
- Modify: `apps/cloud-server/src/cloud-server.test.ts`
- Modify: `apps/cloud-admin/src/components/KnowledgeLibraryEditor.tsx`
- Modify: `apps/cloud-admin/src/App.tsx`

**Interfaces:**
- Consumes: `LiveAutomationConfig`, `AutoCommentGroup`, `LIVE_DATA_METRIC_META`, `normalizeLiveAutomationConfig`, `CloudOnlineOperator` from `@douyin-assistant/shared`.
- Produces:
  - `cloud-server`: `CLIENT_HEARTBEAT` persists `detectedQianchuanAavid` and `detectedQianchuanRoomId` onto in-memory `ConnectedOperatorClient` / `CloudOnlineOperator` returned by `/api/admin/overview` & `/api/admin/operators`; team config save runs `normalizeLiveAutomationConfig` on every store's `liveAutomationConfig` (clamping `maxConcurrent <= 2`, interval bounds, trimming empty comment lines).
  - `cloud-admin`: new `'liveAutomation'` sub-tab (`中控自动化`) inside `KnowledgeLibraryEditor.tsx` hosting `LiveAutomationEditor.tsx`, with one-click `从在线插件填入 aavid` suggestion from matching store's online operators and `保存并下发当前店铺` calling `onCommitState(..., { pushSectionsOverride: ['liveAutomation'], pushModeOverride: 'overwrite' })`, plus `#library?tab=liveAutomation` deep-link support in `App.tsx`.

- [ ] **Step 1: Write failing cloud-server tests in `apps/cloud-server/src/cloud-server.test.ts`**

Add tests asserting:
1. Saving a store's `liveAutomationConfig` (with comment groups, explain carousel `[1, 2, 4, 5]`, `qianchuanAavid: '1737597317264398'`, and out-of-bounds `maxConcurrent: 9`) persists normalized values (`maxConcurrent: 2`), includes `'liveAutomation'` in `buildEffectiveBundleForUser`, and embeds it in preconfigured extension ZIP `preconfig.json`.
2. `CLIENT_HEARTBEAT` carrying `detectedQianchuanAavid: '1737597317264398'` and `detectedQianchuanRoomId: '7724153917747055387'` is exposed on `/api/admin/operators` without mutating stored `teamConfig`.

- [ ] **Step 2: Run cloud-server tests to verify they fail**

Run: `pnpm --filter @douyin-assistant/cloud-server test`
Expected: FAIL on the new assertions.

- [ ] **Step 3: Implement cloud-server & cloud-admin updates**

1. Update `apps/cloud-server/src/index.ts` and `apps/cloud-server/src/store.ts` to normalize `liveAutomationConfig` on save/import and store `detectedQianchuanAavid`/`detectedQianchuanRoomId` on `ConnectedOperatorClient` from `CLIENT_HEARTBEAT`.
2. Create `apps/cloud-admin/src/components/LiveAutomationEditor.tsx` with 3 clear panels (定时发评话术组 + 批量粘贴 + `N/50` 字数超限提醒; 默认自动讲解轮播 + 1..66 序号编排; 数据大屏指标预设 + 千川 `aavid` 在线插件一键回填 + 福袋默认规则) and save+push action.
3. Wire `'liveAutomation'` into `KnowledgeLibraryEditor.tsx` (`LibrarySubTab`) and `App.tsx` (pass `onlineOperators` and parse `#library?tab=liveAutomation` deep link).

- [ ] **Step 4: Run full workspace verification (`test`, `typecheck`, `build`)**

Run: `pnpm test && pnpm typecheck && pnpm build`
Expected: ALL unit tests pass across `shared`, `extension`, `cloud-server`; zero TypeScript errors across all workspaces; full production build (`shared`, `ext`, `workbench`, `server`, `cloud-admin`, `cloud-server`) succeeds cleanly.

- [ ] **Step 5: Commit**

```bash
git add apps/cloud-server/src/index.ts apps/cloud-server/src/store.ts apps/cloud-server/src/cloud-server.test.ts apps/cloud-admin/src/components/LiveAutomationEditor.tsx apps/cloud-admin/src/components/KnowledgeLibraryEditor.tsx apps/cloud-admin/src/App.tsx
git commit -m "feat(cloud): add liveAutomation config sync, heartbeat aavid backfill, and cloud-admin editor"
```
