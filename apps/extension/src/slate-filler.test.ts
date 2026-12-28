import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultStateBundle, normalizeStateBundle } from '@douyin-assistant/shared';
import {
  fillDouyinChatInput,
  findDouyinSendButton,
  sendPrefilledDouyinChat,
} from './content/slate-filler.js';

interface FakeEl {
  tagName: string;
  id: string;
  className: string;
  textContent: string;
  hidden: boolean;
  disabled: boolean;
  style: { display: string; visibility: string; outline: string; transition: string };
  parentElement: FakeEl | null;
  children: FakeEl[];
  attrs: Record<string, string>;
  hasSvg: boolean;
  click: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
  getAttribute: (name: string) => string | null;
  hasAttribute: (name: string) => boolean;
  contains: (other: FakeEl) => boolean;
  closest: (sel: string) => FakeEl | null;
  querySelector: (sel: string) => FakeEl | null;
  querySelectorAll: (sel: string) => FakeEl[];
  dispatchEvent: (ev: unknown) => boolean;
}

function matchesSimple(el: FakeEl, sel: string): boolean {
  const s = sel.trim();
  if (!s) return false;
  const cls =
    el.getAttribute('class') ||
    (typeof el.className === 'string'
      ? el.className
      : String((el.className as unknown as { baseVal?: string })?.baseVal || ''));
  if (s === 'button') return el.tagName === 'BUTTON';
  if (s === 'span') return el.tagName === 'SPAN';
  if (s === 'div') return el.tagName === 'DIV';
  if (s === 'svg') return el.tagName === 'SVG' || el.hasSvg;
  if (s === '[role="button"]') return el.getAttribute('role') === 'button';
  if (s === '#chatInput') return el.id === 'chatInput';
  if (s === '.webcast-chatroom___list') return cls.includes('webcast-chatroom___list');
  if (s === '.webcast-chatroom___input-container') {
    return cls.includes('webcast-chatroom___input-container');
  }
  if (s === '.webcast-chatroom___send-btn') {
    return cls.includes('webcast-chatroom___send-btn');
  }
  if (s === '.webcast-chatroom___enter') return cls.includes('webcast-chatroom___enter');
  if (s === '[data-e2e="live-chat-send"]') return el.getAttribute('data-e2e') === 'live-chat-send';
  if (s === '[data-e2e="live-chatting-send-btn"]') {
    return el.getAttribute('data-e2e') === 'live-chatting-send-btn';
  }
  if (s === '[data-e2e="live-chatting"]') return el.getAttribute('data-e2e') === 'live-chatting';
  if (s === '[data-e2e*="send" i]') return /send/i.test(el.getAttribute('data-e2e') || '');
  if (s === '[class*="send" i]') return /send/i.test(cls);
  if (s === 'button[aria-label*="发送"]') {
    return el.tagName === 'BUTTON' && (el.getAttribute('aria-label') || '').includes('发送');
  }
  if (s === '[role="button"][aria-label*="发送"]') {
    return (
      el.getAttribute('role') === 'button' && (el.getAttribute('aria-label') || '').includes('发送')
    );
  }
  if (s === 'button[title*="发送"]') {
    return el.tagName === 'BUTTON' && (el.getAttribute('title') || '').includes('发送');
  }
  if (s === '[role="button"][title*="发送"]') {
    return el.getAttribute('role') === 'button' && (el.getAttribute('title') || '').includes('发送');
  }
  if (s === '[data-slate-editor="true"][contenteditable="true"]') {
    return (
      el.getAttribute('data-slate-editor') === 'true' &&
      el.getAttribute('contenteditable') === 'true'
    );
  }
  return false;
}

function matchesSelectorList(el: FakeEl, selectorList: string): boolean {
  return selectorList.split(',').some((part) => matchesSimple(el, part));
}

function collectDescendants(root: FakeEl): FakeEl[] {
  const out: FakeEl[] = [];
  const walk = (node: FakeEl) => {
    for (const child of node.children) {
      out.push(child);
      walk(child);
    }
  };
  walk(root);
  return out;
}

