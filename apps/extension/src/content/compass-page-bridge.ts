/**
 * 运行在 MAIN world 的罗盘大屏只读监听桥（compass.jinritemai.com/screen/live/*）。
 * 严禁伪造 a_bogus / msToken / verifyFp；仅非侵入式镜像页面自身响应，
 * 并每 10s 通过页面原生 window.fetch（由页面 secsdk/mssdk 自动签名）补拉核心指标与在线趋势。
 */
export type CompassBridgeKind =
  | 'core_data'
  | 'blend_trend_v3'
  | 'live_base_info'
  | 'product'
  | 'traffic_channels';

export const COMPASS_CORE_DATA_INDEXES = [
  'pay_amt',
  'watch_pay_ucnt_ratio',
  'current_cnt',
  'avg_watch_duration',
  'follow_anchor_ucnt',
  'pay_ucnt',
  'gpm',
  'watch_cnt_show_ratio',
  'product_click_pay_ucnt_ratio',
  'stat_cost',
  'pay_combo_cnt',
  'use_coupon_pay_amt',
] as const;

export const COMPASS_EXTENDED_CORE_DATA_INDEXES = [
  'real_refund_amt',
  'real_refund_amt_ratio',
  'old_fans_pay_ucnt_ratio',
  'watch_ucnt',
  'live_show_cnt',
] as const;

export function buildCompassRefreshUrls(roomId: string): {
  coreUrl: string;
  extendedCoreUrl: string;
  trendUrl: string;
  flowDistributionUrl: string;
} {
  const encodedRoom = encodeURIComponent(roomId);
  return {
    coreUrl: `/compass_api/shop/live/live_screen/core_data?room_id=${encodedRoom}&index_selected=${COMPASS_CORE_DATA_INDEXES.join(',')}&version=qc`,
    extendedCoreUrl: `/compass_api/shop/live/live_screen/core_data?room_id=${encodedRoom}&index_selected=${COMPASS_EXTENDED_CORE_DATA_INDEXES.join(',')}&version=qc`,
    trendUrl: `/compass_api/content_live/shop/live_screen/blend_trend_v3?date_type=16&room_id=${encodedRoom}&index_selected=online_user_cnt,new_pay_amt&vertical_order=anchor,warn,record,bless,product,ad&version=qc`,
    flowDistributionUrl: `/compass_api/content_live/shop/live_screen/flow_distribution?room_id=${encodedRoom}`,
  };
}

