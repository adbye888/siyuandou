import {
  normalizeText,
  type LiveConsoleProductItem,
  type ProductVisualRef,
} from '@douyin-assistant/shared';

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export function getRowLinkIndex(row: HTMLElement): number {
  const idxInput = row.querySelector<HTMLInputElement>('[class*="indexWrapper-"] input');
  const raw =
    idxInput?.value || row.querySelector('[class*="indexWrapper-"]')?.textContent || '';
  const digits = raw.replace(/[^\d]/g, '');
  return digits ? Number(digits) : 0;
}

export function rowMatchesTarget(
  row: HTMLElement,
  linkIndex: number,
  productId?: string,
  title?: string,
): boolean {
  if (productId && (row.textContent || '').includes(productId)) return true;
  const rowIdx = getRowLinkIndex(row);
  if (linkIndex > 0 && rowIdx > 0) {
    return rowIdx === linkIndex;
  }
  if (title) {
    const normTitle = normalizeText(title).slice(0, 12);
    if (normTitle.length >= 4) {
      const rowTitle = normalizeText(row.querySelector('[class*="title-"]')?.textContent || '');
      if (rowTitle.includes(normTitle)) return true;
    }
  }
  return false;
}

function findGoodsScrollContainer(): HTMLElement | null {
  const firstRow = document.querySelector<HTMLElement>('.rpa_lc__live-goods__goods-item');
  let cur = firstRow?.parentElement || null;
  while (cur && cur !== document.body) {
    const cs = window.getComputedStyle(cur);
    if (
      (cs.overflowY === 'auto' || cs.overflowY === 'scroll') &&
      cur.scrollHeight > cur.clientHeight + 20
    ) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

function findGoodsSearchInput(): HTMLInputElement | null {
  return (
    [...document.querySelectorAll<HTMLInputElement>('input')].find((inp) => {
      const ph = inp.placeholder || '';
      const r = inp.getBoundingClientRect();
      return (
        r.width > 40 &&
        (ph.includes('商品名称或ID') || ph.includes('商品名称') || ph.includes('搜索商品'))
      );
    }) || null
  );
}

function setReactInputValue(inp: HTMLInputElement, nextValue: string): void {
  const prev = inp.value;
  const setter =
    typeof HTMLInputElement !== 'undefined'
      ? Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      : undefined;
  if (setter) {
    setter.call(inp, nextValue);
  } else {
    inp.value = nextValue;
  }
  const tracker = (
    inp as HTMLInputElement & { _valueTracker?: { setValue: (v: string) => void } }
  )._valueTracker;
  if (tracker && typeof tracker.setValue === 'function') {
    tracker.setValue(prev === nextValue ? '' : prev);
  }
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  inp.dispatchEvent(new Event('change', { bubbles: true }));
}

function setReactTextareaValue(ta: HTMLTextAreaElement, nextValue: string): boolean {
  const prev = ta.value;
  const setter =
    typeof HTMLTextAreaElement !== 'undefined'
      ? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
      : undefined;
  if (setter) {
    setter.call(ta, nextValue);
  } else {
    ta.value = nextValue;
  }
  const tracker = (
    ta as HTMLTextAreaElement & { _valueTracker?: { setValue: (v: string) => void } }
  )._valueTracker;
  if (tracker && typeof tracker.setValue === 'function') {
    tracker.setValue(prev === nextValue ? '' : prev);
  }
  try {
    ta.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertText',
        data: nextValue,
      }),
    );
  } catch {
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }
  ta.dispatchEvent(new Event('change', { bubbles: true }));
  return ta.value === nextValue;
}

function flashRowOutline(row: HTMLElement, color = '#22c55e'): void {
  const prevOutline = row.style.outline;
  const prevOffset = row.style.outlineOffset;
  const prevTransition = row.style.transition;
  row.style.transition = 'outline 0.2s ease';
  row.style.outline = `2px solid ${color}`;
  row.style.outlineOffset = '-2px';
  window.setTimeout(() => {
    row.style.outline = prevOutline;
    row.style.outlineOffset = prevOffset;
    row.style.transition = prevTransition;
  }, 1800);
}

