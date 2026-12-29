export type PageMode = 'live_room' | 'live_control';

export type ConsoleVideoMode = 'video' | 'no_video';

export type BuyerTagCategory = 'conversion' | 'customer' | 'intent' | 'other';

export interface BuyerTagMeta {
  label: string;
  category: BuyerTagCategory;
  tone:
    | 'amber'
    | 'orange'
    | 'emerald'
    | 'teal'
    | 'sky'
    | 'purple'
    | 'indigo'
    | 'rose'
    | 'blue'
    | 'slate';
  priority: number;
  aiHint: string;
}

export interface CommentItem {
  id: string;
  roomId: string;
  roomTitle: string;
  author: string;
  authorKey?: string;
  userTags?: string[];
  text: string;
  isAnchor: boolean;
  isSystem: boolean;
  isWarmupAccount?: boolean;
  isQuestion: boolean;
  topics: string[];
  timestamp: number;
}

export interface FaqItem {
  id: string;
  category: string;
  question: string;
  keywords: string[];
  answer: string;
  enabled: boolean;
}

export interface FaqMatchResult {
  faq: FaqItem;
  score: number;
  matchedKeywords: string[];
}

export interface ProductItem {
  id: string;
  linkNo: string;
  name: string;
  douyinProductId?: string;
  thumbnailUrl?: string;
  productType?: string;
  material?: string;
  dimensions?: string;
  colors?: string;
  weightCapacity?: string;
  courier?: string;
  shipFrom?: string;
  shipTime?: string;
  freeShipping?: string;
  installationInfo?: string;
  afterSales?: string;
  specs: string;
  priceInfo: string;
  shippingInfo: string;
  sellingPoints: string;
  enabled: boolean;
}

export interface KnowledgeDocItem {
  id: string;
  category: string;
  title: string;
  tags: string[];
  content: string;
  enabled: boolean;
}

export interface QuickScriptItem {
  id: string;
  category: string;
  title: string;
  content: string;
  enabled: boolean;
}

export interface WarmupTopicItem {
  id: string;
  category: string;
  text: string;
  enabled: boolean;
}

export type WarmupFlowMode = 'journey' | 'random';

export type BuyerJourneyStageKey = 'entry' | 'specs' | 'concerns' | 'trust' | 'closing';

export type BuyerJourneyPersonaKey =
  | 'style'
  | 'size'
  | 'quality'
  | 'easy_care'
  | 'value'
  | 'urgent';

export interface BuyerJourneyStep {
  stage: BuyerJourneyStageKey;
  stageLabel: string;
  item: WarmupTopicItem;
}

export interface BuyerJourneyVersion {
  id: string;
  title: string;
  shortLabel: string;
  persona: BuyerJourneyPersonaKey;
  personaLabel: string;
  targetLinkNo?: string;
  targetProductName?: string;
  source: 'local' | 'ai';
  steps: BuyerJourneyStep[];
}

export interface IdleWarmupConfig {
  enabled: boolean;
  idleSeconds: number;
  cooldownSeconds: number;
  useAiWhenIdle: boolean;
  autoPrefillWhenEmpty: boolean;
  /** Opt-in: after auto-prefill succeeds in empty live room input, detect send button and click once. Defaults to false. */
  autoSendAfterPrefill?: boolean;
  /** `'journey'` runs a coherent 5-step new-buyer inquiry-to-order arc; `'random'` uses the classic pool. Defaults to `'journey'`. */
  warmupMode?: WarmupFlowMode;
  soundAlert: boolean;
  activeWarmupGroup?: string;
}

export interface WarmupGroupStat {
  name: string;
  total: number;
  enabled: number;
}

export interface ReminderRule {
  id: string;
  title: string;
  content: string;
  intervalMinutes: number;
  enabled: boolean;
  lastRemindedAt?: number;
}

export interface CustomHeader {
  id: string;
  name: string;
  value: string;
  enabled: boolean;
}

export type LlmPresetId = 'opencode-go' | 'deepseek' | 'siliconflow' | 'openai-compatible';

export type ThinkingParamStyle =
  | 'auto'
  | 'thinking_object'
  | 'enable_thinking'
  | 'reasoning_effort'
  | 'none';

export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high';

export type PromptVariableKey =
  | 'audience_name'
  | 'audience_message'
  | 'detected_topics'
  | 'user_context'
  | 'product_catalog'
  | 'matched_faqs'
  | 'knowledge_docs'
  | 'recent_warmups'
  | 'recent_viewer_topics'
  | 'max_chars';

export type WorkspaceRoleMode = 'admin' | 'warmup' | 'dual';

export type AutoDraftMode = 'off' | 'unmatched' | 'all_questions' | 'all_buyer';

export interface AutoAiQueueStatus {
  processingCommentId: string | null;
  queuedCommentIds: string[];
  pendingCount: number;
  spacingMs: number;
  updatedAt: number;
  lastDiagnostic?: {
    level: 'info' | 'warn' | 'error';
    code: 'no_api_key' | 'bridge_ws' | 'role_warmup' | 'mode_off' | 'llm_error';
    message: string;
    at: number;
  } | null;
}

export interface UserContextTurn {
  text: string;
  timestamp: number;
  reply?: string;
}

export interface LlmProfile {
  id: string;
  label: string;
  preset: LlmPresetId;
  baseUrl: string;
  chatPath: string;
  model: string;
  apiKey: string;
  userAgent: string;
  sessionId: string;
  customHeaders: CustomHeader[];
  thinkingEnabled: boolean;
  thinkingBudget: number;
  reasoningEffort: ReasoningEffort;
  thinkingParamStyle: ThinkingParamStyle;
  maxTokens: number;
  enableStream: boolean;
  temperature: number;
}

export interface AiMemoryItem {
  id: string;
  kind: 'correction' | 'approved_example';
  question: string;
  preferredAnswer: string;
  wrongAnswer?: string;
  note?: string;
  createdAt: number;
  createdBy?: string;
  enabled: boolean;
}

export interface LlmConfig {
  preset: LlmPresetId;
  baseUrl: string;
  chatPath: string;
  model: string;
  apiKey: string;
  userAgent: string;
  sessionId: string;
  customHeaders: CustomHeader[];
  systemPrompt: string;
  warmupSystemPrompt: string;
  userPromptTemplate: string;
  warmupUserPromptTemplate: string;
  promptVariables: PromptVariableKey[];
  forbiddenPhrases?: string[];
  aiMemories?: AiMemoryItem[];
  promptCacheOptimized?: boolean;
  smartProductFilterEnabled?: boolean;
  maxProductsInPrompt?: number;
  maxReplyChars: number;
  temperature: number;
  thinkingEnabled: boolean;
  thinkingBudget: number;
  reasoningEffort: ReasoningEffort;
  thinkingParamStyle: ThinkingParamStyle;
  maxTokens: number;
  enableStream: boolean;
  autoDraftMode: AutoDraftMode;
  autoDraftUnmatched: boolean;
  autoPrefillAiReply: boolean;
  autoSendAiReply?: boolean;
  autoSendGuardMode?: AutoSendGuardMode;
  contextWindowSize: number;
  autoDraftCooldownMs: number;
  fallbackEnabled: boolean;
  fallbackProfileId: string;
  retryCount: number;
  retryDelayMs: number;
}

export type AutoSendGuardMode = 'faq_and_safe' | 'all_eligible';

export type BlockMatchMode = 'exact' | 'broad' | 'core';

export interface BlockRule {
  id: string;
  pattern: string;
  mode: BlockMatchMode;
  enabled: boolean;
  note?: string;
}

export interface CommentFilterVerdict {
  visibleInAdmin: boolean;
  eligibleForAutoAi: boolean;
  hiddenReason?: string;
  charCount: number;
  wordCount: number;
}

export interface FilterConfig {
  hideAnchor: boolean;
  hideSystem: boolean;
  hideWarmupAccount?: boolean;
  questionOnly: boolean;
  ignoredNicknames: string[];
  warmupAccountNicknames?: string[];
  maxDisplayComments: number;
  enableBlockRules: boolean;
  blockRules: BlockRule[];
  minDisplayChars: number;
  minDisplayWords: number;
  minAiDraftChars: number;
  minAiDraftWords: number;
  hideNumericOnly: boolean;
}

export interface StoreMatchRules {
  roomIds: string[];
  titleKeywords: string[];
  urlPatterns: string[];
}

export interface StoreLlmOverride {
  activeLlmProfileId?: string;
  systemPrompt: string;
  warmupSystemPrompt: string;
  userPromptTemplate: string;
  warmupUserPromptTemplate: string;
  promptVariables: PromptVariableKey[];
  forbiddenPhrases?: string[];
  aiMemories?: AiMemoryItem[];
  promptCacheOptimized?: boolean;
  smartProductFilterEnabled?: boolean;
  maxProductsInPrompt?: number;
  maxReplyChars: number;
  temperature: number;
  autoDraftMode: AutoDraftMode;
  autoDraftUnmatched: boolean;
  autoPrefillAiReply: boolean;
  autoSendAiReply?: boolean;
  autoSendGuardMode?: AutoSendGuardMode;
  contextWindowSize: number;
  autoDraftCooldownMs: number;
}

