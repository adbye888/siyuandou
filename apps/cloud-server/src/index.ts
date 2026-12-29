import { lookup } from 'node:dns/promises';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  ALL_BUNDLE_SECTION_KEYS,
  APP_FULL_TITLE,
  APP_SEMVER,
  aggregateTopicInsights,
  analyzeLiveProducts,
  applyStoreToState,
  buildDailyDigestWebhookPayload,
  buildLiveTimelineAnalytics,
  classifyTopicMessage,
  computeOperatorKpi,
  convertLiveProductToKnowledgeItem,
  dedupeTopicRecords,
  detectWarmupAccountNicknameFromMessage,
  exportConfigBundle,
  exportCloudTopicsToCsv,
  exportOperatorEventsToCsv,
  exportOperatorKpiToCsv,
  filterTopicRecordsBySender,
  formatDateKey,
  generateId,
  inferStoreAnchorRecords,
  isActiveOperatorAction,
  isDouyinInspectUrl,
  isLikelyUnmaskedNickname,
  isWarmupAccountMessage,
  matchStoreForRoom,
  normalizeAdminPermissions,
  normalizeBuyerTags,
  normalizeLiveAutomationConfig,
  normalizeText,
  normalizeWarmupNickname,
  parseConfigBundle,
  type AdminPermissions,
  type AiAnalysisScope,
  type AiMemoryItem,
  type AssistantStateBundle,
  type AudioScriptAnalysisJob,
  type CloudAiAnalysisJob,
  type CloudExtensionPackage,
  type CloudLiveMetricsRecord,
  type CloudLiveProductRecord,
  type CloudOnlineOperator,
  type CloudTopicRecord,
  type CloudUserOverride,
  type CloudUserPublic,
  type CloudUserRole,
  type CloudWsClientMessage,
  type CloudWsServerMessage,
  type ConfigBundleImportMode,
  type ConfigBundlePackage,
  type ConfigBundleSectionKey,
  type DailyDigestConfig,
  type DailyDigestReport,
  type DailyDigestWebhookType,
  type ExtensionLatestInfo,
  type ExtensionPreconfig,
  type ExtensionUpdateInfo,
  type KpiTargetsConfig,
  type LiveConsoleMetricsSnapshot,
  type LiveConsoleProductItem,
  type LiveDataPanelDefaults,
  type LiveMetricsGranularity,
  type LlmBenchmarkMode,
  type OperatorActionEvent,
  type OperatorInspectMode,
  type OperatorInspectResult,
  type RemoteNoticeDisplayMode,
  type UserFeaturePermissions,
} from '@douyin-assistant/shared';
import { analyzeScriptsWithLlm } from './ai-analysis.js';
import { AsrPoolManager, type AsrExecutorFn } from './asr-pool.js';
import { handleAudioAndAsrRoutes } from './audio-routes.js';
import { AudioSessionsStore } from './audio-sessions-store.js';
import { signToken, verifyPassword, verifyToken, type CloudTokenClaims } from './auth.js';
import { generateBuyerJourneyScripts } from './buyer-journey.js';
import {
  readDeployStatus,
  triggerWebhookDeploy,
  verifyDeployWebhookSecret,
} from './deploy.js';
import {
  buildPreconfiguredExtensionZip,
  computeExtensionBuildId,
  getExtensionDistBuiltAt,
} from './extension-package.js';
import { benchmarkLlmChannels } from './llm-benchmark.js';
import type { executeCloudChatCompletion } from './llm-executor.js';
import {
  DEFAULT_PRODUCT_FIELD_QUICK_TAGS,
  isProductQuickTagFieldKey,
  type ProductQuickTagFieldKey,
} from './product-quick-tags.js';
import { CloudDataStore, SUPER_ADMIN_ID, toPublicUser } from './store.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../../..');

