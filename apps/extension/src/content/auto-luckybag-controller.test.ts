import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isPlaceholderRoomId,
  type AutoLuckyBagRuntimeSnapshot,
  type AutoLuckyBagTemplateConfig,
  type LiveAutomationLocalRuntime,
  type LuckyBagActivityRaw,
} from '@douyin-assistant/shared';
import { AutoCommentController } from './auto-comment-controller.js';
import {
  AutoLuckyBagController,
  type LuckyBagSnapshotResult,
} from './auto-luckybag-controller.js';
import {
  confirmModalIfShown,
  copyLuckyBagActivity,
  deleteLuckyBagActivities,
} from './live-control-luckybag-actions.js';
import {
  DRAW_CACHE_MAX_SIZE,
  LUCKY_BAG_MAX_PENDING,
  buildCapturedReplayBody,
  buildCapturedWriteTemplate,
  buildLuckyBagCreatePayloadFromRaw,
  evaluateLuckyBagCreateResponse,
  evaluateLuckyBagExecResponse,
  extractLuckyBagList,
  extractLuckyBagListAndTotal,
  getLuckyBagApiErrorMessage,
  isLuckyBagApiSuccessJson,
  isLuckyBagSnapshotTruncatedAtCap,
  normalizeLuckyBagRawItem,
} from './live-control-page-bridge.js';

function makeBag(
  activityId: string,
  prizeName: string,
  overrides: Partial<LuckyBagActivityRaw> = {},
): LuckyBagActivityRaw {
  return {
    activityId,
    prizeName,
    conditionText: '评论666',
    drawDurationMin: 5,
    prizeValueYuan: 10,
    prizeCount: 1,
    actStatus: 1,
    ...overrides,
  };
}

function makeConfig(
  overrides: Partial<AutoLuckyBagTemplateConfig> = {},
): AutoLuckyBagTemplateConfig {
  return {
    persistent: false,
    intervalSec: 3,
    mode: 'multi_loop',
    maxConcurrent: 2,
    ...overrides,
  };
}

