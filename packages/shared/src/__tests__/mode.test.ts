import { describe, expect, it } from 'vitest';
import { classifyFillActionType } from '../kpi.js';
import { createDefaultStateBundle, normalizeStateBundle } from '../presets.js';

describe('dual workspace mode', () => {
  it('persists dual mode and still classifies warmup and reply fills separately', () => {
    const state = normalizeStateBundle({
      ...createDefaultStateBundle(),
      roleMode: 'dual',
    });
    expect(state.roleMode).toBe('dual');
    expect(classifyFillActionType('warmup', undefined, 'dual')).toBe('warmup_fill');
    expect(classifyFillActionType('composer', undefined, 'dual')).toBe('reply_fill');
  });

  it('caps warmup reminder time at five minutes', () => {
    const defaults = createDefaultStateBundle();
    const state = normalizeStateBundle({
      ...defaults,
      idleWarmupConfig: { ...defaults.idleWarmupConfig, idleSeconds: 999 },
    });
    expect(state.idleWarmupConfig.idleSeconds).toBe(300);
    expect(
      state.stores.find((store) => store.id === state.activeStoreId)?.idleWarmupConfig
        .idleSeconds,
    ).toBe(300);
  });
});
