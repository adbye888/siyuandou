import { describe, expect, it } from 'vitest';
import {
  computeSnapshotSignature,
  isEcmoElementVisible,
  parsePopcardFromLayoutText,
  type DouyinEcomSnapshot,
} from './douyin-ecom-observer.js';

describe('parsePopcardFromLayoutText', () => {
  it('parses title and price from multiline EcmoCardLayout text excluding 全部商品', () => {
    const text = '讲解中\n意式轻奢岩板实木衣帽架家用落地卧室\n¥299\n去抢购\n全部商品';
    expect(parsePopcardFromLayoutText(text)).toEqual({
      title: '意式轻奢岩板实木衣帽架家用落地卧室',
      priceYuan: 299,
      priceHeader: undefined,
    });
  });

  it('parses comma-formatted price and price header label', () => {
    const text = '全部商品\n12\n轻奢黑胡桃木落地衣帽架\n到手价 ¥1,280.50\n领券抢购';
    expect(parsePopcardFromLayoutText(text)).toEqual({
      title: '轻奢黑胡桃木落地衣帽架',
      priceYuan: 1280.5,
      priceHeader: '到手价',
    });
  });

  it('parses single-line popcard layout text', () => {
    const text = '全部商品 奶油风实木床头柜 ¥399 去抢购';
    expect(parsePopcardFromLayoutText(text)).toEqual({
      title: '奶油风实木床头柜',
      priceYuan: 399,
      priceHeader: undefined,
    });
  });

  it('returns null when layout only contains 全部商品 button or count', () => {
    expect(parsePopcardFromLayoutText('')).toBeNull();
    expect(parsePopcardFromLayoutText('全部商品')).toBeNull();
    expect(parsePopcardFromLayoutText('全部商品\n15')).toBeNull();
    expect(parsePopcardFromLayoutText('全部商品 99')).toBeNull();
  });

  it('returns null for short UI noise without price', () => {
    expect(parsePopcardFromLayoutText('去抢购\n讲解中')).toBeNull();
  });
});

describe('computeSnapshotSignature', () => {
  const makeSnap = (overrides: Partial<DouyinEcomSnapshot> = {}): DouyinEcomSnapshot => ({
    popcard: null,
    cartProducts: [
      {
        linkIndex: 1,
        productId: 'p1',
        title: '商品1',
        minPriceYuan: 99,
        isExplaining: false,
      },
      {
        linkIndex: 2,
        productId: 'p2',
        title: '商品2',
        minPriceYuan: 199,
        isExplaining: false,
      },
    ],
    explainingCartItem: null,
    cartCacheSize: 2,
    roomPath: '/123456',
    ...overrides,
  });

  it('changes signature when virtualized cart scrolls to different products of equal length', () => {
    const page1 = makeSnap();
    const page2 = makeSnap({
      cartProducts: [
        {
          linkIndex: 11,
          productId: 'p11',
          title: '商品11',
          minPriceYuan: 299,
          isExplaining: false,
        },
        {
          linkIndex: 12,
          productId: 'p12',
          title: '商品12',
          minPriceYuan: 399,
          isExplaining: false,
        },
      ],
    });
    expect(computeSnapshotSignature(page1)).not.toBe(computeSnapshotSignature(page2));
  });

  it('changes signature when cartCacheSize grows even with same visible window length', () => {
    const s1 = makeSnap({ cartCacheSize: 2 });
    const s2 = makeSnap({ cartCacheSize: 15 });
    expect(computeSnapshotSignature(s1)).not.toBe(computeSnapshotSignature(s2));
  });

  it('returns identical signature for identical snapshots', () => {
    expect(computeSnapshotSignature(makeSnap())).toBe(computeSnapshotSignature(makeSnap()));
  });
});

describe('isEcmoElementVisible', () => {
  it('returns false for hidden or zero-sized EcmoCardLayout elements and true when visible', () => {
    const prevHTMLElement = globalThis.HTMLElement;
    const prevWindow = globalThis.window;
    class FakeHTMLElement {
      constructor(
        public styleObj: { display: string; visibility: string; opacity: string },
        public rectObj: { width: number; height: number },
      ) {}
      getBoundingClientRect() {
        return this.rectObj;
      }
    }
    try {
      (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = FakeHTMLElement;
      (globalThis as unknown as { window: unknown }).window = {
        getComputedStyle: (el: FakeHTMLElement) => el.styleObj,
      };

      const hiddenByDisplay = new FakeHTMLElement(
        { display: 'none', visibility: 'visible', opacity: '1' },
        { width: 200, height: 100 },
      );
      const hiddenByOpacity = new FakeHTMLElement(
        { display: 'block', visibility: 'visible', opacity: '0' },
        { width: 200, height: 100 },
      );
      const zeroSized = new FakeHTMLElement(
        { display: 'block', visibility: 'visible', opacity: '1' },
        { width: 0, height: 100 },
      );
      const visible = new FakeHTMLElement(
        { display: 'block', visibility: 'visible', opacity: '1' },
        { width: 240, height: 120 },
      );

      expect(isEcmoElementVisible(hiddenByDisplay as unknown as Element)).toBe(false);
      expect(isEcmoElementVisible(hiddenByOpacity as unknown as Element)).toBe(false);
      expect(isEcmoElementVisible(zeroSized as unknown as Element)).toBe(false);
      expect(isEcmoElementVisible(visible as unknown as Element)).toBe(true);
      expect(isEcmoElementVisible(null)).toBe(false);
    } finally {
      (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = prevHTMLElement;
      (globalThis as unknown as { window: unknown }).window = prevWindow;
    }
  });
});