export interface StoreProfile {
  id: string;
  name: string;
  notes?: string;
  isDefault?: boolean;
  matchRules: StoreMatchRules;
  faqs: FaqItem[];
  products: ProductItem[];
  knowledgeDocs: KnowledgeDocItem[];
  scripts: QuickScriptItem[];
  warmups: WarmupTopicItem[];
  buyerJourneyScripts?: BuyerJourneyVersion[];
  reminders: ReminderRule[];
  idleWarmupConfig: IdleWarmupConfig;
  filterConfig: FilterConfig;
  streamKeepaliveConfig: StreamKeepaliveConfig;
  liveAutomationConfig?: LiveAutomationConfig;
  llmOverride: StoreLlmOverride;
}

export interface SelectorConfig {
  chatListSelector: string;
  chatItemSelector: string;
  bottomMessageClass: string;
  anchorBadgeSelector: string;
  contentTextSelector: string;
  editorSelector: string;
  chatInputContainerSelector: string;
  sendButtonSelector?: string;
}

export interface StreamKeepaliveConfig {
  enabled: boolean;
  autoClickBottomLeftPrompt: boolean;
  autoClickPlayerReload: boolean;
  allowPageReloadFallback: boolean;
  periodicPulseEnabled: boolean;
  pulseIntervalMinutes: number;
  pulsePlaySeconds: number;
  muteDuringPulse: boolean;
  measureOnlyMode: boolean;
  commentStallSeconds: number;
  promptKeywords: string[];
  customPromptSelector: string;
}

export interface StreamPauseSample {
  id: string;
  timestamp: number;
  roomId: string;
  roomTitle: string;
  pausedDurationSec: number;
  trigger: 'bottom-left-prompt' | 'console-idle-modal' | 'video-error' | 'comment-stall' | 'manual-pulse';
  promptText?: string;
  promptSelector?: string;
  actionTaken: string;
  recovered?: boolean;
}

export interface StreamKeepaliveStatus {
  videoState: 'playing' | 'paused' | 'stalled' | 'unknown';
  pausedSince: number | null;
  pausedDurationSec: number;
  lastCommentAt: number;
  nextPulseInSec: number | null;
  measureOnlyMode: boolean;
  lastPromptText?: string;
  lastAction?: string;
  lastActionAt?: number;
  lastRecoveredAt?: number;
  updatedAt: number;
}

export interface StreamPauseSummary {
  sampleCount: number;
  minTimeoutSec: number;
  avgTimeoutSec: number;
  latestTimeoutSec?: number;
  recommendedPulseMinutes: number;
}

export interface PlatformAdapter {
  readonly id: string;
  readonly name: string;
  readonly matchHost: (url: string) => boolean;
}

export type AssistantMode = 'standalone' | 'bridge';

export type ConfigBundleSectionKey =
  | 'faqs'
  | 'products'
  | 'knowledgeDocs'
  | 'warmups'
  | 'scripts'
  | 'reminders'
  | 'filterConfig'
  | 'llmPrompts'
  | 'llmProviders'
  | 'idleWarmupConfig'
  | 'streamKeepaliveConfig'
  | 'liveAutomation'
  | 'stores';

export type ConfigBundleImportMode = 'merge' | 'overwrite';

export interface ConfigBundleLlmPromptsPayload {
  systemPrompt: string;
  warmupSystemPrompt: string;
  userPromptTemplate: string;
  warmupUserPromptTemplate: string;
  promptVariables: PromptVariableKey[];
  forbiddenPhrases?: string[];
  aiMemories?: AiMemoryItem[];
  promptCacheOptimized?: boolean;
  smartProductFilterEnabled?: boolean;
  maxProductsInPrompt?: number;
  maxReplyChars: number;
  temperature: number;
  autoDraftMode: AutoDraftMode;
  autoDraftUnmatched: boolean;
  autoPrefillAiReply: boolean;
  autoSendAiReply?: boolean;
  autoSendGuardMode?: AutoSendGuardMode;
  contextWindowSize: number;
  autoDraftCooldownMs: number;
}

export interface ConfigBundleLlmProvidersPayload {
  activeLlmProfileId: string;
  llmProfiles: LlmProfile[];
  llmConfig?: Partial<LlmConfig>;
}

export interface ConfigBundleData {
  faqs?: FaqItem[];
  products?: ProductItem[];
  knowledgeDocs?: KnowledgeDocItem[];
  warmups?: WarmupTopicItem[];
  buyerJourneyScripts?: BuyerJourneyVersion[];
  scripts?: QuickScriptItem[];
  reminders?: ReminderRule[];
  filterConfig?: FilterConfig;
  llmPrompts?: ConfigBundleLlmPromptsPayload;
  llmProviders?: ConfigBundleLlmProvidersPayload;
  idleWarmupConfig?: IdleWarmupConfig;
  streamKeepaliveConfig?: StreamKeepaliveConfig;
  liveAutomationConfig?: LiveAutomationConfig;
  stores?: StoreProfile[];
  activeStoreId?: string;
  autoSwitchStoreByRoom?: boolean;
  kpiTargets?: KpiTargetsConfig;
}

export interface ConfigBundlePackage {
  bundleFormat: 'jjzl-douyin-assistant-bundle';
  bundleVersion: 1;
  appVersion: string;
  exportedAt: number;
  exportedBy?: string;
  sourceStoreName?: string;
  includeApiKeys: boolean;
  sections: ConfigBundleSectionKey[];
  data: ConfigBundleData;
}

export interface ConfigBundleSectionPreview {
  section: ConfigBundleSectionKey;
  label: string;
  existingCount: number;
  incomingCount: number;
  addedCount: number;
  updatedCount: number;
  mode: ConfigBundleImportMode;
}

export interface ConfigBundleImportSummary {
  mode: ConfigBundleImportMode;
  appliedSections: ConfigBundleSectionKey[];
  totalAdded: number;
  totalUpdated: number;
  previews: ConfigBundleSectionPreview[];
}

export type CloudUserRole = 'admin' | 'operator';

export interface CloudSyncConfig {
  enabled: boolean;
  serverUrl: string;
  username: string;
  displayName: string;
  role: CloudUserRole;
  autoLogin: boolean;
  autoSyncConfig: boolean;
  autoReportKpi: boolean;
  appliedConfigVersion: number;
  lastSyncAt?: number;
}

export interface KpiTargetsConfig {
  minOpsPerHour: number;
  minWarmupsPerHour: number;
  minRepliesPerHour: number;
  slackingIdleMinutes: number;
}

export type OperatorActionType =
  | 'session_start'
  | 'session_end'
  | 'heartbeat'
  | 'warmup_fill'
  | 'reply_fill'
  | 'script_fill'
  | 'reminder_fill'
  | 'ai_draft'
  | 'ai_warmup'
  | 'manual_copy'
  | 'keepalive_recover';

export interface OperatorActionEvent {
  id: string;
  timestamp: number;
  date: string;
  sessionId: string;
  operatorId: string;
  operatorName: string;
  storeId?: string;
  storeName?: string;
  roomId: string;
  roomTitle: string;
  roleMode: WorkspaceRoleMode;
  actionType: OperatorActionType;
  source?: string;
  textPreview?: string;
  commentId?: string;
  commentAuthor?: string;
  commentText?: string;
  responseLatencyMs?: number;
  audienceQuestionsSinceLastOp?: number;
  idleSeconds?: number;
}

export type KpiStatusLevel = 'excellent' | 'normal' | 'warning' | 'slacking';

export interface OperatorSessionKpi {
  sessionId: string;
  operatorId: string;
  operatorName: string;
  roomId: string;
  roomTitle: string;
  storeName: string;
  startedAt: number;
  endedAt: number;
  onlineMinutes: number;
  totalOps: number;
  warmupCount: number;
  replyCount: number;
  scriptCount: number;
  reminderCount: number;
  aiAssistCount: number;
  copyCount: number;
  keepaliveCount: number;
  opsPerHour: number;
  avgResponseSec: number;
  maxIdleGapMinutes: number;
  slackingAlertCount: number;
  status: KpiStatusLevel;
}

export interface OperatorKpiReportRow {
  operatorId: string;
  operatorName: string;
  sessionCount: number;
  onlineMinutes: number;
  totalOps: number;
  warmupCount: number;
  replyCount: number;
  scriptCount: number;
  reminderCount: number;
  aiAssistCount: number;
  copyCount: number;
  keepaliveCount: number;
  opsPerHour: number;
  warmupsPerHour: number;
  repliesPerHour: number;
  avgResponseSec: number;
  maxIdleGapMinutes: number;
  slackingAlertCount: number;
  status: KpiStatusLevel;
  lastActiveAt: number;
  sessions: OperatorSessionKpi[];
}

export interface OperatorKpiSummary {
  totalOperators: number;
  totalSessions: number;
  totalOps: number;
  totalWarmups: number;
  totalReplies: number;
  totalAiAssists: number;
  avgOpsPerHour: number;
  avgResponseSec: number;
  slackingOperators: number;
  rows: OperatorKpiReportRow[];
  hourlyBreakdown: Array<{
    hour: string;
    warmups: number;
    replies: number;
    total: number;
  }>;
}

export interface UserFeaturePermissions {
  /** 允许在插件端开启直播间音频录制并提交转写（默认：管理员 true，员工 false） */
  canRecordLiveAudio: boolean;
  /** 允许在插件端开启自动回复自动填入并发送（默认：管理员 true，员工 false；即使授权也需手动打开开关） */
  canAutoSendAiReply: boolean;
}

export interface AdminPermissions {
  /** 允许查看在线员工的浏览器画面（截图） */
  canInspectScreen: boolean;
  /** 允许查看在线员工的浏览器打开标签页 */
  canInspectTabs: boolean;
  /** 仅限查看抖音页面（开启时非抖音页面由插件自动屏蔽，禁止查看） */
  inspectDouyinOnly: boolean;
  /** 允许在后台查看/分析直播间录音逐字稿并生成优化话术（默认：管理员 true） */
  canManageAudioScripts: boolean;
  /** 允许管理腾讯云多账号 ASR 密钥、轮询策略与额度校准（默认：仅超管 true，普通管理员 false） */
  canManageAsrAccounts: boolean;
}

