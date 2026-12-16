import { describe, expect, it } from 'vitest';
import { sanitizeInspectUrl, summarizeInspectTabs } from './inspect.js';

describe('sanitizeInspectUrl and summarizeInspectTabs', () => {
  it('redacts sensitive query parameters while classifying Douyin and work domains', () => {
    const adminUrl = sanitizeInspectUrl(
      'http://42.194.206.191:3900/dashboard?token=secret123&tab=1',
      ['http://42.194.206.191:3900'],
    );
    expect(adminUrl.url).toContain('token=***');
    expect(adminUrl.url).not.toContain('secret123');
    expect(adminUrl.isWorkRelated).toBe(true);
    expect(adminUrl.isDouyin).toBe(false);

    const douyinUrl = sanitizeInspectUrl('https://live.douyin.com/941236185866?aid=abc');
    expect(douyinUrl.isDouyin).toBe(true);
    expect(douyinUrl.isWorkRelated).toBe(true);

    const taobaoUrl = sanitizeInspectUrl('https://s.taobao.com/search?q=snack&auth=xyz');
    expect(taobaoUrl.isDouyin).toBe(false);
    expect(taobaoUrl.isWorkRelated).toBe(false);
    expect(taobaoUrl.url).toContain('auth=***');
    expect(taobaoUrl.url).not.toContain('xyz');
  });

  it('summarizes tab counts and sorts active tab first', () => {
    const summary = summarizeInspectTabs(
      [
        {
          id: 1,
          title: '购物网站',
          url: 'https://www.taobao.com/',
          active: false,
          audible: true,
        },
        {
          id: 2,
          title: '振林家具旗舰店的抖音直播间',
          url: 'https://live.douyin.com/941236185866',
          active: true,
          audible: true,
        },
      ],
      ['http://42.194.206.191:3900'],
    );
    expect(summary.totalTabCount).toBe(2);
    expect(summary.douyinTabCount).toBe(1);
    expect(summary.nonWorkTabCount).toBe(1);
    expect(summary.activeTabTitle).toBe('振林家具旗舰店的抖音直播间');
    expect(summary.tabs[0].active).toBe(true);
    expect(summary.maskedTabCount).toBe(0);
    expect(summary.activeTabIsDouyin).toBe(true);
  });

  it('masks non-Douyin tabs and non-Douyin active tab details when douyinOnly is enabled', () => {
    const summary = summarizeInspectTabs(
      [
        {
          id: 1,
          title: '个人微信/私人购物页',
          url: 'https://www.taobao.com/secret?token=abc',
          active: true,
          audible: false,
        },
        {
          id: 2,
          title: '敬杰家具旗舰店的抖音直播间',
          url: 'https://live.douyin.com/942848568655',
          active: false,
          audible: true,
        },
      ],
      ['http://42.194.206.191:3900'],
      { douyinOnly: true },
    );
    expect(summary.totalTabCount).toBe(2);
    expect(summary.douyinTabCount).toBe(1);
    expect(summary.maskedTabCount).toBe(1);
    expect(summary.tabs).toHaveLength(1);
    expect(summary.tabs[0].domain).toBe('live.douyin.com');
    expect(summary.activeTabIsDouyin).toBe(false);
    expect(summary.activeTabUrl).toBeUndefined();
    expect(summary.activeTabTitle).toContain('非抖音页面');
  });
});
