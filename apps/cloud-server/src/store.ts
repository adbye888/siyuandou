import { randomBytes } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import {
  ALL_BUNDLE_SECTION_KEYS,
  APP_SEMVER,
  applyConfigBundleImport,
  applyStoreToState,
  buildDailyDigestReport,
  collectAllStoreWarmupTexts,
  collectAllWarmupAccountNicknames,
  createDefaultDailyDigestConfig,
  createDefaultKpiTargets,
  createDefaultStateBundle,
  createWarmupFromQuestion,
  detectWarmupAccountNicknameFromMessage,
  exportConfigBundle,
  filterRepliesByForbiddenPhrases,
  formatDateKey,
  generateId,
  hasSimilarWarmup,
  isLikelyUnmaskedNickname,
  migrateLegacyBuiltinWarmupsInState,
  normalizeAdminPermissions,
  normalizeDailyDigestConfig,
  normalizeForbiddenPhrases,
  normalizeLiveAutomationConfig,
  normalizeStateBundle,
  normalizeUserFeaturePermissions,
  normalizeWarmupNickname,
  normalizeWarmupTextKey,
  sanitizeAiMemories,
  sanitizeWarmupAccountNicknames,
  type AdminPermissions,
  type AiMemoryItem,
  type AssistantStateBundle,
  type AudioScriptAnalysisResult,
  type CloudAiAnalysisResult,
  type CloudExtensionPackage,
  type CloudInspectPolicy,
  type CloudLiveMetricsRecord,
  type CloudLiveProductRecord,
  type CloudStorageSummary,
  type CloudTopicRecord,
  type CloudTeamConfig,
  type CloudUserOverride,
  type CloudUserPublic,
  type CloudUserRole,
  type DailyDigestConfig,
  type DailyDigestReport,
  type FaqItem,
  type ProductItem,
  type ConfigBundleImportMode,
  type ConfigBundleImportSummary,
  type ConfigBundlePackage,
  type ConfigBundleSectionKey,
  type ExtensionBuildRecord,
  type ExtensionLatestInfo,
  type KpiTargetsConfig,
  type LiveDataPanelDefaults,
  type OperatorActionEvent,
  type QuickScriptItem,
  type UserFeaturePermissions,
  type WarmupFilterContext,
} from '@douyin-assistant/shared';
import { hashPassword } from './auth.js';
import {
  createDefaultProductFieldQuickTags,
  isProductQuickTagFieldKey,
  normalizeProductFieldQuickTags,
  PRODUCT_QUICK_TAG_FIELD_KEYS,
  sanitizeQuickTagList,
  type ProductFieldQuickTagsMap,
  type ProductQuickTagFieldKey,
  type StoredProductFieldQuickTags,
} from './product-quick-tags.js';
import { createZip, type ZipEntryInput } from './zip.js';

export const SUPER_ADMIN_ID = 'user_admin';

export interface CloudUserRecord extends CloudUserPublic {
  passwordHash: string;
  tokenVersion?: number;
}

interface StoredExtensionPackage extends CloudExtensionPackage {
  activationKey: string;
}

interface StoredTeamConfig {
  configVersion: number;
  updatedAt: number;
  updatedBy: string;
  notice?: string;
  lastPushMode?: ConfigBundleImportMode;
  state: AssistantStateBundle;
  kpiTargets: KpiTargetsConfig;
}

export type SyncableDataPanelPref = Omit<LiveDataPanelDefaults, 'qianchuanAavid'>;

export interface StoredUserDataPanelPrefEntry {
  dataPanel: SyncableDataPanelPref;
  updatedAt: number;
}

