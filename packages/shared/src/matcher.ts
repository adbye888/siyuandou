import { formatDateKey, generateId } from './presets.js';
import type {
  AutoDraftMode,
  BlockRule,
  BuyerJourneyPersonaKey,
  BuyerJourneyStageKey,
  BuyerJourneyStep,
  BuyerJourneyVersion,
  CommentFilterVerdict,
  CommentItem,
  FaqItem,
  FaqMatchResult,
  FilterConfig,
  ProductItem,
  RoomStatus,
  StoreProfile,
  StreamPauseSample,
  StreamPauseSummary,
  TopicRecord,
  UserContextTurn,
  WarmupGroupStat,
  WarmupTopicItem,
} from './types.js';
import { isWarmupAccountMessage } from './warmup-filter.js';

const QUESTION_PATTERNS = [
  /[?？]$/,
  /[?？]/,
  /(吗|呢|么|嘛|啥|什么|怎么|怎样|多少|几|多高|多大|多长|多宽|多重|哪|有没有|是不是|能不能|可不可以|行不行|好不好|会吗|掉吗|送啥|发啥|包邮|有货|链接|看看|展示|区别|对比|值吗|差在哪)/,
  /(颜色|金色|香槟|枪灰|银色|灰色|黑色|白色|奶白|材质|岩板|马鞍皮|不锈钢|304|电镀|掉色|掉漆|氧化|指纹|生锈|橡胶|合金|铁|钢|尺寸|cm|厘米|承重|拖地|安装|打孔|毛刺|勾丝|异味|甲醛|木地板|刮花|镜子|防爆|快递|发货|运费|破损|包赔|送货上门|售后|保修|质保|价格|多少钱|几号|贵|定制|发票|开票|奶油风|意式|轻奢)/i,
  /(现货|预售|佛山|江西|河北|仓库|仓发|哪里发|发哪|发的|几天到|多久发|排单|延迟|装修|上楼|楼梯|步梯|电梯|乡镇|入户|送到家|送货|整装|免装|水性漆|加粗|加厚|稳不稳|摇晃|晃吗|高度|宽度|深度|长度|净高|占地|预留|左右|换边|号链接|大号|小号|中号|活动|优惠|领券|赠品|退货|退换|运费险|保价|最低|到手|便宜点|少点|能少|拍哪|拍几)/i,
];

const TRIVIAL_ACK_RE =
  /^(好的?|好滴|好哒|好呀|好哦|好的谢谢|谢谢|感谢|多谢|嗯+|哦+|噢+|对|对呀|对的|是的|是的呀|行|行吧|可以的?|明白|知道了|收到|了解|哈哈+|不错|挺好|好看|赞|支持|路过|打卡|来了|在|在呀|谢谢主播|感谢主播|加油|辛苦了)$/;

const AUTO_AI_BUYER_TAG_SET = new Set([
  '待支付',
  '已加购',
  '已购买',
  '求补货',
  '求讲解',
  '问询',
  '近期购买',
  '资深老客',
  '回流老客',
]);

export function isTrivialAckComment(text: string): boolean {
  const norm = normalizeText(text || '');
  if (!norm) return true;
  return TRIVIAL_ACK_RE.test(norm);
}

const TOPIC_RULES: Array<{ topic: string; pattern: RegExp }> = [
  { topic: '质感价值', pattern: /(贵|值吗|区别|差在哪|一两百|铁艺|档次|做工|质感)/ },
  { topic: '材质工艺', pattern: /(材质|材料|岩板|马鞍皮|不锈钢|304|电镀|掉色|掉漆|氧化|指纹|生锈|橡胶|硅胶|合金|铁|钢|实木|皮|塑料|脱皮|掉渣|渗色|贴皮)/ },
  { topic: '尺寸规格', pattern: /(尺寸|多大|多高|多长|多宽|cm|厘米|米|占地|空间|小户型|规格|进深|床尾|门后|过道|踢脚线|拖地|178|120)/i },
  { topic: '风格搭配', pattern: /(颜色|色差|金色|香槟|枪灰|银色|灰色|黑色|白色|奶白|奶油风|意式|轻奢|原木|百搭|土气|好看|颜值)/ },
  { topic: '承重耐用', pattern: /(承重|结实|稳|晃|倒|歪|压弯|耐用|厚衣服|羽绒服|羊绒|大衣|多少斤)/ },
  { topic: '环保细节', pattern: /(毛刺|焊点|光滑|勾丝|勾坏|真丝|异味|味道|甲醛|环保|宝宝|孕妇|卧室|木地板|柔光砖|刮花|划伤|防滑垫|静音)/ },
  { topic: '功能收纳', pattern: /(镜子|试衣镜|全身镜|防爆|变形|旋转|收纳篮|滑轮|轮子|万向轮|刹车|锁止|包包)/ },
  { topic: '价格优惠', pattern: /(多少钱|价格|优惠|券|划算|降价|便宜|搞活动|赠品|送什么|多件|两件|定制|开票|发票)/ },
  { topic: '物流发货', pattern: /(发货|快递|物流|顺丰|德邦|包邮|运费|几天|现货|预售|偏远|地址|送货上门|破损|碎了|包赔|木架)/ },
  { topic: '安装使用', pattern: /(安装|装|打孔|工具|说明书|拆卸|清洗|移动)/ },
  { topic: '售后保障', pattern: /(售后|退换|保修|质保|坏了|少件|运费险)/ },
  { topic: '看货展示', pattern: /(看看|展示|近景|细节|试穿|试挂|几号链接|小黄车|上链接|敲一下|擦一下)/ },
];

export function normalizeText(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[\s，。！？、,.!?:;"'“”‘’()（）【】[\]~～]+/g, '');
}

export function detectQuestion(text: string): boolean {
  const cleaned = text.trim();
  if (!cleaned) return false;
  return QUESTION_PATTERNS.some((re) => re.test(cleaned));
}

export function classifyTopics(text: string, matchedFaqCategory?: string): string[] {
  const topics: string[] = [];
  for (const rule of TOPIC_RULES) {
    if (rule.pattern.test(text) && !topics.includes(rule.topic)) {
      topics.push(rule.topic);
    }
  }
  if (matchedFaqCategory && matchedFaqCategory.trim() && !topics.includes(matchedFaqCategory.trim())) {
    topics.push(matchedFaqCategory.trim());
  }
  if (topics.length === 0) {
    topics.push(detectQuestion(text) ? '其他咨询' : '普通互动');
  }
  return topics;
}

function bigrams(str: string): Set<string> {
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

function diceSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const setA = bigrams(a);
  const setB = bigrams(b);
  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection += 1;
  }
  return (2 * intersection) / (setA.size + setB.size);
}

