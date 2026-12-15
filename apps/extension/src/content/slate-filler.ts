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
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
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

/**
 * 仅安全填入抖音直播间 Slate 富文本编辑框并聚焦光标。
 * 严禁任何自动点击发送按钮或模拟 Enter 发送行为，确保始终由人工确认后手动发出。
 */
export async function fillDouyinChatInput(
  rawText: string,
  options?: { onlyIfEmpty?: boolean; selectors?: SelectorConfig },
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
    return {
      ok: false,
      method: 'skipped-not-empty',
      message: '编辑框已有手动输入内容，已跳过预填避免覆盖',
      textLength: existingText.length,
    };
  }

  const succeed = (method: 'paste' | 'execCommand' | 'beforeinput'): FillResult => {
    collapseCaretToEnd(editor);
    flashContainerHighlight(editor, options?.selectors);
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
    if (verifyInserted(editor, text)) return succeed('paste');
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
    if (verifyInserted(editor, text)) return succeed('beforeinput');
  } catch {
    // next strategy
  }

  // Strategy 3: document.execCommand('insertText')
  try {
    await clearEditor(editor);
    selectAllInside(editor);
    document.execCommand('insertText', false, text);
    await nextFrame();
    if (verifyInserted(editor, text)) return succeed('execCommand');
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
    if (verifyInserted(editor, text)) return succeed('beforeinput');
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
