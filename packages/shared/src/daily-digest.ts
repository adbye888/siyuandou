import { hasHighIntentTag } from './buyer-tags.js';
import {
  classifyTopicMessage,
  dedupeTopicRecords,
  extractContextualQaExchanges,
  inferStoreAnchorRecords,
} from './insights.js';
import { buildLiveTimelineAnalytics } from './live-metrics.js';
import { extractMentionedLinkNumbers, isLookOrDetailRequest } from './live-products.js';
import { detectHostVoiceWarmupReason, findForbiddenPhraseHits } from './llm.js';
import {
  classifyTopics,
  detectQuestion,
  hasSimilarWarmup,
  matchStoreForRoom,
  normalizeText,
} from './matcher.js';
import { applyStoreToState } from './presets.js';
import {
  collectAllStoreWarmupTexts,
  collectAllWarmupAccountNicknames,
  isExactWarmupTextMatch,
  normalizeWarmupTextKey,
  type WarmupFilterContext,
} from './warmup-filter.js';
import type {
  AssistantStateBundle,
  CloudLiveMetricsRecord,
  CloudLiveProductRecord,
  CloudTopicRecord,
  DailyDigestConfig,
  DailyDigestReport,
  DailyDigestWebhookType,
  DailyFaqCandidate,
  DailyWarmupCandidate,
  MissingProductGapItem,
  OperatorActionEvent,
  StoreDailyDigest,
  StoreProfile,
  WarmupEffectivenessItem,
} from './types.js';

export const DEFAULT_DAILY_DIGEST_CONFIG: DailyDigestConfig = {
  enabled: true,
  runHour: 1,
  runMinute: 5,
  maxWarmupCandidatesPerStore: 12,
  maxFaqCandidatesPerStore: 8,
  minAskCount: 1,
  autoSkipExistingWarmups: true,
};

export function createDefaultDailyDigestConfig(): DailyDigestConfig {
  return { ...DEFAULT_DAILY_DIGEST_CONFIG };
}

export function normalizeDailyDigestConfig(
  raw?: Partial<DailyDigestConfig> | null,
): DailyDigestConfig {
  const base = createDefaultDailyDigestConfig();
  if (!raw || typeof raw !== 'object') return base;
  const runHour = Number(raw.runHour);
  const runMinute = Number(raw.runMinute);
  const maxWarmup = Number(raw.maxWarmupCandidatesPerStore);
  const maxFaq = Number(raw.maxFaqCandidatesPerStore);
  const minAsk = Number(raw.minAskCount);
  return {
    enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : base.enabled,
    runHour: Number.isFinite(runHour) ? Math.max(0, Math.min(23, Math.floor(runHour))) : base.runHour,
    runMinute: Number.isFinite(runMinute)
      ? Math.max(0, Math.min(59, Math.floor(runMinute)))
      : base.runMinute,
    maxWarmupCandidatesPerStore: Number.isFinite(maxWarmup)
      ? Math.max(3, Math.min(30, Math.floor(maxWarmup)))
      : base.maxWarmupCandidatesPerStore,
    maxFaqCandidatesPerStore: Number.isFinite(maxFaq)
      ? Math.max(2, Math.min(20, Math.floor(maxFaq)))
      : base.maxFaqCandidatesPerStore,
    minAskCount: Number.isFinite(minAsk)
      ? Math.max(1, Math.min(10, Math.floor(minAsk)))
      : base.minAskCount,
    autoSkipExistingWarmups:
      raw.autoSkipExistingWarmups !== undefined
        ? Boolean(raw.autoSkipExistingWarmups)
        : base.autoSkipExistingWarmups,
    notifyWebhookUrl:
      typeof raw.notifyWebhookUrl === 'string' && raw.notifyWebhookUrl.trim()
        ? raw.notifyWebhookUrl.trim().slice(0, 500)
        : undefined,
    notifyWebhookType:
      raw.notifyWebhookType === 'feishu' ||
      raw.notifyWebhookType === 'wecom' ||
      raw.notifyWebhookType === 'dingtalk' ||
      raw.notifyWebhookType === 'generic' ||
      raw.notifyWebhookType === 'auto'
        ? raw.notifyWebhookType
        : 'auto',
    notifyAdminBaseUrl:
      typeof raw.notifyAdminBaseUrl === 'string' && raw.notifyAdminBaseUrl.trim()
        ? raw.notifyAdminBaseUrl.trim().replace(/\/+$/, '').slice(0, 200)
        : undefined,
    lastNotifyAt: typeof raw.lastNotifyAt === 'number' ? raw.lastNotifyAt : undefined,
    lastNotifyError:
      typeof raw.lastNotifyError === 'string' && raw.lastNotifyError.trim()
        ? raw.lastNotifyError.trim().slice(0, 240)
        : undefined,
    lastAutoRunDate:
      typeof raw.lastAutoRunDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.lastAutoRunDate)
        ? raw.lastAutoRunDate
        : undefined,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : undefined,
    updatedBy: typeof raw.updatedBy === 'string' ? raw.updatedBy : undefined,
  };
}

const VAGUE_FILLER_WARMUP_RE =
  /^(?:在吗|有人吗|好不好|真的吗|真的假的|怎么卖|多少钱|多少|这个|那个|看看|看一下|能看吗|谢谢|谢谢主播|好的|好的谢谢|知道了|可以吗|行吗|是吗|对吗|对呀|有吗|有没有|来了|已拍|拍了|拍下|怎么买|怎么拍|几号|多大|多长|多高|什么颜色|什么材质|包邮吗)[\s？?！!。,.~～]*$/;

const AFTER_SALES_COMPLAINT_RE =
  /(差评|投诉|骗子|假货|质量太差|发错了|少发|漏发|还没收到|催发货|订单号|客服不回|申请退款|我要退货|不退货|退不了|烂了|垃圾)/;