export function matchFaqs(text: string, faqs: FaqItem[], limit = 3): FaqMatchResult[] {
  const normInput = normalizeText(text);
  if (!normInput) return [];

  const results: FaqMatchResult[] = [];
  for (const faq of faqs) {
    if (!faq.enabled) continue;
    let score = 0;
    const matchedKeywords: string[] = [];

    for (const rawKw of faq.keywords) {
      const kw = normalizeText(rawKw);
      if (!kw) continue;
      if (normInput.includes(kw)) {
        matchedKeywords.push(rawKw);
        score += kw.length >= 2 ? 0.45 : 0.25;
      }
    }

    const normQ = normalizeText(faq.question);
    const sim = diceSimilarity(normInput, normQ);
    const inputContainsQuestion = Boolean(normQ && normInput.includes(normQ));
    const questionContainsSubstantialInput = Boolean(
      normQ &&
        normInput.length >= 4 &&
        normInput.length / normQ.length >= 0.35 &&
        normQ.includes(normInput),
    );
    if (inputContainsQuestion || questionContainsSubstantialInput) {
      score += 0.5;
    } else {
      score += sim * 0.65;
    }

    const clamped = Math.min(1, Number(score.toFixed(3)));
    if (matchedKeywords.length > 0 || clamped >= 0.26) {
      results.push({ faq, score: clamped, matchedKeywords });
    }
  }

  results.sort((a, b) => b.score - a.score);
  return results.slice(0, limit);
}

export function getWarmupGroups(warmups: WarmupTopicItem[]): WarmupGroupStat[] {
  const map = new Map<string, { total: number; enabled: number }>();
  for (const w of warmups) {
    const name = (w.category || '默认分组').trim() || '默认分组';
    const prev = map.get(name) || { total: 0, enabled: 0 };
    prev.total += 1;
    if (w.enabled) prev.enabled += 1;
    map.set(name, prev);
  }
  return [...map.entries()]
    .map(([name, stat]) => ({ name, ...stat }))
    .sort((a, b) => b.enabled - a.enabled || b.total - a.total || a.name.localeCompare(b.name));
}

export function pickWarmupSuggestions(
  warmups: WarmupTopicItem[],
  faqs: FaqItem[],
  recentTexts: string[],
  count = 3,
  groupFilter?: string,
  preferredLinkNo?: string,
): WarmupTopicItem[] {
  const recentSet = new Set(recentTexts.map((t) => normalizeText(t)));
  const cleanGroup = (groupFilter || '').trim();
  const hasGroup = Boolean(cleanGroup && cleanGroup !== 'ALL');

  const enabledWarmups = warmups.filter((w) => w.enabled && w.text.trim());
  const pool: WarmupTopicItem[] = hasGroup
    ? enabledWarmups.filter((w) => (w.category || '默认分组').trim() === cleanGroup)
    : [...enabledWarmups];

  // Supplement from enabled FAQs matching the group (or general pool if no group specified)
  if (pool.length < count) {
    for (const faq of faqs) {
      if (!faq.enabled || !faq.question.trim()) continue;
      if (hasGroup && (faq.category || '').trim() !== cleanGroup) continue;
      const exists = pool.some((p) => normalizeText(p.text) === normalizeText(faq.question));
      if (!exists) {
        pool.push({
          id: `faq_warmup_${faq.id}`,
          category: faq.category || '客户高频问题',
          text: faq.question,
          enabled: true,
        });
      }
    }
  }

  const prefLinkNumMatch = String(preferredLinkNo || '').match(/(\d+)/);
  const prefLinkNum = prefLinkNumMatch ? prefLinkNumMatch[1] : '';
  const scorePreferred = (item: WarmupTopicItem): number => {
    if (!prefLinkNum) return 0;
    const t = item.text || '';
    if (new RegExp(`(^|[^\\d])${prefLinkNum}\\s*号`).test(t)) return 3;
    if (/(镜头|这款|面前|实拍|细节)/.test(t)) return 1;
    return 0;
  };

  const fresh = pool.filter((item) => !recentSet.has(normalizeText(item.text)));
  const used = pool.filter((item) => recentSet.has(normalizeText(item.text)));
  if (prefLinkNum) {
    fresh.sort((a, b) => scorePreferred(b) - scorePreferred(a));
    used.sort((a, b) => scorePreferred(b) - scorePreferred(a));
  }
  return [...fresh, ...used].slice(0, count);
}

export const BUYER_JOURNEY_STAGES: ReadonlyArray<{
  key: BuyerJourneyStageKey;
  label: string;
  shortLabel: string;
}> = [
  { key: 'entry', label: '进房破冰 · 看款选色', shortLabel: '破冰' },
  { key: 'specs', label: '材质尺寸 · 细节实测', shortLabel: '材质' },
  { key: 'concerns', label: '场景顾虑 · 使用打消', shortLabel: '顾虑' },
  { key: 'trust', label: '价格售后 · 保障核算', shortLabel: '价保' },
  { key: 'closing', label: '拍下收口 · 下单确认', shortLabel: '下单' },
];

const JOURNEY_STAGE_LABEL_MAP: Record<BuyerJourneyStageKey, string> = {
  entry: '进房破冰',
  specs: '材质尺寸',
  concerns: '细节顾虑',
  trust: '价格售后',
  closing: '拍下收口',
};

const JOURNEY_CLOSING_RE =
  /(拍下|下单|怎么拍|直接拍|拍几号|拍哪|哪个选项|备什么|领券|怎么领|买哪个|定这个|先拍|去拍|怎么买|冲哪个)/;
const JOURNEY_TRUST_RE =
  /(多少钱|到手|券后|价格|优惠|补贴|运费险|包赔|碎了|裂了|售后|质保|保修|退换|七天|发货|多久发|从哪发|物流|顺丰|赠品|送什么|送啥|包邮|价保|最低)/;
const JOURNEY_CONCERNS_RE =
  /(稳不稳|摇晃|晃吗|晃不|承重|刮花|木地板|地板|固定|安全|勾坏|勾丝|掉漆|掉色|氧化|生锈|异味|环保|甲醛|安装|自己装|好装|免装|好打理|清洁|耐脏|耐用|拖地|防爆|毛刺|卡顿|占地|放得下)/;
const JOURNEY_SPECS_RE =
  /(材质|实木|胡桃木|不锈钢|电镀|岩板|马鞍皮|皮|金属|框架|铁|钢|尺寸|多大|多宽|多高|多长|净高|长宽高|cm|厘米|100m|米|重量|厚度|结构|镜子|挂钩|抽屉|框|细节|近景|实拍|做工|工艺)/i;

function extractLinkNumber(text: string): string {
  const m = String(text || '').match(/(?:^|[^\d])(\d+)\s*号/);
  return m ? m[1] : '';
}

export function classifyWarmupJourneyStage(
  item: Pick<WarmupTopicItem, 'category' | 'text'>,
): BuyerJourneyStageKey {
  const combined = `${item.category || ''} ${item.text || ''}`;
  if (JOURNEY_CLOSING_RE.test(combined)) return 'closing';
  if (JOURNEY_TRUST_RE.test(combined)) return 'trust';
  if (JOURNEY_CONCERNS_RE.test(combined)) return 'concerns';
  if (JOURNEY_SPECS_RE.test(combined)) return 'specs';
  return 'entry';
}

export type StoreProductDomain = 'cabinet' | 'coat_rack' | 'general';

