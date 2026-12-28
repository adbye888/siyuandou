# 直播中控台「中控宝替代模块」设计文档

- **日期**：2026-12-28
- **状态**：已通过内部架构自检，待用户最终审批
- **所属项目**：敬杰振林抖音直播中控辅助助手（`douyin-live-assistant`）
- **覆盖范围**：`packages/shared`、`apps/extension`（主 UI 为 Chrome Side Panel React）、`apps/cloud-server`、`apps/cloud-admin`

---

## 1. 背景与目标（Intent & Why）

当前团队直播间依赖付费商业软件「中控宝」（将于 `2026-12-30` 到期）完成实时数据盯盘与三项高频中控自动化操作。本项目将中控宝的 4 个高频核心能力作为**独立可开关的一等模块**集成进现有 Chrome MV3 扩展的 **Chrome 右侧侧边栏（`apps/extension/src/sidepanel/`）** 及云端团队后台，实现自研替代、按店铺云端统一下发并允许插件端现场临时微调，且与现有「互动答疑 / 暖场 / AI 弹幕与视觉识款讲解」无缝协同。

### 1.1 四大核心业务模块

1. **右侧实时数据面板**（对标中控宝右侧边栏，聚合罗盘直播大屏 + 巨量千川直播大屏）：
   - 顶部可自定义的核心主指标卡（默认「成交金额」）+ 2×3 副指标（如人均观看时长、新增粉丝数、成交人数、千次观看成交金额 GPM、千川消耗、1 小时净成交 ROI）。
   - 在线人数实时折线图。
   - 底部多视图切换：`流量渠道`（流量占比 + 成交占比，含直播推荐二级细分）、`销售量`（挂车商品销量/成交额排行与快捷讲解）、`千川投放`（消耗/ROI/核心转化漏斗）。
2. **定时自动发评**：
   - 自动发评总开关、是否常驻（下一场开播是否保持开关状态）、评论间隔（秒）、循环间隔时长（秒）、发评顺序（按序 / 随机）、发评组切换与管理（云端统一管 + 插件端允许现场临时微调）、选择自动置顶第 N 号评论、50 字上限实时提醒。
3. **自动讲解设置（与现有 AI 讲解插队协作）**：
   - 单商品讲解模式：`一直讲` 或 `每 X 秒弹一次，一次持续 Y 秒`。
   - 附加联动开关：`自动提词`、`自动发送卖点`、`自动置顶`（将发出的卖点评论置顶）。
   - 多商品自动轮播：按序 / 随机、重新轮播、支持「指定商品轮播」和「指定序号（1..N）轮播编排」。
   - **插队协作**：与现有 `AutoExplainController`（真实买家弹幕求讲 + AI 视觉识款）协同——平时跑定时轮播，买家点名求讲或视觉识款触发时自动暂停轮播、优先讲目标款，结束后自动恢复轮播。
4. **自动发福袋**：
   - 重点支持 **多福袋循环**（兼容抖音单场同时开启最多 2 个活动的规则），同时支持单循环发放与旧版按列表循环。
   - 待开始福袋按奖品+口令+时长归类统计剩余数量、间隔时间（秒）、单条立即发放、刷新列表、批量复制（含批量复制记录）与批量删除。

---

## 2. 目标、非目标与反目标（Goals / Non-Goals / Anti-Goals）

### Goals
- 在现有 **Chrome 右侧侧边栏（`apps/extension/src/sidepanel/main.tsx`，React）** 中为 `live_control` 模式构建「顶部迷你数据条 + 三大自动化状态总开关 + 三主视图（`实时数据` / `中控自动化` / `互动答疑`）」；页内悬浮抽屉 `drawer.ts` 保持当前默认隐藏的兼容状态，不重复开发两套 UI。纯中控宝模式电脑可在侧边栏本机偏好中将默认首屏设为 `实时数据`。
- 通过 `packages/shared` 的 `StoreProfile.liveAutomationConfig` 打通 `cloud-server` 与 `cloud-admin`，支持老板/运营按店铺统一维护发评话术组、默认讲解轮播配置、数据指标预设与千川 `aavid`，经现有 WebSocket 实时下发并随预配置插件包打包；同时允许插件端现场临时增改话术与参数（仅作用于本机，不污染全店，待下次云端覆盖下发时以云端为准）。
- 严格遵守平台风控边界：**零逆向、零伪造 `a_bogus`/`msToken` 签名**；全链路具备人工避让、未开播停机、连续失败熔断保护。

