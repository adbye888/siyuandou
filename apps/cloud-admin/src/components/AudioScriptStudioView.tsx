import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  applyStoreToState,
  canAdminManageAsrAccounts,
  canAdminManageAudioScripts,
  type AssistantStateBundle,
  type AudioChunkRecord,
  type AudioRecordingMode,
  type AudioScriptAnalysisJob,
  type AudioScriptAnalysisResult,
  type AudioSessionRecord,
  type AudioSessionStatus,
  type AudioSessionSummary,
  type CloudUserPublic,
  type StoreProfile,
} from '@douyin-assistant/shared';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  Edit3,
  FileAudio,
  History,
  Mic,
  RefreshCw,
  Send,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { cloudAdminApi } from '../api';
import { AsrQuotaMonitorTab } from './AsrQuotaMonitorTab';
import { ConfirmActionModal, type ConfirmActionRequest } from './ConfirmActionModal';

interface AudioScriptStudioViewProps {
  currentUser: CloudUserPublic;
  users: CloudUserPublic[];
  stores: StoreProfile[];
  onNotify: (msg: string, err?: boolean) => void;
}

type StudioSubTab = 'sessions' | 'analyses' | 'asr_quota';

const SESSION_STATUS_META: Record<AudioSessionStatus, { label: string; tagClass: string }> = {
  recording: { label: '录制中', tagClass: 'amber' },
  completed: { label: '已完成', tagClass: 'ok' },
  stopped_quota_exhausted: { label: '额度耗尽停录', tagClass: 'danger' },
  stopped_silence: { label: '静音自动停录', tagClass: 'amber' },
  stopped_max_duration: { label: '达单场上限停录', tagClass: 'amber' },
  failed: { label: '异常结束', tagClass: 'danger' },
};

const DIAGNOSIS_CATEGORY_META: Record<string, { label: string; tagClass: string }> = {
  missing_spec: { label: '规格/卖点遗漏', tagClass: 'amber' },
  compliance_risk: { label: '合规风险提示', tagClass: 'danger' },
  pacing_issue: { label: '节奏/留存问题', tagClass: '' },
  objection_handling: { label: '异议处理/逼单弱', tagClass: 'q' },
  conversion_gap: { label: '转化/引导缺失', tagClass: 'q' },
  general: { label: '综合优化建议', tagClass: '' },
  missed_selling_point: { label: '漏讲核心卖点', tagClass: 'amber' },
  price_objection: { label: '价格异议/逼单弱', tagClass: 'q' },
  audience_question_gap: { label: '观众追问未接住', tagClass: 'q' },
  rhythm_issue: { label: '节奏/停留留存', tagClass: '' },
};