const CABINET_DOMAIN_SIGNAL_RE =
  /(餐边柜|矮柜|高柜|酒柜|茶水柜|电视柜|鞋柜|斗柜|边柜|橱柜|洞洞板|餐桌|吧台|换鞋凳|电力滑轨|黑金岩板)/g;
const COAT_RACK_DOMAIN_SIGNAL_RE =
  /(衣帽架|挂衣架|落地挂衣|穿衣镜|旋转镜|挂长风衣|挂满冬衣|勾坏羊绒)/g;

const CABINET_CROSS_DOMAIN_WARMUP_RE =
  /(衣帽架|挂衣架|落地挂衣|挂满冬衣|冬天大衣|长风衣|羊绒大衣|羽绒服|勾坏羊绒|或者衣架|送.*衣架|穿衣镜|旋转镜|挂钩会勾|放卧室显不显乱|轮子或板压裂)/;
const COAT_RACK_CROSS_DOMAIN_WARMUP_RE =
  /(餐边柜|矮柜|茶水柜|酒柜|电视柜|电力滑轨|黑金岩板|台面深度|小家电|餐桌一体|抽屉底板)/;

export function detectStoreProductDomain(
  products: ProductItem[],
  warmups?: WarmupTopicItem[],
): StoreProductDomain {
  let cabinetScore = 0;
  let coatRackScore = 0;

  for (const product of products || []) {
    if (!product?.enabled) continue;
    const text = `${product.name || ''} ${product.productType || ''} ${product.sellingPoints || ''} ${product.material || ''}`;
    cabinetScore += (text.match(CABINET_DOMAIN_SIGNAL_RE)?.length || 0) * 3;
    coatRackScore += (text.match(COAT_RACK_DOMAIN_SIGNAL_RE)?.length || 0) * 3;
  }

  for (const warmup of warmups || []) {
    if (!warmup?.enabled) continue;
    const text = warmup.text || '';
    cabinetScore += text.match(CABINET_DOMAIN_SIGNAL_RE)?.length || 0;
    coatRackScore += text.match(COAT_RACK_DOMAIN_SIGNAL_RE)?.length || 0;
  }

  if (cabinetScore > 0 && (coatRackScore === 0 || cabinetScore >= coatRackScore * 1.5)) {
    return 'cabinet';
  }
  if (coatRackScore > 0 && (cabinetScore === 0 || coatRackScore >= cabinetScore * 1.5)) {
    return 'coat_rack';
  }
  return 'general';
}

export function isCrossDomainWarmupText(
  text: string,
  domain: StoreProductDomain,
): boolean {
  const clean = (text || '').trim();
  if (!clean) return false;
  if (domain === 'cabinet') {
    return CABINET_CROSS_DOMAIN_WARMUP_RE.test(clean);
  }
  if (domain === 'coat_rack') {
    return COAT_RACK_CROSS_DOMAIN_WARMUP_RE.test(clean);
  }
  return false;
}

function buildStageFallbackItem(
  stage: BuyerJourneyStageKey,
  linkNum: string,
  domain: StoreProductDomain = 'general',
): WarmupTopicItem {
  const prefix = linkNum ? `${linkNum}号` : '这款';
  const specsText =
    domain === 'cabinet'
      ? `${prefix}柜体和台面是什么材质`
      : domain === 'coat_rack'
        ? `${prefix}框架是什么材质`
        : `${prefix}主体和细节是什么材质`;
  const textByStage: Record<BuyerJourneyStageKey, string> = {
    entry: `${prefix}能拉近看看吗`,
    specs: specsText,
    concerns: `${prefix}收到要自己装吗`,
    trust: `${prefix}到手价多少有运费险吗`,
    closing: linkNum ? `${linkNum}号直接拍就行吗` : '拍哪个选项怎么领券呀',
  };
  return {
    id: `journey_fb_${stage}_${linkNum || 'g'}`,
    category: JOURNEY_STAGE_LABEL_MAP[stage],
    text: textByStage[stage],
    enabled: true,
  };
}

/**
 * Builds a coherent 5-step new-buyer conversation arc (entry -> specs -> concerns -> trust -> closing)
 * anchored to a single product/link so warmups flow naturally instead of jumping between unrelated links.
 */
export function buildBuyerJourneySequence(
  warmups: WarmupTopicItem[],
  faqs: FaqItem[],
  recentTexts: string[],
  groupFilter?: string,
  preferredLinkNo?: string,
  products?: ProductItem[],
): BuyerJourneyStep[] {
  const recentSet = new Set(recentTexts.map((t) => normalizeText(t)));
  const cleanGroup = (groupFilter || '').trim();
  const hasGroup = Boolean(cleanGroup && cleanGroup !== 'ALL');
  const domain = detectStoreProductDomain(products || [], warmups);

  const enabledWarmups = warmups.filter(
    (w) => w.enabled && w.text.trim() && !isCrossDomainWarmupText(w.text, domain),
  );
  const pool: WarmupTopicItem[] = hasGroup
    ? enabledWarmups.filter((w) => (w.category || '默认分组').trim() === cleanGroup)
    : [...enabledWarmups];

  if (pool.length < 5) {
    for (const faq of faqs) {
      if (!faq.enabled || !faq.question.trim()) continue;
      if (isCrossDomainWarmupText(faq.question, domain)) continue;
      if (hasGroup && (faq.category || '').trim() !== cleanGroup) continue;
      const exists = pool.some((p) => normalizeText(p.text) === normalizeText(faq.question));
      if (!exists) {
        pool.push({
          id: `faq_warmup_${faq.id}`,
          category: faq.category || '客户高频问题',
          text: faq.question,
          enabled: true,
        });
      }
    }
  }

  let anchorLinkNum = extractLinkNumber(preferredLinkNo || '');
  if (!anchorLinkNum) {
    const freshLinkCounts = new Map<string, number>();
    for (const item of pool) {
      if (recentSet.has(normalizeText(item.text))) continue;
      const ln = extractLinkNumber(item.text);
      if (ln) freshLinkCounts.set(ln, (freshLinkCounts.get(ln) || 0) + 1);
    }
    let bestCount = 0;
    for (const [ln, cnt] of freshLinkCounts.entries()) {
      if (cnt > bestCount) {
        bestCount = cnt;
        anchorLinkNum = ln;
      }
    }
  }

  // Keep a single buyer focused on one link: allow matching link or link-agnostic items.
  const compatiblePool = anchorLinkNum
    ? pool.filter((item) => {
        const ln = extractLinkNumber(item.text);
        return !ln || ln === anchorLinkNum;
      })
    : pool;
  const effectivePool = compatiblePool.length > 0 ? compatiblePool : pool;

  const isFresh = (item: WarmupTopicItem) => !recentSet.has(normalizeText(item.text));
  const matchesAnchorLink = (item: WarmupTopicItem) =>
    Boolean(anchorLinkNum) && extractLinkNumber(item.text) === anchorLinkNum;

  const sortCandidates = (items: WarmupTopicItem[]): WarmupTopicItem[] =>
    [...items].sort((a, b) => {
      const freshDiff = Number(isFresh(b)) - Number(isFresh(a));
      if (freshDiff !== 0) return freshDiff;
      return Number(matchesAnchorLink(b)) - Number(matchesAnchorLink(a));
    });

  const usedIds = new Set<string>();
  const usedNormTexts = new Set<string>();
  const steps: BuyerJourneyStep[] = [];

  for (const stageDef of BUYER_JOURNEY_STAGES) {
    const stageCandidates = sortCandidates(
      effectivePool.filter(
        (item) =>
          classifyWarmupJourneyStage(item) === stageDef.key &&
          !usedIds.has(item.id) &&
          !usedNormTexts.has(normalizeText(item.text)),
      ),
    );
    const chosen = stageCandidates[0];
    if (chosen) {
      usedIds.add(chosen.id);
      usedNormTexts.add(normalizeText(chosen.text));
      steps.push({
        stage: stageDef.key,
        stageLabel: JOURNEY_STAGE_LABEL_MAP[stageDef.key],
        item: chosen,
      });
    } else if (stageDef.key === 'closing' || effectivePool.length < 5) {
      // Synthesize a minimal grounded closing/missing-stage prompt only when the library has none
      const fb = buildStageFallbackItem(stageDef.key, anchorLinkNum, domain);
      if (!usedNormTexts.has(normalizeText(fb.text))) {
        usedNormTexts.add(normalizeText(fb.text));
        steps.push({
          stage: stageDef.key,
          stageLabel: JOURNEY_STAGE_LABEL_MAP[stageDef.key],
          item: fb,
        });
      }
    } else {
      const fallbackCandidate = sortCandidates(
        effectivePool.filter(
          (item) => !usedIds.has(item.id) && !usedNormTexts.has(normalizeText(item.text)),
        ),
      )[0];
      if (fallbackCandidate) {
        usedIds.add(fallbackCandidate.id);
        usedNormTexts.add(normalizeText(fallbackCandidate.text));
        steps.push({
          stage: stageDef.key,
          stageLabel: JOURNEY_STAGE_LABEL_MAP[stageDef.key],
          item: fallbackCandidate,
        });
      }
    }
  }

  return steps;
}

