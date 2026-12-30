import {
  DEFAULT_LIVE_DATA_ALERT_CONFIG,
  normalizeLiveAutomationConfig,
} from './live-automation.js';
import { normalizeForbiddenPhrases } from './llm.js';
import { normalizeText } from './matcher.js';
import {
  applyStoreToState,
  DEFAULT_PROMPT_VARIABLES,
  generateId,
  mergeKeepalivePromptKeywords,
  normalizeAutoSendGuardMode,
  normalizeStateBundle,
  sanitizeAiMemories,
  sanitizeBuyerJourneyScripts,
} from './presets.js';
import type {
  AssistantStateBundle,
  BlockRule,
  ConfigBundleData,
  ConfigBundleImportMode,
  ConfigBundleImportSummary,
  ConfigBundleLlmPromptsPayload,
  ConfigBundleLlmProvidersPayload,
  ConfigBundlePackage,
  ConfigBundleSectionKey,
  ConfigBundleSectionPreview,
  CustomHeader,
  FaqItem,
  FilterConfig,
  KnowledgeDocItem,
  LiveAutomationConfig,
  LlmConfig,
  LlmProfile,
  ProductItem,
  QuickScriptItem,
  ReminderRule,
  StoreLlmOverride,
  StoreProfile,
  WarmupTopicItem,
} from './types.js';
import { APP_SEMVER } from './version.js';

export interface BundleSectionMeta {
  key: ConfigBundleSectionKey;
  label: string;
  description: string;
  group: '内容库' | 'AI 与提示词' | '运营配置' | '多店架构';
}

export const CONFIG_BUNDLE_SECTIONS: BundleSectionMeta[] = [
  {
    key: 'faqs',
    label: 'FAQ 问答库',
    description: '常见问题、关键词与标准答复话术',
    group: '内容库',
  },
  {
    key: 'products',
    label: '商品参数库',
    description: '链接号、材质、尺寸、快递、发货地与售后',
    group: '内容库',
  },
  {
    key: 'knowledgeDocs',
    label: '资料库 / 知识库',
    description: '品牌工艺、物流发货、选型搭配补充知识',
    group: '内容库',
  },
  {
    key: 'warmups',
    label: '暖场话术库',
    description: '分组暖场问题与防冷场互动话术',
    group: '内容库',
  },
  {
    key: 'scripts',
    label: '快捷常用话术',
    description: '欢迎语、卖点卡与留资互动短句',
    group: '内容库',
  },
  {
    key: 'reminders',
    label: '定时人工提醒',
    description: '定时弹出的人工口播/发话提醒规则',
    group: '运营配置',
  },
  {
    key: 'filterConfig',
    label: '答疑屏蔽规则与阈值',
    description: '扣1/已拍等精准/广泛/中心词屏蔽与字词门槛',
    group: '运营配置',
  },
  {
    key: 'llmPrompts',
    label: 'AI 提示词与起草策略',
    description: 'System/User 模板、勾选变量、字数与自动起草模式',
    group: 'AI 与提示词',
  },
  {
    key: 'llmProviders',
    label: 'AI 平台接口与模型',
    description: 'OpenCode Go/DeepSeek/硅基流动等接口、模型与深度思考设置',
    group: 'AI 与提示词',
  },
  {
    key: 'idleWarmupConfig',
    label: '冷场监测与分组策略',
    description: '冷场秒数、冷却间隔、当前锁定暖场分组等',
    group: '运营配置',
  },
  {
    key: 'streamKeepaliveConfig',
    label: '直播防断流保活配置',
    description: '左下角恢复检测、静音保活脉冲与测算参数',
    group: '运营配置',
  },
  {
    key: 'liveAutomation',
    label: '中控自动化',
    description: '实时数据面板指标、千川 aavid、定时发评话术组、讲解轮播与福袋默认参数',
    group: '运营配置',
  },
  {
    key: 'stores',
    label: '多店管理完整档案',
    description: '所有店铺配置（含各店专属话术、规则及直播间识别词）',
    group: '多店架构',
  },
];

export const ALL_BUNDLE_SECTION_KEYS: ConfigBundleSectionKey[] = CONFIG_BUNDLE_SECTIONS.map(
  (s) => s.key,
);

function cloneJson<T>(val: T): T {
  return JSON.parse(JSON.stringify(val)) as T;
}

function redactHeaderValue(h: CustomHeader): CustomHeader {
  const lower = (h.name || '').trim().toLowerCase();
  if (
    lower === 'authorization' ||
    lower === 'x-api-key' ||
    lower === 'api-key' ||
    lower.includes('token') ||
    lower.includes('secret')
  ) {
    return { ...h, value: '' };
  }
  return { ...h };
}

function redactProfile(profile: LlmProfile): LlmProfile {
  return {
    ...profile,
    apiKey: '',
    customHeaders: (profile.customHeaders || []).map(redactHeaderValue),
  };
}

export function extractPromptsPayload(llmConfig: LlmConfig): ConfigBundleLlmPromptsPayload {
  return {
    systemPrompt: llmConfig.systemPrompt,
    warmupSystemPrompt: llmConfig.warmupSystemPrompt,
    userPromptTemplate: llmConfig.userPromptTemplate,
    warmupUserPromptTemplate: llmConfig.warmupUserPromptTemplate,
    promptVariables: [...(llmConfig.promptVariables || DEFAULT_PROMPT_VARIABLES)],
    forbiddenPhrases: [...(llmConfig.forbiddenPhrases || [])],
    aiMemories: sanitizeAiMemories(llmConfig.aiMemories),
    promptCacheOptimized: llmConfig.promptCacheOptimized !== false,
    smartProductFilterEnabled: llmConfig.smartProductFilterEnabled !== false,
    maxProductsInPrompt: Math.max(1, Math.min(20, Math.round(llmConfig.maxProductsInPrompt ?? 5))),
    maxReplyChars: llmConfig.maxReplyChars,
    temperature: llmConfig.temperature,
    autoDraftMode: llmConfig.autoDraftMode,
    autoDraftUnmatched: llmConfig.autoDraftUnmatched,
    autoPrefillAiReply: llmConfig.autoPrefillAiReply,
    autoSendAiReply: Boolean(llmConfig.autoSendAiReply),
    autoSendGuardMode: normalizeAutoSendGuardMode(llmConfig.autoSendGuardMode),
    contextWindowSize: llmConfig.contextWindowSize,
    autoDraftCooldownMs: llmConfig.autoDraftCooldownMs,
  };
}

export function extractProvidersPayload(
  state: Pick<AssistantStateBundle, 'activeLlmProfileId' | 'llmProfiles' | 'llmConfig'>,
  includeApiKeys: boolean,
): ConfigBundleLlmProvidersPayload {
  const profiles = (state.llmProfiles || []).map((p) =>
    includeApiKeys ? cloneJson(p) : redactProfile(p),
  );
  const partialCfg: Partial<LlmConfig> = {
    preset: state.llmConfig.preset,
    baseUrl: state.llmConfig.baseUrl,
    chatPath: state.llmConfig.chatPath,
    model: state.llmConfig.model,
    apiKey: includeApiKeys ? state.llmConfig.apiKey : '',
    userAgent: state.llmConfig.userAgent,
    sessionId: state.llmConfig.sessionId,
    customHeaders: (state.llmConfig.customHeaders || []).map((h) =>
      includeApiKeys ? { ...h } : redactHeaderValue(h),
    ),
    thinkingEnabled: state.llmConfig.thinkingEnabled,
    thinkingBudget: state.llmConfig.thinkingBudget,
    reasoningEffort: state.llmConfig.reasoningEffort,
    thinkingParamStyle: state.llmConfig.thinkingParamStyle,
    maxTokens: state.llmConfig.maxTokens,
    enableStream: state.llmConfig.enableStream,
    fallbackEnabled: state.llmConfig.fallbackEnabled,
    fallbackProfileId: state.llmConfig.fallbackProfileId,
    retryCount: state.llmConfig.retryCount,
    retryDelayMs: state.llmConfig.retryDelayMs,
  };
  return {
    activeLlmProfileId: state.activeLlmProfileId,
    llmProfiles: profiles,
    llmConfig: partialCfg,
  };
}

const STORE_SCOPED_SECTIONS = new Set<ConfigBundleSectionKey>([
  'faqs',
  'products',
  'knowledgeDocs',
  'warmups',
  'scripts',
  'reminders',
  'filterConfig',
  'idleWarmupConfig',
  'streamKeepaliveConfig',
  'liveAutomation',
  'llmPrompts',
]);

