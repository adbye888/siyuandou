import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  applyStoreToState,
  createDefaultStateBundle,
  formatDateKey,
  normalizeLiveAutomationConfig,
  normalizeStateBundle,
  type AssistantStateBundle,
  type FaqItem,
  type KnowledgeDocItem,
  type LiveAutomationConfig,
  type ProductItem,
  type QuickScriptItem,
  type ReminderRule,
  type RoomStatus,
  type StoreProfile,
  type TopicRecord,
  type WarmupTopicItem,
} from '@douyin-assistant/shared';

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

export class LocalDataStorage {
  readonly dataDir: string;
  readonly logsDir: string;

  private topicCache = new Map<string, TopicRecord[]>();
  private dirtyDates = new Set<string>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private firstDirtyAt = 0;

  constructor(dataDir: string) {
    this.dataDir = resolve(dataDir);
    this.logsDir = resolve(this.dataDir, 'logs');
    mkdirSync(this.dataDir, { recursive: true });
    mkdirSync(this.logsDir, { recursive: true });
    this.ensureSeeded();
  }

  private get faqPath() {
    return resolve(this.dataDir, 'faq.json');
  }
  private get productsPath() {
    return resolve(this.dataDir, 'products.json');
  }
  private get knowledgePath() {
    return resolve(this.dataDir, 'knowledge.json');
  }
  private get scriptsPath() {
    return resolve(this.dataDir, 'scripts.json');
  }
  private get warmupsPath() {
    return resolve(this.dataDir, 'warmups.json');
  }
  private get remindersPath() {
    return resolve(this.dataDir, 'reminders.json');
  }
  private get storesPath() {
    return resolve(this.dataDir, 'stores.json');
  }
  private get configPath() {
    return resolve(this.dataDir, 'config.local.json');
  }

  private topicLogPath(date: string): string {
    const safeDate = isValidDateKey(date) ? date : formatDateKey();
    return resolve(this.logsDir, `topics-${safeDate}.json`);
  }

  private ensureSeeded(): void {
    const defaults = createDefaultStateBundle();
    if (!existsSync(this.faqPath)) writeJsonAtomic(this.faqPath, defaults.faqs);
    if (!existsSync(this.productsPath)) writeJsonAtomic(this.productsPath, defaults.products);
    if (!existsSync(this.knowledgePath)) {
      writeJsonAtomic(this.knowledgePath, defaults.knowledgeDocs);
    }
    if (!existsSync(this.scriptsPath)) writeJsonAtomic(this.scriptsPath, defaults.scripts);
    if (!existsSync(this.warmupsPath)) writeJsonAtomic(this.warmupsPath, defaults.warmups);
    if (!existsSync(this.remindersPath)) writeJsonAtomic(this.remindersPath, defaults.reminders);
    if (!existsSync(this.storesPath)) writeJsonAtomic(this.storesPath, defaults.stores);
    if (!existsSync(this.configPath)) {
      writeJsonAtomic(this.configPath, {
        schemaVersion: defaults.schemaVersion,
        mode: 'bridge',
        roleMode: defaults.roleMode,
        serverUrl: defaults.serverUrl,
        activeStoreId: defaults.activeStoreId,
        autoSwitchStoreByRoom: defaults.autoSwitchStoreByRoom,
        idleWarmupConfig: defaults.idleWarmupConfig,
        llmProfiles: defaults.llmProfiles,
        activeLlmProfileId: defaults.activeLlmProfileId,
        llmConfig: defaults.llmConfig,
        filterConfig: defaults.filterConfig,
        selectors: defaults.selectors,
        streamKeepaliveConfig: defaults.streamKeepaliveConfig,
        streamPauseSamples: defaults.streamPauseSamples,
        liveAutomationConfig: defaults.liveAutomationConfig,
        buyerJourneyScripts: defaults.buyerJourneyScripts,
        cloudConfig: defaults.cloudConfig,
        kpiTargets: defaults.kpiTargets,
      });
    }
  }

