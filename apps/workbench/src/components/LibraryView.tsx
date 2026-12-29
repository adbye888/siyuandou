import React, { useEffect, useState } from 'react';
import {
  applyStoreToState,
  buildBlankProductLinkTemplate,
  copyStoreLibraryBetweenStores,
  createWarmupFromQuestion,
  duplicateProductForNextLink,
  formatDateKey,
  formatProductAsTemplateText,
  generateId,
  getProductMissingRecommendedFields,
  getWarmupGroups,
  hasSimilarWarmup,
  KNOWLEDGE_DOC_TEMPLATES,
  parseProductLinkTemplates,
  parseWarmupText,
  RECOMMENDED_LINK_KNOWLEDGE_FIELDS,
  STORE_LIBRARY_SECTIONS,
  suggestNextLinkNo,
  type AssistantStateBundle,
  type FaqItem,
  type KnowledgeDocItem,
  type ProductItem,
  type QuickScriptItem,
  type ReminderRule,
  type StoreLibrarySectionKey,
  type TopicSummary,
  type WarmupTopicItem,
} from '@douyin-assistant/shared';
import { api } from '../api';
import { BundleTransferView } from './BundleTransferView';

interface LibraryViewProps {
  state: AssistantStateBundle;
  initialSection?: LibSection;
  onSaveState: (next: AssistantStateBundle) => Promise<AssistantStateBundle | null | void>;
  onApplySyncedState: (next: AssistantStateBundle) => void;
  onNotify: (msg: string, err?: boolean) => void;
}

export type LibSection =
  | 'faq'
  | 'products'
  | 'knowledge'
  | 'warmups'
  | 'scripts'
  | 'reminders'
  | 'bundle';

function emptyProductDraft(linkNo = ''): Omit<ProductItem, 'id' | 'enabled'> {
  return {
    linkNo,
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
    priceInfo: '',
    sellingPoints: '',
    specs: '',
    shippingInfo: '',
  };
}

