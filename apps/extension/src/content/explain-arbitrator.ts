export const EXPLAIN_ARBITRATOR_CAMERA_RETURN_CAP_MS = 180_000;
export const EXPLAIN_ARBITRATOR_VERIFYING_CAP_MS = 45_000;
export const EXPLAIN_ARBITRATOR_RESUME_GRACE_MS = 3_000;

export type ExplainArbitratorForceResumeReason = 'cap_expired' | 'manual_resume';

export interface ExplainArbitratorState {
  owner: 'carousel' | 'ai_danmaku' | 'none';
  aiLinkIndex: number | null;
  aiReason?: string;
  waitingCameraReturn: boolean;
  claimedAt?: number;
  releasedAt?: number;
  resumeGraceUntil?: number;
  carouselActive: boolean;
  interleaveEnabled: boolean;
}

export interface ExplainArbitratorOptions {
  interleaveEnabled?: boolean;
  cameraReturnCapMs?: number;
  verifyingCapMs?: number;
  resumeGraceMs?: number;
  now?: () => number;
  setTimeoutFn?: (cb: () => void, ms: number) => unknown;
  clearTimeoutFn?: (handle: unknown) => void;
  onForceResume?: (reason: ExplainArbitratorForceResumeReason) => void;
}

/**
 * 定时讲解轮播与 AI 弹幕/视觉讲解的唯一仲裁器：
 * 确保买家求讲与视觉识款可安全插队、抑制 AI 结束后二次切回默认款打架，
 * 并通过 180s 等待镜头返回安全上限 + 3s 恢复缓冲期防止死锁。
 */
export class ExplainArbitrator {
  private owner: ExplainArbitratorState['owner'] = 'none';
  private aiLinkIndex: number | null = null;
  private aiReason?: string;
  private waitingCameraReturn = false;
  private aiVerifying = false;
  private claimedAt?: number;
  private releasedAt?: number;
  private resumeGraceUntil?: number;
  private carouselActive = false;
  private interleaveEnabled: boolean;

  private cameraReturnCapTimer: unknown = null;
  private verifyingCapTimer: unknown = null;
  private resumeGraceTimer: unknown = null;
  private subscribers = new Set<(state: ExplainArbitratorState) => void>();
  private forceResumeListeners = new Set<(reason: ExplainArbitratorForceResumeReason) => void>();

  private readonly cameraReturnCapMs: number;
  private readonly verifyingCapMs: number;
  private readonly resumeGraceMs: number;
  private readonly now: () => number;
  private readonly setTimeoutFn: (cb: () => void, ms: number) => unknown;
  private readonly clearTimeoutFn: (handle: unknown) => void;

