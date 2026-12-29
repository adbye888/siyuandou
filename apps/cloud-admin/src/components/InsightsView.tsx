import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  applyStoreToState,
  collectAllWarmupAccountNicknames,
  formatDateKey,
  generateId,
  getBuyerTagMeta,
  isLikelyUnmaskedNickname,
  normalizeForbiddenPhrases,
  sanitizeWarmupAccountNicknames,
  type AiAnalysisScope,
  type AiFaqSuggestion,
  type AiReplySuggestion,
  type AiWarmupSuggestion,
  type AssistantStateBundle,
  type CloudAiAnalysisJob,
  type CloudAiAnalysisResult,
  type CloudTopicInsights,
  type CloudTopicRecord,
  type CloudUserPublic,
  type StoreProfile,
  type TopicMessageKind,
} from '@douyin-assistant/shared';
import { Ban, Plus, ShieldAlert, X } from 'lucide-react';
import { cloudAdminApi } from '../api';
import { ForbiddenPhrasesEditor } from './ForbiddenPhrasesEditor';

interface InsightsViewProps {
  users: CloudUserPublic[];
  stores: StoreProfile[];
  onNotify: (msg: string, err?: boolean) => void;
  onOpenLiveScreen?: () => void;
}

interface FaqDraft {
  category: string;
  question: string;
  keywords: string;
  answer: string;
}

const EMPTY_INSIGHTS: CloudTopicInsights = {
  totalMessages: 0,
  totalQuestions: 0,
  normalBuyerMessageCount: 0,
  luckyBagSpamCount: 0,
  normalChatCount: 0,
  anchorMessageCount: 0,
  warmupAccountMessageCount: 0,
  systemMessageCount: 0,
  answeredQuestions: 0,
  faqHitCount: 0,
  unmatchedQuestionCount: 0,
  faqHitRate: 0,
  aiAssistedCount: 0,
  topTopics: [],
  topQuestions: [],
  unmatchedQuestions: [],
  byDate: [],
  byStore: [],
};

function normalizeKey(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, '');
}

function formatDateTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function formatShortRoomId(roomId?: string): string {
  const raw = String(roomId || '').trim();
  if (!raw) return '-';
  if (raw.length <= 24) return raw;
  return `${raw.slice(0, 18)}…${raw.slice(-5)}`;
}

const MESSAGE_KIND_META: Record<TopicMessageKind, { label: string; className: string }> = {
  question: { label: '正常问题', className: 'q' },
  lucky_bag_spam: { label: '福袋刷屏', className: 'danger' },
  chat: { label: '正常互动', className: 'ok' },
  anchor: { label: '主播/管理员', className: 'amber' },
  warmup_account: { label: '暖场自发', className: '' },
  system: { label: '系统消息', className: '' },
};

