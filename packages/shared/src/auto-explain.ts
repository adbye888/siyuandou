import { extractMentionedLinkNumbers } from './live-products.js';
import type { ChatMessagePayload, LlmMessageContentPart } from './llm.js';
import type {
  AutoExplainConfig,
  CommentItem,
  ExplainRequestMatch,
  LiveConsoleProductItem,
  ProductVisualRef,
  VisionCandidateScore,
  VisionVerifyResult,
} from './types.js';

export const DEFAULT_AUTO_EXPLAIN_CONFIG: AutoExplainConfig = {
  configVersion: 4,
  enabled: false,
  actionMode: 'countdown_5s',
  countdownSeconds: 5,
  holdSeconds: 60,
  cooldownSeconds: 20,
  autoReturnToDefault: true,
  waitForCameraReturn: true,
  defaultMainLinkIndex: null,
  visionVerifyEnabled: true,
  sceneChangeWatchEnabled: true,
  suppressScenePopupDuringTask: false,
  autoCaptureHistoryRefs: false,
  localFastMatchEnabled: true,
  localFastMatchThreshold: 0.9,
  localFastMatchMargin: 0.07,
  minVisionConfidence: 0.78,
  sceneChangeThreshold: 38,
  sceneSettleThreshold: 10,
  maxRefsPerProduct: 5,
};

export function normalizeAutoExplainConfig(
  raw?: Partial<AutoExplainConfig> | null,
): AutoExplainConfig {
  const src = raw || {};
  const actionMode =
    src.actionMode === 'auto' || src.actionMode === 'manual_only' || src.actionMode === 'countdown_5s'
      ? src.actionMode
      : DEFAULT_AUTO_EXPLAIN_CONFIG.actionMode;
  const clampNum = (v: unknown, min: number, max: number, fallback: number) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  };
  return {
    configVersion: 4,
    enabled: Boolean(src.enabled),
    actionMode,
    countdownSeconds: Math.round(clampNum(src.countdownSeconds, 2, 15, 5)),
    holdSeconds: Math.round(clampNum(src.holdSeconds, 15, 600, 60)),
    cooldownSeconds: Math.round(clampNum(src.cooldownSeconds, 5, 180, 20)),
    autoReturnToDefault: src.autoReturnToDefault !== false,
    waitForCameraReturn: src.waitForCameraReturn !== false,
    defaultMainLinkIndex:
      typeof src.defaultMainLinkIndex === 'number' && src.defaultMainLinkIndex > 0
        ? Math.round(src.defaultMainLinkIndex)
        : null,
    defaultMainProductId:
      typeof src.defaultMainProductId === 'string' && src.defaultMainProductId.trim()
        ? src.defaultMainProductId.trim()
        : undefined,
    visionVerifyEnabled: src.visionVerifyEnabled !== false,
    sceneChangeWatchEnabled: src.sceneChangeWatchEnabled !== false,
    suppressScenePopupDuringTask: Boolean(src.suppressScenePopupDuringTask),
    autoCaptureHistoryRefs: Boolean(src.autoCaptureHistoryRefs),
    localFastMatchEnabled: src.localFastMatchEnabled !== false,
    localFastMatchThreshold: Number(clampNum(src.localFastMatchThreshold, 0.72, 0.99, 0.9).toFixed(2)),
    localFastMatchMargin: Number(clampNum(src.localFastMatchMargin, 0.02, 0.25, 0.07).toFixed(2)),
    minVisionConfidence: Number(clampNum(src.minVisionConfidence, 0.5, 0.98, 0.78).toFixed(2)),
    sceneChangeThreshold: Math.round(clampNum(src.sceneChangeThreshold, 12, 70, 38)),
    sceneSettleThreshold: Math.round(clampNum(src.sceneSettleThreshold, 3, 30, 10)),
    maxRefsPerProduct: Math.round(clampNum(src.maxRefsPerProduct, 2, 10, 5)),
    visualNotesByLink:
      src.visualNotesByLink && typeof src.visualNotesByLink === 'object'
        ? Object.fromEntries(
            Object.entries(src.visualNotesByLink)
              .map(([k, v]) => [Number(k), String(v || '').trim().slice(0, 60)] as const)
              .filter(([k, v]) => Number.isInteger(k) && k > 0 && v.length > 0),
          )
        : undefined,
  };
}