  loadState(): AssistantStateBundle {
    const defaults = createDefaultStateBundle();
    const faqs = readJsonOrNull<FaqItem[]>(this.faqPath) ?? undefined;
    const products = readJsonOrNull<ProductItem[]>(this.productsPath) ?? undefined;
    const knowledgeDocs = readJsonOrNull<KnowledgeDocItem[]>(this.knowledgePath) ?? undefined;
    const scripts = readJsonOrNull<QuickScriptItem[]>(this.scriptsPath) ?? undefined;
    const warmups = readJsonOrNull<WarmupTopicItem[]>(this.warmupsPath) ?? undefined;
    const reminders = readJsonOrNull<ReminderRule[]>(this.remindersPath) ?? undefined;
    const stores = readJsonOrNull<StoreProfile[]>(this.storesPath) ?? undefined;
    const cfg = readJsonOrNull<Partial<AssistantStateBundle>>(this.configPath) ?? {};

    return normalizeStateBundle({
      ...defaults,
      ...cfg,
      mode: cfg.mode ?? 'bridge',
      faqs,
      products,
      knowledgeDocs,
      scripts,
      warmups,
      reminders,
      stores,
      liveAutomationConfig: cfg.liveAutomationConfig,
      buyerJourneyScripts: cfg.buyerJourneyScripts,
    });
  }

  saveState(
    next: AssistantStateBundle,
    transform?: (merged: AssistantStateBundle) => AssistantStateBundle,
  ): AssistantStateBundle {
    const current = this.loadState();
    const mergedLiveAutomationConfig = next.liveAutomationConfig
      ? normalizeLiveAutomationConfig({
          ...current.liveAutomationConfig,
          ...next.liveAutomationConfig,
          ...(next.liveAutomationConfig.dataPanel
            ? {
                dataPanel: {
                  ...current.liveAutomationConfig?.dataPanel,
                  ...next.liveAutomationConfig.dataPanel,
                  qianchuanAavid:
                    'qianchuanAavid' in next.liveAutomationConfig.dataPanel ||
                    'primaryMetric' in next.liveAutomationConfig.dataPanel
                      ? next.liveAutomationConfig.dataPanel.qianchuanAavid
                      : current.liveAutomationConfig?.dataPanel?.qianchuanAavid,
                  alerts: next.liveAutomationConfig.dataPanel.alerts
                    ? {
                        ...current.liveAutomationConfig?.dataPanel?.alerts,
                        ...next.liveAutomationConfig.dataPanel.alerts,
                      }
                    : current.liveAutomationConfig?.dataPanel?.alerts,
                },
              }
            : {}),
          ...(next.liveAutomationConfig.autoComment
            ? {
                autoComment: {
                  ...current.liveAutomationConfig?.autoComment,
                  ...next.liveAutomationConfig.autoComment,
                },
              }
            : {}),
          ...(next.liveAutomationConfig.explainCarousel
            ? {
                explainCarousel: {
                  ...current.liveAutomationConfig?.explainCarousel,
                  ...next.liveAutomationConfig.explainCarousel,
                },
              }
            : {}),
          ...(next.liveAutomationConfig.autoLuckyBag
            ? {
                autoLuckyBag: {
                  ...current.liveAutomationConfig?.autoLuckyBag,
                  ...next.liveAutomationConfig.autoLuckyBag,
                },
              }
            : {}),
        } as Partial<LiveAutomationConfig>)
      : current.liveAutomationConfig;

    let merged = normalizeStateBundle({
      ...current,
      ...next,
      llmConfig: { ...current.llmConfig, ...(next.llmConfig || {}) },
      filterConfig: { ...current.filterConfig, ...(next.filterConfig || {}) },
      idleWarmupConfig: { ...current.idleWarmupConfig, ...(next.idleWarmupConfig || {}) },
      selectors: { ...current.selectors, ...(next.selectors || {}) },
      streamKeepaliveConfig: {
        ...current.streamKeepaliveConfig,
        ...(next.streamKeepaliveConfig || {}),
      },
      liveAutomationConfig: mergedLiveAutomationConfig,
      buyerJourneyScripts: next.buyerJourneyScripts ?? current.buyerJourneyScripts,
    });
    if (transform) {
      merged = normalizeStateBundle(transform(merged));
    }

    writeJsonAtomic(this.faqPath, merged.faqs);
    writeJsonAtomic(this.productsPath, merged.products);
    writeJsonAtomic(this.knowledgePath, merged.knowledgeDocs);
    writeJsonAtomic(this.scriptsPath, merged.scripts);
    writeJsonAtomic(this.warmupsPath, merged.warmups);
    writeJsonAtomic(this.remindersPath, merged.reminders);
    writeJsonAtomic(this.storesPath, merged.stores);
    writeJsonAtomic(this.configPath, {
      schemaVersion: merged.schemaVersion,
      mode: merged.mode,
      roleMode: merged.roleMode,
      serverUrl: merged.serverUrl,
      activeStoreId: merged.activeStoreId,
      autoSwitchStoreByRoom: merged.autoSwitchStoreByRoom,
      idleWarmupConfig: merged.idleWarmupConfig,
      llmProfiles: merged.llmProfiles,
      activeLlmProfileId: merged.activeLlmProfileId,
      llmConfig: merged.llmConfig,
      filterConfig: merged.filterConfig,
      selectors: merged.selectors,
      streamKeepaliveConfig: merged.streamKeepaliveConfig,
      streamPauseSamples: merged.streamPauseSamples,
      liveAutomationConfig: merged.liveAutomationConfig,
      buyerJourneyScripts: merged.buyerJourneyScripts,
      cloudConfig: merged.cloudConfig,
      kpiTargets: merged.kpiTargets,
    });

    return merged;
  }

