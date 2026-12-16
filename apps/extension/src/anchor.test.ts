import { describe, expect, it } from 'vitest';
import { isAnchorBadgeLabel } from './content/douyin-observer.js';

describe('isAnchorBadgeLabel', () => {
  it('recognizes Douyin anchor and store host badges', () => {
    expect(isAnchorBadgeLabel('主播')).toBe(true);
    expect(isAnchorBadgeLabel(' 主播 ')).toBe(true);
    expect(isAnchorBadgeLabel('本店主播')).toBe(true);
    expect(isAnchorBadgeLabel('店铺主播')).toBe(true);
    expect(isAnchorBadgeLabel('官方主播')).toBe(true);
  });

  it('does not treat buyer nicknames or ordinary chat text as anchor badges', () => {
    expect(isAnchorBadgeLabel('张主播粉丝')).toBe(false);
    expect(isAnchorBadgeLabel('普通买家')).toBe(false);
    expect(isAnchorBadgeLabel('直播间')).toBe(false);
  });
});
