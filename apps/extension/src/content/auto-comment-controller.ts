import {
  applyRoomSessionTransition,
  buildCommentSendOrder,
  createDefaultLiveAutomationConfig,
  createDefaultLiveAutomationLocalRuntime,
  isPlaceholderRoomId,
  resolveEffectiveCommentGroups,
  type AutoCommentGroup,
  type AutoCommentRuntimeSnapshot,
  type AutoCommentTemplateConfig,
  type LiveAutomationConfig,
  type LiveAutomationLocalRuntime,
} from '@douyin-assistant/shared';
import { publishLiveControlComment } from './live-control-filler.js';

export const AUTO_COMMENT_DEFER_RETRY_MS = 3000;
export const AUTO_COMMENT_MAX_CONSECUTIVE_FAILURES = 3;

export interface AutoCommentPublishResult {
  ok: boolean;
  deferred?: boolean;
  pinned?: boolean;
  reason?: string;
  message: string;
}

export interface AutoCommentControllerDeps {
  initialConfig?: AutoCommentTemplateConfig;
  initialGroups?: AutoCommentGroup[];
  initialIsLocalOverride?: boolean;
  localRuntime?: LiveAutomationLocalRuntime;
  initialRoomId?: string;
  initialLiveStatus?: string;
  initialCursor?: number;
  publishComment?: (
    text: string,
    options: { pinAfterPublish: boolean; deferIfHumanActive: boolean },
  ) => Promise<AutoCommentPublishResult>;
  detectCaptcha?: () => string | null;
  onSnapshot?: (snapshot: AutoCommentRuntimeSnapshot) => void;
  onLog?: (level: 'info' | 'warn' | 'error', message: string) => void;
  onError?: (message: string, reason?: string) => void;
  onRunningChange?: (running: boolean, reason: string) => void;
  onRoomTransition?: (
    nextRoomId: string,
    info: { previousRoomId: string; runningAfter: boolean; persistent: boolean },
  ) => void;
  now?: () => number;
  setTimeoutFn?: (cb: () => void, ms: number) => unknown;
  clearTimeoutFn?: (handle: unknown) => void;
  rng?: () => number;
}

function isElementVisiblyShown(el: Element): boolean {
  const candidate = el as HTMLElement & { hidden?: boolean };
  if (candidate.hidden) return false;
  if (typeof el.getAttribute === 'function' && el.getAttribute('aria-hidden') === 'true') {
    return false;
  }
  const style = candidate.style;
  if (style) {
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      (style.opacity !== undefined && style.opacity !== '' && Number(style.opacity) === 0)
    ) {
      return false;
    }
  }
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    try {
      const computed = window.getComputedStyle(el);
      if (
        computed &&
        (computed.display === 'none' ||
          computed.visibility === 'hidden' ||
          (computed.opacity !== undefined &&
            computed.opacity !== '' &&
            Number(computed.opacity) === 0))
      ) {
        return false;
      }
    } catch {
      // Ignore synthetic elements unsupported by getComputedStyle
    }
  }
  if (typeof el.getBoundingClientRect === 'function') {
    const rect = el.getBoundingClientRect();
    if (
      rect &&
      typeof rect.width === 'number' &&
      typeof rect.height === 'number' &&
      rect.width === 0 &&
      rect.height === 0
    ) {
      return false;
    }
  }
  return true;
}

/**
 * 检测中控台页面是否存在抖音验证码或风控安全验证弹窗，命中即返回原因字符串触发熔断。
 */
export function detectLiveControlCaptcha(
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
): string | null {
  if (!doc) return null;

  const containerSelectors = [
    '.captcha_verify_container',
    '[id*="captcha"]',
    '[class*="captcha_verify"]',
    '[class*="secsdk-captcha"]',
  ];
  for (const sel of containerSelectors) {
    const matches =
      typeof doc.querySelectorAll === 'function'
        ? [...doc.querySelectorAll(sel)]
        : (() => {
            const single = doc.querySelector(sel);
            return single ? [single] : [];
          })();
    for (const el of matches) {
      if (el && isElementVisiblyShown(el)) {
        return sel;
      }
    }
  }

  const overlays = doc.querySelectorAll(
    '[role="dialog"], [class*="modal-"], [class*="verify"], [class*="captcha"]',
  );
  for (const el of overlays) {
    if (!isElementVisiblyShown(el)) continue;
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (text.includes('安全验证') || text.includes('拖动滑块') || text.includes('请完成验证')) {
      return 'verify_overlay';
    }
  }

  return null;
}

