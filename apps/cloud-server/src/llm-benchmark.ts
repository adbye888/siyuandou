import {
  resolveFallbackLlmConfig,
  type AssistantStateBundle,
  type LlmBenchmarkMode,
  type LlmBenchmarkResponse,
  type LlmChannelBenchmarkResult,
  type LlmConfig,
} from '@douyin-assistant/shared';
import { executeCloudChatCompletion, sleep } from './llm-executor.js';

const BENCHMARK_MESSAGES = [
  {
    role: 'user' as const,
    content:
      '请用一段自然口语介绍抖音直播中控助手的价值，说明它如何帮助团队快速回答观众问题、提醒暖场并分析高频问题。正文控制在40到60个汉字，不要使用列表。',
  },
];

function average(values: number[]): number | undefined {
  if (values.length === 0) return undefined;
  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

async function benchmarkChannel(options: {
  channel: 'primary' | 'fallback';
  profileId: string;
  label: string;
  config: LlmConfig;
  runCount: number;
  signal?: AbortSignal;
}): Promise<LlmChannelBenchmarkResult> {
  const config: LlmConfig = {
    ...options.config,
    enableStream: true,
    maxTokens: Math.max(256, Math.min(512, Number(options.config.maxTokens) || 512)),
  };
  const runs = [];

  for (let index = 0; index < options.runCount; index += 1) {
    if (options.signal?.aborted) break;
    const result = await executeCloudChatCompletion({
      kind: 'draft',
      config,
      messages: BENCHMARK_MESSAGES,
      timeoutMs: 65_000,
      signal: options.signal,
    });
    runs.push({
      ok: result.ok,
      status: result.status,
      latencyMs: result.latencyMs,
      ttftMs: result.ttftMs,
      completionTokens: result.completionTokens,
      tokensPerSec: result.tokensPerSec,
      streamed: result.streamed,
      finishReason: result.finishReason,
      error: result.error,
    });
    if (options.signal?.aborted) break;
    if (index < options.runCount - 1) await sleep(200, options.signal);
  }

  const successful = runs.filter((run) => run.ok);
  return {
    channel: options.channel,
    profileId: options.profileId,
    label: options.label,
    model: options.config.model,
    baseUrl: options.config.baseUrl,
    runCount: options.runCount,
    successCount: successful.length,
    avgTtftMs: average(successful.map((run) => run.ttftMs ?? run.latencyMs)),
    avgLatencyMs: average(successful.map((run) => run.latencyMs)),
    avgTokensPerSec: average(
      successful
        .map((run) => run.tokensPerSec)
        .filter((value): value is number => typeof value === 'number' && value > 0),
    ),
    runs,
  };
}

export async function benchmarkLlmChannels(
  state: AssistantStateBundle,
  mode: LlmBenchmarkMode,
  requestedRuns: number,
  options?: { signal?: AbortSignal },
): Promise<LlmBenchmarkResponse> {
  const signal = options?.signal;
  const runCount = Math.max(1, Math.min(5, Math.round(Number(requestedRuns) || 3)));
  const primaryConfig = state.llmConfig;
  const primaryProfile =
    (state.activeLlmProfileId
      ? state.llmProfiles.find((profile) => profile.id === state.activeLlmProfileId)
      : undefined) ||
    state.llmProfiles.find(
      (profile) =>
        profile.preset === primaryConfig.preset &&
        profile.baseUrl.trim() === primaryConfig.baseUrl.trim() &&
        profile.model.trim() === primaryConfig.model.trim(),
    ) ||
    state.llmProfiles[0];
  const fallback = resolveFallbackLlmConfig(primaryConfig, state.llmProfiles);
  const channels: LlmChannelBenchmarkResult[] = [];

  if ((mode === 'primary' || mode === 'both') && !signal?.aborted) {
    if (!primaryConfig.apiKey.trim()) {
      throw new Error('默认模型通道尚未配置 API Key');
    }
    channels.push(
      await benchmarkChannel({
        channel: 'primary',
        profileId: primaryProfile?.id || 'primary',
        label: `默认通道 · ${primaryProfile?.label || primaryConfig.model}`,
        config: primaryConfig,
        runCount,
        signal,
      }),
    );
  }

  if ((mode === 'fallback' || mode === 'both') && !signal?.aborted) {
    if (!fallback) {
      throw new Error('未选择有效的兜底模型通道，或兜底通道与默认通道完全相同');
    }
    if (!fallback.config.apiKey.trim()) {
      throw new Error(`兜底通道「${fallback.profile.label}」尚未配置 API Key`);
    }
    channels.push(
      await benchmarkChannel({
        channel: 'fallback',
        profileId: fallback.profile.id,
        label: `兜底通道 · ${fallback.profile.label}`,
        config: fallback.config,
        runCount,
        signal,
      }),
    );
  }

  return {
    testedAt: Date.now(),
    runCount,
    channels,
  };
}
