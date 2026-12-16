import { describe, expect, it } from 'vitest';
import { buildLlmAttemptPlan } from '../llm.js';
import { createDefaultStateBundle } from '../presets.js';

describe('LLM channel routing', () => {
  it('builds primary retries followed by fallback retries with the configured delay', () => {
    const state = createDefaultStateBundle();
    const fallback = state.llmProfiles.find((profile) => profile.id === 'profile_deepseek');
    expect(fallback).toBeTruthy();
    fallback!.apiKey = 'fallback-key';

    const plan = buildLlmAttemptPlan(
      {
        ...state.llmConfig,
        fallbackEnabled: true,
        fallbackProfileId: 'profile_deepseek',
        retryCount: 2,
        retryDelayMs: 750,
      },
      state.llmProfiles,
    );

    expect(plan.retryDelayMs).toBe(750);
    expect(plan.attempts).toHaveLength(6);
    expect(plan.attempts.slice(0, 3).map((item) => item.channel)).toEqual([
      'primary',
      'primary',
      'primary',
    ]);
    expect(plan.attempts.slice(3).map((item) => item.channel)).toEqual([
      'fallback',
      'fallback',
      'fallback',
    ]);
    expect(plan.attempts[3].config.model).toBe('deepseek-chat');
  });

  it('uses only the primary channel when fallback is disabled', () => {
    const state = createDefaultStateBundle();
    const plan = buildLlmAttemptPlan(
      {
        ...state.llmConfig,
        fallbackEnabled: false,
        retryCount: 1,
      },
      state.llmProfiles,
    );
    expect(plan.attempts).toHaveLength(2);
    expect(plan.attempts.every((item) => item.channel === 'primary')).toBe(true);
  });
});
