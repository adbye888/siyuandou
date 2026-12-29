import {
  buildChatCompletionBody,
  buildChatCompletionUrl,
  buildLlmHeaders,
  formatEmptyCompletionDiagnostic,
  parseSseStream,
  type ChatMessagePayload,
  type LlmConfig,
} from '@douyin-assistant/shared';

export interface CloudChatExecutionResult {
  ok: boolean;
  status: number;
  latencyMs: number;
  ttftMs?: number;
  completionTokens?: number;
  promptTokens?: number;
  reasoningTokens?: number;
  tokensPerSec?: number;
  tokensEstimated?: boolean;
  thinkingEnabled: boolean;
  finishReason?: string;
  streamed: boolean;
  url: string;
  rawText: string;
  error?: string;
}

function extractErrorMessage(raw: string, fallback: string): string {
  try {
    const parsed = JSON.parse(raw) as {
      error?: string | { message?: string };
      message?: string;
    };
    if (typeof parsed.error === 'string' && parsed.error.trim()) return parsed.error.trim();
    if (
      parsed.error &&
      typeof parsed.error === 'object' &&
      typeof parsed.error.message === 'string'
    ) {
      return parsed.error.message.trim() || fallback;
    }
    if (typeof parsed.message === 'string' && parsed.message.trim()) return parsed.message.trim();
  } catch {
    // fall back to plain text
  }
  return raw.trim().slice(0, 360) || fallback;
}

export async function executeCloudChatCompletion(options: {
  kind: 'test' | 'draft' | 'warmup';
  config: LlmConfig;
  messages: ChatMessagePayload[];
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<CloudChatExecutionResult> {
  const { kind, config, messages } = options;
  const url = buildChatCompletionUrl(config);
  const thinkingEnabled = Boolean(config.thinkingEnabled);
  if (!url) {
    return {
      ok: false,
      status: 0,
      latencyMs: 0,
      thinkingEnabled,
      streamed: false,
      url: '',
      rawText: '',
      error: '未配置 Base URL 或接口路径',
    };
  }

  const started = Date.now();
  const headers = buildLlmHeaders(config).allHeaders;
  const controller = new AbortController();
  const timeoutMs =
    options.timeoutMs ?? (thinkingEnabled ? 60_000 : 35_000);
  let timedOut = false;
  let externalAborted = false;
  const onExternalAbort = () => {
    externalAborted = true;
    controller.abort(options.signal?.reason ?? new Error('请求已取消'));
  };
  if (options.signal) {
    if (options.signal.aborted) {
      onExternalAbort();
    } else {
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const body = buildChatCompletionBody(kind, config, messages);
    const resp = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!resp.ok) {
      const raw = await resp.text();
      return {
        ok: false,
        status: resp.status,
        latencyMs: Math.max(1, Date.now() - started),
        thinkingEnabled,
        streamed: false,
        url,
        rawText: '',
        error: `HTTP ${resp.status}: ${extractErrorMessage(raw, resp.statusText)}`,
      };
    }

    const parsed = await parseSseStream(resp, started);
    const content = parsed.content || '';
    const ok = Boolean(!parsed.rawError && content.length > 0);
    const error = parsed.rawError
      ? parsed.rawError
      : content
        ? undefined
        : formatEmptyCompletionDiagnostic(parsed, thinkingEnabled);
    return {
      ok,
      status: resp.status,
      latencyMs: parsed.latencyMs,
      ttftMs: parsed.ttftMs,
      completionTokens: parsed.completionTokens,
      promptTokens: parsed.promptTokens,
      reasoningTokens: parsed.reasoningTokens,
      tokensPerSec: parsed.tokensPerSec,
      tokensEstimated: parsed.tokensEstimated,
      thinkingEnabled,
      finishReason: parsed.finishReason,
      streamed: parsed.streamed,
      url,
      rawText: content,
      error,
    };
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - started);
    const message = externalAborted
      ? '请求已取消'
      : timedOut || (err instanceof Error && err.name === 'AbortError')
        ? `请求超时（${Math.round(timeoutMs / 1000)} 秒）`
        : err instanceof Error
          ? err.message
          : String(err);
    return {
      ok: false,
      status: 0,
      latencyMs,
      thinkingEnabled,
      streamed: false,
      url,
      rawText: '',
      error: message,
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onExternalAbort);
  }
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
