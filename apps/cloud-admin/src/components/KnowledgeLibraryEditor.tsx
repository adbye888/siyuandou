import React, { useState } from 'react';
import {
  buildBlankProductLinkTemplate,
  duplicateProductForNextLink,
  formatProductAsTemplateText,
  generateId,
  getProductMissingRecommendedFields,
  KNOWLEDGE_DOC_TEMPLATES,
  parseProductLinkTemplates,
  RECOMMENDED_LINK_KNOWLEDGE_FIELDS,
  suggestNextLinkNo,
  type AssistantStateBundle,
  type KnowledgeDocItem,
  type ProductItem,
} from '@douyin-assistant/shared';

interface KnowledgeLibraryEditorProps {
  state: AssistantStateBundle;
  onChangeState: (next: AssistantStateBundle) => void;
  onNotify: (msg: string, err?: boolean) => void;
}

function emptyProductDraft(linkNo = '1号链接'): Omit<ProductItem, 'id' | 'enabled'> {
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
    specs: '',
    priceInfo: '',
    shippingInfo: '',
    sellingPoints: '',
  };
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
  onNotify,
}: KnowledgeLibraryEditorProps) {
  const [newProd, setNewProd] = useState<Omit<ProductItem, 'id' | 'enabled'>>(() =>
    emptyProductDraft(suggestNextLinkNo(state.products)),
  );
  const [editingProd, setEditingProd] = useState<ProductItem | null>(null);
  const [showImportPanel, setShowImportPanel] = useState(false);
  const [templatePasteText, setTemplatePasteText] = useState('');

  const [newDocCat, setNewDocCat] = useState('商品链接口径');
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

  const activeStoreName =
    state.stores.find((s) => s.id === state.activeStoreId)?.name || '默认店铺';

  const handleCopyText = async (text: string, label: string) => {
    const ok = await copyTextWithFallback(text);
    onNotify(ok ? `已复制「${label}」到剪贴板` : '浏览器未授权剪贴板，请手动选中复制', !ok);
  };

  const renderProductFields = (
    val: Omit<ProductItem, 'id' | 'enabled'>,
    onChange: (patch: Partial<ProductItem>) => void,
  ) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div className="row wrap">
        <input
          className="input"
          style={{ width: 120 }}
          placeholder="链接号（如 1号链接）"
          value={val.linkNo}
          onChange={(e) => onChange({ linkNo: e.target.value })}
        />
        <input
          className="input"
          style={{ flex: 1, minWidth: 200 }}
          placeholder="产品名称（如 实木餐边柜 / 轻奢衣帽架）"
          value={val.name}
          onChange={(e) => onChange({ name: e.target.value })}
        />
        <input
          className="input"
          style={{ width: 170 }}
          placeholder="产品品类（如 餐边柜 / 矮柜）"
          value={val.productType || ''}
          onChange={(e) => onChange({ productType: e.target.value })}
        />
        <input
          className="input"
          style={{ width: 220 }}
          placeholder="价格活动（如 券后以小黄车为准）"
          value={val.priceInfo}
          onChange={(e) => onChange({ priceInfo: e.target.value })}
        />
      </div>

      <div className="grid-3">
        <input
          className="input"
          placeholder="尺寸规格（如 长1.0/1.2/1.4/1.6米×深40cm×高1.75米）"
          value={val.dimensions || ''}
          onChange={(e) => onChange({ dimensions: e.target.value })}
        />
        <input
          className="input"
          placeholder="材质工艺（如 实木框架+1.2cm黑金岩板+电力滑轨）"
          value={val.material || ''}
          onChange={(e) => onChange({ material: e.target.value })}
        />
        <input
          className="input"
          placeholder="可选颜色（如 胡桃色/原木色/奶油白/中古风）"
          value={val.colors || ''}
          onChange={(e) => onChange({ colors: e.target.value })}
        />
        <input
          className="input"
          placeholder="发货快递（如 顺丰/德邦/大件物流送货上门）"
          value={val.courier || ''}
          onChange={(e) => onChange({ courier: e.target.value })}
        />
        <input
          className="input"
          placeholder="发货地（如 广东佛山仓现货直发）"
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
          placeholder="是否包邮（如 全国大部分包邮，新疆西藏内蒙按页补差）"
          value={val.freeShipping || ''}
          onChange={(e) => onChange({ freeShipping: e.target.value })}
        />
        <input
          className="input"
          placeholder="是否包安装（如 整装免安装 / 包送货入户+安装）"
          value={val.installationInfo || ''}
          onChange={(e) => onChange({ installationInfo: e.target.value })}
        />
        <input
          className="input"
          placeholder="售后质保（如 签收破损免费补发）"
          value={val.afterSales || ''}
          onChange={(e) => onChange({ afterSales: e.target.value })}
        />
      </div>

      <div className="grid-2">
        <input
          className="input"
          placeholder="核心卖点（如 带灯带、触摸开关、洞洞板收纳）"
          value={val.sellingPoints}
          onChange={(e) => onChange({ sellingPoints: e.target.value })}
        />
        <input
          className="input"
          placeholder="承重 / 综合规格补充"
          value={val.weightCapacity || val.specs}
          onChange={(e) => onChange({ weightCapacity: e.target.value, specs: e.target.value })}
        />
      </div>
      <input
        className="input"
        placeholder="物流 / 送货上楼补充说明"
        value={val.shippingInfo}
        onChange={(e) => onChange({ shippingInfo: e.target.value })}
      />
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
    onChangeState({ ...state, products: nextProducts });
    setTemplatePasteText('');
    setShowImportPanel(false);
    onNotify(
      `已解析导入：新增 ${added} 个链接、更新 ${updated} 个链接。请点击右上角「保存并立即远程下发给员工」`,
    );
  };

  return (
    <div className="card">
      <div className="between" style={{ flexWrap: 'wrap' }}>
        <div>
          <strong>
            知识库与链接参数模板管理（当前编辑：{activeStoreName} · 商品 {state.products.length} 个 ·
            知识 {state.knowledgeDocs.length} 条）
          </strong>
          <div className="muted">
            每个链接填写越完整，AI 答疑与暖场就越精准，不会乱编价格、尺寸、快递、是否包邮或安装政策。修改后记得点右上角「保存并立即远程下发给员工」。
          </div>
        </div>
        <div className="row wrap">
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
      </div>

      {/* Suggested Fields Checklist */}
      <div className="subbox">
        <strong>建议每个商品链接都填齐的 10 项核心信息（AI 回答精准度关键依据）</strong>
        <div className="chip-row">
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
      </div>

      {/* Paste & Parse Multi-link Template */}
      {showImportPanel && (
        <div className="subbox" style={{ borderLeftColor: '#2ebd74' }}>
          <div className="between" style={{ flexWrap: 'wrap' }}>
            <strong>粘贴填好的 1号 / 2号 / 3号链接模板文本（多个链接用 --- 分隔即可一次导入）</strong>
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
            style={{ minHeight: 170 }}
            value={templatePasteText}
            onChange={(e) => setTemplatePasteText(e.target.value)}
            placeholder="点击上方「复制空白模板」或「填入 1号+2号示例框架」，填好每个链接的产品、尺寸、材质、颜色、快递、发货地、是否包邮、是否包安装后点击识别导入..."
          />
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn success" onClick={handleImportTemplateText}>
              识别并导入到商品链接库
            </button>
          </div>
        </div>
      )}

      {/* Quick Link No & Add Product Form */}
      <div className="subbox">
        <div className="between" style={{ flexWrap: 'wrap' }}>
          <strong>按链接号新增商品参数（1号 / 2号 / 3号等）</strong>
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

        {renderProductFields(newProd, (patch) => setNewProd((prev) => ({ ...prev, ...patch })))}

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
              onChangeState({ ...state, products: nextProducts });
              setNewProd(emptyProductDraft(suggestNextLinkNo(nextProducts)));
              onNotify(`已添加「${item.linkNo} · ${item.name}」，点击右上角保存并下发`);
            }}
          >
            + 添加到商品链接库
          </button>
        </div>
      </div>

      {/* Existing Product Link List */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {state.products.map((prod) => {
          const missing = getProductMissingRecommendedFields(prod);
          if (editingProd?.id === prod.id) {
            return (
              <div key={prod.id} className="subbox" style={{ borderLeftColor: '#f59e0b' }}>
                <div className="between" style={{ flexWrap: 'wrap' }}>
                  <strong>
                    正在编辑：[{prod.linkNo}] {prod.name}
                  </strong>
                  <div className="row">
                    <button
                      type="button"
                      className="btn primary"
                      onClick={() => {
                        onChangeState({
                          ...state,
                          products: state.products.map((x) => (x.id === prod.id ? editingProd : x)),
                        });
                        setEditingProd(null);
                        onNotify('已更新商品参数草稿，记得点右上角保存并下发');
                      }}
                    >
                      完成编辑
                    </button>
                    <button type="button" className="btn" onClick={() => setEditingProd(null)}>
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
            <div key={prod.id} className="subbox">
              <div className="between" style={{ flexWrap: 'wrap' }}>
                <div className="row wrap">
                  <input
                    type="checkbox"
                    checked={prod.enabled}
                    onChange={(e) =>
                      onChangeState({
                        ...state,
                        products: state.products.map((x) =>
                          x.id === prod.id ? { ...x, enabled: e.target.checked } : x,
                        ),
                      })
                    }
                  />
                  <span className="tag q">{prod.linkNo || '未设链接'}</span>
                  <strong>{prod.name}</strong>
                  {prod.productType && <span className="tag">{prod.productType}</span>}
                  {missing.length === 0 ? (
                    <span className="tag ok">核心字段已齐全</span>
                  ) : (
                    <span className="tag amber" title={`建议补充：${missing.join('、')}`}>
                      建议补充：{missing.join(' / ')}
                    </span>
                  )}
                </div>
                <div className="row wrap">
                  <button
                    type="button"
                    className="btn"
                    title="带入物流/材质/颜色等共享信息，快速复制为下一个链接"
                    onClick={() => {
                      const draft = duplicateProductForNextLink(prod, state.products);
                      const created: ProductItem = {
                        ...draft,
                        id: generateId('prod'),
                        enabled: true,
                      };
                      onChangeState({ ...state, products: [created, ...state.products] });
                      setEditingProd(created);
                      onNotify(`已复制为「${created.linkNo}」，可直接修改差异参数`);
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
                      onChangeState({
                        ...state,
                        products: state.products.filter((x) => x.id !== prod.id),
                      })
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
              </div>
              {(prod.priceInfo || prod.afterSales || prod.sellingPoints) && (
                <div className="muted">
                  {prod.priceInfo ? `价格：${prod.priceInfo} ` : ''}
                  {prod.afterSales ? `｜售后：${prod.afterSales} ` : ''}
                  {prod.sellingPoints ? `｜卖点：${prod.sellingPoints}` : ''}
                </div>
              )}
            </div>
          );
        })}
        {state.products.length === 0 && (
          <div className="muted">
            当前店铺暂无商品链接参数。建议点击上方「+ 1号链接」「复制空白模板」逐个补齐。
          </div>
        )}
      </div>

      {/* Knowledge Docs + Quick Templates */}
      <div className="subbox">
        <div className="between" style={{ flexWrap: 'wrap' }}>
          <strong>通用知识库与直播口径文档 ({state.knowledgeDocs.length} 条)</strong>
          <span className="muted">一键套用下方模板，或复制模板发给运营/客服填写后粘回</span>
        </div>

        <div className="chip-row">
          {KNOWLEDGE_DOC_TEMPLATES.map((tpl) => (
            <div key={tpl.id} className="row" style={{ gap: 4 }}>
              <button
                type="button"
                className="chip active"
                title={tpl.description}
                onClick={() => {
                  setNewDocCat(tpl.category);
                  setNewDocTitle(tpl.title);
                  setNewDocTags(tpl.tags.join(' | '));
                  setNewDocContent(tpl.content);
                  onNotify(`已把模板「${tpl.name}」填入下方输入框，请按实际修改后点添加`);
                }}
              >
                套用：{tpl.name}
              </button>
              <button
                type="button"
                className="chip"
                onClick={() =>
                  void handleCopyText(
                    `标题：${tpl.title}\n分类：${tpl.category}\n标签：${tpl.tags.join('|')}\n内容：\n${tpl.content}`,
                    tpl.name,
                  )
                }
              >
                复制
              </button>
            </div>
          ))}
        </div>

        <div className="row wrap">
          <input
            className="input"
            style={{ width: 150 }}
            placeholder="知识分类"
            value={newDocCat}
            onChange={(e) => setNewDocCat(e.target.value)}
          />
          <input
            className="input"
            style={{ flex: 1, minWidth: 220 }}
            placeholder="知识标题（如：1/2/3号链接区别与包邮安装规则）"
            value={newDocTitle}
            onChange={(e) => setNewDocTitle(e.target.value)}
          />
          <input
            className="input"
            style={{ width: 220 }}
            placeholder="匹配标签（用 | 或空格分隔）"
            value={newDocTags}
            onChange={(e) => setNewDocTags(e.target.value)}
          />
        </div>
        <textarea
          className="textarea"
          placeholder="知识详情内容（AI 将严格依据这里和上方商品链接参数作答）..."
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
                category: newDocCat.trim() || '远程下发知识',
                title: newDocTitle.trim(),
                tags: newDocTags
                  .split(/[|｜,，、\s]+/)
                  .map((x) => x.trim())
                  .filter(Boolean),
                content: newDocContent.trim(),
                enabled: true,
              };
              onChangeState({
                ...state,
                knowledgeDocs: [doc, ...state.knowledgeDocs],
              });
              setNewDocTitle('');
              setNewDocTags('');
              setNewDocContent('');
              onNotify('已添加至团队草稿，点击右上角「保存并立即远程下发给员工」即可生效');
            }}
          >
            + 添加知识库条目
          </button>
        </div>

        {state.knowledgeDocs.map((doc) =>
          editingDoc?.id === doc.id ? (
            <div key={doc.id} className="subbox" style={{ borderLeftColor: '#f59e0b' }}>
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
                  type="button"
                  className="btn primary"
                  onClick={() => {
                    onChangeState({
                      ...state,
                      knowledgeDocs: state.knowledgeDocs.map((d) =>
                        d.id === doc.id
                          ? {
                              ...d,
                              category: editingDoc.category.trim() || '远程下发知识',
                              title: editingDoc.title.trim(),
                              tags: editingDoc.tagsStr
                                .split(/[|｜,，、\s]+/)
                                .map((x) => x.trim())
                                .filter(Boolean),
                              content: editingDoc.content.trim(),
                            }
                          : d,
                      ),
                    });
                    setEditingDoc(null);
                    onNotify('已更新知识库草稿，记得点右上角保存并下发');
                  }}
                >
                  完成编辑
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
                      onChangeState({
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
                      onChangeState({
                        ...state,
                        knowledgeDocs: state.knowledgeDocs.filter((d) => d.id !== doc.id),
                      })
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
      </div>
    </div>
  );
}