export function wrapAiRepliesAsBuyerJourney(
  replies: string[],
  timestampSeed = Date.now(),
): BuyerJourneyStep[] {
  return replies.slice(0, BUYER_JOURNEY_STAGES.length).map((text, idx) => {
    const stageDef = BUYER_JOURNEY_STAGES[idx] || BUYER_JOURNEY_STAGES[BUYER_JOURNEY_STAGES.length - 1];
    return {
      stage: stageDef.key,
      stageLabel: JOURNEY_STAGE_LABEL_MAP[stageDef.key],
      item: {
        id: `ai_journey_${timestampSeed}_${idx}`,
        category: stageDef.label.split(' · ')[0],
        text,
        enabled: true,
      },
    };
  });
}

export type BuyerJourneyPersonaDefinition = {
  key: BuyerJourneyPersonaKey;
  label: string;
  shortLabel: string;
  keywords: RegExp;
  fallbacks: Record<BuyerJourneyStageKey, (prefix: string, linkNum: string) => string>;
  domainFallbacks?: Partial<
    Record<
      StoreProductDomain,
      Partial<Record<BuyerJourneyStageKey, (prefix: string, linkNum: string) => string>>
    >
  >;
};

export const BUYER_JOURNEY_PERSONAS: ReadonlyArray<BuyerJourneyPersonaDefinition> = [
  {
    key: 'style',
    label: '颜值配色控',
    shortLabel: '颜值',
    keywords: /(颜色|配色|香槟|奶白|黑|白|樱桃|胡桃|枪灰|银色|百搭|风格|奶油|轻奢|高级|好看|细节|近景)/,
    fallbacks: {
      entry: (p) => `${p}还有什么颜色`,
      specs: (p) => `${p}近景看看配色质感`,
      concerns: (p) => `${p}放家里显不显占地方`,
      trust: (p) => `${p}色差大不大包邮吗`,
      closing: (_p, ln) => (ln ? `那我拍${ln}号主图色啦` : '主图这个颜色怎么拍'),
    },
    domainFallbacks: {
      cabinet: {
        concerns: (p) => `${p}放餐厅客厅显不显乱`,
      },
      coat_rack: {
        concerns: (p) => `${p}放卧室显不显乱`,
      },
    },
  },
  {
    key: 'size',
    label: '尺寸空间党',
    shortLabel: '尺寸',
    keywords: /(尺寸|多大|多宽|多高|多长|长宽高|净高|占地|cm|100m|米|小户型|卧室|玄关|墙角|长衣|拖地|放得下)/i,
    fallbacks: {
      entry: (p) => `${p}最小多大尺寸`,
      specs: (p) => `${p}占地长宽多少`,
      concerns: (p) => `${p}日常使用尺寸够不够用`,
      trust: (p) => `${p}买错尺寸能换吗`,
      closing: (_p, ln) => (ln ? `${ln}号标准尺寸直接拍吗` : '拍多大尺寸合适呀'),
    },
    domainFallbacks: {
      cabinet: {
        concerns: (p) => `${p}台面深度够放小家电吗`,
      },
      coat_rack: {
        concerns: (p) => `${p}挂长风衣拖地吗`,
      },
    },
  },
  {
    key: 'quality',
    label: '材质承重控',
    shortLabel: '材质',
    keywords: /(材质|不锈钢|电镀|实木|胡桃|岩板|马鞍皮|铁|钢|框架|挂钩|镜子|承重|稳不稳|晃|厚|掉漆|氧化|生锈)/,
    fallbacks: {
      entry: (p) => `${p}拉近看下做工`,
      specs: (p) => `${p}主体和细节是什么材质`,
      concerns: (p) => `${p}承重稳不稳用久会晃吗`,
      trust: (p) => `${p}质保几年掉漆管吗`,
      closing: (_p, ln) => (ln ? `${ln}号顶配款在哪拍` : '材质最好的那个选项'),
    },
    domainFallbacks: {
      cabinet: {
        specs: (p) => `${p}柜体和台面是什么材质`,
        concerns: (p) => `${p}承重稳不稳台面耐烫吗`,
      },
      coat_rack: {
        specs: (p) => `${p}框架是什么材质`,
        concerns: (p) => `${p}挂满冬衣会晃吗`,
      },
    },
  },
  {
    key: 'easy_care',
    label: '省心安装党',
    shortLabel: '安装',
    keywords: /(安装|自己装|免装|工具|好打理|清洁|刮花|地板|万向轮|静音|固定|安全|勾坏|羊绒|毛刺|异味|环保)/,
    fallbacks: {
      entry: (p) => `${p}新手好不好上手`,
      specs: (p) => `${p}配件细节结实吗`,
      concerns: (p) => `${p}收到要自己装吗`,
      trust: (p) => `${p}运输破损或少件包赔吗`,
      closing: (_p, ln) => (ln ? `${ln}号有安装视频直接拍` : '拍下来会发安装教程吗'),
    },
    domainFallbacks: {
      cabinet: {
        trust: (p) => `${p}运输磕碰或岩板破损包赔吗`,
      },
      coat_rack: {
        trust: (p) => `${p}轮子或板压裂包赔吗`,
      },
    },
  },
  {
    key: 'value',
    label: '精算优惠控',
    shortLabel: '价保',
    keywords: /(多少钱|到手|券后|优惠|活动|补贴|运费险|七天|退换|价保|赠品|送啥|划算|性价比|便宜)/,
    fallbacks: {
      entry: (p) => `${p}今天有活动吗`,
      specs: (p) => `${p}比基础款升级了啥`,
      concerns: (p) => `${p}家里不合适能退吗`,
      trust: (p) => `${p}券后到手多少钱`,
      closing: (_p, ln) => (ln ? `券领好了拍${ln}号吗` : '怎么领券拍最划算'),
    },
  },
  {
    key: 'urgent',
    label: '急单现货控',
    shortLabel: '现货',
    keywords: /(现货|发货|多久发|几天到|从哪发|仓库|顺丰|物流|排单|加急|上楼|入户|包邮|直接拍|拍几号)/,
    fallbacks: {
      entry: (p) => `${p}现在有现货吗`,
      specs: (p) => `${p}发整装还是散件`,
      concerns: (p) => `${p}物流送货上门吗`,
      trust: (p) => `${p}今天拍几天发出`,
      closing: (_p, ln) => (ln ? `行我先冲${ln}号现货` : '现货直接拍哪一档'),
    },
  },
];

