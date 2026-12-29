import type {
  AssistantStateBundle,
  CloudClientStatus,
  CommentItem,
  ConfigBundleImportMode,
  ConfigBundleImportSummary,
  ConfigBundlePackage,
  ConfigBundleSectionKey,
  LlmConfig,
  LlmDraftResult,
  LlmLogEntry,
  LlmMetricsSummary,
  LlmProfile,
  LlmTestResult,
  OperatorActionEvent,
  OperatorActionType,
  OperatorKpiSummary,
  TopicRecord,
  TopicSummary,
  UserContextTurn,
} from '@douyin-assistant/shared';

async function jsonReq<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  const rawText = await resp.text();
  let parsed: unknown = null;
  if (rawText.trim()) {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = null;
    }
  }
  if (!resp.ok) {
    const serverErr =
      parsed &&
      typeof parsed === 'object' &&
      'error' in parsed &&
      typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : '';
    throw new Error(serverErr || `HTTP ${resp.status}`);
  }
  if (parsed === null) {
    throw new Error(`服务返回了无效的响应格式 (HTTP ${resp.status})`);
  }
  return parsed as T;
}

export const api = {
  getState: () => jsonReq<AssistantStateBundle>('/api/state'),
  saveState: (state: AssistantStateBundle) =>
    jsonReq<AssistantStateBundle>('/api/state', {
      method: 'PUT',
      body: JSON.stringify(state),
    }),
  importFaqs: (content: string, mode: 'append' | 'replace', format?: 'csv' | 'txt' | 'json') =>
    jsonReq<{ ok: boolean; importedCount?: number; faqs?: AssistantStateBundle['faqs']; error?: string }>(
      '/api/faqs/import',
      {
        method: 'POST',
        body: JSON.stringify({ content, mode, format }),
      },
    ),
  exportBundle: (sections: ConfigBundleSectionKey[], includeApiKeys = false) =>
    jsonReq<{ ok: boolean; bundle: ConfigBundlePackage }>('/api/bundle/export', {
      method: 'POST',
      body: JSON.stringify({ sections, includeApiKeys }),
    }),
  importBundle: (payload: {
    rawText?: string;
    bundle?: ConfigBundlePackage;
    mode: ConfigBundleImportMode;
    selectedSections?: ConfigBundleSectionKey[];
    preserveLocalApiKeys?: boolean;
    dryRun?: boolean;
  }) =>
    jsonReq<{
      ok: boolean;
      dryRun?: boolean;
      bundle?: ConfigBundlePackage;
      summary?: ConfigBundleImportSummary;
      state?: AssistantStateBundle;
      error?: string;
    }>('/api/bundle/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getKpiSummary: (params: { date?: string; startDate?: string; endDate?: string }) => {
    const q = new URLSearchParams();
    if (params.date) q.set('date', params.date);
    if (params.startDate) q.set('startDate', params.startDate);
    if (params.endDate) q.set('endDate', params.endDate);
    return jsonReq<{
      ok: boolean;
      dates: string[];
      summary: OperatorKpiSummary;
      events: OperatorActionEvent[];
    }>(`/api/kpi/summary?${q.toString()}`);
  },
  recordKpiEvent: (payload: {
    actionType: OperatorActionType;
    source?: string;
    textPreview?: string;
    commentId?: string;
    commentAuthor?: string;
    commentText?: string;
  }) =>
    jsonReq<{ ok: boolean; event?: OperatorActionEvent }>('/api/kpi/event', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getCloudStatus: () =>
    jsonReq<{ ok: boolean; status: CloudClientStatus }>('/api/cloud/status'),
  cloudLogin: (serverUrl: string, username: string, password: string) =>
    jsonReq<{ ok: boolean; status: CloudClientStatus; error?: string }>('/api/cloud/login', {
      method: 'POST',
      body: JSON.stringify({ serverUrl, username, password }),
    }),
  cloudLogout: () =>
    jsonReq<{ ok: boolean; status: CloudClientStatus }>('/api/cloud/logout', { method: 'POST' }),
  cloudSyncNow: () =>
    jsonReq<{ ok: boolean; status: CloudClientStatus; state?: AssistantStateBundle; error?: string }>(
      '/api/cloud/sync-now',
      { method: 'POST' },
    ),
  getTopicDates: () => jsonReq<{ dates: string[] }>('/api/topics/dates'),
  getTopics: (date: string, questionOnly = false, unmatchedOnly = false) =>
    jsonReq<{ date: string; records: TopicRecord[]; summary: TopicSummary }>(
      `/api/topics?date=${encodeURIComponent(date)}&questionOnly=${questionOnly ? '1' : '0'}&unmatchedOnly=${unmatchedOnly ? '1' : '0'}`,
    ),
  clearTopics: (date: string) =>
    jsonReq<{ ok: boolean }>(`/api/topics?date=${encodeURIComponent(date)}`, {
      method: 'DELETE',
    }),
  testLlm: (llmConfig: LlmConfig, llmProfiles?: LlmProfile[]) =>
    jsonReq<LlmTestResult>('/api/llm/test', {
      method: 'POST',
      body: JSON.stringify({ llmConfig, llmProfiles }),
    }),
  draftReply: (
    comment: CommentItem,
    state: AssistantStateBundle,
    userContext: UserContextTurn[] = [],
  ) =>
    jsonReq<LlmDraftResult>('/api/llm/draft', {
      method: 'POST',
      body: JSON.stringify({
        comment,
        faqs: state.faqs,
        products: state.products,
        knowledgeDocs: state.knowledgeDocs,
        llmConfig: state.llmConfig,
        llmProfiles: state.llmProfiles,
        userContext,
      }),
    }),
  draftWarmup: (
    recentWarmups: string[],
    recentViewerTopics: string[],
    state: AssistantStateBundle,
  ) =>
    jsonReq<LlmDraftResult>('/api/llm/warmup', {
      method: 'POST',
      body: JSON.stringify({
        products: state.products,
        faqs: state.faqs,
        knowledgeDocs: state.knowledgeDocs,
        recentWarmups,
        recentViewerTopics,
        llmConfig: state.llmConfig,
        llmProfiles: state.llmProfiles,
      }),
    }),
  getLlmLogs: () => jsonReq<LlmLogEntry[]>('/api/llm/logs'),
  getLlmMetrics: () => jsonReq<LlmMetricsSummary>('/api/llm/metrics'),
  clearLlmLogs: () => jsonReq<{ ok: boolean }>('/api/llm/logs', { method: 'DELETE' }),
  switchStore: (storeId: string) =>
    jsonReq<AssistantStateBundle>('/api/stores/switch', {
      method: 'POST',
      body: JSON.stringify({ storeId }),
    }),
  bindCurrentRoomToStore: (storeId: string, bindBy: 'roomId' | 'title' | 'both' = 'both') =>
    jsonReq<AssistantStateBundle>('/api/stores/bind-current-room', {
      method: 'POST',
      body: JSON.stringify({ storeId, bindBy }),
    }),
};
