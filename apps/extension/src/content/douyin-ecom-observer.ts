import { generateId, type DouyinPopcardRaw } from '@douyin-assistant/shared';
import type {
  DouyinEcomBridgeSnapshot,
  DouyinYellowCartItem,
} from './douyin-ecom-page-bridge.js';

export type { DouyinYellowCartItem };

export interface DouyinEcomSnapshot {
  popcard: DouyinPopcardRaw | null;
  cartProducts: DouyinYellowCartItem[];
  explainingCartItem: DouyinYellowCartItem | null;
  cartCacheSize: number;
  roomPath: string;
}

export interface DouyinEcomObserverCallbacks {
  onEcomSnapshot: (snapshot: DouyinEcomSnapshot) => void;
}

const REQ_SOURCE = 'jjzl-douyin-ecom-req';
const RES_SOURCE = 'jjzl-douyin-ecom-res';
const ACTION_SNAPSHOT = 'SNAPSHOT_DOUYIN_ECOM';
const ACTION_SCAN_CART = 'SCAN_DOUYIN_YELLOW_CART';

const POLL_INTERVAL_MS = 2500;
const SNAPSHOT_TIMEOUT_MS = 1200;
const SCAN_TIMEOUT_MS = 4000;
const MUTATION_DEBOUNCE_MS = 450;

/**
 * Pure DOM fallback parser for `#EcmoCardLayout` text when React fiber extraction is unavailable.
 */
