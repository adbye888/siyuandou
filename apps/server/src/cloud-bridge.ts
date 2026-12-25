import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import WebSocket from 'ws';
import {
  APP_SEMVER,
  applyConfigBundleImport,
  applyStoreToState,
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
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private topicFlushTimer: ReturnType<typeof setTimeout> | null = null;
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
    writeJsonAtomic(this.authFilePath, this.authState);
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
      return;
    }
    await this.autoValidateAndConnect();
  }

  async autoValidateAndConnect(): Promise<void> {
    const st = this.hooks.storage.loadState();
    const base = (st.cloudConfig?.serverUrl || '').trim().replace(/\/+$/, '');
    if (!base || !this.authState.token) return;

    try {
      const resp = await fetch(`${base}/api/auth/me`, {
        headers: { Authorization: `Bearer ${this.authState.token}` },
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        user?: CloudUserPublic;
        token?: string;
        error?: string;
      };
      if (!resp.ok || !data.ok || !data.user) {
        this.lastError = data.error || `自动登录失效 (HTTP ${resp.status})`;
        if (resp.status === 401 || resp.status === 403) {
          this.authState.token = '';
          this.authState.user = undefined;
          this.saveAuth();
        }
        this.hooks.onStatusChange(this.getStatus());
        return;
      }

      if (data.token) this.authState.token = data.token;
      this.authState.user = data.user;
      this.saveAuth();
      this.lastError = '';

      const latest = this.hooks.storage.loadState();
      this.hooks.storage.saveState({
        ...latest,
        cloudConfig: {
          ...latest.cloudConfig!,
          enabled: true,
          username: data.user.username,
          displayName: data.user.displayName,
          role: data.user.role,
        },
      });

      if (latest.cloudConfig?.autoSyncConfig !== false) {
        await this.syncNow(false);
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
      const resp = await fetch(`${cleanBase}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        token?: string;
        user?: CloudUserPublic;
        error?: string;
      };
      if (!resp.ok || !data.ok || !data.token || !data.user) {
        this.lastError = data.error || `登录失败 (HTTP ${resp.status})`;
        return { ok: false, status: this.getStatus(), error: this.lastError };
      }

      this.authState.token = data.token;
      this.authState.user = data.user;
      this.saveAuth();
      this.lastError = '';

      const cur = this.hooks.storage.loadState();
      const updated = this.hooks.storage.saveState({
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
      });
      this.hooks.onStateApplied(updated);

      if (updated.cloudConfig?.autoSyncConfig !== false) {
        await this.syncNow(false);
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
    this.saveAuth();
    this.lastError = '';
    const cur = this.hooks.storage.loadState();
    const updated = this.hooks.storage.saveState({
      ...cur,
      cloudConfig: {
        ...cur.cloudConfig!,
        enabled: false,
      },
    });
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
    let saved = this.hooks.storage.saveState(nextState);
    if (!payload.assignedStoreId && saved.autoSwitchStoreByRoom) {
      const runtime = this.hooks.getRuntimeInfo();
      const matched = matchStoreForRoom(saved.stores, {
        roomId: runtime.roomId,
        roomTitle: runtime.roomTitle,
        url: '',
      });
      if (matched && matched.store.id !== saved.activeStoreId) {
        saved = this.hooks.storage.saveState(applyStoreToState(saved, matched.store.id));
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
    if (!base || !this.authState.token) {
      return { ok: false, error: '尚未登录云端账号' };
    }

    try {
      const resp = await fetch(`${base}/api/client/bootstrap`, {
        headers: { Authorization: `Bearer ${this.authState.token}` },
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        user?: CloudUserPublic;
        token?: string;
        configVersion?: number;
        bundle?: ConfigBundlePackage;
        forceRoleMode?: WorkspaceRoleMode;
        assignedStoreId?: string;
        kpiTargets?: KpiTargetsConfig;
        error?: string;
      };
      if (!resp.ok || !data.ok || !data.bundle) {
        return { ok: false, error: data.error || `同步失败 (HTTP ${resp.status})` };
      }
      if (data.token) this.authState.token = data.token;
      if (data.user) this.authState.user = data.user;
      this.saveAuth();

      const serverVersion = data.configVersion || 1;
      const localVersion = cur.cloudConfig?.appliedConfigVersion || 0;
      if (forceApply || serverVersion !== localVersion) {
        const saved = this.applyRemotePayload({
          configVersion: serverVersion,
          mode: modeOverride || 'merge',
          bundle: data.bundle,
          forceRoleMode: data.forceRoleMode,
          assignedStoreId: data.assignedStoreId,
          kpiTargets: data.kpiTargets,
        });
        return { ok: true, state: saved };
      }

      this.hooks.onStatusChange(this.getStatus());
      return { ok: true, state: cur };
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
    if (this.authState.pendingEvents.length === 0 || !this.authState.token) return;
    const st = this.hooks.storage.loadState();
    const base = (st.cloudConfig?.serverUrl || '').trim().replace(/\/+$/, '');
    if (!base) return;

    const batch = this.authState.pendingEvents.slice(0, 100);
    try {
      const resp = await fetch(`${base}/api/client/events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.authState.token}`,
        },
        body: JSON.stringify({ events: batch }),
      });
      if (resp.ok) {
        const sentIds = new Set(batch.map((b) => b.id));
        this.authState.pendingEvents = this.authState.pendingEvents.filter((e) => !sentIds.has(e.id));
        this.saveAuth();
        this.hooks.onStatusChange(this.getStatus());
      }
    } catch {
      // retry next cycle
    }
  }

  reportTopic(record: TopicRecord): void {
    const st = this.hooks.storage.loadState();
    if (!st.cloudConfig?.enabled || !this.authState.token) return;
    const list = this.authState.pendingTopics || [];
    const next = [record, ...list.filter((item) => item.id !== record.id)].slice(0, 500);
    this.authState.pendingTopics = next;
    this.saveAuth();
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
    const pending = this.authState.pendingTopics || [];
    if (pending.length === 0 || !this.authState.token) return;
    const st = this.hooks.storage.loadState();
    const base = (st.cloudConfig?.serverUrl || '').trim().replace(/\/+$/, '');
    if (!base) return;
    const batch = pending.slice(0, 80);
    try {
      const resp = await fetch(`${base}/api/client/topics`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.authState.token}`,
        },
        body: JSON.stringify({ records: batch, clientType: 'workbench' }),
      });
      if (resp.ok) {
        const sentIds = new Set(batch.map((item) => item.id));
        this.authState.pendingTopics = pending.filter((item) => !sentIds.has(item.id));
        this.saveAuth();
        if (this.authState.pendingTopics.length > 0) this.scheduleTopicFlush(1200);
      }
    } catch {
      // retry next cycle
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
      this.wsConnected = true;
      this.backoffMs = 2000;
      this.lastError = '';
      this.sendHeartbeat();
      this.hooks.onStatusChange(this.getStatus());
      onSettled?.();
      void this.flushPendingEvents();
      void this.flushPendingTopics();

      if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = setInterval(() => {
        this.sendHeartbeat();
        void this.flushPendingEvents();
        void this.flushPendingTopics();
      }, 45_000);
    });

    sock.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as CloudWsServerMessage;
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
        }
      } catch {
        // ignore
      }
    });

    sock.on('close', () => {
      this.wsConnected = false;
      this.ws = null;
      if (this.heartbeatTimer) {
        clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }
      onSettled?.();
      this.hooks.onStatusChange(this.getStatus());
      this.scheduleReconnect();
    });

    sock.on('error', () => {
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
      this.connectWs();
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
      try {
        this.ws.terminate();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.wsConnected = false;
  }

  close(): void {
    this.closed = true;
    this.disconnectWs();
  }
}
