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
  const descriptor =
    typeof HTMLTextAreaElement !== 'undefined'
      ? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')
      : undefined;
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
  options?: {
    sleep?: (ms: number) => Promise<void>;
    focusInput?: boolean;
  },
): Promise<{ ok: boolean; mentionPrefix: string; replyBannerText: string }> {
  const sleep = options?.sleep ?? defaultSleepMs;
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
    await sleep(120);
    const block = doc.querySelector('#input-comment-block-id');
    const hasReplyMode =
      Boolean(block && getElementClassName(block).includes('replyMode-')) ||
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
    dispatchHoverEvent(itemEl, 'mouseenter');
    dispatchHoverEvent(itemEl, 'mouseover');
    await sleep(80);
    const iconBtn = itemEl.querySelector<HTMLElement>(
      '[class*="operationWrapper-"] [class*="iconWrapper-"]',
    );
    activated = await tryClick(iconBtn);
  }

  const ta = findLiveControlTextarea(doc);
  const currentVal = ta?.value || '';
  const mentionMatch = currentVal.match(/^(@[^\s@]+[\s\u00a0]+)/);
  const replyBannerText = readReplyBanner();

  if (ta && options?.focusInput !== false) {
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

  const lockOwner = `manual_fill:${++commentBoxLockSeq}`;
  if (!tryAcquireCommentBoxLock(lockOwner)) {
    return {
      ok: false,
      method: 'skipped-not-empty',
      message: '自动化发评正在使用输入框，请稍候重试',
      textLength: 0,
    };
  }

  try {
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
  } finally {
    releaseCommentBoxLock(lockOwner);
  }
}

export const HUMAN_INPUT_IDLE_WINDOW_MS = 4000;

let lastHumanCommentActivityAt = 0;

/**
 * 读取最近一次真实人工输入时间戳。
 */
export function getLastHumanCommentActivityAt(): number {
  return lastHumanCommentActivityAt;
}

/**
 * 记录中控台评论输入框最近一次真实人工输入时间戳（传 0 可重置）。
 */
export function recordHumanCommentInputActivity(ts: number = Date.now()): void {
  lastHumanCommentActivityAt = typeof ts === 'number' && Number.isFinite(ts) ? ts : Date.now();
}

let commentBoxWriteLockOwner: string | null = null;
let commentBoxLockSeq = 0;

export function isLiveControlCommentBoxBusy(): boolean {
  return commentBoxWriteLockOwner !== null;
}

export function tryAcquireCommentBoxLock(owner: string): boolean {
  if (!owner || commentBoxWriteLockOwner !== null) return false;
  commentBoxWriteLockOwner = owner;
  return true;
}

export function releaseCommentBoxLock(owner: string): void {
  if (commentBoxWriteLockOwner === owner) {
    commentBoxWriteLockOwner = null;
  }
}

export function resetCommentBoxLockForTest(): void {
  commentBoxWriteLockOwner = null;
}

function isEventInsideCommentBlock(ev: Event, doc: Document): boolean {
  const target = ev.target as (Node & { closest?: (sel: string) => Element | null }) | null;
  if (!target) return false;
  if (typeof target.closest === 'function' && target.closest('#input-comment-block-id')) {
    return true;
  }
  const block = doc.querySelector('#input-comment-block-id');
  return Boolean(block && typeof block.contains === 'function' && block.contains(target));
}

/**
 * 监听中控台评论区内的真实人工键盘/输入/中文组词事件，用于自动发评避让。
 */
export function installLiveControlHumanInputTracker(doc: Document = document): () => void {
  const onHumanEvent = (ev: Event) => {
    if (!ev.isTrusted) return;
    if (!isEventInsideCommentBlock(ev, doc)) return;
    recordHumanCommentInputActivity(Date.now());
  };

  const eventTypes = ['keydown', 'input', 'compositionstart'] as const;
  for (const type of eventTypes) {
    doc.addEventListener(type, onHumanEvent, true);
  }
  return () => {
    for (const type of eventTypes) {
      doc.removeEventListener(type, onHumanEvent, true);
    }
  };
}

function getElementClassName(el: Element | null): string {
  if (!el) return '';
  if (typeof el.className === 'string' && el.className) return el.className;
  if (typeof el.getAttribute === 'function') return el.getAttribute('class') || '';
  return '';
}

