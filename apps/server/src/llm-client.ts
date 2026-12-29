import {
  buildChatCompletionBody,
  buildChatCompletionUrl,
  buildLlmAttemptPlan,
  buildLlmHeaders,
  buildModeratorMessages,
  buildWarmupMessages,
  filterRepliesByForbiddenPhrases,
  filterWarmupsByBuyerPerspective,
  formatEmptyCompletionDiagnostic,
  generateId,
  parseBuyerJourneyVersions,
  parseDraftReplies,
  parseSseStream,
  type ChatMessagePayload,
  type CommentItem,
  type FaqItem,
  type KnowledgeDocItem,
  type LlmConfig,
  type LlmDraftResult,
  type LlmLogEntry,
  type LlmProfile,
  type LlmTestResult,
  type ProductItem,
  type ProductSelectionOptions,
  type UserContextTurn,
} from '@douyin-assistant/shared';

export class NodeLlmClient {
  private logs: LlmLogEntry[] = [];

  getLogs(): LlmLogEntry[] {
    return [...this.logs];
  }

  clearLogs(): void {
    this.logs = [];
  }

  private pushLog(entry: LlmLogEntry): void {
    this.logs.unshift(entry);
    if (this.logs.length > 50) this.logs.length = 50;
  }

  private async postChatCompletion(
    kind: 'test' | 'draft' | 'warmup',
    config: LlmConfig,
    messages: ChatMessagePayload[],
    routing?: { channel: 'primary' | 'fallback'; attempt: number },
  ): Promise<{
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
    thinkingEnabled: boolean;
    finishReason?: string;
    reasoningPreview?: string;
    streamed: boolean;
    url: string;
    rawText: string;
    error?: string;
    redactedHeaders: Record<string, string>;
    logEntry: LlmLogEntry;
  }> {
    const url = buildChatCompletionUrl(config);
    const { allHeaders, redactedHeaders } = buildLlmHeaders(config);
    const started = Date.now();
    const thinkingEnabled = Boolean(config.thinkingEnabled);

    if (!url) {
      const err = '未配置 Base URL 或接口路径';
      const logEntry: LlmLogEntry = {
        id: generateId('log'),
        timestamp: started,
        kind,
        model: config.model,
        url: '',
        status: 0,
        ok: false,
        latencyMs: 0,
        thinkingEnabled,
        headerKeys: Object.keys(redactedHeaders),
        redactedHeaders,
        error: err,
        channel: routing?.channel,
        attempt: routing?.attempt,
      };
      this.pushLog(logEntry);
      return {
        ok: false,
        status: 0,
        latencyMs: 0,
        thinkingEnabled,
        streamed: false,
        url: '',
        rawText: '',
        error: err,
        redactedHeaders,
        logEntry,
      };
    }

    const ctrl = new AbortController();
    const timeoutMs = thinkingEnabled ? 60_000 : 35_000;
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);

