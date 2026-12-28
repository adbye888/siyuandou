/**
 * 运行在 ISOLATED world 的巨量千川大屏转发脚本（qianchuan.jinritemai.com/board-next*）。
 * 提取 URL 中的 aavid 与 live_room_id，并将 statQuery 请求模板和实时指标转发给 Service Worker。
 */
(() => {
  const FLAG = '__jjzlQianchuanContentInstalled';
  if ((window as unknown as Record<string, unknown>)[FLAG]) return;
  (window as unknown as Record<string, unknown>)[FLAG] = true;

  const BRIDGE_SOURCE = 'jjzl-qc-bridge';
  let lastMetaKey = '';

  function getParamsFromLocation(): { aavid?: string; roomId?: string } {
    const params = new URLSearchParams(location.search);
    const aavid = (params.get('aavid') || '').trim();
    const roomId = (params.get('live_room_id') || params.get('room_id') || '').trim();
    return {
      ...(aavid ? { aavid } : {}),
      ...(roomId ? { roomId } : {}),
    };
  }

  function safeSendToSw(payload: Record<string, unknown>, onError?: () => void): void {
    try {
      if (!chrome?.runtime?.id) {
        onError?.();
        return;
      }
      chrome.runtime.sendMessage({ type: 'QIANCHUAN_SCREEN_DATA', payload }, () => {
        if (chrome.runtime.lastError) {
          onError?.();
        }
      });
    } catch {
      // Extension context may be invalidated during reload
      onError?.();
    }
  }

  let metaTimer: number | null = null;

  function reportMetaIfChanged(): void {
    if (!chrome?.runtime?.id) {
      if (metaTimer !== null) {
        window.clearInterval(metaTimer);
        metaTimer = null;
      }
      return;
    }
    const { aavid, roomId } = getParamsFromLocation();
    if (!aavid && !roomId) return;
    const key = `${aavid || ''}|${roomId || ''}`;
    if (key === lastMetaKey) return;
    lastMetaKey = key;
    safeSendToSw(
      {
        reqFrom: 'meta',
        url: location.href,
        ...(aavid ? { aavid } : {}),
        ...(roomId ? { roomId } : {}),
        data: null,
        capturedAt: Date.now(),
      },
      () => {
        if (lastMetaKey === key) {
          lastMetaKey = '';
        }
      },
    );
  }

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window) return;
    const msg = event.data as { source?: string; payload?: Record<string, unknown> } | null;
    if (!msg || msg.source !== BRIDGE_SOURCE || !msg.payload) return;
    const loc = getParamsFromLocation();
    const aavid =
      typeof msg.payload.aavid === 'string' && msg.payload.aavid.trim()
        ? msg.payload.aavid.trim()
        : loc.aavid;
    const roomId =
      typeof msg.payload.roomId === 'string' && msg.payload.roomId.trim()
        ? msg.payload.roomId.trim()
        : loc.roomId;
    safeSendToSw({
      ...msg.payload,
      ...(aavid ? { aavid } : {}),
      ...(roomId ? { roomId } : {}),
    });
  });

  reportMetaIfChanged();
  window.addEventListener('popstate', reportMetaIfChanged);
  metaTimer = window.setInterval(reportMetaIfChanged, 5_000);
})();
