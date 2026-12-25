# 直播间录音、腾讯云多账号 ASR 额度监控与 AI 主播话术优化工坊设计文档

- **日期**：2026-12-25
- **状态**：待最终审批（Ready for Approval）
- **涉及模块**：`packages/shared`、`apps/extension`、`apps/cloud-server`、`apps/cloud-admin`

---

## 1. 意图与背景（Why）

当前系统已具备抖音直播间公屏监听、抖店/百应中控台商品与成交漏斗同步、商品参数知识库（价位、材质、尺寸、卖点、禁承诺红线）以及基于公屏弹幕的 AI 答疑/暖场优化，但尚未采集直播间内信息密度最高的维度——**主播口播声音**。

本设计补齐「**直播间音频采集 → 腾讯云多账号语音转文字 → 结合自家真实价位、商品属性与禁承诺红线，产出可直接照念的高转化主播口播脚本**」的闭环，统一支持两类核心运营场景（场景 C）：
1. **自家直播间复盘（`own_review`）**：将自家主播真实口播与同时段中控台讲解款、公屏真实买家高频提问、商品转化漏斗结合，定位漏讲卖点与客单价抗性，直接改写优化主播口播脚本。
2. **同行/爆款直播间拆解仿写（`competitor_deconstruct`）**：内录任意抖音同行直播间，抽离对方的留人、痛点放大、价值锚点与逼单结构，剥离同行原参数并严格套入自家真实商品价位、材质尺寸与禁承诺红线，改写成自家主播可直接照念的新口播脚本。

在成本与团队治理上，业务方拥有**多个腾讯云账号**（单账号每月赠送 5h 极速版 + 10h 录音文件识别免费资源包，后付费默认关闭），系统需要：
- **免 COS 零额外成本吃满 15h/月/账号**；
- **后台集中配置多个腾讯云 API 账号、实时监控剩余额度、额度耗尽自动轮询切号**；
- **默认仅管理员可录，同时支持后台按员工精细放开或收回录音权限，确保额度可控**。

---

## 2. 目标、非目标与反目标

### 目标（Goals）
1. **双模式直播间内录**：插件端在抖音直播间页一键无感内录（支持本机静音内录不吵人），在中控台页也可通过原生标签页选择器直接发起录制；支持「自家复盘 / 同行拆解」双模式，自家模式自动关联中控台当前讲解款信息。
2. **免 COS 双引擎吃满免费额度**：16kHz 单声道 WAV + 静音边界智能切片（60~90 秒，单段 ≤ 2.88MB 二进制 / ≤ 3.84MB Base64），同时兼容腾讯云「录音文件识别极速版（5h/月）」与「录音文件识别标准版 Base64 直传（10h/月）」。
3. **多账号池实时额度监控与自动轮询故障转移**：后台管理多个腾讯云账号（增删改查、排序、启停、一键测通、手动校准已用量、解除熔断）；月度自动重置额度账本，支持多种轮询策略，单账号/引擎耗尽或报错时自动熔断并无缝切换下一可用节点。
4. **场景 C 双模式 AI 主播口播优化**：结合店铺商品库（价位金额、材质、尺寸、颜色、售后、核心卖点）与禁承诺红线，产出结构拆解、痛点/漏讲诊断、分段新版主播口播脚本，支持导出提词稿及一键沉淀到店铺 FAQ/快捷话术库。
5. **严格的后台权限治理**：保持 `cloud-admin` 仅限管理员登录，默认仅管理员具备直播录音权限；管理员可在「员工账号管理」为指定员工单独放开/收回插件端录音权限；腾讯云多账号密钥与轮询配置默认仅超级管理员可管，可按需授权给核心管理员。

### 非目标（Non-Goals）
- 本期**不实现**腾讯云 WebSocket 实时语音流字幕提词（5h/月实时包留作后续按需扩展）。
- 本期**不实现**腾讯云 TTS 语音合成示范播报（现有 TTS 免费包可作为二期扩展）。
- 本期**不要求**员工启动本地 `apps/server`（3880 端口），所有团队录音与 ASR 调度统一经由 `apps/cloud-server`。
- 本期**不向普通员工开放 `cloud-admin` 登录**（已确认选项 1A）。
- 本期**不在全池额度耗尽后继续囤积未识别音频到服务器**（已确认选项 2A）。

