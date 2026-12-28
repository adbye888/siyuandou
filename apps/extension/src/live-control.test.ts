import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fillLiveControlChatInput,
  fitLiveControlReplyText,
  installLiveControlHumanInputTracker,
  isHumanEditingLiveControlComment,
  isLiveControlCommentBoxBusy,
  isValidLiveControlTextareaMeta,
  LIVE_CONTROL_MAX_CHARS,
  mergeReplyPrefixWithText,
  pinLatestOwnCommentInDom,
  publishLiveControlAiReply,
  publishLiveControlComment,
  recordHumanCommentInputActivity,
  releaseCommentBoxLock,
  resetCommentBoxLockForTest,
  stripLeadingMentionPrefix,
  tryAcquireCommentBoxLock,
} from './content/live-control-filler.js';
import { rowMatchesTarget } from './content/live-control-actions.js';
import {
  detectConsoleVideoModeFromSignals,
  extractConsoleShopName,
  isNewMessagesFoldBadgeText,
  normalizeLiveControlProductFromRaw,
  parseLiveControlBoardMetricsText,
  parseLiveControlCommentData,
  parseLiveControlProductFromDomText,
} from './content/live-control-observer.js';

describe('live control observer & filler helpers', () => {
  it('parses all 10 buyer tags, prioritizes order, and isolates anchor/auto-reply messages', () => {
    const c1 = parseLiveControlCommentData({
      nicknameText: '待支付smile：',
      tagTexts: ['待支付', '资深老客'],
      descriptionText: '我要带轮子的',
      roomId: 'room1',
      roomTitle: '敬杰家具旗舰店 · 直播中控台',
    });
    expect(c1?.isAnchor).toBe(false);
    expect(c1?.author).toBe('smile');
    expect(c1?.userTags).toEqual(['待支付', '资深老客']);
    expect(c1?.isQuestion).toBe(false);

    const intentComment = parseLiveControlCommentData({
      nicknameText: '买家A：',
      tagTexts: ['潜在新客', '求讲解', '已加购', '回流老客', '近期购买', '已购买', '求补货', '问询'],
      descriptionText: '3号',
      roomId: 'room1',
      roomTitle: '敬杰',
    });
    expect(intentComment?.userTags).toEqual([
      '已加购',
      '求补货',
      '求讲解',
      '问询',
      '已购买',
      '近期购买',
      '回流老客',
      '潜在新客',
    ]);
    // Treated as question because intent tags (求讲解/求补货/问询) are present
    expect(intentComment?.isQuestion).toBe(true);

    const anchorSelf = parseLiveControlCommentData({
      nicknameText: '主播我：',
      tagTexts: ['主播'],
      descriptionText: '我们厂家只做高品质实木家具',
      roomId: 'room1',
      roomTitle: '敬杰',
    });
    expect(anchorSelf?.isAnchor).toBe(true);
    expect(anchorSelf?.userTags).toBeUndefined();
    expect(anchorSelf?.isQuestion).toBe(false);

    const autoReplySelf = parseLiveControlCommentData({
      nicknameText: '自动回复我：',
      tagTexts: ['自动回复'],
      descriptionText: '@🐼*** 我们家带穿衣镜的款式都是高清防爆镜',
      roomId: 'room1',
      roomTitle: '敬杰',
    });
    expect(autoReplySelf?.isAnchor).toBe(true);
    expect(autoReplySelf?.author).toBe('我');
    expect(autoReplySelf?.userTags).toBeUndefined();
  });

  it('detects collapsed "N条新消息" pill text and video/no-video mode accurately', () => {
    expect(isNewMessagesFoldBadgeText('27条新消息')).toBe(true);
    expect(isNewMessagesFoldBadgeText('1条新消息 ⌄')).toBe(true);
    expect(isNewMessagesFoldBadgeText('99+ 条新消息 ︾')).toBe(true);
    expect(isNewMessagesFoldBadgeText('查看最新消息')).toBe(true);
    expect(isNewMessagesFoldBadgeText('我要买27号链接')).toBe(false);

    expect(
      detectConsoleVideoModeFromSignals({ hasVideoBgClass: false, hasVisibleVideo: false }),
    ).toBe('no_video');
    expect(
      detectConsoleVideoModeFromSignals({ hasVideoBgClass: true, hasVisibleVideo: false }),
    ).toBe('video');
    expect(
      detectConsoleVideoModeFromSignals({ hasVideoBgClass: false, hasVisibleVideo: true }),
    ).toBe('video');

    expect(extractConsoleShopName(['返回首页', '旗舰店', '敬杰家具旗舰店'])).toBe(
      '敬杰家具旗舰店',
    );
  });

  it('selects live-control reply textarea while rejecting anchor prompter box and merges @mention', () => {
    expect(
      isValidLiveControlTextareaMeta({
        ancestorId: 'input-comment-block-id',
        placeholder: '回复观众或直接发评，enter一键发送',
        className: 'auxo-input auxo-input-borderless',
      }),
    ).toBe(true);
    expect(
      isValidLiveControlTextareaMeta({
        placeholder: '输入消息，主播可在主播看板上看到，可输入互动提示/商品讲解话术等',
        className: 'messageInput-dbb74e',
      }),
    ).toBe(false);

    expect(mergeReplyPrefixWithText('@J*** ', '亲，三号链接高1.78米哦')).toBe(
      '@J*** 亲，三号链接高1.78米哦',
    );
    expect(mergeReplyPrefixWithText('@J*** ', '@J*** 请看详情')).toBe('@J*** 请看详情');
    expect(stripLeadingMentionPrefix('@J*** ')).toBe('');
    expect(stripLeadingMentionPrefix('@J*** 我自己打的字')).toBe('我自己打的字');

    // Verify 50-char live-control cap handles 46-char FAQ + @🦄*** mention prefix without React revert
    const longFaq =
      '亲，热点颜色库存紧张早拍早加急发；家里还在装修的现在拍下锁定优惠价，联系客服备注延迟发货就行~';
    const fitted = fitLiveControlReplyText('@🦄*** ', longFaq);
    expect(fitted.truncated).toBe(true);
    expect(fitted.text.startsWith('@🦄*** ')).toBe(true);
    expect(fitted.text.length).toBeLessThanOrEqual(LIVE_CONTROL_MAX_CHARS);
    expect(stripLeadingMentionPrefix(fitted.text).length).toBeGreaterThan(20);

    // Surrogate emoji safety at truncation boundary
    const emojiReply = 'a'.repeat(42) + '✨🔥';
    const fittedEmoji = fitLiveControlReplyText('@X*** ', emojiReply);
    expect(fittedEmoji.text.length).toBeLessThanOrEqual(LIVE_CONTROL_MAX_CHARS);
    const lastCode = fittedEmoji.text.charCodeAt(fittedEmoji.text.length - 1);
    expect(lastCode >= 0xd800 && lastCode <= 0xdbff).toBe(false);
  });

  it('normalizes live control products from React fiber and DOM fallback, and parses cumulative metrics', () => {
    const fiberItem = normalizeLiveControlProductFromRaw(
      {
        index: 1,
        product_id: '3805505036281315436',
        promotion_id: '3805505036281315436',
        title: '胡桃木落地衣帽架卧室多功能收纳挂衣架',
        cover: 'https://img.example.com/1.jpg',
        min_price: 98000,
        max_price: 140000,
        price_text: '到手价',
        pay_order_gmv: 555878,
        pay_order_num: 5,
        stock_num: 17578,
        funnel_detail_info: {
          exposure_ucnt_in_live: 1223,
          click_ucnt_in_live: 342,
          pay_ucnt_in_live: 5,
        },
      },
      '3805505036281315436',
      1000,
    );
    expect(fiberItem?.linkNo).toBe('1号链接');
    expect(fiberItem?.minPriceYuan).toBe(980);
    expect(fiberItem?.maxPriceYuan).toBe(1400);
    expect(fiberItem?.payOrderGmvYuan).toBe(5558.78);
    expect(fiberItem?.isExplaining).toBe(true);
    expect(fiberItem?.conversionRatePct).toBe(0.41);

    const domItem = parseLiveControlProductFromDomText({
      indexText: '2',
      title: '玄关挂衣架落地家用鞋架',
      thumbnailUrl: 'https://img.example.com/2.jpg',
      metricsText: '¥1460.00到手价 2/1.76万售出/库存 ¥2760.00成交金额 0.18%曝光成交率',
    });
    expect(domItem?.linkIndex).toBe(2);
    expect(domItem?.minPriceYuan).toBe(1460);
    expect(domItem?.payOrderNum).toBe(2);
    expect(domItem?.stockNum).toBe(17600);
    expect(domItem?.payOrderGmvYuan).toBe(2760);

    const metrics = parseLiveControlBoardMetricsText(
      '直播中控 直播中 20:33更新 累计成交金额 ¥2.96万 实时在线人数 35 观看成交率 0.72% UV价值 ¥9.29 新增粉丝数 52 人均看播时长 2分0秒',
      '累计',
      { totalGmvYuan: 9823.94, totalOrders: 8 },
      5000,
    );
    expect(metrics?.granularity).toBe('cumulative');
    expect(metrics?.liveStatus).toBe('直播中');
    expect(metrics?.sourceUpdateTime).toBe('20:33');
    expect(metrics?.cumulativeGmvYuan).toBe(29600);
    expect(metrics?.onlineUserCount).toBe(35);
    expect(metrics?.watchPayRatePct).toBe(0.72);
    expect(metrics?.uvValueYuan).toBe(9.29);
    expect(metrics?.newFansCount).toBe(52);
    expect(metrics?.avgWatchDurationSec).toBe(120);
  });
});

