import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultLiveAutomationLocalRuntime,
  type AutoCommentGroup,
  type AutoCommentRuntimeSnapshot,
  type AutoCommentTemplateConfig,
} from '@douyin-assistant/shared';
import {
  AutoCommentController,
  detectLiveControlCaptcha,
  type AutoCommentPublishResult,
} from './auto-comment-controller.js';

function makeConfig(overrides: Partial<AutoCommentTemplateConfig> = {}): AutoCommentTemplateConfig {
  return {
    persistent: false,
    intervalSec: 10,
    cycleIntervalSec: 60,
    order: 'sequential',
    activeGroupId: 'g1',
    autoPinIndices: [1],
    ...overrides,
  };
}

function makeGroups(items: string[] = ['第一条评论', '第二条评论', '第三条评论']): AutoCommentGroup[] {
  return [{ id: 'g1', name: '默认组', items, updatedAt: 1000 }];
}

async function flushMicrotasks(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

describe('AutoCommentController', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-28T10:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('loops sequentially with intervalSec between items and cycleIntervalSec between rounds, passing exact autoPinIndices', async () => {
    const sent: Array<{ text: string; pin: boolean; at: number }> = [];
    const snapshots: AutoCommentRuntimeSnapshot[] = [];

    const controller = new AutoCommentController({
      initialConfig: makeConfig({ intervalSec: 10, cycleIntervalSec: 60, autoPinIndices: [1] }),
      initialGroups: makeGroups(['欢迎来到直播间', '点关注不迷路']),
      initialLiveStatus: '直播中',
      publishComment: async (text, opts) => {
        sent.push({ text, pin: opts.pinAfterPublish, at: Date.now() });
        return { ok: true, pinned: opts.pinAfterPublish, message: 'ok' };
      },
      detectCaptcha: () => null,
      onSnapshot: (snap) => snapshots.push(snap),
      now: () => Date.now(),
    });

    const t0 = Date.now();
    controller.setRunning(true);
    await flushMicrotasks();

    expect(sent).toEqual([{ text: '欢迎来到直播间', pin: true, at: t0 }]);
    expect(controller.getSnapshot().status).toBe('waiting');
    expect(controller.getSnapshot().sentCount).toBe(1);
    expect(controller.getSnapshot().nextActionAt).toBe(t0 + 10_000);

    // Before intervalSec passes, nothing else sent
    await vi.advanceTimersByTimeAsync(9_999);
    await flushMicrotasks();
    expect(sent).toHaveLength(1);

    // At +10s, item 2 is sent with pinAfterPublish: false
    await vi.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    expect(sent).toEqual([
      { text: '欢迎来到直播间', pin: true, at: t0 },
      { text: '点关注不迷路', pin: false, at: t0 + 10_000 },
    ]);
    expect(controller.getSnapshot().nextActionAt).toBe(t0 + 10_000 + 60_000);

    // Before cycleIntervalSec passes, still waiting
    await vi.advanceTimersByTimeAsync(59_999);
    await flushMicrotasks();
    expect(sent).toHaveLength(2);

    // At +70s, round 2 starts from item 1 again with pinAfterPublish: true
    await vi.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    expect(sent).toHaveLength(3);
    expect(sent[2]).toEqual({ text: '欢迎来到直播间', pin: true, at: t0 + 70_000 });
    expect(snapshots.length).toBeGreaterThanOrEqual(3);

    controller.destroy();
  });

  it('sends all items without repeating within a random round and keeps autoPinIndices aligned to 1-based source index', async () => {
    const items = ['A', 'B', 'C'];
    const sent: Array<{ text: string; pin: boolean }> = [];
    let rngIdx = 0;
    const rngSeq = [0.1, 0.8, 0.9, 0.2, 0.5, 0.0];

    const controller = new AutoCommentController({
      initialConfig: makeConfig({
        order: 'random',
        intervalSec: 5,
        cycleIntervalSec: 30,
        autoPinIndices: [1],
      }),
      initialGroups: makeGroups(items),
      initialLiveStatus: '直播中',
      rng: () => rngSeq[rngIdx++ % rngSeq.length],
      detectCaptcha: () => null,
      publishComment: async (text, opts) => {
        sent.push({ text, pin: opts.pinAfterPublish });
        return { ok: true, message: 'ok' };
      },
      now: () => Date.now(),
    });

    controller.setRunning(true);
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();

    // Round 1 contains every item exactly once
    const round1 = sent.slice(0, 3);
    expect(new Set(round1.map((x) => x.text))).toEqual(new Set(['A', 'B', 'C']));
    for (const entry of round1) {
      expect(entry.pin).toBe(entry.text === 'A');
    }

    // Round 2 waits cycleIntervalSec (30s) and also has no duplicates within the round
    await vi.advanceTimersByTimeAsync(29_999);
    await flushMicrotasks();
    expect(sent).toHaveLength(3);

    await vi.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();

    const round2 = sent.slice(3, 6);
    expect(new Set(round2.map((x) => x.text))).toEqual(new Set(['A', 'B', 'C']));

    controller.destroy();
  });

  it('retries the same item after 3s when deferred due to human activity without counting as a failure', async () => {
    const calls: string[] = [];
    let attempt = 0;

    const controller = new AutoCommentController({
      initialConfig: makeConfig({ intervalSec: 20, cycleIntervalSec: 60 }),
      initialGroups: makeGroups(['第一条', '第二条']),
      initialLiveStatus: '直播中',
      detectCaptcha: () => null,
      publishComment: async (text) => {
        calls.push(text);
        attempt += 1;
        if (attempt === 1) {
          return {
            ok: false,
            deferred: true,
            reason: 'human_active',
            message: '检测到人工正在输入',
          };
        }
        return { ok: true, message: 'ok' };
      },
      now: () => Date.now(),
    });

    const t0 = Date.now();
    controller.setRunning(true);
    await flushMicrotasks();

    expect(calls).toEqual(['第一条']);
    expect(controller.getSnapshot().consecutiveFailures).toBe(0);
    expect(controller.getSnapshot().lastDeferredReason).toBe('human_active');
    expect(controller.getSnapshot().nextActionAt).toBe(t0 + 3_000);

    await vi.advanceTimersByTimeAsync(2_999);
    await flushMicrotasks();
    expect(calls).toEqual(['第一条']);

    await vi.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    expect(calls).toEqual(['第一条', '第一条']);
    expect(controller.getSnapshot().sentCount).toBe(1);
    expect(controller.getSnapshot().lastDeferredReason).toBeUndefined();

    // After success, next item waits normal intervalSec (20s)
    await vi.advanceTimersByTimeAsync(20_000);
    await flushMicrotasks();
    expect(calls).toEqual(['第一条', '第一条', '第二条']);

    controller.destroy();
  });

  it('gates sending when liveStatus is 未开播 (paused_offline) and resumes automatically on 直播中', async () => {
    const sent: string[] = [];

    const controller = new AutoCommentController({
      initialConfig: makeConfig({ intervalSec: 5 }),
      initialGroups: makeGroups(['开播欢迎']),
      initialLiveStatus: '未开播',
      detectCaptcha: () => null,
      publishComment: async (text) => {
        sent.push(text);
        return { ok: true, message: 'ok' };
      },
      now: () => Date.now(),
    });

    controller.setRunning(true);
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(30_000);
    await flushMicrotasks();

    expect(sent).toHaveLength(0);
    expect(controller.getSnapshot().running).toBe(true);
    expect(controller.getSnapshot().status).toBe('paused_offline');

    // Flip to live -> automatically sends
    controller.setLiveStatus('直播中');
    await flushMicrotasks();
    expect(sent).toEqual(['开播欢迎']);
    expect(controller.getSnapshot().status).toBe('waiting');

    // Repeated 直播中 notifications do not cause duplicate immediate sends
    controller.setLiveStatus('直播中');
    await flushMicrotasks();
    expect(sent).toHaveLength(1);

    // Going offline pauses again
    controller.setLiveStatus('未开播');
    await vi.advanceTimersByTimeAsync(120_000);
    await flushMicrotasks();
    expect(sent).toHaveLength(1);
    expect(controller.getSnapshot().status).toBe('paused_offline');

    controller.destroy();
  });

  it('trips circuit breaker after 3 consecutive non-deferred failures and resets count on success', async () => {
    const errors: Array<{ message: string; reason?: string }> = [];
    const runningChanges: Array<{ running: boolean; reason: string }> = [];
    let attempt = 0;

    const controller = new AutoCommentController({
      initialConfig: makeConfig({ intervalSec: 5, cycleIntervalSec: 10 }),
      initialGroups: makeGroups(['消息A', '消息B']),
      initialLiveStatus: '直播中',
      detectCaptcha: () => null,
      onError: (message, reason) => errors.push({ message, reason }),
      onRunningChange: (running, reason) => runningChanges.push({ running, reason }),
      publishComment: async () => {
        attempt += 1;
        if (attempt === 3) {
          return { ok: true, message: 'recovered' };
        }
        return { ok: false, reason: 'send_not_confirmed', message: `fail-${attempt}` };
      },
      now: () => Date.now(),
    });

    controller.setRunning(true);
    await flushMicrotasks();
    expect(controller.getSnapshot().consecutiveFailures).toBe(1);

    await vi.advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();
    expect(controller.getSnapshot().consecutiveFailures).toBe(2);

    // 3rd attempt succeeds -> resets consecutiveFailures to 0
    await vi.advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();
    expect(controller.getSnapshot().consecutiveFailures).toBe(0);
    expect(controller.getSnapshot().running).toBe(true);

    // Now 3 consecutive failures (attempts 4, 5, 6) trip breaker
    await vi.advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();
    expect(controller.getSnapshot().consecutiveFailures).toBe(1);
    await vi.advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();
    expect(controller.getSnapshot().consecutiveFailures).toBe(2);
    await vi.advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();

    const snap = controller.getSnapshot();
    expect(snap.running).toBe(false);
    expect(snap.status).toBe('error_paused');
    expect(snap.consecutiveFailures).toBe(3);
    expect(snap.lastError).toBe('fail-6');
    expect(errors).toHaveLength(1);
    expect(runningChanges).toEqual([{ running: false, reason: 'circuit_breaker' }]);

    // No further sends after circuit breaker trips
    await vi.advanceTimersByTimeAsync(60_000);
    await flushMicrotasks();
    expect(attempt).toBe(6);

    controller.destroy();
  });

  it('trips circuit breaker immediately when captcha is detected', async () => {
    const publishComment = vi.fn<() => Promise<AutoCommentPublishResult>>();
    const errors: Array<{ message: string; reason?: string }> = [];

    const controller = new AutoCommentController({
      initialConfig: makeConfig({ intervalSec: 5 }),
      initialGroups: makeGroups(['评论1']),
      initialLiveStatus: '直播中',
      detectCaptcha: () => 'captcha_verify_container',
      publishComment,
      onError: (message, reason) => errors.push({ message, reason }),
      now: () => Date.now(),
    });

    controller.setRunning(true);
    await flushMicrotasks();

    expect(publishComment).not.toHaveBeenCalled();
    expect(controller.getSnapshot().running).toBe(false);
    expect(controller.getSnapshot().status).toBe('error_paused');
    expect(errors).toHaveLength(1);
    expect(errors[0].reason).toBe('captcha');

    controller.destroy();
  });

  it('hot reloads groups while running without crashing or toggling running, including recovering from exhausted', async () => {
    const sent: string[] = [];

    const controller = new AutoCommentController({
      initialConfig: makeConfig({ intervalSec: 10, cycleIntervalSec: 30 }),
      initialGroups: makeGroups([]),
      initialLiveStatus: '直播中',
      detectCaptcha: () => null,
      publishComment: async (text) => {
        sent.push(text);
        return { ok: true, message: 'ok' };
      },
      now: () => Date.now(),
    });

    controller.setRunning(true);
    await flushMicrotasks();
    expect(controller.getSnapshot().running).toBe(true);
    expect(controller.getSnapshot().status).toBe('exhausted');

    // Hot reload with items while running -> wakes up without toggling running
    controller.updateConfig(makeConfig({ intervalSec: 10, cycleIntervalSec: 30 }), makeGroups(['热更新1', '热更新2', '热更新3']));
    await flushMicrotasks();
    expect(controller.getSnapshot().running).toBe(true);
    expect(sent).toEqual(['热更新1']);

    // Shrink list mid-round while running -> does not crash or toggle running
    controller.updateConfig(makeConfig({ activeGroupId: 'g2', intervalSec: 10, cycleIntervalSec: 30 }), [
      { id: 'g2', name: '新组', items: ['切换组A'], updatedAt: 2000 },
    ], { isLocalOverride: true });
    expect(controller.getSnapshot().running).toBe(true);
    expect(controller.getSnapshot().activeGroupId).toBe('g2');
    expect(controller.getSnapshot().activeGroupName).toBe('新组');
    expect(controller.getSnapshot().isLocalOverride).toBe(true);

    await vi.advanceTimersByTimeAsync(10_000);
    await flushMicrotasks();
    expect(sent).toEqual(['热更新1', '切换组A']);

    controller.destroy();
  });

  it('applies room session transition persistent rule via applyRoomSessionTransition and ignores placeholder rooms', async () => {
    const transitions: Array<{ room: string; runningAfter: boolean }> = [];
    const controller = new AutoCommentController({
      initialConfig: makeConfig({ persistent: false }),
      initialGroups: makeGroups(['A']),
      initialRoomId: '70001',
      initialLiveStatus: '直播中',
      detectCaptcha: () => null,
      onRoomTransition: (nextRoomId, info) =>
        transitions.push({ room: nextRoomId, runningAfter: info.runningAfter }),
      publishComment: async () => ({ ok: true, message: 'ok' }),
      now: () => Date.now(),
    });

    controller.setRunning(true);
    await flushMicrotasks();
    expect(controller.getSnapshot().running).toBe(true);

    // Placeholder room ignored
    controller.onRoomChanged('live-control');
    expect(controller.getSnapshot().running).toBe(true);
    expect(transitions).toHaveLength(0);

    // Real new room with persistent: false stops auto-comment
    controller.onRoomChanged('70002');
    expect(controller.getSnapshot().running).toBe(false);
    expect(controller.getSnapshot().status).toBe('idle');
    expect(transitions).toEqual([{ room: '70002', runningAfter: false }]);

    // Persistent: true keeps running across real room switch
    controller.updateConfig(makeConfig({ persistent: true }), makeGroups(['A']));
    controller.setRunning(true);
    await flushMicrotasks();
    controller.onRoomChanged('70003');
    expect(controller.getSnapshot().running).toBe(true);
    expect(transitions[1]).toEqual({ room: '70003', runningAfter: true });

    controller.destroy();
  });

  it('resolves local override comment groups when localRuntime is supplied', () => {
    const runtime = createDefaultLiveAutomationLocalRuntime();
    runtime.localCommentGroupsOverride = {
      baseCloudVersion: 1,
      groups: [{ id: 'local1', name: '现场临时组', items: ['临时话术'], updatedAt: 5000 }],
    };

    const controller = new AutoCommentController({
      initialConfig: makeConfig({ activeGroupId: 'local1' }),
      initialGroups: makeGroups(['云端话术']),
      localRuntime: runtime,
      detectCaptcha: () => null,
      publishComment: async () => ({ ok: true, message: 'ok' }),
    });

    const snap = controller.getSnapshot();
    expect(snap.isLocalOverride).toBe(true);
    expect(snap.activeGroupName).toBe('现场临时组');
    expect(snap.totalItems).toBe(1);
    controller.destroy();
  });

  it('detectLiveControlCaptcha detects captcha containers and verification overlays', () => {
    const makeFakeDoc = (matchMap: Record<string, Array<{ textContent?: string; hidden?: boolean; style?: { display?: string; visibility?: string } }>>) =>
      ({
        querySelector: (sel: string) => (matchMap[sel]?.[0] ?? null) as unknown as Element | null,
        querySelectorAll: (sel: string) => (matchMap[sel] ?? []) as unknown as NodeListOf<Element>,
      }) as unknown as Document;

    expect(detectLiveControlCaptcha(makeFakeDoc({}))).toBeNull();
    expect(
      detectLiveControlCaptcha(
        makeFakeDoc({
          '.captcha_verify_container': [{ style: { display: 'block', visibility: 'visible' } }],
        }),
      ),
    ).toBeTruthy();
    expect(
      detectLiveControlCaptcha(
        makeFakeDoc({
          '[role="dialog"], [class*="modal-"], [class*="verify"], [class*="captcha"]': [
            { textContent: '请完成安全验证，拖动滑块拼图', style: { display: 'flex' } },
          ],
        }),
      ),
    ).toBeTruthy();
    // Hidden container should not falsely trigger
    expect(
      detectLiveControlCaptcha(
        makeFakeDoc({
          '.captcha_verify_container': [{ style: { display: 'none' } }],
        }),
      ),
    ).toBeNull();
  });
});
