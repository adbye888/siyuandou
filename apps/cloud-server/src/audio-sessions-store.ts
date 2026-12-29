import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  formatDateKey,
  generateId,
  type AudioChunkRecord,
  type AudioRecordingMode,
  type AudioScriptAnalysisResult,
  type AudioSessionRecord,
  type AudioSessionStatus,
  type AudioSessionSummary,
} from '@douyin-assistant/shared';

export interface CreateAudioSessionInput {
  id?: string;
  mode: AudioRecordingMode;
  status?: AudioSessionStatus;
  createdByUserId: string;
  createdByName: string;
  storeId?: string;
  storeName?: string;
  competitorLabel?: string;
  roomId: string;
  roomTitle: string;
  roomUrl?: string;
  startedAt?: number;
}

const VALID_SESSION_ID_RE = /^[a-zA-Z0-9_-]+$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  renameSync(tmpPath, filePath);
}

function sanitizeChunkRecord(chunk: AudioChunkRecord): AudioChunkRecord {
  return {
    chunkIndex: Math.max(0, Math.round(Number(chunk.chunkIndex) || 0)),
    startOffsetSec: Math.max(0, Number(chunk.startOffsetSec) || 0),
    endOffsetSec: Math.max(0, Number(chunk.endOffsetSec) || 0),
    durationSec: Math.max(0, Number(chunk.durationSec) || 0),
    transcriptText: String(chunk.transcriptText ?? ''),
    ...(chunk.editedText !== undefined ? { editedText: String(chunk.editedText) } : {}),
    ...(chunk.explainingProduct
      ? {
          explainingProduct: {
            ...(chunk.explainingProduct.linkIndex !== undefined
              ? { linkIndex: chunk.explainingProduct.linkIndex }
              : {}),
            linkNo: String(chunk.explainingProduct.linkNo ?? ''),
            ...(chunk.explainingProduct.productId
              ? { productId: String(chunk.explainingProduct.productId) }
              : {}),
            ...(chunk.explainingProduct.title
              ? { title: String(chunk.explainingProduct.title) }
              : {}),
          },
        }
      : {}),
    asrAccountId: String(chunk.asrAccountId ?? ''),
    asrAccountName: String(chunk.asrAccountName ?? ''),
    asrEngine: chunk.asrEngine === 'rec_file' ? 'rec_file' : 'flash',
    ...(chunk.failoverCount !== undefined ? { failoverCount: chunk.failoverCount } : {}),
    ...(chunk.failoverReason ? { failoverReason: String(chunk.failoverReason) } : {}),
    ...(chunk.latencyMs !== undefined ? { latencyMs: chunk.latencyMs } : {}),
    status:
      chunk.status === 'edited' || chunk.status === 'failed' ? chunk.status : 'transcribed',
    createdAt: Number(chunk.createdAt) || Date.now(),
    ...(chunk.updatedAt !== undefined ? { updatedAt: Number(chunk.updatedAt) } : {}),
  };
}

function extractSummary(record: AudioSessionRecord): AudioSessionSummary {
  const chunks = Array.isArray(record.chunks) ? record.chunks : [];
  let totalDurationSec = 0;
  let totalCharCount = 0;
  const explainingLinks: string[] = [];
  const seenLinks = new Set<string>();

  for (const chunk of chunks) {
    totalDurationSec += Math.max(0, Number(chunk.durationSec) || 0);
    const effectiveText = (chunk.editedText ?? chunk.transcriptText ?? '').trim();
    totalCharCount += effectiveText.length;
    const linkNo = chunk.explainingProduct?.linkNo?.trim();
    if (linkNo && !seenLinks.has(linkNo)) {
      seenLinks.add(linkNo);
      explainingLinks.push(linkNo);
    }
  }

  return {
    id: record.id,
    mode: record.mode,
    status: record.status,
    createdByUserId: record.createdByUserId,
    createdByName: record.createdByName,
    ...(record.storeId ? { storeId: record.storeId } : {}),
    ...(record.storeName ? { storeName: record.storeName } : {}),
    ...(record.competitorLabel ? { competitorLabel: record.competitorLabel } : {}),
    roomId: record.roomId,
    roomTitle: record.roomTitle,
    ...(record.roomUrl ? { roomUrl: record.roomUrl } : {}),
    startedAt: record.startedAt,
    ...(record.endedAt !== undefined ? { endedAt: record.endedAt } : {}),
    totalDurationSec: Math.round(totalDurationSec * 100) / 100,
    chunkCount: chunks.length,
    totalCharCount,
    explainingLinks,
    ...(record.stopReason ? { stopReason: record.stopReason } : {}),
    updatedAt: record.updatedAt,
  };
}

