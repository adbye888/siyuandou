import {
  buildCommentSendOrder,
  createDefaultLiveAutomationConfig,
  resolveExplainCarouselTargets,
  type ExplainCarouselRuntimeSnapshot,
  type ExplainCarouselTemplateConfig,
  type LiveConsoleProductItem,
  type ProductItem,
} from '@douyin-assistant/shared';
import { detectLiveControlCaptcha } from './auto-comment-controller.js';
import {
  EXPLAIN_ARBITRATOR_RESUME_GRACE_MS,
  type ExplainArbitrator,
  type ExplainArbitratorState,
} from './explain-arbitrator.js';
import {
  clickLiveControlCancelExplainButton,
  clickLiveControlExplainButton,
  sendLiveControlAnchorPromptBoard,
} from './live-control-actions.js';
import { publishLiveControlComment } from './live-control-filler.js';

export const EXPLAIN_CAROUSEL_SELLING_POINT_THROTTLE_MS = 60_000;
export const EXPLAIN_CAROUSEL_CONTINUOUS_PATROL_MS = 15_000;
export const EXPLAIN_CAROUSEL_MAX_CONSECUTIVE_FAILURES = 3;

export interface ExplainActionResult {
  ok: boolean;
  alreadyExplaining?: boolean;
  verified?: boolean;
  message: string;
}

export interface ExplainCarouselSellingPointResult {
  ok: boolean;
  deferred?: boolean;
  pinned?: boolean;
  reason?: string;
  message: string;
}

export interface ExplainCarouselControllerDeps {
  initialConfig?: ExplainCarouselTemplateConfig;
  initialSingleLinkIndex?: number;
  initialSingleProductId?: string;
  initialCursor?: number;
  initialLiveStatus?: string;
  arbitrator?: ExplainArbitrator;
  startExplain?: (
    linkIndex: number,
    productId?: string,
    title?: string,
  ) => Promise<ExplainActionResult>;
  cancelExplain?: (
    linkIndex?: number,
    productId?: string,
    title?: string,
  ) => Promise<ExplainActionResult>;
  publishSellingPoint?: (
    text: string,
    options: { pinAfterPublish: boolean; deferIfHumanActive: boolean },
  ) => Promise<ExplainCarouselSellingPointResult>;
  sendPromptBoard?: (text: string) => Promise<{ ok: boolean; message: string }>;
  detectCaptcha?: () => string | null;
  detectLiveDomExplaining?: () => { linkIndex: number; title?: string } | null;
  onSnapshot?: (snapshot: ExplainCarouselRuntimeSnapshot) => void;
  onLog?: (level: 'info' | 'warn' | 'error', message: string) => void;
  onError?: (message: string, reason?: string) => void;
  onRunningChange?: (running: boolean, reason: string) => void;
  now?: () => number;
  setTimeoutFn?: (cb: () => void, ms: number) => unknown;
  clearTimeoutFn?: (handle: unknown) => void;
  rng?: () => number;
}

function cloneConfig(config: ExplainCarouselTemplateConfig): ExplainCarouselTemplateConfig {
  return {
    ...config,
    selectedProductIds: Array.isArray(config.selectedProductIds)
      ? [...config.selectedProductIds]
      : [],
    selectedIndices: Array.isArray(config.selectedIndices) ? [...config.selectedIndices] : [],
  };
}

function isOfflineStatus(liveStatus?: string): boolean {
  const s = String(liveStatus || '').trim();
  return s.includes('未开播') || s.includes('已下播') || s.includes('已结束');
}

function extractLinkDigits(raw?: string): number {
  const digits = String(raw || '').replace(/[^\d]/g, '');
  return digits ? Number(digits) : 0;
}

function getProductKey(product: LiveConsoleProductItem): string {
  return product.productId || String(product.linkIndex);
}

/**
 * 解析自动卖点 / 提词文案优先级：
 * `sellingPointNote` (`elastic_title`) → 店内知识库 `storeProducts[].sellingPoints` → 商品标题 → 空字符串（跳过）。
 */
export function resolveExplainSellingPointText(
  liveProduct: LiveConsoleProductItem,
  storeProducts: ProductItem[],
): string {
  const elastic = String(liveProduct.sellingPointNote || '').trim();
  if (elastic) return elastic;

  const matchedStore = storeProducts.find((sp) => {
    if (sp.enabled === false) return false;
    if (
      sp.douyinProductId &&
      liveProduct.productId &&
      String(sp.douyinProductId).trim() === String(liveProduct.productId).trim()
    ) {
      return true;
    }
    return false;
  }) ||
    storeProducts.find((sp) => {
      if (sp.enabled === false) return false;
      if (sp.linkNo && liveProduct.linkNo && sp.linkNo.trim() === liveProduct.linkNo.trim()) {
        return true;
      }
      return liveProduct.linkIndex > 0 && extractLinkDigits(sp.linkNo) === liveProduct.linkIndex;
    });

  const storeSellingPoints = String(matchedStore?.sellingPoints || '').trim();
  if (storeSellingPoints) return storeSellingPoints;

  return String(liveProduct.title || '').trim();
}

/**
 * 自动讲解轮播控制器：支持单品一直讲 / 周期弹卡、多商品顺序/随机轮播、
 * 卖点与提词 60s 同品防刷屏节流、人工切品平滑跟锁、未开播挂起、3 次失败/验证码熔断，
 * 以及与 `ExplainArbitrator` / `AutoExplainController` 的无死锁插队让位协作。
 */
export class ExplainCarouselController {
  private config: ExplainCarouselTemplateConfig;
  private liveProducts: LiveConsoleProductItem[] = [];
  private storeProducts: ProductItem[] = [];
  private liveStatus?: string;

  private running = false;
  private status: ExplainCarouselRuntimeSnapshot['status'] = 'idle';
  private phase: ExplainCarouselRuntimeSnapshot['phase'] = 'idle';

