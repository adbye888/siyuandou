import {
  DEFAULT_AUTO_EXPLAIN_CONFIG,
  detectExplainRequestFromComment,
  frameSignatureDiff,
  frameSignatureSimilarity,
  generateId,
  normalizeAutoExplainConfig,
  rankVisualRefsLocally,
  type AutoExplainConfig,
  type AutoExplainLogEntry,
  type AutoExplainTaskState,
  type AutoExplainUiSnapshot,
  type CommentItem,
  type LiveConsoleProductItem,
  type ProductVisualRef,
  type SceneChangeProposal,
  type VisionCandidateScore,
  type VisionVerifyResult,
} from '@douyin-assistant/shared';
import {
  buildProductReferenceCollage,
  captureLiveVideoFrame,
  clickLiveControlExplainButton,
  isLiveVideoReady,
} from './live-control-actions.js';
import type {
  ExplainArbitrator,
  ExplainArbitratorForceResumeReason,
} from './explain-arbitrator.js';

const STORAGE_CONFIG_KEY = 'jjzl_auto_explain_config';
const STORAGE_REFS_KEY = 'jjzl_product_visual_refs';

export interface AutoExplainControllerCallbacks {
  getStoreKey: () => string;
  arbitrator?: ExplainArbitrator;
  onSnapshot: (snap: AutoExplainUiSnapshot) => void;
  onToast?: (msg: string, err?: boolean) => void;
  onVisionVerify: (payload: {
    currentFrameDataUrl: string;
    referenceCollageDataUrl?: string;
    targetLinkIndex?: number | null;
    pendingLinkIndices?: number[];
    products: LiveConsoleProductItem[];
    refCountByLink: Record<number, number>;
    visualNotesByLink?: Record<number, string>;
  }) => Promise<VisionVerifyResult>;
  fallbackFetchImageDataUrl?: (url: string) => Promise<string | null>;
}

export class AutoExplainController {
  private config: AutoExplainConfig = { ...DEFAULT_AUTO_EXPLAIN_CONFIG };
  private allRefs: ProductVisualRef[] = [];
  private products: LiveConsoleProductItem[] = [];
  private task: AutoExplainTaskState | null = null;
  private proposal: SceneChangeProposal | null = null;
  private logs: AutoExplainLogEntry[] = [];
  private verifyingVision = false;
  private lastVerifyResult: VisionVerifyResult | null = null;

  private seenCommentIds = new Set<string>();
  private lastSwitchClickAt = 0;
  private explainingLinkSince: { linkIndex: number; since: number } | null = null;
  private lastAutoRefCaptureAt = 0;

  private pendingConfirmTargetAt: { linkIndex: number; readyAt: number } | null = null;
  private stableBaselineSig: number[] | null = null;
  private candidateChangeSig: number[] | null = null;
  private lastOccludedSig: number[] | null = null;
  private lastSceneCheckAt = 0;
  private lastProposalAt = 0;
  private ticking = false;
  private clickInFlight = false;
  private taskSeq = 0;
  private visionSeq = 0;
  private verifyingStartedAt: number | null = null;
  private destroyed = false;
  private tickHandle: number | null = null;
  private unsubscribeArbitratorForceResume: (() => void) | null = null;

  constructor(private readonly callbacks: AutoExplainControllerCallbacks) {
    if (callbacks.arbitrator) {
      this.unsubscribeArbitratorForceResume = callbacks.arbitrator.onForceResume((reason) => {
        this.handleArbitratorForceResume(reason);
      });
    }
    void this.loadPersisted();
    this.tickHandle = window.setInterval(() => void this.onTick(), 1000);
  }

  destroy(): void {
    this.destroyed = true;
    this.visionSeq += 1;
    this.verifyingVision = false;
    this.unsubscribeArbitratorForceResume?.();
    this.unsubscribeArbitratorForceResume = null;
    this.callbacks.arbitrator?.releaseAiOwnership();
    if (this.tickHandle !== null) {
      window.clearInterval(this.tickHandle);
      this.tickHandle = null;
    }
  }

  private syncArbitratorOwnership(): void {
    const arb = this.callbacks.arbitrator;
    if (!arb) return;
    const t = this.task;
    if (!t) {
      arb.releaseAiOwnership();
      return;
    }
    const isActiveExecution =
      t.phase === 'holding' ||
      t.phase === 'verifying' ||
      t.phase === 'returning' ||
      (t.phase === 'countdown' && this.config.actionMode !== 'manual_only');
    if (!isActiveExecution) {
      arb.releaseAiOwnership();
      return;
    }
    arb.claimAiOwnership({
      linkIndex: t.targetLinkIndex,
      reason: `${t.buyerAuthor} 求讲 ${t.targetLinkIndex}号`,
      waitingCameraReturn: Boolean(t.waitingCameraReturn),
      verifying: t.phase === 'verifying',
    });
  }

  private handleArbitratorForceResume(reason: ExplainArbitratorForceResumeReason): void {
    if (this.destroyed || !this.task) return;
    const prevLink = this.task.targetLinkIndex;
    this.taskSeq += 1;
    this.visionSeq += 1;
    this.verifyingVision = false;
    this.verifyingStartedAt = null;
    this.pendingConfirmTargetAt = null;
    this.task = null;
    this.addLog(
      'returned_default',
      reason === 'cap_expired'
        ? `等待镜头返回或核验超时，已结束 ${prevLink}号 占用并交回自动讲解轮播`
        : `已手动恢复自动讲解轮播，已结束 ${prevLink}号 占用`,
      { linkIndex: prevLink },
    );
    this.emitSnapshot();
  }

  private async loadPersisted(): Promise<void> {
    try {
      const res = await chrome.storage.local.get([STORAGE_CONFIG_KEY, STORAGE_REFS_KEY]);
      if (Array.isArray(res[STORAGE_REFS_KEY])) {
        this.allRefs = res[STORAGE_REFS_KEY] as ProductVisualRef[];
      }
      if (res[STORAGE_CONFIG_KEY]) {
        const stored = res[STORAGE_CONFIG_KEY] as Partial<AutoExplainConfig>;
        if ((stored.configVersion ?? 1) < 4) {
          this.config = normalizeAutoExplainConfig({
            ...stored,
            configVersion: 4,
            sceneChangeThreshold: Math.max(38, Number(stored.sceneChangeThreshold) || 38),
            sceneSettleThreshold: 10,
            suppressScenePopupDuringTask: false,
            waitForCameraReturn: true,
            autoCaptureHistoryRefs: false,
            visionVerifyEnabled: true,
          });
          // Purge unverified legacy 'auto' refs that may have been polluted by posters/close-ups
          const beforeLen = this.allRefs.length;
          this.allRefs = this.allRefs.filter((r) => r.source !== 'auto');
          if (this.allRefs.length !== beforeLen) {
            void this.persistRefs();
            this.addLog(
              'vision_verify',
              `已自动清理 ${beforeLen - this.allRefs.length} 张未核验的自动抓拍旧图（保留人工确认/手动截取图）`,
            );
          }
          void this.persistConfig();
        } else {
          this.config = normalizeAutoExplainConfig(stored);
        }
      }
    } catch {
      // ignore storage errors on context teardown
    }
    this.emitSnapshot();
  }