const HUMAN_BUSY_MESSAGES: Record<string, string> = {
  textarea_focused: '检测到操作员正在聚焦评论输入框，已避让延迟重试',
  textarea_non_empty: '检测到评论输入框已有人工草稿内容，已避让延迟重试',
  reply_mode: '检测到中控台正处于 @回复 观众模式，已避让延迟重试',
  recent_human_input: '检测到 4 秒内有人工输入活动，已避让延迟重试',
};

/**
 * 判断操作员当前是否正在中控台手动输入或回复买家，命中任一条件即避让。
 */
export function isHumanEditingLiveControlComment(
  doc: Document = document,
  now: number = Date.now(),
  idleWindowMs = HUMAN_INPUT_IDLE_WINDOW_MS,
): { busy: boolean; reason?: string } {
  const ta = findLiveControlTextarea(doc);
  if (ta && doc.activeElement === ta) {
    return { busy: true, reason: 'textarea_focused' };
  }
  if (ta && String(ta.value || '').trim().length > 0) {
    return { busy: true, reason: 'textarea_non_empty' };
  }

  const block = doc.querySelector('#input-comment-block-id');
  const replyBanner = (
    block?.querySelector('[class*="replyCommentText-"]')?.textContent ||
    doc.querySelector('[class*="replyCommentText-"]')?.textContent ||
    ''
  ).trim();
  if (getElementClassName(block).includes('replyMode-') || replyBanner.length > 0) {
    return { busy: true, reason: 'reply_mode' };
  }

  const elapsed = now - lastHumanCommentActivityAt;
  if (lastHumanCommentActivityAt > 0 && elapsed >= 0 && elapsed < idleWindowMs) {
    return { busy: true, reason: 'recent_human_input' };
  }

  return { busy: false };
}

function defaultSleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}

function dispatchHoverEvent(el: Element, type: 'mouseenter' | 'mouseover'): void {
  let ev: Event;
  try {
    ev =
      typeof MouseEvent === 'function'
        ? new MouseEvent(type, { bubbles: true })
        : new Event(type, { bubbles: true });
  } catch {
    ev = new Event(type, { bubbles: true });
  }
  el.dispatchEvent(ev);
}

function dispatchEnterKey(ta: HTMLTextAreaElement): void {
  const keyProps = {
    key: 'Enter',
    code: 'Enter',
    keyCode: 13,
    which: 13,
  };
  const eventInit = { bubbles: true, cancelable: true };
  let ev: Event;
  try {
    ev =
      typeof KeyboardEvent === 'function'
        ? new KeyboardEvent('keydown', { ...keyProps, ...eventInit })
        : Object.assign(new Event('keydown', eventInit), keyProps);
  } catch {
    ev = Object.assign(new Event('keydown', eventInit), keyProps);
  }
  ta.dispatchEvent(ev);
}