export function getRowExplainState(row: HTMLElement): {
  isExplaining: boolean;
  startBtn: HTMLButtonElement | null;
  cancelBtn: HTMLButtonElement | null;
} {
  const btns = [...row.querySelectorAll<HTMLButtonElement>('button')];
  const cancelBtn =
    btns.find((b) => (b.textContent || '').replace(/\s+/g, '').trim() === '取消讲解') || null;
  const startBtn =
    btns.find((b) => (b.textContent || '').replace(/\s+/g, '').trim() === '讲解') || null;
  const isExplaining = Boolean(cancelBtn) || (row.textContent || '').includes('讲解中');
  return { isExplaining, startBtn, cancelBtn };
}

export interface LiveDomExplainingInfo {
  linkIndex: number;
  title?: string;
}

export function detectCurrentDomExplainingLink(): LiveDomExplainingInfo | null {
  if (typeof document === 'undefined') return null;
  const rows = document.querySelectorAll<HTMLElement>('.rpa_lc__live-goods__goods-item');
  for (const row of rows) {
    if (getRowExplainState(row).isExplaining) {
      const linkIndex = getRowLinkIndex(row);
      if (linkIndex > 0) {
        const title = (row.querySelector('[class*="title-"]')?.textContent || '').trim() || undefined;
        return { linkIndex, title };
      }
    }
  }
  return null;
}

function isButtonDisabled(el: HTMLElement): boolean {
  const btn = el as HTMLButtonElement;
  const cls = typeof el.className === 'string' ? el.className : el.getAttribute('class') || '';
  return (
    Boolean(btn.disabled) ||
    el.getAttribute('aria-disabled') === 'true' ||
    cls.includes('isDisabled-') ||
    /\bdisabled\b/i.test(cls)
  );
}

let goodsRowLookupQueue: Promise<unknown> = Promise.resolve();

function runWithGoodsRowLookup<T>(
  matcher: (row: HTMLElement) => boolean,
  searchKeyword: string | undefined,
  action: (targetRow: HTMLElement | null, findInDom: () => HTMLElement | null) => Promise<T>,
): Promise<T> {
  const execute = () => runWithGoodsRowLookupInner(matcher, searchKeyword, action);
  const next = goodsRowLookupQueue.then(execute, execute);
  goodsRowLookupQueue = next.catch(() => undefined);
  return next;
}

async function runWithGoodsRowLookupInner<T>(
  matcher: (row: HTMLElement) => boolean,
  searchKeyword: string | undefined,
  action: (targetRow: HTMLElement | null, findInDom: () => HTMLElement | null) => Promise<T>,
): Promise<T> {
  const findInDom = (): HTMLElement | null => {
    const rows = [...document.querySelectorAll<HTMLElement>('.rpa_lc__live-goods__goods-item')];
    return rows.find(matcher) || null;
  };

  let targetRow = findInDom();
  const scrollEl = findGoodsScrollContainer();
  const origScrollTop = scrollEl ? scrollEl.scrollTop : 0;
  let usedSearch = false;
  const searchInp = findGoodsSearchInput();
  const origSearchVal = searchInp?.value || '';

  try {
    if (!targetRow && scrollEl) {
      const step = Math.max(260, Math.floor(scrollEl.clientHeight * 0.7));
      for (let pos = 0; pos <= scrollEl.scrollHeight + step; pos += step) {
        scrollEl.scrollTop = Math.min(pos, scrollEl.scrollHeight);
        await sleepMs(160);
        targetRow = findInDom();
        if (targetRow) break;
        if (pos >= scrollEl.scrollHeight) break;
      }
    }

    if (!targetRow && searchInp && searchKeyword) {
      usedSearch = true;
      setReactInputValue(searchInp, searchKeyword);
      searchInp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await sleepMs(450);
      targetRow = findInDom();
    }

    return await action(targetRow, findInDom);
  } finally {
    if (usedSearch && searchInp) {
      setReactInputValue(searchInp, origSearchVal);
      searchInp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await sleepMs(120);
    }
    if (scrollEl && !targetRow) {
      scrollEl.scrollTop = origScrollTop;
    }
  }
}

export interface ClickExplainResult {
  ok: boolean;
  alreadyExplaining?: boolean;
  verified?: boolean;
  message: string;
}

