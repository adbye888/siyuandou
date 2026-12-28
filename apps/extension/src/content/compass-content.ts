/**
 * 运行在 ISOLATED world 的罗盘大屏转发脚本（compass.jinritemai.com/screen/live/*）。
 * 将 compass-page-bridge 捕获的数据转发至 Service Worker，并在 API 结构变动时做 DOM 兜底采集。
 */
(() => {
  const FLAG = '__jjzlCompassContentInstalled';
  if ((window as unknown as Record<string, unknown>)[FLAG]) return;
  (window as unknown as Record<string, unknown>)[FLAG] = true;

  const BRIDGE_SOURCE = 'jjzl-compass-bridge';
  const REQ_SOURCE = 'jjzl-compass-bridge-req';
  const DOM_SCRAPE_INTERVAL_MS = 10_000;
  const SUMMARY_ROW_RE = /^(?:合计|总计|汇总|总和|全部)$|合计|总计/;

  let hasApiChannels = false;
  let lastRoomId = '';

  function getRoomIdFromLocation(): string {
    const params = new URLSearchParams(location.search);
    return (params.get('live_room_id') || params.get('room_id') || '').trim();
  }

  function syncRoomReset(roomId: string): void {
    if (roomId && roomId !== lastRoomId) {
      lastRoomId = roomId;
      hasApiChannels = false;
    }
  }

  function safeSendToSw(
    payload: Record<string, unknown>,
    onResponse?: (resp: { ok?: boolean; acceptedApiChannels?: boolean } | undefined) => void,
  ): void {
    try {
      if (!chrome?.runtime?.id) return;
      chrome.runtime.sendMessage({ type: 'COMPASS_SCREEN_DATA', payload }, (resp) => {
        void chrome.runtime.lastError;
        onResponse?.(resp as { ok?: boolean; acceptedApiChannels?: boolean } | undefined);
      });
    } catch {
      // Extension context may be invalidated during reload
    }
  }

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window) return;
    const msg = event.data as { source?: string; payload?: Record<string, unknown> } | null;
    if (!msg || msg.source !== BRIDGE_SOURCE || !msg.payload) return;
    const roomId =
      typeof msg.payload.roomId === 'string' && msg.payload.roomId.trim()
        ? msg.payload.roomId.trim()
        : getRoomIdFromLocation();
    syncRoomReset(roomId);
    const isApiTraffic = msg.payload.kind === 'traffic_channels' && msg.payload.source !== 'dom';
    safeSendToSw(
      {
        ...msg.payload,
        ...(roomId ? { roomId } : {}),
      },
      isApiTraffic
        ? (resp) => {
            if (resp?.ok && resp.acceptedApiChannels) {
              hasApiChannels = true;
            }
          }
        : undefined,
    );
  });

  try {
    chrome.runtime?.onMessage?.addListener((msg, _sender, sendResponse) => {
      if (
        msg &&
        typeof msg === 'object' &&
        (msg as { type?: string }).type === 'COMPASS_TRIGGER_REFRESH'
      ) {
        window.postMessage({ source: REQ_SOURCE, type: 'REFRESH_NOW' }, '*');
        sendResponse({ ok: true });
      }
    });
  } catch {
    // Extension context may be invalidated during reload
  }

  function scrapeTrafficChannelsFromDom(): Array<{
    id: string;
    name: string;
    trafficRatioPct: number;
    gmvRatioPct: number;
    trafficCount: number;
    gmvYuan: number;
  }> {
    const headings = Array.from(document.querySelectorAll<HTMLElement>('h1,h2,h3,h4,div,span')).filter(
      (el) => el.childElementCount === 0 && /全场流量结构|流量渠道|流量来源/.test(el.textContent || ''),
    );
    for (const heading of headings) {
      let container: HTMLElement | null = heading.parentElement;
      for (let depth = 0; depth < 5 && container; depth += 1) {
        const rows = Array.from(container.querySelectorAll<HTMLElement>('[class*="row"], tr, li')).slice(
          0,
          20,
        );
        const extracted: Array<{
          id: string;
          name: string;
          trafficRatioPct: number;
          gmvRatioPct: number;
          trafficCount: number;
          gmvYuan: number;
        }> = [];
        for (const row of rows) {
          const text = (row.textContent || '').replace(/\s+/g, ' ').trim();
          const percents = text.match(/(\d+(?:\.\d+)?)\s*%/g);
          if (!percents || percents.length < 1) continue;
          const nameMatch = text.match(/^([\u4e00-\u9fa5A-Za-z0-9_-]{2,12})/);
          if (!nameMatch) continue;
          const name = nameMatch[1].trim();
          if (!name || SUMMARY_ROW_RE.test(name)) continue;
          const trafficRatioPct = Number.parseFloat(percents[0]) || 0;
          const gmvRatioPct = percents[1] ? Number.parseFloat(percents[1]) || 0 : 0;
          if (!extracted.some((item) => item.name === name)) {
            extracted.push({
              id: name,
              name,
              trafficRatioPct,
              gmvRatioPct,
              trafficCount: 0,
              gmvYuan: 0,
            });
          }
        }
        if (extracted.length >= 2) {
          return extracted;
        }
        container = container.parentElement;
      }
    }
    return [];
  }

  const domScrapeTimer = window.setInterval(() => {
    if (!chrome?.runtime?.id) {
      window.clearInterval(domScrapeTimer);
      return;
    }
    const roomId = getRoomIdFromLocation();
    syncRoomReset(roomId);
    if (hasApiChannels || !document.body) return;
    const channels = scrapeTrafficChannelsFromDom();
    if (channels.length >= 2) {
      safeSendToSw({
        kind: 'traffic_channels',
        source: 'dom',
        url: location.href,
        roomId: roomId || undefined,
        data: { channels },
        capturedAt: Date.now(),
      });
    }
  }, DOM_SCRAPE_INTERVAL_MS);
})();
