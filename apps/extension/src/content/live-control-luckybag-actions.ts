import type { LuckyBagActivityRaw } from '@douyin-assistant/shared';

const REQ_SOURCE = 'jjzl-ext-req';
const RES_SOURCE = 'jjzl-ext-res';
const ACTION_SNAPSHOT_LUCKY_BAGS = 'SNAPSHOT_LUCKY_BAGS';
const ACTION_EXEC_LUCKY_BAG = 'EXEC_LUCKY_BAG_ACTION';

const LUCKY_BAG_DRAWER_SELECTOR = '.index-superLuckyBagDrawer--pqiAJ, [class*="superLuckyBagDrawer"]';
const LUCKY_BAG_TRIGGER_SELECTOR = '[class*="title-cb110d"]';
const DRAWER_CLOSE_SELECTOR = '.auxo-drawer-close, [aria-label="Close"]';
const MAX_BATCH_COPY_COUNT = 50;

export interface LuckyBagSnapshotBridgeResult {
  ok: boolean;
  pending: LuckyBagActivityRaw[];
  running: LuckyBagActivityRaw[];
  error?: string;
}

export interface LuckyBagBatchOptions {
  delayMs?: number;
}

function getThrottleDelayMs(options?: LuckyBagBatchOptions): number {
  if (typeof options?.delayMs === 'number' && Number.isFinite(options.delayMs) && options.delayMs >= 0) {
    return options.delayMs;
  }
  return 600 + Math.floor(Math.random() * 301);
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  if (ms <= 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const onAbort = () => {
      globalThis.clearTimeout(timer);
      resolve(false);
    };
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function sendBridgeRequest<T>(
  type: string,
  payload: unknown,
  timeoutMs: number,
  fallbackValue: T,
): Promise<T> {
  if (typeof window === 'undefined') {
    return Promise.resolve(fallbackValue);
  }
  return new Promise((resolve) => {
    const requestId = `lb_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const timeout = window.setTimeout(() => {
      window.removeEventListener('message', onMsg);
      resolve(fallbackValue);
    }, timeoutMs);

    const onMsg = (ev: MessageEvent) => {
      if (ev.source !== window) return;
      const data = ev.data as {
        source?: string;
        type?: string;
        requestId?: string;
        payload?: T;
      } | null;
      if (
        !data ||
        data.source !== RES_SOURCE ||
        data.type !== type ||
        data.requestId !== requestId
      ) {
        return;
      }
      window.removeEventListener('message', onMsg);
      window.clearTimeout(timeout);
      resolve(data.payload ?? fallbackValue);
    };

    window.addEventListener('message', onMsg);
    window.postMessage({ source: REQ_SOURCE, type, requestId, payload }, '*');
  });
}

function isVisibleElement(el: Element | null): el is HTMLElement {
  if (!el || !(el instanceof HTMLElement)) return false;
  if (el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function findVisibleLuckyBagDrawer(): HTMLElement | null {
  const candidates = [...document.querySelectorAll<HTMLElement>(LUCKY_BAG_DRAWER_SELECTOR)];
  return candidates.find((el) => isVisibleElement(el)) || null;
}

function findLuckyBagTrigger(): HTMLElement | null {
  const preferred = [...document.querySelectorAll<HTMLElement>(LUCKY_BAG_TRIGGER_SELECTOR)];
  const matchedPreferred = preferred.find(
    (el) => isVisibleElement(el) && (el.textContent || '').includes('超级福袋'),
  );
  if (matchedPreferred) return matchedPreferred;

  const fallback = [
    ...document.querySelectorAll<HTMLElement>('button, [role="button"], [class*="entry-"], [class*="tool-"]'),
  ];
  return (
    fallback.find((el) => {
      if (el.closest(LUCKY_BAG_DRAWER_SELECTOR)) return false;
      if (!isVisibleElement(el)) return false;
      const text = (el.textContent || '').replace(/\s+/g, '').trim();
      return text === '超级福袋' || text.startsWith('超级福袋');
    }) || null
  );
}

async function ensureLuckyBagDrawerOpen(signal?: AbortSignal): Promise<{
  drawer: HTMLElement | null;
  openedByUs: boolean;
}> {
  const existing = findVisibleLuckyBagDrawer();
  if (existing) {
    return { drawer: existing, openedByUs: false };
  }
  const trigger = findLuckyBagTrigger();
  if (!trigger) {
    return { drawer: null, openedByUs: false };
  }
  trigger.click();
  for (let i = 0; i < 16; i += 1) {
    const ok = await sleepAbortable(160, signal);
    if (!ok) return { drawer: null, openedByUs: true };
    const drawer = findVisibleLuckyBagDrawer();
    if (drawer) {
      return { drawer, openedByUs: true };
    }
  }
  return { drawer: null, openedByUs: true };
}

function closeLuckyBagDrawer(drawer: HTMLElement | null): void {
  const targetDrawer = drawer || findVisibleLuckyBagDrawer();
  if (!targetDrawer) return;
  const closeBtn = targetDrawer.querySelector<HTMLElement>(DRAWER_CLOSE_SELECTOR);
  if (closeBtn) {
    closeBtn.click();
  }
}

function findActionButtonInside(container: HTMLElement, labels: string[]): HTMLElement | null {
  const buttons = [
    ...container.querySelectorAll<HTMLElement>('button, [role="button"], a'),
  ];
  for (const label of labels) {
    const exact = buttons.find((btn) => {
      if (!isVisibleElement(btn)) return false;
      const text = (btn.textContent || '').replace(/\s+/g, '').trim();
      return text === label;
    });
    if (exact) return exact;
  }
  return (
    buttons.find((btn) => {
      if (!isVisibleElement(btn)) return false;
      const text = (btn.textContent || '').replace(/\s+/g, '').trim();
      return labels.some((label) => text.includes(label));
    }) || null
  );
}

function findActivityActionButtonInDrawer(
  drawer: HTMLElement,
  activityId: string,
  labels: string[],
): HTMLElement | null {
  const attrMatch = drawer.querySelector<HTMLElement>(
    `[data-activity-id="${CSS.escape(activityId)}"], [data-id="${CSS.escape(activityId)}"]`,
  );
  if (attrMatch) {
    const btn = findActionButtonInside(attrMatch, labels);
    if (btn) return btn;
  }

  const allNodes = [...drawer.querySelectorAll<HTMLElement>('tr, li, [class*="row"], [class*="item"], [class*="card"], div')];
  const containingNodes = allNodes.filter((el) => {
    const text = el.textContent || '';
    return text.includes(activityId);
  });

  // Walk from deepest matching node upward until we find the row container with the action button
  containingNodes.sort((a, b) => (a.textContent || '').length - (b.textContent || '').length);
  for (const node of containingNodes) {
    let cur: HTMLElement | null = node;
    for (let depth = 0; depth < 6 && cur && cur !== drawer; depth += 1) {
      const btn = findActionButtonInside(cur, labels);
      if (btn) return btn;
      cur = cur.parentElement;
    }
  }
  return null;
}

export async function confirmModalIfShown(
  drawer: HTMLElement,
  confirmLabels: string[],
  signal?: AbortSignal,
): Promise<boolean> {
  for (let i = 0; i < 6; i += 1) {
    const ok = await sleepAbortable(160, signal);
    if (!ok) return false;
    const modals = [
      ...document.querySelectorAll<HTMLElement>(
        '.auxo-modal-confirm, .auxo-modal, [role="dialog"]',
      ),
    ];
    for (const modal of modals) {
      if (modal === drawer || drawer.contains(modal) || modal.contains(drawer)) continue;
      if (!isVisibleElement(modal)) continue;
      const confirmBtn = findActionButtonInside(modal, confirmLabels);
      if (confirmBtn) {
        confirmBtn.click();
        await sleepAbortable(320, signal);
        return true;
      }
    }
  }
  return false;
}

async function executeDrawerAction(
  drawer: HTMLElement,
  activityId: string,
  action: 'launch' | 'copy' | 'delete',
  signal?: AbortSignal,
): Promise<{ ok: boolean; message: string }> {
  const labelMap: Record<'launch' | 'copy' | 'delete', { button: string[]; confirm: string[]; verb: string }> = {
    launch: {
      button: ['开始活动'],
      confirm: ['确定', '确认', '开始活动'],
      verb: '开始活动',
    },
    copy: {
      button: ['复制'],
      confirm: ['确定', '确认', '创建', '保存'],
      verb: '复制',
    },
    delete: {
      button: ['删除'],
      confirm: ['确认删除', '删除', '确定', '确认'],
      verb: '删除',
    },
  };
  const cfg = labelMap[action];
  const btn = findActivityActionButtonInDrawer(drawer, activityId, cfg.button);
  if (!btn) {
    return {
      ok: false,
      message: `未在超级福袋抽屉中定位到活动 ${activityId} 的「${cfg.verb}」按钮`,
    };
  }
  if ((btn as HTMLButtonElement).disabled || btn.getAttribute('aria-disabled') === 'true') {
    return {
      ok: false,
      message: `活动 ${activityId} 的「${cfg.verb}」按钮当前不可用`,
    };
  }
  btn.click();
  await confirmModalIfShown(drawer, cfg.confirm, signal);
  await sleepAbortable(360, signal);
  return { ok: true, message: `已通过原生抽屉点击「${cfg.verb}」` };
}

/**
 * 通过中控台 MAIN world 桥（页面 secsdk 上下文 + X-Ecom-Platform-Source: fxg|live）查询待开始与投放中福袋。
 */
export async function fetchLuckyBagSnapshot(): Promise<LuckyBagSnapshotBridgeResult> {
  return sendBridgeRequest<LuckyBagSnapshotBridgeResult>(
    ACTION_SNAPSHOT_LUCKY_BAGS,
    {},
    12_000,
    { ok: false, pending: [], running: [], error: '等待中控台福袋桥响应超时' },
  );
}

/**
 * 双通道发起福袋活动：优先调用已捕获的页面签名接口，否则兜底操作原生超级福袋抽屉并自动收起。
 */
export async function launchLuckyBagActivity(
  activityId: string,
): Promise<{ ok: boolean; verified?: boolean; message: string }> {
  const cleanId = String(activityId || '').trim();
  if (!cleanId) {
    return { ok: false, message: '缺少福袋活动 ID' };
  }

  const bridgeRes = await sendBridgeRequest<{
    ok: boolean;
    fallbackRequired?: boolean;
    message: string;
  }>(
    ACTION_EXEC_LUCKY_BAG,
    { action: 'launch', activityId: cleanId },
    8_000,
    { ok: false, fallbackRequired: true, message: '写接口桥响应超时，改走原生抽屉兜底' },
  );

  if (bridgeRes.ok) {
    return { ok: true, verified: false, message: bridgeRes.message || '已发起福袋活动' };
  }
  if (!bridgeRes.fallbackRequired) {
    return { ok: false, message: bridgeRes.message || '发起福袋失败' };
  }

  const { drawer, openedByUs } = await ensureLuckyBagDrawerOpen();
  try {
    if (!drawer) {
      return { ok: false, message: '未能打开中控台「超级福袋」抽屉' };
    }
    const domRes = await executeDrawerAction(drawer, cleanId, 'launch');
    return { ok: domRes.ok, verified: false, message: domRes.message };
  } finally {
    if (openedByUs) {
      closeLuckyBagDrawer(drawer);
    }
  }
}

/**
 * 双通道批量复制福袋模板：600–900ms 串行节流，支持 AbortSignal 中途取消。
 */
export async function copyLuckyBagActivity(
  activityId: string,
  count: number,
  onProgress?: (p: { done: number; total: number; failed: number }) => void,
  signal?: AbortSignal,
  options?: LuckyBagBatchOptions,
): Promise<{ succeeded: number; failed: number; aborted: boolean }> {
  const cleanId = String(activityId || '').trim();
  const total = Math.min(MAX_BATCH_COPY_COUNT, Math.max(1, Math.round(Number(count) || 1)));
  if (!cleanId) {
    return { succeeded: 0, failed: total, aborted: false };
  }

  let succeeded = 0;
  let failed = 0;
  let useDrawerFallback = false;
  let drawer: HTMLElement | null = null;
  let openedByUs = false;

  try {
    for (let i = 0; i < total; i += 1) {
      if (signal?.aborted) {
        return { succeeded, failed, aborted: true };
      }

      let ok = false;
      if (!useDrawerFallback) {
        const bridgeRes = await sendBridgeRequest<{
          ok: boolean;
          fallbackRequired?: boolean;
          message: string;
        }>(
          ACTION_EXEC_LUCKY_BAG,
          { action: 'copy', activityId: cleanId },
          8_000,
          { ok: false, fallbackRequired: true, message: 'timeout' },
        );
        if (bridgeRes.ok) {
          ok = true;
        } else if (bridgeRes.fallbackRequired) {
          useDrawerFallback = true;
          const opened = await ensureLuckyBagDrawerOpen(signal);
          drawer = opened.drawer;
          openedByUs = opened.openedByUs;
          if (signal?.aborted) {
            return { succeeded, failed, aborted: true };
          }
        }
      }

      if (useDrawerFallback) {
        if (!drawer) {
          failed += 1;
        } else {
          const domRes = await executeDrawerAction(drawer, cleanId, 'copy', signal);
          ok = domRes.ok;
          if (!ok && !signal?.aborted) {
            failed += 1;
          }
        }
      } else if (!ok) {
        failed += 1;
      }

      if (signal?.aborted) {
        return { succeeded, failed, aborted: true };
      }
      if (ok) {
        succeeded += 1;
      }

      onProgress?.({ done: i + 1, total, failed });

      if (i < total - 1) {
        const slept = await sleepAbortable(getThrottleDelayMs(options), signal);
        if (!slept) {
          return { succeeded, failed, aborted: true };
        }
      }
    }
    return { succeeded, failed, aborted: false };
  } finally {
    if (openedByUs) {
      closeLuckyBagDrawer(drawer);
    }
  }
}

/**
 * 双通道批量删除待开始福袋：600–900ms 串行节流，支持 AbortSignal 中途取消。
 */
export async function deleteLuckyBagActivities(
  activityIds: string[],
  signal?: AbortSignal,
  options?: LuckyBagBatchOptions,
): Promise<{ succeeded: number; failed: number }> {
  const uniqueIds = Array.from(
    new Set((activityIds || []).map((id) => String(id || '').trim()).filter(Boolean)),
  );
  if (uniqueIds.length === 0) {
    return { succeeded: 0, failed: 0 };
  }

  let succeeded = 0;
  let failed = 0;
  let useDrawerFallback = false;
  let drawer: HTMLElement | null = null;
  let openedByUs = false;

  try {
    for (let i = 0; i < uniqueIds.length; i += 1) {
      if (signal?.aborted) break;
      const activityId = uniqueIds[i];

      let ok = false;
      if (!useDrawerFallback) {
        const bridgeRes = await sendBridgeRequest<{
          ok: boolean;
          fallbackRequired?: boolean;
          message: string;
        }>(
          ACTION_EXEC_LUCKY_BAG,
          { action: 'delete', activityId },
          8_000,
          { ok: false, fallbackRequired: true, message: 'timeout' },
        );
        if (bridgeRes.ok) {
          ok = true;
        } else if (bridgeRes.fallbackRequired) {
          useDrawerFallback = true;
          const opened = await ensureLuckyBagDrawerOpen(signal);
          drawer = opened.drawer;
          openedByUs = opened.openedByUs;
          if (signal?.aborted) break;
        }
      }

      if (useDrawerFallback) {
        if (!drawer) {
          failed += 1;
        } else {
          const domRes = await executeDrawerAction(drawer, activityId, 'delete', signal);
          ok = domRes.ok;
          if (!ok && !signal?.aborted) {
            failed += 1;
          }
        }
      } else if (!ok) {
        failed += 1;
      }

      if (signal?.aborted) break;
      if (ok) {
        succeeded += 1;
      }

      if (i < uniqueIds.length - 1) {
        const slept = await sleepAbortable(getThrottleDelayMs(options), signal);
        if (!slept) break;
      }
    }
    return { succeeded, failed };
  } finally {
    if (openedByUs) {
      closeLuckyBagDrawer(drawer);
    }
  }
}
