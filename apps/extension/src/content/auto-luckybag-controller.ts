import {
  applyRoomSessionTransition,
  buildLuckyBagTemplateKey,
  createDefaultLiveAutomationConfig,
  createDefaultLiveAutomationLocalRuntime,
  generateId,
  groupLuckyBagsByTemplate,
  isPlaceholderRoomId,
  selectNextLuckyBagToLaunch,
  type AutoLuckyBagRuntimeSnapshot,
  type AutoLuckyBagTemplateConfig,
  type LiveAutomationConfig,
  type LiveAutomationLocalRuntime,
  type LuckyBagActivityRaw,
  type LuckyBagTemplateGroup,
} from '@douyin-assistant/shared';
import { detectLiveControlCaptcha } from './auto-comment-controller.js';
import {
  copyLuckyBagActivity,
  deleteLuckyBagActivities,
  fetchLuckyBagSnapshot,
  launchLuckyBagActivity,
} from './live-control-luckybag-actions.js';

export const LUCKY_BAG_NORMAL_POLL_MS = 5000;
export const LUCKY_BAG_NEAR_EXPIRY_POLL_MS = 1500;
export const LUCKY_BAG_NEAR_EXPIRY_THRESHOLD_MS = 3000;
export const LUCKY_BAG_POST_LAUNCH_VERIFY_MS = 1500;
export const LUCKY_BAG_RECENT_ATTEMPT_TTL_MS = 30_000;
export const LUCKY_BAG_MAX_CONSECUTIVE_FAILURES = 3;
export const LUCKY_BAG_MAX_COPY_LOGS = 50;
export const LUCKY_BAG_EXHAUSTED_MESSAGE = '循环福袋已用尽，自动发福袋开关已自动关闭';

export type LuckyBagCopyLogEntry = LiveAutomationLocalRuntime['luckyBagCopyLogs'][number];

export interface LuckyBagSnapshotResult {
  ok: boolean;
  pending: LuckyBagActivityRaw[];
  running: LuckyBagActivityRaw[];
  truncated?: boolean;
  error?: string;
}

export interface AutoLuckyBagControllerDeps {
  initialConfig?: AutoLuckyBagTemplateConfig;
  initialSelectedTemplateKeys?: string[];
  initialCopyLogs?: LiveAutomationLocalRuntime['luckyBagCopyLogs'];
  initialRoomId?: string;
  initialLiveStatus?: string;
  fetchSnapshot?: () => Promise<LuckyBagSnapshotResult>;
  launchActivity?: (
    activityId: string,
  ) => Promise<{ ok: boolean; verified?: boolean; message: string }>;
  copyActivity?: (
    activityId: string,
    count: number,
    onProgress?: (p: { done: number; total: number; failed: number }) => void,
    signal?: AbortSignal,
  ) => Promise<{ succeeded: number; failed: number; aborted: boolean }>;
  deleteActivities?: (
    activityIds: string[],
    signal?: AbortSignal,
  ) => Promise<{ succeeded: number; failed: number }>;
  detectCaptcha?: () => string | null;
  onSnapshot?: (snapshot: AutoLuckyBagRuntimeSnapshot) => void;
  onLog?: (level: 'info' | 'warn' | 'error', message: string) => void;
  onToast?: (message: string, isError?: boolean) => void;
  onRunningChange?: (running: boolean, reason: string) => void;
  onCopyLogsChange?: (logs: LiveAutomationLocalRuntime['luckyBagCopyLogs']) => void;
  onRoomTransition?: (
    nextRoomId: string,
    info: { previousRoomId: string; runningAfter: boolean; persistent: boolean },
  ) => void;
  verifyDelayMs?: number;
  now?: () => number;
  setTimeoutFn?: (cb: () => void, ms: number) => unknown;
  clearTimeoutFn?: (handle: unknown) => void;
}

function isOfflineStatus(liveStatus?: string): boolean {
  const s = String(liveStatus || '').trim();
  return s.includes('未开播') || s.includes('已下播') || s.includes('已结束');
}

function normalizeEffectiveConfig(config: AutoLuckyBagTemplateConfig): AutoLuckyBagTemplateConfig {
  const mode =
    config.mode === 'single_loop' || config.mode === 'multi_loop' || config.mode === 'list_loop'
      ? config.mode
      : 'multi_loop';
  const intervalRaw = Number(config.intervalSec);
  const intervalSec = Number.isFinite(intervalRaw)
    ? Math.min(120, Math.max(1, Math.round(intervalRaw)))
    : 3;
  const maxRaw = Number(config.maxConcurrent);
  const maxConcurrent =
    mode === 'multi_loop'
      ? Number.isFinite(maxRaw)
        ? Math.min(2, Math.max(1, Math.round(maxRaw)))
        : 2
      : 1;
  return {
    persistent: Boolean(config.persistent),
    intervalSec,
    mode,
    maxConcurrent,
  };
}

function sanitizeTemplateKeys(keys: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of keys || []) {
    const clean = String(raw || '').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    result.push(clean);
  }
  return result;
}

/**
 * 自动发福袋控制器：支持多福袋循环（硬上限 <= 2）、单循环、按列表循环，
 * 具备 5s/1.5s 临期自适应轮询、slot 空位延迟复核、in-flight + 30s TTL 防重发、
 * 1.5s 投放确认、用尽自动关停、未开播挂起、3 次失败/验证码熔断及批量复制/删除。
 */