### 反目标（Anti-Goals）
- **严禁将腾讯云 `SecretKey` 下发到浏览器插件或管理后台前端**：密钥仅落盘在 `cloud-server`，前端只返回脱敏 SecretId 与连通状态。
- **严禁忘记关录音或全池耗尽时无限烧额度/囤磁盘**：全池耗尽时后端返回明确 `ASR_POOL_EXHAUSTED` 并由插件立即自动停录；同时启用连续静音自动停录与单场时长封顶保护。
- **严禁 AI 编造虚假低价或触犯禁承诺红线**：输出脚本必须锚定店铺真实商品参数并通过现有 `forbiddenPhrases` 红线扫描标红/拦截。
- **严禁影响现有公屏监听、自动讲解与保活主链路**：录音启停与异常必须完全隔离，不阻塞弹幕抓取、AI 起草或导致 Service Worker 崩溃。

---

## 3. 关键约束与已核实技术事实

1. **腾讯云无公开资源包余量查询 API**：腾讯云 ASR OpenAPI 未对外公开查询资源包剩余小时数的接口（控制台余量页为内部接口）。因此采用**双保险额度监控**：
   - 本地精确计费账本：按腾讯云每秒计费（不足 1 秒向上取整）实时扣减；按 `Asia/Shanghai` 自然月每月 1 号 00:00 自动开启新月度周期；支持管理员随时手动填写控制台已用小时数做一次性校准。
   - 错误码实时熔断：收到 `FailedOperation.UserHasNoAmount`、`FailedOperation.UserHasNoFreeAmount` 或同类欠费/资源包耗尽报错时，立刻将该账号对应引擎当月状态标为 `exhausted` 并在同一次请求内自动切换下一个可用节点重试。
2. **Chrome Manifest V3 音频捕获约束**：
   - `chrome.tabCapture.getMediaStreamId({ targetTabId })` 需要对目标标签页的直接用户激活授权，不能在抖店/百应中控台页静默抓取后台抖音直播间页。因此采用**混合采集链路**：
     - 当前激活页为抖音直播间页时，直接优先尝试 `tabCapture`（零弹窗无感开录，开录后切回中控台后台持续录不中断）；
     - 当前位于中控台页（或其他非目标页）点击开始，或 `tabCapture` 报未激活当前页授权时，自动平滑调用 `chrome.desktopCapture.chooseDesktopMedia(['tab'], activeTab, ...)` 弹 Chrome 原生“选择要共享音频的标签页”选择器，确保任何页面一键可用、不卡死。
   - 捕获状态机必须持久化在 `chrome.storage.session`（`idle -> starting -> recording -> stopping -> idle`）防快速双击并发双启；`getUserMedia` 与 `AudioContext` 全部运行在单实例 **Offscreen Document**（`chrome.offscreen`）中，通过 `GainNode` 控制本地监听/静音内录。
