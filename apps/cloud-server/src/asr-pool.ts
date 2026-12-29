import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  createDefaultAsrAccountQuotas,
  createDefaultAsrRoutingConfig,
  formatChinaMonthKey,
  generateId,
  type AsrAccountHealth,
  type AsrAccountMonthlyState,
  type AsrAccountPublic,
  type AsrAccountQuotas,
  type AsrEngineKind,
  type AsrPoolOverview,
  type AsrRoutingConfig,
  type AsrRoutingStrategy,
  type AsrUsageLogEntry,
  type AudioRecordingMode,
  type ClientAudioQuotaSummary,
} from '@douyin-assistant/shared';
import {
  callTencentFlashAsr,
  callTencentRecFileAsr,
  decryptSecretKey,
  encryptSecretKey,
  generateSilentWav16k,
  maskSecretId,
  validateWavBuffer,
  type TencentAsrCredentials,
  type TencentAsrResult,
} from './tencent-asr.js';

export type AsrExecutorFn = (
  engine: AsrEngineKind,
  creds: TencentAsrCredentials,
  wavBuffer: Buffer,
) => Promise<TencentAsrResult>;

export class AsrPoolExhaustedError extends Error {
  readonly code = 'ASR_POOL_EXHAUSTED';

  constructor(message = '所有腾讯云 ASR 账号与引擎额度已耗尽或不可用') {
    super(message);
    this.name = 'AsrPoolExhaustedError';
  }
}

export class AsrTransientError extends Error {
  readonly code = 'ASR_TEMPORARY_UNAVAILABLE';

  constructor(message = '腾讯云 ASR 暂时不可用（限频或网络波动），请稍后重试') {
    super(message);
    this.name = 'AsrTransientError';
  }
}

interface StoredAsrAccount {
  id: string;
  name: string;
  enabled: boolean;
  priority: number;
  notes?: string;
  appId: string;
  secretId: string;
  secretKeyEncrypted: string;
  engines: {
    flash: boolean;
    recFile: boolean;
  };
  quotas: AsrAccountQuotas;
  monthly: AsrAccountMonthlyState;
  createdAt: number;
  updatedAt: number;
}

interface StoredAsrPoolState {
  version: 1;
  routing: AsrRoutingConfig;
  accounts: StoredAsrAccount[];
}

const COOLDOWN_MS = 60_000;
const MAX_CACHED_RECENT_LOGS = 200;
const VALID_STRATEGIES = new Set<AsrRoutingStrategy>([
  'priority_cascade',
  'flash_first_round_robin',
  'balanced_round_robin',
]);

interface MonthlyUsageCache {
  monthKey: string;
  recentLogs: AsrUsageLogEntry[];
  usedSecByDate: Map<string, number>;
}

function isFlashOnlyAuthError(
  engine: AsrEngineKind,
  errorCode: string,
  errorMessage: string,
): boolean {
  if (engine !== 'flash') return false;
  const code = String(errorCode || '').trim();
  const combined = `${code} ${String(errorMessage || '')}`.toLowerCase();
  return (
    code === '4003' ||
    combined.includes('appid') ||
    combined.includes('服务未开通') ||
    combined.includes('未开通')
  );
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  renameSync(tmpPath, filePath);
}