function sanitizeSummaryEntry(raw: unknown): AudioSessionSummary | null {
  if (!isPlainObject(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id || !VALID_SESSION_ID_RE.test(id) || id.toLowerCase() === 'index') return null;
  if (raw.mode !== 'own_review' && raw.mode !== 'competitor_deconstruct') return null;

  return {
    id,
    mode: raw.mode,
    status:
      typeof raw.status === 'string'
        ? (raw.status as AudioSessionStatus)
        : 'completed',
    createdByUserId: typeof raw.createdByUserId === 'string' ? raw.createdByUserId : '',
    createdByName: typeof raw.createdByName === 'string' ? raw.createdByName : '',
    ...(typeof raw.storeId === 'string' && raw.storeId ? { storeId: raw.storeId } : {}),
    ...(typeof raw.storeName === 'string' && raw.storeName ? { storeName: raw.storeName } : {}),
    ...(typeof raw.competitorLabel === 'string' && raw.competitorLabel
      ? { competitorLabel: raw.competitorLabel }
      : {}),
    roomId: typeof raw.roomId === 'string' ? raw.roomId : '',
    roomTitle: typeof raw.roomTitle === 'string' ? raw.roomTitle : '',
    ...(typeof raw.roomUrl === 'string' && raw.roomUrl ? { roomUrl: raw.roomUrl } : {}),
    startedAt: typeof raw.startedAt === 'number' && Number.isFinite(raw.startedAt) ? raw.startedAt : 0,
    ...(typeof raw.endedAt === 'number' && Number.isFinite(raw.endedAt)
      ? { endedAt: raw.endedAt }
      : {}),
    totalDurationSec:
      typeof raw.totalDurationSec === 'number' && Number.isFinite(raw.totalDurationSec)
        ? Math.max(0, raw.totalDurationSec)
        : 0,
    chunkCount:
      typeof raw.chunkCount === 'number' && Number.isFinite(raw.chunkCount)
        ? Math.max(0, Math.round(raw.chunkCount))
        : 0,
    totalCharCount:
      typeof raw.totalCharCount === 'number' && Number.isFinite(raw.totalCharCount)
        ? Math.max(0, Math.round(raw.totalCharCount))
        : 0,
    explainingLinks: Array.isArray(raw.explainingLinks)
      ? raw.explainingLinks.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : [],
    ...(typeof raw.stopReason === 'string' && raw.stopReason ? { stopReason: raw.stopReason } : {}),
    updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
  };
}

export class AudioSessionsStore {
  readonly dataDir: string;
  readonly sessionsDir: string;

  private summaries: AudioSessionSummary[] = [];
  private analyses: AudioScriptAnalysisResult[] = [];

  constructor(dataDir: string) {
    this.dataDir = resolve(dataDir);
    this.sessionsDir = resolve(this.dataDir, 'audio-sessions');
    mkdirSync(this.dataDir, { recursive: true });
    mkdirSync(this.sessionsDir, { recursive: true });

    this.summaries = this.loadSummaries();
    this.analyses = this.loadAnalyses();
  }

  private get indexPath(): string {
    return resolve(this.sessionsDir, 'index.json');
  }

  private get analysesPath(): string {
    return resolve(this.dataDir, 'audio-analyses.json');
  }

  private sessionFilePath(sessionId: string): string | null {
    const clean = String(sessionId ?? '').trim();
    if (!clean || !VALID_SESSION_ID_RE.test(clean) || clean.toLowerCase() === 'index') {
      return null;
    }
    const filePath = resolve(this.sessionsDir, `${clean}.json`);
    if (resolve(filePath) === resolve(this.indexPath)) {
      return null;
    }
    return filePath;
  }

  private quarantineCorruptFile(filePath: string, label: string, reason: string): void {
    const backupPath = `${filePath}.corrupt-${Date.now()}`;
    try {
      renameSync(filePath, backupPath);
      console.warn(`[AudioSessionsStore] Corrupt ${label} (${reason}); quarantined to ${backupPath}`);
    } catch (err) {
      console.warn(`[AudioSessionsStore] Corrupt ${label} (${reason}); failed to quarantine:`, err);
    }
  }

  private loadSummaries(): AudioSessionSummary[] {
    if (!existsSync(this.indexPath)) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.indexPath, 'utf8'));
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.quarantineCorruptFile(this.indexPath, 'audio-sessions/index.json', `JSON parse failed: ${reason}`);
      return [];
    }
    if (!Array.isArray(parsed)) {
      this.quarantineCorruptFile(this.indexPath, 'audio-sessions/index.json', 'root payload is not an array');
      return [];
    }
    const items: AudioSessionSummary[] = [];
    for (let i = 0; i < parsed.length; i += 1) {
      const entry = sanitizeSummaryEntry(parsed[i]);
      if (entry) {
        items.push(entry);
      } else {
        console.warn(`[AudioSessionsStore] Skipped malformed session summary at index ${i}`);
      }
    }
    return items.sort((a, b) => b.startedAt - a.startedAt);
  }

  private loadAnalyses(): AudioScriptAnalysisResult[] {
    if (!existsSync(this.analysesPath)) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.analysesPath, 'utf8'));
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.quarantineCorruptFile(this.analysesPath, 'audio-analyses.json', `JSON parse failed: ${reason}`);
      return [];
    }
    if (!Array.isArray(parsed)) {
      this.quarantineCorruptFile(this.analysesPath, 'audio-analyses.json', 'root payload is not an array');
      return [];
    }
    const items: AudioScriptAnalysisResult[] = [];
    for (let i = 0; i < parsed.length; i += 1) {
      const item = parsed[i];
      if (isPlainObject(item) && typeof item.id === 'string' && item.id.trim()) {
        items.push(item as unknown as AudioScriptAnalysisResult);
      } else {
        console.warn(`[AudioSessionsStore] Skipped malformed audio analysis entry at index ${i}`);
      }
    }
    return items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  private persistSummaries(): void {
    this.summaries.sort((a, b) => b.startedAt - a.startedAt);
    writeJsonAtomic(this.indexPath, this.summaries);
  }

  private persistAnalyses(): void {
    this.analyses.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    writeJsonAtomic(this.analysesPath, this.analyses);
  }

  private persistSessionAndIndex(record: AudioSessionRecord): AudioSessionRecord {
    const filePath = this.sessionFilePath(record.id);
    if (!filePath || resolve(filePath) === resolve(this.indexPath)) {
      throw new Error(`Invalid audio session id: ${record.id}`);
    }
    const summary = extractSummary(record);
    const normalizedRecord: AudioSessionRecord = {
      ...summary,
      chunks: record.chunks.map(sanitizeChunkRecord),
    };
    writeJsonAtomic(filePath, normalizedRecord);
    this.summaries = [summary, ...this.summaries.filter((s) => s.id !== summary.id)];
    this.persistSummaries();
    return normalizedRecord;
  }

  createSession(input: CreateAudioSessionInput): AudioSessionRecord {
    const now = Date.now();
    const rawId = input.id?.trim();
    if (rawId && rawId.toLowerCase() === 'index') {
      throw new Error('Invalid audio session id: "index" is reserved');
    }
    const id =
      rawId && VALID_SESSION_ID_RE.test(rawId) && rawId.toLowerCase() !== 'index'
        ? rawId
        : generateId('audio_sess');
    const startedAt = typeof input.startedAt === 'number' && Number.isFinite(input.startedAt)
      ? input.startedAt
      : now;

    const record: AudioSessionRecord = {
      id,
      mode: input.mode,
      status: input.status ?? 'recording',
      createdByUserId: input.createdByUserId,
      createdByName: input.createdByName,
      ...(input.storeId ? { storeId: input.storeId } : {}),
      ...(input.storeName ? { storeName: input.storeName } : {}),
      ...(input.competitorLabel ? { competitorLabel: input.competitorLabel } : {}),
      roomId: input.roomId,
      roomTitle: input.roomTitle,
      ...(input.roomUrl ? { roomUrl: input.roomUrl } : {}),
      startedAt,
      totalDurationSec: 0,
      chunkCount: 0,
      totalCharCount: 0,
      explainingLinks: [],
      updatedAt: now,
      chunks: [],
    };
    return this.persistSessionAndIndex(record);
  }

  private quarantineCorruptSessionFile(
    sessionId: string,
    filePath: string,
    reason: string,
  ): void {
    if (resolve(filePath) === resolve(this.indexPath)) {
      throw new Error('Refusing to quarantine audio-sessions index file as a session');
    }
    this.quarantineCorruptFile(filePath, `audio-sessions/${sessionId}.json`, reason);
    if (this.summaries.some((s) => s.id === sessionId)) {
      this.summaries = this.summaries.filter((s) => s.id !== sessionId);
      this.persistSummaries();
    }
  }

  getSession(sessionId: string): AudioSessionRecord | null {
    const filePath = this.sessionFilePath(sessionId);
    if (!filePath || !existsSync(filePath)) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.quarantineCorruptSessionFile(sessionId, filePath, `JSON parse failed: ${reason}`);
      return null;
    }
    if (!isPlainObject(parsed) || typeof parsed.id !== 'string' || !Array.isArray(parsed.chunks)) {
      this.quarantineCorruptSessionFile(
        sessionId,
        filePath,
        'invalid session record structure',
      );
      return null;
    }
    const baseSummary = sanitizeSummaryEntry(parsed);
    if (!baseSummary) {
      this.quarantineCorruptSessionFile(
        sessionId,
        filePath,
        'invalid session metadata',
      );
      return null;
    }
    const chunks = parsed.chunks
      .filter((c): c is AudioChunkRecord => isPlainObject(c))
      .map(sanitizeChunkRecord)
      .sort((a, b) => a.chunkIndex - b.chunkIndex);
    const fullRecord: AudioSessionRecord = {
      ...baseSummary,
      chunks,
    };
    return {
      ...extractSummary(fullRecord),
      chunks,
    };
  }

  appendChunk(sessionId: string, chunk: AudioChunkRecord): AudioSessionRecord | null {
    const current = this.getSession(sessionId);
    if (!current) return null;
    const cleanChunk = sanitizeChunkRecord(chunk);
    const chunks = [
      ...current.chunks.filter((c) => c.chunkIndex !== cleanChunk.chunkIndex),
      cleanChunk,
    ].sort((a, b) => a.chunkIndex - b.chunkIndex);

    return this.persistSessionAndIndex({
      ...current,
      updatedAt: Date.now(),
      chunks,
    });
  }

  finishSession(
    sessionId: string,
    status: AudioSessionStatus,
    note?: string,
  ): AudioSessionRecord | null {
    const current = this.getSession(sessionId);
    if (!current) return null;
    const now = Date.now();
    return this.persistSessionAndIndex({
      ...current,
      status,
      endedAt: current.endedAt ?? now,
      ...(note !== undefined ? { stopReason: note } : {}),
      updatedAt: now,
    });
  }

  updateChunkText(
    sessionId: string,
    chunkIndex: number,
    editedText: string,
  ): AudioSessionRecord | null {
    const current = this.getSession(sessionId);
    if (!current) return null;
    const idx = current.chunks.findIndex((c) => c.chunkIndex === chunkIndex);
    if (idx === -1) return null;
    const now = Date.now();
    const chunks = current.chunks.map((c, i) =>
      i === idx
        ? {
            ...c,
            editedText: String(editedText ?? ''),
            status: 'edited' as const,
            updatedAt: now,
          }
        : c,
    );
    return this.persistSessionAndIndex({
      ...current,
      updatedAt: now,
      chunks,
    });
  }

  listSessions(filters?: {
    mode?: AudioRecordingMode;
    storeId?: string;
    userId?: string;
    date?: string;
  }): AudioSessionSummary[] {
    return this.summaries
      .filter((s) => {
        if (filters?.mode && s.mode !== filters.mode) return false;
        if (filters?.storeId && s.storeId !== filters.storeId) return false;
        if (filters?.userId && s.createdByUserId !== filters.userId) return false;
        if (filters?.date && formatDateKey(s.startedAt) !== filters.date) return false;
        return true;
      })
      .sort((a, b) => b.startedAt - a.startedAt)
      .map((s) => ({
        ...s,
        explainingLinks: [...s.explainingLinks],
      }));
  }

  deleteSession(sessionId: string): boolean {
    const filePath = this.sessionFilePath(sessionId);
    if (!filePath || resolve(filePath) === resolve(this.indexPath)) return false;
    const inIndex = this.summaries.some((s) => s.id === sessionId);
    const onDisk = existsSync(filePath);
    if (!inIndex && !onDisk) return false;
    if (onDisk) {
      if (resolve(filePath) === resolve(this.indexPath)) {
        throw new Error('Refusing to delete audio-sessions index file as a session');
      }
      rmSync(filePath, { force: true });
    }
    this.summaries = this.summaries.filter((s) => s.id !== sessionId);
    this.persistSummaries();
    return true;
  }

  listAnalyses(sessionId?: string): AudioScriptAnalysisResult[] {
    const filtered = sessionId
      ? this.analyses.filter((a) => a.sessionId === sessionId)
      : this.analyses;
    return [...filtered].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  getAnalysis(id: string): AudioScriptAnalysisResult | null {
    return this.analyses.find((a) => a.id === id) ?? null;
  }

  saveAnalysis(result: AudioScriptAnalysisResult): void {
    this.analyses = [result, ...this.analyses.filter((a) => a.id !== result.id)];
    this.persistAnalyses();
  }

  deleteAnalysis(id: string): boolean {
    const exists = this.analyses.some((a) => a.id === id);
    if (!exists) return false;
    this.analyses = this.analyses.filter((a) => a.id !== id);
    this.persistAnalyses();
    return true;
  }
}