  constructor(options: ExplainArbitratorOptions = {}) {
    this.interleaveEnabled = options.interleaveEnabled !== false;
    this.cameraReturnCapMs = options.cameraReturnCapMs ?? EXPLAIN_ARBITRATOR_CAMERA_RETURN_CAP_MS;
    this.verifyingCapMs = options.verifyingCapMs ?? EXPLAIN_ARBITRATOR_VERIFYING_CAP_MS;
    this.resumeGraceMs = options.resumeGraceMs ?? EXPLAIN_ARBITRATOR_RESUME_GRACE_MS;
    this.now = options.now ?? (() => Date.now());
    this.setTimeoutFn = options.setTimeoutFn ?? ((cb, ms) => globalThis.setTimeout(cb, ms));
    this.clearTimeoutFn =
      options.clearTimeoutFn ??
      ((handle) => {
        if (handle !== null && handle !== undefined) {
          globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>);
        }
      });
    if (options.onForceResume) {
      this.forceResumeListeners.add(options.onForceResume);
    }
  }

  private clearCameraCapTimer(): void {
    if (this.cameraReturnCapTimer !== null) {
      this.clearTimeoutFn(this.cameraReturnCapTimer);
      this.cameraReturnCapTimer = null;
    }
  }

  private clearVerifyingCapTimer(): void {
    if (this.verifyingCapTimer !== null) {
      this.clearTimeoutFn(this.verifyingCapTimer);
      this.verifyingCapTimer = null;
    }
  }

  private clearResumeGraceTimer(): void {
    if (this.resumeGraceTimer !== null) {
      this.clearTimeoutFn(this.resumeGraceTimer);
      this.resumeGraceTimer = null;
    }
    this.resumeGraceUntil = undefined;
  }

  private startResumeGraceTimer(): void {
    this.clearResumeGraceTimer();
    if (!this.carouselActive) return;
    if (this.resumeGraceMs <= 0) return;

    this.resumeGraceUntil = this.now() + this.resumeGraceMs;
    this.resumeGraceTimer = this.setTimeoutFn(() => {
      this.resumeGraceTimer = null;
      this.resumeGraceUntil = undefined;
      this.notifySubscribers();
    }, this.resumeGraceMs);
  }

  private notifySubscribers(): void {
    const snap = this.getState();
    for (const cb of this.subscribers) {
      cb(snap);
    }
  }

  private releaseInternal(
    forceReason: ExplainArbitratorForceResumeReason | null,
    startGrace: boolean,
  ): void {
    this.clearCameraCapTimer();
    this.clearVerifyingCapTimer();
    const prevWasAi = this.owner === 'ai_danmaku';
    this.owner = this.carouselActive ? 'carousel' : 'none';
    this.aiLinkIndex = null;
    this.aiReason = undefined;
    this.waitingCameraReturn = false;
    this.aiVerifying = false;
    this.claimedAt = undefined;
    if (prevWasAi || forceReason !== null) {
      this.releasedAt = this.now();
    }
    if (startGrace && this.carouselActive) {
      this.startResumeGraceTimer();
    }

    if (forceReason !== null) {
      for (const listener of this.forceResumeListeners) {
        listener(forceReason);
      }
    }
    this.notifySubscribers();
  }

  claimAiOwnership(info: {
    linkIndex: number;
    reason: string;
    waitingCameraReturn?: boolean;
    verifying?: boolean;
  }): void {
    const nextWaiting = Boolean(info.waitingCameraReturn);
    const nextVerifying = Boolean(info.verifying) && !nextWaiting;
    const changed =
      this.owner !== 'ai_danmaku' ||
      this.aiLinkIndex !== info.linkIndex ||
      this.aiReason !== info.reason ||
      this.waitingCameraReturn !== nextWaiting;

    this.clearResumeGraceTimer();
    if (this.owner !== 'ai_danmaku') {
      this.claimedAt = this.now();
    }
    this.owner = 'ai_danmaku';
    this.aiLinkIndex = info.linkIndex;
    this.aiReason = info.reason;
    this.waitingCameraReturn = nextWaiting;
    this.aiVerifying = nextVerifying;

    if (nextWaiting) {
      this.clearVerifyingCapTimer();
      if (this.cameraReturnCapTimer === null) {
        this.cameraReturnCapTimer = this.setTimeoutFn(() => {
          this.cameraReturnCapTimer = null;
          if (this.owner === 'ai_danmaku' && this.waitingCameraReturn) {
            this.releaseInternal('cap_expired', true);
          }
        }, this.cameraReturnCapMs);
      }
    } else {
      this.clearCameraCapTimer();
      if (nextVerifying) {
        if (this.verifyingCapTimer === null) {
          this.verifyingCapTimer = this.setTimeoutFn(() => {
            this.verifyingCapTimer = null;
            if (this.owner === 'ai_danmaku' && this.aiVerifying) {
              this.releaseInternal('cap_expired', true);
            }
          }, this.verifyingCapMs);
        }
      } else {
        this.clearVerifyingCapTimer();
      }
    }

    if (changed) {
      this.notifySubscribers();
    }
  }

  releaseAiOwnership(): void {
    if (this.owner !== 'ai_danmaku') return;
    this.releaseInternal(null, true);
  }

  isAiOwning(): boolean {
    return this.owner === 'ai_danmaku';
  }

  isCarouselActive(): boolean {
    return this.carouselActive;
  }

  setCarouselActive(active: boolean): void {
    const next = Boolean(active);
    let changed = this.carouselActive !== next;
    this.carouselActive = next;

    if (!next) {
      if (this.owner === 'carousel') {
        this.owner = 'none';
        changed = true;
      }
      if (this.resumeGraceTimer !== null || this.resumeGraceUntil !== undefined) {
        this.clearResumeGraceTimer();
        changed = true;
      }
    } else if (this.owner === 'none') {
      this.owner = 'carousel';
      changed = true;
    }

    if (changed) {
      this.notifySubscribers();
    }
  }

  setInterleaveEnabled(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.interleaveEnabled === next) return;
    this.interleaveEnabled = next;
    this.notifySubscribers();
  }

  shouldSuppressAiAutoReturn(): boolean {
    return this.carouselActive && this.interleaveEnabled;
  }

  forceResumeCarousel(): void {
    const shouldStartGrace = this.owner === 'ai_danmaku';
    this.releaseInternal('manual_resume', shouldStartGrace);
  }

  getState(): ExplainArbitratorState {
    return {
      owner: this.owner,
      aiLinkIndex: this.aiLinkIndex,
      ...(this.aiReason !== undefined ? { aiReason: this.aiReason } : {}),
      waitingCameraReturn: this.waitingCameraReturn,
      ...(this.claimedAt !== undefined ? { claimedAt: this.claimedAt } : {}),
      ...(this.releasedAt !== undefined ? { releasedAt: this.releasedAt } : {}),
      ...(this.resumeGraceUntil !== undefined ? { resumeGraceUntil: this.resumeGraceUntil } : {}),
      carouselActive: this.carouselActive,
      interleaveEnabled: this.interleaveEnabled,
    };
  }

  subscribe(cb: (state: ExplainArbitratorState) => void): () => void {
    this.subscribers.add(cb);
    return () => {
      this.subscribers.delete(cb);
    };
  }

  onForceResume(cb: (reason: ExplainArbitratorForceResumeReason) => void): () => void {
    this.forceResumeListeners.add(cb);
    return () => {
      this.forceResumeListeners.delete(cb);
    };
  }

  destroy(): void {
    this.clearCameraCapTimer();
    this.clearVerifyingCapTimer();
    this.clearResumeGraceTimer();
    this.subscribers.clear();
    this.forceResumeListeners.clear();
  }
}