export class AutoLuckyBagController {
  private config: AutoLuckyBagTemplateConfig;
  private selectedTemplateKeys: string[];
  private roomId: string;
  private liveStatus?: string;

  private running = false;
  private status: AutoLuckyBagRuntimeSnapshot['status'] = 'idle';
  private pendingActivities: LuckyBagActivityRaw[] = [];
  private runningActivities: LuckyBagActivityRaw[] = [];
  private templateGroups: LuckyBagTemplateGroup[] = [];
  private inFlightActivityIds = new Set<string>();
  private recentlyAttemptedIds = new Map<string, number>();
  private launchedCount = 0;
  private consecutiveFailures = 0;
  private lastPollAt?: number;
  private nextActionAt?: number;
  private batchCopyProgress?: AutoLuckyBagRuntimeSnapshot['batchCopyProgress'];
  private copyLogs: LiveAutomationLocalRuntime['luckyBagCopyLogs'];
  private lastError?: string;

  private pollTimerHandle: unknown = null;
  private slotWaitTimerHandle: unknown = null;
  private verifyTimerHandles = new Set<unknown>();
  private settleResolvers = new Set<() => void>();
  private verifyingActivityIds = new Set<string>();
  private pollInFlight = false;
  private pendingPoll = false;
  private launchInFlight = false;
  private lastSnapshotTruncated = false;
  private epoch = 0;
  private copyLogsEpoch = 0;
  private batchCopyAbortController: AbortController | null = null;
  private batchCopyActive = false;
  private batchDeleteAbortController: AbortController | null = null;
  private batchDeleteActive = false;
  private destroyed = false;

  private readonly fetchSnapshotFn: NonNullable<AutoLuckyBagControllerDeps['fetchSnapshot']>;
  private readonly launchActivityFn: NonNullable<AutoLuckyBagControllerDeps['launchActivity']>;
  private readonly copyActivityFn: NonNullable<AutoLuckyBagControllerDeps['copyActivity']>;
  private readonly deleteActivitiesFn: NonNullable<AutoLuckyBagControllerDeps['deleteActivities']>;
  private readonly detectCaptcha: NonNullable<AutoLuckyBagControllerDeps['detectCaptcha']>;
  private readonly onSnapshot?: AutoLuckyBagControllerDeps['onSnapshot'];
  private readonly onLog?: AutoLuckyBagControllerDeps['onLog'];
  private readonly onToast?: AutoLuckyBagControllerDeps['onToast'];
  private readonly onRunningChange?: AutoLuckyBagControllerDeps['onRunningChange'];
  private readonly onCopyLogsChange?: AutoLuckyBagControllerDeps['onCopyLogsChange'];
  private readonly onRoomTransition?: AutoLuckyBagControllerDeps['onRoomTransition'];
  private readonly verifyDelayMs: number;
  private readonly now: () => number;
  private readonly setTimeoutFn: (cb: () => void, ms: number) => unknown;
  private readonly clearTimeoutFn: (handle: unknown) => void;