  private async persistConfig(): Promise<void> {
    try {
      await chrome.storage.local.set({ [STORAGE_CONFIG_KEY]: this.config });
    } catch {
      // ignore
    }
  }

  private async persistRefs(): Promise<void> {
    try {
      await chrome.storage.local.set({ [STORAGE_REFS_KEY]: this.allRefs });
    } catch {
      // ignore
    }
  }

  private get storeKey(): string {
    return this.callbacks.getStoreKey() || 'default';
  }

  private getStoreRefs(): ProductVisualRef[] {
    const key = this.storeKey;
    return this.allRefs.filter((r) => r.storeKey === key);
  }

  private getCurrentExplainingProduct(): LiveConsoleProductItem | null {
    return this.products.find((p) => p.isExplaining) || null;
  }

  private getProductByLink(linkIndex: number): LiveConsoleProductItem | undefined {
    return this.products.find((p) => p.linkIndex === linkIndex);
  }

  private getRefCountsByLink(): Record<number, number> {
    const counts: Record<number, number> = {};
    for (const r of this.getStoreRefs()) {
      counts[r.linkIndex] = (counts[r.linkIndex] || 0) + 1;
    }
    return counts;
  }

  private addLog(
    type: AutoExplainLogEntry['type'],
    message: string,
    extra?: { linkIndex?: number; confidence?: number },
  ): void {
    this.logs.unshift({
      id: generateId('aexp'),
      timestamp: Date.now(),
      type,
      message,
      linkIndex: extra?.linkIndex,
      confidence: extra?.confidence,
    });
    if (this.logs.length > 30) this.logs.length = 30;
  }

  getSnapshot(): AutoExplainUiSnapshot {
    const storeRefs = this.getStoreRefs();
    const refCountByLink = this.getRefCountsByLink();
    const confirmedRefCount = storeRefs.filter(
      (r) => r.source === 'confirmed' || r.source === 'manual',
    ).length;
    return {
      config: { ...this.config },
      task: this.task ? { ...this.task, pendingNextLinks: [...this.task.pendingNextLinks] } : null,
      proposal: this.proposal
        ? { ...this.proposal, candidates: [...this.proposal.candidates] }
        : null,
      refCountByLink,
      refsPreview: [...storeRefs]
        .sort((a, b) => a.linkIndex - b.linkIndex || b.createdAt - a.createdAt)
        .slice(0, 24)
        .map((r) => ({
          id: r.id,
          linkIndex: r.linkIndex,
          source: r.source,
          dataUrl: r.dataUrl,
          createdAt: r.createdAt,
        })),
      confirmedRefCount,
      totalRefCount: storeRefs.length,
      coveredProductCount: Object.keys(refCountByLink).length,
      verifyingVision: this.verifyingVision,
      lastVerifyResult: this.lastVerifyResult,
      logs: [...this.logs],
      videoReady: isLiveVideoReady(),
    };
  }

  private emitSnapshot(): void {
    if (this.destroyed) return;
    this.syncArbitratorOwnership();
    this.callbacks.onSnapshot(this.getSnapshot());
  }

  async updateConfig(patch: Partial<AutoExplainConfig>): Promise<void> {
    this.config = normalizeAutoExplainConfig({ ...this.config, ...patch });
    await this.persistConfig();
    this.emitSnapshot();
  }

  setProducts(products: LiveConsoleProductItem[]): void {
    this.products = products;
    const exp = this.getCurrentExplainingProduct();
    if (exp) {
      if (!this.explainingLinkSince || this.explainingLinkSince.linkIndex !== exp.linkIndex) {
        this.explainingLinkSince = { linkIndex: exp.linkIndex, since: Date.now() };
      }
    } else {
      this.explainingLinkSince = null;
    }
    this.emitSnapshot();
  }

  async setDefaultMainLink(linkIndex: number | null): Promise<void> {
    const prod = linkIndex ? this.getProductByLink(linkIndex) : undefined;
    await this.updateConfig({
      defaultMainLinkIndex: linkIndex,
      defaultMainProductId: prod?.productId,
    });
    this.callbacks.onToast?.(
      linkIndex ? `已将 ${linkIndex}号 设为默认主讲款式` : '已改为自动记住触发前的讲解款',
    );
  }

  handleComment(comment: CommentItem): void {
    if (!this.config.enabled) return;
    if (!comment || !comment.id || this.seenCommentIds.has(comment.id)) return;
    if (comment.isSystem || comment.isAnchor || comment.isWarmupAccount) return;

    const availableIndices = this.products.map((p) => p.linkIndex).filter((n) => n > 0);
    const match = detectExplainRequestFromComment(comment, availableIndices);
    if (!match) return;

    this.seenCommentIds.add(comment.id);
    if (this.seenCommentIds.size > 400) {
      const first = this.seenCommentIds.values().next().value;
      if (first) this.seenCommentIds.delete(first);
    }

    const now = Date.now();
    const curExp = this.getCurrentExplainingProduct();
    // Remember the product that was explaining right before danmaku interrupt first,
    // falling back to defaultMainLinkIndex only if nothing was currently explaining.
    const returnLink =
      (this.task?.returnLinkIndex || curExp?.linkIndex || null) ??
      this.config.defaultMainLinkIndex;

    // If buyer asks for a product that's already explaining, skip click but still watch follow-up links!
    if (curExp && curExp.linkIndex === match.primaryLinkIndex) {
      if (match.followUpLinkIndices.length > 0) {
        this.taskSeq += 1;
        this.verifyingStartedAt = null;
        this.task = {
          phase: 'holding',
          targetLinkIndex: curExp.linkIndex,
          targetLinkNo: curExp.linkNo,
          targetTitle: curExp.title,
          targetProductId: curExp.productId,
          returnLinkIndex: returnLink,
          returnLinkNo: returnLink ? `${returnLink}号` : undefined,
          pendingNextLinks: [...match.followUpLinkIndices],
          buyerAuthor: comment.author,
          buyerText: comment.text,
          commentId: comment.id,
          startedAt: now,
          executeAt: now,
          expiresAt: now + this.config.holdSeconds * 1000,
        };
        this.addLog(
          'danmaku_trigger',
          `${comment.author} 提到 ${match.allLinkIndices.map((n) => `${n}号`).join('、')}；${curExp.linkNo}已在讲解，等待画面变动切 ${match.followUpLinkIndices.map((n) => `${n}号`).join('、')}`,
          { linkIndex: curExp.linkIndex },
        );
        this.emitSnapshot();
      } else {
        this.addLog(
          'explain_skipped',
          `${comment.author} 问 ${match.primaryLinkIndex}号，但当前已在讲解中`,
          { linkIndex: match.primaryLinkIndex },
        );
      }
      return;
    }

    if (now - this.lastSwitchClickAt < this.config.cooldownSeconds * 1000) {
      const waitSec = Math.ceil(
        (this.config.cooldownSeconds * 1000 - (now - this.lastSwitchClickAt)) / 1000,
      );
      this.addLog(
        'explain_skipped',
        `${comment.author} 触发 ${match.primaryLinkIndex}号，冷却中（还需 ${waitSec}s）`,
        { linkIndex: match.primaryLinkIndex },
      );
      this.emitSnapshot();
      return;
    }

    const targetProd = this.getProductByLink(match.primaryLinkIndex);
    const countdownMs =
      this.config.actionMode === 'auto' ? 0 : this.config.countdownSeconds * 1000;

    this.taskSeq += 1;
    this.verifyingStartedAt = null;
    this.task = {
      phase: this.config.actionMode === 'manual_only' ? 'countdown' : 'countdown',
      targetLinkIndex: match.primaryLinkIndex,
      targetLinkNo: targetProd?.linkNo || `${match.primaryLinkIndex}号链接`,
      targetTitle: targetProd?.title,
      targetProductId: targetProd?.productId,
      returnLinkIndex: returnLink,
      returnLinkNo: returnLink ? `${returnLink}号` : undefined,
      pendingNextLinks: [...match.followUpLinkIndices],
      buyerAuthor: comment.author,
      buyerText: comment.text,
      commentId: comment.id,
      startedAt: now,
      executeAt:
        this.config.actionMode === 'manual_only'
          ? now + 60 * 60_000
          : now + countdownMs,
    };

    this.addLog('danmaku_trigger', `${comment.author}：「${comment.text}」→ ${match.reason}`, {
      linkIndex: match.primaryLinkIndex,
    });
    this.emitSnapshot();

    if (this.config.actionMode === 'auto') {
      void this.executeTaskClick();
    }
  }

