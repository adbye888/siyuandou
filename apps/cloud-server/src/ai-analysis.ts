import {
  buildLlmAttemptPlan,
  formatKnowledgeDocs,
  formatProductCatalog,
  generateId,
  type AiAnalysisScope,
  type AiFaqSuggestion,
  type AiPainPoint,
  type AiReplySuggestion,
  type AiWarmupSuggestion,
  type AssistantStateBundle,
  type CloudAiAnalysisResult,
  type CloudQuestionInsight,
  type CloudTopicRecord,
  type CloudTopicInsights,
} from '@douyin-assistant/shared';
import { aggregateTopicInsights } from '@douyin-assistant/shared';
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

function extractJsonObject(rawText: string): Record<string, unknown> | null {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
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

export function buildScriptAnalysisPrompt(options: {
  records: CloudTopicRecord[];
  state: AssistantStateBundle;
  scope: AiAnalysisScope;
}): {
  insights: CloudTopicInsights;
  messages: Array<{ role: 'system' | 'user'; content: string }>;
} {
  const insights = aggregateTopicInsights(options.records);
  const { state, scope } = options;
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

  const system = [
    '你是抖音直播间话术运营分析专家，擅长根据真实观众提问、FAQ、快捷话术与暖场话术，发现高客单商品直播中的转化阻碍并给出可落地的话术优化。',
    '必须只依据输入中的事实，不得编造商品参数、价格、物流承诺；资料没写的，应建议话术引导观众看详情页或主播实拍，而不是自行承诺。',
    '输出必须是严格 JSON 对象，不要 Markdown 代码块，不要解释。',
    'JSON 结构：',
    '{"summary":"总体结论","buyerPainPoints":[{"topic":"痛点主题","insight":"买家真实顾虑","evidence":["证据1"]}],"suggestedFaqs":[{"category":"分类","question":"建议FAQ问题","keywords":["词1","词2"],"answer":"可直接使用的话术","reason":"为什么这样改"}],"suggestedWarmups":[{"category":"暖场分组","text":"可直接用于公屏的暖场问题","reason":"为什么能带动互动"}],"improvedReplies":[{"faqId":"可对应已有FAQ id，没有则留空","question":"对应问题","originalAnswer":"原有话术","improvedAnswer":"优化后话术","reason":"优化理由"}]}',
    scope === 'faqs'
      ? '本次重点是 FAQ 与答疑话术改进；暖场建议可少量输出。'
      : scope === 'warmups'
        ? '本次重点是暖场提问与冷场互动话术改进；FAQ 建议可少量输出。'
        : '本次同时输出 FAQ、答疑和暖场优化建议。',
  ].join('\n');

  const user = [
    `【观众数据概况】总弹幕 ${insights.totalMessages} 条，正常买家弹幕 ${insights.normalBuyerMessageCount} 条，正常问题 ${insights.totalQuestions} 条，福袋/刷屏 ${insights.luckyBagSpamCount} 条（已从问题分析中排除），正常非提问互动 ${insights.normalChatCount} 条，FAQ命中率 ${Math.round(insights.faqHitRate * 100)}%，未命中问题 ${insights.unmatchedQuestionCount} 条。`,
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
    '请输出 3-5 个买家痛点、3-6 条建议FAQ、3-6 条暖场问题、2-5 条现有话术优化。每条都要有明确理由，语言保持直播间可直接口播的风格。',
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
  },
): CloudAiAnalysisResult {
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
        .filter((item) => item.question && item.answer)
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
        .filter((item) => item.text)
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
        .filter((item) => item.improvedAnswer)
    : [];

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
    summary: cleanString(parsed.summary, 700) || '已完成话术与问题分析。',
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
  const plan = buildLlmAttemptPlan(config, state.llmProfiles);
  if (
    !plan.attempts.some(
      (item) =>
        item.config.baseUrl.trim() &&
        item.config.model.trim() &&
        item.config.apiKey.trim(),
    )
  ) {
    throw new Error('团队 AI 接口尚未配置 API Key，请先到“远程配置与提示词下发”填写并保存');
  }
  const { insights, messages } = buildScriptAnalysisPrompt({
    records: options.records,
    state,
    scope: options.scope,
  });
  options.onProgress?.(25, '已汇总正常买家问题，准备调用模型');

  let lastError = 'AI 分析失败';
  for (let index = 0; index < plan.attempts.length; index += 1) {
    const item = plan.attempts[index];
    const channelLabel = item.channel === 'fallback' ? '兜底通道' : '默认通道';
    options.onProgress?.(
      35 + Math.round((index / Math.max(1, plan.attempts.length)) * 45),
      `正在调用${channelLabel}（第 ${index + 1}/${plan.attempts.length} 次）`,
    );
    const analysisConfig = {
      ...item.config,
      thinkingEnabled: false,
      maxTokens: Math.max(1600, Number(item.config.maxTokens) || 1600),
    };
    const result = await executeCloudChatCompletion({
      kind: 'draft',
      config: analysisConfig,
      messages,
      timeoutMs: 70_000,
    });
    if (result.ok) {
      const parsed = extractJsonObject(result.rawText);
      if (parsed) {
        options.onProgress?.(92, '模型已返回结果，正在整理优化建议');
        return normalizeAnalysisPayload(parsed, {
          createdBy: options.createdBy,
          scope: options.scope,
          startDate: options.startDate,
          endDate: options.endDate,
          storeId: options.storeId,
          model: item.config.model,
          insights,
        });
      }
      lastError = 'AI 未返回可解析的分析 JSON';
    } else {
      lastError = result.error || `HTTP ${result.status}`;
    }
    if (index < plan.attempts.length - 1 && plan.retryDelayMs > 0) {
      options.onProgress?.(
        30,
        `${channelLabel}请求失败，${Math.max(1, Math.round(plan.retryDelayMs / 1000))} 秒后重试`,
      );
      await sleep(plan.retryDelayMs);
    }
  }
  throw new Error(`AI 分析失败：${lastError}`);
}