### Non-Goals
- **不做「自动置底」**（福袋发放后将实物奖品添加到商品列表底部——业务已确认不使用）。
- **不拆分为第二个独立 Chrome 插件**（业务已确定集成在现有插件内）。
- **不在页内悬浮抽屉 `drawer.ts` 中重复实现本套中控宝 UI**（用户已确认全部做在 Chrome 右侧侧边栏）。
- **不改变前台直播间 (`live.douyin.com`) 的「只填不发」原则**：自动点击发送/讲解/发福袋能力仅在商家中控台 (`fxg.jinritemai.com` / `buyin.jinritemai.com`) 且操作员显式开启对应总开关后生效。
- **不引入本地常驻守护进程**（保持纯插件解压即用 + 云端预配置下发架构）。

### Anti-Goals（即使功能跑通也算失败的红线）
- **抢占人工输入框**：操作员正在中控台手动打字或处于 `@回复` 某买家状态时，定时发评或自动发卖点绝不能清空、覆盖或误发人工文本。
- **双讲解引擎互抢打架**：定时轮播与 AI 弹幕/视觉识款讲解同时开启时，绝不能出现轮播强行「取消讲解」打断刚切过去的买家求讲商品，也不能出现 AI 任务结束后额外切回默认款导致与轮播二次打架或死锁。
- **跨场次/云端推配置误启动**：`是否常驻` 关闭时进入新直播间不得自动开跑；云端后台下发配置时绝不远程强行打开现场未开启的自动化开关，也不得覆盖单台电脑的默认首屏偏好或正在直播中的福袋选择。
- **高频刷屏或异常死循环**：周期弹卡（每 19 秒一次）开启「自动发送卖点」时绝不能把同一句卖点每分钟发 3 遍导致限流；连续失败、验证码弹窗或房间 `未开播` 时必须立即熔断暂停。

---

## 3. 实测技术约束与已验证接口契约（2026-12-28 实机只读实测）

设计前已在 egolite 中对正在开播的真实直播间（`振林家具旗舰店`，`room_id=7724153917747055387`，`aavid=1737597317264398`）的三个页面完成了纯只读实测，具体契约与约束如下：

### 3.1 实测可行性矩阵

| 目标系统 / 接口 | 无签名后台直调（等价 Service Worker） | 页面内原生 `secsdk/mssdk` 上下文 | 结论 |
|---|---|---|---|
| **罗盘** `core_data` / `product` / `five_min_data` | ❌ `11001 网络不稳定` / `10001010A 当前环境存在风险` | ✅ `200 / st:0` 完整 JSON | 强校验 `a_bogus`/`msToken`，**必须由罗盘页 MAIN world 桥接** |
| **罗盘** `blend_trend_v3`（在线趋势）& `live_base_info` | ✅ `200 / st:0` 完整 JSON | ✅ `200 / st:0` | 无罗盘标签页时也可由后台直拉在线曲线与开播状态 |
| **千川** `POST /ad/api/data/v1/common/statQuery` & `GET /ad/api/v1/account/user/info` | ✅ **全部 `200` 完整 JSON**（无需 `a_bogus` 和 `X-CSRFToken`，仅需登录 Cookie + `aavid` + `room_id`） | ✅ `200`（页面每 ~6s 自动轮询） | 记住一次 `aavid` 后**平时无需常开千川标签页**，后台直拉消耗、1h ROI、一级渠道与漏斗 |
| **超级福袋** `/api/buyin/marketing/draw/search` | ❌ 即使带 `X-Ecom-Platform-Source: fxg\|live`，无签名仍报 `10001010A` | ✅ 在 `fxg.jinritemai.com` 本页内带 `X-Ecom-Platform-Source: fxg\|live` 经页面 `secsdk` 正常返回 | **中控台本页自带 `secsdk`**，无需额外开标签页，在本页 MAIN world + 原生抽屉内完整运作 |

### 3.2 已验证接口契约明细

1. **罗盘核心指标（Compass MAIN world 内 `window.fetch`）**
   - `GET /compass_api/shop/live/live_screen/core_data?room_id={roomId}&index_selected=pay_amt,watch_pay_ucnt_ratio,live_online_ucnt,avg_watch_duration,live_follow_ucnt,pay_ucnt,gpm&version=qc`
   - 响应结构：`{ st: 0, data: { pay_amt, pay_amt_all, real_pay_amt, core_data: [{ index_name, index_display, value: { unit, value } }] } }`
   - 单位规范（已实测核对）：`unit === "price"` 为**分**（如 `1771901` = `¥17,719.01`，除以 100）；`unit === "ratio"` 为 **0~1 小数**（如 `0.006757` = `0.68%`，乘以 100）；`unit === "time"` 为**秒**（如 `139` = `2分19秒`）。