/**
 * 在中控台定位目标商品（支持虚拟列表滚动与搜索框兜底），仅点击「讲解」按钮，绝不误点「取消讲解」。
 */
export async function clickLiveControlExplainButton(
  linkIndex: number,
  productId?: string,
  title?: string,
): Promise<ClickExplainResult> {
  const keyword = (productId || title || '').trim().slice(0, productId ? 30 : 8) || undefined;
  return runWithGoodsRowLookup(
    (r) => rowMatchesTarget(r, linkIndex, productId, title),
    keyword,
    async (targetRow, findInDom) => {
      if (!targetRow) {
        return {
          ok: false,
          message: `未在中控台商品列表中找到 ${linkIndex}号${productId ? `（ID:${productId.slice(-6)}）` : ''}`,
        };
      }

      const { isExplaining, startBtn } = getRowExplainState(targetRow);
      if (isExplaining) {
        flashRowOutline(targetRow, '#3b82f6');
        return {
          ok: true,
          alreadyExplaining: true,
          verified: true,
          message: `${linkIndex}号 当前已在讲解中，已跳过重复点击`,
        };
      }

      if (!startBtn) {
        return {
          ok: false,
          message: `已找到 ${linkIndex}号，但未检测到可点击的「讲解」按钮`,
        };
      }
      if (isButtonDisabled(startBtn)) {
        return {
          ok: false,
          message: `${linkIndex}号「讲解」按钮当前为禁用状态`,
        };
      }

      try {
        targetRow.scrollIntoView({ block: 'center', behavior: 'auto' });
      } catch {
        targetRow.scrollIntoView();
      }
      await sleepMs(80);
      startBtn.click();
      flashRowOutline(targetRow, '#22c55e');

      let verified = false;
      for (let i = 0; i < 10; i += 1) {
        await sleepMs(160);
        const refreshedRow = findInDom() || targetRow;
        if (getRowExplainState(refreshedRow).isExplaining) {
          verified = true;
          break;
        }
      }

      return {
        ok: true,
        verified,
        message: verified
          ? `已成功点击并确认切换至 ${linkIndex}号 讲解`
          : `已点击 ${linkIndex}号「讲解」按钮（等待中控台状态回写）`,
      };
    },
  );
}

/**
 * 在中控台定位指定商品（或未传目标时定位当前「讲解中」商品），仅点击「取消讲解」并校验状态回落，绝不误点「讲解」。
 */
export async function clickLiveControlCancelExplainButton(
  linkIndex?: number,
  productId?: string,
  title?: string,
): Promise<ClickExplainResult> {
  const safeIndex = typeof linkIndex === 'number' && linkIndex > 0 ? linkIndex : 0;
  const hasExplicitTarget = safeIndex > 0 || Boolean(productId) || Boolean(title);
  const targetLabel = safeIndex > 0
    ? `${safeIndex}号`
    : productId
      ? `ID:${productId.slice(-6)}`
      : title
        ? title.slice(0, 10)
        : '当前讲解商品';
  const keyword = hasExplicitTarget
    ? (productId || title || '').trim().slice(0, productId ? 30 : 8) || undefined
    : undefined;

  return runWithGoodsRowLookup(
    (r) =>
      hasExplicitTarget
        ? rowMatchesTarget(r, safeIndex, productId, title)
        : getRowExplainState(r).isExplaining,
    keyword,
    async (targetRow, findInDom) => {
      if (!targetRow) {
        if (!hasExplicitTarget) {
          return {
            ok: true,
            verified: true,
            message: '当前无正在讲解的商品',
          };
        }
        return {
          ok: false,
          message: `未在中控台商品列表中找到 ${targetLabel}${productId && safeIndex > 0 ? `（ID:${productId.slice(-6)}）` : ''}`,
        };
      }

      const { isExplaining, cancelBtn } = getRowExplainState(targetRow);
      if (!isExplaining) {
        return {
          ok: true,
          verified: true,
          message: `${targetLabel} 当前未在讲解中，已跳过取消点击`,
        };
      }

      if (!cancelBtn) {
        return {
          ok: false,
          message: `已找到 ${targetLabel}，但未检测到可点击的「取消讲解」按钮`,
        };
      }
      if (isButtonDisabled(cancelBtn)) {
        return {
          ok: false,
          message: `${targetLabel}「取消讲解」按钮当前为禁用状态`,
        };
      }

      try {
        targetRow.scrollIntoView({ block: 'center', behavior: 'auto' });
      } catch {
        targetRow.scrollIntoView();
      }
      await sleepMs(80);
      cancelBtn.click();
      flashRowOutline(targetRow, '#f59e0b');

      let verified = false;
      for (let i = 0; i < 10; i += 1) {
        await sleepMs(160);
        const refreshedRow = hasExplicitTarget
          ? findInDom() || targetRow
          : targetRow.isConnected
            ? targetRow
            : findInDom();
        if (!refreshedRow || !getRowExplainState(refreshedRow).isExplaining) {
          verified = true;
          break;
        }
      }

      return {
        ok: true,
        verified,
        message: verified
          ? `已取消 ${targetLabel} 讲解`
          : `已点击 ${targetLabel}「取消讲解」（等待中控台状态回写）`,
      };
    },
  );
}