export function LibraryView({
  state,
  initialSection,
  onSaveState,
  onApplySyncedState,
  onNotify,
}: LibraryViewProps) {
  const [section, setSection] = useState<LibSection>(initialSection || 'faq');
  const [warmupGroupFilter, setWarmupGroupFilter] = useState('');
  const [importContent, setImportContent] = useState('');
  const [importMode, setImportMode] = useState<'append' | 'replace'>('append');
  const [copySourceStoreId, setCopySourceStoreId] = useState('');
  const [copySections, setCopySections] = useState<StoreLibrarySectionKey[]>(
    STORE_LIBRARY_SECTIONS.map((item) => item.key),
  );
  const [copyMode, setCopyMode] = useState<'append' | 'replace'>('append');
  const [copyBusy, setCopyBusy] = useState(false);

  // FAQ form + inline edit
  const [faqCat, setFaqCat] = useState('材质工艺');
  const [faqQ, setFaqQ] = useState('');
  const [faqKw, setFaqKw] = useState('');
  const [faqA, setFaqA] = useState('');
  const [editingFaq, setEditingFaq] = useState<{
    id: string;
    category: string;
    question: string;
    keywordsStr: string;
    answer: string;
  } | null>(null);

  // Structured Product form + inline edit
  const [newProd, setNewProd] = useState(() => emptyProductDraft());
  const [editingProd, setEditingProd] = useState<ProductItem | null>(null);
  const [showTemplateImport, setShowTemplateImport] = useState(false);
  const [templatePasteText, setTemplatePasteText] = useState('');

  // Knowledge Docs form + inline edit
  const [docCat, setDocCat] = useState('材质与物流');
  const [docTitle, setDocTitle] = useState('');
  const [docTags, setDocTags] = useState('');
  const [docContent, setDocContent] = useState('');
  const [editingDoc, setEditingDoc] = useState<{
    id: string;
    category: string;
    title: string;
    tagsStr: string;
    content: string;
  } | null>(null);

  // Warmup single form, bulk, inline edit, and topQuestions loader
  const [warmupCat, setWarmupCat] = useState('暖场引导');
  const [warmupText, setWarmupText] = useState('');
  const [warmupBulk, setWarmupBulk] = useState('');
  const [editingWarmup, setEditingWarmup] = useState<WarmupTopicItem | null>(null);
  const [topQuestions, setTopQuestions] = useState<TopicSummary['topQuestions']>([]);
  const [loadingTopQ, setLoadingTopQ] = useState(false);

  // Quick Script + Reminder add & inline edit
  const [scCat, setScCat] = useState('核心卖点');
  const [scTitle, setScTitle] = useState('');
  const [scContent, setScContent] = useState('');
  const [editingScript, setEditingScript] = useState<QuickScriptItem | null>(null);

  const [remTitle, setRemTitle] = useState('');
  const [remContent, setRemContent] = useState('');
  const [remMin, setRemMin] = useState(5);
  const [editingReminder, setEditingReminder] = useState<ReminderRule | null>(null);

  const loadTopQuestions = async () => {
    setLoadingTopQ(true);
    try {
      const res = await api.getTopics(formatDateKey());
      setTopQuestions(res.summary?.topQuestions || []);
    } catch {
      // ignore if endpoint unavailable
    } finally {
      setLoadingTopQ(false);
    }
  };

  useEffect(() => {
    if (initialSection) setSection(initialSection);
  }, [initialSection]);

  useEffect(() => {
    if (section === 'warmups') {
      void loadTopQuestions();
    }
  }, [section]);

  useEffect(() => {
    setCopySourceStoreId('');
    setWarmupGroupFilter('');
    setEditingFaq(null);
    setEditingProd(null);
    setEditingDoc(null);
    setEditingWarmup(null);
    setEditingScript(null);
    setEditingReminder(null);
  }, [state.activeStoreId]);

  const warmupGroups = getWarmupGroups(state.warmups);
  const displayedWarmups = warmupGroupFilter
    ? state.warmups.filter((w) => (w.category || '默认分组').trim() === warmupGroupFilter)
    : state.warmups;
  const activeStore = state.stores.find((store) => store.id === state.activeStoreId);
  const copySourceOptions = state.stores.filter((store) => store.id !== state.activeStoreId);
  const copySourceStore = copySourceOptions.find((store) => store.id === copySourceStoreId);

  const handleSwitchActiveStore = async (storeId: string) => {
    if (!storeId || storeId === state.activeStoreId) return;
    try {
      const next = applyStoreToState(state, storeId);
      const saved = await onSaveState(next);
      if (saved === null) return;
      const target = (saved || next).stores.find((store) => store.id === storeId);
      onNotify(`已切换到「${target?.name || storeId}」，当前话术库已同步切换`);
    } catch (err) {
      onNotify(err instanceof Error ? `切换店铺失败：${err.message}` : '切换店铺失败', true);
    }
  };

  const handleCopyStoreLibrary = async () => {
    if (!copySourceStoreId) {
      onNotify('请先选择要从哪个店铺复制', true);
      return;
    }
    if (copySections.length === 0) {
      onNotify('请至少选择一个要复制的模块', true);
      return;
    }
    setCopyBusy(true);
    try {
      const result = copyStoreLibraryBetweenStores(state, {
        sourceStoreId: copySourceStoreId,
        targetStoreId: state.activeStoreId,
        sections: copySections,
        mode: copyMode,
      });
      const saved = await onSaveState(result.nextState);
      if (saved === null) return;
      const copiedTotal = Object.values(result.copied).reduce((sum, count) => sum + count, 0);
      const skippedTotal = Object.values(result.skipped).reduce((sum, count) => sum + count, 0);
      onNotify(
        `已从「${copySourceStore?.name || '来源店'}」复制 ${copiedTotal} 条到当前店${
          skippedTotal > 0 ? `，跳过 ${skippedTotal} 条重复内容` : ''
        }`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? `复制店铺资料失败：${err.message}` : '复制店铺资料失败', true);
    } finally {
      setCopyBusy(false);
    }
  };

  const handleImportFaqs = async () => {
    if (!importContent.trim()) {
      onNotify('请先粘贴或上传 FAQ 内容', true);
      return;
    }
    try {
      const format = importContent.trim().startsWith('[') ? 'json' : undefined;
      const res = await api.importFaqs(importContent, importMode, format);
      if (res.ok && res.faqs) {
        onApplySyncedState({ ...state, faqs: res.faqs });
        setImportContent('');
        onNotify(`成功导入 ${res.importedCount} 条 FAQ`);
      } else {
        onNotify(res.error || '导入失败，请检查格式', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? `导入失败：${err.message}` : '导入失败，请检查格式', true);
    }
  };

  const addQuestionToWarmup = async (questionText: string, topics: string[], category?: string) => {
    if (hasSimilarWarmup(state.warmups, questionText)) {
      onNotify('暖场库已存在相同或相近问题');
      return;
    }
    const item = createWarmupFromQuestion(questionText, topics, category);
    const saved = await onSaveState({ ...state, warmups: [item, ...state.warmups] });
    if (saved !== null) {
      onNotify(`已将「${item.text.slice(0, 18)}…」加入暖场话术库`);
    }
  };

  const renderProductFields = (
    val: Omit<ProductItem, 'id' | 'enabled'>,
    onChange: (patch: Partial<ProductItem>) => void,
  ) => (
    <>
      <div className="row wrap">
        <input
          className="input"
          style={{ width: 130 }}
          placeholder="链接号（如 2号链接）"
          value={val.linkNo}
          onChange={(e) => onChange({ linkNo: e.target.value })}
        />
        <input
          className="input"
          style={{ flex: 1, minWidth: 200 }}
          placeholder="商品名称"
          value={val.name}
          onChange={(e) => onChange({ name: e.target.value })}
        />
        <input
          className="input"
          style={{ width: 160 }}
          placeholder="产品品类（如 餐边柜/矮柜）"
          value={val.productType || ''}
          onChange={(e) => onChange({ productType: e.target.value })}
        />
        <input
          className="input"
          style={{ width: 210 }}
          placeholder="价格参考（如 699~1299以详情页为准）"
          value={val.priceInfo}
          onChange={(e) => onChange({ priceInfo: e.target.value })}
        />
      </div>
      <div className="grid-3" style={{ flex: 'none' }}>
        <input
          className="input"
          placeholder="材质工艺（如 实木+1.2cm黑金岩板+电力滑轨）"
          value={val.material || ''}
          onChange={(e) => onChange({ material: e.target.value })}
        />
        <input
          className="input"
          placeholder="尺寸高度（如 1.0/1.2/1.4/1.6米，高175cm）"
          value={val.dimensions || ''}
          onChange={(e) => onChange({ dimensions: e.target.value })}
        />
        <input
          className="input"
          placeholder="可选颜色（如 胡桃色/原木色/奶油白）"
          value={val.colors || ''}
          onChange={(e) => onChange({ colors: e.target.value })}
        />
        <input
          className="input"
          placeholder="承重稳固说明"
          value={val.weightCapacity || ''}
          onChange={(e) => onChange({ weightCapacity: e.target.value })}
        />
        <input
          className="input"
          placeholder="发什么快递（如 顺丰/德邦/大件专运）"
          value={val.courier || ''}
          onChange={(e) => onChange({ courier: e.target.value })}
        />
        <input
          className="input"
          placeholder="哪里发货（如 广东佛山仓现货直发）"
          value={val.shipFrom || ''}
          onChange={(e) => onChange({ shipFrom: e.target.value })}
        />
        <input
          className="input"
          placeholder="发货时效（如 48小时内发出）"
          value={val.shipTime || ''}
          onChange={(e) => onChange({ shipTime: e.target.value })}
        />
        <input
          className="input"
          placeholder="是否包邮（如 全国大部分包邮，偏远补差）"
          value={val.freeShipping || ''}
          onChange={(e) => onChange({ freeShipping: e.target.value })}
        />
        <input
          className="input"
          placeholder="是否包安装（如 整装免安装 / 包送货上门+安装）"
          value={val.installationInfo || ''}
          onChange={(e) => onChange({ installationInfo: e.target.value })}
        />
        <input
          className="input"
          placeholder="售后质保（如 签收破损免费补发）"
          value={val.afterSales || ''}
          onChange={(e) => onChange({ afterSales: e.target.value })}
        />
        <input
          className="input"
          placeholder="综合规格补充"
          value={val.specs}
          onChange={(e) => onChange({ specs: e.target.value })}
        />
      </div>
      <input
        className="input"
        placeholder="核心卖点（AI 回答的重要事实依据）"
        value={val.sellingPoints}
        onChange={(e) => onChange({ sellingPoints: e.target.value })}
      />
      <input
        className="input"
        placeholder="综合发货/物流补充说明"
        value={val.shippingInfo}
        onChange={(e) => onChange({ shippingInfo: e.target.value })}
      />
    </>
  );

  return (
    <div className="page-scroll">
      <div className="card">
        <div className="between" style={{ flexWrap: 'wrap', gap: 10 }}>
          <div className="row wrap">
            <strong>当前编辑店铺</strong>
            <select
              className="select"
              style={{ width: 220 }}
              value={state.activeStoreId}
              onChange={(e) => void handleSwitchActiveStore(e.target.value)}
            >
              {state.stores.map((store) => (
                <option key={store.id} value={store.id}>
                  {store.name}
                  {store.isDefault ? '（默认兜底）' : ''}
                </option>
              ))}
            </select>
            <span className="tag ok">{activeStore?.name || '默认店铺'}</span>
            <span className="tag">
              FAQ {state.faqs.length} · 知识库 {state.knowledgeDocs.length} · 暖场{' '}
              {state.warmups.length}
            </span>
          </div>
          <span className={`tag ${state.autoSwitchStoreByRoom !== false ? 'ok' : 'amber'}`}>
            {state.autoSwitchStoreByRoom !== false ? '进房自动切店已开启' : '进房自动切店已关闭'}
          </span>
        </div>

        <div className="subbox">
          <div className="between" style={{ flexWrap: 'wrap' }}>
            <div>
              <strong>从其他店铺复制话术与资料</strong>
              <div className="muted">
                追加模式会自动跳过重复问题或标题；覆盖模式会替换当前店对应模块。
              </div>
            </div>
            <div className="row wrap">
              <select
                className="select"
                style={{ width: 200 }}
                value={copySourceStoreId}
                onChange={(e) => setCopySourceStoreId(e.target.value)}
              >
                <option value="">选择来源店铺</option>
                {copySourceOptions.map((store) => (
                  <option key={store.id} value={store.id}>
                    {store.name}
                  </option>
                ))}
              </select>
              <select
                className="select"
                style={{ width: 150 }}
                value={copyMode}
                onChange={(e) => setCopyMode(e.target.value as 'append' | 'replace')}
              >
                <option value="append">追加并去重</option>
                <option value="replace">覆盖对应模块</option>
              </select>
              <button
                className="btn primary"
                disabled={copyBusy || !copySourceStoreId || copySections.length === 0}
                onClick={() => void handleCopyStoreLibrary()}
              >
                {copyBusy ? '复制中...' : '复制到当前店'}
              </button>
            </div>
          </div>

          <div className="chip-row">
            {STORE_LIBRARY_SECTIONS.map((item) => {
              const checked = copySections.includes(item.key);
              return (
                <button
                  key={item.key}
                  type="button"
                  className={`chip ${checked ? 'active' : ''}`}
                  onClick={() =>
                    setCopySections(
                      checked
                        ? copySections.filter((key) => key !== item.key)
                        : [...copySections, item.key],
                    )
                  }
                >
                  {checked ? '✓ ' : ''}
                  {item.label}
                </button>
              );
            })}
          </div>

          {copySourceStore && (
            <div className="row wrap muted">
              <span>来源店现有：</span>
              <span>FAQ {copySourceStore.faqs.length}</span>
              <span>商品 {copySourceStore.products.length}</span>
              <span>知识库 {copySourceStore.knowledgeDocs.length}</span>
              <span>暖场 {copySourceStore.warmups.length}</span>
              <span>快捷话术 {copySourceStore.scripts.length}</span>
            </div>
          )}
        </div>
      </div>

      <div className="row wrap">
        {(
          [
            ['faq', `FAQ 问答库 (${state.faqs.length})`],
            ['products', `商品参数库 (${state.products.length})`],
            ['knowledge', `资料库/知识库 (${(state.knowledgeDocs || []).length})`],
            ['warmups', `暖场话术库 (${state.warmups.length})`],
            ['scripts', `快捷话术 (${state.scripts.length})`],
            ['reminders', `定时人工提醒 (${state.reminders.length})`],
            ['bundle', '配置包导出 / 增量导入'],
          ] as Array<[LibSection, string]>
        ).map(([k, lbl]) => (
          <button
            key={k}
            className={`btn ${section === k ? 'primary' : ''}`}
            onClick={() => setSection(k)}
          >
            {lbl}
          </button>
        ))}
      </div>

      {section === 'faq' && (
        <>
          <div className="card">
            <div className="between">
              <strong>批量导入 / 导出 FAQ 话术</strong>
              <div className="row">
                <a className="btn" href="/api/faqs/export?format=csv" download>
                  导出 CSV (Excel)
                </a>
                <a className="btn" href="/api/faqs/export?format=json" download>
                  导出 JSON
                </a>
              </div>
            </div>
            <div className="muted">
              支持 4 列 CSV（分类,问题,关键词(用|分隔),回复话术）、管道符文本、Q:/A: 问答块或 JSON；可直接使用项目内
              `data/presets/轻奢衣帽架-FAQ导入模板.csv`。
            </div>
            <textarea
              className="textarea"
              value={importContent}
              onChange={(e) => setImportContent(e.target.value)}
              placeholder="粘贴 CSV / TXT / JSON 话术内容，或下方选择文件..."
            />
            <div className="row wrap">
              <input
                type="file"
                accept=".csv,.txt,.json"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (f) setImportContent(await f.text());
                }}
              />
              <select
                className="select"
                style={{ width: 150 }}
                value={importMode}
                onChange={(e) => setImportMode(e.target.value as 'append' | 'replace')}
              >
                <option value="append">追加到现有话术</option>
                <option value="replace">覆盖替换全部</option>
              </select>
              <button className="btn primary" onClick={() => void handleImportFaqs()}>
                执行导入
              </button>
            </div>
          </div>

          <div className="card">
            <strong>新增单条 FAQ</strong>
            <div className="row wrap">
              <input
                className="input"
                style={{ width: 140 }}
                placeholder="分类"
                value={faqCat}
                onChange={(e) => setFaqCat(e.target.value)}
              />
              <input
                className="input"
                style={{ flex: 1 }}
                placeholder="常见问题（如：电镀金色会氧化掉色吗？）"
                value={faqQ}
                onChange={(e) => setFaqQ(e.target.value)}
              />
              <input
                className="input"
                style={{ width: 220 }}
                placeholder="关键词（空格或|分隔）"
                value={faqKw}
                onChange={(e) => setFaqKw(e.target.value)}
              />
            </div>
            <div className="row">
              <input
                className="input"
                placeholder="标准回复话术（建议 45 字以内）"
                value={faqA}
                onChange={(e) => setFaqA(e.target.value)}
              />
              <button
                className="btn primary"
                style={{ flexShrink: 0 }}
                onClick={() => {
                  if (!faqQ.trim() || !faqA.trim()) return;
                  const item: FaqItem = {
                    id: generateId('faq'),
                    category: faqCat.trim() || '默认分类',
                    question: faqQ.trim(),
                    keywords: faqKw
                      .split(/[|,\s，]+/)
                      .map((s) => s.trim())
                      .filter(Boolean),
                    answer: faqA.trim(),
                    enabled: true,
                  };
                  setFaqQ('');
                  setFaqKw('');
                  setFaqA('');
                  void onSaveState({ ...state, faqs: [item, ...state.faqs] });
                  onNotify('已添加新 FAQ');
                }}
              >
                添加 FAQ
              </button>
            </div>
          </div>

          <div className="card">
            <table className="tbl">
              <thead>
                <tr>
                  <th>启用</th>
                  <th>分类</th>
                  <th>问题 & 关键词</th>
                  <th>标准回复</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {state.faqs.map((f) =>
                  editingFaq?.id === f.id ? (
                    <tr key={f.id}>
                      <td colSpan={5}>
                        <div className="inline-edit-panel">
                          <div className="row wrap">
                            <input
                              className="input"
                              style={{ width: 130 }}
                              value={editingFaq.category}
                              onChange={(e) =>
                                setEditingFaq({ ...editingFaq, category: e.target.value })
                              }
                            />
                            <input
                              className="input"
                              style={{ flex: 1 }}
                              value={editingFaq.question}
                              onChange={(e) =>
                                setEditingFaq({ ...editingFaq, question: e.target.value })
                              }
                            />
                            <input
                              className="input"
                              style={{ width: 220 }}
                              placeholder="关键词用 | 分隔"
                              value={editingFaq.keywordsStr}
                              onChange={(e) =>
                                setEditingFaq({ ...editingFaq, keywordsStr: e.target.value })
                              }
                            />
                          </div>
                          <div className="row">
                            <input
                              className="input"
                              value={editingFaq.answer}
                              onChange={(e) =>
                                setEditingFaq({ ...editingFaq, answer: e.target.value })
                              }
                            />
                            <button
                              className="btn primary"
                              onClick={() => {
                                void onSaveState({
                                  ...state,
                                  faqs: state.faqs.map((x) =>
                                    x.id === f.id
                                      ? {
                                          ...x,
                                          category: editingFaq.category.trim() || '默认分类',
                                          question: editingFaq.question.trim(),
                                          keywords: editingFaq.keywordsStr
                                            .split(/[|,\s，]+/)
                                            .map((s) => s.trim())
                                            .filter(Boolean),
                                          answer: editingFaq.answer.trim(),
                                        }
                                      : x,
                                  ),
                                });
                                setEditingFaq(null);
                                onNotify('已更新 FAQ');
                              }}
                            >
                              保存
                            </button>
                            <button className="btn" onClick={() => setEditingFaq(null)}>
                              取消
                            </button>
                          </div>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    <tr key={f.id}>
                      <td>
                        <input
                          type="checkbox"
                          checked={f.enabled}
                          onChange={(e) =>
                            void onSaveState({
                              ...state,
                              faqs: state.faqs.map((x) =>
                                x.id === f.id ? { ...x, enabled: e.target.checked } : x,
                              ),
                            })
                          }
                        />
                      </td>
                      <td>
                        <span className="tag">{f.category}</span>
                      </td>
                      <td>
                        <div>{f.question}</div>
                        <div className="muted">{f.keywords.join(' | ')}</div>
                      </td>
                      <td>{f.answer}</td>
                      <td>
                        <div className="row wrap">
                          <button
                            className="btn"
                            onClick={() =>
                              setEditingFaq({
                                id: f.id,
                                category: f.category,
                                question: f.question,
                                keywordsStr: f.keywords.join(' | '),
                                answer: f.answer,
                              })
                            }
                          >
                            编辑
                          </button>
                          <button
                            className="btn amber"
                            title="将该问题加入暖场库供下次提问暖场"
                            onClick={() =>
                              void addQuestionToWarmup(f.question, [f.category], f.category)
                            }
                          >
                            +加暖场
                          </button>
                          <button
                            className="btn danger"
                            onClick={() =>
                              void onSaveState({
                                ...state,
                                faqs: state.faqs.filter((x) => x.id !== f.id),
                              })
                            }
                          >
                            删除
                          </button>
                        </div>
                      </td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {section === 'products' && (
        <>
          <div className="card">
            <div className="between" style={{ flexWrap: 'wrap' }}>
              <strong>新增结构化商品参数（1/2/3号链接 · 尺寸 / 材质 / 颜色 / 快递 / 发货地 / 包邮 / 安装）</strong>
              <div className="row wrap">
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    const tpl = buildBlankProductLinkTemplate(suggestNextLinkNo(state.products));
                    void navigator.clipboard?.writeText(tpl);
                    onNotify('已复制空白链接参数模板');
                  }}
                >
                  复制空白模板
                </button>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => setShowTemplateImport((prev) => !prev)}
                >
                  {showTemplateImport ? '收起模板导入' : '粘贴模板批量导入'}
                </button>
              </div>
            </div>
            <div className="chip-row">
              {RECOMMENDED_LINK_KNOWLEDGE_FIELDS.map((field) => (
                <span key={field.key} className="tag q" title={field.tip}>
                  {field.label}：{field.example}
                </span>
              ))}
            </div>
            {showTemplateImport && (
              <div className="subbox">
                <div className="between" style={{ flexWrap: 'wrap' }}>
                  <strong>粘贴填好的链接模板文本（多个链接用 --- 分隔）</strong>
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
                    填入示例框架
                  </button>
                </div>
                <textarea
                  className="textarea"
                  value={templatePasteText}
                  onChange={(e) => setTemplatePasteText(e.target.value)}
                  placeholder="粘贴填好的模板文本后点击下方导入..."
                />
                <div className="row" style={{ justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => {
                      const drafts = parseProductLinkTemplates(templatePasteText);
                      if (drafts.length === 0) {
                        onNotify('未识别到有效的链接模板内容', true);
                        return;
                      }
                      const nextProducts = [...state.products];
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
                        } else {
                          nextProducts.unshift({
                            ...draft,
                            id: generateId('prod'),
                            enabled: true,
                          });
                        }
                      }
                      setTemplatePasteText('');
                      setShowTemplateImport(false);
                      void onSaveState({ ...state, products: nextProducts });
                      onNotify(`已识别并保存 ${drafts.length} 个链接商品参数`);
                    }}
                  >
                    识别并导入
                  </button>
                </div>
              </div>
            )}
            <div className="chip-row">
              {['1号链接', '2号链接', '3号链接', '4号链接'].map((linkLabel) => (
                <button
                  key={linkLabel}
                  type="button"
                  className={`chip ${newProd.linkNo === linkLabel ? 'active' : ''}`}
                  onClick={() => setNewProd({ ...newProd, linkNo: linkLabel })}
                >
                  + {linkLabel}
                </button>
              ))}
              <button
                type="button"
                className="chip"
                onClick={() =>
                  setNewProd({ ...newProd, linkNo: suggestNextLinkNo(state.products) })
                }
              >
                自动顺延 ({suggestNextLinkNo(state.products)})
              </button>
            </div>
            {renderProductFields(newProd, (patch) => setNewProd({ ...newProd, ...patch }))}
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button
                className="btn primary"
                onClick={() => {
                  if (!newProd.name.trim()) {
                    onNotify('请先填写商品名称', true);
                    return;
                  }
                  const nextProd: ProductItem = {
                    ...newProd,
                    id: generateId('prod'),
                    linkNo: newProd.linkNo.trim() || suggestNextLinkNo(state.products),
                    name: newProd.name.trim(),
                    priceInfo: newProd.priceInfo.trim() || '以小黄车实际到手价为准',
                    enabled: true,
                  };
                  setNewProd(emptyProductDraft(suggestNextLinkNo([nextProd, ...state.products])));
                  void onSaveState({ ...state, products: [nextProd, ...state.products] });
                  onNotify('已添加结构化商品参数');
                }}
              >
                添加商品参数
              </button>
            </div>
          </div>

          {state.products.map((p) =>
            editingProd?.id === p.id ? (
              <div key={p.id} className="inline-edit-panel">
                <div className="between">
                  <strong>正在编辑：[{p.linkNo}] {p.name}</strong>
                  <div className="row">
                    <button
                      className="btn primary"
                      onClick={() => {
                        void onSaveState({
                          ...state,
                          products: state.products.map((x) =>
                            x.id === p.id ? editingProd : x,
                          ),
                        });
                        setEditingProd(null);
                        onNotify('商品参数已更新');
                      }}
                    >
                      保存修改
                    </button>
                    <button className="btn" onClick={() => setEditingProd(null)}>
                      取消
                    </button>
                  </div>
                </div>
                {renderProductFields(editingProd, (patch) =>
                  setEditingProd({ ...editingProd, ...patch }),
                )}
              </div>
            ) : (
              <div key={p.id} className="card">
                <div className="between">
                  <div className="row wrap">
                    <input
                      type="checkbox"
                      checked={p.enabled}
                      onChange={(e) =>
                        void onSaveState({
                          ...state,
                          products: state.products.map((x) =>
                            x.id === p.id ? { ...x, enabled: e.target.checked } : x,
                          ),
                        })
                      }
                    />
                    <strong>
                      [{p.linkNo}] {p.name}
                    </strong>
                    {p.productType && <span className="tag">{p.productType}</span>}
                    {(() => {
                      const missing = getProductMissingRecommendedFields(p);
                      return missing.length > 0 ? (
                        <span className="tag amber">建议补充：{missing.join(' / ')}</span>
                      ) : (
                        <span className="tag ok">核心字段齐全</span>
                      );
                    })()}
                  </div>
                  <div className="row wrap">
                    <button
                      className="btn"
                      onClick={() => {
                        const draft = duplicateProductForNextLink(p, state.products);
                        const nextProd: ProductItem = {
                          ...draft,
                          id: generateId('prod'),
                          enabled: true,
                        };
                        void onSaveState({ ...state, products: [nextProd, ...state.products] });
                        setEditingProd(nextProd);
                        onNotify(`已复制为 ${nextProd.linkNo}，请修改差异项后保存`);
                      }}
                    >
                      复制为下一链接
                    </button>
                    <button
                      className="btn"
                      onClick={() => {
                        void navigator.clipboard?.writeText(formatProductAsTemplateText(p));
                        onNotify(`已复制「${p.linkNo}」模板文本`);
                      }}
                    >
                      复制模板
                    </button>
                    <button className="btn" onClick={() => setEditingProd({ ...p })}>
                      编辑参数
                    </button>
                    <button
                      className="btn danger"
                      onClick={() =>
                        void onSaveState({
                          ...state,
                          products: state.products.filter((x) => x.id !== p.id),
                        })
                      }
                    >
                      删除
                    </button>
                  </div>
                </div>
                <div className="grid-3" style={{ flex: 'none' }}>
                  {p.material && (
                    <div className="muted">
                      <strong>材质：</strong>
                      {p.material}
                    </div>
                  )}
                  {p.dimensions && (
                    <div className="muted">
                      <strong>尺寸：</strong>
                      {p.dimensions}
                    </div>
                  )}
                  {p.colors && (
                    <div className="muted">
                      <strong>颜色：</strong>
                      {p.colors}
                    </div>
                  )}
                  {p.weightCapacity && (
                    <div className="muted">
                      <strong>承重：</strong>
                      {p.weightCapacity}
                    </div>
                  )}
                  {p.courier && (
                    <div className="muted">
                      <strong>快递：</strong>
                      {p.courier}
                    </div>
                  )}
                  {p.shipFrom && (
                    <div className="muted">
                      <strong>发货地：</strong>
                      {p.shipFrom}
                    </div>
                  )}
                  {p.shipTime && (
                    <div className="muted">
                      <strong>时效：</strong>
                      {p.shipTime}
                    </div>
                  )}
                  {p.freeShipping && (
                    <div className="muted">
                      <strong>包邮：</strong>
                      {p.freeShipping}
                    </div>
                  )}
                  {p.installationInfo && (
                    <div className="muted">
                      <strong>安装：</strong>
                      {p.installationInfo}
                    </div>
                  )}
                  {p.afterSales && (
                    <div className="muted">
                      <strong>售后：</strong>
                      {p.afterSales}
                    </div>
                  )}
                  {p.priceInfo && (
                    <div className="muted">
                      <strong>价格：</strong>
                      {p.priceInfo}
                    </div>
                  )}
                </div>
                {p.sellingPoints && <div>卖点：{p.sellingPoints}</div>}
                {p.specs && <div className="muted">综合规格：{p.specs}</div>}
                {p.shippingInfo && <div className="muted">物流补充：{p.shippingInfo}</div>}
              </div>
            ),
          )}
        </>
      )}

      {section === 'knowledge' && (
        <>
          <div className="card">
            <div className="between" style={{ flexWrap: 'wrap' }}>
              <strong>新增知识库 / 资料库条目（品牌工艺、快递仓配、包邮安装与售后规则，直接注入 AI 提示词）</strong>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  const tpl = buildBlankProductLinkTemplate(suggestNextLinkNo(state.products));
                  void navigator.clipboard?.writeText(tpl);
                  onNotify('已复制链接参数模板');
                }}
              >
                复制链接参数模板
              </button>
            </div>
            <div className="chip-row">
              {KNOWLEDGE_DOC_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  className="chip active"
                  title={tpl.description}
                  onClick={() => {
                    setDocCat(tpl.category);
                    setDocTitle(tpl.title);
                    setDocTags(tpl.tags.join(' | '));
                    setDocContent(tpl.content);
                    onNotify(`已套用模板「${tpl.name}」`);
                  }}
                >
                  套用：{tpl.name}
                </button>
              ))}
            </div>
            <div className="row wrap">
              <input
                className="input"
                style={{ width: 150 }}
                placeholder="分类（如 快递物流）"
                value={docCat}
                onChange={(e) => setDocCat(e.target.value)}
              />
              <input
                className="input"
                style={{ flex: 1 }}
                placeholder="知识标题（如：华东华南发货仓与顺丰派送说明）"
                value={docTitle}
                onChange={(e) => setDocTitle(e.target.value)}
              />
              <input
                className="input"
                style={{ width: 240 }}
                placeholder="匹配标签（空格或|分隔）"
                value={docTags}
                onChange={(e) => setDocTags(e.target.value)}
              />
            </div>
            <textarea
              className="textarea"
              placeholder="详细知识内容（例如：广东佛山仓/浙江义乌仓就近发出，常规走大件专运/德邦/顺丰，偏远地区及具体运费以拍下页面为准...）"
              value={docContent}
              onChange={(e) => setDocContent(e.target.value)}
            />
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button
                className="btn primary"
                onClick={() => {
                  if (!docTitle.trim() || !docContent.trim()) {
                    onNotify('请填写知识标题与内容', true);
                    return;
                  }
                  const item: KnowledgeDocItem = {
                    id: generateId('doc'),
                    category: docCat.trim() || '通用知识',
                    title: docTitle.trim(),
                    tags: docTags
                      .split(/[|,\s，]+/)
                      .map((s) => s.trim())
                      .filter(Boolean),
                    content: docContent.trim(),
                    enabled: true,
                  };
                  setDocTitle('');
                  setDocTags('');
                  setDocContent('');
                  void onSaveState({
                    ...state,
                    knowledgeDocs: [item, ...(state.knowledgeDocs || [])],
                  });
                  onNotify('已新增知识库条目');
                }}
              >
                添加到知识库
              </button>
            </div>
          </div>

          {(state.knowledgeDocs || []).map((doc) =>
            editingDoc?.id === doc.id ? (
              <div key={doc.id} className="inline-edit-panel">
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
                    style={{ width: 220 }}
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
                    className="btn primary"
                    onClick={() => {
                      void onSaveState({
                        ...state,
                        knowledgeDocs: (state.knowledgeDocs || []).map((d) =>
                          d.id === doc.id
                            ? {
                                ...d,
                                category: editingDoc.category.trim() || '通用知识',
                                title: editingDoc.title.trim(),
                                tags: editingDoc.tagsStr
                                  .split(/[|,\s，]+/)
                                  .map((s) => s.trim())
                                  .filter(Boolean),
                                content: editingDoc.content.trim(),
                              }
                            : d,
                        ),
                      });
                      setEditingDoc(null);
                      onNotify('知识库已更新');
                    }}
                  >
                    保存修改
                  </button>
                  <button className="btn" onClick={() => setEditingDoc(null)}>
                    取消
                  </button>
                </div>
              </div>
            ) : (
              <div key={doc.id} className="card">
                <div className="between">
                  <div className="row wrap">
                    <input
                      type="checkbox"
                      checked={doc.enabled}
                      onChange={(e) =>
                        void onSaveState({
                          ...state,
                          knowledgeDocs: (state.knowledgeDocs || []).map((d) =>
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
                  <div className="row">
                    <button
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
                      className="btn danger"
                      onClick={() =>
                        void onSaveState({
                          ...state,
                          knowledgeDocs: (state.knowledgeDocs || []).filter((d) => d.id !== doc.id),
                        })
                      }
                    >
                      删除
                    </button>
                  </div>
                </div>
                <div style={{ lineHeight: 1.55 }}>{doc.content}</div>
              </div>
            ),
          )}
        </>
      )}

      {section === 'warmups' && (
        <>
          <div className="card">
            <strong>添加单条暖场话术（支持分类自定义，方便下次暖场自动轮换）</strong>
            <div className="row wrap">
              <input
                className="input"
                style={{ width: 150 }}
                placeholder="分类（如 材质/快递）"
                value={warmupCat}
                onChange={(e) => setWarmupCat(e.target.value)}
              />
              <input
                className="input"
                style={{ flex: 1 }}
                placeholder="输入暖场提问或引导话术（如：主播能近景看看香槟金和枪灰哪个更配奶油风吗？）"
                value={warmupText}
                onChange={(e) => setWarmupText(e.target.value)}
              />
              <button
                className="btn primary"
                style={{ flexShrink: 0 }}
                onClick={() => {
                  const txt = warmupText.trim();
                  if (!txt) return;
                  if (hasSimilarWarmup(state.warmups, txt)) {
                    onNotify('暖场库已存在相似话术');
                    return;
                  }
                  const nextItem: WarmupTopicItem = {
                    id: generateId('warmup'),
                    category: warmupCat.trim() || '暖场引导',
                    text: txt,
                    enabled: true,
                  };
                  setWarmupText('');
                  void onSaveState({ ...state, warmups: [nextItem, ...state.warmups] });
                  onNotify('已添加暖场话术');
                }}
              >
                添加一条
              </button>
            </div>
          </div>

          <div className="card">
            <div className="between">
              <strong>从今日观众高频问题添加到暖场话术 ({topQuestions.length})</strong>
              <button
                className="btn"
                disabled={loadingTopQ}
                onClick={() => void loadTopQuestions()}
              >
                {loadingTopQ ? '加载中...' : '刷新今日高频提问'}
              </button>
            </div>
            {topQuestions.length === 0 ? (
              <div className="muted">
                今日暂无观众提问统计（收到直播间弹幕后会自动聚合高频问题并显示在这里）。
              </div>
            ) : (
              topQuestions.slice(0, 12).map((q, idx) => {
                const exists = hasSimilarWarmup(state.warmups, q.text);
                return (
                  <div key={idx} className="subbox">
                    <div className="between" style={{ flexWrap: 'wrap' }}>
                      <div>
                        <strong>{q.text}</strong>
                        <div className="muted">
                          出现 {q.count} 次 · 话题：{q.topics.join('、') || '常规咨询'}
                        </div>
                      </div>
                      <div className="row">
                        <button
                          className="btn"
                          onClick={() => {
                            setWarmupCat(q.topics[0] || '高频暖场');
                            setWarmupText(q.text);
                            onNotify('已填入上方单条添加框，可修改后保存');
                          }}
                        >
                          微调再加
                        </button>
                        <button
                          className={`btn ${exists ? '' : 'amber'}`}
                          disabled={exists}
                          onClick={() => void addQuestionToWarmup(q.text, q.topics)}
                        >
                          {exists ? '已在暖场库' : '+ 一键加暖场'}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div className="card">
            <strong>批量添加客户兴趣暖场话题（每行一条，支持 `分类 | 话题`）</strong>
            <textarea
              className="textarea"
              value={warmupBulk}
              onChange={(e) => setWarmupBulk(e.target.value)}
              placeholder="材质实测 | 主播能现场演示一下岩板防不防刮、马鞍皮怎么擦吗？"
            />
            <div>
              <button
                className="btn primary"
                onClick={() => {
                  const parsed = parseWarmupText(warmupBulk);
                  if (parsed.length === 0) return;
                  setWarmupBulk('');
                  void onSaveState({ ...state, warmups: [...parsed, ...state.warmups] });
                  onNotify(`已添加 ${parsed.length} 条暖场话题`);
                }}
              >
                批量添加到暖场库
              </button>
            </div>
          </div>

          <div className="card">
            <div className="between" style={{ flexWrap: 'wrap' }}>
              <strong>暖场分组快速筛选与批量管理 ({displayedWarmups.length} / {state.warmups.length} 条)</strong>
              {warmupGroupFilter && (
                <div className="row">
                  <button
                    className="btn success"
                    onClick={() =>
                      void onSaveState({
                        ...state,
                        warmups: state.warmups.map((x) =>
                          (x.category || '默认分组').trim() === warmupGroupFilter
                            ? { ...x, enabled: true }
                            : x,
                        ),
                      })
                    }
                  >
                    启用「{warmupGroupFilter}」整组
                  </button>
                  <button
                    className="btn"
                    onClick={() =>
                      void onSaveState({
                        ...state,
                        warmups: state.warmups.map((x) =>
                          (x.category || '默认分组').trim() === warmupGroupFilter
                            ? { ...x, enabled: false }
                            : x,
                        ),
                      })
                    }
                  >
                    停用整组
                  </button>
                </div>
              )}
            </div>
            <div className="chip-row">
              <button
                type="button"
                className={`chip amber ${!warmupGroupFilter ? 'active' : ''}`}
                onClick={() => setWarmupGroupFilter('')}
              >
                全部分组 ({state.warmups.length})
              </button>
              {warmupGroups.map((g) => (
                <button
                  key={g.name}
                  type="button"
                  className={`chip amber ${warmupGroupFilter === g.name ? 'active' : ''}`}
                  onClick={() => setWarmupGroupFilter(g.name)}
                >
                  {g.name} ({g.enabled}/{g.total})
                </button>
              ))}
            </div>

            {displayedWarmups.map((w: WarmupTopicItem) =>
              editingWarmup?.id === w.id ? (
                <div key={w.id} className="inline-edit-panel">
                  <div className="row wrap">
                    <input
                      className="input"
                      style={{ width: 150 }}
                      value={editingWarmup.category}
                      onChange={(e) =>
                        setEditingWarmup({ ...editingWarmup, category: e.target.value })
                      }
                    />
                    <input
                      className="input"
                      style={{ flex: 1 }}
                      value={editingWarmup.text}
                      onChange={(e) => setEditingWarmup({ ...editingWarmup, text: e.target.value })}
                    />
                    <button
                      className="btn primary"
                      onClick={() => {
                        void onSaveState({
                          ...state,
                          warmups: state.warmups.map((x) =>
                            x.id === w.id
                              ? {
                                  ...editingWarmup,
                                  category: editingWarmup.category.trim() || '暖场引导',
                                  text: editingWarmup.text.trim(),
                                }
                              : x,
                          ),
                        });
                        setEditingWarmup(null);
                        onNotify('暖场话术已更新');
                      }}
                    >
                      保存
                    </button>
                    <button className="btn" onClick={() => setEditingWarmup(null)}>
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                <div key={w.id} className="subbox">
                  <div className="between">
                    <div className="row">
                      <input
                        type="checkbox"
                        checked={w.enabled}
                        onChange={(e) =>
                          void onSaveState({
                            ...state,
                            warmups: state.warmups.map((x) =>
                              x.id === w.id ? { ...x, enabled: e.target.checked } : x,
                            ),
                          })
                        }
                      />
                      <span className="tag">{w.category}</span>
                    </div>
                    <div className="row">
                      <button className="btn" onClick={() => setEditingWarmup({ ...w })}>
                        编辑
                      </button>
                      <button
                        className="btn danger"
                        onClick={() =>
                          void onSaveState({
                            ...state,
                            warmups: state.warmups.filter((x) => x.id !== w.id),
                          })
                        }
                      >
                        删除
                      </button>
                    </div>
                  </div>
                  <div>{w.text}</div>
                </div>
              ),
            )}
          </div>
        </>
      )}

      {section === 'scripts' && (
        <>
          <div className="card">
            <strong>添加常用快捷话术</strong>
            <div className="row">
              <input
                className="input"
                style={{ width: 150 }}
                placeholder="分类"
                value={scCat}
                onChange={(e) => setScCat(e.target.value)}
              />
              <input
                className="input"
                placeholder="话术标题"
                value={scTitle}
                onChange={(e) => setScTitle(e.target.value)}
              />
            </div>
            <div className="row">
              <input
                className="input"
                placeholder="话术内容"
                value={scContent}
                onChange={(e) => setScContent(e.target.value)}
              />
              <button
                className="btn primary"
                style={{ flexShrink: 0 }}
                onClick={() => {
                  if (!scTitle.trim() || !scContent.trim()) return;
                  const item: QuickScriptItem = {
                    id: generateId('sc'),
                    category: scCat.trim() || '常用话术',
                    title: scTitle.trim(),
                    content: scContent.trim(),
                    enabled: true,
                  };
                  setScTitle('');
                  setScContent('');
                  void onSaveState({ ...state, scripts: [item, ...state.scripts] });
                  onNotify('已添加快捷话术');
                }}
              >
                添加
              </button>
            </div>
          </div>

          <div className="card">
            {state.scripts.map((s) =>
              editingScript?.id === s.id ? (
                <div key={s.id} className="inline-edit-panel">
                  <div className="row">
                    <input
                      className="input"
                      style={{ width: 140 }}
                      value={editingScript.category}
                      onChange={(e) =>
                        setEditingScript({ ...editingScript, category: e.target.value })
                      }
                    />
                    <input
                      className="input"
                      value={editingScript.title}
                      onChange={(e) =>
                        setEditingScript({ ...editingScript, title: e.target.value })
                      }
                    />
                  </div>
                  <div className="row">
                    <input
                      className="input"
                      value={editingScript.content}
                      onChange={(e) =>
                        setEditingScript({ ...editingScript, content: e.target.value })
                      }
                    />
                    <button
                      className="btn primary"
                      onClick={() => {
                        void onSaveState({
                          ...state,
                          scripts: state.scripts.map((x) =>
                            x.id === s.id ? editingScript : x,
                          ),
                        });
                        setEditingScript(null);
                        onNotify('快捷话术已更新');
                      }}
                    >
                      保存
                    </button>
                    <button className="btn" onClick={() => setEditingScript(null)}>
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                <div key={s.id} className="subbox">
                  <div className="between">
                    <strong>
                      [{s.category}] {s.title}
                    </strong>
                    <div className="row">
                      <button className="btn" onClick={() => setEditingScript({ ...s })}>
                        编辑
                      </button>
                      <button
                        className="btn danger"
                        onClick={() =>
                          void onSaveState({
                            ...state,
                            scripts: state.scripts.filter((x) => x.id !== s.id),
                          })
                        }
                      >
                        删除
                      </button>
                    </div>
                  </div>
                  <div>{s.content}</div>
                </div>
              ),
            )}
          </div>
        </>
      )}

      {section === 'reminders' && (
        <>
          <div className="card">
            <strong>添加定时人工提醒规则（到点在控制台高亮提醒，人工确认后填入）</strong>
            <div className="row">
              <input
                className="input"
                placeholder="提醒标题（如：提醒口播2号链接岩板材质）"
                value={remTitle}
                onChange={(e) => setRemTitle(e.target.value)}
              />
              <input
                className="input"
                style={{ width: 110 }}
                type="number"
                min={1}
                value={remMin}
                onChange={(e) => setRemMin(Math.max(1, Number(e.target.value) || 5))}
              />
              <span className="muted">分钟/次</span>
            </div>
            <div className="row">
              <input
                className="input"
                placeholder="提醒填入的话术内容"
                value={remContent}
                onChange={(e) => setRemContent(e.target.value)}
              />
              <button
                className="btn primary"
                style={{ flexShrink: 0 }}
                onClick={() => {
                  if (!remTitle.trim() || !remContent.trim()) return;
                  const rule: ReminderRule = {
                    id: generateId('rem'),
                    title: remTitle.trim(),
                    content: remContent.trim(),
                    intervalMinutes: remMin,
                    enabled: true,
                  };
                  setRemTitle('');
                  setRemContent('');
                  void onSaveState({ ...state, reminders: [rule, ...state.reminders] });
                  onNotify('已添加定时提醒');
                }}
              >
                添加提醒
              </button>
            </div>
          </div>

          <div className="card">
            {state.reminders.map((r) =>
              editingReminder?.id === r.id ? (
                <div key={r.id} className="inline-edit-panel">
                  <div className="row">
                    <input
                      className="input"
                      value={editingReminder.title}
                      onChange={(e) =>
                        setEditingReminder({ ...editingReminder, title: e.target.value })
                      }
                    />
                    <input
                      className="input"
                      style={{ width: 90 }}
                      type="number"
                      min={1}
                      value={editingReminder.intervalMinutes}
                      onChange={(e) =>
                        setEditingReminder({
                          ...editingReminder,
                          intervalMinutes: Math.max(1, Number(e.target.value) || 5),
                        })
                      }
                    />
                    <span className="muted">分钟</span>
                  </div>
                  <div className="row">
                    <input
                      className="input"
                      value={editingReminder.content}
                      onChange={(e) =>
                        setEditingReminder({ ...editingReminder, content: e.target.value })
                      }
                    />
                    <button
                      className="btn primary"
                      onClick={() => {
                        void onSaveState({
                          ...state,
                          reminders: state.reminders.map((x) =>
                            x.id === r.id ? editingReminder : x,
                          ),
                        });
                        setEditingReminder(null);
                        onNotify('定时提醒已更新');
                      }}
                    >
                      保存
                    </button>
                    <button className="btn" onClick={() => setEditingReminder(null)}>
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                <div key={r.id} className="subbox">
                  <div className="between">
                    <label className="row">
                      <input
                        type="checkbox"
                        checked={r.enabled}
                        onChange={(e) =>
                          void onSaveState({
                            ...state,
                            reminders: state.reminders.map((x) =>
                              x.id === r.id ? { ...x, enabled: e.target.checked } : x,
                            ),
                          })
                        }
                      />
                      <strong>
                        {r.title}（每 {r.intervalMinutes} 分钟）
                      </strong>
                    </label>
                    <div className="row">
                      <button className="btn" onClick={() => setEditingReminder({ ...r })}>
                        编辑
                      </button>
                      <button
                        className="btn danger"
                        onClick={() =>
                          void onSaveState({
                            ...state,
                            reminders: state.reminders.filter((x) => x.id !== r.id),
                          })
                        }
                      >
                        删除
                      </button>
                    </div>
                  </div>
                  <div>{r.content}</div>
                </div>
              ),
            )}
          </div>
        </>
      )}
      {section === 'bundle' && (
        <BundleTransferView
          state={state}
          onApplyState={onApplySyncedState}
          onNotify={onNotify}
        />
      )}
    </div>
  );
}