  async manualExplain(linkIndex: number): Promise<void> {
    const prod = this.getProductByLink(linkIndex);
    const res = await clickLiveControlExplainButton(linkIndex, prod?.productId, prod?.title);
    if (res.ok) {
      this.lastSwitchClickAt = Date.now();
      this.stableBaselineSig = null;
      this.candidateChangeSig = null;
      this.addLog('explain_clicked', res.message, { linkIndex });
      this.callbacks.onToast?.(res.message);
    } else {
      this.addLog('explain_failed', res.message, { linkIndex });
      this.callbacks.onToast?.(res.message, true);
    }
    this.emitSnapshot();
  }

  cancelTask(): void {
    if (!this.task) return;
    this.addLog('explain_skipped', `已手动取消 ${this.task.targetLinkIndex}号 讲解任务`, {
      linkIndex: this.task.targetLinkIndex,
    });
    this.taskSeq += 1;
    this.visionSeq += 1;
    this.verifyingVision = false;
    this.verifyingStartedAt = null;
    this.pendingConfirmTargetAt = null;
    this.task = null;
    this.emitSnapshot();
  }

  async triggerTaskNow(): Promise<void> {
    if (!this.task || this.task.phase !== 'countdown') return;
    await this.executeTaskClick();
  }

  extendTask(seconds = 30): void {
    if (!this.task || this.task.phase !== 'holding') return;
    this.task.expiresAt = (this.task.expiresAt || Date.now()) + seconds * 1000;
    this.emitSnapshot();
  }

  async returnToDefaultNow(): Promise<void> {
    if (!this.task) return;
    await this.performReturnToDefault();
  }

  private async executeTaskClick(): Promise<void> {
    if (this.destroyed || this.clickInFlight) return;
    const t = this.task;
    if (!t || t.phase !== 'countdown') return;
    const seq = this.taskSeq;
    const prod = this.getProductByLink(t.targetLinkIndex);
    this.clickInFlight = true;
    let res: Awaited<ReturnType<typeof clickLiveControlExplainButton>>;
    try {
      res = await clickLiveControlExplainButton(
        t.targetLinkIndex,
        t.targetProductId || prod?.productId,
        t.targetTitle || prod?.title,
      );
    } finally {
      this.clickInFlight = false;
    }
    if (this.destroyed || !this.task || this.taskSeq !== seq || this.task !== t) return;
    const now = Date.now();
    if (!res.ok) {
      this.addLog('explain_failed', res.message, { linkIndex: t.targetLinkIndex });
      this.callbacks.onToast?.(res.message, true);
      this.taskSeq += 1;
      this.verifyingStartedAt = null;
      this.task = null;
      this.emitSnapshot();
      return;
    }

    this.lastSwitchClickAt = now;
    this.stableBaselineSig = null;
    this.candidateChangeSig = null;
    this.verifyingStartedAt = null;
    this.addLog('explain_clicked', res.message, { linkIndex: t.targetLinkIndex });
    this.callbacks.onToast?.(res.message);

    // Transition to hold phase & schedule a gentle confirmation card so operator teaches the plugin this link!
    this.task = {
      ...t,
      phase: 'holding',
      executeAt: now,
      expiresAt: now + this.config.holdSeconds * 1000,
      awaitingTargetConfirm: isLiveVideoReady(),
      waitingCameraReturn: false,
    };
    if (isLiveVideoReady()) {
      this.pendingConfirmTargetAt = { linkIndex: t.targetLinkIndex, readyAt: now + 2500 };
    }
    this.emitSnapshot();
  }

  private async switchToFollowUpLink(
    linkIndex: number,
    sourceLabel: string,
    confidence: number,
  ): Promise<boolean> {
    if (this.destroyed || this.clickInFlight) return false;
    const t = this.task;
    if (!t) return false;
    const seq = this.taskSeq;
    const prod = this.getProductByLink(linkIndex);
    this.clickInFlight = true;
    let res: Awaited<ReturnType<typeof clickLiveControlExplainButton>>;
    try {
      res = await clickLiveControlExplainButton(linkIndex, prod?.productId, prod?.title);
    } finally {
      this.clickInFlight = false;
    }
    if (this.destroyed || !this.task || this.taskSeq !== seq) return false;
    const now = Date.now();
    if (!res.ok) {
      this.addLog('explain_failed', `跟切 ${linkIndex}号 失败：${res.message}`, { linkIndex });
      this.emitSnapshot();
      return false;
    }
    this.lastSwitchClickAt = now;
    this.stableBaselineSig = null;
    this.candidateChangeSig = null;
    this.verifyingStartedAt = null;
    const remaining = t.pendingNextLinks.filter((n) => n !== linkIndex);
    this.task = {
      ...this.task,
      phase: 'holding',
      targetLinkIndex: linkIndex,
      targetLinkNo: prod?.linkNo || `${linkIndex}号链接`,
      targetTitle: prod?.title,
      targetProductId: prod?.productId,
      pendingNextLinks: remaining,
      startedAt: now,
      expiresAt: now + this.config.holdSeconds * 1000,
      awaitingTargetConfirm: isLiveVideoReady(),
      waitingCameraReturn: false,
    };
    if (isLiveVideoReady()) {
      this.pendingConfirmTargetAt = { linkIndex, readyAt: now + 2500 };
    }
    this.addLog(
      'follow_up_switched',
      `画面已切至 ${linkIndex}号（${sourceLabel} ${Math.round(confidence * 100)}%），自动跟切讲解`,
      { linkIndex, confidence },
    );
    this.callbacks.onToast?.(`检测到画面切到 ${linkIndex}号，已自动跟切讲解`);
    this.emitSnapshot();
    return true;
  }