export interface CloudInspectPolicy {
  douyinOnly: boolean;
  updatedAt: number;
  updatedBy: string;
}

export interface CloudUserPublic {
  id: string;
  username: string;
  displayName: string;
  role: CloudUserRole;
  isSuperAdmin: boolean;
  adminPermissions?: AdminPermissions;
  featurePermissions?: UserFeaturePermissions;
  enabled: boolean;
  boundStoreId?: string;
  notes?: string;
  mustChangePassword?: boolean;
  createdAt: number;
  lastLoginAt?: number;
}

export interface CloudOnlineOperator {
  userId: string;
  username: string;
  displayName: string;
  clientType: 'extension' | 'workbench';
  roomId: string;
  roomTitle: string;
  storeName: string;
  roleMode: WorkspaceRoleMode;
  connectedAt: number;
  lastHeartbeatAt: number;
  lastActionAt?: number;
  lastActionText?: string;
  idleSeconds: number;
  sessionOps: number;
  sessionWarmups: number;
  sessionReplies: number;
  configVersion: number;
  appVersion?: string;
  buildId?: string;
  detectedQianchuanAavid?: string;
  detectedQianchuanRoomId?: string;
}

export interface CloudUserOverride {
  userId: string;
  updatedAt: number;
  updatedBy: string;
  overrideVersion: number;
  forceRoleMode?: WorkspaceRoleMode;
  assignedStoreId?: string;
  bundlePatch?: ConfigBundlePackage;
}

export interface CloudTeamConfig {
  configVersion: number;
  updatedAt: number;
  updatedBy: string;
  notice?: string;
  bundle: ConfigBundlePackage;
  kpiTargets: KpiTargetsConfig;
}

export interface CloudClientStatus {
  enabled: boolean;
  connected: boolean;
  loggedIn: boolean;
  serverUrl: string;
  user?: CloudUserPublic;
  appliedConfigVersion: number;
  pendingEventsCount: number;
  lastSyncAt?: number;
  lastError?: string;
}

export type RemoteNoticeDisplayMode = 'toast' | 'modal' | 'fullscreen_danmaku';

export interface RemoteNoticePayload {
  id: string;
  message: string;
  level?: 'info' | 'warning';
  from: string;
  timestamp: number;
  displayMode?: RemoteNoticeDisplayMode;
  autoCloseSeconds?: number;
}

export interface ExtensionPreconfig {
  format: 'jjzl-extension-preconfig';
  version: 1;
  packageId: string;
  packageName: string;
  serverUrl: string;
  activationKey: string;
  userId: string;
  storeId?: string;
  configVersion: number;
  createdAt: number;
  liveAutomationConfig?: LiveAutomationConfig;
}

export interface ExtensionBuildInfo {
  format: 'jjzl-extension-build';
  buildId: string;
  appVersion: string;
  buildRevision?: number;
  builtAt: number;
}

export interface ExtensionBuildRecord {
  buildId: string;
  appVersion: string;
  revision: number;
  builtAt: number;
}

export interface ExtensionLatestInfo {
  appVersion: string;
  buildId: string;
  revision: number;
  builtAt: number;
  history: ExtensionBuildRecord[];
}

export interface ExtensionUpdateInfo {
  updateAvailable: boolean;
  appVersion: string;
  latestBuildId: string;
  currentBuildId: string;
  packageId?: string;
  packageName?: string;
  downloadPath?: string;
  releaseNotes?: string;
  checkedAt: number;
}

export interface CloudExtensionPackage {
  id: string;
  name: string;
  userId: string;
  username: string;
  displayName: string;
  storeId?: string;
  storeName?: string;
  configVersion: number;
  sections: ConfigBundleSectionKey[];
  enabled: boolean;
  createdAt: number;
  createdBy: string;
  expiresAt?: number;
  downloadCount: number;
  lastDownloadedAt?: number;
  lastDownloadAppVersion?: string;
  lastDownloadBuildId?: string;
  lastDownloadBuildRevision?: number;
  lastActivatedAt?: number;
  activationCount: number;
}

export interface CloudTopicRecord extends TopicRecord {
  operatorId: string;
  operatorName: string;
  storeId?: string;
  storeName?: string;
  clientType?: 'extension' | 'workbench';
  syncedAt?: number;
}

export interface CloudQuestionInsight {
  text: string;
  normalizedText: string;
  count: number;
  latestTimestamp: number;
  topics: string[];
  matchedFaqId?: string;
  matchedFaqQuestion?: string;
  filledCount: number;
  unmatchedCount: number;
  operatorNames: string[];
  storeNames: string[];
}

export interface CloudTopicInsights {
  totalMessages: number;
  totalQuestions: number;
  normalBuyerMessageCount: number;
  luckyBagSpamCount: number;
  normalChatCount: number;
  anchorMessageCount: number;
  systemMessageCount: number;
  warmupAccountMessageCount?: number;
  answeredQuestions: number;
  faqHitCount: number;
  unmatchedQuestionCount: number;
  faqHitRate: number;
  aiAssistedCount: number;
  topTopics: Array<{ topic: string; count: number }>;
  topQuestions: CloudQuestionInsight[];
  unmatchedQuestions: CloudQuestionInsight[];
  byDate: Array<{
    date: string;
    totalMessages: number;
    questionCount: number;
    unmatchedCount: number;
  }>;
  byStore: Array<{
    storeName: string;
    totalMessages: number;
    questionCount: number;
    unmatchedCount: number;
  }>;
}

export type TopicMessageKind =
  | 'question'
  | 'lucky_bag_spam'
  | 'chat'
  | 'anchor'
  | 'system'
  | 'warmup_account';

export type AiAnalysisScope = 'faqs' | 'warmups' | 'both';

export interface AiPainPoint {
  topic: string;
  insight: string;
  evidence?: string[];
}

export interface AiFaqSuggestion {
  id: string;
  category: string;
  question: string;
  keywords: string[];
  answer: string;
  reason: string;
}

export interface AiWarmupSuggestion {
  id: string;
  category: string;
  text: string;
  reason: string;
}

export interface AiReplySuggestion {
  id: string;
  faqId?: string;
  question: string;
  originalAnswer?: string;
  improvedAnswer: string;
  reason: string;
}

export interface CloudAiAnalysisResult {
  id: string;
  createdAt: number;
  createdBy: string;
  model: string;
  scope: AiAnalysisScope;
  startDate?: string;
  endDate?: string;
  storeId?: string;
  sourceRecordCount: number;
  sourceQuestionCount: number;
  summary: string;
  buyerPainPoints: AiPainPoint[];
  suggestedFaqs: AiFaqSuggestion[];
  suggestedWarmups: AiWarmupSuggestion[];
  improvedReplies: AiReplySuggestion[];
  appliedAt?: number;
  appliedBy?: string;
}

export interface CloudAiAnalysisJob {
  id: string;
  status: 'running' | 'success' | 'failed';
  progress: number;
  stage: string;
  createdAt: number;
  updatedAt: number;
  finishedAt?: number;
  result?: CloudAiAnalysisResult;
  error?: string;
}

export type LlmBenchmarkMode = 'primary' | 'fallback' | 'both';

export interface LlmBenchmarkRun {
  ok: boolean;
  status: number;
  latencyMs: number;
  ttftMs?: number;
  completionTokens?: number;
  tokensPerSec?: number;
  streamed: boolean;
  finishReason?: string;
  error?: string;
}

export interface LlmChannelBenchmarkResult {
  channel: 'primary' | 'fallback';
  profileId: string;
  label: string;
  model: string;
  baseUrl: string;
  runCount: number;
  successCount: number;
  avgTtftMs?: number;
  avgLatencyMs?: number;
  avgTokensPerSec?: number;
  runs: LlmBenchmarkRun[];
}

export interface LlmBenchmarkResponse {
  testedAt: number;
  runCount: number;
  channels: LlmChannelBenchmarkResult[];
}

export interface CloudDeployStatus {
  status: 'idle' | 'running' | 'success' | 'failed' | 'restart_required';
  taskId?: string;
  branch?: string;
  startedAt?: number;
  finishedAt?: number;
  commitBefore?: string;
  commitAfter?: string;
  message?: string;
  logTail?: string;
}

export type OperatorInspectMode = 'tabs' | 'screen' | 'both';

export interface OperatorInspectTabItem {
  id?: number;
  windowId?: number;
  title: string;
  url: string;
  domain: string;
  active: boolean;
  audible?: boolean;
  isDouyin: boolean;
  isWorkRelated: boolean;
}

export interface OperatorInspectResult {
  requestId: string;
  userId: string;
  displayName?: string;
  mode: OperatorInspectMode;
  capturedAt: number;
  douyinOnly?: boolean;
  screenshotBlocked?: boolean;
  maskedTabCount?: number;
  activeTabTitle?: string;
  activeTabUrl?: string;
  tabs: OperatorInspectTabItem[];
  totalTabCount: number;
  douyinTabCount: number;
  nonWorkTabCount: number;
  screenshotDataUrl?: string;
  screenshotError?: string;
  note?: string;
}

