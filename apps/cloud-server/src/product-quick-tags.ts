export type ProductQuickTagFieldKey =
  | 'linkNo'
  | 'productType'
  | 'dimensions'
  | 'material'
  | 'colors'
  | 'courier'
  | 'freeShipping'
  | 'installationInfo'
  | 'shipFrom'
  | 'shipTime'
  | 'priceInfo'
  | 'afterSales'
  | 'sellingPoints'
  | 'shippingInfo';

export const PRODUCT_QUICK_TAG_FIELD_KEYS: ProductQuickTagFieldKey[] = [
  'linkNo',
  'productType',
  'dimensions',
  'material',
  'colors',
  'courier',
  'freeShipping',
  'installationInfo',
  'shipFrom',
  'shipTime',
  'priceInfo',
  'afterSales',
  'sellingPoints',
  'shippingInfo',
];

export type ProductFieldQuickTagsMap = Record<ProductQuickTagFieldKey, string[]>;

export interface StoredProductFieldQuickTags {
  tags: ProductFieldQuickTagsMap;
  updatedAt: number;
  updatedBy: string;
}

export const DEFAULT_PRODUCT_FIELD_QUICK_TAGS: ProductFieldQuickTagsMap = {
  linkNo: [
    '1号链接',
    '2号链接',
    '3号链接',
    '4号链接',
    '5号链接',
    '6号链接',
    '7号链接',
    '8号链接',
    '9号链接',
    '10号链接',
  ],
  productType: [
    '全实木落地衣帽架',
    '实木带防爆穿衣镜衣帽架',
    '实木餐边柜',
    '实木矮柜/边柜',
    '斗柜/玄关柜',
    '轻奢金属衣帽架',
    '衣帽间/储物架',
    '定制家具',
  ],
  dimensions: [
    '长100cm×深40cm×高170cm',
    '长120cm×深40cm×高180cm',
    '长100/120cm×深40cm×高170cm',
    '长1.0/1.2/1.4/1.6米×深40cm×高1.75米',
    '长80/100/120/140cm可选（具体以小黄车SKU为准）',
    '带镜款镜面约123×33cm，建议预留左右空间10cm',
  ],
  material: [
    '进口实木材质+环保水性漆',
    '全实木加粗加厚用料+母婴级环保水性漆',
    '进口白蜡木全实木+环保水性漆',
    '胡桃木全实木+环保水性漆',
    '实木框架+1.2cm黑金岩板+电力滑轨',
    '全实木+加宽加厚高清防爆穿衣镜',
    '不锈钢真空电镀+马鞍皮+岩板底座',
  ],
  colors: [
    '胡桃色 / 原木色 / 白色',
    '白蜡木原木色 / 胡桃色 / 奶油白',
    '胡桃色 / 奶油白 / 中古风',
    '香槟金 / 高级枪灰 / 奶油白',
    '多色可选（具体以小黄车SKU实拍为准）',
  ],
  courier: [
    '德邦大件物流（送货上门）',
    '顺丰速运',
    '大件专线物流（送货上门）',
    '京东大件物流（送货上门）',
    '安能/中通快运',
    '顺丰/德邦随机发（以订单页承运物流为准）',
    '按订单页承运物流为准',
  ],
  freeShipping: [
    '全国大部分地区包邮（新疆/西藏/内蒙等偏远按页补运费）',
    '全国包邮',
    '包邮送货上门（偏远地区运费以结算页为准）',
    '按地区运费模板核算（以下单结算页为准）',
    '不包邮（运费以订单页为准）',
  ],
  installationInfo: [
    '整装发货免安装',
    '包送货入户+师傅免费上门安装',
    '整装/简易安装按SKU区分（以小黄车标注为准）',
    '附带安装视频与工具，简易自行组装',
    '部分地区支持付费/赠送上门安装（乡镇楼梯房请核对地址）',
  ],
  shipFrom: [
    '广东佛山仓直发',
    '江西仓库直发',
    '河北仓库直发',
    '工厂源头仓直发',
    '广东佛山/江西多仓就近直发',
  ],
  shipTime: [
    '48小时内发货',
    '72小时内发货',
    '现货直发',
    '根据下单顺序排单发货',
    '预售款式出货后先发货',
    '支持先拍锁活动，装修中可联系客服备注延迟发货',
  ],
  priceInfo: [
    '券后价以小黄车SKU为准',
    '直播间专属福利价，拍下按小黄车实付为准',
    '拍下关注备注送双倍赠品（赠品另厂发出）',
    '支持保价活动，具体优惠见小黄车领券',
  ],
  afterSales: [
    '质保三年',
    '质保五年',
    '质保十年',
    '签收破损免费补发',
    '支持七天无理由+大件运费险，开箱验货破损免费补发',
    '签收后拍照反馈破损，免费补发配件或换新',
  ],
  sellingPoints: [
    '360°顺滑旋转高清防爆全身镜，照人不变形',
    '加粗加厚实木挂杆，长款羽绒服/大衣不拖地',
    '底部大容量抽屉+分层收纳，一架多用省空间',
    '静音万向轮带刹车，移动方便稳固不晃',
    '带LED感应灯带+触摸开关+洞洞板收纳',
  ],
  shippingInfo: [
    '快递物流送货上楼，送货送到家',
    '快递物流送货上楼',
    '送货送到家',
    '带电梯免费送货上楼，无电梯/步梯按物流标准',
    '大件物流送货上门，支持提前预约派送',
    '稳固加厚承重强，挂满冬装大衣不摇晃',
  ],
};

export function sanitizeQuickTagList(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of input) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().slice(0, 160);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 60) break;
  }
  return out;
}

export function isProductQuickTagFieldKey(key: string): key is ProductQuickTagFieldKey {
  return (PRODUCT_QUICK_TAG_FIELD_KEYS as string[]).includes(key);
}

export function createDefaultProductFieldQuickTags(): ProductFieldQuickTagsMap {
  const copy = {} as ProductFieldQuickTagsMap;
  for (const key of PRODUCT_QUICK_TAG_FIELD_KEYS) {
    copy[key] = [...DEFAULT_PRODUCT_FIELD_QUICK_TAGS[key]];
  }
  return copy;
}

export function normalizeProductFieldQuickTags(
  raw?: Partial<Record<string, unknown>>,
): ProductFieldQuickTagsMap {
  const normalized = createDefaultProductFieldQuickTags();
  if (!raw || typeof raw !== 'object') return normalized;
  for (const key of PRODUCT_QUICK_TAG_FIELD_KEYS) {
    if (Object.prototype.hasOwnProperty.call(raw, key) && Array.isArray(raw[key])) {
      normalized[key] = sanitizeQuickTagList(raw[key]);
    }
  }
  return normalized;
}
