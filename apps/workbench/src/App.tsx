import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  APP_FULL_TITLE,
  createDefaultStateBundle,
  createWarmupFromQuestion,
  evaluateCommentFilter,
  extractUserContext,
  formatDateKey,
  generateId,
  hasSimilarWarmup,
  matchFaqs,
  pickWarmupSuggestions,
  type AssistantStateBundle,
  type BridgeWsMessage,
  type CloudClientStatus,
  type CommentItem,
  type LlmLogEntry,
  type RemoteNoticePayload,
  type ReminderRule,
  type RoomStatus,
  type StreamKeepaliveStatus,
  type UserContextTurn,
  type WarmupTopicItem,
  type WorkspaceRoleMode,
} from '@douyin-assistant/shared';
import { api } from './api';
import { KpiView } from './components/KpiView';
import { LibraryView, type LibSection } from './components/LibraryView';
import { LiveConsoleView } from './components/LiveConsoleView';
import { SettingsView } from './components/SettingsView';
import { StoresView } from './components/StoresView';
import { TopicsView } from './components/TopicsView';
import './styles.css';

type NavKey = 'console' | 'library' | 'stores' | 'topics' | 'kpi' | 'settings';

const MAX_COMMENT_MAP_ENTRIES = 400;

function pruneRecordByComments<T>(
  record: Record<string, T>,
  activeIds: Set<string>,
  maxEntries = MAX_COMMENT_MAP_ENTRIES,
): Record<string, T> {
  const keys = Object.keys(record);
  if (keys.length <= maxEntries) return record;
  const next: Record<string, T> = {};
  let kept = 0;
  for (const k of keys) {
    if (activeIds.has(k)) {
      next[k] = record[k];
      kept += 1;
    }
  }
  for (let i = keys.length - 1; i >= 0 && kept < maxEntries; i -= 1) {
    const k = keys[i];
    if (!(k in next)) {
      next[k] = record[k];
      kept += 1;
    }
  }
  return next;
}

function pruneAutoDraftedIds(
  set: Set<string>,
  activeIds: Set<string>,
  maxEntries = MAX_COMMENT_MAP_ENTRIES,
): void {
  if (set.size <= maxEntries) return;
  for (const id of set) {
    if (set.size <= maxEntries) break;
    if (!activeIds.has(id)) {
      set.delete(id);
    }
  }
  while (set.size > maxEntries) {
    const first = set.values().next().value;
    if (first === undefined) break;
    set.delete(first);
  }
}

