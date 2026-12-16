import { describe, expect, it } from 'vitest';
import { isAnchorBadgeImageSrc, isAnchorBadgeLabel } from './content/douyin-observer.js';

describe('isAnchorBadgeLabel', () => {
  it('recognizes Douyin anchor and store host badges', () => {
    expect(isAnchorBadgeLabel('主播')).toBe(true);
    expect(isAnchorBadgeLabel(' 主播 ')).toBe(true);
    expect(isAnchorBadgeLabel('本店主播')).toBe(true);
    expect(isAnchorBadgeLabel('店铺主播')).toBe(true);
    expect(isAnchorBadgeLabel('官方主播')).toBe(true);
    expect(isAnchorBadgeLabel('房管')).toBe(true);
    expect(isAnchorBadgeLabel('管理员')).toBe(true);
    expect(isAnchorBadgeLabel('场控')).toBe(true);
  });

  it('does not treat buyer nicknames or ordinary chat text as anchor badges', () => {
    expect(isAnchorBadgeLabel('张主播粉丝')).toBe(false);
    expect(isAnchorBadgeLabel('普通买家')).toBe(false);
    expect(isAnchorBadgeLabel('直播间')).toBe(false);
  });
});

describe('isAnchorBadgeImageSrc', () => {
  it('recognizes Douyin webcast anchor badge image URLs', () => {
    expect(
      isAnchorBadgeImageSrc(
        'https://p3-webcast.douyinpic.com/img/webcast/webcast_anchor_badge.png~tplv-obj.image',
      ),
    ).toBe(true);
    expect(
      isAnchorBadgeImageSrc('https://cdn.example.com/img/shop_anchor_icon.png'),
    ).toBe(true);
  });

  it('does not flag buyer user grade or fansclub badge images as anchor', () => {
    expect(
      isAnchorBadgeImageSrc(
        'https://p3-webcast.douyinpic.com/img/webcast/new_user_grade_level_v1_1.png~tplv-obj.image',
      ),
    ).toBe(false);
    expect(
      isAnchorBadgeImageSrc('https://p3-webcast.douyinpic.com/img/webcast/fansclub_badge_1.png'),
    ).toBe(false);
  });
});