export type CloudWsServerMessage =
  | {
      type: 'REMOTE_CONFIG_PUSH';
      payload: {
        configVersion: number;
        mode: ConfigBundleImportMode;
        bundle: ConfigBundlePackage;
        forceRoleMode?: WorkspaceRoleMode;
        assignedStoreId?: string;
        kpiTargets?: KpiTargetsConfig;
        pushedBy: string;
        notice?: string;
      };
    }
  | {
      type: 'REMOTE_NOTICE';
      payload: RemoteNoticePayload;
    }
  | {
      type: 'REMOTE_INSPECT_REQUEST';
      payload: {
        requestId: string;
        mode: OperatorInspectMode;
        douyinOnly?: boolean;
        requestedBy: string;
        timestamp: number;
      };
    }
  | { type: 'ONLINE_SNAPSHOT'; payload: CloudOnlineOperator[] }
  | { type: 'EVENT_LIVE'; payload: OperatorActionEvent }
  | { type: 'USER_PERMISSIONS_UPDATED'; payload: { user: CloudUserPublic } }
  | { type: 'PONG'; payload?: number };

export type CloudWsClientMessage =
  | {
      type: 'CLIENT_HEARTBEAT';
      payload: {
        clientType: 'extension' | 'workbench';
        roomId: string;
        roomTitle: string;
        storeName: string;
        roleMode: WorkspaceRoleMode;
        idleSeconds: number;
        configVersion: number;
        sessionOps: number;
        sessionWarmups: number;
        sessionReplies: number;
        lastActionAt?: number;
        lastActionText?: string;
        appVersion?: string;
        buildId?: string;
        detectedQianchuanAavid?: string;
        detectedQianchuanRoomId?: string;
      };
    }
  | { type: 'CLIENT_EVENT'; payload: OperatorActionEvent }
  | { type: 'CONFIG_ACK'; payload: { configVersion: number; appliedAt: number } }
  | { type: 'CLIENT_INSPECT_RESULT'; payload: OperatorInspectResult }
  | { type: 'PING'; payload?: number };

export interface AssistantStateBundle {
  schemaVersion: number;
  mode: AssistantMode;
  roleMode: WorkspaceRoleMode;
  serverUrl: string;
  faqs: FaqItem[];
  products: ProductItem[];
  knowledgeDocs: KnowledgeDocItem[];
  scripts: QuickScriptItem[];
  warmups: WarmupTopicItem[];
  buyerJourneyScripts?: BuyerJourneyVersion[];
  idleWarmupConfig: IdleWarmupConfig;
  reminders: ReminderRule[];
  llmProfiles: LlmProfile[];
  activeLlmProfileId: string;
  llmConfig: LlmConfig;
  filterConfig: FilterConfig;
  selectors: SelectorConfig;
  streamKeepaliveConfig: StreamKeepaliveConfig;
  streamPauseSamples: StreamPauseSample[];
  liveAutomationConfig?: LiveAutomationConfig;
  stores: StoreProfile[];
  activeStoreId: string;
  autoSwitchStoreByRoom: boolean;
  cloudConfig?: CloudSyncConfig;
  kpiTargets?: KpiTargetsConfig;
}

export interface TopicRecord {
  id: string;
  date: string;
  timestamp: number;
  roomId: string;
  roomTitle: string;
  author: string;
  authorKey?: string;
  userTags?: string[];
  text: string;
  isQuestion: boolean;
  isAnchor?: boolean;
  isSystem?: boolean;
  isWarmupAccount?: boolean;
  messageKind?: TopicMessageKind;
  topics: string[];
  matchedFaqId?: string;
  matchedFaqQuestion?: string;
  aiDrafts?: string[];
  filledText?: string;
  filledAt?: number;
}

export interface TopicSummary {
  date: string;
  totalMessages: number;
  questionCount: number;
  faqHitCount: number;
  unmatchedQuestionCount: number;
  filledCount: number;
  topicCounts: Array<{ topic: string; count: number }>;
  topQuestions: Array<{
    text: string;
    count: number;
    latestTimestamp: number;
    topics: string[];
    matchedFaqId?: string;
  }>;
  topUnmatchedQuestions: Array<{
    text: string;
    count: number;
    latestTimestamp: number;
    topics: string[];
  }>;
  faqHitCounts: Array<{ faqId: string; question: string; count: number }>;
}

export interface LlmLogEntry {
  id: string;
  timestamp: number;
  kind: 'test' | 'draft' | 'warmup' | 'vision_verify';
  model: string;
  url: string;
  status: number;
  ok: boolean;
  latencyMs: number;
  ttftMs?: number;
  completionTokens?: number;
  promptTokens?: number;
  cachedPromptTokens?: number;
  reasoningTokens?: number;
  systemPrefixHash?: string;
  systemPrefixTokens?: number;
  matchedProductCount?: number;
  totalCatalogProductCount?: number;
  tokensPerSec?: number;
  tokensEstimated?: boolean;
  thinkingEnabled?: boolean;
  finishReason?: string;
  reasoningPreview?: string;
  streamed?: boolean;
  headerKeys: string[];
  redactedHeaders: Record<string, string>;
  error?: string;
  preview?: string;
  channel?: 'primary' | 'fallback';
  attempt?: number;
}

export interface LlmMetricsSummary {
  totalRequests: number;
  successCount: number;
  errorCount: number;
  successRate: number;
  avgLatencyMs: number;
  avgTtftMs: number;
  avgTokensPerSec: number;
  totalCompletionTokens: number;
  totalPromptTokens?: number;
  totalCachedPromptTokens?: number;
  cacheHitRatePct?: number;
  lastTtftMs?: number;
  lastTokensPerSec?: number;
  lastLatencyMs?: number;
}

export interface LlmTestResult {
  ok: boolean;
  status: number;
  latencyMs: number;
  ttftMs?: number;
  completionTokens?: number;
  promptTokens?: number;
  cachedPromptTokens?: number;
  reasoningTokens?: number;
  tokensPerSec?: number;
  tokensEstimated?: boolean;
  thinkingEnabled?: boolean;
  finishReason?: string;
  reasoningPreview?: string;
  streamed?: boolean;
  url: string;
  model: string;
  appliedHeaders: Record<string, string>;
  forbiddenHeadersMovedToDnr?: string[];
  rawReply?: string;
  error?: string;
  logEntry?: LlmLogEntry;
  usedFallback?: boolean;
  channel?: 'primary' | 'fallback';
  attempts?: number;
}

export interface LlmDraftResult {
  ok: boolean;
  replies: string[];
  journeyVersions?: BuyerJourneyVersion[];
  rawText?: string;
  latencyMs: number;
  ttftMs?: number;
  completionTokens?: number;
  promptTokens?: number;
  cachedPromptTokens?: number;
  reasoningTokens?: number;
  systemPrefixHash?: string;
  systemPrefixTokens?: number;
  matchedProductCount?: number;
  totalCatalogProductCount?: number;
  tokensPerSec?: number;
  tokensEstimated?: boolean;
  thinkingEnabled?: boolean;
  finishReason?: string;
  reasoningPreview?: string;
  streamed?: boolean;
  error?: string;
  logEntry?: LlmLogEntry;
  usedFallback?: boolean;
  channel?: 'primary' | 'fallback';
  attempts?: number;
}

export interface LlmCacheTestRoundMetrics {
  promptTokens?: number;
  cachedPromptTokens?: number;
  ttftMs?: number;
  latencyMs: number;
}

export interface LlmCacheTestResult {
  ok: boolean;
  model: string;
  prefixHash: string;
  prefixTokens: number;
  prefixMatched: boolean;
  round1: LlmCacheTestRoundMetrics;
  round2: LlmCacheTestRoundMetrics;
  hitRatePct: number;
  diagnosis: string;
  error?: string;
}

export interface FillResult {
  ok: boolean;
  method:
    | 'paste'
    | 'execCommand'
    | 'beforeinput'
    | 'textarea-react'
    | 'clipboard-fallback'
    | 'skipped-not-empty'
    | 'failed';
  message: string;
  textLength: number;
  targetClicked?: boolean;
  repliedToAuthor?: string;
  autoSent?: boolean;
}

export interface RoomStatus {
  connected: boolean;
  roomId: string;
  roomTitle: string;
  url: string;
  lastUpdated: number;
  pageMode?: PageMode;
  consoleVideoMode?: ConsoleVideoMode;
}

export type BridgeWsMessage =
  | { type: 'ROOM_STATUS'; payload: RoomStatus }
  | { type: 'COMMENT_NEW'; payload: { comment: CommentItem; record: TopicRecord; matches: FaqMatchResult[] } }
  | {
      type: 'FILL_INPUT';
      payload: {
        requestId: string;
        text: string;
        onlyIfEmpty?: boolean;
        commentId?: string;
        source?: string;
        replyToComment?: boolean;
        commentAuthor?: string;
        commentText?: string;
      };
    }
  | { type: 'FILL_RESULT'; payload: { requestId: string; result: FillResult; text: string; commentId?: string; source?: string } }
  | { type: 'STATE_UPDATED'; payload: AssistantStateBundle }
  | { type: 'TOPIC_RECORD_UPDATED'; payload: TopicRecord }
  | { type: 'LLM_LOG_NEW'; payload: LlmLogEntry }
  | { type: 'INTERACTION_RESET'; payload: { timestamp: number; source?: string } }
  | { type: 'STREAM_KEEPALIVE_STATUS'; payload: StreamKeepaliveStatus }
  | { type: 'STREAM_KEEPALIVE_CMD'; payload: { action: 'pulse_now' | 'recover_now' } }
  | { type: 'CLOUD_STATUS'; payload: CloudClientStatus }
  | { type: 'CLOUD_NOTICE'; payload: RemoteNoticePayload }
  | { type: 'OPERATOR_KPI_EVENT'; payload: OperatorActionEvent }
  | { type: 'PING'; payload?: number }
  | { type: 'PONG'; payload?: number };

