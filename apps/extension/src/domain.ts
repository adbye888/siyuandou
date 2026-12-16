import type { PageMode } from '@douyin-assistant/shared';

export function isDouyinDomainUrl(rawUrl?: string): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const hostname = parsed.hostname.toLowerCase();
    return hostname === 'douyin.com' || hostname.endsWith('.douyin.com');
  } catch {
    return false;
  }
}

export function isLiveControlUrl(rawUrl?: string): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const hostname = parsed.hostname.toLowerCase();
    const isControlHost =
      hostname === 'fxg.jinritemai.com' || hostname === 'buyin.jinritemai.com';
    if (!isControlHost) return false;
    return parsed.pathname.toLowerCase().includes('live/control');
  } catch {
    return false;
  }
}

export function isSupportedExtensionUrl(rawUrl?: string): boolean {
  return isDouyinDomainUrl(rawUrl) || isLiveControlUrl(rawUrl);
}

export function detectPageMode(rawUrl?: string): PageMode | null {
  if (isLiveControlUrl(rawUrl)) return 'live_control';
  if (isDouyinDomainUrl(rawUrl)) return 'live_room';
  return null;
}