export function resolvePersonaFallback(
  persona: BuyerJourneyPersonaDefinition,
  stageKey: BuyerJourneyStageKey,
  domain: StoreProductDomain,
  prefix: string,
  linkNum: string,
): string {
  const domainFn = persona.domainFallbacks?.[domain]?.[stageKey];
  if (domainFn) return domainFn(prefix, linkNum);
  return persona.fallbacks[stageKey](prefix, linkNum);
}

function resolveHotTargetLinks(
  products: ProductItem[],
  warmups: WarmupTopicItem[],
  preferredLinkNo?: string,
): Array<{ linkNum: string; linkNo: string; name: string }> {
  const result: Array<{ linkNum: string; linkNo: string; name: string }> = [];
  const seenNums = new Set<string>();

  const pushTarget = (linkNo: string, name: string) => {
    const ln = extractLinkNumber(linkNo);
    const key = ln || '__general__';
    if (seenNums.has(key)) return;
    seenNums.add(key);
    result.push({
      linkNum: ln,
      linkNo: ln ? `${ln}号` : '主推款',
      name: (name || '').trim().slice(0, 14),
    });
  };

  const prefNum = extractLinkNumber(preferredLinkNo || '');
  if (prefNum) {
    const matched = products.find((p) => p.enabled && extractLinkNumber(p.linkNo) === prefNum);
    pushTarget(matched?.linkNo || `${prefNum}号`, matched?.name || '');
  }

  const warmupLinkCounts = new Map<string, number>();
  for (const w of warmups) {
    if (!w.enabled) continue;
    const ln = extractLinkNumber(w.text);
    if (ln) warmupLinkCounts.set(ln, (warmupLinkCounts.get(ln) || 0) + 1);
  }
  const scoredProducts = products
    .filter((p) => p.enabled)
    .map((p) => {
      const ln = extractLinkNumber(p.linkNo);
      const mentions = ln ? warmupLinkCounts.get(ln) || 0 : 0;
      const richness =
        (p.sellingPoints ? 2 : 0) +
        (p.material ? 1 : 0) +
        (p.dimensions ? 1 : 0) +
        (p.priceInfo ? 1 : 0);
      return { p, score: mentions * 2 + richness };
    })
    .sort((a, b) => b.score - a.score);
  for (const entry of scoredProducts) {
    pushTarget(entry.p.linkNo, entry.p.name);
  }

  const sortedWarmupLinks = [...warmupLinkCounts.entries()].sort((a, b) => b[1] - a[1]);
  for (const [ln] of sortedWarmupLinks) {
    pushTarget(`${ln}号`, '');
  }

  if (result.length === 0) {
    pushTarget('', '');
  }
  return result.slice(0, 4);
}

/**
 * Generates multiple genuinely distinct 5-step buyer-journey script versions
 * across different buyer personas, automatically rotating through hot/main-push products.
 */
