import type {
  AdminPermissions,
  AiMemoryItem,
  AsrAccountQuotas,
  AsrRoutingConfig,
  AssistantStateBundle,
  AutoSendGuardMode,
  BlockRule,
  BuyerJourneyPersonaKey,
  BuyerJourneyStageKey,
  BuyerJourneyStep,
  BuyerJourneyVersion,
  CloudSyncConfig,
  CloudUserPublic,
  CloudUserRole,
  FaqItem,
  FilterConfig,
  IdleWarmupConfig,
  KnowledgeDocItem,
  KpiTargetsConfig,
  LlmConfig,
  LlmPresetId,
  LlmProfile,
  PromptVariableKey,
  ProductItem,
  QuickScriptItem,
  ReminderRule,
  SelectorConfig,
  StoreLlmOverride,
  StoreMatchRules,
  StoreProfile,
  StreamKeepaliveConfig,
  UserFeaturePermissions,
  WarmupTopicItem,
} from './types.js';
import {
  createDefaultLiveAutomationConfig,
  normalizeLiveAutomationConfig,
} from './live-automation.js';
import { sanitizeWarmupAccountNicknames } from './warmup-filter.js';

export const DOUYIN_INSPECT_HOST_RE = /(^|\.)(douyin\.com|jinritemai\.com)$/i;

export const AI_FORBIDDEN_PHRASE_PRESETS: readonly string[] = [
  '全网最低价',
  '包终身质保',
  '免费送货上楼安装',
  '现货当天发',
  '绝对不掉色',
  '零甲醛',
  '100%无色差',
  '无条件全额退款',
  '假一赔十',
  '永远不变形',
];

