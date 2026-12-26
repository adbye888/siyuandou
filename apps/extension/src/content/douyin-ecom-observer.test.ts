import { describe, expect, it } from 'vitest';
import { parsePopcardFromLayoutText } from './douyin-ecom-observer.js';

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
