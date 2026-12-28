import { DEFAULT_DOUYIN_SELECTORS, type FillResult, type SelectorConfig } from '@douyin-assistant/shared';

function readEditorText(el: HTMLElement): string {
  return (el.textContent || '').replace(/\u200B/g, '').trim();
}

function findEditor(selectors?: SelectorConfig): HTMLElement | null {
  const sel = selectors?.editorSelector || DEFAULT_DOUYIN_SELECTORS.editorSelector;
  return (
    document.querySelector<HTMLElement>(sel) ||
    document.querySelector<HTMLElement>('[data-slate-editor="true"][contenteditable="true"]') ||
    document.querySelector<HTMLElement>('#chatInput [contenteditable="true"]')
  );
}

function selectAllInside(editor: HTMLElement): void {
  editor.focus();
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(editor);
  selection.removeAllRanges();
  selection.addRange(range);
}

function collapseCaretToEnd(editor: HTMLElement): void {
  editor.focus();
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}

function nextFrame(): Promise<void> {
  const schedule =
    typeof window !== 'undefined' && typeof window.setTimeout === 'function'
      ? window.setTimeout.bind(window)
      : globalThis.setTimeout;
  const cancel =
    typeof window !== 'undefined' && typeof window.clearTimeout === 'function'
      ? window.clearTimeout.bind(window)
      : globalThis.clearTimeout;
  if (document.hidden || typeof requestAnimationFrame !== 'function') {
    return new Promise((resolve) => schedule(resolve, 16));
  }
  return new Promise((resolve) => {
    let settled = false;
    let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      if (settled) return;
      settled = true;
      if (fallbackTimer !== undefined) {
        cancel(fallbackTimer);
      }
      resolve();
    };
    fallbackTimer = schedule(done, 50);
    requestAnimationFrame(done);
  });
}

async function clearEditor(editor: HTMLElement): Promise<void> {
  if (readEditorText(editor).length === 0) return;
  selectAllInside(editor);
  try {
    editor.dispatchEvent(
      new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        inputType: 'deleteContentBackward',
      }),
    );
  } catch {
    // ignore
  }
  document.execCommand('delete', false);
  await nextFrame();

  if (readEditorText(editor).length > 0) {
    selectAllInside(editor);
    document.execCommand('delete', false);
    await nextFrame();
  }
}

function verifyInserted(editor: HTMLElement, expected: string): boolean {
  const actual = readEditorText(editor);
  if (!actual) return false;
  if (actual === expected) return true;
  const head = expected.slice(0, Math.min(10, expected.length));
  return actual.includes(head) && actual.length <= expected.length + 4;
}

function flashContainerHighlight(editor: HTMLElement, selectors?: SelectorConfig): void {
  const containerSel =
    selectors?.chatInputContainerSelector || DEFAULT_DOUYIN_SELECTORS.chatInputContainerSelector;
  const container =
    editor.closest<HTMLElement>(containerSel) || editor.parentElement || editor;
  const prevOutline = container.style.outline;
  const prevTransition = container.style.transition;
  container.style.transition = 'outline 0.2s ease';
  container.style.outline = '2px solid #22c55e';
  window.setTimeout(() => {
    container.style.outline = prevOutline;
    container.style.transition = prevTransition;
  }, 900);
}

async function copyClipboardFallback(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function getElementClassText(el: Element): string {
  const attr = el.getAttribute?.('class');
  if (typeof attr === 'string') return attr;
  const raw = (el as { className?: unknown }).className;
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object' && 'baseVal' in raw) {
    return String((raw as { baseVal?: unknown }).baseVal || '');
  }
  return '';
}

function isElementVisible(el: Element): boolean {
  const htmlEl = el as HTMLElement;
  if (htmlEl.hidden) return false;
  if (htmlEl.style?.display === 'none' || htmlEl.style?.visibility === 'hidden') return false;
  return true;
}

function isSendButtonDisabled(btn: Element): boolean {
  if ((btn as HTMLButtonElement).disabled === true) return true;
  if (btn.hasAttribute('disabled')) return true;
  if (btn.getAttribute('aria-disabled') === 'true') return true;
  return /disable/i.test(getElementClassText(btn));
}

