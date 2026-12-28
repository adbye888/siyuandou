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

export function isAnchorBadgeLabel(raw: string): boolean {
  const compact = String(raw || '').replace(/\s+/g, '');
  return (
    compact === '主播' ||
    compact === '本店主播' ||
    compact === '店铺主播' ||
    compact === '官方主播' ||
    compact === '主播账号' ||
    compact === '自动回复' ||
    compact === '自动发评' ||
    compact === '智能回复' ||
    compact === '智能客服' ||
    compact === '客服' ||
    compact === '房管' ||
    compact === '管理员' ||
    compact === '场控' ||
    compact === '主播助理' ||
    compact === '官方' ||
    compact === '本店' ||
    compact === '商家' ||
    compact === '店铺'
  );
}

export function isAnchorBadgeImageSrc(rawSrc: string): boolean {
  const lower = String(rawSrc || '').trim().toLowerCase();
  if (!lower) return false;
  if (/(new_user_grade_level|fansclub|noble|vip|emoji|avatar)/i.test(lower)) {
    return false;
  }
  return (
    /webcast_anchor/i.test(lower) ||
    /(?:webcast_)?(?:anchor|host|admin|room_admin|manager|shop_anchor|store_anchor|co_host)[_-]?(?:badge|icon|tag|label)/i.test(
      lower,
    )
  );
}

