import React, { useEffect, useRef, useState } from 'react';
import {
  createWarmupFromQuestion,
  formatDateKey,
  generateId,
  hasSimilarWarmup,
  type AssistantStateBundle,
  type FaqItem,
  type TopicRecord,
  type TopicSummary,
} from '@douyin-assistant/shared';
import { api } from '../api';

interface TopicsViewProps {
  state: AssistantStateBundle;
  onSaveState: (next: AssistantStateBundle) => Promise<AssistantStateBundle | null | void>;
  onNotify: (msg: string, err?: boolean) => void;
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

export function TopicsView({ state, onSaveState, onNotify }: TopicsViewProps) {
  const [dates, setDates] = useState<string[]>([formatDateKey()]);
  const [selectedDate, setSelectedDate] = useState<string>(formatDateKey());
  const [questionOnly, setQuestionOnly] = useState(false);
  const [unmatchedOnly, setUnmatchedOnly] = useState(false);
  const [records, setRecords] = useState<TopicRecord[]>([]);
  const [summary, setSummary] = useState<TopicSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const reqSeqRef = useRef(0);

  const [warmupDraft, setWarmupDraft] = useState<{ category: string; text: string } | null>(null);
  const [faqDraft, setFaqDraft] = useState<{
    category: string;
    question: string;
    answer: string;
  } | null>(null);

  const loadData = async (dateVal = selectedDate, qOnly = questionOnly, uOnly = unmatchedOnly) => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    try {
      const [datesRes, dataRes] = await Promise.all([
        api.getTopicDates(),
        api.getTopics(dateVal, qOnly, uOnly),
      ]);
      if (seq !== reqSeqRef.current) return;
      if (datesRes.dates?.length) setDates(datesRes.dates);
      setRecords(dataRes.records || []);
      setSummary(dataRes.summary || null);
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      onNotify(
        err instanceof Error ? `读取话题数据失败：${err.message}` : '读取话题数据失败',
        true,
      );
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    void loadData(selectedDate, questionOnly, unmatchedOnly);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDate, questionOnly, unmatchedOnly]);

  const hitRate =
    summary && summary.questionCount > 0
      ? Math.round((summary.faqHitCount / summary.questionCount) * 100)
      : 0;
  const maxTopicCount = Math.max(1, ...(summary?.topicCounts.map((t) => t.count) || [1]));

