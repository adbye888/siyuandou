import type { DouyinPopcardRaw } from '@douyin-assistant/shared';

export interface DouyinYellowCartItem {
  linkIndex: number;
  productId: string;
  promotionId?: string;
  title: string;
  minPriceYuan: number;
  maxPriceYuan?: number;
  priceHeader?: string;
  cover?: string;
  status?: number;
  explainType?: number;
  isExplaining: boolean;
}

export interface DouyinEcomBridgeSnapshot {
  ok: boolean;
  popcard: DouyinPopcardRaw | null;
  cartProducts: DouyinYellowCartItem[];
  explainingCartItem: DouyinYellowCartItem | null;
  cartCacheSize: number;
  roomPath: string;
  count?: number;
  error?: string;
}

/**
 * 运行在 MAIN world 的只读数据桥（除用户显式触发扫小黄车外不修改页面状态）：
 * 仅在 live.douyin.com 直播间激活，读取 #EcmoCardLayout 悬浮讲解卡与小黄车列表 React Fiber 数据。
 */
(() => {
  const FLAG = '__jjzlDouyinEcomPageBridgeInstalled';
  if ((window as unknown as Record<string, unknown>)[FLAG]) return;
  (window as unknown as Record<string, unknown>)[FLAG] = true;

  const REQ_SOURCE = 'jjzl-douyin-ecom-req';
  const RES_SOURCE = 'jjzl-douyin-ecom-res';
  const ACTION_SNAPSHOT = 'SNAPSHOT_DOUYIN_ECOM';
  const ACTION_SCAN_CART = 'SCAN_DOUYIN_YELLOW_CART';

  interface CachedCartEntry {
    linkIndex: number;
    title: string;
    minPriceYuan: number;
    maxPriceYuan?: number;
    cover?: string;
  }

  const cartIndexByProductId = new Map<string, CachedCartEntry>();
  const cartIndexByPromotionId = new Map<string, CachedCartEntry>();
  let lastRoomPath = location.pathname;
  let scanYellowCartInFlight: Promise<DouyinEcomBridgeSnapshot> | null = null;

  function ensureRoomCacheValid(): string {
    const currentPath = location.pathname;
    if (currentPath !== lastRoomPath) {
      lastRoomPath = currentPath;
      cartIndexByProductId.clear();
      cartIndexByPromotionId.clear();
    }
    return currentPath;
  }

  function isElementVisible(el: Element | null): el is HTMLElement {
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

  function getReactFiber(el: Element | null): any {
    if (!el) return null;
    try {
      const fiberKey = Object.keys(el).find(
        (k) => k.startsWith('__reactFiber') || k.startsWith('__reactInternalInstance'),
      );
      return fiberKey ? (el as unknown as Record<string, any>)[fiberKey] : null;
    } catch {
      return null;
    }
  }

  function fenToYuan(raw: unknown): number | undefined {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return undefined;
    return Number((n / 100).toFixed(2));
  }

  function extractCoverUrl(rawCover: unknown): string | undefined {
    if (typeof rawCover === 'string' && rawCover.trim()) {
      return rawCover.trim();
    }
    if (rawCover && typeof rawCover === 'object') {
      const obj = rawCover as { url_list?: unknown[]; url?: unknown };
      if (Array.isArray(obj.url_list) && typeof obj.url_list[0] === 'string') {
        return obj.url_list[0].trim() || undefined;
      }
      if (typeof obj.url === 'string' && obj.url.trim()) {
        return obj.url.trim();
      }
    }
    return undefined;
  }

  function lookupCachedCartEntry(
    productId?: string,
    promotionId?: string,
  ): CachedCartEntry | undefined {
    if (productId && cartIndexByProductId.has(productId)) {
      return cartIndexByProductId.get(productId);
    }
    if (promotionId && cartIndexByPromotionId.has(promotionId)) {
      return cartIndexByPromotionId.get(promotionId);
    }
    if (promotionId && cartIndexByProductId.has(promotionId)) {
      return cartIndexByProductId.get(promotionId);
    }
    if (productId && cartIndexByPromotionId.has(productId)) {
      return cartIndexByPromotionId.get(productId);
    }
    return undefined;
  }

  function enrichPopcardFromCache(popcard: DouyinPopcardRaw): DouyinPopcardRaw {
    const cached = lookupCachedCartEntry(popcard.productId, popcard.promotionId);
    if (!cached) return popcard;
    return {
      ...popcard,
      linkIndex: cached.linkIndex,
      title: popcard.title || cached.title,
      priceYuan: popcard.priceYuan ?? (cached.minPriceYuan > 0 ? cached.minPriceYuan : undefined),
      maxPriceYuan: popcard.maxPriceYuan ?? cached.maxPriceYuan,
      cover: popcard.cover || cached.cover,
    };
  }

  function normalizeRawPromotionToPopcard(raw: any): DouyinPopcardRaw | null {
    if (!raw || typeof raw !== 'object') return null;
    const productId =
      raw.product_id !== undefined && raw.product_id !== null
        ? String(raw.product_id).trim()
        : undefined;
    const promotionId =
      raw.promotion_id !== undefined && raw.promotion_id !== null
        ? String(raw.promotion_id).trim()
        : undefined;
    const title = typeof raw.title === 'string' ? raw.title.trim() : undefined;
    const priceYuan = fenToYuan(raw.min_price) ?? fenToYuan(raw.price);
    const maxPriceRaw = fenToYuan(raw.max_price);
    const maxPriceYuan =
      maxPriceRaw !== undefined && (priceYuan === undefined || maxPriceRaw > priceYuan)
        ? maxPriceRaw
        : undefined;
    const priceHeader =
      typeof raw.price_header === 'string' && raw.price_header.trim()
        ? raw.price_header.trim()
        : undefined;
    const cover = extractCoverUrl(raw.cover);

    if (!productId && !promotionId && !title) return null;

    return enrichPopcardFromCache({
      productId: productId || undefined,
      promotionId: promotionId || undefined,
      title: title || undefined,
      priceYuan,
      maxPriceYuan,
      priceHeader,
      cover,
      capturedAt: Date.now(),
    });
  }

  function parseDomPopcardFallback(ecmoEl: HTMLElement): DouyinPopcardRaw | null {
    if (!isElementVisible(ecmoEl)) return null;
    try {
      const rawText = String(ecmoEl.innerText || '').trim();
      if (!rawText) return null;
      const cleaned = rawText.replace(/全部商品/g, '\n');
      const priceMatch = cleaned.match(/[¥￥]\s*([\d,]+(?:\.\d{1,2})?)/);
      const priceYuan = priceMatch
        ? Number(priceMatch[1].replace(/,/g, ''))
        : undefined;
      const headerMatch = cleaned.match(/(到手价|券后价|直播价|活动价|大促价|秒杀价|预估到手)/);
      const priceHeader = headerMatch?.[1];

      const lines = cleaned
        .split(/[\r\n]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((line) =>
          line
            .replace(/[¥￥]\s*[\d,]+(?:\.\d{1,2})?/g, ' ')
            .replace(/(?:全部商品|讲解中|领券抢购|立即抢购|去抢购|去看看|抢购|到手价|券后价|直播价|活动价|大促价|秒杀价|预估到手|热卖中)/g, ' ')
            .replace(/\s+/g, ' ')
            .trim(),
        )
        .filter((line) => line.length >= 2 && !/^\d+$/.test(line));

      const title = lines.sort((a, b) => b.length - a.length)[0];
      if (!title && !(priceYuan && priceYuan > 0)) return null;
      if (!title || (priceYuan === undefined && title.length < 6)) return null;

      return {
        title,
        priceYuan: priceYuan && Number.isFinite(priceYuan) && priceYuan > 0 ? priceYuan : undefined,
        priceHeader,
        capturedAt: Date.now(),
      };
    } catch {
      return null;
    }
  }

  function hasVisiblePopcardDom(ecmoEl: HTMLElement): boolean {
    if (!isElementVisible(ecmoEl)) return false;
    const rawText = String(ecmoEl.innerText || '')
      .replace(/全部商品/g, '')
      .replace(/\s+/g, '')
      .trim();
    const withoutDigits = rawText.replace(/^\d+$/, '');
    return withoutDigits.length >= 2;
  }

  function inspectEcmoFiberTree(): {
    popcard: DouyinPopcardRaw | null;
    setPromotionListVisible: ((visible: boolean) => void) | null;
  } {
    const ecmoEl = document.getElementById('EcmoCardLayout');
    if (!ecmoEl) {
      return { popcard: null, setPromotionListVisible: null };
    }

    let propsPromotion: any = null;
    let hookPromotion: any = null;
    let setPromotionListVisible: ((visible: boolean) => void) | null = null;

    const visited = new Set<object>();
    const inspectFiber = (fiber: any): void => {
      if (!fiber || typeof fiber !== 'object' || visited.has(fiber)) return;
      visited.add(fiber);
      try {
        const props = fiber.memoizedProps || fiber.pendingProps;
        if (props && typeof props === 'object') {
          if (!setPromotionListVisible && typeof props.setPromotionListVisible === 'function') {
            setPromotionListVisible = props.setPromotionListVisible as (visible: boolean) => void;
          }
          if (!propsPromotion && props.promotion && typeof props.promotion === 'object') {
            propsPromotion = props.promotion;
          }
        }
        if (!hookPromotion && fiber.memoizedState) {
          let hook = fiber.memoizedState;
          for (let h = 0; h < 32 && hook && typeof hook === 'object'; h += 1) {
            const val = hook.memoizedState;
            if (
              val &&
              typeof val === 'object' &&
              Array.isArray(val.promotions) &&
              val.promotions.length > 0 &&
              val.promotions[0] &&
              typeof val.promotions[0] === 'object'
            ) {
              hookPromotion = val.promotions[0];
              break;
            }
            hook = hook.next;
          }
        }
      } catch {
        // Ignore protected React internal properties
      }
    };

    const rootFiber = getReactFiber(ecmoEl);
    if (rootFiber) {
      // Walk UP return chain (depth <= 28)
      let up = rootFiber;
      for (let d = 0; d <= 28 && up; d += 1) {
        inspectFiber(up);
        up = up.return;
      }

      // Walk DOWN child/sibling BFS (depth <= 28)
      const queue: Array<{ node: any; depth: number }> = [];
      if (rootFiber.child) queue.push({ node: rootFiber.child, depth: 1 });
      let processed = 0;
      while (queue.length > 0 && processed < 600) {
        const current = queue.shift()!;
        processed += 1;
        inspectFiber(current.node);
        if (current.depth < 28 && current.node.child) {
          queue.push({ node: current.node.child, depth: current.depth + 1 });
        }
        if (current.node.sibling) {
          queue.push({ node: current.node.sibling, depth: current.depth });
        }
      }
    }

    // Also inspect descendant DOM element fibers inside #EcmoCardLayout if needed
    if (!propsPromotion || !setPromotionListVisible) {
      const descendants = ecmoEl.querySelectorAll('*');
      const limit = Math.min(descendants.length, 80);
      for (let i = 0; i < limit; i += 1) {
        let cur = getReactFiber(descendants[i]);
        for (let d = 0; d < 8 && cur; d += 1) {
          inspectFiber(cur);
          cur = cur.return;
        }
        if (propsPromotion && setPromotionListVisible) break;
      }
    }

    let popcard: DouyinPopcardRaw | null = null;
    if (propsPromotion) {
      popcard = normalizeRawPromotionToPopcard(propsPromotion);
    } else if (hookPromotion && hasVisiblePopcardDom(ecmoEl)) {
      popcard = normalizeRawPromotionToPopcard(hookPromotion);
    }

    if (!popcard) {
      popcard = parseDomPopcardFallback(ecmoEl);
    }

    return { popcard, setPromotionListVisible };
  }

  function findFirstDomNodeForFiber(fiber: any): HTMLElement | null {
    let cur = fiber;
    for (let depth = 0; depth < 12 && cur; depth += 1) {
      try {
        if (cur.stateNode instanceof HTMLElement) {
          return cur.stateNode;
        }
      } catch {
        // ignore
      }
      cur = cur.child;
    }
    return null;
  }

  function hasExplainingLeafBadge(container: HTMLElement | null): boolean {
    if (!container) return false;
    try {
      if (container.children.length === 0 && (container.textContent || '').trim() === '讲解中') {
        return true;
      }
      const nodes = container.querySelectorAll('*');
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];
        if (node.children.length === 0 && (node.textContent || '').trim() === '讲解中') {
          return true;
        }
      }
    } catch {
      // ignore
    }
    return false;
  }

  function extractOpenCartDrawer(): {
    drawerOpen: boolean;
    cartProducts: DouyinYellowCartItem[];
    explainingCartItem: DouyinYellowCartItem | null;
  } {
    const byKey = new Map<string, DouyinYellowCartItem>();
    const visitedFibers = new Set<object>();

    const collectItemsFromSeeds = (seeds: Element[]): void => {
      for (const seed of seeds) {
        let cur = getReactFiber(seed);
        for (let depth = 0; depth <= 28 && cur; depth += 1) {
          if (visitedFibers.has(cur)) break;
          visitedFibers.add(cur);
          try {
            const props = cur.memoizedProps || cur.pendingProps;
            const info = props && typeof props === 'object' ? props.itemInfo : null;
            if (info && typeof info === 'object' && (info.product_id || info.promotion_id || info.title)) {
              const rawIdx = Number(info.index);
              const linkIndex = Number.isFinite(rawIdx) && rawIdx > 0 ? Math.round(rawIdx) : 0;
              const productId = String(info.product_id || info.promotion_id || '').trim();
              const promotionId =
                info.promotion_id !== undefined && info.promotion_id !== null
                  ? String(info.promotion_id).trim() || undefined
                  : undefined;
              const title = typeof info.title === 'string' ? info.title.trim() : '';
              const minPriceYuan = fenToYuan(info.min_price) ?? fenToYuan(info.price) ?? 0;
              const maxPriceRaw = fenToYuan(info.max_price);
              const maxPriceYuan =
                maxPriceRaw !== undefined && maxPriceRaw > minPriceYuan ? maxPriceRaw : undefined;
              const priceHeader =
                typeof info.price_header === 'string' && info.price_header.trim()
                  ? info.price_header.trim()
                  : undefined;
              const cover = extractCoverUrl(info.cover);

              const cardEl =
                findFirstDomNodeForFiber(cur) ||
                (seed instanceof HTMLElement ? seed.parentElement : null);
              const isExplaining = hasExplainingLeafBadge(cardEl);

              const key = productId || promotionId || `${linkIndex}:${title}`;
              if (key && !byKey.has(key)) {
                const item: DouyinYellowCartItem = {
                  linkIndex,
                  productId: productId || `cart_${linkIndex || byKey.size + 1}`,
                  promotionId,
                  title: title || `商品 ${linkIndex > 0 ? `${linkIndex}号` : ''}`.trim(),
                  minPriceYuan,
                  maxPriceYuan,
                  priceHeader,
                  cover,
                  status: typeof info.status === 'number' ? info.status : undefined,
                  explainType:
                    typeof info.explain_type === 'number' ? info.explain_type : undefined,
                  isExplaining,
                };
                byKey.set(key, item);

                if (linkIndex > 0) {
                  const cacheEntry: CachedCartEntry = {
                    linkIndex,
                    title: item.title,
                    minPriceYuan: item.minPriceYuan,
                    maxPriceYuan: item.maxPriceYuan,
                    cover: item.cover,
                  };
                  if (productId) cartIndexByProductId.set(productId, cacheEntry);
                  if (promotionId) cartIndexByPromotionId.set(promotionId, cacheEntry);
                }
              }
              break;
            }
          } catch {
            // Ignore React fiber read errors
          }
          cur = cur.return;
        }
      }
    };

    // 1. Known drawer container class .H9XscUc1
    const knownContainers = document.querySelectorAll('.H9XscUc1');
    const knownSeeds: Element[] = [];
    for (const box of knownContainers) {
      if (!isElementVisible(box)) continue;
      const children = box.querySelectorAll('*');
      const cap = Math.min(children.length, 300);
      for (let i = 0; i < cap; i += 1) {
        knownSeeds.push(children[i]);
      }
    }
    if (knownSeeds.length > 0) {
      collectItemsFromSeeds(knownSeeds);
    }

    // 2. Fallback CTA scan ONLY when .H9XscUc1 yields nothing; exclude #EcmoCardLayout
    //    descendants and scan button/[role="button"] plus tail portals of document.body
    //    instead of top-of-document span/div sweeps with layout reflows.
    if (byKey.size === 0) {
      const ecmoEl = document.getElementById('EcmoCardLayout');
      const isExcluded = (el: Element): boolean =>
        Boolean(ecmoEl && (el === ecmoEl || ecmoEl.contains(el)));
      const fallbackSeeds: Element[] = [];
      const seenFallback = new Set<Element>();

      const pushIfBuyCta = (el: Element): void => {
        if (seenFallback.has(el) || isExcluded(el) || el.children.length > 2) return;
        const txt = (el.textContent || '').trim();
        if (txt !== '领券抢购' && txt !== '去抢购') return;
        if (!isElementVisible(el)) return;
        seenFallback.add(el);
        fallbackSeeds.push(el);
      };

      const actionButtons = document.querySelectorAll('button, [role="button"]');
      const maxButtons = Math.min(actionButtons.length, 600);
      for (let i = 0; i < maxButtons; i += 1) {
        pushIfBuyCta(actionButtons[i]);
      }

      if (fallbackSeeds.length === 0 && document.body) {
        const bodyChildren = document.body.children;
        const tailStart = Math.max(0, bodyChildren.length - 12);
        let portalBudget = 800;
        for (let b = bodyChildren.length - 1; b >= tailStart && portalBudget > 0; b -= 1) {
          const portal = bodyChildren[b];
          if (isExcluded(portal) || (ecmoEl && portal.contains(ecmoEl))) continue;
          const nodes = portal.querySelectorAll('button, [role="button"], span, div');
          const limit = Math.min(nodes.length, portalBudget, 300);
          for (let i = 0; i < limit; i += 1) {
            pushIfBuyCta(nodes[i]);
          }
          portalBudget -= limit;
        }
      }

      if (fallbackSeeds.length > 0) {
        collectItemsFromSeeds(fallbackSeeds);
      }
    }

    if (byKey.size === 0 && knownSeeds.length === 0) {
      return { drawerOpen: false, cartProducts: [], explainingCartItem: null };
    }

    const cartProducts = [...byKey.values()].sort((a, b) => a.linkIndex - b.linkIndex);
    const explainingCartItem = cartProducts.find((item) => item.isExplaining) || null;
    const drawerOpen =
      cartProducts.length > 0 ||
      Array.from(knownContainers).some((el) => isElementVisible(el));

    return { drawerOpen, cartProducts, explainingCartItem };
  }

  function findAllProductsButton(): HTMLElement | null {
    const ecmoEl = document.getElementById('EcmoCardLayout');
    if (!ecmoEl) return null;
    const candidates = [...ecmoEl.querySelectorAll<HTMLElement>('button, [role="button"], div, span')]
      .filter((el) => {
        if (!isElementVisible(el)) return false;
        const txt = (el.textContent || '').replace(/\s+/g, '');
        return txt.includes('全部商品') && txt.length <= 16;
      })
      .sort((a, b) => {
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        return ra.width * ra.height - rb.width * rb.height;
      });
    const best = candidates[0];
    if (!best) return null;
    return best.closest<HTMLElement>('button, [role="button"]') || best;
  }

  function buildSnapshot(): DouyinEcomBridgeSnapshot {
    try {
      const roomPath = ensureRoomCacheValid();
      const drawer = extractOpenCartDrawer();
      const { popcard } = inspectEcmoFiberTree();
      const enrichedPopcard = popcard ? enrichPopcardFromCache(popcard) : null;

      return {
        ok: true,
        popcard: enrichedPopcard,
        cartProducts: drawer.cartProducts,
        explainingCartItem: drawer.explainingCartItem,
        cartCacheSize: cartIndexByProductId.size,
        roomPath,
      };
    } catch (err) {
      return {
        ok: false,
        popcard: null,
        cartProducts: [],
        explainingCartItem: null,
        cartCacheSize: cartIndexByProductId.size,
        roomPath: location.pathname,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async function scanYellowCartImpl(): Promise<DouyinEcomBridgeSnapshot> {
    const roomPath = ensureRoomCacheValid();
    let drawer = extractOpenCartDrawer();
    const wasAlreadyOpen = drawer.drawerOpen && drawer.cartProducts.length > 0;

    if (!wasAlreadyOpen) {
      const btn = findAllProductsButton();
      if (!btn) {
        const { popcard } = inspectEcmoFiberTree();
        return {
          ok: false,
          popcard: popcard ? enrichPopcardFromCache(popcard) : null,
          cartProducts: [],
          explainingCartItem: null,
          cartCacheSize: cartIndexByProductId.size,
          roomPath,
          count: 0,
          error: '未找到小黄车“全部商品”按钮',
        };
      }

      btn.click();

      const deadline = Date.now() + 2200;
      while (Date.now() < deadline) {
        await new Promise((resolve) => window.setTimeout(resolve, 200));
        drawer = extractOpenCartDrawer();
        if (drawer.cartProducts.length > 0) break;
      }
    }

    const { popcard, setPromotionListVisible } = inspectEcmoFiberTree();
    const enrichedPopcard = popcard ? enrichPopcardFromCache(popcard) : null;

    if (!wasAlreadyOpen) {
      try {
        if (setPromotionListVisible) {
          setPromotionListVisible(false);
        } else {
          const btn = findAllProductsButton();
          btn?.click();
        }
      } catch {
        const btn = findAllProductsButton();
        btn?.click();
      }
    }

    return {
      ok: drawer.cartProducts.length > 0,
      popcard: enrichedPopcard,
      cartProducts: drawer.cartProducts,
      explainingCartItem: drawer.explainingCartItem,
      cartCacheSize: cartIndexByProductId.size,
      roomPath,
      count: drawer.cartProducts.length,
      error: drawer.cartProducts.length > 0 ? undefined : '未扫描到小黄车商品列表',
    };
  }

  function scanYellowCart(): Promise<DouyinEcomBridgeSnapshot> {
    if (scanYellowCartInFlight) {
      return scanYellowCartInFlight;
    }
    const task = scanYellowCartImpl().finally(() => {
      if (scanYellowCartInFlight === task) {
        scanYellowCartInFlight = null;
      }
    });
    scanYellowCartInFlight = task;
    return task;
  }

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window) return;
    const data = event.data as { source?: string; type?: string; requestId?: string } | null;
    if (!data || data.source !== REQ_SOURCE || !data.requestId) return;

    if (data.type === ACTION_SNAPSHOT) {
      const payload = buildSnapshot();
      window.postMessage(
        {
          source: RES_SOURCE,
          type: ACTION_SNAPSHOT,
          requestId: data.requestId,
          payload,
        },
        '*',
      );
    } else if (data.type === ACTION_SCAN_CART) {
      void scanYellowCart()
        .then((payload) => {
          window.postMessage(
            {
              source: RES_SOURCE,
              type: ACTION_SCAN_CART,
              requestId: data.requestId,
              payload,
            },
            '*',
          );
        })
        .catch((err) => {
          window.postMessage(
            {
              source: RES_SOURCE,
              type: ACTION_SCAN_CART,
              requestId: data.requestId,
              payload: {
                ok: false,
                popcard: null,
                cartProducts: [],
                explainingCartItem: null,
                cartCacheSize: cartIndexByProductId.size,
                roomPath: location.pathname,
                count: 0,
                error: err instanceof Error ? err.message : String(err),
              },
            },
            '*',
          );
        });
    }
  });
})();