export function exportConfigBundle(
  state: AssistantStateBundle,
  options: {
    sections?: ConfigBundleSectionKey[];
    includeApiKeys?: boolean;
    exportedBy?: string;
  } = {},
): ConfigBundlePackage {
  const normalized = normalizeStateBundle(state);
  const includeApiKeys = Boolean(options.includeApiKeys);
  const selected =
    options.sections && options.sections.length > 0
      ? [...new Set(options.sections)]
      : [...ALL_BUNDLE_SECTION_KEYS];

  const data: ConfigBundleData = {};

  for (const sec of selected) {
    switch (sec) {
      case 'faqs':
        data.faqs = cloneJson(normalized.faqs);
        break;
      case 'products':
        data.products = cloneJson(normalized.products);
        break;
      case 'knowledgeDocs':
        data.knowledgeDocs = cloneJson(normalized.knowledgeDocs);
        break;
      case 'warmups':
        data.warmups = cloneJson(normalized.warmups);
        data.buyerJourneyScripts = cloneJson(normalized.buyerJourneyScripts || []);
        break;
      case 'scripts':
        data.scripts = cloneJson(normalized.scripts);
        break;
      case 'reminders':
        data.reminders = cloneJson(normalized.reminders);
        break;
      case 'filterConfig':
        data.filterConfig = cloneJson(normalized.filterConfig);
        break;
      case 'llmPrompts':
        data.llmPrompts = extractPromptsPayload(normalized.llmConfig);
        break;
      case 'llmProviders':
        data.llmProviders = extractProvidersPayload(normalized, includeApiKeys);
        break;
      case 'idleWarmupConfig':
        data.idleWarmupConfig = cloneJson(normalized.idleWarmupConfig);
        break;
      case 'streamKeepaliveConfig':
        data.streamKeepaliveConfig = cloneJson(normalized.streamKeepaliveConfig);
        break;
      case 'liveAutomation':
        data.liveAutomationConfig = cloneJson(
          normalizeLiveAutomationConfig(normalized.liveAutomationConfig),
        );
        break;
      case 'stores':
        data.stores = cloneJson(normalized.stores);
        data.activeStoreId = normalized.activeStoreId;
        data.autoSwitchStoreByRoom = normalized.autoSwitchStoreByRoom;
        break;
    }
  }

  const activeStore = normalized.stores.find((s) => s.id === normalized.activeStoreId);
  if (
    activeStore &&
    (selected.includes('stores') || selected.some((sec) => STORE_SCOPED_SECTIONS.has(sec)))
  ) {
    data.activeStoreId = activeStore.id;
  }

  return {
    bundleFormat: 'jjzl-douyin-assistant-bundle',
    bundleVersion: 1,
    appVersion: APP_SEMVER,
    exportedAt: Date.now(),
    exportedBy: options.exportedBy,
    sourceStoreName: activeStore?.name,
    includeApiKeys,
    sections: selected,
    data,
  };
}

function detectSectionsFromData(data: ConfigBundleData): ConfigBundleSectionKey[] {
  const found: ConfigBundleSectionKey[] = [];
  if (Array.isArray(data.faqs)) found.push('faqs');
  if (Array.isArray(data.products)) found.push('products');
  if (Array.isArray(data.knowledgeDocs)) found.push('knowledgeDocs');
  if (Array.isArray(data.warmups) || Array.isArray(data.buyerJourneyScripts)) {
    found.push('warmups');
  }
  if (Array.isArray(data.scripts)) found.push('scripts');
  if (Array.isArray(data.reminders)) found.push('reminders');
  if (data.filterConfig) found.push('filterConfig');
  if (data.llmPrompts) found.push('llmPrompts');
  if (data.llmProviders) found.push('llmProviders');
  if (data.idleWarmupConfig) found.push('idleWarmupConfig');
  if (data.streamKeepaliveConfig) found.push('streamKeepaliveConfig');
  if (data.liveAutomationConfig && typeof data.liveAutomationConfig === 'object') {
    found.push('liveAutomation');
  }
  if (Array.isArray(data.stores)) found.push('stores');
  return found;
}

