import { describe, expect, it } from 'vitest';
import { isDouyinDomainUrl } from './domain.js';

describe('isDouyinDomainUrl', () => {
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
});
