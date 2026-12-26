import type {
  DouyinPopcardRaw,
  ExplainingDetectionResult,
  ExplainingSignalSource,
  LiveConsoleProductItem,
  ProductItem,
} from './types.js';

export const EXPLAINING_SOURCE_LABELS: Record<ExplainingSignalSource, string> = {
  live_control: '中控台',
  yellow_cart_list: '小黄车列表',
  yellow_cart_card: '小黄车弹卡',
  audio_asr: '音频识别',
  anchor_chat: '主播公屏',
};

const CHINESE_NUM_MAP: Record<string, number> = {
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

const FILLER_WORDS_RE =
  /(?:链接|商品|直播间|大促价|到手价|券后价|官方|包邮|旗舰店|秒杀|专享|热卖|爆款|同款|新款|特价|限时|现货|正品|工厂直销|优选|自营|抖音)/g;

const GENERIC_SPEECH_STOPWORDS = new Set([
  '实木', '家具', '家居', '简约', '现代', '轻奢', '意式', '奶油', '客厅',
  '卧室', '餐厅', '玄关', '新款', '现货', '包邮', '链接', '这款', '这个',
  '那个', '直播间', '旗舰店', '看看', '多少', '多少钱', '价格', '尺寸',
  '材质', '颜色', '安装', '发货', '运费', '优惠', '活动', '一下', '什么',
]);

const SIGNAL_TTL_MS: Record<ExplainingSignalSource, number> = {
  live_control: 600_000,
  yellow_cart_list: 180_000,
  yellow_cart_card: 180_000,
  audio_asr: 90_000,
  anchor_chat: 90_000,
};

export function parseChineseLinkNumber(raw: string): number | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  const core = trimmed.endsWith('号') ? trimmed.slice(0, -1).trim() : trimmed;
  if (!core) return null;

  if (/^\d+$/.test(core)) {
    const n = Number(core);
    return Number.isInteger(n) && n >= 1 && n <= 99 ? n : null;
  }

  if (core === '十') return 10;
  if (core.includes('十')) {
    const parts = core.split('十');
    if (parts.length !== 2) return null;
    const [left, right] = parts;
    if (left === '两' || right === '两') return null;
    const tens = left ? CHINESE_NUM_MAP[left] : 1;
    const ones = right ? CHINESE_NUM_MAP[right] : 0;
    if (tens === undefined || ones === undefined) return null;
    const val = tens * 10 + ones;
    return val >= 1 && val <= 99 ? val : null;
  }

  if (core.length === 1 && CHINESE_NUM_MAP[core] !== undefined) {
    return CHINESE_NUM_MAP[core];
  }
  return null;
}

function extractLinkIndexFromText(linkNo?: string): number | undefined {
  const raw = String(linkNo || '').trim();
  if (!raw) return undefined;
  const numMatch = raw.match(/(\d{1,3})/);
  if (numMatch) {
    const n = Number(numMatch[1]);
    return n >= 1 && n <= 99 ? n : undefined;
  }
  const cnMatch = raw.match(/([一二两三四五六七八九十]{1,3})号?/);
  if (cnMatch) {
    const n = parseChineseLinkNumber(cnMatch[1]);
    return n ?? undefined;
  }
  return undefined;
}

function extractPricesFromText(priceInfo?: string): number[] {
  const raw = String(priceInfo || '').replace(/(\d),(\d{3})/g, '$1$2');
  if (!raw) return [];
  const scrubbed = raw.replace(
    /\d+(?:\.\d+)?\s*(?:号|cm|mm|米|m|公分|斤|kg|天|年|个月|小时|分钟|件|个|折)/gi,
    ' ',
  );
  const prices: number[] = [];
  for (const m of scrubbed.matchAll(/\d+(?:\.\d+)?/g)) {
    const v = Number(m[0]);
    if (Number.isFinite(v) && v >= 10 && v <= 200_000) {
      prices.push(v);
    }
  }
  return prices;
}