export function InsightsView({ users, stores, onNotify, onOpenLiveScreen }: InsightsViewProps) {
  const [date, setDate] = useState(formatDateKey);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [storeId, setStoreId] = useState('');
  const [operatorId, setOperatorId] = useState('');
  const [senderType, setSenderType] = useState('all');
  const [messageKind, setMessageKind] = useState('all');
  const [keywordInput, setKeywordInput] = useState('');
  const [appliedKeyword, setAppliedKeyword] = useState('');
  const [dates, setDates] = useState<string[]>([formatDateKey()]);
  const [insights, setInsights] = useState<CloudTopicInsights>(EMPTY_INSIGHTS);
  const [records, setRecords] = useState<CloudTopicRecord[]>([]);
  const [analyses, setAnalyses] = useState<CloudAiAnalysisResult[]>([]);
  const [selectedAnalysis, setSelectedAnalysis] = useState<CloudAiAnalysisResult | null>(null);
  const [scope, setScope] = useState<AiAnalysisScope>('both');
  const [loading, setLoading] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [analysisJob, setAnalysisJob] = useState<CloudAiAnalysisJob | null>(null);
  const [analysisStartedAt, setAnalysisStartedAt] = useState<number | null>(null);
  const [analysisElapsed, setAnalysisElapsed] = useState(0);
  const [applying, setApplying] = useState(false);
  const [showAllAnalyses, setShowAllAnalyses] = useState(false);
  const [faqDraft, setFaqDraft] = useState<FaqDraft | null>(null);
  const [teamStateCache, setTeamStateCache] = useState<AssistantStateBundle | null>(null);
  const [forbiddenPhrases, setForbiddenPhrases] = useState<string[]>([]);
  const [showForbiddenEditor, setShowForbiddenEditor] = useState(false);
  const [savingForbidden, setSavingForbidden] = useState(false);
  const [warmupNicknames, setWarmupNicknames] = useState<string[]>([]);
  const [showWarmupAccountsEditor, setShowWarmupAccountsEditor] = useState(false);
  const [warmupNicknameInput, setWarmupNicknameInput] = useState('');
  const [savingWarmupAccounts, setSavingWarmupAccounts] = useState(false);

  const rangeParams = useMemo(
    () => {
      const startTimeMs = startTime ? new Date(startTime).getTime() : undefined;
      const endTimeMs = endTime ? new Date(endTime).getTime() : undefined;
      if (startTimeMs || endTimeMs) {
        return {
          startTime: startTimeMs,
          endTime: endTimeMs,
          storeId: storeId || undefined,
          operatorId: operatorId || undefined,
          senderType,
          messageKind,
          keyword: appliedKeyword || undefined,
        };
      }
      return startDate || endDate
        ? {
            startDate: startDate || undefined,
            endDate: endDate || undefined,
            storeId: storeId || undefined,
            operatorId: operatorId || undefined,
            senderType,
            messageKind,
            keyword: appliedKeyword || undefined,
          }
        : {
            date,
            storeId: storeId || undefined,
            operatorId: operatorId || undefined,
            senderType,
            messageKind,
            keyword: appliedKeyword || undefined,
          };
    },
    [
      date,
      startDate,
      endDate,
      startTime,
      endTime,
      storeId,
      operatorId,
      senderType,
      messageKind,
      appliedKeyword,
    ],
  );

  const loadTeamForbiddenConfig = useCallback(async () => {
    const res = await cloudAdminApi.getTeamConfig();
    if (res.ok && res.state) {
      setTeamStateCache(res.state);
    }
  }, []);

  useEffect(() => {
    void loadTeamForbiddenConfig();
  }, [loadTeamForbiddenConfig]);

  useEffect(() => {
    if (!teamStateCache) return;
    const effective = storeId
      ? applyStoreToState(teamStateCache, storeId).llmConfig.forbiddenPhrases
      : teamStateCache.llmConfig.forbiddenPhrases;
    setForbiddenPhrases(normalizeForbiddenPhrases(effective));
    setWarmupNicknames(collectAllWarmupAccountNicknames(teamStateCache));
  }, [teamStateCache, storeId]);

  const handleSaveForbiddenPhrases = async (syncAllStores: boolean) => {
    setSavingForbidden(true);
    try {
      const cfgRes = await cloudAdminApi.getTeamConfig();
      if (!cfgRes.ok || !cfgRes.state) {
        onNotify('读取云端团队配置失败，请重试', true);
        return;
      }
      const cleaned = normalizeForbiddenPhrases(forbiddenPhrases);
      const raw = cfgRes.state;
      let nextState: AssistantStateBundle;
      if (syncAllStores || !storeId) {
        nextState = {
          ...raw,
          llmConfig: {
            ...raw.llmConfig,
            forbiddenPhrases: cleaned,
          },
          stores: syncAllStores
            ? raw.stores.map((s) => ({
                ...s,
                llmOverride: {
                  ...s.llmOverride,
                  forbiddenPhrases: [...cleaned],
                },
              }))
            : raw.stores,
        };
      } else {
        const originalActiveStoreId = raw.activeStoreId;
        let working =
          originalActiveStoreId !== storeId
            ? applyStoreToState(raw, storeId)
            : (JSON.parse(JSON.stringify(raw)) as AssistantStateBundle);
        working = {
          ...working,
          llmConfig: {
            ...working.llmConfig,
            forbiddenPhrases: cleaned,
          },
        };
        if (originalActiveStoreId && working.activeStoreId !== originalActiveStoreId) {
          working = applyStoreToState(working, originalActiveStoreId);
        }
        nextState = working;
      }

      const saved = await cloudAdminApi.saveTeamConfig({
        state: nextState,
        pushImmediately: true,
        pushSections: ['llmPrompts', 'stores'],
        notice: '管理员更新了 AI 禁用词语与禁承诺红线，请重启或继续使用新规则',
      });
      if (saved.ok && saved.state) {
        setTeamStateCache(saved.state);
        setForbiddenPhrases(cleaned);
        onNotify(
          `已保存 ${cleaned.length} 条 AI 禁用词/句红线（同时作用于上下文分析与 ${saved.pushedClients} 台在线中控）`,
        );
      } else {
        onNotify(saved.error || '保存禁用红线失败', true);
      }
    } finally {
      setSavingForbidden(false);
    }
  };

  const handleSaveWarmupAccounts = async (listToSave?: string[]) => {
    const cleaned = sanitizeWarmupAccountNicknames(listToSave ?? warmupNicknames);
    setSavingWarmupAccounts(true);
    try {
      const res = await cloudAdminApi.saveWarmupAccounts(cleaned, true);
      if (res.ok) {
        setWarmupNicknames(res.nicknames);
        const cfgRes = await cloudAdminApi.getTeamConfig();
        if (cfgRes.ok && cfgRes.state) {
          setTeamStateCache(cfgRes.state);
        }
        onNotify(
          `已保存 ${res.nicknames.length} 个暖场自发账号过滤名单，并下发到 ${res.pushedClients} 台在线中控`,
        );
        void loadData();
      } else {
        onNotify(res.error || '保存暖场账号过滤名单失败', true);
      }
    } finally {
      setSavingWarmupAccounts(false);
    }
  };

  const addWarmupNickname = () => {
    const next = sanitizeWarmupAccountNicknames([...warmupNicknames, warmupNicknameInput]);
    if (next.length === warmupNicknames.length && !warmupNicknameInput.trim()) return;
    setWarmupNicknames(next);
    setWarmupNicknameInput('');
  };

  const removeWarmupNickname = (nick: string) => {
    setWarmupNicknames((prev) => prev.filter((item) => item !== nick));
  };

  const handleQuickMarkWarmupAccount = async (author: string) => {
    const clean = author.trim();
    if (!clean) return;
    await handleSaveWarmupAccounts([...warmupNicknames, clean]);
  };

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [insightRes, analysisRes, jobsRes] = await Promise.all([
        cloudAdminApi.getTopicInsights(rangeParams),
        cloudAdminApi.getAiAnalyses(),
        cloudAdminApi.listAiAnalysisJobs(),
      ]);
      if (insightRes.ok) {
        setInsights(insightRes.insights);
        setRecords(insightRes.records);
        if (insightRes.dates?.length) setDates(insightRes.dates);
      }
      if (analysisRes.ok) {
        setAnalyses(analysisRes.analyses);
      }
      if (jobsRes.ok && Array.isArray(jobsRes.jobs)) {
        const runningJob = jobsRes.jobs.find((j) => j.status === 'running');
        if (runningJob) {
          setAnalysisJob(runningJob);
          setAnalyzing(true);
          setAnalysisStartedAt(runningJob.createdAt);
          setAnalysisElapsed(Math.max(0, Math.floor((Date.now() - runningJob.createdAt) / 1000)));
        } else if (!analysisJob && jobsRes.jobs[0]?.status === 'failed') {
          const recentFailed = jobsRes.jobs[0];
          if (Date.now() - recentFailed.updatedAt < 5 * 60_000) {
            setAnalysisJob(recentFailed);
          }
        }
      }
    } finally {
      setLoading(false);
    }
  }, [rangeParams]);

  const loadDataRef = useRef(loadData);
  loadDataRef.current = loadData;

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const effectiveAnalysisStartAt = analysisJob?.createdAt ?? analysisStartedAt;

  useEffect(() => {
    if (!analyzing || !effectiveAnalysisStartAt) return;
    const syncElapsed = () => {
      setAnalysisElapsed(Math.max(0, Math.floor((Date.now() - effectiveAnalysisStartAt) / 1000)));
    };
    syncElapsed();
    const timer = window.setInterval(syncElapsed, 1000);
    return () => window.clearInterval(timer);
  }, [analyzing, effectiveAnalysisStartAt]);

  useEffect(() => {
    if (!analysisJob || analysisJob.status !== 'running') return;
    const jobId = analysisJob.id;
    let cancelled = false;
    let timer: number | undefined;
    let consecutiveErrors = 0;

    const scheduleNext = () => {
      if (!cancelled) {
        timer = window.setTimeout(() => {
          void poll();
        }, 1000);
      }
    };

    const failPolling = (errMsg: string) => {
      setAnalyzing(false);
      setAnalysisJob((prev) =>
        prev
          ? {
              ...prev,
              status: 'failed',
              stage: '分析任务查询失败',
              error: errMsg,
            }
          : prev,
      );
      onNotify(errMsg, true);
    };

    const poll = async () => {
      try {
        const res = await cloudAdminApi.getAiAnalysisJob(jobId);
        if (cancelled) return;
        if (!res.ok || !res.job) {
          const errMsg = res.error || '任务不存在，可能服务端已重启';
          consecutiveErrors += 1;
          if (errMsg.includes('不存在') || consecutiveErrors >= 3) {
            failPolling(errMsg);
            return;
          }
          scheduleNext();
          return;
        }
        consecutiveErrors = 0;
        const job = res.job;
        setAnalysisJob(job);
        if (job.status === 'success' && job.result) {
          setAnalyzing(false);
          setSelectedAnalysis(job.result);
          setAnalyses((prev) =>
            [job.result!, ...prev.filter((item) => item.id !== job.result!.id)].slice(0, 40),
          );
          onNotify('AI 分析完成，已生成话术优化方案');
          await loadDataRef.current();
          return;
        }
        if (job.status === 'failed') {
          setAnalyzing(false);
          onNotify(job.error || 'AI 分析失败', true);
          return;
        }
        scheduleNext();
      } catch (err) {
        if (cancelled) return;
        consecutiveErrors += 1;
        if (consecutiveErrors >= 3) {
          failPolling(
            err instanceof Error ? err.message : 'AI 分析进度查询连续失败，已停止轮询',
          );
          return;
        }
        scheduleNext();
      }
    };

    void poll();
    return () => {
      cancelled = true;
      if (timer !== undefined) {
        window.clearTimeout(timer);
      }
    };
  }, [analysisJob?.id, analysisJob?.status, onNotify]);

  const handleExportCsv = async () => {
    if (exportingCsv) return;
    setExportingCsv(true);
    try {
      const res = await cloudAdminApi.downloadTopicsCsv(rangeParams);
      if (!res.ok) {
        onNotify(res.error || '导出 CSV 失败', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '导出 CSV 失败', true);
    } finally {
      setExportingCsv(false);
    }
  };

  const runAnalysis = async () => {
    setAnalyzing(true);
    setAnalysisJob(null);
    setAnalysisStartedAt(Date.now());
    setAnalysisElapsed(0);
    try {
      const res = await cloudAdminApi.startAiAnalysisJob({
        ...rangeParams,
        scope,
      });
      if (res.ok && res.job) {
        setAnalysisJob(res.job);
        setAnalysisStartedAt(res.job.createdAt);
        setAnalysisElapsed(Math.max(0, Math.floor((Date.now() - res.job.createdAt) / 1000)));
        onNotify('AI 分析任务已启动，下方会实时显示分析进度');
      } else {
        setAnalyzing(false);
        onNotify(res.error || 'AI 分析失败', true);
      }
    } catch (err) {
      setAnalyzing(false);
      onNotify(err instanceof Error ? err.message : 'AI 分析任务创建失败', true);
    }
  };

  const applySuggestions = async (
    sourceAnalysis: CloudAiAnalysisResult,
    faqSuggestions: AiFaqSuggestion[],
    warmupSuggestions: AiWarmupSuggestion[],
    replySuggestions: AiReplySuggestion[] = [],
  ) => {
    const effectiveStoreId = sourceAnalysis.storeId || storeId;
    if (stores.length > 1 && !effectiveStoreId) {
      onNotify('该分析为「全部店铺」汇总，请先在顶部选择要写入的目标店铺后再应用，防止跨店串话术！', true);
      return;
    }
    setApplying(true);
    try {
      const cfg = await cloudAdminApi.getTeamConfig();
      if (!cfg.ok || !cfg.state) {
        onNotify('无法读取团队配置', true);
        return;
      }
      let nextState = JSON.parse(JSON.stringify(cfg.state)) as typeof cfg.state;
      const originalActiveStoreId = nextState.activeStoreId;
      if (effectiveStoreId) {
        if (!nextState.stores.some((store) => store.id === effectiveStoreId)) {
          onNotify(
            `目标店铺（${effectiveStoreId}）不存在或已被删除，已中止写入以防误改其他店铺话术`,
            true,
          );
          return;
        }
        if (nextState.activeStoreId !== effectiveStoreId) {
          nextState = applyStoreToState(nextState, effectiveStoreId);
        }
      }
      let addedFaqs = 0;
      let addedWarmups = 0;
      let improvedReplies = 0;

      const existingFaqQuestions = new Set(nextState.faqs.map((f) => normalizeKey(f.question)));
      for (const item of faqSuggestions) {
        if (!item.question.trim() || !item.answer.trim()) continue;
        if (existingFaqQuestions.has(normalizeKey(item.question))) continue;
        nextState.faqs.unshift({
          id: generateId('faq'),
          category: item.category || 'AI优化建议',
          question: item.question,
          keywords:
            item.keywords.length > 0
              ? item.keywords
              : item.question
                  .split(/[，。？?!\s]+/)
                  .map((x) => x.trim())
                  .filter(Boolean)
                  .slice(0, 6),
          answer: item.answer,
          enabled: true,
        });
        existingFaqQuestions.add(normalizeKey(item.question));
        addedFaqs += 1;
      }

      const existingWarmups = new Set(nextState.warmups.map((w) => normalizeKey(w.text)));
      for (const item of warmupSuggestions) {
        if (!item.text.trim() || existingWarmups.has(normalizeKey(item.text))) continue;
        nextState.warmups.unshift({
          id: generateId('warmup'),
          category: item.category || 'AI暖场优化',
          text: item.text,
          enabled: true,
        });
        existingWarmups.add(normalizeKey(item.text));
        addedWarmups += 1;
      }

      for (const item of replySuggestions) {
        if (!item.improvedAnswer.trim()) continue;
        const target = item.faqId
          ? nextState.faqs.find((f) => f.id === item.faqId)
          : nextState.faqs.find((f) => normalizeKey(f.question) === normalizeKey(item.question));
        if (!target) continue;
        target.answer = item.improvedAnswer;
        improvedReplies += 1;
      }

      if (addedFaqs === 0 && addedWarmups === 0 && improvedReplies === 0) {
        onNotify('这些建议已经全部存在于当前话术库中，无需重复添加');
        return;
      }

      if (originalActiveStoreId && nextState.activeStoreId !== originalActiveStoreId) {
        nextState = applyStoreToState(nextState, originalActiveStoreId);
      }

      const sections = [
        ...(addedFaqs > 0 || improvedReplies > 0 ? (['faqs'] as const) : []),
        ...(addedWarmups > 0 ? (['warmups'] as const) : []),
        'stores' as const,
      ];
      const saved = await cloudAdminApi.saveTeamConfig({
        state: nextState,
        pushImmediately: true,
        pushSections: [...sections],
        pushMode: 'merge',
      });
      if (!saved.ok) {
        onNotify(saved.error || '应用建议失败', true);
        return;
      }
      await cloudAdminApi.markAiAnalysisApplied(sourceAnalysis.id, addedFaqs, addedWarmups);
      onNotify(
        `已应用到团队配置：FAQ ${addedFaqs} 条、暖场 ${addedWarmups} 条、优化回复 ${improvedReplies} 条，并推送给 ${saved.pushedClients} 个在线中控`,
      );
      await loadData();
    } finally {
      setApplying(false);
    }
  };

  const addQuestionToWarmup = async (text: string, topics: string[]) => {
    if (stores.length > 1 && !storeId) {
      onNotify('当前筛选为「全部店铺」，请先在顶部选择具体目标店铺后再加入，防止跨店串话术！', true);
      return;
    }
    const cfg = await cloudAdminApi.getTeamConfig();
    if (!cfg.ok || !cfg.state) return;
    let nextState = JSON.parse(JSON.stringify(cfg.state)) as typeof cfg.state;
    const originalActiveStoreId = nextState.activeStoreId;
    if (storeId) {
      if (!nextState.stores.some((s) => s.id === storeId)) {
        onNotify(`目标店铺（${storeId}）不存在，已中止加入暖场库`, true);
        return;
      }
      if (nextState.activeStoreId !== storeId) {
        nextState = applyStoreToState(nextState, storeId);
      }
    }
    const exists = nextState.warmups.some((w) => normalizeKey(w.text) === normalizeKey(text));
    if (exists) {
      onNotify('当前店铺暖场库已存在相似问题');
      return;
    }
    nextState = {
      ...nextState,
      warmups: [
        {
          id: generateId('warmup'),
          category: topics[0] || '高频问题暖场',
          text,
          enabled: true,
        },
        ...nextState.warmups,
      ],
    };
    if (originalActiveStoreId && nextState.activeStoreId !== originalActiveStoreId) {
      nextState = applyStoreToState(nextState, originalActiveStoreId);
    }
    const saved = await cloudAdminApi.saveTeamConfig({
      state: nextState,
      pushImmediately: true,
      pushSections: ['warmups', 'stores'],
      pushMode: 'merge',
    });
    if (saved.ok) {
      onNotify(`已把高频问题加入暖场库并增量推送到 ${saved.pushedClients} 个在线中控`);
    } else {
      onNotify(saved.error || '加入失败', true);
    }
  };

  const saveDraftFaq = async () => {
    if (!faqDraft || !faqDraft.question.trim() || !faqDraft.answer.trim()) {
      onNotify('请填写完整的问题和答复', true);
      return;
    }
    if (stores.length > 1 && !storeId) {
      onNotify('当前筛选为「全部店铺」，请先在顶部选择具体目标店铺后再加入，防止跨店串话术！', true);
      return;
    }
    const cfg = await cloudAdminApi.getTeamConfig();
    if (!cfg.ok || !cfg.state) return;
    let nextState = JSON.parse(JSON.stringify(cfg.state)) as typeof cfg.state;
    const originalActiveStoreId = nextState.activeStoreId;
    if (storeId) {
      if (!nextState.stores.some((s) => s.id === storeId)) {
        onNotify(`目标店铺（${storeId}）不存在，已中止保存 FAQ`, true);
        return;
      }
      if (nextState.activeStoreId !== storeId) {
        nextState = applyStoreToState(nextState, storeId);
      }
    }
    if (nextState.faqs.some((f) => normalizeKey(f.question) === normalizeKey(faqDraft.question))) {
      onNotify('当前店铺 FAQ 库已有相同问题');
      return;
    }
    const keywords = faqDraft.keywords
      .split(/[|｜,，、\s]+/)
      .map((x) => x.trim())
      .filter(Boolean);
    nextState = {
      ...nextState,
      faqs: [
        {
          id: generateId('faq'),
          category: faqDraft.category.trim() || '常见问题',
          question: faqDraft.question.trim(),
          keywords: keywords.length > 0 ? keywords : [faqDraft.question.trim()],
          answer: faqDraft.answer.trim(),
          enabled: true,
        },
        ...nextState.faqs,
      ],
    };
    if (originalActiveStoreId && nextState.activeStoreId !== originalActiveStoreId) {
      nextState = applyStoreToState(nextState, originalActiveStoreId);
    }
    const saved = await cloudAdminApi.saveTeamConfig({
      state: nextState,
      pushImmediately: true,
      pushSections: ['faqs', 'stores'],
      pushMode: 'merge',
    });
    if (saved.ok) {
      setFaqDraft(null);
      onNotify(`FAQ 已加入团队话术库并增量推送到 ${saved.pushedClients} 个在线中控`);
    } else {
      onNotify(saved.error || '保存 FAQ 失败', true);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-num">{insights.totalMessages}</div>
          <div className="muted">同步弹幕总数</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-num">{insights.normalBuyerMessageCount}</div>
          <div className="muted">正常买家弹幕</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-num">{insights.totalQuestions}</div>
          <div className="muted">自动识别正常问题</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-num tone-danger">
            {insights.luckyBagSpamCount}
          </div>
          <div className="muted">福袋 / 刷屏互动</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-num">{insights.normalChatCount}</div>
          <div className="muted">正常非提问互动</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-num tone-emerald">
            {Math.round(insights.faqHitRate * 100)}%
          </div>
          <div className="muted">FAQ 命中覆盖率</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-num tone-amber">
            {insights.unmatchedQuestionCount}
          </div>
          <div className="muted">未命中 / 待补话术</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-num">{insights.aiAssistedCount}</div>
          <div className="muted">AI 辅助处理</div>
        </div>
      </div>

      <div className="card">
        <div className="between" style={{ flexWrap: 'wrap' }}>
          <strong>弹幕与问题筛选（中控插件/工作台自动上报）</strong>
          <div className="row wrap">
            <select
              className="select"
              style={{ width: 140 }}
              value={date}
              onChange={(e) => {
                setDate(e.target.value);
                setStartDate('');
                setEndDate('');
                setStartTime('');
                setEndTime('');
              }}
            >
              {dates.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
            <input
              className="input"
              style={{ width: 130 }}
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              title="开始日期"
            />
            <span className="muted">至</span>
            <input
              className="input"
              style={{ width: 130 }}
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              title="结束日期"
            />
            <input
              className="input"
              style={{ width: 190 }}
              type="datetime-local"
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
              title="精确开始时间（优先于日期范围）"
            />
            <span className="muted">至</span>
            <input
              className="input"
              style={{ width: 190 }}
              type="datetime-local"
              value={endTime}
              onChange={(e) => setEndTime(e.target.value)}
              title="精确结束时间（优先于日期范围）"
            />
          </div>
          <div className="row wrap">
            <select
              className="select"
              style={{ width: 170 }}
              value={storeId}
              onChange={(e) => setStoreId(e.target.value)}
            >
              <option value="">全部店铺</option>
              {stores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <select
              className="select"
              style={{ width: 150 }}
              value={operatorId}
              onChange={(e) => setOperatorId(e.target.value)}
            >
              <option value="">全部中控管理员</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.displayName}
                </option>
              ))}
            </select>
            <select
              className="select"
              style={{ width: 145 }}
              value={senderType}
              onChange={(e) => setSenderType(e.target.value)}
            >
              <option value="all">全部发言身份</option>
              <option value="buyer">普通买家</option>
              <option value="staff">主播 / 管理员</option>
              <option value="warmup">暖场自发账号</option>
              <option value="system">系统消息</option>
            </select>
            <select
              className="select"
              style={{ width: 155 }}
              value={messageKind}
              onChange={(e) => setMessageKind(e.target.value)}
            >
              <option value="all">全部分类</option>
              <option value="question">正常问题</option>
              <option value="lucky_bag_spam">福袋 / 刷屏</option>
              <option value="chat">正常互动</option>
              <option value="anchor">主播 / 管理员</option>
              <option value="warmup_account">暖场自发</option>
              <option value="system">系统消息</option>
            </select>
            <input
              className="input"
              style={{ width: 210 }}
              placeholder="搜索弹幕、昵称、直播间、店铺..."
              value={keywordInput}
              onChange={(e) => setKeywordInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') setAppliedKeyword(keywordInput.trim());
              }}
            />
            <button
              className="btn primary"
              disabled={loading}
              onClick={() => {
                const nextKeyword = keywordInput.trim();
                if (nextKeyword === appliedKeyword) void loadData();
                else setAppliedKeyword(nextKeyword);
              }}
            >
              {loading ? '查询中...' : '查询筛选'}
            </button>
            <button
              type="button"
              className="btn"
              disabled={exportingCsv}
              onClick={() => void handleExportCsv()}
            >
              {exportingCsv ? '导出中...' : '导出当前筛选 CSV'}
            </button>
            <button
              type="button"
              className={`btn ${warmupNicknames.length > 0 ? 'amber' : ''}`}
              onClick={() => setShowWarmupAccountsEditor((v) => !v)}
              title="管理自动捕获或手动登记的己方小号昵称，以后自动隐藏，不计入买家统计、运营大屏与 AI 话术分析"
            >
              <ShieldAlert size={13} />
              <span>己方小号过滤名单 ({warmupNicknames.length})</span>
            </button>
          </div>
        </div>
        <div className="row wrap muted" style={{ gap: 8 }}>
          <span>
            当前筛选共 {records.length} 条记录。已设置精确时间段时优先按时间段查询；插件会同步采集到的全部弹幕，不只同步提问。
          </span>
          {(insights.warmupAccountMessageCount || 0) > 0 && (
            <span className="tag amber">
              已自动过滤己方小号/暖场自发 {insights.warmupAccountMessageCount} 条（默认隐藏，不计入总数、看板与 AI 分析）
            </span>
          )}
        </div>
        {showWarmupAccountsEditor && (
          <div className="card" style={{ marginTop: 10 }}>
            <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
              <div className="row wrap" style={{ gap: 8 }}>
                <strong>己方小号 / 暖场自发账号过滤名单（自动识别 + 手动维护）</strong>
                <span className="tag q">共 {warmupNicknames.length} 个账号</span>
              </div>
              <button
                type="button"
                className="btn primary"
                disabled={savingWarmupAccounts}
                onClick={() => void handleSaveWarmupAccounts()}
              >
                {savingWarmupAccounts ? '保存同步中...' : '保存并立即下发全员'}
              </button>
            </div>
            <div className="muted" style={{ marginTop: 6 }}>
              己方在直播间登录的小号或发过暖场话术的账号（如 芷萱家具）会自动录入，也可在此手动增删或在下方弹幕行点击「标为小号」，所有看板与 AI 分析都会剔除该账号发言。
            </div>
            <div className="row wrap" style={{ gap: 8, marginTop: 10 }}>
              <input
                className="input"
                style={{ maxWidth: 320 }}
                value={warmupNicknameInput}
                onChange={(e) => setWarmupNicknameInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addWarmupNickname();
                  }
                }}
                placeholder="输入己方小号昵称（多个用逗号分隔），如 芷萱家具"
              />
              <button type="button" className="btn" onClick={addWarmupNickname}>
                <Plus size={13} />
                <span>添加账号</span>
              </button>
            </div>
            <div className="row wrap" style={{ gap: 6, marginTop: 10 }}>
              {warmupNicknames.length === 0 ? (
                <span className="muted">暂未记录暖场账号（命中同文暖场话术时会自动采集，或手动添加）。</span>
              ) : (
                warmupNicknames.map((nick) => (
                  <span key={nick} className="tag amber" style={{ gap: 4 }}>
                    <span>{nick}</span>
                    <button
                      type="button"
                      onClick={() => removeWarmupNickname(nick)}
                      aria-label={`移除 ${nick}`}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: 'inherit',
                        cursor: 'pointer',
                        padding: 0,
                        display: 'inline-flex',
                        alignItems: 'center',
                      }}
                    >
                      <X size={12} />
                    </button>
                  </span>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      {faqDraft && (
        <div className="card highlight-amber">
          <div className="between">
            <strong>从高频问题补充 FAQ</strong>
            <button className="btn" onClick={() => setFaqDraft(null)}>
              取消
            </button>
          </div>
          <div className="row wrap">
            <input
              className="input"
              style={{ width: 140 }}
              placeholder="分类"
              value={faqDraft.category}
              onChange={(e) => setFaqDraft({ ...faqDraft, category: e.target.value })}
            />
            <input
              className="input"
              style={{ flex: 1, minWidth: 260 }}
              placeholder="标准问题"
              value={faqDraft.question}
              onChange={(e) => setFaqDraft({ ...faqDraft, question: e.target.value })}
            />
            <input
              className="input"
              style={{ width: 240 }}
              placeholder="关键词（空格/逗号分隔）"
              value={faqDraft.keywords}
              onChange={(e) => setFaqDraft({ ...faqDraft, keywords: e.target.value })}
            />
          </div>
          <textarea
            className="textarea"
            placeholder="输入可直接发公屏的标准答复话术..."
            value={faqDraft.answer}
            onChange={(e) => setFaqDraft({ ...faqDraft, answer: e.target.value })}
          />
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="btn primary" onClick={() => void saveDraftFaq()}>
              保存 FAQ 并实时下发
            </button>
          </div>
        </div>
      )}

      <div className="card">
        <div className="between" style={{ flexWrap: 'wrap' }}>
          <div>
            <strong>全部同步弹幕明细 ({records.length} 条)</strong>
            <div className="muted">
              显示精确时间、直播间、店铺、中控管理员、发言身份和自动分类；最多展示前 300 条，完整数据可导出 CSV。
            </div>
          </div>
          <span className="tag q">
            当前显示 {Math.min(records.length, 300)} 条
          </span>
        </div>
        <div
          className="table-scroll"
          tabIndex={0}
          role="region"
          aria-label="全部同步弹幕明细"
          style={{ maxHeight: 520, overflow: 'auto' }}
        >
          <table className="tbl insights-records-table">
            <thead>
              <tr>
                <th className="col-time">时间</th>
                <th className="col-room">直播间</th>
                <th className="col-store">店铺</th>
                <th className="col-operator">中控管理员</th>
                <th className="col-role">发言身份</th>
                <th className="col-kind">自动分类</th>
                <th className="col-content">弹幕内容</th>
                <th className="col-faq">FAQ 匹配</th>
                <th className="col-result">处理结果</th>
              </tr>
            </thead>
            <tbody>
              {records.slice(0, 300).map((record) => {
                const kind = record.messageKind || 'chat';
                const isWarmup = Boolean(record.isWarmupAccount) || kind === 'warmup_account';
                const kindMeta = MESSAGE_KIND_META[kind];
                const senderIdentity = record.isSystem
                  ? '系统消息'
                  : record.isAnchor
                    ? '主播 / 管理员'
                    : isWarmup
                      ? '暖场自发账号'
                      : '普通买家';
                return (
                  <tr key={`${record.operatorId}_${record.id}_${record.timestamp}`}>
                    <td className="muted col-time">
                      {formatDateTime(record.timestamp)}
                    </td>
                    <td className="col-room">
                      <div className="cell-ellipsis" title={record.roomTitle || '未知直播间'}>
                        {record.roomTitle || '未知直播间'}
                      </div>
                      <div className="muted cell-ellipsis" title={record.roomId || '-'}>
                        ID: {formatShortRoomId(record.roomId)}
                      </div>
                    </td>
                    <td className="col-store" title={record.storeName || '未绑定店铺'}>
                      <div className="cell-ellipsis">{record.storeName || '未绑定店铺'}</div>
                    </td>
                    <td className="col-operator">{record.operatorName || '-'}</td>
                    <td className="col-role">
                      <span
                        className={`tag ${
                          record.isSystem ? '' : record.isAnchor || isWarmup ? 'amber' : 'q'
                        }`}
                      >
                        {senderIdentity}
                      </span>
                    </td>
                    <td className="col-kind">
                      <span className={`tag ${kindMeta.className}`}>{kindMeta.label}</span>
                    </td>
                    <td className="col-content">
                      <div>{record.text}</div>
                      <div className="row wrap" style={{ gap: 4, marginTop: 2 }}>
                        <span className="muted">{record.author || '匿名观众'}</span>
                        {!record.isSystem &&
                          !record.isAnchor &&
                          !isWarmup &&
                          isLikelyUnmaskedNickname(record.author) && (
                            <button
                              type="button"
                              className="btn"
                              disabled={savingWarmupAccounts}
                              onClick={() => void handleQuickMarkWarmupAccount(record.author)}
                              style={{ padding: '1px 6px', fontSize: 11, lineHeight: '16px' }}
                              title="将该未脱敏昵称加入己方小号过滤名单，并从统计、看板与 AI 分析中剔除"
                            >
                              标为小号
                            </button>
                          )}
                        {(record.userTags || []).map((tag) => {
                          const meta = getBuyerTagMeta(tag);
                          const tagCls =
                            meta.tone === 'emerald' || meta.tone === 'teal'
                              ? 'ok'
                              : meta.tone === 'amber' || meta.tone === 'orange'
                                ? 'amber'
                                : meta.tone === 'rose'
                                  ? 'danger'
                                  : 'q';
                          return (
                            <span key={tag} className={`tag ${tagCls}`}>
                              {tag}
                            </span>
                          );
                        })}
                      </div>
                    </td>
                    <td className="muted col-faq">
                      {isWarmup ? '已过滤（暖场自发）' : record.matchedFaqQuestion || '未命中 FAQ'}
                    </td>
                    <td className="muted col-result">
                      {record.filledText ? `已填入：${record.filledText}` : '未回复'}
                    </td>
                  </tr>
                );
              })}
              {records.length === 0 && (
                <tr>
                  <td colSpan={9} className="muted">
                    当前筛选条件下暂无同步弹幕。请确认中控已在 douyin.com 页面登录插件并开始直播。
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="between">
            <strong>高频买家问题榜（同步聚合）</strong>
            <span className="muted">最多显示 20 条</span>
          </div>
          <div
            className="table-scroll"
            tabIndex={0}
            role="region"
            aria-label="高频买家问题榜"
            style={{ maxHeight: 430, overflow: 'auto' }}
          >
            <table className="tbl">
              <thead>
                <tr>
                  <th>问题</th>
                  <th>次数</th>
                  <th>未命中</th>
                  <th>话题</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {insights.topQuestions.slice(0, 20).map((q) => (
                  <tr key={q.normalizedText}>
                    <td>{q.text}</td>
                    <td>
                      <strong>{q.count}</strong>
                    </td>
                    <td className={q.unmatchedCount > 0 ? 'tone-amber' : ''}>
                      {q.unmatchedCount}
                    </td>
                    <td className="muted">{q.topics.join(' / ') || '-'}</td>
                    <td>
                      <div className="row wrap">
                        <button
                          className="btn"
                          onClick={() =>
                            setFaqDraft({
                              category: q.topics[0] || '买家常见问题',
                              question: q.text,
                              keywords: q.topics.join(' '),
                              answer: '',
                            })
                          }
                        >
                          转 FAQ
                        </button>
                        <button
                          className="btn amber"
                          onClick={() => void addQuestionToWarmup(q.text, q.topics)}
                        >
                          加暖场
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {insights.topQuestions.length === 0 && (
                  <tr>
                    <td colSpan={5} className="muted">
                      当前筛选条件下暂无已同步问题。请让中控使用预配置插件打开抖音直播间，并先发送一条测试弹幕。
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="card">
          <strong>问题热点与未命中问题</strong>
          <div className="chip-row">
            {insights.topTopics.slice(0, 14).map((topic) => (
              <span key={topic.topic} className="tag q">
                {topic.topic} · {topic.count}
              </span>
            ))}
            {insights.topTopics.length === 0 && <span className="muted">暂无话题数据</span>}
          </div>
          <div
            className="table-scroll"
            tabIndex={0}
            role="region"
            aria-label="未命中 FAQ 的问题"
            style={{ maxHeight: 365, overflow: 'auto' }}
          >
            <table className="tbl">
              <thead>
                <tr>
                  <th>未命中 FAQ 的问题</th>
                  <th>出现</th>
                  <th>店铺</th>
                </tr>
              </thead>
              <tbody>
                {insights.unmatchedQuestions.slice(0, 20).map((q) => (
                  <tr key={q.normalizedText}>
                    <td>{q.text}</td>
                    <td>{q.unmatchedCount || q.count}</td>
                    <td className="muted">{q.storeNames.join(' / ') || '-'}</td>
                  </tr>
                ))}
                {insights.unmatchedQuestions.length === 0 && (
                  <tr>
                    <td colSpan={3} className="muted">
                      暂无未命中的问题，或尚未同步到提问数据。
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {onOpenLiveScreen && (
        <div className="card">
          <div className="between" style={{ flexWrap: 'wrap', gap: 10 }}>
            <div>
              <strong>直播中控运营大屏（实时成交 · 话术过滤 · 商品转化漏斗）</strong>
              <div className="muted">
                已升级为左侧独立一级菜单，支持点击过滤主播广播/管理员回复、时段下钻明细、10 类买家意图标签与商品 4 步转化诊断。
              </div>
            </div>
            <button type="button" className="btn primary" onClick={onOpenLiveScreen}>
              打开直播中控运营大屏
            </button>
          </div>
        </div>
      )}

      <div className="card">
        <div className="between" style={{ flexWrap: 'wrap' }}>
          <div>
            <div className="row wrap" style={{ gap: 8 }}>
              <strong>AI 自动分析话术与暖场优化</strong>
              {storeId ? (
                <span className="tag ok">
                  当前分析店铺：{stores.find((s) => s.id === storeId)?.name || storeId}
                </span>
              ) : (
                <span className="tag amber">
                  当前范围：全部店铺（建议先在上方筛选单家店铺后再分析）
                </span>
              )}
            </div>
            <div className="muted">
              使用后台已配置的团队 AI 接口，结合买家上下文追问、中控已填回复、主播/店铺公屏回复口径以及现有 FAQ 与暖场库，输出可直接入库的优化建议。
            </div>
          </div>
          <div className="row wrap">
            <button
              type="button"
              className={`btn ${forbiddenPhrases.length > 0 ? 'amber' : ''}`}
              onClick={() => setShowForbiddenEditor((v) => !v)}
              title="管理 AI 禁用词语和禁承诺句子，防止 AI 上下文分析及实时回复乱承诺"
            >
              <Ban size={13} />
              <span>禁用词/禁承诺红线 ({forbiddenPhrases.length})</span>
            </button>
            <select
              className="select"
              style={{ width: 190 }}
              value={scope}
              onChange={(e) => setScope(e.target.value as AiAnalysisScope)}
            >
              <option value="both">同时优化 FAQ + 暖场</option>
              <option value="faqs">重点优化 FAQ / 答疑</option>
              <option value="warmups">重点优化暖场话术</option>
            </select>
            <button
              className="btn primary"
              disabled={analyzing}
              onClick={() => void runAnalysis()}
            >
              {analyzing
                ? `AI 分析中 ${analysisJob?.progress ?? 3}%`
                : '开始 AI 分析并生成优化方案'}
            </button>
          </div>
        </div>
        {showForbiddenEditor && (
          <div style={{ marginTop: 12 }}>
            <ForbiddenPhrasesEditor
              phrases={forbiddenPhrases}
              onChange={setForbiddenPhrases}
              scopeLabel={
                storeId
                  ? `当前店铺：${stores.find((s) => s.id === storeId)?.name || storeId}`
                  : '全局默认团队红线'
              }
              saving={savingForbidden}
              onSave={handleSaveForbiddenPhrases}
            />
          </div>
        )}
        {(analyzing || analysisJob) && (
          <div
            className={`analysis-progress ${
              analysisJob?.status === 'failed'
                ? 'failed'
                : analysisJob?.status === 'success'
                  ? 'success'
                  : ''
            }`}
          >
            <div className="between" style={{ flexWrap: 'wrap' }}>
              <strong>
                {analysisJob?.status === 'success'
                  ? 'AI 分析完成'
                  : analysisJob?.status === 'failed'
                    ? 'AI 分析失败'
                    : 'AI 分析进行中'}
              </strong>
              <span className="muted">
                进度 {analysisJob?.progress ?? (analyzing ? 3 : 0)}% · 已耗时 {analysisElapsed}s
              </span>
            </div>
            <div className="analysis-progress-track">
              <div
                className="analysis-progress-fill"
                style={{ width: `${analysisJob?.progress ?? (analyzing ? 3 : 0)}%` }}
              />
            </div>
            <div className="muted">
              {analysisJob?.stage || (analyzing ? '正在提交分析任务...' : '等待开始')}
            </div>
            {analysisJob?.error && (
              <div className="analysis-progress-error">{analysisJob.error}</div>
            )}
          </div>
        )}
      </div>

      {selectedAnalysis && (
        <div className="card highlight-info">
          <div className="between" style={{ flexWrap: 'wrap' }}>
            <div>
              <strong>AI 分析结果</strong>
              <span className="muted">
                {' '}
                · {selectedAnalysis.model} · 来源提问 {selectedAnalysis.sourceQuestionCount} 条
              </span>
            </div>
            <div className="row wrap">
              <button
                className="btn success"
                disabled={applying}
                onClick={() =>
                  void applySuggestions(
                    selectedAnalysis,
                    selectedAnalysis.suggestedFaqs,
                    selectedAnalysis.suggestedWarmups,
                    selectedAnalysis.improvedReplies,
                  )
                }
              >
                {applying ? '应用中...' : '一键应用全部建议并下发给中控'}
              </button>
              <button className="btn" onClick={() => setSelectedAnalysis(null)}>
                关闭结果
              </button>
            </div>
          </div>

          <div className="insight-summary">{selectedAnalysis.summary}</div>

          {selectedAnalysis.buyerPainPoints.length > 0 && (
            <div className="subbox">
              <strong>买家核心痛点</strong>
              {selectedAnalysis.buyerPainPoints.map((item, idx) => (
                <div key={`${item.topic}_${idx}`} className="insight-row">
                  <span className="tag amber">{item.topic}</span>
                  <span>{item.insight}</span>
                </div>
              ))}
            </div>
          )}

          <div className="grid-2">
            <div className="subbox">
              <strong>建议新增 / 补充 FAQ（{selectedAnalysis.suggestedFaqs.length}）</strong>
              {selectedAnalysis.suggestedFaqs.map((item) => (
                <div key={item.id} className="suggest-card">
                  <div className="between">
                    <strong>{item.question}</strong>
                    <button
                      className="btn"
                      disabled={applying}
                      onClick={() => void applySuggestions(selectedAnalysis, [item], [], [])}
                    >
                      应用此条
                    </button>
                  </div>
                  <div className="muted">[{item.category}] {item.keywords.join(' / ')}</div>
                  <div>{item.answer}</div>
                  {item.reason && <div className="muted">理由：{item.reason}</div>}
                </div>
              ))}
              {selectedAnalysis.suggestedFaqs.length === 0 && (
                <span className="muted">本次未生成新增 FAQ 建议</span>
              )}
            </div>

            <div className="subbox">
              <strong>建议暖场提问 · 买家视角发问（{selectedAnalysis.suggestedWarmups.length}）</strong>
              {selectedAnalysis.suggestedWarmups.map((item) => (
                <div key={item.id} className="suggest-card">
                  <div className="between">
                    <strong>{item.text}</strong>
                    <button
                      className="btn amber"
                      disabled={applying}
                      onClick={() => void applySuggestions(selectedAnalysis, [], [item], [])}
                    >
                      应用此条
                    </button>
                  </div>
                  <div className="muted">[{item.category}]</div>
                  {item.reason && <div className="muted">理由：{item.reason}</div>}
                </div>
              ))}
              {selectedAnalysis.suggestedWarmups.length === 0 && (
                <span className="muted">本次未生成可用的买家视角暖场建议（若模型返回主播口吻已自动拦截）</span>
              )}
            </div>
          </div>

          {selectedAnalysis.improvedReplies.length > 0 && (
            <div className="subbox">
              <strong>现有话术优化（{selectedAnalysis.improvedReplies.length}）</strong>
              {selectedAnalysis.improvedReplies.map((item) => (
                <div key={item.id} className="suggest-card">
                  <div className="between">
                    <strong>{item.question || item.faqId || '现有 FAQ 话术'}</strong>
                    <button
                      className="btn"
                      disabled={applying}
                      onClick={() => void applySuggestions(selectedAnalysis, [], [], [item])}
                    >
                      应用优化
                    </button>
                  </div>
                  {item.originalAnswer && <div className="muted">原话术：{item.originalAnswer}</div>}
                  <div>优化后：{item.improvedAnswer}</div>
                  {item.reason && <div className="muted">理由：{item.reason}</div>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="card">
        <div className="between" style={{ marginBottom: 8, flexWrap: 'wrap' }}>
          <strong>AI 分析历史 ({analyses.length} · 永久留存)</strong>
          {analyses.length > 20 && (
            <button className="btn" onClick={() => setShowAllAnalyses((prev) => !prev)}>
              {showAllAnalyses ? '收起至最近 20 条' : `展开全部 ${analyses.length} 条历史`}
            </button>
          )}
        </div>
        <div className="table-scroll" tabIndex={0} role="region" aria-label="AI 分析历史记录">
          <table className="tbl">
            <thead>
              <tr>
                <th>时间</th>
              <th>范围</th>
              <th>模型</th>
              <th>建议</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {(showAllAnalyses ? analyses : analyses.slice(0, 20)).map((item) => (
              <tr key={item.id}>
                <td className="muted">{new Date(item.createdAt).toLocaleString('zh-CN')}</td>
                <td>
                  {item.startDate} {item.endDate && item.endDate !== item.startDate ? `~ ${item.endDate}` : ''}
                </td>
                <td>{item.model}</td>
                <td>
                  FAQ {item.suggestedFaqs.length} / 暖场 {item.suggestedWarmups.length} / 优化{' '}
                  {item.improvedReplies.length}
                </td>
                <td>
                  <span className={`tag ${item.appliedAt ? 'ok' : ''}`}>
                    {item.appliedAt ? '已应用' : '待确认'}
                  </span>
                </td>
                <td>
                  <button className="btn" onClick={() => setSelectedAnalysis(item)}>
                    查看
                  </button>
                </td>
              </tr>
            ))}
              {analyses.length === 0 && (
                <tr>
                  <td colSpan={6} className="muted">
                    暂无 AI 分析记录。
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
