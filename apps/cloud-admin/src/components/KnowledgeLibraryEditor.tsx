import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  analyzeStoreKnowledgeHealth,
  applyBuiltinStorePresetToState,
  applyBuiltinWarmupsOnlyToState,
  applyStoreToState,
  buildBlankProductLinkTemplate,
  buildBuyerJourneyVersions,
  BUILTIN_STORE_PRESETS,
  BUYER_JOURNEY_PERSONAS,
  BUYER_JOURNEY_STAGES,
  convertLiveProductToKnowledgeItem,
  detectStoreProductDomain,
  duplicateProductForNextLink,
  FAQ_CATEGORY_OPTIONS,
  formatProductAsTemplateText,
  generateId,
  getProductMissingRecommendedFields,
  isCrossDomainWarmupText,
  KNOWLEDGE_CATEGORY_OPTIONS,
  KNOWLEDGE_DOC_TEMPLATES,
  parseProductLinkTemplates,
  RECOMMENDED_LINK_KNOWLEDGE_FIELDS,
  sanitizeBuyerJourneyVersionsForStore,
  suggestNextLinkNo,
  WARMUP_CATEGORY_OPTIONS,
  type AssistantStateBundle,
  type BuiltinStorePresetKey,
  type BuyerJourneyPersonaKey,
  type BuyerJourneyStageKey,
  type BuyerJourneyStep,
  type BuyerJourneyVersion,
  type CloudOnlineOperator,
  type ConfigBundleImportMode,
  type ConfigBundleSectionKey,
  type FaqItem,
  type KnowledgeDocItem,
  type LiveProductAnalyticsItem,
  type ProductItem,
  type WarmupTopicItem,
} from '@douyin-assistant/shared';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Image as ImageIcon,
  PackageCheck,
  Plus,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Tag,
  Wand2,
} from 'lucide-react';
import { cloudAdminApi } from '../api';
import { ConfirmActionModal, type ConfirmActionRequest } from './ConfirmActionModal';
import {
  DEFAULT_PRODUCT_FIELD_QUICK_TAGS,
  DEFAULT_SHIPPING_INFO_VALUE,
  normalizeClientQuickTags,
  PRODUCT_QUICK_TAG_FIELD_MAP,
  type ProductFieldQuickTagsMap,
  type ProductQuickTagFieldKey,
} from '../productQuickTags';
import { QuickTagFieldInput } from './QuickTagFieldInput';
import { QuickTagManagerModal } from './QuickTagManagerModal';
import { LiveAutomationEditor } from './LiveAutomationEditor';

export type LibrarySubTab =
  | 'products'
  | 'knowledge'
  | 'faqs'
  | 'warmups'
  | 'journeys'
  | 'liveAutomation';

interface KnowledgeLibraryEditorProps {
  state: AssistantStateBundle;
  onChangeState: (next: AssistantStateBundle) => void;
  onCommitState?: (
    next: AssistantStateBundle,
    options?: {
      pushImmediately?: boolean;
      successMessage?: string;
      pushModeOverride?: ConfigBundleImportMode;
      pushSectionsOverride?: ConfigBundleSectionKey[];
      targetStoreId?: string;
      isDeletion?: boolean;
    },
  ) => Promise<boolean>;
  saving?: boolean;
  initialSubTab?: LibrarySubTab;
  initialSubTabNonce?: number;
  onlineOperators?: CloudOnlineOperator[];
  onOpenDailyDigest?: () => void;
  onNotify: (msg: string, err?: boolean) => void;
}

function createEmptyJourneySteps(): Array<{
  stage: BuyerJourneyStageKey;
  stageLabel: string;
  text: string;
}> {
  return BUYER_JOURNEY_STAGES.map((s) => ({
    stage: s.key,
    stageLabel: s.label.split(' · ')[0],
    text: '',
  }));
}

function getJourneyStageMeta(stage: BuyerJourneyStageKey) {
  return BUYER_JOURNEY_STAGES.find((s) => s.key === stage) || BUYER_JOURNEY_STAGES[0];
}

function getJourneyPersonaMeta(persona: BuyerJourneyPersonaKey) {
  return BUYER_JOURNEY_PERSONAS.find((p) => p.key === persona) || BUYER_JOURNEY_PERSONAS[0];
}

function emptyProductDraft(
  linkNo = '1号链接',
): Omit<ProductItem, 'id' | 'enabled'> {
  return {
    linkNo,
    name: '',
    douyinProductId: '',
    thumbnailUrl: '',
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
    shippingInfo: DEFAULT_SHIPPING_INFO_VALUE,
    sellingPoints: '',
  };
}

function normalizeLinkMatchKey(raw?: string): string {
  const txt = String(raw || '').trim();
  if (!txt) return '';
  const m = txt.match(/(\d+)/);
  return m ? `${Number(m[1])}号` : txt;
}

function inferProductDraftFromLiveItem(
  item: LiveProductAnalyticsItem,
): Omit<ProductItem, 'id' | 'enabled'> {
  const base = convertLiveProductToKnowledgeItem(item);
  const text = `${item.title || ''} ${item.sellingPointNote || ''}`;

  const inferredType =
    text.includes('穿衣镜') && text.includes('衣帽架')
      ? '实木带防爆穿衣镜衣帽架'
      : text.includes('衣帽架')
        ? '落地衣帽架'
        : text.includes('餐边柜')
          ? '实木餐边柜'
          : text.includes('矮柜')
            ? '矮柜'
            : text.includes('斗柜')
              ? '斗柜'
              : text.includes('鞋柜')
                ? '鞋柜'
                : text.includes('边柜')
                  ? '边柜'
                  : '';

  const materialHints = [
    '全实木',
    '白蜡木',
    '胡桃木',
    '黑金岩板',
    '真岩板',
    '岩板',
    '不锈钢',
    '真空电镀',
    '马鞍皮',
    '防爆镜',
  ].filter((k) => text.includes(k));
  if (materialHints.length === 0 && text.includes('实木')) {
    materialHints.push('实木材质');
  }

  const colorHints = [
    '胡桃色',
    '原木色',
    '奶油白',
    '白色',
    '香槟金',
    '高级枪灰',
    '枪灰',
    '中古风',
    '黑色',
  ].filter((k) => text.includes(k));

  const dimMatches =
    text.match(/(?:\d+(?:\.\d+)?\s*(?:米|m|cm|厘米|公分)(?:\s*[×*x]\s*\d+(?:\.\d+)?\s*(?:米|m|cm|厘米|公分)){0,2})/gi) ||
    [];

  const sellingHints = [
    '360°旋转穿衣镜',
    '旋转全身镜',
    '穿衣镜',
    '高清防爆镜',
    '抽屉收纳',
    '洞洞板',
    '电力滑轨',
    '灯带',
    '带滑轮',
    '免打孔',
  ].filter((k) => text.includes(k));

  const combinedSelling = [
    item.sellingPointNote?.trim(),
    sellingHints.length > 0 ? sellingHints.join('、') : '',
  ]
    .filter(Boolean)
    .join(' | ');

  return {
    linkNo: base.linkNo,
    name: base.name,
    douyinProductId: item.productId || base.douyinProductId || '',
    thumbnailUrl: item.thumbnailUrl || base.thumbnailUrl || '',
    productType: inferredType,
    material: materialHints.join(' + '),
    dimensions: [...new Set(dimMatches.map((d) => d.trim()))].slice(0, 4).join(' / '),
    colors: colorHints.join(' / '),
    weightCapacity: '',
    courier: '',
    shipFrom: '',
    shipTime: '',
    freeShipping: text.includes('运费险')
      ? '支持运费险（具体包邮范围以订单页为准）'
      : '',
    installationInfo: text.includes('免安装') || text.includes('整装') ? '整装免安装（按SKU为准）' : '',
    afterSales: text.includes('运费险') ? '含大件运费险' : '',
    specs: base.specs,
    priceInfo: base.priceInfo,
    shippingInfo: base.shippingInfo || DEFAULT_SHIPPING_INFO_VALUE,
    sellingPoints: combinedSelling || base.sellingPoints,
  };
}

function formatYuanCompact(val?: number): string {
  const num = Number(val) || 0;
  if (num >= 10_000) return `¥${(num / 10_000).toFixed(2)}万`;
  return `¥${num.toFixed(2).replace(/\.00$/, '')}`;
}