export function buildBuyerJourneyVersions(
  warmups: WarmupTopicItem[],
  faqs: FaqItem[],
  products: ProductItem[],
  recentTexts: string[],
  groupFilter?: string,
  preferredLinkNo?: string,
  versionCount = 6,
  options?: { focusPreferredLink?: boolean; preferredProductTitle?: string },
): BuyerJourneyVersion[] {
  const safeCount = Math.max(1, Math.min(8, Math.round(versionCount)));
  const targets = resolveHotTargetLinks(products, warmups, preferredLinkNo);
  const prefNum = extractLinkNumber(preferredLinkNo || '');
  const prefTitle = (options?.preferredProductTitle || '').trim().slice(0, 14);
  if (prefNum && prefTitle && targets[0] && !targets[0].name) {
    targets[0] = { ...targets[0], name: prefTitle };
  }

  const focusCount =
    options?.focusPreferredLink === true
      ? safeCount
      : safeCount >= 4
        ? Math.max(3, Math.ceil(safeCount / 2))
        : Math.ceil(safeCount / 2);
  const otherTargets = targets.slice(1);
  const unmappedFocusedTarget = prefTitle
    ? { linkNum: '', linkNo: '这款', name: prefTitle }
    : null;

  const pickTargetForVersion = (vIdx: number) => {
    if (prefNum && options?.focusPreferredLink !== false) {
      if (vIdx < focusCount) return targets[0];
      if (otherTargets.length > 0) {
        return otherTargets[(vIdx - focusCount) % otherTargets.length];
      }
      return targets[0];
    }
    if (!prefNum && unmappedFocusedTarget && options?.focusPreferredLink !== false) {
      if (vIdx < focusCount) return unmappedFocusedTarget;
      return targets[(vIdx - focusCount) % targets.length];
    }
    return targets[vIdx % targets.length];
  };

  const cleanGroup = (groupFilter || '').trim();
  const hasGroup = Boolean(cleanGroup && cleanGroup !== 'ALL');
  const domain = detectStoreProductDomain(products, warmups);

  const enabledWarmups = warmups.filter(
    (w) => w.enabled && w.text.trim() && !isCrossDomainWarmupText(w.text, domain),
  );
  const pool: WarmupTopicItem[] = hasGroup
    ? enabledWarmups.filter((w) => (w.category || '默认分组').trim() === cleanGroup)
    : [...enabledWarmups];

  if (pool.length < 10) {
    for (const faq of faqs) {
      if (!faq.enabled || !faq.question.trim()) continue;
      if (isCrossDomainWarmupText(faq.question, domain)) continue;
      if (hasGroup && (faq.category || '').trim() !== cleanGroup) continue;
      if (!pool.some((p) => normalizeText(p.text) === normalizeText(faq.question))) {
        pool.push({
          id: `faq_warmup_${faq.id}`,
          category: faq.category || '客户高频问题',
          text: faq.question,
          enabled: true,
        });
      }
    }
  }

  const cumulativeUsed = new Set(recentTexts.map((t) => normalizeText(t)));
  const versions: BuyerJourneyVersion[] = [];

  for (let vIdx = 0; vIdx < safeCount; vIdx += 1) {
    const persona = BUYER_JOURNEY_PERSONAS[vIdx % BUYER_JOURNEY_PERSONAS.length];
    const target = pickTargetForVersion(vIdx);
    const anchorLinkNum = target.linkNum;
    const prefix = anchorLinkNum ? `${anchorLinkNum}号` : '这款';

    const compatiblePool = anchorLinkNum
      ? pool.filter((item) => {
          const ln = extractLinkNumber(item.text);
          return !ln || ln === anchorLinkNum;
        })
      : target.linkNo === '这款'
        ? pool.filter((item) => !extractLinkNumber(item.text))
        : pool;
    const effectivePool = compatiblePool.length > 0 ? compatiblePool : pool;

    const usedInVersionIds = new Set<string>();
    const usedInVersionNorms = new Set<string>();
    const steps: BuyerJourneyStep[] = [];

    for (const stageDef of BUYER_JOURNEY_STAGES) {
      const scoreItem = (item: WarmupTopicItem): number => {
        const norm = normalizeText(item.text);
        const freshScore = cumulativeUsed.has(norm) ? 0 : 10;
        const personaScore = persona.keywords.test(`${item.category} ${item.text}`) ? 5 : 0;
        const linkScore = anchorLinkNum && extractLinkNumber(item.text) === anchorLinkNum ? 3 : 0;
        return freshScore + personaScore + linkScore;
      };

      const stageMatches = effectivePool
        .filter(
          (item) =>
            classifyWarmupJourneyStage(item) === stageDef.key &&
            !usedInVersionIds.has(item.id) &&
            !usedInVersionNorms.has(normalizeText(item.text)),
        )
        .sort((a, b) => scoreItem(b) - scoreItem(a));

      const bestMatch = stageMatches[0];
      const bestIsFresh =
        bestMatch !== undefined && !cumulativeUsed.has(normalizeText(bestMatch.text));

      if (bestMatch && bestIsFresh) {
        const norm = normalizeText(bestMatch.text);
        usedInVersionIds.add(bestMatch.id);
        usedInVersionNorms.add(norm);
        cumulativeUsed.add(norm);
        steps.push({
          stage: stageDef.key,
          stageLabel: JOURNEY_STAGE_LABEL_MAP[stageDef.key],
          item: bestMatch,
        });
      } else {
        const fbText = resolvePersonaFallback(
          persona,
          stageDef.key,
          domain,
          prefix,
          anchorLinkNum,
        );
        const fbNorm = normalizeText(fbText);
        if (!usedInVersionNorms.has(fbNorm) && !cumulativeUsed.has(fbNorm)) {
          usedInVersionNorms.add(fbNorm);
          cumulativeUsed.add(fbNorm);
          steps.push({
            stage: stageDef.key,
            stageLabel: JOURNEY_STAGE_LABEL_MAP[stageDef.key],
            item: {
              id: `jv_${vIdx}_${persona.key}_${stageDef.key}_${anchorLinkNum || 'g'}`,
              category: persona.shortLabel,
              text: fbText,
              enabled: true,
            },
          });
        } else if (bestMatch) {
          usedInVersionIds.add(bestMatch.id);
          usedInVersionNorms.add(normalizeText(bestMatch.text));
          steps.push({
            stage: stageDef.key,
            stageLabel: JOURNEY_STAGE_LABEL_MAP[stageDef.key],
            item: bestMatch,
          });
        } else {
          steps.push({
            stage: stageDef.key,
            stageLabel: JOURNEY_STAGE_LABEL_MAP[stageDef.key],
            item: {
              id: `jv_${vIdx}_${persona.key}_${stageDef.key}_alt`,
              category: persona.shortLabel,
              text: fbText,
              enabled: true,
            },
          });
        }
      }
    }

    const linkBadge = anchorLinkNum ? `${anchorLinkNum}号` : target.linkNo === '这款' ? '这款' : '主推';
    versions.push({
      id: `journey_v_${vIdx + 1}_${persona.key}_${anchorLinkNum || 'main'}`,
      title: `版本 ${vIdx + 1} · ${persona.label}（${target.linkNo}）`,
      shortLabel: `V${vIdx + 1} ${persona.shortLabel}·${linkBadge}`,
      persona: persona.key,
      personaLabel: persona.label,
      targetLinkNo: anchorLinkNum ? `${anchorLinkNum}号` : undefined,
      targetProductName: target.name || undefined,
      source: 'local',
      steps,
    });
  }

  return versions;
}

export function sanitizeBuyerJourneyVersionsForStore(
  versions: BuyerJourneyVersion[],
  products: ProductItem[],
  warmups: WarmupTopicItem[],
): BuyerJourneyVersion[] {
  const domain = detectStoreProductDomain(products, warmups);
  if (domain === 'general') return versions;

  let anyChanged = false;
  const next = versions.map((version) => {
    const persona =
      BUYER_JOURNEY_PERSONAS.find((p) => p.key === version.persona) ||
      BUYER_JOURNEY_PERSONAS[0];
    const verLinkNum = extractLinkNumber(version.targetLinkNo || '');
    let versionChanged = false;

    const nextSteps = version.steps.map((step) => {
      const text = step?.item?.text || '';
      if (!isCrossDomainWarmupText(text, domain)) {
        return step;
      }
      versionChanged = true;
      anyChanged = true;
      const stepLinkNum = extractLinkNumber(text);
      const linkNum = stepLinkNum || verLinkNum;
      const prefix = linkNum ? `${linkNum}号` : '这款';
      const replacementText = resolvePersonaFallback(
        persona,
        step.stage,
        domain,
        prefix,
        linkNum,
      );
      return {
        ...step,
        item: {
          ...step.item,
          text: replacementText,
        },
      };
    });

    return versionChanged ? { ...version, steps: nextSteps } : version;
  });

  return anyChanged ? next : versions;
}

export function hasSimilarWarmup(warmups: WarmupTopicItem[], text: string): boolean {
  const norm = normalizeText(text);
  if (!norm) return false;
  return warmups.some((w) => normalizeText(w.text) === norm);
}

export function createWarmupFromQuestion(
  questionText: string,
  topics: string[] = [],
  categoryOverride?: string,
): WarmupTopicItem {
  const cleaned = questionText.replace(/\s+/g, ' ').trim();
  const category = (categoryOverride || topics[0] || '高频暖场').trim() || '高频暖场';
  return {
    id: generateId('warmup'),
    category,
    text: cleaned,
    enabled: true,
  };
}

