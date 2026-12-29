import {
  applyStoreToState,
  buildBuyerJourneyVersions,
  buildLlmAttemptPlan,
  buildWarmupMessages,
  detectHostVoiceWarmupReason,
  findForbiddenPhraseHits,
  normalizeForbiddenPhrases,
  parseBuyerJourneyVersions,
  parseDraftReplies,
  wrapAiRepliesAsBuyerJourney,
  type AssistantStateBundle,
  type BuyerJourneyVersion,
} from '@douyin-assistant/shared';
import { executeCloudChatCompletion, sleep } from './llm-executor.js';

export interface GenerateBuyerJourneyInput {
  state: AssistantStateBundle;
  storeId?: string;
  targetLinkNo?: string;
  versionCount?: number;
  mode?: 'ai' | 'local';
  focusTargetLink?: boolean;
  chatExecutor?: typeof executeCloudChatCompletion;
}

export interface GenerateBuyerJourneyResult {
  ok: boolean;
  versions?: BuyerJourneyVersion[];
  fallbackVersions?: BuyerJourneyVersion[];
  source?: 'ai' | 'local';
  model?: string;
  latencyMs?: number;
  error?: string;
}

function extractLinkDigits(raw?: string): string {
  const m = String(raw || '').match(/(\d+)/);
  return m ? m[1] : '';
}

function filterBuyerJourneyVersions(
  versions: BuyerJourneyVersion[],
  forbiddenPhrases?: string[],
): BuyerJourneyVersion[] {
  const forbidden = normalizeForbiddenPhrases(forbiddenPhrases);
  const filtered: BuyerJourneyVersion[] = [];
  for (const version of versions) {
    const safeSteps = version.steps.filter((step) => {
      const text = String(step?.item?.text || '').trim();
      if (!text) return false;
      if (forbidden.length > 0 && findForbiddenPhraseHits(text, forbidden).length > 0) {
        return false;
      }
      if (detectHostVoiceWarmupReason(text)) {
        return false;
      }
      return true;
    });
    if (safeSteps.length > 0) {
      filtered.push({
        ...version,
        steps: safeSteps,
      });
    }
  }
  return filtered;
}

