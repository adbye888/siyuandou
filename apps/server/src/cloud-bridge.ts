import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import WebSocket from 'ws';
import {
  APP_SEMVER,
  applyConfigBundleImport,
  applyStoreToState,
  canUserAutoSendAiReply,
  formatDateKey,
  generateId,
  isActiveOperatorAction,
  matchStoreForRoom,
  type AssistantStateBundle,
  type CloudClientStatus,
  type CloudUserPublic,
  type CloudWsClientMessage,
  type CloudWsServerMessage,
  type ConfigBundleImportMode,
  type ConfigBundlePackage,
  type KpiTargetsConfig,
  type OperatorActionEvent,
  type TopicRecord,
  type WorkspaceRoleMode,
} from '@douyin-assistant/shared';
import type { KpiLocalStorage } from './kpi-storage.js';
import type { LocalDataStorage } from './storage.js';

export function sanitizeUnauthorizedAutoSend(
  state: AssistantStateBundle,
  user?: CloudUserPublic | null,
): { state: AssistantStateBundle; changed: boolean } {
  if (canUserAutoSendAiReply(user)) {
    return { state, changed: false };
  }
  const rootEnabled = Boolean(state.llmConfig?.autoSendAiReply);
  const anyStoreEnabled = (state.stores || []).some((s) =>
    Boolean(s.llmOverride?.autoSendAiReply),
  );
  if (!rootEnabled && !anyStoreEnabled) {
    return { state, changed: false };
  }
  return {
    changed: true,
    state: {
      ...state,
      llmConfig: {
        ...state.llmConfig,
        autoSendAiReply: false,
      },
      stores: (state.stores || []).map((s) =>
        s.llmOverride?.autoSendAiReply
          ? {
              ...s,
              llmOverride: {
                ...s.llmOverride,
                autoSendAiReply: false,
              },
            }
          : s,
      ),
    },
  };
}

async function fetchJsonWithTimeout<T>(
  url: string,
  init: RequestInit = {},
  timeoutMs = 15_000,
): Promise<{ ok: boolean; status: number; data: T | null; rawText: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { ...init, signal: ctrl.signal });
    const rawText = await resp.text();
    let data: T | null = null;
    if (rawText.trim()) {
      try {
        data = JSON.parse(rawText) as T;
      } catch {
        data = null;
      }
    }
    return { ok: resp.ok, status: resp.status, data, rawText };
  } finally {
    clearTimeout(timer);
  }
}

interface CloudAuthDiskState {
  token: string;
  user?: CloudUserPublic;
  pendingEvents: OperatorActionEvent[];
  pendingTopics?: TopicRecord[];
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  renameSync(tmpPath, filePath);
}