3. **与保活暂停功能联动**：
   - 录音进行期间，Service Worker 通知被录直播间 `content.js` 临时抑制 [stream-keepalive.ts](file:///Users/zhangqiang/抖音互动助手/apps/extension/src/content/stream-keepalive.ts) 的自动暂停视频行为（可保持画面播放 + Offscreen 本地静音内录），防止视频暂停导致录到空音。
4. **轻量零重依赖**：
   - `apps/cloud-server` 维持零外部 SDK（仅使用 Node.js 内置 `node:crypto` + `fetch` 实现极速版 HMAC-SHA1 与标准版 TC3-HMAC-SHA256 签名），沿用现有原子 JSON + JSONL 落盘机制。

---

## 4. 方案比选（Approaches）

| 方案 | 核心架构 | 优点 | 代价/局限 | 结论 |
| :--- | :--- | :--- | :--- | :--- |
| **方案一：云端统一中枢（已选定）** | 插件 Offscreen 录制并智能切片（60~90s 16kHz 单声道 WAV）→ 上传 `cloud-server` 多账号池调度腾讯云 ASR（极速版 5h + 标准版 10h）与额度监控 → `cloud-admin` 统一管理权限、额度与 AI 话术工坊 | 密钥不出云端；多员工共用多账号池实时防超额；免 COS 吃满 15h/月/号；无需本机 Node 服务；团队脚本统一沉淀在后台 | 音频切片经 `cloud-server` 瞬时中转（识别完即删，不占长期磁盘） | **用户已确认采用** |
| 方案二：本地服务端混架构 | 插件将音频推给员工本机 `apps/server`（3880）落盘转码后再上报 | 本地可无限留存高清原声 | 要求每台电脑常驻本地服务；多账号额度汇总与跨机复盘困难 | 淘汰 |
| 方案三：实时字幕流优先 | 插件经云端 WebSocket 推流至腾讯云实时语音识别 | 直播中秒级看字幕 | 实时免费包仅 5h/月，浪费 15h 离线包；长连接维护复杂且断句精度较低 | 淘汰（留作二期扩展） |

---

## 5. 详细系统设计

### 5.1 权限模型（已确认 1A + 默认仅管理员可录）

保持 `apps/cloud-admin` **仅限 `role === 'admin'` 登录**（不向普通员工开放管理后台），在现有 `CloudUserPublic` 与 `AdminPermissions` 上做最小增量扩展（完全兼容历史用户 JSON）：

```ts
export interface UserFeaturePermissions {
  /** 允许在插件端开启直播间音频录制并提交转写（默认：管理员 true，员工 false） */
  canRecordLiveAudio: boolean;
}

export interface AdminPermissions {
  canInspectScreen: boolean;
  canInspectTabs: boolean;
  inspectDouyinOnly: boolean;
  /** 允许在后台查看/分析直播间录音逐字稿并生成优化话术（默认：管理员 true） */
  canManageAudioScripts: boolean;
  /** 允许管理腾讯云多账号 ASR 密钥、轮询策略与额度校准（默认：仅超管 true，普通管理员 false） */
  canManageAsrAccounts: boolean;
}
```

**权限矩阵与同步机制**：
- **超级管理员（`isSuperAdmin === true`）**：全部权限恒为 `true`，不可被降权。
- **普通管理员（`role === 'admin'`）**：默认 `canRecordLiveAudio: true`、`canManageAudioScripts: true`、`canManageAsrAccounts: false`；仅超级管理员可在 [UsersView.tsx](file:///Users/zhangqiang/抖音互动助手/apps/cloud-admin/src/components/UsersView.tsx) 调整普通管理员的各项权限。
- **中控员工（`role === 'operator'`）**：默认 `canRecordLiveAudio: false`（默认不可录）；超级管理员和普通管理员均可在「员工账号管理」按人勾选开启/关闭「允许直播间录音识别」。员工无法登录 `cloud-admin`。
- **前后端双端校验与实时生效**：
  - `/api/auth/me` 与 `/api/client/bootstrap` 下发归一化后的 `user.featurePermissions` 与 `user.adminPermissions`；后台修改员工权限时，若员工插件在线则通过云端 WS 推送权限刷新消息，侧边栏即时显隐录音功能（无权限时隐藏录制按钮并提示“仅授权账号可录制，请联系管理员”）。
  - 后端路由强制鉴权：
    - `/api/client/audio/*`：校验已登录且 `canRecordLiveAudio === true`（否则 `403`）。
    - `/api/admin/audio/*`：校验 `role === 'admin'` 且 `isSuperAdmin || adminPermissions.canManageAudioScripts`（否则 `403`）。
    - `/api/admin/asr/*`：校验 `role === 'admin'` 且 `isSuperAdmin || adminPermissions.canManageAsrAccounts`（否则 `403`）。

---

### 5.2 腾讯云多账号池、实时额度监控与自动轮询（`apps/cloud-server`）

#### 存储结构
持久化在 `dataDir/asr-accounts.json`（账号配置、当月账本、全局轮询策略）和 `dataDir/asr-usage/YYYY-MM.jsonl`（按月追加调用流水）：

1. **`AsrAccountRecord`**：
   - 基础信息：`id`, `name`（备注名）, `enabled`, `priority`（数字越小越优先）, `notes`, `createdAt`, `updatedAt`
   - 凭证信息：`appId`, `secretId`, `secretKey`（仅落盘在服务端；返回前端类型 `AsrAccountPublic` 脱敏为 `secretIdMasked` 与 `hasSecretKey: true`）
   - 引擎开关与配额：`engines: { flash: boolean; recFile: boolean }`；`quotas: { flashMonthlyFreeSec: 18000; flashExtraPackSec: 0; recFileMonthlyFreeSec: 36000; recFileExtraPackSec: 0 }`
   - 当月实时账本（按 `Asia/Shanghai` 自然月 `monthKey = YYYY-MM`，跨月读取时自动生成新月初始状态）：
     - `flashUsedSec`, `flashManualOffsetSec`, `flashExhausted`, `flashCooldownUntil?`
     - `recFileUsedSec`, `recFileManualOffsetSec`, `recFileExhausted`, `recFileCooldownUntil?`
     - `authError?: string`, `lastError?: { code: string; message: string; engine: AsrEngineKind; at: number }`, `lastSuccessAt?: number`

2. **`AsrRoutingConfig`**：
   - `strategy`：
     - `'priority_cascade'`（默认）：按账号 `priority` 顺延，单号先耗尽 `flash`（5h）再耗尽 `rec_file`（10h），该号耗尽后自动切下一账号。
     - `'flash_first_round_robin'`：全池优先轮询所有可用账号的 `flash`（响应最快），全部账号 `flash` 用完后再轮询 `rec_file`。
     - `'balanced_round_robin'`：按账号顺序/剩余额度轮询，均匀分摊多账号消耗。
   - `warningThresholdPct`：默认 `85`（单引擎已用比例 ≥ 85% 时后台标黄预警）。
   - `reserveBufferSec`：默认 `60`（本地账本剩余 ≤ 60s 时主动提前切换下一可用引擎/账号）。
   - `maxSessionDurationMin`：默认 `180`（单场录制上限 3 小时，自动停录保护，可配置）。
   - `autoStopSilenceMin`：默认 `10`（连续 10 分钟纯静音自动停录，防忘关烧额度，可配置）。

#### 双引擎适配器与同请求无缝切号（`apps/cloud-server/src/tencent-asr.ts`）
- **极速版（`flash`）**：`POST https://asr.cloud.tencent.com/asr/flash/v1/<appId>`，HMAC-SHA1 签名放入 `Authorization` 请求头，直接发送原始 WAV 二进制（`Content-Type: application/octet-stream`），同步解析全文、分句与 `audio_duration`（毫秒向上取整秒扣减账本）。
- **录音文件识别标准版（`rec_file`）**：`POST https://asr.tencentcloudapi.com`（TC3-HMAC-SHA256，`X-TC-Version: 2019-06-14`），先调 `CreateRecTask`（`SourceType: 1`, `EngineModelType: '16k_zh'`, `ChannelNum: 1`, `ResTextFormat: 2`, Base64 WAV ≤ 5MB），再每 1.5s 轮询 `DescribeTaskStatus`（上限 90s）拿到全文与 `AudioDuration` 扣减账本。
- **失败分级与无缝故障转移**：
  - 额度耗尽错误码（`FailedOperation.UserHasNoAmount`、`FailedOperation.UserHasNoFreeAmount` 或欠费/资源包用尽提示）：立即将 `(account, engine)` 置为当月 `exhausted`，记录切号原因，**在同一次识别请求内无缝切换到候选队列下一个 `(account, engine)`**。
  - 鉴权错误码（`AuthFailure.*`、`SignatureFailure`）：标记该账号 `authError` 并跳至下一账号。
  - 临时限流/5xx/超时：对该 `(account, engine)` 施加 60 秒短冷却并跳至下一节点。
  - 若所有候选账号和引擎全部耗尽，返回 `HTTP 429` + `{ code: 'ASR_POOL_EXHAUSTED', error: '全池腾讯云本月免费额度已耗尽，请管理员新增或切换账号' }`（不留存未转写音频文件）。
- **一键测试连通**：`POST /api/admin/asr/accounts/:id/test`，服务端生成 1 秒 16kHz 单声道静音 WAV 实测指定引擎验签与返回，结果直显后台。

---

### 5.3 插件端音频录制、静音边界切片与防呆停录（`apps/extension`）

#### Manifest 与打包变更
- [manifest.json](file:///Users/zhangqiang/抖音互动助手/apps/extension/public/manifest.json) 的 `permissions` 新增 `"tabCapture"`、`"activeTab"`、`"desktopCapture"`、`"offscreen"`。
- 新增 `apps/extension/public/offscreen.html`（无内联脚本，仅引入 `offscreen.js`）与 `apps/extension/src/offscreen/audio-recorder.ts`。
- [apps/extension/scripts/build.mjs](file:///Users/zhangqiang/抖音互动助手/apps/extension/scripts/build.mjs) 增加 `offscreen.js` 的 esbuild IIFE 构建产物。

#### 录制流程与生命周期
1. **启动采集**：
   - 侧边栏录音区仅对已登录且 `canRecordLiveAudio === true` 的账号开放；发起前可选择模式（`自家复盘` / `同行拆解`）、自家店铺（自家模式默认当前店铺）或同行备注名、以及「本地静音内录」开关（默认可随时切换）。
   - Service Worker 通过 `chrome.storage.session` 状态锁（`idle -> starting -> recording -> stopping -> idle`）防重入：
     1. 先调 `POST /api/client/audio/sessions` 检查权限与全池是否仍有可用额度（若全池已耗尽直接拦截并提示，不开启捕获），成功则拿到 `sessionId` 以及云端下发的防呆阈值（`maxSessionDurationMin`、`autoStopSilenceMin`）。
     2. 获取音频流 ID：若当前激活页是 `douyin.com` 直播间，优先尝试 `chrome.tabCapture.getMediaStreamId({ targetTabId })`（零弹窗无感开录，开录后切回中控台不影响后台录制）；若当前在中控台页或其他非直播页，或者 `tabCapture` 抛出未激活授权异常，则自动调用 `chrome.desktopCapture.chooseDesktopMedia(['tab'], activeTab, ...)` 弹原生标签页选择器供选中直播间音频。
     3. 确保单实例 Offscreen Document 存在后，发送 `OFFSCREEN_START_RECORDING` 并通知目标直播间内容脚本临时抑制 `DouyinStreamKeepalive` 自动暂停。
2. **Offscreen 静音边界智能切片与双防呆保护**：
   - `getUserMedia` 仅请求音频轨（`video: false`），接入 `AudioContext` 分为两路：
     - **监听路**：`GainNode` 控制本地是否出声（静音内录切换即时生效）。
     - **编码路**：降采样为 **16kHz 单声道 16-bit PCM**，封装为无依赖 44 字节 WAV。
   - **切片规则**：
     - 满 **60 秒**后检测到连续 ≥ 600ms 低电平停顿即刻切段；持续说话最晚 **90 秒**强制切段（90s WAV = 2.88MB 二进制 ≈ 3.84MB Base64，零风险兼容极速版与标准版 Base64 上限）。
     - 自家复盘模式下，Service Worker 监测到中控台当前讲解款（链接号）切换且当前切片已录 ≥ 15 秒时，立刻触发切段，并将对应讲解款信息写入切片元数据。
   - **防呆自动停录（已定工程细则）**：
     - 连续 15 秒无音量：侧边栏显示黄字提醒“当前标签页未检测到声音，请检查直播间是否暂停或静音”。
     - 连续 `autoStopSilenceMin`（默认 **10 分钟**）持续纯静音：自动停止录制并提示原因，防止播完忘关白耗额度。
     - 单场累计达到 `maxSessionDurationMin`（默认 **3 小时**）：自动停止录制并提示已达单场上限。
3. **切片上传与全池耗尽即停（已确认 2A）**：
   - Service Worker 将每个 WAV 切片上传至 `POST /api/client/audio/sessions/:id/chunks`（普通网络抖动自动退避重试最多 2 次）。
   - **若云端返回 `ASR_POOL_EXHAUSTED`**：Service Worker **立即向 Offscreen 发送停止指令**、释放音轨、调用 `finish` 标记会话为 `stopped_quota_exhausted`，并在侧边栏与浏览器通知弹出醒目提示“全池本月免费额度已耗尽，录制已自动停止，请联系管理员新增或切换腾讯云账号”。
   - 正常手动停止时，flush 末尾尾段上传完毕后调用 `finish` 结束会话，并恢复直播间 `DouyinStreamKeepalive` 原有状态。

---

### 5.4 场景 C 双模式 AI 主播话术拆解与优化引擎（`apps/cloud-server` + `packages/shared`）

#### 数据模型与存储
落盘于 `dataDir/audio-sessions/index.json`（会话摘要列表）与 `dataDir/audio-sessions/<sessionId>.json`（会话详情与逐字稿切片），以及 `dataDir/audio-analyses.json`（AI 话术分析报告列表）。
- **音频不长期囤积**：每个切片在 `cloud-server` 仅在内存中完成腾讯云识别，**识别完成即释放二进制缓存，磁盘仅永久保留逐字稿文本、时间轴、讲解款元数据与 AI 分析报告**。

#### 长场直播自动分段汇总与模型选择（已定工程细则）
- **单次直出上限与超长自动两段式 Map-Reduce**：
  - 勾选逐字稿总时长 ≤ **30 分钟**（约 20~30 段，或按单个/几个讲解款筛选）：直接单次深度调用 LLM 生成完整诊断与新版口播脚本。
  - 勾选逐字稿总时长 > **30 分钟**（如整场 2~3 小时全篇复盘）：异步 Job 自动执行**两阶段流水线**：
    1. **阶段一（分段提炼 Map）**：按讲解款或每 20 分钟分组，并行/顺序调用 LLM 提炼每段的核心话术结构、金句样本、价格抛法与问题点（Job 状态实时上报进度如 `分段提炼 2/5`）。
    2. **阶段二（全局汇总与重写 Reduce）**：把各段提炼结果 + 店铺完整商品参数库 + 禁承诺红线（自家模式再加同时段真实公屏高频提问与商品漏斗指标）汇总送入 LLM，输出最终结构化复盘报告与可直接照念的新版主播口播脚本。
- **LLM 模型复用与临时选型**：
  - 默认复用现有团队 `llmConfig`（含主/兜底自动切换机制）；在后台发起 AI 话术拆解时，支持下拉临时指定团队 `llmProfiles` 中已配置的任意模型档案（例如为长文本写稿选用深度思考或长上下文模型），无需另建一套独立密钥配置。

#### 双模式输出结构与红线校验
- **自家复盘（`own_review`）**：自动注入目标店铺商品库（价位金额、材质、尺寸、颜色、承重、售后、卖点）、禁承诺红线、同时段过滤小号/福袋后的公屏高频提问、以及当日对应商品漏斗诊断（高曝低点 / 高点低转 / 下单未付流失）。输出：总评诊断、原话术 6 阶段结构拆解、漏讲卖点与客单价抗性诊断、4 套可直接照念的改写口播脚本（30 秒留人破冰 / 2 分钟完整过款 / 高客单价抗性化解 / 30 秒逼单收口）、以及可一键入库的建议 FAQ/快捷话术。
- **同行拆解仿写（`competitor_deconstruct`）**：由管理员选择目标自家店铺与 1~3 款对标自家商品；系统提示词强制要求「只提取同行的情绪钩子、价值锚定框架与逼单节奏，彻底剥离同行原参数，100% 替换为自家商品真实价位金额与材质属性」，输出同行结构拆解、**逐条「同行原技巧 → 自家商品改写口播」对照表**、完整新版主播提词稿与合规风险提示。
- **红线扫描**：复用现有 `filterRepliesByForbiddenPhrases` 对所有生成的口播脚本及建议 FAQ/快捷话术做违禁词与禁承诺检测；命中红线的脚本会在界面高亮警告，命中红线的建议 FAQ/快捷话术禁止直接一键入库。

---

### 5.5 管理后台界面设计（`apps/cloud-admin`）

1. **员工账号管理（[UsersView.tsx](file:///Users/zhangqiang/抖音互动助手/apps/cloud-admin/src/components/UsersView.tsx)）**：
   - 新增/编辑中控员工时：增加「**允许插件端直播间录音识别**」开关（默认关闭）。
   - 新增/编辑管理员时（仅超管可改）：增加「**允许插件端直播间录音**（默认开）」「**允许查看/AI拆解录音话术**（默认开）」「**管理腾讯云 ASR 多账号与额度**（默认关）」。
   - 团队账号表格「权限」列新增对应状态徽章（`可录音`、`禁录音`、`可管ASR`）。

2. **新增左侧菜单：「直播录音与话术工坊」（`AudioScriptStudioView.tsx`，归入「监控与洞察」分组）**：
   - 仅 `isSuperAdmin` 或 `canManageAudioScripts` 或 `canManageAsrAccounts` 为 `true` 的管理员可见。
   - 内部三大子标签页：
     - **Tab 1：录音记录与逐字稿**
       - 按模式（自家复盘/同行拆解）、店铺、录制人、日期筛选会话。
       - 查看分段逐字稿（带时间轴、讲解款标签、识别所用账号与引擎、支持点击修正个别错别字）、按讲解款快捷勾选片段。
       - 发起「AI 话术拆解与优化」面板：选择目标店铺、对标自家商品（多选 1~3 款）、可选模型档案，提交异步任务并实时轮询阶段进度。
     - **Tab 2：AI 主播脚本库**
       - 浏览历史生成的复盘报告与同行仿写报告：总评、话术结构拆解、漏讲/风险诊断、对照改写表、主播口播提词卡（支持按场景筛选、一键复制单段或导出整份 Markdown 提词稿）。
       - 支持把提炼出的高转化短句「一键加入当前店铺 FAQ / 快捷话术库」（写入团队配置并自动递增 `configVersion` 下发）。
     - **Tab 3：腾讯云 ASR 多账号与额度监控**（仅超管或拥有 `canManageAsrAccounts` 权限的管理员可见）
       - **全池实时监控总览**：本月全池剩余总时长（极速版 + 标准版拆开显示）、今日/本月累计消耗、健康/预警/已熔断账号统计、全局轮询策略切换与防呆参数（最大单场时长、静音自动停录时长）设置。
       - **多账号管理卡片**：展示每个账号名称、脱敏 SecretId、优先级调整、启停开关、健康徽章、**极速版（5h）与标准版（10h）双实时进度条**；提供「新增账号」「编辑」「测试连通」「手动校准已用量/付费包」「解除熔断」「删除」。
       - **调用与切号流水表**：展示最近 100 条识别记录（时间、录制人、模式、使用账号与引擎、音频计费秒数、识别耗时、状态及自动切号原因）。

---

## 6. 后端 API 路由清单

### 插件端接口（登录 + `canRecordLiveAudio`）
- `GET /api/client/audio/quota-summary`：返回脱敏后的全池状态（`available | warning | exhausted`、总剩余秒数、防呆配置）
- `POST /api/client/audio/sessions`：创建录音会话（全池耗尽时直接返回 `429 ASR_POOL_EXHAUSTED`）
- `POST /api/client/audio/sessions/:id/chunks`：上传单个 WAV 切片并同步返回识别逐字稿与状态（全池耗尽返回 `429 ASR_POOL_EXHAUSTED`）
- `POST /api/client/audio/sessions/:id/finish`：结束会话并落盘统计

### 管理后台接口（登录 + `admin` + 对应细分权限）
- **录音与话术（`canManageAudioScripts`）**：
  - `GET /api/admin/audio/sessions` / `GET /api/admin/audio/sessions/:id` / `DELETE /api/admin/audio/sessions/:id`
  - `PATCH /api/admin/audio/sessions/:id/chunks/:chunkIndex`（人工微调逐字稿错字）
  - `GET /api/admin/audio/analyses` / `DELETE /api/admin/audio/analyses/:id`
  - `POST /api/admin/audio/analyze-jobs` / `GET /api/admin/audio/analyze-jobs`（异步 AI 拆解与两阶段长场汇总）
  - `POST /api/admin/audio/analyses/:id/apply-to-library`（一键写入店铺 FAQ/快捷话术库）
- **腾讯云多账号池与额度监控（`canManageAsrAccounts`）**：
  - `GET /api/admin/asr/overview`
  - `POST /api/admin/asr/accounts` / `PUT /api/admin/asr/accounts/:id` / `DELETE /api/admin/asr/accounts/:id`
  - `POST /api/admin/asr/accounts/:id/calibrate`（校准当月已用秒数、付费包额度或解除熔断）
  - `POST /api/admin/asr/accounts/:id/test`（1 秒静音 WAV 真实连通测试）
  - `PUT /api/admin/asr/routing`（更新轮询策略、预警阈值与防呆自动停录配置）
- **用户权限接口**：复用现有 `POST/PUT /api/admin/users`，扩展读写 `featurePermissions` 与 `adminPermissions` 新字段。

---

## 7. 已确认的决策与默认工程约定汇总

- **已由需求方确认**：
  1. 采用**方案一（云端统一中枢）**，支持**场景 C（自家复盘 + 同行拆解仿写）**。
  2. **1A + 默认仅管理员可录**：普通员工不进 `cloud-admin`，员工默认关闭录音权限、管理员可在后台按人放开；普通管理员默认可录可拆解，腾讯云多账号密钥默认仅超管可管（可授权）。
  3. **2A（全池耗尽即停）**：录到一半全池额度用尽时，插件立即自动停止录制并弹窗提醒，服务端不囤积未识别音频。
- **我已敲定的工程约定（审批时可随时调整）**：
  1. **音频文件零留存**：切片在内存识别完立即释放，服务器仅永久保留逐字稿与 AI 报告，零磁盘膨胀。
  2. **混合采集链路**：抖音直播间页优先 `tabCapture` 零弹窗无感开录，中控台页或无 `activeTab` 授权时平滑降级 `desktopCapture` 标签页选择器，确保不报 MV3 权限错。
  3. **防呆停录**：默认连续 10 分钟纯静音自动停录 + 单场最长 3 小时自动停录（后台可调）。
  4. **长场自动两段式 AI 拆解 + 复用模型档案**：≤30 分钟单次深拆，>30 分钟自动先分段提炼再汇总重写，且发起分析时可直接下拉选用团队已配置的任意 LLM 模型档案。

---

## 8. 留给实施阶段的细节（What's Left to the Builder）

- `cloud-server` 中 `secretKey` 静态落盘的混淆/加密细节及请求体分路由体积限制（普通 JSON 保持原限制，`/api/client/audio/sessions/:id/chunks` 放开至 ≤ 6MB）。
- 插件 Offscreen 中 `AudioWorklet` 与降级 `ScriptProcessorNode` 的 16kHz 线性重采样与 WAV 编码封装。
- `cloud-admin` 侧边栏与三栏工坊在桌面/窄屏下的响应式排版（沿用现有 CSS 主题变量体系）。
- 完整自动化单元测试（腾讯云极速版与标准版签名、多账号三策略轮询与熔断切号、自然月自动重置、权限 403 矩阵、长场两阶段 AI 拆解与红线过滤、WAV 切片边界测试）。
