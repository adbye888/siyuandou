import {
  aggregateTopicInsights,
  analyzeLiveProducts,
  applyLlmProfileToConfig,
  applyStoreToState,
  buildLlmAttemptPlan,
  collectAllStoreWarmupTexts,
  collectAllWarmupAccountNicknames,
  filterRepliesByForbiddenPhrases,
  formatForbiddenPhrasesPromptBlock,
  formatProductCatalog,
  generateId,
  normalizeForbiddenPhrases,
  type AiFaqSuggestion,
  type AssistantStateBundle,
  type AudioChunkRecord,
  type AudioRecordingMode,
  type AudioRewrittenScriptItem,
  type AudioScriptAnalysisResult,
  type AudioScriptDiagnosisItem,
  type AudioScriptShortcutSuggestion,
  type AudioScriptStructureItem,
  type AudioSessionRecord,
  type CloudLiveProductRecord,
  type CloudTopicRecord,
  type LlmConfig,
  type ProductItem,
} from '@douyin-assistant/shared';
import { parseAnalysisJson } from './ai-analysis.js';
import { executeCloudChatCompletion, sleep } from './llm-executor.js';

export const LONG_AUDIO_SINGLE_SHOT_MAX_SEC = 1800;
export const MAX_MAP_GROUPS = 10;
const MAP_STAGE_WINDOW_MAX_SEC = 1200;
const MIN_PRODUCT_GROUP_DURATION_SEC = 180;

export type ChatMessage = { role: 'system' | 'user'; content: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanString(value: unknown, max = 500): string {
  return String(value ?? '').trim().slice(0, max);
}

function cleanStringArray(value: unknown, maxItems = 8, maxChars = 40): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((v) => cleanString(v, maxChars))
    .filter(Boolean)
    .slice(0, maxItems);
}

