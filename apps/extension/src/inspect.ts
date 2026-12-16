import type { OperatorInspectTabItem } from '@douyin-assistant/shared';

const SENSITIVE_QUERY_KEY_RE =
  /(token|password|passwd|pwd|secret|key|code|auth|cookie|session|ticket|sign|signature|access_token)/i;

const DOUYIN_HOST_RE = /(^|\.)(douyin\.com|jinritemai\.com|douyincdn\.com)$/i;

export interface RawInspectTabInput {
  id?: number;
  windowId?: number;
  title?: string;
  url?: string;
  active?: boolean;
  audible?: boolean;
}

export function sanitizeInspectUrl(
  rawUrl: string,
  workOrigins: string[] = [],
): {
  url: string;
  domain: string;
  isDouyin: boolean;
  isWorkRelated: boolean;
} {
  const input = String(rawUrl || '').trim();
  if (!input) {
    return {
      url: '(空白标签页)',
      domain: 'unknown',
      isDouyin: false,
      isWorkRelated: false,
    };
  }

  try {
    const parsed = new URL(input);
    const protocol = parsed.protocol.toLowerCase();
    if (protocol === 'chrome:' || protocol === 'edge:' || protocol === 'about:') {
      return {
        url: `${parsed.protocol}//${parsed.hostname || parsed.pathname}`,
        domain: parsed.protocol.replace(/:$/, ''),
        isDouyin: false,
        isWorkRelated: true,
      };
    }

    for (const key of [...parsed.searchParams.keys()]) {
      if (SENSITIVE_QUERY_KEY_RE.test(key)) {
        parsed.searchParams.set(key, '***');
      }
    }

    const hostname = parsed.hostname.toLowerCase();
    const isDouyin = DOUYIN_HOST_RE.test(hostname);
    const origin = parsed.origin.toLowerCase();
    const normalizedWorkOrigins = new Set(
      workOrigins
        .map((item) => {
          try {
            return new URL(item).origin.toLowerCase();
          } catch {
            return '';
          }
        })
        .filter(Boolean),
    );
    const isLocalWorkbench =
      origin === 'http://127.0.0.1:3880' || origin === 'http://localhost:3880';
    const isWorkRelated = isDouyin || isLocalWorkbench || normalizedWorkOrigins.has(origin);

    return {
      url: parsed.toString(),
      domain: hostname || parsed.protocol.replace(/:$/, ''),
      isDouyin,
      isWorkRelated,
    };
  } catch {
    return {
      url: input.slice(0, 200),
      domain: 'unknown',
      isDouyin: false,
      isWorkRelated: false,
    };
  }
}

export function summarizeInspectTabs(
  rawTabs: RawInspectTabInput[],
  workOrigins: string[] = [],
): {
  tabs: OperatorInspectTabItem[];
  totalTabCount: number;
  douyinTabCount: number;
  nonWorkTabCount: number;
  activeTabTitle?: string;
  activeTabUrl?: string;
} {
  const tabs: OperatorInspectTabItem[] = rawTabs.map((tab) => {
    const sanitized = sanitizeInspectUrl(tab.url || '', workOrigins);
    return {
      id: tab.id,
      windowId: tab.windowId,
      title: String(tab.title || '').trim() || sanitized.domain || '未命名标签页',
      url: sanitized.url,
      domain: sanitized.domain,
      active: Boolean(tab.active),
      audible: Boolean(tab.audible),
      isDouyin: sanitized.isDouyin,
      isWorkRelated: sanitized.isWorkRelated,
    };
  });

  tabs.sort((a, b) => {
    if (a.active !== b.active) return Number(b.active) - Number(a.active);
    if (a.isWorkRelated !== b.isWorkRelated) return Number(a.isWorkRelated) - Number(b.isWorkRelated);
    if (Boolean(a.audible) !== Boolean(b.audible)) return Number(Boolean(b.audible)) - Number(Boolean(a.audible));
    return a.domain.localeCompare(b.domain);
  });

  const activeTab = tabs.find((t) => t.active);
  const douyinTabCount = tabs.filter((t) => t.isDouyin).length;
  const nonWorkTabCount = tabs.filter((t) => !t.isWorkRelated).length;

  return {
    tabs,
    totalTabCount: tabs.length,
    douyinTabCount,
    nonWorkTabCount,
    activeTabTitle: activeTab?.title,
    activeTabUrl: activeTab?.url,
  };
}