  private async performReturnToDefault(): Promise<void> {
    if (this.destroyed || this.clickInFlight) return;
    const t = this.task;
    if (!t || t.phase === 'verifying') return;
    const seq = this.taskSeq;
    this.verifyingStartedAt = Date.now();
    this.task = { ...t, phase: 'verifying', waitingCameraReturn: false };
    this.emitSnapshot();

    try {
      // 1. Optional multimodal double-check before blindly switching back
      if (this.config.visionVerifyEnabled && isLiveVideoReady()) {
        const check = await this.runVisionOrLocalCheck(t.returnLinkIndex, t.pendingNextLinks);
        if (this.destroyed || !this.task || this.taskSeq !== seq) return;
        if (check.ok && !check.ambiguous && check.detectedLinkIndex) {
          const det = check.detectedLinkIndex;
          if (
            t.pendingNextLinks.includes(det) &&
            check.confidence >= this.config.minVisionConfidence
          ) {
            const switched = await this.switchToFollowUpLink(
              det,
              check.usedSource === 'local' ? '本地快判' : '多模态',
              check.confidence,
            );
            if (switched) return;
            if (this.destroyed || !this.task || this.taskSeq !== seq) return;
          } else if (
            det === t.targetLinkIndex &&
            check.confidence >= this.config.minVisionConfidence &&
            this.config.autoReturnToDefault
          ) {
            // Still on requested item; proceed to return to default main link if configured
          } else if (
            t.returnLinkIndex &&
            det !== t.returnLinkIndex &&
            check.confidence >= this.config.minVisionConfidence
          ) {
            // Anchor actually moved to a different link; open confirmation proposal instead of clobbering
            this.taskSeq += 1;
            this.verifyingStartedAt = null;
            this.task = null;
            this.emitSnapshot();
            return;
          }
        }
      }

      const fallbackLink = this.config.defaultMainLinkIndex ?? t.returnLinkIndex;
      if (!this.config.autoReturnToDefault || !fallbackLink || fallbackLink === t.targetLinkIndex) {
        this.taskSeq += 1;
        this.verifyingStartedAt = null;
        this.task = null;
        this.emitSnapshot();
        return;
      }

      if (this.callbacks.arbitrator?.shouldSuppressAiAutoReturn()) {
        this.pendingConfirmTargetAt = null;
        this.addLog(
          'returned_default',
          `自动讲解轮播运行中，已跳过切回默认款 ${fallbackLink}号并交回轮播`,
          { linkIndex: t.targetLinkIndex },
        );
        this.taskSeq += 1;
        this.verifyingStartedAt = null;
        this.task = null;
        this.emitSnapshot();
        return;
      }

      const prod = this.getProductByLink(fallbackLink);
      this.clickInFlight = true;
      let res: Awaited<ReturnType<typeof clickLiveControlExplainButton>>;
      try {
        res = await clickLiveControlExplainButton(fallbackLink, prod?.productId, prod?.title);
      } finally {
        this.clickInFlight = false;
      }
      if (this.destroyed || this.taskSeq !== seq) return;
      if (res.ok) {
        this.lastSwitchClickAt = Date.now();
        this.stableBaselineSig = null;
        this.candidateChangeSig = null;
        this.pendingConfirmTargetAt = null;
        this.addLog('returned_default', `已切回原产品 ${fallbackLink}号`, {
          linkIndex: fallbackLink,
        });
        this.callbacks.onToast?.(`已切回 ${fallbackLink}号`);
      } else {
        this.addLog('explain_failed', `切回 ${fallbackLink}号 失败：${res.message}`, {
          linkIndex: fallbackLink,
        });
      }
      this.taskSeq += 1;
      this.verifyingStartedAt = null;
      this.task = null;
      this.emitSnapshot();
    } catch (err) {
      this.addLog(
        'explain_failed',
        `切回默认款异常：${err instanceof Error ? err.message : String(err)}`,
        { linkIndex: t.targetLinkIndex },
      );
      if (!this.destroyed && this.taskSeq === seq) {
        this.taskSeq += 1;
        this.verifyingStartedAt = null;
        this.pendingConfirmTargetAt = null;
        this.task = null;
        this.emitSnapshot();
      }
    }
  }

  private async tryOpenDanmakuTargetConfirm(): Promise<void> {
    const req = this.pendingConfirmTargetAt;
    if (!req) return;
    if (!this.task || this.task.targetLinkIndex !== req.linkIndex) {
      this.pendingConfirmTargetAt = null;
      return;
    }
    if (!isLiveVideoReady()) return;
    const frame = captureLiveVideoFrame({ maxWidth: 540, quality: 0.8 });
    if (!frame || frame.signature.length === 0) return;
    if (frame.obviouslyBlockedReason) {
      // Wait quietly until phone/foam-board moves away and full product is visible
      this.pendingConfirmTargetAt = { ...req, readyAt: Date.now() + 4000 };
      return;
    }
    this.pendingConfirmTargetAt = null;
    const local = rankVisualRefsLocally(frame.signature, this.getStoreRefs(), {
      products: this.products,
    });
    const seq = this.taskSeq;
    // When visionVerifyEnabled is ON, require multimodal full-product check so posters/close-ups never prompt!
    if (this.config.visionVerifyEnabled) {
      const verify = await this.evaluateFrame(frame.dataUrl, frame.signature, {
        targetLinkIndex: req.linkIndex,
        forceVision: true,
      });
      if (
        this.destroyed ||
        !this.task ||
        this.taskSeq !== seq ||
        this.task.targetLinkIndex !== req.linkIndex
      ) {
        return;
      }
      if (verify.isOccluded || verify.hasFullProduct === false) {
        this.lastOccludedSig = frame.signature;
        this.addLog(
          'vision_verify',
          `弹幕确认等待中（当前画面未露完整产品）：${verify.occlusionReason || verify.summary}`,
          { linkIndex: req.linkIndex },
        );
        this.pendingConfirmTargetAt = { ...req, readyAt: Date.now() + 8000 };
        this.emitSnapshot();
        return;
      }
    }
    const prod = this.getProductByLink(req.linkIndex);
    const candidates: VisionCandidateScore[] = [
      {
        linkIndex: req.linkIndex,
        score: 1,
        reason: '本次弹幕切换目标，点击确认记住实拍图',
        source: 'local',
        title: prod?.title,
        priceYuan: prod?.minPriceYuan,
        thumbnailUrl: prod?.thumbnailUrl,
      },
      ...local.candidates.filter((c) => c.linkIndex !== req.linkIndex).slice(0, 3),
    ];
    this.proposal = {
      id: generateId('confirm'),
      kind: 'confirm_danmaku',
      expectedLinkIndex: req.linkIndex,
      capturedAt: Date.now(),
      frameDataUrl: frame.dataUrl,
      frameSignature: frame.signature,
      currentExplainingLinkIndex: req.linkIndex,
      detectedLinkIndex: req.linkIndex,
      confidence: 1,
      usedSource: 'local',
      ambiguous: false,
      summary: `已应弹幕切到 ${req.linkIndex}号：确认当前画面就是 ${req.linkIndex}号 吗？确认即存入历史库，后续等镜头移回原款再切回`,
      candidates: this.enrichCandidates(candidates),
    };
    this.addLog(
      'scene_detected',
      `弹幕切换至 ${req.linkIndex}号，等待你确认当前画面以沉淀 ${req.linkIndex}号 实拍特征`,
      { linkIndex: req.linkIndex },
    );
    this.emitSnapshot();
  }

