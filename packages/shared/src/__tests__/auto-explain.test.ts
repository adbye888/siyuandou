import { describe, expect, it } from 'vitest';
import {
  buildVisionVerifyMessages,
  DEFAULT_AUTO_EXPLAIN_CONFIG,
  detectExplainRequestFromComment,
  frameSignatureDiff,
  frameSignatureSimilarity,
  normalizeAutoExplainConfig,
  parseVisionVerifyResponse,
  rankVisualRefsLocally,
  type ProductVisualRef,
} from '../index.js';

describe('auto-explain request detection & visual matching', () => {
  it('detects single and multi-link genuine buyer explain requests and blocks small accounts/anchors/negations', () => {
    const shelf = [1, 2, 3, 4, 5, 16];

    const m3 = detectExplainRequestFromComment(
      { author: '冰*****', text: '讲一下 3 号', userTags: ['潜在新客'] },
      shelf,
    );
    expect(m3?.primaryLinkIndex).toBe(3);
    expect(m3?.followUpLinkIndices).toEqual([]);

    const mCn = detectExplainRequestFromComment(
      { author: '杨*****', text: '看看三号细节', userTags: ['求讲解'] },
      shelf,
    );
    expect(mCn?.primaryLinkIndex).toBe(3);

    const mMulti = detectExplainRequestFromComment(
      { author: 'liu 姐', text: '1，4号', userTags: ['潜在新客'] },
      shelf,
    );
    expect(mMulti?.primaryLinkIndex).toBe(1);
    expect(mMulti?.followUpLinkIndices).toEqual([4]);

    const mMulti2 = detectExplainRequestFromComment(
      { author: '客*****', text: '把1号和4号都看看', userTags: [] },
      shelf,
    );
    expect(mMulti2?.primaryLinkIndex).toBe(1);
    expect(mMulti2?.followUpLinkIndices).toEqual([4]);

    expect(
      detectExplainRequestFromComment(
        { author: '芷萱家具', text: '讲一下3号', isWarmupAccount: true },
        shelf,
      ),
    ).toBeNull();

    expect(
      detectExplainRequestFromComment(
        { author: '主播我', text: '看看3号', isAnchor: true },
        shelf,
      ),
    ).toBeNull();
    expect(
      detectExplainRequestFromComment(
        { author: '系统', text: '讲一下3号', isSystem: true },
        shelf,
      ),
    ).toBeNull();

    expect(detectExplainRequestFromComment({ author: '买*****', text: '别讲3号了' }, shelf)).toBeNull();
    expect(detectExplainRequestFromComment({ author: '买*****', text: '刚拍了3号' }, shelf)).toBeNull();
    expect(detectExplainRequestFromComment({ author: '买*****', text: '福袋 3号看看' }, shelf)).toBeNull();
    expect(detectExplainRequestFromComment({ author: '买*****', text: '看看99号' }, shelf)).toBeNull();
  });

  it('ranks historical live screenshots locally with zero-token fast match when confirmed sample matches strongly', () => {
    const baseSig1 = Array.from({ length: 24 }, (_, i) => 40 + (i % 6) * 28);
    const baseSig4 = Array.from({ length: 24 }, (_, i) => 190 - (i % 6) * 26);
    const queryLike1 = baseSig1.map((v, i) => v + (i % 2 === 0 ? 3 : -2));

    expect(frameSignatureDiff(baseSig1, queryLike1)).toBeLessThan(5);
    expect(frameSignatureDiff(baseSig1, baseSig4)).toBeGreaterThan(40);
    expect(frameSignatureSimilarity(baseSig1, queryLike1)).toBeGreaterThan(0.95);

    const refs: ProductVisualRef[] = [
      {
        id: 'r1',
        storeKey: 's1',
        linkIndex: 1,
        linkNo: '1号链接',
        dataUrl: 'data:image/jpeg;base64,a',
        signature: baseSig1,
        source: 'confirmed',
        createdAt: 1000,
      },
      {
        id: 'r4',
        storeKey: 's1',
        linkIndex: 4,
        linkNo: '4号链接',
        dataUrl: 'data:image/jpeg;base64,b',
        signature: baseSig4,
        source: 'confirmed',
        createdAt: 1000,
      },
    ];

    const matched = rankVisualRefsLocally(queryLike1, refs, {
      threshold: 0.9,
      margin: 0.07,
    });
    expect(matched.topLinkIndex).toBe(1);
    expect(matched.confidentFastMatch).toBe(true);
    expect(matched.margin).toBeGreaterThanOrEqual(0.07);
  });

  it('builds multimodal vision verification messages and safely parses JSON response', () => {
    const msgs = buildVisionVerifyMessages({
      currentFrameDataUrl: 'data:image/jpeg;base64,FRAME',
      referenceCollageDataUrl: 'data:image/jpeg;base64,COLLAGE',
      targetLinkIndex: 1,
      pendingLinkIndices: [4],
      products: [
        {
          linkIndex: 1,
          linkNo: '1号链接',
          productId: 'pid1',
          promotionId: 'pr1',
          title: '实木带镜衣帽架',
          thumbnailUrl: 'https://example.com/1.jpg',
          minPriceYuan: 1046,
          maxPriceYuan: 1046,
          priceText: '到手价',
          payOrderGmvYuan: 0,
          payOrderNum: 0,
          isExplaining: true,
          updatedAt: Date.now(),
        },
      ],
      refCountByLink: { 1: 2 },
    });
    expect(Array.isArray(msgs[1].content)).toBe(true);
    const parts = msgs[1].content as Array<{ type: string }>;
    expect(parts.filter((p) => p.type === 'image_url')).toHaveLength(2);

    const parsed = parseVisionVerifyResponse(
      '```json\n{"detectedLinkIndex":1,"confidence":0.88,"ambiguous":false,"matchesTarget":true,"topCandidates":[{"linkIndex":1,"score":0.88,"reason":"双层托盘与确认实拍一致"}],"summary":"确认是1号"}\n```',
    );
    expect(parsed.ok).toBe(true);
    expect(parsed.detectedLinkIndex).toBe(1);
    expect(parsed.confidence).toBe(0.88);
    expect(parsed.ambiguous).toBe(false);

    const bad = parseVisionVerifyResponse('not json at all');
    expect(bad.ok).toBe(false);
    expect(bad.ambiguous).toBe(true);

    // Occluded frame (smartphone price sheet / foam board blocking camera)
    const occluded = parseVisionVerifyResponse(
      JSON.stringify({
        hasFullProduct: false,
        isOccluded: true,
        occlusionReason: '主播手持手机展示价格明细遮挡镜头',
        detectedLinkIndex: 3,
        confidence: 0.85,
        ambiguous: false,
        summary: '遮挡',
      }),
    );
    expect(occluded.ok).toBe(true);
    expect(occluded.isOccluded).toBe(true);
    expect(occluded.hasFullProduct).toBe(false);
    expect(occluded.detectedLinkIndex).toBeNull();
    expect(occluded.confidence).toBe(0);
    expect(occluded.topCandidates).toEqual([]);
    expect(occluded.occlusionReason).toContain('手机');

    const cfg = normalizeAutoExplainConfig({ holdSeconds: 9999, countdownSeconds: 1 });
    expect(cfg.holdSeconds).toBe(600);
    expect(cfg.countdownSeconds).toBe(2);
    expect(DEFAULT_AUTO_EXPLAIN_CONFIG.enabled).toBe(false);
    expect(DEFAULT_AUTO_EXPLAIN_CONFIG.actionMode).toBe('countdown_5s');
    expect(DEFAULT_AUTO_EXPLAIN_CONFIG.holdSeconds).toBe(60);
    expect(DEFAULT_AUTO_EXPLAIN_CONFIG.sceneChangeThreshold).toBe(38);
    expect(DEFAULT_AUTO_EXPLAIN_CONFIG.suppressScenePopupDuringTask).toBe(false);
    expect(DEFAULT_AUTO_EXPLAIN_CONFIG.waitForCameraReturn).toBe(true);
  });
});