const EXPLAIN_NEGATION_RE =
  /(?:别|不要|不用|不需要|别再|别去|取消|停止|退货|退款|发错|破损|投诉|差评|刚买|已买|已拍|拍完|买完|买了|下单了|收到|到了|发货了吗|发了吗)/;

const EXPLAIN_INTENT_RE =
  /(?:讲一下|讲讲|讲解|介绍|看看|看下|看一下|看一眼|瞧瞧|给看看|给我看|拉近|拉一下|推一下|切一下|挂一下|上一下|展示|比一下|对比|细节|转一下|转一转|来个|弹个|弹一下|求讲|求看|上链接)/;

const BARE_LINK_LIST_RE =
  /^[\s,，、/和&]*(?:第)?(?:\d{1,3}|[一二两三四五六七八九十]{1,3})(?:[\s,，、/和&]+(?:\d{1,3}|[一二两三四五六七八九十]{1,3}))*\s*号(?:链接)?[\s？?！!。~～呀啊呢吧哦]*$/;

const LINK_FOLLOW_ASK_RE =
  /(?:(?:\d{1,3}|[一二两三四五六七八九十]{1,3})\s*号(?:链接)?\s*(?:呢|吗|看|讲|怎么|啥样|什么样|多大|多宽|多高|多长|几米|几个|什么材质|哪|拉|展示|细节))|(?:(?:看看|看下|讲下|讲讲|介绍|想看|求看|求讲|切到|点开).{0,6}(?:\d{1,3}|[一二两三四五六七八九十]{1,3})\s*号)/;

const LUCKY_BAG_SPAM_RE =
  /(?:福袋|互关|回关|赞赞|求赞|打卡|签到|抽我|必中|接好运|欧气|666+|888+|111+|扣1|扣2)/;

/**
 * 识别真实买家弹幕中的「请求讲解/看款」编号指令（严格排除小号、主播、系统、福袋、否定与已购评论）。
 * 如 "1，4号" 返回 primaryLinkIndex: 1, followUpLinkIndices: [4]。
 */
export function detectExplainRequestFromComment(
  comment: Pick<CommentItem, 'text' | 'author'> &
    Partial<Pick<CommentItem, 'isAnchor' | 'isSystem' | 'isWarmupAccount' | 'userTags'>>,
  availableLinkIndices?: number[],
): ExplainRequestMatch | null {
  if (!comment || comment.isSystem || comment.isAnchor || comment.isWarmupAccount) {
    return null;
  }
  const text = String(comment.text || '').trim();
  if (!text || text.length > 60) return null;
  if (LUCKY_BAG_SPAM_RE.test(text)) return null;
  if (EXPLAIN_NEGATION_RE.test(text)) return null;

  const rawLinks = extractMentionedLinkNumbers(text);
  if (rawLinks.length === 0) return null;

  const allowedSet =
    availableLinkIndices && availableLinkIndices.length > 0 ? new Set(availableLinkIndices) : null;
  const links = allowedSet ? rawLinks.filter((n) => allowedSet.has(n)) : rawLinks;
  if (links.length === 0) return null;

  const hasExplicitTag = Boolean(comment.userTags?.includes('求讲解'));
  const hasIntent = EXPLAIN_INTENT_RE.test(text);
  const isBareList = BARE_LINK_LIST_RE.test(text);
  const hasLinkAsk = LINK_FOLLOW_ASK_RE.test(text);

  if (!hasExplicitTag && !hasIntent && !isBareList && !hasLinkAsk) {
    return null;
  }

  const matched =
    text.match(EXPLAIN_INTENT_RE)?.[0] ||
    (isBareList ? '直报编号' : hasExplicitTag ? '求讲解标签' : '报号问款');

  return {
    primaryLinkIndex: links[0],
    followUpLinkIndices: links.slice(1),
    allLinkIndices: links,
    matchedPhrase: matched,
    reason:
      links.length > 1
        ? `识别到多号请求（${links.map((n) => `${n}号`).join('、')}），先切 ${links[0]}号，其余待画面变动后跟切`
        : `识别到真实买家求讲 ${links[0]}号（命中：${matched}）`,
  };
}