  private async onTick(): Promise<void> {
    if (this.destroyed) return;
    const now = Date.now();
    if (
      this.task?.phase === 'verifying' &&
      this.verifyingStartedAt !== null &&
      now - this.verifyingStartedAt >= 35_000
    ) {
      const prevLink = this.task.targetLinkIndex;
      this.taskSeq += 1;
      this.visionSeq += 1;
      this.verifyingVision = false;
      this.verifyingStartedAt = null;
      this.pendingConfirmTargetAt = null;
      this.task = null;
      this.addLog('explain_failed', `核验超时（35s），已释放 ${prevLink}号 讲解任务`, {
        linkIndex: prevLink,
      });
      this.emitSnapshot();
    }
    if (this.ticking) return;
    this.ticking = true;
    try {
      if (this.pendingConfirmTargetAt && now >= this.pendingConfirmTargetAt.readyAt && !this.proposal) {
        await this.tryOpenDanmakuTargetConfirm();
      }

      if (this.task) {
        if (
          this.task.phase === 'countdown' &&
          this.config.actionMode !== 'manual_only' &&
          now >= this.task.executeAt
        ) {
          await this.executeTaskClick();
        } else if (
          this.task.phase === 'holding' &&
          this.task.expiresAt &&
          now >= this.task.expiresAt &&
          !this.task.waitingCameraReturn
        ) {
          const waitCam =
            this.config.waitForCameraReturn !== false &&
            isLiveVideoReady() &&
            this.config.autoReturnToDefault &&
            Boolean(this.task.returnLinkIndex) &&
            this.task.returnLinkIndex !== this.task.targetLinkIndex;
          if (waitCam) {
            // Do NOT blindly switch back to default! Keep holding until camera moves back to returnLinkIndex or another product.
            this.task = { ...this.task, waitingCameraReturn: true };
            this.addLog(
              'vision_verify',
              `已停留满 ${this.config.holdSeconds}s，保持 ${this.task.targetLinkIndex}号，等摄像头移回 ${this.task.returnLinkIndex ? `${this.task.returnLinkIndex}号` : '其他款'} 再自动切换`,
              { linkIndex: this.task.targetLinkIndex },
            );
            this.emitSnapshot();
          } else {
            await this.performReturnToDefault();
          }
        } else {
          this.emitSnapshot();
        }
      }

      // Gentle auto-capture of historical live screenshot after steady explaining >= 15s
      if (
        this.config.autoCaptureHistoryRefs &&
        this.explainingLinkSince &&
        now - this.explainingLinkSince.since >= 15_000 &&
        now - this.lastAutoRefCaptureAt >= 45_000 &&
        isLiveVideoReady()
      ) {
        this.lastAutoRefCaptureAt = now;
        await this.captureRefForProduct(this.explainingLinkSince.linkIndex, 'auto', true);
      }

      // Scene-change watcher every 3s (zero API cost while frame stays steady!)
      const needSceneWatch =
        this.config.sceneChangeWatchEnabled ||
        Boolean(this.task?.pendingNextLinks?.length) ||
        Boolean(this.task?.waitingCameraReturn);
      if (
        needSceneWatch &&
        this.products.length > 0 &&
        isLiveVideoReady() &&
        now - this.lastSceneCheckAt >= 3000 &&
        !this.verifyingVision
      ) {
        this.lastSceneCheckAt = now;
        await this.checkSceneChange(now);
      }
    } catch (err) {
      this.addLog(
        'explain_failed',
        `自动讲解轮询异常：${err instanceof Error ? err.message : String(err)}`,
        { linkIndex: this.task?.targetLinkIndex },
      );
      if (this.task) {
        this.taskSeq += 1;
        this.verifyingStartedAt = null;
        this.pendingConfirmTargetAt = null;
        this.task = null;
      }
      this.emitSnapshot();
    } finally {
      this.ticking = false;
    }
  }