function stableIdentityHash(value: string): string {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function extractAuthorKeyFromElement(el: Element): string | undefined {
  const attrNames = [
    'data-user-id',
    'data-uid',
    'data-sec-uid',
    'data-userid',
    'data-user-key',
    'data-e2e-user-id',
  ];
  const attrSelector = attrNames.map((name) => `[${name}]`).join(',');
  const nodes = [el, ...el.querySelectorAll(attrSelector)];
  for (const node of nodes) {
    for (const attr of attrNames) {
      const raw = (node.getAttribute(attr) || '').trim();
      if (raw.length >= 2 && !raw.includes('*') && raw !== '0') {
        return `uid:${stableIdentityHash(raw)}`;
      }
    }
  }

  for (const anchor of el.querySelectorAll('a[href]')) {
    const href = anchor.getAttribute('href') || '';
    if (!href || (!href.includes('/user/') && !/sec_uid=|user_id=|uid=/i.test(href))) continue;
    try {
      const url = new URL(href, location.href);
      const id =
        url.searchParams.get('sec_uid') ||
        url.searchParams.get('user_id') ||
        url.searchParams.get('uid') ||
        url.pathname.match(/\/user\/([^/?#]+)/)?.[1];
      if (id && id !== 'self' && id.length >= 2) {
        return `uid:${stableIdentityHash(id)}`;
      }
      if (url.pathname.includes('/user/')) {
        return `profile:${stableIdentityHash(`${url.origin}${url.pathname}`)}`;
      }
    } catch {
      // Ignore malformed profile links.
    }
  }

  const avatarNodes = el.querySelectorAll(
    'img[class*="avatar"], [class*="avatar"] img, a[href*="/user/"] img, a[href*="sec_uid"] img, a[href*="user_id"] img, img[src*="/aweme/"]',
  );
  for (const node of avatarNodes) {
    const raw =
      node instanceof HTMLImageElement
        ? node.currentSrc || node.getAttribute('src') || node.getAttribute('data-src') || ''
        : '';
    if (!raw || /^(data|blob):/i.test(raw)) continue;
    try {
      const url = new URL(raw, location.href);
      const normalized = `${url.origin}${url.pathname}`;
      if (/(default|placeholder|emoji)/i.test(normalized)) continue;
      return `avatar:${stableIdentityHash(normalized)}`;
    } catch {
      // Ignore invalid image URLs.
    }
  }

  for (const node of el.querySelectorAll('[class*="avatar"]')) {
    const style = node instanceof HTMLElement ? node.style.backgroundImage : '';
    const match = style.match(/url\(["']?([^"')]+)["']?\)/i);
    if (!match?.[1] || /^(data|blob):/i.test(match[1])) continue;
    try {
      const url = new URL(match[1], location.href);
      const normalized = `${url.origin}${url.pathname}`;
      if (/(default|placeholder|emoji)/i.test(normalized)) continue;
      return `avatar:${stableIdentityHash(normalized)}`;
    } catch {
      // Ignore invalid background images.
    }
  }

  return undefined;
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
  private roomId = '';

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
    this.roomId = this.getRoomMeta().roomId;
    this.attachIfReady(true);
    this.pollTimer = window.setInterval(() => {
      if (location.href !== this.lastUrl) {
        this.lastUrl = location.href;
        this.lastTitle = document.title;
        const nextMeta = this.getRoomMeta();
        if (nextMeta.roomId !== this.roomId) {
          this.roomId = nextMeta.roomId;
          this.recentDedup.clear();
        }
        this.detachObserver();
        this.callbacks.onRoomChange?.(nextMeta);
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

    const cls = typeof el.className === 'string' ? el.className : '';
    const isBottomBanner =
      Boolean(this.selectors.bottomMessageClass) && cls.includes(this.selectors.bottomMessageClass);
    if (isBottomBanner) {
      this.seenElements.add(el);
      return;
    }

    const isAnchor = this.detectAnchorMessage(el);
    const parsed = this.extractAuthorAndText(el);
    if (!parsed || !parsed.text) return;

    this.seenElements.add(el);

    const { roomId, roomTitle } = this.getRoomMeta();
    if (roomId !== this.roomId) {
      this.roomId = roomId;
      this.recentDedup.clear();
    }
    const dedupKey = `${this.roomId}::${parsed.authorKey || normalizeText(parsed.author)}::${normalizeText(parsed.text)}`;
    const prevTs = this.recentDedup.get(dedupKey);
    if (prevTs !== undefined && Math.abs(timestamp - prevTs) < 25_000) return;

    this.recentDedup.set(dedupKey, timestamp);
    if (this.recentDedup.size > 500) this.pruneDedup();

    const isQuestion = !parsed.isSystem && !isAnchor && detectQuestion(parsed.text);
    const topics = parsed.isSystem ? ['系统动态'] : classifyTopics(parsed.text);

    this.callbacks.onComment({
      id: generateId('cmt'),
      roomId,
      roomTitle,
      author: parsed.author,
      authorKey: parsed.authorKey,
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
  ): { author: string; authorKey?: string; text: string; isSystem: boolean } | null {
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
    const authorKey = extractAuthorKeyFromElement(el);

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
        authorKey,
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
      return { author, authorKey, text: textAfter, isSystem: isSystemLike };
    }

    return {
      author: '系统提示',
      text: rawText,
      isSystem: true,
    };
  }

  private detectAnchorMessage(el: Element): boolean {
    const configured = this.selectors.anchorBadgeSelector;
    if (configured) {
      try {
        if (el.querySelector(configured)) return true;
      } catch {
        // Ignore invalid custom selectors.
      }
    }

    const semanticCandidates = el.querySelectorAll(
      '[class*="anchor"], [class*="host"], [data-e2e*="anchor"], [data-e2e*="host"], [aria-label*="主播"], [title*="主播"], img[alt*="主播"], [aria-label*="房管"], [title*="房管"], img[alt*="房管"], [aria-label*="管理员"], [title*="管理员"], img[alt*="管理员"]',
    );
    for (const node of semanticCandidates) {
      const className = typeof node.className === 'string' ? node.className : '';
      const ariaLabel = node.getAttribute('aria-label') || '';
      const title = node.getAttribute('title') || '';
      const alt = node.getAttribute('alt') || '';
      if (
        /(anchor|host)/i.test(className) ||
        /(主播|房管|管理员)/.test(ariaLabel) ||
        /(主播|房管|管理员)/.test(title) ||
        /(主播|房管|管理员)/.test(alt)
      ) {
        return true;
      }
    }

    const contentSpans = [...el.querySelectorAll(this.selectors.contentTextSelector)];
    const firstContentSpan = contentSpans[0] || null;

    // Built-in badge image detection (e.g. webcast_anchor_badge.png where alt="" and no anchor class)
    const prefixImages = el.querySelectorAll('img');
    for (const img of prefixImages) {
      if (firstContentSpan) {
        if (
          img === firstContentSpan ||
          img.contains(firstContentSpan) ||
          firstContentSpan.contains(img) ||
          !(img.compareDocumentPosition(firstContentSpan) & Node.DOCUMENT_POSITION_FOLLOWING)
        ) {
          continue;
        }
      }
      const imgSrc =
        (img instanceof HTMLImageElement ? img.currentSrc : '') ||
        img.getAttribute('src') ||
        img.getAttribute('data-src') ||
        '';
      if (isAnchorBadgeImageSrc(imgSrc)) return true;
    }

    const styledNodes = el.querySelectorAll('[style*="background"]');
    for (const node of styledNodes) {
      if (firstContentSpan) {
        if (
          node === firstContentSpan ||
          node.contains(firstContentSpan) ||
          firstContentSpan.contains(node) ||
          !(node.compareDocumentPosition(firstContentSpan) & Node.DOCUMENT_POSITION_FOLLOWING)
        ) {
          continue;
        }
      }
      const bg = node instanceof HTMLElement ? node.style.backgroundImage : '';
      if (bg && isAnchorBadgeImageSrc(bg)) return true;
    }

    if (!firstContentSpan) return false;
    const labelNodes = el.querySelectorAll('span, em, i, b, strong, small');
    for (const node of labelNodes) {
      if (
        node === firstContentSpan ||
        node.contains(firstContentSpan) ||
        firstContentSpan.contains(node)
      ) {
        continue;
      }
      if (
        !(node.compareDocumentPosition(firstContentSpan) & Node.DOCUMENT_POSITION_FOLLOWING)
      ) {
        continue;
      }
      if (isAnchorBadgeLabel(node.textContent || '')) return true;
    }
    return false;
  }
}