/**
 * 计算两帧压缩签名（平均绝对差 0..255），值越大代表画面结构变化越明显。
 */
export function frameSignatureDiff(sigA?: number[] | null, sigB?: number[] | null): number {
  if (!Array.isArray(sigA) || !Array.isArray(sigB) || sigA.length === 0 || sigB.length === 0) {
    return 0;
  }
  const len = Math.min(sigA.length, sigB.length);
  let sum = 0;
  for (let i = 0; i < len; i += 1) {
    sum += Math.abs((sigA[i] || 0) - (sigB[i] || 0));
  }
  return Number((sum / len).toFixed(2));
}

/**
 * 计算两帧指纹相似度（0..1，1 为完全一致）。混合余弦与平均绝对差，兼容轻微光照变化。
 */
export function frameSignatureSimilarity(sigA?: number[] | null, sigB?: number[] | null): number {
  if (!Array.isArray(sigA) || !Array.isArray(sigB) || sigA.length === 0 || sigB.length === 0) {
    return 0;
  }
  const len = Math.min(sigA.length, sigB.length);
  let madSum = 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < len; i += 1) {
    meanA += sigA[i] || 0;
    meanB += sigB[i] || 0;
  }
  meanA /= len;
  meanB /= len;

  for (let i = 0; i < len; i += 1) {
    const a = sigA[i] || 0;
    const b = sigB[i] || 0;
    madSum += Math.abs(a - b);
    const ca = a - meanA;
    const cb = b - meanB;
    dot += ca * cb;
    normA += ca * ca;
    normB += cb * cb;
  }

  const madScore = Math.max(0, 1 - madSum / (len * 96));
  const corrScore =
    normA > 1e-4 && normB > 1e-4 ? Math.max(0, (dot / Math.sqrt(normA * normB) + 1) / 2) : madScore;
  return Number((madScore * 0.52 + corrScore * 0.48).toFixed(4));
}

export interface LocalVisualMatchOutcome {
  candidates: VisionCandidateScore[];
  topLinkIndex: number | null;
  topScore: number;
  margin: number;
  confidentFastMatch: boolean;
}

/**
 * 零 Token 本地历史实拍指纹快速比对（数据积累越丰富越快越准，可直接作为前置快速决策层）。
 */
