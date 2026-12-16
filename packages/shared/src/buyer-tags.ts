import type { BuyerTagMeta } from './types.js';

/**
 * 抖音小店 / 巨量百应直播中控台常见买家与互动标签定义。
 * 优先级（priority）用于排序展示与提示词加权，数值越高越靠前。
 */
export const CONSOLE_BUYER_TAGS: readonly BuyerTagMeta[] = [
  {
    label: '待支付',
    category: 'conversion',
    tone: 'amber',
    priority: 100,
    aiHint: '已下单未付款，重点打消顾虑、强调品质售后与锁单优惠，引导尽快完成支付',
  },
  {
    label: '已加购',
    category: 'conversion',
    tone: 'orange',
    priority: 95,
    aiHint: '已加入购物车，重点临门一脚转化、提醒库存与直播间福利',
  },
  {
    label: '求补货',
    category: 'intent',
    tone: 'rose',
    priority: 92,
    aiHint: '明确缺货/求补货需求，优先安抚并引导关注或告知补货/替代链接',
  },
  {
    label: '求讲解',
    category: 'intent',
    tone: 'blue',
    priority: 90,
    aiHint: '希望看细节或听讲解，先快速答核心卖点并同步提示主播安排讲解',
  },
  {
    label: '问询',
    category: 'intent',
    tone: 'blue',
    priority: 88,
    aiHint: '明确咨询商品信息，给出清晰准确的规格/材质/发货答复',
  },
  {
    label: '已购买',
    category: 'conversion',
    tone: 'emerald',
    priority: 85,
    aiHint: '已下单老/新买家，重点感谢支持、安抚发货/售后/安装预期，增强信任感',
  },
  {
    label: '近期购买',
    category: 'customer',
    tone: 'teal',
    priority: 82,
    aiHint: '近期复购或追问客户，保持熟客亲切感，注重搭配与售后保障',
  },
  {
    label: '资深老客',
    category: 'customer',
    tone: 'purple',
    priority: 80,
    aiHint: '高信任老客户，表达感谢与老客专属重视，突出升级款/品质细节',
  },
  {
    label: '回流老客',
    category: 'customer',
    tone: 'indigo',
    priority: 78,
    aiHint: '回流老客，欢迎回归并突出当下新款与活动福利',
  },
  {
    label: '潜在新客',
    category: 'customer',
    tone: 'sky',
    priority: 75,
    aiHint: '高潜新客，重点建立品牌信任（黑标旗舰/实木品质/运费险与售后保障）',
  },
] as const;

export const KNOWN_BUYER_TAG_LABELS: readonly string[] = CONSOLE_BUYER_TAGS.map((t) => t.label);

const TAG_META_BY_LABEL = new Map<string, BuyerTagMeta>(
  CONSOLE_BUYER_TAGS.map((item) => [item.label, item]),
);

const EXCLUDED_STAFF_TAG_SET = new Set([
  '主播',
  '本店主播',
  '店铺主播',
  '官方主播',
  '主播账号',
  '自动回复',
  '自动发评',
  '智能回复',
  '智能客服',
  '客服',
  '房管',
  '管理员',
  '场控',
  '主播助理',
  '官方',
  '本店',
  '商家',
  '店铺',
]);

const QUESTION_INTENT_TAGS = new Set(['求补货', '求讲解', '问询']);

export const HIGH_INTENT_BUYER_TAGS: readonly string[] = [
  '待支付',
  '已加购',
  '求补货',
  '求讲解',
  '问询',
  '近期购买',
  '资深老客',
  '回流老客',
];

const HIGH_INTENT_TAG_SET = new Set(HIGH_INTENT_BUYER_TAGS);

export function hasHighIntentTag(tags?: string[]): boolean {
  if (!tags?.length) return false;
  return tags.some((tag) => HIGH_INTENT_TAG_SET.has(cleanTagLabel(tag)));
}

function cleanTagLabel(raw: string): string {
  return String(raw || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, '')
    .trim();
}

export function getBuyerTagMeta(tag: string): BuyerTagMeta {
  const clean = cleanTagLabel(tag);
  return (
    TAG_META_BY_LABEL.get(clean) || {
      label: clean || String(tag || '').trim(),
      category: 'other',
      tone: 'slate',
      priority: 10,
      aiHint: '',
    }
  );
}

export function normalizeBuyerTags(rawTags: string[]): string[] {
  const known: string[] = [];
  const unknown: string[] = [];
  const seen = new Set<string>();

  for (const raw of rawTags) {
    const clean = cleanTagLabel(raw);
    if (!clean || seen.has(clean)) continue;
    if (EXCLUDED_STAFF_TAG_SET.has(clean)) continue;
    if (/^\d+$/.test(clean) || /^LV\d+$/i.test(clean)) continue;
    if (clean.length < 2 || clean.length > 12) continue;

    seen.add(clean);
    if (TAG_META_BY_LABEL.has(clean)) {
      known.push(clean);
    } else {
      unknown.push(clean);
    }
  }

  known.sort((a, b) => getBuyerTagMeta(b).priority - getBuyerTagMeta(a).priority);
  return [...known, ...unknown];
}

export function hasQuestionIntentTag(tags?: string[]): boolean {
  if (!tags?.length) return false;
  return tags.some((tag) => QUESTION_INTENT_TAGS.has(cleanTagLabel(tag)));
}

export function formatBuyerTagsForPrompt(tags?: string[]): string {
  const normalized = normalizeBuyerTags(tags || []);
  if (normalized.length === 0) return '';
  return normalized
    .map((label) => {
      const meta = getBuyerTagMeta(label);
      return meta.aiHint ? `${label}（${meta.aiHint}）` : label;
    })
    .join('；');
}
