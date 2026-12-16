import type { ProductItem } from './types.js';

export interface RecommendedKnowledgeFieldGuide {
  key: string;
  label: string;
  example: string;
  tip: string;
}

export interface KnowledgeDocTemplate {
  id: string;
  name: string;
  category: string;
  title: string;
  tags: string[];
  description: string;
  content: string;
}

export const LINK_NO_OPTIONS = [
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
];

export const PRODUCT_TYPE_OPTIONS = [
  '实木餐边柜',
  '轻奢衣帽架',
  '实木矮柜/边柜',
  '斗柜/玄关柜',
  '衣帽间/储物架',
  '定制家具',
];

export const COURIER_OPTIONS = [
  '德邦大件物流（送货上门）',
  '顺丰速运',
  '大件专线物流（送货上门）',
  '安能/中通快运',
  '按订单页承运物流为准',
];

export const FREE_SHIPPING_OPTIONS = [
  '全国大部分地区包邮（新疆/西藏/内蒙等偏远按页补运费）',
  '全国包邮',
  '按地区运费模板核算（以下单结算页为准）',
  '不包邮（运费以订单页为准）',
];

export const INSTALLATION_OPTIONS = [
  '整装发货免安装',
  '包送货入户 + 师傅免费安装',
  '附带安装视频与工具，简易自行组装',
  '部分地区支持付费/赠送上门安装（以SKU为准）',
];

export const KNOWLEDGE_CATEGORY_OPTIONS = [
  '商品链接口径',
  '快递与包邮',
  '安装与售后',
  '尺寸与配色',
  '活动与赠品',
  '答疑流程',
  '品牌工艺',
];

export const FAQ_CATEGORY_OPTIONS = [
  '材质工艺',
  '尺寸规格',
  '价格优惠',
  '物流发货',
  '安装使用',
  '售后保障',
  '风格搭配',
  '看货展示',
  '其他咨询',
];

export const WARMUP_CATEGORY_OPTIONS = [
  '材质实测',
  '尺寸规格',
  '价格优惠',
  '物流发货',
  '安装使用',
  '风格配色',
  '售后保障',
  '价值展示',
  '暖场引导',
];

export const RECOMMENDED_LINK_KNOWLEDGE_FIELDS: RecommendedKnowledgeFieldGuide[] = [
  {
    key: 'linkNo',
    label: '链接号',
    example: '1号链接 / 2号链接 / 3号链接',
    tip: '观众最常直接问“几号链接”，建议每个小黄车链接单独一条',
  },
  {
    key: 'name',
    label: '产品名称与品类',
    example: '实木餐边柜（带黑金岩板）/ 轻奢衣帽架 / 矮柜',
    tip: '写清产品叫法与别名（如餐边柜/矮柜），避免 AI 认错链接',
  },
  {
    key: 'dimensions',
    label: '尺寸规格',
    example: '长度1.0/1.2/1.4/1.6米 × 深40cm × 高1.75米',
    tip: '写明各 SKU 对应尺寸、高度、深度或长衣净高',
  },
  {
    key: 'material',
    label: '材质工艺',
    example: '实木柜体 + 1.2cm加厚黑金岩板 + 电力滑轨 + 洞洞板',
    tip: '写明主体材质、台面厚度、五金滑轨与核心工艺卖点',
  },
  {
    key: 'colors',
    label: '可选颜色',
    example: '胡桃色 / 原木色 / 奶油白 / 中古风',
    tip: '方便买家问“有白色吗/耐脏吗”时精准答复并引导配图',
  },
  {
    key: 'courier',
    label: '发货快递',
    example: '顺丰 / 德邦 / 大件物流送货上门',
    tip: '写明发什么快递或物流方式，有无指定快递说明',
  },
  {
    key: 'shipFrom',
    label: '发货地与时效',
    example: '广东佛山仓现货直发，48小时内发货',
    tip: '买家常问“哪里发货/几天到/现货吗”，填好能直接回答',
  },
  {
    key: 'freeShipping',
    label: '是否包邮',
    example: '全国大部分地区包邮，新疆/西藏/内蒙等偏远地区按下单页补运费',
    tip: '明确哪些地区包邮、哪些地区不包邮或需加运费',
  },
  {
    key: 'installationInfo',
    label: '是否包安装',
    example: '整装发货免安装 / 部分地区包送货入户+师傅免费安装（以SKU为准）',
    tip: '高客单大件家具转化关键，务必写清免装还是包安装或有偿安装',
  },
  {
    key: 'priceInfo',
    label: '价格活动与售后',
    example: '券后价以小黄车为准；今天拍1/2/4号升级1.2cm岩板；破损免费补发',
    tip: '写明当天活动规则、赠品与破损售后政策，防止 AI 乱报底价',
  },
];