export interface LiveConsoleProductItem {
  linkIndex: number;
  linkNo: string;
  productId: string;
  promotionId?: string;
  title: string;
  thumbnailUrl: string;
  minPriceYuan: number;
  maxPriceYuan?: number;
  priceText?: string;
  payOrderGmvYuan: number;
  payOrderNum: number;
  stockNum?: number;
  exposureUcnt?: number;
  clickUcnt?: number;
  createUcnt?: number;
  payUcnt?: number;
  conversionRatePct?: number;
  isExplaining?: boolean;
  hasPrompt?: boolean;
  sellingPointNote?: string;
  updatedAt: number;
}

export interface CloudLiveProductRecord extends LiveConsoleProductItem {
  id: string;
  date: string;
  roomId: string;
  roomTitle: string;
  storeId?: string;
  storeName?: string;
  operatorId?: string;
  operatorName?: string;
  syncedAt: number;
  priorSessionsGmvYuan?: number;
  priorSessionsOrderNum?: number;
  priorSessionsExposure?: number;
  priorSessionsClick?: number;
  priorSessionsCreate?: number;
  priorSessionsPay?: number;
  currentSessionRawGmvYuan?: number;
  currentSessionRawOrderNum?: number;
  currentSessionRawExposure?: number;
  currentSessionRawClick?: number;
  currentSessionRawCreate?: number;
  currentSessionRawPay?: number;
  sessionCount?: number;
}

export type LiveProductHeatLevel = 'hot' | 'potential' | 'rising' | 'normal';

export type LiveProductFunnelDiagnosis =
  | 'star'
  | 'potential'
  | 'low_ctr'
  | 'low_cvr'
  | 'checkout_drop'
  | 'normal';

export interface LiveProductAnalyticsItem extends CloudLiveProductRecord {
  mentionCount: number;
  questionCount: number;
  lookRequestCount: number;
  highIntentMentionCount: number;
  unmatchedQuestionCount: number;
  exposeClickRatePct?: number;
  clickPayRatePct?: number;
  createToPayRatePct?: number;
  potentialScore: number;
  heatLevel: LiveProductHeatLevel;
  heatLabel: string;
  heatReason: string;
  funnelDiagnosis: LiveProductFunnelDiagnosis;
  funnelDiagnosisLabel: string;
  sampleQuestions: string[];
  inKnowledgeBase: boolean;
  matchedKnowledgeProductId?: string;
}

export interface CloudLiveProductSummary {
  date: string;
  totalProducts: number;
  totalGmvYuan: number;
  totalOrders: number;
  totalMentions: number;
  hotCount: number;
  potentialCount: number;
  inLibraryCount: number;
  items: LiveProductAnalyticsItem[];
  lastSyncedAt?: number;
}

export type LiveMetricsGranularity = 'cumulative' | '1m' | '5m' | 'unknown';

export interface LiveOrderDeltaItem {
  linkIndex: number;
  linkNo: string;
  productId: string;
  title: string;
  deltaOrders: number;
  deltaGmvYuan: number;
  totalOrders: number;
  totalGmvYuan: number;
}

export interface LiveConsoleMetricsSnapshot {
  timestamp: number;
  granularity: LiveMetricsGranularity;
  liveStatus?: string;
  sourceUpdateTime?: string;
  cumulativeGmvYuan: number;
  userPayAmtYuan?: number;
  onlineUserCount: number;
  watchPayRatePct: number;
  uvValueYuan: number;
  newFansCount: number;
  avgWatchDurationSec: number;
  exactWatchUcnt?: number;
  exactPayUsers?: number;
  productTotalGmvYuan?: number;
  productTotalOrders?: number;
  deltaOrders?: number;
  deltaGmvYuan?: number;
  newOrderLinks?: LiveOrderDeltaItem[];
  explainingLinkNo?: string;
  explainingProductId?: string;
  explainingTitle?: string;
}

export interface CloudLiveMetricsRecord extends LiveConsoleMetricsSnapshot {
  id: string;
  date: string;
  roomId: string;
  roomTitle: string;
  storeId?: string;
  storeName?: string;
  operatorId?: string;
  operatorName?: string;
}

export interface LiveRoomOption {
  roomId: string;
  roomTitle: string;
  storeId?: string;
  storeName?: string;
  snapshotCount: number;
  latestGmvYuan: number;
  latestOnlineUsers: number;
}

export interface LiveMessageBreakdown {
  totalRaw: number;
  dedupedTotal: number;
  buyerNormalCount: number;
  buyerQuestionCount: number;
  luckyBagSpamCount: number;
  anchorBroadcastCount: number;
  anchorTargetedReplyCount: number;
  systemCount: number;
  warmupAccountCount?: number;
  adminFilledCount: number;
  adminEventReplyCount: number;
  faqHitCount: number;
  unmatchedQuestionCount: number;
  highIntentBuyerCount: number;
}

export interface LiveBuyerTagSummaryItem {
  tag: string;
  category: BuyerTagCategory;
  totalCount: number;
  questionCount: number;
  repliedCount: number;
  unmatchedCount: number;
  sampleQuestions: Array<{
    id: string;
    timestamp: number;
    timeLabel: string;
    author: string;
    text: string;
    linkNos: string[];
    replied: boolean;
    matchedFaqQuestion?: string;
    storeName?: string;
  }>;
}

export interface LiveUnrepliedHighIntentAlert {
  id: string;
  timestamp: number;
  timeLabel: string;
  author: string;
  text: string;
  userTags: string[];
  linkNos: string[];
  matchedFaqQuestion?: string;
  storeName?: string;
  roomId: string;
}

export interface LiveOperatorCorrelation {
  operatorId: string;
  operatorName: string;
  replyCount: number;
  warmupCount: number;
  aiCount: number;
  totalOps: number;
  avgResponseSec: number;
  activeBucketLabels: string[];
  coveredBuyerQuestions: number;
  coveredGmvDeltaYuan: number;
}

export interface LiveDiagnosticInsight {
  id: string;
  level: 'opportunity' | 'warning' | 'good';
  title: string;
  detail: string;
  metric?: string;
  targetBucketStart?: number;
  targetLinkNo?: string;
}

export interface LiveTimelineBucket {
  bucketStart: number;
  bucketEnd: number;
  label: string;
  snapshotCount: number;
  cumulativeGmvYuan: number;
  deltaGmvYuan: number;
  deltaOrders: number;
  avgOnlineUsers: number;
  maxOnlineUsers: number;
  avgWatchPayRatePct: number;
  avgUvValueYuan: number;
  newFansDelta: number;
  avgWatchDurationSec: number;
  buyerCommentCount: number;
  buyerQuestionCount: number;
  repliedCount: number;
  replyRatePct: number;
  buyerNormalCommentCount: number;
  luckyBagSpamCount: number;
  highIntentBuyerCount: number;
  anchorBroadcastCount: number;
  anchorTargetedReplyCount: number;
  adminEventReplyCount: number;
  adminWarmupCount: number;
  adminAiDraftCount: number;
  faqHitCount: number;
  unmatchedQuestionCount: number;
  mentionedLinks: Array<{ linkNo: string; count: number; lookCount: number }>;
  explainingLinks: string[];
  activeOperators: Array<{
    operatorId: string;
    operatorName: string;
    replyCount: number;
    warmupCount: number;
    aiCount: number;
  }>;
  buyerTagCounts: Record<string, number>;
  orderedLinks: Array<{ linkNo: string; title: string; orders: number; gmvYuan: number }>;
}

export interface LiveOrderSpikeEvent {
  timestamp: number;
  timeLabel: string;
  deltaOrders: number;
  deltaGmvYuan: number;
  links: LiveOrderDeltaItem[];
  nearbyCommentCount: number;
  nearbyRepliedCount: number;
  nearbySampleQuestions: string[];
}

export interface LiveRoomLatestSummary {
  roomKey: string;
  roomId: string;
  roomTitle: string;
  storeId?: string;
  storeName: string;
  timestamp: number;
  sourceUpdateTime?: string;
  liveStatus?: string;
  cumulativeGmvYuan: number;
  productTotalGmvYuan: number;
  productTotalOrders: number;
  onlineUserCount: number;
  watchPayRatePct: number;
  uvValueYuan: number;
  newFansCount: number;
  isRecentLive: boolean;
}

export interface CloudLiveTimelineAnalytics {
  date: string;
  bucketMinutes: number;
  snapshotCount: number;
  aggregatedRoomCount?: number;
  latestSnapshot?: CloudLiveMetricsRecord;
  roomSnapshots?: LiveRoomLatestSummary[];
  totalDeltaOrders: number;
  totalDeltaGmvYuan: number;
  peakGmvBucket?: { label: string; bucketStart?: number; deltaGmvYuan: number; deltaOrders: number };
  peakOnlineBucket?: {
    label: string;
    bucketStart?: number;
    avgOnlineUsers: number;
    maxOnlineUsers: number;
    deltaGmvYuan: number;
    buyerCommentCount: number;
  };
  peakCommentBucket?: {
    label: string;
    bucketStart?: number;
    buyerCommentCount: number;
    buyerQuestionCount: number;
    replyRatePct: number;
  };
  peakConversionBucket?: {
    label: string;
    bucketStart?: number;
    avgWatchPayRatePct: number;
    avgUvValueYuan: number;
    avgOnlineUsers: number;
  };
  rooms: LiveRoomOption[];
  messageBreakdown: LiveMessageBreakdown;
  buyerTagSummary: LiveBuyerTagSummaryItem[];
  unrepliedHighIntentAlerts: LiveUnrepliedHighIntentAlert[];
  operatorCorrelations: LiveOperatorCorrelation[];
  diagnostics: LiveDiagnosticInsight[];
  buckets: LiveTimelineBucket[];
  orderSpikes: LiveOrderSpikeEvent[];
}