function readJsonOrNull<T>(filePath: string): T | null {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

export interface CloudBridgeHooks {
  storage: LocalDataStorage;
  kpiStorage: KpiLocalStorage;
  getRuntimeInfo: () => {
    roomId: string;
    roomTitle: string;
    idleSeconds: number;
    appVersion?: string;
    buildId?: string;
  };
  onStateApplied: (state: AssistantStateBundle) => void;
  onNotice: (notice: {
    id: string;
    message: string;
    level?: 'info' | 'warning';
    from: string;
    timestamp: number;
  }) => void;
  onStatusChange: (status: CloudClientStatus) => void;
}

export class CloudBridgeManager {
  private hooks: CloudBridgeHooks;
  private authFilePath: string;
  private authState: CloudAuthDiskState;
  private ws: WebSocket | null = null;
  private wsConnected = false;
  private lastWsRxAt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private topicFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private authSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private eventFlushInFlight = false;
  private topicFlushInFlight = false;
  private startupValidated = false;
  private startupSynced = false;
  private backoffMs = 2000;
  private closed = false;
  private lastError = '';

  private sessionOps = 0;
  private sessionWarmups = 0;
  private sessionReplies = 0;
  private lastActionAt: number | undefined;
  private lastActionText: string | undefined;

  constructor(hooks: CloudBridgeHooks) {
    this.hooks = hooks;
    this.authFilePath = resolve(hooks.storage.dataDir, 'cloud-auth.local.json');
    this.authState = readJsonOrNull<CloudAuthDiskState>(this.authFilePath) || {
      token: '',
      pendingEvents: [],
      pendingTopics: [],
    };
    if (!Array.isArray(this.authState.pendingEvents)) {
      this.authState.pendingEvents = [];
    }
    if (!Array.isArray(this.authState.pendingTopics)) {
      this.authState.pendingTopics = [];
    }
  }

  private saveAuth(): void {
    if (this.authSaveTimer) {
      clearTimeout(this.authSaveTimer);
      this.authSaveTimer = null;
    }
    writeJsonAtomic(this.authFilePath, this.authState);
  }

  private scheduleSaveAuth(delayMs = 1500): void {
    if (this.authSaveTimer) return;
    this.authSaveTimer = setTimeout(() => {
      this.authSaveTimer = null;
      try {
        writeJsonAtomic(this.authFilePath, this.authState);
      } catch {
        // ignore transient disk write errors
      }
    }, delayMs);
  }

  getCurrentUser(): CloudUserPublic | undefined {
    return this.authState.token ? this.authState.user : undefined;
  }

  private sanitizeStorageAutoSend(broadcastIfChanged = true): AssistantStateBundle {
    const cur = this.hooks.storage.loadState();
    const { state: sanitized, changed } = sanitizeUnauthorizedAutoSend(
      cur,
      this.getCurrentUser(),
    );
    if (!changed) return cur;
    const saved = this.hooks.storage.saveState(sanitized);
    if (broadcastIfChanged) {
      this.hooks.onStateApplied(saved);
    }
    return saved;
  }

  private handleAuthRevoked(reason: string): void {
    this.disconnectWs();
    this.authState.token = '';
    this.authState.user = undefined;
    this.startupValidated = false;
    this.startupSynced = false;
    this.saveAuth();
    this.lastError = reason;
    this.sanitizeStorageAutoSend(true);
    this.hooks.onStatusChange(this.getStatus());
  }

  getStatus(): CloudClientStatus {
    const st = this.hooks.storage.loadState();
    const cloud = st.cloudConfig;
    return {
      enabled: Boolean(cloud?.enabled),
      connected: this.wsConnected,
      loggedIn: Boolean(this.authState.token && this.authState.user),
      serverUrl: cloud?.serverUrl || 'http://127.0.0.1:3900',
      user: this.authState.user,
      appliedConfigVersion: cloud?.appliedConfigVersion || 0,
      pendingEventsCount: this.authState.pendingEvents.length,
      lastSyncAt: cloud?.lastSyncAt,
      lastError: this.lastError || undefined,
    };
  }

  getOperatorIdentity(): { operatorId: string; operatorName: string } {
    const st = this.hooks.storage.loadState();
    if (this.authState.user) {
      return {
        operatorId: this.authState.user.id,
        operatorName: this.authState.user.displayName,
      };
    }
    if (st.cloudConfig?.displayName?.trim()) {
      return {
        operatorId: st.cloudConfig.username || 'local_operator',
        operatorName: st.cloudConfig.displayName.trim(),
      };
    }
    return { operatorId: 'local_operator', operatorName: '本地中控' };
  }

  async start(): Promise<void> {
    this.closed = false;
    const st = this.hooks.storage.loadState();
    const cloud = st.cloudConfig;
    if (!cloud?.enabled || !cloud.autoLogin || !this.authState.token) {
      this.sanitizeStorageAutoSend(false);
      return;
    }
    await this.autoValidateAndConnect();
  }

  async autoValidateAndConnect(): Promise<void> {
    const st = this.hooks.storage.loadState();
    const base = (st.cloudConfig?.serverUrl || '').trim().replace(/\/+$/, '');
    const tokenBefore = this.authState.token;
    if (!base || !tokenBefore) return;

    try {
      const resp = await fetchJsonWithTimeout<{
        ok?: boolean;
        user?: CloudUserPublic;
        token?: string;
        error?: string;
      }>(`${base}/api/auth/me`, {
        headers: { Authorization: `Bearer ${tokenBefore}` },
      });
      const data = resp.data;
      if (resp.status === 401 || resp.status === 403) {
        if (this.authState.token === tokenBefore) {
          this.handleAuthRevoked(data?.error || `自动登录失效 (HTTP ${resp.status})`);
        }
        return;
      }
      if (!resp.ok || !data?.ok || !data.user) {
        this.lastError = data?.error || `自动登录校验失败 (HTTP ${resp.status})`;
        this.hooks.onStatusChange(this.getStatus());
        this.scheduleReconnect();
        return;
      }

      if (this.authState.token !== tokenBefore) return;
      if (data.token) this.authState.token = data.token;
      this.authState.user = data.user;
      this.startupValidated = true;
      this.saveAuth();
      this.lastError = '';

      const latest = this.hooks.storage.loadState();
      const { state: sanitized, changed: autoSendChanged } = sanitizeUnauthorizedAutoSend(
        {
          ...latest,
          cloudConfig: {
            ...latest.cloudConfig!,
            enabled: true,
            username: data.user.username,
            displayName: data.user.displayName,
            role: data.user.role,
          },
        },
        data.user,
      );
      const saved = this.hooks.storage.saveState(sanitized);
      if (autoSendChanged) {
        this.hooks.onStateApplied(saved);
      }

      if (saved.cloudConfig?.autoSyncConfig !== false) {
        await this.syncNow(false);
      } else {
        this.startupSynced = true;
      }
      this.connectWs();
      void this.flushPendingEvents();
      void this.flushPendingTopics();
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : '无法连接云端服务器';
      this.hooks.onStatusChange(this.getStatus());
      this.scheduleReconnect();
    }
  }

  async login(
    serverUrl: string,
    username: string,
    password: string,
  ): Promise<{ ok: boolean; status: CloudClientStatus; error?: string }> {
    const cleanBase = serverUrl.trim().replace(/\/+$/, '');
    if (!cleanBase) {
      return { ok: false, status: this.getStatus(), error: '请填写云端服务器地址' };
    }
    try {
      const resp = await fetchJsonWithTimeout<{
        ok?: boolean;
        token?: string;
        user?: CloudUserPublic;
        error?: string;
      }>(`${cleanBase}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      const data = resp.data;
      if (!resp.ok || !data?.ok || !data.token || !data.user) {
        this.lastError = data?.error || `登录失败 (HTTP ${resp.status})`;
        return { ok: false, status: this.getStatus(), error: this.lastError };
      }

      this.authState.token = data.token;
      this.authState.user = data.user;
      this.startupValidated = true;
      this.saveAuth();
      this.lastError = '';

      const cur = this.hooks.storage.loadState();
      const sanitized = sanitizeUnauthorizedAutoSend(
        {
          ...cur,
          cloudConfig: {
            ...cur.cloudConfig!,
            enabled: true,
            serverUrl: cleanBase,
            username: data.user.username,
            displayName: data.user.displayName,
            role: data.user.role,
            autoLogin: true,
          },
        },
        data.user,
      ).state;
      const updated = this.hooks.storage.saveState(sanitized);
      this.hooks.onStateApplied(updated);

      if (updated.cloudConfig?.autoSyncConfig !== false) {
        await this.syncNow(false);
      } else {
        this.startupSynced = true;
      }
      await this.connectWsAndWait(1500);
      void this.flushPendingEvents();
      void this.flushPendingTopics();
      return { ok: true, status: this.getStatus() };
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : '网络请求失败';
      return { ok: false, status: this.getStatus(), error: this.lastError };
    }
  }

  logout(): CloudClientStatus {
    this.disconnectWs();
    this.authState.token = '';
    this.authState.user = undefined;
    this.startupValidated = false;
    this.startupSynced = false;
    this.saveAuth();
    this.lastError = '';
    const cur = this.hooks.storage.loadState();
    const sanitized = sanitizeUnauthorizedAutoSend(
      {
        ...cur,
        cloudConfig: {
          ...cur.cloudConfig!,
          enabled: false,
        },
      },
      undefined,
    ).state;
    const updated = this.hooks.storage.saveState(sanitized);
    this.hooks.onStateApplied(updated);
    const st = this.getStatus();
    this.hooks.onStatusChange(st);
    return st;
  }

  private applyRemotePayload(payload: {
    configVersion: number;
    mode?: 'merge' | 'overwrite';
    bundle: ConfigBundlePackage;
    forceRoleMode?: WorkspaceRoleMode;
    assignedStoreId?: string;
    kpiTargets?: KpiTargetsConfig;
  }): AssistantStateBundle {
    let cur = this.hooks.storage.loadState();
    const includesStores = (payload.bundle.sections || []).includes('stores');
    if (
      !includesStores &&
      payload.assignedStoreId &&
      cur.stores.some((s) => s.id === payload.assignedStoreId) &&
      cur.activeStoreId !== payload.assignedStoreId
    ) {
      cur = applyStoreToState(cur, payload.assignedStoreId);
    }
    const res = applyConfigBundleImport(cur, payload.bundle, {
      mode: payload.mode || 'merge',
      preserveLocalApiKeys: true,
    });
    let nextState = res.nextState;
    if (
      includesStores &&
      payload.assignedStoreId &&
      nextState.stores.some((s) => s.id === payload.assignedStoreId) &&
      nextState.activeStoreId !== payload.assignedStoreId
    ) {
      nextState = applyStoreToState(nextState, payload.assignedStoreId);
    }
    if (payload.forceRoleMode) {
      nextState = { ...nextState, roleMode: payload.forceRoleMode };
    }
    if (payload.kpiTargets) {
      nextState = { ...nextState, kpiTargets: payload.kpiTargets };
    }
    nextState = {
      ...nextState,
      cloudConfig: {
        ...cur.cloudConfig!,
        ...(nextState.cloudConfig || {}),
        appliedConfigVersion: payload.configVersion,
        lastSyncAt: Date.now(),
      },
    };
    nextState = sanitizeUnauthorizedAutoSend(nextState, this.getCurrentUser()).state;
    let saved = this.hooks.storage.saveState(nextState);
    if (!payload.assignedStoreId && saved.autoSwitchStoreByRoom) {
      const runtime = this.hooks.getRuntimeInfo();
      const matched = matchStoreForRoom(saved.stores, {
        roomId: runtime.roomId,
        roomTitle: runtime.roomTitle,
        url: '',
      });
      if (matched && matched.store.id !== saved.activeStoreId) {
        const switched = sanitizeUnauthorizedAutoSend(
          applyStoreToState(saved, matched.store.id),
          this.getCurrentUser(),
        ).state;
        saved = this.hooks.storage.saveState(switched);
      }
    }
    this.hooks.onStateApplied(saved);
    this.sendWs({
      type: 'CONFIG_ACK',
      payload: { configVersion: payload.configVersion, appliedAt: Date.now() },
    });
    this.hooks.onStatusChange(this.getStatus());
    return saved;
  }

  async syncNow(
    forceApply = true,
    modeOverride?: ConfigBundleImportMode,
  ): Promise<{ ok: boolean; error?: string; state?: AssistantStateBundle }> {
    const cur = this.hooks.storage.loadState();
    const base = (cur.cloudConfig?.serverUrl || '').trim().replace(/\/+$/, '');
    const tokenBefore = this.authState.token;
    if (!base || !tokenBefore) {
      return { ok: false, error: '尚未登录云端账号' };
    }

    try {
      const resp = await fetchJsonWithTimeout<{
        ok?: boolean;
        user?: CloudUserPublic;
        token?: string;
        configVersion?: number;
        mode?: ConfigBundleImportMode;
        bundle?: ConfigBundlePackage;
        forceRoleMode?: WorkspaceRoleMode;
        assignedStoreId?: string;
        kpiTargets?: KpiTargetsConfig;
        error?: string;
      }>(`${base}/api/client/bootstrap`, {
        headers: { Authorization: `Bearer ${tokenBefore}` },
      });
      const data = resp.data;
      if (resp.status === 401 || resp.status === 403) {
        const errMsg = data?.error || `云端授权已失效 (HTTP ${resp.status})`;
        if (this.authState.token === tokenBefore) {
          this.handleAuthRevoked(errMsg);
        }
        return { ok: false, error: errMsg };
      }
      if (!resp.ok || !data?.ok || !data.bundle) {
        return { ok: false, error: data?.error || `同步失败 (HTTP ${resp.status})` };
      }
      if (this.authState.token !== tokenBefore) {
        return { ok: false, error: '登录状态已变更，请重试同步' };
      }
      if (data.token) this.authState.token = data.token;
      if (data.user) this.authState.user = data.user;
      this.startupValidated = true;
      this.startupSynced = true;
      this.saveAuth();

      const serverVersion = data.configVersion || 1;
      const localVersion = cur.cloudConfig?.appliedConfigVersion || 0;
      if (forceApply || serverVersion !== localVersion) {
        const saved = this.applyRemotePayload({
          configVersion: serverVersion,
          mode: modeOverride || data.mode || 'overwrite',
          bundle: data.bundle,
          forceRoleMode: data.forceRoleMode,
          assignedStoreId: data.assignedStoreId,
          kpiTargets: data.kpiTargets,
        });
        return { ok: true, state: saved };
      }

      const sanitized = this.sanitizeStorageAutoSend(true);
      this.hooks.onStatusChange(this.getStatus());
      return { ok: true, state: sanitized };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '同步请求失败' };
    }
  }

  enqueueEvent(ev: OperatorActionEvent): OperatorActionEvent {
    const { operatorId, operatorName } = this.getOperatorIdentity();
    const enriched: OperatorActionEvent = {
      ...ev,
      id: ev.id || generateId('kpi'),
      date: ev.date || formatDateKey(ev.timestamp || Date.now()),
      operatorId,
      operatorName,
    };

    const appended = this.hooks.kpiStorage.appendEvent(enriched);
    if (appended && isActiveOperatorAction(enriched.actionType)) {
      this.sessionOps += 1;
      if (enriched.actionType === 'warmup_fill') this.sessionWarmups += 1;
      if (enriched.actionType === 'reply_fill') this.sessionReplies += 1;
      this.lastActionAt = enriched.timestamp;
      this.lastActionText = enriched.textPreview || enriched.actionType;
    }

    const st = this.hooks.storage.loadState();
    if (st.cloudConfig?.enabled && st.cloudConfig.autoReportKpi !== false && this.authState.token) {
      if (this.sendWs({ type: 'CLIENT_EVENT', payload: enriched })) {
        return enriched;
      }
      if (!this.authState.pendingEvents.some((p) => p.id === enriched.id)) {
        this.authState.pendingEvents.push(enriched);
        if (this.authState.pendingEvents.length > 500) {
          this.authState.pendingEvents = this.authState.pendingEvents.slice(-500);
        }
        this.saveAuth();
      }
      void this.flushPendingEvents();
    }
    return enriched;
  }

  async flushPendingEvents(): Promise<void> {
    if (this.eventFlushInFlight) return;
    const tokenBefore = this.authState.token;
    if (this.authState.pendingEvents.length === 0 || !tokenBefore) return;
    const st = this.hooks.storage.loadState();
    const base = (st.cloudConfig?.serverUrl || '').trim().replace(/\/+$/, '');
    if (!base) return;

    const batch = this.authState.pendingEvents.slice(0, 100);
    const sentIds = new Set(batch.map((b) => b.id));
    this.eventFlushInFlight = true;
    try {
      const resp = await fetchJsonWithTimeout<{ ok?: boolean; error?: string }>(
        `${base}/api/client/events`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${tokenBefore}`,
          },
          body: JSON.stringify({ events: batch }),
        },
      );
      if (resp.status === 401 || resp.status === 403) {
        if (this.authState.token === tokenBefore) {
          this.handleAuthRevoked(resp.data?.error || `事件上报鉴权失效 (HTTP ${resp.status})`);
        }
        return;
      }
      if (resp.ok && this.authState.token === tokenBefore) {
        this.authState.pendingEvents = this.authState.pendingEvents.filter(
          (e) => !sentIds.has(e.id),
        );
        this.saveAuth();
        this.hooks.onStatusChange(this.getStatus());
      }
    } catch {
      // retry next cycle
    } finally {
      this.eventFlushInFlight = false;
    }
  }

  reportTopic(record: TopicRecord): void {
    const st = this.hooks.storage.loadState();
    if (!st.cloudConfig?.enabled || !this.authState.token) return;
    const list = this.authState.pendingTopics || [];
    const next = [record, ...list.filter((item) => item.id !== record.id)].slice(0, 500);
    this.authState.pendingTopics = next;
    this.scheduleSaveAuth(1500);
    this.scheduleTopicFlush(1800);
  }

  private scheduleTopicFlush(delayMs = 2000): void {
    if (this.topicFlushTimer) return;
    this.topicFlushTimer = setTimeout(() => {
      this.topicFlushTimer = null;
      void this.flushPendingTopics();
    }, delayMs);
  }

  async flushPendingTopics(): Promise<void> {
    if (this.topicFlushTimer) {
      clearTimeout(this.topicFlushTimer);
      this.topicFlushTimer = null;
    }
    if (this.topicFlushInFlight) return;
    const tokenBefore = this.authState.token;
    const pending = this.authState.pendingTopics || [];
    if (pending.length === 0 || !tokenBefore) return;
    const st = this.hooks.storage.loadState();
    const base = (st.cloudConfig?.serverUrl || '').trim().replace(/\/+$/, '');
    if (!base) return;
    const batch = pending.slice(0, 80);
    const sentIds = new Set(batch.map((item) => item.id));
    this.topicFlushInFlight = true;
    try {
      const resp = await fetchJsonWithTimeout<{ ok?: boolean; error?: string }>(
        `${base}/api/client/topics`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${tokenBefore}`,
          },
          body: JSON.stringify({ records: batch, clientType: 'workbench' }),
        },
      );
      if (resp.status === 401 || resp.status === 403) {
        if (this.authState.token === tokenBefore) {
          this.handleAuthRevoked(resp.data?.error || `话题上报鉴权失效 (HTTP ${resp.status})`);
        }
        return;
      }
      if (resp.ok && this.authState.token === tokenBefore) {
        const latestPending = this.authState.pendingTopics || [];
        this.authState.pendingTopics = latestPending.filter((item) => !sentIds.has(item.id));
        this.saveAuth();
        if (this.authState.pendingTopics.length > 0) this.scheduleTopicFlush(1200);
      }
    } catch {
      // retry next cycle
    } finally {
      this.topicFlushInFlight = false;
    }
  }

  private sendWs(msg: CloudWsClientMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  private sendHeartbeat(): void {
    const st = this.hooks.storage.loadState();
    const runtime = this.hooks.getRuntimeInfo();
    const activeStore = st.stores.find((s) => s.id === st.activeStoreId);
    this.sendWs({
      type: 'CLIENT_HEARTBEAT',
      payload: {
        clientType: 'workbench',
        roomId: runtime.roomId,
        roomTitle: runtime.roomTitle,
        storeName: activeStore?.name || '默认店铺',
        roleMode: st.roleMode,
        idleSeconds: runtime.idleSeconds,
        configVersion: st.cloudConfig?.appliedConfigVersion || 0,
        sessionOps: this.sessionOps,
        sessionWarmups: this.sessionWarmups,
        sessionReplies: this.sessionReplies,
        lastActionAt: this.lastActionAt,
        lastActionText: this.lastActionText,
        appVersion: runtime.appVersion || APP_SEMVER,
        ...(runtime.buildId ? { buildId: runtime.buildId } : {}),
      },
    });
  }

  private connectWsAndWait(timeoutMs = 1500): Promise<boolean> {
    if (this.wsConnected) return Promise.resolve(true);
    return new Promise((resolveWait) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolveWait(this.wsConnected);
        }
      }, timeoutMs);
      this.connectWs(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolveWait(this.wsConnected);
        }
      });
    });
  }

  private connectWs(onSettled?: () => void): void {
    if (this.closed || !this.authState.token) {
      onSettled?.();
      return;
    }
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      onSettled?.();
      return;
    }
    const st = this.hooks.storage.loadState();
    const base = (st.cloudConfig?.serverUrl || '').trim().replace(/\/+$/, '');
    if (!base) {
      onSettled?.();
      return;
    }
    const wsBase = base.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
    const url = `${wsBase}/ws/cloud?clientType=workbench&token=${encodeURIComponent(this.authState.token)}`;

    const sock = new WebSocket(url);
    this.ws = sock;

    sock.on('open', () => {
      if (this.ws !== sock) {
        try {
          sock.terminate();
        } catch {
          // ignore
        }
        return;
      }
      this.wsConnected = true;
      this.lastWsRxAt = Date.now();
      this.backoffMs = 2000;
      this.lastError = '';
      this.sendHeartbeat();
      this.hooks.onStatusChange(this.getStatus());
      onSettled?.();
      if (
        (!this.startupValidated || !this.startupSynced) &&
        this.hooks.storage.loadState().cloudConfig?.autoSyncConfig !== false
      ) {
        void this.syncNow(false);
      }
      void this.flushPendingEvents();
      void this.flushPendingTopics();

      if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = setInterval(() => {
        if (this.ws !== sock) return;
        if (Date.now() - this.lastWsRxAt > 65_000) {
          try {
            sock.terminate();
          } catch {
            // ignore
          }
          return;
        }
        this.sendWs({ type: 'PING', payload: Date.now() });
        this.sendHeartbeat();
        void this.flushPendingEvents();
        void this.flushPendingTopics();
      }, 20_000);
    });

    sock.on('ping', () => {
      if (this.ws !== sock) return;
      this.lastWsRxAt = Date.now();
    });

    sock.on('pong', () => {
      if (this.ws !== sock) return;
      this.lastWsRxAt = Date.now();
    });

    sock.on('message', (raw) => {
      if (this.ws !== sock) return;
      this.lastWsRxAt = Date.now();
      try {
        const msg = JSON.parse(String(raw)) as CloudWsServerMessage;
        if (msg.type === 'PONG') return;
        if (msg.type === 'REMOTE_CONFIG_PUSH') {
          this.applyRemotePayload(msg.payload);
          if (msg.payload.notice) {
            this.hooks.onNotice({
              id: generateId('notice'),
              message: msg.payload.notice,
              level: 'info',
              from: msg.payload.pushedBy,
              timestamp: Date.now(),
            });
          }
        } else if (msg.type === 'REMOTE_NOTICE') {
          this.hooks.onNotice(msg.payload);
        } else if (msg.type === 'USER_PERMISSIONS_UPDATED') {
          if (msg.payload?.user) {
            this.authState.user = msg.payload.user;
            this.saveAuth();
            this.sanitizeStorageAutoSend(true);
            this.hooks.onStatusChange(this.getStatus());
          }
        }
      } catch {
        // ignore
      }
    });

    sock.on('close', (code, reasonBuf) => {
      if (this.ws !== sock) return;
      this.wsConnected = false;
      this.ws = null;
      if (this.heartbeatTimer) {
        clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }
      onSettled?.();
      if (code === 4001 || code === 4003) {
        const reasonText =
          reasonBuf && reasonBuf.length > 0
            ? reasonBuf.toString('utf8')
            : code === 4001
              ? '登录凭证已失效，请重新登录'
              : '账号权限已变更或已被停用，请重新登录';
        this.handleAuthRevoked(reasonText);
        return;
      }
      this.hooks.onStatusChange(this.getStatus());
      this.scheduleReconnect();
    });

    sock.on('error', () => {
      if (this.ws !== sock) return;
      // handled in close
    });
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer || !this.authState.token) return;
    const st = this.hooks.storage.loadState();
    if (!st.cloudConfig?.enabled) return;

    const delay = this.backoffMs;
    this.backoffMs = Math.min(30_000, Math.round(this.backoffMs * 1.5));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.startupValidated) {
        void this.autoValidateAndConnect();
      } else {
        this.connectWs();
      }
    }, delay);
  }

  private disconnectWs(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.topicFlushTimer) {
      clearTimeout(this.topicFlushTimer);
      this.topicFlushTimer = null;
    }
    if (this.ws) {
      const oldWs = this.ws;
      this.ws = null;
      try {
        oldWs.terminate();
      } catch {
        // ignore
      }
    }
    this.wsConnected = false;
  }

  close(): void {
    this.closed = true;
    this.disconnectWs();
    if (this.authSaveTimer) {
      this.saveAuth();
    }
  }
}