2. **罗盘在线趋势与基础信息（支持后台直调及页面内调用）**
   - `GET https://compass.jinritemai.com/compass_api/content_live/shop/live_screen/blend_trend_v3?date_type=16&room_id={roomId}&index_selected=online_user_cnt,new_pay_amt&vertical_order=anchor,warn,record,bless,product,ad&version=qc` → 返回 `data.trends`、`data.intervals`。
   - `GET https://compass.jinritemai.com/compass_api/shop/live/live_screen/live_base_info?room_id={roomId}` → 返回 `live_status`（`2`=直播中）、`live_start_ts`、`live_start_time`、`nickname`、`server_cur_ts`。
3. **巨量千川 `statQuery`（支持后台直调及千川页被动监听）**
   - `POST https://qianchuan.jinritemai.com/ad/api/data/v1/common/statQuery?reqFrom={reqFrom}&aavid={aavid}&gfversion=1.0.0.435`
   - 三个已验证 `DataSetKey`：
     - `reqFrom=commonMetricCard` → `DataSetKey: "board_roi2_overview_conf_next"`，指标含 `stat_cost_for_overall_roi2`（综合成本，单位元）、`total_pay_order_count_realtime_for_roi2`（整体成交订单数）、`total_live_pay_order_gpm_realtime_for_roi2`（GPM，单位元）、`live_watch_to_pay_rate_for_roi2`（观看成交转化率，已为百分数如 `0.65`）、`total_cost_per_pay_order_realtime_for_roi2`（订单成本，元）、`room_pack_online_user_count`（实时在线）、`total_show_to_watch_rate_for_roi2`（曝光观看率，百分数）、`live_watch_ucount_for_roi2`（观看人数）及 1 小时净成交金额/ROI 字段。
     - `reqFrom=sourceChannel` → `DataSetKey: "board_roi2_source"`，`Dimensions: ["combined_first_compass_entrance_code"]`，`Metrics: ["total_live_watch_cnt_for_roi2", "total_live_pay_amt_for_roi2"]`，返回各一级渠道观看次数与成交金额（前端计算占比）。
     - `reqFrom=funnelModule` → `DataSetKey: "board_roi2_funnel_core"`，返回曝光次数、曝光观看率、观看次数、商品点击转化率、成交订单数。
   - **请求体模板策略（设计决策 / Our Call）**：千川 `statQuery` 的完整 `Filters.Conditions`（房间与时间过滤）以页面首次被动捕获的真实请求体为模板缓存（替换动态 `room_id` / `aavid`），同时在 `service-worker.ts` 复用现有 `declarativeNetRequest` 动态规则为 `qianchuan.jinritemai.com` / `compass.jinritemai.com` 后台直调补齐 `Referer` 并移除扩展 `Origin`；若后台直调遇到非 200 或未缓存模板，自动降级提示打开一次千川大屏完成初始化或被动同步。
4. **大屏深链模板（用于「一键后台打开大屏」）**
   - 罗盘大屏：`https://compass.jinritemai.com/screen/live/shop?live_room_id=${roomId}&source=dd#data`
   - 千川大屏：`https://qianchuan.jinritemai.com/board-next?live_room_id=${roomId}${aavid ? `&aavid=${aavid}` : ''}&ad_origin=1&fromScene=luopan`
5. **超级福袋查询接口（`fxg.jinritemai.com` MAIN world + `X-Ecom-Platform-Source: fxg|live`）**
   - 待开始列表（`act_status=1`）：`GET /api/buyin/marketing/draw/search?_bid=mcenter_buyin&_luckybag_bid=buyin_luckybag&from_platform=pc&page={page}&size=20&activity_id=&act_status=1&prize_name=&act_type=100`
   - 投放中活动（`act_status=2`）：`GET /api/buyin/marketing/draw/search?_bid=mcenter_buyin&_luckybag_bid=buyin_luckybag&from_platform=pc&page=1&size=10&activity_id=&act_status=2&act_type=0&search_scene=1`
   - 原生抽屉容器：`.index-superLuckyBagDrawer--pqiAJ`（内含「投放中的活动」倒计时与待开始列表的「开始活动」「复制」按钮）。
