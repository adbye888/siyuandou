import type {
  AdminPermissions,
  AiAnalysisScope,
  AiFaqSuggestion,
  AsrAccountPublic,
  AsrAccountQuotas,
  AsrEngineKind,
  AsrPoolOverview,
  AsrRoutingConfig,
  AssistantStateBundle,
  AudioRecordingMode,
  AudioScriptAnalysisJob,
  AudioScriptAnalysisResult,
  AudioScriptShortcutSuggestion,
  AudioSessionRecord,
  AudioSessionSummary,
  BuyerJourneyVersion,
  CloudAiAnalysisJob,
  CloudAiAnalysisResult,
  CloudDeployStatus,
  CloudExtensionPackage,
  CloudInspectPolicy,
  CloudLiveProductSummary,
  CloudLiveTimelineAnalytics,
  CloudOnlineOperator,
  CloudStorageSummary,
  CloudTopicInsights,
  CloudTopicRecord,
  CloudUserOverride,
  CloudUserPublic,
  CloudUserRole,
  ConfigBundleImportMode,
  ConfigBundleImportSummary,
  ConfigBundlePackage,
  ConfigBundleSectionKey,
  DailyDigestConfig,
  DailyDigestReport,
  DailyDigestWebhookType,
  ExtensionLatestInfo,
  KpiTargetsConfig,
  LiveConsoleProductItem,
  LlmBenchmarkMode,
  LlmBenchmarkResponse,
  OperatorActionEvent,
  OperatorInspectMode,
  OperatorInspectResult,
  OperatorKpiSummary,
  RemoteNoticeDisplayMode,
  UserFeaturePermissions,
} from '@douyin-assistant/shared';
import type {
  ProductFieldQuickTagsMap,
  ProductQuickTagFieldKey,
} from './productQuickTags';

const TOKEN_STORAGE_KEY = 'jjzl_cloud_admin_token';

export function getStoredToken(): string {
  return localStorage.getItem(TOKEN_STORAGE_KEY) || '';
}

export function setStoredToken(token: string): void {
  if (token) localStorage.setItem(TOKEN_STORAGE_KEY, token);
  else localStorage.removeItem(TOKEN_STORAGE_KEY);
}

export async function downloadAuthenticatedFile(
  url: string,
  fallbackFilename: string,
): Promise<{ ok: boolean; error?: string }> {
  const token = getStoredToken();
  const resp = await fetch(url, {
    method: 'GET',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (resp.status === 401) {
    setStoredToken('');
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('jjzl-auth-expired'));
    }
    return { ok: false, error: '登录状态已失效，请重新登录' };
  }
  if (!resp.ok) {
    let errMsg = `导出失败 (HTTP ${resp.status})`;
    try {
      const parsed = (await resp.json()) as { error?: string };
      if (parsed.error) errMsg = parsed.error;
    } catch {
      // ignore non-JSON body
    }
    return { ok: false, error: errMsg };
  }
  const blob = await resp.blob();
  const disposition = resp.headers.get('Content-Disposition') || '';
  const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  const asciiMatch = disposition.match(/filename="?([^";]+)"?/i);
  let filename = fallbackFilename;
  if (utf8Match?.[1]) {
    try {
      filename = decodeURIComponent(utf8Match[1]);
    } catch {
      filename = utf8Match[1];
    }
  } else if (asciiMatch?.[1]) {
    filename = asciiMatch[1];
  }
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
  return { ok: true };
}

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const token = getStoredToken();
  const resp = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers || {}),
    },
  });
  const rawText = await resp.text();
  let data: T & { ok?: boolean; error?: string };
  try {
    data = (rawText ? JSON.parse(rawText) : { ok: resp.ok }) as T & {
      ok?: boolean;
      error?: string;
    };
  } catch {
    data = { ok: false, error: `HTTP ${resp.status}` } as T & {
      ok?: boolean;
      error?: string;
    };
  }
  if (resp.status === 401) {
    setStoredToken('');
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('jjzl-auth-expired'));
    }
  }
  return data;
}