function cloneGroups(groups: AutoCommentGroup[]): AutoCommentGroup[] {
  return groups.map((g) => ({
    ...g,
    items: Array.isArray(g.items) ? [...g.items] : [],
  }));
}

function cloneConfig(config: AutoCommentTemplateConfig): AutoCommentTemplateConfig {
  return {
    ...config,
    autoPinIndices: Array.isArray(config.autoPinIndices) ? [...config.autoPinIndices] : [],
  };
}

function isOfflineStatus(liveStatus?: string): boolean {
  const s = String(liveStatus || '').trim();
  return s.includes('未开播') || s.includes('已下播') || s.includes('已结束');
}

/**
 * 定时自动发评控制器：支持顺序/随机循环、1-based 置顶序号、人工避让 3s 重试、未开播挂起、
 * 跨场次 persistent 规则、热更新话术组，以及连续 3 次失败/验证码熔断。
 */
export class AutoCommentController {
  private config: AutoCommentTemplateConfig;
  private groups: AutoCommentGroup[];
  private isLocalOverride: boolean;
  private roomId: string;
  private liveStatus?: string;

  private running = false;
  private status: AutoCommentRuntimeSnapshot['status'] = 'idle';
  private roundOrder: number[] = [];
  private roundPos = 0;
  private sentCount = 0;
  private consecutiveFailures = 0;
  private nextActionAt?: number;
  private lastSentText?: string;
  private lastSentAt?: number;
  private lastDeferredReason?: string;
  private lastError?: string;

  private timerHandle: unknown = null;
  private inFlight = false;
  private pendingStep = false;
  private epoch = 0;
  private destroyed = false;

  private readonly publishComment: NonNullable<AutoCommentControllerDeps['publishComment']>;
  private readonly detectCaptcha: NonNullable<AutoCommentControllerDeps['detectCaptcha']>;
  private readonly onSnapshot?: AutoCommentControllerDeps['onSnapshot'];
  private readonly onLog?: AutoCommentControllerDeps['onLog'];
  private readonly onError?: AutoCommentControllerDeps['onError'];
  private readonly onRunningChange?: AutoCommentControllerDeps['onRunningChange'];
  private readonly onRoomTransition?: AutoCommentControllerDeps['onRoomTransition'];
  private readonly now: () => number;
  private readonly setTimeoutFn: (cb: () => void, ms: number) => unknown;
  private readonly clearTimeoutFn: (handle: unknown) => void;
  private readonly rng: () => number;

  constructor(deps: AutoCommentControllerDeps = {}) {
    const defaults = createDefaultLiveAutomationConfig();
    this.config = cloneConfig(deps.initialConfig ?? defaults.autoComment);
    const baseGroups = cloneGroups(deps.initialGroups ?? []);
    if (deps.localRuntime) {
      const resolved = resolveEffectiveCommentGroups(
        { ...defaults, autoComment: this.config, commentGroups: baseGroups },
        deps.localRuntime,
      );
      this.groups = cloneGroups(resolved.groups);
      this.isLocalOverride = deps.initialIsLocalOverride ?? resolved.isLocalOverride;
    } else {
      this.groups = baseGroups;
      this.isLocalOverride = Boolean(deps.initialIsLocalOverride);
    }

    this.roomId = String(deps.initialRoomId ?? deps.localRuntime?.lastRoomId ?? '').trim();
    this.liveStatus = deps.initialLiveStatus;

    this.publishComment =
      deps.publishComment ??
      ((text, options) =>
        publishLiveControlComment(text, {
          pinAfterPublish: options.pinAfterPublish,
          deferIfHumanActive: options.deferIfHumanActive,
        }));
    this.detectCaptcha = deps.detectCaptcha ?? (() => detectLiveControlCaptcha());
    this.onSnapshot = deps.onSnapshot;
    this.onLog = deps.onLog;
    this.onError = deps.onError;
    this.onRunningChange = deps.onRunningChange;
    this.onRoomTransition = deps.onRoomTransition;
    this.now = deps.now ?? (() => Date.now());
    this.setTimeoutFn =
      deps.setTimeoutFn ?? ((cb, ms) => globalThis.setTimeout(cb, ms));
    this.clearTimeoutFn =
      deps.clearTimeoutFn ??
      ((handle) => {
        if (handle !== null && handle !== undefined) {
          globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>);
        }
      });
    this.rng = deps.rng ?? Math.random;