const CONCRETE_BUYER_INTEREST_RE =
  /(看看|细节|实拍|展示|近景|量一下|对比|几号|链接|尺寸|多大|多长|多宽|多高|占地|预留|米|cm|公分|颜色|白色|胡桃|原木|灰色|黑金|香槟|实木|白蜡|樱桃|岩板|马鞍皮|不锈钢|电镀|镜子|旋转|挂几件|大衣|洞洞板|矮柜|餐边柜|衣帽架|滑轨|灯带|轮子|万向轮|承重|安装|上门|整装|发货|现货|延迟|包邮|快递|物流|优惠|活动|券后|到手|赠品|送什么|运费险|质保|保修|破损|包赔)/i;

function stableShortHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

export function cleanWarmupCandidateText(raw: string): string {
  return String(raw || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/^@\S+\s+/, '')
    .replace(/\s+/g, ' ')
    .replace(/([？?！!。,.~～])\1+/g, '$1')
    .trim();
}

export function evaluateWarmupCandidateEligibility(
  rawText: string,
  forbiddenPhrases: string[] = [],
): { ok: boolean; cleaned: string; rejectReason?: string } {
  const cleaned = cleanWarmupCandidateText(rawText);
  if (!cleaned) return { ok: false, cleaned: '', rejectReason: '空文本' };
  const coreKey = normalizeWarmupTextKey(cleaned);
  if (coreKey.length < 4) return { ok: false, cleaned, rejectReason: '过短缺少信息量' };
  if (cleaned.length > 28) return { ok: false, cleaned, rejectReason: '过长不像真实买家短问' };
  if (/^\d+(?:\.\d+)?$/.test(coreKey)) {
    return { ok: false, cleaned, rejectReason: '纯数字回复' };
  }
  if (VAGUE_FILLER_WARMUP_RE.test(cleaned)) {
    return { ok: false, cleaned, rejectReason: '过于泛化缺少上下文' };
  }
  if (AFTER_SALES_COMPLAINT_RE.test(cleaned)) {
    return { ok: false, cleaned, rejectReason: '售后/客诉内容不适合暖场' };
  }
  const hostReason = detectHostVoiceWarmupReason(cleaned);
  if (hostReason) {
    return { ok: false, cleaned, rejectReason: hostReason };
  }
  if (forbiddenPhrases.length > 0 && findForbiddenPhraseHits(cleaned, forbiddenPhrases).length > 0) {
    return { ok: false, cleaned, rejectReason: '命中禁用词红线' };
  }
  if (!detectQuestion(cleaned) && !CONCRETE_BUYER_INTEREST_RE.test(cleaned)) {
    return { ok: false, cleaned, rejectReason: '缺少明确商品咨询意图' };
  }
  return { ok: true, cleaned };
}

function formatYuanShort(val: number): string {
  const num = Number(val) || 0;
  if (num >= 10_000) return `¥${(num / 10_000).toFixed(2)}万`;
  return `¥${num.toFixed(0)}`;
}

function extractKeywordsFromQuestion(question: string, topics: string[]): string[] {
  const tokens = new Set<string>();
  for (const t of topics) {
    if (t && t !== '其他咨询' && t !== '普通互动') tokens.add(t);
  }
  const linkNums = extractMentionedLinkNumbers(question);
  for (const n of linkNums) tokens.add(`${n}号`);
  const matches =
    question.match(
      /(实木|白蜡木|黑胡桃|樱桃木|岩板|马鞍皮|不锈钢|电镀|镜子|旋转|洞洞板|滑轨|灯带|万向轮|刹车|安装|整装|包邮|发货|现货|延迟发货|运费险|质保|赠品|优惠|活动|到手价|尺寸|颜色|白色|灰色|原木色|胡桃色|矮柜|餐边柜|衣帽架|承重|楼梯房|乡镇)/g,
    ) || [];
  for (const m of matches) tokens.add(m);
  return [...tokens].slice(0, 6);
}

function resolveStoreForRecord(
  stores: StoreProfile[],
  rec: { storeId?: string; storeName?: string; roomId?: string; roomTitle?: string },
): { storeId: string; storeName: string; store?: StoreProfile } {
  if (rec.storeId) {
    const byId = stores.find((s) => s.id === rec.storeId);
    if (byId) return { storeId: byId.id, storeName: byId.name, store: byId };
  }
  if (rec.storeName && rec.storeName !== '未绑定店铺') {
    const lower = rec.storeName.trim().toLowerCase();
    const byName = stores.find((s) => s.name.trim().toLowerCase() === lower);
    if (byName) return { storeId: byName.id, storeName: byName.name, store: byName };
  }
  const matched = matchStoreForRoom(stores, {
    roomId: rec.roomId || '',
    roomTitle: rec.roomTitle || '',
    url: '',
  });
  if (matched?.store) {
    return { storeId: matched.store.id, storeName: matched.store.name, store: matched.store };
  }
  return {
    storeId: '__unassigned__',
    storeName: rec.storeName && rec.storeName !== '未绑定店铺' ? rec.storeName : '未归属店铺',
  };
}

export interface BuildDailyDigestParams {
  date: string;
  topics: CloudTopicRecord[];
  metricsSnapshots?: CloudLiveMetricsRecord[];
  liveProducts?: CloudLiveProductRecord[];
  events?: OperatorActionEvent[];
  teamState: AssistantStateBundle;
  config?: Partial<DailyDigestConfig>;
  existingReport?: DailyDigestReport | null;
  generatedBy?: string;
  trigger?: 'auto' | 'manual';
  generatedAt?: number;
}