export function sanitizeSyncableDataPanel(
  raw?: Partial<LiveDataPanelDefaults> | null,
): SyncableDataPanelPref {
  const normalized = normalizeLiveAutomationConfig({
    dataPanel: (raw ?? undefined) as LiveDataPanelDefaults | undefined,
  }).dataPanel;
  const { qianchuanAavid: _ignored, ...syncable } = normalized;
  return syncable;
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

function isValidDateKey(date: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(date);
}

export function toPublicUser(u: CloudUserRecord): CloudUserPublic {
  const isSuperAdmin = u.id === SUPER_ADMIN_ID;
  return {
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    role: u.role,
    isSuperAdmin,
    ...(u.role === 'admin'
      ? { adminPermissions: normalizeAdminPermissions(u.adminPermissions, isSuperAdmin) }
      : {}),
    featurePermissions: normalizeUserFeaturePermissions(
      u.featurePermissions,
      u.role,
      isSuperAdmin,
    ),
    enabled: u.enabled,
    boundStoreId: u.boundStoreId,
    notes: u.notes,
    mustChangePassword: u.mustChangePassword,
    createdAt: u.createdAt,
    lastLoginAt: u.lastLoginAt,
  };
}

export class CloudDataStore {
  readonly dataDir: string;
  readonly eventsDir: string;
  readonly topicsDir: string;
  readonly liveProductsDir: string;
  readonly liveMetricsDir: string;
  readonly jwtSecret: string;

  private users: CloudUserRecord[] = [];
  private teamConfig!: StoredTeamConfig;
  private overrides = new Map<string, CloudUserOverride>();
  private userDataPanelPrefs = new Map<string, Record<string, StoredUserDataPanelPrefEntry>>();
  private eventIdsByDate = new Map<string, Set<string>>();
  private extensionPackages: StoredExtensionPackage[] = [];
  private extensionBuilds: ExtensionBuildRecord[] = [];
  private aiAnalyses: CloudAiAnalysisResult[] = [];
  private dailyDigests: DailyDigestReport[] = [];
  private dailyDigestConfig: DailyDigestConfig = createDefaultDailyDigestConfig();
  private lastLiveMetricByDateScope = new Map<string, CloudLiveMetricsRecord>();
  private liveMetricsLoadedDates = new Set<string>();
  private inspectPolicy: CloudInspectPolicy = {
    douyinOnly: true,
    updatedAt: Date.now(),
    updatedBy: 'system',
  };
  private productQuickTags!: StoredProductFieldQuickTags;

  constructor(dataDir: string, options?: { jwtSecret?: string; adminPassword?: string }) {
    this.dataDir = resolve(dataDir);
    this.eventsDir = resolve(this.dataDir, 'events');
    this.topicsDir = resolve(this.dataDir, 'topics');
    this.liveProductsDir = resolve(this.dataDir, 'live-products');
    this.liveMetricsDir = resolve(this.dataDir, 'live-metrics');
    mkdirSync(this.dataDir, { recursive: true });
    mkdirSync(this.eventsDir, { recursive: true });
    mkdirSync(this.topicsDir, { recursive: true });
    mkdirSync(this.liveProductsDir, { recursive: true });
    mkdirSync(this.liveMetricsDir, { recursive: true });

    this.jwtSecret = this.loadOrInitSecret(options?.jwtSecret || process.env.CLOUD_SECRET);
    this.loadOrInitUsers(options?.adminPassword || process.env.ADMIN_PASSWORD);
    this.loadOrInitTeamConfig();
    this.backfillWarmupAccountNicknamesFromHistory();
    this.loadOverrides();
    this.loadUserDataPanelPrefs();
    this.loadExtensionPackages();
    this.loadExtensionBuilds();
    this.loadAiAnalyses();
    this.loadOrInitInspectPolicy();
    this.loadOrInitProductQuickTags();
    this.loadOrInitDailyDigestConfig();
    this.loadDailyDigests();
  }

  private get secretPath() {
    return resolve(this.dataDir, 'secret.key');
  }
  private get usersPath() {
    return resolve(this.dataDir, 'users.json');
  }
  private get teamConfigPath() {
    return resolve(this.dataDir, 'team-config.json');
  }
  private get overridesPath() {
    return resolve(this.dataDir, 'user-overrides.json');
  }
  private get userDataPanelPrefsPath() {
    return resolve(this.dataDir, 'user-data-panel-prefs.json');
  }
  private get extensionPackagesPath() {
    return resolve(this.dataDir, 'extension-packages.json');
  }
  private get extensionBuildsPath() {
    return resolve(this.dataDir, 'extension-builds.json');
  }
  private get aiAnalysesPath() {
    return resolve(this.dataDir, 'ai-analyses.json');
  }
  private get inspectPolicyPath() {
    return resolve(this.dataDir, 'inspect-policy.json');
  }
  private get productQuickTagsPath() {
    return resolve(this.dataDir, 'product-field-quick-tags.json');
  }
  private get dailyDigestsPath() {
    return resolve(this.dataDir, 'daily-digests.json');
  }
  private get dailyDigestConfigPath() {
    return resolve(this.dataDir, 'daily-digest-config.json');
  }

  private loadOrInitInspectPolicy(): void {
    const loaded = readJsonOrNull<Partial<CloudInspectPolicy>>(this.inspectPolicyPath);
    if (loaded && typeof loaded.douyinOnly === 'boolean') {
      this.inspectPolicy = {
        douyinOnly: loaded.douyinOnly,
        updatedAt: typeof loaded.updatedAt === 'number' ? loaded.updatedAt : Date.now(),
        updatedBy: typeof loaded.updatedBy === 'string' && loaded.updatedBy ? loaded.updatedBy : 'system',
      };
      return;
    }
    this.inspectPolicy = {
      douyinOnly: true,
      updatedAt: Date.now(),
      updatedBy: 'system',
    };
    writeJsonAtomic(this.inspectPolicyPath, this.inspectPolicy);
  }

  getInspectPolicy(): CloudInspectPolicy {
    return { ...this.inspectPolicy };
  }

  updateInspectPolicy(
    patch: { douyinOnly?: boolean },
    updatedBy: string,
  ): CloudInspectPolicy {
    this.inspectPolicy = {
      douyinOnly: patch.douyinOnly !== undefined ? Boolean(patch.douyinOnly) : this.inspectPolicy.douyinOnly,
      updatedAt: Date.now(),
      updatedBy: updatedBy || 'super_admin',
    };
    writeJsonAtomic(this.inspectPolicyPath, this.inspectPolicy);
    return { ...this.inspectPolicy };
  }

  private loadOrInitProductQuickTags(): void {
    const loaded = readJsonOrNull<Partial<StoredProductFieldQuickTags>>(this.productQuickTagsPath);
    if (loaded && loaded.tags && typeof loaded.tags === 'object') {
      this.productQuickTags = {
        tags: normalizeProductFieldQuickTags(loaded.tags as Partial<Record<string, unknown>>),
        updatedAt: typeof loaded.updatedAt === 'number' ? loaded.updatedAt : Date.now(),
        updatedBy: typeof loaded.updatedBy === 'string' && loaded.updatedBy ? loaded.updatedBy : 'system',
      };
      return;
    }
    this.productQuickTags = {
      tags: createDefaultProductFieldQuickTags(),
      updatedAt: Date.now(),
      updatedBy: 'system',
    };
    writeJsonAtomic(this.productQuickTagsPath, this.productQuickTags);
  }

  private cloneProductQuickTags(stored: StoredProductFieldQuickTags): StoredProductFieldQuickTags {
    const tags = {} as ProductFieldQuickTagsMap;
    for (const key of PRODUCT_QUICK_TAG_FIELD_KEYS) {
      tags[key] = [...stored.tags[key]];
    }
    return {
      tags,
      updatedAt: stored.updatedAt,
      updatedBy: stored.updatedBy,
    };
  }

  getProductQuickTags(): StoredProductFieldQuickTags {
    return this.cloneProductQuickTags(this.productQuickTags);
  }

  updateProductQuickTags(
    patch: Partial<Record<string, unknown>>,
    updatedBy: string,
  ): StoredProductFieldQuickTags {
    const nextTags = normalizeProductFieldQuickTags(this.productQuickTags.tags);
    for (const [key, val] of Object.entries(patch)) {
      if (!isProductQuickTagFieldKey(key) || !Array.isArray(val)) continue;
      nextTags[key] = sanitizeQuickTagList(val);
    }
    this.productQuickTags = {
      tags: nextTags,
      updatedAt: Date.now(),
      updatedBy: updatedBy || 'admin',
    };
    writeJsonAtomic(this.productQuickTagsPath, this.productQuickTags);
    return this.cloneProductQuickTags(this.productQuickTags);
  }

  resetProductQuickTags(
    fieldKey: ProductQuickTagFieldKey | undefined,
    updatedBy: string,
  ): StoredProductFieldQuickTags {
    const defaults = createDefaultProductFieldQuickTags();
    const nextTags = fieldKey
      ? {
          ...normalizeProductFieldQuickTags(this.productQuickTags.tags),
          [fieldKey]: defaults[fieldKey],
        }
      : defaults;
    this.productQuickTags = {
      tags: nextTags,
      updatedAt: Date.now(),
      updatedBy: updatedBy || 'admin',
    };
    writeJsonAtomic(this.productQuickTagsPath, this.productQuickTags);
    return this.cloneProductQuickTags(this.productQuickTags);
  }

  private eventFilePath(date: string): string {
    const safe = isValidDateKey(date) ? date : formatDateKey();
    return resolve(this.eventsDir, `events-${safe}.jsonl`);
  }

  private topicFilePath(date: string): string {
    const safe = isValidDateKey(date) ? date : formatDateKey();
    return resolve(this.topicsDir, `topics-${safe}.jsonl`);
  }

  private liveProductsFilePath(date: string): string {
    const safe = isValidDateKey(date) ? date : formatDateKey();
    return resolve(this.liveProductsDir, `live-products-${safe}.json`);
  }

  private liveProductsHistoryFilePath(date: string): string {
    const safe = isValidDateKey(date) ? date : formatDateKey();
    return resolve(this.liveProductsDir, `live-products-history-${safe}.jsonl`);
  }

  private liveMetricsLegacyFilePath(date: string): string {
    const safe = isValidDateKey(date) ? date : formatDateKey();
    return resolve(this.liveMetricsDir, `live-metrics-${safe}.json`);
  }

  private liveMetricsJsonlFilePath(date: string): string {
    const safe = isValidDateKey(date) ? date : formatDateKey();
    return resolve(this.liveMetricsDir, `live-metrics-${safe}.jsonl`);
  }

  private loadOrInitSecret(envSecret?: string): string {
    if (envSecret && envSecret.trim().length >= 16) {
      return envSecret.trim();
    }
    if (existsSync(this.secretPath)) {
      const val = readFileSync(this.secretPath, 'utf8').trim();
      if (val.length >= 16) return val;
    }
    const generated = randomBytes(32).toString('hex');
    writeFileSync(this.secretPath, `${generated}\n`, 'utf8');
    return generated;
  }

  private loadOrInitUsers(defaultAdminPassword?: string): void {
    const loaded = readJsonOrNull<CloudUserRecord[]>(this.usersPath);
    if (Array.isArray(loaded) && loaded.length > 0) {
      this.users = loaded.map((user) => ({
        ...user,
        isSuperAdmin: user.id === SUPER_ADMIN_ID,
        tokenVersion: typeof user.tokenVersion === 'number' ? user.tokenVersion : 0,
      }));
      return;
    }

    const adminUsername = (process.env.ADMIN_USERNAME || 'admin').trim() || 'admin';
    const adminPass = (defaultAdminPassword || 'jjzl123456').trim() || 'jjzl123456';
    this.users = [
      {
        id: SUPER_ADMIN_ID,
        username: adminUsername,
        displayName: '系统管理员(老板)',
        role: 'admin',
        isSuperAdmin: true,
        enabled: true,
        mustChangePassword: true,
        notes: '默认超级管理员账号，首次登录后建议立即修改密码',
        createdAt: Date.now(),
        passwordHash: hashPassword(adminPass),
        tokenVersion: 0,
      },
    ];
    writeJsonAtomic(this.usersPath, this.users);
  }

  private loadOrInitTeamConfig(): void {
    const loaded = readJsonOrNull<StoredTeamConfig>(this.teamConfigPath);
    if (loaded && loaded.state) {
      const normalized = normalizeStateBundle(loaded.state);
      const migrated = migrateLegacyBuiltinWarmupsInState(normalized);
      if (migrated.replacedCount > 0) {
        this.teamConfig = {
          configVersion: (typeof loaded.configVersion === 'number' ? loaded.configVersion : 1) + 1,
          updatedAt: Date.now(),
          updatedBy: 'system',
          notice: '系统已自动将旧版长暖场话术升级为真实买家简短提问',
          lastPushMode: 'merge',
          state: migrated.state,
          kpiTargets: { ...createDefaultKpiTargets(), ...(loaded.kpiTargets || {}) },
        };
        this.saveTeamConfig();
        console.log(
          `[cloud-server] 已自动升级 ${migrated.replacedCount} 条旧版长暖场话术，configVersion=${this.teamConfig.configVersion}`,
        );
        return;
      }
      this.teamConfig = {
        configVersion: typeof loaded.configVersion === 'number' ? loaded.configVersion : 1,
        updatedAt: loaded.updatedAt || Date.now(),
        updatedBy: loaded.updatedBy || 'system',
        notice: loaded.notice,
        lastPushMode: loaded.lastPushMode,
        state: normalized,
        kpiTargets: { ...createDefaultKpiTargets(), ...(loaded.kpiTargets || {}) },
      };
      return;
    }

    this.teamConfig = {
      configVersion: 1,
      updatedAt: Date.now(),
      updatedBy: 'system',
      state: createDefaultStateBundle(),
      kpiTargets: createDefaultKpiTargets(),
    };
    writeJsonAtomic(this.teamConfigPath, this.teamConfig);
  }

  private loadOverrides(): void {
    const loaded = readJsonOrNull<CloudUserOverride[]>(this.overridesPath);
    this.overrides.clear();
    if (Array.isArray(loaded)) {
      for (const item of loaded) {
        if (item?.userId) this.overrides.set(item.userId, item);
      }
    }
  }

  private loadUserDataPanelPrefs(): void {
    const loaded = readJsonOrNull<Record<string, Record<string, StoredUserDataPanelPrefEntry>>>(
      this.userDataPanelPrefsPath,
    );
    this.userDataPanelPrefs.clear();
    if (!loaded || typeof loaded !== 'object' || Array.isArray(loaded)) return;
    for (const [userId, storeMap] of Object.entries(loaded)) {
      if (!userId || !storeMap || typeof storeMap !== 'object' || Array.isArray(storeMap)) {
        continue;
      }
      const sanitizedStores: Record<string, StoredUserDataPanelPrefEntry> = {};
      for (const [storeId, entry] of Object.entries(storeMap)) {
        if (!storeId || !entry || typeof entry !== 'object' || !entry.dataPanel) continue;
        sanitizedStores[storeId] = {
          dataPanel: sanitizeSyncableDataPanel(entry.dataPanel),
          updatedAt:
            typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt)
              ? entry.updatedAt
              : Date.now(),
        };
      }
      if (Object.keys(sanitizedStores).length > 0) {
        this.userDataPanelPrefs.set(userId, sanitizedStores);
      }
    }
  }

  private loadExtensionPackages(): void {
    const loaded = readJsonOrNull<StoredExtensionPackage[]>(this.extensionPackagesPath);
    this.extensionPackages = Array.isArray(loaded)
      ? loaded.filter((item) => item?.id && item?.activationKey)
      : [];
  }

  private loadExtensionBuilds(): void {
    const loaded = readJsonOrNull<ExtensionBuildRecord[]>(this.extensionBuildsPath);
    this.extensionBuilds = Array.isArray(loaded)
      ? loaded.filter((item) => item?.buildId && typeof item?.revision === 'number')
      : [];
  }

  private loadAiAnalyses(): void {
    const loaded = readJsonOrNull<CloudAiAnalysisResult[]>(this.aiAnalysesPath);
    this.aiAnalyses = Array.isArray(loaded) ? loaded.filter((item) => item?.id) : [];
  }

  private saveUsers(): void {
    writeJsonAtomic(this.usersPath, this.users);
  }

  private saveTeamConfig(): void {
    writeJsonAtomic(this.teamConfigPath, this.teamConfig);
  }

  private saveOverrides(): void {
    writeJsonAtomic(this.overridesPath, [...this.overrides.values()]);
  }

  private saveUserDataPanelPrefs(): void {
    const serialized: Record<string, Record<string, StoredUserDataPanelPrefEntry>> = {};
    for (const [userId, storeMap] of this.userDataPanelPrefs.entries()) {
      if (Object.keys(storeMap).length > 0) {
        serialized[userId] = storeMap;
      }
    }
    writeJsonAtomic(this.userDataPanelPrefsPath, serialized);
  }

  private saveExtensionPackages(): void {
    writeJsonAtomic(this.extensionPackagesPath, this.extensionPackages);
  }

  private saveExtensionBuilds(): void {
    writeJsonAtomic(this.extensionBuildsPath, this.extensionBuilds);
  }

  private saveAiAnalyses(): void {
    writeJsonAtomic(this.aiAnalysesPath, this.aiAnalyses);
  }

  // --- Users CRUD ---
  listUsers(): CloudUserPublic[] {
    return this.users.map(toPublicUser);
  }

  findUserById(id: string): CloudUserRecord | undefined {
    return this.users.find((u) => u.id === id);
  }

  findUserByUsername(username: string): CloudUserRecord | undefined {
    const clean = username.trim().toLowerCase();
    return this.users.find((u) => u.username.trim().toLowerCase() === clean);
  }

  touchLogin(userId: string): CloudUserPublic | undefined {
    const idx = this.users.findIndex((u) => u.id === userId);
    if (idx === -1) return undefined;
    this.users[idx] = { ...this.users[idx], lastLoginAt: Date.now() };
    this.saveUsers();
    return toPublicUser(this.users[idx]);
  }

  createUser(input: {
    username: string;
    password: string;
    displayName: string;
    role?: CloudUserRole;
    adminPermissions?: Partial<AdminPermissions>;
    featurePermissions?: Partial<UserFeaturePermissions>;
    boundStoreId?: string;
    notes?: string;
    enabled?: boolean;
  }): { ok: true; user: CloudUserPublic } | { ok: false; error: string } {
    const username = input.username.trim();
    const displayName = input.displayName.trim() || username;
    if (!username || username.length < 2) {
      return { ok: false, error: '登录账号至少需要 2 个字符' };
    }
    if (!input.password || input.password.length < 4) {
      return { ok: false, error: '登录密码至少需要 4 位' };
    }
    if (this.findUserByUsername(username)) {
      return { ok: false, error: `账号「${username}」已存在` };
    }

    const normalizedRole: CloudUserRole = input.role === 'admin' ? 'admin' : 'operator';
    const record: CloudUserRecord = {
      id: generateId('emp'),
      username,
      displayName,
      role: normalizedRole,
      isSuperAdmin: false,
      ...(normalizedRole === 'admin'
        ? { adminPermissions: normalizeAdminPermissions(input.adminPermissions, false) }
        : {}),
      featurePermissions: normalizeUserFeaturePermissions(
        input.featurePermissions,
        normalizedRole,
        false,
      ),
      enabled: input.enabled ?? true,
      boundStoreId: input.boundStoreId,
      notes: input.notes?.trim() || '',
      mustChangePassword: false,
      createdAt: Date.now(),
      passwordHash: hashPassword(input.password),
      tokenVersion: 0,
    };
    this.users.push(record);
    this.saveUsers();
    return { ok: true, user: toPublicUser(record) };
  }

  updateUser(
    id: string,
    patch: {
      displayName?: string;
      role?: CloudUserRole;
      adminPermissions?: Partial<AdminPermissions>;
      featurePermissions?: Partial<UserFeaturePermissions>;
      enabled?: boolean;
      boundStoreId?: string | null;
      notes?: string;
      password?: string;
      mustChangePassword?: boolean;
    },
  ): { ok: true; user: CloudUserPublic } | { ok: false; error: string } {
    const idx = this.users.findIndex((u) => u.id === id);
    if (idx === -1) {
      return { ok: false, error: '用户不存在' };
    }
    const current = this.users[idx];
    const nextRole: CloudUserRole = patch.role !== undefined ? patch.role : current.role;
    const isSuper = current.id === SUPER_ADMIN_ID;
    const nextAdminPerms =
      nextRole === 'admin'
        ? normalizeAdminPermissions(
            patch.adminPermissions !== undefined
              ? { ...(current.adminPermissions || {}), ...patch.adminPermissions }
              : current.adminPermissions,
            isSuper,
          )
        : undefined;
    const nextFeaturePerms = normalizeUserFeaturePermissions(
      patch.featurePermissions !== undefined
        ? { ...(current.featurePermissions || {}), ...patch.featurePermissions }
        : current.featurePermissions,
      nextRole,
      isSuper,
    );
    const passwordChanged = Boolean(patch.password && patch.password.trim().length >= 4);
    const roleChanged = patch.role !== undefined && nextRole !== current.role;
    const nextTokenVersion =
      passwordChanged || roleChanged
        ? (current.tokenVersion ?? 0) + 1
        : (current.tokenVersion ?? 0);
    const next: CloudUserRecord = {
      ...current,
      ...(patch.displayName !== undefined ? { displayName: patch.displayName.trim() || current.displayName } : {}),
      role: nextRole,
      adminPermissions: nextAdminPerms,
      featurePermissions: nextFeaturePerms,
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.boundStoreId !== undefined
        ? {
            boundStoreId:
              patch.boundStoreId === null || !patch.boundStoreId.trim()
                ? undefined
                : patch.boundStoreId.trim(),
          }
        : {}),
      ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
      ...(patch.mustChangePassword !== undefined ? { mustChangePassword: patch.mustChangePassword } : {}),
      ...(passwordChanged
        ? { passwordHash: hashPassword(patch.password!.trim()), mustChangePassword: false }
        : {}),
      tokenVersion: nextTokenVersion,
    };
    this.users[idx] = next;
    this.saveUsers();
    return { ok: true, user: toPublicUser(next) };
  }

  deleteUser(id: string): { ok: boolean; error?: string } {
    const target = this.findUserById(id);
    if (!target) return { ok: false, error: '用户不存在' };
    if (target.id === SUPER_ADMIN_ID) {
      return { ok: false, error: '超级管理员账号受系统保护，不能删除' };
    }
    if (target.role === 'admin') {
      const adminCount = this.users.filter((u) => u.role === 'admin').length;
      if (adminCount <= 1) {
        return { ok: false, error: '必须保留至少一名管理员账号' };
      }
    }
    this.users = this.users.filter((u) => u.id !== id);
    this.overrides.delete(id);
    this.userDataPanelPrefs.delete(id);
    this.saveUsers();
    this.saveOverrides();
    this.saveUserDataPanelPrefs();
    return { ok: true };
  }

  // --- Team Config & Remote Overrides ---
  getLastPushMode(): ConfigBundleImportMode {
    return this.teamConfig.lastPushMode || 'merge';
  }

  getTeamRawState(): {
    configVersion: number;
    updatedAt: number;
    updatedBy: string;
    notice?: string;
    lastPushMode?: ConfigBundleImportMode;
    state: AssistantStateBundle;
    kpiTargets: KpiTargetsConfig;
  } {
    return this.teamConfig;
  }

  getTeamConfigView(includeApiKeys = true): CloudTeamConfig {
    return {
      configVersion: this.teamConfig.configVersion,
      updatedAt: this.teamConfig.updatedAt,
      updatedBy: this.teamConfig.updatedBy,
      notice: this.teamConfig.notice,
      bundle: exportConfigBundle(this.teamConfig.state, {
        sections: ALL_BUNDLE_SECTION_KEYS,
        includeApiKeys,
        exportedBy: this.teamConfig.updatedBy,
      }),
      kpiTargets: this.teamConfig.kpiTargets,
    };
  }

  updateTeamRawState(
    patch: {
      state?: Partial<AssistantStateBundle>;
      kpiTargets?: Partial<KpiTargetsConfig>;
      notice?: string;
      pushMode?: ConfigBundleImportMode;
      pushSections?: ConfigBundleSectionKey[];
      targetStoreId?: string;
    },
    updatedBy: string,
    actorUserId?: string,
  ): StoredTeamConfig {
    const prevTeamState = this.teamConfig.state;
    let nextState = prevTeamState;
    if (patch.state) {
      const prevState = prevTeamState;
      const candidateStores = Array.isArray(patch.state.stores)
        ? patch.state.stores
        : prevState.stores;
      const resolvedActiveStoreId =
        patch.state.activeStoreId &&
        candidateStores.some((s) => s.id === patch.state!.activeStoreId)
          ? patch.state.activeStoreId
          : prevState.activeStoreId;

      const prevTopNorm = normalizeLiveAutomationConfig(prevState.liveAutomationConfig);
      const incomingTopNorm =
        patch.state.liveAutomationConfig !== undefined
          ? normalizeLiveAutomationConfig(patch.state.liveAutomationConfig)
          : undefined;
      const incomingTopChanged =
        incomingTopNorm !== undefined &&
        JSON.stringify(incomingTopNorm) !== JSON.stringify(prevTopNorm);

      const prevActiveStore = prevState.stores.find((s) => s.id === resolvedActiveStoreId);
      const incomingActiveStore = Array.isArray(patch.state.stores)
        ? patch.state.stores.find((s) => s.id === resolvedActiveStoreId)
        : undefined;
      const prevStoreNorm = normalizeLiveAutomationConfig(prevActiveStore?.liveAutomationConfig);
      const incomingStoreNorm =
        incomingActiveStore?.liveAutomationConfig !== undefined
          ? normalizeLiveAutomationConfig(incomingActiveStore.liveAutomationConfig)
          : undefined;
      const incomingStoreChanged =
        incomingStoreNorm !== undefined &&
        JSON.stringify(incomingStoreNorm) !== JSON.stringify(prevStoreNorm);

      const resolvedLiveAutomation = incomingTopChanged
        ? incomingTopNorm!
        : incomingStoreChanged
          ? incomingStoreNorm!
          : incomingTopNorm ??
            incomingStoreNorm ??
            (resolvedActiveStoreId !== prevState.activeStoreId ? prevStoreNorm : prevTopNorm);

      const normalizedPatchStores = Array.isArray(patch.state.stores)
        ? patch.state.stores.map((s) => ({
            ...s,
            liveAutomationConfig: normalizeLiveAutomationConfig(s.liveAutomationConfig),
          }))
        : undefined;

      const normalized = normalizeStateBundle({
        ...prevState,
        ...patch.state,
        ...(normalizedPatchStores ? { stores: normalizedPatchStores } : {}),
        liveAutomationConfig: resolvedLiveAutomation,
        llmConfig: { ...prevState.llmConfig, ...(patch.state.llmConfig || {}) },
        filterConfig: {
          ...prevState.filterConfig,
          ...(patch.state.filterConfig || {}),
        },
        idleWarmupConfig: {
          ...prevState.idleWarmupConfig,
          ...(patch.state.idleWarmupConfig || {}),
        },
        streamKeepaliveConfig: {
          ...prevState.streamKeepaliveConfig,
          ...(patch.state.streamKeepaliveConfig || {}),
        },
      });
      nextState = {
        ...normalized,
        liveAutomationConfig: normalizeLiveAutomationConfig(normalized.liveAutomationConfig),
        stores: normalized.stores.map((s) => ({
          ...s,
          liveAutomationConfig: normalizeLiveAutomationConfig(s.liveAutomationConfig),
        })),
      };
    }

    const nextKpiTargets: KpiTargetsConfig = {
      ...this.teamConfig.kpiTargets,
      ...(patch.kpiTargets || nextState.kpiTargets || {}),
    };
    nextState.kpiTargets = nextKpiTargets;

    const isNarrowPartialPush =
      Boolean(typeof patch.targetStoreId === 'string' && patch.targetStoreId.trim()) ||
      (Array.isArray(patch.pushSections) &&
        patch.pushSections.length > 0 &&
        !patch.pushSections.includes('stores') &&
        !ALL_BUNDLE_SECTION_KEYS.every((key) => patch.pushSections!.includes(key)));
    const nextLastPushMode: ConfigBundleImportMode =
      patch.pushMode && !isNarrowPartialPush
        ? patch.pushMode
        : this.teamConfig.lastPushMode || 'merge';

    this.teamConfig = {
      configVersion: this.teamConfig.configVersion + 1,
      updatedAt: Date.now(),
      updatedBy,
      notice: patch.notice !== undefined ? patch.notice : this.teamConfig.notice,
      lastPushMode: nextLastPushMode,
      state: nextState,
      kpiTargets: nextKpiTargets,
    };
    this.saveTeamConfig();

    if (patch.state && actorUserId) {
      const actorPrefs = this.userDataPanelPrefs.get(actorUserId);
      if (actorPrefs) {
        let prefsDirty = false;
        for (const nextStore of nextState.stores) {
          const prevStore = prevTeamState.stores.find((s) => s.id === nextStore.id);
          const prevPanel = sanitizeSyncableDataPanel(
            prevStore?.liveAutomationConfig?.dataPanel ??
              (nextStore.id === prevTeamState.activeStoreId
                ? prevTeamState.liveAutomationConfig?.dataPanel
                : undefined),
          );
          const nextPanel = sanitizeSyncableDataPanel(nextStore.liveAutomationConfig?.dataPanel);
          if (JSON.stringify(prevPanel) !== JSON.stringify(nextPanel)) {
            if (actorPrefs[nextStore.id]) {
              delete actorPrefs[nextStore.id];
              prefsDirty = true;
            }
            if (nextStore.id === nextState.activeStoreId && actorPrefs['__default__']) {
              delete actorPrefs['__default__'];
              prefsDirty = true;
            }
          }
        }
        if (prefsDirty) {
          if (Object.keys(actorPrefs).length === 0) {
            this.userDataPanelPrefs.delete(actorUserId);
          }
          this.saveUserDataPanelPrefs();
        }
      }
    }

    return this.teamConfig;
  }

  saveUserDataPanelPref(
    userId: string,
    target: { storeId?: string; storeName?: string },
    rawDataPanel: Partial<LiveDataPanelDefaults>,
    options: { syncToTeamConfig?: boolean; updatedBy?: string } = {},
  ): {
    ok: boolean;
    storeId: string;
    dataPanel: SyncableDataPanelPref;
    syncedToTeamConfig: boolean;
  } {
    const stores = this.teamConfig.state.stores || [];
    const user = this.findUserById(userId);
    const trimmedStoreId = typeof target.storeId === 'string' ? target.storeId.trim() : '';
    const trimmedStoreName = typeof target.storeName === 'string' ? target.storeName.trim() : '';
    const resolvedStore =
      (trimmedStoreId ? stores.find((s) => s.id === trimmedStoreId) : undefined) ||
      (trimmedStoreName ? stores.find((s) => s.name.trim() === trimmedStoreName) : undefined) ||
      (user?.boundStoreId ? stores.find((s) => s.id === user.boundStoreId) : undefined) ||
      stores.find((s) => s.id === this.teamConfig.state.activeStoreId) ||
      stores[0];
    const resolvedStoreId = resolvedStore?.id || '__default__';
    const safePref = sanitizeSyncableDataPanel(rawDataPanel);

    const userPrefs = { ...(this.userDataPanelPrefs.get(userId) || {}) };
    userPrefs[resolvedStoreId] = {
      dataPanel: safePref,
      updatedAt: Date.now(),
    };
    this.userDataPanelPrefs.set(userId, userPrefs);
    this.saveUserDataPanelPrefs();

    let syncedToTeamConfig = false;
    if (options.syncToTeamConfig === true && resolvedStore) {
      let matchedStoreAavid: string | undefined;
      const nextStores = this.teamConfig.state.stores.map((s) => {
        if (s.id !== resolvedStoreId) return s;
        const prevCfg = normalizeLiveAutomationConfig(s.liveAutomationConfig);
        matchedStoreAavid = prevCfg.dataPanel.qianchuanAavid;
        return {
          ...s,
          liveAutomationConfig: {
            ...prevCfg,
            dataPanel: {
              ...safePref,
              ...(matchedStoreAavid ? { qianchuanAavid: matchedStoreAavid } : {}),
            },
          },
        };
      });

      let nextTopLiveAutomation = this.teamConfig.state.liveAutomationConfig;
      if (resolvedStoreId === this.teamConfig.state.activeStoreId) {
        const prevTopCfg = normalizeLiveAutomationConfig(
          this.teamConfig.state.liveAutomationConfig,
        );
        const existingTopAavid = prevTopCfg.dataPanel.qianchuanAavid || matchedStoreAavid;
        nextTopLiveAutomation = {
          ...prevTopCfg,
          dataPanel: {
            ...safePref,
            ...(existingTopAavid ? { qianchuanAavid: existingTopAavid } : {}),
          },
        };
      }

      this.teamConfig = {
        ...this.teamConfig,
        updatedAt: Date.now(),
        ...(options.updatedBy ? { updatedBy: options.updatedBy } : {}),
        state: {
          ...this.teamConfig.state,
          stores: nextStores,
          liveAutomationConfig: nextTopLiveAutomation,
        },
      };
      this.saveTeamConfig();
      syncedToTeamConfig = true;
    }

    return {
      ok: true,
      storeId: resolvedStoreId,
      dataPanel: safePref,
      syncedToTeamConfig,
    };
  }

  importBundleToTeam(
    bundle: ConfigBundlePackage,
    options: {
      mode: ConfigBundleImportMode;
      selectedSections?: ConfigBundleSectionKey[];
      preserveLocalApiKeys?: boolean;
      updatedBy: string;
      notice?: string;
    },
  ): { teamConfig: StoredTeamConfig; summary: ConfigBundleImportSummary } {
    const applied = applyConfigBundleImport(this.teamConfig.state, bundle, {
      mode: options.mode,
      selectedSections: options.selectedSections,
      preserveLocalApiKeys: options.preserveLocalApiKeys,
    });
    const nextKpiTargets = bundle.data.kpiTargets
      ? { ...this.teamConfig.kpiTargets, ...bundle.data.kpiTargets }
      : this.teamConfig.kpiTargets;

    const normalizedNextState: AssistantStateBundle = {
      ...applied.nextState,
      liveAutomationConfig: normalizeLiveAutomationConfig(applied.nextState.liveAutomationConfig),
      stores: applied.nextState.stores.map((s) => ({
        ...s,
        liveAutomationConfig: normalizeLiveAutomationConfig(s.liveAutomationConfig),
      })),
      kpiTargets: nextKpiTargets,
    };
    const isNarrowPartialImport =
      applied.summary.appliedSections.length > 0 &&
      !applied.summary.appliedSections.includes('stores') &&
      !ALL_BUNDLE_SECTION_KEYS.every((key) => applied.summary.appliedSections.includes(key));
    const nextLastPushMode: ConfigBundleImportMode = !isNarrowPartialImport
      ? options.mode || 'merge'
      : this.teamConfig.lastPushMode || 'merge';
    this.teamConfig = {
      configVersion: this.teamConfig.configVersion + 1,
      updatedAt: Date.now(),
      updatedBy: options.updatedBy,
      notice: options.notice ?? this.teamConfig.notice,
      lastPushMode: nextLastPushMode,
      state: normalizedNextState,
      kpiTargets: nextKpiTargets,
    };
    this.saveTeamConfig();
    return { teamConfig: this.teamConfig, summary: applied.summary };
  }

  getUserOverride(userId: string): CloudUserOverride | null {
    return this.overrides.get(userId) || null;
  }

  listUserOverrides(): CloudUserOverride[] {
    return [...this.overrides.values()];
  }

  saveUserOverride(
    userId: string,
    patch: {
      forceRoleMode?: CloudUserOverride['forceRoleMode'] | '' | null;
      assignedStoreId?: string | null;
      bundlePatch?: ConfigBundlePackage | null;
      clear?: boolean;
    },
    updatedBy: string,
  ): CloudUserOverride | null {
    if (patch.clear) {
      this.overrides.delete(userId);
      this.saveOverrides();
      return null;
    }
    const prev = this.overrides.get(userId);
    const nextForceRoleMode =
      patch.forceRoleMode !== undefined
        ? patch.forceRoleMode === null || patch.forceRoleMode === ''
          ? undefined
          : patch.forceRoleMode
        : prev?.forceRoleMode;
    const nextAssignedStoreId =
      patch.assignedStoreId !== undefined
        ? patch.assignedStoreId === null || !patch.assignedStoreId.trim()
          ? undefined
          : patch.assignedStoreId.trim()
        : prev?.assignedStoreId;
    const next: CloudUserOverride = {
      userId,
      updatedAt: Date.now(),
      updatedBy,
      overrideVersion: (prev?.overrideVersion || 0) + 1,
      forceRoleMode: nextForceRoleMode,
      assignedStoreId: nextAssignedStoreId,
      bundlePatch:
        patch.bundlePatch === null
          ? undefined
          : patch.bundlePatch !== undefined
            ? patch.bundlePatch
            : prev?.bundlePatch,
    };
    this.overrides.set(userId, next);
    this.saveOverrides();
    return next;
  }

  buildEffectiveBundleForUser(
    userId: string,
    options: {
      sections?: ConfigBundleSectionKey[];
      includeApiKeys?: boolean;
      targetStoreId?: string;
    } = {},
  ): {
    configVersion: number;
    bundle: ConfigBundlePackage;
    forceRoleMode?: CloudUserOverride['forceRoleMode'];
    assignedStoreId?: string;
    kpiTargets: KpiTargetsConfig;
  } {
    const user = this.findUserById(userId);
    const override = this.overrides.get(userId);
    let effectiveState = normalizeStateBundle(this.teamConfig.state);

    const assignedStoreId = override?.assignedStoreId || user?.boundStoreId;
    const requestedStoreId =
      typeof options.targetStoreId === 'string' &&
      options.targetStoreId.trim() &&
      effectiveState.stores.some((s) => s.id === options.targetStoreId!.trim())
        ? options.targetStoreId.trim()
        : undefined;
    const effectiveStoreId = requestedStoreId || assignedStoreId;
    if (effectiveStoreId && effectiveState.stores.some((s) => s.id === effectiveStoreId)) {
      effectiveState = applyStoreToState(effectiveState, effectiveStoreId);
    }

    if (override?.bundlePatch) {
      const patchProv = override.bundlePatch.data?.llmProviders;
      const hasExplicitApiKey = Boolean(
        override.bundlePatch.includeApiKeys === true ||
          (patchProv?.llmConfig?.apiKey || '').trim() ||
          (patchProv?.llmProfiles || []).some((p) => Boolean((p.apiKey || '').trim())),
      );
      effectiveState = applyConfigBundleImport(effectiveState, override.bundlePatch, {
        mode: 'merge',
        preserveLocalApiKeys: !hasExplicitApiKey,
      }).nextState;
    }

    effectiveState = {
      ...effectiveState,
      liveAutomationConfig: normalizeLiveAutomationConfig(effectiveState.liveAutomationConfig),
      stores: effectiveState.stores.map((s) => ({
        ...s,
        liveAutomationConfig: normalizeLiveAutomationConfig(s.liveAutomationConfig),
      })),
    };

    const userPrefs = this.userDataPanelPrefs.get(userId);
    if (userPrefs && Object.keys(userPrefs).length > 0) {
      const mergedStores = effectiveState.stores.map((s) => {
        const prefEntry =
          userPrefs[s.id] ??
          (s.id === effectiveState.activeStoreId ? userPrefs['__default__'] : undefined);
        if (!prefEntry) return s;
        const prevCfg = normalizeLiveAutomationConfig(s.liveAutomationConfig);
        const existingAavid = prevCfg.dataPanel.qianchuanAavid;
        return {
          ...s,
          liveAutomationConfig: {
            ...prevCfg,
            dataPanel: {
              ...sanitizeSyncableDataPanel(prefEntry.dataPanel),
              ...(existingAavid ? { qianchuanAavid: existingAavid } : {}),
            },
          },
        };
      });
      const activeStore = mergedStores.find((s) => s.id === effectiveState.activeStoreId);
      effectiveState = {
        ...effectiveState,
        stores: mergedStores,
        ...(activeStore?.liveAutomationConfig
          ? { liveAutomationConfig: activeStore.liveAutomationConfig }
          : {}),
      };
    }

    const bundle = exportConfigBundle(effectiveState, {
      sections:
        options.sections && options.sections.length > 0 ? options.sections : ALL_BUNDLE_SECTION_KEYS,
      includeApiKeys: options.includeApiKeys !== false,
      exportedBy: override?.updatedBy || this.teamConfig.updatedBy,
    });

    if (bundle.data.llmPrompts) {
      delete bundle.data.llmPrompts.autoSendAiReply;
      delete bundle.data.llmPrompts.autoSendGuardMode;
    }
    if (Array.isArray(bundle.data.stores)) {
      for (const s of bundle.data.stores) {
        if (s.llmOverride) {
          delete s.llmOverride.autoSendAiReply;
          delete s.llmOverride.autoSendGuardMode;
        }
      }
    }

    const combinedVersion =
      this.teamConfig.configVersion * 10_000 + (override?.overrideVersion || 0);

    return {
      configVersion: combinedVersion,
      bundle,
      forceRoleMode: override?.forceRoleMode,
      assignedStoreId,
      kpiTargets: this.teamConfig.kpiTargets,
    };
  }

  // --- Preconfigured Extension Packages ---
  private toPublicExtensionPackage(pkg: StoredExtensionPackage): CloudExtensionPackage {
    const { activationKey: _key, ...publicPackage } = pkg;
    return publicPackage;
  }

  listExtensionPackages(): CloudExtensionPackage[] {
    return [...this.extensionPackages]
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((item) => this.toPublicExtensionPackage(item));
  }

  findExtensionPackageById(id: string): StoredExtensionPackage | undefined {
    return this.extensionPackages.find((item) => item.id === id);
  }

  findExtensionPackageByActivationKey(key: string): StoredExtensionPackage | undefined {
    const clean = (key || '').trim();
    if (!clean) return undefined;
    return this.extensionPackages.find((item) => item.activationKey === clean);
  }

  createExtensionPackage(
    input: {
      name?: string;
      userId: string;
      storeId?: string;
      sections: ConfigBundleSectionKey[];
      expiresAt?: number;
    },
    createdBy: string,
    createdByUserId?: string,
  ): { ok: true; package: CloudExtensionPackage; activationKey: string } | { ok: false; error: string } {
    const user = this.findUserById(input.userId);
    if (!user) return { ok: false, error: '目标员工账号不存在' };
    if (user.id === SUPER_ADMIN_ID) {
      return { ok: false, error: '超级管理员账号不能生成预登录插件包' };
    }
    if (user.role === 'admin' && createdByUserId !== SUPER_ADMIN_ID) {
      return { ok: false, error: '仅超级管理员可为管理员账号生成预配置扩展包' };
    }
    if (!user.enabled) return { ok: false, error: '目标员工账号已停用，无法生成插件包' };

    const store = input.storeId
      ? this.teamConfig.state.stores.find((s) => s.id === input.storeId)
      : undefined;
    if (input.storeId && !store) return { ok: false, error: '指定店铺不存在' };

    const activationKey = randomBytes(24).toString('base64url');
    const name =
      input.name?.trim() ||
      `${user.displayName}${store ? ` · ${store.name}` : ''} · 预登录插件`;
    const record: StoredExtensionPackage = {
      id: generateId('extpkg'),
      name,
      userId: user.id,
      username: user.username,
      displayName: user.displayName,
      storeId: store?.id,
      storeName: store?.name,
      configVersion: this.teamConfig.configVersion,
      sections:
        input.sections && input.sections.length > 0
          ? [...new Set(input.sections)]
          : [...ALL_BUNDLE_SECTION_KEYS],
      enabled: true,
      createdAt: Date.now(),
      createdBy,
      expiresAt: input.expiresAt,
      downloadCount: 0,
      activationCount: 0,
      activationKey,
    };
    this.extensionPackages.unshift(record);
    this.saveExtensionPackages();
    return {
      ok: true,
      package: this.toPublicExtensionPackage(record),
      activationKey,
    };
  }

  updateExtensionPackage(
    id: string,
    patch: { enabled?: boolean; name?: string; expiresAt?: number | null },
  ): { ok: true; package: CloudExtensionPackage } | { ok: false; error: string } {
    const idx = this.extensionPackages.findIndex((item) => item.id === id);
    if (idx === -1) return { ok: false, error: '插件包不存在' };
    const current = this.extensionPackages[idx];
    const next: StoredExtensionPackage = {
      ...current,
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.name !== undefined && patch.name.trim() ? { name: patch.name.trim() } : {}),
      ...(patch.expiresAt !== undefined
        ? { expiresAt: patch.expiresAt === null ? undefined : patch.expiresAt }
        : {}),
    };
    this.extensionPackages[idx] = next;
    this.saveExtensionPackages();
    return { ok: true, package: this.toPublicExtensionPackage(next) };
  }

  deleteExtensionPackage(id: string): { ok: boolean; error?: string } {
    const next = this.extensionPackages.filter((item) => item.id !== id);
    if (next.length === this.extensionPackages.length) {
      return { ok: false, error: '插件包不存在' };
    }
    this.extensionPackages = next;
    this.saveExtensionPackages();
    return { ok: true };
  }

  markExtensionPackageDownloaded(
    id: string,
    meta?: { appVersion?: string; buildId?: string; buildRevision?: number },
  ): void {
    const idx = this.extensionPackages.findIndex((item) => item.id === id);
    if (idx === -1) return;
    this.extensionPackages[idx] = {
      ...this.extensionPackages[idx],
      downloadCount: this.extensionPackages[idx].downloadCount + 1,
      lastDownloadedAt: Date.now(),
      ...(meta?.appVersion ? { lastDownloadAppVersion: meta.appVersion } : {}),
      ...(meta?.buildId ? { lastDownloadBuildId: meta.buildId } : {}),
      ...(typeof meta?.buildRevision === 'number'
        ? { lastDownloadBuildRevision: meta.buildRevision }
        : {}),
    };
    this.saveExtensionPackages();
  }

  recordExtensionBuild(input: {
    buildId: string;
    appVersion: string;
    builtAt: number;
  }): ExtensionLatestInfo {
    const existingIdx = this.extensionBuilds.findIndex((item) => item.buildId === input.buildId);
    if (existingIdx !== -1) {
      const existing = this.extensionBuilds[existingIdx];
      if (existing.appVersion !== input.appVersion) {
        this.extensionBuilds[existingIdx] = {
          ...existing,
          appVersion: input.appVersion,
        };
        this.saveExtensionBuilds();
      }
      const current = this.extensionBuilds[existingIdx];
      return {
        appVersion: current.appVersion,
        buildId: current.buildId,
        revision: current.revision,
        builtAt: current.builtAt,
        history: [...this.extensionBuilds],
      };
    }

    const maxRevision = this.extensionBuilds.reduce(
      (max, item) => Math.max(max, item.revision || 0),
      0,
    );
    const entry: ExtensionBuildRecord = {
      buildId: input.buildId,
      appVersion: input.appVersion,
      revision: maxRevision + 1,
      builtAt: input.builtAt,
    };
    this.extensionBuilds = [...this.extensionBuilds, entry].slice(-100);
    this.saveExtensionBuilds();
    return {
      appVersion: entry.appVersion,
      buildId: entry.buildId,
      revision: entry.revision,
      builtAt: entry.builtAt,
      history: [...this.extensionBuilds],
    };
  }

  getExtensionBuildHistory(): ExtensionBuildRecord[] {
    return [...this.extensionBuilds];
  }

  markExtensionPackageActivated(id: string): void {
    const idx = this.extensionPackages.findIndex((item) => item.id === id);
    if (idx === -1) return;
    this.extensionPackages[idx] = {
      ...this.extensionPackages[idx],
      activationCount: this.extensionPackages[idx].activationCount + 1,
      lastActivatedAt: Date.now(),
    };
    this.saveExtensionPackages();
  }

  // --- AI Script Analysis History ---
  listAiAnalyses(): CloudAiAnalysisResult[] {
    return [...this.aiAnalyses].sort((a, b) => b.createdAt - a.createdAt);
  }

  findAiAnalysis(id: string): CloudAiAnalysisResult | undefined {
    return this.aiAnalyses.find((item) => item.id === id);
  }

  saveAiAnalysis(result: CloudAiAnalysisResult): CloudAiAnalysisResult {
    this.aiAnalyses = [result, ...this.aiAnalyses.filter((item) => item.id !== result.id)];
    this.saveAiAnalyses();
    return result;
  }

  markAiAnalysisApplied(
    id: string,
    appliedBy: string,
    appliedFaqCount: number,
    appliedWarmupCount: number,
  ): { ok: true; analysis: CloudAiAnalysisResult } | { ok: false; error: string } {
    const idx = this.aiAnalyses.findIndex((item) => item.id === id);
    if (idx === -1) return { ok: false, error: '分析记录不存在' };
    const next: CloudAiAnalysisResult = {
      ...this.aiAnalyses[idx],
      appliedAt: Date.now(),
      appliedBy: `${appliedBy}（FAQ ${appliedFaqCount} 条 / 暖场 ${appliedWarmupCount} 条）`,
    };
    this.aiAnalyses[idx] = next;
    this.saveAiAnalyses();
    return { ok: true, analysis: next };
  }

  // --- Topic / Buyer Question Sync Storage ---
  appendTopicRecords(records: CloudTopicRecord[]): { acceptedCount: number; accepted: CloudTopicRecord[] } {
    const accepted: CloudTopicRecord[] = [];
    for (const raw of records) {
      if (!raw || !raw.id || !raw.text || !raw.operatorId) continue;
      const date = isValidDateKey(raw.date) ? raw.date : formatDateKey(raw.timestamp || Date.now());
      const clean: CloudTopicRecord = {
        ...raw,
        date,
        timestamp: raw.timestamp || Date.now(),
        syncedAt: Date.now(),
      };
      appendFileSync(this.topicFilePath(date), `${JSON.stringify(clean)}\n`, 'utf8');
      accepted.push(clean);
    }
    return { acceptedCount: accepted.length, accepted };
  }

  listTopicDates(): string[] {
    const dates = new Set<string>([formatDateKey()]);
    for (const name of readdirSync(this.topicsDir)) {
      const m = name.match(/^topics-(\d{4}-\d{2}-\d{2})\.jsonl$/);
      if (m) dates.add(m[1]);
    }
    return [...dates].sort((a, b) => b.localeCompare(a));
  }

  queryTopicRecords(options: {
    date?: string;
    startDate?: string;
    endDate?: string;
    operatorId?: string;
    storeId?: string;
  } = {}): CloudTopicRecord[] {
    let targetDates: string[];
    if (options.date && isValidDateKey(options.date)) {
      targetDates = [options.date];
    } else if (options.startDate || options.endDate) {
      const start =
        options.startDate && isValidDateKey(options.startDate) ? options.startDate : '0000-00-00';
      const end =
        options.endDate && isValidDateKey(options.endDate) ? options.endDate : '9999-99-99';
      targetDates = this.listTopicDates().filter((d) => d >= start && d <= end);
    } else {
      targetDates = [formatDateKey()];
    }

    const byKey = new Map<string, CloudTopicRecord>();
    for (const date of targetDates) {
      const filePath = this.topicFilePath(date);
      if (!existsSync(filePath)) continue;
      try {
        const lines = readFileSync(filePath, 'utf8').split(/\r?\n/);
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const rec = JSON.parse(line) as CloudTopicRecord;
            if (!rec?.id || !rec?.operatorId) continue;
            if (options.operatorId && rec.operatorId !== options.operatorId) continue;
            if (options.storeId && rec.storeId !== options.storeId) continue;
            byKey.set(`${rec.operatorId}::${rec.id}`, rec);
          } catch {
            // ignore malformed line
          }
        }
      } catch {
        // ignore unreadable date file
      }
    }

    return [...byKey.values()].sort((a, b) => b.timestamp - a.timestamp);
  }

  private evictOldDateCaches(keepDays = 7): void {
    if (this.eventIdsByDate.size > keepDays) {
      const sortedDates = [...this.eventIdsByDate.keys()].sort((a, b) => b.localeCompare(a));
      for (const oldDate of sortedDates.slice(keepDays)) {
        this.eventIdsByDate.delete(oldDate);
      }
    }
    if (this.liveMetricsLoadedDates.size > keepDays) {
      const sortedDates = [...this.liveMetricsLoadedDates].sort((a, b) => b.localeCompare(a));
      const evictedDates = sortedDates.slice(keepDays);
      for (const oldDate of evictedDates) {
        this.liveMetricsLoadedDates.delete(oldDate);
        const prefix = `${oldDate}::`;
        for (const key of [...this.lastLiveMetricByDateScope.keys()]) {
          if (key.startsWith(prefix)) {
            this.lastLiveMetricByDateScope.delete(key);
          }
        }
      }
    }
  }

  // --- Events / KPI JSONL storage ---
  private getKnownIdsForDate(date: string): Set<string> {
    const existing = this.eventIdsByDate.get(date);
    if (existing) return existing;

    const ids = new Set<string>();
    const fp = this.eventFilePath(date);
    if (existsSync(fp)) {
      const lines = readFileSync(fp, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line) as { id?: string };
          if (parsed?.id) ids.add(parsed.id);
        } catch {
          // ignore malformed line
        }
      }
    }
    this.eventIdsByDate.set(date, ids);
    this.evictOldDateCaches(7);
    return ids;
  }

  appendEvents(events: OperatorActionEvent[]): { acceptedCount: number; accepted: OperatorActionEvent[] } {
    const accepted: OperatorActionEvent[] = [];
    for (const rawEv of events) {
      if (!rawEv || !rawEv.id || !rawEv.actionType) continue;
      const date = isValidDateKey(rawEv.date) ? rawEv.date : formatDateKey(rawEv.timestamp || Date.now());
      const ids = this.getKnownIdsForDate(date);
      if (ids.has(rawEv.id)) continue;

      const clean: OperatorActionEvent = {
        ...rawEv,
        date,
        timestamp: rawEv.timestamp || Date.now(),
      };
      ids.add(clean.id);
      appendFileSync(this.eventFilePath(date), `${JSON.stringify(clean)}\n`, 'utf8');
      accepted.push(clean);
    }
    return { acceptedCount: accepted.length, accepted };
  }

  listEventDates(): string[] {
    const dates = new Set<string>([formatDateKey()]);
    for (const name of readdirSync(this.eventsDir)) {
      const m = name.match(/^events-(\d{4}-\d{2}-\d{2})\.jsonl$/);
      if (m) dates.add(m[1]);
    }
    return [...dates].sort((a, b) => b.localeCompare(a));
  }

  queryEvents(options: {
    date?: string;
    startDate?: string;
    endDate?: string;
    operatorId?: string;
  } = {}): OperatorActionEvent[] {
    let targetDates: string[];
    if (options.date && isValidDateKey(options.date)) {
      targetDates = [options.date];
    } else if (options.startDate || options.endDate) {
      const start = options.startDate && isValidDateKey(options.startDate) ? options.startDate : '0000-00-00';
      const end = options.endDate && isValidDateKey(options.endDate) ? options.endDate : '9999-99-99';
      targetDates = this.listEventDates().filter((d) => d >= start && d <= end);
    } else {
      targetDates = [formatDateKey()];
    }

    const events: OperatorActionEvent[] = [];
    for (const d of targetDates) {
      const fp = this.eventFilePath(d);
      if (!existsSync(fp)) continue;
      const lines = readFileSync(fp, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line) as OperatorActionEvent;
          if (options.operatorId && parsed.operatorId !== options.operatorId) continue;
          events.push(parsed);
        } catch {
          // ignore
        }
      }
    }

    return events.sort((a, b) => b.timestamp - a.timestamp);
  }

  // --- Live Control Products Storage ---
  upsertLiveProducts(records: CloudLiveProductRecord[]): {
    upsertedCount: number;
    totalForDate: number;
  } {
    if (records.length === 0) return { upsertedCount: 0, totalForDate: 0 };
    const grouped = new Map<string, CloudLiveProductRecord[]>();
    for (const r of records) {
      const date = isValidDateKey(r.date) ? r.date : formatDateKey(r.syncedAt || Date.now());
      const bucket = grouped.get(date) || [];
      bucket.push({ ...r, date });
      grouped.set(date, bucket);
    }

    let upsertedCount = 0;
    let totalForDate = 0;
    for (const [date, items] of grouped.entries()) {
      const fp = this.liveProductsFilePath(date);
      const historyFp = this.liveProductsHistoryFilePath(date);
      const existing = readJsonOrNull<CloudLiveProductRecord[]>(fp) || [];
      const byKey = new Map<string, CloudLiveProductRecord>();
      for (const cur of existing) {
        if (!cur?.productId) continue;
        byKey.set(`${cur.storeId || cur.roomId}::${cur.productId}`, cur);
      }

      for (const item of items) {
        const key = `${item.storeId || item.roomId}::${item.productId}`;
        const prev = byKey.get(key);
        const inRawGmv = Number(item.payOrderGmvYuan) || 0;
        const inRawOrders = Number(item.payOrderNum) || 0;
        const inRawExposure =
          item.exposureUcnt !== undefined ? Number(item.exposureUcnt) || 0 : undefined;
        const inRawClick = item.clickUcnt !== undefined ? Number(item.clickUcnt) || 0 : undefined;
        const inRawCreate = item.createUcnt !== undefined ? Number(item.createUcnt) || 0 : undefined;
        const inRawPay = item.payUcnt !== undefined ? Number(item.payUcnt) || 0 : undefined;

        if (!prev) {
          byKey.set(key, {
            ...item,
            payOrderGmvYuan: Number(inRawGmv.toFixed(2)),
            payOrderNum: inRawOrders,
            currentSessionRawGmvYuan: inRawGmv,
            currentSessionRawOrderNum: inRawOrders,
            ...(inRawExposure !== undefined ? { currentSessionRawExposure: inRawExposure } : {}),
            ...(inRawClick !== undefined ? { currentSessionRawClick: inRawClick } : {}),
            ...(inRawCreate !== undefined ? { currentSessionRawCreate: inRawCreate } : {}),
            ...(inRawPay !== undefined ? { currentSessionRawPay: inRawPay } : {}),
            sessionCount: 1,
          });
          upsertedCount += 1;
          continue;
        }

        const prevRawGmv = prev.currentSessionRawGmvYuan ?? (Number(prev.payOrderGmvYuan) || 0);
        const prevRawOrders = prev.currentSessionRawOrderNum ?? (Number(prev.payOrderNum) || 0);
        const prevRawExposure =
          prev.currentSessionRawExposure ?? (Number(prev.exposureUcnt) || 0);
        const prevRawClick = prev.currentSessionRawClick ?? (Number(prev.clickUcnt) || 0);
        const prevRawCreate = prev.currentSessionRawCreate ?? (Number(prev.createUcnt) || 0);
        const prevRawPay = prev.currentSessionRawPay ?? (Number(prev.payUcnt) || 0);

        const timeDiff = (item.syncedAt || Date.now()) - (prev.syncedAt || 0);
        const exposureStayedSameSession =
          prevRawExposure >= 20 &&
          inRawExposure !== undefined &&
          inRawExposure >= prevRawExposure * 0.8;
        const roomChangedWithDrop =
          Boolean(prev.roomId && item.roomId && prev.roomId !== item.roomId) &&
          (inRawGmv < prevRawGmv || inRawOrders < prevRawOrders);
        const isSessionReset =
          roomChangedWithDrop ||
          (timeDiff >= 60_000 &&
            !exposureStayedSameSession &&
            ((prevRawOrders >= 1 && inRawOrders === 0 && inRawGmv === 0) ||
              (prevRawGmv >= 100 &&
                inRawGmv <= prevRawGmv * 0.4 &&
                inRawOrders <= Math.floor(prevRawOrders * 0.5))));

        let priorGmv = prev.priorSessionsGmvYuan || 0;
        let priorOrders = prev.priorSessionsOrderNum || 0;
        let priorExposure = prev.priorSessionsExposure || 0;
        let priorClick = prev.priorSessionsClick || 0;
        let priorCreate = prev.priorSessionsCreate || 0;
        let priorPay = prev.priorSessionsPay || 0;
        let sessionCount = prev.sessionCount || 1;

        if (isSessionReset) {
          mkdirSync(dirname(historyFp), { recursive: true });
          appendFileSync(
            historyFp,
            `${JSON.stringify({
              archivedAt: Date.now(),
              reason: 'session_reset',
              sessionIndex: sessionCount,
              record: prev,
            })}\n`,
            'utf8',
          );
          priorGmv = Number((priorGmv + prevRawGmv).toFixed(2));
          priorOrders += prevRawOrders;
          priorExposure += prevRawExposure;
          priorClick += prevRawClick;
          priorCreate += prevRawCreate;
          priorPay += prevRawPay;
          sessionCount += 1;
        }

        const hasPrior =
          sessionCount > 1 ||
          priorGmv > 0 ||
          priorOrders > 0 ||
          priorExposure > 0 ||
          priorClick > 0 ||
          priorCreate > 0 ||
          priorPay > 0;

        const merged: CloudLiveProductRecord = {
          ...item,
          payOrderGmvYuan: Number((priorGmv + inRawGmv).toFixed(2)),
          payOrderNum: priorOrders + inRawOrders,
          exposureUcnt:
            inRawExposure !== undefined || priorExposure > 0
              ? priorExposure + (inRawExposure || 0)
              : prev.exposureUcnt,
          clickUcnt:
            inRawClick !== undefined || priorClick > 0
              ? priorClick + (inRawClick || 0)
              : prev.clickUcnt,
          createUcnt:
            inRawCreate !== undefined || priorCreate > 0
              ? priorCreate + (inRawCreate || 0)
              : prev.createUcnt,
          payUcnt:
            inRawPay !== undefined || priorPay > 0
              ? priorPay + (inRawPay || 0)
              : prev.payUcnt,
          ...(hasPrior
            ? {
                priorSessionsGmvYuan: priorGmv,
                priorSessionsOrderNum: priorOrders,
                priorSessionsExposure: priorExposure,
                priorSessionsClick: priorClick,
                priorSessionsCreate: priorCreate,
                priorSessionsPay: priorPay,
              }
            : {}),
          currentSessionRawGmvYuan: inRawGmv,
          currentSessionRawOrderNum: inRawOrders,
          ...(inRawExposure !== undefined ? { currentSessionRawExposure: inRawExposure } : {}),
          ...(inRawClick !== undefined ? { currentSessionRawClick: inRawClick } : {}),
          ...(inRawCreate !== undefined ? { currentSessionRawCreate: inRawCreate } : {}),
          ...(inRawPay !== undefined ? { currentSessionRawPay: inRawPay } : {}),
          sessionCount,
        };

        if (!isSessionReset && (inRawOrders > prevRawOrders || inRawGmv > prevRawGmv + 0.01)) {
          mkdirSync(dirname(historyFp), { recursive: true });
          appendFileSync(
            historyFp,
            `${JSON.stringify({
              archivedAt: Date.now(),
              reason: 'order_delta',
              sessionIndex: sessionCount,
              deltaOrders: Math.max(0, inRawOrders - prevRawOrders),
              deltaGmvYuan: Number(Math.max(0, inRawGmv - prevRawGmv).toFixed(2)),
              record: merged,
            })}\n`,
            'utf8',
          );
        }

        byKey.set(key, merged);
        upsertedCount += 1;
      }

      const next = [...byKey.values()].sort(
        (a, b) => a.linkIndex - b.linkIndex || b.syncedAt - a.syncedAt,
      );
      totalForDate = next.length;
      writeJsonAtomic(fp, next);
    }
    return { upsertedCount, totalForDate };
  }

  listLiveProductDates(): string[] {
    const dates = new Set<string>([formatDateKey()]);
    for (const name of readdirSync(this.liveProductsDir)) {
      const m = name.match(/^live-products-(\d{4}-\d{2}-\d{2})\.json$/);
      if (m) dates.add(m[1]);
    }
    return [...dates].sort((a, b) => b.localeCompare(a));
  }

  queryLiveProducts(
    options: { date?: string; storeId?: string; storeName?: string; roomId?: string } = {},
  ): CloudLiveProductRecord[] {
    const date = options.date && isValidDateKey(options.date) ? options.date : formatDateKey();
    const list = readJsonOrNull<CloudLiveProductRecord[]>(this.liveProductsFilePath(date)) || [];
    return list
      .filter((item) => {
        if (
          options.storeId &&
          item.storeId !== options.storeId &&
          !(options.storeName && item.storeName === options.storeName)
        ) {
          return false;
        }
        if (options.roomId && item.roomId !== options.roomId) return false;
        return true;
      })
      .sort((a, b) => a.linkIndex - b.linkIndex);
  }

  // --- Live Control Cumulative Metrics Timeline Storage (Append-Only JSONL + Legacy JSON Compat) ---
  private readLiveMetricsForDate(date: string): CloudLiveMetricsRecord[] {
    const byId = new Map<string, CloudLiveMetricsRecord>();
    const legacyFp = this.liveMetricsLegacyFilePath(date);
    if (existsSync(legacyFp)) {
      const legacy = readJsonOrNull<CloudLiveMetricsRecord[]>(legacyFp);
      if (Array.isArray(legacy)) {
        for (const rec of legacy) {
          if (!rec || typeof rec.timestamp !== 'number') continue;
          const key = rec.id || `${rec.timestamp}::${rec.storeId || ''}::${rec.roomId || ''}`;
          byId.set(key, rec);
        }
      }
    }

    const jsonlFp = this.liveMetricsJsonlFilePath(date);
    if (existsSync(jsonlFp)) {
      try {
        const lines = readFileSync(jsonlFp, 'utf8').split(/\r?\n/);
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const rec = JSON.parse(line) as CloudLiveMetricsRecord;
            if (!rec || typeof rec.timestamp !== 'number') continue;
            const key = rec.id || `${rec.timestamp}::${rec.storeId || ''}::${rec.roomId || ''}`;
            byId.set(key, rec);
          } catch {
            // ignore malformed line
          }
        }
      } catch {
        // ignore unreadable date file
      }
    }
    return [...byId.values()].sort((a, b) => a.timestamp - b.timestamp);
  }

  appendLiveMetricsSnapshot(record: CloudLiveMetricsRecord): {
    accepted: boolean;
    record: CloudLiveMetricsRecord;
  } {
    const date = isValidDateKey(record.date)
      ? record.date
      : formatDateKey(record.timestamp || Date.now());
    const scopeKey = (item: CloudLiveMetricsRecord) =>
      `${item.storeId || ''}::${item.roomId || ''}`;

    if (!this.liveMetricsLoadedDates.has(date)) {
      const existing = this.readLiveMetricsForDate(date);
      for (const item of existing) {
        this.lastLiveMetricByDateScope.set(`${date}::${scopeKey(item)}`, item);
      }
      this.liveMetricsLoadedDates.add(date);
      this.evictOldDateCaches(7);
    }

    const cacheKey = `${date}::${scopeKey(record)}`;
    const prev = this.lastLiveMetricByDateScope.get(cacheKey);
    let clean: CloudLiveMetricsRecord = { ...record, date };

    // Infer delta if board GMV increased since prev cumulative snapshot and no explicit product delta was attached
    if (
      prev &&
      !clean.deltaOrders &&
      !clean.deltaGmvYuan &&
      clean.granularity === 'cumulative' &&
      prev.granularity === 'cumulative' &&
      clean.cumulativeGmvYuan > prev.cumulativeGmvYuan + 1
    ) {
      clean = {
        ...clean,
        deltaGmvYuan: Number((clean.cumulativeGmvYuan - prev.cumulativeGmvYuan).toFixed(2)),
      };
    }

    const hasOrderChange = Boolean((clean.deltaOrders || 0) > 0 || (clean.deltaGmvYuan || 0) > 0.01);
    const hasLiveBoardChange = Boolean(
      prev &&
        (Math.abs((clean.cumulativeGmvYuan || 0) - (prev.cumulativeGmvYuan || 0)) > 0.01 ||
          clean.onlineUserCount !== prev.onlineUserCount ||
          Math.abs((clean.watchPayRatePct || 0) - (prev.watchPayRatePct || 0)) > 0.005 ||
          Math.abs((clean.uvValueYuan || 0) - (prev.uvValueYuan || 0)) > 0.01 ||
          clean.newFansCount !== prev.newFansCount ||
          Math.abs((clean.productTotalGmvYuan || 0) - (prev.productTotalGmvYuan || 0)) > 0.01 ||
          (clean.productTotalOrders || 0) !== (prev.productTotalOrders || 0) ||
          (clean.explainingLinkNo || '') !== (prev.explainingLinkNo || '')),
    );
    const sameQuarterBucket =
      Boolean(prev) &&
      Math.floor(clean.timestamp / 900_000) === Math.floor((prev?.timestamp || 0) / 900_000);
    const jsonlFp = this.liveMetricsJsonlFilePath(date);
    mkdirSync(dirname(jsonlFp), { recursive: true });

    if (
      prev &&
      !hasOrderChange &&
      sameQuarterBucket &&
      clean.timestamp - prev.timestamp < 15_000 &&
      !hasLiveBoardChange
    ) {
      const updated: CloudLiveMetricsRecord = {
        ...clean,
        id: prev.id,
      };
      this.lastLiveMetricByDateScope.set(cacheKey, updated);
      appendFileSync(jsonlFp, `${JSON.stringify(updated)}\n`, 'utf8');
      return { accepted: false, record: updated };
    }

    this.lastLiveMetricByDateScope.set(cacheKey, clean);
    appendFileSync(jsonlFp, `${JSON.stringify(clean)}\n`, 'utf8');
    return { accepted: true, record: clean };
  }

  listLiveMetricsDates(): string[] {
    const dates = new Set<string>([formatDateKey()]);
    for (const name of readdirSync(this.liveMetricsDir)) {
      const m = name.match(/^live-metrics-(\d{4}-\d{2}-\d{2})\.(?:jsonl|json)$/);
      if (m) dates.add(m[1]);
    }
    return [...dates].sort((a, b) => b.localeCompare(a));
  }

  queryLiveMetrics(
    options: { date?: string; storeId?: string; roomId?: string } = {},
  ): CloudLiveMetricsRecord[] {
    const date = options.date && isValidDateKey(options.date) ? options.date : formatDateKey();
    const list = this.readLiveMetricsForDate(date);
    return list
      .filter((item) => {
        if (options.storeId && item.storeId !== options.storeId) return false;
        if (options.roomId && item.roomId !== options.roomId) return false;
        return true;
      })
      .sort((a, b) => a.timestamp - b.timestamp);
  }

  // --- Permanent Storage Summary & Full Archive ZIP ---
  private walkBackupFiles(
    dir: string,
    out: Array<{ fullPath: string; relPath: string; size: number }>,
  ): void {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'secret.key' || entry.name.includes('.tmp-')) continue;
      const fullPath = resolve(dir, entry.name);
      if (entry.isDirectory()) {
        this.walkBackupFiles(fullPath, out);
      } else if (entry.isFile()) {
        out.push({
          fullPath,
          relPath: relative(this.dataDir, fullPath).replace(/\\/g, '/'),
          size: statSync(fullPath).size,
        });
      }
    }
  }

  private collectDateMatches(dir: string, pattern: RegExp): string[] {
    if (!existsSync(dir)) return [];
    const dates = new Set<string>();
    for (const name of readdirSync(dir)) {
      const m = name.match(pattern);
      if (m) dates.add(m[1]);
    }
    return [...dates].sort((a, b) => b.localeCompare(a));
  }

  getStorageSummary(): CloudStorageSummary {
    const files: Array<{ fullPath: string; relPath: string; size: number }> = [];
    this.walkBackupFiles(this.dataDir, files);
    const totalBytes = files.reduce((sum, f) => sum + f.size, 0);

    const topicsDates = this.collectDateMatches(
      this.topicsDir,
      /^topics-(\d{4}-\d{2}-\d{2})\.jsonl$/,
    );
    const eventsDates = this.collectDateMatches(
      this.eventsDir,
      /^events-(\d{4}-\d{2}-\d{2})\.jsonl$/,
    );
    const liveProductsDates = this.collectDateMatches(
      this.liveProductsDir,
      /^live-products-(\d{4}-\d{2}-\d{2})\.json$/,
    );
    const liveProductHistoryDates = this.collectDateMatches(
      this.liveProductsDir,
      /^live-products-history-(\d{4}-\d{2}-\d{2})\.jsonl$/,
    );
    const liveMetricsDates = this.collectDateMatches(
      this.liveMetricsDir,
      /^live-metrics-(\d{4}-\d{2}-\d{2})\.(?:jsonl|json)$/,
    );

    return {
      dataDir: this.dataDir,
      generatedAt: Date.now(),
      totalFiles: files.length,
      totalBytes,
      topicsDays: topicsDates.length,
      topicsDates,
      eventsDays: eventsDates.length,
      eventsDates,
      liveProductsDays: liveProductsDates.length,
      liveProductsDates,
      liveProductHistoryDays: liveProductHistoryDates.length,
      liveMetricsDays: liveMetricsDates.length,
      liveMetricsDates,
      aiAnalysesCount: this.aiAnalyses.length,
      usersCount: this.users.length,
      configVersion: this.teamConfig.configVersion,
    };
  }

  buildDataBackupZip(): {
    buffer: Buffer;
    filename: string;
    fileCount: number;
    totalBytes: number;
  } {
    const files: Array<{ fullPath: string; relPath: string; size: number }> = [];
    this.walkBackupFiles(this.dataDir, files);
    files.sort((a, b) => a.relPath.localeCompare(b.relPath));

    const summary = this.getStorageSummary();
    const readme = [
      '敬杰振林抖音直播中控辅助助手 · 服务器全量数据备份归档',
      `导出时间: ${new Date(summary.generatedAt).toLocaleString('zh-CN')}`,
      `服务端版本: v${APP_SEMVER}`,
      `数据目录: ${summary.dataDir}`,
      `归档文件数: ${summary.totalFiles} 个（总大小 ${summary.totalBytes} 字节）`,
      `弹幕问答归档天数: ${summary.topicsDays} 天`,
      `中控操作考核天数: ${summary.eventsDays} 天`,
      `直播商品成交天数: ${summary.liveProductsDays} 天（多场次历史档案 ${summary.liveProductHistoryDays} 天）`,
      `运营大屏指标天数: ${summary.liveMetricsDays} 天`,
      `AI 话术分析记录: ${summary.aiAnalysesCount} 条`,
      `账号数量: ${summary.usersCount} 个 · 当前团队配置版本: v${summary.configVersion}`,
      '',
      '安全说明: 本备份包已自动排除 secret.key（JWT 签名密钥）及 *.tmp-* 临时文件。',
      '恢复方法: 将本压缩包内的 cloud-data/ 目录解压覆盖至服务器数据目录（保留原 secret.key 或由服务重建）后重启云端服务即可。',
      '',
    ].join('\n');

    const entries: ZipEntryInput[] = [
      { path: 'BACKUP_README.txt', data: readme },
      ...files.map((f) => ({
        path: `cloud-data/${f.relPath}`,
        data: readFileSync(f.fullPath),
      })),
    ];

    const buffer = createZip(entries);
    return {
      buffer,
      filename: `siyuandou-cloud-data-${formatDateKey()}.zip`,
      fileCount: files.length,
      totalBytes: summary.totalBytes,
    };
  }

  appendStoreAiMemory(
    target: { storeId?: string; storeName?: string },
    memory: AiMemoryItem,
    updatedBy: string,
  ): {
    ok: boolean;
    storeId: string;
    storeName: string;
    configVersion: number;
    memoryCount: number;
    error?: string;
  } {
    const baseState = normalizeStateBundle(this.teamConfig.state);
    const stores = baseState.stores || [];
    const targetStore =
      (target.storeId ? stores.find((s) => s.id === target.storeId) : undefined) ||
      (target.storeName ? stores.find((s) => s.name === target.storeName) : undefined) ||
      stores.find((s) => s.id === baseState.activeStoreId) ||
      stores[0];

    if (!targetStore) {
      return {
        ok: false,
        storeId: '',
        storeName: '',
        configVersion: this.teamConfig.configVersion,
        memoryCount: 0,
        error: '未找到目标店铺配置',
      };
    }

    const existing = targetStore.llmOverride?.aiMemories || [];
    const normQ = memory.question.trim().toLowerCase();
    const dedupedExisting = existing.filter((m) => m.question.trim().toLowerCase() !== normQ);
    const nextMemories = sanitizeAiMemories([memory, ...dedupedExisting]);
    const nextStores = stores.map((s) =>
      s.id === targetStore.id
        ? {
            ...s,
            llmOverride: {
              ...s.llmOverride,
              aiMemories: nextMemories,
            },
          }
        : s,
    );
    const nextState: AssistantStateBundle = normalizeStateBundle({
      ...baseState,
      stores: nextStores,
      ...(baseState.activeStoreId === targetStore.id
        ? {
            llmConfig: {
              ...baseState.llmConfig,
              aiMemories: nextMemories,
            },
          }
        : {}),
    });

    this.teamConfig = {
      ...this.teamConfig,
      configVersion: this.teamConfig.configVersion + 1,
      updatedAt: Date.now(),
      updatedBy,
      state: nextState,
    };
    this.saveTeamConfig();

    return {
      ok: true,
      storeId: targetStore.id,
      storeName: targetStore.name,
      configVersion: this.teamConfig.configVersion,
      memoryCount: nextMemories.length,
    };
  }

  getWarmupFilterContext(): WarmupFilterContext {
    return {
      warmupNicknames: collectAllWarmupAccountNicknames(this.teamConfig.state),
      warmupTexts: collectAllStoreWarmupTexts(this.teamConfig.state),
    };
  }

  registerWarmupAccountNickname(
    nickname: string,
    updatedBy: string,
  ): { ok: boolean; added: boolean; nicknames: string[]; configVersion: number } {
    const clean = normalizeWarmupNickname(nickname);
    if (!isLikelyUnmaskedNickname(clean)) {
      return {
        ok: false,
        added: false,
        nicknames: collectAllWarmupAccountNicknames(this.teamConfig.state),
        configVersion: this.teamConfig.configVersion,
      };
    }
    const currentAll = collectAllWarmupAccountNicknames(this.teamConfig.state);
    if (currentAll.some((n) => n.toLowerCase() === clean.toLowerCase())) {
      return {
        ok: true,
        added: false,
        nicknames: currentAll,
        configVersion: this.teamConfig.configVersion,
      };
    }
    const res = this.updateWarmupAccountNicknames([clean, ...currentAll], updatedBy);
    return { ok: true, added: true, nicknames: res.nicknames, configVersion: res.configVersion };
  }

  updateWarmupAccountNicknames(
    nicknames: string[],
    updatedBy: string,
  ): { ok: boolean; nicknames: string[]; configVersion: number } {
    const sanitized = sanitizeWarmupAccountNicknames(nicknames);
    const baseState = normalizeStateBundle(this.teamConfig.state);
    const nextState = normalizeStateBundle({
      ...baseState,
      filterConfig: {
        ...baseState.filterConfig,
        hideWarmupAccount: true,
        warmupAccountNicknames: sanitized,
      },
      stores: (baseState.stores || []).map((store) => ({
        ...store,
        filterConfig: {
          ...store.filterConfig,
          hideWarmupAccount: true,
          warmupAccountNicknames: sanitized,
        },
      })),
    });

    this.teamConfig = {
      ...this.teamConfig,
      configVersion: this.teamConfig.configVersion + 1,
      updatedAt: Date.now(),
      updatedBy: updatedBy || 'system',
      state: nextState,
    };
    this.saveTeamConfig();
    return {
      ok: true,
      nicknames: sanitized,
      configVersion: this.teamConfig.configVersion,
    };
  }

  private backfillWarmupAccountNicknamesFromHistory(): void {
    const dates = this.listTopicDates().slice(0, 7);
    if (dates.length === 0) return;
    const warmupCtx = this.getWarmupFilterContext();
    const existingSet = new Set(
      (warmupCtx.warmupNicknames || []).map((n) => normalizeWarmupNickname(n).toLowerCase()),
    );
    const discovered: string[] = [];
    for (const d of dates) {
      const dayRecords = this.queryTopicRecords({ date: d });
      for (const rec of dayRecords) {
        if (rec.isSystem || rec.isAnchor) continue;
        if (!isLikelyUnmaskedNickname(rec.author)) continue;
        const nick = normalizeWarmupNickname(rec.author);
        if (!nick || existingSet.has(nick.toLowerCase())) continue;
        const matched =
          Boolean(rec.isWarmupAccount) ||
          rec.messageKind === 'warmup_account' ||
          Boolean(detectWarmupAccountNicknameFromMessage(rec, warmupCtx.warmupTexts));
        if (matched) {
          existingSet.add(nick.toLowerCase());
          discovered.push(nick);
        }
      }
    }
    if (discovered.length > 0) {
      this.updateWarmupAccountNicknames(
        [...discovered, ...(warmupCtx.warmupNicknames || [])],
        'system-history-scan',
      );
      console.log(
        `[cloud-server] 已从近期历史弹幕自动识别己方暖场小号: ${discovered.join('、')}`,
      );
    }
  }

  private loadOrInitDailyDigestConfig(): void {
    const loaded = readJsonOrNull<Partial<DailyDigestConfig>>(this.dailyDigestConfigPath);
    this.dailyDigestConfig = normalizeDailyDigestConfig(loaded);
    if (!loaded) {
      writeJsonAtomic(this.dailyDigestConfigPath, this.dailyDigestConfig);
    }
  }

  private loadDailyDigests(): void {
    const loaded = readJsonOrNull<DailyDigestReport[]>(this.dailyDigestsPath);
    if (Array.isArray(loaded)) {
      this.dailyDigests = loaded
        .filter((item) => item && typeof item.date === 'string' && Array.isArray(item.stores))
        .sort((a, b) => b.date.localeCompare(a.date))
        .slice(0, 60);
    } else {
      this.dailyDigests = [];
    }
  }

  private saveDailyDigests(): void {
    writeJsonAtomic(this.dailyDigestsPath, this.dailyDigests.slice(0, 60));
  }

  getDailyDigestConfig(): DailyDigestConfig {
    return { ...this.dailyDigestConfig };
  }

  updateDailyDigestConfig(
    patch: Partial<DailyDigestConfig>,
    updatedBy: string,
  ): DailyDigestConfig {
    this.dailyDigestConfig = normalizeDailyDigestConfig({
      ...this.dailyDigestConfig,
      ...patch,
      updatedAt: Date.now(),
      updatedBy: updatedBy || 'admin',
    });
    writeJsonAtomic(this.dailyDigestConfigPath, this.dailyDigestConfig);
    return { ...this.dailyDigestConfig };
  }

  listDailyDigests(): DailyDigestReport[] {
    return this.dailyDigests.map((d) => JSON.parse(JSON.stringify(d)) as DailyDigestReport);
  }

  getDailyDigest(date: string): DailyDigestReport | null {
    const found = this.dailyDigests.find((d) => d.date === date);
    return found ? (JSON.parse(JSON.stringify(found)) as DailyDigestReport) : null;
  }

  getPendingDigestCounts(): { totalPendingWarmups: number; totalPendingFaqs: number } {
    const recent = this.dailyDigests.slice(0, 7);
    let totalPendingWarmups = 0;
    let totalPendingFaqs = 0;
    for (const d of recent) {
      totalPendingWarmups += d.pendingWarmupCount || 0;
      totalPendingFaqs += d.pendingFaqCount || 0;
    }
    return { totalPendingWarmups, totalPendingFaqs };
  }

  generateDailyDigest(
    date: string,
    generatedBy: string,
    trigger: 'auto' | 'manual' = 'manual',
  ): DailyDigestReport {
    const safeDate = isValidDateKey(date) ? date : formatDateKey();
    const topics = this.queryTopicRecords({ date: safeDate });
    const metricsSnapshots = this.queryLiveMetrics({ date: safeDate });
    const liveProducts = this.queryLiveProducts({ date: safeDate });
    const events = this.queryEvents({ date: safeDate });
    const existingReport = this.getDailyDigest(safeDate);
    const report = buildDailyDigestReport({
      date: safeDate,
      topics,
      metricsSnapshots,
      liveProducts,
      events,
      teamState: this.getTeamRawState().state,
      config: this.dailyDigestConfig,
      existingReport,
      generatedBy,
      trigger,
    });
    this.dailyDigests = [
      report,
      ...this.dailyDigests.filter((d) => d.date !== safeDate),
    ]
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 60);
    this.saveDailyDigests();
    return JSON.parse(JSON.stringify(report)) as DailyDigestReport;
  }

  applyDailyDigestDecisions(
    params: {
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
    },
    updatedBy: string,
  ): {
    ok: boolean;
    digest?: DailyDigestReport;
    addedWarmupCount: number;
    addedFaqCount: number;
    disabledWarmupCount: number;
    skippedDuplicateCount: number;
    configVersion: number;
    error?: string;
  } {
    const digestIdx = this.dailyDigests.findIndex((d) => d.date === params.date);
    if (digestIdx === -1) {
      return {
        ok: false,
        addedWarmupCount: 0,
        addedFaqCount: 0,
        disabledWarmupCount: 0,
        skippedDuplicateCount: 0,
        configVersion: this.teamConfig.configVersion,
        error: `未找到 ${params.date} 的每日复盘记录`,
      };
    }
    const digest = JSON.parse(JSON.stringify(this.dailyDigests[digestIdx])) as DailyDigestReport;
    const storeDigest = digest.stores.find((s) => s.storeId === params.storeId);
    if (!storeDigest) {
      return {
        ok: false,
        addedWarmupCount: 0,
        addedFaqCount: 0,
        disabledWarmupCount: 0,
        skippedDuplicateCount: 0,
        configVersion: this.teamConfig.configVersion,
        error: '未找到对应店铺的每日复盘记录',
      };
    }

    const baseState = normalizeStateBundle(this.teamConfig.state);
    const originalActiveStoreId = baseState.activeStoreId;
    const targetStore =
      params.storeId !== '__unassigned__'
        ? baseState.stores.find((s) => s.id === params.storeId)
        : baseState.stores.find((s) => s.id === originalActiveStoreId) || baseState.stores[0];

    let working =
      targetStore && originalActiveStoreId !== targetStore.id
        ? applyStoreToState(baseState, targetStore.id)
        : (JSON.parse(JSON.stringify(baseState)) as AssistantStateBundle);

    const now = Date.now();
    let addedWarmupCount = 0;
    let addedFaqCount = 0;
    let disabledWarmupCount = 0;
    let skippedDuplicateCount = 0;

    for (const act of params.warmupActions || []) {
      const cand = storeDigest.warmupCandidates.find((c) => c.id === act.id);
      if (!cand) continue;
      if (act.action === 'dismiss') {
        cand.status = 'dismissed';
        cand.decidedAt = now;
        cand.decidedBy = updatedBy;
        continue;
      }
      const finalText = String(act.text ?? cand.text).trim();
      const finalCat = String(act.category ?? cand.category).trim() || '高频暖场';
      if (!finalText) continue;
      if (hasSimilarWarmup(working.warmups, finalText)) {
        skippedDuplicateCount += 1;
      } else {
        const item = createWarmupFromQuestion(finalText, [finalCat], finalCat);
        working = { ...working, warmups: [item, ...working.warmups] };
        addedWarmupCount += 1;
      }
      cand.text = finalText;
      cand.category = finalCat;
      cand.alreadyInLibrary = true;
      cand.status = 'accepted';
      cand.decidedAt = now;
      cand.decidedBy = updatedBy;
    }

    const existingFaqKeys = new Set(
      working.faqs.map((f) => normalizeWarmupTextKey(f.question)).filter(Boolean),
    );
    for (const act of params.faqActions || []) {
      const cand = storeDigest.faqCandidates.find((c) => c.id === act.id);
      if (!cand) continue;
      if (act.action === 'dismiss') {
        cand.status = 'dismissed';
        cand.decidedAt = now;
        cand.decidedBy = updatedBy;
        continue;
      }
      const finalQ = String(act.question ?? cand.question).trim();
      const finalA = String(act.answer ?? cand.suggestedAnswer ?? '').trim();
      const finalCat = String(act.category ?? cand.category).trim() || '买家高频咨询';
      const finalKw =
        Array.isArray(act.keywords) && act.keywords.length > 0
          ? act.keywords.map((k) => String(k).trim()).filter(Boolean)
          : cand.keywords;
      if (!finalQ || !finalA) continue;
      const qKey = normalizeWarmupTextKey(finalQ);
      if (existingFaqKeys.has(qKey)) {
        skippedDuplicateCount += 1;
      } else {
        const faqItem: FaqItem = {
          id: generateId('faq'),
          category: finalCat,
          question: finalQ,
          keywords: finalKw.length > 0 ? finalKw : [finalCat],
          answer: finalA,
          enabled: true,
        };
        working = { ...working, faqs: [faqItem, ...working.faqs] };
        existingFaqKeys.add(qKey);
        addedFaqCount += 1;
      }
      cand.question = finalQ;
      cand.category = finalCat;
      cand.suggestedAnswer = finalA;
      cand.keywords = finalKw;
      cand.status = 'accepted';
      cand.decidedAt = now;
      cand.decidedBy = updatedBy;
    }

    const disableIdSet = new Set(
      (params.disableWarmupIds || []).map((id) => String(id || '').trim()).filter(Boolean),
    );
    if (disableIdSet.size > 0) {
      working = {
        ...working,
        warmups: working.warmups.map((w) => {
          if (disableIdSet.has(w.id) && w.enabled !== false) {
            disabledWarmupCount += 1;
            return { ...w, enabled: false };
          }
          return w;
        }),
      };
      for (const eff of storeDigest.warmupEffectiveness || []) {
        if (eff.inLibraryWarmupId && disableIdSet.has(eff.inLibraryWarmupId)) {
          eff.enabledInLibrary = false;
        }
      }
    }

    if (addedWarmupCount > 0 || addedFaqCount > 0 || disabledWarmupCount > 0) {
      if (originalActiveStoreId && working.activeStoreId !== originalActiveStoreId) {
        working = applyStoreToState(working, originalActiveStoreId);
      }
      this.updateTeamRawState({ state: working }, updatedBy);
    }

    digest.pendingWarmupCount = digest.stores.reduce(
      (sum, s) => sum + s.warmupCandidates.filter((w) => w.status === 'pending').length,
      0,
    );
    digest.pendingFaqCount = digest.stores.reduce(
      (sum, s) => sum + s.faqCandidates.filter((f) => f.status === 'pending').length,
      0,
    );
    digest.lowImpactWarmupCount = digest.stores.reduce(
      (sum, s) =>
        sum +
        (s.warmupEffectiveness || []).filter(
          (w) => w.verdict === 'low_impact' && w.enabledInLibrary !== false,
        ).length,
      0,
    );
    this.dailyDigests[digestIdx] = digest;
    this.saveDailyDigests();

    return {
      ok: true,
      digest: JSON.parse(JSON.stringify(digest)) as DailyDigestReport,
      addedWarmupCount,
      addedFaqCount,
      disabledWarmupCount,
      skippedDuplicateCount,
      configVersion: this.teamConfig.configVersion,
    };
  }

  quickFillStoreProduct(
    params: {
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
    },
    updatedBy: string,
  ): {
    ok: boolean;
    product?: ProductItem;
    created?: boolean;
    configVersion: number;
    digest?: DailyDigestReport;
    error?: string;
  } {
    const cleanLinkNo = String(params.linkNo || '').trim();
    if (!cleanLinkNo) {
      return { ok: false, configVersion: this.teamConfig.configVersion, error: '缺少链接编号' };
    }
    const baseState = normalizeStateBundle(this.teamConfig.state);
    const originalActiveStoreId = baseState.activeStoreId;
    const targetStore =
      params.storeId !== '__unassigned__'
        ? baseState.stores.find((s) => s.id === params.storeId)
        : baseState.stores.find((s) => s.id === originalActiveStoreId) || baseState.stores[0];
    if (!targetStore) {
      return { ok: false, configVersion: this.teamConfig.configVersion, error: '目标店铺不存在' };
    }

    let working =
      originalActiveStoreId !== targetStore.id
        ? applyStoreToState(baseState, targetStore.id)
        : (JSON.parse(JSON.stringify(baseState)) as AssistantStateBundle);

    const linkNumMatch = cleanLinkNo.match(/(\d+)/);
    const targetNum = linkNumMatch ? Number(linkNumMatch[1]) : null;
    const nextProducts = [...working.products];
    const existingIdx = nextProducts.findIndex((p) => {
      if (params.douyinProductId && p.douyinProductId && p.douyinProductId.trim() === params.douyinProductId.trim()) {
        return true;
      }
      const pm = String(p.linkNo || '').match(/(\d+)/);
      return targetNum !== null && pm !== null && Number(pm[1]) === targetNum;
    });

    const mergeField = (incoming?: string, existing?: string) => {
      const clean = String(incoming ?? '').trim();
      return clean || String(existing ?? '').trim();
    };

    const existing = existingIdx >= 0 ? nextProducts[existingIdx] : undefined;
    const dimensions = mergeField(params.dimensions, existing?.dimensions);
    const material = mergeField(params.material, existing?.material);
    const colors = mergeField(params.colors, existing?.colors);
    const installationInfo = mergeField(params.installationInfo, existing?.installationInfo);
    const courier = mergeField(params.courier, existing?.courier);
    const shipFrom = mergeField(params.shipFrom, existing?.shipFrom);
    const shipTime = mergeField(params.shipTime, existing?.shipTime);
    const freeShipping = mergeField(params.freeShipping, existing?.freeShipping);
    const afterSales = mergeField(params.afterSales, existing?.afterSales);
    const priceInfo = mergeField(params.priceInfo, existing?.priceInfo);
    const sellingPoints = mergeField(params.sellingPoints, existing?.sellingPoints);
    const productType = mergeField(params.productType, existing?.productType);
    const name = mergeField(params.name, existing?.name) || `${cleanLinkNo}商品`;

    const synthesizedSpecs = [dimensions, material, colors].filter(Boolean).join('；');
    const synthesizedShipping = [shipFrom, courier, shipTime, freeShipping].filter(Boolean).join('；');

    const savedProd: ProductItem = {
      ...(existing || {
        id: generateId('prod'),
        linkNo: cleanLinkNo,
        name,
        specs: '',
        priceInfo: '',
        shippingInfo: '',
        sellingPoints: '',
        enabled: true,
      }),
      linkNo: existing?.linkNo || cleanLinkNo,
      name,
      douyinProductId: mergeField(params.douyinProductId, existing?.douyinProductId) || undefined,
      thumbnailUrl: mergeField(params.thumbnailUrl, existing?.thumbnailUrl) || undefined,
      productType: productType || undefined,
      dimensions: dimensions || undefined,
      material: material || undefined,
      colors: colors || undefined,
      installationInfo: installationInfo || undefined,
      courier: courier || undefined,
      shipFrom: shipFrom || undefined,
      shipTime: shipTime || undefined,
      freeShipping: freeShipping || undefined,
      afterSales: afterSales || undefined,
      priceInfo,
      sellingPoints,
      specs: synthesizedSpecs || existing?.specs || '',
      shippingInfo: synthesizedShipping || existing?.shippingInfo || '',
      enabled: true,
    };

    if (existingIdx >= 0) {
      nextProducts[existingIdx] = savedProd;
    } else {
      nextProducts.push(savedProd);
    }
    nextProducts.sort((a, b) => {
      const na = Number(a.linkNo.match(/(\d+)/)?.[1] || 999);
      const nb = Number(b.linkNo.match(/(\d+)/)?.[1] || 999);
      return na - nb;
    });
    working = { ...working, products: nextProducts };
    if (originalActiveStoreId && working.activeStoreId !== originalActiveStoreId) {
      working = applyStoreToState(working, originalActiveStoreId);
    }
    this.updateTeamRawState({ state: working }, updatedBy);

    let refreshedDigest: DailyDigestReport | undefined;
    if (params.date && this.getDailyDigest(params.date)) {
      refreshedDigest = this.generateDailyDigest(params.date, updatedBy, 'manual');
    }

    return {
      ok: true,
      product: savedProd,
      created: existingIdx < 0,
      configVersion: this.teamConfig.configVersion,
      digest: refreshedDigest,
    };
  }

  applyAudioSuggestionsToStore(
    params: {
      analysis: AudioScriptAnalysisResult;
      storeId?: string;
      faqIndexes?: number[];
      shortcutIndexes?: number[];
    },
    updatedBy: string,
  ): {
    ok: boolean;
    targetStoreId?: string;
    targetStoreName?: string;
    addedFaqs: FaqItem[];
    addedShortcuts: QuickScriptItem[];
    skippedBlockedCount: number;
    skippedDuplicateCount: number;
    configVersion: number;
    error?: string;
  } {
    const baseState = normalizeStateBundle(this.teamConfig.state);
    const originalActiveStoreId = baseState.activeStoreId;
    const requestedStoreId = params.storeId?.trim();
    const targetStore = requestedStoreId
      ? baseState.stores.find((s) => s.id === requestedStoreId)
      : baseState.stores.find((s) => s.id === params.analysis.targetStoreId) ||
        baseState.stores.find((s) => s.id === originalActiveStoreId) ||
        baseState.stores[0];

    if (!targetStore) {
      return {
        ok: false,
        addedFaqs: [],
        addedShortcuts: [],
        skippedBlockedCount: 0,
        skippedDuplicateCount: 0,
        configVersion: this.teamConfig.configVersion,
        error: '目标店铺不存在',
      };
    }

    let working =
      originalActiveStoreId !== targetStore.id
        ? applyStoreToState(baseState, targetStore.id)
        : (JSON.parse(JSON.stringify(baseState)) as AssistantStateBundle);

    const forbiddenPhrases = normalizeForbiddenPhrases([
      ...(working.llmConfig.forbiddenPhrases || []),
      ...(targetStore.llmOverride?.forbiddenPhrases || []),
    ]);

    const selectIndices = (total: number, explicit?: number[]): number[] => {
      const source = explicit === undefined ? Array.from({ length: total }, (_, i) => i) : explicit;
      const seen = new Set<number>();
      const out: number[] = [];
      for (const raw of source) {
        const idx = Number(raw);
        if (!Number.isInteger(idx) || idx < 0 || idx >= total || seen.has(idx)) continue;
        seen.add(idx);
        out.push(idx);
      }
      return out;
    };

    const existingFaqKeys = new Set(
      working.faqs.map((f) => normalizeWarmupTextKey(f.question)).filter(Boolean),
    );
    const existingScriptTitleKeys = new Set(
      working.scripts.map((s) => normalizeWarmupTextKey(s.title)).filter(Boolean),
    );
    const existingScriptContentKeys = new Set(
      working.scripts.map((s) => normalizeWarmupTextKey(s.content)).filter(Boolean),
    );

    const addedFaqs: FaqItem[] = [];
    const addedShortcuts: QuickScriptItem[] = [];
    const nextFaqs = [...working.faqs];
    const nextScripts = [...working.scripts];
    let skippedBlockedCount = 0;
    let skippedDuplicateCount = 0;

    for (const idx of selectIndices(params.analysis.suggestedFaqs.length, params.faqIndexes)) {
      const cand = params.analysis.suggestedFaqs[idx];
      if (!cand) continue;
      const question = String(cand.question || '').trim();
      const answer = String(cand.answer || '').trim();
      const category = String(cand.category || '').trim() || '直播话术库';
      const keywords = Array.isArray(cand.keywords)
        ? cand.keywords.map((k) => String(k).trim()).filter(Boolean)
        : [];
      if (!question || !answer) continue;

      const guard = filterRepliesByForbiddenPhrases([answer], forbiddenPhrases);
      if (guard.blocked.length > 0) {
        skippedBlockedCount += 1;
        continue;
      }

      const qKey = normalizeWarmupTextKey(question);
      if (qKey && existingFaqKeys.has(qKey)) {
        skippedDuplicateCount += 1;
        continue;
      }

      const faqItem: FaqItem = {
        id: generateId('faq'),
        category,
        question,
        keywords: keywords.length > 0 ? keywords : [category],
        answer,
        enabled: true,
      };
      nextFaqs.unshift(faqItem);
      addedFaqs.push(faqItem);
      if (qKey) existingFaqKeys.add(qKey);
    }

    for (const idx of selectIndices(
      params.analysis.suggestedShortcuts.length,
      params.shortcutIndexes,
    )) {
      const cand = params.analysis.suggestedShortcuts[idx];
      if (!cand) continue;
      const title = String(cand.title || '').trim();
      const content = String(cand.content || '').trim();
      const category = String(cand.category || '').trim() || '直播话术';
      if (!title || !content) continue;

      const guard = filterRepliesByForbiddenPhrases([content], forbiddenPhrases);
      if (guard.blocked.length > 0) {
        skippedBlockedCount += 1;
        continue;
      }

      const titleKey = normalizeWarmupTextKey(title);
      const contentKey = normalizeWarmupTextKey(content);
      if (
        (titleKey && existingScriptTitleKeys.has(titleKey)) ||
        (contentKey && existingScriptContentKeys.has(contentKey))
      ) {
        skippedDuplicateCount += 1;
        continue;
      }

      const scriptItem: QuickScriptItem = {
        id: generateId('script'),
        category,
        title,
        content,
        enabled: true,
      };
      nextScripts.unshift(scriptItem);
      addedShortcuts.push(scriptItem);
      if (titleKey) existingScriptTitleKeys.add(titleKey);
      if (contentKey) existingScriptContentKeys.add(contentKey);
    }

    if (addedFaqs.length > 0 || addedShortcuts.length > 0) {
      working = {
        ...working,
        faqs: nextFaqs,
        scripts: nextScripts,
      };
      if (originalActiveStoreId && working.activeStoreId !== originalActiveStoreId) {
        working = applyStoreToState(working, originalActiveStoreId);
      }
      this.updateTeamRawState({ state: working }, updatedBy);
    }

    return {
      ok: true,
      targetStoreId: targetStore.id,
      targetStoreName: targetStore.name,
      addedFaqs,
      addedShortcuts,
      skippedBlockedCount,
      skippedDuplicateCount,
      configVersion: this.teamConfig.configVersion,
    };
  }
}