export function parseConfigBundle(
  rawText: string,
): { ok: true; bundle: ConfigBundlePackage } | { ok: false; error: string } {
  const clean = (rawText || '').replace(/^\uFEFF/, '').trim();
  if (!clean) {
    return { ok: false, error: '配置包内容为空，请先选择 JSON 文件或粘贴配置文本' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(clean);
  } catch (err) {
    return {
      ok: false,
      error: `JSON 格式解析失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      return { ok: false, error: '数组配置为空，未包含有效条目' };
    }
    const first = parsed[0] as Record<string, unknown>;
    const data: ConfigBundleData = {};
    if (first && typeof first.question === 'string' && typeof first.answer === 'string') {
      data.faqs = (parsed as Partial<FaqItem>[]).map((f) => ({
        id: f.id || generateId('faq'),
        category: f.category || '导入分类',
        question: String(f.question || ''),
        keywords: Array.isArray(f.keywords) ? f.keywords.map(String) : [],
        answer: String(f.answer || ''),
        enabled: f.enabled ?? true,
      }));
    } else if (first && typeof first.text === 'string' && !('content' in first)) {
      data.warmups = (parsed as Partial<WarmupTopicItem>[]).map((w) => ({
        id: w.id || generateId('warmup'),
        category: w.category || '暖场引导',
        text: String(w.text || ''),
        enabled: w.enabled ?? true,
      }));
    } else if (first && typeof first.linkNo === 'string' && typeof first.name === 'string') {
      data.products = parsed as ProductItem[];
    } else if (first && typeof first.title === 'string' && typeof first.content === 'string') {
      if (Array.isArray(first.tags)) {
        data.knowledgeDocs = parsed as KnowledgeDocItem[];
      } else {
        data.scripts = parsed as QuickScriptItem[];
      }
    } else {
      return { ok: false, error: '无法识别该 JSON 数组属于哪类话术或配置模块' };
    }
    const sections = detectSectionsFromData(data);
    return {
      ok: true,
      bundle: {
        bundleFormat: 'jjzl-douyin-assistant-bundle',
        bundleVersion: 1,
        appVersion: APP_SEMVER,
        exportedAt: Date.now(),
        includeApiKeys: false,
        sections,
        data,
      },
    };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: '配置包根节点必须是 JSON 对象或数组' };
  }

  const obj = parsed as Record<string, unknown>;

  // Standard bundle package format
  if (obj.bundleFormat === 'jjzl-douyin-assistant-bundle' && obj.data && typeof obj.data === 'object') {
    const data = obj.data as ConfigBundleData;
    const rawSections = Array.isArray(obj.sections)
      ? (obj.sections as ConfigBundleSectionKey[])
      : detectSectionsFromData(data);
    const sections = rawSections.filter((s) => detectSectionsFromData(data).includes(s));
    if (sections.length === 0) {
      return { ok: false, error: '配置包中未包含任何有效配置模块' };
    }
    return {
      ok: true,
      bundle: {
        bundleFormat: 'jjzl-douyin-assistant-bundle',
        bundleVersion: 1,
        appVersion: typeof obj.appVersion === 'string' ? obj.appVersion : APP_SEMVER,
        exportedAt: typeof obj.exportedAt === 'number' ? obj.exportedAt : Date.now(),
        exportedBy: typeof obj.exportedBy === 'string' ? obj.exportedBy : undefined,
        sourceStoreName: typeof obj.sourceStoreName === 'string' ? obj.sourceStoreName : undefined,
        includeApiKeys: Boolean(obj.includeApiKeys),
        sections,
        data,
      },
    };
  }

  // Raw AssistantStateBundle export or partial object
  const dataObj: ConfigBundleData = {};
  if (Array.isArray(obj.faqs)) dataObj.faqs = obj.faqs as FaqItem[];
  if (Array.isArray(obj.products)) dataObj.products = obj.products as ProductItem[];
  if (Array.isArray(obj.knowledgeDocs)) dataObj.knowledgeDocs = obj.knowledgeDocs as KnowledgeDocItem[];
  if (Array.isArray(obj.warmups)) dataObj.warmups = obj.warmups as WarmupTopicItem[];
  if (Array.isArray(obj.buyerJourneyScripts)) {
    dataObj.buyerJourneyScripts = sanitizeBuyerJourneyScripts(obj.buyerJourneyScripts);
  }
  if (Array.isArray(obj.scripts)) dataObj.scripts = obj.scripts as QuickScriptItem[];
  if (Array.isArray(obj.reminders)) dataObj.reminders = obj.reminders as ReminderRule[];
  if (obj.filterConfig && typeof obj.filterConfig === 'object') {
    dataObj.filterConfig = obj.filterConfig as FilterConfig;
  }
  if (obj.llmConfig && typeof obj.llmConfig === 'object') {
    dataObj.llmPrompts = extractPromptsPayload(obj.llmConfig as LlmConfig);
  }
  if (Array.isArray(obj.llmProfiles)) {
    const llmCfg = (obj.llmConfig as LlmConfig | undefined) || ({} as LlmConfig);
    dataObj.llmProviders = {
      activeLlmProfileId:
        typeof obj.activeLlmProfileId === 'string' ? obj.activeLlmProfileId : '',
      llmProfiles: obj.llmProfiles as LlmProfile[],
      llmConfig: llmCfg,
    };
  }
  if (obj.idleWarmupConfig && typeof obj.idleWarmupConfig === 'object') {
    dataObj.idleWarmupConfig = obj.idleWarmupConfig as AssistantStateBundle['idleWarmupConfig'];
  }
  if (obj.streamKeepaliveConfig && typeof obj.streamKeepaliveConfig === 'object') {
    dataObj.streamKeepaliveConfig =
      obj.streamKeepaliveConfig as AssistantStateBundle['streamKeepaliveConfig'];
  }
  if (obj.liveAutomationConfig && typeof obj.liveAutomationConfig === 'object') {
    dataObj.liveAutomationConfig = normalizeLiveAutomationConfig(
      obj.liveAutomationConfig as Partial<LiveAutomationConfig>,
    );
  }
  if (Array.isArray(obj.stores)) {
    dataObj.stores = obj.stores as StoreProfile[];
    if (typeof obj.activeStoreId === 'string') dataObj.activeStoreId = obj.activeStoreId;
    if (typeof obj.autoSwitchStoreByRoom === 'boolean') {
      dataObj.autoSwitchStoreByRoom = obj.autoSwitchStoreByRoom;
    }
  }

  const detected = detectSectionsFromData(dataObj);
  if (detected.length === 0) {
    return { ok: false, error: '未在 JSON 中识别出任何受支持的配置模块' };
  }

  return {
    ok: true,
    bundle: {
      bundleFormat: 'jjzl-douyin-assistant-bundle',
      bundleVersion: 1,
      appVersion: APP_SEMVER,
      exportedAt: Date.now(),
      includeApiKeys: true,
      sections: detected,
      data: dataObj,
    },
  };
}

function mergeArrayByKey<T extends { id?: string }>(
  existing: T[],
  incoming: T[],
  keyFn: (item: T) => string,
): { merged: T[]; addedCount: number; updatedCount: number } {
  const result = existing.map((item) => cloneJson(item));
  const idIndex = new Map<string, number>();
  const keyIndex = new Map<string, number>();

  result.forEach((item, idx) => {
    if (item.id) idIndex.set(item.id, idx);
    const k = keyFn(item);
    if (k) keyIndex.set(k, idx);
  });

  let addedCount = 0;
  let updatedCount = 0;
  const newItems: T[] = [];

  for (const rawItem of incoming) {
    const item = cloneJson(rawItem);
    const k = keyFn(item);
    const matchById = item.id ? idIndex.get(item.id) : undefined;
    const matchByKey = k ? keyIndex.get(k) : undefined;
    const idx = matchById !== undefined ? matchById : matchByKey;

    if (idx !== undefined) {
      const existingId = result[idx].id;
      result[idx] = { ...item, ...(existingId ? { id: existingId } : {}) };
      updatedCount += 1;
    } else {
      newItems.push(item);
      addedCount += 1;
    }
  }

  return {
    merged: [...newItems, ...result],
    addedCount,
    updatedCount,
  };
}

function mergeBlockRules(
  existing: BlockRule[],
  incoming: BlockRule[],
): { merged: BlockRule[]; addedCount: number; updatedCount: number } {
  return mergeArrayByKey(
    existing,
    incoming,
    (r) => `${r.mode}::${normalizeText(r.pattern)}`,
  );
}

function mergeFilterConfig(
  current: FilterConfig,
  incoming: FilterConfig,
): { merged: FilterConfig; addedCount: number; updatedCount: number } {
  const rulesRes = mergeBlockRules(current.blockRules || [], incoming.blockRules || []);
  const nicknames = [
    ...new Set([...(current.ignoredNicknames || []), ...(incoming.ignoredNicknames || [])]),
  ];
  const warmupSeen = new Set<string>();
  const warmupNicknames: string[] = [];
  for (const nick of [
    ...(current.warmupAccountNicknames || []),
    ...(incoming.warmupAccountNicknames || []),
  ]) {
    const clean = String(nick || '').trim();
    const key = clean.toLowerCase();
    if (!clean || warmupSeen.has(key)) continue;
    warmupSeen.add(key);
    warmupNicknames.push(clean);
  }
  return {
    merged: {
      ...current,
      ...incoming,
      ignoredNicknames: nicknames,
      warmupAccountNicknames: warmupNicknames,
      blockRules: rulesRes.merged,
    },
    addedCount: rulesRes.addedCount,
    updatedCount: rulesRes.updatedCount + 1,
  };
}

function mergeCustomHeaders(existing: CustomHeader[], incoming: CustomHeader[]): CustomHeader[] {
  const map = new Map<string, CustomHeader>();
  for (const h of existing) {
    if (h.name.trim()) map.set(h.name.trim().toLowerCase(), { ...h });
  }
  for (const h of incoming) {
    const key = h.name.trim().toLowerCase();
    if (!key) continue;
    const prev = map.get(key);
    const value = h.value.trim() ? h.value : prev?.value || '';
    map.set(key, {
      id: prev?.id || h.id || generateId('hdr'),
      name: h.name,
      value,
      enabled: h.enabled,
    });
  }
  return [...map.values()];
}

function mergeProvidersPayload(
  current: AssistantStateBundle,
  incoming: ConfigBundleLlmProvidersPayload,
  mode: ConfigBundleImportMode,
  preserveLocalApiKeys: boolean,
): {
  llmProfiles: LlmProfile[];
  activeLlmProfileId: string;
  llmConfig: LlmConfig;
  addedCount: number;
  updatedCount: number;
} {
  const existingProfiles = cloneJson(current.llmProfiles || []);
  const incomingProfiles = cloneJson(incoming.llmProfiles || []);
  let addedCount = 0;
  let updatedCount = 0;

  const incomingPresetCounts = new Map<string, number>();
  for (const p of incomingProfiles) {
    if (p.preset) {
      incomingPresetCounts.set(p.preset, (incomingPresetCounts.get(p.preset) || 0) + 1);
    }
  }
  const canMatchByPreset = (p: LlmProfile, pool: LlmProfile[]): boolean => {
    if (!p.preset) return false;
    if ((incomingPresetCounts.get(p.preset) || 0) > 1) return false;
    return pool.filter((e) => e.preset === p.preset).length === 1;
  };

  let nextProfiles: LlmProfile[];
  if (mode === 'overwrite' && incomingProfiles.length > 0) {
    nextProfiles = incomingProfiles.map((p) => {
      const localMatch =
        existingProfiles.find((e) => e.id === p.id) ||
        (canMatchByPreset(p, existingProfiles)
          ? existingProfiles.find((e) => e.preset === p.preset)
          : undefined);
      const keepKey =
        preserveLocalApiKeys && !(p.apiKey || '').trim() && Boolean(localMatch?.apiKey?.trim());
      return {
        ...p,
        apiKey: keepKey ? localMatch!.apiKey : p.apiKey,
        customHeaders: mergeCustomHeaders(localMatch?.customHeaders || [], p.customHeaders || []),
      };
    });
    updatedCount = nextProfiles.length;
  } else {
    nextProfiles = existingProfiles;
    for (const p of incomingProfiles) {
      let idx = nextProfiles.findIndex((e) => e.id === p.id);
      if (idx === -1 && canMatchByPreset(p, nextProfiles)) {
        idx = nextProfiles.findIndex((e) => e.preset === p.preset);
      }
      if (idx !== -1) {
        const local = nextProfiles[idx];
        const keepKey =
          preserveLocalApiKeys && !(p.apiKey || '').trim() && Boolean(local.apiKey?.trim());
        nextProfiles[idx] = {
          ...local,
          ...p,
          id: local.id,
          apiKey: keepKey ? local.apiKey : p.apiKey,
          customHeaders: mergeCustomHeaders(local.customHeaders || [], p.customHeaders || []),
        };
        updatedCount += 1;
      } else {
        nextProfiles.push(p);
        addedCount += 1;
      }
    }
  }

  const nextActiveId =
    incoming.activeLlmProfileId && nextProfiles.some((p) => p.id === incoming.activeLlmProfileId)
      ? incoming.activeLlmProfileId
      : current.activeLlmProfileId;

  const activeProfile =
    nextProfiles.find((p) => p.id === nextActiveId) || nextProfiles[0];

  const incomingCfg = incoming.llmConfig || {};
  const keepTopKey =
    preserveLocalApiKeys &&
    !(incomingCfg.apiKey || '').trim() &&
    Boolean(activeProfile?.apiKey?.trim() || current.llmConfig.apiKey?.trim());

  const nextLlmConfig: LlmConfig = {
    ...current.llmConfig,
    ...(activeProfile
      ? {
          preset: activeProfile.preset,
          baseUrl: activeProfile.baseUrl,
          chatPath: activeProfile.chatPath,
          model: activeProfile.model,
          apiKey: activeProfile.apiKey,
          userAgent: activeProfile.userAgent,
          sessionId: activeProfile.sessionId || current.llmConfig.sessionId,
          customHeaders: activeProfile.customHeaders,
          thinkingEnabled: activeProfile.thinkingEnabled,
          thinkingBudget: activeProfile.thinkingBudget,
          reasoningEffort: activeProfile.reasoningEffort,
          thinkingParamStyle: activeProfile.thinkingParamStyle,
          maxTokens: activeProfile.maxTokens,
          enableStream: activeProfile.enableStream,
        }
      : {}),
    ...(incomingCfg.preset ? { preset: incomingCfg.preset } : {}),
    ...(incomingCfg.baseUrl ? { baseUrl: incomingCfg.baseUrl } : {}),
    ...(incomingCfg.chatPath ? { chatPath: incomingCfg.chatPath } : {}),
    ...(incomingCfg.model ? { model: incomingCfg.model } : {}),
    ...(typeof incomingCfg.thinkingEnabled === 'boolean'
      ? { thinkingEnabled: incomingCfg.thinkingEnabled }
      : {}),
    ...(typeof incomingCfg.enableStream === 'boolean'
      ? { enableStream: incomingCfg.enableStream }
      : {}),
    ...(typeof incomingCfg.fallbackEnabled === 'boolean'
      ? { fallbackEnabled: incomingCfg.fallbackEnabled }
      : {}),
    ...(typeof incomingCfg.fallbackProfileId === 'string'
      ? { fallbackProfileId: incomingCfg.fallbackProfileId }
      : {}),
    ...(typeof incomingCfg.retryCount === 'number'
      ? { retryCount: Math.max(0, Math.min(5, Math.round(incomingCfg.retryCount))) }
      : {}),
    ...(typeof incomingCfg.retryDelayMs === 'number'
      ? { retryDelayMs: Math.max(0, Math.min(10_000, Math.round(incomingCfg.retryDelayMs))) }
      : {}),
    apiKey: keepTopKey
      ? activeProfile?.apiKey || current.llmConfig.apiKey
      : incomingCfg.apiKey ?? activeProfile?.apiKey ?? '',
    customHeaders: mergeCustomHeaders(
      current.llmConfig.customHeaders || [],
      incomingCfg.customHeaders || activeProfile?.customHeaders || [],
    ),
  };

  return {
    llmProfiles: nextProfiles,
    activeLlmProfileId: nextActiveId,
    llmConfig: nextLlmConfig,
    addedCount,
    updatedCount,
  };
}

function mergeStoreLlmOverride(
  existing: StoreLlmOverride,
  incoming: StoreLlmOverride,
): StoreLlmOverride {
  return {
    ...existing,
    ...incoming,
    promptVariables:
      Array.isArray(incoming.promptVariables) && incoming.promptVariables.length > 0
        ? [...incoming.promptVariables]
        : [...(existing.promptVariables || DEFAULT_PROMPT_VARIABLES)],
    forbiddenPhrases: Array.isArray(incoming.forbiddenPhrases)
      ? normalizeForbiddenPhrases(incoming.forbiddenPhrases)
      : normalizeForbiddenPhrases(existing.forbiddenPhrases),
    aiMemories: Array.isArray(incoming.aiMemories)
      ? sanitizeAiMemories(incoming.aiMemories)
      : sanitizeAiMemories(existing.aiMemories),
    promptCacheOptimized:
      typeof incoming.promptCacheOptimized === 'boolean'
        ? incoming.promptCacheOptimized
        : existing.promptCacheOptimized !== false,
    smartProductFilterEnabled:
      typeof incoming.smartProductFilterEnabled === 'boolean'
        ? incoming.smartProductFilterEnabled
        : existing.smartProductFilterEnabled !== false,
    maxProductsInPrompt:
      typeof incoming.maxProductsInPrompt === 'number'
        ? Math.max(1, Math.min(20, Math.round(incoming.maxProductsInPrompt)))
        : Math.max(1, Math.min(20, Math.round(existing.maxProductsInPrompt ?? 5))),
    autoSendAiReply:
      typeof incoming.autoSendAiReply === 'boolean'
        ? incoming.autoSendAiReply
        : Boolean(existing.autoSendAiReply),
    autoSendGuardMode:
      incoming.autoSendGuardMode === 'faq_and_safe' || incoming.autoSendGuardMode === 'all_eligible'
        ? incoming.autoSendGuardMode
        : normalizeAutoSendGuardMode(existing.autoSendGuardMode),
  };
}

function mergeLiveAutomationConfig(
  existing: LiveAutomationConfig | undefined,
  incoming: LiveAutomationConfig,
): { merged: LiveAutomationConfig; addedCount: number; updatedCount: number } {
  const rawDataPanel = incoming?.dataPanel as
    | Partial<LiveAutomationConfig['dataPanel']>
    | undefined;
  const hasIncomingAlerts = Boolean(rawDataPanel && rawDataPanel.alerts !== undefined);
  const hasIncomingAutoRefresh = Boolean(
    rawDataPanel && typeof rawDataPanel.autoRefreshEnabled === 'boolean',
  );
  const hasIncomingSecondaryMetrics = Boolean(
    rawDataPanel && Array.isArray(rawDataPanel.secondaryMetrics),
  );

  const base = normalizeLiveAutomationConfig(existing);
  const inc = normalizeLiveAutomationConfig(incoming);

  const mergedGroups = base.commentGroups.map((g) => cloneJson(g));
  const indexById = new Map<string, number>();
  const indexByName = new Map<string, number>();
  const usedIds = new Set<string>();
  mergedGroups.forEach((g, idx) => {
    if (g.id && !indexById.has(g.id)) indexById.set(g.id, idx);
    const nameKey = normalizeText(g.name);
    if (nameKey && !indexByName.has(nameKey)) indexByName.set(nameKey, idx);
    usedIds.add(g.id);
  });

  const idRemap = new Map<string, string>();
  let addedCount = 0;
  let updatedCount = 0;

  for (const rawGroup of inc.commentGroups) {
    const group = cloneJson(rawGroup);
    const nameKey = normalizeText(group.name);
    const existingById = group.id ? indexById.get(group.id) : undefined;
    const existingByName = nameKey ? indexByName.get(nameKey) : undefined;
    const existingIdx = existingById !== undefined ? existingById : existingByName;
    if (existingIdx !== undefined) {
      const prevGroup = mergedGroups[existingIdx];
      const keptId = prevGroup.id;
      const oldNameKey = normalizeText(prevGroup.name);
      if (oldNameKey && oldNameKey !== nameKey && indexByName.get(oldNameKey) === existingIdx) {
        indexByName.delete(oldNameKey);
        const replacementIdx = mergedGroups.findIndex(
          (g, idx) => idx !== existingIdx && normalizeText(g.name) === oldNameKey,
        );
        if (replacementIdx !== -1) {
          indexByName.set(oldNameKey, replacementIdx);
        }
      }
      idRemap.set(group.id, keptId);
      mergedGroups[existingIdx] = { ...group, id: keptId };
      if (nameKey && !indexByName.has(nameKey)) {
        indexByName.set(nameKey, existingIdx);
      }
      updatedCount += 1;
    } else {
      let nextId = group.id;
      if (!nextId || usedIds.has(nextId)) {
        nextId = generateId('cg');
      }
      usedIds.add(nextId);
      idRemap.set(group.id, nextId);
      const nextIdx = mergedGroups.length;
      mergedGroups.push({ ...group, id: nextId });
      indexById.set(nextId, nextIdx);
      if (nameKey && !indexByName.has(nameKey)) indexByName.set(nameKey, nextIdx);
      addedCount += 1;
    }
  }

  const mappedIncomingActive = idRemap.get(inc.autoComment.activeGroupId);
  const activeGroupId =
    mappedIncomingActive && mergedGroups.some((g) => g.id === mappedIncomingActive)
      ? mappedIncomingActive
      : mergedGroups.some((g) => g.id === base.autoComment.activeGroupId)
        ? base.autoComment.activeGroupId
        : mergedGroups[0]?.id || '';

  const merged = normalizeLiveAutomationConfig({
    dataPanel: {
      ...base.dataPanel,
      ...cloneJson(inc.dataPanel),
      secondaryMetrics: hasIncomingSecondaryMetrics
        ? cloneJson(inc.dataPanel.secondaryMetrics)
        : cloneJson(base.dataPanel.secondaryMetrics),
      autoRefreshEnabled: hasIncomingAutoRefresh
        ? inc.dataPanel.autoRefreshEnabled
        : base.dataPanel.autoRefreshEnabled,
      alerts: hasIncomingAlerts
        ? {
            ...(base.dataPanel.alerts ?? DEFAULT_LIVE_DATA_ALERT_CONFIG),
            ...cloneJson(rawDataPanel!.alerts),
          }
        : cloneJson(base.dataPanel.alerts),
      qianchuanAavid: inc.dataPanel.qianchuanAavid || base.dataPanel.qianchuanAavid,
    },
    commentGroups: mergedGroups,
    autoComment: {
      ...base.autoComment,
      ...cloneJson(inc.autoComment),
      activeGroupId,
    },
    explainCarousel: {
      ...base.explainCarousel,
      ...cloneJson(inc.explainCarousel),
    },
    autoLuckyBag: {
      ...base.autoLuckyBag,
      ...cloneJson(inc.autoLuckyBag),
    },
  });

  return { merged, addedCount, updatedCount: updatedCount + 1 };
}

function mergeSingleStore(
  existing: StoreProfile,
  incoming: StoreProfile,
  scopedFilter?: Set<ConfigBundleSectionKey>,
): StoreProfile {
  const filterActive = Boolean(scopedFilter && scopedFilter.size > 0);
  const has = (sec: ConfigBundleSectionKey) => !filterActive || scopedFilter!.has(sec);

  const faqs = has('faqs')
    ? mergeArrayByKey(existing.faqs || [], incoming.faqs || [], (x) => normalizeText(x.question))
        .merged
    : existing.faqs;
  const products = has('products')
    ? mergeArrayByKey(
        existing.products || [],
        incoming.products || [],
        (x) => `${normalizeText(x.linkNo)}::${normalizeText(x.name)}`,
      ).merged
    : existing.products;
  const knowledgeDocs = has('knowledgeDocs')
    ? mergeArrayByKey(
        existing.knowledgeDocs || [],
        incoming.knowledgeDocs || [],
        (x) => normalizeText(x.title),
      ).merged
    : existing.knowledgeDocs;
  const scripts = has('scripts')
    ? mergeArrayByKey(
        existing.scripts || [],
        incoming.scripts || [],
        (x) => `${normalizeText(x.category)}::${normalizeText(x.title)}`,
      ).merged
    : existing.scripts;
  const warmups = has('warmups')
    ? mergeArrayByKey(existing.warmups || [], incoming.warmups || [], (x) => normalizeText(x.text))
        .merged
    : existing.warmups;
  const buyerJourneyScripts = has('warmups')
    ? mergeArrayByKey(
        sanitizeBuyerJourneyScripts(existing.buyerJourneyScripts),
        sanitizeBuyerJourneyScripts(incoming.buyerJourneyScripts),
        (x) => normalizeText(x.title),
      ).merged
    : existing.buyerJourneyScripts;
  const reminders = has('reminders')
    ? mergeArrayByKey(
        existing.reminders || [],
        incoming.reminders || [],
        (x) => normalizeText(x.title),
      ).merged
    : existing.reminders;
  const filterConfig =
    has('filterConfig') && incoming.filterConfig
      ? mergeFilterConfig(existing.filterConfig, incoming.filterConfig).merged
      : existing.filterConfig;
  const idleWarmupConfig = has('idleWarmupConfig')
    ? { ...existing.idleWarmupConfig, ...(incoming.idleWarmupConfig || {}) }
    : existing.idleWarmupConfig;
  const streamKeepaliveConfig = has('streamKeepaliveConfig')
    ? {
        ...existing.streamKeepaliveConfig,
        ...(incoming.streamKeepaliveConfig || {}),
        promptKeywords: mergeKeepalivePromptKeywords(
          [
            ...(existing.streamKeepaliveConfig?.promptKeywords || []),
            ...(incoming.streamKeepaliveConfig?.promptKeywords || []),
          ],
          existing.streamKeepaliveConfig?.promptKeywords || [],
        ),
      }
    : existing.streamKeepaliveConfig;
  const liveAutomationConfig =
    has('liveAutomation') && incoming.liveAutomationConfig
      ? mergeLiveAutomationConfig(existing.liveAutomationConfig, incoming.liveAutomationConfig)
          .merged
      : existing.liveAutomationConfig;
  const llmOverride =
    has('llmPrompts') && incoming.llmOverride
      ? mergeStoreLlmOverride(existing.llmOverride, incoming.llmOverride)
      : existing.llmOverride;

  const mergedMatchRules = {
    roomIds: [
      ...new Set([...(existing.matchRules?.roomIds || []), ...(incoming.matchRules?.roomIds || [])]),
    ],
    titleKeywords: [
      ...new Set([
        ...(existing.matchRules?.titleKeywords || []),
        ...(incoming.matchRules?.titleKeywords || []),
      ]),
    ],
    urlPatterns: [
      ...new Set([
        ...(existing.matchRules?.urlPatterns || []),
        ...(incoming.matchRules?.urlPatterns || []),
      ]),
    ],
  };

  if (filterActive) {
    return {
      ...existing,
      name: incoming.name || existing.name,
      matchRules: mergedMatchRules,
      faqs,
      products,
      knowledgeDocs,
      scripts,
      warmups,
      buyerJourneyScripts,
      reminders,
      filterConfig,
      idleWarmupConfig,
      streamKeepaliveConfig,
      ...(liveAutomationConfig !== undefined ? { liveAutomationConfig } : {}),
      llmOverride,
    };
  }

  return {
    ...existing,
    ...incoming,
    id: existing.id,
    matchRules: mergedMatchRules,
    faqs,
    products,
    knowledgeDocs,
    scripts,
    warmups,
    buyerJourneyScripts,
    reminders,
    filterConfig,
    idleWarmupConfig,
    streamKeepaliveConfig,
    ...(liveAutomationConfig !== undefined ? { liveAutomationConfig } : {}),
    llmOverride,
  };
}

function overwriteStoreScopedFields(
  existing: StoreProfile,
  incoming: StoreProfile,
  scopedFilter: Set<ConfigBundleSectionKey>,
): StoreProfile {
  return {
    ...existing,
    name: incoming.name || existing.name,
    faqs: scopedFilter.has('faqs') ? cloneJson(incoming.faqs || []) : existing.faqs,
    products: scopedFilter.has('products') ? cloneJson(incoming.products || []) : existing.products,
    knowledgeDocs: scopedFilter.has('knowledgeDocs')
      ? cloneJson(incoming.knowledgeDocs || [])
      : existing.knowledgeDocs,
    scripts: scopedFilter.has('scripts') ? cloneJson(incoming.scripts || []) : existing.scripts,
    warmups: scopedFilter.has('warmups') ? cloneJson(incoming.warmups || []) : existing.warmups,
    buyerJourneyScripts:
      scopedFilter.has('warmups') && Array.isArray(incoming.buyerJourneyScripts)
        ? sanitizeBuyerJourneyScripts(incoming.buyerJourneyScripts)
        : existing.buyerJourneyScripts,
    reminders: scopedFilter.has('reminders')
      ? cloneJson(incoming.reminders || [])
      : existing.reminders,
    filterConfig:
      scopedFilter.has('filterConfig') && incoming.filterConfig
        ? cloneJson(incoming.filterConfig)
        : existing.filterConfig,
    idleWarmupConfig:
      scopedFilter.has('idleWarmupConfig') && incoming.idleWarmupConfig
        ? cloneJson(incoming.idleWarmupConfig)
        : existing.idleWarmupConfig,
    streamKeepaliveConfig:
      scopedFilter.has('streamKeepaliveConfig') && incoming.streamKeepaliveConfig
        ? cloneJson(incoming.streamKeepaliveConfig)
        : existing.streamKeepaliveConfig,
    liveAutomationConfig:
      scopedFilter.has('liveAutomation') && incoming.liveAutomationConfig
        ? normalizeLiveAutomationConfig(cloneJson(incoming.liveAutomationConfig))
        : existing.liveAutomationConfig,
    llmOverride:
      scopedFilter.has('llmPrompts') && incoming.llmOverride
        ? {
            ...cloneJson(incoming.llmOverride),
            autoSendAiReply:
              typeof incoming.llmOverride.autoSendAiReply === 'boolean'
                ? incoming.llmOverride.autoSendAiReply
                : Boolean(existing.llmOverride?.autoSendAiReply),
            autoSendGuardMode:
              incoming.llmOverride.autoSendGuardMode === 'faq_and_safe' ||
              incoming.llmOverride.autoSendGuardMode === 'all_eligible'
                ? incoming.llmOverride.autoSendGuardMode
                : normalizeAutoSendGuardMode(existing.llmOverride?.autoSendGuardMode),
          }
        : existing.llmOverride,
  };
}

function buildScopedStorePreview(
  section: ConfigBundleSectionKey,
  prevStore: StoreProfile | undefined,
  incStore: StoreProfile | undefined,
  mode: ConfigBundleImportMode,
): ConfigBundleSectionPreview | null {
  const label = getSectionLabel(section);
  switch (section) {
    case 'faqs': {
      const prev = prevStore?.faqs || [];
      const inc = incStore?.faqs || [];
      if (mode === 'overwrite') {
        return { section, label, existingCount: prev.length, incomingCount: inc.length, addedCount: inc.length, updatedCount: 0, mode };
      }
      const res = mergeArrayByKey(prev, inc, (x) => normalizeText(x.question));
      return { section, label, existingCount: prev.length, incomingCount: inc.length, addedCount: res.addedCount, updatedCount: res.updatedCount, mode };
    }
    case 'products': {
      const prev = prevStore?.products || [];
      const inc = incStore?.products || [];
      if (mode === 'overwrite') {
        return { section, label, existingCount: prev.length, incomingCount: inc.length, addedCount: inc.length, updatedCount: 0, mode };
      }
      const res = mergeArrayByKey(prev, inc, (x) => `${normalizeText(x.linkNo)}::${normalizeText(x.name)}`);
      return { section, label, existingCount: prev.length, incomingCount: inc.length, addedCount: res.addedCount, updatedCount: res.updatedCount, mode };
    }
    case 'knowledgeDocs': {
      const prev = prevStore?.knowledgeDocs || [];
      const inc = incStore?.knowledgeDocs || [];
      if (mode === 'overwrite') {
        return { section, label, existingCount: prev.length, incomingCount: inc.length, addedCount: inc.length, updatedCount: 0, mode };
      }
      const res = mergeArrayByKey(prev, inc, (x) => normalizeText(x.title));
      return { section, label, existingCount: prev.length, incomingCount: inc.length, addedCount: res.addedCount, updatedCount: res.updatedCount, mode };
    }
    case 'warmups': {
      const prev = prevStore?.warmups || [];
      const inc = incStore?.warmups || [];
      if (mode === 'overwrite') {
        return { section, label, existingCount: prev.length, incomingCount: inc.length, addedCount: inc.length, updatedCount: 0, mode };
      }
      const res = mergeArrayByKey(prev, inc, (x) => normalizeText(x.text));
      return { section, label, existingCount: prev.length, incomingCount: inc.length, addedCount: res.addedCount, updatedCount: res.updatedCount, mode };
    }
    case 'scripts': {
      const prev = prevStore?.scripts || [];
      const inc = incStore?.scripts || [];
      if (mode === 'overwrite') {
        return { section, label, existingCount: prev.length, incomingCount: inc.length, addedCount: inc.length, updatedCount: 0, mode };
      }
      const res = mergeArrayByKey(prev, inc, (x) => `${normalizeText(x.category)}::${normalizeText(x.title)}`);
      return { section, label, existingCount: prev.length, incomingCount: inc.length, addedCount: res.addedCount, updatedCount: res.updatedCount, mode };
    }
    case 'reminders': {
      const prev = prevStore?.reminders || [];
      const inc = incStore?.reminders || [];
      if (mode === 'overwrite') {
        return { section, label, existingCount: prev.length, incomingCount: inc.length, addedCount: inc.length, updatedCount: 0, mode };
      }
      const res = mergeArrayByKey(prev, inc, (x) => normalizeText(x.title));
      return { section, label, existingCount: prev.length, incomingCount: inc.length, addedCount: res.addedCount, updatedCount: res.updatedCount, mode };
    }
    case 'filterConfig': {
      const prevCount = prevStore?.filterConfig?.blockRules?.length || 0;
      const incCfg = incStore?.filterConfig;
      if (!incCfg) return null;
      const incCount = (incCfg.blockRules || []).length;
      if (mode === 'overwrite') {
        return { section, label, existingCount: prevCount, incomingCount: incCount, addedCount: incCount, updatedCount: 1, mode };
      }
      const res = prevStore?.filterConfig
        ? mergeFilterConfig(prevStore.filterConfig, incCfg)
        : { addedCount: incCount, updatedCount: 1 };
      return { section, label, existingCount: prevCount, incomingCount: incCount, addedCount: res.addedCount, updatedCount: res.updatedCount, mode };
    }
    case 'idleWarmupConfig': {
      if (!incStore?.idleWarmupConfig) return null;
      return { section, label, existingCount: 1, incomingCount: 1, addedCount: 0, updatedCount: 1, mode };
    }
    case 'streamKeepaliveConfig': {
      if (!incStore?.streamKeepaliveConfig) return null;
      return { section, label, existingCount: 1, incomingCount: 1, addedCount: 0, updatedCount: 1, mode };
    }
    case 'liveAutomation': {
      const incCfg = incStore?.liveAutomationConfig;
      if (!incCfg) return null;
      const prevGroups = prevStore?.liveAutomationConfig?.commentGroups || [];
      const incGroups = incCfg.commentGroups || [];
      if (mode === 'overwrite') {
        return {
          section,
          label,
          existingCount: prevGroups.length,
          incomingCount: incGroups.length,
          addedCount: incGroups.length,
          updatedCount: 1,
          mode,
        };
      }
      const res = mergeLiveAutomationConfig(prevStore?.liveAutomationConfig, incCfg);
      return {
        section,
        label,
        existingCount: prevGroups.length,
        incomingCount: incGroups.length,
        addedCount: res.addedCount,
        updatedCount: res.updatedCount,
        mode,
      };
    }
    case 'llmPrompts': {
      return { section, label, existingCount: 1, incomingCount: 1, addedCount: 0, updatedCount: 1, mode };
    }
    default:
      return null;
  }
}

function getSectionLabel(key: ConfigBundleSectionKey): string {
  return CONFIG_BUNDLE_SECTIONS.find((s) => s.key === key)?.label || key;
}

export function applyConfigBundleImport(
  current: AssistantStateBundle,
  bundle: ConfigBundlePackage,
  options: {
    mode: ConfigBundleImportMode;
    selectedSections?: ConfigBundleSectionKey[];
    preserveLocalApiKeys?: boolean;
  },
): { nextState: AssistantStateBundle; summary: ConfigBundleImportSummary } {
  const base = normalizeStateBundle(cloneJson(current));
  const mode = options.mode;
  const preserveLocalApiKeys = options.preserveLocalApiKeys !== false;
  const available = new Set(detectSectionsFromData(bundle.data));
  const selected = (
    options.selectedSections && options.selectedSections.length > 0
      ? options.selectedSections
      : bundle.sections
  ).filter((s) => available.has(s));

  const previews: ConfigBundleSectionPreview[] = [];
  let totalAdded = 0;
  let totalUpdated = 0;

  // When a partial-section push (without 'stores') targets a specific store, apply edits to that store
  // rather than corrupting whichever sibling store the operator currently has selected.
  const includesStores = selected.includes('stores');
  const hasScopedSection = selected.some((sec) => STORE_SCOPED_SECTIONS.has(sec));
  const scopedFilter = new Set(selected.filter((s) => STORE_SCOPED_SECTIONS.has(s)));
  const prevActiveStoreId = base.activeStoreId;
  let switchedTargetStore = false;
  let skipScopedSections = false;
  if (!includesStores && hasScopedSection && base.stores.length > 0) {
    const sourceNameNorm = bundle.sourceStoreName ? normalizeText(bundle.sourceStoreName) : '';
    const hasSourceStoreHint = Boolean(bundle.data.activeStoreId || sourceNameNorm);
    const targetStore =
      (bundle.data.activeStoreId &&
        base.stores.find((s) => s.id === bundle.data.activeStoreId)) ||
      (sourceNameNorm
        ? base.stores.find((s) => normalizeText(s.name) === sourceNameNorm)
        : undefined);
    if (targetStore) {
      if (targetStore.id !== base.activeStoreId) {
        Object.assign(base, applyStoreToState(base, targetStore.id));
        switchedTargetStore = true;
      }
    } else if (hasSourceStoreHint) {
      const onlyStore = base.stores[0];
      const isNamedNonDefault = !onlyStore.isDefault && onlyStore.id !== 'store_default';
      if (
        base.stores.length > 1 ||
        (isNamedNonDefault && (!sourceNameNorm || normalizeText(onlyStore.name) !== sourceNameNorm))
      ) {
        skipScopedSections = true;
      }
    }
  }

  for (const section of selected) {
    if ((includesStores || skipScopedSections) && STORE_SCOPED_SECTIONS.has(section)) {
      continue;
    }
    const label = getSectionLabel(section);
    switch (section) {
      case 'faqs': {
        const inc = bundle.data.faqs || [];
        const existingCount = base.faqs.length;
        if (mode === 'overwrite') {
          base.faqs = cloneJson(inc);
          previews.push({
            section,
            label,
            existingCount,
            incomingCount: inc.length,
            addedCount: inc.length,
            updatedCount: 0,
            mode,
          });
          totalAdded += inc.length;
        } else {
          const res = mergeArrayByKey(base.faqs, inc, (x) => normalizeText(x.question));
          base.faqs = res.merged;
          previews.push({
            section,
            label,
            existingCount,
            incomingCount: inc.length,
            addedCount: res.addedCount,
            updatedCount: res.updatedCount,
            mode,
          });
          totalAdded += res.addedCount;
          totalUpdated += res.updatedCount;
        }
        break;
      }
      case 'products': {
        const inc = bundle.data.products || [];
        const existingCount = base.products.length;
        if (mode === 'overwrite') {
          base.products = cloneJson(inc);
          previews.push({
            section,
            label,
            existingCount,
            incomingCount: inc.length,
            addedCount: inc.length,
            updatedCount: 0,
            mode,
          });
          totalAdded += inc.length;
        } else {
          const res = mergeArrayByKey(
            base.products,
            inc,
            (x) => `${normalizeText(x.linkNo)}::${normalizeText(x.name)}`,
          );
          base.products = res.merged;
          previews.push({
            section,
            label,
            existingCount,
            incomingCount: inc.length,
            addedCount: res.addedCount,
            updatedCount: res.updatedCount,
            mode,
          });
          totalAdded += res.addedCount;
          totalUpdated += res.updatedCount;
        }
        break;
      }
      case 'knowledgeDocs': {
        const inc = bundle.data.knowledgeDocs || [];
        const existingCount = base.knowledgeDocs.length;
        if (mode === 'overwrite') {
          base.knowledgeDocs = cloneJson(inc);
          previews.push({
            section,
            label,
            existingCount,
            incomingCount: inc.length,
            addedCount: inc.length,
            updatedCount: 0,
            mode,
          });
          totalAdded += inc.length;
        } else {
          const res = mergeArrayByKey(base.knowledgeDocs, inc, (x) => normalizeText(x.title));
          base.knowledgeDocs = res.merged;
          previews.push({
            section,
            label,
            existingCount,
            incomingCount: inc.length,
            addedCount: res.addedCount,
            updatedCount: res.updatedCount,
            mode,
          });
          totalAdded += res.addedCount;
          totalUpdated += res.updatedCount;
        }
        break;
      }
      case 'warmups': {
        const inc = bundle.data.warmups || [];
        const existingCount = base.warmups.length;
        if (mode === 'overwrite') {
          base.warmups = cloneJson(inc);
          if (Array.isArray(bundle.data.buyerJourneyScripts)) {
            base.buyerJourneyScripts = sanitizeBuyerJourneyScripts(
              bundle.data.buyerJourneyScripts,
            );
          }
          previews.push({
            section,
            label,
            existingCount,
            incomingCount: inc.length,
            addedCount: inc.length,
            updatedCount: 0,
            mode,
          });
          totalAdded += inc.length;
        } else {
          const res = mergeArrayByKey(base.warmups, inc, (x) => normalizeText(x.text));
          base.warmups = res.merged;
          if (Array.isArray(bundle.data.buyerJourneyScripts)) {
            base.buyerJourneyScripts = mergeArrayByKey(
              sanitizeBuyerJourneyScripts(base.buyerJourneyScripts),
              sanitizeBuyerJourneyScripts(bundle.data.buyerJourneyScripts),
              (x) => normalizeText(x.title),
            ).merged;
          }
          previews.push({
            section,
            label,
            existingCount,
            incomingCount: inc.length,
            addedCount: res.addedCount,
            updatedCount: res.updatedCount,
            mode,
          });
          totalAdded += res.addedCount;
          totalUpdated += res.updatedCount;
        }
        break;
      }
      case 'scripts': {
        const inc = bundle.data.scripts || [];
        const existingCount = base.scripts.length;
        if (mode === 'overwrite') {
          base.scripts = cloneJson(inc);
          previews.push({
            section,
            label,
            existingCount,
            incomingCount: inc.length,
            addedCount: inc.length,
            updatedCount: 0,
            mode,
          });
          totalAdded += inc.length;
        } else {
          const res = mergeArrayByKey(
            base.scripts,
            inc,
            (x) => `${normalizeText(x.category)}::${normalizeText(x.title)}`,
          );
          base.scripts = res.merged;
          previews.push({
            section,
            label,
            existingCount,
            incomingCount: inc.length,
            addedCount: res.addedCount,
            updatedCount: res.updatedCount,
            mode,
          });
          totalAdded += res.addedCount;
          totalUpdated += res.updatedCount;
        }
        break;
      }
      case 'reminders': {
        const inc = bundle.data.reminders || [];
        const existingCount = base.reminders.length;
        if (mode === 'overwrite') {
          base.reminders = cloneJson(inc);
          previews.push({
            section,
            label,
            existingCount,
            incomingCount: inc.length,
            addedCount: inc.length,
            updatedCount: 0,
            mode,
          });
          totalAdded += inc.length;
        } else {
          const res = mergeArrayByKey(base.reminders, inc, (x) => normalizeText(x.title));
          base.reminders = res.merged;
          previews.push({
            section,
            label,
            existingCount,
            incomingCount: inc.length,
            addedCount: res.addedCount,
            updatedCount: res.updatedCount,
            mode,
          });
          totalAdded += res.addedCount;
          totalUpdated += res.updatedCount;
        }
        break;
      }
      case 'filterConfig': {
        const inc = bundle.data.filterConfig;
        if (inc) {
          const existingCount = base.filterConfig.blockRules.length;
          const incCount = (inc.blockRules || []).length;
          if (mode === 'overwrite') {
            base.filterConfig = cloneJson(inc);
            previews.push({
              section,
              label,
              existingCount,
              incomingCount: incCount,
              addedCount: incCount,
              updatedCount: 1,
              mode,
            });
            totalUpdated += 1;
          } else {
            const res = mergeFilterConfig(base.filterConfig, inc);
            base.filterConfig = res.merged;
            previews.push({
              section,
              label,
              existingCount,
              incomingCount: incCount,
              addedCount: res.addedCount,
              updatedCount: res.updatedCount,
              mode,
            });
            totalAdded += res.addedCount;
            totalUpdated += res.updatedCount;
          }
        }
        break;
      }
      case 'llmPrompts': {
        const inc = bundle.data.llmPrompts;
        if (inc) {
          base.llmConfig = {
            ...base.llmConfig,
            ...cloneJson(inc),
            aiMemories: Array.isArray(inc.aiMemories)
              ? sanitizeAiMemories(inc.aiMemories)
              : sanitizeAiMemories(base.llmConfig.aiMemories),
            promptCacheOptimized:
              typeof inc.promptCacheOptimized === 'boolean'
                ? inc.promptCacheOptimized
                : base.llmConfig.promptCacheOptimized !== false,
            smartProductFilterEnabled:
              typeof inc.smartProductFilterEnabled === 'boolean'
                ? inc.smartProductFilterEnabled
                : base.llmConfig.smartProductFilterEnabled !== false,
            maxProductsInPrompt:
              typeof inc.maxProductsInPrompt === 'number'
                ? Math.max(1, Math.min(20, Math.round(inc.maxProductsInPrompt)))
                : Math.max(1, Math.min(20, Math.round(base.llmConfig.maxProductsInPrompt ?? 5))),
            autoSendAiReply:
              typeof inc.autoSendAiReply === 'boolean'
                ? inc.autoSendAiReply
                : Boolean(base.llmConfig.autoSendAiReply),
            autoSendGuardMode:
              inc.autoSendGuardMode === 'faq_and_safe' || inc.autoSendGuardMode === 'all_eligible'
                ? inc.autoSendGuardMode
                : normalizeAutoSendGuardMode(base.llmConfig.autoSendGuardMode),
          };
          previews.push({
            section,
            label,
            existingCount: 1,
            incomingCount: 1,
            addedCount: 0,
            updatedCount: 1,
            mode,
          });
          totalUpdated += 1;
        }
        break;
      }
      case 'llmProviders': {
        const inc = bundle.data.llmProviders;
        if (inc) {
          const existingCount = base.llmProfiles.length;
          const incCount = (inc.llmProfiles || []).length;
          const res = mergeProvidersPayload(base, inc, mode, preserveLocalApiKeys);
          base.llmProfiles = res.llmProfiles;
          base.activeLlmProfileId = res.activeLlmProfileId;
          base.llmConfig = res.llmConfig;
          previews.push({
            section,
            label,
            existingCount,
            incomingCount: incCount,
            addedCount: res.addedCount,
            updatedCount: res.updatedCount,
            mode,
          });
          totalAdded += res.addedCount;
          totalUpdated += res.updatedCount;
        }
        break;
      }
      case 'idleWarmupConfig': {
        const inc = bundle.data.idleWarmupConfig;
        if (inc) {
          const prevCfg = base.idleWarmupConfig;
          const incRec = inc as Partial<typeof inc>;
          base.idleWarmupConfig =
            mode === 'overwrite'
              ? {
                  ...cloneJson(inc),
                  autoSendAfterPrefill:
                    typeof incRec.autoSendAfterPrefill === 'boolean'
                      ? incRec.autoSendAfterPrefill
                      : Boolean(prevCfg.autoSendAfterPrefill && inc.autoPrefillWhenEmpty),
                  warmupMode:
                    incRec.warmupMode === 'random' || incRec.warmupMode === 'journey'
                      ? incRec.warmupMode
                      : prevCfg.warmupMode || 'journey',
                }
              : { ...prevCfg, ...cloneJson(inc) };
          previews.push({
            section,
            label,
            existingCount: 1,
            incomingCount: 1,
            addedCount: 0,
            updatedCount: 1,
            mode,
          });
          totalUpdated += 1;
        }
        break;
      }
      case 'streamKeepaliveConfig': {
        const inc = bundle.data.streamKeepaliveConfig;
        if (inc) {
          base.streamKeepaliveConfig =
            mode === 'overwrite'
              ? cloneJson(inc)
              : {
                  ...base.streamKeepaliveConfig,
                  ...cloneJson(inc),
                  promptKeywords: mergeKeepalivePromptKeywords(
                    [
                      ...(base.streamKeepaliveConfig.promptKeywords || []),
                      ...(inc.promptKeywords || []),
                    ],
                    base.streamKeepaliveConfig.promptKeywords || [],
                  ),
                };
          previews.push({
            section,
            label,
            existingCount: 1,
            incomingCount: 1,
            addedCount: 0,
            updatedCount: 1,
            mode,
          });
          totalUpdated += 1;
        }
        break;
      }
      case 'liveAutomation': {
        const inc = bundle.data.liveAutomationConfig;
        if (inc) {
          const existingCount = base.liveAutomationConfig?.commentGroups?.length || 0;
          const incCount = Array.isArray(inc.commentGroups) ? inc.commentGroups.length : 0;
          if (mode === 'overwrite') {
            base.liveAutomationConfig = normalizeLiveAutomationConfig(cloneJson(inc));
            previews.push({
              section,
              label,
              existingCount,
              incomingCount: incCount,
              addedCount: incCount,
              updatedCount: 1,
              mode,
            });
            totalUpdated += 1;
          } else {
            const res = mergeLiveAutomationConfig(base.liveAutomationConfig, inc);
            base.liveAutomationConfig = res.merged;
            previews.push({
              section,
              label,
              existingCount,
              incomingCount: incCount,
              addedCount: res.addedCount,
              updatedCount: res.updatedCount,
              mode,
            });
            totalAdded += res.addedCount;
            totalUpdated += res.updatedCount;
          }
        }
        break;
      }
      case 'stores': {
        const incStores = bundle.data.stores || [];
        const existingCount = base.stores.length;
        const prevActive = base.stores.find((s) => s.id === base.activeStoreId);
        const isPartialScopedOverwrite =
          mode === 'overwrite' &&
          scopedFilter.size > 0 &&
          scopedFilter.size < STORE_SCOPED_SECTIONS.size;

        if (mode === 'overwrite' && !isPartialScopedOverwrite) {
          const prevStores = base.stores;
          base.stores = incStores.map((incStore) => {
            const cloned = cloneJson(incStore);
            const prevMatch = prevStores.find(
              (s) =>
                s.id === cloned.id ||
                normalizeText(s.name) === normalizeText(cloned.name),
            );
            if (cloned.buyerJourneyScripts === undefined && prevMatch?.buyerJourneyScripts !== undefined) {
              cloned.buyerJourneyScripts = cloneJson(prevMatch.buyerJourneyScripts);
            }
            if (cloned.liveAutomationConfig === undefined && prevMatch?.liveAutomationConfig !== undefined) {
              cloned.liveAutomationConfig = cloneJson(prevMatch.liveAutomationConfig);
            }
            if (cloned.llmOverride && prevMatch?.llmOverride) {
              if (typeof cloned.llmOverride.autoSendAiReply !== 'boolean') {
                cloned.llmOverride.autoSendAiReply = Boolean(
                  prevMatch.llmOverride.autoSendAiReply,
                );
              }
              if (
                cloned.llmOverride.autoSendGuardMode !== 'faq_and_safe' &&
                cloned.llmOverride.autoSendGuardMode !== 'all_eligible'
              ) {
                cloned.llmOverride.autoSendGuardMode = normalizeAutoSendGuardMode(
                  prevMatch.llmOverride.autoSendGuardMode,
                );
              }
            }
            return cloned;
          });
          const preserved =
            (prevActive && base.stores.find((s) => s.id === prevActive.id)) ||
            (prevActive &&
              base.stores.find(
                (s) => normalizeText(s.name) === normalizeText(prevActive.name),
              ));
          if (preserved) {
            base.activeStoreId = preserved.id;
          } else if (
            bundle.data.activeStoreId &&
            base.stores.some((s) => s.id === bundle.data.activeStoreId)
          ) {
            base.activeStoreId = bundle.data.activeStoreId;
          } else if (base.stores[0]) {
            base.activeStoreId = base.stores[0].id;
          }
          previews.push({
            section,
            label,
            existingCount,
            incomingCount: incStores.length,
            addedCount: incStores.length,
            updatedCount: 0,
            mode,
          });
          totalAdded += incStores.length;
        } else {
          let addedStores = 0;
          let updatedStores = 0;
          const nextStores = cloneJson(base.stores);
          for (const incStore of incStores) {
            const idx = nextStores.findIndex(
              (s) => s.id === incStore.id || normalizeText(s.name) === normalizeText(incStore.name),
            );
            if (idx !== -1) {
              nextStores[idx] = isPartialScopedOverwrite
                ? overwriteStoreScopedFields(nextStores[idx], incStore, scopedFilter)
                : mergeSingleStore(nextStores[idx], incStore, scopedFilter);
              updatedStores += 1;
            } else {
              nextStores.push(cloneJson(incStore));
              addedStores += 1;
            }
          }
          base.stores = nextStores;
          const preserved =
            (prevActive && base.stores.find((s) => s.id === prevActive.id)) ||
            (prevActive &&
              base.stores.find(
                (s) => normalizeText(s.name) === normalizeText(prevActive.name),
              ));
          if (preserved) {
            base.activeStoreId = preserved.id;
          } else if (
            bundle.data.activeStoreId &&
            base.stores.some((s) => s.id === bundle.data.activeStoreId)
          ) {
            base.activeStoreId = bundle.data.activeStoreId;
          } else if (base.stores[0]) {
            base.activeStoreId = base.stores[0].id;
          }
          previews.push({
            section,
            label,
            existingCount,
            incomingCount: incStores.length,
            addedCount: addedStores,
            updatedCount: updatedStores,
            mode,
          });
          totalAdded += addedStores;
          totalUpdated += updatedStores;
        }

        const activeStore = base.stores.find((s) => s.id === base.activeStoreId);
        if (activeStore) {
          base.faqs = cloneJson(activeStore.faqs);
          base.products = cloneJson(activeStore.products);
          base.knowledgeDocs = cloneJson(activeStore.knowledgeDocs);
          base.scripts = cloneJson(activeStore.scripts);
          base.warmups = cloneJson(activeStore.warmups);
          base.buyerJourneyScripts = cloneJson(activeStore.buyerJourneyScripts || []);
          base.reminders = cloneJson(activeStore.reminders);
          base.idleWarmupConfig = cloneJson(activeStore.idleWarmupConfig);
          base.filterConfig = cloneJson(activeStore.filterConfig);
          base.streamKeepaliveConfig = cloneJson(activeStore.streamKeepaliveConfig);
          if (activeStore.liveAutomationConfig !== undefined) {
            base.liveAutomationConfig = cloneJson(
              normalizeLiveAutomationConfig(activeStore.liveAutomationConfig),
            );
          }
          if (activeStore.llmOverride) {
            base.llmConfig = {
              ...base.llmConfig,
              systemPrompt: activeStore.llmOverride.systemPrompt,
              warmupSystemPrompt: activeStore.llmOverride.warmupSystemPrompt,
              userPromptTemplate: activeStore.llmOverride.userPromptTemplate,
              warmupUserPromptTemplate: activeStore.llmOverride.warmupUserPromptTemplate,
              promptVariables: [
                ...(activeStore.llmOverride.promptVariables || DEFAULT_PROMPT_VARIABLES),
              ],
              forbiddenPhrases: Array.isArray(activeStore.llmOverride.forbiddenPhrases)
                ? normalizeForbiddenPhrases(activeStore.llmOverride.forbiddenPhrases)
                : base.llmConfig.forbiddenPhrases,
              aiMemories: Array.isArray(activeStore.llmOverride.aiMemories)
                ? sanitizeAiMemories(activeStore.llmOverride.aiMemories)
                : sanitizeAiMemories(base.llmConfig.aiMemories),
              promptCacheOptimized:
                typeof activeStore.llmOverride.promptCacheOptimized === 'boolean'
                  ? activeStore.llmOverride.promptCacheOptimized
                  : base.llmConfig.promptCacheOptimized !== false,
              smartProductFilterEnabled:
                typeof activeStore.llmOverride.smartProductFilterEnabled === 'boolean'
                  ? activeStore.llmOverride.smartProductFilterEnabled
                  : base.llmConfig.smartProductFilterEnabled !== false,
              maxProductsInPrompt:
                typeof activeStore.llmOverride.maxProductsInPrompt === 'number'
                  ? Math.max(
                      1,
                      Math.min(20, Math.round(activeStore.llmOverride.maxProductsInPrompt)),
                    )
                  : Math.max(1, Math.min(20, Math.round(base.llmConfig.maxProductsInPrompt ?? 5))),
              maxReplyChars: activeStore.llmOverride.maxReplyChars,
              temperature: activeStore.llmOverride.temperature,
              autoDraftMode: activeStore.llmOverride.autoDraftMode,
              autoDraftUnmatched: activeStore.llmOverride.autoDraftUnmatched,
              autoPrefillAiReply: activeStore.llmOverride.autoPrefillAiReply,
              autoSendAiReply:
                typeof activeStore.llmOverride.autoSendAiReply === 'boolean'
                  ? activeStore.llmOverride.autoSendAiReply
                  : Boolean(base.llmConfig.autoSendAiReply),
              autoSendGuardMode:
                activeStore.llmOverride.autoSendGuardMode === 'faq_and_safe' ||
                activeStore.llmOverride.autoSendGuardMode === 'all_eligible'
                  ? activeStore.llmOverride.autoSendGuardMode
                  : normalizeAutoSendGuardMode(base.llmConfig.autoSendGuardMode),
              contextWindowSize: activeStore.llmOverride.contextWindowSize,
              autoDraftCooldownMs: activeStore.llmOverride.autoDraftCooldownMs,
            };
          }
        }

        if (scopedFilter.size > 0) {
          const matchedIncStore = activeStore
            ? incStores.find(
                (s) =>
                  s.id === activeStore.id ||
                  normalizeText(s.name) === normalizeText(activeStore.name),
              )
            : incStores.find((s) => s.id === bundle.data.activeStoreId) || incStores[0];
          for (const scopedSec of selected) {
            if (!STORE_SCOPED_SECTIONS.has(scopedSec)) continue;
            const p = buildScopedStorePreview(scopedSec, prevActive, matchedIncStore, mode);
            if (p) {
              previews.push(p);
              totalAdded += p.addedCount;
              totalUpdated += p.updatedCount;
            }
          }
        }
        break;
      }
    }
  }

  let nextState = normalizeStateBundle(base);
  if (
    switchedTargetStore &&
    prevActiveStoreId &&
    nextState.stores.some((s) => s.id === prevActiveStoreId)
  ) {
    nextState = applyStoreToState(nextState, prevActiveStoreId);
  }
  const appliedSections = skipScopedSections
    ? selected.filter((s) => !STORE_SCOPED_SECTIONS.has(s))
    : selected;
  return {
    nextState,
    summary: {
      mode,
      appliedSections,
      totalAdded,
      totalUpdated,
      previews,
    },
  };
}

export function previewConfigBundleImport(
  current: AssistantStateBundle,
  bundle: ConfigBundlePackage,
  options: {
    mode: ConfigBundleImportMode;
    selectedSections?: ConfigBundleSectionKey[];
  },
): ConfigBundleImportSummary {
  return applyConfigBundleImport(current, bundle, {
    mode: options.mode,
    selectedSections: options.selectedSections,
    preserveLocalApiKeys: true,
  }).summary;
}