  const addSingleWarmup = async (questionText: string, topics: string[], category?: string) => {
    if (hasSimilarWarmup(state.warmups, questionText)) {
      onNotify('暖场库中已存在相同或相近问题');
      return;
    }
    try {
      const item = createWarmupFromQuestion(questionText, topics, category);
      const saved = await onSaveState({ ...state, warmups: [item, ...state.warmups] });
      if (saved !== null) {
        onNotify(`已将「${item.text.slice(0, 18)}…」加入暖场话术库`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? `加入暖场失败：${err.message}` : '加入暖场失败', true);
    }
  };

  const batchAddTopWarmups = async () => {
    const list = summary?.topQuestions || [];
    const additions = [];
    const currentPool = [...state.warmups];
    for (const q of list) {
      if (additions.length >= 5) break;
      if (hasSimilarWarmup(currentPool, q.text)) continue;
      const item = createWarmupFromQuestion(q.text, q.topics);
      additions.push(item);
      currentPool.unshift(item);
    }
    if (additions.length === 0) {
      onNotify('Top 5 高频问题均已在暖场库中');
      return;
    }
    try {
      const saved = await onSaveState({ ...state, warmups: [...additions, ...state.warmups] });
      if (saved !== null) {
        onNotify(`已将 ${additions.length} 条高频观众问题批量加入暖场库`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? `批量加入暖场失败：${err.message}` : '批量加入暖场失败', true);
    }
  };

  return (
    <div className="page-scroll">
      <div className="card">
        <div className="between" style={{ flexWrap: 'wrap' }}>
          <div className="row wrap">
            <strong>选择日期：</strong>
            <select
              className="select"
              style={{ width: 150 }}
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
            >
              {dates.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
            <button className="btn" disabled={loading} onClick={() => void loadData()}>
              {loading ? '刷新中...' : '刷新数据'}
            </button>
          </div>
          <div className="row wrap">
            <a
              className="btn primary"
              href={`/api/topics/export?date=${encodeURIComponent(selectedDate)}&format=csv`}
              download
            >
              导出 Excel CSV
            </a>
            <a
              className="btn primary"
              href={`/api/topics/export?date=${encodeURIComponent(selectedDate)}&format=json`}
              download
            >
              导出 JSON
            </a>
            <a
              className="btn success"
              href={`/api/topics/export?date=${encodeURIComponent(selectedDate)}&format=md`}
              download
            >
              导出分析报告 (Markdown)
            </a>
            <button
              className="btn danger"
              onClick={async () => {
                if (!window.confirm(`确定清空 ${selectedDate} 的观众话题记录吗？`)) return;
                try {
                  await api.clearTopics(selectedDate);
                  await loadData();
                  onNotify('已清空当日记录');
                } catch (err) {
                  onNotify(
                    err instanceof Error ? `清空记录失败：${err.message}` : '清空记录失败',
                    true,
                  );
                }
              }}
            >
              清空当日
            </button>
          </div>
        </div>
      </div>

      {warmupDraft && (
        <div className="inline-edit-panel">
          <div className="between">
            <strong>微调后加入暖场话术库（可供下次防冷场自动轮换）</strong>
            <button className="btn" onClick={() => setWarmupDraft(null)}>
              取消
            </button>
          </div>
          <div className="row wrap">
            <input
              className="input"
              style={{ width: 140 }}
              value={warmupDraft.category}
              onChange={(e) => setWarmupDraft({ ...warmupDraft, category: e.target.value })}
              placeholder="分类"
            />
            <input
              className="input"
              style={{ flex: 1 }}
              value={warmupDraft.text}
              onChange={(e) => setWarmupDraft({ ...warmupDraft, text: e.target.value })}
              placeholder="暖场提问话术"
            />
            <button
              className="btn amber"
              onClick={() => {
                const txt = warmupDraft.text.trim();
                const cat = warmupDraft.category.trim();
                setWarmupDraft(null);
                if (txt) void addSingleWarmup(txt, [cat], cat);
              }}
            >
              确认加入暖场库
            </button>
          </div>
        </div>
      )}

      {faqDraft && (
        <div className="inline-edit-panel">
          <div className="between">
            <strong>转为正式 FAQ 话术</strong>
            <button className="btn" onClick={() => setFaqDraft(null)}>
              取消
            </button>
          </div>
          <div className="row wrap">
            <input
              className="input"
              style={{ width: 130 }}
              value={faqDraft.category}
              onChange={(e) => setFaqDraft({ ...faqDraft, category: e.target.value })}
            />
            <input
              className="input"
              style={{ flex: 1 }}
              value={faqDraft.question}
              onChange={(e) => setFaqDraft({ ...faqDraft, question: e.target.value })}
            />
          </div>
          <div className="row">
            <input
              className="input"
              value={faqDraft.answer}
              onChange={(e) => setFaqDraft({ ...faqDraft, answer: e.target.value })}
              placeholder="请输入标准回复话术..."
            />
            <button
              className="btn primary"
              onClick={async () => {
                if (!faqDraft.question.trim() || !faqDraft.answer.trim()) return;
                const nextFaq: FaqItem = {
                  id: generateId('faq'),
                  category: faqDraft.category.trim() || '高频补充',
                  question: faqDraft.question.trim(),
                  keywords: faqDraft.question
                    .split(/[\s，。！？?]+/)
                    .map((s) => s.trim())
                    .filter((s) => s.length >= 2)
                    .slice(0, 5),
                  answer: faqDraft.answer.trim(),
                  enabled: true,
                };
                setFaqDraft(null);
                try {
                  const saved = await onSaveState({ ...state, faqs: [nextFaq, ...state.faqs] });
                  if (saved !== null) {
                    onNotify('已转为正式 FAQ 话术');
                  }
                } catch (err) {
                  onNotify(
                    err instanceof Error ? `保存 FAQ 失败：${err.message}` : '保存 FAQ 失败',
                    true,
                  );
                }
              }}
            >
              确认保存 FAQ
            </button>
          </div>
        </div>
      )}

      {summary && (
        <div className="kpi-grid">
          <div className="kpi-card">
            <div className="kpi-num">{summary.totalMessages}</div>
            <div className="muted">记录总弹幕（含屏蔽词采集）</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-num">{summary.questionCount}</div>
            <div className="muted">有效观众提问</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-num">{hitRate}%</div>
            <div className="muted">FAQ 覆盖命中率 ({summary.faqHitCount})</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-num" style={{ color: '#fbbf24' }}>
              {summary.unmatchedQuestionCount}
            </div>
            <div className="muted">未命中 FAQ 新问题</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-num" style={{ color: '#4ade80' }}>
              {summary.filledCount}
            </div>
            <div className="muted">辅助填入回复数</div>
          </div>
        </div>
      )}

      <div className="card">
        <strong>观众最关心的话题分布</strong>
        {(!summary || summary.topicCounts.length === 0) && <div className="muted">暂无数据</div>}
        {summary?.topicCounts.map((tc) => (
          <div key={tc.topic} className="bar-row">
            <span>{tc.topic}</span>
            <div className="bar-track">
              <div
                className="bar-fill"
                style={{ width: `${Math.round((tc.count / maxTopicCount) * 100)}%` }}
              />
            </div>
            <span className="muted" style={{ textAlign: 'right' }}>
              {tc.count}
            </span>
          </div>
        ))}
      </div>

      <div className="grid-3" style={{ gridTemplateColumns: '1fr 1fr', flex: 'none' }}>
        <div className="card">
          <div className="between" style={{ flexWrap: 'wrap' }}>
            <strong>今日高频观众问题榜 (全部提问)</strong>
            <button
              className="btn amber"
              disabled={!summary?.topQuestions?.length}
              onClick={() => void batchAddTopWarmups()}
            >
              一键将 Top 5 加入暖场库
            </button>
          </div>
          {(!summary || !summary.topQuestions || summary.topQuestions.length === 0) && (
            <div className="muted">暂无观众提问数据</div>
          )}
          {(summary?.topQuestions || []).slice(0, 12).map((q, idx) => {
            const exists = hasSimilarWarmup(state.warmups, q.text);
            return (
              <div key={idx} className="subbox">
                <div className="between" style={{ flexWrap: 'wrap' }}>
                  <div>
                    <strong>{q.text}</strong>
                    <div className="muted">
                      出现 {q.count} 次 · {q.topics.join('、') || '常规咨询'}
                      {q.matchedFaqId ? ' · 已命中FAQ' : ' · 未命中FAQ'}
                    </div>
                  </div>
                  <div className="row">
                    <button
                      className="btn"
                      onClick={() =>
                        setWarmupDraft({
                          category: q.topics[0] || '高频暖场',
                          text: q.text,
                        })
                      }
                    >
                      微调加暖场
                    </button>
                    <button
                      className={`btn ${exists ? '' : 'amber'}`}
                      disabled={exists}
                      onClick={() => void addSingleWarmup(q.text, q.topics)}
                    >
                      {exists ? '已在暖场库' : '+加暖场'}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="card">
          <strong>高频未命中 FAQ 新问题（建议补充话术或转暖场）</strong>
          {(!summary || summary.topUnmatchedQuestions.length === 0) && (
            <div className="muted">暂无未命中 FAQ 的问题</div>
          )}
          {summary?.topUnmatchedQuestions.slice(0, 12).map((uq, idx) => {
            const exists = hasSimilarWarmup(state.warmups, uq.text);
            return (
              <div key={idx} className="subbox">
                <div className="between" style={{ flexWrap: 'wrap' }}>
                  <div>
                    <strong>{uq.text}</strong>
                    <div className="muted">
                      出现 {uq.count} 次 · 标签：{uq.topics.join('、')}
                    </div>
                  </div>
                  <div className="row">
                    <button
                      className="btn primary"
                      onClick={() =>
                        setFaqDraft({
                          category: uq.topics[0] || '高频补充',
                          question: uq.text,
                          answer: '亲，',
                        })
                      }
                    >
                      +转为 FAQ
                    </button>
                    <button
                      className={`btn ${exists ? '' : 'amber'}`}
                      disabled={exists}
                      onClick={() => void addSingleWarmup(uq.text, uq.topics)}
                    >
                      {exists ? '已在暖场' : '+加暖场'}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="card">
        <div className="between">
          <strong>观众聊天明细 ({records.length})</strong>
          <div className="row">
            <label className="row">
              <input
                type="checkbox"
                checked={questionOnly}
                onChange={(e) => setQuestionOnly(e.target.checked)}
              />
              仅看提问
            </label>
            <label className="row">
              <input
                type="checkbox"
                checked={unmatchedOnly}
                onChange={(e) => setUnmatchedOnly(e.target.checked)}
              />
              仅看未命中 FAQ
            </label>
          </div>
        </div>
        <table className="tbl">
          <thead>
            <tr>
              <th>时间</th>
              <th>昵称</th>
              <th>弹幕内容</th>
              <th>识别话题</th>
              <th>命中 FAQ / AI 草稿</th>
              <th>已填入回复</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {records.slice(0, 200).map((r) => {
              const exists = hasSimilarWarmup(state.warmups, r.text);
              return (
                <tr key={r.id}>
                  <td>{formatTime(r.timestamp)}</td>
                  <td>{r.author}</td>
                  <td>
                    {r.isQuestion && (
                      <span className="tag q" style={{ marginRight: 6 }}>
                        问
                      </span>
                    )}
                    {r.text}
                  </td>
                  <td>
                    {r.topics.map((t) => (
                      <span key={t} className="tag" style={{ marginRight: 4 }}>
                        {t}
                      </span>
                    ))}
                  </td>
                  <td className="muted">
                    {r.matchedFaqQuestion || (r.aiDrafts ? `AI: ${r.aiDrafts[0]}` : '-')}
                  </td>
                  <td>{r.filledText || '-'}</td>
                  <td>
                    <button
                      className={`btn ${exists ? '' : 'amber'}`}
                      disabled={exists}
                      onClick={() => void addSingleWarmup(r.text, r.topics)}
                    >
                      {exists ? '已加暖场' : '+加暖场'}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