export const cloudAdminApi = {
  login: (username: string, password: string) =>
    apiFetch<{ ok: boolean; token?: string; user?: CloudUserPublic; error?: string }>(
      '/api/auth/login',
      {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      },
    ),

  me: () =>
    apiFetch<{ ok: boolean; user?: CloudUserPublic; token?: string; error?: string }>(
      '/api/auth/me',
    ),

  changePassword: (oldPassword: string, newPassword: string) =>
    apiFetch<{ ok: boolean; token?: string; error?: string }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ oldPassword, newPassword }),
    }),

  getOverview: (date: string) =>
    apiFetch<{
      ok: boolean;
      date: string;
      onlineCount: number;
      online: CloudOnlineOperator[];
      summary: OperatorKpiSummary;
      targets: KpiTargetsConfig;
      configVersion: number;
      latestExtensionAppVersion?: string;
      latestExtensionBuildId?: string;
      latestExtension?: ExtensionLatestInfo;
      recentEvents: OperatorActionEvent[];
    }>(`/api/admin/overview?date=${encodeURIComponent(date)}`),

  getKpiReport: (params: {
    date?: string;
    startDate?: string;
    endDate?: string;
    operatorId?: string;
  }) => {
    const q = new URLSearchParams();
    if (params.date) q.set('date', params.date);
    if (params.startDate) q.set('startDate', params.startDate);
    if (params.endDate) q.set('endDate', params.endDate);
    if (params.operatorId) q.set('operatorId', params.operatorId);
    return apiFetch<{
      ok: boolean;
      dates: string[];
      summary: OperatorKpiSummary;
      targets: KpiTargetsConfig;
    }>(`/api/admin/reports/kpi?${q.toString()}`);
  },

  getEvents: (params: { date?: string; startDate?: string; endDate?: string; operatorId?: string }) => {
    const q = new URLSearchParams();
    if (params.date) q.set('date', params.date);
    if (params.startDate) q.set('startDate', params.startDate);
    if (params.endDate) q.set('endDate', params.endDate);
    if (params.operatorId) q.set('operatorId', params.operatorId);
    return apiFetch<{ ok: boolean; total: number; events: OperatorActionEvent[] }>(
      `/api/admin/reports/events?${q.toString()}`,
    );
  },

  downloadReportsCsv: (params: {
    kind: 'kpi' | 'events';
    date?: string;
    startDate?: string;
    endDate?: string;
    operatorId?: string;
  }) => {
    const q = new URLSearchParams({ kind: params.kind, format: 'csv' });
    if (params.startDate || params.endDate) {
      if (params.startDate) q.set('startDate', params.startDate);
      if (params.endDate) q.set('endDate', params.endDate);
    } else if (params.date) {
      q.set('date', params.date);
    }
    if (params.operatorId) q.set('operatorId', params.operatorId);
    const dateTag = params.date || params.startDate || params.endDate || 'export';
    return downloadAuthenticatedFile(
      `/api/admin/reports/export?${q.toString()}`,
      `operator-${params.kind}-${dateTag}.csv`,
    );
  },

  getUsers: () =>
    apiFetch<{ ok: boolean; users: CloudUserPublic[]; overrides: CloudUserOverride[] }>(
      '/api/admin/users',
    ),

  createUser: (payload: {
    username: string;
    password: string;
    displayName: string;
    role: CloudUserRole;
    adminPermissions?: Partial<AdminPermissions>;
    featurePermissions?: Partial<UserFeaturePermissions>;
    boundStoreId?: string;
    notes?: string;
  }) =>
    apiFetch<{ ok: boolean; user?: CloudUserPublic; error?: string }>('/api/admin/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateUser: (
    id: string,
    payload: {
      displayName?: string;
      role?: CloudUserRole;
      adminPermissions?: Partial<AdminPermissions>;
      featurePermissions?: Partial<UserFeaturePermissions>;
      enabled?: boolean;
      boundStoreId?: string | null;
      notes?: string;
      password?: string;
    },
  ) =>
    apiFetch<{ ok: boolean; user?: CloudUserPublic; error?: string }>(
      `/api/admin/users/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
    ),

  deleteUser: (id: string) =>
    apiFetch<{ ok: boolean; error?: string }>(`/api/admin/users/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getTeamConfig: () =>
    apiFetch<{
      ok: boolean;
      configVersion: number;
      updatedAt: number;
      updatedBy: string;
      notice?: string;
      lastPushMode?: ConfigBundleImportMode;
      state: AssistantStateBundle;
      kpiTargets: KpiTargetsConfig;
    }>('/api/admin/config'),

  saveTeamConfig: (payload: {
    state?: Partial<AssistantStateBundle>;
    kpiTargets?: Partial<KpiTargetsConfig>;
    notice?: string;
    pushImmediately?: boolean;
    pushSections?: ConfigBundleSectionKey[];
    pushMode?: ConfigBundleImportMode;
    targetUserIds?: string[];
    targetStoreId?: string;
  }) =>
    apiFetch<{
      ok: boolean;
      configVersion: number;
      state: AssistantStateBundle;
      kpiTargets: KpiTargetsConfig;
      pushedClients: number;
      error?: string;
    }>('/api/admin/config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  exportBundle: (sections?: ConfigBundleSectionKey[], includeApiKeys = false) =>
    apiFetch<{ ok: boolean; bundle: ConfigBundlePackage }>('/api/admin/config/export-bundle', {
      method: 'POST',
      body: JSON.stringify({ sections, includeApiKeys }),
    }),

  importBundle: (payload: {
    rawText: string;
    mode: ConfigBundleImportMode;
    selectedSections?: ConfigBundleSectionKey[];
    preserveLocalApiKeys?: boolean;
    pushImmediately?: boolean;
    targetUserIds?: string[];
  }) =>
    apiFetch<{
      ok: boolean;
      configVersion?: number;
      summary?: ConfigBundleImportSummary;
      state?: AssistantStateBundle;
      pushedClients?: number;
      error?: string;
    }>('/api/admin/config/import-bundle', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getUserOverride: (userId: string) =>
    apiFetch<{ ok: boolean; override: CloudUserOverride | null }>(
      `/api/admin/users/${encodeURIComponent(userId)}/override`,
    ),

  saveUserOverride: (
    userId: string,
    payload: {
      forceRoleMode?: CloudUserOverride['forceRoleMode'] | '' | null;
      assignedStoreId?: string | null;
      bundlePatch?: ConfigBundlePackage | null;
      clear?: boolean;
      pushImmediately?: boolean;
      notice?: string;
    },
  ) =>
    apiFetch<{ ok: boolean; override: CloudUserOverride | null; pushedClients: number; error?: string }>(
      `/api/admin/users/${encodeURIComponent(userId)}/override`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
    ),

  pushConfig: (payload: {
    targetUserIds?: string[];
    sections?: ConfigBundleSectionKey[];
    mode?: ConfigBundleImportMode;
    notice?: string;
  }) =>
    apiFetch<{ ok: boolean; configVersion: number; pushedClients: number }>('/api/admin/push-config', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  saveWarmupAccounts: (nicknames: string[], pushToClients = true) =>
    apiFetch<{
      ok: boolean;
      nicknames: string[];
      configVersion: number;
      pushedClients: number;
      error?: string;
    }>('/api/admin/warmup-accounts', {
      method: 'PUT',
      body: JSON.stringify({ nicknames, pushToClients }),
    }),

  getProductQuickTags: () =>
    apiFetch<{
      ok: boolean;
      tags: ProductFieldQuickTagsMap;
      defaults: ProductFieldQuickTagsMap;
      updatedAt: number;
      updatedBy: string;
    }>('/api/admin/product-quick-tags'),

  saveProductQuickTags: (payload: {
    tags?: Partial<ProductFieldQuickTagsMap>;
    reset?: boolean;
    resetField?: ProductQuickTagFieldKey;
  }) =>
    apiFetch<{
      ok: boolean;
      tags: ProductFieldQuickTagsMap;
      updatedAt: number;
      updatedBy: string;
      error?: string;
    }>('/api/admin/product-quick-tags', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  sendNotice: (payload: {
    targetUserIds?: string[];
    message: string;
    level?: 'info' | 'warning';
    displayMode?: RemoteNoticeDisplayMode;
    autoCloseSeconds?: number;
  }) =>
    apiFetch<{ ok: boolean; sentCount: number; error?: string }>('/api/admin/notify', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  inspectOnlineOperator: (userId: string, mode: OperatorInspectMode = 'both') =>
    apiFetch<{ ok: boolean; result?: OperatorInspectResult; error?: string }>(
      `/api/admin/online/${encodeURIComponent(userId)}/inspect`,
      {
        method: 'POST',
        body: JSON.stringify({ mode }),
      },
    ),

  getTopicInsights: (params: {
    date?: string;
    startDate?: string;
    endDate?: string;
    startTime?: number;
    endTime?: number;
    operatorId?: string;
    storeId?: string;
    roomId?: string;
    dedupe?: boolean;
    senderType?: string;
    messageKind?: string;
    keyword?: string;
  }) => {
    const q = new URLSearchParams();
    if (params.date) q.set('date', params.date);
    if (params.startDate) q.set('startDate', params.startDate);
    if (params.endDate) q.set('endDate', params.endDate);
    if (params.startTime) q.set('startTime', String(params.startTime));
    if (params.endTime) q.set('endTime', String(params.endTime));
    if (params.operatorId) q.set('operatorId', params.operatorId);
    if (params.storeId) q.set('storeId', params.storeId);
    if (params.roomId) q.set('roomId', params.roomId);
    if (params.dedupe) q.set('dedupe', '1');
    if (params.senderType) q.set('senderType', params.senderType);
    if (params.messageKind) q.set('messageKind', params.messageKind);
    if (params.keyword) q.set('keyword', params.keyword);
    return apiFetch<{
      ok: boolean;
      date: string;
      dates: string[];
      insights: CloudTopicInsights;
      records: CloudTopicRecord[];
    }>(`/api/admin/topics/insights?${q.toString()}`);
  },

  downloadTopicsCsv: (params: {
    date?: string;
    startDate?: string;
    endDate?: string;
    startTime?: number;
    endTime?: number;
    operatorId?: string;
    storeId?: string;
    roomId?: string;
    senderType?: string;
    messageKind?: string;
    keyword?: string;
  }) => {
    const q = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== '') q.set(key, String(value));
    }
    const dateTag = params.date || params.startDate || params.endDate || 'export';
    return downloadAuthenticatedFile(
      `/api/admin/topics/export?${q.toString()}`,
      `buyer-questions-${dateTag}.csv`,
    );
  },

  getLiveProducts: (params: {
    date?: string;
    storeId?: string;
    roomId?: string;
    keyword?: string;
    sortBy?: 'mentions' | 'potential' | 'gmv' | 'index' | 'unmatched';
    fallbackLatest?: boolean;
  }) => {
    const q = new URLSearchParams();
    if (params.date) q.set('date', params.date);
    if (params.storeId) q.set('storeId', params.storeId);
    if (params.roomId) q.set('roomId', params.roomId);
    if (params.keyword) q.set('keyword', params.keyword);
    if (params.sortBy) q.set('sortBy', params.sortBy);
    if (params.fallbackLatest) q.set('fallbackLatest', '1');
    return apiFetch<{
      ok: boolean;
      date: string;
      dates: string[];
      summary: CloudLiveProductSummary;
    }>(`/api/admin/live-products?${q.toString()}`);
  },

  importLiveProductsToLibrary: (payload: {
    storeId: string;
    items: LiveConsoleProductItem[];
    pushToClients?: boolean;
  }) =>
    apiFetch<{
      ok: boolean;
      addedCount?: number;
      updatedCount?: number;
      pushedClients?: number;
      error?: string;
    }>('/api/admin/live-products/import-to-library', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getLiveMetrics: (params: {
    date?: string;
    storeId?: string;
    roomId?: string;
    bucketMinutes?: 15 | 30 | 60;
  }) => {
    const q = new URLSearchParams();
    if (params.date) q.set('date', params.date);
    if (params.storeId) q.set('storeId', params.storeId);
    if (params.roomId) q.set('roomId', params.roomId);
    if (params.bucketMinutes) q.set('bucketMinutes', String(params.bucketMinutes));
    return apiFetch<{
      ok: boolean;
      dates: string[];
      analytics: CloudLiveTimelineAnalytics;
    }>(`/api/admin/live-metrics?${q.toString()}`);
  },

  getAiAnalyses: () =>
    apiFetch<{ ok: boolean; analyses: CloudAiAnalysisResult[]; dates: string[] }>(
      '/api/admin/ai/analyses',
    ),

  analyzeScripts: (payload: {
    date?: string;
    startDate?: string;
    endDate?: string;
    startTime?: number;
    endTime?: number;
    storeId?: string;
    scope: AiAnalysisScope;
  }) =>
    apiFetch<{ ok: boolean; analysis?: CloudAiAnalysisResult; error?: string }>(
      '/api/admin/ai/analyze',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  startAiAnalysisJob: (payload: {
    date?: string;
    startDate?: string;
    endDate?: string;
    startTime?: number;
    endTime?: number;
    storeId?: string;
    scope: AiAnalysisScope;
  }) =>
    apiFetch<{ ok: boolean; job?: CloudAiAnalysisJob; error?: string }>(
      '/api/admin/ai/analyze-jobs',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  getAiAnalysisJob: (id: string) =>
    apiFetch<{ ok: boolean; job?: CloudAiAnalysisJob; error?: string }>(
      `/api/admin/ai/analyze-jobs/${encodeURIComponent(id)}`,
    ),

  listAiAnalysisJobs: () =>
    apiFetch<{ ok: boolean; jobs: CloudAiAnalysisJob[] }>('/api/admin/ai/analyze-jobs'),

  markAiAnalysisApplied: (id: string, appliedFaqCount: number, appliedWarmupCount: number) =>
    apiFetch<{ ok: boolean; analysis?: CloudAiAnalysisResult; error?: string }>(
      `/api/admin/ai/analyses/${encodeURIComponent(id)}/applied`,
      {
        method: 'POST',
        body: JSON.stringify({ appliedFaqCount, appliedWarmupCount }),
      },
    ),

  benchmarkModels: (mode: LlmBenchmarkMode, runs: number) =>
    apiFetch<{ ok: boolean; benchmark?: LlmBenchmarkResponse; error?: string }>(
      '/api/admin/ai/benchmark',
      {
        method: 'POST',
        body: JSON.stringify({ mode, runs }),
      },
    ),

  getExtensionPackages: () =>
    apiFetch<{
      ok: boolean;
      packages: CloudExtensionPackage[];
      extensionReady: boolean;
      extensionDistDir: string;
      publicServerUrl?: string;
      latestExtension?: ExtensionLatestInfo;
    }>('/api/admin/extension-packages'),

  createExtensionPackage: (payload: {
    name?: string;
    userId: string;
    storeId?: string;
    sections?: ConfigBundleSectionKey[];
    expiresInDays?: number;
  }) =>
    apiFetch<{
      ok: boolean;
      package?: CloudExtensionPackage;
      activationKey?: string;
      error?: string;
    }>('/api/admin/extension-packages', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateExtensionPackage: (
    id: string,
    payload: { enabled?: boolean; name?: string; expiresAt?: number | null },
  ) =>
    apiFetch<{ ok: boolean; package?: CloudExtensionPackage; error?: string }>(
      `/api/admin/extension-packages/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
    ),

  deleteExtensionPackage: (id: string) =>
    apiFetch<{ ok: boolean; error?: string }>(
      `/api/admin/extension-packages/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  getDeployStatus: () =>
    apiFetch<{
      ok: boolean;
      webhookEnabled: boolean;
      branch: string;
      status: CloudDeployStatus;
    }>('/api/admin/deploy/status'),

  getBackupSummary: () =>
    apiFetch<{ ok: boolean; summary?: CloudStorageSummary; error?: string }>(
      '/api/admin/backup/summary',
    ),

  getBackupDownloadUrl: () =>
    `/api/admin/backup/download?token=${encodeURIComponent(getStoredToken())}`,

  getInspectPolicy: () =>
    apiFetch<{ ok: boolean; policy: CloudInspectPolicy; error?: string }>(
      '/api/admin/inspect-policy',
    ),

  updateInspectPolicy: (payload: { douyinOnly: boolean }) =>
    apiFetch<{ ok: boolean; policy?: CloudInspectPolicy; error?: string }>(
      '/api/admin/inspect-policy',
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
    ),

  getDailyDigests: () =>
    apiFetch<{
      ok: boolean;
      config: DailyDigestConfig;
      digests: DailyDigestReport[];
      availableDates: string[];
      totalPendingWarmups: number;
      totalPendingFaqs: number;
      error?: string;
    }>('/api/admin/daily-digests'),

  generateDailyDigest: (date?: string) =>
    apiFetch<{
      ok: boolean;
      digest?: DailyDigestReport;
      digests?: DailyDigestReport[];
      totalPendingWarmups?: number;
      totalPendingFaqs?: number;
      error?: string;
    }>('/api/admin/daily-digests/generate', {
      method: 'POST',
      body: JSON.stringify({ date }),
    }),

  saveDailyDigestConfig: (patch: Partial<DailyDigestConfig>) =>
    apiFetch<{ ok: boolean; config?: DailyDigestConfig; error?: string }>(
      '/api/admin/daily-digests/config',
      {
        method: 'PUT',
        body: JSON.stringify(patch),
      },
    ),

  decideDailyDigest: (payload: {
    date: string;
    storeId: string;
    warmupActions?: Array<{
      id: string;
      action: 'accept' | 'dismiss';
      text?: string;
      category?: string;
    }>;
    faqActions?: Array<{
      id: string;
      action: 'accept' | 'dismiss';
      question?: string;
      answer?: string;
      category?: string;
      keywords?: string[];
    }>;
    disableWarmupIds?: string[];
    pushToClients?: boolean;
  }) =>
    apiFetch<{
      ok: boolean;
      digest?: DailyDigestReport;
      digests?: DailyDigestReport[];
      addedWarmupCount: number;
      addedFaqCount: number;
      disabledWarmupCount?: number;
      skippedDuplicateCount: number;
      pushedClients?: number;
      totalPendingWarmups?: number;
      totalPendingFaqs?: number;
      error?: string;
    }>('/api/admin/daily-digests/decide', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  quickFillDailyProduct: (payload: {
    date?: string;
    storeId: string;
    linkNo: string;
    name?: string;
    douyinProductId?: string;
    thumbnailUrl?: string;
    productType?: string;
    dimensions?: string;
    material?: string;
    colors?: string;
    installationInfo?: string;
    courier?: string;
    shipFrom?: string;
    shipTime?: string;
    freeShipping?: string;
    afterSales?: string;
    priceInfo?: string;
    sellingPoints?: string;
    pushToClients?: boolean;
  }) =>
    apiFetch<{
      ok: boolean;
      created?: boolean;
      configVersion?: number;
      pushedClients?: number;
      digest?: DailyDigestReport;
      digests?: DailyDigestReport[];
      totalPendingWarmups?: number;
      totalPendingFaqs?: number;
      error?: string;
    }>('/api/admin/daily-digests/quick-fill-product', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  testDailyDigestNotify: (payload: {
    date?: string;
    webhookUrl?: string;
    webhookType?: DailyDigestWebhookType;
    adminBaseUrl?: string;
  }) =>
    apiFetch<{
      ok: boolean;
      platform?: DailyDigestWebhookType;
      status?: number;
      date?: string;
      config?: DailyDigestConfig;
      error?: string;
    }>('/api/admin/daily-digests/test-notify', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getAudioSessions: (filters?: {
    mode?: AudioRecordingMode;
    storeId?: string;
    userId?: string;
    date?: string;
  }) => {
    const q = new URLSearchParams();
    if (filters?.mode) q.set('mode', filters.mode);
    if (filters?.storeId) q.set('storeId', filters.storeId);
    if (filters?.userId) q.set('userId', filters.userId);
    if (filters?.date) q.set('date', filters.date);
    const qs = q.toString();
    return apiFetch<{ ok: boolean; sessions: AudioSessionSummary[]; error?: string }>(
      `/api/admin/audio/sessions${qs ? `?${qs}` : ''}`,
    );
  },

  getAudioSession: (id: string) =>
    apiFetch<{ ok: boolean; session?: AudioSessionRecord; error?: string }>(
      `/api/admin/audio/sessions/${encodeURIComponent(id)}`,
    ),

  deleteAudioSession: (id: string) =>
    apiFetch<{ ok: boolean; error?: string }>(
      `/api/admin/audio/sessions/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  updateAudioChunkText: (sessionId: string, chunkIndex: number, editedText: string) =>
    apiFetch<{ ok: boolean; session?: AudioSessionRecord; error?: string }>(
      `/api/admin/audio/sessions/${encodeURIComponent(sessionId)}/chunks/${chunkIndex}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ editedText }),
      },
    ),

  getAudioAnalyses: (sessionId?: string) => {
    const q = new URLSearchParams();
    if (sessionId) q.set('sessionId', sessionId);
    const qs = q.toString();
    return apiFetch<{ ok: boolean; analyses: AudioScriptAnalysisResult[]; error?: string }>(
      `/api/admin/audio/analyses${qs ? `?${qs}` : ''}`,
    );
  },

  deleteAudioAnalysis: (id: string) =>
    apiFetch<{ ok: boolean; error?: string }>(
      `/api/admin/audio/analyses/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  startAudioAnalyzeJob: (payload: {
    sessionId: string;
    targetStoreId?: string;
    targetProductIds?: string[];
    selectedChunkIndexes?: number[];
    llmProfileId?: string;
  }) =>
    apiFetch<{ ok: boolean; job?: AudioScriptAnalysisJob; error?: string }>(
      '/api/admin/audio/analyze-jobs',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  getAudioAnalyzeJobs: (sessionId?: string) => {
    const q = new URLSearchParams();
    if (sessionId) q.set('sessionId', sessionId);
    const qs = q.toString();
    return apiFetch<{ ok: boolean; jobs: AudioScriptAnalysisJob[]; error?: string }>(
      `/api/admin/audio/analyze-jobs${qs ? `?${qs}` : ''}`,
    );
  },

  getAudioAnalyzeJob: (id: string) =>
    apiFetch<{ ok: boolean; job?: AudioScriptAnalysisJob; error?: string }>(
      `/api/admin/audio/analyze-jobs/${encodeURIComponent(id)}`,
    ),

  applyAudioAnalysisToLibrary: (
    analysisId: string,
    payload: {
      storeId?: string;
      faqIndexes?: number[];
      shortcutIndexes?: number[];
      pushToClients?: boolean;
    },
  ) =>
    apiFetch<{
      ok: boolean;
      targetStoreId?: string;
      targetStoreName?: string;
      addedFaqs?: AiFaqSuggestion[];
      addedShortcuts?: AudioScriptShortcutSuggestion[];
      addedFaqCount?: number;
      addedShortcutCount?: number;
      skippedBlockedCount?: number;
      skippedDuplicateCount?: number;
      configVersion?: number;
      pushedClients?: number;
      analysis?: AudioScriptAnalysisResult;
      error?: string;
    }>(`/api/admin/audio/analyses/${encodeURIComponent(analysisId)}/apply-to-library`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getAsrOverview: (limit = 50) =>
    apiFetch<{ ok: boolean; overview?: AsrPoolOverview; error?: string }>(
      `/api/admin/asr/overview?limit=${encodeURIComponent(String(limit))}`,
    ),

  createAsrAccount: (payload: {
    name: string;
    appId: string;
    secretId: string;
    secretKey: string;
    priority?: number;
    enabled?: boolean;
    engines?: { flash: boolean; recFile: boolean };
    quotas?: Partial<AsrAccountQuotas>;
    notes?: string;
  }) =>
    apiFetch<{
      ok: boolean;
      account?: AsrAccountPublic;
      overview?: AsrPoolOverview;
      error?: string;
    }>('/api/admin/asr/accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateAsrAccount: (
    id: string,
    payload: {
      name?: string;
      appId?: string;
      secretId?: string;
      secretKey?: string;
      priority?: number;
      enabled?: boolean;
      engines?: { flash: boolean; recFile: boolean };
      quotas?: Partial<AsrAccountQuotas>;
      notes?: string;
    },
  ) =>
    apiFetch<{
      ok: boolean;
      account?: AsrAccountPublic;
      overview?: AsrPoolOverview;
      error?: string;
    }>(`/api/admin/asr/accounts/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteAsrAccount: (id: string) =>
    apiFetch<{ ok: boolean; overview?: AsrPoolOverview; error?: string }>(
      `/api/admin/asr/accounts/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  calibrateAsrAccount: (
    id: string,
    payload: {
      flashManualOffsetSec?: number;
      recFileManualOffsetSec?: number;
      flashExtraPackSec?: number;
      recFileExtraPackSec?: number;
      resetExhausted?: boolean;
      resetAuthError?: boolean;
    },
  ) =>
    apiFetch<{
      ok: boolean;
      account?: AsrAccountPublic;
      overview?: AsrPoolOverview;
      error?: string;
    }>(`/api/admin/asr/accounts/${encodeURIComponent(id)}/calibrate`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  testAsrAccount: (id: string, engine?: AsrEngineKind) =>
    apiFetch<{
      ok: boolean;
      result?: {
        ok: boolean;
        engine: AsrEngineKind;
        latencyMs: number;
        errorCode?: string;
        errorMessage?: string;
      };
      overview?: AsrPoolOverview;
      error?: string;
    }>(`/api/admin/asr/accounts/${encodeURIComponent(id)}/test`, {
      method: 'POST',
      body: JSON.stringify(engine ? { engine } : {}),
    }),

  updateAsrRouting: (patch: Partial<AsrRoutingConfig>) =>
    apiFetch<{
      ok: boolean;
      routing?: AsrRoutingConfig;
      overview?: AsrPoolOverview;
      error?: string;
    }>('/api/admin/asr/routing', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  generateBuyerJourneyScripts: (payload: {
    storeId?: string;
    targetLinkNo?: string;
    versionCount?: number;
    mode?: 'ai' | 'local';
    focusTargetLink?: boolean;
  }) =>
    apiFetch<{
      ok: boolean;
      versions?: BuyerJourneyVersion[];
      fallbackVersions?: BuyerJourneyVersion[];
      source?: 'ai' | 'local';
      model?: string;
      latencyMs?: number;
      error?: string;
    }>('/api/admin/buyer-journey/generate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