6. **中控台讲解时序与控件（已实测）**
   - 实测中控宝「每 10 秒弹一次，一次持续 9 秒」的真实节奏为：**点击「讲解」→ 持续 9 秒 → 点击「取消讲解」→ 等待 10 秒 → 切下一个商品**。
   - 评论区：`#input-comment-block-id textarea`（50 字硬上限）、`发布后置顶` checkbox、`.inputSuffix-d44d4b`（「发布」按钮，空值时带 `isDisabled-`）、已发评论行悬停后右侧「置顶」按钮。
   - 商品 React Fiber：`elastic_title`（卖点文案）、`has_prompt`、`in_prompt`、`curRoomId`、`livingPromotionId`、`list`。

---

## 4. 架构方案对比与选型（Approaches）

### 方案一（已选定 · 增强版）：混合原生态桥接架构
- **数据层三层聚合**：中控台本页基础数据/商品销量（0 额外标签）+ Service Worker 无签名直拉千川 `statQuery` 与罗盘 `blend_trend_v3`（0 额外标签）+ 后台挂 1 个罗盘大屏标签页通过 MAIN-world 桥补全 `core_data` 与二级细分流量渠道。
- **执行层**：发评、讲解轮播全程走中控台原生受控交互；超级福袋复用中控台本页 `secsdk` 上下文（带 `X-Ecom-Platform-Source: fxg|live`）静默监测，发放/复制/删除采用「本页签名接口优先 + 原生抽屉受控点击兜底」双通道。
- **表现层 & 云端层**：全部主 UI 做在现有 **Chrome 右侧侧边栏（React）**，经 `service-worker.ts` 与中控台 content script 双向 IPC 同步状态；`StoreProfile.liveAutomationConfig` 打通 `cloud-server` 与 `cloud-admin`。
- **取舍**：零风控签名伪造、React 侧边栏开发与维护效率高且与现有答疑界面浑然一体；仅在需要罗盘专业版二级流量渠道时需在后台挂 1 个罗盘大屏标签页。

### 方案二（实测已证伪）：纯后台私有 API 裸调
- 2026-12-28 实测证实罗盘 `core_data`/`product`/`five_min_data` 与超级福袋 `draw/search` 在脱离页面 `secsdk` 时全部返回 `10001010A 当前环境存在风险` 或 `11001`，硬逆向不可持续且风险过高；实测中确认可用的千川 `statQuery` 与罗盘 `blend_trend_v3` 无签名直调能力已吸收进方案一。

### 方案三（已淘汰）：本地 Node 守护进程调度
- 需要每台中控电脑额外运行本地 Node 服务，破坏现有纯插件 + 云端预配置包的轻量化分发模式。

---

## 5. 详细系统设计

### 5.1 共享数据模型与云端/本机边界（`packages/shared`）

在 `packages/shared/src/types.ts` 定义类型，并新建 `packages/shared/src/live-automation.ts` 提供默认值、归一化函数、轮播序列与福袋分组纯函数。

#### A. 云端店铺模板配置（存入 `StoreProfile.liveAutomationConfig`，随 `'liveAutomation'` 段下发）

```ts
export type LiveDataMetricKey =
  | 'gmv'
  | 'user_pay_amt'
  | 'avg_watch_duration'
  | 'new_fans'
  | 'pay_users'
  | 'gpm'
  | 'online_users'
  | 'watch_pay_rate'
  | 'click_pay_rate'
  | 'exposure_watch_rate'
  | 'qc_cost'
  | 'qc_roi_1h'
  | 'qc_pay_amt_1h'
  | 'qc_order_cost';

export interface LiveDataPanelDefaults {
  primaryMetric: LiveDataMetricKey;
  secondaryMetrics: Array<LiveDataMetricKey | null>; // 固定 6 槽
  defaultDetailTab: 'traffic' | 'sales' | 'qianchuan';
  qianchuanAavid?: string;
  refreshIntervalSec: number; // 默认 5，范围 3~30
}

export interface AutoCommentGroup {
  id: string;
  name: string;
  items: string[]; // 单条建议 <= 50 字
  updatedAt: number;
}

export interface AutoCommentTemplateConfig {
  persistent: boolean;       // 下一场直播是否默认保持开关状态，默认 false
  intervalSec: number;       // 单条间隔秒数，默认 60 (5~600)
  cycleIntervalSec: number;  // 一轮结束循环等待秒数，默认 60 (5~1800)
  order: 'sequential' | 'random';
  activeGroupId: string;
  autoPinIndices: number[];  // 1-based 自动置顶序号，如 [1]
}

export interface ExplainCarouselTemplateConfig {
  persistent: boolean;
  singleMode: 'continuous' | 'periodic';
  intervalSec: number;            // 取消讲解后等待秒数，默认 10 (3~300)
  durationSec: number;            // 单次讲解持续秒数，默认 9 (3~300)
  autoPromptBoard: boolean;       // 自动提词
  autoSendSellingPoint: boolean;  // 自动发送卖点
  autoPinSellingPoint: boolean;   // 自动置顶卖点评论
  multiEnabled: boolean;
  order: 'sequential' | 'random';
  loopRestart: boolean;
  selectionMode: 'by_product' | 'by_index';
  selectedProductIds: string[];
  selectedIndices: number[];      // 如 [1, 2, 4, 5]
  interleaveWithAiExplain: boolean; // 默认 true
}

export interface AutoLuckyBagTemplateConfig {
  persistent: boolean;
  intervalSec: number; // 默认 3 (1~120)
  mode: 'single_loop' | 'multi_loop' | 'list_loop'; // 默认 'multi_loop'
  maxConcurrent: number; // 1~2，多循环默认 2
}

export interface LiveAutomationConfig {
  dataPanel: LiveDataPanelDefaults;
  commentGroups: AutoCommentGroup[];
  autoComment: AutoCommentTemplateConfig;
  explainCarousel: ExplainCarouselTemplateConfig;
  autoLuckyBag: AutoLuckyBagTemplateConfig;
}
```

