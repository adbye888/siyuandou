import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultStateBundle } from '@douyin-assistant/shared';
import { benchmarkLlmChannels } from './llm-benchmark.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('benchmarkLlmChannels', () => {
  it('measures default and fallback channels with average first-token and full-output time', async () => {
    const state = createDefaultStateBundle();
    state.llmConfig.apiKey = 'primary-key';
    state.llmConfig.fallbackEnabled = true;
    state.llmConfig.fallbackProfileId = 'profile_deepseek';
    const fallback = state.llmProfiles.find((item) => item.id === 'profile_deepseek')!;
    fallback.apiKey = 'fallback-key';

    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: { content: '这是用于测试模型首字速度和平均完整输出耗时的固定文本内容。' },
            },
          ],
          usage: { prompt_tokens: 20, completion_tokens: 28 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await benchmarkLlmChannels(state, 'both', 2);
    expect(result.channels).toHaveLength(2);
    expect(result.channels[0]).toMatchObject({
      channel: 'primary',
      runCount: 2,
      successCount: 2,
    });
    expect(result.channels[1]).toMatchObject({
      channel: 'fallback',
      model: 'deepseek-chat',
      runCount: 2,
      successCount: 2,
    });
    expect(result.channels.every((item) => typeof item.avgTtftMs === 'number')).toBe(true);
    expect(result.channels.every((item) => typeof item.avgLatencyMs === 'number')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('strictly matches activeLlmProfileId before field fallback and stops cleanly on AbortSignal', async () => {
    const state = createDefaultStateBundle();
    const baseProfile = state.llmProfiles[0];
    state.llmProfiles = [
      { ...baseProfile, id: 'dup_earlier', label: 'Earlier Duplicate' },
      { ...baseProfile, id: 'target_active', label: 'Selected Active Profile' },
    ];
    state.activeLlmProfileId = 'target_active';
    state.llmConfig = {
      ...state.llmConfig,
      preset: baseProfile.preset,
      baseUrl: baseProfile.baseUrl,
      model: baseProfile.model,
      apiKey: 'primary-key',
    };

    const controller = new AbortController();
    const fetchMock = vi.fn(async () => {
      controller.abort();
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { content: '测试返回内容' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await benchmarkLlmChannels(state, 'primary', 3, { signal: controller.signal });
    expect(result.channels[0].profileId).toBe('target_active');
    expect(result.channels[0].label).toContain('Selected Active Profile');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