  private roundOrder: number[] = [];
  private cursorIndex = 0;
  private targetSignature = '';
  private cycleCount = 0;
  private consecutiveFailures = 0;

  private explicitSingleLinkIndex?: number;
  private explicitSingleProductId?: string;
  private lockedLinkIndex: number | null = null;
  private lockedProductId?: string;
  private lockedTitle?: string;

  private currentLinkIndex: number | null = null;
  private currentProductId?: string;
  private currentTitle?: string;
  private nextActionAt?: number;
  private yieldedToLinkIndex?: number | null;
  private yieldReason?: string;
  private yieldedAt?: number;
  private lastError?: string;

  private lastSellingPointProductKey: string | null = null;
  private lastSellingPointAtByProduct = new Map<string, number>();
  private lastPromptBoardProductKey: string | null = null;
  private lastPromptBoardAtByProduct = new Map<string, number>();

  private timerHandle: unknown = null;
  private resumeGraceTimerHandle: unknown = null;
  private inFlight = false;
  private pendingResume = false;
  private awaitingPostYieldStart = false;
  private selfCancelling = false;
  private inFlightStartTargetLinkIndex: number | null = null;
  private epoch = 0;
  private destroyed = false;

  private readonly arbitrator?: ExplainArbitrator;
  private readonly unsubscribeArbitrator?: () => void;
  private readonly startExplain: NonNullable<ExplainCarouselControllerDeps['startExplain']>;
  private readonly cancelExplain: NonNullable<ExplainCarouselControllerDeps['cancelExplain']>;
  private readonly publishSellingPoint: NonNullable<
    ExplainCarouselControllerDeps['publishSellingPoint']
  >;
  private readonly sendPromptBoard: NonNullable<ExplainCarouselControllerDeps['sendPromptBoard']>;
  private readonly detectCaptcha: NonNullable<ExplainCarouselControllerDeps['detectCaptcha']>;
  private readonly detectLiveDomExplaining?: ExplainCarouselControllerDeps['detectLiveDomExplaining'];
  private readonly onSnapshot?: ExplainCarouselControllerDeps['onSnapshot'];
  private readonly onLog?: ExplainCarouselControllerDeps['onLog'];
  private readonly onError?: ExplainCarouselControllerDeps['onError'];
  private readonly onRunningChange?: ExplainCarouselControllerDeps['onRunningChange'];
  private readonly now: () => number;
  private readonly setTimeoutFn: (cb: () => void, ms: number) => unknown;
  private readonly clearTimeoutFn: (handle: unknown) => void;
  private readonly rng: () => number;

  constructor(deps: ExplainCarouselControllerDeps = {}) {
    const defaults = createDefaultLiveAutomationConfig();
    this.config = cloneConfig(deps.initialConfig ?? defaults.explainCarousel);
    this.explicitSingleLinkIndex =
      typeof deps.initialSingleLinkIndex === 'number' && deps.initialSingleLinkIndex > 0
        ? Math.round(deps.initialSingleLinkIndex)
        : undefined;
    this.explicitSingleProductId = deps.initialSingleProductId?.trim() || undefined;
    this.cursorIndex =
      typeof deps.initialCursor === 'number' && deps.initialCursor >= 0
        ? Math.floor(deps.initialCursor)
        : 0;
    this.liveStatus = deps.initialLiveStatus;
    this.arbitrator = deps.arbitrator;

    this.startExplain =
      deps.startExplain ??
      ((linkIndex, productId, title) => clickLiveControlExplainButton(linkIndex, productId, title));
    this.cancelExplain =
      deps.cancelExplain ??
      ((linkIndex, productId, title) =>
        clickLiveControlCancelExplainButton(linkIndex, productId, title));
    this.publishSellingPoint =
      deps.publishSellingPoint ??
      ((text, options) => publishLiveControlComment(text, options));
    this.sendPromptBoard = deps.sendPromptBoard ?? ((text) => sendLiveControlAnchorPromptBoard(text));
    this.detectCaptcha = deps.detectCaptcha ?? (() => detectLiveControlCaptcha());
    this.detectLiveDomExplaining = deps.detectLiveDomExplaining;
    this.onSnapshot = deps.onSnapshot;
    this.onLog = deps.onLog;
    this.onError = deps.onError;
    this.onRunningChange = deps.onRunningChange;
    this.now = deps.now ?? (() => Date.now());
    this.setTimeoutFn = deps.setTimeoutFn ?? ((cb, ms) => globalThis.setTimeout(cb, ms));
    this.clearTimeoutFn =
      deps.clearTimeoutFn ??
      ((handle) => {
        if (handle !== null && handle !== undefined) {
          globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>);
        }
      });
    this.rng = deps.rng ?? Math.random;