function normalizeForMatch(text?: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(FILLER_WORDS_RE, '')
    .replace(/[^\u4e00-\u9fa5a-z0-9]/g, '');
}

function buildBigrams(str: string): Set<string> {
  const set = new Set<string>();
  if (str.length < 2) {
    if (str.length === 1) set.add(str);
    return set;
  }
  for (let i = 0; i < str.length - 1; i += 1) {
    set.add(str.slice(i, i + 2));
  }
  return set;
}

function computeTitleSimilarity(normA: string, normB: string): number {
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;
  const setA = buildBigrams(normA);
  const setB = buildBigrams(normB);
  let intersection = 0;
  for (const g of setA) {
    if (setB.has(g)) intersection += 1;
  }
  const dice = (2 * intersection) / (setA.size + setB.size);
  if (
    (normA.length >= 6 && normB.includes(normA)) ||
    (normB.length >= 6 && normA.includes(normB))
  ) {
    return Math.max(dice, 0.58);
  }
  return dice;
}

function computePriceBonus(
  popPrice: number | undefined,
  candMin: number | undefined,
  candMax?: number,
): number {
  if (!popPrice || popPrice <= 0 || !candMin || candMin <= 0) return 0;
  if (candMax && candMax > candMin && popPrice >= candMin - 5 && popPrice <= candMax + 5) {
    return 0.42;
  }
  const candidates = candMax && candMax > candMin ? [candMin, candMax] : [candMin];
  let bestBonus = 0;
  for (const target of candidates) {
    const diff = Math.abs(popPrice - target);
    if (diff <= 5) {
      bestBonus = Math.max(bestBonus, 0.42);
    } else if (diff / Math.max(popPrice, target) <= 0.08) {
      bestBonus = Math.max(bestBonus, 0.35);
    }
  }
  return bestBonus;
}

function enrichByLinkIndex(
  linkIndex: number,
  liveProducts: LiveConsoleProductItem[],
  storeProducts: ProductItem[],
): { title?: string; productId?: string; priceYuan?: number } {
  const lp = liveProducts.find((item) => item.linkIndex === linkIndex);
  const sp = storeProducts.find((item) => extractLinkIndexFromText(item.linkNo) === linkIndex);
  const spPrices = extractPricesFromText(sp?.priceInfo);
  const priceYuan =
    lp && lp.minPriceYuan > 0
      ? lp.minPriceYuan
      : spPrices.length > 0
        ? spPrices[0]
        : undefined;
  return {
    title: lp?.title?.trim() || sp?.name?.trim() || undefined,
    productId: lp?.productId?.trim() || sp?.douyinProductId?.trim() || undefined,
    priceYuan,
  };
}