export interface CloudStorageSummary {
  dataDir: string;
  generatedAt: number;
  totalFiles: number;
  totalBytes: number;
  topicsDays: number;
  topicsDates: string[];
  eventsDays: number;
  eventsDates: string[];
  liveProductsDays: number;
  liveProductsDates: string[];
  liveProductHistoryDays: number;
  liveMetricsDays: number;
  liveMetricsDates: string[];
  aiAnalysesCount: number;
  usersCount: number;
  configVersion: number;
}

export type DailyCandidateStatus = 'pending' | 'accepted' | 'dismissed';

export interface DailyWarmupCandidate {
  id: string;
  text: string;
  rawSampleText: string;
  category: string;
  askCount: number;
  uniqueBuyerCount: number;
  unmatchedCount: number;
  highIntentCount: number;
  mentionedLinkNos: string[];
  score: number;
  reason: string;
  alreadyInLibrary?: boolean;
  status: DailyCandidateStatus;
  decidedAt?: number;
  decidedBy?: string;
}

export interface DailyFaqCandidate {
  id: string;
  question: string;
  category: string;
  keywords: string[];
  askCount: number;
  unmatchedCount: number;
  suggestedAnswer?: string;
  mentionedLinkNos: string[];
  status: DailyCandidateStatus;
  decidedAt?: number;
  decidedBy?: string;
}

export interface WarmupEffectivenessItem {
  key: string;
  text: string;
  sendCount: number;
  triggeredSendCount: number;
  triggeredBuyerCount: number;
  triggeredQuestionCount: number;
  triggeredOrderCount: number;
  triggeredGmvYuan: number;
  liftRate: number;
  avgBuyerRepliesPerSend: number;
  verdict: 'high_impact' | 'normal' | 'low_impact';
  inLibraryWarmupId?: string;
  enabledInLibrary?: boolean;
}

export interface MissingProductGapItem {
  linkNo: string;
  linkIndex: number;
  productId?: string;
  liveTitle?: string;
  thumbnailUrl?: string;
  priceText?: string;
  mentionCount: number;
  lookCount: number;
  unmatchedSampleQuestions: string[];
  missingFields: string[];
  inLibraryProductId?: string;
}

export interface StoreDailyDigest {
  storeId: string;
  storeName: string;
  roomIds: string[];
  roomTitles: string[];
  totalBuyerComments: number;
  totalBuyerQuestions: number;
  faqHitCount: number;
  faqHitRate: number;
  unmatchedQuestionCount: number;
  repliedCount: number;
  replyRate: number;
  highIntentBuyerCount: number;
  excludedWarmupAccountCount: number;
  excludedAnchorCount: number;
  excludedSpamCount: number;
  cumulativeGmvYuan: number;
  deltaGmvYuan: number;
  deltaOrders: number;
  peakOnlineUsers: number;
  peakGmvLabel?: string;
  peakCommentLabel?: string;
  topTopics: Array<{ topic: string; count: number }>;
  hotMentionedLinks: Array<{
    linkNo: string;
    mentionCount: number;
    lookCount: number;
    title?: string;
  }>;
  summaryHeadline: string;
  highlights: string[];
  actionItems: string[];
  warmupCandidates: DailyWarmupCandidate[];
  faqCandidates: DailyFaqCandidate[];
  warmupEffectiveness?: WarmupEffectivenessItem[];
  missingProductGaps?: MissingProductGapItem[];
}

export interface DailyDigestReport {
  id: string;
  date: string;
  generatedAt: number;
  generatedBy: string;
  trigger: 'auto' | 'manual';
  totalExcludedWarmupMessages: number;
  totalBuyerQuestions: number;
  pendingWarmupCount: number;
  pendingFaqCount: number;
  missingProductGapCount?: number;
  lowImpactWarmupCount?: number;
  stores: StoreDailyDigest[];
}

export type DailyDigestWebhookType = 'auto' | 'feishu' | 'wecom' | 'dingtalk' | 'generic';

export interface DailyDigestConfig {
  enabled: boolean;
  runHour: number;
  runMinute: number;
  maxWarmupCandidatesPerStore: number;
  maxFaqCandidatesPerStore: number;
  minAskCount: number;
  autoSkipExistingWarmups: boolean;
  notifyWebhookUrl?: string;
  notifyWebhookType?: DailyDigestWebhookType;
  notifyAdminBaseUrl?: string;
  lastNotifyAt?: number;
  lastNotifyError?: string;
  lastAutoRunDate?: string;
  updatedAt?: number;
  updatedBy?: string;
}

export type AutoExplainActionMode = 'countdown_5s' | 'auto' | 'manual_only';

export interface AutoExplainConfig {
  configVersion?: number;
  enabled: boolean;
  actionMode: AutoExplainActionMode;
  countdownSeconds: number;
  holdSeconds: number;
  cooldownSeconds: number;
  autoReturnToDefault: boolean;
  waitForCameraReturn?: boolean;
  defaultMainLinkIndex: number | null;
  defaultMainProductId?: string;
  visionVerifyEnabled: boolean;
  sceneChangeWatchEnabled: boolean;
  suppressScenePopupDuringTask?: boolean;
  autoCaptureHistoryRefs: boolean;
  localFastMatchEnabled: boolean;
  localFastMatchThreshold: number;
  localFastMatchMargin: number;
  minVisionConfidence: number;
  sceneChangeThreshold: number;
  sceneSettleThreshold: number;
  maxRefsPerProduct: number;
  visualNotesByLink?: Record<number, string>;
}

export interface ProductVisualRef {
  id: string;
  storeKey: string;
  linkIndex: number;
  linkNo: string;
  productId?: string;
  title?: string;
  dataUrl: string;
  signature: number[];
  source: 'confirmed' | 'manual' | 'auto';
  createdAt: number;
  width?: number;
  height?: number;
}

export interface VisionCandidateScore {
  linkIndex: number;
  score: number;
  reason?: string;
  source?: 'local' | 'vision';
  title?: string;
  priceYuan?: number;
  thumbnailUrl?: string;
  refCount?: number;
}

export interface VisionVerifyResult {
  ok: boolean;
  detectedLinkIndex: number | null;
  confidence: number;
  topCandidates: VisionCandidateScore[];
  ambiguous: boolean;
  hasFullProduct?: boolean;
  isOccluded?: boolean;
  occlusionReason?: string;
  matchesTarget?: boolean;
  summary: string;
  usedSource: 'local' | 'vision' | 'hybrid';
  latencyMs?: number;
  model?: string;
  error?: string;
}

export interface ExplainRequestMatch {
  primaryLinkIndex: number;
  followUpLinkIndices: number[];
  allLinkIndices: number[];
  matchedPhrase: string;
  reason: string;
}

export type AutoExplainTaskPhase = 'countdown' | 'holding' | 'verifying' | 'returning';

export interface AutoExplainTaskState {
  phase: AutoExplainTaskPhase;
  targetLinkIndex: number;
  targetLinkNo: string;
  targetTitle?: string;
  targetProductId?: string;
  returnLinkIndex: number | null;
  returnLinkNo?: string;
  pendingNextLinks: number[];
  buyerAuthor: string;
  buyerText: string;
  commentId?: string;
  startedAt: number;
  executeAt: number;
  expiresAt?: number;
  awaitingTargetConfirm?: boolean;
  waitingCameraReturn?: boolean;
  lastVisionSummary?: string;
}

export interface SceneChangeProposal {
  id: string;
  kind?: 'confirm_danmaku' | 'scene_change';
  expectedLinkIndex?: number | null;
  capturedAt: number;
  frameDataUrl: string;
  frameSignature: number[];
  currentExplainingLinkIndex: number | null;
  detectedLinkIndex: number | null;
  confidence: number;
  usedSource: 'local' | 'vision' | 'hybrid';
  ambiguous: boolean;
  summary: string;
  candidates: VisionCandidateScore[];
  matchedPendingLinkIndex?: number | null;
}

export interface AutoExplainLogEntry {
  id: string;
  timestamp: number;
  type:
    | 'danmaku_trigger'
    | 'explain_clicked'
    | 'explain_skipped'
    | 'explain_failed'
    | 'follow_up_switched'
    | 'returned_default'
    | 'scene_detected'
    | 'ref_confirmed'
    | 'ref_captured'
    | 'vision_verify';
  message: string;
  linkIndex?: number;
  confidence?: number;
}

export interface AutoExplainUiSnapshot {
  config: AutoExplainConfig;
  task: AutoExplainTaskState | null;
  proposal: SceneChangeProposal | null;
  refCountByLink: Record<number, number>;
  refsPreview?: Array<{
    id: string;
    linkIndex: number;
    source: ProductVisualRef['source'];
    dataUrl: string;
    createdAt: number;
  }>;
  confirmedRefCount: number;
  totalRefCount: number;
  coveredProductCount: number;
  verifyingVision: boolean;
  lastVerifyResult: VisionVerifyResult | null;
  logs: AutoExplainLogEntry[];
  videoReady: boolean;
}

