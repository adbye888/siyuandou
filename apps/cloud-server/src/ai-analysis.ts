import {
  aggregateTopicInsights,
  buildLlmAttemptPlan,
  collectAllStoreWarmupTexts,
  collectAllWarmupAccountNicknames,
  detectHostVoiceWarmupReason,
  extractAnchorReplySamples,
  extractContextualQaExchanges,
  findForbiddenPhraseHits,
  formatForbiddenPhrasesPromptBlock,
  formatKnowledgeDocs,
  formatProductCatalog,
  generateId,
  normalizeForbiddenPhrases,
  type AiAnalysisScope,
  type AiFaqSuggestion,
  type AiPainPoint,
  type AiReplySuggestion,
  type AiWarmupSuggestion,
  type AnchorReplySample,
  type AssistantStateBundle,
  type CloudAiAnalysisResult,
  type CloudQuestionInsight,
  type CloudTopicRecord,
  type CloudTopicInsights,
  type ContextualQaExchange,
} from '@douyin-assistant/shared';
import { executeCloudChatCompletion, sleep } from './llm-executor.js';

function cleanString(value: unknown, max = 500): string {
  return String(value ?? '').trim().slice(0, max);
}

function cleanStringArray(value: unknown, maxItems = 8, maxChars = 60): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((v) => cleanString(v, maxChars))
    .filter(Boolean)
    .slice(0, maxItems);
}

function sanitizeJsonCandidate(candidate: string): string {
  // Strip trailing commas before } or ] and escape unescaped literal newlines inside strings
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < candidate.length; i += 1) {
    const ch = candidate[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === '\\') {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else if (ch === '\n') {
        out += '\\n';
      } else if (ch === '\r') {
        out += '\\r';
      } else if (ch === '\t') {
        out += '\\t';
      } else {
        out += ch;
      }
    } else {
      if (ch === '"') inString = true;
      out += ch;
    }
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}