  switchStore(storeId: string): AssistantStateBundle {
    const current = this.loadState();
    const switched = applyStoreToState(current, storeId);
    return this.saveState(switched);
  }

  bindRoomToStore(
    storeId: string,
    room: Pick<RoomStatus, 'roomId' | 'roomTitle' | 'url'>,
    bindBy: 'roomId' | 'title' | 'both' = 'both',
  ): AssistantStateBundle {
    const current = this.loadState();
    const roomId = (room.roomId || '').trim();
    const roomTitle = (room.roomTitle || '').trim();
    const stores = current.stores.map((store) => {
      if (store.id !== storeId) return store;
      const roomIds = new Set(store.matchRules.roomIds || []);
      const titleKeywords = new Set(store.matchRules.titleKeywords || []);
      if ((bindBy === 'roomId' || bindBy === 'both') && roomId && roomId !== 'unknown') {
        roomIds.add(roomId);
      }
      if ((bindBy === 'title' || bindBy === 'both') && roomTitle) {
        titleKeywords.add(roomTitle);
      }
      return {
        ...store,
        matchRules: {
          ...store.matchRules,
          roomIds: [...roomIds],
          titleKeywords: [...titleKeywords],
        },
      };
    });
    return this.saveState({ ...current, stores });
  }

  saveKnowledgeDocs(knowledgeDocs: KnowledgeDocItem[]): KnowledgeDocItem[] {
    return this.saveState({ ...this.loadState(), knowledgeDocs }).knowledgeDocs;
  }

  saveFaqs(faqs: FaqItem[]): FaqItem[] {
    return this.saveState({ ...this.loadState(), faqs }).faqs;
  }

  saveProducts(products: ProductItem[]): ProductItem[] {
    return this.saveState({ ...this.loadState(), products }).products;
  }

  saveScripts(scripts: QuickScriptItem[]): QuickScriptItem[] {
    return this.saveState({ ...this.loadState(), scripts }).scripts;
  }

  saveWarmups(warmups: WarmupTopicItem[]): WarmupTopicItem[] {
    return this.saveState({ ...this.loadState(), warmups }).warmups;
  }

  saveReminders(reminders: ReminderRule[]): ReminderRule[] {
    return this.saveState({ ...this.loadState(), reminders }).reminders;
  }