/**
 * 向中控台左侧「主播提词看板」输入框写入提示语并点击 `.sendButton-dbb74e` 发送，严格排除观众评论框。
 */
export async function sendLiveControlAnchorPromptBoard(
  text: string,
): Promise<{ ok: boolean; message: string }> {
  const clean = String(text || '').replace(/\r?\n/g, ' ').trim();
  if (!clean) {
    return { ok: false, message: '提词内容为空' };
  }

  const textareas = [...document.querySelectorAll<HTMLTextAreaElement>('textarea')];
  const promptTa =
    textareas.find((ta) => {
      if (ta.closest('#input-comment-block-id')) return false;
      const ph = String(ta.placeholder || '');
      const cls = typeof ta.className === 'string' ? ta.className : ta.getAttribute('class') || '';
      if (ph.includes('回复观众') || ph.includes('直接发评')) return false;
      return cls.includes('messageInput') || ph.includes('主播看板');
    }) || null;

  if (!promptTa) {
    return { ok: false, message: '未定位到主播提词看板输入框' };
  }

  let sendBtn: HTMLElement | null = null;
  let anc: HTMLElement | null = promptTa.parentElement;
  for (let depth = 0; depth < 4 && anc; depth += 1) {
    const candidate = anc.querySelector<HTMLElement>(
      '.sendButton-dbb74e, [class*="sendButton-"]',
    );
    if (candidate && !candidate.closest('#input-comment-block-id')) {
      sendBtn = candidate;
      break;
    }
    anc = anc.parentElement;
  }
  if (!sendBtn) {
    const fallback = document.querySelector<HTMLElement>(
      '.sendButton-dbb74e, [class*="sendButton-"]',
    );
    if (fallback && !fallback.closest('#input-comment-block-id')) {
      sendBtn = fallback;
    }
  }
  if (!sendBtn) {
    return { ok: false, message: '未定位到主播提词看板发送按钮' };
  }

  const written = setReactTextareaValue(promptTa, clean);
  if (!written) {
    return { ok: false, message: '主播提词看板写入失败' };
  }

  for (let i = 0; i < 5 && isButtonDisabled(sendBtn); i += 1) {
    await sleepMs(40);
  }
  if (isButtonDisabled(sendBtn)) {
    return { ok: false, message: '主播提词看板发送按钮当前为禁用状态' };
  }

  sendBtn.click();

  let cleared = String(promptTa.value || '').trim().length === 0;
  for (let i = 0; i < 8 && !cleared; i += 1) {
    await sleepMs(100);
    cleared = String(promptTa.value || '').trim().length === 0;
  }

  return cleared
    ? { ok: true, message: '已发送至主播提词看板' }
    : { ok: false, message: '已点击提词发送按钮，但未确认输入框清空' };
}

export interface CapturedVideoFrame {
  dataUrl: string;
  width: number;
  height: number;
  signature: number[];
  obviouslyBlockedReason?: string;
}

export function isLiveVideoReady(): boolean {
  const v = document.querySelector<HTMLVideoElement>('video');
  return Boolean(v && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0 && !v.paused);
}