export function rankVisualRefsLocally(
  frameSig: number[],
  refs: ProductVisualRef[],
  options?: {
    threshold?: number;
    margin?: number;
    preferConfirmedOnly?: boolean;
    maxCandidates?: number;
    products?: LiveConsoleProductItem[];
  },
): LocalVisualMatchOutcome {
  const threshold = options?.threshold ?? DEFAULT_AUTO_EXPLAIN_CONFIG.localFastMatchThreshold;
  const marginNeed = options?.margin ?? DEFAULT_AUTO_EXPLAIN_CONFIG.localFastMatchMargin;
  const maxCandidates = options?.maxCandidates ?? 4;
  const productByIdx = new Map<number, LiveConsoleProductItem>();
  for (const p of options?.products || []) {
    if (p.linkIndex > 0) productByIdx.set(p.linkIndex, p);
  }

  const usable = (refs || []).filter(
    (r) =>
      r.linkIndex > 0 &&
      Array.isArray(r.signature) &&
      r.signature.length > 0 &&
      (!options?.preferConfirmedOnly || r.source === 'confirmed' || r.source === 'manual'),
  );
  if (usable.length === 0 || !Array.isArray(frameSig) || frameSig.length === 0) {
    return {
      candidates: [],
      topLinkIndex: null,
      topScore: 0,
      margin: 0,
      confidentFastMatch: false,
    };
  }

  const bestByLink = new Map<number, { score: number; count: number; confirmedCount: number }>();
  for (const ref of usable) {
    const sim = frameSignatureSimilarity(frameSig, ref.signature);
    const bonus = ref.source === 'confirmed' ? 0.025 : ref.source === 'manual' ? 0.015 : 0;
    const weighted = Math.min(0.999, Number((sim + bonus).toFixed(4)));
    const prev = bestByLink.get(ref.linkIndex);
    const isConf = ref.source === 'confirmed' || ref.source === 'manual';
    if (!prev) {
      bestByLink.set(ref.linkIndex, {
        score: weighted,
        count: 1,
        confirmedCount: isConf ? 1 : 0,
      });
    } else {
      bestByLink.set(ref.linkIndex, {
        score: Math.max(prev.score, weighted),
        count: prev.count + 1,
        confirmedCount: prev.confirmedCount + (isConf ? 1 : 0),
      });
    }
  }

  const sorted = [...bestByLink.entries()]
    .sort((a, b) => b[1].score - a[1].score)
    .slice(0, maxCandidates)
    .map(([linkIndex, info]) => {
      const prod = productByIdx.get(linkIndex);
      return {
        linkIndex,
        score: Number(info.score.toFixed(2)),
        reason: `本地实拍指纹匹配（历史${info.count}张/确认${info.confirmedCount}张）`,
        source: 'local' as const,
        title: prod?.title,
        priceYuan: prod?.minPriceYuan,
        thumbnailUrl: prod?.thumbnailUrl,
        refCount: info.count,
      };
    });

  const top = sorted[0];
  const second = sorted[1];
  const topScore = top?.score ?? 0;
  const margin = top ? Number((topScore - (second?.score ?? 0)).toFixed(2)) : 0;
  const topInfo = top ? bestByLink.get(top.linkIndex) : undefined;
  const confidentFastMatch = Boolean(
    top &&
      (topInfo?.confirmedCount || 0) >= 1 &&
      topScore >= threshold &&
      (sorted.length === 1 || margin >= marginNeed),
  );

  return {
    candidates: sorted,
    topLinkIndex: top?.linkIndex ?? null,
    topScore,
    margin,
    confidentFastMatch,
  };
}