#### B. 本机运行态与单机覆盖（存本机 `chrome.storage.local` 键 `jjzl_live_automation_runtime_v1`，**绝不被云端推送抹除**）[设计决策 / Our Call]

按 `storeId` 隔离保存每台电脑的现场状态：
```ts
export interface LiveAutomationLocalRuntime {
  /** 本机默认首屏页签：纯中控宝电脑可设为 'data'，答疑电脑设为 'workspace' */
  defaultConsoleTab: 'data' | 'automation' | 'workspace';
  /** 本机当前运行开关（绝不因云端推送而被远程强开/强关） */
  running: {
    autoComment: boolean;
    explainCarousel: boolean;
    autoLuckyBag: boolean;
  };
  /** 上次运行时的真实 roomId，用于判断是否进入新场次执行 persistent 规则 */
  lastRoomId: string;
  /** 现场对发评组的临时微调补丁（仅本机生效；当云端下发新版本 liveAutomation 且模式为 overwrite 时按云端刷新并提示） */
  localCommentGroupsOverride?: {
    baseCloudVersion: number;
    groups: AutoCommentGroup[];
  };
  /** 本场选中的单品/轮播或福袋模板指纹（每场福袋活动不同，纯本机态） */
  sessionOverrides: {
    singleExplainProductId?: string;
    singleExplainLinkIndex?: number;
    selectedLuckyBagTemplateKeys: string[];
    commentCursor: number;
    carouselCursor: number;
  };
  /** 批量复制记录与近期运行日志（上限各 50 条） */
  luckyBagCopyLogs: Array<{
    id: string;
    timestamp: number;
    prizeName: string;
    requestedCount: number;
    succeededCount: number;
    failedCount: number;
    status: 'done' | 'aborted' | 'failed';
  }>;
}
```
- **跨场次常驻语义（`是否常驻`）**：当 `curRoomId` 切换为新的真实直播间 ID 时，逐模块检查 `persistent`——`false` 则自动将 `running[mod] = false`；`true` 则保留原 `running[mod]` 并在检测到 `liveStatus === '直播中'` 后恢复。
- **云端下发与现场微调策略（用户已确认）**：
  - 云端后台保存并推送 `'liveAutomation'` 段时，热更新 `StoreProfile.liveAutomationConfig`；若本机存在旧版本 `localCommentGroupsOverride` 且本次为云端 `overwrite` 推送，则清除过期本机补丁并弹 toast 提示「已同步云端最新发评话术组」，**但始终保留 `running` 开关、`defaultConsoleTab` 及 `selectedLuckyBagTemplateKeys`**。
  - 中控在侧边栏现场临时修改发评组后立即写入 `localCommentGroupsOverride` 并实时热加载到发评器，不自动回写云端以免污染其他门店/电脑；面板提供「恢复云端默认话术组」按钮。

---

### 5.2 Chrome 右侧侧边栏 UI 与三端 IPC 通信（`apps/extension`）

