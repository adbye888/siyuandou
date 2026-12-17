import { normalizeText } from './matcher.js';
import type { FaqItem, ProductItem } from './types.js';

export type KnowledgeHealthSeverity = 'conflict' | 'gap';

export interface KnowledgeHealthIssue {
  id: string;
  severity: KnowledgeHealthSeverity;
  category: 'install' | 'shipping' | 'material' | 'product_gap';
  title: string;
  detail: string;
  productId?: string;
  linkNo?: string;
  faqId?: string;
  missingFields?: string[];
}

export interface StoreKnowledgeHealthReport {
  conflictCount: number;
  gapCount: number;
  issues: KnowledgeHealthIssue[];
}

const INSTALL_INCLUDED_RE =
  /(?:包上门安装|免费上门安装|免费安装|师傅上门安装|送装一体|整装发货|收到就能用|免安装)/;
const INSTALL_EXCLUDED_RE = /(?:不包安装|需(?:要)?自己安装|按\s*SKU\s*和地区为准|自行组装)/;

const FREE_SHIP_INCLUDED_RE = /(?:全国大部分地区包邮|包邮到家|全国包邮|全场包邮|^包邮$)/;
const FREE_SHIP_EXCLUDED_RE = /(?:不包邮|运费自理|运费到付)/;

const POSITIVE_SOLID_WOOD_RE = /(?:全实木|纯实木)/;
const ENGINEERED_WOOD_RE = /(?:颗粒板|密度板|刨花板|人造板|贴皮)/;
const ENGINEERED_WOOD_NEGATION_RE =
  /(?:无|非|不(?:含|用|是|存在)|没有任何|告别|假一赔三|假一赔十|三倍赔偿)[^，。！？；;\n]{0,10}(?:颗粒板|密度板|刨花板|人造板|贴皮)/g;

function stripNegatedEngineeredWoodMentions(raw: string): string {
  return String(raw || '').replace(ENGINEERED_WOOD_NEGATION_RE, '');
}

const CORE_PRODUCT_FIELDS: Array<{ key: keyof ProductItem; label: string }> = [
  { key: 'dimensions', label: '尺寸规格' },
  { key: 'material', label: '材质工艺' },
  { key: 'colors', label: '可选颜色' },
  { key: 'installationInfo', label: '安装说明' },
  { key: 'freeShipping', label: '包邮政策' },
];