async function flushMicrotasks(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

describe('AutoLuckyBagController', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-28T10:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('launches up to maxConcurrent=2 in multi_loop with 3s delay and verification, clamping >2 to 2', async () => {
    const t1Key = '10元红包|评论666|5|10|1';
    const t2Key = '20元红包|评论666|5|20|1';

    let pending: LuckyBagActivityRaw[] = [
      makeBag('bag_1', '10元红包', { actStatus: 1, prizeValueYuan: 10 }),
      makeBag('bag_2', '10元红包', { actStatus: 1, prizeValueYuan: 10 }),
      makeBag('bag_3', '20元红包', { actStatus: 1, prizeValueYuan: 20 }),
      makeBag('bag_4', '20元红包', { actStatus: 1, prizeValueYuan: 20 }),
    ];
    let running: LuckyBagActivityRaw[] = [];
    const launches: Array<{ id: string; at: number }> = [];
    const snapshots: AutoLuckyBagRuntimeSnapshot[] = [];

    const controller = new AutoLuckyBagController({
      initialConfig: makeConfig({ mode: 'multi_loop', maxConcurrent: 5, intervalSec: 3 }),
      initialSelectedTemplateKeys: [t1Key, t2Key],
      initialLiveStatus: '直播中',
      fetchSnapshot: async (): Promise<LuckyBagSnapshotResult> => ({
        ok: true,
        pending: pending.map((p) => ({ ...p })),
        running: running.map((r) => ({ ...r })),
      }),
      launchActivity: async (id) => {
        launches.push({ id, at: Date.now() });
        const idx = pending.findIndex((p) => p.activityId === id);
        if (idx >= 0) {
          const [item] = pending.splice(idx, 1);
          running.push({
            ...item,
            actStatus: 2,
            countdownSec: 120,
            endTimeMs: Date.now() + 120_000,
          });
        }
        return { ok: true, message: 'launched' };
      },
      detectCaptcha: () => null,
      onSnapshot: (snap) => snapshots.push(snap),
    });

    const t0 = Date.now();
    expect(controller.getSnapshot().maxConcurrent).toBe(2);

    controller.setRunning(true);
    await flushMicrotasks();

    // Immediately after enabling, no launch yet (must wait intervalSec=3s)
    expect(launches).toHaveLength(0);
    expect(controller.getSnapshot().status).toBe('waiting');
    expect(controller.getSnapshot().nextActionAt).toBe(t0 + 3000);

    await vi.advanceTimersByTimeAsync(2999);
    await flushMicrotasks();
    expect(launches).toHaveLength(0);

    // At +3s, bag_1 launches
    await vi.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    expect(launches).toEqual([{ id: 'bag_1', at: t0 + 3000 }]);

    // During 1500ms verification window, bag_3 must not launch yet
    await vi.advanceTimersByTimeAsync(1499);
    await flushMicrotasks();
    expect(launches).toHaveLength(1);

    // At +4500ms verification confirms bag_1 running and schedules bag_3 (unrepresented template T2) after 3s
    await vi.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    expect(launches).toHaveLength(1);
    expect(controller.getSnapshot().runningActivities.map((r) => r.activityId)).toEqual(['bag_1']);

    await vi.advanceTimersByTimeAsync(2999);
    await flushMicrotasks();
    expect(launches).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    expect(launches).toEqual([
      { id: 'bag_1', at: t0 + 3000 },
      { id: 'bag_3', at: t0 + 7500 },
    ]);

    // Verify bag_3 completes and stops launching while running === 2
    await vi.advanceTimersByTimeAsync(1500);
    await flushMicrotasks();
    expect(controller.getSnapshot().runningActivities).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(20_000);
    await flushMicrotasks();
    expect(launches).toHaveLength(2);
    expect(running).toHaveLength(2);
    expect(snapshots.some((s) => s.launchedCount === 2)).toBe(true);

    controller.destroy();
  });

  it('prevents duplicate launch and exceeding concurrency=2 when a poll fires while launch is in-flight', async () => {
    const t1Key = '10元红包|评论666|5|10|1';
    const pending: LuckyBagActivityRaw[] = [
      makeBag('bag_1', '10元红包'),
      makeBag('bag_2', '10元红包'),
      makeBag('bag_3', '10元红包'),
    ];
    const running: LuckyBagActivityRaw[] = [];
    const launches: string[] = [];
    let resolveFirstLaunch!: (v: { ok: boolean; message: string }) => void;

    const controller = new AutoLuckyBagController({
      initialConfig: makeConfig({ mode: 'multi_loop', maxConcurrent: 2, intervalSec: 3 }),
      initialSelectedTemplateKeys: [t1Key],
      initialLiveStatus: '直播中',
      fetchSnapshot: async () => ({
        ok: true,
        pending: pending.map((p) => ({ ...p })),
        running: running.map((r) => ({ ...r })),
      }),
      launchActivity: (id) => {
        launches.push(id);
        if (id === 'bag_1') {
          return new Promise((resolve) => {
            resolveFirstLaunch = resolve;
          });
        }
        return Promise.resolve({ ok: true, message: 'ok' });
      },
      detectCaptcha: () => null,
    });

    controller.setRunning(true);
    await flushMicrotasks();

    await vi.advanceTimersByTimeAsync(3000);
    await flushMicrotasks();
    expect(launches).toEqual(['bag_1']);
    expect(controller.getSnapshot().inFlightActivityIds).toEqual(['bag_1']);

    // Overlapping poll / manual refresh fires while bag_1 launch promise is still pending
    await controller.refreshNow();
    await vi.advanceTimersByTimeAsync(10_000);
    await flushMicrotasks();

    expect(launches).toEqual(['bag_1']);

    // Now resolve bag_1; move it to running on backend and verify after 1500ms
    const launched = pending.shift()!;
    running.push({ ...launched, actStatus: 2, countdownSec: 60, endTimeMs: Date.now() + 60_000 });
    resolveFirstLaunch({ ok: true, message: 'ok' });
    await flushMicrotasks();
    expect(controller.getSnapshot().inFlightActivityIds).toEqual([]);

    await vi.advanceTimersByTimeAsync(1500);
    await flushMicrotasks();

    // Still only bag_1 launched until slot-open delay passes
    expect(launches).toEqual(['bag_1']);

    await vi.advanceTimersByTimeAsync(3000);
    await flushMicrotasks();
    expect(launches).toEqual(['bag_1', 'bag_2']);

    controller.destroy();
  });

  it('speeds up polling to 1500ms near expiry (<=3s), re-verifies slot after 3s delay, and launches bag 3 when open', async () => {
    const t1Key = '10元红包|评论666|5|10|1';
    const pending: LuckyBagActivityRaw[] = [makeBag('bag_3', '10元红包')];
    let running: LuckyBagActivityRaw[] = [
      makeBag('bag_1', '10元红包', {
        actStatus: 2,
        countdownSec: 2,
        endTimeMs: Date.now() + 2000,
      }),
      makeBag('bag_2', '10元红包', {
        actStatus: 2,
        countdownSec: 90,
        endTimeMs: Date.now() + 90_000,
      }),
    ];
    let fetchCalls = 0;
    const launches: string[] = [];

    const controller = new AutoLuckyBagController({
      initialConfig: makeConfig({ mode: 'multi_loop', maxConcurrent: 2, intervalSec: 3 }),
      initialSelectedTemplateKeys: [t1Key],
      initialLiveStatus: '直播中',
      fetchSnapshot: async () => {
        fetchCalls += 1;
        return {
          ok: true,
          pending: pending.map((p) => ({ ...p })),
          running: running.map((r) => ({ ...r })),
        };
      },
      launchActivity: async (id) => {
        launches.push(id);
        return { ok: true, message: 'ok' };
      },
      detectCaptcha: () => null,
    });

    controller.setRunning(true);
    await flushMicrotasks();
    expect(fetchCalls).toBe(1);
    expect(launches).toHaveLength(0);

    // Near expiry triggers 1500ms poll instead of 5000ms
    await vi.advanceTimersByTimeAsync(1500);
    await flushMicrotasks();
    expect(fetchCalls).toBe(2);

    // Simulate bag_1 ending before the next 1500ms poll
    running = [
      makeBag('bag_2', '10元红包', {
        actStatus: 2,
        countdownSec: 88,
        endTimeMs: Date.now() + 88_000,
      }),
    ];
    await vi.advanceTimersByTimeAsync(1500);
    await flushMicrotasks();
    expect(fetchCalls).toBe(3);
    expect(launches).toHaveLength(0);

    // Wait 3s slot-open delay, controller re-verifies snapshot before launching bag_3
    await vi.advanceTimersByTimeAsync(3000);
    await flushMicrotasks();
    expect(fetchCalls).toBeGreaterThanOrEqual(4);
    expect(launches).toEqual(['bag_3']);

    controller.destroy();
  });

  it('aborts launch if slot gets filled externally during the 3s slot-open delay', async () => {
    const t1Key = '10元红包|评论666|5|10|1';
    const pending: LuckyBagActivityRaw[] = [makeBag('bag_3', '10元红包')];
    const running: LuckyBagActivityRaw[] = [
      makeBag('bag_1', '10元红包', { actStatus: 2, countdownSec: 60 }),
    ];
    const launches: string[] = [];

    const controller = new AutoLuckyBagController({
      initialConfig: makeConfig({ mode: 'multi_loop', maxConcurrent: 2, intervalSec: 3 }),
      initialSelectedTemplateKeys: [t1Key],
      initialLiveStatus: '直播中',
      fetchSnapshot: async () => ({
        ok: true,
        pending: pending.map((p) => ({ ...p })),
        running: running.map((r) => ({ ...r })),
      }),
      launchActivity: async (id) => {
        launches.push(id);
        return { ok: true, message: 'ok' };
      },
      detectCaptcha: () => null,
    });

    controller.setRunning(true);
    await flushMicrotasks();

    // Someone manually starts another bag before 3s delay finishes
    await vi.advanceTimersByTimeAsync(1500);
    running.push(makeBag('bag_external', '10元红包', { actStatus: 2, countdownSec: 60 }));

    await vi.advanceTimersByTimeAsync(1500);
    await flushMicrotasks();
    expect(launches).toHaveLength(0);
    expect(controller.getSnapshot().runningActivities).toHaveLength(2);

    controller.destroy();
  });

  it('auto-stops with exact log and toast when all selected templates have 0 pending bags', async () => {
    const t1Key = '10元红包|评论666|5|10|1';
    const logs: Array<{ level: string; message: string }> = [];
    const toasts: Array<{ message: string; err?: boolean }> = [];
    const runningChanges: Array<{ running: boolean; reason: string }> = [];

    const controller = new AutoLuckyBagController({
      initialConfig: makeConfig({ mode: 'multi_loop', maxConcurrent: 2, intervalSec: 3 }),
      initialSelectedTemplateKeys: [t1Key],
      initialLiveStatus: '直播中',
      fetchSnapshot: async () => ({
        ok: true,
        pending: [],
        running: [],
      }),
      launchActivity: async () => ({ ok: true, message: 'ok' }),
      detectCaptcha: () => null,
      onLog: (level, message) => logs.push({ level, message }),
      onToast: (message, err) => toasts.push({ message, err }),
      onRunningChange: (running, reason) => runningChanges.push({ running, reason }),
    });

    controller.setRunning(true);
    await flushMicrotasks();

    const snap = controller.getSnapshot();
    expect(snap.running).toBe(false);
    expect(snap.status).toBe('exhausted');
    expect(logs.some((l) => l.message === '循环福袋已用尽，自动发福袋开关已自动关闭')).toBe(true);
    expect(toasts.some((t) => t.message.includes('循环福袋已用尽'))).toBe(true);
    expect(runningChanges).toEqual([{ running: false, reason: 'exhausted' }]);

    controller.destroy();
  });

  it('enforces concurrency=1 in single_loop and list_loop even if maxConcurrent=2', async () => {
    const t1Key = '10元红包|评论666|5|10|1';
    const pending = [makeBag('bag_1', '10元红包'), makeBag('bag_2', '10元红包')];
    const running = [makeBag('bag_live', '10元红包', { actStatus: 2, countdownSec: 60 })];
    const launches: string[] = [];

    const singleCtrl = new AutoLuckyBagController({
      initialConfig: makeConfig({ mode: 'single_loop', maxConcurrent: 2, intervalSec: 3 }),
      initialSelectedTemplateKeys: [t1Key],
      initialLiveStatus: '直播中',
      fetchSnapshot: async () => ({ ok: true, pending, running }),
      launchActivity: async (id) => {
        launches.push(id);
        return { ok: true, message: 'ok' };
      },
      detectCaptcha: () => null,
    });
    expect(singleCtrl.getSnapshot().maxConcurrent).toBe(1);
    singleCtrl.setRunning(true);
    await vi.advanceTimersByTimeAsync(10_000);
    await flushMicrotasks();
    expect(launches).toHaveLength(0);
    singleCtrl.destroy();

    const listCtrl = new AutoLuckyBagController({
      initialConfig: makeConfig({ mode: 'list_loop', maxConcurrent: 2, intervalSec: 3 }),
      initialSelectedTemplateKeys: [],
      initialLiveStatus: '直播中',
      fetchSnapshot: async () => ({ ok: true, pending, running }),
      launchActivity: async (id) => {
        launches.push(id);
        return { ok: true, message: 'ok' };
      },
      detectCaptcha: () => null,
    });
    expect(listCtrl.getSnapshot().maxConcurrent).toBe(1);
    listCtrl.setRunning(true);
    await vi.advanceTimersByTimeAsync(10_000);
    await flushMicrotasks();
    expect(launches).toHaveLength(0);
    listCtrl.destroy();
  });

  it('executes batchCopy serially with throttle, aborts cleanly mid-run, and prepends luckyBagCopyLogs (capped at 50)', async () => {
    const existingLogs: LiveAutomationLocalRuntime['luckyBagCopyLogs'] = Array.from(
      { length: 50 },
      (_, i) => ({
        id: `old_${i}`,
        timestamp: 1000 + i,
        prizeName: `旧记录${i}`,
        requestedCount: 1,
        succeededCount: 1,
        failedCount: 0,
        status: 'done' as const,
      }),
    );

    const logUpdates: LiveAutomationLocalRuntime['luckyBagCopyLogs'][] = [];
    let attempted = 0;

    const controller = new AutoLuckyBagController({
      initialConfig: makeConfig(),
      initialCopyLogs: existingLogs,
      initialLiveStatus: '直播中',
      verifyDelayMs: 0,
      fetchSnapshot: async () => ({ ok: true, pending: [], running: [] }),
      launchActivity: async () => ({ ok: true, message: 'ok' }),
      copyActivity: async (_activityId, count, onProgress, signal) => {
        let succeeded = 0;
        for (let i = 0; i < count; i += 1) {
          if (signal?.aborted) {
            return { succeeded, failed: 0, aborted: true };
          }
          attempted += 1;
          succeeded += 1;
          onProgress?.({ done: i + 1, total: count, failed: 0 });
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 700);
            signal?.addEventListener(
              'abort',
              () => {
                clearTimeout(timer);
                resolve();
              },
              { once: true },
            );
          });
        }
        return { succeeded, failed: 0, aborted: false };
      },
      onCopyLogsChange: (logs) => logUpdates.push(logs),
      detectCaptcha: () => null,
    });

    const copyPromise = controller.batchCopy('bag_tpl_1', '10元店铺红包', 5);
    await flushMicrotasks();

    // First copy done immediately; second runs at +700ms
    expect(attempted).toBe(1);
    expect(controller.getSnapshot().batchCopyProgress).toEqual({
      active: true,
      prizeName: '10元店铺红包',
      done: 1,
      total: 5,
      failed: 0,
    });

    await vi.advanceTimersByTimeAsync(700);
    await flushMicrotasks();
    expect(attempted).toBe(2);

    // Abort mid-run
    controller.abortBatchCopy();
    await copyPromise;
    await flushMicrotasks();

    const snap = controller.getSnapshot();
    expect(snap.batchCopyProgress).toBeUndefined();
    expect(snap.copyLogs).toHaveLength(50);
    expect(snap.copyLogs[0]).toMatchObject({
      prizeName: '10元店铺红包',
      requestedCount: 5,
      succeededCount: 2,
      failedCount: 0,
      status: 'aborted',
    });
    expect(snap.copyLogs[1].id).toBe('old_0');
    expect(logUpdates).toHaveLength(1);

    controller.destroy();
  });

  it('pauses when liveStatus is 未开播 and resumes polling when live again', async () => {
    const t1Key = '10元红包|评论666|5|10|1';
    const fetchSnapshot = vi.fn(async () => ({
      ok: true,
      pending: [makeBag('bag_1', '10元红包')],
      running: [],
    }));

    const controller = new AutoLuckyBagController({
      initialConfig: makeConfig(),
      initialSelectedTemplateKeys: [t1Key],
      initialLiveStatus: '未开播',
      fetchSnapshot,
      launchActivity: async () => ({ ok: true, message: 'ok' }),
      detectCaptcha: () => null,
    });

    controller.setRunning(true);
    await flushMicrotasks();
    expect(controller.getSnapshot().status).toBe('paused_offline');
    expect(fetchSnapshot).not.toHaveBeenCalled();

    // Transition to live
    controller.setLiveStatus('直播中');
    await flushMicrotasks();
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot().status).toBe('waiting');

    // Back to offline cancels pending launch timer
    controller.setLiveStatus('未开播');
    await vi.advanceTimersByTimeAsync(10_000);
    await flushMicrotasks();
    expect(controller.getSnapshot().status).toBe('paused_offline');
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);

    controller.destroy();
  });

  it('auto-pauses with error toast after 3 consecutive launch failures', async () => {
    const t1Key = '10元红包|评论666|5|10|1';
    const toasts: Array<{ message: string; err?: boolean }> = [];
    const runningChanges: Array<{ running: boolean; reason: string }> = [];
    let launchCalls = 0;

    const controller = new AutoLuckyBagController({
      initialConfig: makeConfig({ mode: 'single_loop', maxConcurrent: 1, intervalSec: 3 }),
      initialSelectedTemplateKeys: [t1Key],
      initialLiveStatus: '直播中',
      fetchSnapshot: async () => ({
        ok: true,
        pending: [makeBag('bag_1', '10元红包')],
        running: [],
      }),
      launchActivity: async () => {
        launchCalls += 1;
        return { ok: false, message: `发放失败#${launchCalls}` };
      },
      detectCaptcha: () => null,
      onToast: (message, err) => toasts.push({ message, err }),
      onRunningChange: (running, reason) => runningChanges.push({ running, reason }),
    });

    controller.setRunning(true);
    await flushMicrotasks();

    // Failure 1
    await vi.advanceTimersByTimeAsync(3000);
    await flushMicrotasks();
    expect(launchCalls).toBe(1);
    expect(controller.getSnapshot().consecutiveFailures).toBe(1);
    expect(controller.getSnapshot().running).toBe(true);

    // Next poll (5s) + slot wait (3s) -> Failure 2
    await vi.advanceTimersByTimeAsync(8000);
    await flushMicrotasks();
    expect(launchCalls).toBe(2);
    expect(controller.getSnapshot().consecutiveFailures).toBe(2);
    expect(controller.getSnapshot().running).toBe(true);

    // Next poll (5s) + slot wait (3s) -> Failure 3 trips breaker
    await vi.advanceTimersByTimeAsync(8000);
    await flushMicrotasks();
    expect(launchCalls).toBe(3);

    const snap = controller.getSnapshot();
    expect(snap.running).toBe(false);
    expect(snap.status).toBe('error_paused');
    expect(snap.consecutiveFailures).toBe(3);
    expect(toasts.some((t) => Boolean(t.err) && t.message.includes('发放失败#3'))).toBe(true);
    expect(runningChanges).toEqual([{ running: false, reason: 'circuit_breaker' }]);

    controller.destroy();
  });

  it('auto-pauses immediately when captcha is detected', async () => {
    const t1Key = '10元红包|评论666|5|10|1';
    const runningChanges: Array<{ running: boolean; reason: string }> = [];
    const fetchSnapshot = vi.fn(async () => ({
      ok: true,
      pending: [makeBag('bag_1', '10元红包')],
      running: [],
    }));

    const controller = new AutoLuckyBagController({
      initialConfig: makeConfig(),
      initialSelectedTemplateKeys: [t1Key],
      initialLiveStatus: '直播中',
      fetchSnapshot,
      launchActivity: async () => ({ ok: true, message: 'ok' }),
      detectCaptcha: () => '.captcha_verify_container',
      onRunningChange: (running, reason) => runningChanges.push({ running, reason }),
    });

    controller.setRunning(true);
    await flushMicrotasks();

    expect(fetchSnapshot).not.toHaveBeenCalled();
    expect(controller.getSnapshot().running).toBe(false);
    expect(controller.getSnapshot().status).toBe('error_paused');
    expect(runningChanges).toEqual([{ running: false, reason: 'captcha' }]);

    controller.destroy();
  });

  it('resets selectedTemplateKeys and stops non-persistent loop on room transition', async () => {
    const t1Key = '10元红包|评论666|5|10|1';
    const runningChanges: Array<{ running: boolean; reason: string }> = [];
    const controller = new AutoLuckyBagController({
      initialConfig: makeConfig({ persistent: false }),
      initialSelectedTemplateKeys: [t1Key],
      initialRoomId: 'room_1',
      initialLiveStatus: '直播中',
      fetchSnapshot: async () => ({
        ok: true,
        pending: [makeBag('bag_1', '10元红包')],
        running: [],
      }),
      launchActivity: async () => ({ ok: true, message: 'ok' }),
      detectCaptcha: () => null,
      onRunningChange: (running, reason) => runningChanges.push({ running, reason }),
    });

    controller.setRunning(true);
    await flushMicrotasks();
    expect(controller.getSnapshot().running).toBe(true);

    controller.onRoomChanged('room_2');
    await flushMicrotasks();

    const snap = controller.getSnapshot();
    expect(snap.running).toBe(false);
    expect(snap.selectedTemplateKeys).toEqual([]);
    expect(runningChanges).toEqual([{ running: false, reason: 'room_changed_non_persistent' }]);

    controller.destroy();
  });

  it('does not re-launch the same activity during the 1.5s post-launch verification window in launchTemplateOnce', async () => {
    const t1Key = '10元红包|评论666|5|10|1';
    const pending: LuckyBagActivityRaw[] = [makeBag('bag_1', '10元红包')];
    const running: LuckyBagActivityRaw[] = [];
    const launches: string[] = [];
    const toasts: Array<{ message: string; err?: boolean }> = [];

    const controller = new AutoLuckyBagController({
      initialConfig: makeConfig({ mode: 'multi_loop', maxConcurrent: 2, intervalSec: 3 }),
      initialSelectedTemplateKeys: [t1Key],
      initialLiveStatus: '直播中',
      fetchSnapshot: async () => ({
        ok: true,
        pending: pending.map((p) => ({ ...p })),
        running: running.map((r) => ({ ...r })),
      }),
      launchActivity: async (id) => {
        launches.push(id);
        return { ok: true, message: 'launched' };
      },
      detectCaptcha: () => null,
      onToast: (message, err) => toasts.push({ message, err }),
    });

    await controller.refreshNow();

    // First manual launch resolves immediately; bag_1 remains in pendingActivities during 1.5s verify window
    await controller.launchTemplateOnce(t1Key);
    expect(launches).toEqual(['bag_1']);

    // Second manual click by templateKey during 1.5s verification window must NOT re-launch bag_1
    await vi.advanceTimersByTimeAsync(500);
    await controller.launchTemplateOnce(t1Key);
    expect(launches).toEqual(['bag_1']);
    expect(toasts.some((t) => Boolean(t.err) && t.message.includes('请勿重复点击'))).toBe(true);

    // Explicit activityId click during 1.5s verification window must also be blocked
    await controller.launchTemplateOnce(t1Key, 'bag_1');
    expect(launches).toEqual(['bag_1']);

    // Also verify concurrent overlapping manual launches are guarded
    const pending2: LuckyBagActivityRaw[] = [
      makeBag('bag_a', '10元红包'),
      makeBag('bag_b', '10元红包'),
    ];
    let resolveA!: (v: { ok: boolean; message: string }) => void;
    const launches2: string[] = [];
    const ctrl2 = new AutoLuckyBagController({
      initialConfig: makeConfig(),
      initialSelectedTemplateKeys: [t1Key],
      initialLiveStatus: '直播中',
      fetchSnapshot: async () => ({ ok: true, pending: pending2, running: [] }),
      launchActivity: (id) => {
        launches2.push(id);
        if (id === 'bag_a') {
          return new Promise((resolve) => {
            resolveA = resolve;
          });
        }
        return Promise.resolve({ ok: true, message: 'ok' });
      },
      detectCaptcha: () => null,
    });
    await ctrl2.refreshNow();

    const p1 = ctrl2.launchTemplateOnce(t1Key);
    const p2 = ctrl2.launchTemplateOnce(t1Key);
    await flushMicrotasks();
    expect(launches2).toEqual(['bag_a']);

    resolveA({ ok: true, message: 'ok' });
    await Promise.all([p1, p2]);
    // After bag_a resolves, bag_a is in recentlyAttemptedIds so clicking template picks bag_b (not bag_a),
    // even when UI still passes stale explicitActivityId = 'bag_a' for the 2nd concurrent bag!
    await ctrl2.launchTemplateOnce(t1Key, 'bag_a');
    expect(launches2).toEqual(['bag_a', 'bag_b']);

    // Stale explicitActivityId not in pendingActivities must fall back to available template bag (never send stale ID)
    const launches3: string[] = [];
    const ctrl3 = new AutoLuckyBagController({
      initialConfig: makeConfig(),
      initialSelectedTemplateKeys: [t1Key],
      initialLiveStatus: '直播中',
      fetchSnapshot: async () => ({
        ok: true,
        pending: [makeBag('bag_fresh', '10元红包')],
        running: [],
      }),
      launchActivity: async (id) => {
        launches3.push(id);
        return { ok: true, message: 'ok' };
      },
      detectCaptcha: () => null,
    });
    await ctrl3.refreshNow();
    await ctrl3.launchTemplateOnce(t1Key, 'bag_stale_deleted');
    expect(launches3).toEqual(['bag_fresh']);

    controller.destroy();
    ctrl2.destroy();
    ctrl3.destroy();
  });

  it('does not falsely trigger exhaustion auto-stop when updateConfig runs before initial poll resolves', async () => {
    const t1Key = '10元红包|评论666|5|10|1';
    const t2Key = '20元红包|评论666|5|20|1';
    let resolveInitialPoll!: (snap: LuckyBagSnapshotResult) => void;
    const runningChanges: Array<{ running: boolean; reason: string }> = [];

    const controller = new AutoLuckyBagController({
      initialConfig: makeConfig({ mode: 'multi_loop', maxConcurrent: 2, intervalSec: 3 }),
      initialSelectedTemplateKeys: [t1Key],
      initialLiveStatus: '直播中',
      fetchSnapshot: () =>
        new Promise<LuckyBagSnapshotResult>((resolve) => {
          resolveInitialPoll = resolve;
        }),
      launchActivity: async () => ({ ok: true, message: 'ok' }),
      detectCaptcha: () => null,
      onRunningChange: (running, reason) => runningChanges.push({ running, reason }),
    });

    controller.setRunning(true);
    await flushMicrotasks();

    // Initial poll is still in-flight (lastPollAt === undefined, pendingActivities === [])
    controller.updateConfig(makeConfig({ intervalSec: 5 }), [t1Key, t2Key]);

    expect(controller.getSnapshot().running).toBe(true);
    expect(controller.getSnapshot().status).toBe('running');
    expect(runningChanges).toEqual([]);

    // Once initial poll resolves with pending bags, controller schedules launch using updated config
    resolveInitialPoll({
      ok: true,
      pending: [makeBag('bag_1', '10元红包')],
      running: [],
    });
    await flushMicrotasks();

    expect(controller.getSnapshot().running).toBe(true);
    expect(controller.getSnapshot().status).toBe('waiting');
    expect(runningChanges).toEqual([]);

    controller.destroy();
  });

  it('replaces luckyBagCopyLogs cleanly via setCopyLogs on store switch without leaking prior store logs', async () => {
    const storeALogs: LiveAutomationLocalRuntime['luckyBagCopyLogs'] = [
      {
        id: 'storeA_1',
        timestamp: 1000,
        prizeName: '店铺A红包',
        requestedCount: 3,
        succeededCount: 3,
        failedCount: 0,
        status: 'done',
      },
    ];
    const storeBLogs: LiveAutomationLocalRuntime['luckyBagCopyLogs'] = [
      {
        id: 'storeB_1',
        timestamp: 2000,
        prizeName: '店铺B红包',
        requestedCount: 2,
        succeededCount: 2,
        failedCount: 0,
        status: 'done',
      },
    ];
    const onCopyLogsChange = vi.fn();

    const controller = new AutoLuckyBagController({
      initialConfig: makeConfig(),
      initialCopyLogs: storeALogs,
      initialLiveStatus: '直播中',
      fetchSnapshot: async () => ({ ok: true, pending: [], running: [] }),
      copyActivity: (_activityId, _count, _onProgress, signal) =>
        new Promise((resolve) => {
          signal?.addEventListener(
            'abort',
            () => {
              resolve({ succeeded: 1, failed: 0, aborted: true });
            },
            { once: true },
          );
        }),
      onCopyLogsChange,
      detectCaptcha: () => null,
    });

    expect(controller.getSnapshot().copyLogs.map((l) => l.id)).toEqual(['storeA_1']);

    // Start an abort-sensitive copy under Store A, then switch to Store B mid-flight
    const copyPromise = controller.batchCopy('bag_a', '店铺A红包', 3);
    await flushMicrotasks();

    // Synchronously clear logs (bumping copyLogsEpoch) BEFORE aborting, then flush microtasks
    // before Store B's async storage read resolves
    controller.setCopyLogs([]);
    controller.abortBatchCopy();
    await copyPromise;
    await flushMicrotasks();

    expect(onCopyLogsChange).not.toHaveBeenCalled();
    expect(controller.getSnapshot().copyLogs).toEqual([]);
    expect(controller.getSnapshot().batchCopyProgress).toBeUndefined();

    // Now Store B's storage read resolves and populates Store B's logs cleanly
    controller.setCopyLogs(storeBLogs);
    expect(controller.getSnapshot().copyLogs.map((l) => l.id)).toEqual(['storeB_1']);
    expect(onCopyLogsChange).not.toHaveBeenCalled();

    controller.destroy();
  });

  it('rejects live-control:<shopName> placeholder room IDs and stops non-persistent controllers on room1 -> room2 after initial seed', async () => {
    expect(isPlaceholderRoomId('live-control:振林家具旗舰店')).toBe(true);
    expect(isPlaceholderRoomId('live_control:测试店')).toBe(true);
    expect(isPlaceholderRoomId('room_1')).toBe(false);

    const t1Key = '10元红包|评论666|5|10|1';
    const bagRunningChanges: Array<{ running: boolean; reason: string }> = [];
    const bagCtrl = new AutoLuckyBagController({
      initialConfig: makeConfig({ persistent: false }),
      initialSelectedTemplateKeys: [t1Key],
      initialRoomId: '',
      initialLiveStatus: '直播中',
      fetchSnapshot: async () => ({
        ok: true,
        pending: [makeBag('bag_1', '10元红包')],
        running: [],
      }),
      launchActivity: async () => ({ ok: true, message: 'ok' }),
      detectCaptcha: () => null,
      onRunningChange: (running, reason) => bagRunningChanges.push({ running, reason }),
    });

    const commentRunningChanges: Array<{ running: boolean; reason: string }> = [];
    const commentCtrl = new AutoCommentController({
      initialConfig: {
        persistent: false,
        intervalSec: 60,
        cycleIntervalSec: 60,
        order: 'sequential',
        activeGroupId: 'g1',
        autoPinIndices: [],
      },
      initialGroups: [{ id: 'g1', name: '默认组', items: ['欢迎来到直播间'], updatedAt: 1 }],
      initialRoomId: '',
      initialLiveStatus: '直播中',
      publishComment: async () => ({ ok: true, message: 'ok' }),
      detectCaptcha: () => null,
      onRunningChange: (running, reason) => commentRunningChanges.push({ running, reason }),
    });

    bagCtrl.setRunning(true);
    commentCtrl.setRunning(true);
    await flushMicrotasks();

    // Placeholder room ID before bridgeCurRoomId must be completely ignored
    bagCtrl.onRoomChanged('live-control:振林家具旗舰店');
    commentCtrl.onRoomChanged('live-control:振林家具旗舰店');
    expect(bagCtrl.getSnapshot().running).toBe(true);
    expect(commentCtrl.getSnapshot().running).toBe(true);

    // First real room seed sets internal roomId without stopping active loops
    bagCtrl.onRoomChanged('room_1');
    commentCtrl.onRoomChanged('room_1');
    expect(bagCtrl.getSnapshot().running).toBe(true);
    expect(commentCtrl.getSnapshot().running).toBe(true);

    // Placeholder emitted on reload/re-render must NOT trigger a transition out of room_1
    bagCtrl.onRoomChanged('live-control:振林家具旗舰店');
    commentCtrl.onRoomChanged('live-control:振林家具旗舰店');
    expect(bagCtrl.getSnapshot().running).toBe(true);
    expect(commentCtrl.getSnapshot().running).toBe(true);

    // Real SPA transition room_1 -> room_2 must stop non-persistent controllers
    bagCtrl.onRoomChanged('room_2');
    commentCtrl.onRoomChanged('room_2');
    expect(bagCtrl.getSnapshot().running).toBe(false);
    expect(commentCtrl.getSnapshot().running).toBe(false);
    expect(bagRunningChanges).toEqual([{ running: false, reason: 'room_changed_non_persistent' }]);
    expect(commentRunningChanges).toEqual([
      { running: false, reason: 'room_changed_non_persistent' },
    ]);

    bagCtrl.destroy();
    commentCtrl.destroy();
  });
});

