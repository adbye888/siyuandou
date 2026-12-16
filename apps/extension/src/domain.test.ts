import { describe, expect, it } from 'vitest';
import {
  detectPageMode,
  isDouyinDomainUrl,
  isLiveControlUrl,
  isSupportedExtensionUrl,
} from './domain.js';

describe('isDouyinDomainUrl & live control URL matching', () => {
  it('accepts douyin.com and all of its https subdomains', () => {
    expect(isDouyinDomainUrl('https://douyin.com/')).toBe(true);
    expect(isDouyinDomainUrl('https://www.douyin.com/')).toBe(true);
    expect(isDouyinDomainUrl('https://live.douyin.com/123456')).toBe(true);
  });

  it('rejects lookalike domains and non-https URLs', () => {
    expect(isDouyinDomainUrl('https://notdouyin.com/')).toBe(false);
    expect(isDouyinDomainUrl('https://douyin.com.evil.example/')).toBe(false);
    expect(isDouyinDomainUrl('http://live.douyin.com/123456')).toBe(false);
    expect(isDouyinDomainUrl('not-a-url')).toBe(false);
  });

  it('identifies Douyin live control URLs separately and detects pageMode', () => {
    const controlUrl =
      'https://fxg.jinritemai.com/ffa/content-tool/live/control?btm_ppre=a2427.b76571.c902327.d871297';
    const buyinControlUrl = 'https://buyin.jinritemai.com/dashboard/live/control';
    expect(isLiveControlUrl(controlUrl)).toBe(true);
    expect(isLiveControlUrl(buyinControlUrl)).toBe(true);
    expect(isLiveControlUrl('https://fxg.jinritemai.com/ffa/mshop/order/list')).toBe(false);
    expect(isLiveControlUrl('https://live.douyin.com/942848568655')).toBe(false);

    expect(isSupportedExtensionUrl(controlUrl)).toBe(true);
    expect(isSupportedExtensionUrl('https://live.douyin.com/942848568655')).toBe(true);
    expect(isSupportedExtensionUrl('https://example.com/')).toBe(false);

    expect(detectPageMode(controlUrl)).toBe('live_control');
    expect(detectPageMode('https://live.douyin.com/942848568655')).toBe('live_room');
    expect(detectPageMode('https://example.com/')).toBeNull();
  });
});
