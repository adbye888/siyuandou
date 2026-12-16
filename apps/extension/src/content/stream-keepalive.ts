import {
  generateId,
  type StreamKeepaliveConfig,
  type StreamKeepaliveStatus,
  type StreamPauseSample,
} from '@douyin-assistant/shared';

export interface StreamKeepaliveCallbacks {
  getRoomMeta: () => { roomId: string; roomTitle: string; url: string };
  onStatusChange: (status: StreamKeepaliveStatus) => void;
  onSample: (sample: StreamPauseSample) => void;
}

const RELOAD_STORAGE_KEY = '__douyin_assistant_last_reload_at';
const PLAYER_CONTROL_TOKENS = [
  '进入全屏',
  '退出全屏',
  '退出网页全屏',
  '开启小窗',
  '屏幕旋转',
  '原画',
  '超清',
  '高清',
  '标清',
  '倍速',
  '音量',
  '静音',
];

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
    let best: HTMLVideoElement | null = null;
    let bestArea = -1;
    for (const v of videos) {
      if (v.closest('#douyin-assistant-root')) continue;
      const rect = v.getBoundingClientRect();
      const area = rect.width * rect.height;
      if (area > bestArea) {
        bestArea = area;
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
    if (el.closest('#douyin-assistant-root')) return true;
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
    if (Number(style.opacity || '1') <= 0.05) return null;
    return rect;
  }

  private findBottomLeftPrompt(): { element: HTMLElement; text: string; selector: string } | null {
    const customSel = (this.config.customPromptSelector || '').trim();
    if (customSel) {
      try {
        const customEl = document.querySelector(customSel);
        if (customEl instanceof HTMLElement && !this.isExcludedElement(customEl)) {
          const rect = this.isVisibleElement(customEl);
          if (rect) {
            return {
              element: customEl,
              text: (customEl.textContent || '').replace(/\s+/g, ' ').trim() || customSel,
              selector: customSel,
            };
          }
        }
      } catch {
        // ignore invalid user selector
      }
    }

    const keywords = (this.config.promptKeywords || [])
      .map((k) => k.trim())
      .filter((k) => k.length >= 2);
    if (keywords.length === 0) return null;

    const videoRect = this.attachedVideo?.getBoundingClientRect() ?? null;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;

    const candidates = document.querySelectorAll(
      'button, a, [role="button"], [class*="xgplayer"] *, [class*="player"] *, [class*="toast"] *, [class*="tip"] *, [class*="reload"], [class*="resume"], [class*="pause"], div, span',
    );

    for (const node of candidates) {
      if (!(node instanceof HTMLElement)) continue;
      if (this.isExcludedElement(node)) continue;
      if (node.children.length > 2 && !node.matches('button, a, [role="button"]')) continue;
      if (node.querySelectorAll('button').length > 1) continue;

      const ariaText = (node.getAttribute('aria-label') || node.getAttribute('title') || '')
        .replace(/\s+/g, ' ')
        .trim();
      const visibleText = (node.textContent || '').replace(/\s+/g, ' ').trim();
      const text =
        ariaText && keywords.some((kw) => ariaText.includes(kw)) ? ariaText : visibleText;
      if (!text || text.length < 2 || text.length > 28) continue;

      const controlHits = PLAYER_CONTROL_TOKENS.filter((token) => text.includes(token)).length;
      if (controlHits >= 2) continue;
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
      if (inControlBar && !dedicatedRecoveryControl) continue;

      const matchedKw = keywords.find((kw) => text.includes(kw));
      if (!matchedKw) continue;
      if (text === '刷新' && !dedicatedRecoveryControl) continue;

      const rect = this.isVisibleElement(node);
      if (!rect) continue;

      const inBottomLeftScreen = rect.left < vw * 0.65 && rect.bottom > vh * 0.42;
      const inPlayerOverlay = Boolean(
        videoRect &&
          rect.left >= videoRect.left - 20 &&
          rect.right <= videoRect.right + 20 &&
          rect.top >= videoRect.top &&
          rect.bottom <= videoRect.bottom + 40,
      );

      if (!inBottomLeftScreen && !inPlayerOverlay) continue;

      const clickable = (node.closest('button, a, [role="button"]') as HTMLElement) || node;
      return {
        element: clickable,
        text,
        selector: describeElementSelector(clickable),
      };
    }

    return null;
  }

  private clickReloadOrPlay(video: HTMLVideoElement | null): boolean {
    const reloadCandidates = document.querySelectorAll(
      '.xgplayer-reload, [class*="xgplayer-reload"], [data-e2e*="reload"], [aria-label*="刷新"]',
    );
    for (const el of reloadCandidates) {
      if (!(el instanceof HTMLElement) || this.isExcludedElement(el)) continue;
      if (this.isVisibleElement(el)) {
        el.click();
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

      if (this.config.autoClickBottomLeftPrompt && !this.recovering) {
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
    try {
      const commentBaseline = this.lastCommentAt;
      prompt.element.click();
      this.lastAction = `点击左下角「${prompt.text}」恢复播放`;
      this.lastActionAt = Date.now();
      this.emitStatus();

      await new Promise((r) => setTimeout(r, 3500));
      const video = this.attachedVideo;
      let recovered = Boolean((video && !video.paused) || this.lastCommentAt > commentBaseline);

      if (!recovered && this.config.autoClickPlayerReload) {
        this.clickReloadOrPlay(video);
        this.lastAction = `点击「${prompt.text}」后补充刷新播放器`;
        this.lastActionAt = Date.now();
        await new Promise((r) => setTimeout(r, 3500));
        recovered = Boolean((video && !video.paused) || this.lastCommentAt > commentBaseline);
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

      this.recordSample(
        'bottom-left-prompt',
        pausedSec,
        this.lastAction,
        prompt.text,
        prompt.selector,
        recovered,
      );
      if (recovered && video && !video.paused) {
        this.pausedSince = null;
      }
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
