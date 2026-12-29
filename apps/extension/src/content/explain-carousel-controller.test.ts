import {
  DEFAULT_AUTO_EXPLAIN_CONFIG,
  createDefaultLiveAutomationConfig,
  type ExplainCarouselRuntimeSnapshot,
  type ExplainCarouselTemplateConfig,
  type LiveConsoleProductItem,
  type ProductItem,
} from '@douyin-assistant/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AutoExplainController } from './auto-explain-controller.js';
import { ExplainArbitrator } from './explain-arbitrator.js';
import {
  ExplainCarouselController,
  type ExplainActionResult,
} from './explain-carousel-controller.js';
import * as liveControlActions from './live-control-actions.js';
import {
  normalizeLiveControlProductFromRaw,
  reconcileExplainingFlags,
} from './live-control-observer.js';

function makeLiveProduct(
  linkIndex: number,
  overrides: Partial<LiveConsoleProductItem> = {},
): LiveConsoleProductItem {
  return {
    linkIndex,
    linkNo: `${linkIndex}号链接`,
    productId: `pid_${linkIndex}`,
    promotionId: `promo_${linkIndex}`,
    title: `商品${linkIndex}号标题`,
    thumbnailUrl: `https://example.com/${linkIndex}.jpg`,
    minPriceYuan: 100 + linkIndex * 10,
    priceText: '到手价',
    payOrderGmvYuan: 0,
    payOrderNum: 0,
    isExplaining: false,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeStoreProduct(
  linkIndex: number,
  overrides: Partial<ProductItem> = {},
): ProductItem {
  return {
    id: `sp_${linkIndex}`,
    linkNo: `${linkIndex}号链接`,
    name: `店内商品${linkIndex}`,
    douyinProductId: `pid_${linkIndex}`,
    specs: '',
    priceInfo: '',
    shippingInfo: '',
    sellingPoints: `店内卖点${linkIndex}`,
    enabled: true,
    ...overrides,
  };
}

function makeCarouselConfig(
  overrides: Partial<ExplainCarouselTemplateConfig> = {},
): ExplainCarouselTemplateConfig {
  return {
    ...createDefaultLiveAutomationConfig().explainCarousel,
    ...overrides,
  };
}

async function flushMicrotasks(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

describe('live-control-observer elastic_title and has_prompt mapping', () => {
  it('maps elastic_title to sellingPointNote and has_prompt to hasPrompt', () => {
    const item = normalizeLiveControlProductFromRaw(
      {
        index: 3,
        product_id: '3805505036281315436',
        title: '实木衣帽架',
        elastic_title: '  加厚北美黑胡桃 · 承重120斤  ',
        has_prompt: true,
        in_prompt: false,
      },
      undefined,
      1234,
    );
    expect(item?.sellingPointNote).toBe('加厚北美黑胡桃 · 承重120斤');
    expect(item?.hasPrompt).toBe(true);

    const noPrompt = normalizeLiveControlProductFromRaw(
      {
        index: 4,
        product_id: '4805505036281315436',
        title: '玄关鞋架',
        elastic_title: '   ',
        has_prompt: false,
      },
      undefined,
      1234,
    );
    expect(noPrompt?.sellingPointNote).toBeUndefined();
    expect(noPrompt?.hasPrompt).toBe(false);
  });

  it('reconcileExplainingFlags resolves stale in_prompt via livingPromotionId and mounted DOM states while preserving unmounted rows', () => {
    // 1. livingPromotionId clears stale in_prompt on Link 1 when Link 2 is the active livingPromotionId
    const staleInPrompt = [
      makeLiveProduct(1, { promotionId: 'promo_1', isExplaining: true }),
      makeLiveProduct(2, { promotionId: 'promo_2', isExplaining: true }),
      makeLiveProduct(3, { promotionId: 'promo_3', isExplaining: false }),
    ];
    const byLivingId = reconcileExplainingFlags(staleInPrompt, 'promo_2');
    expect(byLivingId.map((p) => [p.linkIndex, p.isExplaining])).toEqual([
      [1, false],
      [2, true],
      [3, false],
    ]);
    // Pure: original array is not mutated
    expect(staleInPrompt[0].isExplaining).toBe(true);

    // Also matches by productId when promotionId differs
    const byProductId = reconcileExplainingFlags(staleInPrompt, 'pid_3');
    expect(byProductId.map((p) => [p.linkIndex, p.isExplaining])).toEqual([
      [1, false],
      [2, false],
      [3, true],
    ]);

    // 2. Mounted DOM showing Link 2 explaining overrides stale React livingPromotionId & isExplaining on Link 1
    const domOverride = reconcileExplainingFlags(
      [
        makeLiveProduct(1, { promotionId: 'promo_1', isExplaining: true }),
        makeLiveProduct(2, { promotionId: 'promo_2', isExplaining: false }),
        makeLiveProduct(10, { promotionId: 'promo_10', isExplaining: true }),
      ],
      'promo_1',
      new Map([
        [1, false],
        [2, true],
      ]),
    );
    expect(domOverride.map((p) => [p.linkIndex, p.isExplaining])).toEqual([
      [1, false],
      [2, true],
      [10, false],
    ]);

    // 3. No mounted DOM row explaining: clears stale explaining on mounted rows, leaves unmounted rows untouched
    const clearedMountedOnly = reconcileExplainingFlags(
      [
        makeLiveProduct(1, { promotionId: 'promo_1', isExplaining: true }),
        makeLiveProduct(2, { promotionId: 'promo_2', isExplaining: false }),
        makeLiveProduct(10, { promotionId: 'promo_10', isExplaining: true }),
      ],
      undefined,
      new Map([
        [1, false],
        [2, false],
      ]),
    );
    expect(clearedMountedOnly.map((p) => [p.linkIndex, p.isExplaining])).toEqual([
      [1, false],
      [2, false],
      [10, true],
    ]);
  });
});

describe('live-control-actions cancel explain & anchor prompt board', () => {
  interface FakeEl {
    tagName: string;
    id: string;
    className: string;
    textContent: string;
    value: string;
    placeholder: string;
    disabled: boolean;
    style: Record<string, string>;
    parentElement: FakeEl | null;
    children: FakeEl[];
    attrs: Record<string, string>;
    click: ReturnType<typeof vi.fn>;
    scrollIntoView: ReturnType<typeof vi.fn>;
    getBoundingClientRect: () => {
      width: number;
      height: number;
      top: number;
      left: number;
      right: number;
      bottom: number;
    };
    getAttribute: (name: string) => string | null;
    closest: (sel: string) => FakeEl | null;
    querySelector: (sel: string) => FakeEl | null;
    querySelectorAll: (sel: string) => FakeEl[];
    dispatchEvent: (ev: Event) => boolean;
  }

  function matchSel(el: FakeEl, rawSel: string): boolean {
    const sel = rawSel.trim();
    if (!sel) return false;
    const parts = sel.split(/\s+/);
    if (parts.length > 1) {
      if (!matchSel(el, parts[parts.length - 1])) return false;
      let anc = el.parentElement;
      let i = parts.length - 2;
      while (anc && i >= 0) {
        if (matchSel(anc, parts[i])) i -= 1;
        anc = anc.parentElement;
      }
      return i < 0;
    }
    const cls = el.className || '';
    if (sel.startsWith('.')) return cls.split(/\s+/).includes(sel.slice(1));
    if (sel.startsWith('#')) return el.id === sel.slice(1);
    if (sel === 'button') return el.tagName === 'BUTTON';
    if (sel === 'textarea') return el.tagName === 'TEXTAREA';
    if (sel === 'input') return el.tagName === 'INPUT';
    const clsContains = sel.match(/^\[class\*="([^"]+)"\]$/);
    if (clsContains) return cls.includes(clsContains[1]);
    return false;
  }

  function matchList(el: FakeEl, selList: string): boolean {
    return selList.split(',').some((s) => matchSel(el, s));
  }

  function descendants(root: FakeEl): FakeEl[] {
    const out: FakeEl[] = [];
    const walk = (n: FakeEl) => {
      for (const c of n.children) {
        out.push(c);
        walk(c);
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
      value?: string;
      placeholder?: string;
      disabled?: boolean;
      attrs?: Record<string, string>;
      children?: FakeEl[];
      onClick?: (self: FakeEl) => void;
    } = {},
  ): FakeEl {
    const el: FakeEl = {
      tagName: tagName.toUpperCase(),
      id: opts.id || '',
      className: opts.className || '',
      textContent: opts.textContent || '',
      value: opts.value || '',
      placeholder: opts.placeholder || '',
      disabled: Boolean(opts.disabled),
      style: {},
      parentElement: null,
      children: [],
      attrs: { ...(opts.attrs || {}) },
      click: vi.fn(() => opts.onClick?.(el)),
      scrollIntoView: vi.fn(),
      getBoundingClientRect: () => ({ width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 }),
      getAttribute: (name) => {
        if (name === 'class') return el.className || null;
        if (name === 'id') return el.id || null;
        return el.attrs[name] ?? null;
      },
      closest: (sel) => {
        let cur: FakeEl | null = el;
        while (cur) {
          if (matchList(cur, sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelector: (sel) => descendants(el).find((d) => matchList(d, sel)) || null,
      querySelectorAll: (sel) => descendants(el).filter((d) => matchList(d, sel)),
      dispatchEvent: () => true,
    };
    for (const c of opts.children || []) {
      c.parentElement = el;
      el.children.push(c);
    }
    return el;
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('cancels only the targeted explaining row and verifies state flips off', async () => {
    const row1StartBtn = makeEl('button', { textContent: '讲解' });
    const row1CancelBtn = makeEl('button', {
      textContent: '取消讲解',
      onClick: () => {
        row1CancelBtn.textContent = '讲解';
        row1.textContent = '1号商品';
      },
    });
    const row1 = makeEl('div', {
      className: 'rpa_lc__live-goods__goods-item',
      textContent: '讲解中 1号商品',
      children: [
        makeEl('div', {
          className: 'indexWrapper-1',
          children: [makeEl('input', { value: '1' })],
        }),
        makeEl('div', { className: 'title-1', textContent: '胡桃木衣帽架' }),
        row1CancelBtn,
      ],
    });
    const row2 = makeEl('div', {
      className: 'rpa_lc__live-goods__goods-item',
      textContent: '2号商品',
      children: [
        makeEl('div', {
          className: 'indexWrapper-2',
          children: [makeEl('input', { value: '2' })],
        }),
        row1StartBtn,
      ],
    });
    const root = makeEl('div', { children: [row1, row2] });
    vi.stubGlobal('document', {
      body: root,
      querySelector: (s: string) => root.querySelector(s),
      querySelectorAll: (s: string) => root.querySelectorAll(s),
    });
    vi.stubGlobal('window', {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      getComputedStyle: () => ({ overflowY: 'visible' }),
    });

    const pMiss = liveControlActions.clickLiveControlCancelExplainButton(2);
    await vi.runAllTimersAsync();
    const resMiss = await pMiss;
    expect(resMiss.ok).toBe(true);
    expect(row1CancelBtn.click).not.toHaveBeenCalled();
    expect(row1StartBtn.click).not.toHaveBeenCalled();

    const pOk = liveControlActions.clickLiveControlCancelExplainButton(1);
    await vi.runAllTimersAsync();
    const resOk = await pOk;
    expect(resOk).toMatchObject({ ok: true, verified: true });
    expect(row1CancelBtn.click).toHaveBeenCalledTimes(1);
    expect(liveControlActions.detectCurrentDomExplainingLink()).toBeNull();

    // Switch row2 to explaining and verify detectCurrentDomExplainingLink returns link 2
    const row2Title = makeEl('div', { className: 'title-2', textContent: '实木玄关鞋架' });
    row2.children.push(row2Title);
    row2Title.parentElement = row2;
    row1StartBtn.textContent = '取消讲解';
    expect(liveControlActions.detectCurrentDomExplainingLink()).toEqual({
      linkIndex: 2,
      title: '实木玄关鞋架',
    });
  });

  it('writes to anchor prompt board textarea (never comment box) and clicks .sendButton-dbb74e', async () => {
    const commentTa = makeEl('textarea', {
      placeholder: '回复观众或直接发评，enter一键发送',
      value: '人工草稿',
    });
    const commentBlock = makeEl('div', {
      id: 'input-comment-block-id',
      children: [commentTa],
    });
    const promptTa = makeEl('textarea', {
      className: 'messageInput-dbb74e',
      placeholder: '输入消息，主播可在主播看板上看到，可输入互动提示/商品讲解话术等',
      value: '',
    });
    const sendBtn = makeEl('button', {
      className: 'sendButton-dbb74e',
      textContent: '发送',
      onClick: () => {
        promptTa.value = '';
      },
    });
    const promptBox = makeEl('div', {
      className: 'anchorPromptContainer-1',
      children: [promptTa, sendBtn],
    });
    const root = makeEl('div', { children: [commentBlock, promptBox] });
    vi.stubGlobal('document', {
      body: root,
      querySelector: (s: string) => root.querySelector(s),
      querySelectorAll: (s: string) => root.querySelectorAll(s),
    });
    vi.stubGlobal('window', {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });

    const p = liveControlActions.sendLiveControlAnchorPromptBoard('重点讲下实木承重120斤');
    await vi.runAllTimersAsync();
    const res = await p;
    expect(res.ok).toBe(true);
    expect(sendBtn.click).toHaveBeenCalledTimes(1);
    expect(commentTa.value).toBe('人工草稿');
    expect(promptTa.value).toBe('');
  });
});

describe('ExplainCarouselController & ExplainArbitrator', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('1. runs verified periodic timing (9s hold -> cancel -> 10s wait -> next) and respects loopRestart true/false', async () => {
    const events: string[] = [];
    const startExplain = vi.fn(async (linkIndex: number): Promise<ExplainActionResult> => {
      events.push(`${Date.now()}:start:${linkIndex}`);
      return { ok: true, verified: true, message: `start ${linkIndex}` };
    });
    const cancelExplain = vi.fn(async (linkIndex?: number): Promise<ExplainActionResult> => {
      events.push(`${Date.now()}:cancel:${linkIndex}`);
      return { ok: true, verified: true, message: `cancel ${linkIndex}` };
    });

    const ctrl = new ExplainCarouselController({
      initialConfig: makeCarouselConfig({
        singleMode: 'periodic',
        durationSec: 9,
        intervalSec: 10,
        multiEnabled: true,
        order: 'sequential',
        loopRestart: true,
        selectionMode: 'by_index',
        selectedIndices: [1, 2, 4, 5],
      }),
      initialLiveStatus: '直播中',
      startExplain,
      cancelExplain,
      detectCaptcha: () => null,
    });
    ctrl.setProducts([1, 2, 3, 4, 5].map((i) => makeLiveProduct(i)));

    ctrl.setRunning(true);
    await flushMicrotasks();
    expect(events).toEqual(['1000000:start:1']);

    await vi.advanceTimersByTimeAsync(9_000);
    await flushMicrotasks();
    expect(events).toEqual(['1000000:start:1', '1009000:cancel:1']);

    await vi.advanceTimersByTimeAsync(10_000);
    await flushMicrotasks();
    expect(events).toEqual(['1000000:start:1', '1009000:cancel:1', '1019000:start:2']);

    // Finish 2 -> 4 -> 5 -> loop back to 1
    await vi.advanceTimersByTimeAsync(9_000 + 10_000); // start 4 at 1038000
    await vi.advanceTimersByTimeAsync(9_000 + 10_000); // start 5 at 1057000
    await vi.advanceTimersByTimeAsync(9_000 + 10_000); // start 1 at 1076000
    await flushMicrotasks();
    expect(events).toEqual([
      '1000000:start:1',
      '1009000:cancel:1',
      '1019000:start:2',
      '1028000:cancel:2',
      '1038000:start:4',
      '1047000:cancel:4',
      '1057000:start:5',
      '1066000:cancel:5',
      '1076000:start:1',
    ]);
    expect(ctrl.getSnapshot().cycleCount).toBe(1);
    ctrl.destroy();

    // Now loopRestart: false stops cleanly after cancel(5)
    const noLoopEvents: string[] = [];
    const onRunningChange = vi.fn();
    const ctrlNoLoop = new ExplainCarouselController({
      initialConfig: makeCarouselConfig({
        singleMode: 'periodic',
        durationSec: 9,
        intervalSec: 10,
        multiEnabled: true,
        order: 'sequential',
        loopRestart: false,
        selectionMode: 'by_index',
        selectedIndices: [1, 2, 4, 5],
      }),
      initialLiveStatus: '直播中',
      startExplain: async (linkIndex) => {
        noLoopEvents.push(`start:${linkIndex}`);
        return { ok: true, verified: true, message: 'ok' };
      },
      cancelExplain: async (linkIndex) => {
        noLoopEvents.push(`cancel:${linkIndex}`);
        return { ok: true, verified: true, message: 'ok' };
      },
      detectCaptcha: () => null,
      onRunningChange,
    });
    ctrlNoLoop.setProducts([1, 2, 3, 4, 5].map((i) => makeLiveProduct(i)));
    ctrlNoLoop.setRunning(true);
    await flushMicrotasks();

    await vi.advanceTimersByTimeAsync(120_000);
    await flushMicrotasks();
    expect(noLoopEvents).toEqual([
      'start:1',
      'cancel:1',
      'start:2',
      'cancel:2',
      'start:4',
      'cancel:4',
      'start:5',
      'cancel:5',
    ]);
    expect(ctrlNoLoop.getSnapshot().running).toBe(false);
    expect(ctrlNoLoop.getSnapshot().status).toBe('exhausted');
    expect(onRunningChange).toHaveBeenCalledWith(false, 'completed');
    ctrlNoLoop.destroy();
  });

  it('2. locks onto currently explaining product in continuous mode, follows manual switch to link 3, and restores unexpected drop', async () => {
    const startExplain = vi.fn(async (linkIndex: number): Promise<ExplainActionResult> => {
      return { ok: true, verified: true, message: `start ${linkIndex}` };
    });
    const cancelExplain = vi.fn(async (): Promise<ExplainActionResult> => {
      return { ok: true, verified: true, message: 'cancel' };
    });

    const ctrl = new ExplainCarouselController({
      initialConfig: makeCarouselConfig({
        multiEnabled: false,
        singleMode: 'continuous',
      }),
      initialLiveStatus: '直播中',
      startExplain,
      cancelExplain,
      detectCaptcha: () => null,
    });

    ctrl.setProducts([
      makeLiveProduct(1),
      makeLiveProduct(2, { isExplaining: true }),
      makeLiveProduct(3),
    ]);

    ctrl.setRunning(true);
    await flushMicrotasks();
    // Locked onto currently explaining product 2 without redundant click
    expect(ctrl.getSnapshot().currentLinkIndex).toBe(2);
    expect(startExplain).not.toHaveBeenCalled();

    // Operator manually switches to link 3 while controller did NOT cancel
    ctrl.setProducts([
      makeLiveProduct(1),
      makeLiveProduct(2, { isExplaining: false }),
      makeLiveProduct(3, { isExplaining: true }),
    ]);
    expect(ctrl.getSnapshot().currentLinkIndex).toBe(3);

    // 15s patrol confirms link 3 is still explaining -> no click back to link 2!
    await vi.advanceTimersByTimeAsync(15_000);
    await flushMicrotasks();
    expect(startExplain).not.toHaveBeenCalled();

    // Link 3 unexpectedly drops -> 15s patrol re-clicks link 3!
    ctrl.setProducts([
      makeLiveProduct(1),
      makeLiveProduct(2),
      makeLiveProduct(3, { isExplaining: false }),
    ]);
    await vi.advanceTimersByTimeAsync(15_000);
    await flushMicrotasks();
    expect(startExplain).toHaveBeenCalledTimes(1);
    expect(startExplain).toHaveBeenCalledWith(3, 'pid_3', '商品3号标题');
    expect(cancelExplain).not.toHaveBeenCalled();
    ctrl.destroy();
  });

  it('3. fires selling-point with fallback chain & prompt board on multi-product switch, and throttles single-product repeats to >= 60s', async () => {
    const publishSellingPoint = vi.fn(async () => ({ ok: true, pinned: true, message: 'ok' }));
    const sendPromptBoard = vi.fn(async () => ({ ok: true, message: 'ok' }));

    const liveProducts = [
      makeLiveProduct(1, { sellingPointNote: '黑胡桃实木卖点' }),
      makeLiveProduct(2, { sellingPointNote: undefined }), // falls back to storeProducts[].sellingPoints
      makeLiveProduct(3, { sellingPointNote: undefined, title: '三号标题兜底' }), // falls back to title
    ];
    const storeProducts = [
      makeStoreProduct(1, { sellingPoints: '不应该用店内' }),
      makeStoreProduct(2, { sellingPoints: '二号店内卖点' }),
      makeStoreProduct(3, { sellingPoints: '' }),
    ];

    const multiCtrl = new ExplainCarouselController({
      initialConfig: makeCarouselConfig({
        singleMode: 'periodic',
        durationSec: 9,
        intervalSec: 10,
        multiEnabled: true,
        selectionMode: 'by_index',
        selectedIndices: [1, 2, 3],
        autoSendSellingPoint: true,
        autoPinSellingPoint: true,
        autoPromptBoard: true,
      }),
      initialLiveStatus: '直播中',
      startExplain: async () => ({ ok: true, verified: true, message: 'ok' }),
      cancelExplain: async () => ({ ok: true, verified: true, message: 'ok' }),
      publishSellingPoint,
      sendPromptBoard,
      detectCaptcha: () => null,
    });
    multiCtrl.setProducts(liveProducts, storeProducts);
    multiCtrl.setRunning(true);
    await flushMicrotasks();

    await vi.advanceTimersByTimeAsync(19_000); // switch to 2
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(19_000); // switch to 3
    await flushMicrotasks();

    expect(publishSellingPoint.mock.calls).toEqual([
      ['黑胡桃实木卖点', { pinAfterPublish: true, deferIfHumanActive: true }],
      ['二号店内卖点', { pinAfterPublish: true, deferIfHumanActive: true }],
      ['三号标题兜底', { pinAfterPublish: true, deferIfHumanActive: true }],
    ]);
    expect(sendPromptBoard.mock.calls).toEqual([
      ['黑胡桃实木卖点'],
      ['二号店内卖点'],
      ['三号标题兜底'],
    ]);
    multiCtrl.destroy();

    // Single-product 19s periodic repeat: fires at 0s, skips 19s/38s/57s, fires at 76s
    publishSellingPoint.mockClear();
    sendPromptBoard.mockClear();
    const singleCtrl = new ExplainCarouselController({
      initialConfig: makeCarouselConfig({
        singleMode: 'periodic',
        durationSec: 9,
        intervalSec: 10,
        multiEnabled: false,
        autoSendSellingPoint: true,
        autoPinSellingPoint: true,
        autoPromptBoard: true,
      }),
      initialSingleLinkIndex: 1,
      initialLiveStatus: '直播中',
      startExplain: async () => ({ ok: true, verified: true, message: 'ok' }),
      cancelExplain: async () => ({ ok: true, verified: true, message: 'ok' }),
      publishSellingPoint,
      sendPromptBoard,
      detectCaptcha: () => null,
    });
    singleCtrl.setProducts([makeLiveProduct(1, { sellingPointNote: '重复防刷屏文案' })]);
    singleCtrl.setRunning(true);
    await flushMicrotasks();
    expect(publishSellingPoint).toHaveBeenCalledTimes(1);
    expect(sendPromptBoard).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(19_000); // t=19s
    await vi.advanceTimersByTimeAsync(19_000); // t=38s
    await vi.advanceTimersByTimeAsync(19_000); // t=57s
    await flushMicrotasks();
    expect(publishSellingPoint).toHaveBeenCalledTimes(1);
    expect(sendPromptBoard).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(19_000); // t=76s (>= 60s)
    await flushMicrotasks();
    expect(publishSellingPoint).toHaveBeenCalledTimes(2);
    expect(sendPromptBoard).toHaveBeenCalledTimes(2);
    singleCtrl.destroy();

    // Completely empty fallback chain silently skips both calls
    publishSellingPoint.mockClear();
    sendPromptBoard.mockClear();
    const emptyCtrl = new ExplainCarouselController({
      initialConfig: makeCarouselConfig({
        singleMode: 'periodic',
        multiEnabled: false,
        autoSendSellingPoint: true,
        autoPromptBoard: true,
      }),
      initialSingleLinkIndex: 1,
      initialLiveStatus: '直播中',
      startExplain: async () => ({ ok: true, verified: true, message: 'ok' }),
      cancelExplain: async () => ({ ok: true, verified: true, message: 'ok' }),
      publishSellingPoint,
      sendPromptBoard,
      detectCaptcha: () => null,
    });
    emptyCtrl.setProducts([
      makeLiveProduct(1, { sellingPointNote: '  ', title: '' }),
    ], [makeStoreProduct(1, { sellingPoints: '' })]);
    emptyCtrl.setRunning(true);
    await flushMicrotasks();
    expect(publishSellingPoint).not.toHaveBeenCalled();
    expect(sendPromptBoard).not.toHaveBeenCalled();
    emptyCtrl.destroy();
  });

  it('4a. immediately yields mid-hold on AI claim and cancels pending cancelExplain timer', async () => {
    const arbitrator = new ExplainArbitrator();
    const startExplain = vi.fn(async () => ({ ok: true, verified: true, message: 'ok' }));
    const cancelExplain = vi.fn(async () => ({ ok: true, verified: true, message: 'ok' }));
    const snapshots: ExplainCarouselRuntimeSnapshot[] = [];

    const ctrl = new ExplainCarouselController({
      initialConfig: makeCarouselConfig({
        singleMode: 'periodic',
        durationSec: 9,
        intervalSec: 10,
        multiEnabled: true,
        selectionMode: 'by_index',
        selectedIndices: [1, 2, 4],
        interleaveWithAiExplain: true,
      }),
      initialLiveStatus: '直播中',
      arbitrator,
      startExplain,
      cancelExplain,
      detectCaptcha: () => null,
      onSnapshot: (s) => snapshots.push(s),
    });
    ctrl.setProducts([1, 2, 4].map((i) => makeLiveProduct(i)));

    ctrl.setRunning(true);
    await flushMicrotasks();
    expect(startExplain).toHaveBeenCalledTimes(1);
    expect(startExplain).toHaveBeenLastCalledWith(1, 'pid_1', '商品1号标题');

    // 4s into the 9s hold on link 1, AI claims link 8
    await vi.advanceTimersByTimeAsync(4_000);
    arbitrator.claimAiOwnership({ linkIndex: 8, reason: '买家求讲 8号' });

    const yieldedSnap = ctrl.getSnapshot();
    expect(yieldedSnap.status).toBe('yielded_to_ai');
    expect(yieldedSnap.phase).toBe('yielded_to_ai');
    expect(yieldedSnap.yieldedToLinkIndex).toBe(8);
    expect(yieldedSnap.yieldReason).toBe('买家求讲 8号');
    expect(yieldedSnap.cursorIndex).toBe(0);

    // Advance far past 9s hold -> cancelExplain must NEVER be called!
    await vi.advanceTimersByTimeAsync(30_000);
    await flushMicrotasks();
    expect(cancelExplain).not.toHaveBeenCalled();

    // Release ownership -> waits 3s settle grace period, then resumes cleanly from saved cursor (index 0 -> link 1)
    startExplain.mockClear();
    arbitrator.releaseAiOwnership();
    await vi.advanceTimersByTimeAsync(2_999);
    await flushMicrotasks();
    expect(startExplain).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    expect(startExplain).toHaveBeenCalledTimes(1);
    expect(startExplain).toHaveBeenCalledWith(1, 'pid_1', '商品1号标题');
    ctrl.destroy();
  });

  it('4b. suppresses AutoExplainController return-to-default click, ignores manual_only/proposal, and enforces 180s waitingCameraReturn cap & resumeFromAiYieldNow', async () => {
    const storeMem: Record<string, unknown> = {
      jjzl_auto_explain_config: {
        ...DEFAULT_AUTO_EXPLAIN_CONFIG,
        configVersion: 4,
        enabled: true,
        actionMode: 'countdown_5s',
        countdownSeconds: 5,
        holdSeconds: 15,
        cooldownSeconds: 5,
        autoReturnToDefault: true,
        waitForCameraReturn: true,
        defaultMainLinkIndex: 1,
        visionVerifyEnabled: false,
        sceneChangeWatchEnabled: false,
        autoCaptureHistoryRefs: false,
      },
    };
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn(async () => ({ ...storeMem })),
          set: vi.fn(async (patch: Record<string, unknown>) => {
            Object.assign(storeMem, patch);
          }),
        },
      },
    });
    vi.stubGlobal('document', {
      querySelector: () => null,
      querySelectorAll: () => [],
    });
    vi.stubGlobal('window', {
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });

    const clickSpy = vi
      .spyOn(liveControlActions, 'clickLiveControlExplainButton')
      .mockResolvedValue({ ok: true, verified: true, message: 'ok' });

    const arbitrator = new ExplainArbitrator();
    expect(arbitrator.shouldSuppressAiAutoReturn()).toBe(false);

    const startExplain = vi.fn(async () => ({ ok: true, verified: true, message: 'ok' }));
    const cancelExplain = vi.fn(async () => ({ ok: true, verified: true, message: 'ok' }));
    const carousel = new ExplainCarouselController({
      initialConfig: makeCarouselConfig({
        singleMode: 'periodic',
        durationSec: 9,
        intervalSec: 10,
        multiEnabled: true,
        selectionMode: 'by_index',
        selectedIndices: [1, 2, 4],
        interleaveWithAiExplain: true,
      }),
      initialLiveStatus: '直播中',
      arbitrator,
      startExplain,
      cancelExplain,
      detectCaptcha: () => null,
    });
    const products = [1, 2, 4, 8].map((i) => makeLiveProduct(i, { isExplaining: i === 1 }));
    carousel.setProducts(products);
    carousel.setRunning(true);
    await flushMicrotasks();

    expect(arbitrator.isCarouselActive()).toBe(true);
    expect(arbitrator.shouldSuppressAiAutoReturn()).toBe(true);

    arbitrator.setInterleaveEnabled(false);
    expect(arbitrator.shouldSuppressAiAutoReturn()).toBe(false);
    arbitrator.setInterleaveEnabled(true);
    expect(arbitrator.shouldSuppressAiAutoReturn()).toBe(true);

    const aiCtrl = new AutoExplainController({
      getStoreKey: () => 'store_a',
      arbitrator,
      onSnapshot: () => {},
      onVisionVerify: async () => ({
        ok: true,
        detectedLinkIndex: 8,
        confidence: 0.9,
        topCandidates: [],
        ambiguous: false,
        summary: 'passive proposal check',
        usedSource: 'vision',
      }),
    });
    await flushMicrotasks();
    aiCtrl.setProducts(products);

    // manual_only must NOT claim AI ownership
    await aiCtrl.updateConfig({ actionMode: 'manual_only' });
    aiCtrl.handleComment({
      id: 'c_manual',
      roomId: 'r1',
      roomTitle: 'room',
      author: '买家甲',
      text: '讲一下8号',
      isAnchor: false,
      isSystem: false,
      isQuestion: true,
      topics: ['看货展示'],
      timestamp: Date.now(),
    });
    expect(arbitrator.isAiOwning()).toBe(false);
    expect(carousel.getSnapshot().status).not.toBe('yielded_to_ai');
    aiCtrl.cancelTask();

    // Passive proposal card (without task) must NOT claim AI ownership
    const frameSpy = vi.spyOn(liveControlActions, 'captureLiveVideoFrame').mockReturnValue({
      dataUrl: 'data:image/jpeg;base64,FRAME',
      width: 480,
      height: 640,
      signature: Array.from({ length: 96 }, () => 120),
    });
    const collageSpy = vi
      .spyOn(liveControlActions, 'buildProductReferenceCollage')
      .mockResolvedValue({ dataUrl: '', includedLinkIndices: [] });
    await aiCtrl.triggerManualVerify();
    expect(aiCtrl.getSnapshot().proposal).not.toBeNull();
    expect(aiCtrl.getSnapshot().task).toBeNull();
    expect(arbitrator.isAiOwning()).toBe(false);
    expect(carousel.getSnapshot().status).not.toBe('yielded_to_ai');
    aiCtrl.dismissProposal(aiCtrl.getSnapshot().proposal!.id);
    frameSpy.mockRestore();
    collageSpy.mockRestore();

    // countdown_5s claims ownership immediately on active countdown
    await aiCtrl.updateConfig({ actionMode: 'countdown_5s', countdownSeconds: 5, holdSeconds: 15 });
    aiCtrl.handleComment({
      id: 'c_active',
      roomId: 'r1',
      roomTitle: 'room',
      author: '买家乙',
      text: '讲一下8号',
      isAnchor: false,
      isSystem: false,
      isQuestion: true,
      topics: ['看货展示'],
      timestamp: Date.now(),
    });
    expect(arbitrator.isAiOwning()).toBe(true);
    expect(carousel.getSnapshot().status).toBe('yielded_to_ai');

    // Execute countdown -> holding on link 8
    await vi.advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenLastCalledWith(8, 'pid_8', '商品8号标题');

    // returnToDefaultNow() runs performReturnToDefault() -> must SKIP clicking defaultMainLinkIndex (1) and release ownership!
    clickSpy.mockClear();
    startExplain.mockClear();
    await aiCtrl.returnToDefaultNow();
    expect(clickSpy).not.toHaveBeenCalled();
    expect(arbitrator.isAiOwning()).toBe(false);

    // 3s settle grace period -> carousel resumes cleanly from saved cursor (link 1)
    await vi.advanceTimersByTimeAsync(2_999);
    await flushMicrotasks();
    expect(startExplain).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    expect(startExplain).toHaveBeenCalledTimes(1);
    expect(startExplain).toHaveBeenCalledWith(1, 'pid_1', '商品1号标题');

    // Verify waitingCameraReturn 180s cap clears AI task and resumes carousel after 3s grace
    const videoEl = { readyState: 4, videoWidth: 720, videoHeight: 1280, paused: false };
    vi.stubGlobal('document', {
      querySelector: (s: string) => (s === 'video' ? videoEl : null),
      querySelectorAll: () => [],
    });
    // Wait past the 5s minimum cooldownSeconds after c_active click (3s already elapsed during grace)
    await vi.advanceTimersByTimeAsync(2_000);
    aiCtrl.handleComment({
      id: 'c_cap',
      roomId: 'r1',
      roomTitle: 'room',
      author: '买家丙',
      text: '讲一下8号',
      isAnchor: false,
      isSystem: false,
      isQuestion: true,
      topics: ['看货展示'],
      timestamp: Date.now(),
    });
    await vi.advanceTimersByTimeAsync(5_000); // executes click -> holding
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(15_000); // holdSeconds (min 15s) elapsed -> waitingCameraReturn = true
    await flushMicrotasks();
    expect(aiCtrl.getSnapshot().task).toMatchObject({ waitingCameraReturn: true });
    expect(arbitrator.getState().waitingCameraReturn).toBe(true);

    startExplain.mockClear();
    await vi.advanceTimersByTimeAsync(179_999);
    expect(arbitrator.isAiOwning()).toBe(true);

    // At 180s cap: ownership released, AI task cleared (does NOT re-claim on next 1s tick!)
    await vi.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    expect(arbitrator.isAiOwning()).toBe(false);
    expect(aiCtrl.getSnapshot().task).toBeNull();

    // Advance 2s (ticks happen, must NOT re-claim!)
    await vi.advanceTimersByTimeAsync(2_000);
    expect(arbitrator.isAiOwning()).toBe(false);
    expect(startExplain).not.toHaveBeenCalled();

    // Complete 3s grace period -> carousel resumes cleanly!
    await vi.advanceTimersByTimeAsync(1_000);
    await flushMicrotasks();
    expect(startExplain).toHaveBeenCalledTimes(1);
    expect(startExplain).toHaveBeenCalledWith(1, 'pid_1', '商品1号标题');

    // Verify resumeFromAiYieldNow() forces release and resumes after 3s grace
    arbitrator.claimAiOwnership({ linkIndex: 8, reason: '手动测试占用', waitingCameraReturn: true });
    expect(carousel.getSnapshot().status).toBe('yielded_to_ai');
    startExplain.mockClear();
    carousel.resumeFromAiYieldNow();
    expect(arbitrator.isAiOwning()).toBe(false);
    await vi.advanceTimersByTimeAsync(2_999);
    expect(startExplain).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    expect(startExplain).toHaveBeenCalledTimes(1);

    aiCtrl.destroy();
    carousel.destroy();
  });

  it('5. guards in-flight startExplain across yield/stop, pauses offline, and trips circuit breaker after 3 failures or captcha', async () => {
    let resolveStart!: (res: ExplainActionResult) => void;
    const startExplain = vi.fn(
      () =>
        new Promise<ExplainActionResult>((resolve) => {
          resolveStart = resolve;
        }),
    );
    const cancelExplain = vi.fn(async () => ({ ok: true, verified: true, message: 'ok' }));
    const arbitrator = new ExplainArbitrator();

    const ctrl = new ExplainCarouselController({
      initialConfig: makeCarouselConfig({
        singleMode: 'periodic',
        durationSec: 9,
        intervalSec: 10,
        multiEnabled: false,
      }),
      initialSingleLinkIndex: 1,
      initialLiveStatus: '直播中',
      arbitrator,
      startExplain,
      cancelExplain,
      detectCaptcha: () => null,
    });
    ctrl.setProducts([makeLiveProduct(1)]);
    ctrl.setRunning(true);
    await flushMicrotasks();

    // Yield while startExplain is still in flight
    arbitrator.claimAiOwnership({ linkIndex: 8, reason: '买家插队' });
    resolveStart({ ok: true, verified: true, message: 'late resolve' });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(cancelExplain).not.toHaveBeenCalled();
    expect(ctrl.getSnapshot().status).toBe('yielded_to_ai');
    ctrl.destroy();

    // Stop -> start while startExplain is still in flight resumes cleanly once stale promise resolves
    let resolveFirst!: (res: ExplainActionResult) => void;
    let callNum = 0;
    const restartStart = vi.fn(() => {
      callNum += 1;
      if (callNum === 1) {
        return new Promise<ExplainActionResult>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve({ ok: true, verified: true, message: 'restarted' });
    });
    const restartCtrl = new ExplainCarouselController({
      initialConfig: makeCarouselConfig({
        singleMode: 'periodic',
        durationSec: 9,
        intervalSec: 10,
        multiEnabled: false,
      }),
      initialSingleLinkIndex: 1,
      initialLiveStatus: '直播中',
      startExplain: restartStart,
      cancelExplain,
      detectCaptcha: () => null,
    });
    restartCtrl.setProducts([makeLiveProduct(1)]);
    restartCtrl.setRunning(true);
    await flushMicrotasks();
    restartCtrl.setRunning(false);
    restartCtrl.setRunning(true);
    expect(restartStart).toHaveBeenCalledTimes(1);
    resolveFirst({ ok: true, verified: true, message: 'stale' });
    await flushMicrotasks();
    expect(restartStart).toHaveBeenCalledTimes(2);
    restartCtrl.destroy();

    // Offline pause & resume
    const offStart = vi.fn(async () => ({ ok: true, verified: true, message: 'ok' }));
    const offCtrl = new ExplainCarouselController({
      initialConfig: makeCarouselConfig({
        singleMode: 'periodic',
        durationSec: 9,
        intervalSec: 10,
        multiEnabled: false,
      }),
      initialSingleLinkIndex: 1,
      initialLiveStatus: '未开播',
      startExplain: offStart,
      cancelExplain,
      detectCaptcha: () => null,
    });
    offCtrl.setProducts([makeLiveProduct(1)]);
    offCtrl.setRunning(true);
    await flushMicrotasks();
    expect(offCtrl.getSnapshot().status).toBe('paused_offline');
    expect(offStart).not.toHaveBeenCalled();

    offCtrl.setLiveStatus('直播中');
    await flushMicrotasks();
    expect(offStart).toHaveBeenCalledTimes(1);
    offCtrl.destroy();

    // 3 consecutive failures trip circuit breaker
    const failStart = vi.fn(async () => ({ ok: false, message: 'button missing' }));
    const onRunningChange = vi.fn();
    const failCtrl = new ExplainCarouselController({
      initialConfig: makeCarouselConfig({
        singleMode: 'periodic',
        durationSec: 9,
        intervalSec: 5,
        multiEnabled: false,
      }),
      initialSingleLinkIndex: 1,
      initialLiveStatus: '直播中',
      startExplain: failStart,
      cancelExplain,
      detectCaptcha: () => null,
      onRunningChange,
    });
    failCtrl.setProducts([makeLiveProduct(1)]);
    failCtrl.setRunning(true);
    await flushMicrotasks(); // fail 1
    await vi.advanceTimersByTimeAsync(5_000);
    await flushMicrotasks(); // fail 2
    await vi.advanceTimersByTimeAsync(5_000);
    await flushMicrotasks(); // fail 3 -> breaker!
    expect(failStart).toHaveBeenCalledTimes(3);
    expect(failCtrl.getSnapshot().status).toBe('error_paused');
    expect(failCtrl.getSnapshot().running).toBe(false);
    expect(onRunningChange).toHaveBeenCalledWith(false, 'circuit_breaker');
    failCtrl.destroy();

    // Captcha trips breaker immediately
    const capStart = vi.fn(async () => ({ ok: true, verified: true, message: 'ok' }));
    const capRunning = vi.fn();
    const capCtrl = new ExplainCarouselController({
      initialConfig: makeCarouselConfig({ multiEnabled: false }),
      initialSingleLinkIndex: 1,
      initialLiveStatus: '直播中',
      startExplain: capStart,
      cancelExplain,
      detectCaptcha: () => '.captcha_verify_container',
      onRunningChange: capRunning,
    });
    capCtrl.setProducts([makeLiveProduct(1)]);
    capCtrl.setRunning(true);
    await flushMicrotasks();
    expect(capStart).not.toHaveBeenCalled();
    expect(capCtrl.getSnapshot().status).toBe('error_paused');
    expect(capRunning).toHaveBeenCalledWith(false, 'captcha');
    capCtrl.destroy();
  });

  it('6. checkSceneChange suppresses clicking returnLink and yields cleanly when arbitrator.shouldSuppressAiAutoReturn() is true', async () => {
    const storeMem: Record<string, unknown> = {
      jjzl_auto_explain_config: {
        ...DEFAULT_AUTO_EXPLAIN_CONFIG,
        configVersion: 4,
        enabled: true,
        actionMode: 'countdown_5s',
        countdownSeconds: 5,
        holdSeconds: 60,
        cooldownSeconds: 5,
        autoReturnToDefault: true,
        waitForCameraReturn: true,
        defaultMainLinkIndex: 1,
        visionVerifyEnabled: true,
        sceneChangeWatchEnabled: true,
        sceneChangeThreshold: 30,
        sceneSettleThreshold: 10,
        minVisionConfidence: 0.78,
        autoCaptureHistoryRefs: false,
      },
    };
    const videoEl = { readyState: 4, videoWidth: 720, videoHeight: 1280, paused: false };
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn(async () => ({ ...storeMem })),
          set: vi.fn(async (patch: Record<string, unknown>) => {
            Object.assign(storeMem, patch);
          }),
        },
      },
    });
    vi.stubGlobal('document', {
      querySelector: (s: string) => (s === 'video' ? videoEl : null),
      querySelectorAll: () => [],
    });
    vi.stubGlobal('window', {
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });

    const sigProduct8 = Array.from({ length: 96 }, (_, i) => (i % 2 === 0 ? 40 : 90));
    const sigProduct1 = Array.from({ length: 96 }, (_, i) => (i % 2 === 0 ? 140 : 200));
    let currentSig: number[] = sigProduct8;
    const frameSpy = vi.spyOn(liveControlActions, 'captureLiveVideoFrame').mockImplementation(() => ({
      dataUrl: 'data:image/jpeg;base64,FRAME',
      width: 480,
      height: 640,
      signature: currentSig,
    }));
    const collageSpy = vi
      .spyOn(liveControlActions, 'buildProductReferenceCollage')
      .mockResolvedValue({ dataUrl: '', includedLinkIndices: [] });
    const clickSpy = vi
      .spyOn(liveControlActions, 'clickLiveControlExplainButton')
      .mockResolvedValue({ ok: true, verified: true, message: 'ok' });

    const arbitrator = new ExplainArbitrator();
    arbitrator.setInterleaveEnabled(true);
    arbitrator.setCarouselActive(true);
    expect(arbitrator.shouldSuppressAiAutoReturn()).toBe(true);

    const aiCtrl = new AutoExplainController({
      getStoreKey: () => 'store_scene',
      arbitrator,
      onSnapshot: () => {},
      onVisionVerify: async () => ({
        ok: true,
        detectedLinkIndex: 1,
        confidence: 0.92,
        topCandidates: [{ linkIndex: 1, score: 0.92 }],
        ambiguous: false,
        hasFullProduct: true,
        isOccluded: false,
        summary: 'camera back on 1',
        usedSource: 'vision',
      }),
    });
    await flushMicrotasks();
    const products = [1, 8].map((i) => makeLiveProduct(i, { isExplaining: i === 1 }));
    aiCtrl.setProducts(products);

    // Tick 1 establishes baseline signature for product 8
    await vi.advanceTimersByTimeAsync(3_000);
    await flushMicrotasks();

    // Buyer asks for link 8 -> countdown -> holding (returnLinkIndex = 1)
    aiCtrl.handleComment({
      id: 'c_scene',
      roomId: 'r1',
      roomTitle: 'room',
      author: '买家丁',
      text: '讲一下8号',
      isAnchor: false,
      isSystem: false,
      isQuestion: true,
      topics: ['看货展示'],
      timestamp: Date.now(),
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenLastCalledWith(8, 'pid_8', '商品8号标题');
    expect(arbitrator.isAiOwning()).toBe(true);

    // Establish baseline signature for product 8 after executeTaskClick resets baseline
    clickSpy.mockClear();
    await vi.advanceTimersByTimeAsync(3_000);
    await flushMicrotasks();

    // Camera returns to product 1 and settles across two scene checks
    currentSig = sigProduct1;
    await vi.advanceTimersByTimeAsync(6_000);
    await flushMicrotasks();

    expect(clickSpy).not.toHaveBeenCalled();
    expect(aiCtrl.getSnapshot().task).toBeNull();
    expect(arbitrator.isAiOwning()).toBe(false);
    expect(aiCtrl.getSnapshot().logs.some((l) => l.message.includes('跳过自动切回'))).toBe(true);

    aiCtrl.destroy();
    arbitrator.destroy();
    frameSpy.mockRestore();
    collageSpy.mockRestore();
  });

  it('7. does not let setProducts() hijack single-product lock during the 3s post-AI-yield grace window', async () => {
    const arbitrator = new ExplainArbitrator();
    const startExplain = vi.fn(async () => ({ ok: true, verified: true, message: 'ok' }));
    const cancelExplain = vi.fn(async () => ({ ok: true, verified: true, message: 'ok' }));

    const ctrl = new ExplainCarouselController({
      initialConfig: makeCarouselConfig({
        multiEnabled: false,
        singleMode: 'continuous',
        interleaveWithAiExplain: true,
      }),
      initialLiveStatus: '直播中',
      arbitrator,
      startExplain,
      cancelExplain,
      detectCaptcha: () => null,
    });

    // Lock initially onto link 1
    ctrl.setProducts([
      makeLiveProduct(1, { isExplaining: true }),
      makeLiveProduct(8, { isExplaining: false }),
    ]);
    ctrl.setRunning(true);
    await flushMicrotasks();
    expect(ctrl.getSnapshot().currentLinkIndex).toBe(1);

    // AI claims link 8 then releases into the 3s grace window while DOM still shows link 8 explaining
    arbitrator.claimAiOwnership({ linkIndex: 8, reason: '买家求讲 8号' });
    expect(ctrl.getSnapshot().status).toBe('yielded_to_ai');

    startExplain.mockClear();
    arbitrator.releaseAiOwnership();

    // During 3s grace window, stale DOM update arrives showing AI's link 8 still explaining
    await vi.advanceTimersByTimeAsync(1_000);
    ctrl.setProducts([
      makeLiveProduct(1, { isExplaining: false }),
      makeLiveProduct(8, { isExplaining: true }),
    ]);
    expect(ctrl.getSnapshot().currentLinkIndex).toBe(1);

    // After grace window completes, carousel resumes link 1 (NOT hijacked link 8!)
    await vi.advanceTimersByTimeAsync(2_000);
    await flushMicrotasks();
    expect(startExplain).toHaveBeenCalledTimes(1);
    expect(startExplain).toHaveBeenCalledWith(1, 'pid_1', '商品1号标题');
    expect(ctrl.getSnapshot().currentLinkIndex).toBe(1);

    // Once carousel resumed and confirmed link 1, a genuine manual switch to link 3 still updates lock
    ctrl.setProducts([
      makeLiveProduct(1, { isExplaining: false }),
      makeLiveProduct(3, { isExplaining: true }),
    ]);
    expect(ctrl.getSnapshot().currentLinkIndex).toBe(3);

    ctrl.destroy();
    arbitrator.destroy();
  });

  it('8. trips the 3-failure circuit breaker on 3 consecutive cancelExplain failures in periodic mode', async () => {
    const startExplain = vi.fn(async () => ({
      ok: true,
      alreadyExplaining: true,
      verified: true,
      message: 'already explaining',
    }));
    const cancelExplain = vi.fn(async () => ({
      ok: false,
      message: 'cancel button missing',
    }));
    const onRunningChange = vi.fn();

    const ctrl = new ExplainCarouselController({
      initialConfig: makeCarouselConfig({
        singleMode: 'periodic',
        durationSec: 9,
        intervalSec: 5,
        multiEnabled: false,
      }),
      initialSingleLinkIndex: 1,
      initialLiveStatus: '直播中',
      startExplain,
      cancelExplain,
      detectCaptcha: () => null,
      onRunningChange,
    });
    ctrl.setProducts([makeLiveProduct(1, { isExplaining: true })]);
    ctrl.setRunning(true);
    await flushMicrotasks();
    expect(startExplain).toHaveBeenCalledTimes(1);

    // Failure 1 after 9s hold
    await vi.advanceTimersByTimeAsync(9_000);
    await flushMicrotasks();
    expect(cancelExplain).toHaveBeenCalledTimes(1);
    expect(ctrl.getSnapshot().consecutiveFailures).toBe(1);

    // Failure 2 retries cancelExplain directly after 5s interval (NOT startExplain!)
    await vi.advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();
    expect(cancelExplain).toHaveBeenCalledTimes(2);
    expect(startExplain).toHaveBeenCalledTimes(1);
    expect(ctrl.getSnapshot().consecutiveFailures).toBe(2);

    // Failure 3 trips circuit breaker cleanly
    await vi.advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();
    expect(cancelExplain).toHaveBeenCalledTimes(3);
    expect(startExplain).toHaveBeenCalledTimes(1);
    expect(ctrl.getSnapshot().consecutiveFailures).toBe(3);
    expect(ctrl.getSnapshot().status).toBe('error_paused');
    expect(ctrl.getSnapshot().running).toBe(false);
    expect(onRunningChange).toHaveBeenCalledWith(false, 'circuit_breaker');

    ctrl.destroy();
  });

  it('9. preserves explicit single lock when setProducts reports a different explaining product and resolves once products load', async () => {
    const startExplain = vi.fn(async (linkIndex: number): Promise<ExplainActionResult> => ({
      ok: true,
      verified: true,
      message: `start ${linkIndex}`,
    }));
    const cancelExplain = vi.fn(async (): Promise<ExplainActionResult> => ({
      ok: true,
      verified: true,
      message: 'cancel',
    }));

    const ctrl = new ExplainCarouselController({
      initialConfig: makeCarouselConfig({
        multiEnabled: false,
        singleMode: 'continuous',
      }),
      initialSingleLinkIndex: 2,
      initialSingleProductId: 'pid_2',
      initialLiveStatus: '直播中',
      startExplain,
      cancelExplain,
      detectCaptcha: () => null,
    });

    // Products load after explicit lock was configured -> locks onto product 2 even though product 5 is explaining
    ctrl.setProducts([
      makeLiveProduct(1),
      makeLiveProduct(2, { isExplaining: false }),
      makeLiveProduct(5, { isExplaining: true }),
    ]);
    expect(ctrl.getSnapshot().currentLinkIndex).toBe(2);

    ctrl.setRunning(true);
    await flushMicrotasks();
    expect(startExplain).toHaveBeenCalledTimes(1);
    expect(startExplain).toHaveBeenLastCalledWith(2, 'pid_2', '商品2号标题');

    // Subsequent DOM/bridge update reports product 5 still explaining -> must NOT overwrite explicit lock #2!
    ctrl.setProducts([
      makeLiveProduct(1),
      makeLiveProduct(2, { isExplaining: false }),
      makeLiveProduct(5, { isExplaining: true }),
    ]);
    expect(ctrl.getSnapshot().currentLinkIndex).toBe(2);
    expect(ctrl.getSnapshot().currentProductId).toBe('pid_2');

    // 15s patrol must re-explain product 2, NOT product 5
    await vi.advanceTimersByTimeAsync(15_000);
    await flushMicrotasks();
    expect(startExplain).toHaveBeenCalledTimes(2);
    expect(startExplain).toHaveBeenLastCalledWith(2, 'pid_2', '商品2号标题');

    ctrl.destroy();
  });

  it('10. setSingleTarget() while running immediately cancels old timer and starts explaining the new locked product', async () => {
    const events: string[] = [];
    const startExplain = vi.fn(async (linkIndex: number): Promise<ExplainActionResult> => {
      events.push(`${Date.now()}:start:${linkIndex}`);
      return { ok: true, verified: true, message: `start ${linkIndex}` };
    });
    const cancelExplain = vi.fn(async (linkIndex?: number): Promise<ExplainActionResult> => {
      events.push(`${Date.now()}:cancel:${linkIndex}`);
      return { ok: true, verified: true, message: `cancel ${linkIndex}` };
    });

    const ctrl = new ExplainCarouselController({
      initialConfig: makeCarouselConfig({
        multiEnabled: false,
        singleMode: 'periodic',
        durationSec: 9,
        intervalSec: 10,
      }),
      initialSingleLinkIndex: 5,
      initialSingleProductId: 'pid_5',
      initialLiveStatus: '直播中',
      startExplain,
      cancelExplain,
      detectCaptcha: () => null,
    });
    ctrl.setProducts([
      makeLiveProduct(2),
      makeLiveProduct(5, { isExplaining: true }),
    ]);

    ctrl.setRunning(true);
    await flushMicrotasks();
    expect(events).toEqual(['1000000:start:5']);

    // Mid-hold at +4s, user changes locked single target to #2 while running
    await vi.advanceTimersByTimeAsync(4_000);
    ctrl.setSingleTarget(2, 'pid_2');
    await flushMicrotasks();

    // Immediately starts explaining #2 without waiting for old #5 timer
    expect(ctrl.getSnapshot().currentLinkIndex).toBe(2);
    expect(events).toEqual(['1000000:start:5', '1004000:start:2']);

    // Old #5 cancel timer at t=1009000 must NOT fire!
    await vi.advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();
    expect(events).toEqual(['1000000:start:5', '1004000:start:2']);

    // New #2 cancel timer fires at t=1004000 + 9000 = 1013000
    await vi.advanceTimersByTimeAsync(4_000);
    await flushMicrotasks();
    expect(events).toEqual(['1000000:start:5', '1004000:start:2', '1013000:cancel:2']);

    ctrl.destroy();
  });

  it('11. setSingleTarget(undefined, undefined) restores follow-current-explaining mode across manual switches', async () => {
    const startExplain = vi.fn(async (linkIndex: number): Promise<ExplainActionResult> => ({
      ok: true,
      verified: true,
      message: `start ${linkIndex}`,
    }));
    const cancelExplain = vi.fn(async (): Promise<ExplainActionResult> => ({
      ok: true,
      verified: true,
      message: 'cancel',
    }));

    const ctrl = new ExplainCarouselController({
      initialConfig: makeCarouselConfig({
        multiEnabled: false,
        singleMode: 'continuous',
      }),
      initialSingleLinkIndex: 2,
      initialSingleProductId: 'pid_2',
      initialLiveStatus: '直播中',
      startExplain,
      cancelExplain,
      detectCaptcha: () => null,
    });

    ctrl.setProducts([
      makeLiveProduct(1),
      makeLiveProduct(2),
      makeLiveProduct(4, { isExplaining: true }),
      makeLiveProduct(5),
    ]);
    ctrl.setRunning(true);
    await flushMicrotasks();
    expect(ctrl.getSnapshot().currentLinkIndex).toBe(2);

    // Clear explicit lock -> restores follow-current-explaining (#4 is currently explaining)
    ctrl.setSingleTarget(undefined, undefined);
    await flushMicrotasks();
    expect(ctrl.getSnapshot().currentLinkIndex).toBe(4);

    // Operator manually switches to #5 -> controller follows #5
    ctrl.setProducts([
      makeLiveProduct(1),
      makeLiveProduct(2),
      makeLiveProduct(4, { isExplaining: false }),
      makeLiveProduct(5, { isExplaining: true }),
    ]);
    expect(ctrl.getSnapshot().currentLinkIndex).toBe(5);

    // Operator manually switches again to #1 -> controller continues following #1
    ctrl.setProducts([
      makeLiveProduct(1, { isExplaining: true }),
      makeLiveProduct(2),
      makeLiveProduct(4),
      makeLiveProduct(5, { isExplaining: false }),
    ]);
    expect(ctrl.getSnapshot().currentLinkIndex).toBe(1);

    ctrl.destroy();
  });

  it('12. toggling multiEnabled or singleMode via updateConfig while running does not deadlock and rotates immediately', async () => {
    const events: string[] = [];
    const startExplain = vi.fn(async (linkIndex: number): Promise<ExplainActionResult> => {
      events.push(`${Date.now()}:start:${linkIndex}`);
      return { ok: true, verified: true, message: `start ${linkIndex}` };
    });
    const cancelExplain = vi.fn(async (linkIndex?: number): Promise<ExplainActionResult> => {
      events.push(`${Date.now()}:cancel:${linkIndex}`);
      return { ok: true, verified: true, message: `cancel ${linkIndex}` };
    });

    const ctrl = new ExplainCarouselController({
      initialConfig: makeCarouselConfig({
        multiEnabled: false,
        singleMode: 'continuous',
        durationSec: 10,
        intervalSec: 5,
        selectionMode: 'by_index',
        selectedIndices: [1, 2],
      }),
      initialLiveStatus: '直播中',
      startExplain,
      cancelExplain,
      detectCaptcha: () => null,
    });
    ctrl.setProducts([
      makeLiveProduct(1, { isExplaining: true }),
      makeLiveProduct(2, { isExplaining: false }),
    ]);

    // Start in single continuous mode -> schedules 15s patrol timer
    ctrl.setRunning(true);
    await flushMicrotasks();
    expect(ctrl.getSnapshot().status).toBe('running');
    expect(events).toEqual([]);

    // Switch to multi-product rotation while running -> must NOT deadlock when old patrol timer expires
    ctrl.updateConfig(
      makeCarouselConfig({
        multiEnabled: true,
        singleMode: 'continuous',
        durationSec: 10,
        intervalSec: 5,
        selectionMode: 'by_index',
        selectedIndices: [1, 2],
      }),
    );
    await flushMicrotasks();
    expect(events).toEqual(['1000000:start:1']);

    // Advance 10s -> advances to product 2
    await vi.advanceTimersByTimeAsync(10_000);
    await flushMicrotasks();
    expect(events).toEqual(['1000000:start:1', '1010000:start:2']);

    // Switch from continuous to periodic while running -> cancels old timer and runs periodic hold+cancel
    ctrl.updateConfig(
      makeCarouselConfig({
        multiEnabled: true,
        singleMode: 'periodic',
        durationSec: 8,
        intervalSec: 4,
        selectionMode: 'by_index',
        selectedIndices: [1, 2],
      }),
    );
    await flushMicrotasks();
    expect(events).toEqual(['1000000:start:1', '1010000:start:2', '1010000:start:2']);

    await vi.advanceTimersByTimeAsync(8_000);
    await flushMicrotasks();
    expect(events).toEqual([
      '1000000:start:1',
      '1010000:start:2',
      '1010000:start:2',
      '1018000:cancel:2',
    ]);

    ctrl.destroy();
  });

  it('13. treats 已下播 / 已结束 as offline and ignores undefined/empty liveStatus without falsely resuming paused_offline', async () => {
    const startExplain = vi.fn(async () => ({ ok: true, verified: true, message: 'ok' }));
    const cancelExplain = vi.fn(async () => ({ ok: true, verified: true, message: 'ok' }));

    const ctrl = new ExplainCarouselController({
      initialConfig: makeCarouselConfig({
        singleMode: 'periodic',
        durationSec: 9,
        intervalSec: 10,
        multiEnabled: false,
      }),
      initialSingleLinkIndex: 1,
      initialLiveStatus: '已下播',
      startExplain,
      cancelExplain,
      detectCaptcha: () => null,
    });
    ctrl.setProducts([makeLiveProduct(1)]);
    ctrl.setRunning(true);
    await flushMicrotasks();
    expect(ctrl.getSnapshot().status).toBe('paused_offline');
    expect(startExplain).not.toHaveBeenCalled();

    // Transient undefined/empty liveStatus must NOT resume paused_offline
    ctrl.setLiveStatus(undefined);
    ctrl.setLiveStatus('');
    await flushMicrotasks();
    expect(ctrl.getSnapshot().status).toBe('paused_offline');
    expect(startExplain).not.toHaveBeenCalled();

    // Resume on 直播中, then pause on 已结束
    ctrl.setLiveStatus('直播中');
    await flushMicrotasks();
    expect(startExplain).toHaveBeenCalledTimes(1);

    ctrl.setLiveStatus('已结束');
    await flushMicrotasks();
    expect(ctrl.getSnapshot().status).toBe('paused_offline');

    ctrl.setLiveStatus(undefined);
    await vi.advanceTimersByTimeAsync(20_000);
    await flushMicrotasks();
    expect(ctrl.getSnapshot().status).toBe('paused_offline');
    expect(startExplain).toHaveBeenCalledTimes(1);

    ctrl.destroy();
  });

  it('14. AutoExplainController clears task and releases ExplainArbitrator when follow-up click fails or verifying stalls >35s', async () => {
    const storeMem: Record<string, unknown> = {
      jjzl_auto_explain_config: {
        ...DEFAULT_AUTO_EXPLAIN_CONFIG,
        configVersion: 4,
        enabled: true,
        actionMode: 'auto',
        countdownSeconds: 0,
        holdSeconds: 15,
        cooldownSeconds: 5,
        autoReturnToDefault: true,
        waitForCameraReturn: false,
        defaultMainLinkIndex: 1,
        visionVerifyEnabled: true,
        sceneChangeWatchEnabled: false,
        autoCaptureHistoryRefs: false,
      },
    };
    const videoEl = { readyState: 4, videoWidth: 720, videoHeight: 1280, paused: false };
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn(async () => ({ ...storeMem })),
          set: vi.fn(async (patch: Record<string, unknown>) => {
            Object.assign(storeMem, patch);
          }),
        },
      },
    });
    vi.stubGlobal('document', {
      querySelector: (s: string) => (s === 'video' ? videoEl : null),
      querySelectorAll: () => [],
    });
    vi.stubGlobal('window', {
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });

    const frameSpy = vi.spyOn(liveControlActions, 'captureLiveVideoFrame').mockReturnValue({
      dataUrl: 'data:image/jpeg;base64,FRAME',
      width: 480,
      height: 640,
      signature: Array.from({ length: 96 }, () => 120),
    });
    const collageSpy = vi
      .spyOn(liveControlActions, 'buildProductReferenceCollage')
      .mockResolvedValue({ dataUrl: '', includedLinkIndices: [] });

    // First click (link 2) succeeds, follow-up click (link 4) fails, return click (link 1) succeeds
    const clickSpy = vi
      .spyOn(liveControlActions, 'clickLiveControlExplainButton')
      .mockImplementation(async (linkIndex: number) => {
        if (linkIndex === 4) {
          return { ok: false, message: '4号按钮不存在' };
        }
        return { ok: true, verified: true, message: `ok ${linkIndex}` };
      });

    const arbitrator = new ExplainArbitrator();
    const hungVisionResolvers: Array<() => void> = [];
    let hangVision = false;

    const aiCtrl = new AutoExplainController({
      getStoreKey: () => 'store_fail',
      arbitrator,
      onSnapshot: () => {},
      onVisionVerify: async () => {
        if (hangVision) {
          await new Promise<void>((resolve) => {
            hungVisionResolvers.push(resolve);
          });
        }
        return {
          ok: true,
          detectedLinkIndex: 4,
          confidence: 0.95,
          topCandidates: [{ linkIndex: 4, score: 0.95 }],
          ambiguous: false,
          hasFullProduct: true,
          isOccluded: false,
          summary: 'follow-up 4',
          usedSource: 'vision',
        };
      },
    });
    await flushMicrotasks();
    aiCtrl.setProducts([1, 2, 4].map((i) => makeLiveProduct(i, { isExplaining: i === 1 })));

    // Buyer asks for "2，4号": primary=2, followUp=[4]
    aiCtrl.handleComment({
      id: 'c_followup_fail',
      roomId: 'r1',
      roomTitle: 'room',
      author: '买家戊',
      text: '看一下2，4号',
      isAnchor: false,
      isSystem: false,
      isQuestion: true,
      topics: ['看货展示'],
      timestamp: Date.now(),
    });
    await flushMicrotasks();
    expect(clickSpy).toHaveBeenCalledWith(2, 'pid_2', '商品2号标题');
    expect(arbitrator.isAiOwning()).toBe(true);

    // Hold expires -> performReturnToDefault -> tries follow-up 4 (fails!) -> falls through to return link 1 & releases arbitrator
    await vi.advanceTimersByTimeAsync(15_000);
    await flushMicrotasks();
    expect(clickSpy).toHaveBeenCalledWith(4, 'pid_4', '商品4号标题');
    expect(clickSpy).toHaveBeenCalledWith(1, 'pid_1', '商品1号标题');
    expect(aiCtrl.getSnapshot().task).toBeNull();
    expect(arbitrator.isAiOwning()).toBe(false);

    // Scenario B: verifying hangs -> 35s stuck-verifying guard in onTick clears task & releases arbitrator
    hangVision = true;
    await vi.advanceTimersByTimeAsync(6_000);
    aiCtrl.handleComment({
      id: 'c_hang_verify',
      roomId: 'r1',
      roomTitle: 'room',
      author: '买家己',
      text: '讲一下2号',
      isAnchor: false,
      isSystem: false,
      isQuestion: true,
      topics: ['看货展示'],
      timestamp: Date.now(),
    });
    await flushMicrotasks();
    expect(arbitrator.isAiOwning()).toBe(true);

    // Hold expires -> enters verifying phase and hangs inside onVisionVerify
    await vi.advanceTimersByTimeAsync(15_000);
    await flushMicrotasks();
    expect(aiCtrl.getSnapshot().task?.phase).toBe('verifying');
    expect(arbitrator.isAiOwning()).toBe(true);

    // Advance 35s -> verifying cap clears task and releases arbitrator
    await vi.advanceTimersByTimeAsync(35_000);
    await flushMicrotasks();
    expect(aiCtrl.getSnapshot().task).toBeNull();
    expect(arbitrator.isAiOwning()).toBe(false);

    for (const resolve of hungVisionResolvers) {
      resolve();
    }
    await flushMicrotasks();
    aiCtrl.destroy();
    arbitrator.destroy();
    frameSpy.mockRestore();
    collageSpy.mockRestore();
  });

  it('15. AutoExplainController 30s onVisionVerify timeout releases ticking & verifyingVision and discards stale confirm proposal after cancelTask', async () => {
    const storeMem: Record<string, unknown> = {
      jjzl_auto_explain_config: {
        ...DEFAULT_AUTO_EXPLAIN_CONFIG,
        configVersion: 4,
        enabled: true,
        actionMode: 'auto',
        countdownSeconds: 0,
        holdSeconds: 15,
        cooldownSeconds: 2,
        autoReturnToDefault: true,
        waitForCameraReturn: false,
        defaultMainLinkIndex: 1,
        visionVerifyEnabled: true,
        sceneChangeWatchEnabled: false,
        autoCaptureHistoryRefs: false,
      },
    };
    const videoEl = { readyState: 4, videoWidth: 720, videoHeight: 1280, paused: false };
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn(async () => ({ ...storeMem })),
          set: vi.fn(async (patch: Record<string, unknown>) => {
            Object.assign(storeMem, patch);
          }),
        },
      },
    });
    vi.stubGlobal('document', {
      querySelector: (s: string) => (s === 'video' ? videoEl : null),
      querySelectorAll: () => [],
    });
    vi.stubGlobal('window', {
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });

    const frameSpy = vi.spyOn(liveControlActions, 'captureLiveVideoFrame').mockReturnValue({
      dataUrl: 'data:image/jpeg;base64,FRAME',
      width: 480,
      height: 640,
      signature: Array.from({ length: 96 }, () => 120),
    });
    const collageSpy = vi
      .spyOn(liveControlActions, 'buildProductReferenceCollage')
      .mockResolvedValue({ dataUrl: '', includedLinkIndices: [] });
    const clickSpy = vi
      .spyOn(liveControlActions, 'clickLiveControlExplainButton')
      .mockResolvedValue({ ok: true, verified: true, message: 'ok' });

    const arbitrator = new ExplainArbitrator();
    const pendingVisionResolvers: Array<(v: {
      ok: boolean;
      detectedLinkIndex: number | null;
      confidence: number;
      topCandidates: Array<{ linkIndex: number; score: number }>;
      ambiguous: boolean;
      hasFullProduct: boolean;
      isOccluded: boolean;
      summary: string;
      usedSource: 'vision';
    }) => void> = [];

    const aiCtrl = new AutoExplainController({
      getStoreKey: () => 'store_timeout',
      arbitrator,
      onSnapshot: () => {},
      onVisionVerify: () =>
        new Promise((resolve) => {
          pendingVisionResolvers.push(resolve);
        }),
    });
    await flushMicrotasks();
    aiCtrl.setProducts([1, 2, 4].map((i) => makeLiveProduct(i, { isExplaining: i === 1 })));

    // Part A: tryOpenDanmakuTargetConfirm discards stale proposal if task is canceled mid-await
    aiCtrl.handleComment({
      id: 'c_cancel_confirm',
      roomId: 'r1',
      roomTitle: 'room',
      author: '买家庚',
      text: '看一下2号',
      isAnchor: false,
      isSystem: false,
      isQuestion: true,
      topics: ['看货展示'],
      timestamp: Date.now(),
    });
    await flushMicrotasks();
    expect(clickSpy).toHaveBeenCalledWith(2, 'pid_2', '商品2号标题');

    // After 3s tick, tryOpenDanmakuTargetConfirm enters onVisionVerify
    await vi.advanceTimersByTimeAsync(3_000);
    await flushMicrotasks();
    expect(pendingVisionResolvers).toHaveLength(1);
    expect(aiCtrl.getSnapshot().verifyingVision).toBe(true);

    // Operator cancels task while onVisionVerify is still pending
    aiCtrl.cancelTask();
    expect(aiCtrl.getSnapshot().task).toBeNull();
    expect(aiCtrl.getSnapshot().verifyingVision).toBe(false);

    // Late resolution must NOT create a stale proposal or re-flip verifyingVision
    pendingVisionResolvers.shift()!({
      ok: true,
      detectedLinkIndex: 2,
      confidence: 0.95,
      topCandidates: [{ linkIndex: 2, score: 0.95 }],
      ambiguous: false,
      hasFullProduct: true,
      isOccluded: false,
      summary: 'late confirm',
      usedSource: 'vision',
    });
    await flushMicrotasks();
    expect(aiCtrl.getSnapshot().proposal).toBeNull();
    expect(aiCtrl.getSnapshot().verifyingVision).toBe(false);

    // Part B: 30s onVisionVerify timeout releases ticking & verifyingVision cleanly
    await vi.advanceTimersByTimeAsync(3_000);
    aiCtrl.handleComment({
      id: 'c_timeout_verify',
      roomId: 'r1',
      roomTitle: 'room',
      author: '买家辛',
      text: '讲一下4号',
      isAnchor: false,
      isSystem: false,
      isQuestion: true,
      topics: ['看货展示'],
      timestamp: Date.now(),
    });
    await flushMicrotasks();

    // After 3s tick, tryOpenDanmakuTargetConfirm hangs inside onVisionVerify (never resolves)
    await vi.advanceTimersByTimeAsync(3_000);
    await flushMicrotasks();
    expect(pendingVisionResolvers).toHaveLength(1);
    expect(aiCtrl.getSnapshot().verifyingVision).toBe(true);

    // Advance 30s -> evaluateFrame 30s timeout resolves, releasing verifyingVision & onTick()'s ticking lock
    await vi.advanceTimersByTimeAsync(30_000);
    await flushMicrotasks();
    expect(aiCtrl.getSnapshot().verifyingVision).toBe(false);

    // Subsequent tick must be able to run (proving ticking was released) and enter verifying/return
    clickSpy.mockClear();
    await vi.advanceTimersByTimeAsync(1_000);
    await flushMicrotasks();
    // Hold already expired during the 30s wait -> next tick enters performReturnToDefault -> triggers a 2nd onVisionVerify
    expect(pendingVisionResolvers).toHaveLength(2);

    // Advance another 30s -> 2nd verify times out -> falls back to clicking return link 1 and completes task
    await vi.advanceTimersByTimeAsync(30_000);
    await flushMicrotasks();
    expect(clickSpy).toHaveBeenCalledWith(1, 'pid_1', '商品1号标题');
    expect(aiCtrl.getSnapshot().verifyingVision).toBe(false);
    expect(aiCtrl.getSnapshot().task).toBeNull();
    expect(arbitrator.isAiOwning()).toBe(false);

    aiCtrl.destroy();
    arbitrator.destroy();
    frameSpy.mockRestore();
    collageSpy.mockRestore();
  });

  it('16. periodic follow mode resets hold timer to full durationSec on manual switch (holding & waiting) and never clicks Link 1 again', async () => {
    const events: string[] = [];
    const startExplain = vi.fn(async (linkIndex: number): Promise<ExplainActionResult> => {
      events.push(`${Date.now()}:start:${linkIndex}`);
      return { ok: true, verified: true, message: `start ${linkIndex}` };
    });
    const cancelExplain = vi.fn(async (linkIndex?: number): Promise<ExplainActionResult> => {
      events.push(`${Date.now()}:cancel:${linkIndex}`);
      return { ok: true, verified: true, message: `cancel ${linkIndex}` };
    });

    const ctrl = new ExplainCarouselController({
      initialConfig: makeCarouselConfig({
        multiEnabled: false,
        singleMode: 'periodic',
        durationSec: 9,
        intervalSec: 10,
      }),
      initialLiveStatus: '直播中',
      startExplain,
      cancelExplain,
      detectCaptcha: () => null,
    });
    ctrl.setProducts([
      makeLiveProduct(1, { isExplaining: true }),
      makeLiveProduct(2, { isExplaining: false }),
      makeLiveProduct(3, { isExplaining: false }),
    ]);

    ctrl.setRunning(true);
    await flushMicrotasks();
    expect(events).toEqual(['1000000:start:1']);

    // Part A: Mid-hold at +4s, user manually clicks Link 2 -> resets full 9s hold (to t=1013000)
    await vi.advanceTimersByTimeAsync(4_000);
    ctrl.setProducts([
      makeLiveProduct(1, { isExplaining: false }),
      makeLiveProduct(2, { isExplaining: true }),
      makeLiveProduct(3, { isExplaining: false }),
    ]);
    expect(ctrl.getSnapshot().currentLinkIndex).toBe(2);
    expect(ctrl.getSnapshot().phase).toBe('holding');

    // Old Link 1 cancel at t=1009000 must NOT fire
    await vi.advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();
    expect(events).toEqual(['1000000:start:1']);

    // Link 2 cancels at t=1013000, waits 10s, then starts Link 2 at t=1023000 (never Link 1!)
    await vi.advanceTimersByTimeAsync(4_000);
    await flushMicrotasks();
    expect(events).toEqual(['1000000:start:1', '1013000:cancel:2']);

    await vi.advanceTimersByTimeAsync(10_000);
    await flushMicrotasks();
    expect(events).toEqual(['1000000:start:1', '1013000:cancel:2', '1023000:start:2']);

    // Part B: Link 2 cancels at t=1032000 and enters 10s waiting; at t=1035000 user manually clicks Link 3
    await vi.advanceTimersByTimeAsync(9_000);
    await flushMicrotasks();
    expect(events).toEqual([
      '1000000:start:1',
      '1013000:cancel:2',
      '1023000:start:2',
      '1032000:cancel:2',
    ]);
    expect(ctrl.getSnapshot().phase).toBe('waiting');

    await vi.advanceTimersByTimeAsync(3_000); // t=1035000
    ctrl.setProducts([
      makeLiveProduct(1, { isExplaining: false }),
      makeLiveProduct(2, { isExplaining: false }),
      makeLiveProduct(3, { isExplaining: true }),
    ]);
    expect(ctrl.getSnapshot().currentLinkIndex).toBe(3);
    expect(ctrl.getSnapshot().phase).toBe('holding');

    // Old Link 2 wait timer at t=1042000 must NOT fire
    await vi.advanceTimersByTimeAsync(7_000);
    await flushMicrotasks();
    expect(events).toEqual([
      '1000000:start:1',
      '1013000:cancel:2',
      '1023000:start:2',
      '1032000:cancel:2',
    ]);

    // Link 3 cancels at t=1035000+9000=1044000, then starts Link 3 at t=1054000
    await vi.advanceTimersByTimeAsync(2_000);
    await flushMicrotasks();
    expect(events).toEqual([
      '1000000:start:1',
      '1013000:cancel:2',
      '1023000:start:2',
      '1032000:cancel:2',
      '1044000:cancel:3',
    ]);

    await vi.advanceTimersByTimeAsync(10_000);
    await flushMicrotasks();
    expect(events).toEqual([
      '1000000:start:1',
      '1013000:cancel:2',
      '1023000:start:2',
      '1032000:cancel:2',
      '1044000:cancel:3',
      '1054000:start:3',
    ]);
    ctrl.destroy();
  });

  it('17. race-window protection via detectLiveDomExplaining adopts Link 2 before start/cancel clicks even when setProducts has not fired yet', async () => {
    // Scenario A: waiting timer expires while DOM already switched to Link 2
    const waitEvents: string[] = [];
    let domExplaining: { linkIndex: number; title?: string } | null = {
      linkIndex: 1,
      title: '商品1号标题',
    };
    const waitCtrl = new ExplainCarouselController({
      initialConfig: makeCarouselConfig({
        multiEnabled: false,
        singleMode: 'periodic',
        durationSec: 9,
        intervalSec: 10,
      }),
      initialLiveStatus: '直播中',
      startExplain: async (linkIndex) => {
        waitEvents.push(`${Date.now()}:start:${linkIndex}`);
        domExplaining = { linkIndex, title: `商品${linkIndex}号标题` };
        return { ok: true, verified: true, message: `start ${linkIndex}` };
      },
      cancelExplain: async (linkIndex) => {
        waitEvents.push(`${Date.now()}:cancel:${linkIndex}`);
        domExplaining = null;
        return { ok: true, verified: true, message: `cancel ${linkIndex}` };
      },
      detectLiveDomExplaining: () => domExplaining,
      detectCaptcha: () => null,
    });
    waitCtrl.setProducts([
      makeLiveProduct(1, { isExplaining: true }),
      makeLiveProduct(2, { isExplaining: false }),
    ]);

    waitCtrl.setRunning(true);
    await flushMicrotasks();
    expect(waitEvents).toEqual(['1000000:start:1']);

    // 9s hold -> cancel Link 1 -> enters 10s wait (until t=1019000)
    await vi.advanceTimersByTimeAsync(9_000);
    await flushMicrotasks();
    expect(waitEvents).toEqual(['1000000:start:1', '1009000:cancel:1']);

    // Right before wait expires, human clicks Link 2 in DOM (setProducts has NOT fired!)
    domExplaining = { linkIndex: 2, title: '商品2号标题' };
    await vi.advanceTimersByTimeAsync(10_000); // t=1019000
    await flushMicrotasks();

    // Must NOT call startExplain(1); adopts Link 2 and holds for 9s
    expect(waitEvents).toEqual(['1000000:start:1', '1009000:cancel:1']);
    expect(waitCtrl.getSnapshot().currentLinkIndex).toBe(2);
    expect(waitCtrl.getSnapshot().phase).toBe('holding');

    // At t=1028000 cancels Link 2, at t=1038000 starts Link 2
    await vi.advanceTimersByTimeAsync(9_000);
    await flushMicrotasks();
    expect(waitEvents).toEqual(['1000000:start:1', '1009000:cancel:1', '1028000:cancel:2']);

    await vi.advanceTimersByTimeAsync(10_000);
    await flushMicrotasks();
    expect(waitEvents).toEqual([
      '1000000:start:1',
      '1009000:cancel:1',
      '1028000:cancel:2',
      '1038000:start:2',
    ]);
    waitCtrl.destroy();

    // Scenario B: holding timer expires while DOM already switched to Link 2 (before setProducts fires)
    vi.setSystemTime(2_000_000);
    const holdEvents: string[] = [];
    let holdDom: { linkIndex: number; title?: string } | null = {
      linkIndex: 1,
      title: '商品1号标题',
    };
    const holdCtrl = new ExplainCarouselController({
      initialConfig: makeCarouselConfig({
        multiEnabled: false,
        singleMode: 'periodic',
        durationSec: 9,
        intervalSec: 10,
      }),
      initialLiveStatus: '直播中',
      startExplain: async (linkIndex) => {
        holdEvents.push(`${Date.now()}:start:${linkIndex}`);
        holdDom = { linkIndex, title: `商品${linkIndex}号标题` };
        return { ok: true, verified: true, message: `start ${linkIndex}` };
      },
      cancelExplain: async (linkIndex) => {
        holdEvents.push(`${Date.now()}:cancel:${linkIndex}`);
        holdDom = null;
        return { ok: true, verified: true, message: `cancel ${linkIndex}` };
      },
      detectLiveDomExplaining: () => holdDom,
      detectCaptcha: () => null,
    });
    holdCtrl.setProducts([
      makeLiveProduct(1, { isExplaining: true }),
      makeLiveProduct(2, { isExplaining: false }),
    ]);

    holdCtrl.setRunning(true);
    await flushMicrotasks();
    expect(holdEvents).toEqual(['2000000:start:1']);

    // At t=2008500 human clicks Link 2 in DOM; setProducts hasn't fired when 9s hold expires at t=2009000
    await vi.advanceTimersByTimeAsync(8_500);
    holdDom = { linkIndex: 2, title: '商品2号标题' };
    await vi.advanceTimersByTimeAsync(500); // t=2009000
    await flushMicrotasks();

    // Must NOT call cancelExplain(1); adopts Link 2 and holds for a fresh 9s (to t=2018000)
    expect(holdEvents).toEqual(['2000000:start:1']);
    expect(holdCtrl.getSnapshot().currentLinkIndex).toBe(2);
    expect(holdCtrl.getSnapshot().phase).toBe('holding');

    await vi.advanceTimersByTimeAsync(9_000); // t=2018000
    await flushMicrotasks();
    expect(holdEvents).toEqual(['2000000:start:1', '2018000:cancel:2']);

    await vi.advanceTimersByTimeAsync(10_000); // t=2028000
    await flushMicrotasks();
    expect(holdEvents).toEqual(['2000000:start:1', '2018000:cancel:2', '2028000:start:2']);
    holdCtrl.destroy();
  });

  it('18. standby (running === false) follow mode immediately reflects manual switches in snapshot.currentLinkIndex', () => {
    const snapshots: ExplainCarouselRuntimeSnapshot[] = [];
    const ctrl = new ExplainCarouselController({
      initialConfig: makeCarouselConfig({
        multiEnabled: false,
        singleMode: 'periodic',
      }),
      initialLiveStatus: '直播中',
      onSnapshot: (snap) => snapshots.push(snap),
    });

    ctrl.setProducts([
      makeLiveProduct(1, { isExplaining: true }),
      makeLiveProduct(2, { isExplaining: false }),
    ]);
    expect(ctrl.getSnapshot().running).toBe(false);
    expect(ctrl.getSnapshot().currentLinkIndex).toBe(1);
    expect(ctrl.getSnapshot().currentTitle).toBe('商品1号标题');

    // Manually switch to Link 2 while still in standby
    ctrl.setProducts([
      makeLiveProduct(1, { isExplaining: false }),
      makeLiveProduct(2, { isExplaining: true }),
    ]);
    expect(ctrl.getSnapshot().running).toBe(false);
    expect(ctrl.getSnapshot().currentLinkIndex).toBe(2);
    expect(ctrl.getSnapshot().currentTitle).toBe('商品2号标题');
    expect(snapshots[snapshots.length - 1]?.currentLinkIndex).toBe(2);
    ctrl.destroy();
  });

  it('19. explicit single lock (setSingleTarget(1)) is never overridden by setProducts or detectLiveDomExplaining', async () => {
    const events: string[] = [];
    const ctrl = new ExplainCarouselController({
      initialConfig: makeCarouselConfig({
        multiEnabled: false,
        singleMode: 'periodic',
        durationSec: 9,
        intervalSec: 10,
      }),
      initialLiveStatus: '直播中',
      startExplain: async (linkIndex) => {
        events.push(`${Date.now()}:start:${linkIndex}`);
        return { ok: true, verified: true, message: `start ${linkIndex}` };
      },
      cancelExplain: async (linkIndex) => {
        events.push(`${Date.now()}:cancel:${linkIndex}`);
        return { ok: true, verified: true, message: `cancel ${linkIndex}` };
      },
      detectLiveDomExplaining: () => ({ linkIndex: 2, title: '商品2号标题' }),
      detectCaptcha: () => null,
    });

    ctrl.setProducts([
      makeLiveProduct(1, { isExplaining: false }),
      makeLiveProduct(2, { isExplaining: true }),
    ]);
    ctrl.setSingleTarget(1, 'pid_1');
    expect(ctrl.getSnapshot().currentLinkIndex).toBe(1);

    // Standby update reporting Link 2 explaining must NOT override explicit lock #1
    ctrl.setProducts([
      makeLiveProduct(1, { isExplaining: false }),
      makeLiveProduct(2, { isExplaining: true }),
    ]);
    expect(ctrl.getSnapshot().currentLinkIndex).toBe(1);

    ctrl.setRunning(true);
    await flushMicrotasks();
    expect(events).toEqual(['1000000:start:1']);

    // Mid-hold update + live DOM reporting Link 2 must NOT override explicit lock #1
    await vi.advanceTimersByTimeAsync(4_000);
    ctrl.setProducts([
      makeLiveProduct(1, { isExplaining: false }),
      makeLiveProduct(2, { isExplaining: true }),
    ]);
    expect(ctrl.getSnapshot().currentLinkIndex).toBe(1);

    await vi.advanceTimersByTimeAsync(5_000); // t=1009000 -> cancels Link 1
    await flushMicrotasks();
    expect(events).toEqual(['1000000:start:1', '1009000:cancel:1']);

    await vi.advanceTimersByTimeAsync(10_000); // t=1019000 -> starts Link 1 again
    await flushMicrotasks();
    expect(events).toEqual(['1000000:start:1', '1009000:cancel:1', '1019000:start:1']);
    ctrl.destroy();
  });

  it('20. AI-yield grace protection blocks detectLiveDomExplaining from hijacking Link 1 to AI Link 8', async () => {
    const arbitrator = new ExplainArbitrator();
    const startExplain = vi.fn(async (linkIndex: number): Promise<ExplainActionResult> => ({
      ok: true,
      verified: true,
      message: `start ${linkIndex}`,
    }));
    const cancelExplain = vi.fn(async (linkIndex?: number): Promise<ExplainActionResult> => ({
      ok: true,
      verified: true,
      message: `cancel ${linkIndex}`,
    }));

    let domExplaining: { linkIndex: number; title?: string } | null = {
      linkIndex: 1,
      title: '商品1号标题',
    };

    const ctrl = new ExplainCarouselController({
      initialConfig: makeCarouselConfig({
        multiEnabled: false,
        singleMode: 'periodic',
        durationSec: 9,
        intervalSec: 10,
        interleaveWithAiExplain: true,
      }),
      initialLiveStatus: '直播中',
      arbitrator,
      startExplain,
      cancelExplain,
      detectLiveDomExplaining: () => domExplaining,
      detectCaptcha: () => null,
    });

    ctrl.setProducts([
      makeLiveProduct(1, { isExplaining: true }),
      makeLiveProduct(2, { isExplaining: false }),
      makeLiveProduct(8, { isExplaining: false }),
    ]);
    ctrl.setRunning(true);
    await flushMicrotasks();
    expect(startExplain).toHaveBeenCalledTimes(1);
    expect(startExplain).toHaveBeenLastCalledWith(1, 'pid_1', '商品1号标题');

    // AI claims Link 8 -> DOM flips to Link 8
    arbitrator.claimAiOwnership({ linkIndex: 8, reason: '买家求讲 8号' });
    domExplaining = { linkIndex: 8, title: '商品8号标题' };
    expect(ctrl.getSnapshot().status).toBe('yielded_to_ai');

    // AI releases ownership -> enters 3s grace while DOM STILL shows Link 8 explaining
    startExplain.mockClear();
    arbitrator.releaseAiOwnership();
    await vi.advanceTimersByTimeAsync(1_000);
    ctrl.setProducts([
      makeLiveProduct(1, { isExplaining: false }),
      makeLiveProduct(2, { isExplaining: false }),
      makeLiveProduct(8, { isExplaining: true }),
    ]);
    expect(ctrl.getSnapshot().currentLinkIndex).toBe(1);

    // Grace expires while DOM still reports Link 8 -> awaitingPostYieldStart prevents hijacking!
    await vi.advanceTimersByTimeAsync(2_000);
    await flushMicrotasks();
    expect(startExplain).toHaveBeenCalledTimes(1);
    expect(startExplain).toHaveBeenCalledWith(1, 'pid_1', '商品1号标题');
    expect(ctrl.getSnapshot().currentLinkIndex).toBe(1);

    // Once Link 1 has resumed (awaitingPostYieldStart cleared), a genuine manual switch to Link 2 works
    domExplaining = { linkIndex: 2, title: '商品2号标题' };
    await vi.advanceTimersByTimeAsync(9_000);
    await flushMicrotasks();
    expect(cancelExplain).not.toHaveBeenCalled();
    expect(ctrl.getSnapshot().currentLinkIndex).toBe(2);

    ctrl.destroy();
    arbitrator.destroy();
  });
});