async function copyTextWithFallback(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export function KnowledgeLibraryEditor({
  state,
  onChangeState,
  onCommitState,
  saving = false,
  initialSubTab,
  initialSubTabNonce,
  onlineOperators = [],
  onOpenDailyDigest,
  onNotify,
}: KnowledgeLibraryEditorProps) {
  const [subTab, setSubTab] = useState<LibrarySubTab>(initialSubTab || 'products');

  useEffect(() => {
    if (initialSubTab) {
      setSubTab(initialSubTab);
    }
  }, [initialSubTab, initialSubTabNonce]);
  const [newProd, setNewProd] = useState<Omit<ProductItem, 'id' | 'enabled'>>(() =>
    emptyProductDraft(suggestNextLinkNo(state.products)),
  );
  const [editingProd, setEditingProd] = useState<ProductItem | null>(null);
  const [showImportPanel, setShowImportPanel] = useState(false);
  const [templatePasteText, setTemplatePasteText] = useState('');

  // Live Console Synced Products Bridge
  const [liveProducts, setLiveProducts] = useState<LiveProductAnalyticsItem[]>([]);
  const [liveSyncDate, setLiveSyncDate] = useState('');
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveSearch, setLiveSearch] = useState('');
  const [liveSort, setLiveSort] = useState<'index' | 'mentions' | 'gmv'>('index');
  const [liveFilter, setLiveFilter] = useState<'all' | 'missing_kb' | 'in_kb' | 'explaining'>('all');
  const [selectedLivePreview, setSelectedLivePreview] = useState<LiveProductAnalyticsItem | null>(null);
  const addFormRef = useRef<HTMLDivElement | null>(null);

  // Server-persisted Quick Tags for Product Link Fields
  const [quickTags, setQuickTags] = useState<ProductFieldQuickTagsMap>(
    DEFAULT_PRODUCT_FIELD_QUICK_TAGS,
  );
  const [quickTagsBusy, setQuickTagsBusy] = useState(false);
  const [tagManagerField, setTagManagerField] = useState<ProductQuickTagFieldKey | null>(null);
  const [healthExpanded, setHealthExpanded] = useState(false);
  const healthReport = useMemo(
    () => analyzeStoreKnowledgeHealth(state.products, state.faqs),
    [state.products, state.faqs],
  );

  // Knowledge Docs
  const [newDocCat, setNewDocCat] = useState(KNOWLEDGE_CATEGORY_OPTIONS[0]);
  const [newDocTitle, setNewDocTitle] = useState('');
  const [newDocTags, setNewDocTags] = useState('');
  const [newDocContent, setNewDocContent] = useState('');
  const [editingDoc, setEditingDoc] = useState<{
    id: string;
    category: string;
    title: string;
    tagsStr: string;
    content: string;
  } | null>(null);

  // FAQs
  const [newFaqCat, setNewFaqCat] = useState(FAQ_CATEGORY_OPTIONS[0]);
  const [newFaqQ, setNewFaqQ] = useState('');
  const [newFaqKw, setNewFaqKw] = useState('');
  const [newFaqA, setNewFaqA] = useState('');
  const [editingFaq, setEditingFaq] = useState<{
    id: string;
    category: string;
    question: string;
    keywordsStr: string;
    answer: string;
  } | null>(null);

  // Warmups
  const [newWarmupCat, setNewWarmupCat] = useState(WARMUP_CATEGORY_OPTIONS[0]);
  const [newWarmupText, setNewWarmupText] = useState('');
  const [editingWarmup, setEditingWarmup] = useState<WarmupTopicItem | null>(null);

  // Buyer Journey Scripts
  const [journeyTargetLinkNo, setJourneyTargetLinkNo] = useState('');
  const [journeyReplaceOnGen, setJourneyReplaceOnGen] = useState(false);
  const [journeyAiLoading, setJourneyAiLoading] = useState(false);
  const [showNewJourney, setShowNewJourney] = useState(false);
  const [newJourneyTitle, setNewJourneyTitle] = useState('');
  const [newJourneyPersona, setNewJourneyPersona] = useState<BuyerJourneyPersonaKey>('style');
  const [newJourneyLinkNo, setNewJourneyLinkNo] = useState('');
  const [newJourneySteps, setNewJourneySteps] = useState<
    Array<{ stage: BuyerJourneyStageKey; stageLabel: string; text: string }>
  >(() => createEmptyJourneySteps());
  const [editingJourney, setEditingJourney] = useState<{
    id: string;
    title: string;
    persona: BuyerJourneyPersonaKey;
    targetLinkNo: string;
    source: 'local' | 'ai';
    steps: Array<{
      id: string;
      stage: BuyerJourneyStageKey;
      stageLabel: string;
      category: string;
      text: string;
      enabled: boolean;
    }>;
  } | null>(null);

  const commitState = async (
    nextState: AssistantStateBundle,
    options: {
      pushImmediately?: boolean;
      successMessage?: string;
      pushModeOverride?: ConfigBundleImportMode;
      pushSectionsOverride?: ConfigBundleSectionKey[];
      targetStoreId?: string;
      isDeletion?: boolean;
    } = {},
  ): Promise<boolean> => {
    if (onCommitState) {
      return onCommitState(nextState, options);
    }
    onChangeState(nextState);
    if (options.successMessage) {
      onNotify(options.successMessage);
    }
    return true;
  };

  useEffect(() => {
    const hasUnsavedInlineEditor = Boolean(
      editingProd || editingDoc || editingFaq || editingWarmup || editingJourney || showNewJourney,
    );
    if (!hasUnsavedInlineEditor && !saving) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [editingProd, editingDoc, editingFaq, editingWarmup, editingJourney, showNewJourney, saving]);

  const activeStore = state.stores.find((s) => s.id === state.activeStoreId);
  const activeStoreName = activeStore?.name || '默认店铺';
  const suggestPresetForStore = (name: string): BuiltinStorePresetKey => {
    if (name.includes('敬杰')) return 'jingjie_solid_wood_rack';
    if (name.includes('蕉舍')) return 'jiaoshe_luxury_metal_rack';
    return 'zhenlin_sideboard';
  };
  const [selectedPresetKey, setSelectedPresetKey] = useState<BuiltinStorePresetKey>(() =>
    suggestPresetForStore(activeStoreName),
  );

  const loadLiveProducts = useCallback(async () => {
    setLiveLoading(true);
    try {
      const res = await cloudAdminApi.getLiveProducts({
        storeId: state.activeStoreId,
        sortBy: liveSort,
        fallbackLatest: true,
      });
      if (res.ok && res.summary) {
        setLiveProducts(res.summary.items || []);
        setLiveSyncDate(res.date || '');
      }
    } finally {
      setLiveLoading(false);
    }
  }, [state.activeStoreId, liveSort]);

  useEffect(() => {
    void loadLiveProducts();
  }, [loadLiveProducts]);

  useEffect(() => {
    let active = true;
    void cloudAdminApi
      .getProductQuickTags()
      .then((res) => {
        if (!active) return;
        if (res?.ok && res.tags) {
          setQuickTags(normalizeClientQuickTags(res.tags));
        }
      })
      .catch(() => {
        // Fallback to local defaults if server call fails transiently
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSaveFieldQuickTags = async (
    fieldKey: ProductQuickTagFieldKey,
    nextTags: string[],
    successMessage?: string,
  ): Promise<boolean> => {
    const prev = quickTags;
    const normalizedNext = normalizeClientQuickTags({ ...quickTags, [fieldKey]: nextTags });
    setQuickTags(normalizedNext);
    setQuickTagsBusy(true);
    try {
      const res = await cloudAdminApi.saveProductQuickTags({
        tags: { [fieldKey]: normalizedNext[fieldKey] },
      });
      if (res?.ok && res.tags) {
        setQuickTags(normalizeClientQuickTags(res.tags));
        if (successMessage) onNotify(successMessage);
        return true;
      }
      setQuickTags(prev);
      onNotify(res?.error || '快捷标签保存失败', true);
      return false;
    } catch (err) {
      setQuickTags(prev);
      onNotify(`快捷标签保存失败：${err instanceof Error ? err.message : String(err)}`, true);
      return false;
    } finally {
      setQuickTagsBusy(false);
    }
  };

  const handleAddQuickTag = async (
    fieldKey: ProductQuickTagFieldKey,
    rawTag: string,
  ): Promise<boolean> => {
    const clean = rawTag.trim().slice(0, 160);
    if (!clean) return false;
    const existing = quickTags[fieldKey] || [];
    const fieldLabel = PRODUCT_QUICK_TAG_FIELD_MAP[fieldKey]?.label || fieldKey;
    if (existing.includes(clean)) {
      onNotify(`「${fieldLabel}」已存在该常用标签`);
      return true;
    }
    return handleSaveFieldQuickTags(
      fieldKey,
      [clean, ...existing],
      `已保存常用标签「${clean}」到「${fieldLabel}」`,
    );
  };

  const handleRemoveQuickTag = async (
    fieldKey: ProductQuickTagFieldKey,
    tag: string,
  ): Promise<boolean> => {
    const existing = quickTags[fieldKey] || [];
    const next = existing.filter((t) => t !== tag);
    const fieldLabel = PRODUCT_QUICK_TAG_FIELD_MAP[fieldKey]?.label || fieldKey;
    return handleSaveFieldQuickTags(
      fieldKey,
      next,
      `已从「${fieldLabel}」删除常用标签「${tag}」`,
    );
  };

  const handleResetQuickTags = async (
    fieldKey?: ProductQuickTagFieldKey,
  ): Promise<boolean> => {
    setQuickTagsBusy(true);
    try {
      const res = await cloudAdminApi.saveProductQuickTags(
        fieldKey ? { resetField: fieldKey } : { reset: true },
      );
      if (res?.ok && res.tags) {
        setQuickTags(normalizeClientQuickTags(res.tags));
        const fieldLabel = fieldKey ? PRODUCT_QUICK_TAG_FIELD_MAP[fieldKey]?.label : '';
        onNotify(
          fieldKey
            ? `已将「${fieldLabel}」常用快捷标签恢复默认`
            : '已将全部商品参数快捷标签恢复默认',
        );
        return true;
      }
      onNotify(res?.error || '恢复默认失败', true);
      return false;
    } catch (err) {
      onNotify(`恢复默认失败：${err instanceof Error ? err.message : String(err)}`, true);
      return false;
    } finally {
      setQuickTagsBusy(false);
    }
  };

  const liveMatchMaps = useMemo(() => {
    const byId = new Map<string, LiveProductAnalyticsItem>();
    const byLink = new Map<string, LiveProductAnalyticsItem>();
    for (const lp of liveProducts) {
      if (lp.productId) byId.set(lp.productId.trim(), lp);
      const lk = normalizeLinkMatchKey(lp.linkNo || `${lp.linkIndex}号链接`);
      if (lk && !byLink.has(lk)) byLink.set(lk, lp);
    }
    return { byId, byLink };
  }, [liveProducts]);

  const findConfiguredProductForLive = (item: LiveProductAnalyticsItem): ProductItem | undefined => {
    if (item.productId) {
      const byPid = state.products.find(
        (p) => p.douyinProductId && p.douyinProductId.trim() === item.productId.trim(),
      );
      if (byPid) return byPid;
    }
    const normKey = normalizeLinkMatchKey(item.linkNo || `${item.linkIndex}号链接`);
    return state.products.find((p) => normalizeLinkMatchKey(p.linkNo) === normKey);
  };

  const filteredLiveProducts = useMemo(() => {
    const kw = liveSearch.trim().toLowerCase();
    return liveProducts.filter((item) => {
      const configured = Boolean(findConfiguredProductForLive(item));
      if (liveFilter === 'missing_kb' && configured) return false;
      if (liveFilter === 'in_kb' && !configured) return false;
      if (liveFilter === 'explaining' && !item.isExplaining) return false;
      if (!kw) return true;
      return (
        item.title.toLowerCase().includes(kw) ||
        item.linkNo.toLowerCase().includes(kw) ||
        item.productId.toLowerCase().includes(kw)
      );
    });
  }, [liveProducts, liveSearch, liveFilter, state.products]);

  const handlePickLiveProduct = (item: LiveProductAnalyticsItem) => {
    const existing = findConfiguredProductForLive(item);
    if (existing) {
      const enriched = convertLiveProductToKnowledgeItem(item, existing);
      setEditingProd(enriched);
      setSelectedLivePreview(item);
      onNotify(`已定位到已有「${enriched.linkNo}」，可直接补全参数或同步价格/图片`);
      window.setTimeout(() => {
        document.getElementById(`kb-prod-${existing.id}`)?.scrollIntoView({
          behavior: 'smooth',
          block: 'center',
        });
      }, 40);
      return;
    }
    setEditingProd(null);
    setSelectedLivePreview(item);
    setNewProd(inferProductDraftFromLiveItem(item));
    onNotify(`已将中控台「${item.linkNo} · ${item.title.slice(0, 14)}」填入上方参数表单`);
    addFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const handleQuickImportLiveProduct = (item: LiveProductAnalyticsItem) => {
    const existing = findConfiguredProductForLive(item);
    const draft = inferProductDraftFromLiveItem(item);
    if (existing) {
      const merged = convertLiveProductToKnowledgeItem(item, existing);
      void commitState(
        {
          ...state,
          products: state.products.map((p) => (p.id === existing.id ? merged : p)),
        },
        { successMessage: `已同步「${item.linkNo}」最新主图、商品 ID 与到手价` },
      );
      return;
    }
    const created: ProductItem = {
      ...draft,
      id: generateId('prod'),
      enabled: true,
    };
    void commitState(
      { ...state, products: [created, ...state.products] },
      { successMessage: `已一键入库「${created.linkNo} · ${created.name.slice(0, 16)}」` },
    );
  };

  const handleBatchImportMissingLive = () => {
    const missingItems = liveProducts.filter((lp) => !findConfiguredProductForLive(lp));
    if (missingItems.length === 0) {
      onNotify('当前同步的商品已全部在店铺知识库中');
      return;
    }
    const createdItems: ProductItem[] = missingItems.map((lp) => ({
      ...inferProductDraftFromLiveItem(lp),
      id: generateId('prod'),
      enabled: true,
    }));
    void commitState(
      {
        ...state,
        products: [...createdItems, ...state.products],
      },
      { successMessage: `已批量导入 ${createdItems.length} 款直播商品到「${activeStoreName}」` },
    );
  };

  const handleStoreChange = (targetStoreId: string) => {
    if (!targetStoreId || targetStoreId === state.activeStoreId) return;
    const nextState = applyStoreToState(state, targetStoreId);
    setEditingProd(null);
    setEditingDoc(null);
    setEditingFaq(null);
    setEditingWarmup(null);
    setEditingJourney(null);
    setShowNewJourney(false);
    setJourneyTargetLinkNo('');
    setSelectedLivePreview(null);
    setNewProd(emptyProductDraft(suggestNextLinkNo(nextState.products)));
    onChangeState(nextState);
    const targetName = nextState.stores.find((s) => s.id === targetStoreId)?.name || '目标店铺';
    setSelectedPresetKey(suggestPresetForStore(targetName));
    onNotify(`已切换到店铺「${targetName}」，下方展示该店独立知识库与问答`);
  };

  const [confirmModal, setConfirmModal] = useState<ConfirmActionRequest | null>(null);

  const handleApplyStorePreset = () => {
    const preset = BUILTIN_STORE_PRESETS.find((item) => item.key === selectedPresetKey);
    if (!preset) return;
    setConfirmModal({
      title: `确认覆盖套用「${preset.label}」？`,
      subtitle: '将替换当前店铺的整套资料库（不影响其他店铺）',
      warning: `会用预设话术库「${preset.label}」直接覆盖当前店铺「${activeStoreName}」的商品链接参数、知识库、FAQ、暖场与该店 AI 提示词。`,
      details: [
        `目标店铺：${activeStoreName}`,
        '受影响模块：商品链接参数、通用知识库、FAQ 问答库、暖场话术库、快捷话术、AI 提示词',
        '同步方式：保存后将立即覆盖下发上述模块给在线员工（保留员工本机 API 密钥及其他店铺资料）',
      ],
      ackLabel: `我已知晓将覆盖「${activeStoreName}」当前资料库，确认套用`,
      confirmLabel: '确认覆盖套用',
      onConfirm: () => {
        const nextState = applyBuiltinStorePresetToState(state, selectedPresetKey);
        setEditingProd(null);
        setEditingDoc(null);
        setEditingFaq(null);
        setEditingWarmup(null);
        setEditingJourney(null);
        setShowNewJourney(false);
        setNewProd(emptyProductDraft(suggestNextLinkNo(nextState.products)));
        void commitState(nextState, {
          pushImmediately: true,
          pushModeOverride: 'overwrite',
          pushSectionsOverride: [
            'products',
            'knowledgeDocs',
            'faqs',
            'warmups',
            'scripts',
            'llmPrompts',
          ],
          targetStoreId: state.activeStoreId,
          successMessage: `已将「${preset.label}」套用到当前店铺「${activeStoreName}」`,
        });
      },
    });
  };

  const handleApplyShortWarmups = () => {
    const preset = BUILTIN_STORE_PRESETS.find((item) => item.key === selectedPresetKey);
    if (!preset) return;
    setConfirmModal({
      title: `确认替换「${activeStoreName}」的暖场话术库？`,
      subtitle: '仅替换当前店铺的暖场库，不动商品/知识/FAQ/提示词',
      warning: `将用「${preset.label}」的真实买家简短暖场话术（5-16字）覆盖替换「${activeStoreName}」现有暖场列表。`,
      details: [
        `目标店铺：${activeStoreName}`,
        '受影响模块：仅暖场话术库（商品参数、知识库、FAQ、AI 提示词与本机 API 密钥保持不变）',
        '同步方式：保存后将立即覆盖下发暖场话术库给在线员工，清理旧暖场残留',
      ],
      ackLabel: `我已知晓将替换「${activeStoreName}」暖场话术库，确认执行`,
      confirmLabel: '确认替换暖场库',
      onConfirm: () => {
        const nextState = applyBuiltinWarmupsOnlyToState(state, selectedPresetKey);
        setEditingWarmup(null);
        void commitState(nextState, {
          pushImmediately: true,
          pushModeOverride: 'overwrite',
          pushSectionsOverride: ['warmups'],
          targetStoreId: state.activeStoreId,
          successMessage: `已为「${activeStoreName}」套用真实买家简短暖场库（共 ${nextState.warmups.length} 条）`,
        });
      },
    });
  };

  const handleCopyText = async (text: string, label: string) => {
    const ok = await copyTextWithFallback(text);
    onNotify(ok ? `已复制「${label}」到剪贴板` : '浏览器未授权剪贴板，请手动选中复制', !ok);
  };

  const renderQuickField = (
    fieldKey: ProductQuickTagFieldKey,
    value: string,
    onValueChange: (val: string) => void,
  ) => {
    const meta = PRODUCT_QUICK_TAG_FIELD_MAP[fieldKey];
    return (
      <QuickTagFieldInput
        fieldKey={fieldKey}
        label={meta.label}
        value={value}
        placeholder={meta.placeholder}
        tags={quickTags[fieldKey] || DEFAULT_PRODUCT_FIELD_QUICK_TAGS[fieldKey]}
        joiner={meta.joiner}
        onChange={onValueChange}
        onAddTag={handleAddQuickTag}
        onRemoveTag={handleRemoveQuickTag}
        onOpenManager={(key) => setTagManagerField(key)}
      />
    );
  };

  const renderProductFields = (
    val: Omit<ProductItem, 'id' | 'enabled'>,
    onChange: (patch: Partial<ProductItem>) => void,
  ) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div className="muted" style={{ fontSize: 11.5 }}>
        点击任意参数输入框即可弹出常用答案，点击直接填入；支持在弹窗内切换「叠加拼接」、保存自定义常用标签，或点右上角「维护快捷标签」统一整理。
      </div>
      <div className="grid-3">
        {renderQuickField('linkNo', val.linkNo, (linkNo) => onChange({ linkNo }))}
        <div className="qt-field">
          <div className="qt-label-row">
            <span className="qt-label">产品名称 *</span>
            <span className="muted" style={{ fontSize: 10.5 }}>
              必填
            </span>
          </div>
          <div className="qt-input-wrap">
            <input
              className="input qt-input"
              placeholder="如：全实木落地衣帽架 / 实木餐边柜"
              value={val.name}
              onChange={(e) => onChange({ name: e.target.value })}
            />
          </div>
        </div>
        {renderQuickField('productType', val.productType || '', (productType) =>
          onChange({ productType }),
        )}
      </div>

      <div className="grid-3">
        {renderQuickField('dimensions', val.dimensions || '', (dimensions) =>
          onChange({ dimensions }),
        )}
        {renderQuickField('material', val.material || '', (material) => onChange({ material }))}
        {renderQuickField('colors', val.colors || '', (colors) => onChange({ colors }))}
      </div>

      <div className="grid-3">
        {renderQuickField('courier', val.courier || '', (courier) => onChange({ courier }))}
        {renderQuickField('freeShipping', val.freeShipping || '', (freeShipping) =>
          onChange({ freeShipping }),
        )}
        {renderQuickField('installationInfo', val.installationInfo || '', (installationInfo) =>
          onChange({ installationInfo }),
        )}
      </div>

      <div className="grid-3">
        {renderQuickField('shipFrom', val.shipFrom || '', (shipFrom) => onChange({ shipFrom }))}
        {renderQuickField('shipTime', val.shipTime || '', (shipTime) => onChange({ shipTime }))}
        {renderQuickField('priceInfo', val.priceInfo || '', (priceInfo) =>
          onChange({ priceInfo }),
        )}
      </div>

      <div className="grid-3">
        {renderQuickField('afterSales', val.afterSales || '', (afterSales) =>
          onChange({ afterSales }),
        )}
        {renderQuickField('sellingPoints', val.sellingPoints || '', (sellingPoints) =>
          onChange({ sellingPoints }),
        )}
        {renderQuickField(
          'shippingInfo',
          val.shippingInfo || val.weightCapacity || '',
          (shippingInfo) => onChange({ shippingInfo, weightCapacity: '' }),
        )}
      </div>
    </div>
  );

  const handleImportTemplateText = () => {
    const drafts = parseProductLinkTemplates(templatePasteText);
    if (drafts.length === 0) {
      onNotify('未能识别有效的链接模板内容，请先点击“复制空白模板”后按字段填写', true);
      return;
    }
    const nextProducts = [...state.products];
    let added = 0;
    let updated = 0;
    for (const draft of drafts) {
      const idx = nextProducts.findIndex(
        (p) => p.linkNo.trim() && p.linkNo.trim() === draft.linkNo.trim(),
      );
      if (idx !== -1) {
        nextProducts[idx] = {
          ...nextProducts[idx],
          ...draft,
          id: nextProducts[idx].id,
          enabled: nextProducts[idx].enabled,
        };
        updated += 1;
      } else {
        nextProducts.unshift({
          ...draft,
          id: generateId('prod'),
          enabled: true,
        });
        added += 1;
      }
    }
    setTemplatePasteText('');
    setShowImportPanel(false);
    void commitState(
      { ...state, products: nextProducts },
      { successMessage: `已解析导入到「${activeStoreName}」：新增 ${added} 个、更新 ${updated} 个链接` },
    );
  };

  const journeys = state.buyerJourneyScripts || [];
  const enabledProducts = useMemo(() => state.products.filter((p) => p.enabled), [state.products]);
  const storeDomain = useMemo(
    () => detectStoreProductDomain(state.products, state.warmups),
    [state.products, state.warmups],
  );
  const contaminatedJourneyCount = useMemo(
    () =>
      journeys.filter((v) =>
        v.steps.some((s) => isCrossDomainWarmupText(s.item.text, storeDomain)),
      ).length,
    [journeys, storeDomain],
  );

  const mergeGeneratedJourneys = (
    incoming: BuyerJourneyVersion[],
    replaceExisting: boolean,
  ): { next: BuyerJourneyVersion[]; addedCount: number } => {
    if (replaceExisting) {
      const usedIds = new Set<string>();
      const next = incoming.map((item) => {
        let id = item.id || generateId('bjv');
        if (usedIds.has(id)) id = generateId('bjv');
        usedIds.add(id);
        return { ...item, id };
      });
      return { next, addedCount: next.length };
    }

    const usedIds = new Set(journeys.map((item) => item.id));
    const sigSet = new Set(
      journeys.map((item) =>
        item.steps.map((s) => s.item.text.trim().toLowerCase()).join('|'),
      ),
    );
    const toAppend: BuyerJourneyVersion[] = [];
    for (const item of incoming) {
      const sig = item.steps.map((s) => s.item.text.trim().toLowerCase()).join('|');
      if (sig && sigSet.has(sig)) continue;
      if (sig) sigSet.add(sig);
      let id = item.id || generateId('bjv');
      if (usedIds.has(id)) id = generateId('bjv');
      usedIds.add(id);
      toAppend.push({ ...item, id });
    }
    return { next: [...journeys, ...toAppend], addedCount: toAppend.length };
  };

  const resolveProductNameForLink = (linkNo?: string): string | undefined => {
    const clean = String(linkNo || '').trim();
    if (!clean) return undefined;
    const norm = normalizeLinkMatchKey(clean);
    return enabledProducts.find(
      (p) => p.linkNo.trim() === clean || (norm && normalizeLinkMatchKey(p.linkNo) === norm),
    )?.name;
  };

  const handleGenerateLocalJourneys = () => {
    const targetName = resolveProductNameForLink(journeyTargetLinkNo);
    const generated = buildBuyerJourneyVersions(
      state.warmups,
      state.faqs,
      state.products,
      [],
      state.idleWarmupConfig?.activeWarmupGroup,
      journeyTargetLinkNo || undefined,
      6,
      {
        focusPreferredLink: Boolean(journeyTargetLinkNo),
        preferredProductTitle: targetName,
      },
    );
    const { next, addedCount } = mergeGeneratedJourneys(generated, journeyReplaceOnGen);
    if (addedCount === 0 && !journeyReplaceOnGen) {
      onNotify('生成的 6 套剧本与现有剧本内容完全重复；如需刷新请勾选「生成时覆盖旧剧本」');
      return;
    }
    void commitState(
      { ...state, buyerJourneyScripts: next },
      {
        pushImmediately: false,
        successMessage: `已为「${activeStoreName}」生成并保存 ${addedCount} 套连贯剧本，点「一键同步下发」即可推送给员工`,
      },
    );
  };

  const handleGenerateAiJourneys = async () => {
    setJourneyAiLoading(true);
    try {
      const res = await cloudAdminApi.generateBuyerJourneyScripts({
        storeId: state.activeStoreId,
        targetLinkNo: journeyTargetLinkNo || undefined,
        versionCount: 3,
        mode: 'ai',
        focusTargetLink: Boolean(journeyTargetLinkNo),
      });
      if (!res.ok || !res.versions?.length) {
        onNotify(
          res.error || 'AI 生成连贯剧本失败，请检查 AI 模型配置或改用「本地一键生成 6 套」',
          true,
        );
        return;
      }
      const { next, addedCount } = mergeGeneratedJourneys(res.versions, journeyReplaceOnGen);
      if (addedCount === 0 && !journeyReplaceOnGen) {
        onNotify('AI 生成的剧本与现有内容重复，如需替换请勾选「生成时覆盖旧剧本」');
        return;
      }
      await commitState(
        { ...state, buyerJourneyScripts: next },
        {
          pushImmediately: false,
          successMessage: `AI 已为「${activeStoreName}」生成并保存 ${addedCount} 套连贯剧本${res.model ? `（模型：${res.model}）` : ''}，点「一键同步下发」即可推送给员工`,
        },
      );
    } finally {
      setJourneyAiLoading(false);
    }
  };

  const handleSaveJourneysOnly = () => {
    void commitState(
      { ...state, buyerJourneyScripts: journeys },
      {
        pushImmediately: false,
        successMessage: `已保存「${activeStoreName}」连贯剧本库（共 ${journeys.length} 套）`,
      },
    );
  };

  const handlePushJourneysNow = () => {
    void commitState(
      { ...state, buyerJourneyScripts: journeys },
      {
        pushImmediately: true,
        pushSectionsOverride: ['warmups'],
        pushModeOverride: 'overwrite',
        targetStoreId: state.activeStoreId,
        successMessage: '已保存并一键同步连贯剧本库给在线员工',
      },
    );
  };

  const handleCleanContaminatedJourneys = () => {
    const cleaned = sanitizeBuyerJourneyVersionsForStore(
      journeys,
      state.products,
      state.warmups,
    );
    void commitState(
      { ...state, buyerJourneyScripts: cleaned },
      {
        pushImmediately: true,
        pushSectionsOverride: ['warmups'],
        pushModeOverride: 'overwrite',
        targetStoreId: state.activeStoreId,
        successMessage: `已清洗 ${contaminatedJourneyCount} 套跨品类剧本并一键同步下发给在线员工`,
      },
    );
  };

  const handleCreateManualJourney = async (pushImmediately: boolean) => {
    const cleanSteps = newJourneySteps
      .map((step, idx): BuyerJourneyStep | null => {
        const text = step.text.trim();
        if (!text) return null;
        const stageMeta = getJourneyStageMeta(step.stage);
        const stageLabel = step.stageLabel.trim() || stageMeta.label.split(' · ')[0];
        return {
          stage: step.stage,
          stageLabel,
          item: {
            id: generateId(`manual_step_${idx}`),
            category: stageLabel,
            text,
            enabled: true,
          },
        };
      })
      .filter((s): s is BuyerJourneyStep => Boolean(s));

    if (cleanSteps.length === 0) {
      onNotify('请至少填写 1 条步骤话术内容', true);
      return;
    }

    const personaMeta = getJourneyPersonaMeta(newJourneyPersona);
    const linkNo = newJourneyLinkNo.trim();
    const linkBadge = normalizeLinkMatchKey(linkNo) || '主推';
    const title =
      newJourneyTitle.trim() ||
      `${personaMeta.label}${linkNo ? `（${linkNo}）` : ''}`;
    const created: BuyerJourneyVersion = {
      id: generateId('manual_jv'),
      title,
      shortLabel: `手动 ${personaMeta.shortLabel}·${linkBadge}`,
      persona: personaMeta.key,
      personaLabel: personaMeta.label,
      ...(linkNo ? { targetLinkNo: linkNo } : {}),
      ...(resolveProductNameForLink(linkNo)
        ? { targetProductName: resolveProductNameForLink(linkNo) }
        : {}),
      source: 'local',
      steps: cleanSteps,
    };

    const ok = await commitState(
      { ...state, buyerJourneyScripts: [created, ...journeys] },
      {
        pushImmediately,
        ...(pushImmediately
          ? {
              pushSectionsOverride: ['warmups'] as ConfigBundleSectionKey[],
              pushModeOverride: 'overwrite' as ConfigBundleImportMode,
              targetStoreId: state.activeStoreId,
            }
          : {}),
        successMessage: pushImmediately
          ? `已新增连贯剧本「${title}」并同步给在线员工`
          : `已新增并保存连贯剧本「${title}」`,
      },
    );
    if (ok) {
      setShowNewJourney(false);
      setNewJourneyTitle('');
      setNewJourneyLinkNo('');
      setNewJourneyPersona('style');
      setNewJourneySteps(createEmptyJourneySteps());
    }
  };

  const handleSaveEditedJourney = async (pushImmediately: boolean) => {
    if (!editingJourney) return;
    const cleanSteps = editingJourney.steps
      .map((step) => {
        const text = step.text.trim();
        if (!text) return null;
        const stageMeta = getJourneyStageMeta(step.stage);
        const stageLabel = step.stageLabel.trim() || stageMeta.label.split(' · ')[0];
        return {
          stage: step.stage,
          stageLabel,
          item: {
            id: step.id || generateId('bjstep'),
            category: step.category || stageLabel,
            text,
            enabled: step.enabled !== false,
          },
        } satisfies BuyerJourneyStep;
      })
      .filter((s): s is BuyerJourneyStep => Boolean(s));

    if (cleanSteps.length === 0) {
      onNotify('请至少保留 1 条非空步骤话术', true);
      return;
    }

    const personaMeta = getJourneyPersonaMeta(editingJourney.persona);
    const linkNo = editingJourney.targetLinkNo.trim();
    const linkBadge = normalizeLinkMatchKey(linkNo) || '主推';
    const title =
      editingJourney.title.trim() ||
      `${personaMeta.label}${linkNo ? `（${linkNo}）` : ''}`;
    const isManual = editingJourney.id.startsWith('manual_');
    const updated: BuyerJourneyVersion = {
      id: editingJourney.id,
      title,
      shortLabel: `${isManual ? '手动' : editingJourney.source === 'ai' ? 'AI' : '本地'} ${personaMeta.shortLabel}·${linkBadge}`,
      persona: personaMeta.key,
      personaLabel: personaMeta.label,
      ...(linkNo ? { targetLinkNo: linkNo } : {}),
      ...(resolveProductNameForLink(linkNo)
        ? { targetProductName: resolveProductNameForLink(linkNo) }
        : {}),
      source: editingJourney.source,
      steps: cleanSteps,
    };

    const ok = await commitState(
      {
        ...state,
        buyerJourneyScripts: journeys.map((item) =>
          item.id === editingJourney.id ? updated : item,
        ),
      },
      {
        pushImmediately,
        ...(pushImmediately
          ? {
              pushSectionsOverride: ['warmups'] as ConfigBundleSectionKey[],
              pushModeOverride: 'overwrite' as ConfigBundleImportMode,
              targetStoreId: state.activeStoreId,
            }
          : {}),
        successMessage: pushImmediately
          ? `已保存连贯剧本「${title}」并同步下发`
          : `已保存连贯剧本「${title}」`,
      },
    );
    if (ok) setEditingJourney(null);
  };

  const handleMoveJourney = (index: number, delta: -1 | 1) => {
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= journeys.length) return;
    const next = [...journeys];
    const [moved] = next.splice(index, 1);
    next.splice(targetIdx, 0, moved);
    void commitState(
      { ...state, buyerJourneyScripts: next },
      { pushImmediately: false, successMessage: '已调整连贯剧本顺序并保存' },
    );
  };

  const handleDuplicateJourney = (v: BuyerJourneyVersion) => {
    const isManual = v.id.startsWith('manual_');
    const copy: BuyerJourneyVersion = {
      ...v,
      id: generateId(isManual ? 'manual_jv' : 'bjv'),
      title: `${v.title}（副本）`,
      steps: v.steps.map((s) => ({
        ...s,
        item: { ...s.item, id: generateId('bjstep') },
      })),
    };
    const idx = journeys.findIndex((item) => item.id === v.id);
    const next = [...journeys];
    next.splice(idx >= 0 ? idx + 1 : 0, 0, copy);
    void commitState(
      { ...state, buyerJourneyScripts: next },
      { pushImmediately: false, successMessage: `已复制剧本「${v.title}」` },
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Step 1: Store Picker Bar */}
      <div className="store-picker-bar">
        <div className="row wrap" style={{ gap: 10 }}>
          <strong>第一步 · 选择要编辑的店铺：</strong>
          <select
            className="select"
            style={{ width: 240, fontWeight: 600 }}
            value={state.activeStoreId}
            onChange={(e) => handleStoreChange(e.target.value)}
          >
            {state.stores.map((store) => (
              <option key={store.id} value={store.id}>
                {store.name}
                {store.isDefault ? '（默认店铺）' : ''}
              </option>
            ))}
          </select>
          <span className="tag ok">当前：{activeStoreName}</span>
          <span className="tag">
            链接 {state.products.length} · 知识 {state.knowledgeDocs.length} · FAQ{' '}
            {state.faqs.length} · 暖场 {state.warmups.length} · 剧本{' '}
            {(state.buyerJourneyScripts || []).length}
          </span>
        </div>
        <div className="row wrap" style={{ gap: 8 }}>
          <select
            className="select"
            style={{ width: 280 }}
            value={selectedPresetKey}
            onChange={(e) => setSelectedPresetKey(e.target.value as BuiltinStorePresetKey)}
            title="选择行业预设话术库快速填充当前店铺"
          >
            {BUILTIN_STORE_PRESETS.map((preset) => (
              <option key={preset.key} value={preset.key}>
                {preset.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn amber"
            onClick={handleApplyStorePreset}
            title="用所选店铺专属预设覆盖当前店铺的知识库、商品参数、FAQ、暖场和提示词"
          >
            一键套用专属话术库
          </button>
          <span className="muted">
            每条修改或新增点「完成并保存」即自动存入服务器（刷新不丢失）；需要立刻同步给在线员工可点「保存并下发」
          </span>
        </div>
      </div>

      {healthReport.issues.length > 0 && (
        <div className="kb-health-banner">
          <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
            <div className="row wrap" style={{ gap: 8 }}>
              <span className="tag amber">
                <AlertTriangle size={12} />
                知识库体检发现 {healthReport.issues.length} 项待核对
              </span>
              {healthReport.conflictCount > 0 && (
                <span className="tag danger">冲突 {healthReport.conflictCount}</span>
              )}
              {healthReport.gapCount > 0 && (
                <span className="tag">缺参 {healthReport.gapCount}</span>
              )}
              <span className="muted">
                检查商品参数与 FAQ 之间是否存在安装/包邮/材质口径冲突，或缺失核心字段
              </span>
            </div>
            <button
              type="button"
              className="btn"
              onClick={() => setHealthExpanded((v) => !v)}
            >
              {healthExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              <span>{healthExpanded ? '收起详情' : '查看问题明细'}</span>
            </button>
          </div>
          {healthExpanded && (
            <div className="col" style={{ gap: 6, marginTop: 4 }}>
              {healthReport.issues.map((issue) => (
                <div key={issue.id} className="subbox" style={{ padding: '8px 10px' }}>
                  <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                    <div className="row wrap" style={{ gap: 6 }}>
                      <span
                        className={`tag ${issue.severity === 'conflict' ? 'danger' : 'amber'}`}
                      >
                        {issue.severity === 'conflict' ? '口径冲突' : '参数待补'}
                      </span>
                      <strong>{issue.title}</strong>
                    </div>
                    <div className="row" style={{ gap: 6 }}>
                      {issue.productId && (
                        <button
                          type="button"
                          className="btn"
                          onClick={() => setSubTab('products')}
                        >
                          去核对商品参数
                        </button>
                      )}
                      {issue.faqId && (
                        <button
                          type="button"
                          className="btn"
                          onClick={() => setSubTab('faqs')}
                        >
                          去核对 FAQ
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="muted" style={{ marginTop: 4 }}>
                    {issue.detail}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Step 2: Library Section Switcher */}
      <div className="card">
        <div className="between" style={{ flexWrap: 'wrap' }}>
          <div className="row wrap">
            <button
              type="button"
              className={`btn ${subTab === 'products' ? 'primary' : ''}`}
              onClick={() => setSubTab('products')}
            >
              1. 商品链接参数 ({state.products.length})
            </button>
            <button
              type="button"
              className={`btn ${subTab === 'knowledge' ? 'primary' : ''}`}
              onClick={() => setSubTab('knowledge')}
            >
              2. 通用知识库 ({state.knowledgeDocs.length})
            </button>
            <button
              type="button"
              className={`btn ${subTab === 'faqs' ? 'primary' : ''}`}
              onClick={() => setSubTab('faqs')}
            >
              3. FAQ 问答库 ({state.faqs.length})
            </button>
            <button
              type="button"
              className={`btn ${subTab === 'warmups' ? 'primary' : ''}`}
              onClick={() => setSubTab('warmups')}
            >
              4. 暖场话术库 ({state.warmups.length})
            </button>
            <button
              type="button"
              className={`btn ${subTab === 'journeys' ? 'primary' : ''}`}
              onClick={() => setSubTab('journeys')}
            >
              5. 连贯剧本库 ({(state.buyerJourneyScripts || []).length})
            </button>
            <button
              type="button"
              className={`btn ${subTab === 'liveAutomation' ? 'primary' : ''}`}
              onClick={() => setSubTab('liveAutomation')}
            >
              6. 中控自动化 ({(state.liveAutomationConfig?.commentGroups || activeStore?.liveAutomationConfig?.commentGroups || []).length}组)
            </button>
          </div>
          {subTab === 'products' && (
            <div className="row wrap">
              <button
                type="button"
                className="btn"
                onClick={() => setTagManagerField('shipFrom')}
                title="统一编辑、排序或恢复 14 项商品参数的常用快捷标签"
              >
                <Tag size={13} />
                <span>维护快捷标签</span>
              </button>
              <button
                type="button"
                className="btn"
                onClick={() =>
                  void handleCopyText(
                    buildBlankProductLinkTemplate(suggestNextLinkNo(state.products)),
                    '空白链接参数模板',
                  )
                }
              >
                复制空白模板
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => setShowImportPanel((prev) => !prev)}
              >
                {showImportPanel ? '收起批量导入' : '粘贴模板批量导入'}
              </button>
            </div>
          )}
        </div>

        {/* SubTab 1: Products */}
        {subTab === 'products' && (
          <>
            <details className="subbox">
              <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
                查看建议每个商品链接填齐的 10 项核心信息（展开/收起示例）
              </summary>
              <div className="chip-row" style={{ marginTop: 8 }}>
                {RECOMMENDED_LINK_KNOWLEDGE_FIELDS.map((field) => (
                  <span
                    key={field.key}
                    className="tag q"
                    title={`示例：${field.example}\n说明：${field.tip}`}
                  >
                    {field.label}：{field.example}
                  </span>
                ))}
              </div>
            </details>

            {showImportPanel && (
              <div className="subbox success-box">
                <div className="between" style={{ flexWrap: 'wrap' }}>
                  <strong>
                    粘贴填好的 1号 / 2号 / 3号链接模板文本（多个链接用 --- 分隔即可一次导入）
                  </strong>
                  <button
                    type="button"
                    className="btn"
                    onClick={() =>
                      setTemplatePasteText(
                        [
                          buildBlankProductLinkTemplate('1号链接'),
                          '---',
                          buildBlankProductLinkTemplate('2号链接'),
                        ].join('\n'),
                      )
                    }
                  >
                    填入 1号+2号示例框架
                  </button>
                </div>
                <textarea
                  className="textarea"
                  style={{ minHeight: 160 }}
                  value={templatePasteText}
                  onChange={(e) => setTemplatePasteText(e.target.value)}
                  placeholder="粘贴填好产品、尺寸、材质、颜色、快递、发货地、是否包邮、是否包安装的模板文本..."
                />
                <div className="row" style={{ justifyContent: 'flex-end' }}>
                  <button type="button" className="btn success" onClick={handleImportTemplateText}>
                    识别并导入到「{activeStoreName}」
                  </button>
                </div>
              </div>
            )}

            {/* Synced Live Console Products Quick Picker */}
            <div className="live-picker-panel">
              <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                <div className="row wrap" style={{ gap: 8 }}>
                  <PackageCheck size={16} className="tone-blue" />
                  <strong>中控台同步商品快捷点选（按图片 / 标题 / 链接一键填入配置）</strong>
                  {liveSyncDate && (
                    <span className="tag q">
                      数据日期 {liveSyncDate} · 共 {liveProducts.length} 款
                    </span>
                  )}
                </div>
                <div className="row wrap" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="btn"
                    disabled={liveLoading}
                    onClick={() => void loadLiveProducts()}
                  >
                    <RefreshCw size={12} className={liveLoading ? 'war-spin' : ''} />
                    <span>{liveLoading ? '拉取中...' : '刷新中控商品'}</span>
                  </button>
                  <button
                    type="button"
                    className="btn primary"
                    onClick={handleBatchImportMissingLive}
                    disabled={liveProducts.every((lp) => Boolean(findConfiguredProductForLive(lp)))}
                  >
                    <Sparkles size={12} />
                    <span>
                      一键导入未配置 (
                      {liveProducts.filter((lp) => !findConfiguredProductForLive(lp)).length})
                    </span>
                  </button>
                </div>
              </div>

              <div className="row wrap" style={{ justifyContent: 'space-between', gap: 8 }}>
                <div className="row wrap" style={{ gap: 5 }}>
                  {(
                    [
                      ['all', '全部'],
                      ['missing_kb', '待配置参数'],
                      ['in_kb', '已入库'],
                      ['explaining', '讲解中'],
                    ] as const
                  ).map(([k, lbl]) => (
                    <button
                      key={k}
                      type="button"
                      className={`chip ${liveFilter === k ? 'active' : ''}`}
                      onClick={() => setLiveFilter(k)}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
                <div className="row wrap" style={{ gap: 6 }}>
                  <select
                    className="select"
                    style={{ width: 135 }}
                    value={liveSort}
                    onChange={(e) => setLiveSort(e.target.value as 'index' | 'mentions' | 'gmv')}
                  >
                    <option value="index">按链接编号</option>
                    <option value="mentions">按评论求看</option>
                    <option value="gmv">按成交金额</option>
                  </select>
                  <div className="war-search-box">
                    <Search size={13} />
                    <input
                      placeholder="搜链接号/标题/商品ID..."
                      value={liveSearch}
                      onChange={(e) => setLiveSearch(e.target.value)}
                    />
                  </div>
                </div>
              </div>

              {filteredLiveProducts.length === 0 ? (
                <div className="muted" style={{ padding: '8px 2px' }}>
                  {liveLoading
                    ? '正在加载中控台同步的商品列表...'
                    : `暂无「${activeStoreName}」中控台商品快照。打开抖店直播中控台并启用插件后会自动同步商品主图、标题、到手价与成交数据。`}
                </div>
              ) : (
                <div className="live-picker-grid">
                  {filteredLiveProducts.map((item) => {
                    const configured = Boolean(findConfiguredProductForLive(item));
                    const isPicked = selectedLivePreview?.productId === item.productId;
                    return (
                      <div
                        key={`${item.roomId}_${item.productId}_${item.linkIndex}`}
                        className={`live-picker-card ${isPicked ? 'selected' : ''}`}
                        onClick={() => handlePickLiveProduct(item)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handlePickLiveProduct(item);
                          }
                        }}
                      >
                        {item.thumbnailUrl ? (
                          <img
                            className="live-picker-thumb"
                            src={item.thumbnailUrl}
                            alt={item.title}
                          />
                        ) : (
                          <div className="live-picker-thumb empty">
                            <ImageIcon size={16} />
                          </div>
                        )}
                        <div className="live-picker-body">
                          <div className="row wrap" style={{ gap: 4 }}>
                            <span className="tag q">{item.linkNo}</span>
                            {item.isExplaining && <span className="tag ok">讲解中</span>}
                            <span className={`tag ${configured ? 'ok' : 'amber'}`}>
                              {configured ? (
                                <>
                                  <Check size={10} /> 已入库
                                </>
                              ) : (
                                '待配置'
                              )}
                            </span>
                          </div>
                          <div className="live-picker-title" title={item.title}>
                            {item.title}
                          </div>
                          <div className="muted tabular-nums" style={{ fontSize: 11 }}>
                            到手{' '}
                            <strong className="tone-blue">
                              {item.minPriceYuan > 0 ? `¥${item.minPriceYuan}` : '-'}
                            </strong>
                            {' · '}成交 {formatYuanCompact(item.payOrderGmvYuan)}
                            {item.stockNum !== undefined ? ` · 库存 ${item.stockNum}` : ''}
                            {item.mentionCount > 0 ? ` · 提${item.mentionCount}次` : ''}
                          </div>
                          <div className="row wrap" style={{ gap: 5, marginTop: 2 }}>
                            <button
                              type="button"
                              className="btn"
                              style={{ minHeight: 24, padding: '2px 8px', fontSize: 11 }}
                              onClick={(e) => {
                                e.stopPropagation();
                                handlePickLiveProduct(item);
                              }}
                            >
                              {configured ? '打开编辑' : '点选填入表单'}
                            </button>
                            <button
                              type="button"
                              className={`btn ${configured ? '' : 'primary'}`}
                              style={{ minHeight: 24, padding: '2px 8px', fontSize: 11 }}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleQuickImportLiveProduct(item);
                              }}
                            >
                              <Plus size={11} />
                              <span>{configured ? '同步图/价' : '一键入库'}</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="subbox" ref={addFormRef}>
              <div className="between" style={{ flexWrap: 'wrap' }}>
                <strong>为「{activeStoreName}」新增商品链接参数</strong>
                <div className="row wrap">
                  {['1号链接', '2号链接', '3号链接', '4号链接'].map((linkLabel) => (
                    <button
                      key={linkLabel}
                      type="button"
                      className={`chip ${newProd.linkNo === linkLabel ? 'active' : ''}`}
                      onClick={() => setNewProd((prev) => ({ ...prev, linkNo: linkLabel }))}
                    >
                      + {linkLabel}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="chip"
                    onClick={() =>
                      setNewProd((prev) => ({
                        ...prev,
                        linkNo: suggestNextLinkNo(state.products),
                      }))
                    }
                  >
                    自动顺延 ({suggestNextLinkNo(state.products)})
                  </button>
                </div>
              </div>

              {selectedLivePreview && !editingProd && (
                <div className="live-picker-selected-banner">
                  <div className="row" style={{ gap: 10 }}>
                    {selectedLivePreview.thumbnailUrl && (
                      <img
                        className="war-product-thumb"
                        src={selectedLivePreview.thumbnailUrl}
                        alt={selectedLivePreview.title}
                      />
                    )}
                    <div>
                      <div className="row wrap" style={{ gap: 6 }}>
                        <span className="tag q">已关联中控 {selectedLivePreview.linkNo}</span>
                        <strong style={{ fontSize: 12 }}>
                          {selectedLivePreview.title.slice(0, 36)}
                        </strong>
                      </div>
                      <div className="muted tabular-nums" style={{ fontSize: 11 }}>
                        商品 ID：{selectedLivePreview.productId} · 到手{' '}
                        {selectedLivePreview.minPriceYuan > 0
                          ? `¥${selectedLivePreview.minPriceYuan}`
                          : '-'}{' '}
                        · 成交 {formatYuanCompact(selectedLivePreview.payOrderGmvYuan)}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setSelectedLivePreview(null);
                      setNewProd(emptyProductDraft(suggestNextLinkNo(state.products)));
                    }}
                  >
                    清空重选
                  </button>
                </div>
              )}

              {renderProductFields(newProd, (patch) =>
                setNewProd((prev) => ({ ...prev, ...patch })),
              )}

              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => {
                    if (!newProd.name.trim()) {
                      onNotify('请先填写产品名称', true);
                      return;
                    }
                    const item: ProductItem = {
                      ...newProd,
                      id: generateId('prod'),
                      linkNo: newProd.linkNo.trim() || suggestNextLinkNo(state.products),
                      name: newProd.name.trim(),
                      priceInfo: newProd.priceInfo.trim() || '以小黄车实际到手价为准',
                      enabled: true,
                    };
                    const nextProducts = [item, ...state.products];
                    setSelectedLivePreview(null);
                    setNewProd(emptyProductDraft(suggestNextLinkNo(nextProducts)));
                    void commitState(
                      { ...state, products: nextProducts },
                      { successMessage: `已添加到「${activeStoreName}」：${item.linkNo} · ${item.name}` },
                    );
                  }}
                >
                  + 添加到「{activeStoreName}」商品库
                </button>
              </div>
            </div>

            {state.products.map((prod) => {
              const missing = getProductMissingRecommendedFields(prod);
              const matchedLive =
                (prod.douyinProductId
                  ? liveMatchMaps.byId.get(prod.douyinProductId.trim())
                  : undefined) || liveMatchMaps.byLink.get(normalizeLinkMatchKey(prod.linkNo));
              const displayThumb = prod.thumbnailUrl || matchedLive?.thumbnailUrl;

              if (editingProd?.id === prod.id) {
                return (
                  <div key={prod.id} id={`kb-prod-${prod.id}`} className="subbox editing">
                    <div className="between" style={{ flexWrap: 'wrap' }}>
                      <strong>
                        正在编辑：[{prod.linkNo}] {prod.name}
                      </strong>
                      <div className="row">
                        <button
                          type="button"
                          className="btn primary"
                          disabled={saving}
                          onClick={async () => {
                            const ok = await commitState(
                              {
                                ...state,
                                products: state.products.map((x) =>
                                  x.id === prod.id ? editingProd : x,
                                ),
                              },
                              {
                                pushImmediately: false,
                                successMessage: `已保存「${editingProd.linkNo || prod.linkNo}」参数`,
                              },
                            );
                            if (ok) setEditingProd(null);
                          }}
                        >
                          {saving ? '保存中...' : '完成并保存'}
                        </button>
                        <button
                          type="button"
                          className="btn success"
                          disabled={saving}
                          onClick={async () => {
                            const ok = await commitState(
                              {
                                ...state,
                                products: state.products.map((x) =>
                                  x.id === prod.id ? editingProd : x,
                                ),
                              },
                              {
                                pushImmediately: true,
                                successMessage: `已保存「${editingProd.linkNo || prod.linkNo}」参数`,
                              },
                            );
                            if (ok) setEditingProd(null);
                          }}
                        >
                          保存并下发
                        </button>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => setEditingProd(null)}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                    {renderProductFields(editingProd, (patch) =>
                      setEditingProd({ ...editingProd, ...patch }),
                    )}
                  </div>
                );
              }

              return (
                <div key={prod.id} id={`kb-prod-${prod.id}`} className="subbox">
                  <div className="between" style={{ flexWrap: 'wrap' }}>
                    <div className="row wrap">
                      <input
                        type="checkbox"
                        checked={prod.enabled}
                        onChange={(e) =>
                          void commitState({
                            ...state,
                            products: state.products.map((x) =>
                              x.id === prod.id ? { ...x, enabled: e.target.checked } : x,
                            ),
                          })
                        }
                      />
                      {displayThumb && (
                        <img
                          className="war-product-thumb"
                          style={{ width: 38, height: 38 }}
                          src={displayThumb}
                          alt={prod.name}
                        />
                      )}
                      <span className="tag q">{prod.linkNo || '未设链接'}</span>
                      <strong>{prod.name}</strong>
                      {prod.productType && <span className="tag">{prod.productType}</span>}
                      {matchedLive && (
                        <span className="tag ok tabular-nums">
                          到手 {matchedLive.minPriceYuan > 0 ? `¥${matchedLive.minPriceYuan}` : '-'} · 成交{' '}
                          {formatYuanCompact(matchedLive.payOrderGmvYuan)}
                          {matchedLive.mentionCount > 0 ? ` · 提${matchedLive.mentionCount}次` : ''}
                        </span>
                      )}
                      {missing.length === 0 ? (
                        <span className="tag ok">核心字段齐全</span>
                      ) : (
                        <span className="tag amber" title={`建议补充：${missing.join('、')}`}>
                          待补：{missing.join(' / ')}
                        </span>
                      )}
                    </div>
                    <div className="row wrap">
                      {matchedLive && (
                        <button
                          type="button"
                          className="btn"
                          onClick={() => handleQuickImportLiveProduct(matchedLive)}
                          title="把中控台同步的最新主图、ID 与到手价写回此条目"
                        >
                          同步图/价
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          const draft = duplicateProductForNextLink(prod, state.products);
                          const created: ProductItem = {
                            ...draft,
                            id: generateId('prod'),
                            enabled: true,
                          };
                          setEditingProd(created);
                          void commitState(
                            { ...state, products: [created, ...state.products] },
                            { successMessage: `已复制为「${created.linkNo}」，可直接修改差异参数` },
                          );
                        }}
                      >
                        复制为下一链接
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() =>
                          void handleCopyText(
                            formatProductAsTemplateText(prod),
                            `${prod.linkNo} 参数模板`,
                          )
                        }
                      >
                        复制模板
                      </button>
                      <button type="button" className="btn" onClick={() => setEditingProd({ ...prod })}>
                        编辑
                      </button>
                      <button
                        type="button"
                        className="btn danger"
                        onClick={() =>
                          void commitState(
                            {
                              ...state,
                              products: state.products.filter((x) => x.id !== prod.id),
                            },
                            { successMessage: `已删除「${prod.linkNo || prod.name}」`, isDeletion: true },
                          )
                        }
                      >
                        删除
                      </button>
                    </div>
                  </div>
                  <div className="grid-3">
                    <div className="muted">
                      <strong>尺寸：</strong>
                      {prod.dimensions || prod.specs || '未填'}
                    </div>
                    <div className="muted">
                      <strong>材质：</strong>
                      {prod.material || '未填'}
                    </div>
                    <div className="muted">
                      <strong>颜色：</strong>
                      {prod.colors || '未填'}
                    </div>
                    <div className="muted">
                      <strong>快递：</strong>
                      {prod.courier || '未填'}
                    </div>
                    <div className="muted">
                      <strong>发货地：</strong>
                      {prod.shipFrom || '未填'} {prod.shipTime ? `(${prod.shipTime})` : ''}
                    </div>
                    <div className="muted">
                      <strong>包邮 / 安装：</strong>
                      {prod.freeShipping || '包邮未填'} / {prod.installationInfo || '安装未填'}
                    </div>
                    <div className="muted">
                      <strong>售后质保：</strong>
                      {prod.afterSales || '未填'}
                    </div>
                    <div className="muted">
                      <strong>承重 / 上楼：</strong>
                      {prod.shippingInfo || prod.weightCapacity || '未填'}
                    </div>
                  </div>
                </div>
              );
            })}
            {state.products.length === 0 && (
              <div className="muted">「{activeStoreName}」暂无商品链接参数。</div>
            )}
          </>
        )}

        {/* SubTab 2: Knowledge Docs */}
        {subTab === 'knowledge' && (
          <>
            <div className="subbox">
              <div className="between" style={{ flexWrap: 'wrap' }}>
                <strong>新增「{activeStoreName}」知识库条目（一键套用模板或快捷选分类）</strong>
                <div className="row wrap">
                  <select
                    className="select"
                    style={{ width: 220 }}
                    value=""
                    onChange={(e) => {
                      const tpl = KNOWLEDGE_DOC_TEMPLATES.find((t) => t.id === e.target.value);
                      if (!tpl) return;
                      setNewDocCat(tpl.category);
                      setNewDocTitle(tpl.title);
                      setNewDocTags(tpl.tags.join(' | '));
                      setNewDocContent(tpl.content);
                      onNotify(`已套用模板「${tpl.name}」`);
                    }}
                  >
                    <option value="">快捷套用知识库模板...</option>
                    {KNOWLEDGE_DOC_TEMPLATES.map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {tpl.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="row wrap">
                <select
                  className="select"
                  style={{ width: 160 }}
                  value={KNOWLEDGE_CATEGORY_OPTIONS.includes(newDocCat) ? newDocCat : ''}
                  onChange={(e) => {
                    if (e.target.value) setNewDocCat(e.target.value);
                  }}
                >
                  <option value="">快捷选分类...</option>
                  {KNOWLEDGE_CATEGORY_OPTIONS.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <input
                  className="input"
                  style={{ width: 140 }}
                  placeholder="知识分类"
                  value={newDocCat}
                  onChange={(e) => setNewDocCat(e.target.value)}
                />
                <input
                  className="input"
                  style={{ flex: 1, minWidth: 200 }}
                  placeholder="知识标题（如：1/2/3号链接区别与包邮安装规则）"
                  value={newDocTitle}
                  onChange={(e) => setNewDocTitle(e.target.value)}
                />
                <input
                  className="input"
                  style={{ width: 200 }}
                  placeholder="标签（| 或空格分隔）"
                  value={newDocTags}
                  onChange={(e) => setNewDocTags(e.target.value)}
                />
              </div>
              <textarea
                className="textarea"
                placeholder="知识详情内容（AI 将严格依据这里和商品链接参数作答）..."
                value={newDocContent}
                onChange={(e) => setNewDocContent(e.target.value)}
              />
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => {
                    if (!newDocTitle.trim() || !newDocContent.trim()) {
                      onNotify('请填写知识标题和详情内容', true);
                      return;
                    }
                    const doc: KnowledgeDocItem = {
                      id: generateId('doc'),
                      category: newDocCat.trim() || '商品链接口径',
                      title: newDocTitle.trim(),
                      tags: newDocTags
                        .split(/[|｜,，、\s]+/)
                        .map((x) => x.trim())
                        .filter(Boolean),
                      content: newDocContent.trim(),
                      enabled: true,
                    };
                    setNewDocTitle('');
                    setNewDocTags('');
                    setNewDocContent('');
                    void commitState(
                      {
                        ...state,
                        knowledgeDocs: [doc, ...state.knowledgeDocs],
                      },
                      { successMessage: `已添加知识到「${activeStoreName}」` },
                    );
                  }}
                >
                  + 添加到「{activeStoreName}」知识库
                </button>
              </div>
            </div>

            {state.knowledgeDocs.map((doc) =>
              editingDoc?.id === doc.id ? (
                <div key={doc.id} className="subbox editing">
                  <div className="row wrap">
                    <input
                      className="input"
                      style={{ width: 140 }}
                      value={editingDoc.category}
                      onChange={(e) => setEditingDoc({ ...editingDoc, category: e.target.value })}
                    />
                    <input
                      className="input"
                      style={{ flex: 1 }}
                      value={editingDoc.title}
                      onChange={(e) => setEditingDoc({ ...editingDoc, title: e.target.value })}
                    />
                    <input
                      className="input"
                      style={{ width: 200 }}
                      value={editingDoc.tagsStr}
                      onChange={(e) => setEditingDoc({ ...editingDoc, tagsStr: e.target.value })}
                    />
                  </div>
                  <textarea
                    className="textarea"
                    value={editingDoc.content}
                    onChange={(e) => setEditingDoc({ ...editingDoc, content: e.target.value })}
                  />
                  <div className="row" style={{ justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="btn primary"
                      disabled={saving}
                      onClick={async () => {
                        const ok = await commitState(
                          {
                            ...state,
                            knowledgeDocs: state.knowledgeDocs.map((d) =>
                              d.id === doc.id
                                ? {
                                    ...d,
                                    category: editingDoc.category.trim() || '商品链接口径',
                                    title: editingDoc.title.trim(),
                                    tags: editingDoc.tagsStr
                                      .split(/[|｜,，、\s]+/)
                                      .map((x) => x.trim())
                                      .filter(Boolean),
                                    content: editingDoc.content.trim(),
                                  }
                                : d,
                            ),
                          },
                          {
                            pushImmediately: false,
                            successMessage: `已保存知识「${editingDoc.title.trim()}」`,
                          },
                        );
                        if (ok) setEditingDoc(null);
                      }}
                    >
                      {saving ? '保存中...' : '完成并保存'}
                    </button>
                    <button
                      type="button"
                      className="btn success"
                      disabled={saving}
                      onClick={async () => {
                        const ok = await commitState(
                          {
                            ...state,
                            knowledgeDocs: state.knowledgeDocs.map((d) =>
                              d.id === doc.id
                                ? {
                                    ...d,
                                    category: editingDoc.category.trim() || '商品链接口径',
                                    title: editingDoc.title.trim(),
                                    tags: editingDoc.tagsStr
                                      .split(/[|｜,，、\s]+/)
                                      .map((x) => x.trim())
                                      .filter(Boolean),
                                    content: editingDoc.content.trim(),
                                  }
                                : d,
                            ),
                          },
                          {
                            pushImmediately: true,
                            successMessage: `已保存知识「${editingDoc.title.trim()}」`,
                          },
                        );
                        if (ok) setEditingDoc(null);
                      }}
                    >
                      保存并下发
                    </button>
                    <button type="button" className="btn" onClick={() => setEditingDoc(null)}>
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                <div key={doc.id} className="suggest-card">
                  <div className="between" style={{ flexWrap: 'wrap' }}>
                    <div className="row wrap">
                      <input
                        type="checkbox"
                        checked={doc.enabled}
                        onChange={(e) =>
                          void commitState({
                            ...state,
                            knowledgeDocs: state.knowledgeDocs.map((d) =>
                              d.id === doc.id ? { ...d, enabled: e.target.checked } : d,
                            ),
                          })
                        }
                      />
                      <span className="tag q">{doc.category}</span>
                      <strong>{doc.title}</strong>
                      {doc.tags.map((t) => (
                        <span key={t} className="tag">
                          {t}
                        </span>
                      ))}
                    </div>
                    <div className="row wrap">
                      <button
                        type="button"
                        className="btn"
                        onClick={() => void handleCopyText(doc.content, doc.title)}
                      >
                        复制内容
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() =>
                          setEditingDoc({
                            id: doc.id,
                            category: doc.category,
                            title: doc.title,
                            tagsStr: doc.tags.join(' | '),
                            content: doc.content,
                          })
                        }
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        className="btn danger"
                        onClick={() =>
                          void commitState(
                            {
                              ...state,
                              knowledgeDocs: state.knowledgeDocs.filter((d) => d.id !== doc.id),
                            },
                            { successMessage: `已删除知识「${doc.title}」`, isDeletion: true },
                          )
                        }
                      >
                        删除
                      </button>
                    </div>
                  </div>
                  <div className="muted" style={{ whiteSpace: 'pre-wrap' }}>
                    {doc.content}
                  </div>
                </div>
              ),
            )}
          </>
        )}

        {/* SubTab 3: FAQs */}
        {subTab === 'faqs' && (
          <>
            <div className="subbox">
              <strong>为「{activeStoreName}」新增 FAQ 问答</strong>
              <div className="row wrap">
                <select
                  className="select"
                  style={{ width: 150 }}
                  value={FAQ_CATEGORY_OPTIONS.includes(newFaqCat) ? newFaqCat : ''}
                  onChange={(e) => {
                    if (e.target.value) setNewFaqCat(e.target.value);
                  }}
                >
                  <option value="">快捷选分类...</option>
                  {FAQ_CATEGORY_OPTIONS.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <input
                  className="input"
                  style={{ width: 130 }}
                  placeholder="分类"
                  value={newFaqCat}
                  onChange={(e) => setNewFaqCat(e.target.value)}
                />
                <input
                  className="input"
                  style={{ flex: 1, minWidth: 200 }}
                  placeholder="常见问题（如：矮柜在几号链接？）"
                  value={newFaqQ}
                  onChange={(e) => setNewFaqQ(e.target.value)}
                />
                <input
                  className="input"
                  style={{ width: 200 }}
                  placeholder="关键词（空格或 | 分隔）"
                  value={newFaqKw}
                  onChange={(e) => setNewFaqKw(e.target.value)}
                />
              </div>
              <textarea
                className="textarea"
                placeholder="标准答复话术（建议 45 字以内）..."
                value={newFaqA}
                onChange={(e) => setNewFaqA(e.target.value)}
              />
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => {
                    if (!newFaqQ.trim() || !newFaqA.trim()) {
                      onNotify('请填写问题与标准答复', true);
                      return;
                    }
                    const faq: FaqItem = {
                      id: generateId('faq'),
                      category: newFaqCat.trim() || '常见问题',
                      question: newFaqQ.trim(),
                      keywords: newFaqKw
                        .split(/[|｜,，、\s]+/)
                        .map((x) => x.trim())
                        .filter(Boolean),
                      answer: newFaqA.trim(),
                      enabled: true,
                    };
                    if (faq.keywords.length === 0) faq.keywords = [faq.question];
                    setNewFaqQ('');
                    setNewFaqKw('');
                    setNewFaqA('');
                    void commitState(
                      { ...state, faqs: [faq, ...state.faqs] },
                      { successMessage: `已添加 FAQ 到「${activeStoreName}」` },
                    );
                  }}
                >
                  + 添加到「{activeStoreName}」FAQ
                </button>
              </div>
            </div>

            {state.faqs.map((faq) =>
              editingFaq?.id === faq.id ? (
                <div key={faq.id} className="subbox editing">
                  <div className="row wrap">
                    <input
                      className="input"
                      style={{ width: 130 }}
                      value={editingFaq.category}
                      onChange={(e) => setEditingFaq({ ...editingFaq, category: e.target.value })}
                    />
                    <input
                      className="input"
                      style={{ flex: 1 }}
                      value={editingFaq.question}
                      onChange={(e) => setEditingFaq({ ...editingFaq, question: e.target.value })}
                    />
                    <input
                      className="input"
                      style={{ width: 200 }}
                      value={editingFaq.keywordsStr}
                      onChange={(e) =>
                        setEditingFaq({ ...editingFaq, keywordsStr: e.target.value })
                      }
                    />
                  </div>
                  <textarea
                    className="textarea"
                    value={editingFaq.answer}
                    onChange={(e) => setEditingFaq({ ...editingFaq, answer: e.target.value })}
                  />
                  <div className="row" style={{ justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="btn primary"
                      disabled={saving}
                      onClick={async () => {
                        const ok = await commitState(
                          {
                            ...state,
                            faqs: state.faqs.map((f) =>
                              f.id === faq.id
                                ? {
                                    ...f,
                                    category: editingFaq.category.trim() || '常见问题',
                                    question: editingFaq.question.trim(),
                                    keywords: editingFaq.keywordsStr
                                      .split(/[|｜,，、\s]+/)
                                      .map((x) => x.trim())
                                      .filter(Boolean),
                                    answer: editingFaq.answer.trim(),
                                  }
                                : f,
                            ),
                          },
                          {
                            pushImmediately: false,
                            successMessage: `已保存 FAQ「${editingFaq.question.trim().slice(0, 18)}」`,
                          },
                        );
                        if (ok) setEditingFaq(null);
                      }}
                    >
                      {saving ? '保存中...' : '完成并保存'}
                    </button>
                    <button
                      type="button"
                      className="btn success"
                      disabled={saving}
                      onClick={async () => {
                        const ok = await commitState(
                          {
                            ...state,
                            faqs: state.faqs.map((f) =>
                              f.id === faq.id
                                ? {
                                    ...f,
                                    category: editingFaq.category.trim() || '常见问题',
                                    question: editingFaq.question.trim(),
                                    keywords: editingFaq.keywordsStr
                                      .split(/[|｜,，、\s]+/)
                                      .map((x) => x.trim())
                                      .filter(Boolean),
                                    answer: editingFaq.answer.trim(),
                                  }
                                : f,
                            ),
                          },
                          {
                            pushImmediately: true,
                            successMessage: `已保存 FAQ「${editingFaq.question.trim().slice(0, 18)}」`,
                          },
                        );
                        if (ok) setEditingFaq(null);
                      }}
                    >
                      保存并下发
                    </button>
                    <button type="button" className="btn" onClick={() => setEditingFaq(null)}>
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                <div key={faq.id} className="suggest-card">
                  <div className="between" style={{ flexWrap: 'wrap' }}>
                    <div className="row wrap">
                      <input
                        type="checkbox"
                        checked={faq.enabled}
                        onChange={(e) =>
                          void commitState({
                            ...state,
                            faqs: state.faqs.map((f) =>
                              f.id === faq.id ? { ...f, enabled: e.target.checked } : f,
                            ),
                          })
                        }
                      />
                      <span className="tag q">{faq.category}</span>
                      <strong>{faq.question}</strong>
                    </div>
                    <div className="row wrap">
                      <button
                        type="button"
                        className="btn"
                        onClick={() =>
                          setEditingFaq({
                            id: faq.id,
                            category: faq.category,
                            question: faq.question,
                            keywordsStr: faq.keywords.join(' | '),
                            answer: faq.answer,
                          })
                        }
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        className="btn danger"
                        onClick={() =>
                          void commitState(
                            {
                              ...state,
                              faqs: state.faqs.filter((f) => f.id !== faq.id),
                            },
                            { successMessage: '已删除 FAQ 条目', isDeletion: true },
                          )
                        }
                      >
                        删除
                      </button>
                    </div>
                  </div>
                  <div className="muted">关键词：{faq.keywords.join(' | ')}</div>
                  <div>{faq.answer}</div>
                </div>
              ),
            )}
          </>
        )}

        {/* SubTab 4: Warmups */}
        {subTab === 'warmups' && (
          <>
            <div className="subbox">
              <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                <strong>为「{activeStoreName}」新增暖场话术</strong>
                <div className="row wrap" style={{ gap: 6 }}>
                  {onOpenDailyDigest && (
                    <button
                      type="button"
                      className="btn primary"
                      onClick={onOpenDailyDigest}
                      title="前往每日复盘池，从对应直播间真实高频买家提问中勾选一键加入暖场库"
                    >
                      <Sparkles size={13} />
                      <span>从直播间高频问一键筛选暖场</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn amber"
                    onClick={handleApplyShortWarmups}
                    title="仅替换暖场库为真实买家简短提问（5-16字），不影响商品库/FAQ/知识库/提示词"
                  >
                    <Sparkles size={13} />
                    <span>套用真实买家简短暖场库</span>
                  </button>
                </div>
              </div>
              <div className="row wrap">
                <select
                  className="select"
                  style={{ width: 150 }}
                  value={WARMUP_CATEGORY_OPTIONS.includes(newWarmupCat) ? newWarmupCat : ''}
                  onChange={(e) => {
                    if (e.target.value) setNewWarmupCat(e.target.value);
                  }}
                >
                  <option value="">快捷选分组...</option>
                  {WARMUP_CATEGORY_OPTIONS.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <input
                  className="input"
                  style={{ width: 130 }}
                  placeholder="暖场分组"
                  value={newWarmupCat}
                  onChange={(e) => setNewWarmupCat(e.target.value)}
                />
                <input
                  className="input"
                  style={{ flex: 1, minWidth: 220 }}
                  placeholder="输入买家视角发给主播的暖场提问（如：主播能近景量下这款占地尺寸吗？）..."
                  value={newWarmupText}
                  onChange={(e) => setNewWarmupText(e.target.value)}
                />
                <button
                  type="button"
                  className="btn amber"
                  onClick={() => {
                    if (!newWarmupText.trim()) return;
                    const item: WarmupTopicItem = {
                      id: generateId('warmup'),
                      category: newWarmupCat.trim() || '暖场引导',
                      text: newWarmupText.trim(),
                      enabled: true,
                    };
                    setNewWarmupText('');
                    void commitState(
                      { ...state, warmups: [item, ...state.warmups] },
                      { successMessage: `已添加暖场话术到「${activeStoreName}」` },
                    );
                  }}
                >
                  + 添加暖场
                </button>
              </div>
            </div>

            {state.warmups.map((w) =>
              editingWarmup?.id === w.id ? (
                <div key={w.id} className="subbox editing">
                  <div className="row wrap">
                    <input
                      className="input"
                      style={{ width: 140 }}
                      value={editingWarmup.category}
                      onChange={(e) =>
                        setEditingWarmup({ ...editingWarmup, category: e.target.value })
                      }
                    />
                    <input
                      className="input"
                      style={{ flex: 1 }}
                      value={editingWarmup.text}
                      onChange={(e) =>
                        setEditingWarmup({ ...editingWarmup, text: e.target.value })
                      }
                    />
                    <button
                      type="button"
                      className="btn primary"
                      disabled={saving}
                      onClick={async () => {
                        const ok = await commitState(
                          {
                            ...state,
                            warmups: state.warmups.map((x) => (x.id === w.id ? editingWarmup : x)),
                          },
                          {
                            pushImmediately: false,
                            successMessage: '已保存暖场话术',
                          },
                        );
                        if (ok) setEditingWarmup(null);
                      }}
                    >
                      {saving ? '保存中...' : '完成并保存'}
                    </button>
                    <button
                      type="button"
                      className="btn success"
                      disabled={saving}
                      onClick={async () => {
                        const ok = await commitState(
                          {
                            ...state,
                            warmups: state.warmups.map((x) => (x.id === w.id ? editingWarmup : x)),
                          },
                          {
                            pushImmediately: true,
                            successMessage: '已保存暖场话术',
                          },
                        );
                        if (ok) setEditingWarmup(null);
                      }}
                    >
                      保存并下发
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setEditingWarmup(null)}
                    >
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                <div key={w.id} className="suggest-card">
                  <div className="between" style={{ flexWrap: 'wrap' }}>
                    <div className="row wrap">
                      <input
                        type="checkbox"
                        checked={w.enabled}
                        onChange={(e) =>
                          void commitState({
                            ...state,
                            warmups: state.warmups.map((x) =>
                              x.id === w.id ? { ...x, enabled: e.target.checked } : x,
                            ),
                          })
                        }
                      />
                      <span className="tag amber">{w.category}</span>
                      <span>{w.text}</span>
                    </div>
                    <div className="row wrap">
                      <button
                        type="button"
                        className="btn"
                        onClick={() => setEditingWarmup({ ...w })}
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        className="btn danger"
                        onClick={() =>
                          void commitState(
                            {
                              ...state,
                              warmups: state.warmups.filter((x) => x.id !== w.id),
                            },
                            { successMessage: '已删除暖场话术', isDeletion: true },
                          )
                        }
                      >
                        删除
                      </button>
                    </div>
                  </div>
                </div>
              ),
            )}
          </>
        )}

        {/* SubTab 5: Buyer Journey Scripts */}
        {subTab === 'journeys' && (
          <>
            <div className="subbox">
              <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                <div>
                  <strong>「{activeStoreName}」连贯剧本库（共 {journeys.length} 套）</strong>
                  <div className="muted" style={{ marginTop: 2 }}>
                    每套剧本模拟同 1 位新买家按「进房破冰 → 材质尺寸 → 细节顾虑 → 价格售后 → 拍下收口」5 步递进发问，一键同步后员工端冷场自动暖场优先使用此库
                  </div>
                </div>
                <div className="row wrap" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="btn"
                    disabled={saving}
                    onClick={handleSaveJourneysOnly}
                  >
                    {saving ? '保存中...' : '仅保存剧本库'}
                  </button>
                  <button
                    type="button"
                    className="btn success"
                    disabled={saving}
                    onClick={handlePushJourneysNow}
                    title="保存当前剧本库并以覆盖校准模式立即推送给所有在线员工"
                  >
                    <Send size={13} />
                    <span>一键同步下发给在线员工</span>
                  </button>
                </div>
              </div>

              <div className="row wrap" style={{ gap: 8, marginTop: 4 }}>
                <select
                  className="select"
                  style={{ width: 250 }}
                  value={journeyTargetLinkNo}
                  onChange={(e) => setJourneyTargetLinkNo(e.target.value)}
                  title="选择主推商品链接，生成围绕该款的 5 步连贯剧本"
                >
                  <option value="">全部主推款（智能轮换）</option>
                  {enabledProducts.map((p) => (
                    <option key={p.id} value={p.linkNo}>
                      {p.linkNo} · {p.name.slice(0, 22)}
                    </option>
                  ))}
                </select>

                <label className="row" style={{ gap: 5, cursor: 'pointer', fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={journeyReplaceOnGen}
                    onChange={(e) => setJourneyReplaceOnGen(e.target.checked)}
                  />
                  <span>生成时覆盖旧剧本</span>
                </label>

                <button
                  type="button"
                  className="btn amber"
                  disabled={saving || journeyAiLoading}
                  onClick={handleGenerateLocalJourneys}
                >
                  <Wand2 size={13} />
                  <span>本地一键生成 6 套</span>
                </button>

                <button
                  type="button"
                  className="btn primary"
                  disabled={saving || journeyAiLoading}
                  onClick={() => void handleGenerateAiJourneys()}
                >
                  <Sparkles size={13} />
                  <span>{journeyAiLoading ? 'AI 生成中...' : 'AI 智能生成 3 套'}</span>
                </button>

                <button
                  type="button"
                  className="btn"
                  onClick={() => setShowNewJourney((prev) => !prev)}
                >
                  <Plus size={13} />
                  <span>{showNewJourney ? '收起新增表单' : '新增自定义剧本'}</span>
                </button>
              </div>
            </div>

            {contaminatedJourneyCount > 0 && (
              <div
                className="subbox"
                style={{
                  borderColor: 'rgba(245, 158, 11, 0.45)',
                  background: 'rgba(245, 158, 11, 0.08)',
                }}
              >
                <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                  <div className="row" style={{ gap: 8, alignItems: 'center' }}>
                    <AlertTriangle size={15} style={{ color: '#d97706', flexShrink: 0 }} />
                    <span style={{ fontSize: 12.5, fontWeight: 500 }}>
                      检测到 {contaminatedJourneyCount} 套旧剧本含有跨品类词（如衣帽架/衣架类），点击一键清洗可自动替换为当前店铺专属话术
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn amber"
                    disabled={saving}
                    onClick={handleCleanContaminatedJourneys}
                  >
                    <Wand2 size={13} />
                    <span>一键清洗并同步下发</span>
                  </button>
                </div>
              </div>
            )}

            {showNewJourney && (
              <div className="subbox editing">
                <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                  <strong>新增自定义 5 步连贯剧本</strong>
                  <span className="muted">可只填 1 步或填满 5 步，空步骤会自动跳过</span>
                </div>
                <div className="grid-3">
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span className="muted">剧本标题</span>
                    <input
                      className="input"
                      placeholder="例如：颜值配色控·2号主推款"
                      value={newJourneyTitle}
                      onChange={(e) => setNewJourneyTitle(e.target.value)}
                    />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span className="muted">买家画像 / 人设</span>
                    <select
                      className="select"
                      value={newJourneyPersona}
                      onChange={(e) =>
                        setNewJourneyPersona(e.target.value as BuyerJourneyPersonaKey)
                      }
                    >
                      {BUYER_JOURNEY_PERSONAS.map((p) => (
                        <option key={p.key} value={p.key}>
                          {p.label}（{p.shortLabel}）
                        </option>
                      ))}
                    </select>
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span className="muted">关联链接（选填）</span>
                    <select
                      className="select"
                      value={newJourneyLinkNo}
                      onChange={(e) => setNewJourneyLinkNo(e.target.value)}
                    >
                      <option value="">不限定链接（通用款）</option>
                      {enabledProducts.map((p) => (
                        <option key={p.id} value={p.linkNo}>
                          {p.linkNo} · {p.name.slice(0, 20)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {newJourneySteps.map((step, idx) => (
                    <div key={`${step.stage}_${idx}`} className="row wrap" style={{ gap: 8 }}>
                      <select
                        className="select"
                        style={{ width: 170 }}
                        value={step.stage}
                        onChange={(e) => {
                          const nextStage = e.target.value as BuyerJourneyStageKey;
                          const meta = getJourneyStageMeta(nextStage);
                          setNewJourneySteps((prev) =>
                            prev.map((item, i) =>
                              i === idx
                                ? {
                                    ...item,
                                    stage: nextStage,
                                    stageLabel: meta.label.split(' · ')[0],
                                  }
                                : item,
                            ),
                          );
                        }}
                      >
                        {BUYER_JOURNEY_STAGES.map((s) => (
                          <option key={s.key} value={s.key}>
                            步骤 {idx + 1} · {s.label.split(' · ')[0]}
                          </option>
                        ))}
                      </select>
                      <input
                        className="input"
                        style={{ flex: 1, minWidth: 220 }}
                        placeholder={`输入第 ${idx + 1} 步买家短问（5~16字，如：${
                          idx === 0
                            ? '2号还有奶白吗'
                            : idx === 1
                              ? '2号岩板看下细节'
                              : idx === 2
                                ? '挂冬衣会摇晃吗'
                                : idx === 3
                                  ? '券后多少有运费险吗'
                                  : '那我先拍2号奶白啦'
                        }）`}
                        value={step.text}
                        onChange={(e) =>
                          setNewJourneySteps((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, text: e.target.value } : item,
                            ),
                          )
                        }
                      />
                      {newJourneySteps.length > 1 && (
                        <button
                          type="button"
                          className="btn danger"
                          onClick={() =>
                            setNewJourneySteps((prev) => prev.filter((_, i) => i !== idx))
                          }
                        >
                          删步
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                  <button
                    type="button"
                    className="btn"
                    disabled={newJourneySteps.length >= 8}
                    onClick={() => {
                      const nextIdx = newJourneySteps.length % BUYER_JOURNEY_STAGES.length;
                      const meta = BUYER_JOURNEY_STAGES[nextIdx];
                      setNewJourneySteps((prev) => [
                        ...prev,
                        {
                          stage: meta.key,
                          stageLabel: meta.label.split(' · ')[0],
                          text: '',
                        },
                      ]);
                    }}
                  >
                    + 添加一步
                  </button>
                  <div className="row wrap" style={{ gap: 8 }}>
                    <button
                      type="button"
                      className="btn primary"
                      disabled={saving}
                      onClick={() => void handleCreateManualJourney(false)}
                    >
                      {saving ? '保存中...' : '完成并保存'}
                    </button>
                    <button
                      type="button"
                      className="btn success"
                      disabled={saving}
                      onClick={() => void handleCreateManualJourney(true)}
                    >
                      保存并下发
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setShowNewJourney(false)}
                    >
                      取消
                    </button>
                  </div>
                </div>
              </div>
            )}

            {journeys.length === 0 ? (
              <div className="subbox">
                <strong>当前店铺尚未保存自定义连贯剧本（插件端将按暖场库自动生成）。</strong>
                <div className="muted">
                  可点击上方「本地一键生成 6 套」或「AI 智能生成 3 套」快速建库，再点击「一键同步下发给在线员工」同步给所有员工。
                </div>
              </div>
            ) : (
              journeys.map((v, vIdx) =>
                editingJourney?.id === v.id ? (
                  <div key={v.id} className="subbox editing">
                    <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                      <strong>编辑连贯剧本 #{vIdx + 1}</strong>
                      <span className="muted">修改步骤话术后点「完成并保存」或「保存并下发」</span>
                    </div>
                    <div className="grid-3">
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <span className="muted">剧本标题</span>
                        <input
                          className="input"
                          value={editingJourney.title}
                          onChange={(e) =>
                            setEditingJourney({ ...editingJourney, title: e.target.value })
                          }
                        />
                      </label>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <span className="muted">买家画像 / 人设</span>
                        <select
                          className="select"
                          value={editingJourney.persona}
                          onChange={(e) =>
                            setEditingJourney({
                              ...editingJourney,
                              persona: e.target.value as BuyerJourneyPersonaKey,
                            })
                          }
                        >
                          {BUYER_JOURNEY_PERSONAS.map((p) => (
                            <option key={p.key} value={p.key}>
                              {p.label}（{p.shortLabel}）
                            </option>
                          ))}
                        </select>
                      </label>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <span className="muted">关联链接（可直接输入如 2号）</span>
                        <div className="row" style={{ gap: 6 }}>
                          <select
                            className="select"
                            style={{ width: 130 }}
                            value={
                              enabledProducts.some(
                                (p) => p.linkNo === editingJourney.targetLinkNo,
                              )
                                ? editingJourney.targetLinkNo
                                : ''
                            }
                            onChange={(e) =>
                              setEditingJourney({
                                ...editingJourney,
                                targetLinkNo: e.target.value,
                              })
                            }
                          >
                            <option value="">选择链接...</option>
                            {enabledProducts.map((p) => (
                              <option key={p.id} value={p.linkNo}>
                                {p.linkNo}
                              </option>
                            ))}
                          </select>
                          <input
                            className="input"
                            placeholder="如 2号 或留空"
                            value={editingJourney.targetLinkNo}
                            onChange={(e) =>
                              setEditingJourney({
                                ...editingJourney,
                                targetLinkNo: e.target.value,
                              })
                            }
                          />
                        </div>
                      </label>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {editingJourney.steps.map((step, sIdx) => (
                        <div key={step.id || sIdx} className="row wrap" style={{ gap: 8 }}>
                          <select
                            className="select"
                            style={{ width: 170 }}
                            value={step.stage}
                            onChange={(e) => {
                              const nextStage = e.target.value as BuyerJourneyStageKey;
                              const meta = getJourneyStageMeta(nextStage);
                              setEditingJourney({
                                ...editingJourney,
                                steps: editingJourney.steps.map((item, i) =>
                                  i === sIdx
                                    ? {
                                        ...item,
                                        stage: nextStage,
                                        stageLabel: meta.label.split(' · ')[0],
                                      }
                                    : item,
                                ),
                              });
                            }}
                          >
                            {BUYER_JOURNEY_STAGES.map((s) => (
                              <option key={s.key} value={s.key}>
                                步骤 {sIdx + 1} · {s.label.split(' · ')[0]}
                              </option>
                            ))}
                          </select>
                          <input
                            className="input"
                            style={{ flex: 1, minWidth: 220 }}
                            value={step.text}
                            onChange={(e) =>
                              setEditingJourney({
                                ...editingJourney,
                                steps: editingJourney.steps.map((item, i) =>
                                  i === sIdx ? { ...item, text: e.target.value } : item,
                                ),
                              })
                            }
                          />
                          {editingJourney.steps.length > 1 && (
                            <button
                              type="button"
                              className="btn danger"
                              onClick={() =>
                                setEditingJourney({
                                  ...editingJourney,
                                  steps: editingJourney.steps.filter((_, i) => i !== sIdx),
                                })
                              }
                            >
                              删步
                            </button>
                          )}
                        </div>
                      ))}
                    </div>

                    <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                      <button
                        type="button"
                        className="btn"
                        disabled={editingJourney.steps.length >= 8}
                        onClick={() => {
                          const nextIdx =
                            editingJourney.steps.length % BUYER_JOURNEY_STAGES.length;
                          const meta = BUYER_JOURNEY_STAGES[nextIdx];
                          const label = meta.label.split(' · ')[0];
                          setEditingJourney({
                            ...editingJourney,
                            steps: [
                              ...editingJourney.steps,
                              {
                                id: generateId('bjstep'),
                                stage: meta.key,
                                stageLabel: label,
                                category: label,
                                text: '',
                                enabled: true,
                              },
                            ],
                          });
                        }}
                      >
                        + 添加一步
                      </button>
                      <div className="row wrap" style={{ gap: 8 }}>
                        <button
                          type="button"
                          className="btn primary"
                          disabled={saving}
                          onClick={() => void handleSaveEditedJourney(false)}
                        >
                          {saving ? '保存中...' : '完成并保存'}
                        </button>
                        <button
                          type="button"
                          className="btn success"
                          disabled={saving}
                          onClick={() => void handleSaveEditedJourney(true)}
                        >
                          保存并下发
                        </button>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => setEditingJourney(null)}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div key={v.id} className="suggest-card">
                    <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                      <div className="row wrap" style={{ gap: 6 }}>
                        <span className="tag">#{vIdx + 1}</span>
                        <strong>{v.title}</strong>
                        <span className="tag ok">{v.personaLabel}</span>
                        {v.targetLinkNo && <span className="tag q">{v.targetLinkNo}</span>}
                        <span
                          className={`tag ${
                            v.id.startsWith('manual_')
                              ? 'ok'
                              : v.source === 'ai'
                                ? 'q'
                                : 'amber'
                          }`}
                        >
                          {v.id.startsWith('manual_')
                            ? '手动'
                            : v.source === 'ai'
                              ? 'AI 生成'
                              : '本地生成'}
                        </span>
                        <span className="tag">{v.steps.length} 步</span>
                      </div>
                      <div className="row wrap" style={{ gap: 6 }}>
                        <button
                          type="button"
                          className="btn"
                          onClick={() =>
                            setEditingJourney({
                              id: v.id,
                              title: v.title,
                              persona: v.persona,
                              targetLinkNo: v.targetLinkNo || '',
                              source: v.source,
                              steps: v.steps.map((s) => ({
                                id: s.item.id,
                                stage: s.stage,
                                stageLabel: s.stageLabel,
                                category: s.item.category,
                                text: s.item.text,
                                enabled: s.item.enabled,
                              })),
                            })
                          }
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => handleDuplicateJourney(v)}
                        >
                          <Copy size={12} />
                          <span>复制</span>
                        </button>
                        <button
                          type="button"
                          className="btn"
                          disabled={vIdx === 0}
                          onClick={() => handleMoveJourney(vIdx, -1)}
                          title="上移"
                        >
                          <ArrowUp size={12} />
                        </button>
                        <button
                          type="button"
                          className="btn"
                          disabled={vIdx === journeys.length - 1}
                          onClick={() => handleMoveJourney(vIdx, 1)}
                          title="下移"
                        >
                          <ArrowDown size={12} />
                        </button>
                        <button
                          type="button"
                          className="btn danger"
                          onClick={() =>
                            void commitState(
                              {
                                ...state,
                                buyerJourneyScripts: journeys.filter((x) => x.id !== v.id),
                              },
                              { successMessage: `已删除连贯剧本「${v.title}」`, isDeletion: true },
                            )
                          }
                        >
                          删除
                        </button>
                      </div>
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                        marginTop: 6,
                        paddingLeft: 4,
                      }}
                    >
                      {v.steps.map((step, sIdx) => (
                        <div key={step.item.id || sIdx} className="row wrap" style={{ gap: 6 }}>
                          <span className="tag" style={{ minWidth: 82, justifyContent: 'center' }}>
                            {sIdx + 1}. {step.stageLabel}
                          </span>
                          <span>{step.item.text}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ),
              )
            )}
          </>
        )}

        {/* SubTab 6: Live Automation */}
        {subTab === 'liveAutomation' && (
          <LiveAutomationEditor
            state={state}
            activeStoreName={activeStoreName}
            onlineOperators={onlineOperators}
            saving={saving}
            onChangeState={onChangeState}
            onCommitState={commitState}
            onNotify={onNotify}
          />
        )}
      </div>

      <QuickTagManagerModal
        open={tagManagerField !== null}
        initialFieldKey={tagManagerField || 'shipFrom'}
        quickTags={quickTags}
        saving={quickTagsBusy}
        onClose={() => setTagManagerField(null)}
        onUpdateFieldTags={handleSaveFieldQuickTags}
        onResetTags={handleResetQuickTags}
      />

      <ConfirmActionModal request={confirmModal} onClose={() => setConfirmModal(null)} />
    </div>
  );
}
