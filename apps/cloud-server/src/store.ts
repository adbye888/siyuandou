import { randomBytes } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  ALL_BUNDLE_SECTION_KEYS,
  applyConfigBundleImport,
  applyStoreToState,
  createDefaultKpiTargets,
  createDefaultStateBundle,
  exportConfigBundle,
  formatDateKey,
  generateId,
  normalizeAdminPermissions,
  normalizeStateBundle,
  type AdminPermissions,
  type AssistantStateBundle,
  type CloudAiAnalysisResult,
  type CloudExtensionPackage,
  type CloudInspectPolicy,
  type CloudLiveMetricsRecord,
  type CloudLiveProductRecord,
  type CloudTopicRecord,
  type CloudTeamConfig,
  type CloudUserOverride,
  type CloudUserPublic,
  type CloudUserRole,
  type ConfigBundleImportMode,
  type ConfigBundleImportSummary,
  type ConfigBundlePackage,
  type ConfigBundleSectionKey,
  type ExtensionBuildRecord,
  type ExtensionLatestInfo,
  type KpiTargetsConfig,
  type OperatorActionEvent,
} from '@douyin-assistant/shared';
import { hashPassword } from './auth.js';

export const SUPER_ADMIN_ID = 'user_admin';

export interface CloudUserRecord extends CloudUserPublic {
  passwordHash: string;
}

interface StoredExtensionPackage extends CloudExtensionPackage {
  activationKey: string;
}

interface StoredTeamConfig {
  configVersion: number;
  updatedAt: number;
  updatedBy: string;
  notice?: string;
  state: AssistantStateBundle;
  kpiTargets: KpiTargetsConfig;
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
  private eventIdsByDate = new Map<string, Set<string>>();
  private extensionPackages: StoredExtensionPackage[] = [];
  private extensionBuilds: ExtensionBuildRecord[] = [];
  private aiAnalyses: CloudAiAnalysisResult[] = [];
  private inspectPolicy: CloudInspectPolicy = {
    douyinOnly: true,
    updatedAt: Date.now(),
    updatedBy: 'system',
  };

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
    this.loadOverrides();
    this.loadExtensionPackages();
    this.loadExtensionBuilds();
    this.loadAiAnalyses();
    this.loadOrInitInspectPolicy();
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