    try {
      const payload = buildChatCompletionBody(kind, config, messages);
      const resp = await fetch(url, {
        method: 'POST',
        headers: allHeaders,
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });

      if (!resp.ok) {
        const latencyMs = Math.max(1, Date.now() - started);
        const rawErr = await resp.text();
        const error = `HTTP ${resp.status}: ${rawErr.slice(0, 320)}`;
        const logEntry: LlmLogEntry = {
          id: generateId('log'),
          timestamp: started,
          kind,
          model: config.model,
          url,
          status: resp.status,
          ok: false,
          latencyMs,
          thinkingEnabled,
          streamed: false,
          headerKeys: Object.keys(redactedHeaders),
          redactedHeaders,
          error,
          channel: routing?.channel,
          attempt: routing?.attempt,
        };
        this.pushLog(logEntry);
        return {
          ok: false,
          status: resp.status,
          latencyMs,
          thinkingEnabled,
          streamed: false,
          url,
          rawText: '',
          error,
          redactedHeaders,
          logEntry,
        };
      }

      const parsed = await parseSseStream(resp, started);
      const content = parsed.content;
      const ok = Boolean(!parsed.rawError && content.length > 0);
      const error = parsed.rawError
        ? parsed.rawError
        : content
          ? undefined
          : formatEmptyCompletionDiagnostic(parsed, thinkingEnabled);
      const reasoningPreview = parsed.reasoning ? parsed.reasoning.slice(0, 160) : undefined;

      const logEntry: LlmLogEntry = {
        id: generateId('log'),
        timestamp: started,
        kind,
        model: config.model,
        url,
        status: resp.status,
        ok,
        latencyMs: parsed.latencyMs,
        ttftMs: parsed.ttftMs,
        completionTokens: parsed.completionTokens,
        promptTokens: parsed.promptTokens,
        cachedPromptTokens: parsed.cachedPromptTokens,
        reasoningTokens: parsed.reasoningTokens,
        tokensPerSec: parsed.tokensPerSec,
        tokensEstimated: parsed.tokensEstimated,
        thinkingEnabled,
        finishReason: parsed.finishReason,
        reasoningPreview,
        streamed: parsed.streamed,
        headerKeys: Object.keys(redactedHeaders),
        redactedHeaders,
        error,
        preview: content.slice(0, 140),
        channel: routing?.channel,
        attempt: routing?.attempt,
      };
      this.pushLog(logEntry);

      return {
        ok,
        status: resp.status,
        latencyMs: parsed.latencyMs,
        ttftMs: parsed.ttftMs,
        completionTokens: parsed.completionTokens,
        promptTokens: parsed.promptTokens,
        cachedPromptTokens: parsed.cachedPromptTokens,
        reasoningTokens: parsed.reasoningTokens,
        tokensPerSec: parsed.tokensPerSec,
        tokensEstimated: parsed.tokensEstimated,
        thinkingEnabled,
        finishReason: parsed.finishReason,
        reasoningPreview,
        streamed: parsed.streamed,
        url,
        rawText: content,
        error,
        redactedHeaders,
        logEntry,
      };
    } catch (err) {
      const latencyMs = Math.max(1, Date.now() - started);
      const message = err instanceof Error ? err.message : String(err);
      const logEntry: LlmLogEntry = {
        id: generateId('log'),
        timestamp: started,
        kind,
        model: config.model,
        url,
        status: 0,
        ok: false,
        latencyMs,
        thinkingEnabled,
        headerKeys: Object.keys(redactedHeaders),
        redactedHeaders,
        error: message,
        channel: routing?.channel,
        attempt: routing?.attempt,
      };
      this.pushLog(logEntry);

      return {
        ok: false,
        status: 0,
        latencyMs,
        thinkingEnabled,
        streamed: false,
        url,
        rawText: '',
        error: message,
        redactedHeaders,
        logEntry,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private async postChatCompletionRouted(
    kind: 'test' | 'draft' | 'warmup',
    config: LlmConfig,
    messages: ChatMessagePayload[],
    profiles: LlmProfile[],
  ) {
    const plan = buildLlmAttemptPlan(config, profiles);
    let last: Awaited<ReturnType<NodeLlmClient['postChatCompletion']>> | null = null;
    for (let index = 0; index < plan.attempts.length; index += 1) {
      const item = plan.attempts[index];
      const result = await this.postChatCompletion(kind, item.config, messages, {
        channel: item.channel,
        attempt: item.attempt,
      });
      last = result;
      if (result.ok) {
        return {
          ...result,
          usedFallback: item.channel === 'fallback',
          channel: item.channel,
          attempts: index + 1,
        };
      }
      if (index < plan.attempts.length - 1 && plan.retryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, plan.retryDelayMs));
      }
    }
    const channel = last?.logEntry.channel || 'primary';
    return {
      ...(last as Awaited<ReturnType<NodeLlmClient['postChatCompletion']>>),
      usedFallback: channel === 'fallback',
      channel,
      attempts: Math.max(1, plan.attempts.length),
    };
  }

  async testConnection(config: LlmConfig, profiles: LlmProfile[] = []): Promise<LlmTestResult> {
    const res = await this.postChatCompletionRouted(
      'test',
      config,
      [{ role: 'user', content: '请只回复 OK' }],
      profiles,
    );
    return {
      ok: res.ok,
      status: res.status,
      latencyMs: res.latencyMs,
      ttftMs: res.ttftMs,
      completionTokens: res.completionTokens,
      promptTokens: res.promptTokens,
      cachedPromptTokens: res.cachedPromptTokens,
      reasoningTokens: res.reasoningTokens,
      tokensPerSec: res.tokensPerSec,
      tokensEstimated: res.tokensEstimated,
      thinkingEnabled: res.thinkingEnabled,
      finishReason: res.finishReason,
      reasoningPreview: res.reasoningPreview,
      streamed: res.streamed,
      url: res.url,
      model: res.logEntry.model || config.model,
      appliedHeaders: res.redactedHeaders,
      rawReply: res.rawText,
      error: res.error,
      logEntry: res.logEntry,
      usedFallback: res.usedFallback,
      channel: res.channel,
      attempts: res.attempts,
    };
  }