#### 三端职责分工
1. **Side Panel（`apps/extension/src/sidepanel/`，React）**：全部视觉与配置主界面。
   - 新增独立组件以防 `main.tsx` 继续膨胀：
     - `LiveDataPanel.tsx`（图 1 风格深色数据面板 + 指标选择器 + SVG 在线人数折线 + 流量渠道/销售量/千川漏斗）
     - `LiveAutomationPanel.tsx`（三大子卡片/弹窗：`定时自动发评`、`自动讲解设置`、`自动发福袋` + 实时运行日志）
     - `LiveConsoleTopStrip.tsx`（顶部常驻迷你数据条 + `[● 发评]` `[● 讲解]` `[○ 福袋]` 快捷总开关 + 三页签切换条 `实时数据 | 中控自动化 | 互动答疑`）
   - 仅当当前激活标签为 `live_control` 时显示上述融合顶栏与三页签；在 `live_room`（前台 `live.douyin.com`）下保持现有答疑/暖场侧边栏不变。
   - 当用户处于 `中控自动化` 或 `实时数据` 页签时，可通过 `settings` 页的「中控台默认首屏」选项一键把该电脑设为纯中控宝首屏（默认打开 `实时数据`）。
2. **Service Worker（`apps/extension/src/background/service-worker.ts`）**：
   - 作为唯一的状态枢纽与数据聚合中心（`LiveDataAggregator`）：
     - 接收并聚合来自中控台 content script、罗盘桥、千川桥以及 SW 后台直拉的实时数据，按 `roomId` 缓存并实时广播 `LIVE_AGGREGATED_DATA_UPDATE` 给 Side Panel。
     - 转发 Side Panel 与中控台 tab 之间的控制命令（`LIVE_AUTO_CMD`：`toggle_module` / `update_config` / `refresh_lucky_bags` / `start_lucky_bag_now` / `batch_copy_lucky_bags` / `batch_delete_lucky_bags` / `manual_explain` / `resume_carousel_now`）与运行态快照（`LIVE_AUTO_SNAPSHOT`）。
     - 管理「一键后台打开罗盘/千川大屏」（`chrome.tabs.create({ url, active: false })`）与 `declarativeNetRequest` 动态规则（为直调 `qianchuan`/`compass` 规范 `Referer`/移除 `Origin`）。
     - **千川 `aavid` 上行回填路径（设计决策 / Our Call）**：当 `qianchuan-content.js` 捕获到 `aavid` 后，SW 存入本机该店铺缓存，并随现有 `CLIENT_HEARTBEAT` 上报 `{ detectedQianchuanAavid, detectedQianchuanRoomId }` 到 `cloud-server` 的 `CloudOnlineOperator`；`cloud-admin` 在对应店铺的 `aavid` 输入框旁显示「从在线插件一键填入 (`1737597317264398`)」按钮，由管理员确认保存后才写入店铺配置并下发，避免多店浏览器串号污染。
3. **Content Scripts & MAIN-World Bridges**：
   - `fxg.jinritemai.com` / `buyin.jinritemai.com`：运行 `AutoCommentController`、`ExplainCarouselController`、`ExplainArbitrator`、`AutoLuckyBagController`（以及现有 `AutoExplainController`、`LiveControlObserver`），统一通过 `live-control-page-bridge.ts` 读取商品 `elastic_title`/`has_prompt` 与本页签名福袋数据。
   - `compass.jinritemai.com/screen/live/*`：新增 `compass-page-bridge.ts`（MAIN world）+ `compass-content.ts`（ISOLATED），被动监听页面 `fetch`/`XHR` 响应并每 10s 通过本页签名 `window.fetch` 补拉 `core_data` 及二级流量渠道数据，推给 SW。
   - `qianchuan.jinritemai.com/board-next*`：新增 `qianchuan-page-bridge.ts`（MAIN world）+ `qianchuan-content.ts`（ISOLATED），提取 `aavid` 与 `statQuery` 请求模板，被动转发实时指标给 SW。

---

### 5.3 模块 2：定时自动发评（`auto-comment-controller.ts`）

- 在 `apps/extension/src/content/live-control-filler.ts` 新增显式受控函数 `publishLiveControlComment(text, { pinAfterPublish, deferIfHumanActive })`（与现有人工确认填入 `fillLiveControlChatInput` 完全分离）：
  1. **人工避让**：检测 `#input-comment-block-id textarea` 是否聚焦、是否非空、是否处于 `replyMode-`（`@回复` 模式）、或距离上次真实人工键盘输入 `< 4000ms`；命中任一条件立即返回 `deferred: true`，3 秒后重试，绝不覆盖人工文本。
  2. **50 字安全适配与写入**：复用 `fitLiveControlReplyText('', text, 50)`。
  3. **自动置顶精准控制**：发送第 `k` 条（1-based）前，调用 `setLiveControlPinAfterPublish(autoPinIndices.includes(k))` 显式勾选或取消「发布后置顶」。
  4. **触发发送与置顶兜底**：点击 `#input-comment-block-id .inputSuffix-d44d4b`（非 `isDisabled-`），1.5s 内轮询确认 textarea 清空；若需置顶但原生复选框缺失，则在 `[class*="commentList-"]` 最新主播消息中匹配本条文本，派发 `mouseenter` 点击其右侧「置顶」按钮（匹配用户截图）。