  private async checkSceneChange(now: number): Promise<void> {
    const frame = captureLiveVideoFrame({ maxWidth: 540, quality: 0.8 });
    if (!frame || frame.signature.length === 0) return;

    if (!this.stableBaselineSig) {
      this.stableBaselineSig = frame.signature;
      return;
    }

    const diffFromBase = frameSignatureDiff(frame.signature, this.stableBaselineSig);
    if (diffFromBase < this.config.sceneChangeThreshold) {
      this.candidateChangeSig = null;
      this.lastOccludedSig = null;
      return;
    }

    // If still showing the same occluded phone/foam-board shot, stay silent (0 Token)
    if (
      this.lastOccludedSig &&
      frameSignatureDiff(frame.signature, this.lastOccludedSig) < 16
    ) {
      this.candidateChangeSig = null;
      return;
    }

    // Require next settled frame (3s later) to confirm camera stopped panning
    if (!this.candidateChangeSig) {
      this.candidateChangeSig = frame.signature;
      return;
    }

    const settleDiff = frameSignatureDiff(frame.signature, this.candidateChangeSig);
    if (settleDiff > this.config.sceneSettleThreshold) {
      this.candidateChangeSig = frame.signature;
      return;
    }

    if (frame.obviouslyBlockedReason) {
      this.candidateChangeSig = null;
      this.lastOccludedSig = frame.signature;
      this.addLog(
        'vision_verify',
        `已跳过遮挡画面：${frame.obviouslyBlockedReason}`,
      );
      this.emitSnapshot();
      return;
    }

    // Scene has stabilized on a genuinely different view!
    this.candidateChangeSig = null;

    if (now - this.lastProposalAt < 40_000) return;

    const pendingLinks = this.task?.pendingNextLinks || [];
    const suppressPopup = Boolean(this.config.suppressScenePopupDuringTask) && Boolean(this.task);
    const needsCameraReturnCheck =
      Boolean(this.task?.waitingCameraReturn) ||
      (this.task?.phase === 'holding' &&
        this.config.autoReturnToDefault &&
        Boolean(this.task.returnLinkIndex));
    if (suppressPopup && pendingLinks.length === 0 && !needsCameraReturnCheck) {
      return;
    }

    this.lastProposalAt = now;
    const curExp = this.getCurrentExplainingProduct();
    const res = await this.evaluateFrame(frame.dataUrl, frame.signature, {
      targetLinkIndex: this.config.defaultMainLinkIndex,
      pendingLinkIndices: pendingLinks,
    });

    // Gate: phone screen / foam board / close-up occlusion without full product -> stay silent & don't pollute baseline!
    if (res.isOccluded || res.hasFullProduct === false) {
      this.lastOccludedSig = frame.signature;
      this.addLog(
        'vision_verify',
        `已跳过非完整产品画面：${res.occlusionReason || res.summary}`,
      );
      this.emitSnapshot();
      return;
    }

    this.lastOccludedSig = null;

    // If waiting for a follow-up link (e.g. 4号 after "1，4号") and confidently detected -> auto-switch!
    if (
      pendingLinks.length > 0 &&
      res.ok &&
      !res.ambiguous &&
      res.detectedLinkIndex &&
      pendingLinks.includes(res.detectedLinkIndex) &&
      res.confidence >= (res.usedSource === 'local' ? this.config.localFastMatchThreshold : this.config.minVisionConfidence)
    ) {
      const switched = await this.switchToFollowUpLink(
        res.detectedLinkIndex,
        res.usedSource === 'local' ? '本地指纹' : '多模态',
        res.confidence,
      );
      if (!switched) {
        this.stableBaselineSig = null;
      }
      return;
    }

    // If holding after danmaku switch and the camera genuinely returned to the previous/original product -> auto-switch back!
    const returnLink = this.task?.returnLinkIndex || null;
    if (
      this.task?.phase === 'holding' &&
      this.config.autoReturnToDefault &&
      returnLink &&
      returnLink !== this.task.targetLinkIndex &&
      res.ok &&
      !res.ambiguous &&
      res.detectedLinkIndex === returnLink &&
      res.confidence >= (res.usedSource === 'local' ? this.config.localFastMatchThreshold : this.config.minVisionConfidence)
    ) {
      if (this.callbacks.arbitrator?.shouldSuppressAiAutoReturn()) {
        this.stableBaselineSig = frame.signature;
        this.candidateChangeSig = null;
        this.pendingConfirmTargetAt = null;
        this.addLog(
          'returned_default',
          `摄像头已移回 ${returnLink}号，轮播运行中已跳过自动切回并交回轮播`,
          { linkIndex: returnLink, confidence: res.confidence },
        );
        this.taskSeq += 1;
        this.verifyingStartedAt = null;
        this.task = null;
        this.emitSnapshot();
        return;
      }

      if (this.clickInFlight) return;
      const seq = this.taskSeq;
      const prod = this.getProductByLink(returnLink);
      this.clickInFlight = true;
      let sw: Awaited<ReturnType<typeof clickLiveControlExplainButton>>;
      try {
        sw = await clickLiveControlExplainButton(returnLink, prod?.productId, prod?.title);
      } finally {
        this.clickInFlight = false;
      }
      if (this.destroyed || !this.task || this.taskSeq !== seq) return;
      if (sw.ok) {
        this.lastSwitchClickAt = Date.now();
        this.stableBaselineSig = frame.signature;
        this.candidateChangeSig = null;
        this.pendingConfirmTargetAt = null;
        this.addLog(
          'returned_default',
          `摄像头已移回 ${returnLink}号（${res.usedSource === 'local' ? '本地快判' : '多模态'} ${Math.round(res.confidence * 100)}%），已自动切回`,
          { linkIndex: returnLink, confidence: res.confidence },
        );
        this.callbacks.onToast?.(`摄像头已移回 ${returnLink}号，已自动切回讲解`);
        this.taskSeq += 1;
        this.verifyingStartedAt = null;
        this.task = null;
        this.emitSnapshot();
        return;
      }
      this.stableBaselineSig = null;
      this.addLog(
        'explain_failed',
        `摄像头已移回 ${returnLink}号，但自动切回失败：${sw.message}`,
        { linkIndex: returnLink, confidence: res.confidence },
      );
      this.emitSnapshot();
      return;
    }

    this.stableBaselineSig = frame.signature;

    // Show interactive confirmation card only when perspective genuinely changed (and not suppressed during danmaku tasks)
    if (this.config.sceneChangeWatchEnabled && !suppressPopup) {
      this.proposal = {
        id: generateId('scene'),
        kind: 'scene_change',
        capturedAt: now,
        frameDataUrl: frame.dataUrl,
        frameSignature: frame.signature,
        currentExplainingLinkIndex: curExp?.linkIndex ?? null,
        detectedLinkIndex: res.detectedLinkIndex,
        confidence: res.confidence,
        usedSource: res.usedSource,
        ambiguous: res.ambiguous,
        summary: res.summary,
        candidates: this.enrichCandidates(res.topCandidates),
        matchedPendingLinkIndex:
          res.detectedLinkIndex && pendingLinks.includes(res.detectedLinkIndex)
            ? res.detectedLinkIndex
            : null,
      };
      this.addLog(
        'scene_detected',
        `画面疑似切换（推荐 ${res.detectedLinkIndex ? `${res.detectedLinkIndex}号` : '待确认'}，${res.usedSource === 'local' ? '本地快判' : '多模态'} ${Math.round(res.confidence * 100)}%）`,
        { linkIndex: res.detectedLinkIndex || undefined, confidence: res.confidence },
      );
      this.emitSnapshot();
    }
  }

  private enrichCandidates(cands: VisionCandidateScore[]): VisionCandidateScore[] {
    const refCounts = this.getRefCountsByLink();
    const seen = new Set<number>();
    const list: VisionCandidateScore[] = [];
    for (const c of cands) {
      if (seen.has(c.linkIndex)) continue;
      seen.add(c.linkIndex);
      const prod = this.getProductByLink(c.linkIndex);
      list.push({
        ...c,
        title: c.title || prod?.title,
        priceYuan: c.priceYuan ?? prod?.minPriceYuan,
        thumbnailUrl: c.thumbnailUrl || prod?.thumbnailUrl,
        refCount: refCounts[c.linkIndex] || 0,
      });
    }
    return list.slice(0, 4);
  }

  private async runVisionOrLocalCheck(
    targetLinkIndex?: number | null,
    pendingLinkIndices?: number[],
  ): Promise<VisionVerifyResult> {
    const frame = captureLiveVideoFrame({ maxWidth: 480, quality: 0.74 });
    if (!frame) {
      return {
        ok: false,
        detectedLinkIndex: null,
        confidence: 0,
        topCandidates: [],
        ambiguous: true,
        summary: '当前无可用直播画面（请切至有画面模式）',
        usedSource: 'vision',
        error: 'no-video',
      };
    }
    return this.evaluateFrame(frame.dataUrl, frame.signature, {
      targetLinkIndex,
      pendingLinkIndices,
    });
  }

