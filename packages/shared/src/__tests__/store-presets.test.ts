import { describe, expect, it } from 'vitest';
import {
  applyBuiltinStorePresetToState,
  applyStoreToState,
  BUILTIN_STORE_PRESETS,
  createDefaultStateBundle,
  createStoreProfile,
  DEFAULT_SYSTEM_PROMPT,
  DEFAULT_WARMUP_SYSTEM_PROMPT,
  getBuiltinStorePreset,
} from '../index.js';

describe('store presets separation and Jingjie solid-wood redesign', () => {
  it('keeps default prompts store-neutral without electroplated/saddle-leather mixup', () => {
    expect(DEFAULT_SYSTEM_PROMPT).not.toContain('马鞍皮');
    expect(DEFAULT_SYSTEM_PROMPT).not.toContain('真空电镀');
    expect(DEFAULT_WARMUP_SYSTEM_PROMPT).not.toContain('马鞍皮');
    expect(DEFAULT_WARMUP_SYSTEM_PROMPT).not.toContain('真空电镀');
  });

  it('keeps Jingjie strictly solid-wood and Jiaoshe strictly stainless electroplate/saddle-leather', () => {
    const jingjie = getBuiltinStorePreset('jingjie_solid_wood_rack');
    const jiaoshe = getBuiltinStorePreset('jiaoshe_luxury_metal_rack');
    const zhenlin = getBuiltinStorePreset('zhenlin_sideboard');
    expect(BUILTIN_STORE_PRESETS).toHaveLength(3);
    expect(jingjie).toBeTruthy();
    expect(jiaoshe).toBeTruthy();
    expect(zhenlin).toBeTruthy();

    const jingjieText = JSON.stringify(jingjie);
    expect(jingjieText).not.toContain('马鞍皮');
    expect(jingjieText).not.toContain('真空电镀');
    expect(jingjieText).not.toContain('岩板底座');
    expect(jingjieText).toContain('全实木');
    expect(jingjieText).toContain('水性漆');
    expect(jingjieText).toContain('防爆');
    expect(jingjieText).toContain('3号链接');
    expect(jingjieText).toContain('4号链接');

    const jiaosheText = JSON.stringify(jiaoshe);
    expect(jiaosheText).toContain('不锈钢');
    expect(jiaosheText).toContain('真空电镀');
    expect(jiaosheText).toContain('马鞍皮');
    expect(jiaosheText).toContain('岩板');
  });

  it('applies a preset only to the active store without mutating sibling stores', () => {
    const base = createDefaultStateBundle();
    const jingjieStore = createStoreProfile({
      id: 'store_jj',
      name: '敬杰家具旗舰店',
      cloneFrom: base,
    });
    const otherStore = createStoreProfile({
      id: 'store_other',
      name: '其他店铺',
      cloneFrom: base,
    });
    const multi = applyStoreToState(
      { ...base, stores: [otherStore, jingjieStore], activeStoreId: 'store_other' },
      'store_jj',
    );
    const updated = applyBuiltinStorePresetToState(multi, 'jingjie_solid_wood_rack');
    const savedJj = updated.stores.find((s) => s.id === 'store_jj')!;
    const untouchedOther = updated.stores.find((s) => s.id === 'store_other')!;

    expect(JSON.stringify(savedJj.products)).toContain('全实木');
    expect(JSON.stringify(savedJj.faqs)).not.toContain('马鞍皮');
    expect(savedJj.llmOverride.systemPrompt).toContain('敬杰家具旗舰店');
    expect(untouchedOther.products[0].name).toBe(otherStore.products[0].name);
  });
});