  async draftReplies(
    comment: Pick<CommentItem, 'author' | 'text' | 'topics' | 'userTags'>,
    faqs: FaqItem[],
    products: ProductItem[],
    config: LlmConfig,
    userContext: UserContextTurn[] = [],
    knowledgeDocs: KnowledgeDocItem[] = [],
    profiles: LlmProfile[] = [],
    options?: Omit<ProductSelectionOptions, 'maxProducts'> & {
      recentAnchorAnnouncements?: string[];
      explainingSummary?: string;
    },
  ): Promise<LlmDraftResult> {
    const messages = buildModeratorMessages(
      comment,
      faqs,
      products,
      config,
      userContext,
      knowledgeDocs,
      options,
    );
    const res = await this.postChatCompletionRouted('draft', config, messages, profiles);
    const rawReplies = parseDraftReplies(res.rawText, config.maxReplyChars);
    const filtered = filterRepliesByForbiddenPhrases(rawReplies, config.forbiddenPhrases);
    const replies = filtered.safe;
    const blockedError =
      filtered.blocked.length > 0 && replies.length === 0
        ? `AI 草稿触发禁用词/禁承诺红线（命中：${filtered.blocked[0].hits.join('、')}），已自动拦截`
        : undefined;
    return {
      ok: res.ok && replies.length > 0,
      replies,
      rawText: res.rawText,
      latencyMs: res.latencyMs,
      ttftMs: res.ttftMs,
      completionTokens: res.completionTokens,
      promptTokens: res.promptTokens,
      cachedPromptTokens: res.cachedPromptTokens,
      reasoningTokens: res.reasoningTokens,
      tokensPerSec: res.tokensPerSec,
      tokensEstimated: res.tokensEstimated,
      thinkingEnabled: res.thinkingEnabled,
      finishReason: res.finishReason,
      reasoningPreview: res.reasoningPreview,
      streamed: res.streamed,
      error: res.error || blockedError || (replies.length === 0 ? '模型未返回可用话术' : undefined),
      logEntry: res.logEntry,
      usedFallback: res.usedFallback,
      channel: res.channel,
      attempts: res.attempts,
    };
  }

  async draftWarmups(
    products: ProductItem[],
    faqs: FaqItem[],
    recentWarmups: string[],
    recentViewerTopics: string[],
    config: LlmConfig,
    knowledgeDocs: KnowledgeDocItem[] = [],
    profiles: LlmProfile[] = [],
    options?: {
      journeyMode?: boolean;
      targetLinkNo?: string;
      explainingSummary?: string;
      versionCount?: number;
    },
  ): Promise<LlmDraftResult> {
    const messages = buildWarmupMessages(
      products,
      faqs,
      recentWarmups,
      recentViewerTopics,
      config,
      knowledgeDocs,
      options,
    );
    const res = await this.postChatCompletionRouted('warmup', config, messages, profiles);
    const journeyMode = Boolean(options?.journeyMode);
    const versionCount = journeyMode
      ? Math.max(1, Math.min(4, Math.round(options?.versionCount ?? 1)))
      : 1;
    let journeyVersions: LlmDraftResult['journeyVersions'];
    let rawWarmups: string[];
    if (journeyMode && versionCount > 1) {
      const parsedVersions = parseBuyerJourneyVersions(
        res.rawText,
        Math.min(24, config.maxReplyChars || 24),
        versionCount,
      );
      journeyVersions = parsedVersions
        .map((v) => ({
          ...v,
          steps: v.steps.filter((s) => {
            const f1 = filterRepliesByForbiddenPhrases([s.item.text], config.forbiddenPhrases);
            if (f1.safe.length === 0) return false;
            return filterWarmupsByBuyerPerspective(f1.safe).safe.length > 0;
          }),
        }))
        .filter((v) => v.steps.length >= 2);
      rawWarmups = journeyVersions[0]?.steps.map((s) => s.item.text) || [];
    } else {
      rawWarmups = parseDraftReplies(res.rawText, config.maxReplyChars, journeyMode ? 5 : 3);
    }
    const filtered = filterRepliesByForbiddenPhrases(rawWarmups, config.forbiddenPhrases);
    const perspectiveFiltered = filterWarmupsByBuyerPerspective(filtered.safe);
    const replies = perspectiveFiltered.safe;
    const blockedError =
      filtered.blocked.length > 0 && filtered.safe.length === 0
        ? `AI 暖场触发禁用词/禁承诺红线（命中：${filtered.blocked[0].hits.join('、')}），已自动拦截`
        : perspectiveFiltered.blocked.length > 0 && replies.length === 0
          ? `AI 暖场生成了主播/场控口吻话术（${perspectiveFiltered.blocked[0].reason}），已自动拦截，请重试`
          : undefined;
    return {
      ok: res.ok && replies.length > 0,
      replies,
      ...(journeyVersions?.length ? { journeyVersions } : {}),
      rawText: res.rawText,
      latencyMs: res.latencyMs,
      ttftMs: res.ttftMs,
      completionTokens: res.completionTokens,
      promptTokens: res.promptTokens,
      cachedPromptTokens: res.cachedPromptTokens,
      reasoningTokens: res.reasoningTokens,
      tokensPerSec: res.tokensPerSec,
      tokensEstimated: res.tokensEstimated,
      thinkingEnabled: res.thinkingEnabled,
      finishReason: res.finishReason,
      reasoningPreview: res.reasoningPreview,
      streamed: res.streamed,
      error: res.error || blockedError || (replies.length === 0 ? '模型未返回暖场话题' : undefined),
      logEntry: res.logEntry,
      usedFallback: res.usedFallback,
      channel: res.channel,
      attempts: res.attempts,
    };
  }
}