/**
 * 截取当前直播中控台 <video> 画面帧，并生成中心加权 8x12 轻量指纹用于零 Token 变化检测与快速比对。
 */
export function captureLiveVideoFrame(options?: {
  maxWidth?: number;
  quality?: number;
}): CapturedVideoFrame | null {
  const v = document.querySelector<HTMLVideoElement>('video');
  if (!v || v.readyState < 2 || v.videoWidth <= 0 || v.videoHeight <= 0) {
    return null;
  }
  try {
    const maxWidth = options?.maxWidth ?? 480;
    const quality = options?.quality ?? 0.72;
    const width = Math.min(maxWidth, v.videoWidth);
    const height = Math.max(1, Math.round((width * v.videoHeight) / v.videoWidth));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(v, 0, 0, width, height);
    const dataUrl = canvas.toDataURL('image/jpeg', quality);

    // Compact 8x12 center-cropped luma signature (ignores extreme edge UI stickers)
    const sigW = 8;
    const sigH = 12;
    const sigCanvas = document.createElement('canvas');
    sigCanvas.width = sigW;
    sigCanvas.height = sigH;
    const sctx = sigCanvas.getContext('2d');
    if (!sctx) return { dataUrl, width, height, signature: [] };
    const sx = Math.floor(width * 0.08);
    const sy = Math.floor(height * 0.08);
    const sw = Math.max(1, Math.floor(width * 0.84));
    const sh = Math.max(1, Math.floor(height * 0.82));
    sctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, sigW, sigH);
    const px = sctx.getImageData(0, 0, sigW, sigH).data;
    const signature: number[] = [];
    for (let i = 0; i < px.length; i += 4) {
      // Weighted perceptual luma
      const y = Math.round(px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114);
      signature.push(y);
    }

    // Ultra-safe local check only for obviously covered lens or blank foam board filling center
    let obviouslyBlockedReason: string | undefined;
    if (signature.length === sigW * sigH) {
      const meanLuma = signature.reduce((s, v) => s + v, 0) / signature.length;
      let edgeSum = 0;
      let edgeCnt = 0;
      for (let r = 0; r < sigH; r += 1) {
        for (let c = 0; c < sigW; c += 1) {
          const cur = signature[r * sigW + c];
          if (c + 1 < sigW) {
            edgeSum += Math.abs(cur - signature[r * sigW + c + 1]);
            edgeCnt += 1;
          }
          if (r + 1 < sigH) {
            edgeSum += Math.abs(cur - signature[(r + 1) * sigW + c]);
            edgeCnt += 1;
          }
        }
      }
      const avgEdge = edgeCnt > 0 ? edgeSum / edgeCnt : 0;
      if (meanLuma < 20) {
        obviouslyBlockedReason = '画面过暗或镜头被遮挡';
      } else if (meanLuma > 225 && avgEdge < 6) {
        obviouslyBlockedReason = '大面积纯白泡沫板/强反光遮挡镜头';
      } else if (avgEdge < 4) {
        obviouslyBlockedReason = '画面过于平整（疑似纯色牌子/挡板遮挡）';
      }
    }

    return { dataUrl, width, height, signature, obviouslyBlockedReason };
  } catch {
    return null;
  }
}

async function loadImageBitmapFromUrl(
  url: string,
  fallbackFetcher?: (url: string) => Promise<string | null>,
): Promise<ImageBitmap | null> {
  if (!url) return null;
  try {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl !== null ? window.setTimeout(() => ctrl.abort(), 5_000) : null;
    try {
      const resp = await fetch(url, ctrl ? { signal: ctrl.signal } : undefined);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const blob = await resp.blob();
      return await createImageBitmap(blob);
    } finally {
      if (timer !== null) {
        window.clearTimeout(timer);
      }
    }
  } catch {
    if (!fallbackFetcher) return null;
    try {
      const dataUrl = await fallbackFetcher(url);
      if (!dataUrl) return null;
      const resp = await fetch(dataUrl);
      const blob = await resp.blob();
      return await createImageBitmap(blob);
    } catch {
      return null;
    }
  }
}

/**
 * 合成带大号编号标签的商品参考拼图（优先展示人工确认/历史实拍截图，无实拍图时使用官方主图）。
 */
