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
});