export function matchPopcardToProduct(
  popcard: DouyinPopcardRaw,
  liveProducts: LiveConsoleProductItem[],
  storeProducts: ProductItem[],
  now?: number,
): ExplainingDetectionResult | null {
  const hasLinkIndex =
    typeof popcard.linkIndex === 'number' &&
    Number.isInteger(popcard.linkIndex) &&
    popcard.linkIndex > 0;
  const pid = popcard.productId?.trim() || '';
  const promoId = popcard.promotionId?.trim() || '';
  const rawTitle = popcard.title?.trim() || '';
  if (!hasLinkIndex && !pid && !promoId && !rawTitle) return null;

  const detectedAt = now ?? popcard.capturedAt ?? Date.now();
  const source: ExplainingSignalSource = 'yellow_cart_card';
  const sourceLabel = EXPLAINING_SOURCE_LABELS[source];

  // 1. Explicit cart linkIndex
  if (hasLinkIndex) {
    const linkIndex = popcard.linkIndex as number;
    const enriched = enrichByLinkIndex(linkIndex, liveProducts, storeProducts);
    const title = rawTitle || enriched.title;
    return {
      linkIndex,
      linkNo: `${linkIndex}号链接`,
      productId: pid || promoId || enriched.productId,
      title,
      priceYuan: popcard.priceYuan ?? enriched.priceYuan,
      source,
      sourceLabel,
      confidence: 0.98,
      matchedBy: 'cart_index',
      evidenceText: title || `${linkIndex}号链接`,
      detectedAt,
    };
  }

  // 2. Exact productId/promotionId in liveProducts
  if (pid || promoId) {
    const lp = liveProducts.find(
      (item) =>
        item.linkIndex > 0 &&
        ((pid && (item.productId === pid || item.promotionId === pid)) ||
          (promoId && (item.productId === promoId || item.promotionId === promoId))),
    );
    if (lp) {
      const title = rawTitle || lp.title?.trim() || undefined;
      return {
        linkIndex: lp.linkIndex,
        linkNo: lp.linkNo?.trim() || `${lp.linkIndex}号链接`,
        productId: pid || lp.productId || promoId,
        title,
        priceYuan: popcard.priceYuan ?? (lp.minPriceYuan > 0 ? lp.minPriceYuan : undefined),
        source,
        sourceLabel,
        confidence: 0.96,
        matchedBy: 'live_product_id',
        evidenceText: title || lp.productId,
        detectedAt,
      };
    }

    // 3. Exact productId/promotionId in storeProducts
    const sp = storeProducts.find((item) => {
      const spPid = item.douyinProductId?.trim();
      return Boolean(spPid && ((pid && spPid === pid) || (promoId && spPid === promoId)));
    });
    if (sp) {
      const linkIndex = extractLinkIndexFromText(sp.linkNo);
      const spPrices = extractPricesFromText(sp.priceInfo);
      const title = rawTitle || sp.name?.trim() || undefined;
      return {
        linkIndex,
        linkNo: linkIndex ? `${linkIndex}号链接` : sp.linkNo?.trim() || undefined,
        productId: sp.douyinProductId?.trim() || pid || promoId,
        title,
        priceYuan: popcard.priceYuan ?? (spPrices.length > 0 ? spPrices[0] : undefined),
        source,
        sourceLabel,
        confidence: 0.95,
        matchedBy: 'store_product_id',
        evidenceText: title || sp.douyinProductId,
        detectedAt,
      };
    }
  }

  // 4. Fuzzy title + price similarity (liveProducts first, then storeProducts)
  const normPop = normalizeForMatch(rawTitle);
  if (normPop) {
    interface FuzzyMatch {
      linkIndex: number;
      linkNo: string;
      productId?: string;
      title?: string;
      priceYuan?: number;
      score: number;
    }
    let best: FuzzyMatch | null = null;

    for (const lp of liveProducts) {
      if (lp.linkIndex <= 0) continue;
      const normCand = normalizeForMatch(lp.title);
      if (!normCand) continue;
      const titleSim = computeTitleSimilarity(normPop, normCand);
      const priceBonus = computePriceBonus(
        popcard.priceYuan,
        lp.minPriceYuan,
        lp.maxPriceYuan,
      );
      if (titleSim < 0.12 && priceBonus === 0) continue;
      const score = titleSim + priceBonus;
      if (score >= 0.42 && (!best || score > best.score)) {
        best = {
          linkIndex: lp.linkIndex,
          linkNo: lp.linkNo?.trim() || `${lp.linkIndex}号链接`,
          productId: lp.productId?.trim() || undefined,
          title: rawTitle || lp.title?.trim(),
          priceYuan: popcard.priceYuan ?? (lp.minPriceYuan > 0 ? lp.minPriceYuan : undefined),
          score,
        };
      }
    }

    for (const sp of storeProducts) {
      const linkIndex = extractLinkIndexFromText(sp.linkNo);
      if (!linkIndex) continue;
      const normCand = normalizeForMatch(`${sp.name} ${sp.productType || ''}`);
      if (!normCand) continue;
      const titleSim = computeTitleSimilarity(normPop, normCand);
      const prices = extractPricesFromText(sp.priceInfo);
      let priceBonus = 0;
      for (const p of prices) {
        priceBonus = Math.max(priceBonus, computePriceBonus(popcard.priceYuan, p));
      }
      if (prices.length >= 2) {
        priceBonus = Math.max(
          priceBonus,
          computePriceBonus(popcard.priceYuan, Math.min(...prices), Math.max(...prices)),
        );
      }
      if (titleSim < 0.12 && priceBonus === 0) continue;
      const score = titleSim + priceBonus;
      if (score >= 0.42 && (!best || score > best.score)) {
        best = {
          linkIndex,
          linkNo: `${linkIndex}号链接`,
          productId: sp.douyinProductId?.trim() || undefined,
          title: rawTitle || sp.name?.trim(),
          priceYuan: popcard.priceYuan ?? (prices.length > 0 ? prices[0] : undefined),
          score,
        };
      }
    }

    if (best) {
      return {
        linkIndex: best.linkIndex,
        linkNo: best.linkNo,
        productId: pid || promoId || best.productId,
        title: best.title,
        priceYuan: best.priceYuan,
        source,
        sourceLabel,
        confidence: Math.min(0.9, Number((0.52 + best.score * 0.4).toFixed(2))),
        matchedBy: 'title_price',
        evidenceText: rawTitle || best.title,
        detectedAt,
      };
    }
  }

  // 5. Fallback: popcard title/id only without mapped linkIndex
  return {
    productId: pid || promoId || undefined,
    title: rawTitle || undefined,
    priceYuan: popcard.priceYuan,
    source,
    sourceLabel,
    confidence: 0.75,
    matchedBy: 'popcard_title_only',
    evidenceText: rawTitle || pid || promoId,
    detectedAt,
  };
}