function formatChinaDateKey(ts: number): string {
  const chinaDate = new Date(ts + 8 * 3600_000);
  const year = chinaDate.getUTCFullYear();
  const month = String(chinaDate.getUTCMonth() + 1).padStart(2, '0');
  const day = String(chinaDate.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function createFreshMonthlyState(monthKey: string): AsrAccountMonthlyState {
  return {
    monthKey,
    flashUsedSec: 0,
    flashManualOffsetSec: 0,
    flashExhausted: false,
    recFileUsedSec: 0,
    recFileManualOffsetSec: 0,
    recFileExhausted: false,
  };
}

function normalizeQuotas(input?: Partial<AsrAccountQuotas>, base?: AsrAccountQuotas): AsrAccountQuotas {
  const defaults = base ?? createDefaultAsrAccountQuotas();
  const nonNeg = (val: number | undefined, fallback: number) =>
    typeof val === 'number' && Number.isFinite(val) ? Math.max(0, Math.round(val)) : fallback;
  return {
    flashMonthlyFreeSec: nonNeg(input?.flashMonthlyFreeSec, defaults.flashMonthlyFreeSec),
    flashExtraPackSec: nonNeg(input?.flashExtraPackSec, defaults.flashExtraPackSec),
    recFileMonthlyFreeSec: nonNeg(input?.recFileMonthlyFreeSec, defaults.recFileMonthlyFreeSec),
    recFileExtraPackSec: nonNeg(input?.recFileExtraPackSec, defaults.recFileExtraPackSec),
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeMonthlyState(raw: unknown, currentMonthKey: string): AsrAccountMonthlyState {
  if (!isPlainObject(raw) || typeof raw.monthKey !== 'string' || !/^\d{4}-\d{2}$/.test(raw.monthKey)) {
    return createFreshMonthlyState(currentMonthKey);
  }
  const nonNegInt = (val: unknown, fallback = 0) =>
    typeof val === 'number' && Number.isFinite(val) ? Math.max(0, Math.round(val)) : fallback;
  const optTs = (val: unknown) =>
    typeof val === 'number' && Number.isFinite(val) ? val : undefined;

  const state: AsrAccountMonthlyState = {
    monthKey: raw.monthKey,
    flashUsedSec: nonNegInt(raw.flashUsedSec, 0),
    flashManualOffsetSec: nonNegInt(raw.flashManualOffsetSec, 0),
    flashExhausted: typeof raw.flashExhausted === 'boolean' ? raw.flashExhausted : false,
    recFileUsedSec: nonNegInt(raw.recFileUsedSec, 0),
    recFileManualOffsetSec: nonNegInt(raw.recFileManualOffsetSec, 0),
    recFileExhausted: typeof raw.recFileExhausted === 'boolean' ? raw.recFileExhausted : false,
  };

  const flashCooldown = optTs(raw.flashCooldownUntil);
  if (flashCooldown !== undefined) state.flashCooldownUntil = flashCooldown;
  const recFileCooldown = optTs(raw.recFileCooldownUntil);
  if (recFileCooldown !== undefined) state.recFileCooldownUntil = recFileCooldown;
  if (typeof raw.authError === 'string' && raw.authError.trim()) {
    state.authError = raw.authError;
  }
  const lastSuccessAt = optTs(raw.lastSuccessAt);
  if (lastSuccessAt !== undefined) state.lastSuccessAt = lastSuccessAt;
  if (
    isPlainObject(raw.lastError) &&
    typeof raw.lastError.code === 'string' &&
    typeof raw.lastError.message === 'string' &&
    (raw.lastError.engine === 'flash' || raw.lastError.engine === 'rec_file') &&
    typeof raw.lastError.at === 'number' &&
    Number.isFinite(raw.lastError.at)
  ) {
    state.lastError = {
      code: raw.lastError.code,
      message: raw.lastError.message,
      engine: raw.lastError.engine,
      at: raw.lastError.at,
    };
  }
  return state;
}

function sanitizeLoadedAccount(
  raw: unknown,
  currentMonthKey: string,
  nowMs: number,
  index: number,
): StoredAsrAccount | null {
  if (!isPlainObject(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  const appId = typeof raw.appId === 'string' ? raw.appId.trim() : '';
  const secretId = typeof raw.secretId === 'string' ? raw.secretId.trim() : '';
  const secretKeyEncrypted =
    typeof raw.secretKeyEncrypted === 'string' ? raw.secretKeyEncrypted.trim() : '';

  if (!id || !name || !appId || !secretId || !secretKeyEncrypted) {
    return null;
  }

  const rawEngines = isPlainObject(raw.engines) ? raw.engines : {};
  const rawQuotas = isPlainObject(raw.quotas) ? (raw.quotas as Partial<AsrAccountQuotas>) : undefined;

  return {
    id,
    name,
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
    priority:
      typeof raw.priority === 'number' && Number.isFinite(raw.priority)
        ? Math.round(raw.priority)
        : index + 1,
    ...(typeof raw.notes === 'string' ? { notes: raw.notes } : {}),
    appId,
    secretId,
    secretKeyEncrypted,
    engines: {
      flash: rawEngines.flash !== false,
      recFile: rawEngines.recFile !== false,
    },
    quotas: normalizeQuotas(rawQuotas),
    monthly: sanitizeMonthlyState(raw.monthly, currentMonthKey),
    createdAt:
      typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : nowMs,
    updatedAt:
      typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : nowMs,
  };
}

function defaultExecutor(
  engine: AsrEngineKind,
  creds: TencentAsrCredentials,
  wavBuffer: Buffer,
): Promise<TencentAsrResult> {
  return engine === 'flash'
    ? callTencentFlashAsr(creds, wavBuffer)
    : callTencentRecFileAsr(creds, wavBuffer);
}

export class AsrPoolManager {
  readonly dataDir: string;
  readonly usageDir: string;
  private readonly masterSecret: string;
  private readonly now: () => number;
  private readonly executor: AsrExecutorFn;

  private routing: AsrRoutingConfig;
  private accounts: StoredAsrAccount[];
  private rrCursor = 0;
  private readonly inFlightReservedSec = new Map<string, number>();
  private usageCache: MonthlyUsageCache | null = null;

  constructor(
    dataDir: string,
    masterSecret: string,
    options?: { now?: () => number; executor?: AsrExecutorFn },
  ) {
    if (typeof masterSecret !== 'string' || masterSecret.trim() === '') {
      throw new Error('AsrPoolManager masterSecret 不能为空');
    }
    this.dataDir = resolve(dataDir);
    this.usageDir = resolve(this.dataDir, 'asr-usage');
    this.masterSecret = masterSecret;
    this.now = options?.now ?? (() => Date.now());
    this.executor = options?.executor ?? defaultExecutor;

    mkdirSync(this.dataDir, { recursive: true });
    mkdirSync(this.usageDir, { recursive: true });

    const loaded = this.loadState();
    this.routing = loaded.routing;
    this.accounts = loaded.accounts;
    this.rolloverAccountsIfNeeded(this.now());
  }

  private get accountsPath(): string {
    return resolve(this.dataDir, 'asr-accounts.json');
  }

  private usageFilePath(monthKey: string): string {
    return resolve(this.usageDir, `${monthKey}.jsonl`);
  }

  private quarantineCorruptAccountsFile(reason: string): void {
    const backupPath = `${this.accountsPath}.corrupt-${this.now()}`;
    try {
      renameSync(this.accountsPath, backupPath);
      console.warn(
        `[AsrPoolManager] Corrupt asr-accounts.json (${reason}); quarantined to ${backupPath}`,
      );
    } catch (err) {
      console.warn(
        `[AsrPoolManager] Corrupt asr-accounts.json (${reason}); failed to quarantine:`,
        err,
      );
    }
  }

  private loadState(): StoredAsrPoolState {
    const defaults = createDefaultAsrRoutingConfig();
    if (!existsSync(this.accountsPath)) {
      return { version: 1, routing: defaults, accounts: [] };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.accountsPath, 'utf8'));
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.quarantineCorruptAccountsFile(`JSON parse failed: ${reason}`);
      return { version: 1, routing: defaults, accounts: [] };
    }

    if (!isPlainObject(parsed)) {
      this.quarantineCorruptAccountsFile('root payload is not an object');
      return { version: 1, routing: defaults, accounts: [] };
    }
    if (parsed.accounts !== undefined && !Array.isArray(parsed.accounts)) {
      this.quarantineCorruptAccountsFile('accounts field is not an array');
      return { version: 1, routing: defaults, accounts: [] };
    }

    const rawRouting = isPlainObject(parsed.routing) ? parsed.routing : {};
    const strategyValue = rawRouting.strategy as AsrRoutingStrategy | undefined;
    const routing: AsrRoutingConfig = {
      strategy:
        strategyValue && VALID_STRATEGIES.has(strategyValue)
          ? strategyValue
          : defaults.strategy,
      warningThresholdPct:
        typeof rawRouting.warningThresholdPct === 'number' &&
        Number.isFinite(rawRouting.warningThresholdPct)
          ? Math.min(100, Math.max(1, rawRouting.warningThresholdPct))
          : defaults.warningThresholdPct,
      reserveBufferSec:
        typeof rawRouting.reserveBufferSec === 'number' &&
        Number.isFinite(rawRouting.reserveBufferSec)
          ? Math.max(0, Math.round(rawRouting.reserveBufferSec))
          : defaults.reserveBufferSec,
      maxSessionDurationMin:
        typeof rawRouting.maxSessionDurationMin === 'number' &&
        Number.isFinite(rawRouting.maxSessionDurationMin)
          ? Math.max(1, Math.round(rawRouting.maxSessionDurationMin))
          : defaults.maxSessionDurationMin,
      autoStopSilenceMin:
        typeof rawRouting.autoStopSilenceMin === 'number' &&
        Number.isFinite(rawRouting.autoStopSilenceMin)
          ? Math.max(1, Math.round(rawRouting.autoStopSilenceMin))
          : defaults.autoStopSilenceMin,
    };

    const nowMs = this.now();
    const currentMonthKey = formatChinaMonthKey(nowMs);
    const accounts: StoredAsrAccount[] = [];
    if (Array.isArray(parsed.accounts)) {
      for (let i = 0; i < parsed.accounts.length; i += 1) {
        const sanitized = sanitizeLoadedAccount(parsed.accounts[i], currentMonthKey, nowMs, i);
        if (sanitized) {
          accounts.push(sanitized);
        } else {
          console.warn(`[AsrPoolManager] Skipped malformed ASR account entry at index ${i}`);
        }
      }
    }

    return { version: 1, routing, accounts };
  }

  private persistState(): void {
    const payload: StoredAsrPoolState = {
      version: 1,
      routing: this.routing,
      accounts: this.accounts,
    };
    writeJsonAtomic(this.accountsPath, payload);
  }

  private rolloverAccountsIfNeeded(nowMs: number): boolean {
    const currentMonth = formatChinaMonthKey(nowMs);
    let changed = false;
    for (const acc of this.accounts) {
      if (acc.monthly.monthKey !== currentMonth) {
        acc.monthly = createFreshMonthlyState(currentMonth);
        changed = true;
      }
    }
    if (changed) {
      this.persistState();
    }
    return changed;
  }

  private reservationKey(accountId: string, engine: AsrEngineKind): string {
    return `${accountId}:${engine}`;
  }

  private getReservedSec(accountId: string, engine: AsrEngineKind): number {
    return this.inFlightReservedSec.get(this.reservationKey(accountId, engine)) ?? 0;
  }

  private reserveInFlight(accountId: string, engine: AsrEngineKind, sec: number): () => void {
    const key = this.reservationKey(accountId, engine);
    const amount = Math.max(0, sec);
    if (amount > 0) {
      this.inFlightReservedSec.set(key, (this.inFlightReservedSec.get(key) ?? 0) + amount);
    }
    let released = false;
    return () => {
      if (released || amount <= 0) return;
      released = true;
      const next = (this.inFlightReservedSec.get(key) ?? 0) - amount;
      if (next <= 0) {
        this.inFlightReservedSec.delete(key);
      } else {
        this.inFlightReservedSec.set(key, next);
      }
    };
  }

  private computeMetrics(acc: StoredAsrAccount): {
    flashTotalSec: number;
    flashUsedTotalSec: number;
    flashRemainingSec: number;
    flashUsagePct: number;
    recFileTotalSec: number;
    recFileUsedTotalSec: number;
    recFileRemainingSec: number;
    recFileUsagePct: number;
    flashEligible: boolean;
    recFileEligible: boolean;
    health: AsrAccountHealth;
  } {
    const flashReservedSec = this.getReservedSec(acc.id, 'flash');
    const flashTotalSec = Math.max(0, acc.quotas.flashMonthlyFreeSec + acc.quotas.flashExtraPackSec);
    const flashUsedTotalSec = Math.max(0, acc.monthly.flashUsedSec + acc.monthly.flashManualOffsetSec);
    const flashRemainingSec = acc.monthly.flashExhausted
      ? 0
      : Math.max(0, flashTotalSec - flashUsedTotalSec - flashReservedSec);
    const flashUsagePct = acc.monthly.flashExhausted
      ? 100
      : flashTotalSec > 0
        ? Math.min(100, Math.round((flashUsedTotalSec / flashTotalSec) * 1000) / 10)
        : 100;

    const recFileReservedSec = this.getReservedSec(acc.id, 'rec_file');
    const recFileTotalSec = Math.max(
      0,
      acc.quotas.recFileMonthlyFreeSec + acc.quotas.recFileExtraPackSec,
    );
    const recFileUsedTotalSec = Math.max(
      0,
      acc.monthly.recFileUsedSec + acc.monthly.recFileManualOffsetSec,
    );
    const recFileRemainingSec = acc.monthly.recFileExhausted
      ? 0
      : Math.max(0, recFileTotalSec - recFileUsedTotalSec - recFileReservedSec);
    const recFileUsagePct = acc.monthly.recFileExhausted
      ? 100
      : recFileTotalSec > 0
        ? Math.min(100, Math.round((recFileUsedTotalSec / recFileTotalSec) * 1000) / 10)
        : 100;

    const reserve = this.routing.reserveBufferSec;
    const flashEligible =
      acc.engines.flash && !acc.monthly.flashExhausted && flashRemainingSec > reserve;
    const recFileEligible =
      acc.engines.recFile && !acc.monthly.recFileExhausted && recFileRemainingSec > reserve;

    let health: AsrAccountHealth;
    if (!acc.enabled) {
      health = 'disabled';
    } else if (acc.monthly.authError) {
      health = 'auth_error';
    } else if (!flashEligible && !recFileEligible) {
      health = 'exhausted';
    } else {
      const warnPct = this.routing.warningThresholdPct;
      const flashWarn =
        acc.engines.flash && (!flashEligible || flashUsagePct >= warnPct);
      const recFileWarn =
        acc.engines.recFile && (!recFileEligible || recFileUsagePct >= warnPct);
      health = flashWarn || recFileWarn ? 'warning' : 'healthy';
    }

    return {
      flashTotalSec,
      flashUsedTotalSec,
      flashRemainingSec,
      flashUsagePct,
      recFileTotalSec,
      recFileUsedTotalSec,
      recFileRemainingSec,
      recFileUsagePct,
      flashEligible,
      recFileEligible,
      health,
    };
  }

  private toPublicAccount(acc: StoredAsrAccount): AsrAccountPublic {
    const m = this.computeMetrics(acc);
    return {
      id: acc.id,
      name: acc.name,
      enabled: acc.enabled,
      priority: acc.priority,
      ...(acc.notes !== undefined ? { notes: acc.notes } : {}),
      appId: acc.appId,
      secretIdMasked: maskSecretId(acc.secretId),
      hasSecretKey: Boolean(acc.secretKeyEncrypted),
      engines: { ...acc.engines },
      quotas: { ...acc.quotas },
      monthly: {
        ...acc.monthly,
        ...(acc.monthly.lastError ? { lastError: { ...acc.monthly.lastError } } : {}),
      },
      health: m.health,
      flashTotalSec: m.flashTotalSec,
      flashUsedTotalSec: m.flashUsedTotalSec,
      flashRemainingSec: m.flashRemainingSec,
      flashUsagePct: m.flashUsagePct,
      recFileTotalSec: m.recFileTotalSec,
      recFileUsedTotalSec: m.recFileUsedTotalSec,
      recFileRemainingSec: m.recFileRemainingSec,
      recFileUsagePct: m.recFileUsagePct,
      createdAt: acc.createdAt,
      updatedAt: acc.updatedAt,
    };
  }

  private sortByPriority(accounts: StoredAsrAccount[]): StoredAsrAccount[] {
    return [...accounts].sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
      return a.id.localeCompare(b.id);
    });
  }

  private appendUsageLog(entry: AsrUsageLogEntry): void {
    mkdirSync(this.usageDir, { recursive: true });
    appendFileSync(this.usageFilePath(entry.monthKey), `${JSON.stringify(entry)}\n`, 'utf8');
    if (this.usageCache && this.usageCache.monthKey === entry.monthKey) {
      this.usageCache.recentLogs.push(entry);
      if (this.usageCache.recentLogs.length > MAX_CACHED_RECENT_LOGS) {
        this.usageCache.recentLogs.splice(
          0,
          this.usageCache.recentLogs.length - MAX_CACHED_RECENT_LOGS,
        );
      }
      if (entry.ok) {
        const dateKey = formatChinaDateKey(entry.timestamp);
        this.usageCache.usedSecByDate.set(
          dateKey,
          (this.usageCache.usedSecByDate.get(dateKey) ?? 0) + entry.audioDurationSec,
        );
      }
    }
  }

  private ensureUsageCache(monthKey: string): MonthlyUsageCache {
    if (this.usageCache && this.usageCache.monthKey === monthKey) {
      return this.usageCache;
    }
    const allLogs = this.readMonthlyLogs(monthKey);
    const usedSecByDate = new Map<string, number>();
    for (const entry of allLogs) {
      if (entry.ok) {
        const dateKey = formatChinaDateKey(entry.timestamp);
        usedSecByDate.set(
          dateKey,
          (usedSecByDate.get(dateKey) ?? 0) + entry.audioDurationSec,
        );
      }
    }
    const recentLogs =
      allLogs.length > MAX_CACHED_RECENT_LOGS
        ? allLogs.slice(-MAX_CACHED_RECENT_LOGS)
        : allLogs;
    this.usageCache = {
      monthKey,
      recentLogs,
      usedSecByDate,
    };
    return this.usageCache;
  }

  private readMonthlyLogs(monthKey: string): AsrUsageLogEntry[] {
    const file = this.usageFilePath(monthKey);
    if (!existsSync(file)) return [];
    try {
      const lines = readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
      const out: AsrUsageLogEntry[] = [];
      for (const line of lines) {
        try {
          out.push(JSON.parse(line) as AsrUsageLogEntry);
        } catch {
          // Skip malformed log line rather than breaking pool overview
        }
      }
      return out;
    } catch {
      return [];
    }
  }

  listPublicAccounts(): AsrAccountPublic[] {
    this.rolloverAccountsIfNeeded(this.now());
    return this.sortByPriority(this.accounts).map((acc) => this.toPublicAccount(acc));
  }

  getRoutingConfig(): AsrRoutingConfig {
    return { ...this.routing };
  }

  updateRoutingConfig(patch: Partial<AsrRoutingConfig>): AsrRoutingConfig {
    if (patch.strategy && VALID_STRATEGIES.has(patch.strategy)) {
      this.routing.strategy = patch.strategy;
    }
    if (typeof patch.warningThresholdPct === 'number' && Number.isFinite(patch.warningThresholdPct)) {
      this.routing.warningThresholdPct = Math.min(100, Math.max(1, Math.round(patch.warningThresholdPct)));
    }
    if (typeof patch.reserveBufferSec === 'number' && Number.isFinite(patch.reserveBufferSec)) {
      this.routing.reserveBufferSec = Math.max(0, Math.round(patch.reserveBufferSec));
    }
    if (typeof patch.maxSessionDurationMin === 'number' && Number.isFinite(patch.maxSessionDurationMin)) {
      this.routing.maxSessionDurationMin = Math.max(1, Math.round(patch.maxSessionDurationMin));
    }
    if (typeof patch.autoStopSilenceMin === 'number' && Number.isFinite(patch.autoStopSilenceMin)) {
      this.routing.autoStopSilenceMin = Math.max(1, Math.round(patch.autoStopSilenceMin));
    }
    this.persistState();
    return this.getRoutingConfig();
  }

  createAccount(input: {
    name: string;
    appId: string;
    secretId: string;
    secretKey: string;
    priority?: number;
    enabled?: boolean;
    engines?: { flash: boolean; recFile: boolean };
    quotas?: Partial<AsrAccountQuotas>;
    notes?: string;
  }): { ok: true; account: AsrAccountPublic } | { ok: false; error: string } {
    const nowMs = this.now();
    this.rolloverAccountsIfNeeded(nowMs);

    const name = String(input.name || '').trim();
    const appId = String(input.appId || '').trim();
    const secretId = String(input.secretId || '').trim();
    const secretKey = String(input.secretKey || '').trim();

    if (!name) return { ok: false, error: '账号名称不能为空' };
    if (!appId) return { ok: false, error: '腾讯云 AppId 不能为空' };
    if (!secretId) return { ok: false, error: '腾讯云 SecretId 不能为空' };
    if (!secretKey) return { ok: false, error: '腾讯云 SecretKey 不能为空' };

    if (input.notes !== undefined && typeof input.notes !== 'string') {
      return { ok: false, error: '备注必须是字符串' };
    }

    const account: StoredAsrAccount = {
      id: generateId('asr'),
      name,
      enabled: input.enabled ?? true,
      priority:
        typeof input.priority === 'number' && Number.isFinite(input.priority)
          ? Math.round(input.priority)
          : this.accounts.length + 1,
      ...(typeof input.notes === 'string' ? { notes: input.notes.trim() } : {}),
      appId,
      secretId,
      secretKeyEncrypted: encryptSecretKey(secretKey, this.masterSecret),
      engines: {
        flash: input.engines?.flash ?? true,
        recFile: input.engines?.recFile ?? true,
      },
      quotas: normalizeQuotas(input.quotas),
      monthly: createFreshMonthlyState(formatChinaMonthKey(nowMs)),
      createdAt: nowMs,
      updatedAt: nowMs,
    };

    this.accounts.push(account);
    this.persistState();
    return { ok: true, account: this.toPublicAccount(account) };
  }

  updateAccount(
    id: string,
    patch: {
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
  ): { ok: true; account: AsrAccountPublic } | { ok: false; error: string } {
    const nowMs = this.now();
    this.rolloverAccountsIfNeeded(nowMs);

    const acc = this.accounts.find((a) => a.id === id);
    if (!acc) return { ok: false, error: 'ASR 账号不存在' };

    if (patch.name !== undefined) {
      if (typeof patch.name !== 'string') {
        return { ok: false, error: '账号名称必须是字符串' };
      }
      const name = patch.name.trim();
      if (!name) return { ok: false, error: '账号名称不能为空' };
      acc.name = name;
    }
    let credentialsChanged = false;
    if (patch.appId !== undefined) {
      if (typeof patch.appId !== 'string') {
        return { ok: false, error: '腾讯云 AppId 必须是字符串' };
      }
      const appId = patch.appId.trim();
      if (!appId) return { ok: false, error: '腾讯云 AppId 不能为空' };
      if (appId !== acc.appId) credentialsChanged = true;
      acc.appId = appId;
    }
    if (patch.secretId !== undefined) {
      if (typeof patch.secretId !== 'string') {
        return { ok: false, error: '腾讯云 SecretId 必须是字符串' };
      }
      const secretId = patch.secretId.trim();
      if (!secretId) return { ok: false, error: '腾讯云 SecretId 不能为空' };
      if (secretId !== acc.secretId) credentialsChanged = true;
      acc.secretId = secretId;
    }
    if (patch.secretKey !== undefined) {
      if (typeof patch.secretKey !== 'string') {
        return { ok: false, error: '腾讯云 SecretKey 必须是字符串' };
      }
      if (patch.secretKey.trim() !== '') {
        acc.secretKeyEncrypted = encryptSecretKey(patch.secretKey.trim(), this.masterSecret);
        credentialsChanged = true;
      }
    }
    if (credentialsChanged) {
      acc.monthly.authError = undefined;
    }
    if (typeof patch.priority === 'number' && Number.isFinite(patch.priority)) {
      acc.priority = Math.round(patch.priority);
    }
    if (typeof patch.enabled === 'boolean') {
      acc.enabled = patch.enabled;
    }
    if (patch.engines) {
      acc.engines = {
        flash: Boolean(patch.engines.flash),
        recFile: Boolean(patch.engines.recFile),
      };
    }
    if (patch.quotas) {
      const prevFlashTotal = acc.quotas.flashMonthlyFreeSec + acc.quotas.flashExtraPackSec;
      const prevRecFileTotal = acc.quotas.recFileMonthlyFreeSec + acc.quotas.recFileExtraPackSec;
      acc.quotas = normalizeQuotas(patch.quotas, acc.quotas);
      const reserve = this.routing.reserveBufferSec;
      const nextFlashTotal = acc.quotas.flashMonthlyFreeSec + acc.quotas.flashExtraPackSec;
      const flashUsed = acc.monthly.flashUsedSec + acc.monthly.flashManualOffsetSec;
      if (
        acc.monthly.flashExhausted &&
        nextFlashTotal > prevFlashTotal &&
        nextFlashTotal - flashUsed > reserve
      ) {
        acc.monthly.flashExhausted = false;
        acc.monthly.flashCooldownUntil = undefined;
      }
      const nextRecFileTotal = acc.quotas.recFileMonthlyFreeSec + acc.quotas.recFileExtraPackSec;
      const recFileUsed = acc.monthly.recFileUsedSec + acc.monthly.recFileManualOffsetSec;
      if (
        acc.monthly.recFileExhausted &&
        nextRecFileTotal > prevRecFileTotal &&
        nextRecFileTotal - recFileUsed > reserve
      ) {
        acc.monthly.recFileExhausted = false;
        acc.monthly.recFileCooldownUntil = undefined;
      }
    }
    if (patch.notes !== undefined) {
      if (typeof patch.notes !== 'string') {
        return { ok: false, error: '备注必须是字符串' };
      }
      acc.notes = patch.notes.trim();
    }

    acc.updatedAt = nowMs;
    this.persistState();
    return { ok: true, account: this.toPublicAccount(acc) };
  }

  deleteAccount(id: string): { ok: boolean; error?: string } {
    const idx = this.accounts.findIndex((a) => a.id === id);
    if (idx < 0) return { ok: false, error: 'ASR 账号不存在' };
    this.accounts.splice(idx, 1);
    this.persistState();
    return { ok: true };
  }

  calibrateAccount(
    id: string,
    input: {
      flashManualOffsetSec?: number;
      recFileManualOffsetSec?: number;
      flashExtraPackSec?: number;
      recFileExtraPackSec?: number;
      resetExhausted?: boolean;
      resetAuthError?: boolean;
    },
  ): { ok: true; account: AsrAccountPublic } | { ok: false; error: string } {
    const nowMs = this.now();
    this.rolloverAccountsIfNeeded(nowMs);

    const acc = this.accounts.find((a) => a.id === id);
    if (!acc) return { ok: false, error: 'ASR 账号不存在' };

    if (
      typeof input.flashManualOffsetSec === 'number' &&
      Number.isFinite(input.flashManualOffsetSec)
    ) {
      acc.monthly.flashManualOffsetSec = Math.max(0, Math.round(input.flashManualOffsetSec));
    }
    if (
      typeof input.recFileManualOffsetSec === 'number' &&
      Number.isFinite(input.recFileManualOffsetSec)
    ) {
      acc.monthly.recFileManualOffsetSec = Math.max(0, Math.round(input.recFileManualOffsetSec));
    }
    if (
      typeof input.flashExtraPackSec === 'number' &&
      Number.isFinite(input.flashExtraPackSec)
    ) {
      acc.quotas.flashExtraPackSec = Math.max(0, Math.round(input.flashExtraPackSec));
    }
    if (
      typeof input.recFileExtraPackSec === 'number' &&
      Number.isFinite(input.recFileExtraPackSec)
    ) {
      acc.quotas.recFileExtraPackSec = Math.max(0, Math.round(input.recFileExtraPackSec));
    }
    if (input.resetExhausted) {
      acc.monthly.flashExhausted = false;
      acc.monthly.recFileExhausted = false;
      acc.monthly.flashCooldownUntil = undefined;
      acc.monthly.recFileCooldownUntil = undefined;
    }
    if (input.resetAuthError) {
      acc.monthly.authError = undefined;
    }

    acc.updatedAt = nowMs;
    this.persistState();
    return { ok: true, account: this.toPublicAccount(acc) };
  }

  async testAccount(
    id: string,
    engine?: AsrEngineKind,
  ): Promise<{
    ok: boolean;
    engine: AsrEngineKind;
    latencyMs: number;
    errorCode?: string;
    errorMessage?: string;
  }> {
    const startedAt = this.now();
    this.rolloverAccountsIfNeeded(startedAt);
    const startedMonthKey = formatChinaMonthKey(startedAt);

    const acc = this.accounts.find((a) => a.id === id);
    const fallbackEngine: AsrEngineKind = engine ?? 'flash';
    if (!acc) {
      return {
        ok: false,
        engine: fallbackEngine,
        latencyMs: 0,
        errorCode: 'ACCOUNT_NOT_FOUND',
        errorMessage: 'ASR 账号不存在',
      };
    }

    const targetEngine: AsrEngineKind =
      engine ?? (acc.engines.flash ? 'flash' : 'rec_file');
    const credsSnapshot: TencentAsrCredentials = {
      appId: acc.appId,
      secretId: acc.secretId,
      secretKey: '',
    };

    try {
      credsSnapshot.secretKey = decryptSecretKey(acc.secretKeyEncrypted, this.masterSecret);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '密钥解密失败';
      return {
        ok: false,
        engine: targetEngine,
        latencyMs: 0,
        errorCode: 'DECRYPT_FAILED',
        errorMessage: msg,
      };
    }

    const silentWav = generateSilentWav16k(1);
    let result: TencentAsrResult;
    try {
      result = await this.executor(targetEngine, credsSnapshot, silentWav);
    } catch (err) {
      result = {
        ok: false,
        engine: targetEngine,
        errorClass: 'transient',
        errorCode: 'EXECUTOR_EXCEPTION',
        errorMessage: err instanceof Error ? err.message : String(err),
        latencyMs: 0,
      };
    }

    const afterMs = this.now();
    const afterMonthKey = formatChinaMonthKey(afterMs);
    this.rolloverAccountsIfNeeded(afterMs);
    const liveAcc = this.accounts.find((a) => a.id === id);

    if (result.ok) {
      if (liveAcc) {
        liveAcc.monthly.authError = undefined;
        if (targetEngine === 'flash') {
          liveAcc.monthly.flashExhausted = false;
          liveAcc.monthly.flashCooldownUntil = undefined;
        } else {
          liveAcc.monthly.recFileExhausted = false;
          liveAcc.monthly.recFileCooldownUntil = undefined;
        }
        liveAcc.monthly.lastSuccessAt = afterMs;
        liveAcc.updatedAt = afterMs;
        this.persistState();
      }
      return {
        ok: true,
        engine: targetEngine,
        latencyMs: result.latencyMs,
      };
    }

    if (liveAcc) {
      liveAcc.monthly.lastError = {
        code: result.errorCode,
        message: result.errorMessage,
        engine: targetEngine,
        at: afterMs,
      };
      if (result.errorClass === 'auth_error') {
        if (isFlashOnlyAuthError(targetEngine, result.errorCode, result.errorMessage)) {
          liveAcc.monthly.flashCooldownUntil = afterMs + COOLDOWN_MS;
        } else {
          liveAcc.monthly.authError = result.errorMessage || result.errorCode;
        }
      } else if (result.errorClass === 'quota_exhausted' && afterMonthKey === startedMonthKey) {
        if (targetEngine === 'flash') {
          liveAcc.monthly.flashExhausted = true;
        } else {
          liveAcc.monthly.recFileExhausted = true;
        }
      }
      liveAcc.updatedAt = afterMs;
      this.persistState();
    }

    return {
      ok: false,
      engine: targetEngine,
      latencyMs: result.latencyMs,
      errorCode: result.errorCode,
      errorMessage: result.errorMessage,
    };
  }

  private computePoolMetricsSummary() {
    let enabledAccounts = 0;
    let healthyAccounts = 0;
    let warningAccounts = 0;
    let exhaustedAccounts = 0;
    let authErrorAccounts = 0;
    let totalFlashRemainingSec = 0;
    let totalFlashQuotaSec = 0;
    let totalRecFileRemainingSec = 0;
    let totalRecFileQuotaSec = 0;
    let totalUsedSecThisMonth = 0;

    for (const acc of this.accounts) {
      const m = this.computeMetrics(acc);
      totalUsedSecThisMonth += m.flashUsedTotalSec + m.recFileUsedTotalSec;
      if (!acc.enabled) continue;
      enabledAccounts += 1;
      if (m.health === 'healthy') healthyAccounts += 1;
      else if (m.health === 'warning') warningAccounts += 1;
      else if (m.health === 'exhausted') exhaustedAccounts += 1;
      else if (m.health === 'auth_error') authErrorAccounts += 1;

      if (m.health !== 'auth_error') {
        if (acc.engines.flash) {
          totalFlashQuotaSec += m.flashTotalSec;
          totalFlashRemainingSec += m.flashRemainingSec;
        }
        if (acc.engines.recFile) {
          totalRecFileQuotaSec += m.recFileTotalSec;
          totalRecFileRemainingSec += m.recFileRemainingSec;
        }
      }
    }

    const totalRemainingSec = totalFlashRemainingSec + totalRecFileRemainingSec;
    const activeCount = healthyAccounts + warningAccounts;
    const poolStatus = this.computePoolStatus(
      activeCount,
      healthyAccounts,
      totalFlashQuotaSec + totalRecFileQuotaSec,
      totalRemainingSec,
    );

    return {
      totalAccounts: this.accounts.length,
      enabledAccounts,
      healthyAccounts,
      warningAccounts,
      exhaustedAccounts,
      authErrorAccounts,
      totalFlashRemainingSec,
      totalFlashQuotaSec,
      totalRecFileRemainingSec,
      totalRecFileQuotaSec,
      totalRemainingSec,
      totalUsedSecThisMonth,
      poolStatus,
    };
  }

  getOverview(recentLimit = 50): AsrPoolOverview {
    const nowMs = this.now();
    this.rolloverAccountsIfNeeded(nowMs);

    const monthKey = formatChinaMonthKey(nowMs);
    const todayKey = formatChinaDateKey(nowMs);
    const publicAccounts = this.sortByPriority(this.accounts).map((acc) =>
      this.toPublicAccount(acc),
    );
    const stats = this.computePoolMetricsSummary();

    const cache = this.ensureUsageCache(monthKey);
    const todayUsedSec = cache.usedSecByDate.get(todayKey) ?? 0;

    const safeLimit = Math.max(0, Math.min(MAX_CACHED_RECENT_LOGS, Math.round(recentLimit)));
    const recentLogs = safeLimit > 0 ? cache.recentLogs.slice(-safeLimit).reverse() : [];

    return {
      monthKey,
      generatedAt: nowMs,
      routing: this.getRoutingConfig(),
      accounts: publicAccounts,
      summary: {
        ...stats,
        todayUsedSec,
      },
      recentLogs,
    };
  }

  private computePoolStatus(
    activeCount: number,
    healthyAccounts: number,
    totalQuotaSec: number,
    totalRemainingSec: number,
  ): 'available' | 'warning' | 'exhausted' {
    if (activeCount <= 0) return 'exhausted';
    if (healthyAccounts === 0) return 'warning';
    if (totalQuotaSec > 0) {
      const usedPct = ((totalQuotaSec - totalRemainingSec) / totalQuotaSec) * 100;
      if (usedPct >= this.routing.warningThresholdPct) return 'warning';
    }
    return 'available';
  }

  getClientQuotaSummary(): ClientAudioQuotaSummary {
    const nowMs = this.now();
    this.rolloverAccountsIfNeeded(nowMs);
    const stats = this.computePoolMetricsSummary();
    return {
      status: stats.poolStatus,
      monthKey: formatChinaMonthKey(nowMs),
      totalRemainingSec: stats.totalRemainingSec,
      flashRemainingSec: stats.totalFlashRemainingSec,
      recFileRemainingSec: stats.totalRecFileRemainingSec,
      activeAccountCount: stats.healthyAccounts + stats.warningAccounts,
      maxSessionDurationMin: this.routing.maxSessionDurationMin,
      autoStopSilenceMin: this.routing.autoStopSilenceMin,
    };
  }

  private hasAnyRemainingQuota(): boolean {
    for (const acc of this.accounts) {
      if (!acc.enabled || acc.monthly.authError) continue;
      const metrics = this.computeMetrics(acc);
      if (metrics.flashEligible || metrics.recFileEligible) {
        return true;
      }
    }
    return false;
  }

  private buildCandidateQueue(nowMs: number): Array<{ account: StoredAsrAccount; engine: AsrEngineKind }> {
    const sorted = this.sortByPriority(this.accounts);
    const eligibleAccounts: Array<{
      account: StoredAsrAccount;
      flashReady: boolean;
      recFileReady: boolean;
      flashUsagePct: number;
      recFileUsagePct: number;
    }> = [];

    for (const acc of sorted) {
      if (!acc.enabled || acc.monthly.authError) continue;
      const metrics = this.computeMetrics(acc);
      const flashCooldownActive =
        typeof acc.monthly.flashCooldownUntil === 'number' &&
        acc.monthly.flashCooldownUntil > nowMs;
      const recFileCooldownActive =
        typeof acc.monthly.recFileCooldownUntil === 'number' &&
        acc.monthly.recFileCooldownUntil > nowMs;

      const flashReady = metrics.flashEligible && !flashCooldownActive;
      const recFileReady = metrics.recFileEligible && !recFileCooldownActive;
      if (!flashReady && !recFileReady) continue;

      eligibleAccounts.push({
        account: acc,
        flashReady,
        recFileReady,
        flashUsagePct: metrics.flashUsagePct,
        recFileUsagePct: metrics.recFileUsagePct,
      });
    }

    if (eligibleAccounts.length === 0) return [];

    const strategy = this.routing.strategy;
    const queue: Array<{ account: StoredAsrAccount; engine: AsrEngineKind }> = [];

    if (strategy === 'priority_cascade') {
      for (const item of eligibleAccounts) {
        if (item.flashReady) queue.push({ account: item.account, engine: 'flash' });
        if (item.recFileReady) queue.push({ account: item.account, engine: 'rec_file' });
      }
      return queue;
    }

    const startIdx = this.rrCursor % eligibleAccounts.length;
    this.rrCursor = (this.rrCursor + 1) % 1_000_000;
    const rotated = [
      ...eligibleAccounts.slice(startIdx),
      ...eligibleAccounts.slice(0, startIdx),
    ];

    if (strategy === 'flash_first_round_robin') {
      for (const item of rotated) {
        if (item.flashReady) queue.push({ account: item.account, engine: 'flash' });
      }
      for (const item of rotated) {
        if (item.recFileReady) queue.push({ account: item.account, engine: 'rec_file' });
      }
      return queue;
    }

    // balanced_round_robin: pick less-used engine per account in pass 1, fallback engine in pass 2
    const secondary: Array<{ account: StoredAsrAccount; engine: AsrEngineKind }> = [];
    for (const item of rotated) {
      if (item.flashReady && item.recFileReady) {
        const primaryEngine: AsrEngineKind =
          item.flashUsagePct <= item.recFileUsagePct ? 'flash' : 'rec_file';
        const fallbackEngine: AsrEngineKind = primaryEngine === 'flash' ? 'rec_file' : 'flash';
        queue.push({ account: item.account, engine: primaryEngine });
        secondary.push({ account: item.account, engine: fallbackEngine });
      } else if (item.flashReady) {
        queue.push({ account: item.account, engine: 'flash' });
      } else if (item.recFileReady) {
        queue.push({ account: item.account, engine: 'rec_file' });
      }
    }
    queue.push(...secondary);
    return queue;
  }

  async transcribeWithFailover(
    wavBuffer: Buffer,
    meta: {
      sessionId: string;
      userId: string;
      displayName: string;
      mode: AudioRecordingMode;
      chunkIndex: number;
    },
  ): Promise<{
    text: string;
    audioDurationSec: number;
    accountId: string;
    accountName: string;
    engine: AsrEngineKind;
    failoverCount: number;
    failoverReason?: string;
    latencyMs: number;
  }> {
    const wavCheck = validateWavBuffer(wavBuffer);
    if (!wavCheck.ok) {
      throw new Error(wavCheck.error);
    }

    const startedAt = this.now();
    this.rolloverAccountsIfNeeded(startedAt);
    const startedMonthKey = formatChinaMonthKey(startedAt);

    const candidates = this.buildCandidateQueue(startedAt);
    if (candidates.length === 0) {
      if (this.hasAnyRemainingQuota()) {
        throw new AsrTransientError('所有可用 ASR 节点正处于 60 秒冷却期，请稍后重试');
      }
      throw new AsrPoolExhaustedError('当前没有可用的腾讯云 ASR 账号或额度已全部耗尽');
    }

    const skippedAuthAccounts = new Set<string>();
    const estimatedDurationSec = Math.max(1, Math.ceil(wavCheck.durationSec));
    let failoverCount = 0;
    let lastFailoverReason: string | undefined;

    for (const candidate of candidates) {
      const accId = candidate.account.id;
      const engine = candidate.engine;

      if (skippedAuthAccounts.has(accId)) {
        continue;
      }

      const preNowMs = this.now();
      const preAcc = this.accounts.find((a) => a.id === accId);
      if (!preAcc || !preAcc.enabled || preAcc.monthly.authError) {
        continue;
      }
      const engineEnabled = engine === 'flash' ? preAcc.engines.flash : preAcc.engines.recFile;
      if (!engineEnabled) {
        continue;
      }
      const preMetrics = this.computeMetrics(preAcc);
      const engineEligible =
        engine === 'flash' ? preMetrics.flashEligible : preMetrics.recFileEligible;
      const cooldownUntil =
        engine === 'flash'
          ? preAcc.monthly.flashCooldownUntil
          : preAcc.monthly.recFileCooldownUntil;
      if (!engineEligible || (typeof cooldownUntil === 'number' && cooldownUntil > preNowMs)) {
        continue;
      }

      const accNameSnapshot = preAcc.name;
      const appIdSnapshot = preAcc.appId;
      const secretIdSnapshot = preAcc.secretId;

      let secretKey: string;
      try {
        secretKey = decryptSecretKey(preAcc.secretKeyEncrypted, this.masterSecret);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '密钥解密失败';
        const errMs = this.now();
        const errMonthKey = formatChinaMonthKey(errMs);
        this.rolloverAccountsIfNeeded(errMs);
        const livePreAcc = this.accounts.find((a) => a.id === accId);
        if (livePreAcc) {
          livePreAcc.monthly.authError = msg;
          livePreAcc.monthly.lastError = {
            code: 'DECRYPT_FAILED',
            message: msg,
            engine,
            at: errMs,
          };
          livePreAcc.updatedAt = errMs;
          this.persistState();
        }
        skippedAuthAccounts.add(accId);
        failoverCount += 1;
        lastFailoverReason = `${accNameSnapshot}:${engine}:DECRYPT_FAILED`;
        this.appendUsageLog({
          id: generateId('asrlog'),
          timestamp: errMs,
          monthKey: errMonthKey,
          sessionId: meta.sessionId,
          userId: meta.userId,
          displayName: meta.displayName,
          mode: meta.mode,
          chunkIndex: meta.chunkIndex,
          accountId: accId,
          accountName: accNameSnapshot,
          engine,
          audioDurationSec: 0,
          latencyMs: 0,
          ok: false,
          failoverCount,
          failoverReason: lastFailoverReason,
          errorCode: 'DECRYPT_FAILED',
          errorMessage: msg,
        });
        continue;
      }

      const releaseReservation = this.reserveInFlight(accId, engine, estimatedDurationSec);
      let result: TencentAsrResult;
      try {
        result = await this.executor(
          engine,
          { appId: appIdSnapshot, secretId: secretIdSnapshot, secretKey },
          wavBuffer,
        );
      } catch (err) {
        result = {
          ok: false,
          engine,
          errorClass: 'transient',
          errorCode: 'EXECUTOR_EXCEPTION',
          errorMessage: err instanceof Error ? err.message : String(err),
          latencyMs: 0,
        };
      } finally {
        releaseReservation();
      }

      const afterMs = this.now();
      const afterMonthKey = formatChinaMonthKey(afterMs);
      this.rolloverAccountsIfNeeded(afterMs);
      const liveAcc = this.accounts.find((a) => a.id === accId);
      const resolvedAccountName = liveAcc?.name ?? accNameSnapshot;

      if (result.ok) {
        const durationSec =
          typeof result.audioDurationSec === 'number' && Number.isFinite(result.audioDurationSec)
            ? Math.max(0, Math.round(result.audioDurationSec))
            : Math.max(1, Math.ceil(wavCheck.durationSec));

        if (liveAcc) {
          if (afterMonthKey === startedMonthKey) {
            if (engine === 'flash') {
              liveAcc.monthly.flashUsedSec += durationSec;
              liveAcc.monthly.flashCooldownUntil = undefined;
            } else {
              liveAcc.monthly.recFileUsedSec += durationSec;
              liveAcc.monthly.recFileCooldownUntil = undefined;
            }
          }
          liveAcc.monthly.authError = undefined;
          liveAcc.monthly.lastSuccessAt = afterMs;
          liveAcc.updatedAt = afterMs;
          this.persistState();
        }

        this.appendUsageLog({
          id: generateId('asrlog'),
          timestamp: afterMs,
          monthKey: afterMonthKey,
          sessionId: meta.sessionId,
          userId: meta.userId,
          displayName: meta.displayName,
          mode: meta.mode,
          chunkIndex: meta.chunkIndex,
          accountId: accId,
          accountName: resolvedAccountName,
          engine,
          audioDurationSec: durationSec,
          latencyMs: result.latencyMs,
          ok: true,
          failoverCount,
          ...(lastFailoverReason ? { failoverReason: lastFailoverReason } : {}),
        });

        return {
          text: result.text,
          audioDurationSec: durationSec,
          accountId: accId,
          accountName: resolvedAccountName,
          engine,
          failoverCount,
          ...(lastFailoverReason ? { failoverReason: lastFailoverReason } : {}),
          latencyMs: result.latencyMs,
        };
      }

      if (result.errorClass === 'invalid_audio') {
        this.appendUsageLog({
          id: generateId('asrlog'),
          timestamp: afterMs,
          monthKey: afterMonthKey,
          sessionId: meta.sessionId,
          userId: meta.userId,
          displayName: meta.displayName,
          mode: meta.mode,
          chunkIndex: meta.chunkIndex,
          accountId: accId,
          accountName: resolvedAccountName,
          engine,
          audioDurationSec: 0,
          latencyMs: result.latencyMs,
          ok: false,
          failoverCount,
          errorCode: result.errorCode,
          errorMessage: result.errorMessage,
        });
        throw new Error(result.errorMessage || '无效音频数据');
      }

      if (liveAcc) {
        liveAcc.monthly.lastError = {
          code: result.errorCode,
          message: result.errorMessage,
          engine,
          at: afterMs,
        };

        if (result.errorClass === 'quota_exhausted') {
          if (afterMonthKey === startedMonthKey) {
            if (engine === 'flash') {
              liveAcc.monthly.flashExhausted = true;
            } else {
              liveAcc.monthly.recFileExhausted = true;
            }
          }
        } else if (result.errorClass === 'auth_error') {
          if (isFlashOnlyAuthError(engine, result.errorCode, result.errorMessage)) {
            liveAcc.monthly.flashCooldownUntil = afterMs + COOLDOWN_MS;
          } else {
            liveAcc.monthly.authError = result.errorMessage || result.errorCode;
            skippedAuthAccounts.add(accId);
          }
        } else {
          // rate_limited or transient -> 60s cooldown on (account, engine)
          if (engine === 'flash') {
            liveAcc.monthly.flashCooldownUntil = afterMs + COOLDOWN_MS;
          } else {
            liveAcc.monthly.recFileCooldownUntil = afterMs + COOLDOWN_MS;
          }
        }

        liveAcc.updatedAt = afterMs;
        this.persistState();
      } else if (
        result.errorClass === 'auth_error' &&
        !isFlashOnlyAuthError(engine, result.errorCode, result.errorMessage)
      ) {
        skippedAuthAccounts.add(accId);
      }

      failoverCount += 1;
      lastFailoverReason = `${resolvedAccountName}:${engine}:${result.errorCode}`;

      this.appendUsageLog({
        id: generateId('asrlog'),
        timestamp: afterMs,
        monthKey: afterMonthKey,
        sessionId: meta.sessionId,
        userId: meta.userId,
        displayName: meta.displayName,
        mode: meta.mode,
        chunkIndex: meta.chunkIndex,
        accountId: accId,
        accountName: resolvedAccountName,
        engine,
        audioDurationSec: 0,
        latencyMs: result.latencyMs,
        ok: false,
        failoverCount,
        failoverReason: lastFailoverReason,
        errorCode: result.errorCode,
        errorMessage: result.errorMessage,
      });
    }

    if (this.hasAnyRemainingQuota()) {
      throw new AsrTransientError(
        lastFailoverReason
          ? `所有可用 ASR 节点暂时不可用 (${lastFailoverReason})`
          : '腾讯云 ASR 暂时不可用，请稍后重试',
      );
    }

    throw new AsrPoolExhaustedError(
      lastFailoverReason
        ? `所有可用 ASR 节点均失败 (${lastFailoverReason})`
        : '所有可用 ASR 账号与引擎额度已耗尽',
    );
  }
}
