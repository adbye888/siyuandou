import { describe, expect, it } from 'vitest';
import {
  buildBuyerJourneyVersions,
  createDefaultStateBundle,
  EXPLAINING_SOURCE_LABELS,
  extractExplainingLinkFromSpeech,
  fuseExplainingSignals,
  matchPopcardToProduct,
  parseChineseLinkNumber,
  type ExplainingDetectionResult,
  type LiveConsoleProductItem,
  type ProductItem,
} from '../index.js';

const NOW = 1_700_000_000_000;

function makeLiveProduct(
  overrides: Partial<LiveConsoleProductItem> & { linkIndex: number; title: string },
): LiveConsoleProductItem {
  return {
    linkNo: `${overrides.linkIndex}号链接`,
    productId: `pid_${overrides.linkIndex}`,
    thumbnailUrl: '',
    minPriceYuan: 1999,
    payOrderGmvYuan: 0,
    payOrderNum: 0,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeStoreProduct(
  overrides: Partial<ProductItem> & { linkNo: string; name: string },
): ProductItem {
  return {
    id: `sp_${overrides.linkNo}`,
    specs: '',
    priceInfo: '',
    shippingInfo: '',
    sellingPoints: '',
    enabled: true,
    ...overrides,
  };
}

describe('parseChineseLinkNumber', () => {
  it('parses Arabic digits 1..99 and Chinese numerals 一..三十+', () => {
    expect(parseChineseLinkNumber('1')).toBe(1);
    expect(parseChineseLinkNumber('12')).toBe(12);
    expect(parseChineseLinkNumber('99')).toBe(99);
    expect(parseChineseLinkNumber('3号')).toBe(3);
    expect(parseChineseLinkNumber('一')).toBe(1);
    expect(parseChineseLinkNumber('二号')).toBe(2);
    expect(parseChineseLinkNumber('两号')).toBe(2);
    expect(parseChineseLinkNumber('十')).toBe(10);
    expect(parseChineseLinkNumber('十一')).toBe(11);
    expect(parseChineseLinkNumber('十九')).toBe(19);
    expect(parseChineseLinkNumber('二十')).toBe(20);
    expect(parseChineseLinkNumber('二十一')).toBe(21);
    expect(parseChineseLinkNumber('三十')).toBe(30);
  });

  it('rejects 0, >99, and invalid inputs', () => {
    expect(parseChineseLinkNumber('0')).toBeNull();
    expect(parseChineseLinkNumber('100')).toBeNull();
    expect(parseChineseLinkNumber('-1')).toBeNull();
    expect(parseChineseLinkNumber('零')).toBeNull();
    expect(parseChineseLinkNumber('两十')).toBeNull();
    expect(parseChineseLinkNumber('百')).toBeNull();
    expect(parseChineseLinkNumber('')).toBeNull();
  });
});

describe('matchPopcardToProduct', () => {
  const liveProducts: LiveConsoleProductItem[] = [
    makeLiveProduct({
      linkIndex: 1,
      productId: '371001',
      promotionId: 'promo_1',
      title: '胡桃木实木餐边柜一体高柜带洞洞板黑金岩板',
      minPriceYuan: 2668,
    }),
    makeLiveProduct({
      linkIndex: 2,
      productId: '371002',
      promotionId: 'promo_2',
      title: '实木餐边柜餐桌一体岩板可伸缩客厅储物柜',
      minPriceYuan: 3580,
    }),
  ];

  const storeProducts: ProductItem[] = [
    makeStoreProduct({
      linkNo: '1号链接',
      name: '胡桃木实木餐边柜一体高柜带洞洞板黑金岩板',
      douyinProductId: '371001',
      priceInfo: '直播间到手价 ¥2668起',
    }),
    makeStoreProduct({
      linkNo: '2号链接',
      name: '实木餐边柜餐桌一体岩板可伸缩',
      douyinProductId: '371002',
      priceInfo: '直播间到手价 ¥3580',
    }),
    makeStoreProduct({
      linkNo: '5号链接',
      name: '轻奢实木换鞋凳带储物抽屉',
      douyinProductId: '371005',
      priceInfo: '¥899',
    }),
  ];

  it('returns null when popcard has no identifying fields', () => {
    expect(matchPopcardToProduct({}, liveProducts, storeProducts, NOW)).toBeNull();
    expect(matchPopcardToProduct({ priceYuan: 2668 }, liveProducts, storeProducts, NOW)).toBeNull();
  });

  it('matches explicit linkIndex with confidence 0.98 and enriches missing metadata', () => {
    const res = matchPopcardToProduct({ linkIndex: 1 }, liveProducts, storeProducts, NOW);
    expect(res).toMatchObject({
      linkIndex: 1,
      linkNo: '1号链接',
      productId: '371001',
      title: '胡桃木实木餐边柜一体高柜带洞洞板黑金岩板',
      priceYuan: 2668,
      source: 'yellow_cart_card',
      sourceLabel: EXPLAINING_SOURCE_LABELS.yellow_cart_card,
      confidence: 0.98,
      matchedBy: 'cart_index',
      detectedAt: NOW,
    });
  });

  it('matches exact productId / promotionId against liveProducts (0.96)', () => {
    const res = matchPopcardToProduct(
      { promotionId: 'promo_2', title: '弹卡标题' },
      liveProducts,
      storeProducts,
      NOW,
    );
    expect(res).toMatchObject({
      linkIndex: 2,
      linkNo: '2号链接',
      confidence: 0.96,
      matchedBy: 'live_product_id',
    });
  });

  it('matches exact douyinProductId against storeProducts (0.95)', () => {
    const res = matchPopcardToProduct(
      { productId: '371005', title: '弹卡换鞋凳' },
      liveProducts,
      storeProducts,
      NOW,
    );
    expect(res).toMatchObject({
      linkIndex: 5,
      linkNo: '5号链接',
      productId: '371005',
      confidence: 0.95,
      matchedBy: 'store_product_id',
    });
  });

  it('disambiguates similar 振林家具 titles using fuzzy title + price matching', () => {
    const res1 = matchPopcardToProduct(
      { title: '官方旗舰店胡桃木实木餐边柜一体高柜包邮', priceYuan: 2668 },
      [],
      storeProducts,
      NOW,
    );
    expect(res1?.linkIndex).toBe(1);
    expect(res1?.matchedBy).toBe('title_price');
    expect(res1?.confidence).toBeGreaterThanOrEqual(0.75);
    expect(res1?.confidence).toBeLessThanOrEqual(0.9);

    const res2 = matchPopcardToProduct(
      { title: '实木餐边柜餐桌一体岩板直播间大促价', priceYuan: 3580 },
      [],
      storeProducts,
      NOW,
    );
    expect(res2?.linkIndex).toBe(2);
    expect(res2?.matchedBy).toBe('title_price');
  });

  it('falls back to popcard_title_only (0.75) when no link number matches', () => {
    const res = matchPopcardToProduct(
      { title: '新品法式复古斗柜全实木', priceYuan: 4299 },
      liveProducts,
      storeProducts,
      NOW,
    );
    expect(res).toMatchObject({
      title: '新品法式复古斗柜全实木',
      priceYuan: 4299,
      source: 'yellow_cart_card',
      confidence: 0.75,
      matchedBy: 'popcard_title_only',
    });
    expect(res?.linkIndex).toBeUndefined();
  });
});

describe('extractExplainingLinkFromSpeech', () => {
  const liveProducts: LiveConsoleProductItem[] = [
    makeLiveProduct({
      linkIndex: 1,
      productId: 'p1',
      title: '胡桃木实木餐边柜一体高柜',
      minPriceYuan: 2668,
    }),
    makeLiveProduct({
      linkIndex: 3,
      productId: 'p3',
      title: '轻奢极简带镜落地衣帽架',
      minPriceYuan: 1380,
    }),
    makeLiveProduct({
      linkIndex: 4,
      productId: 'p4',
      title: '实木餐边柜餐桌一体岩板可伸缩',
      minPriceYuan: 3580,
    }),
  ];

  const storeProducts: ProductItem[] = [
    makeStoreProduct({
      linkNo: '6号链接',
      name: '胡桃木简约电视柜客厅边柜',
      productType: '电视柜',
      priceInfo: '¥2180',
    }),
    makeStoreProduct({
      linkNo: '7号链接',
      name: '软包皮艺实木换鞋凳',
      productType: '换鞋凳',
      priceInfo: '¥780',
    }),
  ];

  it('detects explicit explaining verbs with Arabic or Chinese numerals', () => {
    const r1 = extractExplainingLinkFromSpeech(
      '现在给大家讲四号链接',
      storeProducts,
      liveProducts,
      'audio_asr',
      NOW,
    );
    expect(r1).toMatchObject({
      linkIndex: 4,
      linkNo: '4号链接',
      source: 'audio_asr',
      sourceLabel: '音频识别',
      confidence: 0.84,
      matchedBy: 'speech_explain_link',
    });

    const r2 = extractExplainingLinkFromSpeech(
      '镜头前这款是3号链接',
      storeProducts,
      liveProducts,
      'audio_asr',
      NOW,
    );
    expect(r2).toMatchObject({
      linkIndex: 3,
      linkNo: '3号链接',
      confidence: 0.84,
      matchedBy: 'speech_explain_link',
    });
  });

  it('detects anchor spec broadcasts in inverted order', () => {
    const r1 = extractExplainingLinkFromSpeech(
      '3号链接长60 80CM高178CM',
      storeProducts,
      liveProducts,
      'anchor_chat',
      NOW,
    );
    expect(r1).toMatchObject({
      linkIndex: 3,
      linkNo: '3号链接',
      source: 'anchor_chat',
      sourceLabel: '主播公屏',
      confidence: 0.76,
      matchedBy: 'speech_explain_link',
    });

    const r2 = extractExplainingLinkFromSpeech(
      '1号链接长60 80M高182CM',
      storeProducts,
      liveProducts,
      'audio_asr',
      NOW,
    );
    expect(r2).toMatchObject({
      linkIndex: 1,
      confidence: 0.8,
      matchedBy: 'speech_explain_link',
    });
  });

  it('filters multi-link promo noise (3+ distinct link numbers in one sentence)', () => {
    const noise = extractExplainingLinkFromSpeech(
      '今天拍1 2 4号都免费升级到3号',
      storeProducts,
      liveProducts,
      'audio_asr',
      NOW,
    );
    expect(noise).toBeNull();
  });

  it('detects generic single link mention and keyword+price fallback', () => {
    const single = extractExplainingLinkFromSpeech(
      '三号链接质感很棒',
      storeProducts,
      liveProducts,
      'anchor_chat',
      NOW,
    );
    expect(single).toMatchObject({
      linkIndex: 3,
      confidence: 0.64,
      matchedBy: 'speech_link_mention',
    });

    const kw = extractExplainingLinkFromSpeech(
      '看下这款餐桌一体可以伸缩的',
      storeProducts,
      liveProducts,
      'audio_asr',
      NOW,
    );
    expect(kw).toMatchObject({
      linkIndex: 4,
      confidence: 0.66,
      matchedBy: 'speech_product_match',
    });

    const shoeBench = extractExplainingLinkFromSpeech(
      '进门这个换鞋凳七百八十块能带走',
      storeProducts,
      liveProducts,
      'audio_asr',
      NOW,
    );
    expect(shoeBench).toMatchObject({
      linkIndex: 7,
      matchedBy: 'speech_product_match',
    });

    const priceOnly = extractExplainingLinkFromSpeech(
      '今天两千一百八 2180元直接带走',
      storeProducts,
      liveProducts,
      'audio_asr',
      NOW,
    );
    expect(priceOnly).toMatchObject({
      linkIndex: 6,
      matchedBy: 'speech_product_match',
    });
  });
});

describe('fuseExplainingSignals', () => {
  const sig = (
    partial: Partial<ExplainingDetectionResult> & { source: ExplainingDetectionResult['source'] },
  ): ExplainingDetectionResult => ({
    sourceLabel: EXPLAINING_SOURCE_LABELS[partial.source],
    confidence: 0.9,
    detectedAt: NOW,
    ...partial,
  });

  it('prefers freshest liveControl over older yellowCartCard', () => {
    const fused = fuseExplainingSignals({
      liveControl: sig({
        source: 'live_control',
        linkIndex: 2,
        linkNo: '2号链接',
        title: '2号餐边柜',
        detectedAt: NOW - 2_000,
      }),
      yellowCartCard: sig({
        source: 'yellow_cart_card',
        linkIndex: 1,
        linkNo: '1号链接',
        title: '1号餐边柜',
        detectedAt: NOW - 5_000,
      }),
      now: NOW,
    });
    expect(fused?.source).toBe('live_control');
    expect(fused?.linkIndex).toBe(2);
  });

  it('allows high-confidence audioAsr (>15s newer) to override stale visual link', () => {
    const fused = fuseExplainingSignals({
      liveControl: sig({
        source: 'live_control',
        linkIndex: 1,
        linkNo: '1号链接',
        detectedAt: NOW - 30_000,
      }),
      audioAsr: sig({
        source: 'audio_asr',
        linkIndex: 4,
        linkNo: '4号链接',
        confidence: 0.84,
        detectedAt: NOW - 5_000,
      }),
      now: NOW,
    });
    expect(fused?.source).toBe('audio_asr');
    expect(fused?.linkIndex).toBe(4);
  });

  it('fills missing linkIndex on yellowCartCard popcard using fresh audioAsr', () => {
    const fused = fuseExplainingSignals({
      yellowCartCard: sig({
        source: 'yellow_cart_card',
        title: '胡桃木餐边柜新品',
        priceYuan: 2668,
        confidence: 0.75,
        matchedBy: 'popcard_title_only',
        detectedAt: NOW - 5_000,
      }),
      audioAsr: sig({
        source: 'audio_asr',
        linkIndex: 3,
        linkNo: '3号链接',
        confidence: 0.84,
        detectedAt: NOW - 3_000,
      }),
      now: NOW,
    });
    expect(fused?.linkIndex).toBe(3);
    expect(fused?.linkNo).toBe('3号链接');
    expect(fused?.title).toBe('胡桃木餐边柜新品');
    expect(fused?.priceYuan).toBe(2668);
    expect(fused?.source).toBe('audio_asr');
  });

  it('ignores expired signals past their TTL', () => {
    const fused = fuseExplainingSignals({
      liveControl: sig({
        source: 'live_control',
        linkIndex: 1,
        detectedAt: NOW - 650_000, // > 10 min TTL
      }),
      yellowCartCard: sig({
        source: 'yellow_cart_card',
        linkIndex: 2,
        detectedAt: NOW - 200_000, // > 3 min TTL
      }),
      audioAsr: sig({
        source: 'audio_asr',
        linkIndex: 3,
        confidence: 0.84,
        detectedAt: NOW - 100_000, // > 90s TTL
      }),
      anchorChat: sig({
        source: 'anchor_chat',
        linkIndex: 5,
        linkNo: '5号链接',
        confidence: 0.78,
        detectedAt: NOW - 10_000, // fresh
      }),
      now: NOW,
    });
    expect(fused?.source).toBe('anchor_chat');
    expect(fused?.linkIndex).toBe(5);
  });
});

describe('buildBuyerJourneyVersions explaining focus', () => {
  it('focuses V1-V3 on preferredLinkNo by default while V4-V6 rotate other hot links', () => {
    const state = createDefaultStateBundle();
    const products = [
      { ...state.products[0], id: 'p1', linkNo: '2号链接', name: '轻奢衣帽架', enabled: true },
      { ...state.products[0], id: 'p2', linkNo: '3号链接', name: '岩板斗柜款', enabled: true },
    ];
    const versions = buildBuyerJourneyVersions(
      state.warmups,
      state.faqs,
      products,
      [],
      '',
      '2号链接',
      6,
    );
    expect(versions).toHaveLength(6);
    expect(versions.slice(0, 3).map((v) => v.targetLinkNo)).toEqual(['2号', '2号', '2号']);
    expect(versions.slice(3).map((v) => v.targetLinkNo)).toEqual(['3号', '3号', '3号']);

    const allFocused = buildBuyerJourneyVersions(
      state.warmups,
      state.faqs,
      products,
      [],
      '',
      '2号链接',
      6,
      { focusPreferredLink: true },
    );
    expect(allFocused.every((v) => v.targetLinkNo === '2号')).toBe(true);
  });

  it('uses preferredProductTitle cleanly when preferredLinkNo is empty', () => {
    const state = createDefaultStateBundle();
    const versions = buildBuyerJourneyVersions(
      state.warmups,
      state.faqs,
      state.products,
      [],
      '',
      '',
      6,
      { preferredProductTitle: '胡桃木餐边柜一体高柜' },
    );
    expect(versions).toHaveLength(6);
    expect(versions[0].targetLinkNo).toBeUndefined();
    expect(versions[0].targetProductName).toBe('胡桃木餐边柜一体高柜');
    expect(versions[0].title).toContain('这款');
  });
});