function sanitizeForbiddenPhraseList(raw?: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const clean = String(item ?? '').trim().slice(0, 120);
    if (clean.length < 2) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

export function sanitizeAiMemories(raw?: unknown): AiMemoryItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: AiMemoryItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<AiMemoryItem>;
    const question = String(obj.question ?? '').trim().slice(0, 140);
    const preferredAnswer = String(obj.preferredAnswer ?? '').trim().slice(0, 240);
    if (!question || !preferredAnswer) continue;
    const dedupeKey = `${question.toLowerCase()}||${preferredAnswer.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push({
      id: String(obj.id || '').trim() || generateId('aimem'),
      kind: obj.kind === 'approved_example' ? 'approved_example' : 'correction',
      question,
      preferredAnswer,
      wrongAnswer: obj.wrongAnswer ? String(obj.wrongAnswer).trim().slice(0, 240) : undefined,
      note: obj.note ? String(obj.note).trim().slice(0, 120) : undefined,
      createdAt: Number(obj.createdAt) || Date.now(),
      createdBy: obj.createdBy ? String(obj.createdBy).trim().slice(0, 40) : undefined,
      enabled: obj.enabled !== false,
    });
    if (out.length >= 50) break;
  }
  return out;
}

const VALID_BUYER_JOURNEY_STAGE_LABELS: Record<BuyerJourneyStageKey, string> = {
  entry: '进房破冰',
  specs: '材质尺寸',
  concerns: '细节顾虑',
  trust: '价格售后',
  closing: '拍下收口',
};

const VALID_BUYER_JOURNEY_PERSONA_LABELS: Record<BuyerJourneyPersonaKey, string> = {
  style: '颜值配色控',
  size: '尺寸空间党',
  quality: '材质承重控',
  easy_care: '省心安装党',
  value: '精算优惠控',
  urgent: '急单现货控',
};

export function sanitizeBuyerJourneyScripts(raw?: unknown): BuyerJourneyVersion[] {
  if (!Array.isArray(raw)) return [];
  const out: BuyerJourneyVersion[] = [];
  const stageFallbackOrder: BuyerJourneyStageKey[] = [
    'entry',
    'specs',
    'concerns',
    'trust',
    'closing',
  ];

  for (const rawVer of raw) {
    if (!rawVer || typeof rawVer !== 'object') continue;
    const v = rawVer as Partial<BuyerJourneyVersion>;
    if (!Array.isArray(v.steps)) continue;

    const cleanSteps: BuyerJourneyStep[] = [];
    for (let idx = 0; idx < v.steps.length; idx += 1) {
      const rawStep = v.steps[idx];
      if (!rawStep || typeof rawStep !== 'object') continue;
      const s = rawStep as Partial<BuyerJourneyStep>;
      const rawItem = s.item;
      if (!rawItem || typeof rawItem !== 'object') continue;
      const itemObj = rawItem as Partial<WarmupTopicItem>;
      const text = String(itemObj.text ?? '').trim();
      if (!text) continue;

      const stageCandidate = String(s.stage ?? '').trim() as BuyerJourneyStageKey;
      const stage: BuyerJourneyStageKey =
        stageCandidate in VALID_BUYER_JOURNEY_STAGE_LABELS
          ? stageCandidate
          : stageFallbackOrder[idx % stageFallbackOrder.length];
      const stageLabel =
        String(s.stageLabel ?? '').trim() || VALID_BUYER_JOURNEY_STAGE_LABELS[stage];
      const category = String(itemObj.category ?? '').trim() || stageLabel;
      const id = String(itemObj.id ?? '').trim() || generateId('bjstep');

      cleanSteps.push({
        stage,
        stageLabel,
        item: {
          id,
          category,
          text,
          enabled: itemObj.enabled !== false,
        },
      });
    }

    if (cleanSteps.length === 0) continue;

    const personaCandidate = String(v.persona ?? '').trim() as BuyerJourneyPersonaKey;
    const persona: BuyerJourneyPersonaKey =
      personaCandidate in VALID_BUYER_JOURNEY_PERSONA_LABELS ? personaCandidate : 'style';
    const personaLabel =
      String(v.personaLabel ?? '').trim() || VALID_BUYER_JOURNEY_PERSONA_LABELS[persona];
    const title = String(v.title ?? '').trim() || `${personaLabel}剧本`;
    const shortLabel = String(v.shortLabel ?? '').trim() || title.slice(0, 12);
    const id = String(v.id ?? '').trim() || generateId('bjv');
    const targetLinkNo = v.targetLinkNo ? String(v.targetLinkNo).trim() : undefined;
    const targetProductName = v.targetProductName
      ? String(v.targetProductName).trim()
      : undefined;

    out.push({
      id,
      title,
      shortLabel,
      persona,
      personaLabel,
      ...(targetLinkNo ? { targetLinkNo } : {}),
      ...(targetProductName ? { targetProductName } : {}),
      source: v.source === 'ai' ? 'ai' : 'local',
      steps: cleanSteps,
    });
  }

  return out;
}

export function isDouyinInspectHost(hostname?: string): boolean {
  return DOUYIN_INSPECT_HOST_RE.test((hostname || '').trim().toLowerCase());
}

export function isDouyinInspectUrl(rawUrl?: string): boolean {
  const input = String(rawUrl || '').trim();
  if (!input) return false;
  try {
    const parsed = new URL(input);
    const protocol = parsed.protocol.toLowerCase();
    if (protocol !== 'https:' && protocol !== 'http:') return false;
    return isDouyinInspectHost(parsed.hostname);
  } catch {
    return false;
  }
}

export function normalizeAdminPermissions(
  raw?: Partial<AdminPermissions> | null,
  isSuperAdmin = false,
): AdminPermissions {
  if (isSuperAdmin) {
    return {
      canInspectScreen: true,
      canInspectTabs: true,
      inspectDouyinOnly: raw?.inspectDouyinOnly !== false,
      canManageAudioScripts: true,
      canManageAsrAccounts: true,
    };
  }
  return {
    canInspectScreen: Boolean(raw?.canInspectScreen),
    canInspectTabs: Boolean(raw?.canInspectTabs),
    inspectDouyinOnly: raw?.inspectDouyinOnly !== false,
    canManageAudioScripts: raw?.canManageAudioScripts !== false,
    canManageAsrAccounts: Boolean(raw?.canManageAsrAccounts),
  };
}

export function normalizeUserFeaturePermissions(
  raw: Partial<UserFeaturePermissions> | null | undefined,
  role: CloudUserRole,
  isSuperAdmin = false,
): UserFeaturePermissions {
  if (isSuperAdmin) {
    return { canRecordLiveAudio: true, canAutoSendAiReply: true };
  }
  if (role === 'admin') {
    return {
      canRecordLiveAudio: raw?.canRecordLiveAudio !== false,
      canAutoSendAiReply: raw?.canAutoSendAiReply !== false,
    };
  }
  return {
    canRecordLiveAudio: Boolean(raw?.canRecordLiveAudio),
    canAutoSendAiReply: Boolean(raw?.canAutoSendAiReply),
  };
}

export function canUserRecordLiveAudio(user?: CloudUserPublic | null): boolean {
  if (!user || !user.enabled) return false;
  return normalizeUserFeaturePermissions(
    user.featurePermissions,
    user.role,
    user.isSuperAdmin,
  ).canRecordLiveAudio;
}

export function canUserAutoSendAiReply(user?: CloudUserPublic | null): boolean {
  if (!user || !user.enabled) return false;
  return normalizeUserFeaturePermissions(
    user.featurePermissions,
    user.role,
    user.isSuperAdmin,
  ).canAutoSendAiReply;
}

export function canAdminManageAudioScripts(user?: CloudUserPublic | null): boolean {
  if (!user || !user.enabled || user.role !== 'admin') return false;
  if (user.isSuperAdmin) return true;
  return normalizeAdminPermissions(user.adminPermissions, false).canManageAudioScripts;
}

export function canAdminManageAsrAccounts(user?: CloudUserPublic | null): boolean {
  if (!user || !user.enabled || user.role !== 'admin') return false;
  if (user.isSuperAdmin) return true;
  return normalizeAdminPermissions(user.adminPermissions, false).canManageAsrAccounts;
}

export function formatChinaMonthKey(ts = Date.now()): string {
  const chinaDate = new Date(ts + 8 * 3600_000);
  const year = chinaDate.getUTCFullYear();
  const month = String(chinaDate.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export function createDefaultAsrAccountQuotas(): AsrAccountQuotas {
  return {
    flashMonthlyFreeSec: 18000,
    flashExtraPackSec: 0,
    recFileMonthlyFreeSec: 36000,
    recFileExtraPackSec: 0,
  };
}

export function createDefaultAsrRoutingConfig(): AsrRoutingConfig {
  return {
    strategy: 'priority_cascade',
    warningThresholdPct: 85,
    reserveBufferSec: 60,
    maxSessionDurationMin: 180,
    autoStopSilenceMin: 10,
  };
}

export const MIN_IDLE_WARMUP_SECONDS = 15;
export const MAX_IDLE_WARMUP_SECONDS = 300;

function normalizeIdleWarmupConfig(
  input: Partial<IdleWarmupConfig> | undefined,
  defaults: IdleWarmupConfig,
): IdleWarmupConfig {
  const merged = {
    ...defaults,
    ...(input || {}),
  };
  const idleSeconds = Number(merged.idleSeconds);
  const cooldownSeconds = Number(merged.cooldownSeconds);
  const autoPrefillWhenEmpty = Boolean(merged.autoPrefillWhenEmpty);
  return {
    ...merged,
    autoPrefillWhenEmpty,
    autoSendAfterPrefill: autoPrefillWhenEmpty && Boolean(merged.autoSendAfterPrefill),
    warmupMode: merged.warmupMode === 'random' ? 'random' : 'journey',
    idleSeconds: Math.max(
      MIN_IDLE_WARMUP_SECONDS,
      Math.min(
        MAX_IDLE_WARMUP_SECONDS,
        Number.isFinite(idleSeconds) && idleSeconds > 0
          ? Math.round(idleSeconds)
          : defaults.idleSeconds,
      ),
    ),
    cooldownSeconds: Math.max(
      15,
      Math.min(
        3600,
        Number.isFinite(cooldownSeconds) && cooldownSeconds > 0
          ? Math.round(cooldownSeconds)
          : defaults.cooldownSeconds,
      ),
    ),
  };
}

export function generateId(prefix = 'id'): string {
  const rand =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export function generateSessionId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const bytes = Array.from({ length: 16 }, () => Math.floor(Math.random() * 256));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function formatDateKey(timestamp = Date.now()): string {
  const d = new Date(timestamp);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export const DEFAULT_DOUYIN_SELECTORS: SelectorConfig = {
  chatListSelector: '.webcast-chatroom___list',
  chatItemSelector: '.webcast-chatroom___item',
  bottomMessageClass: 'webcast-chatroom___bottom_message',
  anchorBadgeSelector: 'img[src*="webcast_anchor_badge"]',
  contentTextSelector: '.webcast-chatroom___content-with-emoji-text',
  editorSelector: '#chatInput [data-slate-editor="true"][contenteditable="true"]',
  chatInputContainerSelector: '#chatInput, .webcast-chatroom___input-container, [data-e2e="live-chatting"]',
  sendButtonSelector:
    '.webcast-chatroom___send-btn, [data-e2e="live-chat-send"], [data-e2e="live-chatting-send-btn"], .webcast-chatroom___enter',
};

export interface LlmPresetTemplate {
  id: LlmPresetId;
  label: string;
  baseUrl: string;
  chatPath: string;
  model: string;
  recommendedModels: string[];
  userAgent: string;
  description: string;
  supportsThinking: boolean;
}

export const LLM_PRESETS: Record<LlmPresetId, LlmPresetTemplate> = {
  'opencode-go': {
    id: 'opencode-go',
    label: 'OpenCode Go',
    baseUrl: 'https://opencode.ai/zen/go/v1',
    chatPath: '/chat/completions',
    model: 'deepseek-v4.1-flash',
    recommendedModels: ['deepseek-v4.1-flash', 'deepseek-v3.2', 'deepseek-chat'],
    userAgent: 'douyin-live-assistant/1.0.0',
    description: '内置 x-opencode-session 与 User-Agent 协议头，默认关闭深度思考加速首字响应',
    supportsThinking: true,
  },
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek 官方',
    baseUrl: 'https://api.deepseek.com/v1',
    chatPath: '/chat/completions',
    model: 'deepseek-chat',
    recommendedModels: ['deepseek-chat', 'deepseek-reasoner'],
    userAgent: '',
    description: 'DeepSeek 官方 API，支持 deepseek-chat / deepseek-reasoner 与 thinking 开关',
    supportsThinking: true,
  },
  siliconflow: {
    id: 'siliconflow',
    label: '硅基流动 SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    chatPath: '/chat/completions',
    model: 'deepseek-ai/DeepSeek-V3.2',
    recommendedModels: [
      'deepseek-ai/DeepSeek-V3.2',
      'Pro/deepseek-ai/DeepSeek-V3.2',
      'deepseek-ai/DeepSeek-V3.1',
      'deepseek-ai/DeepSeek-R1',
    ],
    userAgent: '',
    description: '硅基流动接口，支持 enable_thinking 深度思考与 thinking_budget 控制',
    supportsThinking: true,
  },
  'openai-compatible': {
    id: 'openai-compatible',
    label: '自定义 OpenAI 兼容',
    baseUrl: 'https://api.openai.com/v1',
    chatPath: '/chat/completions',
    model: 'gpt-4o-mini',
    recommendedModels: ['gpt-4o-mini', 'deepseek-chat', 'qwen-plus'],
    userAgent: '',
    description: '适用于自定义网关、本地 Ollama 或第三方 OpenAI 兼容中转服务',
    supportsThinking: true,
  },
};

export interface PromptVariableMeta {
  key: PromptVariableKey;
  token: string;
  label: string;
  description: string;
  scope: 'reply' | 'warmup' | 'both';
}

export const PROMPT_VARIABLES: PromptVariableMeta[] = [
  { key: 'audience_name', token: '{{audience_name}}', label: '观众昵称', description: '当前提问观众昵称', scope: 'reply' },
  { key: 'audience_message', token: '{{audience_message}}', label: '观众弹幕', description: '当前需要回复的弹幕内容', scope: 'reply' },
  { key: 'detected_topics', token: '{{detected_topics}}', label: '识别话题', description: '自动识别出的话题标签', scope: 'reply' },
  { key: 'user_context', token: '{{user_context}}', label: '同用户上下文', description: '该观众近期连续追问记录', scope: 'reply' },
  { key: 'product_catalog', token: '{{product_catalog}}', label: '商品参数库', description: '链接号/材质/尺寸/快递/发货地等结构化参数', scope: 'both' },
  { key: 'matched_faqs', token: '{{matched_faqs}}', label: '命中FAQ话术', description: '与当前问题匹配的FAQ及标准答复', scope: 'both' },
  { key: 'knowledge_docs', token: '{{knowledge_docs}}', label: '资料库知识', description: '工艺/售后/快递规则等补充资料', scope: 'both' },
  { key: 'recent_warmups', token: '{{recent_warmups}}', label: '已用暖场词', description: '避免重复生成的最近暖场记录', scope: 'warmup' },
  { key: 'recent_viewer_topics', token: '{{recent_viewer_topics}}', label: '公屏热点话题', description: '近期公屏高频关注词', scope: 'warmup' },
  { key: 'max_chars', token: '{{max_chars}}', label: '字数上限', description: '单条回复最大字数限制', scope: 'both' },
];

export const DEFAULT_PROMPT_VARIABLES: PromptVariableKey[] = PROMPT_VARIABLES.map((v) => v.key);

export interface PromptStylePreset {
  id: string;
  label: string;
  description: string;
  systemPrompt: string;
  warmupSystemPrompt: string;
  maxReplyChars: number;
  temperature: number;
}

export const DEFAULT_SYSTEM_PROMPT = [
  '你是家居品牌直播间的官方场控助手，请严格围绕当前店铺所售家具产品（以【商品资料】【优先相关FAQ】【资料库补充】为准）服务直播间观众。',
  '回答基调：专业克制、热情真诚、重点突出当前店铺对应链接的核心用料、尺寸规格、安装方式、发货赠品与售后保障，绝不混淆其他店铺的材质或工艺。',
  '请结合【该观众近期上下文对话】理解追问指代（如上一句提到的链接号、颜色、材质、尺寸或安装场景），绝对不要编造未提及的尺寸、价格、木种/材质或物流承诺；资料未写明的请引导主播镜头展示或查看小黄车详情页。',
  '输出要求：生成 2 条可直接发在公屏的口语化回复（用「亲」称呼），每条不超过字数上限。',
  '只返回 JSON 对象：{"replies": ["回复1", "回复2"]}，不要输出 Markdown 代码块或额外解释。',
].join('\n');

export const DEFAULT_WARMUP_SYSTEM_PROMPT = [
  '你是家居品牌直播间的暖场互动助手。当前公屏冷场，你需要【扮演刚刷进来的真实普通买家】在公屏向主播发问。',
  '核心风格：必须极度简短口语化（严格 5~16 个字），一句只问 1 个买家最关心的痛点（如问尺寸/颜色/材质/安装/发货/到手价/赠品），禁止堆砌参数、禁止长篇大论或两个问题塞一句、禁止「主播能近景对比一下……再演示一下……」这种假广告句。',
  '视角铁律：只能用真实买家口吻发问（如「纯实木的吗」「镜子能转吗」「1米2占地多大」「多久发货」「有运费险吗」）；严禁出现主播/场控喊话口吻（禁止「家人们」「亲」「扣字」「报地址」「咱家」「小黄车」「放心拍」）。',
  '要求：贴合当前店铺【商品资料】和【近期观众关注话题】，避免与【最近已使用暖场】重复。只返回 JSON 对象：{"replies": ["短问1", "短问2", "短问3"]}，不要输出 Markdown 代码块或额外解释。',
].join('\n');

export const DEFAULT_USER_PROMPT_TEMPLATE = [
  '【观众信息】昵称：{{audience_name}} | 识别话题：{{detected_topics}}',
  '【当前弹幕问题】{{audience_message}}',
  '',
  '【该观众近期上下文对话】',
  '{{user_context}}',
  '',
  '【商品与参数库】',
  '{{product_catalog}}',
  '',
  '【优先参考FAQ话术】',
  '{{matched_faqs}}',
  '',
  '【资料库补充】',
  '{{knowledge_docs}}',
  '',
  '只返回 JSON 对象：{"replies": ["回复1", "回复2"]}，每条控制在 {{max_chars}} 字以内。',
].join('\n');

export const DEFAULT_WARMUP_USER_PROMPT_TEMPLATE = [
  '【商品与参数库】',
  '{{product_catalog}}',
  '',
  '【高客单常见FAQ热点】',
  '{{matched_faqs}}',
  '',
  '【资料库补充】',
  '{{knowledge_docs}}',
  '',
  '【近期公屏关注话题】{{recent_viewer_topics}}',
  '【最近已使用暖场（请勿重复）】{{recent_warmups}}',
  '',
  '请站在真实普通买家视角在公屏发问，生成 3 条极简口语化短问题（每条 5~16 字，一句只问 1 个核心点，严禁写成主播/场控或长篇广告句），只返回 JSON：{"replies": ["短问1", "短问2", "短问3"]}。',
].join('\n');

export const PROMPT_STYLE_PRESETS: PromptStylePreset[] = [
  {
    id: 'luxury-pro',
    label: '品牌专业质感',
    description: '克制自信，严格依当前店铺商品用料与售后保障作答，不混用他店话术',
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    warmupSystemPrompt: DEFAULT_WARMUP_SYSTEM_PROMPT,
    maxReplyChars: 45,
    temperature: 0.4,
  },
  {
    id: 'warm-fast',
    label: '热情促单快节奏',
    description: '口语紧凑，快速点明链接号、现货与下单路径，适合高流量时段',
    systemPrompt: [
      '你是高转化家居直播间的金牌场控，擅长用热情紧凑、有说服力的口语帮观众消除疑虑并引导下单小黄车对应链接。',
      '先直接正面回答观众关于材质、尺寸、安装、快递、发货地或售后的核心问题，再顺带强调【当前店铺主推链接现货与售后保障】优势，绝不编造未写入商品/资料库的参数。',
      '生成 2 条可直接发公屏的短句回复（用「亲」或「宝宝」），每条不超过字数上限。只返回 JSON：{"replies": ["回复1", "回复2"]}。',
    ].join('\n'),
    warmupSystemPrompt: [
      '你是轻奢家居直播间的暖场助手，冷场时需要扮演高意向真实买家向主播发出简短提问。',
      '每条必须极简口语化（5~16字，只问1个具体痛点，如材质/颜色/尺寸/发货/售后），严禁主播或场控口吻（禁止家人们、扣字、咱家等），避免和最近暖场重复。只返回 JSON：{"replies": ["短问1", "短问2", "短问3"]}。',
    ].join('\n'),
    maxReplyChars: 40,
    temperature: 0.5,
  },
  {
    id: 'concise-factual',
    label: '极简精准直答',
    description: '超短直给参数/尺寸/物流答案（<=32字），省眼好读',
    systemPrompt: [
      '你是严格忠于商品参数与资料库的直播间技术客服助手。',
      '只依据提供的【商品与参数库】【FAQ】【资料库】直接作答，禁止客套废话与夸大描述，未写明的参数明确提示以详情页为准。',
      '生成 2 条干脆精准的公屏短回复，每条不超过字数上限。只返回 JSON：{"replies": ["回复1", "回复2"]}。',
    ].join('\n'),
    warmupSystemPrompt: [
      '你是家居直播间的买家视角提问助手，扮演关注细节的真实买家，发出 3 条 5~14 字的极简真实短问（如厚度、尺寸、颜色实拍、快递破损赔付）。',
      '严禁长句或主播/场控喊话口吻。只返回 JSON：{"replies": ["短问1", "短问2", "短问3"]}。',
    ].join('\n'),
    maxReplyChars: 32,
    temperature: 0.2,
  },
];

export function createDefaultLlmProfile(preset: LlmPresetId): LlmProfile {
  const tpl = LLM_PRESETS[preset];
  const idMap: Record<LlmPresetId, string> = {
    'opencode-go': 'profile_opencode_go',
    deepseek: 'profile_deepseek',
    siliconflow: 'profile_siliconflow',
    'openai-compatible': 'profile_custom',
  };
  return {
    id: idMap[preset],
    label: tpl.label,
    preset,
    baseUrl: tpl.baseUrl,
    chatPath: tpl.chatPath,
    model: tpl.model,
    apiKey: '',
    userAgent: tpl.userAgent,
    sessionId: generateSessionId(),
    customHeaders: [],
    thinkingEnabled: false,
    thinkingBudget: 1024,
    reasoningEffort: 'none',
    thinkingParamStyle: 'auto',
    maxTokens: 512,
    enableStream: true,
    temperature: 0.4,
  };
}

export function createDefaultLlmProfiles(): LlmProfile[] {
  return [
    createDefaultLlmProfile('opencode-go'),
    createDefaultLlmProfile('deepseek'),
    createDefaultLlmProfile('siliconflow'),
    createDefaultLlmProfile('openai-compatible'),
  ];
}

export function createDefaultLlmConfig(preset: LlmPresetId = 'opencode-go'): LlmConfig {
  const profile = createDefaultLlmProfile(preset);
  return {
    preset: profile.preset,
    baseUrl: profile.baseUrl,
    chatPath: profile.chatPath,
    model: profile.model,
    apiKey: profile.apiKey,
    userAgent: profile.userAgent,
    sessionId: profile.sessionId,
    customHeaders: [...profile.customHeaders],
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    warmupSystemPrompt: DEFAULT_WARMUP_SYSTEM_PROMPT,
    userPromptTemplate: DEFAULT_USER_PROMPT_TEMPLATE,
    warmupUserPromptTemplate: DEFAULT_WARMUP_USER_PROMPT_TEMPLATE,
    promptVariables: [...DEFAULT_PROMPT_VARIABLES],
    forbiddenPhrases: [],
    aiMemories: [],
    promptCacheOptimized: true,
    smartProductFilterEnabled: true,
    maxProductsInPrompt: 5,
    maxReplyChars: 45,
    temperature: profile.temperature,
    thinkingEnabled: profile.thinkingEnabled,
    thinkingBudget: profile.thinkingBudget,
    reasoningEffort: profile.reasoningEffort,
    thinkingParamStyle: profile.thinkingParamStyle,
    maxTokens: profile.maxTokens,
    enableStream: profile.enableStream,
    autoDraftMode: 'all_questions',
    autoDraftUnmatched: true,
    autoPrefillAiReply: false,
    autoSendAiReply: false,
    autoSendGuardMode: 'faq_and_safe',
    contextWindowSize: 5,
    autoDraftCooldownMs: 1500,
    fallbackEnabled: false,
    fallbackProfileId: '',
    retryCount: 2,
    retryDelayMs: 1000,
  };
}

export function applyLlmProfileToConfig(profile: LlmProfile, current: LlmConfig): LlmConfig {
  return {
    ...current,
    preset: profile.preset,
    baseUrl: profile.baseUrl,
    chatPath: profile.chatPath,
    model: profile.model,
    apiKey: profile.apiKey,
    userAgent: profile.userAgent,
    sessionId: profile.sessionId || current.sessionId || generateSessionId(),
    customHeaders: profile.customHeaders.map((h) => ({ ...h })),
    thinkingEnabled: profile.thinkingEnabled,
    thinkingBudget: profile.thinkingBudget,
    reasoningEffort: profile.reasoningEffort,
    thinkingParamStyle: profile.thinkingParamStyle,
    maxTokens: profile.maxTokens,
    enableStream: profile.enableStream,
    temperature: profile.temperature,
  };
}

export function extractProfileFromConfig(config: LlmConfig, base: LlmProfile): LlmProfile {
  return {
    ...base,
    preset: config.preset,
    baseUrl: config.baseUrl,
    chatPath: config.chatPath,
    model: config.model,
    apiKey: config.apiKey,
    userAgent: config.userAgent,
    sessionId: config.sessionId,
    customHeaders: config.customHeaders.map((h) => ({ ...h })),
    thinkingEnabled: config.thinkingEnabled,
    thinkingBudget: config.thinkingBudget,
    reasoningEffort: config.reasoningEffort,
    thinkingParamStyle: config.thinkingParamStyle,
    maxTokens: config.maxTokens,
    enableStream: config.enableStream,
    temperature: config.temperature,
  };
}

export function createDefaultFilterConfig(): FilterConfig {
  const blockRules: BlockRule[] = [
    { id: 'blk_k1', pattern: '扣1', mode: 'core', enabled: true, note: '屏蔽扣1下单刷屏' },
    { id: 'blk_k2', pattern: '扣2', mode: 'core', enabled: true, note: '屏蔽扣2下单刷屏' },
    { id: 'blk_k3', pattern: '扣3', mode: 'core', enabled: true, note: '屏蔽扣3下单刷屏' },
    { id: 'blk_yp', pattern: '已拍', mode: 'core', enabled: true, note: '屏蔽单纯已拍，保留实质追问' },
    { id: 'blk_xd', pattern: '已下单', mode: 'core', enabled: true, note: '屏蔽单纯已下单' },
    { id: 'blk_xy', pattern: '想要', mode: 'exact', enabled: true, note: '屏蔽纯想要刷屏' },
    { id: 'blk_666', pattern: '666', mode: 'exact', enabled: true, note: '屏蔽数字捧场' },
    { id: 'blk_dk', pattern: '打卡', mode: 'exact', enabled: true, note: '屏蔽打卡签到' },
  ];
  return {
    hideAnchor: true,
    hideSystem: true,
    hideWarmupAccount: true,
    questionOnly: false,
    ignoredNicknames: [],
    warmupAccountNicknames: [],
    maxDisplayComments: 200,
    enableBlockRules: true,
    blockRules,
    minDisplayChars: 2,
    minDisplayWords: 0,
    minAiDraftChars: 2,
    minAiDraftWords: 0,
    hideNumericOnly: true,
  };
}

export function createStoreLlmOverride(
  config: LlmConfig,
  activeLlmProfileId?: string,
): StoreLlmOverride {
  return {
    activeLlmProfileId,
    systemPrompt: config.systemPrompt,
    warmupSystemPrompt: config.warmupSystemPrompt,
    userPromptTemplate: config.userPromptTemplate,
    warmupUserPromptTemplate: config.warmupUserPromptTemplate,
    promptVariables: [...(config.promptVariables || DEFAULT_PROMPT_VARIABLES)],
    forbiddenPhrases: sanitizeForbiddenPhraseList(config.forbiddenPhrases),
    aiMemories: sanitizeAiMemories(config.aiMemories),
    promptCacheOptimized: config.promptCacheOptimized !== false,
    smartProductFilterEnabled: config.smartProductFilterEnabled !== false,
    maxProductsInPrompt: Math.max(1, Math.min(20, Math.round(config.maxProductsInPrompt ?? 5))),
    maxReplyChars: config.maxReplyChars,
    temperature: config.temperature,
    autoDraftMode: config.autoDraftMode,
    autoDraftUnmatched: config.autoDraftUnmatched,
    autoPrefillAiReply: config.autoPrefillAiReply,
    autoSendAiReply: Boolean(config.autoSendAiReply),
    autoSendGuardMode: normalizeAutoSendGuardMode(config.autoSendGuardMode),
    contextWindowSize: config.contextWindowSize,
    autoDraftCooldownMs: config.autoDraftCooldownMs,
  };
}

export function createStoreProfile(options: {
  id?: string;
  name: string;
  notes?: string;
  isDefault?: boolean;
  matchRules?: Partial<StoreMatchRules>;
  cloneFrom?: StoreProfile | AssistantStateBundle;
}): StoreProfile {
  const defaultLlm = createDefaultLlmConfig('opencode-go');
  const src = options.cloneFrom;
  const srcLlmOverride: StoreLlmOverride = src
    ? 'llmOverride' in src
      ? src.llmOverride
      : createStoreLlmOverride(src.llmConfig, src.activeLlmProfileId)
    : createStoreLlmOverride(defaultLlm, 'profile_opencode_go');

  const srcFilter = src?.filterConfig ?? createDefaultFilterConfig();
  const srcKeepalive = src?.streamKeepaliveConfig ?? createDefaultStreamKeepaliveConfig();

  return {
    id: options.id || generateId('store'),
    name: options.name.trim() || '未命名店铺',
    notes: options.notes?.trim() || '',
    isDefault: Boolean(options.isDefault),
    matchRules: {
      roomIds: [...(options.matchRules?.roomIds || [])],
      titleKeywords: [...(options.matchRules?.titleKeywords || [])],
      urlPatterns: [...(options.matchRules?.urlPatterns || [])],
    },
    faqs: src ? src.faqs.map((f) => ({ ...f, keywords: [...f.keywords] })) : [],
    products: src ? src.products.map((p) => ({ ...p })) : [],
    knowledgeDocs: src ? (src.knowledgeDocs || []).map((d) => ({ ...d, tags: [...d.tags] })) : [],
    scripts: src ? src.scripts.map((s) => ({ ...s })) : [],
    warmups: src ? src.warmups.map((w) => ({ ...w })) : [],
    buyerJourneyScripts: src ? sanitizeBuyerJourneyScripts(src.buyerJourneyScripts) : [],
    reminders: src ? src.reminders.map((r) => ({ ...r })) : [],
    idleWarmupConfig: src
      ? { ...src.idleWarmupConfig }
      : {
          enabled: true,
          idleSeconds: 60,
          cooldownSeconds: 60,
          useAiWhenIdle: false,
          autoPrefillWhenEmpty: false,
          autoSendAfterPrefill: false,
          warmupMode: 'journey',
          soundAlert: false,
        },
    filterConfig: {
      ...createDefaultFilterConfig(),
      ...srcFilter,
      hideWarmupAccount: srcFilter.hideWarmupAccount !== false,
      ignoredNicknames: [...(srcFilter.ignoredNicknames || [])],
      warmupAccountNicknames: sanitizeWarmupAccountNicknames(srcFilter.warmupAccountNicknames),
      blockRules: (srcFilter.blockRules || []).map((r) => ({ ...r })),
    },
    streamKeepaliveConfig: {
      ...createDefaultStreamKeepaliveConfig(),
      ...srcKeepalive,
      promptKeywords: [...(srcKeepalive.promptKeywords || [])],
    },
    liveAutomationConfig: src?.liveAutomationConfig
      ? normalizeLiveAutomationConfig(src.liveAutomationConfig)
      : createDefaultLiveAutomationConfig(),
    llmOverride: {
      ...srcLlmOverride,
      promptVariables: [...(srcLlmOverride.promptVariables || DEFAULT_PROMPT_VARIABLES)],
      forbiddenPhrases: sanitizeForbiddenPhraseList(srcLlmOverride.forbiddenPhrases),
      aiMemories: sanitizeAiMemories(srcLlmOverride.aiMemories),
      promptCacheOptimized: srcLlmOverride.promptCacheOptimized !== false,
      smartProductFilterEnabled: srcLlmOverride.smartProductFilterEnabled !== false,
      maxProductsInPrompt: Math.max(
        1,
        Math.min(20, Math.round(srcLlmOverride.maxProductsInPrompt ?? 5)),
      ),
    },
  };
}

export function extractStoreFromState(
  state: AssistantStateBundle,
  base: StoreProfile,
): StoreProfile {
  return {
    ...base,
    faqs: state.faqs.map((f) => ({ ...f, keywords: [...f.keywords] })),
    products: state.products.map((p) => ({ ...p })),
    knowledgeDocs: (state.knowledgeDocs || []).map((d) => ({ ...d, tags: [...d.tags] })),
    scripts: state.scripts.map((s) => ({ ...s })),
    warmups: state.warmups.map((w) => ({ ...w })),
    buyerJourneyScripts: sanitizeBuyerJourneyScripts(state.buyerJourneyScripts),
    reminders: state.reminders.map((r) => ({ ...r })),
    idleWarmupConfig: { ...state.idleWarmupConfig },
    filterConfig: {
      ...state.filterConfig,
      hideWarmupAccount: state.filterConfig.hideWarmupAccount !== false,
      ignoredNicknames: [...(state.filterConfig.ignoredNicknames || [])],
      warmupAccountNicknames: sanitizeWarmupAccountNicknames(
        state.filterConfig.warmupAccountNicknames,
      ),
      blockRules: (state.filterConfig.blockRules || []).map((r) => ({ ...r })),
    },
    streamKeepaliveConfig: {
      ...state.streamKeepaliveConfig,
      promptKeywords: [...(state.streamKeepaliveConfig.promptKeywords || [])],
    },
    liveAutomationConfig: state.liveAutomationConfig
      ? normalizeLiveAutomationConfig(state.liveAutomationConfig)
      : base.liveAutomationConfig
        ? normalizeLiveAutomationConfig(base.liveAutomationConfig)
        : createDefaultLiveAutomationConfig(),
    llmOverride: createStoreLlmOverride(state.llmConfig, state.activeLlmProfileId),
  };
}

export function syncActiveStoreFromState(state: AssistantStateBundle): AssistantStateBundle {
  const stores = Array.isArray(state.stores) ? state.stores : [];
  if (stores.length === 0) return state;
  return {
    ...state,
    stores: stores.map((s) =>
      s.id === state.activeStoreId ? extractStoreFromState(state, s) : s,
    ),
  };
}

export function applyStoreToState(
  state: AssistantStateBundle,
  targetStoreId: string,
): AssistantStateBundle {
  const stores = Array.isArray(state.stores) ? state.stores : [];
  if (stores.length === 0) return state;

  const updatedStores = stores.map((s) =>
    s.id === state.activeStoreId ? extractStoreFromState(state, s) : s,
  );
  const target = updatedStores.find((s) => s.id === targetStoreId);
  if (!target) return state;

  const targetProfile = target.llmOverride.activeLlmProfileId
    ? state.llmProfiles.find((p) => p.id === target.llmOverride.activeLlmProfileId)
    : undefined;

  const baseLlm = targetProfile
    ? applyLlmProfileToConfig(targetProfile, state.llmConfig)
    : state.llmConfig;

  const nextLlmConfig: LlmConfig = {
    ...baseLlm,
    systemPrompt: target.llmOverride.systemPrompt,
    warmupSystemPrompt: target.llmOverride.warmupSystemPrompt,
    userPromptTemplate: target.llmOverride.userPromptTemplate,
    warmupUserPromptTemplate: target.llmOverride.warmupUserPromptTemplate,
    promptVariables: [...(target.llmOverride.promptVariables || DEFAULT_PROMPT_VARIABLES)],
    forbiddenPhrases: Array.isArray(target.llmOverride.forbiddenPhrases)
      ? sanitizeForbiddenPhraseList(target.llmOverride.forbiddenPhrases)
      : sanitizeForbiddenPhraseList(baseLlm.forbiddenPhrases),
    aiMemories: Array.isArray(target.llmOverride.aiMemories)
      ? sanitizeAiMemories(target.llmOverride.aiMemories)
      : sanitizeAiMemories(baseLlm.aiMemories),
    promptCacheOptimized:
      typeof target.llmOverride.promptCacheOptimized === 'boolean'
        ? target.llmOverride.promptCacheOptimized
        : baseLlm.promptCacheOptimized !== false,
    smartProductFilterEnabled:
      typeof target.llmOverride.smartProductFilterEnabled === 'boolean'
        ? target.llmOverride.smartProductFilterEnabled
        : baseLlm.smartProductFilterEnabled !== false,
    maxProductsInPrompt: Math.max(
      1,
      Math.min(
        20,
        Math.round(
          target.llmOverride.maxProductsInPrompt ?? baseLlm.maxProductsInPrompt ?? 5,
        ),
      ),
    ),
    maxReplyChars: target.llmOverride.maxReplyChars,
    temperature: target.llmOverride.temperature,
    autoDraftMode: target.llmOverride.autoDraftMode,
    autoDraftUnmatched: target.llmOverride.autoDraftUnmatched,
    autoPrefillAiReply: target.llmOverride.autoPrefillAiReply,
    autoSendAiReply: Boolean(target.llmOverride.autoSendAiReply),
    autoSendGuardMode: normalizeAutoSendGuardMode(
      target.llmOverride.autoSendGuardMode ?? baseLlm.autoSendGuardMode,
    ),
    contextWindowSize: target.llmOverride.contextWindowSize,
    autoDraftCooldownMs: target.llmOverride.autoDraftCooldownMs,
  };

  return {
    ...state,
    stores: updatedStores,
    activeStoreId: target.id,
    activeLlmProfileId: targetProfile?.id || state.activeLlmProfileId,
    llmConfig: nextLlmConfig,
    faqs: target.faqs.map((f) => ({ ...f, keywords: [...f.keywords] })),
    products: target.products.map((p) => ({ ...p })),
    knowledgeDocs: target.knowledgeDocs.map((d) => ({ ...d, tags: [...d.tags] })),
    scripts: target.scripts.map((s) => ({ ...s })),
    warmups: target.warmups.map((w) => ({ ...w })),
    buyerJourneyScripts: sanitizeBuyerJourneyScripts(target.buyerJourneyScripts),
    reminders: target.reminders.map((r) => ({ ...r })),
    idleWarmupConfig: { ...target.idleWarmupConfig },
    filterConfig: {
      ...target.filterConfig,
      hideWarmupAccount: target.filterConfig.hideWarmupAccount !== false,
      ignoredNicknames: [...(target.filterConfig.ignoredNicknames || [])],
      warmupAccountNicknames: sanitizeWarmupAccountNicknames(
        target.filterConfig.warmupAccountNicknames,
      ),
      blockRules: (target.filterConfig.blockRules || []).map((r) => ({ ...r })),
    },
    streamKeepaliveConfig: {
      ...target.streamKeepaliveConfig,
      promptKeywords: [...(target.streamKeepaliveConfig.promptKeywords || [])],
    },
    liveAutomationConfig: normalizeLiveAutomationConfig(target.liveAutomationConfig),
  };
}

type StoreLibraryArrayMap = {
  faqs: FaqItem[];
  products: ProductItem[];
  knowledgeDocs: KnowledgeDocItem[];
  warmups: WarmupTopicItem[];
  scripts: QuickScriptItem[];
  reminders: ReminderRule[];
};

export type StoreLibrarySectionKey = keyof StoreLibraryArrayMap;

export const STORE_LIBRARY_SECTIONS: Array<{
  key: StoreLibrarySectionKey;
  label: string;
  shortLabel: string;
}> = [
  { key: 'faqs', label: 'FAQ 问答库', shortLabel: 'FAQ' },
  { key: 'products', label: '商品参数库', shortLabel: '商品' },
  { key: 'knowledgeDocs', label: '资料库 / 知识库', shortLabel: '知识库' },
  { key: 'warmups', label: '暖场话术库', shortLabel: '暖场' },
  { key: 'scripts', label: '快捷话术', shortLabel: '快捷话术' },
  { key: 'reminders', label: '定时人工提醒', shortLabel: '提醒' },
];

export interface StoreLibraryCopyResult {
  nextState: AssistantStateBundle;
  copied: Record<StoreLibrarySectionKey, number>;
  skipped: Record<StoreLibrarySectionKey, number>;
}

function emptyStoreLibraryCounts(): Record<StoreLibrarySectionKey, number> {
  return {
    faqs: 0,
    products: 0,
    knowledgeDocs: 0,
    warmups: 0,
    scripts: 0,
    reminders: 0,
  };
}

function normalizeCopyKey(value: string): string {
  return (value || '').trim().toLowerCase().replace(/\s+/g, '');
}

function getStoreLibrarySnapshot(
  state: AssistantStateBundle,
  storeId: string,
): StoreLibraryArrayMap | null {
  const store = state.stores.find((item) => item.id === storeId);
  if (!store) return null;
  if (store.id === state.activeStoreId) {
    return {
      faqs: state.faqs,
      products: state.products,
      knowledgeDocs: state.knowledgeDocs,
      warmups: state.warmups,
      scripts: state.scripts,
      reminders: state.reminders,
    };
  }
  return {
    faqs: store.faqs,
    products: store.products,
    knowledgeDocs: store.knowledgeDocs,
    warmups: store.warmups,
    scripts: store.scripts,
    reminders: store.reminders,
  };
}

type StoreLibraryItem =
  | FaqItem
  | ProductItem
  | KnowledgeDocItem
  | WarmupTopicItem
  | QuickScriptItem
  | ReminderRule;

type StoreLibraryArray = StoreLibraryItem[];

function cloneStoreLibraryItem(
  section: StoreLibrarySectionKey,
  item: StoreLibraryItem,
): StoreLibraryItem {
  switch (section) {
    case 'faqs': {
      const faq = item as FaqItem;
      return {
        ...faq,
        id: generateId('faq'),
        keywords: [...(faq.keywords || [])],
      };
    }
    case 'products': {
      const product = item as ProductItem;
      return { ...product, id: generateId('prod') };
    }
    case 'knowledgeDocs': {
      const doc = item as KnowledgeDocItem;
      return {
        ...doc,
        id: generateId('doc'),
        tags: [...(doc.tags || [])],
      };
    }
    case 'warmups': {
      const warmup = item as WarmupTopicItem;
      return { ...warmup, id: generateId('warmup') };
    }
    case 'scripts': {
      const script = item as QuickScriptItem;
      return { ...script, id: generateId('script') };
    }
    case 'reminders': {
      const reminder = item as ReminderRule;
      const { lastRemindedAt: _lastRemindedAt, ...rest } = reminder;
      return { ...rest, id: generateId('rem') };
    }
    default:
      return item;
  }
}

function storeLibraryDedupKey(
  section: StoreLibrarySectionKey,
  item: StoreLibraryItem,
): string {
  switch (section) {
    case 'faqs':
      return normalizeCopyKey((item as FaqItem).question);
    case 'products': {
      const product = item as ProductItem;
      return `${normalizeCopyKey(product.linkNo)}::${normalizeCopyKey(product.name)}`;
    }
    case 'knowledgeDocs':
      return normalizeCopyKey((item as KnowledgeDocItem).title);
    case 'warmups':
      return normalizeCopyKey((item as WarmupTopicItem).text);
    case 'scripts':
      return normalizeCopyKey((item as QuickScriptItem).title);
    case 'reminders':
      return normalizeCopyKey((item as ReminderRule).title);
    default:
      return '';
  }
}

function mergeStoreLibrarySection(
  section: StoreLibrarySectionKey,
  current: StoreLibraryArray,
  source: StoreLibraryArray,
  mode: 'append' | 'replace',
): { items: StoreLibraryArray; copied: number; skipped: number } {
  const incoming = (source as StoreLibraryItem[]).map((item) =>
    cloneStoreLibraryItem(section, item),
  );
  if (mode === 'replace') {
    return { items: incoming, copied: incoming.length, skipped: 0 };
  }

  const seen = new Set(
    (current as StoreLibraryItem[]).map((item) => storeLibraryDedupKey(section, item)),
  );
  const fresh: StoreLibraryItem[] = [];
  let skipped = 0;
  for (const item of incoming) {
    const key = storeLibraryDedupKey(section, item);
    if (seen.has(key)) {
      skipped += 1;
      continue;
    }
    seen.add(key);
    fresh.push(item);
  }
  return {
    items: [...(current as StoreLibraryItem[]), ...fresh],
    copied: fresh.length,
    skipped,
  };
}

function setStoreLibrarySection(
  target: StoreLibraryArrayMap,
  section: StoreLibrarySectionKey,
  items: StoreLibraryArray,
): void {
  switch (section) {
    case 'faqs':
      target.faqs = items as FaqItem[];
      break;
    case 'products':
      target.products = items as ProductItem[];
      break;
    case 'knowledgeDocs':
      target.knowledgeDocs = items as KnowledgeDocItem[];
      break;
    case 'warmups':
      target.warmups = items as WarmupTopicItem[];
      break;
    case 'scripts':
      target.scripts = items as QuickScriptItem[];
      break;
    case 'reminders':
      target.reminders = items as ReminderRule[];
      break;
  }
}

export function copyStoreLibraryBetweenStores(
  state: AssistantStateBundle,
  options: {
    sourceStoreId: string;
    targetStoreId: string;
    sections: StoreLibrarySectionKey[];
    mode: 'append' | 'replace';
  },
): StoreLibraryCopyResult {
  const copied = emptyStoreLibraryCounts();
  const skipped = emptyStoreLibraryCounts();
  const targetStore = state.stores.find((item) => item.id === options.targetStoreId);
  const sourceLibrary = getStoreLibrarySnapshot(state, options.sourceStoreId);
  const targetLibrary = getStoreLibrarySnapshot(state, options.targetStoreId);
  if (!targetStore || !sourceLibrary || !targetLibrary || options.sourceStoreId === options.targetStoreId) {
    return { nextState: state, copied, skipped };
  }

  const nextLibrary: StoreLibraryArrayMap = { ...targetLibrary };
  for (const section of options.sections) {
    const result = mergeStoreLibrarySection(
      section,
      targetLibrary[section] as StoreLibraryArray,
      sourceLibrary[section] as StoreLibraryArray,
      options.mode,
    );
    setStoreLibrarySection(nextLibrary, section, result.items);
    copied[section] = result.copied;
    skipped[section] = result.skipped;
  }

  const targetIsActive = targetStore.id === state.activeStoreId;
  const nextState: AssistantStateBundle = {
    ...state,
    ...(targetIsActive ? nextLibrary : {}),
    stores: state.stores.map((store) =>
      store.id === targetStore.id ? { ...store, ...nextLibrary } : store,
    ),
  };
  return { nextState, copied, skipped };
}

export function createDefaultKpiTargets(): KpiTargetsConfig {
  return {
    minOpsPerHour: 20,
    minWarmupsPerHour: 8,
    minRepliesPerHour: 10,
    slackingIdleMinutes: 10,
  };
}

export function createDefaultCloudSyncConfig(): CloudSyncConfig {
  return {
    enabled: false,
    serverUrl: 'http://127.0.0.1:3900',
    username: '',
    displayName: '',
    role: 'operator',
    autoLogin: true,
    autoSyncConfig: true,
    autoReportKpi: true,
    appliedConfigVersion: 0,
  };
}

const REQUIRED_CONSOLE_KEEPALIVE_KEYWORDS = [
  '检测到您长时间未操作',
  '长时间未操作',
  '自动唤起保护机制',
  '保障您的账号安全',
] as const;

export function mergeKeepalivePromptKeywords(
  saved: string[] | undefined,
  defaults: string[],
): string[] {
  const base = Array.isArray(saved) && saved.length > 0 ? saved : defaults;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of [...base, ...REQUIRED_CONSOLE_KEEPALIVE_KEYWORDS]) {
    const trimmed = String(item ?? '').trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function createDefaultStreamKeepaliveConfig(): StreamKeepaliveConfig {
  return {
    enabled: true,
    autoClickBottomLeftPrompt: true,
    autoClickPlayerReload: true,
    allowPageReloadFallback: false,
    periodicPulseEnabled: true,
    pulseIntervalMinutes: 4,
    pulsePlaySeconds: 4,
    muteDuringPulse: true,
    measureOnlyMode: false,
    commentStallSeconds: 90,
    promptKeywords: [
      '继续播放',
      '恢复播放',
      '点击继续',
      '重新加载',
      '刷新',
      '点击恢复',
      '继续观看',
      '长时间无操作',
      '已暂停播放',
      '累计节能',
      '长时间未',
      '连接已断开',
      '暂停播放',
      '检测到您长时间未操作',
      '长时间未操作',
      '自动唤起保护机制',
      '保障您的账号安全',
    ],
    customPromptSelector: '',
  };
}

export function createDefaultKnowledgeDocs(): KnowledgeDocItem[] {
  return [
    {
      id: 'doc_craft',
      category: '材质工艺',
      title: '轻奢材质组合与工艺标准',
      tags: ['不锈钢', '电镀', '马鞍皮', '岩板', '304', '掉色'],
      content:
        '主体框架采用加厚不锈钢管材配合多层真空电镀工艺（拉丝香槟金/高级枪灰/奶油白），防潮防氧化不易指纹；接触衣物区域配合圆润倒角打磨与环保加厚防水马鞍皮包覆，避免勾丝羊绒真丝；底座采用整块天然高密度岩板配重，防渗色耐高温，底面配加厚静音防滑垫保护木地板与柔光砖。',
      enabled: true,
    },
    {
      id: 'doc_logistics',
      category: '快递物流与售后',
      title: '发货时效、快递承运与破损保障',
      tags: ['快递', '哪里发货', '发货地', '时效', '顺丰', '德邦', '破损', '补发', '质保'],
      content:
        '现货订单正常 48 小时内发出，具体发货仓与承运快递/送货上门服务请以小黄车订单详情页为准；整架大件采用加厚泡沫护角+防压纸箱加固打包，岩板底座及全身防爆镜如物流签收时发现破损，拍照联系客服核实后免费补发新件。',
      enabled: true,
    },
    {
      id: 'doc_sizing',
      category: '尺寸选型',
      title: '宽度与装修风格搭配建议',
      tags: ['尺寸', '40', '60', '80', '100', '178', '衣帽间', '奶油风', '意式轻奢'],
      content:
        '常见长度规格有 40cm（小户型床尾/门后转角）、60cm（标准次卧/玄关）、80cm（主卧日常）、100cm（步入式衣帽间/多冬装家庭）；总高约 178cm，120cm+ 长风衣或长裙可顺垂悬空不拖地。意式轻奢推荐拉丝香槟金或枪灰，奶油/原木风推荐奶油白配浅色岩板。',
      enabled: true,
    },
  ];
}

export function createDefaultStateBundle(): AssistantStateBundle {
  const profiles = createDefaultLlmProfiles();
  const defaultProfile = profiles[0];
  const filterConfig = createDefaultFilterConfig();
  const streamKeepaliveConfig = createDefaultStreamKeepaliveConfig();
  const defaultKpiTargets = createDefaultKpiTargets();
  const defaultCloudConfig = createDefaultCloudSyncConfig();
  const baseBundle: AssistantStateBundle = {
    schemaVersion: 4,
    mode: 'standalone',
    roleMode: 'admin',
    serverUrl: 'http://127.0.0.1:3880',
    faqs: [
      {
        id: 'faq_value',
        category: '质感价值',
        question: '为什么卖几百到一千多？跟一两百铁艺有什么区别？',
        keywords: ['贵', '区别', '值吗', '一两百', '铁艺', '便宜', '差在哪'],
        answer: '亲，贵在加厚不锈钢真空电镀+整块真岩板配重+耐磨马鞍皮，净重和家具级质感完全不同档次~',
        enabled: true,
      },
      {
        id: 'faq_electroplate',
        category: '材质工艺',
        question: '电镀颜色时间久了会掉漆氧化发黑或留指纹吗？',
        keywords: ['电镀', '掉色', '掉漆', '氧化', '发黑', '指纹', '生锈', '不锈钢', '304'],
        answer: '亲，采用加厚不锈钢多层真空电镀工艺，耐潮防氧化不易掉色，日常干布轻擦即可亮洁如新~',
        enabled: true,
      },
      {
        id: 'faq_leather',
        category: '材质工艺',
        question: '马鞍皮是真皮还是PU？耐不耐刮好不好打理？',
        keywords: ['马鞍皮', '皮', '脱皮', '掉渣', '耐刮', '耐磨', '擦', '打理', '防水', '橡胶'],
        answer: '亲，精选高耐磨加厚马鞍皮，防水抗刮不易老化掉渣，日常咖啡水渍湿布一擦就干净~',
        enabled: true,
      },
      {
        id: 'faq_stone',
        category: '材质工艺',
        question: '底座是真岩板还是贴皮的？会渗色开裂吗？',
        keywords: ['岩板', '贴皮', '大理石', '渗色', '发黄', '裂', '真假'],
        answer: '亲，整块高密度天然岩板底座，莫氏硬度高耐刮不渗色，非贴皮密度板！主播可现场敲击展示~',
        enabled: true,
      },
      {
        id: 'faq_weight',
        category: '承重耐用',
        question: '挂满十多件冬天羊绒大衣和羽绒服会晃或倒吗？',
        keywords: ['承重', '结实', '稳吗', '晃', '倒', '歪', '羽绒服', '羊绒', '大衣', '压弯'],
        answer: '亲，整块厚岩板配重底盘+加粗不锈钢管材，挂满十多件厚冬装大衣依然稳固不侧翻、横杆不弯~',
        enabled: true,
      },
      {
        id: 'faq_long_coat',
        category: '尺寸规格',
        question: '120cm长款大衣或长裙挂上去会拖地吗？',
        keywords: ['长款', '风衣', '大衣', '长裙', '拖地', '高度', '多高', '178', '多长'],
        answer: '亲，总高约178cm黄金挂衣净高，120cm+长款大衣和长裙挂上去下摆悬空不拖地不沾灰~',
        enabled: true,
      },
      {
        id: 'faq_color',
        category: '风格搭配',
        question: '轻奢/意式极简/奶油风装修选什么颜色不会显得土？',
        keywords: ['奶油风', '意式', '轻奢', '原木', '颜色', '金色', '香槟', '枪灰', '灰色', '奶白', '黑色', '色差', '土'],
        answer: '亲，意式轻奢推拉丝香槟金/枪灰，奶油风推奶白配浅灰岩板，高级哑光质感绝不俗气，可看实拍~',
        enabled: true,
      },
      {
        id: 'faq_size',
        category: '尺寸规格',
        question: '长度40/60/80/100cm怎么选？放床尾或门后占地方吗？',
        keywords: ['尺寸', '40', '60', '80', '100', '床尾', '门后', '过道', '进深', '占地', '踢脚线', 'cm'],
        answer: '亲，40/60/80/100cm多规格可选，底座纤薄贴墙不挡过道，把墙宽发公屏我帮你算合适尺寸~',
        enabled: true,
      },
      {
        id: 'faq_snag',
        category: '环保细节',
        question: '挂钩和焊点光滑吗？会不会勾坏昂贵羊绒或真丝衣服？',
        keywords: ['毛刺', '焊点', '光滑', '勾丝', '勾坏', '真丝', '羊绒', '刮花衣服'],
        answer: '亲，金属边缘全做圆润打磨+马鞍皮包裹防护，0毛刺不勾丝，几千块的羊绒真丝大衣放心挂~',
        enabled: true,
      },
      {
        id: 'faq_smell',
        category: '环保细节',
        question: '马鞍皮和粘合工艺有异味吗？新家放卧室环保吗？',
        keywords: ['异味', '味道', '甲醛', '环保', '孕妇', '宝宝', '卧室', '刺鼻'],
        answer: '亲，选用环保无异味马鞍皮及合规工艺，基本无刺鼻气味，新房卧室或母婴家庭都能放心摆~',
        enabled: true,
      },
      {
        id: 'faq_floor',
        category: '环保细节',
        question: '岩板底座很重放实木地板或柔光砖会刮花吗？',
        keywords: ['木地板', '地板', '柔光砖', '瓷砖', '刮花', '划伤', '静音', '防滑垫'],
        answer: '亲，底座自带加厚防滑静音保护垫，推放稳当不刮花实木地板和柔光砖，移动也无刺耳声~',
        enabled: true,
      },
      {
        id: 'faq_mirror',
        category: '功能收纳',
        question: '带试衣镜款是防爆镜吗？照全身会变形吗？能旋转吗？',
        keywords: ['镜子', '试衣镜', '全身镜', '防爆', '变形', '显瘦', '旋转'],
        answer: '亲，高清银镜加贴防爆安全膜，照人真实不畸变，支持顺滑旋转省空间，使用更安心~',
        enabled: true,
      },
      {
        id: 'faq_damage',
        category: '物流售后',
        question: '岩板和镜子发什么快递？路上摔碎破损怎么赔？',
        keywords: ['快递', '物流', '顺丰', '德邦', '破损', '碎了', '摔碎', '包赔', '送货上门', '包邮', '发货'],
        answer: '亲，大件发专运泡沫护角+加固打包（以详情页快递为准），签收破损直接免费补发新件请放心！',
        enabled: true,
      },
      {
        id: 'faq_install',
        category: '安装使用',
        question: '安装麻烦吗？需要打孔吗？支持退换和质保吗？',
        keywords: ['安装', '打孔', '工具', '质保', '保修', '退换', '运费险', '售后', '定制', '开票'],
        answer: '亲，免打孔配齐工具说明书十几分钟搞定，支持规范售后与五金质保，拍下享对应退换保障~',
        enabled: true,
      },
    ],
    products: [
      {
        id: 'prod_2',
        linkNo: '2号链接',
        name: '轻奢不锈钢真空电镀+马鞍皮+岩板落地衣帽架',
        material: '加厚不锈钢多层真空电镀 + 防水耐磨马鞍皮 + 整块高密度天然岩板底座',
        dimensions: '宽度可选 40 / 60 / 80 / 100cm，总高约 178cm（120cm长衣悬空不拖地）',
        colors: '拉丝香槟金 / 高级枪灰 / 奶油白',
        weightCapacity: '稳挂十余件厚羊绒大衣及冬装羽绒服不摇晃不侧翻',
        courier: '大件家具专运物流（具体承运快递以详情页为准）',
        shipFrom: '工厂现货直发（具体发货地以订单页显示为准）',
        shipTime: '现货 48 小时内发出',
        afterSales: '泡沫护角加固打包，岩板/防爆镜签收破损免费补发，规范五金质保',
        specs: '宽度可选 40 / 60 / 80 / 100cm，总高约 178cm（挂大衣不拖地），可选配马鞍皮收纳篮 / 360°防爆旋转全身镜 / 静音带刹万向轮',
        priceInfo: '高客单品质款（几百至一千多元档，具体以小黄车2号链接到手价为准）',
        shippingInfo: '现货 48 小时内发，大件泡沫护角加固，岩板/镜面签收破损免费补发（物流与送装以订单页为准）',
        sellingPoints: '加厚不锈钢真空电镀不生锈不易掉色 + 高耐磨防水马鞍皮 + 整块天然真岩板配重底盘稳如磐石 + 圆润护衣不勾羊绒真丝 + 底部防滑垫不伤木地板',
        enabled: true,
      },
    ],
    knowledgeDocs: createDefaultKnowledgeDocs(),
    scripts: [
      {
        id: 'script_welcome',
        category: '品质欢迎',
        title: '高客单新进房欢迎',
        content: '欢迎新进直播间的家人们！轻奢现代全屋衣帽架，真岩板+电镀不锈钢+马鞍皮，想看配色细节或尺寸搭配直接发公屏~',
        enabled: true,
      },
      {
        id: 'script_link2',
        category: '核心卖点',
        title: '2号链接价值锚点介绍',
        content: '2号链接40/60/80/100cm可选、高178cm，不锈钢电镀+耐磨马鞍皮+整块真岩板底座，护衣不勾丝还不伤木地板！',
        enabled: true,
      },
      {
        id: 'script_detail',
        category: '互动留资',
        title: '引导发装修风格与墙宽',
        content: '装修是意式轻奢还是奶油风呀？把预留墙宽发在公屏上，主播直接帮你对比尺寸和颜色搭配~',
        enabled: true,
      },
    ],
    warmups: [
      { id: 'warmup_1', category: '材质工艺', text: '底座是真岩板还是贴皮', enabled: true },
      { id: 'warmup_2', category: '材质工艺', text: '香槟金时间长了会掉色吗', enabled: true },
      { id: 'warmup_3', category: '承重稳定', text: '挂满冬天大衣会晃吗', enabled: true },
      { id: 'warmup_4', category: '护衣细节', text: '挂钩会不会勾坏羊绒衫', enabled: true },
      { id: 'warmup_5', category: '尺寸规格', text: '长款大衣挂上去拖地不', enabled: true },
      { id: 'warmup_6', category: '风格配色', text: '奶油风选哪个颜色好看', enabled: true },
      { id: 'warmup_7', category: '尺寸规格', text: '80和100怎么选', enabled: true },
      { id: 'warmup_8', category: '镜子功能', text: '镜子能旋转吗', enabled: true },
      { id: 'warmup_9', category: '安装使用', text: '收到自己好装吗', enabled: true },
      { id: 'warmup_10', category: '物流售后', text: '岩板路上碎了怎么赔', enabled: true },
      { id: 'warmup_11', category: '物流售后', text: '多久发货从哪发', enabled: true },
      { id: 'warmup_12', category: '价格优惠', text: '今天有运费险吗', enabled: true },
    ],
    buyerJourneyScripts: [],
    idleWarmupConfig: {
      enabled: true,
      idleSeconds: 60,
      cooldownSeconds: 60,
      useAiWhenIdle: false,
      autoPrefillWhenEmpty: false,
      autoSendAfterPrefill: false,
      warmupMode: 'journey',
      soundAlert: false,
      activeWarmupGroup: '',
    },
    reminders: [
      {
        id: 'rem_1',
        title: '定时提醒：2号链接尺寸卖点说明',
        content: '2号链接有40/60/80/100cm四种宽度可选，带收纳篮款还能放包包和鞋子，按需拍~',
        intervalMinutes: 5,
        enabled: false,
      },
    ],
    llmProfiles: profiles,
    activeLlmProfileId: defaultProfile.id,
    llmConfig: createDefaultLlmConfig('opencode-go'),
    filterConfig,
    selectors: { ...DEFAULT_DOUYIN_SELECTORS },
    streamKeepaliveConfig,
    streamPauseSamples: [],
    liveAutomationConfig: createDefaultLiveAutomationConfig(),
    stores: [],
    activeStoreId: 'store_default',
    autoSwitchStoreByRoom: true,
    cloudConfig: defaultCloudConfig,
    kpiTargets: defaultKpiTargets,
  };
  baseBundle.stores = [
    createStoreProfile({
      id: 'store_default',
      name: '默认店铺（轻奢衣帽间）',
      isDefault: true,
      cloneFrom: baseBundle,
    }),
  ];
  return baseBundle;
}

export function normalizeStateBundle(raw?: Partial<AssistantStateBundle> | null): AssistantStateBundle {
  const defaults = createDefaultStateBundle();
  if (!raw) return defaults;

  const rawLlm = (raw.llmConfig ?? {}) as Partial<LlmConfig>;
  const presetCandidate = rawLlm.preset && rawLlm.preset in LLM_PRESETS ? rawLlm.preset : 'opencode-go';
  const defaultLlm = createDefaultLlmConfig(presetCandidate);

  const mergedLlmConfig: LlmConfig = {
    ...defaultLlm,
    ...rawLlm,
    preset: presetCandidate,
    sessionId: rawLlm.sessionId || defaultLlm.sessionId,
    customHeaders: Array.isArray(rawLlm.customHeaders)
      ? rawLlm.customHeaders.map((h) => ({ ...h }))
      : defaultLlm.customHeaders,
    systemPrompt: rawLlm.systemPrompt || defaultLlm.systemPrompt,
    warmupSystemPrompt: rawLlm.warmupSystemPrompt || defaultLlm.warmupSystemPrompt,
    userPromptTemplate: rawLlm.userPromptTemplate || defaultLlm.userPromptTemplate,
    warmupUserPromptTemplate: rawLlm.warmupUserPromptTemplate || defaultLlm.warmupUserPromptTemplate,
    promptVariables:
      Array.isArray(rawLlm.promptVariables) && rawLlm.promptVariables.length > 0
        ? [...rawLlm.promptVariables]
        : [...defaultLlm.promptVariables],
    forbiddenPhrases: sanitizeForbiddenPhraseList(rawLlm.forbiddenPhrases),
    aiMemories: sanitizeAiMemories(rawLlm.aiMemories),
    promptCacheOptimized:
      typeof rawLlm.promptCacheOptimized === 'boolean' ? rawLlm.promptCacheOptimized : true,
    smartProductFilterEnabled:
      typeof rawLlm.smartProductFilterEnabled === 'boolean'
        ? rawLlm.smartProductFilterEnabled
        : true,
    maxProductsInPrompt:
      typeof rawLlm.maxProductsInPrompt === 'number'
        ? Math.max(1, Math.min(20, Math.round(rawLlm.maxProductsInPrompt)))
        : 5,
    thinkingEnabled: typeof rawLlm.thinkingEnabled === 'boolean' ? rawLlm.thinkingEnabled : false,
    thinkingBudget:
      typeof rawLlm.thinkingBudget === 'number' && rawLlm.thinkingBudget > 0
        ? rawLlm.thinkingBudget
        : defaultLlm.thinkingBudget,
    reasoningEffort: rawLlm.reasoningEffort || defaultLlm.reasoningEffort,
    thinkingParamStyle: rawLlm.thinkingParamStyle || defaultLlm.thinkingParamStyle,
    maxTokens:
      typeof rawLlm.maxTokens === 'number' && rawLlm.maxTokens >= 64
        ? rawLlm.maxTokens
        : defaultLlm.maxTokens,
    enableStream: typeof rawLlm.enableStream === 'boolean' ? rawLlm.enableStream : true,
    autoDraftMode:
      rawLlm.autoDraftMode === 'off' ||
      rawLlm.autoDraftMode === 'unmatched' ||
      rawLlm.autoDraftMode === 'all_questions' ||
      rawLlm.autoDraftMode === 'all_buyer'
        ? rawLlm.autoDraftMode
        : defaultLlm.autoDraftMode,
    autoSendAiReply: Boolean(rawLlm.autoSendAiReply),
    autoSendGuardMode: normalizeAutoSendGuardMode(rawLlm.autoSendGuardMode),
    autoDraftCooldownMs:
      typeof rawLlm.autoDraftCooldownMs === 'number' && Number.isFinite(rawLlm.autoDraftCooldownMs)
        ? Math.max(400, Math.min(15_000, Math.round(rawLlm.autoDraftCooldownMs)))
        : defaultLlm.autoDraftCooldownMs,
    fallbackEnabled:
      typeof rawLlm.fallbackEnabled === 'boolean'
        ? rawLlm.fallbackEnabled
        : defaultLlm.fallbackEnabled,
    fallbackProfileId:
      typeof rawLlm.fallbackProfileId === 'string'
        ? rawLlm.fallbackProfileId
        : defaultLlm.fallbackProfileId,
    retryCount:
      typeof rawLlm.retryCount === 'number'
        ? Math.max(0, Math.min(5, Math.round(rawLlm.retryCount)))
        : defaultLlm.retryCount,
    retryDelayMs:
      typeof rawLlm.retryDelayMs === 'number'
        ? Math.max(0, Math.min(10_000, Math.round(rawLlm.retryDelayMs)))
        : defaultLlm.retryDelayMs,
  };

  // Merge saved profiles with built-in 4 target profiles
  const profileMap = new Map<string, LlmProfile>();
  for (const p of defaults.llmProfiles) {
    profileMap.set(p.id, { ...p, customHeaders: [...p.customHeaders] });
  }
  if (Array.isArray(raw.llmProfiles)) {
    for (const saved of raw.llmProfiles) {
      if (!saved || !saved.id) continue;
      const presetKey = saved.preset && saved.preset in LLM_PRESETS ? saved.preset : 'openai-compatible';
      const fallback = createDefaultLlmProfile(presetKey);
      profileMap.set(saved.id, {
        ...fallback,
        ...saved,
        preset: presetKey,
        sessionId: saved.sessionId || fallback.sessionId,
        customHeaders: Array.isArray(saved.customHeaders)
          ? saved.customHeaders.map((h) => ({ ...h }))
          : [],
        thinkingEnabled: typeof saved.thinkingEnabled === 'boolean' ? saved.thinkingEnabled : false,
        thinkingBudget:
          typeof saved.thinkingBudget === 'number' && saved.thinkingBudget > 0
            ? saved.thinkingBudget
            : fallback.thinkingBudget,
        reasoningEffort: saved.reasoningEffort || fallback.reasoningEffort,
        thinkingParamStyle: saved.thinkingParamStyle || fallback.thinkingParamStyle,
        maxTokens:
          typeof saved.maxTokens === 'number' && saved.maxTokens >= 64
            ? saved.maxTokens
            : fallback.maxTokens,
        enableStream: typeof saved.enableStream === 'boolean' ? saved.enableStream : true,
      });
    }
  }

  const profiles = Array.from(profileMap.values());
  let activeProfileId =
    raw.activeLlmProfileId && profileMap.has(raw.activeLlmProfileId)
      ? raw.activeLlmProfileId
      : profiles.find((p) => p.preset === mergedLlmConfig.preset)?.id || defaults.activeLlmProfileId;

  if (
    mergedLlmConfig.fallbackProfileId &&
    (!profileMap.has(mergedLlmConfig.fallbackProfileId) ||
      mergedLlmConfig.fallbackProfileId === activeProfileId)
  ) {
    mergedLlmConfig.fallbackProfileId = '';
    mergedLlmConfig.fallbackEnabled = false;
  }

  // Keep active profile aligned with llmConfig
  const syncedProfiles = profiles.map((p) =>
    p.id === activeProfileId ? extractProfileFromConfig(mergedLlmConfig, p) : p,
  );

  const defaultProd2 = defaults.products[0];
  const products = Array.isArray(raw.products)
    ? raw.products.map((item) => {
        if (item.id === 'prod_2' && !item.material && !item.dimensions) {
          return {
            ...defaultProd2,
            ...item,
            material: item.material ?? defaultProd2.material,
            dimensions: item.dimensions ?? defaultProd2.dimensions,
            colors: item.colors ?? defaultProd2.colors,
            weightCapacity: item.weightCapacity ?? defaultProd2.weightCapacity,
            courier: item.courier ?? defaultProd2.courier,
            shipFrom: item.shipFrom ?? defaultProd2.shipFrom,
            shipTime: item.shipTime ?? defaultProd2.shipTime,
            afterSales: item.afterSales ?? defaultProd2.afterSales,
          };
        }
        return item;
      })
    : defaults.products;

  const mergedFilterConfig: FilterConfig = {
    ...defaults.filterConfig,
    ...(raw.filterConfig ?? {}),
    hideWarmupAccount:
      typeof raw.filterConfig?.hideWarmupAccount === 'boolean'
        ? raw.filterConfig.hideWarmupAccount
        : true,
    ignoredNicknames: Array.isArray(raw.filterConfig?.ignoredNicknames)
      ? [...raw.filterConfig.ignoredNicknames]
      : [...defaults.filterConfig.ignoredNicknames],
    warmupAccountNicknames: sanitizeWarmupAccountNicknames(
      raw.filterConfig?.warmupAccountNicknames,
    ),
    blockRules: Array.isArray(raw.filterConfig?.blockRules)
      ? raw.filterConfig.blockRules.map((r) => ({ ...r }))
      : defaults.filterConfig.blockRules.map((r) => ({ ...r })),
    minDisplayChars:
      typeof raw.filterConfig?.minDisplayChars === 'number'
        ? Math.max(0, raw.filterConfig.minDisplayChars)
        : defaults.filterConfig.minDisplayChars,
    minDisplayWords:
      typeof raw.filterConfig?.minDisplayWords === 'number'
        ? Math.max(0, raw.filterConfig.minDisplayWords)
        : defaults.filterConfig.minDisplayWords,
    minAiDraftChars:
      typeof raw.filterConfig?.minAiDraftChars === 'number'
        ? Math.max(0, raw.filterConfig.minAiDraftChars)
        : defaults.filterConfig.minAiDraftChars,
    minAiDraftWords:
      typeof raw.filterConfig?.minAiDraftWords === 'number'
        ? Math.max(0, raw.filterConfig.minAiDraftWords)
        : defaults.filterConfig.minAiDraftWords,
    enableBlockRules:
      typeof raw.filterConfig?.enableBlockRules === 'boolean'
        ? raw.filterConfig.enableBlockRules
        : defaults.filterConfig.enableBlockRules,
    hideNumericOnly:
      typeof raw.filterConfig?.hideNumericOnly === 'boolean'
        ? raw.filterConfig.hideNumericOnly
        : defaults.filterConfig.hideNumericOnly,
  };

  const baseNormalized: AssistantStateBundle = {
    ...defaults,
    ...raw,
    schemaVersion: 4,
    roleMode:
      raw.roleMode === 'warmup' || raw.roleMode === 'dual' ? raw.roleMode : 'admin',
    faqs: Array.isArray(raw.faqs) ? raw.faqs : defaults.faqs,
    products,
    knowledgeDocs: Array.isArray(raw.knowledgeDocs) ? raw.knowledgeDocs : defaults.knowledgeDocs,
    scripts: Array.isArray(raw.scripts) ? raw.scripts : defaults.scripts,
    warmups: Array.isArray(raw.warmups) ? raw.warmups : defaults.warmups,
    buyerJourneyScripts: sanitizeBuyerJourneyScripts(raw.buyerJourneyScripts),
    reminders: Array.isArray(raw.reminders) ? raw.reminders : defaults.reminders,
    idleWarmupConfig: normalizeIdleWarmupConfig(
      raw.idleWarmupConfig,
      defaults.idleWarmupConfig,
    ),
    cloudConfig: {
      ...createDefaultCloudSyncConfig(),
      ...(raw.cloudConfig ?? {}),
    },
    kpiTargets: {
      ...createDefaultKpiTargets(),
      ...(raw.kpiTargets ?? {}),
    },
    filterConfig: mergedFilterConfig,
    selectors: {
      ...defaults.selectors,
      ...(raw.selectors ?? {}),
    },
    streamKeepaliveConfig: {
      ...defaults.streamKeepaliveConfig,
      ...(raw.streamKeepaliveConfig ?? {}),
      promptKeywords: mergeKeepalivePromptKeywords(
        raw.streamKeepaliveConfig?.promptKeywords,
        defaults.streamKeepaliveConfig.promptKeywords,
      ),
    },
    streamPauseSamples: Array.isArray(raw.streamPauseSamples)
      ? raw.streamPauseSamples.slice(0, 30)
      : [],
    liveAutomationConfig: normalizeLiveAutomationConfig(raw.liveAutomationConfig),
    llmProfiles: syncedProfiles,
    activeLlmProfileId: activeProfileId,
    llmConfig: mergedLlmConfig,
    stores: [],
    activeStoreId: defaults.activeStoreId,
    autoSwitchStoreByRoom:
      typeof raw.autoSwitchStoreByRoom === 'boolean' ? raw.autoSwitchStoreByRoom : true,
  };

  let stores: StoreProfile[];
  if (Array.isArray(raw.stores) && raw.stores.length > 0) {
    stores = raw.stores.map((s) => {
      const sFilter: FilterConfig = {
        ...createDefaultFilterConfig(),
        ...(s.filterConfig ?? {}),
        hideWarmupAccount:
          typeof s.filterConfig?.hideWarmupAccount === 'boolean'
            ? s.filterConfig.hideWarmupAccount
            : true,
        ignoredNicknames: Array.isArray(s.filterConfig?.ignoredNicknames)
          ? [...s.filterConfig.ignoredNicknames]
          : [],
        warmupAccountNicknames: sanitizeWarmupAccountNicknames(
          s.filterConfig?.warmupAccountNicknames,
        ),
        blockRules: Array.isArray(s.filterConfig?.blockRules)
          ? s.filterConfig.blockRules.map((r) => ({ ...r }))
          : createDefaultFilterConfig().blockRules,
      };
      return {
        id: s.id || generateId('store'),
        name: s.name || '未命名店铺',
        notes: s.notes || '',
        isDefault: Boolean(s.isDefault),
        matchRules: {
          roomIds: Array.isArray(s.matchRules?.roomIds) ? [...s.matchRules.roomIds] : [],
          titleKeywords: Array.isArray(s.matchRules?.titleKeywords)
            ? [...s.matchRules.titleKeywords]
            : [],
          urlPatterns: Array.isArray(s.matchRules?.urlPatterns) ? [...s.matchRules.urlPatterns] : [],
        },
        faqs: Array.isArray(s.faqs) ? s.faqs : defaults.faqs,
        products: Array.isArray(s.products) ? s.products : defaults.products,
        knowledgeDocs: Array.isArray(s.knowledgeDocs) ? s.knowledgeDocs : defaults.knowledgeDocs,
        scripts: Array.isArray(s.scripts) ? s.scripts : defaults.scripts,
        warmups: Array.isArray(s.warmups) ? s.warmups : defaults.warmups,
        buyerJourneyScripts: sanitizeBuyerJourneyScripts(s.buyerJourneyScripts),
        reminders: Array.isArray(s.reminders) ? s.reminders : defaults.reminders,
        idleWarmupConfig: normalizeIdleWarmupConfig(
          s.idleWarmupConfig,
          defaults.idleWarmupConfig,
        ),
        filterConfig: sFilter,
        streamKeepaliveConfig: {
          ...defaults.streamKeepaliveConfig,
          ...(s.streamKeepaliveConfig ?? {}),
          promptKeywords: mergeKeepalivePromptKeywords(
            s.streamKeepaliveConfig?.promptKeywords,
            defaults.streamKeepaliveConfig.promptKeywords,
          ),
        },
        liveAutomationConfig: normalizeLiveAutomationConfig(s.liveAutomationConfig),
        llmOverride: {
          ...createStoreLlmOverride(mergedLlmConfig, activeProfileId),
          ...(s.llmOverride ?? {}),
          promptVariables:
            Array.isArray(s.llmOverride?.promptVariables) &&
            s.llmOverride.promptVariables.length > 0
              ? [...s.llmOverride.promptVariables]
              : [...DEFAULT_PROMPT_VARIABLES],
          forbiddenPhrases: sanitizeForbiddenPhraseList(s.llmOverride?.forbiddenPhrases),
          aiMemories: sanitizeAiMemories(s.llmOverride?.aiMemories),
          promptCacheOptimized:
            typeof s.llmOverride?.promptCacheOptimized === 'boolean'
              ? s.llmOverride.promptCacheOptimized
              : true,
          smartProductFilterEnabled:
            typeof s.llmOverride?.smartProductFilterEnabled === 'boolean'
              ? s.llmOverride.smartProductFilterEnabled
              : true,
          maxProductsInPrompt:
            typeof s.llmOverride?.maxProductsInPrompt === 'number'
              ? Math.max(1, Math.min(20, Math.round(s.llmOverride.maxProductsInPrompt)))
              : 5,
          autoSendAiReply: Boolean(s.llmOverride?.autoSendAiReply),
          autoSendGuardMode: normalizeAutoSendGuardMode(s.llmOverride?.autoSendGuardMode),
        },
      };
    });
  } else {
    stores = [
      createStoreProfile({
        id: 'store_default',
        name: '默认店铺（轻奢衣帽间）',
        isDefault: true,
        cloneFrom: baseNormalized,
      }),
    ];
  }

  const resolvedActiveStoreId =
    raw.activeStoreId && stores.some((s) => s.id === raw.activeStoreId)
      ? raw.activeStoreId
      : stores[0].id;

  const resolvedActiveStore = stores.find((s) => s.id === resolvedActiveStoreId);
  if (!Array.isArray(raw.buyerJourneyScripts) && resolvedActiveStore) {
    baseNormalized.buyerJourneyScripts = sanitizeBuyerJourneyScripts(
      resolvedActiveStore.buyerJourneyScripts,
    );
  }
  if (!raw.liveAutomationConfig && resolvedActiveStore?.liveAutomationConfig) {
    baseNormalized.liveAutomationConfig = normalizeLiveAutomationConfig(
      resolvedActiveStore.liveAutomationConfig,
    );
  }

  // Sync only the currently active store snapshot from top-level fields without overwriting sibling stores
  baseNormalized.activeStoreId = resolvedActiveStoreId;
  baseNormalized.stores = stores.map((s) =>
    s.id === resolvedActiveStoreId ? extractStoreFromState(baseNormalized, s) : s,
  );

  return baseNormalized;
}

export function normalizeAutoSendGuardMode(raw: unknown): AutoSendGuardMode {
  return raw === 'all_eligible' ? 'all_eligible' : 'faq_and_safe';
}

const AUTO_SEND_RISKY_COMMENT_RE =
  /定制|改尺寸|异形|加长|加宽|砍价|便宜点|少点|最低价|售后|退货|退款|换货|破损|磕碰|开裂|发错|投诉|举报|差评|发票|补差|赔付|赔偿|质量问题|假货/;

const AUTO_SEND_UNCERTAIN_REPLY_RE =
  /联系客服|咨询客服|问客服|核实一下|无法确定|不太清楚|不确定|请以.*为准|暂无法|抱歉.*无法/;

export function evaluateAutoSendReplySafety(params: {
  commentText: string;
  replyText: string;
  faqScore?: number;
  guardMode?: AutoSendGuardMode;
}): { allowed: boolean; reason?: string } {
  const reply = String(params.replyText ?? '').trim();
  if (!reply) {
    return { allowed: false, reason: '回复内容为空' };
  }
  if (params.guardMode === 'all_eligible') {
    return { allowed: true };
  }
  const comment = String(params.commentText ?? '').trim();
  if (AUTO_SEND_RISKY_COMMENT_RE.test(comment)) {
    return {
      allowed: false,
      reason: '涉及定制/议价/售后等高风险咨询，已转人工确认',
    };
  }
  if (AUTO_SEND_UNCERTAIN_REPLY_RE.test(reply)) {
    return {
      allowed: false,
      reason: 'AI 回复含不确定或转客服表述，已转人工确认',
    };
  }
  return { allowed: true };
}