- **循环与保护**：按序或 Fisher-Yates 不重复随机发完一组后等待 `cycleIntervalSec` 再开启下一轮；`未开播` 自动挂起；连续失败 3 次或出现验证码弹窗自动熔断暂停并向 Side Panel 推送告警。

---

### 5.4 模块 3：自动讲解轮播 + `ExplainArbitrator` 插队协作（`explain-carousel-controller.ts`）

- **底层动作（`live-control-actions.ts`）**：
  - 复用 `clickLiveControlExplainButton` 启动讲解；新增 `clickLiveControlCancelExplainButton`（精准点击当前 `讲解中` 行的 `取消讲解` 并校验状态回落）；新增 `sendLiveControlAnchorPromptBoard`（写入左侧主播看板输入框并点 `.sendButton-dbb74e`）。
- **单品模式目标选定（设计决策 / Our Call）**：
  - `multiEnabled === false` 时，若用户在侧边栏指定了单品则锁定该品；否则在开启开关瞬间自动锁定当前处于 `讲解中` 的商品（若直播期间操作员手动点击了另一个商品的「讲解」，自动平滑切换锁定到新商品，同时区分并忽略控制器自身发起的 `取消讲解` 波动）。
- **周期弹卡时序与卖点/提词防刷屏频率（设计决策 / Our Call）**：
  - `continuous`（一直讲）：每 15s 巡检一次，仅在意外掉讲解时补点。
  - `periodic`（每 `intervalSec` 秒弹一次、持续 `durationSec` 秒）：`点讲解` → 保持 `durationSec`（默认 9s）→ `点取消讲解` → 等待 `intervalSec`（默认 10s）→ 推进下一拍。
  - **防刷屏节流**：当开启 `autoSendSellingPoint`（及可选 `autoPinSellingPoint`）或 `autoPromptBoard` 时，**仅在切换至不同商品时触发一次**；若单品循环重复同一商品，强制至少 `60s` 冷却才重发一次，绝不在 19 秒周期里刷屏触发限流。文案优先级：`elastic_title`（商品自带卖点）→ `StoreProfile.products[].sellingPoints` → 商品标题（均为空则静默跳过）。
- **与 `AutoExplainController` 的插队协作规则（`ExplainArbitrator`，设计决策 / Our Call）**：
  1. **抢占条件**：仅当 `AutoExplainController` 进入**实质执行态**（`countdown` 且模式非 `manual_only`、`holding`、`verifying`）时持有锁 `owner = 'ai_danmaku'`；`manual_only` 仅提醒态与长期未点的 `proposal` 弹窗**不阻塞轮播**。
  2. **让位保护**：`ExplainCarouselController` 检测到被抢占后立即切为 `yielded_to_ai`，立刻清除当前 `holding`/`waiting` 定时器（绝不误取消买家刚求讲的商品），保留轮播游标。
  3. **禁止双切回打架**：当 `ExplainCarouselController` 处于激活让位状态时，`AutoExplainController.performReturnToDefault()` **抑制点击 `defaultMainLinkIndex`**，而是直接结束任务并释放锁；3 秒稳定后由轮播引擎平滑接管下一拍（同时 `waitingCameraReturn` 在轮播让位期间增加默认 180 秒安全超时上限，且侧边栏提供「立即恢复轮播」按钮防止永久卡死）。

---

### 5.5 模块 4：自动发福袋（`auto-luckybag-controller.ts`）

