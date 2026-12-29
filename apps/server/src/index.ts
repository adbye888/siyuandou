import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  ALL_BUNDLE_SECTION_KEYS,
  APP_FULL_TITLE,
  APP_SEMVER,
  applyConfigBundleImport,
  classifyFillActionType,
  computeOperatorKpi,
  exportConfigBundle,
  exportFaqsToCsv,
  exportOperatorEventsToCsv,
  exportOperatorKpiToCsv,
  exportTopicsToCsv,
  exportTopicsToMarkdown,
  extractUserContext,
  formatDateKey,
  generateId,
  matchStoreForRoom,
  parseConfigBundle,
  parseFaqCsv,
  parseFaqText,
  previewConfigBundleImport,
  summarizeLlmMetrics,
  summarizeTopics,
  type AssistantStateBundle,
  type BridgeWsMessage,
  type CommentItem,
  type ConfigBundleImportMode,
  type ConfigBundlePackage,
  type ConfigBundleSectionKey,
  type FaqItem,
  type KnowledgeDocItem,
  type LlmConfig,
  type LlmProfile,
  type OperatorActionEvent,
  type OperatorActionType,
  type ProductItem,
  type QuickScriptItem,
  type ReminderRule,
  type RoomStatus,
  type StreamKeepaliveStatus,
  type UserContextTurn,
  type WarmupTopicItem,
} from '@douyin-assistant/shared';
import { CloudBridgeManager, sanitizeUnauthorizedAutoSend } from './cloud-bridge.js';
import { KpiLocalStorage } from './kpi-storage.js';
import { NodeLlmClient } from './llm-client.js';
import { LocalDataStorage } from './storage.js';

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

class PayloadTooLargeError extends Error {
  constructor(message = 'Payload too large') {
    super(message);
    this.name = 'PayloadTooLargeError';
  }
}

function isAllowedOrigin(origin: string): boolean {
  return (
    origin.startsWith('chrome-extension://') ||
    /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(origin)
  );
}

function sanitizeDateParam(raw: string | null): string {
  return raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : formatDateKey();
}