export async function generateBuyerJourneyScripts(
  input: GenerateBuyerJourneyInput,
): Promise<GenerateBuyerJourneyResult> {
  const requestedStoreId = typeof input.storeId === 'string' ? input.storeId.trim() : '';
  const storeState =
    requestedStoreId &&
    requestedStoreId !== input.state.activeStoreId &&
    input.state.stores.some((s) => s.id === requestedStoreId)
      ? applyStoreToState(input.state, requestedStoreId)
      : input.state;

  const mode: 'ai' | 'local' = input.mode === 'local' ? 'local' : 'ai';
  const defaultCount = mode === 'local' ? 6 : 3;
  const rawCount = Number(input.versionCount);
  const versionCount =
    Number.isFinite(rawCount) && rawCount > 0
      ? Math.max(1, Math.min(6, Math.round(rawCount)))
      : defaultCount;

  const targetLinkNo = typeof input.targetLinkNo === 'string' ? input.targetLinkNo.trim() : '';
  const focusTargetLink = input.focusTargetLink !== false;
  const targetNum = extractLinkDigits(targetLinkNo);
  const matchedProduct = targetLinkNo
    ? storeState.products.find(
        (p) =>
          p.enabled &&
          (p.linkNo.trim() === targetLinkNo ||
            (targetNum && extractLinkDigits(p.linkNo) === targetNum)),
      )
    : undefined;

  const buildLocalFallback = (): BuyerJourneyVersion[] =>
    filterBuyerJourneyVersions(
      buildBuyerJourneyVersions(
        storeState.warmups,
        storeState.faqs,
        storeState.products,
        [],
        storeState.idleWarmupConfig?.activeWarmupGroup,
        targetLinkNo || undefined,
        versionCount,
        {
          focusPreferredLink: focusTargetLink,
          preferredProductTitle: matchedProduct?.name,
        },
      ),
      storeState.llmConfig.forbiddenPhrases,
    );

  if (mode === 'local') {
    return {
      ok: true,
      versions: buildLocalFallback(),
      source: 'local',
    };
  }

  const rawPlan = buildLlmAttemptPlan(storeState.llmConfig, storeState.llmProfiles);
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

  if (attempts.length === 0) {
    return {
      ok: false,
      error: '团队 AI 接口尚未配置 API Key，请先到“AI 模型与提示词”填写并保存',
      fallbackVersions: buildLocalFallback(),
    };
  }

  const messages = buildWarmupMessages(
    storeState.products,
    storeState.faqs,
    [],
    [],
    storeState.llmConfig,
    storeState.knowledgeDocs,
    {
      journeyMode: true,
      targetLinkNo: targetLinkNo || undefined,
      versionCount,
      explainingProductIds: matchedProduct
        ? [
            matchedProduct.id,
            ...(matchedProduct.douyinProductId ? [matchedProduct.douyinProductId] : []),
          ]
        : undefined,
      explainingLinkIndices: targetNum ? [Number(targetNum)] : undefined,
      explainingSummary: matchedProduct
        ? `${matchedProduct.linkNo || `${targetNum}号链接`} · ${matchedProduct.name}${matchedProduct.priceInfo ? `（${matchedProduct.priceInfo}）` : ''}`
        : targetLinkNo
          ? `${targetLinkNo}（指定生成目标款）`
          : undefined,
    },
  );

  const chatExecutor = input.chatExecutor || executeCloudChatCompletion;
  const retryDelayMs = Math.min(2000, Math.max(0, rawPlan.retryDelayMs));
  let lastError = 'AI 生成连贯剧本失败';

  for (let index = 0; index < attempts.length; index += 1) {
    const item = attempts[index];
    const llmConfig = {
      ...item.config,
      thinkingEnabled: false,
      maxTokens: Math.min(2048, Math.max(900, Number(item.config.maxTokens) || 900)),
    };
    const result = await chatExecutor({
      kind: 'warmup',
      config: llmConfig,
      messages,
      timeoutMs: 60_000,
    });

    if (result.ok) {
      let versions = parseBuyerJourneyVersions(result.rawText, 24, versionCount);
      if (versions.length === 0) {
        const singleReplies = parseDraftReplies(result.rawText, 24, 5);
        if (singleReplies.length > 0) {
          const steps = wrapAiRepliesAsBuyerJourney(singleReplies);
          versions = [
            {
              id: `ai_jv_${Date.now()}_0`,
              title: targetLinkNo ? `AI 剧本（${targetLinkNo}）` : 'AI 连贯剧本',
              shortLabel: targetLinkNo ? `AI·${targetLinkNo}` : 'AI 剧本',
              persona: 'style',
              personaLabel: '颜值配色控',
              ...(targetLinkNo ? { targetLinkNo } : {}),
              ...(matchedProduct?.name ? { targetProductName: matchedProduct.name } : {}),
              source: 'ai',
              steps,
            },
          ];
        }
      }

      const rawParsedCount = versions.length;
      if (rawParsedCount > 0) {
        versions = filterBuyerJourneyVersions(versions, storeState.llmConfig.forbiddenPhrases);
      }

      if (versions.length > 0) {
        const enriched: BuyerJourneyVersion[] = versions.map((v) => {
          const resolvedLinkNo = v.targetLinkNo || targetLinkNo || undefined;
          const resolvedProd = resolvedLinkNo
            ? storeState.products.find(
                (p) =>
                  p.enabled &&
                  (p.linkNo.trim() === resolvedLinkNo ||
                    (extractLinkDigits(resolvedLinkNo) &&
                      extractLinkDigits(p.linkNo) === extractLinkDigits(resolvedLinkNo))),
              )
            : undefined;
          return {
            ...v,
            source: 'ai',
            ...(resolvedLinkNo ? { targetLinkNo: resolvedLinkNo } : {}),
            ...(v.targetProductName || resolvedProd?.name
              ? { targetProductName: v.targetProductName || resolvedProd?.name }
              : {}),
          };
        });
        return {
          ok: true,
          versions: enriched,
          source: 'ai',
          model: item.config.model,
          latencyMs: result.latencyMs,
        };
      }

      lastError =
        rawParsedCount > 0
          ? '模型生成的剧本全部命中禁用词红线或主播口吻，已被合规过滤'
          : result.finishReason === 'length'
            ? `模型输出达到长度上限被截断（${result.rawText.length}字），无法解析连贯剧本`
            : `模型未返回可解析的连贯剧本 JSON（${result.rawText.slice(0, 60).replace(/\s+/g, ' ')}）`;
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

  return {
    ok: false,
    error: `AI 生成连贯剧本失败：${lastError}`,
    fallbackVersions: buildLocalFallback(),
  };
}
