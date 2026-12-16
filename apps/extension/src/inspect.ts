import { isDouyinInspectHost, type OperatorInspectTabItem } from '@douyin-assistant/shared';

const SENSITIVE_QUERY_KEY_RE =
  /(token|password|passwd|pwd|secret|key|code|auth|cookie|session|ticket|sign|signature|access_token)/i;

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
    const isDouyin = isDouyinInspectHost(hostname);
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
  options?: { douyinOnly?: boolean },
): {
  tabs: OperatorInspectTabItem[];
  totalTabCount: number;
  douyinTabCount: number;
  nonWorkTabCount: number;
  maskedTabCount: number;
  activeTabTitle?: string;
  activeTabUrl?: string;
  activeTabIsDouyin: boolean;
} {
  const douyinOnly = Boolean(options?.douyinOnly);
  const allTabs: OperatorInspectTabItem[] = rawTabs.map((tab) => {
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

  allTabs.sort((a, b) => {
    if (a.active !== b.active) return Number(b.active) - Number(a.active);
    if (a.isWorkRelated !== b.isWorkRelated) return Number(a.isWorkRelated) - Number(b.isWorkRelated);
    if (Boolean(a.audible) !== Boolean(b.audible)) return Number(Boolean(b.audible)) - Number(Boolean(a.audible));
    return a.domain.localeCompare(b.domain);
  });

  const activeTab = allTabs.find((t) => t.active);
  const douyinTabCount = allTabs.filter((t) => t.isDouyin).length;
  const nonWorkTabCount = allTabs.filter((t) => !t.isWorkRelated).length;
  const visibleTabs = douyinOnly ? allTabs.filter((t) => t.isDouyin) : allTabs;
  const maskedTabCount = allTabs.length - visibleTabs.length;
  const activeTabIsDouyin = Boolean(activeTab?.isDouyin);

  return {
    tabs: visibleTabs,
    totalTabCount: allTabs.length,
    douyinTabCount,
    nonWorkTabCount,
    maskedTabCount,
    activeTabTitle: douyinOnly
      ? activeTab
        ? activeTab.isDouyin
          ? activeTab.title
          : '非抖音页面（插件已自动屏蔽）'
        : undefined
      : activeTab?.title,
    activeTabUrl: douyinOnly ? (activeTab?.isDouyin ? activeTab.url : undefined) : activeTab?.url,
    activeTabIsDouyin,
  };
}
