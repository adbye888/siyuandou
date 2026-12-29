import React, { useMemo, useState } from 'react';
import {
  evaluateCommentFilter,
  extractUserContext,
  generateId,
  getWarmupGroups,
  hasSimilarWarmup,
  MAX_IDLE_WARMUP_SECONDS,
  matchFaqs,
  normalizeText,
  type AssistantStateBundle,
  type CommentFilterVerdict,
  type CommentItem,
  type LlmLogEntry,
  type ReminderRule,
  type StreamKeepaliveStatus,
  type UserContextTurn,
  type WarmupTopicItem,
} from '@douyin-assistant/shared';

interface LiveConsoleViewProps {
  state: AssistantStateBundle;
  comments: CommentItem[];
  filledRepliesByComment: Record<string, string>;
  selectedCommentId?: string;
  onSelectComment: (c: CommentItem) => void;
  draftsByComment: Record<string, string[]>;
  loadingCommentId: string | null;
  llmLogs: LlmLogEntry[];
  keepaliveStatus: StreamKeepaliveStatus | null;
  onKeepaliveCmd: (action: 'pulse_now' | 'recover_now') => void;
  onAddToWarmup: (text: string, topics?: string[]) => Promise<void> | void;
  onAiDraft: (c: CommentItem, ctx: UserContextTurn[]) => void;
  composerText: string;
  onComposerChange: (val: string) => void;
  onFillInput: (
    text: string,
    opts?: { commentId?: string; source?: string; onlyIfEmpty?: boolean },
  ) => void;
  onSaveState: (next: AssistantStateBundle) => Promise<AssistantStateBundle | null | void> | void;
  pauseScroll: boolean;
  onTogglePauseScroll: (v: boolean) => void;
  idleElapsedSec: number;
  warmupBannerOpen: boolean;
  warmupSuggestions: WarmupTopicItem[];
  loadingWarmup: boolean;
  onSwapWarmups: () => void;
  onAiWarmup: () => void;
  onDismissWarmup: () => void;
  onResetIdle: () => void;
  onSelectWarmupGroup?: (group: string) => void;
  onManualCopy?: (text: string) => void;
  activeReminder: ReminderRule | null;
  onDismissReminder: () => void;
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

export function LiveConsoleView(props: LiveConsoleViewProps) {
  const {
    state,
    comments,
    filledRepliesByComment,
    selectedCommentId,
    onSelectComment,
    draftsByComment,
    loadingCommentId,
    llmLogs,
    keepaliveStatus,
    onKeepaliveCmd,
    onAddToWarmup,
    onAiDraft,
    composerText,
    onComposerChange,
    onFillInput,
    onSaveState,
    pauseScroll,
    onTogglePauseScroll,
    idleElapsedSec,
    warmupBannerOpen,
    warmupSuggestions,
    loadingWarmup,
    onSwapWarmups,
    onAiWarmup,
    onDismissWarmup,
    onResetIdle,
    onSelectWarmupGroup,
    onManualCopy,
    activeReminder,
    onDismissReminder,
  } = props;

  const [searchTerm, setSearchTerm] = useState('');
  const [showBlocked, setShowBlocked] = useState(false);
  const [warmupSearch, setWarmupSearch] = useState('');
  const [newWarmupCat, setNewWarmupCat] = useState('暖场引导');
  const [quickWarmupInput, setQuickWarmupInput] = useState('');
  const [editingWarmup, setEditingWarmup] = useState<WarmupTopicItem | null>(null);
  const activeWarmupGroup = state.idleWarmupConfig.activeWarmupGroup || '';

  const historyWithReplies = useMemo(
    () =>
      comments.map((c) => ({
        ...c,
        filledText: filledRepliesByComment[c.id],
      })),
    [comments, filledRepliesByComment],
  );

  const { filteredComments, noiseFilteredCount, verdictsById } = useMemo(() => {
    const f = state.filterConfig;
    const kw = searchTerm.trim().toLowerCase();
    const map: Record<string, CommentFilterVerdict> = {};
    let noiseCount = 0;
    const result: CommentItem[] = [];

    for (const c of comments) {
      if (f.hideSystem && c.isSystem) continue;
      if (f.hideAnchor && c.isAnchor) continue;
      const verdict = evaluateCommentFilter(c, f);
      map[c.id] = verdict;

      if (!verdict.visibleInAdmin) {
        if (verdict.hiddenReason !== '非提问消息') {
          noiseCount += 1;
        }
        if (!showBlocked) continue;
      }

      if (kw && !c.text.toLowerCase().includes(kw) && !c.author.toLowerCase().includes(kw)) {
        continue;
      }
      result.push(c);
    }

    return { filteredComments: result, noiseFilteredCount: noiseCount, verdictsById: map };
  }, [comments, state.filterConfig, searchTerm, showBlocked]);

  const selectedComment = useMemo(
    () => comments.find((c) => c.id === selectedCommentId) || filteredComments[0],
    [comments, filteredComments, selectedCommentId],
  );

  const selectedUserContext = useMemo(() => {
    if (!selectedComment) return [];
    return extractUserContext(
      selectedComment,
      historyWithReplies,
      state.llmConfig.contextWindowSize || 5,
    );
  }, [selectedComment, historyWithReplies, state.llmConfig.contextWindowSize]);

  const selectedMatches = useMemo(
    () => (selectedComment ? matchFaqs(selectedComment.text, state.faqs, 3) : []),
    [selectedComment, state.faqs],
  );

  const commentMetaById = useMemo(() => {
    const ctxWindow = state.llmConfig.contextWindowSize || 5;
    const map: Record<
      string,
      { ctxCount: number; topMatch?: ReturnType<typeof matchFaqs>[number] }
    > = {};
    for (const c of filteredComments) {
      map[c.id] = {
        ctxCount: extractUserContext(c, historyWithReplies, ctxWindow).length,
        topMatch: matchFaqs(c.text, state.faqs, 1)[0],
      };
    }
    return map;
  }, [filteredComments, historyWithReplies, state.faqs, state.llmConfig.contextWindowSize]);

  const warmupGroups = useMemo(() => getWarmupGroups(state.warmups), [state.warmups]);

  const filteredWarmups = useMemo(() => {
    const kw = warmupSearch.trim().toLowerCase();
    return state.warmups.filter(
      (w) =>
        w.enabled &&
        (!activeWarmupGroup || (w.category || '默认分组').trim() === activeWarmupGroup) &&
        (!kw || w.text.toLowerCase().includes(kw) || w.category.toLowerCase().includes(kw)),
    );
  }, [state.warmups, warmupSearch, activeWarmupGroup]);

  const sessionTopQuestions = useMemo(() => {
    const map = new Map<string, { text: string; count: number; topics: string[] }>();
    for (const c of comments) {
      if (c.isSystem || c.isAnchor || !c.isQuestion) continue;
      const key = normalizeText(c.text) || c.text;
      const prev = map.get(key) || { text: c.text, count: 0, topics: c.topics };
      prev.count += 1;
      map.set(key, prev);
    }
    return [...map.values()].sort((a, b) => b.count - a.count).slice(0, 6);
  }, [comments]);

  const latestOkLog = useMemo(() => llmLogs.find((l) => l.ok), [llmLogs]);

  const copyFallback = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onManualCopy?.(text);
    } catch {
      // ignore
    }
  };

  // ================= WARM-UP ROLE VIEW =================
  if (state.roleMode === 'warmup') {
    const threshold = Math.max(
      15,
      Math.min(MAX_IDLE_WARMUP_SECONDS, state.idleWarmupConfig.idleSeconds || 60),
    );
    const pct = Math.min(100, Math.round((idleElapsedSec / threshold) * 100));

    return (
      <div className="grid-2">
        <section className="col-pane">
          <div className="pane-head">
            <h3>暖场 · 客户兴趣提问（防冷场）</h3>
            <span className="tag amber">
              静默 {idleElapsedSec}s / 阈值 {threshold}s
            </span>
          </div>
          <div className="pane-scroll">
            <div className={`card ${warmupBannerOpen ? 'amber' : ''}`}>
              <div className="between">
                <strong>
                  {warmupBannerOpen
                    ? '⏰ 公屏已到达冷场阈值，可选择下方话题填入发送'
                    : '冷场监测进度 & 快捷阈值'}
                </strong>
                <button className="btn" onClick={onResetIdle}>
                  重置计时
                </button>
              </div>
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${pct}%` }} />
              </div>

              <div className="row wrap">
                <span className="muted">冷场提醒阈值：</span>
                <div className="chip-row">
                  {[30, 60, 120, 180, 300].map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      className={`chip amber ${state.idleWarmupConfig.idleSeconds === sec ? 'active' : ''}`}
                      onClick={() =>
                        void onSaveState({
                          ...state,
                          idleWarmupConfig: { ...state.idleWarmupConfig, idleSeconds: sec },
                        })
                      }
                    >
                      {sec}s
                    </button>
                  ))}
                </div>
                <input
                  className="input"
                  style={{ width: 65, padding: '4px 6px' }}
                  type="number"
                  min={15}
                  max={MAX_IDLE_WARMUP_SECONDS}
                  value={state.idleWarmupConfig.idleSeconds}
                  onChange={(e) =>
                    void onSaveState({
                      ...state,
                      idleWarmupConfig: {
                        ...state.idleWarmupConfig,
                        idleSeconds: Math.max(
                          15,
                          Math.min(
                            MAX_IDLE_WARMUP_SECONDS,
                            Number(e.target.value) || 60,
                          ),
                        ),
                      },
                    })
                  }
                />
              </div>

              <div className="row wrap">
                <label className="row muted">
                  <input
                    type="checkbox"
                    checked={state.idleWarmupConfig.enabled}
                    onChange={(e) =>
                      void onSaveState({
                        ...state,
                        idleWarmupConfig: { ...state.idleWarmupConfig, enabled: e.target.checked },
                      })
                    }
                  />
                  启用冷场提醒
                </label>
                <label className="row muted">
                  <input
                    type="checkbox"
                    checked={state.idleWarmupConfig.useAiWhenIdle}
                    onChange={(e) =>
                      void onSaveState({
                        ...state,
                        idleWarmupConfig: {
                          ...state.idleWarmupConfig,
                          useAiWhenIdle: e.target.checked,
                        },
                      })
                    }
                  />
                  冷场自动 AI 出题
                </label>
                <label className="row muted">
                  <input
                    type="checkbox"
                    checked={state.idleWarmupConfig.autoPrefillWhenEmpty}
                    onChange={(e) =>
                      void onSaveState({
                        ...state,
                        idleWarmupConfig: {
                          ...state.idleWarmupConfig,
                          autoPrefillWhenEmpty: e.target.checked,
                        },
                      })
                    }
                  />
                  空框自动预填（仍手动发）
                </label>
              </div>
            </div>

            {keepaliveStatus && (
              <div className="subbox">
                <div className="between" style={{ flexWrap: 'wrap' }}>
                  <span className="muted">
                    画面状态：
                    <strong>
                      {keepaliveStatus.videoState === 'paused'
                        ? `已暂停 ${keepaliveStatus.pausedDurationSec}s`
                        : keepaliveStatus.videoState === 'playing'
                          ? '播放中'
                          : keepaliveStatus.videoState}
                    </strong>
                    {keepaliveStatus.nextPulseInSec !== null &&
                      ` · 距下次保活 ${keepaliveStatus.nextPulseInSec}s`}
                  </span>
                  <div className="row">
                    <button className="btn" onClick={() => onKeepaliveCmd('recover_now')}>
                      检测左下角恢复
                    </button>
                    <button className="btn primary" onClick={() => onKeepaliveCmd('pulse_now')}>
                      播几秒保活
                    </button>
                  </div>
                </div>
              </div>
            )}

            <div className="between" style={{ marginTop: 4, flexWrap: 'wrap' }}>
              <strong>
                推荐暖场问题（{activeWarmupGroup ? `分组：${activeWarmupGroup}` : '全部分组不重复轮换'}）
              </strong>
              <div className="row wrap">
                <button
                  className="btn"
                  disabled={filteredWarmups.length === 0}
                  onClick={() => {
                    if (filteredWarmups.length === 0) return;
                    const pick =
                      filteredWarmups[Math.floor(Math.random() * filteredWarmups.length)];
                    onFillInput(pick.text, { source: 'warmup' });
                  }}
                >
                  🎲 本组随机填
                </button>
                <button className="btn" onClick={onSwapWarmups}>
                  换一批
                </button>
                <button className="btn amber" disabled={loadingWarmup} onClick={onAiWarmup}>
                  {loadingWarmup ? 'AI 生成中...' : 'AI 生成暖场问题'}
                </button>
                {warmupBannerOpen && (
                  <button className="btn" onClick={onDismissWarmup}>
                    收起提醒
                  </button>
                )}
              </div>
            </div>

            <div className="chip-row" style={{ marginTop: 2 }}>
              <button
                type="button"
                className={`chip amber ${!activeWarmupGroup ? 'active' : ''}`}
                onClick={() => onSelectWarmupGroup?.('')}
              >
                全部分组 ({state.warmups.filter((w) => w.enabled).length})
              </button>
              {warmupGroups.map((g) => (
                <button
                  key={g.name}
                  type="button"
                  className={`chip amber ${activeWarmupGroup === g.name ? 'active' : ''}`}
                  onClick={() => onSelectWarmupGroup?.(g.name)}
                >
                  {g.name} ({g.enabled})
                </button>
              ))}
            </div>

            {warmupSuggestions.map((w) => (
              <div key={w.id} className="card">
                <div className="between">
                  <span className="tag amber">{w.category}</span>
                  <div className="row">
                    <button className="btn" onClick={() => void copyFallback(w.text)}>
                      复制
                    </button>
                    <button
                      className="btn primary"
                      onClick={() => onFillInput(w.text, { source: 'warmup' })}
                    >
                      填入直播间输入框
                    </button>
                  </div>
                </div>
                <div style={{ fontSize: 14, lineHeight: 1.5 }}>{w.text}</div>
              </div>
            ))}
          </div>
        </section>

        <section className="col-pane">
          <div className="pane-head">
            <h3>暖场问题库、本场高频问题与商品速查</h3>
            <span className="muted">{filteredWarmups.length} 条可用</span>
          </div>
          <div className="pane-scroll">
            <div className="chip-row">
              <button
                type="button"
                className={`chip amber ${!activeWarmupGroup ? 'active' : ''}`}
                onClick={() => onSelectWarmupGroup?.('')}
              >
                全部 ({state.warmups.filter((w) => w.enabled).length})
              </button>
              {warmupGroups.map((g) => (
                <button
                  key={g.name}
                  type="button"
                  className={`chip amber ${activeWarmupGroup === g.name ? 'active' : ''}`}
                  onClick={() => onSelectWarmupGroup?.(g.name)}
                >
                  {g.name} ({g.enabled})
                </button>
              ))}
            </div>

            <div className="row">
              <input
                className="input"
                style={{ width: 110 }}
                list="console-warmup-cats"
                placeholder="分类"
                value={newWarmupCat}
                onChange={(e) => setNewWarmupCat(e.target.value)}
              />
              <datalist id="console-warmup-cats">
                {warmupGroups.map((g) => (
                  <option key={g.name} value={g.name} />
                ))}
              </datalist>
              <input
                className="input"
                placeholder="新增一条暖场问题..."
                value={quickWarmupInput}
                onChange={(e) => setQuickWarmupInput(e.target.value)}
              />
              <button
                className="btn primary"
                style={{ flexShrink: 0 }}
                onClick={() => {
                  const text = quickWarmupInput.trim();
                  if (!text) return;
                  const nextItem: WarmupTopicItem = {
                    id: generateId('warmup'),
                    category: newWarmupCat.trim() || '暖场引导',
                    text,
                    enabled: true,
                  };
                  setQuickWarmupInput('');
                  void onSaveState({ ...state, warmups: [nextItem, ...state.warmups] });
                }}
              >
                添加
              </button>
            </div>

            {sessionTopQuestions.length > 0 && (
              <div className="card">
                <strong>本场高频问题一键加暖场</strong>
                {sessionTopQuestions.map((q, idx) => {
                  const exists = hasSimilarWarmup(state.warmups, q.text);
                  return (
                    <div key={idx} className="subbox">
                      <div className="between">
                        <span>
                          {q.text} <span className="muted">({q.count}次)</span>
                        </span>
                        <button
                          className={`btn ${exists ? '' : 'amber'}`}
                          disabled={exists}
                          onClick={() => void onAddToWarmup(q.text, q.topics)}
                        >
                          {exists ? '已有' : '+加暖场'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <input
              className="input"
              placeholder="搜索暖场库..."
              value={warmupSearch}
              onChange={(e) => setWarmupSearch(e.target.value)}
            />

            {filteredWarmups.map((w) =>
              editingWarmup?.id === w.id ? (
                <div key={w.id} className="inline-edit-panel">
                  <div className="row">
                    <input
                      className="input"
                      style={{ width: 110 }}
                      value={editingWarmup.category}
                      onChange={(e) =>
                        setEditingWarmup({ ...editingWarmup, category: e.target.value })
                      }
                    />
                    <input
                      className="input"
                      value={editingWarmup.text}
                      onChange={(e) => setEditingWarmup({ ...editingWarmup, text: e.target.value })}
                    />
                    <button
                      className="btn primary"
                      onClick={() => {
                        void onSaveState({
                          ...state,
                          warmups: state.warmups.map((x) =>
                            x.id === w.id ? editingWarmup : x,
                          ),
                        });
                        setEditingWarmup(null);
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
                    <span className="tag">{w.category}</span>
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
                        删
                      </button>
                      <button
                        className="btn success"
                        onClick={() => onFillInput(w.text, { source: 'warmup' })}
                      >
                        填入
                      </button>
                    </div>
                  </div>
                  <div>{w.text}</div>
                </div>
              ),
            )}

            <div className="card" style={{ marginTop: 6 }}>
              <strong>商品参数速查</strong>
              {state.products.map((p) => (
                <div key={p.id} className="subbox">
                  <strong>
                    [{p.linkNo}] {p.name}
                  </strong>
                  {p.material && <div className="muted">材质：{p.material}</div>}
                  {(p.dimensions || p.specs) && (
                    <div className="muted">尺寸：{p.dimensions || p.specs}</div>
                  )}
                  {(p.courier || p.shipFrom) && (
                    <div className="muted">
                      快递/发货：{p.courier || '-'} | {p.shipFrom || '-'}
                    </div>
                  )}
                  <div className="muted">卖点：{p.sellingPoints}</div>
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>
    );
  }

  // ================= ADMIN & DUAL ROLE VIEW =================
  const autoMode = state.llmConfig.autoDraftMode;
  const isDualMode = state.roleMode === 'dual';
  const dualIdleThreshold = Math.max(
    15,
    Math.min(MAX_IDLE_WARMUP_SECONDS, state.idleWarmupConfig.idleSeconds || 60),
  );
  const dualIdlePct = Math.min(100, Math.round((idleElapsedSec / dualIdleThreshold) * 100));

  return (
    <>
      {activeReminder && (
        <div className="card" style={{ borderColor: '#3b82f6' }}>
          <div className="between">
            <span>
              <strong>⏰ 定时提醒：</strong>
              {activeReminder.title} — {activeReminder.content}
            </span>
            <div className="row">
              <button
                className="btn primary"
                onClick={() => {
                  onFillInput(activeReminder.content, { source: 'reminder' });
                  onDismissReminder();
                }}
              >
                填入直播间
              </button>
              <button className="btn" onClick={onDismissReminder}>
                稍后
              </button>
            </div>
          </div>
        </div>
      )}

      {isDualMode && (
        <div
          className={`card ${warmupBannerOpen ? 'amber' : ''}`}
          style={{ padding: '8px 12px', gap: 8 }}
        >
          <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
            <div className="row wrap">
              <strong>双工暖场条</strong>
              <span className="tag amber">
                静默 {idleElapsedSec}s / {dualIdleThreshold}s
              </span>
              {warmupBannerOpen && (
                <span className="tag amber">已达冷场阈值，可一键填入暖场话术</span>
              )}
            </div>
            <div className="row wrap">
              <button className="btn" onClick={onResetIdle}>
                重置计时
              </button>
              <button
                className="btn"
                disabled={filteredWarmups.length === 0}
                onClick={() => {
                  if (filteredWarmups.length === 0) return;
                  const pick =
                    filteredWarmups[Math.floor(Math.random() * filteredWarmups.length)];
                  onFillInput(pick.text, { source: 'warmup' });
                }}
              >
                🎲 随机填暖场
              </button>
              <button className="btn" onClick={onSwapWarmups}>
                换一批
              </button>
              <button className="btn amber" disabled={loadingWarmup} onClick={onAiWarmup}>
                {loadingWarmup ? 'AI 生成中...' : 'AI 暖场'}
              </button>
              {warmupBannerOpen && (
                <button className="btn" onClick={onDismissWarmup}>
                  收起提醒
                </button>
              )}
            </div>
          </div>
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${dualIdlePct}%` }} />
          </div>
          {warmupSuggestions.length > 0 && (
            <div className="chip-row">
              {warmupSuggestions.map((w) => (
                <button
                  key={w.id}
                  type="button"
                  className="chip amber"
                  title="点击直接填入直播间输入框"
                  onClick={() => onFillInput(w.text, { source: 'warmup' })}
                >
                  [{w.category}] {w.text}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="grid-2">
        {/* Left: Filtered Viewer Comment Stream */}
        <section className="col-pane">
          <div className="pane-head">
            <h3>
              公屏提问流 ({filteredComments.length})
              {noiseFilteredCount > 0 && (
                <span className="muted" style={{ fontWeight: 400, marginLeft: 8 }}>
                  已过滤 {noiseFilteredCount} 条刷屏/短弹幕（仍采集保存）
                </span>
              )}
            </h3>
            <div className="row">
              <select
                className="select"
                style={{ width: 135, padding: '4px 8px', fontSize: 12 }}
                value={autoMode}
                title="自动 AI 回复起草模式"
                onChange={(e) => {
                  const nextMode = e.target.value as AssistantStateBundle['llmConfig']['autoDraftMode'];
                  void onSaveState({
                    ...state,
                    llmConfig: {
                      ...state.llmConfig,
                      autoDraftMode: nextMode,
                      autoDraftUnmatched: nextMode !== 'off',
                    },
                  });
                }}
              >
                <option value="all_questions">自动AI: 提问+追问</option>
                <option value="all_buyer">自动AI: 全部有效买家</option>
                <option value="unmatched">自动AI: 仅未命中</option>
                <option value="off">自动AI: 关闭</option>
              </select>
            </div>
          </div>

          <div style={{ padding: '8px 14px', borderBottom: '1px solid var(--border)' }}>
            <div className="row wrap" style={{ marginBottom: 7 }}>
              <label className="row muted">
                <input
                  type="checkbox"
                  checked={state.filterConfig.questionOnly}
                  onChange={(e) =>
                    void onSaveState({
                      ...state,
                      filterConfig: { ...state.filterConfig, questionOnly: e.target.checked },
                    })
                  }
                />
                只看提问
              </label>
              <label className="row muted">
                <input
                  type="checkbox"
                  checked={state.filterConfig.hideAnchor}
                  onChange={(e) =>
                    void onSaveState({
                      ...state,
                      filterConfig: { ...state.filterConfig, hideAnchor: e.target.checked },
                    })
                  }
                />
                隐藏主播
              </label>
              <label className="row muted">
                <input
                  type="checkbox"
                  checked={pauseScroll}
                  onChange={(e) => onTogglePauseScroll(e.target.checked)}
                />
                暂停滚动
              </label>
              {noiseFilteredCount > 0 && (
                <label className="row muted">
                  <input
                    type="checkbox"
                    checked={showBlocked}
                    onChange={(e) => setShowBlocked(e.target.checked)}
                  />
                  临时查看已屏蔽 ({noiseFilteredCount})
                </label>
              )}
            </div>
            <input
              className="input"
              placeholder="搜索昵称或提问关键词..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>

          <div className="pane-scroll">
            {filteredComments.length === 0 && (
              <div className="card muted">
                等待符合过滤条件的直播间观众提问...（被屏蔽的「扣1/已拍」等短弹幕仍在后台采集保存，可在【设置】调整屏蔽规则或勾选上方「临时查看已屏蔽」）
              </div>
            )}
            {filteredComments.map((c) => {
              const verdict = verdictsById[c.id];
              const meta = commentMetaById[c.id];
              const ctxCount = meta?.ctxCount ?? 0;
              const hasAi = (draftsByComment[c.id] || []).length > 0;
              const topMatch = meta?.topMatch;
              const isSelected = selectedComment?.id === c.id;
              const isFilled = Boolean(filledRepliesByComment[c.id]);

              return (
                <div
                  key={c.id}
                  className={`feed-row ${isSelected ? 'selected' : ''}`}
                  onClick={() => onSelectComment(c)}
                >
                  <div className="between">
                    <div className="row wrap">
                      <strong>{c.author}</strong>
                      {c.isQuestion && <span className="tag q">问</span>}
                      {ctxCount > 0 && <span className="tag">上下文×{ctxCount}</span>}
                      {verdict && !verdict.visibleInAdmin && (
                        <span className="tag amber">{verdict.hiddenReason}</span>
                      )}
                    </div>
                    <div className="row">
                      {isFilled && <span className="tag ok">已填入</span>}
                      {!isFilled && hasAi && <span className="tag q">AI就绪</span>}
                      {!isFilled && !hasAi && topMatch && <span className="tag ok">FAQ</span>}
                      <span className="muted">{formatTime(c.timestamp)}</span>
                    </div>
                  </div>
                  <div style={{ fontSize: 15.5, lineHeight: 1.55 }}>{c.text}</div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Right: Context + AI / FAQ Replies + Docked Confirmation Composer */}
        <section className="col-pane">
          <div className="pane-head">
            <div className="row wrap">
              <h3>答疑与 AI 上下文工作区</h3>
              {latestOkLog && (
                <span className="tag ok">
                  最近 AI: 首字 {latestOkLog.ttftMs ?? latestOkLog.latencyMs}ms ·{' '}
                  {latestOkLog.tokensPerSec ?? 0} tok/s
                </span>
              )}
            </div>
            {selectedComment && (
              <button
                className="btn primary"
                disabled={loadingCommentId === selectedComment.id}
                onClick={() => onAiDraft(selectedComment, selectedUserContext)}
              >
                {loadingCommentId === selectedComment.id
                  ? 'AI 分析中...'
                  : '✨ 结合上下文 AI 起草'}
              </button>
            )}
          </div>

          <div className="pane-scroll">
            {!selectedComment ? (
              <div className="card muted">点击左侧任意观众弹幕，即可查看历史上下文与推荐回复</div>
            ) : (
              <>
                <div className="card">
                  <div className="between" style={{ flexWrap: 'wrap' }}>
                    <div className="row wrap">
                      <strong>{selectedComment.author}</strong>
                      {selectedComment.topics.map((t) => (
                        <span key={t} className="tag">
                          {t}
                        </span>
                      ))}
                    </div>
                    <div className="row">
                      <button
                        className="btn amber"
                        onClick={() =>
                          void onAddToWarmup(selectedComment.text, selectedComment.topics)
                        }
                      >
                        + 加入暖场库
                      </button>
                      <span className="muted">{formatTime(selectedComment.timestamp)}</span>
                    </div>
                  </div>
                  <div style={{ fontSize: 17, lineHeight: 1.5, fontWeight: 600 }}>
                    {selectedComment.text}
                  </div>

                  {selectedUserContext.length > 0 && (
                    <div className="ctx-thread">
                      <span className="muted" style={{ fontWeight: 600 }}>
                        该用户近期上下文（{selectedUserContext.length} 条）：
                      </span>
                      {selectedUserContext.map((turn, idx) => (
                        <div key={idx} className="ctx-line">
                          <span>•</span>
                          <span>
                            曾问：{turn.text}
                            {turn.reply ? ` → 已答：${turn.reply}` : ''}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {(draftsByComment[selectedComment.id] || []).length > 0 && (
                  <div className="card">
                    <strong>
                      AI 回复建议
                      {selectedUserContext.length > 0 ? '（已结合该用户上下文）' : ''}
                    </strong>
                    {(draftsByComment[selectedComment.id] || []).map((reply, idx) => (
                      <div key={idx} className="subbox">
                        <div className="between">
                          <span className="tag q">AI 方案 {idx + 1}</span>
                          <div className="row">
                            <button className="btn" onClick={() => onComposerChange(reply)}>
                              微调
                            </button>
                            <button
                              className="btn success"
                              onClick={() =>
                                onFillInput(reply, {
                                  commentId: selectedComment.id,
                                  source: 'ai',
                                })
                              }
                            >
                              填入直播间
                            </button>
                          </div>
                        </div>
                        <div style={{ fontSize: 13.5 }}>{reply}</div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="card">
                  <strong>本地 FAQ 匹配 ({selectedMatches.length})</strong>
                  {selectedMatches.length === 0 ? (
                    <div className="muted">暂未命中预设 FAQ，可使用上方「结合上下文 AI 起草」。</div>
                  ) : (
                    selectedMatches.map((m) => (
                      <div key={m.faq.id} className="subbox">
                        <div className="between">
                          <span className="tag ok">
                            {m.faq.category} · {Math.round(m.score * 100)}%
                          </span>
                          <div className="row">
                            <button className="btn" onClick={() => onComposerChange(m.faq.answer)}>
                              微调
                            </button>
                            <button
                              className="btn success"
                              onClick={() =>
                                onFillInput(m.faq.answer, {
                                  commentId: selectedComment.id,
                                  source: 'faq',
                                })
                              }
                            >
                              填入直播间
                            </button>
                          </div>
                        </div>
                        <div style={{ fontSize: 13.5 }}>{m.faq.answer}</div>
                      </div>
                    ))
                  )}
                </div>
              </>
            )}
          </div>

          <div className="dock-composer">
            <div className="between">
              <span className="muted">人工确认编辑框（仅填入编辑框，需手动回车发送）</span>
              <span className="muted">
                {composerText.length} / {state.llmConfig.maxReplyChars} 字
              </span>
            </div>
            <textarea
              className="textarea"
              style={{ minHeight: 64 }}
              value={composerText}
              onChange={(e) => onComposerChange(e.target.value)}
              placeholder="点击上方任意建议微调，或直接输入后填入直播间..."
            />
            <div className="row">
              <button
                className="btn success"
                style={{ flex: 1, padding: '8px 14px', fontSize: 13 }}
                disabled={!composerText.trim()}
                onClick={() =>
                  onFillInput(composerText, {
                    commentId: selectedComment?.id,
                    source: 'composer',
                  })
                }
              >
                填入直播间输入框
              </button>
              <button
                className="btn"
                disabled={!composerText.trim()}
                onClick={() => void copyFallback(composerText)}
              >
                复制
              </button>
              <button className="btn" onClick={() => onComposerChange('')}>
                清空
              </button>
            </div>
          </div>
        </section>
      </div>
    </>
  );
}