export function buildVisionVerifyMessages(params: {
  currentFrameDataUrl: string;
  referenceCollageDataUrl?: string;
  targetLinkIndex?: number | null;
  pendingLinkIndices?: number[];
  products: LiveConsoleProductItem[];
  refCountByLink?: Record<number, number>;
  visualNotesByLink?: Record<number, string>;
}): ChatMessagePayload[] {
  const catalogLines = params.products
    .slice(0, 40)
    .map((p) => {
      const refs = params.refCountByLink?.[p.linkIndex] || 0;
      const refNote = refs > 0 ? ` [已存实拍${refs}张]` : ' [主图]';
      const vNote = params.visualNotesByLink?.[p.linkIndex]
        ? ` 【特征：${params.visualNotesByLink[p.linkIndex]}】`
        : '';
      return `${p.linkIndex}号: ¥${p.minPriceYuan} ${p.title.slice(0, 26)}${vNote}${refNote}`;
    })
    .join('\n');

  const hints: string[] = [];
  if (params.targetLinkIndex) {
    hints.push(`重点核对当前画面是否属于【${params.targetLinkIndex}号】`);
  }
  if (params.pendingLinkIndices && params.pendingLinkIndices.length > 0) {
    hints.push(
      `买家正在等待切换的候选编号：【${params.pendingLinkIndices.map((n) => `${n}号`).join('、')}】`,
    );
  }

  const userParts: LlmMessageContentPart[] = [
    {
      type: 'text',
      text: [
        '【第一步：极其严格地判断画面是否露出完整家具产品！】',
        '请先检查「图1：当前直播间实时画面」中心区域是否**清晰、完整地露出了家具产品主体**（例如：完整的衣帽架/落地挂衣架/带镜衣帽架/衣帽间架/餐边柜/矮柜/斗柜/换鞋凳/边几的整体轮廓与底座）。',
        '只要出现以下**任意一种情况**，必须判定为无效/遮挡，**严禁猜测或返回任何链接编号**：',
        '1) 被海报/宣传图/活动贴片/黑金横幅/大面积文字卡片遮挡了主体；',
        '2) 主播掏手机展示价格明细/下单页/优惠券截图；',
        '3) 主播举泡沫板/KT板/价格牌/白板/手写牌/色卡/纸张挡住镜头；',
        '4) 只露出局部木板、桌面、地板、转角、五金、衣服、手部或主播脸部特写，**看不到完整的衣帽架/餐边柜等家具产品**；',
        '5) 镜头晃动糊掉、反光严重或主体大面积被截断在画外。',
        '只要不是清晰完整的家具产品主体，请严格返回：{"hasFullProduct":false,"isOccluded":true,"occlusionReason":"具体遮挡或缺失原因","detectedLinkIndex":null,"confidence":0,"ambiguous":true,"matchesTarget":false,"topCandidates":[],"summary":"未露出完整家具产品，已跳过"}。',
        '',
        '【第二步：穿透道具看骨架，先填 visibleFeatures 再定编号！】',
        '重要陷阱提醒：官方主图里的收纳篮/托盘常塞满衣物、毛衣、黄色收纳箱或手袋，远看像实心底座；而直播间实拍常为**空架或只挂2~3件衣服**！',
        '绝对不能仅凭“挂衣少”或“整体配色像”就瞎猜，必须依次核验硬结构特征：',
        '① 顶部形状(topShape)：是连续圆角拱门(∩形一体弯管)？还是平顶开口双立柱+正面圆形挂钩？',
        '② 底部结构(bottomType)：是能透过竖杆看到踢脚线/地板的**镂空金属篮**？还是不透明带拉手的**封闭抽屉柜**？还是开放层板/托盘？',
        '③ 穿衣镜(hasMirror)：无镜 / 左侧长镜 / 右侧长镜 / 通顶镜；',
        '④ 轮子与侧钩：轮子颜色、立柱侧钩数量与材质。',
        '若图1顶部是圆角拱门或底部是可透视镂空篮，严禁判为平顶正面挂钩或封闭抽屉款！忽略画面边缘背景款，仅比对居中主打款。',
        hints.length > 0 ? hints.join('；') : '',
        '【当前挂车商品列表】',
        catalogLines || '（无商品明细）',
        '请仅输出合法 JSON，不要 markdown 代码块或多余文字：',
        '{"hasFullProduct":true或false,"isOccluded":true或false,"occlusionReason":"","visibleFeatures":{"topShape":"...","bottomType":"...","hasMirror":"..."},"detectedLinkIndex":编号数字或null,"confidence":0到1小数,"ambiguous":true或false,"matchesTarget":true或false,"topCandidates":[{"linkIndex":编号数字,"score":0到1小数,"reason":"20字内结构匹配/差异"}],"summary":"30字内结论"}',
      ]
        .filter(Boolean)
        .join('\n'),
    },
    {
      type: 'image_url',
      image_url: { url: params.currentFrameDataUrl, detail: 'high' },
    },
  ];

  if (params.referenceCollageDataUrl) {
    userParts.push({
      type: 'image_url',
      image_url: { url: params.referenceCollageDataUrl, detail: 'high' },
    });
  }

  return [
    {
      role: 'system',
      content:
        '你是严谨的家具直播画面识款助手。你只根据画面与参考拼图中的客观结构特征输出 JSON，严禁瞎猜；如果两款非常接近无法确定，必须把 ambiguous 设为 true 并将 confidence 低于 0.78。',
    },
    {
      role: 'user',
      content: userParts,
    },
  ];
}