export const KNOWLEDGE_DOC_TEMPLATES: KnowledgeDocTemplate[] = [
  {
    id: 'multi-link-matrix',
    name: '1/2/3号链接商品总览模板',
    category: '商品链接口径',
    title: '1号/2号/3号链接产品与参数速查表',
    tags: ['1号链接', '2号链接', '3号链接', '尺寸', '材质', '颜色', '包邮', '安装'],
    description: '一次性写清小黄车 1/2/3 号链接各自是什么产品、尺寸、材质、颜色、快递、发货地、是否包邮及是否包安装',
    content: [
      '【1号链接】产品：（如 实木轻奢矮柜）｜尺寸：（如 长1.2/1.4/1.6米×深40cm×高85cm）｜材质：（如 实木框架+加厚岩板）｜颜色：（如 胡桃色/原木色/奶油白）｜发货快递：（如 德邦大件）｜发货地：（如 广东佛山仓，48小时内发出）｜是否包邮：（如 大部分地区包邮，偏远按页补差）｜是否包安装：（如 整装发货免安装/包上楼安装）｜价格活动：（如 以小黄车券后为准）。',
      '【2号链接】产品：（如 高柜实木餐边柜）｜尺寸：（如 长1.0/1.2/1.4/1.6米×深40cm×高1.75米，带洞洞板）｜材质：（如 实木+1.2cm黑金岩板+电力滑轨+灯带）｜颜色：（如 胡桃色/奶油白/原木色）｜发货快递：（如 大件物流送货上门）｜发货地：（如 广东佛山仓）｜是否包邮：（如 大部分地区包邮，内蒙/新疆等按页核算）｜是否包安装：（如 需安装/包安装以SKU服务为准）｜价格活动：（如 拍下享当天活动升级）。',
      '【3号链接】产品：（如 旗舰高配款餐边柜/衣帽架）｜尺寸：（如 80/100/120/140cm可选）｜材质：（如 升级1.2cm黑金岩板+电力滑轨/304不锈钢）｜颜色：（如 香槟金/枪灰/奶油白）｜发货快递：（如 顺丰/德邦）｜发货地：（如 现货仓直发）｜是否包邮：（如 全国包邮不含偏远）｜是否包安装：（如 附详细视频/包安装服务）｜价格活动：（如 拍指定链接可享升级福利，具体看小黄车）。',
    ].join('\n'),
  },
  {
    id: 'shipping-policy',
    name: '快递物流与包邮口径模板',
    category: '快递与包邮',
    title: '发货地、快递承运与是否包邮规则',
    tags: ['快递', '发货地', '包邮', '偏远地区', '时效', '顺丰', '德邦'],
    description: '统一快递公司、发货仓库、发货时效及新疆/西藏/内蒙等偏远运费规则',
    content:
      '发货地：广东佛山仓（现货款 48 小时内发出，定制/预售款以链接时效为准）。承运快递/物流：小件默认顺丰/中通，大件家具发德邦/安能/大件专线物流并支持送货上门。是否包邮：全国大部分地区包邮；新疆、西藏、青海、内蒙及港澳台等偏远地区运费以下单结算页显示和客服核实为准，请勿私自口头免运费。',
  },
  {
    id: 'installation-aftersales',
    name: '是否包安装与售后质保模板',
    category: '安装与售后',
    title: '安装说明、验货签收与破损售后政策',
    tags: ['包安装', '安装', '上楼', '破损', '售后', '质保'],
    description: '明确整装免安装/包安装范围、电梯上楼规则与运输破损补发承诺',
    content:
      '是否包安装：整装发货款式收到拆箱即用；需组装大件款式提供图文/视频教程及在线指导，部分规格支持付费或赠送上门安装服务（以下单页 SKU 勾选为准）。上楼服务：带电梯小区按物流标准配送，无电梯/步梯搬楼费以详情页说明为准。售后保障：大件运输万一出现磕碰破损，签收后拍照发给客服，均免费补发配件或换新处理。',
  },
  {
    id: 'color-size-guide',
    name: '颜色搭配与尺寸选型模板',
    category: '尺寸与配色',
    title: '全屋配色建议与尺寸预留参考',
    tags: ['颜色', '白色', '胡桃色', '尺寸', '1.2米', '1.4米', '1.6米', '空间'],
    description: '解答奶油白/原木色/胡桃色搭配及不同户型长度选择建议',
    content:
      '可选颜色及搭配建议：奶油白适合现代简约/法式/已入住浅色系装修，耐脏易打理；原木色适合日式/清新原木风；胡桃色/黑金岩板适合轻奢/中古风装修。尺寸选型建议：小户型或紧凑墙面可选 1.0米/1.2米，常规餐厅客厅推荐 1.4米/1.6米；下单前建议先量好墙面净宽和预留插座位置。',
  },
];