function collectAllDistinctSpeechLinks(text: string): number[] {
  const nums = new Set<number>();
  const arabicSeqRe = /(?<![.\d])(\d{1,2}(?:\s*[,，、/和&\s]+\s*\d{1,2})*)\s*号(?!码)/g;
  for (const m of text.matchAll(arabicSeqRe)) {
    for (const part of (m[1] || '').matchAll(/\d{1,2}/g)) {
      const n = parseChineseLinkNumber(part[0]);
      if (n !== null && n >= 1 && n <= 30) nums.add(n);
    }
  }
  const cnSeqRe = /([一二两三四五六七八九十]{1,3}(?:\s*[,，、/和&\s]+\s*[一二两三四五六七八九十]{1,3})*)\s*号(?!码)/g;
  for (const m of text.matchAll(cnSeqRe)) {
    for (const part of (m[1] || '').split(/[,，、/和&\s]+/)) {
      const n = parseChineseLinkNumber(part);
      if (n !== null && n >= 1 && n <= 30) nums.add(n);
    }
  }
  return [...nums];
}

function matchSpeechByProductKeywordsAndPrice(
  text: string,
  storeProducts: ProductItem[],
  liveProducts: LiveConsoleProductItem[],
): { linkIndex?: number; title?: string; productId?: string; priceYuan?: number } | null {
  const speechNorm = text.toLowerCase().replace(/[^\u4e00-\u9fa5a-z0-9]/g, '');
  if (!speechNorm) return null;
  const speechPrices = extractPricesFromText(text);

  interface Cand {
    linkIndex?: number;
    title: string;
    productId?: string;
    norm: string;
    prices: number[];
    minPrice?: number;
    maxPrice?: number;
  }

  const cands: Cand[] = [];
  const seenLink = new Set<number>();
  for (const lp of liveProducts) {
    if (lp.linkIndex <= 0 || !lp.title?.trim()) continue;
    seenLink.add(lp.linkIndex);
    const prices = lp.minPriceYuan > 0 ? [lp.minPriceYuan] : [];
    if (lp.maxPriceYuan && lp.maxPriceYuan > lp.minPriceYuan) prices.push(lp.maxPriceYuan);
    cands.push({
      linkIndex: lp.linkIndex,
      title: lp.title.trim(),
      productId: lp.productId?.trim() || undefined,
      norm: normalizeForMatch(lp.title),
      prices,
      minPrice: lp.minPriceYuan > 0 ? lp.minPriceYuan : undefined,
      maxPrice: lp.maxPriceYuan,
    });
  }
  for (const sp of storeProducts) {
    const linkIndex = extractLinkIndexFromText(sp.linkNo);
    if (linkIndex && seenLink.has(linkIndex)) continue;
    if (!sp.name?.trim()) continue;
    const prices = extractPricesFromText(sp.priceInfo);
    cands.push({
      linkIndex,
      title: sp.name.trim(),
      productId: sp.douyinProductId?.trim() || undefined,
      norm: normalizeForMatch(`${sp.name} ${sp.productType || ''}`),
      prices,
      minPrice: prices.length > 0 ? Math.min(...prices) : undefined,
      maxPrice: prices.length > 1 ? Math.max(...prices) : undefined,
    });
  }
  if (cands.length === 0) return null;

  // Collect shared n-grams (len 2..6) between speech and each candidate, weighted by rarity
  const candHits = new Map<Cand, string[]>();
  const gramFreq = new Map<string, number>();

  for (const cand of cands) {
    const hits = new Set<string>();
    for (let len = 6; len >= 2; len -= 1) {
      for (let i = 0; i <= cand.norm.length - len; i += 1) {
        const sub = cand.norm.slice(i, i + len);
        if (/^\d+$/.test(sub) || GENERIC_SPEECH_STOPWORDS.has(sub)) continue;
        if (speechNorm.includes(sub)) {
          hits.add(sub);
        }
      }
    }
    // Deduplicate substrings already covered by a longer hit in the same candidate
    const sorted = [...hits].sort((a, b) => b.length - a.length);
    const kept: string[] = [];
    for (const h of sorted) {
      if (!kept.some((k) => k.includes(h))) kept.push(h);
    }
    candHits.set(cand, kept);
    for (const k of kept) {
      gramFreq.set(k, (gramFreq.get(k) || 0) + 1);
    }
  }

  const scored = cands.map((cand) => {
    const kept = candHits.get(cand) || [];
    let kwScore = 0;
    for (const gram of kept) {
      const freq = gramFreq.get(gram) || 1;
      kwScore += (gram.length * gram.length) / freq;
    }
    let priceMatched = false;
    for (const sp of speechPrices) {
      for (const cp of cand.prices) {
        if (Math.abs(sp - cp) <= 20) priceMatched = true;
      }
      if (cand.minPrice && cand.maxPrice && sp >= cand.minPrice - 20 && sp <= cand.maxPrice + 20) {
        priceMatched = true;
      }
    }
    const priceScore = priceMatched ? 6 : 0;
    return { cand, kwScore, priceMatched, total: kwScore + priceScore };
  });

  scored.sort((a, b) => b.total - a.total);
  const top = scored[0];
  const runnerUp = scored[1];
  if (!top || top.total < 4) return null;
  if (runnerUp && top.total - runnerUp.total < 1.5) return null;

  return {
    linkIndex: top.cand.linkIndex,
    title: top.cand.title,
    productId: top.cand.productId,
    priceYuan: top.cand.minPrice,
  };
}

