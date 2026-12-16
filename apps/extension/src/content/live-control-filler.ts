import type { FillResult } from '@douyin-assistant/shared';

export interface LiveControlTextareaMeta {
  id?: string;
  ancestorId?: string;
  placeholder?: string;
  className?: string;
}

/**
 * 校验目标 textarea 是否为直播互动回复框，严格排除主播提词看板输入框。
 */
export function isValidLiveControlTextareaMeta(meta: LiveControlTextareaMeta): boolean {
  const placeholder = String(meta.placeholder || '');
  const className = String(meta.className || '');
  const id = String(meta.id || '');
  const ancestorId = String(meta.ancestorId || '');

  if (placeholder.includes('主播看板') || className.includes('messageInput')) {
    return false;
  }
  if (ancestorId === 'input-comment-block-id' || id === 'input-comment-block-id') {
    return true;
  }
  return placeholder.includes('回复观众') || placeholder.includes('直接发评');
}

/**
 * 当中控台处于点选回复状态时，抖店会自动在 textarea 中填入 `@昵称*** ` 前缀。
 * 若待填话术本身未携带 `@`，保留原生 `@... ` 前缀再拼接话术。
 */
export function mergeReplyPrefixWithText(existingValue: string, replyText: string): string {
  const cleanedReply = replyText.replace(/\r?\n/g, ' ').trim();
  if (!cleanedReply) return '';
  if (cleanedReply.startsWith('@')) return cleanedReply;

  const mentionMatch = String(existingValue || '').match(/^(@[^\s@]+[\s\u00a0]+)/);
  if (mentionMatch?.[1]) {
    return `${mentionMatch[1]}${cleanedReply}`;
  }
  return cleanedReply;
}

export function stripLeadingMentionPrefix(rawValue: string): string {
  return String(rawValue || '')
    .replace(/^@[^\s@]+[\s\u00a0]*/, '')
    .trim();
}

export function findLiveControlTextarea(doc: Document = document): HTMLTextAreaElement | null {
  const blockTa = doc.querySelector<HTMLTextAreaElement>('#input-comment-block-id textarea');
  if (blockTa) return blockTa;

  const candidates = [...doc.querySelectorAll<HTMLTextAreaElement>('textarea')];
  return (
    candidates.find((ta) =>
      isValidLiveControlTextareaMeta({
        id: ta.id,
        ancestorId: ta.closest('[id]')?.id || '',
        placeholder: ta.placeholder,
        className: typeof ta.className === 'string' ? ta.className : '',
      }),
    ) || null
  );
}

