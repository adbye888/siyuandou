import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Plus, Settings2, Trash2, X } from 'lucide-react';
import {
  applyQuickTagValue,
  type ProductQuickTagFieldKey,
} from '../productQuickTags';

interface QuickTagFieldInputProps {
  fieldKey: ProductQuickTagFieldKey;
  label: string;
  value: string;
  placeholder: string;
  tags: string[];
  joiner: string;
  onChange: (nextValue: string) => void;
  onAddTag: (fieldKey: ProductQuickTagFieldKey, tag: string) => Promise<boolean> | boolean;
  onRemoveTag: (fieldKey: ProductQuickTagFieldKey, tag: string) => Promise<boolean> | boolean;
  onOpenManager: (fieldKey: ProductQuickTagFieldKey) => void;
}

interface PopoverCoords {
  left: number;
  width: number;
  top?: number;
  bottom?: number;
  maxHeight: number;
}

export function QuickTagFieldInput({
  fieldKey,
  label,
  value,
  placeholder,
  tags,
  joiner,
  onChange,
  onAddTag,
  onRemoveTag,
  onOpenManager,
}: QuickTagFieldInputProps) {
  const [open, setOpen] = useState(false);
  const [fillMode, setFillMode] = useState<'replace' | 'append'>('replace');
  const [manageInline, setManageInline] = useState(false);
  const [inlineNewTag, setInlineNewTag] = useState('');
  const [submittingTag, setSubmittingTag] = useState(false);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);

  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const inputWrapRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const updatePosition = useCallback(() => {
    const anchor = inputWrapRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const width = Math.min(Math.max(rect.width, 340), viewportW - 16);
    const left = Math.max(8, Math.min(rect.left, viewportW - width - 8));
    const availableBelow = viewportH - rect.bottom - 12;
    const availableAbove = rect.top - 12;
    const placeAbove = availableBelow < 240 && availableAbove > availableBelow;

    if (placeAbove) {
      setCoords({
        left,
        width,
        bottom: viewportH - rect.top + 6,
        maxHeight: Math.max(180, Math.min(360, availableAbove - 6)),
      });
    } else {
      setCoords({
        left,
        width,
        top: rect.bottom + 6,
        maxHeight: Math.max(180, Math.min(360, availableBelow - 6)),
      });
    }
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition, tags.length, value]);

  useEffect(() => {
    if (!open) return;

    const handleOutsideMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (wrapperRef.current?.contains(target) || popoverRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
      setManageInline(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setManageInline(false);
      }
    };

    const handleViewportChange = () => updatePosition();

    document.addEventListener('mousedown', handleOutsideMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleViewportChange, true);
    window.addEventListener('resize', handleViewportChange);

    return () => {
      document.removeEventListener('mousedown', handleOutsideMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleViewportChange, true);
      window.removeEventListener('resize', handleViewportChange);
    };
  }, [open, updatePosition]);

  const trimmedValue = value.trim();
  const canSaveCurrentAsTag = Boolean(trimmedValue) && !tags.includes(trimmedValue);

  const { matchedTags, otherTags, showSplit } = useMemo(() => {
    if (!trimmedValue || tags.includes(trimmedValue)) {
      return { matchedTags: tags, otherTags: [] as string[], showSplit: false };
    }
    const lower = trimmedValue.toLowerCase();
    const matched: string[] = [];
    const others: string[] = [];
    for (const tag of tags) {
      if (tag.toLowerCase().includes(lower) || lower.includes(tag.toLowerCase())) {
        matched.push(tag);
      } else {
        others.push(tag);
      }
    }
    return {
      matchedTags: matched,
      otherTags: others,
      showSplit: matched.length > 0 && others.length > 0,
    };
  }, [tags, trimmedValue]);

  const handleSelectTag = (tag: string) => {
    if (manageInline) return;
    const next = applyQuickTagValue(value, tag, fillMode, joiner);
    onChange(next);
    if (fillMode === 'replace') {
      setOpen(false);
      setManageInline(false);
    }
  };

  const handleAddInlineTag = async () => {
    const clean = inlineNewTag.trim();
    if (!clean || submittingTag) return;
    setSubmittingTag(true);
    try {
      const ok = await onAddTag(fieldKey, clean);
      if (ok) {
        setInlineNewTag('');
        onChange(applyQuickTagValue(value, clean, fillMode, joiner));
      }
    } finally {
      setSubmittingTag(false);
    }
  };

  const handleSaveCurrent = async () => {
    if (!canSaveCurrentAsTag || submittingTag) return;
    setSubmittingTag(true);
    try {
      await onAddTag(fieldKey, trimmedValue);
    } finally {
      setSubmittingTag(false);
    }
  };

  const renderChip = (tag: string) => {
    const isExactOrContained =
      trimmedValue === tag || (Boolean(trimmedValue) && trimmedValue.includes(tag));
    return (
      <span key={tag} className={`qt-chip-wrap ${isExactOrContained ? 'active' : ''}`}>
        <button
          type="button"
          className={`qt-chip ${isExactOrContained ? 'active' : ''}`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => handleSelectTag(tag)}
          title={fillMode === 'append' ? `叠加拼接：${tag}` : `点击填入：${tag}`}
        >
          <span>{tag}</span>
        </button>
        {manageInline && (
          <button
            type="button"
            className="qt-chip-del"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              void onRemoveTag(fieldKey, tag);
            }}
            title={`删除快捷标签「${tag}」`}
          >
            <X size={11} />
          </button>
        )}
      </span>
    );
  };

  const popoverNode =
    open && coords && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={popoverRef}
            className="qt-popover"
            style={{
              left: `${coords.left}px`,
              width: `${coords.width}px`,
              ...(coords.top !== undefined
                ? { top: `${coords.top}px` }
                : { bottom: `${coords.bottom ?? 12}px` }),
              maxHeight: `${coords.maxHeight}px`,
            }}
          >
            <div className="qt-popover-head">
              <div className="qt-popover-title">
                <strong>{label}</strong>
                <span className="muted">点击直接填入</span>
              </div>
              <div className="row" style={{ gap: 4 }}>
                <div className="qt-mode-group" title="切换点击标签时的填入方式">
                  <button
                    type="button"
                    className={`qt-mode-btn ${fillMode === 'replace' ? 'active' : ''}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setFillMode('replace')}
                  >
                    替换填入
                  </button>
                  <button
                    type="button"
                    className={`qt-mode-btn ${fillMode === 'append' ? 'active' : ''}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setFillMode('append')}
                  >
                    叠加拼接
                  </button>
                </div>
                <button
                  type="button"
                  className={`qt-icon-btn ${manageInline ? 'active' : ''}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setManageInline((prev) => !prev)}
                  title="快速删除不要的常用标签"
                >
                  <Trash2 size={12} />
                  <span>{manageInline ? '完成' : '删标签'}</span>
                </button>
                <button
                  type="button"
                  className="qt-icon-btn"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setOpen(false);
                    setManageInline(false);
                    onOpenManager(fieldKey);
                  }}
                  title="打开快捷标签维护窗口（编辑、排序、恢复默认）"
                >
                  <Settings2 size={12} />
                  <span>维护</span>
                </button>
              </div>
            </div>

            <div className="qt-popover-body">
              {tags.length === 0 ? (
                <div className="muted" style={{ padding: '6px 2px' }}>
                  该字段暂无常用快捷标签，可在下方输入并添加。
                </div>
              ) : showSplit ? (
                <>
                  <div className="qt-section-label">匹配当前输入 ({matchedTags.length})</div>
                  <div className="qt-chips">{matchedTags.map(renderChip)}</div>
                  <div className="qt-section-label" style={{ marginTop: 6 }}>
                    全部常用选项 ({otherTags.length})
                  </div>
                  <div className="qt-chips">{otherTags.map(renderChip)}</div>
                </>
              ) : (
                <div className="qt-chips">{tags.map(renderChip)}</div>
              )}
            </div>

            <div className="qt-popover-foot">
              {canSaveCurrentAsTag && (
                <button
                  type="button"
                  className="qt-save-current-btn"
                  disabled={submittingTag}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void handleSaveCurrent()}
                >
                  <Plus size={12} />
                  <span>将当前输入「{trimmedValue.slice(0, 22)}{trimmedValue.length > 22 ? '…' : ''}」存为常用标签</span>
                </button>
              )}
              <div className="qt-add-row">
                <input
                  className="input qt-add-input"
                  placeholder={`新增「${label}」常用标签，回车保存...`}
                  value={inlineNewTag}
                  onChange={(e) => setInlineNewTag(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.stopPropagation();
                      void handleAddInlineTag();
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn primary"
                  disabled={!inlineNewTag.trim() || submittingTag}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void handleAddInlineTag()}
                >
                  <Plus size={12} />
                  <span>保存标签</span>
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <div ref={wrapperRef} className={`qt-field ${open ? 'is-open' : ''}`}>
      <div className="qt-label-row">
        <span className="qt-label">{label}</span>
        <button
          type="button"
          className={`qt-count-btn ${open ? 'active' : ''}`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setOpen((prev) => {
              const next = !prev;
              if (next) inputRef.current?.focus();
              return next;
            });
          }}
          title="展开或收起常用快捷答案"
        >
          <span>常用 {tags.length}</span>
          <ChevronDown size={11} className={open ? 'qt-rot' : ''} />
        </button>
      </div>
      <div ref={inputWrapRef} className="qt-input-wrap">
        <input
          ref={inputRef}
          className="input qt-input"
          placeholder={placeholder}
          value={value}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onChange={(e) => onChange(e.target.value)}
        />
        {value && (
          <button
            type="button"
            className="qt-clear-btn"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              onChange('');
              setOpen(true);
              inputRef.current?.focus();
            }}
            title="清空当前内容"
          >
            <X size={12} />
          </button>
        )}
      </div>
      {popoverNode}
    </div>
  );
}
