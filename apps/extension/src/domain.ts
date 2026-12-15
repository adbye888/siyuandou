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
