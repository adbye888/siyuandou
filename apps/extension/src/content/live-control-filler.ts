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

export const LIVE_CONTROL_MAX_CHARS = 50;

export interface FittedLiveControlReply {
  text: string;
  truncated: boolean;
  originalTotalLength: number;
}

/**
 * 抖音中控台评论输入框受 React 受控逻辑 50 字上限约束（超过会整次拒绝并回弹回 `@昵称*** `）。
 * 在保留原生 `@昵称*** ` 前缀的同时安全裁剪正文，确保不触发回弹且不截断双字节表情。
 */
export function fitLiveControlReplyText(
  existingValue: string,
  replyText: string,
  maxTotalChars = LIVE_CONTROL_MAX_CHARS,
): FittedLiveControlReply {
  const cleanedReply = String(replyText || '').replace(/\r?\n/g, ' ').trim();
  if (!cleanedReply) {
    return { text: '', truncated: false, originalTotalLength: 0 };
  }

  const mentionMatch = cleanedReply.startsWith('@')
    ? null
    : String(existingValue || '').match(/^(@[^\s@]+[\s\u00a0]+)/);
  const prefix = mentionMatch?.[1] || '';
  const body = cleanedReply;
  const originalTotalLength = prefix.length + body.length;

  if (originalTotalLength <= maxTotalChars) {
    return {
      text: `${prefix}${body}`,
      truncated: false,
      originalTotalLength,
    };
  }

  const avail = Math.max(1, maxTotalChars - prefix.length);
  let slice = body.slice(0, avail);
  if (slice.length > 0) {
    const tailCode = slice.charCodeAt(slice.length - 1);
    if (tailCode >= 0xd800 && tailCode <= 0xdbff) {
      slice = slice.slice(0, -1);
    }
  }

  const minCut = Math.floor(slice.length * 0.68);
  for (let i = slice.length - 1; i >= minCut; i -= 1) {
    const ch = slice[i];
    if (ch === '。' || ch === '！' || ch === '？' || ch === '~') {
      slice = slice.slice(0, i + 1);
      break;
    }
    if (ch === '，' || ch === '；' || ch === '、') {
      slice = slice.slice(0, i);
      break;
    }
  }

  slice = slice.replace(/[，、；,\s]+$/, '').trim();
  if (!slice) {
    slice = body.slice(0, Math.min(avail, body.length));
  }

  return {
    text: `${prefix}${slice}`,
    truncated: true,
    originalTotalLength,
  };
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
  const prevVal = ta.value;
  const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
  if (descriptor?.set) {
    descriptor.set.call(ta, nextValue);
  } else {
    ta.value = nextValue;
  }
  const tracker = (
    ta as HTMLTextAreaElement & { _valueTracker?: { setValue: (v: string) => void } }
  )._valueTracker;
  if (tracker && typeof tracker.setValue === 'function') {
    tracker.setValue(prevVal === nextValue ? '' : prevVal);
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

/**
 * 同步中控台输入框底部“发布后置顶”复选框状态（仅同步勾选状态，绝不点击发送）。
 */
export function setLiveControlPinAfterPublish(pin: boolean, doc: Document = document): boolean {
  const block = doc.querySelector('#input-comment-block-id');
  if (!block) return false;
  const checkboxes = [...block.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  const pinInput = checkboxes.find((cb) => {
    const labelText = (
      cb.closest('label')?.textContent ||
      cb.parentElement?.textContent ||
      ''
    ).trim();
    return labelText.includes('置顶');
  });
  if (!pinInput) return false;
  if (Boolean(pinInput.checked) !== Boolean(pin)) {
    const clickTarget = pinInput.closest('label') || pinInput;
    clickTarget.click();
  }
  return Boolean(pinInput.checked) === Boolean(pin);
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
    pinAfterPublish?: boolean;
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
  const baseValueForPrefix = options?.replyToComment ? finalTa.value : '';

  let chosen = fitLiveControlReplyText(baseValueForPrefix, cleanedReply, LIVE_CONTROL_MAX_CHARS);
  finalTa.focus();
  let ok = setReactTextareaValue(finalTa, chosen.text);

  if ((!ok || stripLeadingMentionPrefix(finalTa.value).length === 0) && chosen.text.length > 40) {
    for (const limit of [46, 42]) {
      chosen = fitLiveControlReplyText(baseValueForPrefix, cleanedReply, limit);
      ok = setReactTextareaValue(finalTa, chosen.text);
      if (ok && stripLeadingMentionPrefix(finalTa.value).length > 0) {
        break;
      }
    }
  }

  if (!ok || stripLeadingMentionPrefix(finalTa.value).length === 0) {
    return {
      ok: false,
      method: 'failed',
      message: '中控台输入框写入被页面拦截（可能超过字数上限），请精简后重试',
      textLength: chosen.text.length,
      targetClicked,
    };
  }

  if (options?.pinAfterPublish !== undefined) {
    setLiveControlPinAfterPublish(options.pinAfterPublish, document);
  }

  const caretPos = finalTa.value.length;
  finalTa.setSelectionRange(caretPos, caretPos);
  flashConsoleInputHighlight(finalTa);

  const trimNote = chosen.truncated
    ? `（已按抖音50字上限精简 ${chosen.originalTotalLength}→${chosen.text.length}字）`
    : '';
  let message = `已填入中控台输入框${trimNote}，请手动确认点击发送`;
  if (options?.replyToComment) {
    if (targetClicked) {
      message = options.targetAuthor
        ? `已点选回复「${options.targetAuthor}」并填入输入框${trimNote}，请手动确认发送`
        : `已点选该条评论并填入回复框${trimNote}，请手动确认发送`;
    } else {
      message = `原评论已滚出实时列表，已直接填入中控台输入框${trimNote}，请手动确认发送`;
    }
  }

  return {
    ok: true,
    method: 'textarea-react',
    message,
    textLength: chosen.text.length,
    targetClicked,
    repliedToAuthor: repliedToAuthor || undefined,
  };
}