  private liveMetricsFilePath(date: string): string {
    const safe = isValidDateKey(date) ? date : formatDateKey();
    return resolve(this.liveMetricsDir, `live-metrics-${safe}.json`);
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
      },
    ];
    writeJsonAtomic(this.usersPath, this.users);
  }

  private loadOrInitTeamConfig(): void {
    const loaded = readJsonOrNull<StoredTeamConfig>(this.teamConfigPath);
    if (loaded && loaded.state) {
      this.teamConfig = {
        configVersion: typeof loaded.configVersion === 'number' ? loaded.configVersion : 1,
        updatedAt: loaded.updatedAt || Date.now(),
        updatedBy: loaded.updatedBy || 'system',
        notice: loaded.notice,
        state: normalizeStateBundle(loaded.state),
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
      enabled: input.enabled ?? true,
      boundStoreId: input.boundStoreId,
      notes: input.notes?.trim() || '',
      mustChangePassword: false,
      createdAt: Date.now(),
      passwordHash: hashPassword(input.password),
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
      enabled?: boolean;
      boundStoreId?: string;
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
    const next: CloudUserRecord = {
      ...current,
      ...(patch.displayName !== undefined ? { displayName: patch.displayName.trim() || current.displayName } : {}),
      role: nextRole,
      adminPermissions: nextAdminPerms,
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.boundStoreId !== undefined ? { boundStoreId: patch.boundStoreId } : {}),
      ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
      ...(patch.mustChangePassword !== undefined ? { mustChangePassword: patch.mustChangePassword } : {}),
      ...(patch.password && patch.password.trim().length >= 4
        ? { passwordHash: hashPassword(patch.password.trim()), mustChangePassword: false }
        : {}),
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
    this.saveUsers();
    this.saveOverrides();
    return { ok: true };
  }

  // --- Team Config & Remote Overrides ---
  getTeamRawState(): {
    configVersion: number;
    updatedAt: number;
    updatedBy: string;
    notice?: string;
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
    },
    updatedBy: string,
  ): StoredTeamConfig {
    const nextState = patch.state
      ? normalizeStateBundle({
          ...this.teamConfig.state,
          ...patch.state,
          llmConfig: { ...this.teamConfig.state.llmConfig, ...(patch.state.llmConfig || {}) },
          filterConfig: {
            ...this.teamConfig.state.filterConfig,
            ...(patch.state.filterConfig || {}),
          },
          idleWarmupConfig: {
            ...this.teamConfig.state.idleWarmupConfig,
            ...(patch.state.idleWarmupConfig || {}),
          },
          streamKeepaliveConfig: {
            ...this.teamConfig.state.streamKeepaliveConfig,
            ...(patch.state.streamKeepaliveConfig || {}),
          },
        })
      : this.teamConfig.state;

    const nextKpiTargets: KpiTargetsConfig = {
      ...this.teamConfig.kpiTargets,
      ...(patch.kpiTargets || nextState.kpiTargets || {}),
    };
    nextState.kpiTargets = nextKpiTargets;

    this.teamConfig = {
      configVersion: this.teamConfig.configVersion + 1,
      updatedAt: Date.now(),
      updatedBy,
      notice: patch.notice !== undefined ? patch.notice : this.teamConfig.notice,
      state: nextState,
      kpiTargets: nextKpiTargets,
    };
    this.saveTeamConfig();
    return this.teamConfig;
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

    applied.nextState.kpiTargets = nextKpiTargets;
    this.teamConfig = {
      configVersion: this.teamConfig.configVersion + 1,
      updatedAt: Date.now(),
      updatedBy: options.updatedBy,
      notice: options.notice ?? this.teamConfig.notice,
      state: applied.nextState,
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
      forceRoleMode?: CloudUserOverride['forceRoleMode'];
      assignedStoreId?: string;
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
    const next: CloudUserOverride = {
      userId,
      updatedAt: Date.now(),
      updatedBy,
      overrideVersion: (prev?.overrideVersion || 0) + 1,
      forceRoleMode: patch.forceRoleMode !== undefined ? patch.forceRoleMode : prev?.forceRoleMode,
      assignedStoreId:
        patch.assignedStoreId !== undefined ? patch.assignedStoreId : prev?.assignedStoreId,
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
    options: { sections?: ConfigBundleSectionKey[]; includeApiKeys?: boolean } = {},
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
    if (assignedStoreId && effectiveState.stores.some((s) => s.id === assignedStoreId)) {
      effectiveState = applyStoreToState(effectiveState, assignedStoreId);
    }

    if (override?.bundlePatch) {
      effectiveState = applyConfigBundleImport(effectiveState, override.bundlePatch, {
        mode: 'merge',
        preserveLocalApiKeys: false,
      }).nextState;
    }

    const bundle = exportConfigBundle(effectiveState, {
      sections:
        options.sections && options.sections.length > 0 ? options.sections : ALL_BUNDLE_SECTION_KEYS,
      includeApiKeys: options.includeApiKeys !== false,
      exportedBy: override?.updatedBy || this.teamConfig.updatedBy,
    });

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
  ): { ok: true; package: CloudExtensionPackage; activationKey: string } | { ok: false; error: string } {
    const user = this.findUserById(input.userId);
    if (!user) return { ok: false, error: '目标员工账号不存在' };
    if (user.id === SUPER_ADMIN_ID) {
      return { ok: false, error: '超级管理员账号不能生成预登录插件包' };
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
    this.aiAnalyses = [result, ...this.aiAnalyses.filter((item) => item.id !== result.id)].slice(
      0,
      40,
    );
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
      const existing = readJsonOrNull<CloudLiveProductRecord[]>(fp) || [];
      const byKey = new Map<string, CloudLiveProductRecord>();
      for (const cur of existing) {
        if (!cur?.productId) continue;
        byKey.set(`${cur.storeId || cur.roomId}::${cur.productId}`, cur);
      }
      for (const item of items) {
        const key = `${item.storeId || item.roomId}::${item.productId}`;
        byKey.set(key, item);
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

  // --- Live Control Cumulative Metrics Timeline Storage ---
  appendLiveMetricsSnapshot(record: CloudLiveMetricsRecord): {
    accepted: boolean;
    record: CloudLiveMetricsRecord;
  } {
    const date = isValidDateKey(record.date)
      ? record.date
      : formatDateKey(record.timestamp || Date.now());
    const fp = this.liveMetricsFilePath(date);
    const list = readJsonOrNull<CloudLiveMetricsRecord[]>(fp) || [];
    const scopeKey = (item: CloudLiveMetricsRecord) =>
      `${item.storeId || ''}::${item.roomId || ''}`;
    const targetScope = scopeKey(record);

    let lastIdx = -1;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (scopeKey(list[i]) === targetScope) {
        lastIdx = i;
        break;
      }
    }

    const prev = lastIdx >= 0 ? list[lastIdx] : undefined;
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
    if (prev && !hasOrderChange && clean.timestamp - prev.timestamp < 40_000) {
      list[lastIdx] = {
        ...clean,
        id: prev.id,
      };
      writeJsonAtomic(fp, list);
      return { accepted: false, record: list[lastIdx] };
    }

    list.push(clean);
    if (list.length > 4000) {
      list.splice(0, list.length - 4000);
    }
    writeJsonAtomic(fp, list);
    return { accepted: true, record: clean };
  }

  listLiveMetricsDates(): string[] {
    const dates = new Set<string>([formatDateKey()]);
    for (const name of readdirSync(this.liveMetricsDir)) {
      const m = name.match(/^live-metrics-(\d{4}-\d{2}-\d{2})\.json$/);
      if (m) dates.add(m[1]);
    }
    return [...dates].sort((a, b) => b.localeCompare(a));
  }

  queryLiveMetrics(
    options: { date?: string; storeId?: string; roomId?: string } = {},
  ): CloudLiveMetricsRecord[] {
    const date = options.date && isValidDateKey(options.date) ? options.date : formatDateKey();
    const list = readJsonOrNull<CloudLiveMetricsRecord[]>(this.liveMetricsFilePath(date)) || [];
    return list
      .filter((item) => {
        if (options.storeId && item.storeId !== options.storeId) return false;
        if (options.roomId && item.roomId !== options.roomId) return false;
        return true;
      })
      .sort((a, b) => a.timestamp - b.timestamp);
  }
}