function isExistingFile(filePath: string): boolean {
  try {
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function setCors(req: IncomingMessage, res: ServerResponse): { originAllowed: boolean } {
  const origin = req.headers.origin;
  if (!origin) {
    return { originAllowed: true };
  }
  res.setHeader('Vary', 'Origin');
  if (isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    return { originAllowed: true };
  }
  return { originAllowed: false };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(payload);
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 5 * 1024 * 1024) {
      throw new PayloadTooLargeError('请求体超过 5MB 大小限制');
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {} as T;
  return JSON.parse(text) as T;
}

export interface ServerOptions {
  host?: string;
  port?: number;
  dataDir?: string;
  workbenchDistDir?: string;
}

export function createAppServer(options: ServerOptions = {}) {
  const host = options.host || process.env.HOST || '127.0.0.1';
  const port = options.port ?? Number(process.env.PORT || 3880);
  const dataDir = options.dataDir || process.env.DATA_DIR || resolve(REPO_ROOT, 'data');
  const workbenchDistDir =
    options.workbenchDistDir ||
    process.env.WORKBENCH_DIST_DIR ||
    resolve(REPO_ROOT, 'apps/workbench/dist');

  const storage = new LocalDataStorage(dataDir);
  const kpiStorage = new KpiLocalStorage(storage.logsDir);
  const llmClient = new NodeLlmClient();
  const startedAt = Date.now();
  const sessionId = generateId('sess');

  let latestRoomStatus: RoomStatus = {
    connected: false,
    roomId: '',
    roomTitle: '等待插件连接抖音直播间',
    url: '',
    lastUpdated: 0,
  };
  let latestKeepaliveStatus: StreamKeepaliveStatus | null = null;
  let lastAutoMatchedRoomKey = '';
  let lastInteractionAt = Date.now();

  const extensionSockets = new Set<WebSocket>();
  const workbenchSockets = new Set<WebSocket>();

  const safeWsSend = (sock: WebSocket, raw: string) => {
    if (sock.readyState !== sock.OPEN) return;
    try {
      sock.send(raw);
    } catch {
      // ignore send errors on closing sockets
    }
  };

  const broadcastTo = (targets: Set<WebSocket>, msg: BridgeWsMessage) => {
    const raw = JSON.stringify(msg);
    for (const sock of targets) {
      safeWsSend(sock, raw);
    }
  };

  const cloudBridge = new CloudBridgeManager({
    storage,
    kpiStorage,
    getRuntimeInfo: () => ({
      roomId: latestRoomStatus.roomId || '',
      roomTitle: latestRoomStatus.roomTitle || '未知直播间',
      idleSeconds: Math.round((Date.now() - lastInteractionAt) / 1000),
    }),
    onStateApplied: (savedState) => {
      broadcastTo(extensionSockets, { type: 'STATE_UPDATED', payload: savedState });
      broadcastTo(workbenchSockets, { type: 'STATE_UPDATED', payload: savedState });
    },
    onNotice: (notice) => {
      broadcastTo(workbenchSockets, { type: 'CLOUD_NOTICE', payload: notice });
      broadcastTo(extensionSockets, { type: 'CLOUD_NOTICE', payload: notice });
    },
    onStatusChange: (status) => {
      broadcastTo(workbenchSockets, { type: 'CLOUD_STATUS', payload: status });
      broadcastTo(extensionSockets, { type: 'CLOUD_STATUS', payload: status });
    },
  });

  const recordOperatorEvent = (patch: {
    id?: string;
    actionType: OperatorActionType;
    source?: string;
    textPreview?: string;
    commentId?: string;
    commentAuthor?: string;
    commentText?: string;
    responseLatencyMs?: number;
  }): OperatorActionEvent => {
    const st = storage.loadState();
    const activeStore = st.stores.find((s) => s.id === st.activeStoreId);
    const identity = cloudBridge.getOperatorIdentity();
    const now = Date.now();
    const ev = cloudBridge.enqueueEvent({
      id: patch.id || generateId('kpi'),
      timestamp: now,
      date: formatDateKey(now),
      sessionId,
      operatorId: identity.operatorId,
      operatorName: identity.operatorName,
      storeId: st.activeStoreId,
      storeName: activeStore?.name || '默认店铺',
      roomId: latestRoomStatus.roomId || 'local',
      roomTitle: latestRoomStatus.roomTitle || '本地直播工作台',
      roleMode: st.roleMode,
      actionType: patch.actionType,
      source: patch.source,
      textPreview: patch.textPreview,
      commentId: patch.commentId,
      commentAuthor: patch.commentAuthor,
      commentText: patch.commentText,
      responseLatencyMs: patch.responseLatencyMs,
    });
    broadcastTo(workbenchSockets, { type: 'OPERATOR_KPI_EVENT', payload: ev });
    return ev;
  };

  const server = createServer(async (req, res) => {
    const { originAllowed } = setCors(req, res);
    if (req.method === 'OPTIONS') {
      if (!originAllowed) {
        sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
        return;
      }
      res.writeHead(204);
      res.end();
      return;
    }

    let reqUrl: URL;
    try {
      reqUrl = new URL(req.url || '/', `http://${host}:${port}`);
    } catch {
      sendJson(res, 400, { ok: false, error: '无效的请求 URL' });
      return;
    }
    const pathname = reqUrl.pathname;

    if (pathname.startsWith('/api/') && !originAllowed) {
      sendJson(res, 403, { ok: false, error: '不允许的请求来源 (Origin)' });
      return;
    }

    try {
      // --- API Routes ---
      if (pathname === '/api/health' && req.method === 'GET') {
        sendJson(res, 200, {
          ok: true,
          appName: APP_FULL_TITLE,
          version: APP_SEMVER,
          host,
          port,
          uptimeSec: Math.round((Date.now() - startedAt) / 1000),
          extensionConnected: extensionSockets.size > 0,
          workbenchClients: workbenchSockets.size,
          roomStatus: latestRoomStatus,
        });
        return;
      }

      if (pathname === '/api/stores' && req.method === 'GET') {
        const st = storage.loadState();
        sendJson(res, 200, {
          activeStoreId: st.activeStoreId,
          autoSwitchStoreByRoom: st.autoSwitchStoreByRoom,
          stores: st.stores,
        });
        return;
      }

      if (pathname === '/api/stores/switch' && req.method === 'POST') {
        const body = await readJsonBody<{ storeId?: string }>(req);
        if (!body.storeId) {
          sendJson(res, 400, { ok: false, error: '缺少 storeId' });
          return;
        }
        const saved = storage.switchStore(body.storeId);
        broadcastTo(extensionSockets, { type: 'STATE_UPDATED', payload: saved });
        broadcastTo(workbenchSockets, { type: 'STATE_UPDATED', payload: saved });
        sendJson(res, 200, saved);
        return;
      }

      if (pathname === '/api/stores/bind-current-room' && req.method === 'POST') {
        const body = await readJsonBody<{
          storeId?: string;
          bindBy?: 'roomId' | 'title' | 'both';
        }>(req);
        const st = storage.loadState();
        const targetId = body.storeId || st.activeStoreId;
        const saved = storage.bindRoomToStore(
          targetId,
          latestRoomStatus,
          body.bindBy || 'both',
        );
        broadcastTo(extensionSockets, { type: 'STATE_UPDATED', payload: saved });
        broadcastTo(workbenchSockets, { type: 'STATE_UPDATED', payload: saved });
        sendJson(res, 200, saved);
        return;
      }

      if (pathname === '/api/state' && req.method === 'GET') {
        sendJson(res, 200, storage.loadState());
        return;
      }

      if (pathname === '/api/state' && req.method === 'PUT') {
        const body = await readJsonBody<AssistantStateBundle>(req);
        const saved = storage.saveState(
          body,
          (merged) => sanitizeUnauthorizedAutoSend(merged, cloudBridge.getCurrentUser()).state,
        );
        broadcastTo(extensionSockets, { type: 'STATE_UPDATED', payload: saved });
        broadcastTo(workbenchSockets, { type: 'STATE_UPDATED', payload: saved });
        sendJson(res, 200, saved);
        return;
      }

      if (pathname === '/api/faqs' && req.method === 'GET') {
        sendJson(res, 200, storage.loadState().faqs);
        return;
      }

      if (pathname === '/api/faqs' && req.method === 'PUT') {
        const faqs = await readJsonBody<FaqItem[]>(req);
        if (!Array.isArray(faqs)) {
          sendJson(res, 400, { ok: false, error: 'faqs 必须是数组' });
          return;
        }
        storage.saveFaqs(faqs);
        const nextState = storage.loadState();
        broadcastTo(extensionSockets, { type: 'STATE_UPDATED', payload: nextState });
        broadcastTo(workbenchSockets, { type: 'STATE_UPDATED', payload: nextState });
        sendJson(res, 200, faqs);
        return;
      }

      if (pathname === '/api/faqs/import' && req.method === 'POST') {
        const body = await readJsonBody<{
          format?: 'csv' | 'txt' | 'json';
          content?: string;
          mode?: 'append' | 'replace';
        }>(req);
        const content = body.content || '';
        const parsed =
          body.format === 'csv' ? parseFaqCsv(content) : parseFaqText(content);
        if (parsed.length === 0) {
          sendJson(res, 400, { ok: false, error: '未能解析出有效 FAQ 条目' });
          return;
        }
        const current = storage.loadState().faqs;
        const nextFaqs = body.mode === 'replace' ? parsed : [...parsed, ...current];
        storage.saveFaqs(nextFaqs);
        const nextState = storage.loadState();
        broadcastTo(extensionSockets, { type: 'STATE_UPDATED', payload: nextState });
        broadcastTo(workbenchSockets, { type: 'STATE_UPDATED', payload: nextState });
        sendJson(res, 200, { ok: true, importedCount: parsed.length, faqs: nextFaqs });
        return;
      }

      if (pathname === '/api/faqs/export' && req.method === 'GET') {
        const format = reqUrl.searchParams.get('format') || 'csv';
        const faqs = storage.loadState().faqs;
        if (format === 'json') {
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': 'attachment; filename="douyin-faqs.json"',
          });
          res.end(JSON.stringify(faqs, null, 2));
        } else {
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="douyin-faqs.csv"',
          });
          res.end(exportFaqsToCsv(faqs));
        }
        return;
      }

      if (pathname === '/api/products' && req.method === 'GET') {
        sendJson(res, 200, storage.loadState().products);
        return;
      }

      if (pathname === '/api/products' && req.method === 'PUT') {
        const products = await readJsonBody<ProductItem[]>(req);
        if (!Array.isArray(products)) {
          sendJson(res, 400, { ok: false, error: 'products 必须是数组' });
          return;
        }
        storage.saveProducts(products);
        const nextState = storage.loadState();
        broadcastTo(extensionSockets, { type: 'STATE_UPDATED', payload: nextState });
        broadcastTo(workbenchSockets, { type: 'STATE_UPDATED', payload: nextState });
        sendJson(res, 200, products);
        return;
      }

      if (pathname === '/api/knowledge' && req.method === 'GET') {
        sendJson(res, 200, storage.loadState().knowledgeDocs);
        return;
      }

      if (pathname === '/api/knowledge' && req.method === 'PUT') {
        const docs = await readJsonBody<KnowledgeDocItem[]>(req);
        if (!Array.isArray(docs)) {
          sendJson(res, 400, { ok: false, error: 'knowledgeDocs 必须是数组' });
          return;
        }
        storage.saveKnowledgeDocs(docs);
        const nextState = storage.loadState();
        broadcastTo(extensionSockets, { type: 'STATE_UPDATED', payload: nextState });
        broadcastTo(workbenchSockets, { type: 'STATE_UPDATED', payload: nextState });
        sendJson(res, 200, docs);
        return;
      }

      if (pathname === '/api/scripts' && req.method === 'GET') {
        sendJson(res, 200, storage.loadState().scripts);
        return;
      }

      if (pathname === '/api/scripts' && req.method === 'PUT') {
        const scripts = await readJsonBody<QuickScriptItem[]>(req);
        if (!Array.isArray(scripts)) {
          sendJson(res, 400, { ok: false, error: 'scripts 必须是数组' });
          return;
        }
        storage.saveScripts(scripts);
        const nextState = storage.loadState();
        broadcastTo(extensionSockets, { type: 'STATE_UPDATED', payload: nextState });
        broadcastTo(workbenchSockets, { type: 'STATE_UPDATED', payload: nextState });
        sendJson(res, 200, scripts);
        return;
      }

      if (pathname === '/api/warmups' && req.method === 'GET') {
        sendJson(res, 200, storage.loadState().warmups);
        return;
      }

      if (pathname === '/api/warmups' && req.method === 'PUT') {
        const warmups = await readJsonBody<WarmupTopicItem[]>(req);
        if (!Array.isArray(warmups)) {
          sendJson(res, 400, { ok: false, error: 'warmups 必须是数组' });
          return;
        }
        storage.saveWarmups(warmups);
        const nextState = storage.loadState();
        broadcastTo(extensionSockets, { type: 'STATE_UPDATED', payload: nextState });
        broadcastTo(workbenchSockets, { type: 'STATE_UPDATED', payload: nextState });
        sendJson(res, 200, warmups);
        return;
      }

      if (pathname === '/api/reminders' && req.method === 'GET') {
        sendJson(res, 200, storage.loadState().reminders);
        return;
      }

      if (pathname === '/api/reminders' && req.method === 'PUT') {
        const reminders = await readJsonBody<ReminderRule[]>(req);
        if (!Array.isArray(reminders)) {
          sendJson(res, 400, { ok: false, error: 'reminders 必须是数组' });
          return;
        }
        storage.saveReminders(reminders);
        const nextState = storage.loadState();
        broadcastTo(extensionSockets, { type: 'STATE_UPDATED', payload: nextState });
        broadcastTo(workbenchSockets, { type: 'STATE_UPDATED', payload: nextState });
        sendJson(res, 200, reminders);
        return;
      }

      if (pathname === '/api/config' && req.method === 'GET') {
        const st = storage.loadState();
        sendJson(res, 200, {
          llmConfig: st.llmConfig,
          filterConfig: st.filterConfig,
          idleWarmupConfig: st.idleWarmupConfig,
          selectors: st.selectors,
        });
        return;
      }

      if (pathname === '/api/config' && req.method === 'PUT') {
        const body = await readJsonBody<Partial<AssistantStateBundle>>(req);
        const saved = storage.saveState(
          { ...storage.loadState(), ...body },
          (merged) => sanitizeUnauthorizedAutoSend(merged, cloudBridge.getCurrentUser()).state,
        );
        broadcastTo(extensionSockets, { type: 'STATE_UPDATED', payload: saved });
        broadcastTo(workbenchSockets, { type: 'STATE_UPDATED', payload: saved });
        sendJson(res, 200, saved);
        return;
      }

      // --- Topics & Analytics ---
      if (pathname === '/api/topics/dates' && req.method === 'GET') {
        sendJson(res, 200, { dates: storage.listTopicDates() });
        return;
      }

      if (pathname === '/api/topics' && req.method === 'GET') {
        const date = reqUrl.searchParams.get('date') || formatDateKey();
        const questionOnly = reqUrl.searchParams.get('questionOnly') === '1';
        const unmatchedOnly = reqUrl.searchParams.get('unmatchedOnly') === '1';
        const all = storage.getTopicsByDate(date);
        const filtered = all.filter((r) => {
          if (questionOnly && !r.isQuestion) return false;
          if (unmatchedOnly && (!r.isQuestion || Boolean(r.matchedFaqId))) return false;
          return true;
        });
        sendJson(res, 200, {
          date,
          records: filtered,
          summary: summarizeTopics(all, date),
        });
        return;
      }

      if (pathname === '/api/topics' && req.method === 'DELETE') {
        const date = reqUrl.searchParams.get('date') || formatDateKey();
        storage.clearTopicsByDate(date);
        sendJson(res, 200, { ok: true, date });
        return;
      }

      if (pathname === '/api/topics/summary' && req.method === 'GET') {
        const date = reqUrl.searchParams.get('date') || formatDateKey();
        const records = storage.getTopicsByDate(date);
        sendJson(res, 200, summarizeTopics(records, date));
        return;
      }

      if (pathname === '/api/topics/export' && req.method === 'GET') {
        const date = sanitizeDateParam(reqUrl.searchParams.get('date'));
        const format = reqUrl.searchParams.get('format') || 'csv';
        const records = storage.getTopicsByDate(date);
        const summary = summarizeTopics(records, date);

        if (format === 'json') {
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': `attachment; filename="topics-${date}.json"`,
          });
          res.end(JSON.stringify({ summary, records }, null, 2));
        } else if (format === 'md' || format === 'markdown') {
          res.writeHead(200, {
            'Content-Type': 'text/markdown; charset=utf-8',
            'Content-Disposition': `attachment; filename="topics-report-${date}.md"`,
          });
          res.end(exportTopicsToMarkdown(records, summary));
        } else {
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="topics-${date}.csv"`,
          });
          res.end(exportTopicsToCsv(records));
        }
        return;
      }

      // --- Config Bundle Modular / Full Export & Import ---
      if (pathname === '/api/bundle/export' && req.method === 'POST') {
        const body = await readJsonBody<{
          sections?: ConfigBundleSectionKey[];
          includeApiKeys?: boolean;
          exportedBy?: string;
        }>(req);
        const st = storage.loadState();
        const sections =
          Array.isArray(body.sections) && body.sections.length > 0
            ? body.sections
            : ALL_BUNDLE_SECTION_KEYS;
        const bundle = exportConfigBundle(st, {
          sections,
          includeApiKeys: Boolean(body.includeApiKeys),
          exportedBy: body.exportedBy || cloudBridge.getOperatorIdentity().operatorName,
        });
        sendJson(res, 200, { ok: true, bundle });
        return;
      }

      if (pathname === '/api/bundle/import' && req.method === 'POST') {
        const body = await readJsonBody<{
          rawText?: string;
          bundle?: ConfigBundlePackage;
          mode?: ConfigBundleImportMode;
          selectedSections?: ConfigBundleSectionKey[];
          preserveLocalApiKeys?: boolean;
          dryRun?: boolean;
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
          sendJson(res, 400, { ok: false, error: '请提供有效的 JSON 配置包内容' });
          return;
        }

        const current = storage.loadState();
        const mode: ConfigBundleImportMode = body.mode === 'overwrite' ? 'overwrite' : 'merge';

        if (body.dryRun) {
          const summary = previewConfigBundleImport(current, bundle, {
            mode,
            selectedSections: body.selectedSections,
          });
          sendJson(res, 200, { ok: true, dryRun: true, bundle, summary });
          return;
        }

        const { nextState, summary } = applyConfigBundleImport(current, bundle, {
          mode,
          selectedSections: body.selectedSections,
          preserveLocalApiKeys: body.preserveLocalApiKeys !== false,
        });
        const saved = storage.saveState(
          nextState,
          (merged) => sanitizeUnauthorizedAutoSend(merged, cloudBridge.getCurrentUser()).state,
        );
        broadcastTo(extensionSockets, { type: 'STATE_UPDATED', payload: saved });
        broadcastTo(workbenchSockets, { type: 'STATE_UPDATED', payload: saved });
        sendJson(res, 200, { ok: true, summary, state: saved });
        return;
      }

      // --- Local Operator KPI & Audit ---
      if (pathname === '/api/kpi/summary' && req.method === 'GET') {
        const date = reqUrl.searchParams.get('date') || undefined;
        const startDate = reqUrl.searchParams.get('startDate') || undefined;
        const endDate = reqUrl.searchParams.get('endDate') || undefined;
        const events = kpiStorage.queryEvents({
          date: startDate || endDate ? undefined : date || formatDateKey(),
          startDate,
          endDate,
        });
        const summary = computeOperatorKpi(events, storage.loadState().kpiTargets);
        sendJson(res, 200, {
          ok: true,
          dates: kpiStorage.listDates(),
          summary,
          events: events.slice(0, 150),
        });
        return;
      }

      if (pathname === '/api/kpi/events' && req.method === 'GET') {
        const date = reqUrl.searchParams.get('date') || formatDateKey();
        const events = kpiStorage.queryEvents({ date });
        sendJson(res, 200, { ok: true, events });
        return;
      }

      if (pathname === '/api/kpi/event' && req.method === 'POST') {
        const body = await readJsonBody<{
          id?: string;
          actionType: OperatorActionType;
          source?: string;
          textPreview?: string;
          commentId?: string;
          commentAuthor?: string;
          commentText?: string;
          responseLatencyMs?: number;
        }>(req);
        if (!body.actionType) {
          sendJson(res, 400, { ok: false, error: '缺少 actionType' });
          return;
        }
        const ev = recordOperatorEvent(body);
        sendJson(res, 200, { ok: true, event: ev });
        return;
      }

      if (pathname === '/api/kpi/export' && req.method === 'GET') {
        const date = sanitizeDateParam(reqUrl.searchParams.get('date'));
        const kind = reqUrl.searchParams.get('kind') || 'kpi';
        const events = kpiStorage.queryEvents({ date });
        const summary = computeOperatorKpi(events, storage.loadState().kpiTargets);
        if (kind === 'events') {
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="my-events-${date}.csv"`,
          });
          res.end(exportOperatorEventsToCsv(events));
        } else {
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="my-kpi-${date}.csv"`,
          });
          res.end(exportOperatorKpiToCsv(summary));
        }
        return;
      }

      // --- Cloud Team Sync & Auth ---
      if (pathname === '/api/cloud/status' && req.method === 'GET') {
        sendJson(res, 200, { ok: true, status: cloudBridge.getStatus() });
        return;
      }

      if (pathname === '/api/cloud/login' && req.method === 'POST') {
        const body = await readJsonBody<{
          serverUrl?: string;
          username?: string;
          password?: string;
        }>(req);
        const resLogin = await cloudBridge.login(
          body.serverUrl || storage.loadState().cloudConfig?.serverUrl || '',
          body.username || '',
          body.password || '',
        );
        sendJson(res, resLogin.ok ? 200 : 400, resLogin);
        return;
      }

      if (pathname === '/api/cloud/logout' && req.method === 'POST') {
        const status = cloudBridge.logout();
        sendJson(res, 200, { ok: true, status });
        return;
      }

      if (pathname === '/api/cloud/sync-now' && req.method === 'POST') {
        const body = await readJsonBody<{ forceOverwrite?: boolean }>(req);
        const resSync = await cloudBridge.syncNow(
          true,
          body.forceOverwrite ? 'overwrite' : undefined,
        );
        sendJson(res, resSync.ok ? 200 : 400, { ...resSync, status: cloudBridge.getStatus() });
        return;
      }

      // --- LLM Proxy & Diagnostics ---
      if (pathname === '/api/llm/logs' && req.method === 'GET') {
        sendJson(res, 200, llmClient.getLogs());
        return;
      }

      if (pathname === '/api/llm/metrics' && req.method === 'GET') {
        sendJson(res, 200, summarizeLlmMetrics(llmClient.getLogs()));
        return;
      }

      if (pathname === '/api/llm/logs' && req.method === 'DELETE') {
        llmClient.clearLogs();
        sendJson(res, 200, { ok: true });
        return;
      }

      if (pathname === '/api/llm/test' && req.method === 'POST') {
        const body = await readJsonBody<{ llmConfig?: LlmConfig; llmProfiles?: LlmProfile[] }>(req);
        const st = storage.loadState();
        const cfg = body.llmConfig || st.llmConfig;
        const profiles = Array.isArray(body.llmProfiles) ? body.llmProfiles : st.llmProfiles;
        const result = await llmClient.testConnection(cfg, profiles);
        if (result.logEntry) {
          broadcastTo(workbenchSockets, { type: 'LLM_LOG_NEW', payload: result.logEntry });
        }
        sendJson(res, 200, result);
        return;
      }

      if (pathname === '/api/llm/draft' && req.method === 'POST') {
        const body = await readJsonBody<{
          comment?: CommentItem;
          faqs?: FaqItem[];
          products?: ProductItem[];
          knowledgeDocs?: KnowledgeDocItem[];
          llmConfig?: LlmConfig;
          llmProfiles?: LlmProfile[];
          userContext?: UserContextTurn[];
          recentAnchorAnnouncements?: string[];
          explainingSummary?: string;
          explainingProductIds?: string[];
          explainingLinkIndices?: number[];
          hotProductIds?: string[];
          skipKpi?: boolean;
        }>(req);
        if (!body.comment?.text) {
          sendJson(res, 400, { ok: false, error: '缺少 comment.text' });
          return;
        }
        const st = storage.loadState();
        const llmCfg = body.llmConfig || st.llmConfig;
        const derivedContext =
          Array.isArray(body.userContext) && body.userContext.length > 0
            ? body.userContext
            : extractUserContext(
                body.comment,
                storage.getTopicsByDate(formatDateKey(body.comment.timestamp)),
                llmCfg.contextWindowSize || 5,
              );
        const result = await llmClient.draftReplies(
          body.comment,
          body.faqs || st.faqs,
          body.products || st.products,
          llmCfg,
          derivedContext,
          body.knowledgeDocs || st.knowledgeDocs,
          Array.isArray(body.llmProfiles) ? body.llmProfiles : st.llmProfiles,
          {
            recentAnchorAnnouncements: body.recentAnchorAnnouncements,
            explainingSummary: body.explainingSummary,
            explainingProductIds: body.explainingProductIds,
            explainingLinkIndices: body.explainingLinkIndices,
            hotProductIds: body.hotProductIds,
          },
        );
        const isSyntheticTest =
          Boolean(body.skipKpi) || Boolean(body.comment.id?.startsWith('cache_test'));
        if (!isSyntheticTest && result.ok && result.replies.length > 0 && body.comment.id) {
          const updated = storage.updateTopicRecordAcrossRecentDates(body.comment.id, {
            aiDrafts: result.replies,
          });
          if (updated) {
            cloudBridge.reportTopic(updated);
            broadcastTo(workbenchSockets, { type: 'TOPIC_RECORD_UPDATED', payload: updated });
          }
          recordOperatorEvent({
            actionType: 'ai_draft',
            source: 'ai',
            commentId: body.comment.id,
            commentAuthor: body.comment.author,
            commentText: body.comment.text,
            textPreview: result.replies[0]?.slice(0, 60),
          });
        }
        if (result.logEntry) {
          broadcastTo(workbenchSockets, { type: 'LLM_LOG_NEW', payload: result.logEntry });
        }
        sendJson(res, 200, result);
        return;
      }

      if (pathname === '/api/llm/warmup' && req.method === 'POST') {
        const body = await readJsonBody<{
          products?: ProductItem[];
          faqs?: FaqItem[];
          knowledgeDocs?: KnowledgeDocItem[];
          recentWarmups?: string[];
          recentViewerTopics?: string[];
          explainingSummary?: string;
          journeyMode?: boolean;
          targetLinkNo?: string;
          versionCount?: number;
          llmConfig?: LlmConfig;
          llmProfiles?: LlmProfile[];
        }>(req);
        const st = storage.loadState();
        const result = await llmClient.draftWarmups(
          body.products || st.products,
          body.faqs || st.faqs,
          body.recentWarmups || [],
          body.recentViewerTopics || [],
          body.llmConfig || st.llmConfig,
          body.knowledgeDocs || st.knowledgeDocs,
          body.llmProfiles || st.llmProfiles,
          {
            journeyMode: Boolean(body.journeyMode),
            targetLinkNo: body.targetLinkNo,
            explainingSummary: body.explainingSummary,
            versionCount: body.versionCount,
          },
        );
        if (result.logEntry) {
          broadcastTo(workbenchSockets, { type: 'LLM_LOG_NEW', payload: result.logEntry });
        }
        if (result.ok && result.replies.length > 0) {
          recordOperatorEvent({
            actionType: 'ai_warmup',
            source: 'warmup',
            textPreview: result.replies[0]?.slice(0, 60),
          });
        }
        sendJson(res, 200, result);
        return;
      }

      // --- Static Workbench Frontend ---
      if (req.method === 'GET' && !pathname.startsWith('/api/') && pathname !== '/ws') {
        const distRoot = resolve(workbenchDistDir);
        const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const resolved = resolve(distRoot, relPath);
        if (resolved !== distRoot && !resolved.startsWith(distRoot + sep)) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }

        const indexFallback = resolve(distRoot, 'index.html');
        const fileToServe = isExistingFile(resolved) ? resolved : indexFallback;

        if (!isExistingFile(fileToServe)) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(
            '<html><body><h3>工作台前端尚未构建</h3><p>请运行 <code>pnpm build:workbench</code> 后刷新页面。</p></body></html>',
          );
          return;
        }

        const ext = extname(fileToServe);
        res.writeHead(200, {
          'Content-Type': MIME_MAP[ext] || 'application/octet-stream',
        });
        res.end(readFileSync(fileToServe));
        return;
      }

      sendJson(res, 404, { error: 'Not Found' });
    } catch (err) {
      if (res.headersSent) {
        if (!res.writableEnded) res.end();
        return;
      }
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, { ok: false, error: err.message });
        return;
      }
      if (err instanceof SyntaxError) {
        sendJson(res, 400, { ok: false, error: '无效的 JSON 请求体' });
        return;
      }
      sendJson(res, 500, {
        error: err instanceof Error ? err.message : 'Internal Server Error',
      });
    }
  });

  server.on('error', (err) => {
    console.error('[local-server] http server error:', err);
  });

  // --- WebSocket Bridge ---
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: 2 * 1024 * 1024,
  });
  wss.on('error', (err) => {
    console.error('[local-server] wss error:', err);
  });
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

  wss.on('connection', (socket, req) => {
    socket.on('error', () => {
      // handled on close
    });

    const wsOrigin = req.headers.origin;
    if (wsOrigin && !isAllowedOrigin(wsOrigin)) {
      socket.close(4003, 'Forbidden origin');
      return;
    }

    let reqUrl: URL;
    try {
      reqUrl = new URL(req.url || '/ws', `http://${host}:${port}`);
    } catch {
      socket.close(1008, 'Invalid URL');
      return;
    }

    aliveMap.set(socket, true);
    socket.on('pong', () => {
      aliveMap.set(socket, true);
    });

    const role = reqUrl.searchParams.get('role') || 'workbench';

    if (role === 'extension') {
      extensionSockets.add(socket);
      broadcastTo(workbenchSockets, { type: 'ROOM_STATUS', payload: latestRoomStatus });
    } else {
      workbenchSockets.add(socket);
      safeWsSend(socket, JSON.stringify({ type: 'ROOM_STATUS', payload: latestRoomStatus }));
      safeWsSend(
        socket,
        JSON.stringify({
          type: 'CLOUD_STATUS',
          payload: cloudBridge.getStatus(),
        } satisfies BridgeWsMessage),
      );
      if (latestKeepaliveStatus) {
        safeWsSend(
          socket,
          JSON.stringify({
            type: 'STREAM_KEEPALIVE_STATUS',
            payload: latestKeepaliveStatus,
          } satisfies BridgeWsMessage),
        );
      }
    }

    socket.on('message', (raw) => {
      aliveMap.set(socket, true);
      try {
        const msg = JSON.parse(String(raw)) as BridgeWsMessage;
        if (msg.type === 'PING') {
          safeWsSend(socket, JSON.stringify({ type: 'PONG', payload: Date.now() }));
          return;
        }

        if (role === 'extension') {
          if (msg.type === 'ROOM_STATUS') {
            latestRoomStatus = msg.payload;
            broadcastTo(workbenchSockets, msg);
            if (latestRoomStatus.connected) {
              const roomKey = `${latestRoomStatus.roomId}::${latestRoomStatus.roomTitle}`;
              if (roomKey !== lastAutoMatchedRoomKey) {
                lastAutoMatchedRoomKey = roomKey;
                const st = storage.loadState();
                if (st.autoSwitchStoreByRoom) {
                  const matched = matchStoreForRoom(st.stores, latestRoomStatus);
                  if (matched && matched.store.id !== st.activeStoreId) {
                    const switched = storage.switchStore(matched.store.id);
                    broadcastTo(extensionSockets, { type: 'STATE_UPDATED', payload: switched });
                    broadcastTo(workbenchSockets, { type: 'STATE_UPDATED', payload: switched });
                  }
                }
              }
            }
          } else if (msg.type === 'STREAM_KEEPALIVE_STATUS') {
            latestKeepaliveStatus = msg.payload;
            broadcastTo(workbenchSockets, msg);
          } else if (msg.type === 'COMMENT_NEW') {
            lastInteractionAt = Date.now();
            storage.appendTopicRecord(msg.payload.record);
            cloudBridge.reportTopic(msg.payload.record);
            broadcastTo(workbenchSockets, msg);
          } else if (msg.type === 'FILL_RESULT') {
            if (msg.payload.result.ok) {
              lastInteractionAt = Date.now();
              let updatedRec: ReturnType<typeof storage.updateTopicRecordAcrossRecentDates> = null;
              if (msg.payload.commentId) {
                updatedRec = storage.updateTopicRecordAcrossRecentDates(msg.payload.commentId, {
                  filledText: msg.payload.text,
                  filledAt: Date.now(),
                });
                if (updatedRec) {
                  cloudBridge.reportTopic(updatedRec);
                  broadcastTo(workbenchSockets, { type: 'TOPIC_RECORD_UPDATED', payload: updatedRec });
                }
              }
              const st = storage.loadState();
              const actionType = classifyFillActionType(
                msg.payload.source,
                msg.payload.commentId,
                st.roleMode,
              );
              recordOperatorEvent({
                actionType,
                source: msg.payload.source,
                textPreview: msg.payload.text.slice(0, 80),
                commentId: msg.payload.commentId,
                commentAuthor: updatedRec?.author,
                commentText: updatedRec?.text,
                responseLatencyMs: updatedRec
                  ? Math.max(100, Date.now() - updatedRec.timestamp)
                  : undefined,
              });
              const resetMsg: BridgeWsMessage = {
                type: 'INTERACTION_RESET',
                payload: { timestamp: Date.now(), source: msg.payload.source },
              };
              broadcastTo(workbenchSockets, resetMsg);
              broadcastTo(extensionSockets, resetMsg);
            }
            broadcastTo(workbenchSockets, msg);
          } else if (msg.type === 'OPERATOR_KPI_EVENT') {
            cloudBridge.enqueueEvent(msg.payload);
            broadcastTo(workbenchSockets, msg);
          }
        } else if (role === 'workbench') {
          if (msg.type === 'FILL_INPUT') {
            if (extensionSockets.size === 0) {
              safeWsSend(
                socket,
                JSON.stringify({
                  type: 'FILL_RESULT',
                  payload: {
                    requestId: msg.payload.requestId,
                    text: msg.payload.text,
                    commentId: msg.payload.commentId,
                    source: msg.payload.source,
                    result: {
                      ok: false,
                      method: 'failed',
                      message:
                        '扩展尚未连接到工作台。请在 ego-lite 中打开抖音直播间并在插件右上角切换为【本地联动】模式。',
                      textLength: msg.payload.text.length,
                    },
                  },
                } satisfies BridgeWsMessage),
              );
            } else {
              broadcastTo(extensionSockets, msg);
            }
          } else if (msg.type === 'STREAM_KEEPALIVE_CMD') {
            if (extensionSockets.size > 0) {
              broadcastTo(extensionSockets, msg);
            }
          }
        }
      } catch {
        // ignore invalid WS payload
      }
    });

    socket.on('close', () => {
      if (role === 'extension') {
        extensionSockets.delete(socket);
        if (extensionSockets.size === 0) {
          latestRoomStatus = {
            ...latestRoomStatus,
            connected: false,
            lastUpdated: Date.now(),
          };
          broadcastTo(workbenchSockets, { type: 'ROOM_STATUS', payload: latestRoomStatus });
        }
      } else {
        workbenchSockets.delete(socket);
      }
    });
  });

  return {
    server,
    wss,
    storage,
    kpiStorage,
    cloudBridge,
    llmClient,
    start: () =>
      new Promise<{ host: string; port: number }>((resolveStart) => {
        server.listen(port, host, () => {
          const addr = server.address();
          const actualPort = typeof addr === 'object' && addr ? addr.port : port;
          void cloudBridge.start();
          resolveStart({ host, port: actualPort });
        });
      }),
    close: () =>
      new Promise<void>((resolveClose) => {
        clearInterval(wsHeartbeatTimer);
        cloudBridge.close();
        storage.flushAll();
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

const isEntrypoint =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  const app = createAppServer();
  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
  app.start().then(({ host, port }) => {
    console.log(`抖音直播间中控本地工作台已启动: http://${host}:${port}`);
    console.log(`数据目录: ${app.storage.dataDir}`);
  });
}