export async function buildProductReferenceCollage(
  products: LiveConsoleProductItem[],
  refs: ProductVisualRef[],
  options?: {
    priorityLinkIndices?: number[];
    maxItems?: number;
    visualNotesByLink?: Record<number, string>;
    fallbackFetchDataUrl?: (url: string) => Promise<string | null>;
  },
): Promise<{
  dataUrl: string;
  includedLinkIndices: number[];
}> {
  const maxItems = Math.min(16, Math.max(1, options?.maxItems ?? 16));
  const bestRefByLink = new Map<number, ProductVisualRef>();
  for (const r of refs || []) {
    const prev = bestRefByLink.get(r.linkIndex);
    const rank = (x: ProductVisualRef) =>
      x.source === 'confirmed' ? 3 : x.source === 'manual' ? 2 : 1;
    if (
      !prev ||
      rank(r) > rank(prev) ||
      (rank(r) === rank(prev) && r.createdAt > prev.createdAt)
    ) {
      bestRefByLink.set(r.linkIndex, r);
    }
  }

  const prioritySet = new Set((options?.priorityLinkIndices || []).filter((n) => n > 0));
  const ordered = [...products]
    .sort((a, b) => {
      const pa = prioritySet.has(a.linkIndex) ? 2 : bestRefByLink.has(a.linkIndex) ? 1 : 0;
      const pb = prioritySet.has(b.linkIndex) ? 2 : bestRefByLink.has(b.linkIndex) ? 1 : 0;
      if (pa !== pb) return pb - pa;
      return a.linkIndex - b.linkIndex;
    })
    .slice(0, maxItems);

  const cols = ordered.length <= 4 ? Math.max(1, ordered.length) : ordered.length <= 9 ? 3 : 4;
  const rowsCount = Math.ceil(ordered.length / cols) || 1;
  const cellW = ordered.length <= 9 ? 300 : 260;
  const cellH = ordered.length <= 9 ? 334 : 292;
  const canvas = document.createElement('canvas');
  canvas.width = cols * cellW;
  canvas.height = rowsCount * cellH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { dataUrl: '', includedLinkIndices: [] };
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const includedLinkIndices: number[] = [];
  for (let i = 0; i < ordered.length; i += 1) {
    const prod = ordered[i];
    const ref = bestRefByLink.get(prod.linkIndex);
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = col * cellW;
    const y = row * cellH;

    const srcUrl = ref?.dataUrl || prod.thumbnailUrl || '';
    const bmp = await loadImageBitmapFromUrl(srcUrl, ref ? undefined : options?.fallbackFetchDataUrl);
    if (bmp) {
      ctx.drawImage(bmp, x + 4, y + 4, cellW - 8, cellW - 8);
      bmp.close?.();
    } else {
      ctx.fillStyle = '#e2e8f0';
      ctx.fillRect(x + 4, y + 4, cellW - 8, cellW - 8);
    }

    const isConfirmed = ref?.source === 'confirmed' || ref?.source === 'manual';
    ctx.fillStyle = isConfirmed ? 'rgba(217, 119, 6, 0.94)' : 'rgba(220, 38, 38, 0.92)';
    ctx.fillRect(x + 6, y + 6, isConfirmed ? 106 : 64, 28);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 17px sans-serif';
    ctx.fillText(
      isConfirmed ? `${prod.linkIndex}号★实拍` : ref ? `${prod.linkIndex}号实拍` : `${prod.linkIndex}号`,
      x + 12,
      y + 26,
    );

    ctx.strokeStyle = '#cbd5e1';
    ctx.strokeRect(x + 2, y + 2, cellW - 4, cellH - 4);
    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 12px sans-serif';
    const note = options?.visualNotesByLink?.[prod.linkIndex];
    ctx.fillText(
      note
        ? `${prod.linkIndex}号 ${note.slice(0, 14)}`
        : `${prod.linkIndex}号 ¥${prod.minPriceYuan} ${prod.title.slice(0, 11)}`,
      x + 7,
      y + cellW + 19,
    );
    includedLinkIndices.push(prod.linkIndex);
  }

  return {
    dataUrl: canvas.toDataURL('image/jpeg', 0.84),
    includedLinkIndices,
  };
}