- **静默监测**：`live-control-page-bridge.ts` 新增 `SNAPSHOT_LUCKY_BAGS` 命令，利用中控台本页 `secsdk` + `X-Ecom-Platform-Source: fxg|live` 分页查询 `act_status=1`（待开始）与 `act_status=2`（投放中），在 `packages/shared/src/live-automation.ts` 中按 `(prizeName, conditionText, drawDurationMin, prizeValue, prizeCount)` 归类统计 `剩余福袋数量`。
- **多循环（主力模式）与单循环调度**：
  - 每 5 秒轮询（投放中倒计时 ≤ 3 秒时切 1.5 秒高频监测）。
  - 目标并发数：`multi_loop` 为 `Math.min(maxConcurrent, 2)`（严守抖音同时最多 2 个上限），`single_loop` / `list_loop` 为 `1`。
  - 出现空位后等待 `intervalSec`（默认 3 秒）→ 二次复核空位仍在 → 从所选模板剩余队列取队首（多模板时优先补当前未在投的模板）→ 经双通道执行器触发发放（主通道为本页签名接口，兜底为自动打开 `.index-superLuckyBagDrawer--pqiAJ` 定位 `activity_id` 点击「开始活动」并关闭抽屉）→ 1.5 秒后复查 `act_status=2` 确认成功。
  - 待开始队列归零时自动关闭 `running.autoLuckyBag` 并弹提示「循环福袋已用尽，开关已自动关闭」；连续失败 3 次或未开播自动熔断。
- **批量复制与批量删除**：
  - 选中模板/条目后弹窗输入复制份数（1~50），以 `600ms~900ms` 节流逐条执行（可随时中止），结果写入 `luckyBagCopyLogs` 并在「批量复制记录」子页签展示；批量删除需二次确认弹窗后节流执行。

---

### 5.6 云端服务端与管理后台（`apps/cloud-server` & `apps/cloud-admin`）

1. **`apps/cloud-server`**：
   - `store.ts` / `index.ts`：接入 `packages/shared` 的 `'liveAutomation'` section，自动支持店铺持久化、备份导出、预配置插件包打包及 WebSocket 局部段下发；服务端对间隔下限、最大并发福袋数（≤ 2）、空话术清洗做边界校验。
   - 在 `CloudOnlineOperator` 与 `CLIENT_HEARTBEAT` 中新增只读字段 `detectedQianchuanAavid?: string` 与 `detectedQianchuanRoomId?: string` 供后台回填提示。
2. **`apps/cloud-admin`**：
   - 在 `KnowledgeLibraryEditor.tsx` 的店铺子页签新增 **`中控自动化`**（`LibrarySubTab` 扩展 `'liveAutomation'`）：
     1. **定时发评话术组**：新建/重命名/删除组、逐条与批量按行编辑、实时 `N/50` 字数标红提醒、默认置顶序号、间隔与顺序设置。
     2. **默认自动讲解轮播**：一直讲 / 周期弹卡（X/Y 秒）、1..66 快捷序号点选编排、卖点/置顶/提词及插队协作默认开关。
     3. **数据面板 & 福袋默认设置**：店铺千川 `aavid`（带在线插件自动采集一键填入按钮）、主/副指标默认预设、默认多/单循环与间隔秒数。
   - 点击「保存并立即下发到当前店铺」调用 `onCommitState(..., { pushSectionsOverride: ['liveAutomation'], pushModeOverride: 'overwrite' })`。
   - 插件侧边栏内「去后台管理发评组 >」链接：已登录云端则打开后台对应店铺页签；未登录或需现场应急修改时，直接在侧边栏展开本机临时编辑器。

---

## 6. 留给实施者的事项与交付节奏（What's Left to the Builder）

1. **视觉样式**：在 `apps/extension/src/sidepanel/sidepanel.css` 中还原图 1 的深紫/深灰数据面板卡片与图 4–7 表单弹窗风格，确保在 340px~420px 标准 Chrome Side Panel 宽度下紧凑易读、无横向溢出。
2. **两处首步现场被动抓包核验**（仅在动工对应阶段前做 1 次只读抓取并固化为测试 Fixture）：
   - 罗盘二级流量渠道明细接口（`直播推荐` 下的推荐feed/直播广场/同城等）精确 path 与 JSON 节点名。
   - 超级福袋「开始活动 / 复制 / 删除」原生写接口的精确 path/payload（若存在弹窗或额外校验则默认走原生抽屉受控点击通道确保稳定）。
3. **三阶段可灰度交付节奏**：
   - **阶段 1**：`packages/shared` 数据模型/合并规则/单测 + `cloud-server` 校验与心跳 `aavid` 字段 + Side Panel 三页签融合外壳 + **模块 1（右侧实时数据面板：罗盘+千川三层聚合）**。
   - **阶段 2**：**模块 2（定时自动发评 + 人工避让 + 置顶）** + **模块 3（自动讲解周期弹卡/轮播 + `ExplainArbitrator` 插队协作）**。
   - **阶段 3**：**模块 4（自动发福袋：多/单循环 + 批量复制/删除）** + **`cloud-admin`「中控自动化」后台页** + 全量单元测试与 egolite 实机联调验收。
