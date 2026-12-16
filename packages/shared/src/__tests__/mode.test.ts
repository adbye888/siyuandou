import { describe, expect, it } from 'vitest';
import { classifyFillActionType, computeOperatorKpi, isActiveOperatorAction } from '../kpi.js';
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

  it('does not count automatic keepalive recovery as an operator performance action', () => {
    expect(isActiveOperatorAction('keepalive_recover')).toBe(false);
    const base = {
      date: '2026-12-16',
      sessionId: 'session_1',
      operatorId: 'emp_1',
      operatorName: '小李',
      roomId: 'room_1',
      roomTitle: '测试直播间',
      roleMode: 'admin' as const,
    };
    const events = [
      {
        ...base,
        id: 'ev_reply',
        timestamp: 1_700_000_000_000,
        actionType: 'reply_fill' as const,
      },
      ...[1, 2, 3].map((index) => ({
        ...base,
        id: `ev_keepalive_${index}`,
        timestamp: 1_700_000_000_000 + index * 10_000,
        actionType: 'keepalive_recover' as const,
      })),
    ];
    const summary = computeOperatorKpi(events);
    expect(summary.totalOps).toBe(1);
    expect(summary.rows[0].keepaliveCount).toBe(3);
  });
});