function isOwnAnchorCommentRow(row: Element): boolean {
  const tags = [...row.querySelectorAll('[class*="tag-"], [class*="tagItem-"]')];
  const tagTexts = tags
    .map((t) => (t.textContent || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim())
    .filter(Boolean);

  if (tagTexts.some((t) => t === '主播' || t === '自动回复')) {
    return true;
  }
  if (tagTexts.length > 0) {
    return false;
  }

  const nickEl = row.querySelector('[class*="nickname-"]');
  const nickText = (nickEl?.textContent || '').replace(/[:：\s]+$/g, '').trim();
  return nickText === '我' || nickText === '主播' || nickText.endsWith('主播');
}

function findRowPinButton(row: Element): HTMLElement | null {
  const candidates = [
    ...row.querySelectorAll<HTMLElement>(
      'button, [role="button"], [class*="operationWrapper-"] [class*="iconWrapper-"], [title*="置顶"], [aria-label*="置顶"]',
    ),
  ];
  for (const el of candidates) {
    const text = (el.textContent || '').replace(/\s+/g, '').trim();
    const title = (el.getAttribute('title') || '').trim();
    const aria = (el.getAttribute('aria-label') || '').trim();
    if (text.includes('取消置顶') || title.includes('取消置顶') || aria.includes('取消置顶')) {
      continue;
    }
    if (text === '置顶' || title.includes('置顶') || aria.includes('置顶')) {
      return el;
    }
  }
  return null;
}

export interface PinLatestOwnCommentOptions {
  hoverDelayMs?: number;
  pollTimeoutMs?: number;
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * 兜底置顶：在评论列表中匹配最新一条主播/自身发出的目标评论，悬停后点击其“置顶”按钮。
 */
export async function pinLatestOwnCommentInDom(
  expectedText: string,
  doc: Document = document,
  options?: PinLatestOwnCommentOptions,
): Promise<boolean> {
  const normExpected = String(expectedText || '').replace(/\s+/g, ' ').trim();
  if (!normExpected) return false;

  const sleep = options?.sleep ?? defaultSleepMs;
  const hoverDelayMs = options?.hoverDelayMs ?? 80;
  const pollTimeoutMs = options?.pollTimeoutMs ?? 1500;
  const pollIntervalMs = Math.max(1, options?.pollIntervalMs ?? 150);

  const tryPinOnce = async (): Promise<boolean> => {
    const container =
      doc.querySelector('[class*="commentList-"]') ||
      doc.querySelector('[class*="commentListViewport-"]');
    if (!container) return false;

    const rows = [...container.querySelectorAll<HTMLElement>('[class*="commentItem-"]')];
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const row = rows[i];
      if (!isOwnAnchorCommentRow(row)) continue;
      const descText = (
        row.querySelector('[class*="description-"]')?.textContent ||
        row.textContent ||
        ''
      )
        .replace(/\s+/g, ' ')
        .trim();
      if (!descText.includes(normExpected)) continue;

      dispatchHoverEvent(row, 'mouseenter');
      dispatchHoverEvent(row, 'mouseover');
      if (hoverDelayMs > 0) {
        await sleep(hoverDelayMs);
      }

      const pinBtn = findRowPinButton(row);
      if (pinBtn) {
        pinBtn.click();
        return true;
      }
    }
    return false;
  };

  if (await tryPinOnce()) return true;

  const startMs = Date.now();
  let elapsed = 0;
  while (Math.max(elapsed, Date.now() - startMs) < pollTimeoutMs) {
    await sleep(pollIntervalMs);
    elapsed += pollIntervalMs;
    if (await tryPinOnce()) return true;
  }
  return false;
}

export interface PublishLiveControlCommentOptions {
  pinAfterPublish?: boolean;
  deferIfHumanActive?: boolean;
  doc?: Document;
  now?: number;
  idleWindowMs?: number;
  clearTimeoutMs?: number;
  clearPollMs?: number;
  enterFallbackMs?: number;
  hoverDelayMs?: number;
  pinPollTimeoutMs?: number;
  pinPollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface PublishLiveControlCommentResult {
  ok: boolean;
  deferred?: boolean;
  pinned?: boolean;
  reason?: string;
  message: string;
}

/**
 * 商家中控台显式自动发评函数（与人工确认填词 `fillLiveControlChatInput` 严格隔离）。
 * 执行顺序：人工避让校验 → 50 字适配写入 → 显式设置“发布后置顶”状态 → 点击发布/回车兜底 → 校验清空 → 悬停置顶兜底。
 */
export async function publishLiveControlComment(
  rawText: string,
  options?: PublishLiveControlCommentOptions,
): Promise<PublishLiveControlCommentResult> {
  const doc = options?.doc ?? document;
  const cleanedReply = String(rawText || '').replace(/\r?\n/g, ' ').trim();
  if (!cleanedReply) {
    return { ok: false, reason: 'empty_text', message: '发送内容为空' };
  }

  const lockOwner = `comment:${++commentBoxLockSeq}`;
  if (!tryAcquireCommentBoxLock(lockOwner)) {
    return {
      ok: false,
      deferred: true,
      reason: 'bot_send_in_progress',
      message: '其他自动化发评任务正在使用输入框，已避让延迟重试',
    };
  }

  let ta: HTMLTextAreaElement | null = null;
  let wasFocusedBefore = false;
  let baselineHumanActivityAt = getLastHumanCommentActivityAt();
  let humanFocusedMidRun = false;

  try {
    if (options?.deferIfHumanActive !== false) {
      const guard = isHumanEditingLiveControlComment(
        doc,
        options?.now ?? Date.now(),
        options?.idleWindowMs ?? HUMAN_INPUT_IDLE_WINDOW_MS,
      );
      if (guard.busy) {
        return {
          ok: false,
          deferred: true,
          reason: 'human_active',
          message:
            (guard.reason && HUMAN_BUSY_MESSAGES[guard.reason]) ||
            '检测到人工操作中，已避让延迟重试',
        };
      }
    }

    ta = findLiveControlTextarea(doc);
    if (!ta) {
      return {
        ok: false,
        reason: 'textarea_not_found',
        message: '未定位到中控台“回复观众或直接发评”输入框',
      };
    }

    wasFocusedBefore = doc.activeElement === ta;
    baselineHumanActivityAt = getLastHumanCommentActivityAt();
    const attemptedTexts = new Set<string>();
    const clearBotTextIfUntouched = () => {
      const current = findLiveControlTextarea(doc) || ta!;
      if (doc.activeElement === current) {
        humanFocusedMidRun = true;
        return;
      }
      if (!current.value || !attemptedTexts.has(current.value)) return;
      if (getLastHumanCommentActivityAt() !== baselineHumanActivityAt) return;
      const checkNow = options?.now ?? Date.now();
      const elapsedSinceHuman = checkNow - getLastHumanCommentActivityAt();
      if (
        getLastHumanCommentActivityAt() > 0 &&
        elapsedSinceHuman >= 0 &&
        elapsedSinceHuman < (options?.idleWindowMs ?? HUMAN_INPUT_IDLE_WINDOW_MS)
      ) {
        return;
      }
      setReactTextareaValue(current, '');
    };

    let chosen = fitLiveControlReplyText('', cleanedReply, LIVE_CONTROL_MAX_CHARS);
    if (!chosen.text) {
      return { ok: false, reason: 'empty_text', message: '适配后发送内容为空' };
    }

    attemptedTexts.add(chosen.text);
    let writeOk = setReactTextareaValue(ta, chosen.text);
    if ((!writeOk || stripLeadingMentionPrefix(ta.value).length === 0) && chosen.text.length > 40) {
      for (const limit of [46, 42]) {
        chosen = fitLiveControlReplyText('', cleanedReply, limit);
        attemptedTexts.add(chosen.text);
        writeOk = setReactTextareaValue(ta, chosen.text);
        if (writeOk && stripLeadingMentionPrefix(ta.value).length > 0) break;
      }
    }
    if (!writeOk || stripLeadingMentionPrefix(ta.value).length === 0) {
      clearBotTextIfUntouched();
      return {
        ok: false,
        reason: 'write_failed',
        message: '中控台输入框写入被页面拦截（可能超过字数上限）',
      };
    }

    const wantPin = Boolean(options?.pinAfterPublish);
    const pinCheckboxMatched = setLiveControlPinAfterPublish(wantPin, doc);

    const findEnabledPublishButton = (): HTMLElement | null => {
      const suffixCandidates = [
        ...doc.querySelectorAll<HTMLElement>('#input-comment-block-id [class*="inputSuffix-"]'),
      ];
      return (
        suffixCandidates.find((el) => {
          const label = (el.textContent || '').replace(/\s+/g, '').trim();
          return label === '发布' && !getElementClassName(el).includes('isDisabled-');
        }) || null
      );
    };

    let clickedPublish = false;
    let clickedPublishAtElapsed = 0;
    let enterDispatched = false;
    const initialPublishBtn = findEnabledPublishButton();
    if (initialPublishBtn) {
      initialPublishBtn.click();
      clickedPublish = true;
    }

    const isCleared = () => {
      const current = findLiveControlTextarea(doc) || ta!;
      return String(current.value || '').trim().length === 0;
    };

    let cleared = isCleared();
    if (!cleared) {
      const sleep = options?.sleep ?? defaultSleepMs;
      const clearTimeoutMs = options?.clearTimeoutMs ?? 1500;
      const clearPollMs = Math.max(1, options?.clearPollMs ?? 100);
      const enterFallbackMs = options?.enterFallbackMs ?? 400;
      const startMs = Date.now();
      let elapsed = 0;

      while (Math.max(elapsed, Date.now() - startMs) < clearTimeoutMs) {
        await sleep(clearPollMs);
        elapsed += clearPollMs;
        if (isCleared()) {
          cleared = true;
          break;
        }

        const totalElapsed = Math.max(elapsed, Date.now() - startMs);
        if (!clickedPublish && !enterDispatched) {
          const retryBtn = findEnabledPublishButton();
          if (retryBtn) {
            retryBtn.click();
            clickedPublish = true;
            clickedPublishAtElapsed = totalElapsed;
            if (isCleared()) {
              cleared = true;
              break;
            }
            continue;
          }
          if (totalElapsed >= enterFallbackMs) {
            dispatchEnterKey(findLiveControlTextarea(doc) || ta);
            enterDispatched = true;
            if (isCleared()) {
              cleared = true;
              break;
            }
          }
        } else if (
          clickedPublish &&
          !enterDispatched &&
          totalElapsed - clickedPublishAtElapsed >= enterFallbackMs
        ) {
          dispatchEnterKey(findLiveControlTextarea(doc) || ta);
          enterDispatched = true;
          if (isCleared()) {
            cleared = true;
            break;
          }
        }
      }
      if (!cleared && isCleared()) {
        cleared = true;
      }
    }

    if (!cleared) {
      clearBotTextIfUntouched();
      if (wantPin) {
        setLiveControlPinAfterPublish(false, doc);
      }
      return {
        ok: false,
        reason: 'send_not_confirmed',
        message: '点击发布后输入框未清空，未确认发送成功',
      };
    }

    let pinned = wantPin && pinCheckboxMatched;
    if (wantPin && !pinCheckboxMatched) {
      pinned = await pinLatestOwnCommentInDom(chosen.text, doc, {
        hoverDelayMs: options?.hoverDelayMs,
        pollTimeoutMs: options?.pinPollTimeoutMs,
        pollIntervalMs: options?.pinPollIntervalMs,
        sleep: options?.sleep,
      });
    }

    if (wantPin && !pinned) {
      return {
        ok: true,
        pinned: false,
        message: '评论已发布，但未定位到置顶入口',
      };
    }

    return {
      ok: true,
      pinned,
      message: pinned ? '评论已发布并置顶' : '评论已发布',
    };
  } finally {
    if (
      ta &&
      !wasFocusedBefore &&
      !humanFocusedMidRun &&
      getLastHumanCommentActivityAt() === baselineHumanActivityAt
    ) {
      const curTa = findLiveControlTextarea(doc) || ta;
      if (curTa && doc.activeElement === curTa && typeof curTa.blur === 'function') {
        curTa.blur();
      }
    }
    releaseCommentBoxLock(lockOwner);
  }
}

export interface PublishLiveControlAiReplyOptions {
  replyToComment?: boolean;
  targetElement?: HTMLElement | null;
  targetAuthor?: string;
  deferIfHumanActive?: boolean;
  doc?: Document;
  now?: number;
  idleWindowMs?: number;
  clearTimeoutMs?: number;
  clearPollMs?: number;
  enterFallbackMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface PublishLiveControlAiReplyResult {
  ok: boolean;
  sent?: boolean;
  deferred?: boolean;
  targetClicked?: boolean;
  textLength?: number;
  reason?: string;
  message: string;
}

/**
 * 商家中控台 AI 自动回复自动填入并发送函数（管理员授权 + 操作员显式开启后才调用）。
 * 支持 @买家 回复模式、50 字前缀保留裁剪、强制取消“发布后置顶”、人工避让与失败清理。
 */
export async function publishLiveControlAiReply(
  rawText: string,
  options?: PublishLiveControlAiReplyOptions,
): Promise<PublishLiveControlAiReplyResult> {
  const doc = options?.doc ?? document;
  const sleep = options?.sleep ?? defaultSleepMs;
  const cleanedReply = String(rawText || '').replace(/\r?\n/g, ' ').trim();
  if (!cleanedReply) {
    return { ok: false, reason: 'empty_text', message: '发送内容为空' };
  }

  const lockOwner = `ai_reply:${++commentBoxLockSeq}`;
  if (!tryAcquireCommentBoxLock(lockOwner)) {
    return {
      ok: false,
      deferred: true,
      reason: 'bot_send_in_progress',
      message: '其他自动化发评任务正在使用输入框，已避让延迟重试',
    };
  }

  let ta: HTMLTextAreaElement | null = null;
  let wasFocusedBefore = false;
  let baselineHumanActivityAt = getLastHumanCommentActivityAt();
  let humanIntervenedOnFailure = false;

  try {
    if (options?.deferIfHumanActive !== false) {
      const guard = isHumanEditingLiveControlComment(
        doc,
        options?.now ?? Date.now(),
        options?.idleWindowMs ?? HUMAN_INPUT_IDLE_WINDOW_MS,
      );
      if (guard.busy) {
        return {
          ok: false,
          deferred: true,
          reason: 'human_active',
          message:
            (guard.reason && HUMAN_BUSY_MESSAGES[guard.reason]) ||
            '检测到人工操作中，已避让延迟重试',
        };
      }
    }

    ta = findLiveControlTextarea(doc);
    if (!ta) {
      return {
        ok: false,
        reason: 'textarea_not_found',
        message: '未定位到中控台“回复观众或直接发评”输入框',
      };
    }

    wasFocusedBefore = doc.activeElement === ta;
    baselineHumanActivityAt = getLastHumanCommentActivityAt();
    let targetClicked = false;
    if (options?.replyToComment && options.targetElement && options.targetElement.isConnected) {
      const sel = await selectLiveControlCommentElement(options.targetElement, doc, {
        sleep,
        focusInput: false,
      });
      targetClicked = sel.ok;

      // Douyin's click-to-reply React handler programmatically focuses the comment textarea.
      // Blur bot-induced focus immediately so it is not misclassified as human typing.
      const postSelectTa = findLiveControlTextarea(doc) || ta;
      if (
        !wasFocusedBefore &&
        getLastHumanCommentActivityAt() === baselineHumanActivityAt &&
        doc.activeElement === postSelectTa &&
        typeof postSelectTa.blur === 'function'
      ) {
        postSelectTa.blur();
      }
    }

    const finalTa = findLiveControlTextarea(doc) || ta;
    const baseValueForPrefix = options?.replyToComment ? finalTa.value : '';

    const attemptedTexts = new Set<string>();
    const hasHumanIntervened = (): boolean => {
      const current = findLiveControlTextarea(doc) || finalTa;
      if (doc.activeElement === current) return true;
      if (getLastHumanCommentActivityAt() !== baselineHumanActivityAt) return true;
      const checkNow = options?.now ?? Date.now();
      const elapsedSinceHuman = checkNow - getLastHumanCommentActivityAt();
      if (
        getLastHumanCommentActivityAt() > 0 &&
        elapsedSinceHuman >= 0 &&
        elapsedSinceHuman < (options?.idleWindowMs ?? HUMAN_INPUT_IDLE_WINDOW_MS)
      ) {
        return true;
      }
      if (
        current.value &&
        attemptedTexts.size > 0 &&
        !attemptedTexts.has(current.value) &&
        current.value !== baseValueForPrefix
      ) {
        return true;
      }
      return false;
    };

    if (options?.deferIfHumanActive !== false && hasHumanIntervened()) {
      humanIntervenedOnFailure = true;
      return {
        ok: false,
        deferred: true,
        reason: 'human_active',
        targetClicked,
        message: '检测到操作员开始输入，已避让延迟重试',
      };
    }

    const cleanupBotStateIfUntouched = () => {
      if (hasHumanIntervened()) {
        humanIntervenedOnFailure = true;
        return;
      }
      const current = findLiveControlTextarea(doc) || finalTa;
      if (
        current.value &&
        (attemptedTexts.has(current.value) || current.value === baseValueForPrefix)
      ) {
        setReactTextareaValue(current, '');
      }
      if (targetClicked) {
        clearLiveControlReplyMode(doc);
      }
    };

    let chosen = fitLiveControlReplyText(baseValueForPrefix, cleanedReply, LIVE_CONTROL_MAX_CHARS);
    if (!chosen.text) {
      cleanupBotStateIfUntouched();
      return { ok: false, reason: 'empty_text', targetClicked, message: '适配后发送内容为空' };
    }

    attemptedTexts.add(chosen.text);
    let writeOk = setReactTextareaValue(finalTa, chosen.text);
    if ((!writeOk || stripLeadingMentionPrefix(finalTa.value).length === 0) && chosen.text.length > 40) {
      for (const limit of [46, 42]) {
        chosen = fitLiveControlReplyText(baseValueForPrefix, cleanedReply, limit);
        attemptedTexts.add(chosen.text);
        writeOk = setReactTextareaValue(finalTa, chosen.text);
        if (writeOk && stripLeadingMentionPrefix(finalTa.value).length > 0) break;
      }
    }
    if (!writeOk || stripLeadingMentionPrefix(finalTa.value).length === 0) {
      cleanupBotStateIfUntouched();
      return {
        ok: false,
        reason: 'write_failed',
        targetClicked,
        textLength: chosen.text.length,
        message: '中控台输入框写入被页面拦截（可能超过字数上限）',
      };
    }

    // Never accidentally pin buyer replies
    setLiveControlPinAfterPublish(false, doc);

    const findEnabledPublishButton = (): HTMLElement | null => {
      const suffixCandidates = [
        ...doc.querySelectorAll<HTMLElement>('#input-comment-block-id [class*="inputSuffix-"]'),
      ];
      return (
        suffixCandidates.find((el) => {
          const label = (el.textContent || '').replace(/\s+/g, '').trim();
          return label === '发布' && !getElementClassName(el).includes('isDisabled-');
        }) || null
      );
    };

    let clickedPublish = false;
    let clickedPublishAtElapsed = 0;
    let enterDispatched = false;
    const initialPublishBtn = findEnabledPublishButton();
    if (initialPublishBtn) {
      initialPublishBtn.click();
      clickedPublish = true;
    }

    const isCleared = () => {
      const current = findLiveControlTextarea(doc) || finalTa;
      return String(current.value || '').trim().length === 0;
    };

    let cleared = isCleared();
    if (!cleared) {
      const clearTimeoutMs = options?.clearTimeoutMs ?? 1500;
      const clearPollMs = Math.max(1, options?.clearPollMs ?? 100);
      const enterFallbackMs = options?.enterFallbackMs ?? 400;
      const startMs = Date.now();
      let elapsed = 0;

      while (Math.max(elapsed, Date.now() - startMs) < clearTimeoutMs) {
        await sleep(clearPollMs);
        elapsed += clearPollMs;
        if (isCleared()) {
          cleared = true;
          break;
        }

        const totalElapsed = Math.max(elapsed, Date.now() - startMs);
        if (!clickedPublish && !enterDispatched) {
          const retryBtn = findEnabledPublishButton();
          if (retryBtn) {
            retryBtn.click();
            clickedPublish = true;
            clickedPublishAtElapsed = totalElapsed;
            if (isCleared()) {
              cleared = true;
              break;
            }
            continue;
          }
          if (totalElapsed >= enterFallbackMs) {
            dispatchEnterKey(findLiveControlTextarea(doc) || finalTa);
            enterDispatched = true;
            if (isCleared()) {
              cleared = true;
              break;
            }
          }
        } else if (
          clickedPublish &&
          !enterDispatched &&
          totalElapsed - clickedPublishAtElapsed >= enterFallbackMs
        ) {
          dispatchEnterKey(findLiveControlTextarea(doc) || finalTa);
          enterDispatched = true;
          if (isCleared()) {
            cleared = true;
            break;
          }
        }
      }
      if (!cleared && isCleared()) {
        cleared = true;
      }
    }

    if (!cleared) {
      cleanupBotStateIfUntouched();
      return {
        ok: false,
        reason: 'send_not_confirmed',
        targetClicked,
        textLength: chosen.text.length,
        message: '点击发布后输入框未清空，未确认发送成功',
      };
    }

    const authorSuffix = options?.targetAuthor ? `「${options.targetAuthor}」` : '';
    return {
      ok: true,
      sent: true,
      targetClicked,
      textLength: chosen.text.length,
      message: targetClicked ? `已自动回复${authorSuffix}` : `已自动发送答疑回复${authorSuffix}`,
    };
  } finally {
    if (
      ta &&
      !wasFocusedBefore &&
      !humanIntervenedOnFailure &&
      getLastHumanCommentActivityAt() === baselineHumanActivityAt
    ) {
      const curTa = findLiveControlTextarea(doc) || ta;
      if (curTa && doc.activeElement === curTa && typeof curTa.blur === 'function') {
        curTa.blur();
      }
    }
    releaseCommentBoxLock(lockOwner);
  }
}