function App() {
  const [nav, setNav] = useState<NavKey>('console');
  const [state, setState] = useState<AssistantStateBundle>(createDefaultStateBundle);
  const [roomStatus, setRoomStatus] = useState<RoomStatus>({
    connected: false,
    roomId: '',
    roomTitle: '待连接抖音直播间',
    url: '',
    lastUpdated: 0,
  });
  const [wsConnected, setWsConnected] = useState(false);

  const [comments, setComments] = useState<CommentItem[]>([]);
  const [filledRepliesByComment, setFilledRepliesByComment] = useState<Record<string, string>>({});
  const [selectedCommentId, setSelectedCommentId] = useState<string | undefined>(undefined);
  const [draftsByComment, setDraftsByComment] = useState<Record<string, string[]>>({});
  const [loadingCommentId, setLoadingCommentId] = useState<string | null>(null);
  const [composerText, setComposerText] = useState('');
  const [pauseScroll, setPauseScroll] = useState(false);

  const [lastInteractionAt, setLastInteractionAt] = useState(() => Date.now());
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [recentWarmups, setRecentWarmups] = useState<string[]>([]);
  const [warmupSuggestions, setWarmupSuggestions] = useState<WarmupTopicItem[]>([]);
  const [warmupBannerOpen, setWarmupBannerOpen] = useState(false);
  const [loadingWarmup, setLoadingWarmup] = useState(false);

  const [activeReminder, setActiveReminder] = useState<ReminderRule | null>(null);
  const [llmLogs, setLlmLogs] = useState<LlmLogEntry[]>([]);
  const [keepaliveStatus, setKeepaliveStatus] = useState<StreamKeepaliveStatus | null>(null);
  const [cloudStatus, setCloudStatus] = useState<CloudClientStatus | null>(null);
  const [liveKpiCount, setLiveKpiCount] = useState(0);
  const [librarySectionHint, setLibrarySectionHint] = useState<LibSection | undefined>(undefined);
  const [toast, setToast] = useState<{ msg: string; err: boolean } | null>(null);
  const [remoteNotice, setRemoteNotice] = useState<RemoteNoticePayload | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const pauseRef = useRef(pauseScroll);
  pauseRef.current = pauseScroll;
  const stateRef = useRef(state);
  stateRef.current = state;
  const commentsRef = useRef(comments);
  commentsRef.current = comments;
  const filledRef = useRef(filledRepliesByComment);
  filledRef.current = filledRepliesByComment;
  const lastInteractionAtRef = useRef(lastInteractionAt);
  lastInteractionAtRef.current = lastInteractionAt;
  const recentWarmupsRef = useRef(recentWarmups);
  recentWarmupsRef.current = recentWarmups;
  const autoDraftedIdsRef = useRef(new Set<string>());
  const lastAlertAtRef = useRef(0);
  const lastAutoDraftAtRef = useRef(0);
  const reminderFiredRef = useRef<Record<string, number>>({});
  const wsBackoffRef = useRef(1500);
  const wsLastPongRef = useRef(Date.now());

  const notify = useCallback((msg: string, err = false) => {
    setToast({ msg, err });
  }, []);

  useEffect(() => {
    document.title = APP_FULL_TITLE;
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 3500);
    return () => window.clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    if (!remoteNotice?.autoCloseSeconds || remoteNotice.autoCloseSeconds <= 0) return;
    const timer = window.setTimeout(() => setRemoteNotice(null), remoteNotice.autoCloseSeconds * 1000);
    return () => window.clearTimeout(timer);
  }, [remoteNotice]);

  const refreshLogs = useCallback(async () => {
    try {
      const list = await api.getLlmLogs();
      setLlmLogs(list);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const [loadedState, logs, todayTopics, cloudRes] = await Promise.all([
          api.getState(),
          api.getLlmLogs(),
          api.getTopics(formatDateKey()),
          api.getCloudStatus().catch(() => null),
        ]);
        setState(loadedState);
        if (cloudRes?.ok) setCloudStatus(cloudRes.status);
        setWarmupSuggestions(
          pickWarmupSuggestions(
            loadedState.warmups,
            loadedState.faqs,
            [],
            3,
            loadedState.idleWarmupConfig.activeWarmupGroup,
          ),
        );
        setLlmLogs(logs);
        if (todayTopics.records?.length) {
          const restoredComments: CommentItem[] = [];
          const restoredDrafts: Record<string, string[]> = {};
          const restoredFilled: Record<string, string> = {};
          for (const r of todayTopics.records.slice(0, 60)) {
            restoredComments.push({
              id: r.id,
              roomId: r.roomId,
              roomTitle: r.roomTitle,
              author: r.author,
              text: r.text,
              isAnchor: false,
              isSystem: false,
              isQuestion: r.isQuestion,
              topics: r.topics,
              timestamp: r.timestamp,
            });
            if (r.aiDrafts?.length) restoredDrafts[r.id] = r.aiDrafts;
            if (r.filledText) restoredFilled[r.id] = r.filledText;
          }
          setComments(restoredComments);
          setDraftsByComment(restoredDrafts);
          setFilledRepliesByComment(restoredFilled);
        }
      } catch {
        notify('初始化读取本地服务数据失败', true);
      }
    })();
  }, [notify]);

  const handleFillInput = useCallback(
    (text: string, opts?: { commentId?: string; source?: string; onlyIfEmpty?: boolean }) => {
      const cleaned = text.trim();
      if (!cleaned) return;
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        notify('本地 WebSocket 未连接，请检查本地服务状态', true);
        return;
      }
      ws.send(
        JSON.stringify({
          type: 'FILL_INPUT',
          payload: {
            requestId: generateId('fill'),
            text: cleaned,
            onlyIfEmpty: opts?.onlyIfEmpty,
            commentId: opts?.commentId,
            source: opts?.source,
          },
        } satisfies BridgeWsMessage),
      );
      if (opts?.source === 'warmup') {
        setRecentWarmups((prev) => [cleaned, ...prev].slice(0, 12));
        setWarmupBannerOpen(false);
      }
    },
    [notify],
  );

  const handleKeepaliveCmd = useCallback(
    (action: 'pulse_now' | 'recover_now') => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        notify('本地 WebSocket 未连接，无法发送保活指令', true);
        return;
      }
      ws.send(
        JSON.stringify({
          type: 'STREAM_KEEPALIVE_CMD',
          payload: { action },
        } satisfies BridgeWsMessage),
      );
      notify(action === 'pulse_now' ? '已向直播间发送播几秒保活指令' : '已向直播间发送左下角恢复检测指令');
    },
    [notify],
  );

  const handleAiDraft = useCallback(
    async (c: CommentItem, explicitContext?: UserContextTurn[], isAuto = false) => {
      setLoadingCommentId(c.id);
      try {
        const historyWithReplies = commentsRef.current.map((item) => ({
          ...item,
          filledText: filledRef.current[item.id],
        }));
        const ctx =
          explicitContext ??
          extractUserContext(
            c,
            historyWithReplies,
            stateRef.current.llmConfig.contextWindowSize || 5,
          );
        const res = await api.draftReply(c, stateRef.current, ctx);

        if (res.ok && res.replies.length > 0) {
          setDraftsByComment((prev) => {
            const activeIds = new Set(commentsRef.current.map((item) => item.id));
            activeIds.add(c.id);
            return pruneRecordByComments({ ...prev, [c.id]: res.replies }, activeIds);
          });
          if (!isAuto) {
            setComposerText(res.replies[0]);
            notify(
              `AI 生成 ${res.replies.length} 条回复${ctx.length > 0 ? '（已结合上下文）' : ''} (首字 ${res.ttftMs ?? res.latencyMs}ms · ${res.tokensPerSec ?? 0} tok/s)`,
            );
          }
          if (
            isAuto &&
            (stateRef.current.roleMode === 'admin' || stateRef.current.roleMode === 'dual') &&
            stateRef.current.llmConfig.autoPrefillAiReply
          ) {
            handleFillInput(res.replies[0], {
              commentId: c.id,
              source: 'ai-auto',
              onlyIfEmpty: true,
            });
          }
        } else if (!isAuto) {
          notify(res.error || 'AI 起草失败', true);
        }
      } catch (err) {
        if (!isAuto) {
          notify(err instanceof Error ? `AI 起草失败：${err.message}` : 'AI 起草失败', true);
        }
      } finally {
        setLoadingCommentId((prev) => (prev === c.id ? null : prev));
      }
    },
    [notify, handleFillInput],
  );

  const handleAiWarmup = useCallback(async () => {
    setLoadingWarmup(true);
    try {
      const recentTopics = [
        ...new Set(commentsRef.current.slice(0, 20).flatMap((c) => c.topics)),
      ].slice(0, 6);
      const res = await api.draftWarmup(recentWarmupsRef.current, recentTopics, stateRef.current);
      if (res.ok && res.replies.length > 0) {
        setWarmupSuggestions(
          res.replies.map((text, idx) => ({
            id: `wb_ai_${Date.now()}_${idx}`,
            category: 'AI暖场',
            text,
            enabled: true,
          })),
        );
        setWarmupBannerOpen(true);
        notify(
          `AI 已生成 ${res.replies.length} 条暖场话题 (${res.ttftMs ?? res.latencyMs}ms · ${res.tokensPerSec ?? 0} tok/s)`,
        );
        if (stateRef.current.idleWarmupConfig.autoPrefillWhenEmpty) {
          handleFillInput(res.replies[0], { source: 'warmup', onlyIfEmpty: true });
        }
      } else {
        notify(res.error || 'AI 暖场生成失败', true);
      }
    } catch (err) {
      notify(err instanceof Error ? `AI 暖场生成失败：${err.message}` : 'AI 暖场生成失败', true);
    } finally {
      setLoadingWarmup(false);
    }
  }, [notify, handleFillInput]);

  useEffect(() => {
    let closed = false;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;

    const connectWs = () => {
      if (closed) return;
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${location.host}/ws?role=workbench`);
      wsRef.current = ws;

      ws.addEventListener('open', () => {
        if (closed || wsRef.current !== ws) {
          try {
            ws.close();
          } catch {
            // ignore
          }
          return;
        }
        setWsConnected(true);
        wsBackoffRef.current = 1500;
        wsLastPongRef.current = Date.now();
        if (pingTimer !== null) window.clearInterval(pingTimer);
        pingTimer = window.setInterval(() => {
          if (closed || wsRef.current !== ws || ws.readyState !== WebSocket.OPEN) return;
          if (Date.now() - wsLastPongRef.current > 45_000) {
            ws.close();
            return;
          }
          ws.send(JSON.stringify({ type: 'PING', payload: Date.now() }));
        }, 20_000);
      });

      ws.addEventListener('message', (ev) => {
        if (closed || wsRef.current !== ws) return;
        wsLastPongRef.current = Date.now();
        try {
          const msg = JSON.parse(String(ev.data)) as BridgeWsMessage;
          if (msg.type === 'PONG') return;
          if (msg.type === 'ROOM_STATUS') {
            setRoomStatus(msg.payload);
          } else if (msg.type === 'STREAM_KEEPALIVE_STATUS') {
            setKeepaliveStatus(msg.payload);
          } else if (msg.type === 'STATE_UPDATED') {
            setState(msg.payload);
          } else if (msg.type === 'CLOUD_STATUS') {
            setCloudStatus(msg.payload);
          } else if (msg.type === 'CLOUD_NOTICE') {
            if (
              msg.payload.displayMode === 'modal' ||
              msg.payload.displayMode === 'fullscreen_danmaku'
            ) {
              setRemoteNotice(msg.payload);
            } else {
              notify(
                `【云端通知 · ${msg.payload.from}】${msg.payload.message}`,
                msg.payload.level === 'warning',
              );
            }
          } else if (msg.type === 'OPERATOR_KPI_EVENT') {
            setLiveKpiCount((n) => n + 1);
          } else if (msg.type === 'LLM_LOG_NEW') {
            setLlmLogs((prev) => [msg.payload, ...prev].slice(0, 50));
          } else if (msg.type === 'INTERACTION_RESET') {
            setLastInteractionAt(Date.now());
            setWarmupBannerOpen(false);
          } else if (msg.type === 'TOPIC_RECORD_UPDATED') {
            const rec = msg.payload;
            if (rec?.id) {
              const activeIds = new Set(commentsRef.current.map((item) => item.id));
              activeIds.add(rec.id);
              if (rec.aiDrafts?.length) {
                setDraftsByComment((prev) =>
                  pruneRecordByComments({ ...prev, [rec.id]: rec.aiDrafts! }, activeIds),
                );
              }
              if (rec.filledText) {
                setFilledRepliesByComment((prev) =>
                  pruneRecordByComments({ ...prev, [rec.id]: rec.filledText! }, activeIds),
                );
              }
            }
          } else if (msg.type === 'FILL_RESULT') {
            const { result, commentId, text } = msg.payload;
            if (result.ok) {
              setLastInteractionAt(Date.now());
              if (commentId) {
                setFilledRepliesByComment((prev) => {
                  const activeIds = new Set(commentsRef.current.map((item) => item.id));
                  activeIds.add(commentId);
                  return pruneRecordByComments({ ...prev, [commentId]: text }, activeIds);
                });
              }
              notify(result.message);
            } else if (result.method !== 'skipped-not-empty') {
              notify(result.message, true);
            }
          } else if (msg.type === 'COMMENT_NEW') {
            const { comment } = msg.payload;
            const maxComments = Math.max(50, stateRef.current.filterConfig.maxDisplayComments || 200);
            if (!pauseRef.current) {
              setComments((prev) => {
                const nextList = [comment, ...prev].slice(0, maxComments);
                const activeIds = new Set(nextList.map((item) => item.id));
                pruneAutoDraftedIds(autoDraftedIdsRef.current, activeIds);
                return nextList;
              });
            }
            if (!comment.isSystem && !comment.isAnchor) {
              setLastInteractionAt(Date.now());
              setWarmupBannerOpen(false);

              const llm = stateRef.current.llmConfig;
              const autoMode = llm.autoDraftMode;
              const ctx = extractUserContext(
                comment,
                commentsRef.current,
                llm.contextWindowSize || 5,
              );
              const verdict = evaluateCommentFilter(comment, stateRef.current.filterConfig, {
                hasUserContext: ctx.length > 0,
                autoDraftMode: autoMode,
              });
              if (
                (stateRef.current.roleMode === 'admin' || stateRef.current.roleMode === 'dual') &&
                autoMode !== 'off' &&
                verdict.eligibleForAutoAi &&
                llm.apiKey.trim() &&
                !autoDraftedIdsRef.current.has(comment.id)
              ) {
                const matches = matchFaqs(comment.text, stateRef.current.faqs);
                const shouldRun =
                  autoMode === 'all_questions' ||
                  autoMode === 'all_buyer' ||
                  (autoMode === 'unmatched' && matches.length === 0);
                const now = Date.now();
                const cooldown = Math.max(400, llm.autoDraftCooldownMs || 1500);
                if (shouldRun && now - lastAutoDraftAtRef.current >= cooldown) {
                  lastAutoDraftAtRef.current = now;
                  autoDraftedIdsRef.current.add(comment.id);
                  const activeIds = new Set(commentsRef.current.map((item) => item.id));
                  activeIds.add(comment.id);
                  pruneAutoDraftedIds(autoDraftedIdsRef.current, activeIds);
                  void handleAiDraft(comment, ctx, true);
                }
              }
            }
          }
        } catch {
          // ignore
        }
      });

      ws.addEventListener('close', () => {
        if (wsRef.current !== ws) return;
        setWsConnected(false);
        wsRef.current = null;
        if (pingTimer !== null) {
          window.clearInterval(pingTimer);
          pingTimer = null;
        }
        if (!closed) {
          const delay = wsBackoffRef.current;
          wsBackoffRef.current = Math.min(8000, Math.round(delay * 1.5));
          reconnectTimer = window.setTimeout(connectWs, delay);
        }
      });
    };

    connectWs();

    return () => {
      closed = true;
      if (pingTimer !== null) window.clearInterval(pingTimer);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      const activeWs = wsRef.current;
      wsRef.current = null;
      activeWs?.close();
    };
  }, [notify, handleAiDraft]);

  // Prune comment-keyed caches periodically as comments roll over in long sessions
  useEffect(() => {
    const activeIds = new Set(comments.map((c) => c.id));
    pruneAutoDraftedIds(autoDraftedIdsRef.current, activeIds);
    setDraftsByComment((prev) => pruneRecordByComments(prev, activeIds));
    setFilledRepliesByComment((prev) => pruneRecordByComments(prev, activeIds));
  }, [comments]);

  const needsLiveIdleTicker =
    nav === 'console' && (state.roleMode === 'warmup' || state.roleMode === 'dual');

  // Gate 1s nowTick timer so admin mode and inactive views do not re-render every second
  useEffect(() => {
    if (!needsLiveIdleTicker) return;
    setNowTick(Date.now());
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [needsLiveIdleTicker]);

  // Background check for minute-scale reminders & off-tab idle warmup triggers without 1s re-renders
  useEffect(() => {
    const runScheduledChecks = () => {
      const now = Date.now();
      const st = stateRef.current;
      const cfg = st.idleWarmupConfig;
      const elapsedSec = Math.floor((now - lastInteractionAtRef.current) / 1000);
      if (
        (st.roleMode === 'warmup' || st.roleMode === 'dual') &&
        cfg.enabled &&
        elapsedSec >= cfg.idleSeconds &&
        (now - lastAlertAtRef.current) / 1000 >= cfg.cooldownSeconds
      ) {
        lastAlertAtRef.current = now;
        const next = pickWarmupSuggestions(
          st.warmups,
          st.faqs,
          recentWarmupsRef.current,
          3,
          cfg.activeWarmupGroup,
        );
        setWarmupSuggestions(next);
        setWarmupBannerOpen(true);

        if (cfg.useAiWhenIdle && st.llmConfig.apiKey.trim()) {
          void handleAiWarmup();
        } else if (cfg.autoPrefillWhenEmpty && next[0]) {
          handleFillInput(next[0].text, { source: 'warmup', onlyIfEmpty: true });
        }
      }

      for (const rule of st.reminders) {
        if (!rule.enabled) continue;
        const intervalMs = Math.max(1, rule.intervalMinutes) * 60_000;
        const last = reminderFiredRef.current[rule.id] || 0;
        if (last === 0) {
          reminderFiredRef.current[rule.id] = now;
        } else if (now - last >= intervalMs) {
          reminderFiredRef.current[rule.id] = now;
          setActiveReminder(rule);
          break;
        }
      }
    };

    const intervalMs = needsLiveIdleTicker ? 1000 : 10_000;
    const timer = window.setInterval(runScheduledChecks, intervalMs);
    return () => window.clearInterval(timer);
  }, [needsLiveIdleTicker, handleAiWarmup, handleFillInput]);

  const idleElapsedSec = needsLiveIdleTicker
    ? Math.max(0, Math.floor((nowTick - lastInteractionAt) / 1000))
    : 0;

  const handleSaveState = useCallback(
    async (next: AssistantStateBundle): Promise<AssistantStateBundle | null> => {
      try {
        const saved = await api.saveState(next);
        setState(saved);
        return saved;
      } catch (err) {
        notify(err instanceof Error ? `保存配置失败：${err.message}` : '保存配置失败', true);
        return null;
      }
    },
    [notify],
  );

  const handleSwitchStore = async (storeId: string) => {
    try {
      const saved = await api.switchStore(storeId);
      setState(saved);
      const active = saved.stores.find((s) => s.id === saved.activeStoreId);
      notify(`已切换到店铺「${active?.name || storeId}」`);
    } catch (err) {
      notify(err instanceof Error ? `切换店铺失败：${err.message}` : '切换店铺失败', true);
    }
  };

  const handleBindCurrentRoom = async (
    storeId: string,
    bindBy: 'roomId' | 'title' | 'both' = 'both',
  ) => {
    try {
      const saved = await api.bindCurrentRoomToStore(storeId, bindBy);
      setState(saved);
      notify('已将当前直播间绑定到店铺规则');
    } catch (err) {
      notify(err instanceof Error ? `绑定直播间失败：${err.message}` : '绑定直播间失败', true);
    }
  };

  const handleAddToWarmup = async (text: string, topics: string[] = []) => {
    if (hasSimilarWarmup(state.warmups, text)) {
      notify('暖场库中已存在相同或相近问题');
      return;
    }
    const item = createWarmupFromQuestion(text, topics);
    const saved = await handleSaveState({ ...state, warmups: [item, ...state.warmups] });
    if (saved) {
      notify(`已将「${item.text.slice(0, 18)}…」加入暖场话术库`);
    }
  };

  const handleSwitchRole = (roleMode: WorkspaceRoleMode) => {
    if (state.roleMode === roleMode) return;
    setNav('console');
    void handleSaveState({ ...state, roleMode }).then((saved) => {
      if (!saved) return;
      notify(
        roleMode === 'admin'
          ? '已切换为【管理员 · 答疑模式】（自动过滤刷屏并起草上下文回复）'
          : roleMode === 'dual'
            ? '已切换为【双工模式 · 答疑+暖场】（同时启用管理员答疑与冷场暖场辅助）'
            : '已切换为【暖场 · 提问模式】（聚焦客户兴趣话题与冷场暖场）',
      );
    });
  };

  const handleSwapWarmups = () => {
    const used = [...warmupSuggestions.map((w) => w.text), ...recentWarmups].slice(0, 12);
    setRecentWarmups(used);
    setWarmupSuggestions(
      pickWarmupSuggestions(
        state.warmups,
        state.faqs,
        used,
        3,
        state.idleWarmupConfig.activeWarmupGroup,
      ),
    );
  };

  const handleSelectWarmupGroup = (group: string) => {
    const nextIdle = { ...state.idleWarmupConfig, activeWarmupGroup: group };
    void handleSaveState({ ...state, idleWarmupConfig: nextIdle });
    setWarmupSuggestions(pickWarmupSuggestions(state.warmups, state.faqs, [], 3, group));
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span>{APP_FULL_TITLE}</span>
          <span className="tag ok">仅填框 · 手动发</span>
        </div>

        <div className="row" style={{ gap: 6 }}>
          <select
            className="select"
            style={{ width: 170, padding: '4px 8px', fontSize: 12 }}
            title="切换当前激活店铺（不同店铺独立话术/知识库/屏蔽规则）"
            value={state.activeStoreId}
            onChange={(e) => void handleSwitchStore(e.target.value)}
          >
            {(state.stores || []).map((s) => (
              <option key={s.id} value={s.id}>
                🏪 {s.name}
              </option>
            ))}
          </select>
        </div>

        <div className="role-switch" role="group" aria-label="工作模式切换">
          <button
            className={`role-btn ${state.roleMode === 'admin' ? 'admin-active' : ''}`}
            onClick={() => handleSwitchRole('admin')}
          >
            管理员 · 答疑
          </button>
          <button
            className={`role-btn ${state.roleMode === 'warmup' ? 'warmup-active' : ''}`}
            onClick={() => handleSwitchRole('warmup')}
          >
            暖场 · 提问
          </button>
          <button
            className={`role-btn ${state.roleMode === 'dual' ? 'dual-active' : ''}`}
            onClick={() => handleSwitchRole('dual')}
          >
            双工 · 全能
          </button>
        </div>

        <nav className="nav-tabs">
          {(
            [
              ['console', '工作台'],
              ['library', '话术库'],
              ['stores', '多店管理'],
              ['topics', '话题导出'],
              ['kpi', '中控考核'],
              ['settings', '设置'],
            ] as Array<[NavKey, string]>
          ).map(([k, lbl]) => (
            <button
              key={k}
              className={`nav-btn ${nav === k ? 'active' : ''}`}
              onClick={() => {
                if (k === 'library') setLibrarySectionHint(undefined);
                setNav(k);
              }}
            >
              {lbl}
            </button>
          ))}
        </nav>

        <div className="status-pills">
          <span
            className={`pill ${cloudStatus?.loggedIn && cloudStatus.connected ? 'ok' : ''}`}
            style={{ cursor: 'pointer' }}
            title="点击管理云端登录与团队同步"
            onClick={() => setNav('settings')}
          >
            👤 {cloudStatus?.user?.displayName || state.cloudConfig?.displayName || '本地中控'}
            {cloudStatus?.loggedIn ? (cloudStatus.connected ? ' · 云端在线' : ' · 离线') : ''}
          </span>
          {keepaliveStatus && keepaliveStatus.pausedDurationSec > 0 && (
            <span className="tag amber">
              {keepaliveStatus.measureOnlyMode ? '测算中 · ' : ''}画面已暂停{' '}
              {keepaliveStatus.pausedDurationSec}s
            </span>
          )}
          <span className={`pill ${wsConnected && roomStatus.connected ? 'ok' : 'warn'}`}>
            {wsConnected
              ? roomStatus.connected
                ? `● ${roomStatus.roomTitle}`
                : '● 待连直播间'
              : '○ 服务重连中'}
          </span>
        </div>
      </header>

      {toast && (
        <div className={`banner-toast ${toast.err ? 'err' : ''}`}>
          <span>{toast.msg}</span>
          <button className="btn" onClick={() => setToast(null)}>
            关闭
          </button>
        </div>
      )}

      {remoteNotice && (
        <div
          className={`workbench-remote-notice ${
            remoteNotice.displayMode === 'fullscreen_danmaku' ? 'fullscreen' : ''
          } ${remoteNotice.level === 'warning' ? 'warning' : ''}`}
        >
          {remoteNotice.displayMode === 'fullscreen_danmaku' && (
            <div className="workbench-danmaku-layer" aria-hidden="true">
              {Array.from({ length: 3 }).map((_, idx) => (
                <span
                  key={idx}
                  style={{
                    animationDelay: `${idx * 0.45}s`,
                    animationDuration: `${7.5 + (idx % 3)}s`,
                  }}
                >
                  {remoteNotice.message}
                </span>
              ))}
            </div>
          )}
          <div className="workbench-remote-card">
            <div className="between">
              <span className="tag amber">
                {remoteNotice.displayMode === 'fullscreen_danmaku'
                  ? '顶部弹幕强提醒'
                  : '后台强提醒'}
              </span>
              <span className="muted">来自：{remoteNotice.from}</span>
            </div>
            <div className="workbench-remote-message">{remoteNotice.message}</div>
            <div className="between">
              <span className="muted">
                {new Date(remoteNotice.timestamp).toLocaleTimeString('zh-CN', { hour12: false })}
              </span>
              <button className="btn amber" onClick={() => setRemoteNotice(null)}>
                我已知悉
              </button>
            </div>
          </div>
        </div>
      )}

      <main className="main-area">
        {nav === 'console' && (
          <LiveConsoleView
            state={state}
            comments={comments}
            filledRepliesByComment={filledRepliesByComment}
            selectedCommentId={selectedCommentId}
            onSelectComment={(c) => setSelectedCommentId(c.id)}
            draftsByComment={draftsByComment}
            loadingCommentId={loadingCommentId}
            llmLogs={llmLogs}
            keepaliveStatus={keepaliveStatus}
            onKeepaliveCmd={handleKeepaliveCmd}
            onAddToWarmup={handleAddToWarmup}
            onAiDraft={(c, ctx) => void handleAiDraft(c, ctx, false)}
            composerText={composerText}
            onComposerChange={setComposerText}
            onFillInput={handleFillInput}
            onSaveState={handleSaveState}
            pauseScroll={pauseScroll}
            onTogglePauseScroll={setPauseScroll}
            idleElapsedSec={idleElapsedSec}
            warmupBannerOpen={warmupBannerOpen}
            warmupSuggestions={warmupSuggestions}
            loadingWarmup={loadingWarmup}
            onSwapWarmups={handleSwapWarmups}
            onAiWarmup={() => void handleAiWarmup()}
            onDismissWarmup={() => setWarmupBannerOpen(false)}
            onResetIdle={() => {
              setLastInteractionAt(Date.now());
              setWarmupBannerOpen(false);
            }}
            onSelectWarmupGroup={handleSelectWarmupGroup}
            onManualCopy={(text) => {
              void api
                .recordKpiEvent({
                  actionType: 'manual_copy',
                  source: 'manual_copy',
                  textPreview: text.slice(0, 80),
                })
                .catch(() => {});
            }}
            activeReminder={activeReminder}
            onDismissReminder={() => setActiveReminder(null)}
          />
        )}

        {nav === 'library' && (
          <LibraryView
            state={state}
            initialSection={librarySectionHint}
            onSaveState={handleSaveState}
            onApplySyncedState={(next) => setState(next)}
            onNotify={notify}
          />
        )}

        {nav === 'stores' && (
          <StoresView
            state={state}
            roomStatus={roomStatus}
            onSaveState={handleSaveState}
            onSwitchStore={handleSwitchStore}
            onBindCurrentRoom={handleBindCurrentRoom}
            onOpenLibrary={() => {
              setLibrarySectionHint(undefined);
              setNav('library');
            }}
            onNotify={notify}
          />
        )}

        {nav === 'topics' && (
          <TopicsView state={state} onSaveState={handleSaveState} onNotify={notify} />
        )}

        {nav === 'kpi' && (
          <KpiView
            state={state}
            cloudStatus={cloudStatus}
            liveEventsCount={liveKpiCount}
            onNotify={notify}
          />
        )}

        {nav === 'settings' && (
          <SettingsView
            state={state}
            logs={llmLogs}
            keepaliveStatus={keepaliveStatus}
            cloudStatus={cloudStatus}
            onCloudStatusChange={setCloudStatus}
            onStateSynced={setState}
            onOpenBundleTransfer={() => {
              setLibrarySectionHint('bundle');
              setNav('library');
            }}
            onKeepaliveCmd={handleKeepaliveCmd}
            onRefreshLogs={() => void refreshLogs()}
            onClearLogs={async () => {
              try {
                await api.clearLlmLogs();
                setLlmLogs([]);
                notify('已清空日志');
              } catch (err) {
                notify(err instanceof Error ? `清空日志失败：${err.message}` : '清空日志失败', true);
              }
            }}
            onSaveState={handleSaveState}
            onNotify={notify}
          />
        )}
      </main>
    </div>
  );
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(<App />);
}