  private evictOldTopicCache(maxDates = 7): void {
    if (this.topicCache.size <= maxDates) return;
    const sorted = [...this.topicCache.keys()].sort((a, b) => b.localeCompare(a));
    for (const date of sorted.slice(maxDates)) {
      if (!this.dirtyDates.has(date)) {
        this.topicCache.delete(date);
      }
    }
  }

  getTopicsByDate(date = formatDateKey()): TopicRecord[] {
    const safeDate = isValidDateKey(date) ? date : formatDateKey();
    const cached = this.topicCache.get(safeDate);
    if (cached) return [...cached];
    const fromDisk = readJsonOrNull<TopicRecord[]>(this.topicLogPath(safeDate));
    if (!fromDisk) return [];
    this.topicCache.set(safeDate, fromDisk);
    this.evictOldTopicCache();
    return [...fromDisk];
  }

  private scheduleFlush(date: string): void {
    this.dirtyDates.add(date);
    if (this.firstDirtyAt === 0) {
      this.firstDirtyAt = Date.now();
    }
    if (Date.now() - this.firstDirtyAt >= 3000) {
      this.flushAll();
      return;
    }
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => {
      this.flushAll();
    }, 800);
  }

  flushAll(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    const failedDates = new Set<string>();
    for (const date of this.dirtyDates) {
      const list = this.topicCache.get(date);
      if (list) {
        try {
          writeJsonAtomic(this.topicLogPath(date), list);
        } catch (err) {
          console.error(`[LocalDataStorage] failed to flush topics-${date}.json:`, err);
          failedDates.add(date);
        }
      }
    }
    this.dirtyDates = failedDates;
    this.firstDirtyAt = failedDates.size > 0 ? Date.now() : 0;
    this.evictOldTopicCache();
  }

  appendTopicRecord(record: TopicRecord): void {
    const date = isValidDateKey(record.date) ? record.date : formatDateKey(record.timestamp);
    const list = this.getTopicsByDate(date);
    const existingIdx = list.findIndex((r) => r.id === record.id);
    if (existingIdx !== -1) {
      list[existingIdx] = record;
    } else {
      list.unshift(record);
    }
    if (list.length > 5000) list.length = 5000;
    this.topicCache.set(date, list);
    this.evictOldTopicCache();
    this.scheduleFlush(date);
  }

  updateTopicRecord(
    date: string,
    id: string,
    patch: Partial<TopicRecord>,
  ): TopicRecord | null {
    const safeDate = isValidDateKey(date) ? date : formatDateKey();
    const list = this.getTopicsByDate(safeDate);
    const idx = list.findIndex((r) => r.id === id);
    if (idx === -1) return null;
    list[idx] = { ...list[idx], ...patch };
    this.topicCache.set(safeDate, list);
    this.evictOldTopicCache();
    this.scheduleFlush(safeDate);
    return list[idx];
  }

  updateTopicRecordAcrossRecentDates(
    id: string,
    patch: Partial<TopicRecord>,
  ): TopicRecord | null {
    const dates = this.listTopicDates().slice(0, 5);
    for (const d of dates) {
      const updated = this.updateTopicRecord(d, id, patch);
      if (updated) return updated;
    }
    return null;
  }

  clearTopicsByDate(date = formatDateKey()): void {
    const safeDate = isValidDateKey(date) ? date : formatDateKey();
    this.flushAll();
    this.topicCache.delete(safeDate);
    this.dirtyDates.delete(safeDate);
    const path = this.topicLogPath(safeDate);
    if (existsSync(path)) {
      unlinkSync(path);
    }
  }

  listTopicDates(): string[] {
    const today = formatDateKey();
    const dates = new Set<string>([today, ...this.topicCache.keys()]);
    for (const name of readdirSync(this.logsDir)) {
      const m = name.match(/^topics-(\d{4}-\d{2}-\d{2})\.json$/);
      if (m) dates.add(m[1]);
    }
    return [...dates].sort((a, b) => b.localeCompare(a));
  }
}
