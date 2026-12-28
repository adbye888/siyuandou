import {
  generateId,
  type PageMode,
  type StreamKeepaliveConfig,
  type StreamKeepaliveStatus,
  type StreamPauseSample,
} from '@douyin-assistant/shared';
import {
  isBlockedPromoText,
  isPausePromptHintText,
  normalizePromptText,
  pickBestResumeCandidate,
  type ResumeCandidateDescriptor,
} from './keepalive-matcher.js';

export interface StreamKeepaliveCallbacks {
  pageMode?: PageMode;
  getRoomMeta: () => { roomId: string; roomTitle: string; url: string };
  onStatusChange: (status: StreamKeepaliveStatus) => void;
  onSample: (sample: StreamPauseSample) => void;
  onRecovered?: () => void;
}

const RELOAD_STORAGE_KEY = '__douyin_assistant_last_reload_at';
const EXCLUDED_HOST_SELECTOR = '#douyin-assistant-root, #douyin-live-assistant-host';
const IGNORED_CONTROL_MUTATION_SELECTOR =
  '#input-comment-block-id, [class*="commentList"], [class*="goodsList"]';
const PROMPT_RECOVERY_COOLDOWN_MS = 12_000;
const ERROR_RECOVERY_COOLDOWN_MS = 15_000;

function describeElementSelector(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const id = el.id ? `#${el.id}` : '';
  const cls =
    typeof (el as HTMLElement).className === 'string'
      ? (el as HTMLElement).className
          .trim()
          .split(/\s+/)
          .filter(Boolean)
          .slice(0, 2)
          .map((c) => `.${c}`)
          .join('')
      : '';
  return `${tag}${id}${cls}`;
}

export class DouyinStreamKeepalive {
  private readonly pageMode: PageMode;
  private config: StreamKeepaliveConfig;
  private callbacks: StreamKeepaliveCallbacks;
  private timer: number | null = null;
  private mutationObserver: MutationObserver | null = null;
  private mutationScanTimer: number | null = null;
  private attachedVideo: HTMLVideoElement | null = null;
  private pausedSince: number | null = null;
  private lastCommentAt = Date.now();
  private lastUserInteractionAt = Date.now();
  private lastConsoleKeepaliveAt = Date.now();
  private lastRecoveredAt: number | undefined;
  private heartbeatToggle = false;
  private hadActiveCommentsBeforePause = false;
  private lastSampleAt = 0;
  private lastPromptRecoverAt = 0;
  private lastErrorRecoverAt = 0;
  private stopped = false;
  private pulseInProgress = false;
  private recovering = false;
  private recordingPauseSuppress = false;
  private lastPromptText: string | undefined;
  private lastAction: string | undefined;
  private lastActionAt: number | undefined;
  private pausedStateBeforeError: 'playing' | 'paused' | 'stalled' | 'unknown' = 'unknown';

  private readonly onVisibilityChange = () => {
    if (!this.stopped && !document.hidden && this.config.enabled) {
      void this.tick();
    }
  };

  private readonly onUserActivity = (ev: Event) => {
    if (ev.isTrusted) {
      this.lastUserInteractionAt = Date.now();
    }
  };

  private readonly onVideoPlay = () => {
    if (this.pulseInProgress) return;
    this.pausedSince = null;
    this.pausedStateBeforeError = 'playing';
    this.emitStatus();
  };

  private readonly onVideoPause = () => {
    if (this.pulseInProgress) return;
    if (this.pausedSince === null) {
      this.pausedSince = Date.now();
      this.hadActiveCommentsBeforePause = Date.now() - this.lastCommentAt <= 120_000;
    }
    this.pausedStateBeforeError = 'paused';
    const playSec = Math.max(2, Math.min(20, this.config.pulsePlaySeconds || 4));
    const stallSec = Math.max(30, this.config.commentStallSeconds || 90);
    this.lastAction = `画面已暂停，继续监听公屏；公屏静默 ${stallSec}s 后自动静音播放 ${playSec}s 再恢复暂停`;
    this.lastActionAt = Date.now();
    this.emitStatus();
  };

  private readonly onVideoError = () => {
    if (
      this.stopped ||
      this.recovering ||
      this.pulseInProgress ||
      this.recordingPauseSuppress
    ) {
      return;
    }
    const now = Date.now();
    if (now - this.lastErrorRecoverAt < ERROR_RECOVERY_COOLDOWN_MS) return;
    this.lastErrorRecoverAt = now;
    this.pausedStateBeforeError = 'stalled';
    const pausedSec = this.getPausedDurationSec();
    this.recordSample('video-error', pausedSec, '播放器异常(error/stalled)', 'player-error');
    if (this.config.enabled && !this.config.measureOnlyMode) {
      void this.triggerRecoverNow();
    }
  };