function triggerElementClick(btn: Element): void {
  const htmlBtn = btn as HTMLElement;
  if (typeof htmlBtn.click === 'function') {
    htmlBtn.click();
    return;
  }
  // SVGElement (e.g. Douyin's `<svg class="webcast-chatroom___send-btn">`) lacks `.click()`.
  // Dispatching a bubbling MouseEvent('click') triggers React 17/18 delegated onClick cleanly.
  let clientX = 0;
  let clientY = 0;
  try {
    if (typeof btn.getBoundingClientRect === 'function') {
      const rect = btn.getBoundingClientRect();
      clientX = Math.round(rect.left + rect.width / 2);
      clientY = Math.round(rect.top + rect.height / 2);
    }
  } catch {
    // ignore rect errors
  }
  try {
    const ev = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: typeof window !== 'undefined' ? window : undefined,
      clientX,
      clientY,
    });
    btn.dispatchEvent(ev);
    return;
  } catch {
    // fallback for minimal runtimes without MouseEvent constructor
  }
  try {
    btn.dispatchEvent(new Event('click', { bubbles: true, cancelable: true }));
  } catch {
    // ignore
  }
}

function getSearchContainers(editor: HTMLElement, selectors?: SelectorConfig): HTMLElement[] {
  const containers: HTMLElement[] = [];
  const pushUnique = (el: HTMLElement | null | undefined) => {
    if (!el || containers.includes(el)) return;
    if (el === document.body || el === document.documentElement) return;
    // Never widen into the chat message list wrapper
    if (el.querySelector('.webcast-chatroom___list')) return;
    containers.push(el);
  };

  const containerSel =
    selectors?.chatInputContainerSelector || DEFAULT_DOUYIN_SELECTORS.chatInputContainerSelector;
  pushUnique(editor.closest<HTMLElement>(containerSel));
  pushUnique(editor.closest<HTMLElement>('#chatInput'));
  pushUnique(editor.closest<HTMLElement>('.webcast-chatroom___input-container'));

  let cur: HTMLElement | null = editor.parentElement;
  for (let depth = 0; depth < 3 && cur; depth += 1) {
    if (cur.querySelectorAll('button, [role="button"]').length <= 6) {
      pushUnique(cur);
    }
    cur = cur.parentElement;
  }
  return containers;
}

const EXCLUDED_ICON_RE = /emoji|表情|clear|清空|gift|礼物|like|点赞|share|分享|close|关闭/i;

/**
 * 在抖音直播间聊天输入容器内识别发送按钮（严格限定在输入区容器内，避免误点礼物/点赞等按钮）。
 */
export function findDouyinSendButton(
  editor: HTMLElement,
  selectors?: SelectorConfig,
): Element | null {
  const containers = getSearchContainers(editor, selectors);
  const configuredSel =
    selectors?.sendButtonSelector || DEFAULT_DOUYIN_SELECTORS.sendButtonSelector || '';
  const explicitSelectors = [
    configuredSel,
    '.webcast-chatroom___send-btn',
    '[data-e2e="live-chat-send"]',
    '[data-e2e="live-chatting-send-btn"]',
    '[data-e2e*="send" i]',
    '.webcast-chatroom___enter',
    'button[aria-label*="发送"], [role="button"][aria-label*="发送"], button[title*="发送"], [role="button"][title*="发送"]',
  ].filter((s) => s.trim().length > 0);

  for (const container of containers) {
    for (const sel of explicitSelectors) {
      try {
        const candidates = [...container.querySelectorAll<Element>(sel)].filter(
          (el) => el !== editor && !el.contains(editor) && isElementVisible(el),
        );
        if (candidates.length > 0) {
          return candidates[candidates.length - 1] ?? null;
        }
      } catch {
        // ignore invalid selector from user override
      }
    }

    const textButtons = [
      ...container.querySelectorAll<HTMLElement>('button, [role="button"], span, div'),
    ].filter((el) => {
      if (el === editor || el.contains(editor) || !isElementVisible(el)) return false;
      if (el.children.length > 1) return false;
      const txt = (el.textContent || '').trim();
      return txt === '发送';
    });
    if (textButtons.length > 0) {
      const semantic = textButtons.find(
        (el) => el.tagName === 'BUTTON' || el.getAttribute('role') === 'button',
      );
      return semantic ?? textButtons[textButtons.length - 1] ?? null;
    }

    // Fallback for Douyin icon-only send button (arrow-up button after emoji button inside input bar),
    // including direct <svg> or hashed CSS-module <div>/<span> wrappers containing an <svg>.
    const rawIconCandidates = [
      ...container.querySelectorAll<Element>(
        'button, [role="button"], [class*="send" i], div, span, svg',
      ),
    ].filter((el) => {
      if (el === editor || el.contains(editor) || !isElementVisible(el)) return false;
      const isSvg = el.tagName.toLowerCase() === 'svg';
      if (!isSvg && el.children.length > 2) return false;
      if (!isSvg && !el.querySelector('svg')) return false;
      const meta = [
        el.getAttribute('aria-label') || '',
        el.getAttribute('title') || '',
        getElementClassText(el),
        el.parentElement ? getElementClassText(el.parentElement) : '',
      ].join(' ');
      if (EXCLUDED_ICON_RE.test(meta)) return false;
      if (!isSvg) {
        const svgCount = el.querySelectorAll('svg').length;
        if (svgCount > 1) return false;
      }
      return true;
    });
    if (rawIconCandidates.length > 0) {
      const semantic = rawIconCandidates.filter(
        (el) => el.tagName === 'BUTTON' || el.getAttribute('role') === 'button',
      );
      const pickedList = semantic.length > 0 ? semantic : rawIconCandidates;
      const candidate = pickedList[pickedList.length - 1] ?? null;
      if (candidate) {
        return candidate.closest('button, [role="button"]') || candidate;
      }
    }
  }

  return null;
}