export function analyzeStoreKnowledgeHealth(
  products: ProductItem[] = [],
  faqs: FaqItem[] = [],
): StoreKnowledgeHealthReport {
  const issues: KnowledgeHealthIssue[] = [];
  const enabledProducts = (products || []).filter((p) => p.enabled !== false);
  const enabledFaqs = (faqs || []).filter((f) => f.enabled !== false);

  for (const prod of enabledProducts) {
    const missingFields: string[] = [];
    for (const f of CORE_PRODUCT_FIELDS) {
      const val = String(prod[f.key] ?? '').trim();
      const extraShipping =
        f.key === 'freeShipping' ? String(prod.shippingInfo ?? '').trim() : '';
      if (!val && !extraShipping) {
        missingFields.push(f.label);
      }
    }
    if (missingFields.length > 0) {
      const label = prod.linkNo || prod.name || '未命名商品';
      issues.push({
        id: `gap_${prod.id}`,
        severity: 'gap',
        category: 'product_gap',
        title: `${label} 缺少核心参数（${missingFields.length}项）`,
        detail: `未填写：${missingFields.join('、')}。建议补全后再由 AI 作答，避免口径模糊。`,
        productId: prod.id,
        linkNo: prod.linkNo,
        missingFields,
      });
    }
  }

  for (const prod of enabledProducts) {
    const prodInstallText = [prod.installationInfo, prod.specs, prod.sellingPoints]
      .filter(Boolean)
      .join(' ');
    const prodShipText = [prod.freeShipping, prod.shippingInfo].filter(Boolean).join(' ');
    const prodMaterialText = [prod.material, prod.sellingPoints].filter(Boolean).join(' ');
    const prodLabel = prod.linkNo || prod.name || '商品参数';

    const prodIncludesInstall =
      INSTALL_INCLUDED_RE.test(prodInstallText) && !INSTALL_EXCLUDED_RE.test(prodInstallText);
    const prodExcludesInstall =
      INSTALL_EXCLUDED_RE.test(prodInstallText) && !INSTALL_INCLUDED_RE.test(prodInstallText);

    const prodFreeShip =
      FREE_SHIP_INCLUDED_RE.test(prodShipText) && !FREE_SHIP_EXCLUDED_RE.test(prodShipText);
    const prodSolidWood = POSITIVE_SOLID_WOOD_RE.test(prodMaterialText);

    for (const faq of enabledFaqs) {
      const faqText = `${faq.question} ${faq.answer}`;
      const normProdInstall = normalizeText(prodInstallText);
      if (!normProdInstall && !normalizeText(prodShipText) && !normalizeText(prodMaterialText)) {
        continue;
      }

      if (prodIncludesInstall && INSTALL_EXCLUDED_RE.test(faq.answer)) {
        issues.push({
          id: `conflict_install_${prod.id}_${faq.id}`,
          severity: 'conflict',
          category: 'install',
          title: `安装口径冲突：${prodLabel} vs FAQ「${faq.question.slice(0, 18)}」`,
          detail: `${prodLabel} 写明包上门/整装，但 FAQ 回答“${faq.answer.slice(0, 42)}”，会导致 AI 与 FAQ 推荐自相矛盾。`,
          productId: prod.id,
          linkNo: prod.linkNo,
          faqId: faq.id,
        });
      } else if (prodExcludesInstall && INSTALL_INCLUDED_RE.test(faq.answer)) {
        issues.push({
          id: `conflict_install_${prod.id}_${faq.id}`,
          severity: 'conflict',
          category: 'install',
          title: `安装口径冲突：${prodLabel} vs FAQ「${faq.question.slice(0, 18)}」`,
          detail: `${prodLabel} 标注需自己安装，但 FAQ 回答“${faq.answer.slice(0, 42)}”，请统一两边口径。`,
          productId: prod.id,
          linkNo: prod.linkNo,
          faqId: faq.id,
        });
      }

      if (prodFreeShip && FREE_SHIP_EXCLUDED_RE.test(faq.answer)) {
        issues.push({
          id: `conflict_ship_${prod.id}_${faq.id}`,
          severity: 'conflict',
          category: 'shipping',
          title: `包邮口径冲突：${prodLabel} vs FAQ「${faq.question.slice(0, 18)}」`,
          detail: `${prodLabel} 标注包邮，但 FAQ 回答存在“不包邮/运费自理”，建议检查对应文案。`,
          productId: prod.id,
          linkNo: prod.linkNo,
          faqId: faq.id,
        });
      }

      if (prodSolidWood) {
        const cleanedFaqAns = stripNegatedEngineeredWoodMentions(faq.answer);
        if (ENGINEERED_WOOD_RE.test(cleanedFaqAns)) {
          issues.push({
            id: `conflict_material_${prod.id}_${faq.id}`,
            severity: 'conflict',
            category: 'material',
            title: `材质口径冲突：${prodLabel} vs FAQ「${faq.question.slice(0, 18)}」`,
            detail: `${prodLabel} 写明全实木，但 FAQ 正文中提及「${faqText.slice(0, 36)}」包含人造板材词，请确认是否误混他店话术。`,
            productId: prod.id,
            linkNo: prod.linkNo,
            faqId: faq.id,
          });
        }
      }
    }
  }

  return {
    conflictCount: issues.filter((i) => i.severity === 'conflict').length,
    gapCount: issues.filter((i) => i.severity === 'gap').length,
    issues,
  };
}