export function parseVisionVerifyResponse(rawText: string): VisionVerifyResult {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) {
    return {
      ok: false,
      detectedLinkIndex: null,
      confidence: 0,
      topCandidates: [],
      ambiguous: true,
      summary: '视觉模型未返回合法 JSON',
      usedSource: 'vision',
      error: cleaned.slice(0, 120) || '空响应',
    };
  }
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1)) as {
      hasFullProduct?: unknown;
      isOccluded?: unknown;
      occlusionReason?: unknown;
      detectedLinkIndex?: unknown;
      confidence?: unknown;
      ambiguous?: unknown;
      matchesTarget?: unknown;
      topCandidates?: Array<{ linkIndex?: unknown; score?: unknown; reason?: unknown }>;
      summary?: unknown;
    };
    const isOccluded = Boolean(parsed.isOccluded);
    const hasFullProduct =
      typeof parsed.hasFullProduct === 'boolean' ? parsed.hasFullProduct : !isOccluded;
    const occlusionReason = String(parsed.occlusionReason || '').trim().slice(0, 60);
    if (isOccluded || !hasFullProduct) {
      return {
        ok: true,
        detectedLinkIndex: null,
        confidence: 0,
        topCandidates: [],
        ambiguous: true,
        hasFullProduct: false,
        isOccluded: true,
        occlusionReason: occlusionReason || '画面被遮挡或未露出完整产品',
        matchesTarget: false,
        summary:
          String(parsed.summary || '').trim().slice(0, 120) ||
          `未露出完整产品（${occlusionReason || '手机/牌子/局部遮挡'}），已跳过识别`,
        usedSource: 'vision',
      };
    }
    const clamp01 = (v: unknown) => {
      const n = Number(v);
      if (!Number.isFinite(n)) return 0;
      return Number(Math.min(1, Math.max(0, n)).toFixed(2));
    };
    const toLink = (v: unknown) => {
      const n = Number(v);
      return Number.isInteger(n) && n > 0 ? n : null;
    };
    const topCandidates: VisionCandidateScore[] = Array.isArray(parsed.topCandidates)
      ? parsed.topCandidates
          .map((c) => {
            const linkIndex = toLink(c?.linkIndex);
            if (!linkIndex) return null;
            return {
              linkIndex,
              score: clamp01(c?.score),
              reason: String(c?.reason || '').trim().slice(0, 60),
              source: 'vision' as const,
            };
          })
          .filter((c): c is NonNullable<typeof c> => Boolean(c))
          .slice(0, 4)
      : [];
    const detectedLinkIndex = toLink(parsed.detectedLinkIndex) ?? topCandidates[0]?.linkIndex ?? null;
    const confidence = clamp01(parsed.confidence ?? topCandidates[0]?.score ?? 0);
    const ambiguous = Boolean(parsed.ambiguous);
    return {
      ok: true,
      detectedLinkIndex,
      confidence,
      topCandidates,
      ambiguous,
      hasFullProduct: true,
      isOccluded: false,
      matchesTarget:
        typeof parsed.matchesTarget === 'boolean' ? parsed.matchesTarget : undefined,
      summary: String(parsed.summary || '').trim().slice(0, 120) || '已完成画面识款比对',
      usedSource: 'vision',
    };
  } catch (err) {
    return {
      ok: false,
      detectedLinkIndex: null,
      confidence: 0,
      topCandidates: [],
      ambiguous: true,
      summary: '视觉识别 JSON 解析失败',
      usedSource: 'vision',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