export function parseAnalysisJson(rawText: string): Record<string, unknown> | null {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  const candidate = cleaned.slice(start, end + 1);
  try {
    const parsed = JSON.parse(candidate);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    try {
      const repaired = JSON.parse(sanitizeJsonCandidate(candidate));
      return repaired && typeof repaired === 'object' && !Array.isArray(repaired)
        ? (repaired as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
}

function formatQuestionList(items: CloudQuestionInsight[], limit = 24): string {
  if (items.length === 0) return '（暂无同步到的观众提问）';
  return items
    .slice(0, limit)
    .map(
      (item, idx) =>
        `${idx + 1}. ${item.text}（出现${item.count}次，未命中FAQ ${item.unmatchedCount}次，话题：${item.topics.join('/') || '未分类'}）`,
    )
    .join('\n');
}

function formatContextualExchanges(
  items: ContextualQaExchange[],
  validFaqQuestions?: Set<string>,
): string {
  if (items.length === 0) return '（暂无带上下文追问或真实回复的对话样本）';
  return items
    .map((item, idx) => {
      const lines = [`${idx + 1}. [${item.storeName}] 买家问：${item.questionText}`];
      if (item.priorContext.length > 0) {
        lines.push(`   前置追问：${item.priorContext.join(' -> ')}`);
      }
      if (item.followUpContext.length > 0) {
        lines.push(`   后续追问：${item.followUpContext.join(' -> ')}`);
      }
      if (item.operatorReply) {
        lines.push(`   中控已答：${item.operatorReply}`);
      }
      if (item.anchorReplies.length > 0) {
        lines.push(`   主播/店铺回复：${item.anchorReplies.join(' | ')}`);
      }
      if (
        item.matchedFaqQuestion &&
        (!validFaqQuestions || validFaqQuestions.has(item.matchedFaqQuestion.trim()))
      ) {
        lines.push(`   当前命中FAQ：${item.matchedFaqQuestion}`);
      }
      return lines.join('\n');
    })
    .join('\n');
}

function formatAnchorReplySamples(items: AnchorReplySample[]): string {
  if (items.length === 0) return '（暂无同步到的主播/店铺回复口径）';
  return items
    .map(
      (item, idx) =>
        `${idx + 1}. [${item.storeName}]${item.isDirectMention ? '[定向答复]' : ''} ${item.text}（出现${item.count}次）`,
    )
    .join('\n');
}

export function buildScriptAnalysisPrompt(options: {
  records: CloudTopicRecord[];
  state: AssistantStateBundle;
  scope: AiAnalysisScope;
  storeId?: string;
}): {
  insights: CloudTopicInsights;
  messages: Array<{ role: 'system' | 'user'; content: string }>;
} {
  const { state, scope } = options;
  const warmupCtx = {
    warmupNicknames: collectAllWarmupAccountNicknames(state),
    warmupTexts: collectAllStoreWarmupTexts(state),
  };
  const insights = aggregateTopicInsights(options.records, warmupCtx);
  const cleanRecords = options.records.filter(
    (rec) => !rec.isWarmupAccount && rec.messageKind !== 'warmup_account',
  );
  const contextualExchanges = extractContextualQaExchanges(cleanRecords, 18, warmupCtx);
  const anchorSamples = extractAnchorReplySamples(cleanRecords, 15, warmupCtx);
  const activeStore = options.storeId
    ? state.stores.find((s) => s.id === options.storeId)
    : state.stores.find((s) => s.id === state.activeStoreId);
  const validFaqQuestions = new Set(
    state.faqs.map((f) => f.question.trim()).filter(Boolean),
  );
  const contextualBlock = formatContextualExchanges(contextualExchanges, validFaqQuestions);
  const faqText = state.faqs
    .slice(0, 35)
    .map(
      (f) =>
        `- ${f.id} | [${f.category}] Q: ${f.question} | 关键词: ${f.keywords.join('/')} | A: ${f.answer}`,
    )
    .join('\n');
  const warmupText = state.warmups
    .slice(0, 35)
    .map((w) => `- ${w.id} | [${w.category}] ${w.text}`)
    .join('\n');
  const scriptText = state.scripts
    .slice(0, 24)
    .map((s) => `- ${s.id} | [${s.category}] ${s.title}: ${s.content}`)
    .join('\n');
  const forbiddenPhrases = normalizeForbiddenPhrases(state.llmConfig.forbiddenPhrases);
  const forbiddenBlock = formatForbiddenPhrasesPromptBlock(forbiddenPhrases);

  const system = [
    '你是抖音直播间话术运营分析专家，擅长根据真实观众提问与上下文追问、管理员/中控已答话术、主播/店铺公屏回复口径、FAQ、快捷话术与暖场话术，发现高客单商品直播中的转化阻碍并给出可落地的话术优化。',
    '请特别关注【买家上下文对话与管理员/店铺真实回复样本】与【主播/店铺近期公屏高频口径参考】：结合买家的前置与后续追问理解真实需求（如指代哪号链接、颜色、尺寸或价格），把主播/管理员行之有效的回复沉淀为标准 FAQ，把口语冗长、不够清晰或有遗漏的回复优化为可直接发送的高转化话术放入 improvedReplies。',
    '必须只依据输入中的事实（含商品资料、知识库、主播/店铺明确给出的活动口径），不得擅自编造未提及的参数、底价或物流承诺；资料没写的，应建议话术引导观众看详情页或主播实拍，而不是自行承诺。',
    '【严格区分发言人视角（极重要）】',
    '1. suggestedFaqs[].answer 与 improvedReplies[].improvedAnswer：是【官方场控/客服】回复买家的话术（可用「亲」，<= 45 字）。',
    '2. suggestedWarmups[].text：是【暖场小号假装真实普通买家】发到公屏向主播提问的极简短问（严格 5~16 字），一句只问 1 个核心痛点！',
    '   - 必须像真实买家打字：如「纯实木的吗」「镜子能转吗」「1.4最低多少」「包安装吗」「多久发货」「看看白色实拍」「矮柜在几号」「有运费险吗」',
    '   - 严禁写成 20~40 字的假广告长句（如「主播能近景对比……再演示……吗」），也绝对禁止「家人们」「亲，」「扣“xx”」「报城市/楼层」「主播马上报号」「主播帮你」「咱家」「点击小黄车」等主播或客服口吻。',
    forbiddenBlock,
    '输出必须是严格合法的 JSON 对象，不要 Markdown 代码块，不要解释；JSON 字符串内禁止出现未转义的双引号或直接换行符。',
    'JSON 结构：',
    '{"summary":"总体结论","buyerPainPoints":[{"topic":"痛点主题","insight":"买家真实顾虑","evidence":["证据1"]}],"suggestedFaqs":[{"category":"分类","question":"建议FAQ问题","keywords":["词1","词2"],"answer":"可直接使用的话术","reason":"为什么这样改"}],"suggestedWarmups":[{"category":"暖场分组","text":"以真实普通买家第一人称口吻向主播提问的公屏弹幕（严禁写成主播/场控让观众扣字或报信息的口播话术）","reason":"为什么能带动主播接话与互动"}],"improvedReplies":[{"faqId":"可对应已有FAQ id，没有则留空","question":"对应问题","originalAnswer":"原有话术","improvedAnswer":"优化后话术","reason":"优化理由"}]}',
    scope === 'faqs'
      ? '本次重点是 FAQ 与答疑话术改进；暖场建议可少量输出。'
      : scope === 'warmups'
        ? '本次重点是暖场提问与冷场互动话术改进；FAQ 建议可少量输出。'
        : '本次同时输出 FAQ、答疑和暖场优化建议。',
  ]
    .filter(Boolean)
    .join('\n');

  const user = [
    `【当前分析目标店铺】${activeStore?.name || '全部店铺'}（仅围绕该店铺自身商品参数库与主播公屏口径分析，严禁混入其他店铺材质或历史已废弃FAQ）`,
    `【观众数据概况】总弹幕 ${insights.totalMessages} 条，正常买家弹幕 ${insights.normalBuyerMessageCount} 条，正常问题 ${insights.totalQuestions} 条，福袋/刷屏 ${insights.luckyBagSpamCount} 条（已从问题分析中排除），正常非提问互动 ${insights.normalChatCount} 条，FAQ命中率 ${Math.round(insights.faqHitRate * 100)}%，未命中问题 ${insights.unmatchedQuestionCount} 条。`,
    ...(forbiddenPhrases.length > 0
      ? [
          '',
          '【严禁承诺与禁用词清单（生成的所有 FAQ、暖场与优化话术绝对不得包含以下词句）】',
          ...forbiddenPhrases.map((p, idx) => `${idx + 1}. ${p}`),
        ]
      : []),
    `【高频话题】${insights.topTopics
      .slice(0, 15)
      .map((t) => `${t.topic}(${t.count})`)
      .join('、') || '暂无'}`,
    '',
    '【观众高频问题（优先分析）】',
    formatQuestionList(insights.topQuestions),
    '',
    '【未命中FAQ的问题（重点补充）】',
    formatQuestionList(insights.unmatchedQuestions, 18),
    '',
    '【买家上下文对话与管理员/店铺真实回复样本（重点结合优化）】',
    contextualBlock,
    '',
    '【主播/店铺近期公屏高频口径参考】',
    formatAnchorReplySamples(anchorSamples),
    '',
    '【当前FAQ库】',
    faqText || '（暂无FAQ）',
    '',
    '【当前暖场话术库】',
    warmupText || '（暂无暖场话术）',
    '',
    '【当前快捷话术】',
    scriptText || '（暂无快捷话术）',
    '',
    '【商品参数库】',
    formatProductCatalog(state.products),
    '',
    '【资料库补充】',
    formatKnowledgeDocs(state.knowledgeDocs),
    '',
    '请输出 3-4 个买家痛点、3-5 条建议FAQ、3-5 条暖场问题、2-4 条现有话术优化；summary 不超过 120 字；每条 FAQ/优化 answer 不超过 45 字（官方答疑口吻）；每条暖场提问严格 5~16 字极简口语短问、一句只问 1 个核心点、以真实买家口吻发问（严禁写成主播/场控反问观众或引导扣字，也严禁长篇假广告句），reason 不超过 30 字。',
  ].join('\n');

  return {
    insights,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
  };
}

function normalizeAnalysisPayload(
  parsed: Record<string, unknown>,
  base: {
    createdBy: string;
    scope: AiAnalysisScope;
    startDate?: string;
    endDate?: string;
    storeId?: string;
    model: string;
    insights: CloudTopicInsights;
    forbiddenPhrases?: string[];
  },
): CloudAiAnalysisResult {
  const forbidden = normalizeForbiddenPhrases(base.forbiddenPhrases);
  let blockedCount = 0;
  let blockedHostWarmupCount = 0;

  const painPoints: AiPainPoint[] = Array.isArray(parsed.buyerPainPoints)
    ? parsed.buyerPainPoints
        .slice(0, 8)
        .map((item) => {
          const raw = item as Record<string, unknown>;
          return {
            topic: cleanString(raw.topic, 40) || '未命名痛点',
            insight: cleanString(raw.insight, 400),
            evidence: cleanStringArray(raw.evidence, 5, 120),
          };
        })
        .filter((item) => item.insight)
    : [];

  const suggestedFaqs: AiFaqSuggestion[] = Array.isArray(parsed.suggestedFaqs)
    ? parsed.suggestedFaqs
        .slice(0, 10)
        .map((item) => {
          const raw = item as Record<string, unknown>;
          return {
            id: generateId('ai_faq'),
            category: cleanString(raw.category, 30) || 'AI优化建议',
            question: cleanString(raw.question, 180),
            keywords: cleanStringArray(raw.keywords, 10, 30),
            answer: cleanString(raw.answer, 360),
            reason: cleanString(raw.reason, 240),
          };
        })
        .filter((item) => {
          if (!item.question || !item.answer) return false;
          if (forbidden.length > 0 && findForbiddenPhraseHits(item.answer, forbidden).length > 0) {
            blockedCount += 1;
            return false;
          }
          return true;
        })
    : [];

  const suggestedWarmups: AiWarmupSuggestion[] = Array.isArray(parsed.suggestedWarmups)
    ? parsed.suggestedWarmups
        .slice(0, 10)
        .map((item) => {
          const raw = item as Record<string, unknown>;
          return {
            id: generateId('ai_warmup'),
            category: cleanString(raw.category, 30) || 'AI暖场优化',
            text: cleanString(raw.text, 220),
            reason: cleanString(raw.reason, 240),
          };
        })
        .filter((item) => {
          if (!item.text) return false;
          if (forbidden.length > 0 && findForbiddenPhraseHits(item.text, forbidden).length > 0) {
            blockedCount += 1;
            return false;
          }
          if (detectHostVoiceWarmupReason(item.text)) {
            blockedHostWarmupCount += 1;
            return false;
          }
          return true;
        })
    : [];

  const improvedReplies: AiReplySuggestion[] = Array.isArray(parsed.improvedReplies)
    ? parsed.improvedReplies
        .slice(0, 10)
        .map((item) => {
          const raw = item as Record<string, unknown>;
          return {
            id: generateId('ai_reply'),
            faqId: cleanString(raw.faqId, 80) || undefined,
            question: cleanString(raw.question, 180),
            originalAnswer: cleanString(raw.originalAnswer, 360) || undefined,
            improvedAnswer: cleanString(raw.improvedAnswer, 360),
            reason: cleanString(raw.reason, 240),
          };
        })
        .filter((item) => {
          if (!item.improvedAnswer) return false;
          if (
            forbidden.length > 0 &&
            findForbiddenPhraseHits(item.improvedAnswer, forbidden).length > 0
          ) {
            blockedCount += 1;
            return false;
          }
          return true;
        })
    : [];

  const baseSummary = cleanString(parsed.summary, 700) || '已完成话术与问题分析。';
  const summaryNotes: string[] = [];
  if (blockedCount > 0) {
    summaryNotes.push(`已按禁用词红线自动拦截 ${blockedCount} 条违规建议`);
  }
  if (blockedHostWarmupCount > 0) {
    summaryNotes.push(`已自动剔除 ${blockedHostWarmupCount} 条主播/场控口吻的暖场建议`);
  }
  const summary =
    summaryNotes.length > 0 ? `${baseSummary}（${summaryNotes.join('；')}）` : baseSummary;

  return {
    id: generateId('analysis'),
    createdAt: Date.now(),
    createdBy: base.createdBy,
    model: base.model,
    scope: base.scope,
    startDate: base.startDate,
    endDate: base.endDate,
    storeId: base.storeId,
    sourceRecordCount: base.insights.totalMessages,
    sourceQuestionCount: base.insights.totalQuestions,
    summary,
    buyerPainPoints: painPoints,
    suggestedFaqs,
    suggestedWarmups,
    improvedReplies,
  };
}

export async function analyzeScriptsWithLlm(options: {
  records: CloudTopicRecord[];
  state: AssistantStateBundle;
  scope: AiAnalysisScope;
  createdBy: string;
  startDate?: string;
  endDate?: string;
  storeId?: string;
  onProgress?: (progress: number, stage: string) => void;
}): Promise<CloudAiAnalysisResult> {
  const { state } = options;
  const config = state.llmConfig;
  const rawPlan = buildLlmAttemptPlan(config, state.llmProfiles);
  const channelCounts: Record<'primary' | 'fallback', number> = { primary: 0, fallback: 0 };
  const attempts = rawPlan.attempts.filter((item) => {
    const valid =
      Boolean(item.config.baseUrl.trim()) &&
      Boolean(item.config.model.trim()) &&
      Boolean(item.config.apiKey.trim());
    if (!valid) return false;
    if (channelCounts[item.channel] >= 2) return false;
    channelCounts[item.channel] += 1;
    return true;
  });
  if (attempts.length === 0) {
    throw new Error('团队 AI 接口尚未配置 API Key，请先到“远程配置与提示词下发”填写并保存');
  }
  const { insights, messages } = buildScriptAnalysisPrompt({
    records: options.records,
    state,
    scope: options.scope,
    storeId: options.storeId,
  });
  let currentProgress = 25;
  const emitProgress = (progress: number, stage: string) => {
    currentProgress = Math.max(currentProgress, Math.min(99, Math.round(progress)));
    options.onProgress?.(currentProgress, stage);
  };
  emitProgress(25, '已汇总正常买家问题，准备调用模型');

  let lastError = 'AI 分析失败';
  const retryDelayMs = Math.min(2000, Math.max(0, rawPlan.retryDelayMs));

  for (let index = 0; index < attempts.length; index += 1) {
    const item = attempts[index];
    const channelLabel = item.channel === 'fallback' ? '兜底通道' : '默认通道';
    emitProgress(
      30 + Math.round((index / Math.max(1, attempts.length)) * 55),
      `正在调用${channelLabel}（${item.config.model} · 第 ${index + 1}/${attempts.length} 次）`,
    );
    const analysisConfig = {
      ...item.config,
      thinkingEnabled: false,
      maxTokens: Math.min(4096, Math.max(3200, Number(item.config.maxTokens) || 3200)),
    };
    const result = await executeCloudChatCompletion({
      kind: 'draft',
      config: analysisConfig,
      messages,
      timeoutMs: 60_000,
    });
    if (result.ok) {
      const parsed = parseAnalysisJson(result.rawText);
      if (parsed) {
        emitProgress(94, '模型已返回结果，正在整理优化建议');
        return normalizeAnalysisPayload(parsed, {
          createdBy: options.createdBy,
          scope: options.scope,
          startDate: options.startDate,
          endDate: options.endDate,
          storeId: options.storeId,
          model: item.config.model,
          insights,
          forbiddenPhrases: state.llmConfig.forbiddenPhrases,
        });
      }
      lastError =
        result.finishReason === 'length'
          ? `模型输出达到长度上限被截断（${result.rawText.length}字），无法解析完整 JSON`
          : `模型未返回可解析的 JSON（${result.rawText.slice(0, 60).replace(/\s+/g, ' ')}）`;
    } else {
      lastError = result.error || `HTTP ${result.status}`;
    }

    const nonRetryableStatus =
      result.status === 400 ||
      result.status === 401 ||
      result.status === 403 ||
      result.status === 404 ||
      result.status === 422;
    if (nonRetryableStatus) {
      while (
        index + 1 < attempts.length &&
        attempts[index + 1].channel === item.channel
      ) {
        index += 1;
      }
    }

    if (index < attempts.length - 1) {
      const nextChannel = attempts[index + 1];
      const nextLabel = nextChannel.channel === 'fallback' ? '兜底通道' : '默认通道';
      emitProgress(
        currentProgress,
        `${channelLabel}（${item.config.model}）失败：${lastError.slice(0, 80)}，准备切换/重试${nextLabel}`,
      );
      if (retryDelayMs > 0) {
        await sleep(retryDelayMs);
      }
    }
  }
  throw new Error(`AI 分析失败：${lastError}`);
}
