import { formatBuyerTagsForPrompt } from './buyer-tags.js';
import { extractMentionedLinkNumbers } from './live-products.js';
import { BUYER_JOURNEY_PERSONAS, BUYER_JOURNEY_STAGES, matchFaqs } from './matcher.js';
import {
  applyLlmProfileToConfig,
  DEFAULT_PROMPT_VARIABLES,
  DEFAULT_SYSTEM_PROMPT,
  DEFAULT_USER_PROMPT_TEMPLATE,
  DEFAULT_WARMUP_SYSTEM_PROMPT,
  DEFAULT_WARMUP_USER_PROMPT_TEMPLATE,
} from './presets.js';
import type {
  AiMemoryItem,
  BuyerJourneyPersonaKey,
  BuyerJourneyVersion,
  CommentItem,
  FaqItem,
  KnowledgeDocItem,
  LlmConfig,
  LlmLogEntry,
  LlmMetricsSummary,
  LlmProfile,
  ProductItem,
  PromptVariableKey,
  UserContextTurn,
} from './types.js';

export interface LlmAttemptPlanItem {
  channel: 'primary' | 'fallback';
  attempt: number;
  profileId: string;
  label: string;
  config: LlmConfig;
}

function isSameLlmTarget(a: LlmConfig, b: LlmConfig): boolean {
  return (
    a.baseUrl.trim().replace(/\/+$/, '') === b.baseUrl.trim().replace(/\/+$/, '') &&
    (a.chatPath || '/chat/completions') === (b.chatPath || '/chat/completions') &&
    a.model.trim() === b.model.trim() &&
    a.apiKey.trim() === b.apiKey.trim()
  );
}

export function resolveFallbackLlmConfig(
  primary: LlmConfig,
  profiles: LlmProfile[],
): { config: LlmConfig; profile: LlmProfile } | null {
  const profileId = (primary.fallbackProfileId || '').trim();
  if (!profileId) return null;
  const profile = profiles.find((item) => item.id === profileId);
  if (!profile) return null;
  const config: LlmConfig = {
    ...applyLlmProfileToConfig(profile, primary),
    fallbackEnabled: false,
    retryCount: 0,
    retryDelayMs: 0,
  };
  if (isSameLlmTarget(primary, config)) return null;
  return { config, profile };
}

export function buildLlmAttemptPlan(
  primary: LlmConfig,
  profiles: LlmProfile[],
): { attempts: LlmAttemptPlanItem[]; retryDelayMs: number } {
  const retryCount = Math.max(0, Math.min(5, Math.round(Number(primary.retryCount) || 0)));
  const retryDelayMs = Math.max(
    0,
    Math.min(10_000, Math.round(Number(primary.retryDelayMs) || 0)),
  );
  const activeProfile = profiles.find(
    (item) =>
      item.baseUrl.trim().replace(/\/+$/, '') === primary.baseUrl.trim().replace(/\/+$/, '') &&
      item.model.trim() === primary.model.trim() &&
      item.preset === primary.preset,
  );
  const attempts: LlmAttemptPlanItem[] = [];

  for (let attempt = 1; attempt <= retryCount + 1; attempt += 1) {
    attempts.push({
      channel: 'primary',
      attempt,
      profileId: activeProfile?.id || 'primary',
      label: activeProfile?.label || primary.model || '默认通道',
      config: primary,
    });
  }

  if (primary.fallbackEnabled) {
    const fallback = resolveFallbackLlmConfig(primary, profiles);
    if (fallback) {
      for (let attempt = 1; attempt <= retryCount + 1; attempt += 1) {
        attempts.push({
          channel: 'fallback',
          attempt,
          profileId: fallback.profile.id,
          label: fallback.profile.label,
          config: fallback.config,
        });
      }
    }
  }

  return { attempts, retryDelayMs };
}

export const FORBIDDEN_BROWSER_HEADERS = new Set([
  'user-agent',
  'referer',
  'origin',
  'host',
  'cookie',
  'content-length',
  'connection',
  'accept-encoding',
  'accept-charset',
  'date',
  'dnt',
  'expect',
  'keep-alive',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'via',
]);

export function isForbiddenBrowserHeader(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return (
    FORBIDDEN_BROWSER_HEADERS.has(lower) ||
    lower.startsWith('sec-') ||
    lower.startsWith('proxy-')
  );
}

export function buildChatCompletionUrl(config: Pick<LlmConfig, 'baseUrl' | 'chatPath'>): string {
  const base = (config.baseUrl || '').trim().replace(/\/+$/, '');
  const path = (config.chatPath || '/chat/completions').trim();
  if (!base) return '';
  if (/^https?:\/\//i.test(path)) return path;
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

export function redactHeaderValue(name: string, value: string): string {
  const lower = name.toLowerCase();
  if (lower === 'authorization' || lower.includes('api-key') || lower.includes('token')) {
    const trimmed = value.trim();
    if (!trimmed) return '';
    if (trimmed.toLowerCase().startsWith('bearer ')) {
      const secret = trimmed.slice(7).trim();
      if (secret.length <= 6) return 'Bearer ****';
      return `Bearer ****${secret.slice(-4)}`;
    }
    if (trimmed.length <= 6) return '****';
    return `****${trimmed.slice(-4)}`;
  }
  return value;
}

export interface BuiltLlmHeaders {
  allHeaders: Record<string, string>;
  fetchHeaders: Record<string, string>;
  forbiddenHeaders: Record<string, string>;
  redactedHeaders: Record<string, string>;
}

export function buildLlmHeaders(config: LlmConfig): BuiltLlmHeaders {
  const headerEntries = new Map<string, { name: string; value: string }>();

  const upsert = (rawName: string, rawValue: string) => {
    const name = rawName.trim();
    const value = rawValue.trim();
    if (!name || !value) return;
    headerEntries.set(name.toLowerCase(), { name, value });
  };

  upsert('Content-Type', 'application/json');

  if (config.apiKey.trim()) {
    const rawKey = config.apiKey.trim();
    upsert('Authorization', /^bearer\s+/i.test(rawKey) ? rawKey : `Bearer ${rawKey}`);
  }

  if (config.sessionId.trim()) {
    upsert('x-opencode-session', config.sessionId.trim());
  }

  if (config.userAgent.trim()) {
    upsert('User-Agent', config.userAgent.trim());
  }

  for (const h of config.customHeaders || []) {
    if (!h.enabled) continue;
    upsert(h.name, h.value);
  }

  const allHeaders: Record<string, string> = {};
  const fetchHeaders: Record<string, string> = {};
  const forbiddenHeaders: Record<string, string> = {};
  const redactedHeaders: Record<string, string> = {};

  for (const { name, value } of headerEntries.values()) {
    allHeaders[name] = value;
    redactedHeaders[name] = redactHeaderValue(name, value);
    if (isForbiddenBrowserHeader(name)) {
      forbiddenHeaders[name] = value;
    } else {
      fetchHeaders[name] = value;
    }
  }

  return { allHeaders, fetchHeaders, forbiddenHeaders, redactedHeaders };
}

export type LlmMessageContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'low' | 'high' | 'auto' } };

export interface ChatMessagePayload {
  role: 'system' | 'user' | 'assistant';
  content: string | LlmMessageContentPart[];
}

export function messageContentToText(content: string | LlmMessageContentPart[]): string {
  if (typeof content === 'string') return content;
  return (content || [])
    .filter((part): part is { type: 'text'; text: string } => part?.type === 'text')
    .map((part) => part.text || '')
    .join('\n');
}

export function estimateTokenCount(text: string): number {
  const cleaned = (text || '').trim();
  if (!cleaned) return 0;
  const cjkMatches = cleaned.match(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/g);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const otherCount = Math.max(0, cleaned.length - cjkCount);
  return Math.max(1, Math.ceil(cjkCount * 1.15 + otherCount / 3.5));
}

export function stripThinkTags(text: string): { content: string; extractedThinking: string } {
  const raw = (text || '').trim();
  if (!raw) return { content: '', extractedThinking: '' };

  const thinkingParts: string[] = [];
  let stripped = raw.replace(/<(think|thought)>([\s\S]*?)<\/\1>/gi, (_m, _tag, inner) => {
    const t = String(inner || '').trim();
    if (t) thinkingParts.push(t);
    return '';
  });

  // Handle unclosed <think> or <thought> when max_tokens truncated mid-reasoning
  stripped = stripped.replace(/<(think|thought)>([\s\S]*)$/gi, (_m, _tag, inner) => {
    const t = String(inner || '').trim();
    if (t) thinkingParts.push(t);
    return '';
  });

  return {
    content: stripped.trim(),
    extractedThinking: thinkingParts.join('\n').trim(),
  };
}

