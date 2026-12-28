/**
 * 运行在 MAIN world 的只读数据桥：仅在 fxg.jinritemai.com / buyin.jinritemai.com 中控台激活，
 * 负责读取页面 React 挂车商品列表中公开展示给中控操作员的字段，并通过 postMessage 返回纯 JSON。
 */
(() => {
  const FLAG = '__jjzlLiveControlPageBridgeInstalled';
  if ((window as unknown as Record<string, unknown>)[FLAG]) return;
  (window as unknown as Record<string, unknown>)[FLAG] = true;

  const REQ_SOURCE = 'jjzl-ext-req';
  const RES_SOURCE = 'jjzl-ext-res';
  const ACTION_SNAPSHOT = 'SNAPSHOT_LIVE_CONTROL_GOODS';

  interface BridgeRawItem {
    index?: number | string;
    product_id?: string | number;
    promotion_id?: string | number;
    title?: string;
    cover?: string;
    min_price?: number;
    max_price?: number;
    price_text?: string;
    pay_order_gmv?: number;
    pay_order_num?: number;
    stock_num?: number;
    in_prompt?: boolean;
    elastic_title?: string;
    has_prompt?: boolean;
    funnel_detail_info?: {
      exposure_ucnt_in_live?: number;
      click_ucnt_in_live?: number;
      create_ucnt_in_live?: number;
      pay_ucnt_in_live?: number;
    };
  }

  function extractLiveControlSnapshot(): {
    ok: boolean;
    curRoomId?: string;
    livingPromotionId?: string;
    shopId?: string;
    shopName?: string;
    items: BridgeRawItem[];
  } {
    try {
      const rowEls = Array.from(
        document.querySelectorAll<HTMLElement>(
          '.rpa_lc__live-goods__goods-item, [class*="goodsItem-"]',
        ),
      );
      if (rowEls.length === 0) {
        return { ok: false, items: [] };
      }

      const byProductKey = new Map<string, BridgeRawItem>();
      let fullList: BridgeRawItem[] | null = null;
      let curRoomId = '';
      let livingPromotionId = '';
      let shopId = '';
      let shopName = '';

      for (const el of rowEls) {
        const fiberKey = Object.keys(el).find(
          (k) => k.startsWith('__reactFiber') || k.startsWith('__reactInternalInstance'),
        );
        if (!fiberKey) continue;
        let cur = (el as unknown as Record<string, any>)[fiberKey];
        for (let depth = 0; depth < 24 && cur; depth += 1) {
          const props = cur.memoizedProps || cur.pendingProps;
          if (props && typeof props === 'object') {
            if (!fullList && props.data && typeof props.data === 'object') {
              const d = props.data;
              if (typeof d.curRoomId === 'string' && d.curRoomId) curRoomId = d.curRoomId;
              if (typeof d.livingPromotionId === 'string' && d.livingPromotionId) {
                livingPromotionId = d.livingPromotionId;
              }
              if (d.userInfo && typeof d.userInfo === 'object') {
                if (d.userInfo.doudian_shop_id) {
                  shopId = String(d.userInfo.doudian_shop_id);
                }
              }
              if (Array.isArray(d.list) && d.list.length > 0) {
                fullList = d.list;
              }
            }
            if (props.user && typeof props.user === 'object' && props.user.data) {
              if (!shopName && typeof props.user.data.shop_name === 'string') {
                shopName = props.user.data.shop_name;
              }
              if (!shopId && props.user.data.id) {
                shopId = String(props.user.data.id);
              }
            }
            const item = props.item;
            if (item && typeof item === 'object' && (item.product_id || item.promotion_id)) {
              const key = String(item.product_id || item.promotion_id);
              if (!byProductKey.has(key)) {
                byProductKey.set(key, item as BridgeRawItem);
              }
            }
          }
          cur = cur.return;
        }
        if (fullList) break;
      }

      const sourceList = fullList && fullList.length > 0 ? fullList : [...byProductKey.values()];
      const items: BridgeRawItem[] = sourceList.map((raw, idx) => ({
        index: raw?.index ?? idx + 1,
        product_id: raw?.product_id !== undefined ? String(raw.product_id) : '',
        promotion_id: raw?.promotion_id !== undefined ? String(raw.promotion_id) : '',
        title: typeof raw?.title === 'string' ? raw.title : '',
        cover: typeof raw?.cover === 'string' ? raw.cover : '',
        min_price: typeof raw?.min_price === 'number' ? raw.min_price : Number(raw?.min_price || 0),
        max_price: typeof raw?.max_price === 'number' ? raw.max_price : Number(raw?.max_price || 0),
        price_text: typeof raw?.price_text === 'string' ? raw.price_text : '到手价',
        pay_order_gmv:
          typeof raw?.pay_order_gmv === 'number' ? raw.pay_order_gmv : Number(raw?.pay_order_gmv || 0),
        pay_order_num:
          typeof raw?.pay_order_num === 'number' ? raw.pay_order_num : Number(raw?.pay_order_num || 0),
        stock_num:
          raw?.stock_num !== undefined ? Number(raw.stock_num) : undefined,
        in_prompt: Boolean(raw?.in_prompt),
        elastic_title: typeof raw?.elastic_title === 'string' ? raw.elastic_title : undefined,
        has_prompt: raw?.has_prompt !== undefined ? Boolean(raw.has_prompt) : undefined,
        funnel_detail_info: raw?.funnel_detail_info
          ? {
              exposure_ucnt_in_live: Number(raw.funnel_detail_info.exposure_ucnt_in_live || 0),
              click_ucnt_in_live: Number(raw.funnel_detail_info.click_ucnt_in_live || 0),
              create_ucnt_in_live: Number(raw.funnel_detail_info.create_ucnt_in_live || 0),
              pay_ucnt_in_live: Number(raw.funnel_detail_info.pay_ucnt_in_live || 0),
            }
          : undefined,
      }));

      return {
        ok: items.length > 0,
        curRoomId: curRoomId || undefined,
        livingPromotionId: livingPromotionId || undefined,
        shopId: shopId || undefined,
        shopName: shopName || undefined,
        items,
      };
    } catch {
      return { ok: false, items: [] };
    }
  }

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window) return;
    const data = event.data as { source?: string; type?: string; requestId?: string } | null;
    if (!data || data.source !== REQ_SOURCE || data.type !== ACTION_SNAPSHOT || !data.requestId) {
      return;
    }
    const payload = extractLiveControlSnapshot();
    window.postMessage(
      {
        source: RES_SOURCE,
        type: ACTION_SNAPSHOT,
        requestId: data.requestId,
        payload,
      },
      '*',
    );
  });
})();