interface FakeNode {
  tagName: string;
  id: string;
  className: string;
  textContent: string;
  value: string;
  type: string;
  checked: boolean;
  placeholder: string;
  isConnected: boolean;
  style: { outline: string; transition: string; display: string; visibility: string };
  parentElement: FakeNode | null;
  children: FakeNode[];
  attrs: Record<string, string>;
  dispatchedEvents: Array<{ type: string; key?: string; bubbles?: boolean; isTrusted?: boolean }>;
  click: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
  blur: ReturnType<typeof vi.fn>;
  setSelectionRange: ReturnType<typeof vi.fn>;
  scrollIntoView: ReturnType<typeof vi.fn>;
  getAttribute: (name: string) => string | null;
  contains: (other: unknown) => boolean;
  closest: (sel: string) => FakeNode | null;
  querySelector: (sel: string) => FakeNode | null;
  querySelectorAll: (sel: string) => FakeNode[];
  dispatchEvent: (ev: Event & { key?: string; isTrusted?: boolean }) => boolean;
}

function matchFakeSel(node: FakeNode, rawSel: string): boolean {
  const s = rawSel.trim();
  if (!s) return false;
  const parts = s.split(/\s+/);
  if (parts.length > 1) {
    if (!matchFakeSel(node, parts[parts.length - 1])) return false;
    let anc = node.parentElement;
    let idx = parts.length - 2;
    while (anc && idx >= 0) {
      if (matchFakeSel(anc, parts[idx])) idx -= 1;
      anc = anc.parentElement;
    }
    return idx < 0;
  }

  const cls = node.className || node.getAttribute('class') || '';
  if (s === '#input-comment-block-id textarea') {
    return node.tagName === 'TEXTAREA' && Boolean(node.closest('#input-comment-block-id'));
  }
  if (s === '#input-comment-block-id') return node.id === 'input-comment-block-id';
  if (s === 'textarea') return node.tagName === 'TEXTAREA';
  if (s === 'input') return node.tagName === 'INPUT';
  if (s === 'button') return node.tagName === 'BUTTON';
  if (s === 'label') return node.tagName === 'LABEL';
  if (s === 'input[type="checkbox"]') {
    return node.tagName === 'INPUT' && node.type === 'checkbox';
  }
  if (s === '[role="button"]') return node.getAttribute('role') === 'button';

  const attrContains = s.match(/^\[class\*="([^"]+)"\]$/);
  if (attrContains) return cls.includes(attrContains[1]);
  const titleContains = s.match(/^\[title\*="([^"]+)"\]$/);
  if (titleContains) return (node.getAttribute('title') || '').includes(titleContains[1]);
  const ariaContains = s.match(/^\[aria-label\*="([^"]+)"\]$/);
  if (ariaContains) return (node.getAttribute('aria-label') || '').includes(ariaContains[1]);

  return false;
}

function matchFakeSelList(node: FakeNode, selList: string): boolean {
  return selList.split(',').some((part) => matchFakeSel(node, part));
}

function collectFakeDescendants(root: FakeNode): FakeNode[] {
  const out: FakeNode[] = [];
  const walk = (n: FakeNode) => {
    for (const c of n.children) {
      out.push(c);
      walk(c);
    }
  };
  walk(root);
  return out;
}