export function buildChatCompletionBody(
  kind: 'test' | 'draft' | 'warmup' | 'vision_verify',
  config: LlmConfig,
  messages: ChatMessagePayload[],
  options?: { stream?: boolean },
): Record<string, unknown> {
  const thinkingEnabled = kind === 'vision_verify' ? false : Boolean(config.thinkingEnabled);
  const configuredMax = Math.max(128, Math.min(8192, Number(config.maxTokens) || 512));
  const thinkingBudget = Math.max(256, Math.min(8192, Number(config.thinkingBudget) || 1024));

  const maxTokens =
    kind === 'vision_verify'
      ? Math.max(450, Math.min(1024, configuredMax))
      : thinkingEnabled
        ? kind === 'test'
          ? Math.max(1024, thinkingBudget + 256)
          : Math.max(2048, configuredMax + thinkingBudget)
        : kind === 'test'
          ? Math.max(128, Math.min(256, configuredMax))
          : Math.max(300, configuredMax);

  const stream = kind === 'vision_verify' ? false : (options?.stream ?? Boolean(config.enableStream));
  const body: Record<string, unknown> = {
    model: config.model,
    messages,
    temperature: kind === 'test' || kind === 'vision_verify' ? 0.1 : config.temperature,
    max_tokens: maxTokens,
    stream,
  };

  if (stream) {
    body.stream_options = { include_usage: true };
  }

  const style = config.thinkingParamStyle || 'auto';
  const effort = config.reasoningEffort && config.reasoningEffort !== 'none' ? config.reasoningEffort : 'medium';

  if (style === 'thinking_object') {
    body.thinking = { type: thinkingEnabled ? 'enabled' : 'disabled' };
  } else if (style === 'enable_thinking') {
    body.enable_thinking = thinkingEnabled;
    if (thinkingEnabled) {
      body.thinking_budget = thinkingBudget;
    }
  } else if (style === 'reasoning_effort') {
    body.reasoning_effort = thinkingEnabled ? effort : 'none';
  } else if (style === 'auto') {
    if (config.preset === 'opencode-go') {
      body.reasoning_effort = thinkingEnabled ? effort : 'none';
      body.thinking = { type: thinkingEnabled ? 'enabled' : 'disabled' };
    } else if (config.preset === 'deepseek') {
      body.thinking = { type: thinkingEnabled ? 'enabled' : 'disabled' };
    } else if (config.preset === 'siliconflow') {
      body.enable_thinking = thinkingEnabled;
      if (thinkingEnabled) {
        body.thinking_budget = thinkingBudget;
      }
    } else {
      body.reasoning_effort = thinkingEnabled ? effort : 'none';
    }
  }

  return body;
}

export interface ProductSelectionOptions {
  maxProducts?: number;
  explainingProductIds?: string[];
  explainingLinkIndices?: number[];
  hotProductIds?: string[];
}

export interface ProductSelectionResult {
  selected: ProductItem[];
  totalEnabled: number;
  filtered: boolean;
  reasons: Array<{ productId: string; linkNo: string; score: number; reason: string }>;
}

const DEICTIC_CAMERA_RE =
  /(这款|面前|镜头|主播手里|刚拿|正在讲|视频里|身后|旁边|这个|那款|这套|这个颜色|这个尺寸|手上|手里|样品|展示的)/;

const QUERY_STOP_WORDS_RE =
  /(这个|那个|多少|多少钱|什么|怎么|怎样|怎么选|可以|一下|请问|有没有|是不是|主播|链接|一个|几个|还是|或者|这里|哪里|能看|看看|看下|亲亲|一下吗)/g;

function extractLinkNumberFromProduct(linkNo?: string): number | null {
  const m = String(linkNo || '').match(/(\d{1,3})/);
  if (!m) return null;
  const num = Number(m[1]);
  return Number.isInteger(num) && num >= 1 && num <= 999 ? num : null;
}

function extractNumericSpecTokens(text: string): string[] {
  const tokens = new Set<string>();
  const raw = String(text || '');

  // 中文尺寸写法如 "1米4" -> "1.4" / "140"
  for (const m of raw.matchAll(/(\d)\s*米\s*(\d?)/g)) {
    const whole = m[1];
    const dec = m[2];
    if (dec) {
      tokens.add(`${whole}.${dec}`);
      tokens.add(String(Number(whole) * 100 + Number(dec) * 10));
    } else {
      tokens.add(`${whole}米`);
      tokens.add(String(Number(whole) * 100));
    }
  }

  for (const m of raw.matchAll(/(\d+(?:\.\d+)?)/g)) {
    const valStr = m[1];
    const valNum = Number(valStr);
    if (valStr.includes('.') || (Number.isFinite(valNum) && valNum >= 15)) {
      tokens.add(valStr);
    }
  }

  return [...tokens];
}

function extractQueryTerms(text: string): string[] {
  const cleaned = String(text || '')
    .toLowerCase()
    .replace(QUERY_STOP_WORDS_RE, ' ');
  const terms = new Set<string>();

  for (const m of cleaned.matchAll(/[a-z0-9]{2,}/g)) {
    terms.add(m[0]);
  }
  for (const m of cleaned.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
    const seg = m[0];
    if (seg.length <= 4) {
      terms.add(seg);
    }
    for (let i = 0; i <= seg.length - 2; i += 1) {
      terms.add(seg.slice(i, i + 2));
    }
  }

  return [...terms].slice(0, 24);
}

export function selectRelevantProductsForComment(
  products: ProductItem[],
  queryText: string,
  options: ProductSelectionOptions = {},
): ProductSelectionResult {
  const enabledProducts = products.filter((p) => p.enabled);
  const totalEnabled = enabledProducts.length;
  const maxProducts = Math.max(1, Math.min(20, Math.round(options.maxProducts ?? 5)));

  const sortDeterministic = (list: ProductItem[], explainingCheck?: (p: ProductItem) => boolean) =>
    [...list].sort((a, b) => {
      if (explainingCheck) {
        const ae = explainingCheck(a) ? 1 : 0;
        const be = explainingCheck(b) ? 1 : 0;
        if (ae !== be) return be - ae;
      }
      const na = extractLinkNumberFromProduct(a.linkNo) ?? 9999;
      const nb = extractLinkNumberFromProduct(b.linkNo) ?? 9999;
      if (na !== nb) return na - nb;
      return a.id.localeCompare(b.id);
    });

  const explainingSet = new Set(
    (options.explainingProductIds || []).map((id) => id.trim()).filter(Boolean),
  );
  const explainingLinkSet = new Set(options.explainingLinkIndices || []);
  const hotSet = new Set((options.hotProductIds || []).map((id) => id.trim()).filter(Boolean));

  const isProductExplaining = (p: ProductItem): boolean => {
    const ln = extractLinkNumberFromProduct(p.linkNo);
    return Boolean(
      explainingSet.has(p.id) ||
        (p.douyinProductId && explainingSet.has(p.douyinProductId.trim())) ||
        (ln !== null && explainingLinkSet.has(ln)) ||
        (p.sellingPoints || '').includes('正在讲解'),
    );
  };

  if (totalEnabled <= maxProducts) {
    const ordered = sortDeterministic(enabledProducts, isProductExplaining);
    return {
      selected: ordered,
      totalEnabled,
      filtered: false,
      reasons: ordered.map((p) => ({
        productId: p.id,
        linkNo: p.linkNo || '',
        score: isProductExplaining(p) ? 100 : 1,
        reason: isProductExplaining(p) ? '全量保留（讲解中）' : '全量保留',
      })),
    };
  }

  const rawQuery = String(queryText || '').trim();
  const mentionedNums = new Set(extractMentionedLinkNumbers(rawQuery));
  const hasDeictic = DEICTIC_CAMERA_RE.test(rawQuery);
  const specTokens = extractNumericSpecTokens(rawQuery);
  const queryTerms = extractQueryTerms(rawQuery);

  const scored = enabledProducts.map((p) => {
    const ln = extractLinkNumberFromProduct(p.linkNo);
    const isExplaining = isProductExplaining(p);
    const isHot = Boolean(
      hotSet.has(p.id) || (p.douyinProductId && hotSet.has(p.douyinProductId.trim())),
    );
    let score = 0;
    const reasonParts: string[] = [];

    if (ln !== null && mentionedNums.has(ln)) {
      score += 1000;
      reasonParts.push(`提及${ln}号`);
    }
    if (p.douyinProductId && p.douyinProductId.trim().length >= 4 && rawQuery.includes(p.douyinProductId.trim())) {
      score += 1000;
      reasonParts.push('匹配商品ID');
    }
    if (isExplaining) {
      score += hasDeictic ? 750 : 320;
      reasonParts.push(hasDeictic ? '讲解中+镜头指代' : '正在讲解');
    }

    const specHaystack = `${p.dimensions} ${p.specs} ${p.name}`.toLowerCase();
    let specScore = 0;
    for (const st of specTokens) {
      if (st && specHaystack.includes(st.toLowerCase())) {
        specScore += 120;
        if (specScore >= 360) break;
      }
    }
    if (specScore > 0) {
      score += specScore;
      reasonParts.push('匹配规格尺寸');
    }

    const titleTypeHaystack = `${p.productType} ${p.name}`.toLowerCase();
    const matColorHaystack = `${p.material} ${p.colors}`.toLowerCase();
    const detailHaystack =
      `${p.sellingPoints} ${p.specs} ${p.installationInfo} ${p.shippingInfo} ${p.freeShipping} ${p.afterSales} ${p.priceInfo}`.toLowerCase();

    let termScore = 0;
    const hitTerms: string[] = [];
    for (const term of queryTerms) {
      if (titleTypeHaystack.includes(term)) {
        termScore += 75;
        hitTerms.push(term);
      } else if (matColorHaystack.includes(term)) {
        termScore += 65;
        hitTerms.push(term);
      } else if (detailHaystack.includes(term)) {
        termScore += 45;
        hitTerms.push(term);
      }
      if (termScore >= 360) break;
    }
    if (termScore > 0) {
      score += termScore;
      reasonParts.push(`关键词:${hitTerms.slice(0, 3).join('/')}`);
    }

    if (isHot && score > 0) {
      score += 30;
      reasonParts.push('热卖加权');
    }

    return {
      product: p,
      linkNum: ln ?? 9999,
      isExplaining,
      isHot,
      score,
      reason: reasonParts.join('+') || '默认代表款',
    };
  });

  const matchedItems = scored.filter((item) => item.score > 0);
  const maxScore = matchedItems.reduce((max, item) => Math.max(max, item.score), 0);
  const isStorewideUniformMatch =
    matchedItems.length > Math.max(maxProducts, Math.ceil(enabledProducts.length * 0.5)) &&
    maxScore < 100;

  let picked: typeof scored;
  if (matchedItems.length > 0 && !isStorewideUniformMatch) {
    picked = [...matchedItems]
      .sort((a, b) => b.score - a.score || a.linkNum - b.linkNum || a.product.id.localeCompare(b.product.id))
      .slice(0, maxProducts);
  } else {
    const genericCap = Math.min(3, maxProducts);
    picked = [...scored]
      .sort((a, b) => {
        if (a.isExplaining !== b.isExplaining) return a.isExplaining ? -1 : 1;
        if (a.isHot !== b.isHot) return a.isHot ? -1 : 1;
        if (b.score !== a.score) return b.score - a.score;
        return a.linkNum - b.linkNum || a.product.id.localeCompare(b.product.id);
      })
      .slice(0, genericCap);
  }

  const orderedSelected = sortDeterministic(
    picked.map((x) => x.product),
    isProductExplaining,
  );
  const reasonById = new Map(picked.map((x) => [x.product.id, x]));

  return {
    selected: orderedSelected,
    totalEnabled,
    filtered: true,
    reasons: orderedSelected.map((p) => {
      const info = reasonById.get(p.id);
      return {
        productId: p.id,
        linkNo: p.linkNo || '',
        score: info?.score ?? 0,
        reason: info?.reason || '通用兜底',
      };
    }),
  };
}