const MIME_MAP: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function setCors(req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin;
  res.setHeader('Access-Control-Allow-Origin', origin || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

class PayloadTooLargeError extends Error {
  readonly status = 413;
  constructor(limitBytes: number) {
    super(`请求体过大（限制 ${Math.round(limitBytes / (1024 * 1024))}MB）`);
    this.name = 'PayloadTooLargeError';
  }
}

async function readRawBody(req: IncomingMessage, limitBytes = 10 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > limitBytes) {
      throw new PayloadTooLargeError(limitBytes);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody<T>(req: IncomingMessage, limitBytes = 10 * 1024 * 1024): Promise<T> {
  const text = (await readRawBody(req, limitBytes)).toString('utf8').trim();
  if (!text) return {} as T;
  return JSON.parse(text) as T;
}

function extractBearerToken(req: IncomingMessage, urlToken?: string | null): string {
  const auth = req.headers.authorization || '';
  if (auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  return (urlToken || '').trim();
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true; // multicast / reserved / broadcast
  return false;
}

function parseIpv6Groups(ip: string): number[] | null {
  const clean = ip.split('%')[0].trim().toLowerCase();
  let normalized = clean;
  const lastColon = normalized.lastIndexOf(':');
  if (lastColon !== -1 && normalized.slice(lastColon + 1).includes('.')) {
    const v4Part = normalized.slice(lastColon + 1);
    const octets = v4Part.split('.').map((p) => Number(p));
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return null;
    }
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }
  const halves = normalized.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (missing < 0 || (halves.length === 1 && left.length !== 8)) return null;
  const full = [...left, ...Array.from({ length: missing }, () => '0'), ...right];
  if (full.length !== 8) return null;
  const nums: number[] = [];
  for (const part of full) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    nums.push(parseInt(part, 16));
  }
  return nums;
}

function isPrivateOrReservedIp(rawIp: string): boolean {
  const clean = rawIp.replace(/^\[|\]$/g, '').split('%')[0].trim().toLowerCase();
  const ver = isIP(clean);
  if (ver === 4) return isPrivateOrReservedIpv4(clean);
  if (ver === 6) {
    const groups = parseIpv6Groups(clean);
    if (!groups) return true;
    const isZero = groups.every((g) => g === 0);
    if (isZero) return true; // ::
    const isLoopback = groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1;
    if (isLoopback) return true; // ::1
    const isV4Mapped =
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0xffff;
    if (isV4Mapped) {
      const v4 = `${(groups[6] >> 8) & 0xff}.${groups[6] & 0xff}.${(groups[7] >> 8) & 0xff}.${groups[7] & 0xff}`;
      return isPrivateOrReservedIpv4(v4);
    }
    if ((groups[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((groups[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((groups[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    return false;
  }
  return true;
}

function clipEventText(value: unknown, maxLen = 500): string | undefined {
  if (typeof value !== 'string') return undefined;
  return value.length > maxLen ? value.slice(0, maxLen) : value;
}

export interface CloudServerOptions {
  host?: string;
  port?: number;
  dataDir?: string;
  adminDistDir?: string;
  extensionDistDir?: string;
  jwtSecret?: string;
  adminPassword?: string;
  publicServerUrl?: string;
  deployWebhookSecret?: string;
  deployBranch?: string;
  deployRestartCommand?: string;
  asrExecutor?: AsrExecutorFn;
  audioChatExecutor?: typeof executeCloudChatCompletion;
  buyerJourneyChatExecutor?: typeof executeCloudChatCompletion;
  webhookFetcher?: (url: string, init: RequestInit) => Promise<Response>;
  dnsLookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
}

interface ConnectedOperatorClient {
  socket: WebSocket;
  userId: string;
  username: string;
  displayName: string;
  online: CloudOnlineOperator;
  detectedQianchuanAavid?: string;
  detectedQianchuanRoomId?: string;
  lastAutoPushAt?: number;
}

export function createCloudServer(options: CloudServerOptions = {}) {
  const host = options.host || process.env.HOST || '0.0.0.0';
  const port = options.port ?? Number(process.env.PORT || 3900);
  const dataDir = options.dataDir || process.env.CLOUD_DATA_DIR || resolve(REPO_ROOT, 'cloud-data');
  const adminDistDir =
    options.adminDistDir ||
    process.env.CLOUD_ADMIN_DIST_DIR ||
    resolve(REPO_ROOT, 'apps/cloud-admin/dist');
  const extensionDistDir =
    options.extensionDistDir ||
    process.env.EXTENSION_DIST_DIR ||
    resolve(REPO_ROOT, 'apps/extension/dist');
  const publicServerUrl =
    (options.publicServerUrl || process.env.PUBLIC_SERVER_URL || '').trim().replace(/\/+$/, '');
  const deployWebhookSecret =
    options.deployWebhookSecret ?? process.env.DEPLOY_WEBHOOK_SECRET ?? '';
  const deployBranch = options.deployBranch || process.env.DEPLOY_BRANCH || 'main';
  const deployRestartCommand =
    options.deployRestartCommand || process.env.DEPLOY_RESTART_CMD || '';

  const store = new CloudDataStore(dataDir, {
    jwtSecret: options.jwtSecret,
    adminPassword: options.adminPassword,
  });
  const asrPool = new AsrPoolManager(
    dataDir,
    store.jwtSecret,
    options.asrExecutor ? { executor: options.asrExecutor } : undefined,
  );
  const audioSessionsStore = new AudioSessionsStore(dataDir);
  const audioAnalysisJobs = new Map<string, AudioScriptAnalysisJob>();
  const inFlightAudioChunks = new Map<
    string,
    Promise<{ status: number; body: Record<string, unknown> }>
  >();
  const startedAt = Date.now();

  const resolvePublicServerUrl = (req: IncomingMessage): string => {
    if (publicServerUrl) return publicServerUrl;
    const forwardedProto = req.headers['x-forwarded-proto'];
    const protoRaw = Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto;
    const proto = (protoRaw || '').split(',')[0].trim() || 'http';
    const forwardedHost = req.headers['x-forwarded-host'];
    const hostRaw = Array.isArray(forwardedHost) ? forwardedHost[0] : forwardedHost;
    const requestHost = hostRaw || req.headers.host || `127.0.0.1:${port}`;
    return `${proto}://${requestHost}`.replace(/\/+$/, '');
  };

  const getLatestExtensionInfo = (): ExtensionLatestInfo | undefined => {
    try {
      if (!existsSync(resolve(extensionDistDir, 'manifest.json'))) return undefined;
      const buildId = computeExtensionBuildId(extensionDistDir);
      const builtAt = getExtensionDistBuiltAt(extensionDistDir);
      return store.recordExtensionBuild({
        buildId,
        appVersion: APP_SEMVER,
        builtAt,
      });
    } catch {
      return undefined;
    }
  };

  const sendExtensionPackageZip = (
    req: IncomingMessage,
    res: ServerResponse,
    pkg: NonNullable<ReturnType<CloudDataStore['findExtensionPackageById']>>,
  ): void => {
    const serverUrl = resolvePublicServerUrl(req);
    const latestExtension = getLatestExtensionInfo();
    const packageSections: ConfigBundleSectionKey[] =
      pkg.sections && pkg.sections.length > 0 ? pkg.sections : ALL_BUNDLE_SECTION_KEYS;
    const includesLiveAutomation =
      packageSections.includes('liveAutomation') || packageSections.includes('stores');
    const effectiveForPkg = includesLiveAutomation
      ? store.buildEffectiveBundleForUser(pkg.userId, {
          sections: ['liveAutomation', 'stores'],
          includeApiKeys: false,
          ...(pkg.storeId ? { targetStoreId: pkg.storeId } : {}),
        })
      : null;
    const pkgStore =
      pkg.storeId && effectiveForPkg?.bundle.data.stores
        ? effectiveForPkg.bundle.data.stores.find((s) => s.id === pkg.storeId)
        : undefined;
    const embeddedLiveAutomation = effectiveForPkg
      ? normalizeLiveAutomationConfig(
          pkgStore?.liveAutomationConfig ?? effectiveForPkg.bundle.data.liveAutomationConfig,
        )
      : undefined;
    const preconfig: ExtensionPreconfig = {
      format: 'jjzl-extension-preconfig',
      version: 1,
      packageId: pkg.id,
      packageName: pkg.name,
      serverUrl,
      activationKey: pkg.activationKey,
      userId: pkg.userId,
      storeId: pkg.storeId,
      configVersion: pkg.configVersion,
      createdAt: pkg.createdAt,
      ...(embeddedLiveAutomation ? { liveAutomationConfig: embeddedLiveAutomation } : {}),
    };
    const zip = buildPreconfiguredExtensionZip({
      extensionDistDir,
      serverUrl,
      preconfig,
      packageName: pkg.name,
      expiresAt: pkg.expiresAt,
      buildRevision: latestExtension?.revision,
    });
    store.markExtensionPackageDownloaded(pkg.id, {
      appVersion: latestExtension?.appVersion || APP_SEMVER,
      buildId: latestExtension?.buildId,
      buildRevision: latestExtension?.revision,
    });
    const safeFileName = `${pkg.displayName || pkg.username}-预登录插件-v${APP_SEMVER}.zip`.replace(
      /[\\/:*?"<>|]/g,
      '_',
    );
    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Length': String(zip.length),
      'Content-Disposition': `attachment; filename="extension-package.zip"; filename*=UTF-8''${encodeURIComponent(safeFileName)}`,
      'Cache-Control': 'no-store',
    });
    res.end(zip);
  };

  const queryTopicRecordsForAdmin = (params: URLSearchParams) => {
    const dateParam = params.get('date') || '';
    const startDate = params.get('startDate') || undefined;
    const endDate = params.get('endDate') || undefined;
    const startTimeRaw = Number(params.get('startTime') || 0);
    const endTimeRaw = Number(params.get('endTime') || 0);
    const startTime = Number.isFinite(startTimeRaw) && startTimeRaw > 0 ? startTimeRaw : undefined;
    const endTime = Number.isFinite(endTimeRaw) && endTimeRaw > 0 ? endTimeRaw : undefined;
    const operatorId = params.get('operatorId') || undefined;
    const storeId = params.get('storeId') || undefined;
    const roomId = params.get('roomId') || undefined;
    const dedupe = params.get('dedupe') === '1';
    const senderType = params.get('senderType') || 'all';
    const messageKind = params.get('messageKind') || 'all';
    const keyword = (params.get('keyword') || '').trim().toLowerCase();
    const hasRange = Boolean(startDate || endDate || startTime || endTime);
    const derivedStartDate = startTime ? formatDateKey(startTime) : startDate;
    const derivedEndDate = endTime ? formatDateKey(endTime) : endDate;
    const date = hasRange ? undefined : dateParam || formatDateKey();

    const warmupCtx = store.getWarmupFilterContext();
    let records = inferStoreAnchorRecords(
      store.queryTopicRecords({
        date,
        startDate: hasRange ? derivedStartDate : undefined,
        endDate: hasRange ? derivedEndDate : undefined,
        operatorId,
        storeId,
      }),
      warmupCtx,
    );
    if (roomId) records = records.filter((record) => record.roomId === roomId);
    if (startTime) records = records.filter((record) => record.timestamp >= startTime);
    if (endTime) records = records.filter((record) => record.timestamp <= endTime);
    if (dedupe) records = dedupeTopicRecords(records);
    if (keyword) {
      records = records.filter((record) =>
        [
          record.text,
          record.author,
          record.roomTitle,
          record.storeName,
          record.operatorName,
          record.matchedFaqQuestion,
        ]
          .filter(Boolean)
          .some((value) => String(value).toLowerCase().includes(keyword)),
      );
    }
    const insightsSourceRecords =
      senderType === 'all' && messageKind === 'all'
        ? records
        : filterTopicRecordsBySender(records, senderType).filter(
            (record) => messageKind === 'all' || record.messageKind === messageKind,
          );
    let visibleRecords = filterTopicRecordsBySender(records, senderType);
    if (messageKind !== 'all') {
      visibleRecords = visibleRecords.filter((record) => record.messageKind === messageKind);
    } else if (senderType === 'all') {
      visibleRecords = visibleRecords.filter(
        (record) => !record.isWarmupAccount && record.messageKind !== 'warmup_account',
      );
    }
    return {
      date: date || formatDateKey(),
      dates: store.listTopicDates(),
      records: visibleRecords,
      insightsSourceRecords,
    };
  };

  const aiAnalysisJobs = new Map<string, CloudAiAnalysisJob>();
  const aiAnalysisJobScopes = new Map<string, string>();
  const MAX_AI_ANALYSIS_JOBS = 100;

  const resolveAnalysisRecords = (body: {
    date?: string;
    startDate?: string;
    endDate?: string;
    startTime?: number;
    endTime?: number;
    storeId?: string;
  }) => {
    const startTime =
      typeof body.startTime === 'number' && body.startTime > 0 ? body.startTime : undefined;
    const endTime =
      typeof body.endTime === 'number' && body.endTime > 0 ? body.endTime : undefined;
    const useRange = Boolean(body.startDate || body.endDate || startTime || endTime);
    const warmupCtx = store.getWarmupFilterContext();
    let records = inferStoreAnchorRecords(
      store.queryTopicRecords({
        date: useRange ? undefined : body.date || formatDateKey(),
        startDate: useRange
          ? startTime
            ? formatDateKey(startTime)
            : body.startDate
          : undefined,
        endDate: useRange
          ? endTime
            ? formatDateKey(endTime)
            : body.endDate
          : undefined,
        storeId: body.storeId || undefined,
      }),
      warmupCtx,
    );
    if (startTime) records = records.filter((record) => record.timestamp >= startTime);
    if (endTime) records = records.filter((record) => record.timestamp <= endTime);
    const rawCount = records.length;
    records = records.filter(
      (record) => !record.isWarmupAccount && record.messageKind !== 'warmup_account',
    );
    return {
      records,
      filteredWarmupCount: Math.max(0, rawCount - records.length),
      startDate: useRange
        ? startTime
          ? formatDateKey(startTime)
          : body.startDate
        : body.date || formatDateKey(),
      endDate: useRange
        ? endTime
          ? formatDateKey(endTime)
          : body.endDate
        : body.date || formatDateKey(),
    };
  };

  const operatorClients = new Map<WebSocket, ConnectedOperatorClient>();
  const adminSockets = new Map<WebSocket, string>();
  const pendingInspectRequests = new Map<
    string,
    {
      targetUserId: string;
      resolve: (res: OperatorInspectResult) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  const getOnlineOperators = (): CloudOnlineOperator[] => {
    const now = Date.now();
    // Deduplicate by userId if same user opened multiple tabs (keep freshest heartbeat)
    const byUser = new Map<string, CloudOnlineOperator>();
    for (const c of operatorClients.values()) {
      const idleSeconds = Math.max(
        c.online.idleSeconds,
        Math.round((now - (c.online.lastActionAt || c.online.connectedAt)) / 1000),
      );
      const snapshot: CloudOnlineOperator = { ...c.online, idleSeconds };
      const existing = byUser.get(c.userId);
      if (!existing || snapshot.lastHeartbeatAt > existing.lastHeartbeatAt) {
        byUser.set(c.userId, snapshot);
      }
    }
    return [...byUser.values()].sort(
      (a, b) =>
        a.displayName.localeCompare(b.displayName, 'zh-CN') ||
        a.username.localeCompare(b.username) ||
        a.userId.localeCompare(b.userId),
    );
  };

  const broadcastToAdmins = (msg: CloudWsServerMessage) => {
    const raw = JSON.stringify(msg);
    for (const sock of adminSockets.keys()) {
      if (sock.readyState === sock.OPEN) {
        sock.send(raw);
      }
    }
  };

  const broadcastOnlineSnapshot = () => {
    broadcastToAdmins({
      type: 'ONLINE_SNAPSHOT',
      payload: getOnlineOperators(),
    });
  };

  const disconnectUserSockets = (userId: string, reason: string): number => {
    let disconnected = 0;
    for (const [sock, client] of [...operatorClients.entries()]) {
      if (client.userId !== userId) continue;
      operatorClients.delete(sock);
      disconnected += 1;
      try {
        sock.close(4003, reason);
      } catch {
        sock.terminate();
      }
    }
    for (const [sock, adminUserId] of [...adminSockets.entries()]) {
      if (adminUserId !== userId) continue;
      adminSockets.delete(sock);
      disconnected += 1;
      try {
        sock.close(4003, reason);
      } catch {
        sock.terminate();
      }
    }
    if (disconnected > 0) {
      broadcastOnlineSnapshot();
    }
    return disconnected;
  };

  const pushConfigToConnectedUsers = (options: {
    targetUserIds?: string[];
    targetStoreId?: string;
    sections?: ConfigBundleSectionKey[];
    mode: ConfigBundleImportMode;
    pushedBy: string;
    notice?: string;
  }): number => {
    const targetSet =
      options.targetUserIds && options.targetUserIds.length > 0
        ? new Set(options.targetUserIds)
        : null;
    const cleanTargetStoreId =
      typeof options.targetStoreId === 'string' ? options.targetStoreId.trim() : '';
    const teamStores = cleanTargetStoreId ? store.getTeamRawState().state.stores : [];
    const targetStore = cleanTargetStoreId
      ? teamStores.find((s) => s.id === cleanTargetStoreId)
      : undefined;
    const targetStoreNorm = targetStore ? normalizeText(targetStore.name) : '';
    let pushedSockets = 0;

    for (const client of operatorClients.values()) {
      if (targetSet && !targetSet.has(client.userId)) continue;
      if (client.socket.readyState !== client.socket.OPEN) continue;
      const user = store.findUserById(client.userId);
      if (!user || !user.enabled) continue;

      if (cleanTargetStoreId) {
        const override = store.getUserOverride(client.userId);
        const userBoundStoreId = override?.assignedStoreId || user.boundStoreId;
        if (userBoundStoreId && userBoundStoreId !== cleanTargetStoreId) {
          continue;
        }
        if (!userBoundStoreId && targetStoreNorm && client.online.storeName) {
          const onlineStoreNorm = normalizeText(client.online.storeName);
          if (
            onlineStoreNorm &&
            onlineStoreNorm !== targetStoreNorm &&
            teamStores.some(
              (s) => s.id !== cleanTargetStoreId && normalizeText(s.name) === onlineStoreNorm,
            )
          ) {
            continue;
          }
        }
      }

      const effective = store.buildEffectiveBundleForUser(client.userId, {
        sections: options.sections,
        includeApiKeys: true,
        ...(cleanTargetStoreId ? { targetStoreId: cleanTargetStoreId } : {}),
      });

      const msg: CloudWsServerMessage = {
        type: 'REMOTE_CONFIG_PUSH',
        payload: {
          configVersion: effective.configVersion,
          mode: options.mode,
          bundle: effective.bundle,
          forceRoleMode: effective.forceRoleMode,
          assignedStoreId: effective.assignedStoreId,
          kpiTargets: effective.kpiTargets,
          pushedBy: options.pushedBy,
          notice: options.notice,
        },
      };
      client.socket.send(JSON.stringify(msg));
      pushedSockets += 1;
    }
    if (pushedSockets > 0 && options.sections?.includes('liveAutomation')) {
      const teamState = store.getTeamRawState().state;
      const activeCfg = normalizeLiveAutomationConfig(teamState.liveAutomationConfig);
      console.log(
        `[cloud-server] liveAutomation 下发完成: mode=${options.mode} clients=${pushedSockets} groups=${activeCfg.commentGroups.length} carousel=${activeCfg.explainCarousel.selectedIndices.length} aavid=${activeCfg.dataPanel.qianchuanAavid ? 'set' : 'none'} luckyBagMax=${activeCfg.autoLuckyBag.maxConcurrent}`,
      );
    }
    return pushedSockets;
  };

  const pushUserPermissionsToConnectedUser = (user: CloudUserPublic): number => {
    const frame = JSON.stringify({
      type: 'USER_PERMISSIONS_UPDATED',
      payload: { user },
    } satisfies CloudWsServerMessage);
    let pushedSockets = 0;
    for (const client of operatorClients.values()) {
      if (client.userId !== user.id) continue;
      if (client.socket.readyState === client.socket.OPEN) {
        client.socket.send(frame);
        pushedSockets += 1;
      }
    }
    return pushedSockets;
  };

  const validatePublicWebhookUrl = async (
    rawUrl: string,
  ): Promise<{ ok: true; url: string } | { ok: false; error: string }> => {
    const trimmed = String(rawUrl || '').trim();
    if (!trimmed) {
      return { ok: false, error: '请填写以 https:// 开头的公网飞书 / 企业微信 / 钉钉机器人 Webhook 地址' };
    }
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return { ok: false, error: 'Webhook 地址格式无效，仅允许合法的 https:// 公网地址' };
    }
    if (parsed.protocol !== 'https:') {
      return { ok: false, error: '出于安全限制，Webhook 地址必须使用 https:// 协议' };
    }
    const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (
      !host ||
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    ) {
      return { ok: false, error: '不允许向本机或内网域名推送 Webhook' };
    }
    if (isIP(host) !== 0) {
      if (isPrivateOrReservedIp(host)) {
        return { ok: false, error: '不允许向私网、回环或保留 IP 地址推送 Webhook' };
      }
      return { ok: true, url: parsed.toString() };
    }
    try {
      const resolved = options.dnsLookup
        ? await options.dnsLookup(host)
        : await lookup(host, { all: true });
      if (!Array.isArray(resolved) || resolved.length === 0) {
        return { ok: false, error: 'Webhook 域名解析失败，未返回有效 IP 地址' };
      }
      for (const entry of resolved) {
        if (!entry?.address || isPrivateOrReservedIp(entry.address)) {
          return { ok: false, error: 'Webhook 域名解析到内网或保留 IP，已拦截（SSRF 防护）' };
        }
      }
    } catch {
      return { ok: false, error: 'Webhook 域名 DNS 解析失败，请确认公网域名可访问' };
    }
    return { ok: true, url: parsed.toString() };
  };

  const sendDailyDigestWebhook = async (
    report: DailyDigestReport,
    config: DailyDigestConfig,
    persistStatus = true,
  ): Promise<{
    ok: boolean;
    platform: DailyDigestWebhookType;
    status: number;
    validationError?: boolean;
    error?: string;
  }> => {
    const checked = await validatePublicWebhookUrl(config.notifyWebhookUrl || '');
    if (!checked.ok) {
      return {
        ok: false,
        platform: config.notifyWebhookType || 'auto',
        status: 400,
        validationError: true,
        error: checked.error,
      };
    }
    const url = checked.url;
    const { platform, body: webhookBody } = buildDailyDigestWebhookPayload(report, config);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    const fetcher = options.webhookFetcher || fetch;
    try {
      const resp = await fetcher(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(webhookBody),
        redirect: 'error',
        signal: controller.signal,
      });
      const rawText = await resp.text().catch(() => '');
      let appError = '';
      if (rawText) {
        try {
          const parsed = JSON.parse(rawText) as Record<string, unknown>;
          const code = parsed.errcode ?? parsed.code ?? parsed.StatusCode;
          if (typeof code === 'number' && code !== 0) {
            appError = String(parsed.errmsg || parsed.msg || parsed.StatusMessage || `错误码 ${code}`);
          }
        } catch {
          // non-JSON response body is fine when HTTP status is 2xx
        }
      }
      const ok = resp.ok && !appError;
      const error = ok ? '' : appError || `HTTP ${resp.status}${rawText ? `: ${rawText.slice(0, 140)}` : ''}`;
      if (persistStatus) {
        store.updateDailyDigestConfig(
          { lastNotifyAt: Date.now(), lastNotifyError: error },
          'webhook_notifier',
        );
      }
      return { ok, platform, status: resp.status, ...(error ? { error } : {}) };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      if (persistStatus) {
        store.updateDailyDigestConfig(
          { lastNotifyAt: Date.now(), lastNotifyError: error },
          'webhook_notifier',
        );
      }
      return { ok: false, platform, status: 0, error };
    } finally {
      clearTimeout(timer);
    }
  };

  const authenticateRequest = (
    req: IncomingMessage,
    res: ServerResponse,
    requireAdmin = false,
    urlToken?: string | null,
  ): { claims: CloudTokenClaims; freshToken?: string } | null => {
    const token = extractBearerToken(req, urlToken);
    if (!token) {
      sendJson(res, 401, { ok: false, error: '未登录或缺少授权令牌' });
      return null;
    }
    const verified = verifyToken(token, store.jwtSecret);
    if (!verified.valid) {
      sendJson(res, 401, { ok: false, error: verified.error });
      return null;
    }
    const user = store.findUserById(verified.claims.sub);
    if (!user || !user.enabled) {
      sendJson(res, 403, { ok: false, error: '账号已被停用或不存在' });
      return null;
    }
    if ((user.tokenVersion ?? 0) !== (verified.claims.tv ?? 0)) {
      sendJson(res, 401, { ok: false, error: '登录凭证已失效，请重新登录' });
      return null;
    }
    if (requireAdmin && user.role !== 'admin') {
      sendJson(res, 403, { ok: false, error: '需要管理员权限才能操作' });
      return null;
    }
    const freshToken = verified.shouldRefresh
      ? signToken(
          {
            sub: user.id,
            username: user.username,
            displayName: user.displayName,
            role: user.role,
            tv: user.tokenVersion ?? 0,
          },
          store.jwtSecret,
        )
      : undefined;

    return {
      claims: {
        ...verified.claims,
        displayName: user.displayName,
        role: user.role,
      },
      freshToken,
    };
  };

  const server = createServer(async (req, res) => {
    setCors(req, res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    const pathname = reqUrl.pathname;

    try {
      // --- Health ---
      if (pathname === '/api/health' && req.method === 'GET') {
        const latestExtension = getLatestExtensionInfo();
        sendJson(res, 200, {
          ok: true,
          service: 'cloud-server',
          appName: `${APP_FULL_TITLE} · 团队云端`,
          version: APP_SEMVER,
          latestExtensionBuildId: latestExtension?.buildId,
          latestExtensionRevision: latestExtension?.revision,
          uptimeSec: Math.round((Date.now() - startedAt) / 1000),
          onlineCount: getOnlineOperators().length,
          userCount: store.listUsers().length,
        });
        return;
      }

      // --- Git Webhook Auto Deploy (Baota / PM2 Git checkout) ---
      if (pathname === '/api/deploy/webhook' && req.method === 'POST') {
        if (!deployWebhookSecret || deployWebhookSecret.trim().length < 12) {
          sendJson(res, 503, {
            ok: false,
            error: '服务端未启用自动部署：请配置 DEPLOY_WEBHOOK_SECRET（至少12位）',
          });
          return;
        }
        const rawBody = await readRawBody(req, 2 * 1024 * 1024);
        if (!verifyDeployWebhookSecret(rawBody, req.headers, deployWebhookSecret)) {
          sendJson(res, 401, { ok: false, error: 'Webhook 密钥或签名校验失败' });
          return;
        }
        const ghEventRaw = req.headers['x-github-event'];
        const ghEvent = (Array.isArray(ghEventRaw) ? ghEventRaw[0] : ghEventRaw || '')
          .trim()
          .toLowerCase();
        if (ghEvent === 'ping') {
          sendJson(res, 200, {
            ok: true,
            pong: true,
            branch: deployBranch,
            message: 'Webhook 连通性校验成功',
          });
          return;
        }
        let payload: { ref?: string; repository?: { full_name?: string } } = {};
        try {
          payload = rawBody.length > 0 ? JSON.parse(rawBody.toString('utf8')) : {};
        } catch {
          sendJson(res, 400, { ok: false, error: 'Webhook 请求体不是合法 JSON' });
          return;
        }
        if (payload.ref && payload.ref !== `refs/heads/${deployBranch}`) {
          sendJson(res, 200, {
            ok: true,
            ignored: true,
            message: `已忽略非 ${deployBranch} 分支推送：${payload.ref}`,
          });
          return;
        }
        const task = triggerWebhookDeploy({
          repoRoot: REPO_ROOT,
          dataDir,
          branch: deployBranch,
          restartCommand: deployRestartCommand || undefined,
        });
        sendJson(res, 202, {
          ok: true,
          accepted: true,
          taskId: task.taskId,
          branch: deployBranch,
          message: '已启动后台自动拉取、构建和重启任务',
        });
        return;
      }

      // --- Auth ---
      if (pathname === '/api/auth/login' && req.method === 'POST') {
        const body = await readJsonBody<{ username?: string; password?: string }>(req);
        const username = (body.username || '').trim();
        const password = body.password || '';
        const user = store.findUserByUsername(username);
        if (!user || !verifyPassword(password, user.passwordHash)) {
          sendJson(res, 401, { ok: false, error: '账号或密码错误' });
          return;
        }
        if (!user.enabled) {
          sendJson(res, 403, { ok: false, error: '该员工账号已停用，请联系管理员启用' });
          return;
        }
        const pub = store.touchLogin(user.id) || toPublicUser(user);
        const token = signToken(
          {
            sub: pub.id,
            username: pub.username,
            displayName: pub.displayName,
            role: pub.role,
            tv: user.tokenVersion ?? 0,
          },
          store.jwtSecret,
        );
        sendJson(res, 200, { ok: true, token, user: pub });
        return;
      }

      if (pathname === '/api/auth/me' && req.method === 'GET') {
        const auth = authenticateRequest(req, res, false);
        if (!auth) return;
        const user = store.findUserById(auth.claims.sub);
        if (!user) {
          sendJson(res, 401, { ok: false, error: '用户不存在' });
          return;
        }
        const pub = store.touchLogin(user.id) || toPublicUser(user);
        sendJson(res, 200, {
          ok: true,
          user: pub,
          ...(auth.freshToken ? { token: auth.freshToken } : {}),
        });
        return;
      }

      if (pathname === '/api/auth/change-password' && req.method === 'POST') {
        const auth = authenticateRequest(req, res, false);
        if (!auth) return;
        const body = await readJsonBody<{ oldPassword?: string; newPassword?: string }>(req);
        const user = store.findUserById(auth.claims.sub);
        if (!user || !verifyPassword(body.oldPassword || '', user.passwordHash)) {
          sendJson(res, 400, { ok: false, error: '原密码不正确' });
          return;
        }
        if (!body.newPassword || body.newPassword.trim().length < 6) {
          sendJson(res, 400, { ok: false, error: '新密码长度至少 6 位' });
          return;
        }
        const updated = store.updateUser(user.id, {
          password: body.newPassword.trim(),
          mustChangePassword: false,
        });
        if (updated.ok) {
          disconnectUserSockets(user.id, 'Password changed');
          const refreshed = store.findUserById(user.id);
          const freshToken = signToken(
            {
              sub: updated.user.id,
              username: updated.user.username,
              displayName: updated.user.displayName,
              role: updated.user.role,
              tv: refreshed?.tokenVersion ?? 0,
            },
            store.jwtSecret,
          );
          sendJson(res, 200, { ...updated, token: freshToken });
          return;
        }
        sendJson(res, 200, updated);
        return;
      }

      // --- Client Endpoints (for Employee Workbench / Extension) ---
      if (pathname === '/api/client/bootstrap' && req.method === 'GET') {
        const auth = authenticateRequest(req, res, false);
        if (!auth) return;
        const user = store.findUserById(auth.claims.sub);
        if (!user) {
          sendJson(res, 401, { ok: false, error: '用户不存在' });
          return;
        }
        const effective = store.buildEffectiveBundleForUser(user.id, {
          sections: ALL_BUNDLE_SECTION_KEYS,
          includeApiKeys: true,
        });
        sendJson(res, 200, {
          ok: true,
          user: toPublicUser(user),
          ...(auth.freshToken ? { token: auth.freshToken } : {}),
          configVersion: effective.configVersion,
          mode: store.getLastPushMode() === 'overwrite' ? 'overwrite' : 'merge',
          bundle: effective.bundle,
          forceRoleMode: effective.forceRoleMode,
          assignedStoreId: effective.assignedStoreId,
          kpiTargets: effective.kpiTargets,
        });
        return;
      }

      if (pathname === '/api/client/activate' && req.method === 'POST') {
        const body = await readJsonBody<{ activationKey?: string }>(req);
        const pkg = store.findExtensionPackageByActivationKey(body.activationKey || '');
        if (!pkg || !pkg.enabled) {
          sendJson(res, 401, { ok: false, error: '插件预登录激活码无效或已被停用' });
          return;
        }
        if (pkg.expiresAt && pkg.expiresAt < Date.now()) {
          sendJson(res, 410, { ok: false, error: '该预登录插件包已过期，请联系管理员重新生成' });
          return;
        }
        const user = store.findUserById(pkg.userId);
        if (!user || !user.enabled) {
          sendJson(res, 403, { ok: false, error: '绑定的员工账号已停用或不存在' });
          return;
        }
        const pub = store.touchLogin(user.id) || toPublicUser(user);
        const token = signToken(
          {
            sub: pub.id,
            username: pub.username,
            displayName: pub.displayName,
            role: pub.role,
            tv: user.tokenVersion ?? 0,
          },
          store.jwtSecret,
        );
        const packageSections: ConfigBundleSectionKey[] =
          pkg.storeId && !pkg.sections.includes('stores')
            ? [...pkg.sections, 'stores']
            : pkg.sections;
        const effective = store.buildEffectiveBundleForUser(user.id, {
          sections: packageSections,
          includeApiKeys: true,
          ...(pkg.storeId ? { targetStoreId: pkg.storeId } : {}),
        });
        store.markExtensionPackageActivated(pkg.id);
        sendJson(res, 200, {
          ok: true,
          token,
          user: pub,
          configVersion: effective.configVersion,
          bundle: effective.bundle,
          forceRoleMode: effective.forceRoleMode,
          assignedStoreId: pkg.storeId || effective.assignedStoreId,
          kpiTargets: effective.kpiTargets,
        });
        return;
      }

      if (pathname === '/api/client/extension-update' && req.method === 'GET') {
        const auth = authenticateRequest(req, res, false);
        if (!auth) return;
        if (!existsSync(resolve(extensionDistDir, 'manifest.json'))) {
          sendJson(res, 503, {
            ok: false,
            error: '服务器尚未构建最新插件产物，请联系管理员执行 pnpm build:ext',
          });
          return;
        }
        const currentBuildId = (reqUrl.searchParams.get('currentBuildId') || 'dev').trim();
        const packageId = (reqUrl.searchParams.get('packageId') || '').trim();
        const now = Date.now();
        let pkg: CloudExtensionPackage | undefined = packageId
          ? store.findExtensionPackageById(packageId)
          : undefined;
        if (packageId) {
          if (!pkg || pkg.userId !== auth.claims.sub) {
            sendJson(res, 403, { ok: false, error: '插件包与当前登录账号不匹配' });
            return;
          }
        } else {
          pkg = store
            .listExtensionPackages()
            .filter(
              (item) =>
                item.userId === auth.claims.sub &&
                item.enabled &&
                (!item.expiresAt || item.expiresAt >= now),
            )
            .sort((a, b) => b.createdAt - a.createdAt)[0];
        }
        const latestBuildId = computeExtensionBuildId(extensionDistDir);
        const token = extractBearerToken(req, reqUrl.searchParams.get('token'));
        const downloadable = Boolean(
          pkg &&
            pkg.enabled &&
            (!pkg.expiresAt || pkg.expiresAt >= now) &&
            token,
        );
        const info: ExtensionUpdateInfo = {
          updateAvailable: currentBuildId !== latestBuildId,
          appVersion: APP_SEMVER,
          latestBuildId,
          currentBuildId,
          packageId: pkg?.id,
          packageName: pkg?.name,
          downloadPath: downloadable
            ? `/api/client/extension-packages/${encodeURIComponent(pkg!.id)}/download?token=${encodeURIComponent(token)}`
            : undefined,
          releaseNotes:
            process.env.EXTENSION_UPDATE_NOTES ||
            (downloadable
              ? '检测到新版插件。下载最新预配置包并解压覆盖原目录后，在浏览器扩展页点击“重新加载”。'
              : `检测到新版插件 v${APP_SEMVER}，请联系管理员在后台「预配置插件包」为您生成并下载最新插件包。`),
          checkedAt: now,
        };
        sendJson(res, 200, { ok: true, update: info });
        return;
      }

      const clientExtensionDownloadMatch = pathname.match(
        /^\/api\/client\/extension-packages\/([^/]+)\/download$/,
      );
      if (clientExtensionDownloadMatch && req.method === 'GET') {
        const urlToken = reqUrl.searchParams.get('token');
        const auth = authenticateRequest(req, res, false, urlToken);
        if (!auth) return;
        const pkg = store.findExtensionPackageById(
          decodeURIComponent(clientExtensionDownloadMatch[1]),
        );
        if (!pkg || pkg.userId !== auth.claims.sub) {
          sendJson(res, 404, { ok: false, error: '插件包不存在或不属于当前账号' });
          return;
        }
        if (!pkg.enabled) {
          sendJson(res, 410, { ok: false, error: '插件包已停用，请联系管理员重新生成' });
          return;
        }
        if (pkg.expiresAt && pkg.expiresAt < Date.now()) {
          sendJson(res, 410, { ok: false, error: '插件包已过期，请联系管理员重新生成' });
          return;
        }
        sendExtensionPackageZip(req, res, pkg);
        return;
      }

      if (pathname === '/api/client/topics' && req.method === 'POST') {
        const auth = authenticateRequest(req, res, false);
        if (!auth) return;
        const user = store.findUserById(auth.claims.sub);
        if (!user) {
          sendJson(res, 401, { ok: false, error: '用户不存在' });
          return;
        }
        const body = await readJsonBody<{
          records?: Partial<CloudTopicRecord>[];
          clientType?: 'extension' | 'workbench';
        }>(req);
        const rawRecords = Array.isArray(body.records) ? body.records.slice(0, 500) : [];
        const effectiveStores = store.buildEffectiveBundleForUser(user.id, {
          sections: ['stores'],
          includeApiKeys: false,
        }).bundle.data.stores || [];
        const fallbackStoreId = user.boundStoreId;
        const warmupCtx = store.getWarmupFilterContext();
        const newlyDiscoveredNicknames = new Set<string>();

        const records: CloudTopicRecord[] = rawRecords
          .filter((r) => r && typeof r.id === 'string' && typeof r.text === 'string')
          .map((raw) => {
            const matched = matchStoreForRoom(effectiveStores, {
              roomId: String(raw.roomId || ''),
              roomTitle: String(raw.roomTitle || ''),
              url: '',
            });
            const titleLower = String(raw.roomTitle || '').trim().toLowerCase();
            const matchedByName = titleLower
              ? effectiveStores.find((s) => s.name && titleLower.includes(s.name.toLowerCase()))
              : undefined;
            const resolvedStore =
              matched?.store ||
              matchedByName ||
              effectiveStores.find((s) => s.id === fallbackStoreId) ||
              undefined;
            const timestamp = Number(raw.timestamp) || Date.now();
            const text = String(raw.text || '').slice(0, 1000);
            const author = String(raw.author || '匿名观众');
            const isQuestion = Boolean(raw.isQuestion);
            const isAnchor = Boolean(raw.isAnchor);
            const isSystem = Boolean(raw.isSystem);
            const isWarmupFlag = Boolean(raw.isWarmupAccount);
            const detectedNick =
              detectWarmupAccountNicknameFromMessage(
                { author, text, isAnchor, isSystem },
                warmupCtx.warmupTexts,
              ) ||
              (isWarmupFlag && !isAnchor && !isSystem && isLikelyUnmaskedNickname(author)
                ? normalizeWarmupNickname(author)
                : null);
            if (detectedNick) {
              newlyDiscoveredNicknames.add(detectedNick);
            }
            const isWarmupAccount =
              !isAnchor &&
              !isSystem &&
              (isWarmupFlag ||
                Boolean(detectedNick) ||
                isWarmupAccountMessage({ author, text, isAnchor, isSystem }, warmupCtx));
            const finalIsQuestion = isAnchor || isSystem || isWarmupAccount ? false : isQuestion;
            const record: CloudTopicRecord = {
              id: String(raw.id),
              date: typeof raw.date === 'string' ? raw.date : formatDateKey(timestamp),
              timestamp,
              roomId: String(raw.roomId || ''),
              roomTitle: String(raw.roomTitle || ''),
              author,
              authorKey:
                typeof raw.authorKey === 'string' && raw.authorKey.trim()
                  ? raw.authorKey.trim().slice(0, 160)
                  : undefined,
              userTags:
                Array.isArray(raw.userTags) && raw.userTags.length > 0
                  ? normalizeBuyerTags(raw.userTags.map(String)).slice(0, 8)
                  : undefined,
              text,
              isQuestion: finalIsQuestion,
              isAnchor,
              isSystem,
              ...(isWarmupAccount ? { isWarmupAccount: true } : {}),
              messageKind: classifyTopicMessage(
                {
                  author,
                  text,
                  isQuestion: finalIsQuestion,
                  isAnchor,
                  isSystem,
                  isWarmupAccount,
                },
                warmupCtx,
              ),
              topics: Array.isArray(raw.topics) ? raw.topics.map(String).slice(0, 12) : [],
              matchedFaqId:
                typeof raw.matchedFaqId === 'string' ? raw.matchedFaqId : undefined,
              matchedFaqQuestion:
                typeof raw.matchedFaqQuestion === 'string'
                  ? raw.matchedFaqQuestion.slice(0, 300)
                  : undefined,
              aiDrafts: Array.isArray(raw.aiDrafts)
                ? raw.aiDrafts.map(String).slice(0, 5)
                : undefined,
              filledText:
                typeof raw.filledText === 'string' ? raw.filledText.slice(0, 1000) : undefined,
              filledAt: typeof raw.filledAt === 'number' ? raw.filledAt : undefined,
              operatorId: user.id,
              operatorName: user.displayName,
              storeId: resolvedStore?.id,
              storeName: resolvedStore?.name || '未绑定店铺',
              clientType: body.clientType === 'extension' ? 'extension' : 'workbench',
            };
            return record;
          });
        const result = store.appendTopicRecords(records);
        let anyNicknameAdded = false;
        for (const nick of newlyDiscoveredNicknames) {
          const reg = store.registerWarmupAccountNickname(nick, user.displayName);
          if (reg.added) anyNicknameAdded = true;
        }
        if (anyNicknameAdded) {
          pushConfigToConnectedUsers({
            sections: ['filterConfig', 'stores'],
            mode: 'merge',
            pushedBy: user.displayName,
            notice: `已自动识别暖场账号「${[...newlyDiscoveredNicknames].join('、')}」并同步过滤规则`,
          });
        }
        sendJson(res, 200, { ok: true, acceptedCount: result.acceptedCount });
        return;
      }

      if (pathname === '/api/client/warmup-account' && req.method === 'POST') {
        const auth = authenticateRequest(req, res, false);
        if (!auth) return;
        const user = store.findUserById(auth.claims.sub);
        if (!user) {
          sendJson(res, 401, { ok: false, error: '用户不存在' });
          return;
        }
        const body = await readJsonBody<{ nickname?: string; sampleText?: string }>(req);
        const reg = store.registerWarmupAccountNickname(
          String(body.nickname || ''),
          user.displayName || user.username,
        );
        if (!reg.ok) {
          sendJson(res, 400, {
            ok: false,
            error: '昵称需为完整的未脱敏暖场账号昵称',
          });
          return;
        }
        let pushedClients = 0;
        if (reg.added) {
          pushedClients = pushConfigToConnectedUsers({
            sections: ['filterConfig', 'stores'],
            mode: 'merge',
            pushedBy: user.displayName || user.username,
            notice: `已自动将暖场账号「${normalizeWarmupNickname(body.nickname)}」同步至过滤名单`,
          });
        }
        sendJson(res, 200, { ...reg, pushedClients });
        return;
      }

      if (pathname === '/api/client/live-products' && req.method === 'GET') {
        const auth = authenticateRequest(req, res, false);
        if (!auth) return;
        const user = store.findUserById(auth.claims.sub);
        if (!user) {
          sendJson(res, 401, { ok: false, error: '用户不存在' });
          return;
        }
        const date = reqUrl.searchParams.get('date') || formatDateKey();
        const storeIdParam = (reqUrl.searchParams.get('storeId') || '').trim();
        const teamState = store.getTeamRawState().state;
        const targetStore =
          (storeIdParam ? teamState.stores.find((s) => s.id === storeIdParam) : undefined) ||
          (user.boundStoreId ? teamState.stores.find((s) => s.id === user.boundStoreId) : undefined);

        let rawList = store.queryLiveProducts({
          date,
          storeId: targetStore?.id || (storeIdParam || undefined),
          storeName: targetStore?.name,
        });
        if (rawList.length === 0 && targetStore) {
          rawList = store.queryLiveProducts({ date, storeName: targetStore.name });
        }
        const byProdKey = new Map<string, CloudLiveProductRecord>();
        for (const item of rawList) {
          const key = item.productId || `${item.linkIndex}_${item.title}`;
          const prev = byProdKey.get(key);
          if (!prev || (item.syncedAt || 0) >= (prev.syncedAt || 0)) {
            byProdKey.set(key, item);
          }
        }
        const products = [...byProdKey.values()]
          .sort((a, b) => a.linkIndex - b.linkIndex)
          .slice(0, 250);
        sendJson(res, 200, { ok: true, date, products });
        return;
      }

      if (pathname === '/api/client/ai-memory' && req.method === 'POST') {
        const auth = authenticateRequest(req, res, false);
        if (!auth) return;
        const user = store.findUserById(auth.claims.sub);
        if (!user) {
          sendJson(res, 401, { ok: false, error: '用户不存在' });
          return;
        }
        const body = await readJsonBody<{
          storeId?: string;
          storeName?: string;
          memory?: {
            kind?: 'correction' | 'approved_example';
            question?: string;
            preferredAnswer?: string;
            wrongAnswer?: string;
            note?: string;
          };
        }>(req);
        const question = String(body.memory?.question || '').trim().slice(0, 140);
        const preferredAnswer = String(body.memory?.preferredAnswer || '').trim().slice(0, 240);
        if (!question || !preferredAnswer) {
          sendJson(res, 400, { ok: false, error: '问题和标准答复不能为空' });
          return;
        }
        const item: AiMemoryItem = {
          id: generateId('aimem'),
          kind: body.memory?.kind === 'approved_example' ? 'approved_example' : 'correction',
          question,
          preferredAnswer,
          wrongAnswer: body.memory?.wrongAnswer
            ? String(body.memory.wrongAnswer).trim().slice(0, 240)
            : undefined,
          note: body.memory?.note ? String(body.memory.note).trim().slice(0, 120) : undefined,
          createdAt: Date.now(),
          createdBy: user.displayName || user.username,
          enabled: true,
        };
        const result = store.appendStoreAiMemory(
          {
            storeId: body.storeId || user.boundStoreId,
            storeName: body.storeName,
          },
          item,
          user.displayName || user.username,
        );
        if (!result.ok) {
          sendJson(res, 400, { ok: false, error: result.error || '保存 AI 纠错记忆失败' });
          return;
        }
        const pushedClients = pushConfigToConnectedUsers({
          sections: ['llmPrompts', 'stores'],
          mode: 'merge',
          pushedBy: user.displayName || user.username,
        });
        sendJson(res, 200, { ...result, item, pushedClients });
        return;
      }

      if (pathname === '/api/client/data-panel-config' && req.method === 'POST') {
        const auth = authenticateRequest(req, res, false);
        if (!auth) return;
        const user = store.findUserById(auth.claims.sub);
        if (!user) {
          sendJson(res, 401, { ok: false, error: '用户不存在' });
          return;
        }
        const body = await readJsonBody<{
          storeId?: string;
          storeName?: string;
          dataPanel?: Partial<LiveDataPanelDefaults>;
        }>(req);
        if (
          !body ||
          typeof body !== 'object' ||
          Array.isArray(body) ||
          !body.dataPanel ||
          typeof body.dataPanel !== 'object' ||
          Array.isArray(body.dataPanel)
        ) {
          sendJson(res, 400, { ok: false, error: '请提供有效的数据面板配置 dataPanel' });
          return;
        }
        const syncToTeamConfig = user.role === 'admin';
        const result = store.saveUserDataPanelPref(
          user.id,
          { storeId: body.storeId, storeName: body.storeName },
          body.dataPanel,
          { syncToTeamConfig, updatedBy: user.displayName || user.username },
        );
        sendJson(res, 200, { ...result });
        return;
      }

      if (pathname === '/api/client/live-products' && req.method === 'POST') {
        const auth = authenticateRequest(req, res, false);
        if (!auth) return;
        const user = store.findUserById(auth.claims.sub);
        if (!user) {
          sendJson(res, 401, { ok: false, error: '用户不存在' });
          return;
        }
        const body = await readJsonBody<{
          date?: string;
          roomId?: string;
          roomTitle?: string;
          products?: Partial<LiveConsoleProductItem>[];
        }>(req);
        const rawList = Array.isArray(body.products) ? body.products.slice(0, 250) : [];
        const effectiveStores =
          store.buildEffectiveBundleForUser(user.id, {
            sections: ['stores'],
            includeApiKeys: false,
          }).bundle.data.stores || [];
        const roomId = String(body.roomId || 'live-control').slice(0, 120);
        const roomTitle = String(body.roomTitle || '直播中控台').slice(0, 120);
        const matched = matchStoreForRoom(effectiveStores, { roomId, roomTitle, url: '' });
        const matchedByName = effectiveStores.find(
          (s) => s.name && roomTitle.toLowerCase().includes(s.name.toLowerCase()),
        );
        const resolvedStore =
          matched?.store ||
          matchedByName ||
          effectiveStores.find((s) => s.id === user.boundStoreId) ||
          undefined;
        const now = Date.now();
        const date = typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date)
          ? body.date
          : formatDateKey(now);

        const records: CloudLiveProductRecord[] = rawList
          .filter((p) => p && (p.title || p.productId))
          .map((p, idx) => ({
            id: `${resolvedStore?.id || roomId}_${String(p.productId || p.linkIndex || idx + 1)}`,
            date,
            roomId,
            roomTitle,
            storeId: resolvedStore?.id,
            storeName: resolvedStore?.name || '未绑定店铺',
            operatorId: user.id,
            operatorName: user.displayName,
            syncedAt: now,
            linkIndex: Number(p.linkIndex) > 0 ? Math.round(Number(p.linkIndex)) : idx + 1,
            linkNo:
              String(p.linkNo || '').trim() ||
              `${Number(p.linkIndex) > 0 ? Math.round(Number(p.linkIndex)) : idx + 1}号链接`,
            productId: String(p.productId || p.promotionId || `item_${idx + 1}`).slice(0, 80),
            promotionId: p.promotionId ? String(p.promotionId).slice(0, 80) : undefined,
            title: String(p.title || '未命名商品').slice(0, 200),
            thumbnailUrl: String(p.thumbnailUrl || '').slice(0, 500),
            minPriceYuan: Number(p.minPriceYuan) || 0,
            maxPriceYuan: p.maxPriceYuan !== undefined ? Number(p.maxPriceYuan) : undefined,
            priceText: p.priceText ? String(p.priceText).slice(0, 30) : '到手价',
            payOrderGmvYuan: Number(p.payOrderGmvYuan) || 0,
            payOrderNum: Math.max(0, Math.round(Number(p.payOrderNum) || 0)),
            stockNum: p.stockNum !== undefined ? Math.max(0, Math.round(Number(p.stockNum))) : undefined,
            exposureUcnt: p.exposureUcnt !== undefined ? Number(p.exposureUcnt) : undefined,
            clickUcnt: p.clickUcnt !== undefined ? Number(p.clickUcnt) : undefined,
            createUcnt: p.createUcnt !== undefined ? Number(p.createUcnt) : undefined,
            payUcnt: p.payUcnt !== undefined ? Number(p.payUcnt) : undefined,
            conversionRatePct: p.conversionRatePct !== undefined ? Number(p.conversionRatePct) : undefined,
            isExplaining: Boolean(p.isExplaining),
            sellingPointNote: p.sellingPointNote ? String(p.sellingPointNote).slice(0, 200) : undefined,
            updatedAt: Number(p.updatedAt) || now,
          }));

        const saved = store.upsertLiveProducts(records);
        sendJson(res, 200, { ok: true, ...saved });
        return;
      }

      if (pathname === '/api/client/live-metrics' && req.method === 'POST') {
        const auth = authenticateRequest(req, res, false);
        if (!auth) return;
        const user = store.findUserById(auth.claims.sub);
        if (!user) {
          sendJson(res, 401, { ok: false, error: '用户不存在' });
          return;
        }
        const body = await readJsonBody<{
          date?: string;
          roomId?: string;
          roomTitle?: string;
          snapshot?: Partial<LiveConsoleMetricsSnapshot>;
        }>(req);
        const snap = body.snapshot;
        if (!snap) {
          sendJson(res, 400, { ok: false, error: '缺少 snapshot 参数' });
          return;
        }
        const effectiveStores =
          store.buildEffectiveBundleForUser(user.id, {
            sections: ['stores'],
            includeApiKeys: false,
          }).bundle.data.stores || [];
        const roomId = String(body.roomId || 'live-control').slice(0, 120);
        const roomTitle = String(body.roomTitle || '直播中控台').slice(0, 120);
        const matched = matchStoreForRoom(effectiveStores, { roomId, roomTitle, url: '' });
        const matchedByName = effectiveStores.find(
          (s) => s.name && roomTitle.toLowerCase().includes(s.name.toLowerCase()),
        );
        const resolvedStore =
          matched?.store ||
          matchedByName ||
          effectiveStores.find((s) => s.id === user.boundStoreId) ||
          undefined;
        const ts = Number(snap.timestamp) || Date.now();
        const date =
          typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date)
            ? body.date
            : formatDateKey(ts);
        const gran: LiveMetricsGranularity =
          snap.granularity === 'cumulative' ||
          snap.granularity === '1m' ||
          snap.granularity === '5m'
            ? snap.granularity
            : 'unknown';

        const record: CloudLiveMetricsRecord = {
          id: generateId('lmet'),
          date,
          timestamp: ts,
          roomId,
          roomTitle,
          storeId: resolvedStore?.id,
          storeName: resolvedStore?.name || '未绑定店铺',
          operatorId: user.id,
          operatorName: user.displayName,
          granularity: gran,
          liveStatus: snap.liveStatus ? String(snap.liveStatus).slice(0, 20) : undefined,
          sourceUpdateTime: snap.sourceUpdateTime ? String(snap.sourceUpdateTime).slice(0, 20) : undefined,
          cumulativeGmvYuan: Number(snap.cumulativeGmvYuan) || 0,
          onlineUserCount: Math.max(0, Math.round(Number(snap.onlineUserCount) || 0)),
          watchPayRatePct: Number(snap.watchPayRatePct) || 0,
          uvValueYuan: Number(snap.uvValueYuan) || 0,
          newFansCount: Math.max(0, Math.round(Number(snap.newFansCount) || 0)),
          avgWatchDurationSec: Math.max(0, Math.round(Number(snap.avgWatchDurationSec) || 0)),
          productTotalGmvYuan:
            snap.productTotalGmvYuan !== undefined ? Number(snap.productTotalGmvYuan) : undefined,
          productTotalOrders:
            snap.productTotalOrders !== undefined ? Number(snap.productTotalOrders) : undefined,
          deltaOrders: snap.deltaOrders !== undefined ? Math.max(0, Math.round(Number(snap.deltaOrders))) : undefined,
          deltaGmvYuan: snap.deltaGmvYuan !== undefined ? Number(snap.deltaGmvYuan) : undefined,
          newOrderLinks: Array.isArray(snap.newOrderLinks) ? snap.newOrderLinks.slice(0, 30) : undefined,
          explainingLinkNo: snap.explainingLinkNo ? String(snap.explainingLinkNo).slice(0, 24) : undefined,
          explainingProductId: snap.explainingProductId ? String(snap.explainingProductId).slice(0, 80) : undefined,
          explainingTitle: snap.explainingTitle ? String(snap.explainingTitle).slice(0, 120) : undefined,
        };

        const appended = store.appendLiveMetricsSnapshot(record);
        sendJson(res, 200, { ok: true, accepted: appended.accepted, record: appended.record });
        return;
      }

      if (pathname === '/api/client/events' && req.method === 'POST') {
        const auth = authenticateRequest(req, res, false);
        if (!auth) return;
        const user = store.findUserById(auth.claims.sub);
        if (!user) {
          sendJson(res, 401, { ok: false, error: '用户不存在' });
          return;
        }
        const body = await readJsonBody<{ events?: OperatorActionEvent[] }>(req);
        const rawList = Array.isArray(body.events) ? body.events.slice(0, 500) : [];
        // Bind server-authenticated operator identity cleanly and bound oversized string fields
        const normalizedEvents: OperatorActionEvent[] = rawList.map((ev) => ({
          ...ev,
          id: ev.id || generateId('kpi'),
          date: ev.date || formatDateKey(ev.timestamp || Date.now()),
          operatorId: user.id,
          operatorName: user.displayName,
          roomTitle: clipEventText(ev.roomTitle, 500) ?? '',
          ...(ev.storeName !== undefined ? { storeName: clipEventText(ev.storeName, 500) } : {}),
          ...(ev.textPreview !== undefined ? { textPreview: clipEventText(ev.textPreview, 500) } : {}),
          ...(ev.commentText !== undefined ? { commentText: clipEventText(ev.commentText, 500) } : {}),
          ...(ev.commentAuthor !== undefined ? { commentAuthor: clipEventText(ev.commentAuthor, 500) } : {}),
        }));
        const result = store.appendEvents(normalizedEvents);
        for (const ev of result.accepted) {
          broadcastToAdmins({ type: 'EVENT_LIVE', payload: ev });
        }
        sendJson(res, 200, { ok: true, acceptedCount: result.acceptedCount });
        return;
      }

      if (pathname === '/api/client/kpi/me' && req.method === 'GET') {
        const auth = authenticateRequest(req, res, false);
        if (!auth) return;
        const date = reqUrl.searchParams.get('date') || formatDateKey();
        const events = store.queryEvents({ date, operatorId: auth.claims.sub });
        const summary = computeOperatorKpi(events, store.getTeamRawState().kpiTargets);
        sendJson(res, 200, {
          ok: true,
          date,
          summary,
          events: events.slice(0, 120),
        });
        return;
      }

      // --- Admin Endpoints (Boss / Operations Manager) ---
      if (pathname === '/api/admin/overview' && req.method === 'GET') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const date = reqUrl.searchParams.get('date') || formatDateKey();
        const events = store.queryEvents({ date });
        const targets = store.getTeamRawState().kpiTargets;
        const summary = computeOperatorKpi(events, targets);
        const online = getOnlineOperators();
        const visibleEvents = events.filter((event) => event.actionType !== 'keepalive_recover');
        const latestExtension = getLatestExtensionInfo();
        sendJson(res, 200, {
          ok: true,
          date,
          onlineCount: online.length,
          online,
          summary,
          targets,
          configVersion: store.getTeamRawState().configVersion,
          latestExtensionAppVersion: latestExtension?.appVersion || APP_SEMVER,
          latestExtensionBuildId: latestExtension?.buildId,
          latestExtension,
          recentEvents: visibleEvents.slice(0, 50),
        });
        return;
      }

      if (pathname === '/api/admin/online' && req.method === 'GET') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        sendJson(res, 200, { ok: true, online: getOnlineOperators() });
        return;
      }

      if (pathname === '/api/admin/operators' && req.method === 'GET') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const operators = getOnlineOperators();
        sendJson(res, 200, { ok: true, operators, online: operators });
        return;
      }

      if (pathname === '/api/admin/users' && req.method === 'GET') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        sendJson(res, 200, {
          ok: true,
          users: store.listUsers(),
          overrides: store.listUserOverrides(),
        });
        return;
      }

      if (pathname === '/api/admin/users' && req.method === 'POST') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const body = await readJsonBody<{
          username: string;
          password: string;
          displayName: string;
          role?: CloudUserRole;
          adminPermissions?: Partial<AdminPermissions>;
          featurePermissions?: Partial<UserFeaturePermissions>;
          boundStoreId?: string;
          notes?: string;
        }>(req);
        if (
          (body.role === 'admin' || body.adminPermissions !== undefined) &&
          auth.claims.sub !== SUPER_ADMIN_ID
        ) {
          sendJson(res, 403, {
            ok: false,
            error: '仅超级管理员可创建管理员账号或配置管理员权限',
          });
          return;
        }
        const created = store.createUser(body);
        sendJson(res, created.ok ? 200 : 400, created);
        return;
      }

      const userMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)$/);
      if (userMatch && req.method === 'PUT') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const userId = decodeURIComponent(userMatch[1]);
        if (userId === SUPER_ADMIN_ID) {
          sendJson(res, 403, {
            ok: false,
            error: '超级管理员账号受系统保护，不能在用户管理中修改或重置密码',
          });
          return;
        }
        const targetUser = store.findUserById(userId);
        const body = await readJsonBody<{
          displayName?: string;
          role?: CloudUserRole;
          adminPermissions?: Partial<AdminPermissions>;
          featurePermissions?: Partial<UserFeaturePermissions>;
          enabled?: boolean;
          boundStoreId?: string | null;
          notes?: string;
          password?: string;
        }>(req);
        if (
          (targetUser?.role === 'admin' ||
            body.role === 'admin' ||
            body.adminPermissions !== undefined) &&
          auth.claims.sub !== SUPER_ADMIN_ID
        ) {
          sendJson(res, 403, {
            ok: false,
            error: '仅超级管理员可编辑管理员账号与权限',
          });
          return;
        }
        const prevRole = targetUser?.role;
        const updated = store.updateUser(userId, body);
        if (updated.ok) {
          const passwordReset = Boolean(body.password && body.password.trim().length >= 4);
          const roleChanged = Boolean(prevRole && updated.user.role !== prevRole);
          if (body.enabled === false || !updated.user.enabled) {
            disconnectUserSockets(userId, 'Account disabled');
          } else if (roleChanged || passwordReset) {
            disconnectUserSockets(userId, roleChanged ? 'Role changed' : 'Password reset');
          } else {
            pushUserPermissionsToConnectedUser(updated.user);
          }
        }
        sendJson(res, updated.ok ? 200 : 400, updated);
        return;
      }

      if (userMatch && req.method === 'DELETE') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const userId = decodeURIComponent(userMatch[1]);
        if (userId === SUPER_ADMIN_ID) {
          sendJson(res, 403, {
            ok: false,
            error: '超级管理员账号受系统保护，不能删除',
          });
          return;
        }
        if (userId === auth.claims.sub) {
          sendJson(res, 400, { ok: false, error: '不能删除当前正在登录的管理员账号' });
          return;
        }
        const targetUser = store.findUserById(userId);
        if (targetUser?.role === 'admin' && auth.claims.sub !== SUPER_ADMIN_ID) {
          sendJson(res, 403, {
            ok: false,
            error: '仅超级管理员可删除管理员账号',
          });
          return;
        }
        const deleted = store.deleteUser(userId);
        if (deleted.ok) {
          disconnectUserSockets(userId, 'Account deleted');
        }
        sendJson(res, deleted.ok ? 200 : 400, deleted);
        return;
      }

      if (pathname === '/api/admin/inspect-policy' && req.method === 'GET') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        sendJson(res, 200, { ok: true, policy: store.getInspectPolicy() });
        return;
      }

      if (pathname === '/api/admin/inspect-policy' && req.method === 'PUT') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        if (auth.claims.sub !== SUPER_ADMIN_ID) {
          sendJson(res, 403, {
            ok: false,
            error: '仅超级管理员可修改浏览器巡检隐私策略',
          });
          return;
        }
        const body = await readJsonBody<{ douyinOnly?: boolean }>(req);
        const policy = store.updateInspectPolicy(
          { douyinOnly: body.douyinOnly },
          auth.claims.displayName,
        );
        sendJson(res, 200, { ok: true, policy });
        return;
      }

      const overrideMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/override$/);
      if (overrideMatch && req.method === 'GET') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const userId = decodeURIComponent(overrideMatch[1]);
        const override = store.getUserOverride(userId);
        const effective = store.buildEffectiveBundleForUser(userId, { includeApiKeys: true });
        sendJson(res, 200, { ok: true, override, effective });
        return;
      }

      if (overrideMatch && req.method === 'PUT') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const userId = decodeURIComponent(overrideMatch[1]);
        if (userId === SUPER_ADMIN_ID) {
          sendJson(res, 403, {
            ok: false,
            error: '超级管理员账号受系统保护，不能设置远程独立覆盖',
          });
          return;
        }
        const targetUser = store.findUserById(userId);
        if (!targetUser) {
          sendJson(res, 404, { ok: false, error: '员工不存在' });
          return;
        }
        if (targetUser.role === 'admin' && auth.claims.sub !== SUPER_ADMIN_ID) {
          sendJson(res, 403, {
            ok: false,
            error: '仅超级管理员可为管理员账号设置远程独立覆盖',
          });
          return;
        }
        const body = await readJsonBody<{
          forceRoleMode?: CloudUserOverride['forceRoleMode'] | '' | null;
          assignedStoreId?: string | null;
          bundlePatch?: ConfigBundlePackage | null;
          clear?: boolean;
          pushImmediately?: boolean;
          notice?: string;
        }>(req);
        const saved = store.saveUserOverride(userId, body, auth.claims.displayName);
        let pushedClients = 0;
        if (body.pushImmediately !== false) {
          pushedClients = pushConfigToConnectedUsers({
            targetUserIds: [userId],
            mode: 'merge',
            pushedBy: auth.claims.displayName,
            notice: body.notice || '管理员更新了你的专属配置并远程下发',
          });
        }
        sendJson(res, 200, { ok: true, override: saved, pushedClients });
        return;
      }

      // --- Buyer Question Sync & Insights ---
      if (pathname === '/api/admin/topics/insights' && req.method === 'GET') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const warmupCtx = store.getWarmupFilterContext();
        const { records, insightsSourceRecords, date, dates } = queryTopicRecordsForAdmin(
          reqUrl.searchParams,
        );
        const insights = aggregateTopicInsights(insightsSourceRecords, warmupCtx);
        sendJson(res, 200, {
          ok: true,
          date,
          dates,
          insights,
          records: records.slice(0, 1000),
        });
        return;
      }

      if (pathname === '/api/admin/warmup-accounts' && req.method === 'PUT') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const body = await readJsonBody<{ nicknames?: string[]; pushToClients?: boolean }>(req);
        const result = store.updateWarmupAccountNicknames(
          Array.isArray(body.nicknames) ? body.nicknames : [],
          auth.claims.displayName,
        );
        let pushedClients = 0;
        if (body.pushToClients !== false) {
          pushedClients = pushConfigToConnectedUsers({
            sections: ['filterConfig', 'stores'],
            mode: 'merge',
            pushedBy: auth.claims.displayName,
            notice: '管理员更新了暖场自发账号过滤名单',
          });
        }
        sendJson(res, 200, { ...result, pushedClients });
        return;
      }

      if (pathname === '/api/admin/topics/export' && req.method === 'GET') {
        const urlToken = reqUrl.searchParams.get('token');
        const auth = authenticateRequest(req, res, true, urlToken);
        if (!auth) return;
        const { records, date } = queryTopicRecordsForAdmin(reqUrl.searchParams);
        const csv = exportCloudTopicsToCsv(records);
        const filename = `buyer-questions-${date}.csv`;
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${filename}"`,
        });
        res.end(csv);
        return;
      }

      if (pathname === '/api/admin/live-products' && req.method === 'GET') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const requestedDate = reqUrl.searchParams.get('date') || formatDateKey();
        const fallbackLatest = reqUrl.searchParams.get('fallbackLatest') === '1';
        const storeId = reqUrl.searchParams.get('storeId') || undefined;
        const roomId = reqUrl.searchParams.get('roomId') || undefined;
        const keyword = (reqUrl.searchParams.get('keyword') || '').trim().toLowerCase();
        const sortBy = reqUrl.searchParams.get('sortBy') || 'mentions';

        const teamState = store.getTeamRawState().state;
        const targetStoreName = storeId
          ? teamState.stores.find((s) => s.id === storeId)?.name
          : undefined;

        let date = requestedDate;
        let liveProducts = store.queryLiveProducts({
          date,
          storeId,
          storeName: targetStoreName,
          roomId,
        });
        if (fallbackLatest && liveProducts.length === 0) {
          for (const candidateDate of store.listLiveProductDates()) {
            if (candidateDate === date) continue;
            const candidate = store.queryLiveProducts({
              date: candidateDate,
              storeId,
              storeName: targetStoreName,
              roomId,
            });
            if (candidate.length > 0) {
              liveProducts = candidate;
              date = candidateDate;
              break;
            }
          }
        }
        const warmupCtx = store.getWarmupFilterContext();
        let topics = inferStoreAnchorRecords(store.queryTopicRecords({ date, storeId }), warmupCtx);
        if (roomId) {
          topics = topics.filter((t) => t.roomId === roomId);
        }
        const storeProducts = storeId
          ? applyStoreToState(teamState, storeId).products
          : teamState.stores.flatMap((s) => s.products || []);

        const summary = analyzeLiveProducts(liveProducts, topics, storeProducts, warmupCtx);
        if (keyword) {
          summary.items = summary.items.filter(
            (item) =>
              item.title.toLowerCase().includes(keyword) ||
              item.productId.toLowerCase().includes(keyword) ||
              item.linkNo.toLowerCase().includes(keyword),
          );
        }
        summary.items.sort((a, b) => {
          if (sortBy === 'unmatched') {
            return (
              b.unmatchedQuestionCount - a.unmatchedQuestionCount ||
              b.mentionCount - a.mentionCount ||
              a.linkIndex - b.linkIndex
            );
          }
          if (sortBy === 'potential') {
            return b.potentialScore - a.potentialScore || b.mentionCount - a.mentionCount || a.linkIndex - b.linkIndex;
          }
          if (sortBy === 'gmv') {
            return b.payOrderGmvYuan - a.payOrderGmvYuan || b.payOrderNum - a.payOrderNum || a.linkIndex - b.linkIndex;
          }
          if (sortBy === 'index') {
            return a.linkIndex - b.linkIndex;
          }
          return (
            b.mentionCount - a.mentionCount ||
            b.potentialScore - a.potentialScore ||
            b.payOrderGmvYuan - a.payOrderGmvYuan ||
            a.linkIndex - b.linkIndex
          );
        });

        sendJson(res, 200, {
          ok: true,
          date,
          dates: [...new Set([...store.listLiveProductDates(), ...store.listTopicDates()])].sort((a, b) =>
            b.localeCompare(a),
          ),
          summary,
        });
        return;
      }

      if (pathname === '/api/admin/live-products/import-to-library' && req.method === 'POST') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const body = await readJsonBody<{
          storeId?: string;
          items?: LiveConsoleProductItem[];
          pushToClients?: boolean;
        }>(req);
        const storeId = String(body.storeId || '').trim();
        const items = Array.isArray(body.items) ? body.items : [];
        if (!storeId || items.length === 0) {
          sendJson(res, 400, { ok: false, error: '请选择目标店铺并至少选择 1 个商品' });
          return;
        }
        const teamState = store.getTeamRawState().state;
        if (!teamState.stores.some((s) => s.id === storeId)) {
          sendJson(res, 404, { ok: false, error: '目标店铺不存在' });
          return;
        }
        const originalActiveStoreId = teamState.activeStoreId;
        let working =
          originalActiveStoreId !== storeId
            ? applyStoreToState(teamState, storeId)
            : (JSON.parse(JSON.stringify(teamState)) as AssistantStateBundle);

        let addedCount = 0;
        let updatedCount = 0;
        const nextProducts = [...working.products];
        for (const item of items) {
          const linkNumMatch = String(item.linkNo || item.linkIndex).match(/(\d+)/);
          const normLink = linkNumMatch ? `${Number(linkNumMatch[1])}号` : '';
          const existingIdx = nextProducts.findIndex((p) => {
            if (item.productId && p.douyinProductId && p.douyinProductId === item.productId) {
              return true;
            }
            const pMatch = String(p.linkNo || '').match(/(\d+)/);
            return Boolean(normLink && pMatch && `${Number(pMatch[1])}号` === normLink);
          });
          if (existingIdx >= 0) {
            nextProducts[existingIdx] = convertLiveProductToKnowledgeItem(
              item,
              nextProducts[existingIdx],
            );
            updatedCount += 1;
          } else {
            nextProducts.push(convertLiveProductToKnowledgeItem(item));
            addedCount += 1;
          }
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
        const saved = store.updateTeamRawState({ state: working }, auth.claims.displayName);
        let pushedClients = 0;
        if (body.pushToClients !== false) {
          pushedClients = pushConfigToConnectedUsers({
            sections: ['stores', 'products'],
            mode: 'merge',
            pushedBy: auth.claims.displayName,
            notice: `管理员从直播中控同步导入了 ${addedCount + updatedCount} 个商品到知识库`,
          });
        }
        sendJson(res, 200, {
          ok: true,
          addedCount,
          updatedCount,
          pushedClients,
          configVersion: saved.configVersion,
        });
        return;
      }

      if (pathname === '/api/admin/live-metrics' && req.method === 'GET') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const date = reqUrl.searchParams.get('date') || formatDateKey();
        const storeId = reqUrl.searchParams.get('storeId') || undefined;
        const roomId = reqUrl.searchParams.get('roomId') || undefined;
        const bucketMinutesRaw = Number(reqUrl.searchParams.get('bucketMinutes') || 30);
        const bucketMinutes = [15, 30, 60].includes(bucketMinutesRaw) ? bucketMinutesRaw : 30;

        const warmupCtx = store.getWarmupFilterContext();
        const snapshots = store.queryLiveMetrics({ date, storeId, roomId });
        let topics = inferStoreAnchorRecords(store.queryTopicRecords({ date, storeId }), warmupCtx);
        if (roomId) {
          topics = topics.filter((t) => t.roomId === roomId);
        }
        const teamState = store.getTeamRawState().state;
        const targetStoreName = storeId
          ? teamState.stores.find((s) => s.id === storeId)?.name
          : undefined;
        let events = store.queryEvents({ date });
        if (storeId) {
          events = events.filter(
            (e) =>
              e.storeId === storeId ||
              (targetStoreName && e.storeName === targetStoreName) ||
              (roomId && e.roomId === roomId),
          );
        }
        if (roomId) {
          events = events.filter((e) => e.roomId === roomId);
        }
        const liveProducts = store.queryLiveProducts({ date, storeId, roomId });
        const storeProducts = storeId
          ? applyStoreToState(teamState, storeId).products
          : teamState.stores.flatMap((s) => s.products || []);

        const analytics = buildLiveTimelineAnalytics(snapshots, topics, {
          date,
          bucketMinutes,
          events,
          products: liveProducts,
          storeProducts,
          warmupCtx,
        });
        const dates = [
          ...new Set([
            ...store.listLiveMetricsDates(),
            ...store.listLiveProductDates(),
            ...store.listTopicDates(),
          ]),
        ].sort((a, b) => b.localeCompare(a));

        sendJson(res, 200, { ok: true, dates, analytics });
        return;
      }

      // --- Daily Digest & Warmup Recommendation Review ---
      if (pathname === '/api/admin/daily-digests' && req.method === 'GET') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const digests = store.listDailyDigests();
        const availableDates = [
          ...new Set([
            formatDateKey(),
            formatDateKey(Date.now() - 86_400_000),
            ...store.listTopicDates(),
            ...store.listLiveMetricsDates(),
            ...digests.map((d) => d.date),
          ]),
        ].sort((a, b) => b.localeCompare(a));
        const counts = store.getPendingDigestCounts();
        sendJson(res, 200, {
          ok: true,
          config: store.getDailyDigestConfig(),
          digests,
          availableDates,
          ...counts,
        });
        return;
      }

      if (pathname === '/api/admin/daily-digests/generate' && req.method === 'POST') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const body = await readJsonBody<{ date?: string }>(req);
        const targetDate = body.date && /^\d{4}-\d{2}-\d{2}$/.test(body.date)
          ? body.date
          : formatDateKey();
        const digest = store.generateDailyDigest(
          targetDate,
          auth.claims.displayName || auth.claims.username,
          'manual',
        );
        const counts = store.getPendingDigestCounts();
        sendJson(res, 200, {
          ok: true,
          digest,
          digests: store.listDailyDigests(),
          ...counts,
        });
        return;
      }

      if (pathname === '/api/admin/daily-digests/config' && req.method === 'PUT') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const body = await readJsonBody<Partial<DailyDigestConfig>>(req);
        if (typeof body.notifyWebhookUrl === 'string' && body.notifyWebhookUrl.trim()) {
          const checked = await validatePublicWebhookUrl(body.notifyWebhookUrl);
          if (!checked.ok) {
            sendJson(res, 400, { ok: false, error: checked.error });
            return;
          }
        }
        const config = store.updateDailyDigestConfig(
          body,
          auth.claims.displayName || auth.claims.username,
        );
        sendJson(res, 200, { ok: true, config });
        return;
      }

      if (pathname === '/api/admin/daily-digests/decide' && req.method === 'POST') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const body = await readJsonBody<{
          date?: string;
          storeId?: string;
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
        }>(req);
        if (!body.date || !body.storeId) {
          sendJson(res, 400, { ok: false, error: '缺少 date 或 storeId 参数' });
          return;
        }
        const decision = store.applyDailyDigestDecisions(
          {
            date: body.date,
            storeId: body.storeId,
            warmupActions: Array.isArray(body.warmupActions) ? body.warmupActions : [],
            faqActions: Array.isArray(body.faqActions) ? body.faqActions : [],
            disableWarmupIds: Array.isArray(body.disableWarmupIds) ? body.disableWarmupIds : [],
          },
          auth.claims.displayName || auth.claims.username,
        );
        if (!decision.ok) {
          sendJson(res, 404, decision);
          return;
        }
        let pushedClients = 0;
        if (
          (decision.addedWarmupCount > 0 ||
            decision.addedFaqCount > 0 ||
            decision.disabledWarmupCount > 0) &&
          body.pushToClients !== false
        ) {
          const parts: string[] = [];
          if (decision.addedWarmupCount > 0) parts.push(`暖场 +${decision.addedWarmupCount} 条`);
          if (decision.addedFaqCount > 0) parts.push(`FAQ +${decision.addedFaqCount} 条`);
          if (decision.disabledWarmupCount > 0) parts.push(`停用低效暖场 ${decision.disabledWarmupCount} 条`);
          pushedClients = pushConfigToConnectedUsers({
            sections: ['stores', 'warmups', 'faqs'],
            mode: 'merge',
            pushedBy: auth.claims.displayName || auth.claims.username,
            notice: `管理员已从每日复盘增量更新话术（${parts.join('、')}）`,
          });
        }
        const counts = store.getPendingDigestCounts();
        sendJson(res, 200, {
          ...decision,
          pushedClients,
          digests: store.listDailyDigests(),
          ...counts,
        });
        return;
      }

      if (pathname === '/api/admin/daily-digests/quick-fill-product' && req.method === 'POST') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const body = await readJsonBody<{
          date?: string;
          storeId?: string;
          linkNo?: string;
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
        }>(req);
        if (!body.storeId || !body.linkNo) {
          sendJson(res, 400, { ok: false, error: '缺少 storeId 或 linkNo 参数' });
          return;
        }
        const actor = auth.claims.displayName || auth.claims.username;
        const result = store.quickFillStoreProduct(
          { ...body, storeId: body.storeId, linkNo: body.linkNo },
          actor,
        );
        if (!result.ok) {
          sendJson(res, 400, result);
          return;
        }
        let pushedClients = 0;
        if (body.pushToClients !== false) {
          pushedClients = pushConfigToConnectedUsers({
            sections: ['stores', 'products'],
            mode: 'merge',
            pushedBy: actor,
            notice: `管理员已快捷补齐 ${result.product?.linkNo || body.linkNo} 商品参数（增量同步）`,
          });
        }
        const counts = store.getPendingDigestCounts();
        sendJson(res, 200, {
          ...result,
          pushedClients,
          digests: store.listDailyDigests(),
          ...counts,
        });
        return;
      }

      if (pathname === '/api/admin/daily-digests/test-notify' && req.method === 'POST') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const body = await readJsonBody<{
          date?: string;
          webhookUrl?: string;
          webhookType?: DailyDigestWebhookType;
          adminBaseUrl?: string;
        }>(req);
        const targetDate = body.date && /^\d{4}-\d{2}-\d{2}$/.test(body.date)
          ? body.date
          : formatDateKey();
        const actor = auth.claims.displayName || auth.claims.username;
        const report =
          store.getDailyDigest(targetDate) ||
          store.listDailyDigests()[0] ||
          store.generateDailyDigest(targetDate, actor, 'manual');
        const currentCfg = store.getDailyDigestConfig();
        const mergedCfg: DailyDigestConfig = {
          ...currentCfg,
          ...(body.webhookUrl !== undefined ? { notifyWebhookUrl: body.webhookUrl } : {}),
          ...(body.webhookType !== undefined ? { notifyWebhookType: body.webhookType } : {}),
          ...(body.adminBaseUrl !== undefined ? { notifyAdminBaseUrl: body.adminBaseUrl } : {}),
        };
        const sent = await sendDailyDigestWebhook(report, mergedCfg, true);
        const statusCode = sent.ok ? 200 : sent.validationError ? 400 : 502;
        sendJson(res, statusCode, {
          ...sent,
          date: report.date,
          config: store.getDailyDigestConfig(),
        });
        return;
      }

      // --- AI Script Optimization ---
      if (pathname === '/api/admin/ai/analyses' && req.method === 'GET') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        sendJson(res, 200, {
          ok: true,
          analyses: store.listAiAnalyses(),
          dates: store.listTopicDates(),
        });
        return;
      }

      if (pathname === '/api/admin/ai/analyze' && req.method === 'POST') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const body = await readJsonBody<{
          date?: string;
          startDate?: string;
          endDate?: string;
          startTime?: number;
          endTime?: number;
          storeId?: string;
          scope?: AiAnalysisScope;
        }>(req);
        const resolved = resolveAnalysisRecords(body);
        const rawTeamState = store.getTeamRawState().state;
        const analysisState = body.storeId
          ? applyStoreToState(rawTeamState, body.storeId)
          : rawTeamState;
        const analysis = await analyzeScriptsWithLlm({
          records: resolved.records,
          state: analysisState,
          scope: body.scope || 'both',
          createdBy: auth.claims.displayName,
          startDate: resolved.startDate,
          endDate: resolved.endDate,
          storeId: body.storeId || undefined,
        });
        store.saveAiAnalysis(analysis);
        sendJson(res, 200, { ok: true, analysis });
        return;
      }

      if (pathname === '/api/admin/ai/analyze-jobs' && req.method === 'GET') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const jobs = [...aiAnalysisJobs.values()]
          .sort((a, b) => b.createdAt - a.createdAt)
          .slice(0, 10);
        sendJson(res, 200, { ok: true, jobs });
        return;
      }

      if (pathname === '/api/admin/ai/analyze-jobs' && req.method === 'POST') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const body = await readJsonBody<{
          date?: string;
          startDate?: string;
          endDate?: string;
          startTime?: number;
          endTime?: number;
          storeId?: string;
          scope?: AiAnalysisScope;
        }>(req);
        const scopeKey = JSON.stringify({
          scope: body.scope || 'both',
          storeId: body.storeId || '',
          date: body.date || '',
          startDate: body.startDate || '',
          endDate: body.endDate || '',
          startTime: typeof body.startTime === 'number' ? body.startTime : 0,
          endTime: typeof body.endTime === 'number' ? body.endTime : 0,
        });
        for (const existing of aiAnalysisJobs.values()) {
          if (existing.status === 'running' && aiAnalysisJobScopes.get(existing.id) === scopeKey) {
            sendJson(res, 202, { ok: true, job: { ...existing }, deduplicated: true });
            return;
          }
        }
        const now = Date.now();
        for (const [id, existing] of aiAnalysisJobs.entries()) {
          if (existing.status !== 'running' && now - existing.createdAt > 60 * 60_000) {
            aiAnalysisJobs.delete(id);
            aiAnalysisJobScopes.delete(id);
          }
        }
        if (aiAnalysisJobs.size >= MAX_AI_ANALYSIS_JOBS) {
          const finishedOldest = [...aiAnalysisJobs.entries()]
            .filter(([, existing]) => existing.status !== 'running')
            .sort((a, b) => a[1].createdAt - b[1].createdAt);
          while (aiAnalysisJobs.size >= MAX_AI_ANALYSIS_JOBS && finishedOldest.length > 0) {
            const [oldestId] = finishedOldest.shift()!;
            aiAnalysisJobs.delete(oldestId);
            aiAnalysisJobScopes.delete(oldestId);
          }
        }
        const job: CloudAiAnalysisJob = {
          id: generateId('aijob'),
          status: 'running',
          progress: 5,
          stage: '分析任务已创建',
          createdAt: now,
          updatedAt: now,
        };
        aiAnalysisJobs.set(job.id, job);
        aiAnalysisJobScopes.set(job.id, scopeKey);
        sendJson(res, 202, { ok: true, job: { ...job } });

        void (async () => {
          try {
            job.progress = 12;
            job.stage = '正在读取并汇总正常买家问题';
            job.updatedAt = Date.now();
            const resolved = resolveAnalysisRecords(body);
            job.progress = 20;
            job.stage = `已加载 ${resolved.records.length} 条买家/主播弹幕${resolved.filteredWarmupCount > 0 ? `（已剔除 ${resolved.filteredWarmupCount} 条己方小号发言）` : ''}，准备调用模型`;
            job.updatedAt = Date.now();
            const analysisState = body.storeId
              ? applyStoreToState(store.getTeamRawState().state, body.storeId)
              : store.getTeamRawState().state;
            const analysis = await analyzeScriptsWithLlm({
              records: resolved.records,
              state: analysisState,
              scope: body.scope || 'both',
              createdBy: auth.claims.displayName,
              startDate: resolved.startDate,
              endDate: resolved.endDate,
              storeId: body.storeId || undefined,
              onProgress: (progress, stage) => {
                job.progress = Math.max(job.progress, Math.min(99, progress));
                job.stage = stage;
                job.updatedAt = Date.now();
              },
            });
            store.saveAiAnalysis(analysis);
            job.status = 'success';
            job.progress = 100;
            job.stage = 'AI 分析完成';
            job.result = analysis;
            job.updatedAt = Date.now();
            job.finishedAt = job.updatedAt;
          } catch (err) {
            job.status = 'failed';
            job.stage = 'AI 分析失败';
            job.error = err instanceof Error ? err.message : String(err);
            job.updatedAt = Date.now();
            job.finishedAt = job.updatedAt;
          }
        })();
        return;
      }

      const aiAnalysisJobMatch = pathname.match(/^\/api\/admin\/ai\/analyze-jobs\/([^/]+)$/);
      if (aiAnalysisJobMatch && req.method === 'GET') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const job = aiAnalysisJobs.get(decodeURIComponent(aiAnalysisJobMatch[1]));
        if (!job) {
          sendJson(res, 404, { ok: false, error: '分析任务不存在或服务端已重启' });
          return;
        }
        sendJson(res, 200, { ok: true, job });
        return;
      }

      if (pathname === '/api/admin/ai/benchmark' && req.method === 'POST') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const body = await readJsonBody<{
          mode?: LlmBenchmarkMode;
          runs?: number;
        }>(req);
        const mode: LlmBenchmarkMode =
          body.mode === 'primary' || body.mode === 'fallback' || body.mode === 'both'
            ? body.mode
            : 'both';
        const abortController = new AbortController();
        const onClientClose = () => {
          if (!res.writableEnded) {
            abortController.abort(new Error('客户端已断开连接'));
          }
        };
        req.on('aborted', onClientClose);
        res.on('close', onClientClose);
        try {
          const benchmark = await benchmarkLlmChannels(
            store.getTeamRawState().state,
            mode,
            Number(body.runs) || 3,
            { signal: abortController.signal },
          );
          if (!res.writableEnded) {
            sendJson(res, 200, { ok: true, benchmark });
          }
        } finally {
          req.off('aborted', onClientClose);
          res.off('close', onClientClose);
        }
        return;
      }

      if (pathname === '/api/admin/buyer-journey/generate' && req.method === 'POST') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const body = await readJsonBody<{
          storeId?: string;
          targetLinkNo?: string;
          versionCount?: number;
          mode?: 'ai' | 'local';
          focusTargetLink?: boolean;
        }>(req);
        const result = await generateBuyerJourneyScripts({
          state: store.getTeamRawState().state,
          storeId: body.storeId,
          targetLinkNo: body.targetLinkNo,
          versionCount: body.versionCount,
          mode: body.mode,
          focusTargetLink: body.focusTargetLink,
          chatExecutor: options.buyerJourneyChatExecutor,
        });
        sendJson(res, 200, result);
        return;
      }

      const analysisAppliedMatch = pathname.match(
        /^\/api\/admin\/ai\/analyses\/([^/]+)\/applied$/,
      );
      if (analysisAppliedMatch && req.method === 'POST') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const body = await readJsonBody<{
          appliedFaqCount?: number;
          appliedWarmupCount?: number;
        }>(req);
        const updated = store.markAiAnalysisApplied(
          decodeURIComponent(analysisAppliedMatch[1]),
          auth.claims.displayName,
          Math.max(0, Number(body.appliedFaqCount) || 0),
          Math.max(0, Number(body.appliedWarmupCount) || 0),
        );
        sendJson(res, updated.ok ? 200 : 404, updated);
        return;
      }

      // --- Preconfigured Extension Packages ---
      if (pathname === '/api/admin/extension-packages' && req.method === 'GET') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const latestExtension = getLatestExtensionInfo();
        const allPackages = store.listExtensionPackages();
        const packages =
          auth.claims.sub === SUPER_ADMIN_ID
            ? allPackages
            : allPackages.filter((pkg) => store.findUserById(pkg.userId)?.role !== 'admin');
        sendJson(res, 200, {
          ok: true,
          packages,
          extensionReady: existsSync(resolve(extensionDistDir, 'manifest.json')),
          extensionDistDir,
          publicServerUrl: publicServerUrl || undefined,
          latestExtension,
        });
        return;
      }

      if (pathname === '/api/admin/extension-packages' && req.method === 'POST') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const body = await readJsonBody<{
          name?: string;
          userId?: string;
          storeId?: string;
          sections?: ConfigBundleSectionKey[];
          expiresInDays?: number;
        }>(req);
        if (!body.userId) {
          sendJson(res, 400, { ok: false, error: '请选择要绑定登录的中控员工账号' });
          return;
        }
        const targetUser = store.findUserById(body.userId);
        if (
          targetUser &&
          targetUser.id !== SUPER_ADMIN_ID &&
          targetUser.role === 'admin' &&
          auth.claims.sub !== SUPER_ADMIN_ID
        ) {
          sendJson(res, 403, {
            ok: false,
            error: '仅超级管理员可为管理员账号生成预配置扩展包',
          });
          return;
        }
        const days = Math.max(1, Math.min(3650, Number(body.expiresInDays) || 365));
        const created = store.createExtensionPackage(
          {
            name: body.name,
            userId: body.userId,
            storeId: body.storeId || undefined,
            sections: body.sections || ALL_BUNDLE_SECTION_KEYS,
            expiresAt: Date.now() + days * 24 * 3600 * 1000,
          },
          auth.claims.displayName,
          auth.claims.sub,
        );
        sendJson(res, created.ok ? 200 : 400, created);
        return;
      }

      const extensionDownloadMatch = pathname.match(
        /^\/api\/admin\/extension-packages\/([^/]+)\/download$/,
      );
      if (extensionDownloadMatch && req.method === 'GET') {
        const urlToken = reqUrl.searchParams.get('token');
        const auth = authenticateRequest(req, res, true, urlToken);
        if (!auth) return;
        const pkgId = decodeURIComponent(extensionDownloadMatch[1]);
        const pkg = store.findExtensionPackageById(pkgId);
        if (!pkg) {
          sendJson(res, 404, { ok: false, error: '插件包不存在' });
          return;
        }
        const targetUser = store.findUserById(pkg.userId);
        if (targetUser?.role === 'admin' && auth.claims.sub !== SUPER_ADMIN_ID) {
          sendJson(res, 403, { ok: false, error: '仅超级管理员可下载管理员账号绑定的预配置插件包' });
          return;
        }
        if (!pkg.enabled) {
          sendJson(res, 410, { ok: false, error: '插件包已停用，请重新生成' });
          return;
        }
        if (pkg.expiresAt && pkg.expiresAt < Date.now()) {
          sendJson(res, 410, { ok: false, error: '插件包已过期，请重新生成' });
          return;
        }
        sendExtensionPackageZip(req, res, pkg);
        return;
      }

      const extensionPackageMatch = pathname.match(/^\/api\/admin\/extension-packages\/([^/]+)$/);
      if (extensionPackageMatch && req.method === 'PUT') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const pkgId = decodeURIComponent(extensionPackageMatch[1]);
        const existingPkg = store.findExtensionPackageById(pkgId);
        if (!existingPkg) {
          sendJson(res, 404, { ok: false, error: '插件包不存在' });
          return;
        }
        const targetUser = store.findUserById(existingPkg.userId);
        if (targetUser?.role === 'admin' && auth.claims.sub !== SUPER_ADMIN_ID) {
          sendJson(res, 403, { ok: false, error: '仅超级管理员可修改管理员账号绑定的预配置插件包' });
          return;
        }
        const body = await readJsonBody<{
          enabled?: boolean;
          name?: string;
          expiresAt?: number | null;
        }>(req);
        const updated = store.updateExtensionPackage(pkgId, body);
        sendJson(res, updated.ok ? 200 : 404, updated);
        return;
      }
      if (extensionPackageMatch && req.method === 'DELETE') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const pkgId = decodeURIComponent(extensionPackageMatch[1]);
        const existingPkg = store.findExtensionPackageById(pkgId);
        if (!existingPkg) {
          sendJson(res, 404, { ok: false, error: '插件包不存在' });
          return;
        }
        const targetUser = store.findUserById(existingPkg.userId);
        if (targetUser?.role === 'admin' && auth.claims.sub !== SUPER_ADMIN_ID) {
          sendJson(res, 403, { ok: false, error: '仅超级管理员可删除管理员账号绑定的预配置插件包' });
          return;
        }
        const deleted = store.deleteExtensionPackage(pkgId);
        sendJson(res, deleted.ok ? 200 : 404, deleted);
        return;
      }

      if (pathname === '/api/admin/deploy/status' && req.method === 'GET') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        sendJson(res, 200, {
          ok: true,
          webhookEnabled: Boolean(deployWebhookSecret && deployWebhookSecret.trim().length >= 12),
          branch: deployBranch,
          status: readDeployStatus(dataDir),
        });
        return;
      }

      if (pathname === '/api/admin/backup/summary' && req.method === 'GET') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        if (auth.claims.sub !== SUPER_ADMIN_ID) {
          sendJson(res, 403, { ok: false, error: '仅超级管理员可查看或下载全量备份' });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          summary: store.getStorageSummary(),
        });
        return;
      }

      if (pathname === '/api/admin/backup/download' && req.method === 'GET') {
        const urlToken = reqUrl.searchParams.get('token');
        const auth = authenticateRequest(req, res, true, urlToken);
        if (!auth) return;
        if (auth.claims.sub !== SUPER_ADMIN_ID) {
          sendJson(res, 403, { ok: false, error: '仅超级管理员可查看或下载全量备份' });
          return;
        }
        const { buffer, filename } = store.buildDataBackupZip();
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Length': String(buffer.length),
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Cache-Control': 'no-store',
        });
        res.end(buffer);
        return;
      }

      // --- KPI Reports & Exports ---
      if (pathname === '/api/admin/reports/kpi' && req.method === 'GET') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const date = reqUrl.searchParams.get('date') || undefined;
        const startDate = reqUrl.searchParams.get('startDate') || undefined;
        const endDate = reqUrl.searchParams.get('endDate') || undefined;
        const operatorId = reqUrl.searchParams.get('operatorId') || undefined;
        const events = store.queryEvents({ date, startDate, endDate, operatorId });
        const summary = computeOperatorKpi(events, store.getTeamRawState().kpiTargets);
        sendJson(res, 200, {
          ok: true,
          dates: store.listEventDates(),
          summary,
          targets: store.getTeamRawState().kpiTargets,
        });
        return;
      }

      if (pathname === '/api/admin/reports/events' && req.method === 'GET') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const date = reqUrl.searchParams.get('date') || undefined;
        const startDate = reqUrl.searchParams.get('startDate') || undefined;
        const endDate = reqUrl.searchParams.get('endDate') || undefined;
        const operatorId = reqUrl.searchParams.get('operatorId') || undefined;
        const limit = Math.min(1000, Math.max(1, Number(reqUrl.searchParams.get('limit') || 300)));
        const includeKeepalive = reqUrl.searchParams.get('includeKeepalive') === '1';
        const allEvents = store.queryEvents({ date, startDate, endDate, operatorId });
        const events = includeKeepalive
          ? allEvents
          : allEvents.filter((event) => event.actionType !== 'keepalive_recover');
        sendJson(res, 200, {
          ok: true,
          total: events.length,
          events: events.slice(0, limit),
        });
        return;
      }

      if (pathname === '/api/admin/reports/export' && req.method === 'GET') {
        const urlToken = reqUrl.searchParams.get('token');
        const auth = authenticateRequest(req, res, true, urlToken);
        if (!auth) return;
        const date = reqUrl.searchParams.get('date') || formatDateKey();
        const startDate = reqUrl.searchParams.get('startDate') || undefined;
        const endDate = reqUrl.searchParams.get('endDate') || undefined;
        const operatorId = reqUrl.searchParams.get('operatorId') || undefined;
        const kind = reqUrl.searchParams.get('kind') || 'kpi';
        const format = reqUrl.searchParams.get('format') || 'csv';

        const events = store.queryEvents({
          date: startDate || endDate ? undefined : date,
          startDate,
          endDate,
          operatorId,
        });
        const summary = computeOperatorKpi(events, store.getTeamRawState().kpiTargets);

        if (format === 'json') {
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': `attachment; filename="operator-${kind}-${date}.json"`,
          });
          res.end(JSON.stringify({ summary, events }, null, 2));
        } else if (kind === 'events') {
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="operator-events-${date}.csv"`,
          });
          res.end(exportOperatorEventsToCsv(events));
        } else {
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="operator-kpi-${date}.csv"`,
          });
          res.end(exportOperatorKpiToCsv(summary));
        }
        return;
      }

      // --- Remote Team Config & Push ---
      if (pathname === '/api/admin/config' && req.method === 'GET') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        sendJson(res, 200, { ok: true, ...store.getTeamRawState() });
        return;
      }

      if (pathname === '/api/admin/config' && req.method === 'PUT') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const body = await readJsonBody<{
          state?: Partial<AssistantStateBundle>;
          kpiTargets?: Partial<KpiTargetsConfig>;
          notice?: string;
          pushImmediately?: boolean;
          pushSections?: ConfigBundleSectionKey[];
          pushMode?: ConfigBundleImportMode;
          targetUserIds?: string[];
          targetStoreId?: string;
        }>(req);
        const saved = store.updateTeamRawState(body, auth.claims.displayName, auth.claims.sub);
        let pushedClients = 0;
        if (body.pushImmediately) {
          pushedClients = pushConfigToConnectedUsers({
            targetUserIds: body.targetUserIds,
            targetStoreId: body.targetStoreId,
            sections: body.pushSections,
            mode: body.pushMode || 'merge',
            pushedBy: auth.claims.displayName,
            notice: body.notice || '管理员远程更新了团队配置并已下发',
          });
        }
        sendJson(res, 200, { ok: true, ...saved, pushedClients });
        return;
      }

      if (pathname === '/api/admin/product-quick-tags' && req.method === 'GET') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        sendJson(res, 200, {
          ok: true,
          ...store.getProductQuickTags(),
          defaults: DEFAULT_PRODUCT_FIELD_QUICK_TAGS,
        });
        return;
      }

      if (pathname === '/api/admin/product-quick-tags' && req.method === 'PUT') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const body = await readJsonBody<{
          tags?: Record<string, unknown>;
          reset?: boolean;
          resetField?: string;
        }>(req);

        if (body.resetField !== undefined) {
          if (typeof body.resetField !== 'string' || !isProductQuickTagFieldKey(body.resetField)) {
            sendJson(res, 400, { ok: false, error: '无效的商品参数字段名 resetField' });
            return;
          }
          const saved = store.resetProductQuickTags(
            body.resetField as ProductQuickTagFieldKey,
            auth.claims.displayName,
          );
          sendJson(res, 200, { ok: true, ...saved });
          return;
        }

        if (body.reset === true) {
          const saved = store.resetProductQuickTags(undefined, auth.claims.displayName);
          sendJson(res, 200, { ok: true, ...saved });
          return;
        }

        if (!body.tags || typeof body.tags !== 'object' || Array.isArray(body.tags)) {
          sendJson(res, 400, { ok: false, error: '请提供合法的快捷标签映射 tags 对象' });
          return;
        }

        const saved = store.updateProductQuickTags(body.tags, auth.claims.displayName);
        sendJson(res, 200, { ok: true, ...saved });
        return;
      }

      if (pathname === '/api/admin/config/export-bundle' && req.method === 'POST') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const body = await readJsonBody<{
          sections?: ConfigBundleSectionKey[];
          includeApiKeys?: boolean;
        }>(req);
        const team = store.getTeamRawState();
        const bundle = parseOrExportBundle(team.state, body, auth.claims.displayName);
        sendJson(res, 200, { ok: true, bundle });
        return;
      }

      if (pathname === '/api/admin/config/import-bundle' && req.method === 'POST') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const body = await readJsonBody<{
          rawText?: string;
          bundle?: ConfigBundlePackage;
          mode?: ConfigBundleImportMode;
          selectedSections?: ConfigBundleSectionKey[];
          preserveLocalApiKeys?: boolean;
          pushImmediately?: boolean;
          targetUserIds?: string[];
        }>(req);

        let bundle = body.bundle;
        if (!bundle && body.rawText) {
          const parsed = parseConfigBundle(body.rawText);
          if (!parsed.ok) {
            sendJson(res, 400, { ok: false, error: parsed.error });
            return;
          }
          bundle = parsed.bundle;
        }
        if (!bundle) {
          sendJson(res, 400, { ok: false, error: '缺少有效配置包' });
          return;
        }

        const { teamConfig, summary } = store.importBundleToTeam(bundle, {
          mode: body.mode || 'merge',
          selectedSections: body.selectedSections,
          preserveLocalApiKeys: body.preserveLocalApiKeys,
          updatedBy: auth.claims.displayName,
        });

        let pushedClients = 0;
        if (body.pushImmediately) {
          pushedClients = pushConfigToConnectedUsers({
            targetUserIds: body.targetUserIds,
            sections: summary.appliedSections,
            mode: body.mode || 'merge',
            pushedBy: auth.claims.displayName,
            notice: '管理员导入配置包并同步推送',
          });
        }

        sendJson(res, 200, {
          ok: true,
          configVersion: teamConfig.configVersion,
          summary,
          state: teamConfig.state,
          pushedClients,
        });
        return;
      }

      if (pathname === '/api/admin/push-config' && req.method === 'POST') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const body = await readJsonBody<{
          targetUserIds?: string[];
          targetStoreId?: string;
          sections?: ConfigBundleSectionKey[];
          mode?: ConfigBundleImportMode;
          notice?: string;
        }>(req);
        const pushedClients = pushConfigToConnectedUsers({
          targetUserIds: body.targetUserIds,
          targetStoreId: body.targetStoreId,
          sections: body.sections,
          mode: body.mode || 'merge',
          pushedBy: auth.claims.displayName,
          notice: body.notice || '管理员远程同步了最新团队配置',
        });
        sendJson(res, 200, {
          ok: true,
          configVersion: store.getTeamRawState().configVersion,
          pushedClients,
        });
        return;
      }

      if (pathname === '/api/admin/notify' && req.method === 'POST') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const body = await readJsonBody<{
          targetUserIds?: string[];
          message?: string;
          level?: 'info' | 'warning';
          displayMode?: RemoteNoticeDisplayMode;
          autoCloseSeconds?: number;
        }>(req);
        const message = (body.message || '').trim();
        if (!message) {
          sendJson(res, 400, { ok: false, error: '提醒内容不能为空' });
          return;
        }
        const displayMode: RemoteNoticeDisplayMode =
          body.displayMode === 'fullscreen_danmaku' || body.displayMode === 'modal' || body.displayMode === 'toast'
            ? body.displayMode
            : body.level === 'warning'
              ? 'modal'
              : 'toast';
        const autoCloseSeconds =
          displayMode === 'toast'
            ? Math.max(3, Math.min(30, Number(body.autoCloseSeconds) || 8))
            : Math.max(0, Math.min(300, Number(body.autoCloseSeconds) || 0));
        const targetSet =
          body.targetUserIds && body.targetUserIds.length > 0 ? new Set(body.targetUserIds) : null;
        let sentCount = 0;
        const frame = JSON.stringify({
          type: 'REMOTE_NOTICE',
          payload: {
            id: generateId('notice'),
            message,
            level: body.level || 'info',
            from: auth.claims.displayName,
            timestamp: Date.now(),
            displayMode,
            autoCloseSeconds,
          },
        } satisfies CloudWsServerMessage);
        for (const c of operatorClients.values()) {
          if (targetSet && !targetSet.has(c.userId)) continue;
          if (c.socket.readyState === c.socket.OPEN) {
            c.socket.send(frame);
            sentCount += 1;
          }
        }
        sendJson(res, 200, { ok: true, sentCount });
        return;
      }

      const inspectOnlineMatch = pathname.match(/^\/api\/admin\/online\/([^/]+)\/inspect$/);
      if (inspectOnlineMatch && req.method === 'POST') {
        const auth = authenticateRequest(req, res, true);
        if (!auth) return;
        const targetUserId = decodeURIComponent(inspectOnlineMatch[1]);
        const body = await readJsonBody<{ mode?: OperatorInspectMode }>(req);
        const mode: OperatorInspectMode =
          body.mode === 'tabs' || body.mode === 'screen' || body.mode === 'both'
            ? body.mode
            : 'both';

        const isSuperAdmin = auth.claims.sub === SUPER_ADMIN_ID;
        const callerUser = store.findUserById(auth.claims.sub);
        const callerPerms = normalizeAdminPermissions(
          callerUser?.adminPermissions,
          isSuperAdmin,
        );
        if ((mode === 'screen' || mode === 'both') && !callerPerms.canInspectScreen) {
          sendJson(res, 403, {
            ok: false,
            error: '当前管理员账号未开通“查看员工浏览器画面”权限，请联系超级管理员在账号管理中授权',
          });
          return;
        }
        if ((mode === 'tabs' || mode === 'both') && !callerPerms.canInspectTabs) {
          sendJson(res, 403, {
            ok: false,
            error: '当前管理员账号未开通“查看员工网页标签”权限，请联系超级管理员在账号管理中授权',
          });
          return;
        }
        const globalDouyinOnly = store.getInspectPolicy().douyinOnly;
        const douyinOnly = isSuperAdmin
          ? globalDouyinOnly
          : Boolean(globalDouyinOnly || callerPerms.inspectDouyinOnly);

        let targetClient: ConnectedOperatorClient | null = null;
        let hasWorkbenchOnly = false;
        for (const client of operatorClients.values()) {
          if (client.userId !== targetUserId || client.socket.readyState !== client.socket.OPEN) {
            continue;
          }
          if (client.online.clientType === 'extension') {
            if (
              !targetClient ||
              client.online.lastHeartbeatAt > targetClient.online.lastHeartbeatAt
            ) {
              targetClient = client;
            }
          } else {
            hasWorkbenchOnly = true;
          }
        }

        if (!targetClient) {
          if (hasWorkbenchOnly) {
            sendJson(res, 400, {
              ok: false,
              error: '该员工当前使用的是本地工作台，仅 Chrome 插件支持远程巡检浏览器标签与画面',
            });
          } else {
            sendJson(res, 404, { ok: false, error: '该员工当前不在线或连接已断开' });
          }
          return;
        }

        const requestId = generateId('inspect');
        try {
          const inspectResult = await new Promise<OperatorInspectResult>((resolveInspect, rejectInspect) => {
            const timer = setTimeout(() => {
              pendingInspectRequests.delete(requestId);
              rejectInspect(
                new Error(
                  '员工端未在 12 秒内响应巡检请求（可能正在使用旧版插件，请让员工更新并重新加载最新版插件）',
                ),
              );
            }, 12_000);
            pendingInspectRequests.set(requestId, {
              targetUserId: targetClient!.userId,
              resolve: resolveInspect,
              reject: rejectInspect,
              timer,
            });
            targetClient!.socket.send(
              JSON.stringify({
                type: 'REMOTE_INSPECT_REQUEST',
                payload: {
                  requestId,
                  mode,
                  douyinOnly,
                  requestedBy: auth.claims.displayName,
                  timestamp: Date.now(),
                },
              } satisfies CloudWsServerMessage),
            );
          });
          let sanitizedResult: OperatorInspectResult = {
            ...inspectResult,
            userId: targetClient.userId,
            displayName: targetClient.displayName,
            douyinOnly,
          };
          if (douyinOnly) {
            const keptTabs = sanitizedResult.tabs.filter(
              (tab) => tab.isDouyin || isDouyinInspectUrl(tab.url),
            );
            const strippedTabs = sanitizedResult.tabs.length - keptTabs.length;
            const prevMasked = sanitizedResult.maskedTabCount ?? 0;
            const activeIsDouyin = sanitizedResult.activeTabUrl
              ? isDouyinInspectUrl(sanitizedResult.activeTabUrl)
              : false;
            const shouldBlockShot =
              Boolean(sanitizedResult.screenshotDataUrl) &&
              (Boolean(sanitizedResult.screenshotBlocked) || !activeIsDouyin);
            sanitizedResult = {
              ...sanitizedResult,
              tabs: keptTabs,
              maskedTabCount: prevMasked + strippedTabs,
              ...(sanitizedResult.activeTabUrl && !activeIsDouyin
                ? {
                    activeTabTitle: '非抖音页面（已自动屏蔽）',
                    activeTabUrl: undefined,
                  }
                : {}),
              ...(shouldBlockShot
                ? {
                    screenshotDataUrl: undefined,
                    screenshotBlocked: true,
                    screenshotError:
                      '员工当前处于非抖音页面或旧版插件不支持隐私过滤，已自动屏蔽画面，禁止查看',
                  }
                : {}),
            };
          }
          sendJson(res, 200, {
            ok: true,
            result: sanitizedResult,
          });
        } catch (err) {
          sendJson(res, 504, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      if (
        await handleAudioAndAsrRoutes({
          req,
          res,
          pathname,
          reqUrl,
          store,
          asrPool,
          audioSessionsStore,
          audioAnalysisJobs,
          inFlightAudioChunks,
          audioChatExecutor: options.audioChatExecutor,
          authenticateRequest,
          sendJson,
          readJsonBody,
          isPayloadTooLargeError: (err) => err instanceof PayloadTooLargeError,
          pushConfigToConnectedUsers,
        })
      ) {
        return;
      }

      // --- Static Cloud Admin Web UI ---
      if (req.method === 'GET' && !pathname.startsWith('/api/') && !pathname.startsWith('/ws/')) {
        const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const baseDir = resolve(adminDistDir);
        const resolved = resolve(baseDir, relPath);
        if (resolved !== baseDir && !resolved.startsWith(baseDir + sep)) {
          sendJson(res, 403, { ok: false, error: 'Forbidden' });
          return;
        }
        const isTargetFile = existsSync(resolved) && statSync(resolved).isFile();
        const fileToServe = isTargetFile ? resolved : resolve(baseDir, 'index.html');
        if (!existsSync(fileToServe) || !statSync(fileToServe).isFile()) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(
            '<html><body><h3>老板运营管理后台尚未构建</h3><p>请运行 <code>pnpm build:cloud-admin</code> 后刷新页面。</p></body></html>',
          );
          return;
        }
        const ext = extname(fileToServe);
        res.writeHead(200, { 'Content-Type': MIME_MAP[ext] || 'application/octet-stream' });
        res.end(readFileSync(fileToServe));
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not Found' });
    } catch (err) {
      if (err instanceof PayloadTooLargeError || (err as { status?: number })?.status === 413) {
        sendJson(res, 413, {
          ok: false,
          error: err instanceof Error ? err.message : '请求体过大',
        });
        return;
      }
      if (err instanceof SyntaxError || err instanceof URIError) {
        sendJson(res, 400, {
          ok: false,
          error: err instanceof URIError ? '请求路径编码无效' : '请求体不是合法 JSON',
        });
        return;
      }
      sendJson(res, 500, {
        ok: false,
        error: err instanceof Error ? err.message : 'Internal Server Error',
      });
    }
  });

  // --- WebSocket Channels (/ws/cloud & /ws/admin) ---
  const wss = new WebSocketServer({ server });
  const aliveMap = new WeakMap<WebSocket, boolean>();

  const wsHeartbeatTimer = setInterval(() => {
    for (const sock of wss.clients) {
      if (aliveMap.get(sock) === false) {
        sock.terminate();
        continue;
      }
      aliveMap.set(sock, false);
      try {
        sock.ping();
      } catch {
        sock.terminate();
      }
    }
  }, 25_000);

  const maybeRunAutoDailyDigest = () => {
    try {
      const cfg = store.getDailyDigestConfig();
      if (!cfg.enabled) return;
      const now = new Date();
      const nowMinutes = now.getHours() * 60 + now.getMinutes();
      const scheduledMinutes = cfg.runHour * 60 + cfg.runMinute;
      const yesterday = formatDateKey(Date.now() - 86_400_000);
      const today = formatDateKey();

      // Catch-up: if yesterday has livestream data and no digest yet, generate it automatically
      if (!store.getDailyDigest(yesterday)) {
        const hasYesterdayData =
          store.queryTopicRecords({ date: yesterday }).length > 0 ||
          store.queryLiveMetrics({ date: yesterday }).length > 0;
        if (hasYesterdayData) {
          const generated = store.generateDailyDigest(yesterday, '每日自动复盘', 'auto');
          store.updateDailyDigestConfig({ lastAutoRunDate: yesterday }, 'auto_scheduler');
          console.log(`[cloud-server] 已自动补生成昨日 (${yesterday}) 直播复盘与暖场推荐`);
          if (cfg.notifyWebhookUrl?.trim()) {
            void sendDailyDigestWebhook(generated, cfg, true);
          }
        }
      }

      // Scheduled daily trigger
      const targetDate = cfg.runHour < 6 ? yesterday : today;
      if (nowMinutes >= scheduledMinutes && cfg.lastAutoRunDate !== targetDate) {
        const hasTargetData =
          store.queryTopicRecords({ date: targetDate }).length > 0 ||
          store.queryLiveMetrics({ date: targetDate }).length > 0;
        if (hasTargetData) {
          const generated = store.generateDailyDigest(targetDate, '每日自动复盘', 'auto');
          store.updateDailyDigestConfig({ lastAutoRunDate: targetDate }, 'auto_scheduler');
          console.log(`[cloud-server] 已自动生成 ${targetDate} 每日直播复盘与暖场推荐`);
          if (cfg.notifyWebhookUrl?.trim()) {
            void sendDailyDigestWebhook(generated, cfg, true);
          }
        }
      }
    } catch (err) {
      console.error('[cloud-server] 每日自动复盘任务执行异常:', err);
    }
  };
  const dailyDigestStartupTimer = setTimeout(maybeRunAutoDailyDigest, 4_000);
  const dailyDigestIntervalTimer = setInterval(maybeRunAutoDailyDigest, 60_000);

  wss.on('connection', (socket, req) => {
    aliveMap.set(socket, true);
    socket.on('pong', () => {
      aliveMap.set(socket, true);
    });

    const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    const pathname = reqUrl.pathname;
    const token = reqUrl.searchParams.get('token') || extractBearerToken(req);
    const verified = verifyToken(token, store.jwtSecret);
    if (!verified.valid) {
      socket.close(4001, 'Unauthorized');
      return;
    }
    const user = store.findUserById(verified.claims.sub);
    if (!user || !user.enabled) {
      socket.close(4003, 'Forbidden');
      return;
    }
    if ((user.tokenVersion ?? 0) !== (verified.claims.tv ?? 0)) {
      socket.close(4001, 'Token revoked');
      return;
    }

    if (pathname === '/ws/admin') {
      if (user.role !== 'admin') {
        socket.close(4003, 'Admin required');
        return;
      }
      adminSockets.set(socket, user.id);
      socket.send(
        JSON.stringify({
          type: 'ONLINE_SNAPSHOT',
          payload: getOnlineOperators(),
        } satisfies CloudWsServerMessage),
      );
      socket.on('close', () => {
        adminSockets.delete(socket);
      });
      return;
    }

    if (pathname !== '/ws/cloud') {
      socket.close(4004, 'Unknown WS path');
      return;
    }

    const clientType =
      reqUrl.searchParams.get('clientType') === 'extension' ? 'extension' : 'workbench';
    const now = Date.now();
    const clientInfo: ConnectedOperatorClient = {
      socket,
      userId: user.id,
      username: user.username,
      displayName: user.displayName,
      online: {
        userId: user.id,
        username: user.username,
        displayName: user.displayName,
        clientType,
        roomId: '',
        roomTitle: '等待打开直播间',
        storeName: '默认店铺',
        roleMode: 'admin',
        connectedAt: now,
        lastHeartbeatAt: now,
        idleSeconds: 0,
        sessionOps: 0,
        sessionWarmups: 0,
        sessionReplies: 0,
        configVersion: 0,
      },
    };

    operatorClients.set(socket, clientInfo);
    broadcastOnlineSnapshot();

    socket.on('message', (raw) => {
      aliveMap.set(socket, true);
      try {
        const msg = JSON.parse(String(raw)) as CloudWsClientMessage;
        if (msg.type === 'PING') {
          socket.send(JSON.stringify({ type: 'PONG', payload: Date.now() }));
          return;
        }
        if (msg.type === 'CLIENT_HEARTBEAT') {
          const p = msg.payload;
          const prevStoreName = (clientInfo.online.storeName || '').trim();
          const nextStoreName = (p.storeName || '').trim();
          const storeChanged = Boolean(
            prevStoreName && nextStoreName && prevStoreName !== nextStoreName,
          );
          const explicitEmptyAavid =
            typeof p.detectedQianchuanAavid === 'string' && !p.detectedQianchuanAavid.trim();
          const incomingAavid =
            typeof p.detectedQianchuanAavid === 'string' && p.detectedQianchuanAavid.trim()
              ? p.detectedQianchuanAavid.trim().slice(0, 64)
              : undefined;
          const incomingRoomId =
            typeof p.detectedQianchuanRoomId === 'string' && p.detectedQianchuanRoomId.trim()
              ? p.detectedQianchuanRoomId.trim().slice(0, 64)
              : undefined;

          let detectedQianchuanAavid: string | undefined;
          let detectedQianchuanRoomId: string | undefined;
          if (incomingAavid) {
            detectedQianchuanAavid = incomingAavid;
            detectedQianchuanRoomId =
              incomingRoomId ?? (storeChanged ? undefined : clientInfo.detectedQianchuanRoomId);
          } else if (storeChanged || explicitEmptyAavid) {
            detectedQianchuanAavid = undefined;
            detectedQianchuanRoomId = undefined;
          } else {
            detectedQianchuanAavid = clientInfo.detectedQianchuanAavid;
            detectedQianchuanRoomId = incomingRoomId ?? clientInfo.detectedQianchuanRoomId;
          }
          clientInfo.detectedQianchuanAavid = detectedQianchuanAavid;
          clientInfo.detectedQianchuanRoomId = detectedQianchuanRoomId;

          const {
            detectedQianchuanAavid: _prevDetectedAavid,
            detectedQianchuanRoomId: _prevDetectedRoomId,
            ...onlineBase
          } = clientInfo.online;
          clientInfo.online = {
            ...onlineBase,
            clientType: p.clientType || clientInfo.online.clientType,
            roomId: p.roomId,
            roomTitle: p.roomTitle,
            storeName: p.storeName,
            roleMode: p.roleMode,
            lastHeartbeatAt: Date.now(),
            idleSeconds: p.idleSeconds,
            configVersion: p.configVersion,
            sessionOps: p.sessionOps,
            sessionWarmups: p.sessionWarmups,
            sessionReplies: p.sessionReplies,
            ...(p.appVersion ? { appVersion: p.appVersion } : {}),
            ...(p.buildId ? { buildId: p.buildId } : {}),
            ...(p.lastActionAt ? { lastActionAt: p.lastActionAt } : {}),
            ...(p.lastActionText ? { lastActionText: p.lastActionText } : {}),
            ...(detectedQianchuanAavid ? { detectedQianchuanAavid } : {}),
            ...(detectedQianchuanRoomId ? { detectedQianchuanRoomId } : {}),
          };
          broadcastOnlineSnapshot();

          const effective = store.buildEffectiveBundleForUser(user.id, {
            sections: ALL_BUNDLE_SECTION_KEYS,
            includeApiKeys: true,
          });
          const clientVer = Number(p.configVersion || 0);
          const nowTs = Date.now();
          if (
            clientVer !== effective.configVersion &&
            nowTs - (clientInfo.lastAutoPushAt || 0) >= 15_000 &&
            socket.readyState === socket.OPEN
          ) {
            clientInfo.lastAutoPushAt = nowTs;
            const catchupMsg: CloudWsServerMessage = {
              type: 'REMOTE_CONFIG_PUSH',
              payload: {
                configVersion: effective.configVersion,
                mode: store.getLastPushMode(),
                bundle: effective.bundle,
                forceRoleMode: effective.forceRoleMode,
                assignedStoreId: effective.assignedStoreId,
                kpiTargets: effective.kpiTargets,
                pushedBy: '云端自动补同步',
                notice: `检测到配置已更新至 v${effective.configVersion}，已自动同步最新话术与暖场库`,
              },
            };
            socket.send(JSON.stringify(catchupMsg));
          }
        } else if (msg.type === 'CLIENT_EVENT') {
          const ev: OperatorActionEvent = {
            ...msg.payload,
            id: msg.payload.id || generateId('kpi'),
            date: msg.payload.date || formatDateKey(msg.payload.timestamp || Date.now()),
            operatorId: user.id,
            operatorName: user.displayName,
            roomTitle: clipEventText(msg.payload.roomTitle, 500) ?? '',
            ...(msg.payload.storeName !== undefined
              ? { storeName: clipEventText(msg.payload.storeName, 500) }
              : {}),
            ...(msg.payload.textPreview !== undefined
              ? { textPreview: clipEventText(msg.payload.textPreview, 500) }
              : {}),
            ...(msg.payload.commentText !== undefined
              ? { commentText: clipEventText(msg.payload.commentText, 500) }
              : {}),
            ...(msg.payload.commentAuthor !== undefined
              ? { commentAuthor: clipEventText(msg.payload.commentAuthor, 500) }
              : {}),
          };
          const { accepted } = store.appendEvents([ev]);
          if (accepted.length > 0) {
            const cEv = accepted[0];
            clientInfo.online.lastHeartbeatAt = Date.now();
            clientInfo.online.roomId = cEv.roomId || clientInfo.online.roomId;
            clientInfo.online.roomTitle = cEv.roomTitle || clientInfo.online.roomTitle;
            clientInfo.online.storeName = cEv.storeName || clientInfo.online.storeName;
            clientInfo.online.roleMode = cEv.roleMode || clientInfo.online.roleMode;
            if (isActiveOperatorAction(cEv.actionType)) {
              clientInfo.online.lastActionAt = cEv.timestamp;
              clientInfo.online.lastActionText = cEv.textPreview || cEv.actionType;
              clientInfo.online.idleSeconds = 0;
              clientInfo.online.sessionOps += 1;
              if (cEv.actionType === 'warmup_fill') clientInfo.online.sessionWarmups += 1;
              if (cEv.actionType === 'reply_fill') clientInfo.online.sessionReplies += 1;
            }
            broadcastToAdmins({ type: 'EVENT_LIVE', payload: cEv });
            broadcastOnlineSnapshot();
          }
        } else if (msg.type === 'CONFIG_ACK') {
          clientInfo.online.configVersion = msg.payload.configVersion;
          broadcastOnlineSnapshot();
        } else if (msg.type === 'CLIENT_INSPECT_RESULT') {
          const pending = pendingInspectRequests.get(msg.payload.requestId);
          if (pending && pending.targetUserId === clientInfo.userId) {
            clearTimeout(pending.timer);
            pendingInspectRequests.delete(msg.payload.requestId);
            pending.resolve(msg.payload);
          }
        }
      } catch {
        // ignore invalid WS payload
      }
    });

    socket.on('close', () => {
      operatorClients.delete(socket);
      broadcastOnlineSnapshot();
    });
  });

  return {
    server,
    wss,
    store,
    asrPool,
    audioSessionsStore,
    start: () =>
      new Promise<{ host: string; port: number }>((resolveStart) => {
        server.listen(port, host, () => {
          const addr = server.address();
          const actualPort = typeof addr === 'object' && addr ? addr.port : port;
          resolveStart({ host, port: actualPort });
        });
      }),
    close: () =>
      new Promise<void>((resolveClose) => {
        clearInterval(wsHeartbeatTimer);
        clearTimeout(dailyDigestStartupTimer);
        clearInterval(dailyDigestIntervalTimer);
        for (const pending of pendingInspectRequests.values()) {
          clearTimeout(pending.timer);
          pending.reject(new Error('服务已关闭'));
        }
        pendingInspectRequests.clear();
        for (const client of wss.clients) {
          client.terminate();
        }
        server.closeAllConnections?.();
        wss.close(() => {
          server.close(() => resolveClose());
        });
      }),
  };
}

function parseOrExportBundle(
  state: AssistantStateBundle,
  body: { sections?: ConfigBundleSectionKey[]; includeApiKeys?: boolean },
  exportedBy: string,
): ConfigBundlePackage {
  return exportConfigBundle(state, {
    sections: body.sections,
    includeApiKeys: body.includeApiKeys,
    exportedBy,
  });
}

// PM2 / 宝塔 Node 项目管理器通过容器脚本拉起，process.argv[1] 不是本文件，故额外识别这些环境
const isEntrypoint =
  (Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href) ||
  process.env.pm_id !== undefined ||
  process.env.CLOUD_FORCE_START === '1';

if (isEntrypoint) {
  const app = createCloudServer();
  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
  app.start().then(({ host, port }) => {
    console.log(`${APP_FULL_TITLE} 云端团队后端已启动: http://${host}:${port}`);
    console.log(`云端数据目录: ${app.store.dataDir}`);
  });
}