function makeFakeNode(
  tagName: string,
  opts: {
    id?: string;
    className?: string;
    textContent?: string;
    value?: string;
    type?: string;
    checked?: boolean;
    placeholder?: string;
    isConnected?: boolean;
    attrs?: Record<string, string>;
    children?: FakeNode[];
    onClick?: (self: FakeNode) => void;
    onDispatch?: (self: FakeNode, ev: Event & { key?: string; isTrusted?: boolean }) => void;
  } = {},
): FakeNode {
  const node: FakeNode = {
    tagName: tagName.toUpperCase(),
    id: opts.id || '',
    className: opts.className || '',
    textContent: opts.textContent || '',
    value: opts.value || '',
    type: opts.type || '',
    checked: Boolean(opts.checked),
    placeholder: opts.placeholder || '',
    isConnected: opts.isConnected ?? true,
    style: { outline: '', transition: '', display: '', visibility: '' },
    parentElement: null,
    children: [],
    attrs: { ...(opts.attrs || {}) },
    dispatchedEvents: [],
    click: vi.fn(() => opts.onClick?.(node)),
    focus: vi.fn(),
    blur: vi.fn(),
    setSelectionRange: vi.fn(),
    scrollIntoView: vi.fn(),
    getAttribute: (name: string) => {
      if (name === 'class') return node.className || null;
      if (name === 'id') return node.id || null;
      return node.attrs[name] ?? null;
    },
    contains: (other: unknown) => {
      let cur = other as FakeNode | null;
      while (cur) {
        if (cur === node) return true;
        cur = cur.parentElement;
      }
      return false;
    },
    closest: (sel: string) => {
      let cur: FakeNode | null = node;
      while (cur) {
        if (matchFakeSelList(cur, sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelector: (sel: string) =>
      collectFakeDescendants(node).find((d) => matchFakeSelList(d, sel)) || null,
    querySelectorAll: (sel: string) =>
      collectFakeDescendants(node).filter((d) => matchFakeSelList(d, sel)),
    dispatchEvent: (ev: Event & { key?: string; isTrusted?: boolean }) => {
      node.dispatchedEvents.push({
        type: ev.type,
        key: ev.key,
        bubbles: ev.bubbles,
        isTrusted: ev.isTrusted,
      });
      opts.onDispatch?.(node, ev);
      return true;
    },
  };
  for (const child of opts.children || []) {
    child.parentElement = node;
    node.children.push(child);
  }
  return node;
}

function makeFakeDoc(root: FakeNode, activeElement: FakeNode | null = null) {
  const listeners = new Map<string, Array<(ev: unknown) => void>>();
  const doc = {
    activeElement,
    setActiveElement: (el: FakeNode | null) => {
      doc.activeElement = el;
    },
    querySelector: (sel: string) => root.querySelector(sel),
    querySelectorAll: (sel: string) => root.querySelectorAll(sel),
    addEventListener: vi.fn((type: string, cb: (ev: unknown) => void) => {
      const arr = listeners.get(type) || [];
      arr.push(cb);
      listeners.set(type, arr);
    }),
    removeEventListener: vi.fn((type: string, cb: (ev: unknown) => void) => {
      const arr = listeners.get(type) || [];
      listeners.set(
        type,
        arr.filter((item) => item !== cb),
      );
    }),
    emit: (type: string, ev: unknown) => {
      for (const cb of listeners.get(type) || []) {
        cb(ev);
      }
    },
  };
  return doc as unknown as Document & {
    setActiveElement: (el: FakeNode | null) => void;
    emit: (type: string, ev: unknown) => void;
  };
}

function buildLiveControlFixture(opts: {
  taValue?: string;
  blockClassName?: string;
  replyBannerText?: string;
  includePinCheckbox?: boolean;
  pinChecked?: boolean;
  publishDisabled?: boolean;
  clearOnPublish?: boolean;
  clearOnEnter?: boolean;
  commentItems?: FakeNode[];
} = {}) {
  const actions: string[] = [];
  let pinChecked = Boolean(opts.pinChecked);

  const ta = makeFakeNode('textarea', {
    value: opts.taValue || '',
    placeholder: '回复观众或直接发评，enter一键发送',
    onDispatch: (self, ev) => {
      if (ev.type === 'keydown' && ev.key === 'Enter') {
        actions.push('enter');
        if (opts.clearOnEnter) {
          self.value = '';
        }
      }
    },
  });

  const pinCheckbox = opts.includePinCheckbox === false
    ? null
    : makeFakeNode('input', {
        type: 'checkbox',
        checked: pinChecked,
      });

  const pinLabel = pinCheckbox
    ? makeFakeNode('label', {
        textContent: '发布后置顶',
        children: [pinCheckbox],
        onClick: () => {
          pinChecked = !pinChecked;
          pinCheckbox.checked = pinChecked;
          actions.push(pinChecked ? 'pin:check' : 'pin:uncheck');
        },
      })
    : null;

  const publishBtn = makeFakeNode('div', {
    className: opts.publishDisabled ? 'inputSuffix-d44d4b isDisabled-123' : 'inputSuffix-d44d4b',
    textContent: '发布',
    onClick: () => {
      actions.push('publish:click');
      if (opts.clearOnPublish !== false) {
        ta.value = '';
      }
    },
  });

  const replyBanner = opts.replyBannerText
    ? makeFakeNode('div', {
        className: 'replyCommentText-xyz',
        textContent: opts.replyBannerText,
      })
    : null;

  const replyCloseBtn = makeFakeNode('span', {
    className: 'replyCommentClose-xyz',
    textContent: '×',
    onClick: () => {
      actions.push('reply:close');
      block.className = block.className.replace(/\breplyMode-\S+/g, '').trim();
      if (replyBanner) replyBanner.textContent = '';
    },
  });

  const block = makeFakeNode('div', {
    id: 'input-comment-block-id',
    className: opts.blockClassName || 'inputBlock-abc',
    children: [
      ta,
      ...(pinLabel ? [pinLabel] : []),
      ...(replyBanner ? [replyBanner] : []),
      replyCloseBtn,
      publishBtn,
    ],
  });

  const commentList = makeFakeNode('div', {
    className: 'commentList-xyz',
    children: opts.commentItems || [],
  });

  const root = makeFakeNode('div', { children: [commentList, block] });
  const doc = makeFakeDoc(root, null);
  ta.focus = vi.fn(() => {
    doc.setActiveElement(ta);
  });
  ta.blur = vi.fn(() => {
    if ((doc.activeElement as unknown) === ta) {
      doc.setActiveElement(null);
    }
  });

  return { doc, root, block, ta, pinCheckbox, pinLabel, publishBtn, replyCloseBtn, commentList, actions };
}

describe('publishLiveControlComment & human-collision guard', () => {
  afterEach(() => {
    recordHumanCommentInputActivity(0);
    vi.restoreAllMocks();
  });

  it('defers without touching textarea when focused, non-empty, in replyMode, or within 4000ms of human input', async () => {
    const now = 100_000;

    // (a) focused
    const fFocused = buildLiveControlFixture({ taValue: '' });
    fFocused.doc.setActiveElement(fFocused.ta);
    const rFocused = await publishLiveControlComment('自动评论', { doc: fFocused.doc, now });
    expect(rFocused).toMatchObject({ ok: false, deferred: true, reason: 'human_active' });
    expect(fFocused.ta.value).toBe('');
    expect(fFocused.publishBtn.click).not.toHaveBeenCalled();

    // (b) non-empty textarea
    const fNonEmpty = buildLiveControlFixture({ taValue: '人工草稿' });
    const rNonEmpty = await publishLiveControlComment('自动评论', { doc: fNonEmpty.doc, now });
    expect(rNonEmpty).toMatchObject({ ok: false, deferred: true, reason: 'human_active' });
    expect(fNonEmpty.ta.value).toBe('人工草稿');
    expect(fNonEmpty.publishBtn.click).not.toHaveBeenCalled();

    // (c) replyMode- class on #input-comment-block-id
    const fReply = buildLiveControlFixture({
      blockClassName: 'inputBlock-abc replyMode-999',
      taValue: '',
    });
    const rReply = await publishLiveControlComment('自动评论', { doc: fReply.doc, now });
    expect(rReply).toMatchObject({ ok: false, deferred: true, reason: 'human_active' });
    expect(fReply.ta.value).toBe('');
    expect(fReply.publishBtn.click).not.toHaveBeenCalled();

    // (c2) replyCommentText banner visible
    const fBanner = buildLiveControlFixture({ replyBannerText: '回复 @张三', taValue: '' });
    const rBanner = await publishLiveControlComment('自动评论', { doc: fBanner.doc, now });
    expect(rBanner).toMatchObject({ ok: false, deferred: true, reason: 'human_active' });
    expect(fBanner.ta.value).toBe('');

    // (d) recent human input within 4000ms
    const fRecent = buildLiveControlFixture({ taValue: '' });
    recordHumanCommentInputActivity(now - 1_000);
    const rRecent = await publishLiveControlComment('自动评论', { doc: fRecent.doc, now });
    expect(rRecent).toMatchObject({ ok: false, deferred: true, reason: 'human_active' });
    expect(fRecent.ta.value).toBe('');
    expect(fRecent.publishBtn.click).not.toHaveBeenCalled();

    // After 4000ms elapsed, no longer busy
    expect(isHumanEditingLiveControlComment(fRecent.doc, now + 3_000, 4_000)).toEqual({
      busy: false,
    });
  });

  it('tracks only trusted keyboard/input/compositionstart events inside #input-comment-block-id', () => {
    const f = buildLiveControlFixture();
    const outside = makeFakeNode('input', { type: 'text' });
    const cleanup = installLiveControlHumanInputTracker(f.doc);

    // Untrusted event ignored
    f.doc.emit('keydown', { isTrusted: false, target: f.ta });
    expect(isHumanEditingLiveControlComment(f.doc, Date.now(), 4_000).busy).toBe(false);

    // Trusted event outside comment block ignored
    f.doc.emit('input', { isTrusted: true, target: outside });
    expect(isHumanEditingLiveControlComment(f.doc, Date.now(), 4_000).busy).toBe(false);

    // Trusted event inside comment block recorded
    f.doc.emit('compositionstart', { isTrusted: true, target: f.ta });
    expect(isHumanEditingLiveControlComment(f.doc, Date.now(), 4_000)).toEqual({
      busy: true,
      reason: 'recent_human_input',
    });

    cleanup();
    expect(f.doc.removeEventListener).toHaveBeenCalledTimes(3);
  });

  it('checks 发布后置顶 for pinned item and explicitly unchecks it for next non-pinned item before clicking publish', async () => {
    const f = buildLiveControlFixture({
      includePinCheckbox: true,
      pinChecked: false,
      clearOnPublish: true,
    });
    const sleep = async () => {};

    // Item #1 with pinAfterPublish: true
    const r1 = await publishLiveControlComment('一号置顶评论', {
      pinAfterPublish: true,
      doc: f.doc,
      now: 10_000,
      sleep,
    });
    expect(r1).toMatchObject({ ok: true, pinned: true });
    expect(f.pinCheckbox?.checked).toBe(true);
    expect(f.actions).toEqual(['pin:check', 'publish:click']);

    // Item #2 with pinAfterPublish: false -> MUST uncheck before clicking publish
    f.actions.length = 0;
    const r2 = await publishLiveControlComment('二号普通评论', {
      pinAfterPublish: false,
      doc: f.doc,
      now: 20_000,
      sleep,
    });
    expect(r2).toMatchObject({ ok: true, pinned: false });
    expect(f.pinCheckbox?.checked).toBe(false);
    expect(f.actions).toEqual(['pin:uncheck', 'publish:click']);
  });

  it('falls back to Enter keydown when publish button is disabled or slow to clear, and reports failure when textarea never clears', async () => {
    const sleep = async () => {};

    const fDisabled = buildLiveControlFixture({
      publishDisabled: true,
      clearOnEnter: true,
    });
    const rDisabled = await publishLiveControlComment('回车发送测试', {
      doc: fDisabled.doc,
      now: 10_000,
      sleep,
      clearTimeoutMs: 50,
      clearPollMs: 10,
      enterFallbackMs: 20,
    });
    expect(rDisabled.ok).toBe(true);
    expect(fDisabled.publishBtn.click).not.toHaveBeenCalled();
    expect(fDisabled.actions).toContain('enter');

    const fStuck = buildLiveControlFixture({
      clearOnPublish: false,
      clearOnEnter: false,
    });
    const rStuck = await publishLiveControlComment('卡住测试', {
      doc: fStuck.doc,
      now: 10_000,
      sleep,
      clearTimeoutMs: 50,
      clearPollMs: 10,
      enterFallbackMs: 20,
    });
    expect(rStuck.ok).toBe(false);
    expect(rStuck.reason).toBe('send_not_confirmed');
    expect(fStuck.actions).toEqual(['publish:click', 'enter']);
    expect(fStuck.ta.value).toBe('');
  });

  it('clears untouched bot text on send_not_confirmed so 3 consecutive failures trip the breaker, while leaving human-edited or focused text untouched', async () => {
    const sleep = async () => {};
    const f = buildLiveControlFixture({ clearOnPublish: false, clearOnEnter: false });

    const r1 = await publishLiveControlComment('重复失败测试', {
      doc: f.doc,
      now: 10_000,
      sleep,
      clearTimeoutMs: 30,
      clearPollMs: 10,
      enterFallbackMs: 15,
    });
    expect(r1).toMatchObject({ ok: false, reason: 'send_not_confirmed' });
    expect(f.ta.value).toBe('');

    const r2 = await publishLiveControlComment('重复失败测试', {
      doc: f.doc,
      now: 15_000,
      sleep,
      clearTimeoutMs: 30,
      clearPollMs: 10,
      enterFallbackMs: 15,
    });
    expect(r2).toMatchObject({ ok: false, reason: 'send_not_confirmed' });
    expect(f.ta.value).toBe('');

    const r3 = await publishLiveControlComment('重复失败测试', {
      doc: f.doc,
      now: 20_000,
      sleep,
      clearTimeoutMs: 30,
      clearPollMs: 10,
      enterFallbackMs: 15,
    });
    expect(r3).toMatchObject({ ok: false, reason: 'send_not_confirmed' });
    expect(f.ta.value).toBe('');

    // If operator focused textarea mid-poll, bot must NOT clear it
    const fFocusedMid = buildLiveControlFixture({ clearOnPublish: false, clearOnEnter: false });
    const rFocusedMid = await publishLiveControlComment('人工聚焦保护', {
      doc: fFocusedMid.doc,
      now: 30_000,
      sleep: async () => {
        fFocusedMid.doc.setActiveElement(fFocusedMid.ta);
      },
      clearTimeoutMs: 20,
      clearPollMs: 10,
      enterFallbackMs: 10,
    });
    expect(rFocusedMid).toMatchObject({ ok: false, reason: 'send_not_confirmed' });
    expect(fFocusedMid.ta.value).toBe('人工聚焦保护');

    // If operator typed/modified textarea mid-poll, bot must NOT clear it
    const fEditedMid = buildLiveControlFixture({ clearOnPublish: false, clearOnEnter: false });
    const rEditedMid = await publishLiveControlComment('原始机器人文案', {
      doc: fEditedMid.doc,
      now: 40_000,
      sleep: async () => {
        fEditedMid.ta.value = '人工改成这段话';
      },
      clearTimeoutMs: 20,
      clearPollMs: 10,
      enterFallbackMs: 10,
    });
    expect(rEditedMid).toMatchObject({ ok: false, reason: 'send_not_confirmed' });
    expect(fEditedMid.ta.value).toBe('人工改成这段话');

    // If trusted human input occurred mid-poll (even with matching text), bot must NOT clear it
    const fHumanTsMid = buildLiveControlFixture({ clearOnPublish: false, clearOnEnter: false });
    const rHumanTsMid = await publishLiveControlComment('保留人工输入', {
      doc: fHumanTsMid.doc,
      now: 50_000,
      sleep: async () => {
        recordHumanCommentInputActivity(50_005);
      },
      clearTimeoutMs: 20,
      clearPollMs: 10,
      enterFallbackMs: 10,
    });
    expect(rHumanTsMid).toMatchObject({ ok: false, reason: 'send_not_confirmed' });
    expect(fHumanTsMid.ta.value).toBe('保留人工输入');
  });

  it('retries clicking publishBtn once isDisabled- clears on a subsequent React flush tick before falling back to Enter', async () => {
    const f = buildLiveControlFixture({
      publishDisabled: true,
      clearOnPublish: true,
      clearOnEnter: false,
    });
    let tick = 0;
    const res = await publishLiveControlComment('延迟启用发布按钮', {
      doc: f.doc,
      now: 10_000,
      sleep: async () => {
        tick += 1;
        if (tick === 1) {
          // Simulate React flushing state and removing isDisabled-
          f.publishBtn.className = 'inputSuffix-d44d4b';
        }
      },
      clearTimeoutMs: 100,
      clearPollMs: 10,
      enterFallbackMs: 40,
    });
    expect(res).toMatchObject({ ok: true });
    expect(f.publishBtn.click).toHaveBeenCalledTimes(1);
    expect(f.actions).toEqual(['publish:click']);
  });

  it('does not click retryBtn once Enter fallback has already been dispatched while awaiting async clear', async () => {
    const f = buildLiveControlFixture({
      publishDisabled: true,
      clearOnPublish: false,
      clearOnEnter: false,
    });
    let tick = 0;
    const res = await publishLiveControlComment('避免回车后重复点击发布', {
      doc: f.doc,
      now: 10_000,
      sleep: async () => {
        tick += 1;
        if (tick === 3) {
          // Enter was dispatched on tick 2; publishBtn becomes enabled before async API clears textarea
          f.publishBtn.className = 'inputSuffix-d44d4b';
        }
        if (tick === 4) {
          // Async Enter submit response finally clears textarea
          f.ta.value = '';
        }
      },
      clearTimeoutMs: 100,
      clearPollMs: 10,
      enterFallbackMs: 20,
    });
    expect(res).toMatchObject({ ok: true });
    expect(f.publishBtn.click).not.toHaveBeenCalled();
    expect(f.actions).toEqual(['enter']);
  });

  it('falls back to pinLatestOwnCommentInDom when 发布后置顶 checkbox is absent, ignoring buyer messages and 取消置顶 buttons', async () => {
    const buyerPinBtn = makeFakeNode('button', { textContent: '置顶' });
    const buyerRow = makeFakeNode('div', {
      className: 'commentItem-buyer',
      children: [
        makeFakeNode('span', { className: 'tag-1', textContent: '已加购' }),
        makeFakeNode('span', { className: 'description-1', textContent: '欢迎来我直播间' }),
        buyerPinBtn,
      ],
    });

    const cancelPinBtn = makeFakeNode('button', { textContent: '取消置顶' });
    const ownPinBtn = makeFakeNode('button', { textContent: '置顶' });
    const ownRow = makeFakeNode('div', {
      className: 'commentItem-own',
      children: [
        makeFakeNode('span', { className: 'tag-1', textContent: '主播' }),
        makeFakeNode('span', { className: 'description-1', textContent: '欢迎来我直播间' }),
        cancelPinBtn,
        ownPinBtn,
      ],
    });

    const f = buildLiveControlFixture({
      includePinCheckbox: false,
      clearOnPublish: true,
      commentItems: [ownRow, buyerRow],
    });

    const res = await publishLiveControlComment('欢迎来我直播间', {
      pinAfterPublish: true,
      doc: f.doc,
      now: 10_000,
      hoverDelayMs: 0,
      pinPollTimeoutMs: 50,
      pinPollIntervalMs: 10,
      sleep: async () => {},
    });

    expect(res).toMatchObject({ ok: true, pinned: true });
    expect(ownRow.dispatchedEvents.some((e) => e.type === 'mouseenter')).toBe(true);
    expect(ownPinBtn.click).toHaveBeenCalledTimes(1);
    expect(cancelPinBtn.click).not.toHaveBeenCalled();
    expect(buyerPinBtn.click).not.toHaveBeenCalled();

    // Direct helper returns false when no matching own comment exists
    const missed = await pinLatestOwnCommentInDom('不存在的话术', f.doc, {
      hoverDelayMs: 0,
      pollTimeoutMs: 20,
      pollIntervalMs: 10,
      sleep: async () => {},
    });
    expect(missed).toBe(false);
  });

  it('enforces 50-char limit in publishLiveControlComment and preserves fill-only behavior on fillLiveControlChatInput', async () => {
    const f = buildLiveControlFixture({ clearOnPublish: true });
    const longText = '这是一段超过五十个字的长评论内容，用来测试自动发评是否会严格按照抖音五十个字上限进行安全精简不会整段回弹报错';
    const captured: string[] = [];
    const origSet = Object.getOwnPropertyDescriptor(f.ta, 'value');
    let curVal = f.ta.value;
    Object.defineProperty(f.ta, 'value', {
      configurable: true,
      get: () => curVal,
      set: (v: string) => {
        curVal = v;
        if (v) captured.push(v);
      },
    });
    expect(origSet).toBeDefined();

    const pubRes = await publishLiveControlComment(longText, {
      doc: f.doc,
      now: 10_000,
      sleep: async () => {},
    });
    expect(pubRes.ok).toBe(true);
    expect(captured[0].length).toBeLessThanOrEqual(LIVE_CONTROL_MAX_CHARS);

    // Ensure fillLiveControlChatInput remains strictly fill-only
    const fFill = buildLiveControlFixture({ clearOnPublish: true });
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    Object.defineProperty(globalThis, 'document', { value: fFill.doc, configurable: true });
    Object.defineProperty(globalThis, 'window', { value: { setTimeout: globalThis.setTimeout }, configurable: true });
    try {
      const fillRes = await fillLiveControlChatInput('手动确认发送测试');
      expect(fillRes.ok).toBe(true);
      expect(fFill.ta.value).toBe('手动确认发送测试');
      expect(fFill.publishBtn.click).not.toHaveBeenCalled();
      expect(fFill.actions).toEqual([]);
    } finally {
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true });
      Object.defineProperty(globalThis, 'window', { value: prevWin, configurable: true });
    }
  });
});

describe('publishLiveControlAiReply', () => {
  afterEach(() => {
    recordHumanCommentInputActivity(0);
    resetCommentBoxLockForTest();
    vi.restoreAllMocks();
  });

  it('defers without clicking target comment or touching textarea when human is active', async () => {
    const f = buildLiveControlFixture({ taValue: '人工正在输入' });
    const descEl = makeFakeNode('span', { className: 'description-1', textContent: '多少钱' });
    const buyerRow = makeFakeNode('div', { className: 'commentItem-buyer', children: [descEl] });

    const res = await publishLiveControlAiReply('亲，2号链接看详情价~', {
      replyToComment: true,
      targetElement: buyerRow as unknown as HTMLElement,
      targetAuthor: '买家A',
      doc: f.doc,
      now: 100_000,
      sleep: async () => {},
    });

    expect(res).toMatchObject({ ok: false, deferred: true, reason: 'human_active' });
    expect(descEl.click).not.toHaveBeenCalled();
    expect(f.ta.value).toBe('人工正在输入');
    expect(f.publishBtn.click).not.toHaveBeenCalled();
  });

  it('selects buyer comment for @reply, preserves @mention within 50 chars, forces pin OFF, and clicks publish', async () => {
    const f = buildLiveControlFixture({
      includePinCheckbox: true,
      pinChecked: true,
      clearOnPublish: true,
    });
    const capturedValues: string[] = [];
    let curVal = f.ta.value;
    Object.defineProperty(f.ta, 'value', {
      configurable: true,
      get: () => curVal,
      set: (v: string) => {
        curVal = v;
        if (v) capturedValues.push(v);
      },
    });

    const descEl = makeFakeNode('span', {
      className: 'description-1',
      textContent: '这款承重怎么样会晃吗',
      onClick: () => {
        f.actions.push('comment:select');
        f.block.className = 'inputBlock-abc replyMode-888';
        f.ta.value = '@🦄*** ';
      },
    });
    const buyerRow = makeFakeNode('div', {
      className: 'commentItem-buyer',
      children: [descEl],
    });

    const longReply =
      '亲，整块高密度天然真岩板底座配加厚不锈钢管材，挂满十多件冬天厚羊绒大衣和羽绒服依然非常稳固不晃动不侧翻哦~';
    const res = await publishLiveControlAiReply(longReply, {
      replyToComment: true,
      targetElement: buyerRow as unknown as HTMLElement,
      targetAuthor: '🦄***',
      doc: f.doc,
      now: 100_000,
      sleep: async () => {},
    });

    expect(res).toMatchObject({ ok: true, sent: true, targetClicked: true });
    expect(res.textLength).toBeLessThanOrEqual(LIVE_CONTROL_MAX_CHARS);
    const finalSubmitted = capturedValues[capturedValues.length - 1];
    expect(finalSubmitted.startsWith('@🦄*** ')).toBe(true);
    expect(finalSubmitted.length).toBeLessThanOrEqual(LIVE_CONTROL_MAX_CHARS);
    expect(f.pinCheckbox?.checked).toBe(false);
    expect(f.actions).toEqual(['comment:select', 'pin:uncheck', 'publish:click']);
    expect(f.ta.value).toBe('');
  });

  it('cleans up untouched bot text and closes @reply mode when send fails, while respecting mid-poll human focus', async () => {
    const fFail = buildLiveControlFixture({
      clearOnPublish: false,
      clearOnEnter: false,
      pinChecked: true,
    });
    const descEl = makeFakeNode('span', {
      className: 'description-1',
      textContent: '包邮吗',
      onClick: () => {
        fFail.block.className = 'inputBlock-abc replyMode-777';
        fFail.ta.value = '@小王*** ';
      },
    });
    const buyerRow = makeFakeNode('div', { className: 'commentItem-buyer', children: [descEl] });

    const failRes = await publishLiveControlAiReply('亲，包邮发货的哦~', {
      replyToComment: true,
      targetElement: buyerRow as unknown as HTMLElement,
      targetAuthor: '小王***',
      doc: fFail.doc,
      now: 100_000,
      clearTimeoutMs: 30,
      clearPollMs: 10,
      enterFallbackMs: 15,
      sleep: async () => {},
    });

    expect(failRes).toMatchObject({ ok: false, reason: 'send_not_confirmed' });
    expect(fFail.ta.value).toBe('');
    expect(fFail.replyCloseBtn.click).toHaveBeenCalledTimes(1);
    expect(fFail.block.className).not.toContain('replyMode-');

    // If operator focused textarea mid-poll, bot must NOT clear text or close reply mode
    const fHumanMid = buildLiveControlFixture({ clearOnPublish: false, clearOnEnter: false });
    const descEl2 = makeFakeNode('span', {
      className: 'description-1',
      textContent: '包邮吗',
      onClick: () => {
        fHumanMid.block.className = 'inputBlock-abc replyMode-777';
        fHumanMid.ta.value = '@小李*** ';
      },
    });
    const buyerRow2 = makeFakeNode('div', { className: 'commentItem-buyer', children: [descEl2] });
    const midRes = await publishLiveControlAiReply('亲，包邮发货的哦~', {
      replyToComment: true,
      targetElement: buyerRow2 as unknown as HTMLElement,
      targetAuthor: '小李***',
      doc: fHumanMid.doc,
      now: 100_000,
      clearTimeoutMs: 20,
      clearPollMs: 10,
      enterFallbackMs: 10,
      sleep: async () => {
        fHumanMid.doc.setActiveElement(fHumanMid.ta);
      },
    });
    expect(midRes).toMatchObject({ ok: false, reason: 'send_not_confirmed' });
    expect(fHumanMid.ta.value).toBe('@小李*** 亲，包邮发货的哦~');
    expect(fHumanMid.replyCloseBtn.click).not.toHaveBeenCalled();
  });

  it('blurs bot-induced textarea focus from Douyin click-to-reply so subsequent sends are not frozen', async () => {
    const f = buildLiveControlFixture({ clearOnPublish: true });
    const descEl = makeFakeNode('span', {
      className: 'description-1',
      textContent: '有现货吗',
      onClick: () => {
        f.block.className = 'inputBlock-abc replyMode-101';
        f.ta.value = '@买家甲*** ';
        // Simulate Douyin React click-to-reply handler programmatically focusing the textarea
        f.doc.setActiveElement(f.ta);
      },
    });
    const buyerRow = makeFakeNode('div', {
      className: 'commentItem-buyer',
      children: [descEl],
    });
    const origPublishClick = f.publishBtn.click;
    f.publishBtn.click = vi.fn(() => {
      origPublishClick();
      f.block.className = 'inputBlock-abc';
      // Even if publish click keeps textarea focused, finally must blur it
      f.doc.setActiveElement(f.ta);
    });

    const firstRes = await publishLiveControlAiReply('亲，都有现货今天拍明天发哦~', {
      replyToComment: true,
      targetElement: buyerRow as unknown as HTMLElement,
      targetAuthor: '买家甲***',
      doc: f.doc,
      now: 100_000,
      sleep: async () => {},
    });

    expect(firstRes).toMatchObject({ ok: true, sent: true, targetClicked: true });
    expect(f.doc.activeElement).toBeNull();
    expect(isHumanEditingLiveControlComment(f.doc, 100_100)).toEqual({ busy: false });

    // A second automated comment AND a second AI auto-reply must both succeed without deferring
    const secondComment = await publishLiveControlComment('欢迎新进直播间的宝宝~', {
      doc: f.doc,
      now: 100_200,
      sleep: async () => {},
    });
    expect(secondComment).toMatchObject({ ok: true });
    expect(f.doc.activeElement).toBeNull();

    const secondAi = await publishLiveControlAiReply('亲，看2号链接详细尺寸哦~', {
      replyToComment: true,
      targetElement: buyerRow as unknown as HTMLElement,
      targetAuthor: '买家甲***',
      doc: f.doc,
      now: 100_300,
      sleep: async () => {},
    });
    expect(secondAi).toMatchObject({ ok: true, sent: true, targetClicked: true });
    expect(f.doc.activeElement).toBeNull();
    expect(isHumanEditingLiveControlComment(f.doc, 100_400)).toEqual({ busy: false });
  });

  it('prevents overlapping publishLiveControlAiReply and publishLiveControlComment calls via shared comment-box lock', async () => {
    const f = buildLiveControlFixture({ clearOnPublish: false, clearOnEnter: false });
    let releaseFirstPoll!: () => void;
    let firstEnteredPoll = false;

    const firstPromise = publishLiveControlAiReply('亲，这款承重100斤没问题~', {
      replyToComment: false,
      doc: f.doc,
      now: 100_000,
      clearTimeoutMs: 500,
      clearPollMs: 10,
      enterFallbackMs: 400,
      sleep: async () => {
        firstEnteredPoll = true;
        await new Promise<void>((resolve) => {
          releaseFirstPoll = resolve;
        });
        f.ta.value = '';
      },
    });

    // Wait one microtask so firstPromise acquires lock and pauses inside sleep
    await Promise.resolve();
    expect(firstEnteredPoll).toBe(true);
    expect(isLiveControlCommentBoxBusy()).toBe(true);

    // Concurrent publishLiveControlComment defers cleanly with bot_send_in_progress
    const overlappingComment = await publishLiveControlComment('定时公屏评论', {
      doc: f.doc,
      now: 100_050,
      sleep: async () => {},
    });
    expect(overlappingComment).toMatchObject({
      ok: false,
      deferred: true,
      reason: 'bot_send_in_progress',
    });

    // Concurrent publishLiveControlAiReply also defers cleanly with bot_send_in_progress
    const overlappingAi = await publishLiveControlAiReply('另一条AI回复', {
      doc: f.doc,
      now: 100_060,
      sleep: async () => {},
    });
    expect(overlappingAi).toMatchObject({
      ok: false,
      deferred: true,
      reason: 'bot_send_in_progress',
    });

    // Original text remained untouched while in-flight
    expect(f.ta.value).toBe('亲，这款承重100斤没问题~');

    releaseFirstPoll();
    const firstRes = await firstPromise;
    expect(firstRes).toMatchObject({ ok: true, sent: true });
    expect(isLiveControlCommentBoxBusy()).toBe(false);

    // After lock is released, subsequent send succeeds cleanly
    const fAfter = buildLiveControlFixture({ clearOnPublish: true });
    const afterRes = await publishLiveControlComment('锁释放后发送成功', {
      doc: fAfter.doc,
      now: 100_500,
      sleep: async () => {},
    });
    expect(afterRes).toMatchObject({ ok: true });
  });

  it('cleans up baseValueForPrefix and @reply mode when React rejects write (write_failed)', async () => {
    const f = buildLiveControlFixture({ clearOnPublish: true });
    let curVal = '';
    Object.defineProperty(f.ta, 'value', {
      configurable: true,
      get: () => curVal,
      set: (v: string) => {
        // Simulate Douyin React rejecting any write beyond the bare @mention prefix and bouncing back to "@买家*** "
        if (v === '' || v === '@买家*** ') {
          curVal = v;
        } else {
          curVal = '@买家*** ';
        }
      },
    });
    const descEl = makeFakeNode('span', {
      className: 'description-1',
      textContent: '有现货吗',
      onClick: () => {
        f.block.className = 'inputBlock-abc replyMode-555';
        curVal = '@买家*** ';
      },
    });
    const buyerRow = makeFakeNode('div', { className: 'commentItem-buyer', children: [descEl] });

    const res = await publishLiveControlAiReply('亲，都有现货哦', {
      replyToComment: true,
      targetElement: buyerRow as unknown as HTMLElement,
      targetAuthor: '买家***',
      doc: f.doc,
      now: 100_000,
      sleep: async () => {},
    });

    expect(res).toMatchObject({ ok: false, reason: 'write_failed', targetClicked: true });
    expect(f.ta.value).toBe('');
    expect(f.replyCloseBtn.click).toHaveBeenCalledTimes(1);
    expect(f.block.className).not.toContain('replyMode-');
  });

  it('aborts publishLiveControlAiReply with deferred human_active if operator starts typing during selectLiveControlCommentElement', async () => {
    const f = buildLiveControlFixture({ clearOnPublish: true });
    const descEl = makeFakeNode('span', {
      className: 'description-1',
      textContent: '材质是什么',
      onClick: () => {
        f.block.className = 'inputBlock-abc replyMode-666';
        f.ta.value = '@买家乙*** ';
      },
    });
    const buyerRow = makeFakeNode('div', { className: 'commentItem-buyer', children: [descEl] });

    const res = await publishLiveControlAiReply('亲，北美黑胡桃实木哦~', {
      replyToComment: true,
      targetElement: buyerRow as unknown as HTMLElement,
      targetAuthor: '买家乙***',
      doc: f.doc,
      now: 100_000,
      sleep: async () => {
        // Human starts typing during the 120ms wait after clicking comment
        recordHumanCommentInputActivity(100_050);
        f.doc.setActiveElement(f.ta);
      },
    });

    expect(res).toMatchObject({ ok: false, deferred: true, reason: 'human_active' });
    expect(f.publishBtn.click).not.toHaveBeenCalled();
    expect(f.ta.value).toBe('@买家乙*** ');
  });

  it('fillLiveControlChatInput respects shared comment-box lock and returns skipped-not-empty while busy', async () => {
    const f = buildLiveControlFixture();
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    Object.defineProperty(globalThis, 'document', { value: f.doc, configurable: true });
    Object.defineProperty(globalThis, 'window', {
      value: { setTimeout: globalThis.setTimeout },
      configurable: true,
    });
    try {
      expect(tryAcquireCommentBoxLock('comment:test')).toBe(true);
      const blocked = await fillLiveControlChatInput('手动填词测试');
      expect(blocked).toMatchObject({
        ok: false,
        method: 'skipped-not-empty',
        message: '自动化发评正在使用输入框，请稍候重试',
      });
      expect(f.ta.value).toBe('');

      releaseCommentBoxLock('comment:test');
      const allowed = await fillLiveControlChatInput('手动填词测试');
      expect(allowed.ok).toBe(true);
      expect(f.ta.value).toBe('手动填词测试');
      expect(isLiveControlCommentBoxBusy()).toBe(false);
    } finally {
      resetCommentBoxLockForTest();
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true });
      Object.defineProperty(globalThis, 'window', { value: prevWin, configurable: true });
    }
  });

  it('resets 发布后置顶 checkbox when pinned publishLiveControlComment fails to clear', async () => {
    const f = buildLiveControlFixture({
      includePinCheckbox: true,
      pinChecked: false,
      clearOnPublish: false,
      clearOnEnter: false,
    });

    const res = await publishLiveControlComment('置顶失败测试', {
      pinAfterPublish: true,
      doc: f.doc,
      now: 10_000,
      sleep: async () => {},
      clearTimeoutMs: 30,
      clearPollMs: 10,
      enterFallbackMs: 15,
    });

    expect(res).toMatchObject({ ok: false, reason: 'send_not_confirmed' });
    expect(f.ta.value).toBe('');
    expect(f.pinCheckbox?.checked).toBe(false);
  });

  it('rowMatchesTarget never matches wrong linkIndex with shared 12-char title prefix, while still matching by productId or title when index is unknown', () => {
    const sharedPrefix = '北美黑胡桃实木落地衣帽架';
    const row1 = makeFakeNode('div', {
      className: 'rpa_lc__live-goods__goods-item',
      textContent: `1 ${sharedPrefix}A款 ID:111111`,
      children: [
        makeFakeNode('div', {
          className: 'indexWrapper-1',
          children: [makeFakeNode('input', { value: '1' })],
        }),
        makeFakeNode('div', { className: 'title-1', textContent: `${sharedPrefix}A款` }),
      ],
    });
    const row2 = makeFakeNode('div', {
      className: 'rpa_lc__live-goods__goods-item',
      textContent: `2 ${sharedPrefix}B款 ID:222222`,
      children: [
        makeFakeNode('div', {
          className: 'indexWrapper-2',
          children: [makeFakeNode('input', { value: '2' })],
        }),
        makeFakeNode('div', { className: 'title-2', textContent: `${sharedPrefix}B款` }),
      ],
    });
    const rowNoIdx = makeFakeNode('div', {
      className: 'rpa_lc__live-goods__goods-item',
      textContent: `${sharedPrefix}B款`,
      children: [
        makeFakeNode('div', { className: 'title-3', textContent: `${sharedPrefix}B款` }),
      ],
    });

    // Searching for link 2 with shared title prefix must NOT match row 1!
    expect(rowMatchesTarget(row1 as unknown as HTMLElement, 2, '999999', `${sharedPrefix}B款`)).toBe(
      false,
    );
    expect(rowMatchesTarget(row2 as unknown as HTMLElement, 2, '999999', `${sharedPrefix}B款`)).toBe(
      true,
    );
    // ProductId match still takes precedence
    expect(rowMatchesTarget(row1 as unknown as HTMLElement, 2, '111111', `${sharedPrefix}B款`)).toBe(
      true,
    );
    // Title fallback still works when rowIdx === 0 or linkIndex <= 0
    expect(
      rowMatchesTarget(rowNoIdx as unknown as HTMLElement, 2, undefined, `${sharedPrefix}B款`),
    ).toBe(true);
    expect(
      rowMatchesTarget(row1 as unknown as HTMLElement, 0, undefined, `${sharedPrefix}A款`),
    ).toBe(true);

    // Also verify parseLiveControlBoardMetricsText recognizes 已下播 / 已结束 / 未开播 without matching 直播中控 header
    const offline1 = parseLiveControlBoardMetricsText('直播中控 未开播 累计成交金额 ¥1200', '累计');
    expect(offline1?.liveStatus).toBe('未开播');
    const ended1 = parseLiveControlBoardMetricsText('直播中控 已下播 累计成交金额 ¥1200', '累计');
    expect(ended1?.liveStatus).toBe('已下播');
    const ended2 = parseLiveControlBoardMetricsText('直播中控 已结束 累计成交金额 ¥1200', '累计');
    expect(ended2?.liveStatus).toBe('已结束');
    const missingStatus = parseLiveControlBoardMetricsText('直播中控 累计成交金额 ¥1200', '累计');
    expect(missingStatus?.liveStatus).toBeUndefined();
  });
});