function setReactTextareaValue(ta: HTMLTextAreaElement, nextValue: string): boolean {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
  if (descriptor?.set) {
    descriptor.set.call(ta, nextValue);
  } else {
    ta.value = nextValue;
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

function flashConsoleInputHighlight(ta: HTMLTextAreaElement): void {
  const container =
    ta.closest<HTMLElement>('#input-comment-block-id') ||
    ta.closest<HTMLElement>('[class*="inputSection-"]') ||
    ta.parentElement ||
    ta;
  const prevOutline = container.style.outline;
  const prevTransition = container.style.transition;
  container.style.transition = 'outline 0.2s ease';
  container.style.outline = '2px solid #22c55e';
  window.setTimeout(() => {
    container.style.outline = prevOutline;
    container.style.transition = prevTransition;
  }, 850);
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export function clearLiveControlReplyMode(doc: Document = document): boolean {
  const closeBtn = doc.querySelector<HTMLElement>(
    '#input-comment-block-id [class*="replyCommentClose-"], [class*="inputSection-"] [class*="replyCommentClose-"]',
  );
  if (!closeBtn) return false;
  closeBtn.click();
  return true;
}

export async function selectLiveControlCommentElement(
  itemEl: HTMLElement,
  doc: Document = document,
): Promise<{ ok: boolean; mentionPrefix: string; replyBannerText: string }> {
  try {
    itemEl.scrollIntoView({ block: 'nearest' });
  } catch {
    // ignore scroll errors in headless environments
  }

  const readReplyBanner = () =>
    (
      doc.querySelector<HTMLElement>(
        '#input-comment-block-id [class*="replyCommentText-"], [class*="replyCommentText-"]',
      )?.textContent || ''
    ).trim();

  const tryClick = async (target: HTMLElement | null): Promise<boolean> => {
    if (!target) return false;
    target.click();
    await sleepMs(120);
    const block = doc.querySelector('#input-comment-block-id');
    const hasReplyMode =
      Boolean(block && String(block.className || '').includes('replyMode-')) ||
      Boolean(readReplyBanner());
    return hasReplyMode;
  };

  // Production live control activates replyMode when clicking description or nickname
  const descEl = itemEl.querySelector<HTMLElement>('[class*="description-"]');
  let activated = await tryClick(descEl);

  if (!activated) {
    const nickEl = itemEl.querySelector<HTMLElement>('[class*="nickname-"]');
    activated = await tryClick(nickEl);
  }

  if (!activated) {
    itemEl.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    itemEl.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    await sleepMs(80);
    const iconBtn = itemEl.querySelector<HTMLElement>(
      '[class*="operationWrapper-"] [class*="iconWrapper-"]',
    );
    activated = await tryClick(iconBtn);
  }

  const ta = findLiveControlTextarea(doc);
  const currentVal = ta?.value || '';
  const mentionMatch = currentVal.match(/^(@[^\s@]+[\s\u00a0]+)/);
  const replyBannerText = readReplyBanner();

  if (ta) {
    ta.focus();
    const len = ta.value.length;
    ta.setSelectionRange(len, len);
  }

  return {
    ok: activated || Boolean(mentionMatch?.[1]) || Boolean(replyBannerText),
    mentionPrefix: mentionMatch?.[1] || '',
    replyBannerText,
  };
}

/**
 * 仅安全点选并填入中控台评论回复框（兼容有画面与无画面模式），聚焦后由运营手动确认发送。
 * 严禁自动按 Enter 或点击“发布”按钮。
 */
export async function fillLiveControlChatInput(
  rawText: string,
  options?: {
    onlyIfEmpty?: boolean;
    replyToComment?: boolean;
    targetElement?: HTMLElement | null;
    targetAuthor?: string;
    clearPreviousReply?: boolean;
  },
): Promise<FillResult> {
  const cleanedReply = rawText.replace(/\r?\n/g, ' ').trim();
  if (!cleanedReply) {
    return { ok: false, method: 'failed', message: '填入内容为空', textLength: 0 };
  }

  const ta = findLiveControlTextarea(document);
  if (!ta) {
    return {
      ok: false,
      method: 'failed',
      message: '未定位到中控台“回复观众或直接发评”输入框，请确认当前处于直播中控台页面',
      textLength: cleanedReply.length,
    };
  }

  if (options?.onlyIfEmpty && stripLeadingMentionPrefix(ta.value).length > 0) {
    return {
      ok: false,
      method: 'skipped-not-empty',
      message: '中控台回复框已有手动输入内容，已跳过自动预填',
      textLength: ta.value.length,
    };
  }

  let targetClicked = false;
  let repliedToAuthor = '';

  if (options?.replyToComment) {
    if (options.targetElement && options.targetElement.isConnected) {
      const sel = await selectLiveControlCommentElement(options.targetElement, document);
      targetClicked = sel.ok;
      repliedToAuthor = options.targetAuthor || sel.replyBannerText || '';
    }
  } else if (options?.clearPreviousReply) {
    clearLiveControlReplyMode(document);
    await sleepMs(60);
    setReactTextareaValue(ta, '');
  }

  const finalTa = findLiveControlTextarea(document) || ta;
  const finalValue = options?.replyToComment
    ? mergeReplyPrefixWithText(finalTa.value, cleanedReply)
    : cleanedReply;

  finalTa.focus();
  const ok = setReactTextareaValue(finalTa, finalValue);
  if (!ok) {
    return {
      ok: false,
      method: 'failed',
      message: '中控台输入框状态写入失败，请手动粘贴',
      textLength: finalValue.length,
      targetClicked,
    };
  }

  const caretPos = finalTa.value.length;
  finalTa.setSelectionRange(caretPos, caretPos);
  flashConsoleInputHighlight(finalTa);

  let message = '已填入中控台输入框，请手动确认点击发送';
  if (options?.replyToComment) {
    if (targetClicked) {
      message = options.targetAuthor
        ? `已点选回复「${options.targetAuthor}」并填入输入框，请手动确认发送`
        : '已点选该条评论并填入回复框，请手动确认发送';
    } else {
      message = '原评论已滚出实时列表，已直接填入中控台输入框，请手动确认发送';
    }
  }

  return {
    ok: true,
    method: 'textarea-react',
    message,
    textLength: finalValue.length,
    targetClicked,
    repliedToAuthor: repliedToAuthor || undefined,
  };
}