    if (this.arbitrator) {
      this.arbitrator.setInterleaveEnabled(this.config.interleaveWithAiExplain);
      this.unsubscribeArbitrator = this.arbitrator.subscribe((state) => {
        this.handleArbitratorState(state);
      });
    }
  }

  private clearPhaseTimer(): void {
    if (this.timerHandle !== null) {
      this.clearTimeoutFn(this.timerHandle);
      this.timerHandle = null;
    }
    this.nextActionAt = undefined;
  }

  private clearResumeGraceTimer(): void {
    if (this.resumeGraceTimerHandle !== null) {
      this.clearTimeoutFn(this.resumeGraceTimerHandle);
      this.resumeGraceTimerHandle = null;
    }
  }

  private clearAllTimers(): void {
    this.clearPhaseTimer();
    this.clearResumeGraceTimer();
  }

  private emitSnapshot(): void {
    if (this.destroyed) return;
    this.onSnapshot?.(this.getSnapshot());
  }

  private log(level: 'info' | 'warn' | 'error', message: string): void {
    this.onLog?.(level, message);
  }

  private getTargets(): LiveConsoleProductItem[] {
    return resolveExplainCarouselTargets(this.config, this.liveProducts);
  }

  private rebuildRoundOrder(targets: LiveConsoleProductItem[], resetCursor: boolean): void {
    const nextSig = targets.map((t) => `${t.linkIndex}:${t.productId}`).join('|');
    this.targetSignature = nextSig;
    this.roundOrder = buildCommentSendOrder(targets.length, this.config.order, this.rng);
    if (resetCursor || targets.length === 0) {
      this.cursorIndex = 0;
    } else {
      this.cursorIndex = this.cursorIndex % targets.length;
    }
  }

  private resolveSingleTarget(): LiveConsoleProductItem | null {
    if (this.explicitSingleProductId) {
      const byPid = this.liveProducts.find((p) => p.productId === this.explicitSingleProductId);
      if (byPid) return byPid;
    }
    if (this.explicitSingleLinkIndex && this.explicitSingleLinkIndex > 0) {
      const byIdx = this.liveProducts.find((p) => p.linkIndex === this.explicitSingleLinkIndex);
      if (byIdx) return byIdx;
    }
    if (this.lockedProductId) {
      const byLockedPid = this.liveProducts.find((p) => p.productId === this.lockedProductId);
      if (byLockedPid) return byLockedPid;
    }
    if (this.lockedLinkIndex && this.lockedLinkIndex > 0) {
      const byLockedIdx = this.liveProducts.find((p) => p.linkIndex === this.lockedLinkIndex);
      if (byLockedIdx) return byLockedIdx;
    }
    const explaining = this.liveProducts.find((p) => p.isExplaining);
    if (explaining) return explaining;
    const targets = this.getTargets();
    if (targets.length > 0) return targets[0];
    return this.liveProducts[0] || null;
  }

  private hasExplicitSingleLock(): boolean {
    return Boolean(
      this.explicitSingleProductId ||
        (this.explicitSingleLinkIndex && this.explicitSingleLinkIndex > 0),
    );
  }

  private lockSingleProduct(product: LiveConsoleProductItem | null): void {
    this.lockedLinkIndex = product ? product.linkIndex : null;
    this.lockedProductId = product?.productId;
    this.lockedTitle = product?.title;
    this.currentLinkIndex = product ? product.linkIndex : null;
    this.currentProductId = product?.productId;
    this.currentTitle = product?.title;
  }

  private adoptExternalManualSwitch(
    nextTarget: LiveConsoleProductItem,
    resetPeriodicHold: boolean,
  ): void {
    this.lockSingleProduct(nextTarget);
    this.log('info', `检测到手动切换至 ${nextTarget.linkIndex}号，已更新单品锁定目标`);
    if (
      resetPeriodicHold &&
      this.running &&
      this.config.singleMode === 'periodic' &&
      this.status !== 'error_paused' &&
      !isOfflineStatus(this.liveStatus) &&
      !this.isYieldedActive()
    ) {
      this.epoch += 1;
      this.clearPhaseTimer();
      this.runSideEffectsIfAllowed(nextTarget, this.epoch);
      this.schedulePhase(this.config.durationSec * 1000, 'running', 'holding', () => {
        void this.runCancelStep(nextTarget, false);
      });
    }
  }

  private resolveExternalDomSwitchTarget(): LiveConsoleProductItem | null {
    if (
      this.config.multiEnabled ||
      this.hasExplicitSingleLock() ||
      isOfflineStatus(this.liveStatus) ||
      this.isYieldedActive() ||
      this.resumeGraceTimerHandle !== null ||
      this.awaitingPostYieldStart ||
      this.selfCancelling ||
      this.inFlightStartTargetLinkIndex !== null
    ) {
      return null;
    }
    const domExp = this.detectLiveDomExplaining?.();
    if (
      !domExp ||
      !(domExp.linkIndex > 0) ||
      this.lockedLinkIndex === null ||
      domExp.linkIndex === this.lockedLinkIndex
    ) {
      return null;
    }
    const found = this.liveProducts.find((p) => p.linkIndex === domExp.linkIndex);
    if (found) {
      return { ...found, isExplaining: true };
    }
    return {
      linkIndex: domExp.linkIndex,
      linkNo: `${domExp.linkIndex}号链接`,
      productId: `dom_${domExp.linkIndex}`,
      title: domExp.title || `${domExp.linkIndex}号商品`,
      thumbnailUrl: '',
      minPriceYuan: 0,
      priceText: '到手价',
      payOrderGmvYuan: 0,
      payOrderNum: 0,
      isExplaining: true,
      updatedAt: this.now(),
    };
  }

  private clearYieldFields(): void {
    this.yieldedToLinkIndex = undefined;
    this.yieldReason = undefined;
    this.yieldedAt = undefined;
  }

  private isYieldedActive(): boolean {
    return this.status === 'yielded_to_ai' || (
      this.config.interleaveWithAiExplain && Boolean(this.arbitrator?.isAiOwning())
    );
  }

  private tripCircuitBreaker(message: string, reason: string): void {
    this.epoch += 1;
    this.pendingResume = false;
    this.awaitingPostYieldStart = false;
    this.clearAllTimers();
    this.running = false;
    this.status = 'error_paused';
    this.phase = 'error_paused';
    this.lastError = message;
    this.clearYieldFields();
    this.arbitrator?.setCarouselActive(false);
    this.log('error', message);
    this.onRunningChange?.(false, reason);
    this.onError?.(message, reason);
    this.emitSnapshot();
  }

  private enterYieldedState(state: ExplainArbitratorState): void {
    this.epoch += 1;
    this.pendingResume = false;
    this.awaitingPostYieldStart = true;
    this.clearAllTimers();
    this.selfCancelling = false;
    this.inFlightStartTargetLinkIndex = null;
    this.status = 'yielded_to_ai';
    this.phase = 'yielded_to_ai';
    this.yieldedToLinkIndex = state.aiLinkIndex;
    this.yieldReason = state.aiReason;
    this.yieldedAt = this.yieldedAt ?? state.claimedAt ?? this.now();
    this.log('info', `已让位给 AI 讲解（${state.aiReason || `${state.aiLinkIndex ?? ''}号`}）`);
    this.emitSnapshot();
  }

  private scheduleResumeAfterGrace(delayMs: number): void {
    this.clearAllTimers();
    this.clearYieldFields();
    const safeDelay = Math.max(0, Math.round(delayMs));
    const currentEpoch = this.epoch;
    this.status = 'waiting';
    this.phase = 'waiting';
    this.nextActionAt = this.now() + safeDelay;
    this.resumeGraceTimerHandle = this.setTimeoutFn(() => {
      this.resumeGraceTimerHandle = null;
      this.nextActionAt = undefined;
      if (
        this.destroyed ||
        !this.running ||
        currentEpoch !== this.epoch ||
        isOfflineStatus(this.liveStatus) ||
        this.isYieldedActive()
      ) {
        return;
      }
      this.log('info', 'AI 讲解已结束，恢复自动讲解轮播');
      this.startFromCurrentCursor();
    }, safeDelay);
    this.emitSnapshot();
  }

  private handleArbitratorState(state: ExplainArbitratorState): void {
    if (this.destroyed || !this.running || this.status === 'error_paused') return;
    if (isOfflineStatus(this.liveStatus)) return;
    if (!this.config.interleaveWithAiExplain) return;

    if (state.owner === 'ai_danmaku') {
      if (
        this.status !== 'yielded_to_ai' ||
        this.yieldedToLinkIndex !== state.aiLinkIndex ||
        this.yieldReason !== state.aiReason
      ) {
        this.enterYieldedState(state);
      }
      return;
    }

    if (this.status === 'yielded_to_ai') {
      const graceRemaining =
        state.resumeGraceUntil !== undefined ? state.resumeGraceUntil - this.now() : 0;
      if (graceRemaining > 0) {
        this.scheduleResumeAfterGrace(graceRemaining);
      } else {
        this.clearYieldFields();
        this.startFromCurrentCursor();
      }
    }
  }

  private schedulePhase(
    delayMs: number,
    nextStatus: ExplainCarouselRuntimeSnapshot['status'],
    nextPhase: ExplainCarouselRuntimeSnapshot['phase'],
    callback: () => void,
  ): void {
    this.clearPhaseTimer();
    if (this.destroyed || !this.running || isOfflineStatus(this.liveStatus)) return;
    const safeDelay = Math.max(0, Math.round(delayMs));
    const currentEpoch = this.epoch;
    this.status = nextStatus;
    this.phase = nextPhase;
    this.nextActionAt = this.now() + safeDelay;
    this.timerHandle = this.setTimeoutFn(() => {
      this.timerHandle = null;
      this.nextActionAt = undefined;
      if (
        this.destroyed ||
        !this.running ||
        currentEpoch !== this.epoch ||
        isOfflineStatus(this.liveStatus) ||
        this.isYieldedActive()
      ) {
        return;
      }
      callback();
    }, safeDelay);
    this.emitSnapshot();
  }

  private runSideEffectsIfAllowed(product: LiveConsoleProductItem, currentEpoch: number): void {
    if (!this.config.autoSendSellingPoint && !this.config.autoPromptBoard) return;
    const text = resolveExplainSellingPointText(product, this.storeProducts);
    if (!text) return;

    const productKey = getProductKey(product);
    const now = this.now();

    if (this.config.autoSendSellingPoint) {
      const isSameRepeat = this.lastSellingPointProductKey === productKey;
      const lastAt = this.lastSellingPointAtByProduct.get(productKey);
      if (
        !isSameRepeat ||
        lastAt === undefined ||
        now - lastAt >= EXPLAIN_CAROUSEL_SELLING_POINT_THROTTLE_MS
      ) {
        this.lastSellingPointProductKey = productKey;
        this.lastSellingPointAtByProduct.set(productKey, now);
        void this.publishSellingPoint(text, {
          pinAfterPublish: Boolean(this.config.autoPinSellingPoint),
          deferIfHumanActive: true,
        })
          .then((res) => {
            if (this.destroyed || currentEpoch !== this.epoch) return;
            if (res.deferred) {
              this.lastSellingPointAtByProduct.delete(productKey);
              this.log('warn', res.message || '人工输入中，跳过本次卖点评论发送');
            } else if (!res.ok) {
              this.lastSellingPointAtByProduct.delete(productKey);
              this.log('warn', `自动发送卖点失败：${res.message}`);
            }
          })
          .catch((err) => {
            if (this.destroyed || currentEpoch !== this.epoch) return;
            this.lastSellingPointAtByProduct.delete(productKey);
            this.log('warn', `自动发送卖点异常：${err instanceof Error ? err.message : String(err)}`);
          });
      }
    }

    if (this.config.autoPromptBoard) {
      const isSameRepeat = this.lastPromptBoardProductKey === productKey;
      const lastAt = this.lastPromptBoardAtByProduct.get(productKey);
      if (
        !isSameRepeat ||
        lastAt === undefined ||
        now - lastAt >= EXPLAIN_CAROUSEL_SELLING_POINT_THROTTLE_MS
      ) {
        this.lastPromptBoardProductKey = productKey;
        this.lastPromptBoardAtByProduct.set(productKey, now);
        void this.sendPromptBoard(text)
          .then((res) => {
            if (this.destroyed || currentEpoch !== this.epoch) return;
            if (!res.ok) {
              this.lastPromptBoardAtByProduct.delete(productKey);
              this.log('warn', `自动提词失败：${res.message}`);
            }
          })
          .catch((err) => {
            if (this.destroyed || currentEpoch !== this.epoch) return;
            this.lastPromptBoardAtByProduct.delete(productKey);
            this.log('warn', `自动提词异常：${err instanceof Error ? err.message : String(err)}`);
          });
      }
    }
  }

  private handleActionFailure(message: string, retryCallback?: () => void): void {
    this.consecutiveFailures += 1;
    this.lastError = message;
    const captchaReason = this.detectCaptcha();
    if (captchaReason) {
      this.tripCircuitBreaker(
        `检测到验证码或风控弹窗（${captchaReason}），自动讲解轮播已熔断暂停`,
        'captcha',
      );
      return;
    }
    if (this.consecutiveFailures >= EXPLAIN_CAROUSEL_MAX_CONSECUTIVE_FAILURES) {
      this.tripCircuitBreaker(message, 'circuit_breaker');
      return;
    }
    this.log(
      'warn',
      `自动讲解操作失败（${this.consecutiveFailures}/${EXPLAIN_CAROUSEL_MAX_CONSECUTIVE_FAILURES}）：${message}`,
    );
    const retryMs = this.config.singleMode === 'continuous' && !this.config.multiEnabled
      ? EXPLAIN_CAROUSEL_CONTINUOUS_PATROL_MS
      : this.config.intervalSec * 1000;
    this.schedulePhase(retryMs, 'waiting', 'waiting', () => {
      if (retryCallback) {
        retryCallback();
      } else {
        this.startFromCurrentCursor();
      }
    });
  }

  private startFromCurrentCursor(): void {
    if (this.destroyed || !this.running) return;
    if (isOfflineStatus(this.liveStatus)) {
      this.clearAllTimers();
      this.status = 'paused_offline';
      this.phase = 'paused_offline';
      this.arbitrator?.setCarouselActive(false);
      this.emitSnapshot();
      return;
    }
    if (this.config.interleaveWithAiExplain && this.arbitrator?.isAiOwning()) {
      this.enterYieldedState(this.arbitrator.getState());
      return;
    }

    if (this.config.multiEnabled) {
      const targets = this.getTargets();
      if (targets.length === 0) {
        this.clearPhaseTimer();
        this.status = 'exhausted';
        this.phase = 'idle';
        this.emitSnapshot();
        return;
      }
      const nextSig = targets.map((t) => `${t.linkIndex}:${t.productId}`).join('|');
      if (nextSig !== this.targetSignature || this.roundOrder.length !== targets.length) {
        this.rebuildRoundOrder(targets, false);
      }
      if (this.cursorIndex >= this.roundOrder.length) {
        this.cursorIndex = 0;
      }
      const targetIdx = this.roundOrder[this.cursorIndex] ?? 0;
      const target = targets[targetIdx];
      if (!target) {
        this.cursorIndex = 0;
        this.status = 'exhausted';
        this.phase = 'idle';
        this.emitSnapshot();
        return;
      }
      void this.runStartStep(target, true);
      return;
    }

    // Single-product mode
    const single = this.resolveSingleTarget();
    if (!single) {
      this.clearPhaseTimer();
      this.status = 'exhausted';
      this.phase = 'idle';
      this.emitSnapshot();
      return;
    }
    this.lockSingleProduct(single);

    const domSwitch = this.resolveExternalDomSwitchTarget();
    if (domSwitch) {
      if (this.config.singleMode === 'periodic') {
        this.adoptExternalManualSwitch(domSwitch, true);
        return;
      }
      this.adoptExternalManualSwitch(domSwitch, false);
      this.runSideEffectsIfAllowed(domSwitch, this.epoch);
      this.schedulePhase(
        EXPLAIN_CAROUSEL_CONTINUOUS_PATROL_MS,
        'running',
        'holding',
        () => this.runContinuousPatrol(),
      );
      return;
    }

    if (this.config.singleMode === 'continuous') {
      if (single.isExplaining && this.status !== 'waiting') {
        this.awaitingPostYieldStart = false;
        this.runSideEffectsIfAllowed(single, this.epoch);
        this.schedulePhase(
          EXPLAIN_CAROUSEL_CONTINUOUS_PATROL_MS,
          'running',
          'holding',
          () => this.runContinuousPatrol(),
        );
        return;
      }
      void this.runStartStep(single, false);
      return;
    }

    void this.runStartStep(single, false);
  }

  private runContinuousPatrol(): void {
    if (this.destroyed || !this.running || this.config.multiEnabled) return;
    if (this.config.singleMode !== 'continuous') {
      this.startFromCurrentCursor();
      return;
    }
    if (isOfflineStatus(this.liveStatus)) {
      this.clearAllTimers();
      this.status = 'paused_offline';
      this.phase = 'paused_offline';
      this.emitSnapshot();
      return;
    }
    if (this.isYieldedActive()) return;

    const target = this.resolveSingleTarget();
    if (!target) {
      this.clearPhaseTimer();
      this.status = 'exhausted';
      this.phase = 'idle';
      this.emitSnapshot();
      return;
    }
    this.lockSingleProduct(target);
    const domSwitch = this.resolveExternalDomSwitchTarget();
    if (domSwitch) {
      this.adoptExternalManualSwitch(domSwitch, false);
      this.runSideEffectsIfAllowed(domSwitch, this.epoch);
      this.schedulePhase(
        EXPLAIN_CAROUSEL_CONTINUOUS_PATROL_MS,
        'running',
        'holding',
        () => this.runContinuousPatrol(),
      );
      return;
    }
    if (target.isExplaining) {
      this.schedulePhase(
        EXPLAIN_CAROUSEL_CONTINUOUS_PATROL_MS,
        'running',
        'holding',
        () => this.runContinuousPatrol(),
      );
      return;
    }
    void this.runStartStep(target, false);
  }

  private resumeIfPendingAfterStaleEpoch(): void {
    if (
      !this.destroyed &&
      this.pendingResume &&
      this.running &&
      !isOfflineStatus(this.liveStatus) &&
      !this.isYieldedActive() &&
      this.status !== 'error_paused' &&
      this.timerHandle === null &&
      this.resumeGraceTimerHandle === null
    ) {
      this.pendingResume = false;
      this.startFromCurrentCursor();
    }
  }

  private async runStartStep(target: LiveConsoleProductItem, isMulti: boolean): Promise<void> {
    if (this.destroyed || !this.running) return;
    if (this.inFlight) {
      this.pendingResume = true;
      return;
    }
    this.pendingResume = false;
    if (isOfflineStatus(this.liveStatus) || this.isYieldedActive()) return;

    const captchaReason = this.detectCaptcha();
    if (captchaReason) {
      this.tripCircuitBreaker(
        `检测到验证码或风控弹窗（${captchaReason}），自动讲解轮播已熔断暂停`,
        'captcha',
      );
      return;
    }

    const currentEpoch = this.epoch;
    this.inFlight = true;
    this.inFlightStartTargetLinkIndex = target.linkIndex;
    this.currentLinkIndex = target.linkIndex;
    this.currentProductId = target.productId;
    this.currentTitle = target.title;
    this.status = 'running';
    this.phase = 'holding';
    this.emitSnapshot();

    let res: ExplainActionResult;
    try {
      res = await this.startExplain(target.linkIndex, target.productId, target.title);
    } catch (err) {
      res = { ok: false, message: err instanceof Error ? err.message : String(err) };
    } finally {
      this.inFlight = false;
      this.inFlightStartTargetLinkIndex = null;
    }

    if (
      this.destroyed ||
      !this.running ||
      currentEpoch !== this.epoch ||
      isOfflineStatus(this.liveStatus) ||
      this.isYieldedActive()
    ) {
      if (!this.destroyed && currentEpoch !== this.epoch) {
        this.resumeIfPendingAfterStaleEpoch();
      }
      return;
    }

    if (!res.ok) {
      this.handleActionFailure(res.message || `启动 ${target.linkIndex}号 讲解失败`);
      return;
    }

    if (!(res.alreadyExplaining && this.config.singleMode === 'periodic')) {
      this.consecutiveFailures = 0;
      this.lastError = undefined;
    }
    this.awaitingPostYieldStart = false;
    this.runSideEffectsIfAllowed(target, currentEpoch);

    if (this.config.singleMode === 'continuous' && !isMulti) {
      this.schedulePhase(
        EXPLAIN_CAROUSEL_CONTINUOUS_PATROL_MS,
        'running',
        'holding',
        () => this.runContinuousPatrol(),
      );
      return;
    }

    if (this.config.singleMode === 'continuous' && isMulti) {
      this.schedulePhase(this.config.durationSec * 1000, 'running', 'holding', () => {
        this.advanceCursorAndScheduleNext(true, 0);
      });
      return;
    }

    // Periodic mode: hold for durationSec, then cancelExplain
    this.schedulePhase(this.config.durationSec * 1000, 'running', 'holding', () => {
      void this.runCancelStep(target, isMulti);
    });
  }

  private async runCancelStep(target: LiveConsoleProductItem, isMulti: boolean): Promise<void> {
    if (this.destroyed || !this.running) return;
    if (this.inFlight) {
      this.pendingResume = true;
      return;
    }
    this.pendingResume = false;
    if (isOfflineStatus(this.liveStatus) || this.isYieldedActive()) return;

    if (!isMulti) {
      const domSwitch = this.resolveExternalDomSwitchTarget();
      if (domSwitch) {
        this.adoptExternalManualSwitch(domSwitch, true);
        return;
      }
    }

    const captchaReason = this.detectCaptcha();
    if (captchaReason) {
      this.tripCircuitBreaker(
        `检测到验证码或风控弹窗（${captchaReason}），自动讲解轮播已熔断暂停`,
        'captcha',
      );
      return;
    }

    const cancelLink =
      !isMulti && this.lockedLinkIndex ? this.lockedLinkIndex : target.linkIndex;
    const cancelPid = !isMulti && this.lockedProductId ? this.lockedProductId : target.productId;
    const cancelTitle = !isMulti && this.lockedTitle ? this.lockedTitle : target.title;

    const currentEpoch = this.epoch;
    this.inFlight = true;
    this.selfCancelling = true;
    this.emitSnapshot();

    let res: ExplainActionResult;
    try {
      res = await this.cancelExplain(cancelLink, cancelPid, cancelTitle);
    } catch (err) {
      res = { ok: false, message: err instanceof Error ? err.message : String(err) };
    } finally {
      this.inFlight = false;
      this.selfCancelling = false;
    }

    if (
      this.destroyed ||
      !this.running ||
      currentEpoch !== this.epoch ||
      isOfflineStatus(this.liveStatus) ||
      this.isYieldedActive()
    ) {
      if (!this.destroyed && currentEpoch !== this.epoch) {
        this.resumeIfPendingAfterStaleEpoch();
      }
      return;
    }

    if (!res.ok) {
      this.handleActionFailure(res.message || `取消 ${cancelLink}号 讲解失败`, () => {
        void this.runCancelStep(target, isMulti);
      });
      return;
    }

    this.consecutiveFailures = 0;
    this.lastError = undefined;
    this.advanceCursorAndScheduleNext(isMulti, this.config.intervalSec * 1000);
  }

  private advanceCursorAndScheduleNext(isMulti: boolean, waitMs: number): void {
    if (isMulti) {
      const targets = this.getTargets();
      if (targets.length === 0) {
        this.clearPhaseTimer();
        this.status = 'exhausted';
        this.phase = 'idle';
        this.emitSnapshot();
        return;
      }
      if (this.roundOrder.length !== targets.length) {
        this.rebuildRoundOrder(targets, true);
      } else if (this.cursorIndex + 1 >= this.roundOrder.length) {
        this.cycleCount += 1;
        if (!this.config.loopRestart) {
          this.epoch += 1;
          this.clearAllTimers();
          this.running = false;
          this.status = 'exhausted';
          this.phase = 'idle';
          this.arbitrator?.setCarouselActive(false);
          this.log('info', '多商品轮播已完成本轮，未开启重新轮播，已自动停止');
          this.onRunningChange?.(false, 'completed');
          this.emitSnapshot();
          return;
        }
        this.rebuildRoundOrder(targets, true);
      } else {
        this.cursorIndex += 1;
      }
    } else {
      this.cycleCount += 1;
    }

    if (waitMs <= 0) {
      this.startFromCurrentCursor();
      return;
    }
    this.schedulePhase(waitMs, 'waiting', 'waiting', () => {
      this.startFromCurrentCursor();
    });
  }

  setRunning(running: boolean): void {
    if (this.destroyed) return;
    if (!running) {
      this.epoch += 1;
      this.pendingResume = false;
      this.awaitingPostYieldStart = false;
      this.clearAllTimers();
      this.selfCancelling = false;
      this.inFlightStartTargetLinkIndex = null;
      this.running = false;
      this.status = 'idle';
      this.phase = 'idle';
      this.clearYieldFields();
      this.arbitrator?.setCarouselActive(false);
      this.emitSnapshot();
      return;
    }

    if (this.running) return;
    this.epoch += 1;
    this.pendingResume = false;
    this.clearAllTimers();
    this.running = true;
    this.consecutiveFailures = 0;
    this.lastError = undefined;
    this.clearYieldFields();

    if (isOfflineStatus(this.liveStatus)) {
      this.status = 'paused_offline';
      this.phase = 'paused_offline';
      this.arbitrator?.setCarouselActive(false);
      this.log('info', '直播间未开播，自动讲解轮播已挂起');
      this.emitSnapshot();
      return;
    }

    this.arbitrator?.setInterleaveEnabled(this.config.interleaveWithAiExplain);
    this.arbitrator?.setCarouselActive(true);

    if (!this.config.multiEnabled) {
      this.lockedLinkIndex = null;
      this.lockedProductId = undefined;
      this.lockedTitle = undefined;
      this.lockSingleProduct(this.resolveSingleTarget());
    } else {
      this.rebuildRoundOrder(this.getTargets(), this.cursorIndex === 0);
    }

    if (this.config.interleaveWithAiExplain && this.arbitrator?.isAiOwning()) {
      this.enterYieldedState(this.arbitrator.getState());
      return;
    }

    this.startFromCurrentCursor();
  }

  updateConfig(config: ExplainCarouselTemplateConfig): void {
    if (this.destroyed) return;
    const prevOrder = this.config.order;
    const prevMulti = this.config.multiEnabled;
    const prevSingleMode = this.config.singleMode;
    const prevMode = this.config.selectionMode;
    const prevSig = this.targetSignature;
    const prevInterleave = this.config.interleaveWithAiExplain;
    const wasExhausted = this.running && this.status === 'exhausted';

    this.config = cloneConfig(config);
    this.arbitrator?.setInterleaveEnabled(this.config.interleaveWithAiExplain);

    if (this.config.multiEnabled) {
      const targets = this.getTargets();
      const nextSig = targets.map((t) => `${t.linkIndex}:${t.productId}`).join('|');
      if (
        !prevMulti ||
        prevOrder !== this.config.order ||
        prevMode !== this.config.selectionMode ||
        nextSig !== prevSig
      ) {
        this.rebuildRoundOrder(targets, !prevMulti || prevOrder !== this.config.order);
      }
    }

    if (!this.running) {
      this.emitSnapshot();
      return;
    }

    if (prevInterleave !== this.config.interleaveWithAiExplain) {
      if (this.config.interleaveWithAiExplain && this.arbitrator?.isAiOwning()) {
        this.enterYieldedState(this.arbitrator.getState());
        return;
      }
      if (!this.config.interleaveWithAiExplain && this.status === 'yielded_to_ai') {
        this.clearYieldFields();
        this.startFromCurrentCursor();
        return;
      }
    }

    if (
      !isOfflineStatus(this.liveStatus) &&
      !this.isYieldedActive() &&
      this.status !== 'error_paused' &&
      (prevMulti !== this.config.multiEnabled || prevSingleMode !== this.config.singleMode)
    ) {
      this.epoch += 1;
      this.clearAllTimers();
      this.selfCancelling = false;
      if (!this.config.multiEnabled) {
        if (prevMulti) {
          this.lockedLinkIndex = null;
          this.lockedProductId = undefined;
          this.lockedTitle = undefined;
        }
        this.lockSingleProduct(this.resolveSingleTarget());
      }
      if (this.inFlight) {
        this.pendingResume = true;
        this.emitSnapshot();
      } else {
        this.startFromCurrentCursor();
      }
      return;
    }

    if (wasExhausted && !isOfflineStatus(this.liveStatus) && !this.isYieldedActive()) {
      this.startFromCurrentCursor();
      return;
    }

    this.emitSnapshot();
  }

  setSingleTarget(linkIndex?: number, productId?: string): void {
    if (this.destroyed) return;
    const nextLink =
      typeof linkIndex === 'number' && Number.isInteger(linkIndex) && linkIndex > 0
        ? linkIndex
        : undefined;
    const nextPid =
      typeof productId === 'string' && productId.trim() ? productId.trim() : undefined;

    this.explicitSingleLinkIndex = nextLink;
    this.explicitSingleProductId = nextPid;
    this.lockedLinkIndex = null;
    this.lockedProductId = undefined;
    this.lockedTitle = undefined;

    const resolved = this.resolveSingleTarget();
    this.lockSingleProduct(resolved);

    if (this.running && !this.config.multiEnabled) {
      if (
        !isOfflineStatus(this.liveStatus) &&
        !this.isYieldedActive() &&
        this.status !== 'error_paused'
      ) {
        this.epoch += 1;
        this.clearAllTimers();
        this.selfCancelling = false;
        this.log(
          'info',
          nextLink || nextPid
            ? `单品锁定目标已切换至 ${resolved ? `${resolved.linkIndex}号` : nextLink ? `${nextLink}号` : nextPid}`
            : '单品锁定目标已切换为跟随当前讲解',
        );
        if (this.inFlight) {
          this.pendingResume = true;
          this.emitSnapshot();
        } else {
          this.startFromCurrentCursor();
        }
        return;
      }
      this.emitSnapshot();
      return;
    }

    this.emitSnapshot();
  }

  setProducts(liveProducts: LiveConsoleProductItem[], storeProducts?: ProductItem[]): void {
    if (this.destroyed) return;
    this.liveProducts = Array.isArray(liveProducts)
      ? liveProducts.map((p) => ({ ...p }))
      : [];
    if (storeProducts !== undefined) {
      this.storeProducts = Array.isArray(storeProducts)
        ? storeProducts.map((sp) => ({ ...sp }))
        : [];
    }

    const hasExplicitSingleLock = this.hasExplicitSingleLock();

    if (!this.config.multiEnabled && hasExplicitSingleLock && this.lockedLinkIndex === null) {
      const resolved = this.resolveSingleTarget();
      if (resolved) {
        this.lockSingleProduct(resolved);
      }
    }

    const newExplaining = this.liveProducts.find((p) => p.isExplaining) || null;

    if (
      this.running &&
      !this.config.multiEnabled &&
      !hasExplicitSingleLock &&
      !isOfflineStatus(this.liveStatus) &&
      !this.isYieldedActive() &&
      this.resumeGraceTimerHandle === null &&
      !this.awaitingPostYieldStart &&
      !this.selfCancelling &&
      this.inFlightStartTargetLinkIndex === null
    ) {
      if (
        newExplaining &&
        newExplaining.linkIndex > 0 &&
        this.lockedLinkIndex !== null &&
        newExplaining.linkIndex !== this.lockedLinkIndex
      ) {
        this.adoptExternalManualSwitch(newExplaining, true);
        if (this.config.singleMode === 'periodic' && this.status !== 'error_paused') {
          return;
        }
      } else if (
        newExplaining &&
        newExplaining.linkIndex > 0 &&
        newExplaining.linkIndex === this.lockedLinkIndex &&
        this.lockedProductId?.startsWith('dom_')
      ) {
        this.lockSingleProduct(newExplaining);
      }
    } else if (!this.running && !this.config.multiEnabled && !hasExplicitSingleLock) {
      if (
        newExplaining &&
        newExplaining.linkIndex > 0 &&
        newExplaining.linkIndex !== this.currentLinkIndex
      ) {
        this.lockSingleProduct(newExplaining);
      }
    }

    if (
      this.running &&
      this.status === 'exhausted' &&
      !isOfflineStatus(this.liveStatus) &&
      !this.isYieldedActive() &&
      !this.inFlight
    ) {
      this.startFromCurrentCursor();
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
        this.pendingResume = false;
        this.clearAllTimers();
        this.status = 'paused_offline';
        this.phase = 'paused_offline';
        this.clearYieldFields();
        this.arbitrator?.setCarouselActive(false);
        this.log('info', '检测到直播间未开播，自动讲解轮播已暂停挂起');
        this.emitSnapshot();
      }
      return;
    }

    if (this.status === 'paused_offline') {
      this.arbitrator?.setCarouselActive(true);
      if (this.config.interleaveWithAiExplain && this.arbitrator?.isAiOwning()) {
        this.enterYieldedState(this.arbitrator.getState());
        return;
      }
      this.log('info', '检测到直播间开播，自动讲解轮播恢复运行');
      this.startFromCurrentCursor();
    }
  }

  resumeFromAiYieldNow(): void {
    if (this.destroyed || !this.running) return;
    if (this.arbitrator?.isAiOwning()) {
      this.arbitrator.forceResumeCarousel();
      return;
    }
    if (this.status === 'yielded_to_ai') {
      this.scheduleResumeAfterGrace(EXPLAIN_ARBITRATOR_RESUME_GRACE_MS);
    }
  }

  getSnapshot(): ExplainCarouselRuntimeSnapshot {
    const totalTargets = this.config.multiEnabled
      ? this.getTargets().length
      : this.resolveSingleTarget()
        ? 1
        : 0;
    return {
      running: this.running,
      status: this.status,
      phase: this.phase,
      currentLinkIndex: this.currentLinkIndex,
      ...(this.currentProductId !== undefined ? { currentProductId: this.currentProductId } : {}),
      ...(this.currentTitle !== undefined ? { currentTitle: this.currentTitle } : {}),
      cursorIndex: this.cursorIndex,
      totalTargets,
      cycleCount: this.cycleCount,
      consecutiveFailures: this.consecutiveFailures,
      ...(this.nextActionAt !== undefined ? { nextActionAt: this.nextActionAt } : {}),
      ...(this.yieldedToLinkIndex !== undefined
        ? { yieldedToLinkIndex: this.yieldedToLinkIndex }
        : {}),
      ...(this.yieldReason !== undefined ? { yieldReason: this.yieldReason } : {}),
      ...(this.yieldedAt !== undefined ? { yieldedAt: this.yieldedAt } : {}),
      ...(this.lastError !== undefined ? { lastError: this.lastError } : {}),
    };
  }

  destroy(): void {
    this.destroyed = true;
    this.epoch += 1;
    this.pendingResume = false;
    this.awaitingPostYieldStart = false;
    this.clearAllTimers();
    this.running = false;
    this.unsubscribeArbitrator?.();
    this.arbitrator?.setCarouselActive(false);
  }
}