function dispatchEnterSend(editor: HTMLElement): void {
  collapseCaretToEnd(editor);
  const init: KeyboardEventInit = {
    key: 'Enter',
    code: 'Enter',
    keyCode: 13,
    which: 13,
    bubbles: true,
    cancelable: true,
    composed: true,
    shiftKey: false,
  };
  for (const type of ['keydown', 'keypress', 'keyup'] as const) {
    try {
      editor.dispatchEvent(new KeyboardEvent(type, init));
    } catch {
      // ignore if KeyboardEvent constructor differs in test runtime
    }
  }
}

export async function sendPrefilledDouyinChat(
  rawExpectedText: string,
  selectors?: SelectorConfig,
): Promise<{ ok: boolean; sent: boolean; message: string }> {
  const expectedText = rawExpectedText.replace(/\r?\n/g, ' ').trim();
  if (!expectedText) {
    return { ok: false, sent: false, message: '待发送内容为空' };
  }

  const editor = findEditor(selectors);
  if (!editor) {
    return { ok: false, sent: false, message: '未定位到直播间评论编辑框，已取消自动发送' };
  }

  // Poll briefly so Slate/React commits editor state and enables the send button
  let btn: Element | null = null;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    if (!verifyInserted(editor, expectedText)) {
      return {
        ok: true,
        sent: false,
        message: '输入框内容已变化，已取消自动发送避免误发',
      };
    }
    const candidate = findDouyinSendButton(editor, selectors);
    if (candidate && !isSendButtonDisabled(candidate)) {
      btn = candidate;
      break;
    }
    if (attempt < 5) {
      await sleepMs(60);
    }
  }

  if (!verifyInserted(editor, expectedText)) {
    return {
      ok: true,
      sent: false,
      message: '输入框内容已变化，已取消自动发送避免误发',
    };
  }

  if (btn) {
    triggerElementClick(btn);
    await sleepMs(220);
    if (readEditorText(editor).length === 0) {
      return {
        ok: true,
        sent: true,
        message: '已自动预填并识别发送按钮发出',
      };
    }
  }

  // Fallback: dispatch synthetic Enter on Slate editor (only if text still matches)
  if (!verifyInserted(editor, expectedText)) {
    return {
      ok: true,
      sent: false,
      message: '输入框内容已变化，已取消回车发送避免误发',
    };
  }
  dispatchEnterSend(editor);
  await sleepMs(200);

  if (readEditorText(editor).length === 0) {
    return {
      ok: true,
      sent: true,
      message: btn
        ? '按钮未清空输入框，已自动回退模拟回车发送成功'
        : '未命中显式发送按钮，已自动模拟回车发送成功',
    };
  }

  return {
    ok: true,
    sent: false,
    message: btn
      ? '已尝试点击发送按钮与回车，但输入框仍未清空，请确认是否受频控限制'
      : '未识别到发送按钮且模拟回车未发出，请手动发送',
  };
}

