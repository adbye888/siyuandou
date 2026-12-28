/**
 * 运行在 ISOLATED world 的罗盘大屏转发脚本（compass.jinritemai.com/screen/live/*）。
 * 将 compass-page-bridge 捕获的数据转发至 Service Worker，并在 API 结构变动时做 DOM 兜底采集。
 */
(() => {
  const FLAG = '__jjzlCompassContentInstalled';
  if ((window as unknown as Record<string, unknown>)[FLAG]) return;
  (window as unknown as Record<string, unknown>)[FLAG] = true;

  const BRIDGE_SOURCE = 'jjzl-compass-bridge';
  const DOM_SCRAPE_INTERVAL_MS = 10_000;

  function getRoomIdFromLocation(): string {
    const params = new URLSearchParams(location.search);
    return (params.get('live_room_id') || params.get('room_id') || '').trim();
  }

  function safeSendToSw(payload: Record<string, unknown>): void {
    try {
      if (!chrome?.runtime?.id) return;
      chrome.runtime.sendMessage({ type: 'COMPASS_SCREEN_DATA', payload }, () => {
        void chrome.runtime.lastError;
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
    safeSendToSw({
      ...msg.payload,
      ...(roomId ? { roomId } : {}),
    });
  });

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
          const name = nameMatch[1];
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

  let hasApiChannels = false;
  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window) return;
    const msg = event.data as { source?: string; payload?: { kind?: string; data?: unknown } } | null;
    if (msg?.source === BRIDGE_SOURCE && msg.payload?.kind === 'traffic_channels' && msg.payload.data) {
      hasApiChannels = true;
    }
  });

  window.setInterval(() => {
    if (hasApiChannels || !document.body) return;
    const channels = scrapeTrafficChannelsFromDom();
    if (channels.length >= 2) {
      safeSendToSw({
        kind: 'traffic_channels',
        url: location.href,
        roomId: getRoomIdFromLocation() || undefined,
        data: { channels },
        capturedAt: Date.now(),
      });
    }
  }, DOM_SCRAPE_INTERVAL_MS);
})();
