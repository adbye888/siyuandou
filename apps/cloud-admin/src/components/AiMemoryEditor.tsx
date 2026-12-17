import React, { useState } from 'react';
import { generateId, type AiMemoryItem } from '@douyin-assistant/shared';
import { BrainCircuit, Plus, Trash2 } from 'lucide-react';

interface AiMemoryEditorProps {
  memories: AiMemoryItem[];
  onChange: (next: AiMemoryItem[]) => void;
  scopeLabel?: string;
}

export function AiMemoryEditor({
  memories,
  onChange,
  scopeLabel,
}: AiMemoryEditorProps) {
  const [kind, setKind] = useState<'correction' | 'approved_example'>('correction');
  const [question, setQuestion] = useState('');
  const [wrongAnswer, setWrongAnswer] = useState('');
  const [preferredAnswer, setPreferredAnswer] = useState('');

  const list = memories || [];
  const enabledCount = list.filter((m) => m.enabled !== false).length;

  const handleAdd = () => {
    const cleanQ = question.trim();
    const cleanPref = preferredAnswer.trim();
    if (!cleanQ || !cleanPref) return;
    const nextItem: AiMemoryItem = {
      id: generateId('mem'),
      kind,
      question: cleanQ,
      preferredAnswer: cleanPref,
      wrongAnswer: kind === 'correction' ? wrongAnswer.trim() || undefined : undefined,
      createdAt: Date.now(),
      createdBy: '后台管理员',
      enabled: true,
    };
    onChange([nextItem, ...list]);
    setQuestion('');
    setWrongAnswer('');
    setPreferredAnswer('');
  };

  const toggleItem = (id: string) => {
    onChange(list.map((m) => (m.id === id ? { ...m, enabled: m.enabled === false } : m)));
  };

  const removeItem = (id: string) => {
    onChange(list.filter((m) => m.id !== id));
  };

  return (
    <div className="ai-memory-box">
      <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
        <div className="row wrap" style={{ gap: 8 }}>
          <span className="tag q">
            <BrainCircuit size={12} />
            AI 长期纠错记忆 / 优质样例（{list.length} 条 · 已启用 {enabledCount}）
          </span>
          {scopeLabel && <span className="tag">{scopeLabel}</span>}
        </div>
        {list.length > 0 && (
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

      <div className="muted">
        写入当前店铺的长期纠错规则与优质标准答法，会自动注入固定 System 前缀并保持 KV Cache 稳定命中；员工在插件里点击「✏️ 纠错记住」或采纳微调后也会同步沉淀到这里。
      </div>

      <div className="col" style={{ gap: 8 }}>
        <div className="row wrap" style={{ gap: 8 }}>
          <select
            className="select"
            style={{ width: 150 }}
            value={kind}
            onChange={(e) =>
              setKind(e.target.value === 'approved_example' ? 'approved_example' : 'correction')
            }
          >
            <option value="correction">纠错避坑规则</option>
            <option value="approved_example">优质标准样例</option>
          </select>
          <input
            className="input"
            style={{ flex: '1 1 240px' }}
            placeholder="买家典型提问（如：1号能自己装吗？ / 4号尺寸多大？）*"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
          />
        </div>

        {kind === 'correction' && (
          <input
            className="input"
            placeholder="原错误/不准确答法（选填，如：1号需要自己对照说明书安装）"
            value={wrongAnswer}
            onChange={(e) => setWrongAnswer(e.target.value)}
          />
        )}

        <div className="row wrap" style={{ gap: 8, alignItems: 'flex-start' }}>
          <textarea
            className="textarea"
            rows={2}
            style={{ flex: '1 1 280px' }}
            placeholder="正确标准答法 *（如：亲，1号全实木整装发货，拆箱就能用不用自己装，具体看SKU~）"
            value={preferredAnswer}
            onChange={(e) => setPreferredAnswer(e.target.value)}
          />
          <button
            type="button"
            className="btn primary"
            disabled={!question.trim() || !preferredAnswer.trim()}
            onClick={handleAdd}
          >
            <Plus size={13} />
            <span>添加记忆</span>
          </button>
        </div>
      </div>

      {list.length > 0 ? (
        <div className="col" style={{ gap: 6, maxHeight: 280, overflowY: 'auto' }}>
          {list.map((m) => (
            <div key={m.id} className="subbox" style={{ padding: '8px 10px' }}>
              <div className="between" style={{ flexWrap: 'wrap', gap: 6 }}>
                <div className="row wrap" style={{ gap: 6 }}>
                  <label className="row" style={{ gap: 5, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={m.enabled !== false}
                      onChange={() => toggleItem(m.id)}
                    />
                    <span className={`tag ${m.kind === 'correction' ? 'amber' : 'ok'}`}>
                      {m.kind === 'correction' ? '纠错规则' : '优质样例'}
                    </span>
                  </label>
                  <strong>问：{m.question}</strong>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  {m.createdBy && <span className="tag">{m.createdBy}</span>}
                  <button
                    type="button"
                    className="btn danger"
                    onClick={() => removeItem(m.id)}
                    title="删除此条记忆"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
              {m.wrongAnswer && (
                <div className="muted" style={{ marginTop: 4 }}>
                  避坑原答：{m.wrongAnswer}
                </div>
              )}
              <div style={{ marginTop: 4, fontSize: 12.5 }}>
                标准答法：<strong>{m.preferredAnswer}</strong>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="muted" style={{ fontSize: 11.5 }}>
          当前店铺暂无长期纠错记忆。插件端员工纠错或微调后可直接写入，也可在此手工录入。
        </div>
      )}
    </div>
  );
}
