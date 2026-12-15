import {
  classifyTopics,
  DEFAULT_DOUYIN_SELECTORS,
  detectQuestion,
  generateId,
  normalizeText,
  type CommentItem,
  type PlatformAdapter,
  type SelectorConfig,
} from '@douyin-assistant/shared';

export const DOUYIN_PLATFORM_ADAPTER: PlatformAdapter = {
  id: 'douyin',
  name: '抖音网页直播间',
  matchHost: (url: string) => /^https:\/\/live\.douyin\.com\//i.test(url),
};

export interface ObserverCallbacks {
  onComment: (comment: CommentItem) => void;
  onRoomChange?: (room: { roomId: string; roomTitle: string; url: string }) => void;
}

export class DouyinChatObserver {
  private selectors: SelectorConfig;
  private callbacks: ObserverCallbacks;
  private mutationObserver: MutationObserver | null = null;
  private observedContainer: Element | null = null;
  private pollTimer: number | null = null;
  private seenElements = new WeakSet<Element>();
  private recentDedup = new Map<string, number>();
  private lastUrl = '';
  private lastTitle = '';

  constructor(selectors: SelectorConfig | undefined, callbacks: ObserverCallbacks) {
    this.selectors = { ...DEFAULT_DOUYIN_SELECTORS, ...(selectors || {}) };
    this.callbacks = callbacks;
  }

  updateSelectors(selectors: SelectorConfig): void {
    this.selectors = { ...DEFAULT_DOUYIN_SELECTORS, ...selectors };
    this.detachObserver();
    this.attachIfReady(true);
  }

  start(): void {
    this.lastUrl = location.href;
    this.lastTitle = document.title;
    this.attachIfReady(true);
    this.pollTimer = window.setInterval(() => {
      if (location.href !== this.lastUrl) {
        this.lastUrl = location.href;
        this.lastTitle = document.title;
        this.detachObserver();
        this.callbacks.onRoomChange?.(this.getRoomMeta());
      } else if (document.title && document.title !== this.lastTitle) {
        this.lastTitle = document.title;
        this.callbacks.onRoomChange?.(this.getRoomMeta());
      }
      if (!this.observedContainer || !document.contains(this.observedContainer)) {
        this.attachIfReady(true);
      }
      this.pruneDedup();
    }, 2000);
  }

  stop(): void {
    this.detachObserver();
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  getRoomMeta(): { roomId: string; roomTitle: string; url: string } {
    const match = location.pathname.match(/^\/(\d+)/);
    const roomId = match?.[1] || location.pathname.replace(/^\//, '') || 'unknown';
    const roomTitle = document.title.replace(/\s*-\s*抖音直播.*$/, '').trim() || `直播间 ${roomId}`;
    return { roomId, roomTitle, url: location.href };
  }

  private detachObserver(): void {
    this.mutationObserver?.disconnect();
    this.mutationObserver = null;
    this.observedContainer = null;
  }

  private attachIfReady(scanExisting: boolean): void {
    const container =
      document.querySelector(this.selectors.chatListSelector) ||
      document.querySelector('.webcast-chatroom');
    if (!container) return;

    this.observedContainer = container;
    this.callbacks.onRoomChange?.(this.getRoomMeta());

    if (scanExisting) {
      const existing = [...container.querySelectorAll(this.selectors.chatItemSelector)];
      const recent = existing.slice(-20);
      recent.forEach((el, idx) => {
        const tsOffset = (recent.length - idx) * 150;
        this.processElement(el, Date.now() - tsOffset);
      });
    }

    this.mutationObserver = new MutationObserver((mutations) => {
      try {
        for (const m of mutations) {
          for (const node of m.addedNodes) {
            if (!(node instanceof Element)) continue;
            if (node.matches(this.selectors.chatItemSelector)) {
              this.processElement(node, Date.now());
            } else {
              const nested = node.querySelectorAll(this.selectors.chatItemSelector);
              nested.forEach((el) => this.processElement(el, Date.now()));
            }
          }
        }
      } catch {
        // Guard against unexpected transient DOM mutations during live animation
      }
    });

    this.mutationObserver.observe(container, { childList: true, subtree: true });
  }

  private pruneDedup(): void {
    const cutoff = Date.now() - 25_000;
    for (const [k, ts] of this.recentDedup.entries()) {
      if (ts < cutoff) this.recentDedup.delete(k);
    }
  }

  private processElement(el: Element, timestamp: number): void {
    if (this.seenElements.has(el)) return;
    this.seenElements.add(el);

    const cls = typeof el.className === 'string' ? el.className : '';
    const isBottomBanner =
      Boolean(this.selectors.bottomMessageClass) && cls.includes(this.selectors.bottomMessageClass);
    if (isBottomBanner) return;

    const isAnchor = Boolean(el.querySelector(this.selectors.anchorBadgeSelector));
    const parsed = this.extractAuthorAndText(el);
    if (!parsed || !parsed.text) return;

    const dedupKey = `${normalizeText(parsed.author)}::${normalizeText(parsed.text)}`;
    const prevTs = this.recentDedup.get(dedupKey);
    if (prevTs && timestamp - prevTs < 12_000) return;

    this.recentDedup.set(dedupKey, timestamp);
    if (this.recentDedup.size > 500) this.pruneDedup();

    const { roomId, roomTitle } = this.getRoomMeta();
    const isQuestion = !parsed.isSystem && !isAnchor && detectQuestion(parsed.text);
    const topics = parsed.isSystem ? ['系统动态'] : classifyTopics(parsed.text);

    this.callbacks.onComment({
      id: generateId('cmt'),
      roomId,
      roomTitle,
      author: parsed.author,
      text: parsed.text,
      isAnchor,
      isSystem: parsed.isSystem,
      isQuestion,
      topics,
      timestamp,
    });
  }

  private extractAuthorAndText(
    el: Element,
  ): { author: string; text: string; isSystem: boolean } | null {
    const contentSpans = [...el.querySelectorAll(this.selectors.contentTextSelector)];
    const firstContentSpan = contentSpans[0];
    const allSpans = [...el.querySelectorAll('span')].filter(
      (s) => s.children.length === 0 && (s.textContent || '').trim().length > 0,
    );

    let author = '';
    for (const sp of allSpans) {
      if (firstContentSpan && sp === firstContentSpan) break;
      const raw = (sp.textContent || '').trim();
      if (/^\d+$/.test(raw)) continue;
      if (raw.endsWith('：') || raw.endsWith(':')) {
        author = raw.slice(0, -1).trim();
        break;
      }
    }

    if (contentSpans.length > 0) {
      const text = contentSpans
        .map((s) => (s.textContent || '').trim())
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!text) return null;
      return {
        author: author || '观众',
        text,
        isSystem: false,
      };
    }

    if (el.querySelector('[class*="content-with-emoji-emoji"]')) {
      return null;
    }

    const rawText = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!rawText) return null;

    const isSystemLike = /(来了|点赞了|送出了|关注了主播|加入了粉丝团|分享了直播间)$/.test(rawText);
    if (author) {
      const colonIdx = rawText.indexOf(`${author}：`);
      const textAfter =
        colonIdx !== -1 ? rawText.slice(colonIdx + author.length + 1).trim() : rawText;
      if (!textAfter) return null;
      return { author, text: textAfter, isSystem: isSystemLike };
    }

    return {
      author: '系统提示',
      text: rawText,
      isSystem: true,
    };
  }
}