function formatStaticKnowledgeDocsBlock(docs: KnowledgeDocItem[], maxItems = 16): string {
  const enabledDocs = docs.filter((d) => d.enabled);
  if (enabledDocs.length === 0) return '';
  return enabledDocs
    .slice(0, maxItems)
    .map((doc) => {
      const tagStr = doc.tags?.length ? `（标签：${doc.tags.join('/')}）` : '';
      return `- [${doc.category}] ${doc.title}${tagStr}：${doc.content}`;
    })
    .join('\n');
}

function formatStaticFaqBlock(
  faqs: FaqItem[],
  maxItems = 40,
): { text: string; includedIds: Set<string> } {
  const enabledFaqs = faqs.filter((f) => f.enabled);
  if (enabledFaqs.length === 0) return { text: '', includedIds: new Set() };
  const slice = enabledFaqs.slice(0, maxItems);
  return {
    text: slice.map((f) => `- [${f.category}] Q: ${f.question} -> A: ${f.answer}`).join('\n'),
    includedIds: new Set(slice.map((f) => f.id)),
  };
}

export function formatProductCatalog(products: ProductItem[]): string {
  const enabledProducts = products.filter((p) => p.enabled);
  if (enabledProducts.length === 0) return '（暂未录入商品资料）';

  return enabledProducts
    .map((p) => {
      const lines = [`- [${p.linkNo || '未设链接'}] ${p.name}`];
      if (p.productType) lines.push(`  产品品类：${p.productType}`);
      if (p.material) lines.push(`  材质工艺：${p.material}`);
      if (p.dimensions) lines.push(`  尺寸规格：${p.dimensions}`);
      if (p.colors) lines.push(`  可选配色：${p.colors}`);
      if (p.weightCapacity) lines.push(`  承重稳固：${p.weightCapacity}`);
      if (p.specs && p.specs !== p.dimensions) lines.push(`  综合规格：${p.specs}`);
      if (p.sellingPoints) lines.push(`  核心卖点：${p.sellingPoints}`);
      if (p.priceInfo) lines.push(`  价格参考：${p.priceInfo}`);
      if (p.freeShipping) lines.push(`  是否包邮：${p.freeShipping}`);
      if (p.installationInfo) lines.push(`  是否包安装：${p.installationInfo}`);
      const logistics = [
        p.courier ? `快递：${p.courier}` : '',
        p.shipFrom ? `发货地：${p.shipFrom}` : '',
        p.shipTime ? `时效：${p.shipTime}` : '',
      ]
        .filter(Boolean)
        .join(' | ');
      if (logistics) lines.push(`  物流发货：${logistics}`);
      if (p.shippingInfo) lines.push(`  发货说明：${p.shippingInfo}`);
      if (p.afterSales) lines.push(`  售后质保：${p.afterSales}`);
      return lines.join('\n');
    })
    .join('\n');
}