function formatOffsetClock(totalSec: number): string {
  const sec = Math.max(0, Math.round(Number.isFinite(totalSec) ? totalSec : 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatDurationReadable(totalSec: number): string {
  const sec = Math.max(0, Math.round(Number.isFinite(totalSec) ? totalSec : 0));
  if (sec < 60) return `${sec}s`;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}h ${m}m`;
  return s > 0 ? `${m}m ${s}s` : `${m}m`;
}

function buildSessionTranscriptPlainText(
  session: AudioSessionRecord,
  chunks: AudioChunkRecord[],
): string {
  const lines: string[] = [];
  lines.push(`场次：${session.competitorLabel ? `${session.competitorLabel} · ` : ''}${session.roomTitle}`);
  lines.push(`模式：${session.mode === 'own_review' ? '自家复盘' : '同行拆解'}`);
  if (session.storeName) lines.push(`关联店铺：${session.storeName}`);
  lines.push(`录制人：${session.createdByName}`);
  lines.push(`开始时间：${new Date(session.startedAt).toLocaleString('zh-CN', { hour12: false })}`);
  lines.push(
    `片段统计：${chunks.length} 段 / 总时长 ${formatDurationReadable(
      chunks.reduce((sum, c) => sum + Math.max(0, c.durationSec || 0), 0),
    )}`,
  );
  lines.push('');
  chunks.forEach((chunk) => {
    const text = (chunk.editedText ?? chunk.transcriptText).trim() || '（本段未识别到人声）';
    const prodTag = chunk.explainingProduct
      ? ` [讲解：${chunk.explainingProduct.linkNo}${chunk.explainingProduct.title ? ` ${chunk.explainingProduct.title}` : ''}]`
      : '';
    lines.push(`[${formatOffsetClock(chunk.startOffsetSec)} - ${formatOffsetClock(chunk.endOffsetSec)}]${prodTag}`);
    lines.push(text);
    lines.push('');
  });
  return lines.join('\n').trim() + '\n';
}

function buildSessionTranscriptMarkdown(
  session: AudioSessionRecord,
  chunks: AudioChunkRecord[],
): string {
  const totalSec = chunks.reduce((sum, c) => sum + Math.max(0, c.durationSec || 0), 0);
  const totalChars = chunks.reduce((sum, c) => sum + (c.editedText ?? c.transcriptText).length, 0);
  const lines: string[] = [];
  lines.push(`# 直播间录音逐字稿：${session.competitorLabel ? `${session.competitorLabel} · ` : ''}${session.roomTitle}`);
  lines.push('');
  lines.push(`- **模式**：${session.mode === 'own_review' ? '自家复盘' : '同行拆解'}`);
  if (session.storeName) lines.push(`- **关联店铺**：${session.storeName}`);
  if (session.competitorLabel) lines.push(`- **同行标识**：${session.competitorLabel}`);
  lines.push(`- **录制人**：${session.createdByName}`);
  lines.push(`- **开始时间**：${new Date(session.startedAt).toLocaleString('zh-CN', { hour12: false })}`);
  lines.push(`- **导出范围**：${chunks.length} / ${session.chunks.length} 段（约 ${formatDurationReadable(totalSec)} · ${totalChars} 字）`);
  if (session.explainingLinks.length > 0) {
    lines.push(`- **涉及讲解链接**：${session.explainingLinks.join('、')}`);
  }
  lines.push('');
  lines.push('## 逐字稿明细');
  lines.push('');
  chunks.forEach((chunk) => {
    const prodTag = chunk.explainingProduct
      ? ` · 讲解：${chunk.explainingProduct.linkNo}${chunk.explainingProduct.title ? ` ${chunk.explainingProduct.title}` : ''}`
      : '';
    const editedTag =
      typeof chunk.editedText === 'string' && chunk.editedText !== chunk.transcriptText
        ? ' · 已校对'
        : '';
    lines.push(
      `### #${chunk.chunkIndex + 1} [${formatOffsetClock(chunk.startOffsetSec)} - ${formatOffsetClock(chunk.endOffsetSec)}]${prodTag}${editedTag}`,
    );
    lines.push('');
    lines.push((chunk.editedText ?? chunk.transcriptText).trim() || '（本段未识别到人声）');
    lines.push('');
  });
  return lines.join('\n');
}

function buildMarkdownReport(analysis: AudioScriptAnalysisResult): string {
  const lines: string[] = [];
  lines.push(`# 主播优化口播脚本提词稿`);
  lines.push('');
  lines.push(`- **模式**：${analysis.mode === 'own_review' ? '自家复盘优化' : '同行直播拆解重构'}`);
  lines.push(`- **目标店铺**：${analysis.targetStoreName}`);
  lines.push(
    `- **分析管线**：${analysis.pipelineMode === 'two_stage_map_reduce' ? '两阶段分段汇总 (>30分钟)' : '单次全量深拆 (<=30分钟)'}`,
  );
  lines.push(`- **模型**：${analysis.model}`);
  lines.push(`- **生成时间**：${new Date(analysis.createdAt).toLocaleString('zh-CN', { hour12: false })}`);
  lines.push(`- **分析时长**：${formatDurationReadable(analysis.totalAudioDurationSec)}`);
  lines.push('');
  lines.push(`## 一、核心复盘总结`);
  lines.push(analysis.summary || '（无）');
  lines.push('');

  if (analysis.structureBreakdown.length > 0) {
    lines.push(`## 二、话术结构拆解`);
    analysis.structureBreakdown.forEach((item, idx) => {
      lines.push(`### ${idx + 1}. ${item.stage}`);
      if (item.originalExcerpt) lines.push(`- **原话摘录**：${item.originalExcerpt}`);
      if (item.technique) lines.push(`- **话术技巧**：${item.technique}`);
      if (item.strengthOrIssue) lines.push(`- **亮点与问题**：${item.strengthOrIssue}`);
      lines.push('');
    });
  }

  if (analysis.diagnosis.length > 0) {
    lines.push(`## 三、问题诊断`);
    analysis.diagnosis.forEach((item, idx) => {
      const cat = DIAGNOSIS_CATEGORY_META[item.category]?.label || item.category;
      lines.push(`- **[${cat}] ${item.title}**：${item.detail}`);
      if (item.evidence) lines.push(`  > 证据片段：${item.evidence}`);
    });
    lines.push('');
  }

  if (analysis.rewrittenScripts.length > 0) {
    lines.push(`## 四、重构口播提词脚本`);
    analysis.rewrittenScripts.forEach((script, idx) => {
      lines.push(`### ${idx + 1}. ${script.title}（${script.scenarioTag} · ${script.durationHint}）`);
      if (script.productLinkNo || script.productName) {
        lines.push(
          `- **对应商品**：${script.productLinkNo || ''} ${script.productName || ''}`.trim(),
        );
      }
      if (script.complianceWarnings && script.complianceWarnings.length > 0) {
        lines.push(`- **合规预警**：${script.complianceWarnings.join('；')}`);
      }
      lines.push('');
      lines.push(script.scriptBody);
      lines.push('');
      if (script.comparisonFromOriginal) {
        lines.push(`> **与原话术对比优化点**：${script.comparisonFromOriginal}`);
        lines.push('');
      }
      if (script.deliveryTips) {
        lines.push(`> **主播演绎提示**：${script.deliveryTips}`);
        lines.push('');
      }
    });
  }

  if (analysis.suggestedFaqs.length > 0) {
    lines.push(`## 五、建议沉淀 FAQ`);
    analysis.suggestedFaqs.forEach((faq, idx) => {
      lines.push(`${idx + 1}. **Q：${faq.question}**（${faq.category}）`);
      lines.push(`   A：${faq.answer}`);
    });
    lines.push('');
  }

  if (analysis.suggestedShortcuts.length > 0) {
    lines.push(`## 六、建议沉淀快捷话术`);
    analysis.suggestedShortcuts.forEach((s, idx) => {
      lines.push(`${idx + 1}. **${s.title}**（${s.category}）：${s.content}`);
    });
    lines.push('');
  }

  return lines.join('\n');
}

export function AudioScriptStudioView({
  currentUser,
  users,
  stores,
  onNotify,
}: AudioScriptStudioViewProps) {
  const canScripts = canAdminManageAudioScripts(currentUser);
  const canAsr = canAdminManageAsrAccounts(currentUser);

  const [subTab, setSubTab] = useState<StudioSubTab>(() => {
    if (canScripts) return 'sessions';
    if (canAsr) return 'asr_quota';
    return 'sessions';
  });

  useEffect(() => {
    if (subTab === 'asr_quota' && !canAsr && canScripts) {
      setSubTab('sessions');
    } else if ((subTab === 'sessions' || subTab === 'analyses') && !canScripts && canAsr) {
      setSubTab('asr_quota');
    }
  }, [subTab, canScripts, canAsr]);

  // Team state for products & LLM profiles
  const [teamState, setTeamState] = useState<AssistantStateBundle | null>(null);

  // Sessions Tab State
  const [filterMode, setFilterMode] = useState<'all' | AudioRecordingMode>('all');
  const [filterStoreId, setFilterStoreId] = useState('');
  const [filterUserId, setFilterUserId] = useState('');
  const [filterDate, setFilterDate] = useState('');
  const [sessions, setSessions] = useState<AudioSessionSummary[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [selectedSessionId, setSelectedSessionId] = useState<string>('');
  const [activeSession, setActiveSession] = useState<AudioSessionRecord | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [selectedChunkIndexes, setSelectedChunkIndexes] = useState<number[]>([]);
  const [editingChunkIndex, setEditingChunkIndex] = useState<number | null>(null);
  const [editingChunkText, setEditingChunkText] = useState('');
  const [savingChunk, setSavingChunk] = useState(false);
  const sessionsSeqRef = useRef(0);
  const detailRequestSeqRef = useRef(0);
  const selectedSessionIdRef = useRef(selectedSessionId);
  selectedSessionIdRef.current = selectedSessionId;
  const loadSessionDetailRef = useRef<(sessionId: string) => Promise<void>>(async () => {});
  const defaultFallbackStoreIdRef = useRef(stores[0]?.id || '');

  // AI Analysis Launcher State
  const [targetStoreId, setTargetStoreId] = useState('');
  const [targetProductIds, setTargetProductIds] = useState<string[]>([]);
  const [llmProfileId, setLlmProfileId] = useState('');
  const [analyzeJob, setAnalyzeJob] = useState<AudioScriptAnalysisJob | null>(null);
  const [startingAnalyze, setStartingAnalyze] = useState(false);

  // Analyses Tab State
  const [analyses, setAnalyses] = useState<AudioScriptAnalysisResult[]>([]);
  const [loadingAnalyses, setLoadingAnalyses] = useState(false);
  const [selectedAnalysisId, setSelectedAnalysisId] = useState<string>('');
  const [scenarioFilter, setScenarioFilter] = useState<string>('all');
  const [selectedFaqIndexes, setSelectedFaqIndexes] = useState<number[]>([]);
  const [selectedShortcutIndexes, setSelectedShortcutIndexes] = useState<number[]>([]);
  const [pushToClients, setPushToClients] = useState(true);
  const [applyingLibrary, setApplyingLibrary] = useState(false);
  const [lastApplySummary, setLastApplySummary] = useState<string | null>(null);

  // Delete confirmation modal
  const [confirmRequest, setConfirmRequest] = useState<ConfirmActionRequest | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  useEffect(() => {
    defaultFallbackStoreIdRef.current = teamState?.activeStoreId || stores[0]?.id || '';
  }, [teamState?.activeStoreId, stores]);

  useEffect(() => {
    if (!targetStoreId && activeSession) {
      const resolved =
        activeSession.mode === 'own_review' && activeSession.storeId
          ? activeSession.storeId
          : defaultFallbackStoreIdRef.current;
      if (resolved) setTargetStoreId(resolved);
    }
  }, [targetStoreId, activeSession, teamState?.activeStoreId, stores]);

  const loadTeamConfig = useCallback(async () => {
    try {
      const res = await cloudAdminApi.getTeamConfig();
      if (res.ok && res.state) {
        setTeamState(res.state);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '加载团队配置失败', true);
    }
  }, [onNotify]);

  const loadSessions = useCallback(async () => {
    if (!canScripts) return;
    const seq = ++sessionsSeqRef.current;
    setLoadingSessions(true);
    try {
      const res = await cloudAdminApi.getAudioSessions({
        mode: filterMode === 'all' ? undefined : filterMode,
        storeId: filterStoreId || undefined,
        userId: filterUserId || undefined,
        date: filterDate || undefined,
      });
      if (seq !== sessionsSeqRef.current) return;
      if (res.ok) {
        setSessions(res.sessions);
        const currentSelectedId = selectedSessionIdRef.current;
        if (res.sessions.length === 0) {
          setSelectedSessionId('');
          setActiveSession(null);
        } else if (currentSelectedId && res.sessions.some((s) => s.id === currentSelectedId)) {
          void loadSessionDetailRef.current(currentSelectedId);
        } else {
          setSelectedSessionId(res.sessions[0].id);
        }
      } else {
        onNotify(res.error || '加载录音记录失败', true);
      }
    } catch (err) {
      if (seq === sessionsSeqRef.current) {
        onNotify(err instanceof Error ? err.message : '加载录音记录失败', true);
      }
    } finally {
      if (seq === sessionsSeqRef.current) {
        setLoadingSessions(false);
      }
    }
  }, [canScripts, filterMode, filterStoreId, filterUserId, filterDate, onNotify]);

  const loadSessionDetail = useCallback(
    async (sessionId: string) => {
      const seq = ++detailRequestSeqRef.current;
      if (!canScripts || !sessionId) {
        setActiveSession(null);
        setLoadingDetail(false);
        return;
      }
      setLoadingDetail(true);
      try {
        const [detailRes, jobsRes] = await Promise.all([
          cloudAdminApi.getAudioSession(sessionId),
          cloudAdminApi.getAudioAnalyzeJobs(sessionId),
        ]);
        if (seq !== detailRequestSeqRef.current) return;
        if (detailRes.ok && detailRes.session) {
          const sess = detailRes.session;
          setActiveSession(sess);
          setSelectedChunkIndexes(sess.chunks.map((c) => c.chunkIndex));
          setEditingChunkIndex(null);
          const defaultStore =
            sess.mode === 'own_review' && sess.storeId
              ? sess.storeId
              : defaultFallbackStoreIdRef.current;
          setTargetStoreId(defaultStore);
          setTargetProductIds([]);
        } else {
          setActiveSession(null);
          if (detailRes.error) onNotify(detailRes.error, true);
        }
        if (jobsRes.ok && Array.isArray(jobsRes.jobs)) {
          const running = jobsRes.jobs.find((j) => j.status === 'running');
          setAnalyzeJob(running || null);
        }
      } catch (err) {
        if (seq === detailRequestSeqRef.current) {
          setActiveSession(null);
          onNotify(err instanceof Error ? err.message : '加载录音详情失败', true);
        }
      } finally {
        if (seq === detailRequestSeqRef.current) {
          setLoadingDetail(false);
        }
      }
    },
    [canScripts, onNotify],
  );
  loadSessionDetailRef.current = loadSessionDetail;

  const loadAnalyses = useCallback(async () => {
    if (!canScripts) return;
    setLoadingAnalyses(true);
    try {
      const res = await cloudAdminApi.getAudioAnalyses();
      if (res.ok) {
        setAnalyses(res.analyses);
        setSelectedAnalysisId((prev) => {
          if (res.analyses.length === 0) return '';
          return res.analyses.some((a) => a.id === prev) ? prev : res.analyses[0].id;
        });
      } else {
        onNotify(res.error || '加载 AI 脚本库失败', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '加载 AI 脚本库失败', true);
    } finally {
      setLoadingAnalyses(false);
    }
  }, [canScripts, onNotify]);

  useEffect(() => {
    if (canScripts) {
      void loadTeamConfig();
      void loadAnalyses();
    }
  }, [canScripts, loadTeamConfig, loadAnalyses]);

  useEffect(() => {
    if (canScripts) {
      void loadSessions();
    }
  }, [canScripts, loadSessions]);

  useEffect(() => {
    if (selectedSessionId) {
      void loadSessionDetail(selectedSessionId);
    } else {
      detailRequestSeqRef.current += 1;
      setActiveSession(null);
      setSelectedChunkIndexes([]);
      setEditingChunkIndex(null);
      setAnalyzeJob(null);
      setLoadingDetail(false);
    }
  }, [selectedSessionId, loadSessionDetail]);

  // Poll running analysis job sequentially (no overlapping intervals or 1s toast storms)
  useEffect(() => {
    if (!analyzeJob || analyzeJob.status !== 'running') return;
    const jobId = analyzeJob.id;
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

    const poll = async () => {
      try {
        const res = await cloudAdminApi.getAudioAnalyzeJob(jobId);
        if (cancelled) return;
        if (!res.ok || !res.job) {
          consecutiveErrors += 1;
          if (consecutiveErrors >= 3) {
            const errMsg = res.error || 'AI 拆解任务查询失败，已停止轮询';
            setAnalyzeJob((prev) =>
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
            return;
          }
          scheduleNext();
          return;
        }
        consecutiveErrors = 0;
        const job = res.job;
        setAnalyzeJob(job);
        if (job.status === 'success' && job.result) {
          const report = job.result;
          setAnalyses((prev) => [report, ...prev.filter((a) => a.id !== report.id)]);
          setSelectedAnalysisId(report.id);
          setSubTab('analyses');
          onNotify('AI 话术拆解完成，已自动生成合规口播脚本');
          return;
        }
        if (job.status === 'failed') {
          onNotify(job.error || 'AI 话术拆解失败', true);
          return;
        }
        scheduleNext();
      } catch (err) {
        if (cancelled) return;
        consecutiveErrors += 1;
        if (consecutiveErrors >= 3) {
          const errMsg =
            err instanceof Error ? err.message : '查询拆解进度连续失败，请稍后刷新重试';
          setAnalyzeJob((prev) =>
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
  }, [analyzeJob?.id, analyzeJob?.status, onNotify]);

  const selectedAnalysis = useMemo(
    () => analyses.find((a) => a.id === selectedAnalysisId) || analyses[0] || null,
    [analyses, selectedAnalysisId],
  );

  // Reset selections when switching analysis report
  useEffect(() => {
    if (!selectedAnalysis) {
      setScenarioFilter('all');
      setSelectedFaqIndexes([]);
      setSelectedShortcutIndexes([]);
      setLastApplySummary(null);
      return;
    }
    setScenarioFilter('all');
    setSelectedFaqIndexes(selectedAnalysis.suggestedFaqs.map((_, idx) => idx));
    setSelectedShortcutIndexes(selectedAnalysis.suggestedShortcuts.map((_, idx) => idx));
    setLastApplySummary(null);
  }, [selectedAnalysis?.id]);

  // Products available for selected targetStoreId
  const targetStoreProducts = useMemo(() => {
    if (!targetStoreId) return [];
    if (teamState) {
      return applyStoreToState(teamState, targetStoreId).products;
    }
    return stores.find((s) => s.id === targetStoreId)?.products || [];
  }, [targetStoreId, teamState, stores]);

  // Keep targetProductIds valid when store changes
  useEffect(() => {
    const validIds = new Set(targetStoreProducts.map((p) => p.id));
    setTargetProductIds((prev) => prev.filter((id) => validIds.has(id)));
  }, [targetStoreProducts]);

  // Selected duration calculation for pipeline badge
  const selectedDurationSec = useMemo(() => {
    if (!activeSession) return 0;
    const set = new Set(selectedChunkIndexes);
    return activeSession.chunks
      .filter((c) => set.has(c.chunkIndex))
      .reduce((sum, c) => sum + Math.max(0, c.durationSec || 0), 0);
  }, [activeSession, selectedChunkIndexes]);

  const toggleChunkSelection = (chunkIndex: number) => {
    setSelectedChunkIndexes((prev) =>
      prev.includes(chunkIndex) ? prev.filter((i) => i !== chunkIndex) : [...prev, chunkIndex],
    );
  };

  const selectChunksByExplainingLink = (linkNo: string) => {
    if (!activeSession) return;
    const matching = activeSession.chunks
      .filter((c) => c.explainingProduct?.linkNo === linkNo)
      .map((c) => c.chunkIndex);
    if (matching.length === 0) return;
    setSelectedChunkIndexes(matching);
  };

  const toggleTargetProduct = (productId: string) => {
    setTargetProductIds((prev) => {
      if (prev.includes(productId)) return prev.filter((id) => id !== productId);
      if (prev.length >= 3) {
        onNotify('单次 AI 拆解最多同时选择 3 个对标商品', true);
        return prev;
      }
      return [...prev, productId];
    });
  };

  const handleSaveChunkEdit = async (chunk: AudioChunkRecord) => {
    if (!activeSession) return;
    setSavingChunk(true);
    try {
      const res = await cloudAdminApi.updateAudioChunkText(
        activeSession.id,
        chunk.chunkIndex,
        editingChunkText,
      );
      if (res.ok && res.session) {
        setActiveSession(res.session);
        setEditingChunkIndex(null);
        onNotify(`已保存切片 #${chunk.chunkIndex + 1} 校对文本`);
      } else {
        onNotify(res.error || '保存逐字稿校对失败', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '保存逐字稿校对失败', true);
    } finally {
      setSavingChunk(false);
    }
  };

  const handleStartAnalyze = async () => {
    if (!activeSession) return;
    if (selectedChunkIndexes.length === 0) {
      onNotify('请至少勾选 1 段录音逐字稿后再发起 AI 拆解', true);
      return;
    }
    if (!targetStoreId) {
      onNotify('请选择目标店铺', true);
      return;
    }
    if (
      activeSession.mode === 'competitor_deconstruct' &&
      targetStoreProducts.length > 0 &&
      targetProductIds.length === 0
    ) {
      onNotify('同行拆解模式下，请至少勾选 1 个自家店铺商品用于对标重构话术', true);
      return;
    }

    setStartingAnalyze(true);
    try {
      const res = await cloudAdminApi.startAudioAnalyzeJob({
        sessionId: activeSession.id,
        targetStoreId,
        targetProductIds: targetProductIds.length > 0 ? targetProductIds : undefined,
        selectedChunkIndexes,
        llmProfileId: llmProfileId || undefined,
      });
      if (res.ok && res.job) {
        setAnalyzeJob(res.job);
        onNotify('AI 话术拆解任务已启动，正在生成合规口播脚本...');
      } else {
        onNotify(res.error || '启动 AI 拆解任务失败', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '启动 AI 拆解任务失败', true);
    } finally {
      setStartingAnalyze(false);
    }
  };

  const requestDeleteSession = (sess: AudioSessionSummary) => {
    setConfirmRequest({
      title: `删除录音记录「${sess.competitorLabel || sess.roomTitle}」`,
      subtitle: '删除后该录音逐字稿将不可恢复',
      warning: `确认删除由 ${sess.createdByName} 录制的 ${sess.chunkCount} 段逐字稿吗？已生成的 AI 分析报告不会被联动删除。`,
      ackLabel: '我已确认删除该录音记录',
      confirmLabel: '确认删除录音',
      onConfirm: async () => {
        setConfirmBusy(true);
        try {
          const res = await cloudAdminApi.deleteAudioSession(sess.id);
          if (res.ok) {
            onNotify('已删除录音记录');
            await loadSessions();
          } else {
            onNotify(res.error || '删除失败', true);
          }
        } catch (err) {
          onNotify(err instanceof Error ? err.message : '删除录音记录失败', true);
        } finally {
          setConfirmBusy(false);
        }
      },
    });
  };

  const requestDeleteAnalysis = (analysis: AudioScriptAnalysisResult) => {
    setConfirmRequest({
      title: `删除 AI 拆解报告`,
      subtitle: `${analysis.targetStoreName} · ${new Date(analysis.createdAt).toLocaleString('zh-CN')}`,
      warning: '确认删除该份 AI 话术复盘与重构脚本报告吗？已导入店铺知识库的内容不受影响。',
      ackLabel: '我已确认删除该分析报告',
      confirmLabel: '确认删除报告',
      onConfirm: async () => {
        setConfirmBusy(true);
        try {
          const res = await cloudAdminApi.deleteAudioAnalysis(analysis.id);
          if (res.ok) {
            onNotify('已删除 AI 拆解报告');
            await loadAnalyses();
          } else {
            onNotify(res.error || '删除失败', true);
          }
        } catch (err) {
          onNotify(err instanceof Error ? err.message : '删除 AI 拆解报告失败', true);
        } finally {
          setConfirmBusy(false);
        }
      },
    });
  };

  const handleCopyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onNotify(`已复制「${label}」到剪贴板`);
    } catch {
      onNotify('复制失败，请手动选中复制', true);
    }
  };

  const getExportableSessionChunks = (session: AudioSessionRecord): {
    chunks: AudioChunkRecord[];
    isSubset: boolean;
  } => {
    const selectedSet = new Set(selectedChunkIndexes);
    const chosen = session.chunks.filter((c) => selectedSet.has(c.chunkIndex));
    if (chosen.length > 0 && chosen.length < session.chunks.length) {
      return { chunks: chosen, isSubset: true };
    }
    return { chunks: session.chunks, isSubset: false };
  };

  const downloadTextFile = (filename: string, content: string, mime: string) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleDownloadSessionTranscript = (
    session: AudioSessionRecord,
    format: 'txt' | 'md',
  ) => {
    const { chunks, isSubset } = getExportableSessionChunks(session);
    if (chunks.length === 0) {
      onNotify('当前会话暂无可导出的逐字稿', true);
      return;
    }
    const dateTag = new Date(session.startedAt).toISOString().slice(0, 10);
    const safeTitle = (session.competitorLabel || session.storeName || session.roomTitle || '直播间')
      .replace(/[\\/:*?"<>|\s]+/g, '_')
      .slice(0, 40);
    const scopeTag = isSubset ? `-已选${chunks.length}段` : '';
    if (format === 'txt') {
      downloadTextFile(
        `直播逐字稿-${safeTitle}-${dateTag}${scopeTag}.txt`,
        buildSessionTranscriptPlainText(session, chunks),
        'text/plain;charset=utf-8',
      );
      onNotify(`已导出 TXT 逐字稿（${chunks.length} 段）`);
    } else {
      downloadTextFile(
        `直播逐字稿-${safeTitle}-${dateTag}${scopeTag}.md`,
        buildSessionTranscriptMarkdown(session, chunks),
        'text/markdown;charset=utf-8',
      );
      onNotify(`已导出 Markdown 逐字稿（${chunks.length} 段）`);
    }
  };

  const handleDownloadMarkdown = (analysis: AudioScriptAnalysisResult) => {
    const md = buildMarkdownReport(analysis);
    const dateTag = new Date(analysis.createdAt).toISOString().slice(0, 10);
    const safeStoreName = (analysis.targetStoreName || '店铺')
      .replace(/[\\/:*?"<>|\s]+/g, '_')
      .slice(0, 40);
    downloadTextFile(
      `主播口播脚本-${safeStoreName}-${dateTag}.md`,
      md,
      'text/markdown;charset=utf-8',
    );
    onNotify('已导出 Markdown 提词稿');
  };

  const handleApplyToLibrary = async () => {
    if (!selectedAnalysis) return;
    if (selectedFaqIndexes.length === 0 && selectedShortcutIndexes.length === 0) {
      onNotify('请至少勾选 1 条 FAQ 或快捷话术', true);
      return;
    }
    setApplyingLibrary(true);
    try {
      const res = await cloudAdminApi.applyAudioAnalysisToLibrary(selectedAnalysis.id, {
        storeId: selectedAnalysis.targetStoreId,
        faqIndexes: selectedFaqIndexes,
        shortcutIndexes: selectedShortcutIndexes,
        pushToClients,
      });
      if (res.ok) {
        const msg = `已导入「${res.targetStoreName || selectedAnalysis.targetStoreName}」：新增 FAQ ${res.addedFaqCount ?? 0} 条、快捷话术 ${res.addedShortcutCount ?? 0} 条（拦截违禁 ${res.skippedBlockedCount ?? 0} 条、跳过重复 ${res.skippedDuplicateCount ?? 0} 条）${pushToClients ? `，并已推送至 ${res.pushedClients ?? 0} 台在线中控` : ''}`;
        setLastApplySummary(msg);
        onNotify(msg);
        if (res.analysis) {
          setAnalyses((prev) =>
            prev.map((a) => (a.id === res.analysis!.id ? res.analysis! : a)),
          );
        }
      } else {
        onNotify(res.error || '导入店铺知识库失败', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '导入店铺知识库失败', true);
    } finally {
      setApplyingLibrary(false);
    }
  };

  if (!canScripts && !canAsr) {
    return (
      <div className="card">
        <strong>暂无权限访问直播录音与话术工坊</strong>
        <div className="muted">请联系超级管理员授予话术复盘或 ASR 额度管理权限。</div>
      </div>
    );
  }

  const availableStores = teamState?.stores?.length ? teamState.stores : stores;
  const scenarioTabs = selectedAnalysis
    ? [
        'all',
        ...Array.from(
          new Set(selectedAnalysis.rewrittenScripts.map((s) => s.scenarioTag).filter(Boolean)),
        ),
      ]
    : ['all'];
  const visibleRewrittenScripts = selectedAnalysis
    ? selectedAnalysis.rewrittenScripts.filter(
        (s) => scenarioFilter === 'all' || s.scenarioTag === scenarioFilter,
      )
    : [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Sub-Tabs Header */}
      <div className="card" style={{ padding: '12px 16px' }}>
        <div className="between" style={{ flexWrap: 'wrap', gap: 10 }}>
          <div className="studio-subtabs" role="tablist" aria-label="录音与话术工坊子模块">
            {canScripts && (
              <button
                type="button"
                role="tab"
                aria-selected={subTab === 'sessions'}
                className={`studio-subtab-btn ${subTab === 'sessions' ? 'active' : ''}`}
                onClick={() => setSubTab('sessions')}
              >
                <FileAudio size={15} />
                <span>录音记录与逐字稿</span>
                <span className="nav-badge">{sessions.length}</span>
              </button>
            )}
            {canScripts && (
              <button
                type="button"
                role="tab"
                aria-selected={subTab === 'analyses'}
                className={`studio-subtab-btn ${subTab === 'analyses' ? 'active' : ''}`}
                onClick={() => setSubTab('analyses')}
              >
                <Sparkles size={15} />
                <span>AI 主播脚本库</span>
                <span className="nav-badge">{analyses.length}</span>
              </button>
            )}
            {canAsr && (
              <button
                type="button"
                role="tab"
                aria-selected={subTab === 'asr_quota'}
                className={`studio-subtab-btn ${subTab === 'asr_quota' ? 'active' : ''}`}
                onClick={() => setSubTab('asr_quota')}
              >
                <Mic size={15} />
                <span>腾讯云 ASR 账号与额度监控</span>
              </button>
            )}
          </div>
          <div className="muted">
            {subTab === 'sessions'
              ? '审校录音切片逐字稿，勾选重点片段并结合自家店铺商品一键拆解重构口播脚本'
              : subTab === 'analyses'
                ? '查看 6 段式拆解报告、导出 Markdown 提词稿，并将合规 FAQ/快捷话术下发中控'
                : '监控多账号极速版 (5h) / 标准版 (10h) 实时余量与自动故障转移'}
          </div>
        </div>
      </div>

      {/* TAB 1: Sessions & Transcripts */}
      {subTab === 'sessions' && canScripts && (
        <>
          {/* Filter Bar */}
          <div className="card">
            <div className="row wrap" style={{ gap: 10 }}>
              <select
                className="select"
                style={{ width: 150 }}
                value={filterMode}
                onChange={(e) => setFilterMode(e.target.value as 'all' | AudioRecordingMode)}
              >
                <option value="all">全部录制模式</option>
                <option value="own_review">自家复盘</option>
                <option value="competitor_deconstruct">同行拆解</option>
              </select>

              <select
                className="select"
                style={{ width: 180 }}
                value={filterStoreId}
                onChange={(e) => setFilterStoreId(e.target.value)}
              >
                <option value="">全部关联店铺</option>
                {availableStores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>

              <select
                className="select"
                style={{ width: 170 }}
                value={filterUserId}
                onChange={(e) => setFilterUserId(e.target.value)}
              >
                <option value="">全部录制人</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.displayName} ({u.username})
                  </option>
                ))}
              </select>

              <input
                className="input"
                type="date"
                style={{ width: 165 }}
                value={filterDate}
                onChange={(e) => setFilterDate(e.target.value)}
              />

              {filterDate && (
                <button type="button" className="btn" onClick={() => setFilterDate('')}>
                  清空日期
                </button>
              )}

              <button
                type="button"
                className="btn primary"
                onClick={() => void loadSessions()}
                disabled={loadingSessions}
              >
                <RefreshCw size={14} />
                {loadingSessions ? '刷新中...' : '刷新记录'}
              </button>
            </div>
          </div>

          {/* Master-Detail Split */}
          <div className="audio-studio-split">
            {/* Left: Session List */}
            <div className="card audio-session-list-card">
              <div className="between">
                <strong>录音场次列表 ({sessions.length})</strong>
              </div>
              {sessions.length === 0 ? (
                <div className="subbox">
                  <div className="muted">
                    暂无符合条件的录音场次。员工在插件端开启“直播间录音”后，转写内容会自动汇总至此。
                  </div>
                </div>
              ) : (
                <div className="audio-session-list">
                  {sessions.map((sess) => {
                    const isSelected = sess.id === selectedSessionId;
                    const stMeta = SESSION_STATUS_META[sess.status] || SESSION_STATUS_META.completed;
                    return (
                      <div
                        key={sess.id}
                        role="button"
                        tabIndex={0}
                        className={`audio-session-item ${isSelected ? 'active' : ''}`}
                        onClick={() => setSelectedSessionId(sess.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedSessionId(sess.id);
                          }
                        }}
                      >
                        <div className="between" style={{ gap: 6 }}>
                          <div className="row wrap" style={{ gap: 4 }}>
                            <span className={`tag ${sess.mode === 'own_review' ? 'ok' : 'q'}`}>
                              {sess.mode === 'own_review' ? '自家复盘' : '同行拆解'}
                            </span>
                            <span className={`tag ${stMeta.tagClass}`}>{stMeta.label}</span>
                          </div>
                          <button
                            type="button"
                            className="icon-btn danger"
                            style={{ width: 26, height: 26 }}
                            title="删除该场录音"
                            aria-label="删除该场录音"
                            onClick={(e) => {
                              e.stopPropagation();
                              requestDeleteSession(sess);
                            }}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>

                        <div className="audio-session-title">
                          {sess.competitorLabel
                            ? `${sess.competitorLabel} · ${sess.roomTitle}`
                            : sess.roomTitle}
                        </div>

                        <div className="muted" style={{ fontSize: 11.5 }}>
                          {sess.storeName ? `店铺：${sess.storeName} · ` : ''}
                          录制：{sess.createdByName}
                        </div>

                        <div className="between muted" style={{ fontSize: 11 }}>
                          <span>{new Date(sess.startedAt).toLocaleString('zh-CN', { hour12: false })}</span>
                          <span className="tabular-nums">
                            {formatDurationReadable(sess.totalDurationSec)} · {sess.chunkCount} 段
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Right: Detail + Transcript + AI Launcher */}
            <div className="audio-session-detail-col">
              {loadingDetail ? (
                <div className="card">
                  <div className="muted">正在加载录音逐字稿详情...</div>
                </div>
              ) : !activeSession ? (
                <div className="card">
                  <div className="muted">请从左侧选择一场直播录音查看逐字稿并发起 AI 拆解。</div>
                </div>
              ) : (
                <>
                  {/* Session Header & Quick Select */}
                  <div className="card">
                    <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                      <div>
                        <div className="row wrap" style={{ gap: 6, marginBottom: 4 }}>
                          <span
                            className={`tag ${activeSession.mode === 'own_review' ? 'ok' : 'q'}`}
                          >
                            {activeSession.mode === 'own_review' ? '自家复盘' : '同行拆解'}
                          </span>
                          <span
                            className={`tag ${(SESSION_STATUS_META[activeSession.status] || SESSION_STATUS_META.completed).tagClass}`}
                          >
                            {(SESSION_STATUS_META[activeSession.status] || SESSION_STATUS_META.completed).label}
                          </span>
                          {activeSession.competitorLabel && (
                            <span className="tag amber">对标：{activeSession.competitorLabel}</span>
                          )}
                          {activeSession.storeName && (
                            <span className="tag">店铺：{activeSession.storeName}</span>
                          )}
                        </div>
                        <strong style={{ fontSize: 15 }}>{activeSession.roomTitle}</strong>
                        <div className="muted">
                          录制人：{activeSession.createdByName} · 开始于{' '}
                          {new Date(activeSession.startedAt).toLocaleString('zh-CN', { hour12: false })} · 总时长{' '}
                          {formatDurationReadable(activeSession.totalDurationSec)} · 共{' '}
                          {activeSession.chunks.length} 段 / {activeSession.totalCharCount} 字
                        </div>
                        {activeSession.stopReason && (
                          <div className="muted" style={{ marginTop: 2 }}>
                            停录说明：{activeSession.stopReason}
                          </div>
                        )}
                      </div>
                      <div className="row wrap" style={{ gap: 6 }}>
                        <button
                          type="button"
                          className="btn"
                          disabled={activeSession.chunks.length === 0}
                          title="有部分勾选时仅复制勾选切片，否则复制整场原文"
                          onClick={() => {
                            const { chunks } = getExportableSessionChunks(activeSession);
                            void handleCopyText(
                              buildSessionTranscriptPlainText(activeSession, chunks),
                              `原始逐字稿（${chunks.length} 段）`,
                            );
                          }}
                        >
                          <Copy size={13} />
                          复制原文
                          {selectedChunkIndexes.length > 0 &&
                          selectedChunkIndexes.length < activeSession.chunks.length
                            ? ` (${selectedChunkIndexes.length})`
                            : ''}
                        </button>
                        <button
                          type="button"
                          className="btn"
                          disabled={activeSession.chunks.length === 0}
                          title="导出纯文本 .txt（可直接投喂任意大模型）"
                          onClick={() => handleDownloadSessionTranscript(activeSession, 'txt')}
                        >
                          <Download size={13} />
                          导出 .txt
                        </button>
                        <button
                          type="button"
                          className="btn"
                          disabled={activeSession.chunks.length === 0}
                          title="导出带元数据与时间戳的 Markdown .md（适合喂给 Claude/GPT/Gemini/DeepSeek）"
                          onClick={() => handleDownloadSessionTranscript(activeSession, 'md')}
                        >
                          <Download size={13} />
                          导出 .md
                        </button>
                      </div>
                    </div>

                    {/* Quick Select Buttons + Explaining Links */}
                    <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                      <div className="row wrap" style={{ gap: 6 }}>
                        <button
                          type="button"
                          className="btn"
                          onClick={() =>
                            setSelectedChunkIndexes(activeSession.chunks.map((c) => c.chunkIndex))
                          }
                        >
                          全选 ({activeSession.chunks.length})
                        </button>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => setSelectedChunkIndexes([])}
                        >
                          清空已选
                        </button>
                        {activeSession.explainingLinks.length > 0 && (
                          <>
                            <span className="muted" style={{ marginLeft: 4 }}>
                              按讲解品快选：
                            </span>
                            {activeSession.explainingLinks.map((linkNo) => (
                              <button
                                key={linkNo}
                                type="button"
                                className="chip"
                                onClick={() => selectChunksByExplainingLink(linkNo)}
                              >
                                {linkNo}
                              </button>
                            ))}
                          </>
                        )}
                      </div>
                      <span className="tag q">
                        已选 {selectedChunkIndexes.length} / {activeSession.chunks.length} 段
                      </span>
                    </div>

                    {/* Chunk Timeline List */}
                    {activeSession.chunks.length === 0 ? (
                      <div className="subbox">
                        <div className="muted">当前会话尚未收到任何音频转写切片。</div>
                      </div>
                    ) : (
                      <div className="audio-chunk-list">
                        {activeSession.chunks.map((chunk) => {
                          const isChecked = selectedChunkIndexes.includes(chunk.chunkIndex);
                          const isEditing = editingChunkIndex === chunk.chunkIndex;
                          const displayText = chunk.editedText ?? chunk.transcriptText;
                          const isEdited =
                            typeof chunk.editedText === 'string' &&
                            chunk.editedText !== chunk.transcriptText;

                          return (
                            <div
                              key={chunk.chunkIndex}
                              className={`audio-chunk-card ${isChecked ? 'selected' : ''}`}
                            >
                              <div className="between" style={{ flexWrap: 'wrap', gap: 6 }}>
                                <label className="row wrap" style={{ gap: 8, cursor: 'pointer' }}>
                                  <input
                                    type="checkbox"
                                    checked={isChecked}
                                    onChange={() => toggleChunkSelection(chunk.chunkIndex)}
                                  />
                                  <span className="tag tabular-nums">
                                    [{formatOffsetClock(chunk.startOffsetSec)} -{' '}
                                    {formatOffsetClock(chunk.endOffsetSec)}]
                                  </span>
                                  {chunk.explainingProduct && (
                                    <span className="tag q">
                                      讲解：{chunk.explainingProduct.linkNo}{' '}
                                      {chunk.explainingProduct.title || ''}
                                    </span>
                                  )}
                                  <span className="tag">
                                    {chunk.asrAccountName} /{' '}
                                    {chunk.asrEngine === 'flash' ? '极速版' : '标准版'}
                                  </span>
                                  {(chunk.failoverCount ?? 0) > 0 && (
                                    <span className="tag amber">
                                      自动切换 {chunk.failoverCount} 次
                                    </span>
                                  )}
                                  {isEdited && <span className="tag ok">已人工校对</span>}
                                </label>

                                {!isEditing && (
                                  <button
                                    type="button"
                                    className="btn"
                                    style={{ minHeight: 26, padding: '3px 8px', fontSize: 11 }}
                                    onClick={() => {
                                      setEditingChunkIndex(chunk.chunkIndex);
                                      setEditingChunkText(displayText);
                                    }}
                                  >
                                    <Edit3 size={12} />
                                    校对文本
                                  </button>
                                )}
                              </div>

                              {isEditing ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                  <textarea
                                    className="textarea"
                                    value={editingChunkText}
                                    onChange={(e) => setEditingChunkText(e.target.value)}
                                    rows={3}
                                  />
                                  <div className="row" style={{ justifyContent: 'flex-end' }}>
                                    <button
                                      type="button"
                                      className="btn"
                                      disabled={savingChunk}
                                      onClick={() => setEditingChunkIndex(null)}
                                    >
                                      取消
                                    </button>
                                    <button
                                      type="button"
                                      className="btn primary"
                                      disabled={savingChunk}
                                      onClick={() => void handleSaveChunkEdit(chunk)}
                                    >
                                      {savingChunk ? '保存中...' : '保存校对'}
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <div className="audio-chunk-text">
                                  {displayText || <span className="muted">（本段未识别到人声）</span>}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* AI Analysis Launcher Bar */}
                  <div className="card highlight-info">
                    <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                      <div className="row wrap" style={{ gap: 8 }}>
                        <Sparkles size={16} />
                        <strong>AI 拆解并重构自家合规口播脚本</strong>
                        <span
                          className={`tag ${selectedDurationSec > 1800 ? 'amber' : 'ok'}`}
                        >
                          {selectedDurationSec > 1800
                            ? `已选 ${formatDurationReadable(selectedDurationSec)} (>30分钟自动两阶段分段汇总)`
                            : `已选 ${formatDurationReadable(selectedDurationSec)} (<=30分钟单次深拆)`}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="btn primary"
                        disabled={
                          startingAnalyze ||
                          analyzeJob?.status === 'running' ||
                          selectedChunkIndexes.length === 0
                        }
                        onClick={() => void handleStartAnalyze()}
                      >
                        <Sparkles size={14} />
                        {analyzeJob?.status === 'running'
                          ? 'AI 拆解中...'
                          : startingAnalyze
                            ? '提交中...'
                            : 'AI 拆解并生成优化口播脚本'}
                      </button>
                    </div>

                    <div className="grid-2">
                      <label className="field-label">
                        <span>目标应用店铺 *</span>
                        <select
                          className="select"
                          value={targetStoreId}
                          onChange={(e) => setTargetStoreId(e.target.value)}
                        >
                          <option value="">请选择目标店铺</option>
                          {availableStores.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="field-label">
                        <span>指定 AI 模型通道（可选）</span>
                        <select
                          className="select"
                          value={llmProfileId}
                          onChange={(e) => setLlmProfileId(e.target.value)}
                        >
                          <option value="">
                            默认团队通道
                            {teamState?.llmConfig?.model ? ` (${teamState.llmConfig.model})` : ''}
                          </option>
                          {(teamState?.llmProfiles || []).map((prof) => (
                            <option key={prof.id} value={prof.id}>
                              {prof.label} · {prof.model}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    {/* Product Multi-Select (1-3 products) */}
                    <div>
                      <div className="between" style={{ marginBottom: 6, flexWrap: 'wrap', gap: 6 }}>
                        <span className="muted">
                          对标自家商品（可选 1–3 个）
                          {activeSession.mode === 'competitor_deconstruct' && (
                            <strong style={{ color: 'var(--primary-text)', marginLeft: 6 }}>
                              · 同行拆解模式推荐必选对标商品，AI 将结合商品真实价格/卖点重构话术
                            </strong>
                          )}
                        </span>
                        <span className="tag">已选 {targetProductIds.length} / 3 个商品</span>
                      </div>

                      {targetStoreProducts.length === 0 ? (
                        <div className="subbox">
                          <div className="muted">
                            所选店铺暂无商品条目，AI 将基于店铺全局知识库与话术规范进行优化。
                          </div>
                        </div>
                      ) : (
                        <div className="audio-product-grid">
                          {targetStoreProducts.map((prod) => {
                            const checked = targetProductIds.includes(prod.id);
                            return (
                              <label
                                key={prod.id}
                                className={`audio-product-pill ${checked ? 'selected' : ''}`}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleTargetProduct(prod.id)}
                                />
                                <div style={{ minWidth: 0 }}>
                                  <div className="audio-product-pill-title">
                                    {prod.linkNo ? `${prod.linkNo} ` : ''}
                                    {prod.name}
                                  </div>
                                  {prod.priceInfo && (
                                    <div className="muted" style={{ fontSize: 11 }}>
                                      {prod.priceInfo}
                                    </div>
                                  )}
                                </div>
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* Analyze Job Progress Bar */}
                    {analyzeJob && (
                      <div
                        className={`analysis-progress ${
                          analyzeJob.status === 'success'
                            ? 'success'
                            : analyzeJob.status === 'failed'
                              ? 'failed'
                              : ''
                        }`}
                      >
                        <div className="between">
                          <strong>{analyzeJob.stage}</strong>
                          <span className="tabular-nums">{analyzeJob.progress}%</span>
                        </div>
                        <div className="analysis-progress-track">
                          <div
                            className="analysis-progress-fill"
                            style={{ width: `${Math.max(4, analyzeJob.progress)}%` }}
                          />
                        </div>
                        {analyzeJob.error && (
                          <div className="analysis-progress-error">{analyzeJob.error}</div>
                        )}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </>
      )}

      {/* TAB 2: AI Analyses & Rewritten Scripts */}
      {subTab === 'analyses' && canScripts && (
        <div className="audio-studio-split">
          {/* Left: History List */}
          <div className="card audio-session-list-card">
            <div className="between">
              <div className="row" style={{ gap: 6 }}>
                <History size={15} />
                <strong>历史拆解报告 ({analyses.length})</strong>
              </div>
              <button
                type="button"
                className="btn"
                onClick={() => void loadAnalyses()}
                disabled={loadingAnalyses}
              >
                <RefreshCw size={13} />
              </button>
            </div>

            {analyses.length === 0 ? (
              <div className="subbox">
                <div className="muted">
                  暂无 AI 主播脚本报告。请先在“录音记录与逐字稿”中勾选片段并点击 AI 拆解。
                </div>
              </div>
            ) : (
              <div className="audio-session-list">
                {analyses.map((item) => {
                  const active = selectedAnalysis?.id === item.id;
                  return (
                    <div
                      key={item.id}
                      role="button"
                      tabIndex={0}
                      className={`audio-session-item ${active ? 'active' : ''}`}
                      onClick={() => setSelectedAnalysisId(item.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSelectedAnalysisId(item.id);
                        }
                      }}
                    >
                      <div className="between" style={{ gap: 6 }}>
                        <div className="row wrap" style={{ gap: 4 }}>
                          <span className={`tag ${item.mode === 'own_review' ? 'ok' : 'q'}`}>
                            {item.mode === 'own_review' ? '自家复盘' : '同行拆解'}
                          </span>
                          <span className="tag">
                            {item.pipelineMode === 'two_stage_map_reduce' ? '两阶段汇总' : '单次深拆'}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="icon-btn danger"
                          style={{ width: 26, height: 26 }}
                          title="删除报告"
                          aria-label="删除报告"
                          onClick={(e) => {
                            e.stopPropagation();
                            requestDeleteAnalysis(item);
                          }}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                      <div className="audio-session-title">{item.targetStoreName}</div>
                      <div className="muted" style={{ fontSize: 11 }}>
                        模型：{item.model} · 口播 {item.rewrittenScripts.length} 篇
                      </div>
                      <div className="between muted" style={{ fontSize: 11 }}>
                        <span>{new Date(item.createdAt).toLocaleString('zh-CN', { hour12: false })}</span>
                        {item.appliedAt && <span className="tag ok">已入库</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right: Report Detail */}
          <div className="audio-session-detail-col">
            {!selectedAnalysis ? (
              <div className="card">
                <div className="muted">选择左侧历史拆解报告以查看详细诊断与可复制口播脚本。</div>
              </div>
            ) : (
              <>
                {/* Report Summary */}
                <div className="card">
                  <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                    <div>
                      <div className="row wrap" style={{ gap: 6, marginBottom: 4 }}>
                        <span
                          className={`tag ${selectedAnalysis.mode === 'own_review' ? 'ok' : 'q'}`}
                        >
                          {selectedAnalysis.mode === 'own_review'
                            ? '自家复盘优化'
                            : '同行拆解重构'}
                        </span>
                        <span className="tag">店铺：{selectedAnalysis.targetStoreName}</span>
                        <span className="tag">
                          {selectedAnalysis.pipelineMode === 'two_stage_map_reduce'
                            ? '两阶段汇总 (>30m)'
                            : '单次深拆 (<=30m)'}
                        </span>
                        <span className="tag">模型：{selectedAnalysis.model}</span>
                        <span
                          className={`tag ${selectedAnalysis.blockedComplianceCount > 0 ? 'danger' : 'ok'}`}
                        >
                          违禁词拦截：{selectedAnalysis.blockedComplianceCount} 处
                        </span>
                      </div>
                      <div className="muted">
                        生成人：{selectedAnalysis.createdBy} · 时长{' '}
                        {formatDurationReadable(selectedAnalysis.totalAudioDurationSec)} ·{' '}
                        {new Date(selectedAnalysis.createdAt).toLocaleString('zh-CN', { hour12: false })}
                        {selectedAnalysis.appliedBy ? ` · 已应用：${selectedAnalysis.appliedBy}` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn primary"
                      onClick={() => handleDownloadMarkdown(selectedAnalysis)}
                    >
                      <Download size={14} />
                      导出 Markdown 提词稿
                    </button>
                  </div>

                  <div className="insight-summary">{selectedAnalysis.summary}</div>
                </div>

                {/* 6-Stage Structure Breakdown */}
                {selectedAnalysis.structureBreakdown.length > 0 && (
                  <div className="card">
                    <strong>话术结构拆解 ({selectedAnalysis.structureBreakdown.length} 阶段)</strong>
                    <div className="audio-structure-grid">
                      {selectedAnalysis.structureBreakdown.map((stageItem, idx) => (
                        <div key={idx} className="suggest-card">
                          <div className="row" style={{ gap: 6 }}>
                            <span className="tag q">阶段 {idx + 1}</span>
                            <strong>{stageItem.stage}</strong>
                          </div>
                          {stageItem.originalExcerpt && (
                            <div className="muted">
                              <strong>原话摘录：</strong>
                              {stageItem.originalExcerpt}
                            </div>
                          )}
                          {stageItem.technique && (
                            <div>
                              <strong>使用技巧：</strong>
                              {stageItem.technique}
                            </div>
                          )}
                          {stageItem.strengthOrIssue && (
                            <div style={{ color: 'var(--primary-text)' }}>
                              <strong>亮点/短板：</strong>
                              {stageItem.strengthOrIssue}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Diagnosis List */}
                {selectedAnalysis.diagnosis.length > 0 && (
                  <div className="card">
                    <strong>转化卡点与合规诊断 ({selectedAnalysis.diagnosis.length} 项)</strong>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {selectedAnalysis.diagnosis.map((diag, idx) => {
                        const catMeta = DIAGNOSIS_CATEGORY_META[diag.category] || {
                          label: diag.category,
                          tagClass: '',
                        };
                        return (
                          <div key={idx} className="suggest-card">
                            <div className="row wrap" style={{ gap: 6 }}>
                              <span className={`tag ${catMeta.tagClass}`}>{catMeta.label}</span>
                              <strong>{diag.title}</strong>
                            </div>
                            <div>{diag.detail}</div>
                            {diag.evidence && (
                              <div className="muted">原话证据：{diag.evidence}</div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Rewritten Host Scripts */}
                <div className="card">
                  <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                    <strong>重构主播口播脚本 ({visibleRewrittenScripts.length} 篇)</strong>
                    <div className="chip-row">
                      {scenarioTabs.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          className={`chip ${scenarioFilter === tag ? 'active' : ''}`}
                          onClick={() => setScenarioFilter(tag)}
                        >
                          {tag === 'all' ? '全部场景' : tag}
                        </button>
                      ))}
                    </div>
                  </div>

                  {visibleRewrittenScripts.length === 0 ? (
                    <div className="muted">当前场景下暂无口播脚本</div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                      {visibleRewrittenScripts.map((script) => {
                        const hasWarnings =
                          Array.isArray(script.complianceWarnings) &&
                          script.complianceWarnings.length > 0;
                        return (
                          <div key={script.id} className="audio-script-card">
                            <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                              <div className="row wrap" style={{ gap: 6 }}>
                                <strong style={{ fontSize: 14 }}>{script.title}</strong>
                                <span className="tag q">{script.scenarioTag}</span>
                                <span className="tag">{script.durationHint}</span>
                                {(script.productLinkNo || script.productName) && (
                                  <span className="tag ok">
                                    {script.productLinkNo || ''} {script.productName || ''}
                                  </span>
                                )}
                                {hasWarnings && (
                                  <span className="tag danger">
                                    <ShieldAlert size={11} />
                                    含 {script.complianceWarnings!.length} 项合规提示
                                  </span>
                                )}
                              </div>
                              <button
                                type="button"
                                className="btn"
                                onClick={() =>
                                  void handleCopyText(script.scriptBody, script.title)
                                }
                              >
                                <Copy size={13} />
                                一键复制
                              </button>
                            </div>

                            {hasWarnings && (
                              <div className="asr-error-banner">
                                <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2 }} />
                                <div>
                                  <strong>合规预警：</strong>
                                  {script.complianceWarnings!.join('；')}
                                </div>
                              </div>
                            )}

                            <div className="audio-script-body">{script.scriptBody}</div>

                            {script.comparisonFromOriginal && (
                              <div
                                className={`audio-comparison-callout ${
                                  selectedAnalysis.mode === 'competitor_deconstruct'
                                    ? 'prominent'
                                    : ''
                                }`}
                              >
                                <strong>
                                  {selectedAnalysis.mode === 'competitor_deconstruct'
                                    ? '与同行原话对标重构亮点：'
                                    : '与原话术对比优化点：'}
                                </strong>
                                <span>{script.comparisonFromOriginal}</span>
                              </div>
                            )}

                            {script.deliveryTips && (
                              <div className="muted">
                                <strong>主播演绎/节奏提示：</strong>
                                {script.deliveryTips}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Suggested FAQs & Shortcuts + Apply to Library */}
                <div className="card">
                  <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                    <div>
                      <strong>沉淀店铺 FAQ 与快捷话术并下发中控</strong>
                      <div className="muted">
                        提交时云端将按「{selectedAnalysis.targetStoreName}」最新禁用词红线二次强校验，自动拦截违规或重复项。
                      </div>
                    </div>
                    <div className="row wrap" style={{ gap: 10 }}>
                      <label className="row" style={{ gap: 6 }}>
                        <input
                          type="checkbox"
                          checked={pushToClients}
                          onChange={(e) => setPushToClients(e.target.checked)}
                        />
                        <span>立即增量下发给在线中控</span>
                      </label>
                      <button
                        type="button"
                        className="btn success"
                        disabled={
                          applyingLibrary ||
                          (selectedFaqIndexes.length === 0 &&
                            selectedShortcutIndexes.length === 0)
                        }
                        onClick={() => void handleApplyToLibrary()}
                      >
                        <Send size={14} />
                        {applyingLibrary ? '导入下发中...' : '一键导入店铺知识库并下发'}
                      </button>
                    </div>
                  </div>

                  {lastApplySummary && (
                    <div className="banner-toast" style={{ margin: 0 }}>
                      <div className="row" style={{ gap: 6 }}>
                        <Check size={14} />
                        <span>{lastApplySummary}</span>
                      </div>
                      <button
                        type="button"
                        className="toast-close"
                        onClick={() => setLastApplySummary(null)}
                      >
                        <X size={14} />
                      </button>
                    </div>
                  )}

                  <div className="grid-2">
                    {/* Suggested FAQs */}
                    <div className="subbox">
                      <div className="between">
                        <strong>
                          建议 FAQ ({selectedFaqIndexes.length}/
                          {selectedAnalysis.suggestedFaqs.length})
                        </strong>
                        <div className="row" style={{ gap: 6 }}>
                          <button
                            type="button"
                            className="btn"
                            style={{ minHeight: 24, padding: '2px 8px', fontSize: 11 }}
                            onClick={() =>
                              setSelectedFaqIndexes(
                                selectedAnalysis.suggestedFaqs.map((_, idx) => idx),
                              )
                            }
                          >
                            全选
                          </button>
                          <button
                            type="button"
                            className="btn"
                            style={{ minHeight: 24, padding: '2px 8px', fontSize: 11 }}
                            onClick={() => setSelectedFaqIndexes([])}
                          >
                            清空
                          </button>
                        </div>
                      </div>

                      {selectedAnalysis.suggestedFaqs.length === 0 ? (
                        <div className="muted">本报告未生成新增 FAQ 建议</div>
                      ) : (
                        selectedAnalysis.suggestedFaqs.map((faq, idx) => {
                          const checked = selectedFaqIndexes.includes(idx);
                          return (
                            <label key={faq.id || idx} className="suggest-card" style={{ cursor: 'pointer' }}>
                              <div className="row" style={{ gap: 6 }}>
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() =>
                                    setSelectedFaqIndexes((prev) =>
                                      prev.includes(idx)
                                        ? prev.filter((i) => i !== idx)
                                        : [...prev, idx],
                                    )
                                  }
                                />
                                <span className="tag q">{faq.category}</span>
                                <strong>{faq.question}</strong>
                              </div>
                              <div>{faq.answer}</div>
                              {faq.reason && <div className="muted">理由：{faq.reason}</div>}
                            </label>
                          );
                        })
                      )}
                    </div>

                    {/* Suggested Shortcuts */}
                    <div className="subbox">
                      <div className="between">
                        <strong>
                          建议快捷话术 ({selectedShortcutIndexes.length}/
                          {selectedAnalysis.suggestedShortcuts.length})
                        </strong>
                        <div className="row" style={{ gap: 6 }}>
                          <button
                            type="button"
                            className="btn"
                            style={{ minHeight: 24, padding: '2px 8px', fontSize: 11 }}
                            onClick={() =>
                              setSelectedShortcutIndexes(
                                selectedAnalysis.suggestedShortcuts.map((_, idx) => idx),
                              )
                            }
                          >
                            全选
                          </button>
                          <button
                            type="button"
                            className="btn"
                            style={{ minHeight: 24, padding: '2px 8px', fontSize: 11 }}
                            onClick={() => setSelectedShortcutIndexes([])}
                          >
                            清空
                          </button>
                        </div>
                      </div>

                      {selectedAnalysis.suggestedShortcuts.length === 0 ? (
                        <div className="muted">本报告未生成新增快捷话术建议</div>
                      ) : (
                        selectedAnalysis.suggestedShortcuts.map((sc, idx) => {
                          const checked = selectedShortcutIndexes.includes(idx);
                          return (
                            <label key={sc.id || idx} className="suggest-card" style={{ cursor: 'pointer' }}>
                              <div className="row" style={{ gap: 6 }}>
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() =>
                                    setSelectedShortcutIndexes((prev) =>
                                      prev.includes(idx)
                                        ? prev.filter((i) => i !== idx)
                                        : [...prev, idx],
                                    )
                                  }
                                />
                                <span className="tag ok">{sc.category}</span>
                                <strong>{sc.title}</strong>
                              </div>
                              <div>{sc.content}</div>
                              {sc.reason && <div className="muted">理由：{sc.reason}</div>}
                            </label>
                          );
                        })
                      )}
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: Tencent ASR Quota Monitor */}
      {subTab === 'asr_quota' && canAsr && (
        <AsrQuotaMonitorTab currentUser={currentUser} onNotify={onNotify} />
      )}

      <ConfirmActionModal
        request={confirmRequest}
        busy={confirmBusy}
        onClose={() => setConfirmRequest(null)}
      />
    </div>
  );
}