function makeEl(
  tagName: string,
  opts: {
    id?: string;
    className?: string;
    textContent?: string;
    attrs?: Record<string, string>;
    disabled?: boolean;
    hasSvg?: boolean;
    children?: FakeEl[];
    onClick?: () => void;
    onDispatch?: (ev: unknown) => void;
  } = {},
): FakeEl {
  const el: FakeEl = {
    tagName: tagName.toUpperCase(),
    id: opts.id || '',
    className: opts.className || '',
    textContent: opts.textContent || '',
    hidden: false,
    disabled: Boolean(opts.disabled),
    style: { display: '', visibility: '', outline: '', transition: '' },
    parentElement: null,
    children: opts.children || [],
    attrs: opts.attrs || {},
    hasSvg: Boolean(opts.hasSvg),
    click: vi.fn(() => opts.onClick?.()),
    focus: vi.fn(),
    getAttribute: (name: string) => el.attrs[name] ?? null,
    hasAttribute: (name: string) => name in el.attrs,
    contains: (other: FakeEl) => other === el || collectDescendants(el).includes(other),
    closest: (sel: string) => {
      let cur: FakeEl | null = el;
      while (cur) {
        if (matchesSelectorList(cur, sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelector: (sel: string) => {
      if (sel === 'svg') return el.hasSvg ? el : collectDescendants(el).find((c) => c.hasSvg) ?? null;
      return collectDescendants(el).find((c) => matchesSelectorList(c, sel)) ?? null;
    },
    querySelectorAll: (sel: string) => {
      if (sel === 'svg') {
        return collectDescendants(el).filter((c) => c.hasSvg);
      }
      return collectDescendants(el).filter((c) => matchesSelectorList(c, sel));
    },
    dispatchEvent: (ev: unknown) => {
      opts.onDispatch?.(ev);
      return true;
    },
  };
  for (const child of el.children) {
    child.parentElement = el;
  }
  return el;
}

const origDocument = globalThis.document;
const origWindow = globalThis.window;
const origRaf = globalThis.requestAnimationFrame;
const origDataTransfer = globalThis.DataTransfer;
const origClipboardEvent = globalThis.ClipboardEvent;

afterEach(() => {
  vi.restoreAllMocks();
  (globalThis as Record<string, unknown>).document = origDocument;
  (globalThis as Record<string, unknown>).window = origWindow;
  (globalThis as Record<string, unknown>).requestAnimationFrame = origRaf;
  (globalThis as Record<string, unknown>).DataTransfer = origDataTransfer;
  (globalThis as Record<string, unknown>).ClipboardEvent = origClipboardEvent;
});

function installFakeDom(root: FakeEl, editor: FakeEl) {
  const fakeWindow = {
    getSelection: () => null,
    setTimeout: globalThis.setTimeout.bind(globalThis),
  };
  const fakeDoc = {
    body: makeEl('body', { children: [root] }),
    documentElement: makeEl('html'),
    querySelector: (sel: string) => {
      if (
        sel.includes('data-slate-editor') ||
        sel.includes('#chatInput') ||
        sel.includes('contenteditable')
      ) {
        return editor;
      }
      return root.querySelector(sel);
    },
    createRange: () => ({ selectNodeContents: () => undefined, collapse: () => undefined }),
    execCommand: () => false,
  };
  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).window = fakeWindow;
  (globalThis as Record<string, unknown>).requestAnimationFrame = (cb: () => void) => {
    cb();
    return 1;
  };
  (globalThis as Record<string, unknown>).DataTransfer = class {
    private map = new Map<string, string>();
    setData(k: string, v: string) {
      this.map.set(k, v);
    }
    getData(k: string) {
      return this.map.get(k) || '';
    }
  };
  (globalThis as Record<string, unknown>).ClipboardEvent = class {
    type: string;
    clipboardData?: unknown;
    constructor(type: string, init?: { clipboardData?: unknown }) {
      this.type = type;
      this.clipboardData = init?.clipboardData;
    }
  };
  (globalThis as Record<string, unknown>).KeyboardEvent = class {
    type: string;
    key?: string;
    code?: string;
    keyCode?: number;
    constructor(type: string, init?: KeyboardEventInit) {
      this.type = type;
      this.key = init?.key;
      this.code = init?.code;
      this.keyCode = init?.keyCode;
    }
  };
}

describe('findDouyinSendButton and auto-send guardrails', () => {
  it('forces autoSendAfterPrefill to false when autoPrefillWhenEmpty is false during normalization', () => {
    const defaults = createDefaultStateBundle();
    expect(defaults.idleWarmupConfig.autoSendAfterPrefill).toBe(false);
    const normalized = normalizeStateBundle({
      ...defaults,
      idleWarmupConfig: {
        ...defaults.idleWarmupConfig,
        autoPrefillWhenEmpty: false,
        autoSendAfterPrefill: true,
      },
    });
    expect(normalized.idleWarmupConfig.autoSendAfterPrefill).toBe(false);
  });

  it('prefers explicit .webcast-chatroom___send-btn in sibling input container', () => {
    const editor = makeEl('div', {
      attrs: { 'data-slate-editor': 'true', contenteditable: 'true' },
    });
    const chatInput = makeEl('div', { id: 'chatInput', children: [editor] });
    const emojiBtn = makeEl('button', {
      attrs: { 'aria-label': '表情' },
      hasSvg: true,
    });
    const sendBtn = makeEl('button', {
      className: 'webcast-chatroom___send-btn',
      hasSvg: true,
    });
    const container = makeEl('div', {
      className: 'webcast-chatroom___input-container',
      children: [chatInput, emojiBtn, sendBtn],
    });
    installFakeDom(container, editor);

    expect(findDouyinSendButton(editor as unknown as HTMLElement)).toBe(sendBtn);
  });

  it('falls back to icon-only send button after emoji button inside container', () => {
    const editor = makeEl('div', {
      attrs: { 'data-slate-editor': 'true', contenteditable: 'true' },
    });
    const emojiBtn = makeEl('button', { attrs: { title: '表情' }, hasSvg: true });
    const arrowBtn = makeEl('button', { hasSvg: true });
    const container = makeEl('div', {
      className: 'webcast-chatroom___input-container',
      children: [editor, emojiBtn, arrowBtn],
    });
    installFakeDom(container, editor);

    expect(findDouyinSendButton(editor as unknown as HTMLElement)).toBe(arrowBtn);
  });

  it('clicks send button once and verifies input cleared when onlyIfEmpty + autoSend are both true', async () => {
    let editor!: FakeEl;
    const sendBtn = makeEl('button', {
      className: 'webcast-chatroom___send-btn',
      disabled: true,
      hasSvg: true,
      onClick: () => {
        editor.textContent = '';
      },
    });
    editor = makeEl('div', {
      attrs: { 'data-slate-editor': 'true', contenteditable: 'true' },
      onDispatch: (ev) => {
        const e = ev as { type?: string; clipboardData?: { getData: (k: string) => string } };
        if (e.type === 'paste' && e.clipboardData) {
          editor.textContent = e.clipboardData.getData('text/plain');
          // Simulate Slate/React async enable
          setTimeout(() => {
            sendBtn.disabled = false;
          }, 20);
        }
      },
    });
    const container = makeEl('div', {
      className: 'webcast-chatroom___input-container',
      children: [makeEl('div', { id: 'chatInput', children: [editor] }), sendBtn],
    });
    installFakeDom(container, editor);

    const res = await fillDouyinChatInput('3号链接有现货吗', {
      onlyIfEmpty: true,
      autoSend: true,
    });
    expect(res.ok).toBe(true);
    expect(res.autoSent).toBe(true);
    expect(sendBtn.click).toHaveBeenCalledTimes(1);
  });

  it('never clicks send button when onlyIfEmpty is false even if autoSend is true', async () => {
    let editor!: FakeEl;
    const sendBtn = makeEl('button', {
      className: 'webcast-chatroom___send-btn',
      hasSvg: true,
    });
    editor = makeEl('div', {
      attrs: { 'data-slate-editor': 'true', contenteditable: 'true' },
      onDispatch: (ev) => {
        const e = ev as { type?: string; clipboardData?: { getData: (k: string) => string } };
        if (e.type === 'paste' && e.clipboardData) {
          editor.textContent = e.clipboardData.getData('text/plain');
        }
      },
    });
    const container = makeEl('div', {
      className: 'webcast-chatroom___input-container',
      children: [makeEl('div', { id: 'chatInput', children: [editor] }), sendBtn],
    });
    installFakeDom(container, editor);

    const res = await fillDouyinChatInput('手动填入不发', {
      onlyIfEmpty: false,
      autoSend: true,
    });
    expect(res.ok).toBe(true);
    expect(res.autoSent).toBeUndefined();
    expect(sendBtn.click).not.toHaveBeenCalled();
  });

  it('supports two-phase prefill -> verify -> sendPrefilledDouyinChat and aborts if editor text changed', async () => {
    let editor!: FakeEl;
    const sendBtn = makeEl('button', {
      className: 'webcast-chatroom___send-btn',
      hasSvg: true,
      onClick: () => {
        editor.textContent = '';
      },
    });
    editor = makeEl('div', {
      attrs: { 'data-slate-editor': 'true', contenteditable: 'true' },
      onDispatch: (ev) => {
        const e = ev as { type?: string; clipboardData?: { getData: (k: string) => string } };
        if (e.type === 'paste' && e.clipboardData) {
          editor.textContent = e.clipboardData.getData('text/plain');
        }
      },
    });
    const container = makeEl('div', {
      className: 'webcast-chatroom___input-container',
      children: [makeEl('div', { id: 'chatInput', children: [editor] }), sendBtn],
    });
    installFakeDom(container, editor);

    // Phase 1: prefill only (no click yet)
    const prefillRes = await fillDouyinChatInput('2号链接什么材质', {
      onlyIfEmpty: true,
      autoSend: false,
    });
    expect(prefillRes.ok).toBe(true);
    expect(prefillRes.method).toBe('paste');
    expect(sendBtn.click).not.toHaveBeenCalled();

    // Operator alters input before Phase 2 -> must abort send safely
    editor.textContent = '人工改写中';
    const aborted = await sendPrefilledDouyinChat('2号链接什么材质');
    expect(aborted.sent).toBe(false);
    expect(sendBtn.click).not.toHaveBeenCalled();

    // Matching text -> clicks once and verifies cleared
    editor.textContent = '2号链接什么材质';
    const sentRes = await sendPrefilledDouyinChat('2号链接什么材质');
    expect(sentRes.sent).toBe(true);
    expect(sendBtn.click).toHaveBeenCalledTimes(1);
  });

  it('detects hashed-class div+svg send button and falls back to synthetic Enter when needed', async () => {
    let editor!: FakeEl;
    const emojiWrap = makeEl('div', { attrs: { 'aria-label': '表情' }, hasSvg: true });
    const hashedArrowWrap = makeEl('div', { className: 'xYz_123abc', hasSvg: true });
    editor = makeEl('div', {
      attrs: { 'data-slate-editor': 'true', contenteditable: 'true' },
      onDispatch: (ev) => {
        const e = ev as { type?: string; key?: string };
        if (e.type === 'keydown' && e.key === 'Enter') {
          editor.textContent = '';
        }
      },
    });
    const container = makeEl('div', {
      className: 'webcast-chatroom___input-container',
      children: [makeEl('div', { id: 'chatInput', children: [editor] }), emojiWrap, hashedArrowWrap],
    });
    installFakeDom(container, editor);

    expect(findDouyinSendButton(editor as unknown as HTMLElement)).toBe(hashedArrowWrap);

    // Same text already prefilled -> proceeds smoothly without skipping
    editor.textContent = '3号多少钱';
    const prefillSame = await fillDouyinChatInput('3号多少钱', {
      onlyIfEmpty: true,
      autoSend: false,
    });
    expect(prefillSame.ok).toBe(true);

    // Button click doesn't clear editor -> falls back to Enter and clears
    const sentRes = await sendPrefilledDouyinChat('3号多少钱');
    expect(hashedArrowWrap.click).toHaveBeenCalledTimes(1);
    expect(sentRes.sent).toBe(true);
    expect(sentRes.message).toContain('回车');
  });

  it('clicks Douyin SVG send button via bubbling MouseEvent even when .click() is undefined and className is SVGAnimatedString', async () => {
    let editor!: FakeEl;
    const svgClickEvents: unknown[] = [];
    const svgSendBtn = makeEl('svg', {
      className: 'webcast-chatroom___send-btn btn-icon disable',
      attrs: {
        class: 'webcast-chatroom___send-btn btn-icon disable',
        disabled: '',
      },
      onDispatch: (ev) => {
        svgClickEvents.push(ev);
        const e = ev as { type?: string };
        if (e.type === 'click') {
          editor.textContent = '';
        }
      },
    });
    // Simulate real browser SVGElement: no .click() method and SVGAnimatedString className
    (svgSendBtn as unknown as Record<string, unknown>).click = undefined;
    (svgSendBtn as unknown as Record<string, unknown>).className = {
      baseVal: 'webcast-chatroom___send-btn btn-icon disable',
    };

    editor = makeEl('div', {
      attrs: { 'data-slate-editor': 'true', contenteditable: 'true' },
      onDispatch: (ev) => {
        const e = ev as { type?: string; clipboardData?: { getData: (k: string) => string } };
        if (e.type === 'paste' && e.clipboardData) {
          editor.textContent = e.clipboardData.getData('text/plain');
          // Simulate React enabling the <svg> send button after Slate text commits
          setTimeout(() => {
            delete svgSendBtn.attrs.disabled;
            svgSendBtn.attrs.class = 'webcast-chatroom___send-btn btn-icon';
            (svgSendBtn as unknown as Record<string, unknown>).className = {
              baseVal: 'webcast-chatroom___send-btn btn-icon',
            };
          }, 20);
        }
      },
    });
    const container = makeEl('div', {
      id: 'chatInput',
      className: 'webcast-chatroom___input-container',
      children: [makeEl('div', { attrs: { 'data-e2e': 'live-chatting' }, children: [editor] }), svgSendBtn],
    });
    installFakeDom(container, editor);
    (globalThis as Record<string, unknown>).MouseEvent = class {
      type: string;
      bubbles?: boolean;
      constructor(type: string, init?: { bubbles?: boolean }) {
        this.type = type;
        this.bubbles = init?.bubbles;
      }
    };

    const prefillRes = await fillDouyinChatInput('洞洞板，是黑色的吧？', {
      onlyIfEmpty: true,
      autoSend: false,
    });
    expect(prefillRes.ok).toBe(true);

    const sentRes = await sendPrefilledDouyinChat('洞洞板，是黑色的吧？');
    expect(sentRes.sent).toBe(true);
    expect(sentRes.message).toContain('发送按钮');
    expect(svgClickEvents).toHaveLength(1);
    expect((svgClickEvents[0] as { type?: string }).type).toBe('click');
  });

  it('resolves fillDouyinChatInput promptly via timer when document.hidden is true without waiting for rAF', async () => {
    vi.useFakeTimers();
    try {
      let editor!: FakeEl;
      editor = makeEl('div', {
        attrs: { 'data-slate-editor': 'true', contenteditable: 'true' },
        onDispatch: (ev) => {
          const e = ev as { type?: string; clipboardData?: { getData: (k: string) => string } };
          if (e.type === 'paste' && e.clipboardData) {
            editor.textContent = e.clipboardData.getData('text/plain');
          }
        },
      });
      const container = makeEl('div', {
        className: 'webcast-chatroom___input-container',
        children: [makeEl('div', { id: 'chatInput', children: [editor] })],
      });
      installFakeDom(container, editor);
      (globalThis.document as unknown as Record<string, unknown>).hidden = true;
      const neverFiringRaf = vi.fn(() => 999);
      (globalThis as Record<string, unknown>).requestAnimationFrame = neverFiringRaf;

      let settled = false;
      const fillPromise = fillDouyinChatInput('后台标签页预填文案', {
        onlyIfEmpty: true,
        autoSend: false,
      }).then((res) => {
        settled = true;
        return res;
      });

      await vi.advanceTimersByTimeAsync(20);
      expect(settled).toBe(true);
      const res = await fillPromise;
      expect(res.ok).toBe(true);
      expect(res.method).toBe('paste');
      expect(neverFiringRaf).not.toHaveBeenCalled();

      // Also verify visible-but-occluded tab falls back within 50ms when rAF never fires
      (globalThis.document as unknown as Record<string, unknown>).hidden = false;
      editor.textContent = '';
      let occludedSettled = false;
      const occludedPromise = fillDouyinChatInput('遮挡窗口预填文案', {
        onlyIfEmpty: true,
        autoSend: false,
      }).then((r) => {
        occludedSettled = true;
        return r;
      });
      await vi.advanceTimersByTimeAsync(55);
      expect(occludedSettled).toBe(true);
      const occludedRes = await occludedPromise;
      expect(occludedRes.ok).toBe(true);
      expect(neverFiringRaf).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
