import {
  generateId,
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
  getRoomMeta: () => { roomId: string; roomTitle: string; url: string };
  onStatusChange: (status: StreamKeepaliveStatus) => void;
  onSample: (sample: StreamPauseSample) => void;
}

const RELOAD_STORAGE_KEY = '__douyin_assistant_last_reload_at';
const EXCLUDED_HOST_SELECTOR = '#douyin-assistant-root, #douyin-live-assistant-host';
const PROMPT_RECOVERY_COOLDOWN_MS = 12_000;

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
  private config: StreamKeepaliveConfig;
  private callbacks: StreamKeepaliveCallbacks;
  private timer: number | null = null;
  private attachedVideo: HTMLVideoElement | null = null;
  private pausedSince: number | null = null;
  private lastCommentAt = Date.now();
  private hadActiveCommentsBeforePause = false;
  private lastSampleAt = 0;
  private lastPromptRecoverAt = 0;
  private pulseInProgress = false;
  private recovering = false;
  private lastPromptText: string | undefined;
  private lastAction: string | undefined;
  private lastActionAt: number | undefined;
  private pausedStateBeforeError: 'playing' | 'paused' | 'stalled' | 'unknown' = 'unknown';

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
    this.pausedStateBeforeError = 'stalled';
    const pausedSec = this.getPausedDurationSec();
    this.recordSample('video-error', pausedSec, '播放器异常(error/stalled)', 'player-error');
    if (this.config.enabled && !this.config.measureOnlyMode) {
      void this.triggerRecoverNow();
    }
  };

  constructor(config: StreamKeepaliveConfig, callbacks: StreamKeepaliveCallbacks) {
    this.config = { ...config, promptKeywords: [...(config.promptKeywords || [])] };
    this.callbacks = callbacks;
  }

  updateConfig(config: StreamKeepaliveConfig): void {
    this.config = { ...config, promptKeywords: [...(config.promptKeywords || [])] };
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
    this.attachVideoIfNeeded();
    this.emitStatus();
    this.timer = window.setInterval(() => {
      void this.tick();
    }, 2000);
  }

  stop(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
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
    if (keywords.length === 0) return null;

    const videoRect = this.attachedVideo?.getBoundingClientRect() ?? null;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;

    // 1. Locate floating idle-pause prompt cards first (e.g. "长时间无操作，已暂停播放 / 累计节能 1 分钟").
    const pauseCards = new Set<Element>();
    for (const root of roots) {
      const hintNodes = root.querySelectorAll('div, span, p, strong');
      for (const node of hintNodes) {
        if (!(node instanceof HTMLElement)) continue;
        if (node.children.length > 4) continue;
        if (this.isExcludedElement(node)) continue;
        const txt = normalizePromptText(node.textContent || '');
        if (!isPausePromptHintText(txt)) continue;
        if (!this.isVisibleElement(node)) continue;

        let cur: HTMLElement | null = node.parentElement;
        for (let depth = 0; depth < 4 && cur; depth += 1) {
          if (cur === document.body || cur === document.documentElement) break;
          if (this.isExcludedElement(cur)) break;
          const r = cur.getBoundingClientRect();
          if (r.width > 650 || r.height > 420) break;
          if (r.width >= 80 && r.height >= 40) pauseCards.add(cur);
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
    for (const root of roots) {
      const nodes = root.querySelectorAll(candidateSelector);
      for (const node of nodes) {
        if (node instanceof HTMLElement) pushCandidate(node, false);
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

  private async tick(): Promise<void> {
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
    this.recovering = true;
    this.lastPromptRecoverAt = Date.now();
    try {
      this.dispatchReliableClick(prompt.element);
      this.lastAction = `正在点击左下角「${prompt.text}」恢复播放`;
      this.lastActionAt = Date.now();
      this.emitStatus();

      await new Promise((r) => setTimeout(r, 1800));
      let video = this.attachVideoIfNeeded();
      let promptStillVisible = Boolean(this.findBottomLeftPrompt());
      let recovered = !promptStillVisible && (!video || !video.paused);

      if (!recovered) {
        const retryPrompt = this.findBottomLeftPrompt();
        if (retryPrompt) {
          this.dispatchReliableClick(retryPrompt.element);
        }
        if (this.config.autoClickPlayerReload) {
          this.clickReloadOrPlay(video);
        }
        this.lastAction = `已二次点击「${prompt.text}」并尝试恢复播放`;
        this.lastActionAt = Date.now();
        this.emitStatus();
        await new Promise((r) => setTimeout(r, 2500));
        video = this.attachVideoIfNeeded();
        promptStillVisible = Boolean(this.findBottomLeftPrompt());
        recovered = !promptStillVisible && (!video || !video.paused);
      }

      if (!recovered && this.config.allowPageReloadFallback) {
        const prevReload = Number(sessionStorage.getItem(RELOAD_STORAGE_KEY) || '0');
        if (Date.now() - prevReload >= 180_000) {
          sessionStorage.setItem(RELOAD_STORAGE_KEY, String(Date.now()));
          this.recordSample(
            'bottom-left-prompt',
            pausedSec,
            '左下角点击未恢复，执行兜底刷新页面',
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
        this.pausedStateBeforeError = 'playing';
        this.lastAction = `已点击左下角「${prompt.text}」恢复播放`;
        this.lastActionAt = Date.now();
      }
      this.recordSample(
        'bottom-left-prompt',
        pausedSec,
        this.lastAction,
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
    const pausedSec = this.getPausedDurationSec();
    const prompt = this.findBottomLeftPrompt();
    if (prompt) {
      await this.recoverFromPrompt(prompt, pausedSec);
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
    await this.runKeepalivePulse(Boolean(this.attachedVideo?.paused ?? true), true);
  }

  private async runKeepalivePulse(shouldRepauseAfter: boolean, manual = false): Promise<void> {
    const video = this.attachVideoIfNeeded();
    if (!video || this.pulseInProgress) return;
    this.pulseInProgress = true;
    const prevMuted = video.muted;
    const playSec = Math.max(2, Math.min(20, this.config.pulsePlaySeconds || 4));

    try {
      if (this.config.muteDuringPulse) {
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
      await new Promise((r) => setTimeout(r, 350));
      if (video.paused) {
        const playBtn = document.querySelector('.xgplayer-play, [class*="xgplayer-play"]');
        if (playBtn instanceof HTMLElement && !this.isExcludedElement(playBtn)) {
          playBtn.click();
        }
      }

      await new Promise((r) => setTimeout(r, playSec * 1000));

      if (shouldRepauseAfter) {
        video.pause();
        await new Promise((r) => setTimeout(r, 200));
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
    const video = this.attachedVideo;
    const pausedDurationSec = this.getPausedDurationSec();
    const intervalSec = Math.max(1, this.config.pulseIntervalMinutes || 4) * 60;
    const stallSec = Math.max(30, this.config.commentStallSeconds || 90);
    const sinceCommentSec = Math.round((Date.now() - this.lastCommentAt) / 1000);
    const nextPulseInSec =
      this.config.enabled &&
      this.config.periodicPulseEnabled &&
      !this.config.measureOnlyMode &&
      video?.paused
        ? this.hadActiveCommentsBeforePause
          ? Math.max(
              0,
              Math.max(stallSec - pausedDurationSec, stallSec - sinceCommentSec),
            )
          : Math.max(0, Math.max(stallSec, intervalSec) - pausedDurationSec)
        : null;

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
      updatedAt: Date.now(),
    });
  }
}