async function tryAutoSendAfterFill(
  editor: HTMLElement,
  expectedText: string,
  method: 'paste' | 'execCommand' | 'beforeinput',
  selectors?: SelectorConfig,
): Promise<FillResult> {
  void editor;
  const sendRes = await sendPrefilledDouyinChat(expectedText, selectors);
  return {
    ok: true,
    method,
    autoSent: sendRes.sent,
    message: sendRes.message,
    textLength: expectedText.length,
  };
}

/**
 * 安全填入抖音直播间 Slate 富文本编辑框并聚焦光标。
 * 默认绝不自动发送；仅在用户显式勾选 `autoSend` 且 `onlyIfEmpty` 为真、写入校验通过时，
 * 才会在聊天输入容器内识别可用的发送按钮并点击一次。
 */
export async function fillDouyinChatInput(
  rawText: string,
  options?: { onlyIfEmpty?: boolean; autoSend?: boolean; selectors?: SelectorConfig },
): Promise<FillResult> {
  const text = rawText.replace(/\r?\n/g, ' ').trim();
  if (!text) {
    return { ok: false, method: 'failed', message: '填入内容为空', textLength: 0 };
  }

  const editor = findEditor(options?.selectors);
  if (!editor) {
    const copied = await copyClipboardFallback(text);
    return {
      ok: copied,
      method: copied ? 'clipboard-fallback' : 'failed',
      message: copied
        ? '未定位到直播间评论编辑框，已自动复制到剪贴板，请点击评论框按 ⌘V 粘贴'
        : '未定位到直播间评论编辑框，请确认当前处于直播间页面',
      textLength: text.length,
    };
  }

  const existingText = readEditorText(editor);
  if (options?.onlyIfEmpty && existingText.length > 0) {
    if (existingText === text) {
      collapseCaretToEnd(editor);
      flashContainerHighlight(editor, options?.selectors);
      if (options?.autoSend) {
        return tryAutoSendAfterFill(editor, text, 'paste', options.selectors);
      }
      return {
        ok: true,
        method: 'paste',
        message: '编辑框已有相同待发内容，已直接衔接发送校验',
        textLength: text.length,
      };
    }
    return {
      ok: false,
      method: 'skipped-not-empty',
      message: '编辑框已有手动输入内容，已跳过预填避免覆盖',
      textLength: existingText.length,
    };
  }

  const succeed = async (method: 'paste' | 'execCommand' | 'beforeinput'): Promise<FillResult> => {
    collapseCaretToEnd(editor);
    flashContainerHighlight(editor, options?.selectors);
    if (options?.onlyIfEmpty && options?.autoSend) {
      return tryAutoSendAfterFill(editor, text, method, options.selectors);
    }
    return {
      ok: true,
      method,
      message: '已安全填入直播间编辑框，请核对后手动按回车发送',
      textLength: text.length,
    };
  };

  // Strategy 1: Synthetic Paste Event
  try {
    await clearEditor(editor);
    selectAllInside(editor);
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    editor.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }),
    );
    await nextFrame();
    if (verifyInserted(editor, text)) return await succeed('paste');
  } catch {
    // next strategy
  }

  // Strategy 2: beforeinput insertFromPaste
  try {
    await clearEditor(editor);
    selectAllInside(editor);
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    editor.dispatchEvent(
      new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertFromPaste',
        dataTransfer: dt,
      }),
    );
    await nextFrame();
    if (verifyInserted(editor, text)) return await succeed('beforeinput');
  } catch {
    // next strategy
  }

  // Strategy 3: document.execCommand('insertText')
  try {
    await clearEditor(editor);
    selectAllInside(editor);
    document.execCommand('insertText', false, text);
    await nextFrame();
    if (verifyInserted(editor, text)) return await succeed('execCommand');
  } catch {
    // next strategy
  }

  // Strategy 4: InputEvent('beforeinput', insertText)
  try {
    await clearEditor(editor);
    selectAllInside(editor);
    editor.dispatchEvent(
      new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertText',
        data: text,
      }),
    );
    await nextFrame();
    if (verifyInserted(editor, text)) return await succeed('beforeinput');
  } catch {
    // clipboard fallback
  }

  const copied = await copyClipboardFallback(text);
  return {
    ok: copied,
    method: copied ? 'clipboard-fallback' : 'failed',
    message: copied
      ? '编辑器写入未触发状态更新，已复制到剪贴板，请直接 ⌘V 粘贴发送'
      : '填入失败且剪贴板不可用，请手动复制文本',
    textLength: text.length,
  };
}