  constructor(deps: AutoLuckyBagControllerDeps = {}) {
    const defaults = createDefaultLiveAutomationConfig();
    this.config = normalizeEffectiveConfig(deps.initialConfig ?? defaults.autoLuckyBag);
    this.selectedTemplateKeys = sanitizeTemplateKeys(deps.initialSelectedTemplateKeys ?? []);
    this.copyLogs = Array.isArray(deps.initialCopyLogs)
      ? deps.initialCopyLogs.slice(0, LUCKY_BAG_MAX_COPY_LOGS).map((entry) => ({ ...entry }))
      : [];
    this.roomId = String(deps.initialRoomId ?? '').trim();
    this.liveStatus = deps.initialLiveStatus;

    this.fetchSnapshotFn = deps.fetchSnapshot ?? (() => fetchLuckyBagSnapshot());
    this.launchActivityFn = deps.launchActivity ?? ((id) => launchLuckyBagActivity(id));
    this.copyActivityFn =
      deps.copyActivity ??
      ((id, count, onProgress, signal) => copyLuckyBagActivity(id, count, onProgress, signal));
    this.deleteActivitiesFn =
      deps.deleteActivities ?? ((ids, signal) => deleteLuckyBagActivities(ids, signal));
    this.detectCaptcha = deps.detectCaptcha ?? (() => detectLiveControlCaptcha());
    this.onSnapshot = deps.onSnapshot;
    this.onLog = deps.onLog;
    this.onToast = deps.onToast;
    this.onRunningChange = deps.onRunningChange;
    this.onCopyLogsChange = deps.onCopyLogsChange;
    this.onRoomTransition = deps.onRoomTransition;
    this.verifyDelayMs = deps.verifyDelayMs ?? LUCKY_BAG_POST_LAUNCH_VERIFY_MS;
    this.now = deps.now ?? (() => Date.now());
    this.setTimeoutFn = deps.setTimeoutFn ?? ((cb, ms) => globalThis.setTimeout(cb, ms));
    this.clearTimeoutFn =
      deps.clearTimeoutFn ??
      ((handle) => {
        if (handle !== null && handle !== undefined) {
          globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>);
        }
      });
  }

  private getEffectiveMaxConcurrent(): number {
    return this.config.mode === 'multi_loop'
      ? Math.min(2, Math.max(1, this.config.maxConcurrent))
      : 1;
  }

  private clearPollTimer(): void {
    if (this.pollTimerHandle !== null) {
      this.clearTimeoutFn(this.pollTimerHandle);
      this.pollTimerHandle = null;
    }
  }

  private clearSlotWaitTimer(): void {
    if (this.slotWaitTimerHandle !== null) {
      this.clearTimeoutFn(this.slotWaitTimerHandle);
      this.slotWaitTimerHandle = null;
    }
    this.nextActionAt = undefined;
  }

  private clearVerifyTimers(): void {
    for (const handle of this.verifyTimerHandles) {
      this.clearTimeoutFn(handle);
    }
    this.verifyTimerHandles.clear();
    this.verifyingActivityIds.clear();
    for (const resolve of this.settleResolvers) {
      resolve();
    }
    this.settleResolvers.clear();
  }

  private waitForPostMutationSettle(): Promise<void> {
    const settleMs = Math.min(900, Math.max(0, this.verifyDelayMs));
    if (settleMs <= 0 || this.destroyed) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let settled = false;
      let handle: unknown = null;
      const done = () => {
        if (settled) return;
        settled = true;
        if (handle !== null) {
          this.verifyTimerHandles.delete(handle);
          handle = null;
        }
        this.settleResolvers.delete(done);
        resolve();
      };
      this.settleResolvers.add(done);
      handle = this.setTimeoutFn(done, settleMs);
      this.verifyTimerHandles.add(handle);
    });
  }

  private clearAllTimers(): void {
    this.clearPollTimer();
    this.clearSlotWaitTimer();
    this.clearVerifyTimers();
  }

  private emitSnapshot(): void {
    if (this.destroyed) return;
    this.onSnapshot?.(this.getSnapshot());
  }

  private log(level: 'info' | 'warn' | 'error', message: string): void {
    this.onLog?.(level, message);
  }

  private pruneRecentlyAttempted(): void {
    const now = this.now();
    for (const [id, ts] of this.recentlyAttemptedIds.entries()) {
      if (now - ts >= LUCKY_BAG_RECENT_ATTEMPT_TTL_MS) {
        this.recentlyAttemptedIds.delete(id);
      }
    }
  }

  private buildCombinedActiveIds(running: LuckyBagActivityRaw[]): Set<string> {
    this.pruneRecentlyAttempted();
    const combined = new Set<string>(this.inFlightActivityIds);
    const runningIds = new Set(running.map((r) => r.activityId));
    for (const id of this.recentlyAttemptedIds.keys()) {
      if (!runningIds.has(id)) {
        combined.add(id);
      }
    }
    return combined;
  }

  private applySnapshotData(
    pending: LuckyBagActivityRaw[],
    running: LuckyBagActivityRaw[],
    truncated = false,
  ): void {
    this.pendingActivities = pending.map((item) => ({ ...item }));
    this.runningActivities = running.map((item) => ({ ...item }));
    this.templateGroups = groupLuckyBagsByTemplate(this.pendingActivities, this.runningActivities);
    this.lastSnapshotTruncated = Boolean(truncated);
    this.lastPollAt = this.now();
  }

  private computePollIntervalMs(): number {
    const now = this.now();
    for (const bag of this.runningActivities) {
      if (typeof bag.endTimeMs === 'number' && Number.isFinite(bag.endTimeMs)) {
        if (bag.endTimeMs - now <= LUCKY_BAG_NEAR_EXPIRY_THRESHOLD_MS) {
          return LUCKY_BAG_NEAR_EXPIRY_POLL_MS;
        }
      } else if (
        typeof bag.countdownSec === 'number' &&
        Number.isFinite(bag.countdownSec) &&
        bag.countdownSec <= LUCKY_BAG_NEAR_EXPIRY_THRESHOLD_MS / 1000
      ) {
        return LUCKY_BAG_NEAR_EXPIRY_POLL_MS;
      }
    }
    return LUCKY_BAG_NORMAL_POLL_MS;
  }

  private scheduleNextPoll(delayMs?: number): void {
    this.clearPollTimer();
    if (this.destroyed || !this.running || isOfflineStatus(this.liveStatus)) return;
    const safeDelay = Math.max(200, Math.round(delayMs ?? this.computePollIntervalMs()));
    const currentEpoch = this.epoch;
    this.pollTimerHandle = this.setTimeoutFn(() => {
      this.pollTimerHandle = null;
      if (this.destroyed || !this.running || currentEpoch !== this.epoch) return;
      void this.pollAndEvaluate();
    }, safeDelay);
  }

  private tripCircuitBreaker(message: string, reason: string): void {
    this.epoch += 1;
    this.pendingPoll = false;
    this.clearAllTimers();
    this.running = false;
    this.status = 'error_paused';
    this.lastError = message;
    this.log('error', message);
    this.onToast?.(message, true);
    this.onRunningChange?.(false, reason);
    this.emitSnapshot();
  }

  private stopExhausted(): void {
    this.epoch += 1;
    this.pendingPoll = false;
    this.clearAllTimers();
    this.running = false;
    this.status = 'exhausted';
    this.log('info', LUCKY_BAG_EXHAUSTED_MESSAGE);
    this.onToast?.(LUCKY_BAG_EXHAUSTED_MESSAGE, false);
    this.onRunningChange?.(false, 'exhausted');
    this.emitSnapshot();
  }

  private resumePendingPollIfNeeded(): void {
    if (
      !this.destroyed &&
      this.pendingPoll &&
      this.running &&
      !isOfflineStatus(this.liveStatus) &&
      this.pollTimerHandle === null
    ) {
      this.pendingPoll = false;
      void this.pollAndEvaluate();
    }
  }

  private evaluateAndSchedule(): void {
    if (this.destroyed || !this.running || isOfflineStatus(this.liveStatus)) return;

    // Wait for any in-flight launch or 1.5s post-launch verification to settle before selecting the next bag
    if (this.inFlightActivityIds.size > 0 || this.verifyingActivityIds.size > 0) {
      this.status = 'running';
      this.scheduleNextPoll();
      this.emitSnapshot();
      return;
    }

    const combinedActiveIds = this.buildCombinedActiveIds(this.runningActivities);
    const decision = selectNextLuckyBagToLaunch({
      mode: this.config.mode,
      maxConcurrent: this.getEffectiveMaxConcurrent(),
      pending: this.pendingActivities,
      running: this.runningActivities,
      selectedTemplateKeys: this.selectedTemplateKeys,
      inFlightActivityIds: combinedActiveIds,
    });

    if (decision.exhausted) {
      if (this.lastSnapshotTruncated) {
        this.clearSlotWaitTimer();
        this.status = 'running';
        this.log(
          'warn',
          '待开始福袋列表超过单次拉取上限（已截断），为避免误判已跳过用尽自动关停，请及时清理多余待开始福袋',
        );
        this.scheduleNextPoll();
        this.emitSnapshot();
        return;
      }
      this.stopExhausted();
      return;
    }

    if (decision.activity !== null) {
      if (this.slotWaitTimerHandle === null) {
        const waitMs = this.config.intervalSec * 1000;
        const currentEpoch = this.epoch;
        this.status = 'waiting';
        this.nextActionAt = this.now() + waitMs;
        this.slotWaitTimerHandle = this.setTimeoutFn(() => {
          this.slotWaitTimerHandle = null;
          this.nextActionAt = undefined;
          if (this.destroyed || !this.running || currentEpoch !== this.epoch) return;
          void this.recheckAndLaunch();
        }, waitMs);
      }
    } else {
      this.clearSlotWaitTimer();
      this.status = 'running';
    }

    this.scheduleNextPoll();
    this.emitSnapshot();
  }

  private async pollAndEvaluate(): Promise<void> {
    if (this.destroyed || !this.running) return;
    if (isOfflineStatus(this.liveStatus)) {
      this.clearAllTimers();
      this.status = 'paused_offline';
      this.emitSnapshot();
      return;
    }
    const captchaReason = this.detectCaptcha();
    if (captchaReason) {
      this.tripCircuitBreaker(
        `检测到验证码或风控弹窗（${captchaReason}），自动发福袋已熔断暂停`,
        'captcha',
      );
      return;
    }
    if (this.pollInFlight) {
      this.pendingPoll = true;
      return;
    }

    const currentEpoch = this.epoch;
    this.pendingPoll = false;
    this.pollInFlight = true;
    let snap: LuckyBagSnapshotResult;
    try {
      snap = await this.fetchSnapshotFn();
    } catch (err) {
      snap = {
        ok: false,
        pending: [],
        running: [],
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      this.pollInFlight = false;
    }

    if (this.destroyed || !this.running || currentEpoch !== this.epoch) {
      this.resumePendingPollIfNeeded();
      return;
    }
    if (isOfflineStatus(this.liveStatus)) {
      this.clearAllTimers();
      this.status = 'paused_offline';
      this.emitSnapshot();
      return;
    }

    if (!snap.ok) {
      this.lastError = snap.error || '拉取福袋列表失败';
      this.log('warn', `拉取福袋列表失败：${this.lastError}`);
      this.scheduleNextPoll();
      this.emitSnapshot();
      return;
    }

    this.applySnapshotData(snap.pending, snap.running, snap.truncated);
    this.evaluateAndSchedule();
    this.resumePendingPollIfNeeded();
  }

  private schedulePostLaunchVerification(
    activityId: string,
    prizeName: string,
    expectedEpoch: number,
  ): void {
    this.verifyingActivityIds.add(activityId);
    const handle = this.setTimeoutFn(() => {
      this.verifyTimerHandles.delete(handle);
      if (this.destroyed || expectedEpoch !== this.epoch) {
        this.verifyingActivityIds.delete(activityId);
        return;
      }
      void this.runPostLaunchVerification(activityId, prizeName, expectedEpoch);
    }, Math.max(0, this.verifyDelayMs));
    this.verifyTimerHandles.add(handle);
  }

  private async runPostLaunchVerification(
    activityId: string,
    prizeName: string,
    expectedEpoch: number,
  ): Promise<void> {
    let verifySnap: LuckyBagSnapshotResult;
    try {
      verifySnap = await this.fetchSnapshotFn();
    } catch (err) {
      verifySnap = {
        ok: false,
        pending: [],
        running: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }

    this.verifyingActivityIds.delete(activityId);
    if (this.destroyed || expectedEpoch !== this.epoch) return;

    if (verifySnap.ok) {
      this.applySnapshotData(verifySnap.pending, verifySnap.running, verifySnap.truncated);
      const confirmed = verifySnap.running.some((item) => item.activityId === activityId);
      if (confirmed) {
        this.consecutiveFailures = 0;
        this.lastError = undefined;
        this.log('info', `已确认福袋「${prizeName}」进入投放中`);
      } else {
        const postCaptcha = this.detectCaptcha();
        if (postCaptcha) {
          this.tripCircuitBreaker(
            `检测到验证码或风控弹窗（${postCaptcha}），自动发福袋已熔断暂停`,
            'captcha',
          );
          return;
        }
        this.consecutiveFailures += 1;
        const unconfirmedMsg = `福袋「${prizeName}」投放后未在投放中列表确认（${this.consecutiveFailures}/${LUCKY_BAG_MAX_CONSECUTIVE_FAILURES}）`;
        this.lastError = unconfirmedMsg;
        if (this.consecutiveFailures >= LUCKY_BAG_MAX_CONSECUTIVE_FAILURES) {
          this.tripCircuitBreaker(unconfirmedMsg, 'circuit_breaker');
          return;
        }
        this.log('warn', `${unconfirmedMsg}（已保留防重锁）`);
      }
    } else {
      this.log('warn', `福袋投放确认查询失败：${verifySnap.error || '未知错误'}`);
    }

    if (this.running && !isOfflineStatus(this.liveStatus)) {
      this.evaluateAndSchedule();
    } else {
      this.emitSnapshot();
    }
  }

  private async recheckAndLaunch(): Promise<void> {
    if (this.destroyed || !this.running || isOfflineStatus(this.liveStatus)) return;
    if (
      this.launchInFlight ||
      this.inFlightActivityIds.size > 0 ||
      this.verifyingActivityIds.size > 0
    ) {
      this.scheduleNextPoll();
      return;
    }

    const captchaReason = this.detectCaptcha();
    if (captchaReason) {
      this.tripCircuitBreaker(
        `检测到验证码或风控弹窗（${captchaReason}），自动发福袋已熔断暂停`,
        'captcha',
      );
      return;
    }

    const currentEpoch = this.epoch;
    this.clearPollTimer();
    this.launchInFlight = true;
    let fresh: LuckyBagSnapshotResult;
    try {
      fresh = await this.fetchSnapshotFn();
    } catch (err) {
      fresh = {
        ok: false,
        pending: [],
        running: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }

    if (this.destroyed || !this.running || currentEpoch !== this.epoch || isOfflineStatus(this.liveStatus)) {
      this.launchInFlight = false;
      return;
    }

    if (!fresh.ok) {
      this.launchInFlight = false;
      this.lastError = fresh.error || '复核福袋列表失败';
      this.log('warn', `复核福袋空位失败：${this.lastError}`);
      this.scheduleNextPoll();
      this.emitSnapshot();
      return;
    }

    this.applySnapshotData(fresh.pending, fresh.running, fresh.truncated);
    const combinedActiveIds = this.buildCombinedActiveIds(fresh.running);
    const decision = selectNextLuckyBagToLaunch({
      mode: this.config.mode,
      maxConcurrent: this.getEffectiveMaxConcurrent(),
      pending: fresh.pending,
      running: fresh.running,
      selectedTemplateKeys: this.selectedTemplateKeys,
      inFlightActivityIds: combinedActiveIds,
    });

    if (decision.exhausted) {
      this.launchInFlight = false;
      if (this.lastSnapshotTruncated) {
        this.status = 'running';
        this.log(
          'warn',
          '待开始福袋列表超过单次拉取上限（已截断），为避免误判已跳过用尽自动关停，请及时清理多余待开始福袋',
        );
        this.scheduleNextPoll();
        this.emitSnapshot();
        return;
      }
      this.stopExhausted();
      return;
    }

    if (!decision.activity) {
      this.launchInFlight = false;
      this.status = 'running';
      this.scheduleNextPoll();
      this.emitSnapshot();
      return;
    }

    const target = decision.activity;
    this.inFlightActivityIds.add(target.activityId);
    this.recentlyAttemptedIds.set(target.activityId, this.now());
    this.status = 'running';
    this.emitSnapshot();

    let launchRes: { ok: boolean; verified?: boolean; message: string };
    try {
      launchRes = await this.launchActivityFn(target.activityId);
    } catch (err) {
      launchRes = { ok: false, message: err instanceof Error ? err.message : String(err) };
    } finally {
      this.inFlightActivityIds.delete(target.activityId);
      this.launchInFlight = false;
    }

    if (this.destroyed || !this.running || currentEpoch !== this.epoch || isOfflineStatus(this.liveStatus)) {
      return;
    }

    if (!launchRes.ok) {
      this.recentlyAttemptedIds.delete(target.activityId);
      const postCaptcha = this.detectCaptcha();
      if (postCaptcha) {
        this.tripCircuitBreaker(
          `检测到验证码或风控弹窗（${postCaptcha}），自动发福袋已熔断暂停`,
          'captcha',
        );
        return;
      }
      this.consecutiveFailures += 1;
      const errMsg = launchRes.message || `发起福袋「${target.prizeName}」失败`;
      this.lastError = errMsg;
      if (this.consecutiveFailures >= LUCKY_BAG_MAX_CONSECUTIVE_FAILURES) {
        this.tripCircuitBreaker(errMsg, 'circuit_breaker');
        return;
      }
      this.log(
        'warn',
        `自动发福袋失败（${this.consecutiveFailures}/${LUCKY_BAG_MAX_CONSECUTIVE_FAILURES}）：${errMsg}`,
      );
      this.scheduleNextPoll();
      this.emitSnapshot();
      return;
    }

    if (launchRes.verified) {
      this.consecutiveFailures = 0;
      this.lastError = undefined;
    }
    this.launchedCount += 1;
    this.log('info', `已发起福袋「${target.prizeName}」`);
    this.schedulePostLaunchVerification(target.activityId, target.prizeName, currentEpoch);
    this.emitSnapshot();
  }

  setRunning(running: boolean): void {
    if (this.destroyed) return;
    if (!running) {
      this.epoch += 1;
      this.pendingPoll = false;
      this.clearAllTimers();
      this.running = false;
      this.status = 'idle';
      this.emitSnapshot();
      return;
    }
    if (this.running) return;

    this.epoch += 1;
    this.pendingPoll = false;
    this.clearAllTimers();
    this.running = true;
    this.consecutiveFailures = 0;
    this.lastError = undefined;

    if (isOfflineStatus(this.liveStatus)) {
      this.status = 'paused_offline';
      this.log('info', '直播间未开播，自动发福袋已暂停挂起');
      this.emitSnapshot();
      return;
    }

    const captchaReason = this.detectCaptcha();
    if (captchaReason) {
      this.tripCircuitBreaker(
        `检测到验证码或风控弹窗（${captchaReason}），自动发福袋已熔断暂停`,
        'captcha',
      );
      return;
    }

    this.status = 'running';
    this.emitSnapshot();
    void this.pollAndEvaluate();
  }

  updateConfig(cfg: AutoLuckyBagTemplateConfig, selectedTemplateKeys: string[]): void {
    if (this.destroyed) return;
    const nextCfg = normalizeEffectiveConfig(cfg);
    const nextKeys = sanitizeTemplateKeys(selectedTemplateKeys);
    const changed =
      nextCfg.persistent !== this.config.persistent ||
      nextCfg.intervalSec !== this.config.intervalSec ||
      nextCfg.mode !== this.config.mode ||
      nextCfg.maxConcurrent !== this.config.maxConcurrent ||
      nextKeys.length !== this.selectedTemplateKeys.length ||
      nextKeys.some((key, idx) => key !== this.selectedTemplateKeys[idx]);
    this.config = nextCfg;
    this.selectedTemplateKeys = nextKeys;
    if (!changed) return;
    if (this.running && !isOfflineStatus(this.liveStatus)) {
      this.clearSlotWaitTimer();
      if (this.lastPollAt !== undefined && !this.pollInFlight) {
        this.evaluateAndSchedule();
        return;
      }
    }
    this.emitSnapshot();
  }

  setCopyLogs(logs: LuckyBagCopyLogEntry[]): void {
    if (this.destroyed) return;
    this.copyLogsEpoch += 1;
    this.copyLogs = Array.isArray(logs)
      ? logs.slice(0, LUCKY_BAG_MAX_COPY_LOGS).map((entry) => ({ ...entry }))
      : [];
    this.emitSnapshot();
  }

  setRoomId(roomId: string): void {
    if (this.destroyed) return;
    this.roomId = String(roomId || '').trim();
    this.lastPollAt = undefined;
  }

  setLiveStatus(liveStatus?: string): void {
    if (this.destroyed) return;
    const normalized = String(liveStatus || '').trim();
    if (!normalized) return;
    this.liveStatus = normalized;

    if (!this.running) {
      this.emitSnapshot();
      return;
    }

    if (isOfflineStatus(normalized)) {
      if (this.status !== 'paused_offline') {
        this.epoch += 1;
        this.pendingPoll = false;
        this.clearAllTimers();
        this.status = 'paused_offline';
        this.log('info', '检测到直播间未开播，自动发福袋已暂停挂起');
        this.emitSnapshot();
      }
      return;
    }

    if (this.status === 'paused_offline') {
      this.log('info', '检测到直播间开播，自动发福袋恢复监测');
      this.status = 'running';
      void this.pollAndEvaluate();
    }
  }

  async refreshNow(): Promise<void> {
    if (this.destroyed) return;
    const currentEpoch = this.epoch;
    let snap: LuckyBagSnapshotResult;
    try {
      snap = await this.fetchSnapshotFn();
    } catch (err) {
      snap = {
        ok: false,
        pending: [],
        running: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
    if (this.destroyed || currentEpoch !== this.epoch) return;
    if (!snap.ok) {
      this.lastError = snap.error || '刷新福袋列表失败';
      this.log('warn', `刷新福袋列表失败：${this.lastError}`);
      this.emitSnapshot();
      return;
    }
    this.applySnapshotData(snap.pending, snap.running, snap.truncated);
    if (this.running && !isOfflineStatus(this.liveStatus)) {
      this.evaluateAndSchedule();
      return;
    }
    this.emitSnapshot();
  }

  async launchTemplateOnce(templateKey: string, explicitActivityId?: string): Promise<void> {
    if (this.destroyed) return;
    if (isOfflineStatus(this.liveStatus)) {
      this.onToast?.('当前直播间未开播，暂无法发放福袋', true);
      return;
    }
    const captchaReason = this.detectCaptcha();
    if (captchaReason) {
      this.tripCircuitBreaker(
        `检测到验证码或风控弹窗（${captchaReason}），自动发福袋已熔断暂停`,
        'captcha',
      );
      return;
    }
    if (this.launchInFlight) {
      this.onToast?.('正在发起福袋，请稍后再试', true);
      return;
    }

    const activeSet = new Set(this.runningActivities.map((r) => r.activityId));
    for (const id of this.buildCombinedActiveIds(this.runningActivities)) {
      activeSet.add(id);
    }

    if (activeSet.size >= 2) {
      this.onToast?.('当前已有 2 个福袋在投或发放中，已达平台并发上限', true);
      return;
    }

    const cleanExplicitId = String(explicitActivityId || '').trim();
    let target: LuckyBagActivityRaw | undefined;
    if (cleanExplicitId && !activeSet.has(cleanExplicitId)) {
      target = this.pendingActivities.find(
        (p) => p.activityId === cleanExplicitId && !activeSet.has(p.activityId),
      );
    }
    if (!target && templateKey) {
      target = this.pendingActivities.find(
        (p) =>
          buildLuckyBagTemplateKey(p) === templateKey &&
          !activeSet.has(p.activityId),
      );
    }

    const activityId =
      target?.activityId ||
      (!templateKey && cleanExplicitId && !activeSet.has(cleanExplicitId) ? cleanExplicitId : '');
    if (!activityId) {
      const hasBlockedExplicit = Boolean(cleanExplicitId && activeSet.has(cleanExplicitId));
      const hasActiveTemplateBag =
        Boolean(templateKey) &&
        this.pendingActivities.some(
          (p) => buildLuckyBagTemplateKey(p) === templateKey && activeSet.has(p.activityId),
        );
      this.onToast?.(
        hasBlockedExplicit || hasActiveTemplateBag
          ? '该福袋正在发放或投放中，请勿重复点击'
          : '当前模板暂无待开始福袋',
        true,
      );
      return;
    }
    if (activeSet.has(activityId)) {
      this.onToast?.('该福袋正在发放或投放中，请勿重复点击', true);
      return;
    }

    const prizeName = target?.prizeName || activityId;
    const currentEpoch = this.epoch;
    this.launchInFlight = true;
    this.inFlightActivityIds.add(activityId);
    this.recentlyAttemptedIds.set(activityId, this.now());
    this.emitSnapshot();

    let res: { ok: boolean; verified?: boolean; message: string };
    try {
      res = await this.launchActivityFn(activityId);
    } catch (err) {
      res = { ok: false, message: err instanceof Error ? err.message : String(err) };
    } finally {
      this.inFlightActivityIds.delete(activityId);
      this.launchInFlight = false;
    }

    if (this.destroyed || currentEpoch !== this.epoch) return;
    if (!res.ok) {
      this.recentlyAttemptedIds.delete(activityId);
      this.lastError = res.message || `发起福袋「${prizeName}」失败`;
      this.log('error', this.lastError);
      this.onToast?.(this.lastError, true);
      this.emitSnapshot();
      return;
    }

    this.launchedCount += 1;
    if (res.verified) {
      this.consecutiveFailures = 0;
      this.lastError = undefined;
    }
    this.log('info', `已手动发起福袋「${prizeName}」`);
    this.onToast?.(`已发起福袋「${prizeName}」`, false);
    this.schedulePostLaunchVerification(activityId, prizeName, currentEpoch);
    this.emitSnapshot();
  }

  async batchCopy(activityId: string, prizeName: string, count: number): Promise<void> {
    if (this.destroyed || this.batchCopyActive) return;
    const safeId = String(activityId || '').trim();
    const safePrize = String(prizeName || '').trim() || '未知奖品';
    const total = Math.min(50, Math.max(1, Math.round(Number(count) || 1)));
    if (!safeId) return;

    const controller = new AbortController();
    const copyEpoch = this.copyLogsEpoch;
    this.batchCopyAbortController = controller;
    this.batchCopyActive = true;
    this.batchCopyProgress = {
      active: true,
      prizeName: safePrize,
      done: 0,
      total,
      failed: 0,
    };
    this.emitSnapshot();

    let res: { succeeded: number; failed: number; aborted: boolean };
    try {
      res = await this.copyActivityFn(
        safeId,
        total,
        (progress) => {
          if (this.destroyed || this.batchCopyAbortController !== controller) return;
          this.batchCopyProgress = {
            active: true,
            prizeName: safePrize,
            done: progress.done,
            total: progress.total,
            failed: progress.failed,
          };
          this.emitSnapshot();
        },
        controller.signal,
      );
    } catch (err) {
      res = { succeeded: 0, failed: total, aborted: controller.signal.aborted };
      this.log('error', `批量复制福袋异常：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (this.batchCopyAbortController === controller) {
        this.batchCopyAbortController = null;
      }
      this.batchCopyActive = false;
      this.batchCopyProgress = undefined;
      if (!this.destroyed) {
        this.emitSnapshot();
      }
    }

    if (this.destroyed || copyEpoch !== this.copyLogsEpoch) return;
    const status: LiveAutomationLocalRuntime['luckyBagCopyLogs'][number]['status'] = res.aborted
      ? 'aborted'
      : res.succeeded === 0 && res.failed > 0
        ? 'failed'
        : 'done';
    const entry: LiveAutomationLocalRuntime['luckyBagCopyLogs'][number] = {
      id: generateId('baglog'),
      timestamp: this.now(),
      prizeName: safePrize,
      requestedCount: total,
      succeededCount: res.succeeded,
      failedCount: res.failed,
      status,
    };
    this.copyLogs = [entry, ...this.copyLogs].slice(0, LUCKY_BAG_MAX_COPY_LOGS);
    this.onCopyLogsChange?.(this.copyLogs.map((item) => ({ ...item })));

    const msg = res.aborted
      ? `已中止批量复制「${safePrize}」：成功 ${res.succeeded}/${total}`
      : `批量复制「${safePrize}」完成：成功 ${res.succeeded}/${total}${res.failed > 0 ? `，失败 ${res.failed}` : ''}`;
    this.log(res.failed > 0 && res.succeeded === 0 ? 'error' : 'info', msg);
    this.onToast?.(msg, res.failed > 0 && res.succeeded === 0);
    this.emitSnapshot();
    if (res.succeeded > 0) {
      await this.waitForPostMutationSettle();
    }
    if (this.destroyed) return;
    await this.refreshNow();
  }

  abortBatchCopy(): void {
    if (this.batchCopyAbortController) {
      this.batchCopyAbortController.abort();
    }
  }

  abortBatchDelete(): void {
    if (this.batchDeleteAbortController) {
      this.batchDeleteAbortController.abort();
    }
  }

  async batchDelete(activityIds: string[]): Promise<void> {
    if (this.destroyed || this.batchDeleteActive) return;
    const ids = Array.from(
      new Set((activityIds || []).map((id) => String(id || '').trim()).filter(Boolean)),
    );
    if (ids.length === 0) return;
    const controller = new AbortController();
    this.batchDeleteAbortController = controller;
    this.batchDeleteActive = true;
    let res: { succeeded: number; failed: number };
    try {
      res = await this.deleteActivitiesFn(ids, controller.signal);
    } catch (err) {
      res = { succeeded: 0, failed: ids.length };
      this.log('error', `批量删除福袋异常：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (this.batchDeleteAbortController === controller) {
        this.batchDeleteAbortController = null;
      }
      this.batchDeleteActive = false;
    }
    if (this.destroyed || controller.signal.aborted) return;
    const msg = `批量删除福袋完成：成功 ${res.succeeded}/${ids.length}${res.failed > 0 ? `，失败 ${res.failed}` : ''}`;
    this.log(res.failed > 0 && res.succeeded === 0 ? 'error' : 'info', msg);
    this.onToast?.(msg, res.failed > 0 && res.succeeded === 0);
    if (res.succeeded > 0) {
      await this.waitForPostMutationSettle();
    }
    if (this.destroyed || controller.signal.aborted) return;
    await this.refreshNow();
  }

  onRoomChanged(nextRoomId: string): void {
    if (this.destroyed) return;
    const previousRoomId = this.roomId;
    const baseRuntime = createDefaultLiveAutomationLocalRuntime();
    baseRuntime.lastRoomId = previousRoomId;
    baseRuntime.running.autoLuckyBag = this.running;
    baseRuntime.sessionOverrides.selectedLuckyBagTemplateKeys = [...this.selectedTemplateKeys];

    const baseConfig: LiveAutomationConfig = createDefaultLiveAutomationConfig();
    baseConfig.autoLuckyBag = this.config;

    const { runtime, changed } = applyRoomSessionTransition(baseRuntime, baseConfig, nextRoomId);
    if (!changed) return;

    this.roomId = runtime.lastRoomId;
    if (!previousRoomId || isPlaceholderRoomId(previousRoomId)) {
      this.emitSnapshot();
      return;
    }

    this.epoch += 1;
    this.pendingPoll = false;
    this.lastSnapshotTruncated = false;
    this.clearAllTimers();
    this.inFlightActivityIds.clear();
    this.recentlyAttemptedIds.clear();
    this.selectedTemplateKeys = [];
    this.consecutiveFailures = 0;
    this.lastError = undefined;
    this.lastPollAt = undefined;
    this.pendingActivities = [];
    this.runningActivities = [];
    this.templateGroups = [];

    if (!runtime.running.autoLuckyBag && this.running) {
      this.running = false;
      this.status = 'idle';
      this.log('info', '进入新直播间且未开启常驻，自动发福袋已停止');
      this.onRunningChange?.(false, 'room_changed_non_persistent');
    } else if (runtime.running.autoLuckyBag) {
      if (isOfflineStatus(this.liveStatus)) {
        this.status = 'paused_offline';
      } else {
        this.status = 'running';
        void this.pollAndEvaluate();
      }
    }

    this.onRoomTransition?.(this.roomId, {
      previousRoomId,
      runningAfter: this.running,
      persistent: this.config.persistent,
    });
    this.emitSnapshot();
  }

  getSnapshot(): AutoLuckyBagRuntimeSnapshot {
    return {
      running: this.running,
      status: this.status,
      mode: this.config.mode,
      maxConcurrent: this.getEffectiveMaxConcurrent(),
      runningActivities: this.runningActivities.map((item) => ({ ...item })),
      templateGroups: this.templateGroups.map((group) => ({
        ...group,
        pendingActivityIds: [...group.pendingActivityIds],
        runningActivityIds: [...group.runningActivityIds],
      })),
      selectedTemplateKeys: [...this.selectedTemplateKeys],
      inFlightActivityIds: [...this.inFlightActivityIds],
      launchedCount: this.launchedCount,
      consecutiveFailures: this.consecutiveFailures,
      ...(this.lastPollAt !== undefined ? { lastPollAt: this.lastPollAt } : {}),
      ...(this.nextActionAt !== undefined ? { nextActionAt: this.nextActionAt } : {}),
      ...(this.batchCopyProgress ? { batchCopyProgress: { ...this.batchCopyProgress } } : {}),
      copyLogs: this.copyLogs.map((entry) => ({ ...entry })),
      ...(this.lastError !== undefined ? { lastError: this.lastError } : {}),
    };
  }

  destroy(): void {
    this.destroyed = true;
    this.epoch += 1;
    this.pendingPoll = false;
    this.clearAllTimers();
    this.abortBatchCopy();
    this.abortBatchDelete();
    this.running = false;
  }
}