export function formatKnowledgeDocs(
  docs: KnowledgeDocItem[],
  prioritizedQuery = '',
): string {
  const enabledDocs = docs.filter((d) => d.enabled);
  if (enabledDocs.length === 0) return '（暂未录入资料库）';

  const q = prioritizedQuery.trim().toLowerCase();
  const scored = enabledDocs.map((doc) => {
    let score = 0;
    if (q) {
      for (const tag of doc.tags || []) {
        const t = tag.trim().toLowerCase();
        if (t && q.includes(t)) score += 3;
      }
      if (doc.title && q.includes(doc.title.toLowerCase())) score += 2;
      if (doc.category && q.includes(doc.category.toLowerCase())) score += 2;
    }
    return { doc, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored
    .slice(0, 8)
    .map(({ doc }) => {
      const tagStr = doc.tags?.length ? `（标签：${doc.tags.join('/')}）` : '';
      return `- [${doc.category}] ${doc.title}${tagStr}：${doc.content}`;
    })
    .join('\n');
}

function formatFaqSection(faqs: FaqItem[], prioritizedQuery = ''): string {
  const enabledFaqs = faqs.filter((f) => f.enabled);
  if (enabledFaqs.length === 0) return '（暂未录入FAQ话术）';

  const matched = prioritizedQuery.trim() ? matchFaqs(prioritizedQuery, enabledFaqs, 6) : [];
  const matchedIds = new Set(matched.map((m) => m.faq.id));
  const orderedFaqs = [
    ...matched.map((m) => m.faq),
    ...enabledFaqs.filter((f) => !matchedIds.has(f.id)),
  ].slice(0, 14);

  return orderedFaqs.map((f) => `- [${f.category}] Q: ${f.question} -> A: ${f.answer}`).join('\n');
}

export function renderPromptTemplate(
  template: string,
  values: Partial<Record<PromptVariableKey, string>>,
  enabledVariables?: PromptVariableKey[],
): string {
  const enabledSet = new Set<PromptVariableKey>(
    enabledVariables && enabledVariables.length > 0 ? enabledVariables : DEFAULT_PROMPT_VARIABLES,
  );
  const rendered = template.replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (_match, rawKey) => {
    const key = String(rawKey) as PromptVariableKey;
    if (!enabledSet.has(key)) return '';
    return values[key] ?? '';
  });
  return rendered.replace(/\n{3,}/g, '\n\n').trim();
}

export function normalizeForbiddenPhrases(raw?: string[] | string): string[] {
  const items = Array.isArray(raw)
    ? raw
    : String(raw || '').split(/[\r\n;；]+/);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const clean = String(item ?? '').trim().slice(0, 120);
    if (clean.length < 2) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

export function formatForbiddenPhrasesPromptBlock(phrases?: string[]): string {
  const list = normalizeForbiddenPhrases(phrases);
  if (list.length === 0) return '';
  return [
    '【严禁承诺与禁用词红线（绝对不可违反）】',
    '以下词语、句子或承诺严禁出现在任何回复或建议中，也不得变相承诺：',
    ...list.map((p, idx) => `${idx + 1}. ${p}`),
    '遇到相关提问一律引导以小黄车详情页为准或联系客服核实，严禁擅自承诺！',
  ].join('\n');
}

export function formatAiMemoriesPromptBlock(memories?: AiMemoryItem[], maxItems = 25): string {
  const enabled = (memories || [])
    .filter((m) => m && m.enabled !== false && m.question?.trim() && m.preferredAnswer?.trim())
    .slice(0, maxItems);
  if (enabled.length === 0) return '';
  return [
    '【店铺人工纠错记忆与金牌范例（最高优先级，遇到同类问题必须严格遵照此口径）】',
    ...enabled.map((m, idx) => {
      const tag = m.kind === 'correction' ? '纠错' : '金牌答法';
      const avoid = m.wrongAnswer ? `（避免说：${m.wrongAnswer}）` : '';
      return `${idx + 1}. [${tag}] 问：${m.question} -> 必须答：${m.preferredAnswer}${avoid}`;
    }),
  ].join('\n');
}

function compactMatchText(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/[\s，。、！？；：,.!?;:~～"'“”‘’()（）[\]【】\-_/]/g, '');
}

export function findForbiddenPhraseHits(text: string, phrases?: string[]): string[] {
  const list = normalizeForbiddenPhrases(phrases);
  if (list.length === 0) return [];
  const rawLower = String(text || '').toLowerCase();
  const compactTarget = compactMatchText(text);
  const hits: string[] = [];
  for (const phrase of list) {
    const pLower = phrase.toLowerCase();
    const pCompact = compactMatchText(phrase);
    if (
      (pLower && rawLower.includes(pLower)) ||
      (pCompact.length >= 2 && compactTarget.includes(pCompact))
    ) {
      hits.push(phrase);
    }
  }
  return hits;
}

export function filterRepliesByForbiddenPhrases(
  replies: string[],
  phrases?: string[],
): {
  safe: string[];
  blocked: Array<{ text: string; hits: string[] }>;
} {
  const list = normalizeForbiddenPhrases(phrases);
  if (list.length === 0) {
    return { safe: [...replies], blocked: [] };
  }
  const safe: string[] = [];
  const blocked: Array<{ text: string; hits: string[] }> = [];
  for (const r of replies) {
    const hits = findForbiddenPhraseHits(r, list);
    if (hits.length > 0) {
      blocked.push({ text: r, hits });
    } else {
      safe.push(r);
    }
  }
  return { safe, blocked };
}

export const BUYER_WARMUP_PERSPECTIVE_RULE = [
  '【核心角色铁律：暖场提问 = 真实买家的极简短问（5~16字），绝不是主播或假广告句】',
  '你生成的“暖场提问”是发在抖音直播间公屏的买家弹幕。真实买家打字都很短，只直击 1 个核心痛点！',
  '1. 必须站在【准备下单的真实买家】口吻提问，严格控制在 5~16 个字，一句只问 1 件事，禁止堆砌参数、禁止写两个问句、禁止长篇大论：',
  '   ✓ 正确示例：「纯实木的吗」「镜子能转吗」「1米2占地多大」「看看白色」「包邮包安装吗」「1.4最低到手多少」「矮柜在几号」',
  '   ✗ 禁止假提问：「主播能拉近看下纹理并现场演示一下防污耐刮顺便看下怎么选吗」（太长太假）',
  '2. 严禁写成【主播、官方场控或店铺客服】口吻：',
  '   ✗ 禁止称呼：家人们、宝宝们、亲、各位老板、看中XX的家人',
  '   ✗ 禁止指挥观众：扣“xx”、扣1、打在公屏、报城市和楼层、留地址',
  '   ✗ 禁止主播视角/促销：主播马上报号、主播帮你看、咱家、本店、点击小黄车、放心拍',
].join('\n');

const HOST_ADDRESSING_VIEWERS_RE =
  /(?:^|[，,。！？!?\s])(?:家人们|各位家人|宝宝们|姐妹们|宝子们|各位老板|亲[，,！!~～\s]|亲亲|欢迎(?:新进|来到|进入|各位))|(?:看中|想看|问|需要|想要|还在|新房|准备|刚进|拍了)[^，。！？!?]{0,14}的家人(?:扣|报|打|发|留|看|私|点|可以|直接)/;

const PROMPTING_VIEWERS_ACTION_RE =
  /(?:扣\s*[“"「『'][^”"」』']{1,16}[”"」』']|(?:^|[，,。！？!?\s]|的|请|快|直接|公屏|评论区)扣\s*(?:[0-9]{1,2}(?![0-9.])|[一二三]|小\d|字|出来|在公屏)|(?:打|发|扣|留|写)(?:在|到|一下)?(?:公屏|评论区)|(?:报|留)(?:一下|下)?(?:城市|地址|楼层|墙宽|链接号|编号)|(?:评论区|公屏|留言|私信)(?:告诉我|发给我))/;

const HOST_ANNOUNCING_SELF_RE =
  /(?:^|[，,。；;！!\s])主播(?:马上|立刻|这就|现在就|接下来|按[a-zA-Z0-9\u4e00-\u9fa5]{1,8}|为你|为您|帮你|帮您|给你|给您|带大家|一对一)|(?:^|[，,。；;！!\s])主播(?:现场(?:照|讲|演示|展示|量|报号|安排|介绍|对比|测试|试)|讲(?!一下|讲))(?![^，。！？!?]{0,16}(?:吗|不|嘛|呢|[?？]|一下|行不|好不))/;

const MERCHANT_CTA_RE =
  /(?:咱家|本店|本直播间|我们厂家|(?:给您|帮您|为您)(?:备注|安排|发货|核对|推荐|展示|介绍|量)|点击(?:下方)?小黄车|小黄车直接拍|放心(?:拍|下单|购买)|(?:赶紧|抓紧)(?:拍|下单|抢)|点关注拍下|拍下(?:之后|后)?(?:给您|帮您)备注|(?:你们|您们|各位|大家)家(?:里|的)?(?:卧室|客厅|餐厅|玄关|墙宽|尺寸|装修)|^(?:支持|今天|现在).{0,18}联系客服备注(?![^，。！？!?]{0,12}(?:吗|行吗|可以吗|[?？])))/;

export function detectHostVoiceWarmupReason(text: string): string | null {
  const cleaned = String(text || '').trim();
  if (!cleaned) return null;
  if (HOST_ADDRESSING_VIEWERS_RE.test(cleaned)) {
    return '包含主播对观众的称呼或欢迎语';
  }
  if (PROMPTING_VIEWERS_ACTION_RE.test(cleaned)) {
    return '包含引导观众扣字或报信息的场控口吻';
  }
  if (HOST_ANNOUNCING_SELF_RE.test(cleaned)) {
    return '以主播视角预告讲解或报号';
  }
  if (MERCHANT_CTA_RE.test(cleaned)) {
    return '包含商家自称或促单引导口吻';
  }
  return null;
}

export function filterWarmupsByBuyerPerspective(warmups: string[]): {
  safe: string[];
  blocked: Array<{ text: string; reason: string }>;
} {
  const safe: string[] = [];
  const blocked: Array<{ text: string; reason: string }> = [];
  for (const w of warmups) {
    const reason = detectHostVoiceWarmupReason(w);
    if (reason) {
      blocked.push({ text: w, reason });
    } else {
      safe.push(w);
    }
  }
  return { safe, blocked };
}

export interface PromptTokenEstimate {
  enabledProductCount: number;
  enabledFaqCount: number;
  enabledDocCount: number;
  matchedProductCount: number;
  fullCatalogTokens: number;
  staticPrefixTokens: number;
  smartDynamicTokens: number;
  smartTotalTokens: number;
  savedPct: number;
  estimatedCacheHitPct: number;
}

export function estimateStorePromptTokens(
  products: ProductItem[],
  faqs: FaqItem[],
  knowledgeDocs: KnowledgeDocItem[],
  config: LlmConfig,
): PromptTokenEstimate {
  const sampleComment: Pick<CommentItem, 'author' | 'text' | 'topics'> = {
    author: '轻奢家居粉',
    text: '1号链接胡桃木餐边柜最低多少钱，发什么快递？',
    topics: ['价格优惠', '物流发货'],
  };
  const enabledProducts = products.filter((p) => p.enabled);
  const enabledFaqs = faqs.filter((f) => f.enabled);
  const enabledDocs = knowledgeDocs.filter((d) => d.enabled);

  const legacyCfg: LlmConfig = {
    ...config,
    promptCacheOptimized: false,
    smartProductFilterEnabled: false,
  };
  const [legacySys, legacyUser] = buildModeratorMessages(
    sampleComment,
    faqs,
    products,
    legacyCfg,
    [],
    knowledgeDocs,
  );
  const fullCatalogTokens =
    estimateTokenCount(messageContentToText(legacySys.content)) +
    estimateTokenCount(messageContentToText(legacyUser.content));

  const smartCfg: LlmConfig = {
    ...config,
    promptCacheOptimized: true,
    smartProductFilterEnabled: true,
    maxProductsInPrompt: Math.max(1, Math.min(20, Math.round(config.maxProductsInPrompt ?? 5))),
  };
  const [smartSys, smartUser] = buildModeratorMessages(
    sampleComment,
    faqs,
    products,
    smartCfg,
    [],
    knowledgeDocs,
  );
  const staticPrefixTokens = estimateTokenCount(messageContentToText(smartSys.content));
  const smartDynamicTokens = estimateTokenCount(messageContentToText(smartUser.content));
  const smartTotalTokens = staticPrefixTokens + smartDynamicTokens;
  const matchedProductCount = Math.min(enabledProducts.length, smartCfg.maxProductsInPrompt ?? 5);
  const savedPct =
    fullCatalogTokens > 0
      ? Math.max(0, Math.round(((fullCatalogTokens - smartTotalTokens) / fullCatalogTokens) * 100))
      : 0;
  const estimatedCacheHitPct =
    smartTotalTokens > 0 ? Math.round((staticPrefixTokens / smartTotalTokens) * 100) : 0;

  return {
    enabledProductCount: enabledProducts.length,
    enabledFaqCount: enabledFaqs.length,
    enabledDocCount: enabledDocs.length,
    matchedProductCount,
    fullCatalogTokens,
    staticPrefixTokens,
    smartDynamicTokens,
    smartTotalTokens,
    savedPct,
    estimatedCacheHitPct,
  };
}

export function buildModeratorMessages(
  comment: Pick<CommentItem, 'author' | 'text' | 'topics' | 'userTags'>,
  faqs: FaqItem[],
  products: ProductItem[],
  config: LlmConfig,
  userContext: UserContextTurn[] = [],
  knowledgeDocs: KnowledgeDocItem[] = [],
  options: Omit<ProductSelectionOptions, 'maxProducts'> & {
    recentAnchorAnnouncements?: string[];
    explainingSummary?: string;
  } = {},
): ChatMessagePayload[] {
  const maxChars = Math.max(15, Math.min(200, config.maxReplyChars || 45));
  const cacheOptimized = config.promptCacheOptimized !== false;
  const smartFilter = config.smartProductFilterEnabled !== false;
  const maxProducts = Math.max(1, Math.min(20, Math.round(config.maxProductsInPrompt ?? 5)));
  const enabledVariables = new Set<PromptVariableKey>(
    config.promptVariables && config.promptVariables.length > 0
      ? config.promptVariables
      : DEFAULT_PROMPT_VARIABLES,
  );
  const forbiddenBlock = formatForbiddenPhrasesPromptBlock(config.forbiddenPhrases);
  const memoriesBlock = formatAiMemoriesPromptBlock(config.aiMemories);
  const anchorAnnouncements = (options.recentAnchorAnnouncements || [])
    .map((s) => String(s || '').trim())
    .filter(Boolean)
    .slice(0, 5);
  const announcementsBlock =
    anchorAnnouncements.length > 0
      ? anchorAnnouncements.map((line, i) => `${i + 1}. ${line}`).join('\n')
      : '';
  const explainingSummary = String(options.explainingSummary || '').trim();
  const explainingBanner = explainingSummary
    ? `【主播当前正在讲解】${explainingSummary}（若买家问“这款/这个/镜头前/视频里”且未指定其他链接号，默认指此款）`
    : '';
  const combinedQuery = [...userContext.map((u) => u.text), comment.text].join(' ');

  const selection: ProductSelectionResult = smartFilter
    ? selectRelevantProductsForComment(products, combinedQuery, {
        ...options,
        maxProducts,
      })
    : {
        selected: products.filter((p) => p.enabled),
        totalEnabled: products.filter((p) => p.enabled).length,
        filtered: false,
        reasons: [],
      };

  const contextText =
    userContext.length > 0
      ? userContext
          .map((turn, idx) =>
            turn.reply
              ? `${idx + 1}. 观众曾问：${turn.text} | 场控已答：${turn.reply}`
              : `${idx + 1}. 观众曾问：${turn.text}`,
          )
          .join('\n')
      : '暂无历史追问';

  const buyerTagSummary = formatBuyerTagsForPrompt(comment.userTags);
  const audienceName = buyerTagSummary
    ? `${comment.author || '匿名观众'}（买家标签：${buyerTagSummary}）`
    : comment.author || '匿名观众';
  const catalogLabel = selection.filtered
    ? `（共 ${selection.totalEnabled} 款，本地精准匹配 ${selection.selected.length} 款）`
    : '';
  const productCatalogText = formatProductCatalog(selection.selected);
  const template = (config.userPromptTemplate || '').trim() || DEFAULT_USER_PROMPT_TEMPLATE;

  if (!cacheOptimized) {
    const system = [
      config.systemPrompt || DEFAULT_SYSTEM_PROMPT,
      `每条回复严格控制在 ${maxChars} 个汉字以内。`,
      forbiddenBlock,
      memoriesBlock,
    ]
      .filter(Boolean)
      .join('\n\n');

    const baseUser = renderPromptTemplate(
      template,
      {
        audience_name: audienceName,
        audience_message: comment.text,
        detected_topics: comment.topics.join('、') || '常规咨询',
        user_context: contextText,
        product_catalog: productCatalogText,
        matched_faqs: formatFaqSection(faqs, combinedQuery),
        knowledge_docs: formatKnowledgeDocs(knowledgeDocs, combinedQuery),
        recent_warmups: '',
        recent_viewer_topics: '',
        max_chars: String(maxChars),
      },
      config.promptVariables,
    );

    const prefixBlocks = [
      explainingBanner,
      announcementsBlock
        ? `【本场直播间主播/公屏最新活动口播（如与常规说明冲突以本场为准）】\n${announcementsBlock}`
        : '',
    ].filter(Boolean);
    const user = prefixBlocks.length > 0 ? `${prefixBlocks.join('\n\n')}\n\n${baseUser}` : baseUser;

    return [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ];
  }

  // Maximum KV Prefix Cache mode: keep static rules, knowledge docs, memories, and core FAQs invariant in system message
  const staticDocsText = enabledVariables.has('knowledge_docs')
    ? formatStaticKnowledgeDocsBlock(knowledgeDocs, 16)
    : '';
  const staticFaqs = enabledVariables.has('matched_faqs')
    ? formatStaticFaqBlock(faqs, 40)
    : { text: '', includedIds: new Set<string>() };

  const systemParts = [
    config.systemPrompt || DEFAULT_SYSTEM_PROMPT,
    `每条回复严格控制在 ${maxChars} 个汉字以内。`,
    forbiddenBlock,
    memoriesBlock,
    staticDocsText ? `【店铺通用资料库（固定前缀缓存）】\n${staticDocsText}` : '',
    staticFaqs.text ? `【店铺标准FAQ话术库（固定前缀缓存）】\n${staticFaqs.text}` : '',
  ].filter(Boolean);

  const enabledFaqs = faqs.filter((f) => f.enabled);
  const matchedOverflowFaqs = enabledVariables.has('matched_faqs')
    ? matchFaqs(combinedQuery, enabledFaqs, 6)
        .map((m) => m.faq)
        .filter((f) => !staticFaqs.includedIds.has(f.id))
    : [];
  const overflowFaqText = matchedOverflowFaqs
    .map((f) => `- [${f.category}] Q: ${f.question} -> A: ${f.answer}`)
    .join('\n');

  let user: string;
  if (template === DEFAULT_USER_PROMPT_TEMPLATE) {
    const userSections: string[] = [];
    if (explainingBanner) {
      userSections.push(explainingBanner);
    }
    if (enabledVariables.has('product_catalog')) {
      userSections.push(`【商品与参数库${catalogLabel}】\n${productCatalogText}`);
    }
    if (announcementsBlock) {
      userSections.push(
        `【本场直播间主播/公屏最新活动口播（如与常规说明冲突以本场为准）】\n${announcementsBlock}`,
      );
    }
    if (overflowFaqText) {
      userSections.push(`【优先参考FAQ话术（本条补充命中）】\n${overflowFaqText}`);
    }
    const infoParts: string[] = [];
    if (enabledVariables.has('audience_name')) {
      infoParts.push(`昵称：${audienceName}`);
    }
    if (enabledVariables.has('detected_topics')) {
      infoParts.push(`识别话题：${comment.topics.join('、') || '常规咨询'}`);
    }
    if (infoParts.length > 0) {
      userSections.push(`【观众信息】${infoParts.join(' | ')}`);
    }
    if (enabledVariables.has('user_context')) {
      userSections.push(`【该观众近期上下文对话】\n${contextText}`);
    }
    if (enabledVariables.has('audience_message')) {
      userSections.push(`【当前弹幕问题】${comment.text}`);
    }
    userSections.push(
      `只返回 JSON 对象：{"replies": ["回复1", "回复2"]}${enabledVariables.has('max_chars') ? `，每条控制在 ${maxChars} 字以内` : ''}。`,
    );
    user = userSections.join('\n\n').trim();
  } else {
    const rendered = renderPromptTemplate(
      template,
      {
        audience_name: audienceName,
        audience_message: comment.text,
        detected_topics: comment.topics.join('、') || '常规咨询',
        user_context: contextText,
        product_catalog: productCatalogText,
        matched_faqs: overflowFaqText || '（已置入系统固定FAQ话术库，请直接参考）',
        knowledge_docs: '（已置入系统固定通用资料库，请直接参考）',
        recent_warmups: '',
        recent_viewer_topics: '',
        max_chars: String(maxChars),
      },
      config.promptVariables,
    );
    const prefixBlocks = [
      explainingBanner,
      announcementsBlock
        ? `【本场直播间主播/公屏最新活动口播（如与常规说明冲突以本场为准）】\n${announcementsBlock}`
        : '',
    ].filter(Boolean);
    user = prefixBlocks.length > 0 ? `${prefixBlocks.join('\n\n')}\n\n${rendered}` : rendered;
  }

  return [
    { role: 'system', content: systemParts.join('\n\n') },
    { role: 'user', content: user },
  ];
}

export function buildWarmupMessages(
  products: ProductItem[],
  faqs: FaqItem[],
  recentWarmups: string[],
  recentViewerTopics: string[],
  config: LlmConfig,
  knowledgeDocs: KnowledgeDocItem[] = [],
  options: Omit<ProductSelectionOptions, 'maxProducts'> & {
    explainingSummary?: string;
    journeyMode?: boolean;
    targetLinkNo?: string;
    versionCount?: number;
  } = {},
): ChatMessagePayload[] {
  const maxChars = Math.max(15, Math.min(200, config.maxReplyChars || 45));
  const cacheOptimized = config.promptCacheOptimized !== false;
  const smartFilter = config.smartProductFilterEnabled !== false;
  const maxProducts = Math.max(1, Math.min(20, Math.round(config.maxProductsInPrompt ?? 5)));
  const warmupCap = Math.min(8, Math.max(5, maxProducts));
  const enabledVariables = new Set<PromptVariableKey>(
    config.promptVariables && config.promptVariables.length > 0
      ? config.promptVariables
      : DEFAULT_PROMPT_VARIABLES,
  );
  const forbiddenBlock = formatForbiddenPhrasesPromptBlock(config.forbiddenPhrases);
  const explainingSummary = String(options.explainingSummary || '').trim();
  const journeyMode = Boolean(options.journeyMode);
  const versionCount = journeyMode
    ? Math.max(1, Math.min(4, Math.round(options.versionCount ?? 1)))
    : 1;
  const isMultiVersion = journeyMode && versionCount > 1;
  const targetLinkNo = String(options.targetLinkNo || '').trim();
  const targetAnchorHint = targetLinkNo ? `「${targetLinkNo}」` : '主播当前讲解的同一款商品';
  const journeyRuleBlock = journeyMode
    ? isMultiVersion
      ? [
          `【多版本连贯新买家剧本模式】请针对【商品与参数库】中的主推/热门款（优先覆盖${targetAnchorHint}），一次创作 ${versionCount} 套**人设、切入角度和措辞完全不同**的完整新买家对话剧本：`,
          '每套剧本必须由同 1 位真实新买家按 5 步连贯推进（严禁跨套重复句式，严禁同套内换链接，每条 5~16 字）：',
          '1. 进房破冰（看款/颜色/链接号）→ 2. 材质尺寸 → 3. 细节顾虑 → 4. 价格售后 → 5. 拍下收口。',
          `推荐人设分配：${BUYER_JOURNEY_PERSONAS.slice(0, versionCount).map((p) => `${p.label}(${p.key})`).join('、')}。`,
          '严格返回 JSON：{"versions": [{"title": "人设·X号", "persona": "style", "targetLinkNo": "X号", "replies": ["第1步", "第2步", "第3步", "第4步", "第5步"]}]}。',
        ].join('\n')
      : [
          `【连贯新买家剧本模式】请完整扮演**同 1 位刚进直播间的真实新买家**，围绕${targetAnchorHint}从破冰询问一直问到准备下单，按先后顺序输出 5 条前后呼应、逻辑连贯的公屏短问（严禁跳换到其他链接或重复问同一件事）：`,
          '1. 第1条（进房破冰）：刚进房问链接号/颜色/能否拉近看看；',
          '2. 第2条（材质尺寸）：接着追问该款核心材质、尺寸或结构细节；',
          '3. 第3条（细节顾虑）：提出真实使用顾虑（稳不稳/安装难度/好不好打理/刮不刮地板等）；',
          '4. 第4条（价格售后）：核算到手价/优惠券/运费险/破损包赔或发货时间；',
          '5. 第5条（拍下收口）：自然确认拍哪个规格/怎么领券下单（如「那我先拍X号奶白啦」或「X号直接拍就行吗」）。',
        ].join('\n')
    : '';
  const explainingWarmupBanner = explainingSummary
    ? journeyMode
      ? `【主播当前正在讲解】${explainingSummary}（5 条连贯提问必须始终围绕这一款展开）`
      : `【主播当前正在讲解】${explainingSummary}（请优先生成 2~3 条围绕该讲解款尺寸、材质、颜色、安装或活动的自然买家短问）`
    : '';
  const query = [explainingSummary, ...recentViewerTopics].filter(Boolean).join(' ');
  const selectedProducts = smartFilter
    ? selectRelevantProductsForComment(products, query, {
        ...options,
        maxProducts: warmupCap,
      }).selected
    : products.filter((p) => p.enabled);

  const template =
    (config.warmupUserPromptTemplate || '').trim() || DEFAULT_WARMUP_USER_PROMPT_TEMPLATE;

  const warmupMaxChars = Math.min(20, maxChars);
  if (!cacheOptimized) {
    const system = [
      config.warmupSystemPrompt || DEFAULT_WARMUP_SYSTEM_PROMPT,
      BUYER_WARMUP_PERSPECTIVE_RULE,
      journeyRuleBlock,
      `每条暖场提问严格控制在 5~${warmupMaxChars} 个汉字以内，一句只问 1 个核心点，严禁写成假广告长句。`,
      forbiddenBlock,
    ]
      .filter(Boolean)
      .join('\n\n');

    const baseWarmupUser = renderPromptTemplate(
      template,
      {
        audience_name: '',
        audience_message: '',
        detected_topics: recentViewerTopics.join('、') || '直播间常规',
        user_context: '',
        product_catalog: formatProductCatalog(selectedProducts),
        matched_faqs: formatFaqSection(faqs, query),
        knowledge_docs: formatKnowledgeDocs(knowledgeDocs, query),
        recent_warmups:
          recentWarmups.length > 0 ? recentWarmups.map((w) => `- ${w}`).join('\n') : '暂无',
        recent_viewer_topics: recentViewerTopics.length > 0 ? recentViewerTopics.join('、') : '暂无',
        max_chars: String(warmupMaxChars),
      },
      config.promptVariables,
    );
    const user = [
      explainingWarmupBanner,
      baseWarmupUser,
      journeyMode
        ? isMultiVersion
          ? `请针对主推/热门款生成 ${versionCount} 套不同人设的 5 步连贯新买家剧本（每条 5~${warmupMaxChars} 字，严禁跨套重复），只返回 JSON：{"versions": [{"title": "颜值配色控·X号", "persona": "style", "targetLinkNo": "X号", "replies": ["破冰", "材质尺寸", "细节顾虑", "价格售后", "拍下收口"]}]}。`
          : `请严格按上述 5 步连贯新买家链路输出 JSON：{"replies": ["第1步破冰", "第2步材质尺寸", "第3步细节顾虑", "第4步价格售后", "第5步拍下收口"]}（共 5 条，每条 5~${warmupMaxChars} 字，只围绕同一款商品）。`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    return [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ];
  }

  const staticDocsText = enabledVariables.has('knowledge_docs')
    ? formatStaticKnowledgeDocsBlock(knowledgeDocs, 16)
    : '';
  const staticFaqs = enabledVariables.has('matched_faqs')
    ? formatStaticFaqBlock(faqs, 40)
    : { text: '', includedIds: new Set<string>() };

  const systemParts = [
    config.warmupSystemPrompt || DEFAULT_WARMUP_SYSTEM_PROMPT,
    BUYER_WARMUP_PERSPECTIVE_RULE,
    journeyRuleBlock,
    `每条暖场提问严格控制在 5~${warmupMaxChars} 个汉字以内，一句只问 1 个核心点，严禁写成假广告长句。`,
    forbiddenBlock,
    staticDocsText ? `【店铺通用资料库（固定前缀缓存）】\n${staticDocsText}` : '',
    staticFaqs.text ? `【店铺标准FAQ话术库（固定前缀缓存）】\n${staticFaqs.text}` : '',
  ].filter(Boolean);

  const productText = formatProductCatalog(selectedProducts);
  const recentWarmupsText =
    recentWarmups.length > 0 ? recentWarmups.map((w) => `- ${w}`).join('\n') : '暂无';
  const topicsText = recentViewerTopics.length > 0 ? recentViewerTopics.join('、') : '暂无';

  let user: string;
  if (template === DEFAULT_WARMUP_USER_PROMPT_TEMPLATE) {
    const sections: string[] = [];
    if (explainingWarmupBanner) {
      sections.push(explainingWarmupBanner);
    }
    if (enabledVariables.has('product_catalog')) {
      sections.push(`【商品与参数库】\n${productText}`);
    }
    if (enabledVariables.has('recent_viewer_topics')) {
      sections.push(`【近期公屏关注话题】${topicsText}`);
    }
    if (enabledVariables.has('recent_warmups')) {
      sections.push(`【最近已使用暖场（请勿重复）】${recentWarmupsText}`);
    }
    sections.push(
      journeyMode
        ? isMultiVersion
          ? `请针对主推/热门款生成 ${versionCount} 套人设与措辞完全不同的 5 步连贯新买家剧本（每条 5~${warmupMaxChars} 字，一句只问1件事），只返回 JSON：{"versions": [{"title": "颜值配色控·X号", "persona": "style", "targetLinkNo": "X号", "replies": ["破冰", "材质尺寸", "细节顾虑", "价格售后", "拍下收口"]}]}。`
          : `请站在同 1 位真实普通新买家视角，围绕${targetAnchorHint}生成 5 条从进房到下单前后连贯的公屏提问（每条 5~${warmupMaxChars} 字，一句只问1件事，严禁换链接或写成主播/场控口吻），只返回 JSON：{"replies": ["第1步破冰", "第2步材质尺寸", "第3步细节顾虑", "第4步价格售后", "第5步拍下收口"]}。`
        : `请站在真实普通买家视角向主播提问，生成 3 条极简自然的公屏暖场短问（每条 5~${warmupMaxChars} 字，一句只问1件事，严禁写成主播/场控口吻或假广告长句），只返回 JSON：{"replies": ["短问1", "短问2", "短问3"]}。`,
    );
    user = sections.join('\n\n').trim();
  } else {
    const renderedWarmup = renderPromptTemplate(
      template,
      {
        audience_name: '',
        audience_message: '',
        detected_topics: recentViewerTopics.join('、') || '直播间常规',
        user_context: '',
        product_catalog: productText,
        matched_faqs: '（已置入系统固定FAQ话术库，请直接参考）',
        knowledge_docs: '（已置入系统固定通用资料库，请直接参考）',
        recent_warmups: recentWarmupsText,
        recent_viewer_topics: topicsText,
        max_chars: String(warmupMaxChars),
      },
      config.promptVariables,
    );
    user = [
      explainingWarmupBanner,
      renderedWarmup,
      journeyMode
        ? isMultiVersion
          ? `请针对主推/热门款生成 ${versionCount} 套不同人设的 5 步连贯新买家剧本（每条 5~${warmupMaxChars} 字，严禁跨套重复），只返回 JSON：{"versions": [{"title": "颜值配色控·X号", "persona": "style", "targetLinkNo": "X号", "replies": ["破冰", "材质尺寸", "细节顾虑", "价格售后", "拍下收口"]}]}。`
          : `请严格按上述 5 步连贯新买家链路输出 JSON：{"replies": ["第1步破冰", "第2步材质尺寸", "第3步细节顾虑", "第4步价格售后", "第5步拍下收口"]}（共 5 条，每条 5~${warmupMaxChars} 字，只围绕同一款商品）。`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  return [
    { role: 'system', content: systemParts.join('\n\n') },
    { role: 'user', content: user },
  ];
}

export function previewModeratorPrompt(
  config: LlmConfig,
  products: ProductItem[],
  faqs: FaqItem[],
  knowledgeDocs: KnowledgeDocItem[] = [],
  sampleComment: Pick<CommentItem, 'author' | 'text' | 'topics'> = {
    author: '轻奢家居粉',
    text: '2号链接香槟金80cm的材质是电镀吗？发什么快递从哪里发货？',
    topics: ['材质', '尺寸', '快递发货'],
  },
  sampleContext: UserContextTurn[] = [
    { text: '刚看到2号链接衣帽架，奶油白和香槟金哪个更耐脏？', timestamp: Date.now() - 30_000 },
  ],
): { system: string; user: string } {
  const [sysMsg, userMsg] = buildModeratorMessages(
    sampleComment,
    faqs,
    products,
    config,
    sampleContext,
    knowledgeDocs,
  );
  return {
    system: messageContentToText(sysMsg.content),
    user: messageContentToText(userMsg.content),
  };
}

export function parseDraftReplies(rawText: string, maxChars = 60, maxReplies = 3): string[] {
  const cleaned = (rawText || '').trim();
  if (!cleaned) return [];

  const limit = Math.max(1, maxReplies);
  const clip = (s: string) => (s.length > maxChars ? s.slice(0, maxChars) : s);

  const withoutFence = cleaned
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();

  // Attempt JSON extraction (strict, then trailing-comma repair)
  const jsonStart = withoutFence.indexOf('{');
  const jsonEnd = withoutFence.lastIndexOf('}');
  if (jsonStart !== -1 && jsonEnd > jsonStart) {
    const candidate = withoutFence.slice(jsonStart, jsonEnd + 1);
    for (const attempt of [candidate, candidate.replace(/,\s*([}\]])/g, '$1')]) {
      try {
        const parsed = JSON.parse(attempt);
        if (Array.isArray(parsed?.replies)) {
          const list = parsed.replies
            .map((item: unknown) => String(item ?? '').trim())
            .filter(Boolean)
            .map(clip);
          if (list.length > 0) return list.slice(0, limit);
        }
      } catch {
        // try next recovery strategy
      }
    }
  }

  // Lightweight recovery for truncated or malformed JSON containing `"replies": [...]`
  const repliesMatch = withoutFence.match(/"replies"\s*:\s*\[([\s\S]*)/i);
  if (repliesMatch) {
    const arrayBody = repliesMatch[1];
    const recovered: string[] = [];
    const strRe = /"((?:[^"\\]|\\.)*)"/g;
    let m: RegExpExecArray | null;
    while ((m = strRe.exec(arrayBody)) !== null) {
      let decoded = m[1];
      try {
        decoded = JSON.parse(`"${m[1]}"`) as string;
      } catch {
        decoded = m[1].replace(/\\"/g, '"').replace(/\\n/g, ' ').replace(/\\\\/g, '\\');
      }
      const trimmed = decoded.trim();
      if (trimmed) recovered.push(clip(trimmed));
      if (recovered.length >= limit) break;
    }
    if (recovered.length > 0) return recovered;
  }

  const lines = withoutFence
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:\d+[.)、]|[-*•])\s*/, '').trim())
    .filter((line) => {
      if (!line) return false;
      if (/^[\[\],{}]+$/.test(line)) return false;
      if (/^"?replies"?\s*:/i.test(line)) return false;
      if (line.startsWith('{') || line.startsWith('}') || line.startsWith('[') || line.startsWith(']')) {
        return false;
      }
      if (/^"[a-zA-Z0-9_]+"\s*:/.test(line)) return false;
      return true;
    })
    .map((line) => {
      let s = line.replace(/,\s*$/, '').trim();
      if (
        (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ||
        (s.startsWith("'") && s.endsWith("'") && s.length >= 2)
      ) {
        const inner = s.slice(1, -1);
        if (s.startsWith('"')) {
          try {
            s = JSON.parse(s) as string;
          } catch {
            s = inner.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
          }
        } else {
          s = inner;
        }
      }
      return s.replace(/,\s*$/, '').trim();
    })
    .filter((line) => line.length >= 2 && !/^[\[\],{}]+$/.test(line) && !/^"?replies"?\s*:/i.test(line))
    .map(clip);

  return lines.slice(0, limit);
}

const VALID_PERSONA_KEYS = new Set<BuyerJourneyPersonaKey>([
  'style',
  'size',
  'quality',
  'easy_care',
  'value',
  'urgent',
]);

export function parseBuyerJourneyVersions(
  rawText: string,
  maxChars = 24,
  maxVersions = 4,
): BuyerJourneyVersion[] {
  const cleaned = (rawText || '').trim();
  if (!cleaned) return [];

  const withoutFence = cleaned
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();

  const jsonStart = withoutFence.indexOf('{');
  const jsonEnd = withoutFence.lastIndexOf('}');
  const seed = Date.now();

  if (jsonStart !== -1 && jsonEnd > jsonStart) {
    try {
      const parsed = JSON.parse(withoutFence.slice(jsonStart, jsonEnd + 1)) as {
        versions?: Array<{
          title?: unknown;
          persona?: unknown;
          targetLinkNo?: unknown;
          replies?: unknown;
        }>;
      };
      if (Array.isArray(parsed?.versions)) {
        const out: BuyerJourneyVersion[] = [];
        parsed.versions.slice(0, Math.max(1, maxVersions)).forEach((v, vIdx) => {
          const rawReplies = Array.isArray(v?.replies)
            ? v.replies
                .map((x) => String(x ?? '').trim())
                .filter(Boolean)
                .map((s) => (s.length > maxChars ? s.slice(0, maxChars) : s))
                .slice(0, BUYER_JOURNEY_STAGES.length)
            : [];
          if (rawReplies.length === 0) return;

          const fallbackPersona = BUYER_JOURNEY_PERSONAS[vIdx % BUYER_JOURNEY_PERSONAS.length];
          const pKeyRaw = String(v?.persona || '').trim() as BuyerJourneyPersonaKey;
          const pKey = VALID_PERSONA_KEYS.has(pKeyRaw) ? pKeyRaw : fallbackPersona.key;
          const pDef =
            BUYER_JOURNEY_PERSONAS.find((p) => p.key === pKey) || fallbackPersona;
          const targetLinkNo = String(v?.targetLinkNo || '').trim() || undefined;
          const linkNumMatch = targetLinkNo?.match(/(\d+)/);
          const linkShort = linkNumMatch ? `${linkNumMatch[1]}号` : '';
          const title =
            String(v?.title || '').trim() ||
            `AI版本 ${vIdx + 1} · ${pDef.label}${targetLinkNo ? `（${targetLinkNo}）` : ''}`;

          out.push({
            id: `ai_jv_${seed}_${vIdx}`,
            title,
            shortLabel: `AI${vIdx + 1} ${pDef.shortLabel}${linkShort ? `·${linkShort}` : ''}`,
            persona: pKey,
            personaLabel: pDef.label,
            targetLinkNo,
            source: 'ai',
            steps: rawReplies.map((text, sIdx) => {
              const stageDef =
                BUYER_JOURNEY_STAGES[sIdx] ||
                BUYER_JOURNEY_STAGES[BUYER_JOURNEY_STAGES.length - 1];
              return {
                stage: stageDef.key,
                stageLabel: stageDef.label.split(' · ')[0],
                item: {
                  id: `ai_jv_${seed}_${vIdx}_${sIdx}`,
                  category: pDef.shortLabel,
                  text,
                  enabled: true,
                },
              };
            }),
          });
        });
        if (out.length > 0) return out;
      }
    } catch {
      // fall through to legacy replies fallback
    }
  }

  const singleReplies = parseDraftReplies(rawText, maxChars, 5);
  if (singleReplies.length === 0) return [];
  const pDef = BUYER_JOURNEY_PERSONAS[0];
  return [
    {
      id: `ai_jv_${seed}_0`,
      title: `AI 剧本 · ${pDef.label}`,
      shortLabel: `AI1 ${pDef.shortLabel}`,
      persona: pDef.key,
      personaLabel: pDef.label,
      source: 'ai',
      steps: singleReplies.map((text, sIdx) => {
        const stageDef =
          BUYER_JOURNEY_STAGES[sIdx] || BUYER_JOURNEY_STAGES[BUYER_JOURNEY_STAGES.length - 1];
        return {
          stage: stageDef.key,
          stageLabel: stageDef.label.split(' · ')[0],
          item: {
            id: `ai_jv_${seed}_0_${sIdx}`,
            category: stageDef.label.split(' · ')[0],
            text,
            enabled: true,
          },
        };
      }),
    },
  ];
}

export function extractCachedPromptTokens(usage: unknown): number | undefined {
  if (!usage || typeof usage !== 'object') return undefined;
  const u = usage as {
    cached_tokens?: unknown;
    prompt_cache_hit_tokens?: unknown;
    cache_read_input_tokens?: unknown;
    prompt_tokens_details?: {
      cached_tokens?: unknown;
      cache_read_tokens?: unknown;
    };
    input_tokens_details?: {
      cached_tokens?: unknown;
      cache_read_tokens?: unknown;
    };
  };
  const candidates = [
    u.prompt_tokens_details?.cached_tokens,
    u.prompt_tokens_details?.cache_read_tokens,
    u.input_tokens_details?.cached_tokens,
    u.input_tokens_details?.cache_read_tokens,
    u.prompt_cache_hit_tokens,
    u.cache_read_input_tokens,
    u.cached_tokens,
  ];
  const valid = candidates.filter(
    (v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0,
  );
  return valid.length > 0 ? Math.max(...valid) : undefined;
}

export function computePromptPrefixSignature(messages: ChatMessagePayload[]): {
  hash: string;
  tokens: number;
} {
  const sysText = (messages || [])
    .filter((m) => m.role === 'system' && typeof m.content === 'string')
    .map((m) => m.content)
    .join('\n\n')
    .trim();
  if (!sysText) return { hash: '', tokens: 0 };
  let hash = 0x811c9dc5;
  for (let i = 0; i < sysText.length; i += 1) {
    hash ^= sysText.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return {
    hash: (hash >>> 0).toString(16).padStart(8, '0').slice(0, 6),
    tokens: estimateTokenCount(sysText),
  };
}

export interface ExtractedCompletionResponse {
  content: string;
  reasoning: string;
  finishReason?: string;
  promptTokens?: number;
  cachedPromptTokens?: number;
  completionTokens?: number;
  reasoningTokens?: number;
  tokensEstimated: boolean;
}

export function extractCompletionResponse(payload: unknown): ExtractedCompletionResponse {
  const p = payload as {
    choices?: Array<{
      finish_reason?: string;
      message?: {
        content?: string | Array<{ type?: string; text?: string; thinking?: string }>;
        reasoning_content?: string;
        reasoning?: string;
      };
      text?: string;
      reasoning_content?: string;
    }>;
    usage?: {
      prompt_tokens?: number;
      prompt_tokens_details?: { cached_tokens?: number };
      prompt_cache_hit_tokens?: number;
      cache_read_input_tokens?: number;
      completion_tokens?: number;
      completion_tokens_details?: { reasoning_tokens?: number };
    };
  };

  const first = p?.choices?.[0];
  let rawContent = '';
  const reasoningParts: string[] = [];

  if (first) {
    if (typeof first.message?.reasoning_content === 'string' && first.message.reasoning_content.trim()) {
      reasoningParts.push(first.message.reasoning_content.trim());
    }
    if (typeof first.message?.reasoning === 'string' && first.message.reasoning.trim()) {
      reasoningParts.push(first.message.reasoning.trim());
    }
    if (typeof first.reasoning_content === 'string' && first.reasoning_content.trim()) {
      reasoningParts.push(first.reasoning_content.trim());
    }

    if (typeof first.message?.content === 'string') {
      rawContent = first.message.content;
    } else if (Array.isArray(first.message?.content)) {
      const textParts: string[] = [];
      for (const part of first.message.content) {
        if (part?.type === 'thinking' || typeof part?.thinking === 'string') {
          const thinkText = String(part.thinking || part.text || '').trim();
          if (thinkText) reasoningParts.push(thinkText);
        } else if (typeof part?.text === 'string') {
          textParts.push(part.text);
        }
      }
      rawContent = textParts.join('');
    } else if (typeof first.text === 'string') {
      rawContent = first.text;
    }
  }

  const { content, extractedThinking } = stripThinkTags(rawContent);
  if (extractedThinking) reasoningParts.push(extractedThinking);
  const reasoning = reasoningParts.join('\n').trim();

  const promptTokens = typeof p?.usage?.prompt_tokens === 'number' ? p.usage.prompt_tokens : undefined;
  const cachedPromptTokens = extractCachedPromptTokens(p?.usage);
  const rawCompletionTokens =
    typeof p?.usage?.completion_tokens === 'number' ? p.usage.completion_tokens : undefined;
  const reasoningTokens =
    typeof p?.usage?.completion_tokens_details?.reasoning_tokens === 'number'
      ? p.usage.completion_tokens_details.reasoning_tokens
      : reasoning
        ? estimateTokenCount(reasoning)
        : undefined;

  const estimatedCompletion =
    rawCompletionTokens !== undefined
      ? rawCompletionTokens
      : estimateTokenCount([content, reasoning].filter(Boolean).join('\n'));

  return {
    content,
    reasoning,
    finishReason: first?.finish_reason,
    promptTokens,
    cachedPromptTokens,
    completionTokens: estimatedCompletion > 0 ? estimatedCompletion : 0,
    reasoningTokens,
    tokensEstimated: rawCompletionTokens === undefined,
  };
}

export function parseOpenAiCompletionContent(payload: unknown): string {
  return extractCompletionResponse(payload).content;
}

export interface ParsedSseResult extends ExtractedCompletionResponse {
  streamed: boolean;
  ttftMs?: number;
  latencyMs: number;
  tokensPerSec: number;
  rawError?: string;
}

export async function parseSseStream(response: Response, startedAt: number): Promise<ParsedSseResult> {
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('text/event-stream') || !response.body) {
    const rawText = await response.text();
    const latencyMs = Math.max(1, Date.now() - startedAt);
    let parsedJson: unknown = {};
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      const stripped = stripThinkTags(rawText);
      const completionTokens = estimateTokenCount(rawText);
      return {
        content: stripped.content,
        reasoning: stripped.extractedThinking,
        completionTokens,
        tokensEstimated: true,
        streamed: false,
        ttftMs: stripped.content ? latencyMs : undefined,
        latencyMs,
        tokensPerSec: completionTokens > 0 ? Number((completionTokens / Math.max(0.05, latencyMs / 1000)).toFixed(1)) : 0,
      };
    }

    const extracted = extractCompletionResponse(parsedJson);
    const completionTokens = extracted.completionTokens ?? 0;
    const rawError =
      typeof (parsedJson as { error?: { message?: string } })?.error?.message === 'string'
        ? (parsedJson as { error?: { message?: string } }).error!.message
        : undefined;
    return {
      ...extracted,
      streamed: false,
      ttftMs: extracted.content ? latencyMs : undefined,
      latencyMs,
      tokensPerSec: completionTokens > 0 ? Number((completionTokens / Math.max(0.05, latencyMs / 1000)).toFixed(1)) : 0,
      ...(rawError ? { rawError } : {}),
    };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let rawContent = '';
  let rawReasoning = '';
  let ttftMs: number | undefined;
  let finishReason: string | undefined;
  let promptTokens: number | undefined;
  let cachedPromptTokens: number | undefined;
  let usageCompletionTokens: number | undefined;
  let usageReasoningTokens: number | undefined;
  let streamError: string | undefined;

  const consumeLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.startsWith('data:')) return;
    const dataStr = trimmed.slice(5).trim();
    if (!dataStr || dataStr === '[DONE]') return;

    let chunk: {
      error?: { message?: string };
      choices?: Array<{
        finish_reason?: string;
        delta?: {
          content?: string;
          text?: string;
          reasoning_content?: string;
          reasoning?: string;
        };
        message?: {
          content?: string;
          reasoning_content?: string;
        };
      }>;
      usage?: {
        prompt_tokens?: number;
        prompt_tokens_details?: { cached_tokens?: number };
        prompt_cache_hit_tokens?: number;
        cache_read_input_tokens?: number;
        completion_tokens?: number;
        completion_tokens_details?: { reasoning_tokens?: number };
      };
    };
    try {
      chunk = JSON.parse(dataStr);
    } catch {
      return;
    }

    if (chunk.error?.message) {
      streamError = chunk.error.message;
    }

    if (chunk.usage) {
      if (typeof chunk.usage.prompt_tokens === 'number') promptTokens = chunk.usage.prompt_tokens;
      const chunkCached = extractCachedPromptTokens(chunk.usage);
      if (chunkCached !== undefined) {
        cachedPromptTokens =
          cachedPromptTokens === undefined ? chunkCached : Math.max(cachedPromptTokens, chunkCached);
      }
      if (typeof chunk.usage.completion_tokens === 'number') {
        usageCompletionTokens = chunk.usage.completion_tokens;
      }
      if (typeof chunk.usage.completion_tokens_details?.reasoning_tokens === 'number') {
        usageReasoningTokens = chunk.usage.completion_tokens_details.reasoning_tokens;
      }
    }

    const first = chunk.choices?.[0];
    if (!first) return;
    if (first.finish_reason) finishReason = first.finish_reason;

    const deltaContent =
      first.delta?.content ?? first.delta?.text ?? first.message?.content ?? '';
    const deltaReasoning =
      first.delta?.reasoning_content ?? first.delta?.reasoning ?? first.message?.reasoning_content ?? '';

    if (deltaReasoning) {
      rawReasoning += deltaReasoning;
    }
    if (deltaContent) {
      if (ttftMs === undefined) {
        ttftMs = Math.max(1, Date.now() - startedAt);
      }
      rawContent += deltaContent;
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      consumeLine(line);
    }
  }
  if (buffer.trim()) {
    consumeLine(buffer);
  }

  const latencyMs = Math.max(1, Date.now() - startedAt);
  const { content, extractedThinking } = stripThinkTags(rawContent);
  const reasoning = [rawReasoning.trim(), extractedThinking].filter(Boolean).join('\n').trim();
  const completionTokens =
    usageCompletionTokens !== undefined
      ? usageCompletionTokens
      : estimateTokenCount([content, reasoning].filter(Boolean).join('\n'));
  const reasoningTokens =
    usageReasoningTokens !== undefined
      ? usageReasoningTokens
      : reasoning
        ? estimateTokenCount(reasoning)
        : undefined;

  return {
    content,
    reasoning,
    finishReason,
    promptTokens,
    cachedPromptTokens,
    completionTokens,
    reasoningTokens,
    tokensEstimated: usageCompletionTokens === undefined,
    streamed: true,
    ttftMs,
    latencyMs,
    tokensPerSec:
      completionTokens > 0
        ? Number((completionTokens / Math.max(0.05, latencyMs / 1000)).toFixed(1))
        : 0,
    rawError: streamError,
  };
}