  constructor(config: StreamKeepaliveConfig, callbacks: StreamKeepaliveCallbacks) {
    this.pageMode = callbacks.pageMode ?? 'live_room';
    this.config = { ...config, promptKeywords: [...(config.promptKeywords || [])] };
    this.callbacks = callbacks;
  }

  updateConfig(config: StreamKeepaliveConfig): void {
    this.config = { ...config, promptKeywords: [...(config.promptKeywords || [])] };
    this.emitStatus();
  }

  setRecordingPauseSuppress(active: boolean): void {
    const next = Boolean(active);
    if (this.recordingPauseSuppress === next) return;
    this.recordingPauseSuppress = next;
    if (next && this.pageMode !== 'live_control') {
      const video = this.attachVideoIfNeeded();
      if (video?.paused) {
        void video.play().catch(() => {});
      }
      this.lastAction = '直播音频录制中，已暂停自动静音与暂停保活';
      this.lastActionAt = Date.now();
    } else if (!next && this.pageMode !== 'live_control') {
      this.lastAction = '音频录制已结束，恢复常规防断流保活策略';
      this.lastActionAt = Date.now();
    }
    this.emitStatus();
  }

  notifyCommentReceived(ts = Date.now()): void {
    this.lastCommentAt = Math.max(this.lastCommentAt, ts);
    if (this.pausedSince !== null) {
      this.hadActiveCommentsBeforePause = true;
    }
  }

  start(): void {
    if (this.timer !== null) return;
    this.stopped = false;
    if (this.pageMode !== 'live_control') {
      this.attachVideoIfNeeded();
    }
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    if (this.pageMode === 'live_control') {
      window.addEventListener('pointerdown', this.onUserActivity, { passive: true, capture: true });
      window.addEventListener('keydown', this.onUserActivity, { passive: true, capture: true });
      if (typeof MutationObserver === 'function' && document.body) {
        this.mutationObserver = new MutationObserver((mutations) => {
          if (
            this.stopped ||
            !this.config.enabled ||
            this.recovering ||
            this.mutationScanTimer !== null
          ) {
            return;
          }
          const hasRelevantMutation = mutations.some((m) => {
            const target = m.target instanceof Element ? m.target : m.target.parentElement;
            if (!target) return false;
            return (
              !target.closest(EXCLUDED_HOST_SELECTOR) &&
              !target.closest(IGNORED_CONTROL_MUTATION_SELECTOR)
            );
          });
          if (!hasRelevantMutation) return;
          this.mutationScanTimer = window.setTimeout(() => {
            this.mutationScanTimer = null;
            if (this.stopped || !this.config.enabled || this.recovering) return;
            const prompt = this.findBottomLeftPrompt();
            if (prompt) {
              void this.handleConsolePrompt(prompt);
            }
          }, 350);
        });
        this.mutationObserver.observe(document.body, { childList: true, subtree: true });
      }
    }
    this.emitStatus();
    if (this.pageMode === 'live_control' && this.config.enabled) {
      const initialPrompt = this.findBottomLeftPrompt();
      if (initialPrompt) {
        void this.handleConsolePrompt(initialPrompt);
      }
    }
    this.timer = window.setInterval(() => {
      void this.tick();
    }, 2000);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    if (this.mutationScanTimer !== null) {
      window.clearTimeout(this.mutationScanTimer);
      this.mutationScanTimer = null;
    }
    this.mutationObserver?.disconnect();
    this.mutationObserver = null;
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    window.removeEventListener('pointerdown', this.onUserActivity, true);
    window.removeEventListener('keydown', this.onUserActivity, true);
    this.detachVideo();
  }

  private getPausedDurationSec(): number {
    if (!this.pausedSince) return 0;
    return Math.max(0, Math.round((Date.now() - this.pausedSince) / 1000));
  }

  private detachVideo(): void {
    if (!this.attachedVideo) return;
    this.attachedVideo.removeEventListener('play', this.onVideoPlay);
    this.attachedVideo.removeEventListener('playing', this.onVideoPlay);
    this.attachedVideo.removeEventListener('pause', this.onVideoPause);
    this.attachedVideo.removeEventListener('error', this.onVideoError);
    this.attachedVideo.removeEventListener('stalled', this.onVideoError);
    this.attachedVideo = null;
  }