  private async evaluateFrame(
    frameDataUrl: string,
    frameSignature: number[],
    options?: {
      targetLinkIndex?: number | null;
      pendingLinkIndices?: number[];
      forceVision?: boolean;
    },
  ): Promise<VisionVerifyResult> {
    const storeRefs = this.getStoreRefs();
    const local = rankVisualRefsLocally(frameSignature, storeRefs, {
      threshold: this.config.localFastMatchThreshold,
      margin: this.config.localFastMatchMargin,
      products: this.products,
    });

    if (
      !options?.forceVision &&
      !this.config.visionVerifyEnabled &&
      this.config.localFastMatchEnabled &&
      local.confidentFastMatch &&
      local.topLinkIndex
    ) {
      const fastRes: VisionVerifyResult = {
        ok: true,
        detectedLinkIndex: local.topLinkIndex,
        confidence: local.topScore,
        topCandidates: local.candidates,
        ambiguous: false,
        matchesTarget: options?.targetLinkIndex
          ? local.topLinkIndex === options.targetLinkIndex
          : undefined,
        summary: `⚡ 本地历史实拍指纹秒判为 ${local.topLinkIndex}号（0 Token，领先 ${Math.round(local.margin * 100)}%）`,
        usedSource: 'local',
      };
      this.lastVerifyResult = fastRes;
      this.emitSnapshot();
      return fastRes;
    }

    if (!this.config.visionVerifyEnabled && !options?.forceVision) {
      const localOnly: VisionVerifyResult = {
        ok: local.candidates.length > 0,
        detectedLinkIndex: local.topLinkIndex,
        confidence: local.topScore,
        topCandidates: local.candidates,
        ambiguous: !local.confidentFastMatch,
        summary:
          local.candidates.length > 0
            ? `本地指纹初筛最接近 ${local.topLinkIndex}号（待人工点选确认）`
            : '暂无历史实拍样本，请点选当前产品沉淀样本',
        usedSource: 'local',
      };
      this.lastVerifyResult = localOnly;
      this.emitSnapshot();
      return localOnly;
    }

    const vSeq = ++this.visionSeq;
    this.verifyingVision = true;
    this.emitSnapshot();
    let visionTimer: number | null = null;
    try {
      const priority = [
        ...(options?.pendingLinkIndices || []),
        ...(options?.targetLinkIndex ? [options.targetLinkIndex] : []),
        ...local.candidates.slice(0, 3).map((c) => c.linkIndex),
      ];
      const collage = await buildProductReferenceCollage(this.products, storeRefs, {
        priorityLinkIndices: priority,
        maxItems: 16,
        visualNotesByLink: this.config.visualNotesByLink,
        fallbackFetchDataUrl: this.callbacks.fallbackFetchImageDataUrl,
      });
      if (this.destroyed || this.visionSeq !== vSeq) {
        return {
          ok: false,
          detectedLinkIndex: null,
          confidence: 0,
          topCandidates: [],
          ambiguous: true,
          summary: '多模态核验已取消',
          usedSource: 'vision',
          error: 'aborted',
        };
      }
      const timeoutPromise = new Promise<VisionVerifyResult>((resolve) => {
        visionTimer = window.setTimeout(() => {
          visionTimer = null;
          resolve({
            ok: false,
            detectedLinkIndex: null,
            confidence: 0,
            topCandidates: [],
            ambiguous: true,
            summary: '多模态核验超时（30s）',
            usedSource: 'vision',
            error: 'vision-timeout',
          });
        }, 30_000);
      });
      const res = await Promise.race([
        this.callbacks.onVisionVerify({
          currentFrameDataUrl: frameDataUrl,
          referenceCollageDataUrl: collage.dataUrl || undefined,
          targetLinkIndex: options?.targetLinkIndex,
          pendingLinkIndices: options?.pendingLinkIndices,
          products: this.products,
          refCountByLink: this.getRefCountsByLink(),
          visualNotesByLink: this.config.visualNotesByLink,
        }),
        timeoutPromise,
      ]);
      if (this.destroyed || this.visionSeq !== vSeq) {
        return {
          ok: false,
          detectedLinkIndex: null,
          confidence: 0,
          topCandidates: [],
          ambiguous: true,
          summary: '多模态核验已取消',
          usedSource: 'vision',
          error: 'aborted',
        };
      }

      // Merge any missing local candidates so operator always sees full choices
      const mergedCandidates = [...(res.topCandidates || [])];
      for (const lc of local.candidates) {
        if (!mergedCandidates.some((c) => c.linkIndex === lc.linkIndex)) {
          mergedCandidates.push(lc);
        }
      }
      const enriched: VisionVerifyResult = {
        ...res,
        topCandidates:
          res.isOccluded || res.hasFullProduct === false
            ? []
            : this.enrichCandidates(mergedCandidates),
        usedSource: local.candidates.length > 0 ? 'hybrid' : 'vision',
      };
      this.lastVerifyResult = enriched;
      this.addLog(
        'vision_verify',
        enriched.ok
          ? `多模态核对：${enriched.detectedLinkIndex ? `${enriched.detectedLinkIndex}号` : '不确定'}（${Math.round(enriched.confidence * 100)}%）${enriched.summary}`
          : `多模态核对失败：${enriched.error || enriched.summary}`,
        { linkIndex: enriched.detectedLinkIndex || undefined, confidence: enriched.confidence },
      );
      return enriched;
    } finally {
      if (visionTimer !== null) {
        window.clearTimeout(visionTimer);
        visionTimer = null;
      }
      if (this.visionSeq === vSeq) {
        this.verifyingVision = false;
        this.emitSnapshot();
      }
    }
  }

  async triggerManualVerify(): Promise<VisionVerifyResult> {
    const frame = captureLiveVideoFrame({ maxWidth: 480, quality: 0.74 });
    if (!frame) {
      const errRes: VisionVerifyResult = {
        ok: false,
        detectedLinkIndex: null,
        confidence: 0,
        topCandidates: [],
        ambiguous: true,
        summary: '当前无可用视频画面，请切换到有画面模式再核对',
        usedSource: 'vision',
        error: 'no-video',
      };
      this.callbacks.onToast?.(errRes.summary, true);
      return errRes;
    }
    const res = await this.evaluateFrame(frame.dataUrl, frame.signature, { forceVision: true });
    if (res.ok) {
      if (res.isOccluded || res.hasFullProduct === false) {
        this.lastOccludedSig = frame.signature;
        const msg = `已跳过：${res.occlusionReason || '检测到手机/牌子遮挡或未露出完整产品'}`;
        this.callbacks.onToast?.(msg, true);
        this.emitSnapshot();
        return res;
      }
      const curExp = this.getCurrentExplainingProduct();
      this.proposal = {
        id: generateId('scene'),
        capturedAt: Date.now(),
        frameDataUrl: frame.dataUrl,
        frameSignature: frame.signature,
        currentExplainingLinkIndex: curExp?.linkIndex ?? null,
        detectedLinkIndex: res.detectedLinkIndex,
        confidence: res.confidence,
        usedSource: res.usedSource,
        ambiguous: res.ambiguous,
        summary: res.summary,
        candidates: this.enrichCandidates(res.topCandidates),
      };
      this.emitSnapshot();
    } else {
      this.callbacks.onToast?.(res.error || res.summary, true);
    }
    return res;
  }