export function extractExplainingLinkFromSpeech(
  text: string,
  storeProducts: ProductItem[],
  liveProducts: LiveConsoleProductItem[],
  source: 'audio_asr' | 'anchor_chat',
  now?: number,
): ExplainingDetectionResult | null {
  const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
  if (!cleaned || cleaned.length < 2) return null;

  const detectedAt = now ?? Date.now();
  const sourceLabel = EXPLAINING_SOURCE_LABELS[source];
  const evidenceText = cleaned.slice(0, 80);

  const buildLinkResult = (
    linkIndex: number,
    confidence: number,
    matchedBy: string,
  ): ExplainingDetectionResult => {
    const enriched = enrichByLinkIndex(linkIndex, liveProducts, storeProducts);
    return {
      linkIndex,
      linkNo: `${linkIndex}号链接`,
      productId: enriched.productId,
      title: enriched.title,
      priceYuan: enriched.priceYuan,
      source,
      sourceLabel,
      confidence,
      matchedBy,
      evidenceText,
      detectedAt,
    };
  };

  // Step A1: Explicit explaining verb/context before link number
  const explainBeforeRe =
    /(?:现在|目前|正在|接下来|下面|咱[们]?|我[们]?|给大家|手[上里]|镜头[前里]|旁边|身后|这款就是|这[个款]是|讲(?:一下|的是|解)?|看(?:一下|下)|介绍|上一下|切到|换到|弹一下)[^，。！？\n]{0,10}?([1-9]\d?|[一二两三四五六七八九十]{1,3})号(?:链接|车|款|产品|商品)?/g;
  for (const m of cleaned.matchAll(explainBeforeRe)) {
    const num = parseChineseLinkNumber(m[1] || '');
    if (num !== null && num >= 1 && num <= 30) {
      return buildLinkResult(
        num,
        source === 'audio_asr' ? 0.84 : 0.78,
        'speech_explain_link',
      );
    }
  }

  // Step A2: Inverted order (e.g. "3号链接长60 80CM高178CM")
  const explainAfterRe =
    /([1-9]\d?|[一二两三四五六七八九十]{1,3})号(?:链接)?\s*[:：]?\s*(?:这款|这个|长|宽|高|材质|现在|正在讲|给大家|今天)/g;
  for (const m of cleaned.matchAll(explainAfterRe)) {
    const num = parseChineseLinkNumber(m[1] || '');
    if (num !== null && num >= 1 && num <= 30) {
      return buildLinkResult(
        num,
        source === 'audio_asr' ? 0.8 : 0.76,
        'speech_explain_link',
      );
    }
  }

  // Multi-link promo noise check (3+ distinct link numbers in the same sentence)
  const allDistinctLinks = collectAllDistinctSpeechLinks(cleaned);
  if (allDistinctLinks.length >= 3) {
    return null;
  }

  // Step B: Generic single link mention
  const genericLinkRe = /([1-9]\d?|[一二两三四五六七八九十]{1,3})号(?:链接|车|款)/g;
  const stepBLinks = new Set<number>();
  for (const m of cleaned.matchAll(genericLinkRe)) {
    const num = parseChineseLinkNumber(m[1] || '');
    if (num !== null && num >= 1 && num <= 30) stepBLinks.add(num);
  }
  if (stepBLinks.size === 1 && allDistinctLinks.length <= 1) {
    const [onlyLink] = [...stepBLinks];
    return buildLinkResult(
      onlyLink,
      source === 'audio_asr' ? 0.68 : 0.64,
      'speech_link_mention',
    );
  }

  // Step C: Distinctive product keywords + price fallback
  if (allDistinctLinks.length === 0) {
    const prodMatch = matchSpeechByProductKeywordsAndPrice(cleaned, storeProducts, liveProducts);
    if (prodMatch) {
      const linkIndex = prodMatch.linkIndex;
      return {
        linkIndex,
        linkNo: linkIndex ? `${linkIndex}号链接` : undefined,
        productId: prodMatch.productId,
        title: prodMatch.title,
        priceYuan: prodMatch.priceYuan,
        source,
        sourceLabel,
        confidence: 0.66,
        matchedBy: 'speech_product_match',
        evidenceText,
        detectedAt,
      };
    }
  }

  return null;
}