export function formatEmptyCompletionDiagnostic(
  extracted: Pick<ExtractedCompletionResponse, 'reasoning' | 'finishReason'>,
  thinkingEnabled: boolean,
): string {
  if (extracted.reasoning) {
    return `模型开启了深度思考并将输出预算耗尽在思考过程（finish_reason=${extracted.finishReason || 'length'}），导致正式回复为空；建议关闭「深度思考」或调大最大输出 Token。`;
  }
  if (thinkingEnabled) {
    return '接口返回 HTTP 200 但正文为空，可能是模型仍在深度思考或网关拦截，建议关闭「深度思考」或增大 max_tokens 重试。';
  }
  return '接口返回 HTTP 200 但正文为空，建议检查模型名称是否与目标平台匹配，或调大 max_tokens 后重试。';
}

export function summarizeLlmMetrics(logs: LlmLogEntry[]): LlmMetricsSummary {
  const totalRequests = logs.length;
  const successes = logs.filter((l) => l.ok);
  const successCount = successes.length;
  const errorCount = totalRequests - successCount;
  const successRate = totalRequests > 0 ? Math.round((successCount / totalRequests) * 100) : 0;

  const avgLatencyMs =
    successCount > 0
      ? Math.round(successes.reduce((sum, l) => sum + (l.latencyMs || 0), 0) / successCount)
      : 0;

  const withTtft = successes.filter((l) => typeof l.ttftMs === 'number' && l.ttftMs > 0);
  const avgTtftMs =
    withTtft.length > 0
      ? Math.round(withTtft.reduce((sum, l) => sum + (l.ttftMs || 0), 0) / withTtft.length)
      : 0;

  const withSpeed = successes.filter((l) => typeof l.tokensPerSec === 'number' && l.tokensPerSec > 0);
  const avgTokensPerSec =
    withSpeed.length > 0
      ? Number(
          (
            withSpeed.reduce((sum, l) => sum + (l.tokensPerSec || 0), 0) / withSpeed.length
          ).toFixed(1),
        )
      : 0;

  const totalCompletionTokens = logs.reduce((sum, l) => sum + (l.completionTokens || 0), 0);
  const totalPromptTokens = logs.reduce((sum, l) => sum + (l.promptTokens || 0), 0);
  const totalCachedPromptTokens = logs.reduce(
    (sum, l) => sum + Math.min(l.promptTokens || 0, l.cachedPromptTokens || 0),
    0,
  );
  const logsWithPrompt = logs.filter((l) => typeof l.promptTokens === 'number' && l.promptTokens > 0);
  const sumPrompt = logsWithPrompt.reduce((sum, l) => sum + (l.promptTokens || 0), 0);
  const sumCached = logsWithPrompt.reduce(
    (sum, l) => sum + Math.min(l.promptTokens || 0, l.cachedPromptTokens || 0),
    0,
  );
  const cacheHitRatePct = sumPrompt > 0 ? Math.round((sumCached / sumPrompt) * 100) : 0;
  const latestSuccess = [...logs].reverse().find((l) => l.ok);

  return {
    totalRequests,
    successCount,
    errorCount,
    successRate,
    avgLatencyMs,
    avgTtftMs,
    avgTokensPerSec,
    totalCompletionTokens,
    totalPromptTokens,
    totalCachedPromptTokens,
    cacheHitRatePct,
    lastTtftMs: latestSuccess?.ttftMs,
    lastTokensPerSec: latestSuccess?.tokensPerSec,
    lastLatencyMs: latestSuccess?.latencyMs,
  };
}