  async confirmProposal(
    proposalId: string,
    linkIndex: number,
    alsoExplain = true,
  ): Promise<void> {
    if (!this.proposal || this.proposal.id !== proposalId) return;
    const p = this.proposal;
    this.proposal = null;

    await this.saveRefRecord(linkIndex, p.frameDataUrl, p.frameSignature, 'confirmed');
    this.stableBaselineSig = p.frameSignature;
    this.pendingConfirmTargetAt = null;
    if (this.task && this.task.targetLinkIndex === linkIndex) {
      this.task = { ...this.task, awaitingTargetConfirm: false };
    }
    this.addLog(
      'ref_confirmed',
      `已确认当前画面为 ${linkIndex}号，已存入历史实拍库（后续可快速比对）`,
      { linkIndex },
    );
    this.callbacks.onToast?.(`已确认 ${linkIndex}号 并沉淀实拍截图`);

    if (alsoExplain) {
      const curExp = this.getCurrentExplainingProduct();
      if (!curExp || curExp.linkIndex !== linkIndex) {
        await this.manualExplain(linkIndex);
        return;
      }
    }
    this.emitSnapshot();
  }

  dismissProposal(proposalId: string): void {
    if (!this.proposal || this.proposal.id !== proposalId) return;
    const p = this.proposal;
    this.proposal = null;
    if (p.kind === 'confirm_danmaku' && this.task && this.task.targetLinkIndex === p.expectedLinkIndex) {
      this.task = { ...this.task, awaitingTargetConfirm: false };
    } else {
      this.stableBaselineSig = p.frameSignature;
    }
    this.emitSnapshot();
  }

  async captureRefForProduct(
    linkIndex: number,
    source: 'manual' | 'auto' = 'manual',
    silentIfDup = false,
  ): Promise<boolean> {
    const frame = captureLiveVideoFrame({ maxWidth: 320, quality: 0.66 });
    if (!frame) {
      if (!silentIfDup) this.callbacks.onToast?.('当前无可用直播画面，无法截帧', true);
      return false;
    }
    if (silentIfDup) {
      if (frame.obviouslyBlockedReason) return false;
      if (
        this.lastOccludedSig &&
        frameSignatureDiff(frame.signature, this.lastOccludedSig) < 18
      ) {
        return false;
      }
      const existing = this.getStoreRefs().filter((r) => r.linkIndex === linkIndex);
      if (existing.some((r) => frameSignatureSimilarity(frame.signature, r.signature) >= 0.94)) {
        return false;
      }
      // Never auto-save unverified frames (posters, close-ups, foam boards, phone screens)
      if (!this.config.visionVerifyEnabled) {
        return false;
      }
      const check = await this.evaluateFrame(frame.dataUrl, frame.signature, {
        targetLinkIndex: linkIndex,
        forceVision: true,
      });
      if (!check.ok || check.isOccluded || check.hasFullProduct === false) {
        this.lastOccludedSig = frame.signature;
        return false;
      }
    }
    await this.saveRefRecord(linkIndex, frame.dataUrl, frame.signature, source);
    if (!silentIfDup) {
      this.addLog('ref_captured', `已截取当前画面存为 ${linkIndex}号 实拍参考图`, { linkIndex });
      this.callbacks.onToast?.(`已保存 ${linkIndex}号 实拍参考图`);
    }
    this.emitSnapshot();
    return true;
  }

  private async saveRefRecord(
    linkIndex: number,
    dataUrl: string,
    signature: number[],
    source: 'confirmed' | 'manual' | 'auto',
  ): Promise<void> {
    const prod = this.getProductByLink(linkIndex);
    const ref: ProductVisualRef = {
      id: generateId('vref'),
      storeKey: this.storeKey,
      linkIndex,
      linkNo: prod?.linkNo || `${linkIndex}号链接`,
      productId: prod?.productId,
      title: prod?.title,
      dataUrl,
      signature,
      source,
      createdAt: Date.now(),
    };
    this.allRefs.unshift(ref);

    // Enforce per-product cap while protecting confirmed/manual pins over auto frames
    const maxPerProd = this.config.maxRefsPerProduct;
    const sameKey = this.allRefs.filter(
      (r) => r.storeKey === ref.storeKey && r.linkIndex === linkIndex,
    );
    if (sameKey.length > maxPerProd) {
      const priority = (x: ProductVisualRef) =>
        x.source === 'confirmed' ? 3 : x.source === 'manual' ? 2 : 1;
      const keepIds = new Set(
        sameKey
          .sort((a, b) => priority(b) - priority(a) || b.createdAt - a.createdAt)
          .slice(0, maxPerProd)
          .map((x) => x.id),
      );
      this.allRefs = this.allRefs.filter(
        (r) => !(r.storeKey === ref.storeKey && r.linkIndex === linkIndex && !keepIds.has(r.id)),
      );
    }

    // Hard global cap (~120 images * ~12KB ≈ 1.5MB, safely under Chrome 10MB storage.local)
    if (this.allRefs.length > 120) {
      const priority = (x: ProductVisualRef) =>
        x.source === 'confirmed' ? 3 : x.source === 'manual' ? 2 : 1;
      this.allRefs = [...this.allRefs]
        .sort((a, b) => priority(b) - priority(a) || b.createdAt - a.createdAt)
        .slice(0, 120);
    }

    await this.persistRefs();
  }

  async deleteRef(refId: string): Promise<void> {
    const before = this.allRefs.length;
    this.allRefs = this.allRefs.filter((r) => r.id !== refId);
    if (this.allRefs.length !== before) {
      await this.persistRefs();
      this.callbacks.onToast?.('已删除该条实拍参考图');
      this.emitSnapshot();
    }
  }

  async setVisualNote(linkIndex: number, note: string): Promise<void> {
    if (!linkIndex || linkIndex <= 0) return;
    const nextNotes = { ...(this.config.visualNotesByLink || {}) };
    const clean = String(note || '').trim().slice(0, 60);
    if (clean) nextNotes[linkIndex] = clean;
    else delete nextNotes[linkIndex];
    await this.updateConfig({ visualNotesByLink: nextNotes });
    this.callbacks.onToast?.(
      clean ? `已保存 ${linkIndex}号 外观特征：${clean}` : `已清除 ${linkIndex}号 外观特征`,
    );
  }

  async clearStoreRefs(): Promise<void> {
    const key = this.storeKey;
    const before = this.allRefs.length;
    this.allRefs = this.allRefs.filter((r) => r.storeKey !== key);
    const removed = before - this.allRefs.length;
    await this.persistRefs();
    this.proposal = null;
    this.lastOccludedSig = null;
    this.addLog('vision_verify', `已清空当前店铺 ${removed} 张历史实拍参考图`);
    this.callbacks.onToast?.(`已清空 ${removed} 张历史实拍参考图，请重新截取/确认清晰完整产品画面`);
    this.emitSnapshot();
  }
}