function isFreshSignal(sig: ExplainingDetectionResult | null | undefined, now: number): sig is ExplainingDetectionResult {
  if (!sig) return false;
  const ttl = SIGNAL_TTL_MS[sig.source];
  return now - sig.detectedAt <= ttl;
}

function isSameProduct(a: ExplainingDetectionResult, b: ExplainingDetectionResult): boolean {
  if (a.productId && b.productId && a.productId === b.productId) return true;
  if (a.linkIndex && b.linkIndex && a.linkIndex === b.linkIndex) return true;
  const na = normalizeForMatch(a.title);
  const nb = normalizeForMatch(b.title);
  return Boolean(na && nb && (na === nb || computeTitleSimilarity(na, nb) >= 0.7));
}

export function fuseExplainingSignals(input: {
  liveControl?: ExplainingDetectionResult | null;
  yellowCartList?: ExplainingDetectionResult | null;
  yellowCartCard?: ExplainingDetectionResult | null;
  audioAsr?: ExplainingDetectionResult | null;
  anchorChat?: ExplainingDetectionResult | null;
  now?: number;
}): ExplainingDetectionResult | null {
  const now = input.now ?? Date.now();
  const liveControl = isFreshSignal(input.liveControl, now) ? input.liveControl : null;
  const yellowCartList = isFreshSignal(input.yellowCartList, now) ? input.yellowCartList : null;
  const yellowCartCard = isFreshSignal(input.yellowCartCard, now) ? input.yellowCartCard : null;
  const audioAsr = isFreshSignal(input.audioAsr, now) ? input.audioAsr : null;
  const anchorChat = isFreshSignal(input.anchorChat, now) ? input.anchorChat : null;

  // Pick visual/authoritative base
  let base: ExplainingDetectionResult | null = null;
  const visualCandidates = [liveControl, yellowCartList, yellowCartCard].filter(
    (item): item is ExplainingDetectionResult => Boolean(item),
  );
  if (visualCandidates.length > 0) {
    const maxVisualTs = Math.max(...visualCandidates.map((c) => c.detectedAt));
    if (liveControl && liveControl.detectedAt >= maxVisualTs) {
      base = liveControl;
    } else if (yellowCartList && yellowCartCard) {
      if (
        yellowCartList.detectedAt > yellowCartCard.detectedAt ||
        (yellowCartList.linkIndex &&
          (!yellowCartCard.linkIndex || isSameProduct(yellowCartList, yellowCartCard)))
      ) {
        base = yellowCartList;
      } else {
        base = yellowCartCard;
      }
    } else if (yellowCartList) {
      base = yellowCartList;
    } else if (yellowCartCard) {
      // If popcard has no linkIndex for the same product as liveControl, keep authoritative liveControl
      if (
        liveControl &&
        liveControl.linkIndex &&
        !yellowCartCard.linkIndex &&
        isSameProduct(liveControl, yellowCartCard)
      ) {
        base = liveControl;
      } else {
        base = yellowCartCard;
      }
    } else {
      base = liveControl;
    }
  }

  // Smart audio/chat override & enrichment
  if (audioAsr && audioAsr.linkIndex && audioAsr.confidence >= 0.78) {
    if (!base) {
      return audioAsr;
    }
    if (!base.linkIndex) {
      return {
        ...audioAsr,
        title: base.title || audioAsr.title,
        productId: base.productId || audioAsr.productId,
        priceYuan: base.priceYuan ?? audioAsr.priceYuan,
        source: 'audio_asr',
        sourceLabel: EXPLAINING_SOURCE_LABELS.audio_asr,
      };
    }
    if (audioAsr.detectedAt > base.detectedAt + 15_000 && audioAsr.linkIndex !== base.linkIndex) {
      return audioAsr;
    }
  }

  if (!base) {
    return audioAsr || anchorChat || null;
  }

  if (!base.linkIndex) {
    const speechFiller =
      (audioAsr && audioAsr.linkIndex ? audioAsr : null) ||
      (anchorChat && anchorChat.linkIndex ? anchorChat : null);
    if (speechFiller && speechFiller.linkIndex) {
      return {
        ...base,
        linkIndex: speechFiller.linkIndex,
        linkNo: speechFiller.linkNo || `${speechFiller.linkIndex}号链接`,
        matchedBy: `${base.matchedBy || base.source}+${speechFiller.source}`,
      };
    }
  }

  return base;
}