export function buildTopicRecordFromComment(
  comment: CommentItem,
  matches: FaqMatchResult[],
): TopicRecord {
  const topMatch = matches[0];
  const topics = comment.topics.length
    ? comment.topics
    : classifyTopics(comment.text, topMatch?.faq.category);

  return {
    id: comment.id,
    date: formatDateKey(comment.timestamp),
    timestamp: comment.timestamp,
    roomId: comment.roomId,
    roomTitle: comment.roomTitle,
    author: comment.author,
    authorKey: comment.authorKey,
    userTags: comment.userTags?.length ? [...comment.userTags] : undefined,
    text: comment.text,
    isQuestion: comment.isWarmupAccount ? false : comment.isQuestion,
    isAnchor: comment.isAnchor,
    isSystem: comment.isSystem,
    ...(comment.isWarmupAccount
      ? { isWarmupAccount: true, messageKind: 'warmup_account' as const }
      : {}),
    topics,
    matchedFaqId: topMatch?.faq.id,
    matchedFaqQuestion: topMatch?.faq.question,
  };
}

export interface ContextHistoryLike {
  id: string;
  author: string;
  authorKey?: string;
  text: string;
  timestamp: number;
  filledText?: string;
  isSystem?: boolean;
  isAnchor?: boolean;
}