export function parsePopcardFromLayoutText(text: string): DouyinPopcardRaw | null {
  const raw = String(text || '').trim();
  if (!raw) return null;

  const cleaned = raw.replace(/全部商品\s*\d*/g, '\n').trim();
  if (!cleaned) return null;

  const headerPriceMatch = cleaned.match(
    /(到手价|券后价|直播价|活动价|大促价|秒杀价|预估到手)\s*[¥￥]\s*([\d,]+(?:\.\d{1,2})?)/,
  );
  const genericPriceMatch = cleaned.match(/[¥￥]\s*([\d,]+(?:\.\d{1,2})?)/);
  const rawPriceStr = headerPriceMatch?.[2] || genericPriceMatch?.[1];
  const parsedPrice = rawPriceStr ? Number(rawPriceStr.replace(/,/g, '')) : undefined;
  const priceYuan =
    parsedPrice !== undefined && Number.isFinite(parsedPrice) && parsedPrice > 0
      ? parsedPrice
      : undefined;

  const headerOnlyMatch = cleaned.match(
    /(到手价|券后价|直播价|活动价|大促价|秒杀价|预估到手)/,
  );
  const priceHeader = headerPriceMatch?.[1] || headerOnlyMatch?.[1];

  const lines = cleaned
    .split(/[\r\n]+/)
    .map((line) =>
      line
        .replace(/[¥￥]\s*[\d,]+(?:\.\d{1,2})?/g, ' ')
        .replace(
          /(?:全部商品|讲解中|领券抢购|立即抢购|去抢购|去看看|抢购|到手价|券后价|直播价|活动价|大促价|秒杀价|预估到手|热卖中|已抢\d+件?|库存\d+件?)/g,
          ' ',
        )
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter((line) => line.length >= 2 && !/^\d+$/.test(line));

  const title = lines.sort((a, b) => b.length - a.length)[0];
  if (!title) return null;
  if (priceYuan === undefined && title.length < 6) return null;

  return {
    title,
    priceYuan,
    priceHeader,
  };
}

export function isEcmoElementVisible(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  try {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  } catch {
    return false;
  }
}

export function computeSnapshotSignature(snapshot: DouyinEcomSnapshot): string {
  const p = snapshot.popcard;
  const exp = snapshot.explainingCartItem;
  const firstProductId = snapshot.cartProducts[0]?.productId || '';
  const lastProductId =
    snapshot.cartProducts.length > 0
      ? snapshot.cartProducts[snapshot.cartProducts.length - 1]?.productId || ''
      : '';
  return [
    snapshot.roomPath || '',
    p?.productId || '',
    p?.title || '',
    p?.priceYuan ?? '',
    p?.linkIndex ?? '',
    snapshot.cartProducts.length,
    snapshot.cartCacheSize,
    firstProductId,
    lastProductId,
    exp?.productId || '',
    exp?.linkIndex ?? '',
  ].join('|');
}

export class DouyinEcomObserver {
  private callbacks: DouyinEcomObserverCallbacks;
  private pollTimer: number | null = null;
  private debounceTimer: number | null = null;
  private mutationObserver: MutationObserver | null = null;
  private observedContainer: Element | null = null;
  private lastUrl = '';
  private lastSignature = '';
  private lastSnapshot: DouyinEcomSnapshot | null = null;
  private snapshotInFlight = false;

  constructor(callbacks: DouyinEcomObserverCallbacks) {
    this.callbacks = callbacks;
  }

  start(): void {
    this.lastUrl = location.href;
    this.attachEcmoObserver();
    void this.pollOnce();

    this.pollTimer = window.setInterval(() => {
      if (location.href !== this.lastUrl) {
        this.lastUrl = location.href;
        this.lastSignature = '';
        this.lastSnapshot = null;
        this.detachEcmoObserver();
      }
      if (!this.observedContainer || !document.contains(this.observedContainer)) {
        this.attachEcmoObserver();
      }
      void this.pollOnce();
    }, POLL_INTERVAL_MS);
  }

  stop(): void {
    this.detachEcmoObserver();
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  getLatestSnapshot(): DouyinEcomSnapshot | null {
    return this.lastSnapshot;
  }

  async scanYellowCartNow(): Promise<{
    ok: boolean;
    count: number;
    snapshot?: DouyinEcomSnapshot;
    error?: string;
  }> {
    const res = await this.requestBridge<DouyinEcomBridgeSnapshot>(
      ACTION_SCAN_CART,
      SCAN_TIMEOUT_MS,
    );
    if (!res) {
      return {
        ok: false,
        count: 0,
        error: '小黄车数据桥未响应，请刷新直播间页面后重试',
      };
    }

    const snapshot = this.normalizeBridgeResponse(res);
    this.lastSignature = computeSnapshotSignature(snapshot);
    this.lastSnapshot = snapshot;
    if (snapshot.cartProducts.length > 0 || snapshot.popcard) {
      this.callbacks.onEcomSnapshot(snapshot);
    }

    return {
      ok: Boolean(res.ok && snapshot.cartProducts.length > 0),
      count: snapshot.cartProducts.length,
      snapshot,
      error: res.error,
    };
  }

  private detachEcmoObserver(): void {
    this.mutationObserver?.disconnect();
    this.mutationObserver = null;
    this.observedContainer = null;
  }

  private attachEcmoObserver(): void {
    const ecmoEl = document.getElementById('EcmoCardLayout');
    if (!ecmoEl) return;
    if (this.observedContainer === ecmoEl) return;

    this.detachEcmoObserver();
    this.observedContainer = ecmoEl;
    this.mutationObserver = new MutationObserver(() => {
      if (this.debounceTimer !== null) {
        window.clearTimeout(this.debounceTimer);
      }
      this.debounceTimer = window.setTimeout(() => {
        this.debounceTimer = null;
        void this.pollOnce();
      }, MUTATION_DEBOUNCE_MS);
    });
    this.mutationObserver.observe(ecmoEl, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['class', 'style'],
    });
  }

  private normalizeBridgeResponse(res: DouyinEcomBridgeSnapshot | null): DouyinEcomSnapshot {
    let popcard = res?.popcard ?? null;
    if (!popcard) {
      const ecmoEl = document.getElementById('EcmoCardLayout');
      if (ecmoEl && isEcmoElementVisible(ecmoEl)) {
        const parsed = parsePopcardFromLayoutText(ecmoEl.innerText || '');
        if (parsed) {
          popcard = { ...parsed, capturedAt: Date.now() };
        }
      }
    }
    return {
      popcard,
      cartProducts: Array.isArray(res?.cartProducts) ? res.cartProducts : [],
      explainingCartItem: res?.explainingCartItem ?? null,
      cartCacheSize: typeof res?.cartCacheSize === 'number' ? res.cartCacheSize : 0,
      roomPath: res?.roomPath || location.pathname,
    };
  }

  private async pollOnce(): Promise<void> {
    if (this.snapshotInFlight) return;
    this.snapshotInFlight = true;
    try {
      const res = await this.requestBridge<DouyinEcomBridgeSnapshot>(
        ACTION_SNAPSHOT,
        SNAPSHOT_TIMEOUT_MS,
      );
      const snapshot = this.normalizeBridgeResponse(res);
      const sig = computeSnapshotSignature(snapshot);
      if (sig === this.lastSignature) return;
      this.lastSignature = sig;
      this.lastSnapshot = snapshot;
      this.callbacks.onEcomSnapshot(snapshot);
    } finally {
      this.snapshotInFlight = false;
    }
  }

  private requestBridge<T>(action: string, timeoutMs: number): Promise<T | null> {
    return new Promise<T | null>((resolve) => {
      const requestId = generateId('ecom');
      let settled = false;

      const cleanup = (timer: number) => {
        window.clearTimeout(timer);
        window.removeEventListener('message', onMessage);
      };

      const onMessage = (event: MessageEvent) => {
        if (event.source !== window) return;
        const data = event.data as {
          source?: string;
          type?: string;
          requestId?: string;
          payload?: T;
        } | null;
        if (
          !data ||
          data.source !== RES_SOURCE ||
          data.type !== action ||
          data.requestId !== requestId
        ) {
          return;
        }
        if (settled) return;
        settled = true;
        cleanup(timer);
        resolve(data.payload ?? null);
      };

      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup(timer);
        resolve(null);
      }, timeoutMs);

      window.addEventListener('message', onMessage);
      window.postMessage(
        {
          source: REQ_SOURCE,
          type: action,
          requestId,
        },
        '*',
      );
    });
  }
}