export function buildBlankProductLinkTemplate(linkNo = '1号链接'): string {
  return [
    `链接号：${linkNo}`,
    '产品名称：',
    '产品品类：（如 餐边柜 / 矮柜 / 衣帽架）',
    '尺寸规格：（如 长1.0/1.2/1.4/1.6米 × 深40cm × 高1.75米）',
    '材质工艺：（如 实木框架 + 1.2cm黑金岩板 + 电力滑轨）',
    '可选颜色：（如 奶油白 / 胡桃色 / 原木色）',
    '发货快递：（如 顺丰 / 德邦 / 大件物流送货上门）',
    '发货地：（如 广东佛山仓现货直发）',
    '发货时效：（如 48小时内发出）',
    '是否包邮：（如 全国大部分地区包邮，偏远按页补差）',
    '是否包安装：（如 整装免安装 / 包送货上门+安装）',
    '承重稳固：（如 稳固承重说明）',
    '价格参考：（如 活动价/券后价以小黄车为准）',
    '售后质保：（如 破损免费补发，质保说明）',
    '核心卖点：（如 带灯带、洞洞板、防倾倒等）',
    '物流补充：（如 送货上楼/偏远运费说明）',
  ].join('\n');
}

export function formatProductAsTemplateText(product: ProductItem): string {
  return [
    `链接号：${product.linkNo || '未设链接'}`,
    `产品名称：${product.name || ''}`,
    `产品品类：${product.productType || ''}`,
    `尺寸规格：${product.dimensions || product.specs || ''}`,
    `材质工艺：${product.material || ''}`,
    `可选颜色：${product.colors || ''}`,
    `发货快递：${product.courier || ''}`,
    `发货地：${product.shipFrom || ''}`,
    `发货时效：${product.shipTime || ''}`,
    `是否包邮：${product.freeShipping || ''}`,
    `是否包安装：${product.installationInfo || ''}`,
    `承重稳固：${product.weightCapacity || ''}`,
    `价格参考：${product.priceInfo || ''}`,
    `售后质保：${product.afterSales || ''}`,
    `核心卖点：${product.sellingPoints || ''}`,
    `物流补充：${product.shippingInfo || ''}`,
  ].join('\n');
}

function cleanTemplateValue(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^[（(](?:如|示例)[:：\s][\s\S]*[)）]$/.test(trimmed)) return '';
  return trimmed;
}

const TEMPLATE_LABEL_MAP: Array<[RegExp, keyof Omit<ProductItem, 'id' | 'enabled'>]> = [
  [/^(?:链接号|链接编号|链接)$/, 'linkNo'],
  [/^(?:产品名称|商品名称|产品名|名称|产品)$/, 'name'],
  [/^(?:产品品类|商品品类|品类|类目|类型)$/, 'productType'],
  [/^(?:尺寸规格|尺寸高度|尺寸|规格尺寸)$/, 'dimensions'],
  [/^(?:材质工艺|材质|面料材质)$/, 'material'],
  [/^(?:可选颜色|可选配色|颜色|配色)$/, 'colors'],
  [/^(?:发货快递|快递物流|快递|承运快递)$/, 'courier'],
  [/^(?:发货地|哪里发货|发货仓|仓库)$/, 'shipFrom'],
  [/^(?:发货时效|时效|发货时间)$/, 'shipTime'],
  [/^(?:是否包邮|包邮说明|包邮)$/, 'freeShipping'],
  [/^(?:是否包安装|包安装|安装说明|安装)$/, 'installationInfo'],
  [/^(?:承重稳固|承重说明|承重)$/, 'weightCapacity'],
  [/^(?:价格参考|价格活动|价格|到手价)$/, 'priceInfo'],
  [/^(?:售后质保|售后保障|售后|质保)$/, 'afterSales'],
  [/^(?:核心卖点|卖点|优势)$/, 'sellingPoints'],
  [/^(?:物流补充|发货说明|物流说明)$/, 'shippingInfo'],
  [/^(?:综合规格|规格补充|规格)$/, 'specs'],
];