// ============================================================================
// Live Audio Recording, Multi-Account Tencent ASR & AI Script Studio
// ============================================================================

export type AsrEngineKind = 'flash' | 'rec_file';

export type AsrRoutingStrategy =
  | 'priority_cascade'
  | 'flash_first_round_robin'
  | 'balanced_round_robin';

export type AsrAccountHealth = 'healthy' | 'warning' | 'exhausted' | 'auth_error' | 'disabled';

export interface AsrAccountQuotas {
  flashMonthlyFreeSec: number;
  flashExtraPackSec: number;
  recFileMonthlyFreeSec: number;
  recFileExtraPackSec: number;
}

export interface AsrAccountMonthlyState {
  monthKey: string;
  flashUsedSec: number;
  flashManualOffsetSec: number;
  flashExhausted: boolean;
  flashCooldownUntil?: number;
  recFileUsedSec: number;
  recFileManualOffsetSec: number;
  recFileExhausted: boolean;
  recFileCooldownUntil?: number;
  authError?: string;
  lastError?: {
    code: string;
    message: string;
    engine: AsrEngineKind;
    at: number;
  };
  lastSuccessAt?: number;
}

export interface AsrAccountPublic {
  id: string;
  name: string;
  enabled: boolean;
  priority: number;
  notes?: string;
  appId: string;
  secretIdMasked: string;
  hasSecretKey: boolean;
  engines: {
    flash: boolean;
    recFile: boolean;
  };
  quotas: AsrAccountQuotas;
  monthly: AsrAccountMonthlyState;
  health: AsrAccountHealth;
  flashTotalSec: number;
  flashUsedTotalSec: number;
  flashRemainingSec: number;
  flashUsagePct: number;
  recFileTotalSec: number;
  recFileUsedTotalSec: number;
  recFileRemainingSec: number;
  recFileUsagePct: number;
  createdAt: number;
  updatedAt: number;
}

export interface AsrRoutingConfig {
  strategy: AsrRoutingStrategy;
  warningThresholdPct: number;
  reserveBufferSec: number;
  maxSessionDurationMin: number;
  autoStopSilenceMin: number;
}

export type AudioRecordingMode = 'own_review' | 'competitor_deconstruct';

export type AudioSessionStatus =
  | 'recording'
  | 'completed'
  | 'stopped_quota_exhausted'
  | 'stopped_silence'
  | 'stopped_max_duration'
  | 'failed';

