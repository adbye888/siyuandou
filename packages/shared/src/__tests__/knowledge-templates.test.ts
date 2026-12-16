import { describe, expect, it } from 'vitest';
import {
  buildBlankProductLinkTemplate,
  duplicateProductForNextLink,
  formatProductAsTemplateText,
  getProductMissingRecommendedFields,
  KNOWLEDGE_DOC_TEMPLATES,
  parseProductLinkTemplates,
  suggestNextLinkNo,
} from '../knowledge-templates.js';
import { formatProductCatalog } from '../llm.js';
import type { ProductItem } from '../types.js';

describe('knowledge and product link templates', () => {
  it('parses single and multi-link pasted template blocks into structured products', () => {
    const raw = [
      '链接号：1号链接',
      '产品名称：实木轻奢矮柜',
      '产品品类：矮柜',
      '尺寸规格：1.2米/1.4米×深40cm×高85cm',
      '材质工艺：实木框+1.2cm黑金岩板',
      '可选颜色：奶油白/胡桃色',
      '发货快递：德邦大件',
      '发货地：广东佛山仓',
      '是否包邮：全国大部分包邮，偏远按页补运费',
      '是否包安装：整装免安装',
      '---',
      '链接号：2号链接',
      '产品名称：高款餐边柜',
      '尺寸规格：1.6米×深40cm×高1.75米',
      '材质工艺：实木+黑金岩板+电力滑轨+洞洞板',
      '可选颜色：白色/原木色',
      '发货快递：大件专运',
      '发货地：广东佛山仓',
      '是否包邮：大部分地区包邮',
      '是否包安装：包送货上门及安装',
    ].join('\n');

    const parsed = parseProductLinkTemplates(raw);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].linkNo).toBe('1号链接');
    expect(parsed[0].productType).toBe('矮柜');
    expect(parsed[0].freeShipping).toContain('包邮');
    expect(parsed[0].installationInfo).toContain('免安装');
    expect(parsed[1].linkNo).toBe('2号链接');
    expect(parsed[1].installationInfo).toContain('包送货上门');
  });

  it('ignores placeholder hint lines when blank template is pasted untouched', () => {
    const blank = buildBlankProductLinkTemplate('3号链接');
    const parsed = parseProductLinkTemplates(blank);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].linkNo).toBe('3号链接');
    expect(parsed[0].material).toBe('');
    expect(parsed[0].freeShipping).toBe('');
  });

  it('duplicates a product to the next link number and detects missing fields', () => {
    const existing: ProductItem[] = [
      {
        id: 'p1',
        linkNo: '1号链接',
        name: '轻奢矮柜',
        productType: '矮柜',
        material: '实木+岩板',
        dimensions: '1.2米',
        colors: '奶油白',
        courier: '德邦',
        shipFrom: '广东佛山',
        freeShipping: '全国大部分包邮',
        installationInfo: '整装免安装',
        specs: '1.2米',
        priceInfo: '以详情页为准',
        shippingInfo: '',
        sellingPoints: '',
        enabled: true,
      },
      {
        id: 'p2',
        linkNo: '2号链接',
        name: '高款餐边柜',
        specs: '',
        priceInfo: '',
        shippingInfo: '',
        sellingPoints: '',
        enabled: true,
      },
    ];

    expect(suggestNextLinkNo(existing)).toBe('3号链接');
    const dup = duplicateProductForNextLink(existing[0], existing);
    expect(dup.linkNo).toBe('3号链接');
    expect(dup.courier).toBe('德邦');
    expect(dup.freeShipping).toBe('全国大部分包邮');

    expect(getProductMissingRecommendedFields(existing[0])).toEqual([]);
    expect(getProductMissingRecommendedFields(existing[1])).toEqual([
      '尺寸',
      '材质',
      '颜色',
      '快递',
      '发货地',
      '是否包邮',
      '是否包安装',
    ]);

    const catalogText = formatProductCatalog([existing[0]]);
    expect(catalogText).toContain('产品品类：矮柜');
    expect(catalogText).toContain('是否包邮：全国大部分包邮');
    expect(catalogText).toContain('是否包安装：整装免安装');

    expect(formatProductAsTemplateText(existing[0])).toContain('是否包安装：整装免安装');
    expect(KNOWLEDGE_DOC_TEMPLATES.length).toBeGreaterThanOrEqual(4);
  });
});