export function classifyCompassUrl(urlStr: string): CompassBridgeKind | null {
  if (!urlStr) return null;
  let pathname = '';
  try {
    const base = typeof location !== 'undefined' ? location.origin : 'https://compass.jinritemai.com';
    pathname = new URL(urlStr, base).pathname;
  } catch {
    return null;
  }
  if (pathname.includes('/live_screen/core_data')) return 'core_data';
  if (pathname.includes('/live_screen/blend_trend_v3')) return 'blend_trend_v3';
  if (pathname.includes('/live_screen/live_base_info')) return 'live_base_info';
  if (!pathname.includes('/compass_api/')) return null;
  if (/(flow_video|flow_factors|flow_support|flow_diagnosis|flow_trend)/i.test(pathname)) return null;
  if (/(flow|channel|source|traffic|entrance|composition|structure)/i.test(pathname)) {
    return 'traffic_channels';
  }
  return null;
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  (() => {
    const FLAG = '__jjzlCompassPageBridgeInstalled';
    if ((window as unknown as Record<string, unknown>)[FLAG]) return;
    (window as unknown as Record<string, unknown>)[FLAG] = true;

    const MSG_SOURCE = 'jjzl-compass-bridge';
    const REQ_SOURCE = 'jjzl-compass-bridge-req';
    const FALLBACK_REFRESH_INTERVAL_MS = 15_000;
    const EXPLICIT_REFRESH_MIN_GAP_MS = 2_500;
    const FALLBACK_REFRESH_MIN_GAP_MS = 8_000;
    let extendedCoreSucceededRoomId = '';

    function isExtendedCoreSucceededForRoom(roomId: string): boolean {
      return Boolean(roomId) && extendedCoreSucceededRoomId === roomId;
    }

    function markIfExtendedCoreSucceeded(
      kind: CompassBridgeKind,
      url: string,
      data: unknown,
    ): void {
      if (kind !== 'core_data') return;
      if (!data || typeof data !== 'object' || Array.isArray(data)) return;
      const rec = data as Record<string, unknown>;
      if (rec.st !== 0 && rec.st !== '0') return;
      const inner = rec.data;
      if (!inner || typeof inner !== 'object' || Array.isArray(inner)) return;
      const coreData = (inner as Record<string, unknown>).core_data;
      if (!Array.isArray(coreData) || coreData.length === 0) return;
      try {
        const parsed = new URL(url, location.origin);
        const selected = (parsed.searchParams.get('index_selected') || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        if (
          selected.length > 0 &&
          COMPASS_EXTENDED_CORE_DATA_INDEXES.every((key) => selected.includes(key))
        ) {
          const roomId = getRoomIdFromUrl(url);
          if (roomId) {
            extendedCoreSucceededRoomId = roomId;
          }
        }
      } catch {
        // Ignore URL parse failures
      }
    }

    function getRoomIdFromUrl(urlStr?: string): string {
      try {
        const target = new URL(urlStr || location.href, location.origin);
        return (
          target.searchParams.get('live_room_id') ||
          target.searchParams.get('room_id') ||
          new URLSearchParams(location.search).get('live_room_id') ||
          new URLSearchParams(location.search).get('room_id') ||
          ''
        ).trim();
      } catch {
        return '';
      }
    }

    function emitPayload(kind: CompassBridgeKind, url: string, data: unknown): void {
      markIfExtendedCoreSucceeded(kind, url, data);
      try {
        window.postMessage(
          {
            source: MSG_SOURCE,
            payload: {
              kind,
              source: 'api',
              url,
              roomId: getRoomIdFromUrl(url) || undefined,
              data,
              capturedAt: Date.now(),
            },
          },
          '*',
        );
      } catch {
        // Ignore postMessage serialization failures
      }
    }

    // Non-invasive window.fetch wrapper
    const origFetch = window.fetch;
    if (typeof origFetch === 'function') {
      window.fetch = function wrappedCompassFetch(
        input: RequestInfo | URL,
        init?: RequestInit,
      ): Promise<Response> {
        const urlStr =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : input?.url || '';
        const kind = classifyCompassUrl(urlStr);
        const promise = origFetch.call(this, input, init);
        if (kind) {
          promise
            .then((resp) => {
              if (!resp || !resp.ok) return;
              const contentType = resp.headers.get('content-type') || '';
              if (contentType && !contentType.includes('json') && !contentType.includes('text')) {
                return;
              }
              resp
                .clone()
                .json()
                .then((json) => emitPayload(kind, urlStr, json))
                .catch(() => undefined);
            })
            .catch(() => undefined);
        }
        return promise;
      };
    }

    // Non-invasive XMLHttpRequest wrapper
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    const xhrMetaMap = new WeakMap<XMLHttpRequest, { url: string; kind: CompassBridgeKind | null }>();

    XMLHttpRequest.prototype.open = function wrappedCompassOpen(
      this: XMLHttpRequest,
      method: string,
      url: string | URL,
      ...rest: unknown[]
    ): void {
      const urlStr = typeof url === 'string' ? url : url?.toString?.() || '';
      xhrMetaMap.set(this, { url: urlStr, kind: classifyCompassUrl(urlStr) });
      return (origOpen as unknown as (...args: unknown[]) => void).call(
        this,
        method,
        url,
        ...rest,
      );
    };

    XMLHttpRequest.prototype.send = function wrappedCompassSend(
      this: XMLHttpRequest,
      body?: Document | XMLHttpRequestBodyInit | null,
    ): void {
      const meta = xhrMetaMap.get(this);
      if (meta?.kind) {
        const { kind, url } = meta;
        this.addEventListener(
          'load',
          () => {
            if (this.status < 200 || this.status >= 300) return;
            try {
              if (this.responseType === 'json' && this.response) {
                emitPayload(kind, url, this.response);
              } else if (
                (this.responseType === '' || this.responseType === 'text') &&
                this.responseText
              ) {
                const json = JSON.parse(this.responseText) as unknown;
                emitPayload(kind, url, json);
              }
            } catch {
              // Ignore non-JSON payloads
            }
          },
          { once: true },
        );
      }
      return origSend.call(this, body);
    };

    // Call runtime window.fetch so page secsdk/mssdk signs core_data transparently
    let refreshing = false;
    let lastRefreshAt = 0;
    async function refreshSignedMetrics(
      trigger: 'explicit' | 'fallback',
      options?: { bypassGap?: boolean },
    ): Promise<void> {
      if (refreshing) return;
      const now = Date.now();
      const minGap =
        trigger === 'explicit' ? EXPLICIT_REFRESH_MIN_GAP_MS : FALLBACK_REFRESH_MIN_GAP_MS;
      if (!options?.bypassGap && lastRefreshAt > 0 && now - lastRefreshAt < minGap) return;
      const roomId = getRoomIdFromUrl();
      if (!roomId) return;
      refreshing = true;
      lastRefreshAt = now;
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 10_000);
      try {
        const { coreUrl, extendedCoreUrl, trendUrl, flowDistributionUrl } = buildCompassRefreshUrls(roomId);
        await Promise.allSettled([
          window.fetch(coreUrl, { credentials: 'include', signal: controller.signal }),
          window.fetch(extendedCoreUrl, { credentials: 'include', signal: controller.signal }),
          window.fetch(trendUrl, { credentials: 'include', signal: controller.signal }),
          window.fetch(flowDistributionUrl, { credentials: 'include', signal: controller.signal }),
        ]);
      } catch {
        // Errors stay silent; passive listener handles valid responses
      } finally {
        window.clearTimeout(timeoutId);
        refreshing = false;
      }
    }

    window.addEventListener('message', (event: MessageEvent) => {
      if (event.source !== window) return;
      const data = event.data as { source?: string; type?: string } | null;
      if (data?.source === REQ_SOURCE && data.type === 'REFRESH_NOW') {
        void refreshSignedMetrics('explicit');
      }
    });

    window.setTimeout(() => {
      void refreshSignedMetrics('fallback');
    }, 1500);

    window.setTimeout(() => {
      const roomId = getRoomIdFromUrl();
      if (roomId && !isExtendedCoreSucceededForRoom(roomId)) {
        void refreshSignedMetrics('explicit', { bypassGap: true });
      }
    }, 4500);

    window.setTimeout(() => {
      const roomId = getRoomIdFromUrl();
      if (roomId && !isExtendedCoreSucceededForRoom(roomId)) {
        void refreshSignedMetrics('explicit', { bypassGap: true });
      }
    }, 9500);

    window.setInterval(() => {
      void refreshSignedMetrics('fallback');
    }, FALLBACK_REFRESH_INTERVAL_MS);
  })();
}