    const items = this.getActiveItems();
    this.roundOrder = buildCommentSendOrder(items.length, this.config.order, this.rng);
    const initCursor = deps.initialCursor ?? deps.localRuntime?.sessionOverrides.commentCursor ?? 0;
    this.roundPos = items.length > 0 && initCursor > 0 ? initCursor % items.length : 0;
  }

  private getActiveGroup(): AutoCommentGroup | null {
    return (
      this.groups.find((g) => g.id === this.config.activeGroupId) ||
      this.groups[0] ||
      null
    );
  }

  private getActiveItems(): string[] {
    const group = this.getActiveGroup();
    if (!group) return [];
    return group.items.map((line) => String(line ?? '').trim()).filter(Boolean);
  }

  private clearTimer(): void {
    if (this.timerHandle !== null) {
      this.clearTimeoutFn(this.timerHandle);
      this.timerHandle = null;
    }
    this.nextActionAt = undefined;
  }

  private emitSnapshot(): void {
    this.onSnapshot?.(this.getSnapshot());
  }

  private log(level: 'info' | 'warn' | 'error', message: string): void {
    this.onLog?.(level, message);
  }

  private scheduleNext(delayMs: number): void {
    this.clearTimer();
    if (this.destroyed || !this.running) return;
    const safeDelay = Math.max(0, Math.round(delayMs));
    const currentEpoch = this.epoch;
    this.nextActionAt = this.now() + safeDelay;
    this.status = 'waiting';
    this.timerHandle = this.setTimeoutFn(() => {
      this.timerHandle = null;
      this.nextActionAt = undefined;
      if (this.destroyed || !this.running || currentEpoch !== this.epoch) return;
      void this.executeStep();
    }, safeDelay);
    this.emitSnapshot();
  }

  private tripCircuitBreaker(message: string, reason: string): void {
    this.epoch += 1;
    this.pendingStep = false;
    this.clearTimer();
    this.running = false;
    this.status = 'error_paused';
    this.lastError = message;
    this.log('error', message);
    this.onRunningChange?.(false, reason);
    this.onError?.(message, reason);
    this.emitSnapshot();
  }

  private resumeIfPendingAfterStaleEpoch(): void {
    if (
      !this.destroyed &&
      this.pendingStep &&
      this.running &&
      !isOfflineStatus(this.liveStatus) &&
      this.status !== 'error_paused' &&
      this.status !== 'exhausted' &&
      this.timerHandle === null
    ) {
      this.pendingStep = false;
      void this.executeStep();
    }
  }

  private async executeStep(): Promise<void> {
    if (this.destroyed || !this.running) return;
    if (this.inFlight) {
      this.pendingStep = true;
      return;
    }
    this.pendingStep = false;

    if (isOfflineStatus(this.liveStatus)) {
      this.clearTimer();
      this.status = 'paused_offline';
      this.emitSnapshot();
      return;
    }

    const items = this.getActiveItems();
    if (items.length === 0) {
      this.clearTimer();
      this.status = 'exhausted';
      this.emitSnapshot();
      return;
    }

    if (this.roundOrder.length !== items.length) {
      this.roundOrder = buildCommentSendOrder(items.length, this.config.order, this.rng);
      this.roundPos = this.roundPos % this.roundOrder.length;
    } else if (this.roundPos >= this.roundOrder.length) {
      this.roundPos = 0;
    }

    const captchaReason = this.detectCaptcha();
    if (captchaReason) {
      this.tripCircuitBreaker(
        `检测到验证码或风控弹窗（${captchaReason}），自动发评已熔断暂停`,
        'captcha',
      );
      return;
    }

    const itemIndex = this.roundOrder[this.roundPos] ?? 0;
    const text = items[itemIndex];
    if (!text) {
      this.roundPos = (this.roundPos + 1) % this.roundOrder.length;
      this.scheduleNext(this.config.intervalSec * 1000);
      return;
    }

    const pinAfterPublish = this.config.autoPinIndices.includes(itemIndex + 1);
    const currentEpoch = this.epoch;
    this.inFlight = true;
    this.status = 'running';
    this.emitSnapshot();

    let result: AutoCommentPublishResult;
    try {
      result = await this.publishComment(text, {
        pinAfterPublish,
        deferIfHumanActive: true,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      result = { ok: false, reason: 'exception', message: msg || '自动发评执行异常' };
    } finally {
      this.inFlight = false;
    }

    if (this.destroyed || !this.running || currentEpoch !== this.epoch) {
      if (!this.destroyed && currentEpoch !== this.epoch) {
        this.resumeIfPendingAfterStaleEpoch();
      }
      return;
    }

    if (isOfflineStatus(this.liveStatus)) {
      this.clearTimer();
      this.status = 'paused_offline';
      this.emitSnapshot();
      return;
    }

    if (result.deferred) {
      this.lastDeferredReason = result.reason || 'human_active';
      this.log('warn', result.message || '检测到人工操作，3 秒后重试发评');
      this.scheduleNext(AUTO_COMMENT_DEFER_RETRY_MS);
      return;
    }

    if (result.ok) {
      this.consecutiveFailures = 0;
      this.lastError = undefined;
      this.lastDeferredReason = undefined;
      this.sentCount += 1;
      this.lastSentText = text;
      this.lastSentAt = this.now();
      this.log('info', `已发送第 ${itemIndex + 1} 条评论${result.pinned ? '（已置顶）' : ''}`);

      const currentItems = this.getActiveItems();
      if (currentItems.length === 0) {
        this.clearTimer();
        this.status = 'exhausted';
        this.emitSnapshot();
        return;
      }

      if (this.roundOrder.length !== currentItems.length) {
        this.roundOrder = buildCommentSendOrder(currentItems.length, this.config.order, this.rng);
        this.roundPos = 0;
        this.scheduleNext(this.config.intervalSec * 1000);
        return;
      }

      const nextPos = this.roundPos + 1;
      if (nextPos >= this.roundOrder.length) {
        this.roundOrder = buildCommentSendOrder(currentItems.length, this.config.order, this.rng);
        this.roundPos = 0;
        this.scheduleNext(this.config.cycleIntervalSec * 1000);
      } else {
        this.roundPos = nextPos;
        this.scheduleNext(this.config.intervalSec * 1000);
      }
      return;
    }

    this.consecutiveFailures += 1;
    const errMessage = result.message || '自动发评失败';
    this.lastError = errMessage;
    const postCaptcha = result.reason === 'captcha' ? 'captcha' : this.detectCaptcha();
    if (postCaptcha) {
      this.tripCircuitBreaker(
        `检测到验证码或风控弹窗（${postCaptcha}），自动发评已熔断暂停`,
        'captcha',
      );
      return;
    }

    if (this.consecutiveFailures >= AUTO_COMMENT_MAX_CONSECUTIVE_FAILURES) {
      this.tripCircuitBreaker(errMessage, 'circuit_breaker');
      return;
    }

    this.log(
      'warn',
      `自动发评失败（${this.consecutiveFailures}/${AUTO_COMMENT_MAX_CONSECUTIVE_FAILURES}）：${errMessage}`,
    );
    this.scheduleNext(this.config.intervalSec * 1000);
  }

  setRunning(running: boolean): void {
    if (this.destroyed) return;
    if (!running) {
      this.epoch += 1;
      this.pendingStep = false;
      this.clearTimer();
      this.running = false;
      this.status = 'idle';
      this.emitSnapshot();
      return;
    }
    if (this.running) return;

    this.epoch += 1;
    this.pendingStep = false;
    this.running = true;
    this.consecutiveFailures = 0;
    this.lastError = undefined;
    this.lastDeferredReason = undefined;

    if (isOfflineStatus(this.liveStatus)) {
      this.clearTimer();
      this.status = 'paused_offline';
      this.log('info', '直播间未开播，自动发评进入挂起状态');
      this.emitSnapshot();
      return;
    }

    const items = this.getActiveItems();
    if (items.length === 0) {
      this.clearTimer();
      this.status = 'exhausted';
      this.log('warn', '当前发评话术组为空，等待配置话术');
      this.emitSnapshot();
      return;
    }

    if (this.roundOrder.length !== items.length) {
      this.roundOrder = buildCommentSendOrder(items.length, this.config.order, this.rng);
      this.roundPos = 0;
    }

    void this.executeStep();
  }

  updateConfig(
    config: AutoCommentTemplateConfig,
    groups: AutoCommentGroup[],
    options?: { isLocalOverride?: boolean },
  ): void {
    if (this.destroyed) return;

    const prevGroupId = this.getActiveGroup()?.id || '';
    const prevOrder = this.config.order;
    const prevCount = this.getActiveItems().length;
    const wasExhausted = this.status === 'exhausted';

    this.config = cloneConfig(config);
    this.groups = cloneGroups(groups);
    if (options?.isLocalOverride !== undefined) {
      this.isLocalOverride = options.isLocalOverride;
    }

    const nextGroupId = this.getActiveGroup()?.id || '';
    const nextItems = this.getActiveItems();

    if (nextItems.length === 0) {
      this.roundOrder = [];
      this.roundPos = 0;
      if (this.running && !isOfflineStatus(this.liveStatus) && !this.inFlight) {
        this.clearTimer();
        this.status = 'exhausted';
      }
      this.emitSnapshot();
      return;
    }

    if (
      nextGroupId !== prevGroupId ||
      this.config.order !== prevOrder ||
      nextItems.length !== prevCount ||
      this.roundOrder.length !== nextItems.length
    ) {
      this.roundOrder = buildCommentSendOrder(nextItems.length, this.config.order, this.rng);
      if (nextGroupId !== prevGroupId || this.config.order !== prevOrder) {
        this.roundPos = 0;
      } else {
        this.roundPos = Math.min(this.roundPos, this.roundOrder.length - 1);
      }
    }

    if (this.running && wasExhausted && !isOfflineStatus(this.liveStatus) && !this.inFlight) {
      void this.executeStep();
      return;
    }

    this.emitSnapshot();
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
        this.pendingStep = false;
        this.clearTimer();
        this.status = 'paused_offline';
        this.log('info', '检测到直播间未开播，自动发评已暂停挂起');
        this.emitSnapshot();
      }
      return;
    }

    if (this.status === 'paused_offline') {
      const items = this.getActiveItems();
      if (items.length === 0) {
        this.status = 'exhausted';
        this.emitSnapshot();
        return;
      }
      this.log('info', '检测到直播间开播，自动发评恢复运行');
      void this.executeStep();
    }
  }

  setRoomId(roomId: string): void {
    if (this.destroyed) return;
    this.roomId = String(roomId || '').trim();
  }

  onRoomChanged(nextRoomId: string): void {
    if (this.destroyed) return;

    const previousRoomId = this.roomId;
    const baseRuntime = createDefaultLiveAutomationLocalRuntime();
    baseRuntime.lastRoomId = previousRoomId;
    baseRuntime.running.autoComment = this.running;
    baseRuntime.sessionOverrides.commentCursor = this.roundPos;

    const baseConfig: LiveAutomationConfig = createDefaultLiveAutomationConfig();
    baseConfig.autoComment = this.config;
    baseConfig.commentGroups = this.groups;

    const { runtime, changed } = applyRoomSessionTransition(baseRuntime, baseConfig, nextRoomId);
    if (!changed) return;

    this.roomId = runtime.lastRoomId;
    if (!previousRoomId || isPlaceholderRoomId(previousRoomId)) {
      this.emitSnapshot();
      return;
    }

    this.epoch += 1;
    this.pendingStep = false;
    this.clearTimer();
    this.consecutiveFailures = 0;
    this.lastError = undefined;
    this.lastDeferredReason = undefined;
    const items = this.getActiveItems();
    this.roundOrder = buildCommentSendOrder(items.length, this.config.order, this.rng);
    this.roundPos = 0;

    const runningAfter = runtime.running.autoComment;
    if (!runningAfter && this.running) {
      this.running = false;
      this.status = 'idle';
      this.log('info', '进入新直播间且未开启常驻，自动发评已停止');
      this.onRunningChange?.(false, 'room_changed_non_persistent');
    } else if (runningAfter) {
      if (isOfflineStatus(this.liveStatus)) {
        this.status = 'paused_offline';
      } else if (items.length > 0) {
        void this.executeStep();
      } else {
        this.status = 'exhausted';
      }
    }

    this.onRoomTransition?.(this.roomId, {
      previousRoomId,
      runningAfter: this.running,
      persistent: this.config.persistent,
    });
    this.emitSnapshot();
  }

  getSnapshot(): AutoCommentRuntimeSnapshot {
    const group = this.getActiveGroup();
    const items = this.getActiveItems();
    const currentIndex =
      items.length > 0 ? (this.roundOrder[this.roundPos] ?? 0) : 0;
    return {
      running: this.running,
      status: this.status,
      activeGroupId: group?.id || '',
      activeGroupName: group?.name || '',
      isLocalOverride: this.isLocalOverride,
      currentIndex,
      totalItems: items.length,
      sentCount: this.sentCount,
      consecutiveFailures: this.consecutiveFailures,
      ...(this.nextActionAt !== undefined ? { nextActionAt: this.nextActionAt } : {}),
      ...(this.lastSentText !== undefined ? { lastSentText: this.lastSentText } : {}),
      ...(this.lastSentAt !== undefined ? { lastSentAt: this.lastSentAt } : {}),
      ...(this.lastDeferredReason !== undefined
        ? { lastDeferredReason: this.lastDeferredReason }
        : {}),
      ...(this.lastError !== undefined ? { lastError: this.lastError } : {}),
    };
  }

  destroy(): void {
    this.destroyed = true;
    this.epoch += 1;
    this.pendingStep = false;
    this.clearTimer();
    this.running = false;
  }
}
