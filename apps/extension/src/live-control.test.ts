import { describe, expect, it } from 'vitest';
import {
  fitLiveControlReplyText,
  isValidLiveControlTextareaMeta,
  LIVE_CONTROL_MAX_CHARS,
  mergeReplyPrefixWithText,
  stripLeadingMentionPrefix,
} from './content/live-control-filler.js';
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
