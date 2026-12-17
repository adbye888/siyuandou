import React, { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Pencil,
  Plus,
  RotateCcw,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import {
  PRODUCT_QUICK_TAG_FIELDS,
  PRODUCT_QUICK_TAG_FIELD_MAP,
  type ProductFieldQuickTagsMap,
  type ProductQuickTagFieldKey,
} from '../productQuickTags';

interface QuickTagManagerModalProps {
  open: boolean;
  initialFieldKey?: ProductQuickTagFieldKey;
  quickTags: ProductFieldQuickTagsMap;
  saving?: boolean;
  onClose: () => void;
  onUpdateFieldTags: (
    fieldKey: ProductQuickTagFieldKey,
    nextTags: string[],
    successMessage?: string,
  ) => Promise<boolean>;
  onResetTags: (fieldKey?: ProductQuickTagFieldKey) => Promise<boolean>;
}

export function QuickTagManagerModal({
  open,
  initialFieldKey = 'shipFrom',
  quickTags,
  saving = false,
  onClose,
  onUpdateFieldTags,
  onResetTags,
}: QuickTagManagerModalProps) {
  const [activeField, setActiveField] = useState<ProductQuickTagFieldKey>(initialFieldKey);
  const [batchInput, setBatchInput] = useState('');
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editingText, setEditingText] = useState('');

  useEffect(() => {
    if (open) {
      setActiveField(initialFieldKey || 'shipFrom');
      setEditingIndex(null);
      setEditingText('');
      setBatchInput('');
    }
  }, [open, initialFieldKey]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (editingIndex !== null) {
          setEditingIndex(null);
          setEditingText('');
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, editingIndex, onClose]);

  if (!open) return null;

  const fieldMeta = PRODUCT_QUICK_TAG_FIELD_MAP[activeField];
  const currentTags = quickTags[activeField] || [];

  const handleBatchAdd = async () => {
    const incoming = batchInput
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (incoming.length === 0) return;
    const merged = [...currentTags];
    let addedCount = 0;
    for (const item of incoming) {
      const clean = item.slice(0, 160);
      if (clean && !merged.includes(clean)) {
        merged.push(clean);
        addedCount += 1;
      }
    }
    if (addedCount === 0) {
      setBatchInput('');
      return;
    }
    const ok = await onUpdateFieldTags(
      activeField,
      merged,
      `已向「${fieldMeta.label}」添加 ${addedCount} 个快捷标签`,
    );
    if (ok) setBatchInput('');
  };

  const handleCommitEdit = async (idx: number) => {
    const clean = editingText.trim().slice(0, 160);
    if (!clean) return;
    const next = currentTags.map((t, i) => (i === idx ? clean : t));
    const deduped = [...new Set(next)];
    const ok = await onUpdateFieldTags(activeField, deduped, `已更新「${fieldMeta.label}」标签`);
    if (ok) {
      setEditingIndex(null);
      setEditingText('');
    }
  };

  const handleMove = async (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= currentTags.length) return;
    const next = [...currentTags];
    [next[idx], next[target]] = [next[target], next[idx]];
    await onUpdateFieldTags(activeField, next, `已调整「${fieldMeta.label}」排序`);
  };

  const handleDelete = async (idx: number) => {
    const removed = currentTags[idx];
    const next = currentTags.filter((_, i) => i !== idx);
    await onUpdateFieldTags(activeField, next, `已删除「${removed}」`);
  };

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card qt-manager-modal" role="dialog" aria-modal="true">
        <div className="modal-head">
          <div className="modal-title-group">
            <div className="modal-icon">
              <Tag size={17} />
            </div>
            <div>
              <strong>商品参数常用快捷标签维护</strong>
              <span className="muted">
                修改实时保存到云端服务器，所有管理员共享；仅影响后台录入体验，无需更新员工插件
              </span>
            </div>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <button
              type="button"
              className="btn"
              disabled={saving}
              onClick={() => {
                if (window.confirm('确认将全部 14 个商品参数字段的快捷标签恢复为系统默认模板？')) {
                  void onResetTags();
                }
              }}
            >
              <RotateCcw size={12} />
              <span>全部恢复默认</span>
            </button>
            <button type="button" className="btn" onClick={onClose}>
              <X size={14} />
              <span>关闭</span>
            </button>
          </div>
        </div>

        <div className="qt-manager-body">
          <div className="qt-manager-nav">
            {PRODUCT_QUICK_TAG_FIELDS.map((field) => {
              const count = quickTags[field.key]?.length || 0;
              return (
                <button
                  key={field.key}
                  type="button"
                  className={`qt-manager-nav-btn ${activeField === field.key ? 'active' : ''}`}
                  onClick={() => {
                    setActiveField(field.key);
                    setEditingIndex(null);
                    setEditingText('');
                  }}
                >
                  <span>{field.label}</span>
                  <span className="qt-manager-badge">{count}</span>
                </button>
              );
            })}
          </div>

          <div className="qt-manager-editor">
            <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
              <div>
                <strong>{fieldMeta.label}</strong>
                <span className="muted" style={{ marginLeft: 8 }}>
                  当前 {currentTags.length} 个常用标签 · {fieldMeta.placeholder}
                </span>
              </div>
              <button
                type="button"
                className="btn"
                disabled={saving}
                onClick={() => void onResetTags(activeField)}
              >
                <RotateCcw size={12} />
                <span>恢复此项默认</span>
              </button>
            </div>

            <div className="qt-manager-add-box">
              <textarea
                className="textarea"
                style={{ minHeight: 58 }}
                placeholder={`输入要添加到「${fieldMeta.label}」的常用标签（支持一次粘贴多行批量添加）...`}
                value={batchInput}
                onChange={(e) => setBatchInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !batchInput.includes('\n')) {
                    e.preventDefault();
                    void handleBatchAdd();
                  }
                }}
              />
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="muted">单条回车可直接保存，多行文本点右侧按钮批量新增</span>
                <button
                  type="button"
                  className="btn primary"
                  disabled={!batchInput.trim() || saving}
                  onClick={() => void handleBatchAdd()}
                >
                  <Plus size={12} />
                  <span>{saving ? '保存中...' : '添加标签'}</span>
                </button>
              </div>
            </div>

            <div className="qt-manager-list">
              {currentTags.length === 0 ? (
                <div className="muted" style={{ padding: 12 }}>
                  当前字段暂无快捷标签，请从上方添加或点击“恢复此项默认”。
                </div>
              ) : (
                currentTags.map((tag, idx) => (
                  <div key={`${tag}_${idx}`} className="qt-manager-item">
                    <span className="qt-manager-idx">{idx + 1}</span>
                    {editingIndex === idx ? (
                      <input
                        className="input"
                        style={{ flex: 1 }}
                        value={editingText}
                        onChange={(e) => setEditingText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleCommitEdit(idx);
                          }
                        }}
                        autoFocus
                      />
                    ) : (
                      <span className="qt-manager-text">{tag}</span>
                    )}

                    <div className="row" style={{ gap: 4, flex: '0 0 auto' }}>
                      {editingIndex === idx ? (
                        <>
                          <button
                            type="button"
                            className="btn success"
                            disabled={saving || !editingText.trim()}
                            onClick={() => void handleCommitEdit(idx)}
                          >
                            <Check size={12} />
                            <span>保存</span>
                          </button>
                          <button
                            type="button"
                            className="btn"
                            onClick={() => {
                              setEditingIndex(null);
                              setEditingText('');
                            }}
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="btn"
                            disabled={idx === 0 || saving}
                            onClick={() => void handleMove(idx, -1)}
                            title="上移"
                          >
                            <ArrowUp size={12} />
                          </button>
                          <button
                            type="button"
                            className="btn"
                            disabled={idx === currentTags.length - 1 || saving}
                            onClick={() => void handleMove(idx, 1)}
                            title="下移"
                          >
                            <ArrowDown size={12} />
                          </button>
                          <button
                            type="button"
                            className="btn"
                            disabled={saving}
                            onClick={() => {
                              setEditingIndex(idx);
                              setEditingText(tag);
                            }}
                            title="编辑此标签"
                          >
                            <Pencil size={12} />
                          </button>
                          <button
                            type="button"
                            className="btn danger"
                            disabled={saving}
                            onClick={() => void handleDelete(idx)}
                            title="删除此标签"
                          >
                            <Trash2 size={12} />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