function formatOffsetLabel(sec: number): string {
  const safe = Math.max(0, Math.round(sec));
  const mins = Math.floor(safe / 60);
  const remSec = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(remSec).padStart(2, '0')}`;
}

function getEffectiveChunkText(chunk: AudioChunkRecord): string {
  return String(chunk.editedText ?? chunk.transcriptText ?? '').trim();
}

function formatTranscriptChunks(chunks: AudioChunkRecord[]): string {
  if (chunks.length === 0) return '（暂无转写内容）';
  return chunks
    .map((chunk) => {
      const timeRange = `${formatOffsetLabel(chunk.startOffsetSec)}-${formatOffsetLabel(chunk.endOffsetSec)}`;
      const productTag = chunk.explainingProduct?.linkNo
        ? ` [讲解商品：${chunk.explainingProduct.linkNo}${chunk.explainingProduct.title ? ` ${chunk.explainingProduct.title}` : ''}]`
        : '';
      return `[第${chunk.chunkIndex + 1}段 ${timeRange}]${productTag}\n${getEffectiveChunkText(chunk)}`;
    })
    .join('\n\n');
}

export function buildAudioScriptPrompt(options: {
  session: AudioSessionRecord;
  chunks: AudioChunkRecord[];
  mode: AudioRecordingMode;
  targetStoreName: string;
  targetProducts: ProductItem[];
  forbiddenPhrases: string[];
  buyerQuestions?: string[];
  funnelNotes?: string[];
  mapSummaries?: string[];
}): ChatMessage[] {
  const forbiddenList = normalizeForbiddenPhrases(options.forbiddenPhrases);
  const forbiddenBlock = formatForbiddenPhrasesPromptBlock(forbiddenList);
  const productCatalogText = formatProductCatalog(
    options.targetProducts.map((p) => ({ ...p, enabled: true })),
  );
  const hasMapSummaries = Boolean(options.mapSummaries && options.mapSummaries.length > 0);
  const totalSec = options.chunks.reduce(
    (sum, c) => sum + Math.max(0, Number(c.durationSec) || 0),
    0,
  );

  const jsonSchemaBlock = [
    '输出必须是严格合法的 JSON 对象，不要 Markdown 代码块，不要解释；JSON 字符串内禁止出现未转义的双引号或直接换行符。',
    'JSON 结构：',
    JSON.stringify({
      summary: '整体复盘/拆解结论（<=180字）',
      structureBreakdown: [
        {
          stage: '开场留人 / 痛点引入 / 产品拆解 / 价值锚定 / 逼单收口',
          originalExcerpt: '原话摘录',
          technique: '使用的技巧或结构',
          strengthOrIssue: '亮点或问题诊断',
        },
      ],
      diagnosis: [
        {
          category: 'missing_spec | compliance_risk | pacing_issue | objection_handling | conversion_gap',
          title: '诊断标题',
          detail: '具体诊断与可执行改进建议',
          evidence: '原话或数据依据',
        },
      ],
      rewrittenScripts: [
        {
          title: '话术版本标题（如：30秒开场留人版 / 2分钟完整过款版）',
          productLinkNo: '对应我方链接号',
          productName: '对应我方商品名称',
          scenarioTag: '开场留人 / 完整过款 / 痛点答疑 / 逼单收口',
          durationHint: '30秒 / 2分钟',
          scriptBody: '可直接照念的完整口播逐字稿',
          deliveryTips: '语气、节奏、镜头展示动作提示',
          ...(options.mode === 'competitor_deconstruct'
            ? {
                comparisonFromOriginal:
                  '保留了同行哪段结构/钩子，剥离了哪些同行参数并替换为我方哪些真实卖点与价格',
              }
            : {}),
        },
      ],
      suggestedFaqs: [
        {
          category: '分类',
          question: '建议FAQ问题',
          keywords: ['词1', '词2'],
          answer: '官方客服答疑话术（<=45字）',
          reason: '入库理由',
        },
      ],
      suggestedShortcuts: [
        {
          category: '过款 / 材质 / 售后 / 逼单',
          title: '快捷话术标题',
          content: '可直接发到公屏的快捷话术正文',
          reason: '适用场景与理由',
        },
      ],
    }),
  ].join('\n');

  const systemLines =
    options.mode === 'competitor_deconstruct'
      ? [
          '你是抖音直播间同行话术拆解与本土化改写专家。',
          '【核心使命与绝对铁律】',
          '1. 只能拆解并提取同行话术的：开场钩子、情绪节奏、痛点切入框架、互动触发点、价值锚定与逼单结构（写入 structureBreakdown）。',
          '2. 必须 100% 剥离、清除同行的一切具体价格、材质成分、赠品机制、发货时效、售后承诺、品牌名与极限违规词，绝对不能照抄同行参数！',
          '3. 所有 rewrittenScripts、suggestedFaqs、suggestedShortcuts 必须 100% 替换为【我方目标店铺精选商品真实参数与价格口径】，真实参数表未写明的承诺严禁擅自编造。',
          '4. 每条 rewrittenScripts 都必须填写 comparisonFromOriginal，明确对比「保留了同行的什么结构技巧 + 剥离并替换了哪些我方真实参数」。',
          forbiddenBlock,
          jsonSchemaBlock,
        ]
      : [
          '你是抖音高客单直播间自播复盘与高转化话术优化专家。',
          '【核心使命与规则】',
          '1. 对照【目标店铺真实商品参数库】，检查主播口播是否遗漏关键卖点、讲错规格/材质/价格/安装/售后口径，或存在拖沓、缺乏痛点锚定与逼单动作的问题。',
          '2. 结合【真实买家高频/未命中问题】和【直播间商品转化漏斗诊断】，针对性重写高转化口播逐字稿（rewrittenScripts），并沉淀为可直接入库的 suggestedFaqs 与 suggestedShortcuts。',
          '3. 严格以目标店铺真实商品参数为唯一事实来源，资料未注明的底价、赠品或物流承诺严禁杜撰。',
          forbiddenBlock,
          jsonSchemaBlock,
        ];

  const userLines: string[] = [
    `【分析模式】${options.mode === 'competitor_deconstruct' ? '同行话术拆解与本土化重构' : '自家直播复盘与转化优化'}`,
    `【目标优化店铺】${options.targetStoreName}`,
    `【录音来源】直播间「${options.session.roomTitle || options.session.roomId}」${options.session.competitorLabel ? `（同行标签：${options.session.competitorLabel}）` : ''} | 共 ${options.chunks.length} 段转写，总时长 ${Math.round(totalSec)} 秒`,
  ];

  if (forbiddenList.length > 0) {
    userLines.push(
      '',
      '【严禁承诺与禁用词红线（输出的所有逐字稿、FAQ、快捷话术均不得出现）】',
      ...forbiddenList.map((p, idx) => `${idx + 1}. ${p}`),
    );
  }

  userLines.push(
    '',
    options.mode === 'competitor_deconstruct'
      ? '【我方目标替换商品真实参数库（所有改写必须 100% 绑定以下真实参数与价格）】'
      : '【目标店铺真实商品参数库（核对口播准确性与补充卖点的唯一依据）】',
    productCatalogText,
  );

  if (options.mode === 'own_review') {
    if (options.buyerQuestions && options.buyerQuestions.length > 0) {
      userLines.push(
        '',
        '【真实买家高频与未命中问题（已排除暖场小号）】',
        ...options.buyerQuestions.map((q, idx) => `${idx + 1}. ${q}`),
      );
    }
    if (options.funnelNotes && options.funnelNotes.length > 0) {
      userLines.push(
        '',
        '【直播间商品转化漏斗诊断】',
        ...options.funnelNotes.map((note, idx) => `${idx + 1}. ${note}`),
      );
    }
  }

  if (hasMapSummaries) {
    userLines.push(
      '',
      '【分段提炼摘要（长音频 Map 阶段汇总）】',
      ...options.mapSummaries!.map((s, idx) => `--- 第 ${idx + 1} 阶段提炼 ---\n${s}`),
    );
  } else {
    userLines.push('', '【直播间语音转写逐字稿】', formatTranscriptChunks(options.chunks));
  }

  userLines.push(
    '',
    options.mode === 'competitor_deconstruct'
      ? '请输出：2-4 个 structureBreakdown、2-4 条 diagnosis、2-3 个 rewrittenScripts（含 comparisonFromOriginal）、2-4 条 suggestedFaqs、2-4 条 suggestedShortcuts。'
      : '请输出：2-5 个 structureBreakdown、2-5 条 diagnosis、2-4 个 rewrittenScripts、2-4 条 suggestedFaqs、2-4 条 suggestedShortcuts。',
  );

  return [
    { role: 'system', content: systemLines.filter(Boolean).join('\n') },
    { role: 'user', content: userLines.join('\n') },
  ];
}

interface ChunkGroup {
  groupIndex: number;
  explainingLabel?: string;
  chunks: AudioChunkRecord[];
  durationSec: number;
}

function getChunkProductKey(chunk: AudioChunkRecord): string {
  const pid = chunk.explainingProduct?.productId?.trim();
  const linkNo = chunk.explainingProduct?.linkNo?.trim();
  return pid || linkNo || '';
}

function formatGroupExplainingLabel(chunks: AudioChunkRecord[]): string | undefined {
  const labels: string[] = [];
  const seen = new Set<string>();
  for (const chunk of chunks) {
    const linkNo = chunk.explainingProduct?.linkNo?.trim();
    if (!linkNo) continue;
    const label = chunk.explainingProduct?.title
      ? `${linkNo} ${chunk.explainingProduct.title}`
      : linkNo;
    if (!seen.has(label)) {
      seen.add(label);
      labels.push(label);
    }
  }
  return labels.length > 0 ? labels.slice(0, 3).join(' / ') : undefined;
}

function makeChunkGroup(groupIndex: number, chunks: AudioChunkRecord[]): ChunkGroup {
  const durationSec = chunks.reduce(
    (sum, c) => sum + Math.max(0, Number(c.durationSec) || 0),
    0,
  );
  return {
    groupIndex,
    explainingLabel: formatGroupExplainingLabel(chunks),
    chunks,
    durationSec,
  };
}

function buildEvenTimeGroups(chunks: AudioChunkRecord[], maxGroups: number): ChunkGroup[] {
  const totalDuration = chunks.reduce(
    (sum, c) => sum + Math.max(0, Number(c.durationSec) || 0),
    0,
  );
  const groups: ChunkGroup[] = [];
  let cursor = 0;
  let remainingDuration = totalDuration;

  while (cursor < chunks.length) {
    const remainingSlots = Math.max(1, maxGroups - groups.length);
    if (remainingSlots === 1) {
      groups.push(makeChunkGroup(groups.length + 1, chunks.slice(cursor)));
      break;
    }
    const targetDuration = remainingDuration / remainingSlots;
    const bucket: AudioChunkRecord[] = [];
    let bucketDuration = 0;
    while (cursor < chunks.length) {
      const remainingChunks = chunks.length - cursor;
      const dur = Math.max(0, Number(chunks[cursor].durationSec) || 0);
      if (
        bucket.length > 0 &&
        bucketDuration + dur > targetDuration &&
        remainingChunks >= remainingSlots
      ) {
        break;
      }
      bucket.push(chunks[cursor]);
      bucketDuration += dur;
      cursor += 1;
      if (bucketDuration >= targetDuration) {
        break;
      }
    }
    remainingDuration = Math.max(0, remainingDuration - bucketDuration);
    groups.push(makeChunkGroup(groups.length + 1, bucket));
  }

  return groups;
}

function groupChunksForMapStage(chunks: AudioChunkRecord[]): ChunkGroup[] {
  const rawBuckets: AudioChunkRecord[][] = [];
  let currentChunks: AudioChunkRecord[] = [];
  let currentKey = '';
  let currentDuration = 0;

  const flush = () => {
    if (currentChunks.length === 0) return;
    rawBuckets.push(currentChunks);
    currentChunks = [];
    currentDuration = 0;
  };

  for (const chunk of chunks) {
    const key = getChunkProductKey(chunk);
    const dur = Math.max(0, Number(chunk.durationSec) || 0);
    const shouldSplitForProduct = currentChunks.length > 0 && key !== currentKey;
    const shouldSplitForWindow =
      currentChunks.length > 0 && currentDuration + dur > MAP_STAGE_WINDOW_MAX_SEC;

    if (shouldSplitForProduct || shouldSplitForWindow) {
      flush();
    }
    if (currentChunks.length === 0) {
      currentKey = key;
    }
    currentChunks.push(chunk);
    currentDuration += dur;
  }
  flush();

  // Coalesce tiny bursts (< MIN_PRODUCT_GROUP_DURATION_SEC) into adjacent groups up to MAP_STAGE_WINDOW_MAX_SEC
  const bucketDur = (b: AudioChunkRecord[]) =>
    b.reduce((sum, c) => sum + Math.max(0, Number(c.durationSec) || 0), 0);

  const coalesced: AudioChunkRecord[][] = [];
  for (let i = 0; i < rawBuckets.length; i += 1) {
    const cur = rawBuckets[i];
    const curDur = bucketDur(cur);
    if (curDur < MIN_PRODUCT_GROUP_DURATION_SEC) {
      if (coalesced.length > 0 && bucketDur(coalesced[coalesced.length - 1]) + curDur <= MAP_STAGE_WINDOW_MAX_SEC) {
        coalesced[coalesced.length - 1] = [...coalesced[coalesced.length - 1], ...cur];
        continue;
      }
      if (i + 1 < rawBuckets.length && curDur + bucketDur(rawBuckets[i + 1]) <= MAP_STAGE_WINDOW_MAX_SEC) {
        rawBuckets[i + 1] = [...cur, ...rawBuckets[i + 1]];
        continue;
      }
    }
    coalesced.push(cur);
  }

  if (coalesced.length > MAX_MAP_GROUPS) {
    return buildEvenTimeGroups(chunks, MAX_MAP_GROUPS);
  }

  return coalesced.map((bucket, idx) => makeChunkGroup(idx + 1, bucket));
}

function buildMapStagePrompt(options: {
  group: ChunkGroup;
  totalGroups: number;
  mode: AudioRecordingMode;
  targetStoreName: string;
}): ChatMessage[] {
  const { group, totalGroups, mode, targetStoreName } = options;
  const startSec = group.chunks[0]?.startOffsetSec ?? 0;
  const endSec = group.chunks[group.chunks.length - 1]?.endOffsetSec ?? 0;
  const headerTag = group.explainingLabel ? `（讲解商品：${group.explainingLabel}）` : '';

  const system = [
    `你是抖音直播间话术【分段提炼】助手，正在处理长时录音的第 ${group.groupIndex}/${totalGroups} 段。`,
    mode === 'competitor_deconstruct'
      ? '当前为【同行拆解】模式：请提炼该时段同行的开场钩子、痛点话术结构、节奏推进与逼单技巧，并明确标出同行原话使用的价格/材质/承诺以便后续全量剥离替换。'
      : `当前为【自家复盘】模式（目标店铺：${targetStoreName}）：请提炼该时段主播核心讲解内容、展示卖点、价格/材质/安装/售后口径，以及明显的遗漏、拖沓或可优化金句。`,
    '输出纯文本要点摘要（300~500字），保留关键原话摘录与结构标签，不要编造原文未出现的内容。',
  ].join('\n');

  const user = [
    `【片段范围】第 ${group.groupIndex}/${totalGroups} 段 · 时间 ${formatOffsetLabel(startSec)}-${formatOffsetLabel(endSec)}（约 ${Math.round(group.durationSec)} 秒）${headerTag}`,
    '',
    '【分段逐字稿】',
    formatTranscriptChunks(group.chunks),
  ].join('\n');

  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

function extractOwnReviewInsights(options: {
  state: AssistantStateBundle;
  targetStoreId: string;
  topics?: CloudTopicRecord[];
  liveProducts?: CloudLiveProductRecord[];
}): { buyerQuestions: string[]; funnelNotes: string[] } {
  const { state, targetStoreId } = options;
  const rawTopics = Array.isArray(options.topics) ? options.topics : [];
  const scopedTopics = rawTopics.filter(
    (t) => !t.storeId || !targetStoreId || t.storeId === targetStoreId,
  );
  const warmupCtx = {
    warmupNicknames: collectAllWarmupAccountNicknames(state),
    warmupTexts: collectAllStoreWarmupTexts(state),
  };

  const buyerQuestions: string[] = [];
  const seenQuestions = new Set<string>();
  if (scopedTopics.length > 0) {
    const insights = aggregateTopicInsights(scopedTopics, warmupCtx);
    for (const q of insights.unmatchedQuestions.slice(0, 12)) {
      const key = q.normalizedText || q.text.trim();
      if (!key || seenQuestions.has(key)) continue;
      seenQuestions.add(key);
      buyerQuestions.push(`[未命中FAQ] ${q.text}（问 ${q.count} 次）`);
    }
    for (const q of insights.topQuestions.slice(0, 12)) {
      const key = q.normalizedText || q.text.trim();
      if (!key || seenQuestions.has(key)) continue;
      seenQuestions.add(key);
      buyerQuestions.push(`[高频提问] ${q.text}（问 ${q.count} 次，未命中 ${q.unmatchedCount} 次）`);
    }
  }

  const rawLiveProducts = Array.isArray(options.liveProducts) ? options.liveProducts : [];
  const scopedLiveProducts = rawLiveProducts.filter(
    (p) => !p.storeId || !targetStoreId || p.storeId === targetStoreId,
  );
  const funnelNotes: string[] = [];
  if (scopedLiveProducts.length > 0) {
    const summary = analyzeLiveProducts(scopedLiveProducts, scopedTopics, state.products, warmupCtx);
    const ranked = [...summary.items].sort((a, b) => {
      const priority = (diag: string) =>
        diag === 'checkout_drop'
          ? 5
          : diag === 'low_cvr'
            ? 4
            : diag === 'potential'
              ? 3
              : diag === 'low_ctr'
                ? 2
                : 1;
      return priority(b.funnelDiagnosis) - priority(a.funnelDiagnosis) || b.potentialScore - a.potentialScore;
    });

    for (const item of ranked.slice(0, 10)) {
      const linkLabel = item.linkNo || `${item.linkIndex}号链接`;
      const sampleText =
        item.sampleQuestions.length > 0
          ? ` | 买家原问：${item.sampleQuestions.slice(0, 2).join('；')}`
          : '';
      funnelNotes.push(
        `[${linkLabel}] ${item.title} | 漏斗诊断：${item.funnelDiagnosisLabel}（${item.heatReason}）| 曝光${item.exposureUcnt ?? 0}/点击${item.clickUcnt ?? 0}/成交${item.payOrderNum ?? 0}单(¥${item.payOrderGmvYuan ?? 0})${sampleText}`,
      );
    }
  }

  return { buyerQuestions, funnelNotes };
}

function buildValidAttemptPlan(config: LlmConfig, state: AssistantStateBundle) {
  const rawPlan = buildLlmAttemptPlan(config, state.llmProfiles);
  const channelCounts: Record<'primary' | 'fallback', number> = { primary: 0, fallback: 0 };
  const attempts = rawPlan.attempts.filter((item) => {
    const valid =
      Boolean(item.config.baseUrl.trim()) &&
      Boolean(item.config.model.trim()) &&
      Boolean(item.config.apiKey.trim());
    if (!valid) return false;
    if (channelCounts[item.channel] >= 2) return false;
    channelCounts[item.channel] += 1;
    return true;
  });
  return {
    attempts,
    retryDelayMs: Math.min(2000, Math.max(0, rawPlan.retryDelayMs)),
  };
}

async function runLlmStep<T>(options: {
  attempts: ReturnType<typeof buildValidAttemptPlan>['attempts'];
  retryDelayMs: number;
  messages: ChatMessage[];
  maxTokens: number;
  chatExecutor: typeof executeCloudChatCompletion;
  parseOutput: (rawText: string, finishReason?: string) => { ok: true; data: T } | { ok: false; error: string };
}): Promise<{ data: T; model: string }> {
  const { attempts, retryDelayMs, messages, maxTokens, chatExecutor, parseOutput } = options;
  let lastError = 'AI 分析失败';

  for (let index = 0; index < attempts.length; index += 1) {
    const item = attempts[index];
    const callConfig: LlmConfig = {
      ...item.config,
      thinkingEnabled: false,
      maxTokens: Math.min(4096, Math.max(maxTokens, Number(item.config.maxTokens) || maxTokens)),
    };
    const result = await chatExecutor({
      kind: 'draft',
      config: callConfig,
      messages,
      timeoutMs: 60_000,
    });

    if (result.ok) {
      const parsed = parseOutput(result.rawText, result.finishReason);
      if (parsed.ok) {
        return { data: parsed.data, model: item.config.model };
      }
      lastError = parsed.error;
    } else {
      lastError = result.error || `HTTP ${result.status}`;
    }

    const nonRetryableStatus =
      result.status === 400 ||
      result.status === 401 ||
      result.status === 403 ||
      result.status === 404 ||
      result.status === 422;
    if (nonRetryableStatus) {
      while (index + 1 < attempts.length && attempts[index + 1].channel === item.channel) {
        index += 1;
      }
    }

    if (index < attempts.length - 1 && retryDelayMs > 0) {
      await sleep(retryDelayMs);
    }
  }

  throw new Error(`AI 录音话术分析失败：${lastError}`);
}

function normalizeAudioScriptAnalysis(
  parsed: Record<string, unknown>,
  meta: {
    sessionId: string;
    mode: AudioRecordingMode;
    pipelineMode: 'single_shot' | 'two_stage_map_reduce';
    createdBy: string;
    model: string;
    llmProfileId?: string;
    targetStoreId: string;
    targetStoreName: string;
    targetProductIds: string[];
    selectedChunkIndexes: number[];
    totalAudioDurationSec: number;
    forbiddenPhrases: string[];
  },
): AudioScriptAnalysisResult {
  let blockedComplianceCount = 0;

  const structureBreakdown: AudioScriptStructureItem[] = Array.isArray(parsed.structureBreakdown)
    ? parsed.structureBreakdown
        .filter(isPlainObject)
        .slice(0, 10)
        .map((raw) => ({
          stage: cleanString(raw.stage, 60) || '关键环节',
          originalExcerpt: cleanString(raw.originalExcerpt, 300),
          technique: cleanString(raw.technique, 180),
          strengthOrIssue: cleanString(raw.strengthOrIssue, 260),
        }))
        .filter((item) => item.originalExcerpt || item.technique || item.strengthOrIssue)
    : [];

  const diagnosis: AudioScriptDiagnosisItem[] = Array.isArray(parsed.diagnosis)
    ? parsed.diagnosis
        .filter(isPlainObject)
        .slice(0, 10)
        .map((raw) => ({
          category: cleanString(raw.category, 60) || 'general',
          title: cleanString(raw.title, 100) || '待优化点',
          detail: cleanString(raw.detail, 400),
          ...(cleanString(raw.evidence, 240) ? { evidence: cleanString(raw.evidence, 240) } : {}),
        }))
        .filter((item) => item.detail)
    : [];

  const rewrittenScripts: AudioRewrittenScriptItem[] = Array.isArray(parsed.rewrittenScripts)
    ? parsed.rewrittenScripts
        .filter(isPlainObject)
        .slice(0, 8)
        .map((raw) => {
          const scriptBody = cleanString(raw.scriptBody, 2500);
          const guard = filterRepliesByForbiddenPhrases([scriptBody], meta.forbiddenPhrases);
          const complianceWarnings = guard.blocked.length > 0 ? guard.blocked[0].hits : undefined;
          if (complianceWarnings && complianceWarnings.length > 0) {
            blockedComplianceCount += 1;
          }
          const productLinkNo = cleanString(raw.productLinkNo, 40);
          const productName = cleanString(raw.productName, 120);
          const deliveryTips = cleanString(raw.deliveryTips, 300);
          const comparisonFromOriginal = cleanString(raw.comparisonFromOriginal, 500);
          return {
            id: generateId('audio_script'),
            title: cleanString(raw.title, 100) || '优化口播稿',
            ...(productLinkNo ? { productLinkNo } : {}),
            ...(productName ? { productName } : {}),
            scenarioTag: cleanString(raw.scenarioTag, 60) || '完整过款',
            durationHint: cleanString(raw.durationHint, 40) || '1分钟',
            scriptBody,
            ...(deliveryTips ? { deliveryTips } : {}),
            ...(comparisonFromOriginal ? { comparisonFromOriginal } : {}),
            ...(complianceWarnings ? { complianceWarnings } : {}),
          };
        })
        .filter((item) => item.scriptBody)
    : [];

  const suggestedFaqs: AiFaqSuggestion[] = Array.isArray(parsed.suggestedFaqs)
    ? parsed.suggestedFaqs
        .filter(isPlainObject)
        .slice(0, 10)
        .map((raw) => ({
          id: generateId('ai_faq'),
          category: cleanString(raw.category, 30) || 'AI录音沉淀',
          question: cleanString(raw.question, 180),
          keywords: cleanStringArray(raw.keywords, 10, 30),
          answer: cleanString(raw.answer, 360),
          reason: cleanString(raw.reason, 240),
        }))
        .filter((item) => {
          if (!item.question || !item.answer) return false;
          const guard = filterRepliesByForbiddenPhrases([item.answer], meta.forbiddenPhrases);
          if (guard.blocked.length > 0) {
            blockedComplianceCount += 1;
            return false;
          }
          return true;
        })
    : [];

  const suggestedShortcuts: AudioScriptShortcutSuggestion[] = Array.isArray(parsed.suggestedShortcuts)
    ? parsed.suggestedShortcuts
        .filter(isPlainObject)
        .slice(0, 10)
        .map((raw) => {
          const reason = cleanString(raw.reason, 240);
          return {
            id: generateId('audio_shortcut'),
            category: cleanString(raw.category, 30) || '口播提词',
            title: cleanString(raw.title, 80),
            content: cleanString(raw.content, 400),
            ...(reason ? { reason } : {}),
          };
        })
        .filter((item) => {
          if (!item.title || !item.content) return false;
          const guard = filterRepliesByForbiddenPhrases([item.content], meta.forbiddenPhrases);
          if (guard.blocked.length > 0) {
            blockedComplianceCount += 1;
            return false;
          }
          return true;
        })
    : [];

  const baseSummary = cleanString(parsed.summary, 700) || '已完成直播间语音转写分析与话术生成。';
  const summary =
    blockedComplianceCount > 0
      ? `${baseSummary}（合规拦截/预警 ${blockedComplianceCount} 处禁用词）`
      : baseSummary;

  return {
    id: generateId('audio_analysis'),
    sessionId: meta.sessionId,
    mode: meta.mode,
    pipelineMode: meta.pipelineMode,
    createdAt: Date.now(),
    createdBy: meta.createdBy,
    model: meta.model,
    ...(meta.llmProfileId ? { llmProfileId: meta.llmProfileId } : {}),
    targetStoreId: meta.targetStoreId,
    targetStoreName: meta.targetStoreName,
    targetProductIds: meta.targetProductIds,
    selectedChunkIndexes: meta.selectedChunkIndexes,
    totalAudioDurationSec: Math.round(meta.totalAudioDurationSec * 100) / 100,
    summary,
    structureBreakdown,
    diagnosis,
    rewrittenScripts,
    suggestedFaqs,
    suggestedShortcuts,
    blockedComplianceCount,
  };
}

export async function analyzeAudioSessionWithLlm(options: {
  session: AudioSessionRecord;
  state: AssistantStateBundle;
  targetStoreId: string;
  targetProductIds?: string[];
  selectedChunkIndexes?: number[];
  llmProfileId?: string;
  topics?: CloudTopicRecord[];
  liveProducts?: CloudLiveProductRecord[];
  createdBy: string;
  onProgress?: (progress: number, stage: string) => void;
  chatExecutor?: typeof executeCloudChatCompletion;
}): Promise<AudioScriptAnalysisResult> {
  const { session, state, targetStoreId } = options;
  const chatExecutor = options.chatExecutor ?? executeCloudChatCompletion;

  const storeState =
    targetStoreId && targetStoreId !== state.activeStoreId
      ? applyStoreToState(state, targetStoreId)
      : state;
  const targetStore =
    storeState.stores.find((s) => s.id === targetStoreId) ||
    storeState.stores.find((s) => s.id === storeState.activeStoreId);
  const resolvedStoreId = targetStore?.id || targetStoreId || storeState.activeStoreId;
  const targetStoreName = targetStore?.name || session.storeName || '当前店铺';

  const overrideProfile = options.llmProfileId
    ? storeState.llmProfiles.find((p) => p.id === options.llmProfileId)
    : undefined;
  const effectiveLlmConfig = overrideProfile
    ? applyLlmProfileToConfig(overrideProfile, storeState.llmConfig)
    : storeState.llmConfig;

  const { attempts, retryDelayMs } = buildValidAttemptPlan(effectiveLlmConfig, storeState);
  if (attempts.length === 0) {
    throw new Error('团队 AI 接口尚未配置 API Key，请先到“远程配置与提示词下发”填写并保存');
  }

  const selectedSet =
    options.selectedChunkIndexes && options.selectedChunkIndexes.length > 0
      ? new Set(options.selectedChunkIndexes)
      : null;

  const selectedChunks = [...session.chunks]
    .filter((c) => {
      if (c.status === 'failed') return false;
      if (selectedSet && !selectedSet.has(c.chunkIndex)) return false;
      return getEffectiveChunkText(c).length > 0;
    })
    .sort((a, b) => a.chunkIndex - b.chunkIndex);

  if (selectedChunks.length === 0) {
    throw new Error('没有可用于分析的有效转写片段');
  }

  const totalAudioDurationSec = selectedChunks.reduce(
    (sum, c) => sum + Math.max(0, Number(c.durationSec) || 0),
    0,
  );
  const pipelineMode: 'single_shot' | 'two_stage_map_reduce' =
    totalAudioDurationSec > LONG_AUDIO_SINGLE_SHOT_MAX_SEC
      ? 'two_stage_map_reduce'
      : 'single_shot';

  let targetProducts: ProductItem[];
  if (options.targetProductIds && options.targetProductIds.length > 0) {
    const idSet = new Set(options.targetProductIds);
    targetProducts = storeState.products.filter((p) => idSet.has(p.id));
  } else if (session.mode === 'competitor_deconstruct') {
    targetProducts = storeState.products.filter((p) => p.enabled).slice(0, 3);
  } else {
    targetProducts = storeState.products.filter((p) => p.enabled);
  }

  const forbiddenPhrases = normalizeForbiddenPhrases(effectiveLlmConfig.forbiddenPhrases);
  const { buyerQuestions, funnelNotes } =
    session.mode === 'own_review'
      ? extractOwnReviewInsights({
          state: storeState,
          targetStoreId: resolvedStoreId,
          topics: options.topics,
          liveProducts: options.liveProducts,
        })
      : { buyerQuestions: undefined, funnelNotes: undefined };

  let currentProgress = 10;
  const emitProgress = (progress: number, stage: string) => {
    currentProgress = Math.max(currentProgress, Math.min(99, Math.round(progress)));
    options.onProgress?.(currentProgress, stage);
  };

  let mapSummaries: string[] | undefined;
  if (pipelineMode === 'two_stage_map_reduce') {
    const groups = groupChunksForMapStage(selectedChunks);
    mapSummaries = [];
    for (let i = 0; i < groups.length; i += 1) {
      const group = groups[i];
      const pct = 15 + Math.round(((i + 1) / Math.max(1, groups.length)) * 55);
      emitProgress(pct, `分段提炼 ${i + 1}/${groups.length}`);
      const mapMessages = buildMapStagePrompt({
        group,
        totalGroups: groups.length,
        mode: session.mode,
        targetStoreName,
      });
      const mapRes = await runLlmStep<string>({
        attempts,
        retryDelayMs,
        messages: mapMessages,
        maxTokens: 1500,
        chatExecutor,
        parseOutput: (rawText) => {
          const trimmed = rawText.trim();
          return trimmed
            ? { ok: true, data: trimmed }
            : { ok: false, error: '分段提炼返回空内容' };
        },
      });
      mapSummaries.push(mapRes.data);
    }
    emitProgress(78, '分段提炼完成，正在汇总生成结构化报告');
  } else {
    emitProgress(35, '正在提交逐字稿进行单次深度分析');
  }

  const reduceMessages = buildAudioScriptPrompt({
    session,
    chunks: selectedChunks,
    mode: session.mode,
    targetStoreName,
    targetProducts,
    forbiddenPhrases,
    buyerQuestions,
    funnelNotes,
    mapSummaries,
  });

  const reduceRes = await runLlmStep<Record<string, unknown>>({
    attempts,
    retryDelayMs,
    messages: reduceMessages,
    maxTokens: 3200,
    chatExecutor,
    parseOutput: (rawText, finishReason) => {
      const parsed = parseAnalysisJson(rawText);
      if (parsed) return { ok: true, data: parsed };
      return {
        ok: false,
        error:
          finishReason === 'length'
            ? `模型输出达到长度上限被截断（${rawText.length}字），无法解析完整 JSON`
            : `模型未返回可解析的 JSON（${rawText.slice(0, 60).replace(/\s+/g, ' ')}）`,
      };
    },
  });

  emitProgress(96, '正在校验禁用词红线并整理分析结果');

  return normalizeAudioScriptAnalysis(reduceRes.data, {
    sessionId: session.id,
    mode: session.mode,
    pipelineMode,
    createdBy: options.createdBy,
    model: reduceRes.model,
    llmProfileId: overrideProfile?.id,
    targetStoreId: resolvedStoreId,
    targetStoreName,
    targetProductIds: targetProducts.map((p) => p.id),
    selectedChunkIndexes: selectedChunks.map((c) => c.chunkIndex),
    totalAudioDurationSec,
    forbiddenPhrases,
  });
}
