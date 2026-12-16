import React, { useState } from 'react';
import {
  AI_FORBIDDEN_PHRASE_PRESETS,
  normalizeForbiddenPhrases,
} from '@douyin-assistant/shared';
import { Ban, Plus, Save, Trash2, X } from 'lucide-react';

interface ForbiddenPhrasesEditorProps {
  phrases: string[];
  onChange: (next: string[]) => void;
  scopeLabel?: string;
  saving?: boolean;
  onSave?: (syncAllStores: boolean) => Promise<void>;
}

export function ForbiddenPhrasesEditor({
  phrases,
  onChange,
  scopeLabel,
  saving,
  onSave,
}: ForbiddenPhrasesEditorProps) {
  const [singleInput, setSingleInput] = useState('');
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [syncAllStores, setSyncAllStores] = useState(true);

  const normalizedList = normalizeForbiddenPhrases(phrases);
  const existingLowerSet = new Set(normalizedList.map((p) => p.toLowerCase()));

  const addSingle = () => {
    const clean = singleInput.trim();
    if (!clean) return;
    onChange(normalizeForbiddenPhrases([...normalizedList, clean]));
    setSingleInput('');
  };

  const togglePreset = (preset: string) => {
    if (existingLowerSet.has(preset.toLowerCase())) {
      onChange(normalizedList.filter((p) => p.toLowerCase() !== preset.toLowerCase()));
    } else {
      onChange(normalizeForbiddenPhrases([...normalizedList, preset]));
    }
  };

  const importBulk = () => {
    const parsed = normalizeForbiddenPhrases(bulkText);
    if (parsed.length === 0) return;
    onChange(normalizeForbiddenPhrases([...normalizedList, ...parsed]));
    setBulkText('');
    setBulkOpen(false);
  };

  const removeItem = (item: string) => {
    onChange(normalizedList.filter((p) => p !== item));
  };

  return (
    <div className="forbidden-box">
      <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
        <div className="row wrap" style={{ gap: 8 }}>
          <span className="tag danger">
            <Ban size={12} />
            AI 禁用词语 / 禁承诺红线（{normalizedList.length} 条）
          </span>
          {scopeLabel && <span className="tag">{scopeLabel}</span>}
        </div>
        <div className="row wrap" style={{ gap: 6 }}>
          <button
            type="button"
            className="btn"
            onClick={() => setBulkOpen((v) => !v)}
          >
            {bulkOpen ? '收起批量粘贴' : '批量粘贴多条'}
          </button>
          {normalizedList.length > 0 && (
            <button
              type="button"
              className="btn danger"
              onClick={() => onChange([])}
            >
              <Trash2 size={12} />
              <span>清空全部</span>
            </button>
          )}
        </div>
      </div>

      <div className="muted">
        防止 AI 在「上下文自动分析优化」或「中控/直播间实时草稿」中乱承诺（如乱承诺最低价、包邮包安装、当天发货、零甲醛等）。命中红线的回复会被自动拦截，并在提示词中硬性禁止。
      </div>

      <div className="row wrap" style={{ gap: 6 }}>
        <input
          className="input"
          style={{ flex: '1 1 260px' }}
          placeholder="输入禁用的词语或整句承诺（如：包终身质保 / 绝对不掉色 / 全网最低价）"
          value={singleInput}
          onChange={(e) => setSingleInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              addSingle();
            }
          }}
        />
        <button type="button" className="btn primary" onClick={addSingle}>
          <Plus size={13} />
          <span>添加红线</span>
        </button>
      </div>

      {bulkOpen && (
        <div className="col" style={{ gap: 6 }}>
          <textarea
            className="textarea"
            rows={3}
            placeholder="每行输入一条禁用词语或禁用句子（或用分号隔开），粘贴后点击导入..."
            value={bulkText}
            onChange={(e) => setBulkText(e.target.value)}
          />
          <div className="row">
            <button type="button" className="btn primary" onClick={importBulk}>
              确认导入多条
            </button>
          </div>
        </div>
      )}

      <div className="col" style={{ gap: 4 }}>
        <span className="muted" style={{ fontSize: 11 }}>
          常用防乱承诺预设（点击快速加入/取消）：
        </span>
        <div className="chip-row">
          {AI_FORBIDDEN_PHRASE_PRESETS.map((preset) => {
            const active = existingLowerSet.has(preset.toLowerCase());
            return (
              <button
                key={preset}
                type="button"
                className={`chip ${active ? 'active' : ''}`}
                onClick={() => togglePreset(preset)}
              >
                {active ? `✓ ${preset}` : `+ ${preset}`}
              </button>
            );
          })}
        </div>
      </div>

      {normalizedList.length > 0 ? (
        <div className="forbidden-list">
          {normalizedList.map((item) => (
            <span key={item} className="forbidden-chip">
              <span>{item}</span>
              <button
                type="button"
                onClick={() => removeItem(item)}
                title="移除此禁用词/句"
                aria-label={`移除 ${item}`}
              >
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      ) : (
        <div className="muted" style={{ fontSize: 11.5 }}>
          暂未设置禁用词语或禁用句子，上方可直接输入或点击预设词加入。
        </div>
      )}

      {onSave && (
        <div className="between" style={{ flexWrap: 'wrap', gap: 8, paddingTop: 4 }}>
          <label className="check-row muted">
            <input
              type="checkbox"
              checked={syncAllStores}
              onChange={(e) => setSyncAllStores(e.target.checked)}
            />
            <span>同时应用到全部店铺（不勾则仅保存至当前所选范围）</span>
          </label>
          <button
            type="button"
            className="btn success"
            disabled={saving}
            onClick={() => void onSave(syncAllStores)}
          >
            <Save size={13} />
            <span>{saving ? '保存下发中...' : '保存红线并下发给在线中控'}</span>
          </button>
        </div>
      )}
    </div>
  );
}