  private findMainVideo(): HTMLVideoElement | null {
    const videos = [...document.querySelectorAll('video')];
    if (videos.length === 0) return null;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    let best: HTMLVideoElement | null = null;
    let bestScore = -1;
    for (const v of videos) {
      if (v.closest(EXCLUDED_HOST_SELECTOR)) continue;
      const rect = v.getBoundingClientRect();
      const area = Math.max(0, rect.width) * Math.max(0, rect.height);
      const visibleInViewport =
        rect.width >= 100 &&
        rect.height >= 100 &&
        rect.right > 0 &&
        rect.left < vw &&
        rect.bottom > 0 &&
        rect.top < vh;
      let score = area;
      if (visibleInViewport) score += 10_000_000;
      if (!v.paused) score += 2_000_000;
      if (v.readyState >= 2) score += 1_000_000;
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    }
    return best || videos[0];
  }

  private attachVideoIfNeeded(): HTMLVideoElement | null {
    const candidate = this.findMainVideo();
    if (!candidate) {
      this.detachVideo();
      return null;
    }
    if (this.attachedVideo === candidate && document.contains(candidate)) {
      return candidate;
    }
    this.detachVideo();
    this.attachedVideo = candidate;
    candidate.addEventListener('play', this.onVideoPlay);
    candidate.addEventListener('playing', this.onVideoPlay);
    candidate.addEventListener('pause', this.onVideoPause);
    candidate.addEventListener('error', this.onVideoError);
    candidate.addEventListener('stalled', this.onVideoError);

    if (candidate.paused) {
      if (this.pausedSince === null) {
        this.pausedSince = Date.now();
        this.hadActiveCommentsBeforePause = Date.now() - this.lastCommentAt <= 120_000;
      }
      this.pausedStateBeforeError = 'paused';
    } else {
      this.pausedSince = null;
      this.pausedStateBeforeError = 'playing';
    }
    return candidate;
  }

  private isExcludedElement(el: Element): boolean {
    if (el.closest(EXCLUDED_HOST_SELECTOR)) return true;
    if (el.closest('#chatInput')) return true;
    if (el.closest('.webcast-chatroom')) return true;
    if (el.closest('[data-slate-editor="true"]')) return true;
    return false;
  }

  private isVisibleElement(el: Element): DOMRect | null {
    const rect = el.getBoundingClientRect();
    if (rect.width < 12 || rect.height < 12) return null;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return null;
    if (style.pointerEvents === 'none') return null;
    if (Number(style.opacity || '1') <= 0.05) return null;
    return rect;
  }

  private collectQueryRoots(): ParentNode[] {
    const roots: ParentNode[] = [document];
    const visited = new Set<ParentNode>([document]);
    const hostCandidates = document.querySelectorAll(
      '[class*="xgplayer"], [class*="player"], [id*="player"], [class*="video"]',
    );
    for (const host of hostCandidates) {
      if (this.isExcludedElement(host)) continue;
      const sr = (host as HTMLElement).shadowRoot;
      if (sr && !visited.has(sr)) {
        visited.add(sr);
        roots.push(sr);
      }
    }
    if (document.body) {
      for (const child of document.body.children) {
        if (this.isExcludedElement(child)) continue;
        const sr = (child as HTMLElement).shadowRoot;
        if (sr && !visited.has(sr)) {
          visited.add(sr);
          roots.push(sr);
        }
      }
    }
    return roots;
  }