export interface AsrUsageLogEntry {
  id: string;
  timestamp: number;
  monthKey: string;
  sessionId: string;
  userId: string;
  displayName: string;
  mode: AudioRecordingMode;
  chunkIndex: number;
  accountId: string;
  accountName: string;
  engine: AsrEngineKind;
  audioDurationSec: number;
  latencyMs: number;
  ok: boolean;
  failoverCount: number;
  failoverReason?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface AsrPoolOverview {
  monthKey: string;
  generatedAt: number;
  routing: AsrRoutingConfig;
  accounts: AsrAccountPublic[];
  summary: {
    totalAccounts: number;
    enabledAccounts: number;
    healthyAccounts: number;
    warningAccounts: number;
    exhaustedAccounts: number;
    authErrorAccounts: number;
    totalFlashRemainingSec: number;
    totalFlashQuotaSec: number;
    totalRecFileRemainingSec: number;
    totalRecFileQuotaSec: number;
    totalRemainingSec: number;
    totalUsedSecThisMonth: number;
    todayUsedSec: number;
    poolStatus: 'available' | 'warning' | 'exhausted';
  };
  recentLogs: AsrUsageLogEntry[];
}

export interface ClientAudioQuotaSummary {
  status: 'available' | 'warning' | 'exhausted';
  monthKey: string;
  totalRemainingSec: number;
  flashRemainingSec: number;
  recFileRemainingSec: number;
  activeAccountCount: number;
  maxSessionDurationMin: number;
  autoStopSilenceMin: number;
}

export type ExplainingSignalSource =
  | 'live_control'
  | 'yellow_cart_list'
  | 'yellow_cart_card'
  | 'audio_asr'
  | 'anchor_chat';

export interface DouyinPopcardRaw {
  productId?: string;
  promotionId?: string;
  title?: string;
  priceYuan?: number;
  maxPriceYuan?: number;
  priceHeader?: string;
  cover?: string;
  linkIndex?: number;
  capturedAt?: number;
}

export interface ExplainingDetectionResult {
  linkIndex?: number;
  linkNo?: string;
  productId?: string;
  title?: string;
  priceYuan?: number;
  source: ExplainingSignalSource;
  sourceLabel: string;
  confidence: number;
  matchedBy?: string;
  evidenceText?: string;
  detectedAt: number;
}

export interface AudioExplainingProductMeta {
  linkIndex?: number;
  linkNo: string;
  productId?: string;
  title?: string;
  priceYuan?: number;
  source?: ExplainingSignalSource;
}

export interface AudioChunkRecord {
  chunkIndex: number;
  startOffsetSec: number;
  endOffsetSec: number;
  durationSec: number;
  transcriptText: string;
  editedText?: string;
  explainingProduct?: AudioExplainingProductMeta;
  asrAccountId: string;
  asrAccountName: string;
  asrEngine: AsrEngineKind;
  failoverCount?: number;
  failoverReason?: string;
  latencyMs?: number;
  status: 'transcribed' | 'edited' | 'failed';
  createdAt: number;
  updatedAt?: number;
}

export interface AudioSessionSummary {
  id: string;
  mode: AudioRecordingMode;
  status: AudioSessionStatus;
  createdByUserId: string;
  createdByName: string;
  storeId?: string;
  storeName?: string;
  competitorLabel?: string;
  roomId: string;
  roomTitle: string;
  roomUrl?: string;
  startedAt: number;
  endedAt?: number;
  totalDurationSec: number;
  chunkCount: number;
  totalCharCount: number;
  explainingLinks: string[];
  stopReason?: string;
  updatedAt: number;
}

export interface AudioSessionRecord extends AudioSessionSummary {
  chunks: AudioChunkRecord[];
}

export interface AudioScriptStructureItem {
  stage: string;
  originalExcerpt: string;
  technique: string;
  strengthOrIssue: string;
}

export interface AudioScriptDiagnosisItem {
  category: string;
  title: string;
  detail: string;
  evidence?: string;
}

export interface AudioRewrittenScriptItem {
  id: string;
  title: string;
  productLinkNo?: string;
  productName?: string;
  scenarioTag: string;
  durationHint: string;
  scriptBody: string;
  deliveryTips?: string;
  comparisonFromOriginal?: string;
  complianceWarnings?: string[];
}

export interface AudioScriptShortcutSuggestion {
  id: string;
  category: string;
  title: string;
  content: string;
  reason?: string;
}

export interface AudioScriptAnalysisResult {
  id: string;
  sessionId: string;
  mode: AudioRecordingMode;
  pipelineMode: 'single_shot' | 'two_stage_map_reduce';
  createdAt: number;
  createdBy: string;
  model: string;
  llmProfileId?: string;
  targetStoreId: string;
  targetStoreName: string;
  targetProductIds: string[];
  selectedChunkIndexes: number[];
  totalAudioDurationSec: number;
  summary: string;
  structureBreakdown: AudioScriptStructureItem[];
  diagnosis: AudioScriptDiagnosisItem[];
  rewrittenScripts: AudioRewrittenScriptItem[];
  suggestedFaqs: AiFaqSuggestion[];
  suggestedShortcuts: AudioScriptShortcutSuggestion[];
  blockedComplianceCount: number;
  appliedAt?: number;
  appliedBy?: string;
}

export interface AudioScriptAnalysisJob {
  id: string;
  sessionId: string;
  mode: AudioRecordingMode;
  status: 'running' | 'success' | 'failed';
  progress: number;
  stage: string;
  createdAt: number;
  updatedAt: number;
  finishedAt?: number;
  result?: AudioScriptAnalysisResult;
  error?: string;
}

export interface AudioRecordingStateSnapshot {
  phase: 'idle' | 'starting' | 'recording' | 'stopping';
  sessionId?: string;
  mode?: AudioRecordingMode;
  storeId?: string;
  storeName?: string;
  competitorLabel?: string;
  targetTabId?: number;
  targetTabTitle?: string;
  roomId?: string;
  roomTitle?: string;
  startedAt?: number;
  elapsedSec: number;
  chunkCount: number;
  uploadedChunks: number;
  mutedMonitor: boolean;
  rmsLevel: number;
  silenceWarning: boolean;
  explainingProduct?: AudioExplainingProductMeta;
  recentTranscripts: Array<{
    chunkIndex: number;
    text: string;
    engine: AsrEngineKind;
    accountName: string;
    at: number;
  }>;
  lastError?: string;
  stopReason?: string;
  updatedAt: number;
}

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
  | 'qc_order_cost'
  | 'refund_amt'
  | 'refund_rate'
  | 'pay_items'
  | 'avg_order_value'
  | 'old_fans_pay_ratio'
  | 'coupon_pay_amt'
  | 'exposure_count'
  | 'watch_count'
  | 'product_click_count'
  | 'watch_click_rate'
  | 'pay_orders';

export interface LiveDataAlertConfig {
  enabled: boolean;
  soundEnabled: boolean;
  minRoi1h: number;
  minOnlineUsers: number;
  minLuckyBagRemaining: number;
  maxQcCostYuan: number;
}

export interface LiveDataAlertItem {
  id: 'low_roi' | 'low_online' | 'low_lucky_bag' | 'high_qc_cost';
  severity: 'warning' | 'danger';
  title: string;
  detail: string;
}

export interface LiveDataPanelDefaults {
  primaryMetric: LiveDataMetricKey;
  secondaryMetrics: Array<LiveDataMetricKey | null>;
  defaultDetailTab: 'traffic' | 'sales' | 'qianchuan';
  qianchuanAavid?: string;
  autoRefreshEnabled?: boolean;
  refreshIntervalSec: number;
  alerts?: LiveDataAlertConfig;
}

export interface AutoCommentGroup {
  id: string;
  name: string;
  items: string[];
  updatedAt: number;
}

export interface AutoCommentTemplateConfig {
  persistent: boolean;
  intervalSec: number;
  cycleIntervalSec: number;
  order: 'sequential' | 'random';
  activeGroupId: string;
  autoPinIndices: number[];
}

export interface ExplainCarouselTemplateConfig {
  persistent: boolean;
  singleMode: 'continuous' | 'periodic';
  intervalSec: number;
  durationSec: number;
  autoPromptBoard: boolean;
  autoSendSellingPoint: boolean;
  autoPinSellingPoint: boolean;
  multiEnabled: boolean;
  order: 'sequential' | 'random';
  loopRestart: boolean;
  selectionMode: 'by_product' | 'by_index';
  selectedProductIds: string[];
  selectedIndices: number[];
  interleaveWithAiExplain: boolean;
}

export interface AutoLuckyBagTemplateConfig {
  persistent: boolean;
  intervalSec: number;
  mode: 'single_loop' | 'multi_loop' | 'list_loop';
  maxConcurrent: number;
}

export interface LiveAutomationConfig {
  dataPanel: LiveDataPanelDefaults;
  commentGroups: AutoCommentGroup[];
  autoComment: AutoCommentTemplateConfig;
  explainCarousel: ExplainCarouselTemplateConfig;
  autoLuckyBag: AutoLuckyBagTemplateConfig;
}

export interface LiveAutomationLocalRuntime {
  defaultConsoleTab: 'data' | 'automation' | 'workspace';
  running: {
    autoComment: boolean;
    explainCarousel: boolean;
    autoLuckyBag: boolean;
  };
  lastRoomId: string;
  localCommentGroupsOverride?: {
    baseCloudVersion: number;
    groups: AutoCommentGroup[];
  };
  sessionOverrides: {
    singleExplainProductId?: string;
    singleExplainLinkIndex?: number;
    selectedLuckyBagTemplateKeys: string[];
    commentCursor: number;
    carouselCursor: number;
  };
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

export interface LiveDataTrafficChannel {
  id: string;
  name: string;
  color?: string;
  trafficCount: number;
  trafficRatioPct: number;
  gmvYuan: number;
  gmvRatioPct: number;
  children?: LiveDataTrafficChannel[];
}

export interface LiveDataOnlinePoint {
  ts: number;
  label: string;
  onlineUsers: number;
  newPayAmtYuan?: number;
}

export interface LiveDataQianchuanTrendPoint {
  ts: number;
  label: string;
  payAmt1hYuan: number;
  roi1h: number;
}

export interface LiveDataQianchuanFunnel {
  exposureCount: number;
  exposureWatchRatePct: number;
  watchCount: number;
  productClickCount?: number;
  productClickRatePct?: number;
  clickPayRatePct?: number;
  payOrderCount: number;
  costYuan?: number;
  roi1h?: number;
  payAmt1hYuan?: number;
  orderCostYuan?: number;
}

export interface LiveAggregatedScreenData {
  roomId: string;
  roomTitle?: string;
  liveStatus?: string;
  metrics: Partial<Record<LiveDataMetricKey, number>>;
  onlineTrend: LiveDataOnlinePoint[];
  qianchuanTrend?: LiveDataQianchuanTrendPoint[];
  trafficChannels: LiveDataTrafficChannel[];
  channelSource: 'compass_full' | 'qianchuan_primary' | 'none';
  qianchuanFunnel?: LiveDataQianchuanFunnel;
  sources: {
    liveControlUpdatedAt?: number;
    compassUpdatedAt?: number;
    qianchuanUpdatedAt?: number;
    compassTabOpen: boolean;
    qianchuanConnected: boolean;
    payUsersSource?:
      | 'compass'
      | 'live_control_exact'
      | 'qianchuan_exact'
      | 'live_control_est'
      | 'qianchuan_est';
    roi2Diverged?: boolean;
    roi2FallbackMetrics?: LiveDataMetricKey[];
  };
  detectedQianchuanAavid?: string;
  detectedQianchuanRoomId?: string;
  lastError?: string;
  updatedAt: number;
}

export interface LuckyBagActivityRaw {
  activityId: string;
  prizeId?: string;
  prizeName: string;
  prizeImageUrl?: string;
  conditionText: string;
  drawDurationMin: number;
  drawTimeText?: string;
  prizeValueYuan: number;
  prizeCount: number;
  actStatus: 1 | 2 | number;
  countdownSec?: number;
  startTimeMs?: number;
  endTimeMs?: number;
  raw?: Record<string, unknown>;
}

export interface LuckyBagTemplateGroup {
  templateKey: string;
  prizeName: string;
  prizeImageUrl?: string;
  conditionText: string;
  drawDurationMin: number;
  drawTimeText?: string;
  prizeValueYuan: number;
  prizeCount: number;
  remainingCount: number;
  runningCount: number;
  pendingActivityIds: string[];
  runningActivityIds: string[];
  sampleActivityId: string;
  nearestCountdownSec?: number;
}

export interface LiveAutoLogEntry {
  id: string;
  timestamp: number;
  module: 'autoComment' | 'explainCarousel' | 'autoLuckyBag' | 'system';
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface AutoCommentRuntimeSnapshot {
  running: boolean;
  status:
    | 'idle'
    | 'running'
    | 'waiting'
    | 'paused_offline'
    | 'yielded_to_ai'
    | 'error_paused'
    | 'exhausted';
  activeGroupId: string;
  activeGroupName: string;
  isLocalOverride: boolean;
  currentIndex: number;
  totalItems: number;
  sentCount: number;
  consecutiveFailures: number;
  nextActionAt?: number;
  lastSentText?: string;
  lastSentAt?: number;
  lastDeferredReason?: string;
  lastError?: string;
}

export interface ExplainCarouselRuntimeSnapshot {
  running: boolean;
  status:
    | 'idle'
    | 'running'
    | 'waiting'
    | 'paused_offline'
    | 'yielded_to_ai'
    | 'error_paused'
    | 'exhausted';
  phase: 'idle' | 'holding' | 'waiting' | 'yielded_to_ai' | 'paused_offline' | 'error_paused';
  currentLinkIndex: number | null;
  currentProductId?: string;
  currentTitle?: string;
  cursorIndex: number;
  totalTargets: number;
  cycleCount: number;
  consecutiveFailures: number;
  nextActionAt?: number;
  yieldedToLinkIndex?: number | null;
  yieldReason?: string;
  yieldedAt?: number;
  lastError?: string;
}

export interface AutoLuckyBagRuntimeSnapshot {
  running: boolean;
  status:
    | 'idle'
    | 'running'
    | 'waiting'
    | 'paused_offline'
    | 'yielded_to_ai'
    | 'error_paused'
    | 'exhausted';
  mode: AutoLuckyBagTemplateConfig['mode'];
  maxConcurrent: number;
  runningActivities: LuckyBagActivityRaw[];
  templateGroups: LuckyBagTemplateGroup[];
  selectedTemplateKeys: string[];
  inFlightActivityIds: string[];
  launchedCount: number;
  consecutiveFailures: number;
  lastPollAt?: number;
  nextActionAt?: number;
  batchCopyProgress?: {
    active: boolean;
    prizeName: string;
    done: number;
    total: number;
    failed: number;
  };
  copyLogs: LiveAutomationLocalRuntime['luckyBagCopyLogs'];
  lastError?: string;
}

export interface LiveAutoUiSnapshot {
  roomId: string;
  liveStatus?: string;
  autoComment: AutoCommentRuntimeSnapshot;
  explainCarousel: ExplainCarouselRuntimeSnapshot;
  autoLuckyBag: AutoLuckyBagRuntimeSnapshot;
  logs: LiveAutoLogEntry[];
  updatedAt: number;
}

export type LiveAutoCommand =
  | {
      type: 'toggle_module';
      module: 'autoComment' | 'explainCarousel' | 'autoLuckyBag';
      running: boolean;
    }
  | {
      type: 'update_config';
      patch: Partial<LiveAutomationConfig>;
    }
  | {
      type: 'update_local_comment_groups';
      groups: AutoCommentGroup[] | null;
      baseCloudVersion?: number;
    }
  | {
      type: 'update_session_overrides';
      patch: Partial<LiveAutomationLocalRuntime['sessionOverrides']>;
    }
  | {
      type: 'refresh_lucky_bags';
    }
  | {
      type: 'start_lucky_bag_now';
      templateKey?: string;
      activityId?: string;
    }
  | {
      type: 'batch_copy_lucky_bags';
      activityId: string;
      prizeName: string;
      count: number;
    }
  | {
      type: 'abort_batch_copy_lucky_bags';
    }
  | {
      type: 'batch_delete_lucky_bags';
      activityIds: string[];
    }
  | {
      type: 'manual_explain';
      linkIndex: number;
      productId?: string;
      title?: string;
    }
  | {
      type: 'restart_carousel';
    }
  | {
      type: 'resume_carousel_now';
    };