function emptyParsedDraft(): Omit<ProductItem, 'id' | 'enabled'> {
  return {
    linkNo: '',
    name: '',
    productType: '',
    material: '',
    dimensions: '',
    colors: '',
    weightCapacity: '',
    courier: '',
    shipFrom: '',
    shipTime: '',
    freeShipping: '',
    installationInfo: '',
    afterSales: '',
    specs: '',
    priceInfo: '',
    shippingInfo: '',
    sellingPoints: '',
  };
}

export function parseProductLinkTemplates(
  rawText: string,
): Array<Omit<ProductItem, 'id' | 'enabled'>> {
  const lines = String(rawText || '').split(/\r?\n/);
  const blocks: string[][] = [];
  let current: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^[-=—]{3,}$/.test(trimmed)) {
      if (current.length > 0) {
        blocks.push(current);
        current = [];
      }
      continue;
    }
    const isNewLinkStart =
      /^(?:链接号|链接编号|链接)\s*[:：]/.test(trimmed) &&
      current.some((prev) => /^(?:链接号|链接编号|链接)\s*[:：]/.test(prev));
    if (isNewLinkStart) {
      blocks.push(current);
      current = [trimmed];
      continue;
    }
    current.push(trimmed);
  }
  if (current.length > 0) blocks.push(current);

  const parsed: Array<Omit<ProductItem, 'id' | 'enabled'>> = [];
  for (const block of blocks) {
    const draft = emptyParsedDraft();
    let hasContent = false;
    for (const line of block) {
      const match = line.match(/^([^:：]{1,20})\s*[:：]\s*(.*)$/);
      if (!match) continue;
      const rawLabel = match[1].trim();
      const value = cleanTemplateValue(match[2] || '');
      if (!value) continue;
      for (const [pattern, field] of TEMPLATE_LABEL_MAP) {
        if (pattern.test(rawLabel)) {
          draft[field] = value;
          hasContent = true;
          break;
        }
      }
    }
    if (!hasContent) continue;
    if (!draft.name && draft.productType) draft.name = draft.productType;
    if (!draft.name && draft.linkNo) draft.name = `${draft.linkNo}商品`;
    if (!draft.linkNo) draft.linkNo = '主推链接';
    if (!draft.priceInfo) draft.priceInfo = '以小黄车实际到手价为准';
    if (!draft.specs && draft.dimensions) draft.specs = draft.dimensions;
    parsed.push(draft);
  }
  return parsed;
}

export function suggestNextLinkNo(existingProducts: ProductItem[]): string {
  let maxNum = 0;
  for (const product of existingProducts) {
    const match = String(product.linkNo || '').match(/(\d+)/);
    if (match) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  return `${maxNum + 1}号链接`;
}

export function duplicateProductForNextLink(
  source: ProductItem,
  existingProducts: ProductItem[],
): Omit<ProductItem, 'id' | 'enabled'> {
  const nextLinkNo = suggestNextLinkNo(existingProducts);
  const { id: _id, enabled: _enabled, ...rest } = source;
  const cleanName = (source.name || '').replace(/（待改参数）$/, '').trim();
  return {
    ...rest,
    linkNo: nextLinkNo,
    name: cleanName ? `${cleanName}（待改参数）` : `${nextLinkNo}商品`,
  };
}

export function getProductMissingRecommendedFields(product: ProductItem): string[] {
  const checks: Array<[boolean, string]> = [
    [Boolean((product.dimensions || product.specs || '').trim()), '尺寸'],
    [Boolean((product.material || '').trim()), '材质'],
    [Boolean((product.colors || '').trim()), '颜色'],
    [Boolean((product.courier || '').trim()), '快递'],
    [Boolean((product.shipFrom || '').trim()), '发货地'],
    [Boolean((product.freeShipping || '').trim()), '是否包邮'],
    [Boolean((product.installationInfo || '').trim()), '是否包安装'],
  ];
  return checks.filter(([ok]) => !ok).map(([, label]) => label);
}