describe('confirmModalIfShown ancestor dialog protection', () => {
  class FakeEl {
    textContent: string;
    hidden = false;
    private readonly attrs = new Map<string, string>();
    private readonly childrenList: FakeEl[] = [];
    private readonly buttonsList: FakeEl[] = [];
    public clicks = 0;

    constructor(text = '', attrs: Record<string, string> = {}) {
      this.textContent = text;
      for (const [k, v] of Object.entries(attrs)) {
        this.attrs.set(k, v);
      }
    }

    append(child: FakeEl, isButton = false): FakeEl {
      this.childrenList.push(child);
      if (isButton) this.buttonsList.push(child);
      return child;
    }

    getAttribute(name: string): string | null {
      return this.attrs.get(name) ?? null;
    }

    getBoundingClientRect() {
      return { width: 100, height: 40 };
    }

    contains(other: unknown): boolean {
      if (other === this) return true;
      for (const child of this.childrenList) {
        if (child === other || child.contains(other)) return true;
      }
      return false;
    }

    querySelectorAll(): FakeEl[] {
      const result: FakeEl[] = [];
      const walk = (node: FakeEl) => {
        for (const child of node.childrenList) {
          if (node.buttonsList.includes(child)) {
            result.push(child);
          }
          walk(child);
        }
      };
      walk(this);
      return result;
    }

    click(): void {
      this.clicks += 1;
    }
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('HTMLElement', FakeEl);
    vi.stubGlobal('window', {
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('skips ancestor [role="dialog"] wrapping the drawer and does not click another row button', async () => {
    const outerWrapper = new FakeEl('', { role: 'dialog' });
    const drawer = outerWrapper.append(new FakeEl(''));
    const otherRow = drawer.append(new FakeEl('其他活动'));
    const otherStartBtn = otherRow.append(new FakeEl('开始活动'), true);
    const otherDeleteBtn = otherRow.append(new FakeEl('删除'), true);

    vi.stubGlobal('document', {
      querySelectorAll: () => [outerWrapper],
    });

    const launchConfirmPromise = confirmModalIfShown(
      drawer as unknown as HTMLElement,
      ['确定', '确认', '开始活动'],
    );
    await vi.advanceTimersByTimeAsync(1200);
    expect(await launchConfirmPromise).toBe(false);
    expect(otherStartBtn.clicks).toBe(0);

    const deleteConfirmPromise = confirmModalIfShown(
      drawer as unknown as HTMLElement,
      ['确认删除', '删除', '确定'],
    );
    await vi.advanceTimersByTimeAsync(1200);
    expect(await deleteConfirmPromise).toBe(false);
    expect(otherDeleteBtn.clicks).toBe(0);
  });

  it('still clicks a real separate confirmation modal outside the drawer', async () => {
    const outerWrapper = new FakeEl('', { role: 'dialog' });
    const drawer = outerWrapper.append(new FakeEl(''));
    const otherRowBtn = drawer.append(new FakeEl('开始活动'), true);

    const realModal = new FakeEl('确认开始活动？', { role: 'dialog' });
    const confirmBtn = realModal.append(new FakeEl('确定'), true);

    vi.stubGlobal('document', {
      querySelectorAll: () => [outerWrapper, realModal],
    });

    const p = confirmModalIfShown(drawer as unknown as HTMLElement, ['确定', '确认', '开始活动']);
    await vi.advanceTimersByTimeAsync(600);
    expect(await p).toBe(true);
    expect(otherRowBtn.clicks).toBe(0);
    expect(confirmBtn.clicks).toBe(1);
  });
});

describe('live-control-page-bridge lucky-bag validation & write URL safety', () => {
  it('treats non-zero err_no and errno responses as errors and requires explicit success status in exec response', () => {
    expect(getLuckyBagApiErrorMessage({ err_no: 10001, err_tips: '操作频繁请稍后' })).toBe(
      '10001: 操作频繁请稍后',
    );
    expect(getLuckyBagApiErrorMessage({ errno: 40003, status_msg: '参数非法' })).toBe(
      '40003: 参数非法',
    );
    expect(isLuckyBagApiSuccessJson({ err_no: 10001, err_tips: '操作频繁' })).toBe(false);
    expect(isLuckyBagApiSuccessJson({ errno: 40003, status_msg: '参数非法' })).toBe(false);
    expect(isLuckyBagApiSuccessJson({ err_no: 0, data: {} })).toBe(true);
    expect(isLuckyBagApiSuccessJson({ errno: 0, data: {} })).toBe(true);
    expect(isLuckyBagApiSuccessJson({})).toBe(false);

    const errNoRes = evaluateLuckyBagExecResponse(true, 200, {
      err_no: 10001,
      err_tips: '触发风控校验',
    });
    expect(errNoRes.ok).toBe(false);
    expect(errNoRes.fallbackRequired).toBe(true);
    expect(errNoRes.message).toContain('10001');
    expect(errNoRes.message).toContain('触发风控校验');

    const missingKeyRes = evaluateLuckyBagExecResponse(true, 200, { data: { ok: true } });
    expect(missingKeyRes.ok).toBe(false);
    expect(missingKeyRes.fallbackRequired).toBe(true);

    const okRes = evaluateLuckyBagExecResponse(true, 200, { err_no: 0, data: {} });
    expect(okRes.ok).toBe(true);
  });

  it('skips capturing write templates whose URL query string or path contains the captured activityId', () => {
    const unsafeQueryTpl = buildCapturedWriteTemplate(
      'POST',
      '/api/buyin/marketing/draw/start?_bid=mcenter_buyin&activity_id=751234567890',
      'application/json',
      { activity_id: '751234567890' },
      { err_no: 0, data: {} },
    );
    expect(unsafeQueryTpl).toBeNull();

    const unsafePathTpl = buildCapturedWriteTemplate(
      'POST',
      '/api/buyin/marketing/draw/start/751234567890',
      'application/json',
      { activity_id: '751234567890' },
      { code: 0, data: {} },
    );
    expect(unsafePathTpl).toBeNull();

    const safeTpl = buildCapturedWriteTemplate(
      'POST',
      '/api/buyin/marketing/draw/start?_bid=mcenter_buyin&from_platform=pc&a_bogus=stale1&X-Bogus=stale2&x_bogus=stale3&msToken=tok&verifyFp=vfp&fp=fp1&_signature=sig&s_v_web_id=webid',
      'application/json',
      {
        activity_id: '751234567890',
        omp_activity_id: 'omp_old',
        product_id: 'prod_old',
        scene: 1,
      },
      { err_no: 0, data: {} },
    );
    expect(safeTpl).not.toBeNull();
    expect(safeTpl?.action).toBe('launch');
    expect(safeTpl?.activityIdField).toBe('activity_id');
    expect(safeTpl?.url).toBe('/api/buyin/marketing/draw/start?_bid=mcenter_buyin&from_platform=pc');

    // Replay body refreshes omp_activity_id and product_id from target draw metadata
    const replayedWithMeta = buildCapturedReplayBody(safeTpl!, '759999999999', {
      ompActivityId: 'omp_new',
      productId: 'prod_new',
    });
    expect(replayedWithMeta).toEqual({
      activity_id: '759999999999',
      omp_activity_id: 'omp_new',
      product_id: 'prod_new',
      scene: 1,
    });

    const replayedWithoutProduct = buildCapturedReplayBody(safeTpl!, '759999999998', {
      ompActivityId: '0',
      productId: '',
    });
    expect(replayedWithoutProduct).toEqual({
      activity_id: '759999999998',
      omp_activity_id: '0',
      scene: 1,
    });
  });

  it('extracts data.draws and normalizes real redpack_prize_info pending & running draw/search fixtures', () => {
    const pendingResp = {
      st: 0,
      code: 0,
      msg: '',
      data: {
        total: 85,
        draws: [
          {
            activity_id: '7724252150959997219',
            act_status: 1,
            open_time_info: { open_time_duration: 600, open_time: 1798459100 },
            limit_win_num: 1,
            condition: '所有用户，评论"双十二返场，年末最后一场大促！"',
            task_meta_info: {
              comment_task_info: { comment_info: '双十二返场，年末最后一场大促！' },
            },
            start_time: 1798458500,
            end_time: 1798459100,
            prize_info: { prize_id: '', prize_name: '', price: 0, prize_num: 0, img_url: '' },
            redpack_prize_info: {
              prize_id: '7724252150960013603',
              redpack_amount: 1000,
              redpack_name: '10元店铺红包',
              img_url: 'https://p9-piu.byteimg.com/redpack.png',
            },
          },
        ],
      },
    };

    const { list, total } = extractLuckyBagListAndTotal(pendingResp);
    expect(total).toBe(85);
    expect(list).toHaveLength(1);
    expect(extractLuckyBagList(pendingResp)).toHaveLength(1);

    const nowMs = 1798458800 * 1000;
    const normalizedPending = normalizeLuckyBagRawItem(list[0], 1, nowMs);
    expect(normalizedPending).toMatchObject({
      activityId: '7724252150959997219',
      prizeId: '7724252150960013603',
      prizeName: '10元店铺红包',
      prizeImageUrl: 'https://p9-piu.byteimg.com/redpack.png',
      prizeValueYuan: 10,
      prizeCount: 1,
      drawDurationMin: 10,
      conditionText: '所有用户，评论"双十二返场，年末最后一场大促！"',
      actStatus: 1,
      startTimeMs: 1798458500 * 1000,
      endTimeMs: 1798459100 * 1000,
    });
    expect(normalizedPending?.countdownSec).toBeUndefined();

    // Running fixture (act_status = 2) with empty `condition` falling back to task_meta_info
    const runningResp = {
      st: 0,
      code: 0,
      msg: '',
      data: {
        total: 1,
        draws: [
          {
            activity_id: '7724252150959997220',
            act_status: 2,
            open_time_info: { open_time_duration: 600, open_time: 1798459100 },
            limit_win_num: 1,
            condition: '',
            task_meta_info: {
              comment_task_info: { comment_info: '双十二返场，年末最后一场大促！' },
            },
            start_time: 1798458500,
            end_time: 0,
            prize_info: { prize_id: '', prize_name: '', price: 0, prize_num: 0, img_url: '' },
            redpack_prize_info: {
              prize_id: '7724252150960013604',
              redpack_amount: 1000,
              redpack_name: '10元店铺红包',
              img_url: 'https://p9-piu.byteimg.com/redpack2.png',
            },
          },
        ],
      },
    };

    const runningList = extractLuckyBagList(runningResp);
    expect(runningList).toHaveLength(1);
    const normalizedRunning = normalizeLuckyBagRawItem(runningList[0], 2, nowMs);
    expect(normalizedRunning).toMatchObject({
      activityId: '7724252150959997220',
      prizeId: '7724252150960013604',
      prizeName: '10元店铺红包',
      prizeValueYuan: 10,
      prizeCount: 1,
      drawDurationMin: 10,
      conditionText: '双十二返场，年末最后一场大促！',
      actStatus: 2,
      endTimeMs: 1798459100 * 1000,
      countdownSec: 300,
    });
    expect(normalizedRunning?.countdownSec).toBeGreaterThan(0);

    // Physical gift draw using prize_info fields
    const physicalItem = normalizeLuckyBagRawItem(
      {
        activity_id: '7724252150959997221',
        act_status: 1,
        open_time_info: { open_time_duration: 300 },
        limit_win_num: 1,
        condition: '评论领取好礼',
        prize_info: {
          prize_id: 'p_gift_1',
          prize_name: '实木衣架礼盒',
          price: 2990,
          prize_num: 3,
          img_url: 'https://p9-piu.byteimg.com/gift.png',
        },
        redpack_prize_info: {
          prize_id: '',
          redpack_amount: 0,
          redpack_name: '',
          img_url: '',
        },
      },
      1,
      nowMs,
    );
    expect(physicalItem).toMatchObject({
      activityId: '7724252150959997221',
      prizeId: 'p_gift_1',
      prizeName: '实木衣架礼盒',
      prizeImageUrl: 'https://p9-piu.byteimg.com/gift.png',
      prizeValueYuan: 29.9,
      prizeCount: 3,
      drawDurationMin: 5,
    });
  });

  it('builds verified draw/create payloads for redpack and physical lucky bags while stripping task IDs', () => {
    const redpackRaw = {
      activity_id: '7724252150959997219',
      task_type: 99,
      task_meta_info: {
        sub_task_id: 'st_999',
        task_meta_id: 'tm_888',
        comment_task_info: {
          sub_task_id: 'st_inner_1',
          task_meta_id: 'tm_inner_1',
          comment_info: '双十二返场，年末最后一场大促！',
          priority: 0,
        },
      },
      open_time_type: 1,
      open_time_info: {
        open_time_duration: 600,
        open_time: 1798459100,
      },
      limit_user_num: 1,
      limit_win_num: 1,
      act_type: 20,
      is_new_draw_activity: true,
      draw_user: {
        draw_user_type: 1,
        level_limit: 0,
      },
      redpack_prize_info: {
        prize_id: '7724252150960013603',
        redpack_amount: 1000,
        redpack_valid_days: 3,
        redpack_name: '10元店铺红包',
      },
      draw_play_template: 1,
      omp_activity_id: '',
    };

    const redpackPayload = buildLuckyBagCreatePayloadFromRaw(redpackRaw);
    expect(redpackPayload).toEqual({
      activity_id: '0',
      task_type: 99,
      task_meta_info: {
        comment_task_info: {
          comment_info: '双十二返场，年末最后一场大促！',
          priority: 30,
        },
      },
      open_time_type: 1,
      open_time_info: {
        open_time_duration: 600,
        open_time: 946656000,
      },
      limit_user_num: 1,
      limit_win_num: 1,
      rel_product_id: '0',
      act_type: 20,
      right_circulate_id: '',
      is_new_draw_activity: true,
      draw_user: { draw_user_type: 1 },
      allow_protocol: true,
      redpack_prize_info: {
        redpack_amount: 1000,
        redpack_valid_days: 3,
      },
      from_page: 'pc',
      play_template: 1,
      prize_meta_info_list: [
        {
          rel_product_id: '0',
          right_circulate_id: '',
          redpack_prize_info: { redpack_amount: 0 },
          limit_user_num: 1,
          limit_win_num: 1,
          prize_type: 1,
          level: 1,
        },
        {
          rel_product_id: '0',
          right_circulate_id: '',
          redpack_prize_info: { redpack_amount: 0 },
          limit_user_num: 1,
          limit_win_num: 1,
          prize_type: 1,
          level: 2,
        },
        {
          rel_product_id: '0',
          right_circulate_id: '',
          redpack_prize_info: { redpack_amount: 0 },
          limit_user_num: 1,
          limit_win_num: 1,
          prize_type: 1,
          level: 3,
        },
      ],
      omp_activity_id: '0',
    });

    // Physical/product prize payload with non-99 task_type and non-zero level_limit
    const physicalRaw = {
      activity_id: '7724252150959997888',
      task_type: 12,
      task_meta_info: {
        sub_task_id: 'st_phys',
        comment_task_info: {
          comment_info: '想要衣架',
          priority: 50,
        },
        fans_club_task_info: {
          task_meta_id: 'tm_fans',
          join_fans_club: true,
        },
      },
      open_time_type: 1,
      open_time_info: { open_time_duration: 300 },
      limit_user_num: 3,
      limit_win_num: 3,
      act_type: 1,
      draw_user: { draw_user_type: 2, level_limit: 5 },
      is_new_draw_activity: true,
      prize_info: {
        rel_product_id: '3805505036281315436',
        prize_id: 'p_gift_99',
        prize_num: 3,
        prize_name: '胡桃木衣架礼盒',
      },
      omp_activity_id: 'omp_123',
      play_template: 1,
    };
    const physicalPayload = buildLuckyBagCreatePayloadFromRaw(physicalRaw);
    expect(physicalPayload).toMatchObject({
      activity_id: '0',
      task_type: 12,
      task_meta_info: {
        comment_task_info: { comment_info: '想要衣架', priority: 50 },
        fans_club_task_info: { join_fans_club: true },
      },
      open_time_info: { open_time_duration: 300, open_time: 946656000 },
      limit_user_num: 3,
      limit_win_num: 3,
      rel_product_id: '3805505036281315436',
      act_type: 1,
      draw_user: { draw_user_type: 2, level_limit: 5 },
      omp_activity_id: 'omp_123',
      prize_info: {
        rel_product_id: '3805505036281315436',
        prize_id: 'p_gift_99',
        prize_num: 3,
        prize_name: '胡桃木衣架礼盒',
      },
    });
    expect(physicalPayload?.redpack_prize_info).toBeUndefined();

    // Missing prize info returns null
    expect(buildLuckyBagCreatePayloadFromRaw({ activity_id: '123' })).toBeNull();

    // Create response requires BOTH API success status AND non-empty data.activity_id
    expect(
      evaluateLuckyBagCreateResponse(true, 200, {
        st: 0,
        code: 0,
        data: { activity_id: '7724259999999' },
      }),
    ).toMatchObject({ ok: true });
    expect(
      evaluateLuckyBagCreateResponse(true, 200, {
        st: 0,
        code: 0,
        data: {},
      }),
    ).toMatchObject({ ok: false, fallbackRequired: false });
    expect(
      evaluateLuckyBagCreateResponse(true, 200, {
        st: 10002,
        msg: '余额不足',
      }),
    ).toMatchObject({ ok: false, fallbackRequired: false });
  });
});

describe('live-control-luckybag-actions honest copy/delete & post-mutation settle delay', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('copyLuckyBagActivity never fakes success via broken drawer fallback when bridge copy fails', async () => {
    const listeners: Array<(ev: MessageEvent) => void> = [];
    const drawerBtnClicks = vi.fn();
    const fakeWindow = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      addEventListener: (type: string, cb: (ev: MessageEvent) => void) => {
        if (type === 'message') listeners.push(cb);
      },
      removeEventListener: (type: string, cb: (ev: MessageEvent) => void) => {
        if (type === 'message') {
          const idx = listeners.indexOf(cb);
          if (idx >= 0) listeners.splice(idx, 1);
        }
      },
      postMessage: (msg: { source?: string; type?: string; requestId?: string }) => {
        if (msg?.source === 'jjzl-ext-req' && msg.type === 'EXEC_LUCKY_BAG_ACTION') {
          queueMicrotask(() => {
            for (const cb of [...listeners]) {
              cb({
                source: fakeWindow,
                data: {
                  source: 'jjzl-ext-res',
                  type: 'EXEC_LUCKY_BAG_ACTION',
                  requestId: msg.requestId,
                  // Even if fallbackRequired were true, copy must NEVER click drawer "复制"
                  payload: { ok: false, fallbackRequired: true, message: 'draw/create failed' },
                },
              } as unknown as MessageEvent);
            }
          });
        }
      },
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    };

    const querySelectorAll = vi.fn(() => {
      drawerBtnClicks();
      return [];
    });
    vi.stubGlobal('window', fakeWindow);
    vi.stubGlobal('document', { querySelectorAll });

    const res = await copyLuckyBagActivity('7724252150959997219', 2, undefined, undefined, {
      delayMs: 0,
    });
    expect(res).toEqual({ succeeded: 0, failed: 2, aborted: false });
    expect(drawerBtnClicks).not.toHaveBeenCalled();

    // Also verify deleteLuckyBagActivities respects fallbackRequired: false without touching drawer
    listeners.length = 0;
    fakeWindow.postMessage = (msg: { source?: string; type?: string; requestId?: string }) => {
      if (msg?.source === 'jjzl-ext-req' && msg.type === 'EXEC_LUCKY_BAG_ACTION') {
        queueMicrotask(() => {
          for (const cb of [...listeners]) {
            cb({
              source: fakeWindow,
              data: {
                source: 'jjzl-ext-res',
                type: 'EXEC_LUCKY_BAG_ACTION',
                requestId: msg.requestId,
                payload: { ok: false, fallbackRequired: false, message: 'delete api denied' },
              },
            } as unknown as MessageEvent);
          }
        });
      }
    };
    const delRes = await deleteLuckyBagActivities(['7724252150959997219'], undefined, {
      delayMs: 0,
    });
    expect(delRes).toEqual({ succeeded: 0, failed: 1 });
    expect(drawerBtnClicks).not.toHaveBeenCalled();
  });

  it('waits min(900, verifyDelayMs) before refreshNow after successful batchCopy and batchDelete', async () => {
    vi.useFakeTimers();
    const fetchSnapshot = vi.fn(async () => ({
      ok: true,
      pending: [],
      running: [],
    }));

    const controller = new AutoLuckyBagController({
      initialConfig: makeConfig(),
      initialLiveStatus: '直播中',
      verifyDelayMs: 1500,
      fetchSnapshot,
      copyActivity: async () => ({ succeeded: 2, failed: 0, aborted: false }),
      deleteActivities: async () => ({ succeeded: 1, failed: 0 }),
      detectCaptcha: () => null,
    });

    const copyPromise = controller.batchCopy('bag_1', '10元红包', 2);
    await flushMicrotasks();
    // Must wait 900ms before calling refreshNow()
    expect(fetchSnapshot).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(899);
    await flushMicrotasks();
    expect(fetchSnapshot).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await copyPromise;
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);

    const delPromise = controller.batchDelete(['bag_1']);
    await flushMicrotasks();
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(899);
    await flushMicrotasks();
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await delPromise;
    expect(fetchSnapshot).toHaveBeenCalledTimes(2);

    controller.destroy();
  });

  it('recovers via pendingPoll when epoch changes during pollInFlight (setRunning toggle or offline->online)', async () => {
    vi.useFakeTimers();
    const t1Key = '10元红包|评论666|5|10|1';
    const resolvers: Array<(snap: LuckyBagSnapshotResult) => void> = [];
    let fetchCalls = 0;

    const controller = new AutoLuckyBagController({
      initialConfig: makeConfig({ intervalSec: 3 }),
      initialSelectedTemplateKeys: [t1Key],
      initialLiveStatus: '直播中',
      fetchSnapshot: () => {
        fetchCalls += 1;
        return new Promise<LuckyBagSnapshotResult>((resolve) => {
          resolvers.push(resolve);
        });
      },
      launchActivity: async () => ({ ok: true, message: 'ok' }),
      detectCaptcha: () => null,
    });

    // Poll #1 starts and hangs in-flight
    controller.setRunning(true);
    await flushMicrotasks();
    expect(fetchCalls).toBe(1);

    // Toggle off & back on while Poll #1 is still in-flight -> sets pendingPoll
    controller.setRunning(false);
    controller.setRunning(true);
    await flushMicrotasks();
    expect(fetchCalls).toBe(1);

    // Poll #1 finally settles (stale epoch!) -> pendingPoll MUST immediately trigger Poll #2
    resolvers[0]({ ok: true, pending: [makeBag('bag_1', '10元红包')], running: [] });
    await flushMicrotasks();
    expect(fetchCalls).toBe(2);

    // Poll #2 resolves -> schedules slot wait timer cleanly
    resolvers[1]({ ok: true, pending: [makeBag('bag_1', '10元红包')], running: [] });
    await flushMicrotasks();
    expect(controller.getSnapshot().status).toBe('waiting');
    expect(controller.getSnapshot().nextActionAt).toBeDefined();

    controller.destroy();
  });

  it('trips 3-failure circuit breaker when post-launch verification repeatedly fails to confirm bag in running list', async () => {
    vi.useFakeTimers();
    const t1Key = '10元红包|评论666|5|10|1';
    const pending: LuckyBagActivityRaw[] = [
      makeBag('bag_1', '10元红包'),
      makeBag('bag_2', '10元红包'),
      makeBag('bag_3', '10元红包'),
    ];
    const runningChanges: Array<{ running: boolean; reason: string }> = [];
    const launches: string[] = [];

    const controller = new AutoLuckyBagController({
      initialConfig: makeConfig({ mode: 'single_loop', maxConcurrent: 1, intervalSec: 3 }),
      initialSelectedTemplateKeys: [t1Key],
      initialLiveStatus: '直播中',
      fetchSnapshot: async () => ({
        ok: true,
        pending: pending.map((p) => ({ ...p })),
        // Server never moves launched bag into running!
        running: [],
      }),
      launchActivity: async (id) => {
        launches.push(id);
        return { ok: true, verified: false, message: 'launched' };
      },
      detectCaptcha: () => null,
      onRunningChange: (running, reason) => runningChanges.push({ running, reason }),
    });

    controller.setRunning(true);
    await flushMicrotasks();

    // Attempt 1: 3s slot wait -> launch bag_1 -> 1.5s verify fails to confirm -> consecutiveFailures=1
    await vi.advanceTimersByTimeAsync(3000);
    await flushMicrotasks();
    expect(launches).toEqual(['bag_1']);
    await vi.advanceTimersByTimeAsync(1500);
    await flushMicrotasks();
    expect(controller.getSnapshot().consecutiveFailures).toBe(1);
    expect(controller.getSnapshot().running).toBe(true);

    // Attempt 2: bag_1 is still in recentlyAttemptedIds (TTL 30s) -> after 30s or immediate? Wait:
    // In single_loop with maxConcurrent=1, recentlyAttemptedIds counts toward activeIds (size=1 >= 1),
    // so once 30s TTL expires, bag_1 becomes eligible again (or bag_2). Advance 30s + poll + 3s + 1.5s.
    await vi.advanceTimersByTimeAsync(35_000);
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(3000);
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(1500);
    await flushMicrotasks();
    expect(controller.getSnapshot().consecutiveFailures).toBe(2);
    expect(controller.getSnapshot().running).toBe(true);

    // Attempt 3: trips 3-failure breaker
    await vi.advanceTimersByTimeAsync(35_000);
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(3000);
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(1500);
    await flushMicrotasks();

    expect(controller.getSnapshot().consecutiveFailures).toBe(3);
    expect(controller.getSnapshot().running).toBe(false);
    expect(controller.getSnapshot().status).toBe('error_paused');
    expect(runningChanges).toEqual([{ running: false, reason: 'circuit_breaker' }]);

    controller.destroy();
  });

  it('keeps 已下播 / 已结束 offline, ignores undefined liveStatus, and skips exhaustion auto-stop when snapshot is truncated', async () => {
    vi.useFakeTimers();
    const t1Key = '10元红包|评论666|5|10|1';
    const logs: Array<{ level: string; message: string }> = [];
    const runningChanges: Array<{ running: boolean; reason: string }> = [];
    const fetchSnapshot = vi.fn(async (): Promise<LuckyBagSnapshotResult> => ({
      ok: true,
      pending: [],
      running: [],
      truncated: true,
    }));

    const controller = new AutoLuckyBagController({
      initialConfig: makeConfig({ mode: 'multi_loop', maxConcurrent: 2, intervalSec: 3 }),
      initialSelectedTemplateKeys: [t1Key],
      initialLiveStatus: '已下播',
      fetchSnapshot,
      launchActivity: async () => ({ ok: true, message: 'ok' }),
      detectCaptcha: () => null,
      onLog: (level, message) => logs.push({ level, message }),
      onRunningChange: (running, reason) => runningChanges.push({ running, reason }),
    });

    controller.setRunning(true);
    await flushMicrotasks();
    expect(controller.getSnapshot().status).toBe('paused_offline');
    expect(fetchSnapshot).not.toHaveBeenCalled();

    // Undefined / blank liveStatus must NOT wake paused_offline
    controller.setLiveStatus(undefined);
    controller.setLiveStatus('  ');
    await flushMicrotasks();
    expect(controller.getSnapshot().status).toBe('paused_offline');
    expect(fetchSnapshot).not.toHaveBeenCalled();

    // Wake up on 直播中 -> receives truncated empty snapshot -> must NOT auto-stop as exhausted!
    controller.setLiveStatus('直播中');
    await flushMicrotasks();
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot().running).toBe(true);
    expect(controller.getSnapshot().status).toBe('running');
    expect(runningChanges).toEqual([]);
    expect(logs.some((l) => l.level === 'warn' && l.message.includes('已截断'))).toBe(true);

    // Going to 已结束 pauses offline again
    controller.setLiveStatus('已结束');
    await flushMicrotasks();
    expect(controller.getSnapshot().status).toBe('paused_offline');

    controller.destroy();
  });

  it('keeps DRAW_CACHE_MAX_SIZE >= 600 above LUCKY_BAG_MAX_PENDING and handles exact-cap truncation boundary', () => {
    expect(DRAW_CACHE_MAX_SIZE).toBeGreaterThanOrEqual(600);
    expect(DRAW_CACHE_MAX_SIZE).toBeGreaterThan(LUCKY_BAG_MAX_PENDING);

    // Exact 500 total across 25 full pages of 20 must NOT be misflagged as truncated
    expect(isLuckyBagSnapshotTruncatedAtCap(500, 500, 20)).toBe(false);
    // Total strictly greater than pending count IS truncated
    expect(isLuckyBagSnapshotTruncatedAtCap(500, 501, 20)).toBe(true);
    // When server omits total, full page implies possible truncation while short page does not
    expect(isLuckyBagSnapshotTruncatedAtCap(500, undefined, 20)).toBe(true);
    expect(isLuckyBagSnapshotTruncatedAtCap(500, undefined, 15)).toBe(false);
  });
});