  private dispatchReliableClick(el: HTMLElement): void {
    try {
      el.focus?.({ preventScroll: true });
    } catch {
      // Ignore focus errors on non-focusable elements.
    }
    const rect = el.getBoundingClientRect();
    const clientX = Math.round(rect.left + rect.width / 2);
    const clientY = Math.round(rect.top + rect.height / 2);
    const mouseInit: MouseEventInit = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX,
      clientY,
      button: 0,
      buttons: 1,
    };
    if (typeof PointerEvent === 'function') {
      try {
        el.dispatchEvent(new PointerEvent('pointerdown', { ...mouseInit, pointerType: 'mouse', isPrimary: true }));
      } catch {
        // Fallback below
      }
    }
    el.dispatchEvent(new MouseEvent('mousedown', mouseInit));
    if (typeof PointerEvent === 'function') {
      try {
        el.dispatchEvent(new PointerEvent('pointerup', { ...mouseInit, buttons: 0, pointerType: 'mouse', isPrimary: true }));
      } catch {
        // Fallback below
      }
    }
    el.dispatchEvent(new MouseEvent('mouseup', { ...mouseInit, buttons: 0 }));
    el.click();
  }

  private findBottomLeftPrompt(): { element: HTMLElement; text: string; selector: string } | null {
    const customSel = (this.config.customPromptSelector || '').trim();
    const roots = this.collectQueryRoots();
    if (customSel) {
      for (const root of roots) {
        try {
          const customEl = root.querySelector(customSel);
          if (customEl instanceof HTMLElement && !this.isExcludedElement(customEl)) {
            const rect = this.isVisibleElement(customEl);
            if (rect) {
              return {
                element: customEl,
                text: normalizePromptText(customEl.textContent || '') || customSel,
                selector: customSel,
              };
            }
          }
        } catch {
          // ignore invalid user selector
        }
      }
    }

    const keywords = (this.config.promptKeywords || [])
      .map((k) => k.trim())
      .filter((k) => k.length >= 2);

    const videoRect = this.pageMode === 'live_control' ? null : (this.attachedVideo?.getBoundingClientRect() ?? null);
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;

    // 1. Locate floating idle-pause / console-protection prompt cards first.
    const pauseCards = new Set<Element>();
    for (const root of roots) {
      const hintNodes = root.querySelectorAll('h1, h2, h3, h4, h5, div, span, p, strong');
      for (const node of hintNodes) {
        if (!(node instanceof HTMLElement)) continue;
        if (node.children.length > 4) continue;
        if (this.isExcludedElement(node)) continue;
        const txt = normalizePromptText(node.textContent || '');
        if (!isPausePromptHintText(txt)) continue;
        if (!this.isVisibleElement(node)) continue;

        let cur: HTMLElement | null = node.parentElement;
        for (let depth = 0; depth < 8 && cur; depth += 1) {
          if (cur === document.body || cur === document.documentElement) break;
          if (this.isExcludedElement(cur)) break;
          const r = cur.getBoundingClientRect();
          if (r.width > vw * 0.95 && r.height > vh * 0.9) break;
          const isExplicitModal = cur.matches(
            '[role="dialog"], [role="alertdialog"], [aria-modal="true"], .arco-modal, .semi-modal, .ant-modal, .auxo-modal',
          );
          if (
            (r.width >= 80 &&
              r.height >= 40 &&
              r.width <= Math.min(820, vw * 0.92) &&
              r.height <= Math.min(580, vh * 0.88)) ||
            (isExplicitModal && cur.querySelectorAll('button, [role="button"]').length <= 6)
          ) {
            pauseCards.add(cur);
          }
          cur = cur.parentElement;
        }
      }
    }

    // 2. Score all visible resume-action candidates and pick the highest-priority button.
    const seenNodes = new Set<HTMLElement>();
    const descriptors: ResumeCandidateDescriptor<HTMLElement>[] = [];
    const candidateSelector =
      'button, a, [role="button"], [class*="xgplayer"] *, [class*="player"] *, [class*="toast"] *, [class*="tip"] *, [class*="reload"], [class*="resume"], [class*="pause"], div, span';

    const pushCandidate = (node: HTMLElement, forceInsidePauseCard = false) => {
      if (seenNodes.has(node)) return;
      seenNodes.add(node);
      if (node.children.length > 4) return;
      const rawText = normalizePromptText(node.textContent || '');
      const ariaText = normalizePromptText(
        node.getAttribute('aria-label') || node.getAttribute('title') || '',
      );
      const hasValidShortText = rawText.length >= 2 && rawText.length <= 40;
      const hasValidShortAria = ariaText.length >= 2 && ariaText.length <= 40;
      if (!hasValidShortText && !hasValidShortAria) return;
      if (this.isExcludedElement(node)) return;
      const rect = this.isVisibleElement(node);
      if (!rect) return;

      const style = window.getComputedStyle(node);
      const inControlBar = Boolean(
        node.closest(
          '[class*="controls"], [class*="control-bar"], [class*="player-control"], .xgplayer-controls',
        ),
      );
      const dedicatedRecoveryControl = Boolean(
        node.closest(
          '[class*="reload"], [class*="resume"], [class*="reconnect"], .xgplayer-reload, [data-e2e*="reload"], [aria-label*="刷新"], [aria-label*="恢复"]',
        ),
      );
      let insidePauseCard = forceInsidePauseCard;
      if (!insidePauseCard && pauseCards.size > 0) {
        for (const card of pauseCards) {
          if (card.contains(node)) {
            insidePauseCard = true;
            break;
          }
        }
      }

      descriptors.push({
        ref: node,
        text: node.textContent || '',
        ariaText: node.getAttribute('aria-label') || node.getAttribute('title') || '',
        tagName: node.tagName,
        role: node.getAttribute('role') || '',
        cursorPointer: style.cursor === 'pointer',
        inControlBar,
        dedicatedRecoveryControl,
        insidePauseCard,
        childCount: node.children.length,
        nestedButtonCount: node.querySelectorAll('button').length,
        rect: {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
        },
        selector: describeElementSelector(node),
      });
    };

    for (const card of pauseCards) {
      const cardNodes = card.querySelectorAll('button, a, [role="button"], div, span');
      for (const node of cardNodes) {
        if (node instanceof HTMLElement) pushCandidate(node, true);
      }
    }
    if (this.pageMode !== 'live_control') {
      for (const root of roots) {
        const nodes = root.querySelectorAll(candidateSelector);
        for (const node of nodes) {
          if (node instanceof HTMLElement) pushCandidate(node, false);
        }
      }
    }

    const best = pickBestResumeCandidate(
      descriptors,
      { width: vw, height: vh },
      videoRect
        ? {
            left: videoRect.left,
            right: videoRect.right,
            top: videoRect.top,
            bottom: videoRect.bottom,
            width: videoRect.width,
            height: videoRect.height,
          }
        : null,
      keywords,
    );
    if (!best) return null;

    const closestAction = best.ref.closest('button, a, [role="button"]');
    const clickable =
      closestAction instanceof HTMLElement &&
      !isBlockedPromoText(closestAction.textContent || '') &&
      closestAction.querySelectorAll('button').length <= 1
        ? closestAction
        : best.ref;
    return {
      element: clickable,
      text: best.text,
      selector: describeElementSelector(clickable),
    };
  }

  private clickReloadOrPlay(video: HTMLVideoElement | null): boolean {
    if (video?.paused) {
      const playBtns = document.querySelectorAll('.xgplayer-play, [class*="xgplayer-play"]');
      for (const el of playBtns) {
        if (el instanceof HTMLElement && !this.isExcludedElement(el) && this.isVisibleElement(el)) {
          this.dispatchReliableClick(el);
        }
      }
      void video.play().catch(() => {});
    }
    const reloadCandidates = document.querySelectorAll(
      '.xgplayer-reload, [class*="xgplayer-reload"], [data-e2e*="reload"], [aria-label*="刷新"]',
    );
    for (const el of reloadCandidates) {
      if (!(el instanceof HTMLElement) || this.isExcludedElement(el)) continue;
      if (this.isVisibleElement(el)) {
        this.dispatchReliableClick(el);
        return true;
      }
    }
    if (video) {
      void video.play().catch(() => {});
      return true;
    }
    return false;
  }

  private recordSample(
    trigger: StreamPauseSample['trigger'],
    pausedDurationSec: number,
    actionTaken: string,
    promptText?: string,
    promptSelector?: string,
    recovered?: boolean,
  ): void {
    const now = Date.now();
    if (trigger !== 'manual-pulse' && now - this.lastSampleAt < 30_000) {
      return;
    }
    this.lastSampleAt = now;
    const meta = this.callbacks.getRoomMeta();
    this.callbacks.onSample({
      id: generateId('ps'),
      timestamp: now,
      roomId: meta.roomId,
      roomTitle: meta.roomTitle,
      pausedDurationSec,
      trigger,
      promptText,
      promptSelector,
      actionTaken,
      recovered,
    });
  }

  private isUserTypingInEditable(): boolean {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return false;
    const tag = active.tagName.toLowerCase();
    return tag === 'input' || tag === 'textarea' || active.isContentEditable;
  }

  private runConsoleActivityHeartbeat(): void {
    const target = document.body || document.documentElement;
    if (!target) return;
    const vw = window.innerWidth || 1280;
    this.heartbeatToggle = !this.heartbeatToggle;
    const clientX = Math.round(vw / 2 + (this.heartbeatToggle ? 8 : -8));
    const clientY = 12;
    const eventInit: MouseEventInit = {
      bubbles: true,
      cancelable: false,
      view: window,
      clientX,
      clientY,
    };
    if (typeof PointerEvent === 'function') {
      try {
        target.dispatchEvent(
          new PointerEvent('pointermove', { ...eventInit, pointerType: 'mouse', isPrimary: true }),
        );
      } catch {
        // Ignore PointerEvent fallback errors
      }
    }
    target.dispatchEvent(new MouseEvent('mousemove', eventInit));
    this.lastConsoleKeepaliveAt = Date.now();
    this.lastAction = '已发送中控台防闲置保活心跳';
    this.lastActionAt = this.lastConsoleKeepaliveAt;
  }

  private async handleConsolePrompt(prompt: {
    element: HTMLElement;
    text: string;
    selector: string;
  }): Promise<boolean> {
    if (this.stopped) return false;
    const sinceCommentSec = Math.max(0, Math.round((Date.now() - this.lastCommentAt) / 1000));
    this.lastPromptText = prompt.text;
    if (this.config.measureOnlyMode) {
      this.recordSample(
        'console-idle-modal',
        sinceCommentSec,
        `仅测算模式：捕获中控台保护弹窗「${prompt.text}」未点击`,
        prompt.text,
        prompt.selector,
        false,
      );
      this.lastAction = `测算捕获中控台弹窗「${prompt.text}」`;
      this.lastActionAt = Date.now();
      this.emitStatus();
      return true;
    }

    if (
      this.config.autoClickBottomLeftPrompt &&
      !this.recovering &&
      Date.now() - this.lastPromptRecoverAt >= PROMPT_RECOVERY_COOLDOWN_MS
    ) {
      await this.recoverFromPrompt(prompt, sinceCommentSec);
      return true;
    }
    return false;
  }

  private async tick(): Promise<void> {
    if (this.stopped) return;
    if (this.pageMode === 'live_control') {
      if (!this.config.enabled) {
        this.emitStatus();
        return;
      }

      const prompt = this.findBottomLeftPrompt();
      if (prompt) {
        const handled = await this.handleConsolePrompt(prompt);
        if (handled || this.stopped) return;
      }

      if (this.config.periodicPulseEnabled && !this.config.measureOnlyMode && !this.recovering) {
        const intervalMs =
          Math.max(1, Math.min(10, this.config.pulseIntervalMinutes || 4)) * 60_000;
        const idleBase = Math.max(this.lastUserInteractionAt, this.lastConsoleKeepaliveAt);
        if (Date.now() - idleBase >= intervalMs) {
          if (this.isUserTypingInEditable()) {
            this.lastUserInteractionAt = Date.now();
          } else {
            this.runConsoleActivityHeartbeat();
          }
        }
      }

      this.emitStatus();
      return;
    }

    const video = this.attachVideoIfNeeded();
    if (!this.config.enabled) {
      this.emitStatus();
      return;
    }

    const pausedSec = this.getPausedDurationSec();
    const prompt = this.findBottomLeftPrompt();
    if (prompt) {
      this.lastPromptText = prompt.text;
      if (this.config.measureOnlyMode) {
        this.recordSample(
          'bottom-left-prompt',
          pausedSec,
          '仅测算模式：已记录左下角断流提示未点恢复',
          prompt.text,
          prompt.selector,
          false,
        );
        this.lastAction = `测算捕获左下角提示「${prompt.text}」(已暂停 ${pausedSec}s)`;
        this.lastActionAt = Date.now();
        this.emitStatus();
        return;
      }

      if (
        this.config.autoClickBottomLeftPrompt &&
        !this.recovering &&
        Date.now() - this.lastPromptRecoverAt >= PROMPT_RECOVERY_COOLDOWN_MS
      ) {
        await this.recoverFromPrompt(prompt, pausedSec);
        return;
      }
    }

    const sinceCommentSec = Math.round((Date.now() - this.lastCommentAt) / 1000);
    const commentStallSec = Math.max(30, this.config.commentStallSeconds || 90);
    const playSec = Math.max(2, Math.min(20, this.config.pulsePlaySeconds || 4));
    if (
      !this.recordingPauseSuppress &&
      video?.paused &&
      this.hadActiveCommentsBeforePause &&
      pausedSec >= commentStallSec &&
      sinceCommentSec >= commentStallSec
    ) {
      this.recordSample(
        'comment-stall',
        pausedSec,
        this.config.measureOnlyMode
          ? '仅测算模式：检测到暂停后公屏停更'
          : `暂停期间公屏已静默 ${sinceCommentSec}s，静音播放 ${playSec}s 后恢复暂停`,
      );
      if (!this.config.measureOnlyMode && !this.pulseInProgress && !this.recovering) {
        await this.runKeepalivePulse(true);
        return;
      }
    }

    if (
      !this.recordingPauseSuppress &&
      video?.paused &&
      this.config.periodicPulseEnabled &&
      !this.config.measureOnlyMode &&
      !this.pulseInProgress &&
      !this.recovering &&
      !this.hadActiveCommentsBeforePause &&
      pausedSec >= Math.max(commentStallSec, Math.max(1, this.config.pulseIntervalMinutes || 4) * 60)
    ) {
      await this.runKeepalivePulse(true);
      return;
    }

    this.emitStatus();
  }

  private async recoverFromPrompt(
    prompt: { element: HTMLElement; text: string; selector: string },
    pausedSec: number,
  ): Promise<void> {
    if (this.stopped || this.recovering) return;
    const isConsole = this.pageMode === 'live_control';
    this.recovering = true;
    this.lastPromptRecoverAt = Date.now();
    try {
      this.dispatchReliableClick(prompt.element);
      this.lastAction = isConsole
        ? `正在点击中控台保护弹窗「${prompt.text}」恢复`
        : `正在点击左下角「${prompt.text}」恢复播放`;
      this.lastActionAt = Date.now();
      this.emitStatus();

      await new Promise((r) => setTimeout(r, isConsole ? 1500 : 1800));
      if (this.stopped) return;
      let video = isConsole ? null : this.attachVideoIfNeeded();
      let promptStillVisible = Boolean(this.findBottomLeftPrompt());
      let recovered = isConsole ? !promptStillVisible : !promptStillVisible && (!video || !video.paused);

      if (!recovered) {
        const retryPrompt = this.findBottomLeftPrompt();
        if (retryPrompt) {
          this.dispatchReliableClick(retryPrompt.element);
        }
        if (!isConsole && this.config.autoClickPlayerReload) {
          this.clickReloadOrPlay(video);
        }
        this.lastAction = `已二次点击「${prompt.text}」尝试恢复`;
        this.lastActionAt = Date.now();
        this.emitStatus();
        await new Promise((r) => setTimeout(r, isConsole ? 2200 : 2500));
        if (this.stopped) return;
        video = isConsole ? null : this.attachVideoIfNeeded();
        promptStillVisible = Boolean(this.findBottomLeftPrompt());
        recovered = isConsole ? !promptStillVisible : !promptStillVisible && (!video || !video.paused);
      }

      if (this.stopped) return;
      if (!recovered && this.config.allowPageReloadFallback) {
        const prevReload = Number(sessionStorage.getItem(RELOAD_STORAGE_KEY) || '0');
        if (Date.now() - prevReload >= 180_000) {
          sessionStorage.setItem(RELOAD_STORAGE_KEY, String(Date.now()));
          this.recordSample(
            isConsole ? 'console-idle-modal' : 'bottom-left-prompt',
            pausedSec,
            isConsole ? '中控台保护弹窗点击未恢复，执行兜底刷新页面' : '左下角点击未恢复，执行兜底刷新页面',
            prompt.text,
            prompt.selector,
            false,
          );
          window.location.reload();
          return;
        }
      }

      if (recovered) {
        this.pausedSince = null;
        this.pausedStateBeforeError = isConsole ? 'unknown' : 'playing';
        this.lastRecoveredAt = Date.now();
        this.lastConsoleKeepaliveAt = this.lastRecoveredAt;
        this.lastAction = isConsole
          ? `已自动点击中控台「${prompt.text}」解除保护机制`
          : `已点击左下角「${prompt.text}」恢复播放`;
        this.lastActionAt = this.lastRecoveredAt;
        this.callbacks.onRecovered?.();
      }
      this.recordSample(
        isConsole ? 'console-idle-modal' : 'bottom-left-prompt',
        pausedSec,
        this.lastAction || `尝试点击「${prompt.text}」`,
        prompt.text,
        prompt.selector,
        recovered,
      );
      this.emitStatus();
    } finally {
      this.recovering = false;
    }
  }

  async triggerRecoverNow(): Promise<void> {
    if (this.stopped) return;
    const pausedSec =
      this.pageMode === 'live_control'
        ? Math.max(0, Math.round((Date.now() - this.lastCommentAt) / 1000))
        : this.getPausedDurationSec();
    const prompt = this.findBottomLeftPrompt();
    if (prompt) {
      await this.recoverFromPrompt(prompt, pausedSec);
      return;
    }
    if (this.pageMode === 'live_control') {
      this.runConsoleActivityHeartbeat();
      this.callbacks.onRecovered?.();
      this.lastAction = '当前未发现保护弹窗，已发送防闲置心跳并刷新消息与指标';
      this.lastActionAt = Date.now();
      this.emitStatus();
      return;
    }
    const video = this.attachVideoIfNeeded();
    if (this.config.autoClickPlayerReload) {
      this.clickReloadOrPlay(video);
      this.lastAction = '未发现左下角提示，已尝试刷新/续播播放器';
      this.lastActionAt = Date.now();
    } else {
      this.lastAction = '未检测到左下角断流提示';
      this.lastActionAt = Date.now();
    }
    this.emitStatus();
  }

  async triggerPulseNow(): Promise<void> {
    if (this.stopped) return;
    if (this.pageMode === 'live_control') {
      const prompt = this.findBottomLeftPrompt();
      if (prompt) {
        const sinceCommentSec = Math.max(0, Math.round((Date.now() - this.lastCommentAt) / 1000));
        await this.recoverFromPrompt(prompt, sinceCommentSec);
        return;
      }
      this.runConsoleActivityHeartbeat();
      this.callbacks.onRecovered?.();
      this.recordSample(
        'manual-pulse',
        Math.max(0, Math.round((Date.now() - this.lastCommentAt) / 1000)),
        '手动触发中控台防闲置保活心跳并刷新消息',
        undefined,
        undefined,
        true,
      );
      this.emitStatus();
      return;
    }
    if (this.recordingPauseSuppress) return;
    await this.runKeepalivePulse(Boolean(this.attachedVideo?.paused ?? true), true);
  }

  private async runKeepalivePulse(shouldRepauseAfter: boolean, manual = false): Promise<void> {
    if (this.stopped || this.recordingPauseSuppress) return;
    const video = this.attachVideoIfNeeded();
    if (!video || this.pulseInProgress) return;
    this.pulseInProgress = true;
    const prevMuted = video.muted;
    const playSec = Math.max(2, Math.min(20, this.config.pulsePlaySeconds || 4));

    try {
      if (this.config.muteDuringPulse && !this.recordingPauseSuppress) {
        video.muted = true;
      }

      this.lastAction = `保活脉冲：静音播放 ${playSec}s 刷新连接中...`;
      this.lastActionAt = Date.now();
      this.emitStatus();

      try {
        await video.play();
      } catch {
        // Fallback click on xgplayer play button
      }
      if (this.stopped) return;
      await new Promise((r) => setTimeout(r, 350));
      if (this.stopped) return;
      if (video.paused) {
        const playBtn = document.querySelector('.xgplayer-play, [class*="xgplayer-play"]');
        if (playBtn instanceof HTMLElement && !this.isExcludedElement(playBtn)) {
          playBtn.click();
        }
      }

      await new Promise((r) => setTimeout(r, playSec * 1000));
      if (this.stopped) return;

      if (shouldRepauseAfter && !this.recordingPauseSuppress) {
        video.pause();
        await new Promise((r) => setTimeout(r, 200));
        if (this.stopped) return;
        if (!video.paused) {
          const pauseBtn = document.querySelector('.xgplayer-pause, [class*="xgplayer-pause"]');
          if (pauseBtn instanceof HTMLElement && !this.isExcludedElement(pauseBtn)) {
            pauseBtn.click();
          }
        }
        this.pausedSince = Date.now();
        this.pausedStateBeforeError = 'paused';
      } else {
        this.pausedSince = null;
        this.pausedStateBeforeError = 'playing';
      }

      await new Promise((r) => setTimeout(r, 150));
      if (this.stopped) return;
      video.muted = prevMuted;

      const msg = shouldRepauseAfter
        ? `已完成定时播放 ${playSec}s 并恢复暂停保活`
        : `已完成恢复播放`;
      this.lastAction = msg;
      this.lastActionAt = Date.now();
      if (manual) {
        this.recordSample('manual-pulse', this.getPausedDurationSec(), msg, undefined, undefined, true);
      }
      this.emitStatus();
    } finally {
      video.muted = prevMuted;
      this.pulseInProgress = false;
    }
  }

  private emitStatus(): void {
    if (this.stopped) return;
    const video = this.pageMode === 'live_control' ? null : this.attachedVideo;
    const pausedDurationSec = this.pageMode === 'live_control' ? 0 : this.getPausedDurationSec();
    const intervalSec = Math.max(1, Math.min(10, this.config.pulseIntervalMinutes || 4)) * 60;
    const stallSec = Math.max(30, this.config.commentStallSeconds || 90);
    const sinceCommentSec = Math.round((Date.now() - this.lastCommentAt) / 1000);
    let nextPulseInSec: number | null = null;
    if (
      this.pageMode === 'live_control' &&
      this.config.enabled &&
      this.config.periodicPulseEnabled &&
      !this.config.measureOnlyMode
    ) {
      const idleSec = Math.round(
        (Date.now() - Math.max(this.lastUserInteractionAt, this.lastConsoleKeepaliveAt)) / 1000,
      );
      nextPulseInSec = Math.max(0, intervalSec - idleSec);
    } else if (
      this.config.enabled &&
      this.config.periodicPulseEnabled &&
      !this.config.measureOnlyMode &&
      video?.paused
    ) {
      nextPulseInSec = this.hadActiveCommentsBeforePause
        ? Math.max(0, Math.max(stallSec - pausedDurationSec, stallSec - sinceCommentSec))
        : Math.max(0, Math.max(stallSec, intervalSec) - pausedDurationSec);
    }

    const videoState: StreamKeepaliveStatus['videoState'] = !video
      ? 'unknown'
      : this.pausedStateBeforeError === 'stalled'
        ? 'stalled'
        : video.paused
          ? 'paused'
          : 'playing';

    this.callbacks.onStatusChange({
      videoState,
      pausedSince: this.pausedSince,
      pausedDurationSec,
      lastCommentAt: this.lastCommentAt,
      nextPulseInSec,
      measureOnlyMode: Boolean(this.config.measureOnlyMode),
      lastPromptText: this.lastPromptText,
      lastAction: this.lastAction,
      lastActionAt: this.lastActionAt,
      lastRecoveredAt: this.lastRecoveredAt,
      updatedAt: Date.now(),
    });
  }
}