export function buildDailyDigestReport(params: BuildDailyDigestParams): DailyDigestReport {
  const cfg = normalizeDailyDigestConfig(params.config);
  const { date, teamState } = params;
  const stores = teamState.stores || [];
  const warmupCtx: WarmupFilterContext = {
    warmupNicknames: collectAllWarmupAccountNicknames(teamState),
    warmupTexts: collectAllStoreWarmupTexts(teamState),
  };

  // Dedupe & classify all topic records once so warmup accounts & staff are strictly isolated
  const classifiedTopics = dedupeTopicRecords(
    inferStoreAnchorRecords(params.topics || [], warmupCtx),
  );

  // Group records, metrics, and products by store
  type StoreBucket = {
    storeId: string;
    storeName: string;
    store?: StoreProfile;
    topics: CloudTopicRecord[];
    snapshots: CloudLiveMetricsRecord[];
    products: CloudLiveProductRecord[];
    events: OperatorActionEvent[];
  };
  const storeBuckets = new Map<string, StoreBucket>();
  const ensureStoreBucket = (ref: {
    storeId?: string;
    storeName?: string;
    roomId?: string;
    roomTitle?: string;
  }): StoreBucket => {
    const resolved = resolveStoreForRecord(stores, ref);
    let bucket = storeBuckets.get(resolved.storeId);
    if (!bucket) {
      bucket = {
        storeId: resolved.storeId,
        storeName: resolved.storeName,
        store: resolved.store,
        topics: [],
        snapshots: [],
        products: [],
        events: [],
      };
      storeBuckets.set(resolved.storeId, bucket);
    }
    return bucket;
  };

  for (const rec of classifiedTopics) {
    ensureStoreBucket(rec).topics.push(rec);
  }
  for (const snap of params.metricsSnapshots || []) {
    ensureStoreBucket(snap).snapshots.push(snap);
  }
  for (const prod of params.liveProducts || []) {
    ensureStoreBucket(prod).products.push(prod);
  }
  for (const ev of params.events || []) {
    if (ev.actionType !== 'warmup_fill' && ev.actionType !== 'ai_warmup') continue;
    ensureStoreBucket({
      storeId: ev.storeId,
      storeName: ev.storeName,
      roomId: ev.roomId,
      roomTitle: ev.roomTitle,
    }).events.push(ev);
  }

  const existingByStore = new Map<string, StoreDailyDigest>();
  for (const st of params.existingReport?.stores || []) {
    existingByStore.set(st.storeId, st);
  }

  const storeDigests: StoreDailyDigest[] = [];

  for (const bucket of storeBuckets.values()) {
    const effectiveState =
      bucket.store && bucket.storeId !== '__unassigned__'
        ? applyStoreToState(teamState, bucket.store.id)
        : teamState;
    const storeWarmups = effectiveState.warmups || [];
    const storeFaqs = effectiveState.faqs || [];
    const storeForbidden = effectiveState.llmConfig?.forbiddenPhrases || [];
    const storeWarmupTexts = storeWarmups
      .filter((w) => w.enabled !== false && w.text.trim())
      .map((w) => w.text.trim());
    const existingStoreDigest = existingByStore.get(bucket.storeId);

    const prevWarmupByKey = new Map<string, DailyWarmupCandidate>();
    for (const prev of existingStoreDigest?.warmupCandidates || []) {
      prevWarmupByKey.set(prev.id, prev);
      prevWarmupByKey.set(normalizeWarmupTextKey(prev.text), prev);
    }
    const prevFaqByKey = new Map<string, DailyFaqCandidate>();
    for (const prev of existingStoreDigest?.faqCandidates || []) {
      prevFaqByKey.set(prev.id, prev);
      prevFaqByKey.set(normalizeWarmupTextKey(prev.question), prev);
    }

    let excludedWarmupAccountCount = 0;
    let excludedAnchorCount = 0;
    let excludedSpamCount = 0;
    const genuineBuyerRecords: CloudTopicRecord[] = [];
    const roomIdSet = new Set<string>();
    const roomTitleSet = new Set<string>();

    for (const rec of bucket.topics) {
      const kind = classifyTopicMessage(rec, warmupCtx);
      if (kind === 'warmup_account' || rec.isWarmupAccount) {
        excludedWarmupAccountCount += 1;
        continue;
      }
      if (kind === 'system' || rec.isSystem) continue;
      if (kind === 'anchor' || rec.isAnchor) {
        excludedAnchorCount += 1;
        continue;
      }
      if (kind === 'lucky_bag_spam') {
        excludedSpamCount += 1;
        continue;
      }
      if (rec.roomId) roomIdSet.add(rec.roomId);
      if (rec.roomTitle) roomTitleSet.add(rec.roomTitle);
      genuineBuyerRecords.push(rec);
    }

    for (const snap of bucket.snapshots) {
      if (snap.roomId) roomIdSet.add(snap.roomId);
      if (snap.roomTitle) roomTitleSet.add(snap.roomTitle);
    }

    // Skip stores that have literally zero genuine buyer activity and zero metrics
    if (
      genuineBuyerRecords.length === 0 &&
      bucket.snapshots.length === 0 &&
      excludedWarmupAccountCount === 0
    ) {
      continue;
    }

    let totalBuyerQuestions = 0;
    let faqHitCount = 0;
    let unmatchedQuestionCount = 0;
    let repliedCount = 0;
    let highIntentBuyerCount = 0;
    const topicCounts = new Map<string, number>();
    const linkMentions = new Map<number, { linkNo: string; mentionCount: number; lookCount: number }>();

    interface QuestionCluster {
      key: string;
      cleanedText: string;
      rawSampleText: string;
      askCount: number;
      buyers: Set<string>;
      unmatchedCount: number;
      highIntentCount: number;
      mentionedLinks: Set<number>;
      topics: Map<string, number>;
      latestTs: number;
      filledReply?: string;
    }

    const warmupClusters = new Map<string, QuestionCluster>();
    const faqClusters = new Map<string, QuestionCluster>();

    for (const rec of genuineBuyerRecords) {
      const isQ = Boolean(rec.isQuestion);
      if (isQ) {
        totalBuyerQuestions += 1;
        if (rec.matchedFaqId) faqHitCount += 1;
        else unmatchedQuestionCount += 1;
      }
      if (rec.filledText) repliedCount += 1;
      const isHighIntent = hasHighIntentTag(rec.userTags);
      if (isHighIntent) highIntentBuyerCount += 1;

      const recTopics =
        rec.topics && rec.topics.length > 0 ? rec.topics : classifyTopics(rec.text);
      for (const t of recTopics) {
        if (t && t !== '普通互动' && t !== '系统动态') {
          topicCounts.set(t, (topicCounts.get(t) || 0) + 1);
        }
      }

      const mentioned = extractMentionedLinkNumbers(rec.text);
      const isLook = isLookOrDetailRequest(rec.text, rec.userTags);
      for (const num of mentioned) {
        const cur = linkMentions.get(num) || { linkNo: `${num}号`, mentionCount: 0, lookCount: 0 };
        cur.mentionCount += 1;
        if (isLook) cur.lookCount += 1;
        linkMentions.set(num, cur);
      }

      const buyerIdentity =
        rec.authorKey || normalizeText(rec.author || '') || `anon_${rec.id}`;

      // 1) Warmup candidate clustering (accept real questions + concrete look/detail asks)
      const elig = evaluateWarmupCandidateEligibility(rec.text, storeForbidden);
      if (elig.ok) {
        const key = normalizeWarmupTextKey(elig.cleaned);
        let cluster = warmupClusters.get(key);
        if (!cluster) {
          cluster = {
            key,
            cleanedText: elig.cleaned,
            rawSampleText: rec.text.trim(),
            askCount: 0,
            buyers: new Set(),
            unmatchedCount: 0,
            highIntentCount: 0,
            mentionedLinks: new Set(),
            topics: new Map(),
            latestTs: rec.timestamp || 0,
          };
          warmupClusters.set(key, cluster);
        }
        cluster.askCount += 1;
        cluster.buyers.add(buyerIdentity);
        if (isQ && !rec.matchedFaqId) cluster.unmatchedCount += 1;
        if (isHighIntent) cluster.highIntentCount += 1;
        for (const num of mentioned) cluster.mentionedLinks.add(num);
        for (const t of recTopics) {
          if (t && t !== '普通互动' && t !== '系统动态') {
            cluster.topics.set(t, (cluster.topics.get(t) || 0) + 1);
          }
        }
        if ((rec.timestamp || 0) >= cluster.latestTs) {
          cluster.latestTs = rec.timestamp || 0;
          if (elig.cleaned.length >= 5 && elig.cleaned.length <= 16) {
            cluster.cleanedText = elig.cleaned;
          }
        }
      }

      // 2) Unmatched FAQ candidate clustering
      if (isQ && !rec.matchedFaqId) {
        const cleanedQ = cleanWarmupCandidateText(rec.text);
        const qKey = normalizeWarmupTextKey(cleanedQ);
        if (qKey.length >= 4 && !VAGUE_FILLER_WARMUP_RE.test(cleanedQ)) {
          let cluster = faqClusters.get(qKey);
          if (!cluster) {
            cluster = {
              key: qKey,
              cleanedText: cleanedQ,
              rawSampleText: rec.text.trim(),
              askCount: 0,
              buyers: new Set(),
              unmatchedCount: 0,
              highIntentCount: 0,
              mentionedLinks: new Set(),
              topics: new Map(),
              latestTs: rec.timestamp || 0,
              filledReply: rec.filledText?.trim() || undefined,
            };
            faqClusters.set(qKey, cluster);
          }
          cluster.askCount += 1;
          cluster.unmatchedCount += 1;
          cluster.buyers.add(buyerIdentity);
          if (isHighIntent) cluster.highIntentCount += 1;
          for (const num of mentioned) cluster.mentionedLinks.add(num);
          for (const t of recTopics) {
            if (t && t !== '普通互动' && t !== '系统动态') {
              cluster.topics.set(t, (cluster.topics.get(t) || 0) + 1);
            }
          }
          if (!cluster.filledReply && rec.filledText?.trim()) {
            cluster.filledReply = rec.filledText.trim();
          }
        }
      }
    }

    // Extract contextual QA exchanges to enrich FAQ candidate suggested answers with real anchor/admin replies
    const qaExchanges = extractContextualQaExchanges(bucket.topics, 40, warmupCtx);
    const replyByQuestionKey = new Map<string, string>();
    for (const ex of qaExchanges) {
      const qKey = normalizeWarmupTextKey(cleanWarmupCandidateText(ex.questionText));
      if (!qKey || replyByQuestionKey.has(qKey)) continue;
      const candidateReply = ex.operatorReply?.trim() || ex.anchorReplies[0]?.trim();
      if (candidateReply && candidateReply.length >= 4) {
        replyByQuestionKey.set(qKey, candidateReply.slice(0, 120));
      }
    }

    // Score and build warmup candidates
    const warmupCandidates: DailyWarmupCandidate[] = [];
    for (const c of warmupClusters.values()) {
      const id = `dw_${bucket.storeId}_${stableShortHash(c.key)}`;
      const prev = prevWarmupByKey.get(id) || prevWarmupByKey.get(c.key);
      const alreadyInLibrary =
        hasSimilarWarmup(storeWarmups, c.cleanedText) ||
        isExactWarmupTextMatch(c.cleanedText, storeWarmupTexts, 4);

      if (cfg.autoSkipExistingWarmups && alreadyInLibrary && prev?.status !== 'accepted') {
        continue;
      }
      if (c.askCount < cfg.minAskCount && c.highIntentCount === 0 && !prev) {
        continue;
      }

      const sortedTopics = [...c.topics.entries()].sort((a, b) => b[1] - a[1]);
      const category = sortedTopics[0]?.[0] || '高频暖场';
      const mentionedLinkNos = [...c.mentionedLinks]
        .sort((a, b) => a - b)
        .map((n) => `${n}号`);

      const lengthBonus = c.cleanedText.length >= 5 && c.cleanedText.length <= 16 ? 12 : 4;
      const topicBonus = category !== '其他咨询' && category !== '高频暖场' ? 8 : 2;
      const score =
        c.askCount * 18 +
        c.buyers.size * 14 +
        c.highIntentCount * 12 +
        (c.unmatchedCount > 0 ? 10 : 0) +
        (mentionedLinkNos.length > 0 ? 6 : 0) +
        lengthBonus +
        topicBonus;

      const reasonParts: string[] = [
        `今日 ${c.askCount} 次真实买家提问（${c.buyers.size} 人）`,
      ];
      if (c.highIntentCount > 0) reasonParts.push(`含 ${c.highIntentCount} 次高意向买家`);
      if (c.unmatchedCount > 0) reasonParts.push(`未命中 FAQ ${c.unmatchedCount} 次`);
      if (mentionedLinkNos.length > 0) reasonParts.push(`关联 ${mentionedLinkNos.join('/')}`);

      warmupCandidates.push({
        id,
        text: prev?.status === 'accepted' ? prev.text : c.cleanedText,
        rawSampleText: c.rawSampleText,
        category: prev?.category || category,
        askCount: c.askCount,
        uniqueBuyerCount: c.buyers.size,
        unmatchedCount: c.unmatchedCount,
        highIntentCount: c.highIntentCount,
        mentionedLinkNos,
        score,
        reason: reasonParts.join(' · '),
        alreadyInLibrary,
        status: prev?.status || 'pending',
        decidedAt: prev?.decidedAt,
        decidedBy: prev?.decidedBy,
      });
    }

    // Preserve any previously accepted/dismissed warmup items from existing digest even if now filtered
    const emittedWarmupIds = new Set(warmupCandidates.map((w) => w.id));
    for (const prev of existingStoreDigest?.warmupCandidates || []) {
      if ((prev.status === 'accepted' || prev.status === 'dismissed') && !emittedWarmupIds.has(prev.id)) {
        warmupCandidates.push({ ...prev });
        emittedWarmupIds.add(prev.id);
      }
    }

    warmupCandidates.sort(
      (a, b) =>
        b.score - a.score ||
        b.askCount - a.askCount ||
        b.uniqueBuyerCount - a.uniqueBuyerCount,
    );
    const trimmedWarmups = warmupCandidates.slice(0, cfg.maxWarmupCandidatesPerStore);

    // Score and build unmatched FAQ candidates
    const existingFaqKeySet = new Set(
      storeFaqs.map((f) => normalizeWarmupTextKey(f.question)).filter(Boolean),
    );
    const faqCandidates: DailyFaqCandidate[] = [];
    for (const c of faqClusters.values()) {
      const id = `df_${bucket.storeId}_${stableShortHash(c.key)}`;
      const prev = prevFaqByKey.get(id) || prevFaqByKey.get(c.key);
      if (existingFaqKeySet.has(c.key) && prev?.status !== 'accepted') continue;
      const sortedTopics = [...c.topics.entries()].sort((a, b) => b[1] - a[1]);
      const category = sortedTopics[0]?.[0] || '买家高频咨询';
      const mentionedLinkNos = [...c.mentionedLinks]
        .sort((a, b) => a - b)
        .map((n) => `${n}号`);
      faqCandidates.push({
        id,
        question: prev?.status === 'accepted' ? prev.question : c.cleanedText,
        category: prev?.category || category,
        keywords:
          prev?.keywords?.length
            ? prev.keywords
            : extractKeywordsFromQuestion(c.cleanedText, sortedTopics.map((x) => x[0])),
        askCount: c.askCount,
        unmatchedCount: c.unmatchedCount,
        suggestedAnswer:
          prev?.suggestedAnswer || c.filledReply || replyByQuestionKey.get(c.key) || undefined,
        mentionedLinkNos,
        status: prev?.status || 'pending',
        decidedAt: prev?.decidedAt,
        decidedBy: prev?.decidedBy,
      });
    }
    faqCandidates.sort(
      (a, b) =>
        b.unmatchedCount - a.unmatchedCount ||
        b.askCount - a.askCount ||
        Number(Boolean(b.suggestedAnswer)) - Number(Boolean(a.suggestedAnswer)),
    );
    const trimmedFaqs = faqCandidates.slice(0, cfg.maxFaqCandidatesPerStore);

    // Metrics summary via shared live-metrics engine
    const timeline =
      bucket.snapshots.length > 0
        ? buildLiveTimelineAnalytics(bucket.snapshots, bucket.topics, {
            date,
            bucketMinutes: 30,
            warmupCtx,
          })
        : null;
    const cumulativeGmvYuan = timeline?.latestSnapshot?.cumulativeGmvYuan || 0;
    const deltaGmvYuan = timeline?.totalDeltaGmvYuan || 0;
    const deltaOrders = timeline?.totalDeltaOrders || 0;
    const peakOnlineUsers = timeline?.peakOnlineBucket?.maxOnlineUsers || 0;
    const peakGmvLabel = timeline?.peakGmvBucket?.label;
    const peakCommentLabel = timeline?.peakCommentBucket?.label;

    const topTopics = [...topicCounts.entries()]
      .map(([topic, count]) => ({ topic, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8);

    const productTitleByLink = new Map<string, string>();
    for (const p of bucket.products) {
      const numMatch = String(p.linkNo || p.linkIndex).match(/(\d+)/);
      if (numMatch) productTitleByLink.set(`${Number(numMatch[1])}号`, p.title);
    }
    const productByLinkNum = new Map<number, CloudLiveProductRecord>();
    for (const p of bucket.products) {
      const numMatch = String(p.linkNo || p.linkIndex).match(/(\d+)/);
      if (numMatch) {
        const ln = Number(numMatch[1]);
        productTitleByLink.set(`${ln}号`, p.title);
        if (!productByLinkNum.has(ln)) productByLinkNum.set(ln, p);
      }
    }
    const hotMentionedLinks = [...linkMentions.values()]
      .sort((a, b) => b.mentionCount - a.mentionCount || b.lookCount - a.lookCount)
      .slice(0, 6)
      .map((item) => ({
        ...item,
        title: productTitleByLink.get(item.linkNo),
      }));

    // 3) Warmup lift effectiveness: correlate warmup_fill / ai_warmup events with 90s genuine buyer comments & 3m order spikes
    const warmupSendMap = new Map<
      string,
      {
        key: string;
        text: string;
        sendCount: number;
        triggeredSendCount: number;
        triggeredBuyerCount: number;
        triggeredQuestionCount: number;
        triggeredOrderCount: number;
        triggeredGmvYuan: number;
      }
    >();
    const sortedGenuineBuyers = [...genuineBuyerRecords].sort(
      (a, b) => (a.timestamp || 0) - (b.timestamp || 0),
    );
    const orderSpikes = timeline?.orderSpikes || [];
    for (const ev of bucket.events) {
      const cleanPreview = cleanWarmupCandidateText(ev.textPreview || '');
      const key = normalizeWarmupTextKey(cleanPreview);
      if (key.length < 4) continue;
      const t0 = ev.timestamp || 0;
      const windowEnd = t0 + 90_000;
      const orderEnd = t0 + 180_000;
      let buyerHits = 0;
      let questionHits = 0;
      for (const b of sortedGenuineBuyers) {
        const ts = b.timestamp || 0;
        if (ts < t0 + 2_000) continue;
        if (ts > windowEnd) break;
        buyerHits += 1;
        if (b.isQuestion) questionHits += 1;
      }
      let spikeOrders = 0;
      let spikeGmv = 0;
      for (const sp of orderSpikes) {
        if (sp.timestamp >= t0 && sp.timestamp <= orderEnd) {
          spikeOrders += sp.deltaOrders || 0;
          spikeGmv += sp.deltaGmvYuan || 0;
        }
      }
      const cur = warmupSendMap.get(key) || {
        key,
        text: cleanPreview,
        sendCount: 0,
        triggeredSendCount: 0,
        triggeredBuyerCount: 0,
        triggeredQuestionCount: 0,
        triggeredOrderCount: 0,
        triggeredGmvYuan: 0,
      };
      cur.sendCount += 1;
      if (buyerHits > 0) cur.triggeredSendCount += 1;
      cur.triggeredBuyerCount += buyerHits;
      cur.triggeredQuestionCount += questionHits;
      cur.triggeredOrderCount += spikeOrders;
      cur.triggeredGmvYuan = Number((cur.triggeredGmvYuan + spikeGmv).toFixed(2));
      if (cleanPreview.length > cur.text.length) cur.text = cleanPreview;
      warmupSendMap.set(key, cur);
    }

    const warmupEffectiveness: WarmupEffectivenessItem[] = [...warmupSendMap.values()]
      .map((item) => {
        const liftRate = item.sendCount > 0 ? item.triggeredSendCount / item.sendCount : 0;
        const avgBuyerRepliesPerSend =
          item.sendCount > 0 ? Number((item.triggeredBuyerCount / item.sendCount).toFixed(2)) : 0;
        const matchedLib = storeWarmups.find((w) => {
          const wk = normalizeWarmupTextKey(w.text);
          return wk === item.key || (item.key.length >= 6 && wk.startsWith(item.key));
        });
        const verdict: WarmupEffectivenessItem['verdict'] =
          liftRate >= 0.5 || item.triggeredOrderCount > 0 || avgBuyerRepliesPerSend >= 2
            ? 'high_impact'
            : (item.sendCount >= 2 &&
                  item.triggeredSendCount === 0 &&
                  item.triggeredOrderCount === 0) ||
                (item.sendCount >= 3 && liftRate <= 0.2 && item.triggeredOrderCount === 0)
              ? 'low_impact'
              : 'normal';
        return {
          ...item,
          liftRate: Number(liftRate.toFixed(3)),
          avgBuyerRepliesPerSend,
          verdict,
          inLibraryWarmupId: matchedLib?.id,
          enabledInLibrary: matchedLib ? matchedLib.enabled !== false : undefined,
        };
      })
      .sort(
        (a, b) =>
          b.triggeredOrderCount - a.triggeredOrderCount ||
          b.liftRate - a.liftRate ||
          b.sendCount - a.sendCount,
      )
      .slice(0, 20);

    // 4) Hot mentioned links missing critical product library parameters (dimensions/material/colors/install/shipping)
    const storeProducts = effectiveState.products || [];
    const unmatchedByLinkNum = new Map<number, string[]>();
    for (const rec of genuineBuyerRecords) {
      if (!rec.isQuestion || rec.matchedFaqId) continue;
      for (const num of extractMentionedLinkNumbers(rec.text)) {
        const arr = unmatchedByLinkNum.get(num) || [];
        if (arr.length < 3 && !arr.includes(rec.text.trim())) {
          arr.push(rec.text.trim());
        }
        unmatchedByLinkNum.set(num, arr);
      }
    }

    const missingProductGaps: MissingProductGapItem[] = [];
    for (const [linkNum, stat] of linkMentions.entries()) {
      const sampleQs = unmatchedByLinkNum.get(linkNum) || [];
      if (stat.mentionCount < 2 && sampleQs.length === 0) continue;
      const liveProd = productByLinkNum.get(linkNum);
      const libProd = storeProducts.find((p) => {
        if (liveProd?.productId && p.douyinProductId && p.douyinProductId.trim() === liveProd.productId.trim()) {
          return true;
        }
        const m = String(p.linkNo || '').match(/(\d+)/);
        return Boolean(m && Number(m[1]) === linkNum);
      });
      const missingFields: string[] = [];
      if (!libProd) {
        missingFields.push('未录入商品库', '尺寸规格', '材质工艺', '安装说明', '发货时效');
      } else {
        if (!String(libProd.dimensions || '').trim()) missingFields.push('尺寸规格');
        if (!String(libProd.material || '').trim()) missingFields.push('材质工艺');
        if (!String(libProd.colors || '').trim()) missingFields.push('可选颜色');
        if (!String(libProd.installationInfo || '').trim()) missingFields.push('安装说明');
        if (!String(libProd.shippingInfo || '').trim() && !String(libProd.shipFrom || '').trim()) {
          missingFields.push('发货地/时效');
        }
      }
      if (!libProd || missingFields.length >= 2) {
        missingProductGaps.push({
          linkNo: `${linkNum}号链接`,
          linkIndex: linkNum,
          productId: liveProd?.productId || libProd?.douyinProductId,
          liveTitle: liveProd?.title || libProd?.name,
          thumbnailUrl: liveProd?.thumbnailUrl || libProd?.thumbnailUrl,
          priceText:
            liveProd?.priceText ||
            (liveProd?.minPriceYuan ? `¥${liveProd.minPriceYuan}` : libProd?.priceInfo || undefined),
          mentionCount: stat.mentionCount,
          lookCount: stat.lookCount,
          unmatchedSampleQuestions: sampleQs,
          missingFields,
          inLibraryProductId: libProd?.id,
        });
      }
    }
    missingProductGaps.sort(
      (a, b) => b.mentionCount - a.mentionCount || b.missingFields.length - a.missingFields.length,
    );
    const trimmedProductGaps = missingProductGaps.slice(0, 10);
    const lowImpactWarmups = warmupEffectiveness.filter(
      (w) => w.verdict === 'low_impact' && w.enabledInLibrary !== false,
    );

    const faqHitRate = totalBuyerQuestions > 0 ? faqHitCount / totalBuyerQuestions : 0;
    const replyRate =
      totalBuyerQuestions > 0
        ? Math.min(1, repliedCount / totalBuyerQuestions)
        : genuineBuyerRecords.length > 0
          ? Math.min(1, repliedCount / genuineBuyerRecords.length)
          : 0;

    const pendingWarmupsCount = trimmedWarmups.filter((w) => w.status === 'pending').length;
    const pendingFaqsCount = trimmedFaqs.filter((f) => f.status === 'pending').length;

    const summaryHeadline =
      totalBuyerQuestions > 0
        ? `真实买家提问 ${totalBuyerQuestions} 条（已剔除己方小号 ${excludedWarmupAccountCount} 条），FAQ 命中率 ${Math.round(faqHitRate * 100)}%，为你筛出 ${trimmedWarmups.length} 条高热真实买家暖场建议。`
        : cumulativeGmvYuan > 0
          ? `当日累计成交 ${formatYuanShort(cumulativeGmvYuan)}（已剔除己方小号 ${excludedWarmupAccountCount} 条），暂无足够真实买家提问。`
          : `当日共采有效买家互动 ${genuineBuyerRecords.length} 条（已剔除己方小号 ${excludedWarmupAccountCount} 条）。`;

    const highlights: string[] = [];
    if (cumulativeGmvYuan > 0) {
      highlights.push(
        `成交表现：累计成交 ${formatYuanShort(cumulativeGmvYuan)}${deltaOrders > 0 ? `，采样新增 ${deltaOrders} 单` : ''}${peakOnlineUsers > 0 ? `，在线峰值 ${peakOnlineUsers} 人` : ''}${peakGmvLabel ? `，出单高峰 ${peakGmvLabel}` : ''}。`,
      );
    }
    if (hotMentionedLinks.length > 0) {
      const topLinksStr = hotMentionedLinks
        .slice(0, 3)
        .map((l) => `${l.linkNo}(提${l.mentionCount}次${l.lookCount > 0 ? `/求看${l.lookCount}` : ''})`)
        .join('、');
      highlights.push(`最热咨询链接：${topLinksStr}，适合作为次日主推与暖场高频引流款。`);
    }
    if (topTopics.length > 0) {
      highlights.push(
        `买家最关心话题：${topTopics
          .slice(0, 4)
          .map((t) => `${t.topic}(${t.count})`)
          .join(' · ')}。`,
      );
    }

    const actionItems: string[] = [];
    if (pendingWarmupsCount > 0) {
      actionItems.push(
        `有 ${pendingWarmupsCount} 条真实买家高频短问待审核，建议勾选优质项一键加入「${bucket.storeName}」暖场库。`,
      );
    }
    if (pendingFaqsCount > 0) {
      actionItems.push(
        `有 ${pendingFaqsCount} 条未命中 FAQ 的高频疑问待补充（最高频：「${trimmedFaqs[0].question}」出现 ${trimmedFaqs[0].unmatchedCount} 次）。`,
      );
    }
    if (trimmedProductGaps.length > 0) {
      actionItems.push(
        `发现 ${trimmedProductGaps.length} 个高频咨询链接缺少核心商品参数（如 ${trimmedProductGaps[0].linkNo} 缺「${trimmedProductGaps[0].missingFields.slice(0, 3).join('/')}」），建议点击快捷补齐让 AI 秒答精准。`,
      );
    }
    if (lowImpactWarmups.length > 0) {
      actionItems.push(
        `有 ${lowImpactWarmups.length} 条暖场发过多次但 90 秒内撬动率偏低（如「${lowImpactWarmups[0].text}」），建议一键停用换新。`,
      );
    }
    if (highIntentBuyerCount > 0 && replyRate < 0.5) {
      actionItems.push(
        `本场含 ${highIntentBuyerCount} 条高意向买家互动但中控填回率偏低（${Math.round(replyRate * 100)}%），建议次日重点开启中控台高意向筛选。`,
      );
    }

    storeDigests.push({
      storeId: bucket.storeId,
      storeName: bucket.storeName,
      roomIds: [...roomIdSet],
      roomTitles: [...roomTitleSet],
      totalBuyerComments: genuineBuyerRecords.length,
      totalBuyerQuestions,
      faqHitCount,
      faqHitRate,
      unmatchedQuestionCount,
      repliedCount,
      replyRate,
      highIntentBuyerCount,
      excludedWarmupAccountCount,
      excludedAnchorCount,
      excludedSpamCount,
      cumulativeGmvYuan,
      deltaGmvYuan,
      deltaOrders,
      peakOnlineUsers,
      peakGmvLabel,
      peakCommentLabel,
      topTopics,
      hotMentionedLinks,
      summaryHeadline,
      highlights,
      actionItems,
      warmupCandidates: trimmedWarmups,
      faqCandidates: trimmedFaqs,
      warmupEffectiveness,
      missingProductGaps: trimmedProductGaps,
    });
  }

  storeDigests.sort(
    (a, b) =>
      b.totalBuyerQuestions - a.totalBuyerQuestions ||
      b.cumulativeGmvYuan - a.cumulativeGmvYuan ||
      b.totalBuyerComments - a.totalBuyerComments,
  );

  const totalExcludedWarmupMessages = storeDigests.reduce(
    (sum, s) => sum + s.excludedWarmupAccountCount,
    0,
  );
  const totalBuyerQuestions = storeDigests.reduce((sum, s) => sum + s.totalBuyerQuestions, 0);
  const pendingWarmupCount = storeDigests.reduce(
    (sum, s) => sum + s.warmupCandidates.filter((w) => w.status === 'pending').length,
    0,
  );
  const pendingFaqCount = storeDigests.reduce(
    (sum, s) => sum + s.faqCandidates.filter((f) => f.status === 'pending').length,
    0,
  );
  const missingProductGapCount = storeDigests.reduce(
    (sum, s) => sum + (s.missingProductGaps?.length || 0),
    0,
  );
  const lowImpactWarmupCount = storeDigests.reduce(
    (sum, s) =>
      sum +
      (s.warmupEffectiveness || []).filter(
        (w) => w.verdict === 'low_impact' && w.enabledInLibrary !== false,
      ).length,
    0,
  );

  return {
    id: `digest_${date}`,
    date,
    generatedAt: params.generatedAt || Date.now(),
    generatedBy: params.generatedBy || 'system',
    trigger: params.trigger || 'manual',
    totalExcludedWarmupMessages,
    totalBuyerQuestions,
    pendingWarmupCount,
    pendingFaqCount,
    missingProductGapCount,
    lowImpactWarmupCount,
    stores: storeDigests,
  };
}

export function detectWebhookPlatform(
  webhookUrl: string,
  preferred?: DailyDigestWebhookType,
): Exclude<DailyDigestWebhookType, 'auto'> {
  if (preferred && preferred !== 'auto') return preferred;
  const lower = String(webhookUrl || '').toLowerCase();
  if (lower.includes('open.feishu.cn') || lower.includes('larksuite.com')) return 'feishu';
  if (lower.includes('qyapi.weixin.qq.com')) return 'wecom';
  if (lower.includes('oapi.dingtalk.com')) return 'dingtalk';
  return 'generic';
}

export function buildDailyDigestWebhookPayload(
  report: DailyDigestReport,
  config?: Partial<DailyDigestConfig>,
): {
  platform: Exclude<DailyDigestWebhookType, 'auto'>;
  title: string;
  markdown: string;
  body: Record<string, unknown>;
} {
  const platform = detectWebhookPlatform(config?.notifyWebhookUrl || '', config?.notifyWebhookType);
  const totalGmv = report.stores.reduce((s, st) => s + (st.cumulativeGmvYuan || 0), 0);
  const title = `📊 抖音直播每日复盘与暖场推荐（${report.date}）`;

  const lines: string[] = [
    `**${title}**`,
    `> 真实买家提问 **${report.totalBuyerQuestions}** 条 · 已自动排除己方小号 **${report.totalExcludedWarmupMessages}** 条${totalGmv > 0 ? ` · 汇总成交 **${formatYuanShort(totalGmv)}**` : ''}`,
    `> 待审暖场 **${report.pendingWarmupCount}** 条 · 待补 FAQ **${report.pendingFaqCount}** 条 · 热问缺参链接 **${report.missingProductGapCount || 0}** 个${(report.lowImpactWarmupCount || 0) > 0 ? ` · 低效暖场 **${report.lowImpactWarmupCount}** 条` : ''}`,
    '',
  ];

  for (const st of report.stores.slice(0, 6)) {
    const pendingW = st.warmupCandidates.filter((w) => w.status === 'pending');
    const hotLinks = st.hotMentionedLinks
      .slice(0, 3)
      .map((l) => `${l.linkNo}(${l.mentionCount})`)
      .join('、');
    lines.push(
      `**【${st.storeName}】** 提问 ${st.totalBuyerQuestions} 条 / FAQ命中 ${Math.round(st.faqHitRate * 100)}%${st.cumulativeGmvYuan > 0 ? ` / 成交 ${formatYuanShort(st.cumulativeGmvYuan)}` : ''}${hotLinks ? ` / 热问：${hotLinks}` : ''}`,
    );
    if (pendingW.length > 0) {
      lines.push(
        `  - 推荐暖场：${pendingW
          .slice(0, 3)
          .map((w) => `「${w.text}」(${w.askCount}次)`)
          .join('、')}`,
      );
    }
    if ((st.missingProductGaps || []).length > 0) {
      lines.push(
        `  - 缺参提醒：${st.missingProductGaps!
          .slice(0, 2)
          .map((g) => `${g.linkNo}(缺${g.missingFields.slice(0, 2).join('/')})`)
          .join('、')}`,
      );
    }
  }

  if (config?.notifyAdminBaseUrl) {
    lines.push('', `👉 后台一键审核与下发：${config.notifyAdminBaseUrl}`);
  }

  const markdown = lines.join('\n');
  let body: Record<string, unknown>;
  if (platform === 'feishu') {
    body = {
      msg_type: 'interactive',
      card: {
        header: {
          title: { tag: 'plain_text', content: title },
          template: 'blue',
        },
        elements: [
          {
            tag: 'markdown',
            content: markdown,
          },
        ],
      },
    };
  } else if (platform === 'wecom') {
    body = {
      msgtype: 'markdown',
      markdown: { content: markdown },
    };
  } else if (platform === 'dingtalk') {
    body = {
      msgtype: 'markdown',
      markdown: { title, text: markdown },
    };
  } else {
    body = {
      event: 'daily_digest',
      date: report.date,
      title,
      markdown,
      summary: {
        totalBuyerQuestions: report.totalBuyerQuestions,
        totalExcludedWarmupMessages: report.totalExcludedWarmupMessages,
        pendingWarmupCount: report.pendingWarmupCount,
        pendingFaqCount: report.pendingFaqCount,
        missingProductGapCount: report.missingProductGapCount || 0,
        lowImpactWarmupCount: report.lowImpactWarmupCount || 0,
      },
    };
  }

  return { platform, title, markdown, body };
}