function normalizeAuthorText(author: string): string {
  return (author || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function isMaskedAuthor(author: string): boolean {
  return /[*＊]/.test(author || '');
}

export function extractUserContext(
  target: Pick<ContextHistoryLike, 'id' | 'author' | 'authorKey' | 'timestamp'> & {
    text?: string;
  },
  history: ContextHistoryLike[],
  maxTurns = 5,
  windowMs = 15 * 60_000,
): UserContextTurn[] {
  const author = normalizeAuthorText(target.author);
  const authorKey = (target.authorKey || '').trim();
  const targetNormText = normalizeText(target.text || '');
  if (
    (!authorKey && (!author || author === '观众' || author === '系统提示')) ||
    maxTurns <= 0
  ) {
    return [];
  }

  const sorted = history
    .filter((item) => {
      if (item.id === target.id) return false;
      if (item.isSystem || item.isAnchor) return false;
      const itemAuthorKey = (item.authorKey || '').trim();
      if (authorKey || itemAuthorKey) {
        if (!authorKey || !itemAuthorKey) return false;
        if (itemAuthorKey !== authorKey) return false;
      } else {
        const itemAuthor = normalizeAuthorText(item.author);
        if (!itemAuthor || itemAuthor !== author) return false;
        // Masked names such as "林*****" are not globally unique.
        // Without a stable authorKey, do not merge contexts across masked users.
        if (isMaskedAuthor(item.author) || isMaskedAuthor(target.author)) return false;
      }
      if (
        targetNormText &&
        normalizeText(item.text) === targetNormText &&
        Math.abs(target.timestamp - item.timestamp) <= 60_000
      ) {
        return false;
      }
      if (item.timestamp > target.timestamp) return false;
      return target.timestamp - item.timestamp <= windowMs;
    })
    .sort((a, b) => a.timestamp - b.timestamp);

  const deduped: UserContextTurn[] = [];
  for (const item of sorted) {
    const turn: UserContextTurn = {
      text: item.text,
      timestamp: item.timestamp,
      ...(item.filledText ? { reply: item.filledText } : {}),
    };
    const prev = deduped[deduped.length - 1];
    if (prev && normalizeText(prev.text) === normalizeText(turn.text)) {
      if (!prev.reply && turn.reply) {
        deduped[deduped.length - 1] = turn;
      }
      continue;
    }
    deduped.push(turn);
  }

  return deduped.slice(-maxTurns);
}

export function summarizePauseSamples(samples: StreamPauseSample[]): StreamPauseSummary {
  const valid = samples.filter(
    (s) => s.trigger !== 'manual-pulse' && typeof s.pausedDurationSec === 'number' && s.pausedDurationSec >= 15,
  );
  if (valid.length === 0) {
    return {
      sampleCount: 0,
      minTimeoutSec: 0,
      avgTimeoutSec: 0,
      recommendedPulseMinutes: 4,
    };
  }

  const durations = valid.map((s) => s.pausedDurationSec);
  const minTimeoutSec = Math.min(...durations);
  const avgTimeoutSec = Math.round(durations.reduce((sum, n) => sum + n, 0) / durations.length);
  const latestTimeoutSec = valid[0]?.pausedDurationSec;
  const recommendedPulseMinutes = Math.max(1, Math.min(30, Math.floor((minTimeoutSec * 0.75) / 60)));

  return {
    sampleCount: valid.length,
    minTimeoutSec,
    avgTimeoutSec,
    latestTimeoutSec,
    recommendedPulseMinutes,
  };
}

const SUBSTANTIVE_QUESTION_RE =
  /(快递|物流|发货|何时|几天|多久|什么时候|顺丰|德邦|地址|修改|退换|售后|保修|质保|发票|开票|备注|颜色|尺寸|多大|多高|多长|多宽|材质|岩板|马鞍皮|不锈钢|电镀|价格|多少钱|差价|破损|承重|掉色|勾丝|地板|镜子|安装|打孔|优惠|赠品|能|可以|吗|呢)/i;

const FILLER_PREFIX_OR_SUFFIX_RE =
  /(主播|亲爱的|亲|宝宝|老师|麻烦|请问|一下|已经|刚刚|刚|我|这边的|这边|了|啦|哦|呀|啊|呢|吧|哈|嘛|一单|两单|单|号|链接|谢谢|感谢|[\d\s，。！？,.!?:;"'“”‘’()（）【】[\]~～])/gi;

export function countMeaningfulChars(text: string): number {
  return normalizeText(text).length;
}

export function countMeaningfulWords(text: string): number {
  const cleaned = (text || '').trim();
  if (!cleaned) return 0;

  try {
    const Seg = (
      Intl as unknown as {
        Segmenter?: new (
          locale: string,
          opts: { granularity: 'word' },
        ) => { segment: (input: string) => Iterable<{ isWordLike?: boolean }> };
      }
    ).Segmenter;
    if (typeof Seg === 'function') {
      const seg = new Seg('zh-CN', { granularity: 'word' });
      let count = 0;
      for (const item of seg.segment(cleaned)) {
        if (item.isWordLike) count += 1;
      }
      return count;
    }
  } catch {
    // fallback below
  }

  const norm = normalizeText(cleaned);
  return norm ? Math.max(1, norm.length) : 0;
}

export function matchBlockRule(text: string, rule: BlockRule): boolean {
  const rawPattern = (rule.pattern || '').trim();
  if (!rawPattern) return false;
  const normText = normalizeText(text);
  if (!normText) return false;

  if (rule.mode === 'exact') {
    return normText === normalizeText(rawPattern);
  }

  if (rule.mode === 'broad') {
    const normPattern = normalizeText(rawPattern);
    return Boolean(normPattern) && normText.includes(normPattern);
  }

  // 'core' mode
  if (rawPattern.includes('+')) {
    const tokens = rawPattern
      .split('+')
      .map((t) => normalizeText(t))
      .filter(Boolean);
    return tokens.length > 0 && tokens.every((tok) => normText.includes(tok));
  }

  const normPattern = normalizeText(rawPattern);
  if (!normPattern || !normText.includes(normPattern)) return false;

  if (SUBSTANTIVE_QUESTION_RE.test(text)) {
    return false;
  }

  const stripped = normText
    .replace(new RegExp(normPattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '')
    .replace(FILLER_PREFIX_OR_SUFFIX_RE, '')
    .trim();

  return stripped.length <= 2;
}

export interface EvaluateCommentFilterOptions {
  hasUserContext?: boolean;
  autoDraftMode?: AutoDraftMode;
  warmupTexts?: string[];
  recentSubmittedWarmupTexts?: string[];
}

export function evaluateCommentFilter(
  comment: Pick<CommentItem, 'author' | 'text' | 'isAnchor' | 'isSystem' | 'isQuestion'> & {
    userTags?: string[];
    isWarmupAccount?: boolean;
  },
  filterConfig: FilterConfig,
  options?: EvaluateCommentFilterOptions,
): CommentFilterVerdict {
  const charCount = countMeaningfulChars(comment.text);
  const wordCount = countMeaningfulWords(comment.text);

  if (filterConfig.hideSystem && comment.isSystem) {
    return {
      visibleInAdmin: false,
      eligibleForAutoAi: false,
      hiddenReason: '系统动态',
      charCount,
      wordCount,
    };
  }
  if (filterConfig.hideAnchor && comment.isAnchor) {
    return {
      visibleInAdmin: false,
      eligibleForAutoAi: false,
      hiddenReason: '主播消息',
      charCount,
      wordCount,
    };
  }
  const ignored = new Set((filterConfig.ignoredNicknames || []).map((n) => n.trim()).filter(Boolean));
  if (ignored.has((comment.author || '').trim())) {
    return {
      visibleInAdmin: false,
      eligibleForAutoAi: false,
      hiddenReason: '忽略昵称',
      charCount,
      wordCount,
    };
  }
  if (
    filterConfig.hideWarmupAccount !== false &&
    isWarmupAccountMessage(comment, {
      warmupNicknames: filterConfig.warmupAccountNicknames,
      warmupTexts: options?.warmupTexts,
      recentSubmittedWarmupTexts: options?.recentSubmittedWarmupTexts,
    })
  ) {
    return {
      visibleInAdmin: false,
      eligibleForAutoAi: false,
      hiddenReason: '暖场自发账号/话术',
      charCount,
      wordCount,
    };
  }

  const trimmed = (comment.text || '').trim();
  if (
    filterConfig.hideNumericOnly &&
    charCount <= 6 &&
    /^[0-9a-zA-Z\s.,!?~，。！？·\-_+*#@]+$/.test(trimmed)
  ) {
    return {
      visibleInAdmin: false,
      eligibleForAutoAi: false,
      hiddenReason: '纯数字/符号刷屏',
      charCount,
      wordCount,
    };
  }

  if (filterConfig.enableBlockRules) {
    for (const rule of filterConfig.blockRules || []) {
      if (!rule.enabled) continue;
      if (matchBlockRule(comment.text, rule)) {
        return {
          visibleInAdmin: false,
          eligibleForAutoAi: false,
          hiddenReason: `屏蔽(${rule.mode}): ${rule.pattern}`,
          charCount,
          wordCount,
        };
      }
    }
  }

  if ((filterConfig.minDisplayChars || 0) > 0 && charCount < filterConfig.minDisplayChars) {
    return {
      visibleInAdmin: false,
      eligibleForAutoAi: false,
      hiddenReason: `字数少于 ${filterConfig.minDisplayChars}`,
      charCount,
      wordCount,
    };
  }

  if ((filterConfig.minDisplayWords || 0) > 0 && wordCount < filterConfig.minDisplayWords) {
    return {
      visibleInAdmin: false,
      eligibleForAutoAi: false,
      hiddenReason: `词数少于 ${filterConfig.minDisplayWords}`,
      charCount,
      wordCount,
    };
  }

  if (filterConfig.questionOnly && !comment.isQuestion) {
    return {
      visibleInAdmin: false,
      eligibleForAutoAi: false,
      hiddenReason: '非提问消息',
      charCount,
      wordCount,
    };
  }

  const minAiChars = filterConfig.minAiDraftChars || 0;
  const minAiWords = filterConfig.minAiDraftWords || 0;
  const isTrivialAck = isTrivialAckComment(comment.text);
  const hasEngagementTag = Boolean(
    comment.userTags?.some((t) => AUTO_AI_BUYER_TAG_SET.has(String(t || '').trim())),
  );
  const hasContext = Boolean(options?.hasUserContext);
  const isAllBuyerMode = options?.autoDraftMode === 'all_buyer';
  const effectiveMinAiChars =
    (hasContext || hasEngagementTag) && minAiChars > 2 && minAiChars <= 3 ? 2 : minAiChars;
  const isAutoIntent =
    !isTrivialAck &&
    (Boolean(comment.isQuestion) || hasContext || hasEngagementTag || isAllBuyerMode);
  const eligibleForAutoAi =
    isAutoIntent &&
    (effectiveMinAiChars <= 0 || charCount >= effectiveMinAiChars) &&
    (minAiWords <= 0 || wordCount >= minAiWords);

  return {
    visibleInAdmin: true,
    eligibleForAutoAi,
    charCount,
    wordCount,
  };
}

export function matchStoreForRoom(
  stores: StoreProfile[],
  room: Pick<RoomStatus, 'roomId' | 'roomTitle' | 'url'>,
): { store: StoreProfile; matchedBy: 'roomId' | 'titleKeyword' | 'urlPattern' } | null {
  const roomId = (room.roomId || '').trim();
  const titleLower = (room.roomTitle || '').trim().toLowerCase();
  const urlLower = (room.url || '').trim().toLowerCase();

  if (roomId && roomId !== 'unknown') {
    for (const store of stores) {
      const ids = (store.matchRules?.roomIds || []).map((x) => x.trim()).filter(Boolean);
      if (ids.includes(roomId)) {
        return { store, matchedBy: 'roomId' };
      }
    }
  }

  if (titleLower) {
    for (const store of stores) {
      const kws = (store.matchRules?.titleKeywords || [])
        .map((x) => x.trim().toLowerCase())
        .filter(Boolean);
      if (kws.some((kw) => titleLower.includes(kw))) {
        return { store, matchedBy: 'titleKeyword' };
      }
    }
  }

  if (urlLower) {
    for (const store of stores) {
      const patterns = (store.matchRules?.urlPatterns || [])
        .map((x) => x.trim().toLowerCase())
        .filter(Boolean);
      if (patterns.some((p) => urlLower.includes(p))) {
        return { store, matchedBy: 'urlPattern' };
      }
    }
  }

  if (titleLower) {
    for (const store of stores) {
      const nameLower = (store.name || '').trim().toLowerCase();
      if (nameLower.length >= 2 && titleLower.includes(nameLower)) {
        return { store, matchedBy: 'titleKeyword' };
      }
    }
  }

  return null;
}
