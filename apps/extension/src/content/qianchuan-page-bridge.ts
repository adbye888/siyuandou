/**
 * 运行在 MAIN world 的巨量千川大屏只读监听桥（qianchuan.jinritemai.com/board-next*）。
 * 严禁伪造任何签名请求头；仅被动捕获 /ad/api/data/v1/common/statQuery 的请求体模板与响应 JSON。
 */
(() => {
  const FLAG = '__jjzlQianchuanPageBridgeInstalled';
  if ((window as unknown as Record<string, unknown>)[FLAG]) return;
  (window as unknown as Record<string, unknown>)[FLAG] = true;

  const MSG_SOURCE = 'jjzl-qc-bridge';
  const TARGET_PATH = '/ad/api/data/v1/common/statQuery';

  function parseJsonSafe(raw: unknown): unknown {
    if (typeof raw !== 'string') {
      if (raw && typeof raw === 'object') {
        const proto = Object.getPrototypeOf(raw);
        if (proto === Object.prototype || proto === null) {
          return raw;
        }
      }
      return undefined;
    }
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return undefined;
    }
  }

  function extractQueryInfo(urlStr: string): {
    reqFrom: string;
    aavid: string;
    targetUrlRoomId: string;
    pageUrlRoomId: string;
  } {
    try {
      const target = new URL(urlStr, location.origin);
      const pageParams = new URLSearchParams(location.search);
      return {
        reqFrom: (target.searchParams.get('reqFrom') || '').trim(),
        aavid: (target.searchParams.get('aavid') || pageParams.get('aavid') || '').trim(),
        targetUrlRoomId: (
          target.searchParams.get('live_room_id') ||
          target.searchParams.get('room_id') ||
          ''
        ).trim(),
        pageUrlRoomId: (
          pageParams.get('live_room_id') ||
          pageParams.get('room_id') ||
          ''
        ).trim(),
      };
    } catch {
      return { reqFrom: '', aavid: '', targetUrlRoomId: '', pageUrlRoomId: '' };
    }
  }

  function extractRoomIdFromBody(body: unknown): string {
    if (!body || typeof body !== 'object') return '';
    const record = body as Record<string, unknown>;
    if (typeof record.live_room_id === 'string' && record.live_room_id) return record.live_room_id;
    if (typeof record.room_id === 'string' && record.room_id) return record.room_id;
    const filters = record.Filters as { Conditions?: unknown } | undefined;
    if (Array.isArray(filters?.Conditions)) {
      for (const cond of filters.Conditions) {
        if (!cond || typeof cond !== 'object') continue;
        const c = cond as { Field?: unknown; Values?: unknown };
        if (
          typeof c.Field === 'string' &&
          /room_id/i.test(c.Field) &&
          Array.isArray(c.Values)
        ) {
          if (c.Values.length !== 1) return '';
          if (c.Values[0] !== undefined && c.Values[0] !== null) {
            return String(c.Values[0]).trim();
          }
          return '';
        }
      }
    }
    return '';
  }

  function emitPayload(urlStr: string, requestBody: unknown, data: unknown): void {
    const info = extractQueryInfo(urlStr);
    const bodyRoomId = extractRoomIdFromBody(requestBody);
    const roomId = info.targetUrlRoomId || bodyRoomId || info.pageUrlRoomId;
    const reqFrom = info.reqFrom || (requestBody && typeof requestBody === 'object' ? String((requestBody as Record<string, unknown>).DataSetKey || '') : '');
    if (!reqFrom) return;
    try {
      window.postMessage(
        {
          source: MSG_SOURCE,
          payload: {
            reqFrom,
            url: urlStr,
            aavid: info.aavid || undefined,
            roomId: roomId || undefined,
            requestBody,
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
    window.fetch = function wrappedQcFetch(
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> {
      const urlStr =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input?.url || '';
      const isTarget = urlStr.includes(TARGET_PATH);
      let reqBodyPromise: Promise<unknown> = Promise.resolve(undefined);
      if (isTarget) {
        if (init?.body !== undefined) {
          reqBodyPromise = Promise.resolve(parseJsonSafe(init.body));
        } else if (typeof Request !== 'undefined' && input instanceof Request) {
          reqBodyPromise = input
            .clone()
            .text()
            .then((txt) => parseJsonSafe(txt))
            .catch(() => undefined);
        }
      }
      const promise = origFetch.call(this, input, init);
      if (isTarget) {
        promise
          .then((resp) => {
            if (!resp || !resp.ok) return;
            Promise.all([
              reqBodyPromise,
              resp
                .clone()
                .json()
                .catch(() => undefined),
            ])
              .then(([reqBody, json]) => {
                if (json !== undefined) {
                  emitPayload(urlStr, reqBody, json);
                }
              })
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
  const xhrMetaMap = new WeakMap<XMLHttpRequest, { url: string; isTarget: boolean }>();

  XMLHttpRequest.prototype.open = function wrappedQcOpen(
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ): void {
    const urlStr = typeof url === 'string' ? url : url?.toString?.() || '';
    xhrMetaMap.set(this, { url: urlStr, isTarget: urlStr.includes(TARGET_PATH) });
    return (origOpen as unknown as (...args: unknown[]) => void).call(
      this,
      method,
      url,
      ...rest,
    );
  };

  XMLHttpRequest.prototype.send = function wrappedQcSend(
    this: XMLHttpRequest,
    body?: Document | XMLHttpRequestBodyInit | null,
  ): void {
    const meta = xhrMetaMap.get(this);
    if (meta?.isTarget) {
      const reqBody = parseJsonSafe(body);
      const { url } = meta;
      this.addEventListener(
        'load',
        () => {
          if (this.status < 200 || this.status >= 300) return;
          try {
            if (this.responseType === 'json' && this.response) {
              emitPayload(url, reqBody, this.response);
            } else if (
              (this.responseType === '' || this.responseType === 'text') &&
              this.responseText
            ) {
              const json = JSON.parse(this.responseText) as unknown;
              emitPayload(url, reqBody, json);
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
})();
