import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ALL_BUNDLE_SECTION_KEYS,
  APP_FULL_TITLE,
  APP_VERSION_TAG,
  applyLlmProfileToConfig,
  buildBlankProductLinkTemplate,
  buildBuyerJourneySequence,
  buildBuyerJourneyVersions,
  canUserAutoSendAiReply,
  collectAllStoreWarmupTexts,
  copyStoreLibraryBetweenStores,
  computeOperatorKpi,
  createDefaultStateBundle,
  createWarmupFromQuestion,
  DEFAULT_LIVE_DATA_ALERT_CONFIG,
  duplicateProductForNextLink,
  evaluateAutoSendReplySafety,
  evaluateCommentFilter,
  evaluateLiveDataAlerts,
  exportFaqsToCsv,
  exportTopicsToCsv,
  exportTopicsToMarkdown,
  extractProfileFromConfig,
  extractUserContext,
  formatDateKey,
  formatProductAsTemplateText,
  generateId,
  generateSessionId,
  getBuyerTagMeta,
  getWarmupGroups,
  hasHighIntentTag,
  hasSimilarWarmup,
  KNOWN_BUYER_TAG_LABELS,
  KNOWLEDGE_DOC_TEMPLATES,
  LLM_PRESETS,
  MAX_IDLE_WARMUP_SECONDS,
  matchFaqs,
  normalizeLiveAutomationConfig,
  normalizeLiveAutomationLocalRuntime,
  normalizeStateBundle,
  parseFaqText,
  parseProductLinkTemplates,
  parseWarmupText,
  pickWarmupSuggestions,
  PROMPT_STYLE_PRESETS,
  PROMPT_VARIABLES,
  sanitizeBuyerJourneyVersionsForStore,
  suggestNextLinkNo,
  summarizeLlmMetrics,
  summarizePauseSamples,
  summarizeTopics,
  STORE_LIBRARY_SECTIONS,
  wrapAiRepliesAsBuyerJourney,
  type AssistantStateBundle,
  type AudioExplainingProductMeta,
  type AutoAiQueueStatus,
  type AutoCommentGroup,
  type AutoDraftMode,
  type AutoExplainUiSnapshot,
  type AutoSendGuardMode,
  type BlockMatchMode,
  type BlockRule,
  type BuyerJourneyStep,
  type BuyerJourneyVersion,
  type CloudClientStatus,
  type CommentFilterVerdict,
  type CommentItem,
  type ConfigBundleImportMode,
  type ConfigBundleSectionKey,
  type ExplainingDetectionResult,
  type ExtensionUpdateInfo,
  type FillResult,
  type KnowledgeDocItem,
  type LiveAggregatedScreenData,
  type LiveAutoCommand,
  type LiveAutoUiSnapshot,
  type LiveAutomationConfig,
  type LiveAutomationLocalRuntime,
  type LiveConsoleMetricsSnapshot,
  type LiveConsoleProductItem,
  type LiveDataAlertConfig,
  type LiveDataAlertItem,
  type LiveDataPanelDefaults,
  type LlmCacheTestResult,
  type LlmDraftResult,
  type LlmLogEntry,
  type LlmTestResult,
  type OperatorActionEvent,
  type ProductItem,
  type PromptVariableKey,
  type ReasoningEffort,
  type RemoteNoticePayload,
  type RoomStatus,
  type StoreLibrarySectionKey,
  type StreamKeepaliveStatus,
  type ThinkingParamStyle,
  type TopicRecord,
  type WarmupTopicItem,
  type WorkspaceRoleMode,
} from '@douyin-assistant/shared';
import { isSupportedExtensionUrl } from '../domain.js';
import {
  createDefaultRecordingState,
  type AudioRecordingStartParams,
  type ExtensionAudioRecordingState,
  type OffscreenAudioChunkPayload,
} from '../background/audio-recording-controller.js';
import { AudioRecorderCard } from './AudioRecorderCard.js';
import {
  acquireSidePanelAudioStream,
  releaseAcquiredSidePanelStream,
  SidePanelAudioCapture,
} from './sidepanel-audio-capture.js';
import { AutoExplainPanel } from './AutoExplainPanel.js';
import {
  LiveConsoleTopStrip,
  type LiveAutoModuleKey,
  type LiveConsoleTabKey,
} from './LiveConsoleTopStrip.js';
import { LiveDataPanel, type LiveDataPanelDeepPatch } from './LiveDataPanel.js';
import {
  LiveAutomationPanel,
  type LiveAutomationDeepPatch,
} from './LiveAutomationPanel.js';
import { SidePanelErrorBoundary } from './SidePanelErrorBoundary.js';
import {
  buildStepStatusesFromSent,
  findNextUnsentStepIdx,
  normalizeWarmupKey,
  pickBestVersionAndProgress,
  shouldDeferAutoLinkSwitch,
} from './journey-progress.js';
import './sidepanel.css';

type PageKey = 'workspace' | 'data' | 'automation' | 'topics' | 'settings';

const LIVE_AUTOMATION_RUNTIME_KEY = 'jjzl_live_automation_runtime_v1';

function sendMessage<T>(type: string, payload?: unknown): Promise<T> {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type, payload }, (response) => {
      resolve(response as T);
    });
  });
}

function sendRuntimeEvent(type: string, payload?: unknown): void {
  try {
    const maybePromise = chrome.runtime.sendMessage({ type, payload });
    if (maybePromise && typeof (maybePromise as Promise<unknown>).catch === 'function') {
      void (maybePromise as Promise<unknown>).catch(() => {});
    }
  } catch {
    // ignore if service worker temporarily inactive
  }
}

function getAudioExplainingProductKey(p?: AudioExplainingProductMeta): string {
  return p ? `${p.linkNo || ''}|${p.linkIndex ?? 0}|${p.productId || ''}|${p.title || ''}` : '';
}

function downloadBlob(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function formatClock(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function extractLinkNumber(text: string): string {
  const s = String(text || '').trim();
  const m = s.match(/(?:^|[^\d])(\d+)\s*号/);
  if (m) return m[1];
  return /^\d+$/.test(s) ? s : '';
}

function pruneRecordMap<T>(
  prev: Record<string, T>,
  keepIds: ReadonlySet<string>,
  maxEntries = 400,
  triggerThreshold = 450,
): Record<string, T> {
  const keys = Object.keys(prev);
  if (keys.length <= triggerThreshold) return prev;
  const next: Record<string, T> = {};
  let count = 0;
  for (const k of keys) {
    if (keepIds.has(k)) {
      next[k] = prev[k];
      count += 1;
    }
  }
  for (let i = keys.length - 1; i >= 0 && count < maxEntries; i -= 1) {
    const k = keys[i];
    if (k in next) continue;
    next[k] = prev[k];
    count += 1;
  }
  return next;
}

function SidePanelApp() {
  const [page, setPage] = useState<PageKey>('workspace');
  const [state, setState] = useState<AssistantStateBundle>(createDefaultStateBundle);
  const [roomStatus, setRoomStatus] = useState<RoomStatus>({
    connected: false,
    roomId: '',
    roomTitle: '等待连接抖音直播间',
    url: '',
    lastUpdated: 0,
  });
  const [keepaliveStatus, setKeepaliveStatus] = useState<StreamKeepaliveStatus | null>(null);
  const [bridgeConnected, setBridgeConnected] = useState(false);
  const [comments, setComments] = useState<CommentItem[]>([]);
  const [topicRecords, setTopicRecords] = useState<TopicRecord[]>([]);
  const [llmLogs, setLlmLogs] = useState<LlmLogEntry[]>([]);

  const [composerText, setComposerText] = useState('');
  const [activeCommentId, setActiveCommentId] = useState<string | undefined>(undefined);
  const [draftsByComment, setDraftsByComment] = useState<Record<string, string[]>>({});
  const [draftIndexByComment, setDraftIndexByComment] = useState<Record<string, number>>({});
  const [autoAiQueue, setAutoAiQueue] = useState<AutoAiQueueStatus | null>(null);
  const [filledReplies, setFilledReplies] = useState<Record<string, string>>({});
  const [loadingCommentId, setLoadingCommentId] = useState<string | null>(null);
  const [showBlocked, setShowBlocked] = useState(false);

  const [lastInteractionAt, setLastInteractionAt] = useState(() => Date.now());
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [recentWarmups, setRecentWarmups] = useState<string[]>([]);
  const [warmupList, setWarmupList] = useState<WarmupTopicItem[]>([]);
  const [journeySteps, setJourneySteps] = useState<BuyerJourneyStep[]>([]);
  const [journeyVersions, setJourneyVersions] = useState<BuyerJourneyVersion[]>([]);
  const [activeVersionIdx, setActiveVersionIdx] = useState(0);
  const [editingStepIdx, setEditingStepIdx] = useState<number | null>(null);
  const [editingStepText, setEditingStepText] = useState('');
  const [journeyStepIdx, setJourneyStepIdx] = useState(0);
  const [journeyRound, setJourneyRound] = useState(1);
  const [journeyStatuses, setJourneyStatuses] = useState<
    Record<
      number,
      { status: 'pending' | 'prefilling' | 'prefilled' | 'sending' | 'sent' | 'failed'; note?: string }
    >
  >({});
  const [journeyAutoRunning, setJourneyAutoRunning] = useState(false);
  const [journeyIntervalSec, setJourneyIntervalSec] = useState(15);
  const [loadingWarmup, setLoadingWarmup] = useState(false);
  const [showInPageDrawer, setShowInPageDrawer] = useState(false);
  const [explainingDetection, setExplainingDetection] = useState<ExplainingDetectionResult | null>(null);
  const [followExplainingLink, setFollowExplainingLink] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('jjzl_follow_explaining_link_v1') !== '0';
    } catch {
      return true;
    }
  });
  const [scanningCart, setScanningCart] = useState(false);
  const [usingLocalRegen, setUsingLocalRegen] = useState(false);
  const [pendingExplainingSwitch, setPendingExplainingSwitch] = useState<{
    linkNo: string;
    title: string;
  } | null>(null);
  const prevExplainingSigRef = useRef<string>('');
  const explainingHydratedRef = useRef(false);
  const lastAlertAtRef = useRef(0);
  const journeySigRef = useRef('');
  const journeyAutoRunningRef = useRef(false);
  const journeyTimerRef = useRef<number | null>(null);
  const journeyStepsRef = useRef<BuyerJourneyStep[]>([]);
  const journeyStepIdxRef = useRef(0);
  const journeyStatusesRef = useRef<
    Record<
      number,
      { status: 'pending' | 'prefilling' | 'prefilled' | 'sending' | 'sent' | 'failed'; note?: string }
    >
  >({});
  const editingStepIdxRef = useRef<number | null>(null);
  const sentWarmupNormsRef = useRef<Set<string>>(new Set());
  const versionsByLinkKeyRef = useRef<
    Map<string, { versions: BuyerJourneyVersion[]; activeIdx: number }>
  >(new Map());
  const activeJourneyLinkKeyRef = useRef<string>('');
  const activeJourneyCacheKeyRef = useRef<string>('');
  const lastStoreContentSigRef = useRef<string>('');
  const autoSendFlagRef = useRef(false);
  const journeyIntervalRef = useRef(15);
  const stateRef = useRef(state);
  const commentsRef = useRef(comments);
  commentsRef.current = comments;
  const llmDraftRevRef = useRef(0);
  const savedLlmDraftRevRef = useRef(0);
  const pendingSaveLlmDraftRevRef = useRef<number | null>(null);
  const latestAuthoritativeStateRef = useRef<AssistantStateBundle | null>(null);
  const prevPageRef = useRef<PageKey>(page);
  const cloudDraftDirtyRef = useRef(false);
  const configSaveChainRef = useRef<Promise<void>>(Promise.resolve());
  const configSaveSeqRef = useRef(0);
  const configSaveInFlightRef = useRef(0);

  const isLlmDraftDirty = () => llmDraftRevRef.current !== savedLlmDraftRevRef.current;
  const clearLlmDraftDirty = () => {
    savedLlmDraftRevRef.current = llmDraftRevRef.current;
    pendingSaveLlmDraftRevRef.current = null;
  };

  const getActiveCommentIdSet = () => new Set(commentsRef.current.map((c) => c.id));

  const addSentWarmupNorm = (norm: string) => {
    if (!norm) return;
    const set = sentWarmupNormsRef.current;
    if (set.has(norm)) set.delete(norm);
    set.add(norm);
    while (set.size > 500) {
      const oldest = set.values().next().value;
      if (oldest === undefined) break;
      set.delete(oldest);
    }
  };

  const setCachedVersionsForLinkKey = (
    key: string,
    entry: { versions: BuyerJourneyVersion[]; activeIdx: number },
  ) => {
    if (!key) return;
    const map = versionsByLinkKeyRef.current;
    if (map.has(key)) map.delete(key);
    map.set(key, entry);
    while (map.size > 30) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  };

  const mergeIncomingStateWithDraft = (
    incoming: AssistantStateBundle,
    current: AssistantStateBundle,
  ): AssistantStateBundle => {
    if (!isLlmDraftDirty()) return incoming;
    return {
      ...incoming,
      llmConfig: {
        ...current.llmConfig,
        autoSendAiReply: incoming.llmConfig.autoSendAiReply,
        autoSendGuardMode: incoming.llmConfig.autoSendGuardMode,
        aiMemories: incoming.llmConfig.aiMemories,
      },
      llmProfiles: current.llmProfiles,
      activeLlmProfileId: current.activeLlmProfileId,
    };
  };
  const productHistoryRef = useRef<
    Map<string, Array<{ ts: number; orders: number; gmv: number }>>
  >(new Map());
  const productHistoryRoomRef = useRef<string>('');
  journeyStatusesRef.current = journeyStatuses;
  editingStepIdxRef.current = editingStepIdx;

  // Warmup add & edit
  const [newWarmupCat, setNewWarmupCat] = useState('暖场引导');
  const [newWarmupText, setNewWarmupText] = useState('');
  const [editingWarmup, setEditingWarmup] = useState<WarmupTopicItem | null>(null);

  // Knowledge Docs & Products quick editor
  const [docCat, setDocCat] = useState('品牌工艺');
  const [docTitle, setDocTitle] = useState('');
  const [docTags, setDocTags] = useState('');
  const [docContent, setDocContent] = useState('');
  const [editingDoc, setEditingDoc] = useState<{
    id: string;
    category: string;
    title: string;
    tagsStr: string;
    content: string;
  } | null>(null);
  const [editingProd, setEditingProd] = useState<ProductItem | null>(null);

  // Block rules
  const [newBlockPat, setNewBlockPat] = useState('');
  const [newBlockMode, setNewBlockMode] = useState<BlockMatchMode>('core');

  // Cloud login & KPI & bundle transfer
  const [cloudStatus, setCloudStatus] = useState<CloudClientStatus | null>(null);
  const [cloudUrlIn, setCloudUrlIn] = useState('http://127.0.0.1:3900');
  const [cloudUserIn, setCloudUserIn] = useState('');
  const [cloudPwdIn, setCloudPwdIn] = useState('');
  const [cloudBusy, setCloudBusy] = useState(false);
  const [remoteAlert, setRemoteAlert] = useState<RemoteNoticePayload | null>(null);
  const [kpiEvents, setKpiEvents] = useState<OperatorActionEvent[]>([]);
  const [bundleRawIn, setBundleRawIn] = useState('');
  const [bundleModeIn, setBundleModeIn] = useState<ConfigBundleImportMode>('merge');
  const [bundleIncludeKeys, setBundleIncludeKeys] = useState(false);

  const [importText, setImportText] = useState('');
  const [copySourceStoreId, setCopySourceStoreId] = useState('');
  const [copySections, setCopySections] = useState<StoreLibrarySectionKey[]>(
    STORE_LIBRARY_SECTIONS.map((item) => item.key),
  );
  const [copyMode, setCopyMode] = useState<'append' | 'replace'>('append');
  const [copyBusy, setCopyBusy] = useState(false);
  const [testResult, setTestResult] = useState<LlmTestResult | null>(null);
  const [testingLlm, setTestingLlm] = useState(false);
  const [cacheTestLoading, setCacheTestLoading] = useState(false);
  const [cacheTestResult, setCacheTestResult] = useState<LlmCacheTestResult | null>(null);
  const [toast, setToast] = useState<{ msg: string; err: boolean } | null>(null);
  const [tabAccess, setTabAccess] = useState<'checking' | 'allowed' | 'blocked'>('checking');
  const [modeGateOpen, setModeGateOpen] = useState(true);
  const [initLoaded, setInitLoaded] = useState(false);
  const [extensionUpdate, setExtensionUpdate] = useState<ExtensionUpdateInfo | null>(null);
  const [dismissedUpdateKey, setDismissedUpdateKey] = useState('');
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [liveProducts, setLiveProducts] = useState<LiveConsoleProductItem[]>([]);
  const [liveMetrics, setLiveMetrics] = useState<LiveConsoleMetricsSnapshot | null>(null);
  const [liveAggregatedData, setLiveAggregatedData] = useState<LiveAggregatedScreenData | null>(
    null,
  );
  const [liveDataRefreshing, setLiveDataRefreshing] = useState(false);
  const [topMenuExpanded, setTopMenuExpanded] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('jjzl_sp_top_menu_expanded_v1') === '1';
    } catch {
      return false;
    }
  });
  const toggleTopMenuExpanded = useCallback(() => {
    setTopMenuExpanded((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('jjzl_sp_top_menu_expanded_v1', next ? '1' : '0');
      } catch {
        // ignore storage failures
      }
      return next;
    });
  }, []);
  const [liveAutoSnap, setLiveAutoSnap] = useState<LiveAutoUiSnapshot | null>(null);
  const [localAutoRuntimeMap, setLocalAutoRuntimeMap] = useState<
    Record<string, LiveAutomationLocalRuntime>
  >({});
  const [localRuntimeLoaded, setLocalRuntimeLoaded] = useState(false);
  const consoleAutoLandedRef = useRef(false);
  const lastConsoleTabRef = useRef<LiveConsoleTabKey>('workspace');
  const localRuntimeWriteChainRef = useRef<Promise<void>>(Promise.resolve());
  const [autoExplainSnap, setAutoExplainSnap] = useState<AutoExplainUiSnapshot | null>(null);
  const [audioRecState, setAudioRecState] = useState<ExtensionAudioRecordingState>(() =>
    createDefaultRecordingState(),
  );
  const audioRecStateRef = useRef(audioRecState);
  audioRecStateRef.current = audioRecState;
  const sidePanelCaptureRef = useRef<SidePanelAudioCapture | null>(null);
  const sidePanelDisposedRef = useRef(false);
  const sidePanelPickSeqRef = useRef(0);
  const [sidePanelCaptureActive, setSidePanelCaptureActive] = useState(false);
  const [sidePanelCanToggleMute, setSidePanelCanToggleMute] = useState(true);
  const lastAudioExplainingKeyRef = useRef<string>('');
  const prevAudioExplainingRef = useRef<AudioExplainingProductMeta | undefined>(undefined);
  const explainingTrackingReadyRef = useRef(false);
  const prevAudioPhaseRef = useRef(audioRecState.phase);
  const [consoleSubTab, setConsoleSubTab] = useState<'comments' | 'products'>('comments');
  const [replyToCommentEnabled, setReplyToCommentEnabled] = useState(true);
  const [autoKeepLatestEnabled, setAutoKeepLatestEnabled] = useState(true);
  const [selectedTagFilter, setSelectedTagFilter] = useState('ALL');
  const [productSearchQuery, setProductSearchQuery] = useState('');
  const [consoleDetailsOpen, setConsoleDetailsOpen] = useState(false);
  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false);
  const [expandedFaqIds, setExpandedFaqIds] = useState<Record<string, boolean>>({});
  const [openMoreMenuId, setOpenMoreMenuId] = useState<string | null>(null);
  const [memoryEditState, setMemoryEditState] = useState<{
    commentId: string;
    question: string;
    wrongAnswer?: string;
    preferredAnswer: string;
  } | null>(null);
  const [savingMemory, setSavingMemory] = useState(false);
  const [editedAiOrigin, setEditedAiOrigin] = useState<{
    commentId: string;
    question: string;
    originalReply: string;
  } | null>(null);
  const [learnSuggestion, setLearnSuggestion] = useState<{
    question: string;
    wrongAnswer: string;
    preferredAnswer: string;
  } | null>(null);
  const [backfillBusy, setBackfillBusy] = useState(false);
  const [autoSendConfirmOpen, setAutoSendConfirmOpen] = useState(false);
  const [autoSendConfirmAck, setAutoSendConfirmAck] = useState(false);
  const [autoSendConfirmGuardMode, setAutoSendConfirmGuardMode] =
    useState<AutoSendGuardMode>('faq_and_safe');
  const [pinHighIntent, setPinHighIntent] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('jjzl_pin_high_intent') !== '0';
    } catch {
      return true;
    }
  });
  const [highIntentSound, setHighIntentSound] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('jjzl_high_intent_sound') !== '0';
    } catch {
      return true;
    }
  });
  const highIntentSoundRef = useRef(highIntentSound);
  highIntentSoundRef.current = highIntentSound;
  const lastChimeAtRef = useRef(0);

  const playHighIntentChime = (force = false) => {
    if (!force && !highIntentSoundRef.current) return;
    const now = Date.now();
    if (!force && now - lastChimeAtRef.current < 8_000) return;
    if (force && now - lastChimeAtRef.current < 2_500) return;
    lastChimeAtRef.current = now;
    try {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;
      const ctx = new AudioCtor();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(1174, ctx.currentTime + 0.14);
      gain.gain.setValueAtTime(0.001, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.06, ctx.currentTime + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.24);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.25);
      window.setTimeout(() => void ctx.close().catch(() => {}), 350);
    } catch {
      // autoplay restriction
    }
  };

  const explainingLinkNo = useMemo(() => {
    if (explainingDetection?.linkNo?.trim()) return explainingDetection.linkNo.trim();
    if (explainingDetection?.linkIndex && explainingDetection.linkIndex > 0) {
      return `${explainingDetection.linkIndex}号链接`;
    }
    const prod = liveProducts.find((p) => p.isExplaining);
    if (prod?.linkNo?.trim()) return prod.linkNo.trim();
    if (prod && prod.linkIndex > 0) return `${prod.linkIndex}号链接`;
    return String(liveMetrics?.explainingLinkNo || '').trim();
  }, [explainingDetection, liveProducts, liveMetrics]);

  const explainingTitle = useMemo(
    () =>
      explainingDetection?.title?.trim() ||
      liveProducts.find((p) => p.isExplaining)?.title?.trim() ||
      '',
    [explainingDetection, liveProducts],
  );

  const explainingPriceYuan = useMemo(
    () =>
      explainingDetection?.priceYuan ??
      liveProducts.find((p) => p.isExplaining)?.minPriceYuan,
    [explainingDetection, liveProducts],
  );

  const explainingSourceLabel = useMemo(
    () =>
      explainingDetection?.sourceLabel ||
      (liveProducts.some((p) => p.isExplaining) ? '中控台' : ''),
    [explainingDetection, liveProducts],
  );

  const notify = useCallback((msg: string, err = false) => setToast({ msg, err }), []);

  // Reset unsaved LLM draft when leaving settings page so inspecting a profile chip never poisons later syncs.
  useEffect(() => {
    const prevPage = prevPageRef.current;
    prevPageRef.current = page;
    if (
      prevPage === 'settings' &&
      page !== 'settings' &&
      isLlmDraftDirty() &&
      pendingSaveLlmDraftRevRef.current !== llmDraftRevRef.current
    ) {
      clearLlmDraftDirty();
      const auth = latestAuthoritativeStateRef.current;
      if (auth && configSaveInFlightRef.current === 0) {
        setState((prev) => {
          const synced: AssistantStateBundle = {
            ...prev,
            llmConfig: auth.llmConfig,
            llmProfiles: auth.llmProfiles,
            activeLlmProfileId: auth.activeLlmProfileId,
          };
          stateRef.current = synced;
          return synced;
        });
      }
    }
  }, [page]);

  // Sync mute state into root-owned SidePanelAudioCapture
  useEffect(() => {
    sidePanelCaptureRef.current?.setMuted(audioRecState.mutedMonitor);
  }, [audioRecState.mutedMonitor]);

  // Tear down local sidepanel capture if SW stops recording (e.g. quota_exhausted or permission_revoked)
  useEffect(() => {
    const prevPhase = prevAudioPhaseRef.current;
    prevAudioPhaseRef.current = audioRecState.phase;
    if (
      prevPhase !== 'idle' &&
      audioRecState.phase === 'idle' &&
      sidePanelCaptureRef.current?.isActive()
    ) {
      sidePanelCaptureRef.current.stop(false);
      setSidePanelCaptureActive(false);
      setSidePanelCanToggleMute(true);
      explainingTrackingReadyRef.current = false;
      lastAudioExplainingKeyRef.current = '';
      prevAudioExplainingRef.current = undefined;
    }
  }, [audioRecState.phase]);

  // Flush chunk on explaining product switch when capturing directly in sidepanel (root-owned so tab switches stay alive)
  useEffect(() => {
    if (
      audioRecState.phase !== 'recording' ||
      audioRecState.captureHost !== 'sidepanel' ||
      !sidePanelCaptureRef.current?.isActive()
    ) {
      explainingTrackingReadyRef.current = false;
      lastAudioExplainingKeyRef.current = '';
      prevAudioExplainingRef.current = undefined;
      return;
    }
    const p = audioRecState.explainingProduct;
    const key = getAudioExplainingProductKey(p);
    if (!explainingTrackingReadyRef.current) {
      lastAudioExplainingKeyRef.current = key;
      prevAudioExplainingRef.current = p;
      explainingTrackingReadyRef.current = true;
      return;
    }
    if (lastAudioExplainingKeyRef.current !== key) {
      const prevExplaining = prevAudioExplainingRef.current;
      lastAudioExplainingKeyRef.current = key;
      prevAudioExplainingRef.current = p;
      const chunk = sidePanelCaptureRef.current.flushProductSwitch();
      if (chunk) {
        sendRuntimeEvent('OFFSCREEN_AUDIO_CHUNK', {
          ...chunk,
          ...(prevExplaining ? { explainingProduct: prevExplaining } : {}),
        });
      }
    }
  }, [
    audioRecState.phase,
    audioRecState.captureHost,
    audioRecState.mode,
    audioRecState.explainingProduct,
    sidePanelCaptureActive,
  ]);

  // Flush & release root-owned SidePanelAudioCapture ONLY when the entire sidepanel page hides or unmounts
  useEffect(() => {
    sidePanelDisposedRef.current = false;
    const handlePageHide = () => {
      sidePanelPickSeqRef.current += 1;
      if (sidePanelCaptureRef.current?.isActive()) {
        const flushed = sidePanelCaptureRef.current.stop(true);
        setSidePanelCaptureActive(false);
        setSidePanelCanToggleMute(true);
        explainingTrackingReadyRef.current = false;
        sendRuntimeEvent('AUDIO_RECORDING_STOP', {
          reason: 'track_ended',
          flushedChunk: flushed,
        });
      }
    };
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      sidePanelDisposedRef.current = true;
      sidePanelPickSeqRef.current += 1;
      window.removeEventListener('pagehide', handlePageHide);
      if (sidePanelCaptureRef.current?.isActive()) {
        const flushed = sidePanelCaptureRef.current.stop(true);
        sendRuntimeEvent('AUDIO_RECORDING_STOP', {
          reason: 'track_ended',
          flushedChunk: flushed,
        });
      }
    };
  }, []);

  const handleStartAudioRecording = useCallback(
    async (params: AudioRecordingStartParams) => {
      const res = await sendMessage<{
        ok: boolean;
        error?: string;
        needsDesktopPicker?: boolean;
        state?: ExtensionAudioRecordingState;
      }>('AUDIO_RECORDING_START', params);
      if (res?.state) setAudioRecState(res.state);
      if (!res?.ok && res?.error && !res?.needsDesktopPicker) notify(res.error, true);
      return {
        ok: Boolean(res?.ok),
        error: res?.error,
        needsDesktopPicker: res?.needsDesktopPicker,
        quotaSummary: res?.state?.quotaSummary,
        maxDurationSec: res?.state?.maxDurationSec,
      };
    },
    [notify],
  );

  const startSidePanelCapture = useCallback(
    (
      params: AudioRecordingStartParams,
      selectedMaxDurationMin?: number,
    ): Promise<{ ok: boolean; error?: string }> => {
      const pickSeq = ++sidePanelPickSeqRef.current;
      const mutedMonitor = Boolean(params.mutedMonitor);
      // Must call getDisplayMedia / chooseDesktopMedia synchronously inside the click gesture.
      return acquireSidePanelAudioStream(mutedMonitor).then(async (acquireRes) => {
        if (sidePanelDisposedRef.current || pickSeq !== sidePanelPickSeqRef.current) {
          if (acquireRes.acquired) {
            releaseAcquiredSidePanelStream(acquireRes.acquired);
          }
          return { ok: false, error: '录制已取消' };
        }
        if (!acquireRes.ok || !acquireRes.acquired) {
          const msg = acquireRes.error || '未完成标签页选择';
          notify(msg, true);
          return { ok: false, error: msg };
        }

        const acquired = acquireRes.acquired;
        let startRes: {
          ok: boolean;
          error?: string;
          state?: ExtensionAudioRecordingState;
        };
        try {
          startRes = await sendMessage<typeof startRes>('AUDIO_RECORDING_START', {
            ...params,
            captureHost: 'sidepanel',
          });
        } catch (err) {
          releaseAcquiredSidePanelStream(acquired);
          const msg = err instanceof Error ? err.message : '启动录音会话失败，请重试';
          notify(msg, true);
          return { ok: false, error: msg };
        }

        if (sidePanelDisposedRef.current || pickSeq !== sidePanelPickSeqRef.current) {
          releaseAcquiredSidePanelStream(acquired);
          if (startRes?.ok) {
            sendRuntimeEvent('AUDIO_RECORDING_STOP', {
              reason: 'track_ended',
              flushedChunk: null,
            });
          }
          return { ok: false, error: '录制已取消' };
        }

        if (startRes?.state) {
          setAudioRecState(startRes.state);
        }

        if (!startRes?.ok) {
          releaseAcquiredSidePanelStream(acquired);
          const msg = startRes?.error || '启动录音会话失败';
          if (startRes?.error) notify(startRes.error, true);
          return { ok: false, error: msg };
        }

        if (!sidePanelCaptureRef.current) {
          sidePanelCaptureRef.current = new SidePanelAudioCapture();
        }
        const effectiveQuota =
          startRes.state?.quotaSummary ?? audioRecStateRef.current.quotaSummary;
        const effectiveMaxDurationSec =
          startRes.state?.maxDurationSec ??
          (selectedMaxDurationMin !== undefined
            ? selectedMaxDurationMin * 60
            : Math.max(60, (effectiveQuota?.maxSessionDurationMin ?? 180) * 60));

        const captureRes = await sidePanelCaptureRef.current.start(
          acquired,
          {
            autoStopSilenceSec: Math.max(60, (effectiveQuota?.autoStopSilenceMin ?? 10) * 60),
            maxSessionDurationSec: effectiveMaxDurationSec,
          },
          {
            onChunk: (chunk) => sendRuntimeEvent('OFFSCREEN_AUDIO_CHUNK', chunk),
            onLevel: (level) => sendRuntimeEvent('OFFSCREEN_AUDIO_LEVEL', level),
            onAutoStop: (reason, flushedChunk) => {
              setSidePanelCaptureActive(false);
              setSidePanelCanToggleMute(true);
              explainingTrackingReadyRef.current = false;
              lastAudioExplainingKeyRef.current = '';
              prevAudioExplainingRef.current = undefined;
              sendRuntimeEvent('OFFSCREEN_AUTO_STOP', { reason, flushedChunk });
            },
          },
        );

        if (sidePanelDisposedRef.current || pickSeq !== sidePanelPickSeqRef.current) {
          if (sidePanelCaptureRef.current?.isActive()) {
            sidePanelCaptureRef.current.stop(false);
          }
          setSidePanelCaptureActive(false);
          setSidePanelCanToggleMute(true);
          explainingTrackingReadyRef.current = false;
          sendRuntimeEvent('AUDIO_RECORDING_STOP', {
            reason: 'track_ended',
            flushedChunk: null,
          });
          return { ok: false, error: '录制已取消' };
        }

        if (!captureRes.ok) {
          setSidePanelCaptureActive(false);
          setSidePanelCanToggleMute(true);
          explainingTrackingReadyRef.current = false;
          const msg = captureRes.error || '启动侧边栏音频处理失败';
          notify(msg, true);
          const stopRes = await sendMessage<{
            ok: boolean;
            state?: ExtensionAudioRecordingState;
          }>('AUDIO_RECORDING_STOP', { reason: 'manual', flushedChunk: null });
          if (stopRes?.state) setAudioRecState(stopRes.state);
          return { ok: false, error: msg };
        }

        // Initialize explaining product refs immediately after capture start so the very first switch flushes Product A accurately.
        const initialExplaining = startRes.state?.explainingProduct;
        lastAudioExplainingKeyRef.current = getAudioExplainingProductKey(initialExplaining);
        prevAudioExplainingRef.current = initialExplaining;
        explainingTrackingReadyRef.current = true;

        setSidePanelCaptureActive(true);
        setSidePanelCanToggleMute(captureRes.canToggleMute ?? true);
        return { ok: true };
      });
    },
    [notify],
  );

  const stopSidePanelCapture = useCallback(async () => {
    sidePanelPickSeqRef.current += 1;
    let flushedChunk: OffscreenAudioChunkPayload | null = null;
    if (sidePanelCaptureRef.current?.isActive()) {
      flushedChunk = sidePanelCaptureRef.current.stop(true);
    }
    setSidePanelCaptureActive(false);
    setSidePanelCanToggleMute(true);
    explainingTrackingReadyRef.current = false;
    lastAudioExplainingKeyRef.current = '';
    prevAudioExplainingRef.current = undefined;
    const res = await sendMessage<{
      ok: boolean;
      state?: ExtensionAudioRecordingState;
    }>('AUDIO_RECORDING_STOP', {
      reason: 'manual',
      ...(flushedChunk ? { flushedChunk } : {}),
    });
    if (res?.state) setAudioRecState(res.state);
  }, []);

  const toggleSidePanelMute = useCallback(async (muted: boolean) => {
    if (sidePanelCaptureRef.current?.isActive() && sidePanelCaptureRef.current.canToggleMute()) {
      sidePanelCaptureRef.current.setMuted(muted);
    }
    const res = await sendMessage<{
      ok: boolean;
      state?: ExtensionAudioRecordingState;
    }>('AUDIO_RECORDING_SET_MUTE', { muted });
    if (res?.state) setAudioRecState(res.state);
  }, []);

  const handleRefreshAudioQuota = useCallback(async () => {
    const res = await sendMessage<{
      ok: boolean;
      quotaSummary?: ExtensionAudioRecordingState['quotaSummary'];
    }>('AUDIO_RECORDING_QUOTA_SUMMARY');
    if (res?.ok && res.quotaSummary) {
      setAudioRecState((prev) => ({ ...prev, quotaSummary: res.quotaSummary }));
    }
  }, []);

  const handleScanYellowCart = async () => {
    if (scanningCart) return;
    setScanningCart(true);
    try {
      const res = await sendMessage<{
        ok: boolean;
        count?: number;
        explaining?: ExplainingDetectionResult | null;
        error?: string;
      }>('SCAN_DOUYIN_YELLOW_CART');
      if (res?.ok) {
        if (res.explaining) setExplainingDetection(res.explaining);
        notify(
          `已同步小黄车 ${res.count || 0} 款商品${res.explaining?.linkNo ? `，当前讲解：${res.explaining.linkNo}` : ''}`,
        );
      } else {
        notify(
          res?.error || '未检测到抖音直播间小黄车，请确认当前已打开 live.douyin.com 直播页',
          true,
        );
      }
    } finally {
      setScanningCart(false);
    }
  };

  const handleCloudOverwriteCalibration = async () => {
    setCloudBusy(true);
    try {
      const res = await runSerializedStateAction(
        () =>
          sendMessage<{
            ok: boolean;
            status?: CloudClientStatus;
            state?: AssistantStateBundle;
            error?: string;
          }>('CLOUD_SYNC_NOW', { forceOverwrite: true }),
        { replaceAuthoritative: true },
      );
      if (res?.ok) {
        if (res.status) setCloudStatus(res.status);
        if (res.state) {
          setWarmupList(
            pickWarmupSuggestions(
              res.state.warmups,
              res.state.faqs,
              [],
              3,
              res.state.idleWarmupConfig.activeWarmupGroup,
              explainingLinkNo,
            ),
          );
          notify(`已按云端最新数据覆盖校准（当前暖场 ${res.state.warmups.length} 条）`);
        } else {
          notify('已按云端最新数据覆盖校准');
        }
      } else {
        notify(res?.error || '覆盖校准失败', true);
      }
    } finally {
      setCloudBusy(false);
    }
  };

  useEffect(() => {
    document.title = APP_FULL_TITLE;
    try {
      void chrome.storage.local.get('jjzl_show_in_page_drawer_v1').then((res) => {
        setShowInPageDrawer(Boolean(res?.jjzl_show_in_page_drawer_v1));
      });
      void chrome.storage.local
        .get(LIVE_AUTOMATION_RUNTIME_KEY)
        .then((res) => {
          const rawMap = res?.[LIVE_AUTOMATION_RUNTIME_KEY];
          if (rawMap && typeof rawMap === 'object') {
            const normalizedMap: Record<string, LiveAutomationLocalRuntime> = {};
            for (const [k, v] of Object.entries(rawMap as Record<string, unknown>)) {
              normalizedMap[k] = normalizeLiveAutomationLocalRuntime(
                (v as Partial<LiveAutomationLocalRuntime> | undefined) ?? null,
              );
            }
            setLocalAutoRuntimeMap(normalizedMap);
          }
        })
        .catch(() => undefined)
        .finally(() => {
          setLocalRuntimeLoaded(true);
        });
    } catch {
      setLocalRuntimeLoaded(true);
    }

    const onStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ) => {
      if (area !== 'local') return;
      if (changes[LIVE_AUTOMATION_RUNTIME_KEY]) {
        const nextRaw = changes[LIVE_AUTOMATION_RUNTIME_KEY].newValue;
        if (nextRaw && typeof nextRaw === 'object') {
          const normalizedMap: Record<string, LiveAutomationLocalRuntime> = {};
          for (const [k, v] of Object.entries(nextRaw as Record<string, unknown>)) {
            normalizedMap[k] = normalizeLiveAutomationLocalRuntime(
              (v as Partial<LiveAutomationLocalRuntime> | undefined) ?? null,
            );
          }
          setLocalAutoRuntimeMap(normalizedMap);
        }
      }
      if (
        changes.assistantState?.newValue &&
        typeof changes.assistantState.newValue === 'object' &&
        configSaveInFlightRef.current === 0
      ) {
        const incoming = normalizeStateBundle(
          changes.assistantState.newValue as Partial<AssistantStateBundle>,
        );
        latestAuthoritativeStateRef.current = incoming;
        if (incoming.activeStoreId !== stateRef.current.activeStoreId) {
          clearLlmDraftDirty();
        }
        const next = mergeIncomingStateWithDraft(incoming, stateRef.current);
        if (JSON.stringify(next) !== JSON.stringify(stateRef.current)) {
          stateRef.current = next;
          setState(next);
          setWarmupList(
            pickWarmupSuggestions(
              next.warmups,
              next.faqs,
              [],
              3,
              next.idleWarmupConfig.activeWarmupGroup,
            ),
          );
        }
      }
    };
    try {
      chrome.storage.onChanged.addListener(onStorageChanged);
    } catch {
      // ignore storage listener errors
    }
    return () => {
      try {
        chrome.storage.onChanged.removeListener(onStorageChanged);
      } catch {
        // ignore cleanup errors
      }
    };
  }, []);

  useEffect(() => {
    const checkActiveTab = async () => {
      try {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        setTabAccess(isSupportedExtensionUrl(tab?.url) ? 'allowed' : 'blocked');
      } catch {
        setTabAccess('blocked');
      }
    };
    const onActivated = () => void checkActiveTab();
    const onUpdated = (
      _tabId: number,
      changeInfo: chrome.tabs.TabChangeInfo,
    ) => {
      if (changeInfo.url || changeInfo.status === 'complete') void checkActiveTab();
    };
    void checkActiveTab();
    chrome.tabs.onActivated.addListener(onActivated);
    chrome.tabs.onUpdated.addListener(onUpdated);
    return () => {
      chrome.tabs.onActivated.removeListener(onActivated);
      chrome.tabs.onUpdated.removeListener(onUpdated);
    };
  }, []);

  useEffect(() => {
    if (!remoteAlert?.autoCloseSeconds || remoteAlert.autoCloseSeconds <= 0) return;
    const timer = window.setTimeout(() => setRemoteAlert(null), remoteAlert.autoCloseSeconds * 1000);
    return () => window.clearTimeout(timer);
  }, [remoteAlert]);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    let port: chrome.runtime.Port | null = null;
    let disposed = false;
    let reconnectTimer: number | null = null;
    let reconnectAttempt = 0;

    const loadInit = async () => {
      const init = await sendMessage<{
        state: AssistantStateBundle;
        roomStatus: RoomStatus;
        recentComments: CommentItem[];
        topicRecords: TopicRecord[];
        llmLogs: LlmLogEntry[];
        kpiEvents?: OperatorActionEvent[];
        cloudStatus?: CloudClientStatus;
        keepaliveStatus: StreamKeepaliveStatus | null;
        bridgeConnected: boolean;
        extensionUpdate?: ExtensionUpdateInfo | null;
        autoAiQueueStatus?: AutoAiQueueStatus;
        liveProducts?: LiveConsoleProductItem[];
        liveMetrics?: LiveConsoleMetricsSnapshot | null;
        liveAggregatedData?: LiveAggregatedScreenData | null;
        explainingDetection?: ExplainingDetectionResult | null;
        autoExplainSnapshot?: AutoExplainUiSnapshot | null;
        audioRecordingState?: ExtensionAudioRecordingState;
      }>('GET_INIT_DATA');
      if (disposed) return;
      if (init?.state) {
        latestAuthoritativeStateRef.current = init.state;
        if (configSaveInFlightRef.current === 0) {
          const merged = mergeIncomingStateWithDraft(init.state, stateRef.current);
          stateRef.current = merged;
          setState(merged);
          setWarmupList(
            pickWarmupSuggestions(
              merged.warmups,
              merged.faqs,
              [],
              3,
              merged.idleWarmupConfig.activeWarmupGroup,
            ),
          );
          if (!cloudDraftDirtyRef.current) {
            if (init.state.cloudConfig?.serverUrl) setCloudUrlIn(init.state.cloudConfig.serverUrl);
            if (init.state.cloudConfig?.username) setCloudUserIn(init.state.cloudConfig.username);
          }
        }
      }
      if (init?.cloudStatus) setCloudStatus(init.cloudStatus);
      if (init?.kpiEvents) setKpiEvents(init.kpiEvents);
      if (init?.roomStatus) {
        setRoomStatus(init.roomStatus);
        if (init.roomStatus.pageMode === 'live_control') setModeGateOpen(false);
      }
      if (init?.liveProducts) setLiveProducts(init.liveProducts);
      if (init?.liveMetrics) setLiveMetrics(init.liveMetrics);
      if (init?.liveAggregatedData) setLiveAggregatedData(init.liveAggregatedData);
      if (init?.explainingDetection) setExplainingDetection(init.explainingDetection);
      if (init?.autoExplainSnapshot) setAutoExplainSnap(init.autoExplainSnapshot);
      if (init?.audioRecordingState) setAudioRecState(init.audioRecordingState);
      if (init?.keepaliveStatus) setKeepaliveStatus(init.keepaliveStatus);
      if (init?.recentComments) setComments(init.recentComments);
      if (init?.topicRecords) {
        setTopicRecords(init.topicRecords);
        const restoredDrafts: Record<string, string[]> = {};
        const restoredFilled: Record<string, string> = {};
        for (const r of init.topicRecords) {
          if (r.aiDrafts?.length) restoredDrafts[r.id] = r.aiDrafts;
          if (r.filledText) restoredFilled[r.id] = r.filledText;
        }
        const activeIds = new Set((init.recentComments || []).map((c) => c.id));
        setDraftsByComment(pruneRecordMap(restoredDrafts, activeIds));
        setFilledReplies(pruneRecordMap(restoredFilled, activeIds));
      }
      if (init?.llmLogs) setLlmLogs(init.llmLogs);
      setBridgeConnected(Boolean(init?.bridgeConnected));
      if (init?.extensionUpdate) setExtensionUpdate(init.extensionUpdate);
      if (init?.autoAiQueueStatus) setAutoAiQueue(init.autoAiQueueStatus);
      setInitLoaded(true);
      if (
        init?.roomStatus?.pageMode === 'live_control' ||
        init?.state?.roleMode === 'admin' ||
        init?.state?.roleMode === 'dual'
      ) {
        void sendMessage('SYNC_CLOUD_LIVE_PRODUCTS');
        void sendMessage('BACKFILL_AUTO_AI', { limit: 6 });
      }
      void sendMessage<{ ok: boolean; info?: ExtensionUpdateInfo | null }>(
        'CHECK_EXTENSION_UPDATE',
        { force: true },
      ).then((res) => {
        if (!disposed && res?.info) setExtensionUpdate(res.info);
      });
      void sendMessage<{ ok?: boolean; data?: LiveAggregatedScreenData | null }>(
        'GET_LIVE_AGGREGATED_DATA',
        { roomId: init?.roomStatus?.roomId || '' },
      )
        .then((res) => {
          if (!disposed && res?.ok && res.data) setLiveAggregatedData(res.data);
        })
        .catch(() => undefined);
      void sendMessage<{ ok?: boolean; snapshot?: LiveAutoUiSnapshot | null }>(
        'GET_LIVE_AUTO_SNAPSHOT',
      )
        .then((res) => {
          if (!disposed && res?.ok && res.snapshot) setLiveAutoSnap(res.snapshot);
        })
        .catch(() => undefined);
    };

    void loadInit();

    const scheduleReconnect = () => {
      if (disposed) return;
      const delay = Math.min(8000, 800 * Math.pow(2, reconnectAttempt));
      reconnectAttempt += 1;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        connect(true);
      }, delay);
    };

    const connect = (isReconnect = false) => {
      if (disposed) return;
      let nextPort: chrome.runtime.Port;
      try {
        nextPort = chrome.runtime.connect({ name: 'sidepanel' });
      } catch {
        scheduleReconnect();
        return;
      }
      port = nextPort;
      const connectedAt = Date.now();
      if (isReconnect) {
        void loadInit();
      }
      nextPort.onMessage.addListener((msg: { type: string; payload?: unknown }) => {
        if (disposed) return;
        reconnectAttempt = 0;
        if (msg.type === 'STATE_CHANGED') {
          const incoming = msg.payload as AssistantStateBundle;
          latestAuthoritativeStateRef.current = incoming;
          if (configSaveInFlightRef.current > 0) return;
          if (incoming.activeStoreId !== stateRef.current.activeStoreId) {
            clearLlmDraftDirty();
          }
          const next = mergeIncomingStateWithDraft(incoming, stateRef.current);
          stateRef.current = next;
          setState(next);
          setWarmupList(
            pickWarmupSuggestions(
              next.warmups,
              next.faqs,
              [],
              3,
              next.idleWarmupConfig.activeWarmupGroup,
            ),
          );
        } else if (msg.type === 'ROOM_STATUS') {
          const rs = msg.payload as RoomStatus;
          setRoomStatus(rs);
          if (rs?.pageMode === 'live_control') setModeGateOpen(false);
        } else if (msg.type === 'LIVE_PRODUCTS_UPDATED') {
          setLiveProducts(Array.isArray(msg.payload) ? (msg.payload as LiveConsoleProductItem[]) : []);
        } else if (msg.type === 'LIVE_METRICS_UPDATED') {
          setLiveMetrics((msg.payload as LiveConsoleMetricsSnapshot) || null);
        } else if (msg.type === 'LIVE_AGGREGATED_DATA_UPDATE') {
          setLiveAggregatedData((msg.payload as LiveAggregatedScreenData) || null);
        } else if (msg.type === 'LIVE_AUTO_SNAPSHOT') {
          setLiveAutoSnap((msg.payload as LiveAutoUiSnapshot) || null);
        } else if (msg.type === 'EXPLAINING_PRODUCT_UPDATED') {
          setExplainingDetection((msg.payload as ExplainingDetectionResult) || null);
        } else if (msg.type === 'AUTO_EXPLAIN_SNAPSHOT') {
          setAutoExplainSnap((msg.payload as AutoExplainUiSnapshot) || null);
        } else if (msg.type === 'AUDIO_RECORDING_STATE') {
          if (msg.payload) {
            setAudioRecState(msg.payload as ExtensionAudioRecordingState);
          }
        } else if (msg.type === 'STREAM_KEEPALIVE_STATUS') {
          setKeepaliveStatus(msg.payload as StreamKeepaliveStatus);
        } else if (msg.type === 'BRIDGE_STATUS') {
          setBridgeConnected(Boolean((msg.payload as { connected: boolean }).connected));
        } else if (msg.type === 'CLOUD_STATUS') {
          setCloudStatus(msg.payload as CloudClientStatus);
        } else if (msg.type === 'EXTENSION_UPDATE_AVAILABLE') {
          setExtensionUpdate(msg.payload as ExtensionUpdateInfo);
        } else if (msg.type === 'AUTO_AI_QUEUE_STATUS') {
          setAutoAiQueue((msg.payload as AutoAiQueueStatus) || null);
        } else if (msg.type === 'CLOUD_NOTICE') {
          const n = msg.payload as RemoteNoticePayload;
          if (n.displayMode === 'modal' || n.displayMode === 'fullscreen_danmaku') {
            setRemoteAlert(n);
          } else {
            notify(`【云端 · ${n.from}】${n.message}`, n.level === 'warning');
          }
        } else if (msg.type === 'KPI_UPDATED') {
          const ev = msg.payload as OperatorActionEvent;
          setKpiEvents((prev) => [ev, ...prev.filter((x) => x.id !== ev.id)].slice(0, 150));
        } else if (msg.type === 'LLM_LOG_ADDED') {
          setLlmLogs((prev) => [msg.payload as LlmLogEntry, ...prev].slice(0, 50));
        } else if (msg.type === 'TOPIC_UPDATED') {
          const updated = msg.payload as TopicRecord;
          setTopicRecords((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
          if (updated.userTags?.length) {
            setComments((prev) =>
              prev.map((c) => (c.id === updated.id ? { ...c, userTags: updated.userTags } : c)),
            );
          }
          if (updated.aiDrafts?.length) {
            setDraftsByComment((prev) =>
              pruneRecordMap({ ...prev, [updated.id]: updated.aiDrafts! }, getActiveCommentIdSet()),
            );
          }
          if (updated.filledText) {
            setFilledReplies((prev) =>
              pruneRecordMap({ ...prev, [updated.id]: updated.filledText! }, getActiveCommentIdSet()),
            );
          }
        } else if (msg.type === 'INTERACTION_RESET') {
          setLastInteractionAt(Date.now());
        } else if (msg.type === 'COMMENT_NEW') {
          const { comment, record } = msg.payload as { comment: CommentItem; record: TopicRecord };
          setComments((prev) => [comment, ...prev].slice(0, 200));
          setTopicRecords((prev) => [record, ...prev].slice(0, 3000));
          if (!comment.isSystem && !comment.isAnchor && !comment.isWarmupAccount) {
            setLastInteractionAt(Date.now());
            if (hasHighIntentTag(comment.userTags)) {
              playHighIntentChime();
            }
          }
        }
      });
      nextPort.onDisconnect.addListener(() => {
        if (port === nextPort) {
          port = null;
        }
        if (disposed) return;
        if (Date.now() - connectedAt > 5000) {
          reconnectAttempt = 0;
        }
        scheduleReconnect();
      });
    };

    connect(false);
    return () => {
      disposed = true;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      port?.disconnect();
    };
  }, []);

  const idleElapsedSec = Math.floor((nowTick - lastInteractionAt) / 1000);
  useEffect(() => {
    if (roomStatus.pageMode === 'live_control') return;
    const cfg = state.idleWarmupConfig;
    if (!cfg.enabled) return;
    if (idleElapsedSec < cfg.idleSeconds) return;
    if ((nowTick - lastAlertAtRef.current) / 1000 < cfg.cooldownSeconds) return;
    if (journeyAutoRunningRef.current) return;

    lastAlertAtRef.current = nowTick;

    // When the floating in-page drawer is hidden (default), Side Panel owns auto-prefill/auto-send
    // strictly from the user's visible 待发列表 queue.
    if (!showInPageDrawer && cfg.autoPrefillWhenEmpty && state.roleMode === 'warmup') {
      if (cfg.warmupMode !== 'random') {
        const idx = journeyStepIdxRef.current;
        if (journeyStepsRef.current[idx]) {
          void runSidepanelJourneyStepTwoPhase(idx, Boolean(cfg.autoSendAfterPrefill));
          return;
        }
      } else if (warmupList[0]) {
        const firstText = warmupList[0].text;
        void sendMessage<FillResult>('FILL_LIVE_TAB', {
          text: firstText,
          onlyIfEmpty: true,
          source: 'warmup',
        }).then(async (fillRes) => {
          if (
            fillRes?.ok &&
            fillRes.method !== 'clipboard-fallback' &&
            fillRes.method !== 'skipped-not-empty'
          ) {
            setLastInteractionAt(Date.now());
            setRecentWarmups((prev) => [firstText, ...prev].slice(0, 120));
            const firstNorm = normalizeWarmupKey(firstText);
            if (!cfg.autoSendAfterPrefill && firstNorm) {
              addSentWarmupNorm(firstNorm);
            }
            if (cfg.autoSendAfterPrefill) {
              await new Promise((r) => window.setTimeout(r, 260));
              const sendRes = await sendMessage<{ ok: boolean; sent: boolean; message: string }>(
                'SEND_PREFILLED_LIVE_TAB',
                { text: firstText },
              );
              if (sendRes?.sent) {
                if (firstNorm) addSentWarmupNorm(firstNorm);
                notify(`已自动预填并发送暖场：${firstText}`);
              } else {
                notify(sendRes?.message || '自动发送未成功，请手动确认', true);
              }
            }
          }
        });
        return;
      }
    }

    setWarmupList(
      pickWarmupSuggestions(
        state.warmups,
        state.faqs,
        recentWarmups,
        3,
        state.idleWarmupConfig.activeWarmupGroup,
        explainingLinkNo,
      ),
    );
  }, [
    idleElapsedSec,
    nowTick,
    showInPageDrawer,
    state.roleMode,
    state.idleWarmupConfig,
    state.warmups,
    state.faqs,
    warmupList,
    recentWarmups,
    explainingLinkNo,
  ]);

  useEffect(() => {
    const activeLink = followExplainingLink ? explainingLinkNo : '';
    if (!activeLink) return;
    setWarmupList(
      pickWarmupSuggestions(
        state.warmups,
        state.faqs,
        recentWarmups,
        3,
        state.idleWarmupConfig.activeWarmupGroup,
        activeLink,
      ),
    );
  }, [explainingLinkNo, followExplainingLink]);

  const persistState = (
    next: AssistantStateBundle,
    showMsg?: string,
    options?: { clearLlmDraftDirty?: boolean },
  ): Promise<void> => {
    const seq = ++configSaveSeqRef.current;
    const savedLlmRev = options?.clearLlmDraftDirty ? llmDraftRevRef.current : null;
    if (savedLlmRev !== null) {
      pendingSaveLlmDraftRevRef.current = savedLlmRev;
    }
    stateRef.current = next;
    setState(next);
    configSaveInFlightRef.current += 1;

    const run = configSaveChainRef.current
      .catch(() => undefined)
      .then(async () => {
        try {
          const resp = await sendMessage<{ ok?: boolean; state?: AssistantStateBundle }>(
            'SAVE_STATE',
            next,
          );
          if (!resp?.ok) {
            notify('保存失败，请重试', true);
            return;
          }
          if (savedLlmRev !== null && savedLlmRev === llmDraftRevRef.current) {
            savedLlmDraftRevRef.current = savedLlmRev;
          }
          if (resp.state) {
            latestAuthoritativeStateRef.current = resp.state;
            if (seq === configSaveSeqRef.current) {
              const merged = mergeIncomingStateWithDraft(resp.state, stateRef.current);
              stateRef.current = merged;
              setState(merged);
            }
          }
          if (showMsg) notify(showMsg);
        } finally {
          if (savedLlmRev !== null && pendingSaveLlmDraftRevRef.current === savedLlmRev) {
            pendingSaveLlmDraftRevRef.current = null;
          }
          configSaveInFlightRef.current = Math.max(0, configSaveInFlightRef.current - 1);
        }
      });
    configSaveChainRef.current = run;
    return run;
  };

  const runSerializedStateAction = <T extends { ok?: boolean; state?: AssistantStateBundle }>(
    action: () => Promise<T | undefined>,
    options?: { replaceAuthoritative?: boolean },
  ): Promise<T | undefined> => {
    const seq = ++configSaveSeqRef.current;
    configSaveInFlightRef.current += 1;
    let result: T | undefined;
    const run = configSaveChainRef.current
      .catch(() => undefined)
      .then(async () => {
        try {
          result = await action();
          if (result?.ok && result.state) {
            latestAuthoritativeStateRef.current = result.state;
            if (options?.replaceAuthoritative) {
              clearLlmDraftDirty();
            }
            if (seq === configSaveSeqRef.current) {
              const nextState = options?.replaceAuthoritative
                ? result.state
                : mergeIncomingStateWithDraft(result.state, stateRef.current);
              stateRef.current = nextState;
              setState(nextState);
            }
          }
        } finally {
          configSaveInFlightRef.current = Math.max(0, configSaveInFlightRef.current - 1);
        }
      });
    configSaveChainRef.current = run;
    return run.then(() => result);
  };

  const updateLlmDraft = (patch: Partial<AssistantStateBundle['llmConfig']>) => {
    llmDraftRevRef.current += 1;
    setState((prev) => {
      const nextLlm = { ...prev.llmConfig, ...patch };
      const syncedProfiles = (prev.llmProfiles || []).map((p) =>
        p.id === prev.activeLlmProfileId ? extractProfileFromConfig(nextLlm, p) : p,
      );
      const next = { ...prev, llmConfig: nextLlm, llmProfiles: syncedProfiles };
      stateRef.current = next;
      return next;
    });
  };

  const switchProfileDraft = (targetId: string) => {
    llmDraftRevRef.current += 1;
    setState((prev) => {
      const synced = (prev.llmProfiles || []).map((p) =>
        p.id === prev.activeLlmProfileId ? extractProfileFromConfig(prev.llmConfig, p) : p,
      );
      const target = synced.find((p) => p.id === targetId);
      if (!target) return prev;
      const next = {
        ...prev,
        llmProfiles: synced,
        activeLlmProfileId: target.id,
        llmConfig: applyLlmProfileToConfig(target, prev.llmConfig),
      };
      stateRef.current = next;
      return next;
    });
  };

  const handleSwitchStore = async (storeId: string) => {
    const res = await runSerializedStateAction(
      () =>
        sendMessage<{ ok: boolean; state?: AssistantStateBundle }>('SWITCH_STORE', {
          storeId,
        }),
      { replaceAuthoritative: true },
    );
    if (res?.ok && res.state) {
      void sendMessage('SYNC_CLOUD_LIVE_PRODUCTS');
      const active = res.state.stores.find((s) => s.id === res.state!.activeStoreId);
      notify(`已切换到店铺「${active?.name || storeId}」`);
    }
  };

  const handleCopyStoreLibrary = async () => {
    if (!copySourceStoreId) {
      notify('请先选择来源店铺', true);
      return;
    }
    if (copySections.length === 0) {
      notify('请至少选择一个要复制的模块', true);
      return;
    }
    setCopyBusy(true);
    try {
      const result = copyStoreLibraryBetweenStores(state, {
        sourceStoreId: copySourceStoreId,
        targetStoreId: state.activeStoreId,
        sections: copySections,
        mode: copyMode,
      });
      const copiedTotal = Object.values(result.copied).reduce((sum, count) => sum + count, 0);
      const skippedTotal = Object.values(result.skipped).reduce((sum, count) => sum + count, 0);
      if (copiedTotal === 0 && skippedTotal === 0) {
        notify('没有可复制的内容', true);
        return;
      }
      await persistState(
        result.nextState,
        `已复制 ${copiedTotal} 条到当前店${skippedTotal > 0 ? `，跳过 ${skippedTotal} 条重复内容` : ''}`,
      );
    } finally {
      setCopyBusy(false);
    }
  };

  const handleBindRoom = async () => {
    const res = await runSerializedStateAction(() =>
      sendMessage<{ ok: boolean; state?: AssistantStateBundle }>(
        'BIND_CURRENT_ROOM_TO_STORE',
        { storeId: stateRef.current.activeStoreId, bindBy: 'both' },
      ),
    );
    if (res?.ok && res.state) {
      notify('已将当前直播间绑定到当前店铺');
    } else if (!res?.ok) {
      notify('绑定直播间失败，请重试', true);
    }
  };

  const handleAddQuestionToWarmup = async (
    text: string,
    topics: string[] = [],
    category?: string,
  ) => {
    if (hasSimilarWarmup(state.warmups, text)) {
      notify('暖场库已存在相似问题');
      return;
    }
    const item = createWarmupFromQuestion(text, topics, category);
    await persistState({ ...state, warmups: [item, ...state.warmups] }, '已加入暖场话术库');
  };

  const triggerBackfillAutoAi = (silent = true) => {
    setBackfillBusy(true);
    void sendMessage<{ ok: boolean; queuedCount?: number }>('BACKFILL_AUTO_AI', { limit: 6 }).then(
      (res) => {
        setBackfillBusy(false);
        if (!silent) {
          notify(
            res?.queuedCount
              ? `已将 ${res.queuedCount} 条未答提问加入自动 AI 队列`
              : '最近提问均已有 AI 建议或正在队列中',
          );
        }
      },
    );
  };

  const handleSaveAiMemory = async (payload: {
    question: string;
    preferredAnswer: string;
    wrongAnswer?: string;
    kind?: 'correction' | 'approved_example';
  }) => {
    setSavingMemory(true);
    try {
      const res = await runSerializedStateAction(
        () =>
          sendMessage<{
            ok: boolean;
            cloudSynced?: boolean;
            error?: string;
            state?: AssistantStateBundle;
          }>('SAVE_AI_MEMORY', payload),
        { replaceAuthoritative: true },
      );
      if (res?.ok) {
        setMemoryEditState(null);
        setLearnSuggestion(null);
        notify(
          res.cloudSynced
            ? '已记住标准答法并同步云端，AI 下次会自动按此口径作答'
            : '已记住标准答法到当前店铺，AI 下次会自动按此口径作答',
        );
      } else {
        notify(res?.error || '保存纠错记忆失败', true);
      }
    } finally {
      setSavingMemory(false);
    }
  };

  const handleSwitchRole = (roleMode: WorkspaceRoleMode) => {
    setPage('workspace');
    if (state.roleMode !== roleMode) {
      void persistState(
        { ...state, roleMode },
        roleMode === 'admin'
          ? '已切到【管理员 · 答疑】'
          : roleMode === 'warmup'
            ? '已切到【暖场 · 提问】'
            : '已切到【双模式 · 答疑/暖场独立分区】',
      );
    }
    if (roleMode === 'admin' || roleMode === 'dual') {
      void sendMessage('SYNC_CLOUD_LIVE_PRODUCTS');
      triggerBackfillAutoAi(true);
    }
  };

  const handleFill = async (
    text: string,
    commentId?: string,
    source?: string,
    replyToCommentOverride?: boolean,
  ) => {
    const targetComment = commentId ? comments.find((c) => c.id === commentId) : undefined;
    const isConsole = roomStatus.pageMode === 'live_control';
    const replyToComment =
      isConsole && Boolean(commentId)
        ? replyToCommentOverride ?? replyToCommentEnabled
        : false;
    const res = await sendMessage<FillResult>('FILL_LIVE_TAB', {
      text,
      commentId,
      source,
      replyToComment,
      commentAuthor: targetComment?.author,
      commentText: targetComment?.text,
    });
    if (res?.ok) {
      setLastInteractionAt(Date.now());
      if (source === 'warmup') {
        const norm = normalizeWarmupKey(text);
        if (norm) addSentWarmupNorm(norm);
        setRecentWarmups((prev) => [text, ...prev].slice(0, 120));
      }
      if (commentId) {
        setFilledReplies((prev) =>
          pruneRecordMap({ ...prev, [commentId]: text }, getActiveCommentIdSet()),
        );
      }
      if (
        source === 'composer' &&
        editedAiOrigin &&
        (!commentId || editedAiOrigin.commentId === commentId)
      ) {
        const cleanNew = text.trim();
        const cleanOld = editedAiOrigin.originalReply.trim();
        if (cleanNew.length >= 6 && cleanNew !== cleanOld) {
          setLearnSuggestion({
            question: editedAiOrigin.question,
            wrongAnswer: cleanOld,
            preferredAnswer: cleanNew,
          });
        }
        setEditedAiOrigin(null);
      }
      notify(res.message);
    } else {
      notify(res?.message || '填入失败，请先打开抖音直播间或直播中控台标签页', true);
    }
  };

  const handleSelectComment = async (comment: CommentItem) => {
    const res = await sendMessage<{
      ok: boolean;
      mentionPrefix?: string;
      replyBannerText?: string;
      error?: string;
    }>('SELECT_LIVE_COMMENT', {
      commentId: comment.id,
      commentAuthor: comment.author,
      commentText: comment.text,
    });
    if (res?.ok) {
      setActiveCommentId(comment.id);
      notify(`已点选「${comment.author}」触发 @回复，请输入或填入答疑`);
    } else {
      notify(res?.error || '未能点选该评论', true);
    }
  };

  const historyWithReplies = useMemo(
    () =>
      comments.map((c) => ({
        ...c,
        filledText: filledReplies[c.id],
      })),
    [comments, filledReplies],
  );

  const handleAiDraft = async (comment: CommentItem) => {
    setLoadingCommentId(comment.id);
    const ctx = extractUserContext(
      comment,
      historyWithReplies,
      state.llmConfig.contextWindowSize || 5,
    );
    const res = await sendMessage<LlmDraftResult>('LLM_DRAFT', { comment, userContext: ctx });
    setLoadingCommentId(null);
    if (res?.ok && res.replies.length > 0) {
      const activeIds = getActiveCommentIdSet();
      setDraftsByComment((prev) => pruneRecordMap({ ...prev, [comment.id]: res.replies }, activeIds));
      setDraftIndexByComment((prev) => pruneRecordMap({ ...prev, [comment.id]: 0 }, activeIds));
      setComposerText(res.replies[0]);
      setActiveCommentId(comment.id);
      notify(
        `AI 生成 ${res.replies.length} 条建议（首字 ${res.ttftMs ?? res.latencyMs}ms · ${res.tokensPerSec ?? 0} tok/s）`,
      );
    } else {
      notify(res?.error || 'AI 起草失败', true);
    }
  };

  useEffect(() => {
    if (configSaveInFlightRef.current === 0) {
      stateRef.current = state;
    }
  }, [state]);
  useEffect(() => {
    journeyStepsRef.current = journeySteps;
  }, [journeySteps]);
  useEffect(() => {
    journeyStepIdxRef.current = journeyStepIdx;
  }, [journeyStepIdx]);
  useEffect(() => {
    autoSendFlagRef.current = Boolean(
      state.idleWarmupConfig.autoPrefillWhenEmpty && state.idleWarmupConfig.autoSendAfterPrefill,
    );
  }, [state.idleWarmupConfig.autoPrefillWhenEmpty, state.idleWarmupConfig.autoSendAfterPrefill]);
  useEffect(() => {
    journeyIntervalRef.current = journeyIntervalSec;
  }, [journeyIntervalSec]);

  const stopJourneyAutoQueue = () => {
    journeyAutoRunningRef.current = false;
    setJourneyAutoRunning(false);
    if (journeyTimerRef.current !== null) {
      window.clearTimeout(journeyTimerRef.current);
      journeyTimerRef.current = null;
    }
  };

  useEffect(() => () => stopJourneyAutoQueue(), []);

  const runSidepanelJourneyStepTwoPhase = async (
    idx: number,
    allowAutoSend: boolean,
  ): Promise<boolean> => {
    const step = journeyStepsRef.current[idx];
    if (!step) return false;
    const text = step.item.text.trim();
    if (!text) return false;

    setJourneyStatuses((prev) => ({ ...prev, [idx]: { status: 'prefilling' } }));
    const fillRes = await sendMessage<FillResult>('FILL_LIVE_TAB', {
      text,
      onlyIfEmpty: true,
      source: 'warmup',
    });
    const prefillOk =
      Boolean(fillRes?.ok) &&
      fillRes.method !== 'clipboard-fallback' &&
      fillRes.method !== 'skipped-not-empty';

    if (!prefillOk) {
      const msg = fillRes?.message || '自动预填未成功，已暂停';
      setJourneyStatuses((prev) => ({ ...prev, [idx]: { status: 'failed', note: msg } }));
      stopJourneyAutoQueue();
      notify(msg, true);
      return false;
    }

    setLastInteractionAt(Date.now());
    setRecentWarmups((prev) => [text, ...prev].slice(0, 120));
    const prefilledStatus = { status: 'prefilled' as const, note: '预填成功' };
    journeyStatusesRef.current = { ...journeyStatusesRef.current, [idx]: prefilledStatus };
    setJourneyStatuses((prev) => ({
      ...prev,
      [idx]: prefilledStatus,
    }));

    if (!allowAutoSend) {
      const norm = normalizeWarmupKey(text);
      if (norm) addSentWarmupNorm(norm);
      const nextIdx = findNextUnsentStepIdx(
        journeyStepsRef.current,
        journeyStatusesRef.current,
        sentWarmupNormsRef.current,
        idx + 1,
      );
      journeyStepIdxRef.current = nextIdx;
      setJourneyStepIdx(nextIdx);
      notify(`已预填第 ${idx + 1} 步（未开启自动发送）`);
      return true;
    }

    await new Promise((resolve) => window.setTimeout(resolve, 260));
    setJourneyStatuses((prev) => ({ ...prev, [idx]: { status: 'sending' } }));
    const sendRes = await sendMessage<{ ok: boolean; sent: boolean; message: string }>(
      'SEND_PREFILLED_LIVE_TAB',
      { text },
    );
    if (!sendRes?.sent) {
      const msg = sendRes?.message || '未检测到发送成功，已暂停';
      const failedStatus = { status: 'failed' as const, note: msg };
      journeyStatusesRef.current = { ...journeyStatusesRef.current, [idx]: failedStatus };
      setJourneyStatuses((prev) => ({ ...prev, [idx]: failedStatus }));
      stopJourneyAutoQueue();
      notify(msg, true);
      return false;
    }

    setLastInteractionAt(Date.now());
    const norm = normalizeWarmupKey(text);
    if (norm) addSentWarmupNorm(norm);
    const sentStatus = { status: 'sent' as const, note: '已发出' };
    const nextStatuses = { ...journeyStatusesRef.current, [idx]: sentStatus };
    journeyStatusesRef.current = nextStatuses;
    setJourneyStatuses(nextStatuses);
    const total = journeyStepsRef.current.length;
    const nextIdx = findNextUnsentStepIdx(
      journeyStepsRef.current,
      nextStatuses,
      sentWarmupNormsRef.current,
      idx + 1,
    );
    const isLastStep = nextIdx >= total;
    journeyStepIdxRef.current = nextIdx;
    setJourneyStepIdx(nextIdx);

    if (isLastStep) {
      stopJourneyAutoQueue();
      autoSendFlagRef.current = false;
      const latest = stateRef.current;
      if (latest.idleWarmupConfig.autoSendAfterPrefill) {
        void persistState(
          {
            ...latest,
            idleWarmupConfig: {
              ...latest.idleWarmupConfig,
              autoSendAfterPrefill: false,
            },
          },
          '本组剧本已全部发出，已自动取消「自动发送」防止同号重复发',
        );
      } else {
        notify('本组剧本已全部发出，可切换下一套版本继续');
      }
      return true;
    }

    notify(`已预填并自动发出（${idx + 1}/${total}）：${text}`);
    return true;
  };

  const startSidepanelJourneyAutoQueue = () => {
    if (journeyAutoRunningRef.current || journeyStepsRef.current.length === 0) return;
    const firstUnsentIdx = findNextUnsentStepIdx(
      journeyStepsRef.current,
      journeyStatusesRef.current,
      sentWarmupNormsRef.current,
      journeyStepIdxRef.current,
    );
    const hasUnsent = firstUnsentIdx < journeyStepsRef.current.length;
    if (!hasUnsent) {
      notify('本组剧本已全部发完，请点击上方版本胶囊切换下一套或点「换6套版本」');
      return;
    }
    if (firstUnsentIdx !== journeyStepIdxRef.current) {
      journeyStepIdxRef.current = firstUnsentIdx;
      setJourneyStepIdx(firstUnsentIdx);
    }
    journeyAutoRunningRef.current = true;
    setJourneyAutoRunning(true);

    const runNext = async () => {
      if (!journeyAutoRunningRef.current) return;
      const idx = journeyStepIdxRef.current;
      if (idx >= journeyStepsRef.current.length) {
        stopJourneyAutoQueue();
        notify('本组剧本已全部发完，请切换下一套版本');
        return;
      }
      const wasAutoSend = autoSendFlagRef.current;
      const ok = await runSidepanelJourneyStepTwoPhase(idx, wasAutoSend);
      if (!ok || !journeyAutoRunningRef.current) return;
      if (journeyStepIdxRef.current >= journeyStepsRef.current.length) {
        stopJourneyAutoQueue();
        if (!wasAutoSend) {
          notify('本组剧本已全部预填完成，点上方版本胶囊或「换6套版本」可开启下一位');
        }
        return;
      }
      journeyTimerRef.current = window.setTimeout(() => {
        void runNext();
      }, journeyIntervalRef.current * 1000);
    };

    void runNext();
  };

  const applyJourneyVersion = (versions: BuyerJourneyVersion[], idx: number) => {
    const safeIdx = Math.max(0, Math.min(idx, Math.max(0, versions.length - 1)));
    const target = versions[safeIdx];
    stopJourneyAutoQueue();
    setActiveVersionIdx(safeIdx);
    const nextSteps = target ? target.steps : [];
    const progress = buildStepStatusesFromSent(nextSteps, sentWarmupNormsRef.current);
    journeyStepsRef.current = nextSteps;
    journeyStepIdxRef.current = progress.nextUnsentIdx;
    journeyStatusesRef.current = progress.statuses;
    setJourneySteps(nextSteps);
    setJourneyStepIdx(progress.nextUnsentIdx);
    setJourneyStatuses(progress.statuses);
    setEditingStepIdx(null);
    setEditingStepText('');
    if (activeJourneyCacheKeyRef.current) {
      setCachedVersionsForLinkKey(activeJourneyCacheKeyRef.current, {
        versions,
        activeIdx: safeIdx,
      });
    }
  };

  const saveEditedJourneyStep = (idx: number) => {
    const cleaned = editingStepText.replace(/\r?\n/g, ' ').trim();
    if (!cleaned) {
      notify('待发内容不能为空', true);
      return;
    }
    const nextSteps = journeyStepsRef.current.map((s, i) =>
      i === idx ? { ...s, item: { ...s.item, text: cleaned } } : s,
    );
    journeyStepsRef.current = nextSteps;
    setJourneySteps(nextSteps);
    setJourneyVersions((prev) => {
      const updated = prev.map((v, vIdx) =>
        vIdx === activeVersionIdx ? { ...v, steps: nextSteps } : v,
      );
      if (activeJourneyCacheKeyRef.current) {
        setCachedVersionsForLinkKey(activeJourneyCacheKeyRef.current, {
          versions: updated,
          activeIdx: activeVersionIdx,
        });
      }
      return updated;
    });
    const nextStatuses = { ...journeyStatusesRef.current };
    delete nextStatuses[idx];
    journeyStatusesRef.current = nextStatuses;
    setJourneyStatuses(nextStatuses);
    if (
      idx < journeyStepIdxRef.current &&
      !sentWarmupNormsRef.current.has(normalizeWarmupKey(cleaned))
    ) {
      journeyStepIdxRef.current = idx;
      setJourneyStepIdx(idx);
    }
    setEditingStepIdx(null);
    setEditingStepText('');
    notify(`已更新第 ${idx + 1} 步待发话术`);
  };

  const computeStoreContentSig = (srcState: AssistantStateBundle, grp: string) => {
    const savedScripts = Array.isArray(srcState.buyerJourneyScripts)
      ? sanitizeBuyerJourneyVersionsForStore(
          srcState.buyerJourneyScripts.filter(
            (v) => v && Array.isArray(v.steps) && v.steps.length > 0,
          ),
          srcState.products,
          srcState.warmups,
        )
      : [];
    const savedSig = savedScripts
      .map(
        (s) =>
          `${s.id}:${s.targetLinkNo || ''}:${s.title || ''}:${s.steps.map((st) => st.item?.text || '').join('~')}`,
      )
      .join(',');
    return `${srcState.activeStoreId}|${srcState.warmups.length}|${srcState.products.length}|${savedScripts.length}|${savedSig}|${grp}`;
  };

  const resolveJourneyLinkKey = (
    shouldFollow: boolean,
    effectiveLink: string,
    title: string,
  ): string => {
    if (!shouldFollow) return 'manual';
    const trimmedLink = effectiveLink.trim();
    if (trimmedLink) {
      const num = extractLinkNumber(trimmedLink);
      return num ? `${num}号` : trimmedLink;
    }
    return title.trim().slice(0, 16);
  };

  const computeJourneySig = (
    srcState: AssistantStateBundle,
    grp: string,
    shouldFollow: boolean,
    effectiveLink: string,
    title: string,
  ) =>
    `${computeStoreContentSig(srcState, grp)}|${resolveJourneyLinkKey(shouldFollow, effectiveLink, title)}`;

  const rebuildJourney = (
    srcState: AssistantStateBundle,
    opts?: {
      usedTexts?: string[];
      groupOverride?: string;
      linkOverride?: string;
      titleOverride?: string;
      nextRound?: boolean;
      forceLocalRegen?: boolean;
      followOverride?: boolean;
      preserveCache?: boolean;
    },
  ) => {
    stopJourneyAutoQueue();
    const grp = opts?.groupOverride ?? srcState.idleWarmupConfig.activeWarmupGroup ?? '';
    const shouldFollow = opts?.followOverride ?? followExplainingLink;
    const effectiveLink =
      opts?.linkOverride !== undefined ? opts.linkOverride : shouldFollow ? explainingLinkNo : '';
    const effectiveTitle =
      opts?.titleOverride !== undefined ? opts.titleOverride : explainingTitle;
    const storeContentSig = computeStoreContentSig(srcState, grp);
    const linkKey = resolveJourneyLinkKey(shouldFollow, effectiveLink, effectiveTitle);
    const cacheKey = `${storeContentSig}|${linkKey}`;

    if (lastStoreContentSigRef.current !== storeContentSig) {
      versionsByLinkKeyRef.current.clear();
      lastStoreContentSigRef.current = storeContentSig;
    } else if (opts?.forceLocalRegen) {
      versionsByLinkKeyRef.current.delete(cacheKey);
    }

    const savedScripts = Array.isArray(srcState.buyerJourneyScripts)
      ? sanitizeBuyerJourneyVersionsForStore(
          srcState.buyerJourneyScripts.filter(
            (v) => v && Array.isArray(v.steps) && v.steps.length > 0,
          ),
          srcState.products,
          srcState.warmups,
        )
      : [];

    const cached =
      !opts?.forceLocalRegen && opts?.preserveCache !== false
        ? versionsByLinkKeyRef.current.get(cacheKey)
        : undefined;

    let nextVersions: BuyerJourneyVersion[];
    let preferredIdx = 0;

    if (cached && cached.versions.length > 0) {
      nextVersions = cached.versions;
      preferredIdx = cached.activeIdx;
    } else {
      const used = [
        ...new Set([...(opts?.usedTexts ?? recentWarmups), ...sentWarmupNormsRef.current]),
      ];
      if (savedScripts.length > 0 && !opts?.forceLocalRegen) {
        setUsingLocalRegen(false);
        if (effectiveLink) {
          const targetNum = extractLinkNumber(effectiveLink);
          const matched = savedScripts.filter((v) => {
            const vNum = extractLinkNumber(v.targetLinkNo || '');
            return targetNum
              ? vNum === targetNum
              : Boolean(v.targetLinkNo && v.targetLinkNo.trim() === effectiveLink.trim());
          });
          if (matched.length > 0) {
            const matchedSet = new Set(matched);
            const rest = savedScripts.filter((v) => !matchedSet.has(v));
            nextVersions = [...matched, ...rest];
          } else {
            const targeted = buildBuyerJourneyVersions(
              srcState.warmups,
              srcState.faqs,
              srcState.products,
              used,
              grp,
              effectiveLink,
              2,
              { focusPreferredLink: true, preferredProductTitle: effectiveTitle },
            );
            nextVersions = [...targeted, ...savedScripts];
          }
        } else {
          nextVersions = savedScripts;
        }
      } else {
        setUsingLocalRegen(Boolean(opts?.forceLocalRegen && savedScripts.length > 0));
        nextVersions = buildBuyerJourneyVersions(
          srcState.warmups,
          srcState.faqs,
          srcState.products,
          used,
          grp,
          effectiveLink,
          6,
          { focusPreferredLink: Boolean(effectiveLink), preferredProductTitle: effectiveTitle },
        );
      }
    }

    if (nextVersions.length === 0) {
      const used = [
        ...new Set([...(opts?.usedTexts ?? recentWarmups), ...sentWarmupNormsRef.current]),
      ];
      nextVersions = [
        {
          id: `journey_fallback_${Date.now()}`,
          title: '默认新买家剧本',
          shortLabel: 'V1 默认',
          persona: 'style',
          personaLabel: '新买家',
          targetLinkNo: effectiveLink || undefined,
          source: 'local',
          steps: buildBuyerJourneySequence(
            srcState.warmups,
            srcState.faqs,
            used,
            grp,
            effectiveLink,
            srcState.products,
          ),
        },
      ];
    }

    const picked = pickBestVersionAndProgress(
      nextVersions,
      sentWarmupNormsRef.current,
      preferredIdx,
    );
    const nextSteps = nextVersions[picked.versionIdx]?.steps || [];

    setJourneyVersions(nextVersions);
    journeyStepsRef.current = nextSteps;
    journeyStepIdxRef.current = picked.nextUnsentIdx;
    journeyStatusesRef.current = picked.statuses;
    setActiveVersionIdx(picked.versionIdx);
    setJourneySteps(nextSteps);
    setJourneyStepIdx(picked.nextUnsentIdx);
    setJourneyStatuses(picked.statuses);
    setEditingStepIdx(null);
    setEditingStepText('');
    if (opts?.nextRound) setJourneyRound((r) => r + 1);

    setCachedVersionsForLinkKey(cacheKey, {
      versions: nextVersions,
      activeIdx: picked.versionIdx,
    });
    activeJourneyLinkKeyRef.current = linkKey;
    activeJourneyCacheKeyRef.current = cacheKey;
    journeySigRef.current = cacheKey;
    setPendingExplainingSwitch(null);
  };

  useEffect(() => {
    const grp = state.idleWarmupConfig.activeWarmupGroup || '';
    const effectiveLink = followExplainingLink ? explainingLinkNo : '';
    const storeContentSig = computeStoreContentSig(state, grp);
    const linkKey = resolveJourneyLinkKey(followExplainingLink, effectiveLink, explainingTitle);
    const storeOrLibChanged = storeContentSig !== lastStoreContentSigRef.current;

    if (storeOrLibChanged || journeyStepsRef.current.length === 0) {
      if (!journeyAutoRunningRef.current) {
        rebuildJourney(state, {
          groupOverride: grp,
          linkOverride: effectiveLink,
          titleOverride: explainingTitle,
          followOverride: followExplainingLink,
          preserveCache: !storeOrLibChanged,
        });
      }
      if (initLoaded && !explainingHydratedRef.current) {
        explainingHydratedRef.current = true;
        prevExplainingSigRef.current = `${explainingLinkNo}|${explainingTitle}`;
      }
      return;
    }

    if (!followExplainingLink) {
      setPendingExplainingSwitch(null);
      return;
    }

    if (linkKey === activeJourneyLinkKeyRef.current) {
      setPendingExplainingSwitch(null);
      if (initLoaded) {
        explainingHydratedRef.current = true;
        prevExplainingSigRef.current = `${explainingLinkNo}|${explainingTitle}`;
      }
      return;
    }

    const sentCountInCurrent = journeyStepsRef.current.reduce((acc, step, idx) => {
      const st = journeyStatusesRef.current[idx]?.status;
      const norm = normalizeWarmupKey(step.item.text);
      const isSent =
        st === 'sent' ||
        st === 'prefilled' ||
        (Boolean(norm) && sentWarmupNormsRef.current.has(norm));
      return isSent ? acc + 1 : acc;
    }, 0);

    const deferred = shouldDeferAutoLinkSwitch({
      autoRunning: journeyAutoRunningRef.current,
      editingStep: editingStepIdxRef.current !== null,
      stepIdx: journeyStepIdxRef.current,
      totalSteps: journeyStepsRef.current.length,
      sentCountInCurrent,
      nextLinkKey: linkKey,
      currentLinkKey: activeJourneyLinkKeyRef.current,
    });

    if (deferred) {
      if (linkKey) {
        setPendingExplainingSwitch({ linkNo: explainingLinkNo, title: explainingTitle });
      } else {
        setPendingExplainingSwitch(null);
      }
      return;
    }

    if (!linkKey) {
      setPendingExplainingSwitch(null);
      return;
    }

    rebuildJourney(state, {
      groupOverride: grp,
      linkOverride: effectiveLink,
      titleOverride: explainingTitle,
      followOverride: followExplainingLink,
      preserveCache: true,
    });

    const curSig = `${explainingLinkNo}|${explainingTitle}`;
    if (initLoaded) {
      if (!explainingHydratedRef.current) {
        explainingHydratedRef.current = true;
        prevExplainingSigRef.current = curSig;
      } else if (curSig !== prevExplainingSigRef.current) {
        prevExplainingSigRef.current = curSig;
        if (explainingLinkNo || explainingTitle) {
          notify(
            `🎯 识别当前讲解：${explainingLinkNo || explainingTitle.slice(0, 14)}${explainingSourceLabel ? `（${explainingSourceLabel}）` : ''}，待发剧本已对齐`,
          );
        }
      }
    }
  }, [
    initLoaded,
    state.activeStoreId,
    state.warmups.length,
    state.products.length,
    state.buyerJourneyScripts,
    state.idleWarmupConfig.activeWarmupGroup,
    followExplainingLink,
    explainingLinkNo,
    explainingTitle,
    explainingSourceLabel,
  ]);

  const handleAiWarmup = async (versionCount = 1) => {
    const isJourney = state.idleWarmupConfig.warmupMode !== 'random';
    const reqVersions = isJourney ? Math.max(1, Math.min(4, versionCount)) : 1;
    const activeLink = followExplainingLink ? explainingLinkNo : '';
    setLoadingWarmup(true);
    const recentTopics = [...new Set(comments.slice(0, 20).flatMap((c) => c.topics))].slice(0, 6);
    const res = await sendMessage<LlmDraftResult>('LLM_WARMUP', {
      recentWarmups,
      recentViewerTopics: recentTopics,
      journeyMode: isJourney,
      targetLinkNo: activeLink || undefined,
      versionCount: reqVersions,
    });
    setLoadingWarmup(false);
    if (res?.ok && res.replies.length > 0) {
      if (isJourney) {
        stopJourneyAutoQueue();
        const grp = state.idleWarmupConfig.activeWarmupGroup || '';
        const storeContentSig = computeStoreContentSig(state, grp);
        const linkKey = resolveJourneyLinkKey(followExplainingLink, activeLink, explainingTitle);
        const cacheKey = `${storeContentSig}|${linkKey}`;
        lastStoreContentSigRef.current = storeContentSig;
        activeJourneyLinkKeyRef.current = linkKey;
        activeJourneyCacheKeyRef.current = cacheKey;
        setPendingExplainingSwitch(null);
        if (res.journeyVersions && res.journeyVersions.length > 0) {
          setJourneyVersions(res.journeyVersions);
          applyJourneyVersion(res.journeyVersions, 0);
          journeySigRef.current = computeJourneySig(
            state,
            grp,
            followExplainingLink,
            activeLink,
            explainingTitle,
          );
          notify(`AI 已针对主推热门款生成 ${res.journeyVersions.length} 套不同人设连贯剧本 (${res.ttftMs ?? res.latencyMs}ms)`);
        } else {
          const nextSteps = wrapAiRepliesAsBuyerJourney(res.replies);
          const aiVer: BuyerJourneyVersion = {
            id: `ai_single_${Date.now()}`,
            title: `AI 剧本（${activeLink || '主推款'}）`,
            shortLabel: `AI1 ${activeLink || '主推'}`,
            persona: 'style',
            personaLabel: 'AI 定制',
            targetLinkNo: activeLink || undefined,
            source: 'ai',
            steps: nextSteps,
          };
          setJourneyVersions([aiVer]);
          applyJourneyVersion([aiVer], 0);
          journeySigRef.current = computeJourneySig(
            state,
            grp,
            followExplainingLink,
            activeLink,
            explainingTitle,
          );
          notify(`AI 已生成 ${nextSteps.length} 步连贯新买家剧本 (${res.ttftMs ?? res.latencyMs}ms)`);
        }
      } else {
        setWarmupList(
          res.replies.map((text, idx) => ({
            id: `sp_ai_${Date.now()}_${idx}`,
            category: 'AI暖场',
            text,
            enabled: true,
          })),
        );
        notify(`AI 生成 ${res.replies.length} 条暖场话题 (${res.ttftMs ?? res.latencyMs}ms)`);
      }
    } else {
      notify(res?.error || 'AI 暖场生成失败', true);
    }
  };

  // Synchronous permission request BEFORE any await (MV3 user gesture requirement)
  const handleAuthorizeOrigin = (baseUrl: string) => {
    let originPattern = '';
    try {
      const u = new URL(baseUrl.trim());
      originPattern = `${u.origin}/*`;
    } catch {
      notify('Base URL 格式不正确', true);
      return;
    }
    chrome.permissions.request({ origins: [originPattern] }, (granted) => {
      if (chrome.runtime.lastError) {
        notify(`授权失败：${chrome.runtime.lastError.message}`, true);
        return;
      }
      notify(granted ? `已授权域名：${originPattern}` : `已取消授权：${originPattern}`, !granted);
    });
  };

  const today = formatDateKey();
  const todayTopics = useMemo(
    () => topicRecords.filter((r) => r.date === today),
    [topicRecords, today],
  );
  const topicSummary = useMemo(() => summarizeTopics(todayTopics, today), [todayTopics, today]);
  const llmMetrics = useMemo(() => summarizeLlmMetrics(llmLogs), [llmLogs]);
  const pauseSummary = useMemo(
    () => summarizePauseSamples(state.streamPauseSamples || []),
    [state.streamPauseSamples],
  );
  const warmupGroups = useMemo(() => getWarmupGroups(state.warmups), [state.warmups]);
  const activeWarmupGroup = state.idleWarmupConfig.activeWarmupGroup || '';
  const filteredWarmups = useMemo(
    () =>
      state.warmups.filter(
        (w) =>
          !activeWarmupGroup || (w.category || '默认分组').trim() === activeWarmupGroup,
      ),
    [state.warmups, activeWarmupGroup],
  );
  const myTodayKpi = useMemo(
    () => computeOperatorKpi(kpiEvents.filter((e) => e.date === today), state.kpiTargets),
    [kpiEvents, today, state.kpiTargets],
  );

  const isConsoleMode = roomStatus.pageMode === 'live_control';
  const activeStoreIdKey = state.activeStoreId || 'default';
  const activeLocalRuntime = useMemo(
    () =>
      localAutoRuntimeMap[activeStoreIdKey] ||
      normalizeLiveAutomationLocalRuntime(null),
    [localAutoRuntimeMap, activeStoreIdKey],
  );
  const activeLiveAutomationConfig = useMemo<LiveAutomationConfig>(() => {
    const activeStore = (state.stores || []).find((s) => s.id === state.activeStoreId);
    return normalizeLiveAutomationConfig(
      state.liveAutomationConfig || activeStore?.liveAutomationConfig,
    );
  }, [state.liveAutomationConfig, state.stores, state.activeStoreId]);

  const activeDataPanelConfig = activeLiveAutomationConfig.dataPanel;
  const activeAlertConfig: LiveDataAlertConfig =
    activeDataPanelConfig.alerts ?? DEFAULT_LIVE_DATA_ALERT_CONFIG;

  const luckyBagRemaining = useMemo<number | undefined>(() => {
    const bagSnap = liveAutoSnap?.autoLuckyBag;
    if (!bagSnap || bagSnap.lastPollAt === undefined) return undefined;
    const groups = bagSnap.templateGroups || [];
    if (!bagSnap.running && groups.length === 0) return undefined;
    const selectedKeys =
      bagSnap.selectedTemplateKeys ??
      activeLocalRuntime.sessionOverrides.selectedLuckyBagTemplateKeys ??
      [];
    if (selectedKeys.length > 0) {
      const selectedSet = new Set(selectedKeys);
      const matchedGroups = groups.filter((g) => selectedSet.has(g.templateKey));
      const targetGroups = matchedGroups.length > 0 ? matchedGroups : groups;
      return targetGroups.reduce((sum, g) => sum + (g.remainingCount || 0), 0);
    }
    return groups.reduce((sum, g) => sum + (g.remainingCount || 0), 0);
  }, [liveAutoSnap, activeLocalRuntime.sessionOverrides.selectedLuckyBagTemplateKeys]);

  const liveDataAlerts = useMemo<LiveDataAlertItem[]>(
    () =>
      evaluateLiveDataAlerts({
        data: liveAggregatedData,
        luckyBagRemaining,
        config: activeAlertConfig,
      }),
    [liveAggregatedData, luckyBagRemaining, activeAlertConfig],
  );

  const prevAlertIdsRef = useRef<Set<string>>(new Set());
  const lastAlertSoundAtRef = useRef<Record<string, number>>({});

  useEffect(() => {
    const nextIds = new Set(liveDataAlerts.map((a) => a.id));
    const prevIds = prevAlertIdsRef.current;
    if (activeAlertConfig.soundEnabled && liveDataAlerts.length > 0) {
      const now = Date.now();
      let shouldChime = false;
      for (const alert of liveDataAlerts) {
        if (!prevIds.has(alert.id)) {
          const lastAt = lastAlertSoundAtRef.current[alert.id] || 0;
          if (now - lastAt >= 60_000) {
            lastAlertSoundAtRef.current[alert.id] = now;
            shouldChime = true;
          }
        }
      }
      if (shouldChime) {
        playHighIntentChime(true);
      }
    }
    prevAlertIdsRef.current = nextIds;
  }, [liveDataAlerts, activeAlertConfig.soundEnabled]);

  useEffect(() => {
    if (!isConsoleMode || page !== 'automation') return;
    void sendMessage<{ ok?: boolean; snapshot?: LiveAutoUiSnapshot | null }>(
      'GET_LIVE_AUTO_SNAPSHOT',
    )
      .then((res) => {
        if (res?.ok && res.snapshot) setLiveAutoSnap(res.snapshot);
      })
      .catch(() => undefined);
  }, [isConsoleMode, page]);

  useEffect(() => {
    if (!initLoaded || !localRuntimeLoaded) return;
    if (isConsoleMode) {
      if (!consoleAutoLandedRef.current) {
        consoleAutoLandedRef.current = true;
        const landing = activeLocalRuntime.defaultConsoleTab || 'workspace';
        lastConsoleTabRef.current = landing;
        setPage(landing);
      }
    } else {
      consoleAutoLandedRef.current = false;
      setPage((prev) => (prev === 'data' || prev === 'automation' ? 'workspace' : prev));
    }
  }, [initLoaded, localRuntimeLoaded, isConsoleMode, activeLocalRuntime.defaultConsoleTab]);

  useEffect(() => {
    if (page === 'data' || page === 'automation' || page === 'workspace') {
      lastConsoleTabRef.current = page;
    }
  }, [page]);

  const activeConsoleTab: LiveConsoleTabKey =
    page === 'data' || page === 'automation' || page === 'workspace'
      ? page
      : lastConsoleTabRef.current;

  const handleSelectConsoleTab = useCallback((tab: LiveConsoleTabKey) => {
    lastConsoleTabRef.current = tab;
    setPage(tab);
  }, []);

  const mergeLocalRuntimeForActiveStore = useCallback(
    (
      mutator: (existing: LiveAutomationLocalRuntime) => LiveAutomationLocalRuntime,
    ): Promise<LiveAutomationLocalRuntime> => {
      const storeKey = stateRef.current.activeStoreId || 'default';
      let result = normalizeLiveAutomationLocalRuntime(null);
      const task = localRuntimeWriteChainRef.current
        .catch(() => undefined)
        .then(async () => {
          const rawRes = await chrome.storage.local.get(LIVE_AUTOMATION_RUNTIME_KEY);
          const rawMap =
            rawRes?.[LIVE_AUTOMATION_RUNTIME_KEY] &&
            typeof rawRes[LIVE_AUTOMATION_RUNTIME_KEY] === 'object'
              ? {
                  ...(rawRes[LIVE_AUTOMATION_RUNTIME_KEY] as Record<
                    string,
                    Partial<LiveAutomationLocalRuntime> | undefined
                  >),
                }
              : {};
          const existing = normalizeLiveAutomationLocalRuntime(rawMap[storeKey] ?? null);
          const updated = normalizeLiveAutomationLocalRuntime(mutator(existing));
          rawMap[storeKey] = updated;
          await chrome.storage.local.set({ [LIVE_AUTOMATION_RUNTIME_KEY]: rawMap });
          setLocalAutoRuntimeMap((prev) => ({ ...prev, [storeKey]: updated }));
          result = updated;
        });
      localRuntimeWriteChainRef.current = task.catch(() => undefined);
      return task.then(() => result);
    },
    [],
  );

  const handleUpdateDefaultConsoleTab = async (tab: LiveConsoleTabKey) => {
    try {
      await mergeLocalRuntimeForActiveStore((existing) => ({
        ...existing,
        defaultConsoleTab: tab,
      }));
      const label =
        tab === 'data' ? '实时数据' : tab === 'automation' ? '中控自动化' : '互动答疑';
      notify(`本机中控台默认首屏已设为「${label}」`);
    } catch {
      notify('保存本机首屏偏好失败', true);
    }
  };

  const handleDispatchLiveAutoCmd = useCallback(
    async (cmd: LiveAutoCommand): Promise<boolean> => {
      let res:
        | {
            ok?: boolean;
            snapshot?: LiveAutoUiSnapshot;
            error?: string;
          }
        | undefined;
      try {
        res = await sendMessage<typeof res>('LIVE_AUTO_CMD', cmd);
      } catch {
        res = undefined;
      }
      if (res?.snapshot) {
        setLiveAutoSnap(res.snapshot);
      }
      if (!res?.ok) {
        if (cmd.type === 'update_session_overrides') {
          try {
            await mergeLocalRuntimeForActiveStore((existing) => ({
              ...existing,
              sessionOverrides: {
                ...existing.sessionOverrides,
                ...cmd.patch,
              },
            }));
            return true;
          } catch {
            notify('保存本机现场选项失败', true);
            return false;
          }
        }
        notify(res?.error || '中控自动化通道暂未就绪', true);
        return false;
      }
      if (cmd.type === 'toggle_module') {
        const labelMap: Record<LiveAutoModuleKey, string> = {
          autoComment: '自动发评',
          explainCarousel: '自动讲解',
          autoLuckyBag: '自动发福袋',
        };
        notify(`${labelMap[cmd.module]}已${cmd.running ? '开启' : '暂停'}`);
      } else if (cmd.type === 'restart_carousel') {
        notify('已重置轮播游标并重新开始');
      } else if (cmd.type === 'resume_carousel_now') {
        notify('已请求立即恢复自动讲解轮播');
      } else if (cmd.type === 'abort_batch_copy_lucky_bags') {
        notify('已发送中止批量复制指令');
      }
      return true;
    },
    [mergeLocalRuntimeForActiveStore, notify],
  );

  const handleToggleAutoModule = useCallback(
    (mod: LiveAutoModuleKey, next: boolean) => {
      void handleDispatchLiveAutoCmd({ type: 'toggle_module', module: mod, running: next });
    },
    [handleDispatchLiveAutoCmd],
  );

  const handleSaveLiveAutomationConfigPatch = useCallback(
    (patch: LiveAutomationDeepPatch): Promise<void> => {
      const seq = ++configSaveSeqRef.current;
      configSaveInFlightRef.current += 1;

      const run = configSaveChainRef.current
        .catch(() => undefined)
        .then(async () => {
          try {
            const latest = stateRef.current;
            const activeStore = (latest.stores || []).find((s) => s.id === latest.activeStoreId);
            const currentCfg = normalizeLiveAutomationConfig(
              latest.liveAutomationConfig || activeStore?.liveAutomationConfig,
            );
            const nextCfg =
              typeof patch === 'function'
                ? normalizeLiveAutomationConfig(patch(currentCfg))
                : normalizeLiveAutomationConfig({
                    ...currentCfg,
                    dataPanel: patch.dataPanel
                      ? {
                          ...currentCfg.dataPanel,
                          ...patch.dataPanel,
                          alerts: patch.dataPanel.alerts
                            ? {
                                ...DEFAULT_LIVE_DATA_ALERT_CONFIG,
                                ...(currentCfg.dataPanel.alerts || {}),
                                ...patch.dataPanel.alerts,
                              }
                            : currentCfg.dataPanel.alerts,
                        }
                      : currentCfg.dataPanel,
                    autoComment: patch.autoComment
                      ? { ...currentCfg.autoComment, ...patch.autoComment }
                      : currentCfg.autoComment,
                    explainCarousel: patch.explainCarousel
                      ? { ...currentCfg.explainCarousel, ...patch.explainCarousel }
                      : currentCfg.explainCarousel,
                    autoLuckyBag: patch.autoLuckyBag
                      ? { ...currentCfg.autoLuckyBag, ...patch.autoLuckyBag }
                      : currentCfg.autoLuckyBag,
                    commentGroups: patch.commentGroups ?? currentCfg.commentGroups,
                  });
            const nextStores = (latest.stores || []).map((store) =>
              store.id === latest.activeStoreId
                ? { ...store, liveAutomationConfig: nextCfg }
                : store,
            );
            const nextState: AssistantStateBundle = {
              ...latest,
              liveAutomationConfig: nextCfg,
              stores: nextStores,
            };
            stateRef.current = nextState;
            setState(nextState);

            const resp = await sendMessage<{ ok?: boolean; state?: AssistantStateBundle }>(
              'SAVE_STATE',
              nextState,
            );
            if (!resp?.ok) {
              notify('保存失败，请重试', true);
              return;
            }
            if (resp.state) {
              latestAuthoritativeStateRef.current = resp.state;
              if (seq === configSaveSeqRef.current) {
                const merged = mergeIncomingStateWithDraft(resp.state, stateRef.current);
                stateRef.current = merged;
                setState(merged);
              }
            }
          } finally {
            configSaveInFlightRef.current = Math.max(0, configSaveInFlightRef.current - 1);
          }
        });
      configSaveChainRef.current = run;
      return run;
    },
    [notify],
  );

  const handleSaveLocalCommentGroups = useCallback(
    async (groups: AutoCommentGroup[] | null) => {
      const baseCloudVersion = stateRef.current.cloudConfig?.appliedConfigVersion ?? 0;
      let res:
        | {
            ok?: boolean;
            snapshot?: LiveAutoUiSnapshot;
            error?: string;
          }
        | undefined;
      try {
        res = await sendMessage<typeof res>('LIVE_AUTO_CMD', {
          type: 'update_local_comment_groups',
          groups,
          baseCloudVersion,
        } satisfies LiveAutoCommand);
      } catch {
        res = undefined;
      }

      if (res?.snapshot) {
        setLiveAutoSnap(res.snapshot);
      }

      if (!res?.ok) {
        // Offline / live_control tab not connected: fall back to single local write on Side Panel chain
        try {
          await mergeLocalRuntimeForActiveStore((existing) => {
            if (groups === null) {
              const { localCommentGroupsOverride: _removed, ...rest } = existing;
              return rest;
            }
            return {
              ...existing,
              localCommentGroupsOverride: {
                baseCloudVersion,
                groups,
              },
            };
          });
        } catch {
          notify('保存本机发评话术组失败', true);
          return;
        }
      }

      notify(groups === null ? '已恢复云端默认发评话术组' : '已保存本机临时发评话术组');
    },
    [mergeLocalRuntimeForActiveStore, notify],
  );

  const handleOpenCloudAdminAutomation = useCallback(() => {
    const baseUrl = (cloudStatus?.serverUrl || stateRef.current.cloudConfig?.serverUrl || '')
      .trim()
      .replace(/\/+$/, '');
    if (cloudStatus?.loggedIn && baseUrl) {
      const url = `${baseUrl}/#library?tab=liveAutomation`;
      try {
        void chrome.tabs.create({ url });
      } catch {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
      return;
    }
    notify('当前未登录云端，已打开本机临时发评组编辑器');
  }, [cloudStatus?.loggedIn, cloudStatus?.serverUrl, notify]);

  const handleSyncCloudAutomationNow = useCallback(async () => {
    const res = await runSerializedStateAction(
      () =>
        sendMessage<{
          ok: boolean;
          status?: CloudClientStatus;
          state?: AssistantStateBundle;
          error?: string;
        }>('CLOUD_SYNC_NOW'),
      { replaceAuthoritative: true },
    );
    if (res?.ok) {
      if (res.status) setCloudStatus(res.status);
      if (res.state) {
        setWarmupList(
          pickWarmupSuggestions(
            res.state.warmups,
            res.state.faqs,
            [],
            3,
            res.state.idleWarmupConfig.activeWarmupGroup,
          ),
        );
      }
      notify('已同步云端最新定时发评配置');
    } else {
      notify(res?.error || '同步云端定时发评配置失败', true);
    }
  }, [notify]);

  const handleUpdateDataPanelConfig = useCallback(
    (patch: LiveDataPanelDeepPatch) => {
      void handleSaveLiveAutomationConfigPatch({ dataPanel: patch });
    },
    [handleSaveLiveAutomationConfigPatch],
  );

  const handleOpenLiveDataScreen = useCallback(
    (target: 'compass' | 'qianchuan') => {
      const targetRoomId = roomStatus.roomId || liveAggregatedData?.roomId || '';
      if (!targetRoomId) {
        notify('暂未获取到直播间 roomId，请先打开中控台页面', true);
        return;
      }
      void sendMessage<{ ok?: boolean; reused?: boolean; error?: string }>(
        'OPEN_LIVE_DATA_SCREEN',
        {
          target,
          roomId: targetRoomId,
          aavid: activeDataPanelConfig.qianchuanAavid,
        },
      )
        .then((res) => {
          if (res?.ok) {
            const label = target === 'compass' ? '罗盘大屏' : '千川大屏';
            notify(res.reused ? `已复用已打开的${label}标签页` : `已在后台打开${label}`);
          } else {
            notify(res?.error || '打开大屏失败', true);
          }
        })
        .catch(() => {
          notify('打开大屏失败', true);
        });
    },
    [roomStatus.roomId, liveAggregatedData?.roomId, activeDataPanelConfig.qianchuanAavid, notify],
  );

  const handleRefreshLiveAggregatedData = useCallback(() => {
    const targetRoomId = roomStatus.roomId || liveAggregatedData?.roomId || '';
    setLiveDataRefreshing(true);
    void sendMessage<{
      ok?: boolean;
      data?: LiveAggregatedScreenData | null;
      error?: string;
    }>('REFRESH_LIVE_AGGREGATED_DATA', {
      roomId: targetRoomId,
      aavid: activeDataPanelConfig.qianchuanAavid,
    })
      .then((res) => {
        if (res?.data) {
          setLiveAggregatedData(res.data);
          notify(
            res.data.updatedAt
              ? `已同步最新实时数据（${formatClock(res.data.updatedAt)}）`
              : '已刷新实时聚合数据',
          );
        } else if (res && res.ok === false && res.error) {
          notify(res.error, true);
        } else {
          notify('已触发刷新，等待数据回传');
        }
      })
      .catch(() => {
        notify('刷新实时数据失败', true);
      })
      .finally(() => {
        setLiveDataRefreshing(false);
      });
  }, [roomStatus.roomId, liveAggregatedData?.roomId, activeDataPanelConfig.qianchuanAavid, notify]);

  const handleManualExplainFromDataPanel = useCallback(
    (linkIndex: number) => {
      void sendMessage<{
        snapshot?: AutoExplainUiSnapshot;
        error?: string;
        ok?: boolean;
      }>('AUTO_EXPLAIN_COMMAND', { action: 'manual_explain', linkIndex })
        .then((res) => {
          if (res?.snapshot) {
            setAutoExplainSnap(res.snapshot);
            notify(`已触发第 ${linkIndex} 号链接讲解`);
          } else if (res && res.ok === false && res.error) {
            notify(res.error, true);
          }
        })
        .catch(() => {
          notify('触发讲解失败', true);
        });
    },
    [notify],
  );

  const handleAutoExplainCommand = useCallback(
    async (cmd: Record<string, unknown>) => {
      const res = await sendMessage<{
        ok?: boolean;
        snapshot?: AutoExplainUiSnapshot;
        error?: string;
      }>('AUTO_EXPLAIN_COMMAND', cmd);
      if (res?.snapshot) setAutoExplainSnap(res.snapshot);
      else if (res && res.ok === false && res.error) notify(res.error, true);
    },
    [notify],
  );

  const { tagCounts, taggedTotal } = useMemo(() => {
    const counts: Record<string, number> = {};
    let tagged = 0;
    for (const c of comments) {
      if (c.isSystem || c.isAnchor || c.isWarmupAccount) continue;
      if (c.userTags?.length) {
        tagged += 1;
        for (const t of c.userTags) {
          counts[t] = (counts[t] || 0) + 1;
        }
      }
    }
    return { tagCounts: counts, taggedTotal: tagged };
  }, [comments]);

  const { filteredComments, noiseFilteredCount, verdictsById } = useMemo(() => {
    const f = state.filterConfig;
    const warmupTexts = collectAllStoreWarmupTexts(state);
    const map: Record<string, CommentFilterVerdict> = {};
    let noiseCount = 0;
    const list: CommentItem[] = [];
    for (const c of comments) {
      if (f.hideSystem && c.isSystem) continue;
      if (f.hideAnchor && c.isAnchor) continue;
      if (isConsoleMode && selectedTagFilter !== 'ALL') {
        if (selectedTagFilter === '__TAGGED__') {
          if (!c.userTags?.length) continue;
        } else if (!c.userTags?.includes(selectedTagFilter)) {
          continue;
        }
      }
      const verdict = evaluateCommentFilter(c, f, { warmupTexts });
      map[c.id] = verdict;
      if (!verdict.visibleInAdmin) {
        if (verdict.hiddenReason !== '非提问消息') noiseCount += 1;
        if (!showBlocked) continue;
      }
      list.push(c);
    }
    return { filteredComments: list, noiseFilteredCount: noiseCount, verdictsById: map };
  }, [comments, state.filterConfig, showBlocked, isConsoleMode, selectedTagFilter]);

  const isPendingHighIntentComment = (c: CommentItem): boolean =>
    !c.isSystem &&
    !c.isAnchor &&
    !c.isWarmupAccount &&
    nowTick - c.timestamp <= 5 * 60_000 &&
    hasHighIntentTag(c.userTags) &&
    !filledReplies[c.id];

  const pendingHighIntentComments = useMemo(
    () => filteredComments.filter((c) => isPendingHighIntentComment(c)),
    [filteredComments, filledReplies, nowTick],
  );

  const orderedComments = useMemo(() => {
    if (!pinHighIntent || pendingHighIntentComments.length === 0) return filteredComments;
    const hiIds = new Set(pendingHighIntentComments.map((c) => c.id));
    return [
      ...filteredComments.filter((c) => hiIds.has(c.id)),
      ...filteredComments.filter((c) => !hiIds.has(c.id)),
    ];
  }, [filteredComments, pinHighIntent, pendingHighIntentComments]);

  const oldestHighIntentWaitSec = useMemo(() => {
    if (pendingHighIntentComments.length === 0) return 0;
    return Math.max(
      0,
      ...pendingHighIntentComments.map((c) => Math.floor((nowTick - c.timestamp) / 1000)),
    );
  }, [pendingHighIntentComments, nowTick]);

  const filteredLiveProducts = useMemo(() => {
    const q = productSearchQuery.trim().toLowerCase();
    if (!q) return liveProducts;
    return liveProducts.filter(
      (p) =>
        p.title.toLowerCase().includes(q) ||
        p.linkNo.toLowerCase().includes(q) ||
        p.productId.toLowerCase().includes(q),
    );
  }, [liveProducts, productSearchQuery]);

  // Gate 1Hz root nowTick timer strictly to workspace when a live timer/countdown/high-intent badge actually needs it.
  const hasActiveAutoExplainCountdown = Boolean(
    autoExplainSnap?.task &&
      (autoExplainSnap.task.phase === 'holding' ||
        (autoExplainSnap.task.phase === 'countdown' &&
          autoExplainSnap.config.actionMode !== 'manual_only')),
  );
  const needsWorkspaceNowTick =
    page === 'workspace' &&
    ((!isConsoleMode && state.idleWarmupConfig.enabled) ||
      hasActiveAutoExplainCountdown ||
      pendingHighIntentComments.length > 0);

  useEffect(() => {
    if (page === 'workspace') {
      setNowTick(Date.now());
    }
  }, [page, lastInteractionAt]);

  useEffect(() => {
    if (!needsWorkspaceNowTick) return;
    setNowTick(Date.now());
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [needsWorkspaceNowTick]);

  const canAutoSendReply = canUserAutoSendAiReply(cloudStatus?.user);
  const autoSendReplyOn = canAutoSendReply && Boolean(state.llmConfig.autoSendAiReply);

  useEffect(() => {
    if (!autoSendConfirmOpen) return;
    if (!canAutoSendReply) {
      setAutoSendConfirmOpen(false);
      setAutoSendConfirmAck(false);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setAutoSendConfirmOpen(false);
        setAutoSendConfirmAck(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [autoSendConfirmOpen, canAutoSendReply]);

  const threshold = Math.max(
    15,
    Math.min(MAX_IDLE_WARMUP_SECONDS, state.idleWarmupConfig.idleSeconds || 60),
  );
  const idlePct = Math.min(100, Math.round((idleElapsedSec / threshold) * 100));
  const presetMeta = LLM_PRESETS[state.llmConfig.preset] || LLM_PRESETS['opencode-go'];
  const showAdminPane = isConsoleMode || state.roleMode === 'admin' || state.roleMode === 'dual';
  const showWarmupPane = !isConsoleMode && (state.roleMode === 'warmup' || state.roleMode === 'dual');
  const isDualMode = !isConsoleMode && state.roleMode === 'dual';

  if (tabAccess !== 'allowed') {
    return (
      <div className="sp-shell sp-guard-shell">
        <div className="sp-guard-card">
          <span className="sp-guard-badge">仅限抖音与直播中控台</span>
          <strong>
            {tabAccess === 'checking'
              ? '正在识别当前页面...'
              : '请在抖音直播间或直播中控台页面使用插件'}
          </strong>
          <span className="sp-muted">
            {tabAccess === 'checking'
              ? '确认当前标签页是否为 douyin.com 或抖店/百应直播中控台。'
              : '此插件会在 douyin.com 直播间与 fxg/buyin.jinritemai.com 直播中控台自动启用，其他网站不会展示工作台或侧边栏功能。'}
          </span>
          {tabAccess === 'blocked' && (
            <div className="sp-row">
              <button
                type="button"
                className="sp-btn primary"
                onClick={() => void chrome.tabs.create({ url: 'https://live.douyin.com/' })}
              >
                打开抖音直播间
              </button>
              <button
                type="button"
                className="sp-btn"
                onClick={() =>
                  void chrome.tabs.create({
                    url: 'https://fxg.jinritemai.com/ffa/content-tool/live/control',
                  })
                }
              >
                打开直播中控台
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (!initLoaded) {
    return (
      <div className="sp-shell sp-guard-shell">
        <div className="sp-guard-card">
          <span className="sp-guard-badge">正在加载</span>
          <strong>正在读取插件配置...</strong>
          <span className="sp-muted">加载完成后请先确认本次直播工作模式。</span>
        </div>
      </div>
    );
  }

  if (modeGateOpen && !isConsoleMode) {
    const chooseMode = (roleMode: WorkspaceRoleMode) => {
      setModeGateOpen(false);
      handleSwitchRole(roleMode);
    };
    return (
      <div className="sp-shell sp-mode-gate">
        <div className="sp-mode-gate-card">
          <span className="sp-guard-badge">开始前确认工作模式</span>
          <strong>请选择本次直播的工作模式</strong>
          <span className="sp-muted">
            管理员模式和暖场模式使用独立界面与不同按钮标识；双模式会同时展示两个独立分区，方便核对后再填入。
          </span>
          <button
            type="button"
            className="sp-mode-choice admin"
            onClick={() => chooseMode('admin')}
          >
            <span className="sp-mode-choice-icon">答</span>
            <span>
              <strong>管理员 · 答疑模式</strong>
              <small>只处理观众提问、FAQ 和 AI 答疑回复</small>
            </span>
          </button>
          <button
            type="button"
            className="sp-mode-choice warmup"
            onClick={() => chooseMode('warmup')}
          >
            <span className="sp-mode-choice-icon">暖</span>
            <span>
              <strong>暖场 · 提问模式</strong>
              <small>只处理冷场监测、暖场话题与快捷话术</small>
            </span>
          </button>
          <button
            type="button"
            className="sp-mode-choice dual"
            onClick={() => chooseMode('dual')}
          >
            <span className="sp-mode-choice-icon">双</span>
            <span>
              <strong>双模式 · 独立分区</strong>
              <small>同时查看答疑区与暖场区，各区域按钮单独标识</small>
            </span>
          </button>
        </div>
      </div>
    );
  }

  const activeStoreName =
    (state.stores || []).find((s) => s.id === state.activeStoreId)?.name || '默认店铺';

  const requestToggleAutoSendAiReply = (nextVal: boolean) => {
    if (!canAutoSendReply) return;
    if (!nextVal) {
      void persistState(
        {
          ...state,
          llmConfig: {
            ...state.llmConfig,
            autoSendAiReply: false,
          },
        },
        '已关闭自动回复自动发送，恢复仅填入模式',
      );
      return;
    }
    setAutoSendConfirmAck(false);
    setAutoSendConfirmGuardMode(state.llmConfig.autoSendGuardMode || 'faq_and_safe');
    setAutoSendConfirmOpen(true);
  };
  const updateKey = extensionUpdate?.updateAvailable
    ? `${extensionUpdate.appVersion}:${extensionUpdate.latestBuildId || ''}`
    : '';
  const hasPendingUpdate = Boolean(
    extensionUpdate?.updateAvailable && updateKey && dismissedUpdateKey !== updateKey,
  );
  const isConsolePrimaryPage =
    page === 'data' || page === 'automation' || page === 'workspace';
  const showCompactConsoleChrome =
    isConsoleMode && !topMenuExpanded && isConsolePrimaryPage;

  const renderAutoExplain = () => (
    <AutoExplainPanel
      snap={autoExplainSnap}
      products={liveProducts}
      nowTick={nowTick}
      onCommand={handleAutoExplainCommand}
    />
  );

  const renderAudioRecorder = () => (
    <AudioRecorderCard
      recordingState={audioRecState}
      cloudStatus={cloudStatus}
      stores={state.stores}
      activeStoreId={state.activeStoreId}
      onStart={handleStartAudioRecording}
      startSidePanelCapture={startSidePanelCapture}
      stopSidePanelCapture={stopSidePanelCapture}
      toggleSidePanelMute={toggleSidePanelMute}
      sidePanelCanToggleMute={sidePanelCanToggleMute}
      sidePanelCaptureActive={sidePanelCaptureActive}
      onRefreshQuota={handleRefreshAudioQuota}
      onNotify={notify}
    />
  );

  const hasActiveAutoExplain = Boolean(
    autoExplainSnap?.config.enabled ||
      autoExplainSnap?.task ||
      autoExplainSnap?.proposal ||
      autoExplainSnap?.verifyingVision,
  );
  const hasActiveAudioRec =
    audioRecState.phase === 'recording' ||
    audioRecState.phase === 'starting' ||
    audioRecState.phase === 'stopping' ||
    Boolean(audioRecState.lastAlert || audioRecState.lastError);

  return (
    <div className="sp-shell">
      {!showCompactConsoleChrome && (
        <div className="sp-header">
          <span
            className="sp-title"
            style={{
              flex: 1,
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
            title={APP_FULL_TITLE}
          >
            {APP_FULL_TITLE}
          </span>
          <div className="sp-row sp-header-actions">
            <button
              className="sp-btn"
              onClick={() =>
                setPage(
                  page === 'topics'
                    ? isConsoleMode
                      ? lastConsoleTabRef.current
                      : 'workspace'
                    : 'topics',
                )
              }
            >
              话术/知识
            </button>
            <button
              className="sp-btn"
              onClick={() =>
                setPage(
                  page === 'settings'
                    ? isConsoleMode
                      ? lastConsoleTabRef.current
                      : 'workspace'
                    : 'settings',
                )
              }
            >
              设置
            </button>
            <button
              className="sp-btn"
              onClick={() => {
                const nextMode = state.mode === 'standalone' ? 'bridge' : 'standalone';
                void persistState(
                  { ...state, mode: nextMode },
                  nextMode === 'bridge' ? '已切到联动工作台' : '已切到纯插件',
                );
              }}
            >
              {state.mode === 'bridge' ? (bridgeConnected ? '联动在线' : '联动离线') : '纯插件'}
            </button>
            {isConsoleMode && isConsolePrimaryPage && (
              <button
                type="button"
                className="sp-btn sp-collapse-menu-btn"
                aria-expanded={true}
                title="折叠顶部菜单以扩大数据区视野"
                onClick={toggleTopMenuExpanded}
              >
                收起 ▴
              </button>
            )}
          </div>
        </div>
      )}

      <div
        className={`sp-role-wrap ${showCompactConsoleChrome ? 'compact-console' : ''} ${
          isConsoleMode && page === 'workspace' ? 'zkb-console-workspace-top' : ''
        }`}
      >
        {!showCompactConsoleChrome && (
          <div className="sp-row">
            <select
              className="sp-select"
              style={{ flex: 1, padding: '4px 6px', fontSize: 11.5 }}
              value={state.activeStoreId}
              onChange={(e) => void handleSwitchStore(e.target.value)}
            >
              {(state.stores || []).map((s) => (
                <option key={s.id} value={s.id}>
                  🏪 {s.name}
                </option>
              ))}
            </select>
            <label className="sp-row sp-muted" style={{ whiteSpace: 'nowrap' }}>
              <input
                type="checkbox"
                checked={state.autoSwitchStoreByRoom !== false}
                onChange={(e) =>
                  void persistState({ ...state, autoSwitchStoreByRoom: e.target.checked })
                }
              />
              自动切店
            </label>
            {roomStatus.connected && (
              <button
                className="sp-btn"
                style={{ whiteSpace: 'nowrap' }}
                onClick={() => void handleBindRoom()}
              >
                绑当前房
              </button>
            )}
            <span
              className={`sp-tag ${cloudStatus?.loggedIn && cloudStatus.connected ? 'ok' : ''}`}
              style={{ cursor: 'pointer', whiteSpace: 'nowrap' }}
              title="点击配置员工云端自动登录"
              onClick={() => setPage('settings')}
            >
              👤 {cloudStatus?.user?.displayName || state.cloudConfig?.displayName || '未登云端'}
            </span>
          </div>
        )}

        {page === 'workspace' || (isConsoleMode && (page === 'data' || page === 'automation')) ? (
          <>
            {isConsoleMode && (
              <LiveConsoleTopStrip
                data={liveAggregatedData}
                autoSnap={liveAutoSnap}
                activeConsoleTab={activeConsoleTab}
                onSelectTab={handleSelectConsoleTab}
                onToggleModule={handleToggleAutoModule}
                compact={showCompactConsoleChrome}
                storeName={activeStoreName}
                hasPendingUpdate={hasPendingUpdate}
                menuExpanded={topMenuExpanded}
                onToggleMenuExpanded={toggleTopMenuExpanded}
                alertCount={liveDataAlerts.length}
                alertTitle={liveDataAlerts.map((a) => `${a.title}：${a.detail}`).join('；')}
              />
            )}
            {page === 'workspace' && (
              <>
                {isConsoleMode ? (
                  <>
                    <div className="zkb-ws-subbar">
                      <div className="zkb-ws-seg" role="tablist" aria-label="互动答疑子视图">
                        <button
                          type="button"
                          role="tab"
                          aria-selected={consoleSubTab === 'comments'}
                          className={`zkb-ws-seg-btn ${consoleSubTab === 'comments' ? 'active' : ''}`}
                          onClick={() => setConsoleSubTab('comments')}
                        >
                          <span>公屏答疑</span>
                          <span className="zkb-ws-seg-cnt zkb-tabular">{comments.length}</span>
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={consoleSubTab === 'products'}
                          className={`zkb-ws-seg-btn ${consoleSubTab === 'products' ? 'active' : ''}`}
                          onClick={() => setConsoleSubTab('products')}
                        >
                          <span>直播商品</span>
                          <span className="zkb-ws-seg-cnt zkb-tabular">{liveProducts.length}</span>
                        </button>
                      </div>
                      <button
                        type="button"
                        className={`zkb-ws-tools-btn ${consoleDetailsOpen ? 'open' : ''}`}
                        aria-expanded={consoleDetailsOpen}
                        title={`${roomStatus.connected ? '已连接' : '未连接'} · ${roomStatus.roomTitle} · 展开中控状态、讲解调度与直播音频录制`}
                        onClick={() => setConsoleDetailsOpen((v) => !v)}
                      >
                        <span
                          className={`zkb-ws-conn-dot ${roomStatus.connected ? 'connected' : 'offline'}`}
                          aria-hidden="true"
                        />
                        <span>工具</span>
                        {Boolean(autoExplainSnap?.config.enabled) && (
                          <span className="zkb-ws-badge explain" title="讲解调度已开启">
                            讲
                          </span>
                        )}
                        {(audioRecState.phase === 'recording' ||
                          audioRecState.phase === 'starting') && (
                          <span className="zkb-ws-badge rec" title="直播音频录制中">
                            录
                          </span>
                        )}
                        <span className="zkb-ws-chevron" aria-hidden="true">
                          {consoleDetailsOpen ? '▴' : '▾'}
                        </span>
                      </button>
                    </div>

                    {!consoleDetailsOpen && !roomStatus.connected && (
                      <div className="zkb-ws-offline-strip" title={roomStatus.roomTitle}>
                        ⚪ {roomStatus.roomTitle}
                      </div>
                    )}

                    {!consoleDetailsOpen && hasActiveAutoExplain && (
                      <div className="zkb-ws-active-slot">{renderAutoExplain()}</div>
                    )}

                    {!consoleDetailsOpen && hasActiveAudioRec && (
                      <div className="zkb-ws-active-slot">{renderAudioRecorder()}</div>
                    )}

                    {consoleDetailsOpen && (
                      <div className="zkb-ws-tools-drawer">
                        <div className="zkb-ws-console-card">
                          <div className="sp-between">
                            <div className="sp-row wrap" style={{ gap: 4 }}>
                              <span
                                className={`sp-console-pill ${
                                  roomStatus.consoleVideoMode === 'video' ? 'video' : 'no-video'
                                }`}
                              >
                                {roomStatus.consoleVideoMode === 'video' ? '有画面' : '无画面'}
                              </span>
                              <span
                                className={`sp-console-pill ${
                                  state.streamKeepaliveConfig.enabled ? 'video' : ''
                                }`}
                                title={
                                  keepaliveStatus?.lastAction ||
                                  '自动监测「检测到您长时间未操作」弹窗并点「恢复」'
                                }
                              >
                                {!state.streamKeepaliveConfig.enabled
                                  ? '保活关'
                                  : keepaliveStatus?.lastRecoveredAt &&
                                      Date.now() - keepaliveStatus.lastRecoveredAt < 120_000
                                    ? '已自动恢复'
                                    : '防闲置中'}
                              </span>
                            </div>
                            <div className="sp-row" style={{ gap: 4 }}>
                              <button
                                type="button"
                                className="sp-btn xs"
                                title="手动触发检查保护弹窗并发送防闲置心跳"
                                onClick={() =>
                                  void sendMessage('STREAM_KEEPALIVE_CMD', {
                                    action: 'recover_now',
                                  }).then(() =>
                                    notify('已检查保护弹窗并刷新中控台消息/指标'),
                                  )
                                }
                              >
                                点恢复
                              </button>
                              <button
                                type="button"
                                className="sp-btn xs"
                                onClick={() =>
                                  void sendMessage('REFRESH_CONSOLE_DATA').then(() =>
                                    notify('已触发中控台商品与累计指标刷新'),
                                  )
                                }
                              >
                                刷新数据
                              </button>
                            </div>
                          </div>
                          <div className="zkb-ws-room-meta">
                            <span className="zkb-ws-room-name" title={roomStatus.roomTitle}>
                              {roomStatus.connected
                                ? `🟢 ${roomStatus.roomTitle}`
                                : `⚪ ${roomStatus.roomTitle}`}
                            </span>
                            <span className="zkb-tabular">
                              已采 {comments.length} 条 · 商品 {liveProducts.length} 款
                            </span>
                          </div>
                          {liveMetrics ? (
                            <div className="zkb-ws-metrics zkb-tabular">
                              <div>
                                <span>累计成交</span>
                                <strong>
                                  {liveMetrics.cumulativeGmvYuan >= 10_000
                                    ? `¥${(liveMetrics.cumulativeGmvYuan / 10_000).toFixed(2)}万`
                                    : `¥${liveMetrics.cumulativeGmvYuan.toFixed(0)}`}
                                </strong>
                              </div>
                              <div>
                                <span>在线人数</span>
                                <strong>{liveMetrics.onlineUserCount}</strong>
                              </div>
                              <div>
                                <span>观看成交</span>
                                <strong>{liveMetrics.watchPayRatePct.toFixed(2)}%</strong>
                              </div>
                              <div>
                                <span>UV价值</span>
                                <strong>¥{liveMetrics.uvValueYuan.toFixed(2)}</strong>
                              </div>
                            </div>
                          ) : (
                            <div className="sp-muted" style={{ fontSize: 10.5 }}>
                              中控台累计指标采集中...
                            </div>
                          )}
                        </div>
                        {renderAutoExplain()}
                        {renderAudioRecorder()}
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    <div className="sp-role-switch">
                      <button
                        className={`sp-role-btn ${state.roleMode === 'admin' ? 'admin' : ''}`}
                        onClick={() => handleSwitchRole('admin')}
                      >
                        管理员 · 答疑
                      </button>
                      <button
                        className={`sp-role-btn ${state.roleMode === 'warmup' ? 'warmup' : ''}`}
                        onClick={() => handleSwitchRole('warmup')}
                      >
                        暖场 · 提问
                      </button>
                      <button
                        className={`sp-role-btn ${state.roleMode === 'dual' ? 'dual' : ''}`}
                        onClick={() => handleSwitchRole('dual')}
                      >
                        双模式
                      </button>
                    </div>
                    {showAdminPane && liveProducts.length > 0 && (
                      <div className="sp-console-subtabs" style={{ marginTop: 2 }}>
                        <button
                          className={`sp-console-subtab ${consoleSubTab === 'comments' ? 'active' : ''}`}
                          onClick={() => setConsoleSubTab('comments')}
                        >
                          公屏答疑
                        </button>
                        <button
                          className={`sp-console-subtab ${consoleSubTab === 'products' ? 'active' : ''}`}
                          onClick={() => setConsoleSubTab('products')}
                        >
                          直播商品 ({liveProducts.length})
                        </button>
                      </div>
                    )}
                    {renderAudioRecorder()}
                    <div className="sp-room">
                      <span>
                        {roomStatus.connected
                          ? `🟢 ${roomStatus.roomTitle}`
                          : `⚪ ${roomStatus.roomTitle}`}
                      </span>
                      <span>
                        {keepaliveStatus && keepaliveStatus.pausedDurationSec > 0
                          ? `暂停 ${keepaliveStatus.pausedDurationSec}s · `
                          : ''}
                        {`静默 ${idleElapsedSec}s / ${threshold}s`}
                      </span>
                    </div>
                  </>
                )}
              </>
            )}
          </>
        ) : (
          <div className="sp-between">
            <strong>{page === 'topics' ? '话题导出、知识库与高频转暖场' : '多平台 AI、防断流与屏蔽设置'}</strong>
            <button
              className="sp-btn"
              onClick={() =>
                setPage(isConsoleMode ? lastConsoleTabRef.current : 'workspace')
              }
            >
              {isConsoleMode ? '← 返回中控' : '← 返回工作区'}
            </button>
          </div>
        )}
      </div>

      {toast && <div className={`sp-toast ${toast.err ? 'err' : ''}`}>{toast.msg}</div>}
      {remoteAlert && (
        <div
          className={`sp-remote-alert ${remoteAlert.level === 'warning' ? 'warning' : ''} ${
            remoteAlert.displayMode === 'fullscreen_danmaku' ? 'danmaku' : ''
          }`}
        >
          <div className="sp-between">
            <span className="sp-tag amber">
              {remoteAlert.displayMode === 'fullscreen_danmaku' ? '顶部弹幕提醒' : '后台强提醒'}
            </span>
            <button className="sp-btn" onClick={() => setRemoteAlert(null)}>
              我已知悉
            </button>
          </div>
          <div className="sp-remote-alert-msg">{remoteAlert.message}</div>
          <div className="sp-muted">来自：{remoteAlert.from}</div>
        </div>
      )}
      {hasPendingUpdate && !showCompactConsoleChrome && extensionUpdate && (
        <div className="sp-update-bar">
          <div>
            <strong>
              发现新版插件 v{extensionUpdate.appVersion}
            </strong>
            <span>{extensionUpdate.releaseNotes}</span>
          </div>
          <div className="sp-update-actions">
            <button
              type="button"
              className="sp-btn primary"
              onClick={async () => {
                const res = await sendMessage<{ ok: boolean; error?: string }>(
                  'DOWNLOAD_EXTENSION_UPDATE',
                );
                if (res?.ok) {
                  notify('已开始下载最新插件包，解压覆盖后在扩展页点击“重新加载”');
                } else {
                  notify(res?.error || '下载更新包失败', true);
                }
              }}
            >
              下载更新包
            </button>
            <button
              type="button"
              className="sp-update-dismiss"
              aria-label="本次隐藏更新提示"
              title="本次隐藏更新提示"
              onClick={() => setDismissedUpdateKey(updateKey)}
            >
              ×
            </button>
          </div>
        </div>
      )}

      <div
        className={`sp-body ${
          isConsoleMode && (page === 'data' || page === 'automation' || page === 'workspace')
            ? 'zkb-body-dark'
            : ''
        } ${isConsoleMode && page === 'workspace' ? 'zkb-workspace-body' : ''}`}
      >
        {isConsoleMode && page === 'data' && (
          <LiveDataPanel
            data={liveAggregatedData}
            products={liveProducts}
            config={activeDataPanelConfig}
            roomId={roomStatus.roomId}
            refreshing={liveDataRefreshing}
            alerts={liveDataAlerts}
            productHistoryRef={productHistoryRef}
            productHistoryRoomRef={productHistoryRoomRef}
            onUpdateDataPanelConfig={handleUpdateDataPanelConfig}
            onOpenScreen={handleOpenLiveDataScreen}
            onRefreshNow={handleRefreshLiveAggregatedData}
            onManualExplain={handleManualExplainFromDataPanel}
          />
        )}

        {isConsoleMode && page === 'automation' && (
          <LiveAutomationPanel
            key={activeStoreIdKey}
            config={activeLiveAutomationConfig}
            runtime={activeLocalRuntime}
            snap={liveAutoSnap}
            products={liveProducts}
            cloudStatus={cloudStatus}
            onDispatchCmd={handleDispatchLiveAutoCmd}
            onSaveConfigPatch={handleSaveLiveAutomationConfigPatch}
            onSaveLocalCommentGroups={handleSaveLocalCommentGroups}
            onOpenCloudAdminAutomation={handleOpenCloudAdminAutomation}
            onSyncCloudNow={cloudStatus?.loggedIn ? handleSyncCloudAutomationNow : undefined}
          />
        )}

        {page === 'workspace' && showAdminPane && consoleSubTab === 'products' && (() => {
          const q = productSearchQuery.trim().toLowerCase();
          return (
            <>
              <div className="sp-row">
                <input
                  className="sp-input"
                  placeholder="搜链接编号 / 商品标题 / 商品ID..."
                  value={productSearchQuery}
                  onChange={(e) => setProductSearchQuery(e.target.value)}
                />
                {q && (
                  <button
                    className="sp-btn"
                    style={{ whiteSpace: 'nowrap' }}
                    onClick={() => setProductSearchQuery('')}
                  >
                    清空
                  </button>
                )}
                <button
                  className="sp-btn primary"
                  style={{ whiteSpace: 'nowrap' }}
                  onClick={() =>
                    void sendMessage(
                      isConsoleMode ? 'REFRESH_CONSOLE_DATA' : 'SYNC_CLOUD_LIVE_PRODUCTS',
                    ).then(() => notify('已同步最新直播商品'))
                  }
                >
                  刷新
                </button>
              </div>
              <div className="sp-between sp-muted">
                <span>
                  {q
                    ? `匹配 ${filteredLiveProducts.length} / ${liveProducts.length} 款直播商品`
                    : `共 ${liveProducts.length} 款直播商品（已全部展示）`}
                </span>
              </div>
              {filteredLiveProducts.map((p) => (
                <div key={`${p.productId}_${p.linkIndex}`} className="sp-console-product">
                  {p.thumbnailUrl && <img src={p.thumbnailUrl} alt={p.title} loading="lazy" />}
                  <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <div className="sp-row wrap">
                      <span className="sp-tag q">{p.linkNo}</span>
                      {p.isExplaining && <span className="sp-tag ok">讲解中</span>}
                      {autoExplainSnap?.config.defaultMainLinkIndex === p.linkIndex && (
                        <span className="sp-tag q">默认主讲</span>
                      )}
                      {(autoExplainSnap?.refCountByLink[p.linkIndex] || 0) > 0 && (
                        <span className="sp-tag amber">
                          实拍{autoExplainSnap?.refCountByLink[p.linkIndex]}张
                        </span>
                      )}
                      {p.payOrderNum > 0 && <span className="sp-tag amber">售{p.payOrderNum}单</span>}
                    </div>
                    <div style={{ fontSize: 11.5, fontWeight: 600 }}>{p.title}</div>
                    <div className="sp-muted">
                      到手价 {p.minPriceYuan > 0 ? `¥${p.minPriceYuan}` : '-'} · 成交 ¥
                      {p.payOrderGmvYuan.toFixed(0)} · ID:{p.productId.slice(-6)}
                    </div>
                    <div className="sp-row wrap" style={{ gap: 4 }}>
                      <button
                        className="sp-btn xs success"
                        onClick={() =>
                          void handleFill(
                            `${p.linkNo}【${p.title.slice(0, 14)}】当前直播间到手价 ¥${p.minPriceYuan}，可点击下方小黄车查看规格细节哦`,
                            undefined,
                            'product',
                            false,
                          )
                        }
                      >
                        引用到回复框
                      </button>
                      {isConsoleMode && (
                        <>
                          <button
                            type="button"
                            className={`sp-btn xs ${p.isExplaining ? '' : 'primary'}`}
                            disabled={Boolean(p.isExplaining)}
                            onClick={() =>
                              void sendMessage<{ snapshot?: AutoExplainUiSnapshot; error?: string; ok?: boolean }>(
                                'AUTO_EXPLAIN_COMMAND',
                                { action: 'manual_explain', linkIndex: p.linkIndex },
                              ).then((res) => {
                                if (res?.snapshot) setAutoExplainSnap(res.snapshot);
                                else if (res && res.ok === false && res.error) notify(res.error, true);
                              })
                            }
                          >
                            {p.isExplaining ? '讲解中' : '讲解'}
                          </button>
                          <button
                            type="button"
                            className={`sp-btn xs ${autoExplainSnap?.config.defaultMainLinkIndex === p.linkIndex ? 'amber' : ''}`}
                            onClick={() => {
                              const isDef =
                                autoExplainSnap?.config.defaultMainLinkIndex === p.linkIndex;
                              void sendMessage<{ snapshot?: AutoExplainUiSnapshot }>(
                                'AUTO_EXPLAIN_COMMAND',
                                {
                                  action: 'set_default_main',
                                  linkIndex: isDef ? null : p.linkIndex,
                                },
                              ).then((res) => {
                                if (res?.snapshot) setAutoExplainSnap(res.snapshot);
                              });
                            }}
                          >
                            {autoExplainSnap?.config.defaultMainLinkIndex === p.linkIndex
                              ? '已设主讲'
                              : '设默认'}
                          </button>
                          <button
                            type="button"
                            className="sp-btn xs"
                            onClick={() =>
                              void sendMessage<{ snapshot?: AutoExplainUiSnapshot }>(
                                'AUTO_EXPLAIN_COMMAND',
                                { action: 'capture_ref', linkIndex: p.linkIndex },
                              ).then((res) => {
                                if (res?.snapshot) {
                                  setAutoExplainSnap(res.snapshot);
                                  notify(`已保存 ${p.linkNo} 实拍参考图`);
                                }
                              })
                            }
                          >
                            截帧参考
                          </button>
                          <button
                            type="button"
                            className={`sp-btn xs ${autoExplainSnap?.config.visualNotesByLink?.[p.linkIndex] ? 'amber' : ''}`}
                            onClick={() => {
                              const cur =
                                autoExplainSnap?.config.visualNotesByLink?.[p.linkIndex] || '';
                              const val = window.prompt(
                                `设置 ${p.linkNo} 外观区分特征（如：圆拱顶+竖条镂空篮 / 平顶4圆钩+双层白面抽屉）：`,
                                cur,
                              );
                              if (val !== null) {
                                void sendMessage<{ snapshot?: AutoExplainUiSnapshot }>(
                                  'AUTO_EXPLAIN_COMMAND',
                                  {
                                    action: 'set_visual_note',
                                    linkIndex: p.linkIndex,
                                    note: val,
                                  },
                                ).then((res) => {
                                  if (res?.snapshot) {
                                    setAutoExplainSnap(res.snapshot);
                                    notify(`已更新 ${p.linkNo} 外观特征`);
                                  }
                                });
                              }
                            }}
                          >
                            {autoExplainSnap?.config.visualNotesByLink?.[p.linkIndex]
                              ? '改特征'
                              : '填特征'}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              ))}
              {liveProducts.length === 0 && (
                <div className="sp-card sp-muted">
                  暂未获取到中控台直播商品，请确认中控台“直播商品”已加载后点击上方刷新。
                </div>
              )}
              {liveProducts.length > 0 && filteredLiveProducts.length === 0 && (
                <div className="sp-card sp-muted">未找到匹配「{productSearchQuery}」的商品。</div>
              )}
            </>
          );
        })()}

        {page === 'workspace' && showAdminPane && consoleSubTab === 'comments' && (
          <>
            {isDualMode && (
              <div className="sp-mode-heading admin">
                <strong>管理员 · 答疑区</strong>
                <span>仅显示观众问题、FAQ 与答疑回复，按钮统一标注“填入答疑”</span>
              </div>
            )}
            <div className="sp-between zkb-ws-toolbar">
              <div className="sp-row wrap" style={{ gap: 4 }}>
                <select
                  className="sp-select"
                  style={{ width: 132, padding: '4px 6px', fontSize: 11.5 }}
                  value={state.llmConfig.autoDraftMode}
                  onChange={(e) => {
                    const val = e.target.value as AutoDraftMode;
                    void persistState({
                      ...state,
                      llmConfig: {
                        ...state.llmConfig,
                        autoDraftMode: val,
                        autoDraftUnmatched: val !== 'off',
                      },
                    });
                  }}
                >
                  <option value="all_questions">自动AI: 提问+追问</option>
                  <option value="all_buyer">自动AI: 全部有效买家</option>
                  <option value="unmatched">自动AI: 仅未命中</option>
                  <option value="off">自动AI: 关闭</option>
                </select>
                <button
                  type="button"
                  className="sp-btn xs"
                  disabled={backfillBusy}
                  title="立即给最近未生成 AI 建议的买家提问/追问排入自动分析队列"
                  onClick={() => triggerBackfillAutoAi(false)}
                >
                  {backfillBusy ? '排队中...' : '补分析'}
                </button>
                {isConsoleMode &&
                  (canAutoSendReply ? (
                    <button
                      type="button"
                      className={`sp-autosend-pill ${autoSendReplyOn ? 'on' : ''}`}
                      title={
                        autoSendReplyOn
                          ? '已开启中控台自动回复填入并发送（仅对45秒内新评论生效，人工输入或验证码时自动避让）；点击切回仅填入'
                          : '当前默认仅填入不自动发送；管理员已授权，点击可开启中控台自动回复填入并发送'
                      }
                      onClick={() => requestToggleAutoSendAiReply(!autoSendReplyOn)}
                    >
                      {autoSendReplyOn ? '⚡ 自动发:开' : '仅填入'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="sp-autosend-pill locked"
                      disabled
                      title="默认关闭仅填入；需管理员在云端后台「团队账号管理」为该员工开启「允许自动回复自动填入发送」权限"
                    >
                      🔒 自动发(需授权)
                    </button>
                  ))}
              </div>
              <button
                type="button"
                className={`sp-btn xs zkb-ws-filter-btn ${filterDrawerOpen ? 'open' : ''}`}
                aria-expanded={filterDrawerOpen}
                onClick={() => setFilterDrawerOpen((v) => !v)}
              >
                筛选
                {noiseFilteredCount > 0 || state.filterConfig.questionOnly
                  ? `(${noiseFilteredCount > 0 ? `屏${noiseFilteredCount}` : '仅问'})`
                  : ''}{' '}
                {filterDrawerOpen ? '▴' : '▾'}
              </button>
            </div>

            {filterDrawerOpen && (
              <div className="sp-filter-drawer">
                {noiseFilteredCount > 0 && (
                  <label className="sp-row sp-muted">
                    <input
                      type="checkbox"
                      checked={showBlocked}
                      onChange={(e) => setShowBlocked(e.target.checked)}
                    />
                    显屏蔽({noiseFilteredCount})
                  </label>
                )}
                <label className="sp-row sp-muted">
                  <input
                    type="checkbox"
                    checked={state.filterConfig.questionOnly}
                    onChange={(e) =>
                      void persistState({
                        ...state,
                        filterConfig: { ...state.filterConfig, questionOnly: e.target.checked },
                      })
                    }
                  />
                  只看提问
                </label>
                <label className="sp-row sp-muted">
                  <input
                    type="checkbox"
                    checked={pinHighIntent}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setPinHighIntent(next);
                      try {
                        window.localStorage.setItem('jjzl_pin_high_intent', next ? '1' : '0');
                      } catch {
                        // ignore
                      }
                    }}
                  />
                  高意向置顶
                </label>
                <label className="sp-row sp-muted">
                  <input
                    type="checkbox"
                    checked={highIntentSound}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setHighIntentSound(next);
                      highIntentSoundRef.current = next;
                      try {
                        window.localStorage.setItem('jjzl_high_intent_sound', next ? '1' : '0');
                      } catch {
                        // ignore
                      }
                      if (next) playHighIntentChime();
                    }}
                  />
                  🔔 抢单音
                </label>
                {isConsoleMode && (
                  <>
                    <label className="sp-row sp-muted">
                      <input
                        type="checkbox"
                        checked={replyToCommentEnabled}
                        onChange={(e) => setReplyToCommentEnabled(e.target.checked)}
                      />
                      点选@买家
                    </label>
                    <label className="sp-row sp-muted">
                      <input
                        type="checkbox"
                        checked={autoKeepLatestEnabled}
                        onChange={(e) => {
                          const next = e.target.checked;
                          setAutoKeepLatestEnabled(next);
                          void sendMessage('SET_AUTO_KEEP_LATEST', { enabled: next });
                        }}
                      />
                      展开新消息
                    </label>
                  </>
                )}
              </div>
            )}

            {autoAiQueue?.lastDiagnostic && (
              <div className="sp-diag-banner">
                <span>⚠️ {autoAiQueue.lastDiagnostic.message}</span>
                <div className="sp-row">
                  {autoAiQueue.lastDiagnostic.code === 'no_api_key' ? (
                    <button
                      type="button"
                      className="sp-btn xs primary"
                      onClick={() => setPage('settings')}
                    >
                      去配置
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="sp-btn xs primary"
                      onClick={() => triggerBackfillAutoAi(false)}
                    >
                      重试
                    </button>
                  )}
                </div>
              </div>
            )}

            {isConsoleMode && (taggedTotal > 0 || selectedTagFilter !== 'ALL') && (
              <div className="sp-chips zkb-ws-chips">
                <button
                  type="button"
                  className={`sp-chip ${selectedTagFilter === 'ALL' ? 'active' : ''}`}
                  onClick={() => setSelectedTagFilter('ALL')}
                >
                  全部
                </button>
                {taggedTotal > 0 && (
                  <button
                    type="button"
                    className={`sp-chip ${selectedTagFilter === '__TAGGED__' ? 'active' : ''}`}
                    onClick={() =>
                      setSelectedTagFilter(
                        selectedTagFilter === '__TAGGED__' ? 'ALL' : '__TAGGED__',
                      )
                    }
                  >
                    有标签({taggedTotal})
                  </button>
                )}
                {KNOWN_BUYER_TAG_LABELS.filter(
                  (lbl) => (tagCounts[lbl] || 0) > 0 || selectedTagFilter === lbl,
                ).map((lbl) => (
                  <button
                    key={lbl}
                    type="button"
                    className={`sp-chip ${selectedTagFilter === lbl ? 'active' : ''}`}
                    onClick={() => setSelectedTagFilter(selectedTagFilter === lbl ? 'ALL' : lbl)}
                  >
                    {tagCounts[lbl] ? `${lbl}(${tagCounts[lbl]})` : lbl}
                  </button>
                ))}
              </div>
            )}

            {autoAiQueue && (autoAiQueue.processingCommentId || autoAiQueue.pendingCount > 0) && (
              <div className="sp-subbox zkb-ws-queue-strip">
                <div className="sp-between">
                  <span className="sp-tag q">
                    ⏳ 自动AI队列 · {autoAiQueue.processingCommentId ? '正在分析 1 条' : '准备中'}
                    {autoAiQueue.pendingCount > 0 ? ` · 排队 ${autoAiQueue.pendingCount} 条` : ''}
                  </span>
                  <span className="sp-muted zkb-tabular">
                    间隔 {(autoAiQueue.spacingMs / 1000).toFixed(1)}s 陆续出结果
                  </span>
                </div>
              </div>
            )}

            {pendingHighIntentComments.length > 0 && (
              <div className={`sp-hi-banner ${oldestHighIntentWaitSec >= 25 ? 'urgent' : ''}`}>
                <span className="zkb-tabular">
                  🔥 待抢单 ({pendingHighIntentComments.length}) · 最久 {oldestHighIntentWaitSec}s
                  {oldestHighIntentWaitSec >= 25 ? ' · 快回复' : ''}
                </span>
                <div className="sp-row">
                  <button
                    type="button"
                    className="sp-btn xs"
                    title={highIntentSound ? '关闭抢单提示音' : '开启抢单提示音'}
                    onClick={() => {
                      const next = !highIntentSound;
                      setHighIntentSound(next);
                      highIntentSoundRef.current = next;
                      try {
                        window.localStorage.setItem('jjzl_high_intent_sound', next ? '1' : '0');
                      } catch {
                        // ignore
                      }
                    }}
                  >
                    {highIntentSound ? '🔊' : '🔇'}
                  </button>
                  <button
                    type="button"
                    className={`sp-btn xs ${pinHighIntent ? 'amber' : ''}`}
                    onClick={() => {
                      const next = !pinHighIntent;
                      setPinHighIntent(next);
                      try {
                        window.localStorage.setItem('jjzl_pin_high_intent', next ? '1' : '0');
                      } catch {
                        // ignore
                      }
                    }}
                  >
                    {pinHighIntent ? '已置顶' : '置顶抢单'}
                  </button>
                </div>
              </div>
            )}

            {filteredComments.length === 0 && (
              <div className="sp-card zkb-cmt-empty sp-muted">
                等待符合过滤规则的观众提问...（已屏蔽的扣1/已拍等仍会采集保存）
              </div>
            )}

            {orderedComments.slice(0, 50).map((c) => {
              const verdict = verdictsById[c.id];
              const pendingHi = isPendingHighIntentComment(c);
              const hiWaitSec = pendingHi ? Math.max(0, Math.floor((nowTick - c.timestamp) / 1000)) : 0;
              const hiOverdue = pendingHi && hiWaitSec >= 25;
              const ctx = extractUserContext(
                c,
                historyWithReplies,
                state.llmConfig.contextWindowSize || 5,
              );
              const matches = matchFaqs(c.text, state.faqs, 1);
              const aiDrafts = draftsByComment[c.id] || [];
              const activeDraftIdx = Math.min(
                draftIndexByComment[c.id] || 0,
                Math.max(0, aiDrafts.length - 1),
              );
              const activeAiReply = aiDrafts[activeDraftIdx] || '';
              const isAutoProcessing = autoAiQueue?.processingCommentId === c.id;
              const queuePos = autoAiQueue ? autoAiQueue.queuedCommentIds.indexOf(c.id) : -1;
              const primaryFillLabel =
                isConsoleMode && replyToCommentEnabled ? '点选并填入' : '填入答疑';
              const faqExpanded = Boolean(expandedFaqIds[c.id]);
              const moreOpen = openMoreMenuId === c.id;
              const editingThisMemory = memoryEditState?.commentId === c.id;
              return (
                <div
                  key={c.id}
                  className={`sp-card zkb-cmt-card ${c.isQuestion ? 'question' : ''} ${
                    hiOverdue ? 'hi-overdue' : pendingHi ? 'hi-priority' : ''
                  } ${filledReplies[c.id] ? 'is-filled' : ''}`}
                >
                  <div className="zkb-cmt-head">
                    <div className="zkb-cmt-meta">
                      <strong className="zkb-cmt-author" title={c.author}>
                        {c.author}
                      </strong>
                      {(c.userTags || []).map((tag) => {
                        const meta = getBuyerTagMeta(tag);
                        return (
                          <span key={tag} className={`sp-tag tone-${meta.tone}`}>
                            {tag}
                          </span>
                        );
                      })}
                      {c.isQuestion && !c.isWarmupAccount && (c.userTags || []).length === 0 && (
                        <span className="sp-tag q">问</span>
                      )}
                      {pendingHi && (
                        <span className={`zkb-cmt-wait zkb-tabular ${hiOverdue ? 'overdue' : ''}`}>
                          {hiOverdue ? `超时 ${hiWaitSec}s` : `抢单 ${hiWaitSec}s`}
                        </span>
                      )}
                      {filledReplies[c.id] && <span className="sp-tag ok">已填入</span>}
                      {isAutoProcessing && <span className="sp-tag q">⏳ AI分析中</span>}
                      {!isAutoProcessing && queuePos >= 0 && (
                        <span className="sp-tag amber">⏳ 队列 #{queuePos + 1}</span>
                      )}
                      {verdict && !verdict.visibleInAdmin && (
                        <span className="sp-tag amber">{verdict.hiddenReason}</span>
                      )}
                    </div>
                    <span className="zkb-cmt-time zkb-tabular">{formatClock(c.timestamp)}</span>
                  </div>
                  <div className="sp-comment-text zkb-cmt-text">{c.text}</div>

                  {ctx.length > 0 && (
                    <div
                      className="sp-ctx zkb-cmt-ctx"
                      title={`前文(${ctx.length}条)：${ctx[ctx.length - 1].text}${ctx[ctx.length - 1].reply ? ` → ${ctx[ctx.length - 1].reply}` : ''}`}
                    >
                      前文{ctx.length > 1 ? `(${ctx.length})` : ''}：{ctx[ctx.length - 1].text}
                      {ctx[ctx.length - 1].reply ? ` → ${ctx[ctx.length - 1].reply}` : ''}
                    </div>
                  )}

                  {activeAiReply ? (() => {
                    const autoSendSafety =
                      isConsoleMode && autoSendReplyOn && !filledReplies[c.id]
                        ? evaluateAutoSendReplySafety({
                            commentText: c.text,
                            replyText: activeAiReply,
                            faqScore: matches[0]?.score,
                            guardMode: state.llmConfig.autoSendGuardMode,
                          })
                        : null;
                    return (
                    <>
                      <div className="zkb-cmt-reply">
                        <div className="zkb-cmt-reply-text">{activeAiReply}</div>
                        <div className="zkb-cmt-reply-foot">
                          <div className="zkb-cmt-reply-src">
                            <span className="zkb-cmt-src-label">
                              {ctx.length > 0 ? 'AI上下文' : 'AI建议'}
                            </span>
                            {autoSendSafety && !autoSendSafety.allowed && (
                              <span
                                className="sp-tag amber"
                                title={autoSendSafety.reason}
                              >
                                ⚠️ 转人工确认
                              </span>
                            )}
                            {matches[0] && (
                              <button
                                type="button"
                                className="zkb-cmt-faq-link"
                                title={`参考 FAQ：${matches[0].faq.question}`}
                                aria-expanded={faqExpanded}
                                onClick={() =>
                                  setExpandedFaqIds((prev) =>
                                    pruneRecordMap(
                                      { ...prev, [c.id]: !faqExpanded },
                                      getActiveCommentIdSet(),
                                    ),
                                  )
                                }
                              >
                                FAQ {Math.round(matches[0].score * 100)}% {faqExpanded ? '▴' : '▾'}
                              </button>
                            )}
                          </div>
                          <div className="zkb-cmt-reply-actions">
                            {aiDrafts.length > 1 && (
                              <button
                                type="button"
                                className="sp-btn xs"
                                onClick={() =>
                                  setDraftIndexByComment((prev) =>
                                    pruneRecordMap(
                                      {
                                        ...prev,
                                        [c.id]: (activeDraftIdx + 1) % aiDrafts.length,
                                      },
                                      getActiveCommentIdSet(),
                                    ),
                                  )
                                }
                                title="切换模型生成的另一版答复"
                              >
                                换一版 {activeDraftIdx + 1}/{aiDrafts.length}
                              </button>
                            )}
                            <button
                              type="button"
                              className="sp-btn xs"
                              onClick={() => {
                                setComposerText(activeAiReply);
                                setActiveCommentId(c.id);
                                setEditedAiOrigin({
                                  commentId: c.id,
                                  question: c.text,
                                  originalReply: activeAiReply,
                                });
                              }}
                            >
                              微调
                            </button>
                            <button
                              type="button"
                              className="sp-btn xs"
                              title="更多操作（直填/重草/+暖场/纠错记住）"
                              aria-expanded={moreOpen}
                              onClick={() =>
                                setOpenMoreMenuId(moreOpen ? null : c.id)
                              }
                            >
                              ···
                            </button>
                            <button
                              type="button"
                              className="sp-btn xs success zkb-cmt-fill-btn"
                              onClick={() => void handleFill(activeAiReply, c.id, 'ai')}
                            >
                              {primaryFillLabel}
                            </button>
                          </div>
                        </div>
                      </div>
                      {matches[0] && faqExpanded && (
                        <div className="zkb-cmt-faq-compare">
                          <div className="zkb-cmt-reply-text">{matches[0].faq.answer}</div>
                          <div className="zkb-cmt-reply-foot">
                            <span className="zkb-cmt-src-label is-faq">
                              参考 FAQ · {Math.round(matches[0].score * 100)}%
                            </span>
                            <div className="zkb-cmt-reply-actions">
                              <button
                                type="button"
                                className="sp-btn xs"
                                onClick={() => {
                                  setComposerText(matches[0].faq.answer);
                                  setActiveCommentId(c.id);
                                }}
                              >
                                微调
                              </button>
                              <button
                                type="button"
                                className="sp-btn xs"
                                onClick={() =>
                                  void handleFill(matches[0].faq.answer, c.id, 'faq')
                                }
                              >
                                改用此FAQ
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </>
                    );
                  })() : matches[0] ? (
                    <div className="zkb-cmt-reply is-faq">
                      <div className="zkb-cmt-reply-text">{matches[0].faq.answer}</div>
                      <div className="zkb-cmt-reply-foot">
                        <div className="zkb-cmt-reply-src">
                          <span className="zkb-cmt-src-label is-faq">
                            FAQ · {Math.round(matches[0].score * 100)}%
                          </span>
                          <button
                            type="button"
                            className="sp-btn xs primary zkb-cmt-ai-btn"
                            disabled={loadingCommentId === c.id || isAutoProcessing}
                            onClick={() => void handleAiDraft(c)}
                          >
                            {loadingCommentId === c.id || isAutoProcessing
                              ? 'AI分析中...'
                              : queuePos >= 0
                                ? '⚡ 插队AI'
                                : '✨ AI 起草'}
                          </button>
                        </div>
                        <div className="zkb-cmt-reply-actions">
                          <button
                            type="button"
                            className="sp-btn xs"
                            onClick={() => {
                              setComposerText(matches[0].faq.answer);
                              setActiveCommentId(c.id);
                            }}
                          >
                            微调
                          </button>
                          <button
                            type="button"
                            className="sp-btn xs"
                            title="更多操作（直填/+暖场/纠错记住）"
                            aria-expanded={moreOpen}
                            onClick={() =>
                              setOpenMoreMenuId(moreOpen ? null : c.id)
                            }
                          >
                            ···
                          </button>
                          <button
                            type="button"
                            className="sp-btn xs success zkb-cmt-fill-btn"
                            onClick={() => void handleFill(matches[0].faq.answer, c.id, 'faq')}
                          >
                            {primaryFillLabel}
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="zkb-cmt-empty-actions">
                      <button
                        type="button"
                        className="sp-btn xs primary zkb-cmt-ai-btn"
                        disabled={loadingCommentId === c.id || isAutoProcessing}
                        onClick={() => void handleAiDraft(c)}
                      >
                        {loadingCommentId === c.id || isAutoProcessing
                          ? 'AI分析中...'
                          : queuePos >= 0
                            ? '⚡ 立即插队起草'
                            : '✨ AI 起草'}
                      </button>
                      <button
                        type="button"
                        className="sp-btn xs"
                        aria-expanded={moreOpen}
                        onClick={() => setOpenMoreMenuId(moreOpen ? null : c.id)}
                      >
                        更多 ···
                      </button>
                    </div>
                  )}

                  {moreOpen && (
                    <div className="sp-more-menu">
                      {isConsoleMode && replyToCommentEnabled && (activeAiReply || matches[0]) && (
                        <button
                          type="button"
                          className="sp-btn xs"
                          onClick={() => {
                            const txt = activeAiReply || matches[0]?.faq.answer || '';
                            if (txt) {
                              void handleFill(
                                txt,
                                c.id,
                                activeAiReply ? 'ai' : 'faq',
                                false,
                              );
                            }
                            setOpenMoreMenuId(null);
                          }}
                        >
                          直填(不@)
                        </button>
                      )}
                      {activeAiReply && (
                        <button
                          type="button"
                          className="sp-btn xs"
                          disabled={loadingCommentId === c.id || isAutoProcessing}
                          onClick={() => {
                            setOpenMoreMenuId(null);
                            void handleAiDraft(c);
                          }}
                        >
                          🔄 重新起草
                        </button>
                      )}
                      {isConsoleMode && (
                        <button
                          type="button"
                          className="sp-btn xs"
                          onClick={() => {
                            setOpenMoreMenuId(null);
                            void handleSelectComment(c);
                          }}
                        >
                          点选提问
                        </button>
                      )}
                      <button
                        type="button"
                        className="sp-btn xs amber"
                        onClick={() => {
                          setOpenMoreMenuId(null);
                          void handleAddQuestionToWarmup(c.text, c.topics);
                        }}
                      >
                        +加暖场
                      </button>
                      <button
                        type="button"
                        className="sp-btn xs primary"
                        onClick={() => {
                          setOpenMoreMenuId(null);
                          setMemoryEditState({
                            commentId: c.id,
                            question: c.text,
                            wrongAnswer: activeAiReply || matches[0]?.faq.answer || '',
                            preferredAnswer: activeAiReply || matches[0]?.faq.answer || '',
                          });
                        }}
                      >
                        ✏️ 纠错记住
                      </button>
                    </div>
                  )}

                  {editingThisMemory && memoryEditState && (
                    <div className="sp-subbox zkb-cmt-memory">
                      <div className="sp-between">
                        <span className="sp-tag q">✏️ 教 AI 记住本店标准答法</span>
                        <button
                          type="button"
                          className="sp-btn xs"
                          onClick={() => setMemoryEditState(null)}
                        >
                          取消
                        </button>
                      </div>
                      <textarea
                        className="sp-textarea"
                        style={{ minHeight: 42 }}
                        value={memoryEditState.preferredAnswer}
                        onChange={(e) =>
                          setMemoryEditState({
                            ...memoryEditState,
                            preferredAnswer: e.target.value,
                          })
                        }
                        placeholder="写下以后遇到同类问题 AI 必须怎么回答..."
                      />
                      <div className="sp-between">
                        <span className="sp-muted">保存后会进本店永久规则，云端登录可同步团队</span>
                        <button
                          type="button"
                          className="sp-btn xs primary"
                          disabled={savingMemory || !memoryEditState.preferredAnswer.trim()}
                          onClick={() =>
                            void handleSaveAiMemory({
                              question: memoryEditState.question,
                              wrongAnswer: memoryEditState.wrongAnswer,
                              preferredAnswer: memoryEditState.preferredAnswer,
                              kind: 'correction',
                            })
                          }
                        >
                          {savingMemory ? '保存中...' : '保存并记住'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </>
        )}

        {page === 'workspace' && showWarmupPane && (
          <>
            {isDualMode && (
              <div className="sp-mode-heading warmup">
                <strong>暖场 · 提问区</strong>
                <span>仅显示冷场提醒、暖场话题与快捷话术，按钮统一标注“填入暖场”</span>
              </div>
            )}
            <div className={`sp-card ${idleElapsedSec >= threshold ? 'amber' : ''}`}>
              <div className="sp-between">
                <span className="sp-muted">
                  静默 {idleElapsedSec}s / 阈值 {threshold}s
                </span>
                <button className="sp-btn" onClick={() => setLastInteractionAt(Date.now())}>
                  重置计时
                </button>
              </div>
              <div className="sp-progress">
                <div className="sp-progress-fill" style={{ width: `${idlePct}%` }} />
              </div>

              <div className="sp-chips">
                {[30, 60, 120, 180, 300].map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    className={`sp-chip amber ${state.idleWarmupConfig.idleSeconds === sec ? 'active' : ''}`}
                    onClick={() =>
                      void persistState({
                        ...state,
                        idleWarmupConfig: { ...state.idleWarmupConfig, idleSeconds: sec },
                      })
                    }
                  >
                    {sec}s
                  </button>
                ))}
              </div>

              <div className="sp-row wrap">
                <label className="sp-row sp-muted">
                  <input
                    type="checkbox"
                    checked={state.idleWarmupConfig.enabled}
                    onChange={(e) =>
                      void persistState({
                        ...state,
                        idleWarmupConfig: { ...state.idleWarmupConfig, enabled: e.target.checked },
                      })
                    }
                  />
                  冷场监测
                </label>
                <label className="sp-row sp-muted">
                  <input
                    type="checkbox"
                    checked={state.idleWarmupConfig.autoPrefillWhenEmpty}
                    onChange={(e) => {
                      const nextPrefill = e.target.checked;
                      void persistState({
                        ...state,
                        idleWarmupConfig: {
                          ...state.idleWarmupConfig,
                          autoPrefillWhenEmpty: nextPrefill,
                          autoSendAfterPrefill: nextPrefill
                            ? Boolean(state.idleWarmupConfig.autoSendAfterPrefill)
                            : false,
                        },
                      });
                    }}
                  />
                  {state.idleWarmupConfig.autoPrefillWhenEmpty &&
                  state.idleWarmupConfig.autoSendAfterPrefill
                    ? '空框自动预填'
                    : '空框自动预填(不发)'}
                </label>
                <label
                  className="sp-row sp-muted"
                  title="仅在暖场空框自动预填成功后，识别抖音直播间发送按钮并自动点击发出（默认关闭，请留意平台频控）"
                >
                  <input
                    type="checkbox"
                    checked={Boolean(
                      state.idleWarmupConfig.autoPrefillWhenEmpty &&
                        state.idleWarmupConfig.autoSendAfterPrefill,
                    )}
                    onChange={(e) => {
                      const nextAutoSend = e.target.checked;
                      void persistState(
                        {
                          ...state,
                          idleWarmupConfig: {
                            ...state.idleWarmupConfig,
                            autoPrefillWhenEmpty: nextAutoSend
                              ? true
                              : state.idleWarmupConfig.autoPrefillWhenEmpty,
                            autoSendAfterPrefill: nextAutoSend,
                          },
                        },
                        nextAutoSend
                          ? '已开启自动发送：预填成功后将自动识别发送按钮/回车发出'
                          : '已关闭自动发送（仅预填不发）',
                      );
                    }}
                  />
                  自动发送(识别按钮)
                </label>
              </div>
              <div className="sp-chips">
                <span className="sp-muted" style={{ fontSize: 11, alignSelf: 'center' }}>
                  暖场方式：
                </span>
                <button
                  type="button"
                  className={`sp-chip amber ${state.idleWarmupConfig.warmupMode !== 'random' ? 'active' : ''}`}
                  title="按「破冰→材质尺寸→细节顾虑→价格售后→拍下收口」模拟同 1 位新买家连贯发问"
                  onClick={() => {
                    const next = {
                      ...state,
                      idleWarmupConfig: { ...state.idleWarmupConfig, warmupMode: 'journey' as const },
                    };
                    rebuildJourney(next, { nextRound: false });
                    void persistState(next);
                  }}
                >
                  连贯剧本(新买家)
                </button>
                <button
                  type="button"
                  className={`sp-chip amber ${state.idleWarmupConfig.warmupMode === 'random' ? 'active' : ''}`}
                  title="恢复传统随机抽样暖场话题"
                  onClick={() =>
                    void persistState({
                      ...state,
                      idleWarmupConfig: { ...state.idleWarmupConfig, warmupMode: 'random' as const },
                    })
                  }
                >
                  随机单条
                </button>
              </div>
            </div>

            {keepaliveStatus && (
              <div className="sp-card">
                <div className="sp-between">
                  <span className="sp-muted">
                    画面：
                    {keepaliveStatus.videoState === 'paused'
                      ? `已暂停 ${keepaliveStatus.pausedDurationSec}s`
                      : keepaliveStatus.videoState}
                    {keepaliveStatus.nextPulseInSec !== null &&
                      ` · ${keepaliveStatus.nextPulseInSec}s后保活`}
                  </span>
                  <div className="sp-row">
                    <button
                      className="sp-btn"
                      onClick={() => void sendMessage('STREAM_KEEPALIVE_CMD', { action: 'recover_now' })}
                    >
                      点恢复
                    </button>
                    <button
                      className="sp-btn primary"
                      onClick={() => void sendMessage('STREAM_KEEPALIVE_CMD', { action: 'pulse_now' })}
                    >
                      播几秒
                    </button>
                  </div>
                </div>
              </div>
            )}

            <div className="sp-between" style={{ flexWrap: 'wrap', gap: 6 }}>
              <div className="sp-row wrap">
                <strong>
                  {state.idleWarmupConfig.warmupMode !== 'random'
                    ? `第 ${journeyRound} 位新买家 · 步骤 ${Math.min(journeyStepIdx + 1, Math.max(1, journeySteps.length))}/${journeySteps.length}`
                    : `推荐暖场 (${activeWarmupGroup || '全部'})`}
                </strong>
                {(state.buyerJourneyScripts?.length || 0) > 0 && (
                  <span className="sp-tag" style={{ fontSize: 10.5 }}>
                    ☁️ 云端剧本 {state.buyerJourneyScripts!.length} 套
                  </span>
                )}
              </div>
              <div className="sp-row wrap">
                {state.idleWarmupConfig.warmupMode !== 'random' ? (
                  <>
                    <button
                      className="sp-btn xs"
                      disabled={journeyStepIdx <= 0}
                      onClick={() => setJourneyStepIdx((i) => Math.max(0, i - 1))}
                    >
                      上一步
                    </button>
                    <button
                      className="sp-btn xs"
                      onClick={() => {
                        if (journeyStepIdx + 1 >= journeySteps.length) {
                          const totalVersions = journeyVersions.length;
                          let nextVIdx = -1;
                          if (totalVersions > 1) {
                            for (let offset = 1; offset < totalVersions; offset += 1) {
                              const candidateIdx = (activeVersionIdx + offset) % totalVersions;
                              const v = journeyVersions[candidateIdx];
                              if (
                                v &&
                                v.steps.length > 0 &&
                                !buildStepStatusesFromSent(v.steps, sentWarmupNormsRef.current)
                                  .allSent
                              ) {
                                nextVIdx = candidateIdx;
                                break;
                              }
                            }
                          }
                          if (nextVIdx >= 0) {
                            applyJourneyVersion(journeyVersions, nextVIdx);
                          } else {
                            const used = [
                              ...journeyVersions.flatMap((v) => v.steps.map((s) => s.item.text)),
                              ...recentWarmups,
                            ].slice(0, 120);
                            setRecentWarmups(used);
                            rebuildJourney(state, {
                              usedTexts: used,
                              nextRound: true,
                              forceLocalRegen: true,
                            });
                          }
                        } else {
                          setJourneyStepIdx((i) => i + 1);
                        }
                      }}
                    >
                      跳过
                    </button>
                    <button
                      className="sp-btn xs"
                      title="针对当前主推热门款本地秒换 6 套不同人设连贯剧本"
                      onClick={() => {
                        const used = [
                          ...journeyVersions.flatMap((v) => v.steps.map((s) => s.item.text)),
                          ...recentWarmups,
                        ].slice(0, 120);
                        setRecentWarmups(used);
                        rebuildJourney(state, {
                          usedTexts: used,
                          nextRound: true,
                          forceLocalRegen: true,
                        });
                        notify('已针对主推热门款重新生成 6 套不同人设剧本');
                      }}
                    >
                      换6套版本
                    </button>
                    {(state.buyerJourneyScripts?.length || 0) > 0 && usingLocalRegen && (
                      <button
                        type="button"
                        className="sp-btn xs"
                        title="切回云端同步保存的多套买家剧本"
                        onClick={() => {
                          rebuildJourney(state, {
                            nextRound: false,
                            forceLocalRegen: false,
                            preserveCache: false,
                          });
                          notify('已切回云端同步剧本');
                        }}
                      >
                        用云端剧本
                      </button>
                    )}
                    <button
                      className="sp-btn xs amber"
                      disabled={loadingWarmup}
                      title="调用 AI 针对当前主推热门款创作 3 套完全不同人设的连贯新买家剧本"
                      onClick={() => void handleAiWarmup(3)}
                    >
                      {loadingWarmup ? '生成中...' : 'AI生成3套'}
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      className="sp-btn"
                      onClick={() => {
                        const pool = filteredWarmups.filter((w) => w.enabled && w.text.trim());
                        if (pool.length === 0) return notify('当前分组暂无可用话术', true);
                        const pick = pool[Math.floor(Math.random() * pool.length)];
                        setRecentWarmups((prev) => [pick.text, ...prev].slice(0, 120));
                        void handleFill(pick.text, undefined, 'warmup');
                      }}
                    >
                      🎲 随机填
                    </button>
                    <button
                      className="sp-btn"
                      onClick={() => {
                        const used = [...warmupList.map((w) => w.text), ...recentWarmups].slice(0, 120);
                        setRecentWarmups(used);
                        setWarmupList(
                          pickWarmupSuggestions(
                            state.warmups,
                            state.faqs,
                            used,
                            3,
                            activeWarmupGroup,
                            explainingLinkNo,
                          ),
                        );
                      }}
                    >
                      换一批
                    </button>
                    <button
                      className="sp-btn amber"
                      disabled={loadingWarmup}
                      onClick={() => void handleAiWarmup()}
                    >
                      {loadingWarmup ? '生成中...' : 'AI 出题'}
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="sp-between" style={{ flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
              <div className="sp-row wrap" style={{ gap: 6 }}>
                {explainingLinkNo || explainingTitle ? (
                  <span
                    className="sp-explaining-pill"
                    title={[
                      explainingLinkNo,
                      explainingTitle,
                      explainingPriceYuan ? `¥${explainingPriceYuan}` : '',
                      explainingSourceLabel ? `来源：${explainingSourceLabel}` : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  >
                    🎯 讲解中 {explainingLinkNo || explainingTitle.slice(0, 14)}
                    {explainingPriceYuan ? ` ¥${explainingPriceYuan}` : ''}
                    {explainingSourceLabel ? ` · ${explainingSourceLabel}` : ''}
                  </span>
                ) : roomStatus.pageMode !== 'live_control' ? (
                  <span className="sp-muted" style={{ fontSize: 10.5 }}>
                    🎯 等待识别小黄车/口播讲解款
                  </span>
                ) : null}
                {pendingExplainingSwitch && state.idleWarmupConfig.warmupMode !== 'random' && (
                  <button
                    type="button"
                    className="sp-btn xs amber"
                    title="当前剧本正在发送中已锁定，点击可手动切换到新讲解款的剧本"
                    onClick={() => {
                      rebuildJourney(state, {
                        linkOverride: pendingExplainingSwitch.linkNo,
                        titleOverride: pendingExplainingSwitch.title,
                        followOverride: true,
                        preserveCache: true,
                      });
                      setPendingExplainingSwitch(null);
                    }}
                  >
                    切到 {pendingExplainingSwitch.linkNo || pendingExplainingSwitch.title.slice(0, 8)} 剧本
                  </button>
                )}
              </div>
              <div className="sp-row wrap" style={{ gap: 6 }}>
                <label
                  className="sp-row sp-muted"
                  style={{ fontSize: 10.5, gap: 3, cursor: 'pointer' }}
                  title="开启后，识别到直播间当前讲解款时自动将待发剧本对齐到对应链接"
                >
                  <input
                    type="checkbox"
                    checked={followExplainingLink}
                    onChange={(e) => {
                      const nextFollow = e.target.checked;
                      setFollowExplainingLink(nextFollow);
                      try {
                        window.localStorage.setItem(
                          'jjzl_follow_explaining_link_v1',
                          nextFollow ? '1' : '0',
                        );
                      } catch {
                        // ignore storage errors
                      }
                    }}
                  />
                  跟随讲解款
                </label>
                {roomStatus.pageMode !== 'live_control' && (
                  <button
                    type="button"
                    className="sp-btn xs"
                    disabled={scanningCart}
                    title="一键读取当前抖音直播间全部小黄车链接编号，精准对齐讲解款"
                    onClick={() => void handleScanYellowCart()}
                  >
                    {scanningCart ? '扫描中...' : '扫小黄车'}
                  </button>
                )}
              </div>
            </div>

            <div className="sp-chips">
              <button
                type="button"
                className={`sp-chip amber ${!activeWarmupGroup ? 'active' : ''}`}
                onClick={() => {
                  const next = {
                    ...state,
                    idleWarmupConfig: { ...state.idleWarmupConfig, activeWarmupGroup: '' },
                  };
                  setWarmupList(
                    pickWarmupSuggestions(state.warmups, state.faqs, [], 3, '', explainingLinkNo),
                  );
                  void persistState(next);
                }}
              >
                全部({state.warmups.filter((w) => w.enabled).length})
              </button>
              {warmupGroups.map((g) => (
                <button
                  key={g.name}
                  type="button"
                  className={`sp-chip amber ${activeWarmupGroup === g.name ? 'active' : ''}`}
                  onClick={() => {
                    const next = {
                      ...state,
                      idleWarmupConfig: { ...state.idleWarmupConfig, activeWarmupGroup: g.name },
                    };
                    setWarmupList(
                      pickWarmupSuggestions(
                        state.warmups,
                        state.faqs,
                        [],
                        3,
                        g.name,
                        explainingLinkNo,
                      ),
                    );
                    void persistState(next);
                  }}
                >
                  {g.name}({g.enabled})
                </button>
              ))}
            </div>

            {state.idleWarmupConfig.warmupMode !== 'random' && journeyVersions.length > 0 && (
              <div className="sp-chips">
                {journeyVersions.map((ver, vIdx) => (
                  <button
                    key={ver.id}
                    type="button"
                    className={`sp-chip ${vIdx === activeVersionIdx ? 'active amber' : ''}`}
                    title={ver.title}
                    onClick={() => applyJourneyVersion(journeyVersions, vIdx)}
                  >
                    {ver.shortLabel}
                  </button>
                ))}
              </div>
            )}

            {state.idleWarmupConfig.warmupMode !== 'random' && (
              <div className="sp-card">
                <div className="sp-between" style={{ flexWrap: 'wrap', gap: 6 }}>
                  <span className="sp-muted" style={{ fontSize: 11 }}>
                    待发列表（待发{' '}
                    {
                      journeySteps.filter((_, i) => {
                        const st = journeyStatuses[i]?.status;
                        return st !== 'sent' && st !== 'prefilled';
                      }).length
                    }
                    /{journeySteps.length} ·{' '}
                    {state.idleWarmupConfig.autoPrefillWhenEmpty &&
                    state.idleWarmupConfig.autoSendAfterPrefill
                      ? '先预填校验→再自动发'
                      : '仅依次预填（勾选自动发送可连发）'}
                    ）
                  </span>
                  <div className="sp-row" style={{ gap: 4 }}>
                    {[15, 30, 60].map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        disabled={journeyAutoRunning}
                        className={`sp-chip amber ${journeyIntervalSec === sec ? 'active' : ''}`}
                        onClick={() => setJourneyIntervalSec(sec)}
                      >
                        {sec}s
                      </button>
                    ))}
                    <button
                      type="button"
                      className={`sp-btn xs ${journeyAutoRunning ? 'danger' : 'primary'}`}
                      onClick={() => {
                        if (journeyAutoRunning) {
                          stopJourneyAutoQueue();
                        } else {
                          startSidepanelJourneyAutoQueue();
                        }
                      }}
                    >
                      {journeyAutoRunning
                        ? '暂停连发'
                        : state.idleWarmupConfig.autoPrefillWhenEmpty &&
                            state.idleWarmupConfig.autoSendAfterPrefill
                          ? '开始连发'
                          : '依次预填'}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {state.idleWarmupConfig.warmupMode !== 'random'
              ? journeySteps.map((step, idx) => {
                  const st = journeyStatuses[idx];
                  const status = st?.status || 'pending';
                  const active = idx === journeyStepIdx && status !== 'sent';
                  const allowAutoSend = Boolean(
                    state.idleWarmupConfig.autoPrefillWhenEmpty &&
                      state.idleWarmupConfig.autoSendAfterPrefill,
                  );
                  const statusText =
                    status === 'prefilling'
                      ? ' · 预填中...'
                      : status === 'prefilled'
                        ? ' · 已预填✓'
                        : status === 'sending'
                          ? ' · 发送中...'
                          : status === 'sent'
                            ? ' · 已发出✓'
                            : status === 'failed'
                              ? ' · 未发出'
                              : active
                                ? ' · 待发#1'
                                : ' · 待发';
                  const isEditingThis = editingStepIdx === idx;
                  return (
                    <div
                      key={`${step.stage}-${step.item.id}-${idx}`}
                      className={`sp-card ${active ? 'amber' : ''}`}
                      style={status === 'sent' ? { opacity: 0.62 } : undefined}
                    >
                      <div className="sp-between" style={{ gap: 6 }}>
                        <span
                          className={`sp-tag ${
                            status === 'failed'
                              ? 'danger'
                              : status === 'sent'
                                ? 'ok'
                                : active
                                  ? 'amber'
                                  : ''
                          }`}
                        >
                          {idx + 1}. {step.stageLabel}
                          {statusText}
                        </span>
                        <div className="sp-row" style={{ gap: 4 }}>
                          {!isEditingThis && (
                            <button
                              type="button"
                              className="sp-btn xs"
                              onClick={() => {
                                setEditingStepIdx(idx);
                                setEditingStepText(step.item.text);
                              }}
                            >
                              编辑
                            </button>
                          )}
                          <button
                            className={`sp-btn ${active ? 'primary' : 'xs'}`}
                            disabled={isEditingThis}
                            onClick={() => {
                              void runSidepanelJourneyStepTwoPhase(idx, allowAutoSend);
                            }}
                          >
                            {status === 'sent'
                              ? '重发'
                              : allowAutoSend
                                ? '预填并发'
                                : `填入第 ${idx + 1} 步`}
                          </button>
                        </div>
                      </div>
                      {isEditingThis ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
                          <textarea
                            className="sp-textarea"
                            rows={2}
                            value={editingStepText}
                            autoFocus
                            onChange={(e) => setEditingStepText(e.target.value)}
                            onKeyDown={(e) => {
                              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                                e.preventDefault();
                                saveEditedJourneyStep(idx);
                              } else if (e.key === 'Escape') {
                                setEditingStepIdx(null);
                                setEditingStepText('');
                              }
                            }}
                          />
                          <div className="sp-row" style={{ justifyContent: 'flex-end', gap: 4 }}>
                            <button
                              type="button"
                              className="sp-btn xs"
                              onClick={() => {
                                setEditingStepIdx(null);
                                setEditingStepText('');
                              }}
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              className="sp-btn xs primary"
                              onClick={() => saveEditedJourneyStep(idx)}
                            >
                              保存
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div>{step.item.text}</div>
                      )}
                      {status === 'failed' && st?.note && (
                        <div style={{ fontSize: 10.5, color: '#f87171', marginTop: 2 }}>
                          {st.note}
                        </div>
                      )}
                    </div>
                  );
                })
              : warmupList.map((w) => (
                  <div key={w.id} className="sp-card">
                    <div className="sp-between">
                      <span className="sp-tag amber">{w.category}</span>
                      <button
                        className="sp-btn primary"
                        onClick={() => {
                          setRecentWarmups((prev) => [w.text, ...prev].slice(0, 120));
                          void handleFill(w.text, undefined, 'warmup');
                        }}
                      >
                        填入暖场
                      </button>
                    </div>
                    <div>{w.text}</div>
                  </div>
                ))}

            <div className="sp-card">
              <div className="sp-between">
                <strong>暖场问题库管理 ({state.warmups.length})</strong>
                {cloudStatus?.loggedIn && (
                  <button
                    className="sp-btn xs amber"
                    disabled={cloudBusy}
                    title="按云端最新数据覆盖校准，彻底清理本地已删除或串店残留的旧话术（保留本机API密钥）"
                    onClick={() => void handleCloudOverwriteCalibration()}
                  >
                    {cloudBusy ? '校准中...' : '云端覆盖校准'}
                  </button>
                )}
              </div>
              <div className="sp-row">
                <input
                  className="sp-input"
                  style={{ width: 90 }}
                  value={newWarmupCat}
                  onChange={(e) => setNewWarmupCat(e.target.value)}
                  placeholder="分类"
                />
                <input
                  className="sp-input"
                  value={newWarmupText}
                  onChange={(e) => setNewWarmupText(e.target.value)}
                  placeholder="新增暖场问题..."
                />
                <button
                  className="sp-btn primary"
                  style={{ flexShrink: 0 }}
                  onClick={() => {
                    if (!newWarmupText.trim()) return;
                    const item: WarmupTopicItem = {
                      id: generateId('warmup'),
                      category: newWarmupCat.trim() || '暖场引导',
                      text: newWarmupText.trim(),
                      enabled: true,
                    };
                    setNewWarmupText('');
                    void persistState({ ...state, warmups: [item, ...state.warmups] }, '已添加暖场话术');
                  }}
                >
                  添加
                </button>
              </div>

              {filteredWarmups.map((w) =>
                editingWarmup?.id === w.id ? (
                  <div key={w.id} className="sp-subbox">
                    <div className="sp-row">
                      <input
                        className="sp-input"
                        style={{ width: 85 }}
                        value={editingWarmup.category}
                        onChange={(e) =>
                          setEditingWarmup({ ...editingWarmup, category: e.target.value })
                        }
                      />
                      <input
                        className="sp-input"
                        value={editingWarmup.text}
                        onChange={(e) =>
                          setEditingWarmup({ ...editingWarmup, text: e.target.value })
                        }
                      />
                    </div>
                    <div className="sp-row">
                      <button
                        className="sp-btn primary"
                        onClick={() => {
                          void persistState({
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
                      <button className="sp-btn" onClick={() => setEditingWarmup(null)}>
                        取消
                      </button>
                    </div>
                  </div>
                ) : (
                  <div key={w.id} className="sp-subbox">
                    <div className="sp-between">
                      <span className="sp-tag">{w.category}</span>
                      <div className="sp-row">
                        <button className="sp-btn" onClick={() => setEditingWarmup({ ...w })}>
                          编
                        </button>
                        <button
                          className="sp-btn danger"
                          onClick={() =>
                            void persistState({
                              ...state,
                              warmups: state.warmups.filter((x) => x.id !== w.id),
                            })
                          }
                        >
                          删
                        </button>
                        <button
                          className="sp-btn success"
                          onClick={() => void handleFill(w.text, undefined, 'warmup')}
                        >
                          填暖
                        </button>
                      </div>
                    </div>
                    <div>{w.text}</div>
                  </div>
                ),
              )}
            </div>
          </>
        )}

        {page === 'topics' && (
          <>
            <div className="sp-card">
              <strong>今日观众话题统计 ({today})</strong>
              <div className="sp-stats">
                <div className="sp-stat">
                  <strong>{topicSummary.totalMessages}</strong>
                  <span className="sp-muted">总弹幕</span>
                </div>
                <div className="sp-stat">
                  <strong>{topicSummary.questionCount}</strong>
                  <span className="sp-muted">提问数</span>
                </div>
                <div className="sp-stat">
                  <strong>{topicSummary.unmatchedQuestionCount}</strong>
                  <span className="sp-muted">未命中</span>
                </div>
              </div>
              <div className="sp-row wrap">
                <button
                  className="sp-btn primary"
                  onClick={() => {
                    downloadBlob(
                      `topics-${today}.csv`,
                      exportTopicsToCsv(todayTopics),
                      'text/csv;charset=utf-8',
                    );
                    notify(`已导出 ${todayTopics.length} 条 CSV`);
                  }}
                >
                  导出 CSV
                </button>
                <button
                  className="sp-btn primary"
                  onClick={() => {
                    downloadBlob(
                      `topics-${today}.json`,
                      JSON.stringify({ summary: topicSummary, records: todayTopics }, null, 2),
                      'application/json;charset=utf-8',
                    );
                  }}
                >
                  导出 JSON
                </button>
                <button
                  className="sp-btn success"
                  onClick={() => {
                    downloadBlob(
                      `topics-report-${today}.md`,
                      exportTopicsToMarkdown(todayTopics, topicSummary),
                      'text/markdown;charset=utf-8',
                    );
                  }}
                >
                  导出 MD 复盘
                </button>
                <button
                  className="sp-btn danger"
                  onClick={async () => {
                    await sendMessage('CLEAR_TOPICS');
                    setTopicRecords([]);
                  }}
                >
                  清空
                </button>
              </div>
            </div>

            {topicSummary.topQuestions?.length > 0 && (
              <div className="sp-card">
                <strong>今日高频观众问题榜 (一键加暖场 / 转 FAQ)</strong>
                {topicSummary.topQuestions.slice(0, 8).map((q, idx) => {
                  const exists = hasSimilarWarmup(state.warmups, q.text);
                  return (
                    <div key={idx} className="sp-subbox">
                      <div className="sp-between">
                        <span>
                          {q.text} <span className="sp-muted">({q.count}次)</span>
                        </span>
                        <button
                          className={`sp-btn ${exists ? '' : 'amber'}`}
                          disabled={exists}
                          onClick={() => void handleAddQuestionToWarmup(q.text, q.topics)}
                        >
                          {exists ? '已加' : '+加暖场'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <details className="sp-card">
              <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
                跨店复制话术 / 资料（当前：
                {state.stores.find((store) => store.id === state.activeStoreId)?.name || '默认店铺'}）
              </summary>
              <div className="sp-row wrap" style={{ marginTop: 6 }}>
                <select
                  className="sp-select"
                  style={{ flex: 1, minWidth: 150 }}
                  value={copySourceStoreId}
                  onChange={(e) => setCopySourceStoreId(e.target.value)}
                >
                  <option value="">选择来源店铺</option>
                  {state.stores
                    .filter((store) => store.id !== state.activeStoreId)
                    .map((store) => (
                      <option key={store.id} value={store.id}>
                        {store.name}
                      </option>
                    ))}
                </select>
                <select
                  className="sp-select"
                  style={{ width: 118 }}
                  value={copyMode}
                  onChange={(e) => setCopyMode(e.target.value as 'append' | 'replace')}
                >
                  <option value="append">追加去重</option>
                  <option value="replace">覆盖模块</option>
                </select>
              </div>
              <div className="sp-row wrap" style={{ marginTop: 6 }}>
                {STORE_LIBRARY_SECTIONS.map((item) => {
                  const checked = copySections.includes(item.key);
                  return (
                    <button
                      key={item.key}
                      type="button"
                      className={`sp-btn ${checked ? 'primary' : ''}`}
                      onClick={() =>
                        setCopySections(
                          checked
                            ? copySections.filter((key) => key !== item.key)
                            : [...copySections, item.key],
                        )
                      }
                    >
                      {checked ? '✓ ' : ''}
                      {item.shortLabel}
                    </button>
                  );
                })}
              </div>
              <button
                className="sp-btn success"
                style={{ width: '100%', marginTop: 6 }}
                disabled={copyBusy || !copySourceStoreId || copySections.length === 0}
                onClick={() => void handleCopyStoreLibrary()}
              >
                {copyBusy ? '复制中...' : '复制到当前店铺'}
              </button>
            </details>

            <details className="sp-card">
              <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
                知识库 / 资料库配置 ({(state.knowledgeDocs || []).length}条)
              </summary>
              <div className="sp-row" style={{ flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
                {KNOWLEDGE_DOC_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    className="sp-btn"
                    onClick={() => {
                      setDocCat(tpl.category);
                      setDocTitle(tpl.title);
                      setDocTags(tpl.tags.join('|'));
                      setDocContent(tpl.content);
                      notify(`已填入模板「${tpl.name}」`);
                    }}
                  >
                    套用：{tpl.name}
                  </button>
                ))}
                <button
                  type="button"
                  className="sp-btn"
                  onClick={() => {
                    const tplText = buildBlankProductLinkTemplate(suggestNextLinkNo(state.products));
                    void navigator.clipboard?.writeText(tplText);
                    notify('已复制链接参数模板到剪贴板');
                  }}
                >
                  复制链接参数模板
                </button>
              </div>
              <div className="sp-row" style={{ marginTop: 6 }}>
                <input
                  className="sp-input"
                  style={{ width: 90 }}
                  value={docCat}
                  onChange={(e) => setDocCat(e.target.value)}
                  placeholder="分类"
                />
                <input
                  className="sp-input"
                  value={docTitle}
                  onChange={(e) => setDocTitle(e.target.value)}
                  placeholder="知识标题"
                />
              </div>
              <input
                className="sp-input"
                value={docTags}
                onChange={(e) => setDocTags(e.target.value)}
                placeholder="标签（空格或|分隔）"
              />
              <textarea
                className="sp-textarea"
                value={docContent}
                onChange={(e) => setDocContent(e.target.value)}
                placeholder="详细内容（发货地、快递、工艺细节、售后规则等）..."
              />
              <button
                className="sp-btn primary"
                onClick={() => {
                  if (!docTitle.trim() || !docContent.trim()) return;
                  const item: KnowledgeDocItem = {
                    id: generateId('doc'),
                    category: docCat.trim() || '通用知识',
                    title: docTitle.trim(),
                    tags: docTags
                      .split(/[|,\s，]+/)
                      .map((s) => s.trim())
                      .filter(Boolean),
                    content: docContent.trim(),
                    enabled: true,
                  };
                  setDocTitle('');
                  setDocTags('');
                  setDocContent('');
                  void persistState(
                    { ...state, knowledgeDocs: [item, ...(state.knowledgeDocs || [])] },
                    '已添加知识条目',
                  );
                }}
              >
                + 添加知识库条目
              </button>

              {(state.knowledgeDocs || []).map((d) =>
                editingDoc?.id === d.id ? (
                  <div key={d.id} className="sp-subbox">
                    <input
                      className="sp-input"
                      value={editingDoc.title}
                      onChange={(e) => setEditingDoc({ ...editingDoc, title: e.target.value })}
                    />
                    <textarea
                      className="sp-textarea"
                      value={editingDoc.content}
                      onChange={(e) => setEditingDoc({ ...editingDoc, content: e.target.value })}
                    />
                    <div className="sp-row">
                      <button
                        className="sp-btn primary"
                        onClick={() => {
                          void persistState({
                            ...state,
                            knowledgeDocs: (state.knowledgeDocs || []).map((x) =>
                              x.id === d.id
                                ? {
                                    ...x,
                                    category: editingDoc.category,
                                    title: editingDoc.title,
                                    tags: editingDoc.tagsStr
                                      .split(/[|,\s，]+/)
                                      .map((s) => s.trim())
                                      .filter(Boolean),
                                    content: editingDoc.content,
                                  }
                                : x,
                            ),
                          });
                          setEditingDoc(null);
                        }}
                      >
                        保存
                      </button>
                      <button className="sp-btn" onClick={() => setEditingDoc(null)}>
                        取消
                      </button>
                    </div>
                  </div>
                ) : (
                  <div key={d.id} className="sp-subbox">
                    <div className="sp-between">
                      <strong>
                        [{d.category}] {d.title}
                      </strong>
                      <div className="sp-row">
                        <button
                          className="sp-btn"
                          onClick={() =>
                            setEditingDoc({
                              id: d.id,
                              category: d.category,
                              title: d.title,
                              tagsStr: d.tags.join('|'),
                              content: d.content,
                            })
                          }
                        >
                          编辑
                        </button>
                        <button
                          className="sp-btn danger"
                          onClick={() =>
                            void persistState({
                              ...state,
                              knowledgeDocs: (state.knowledgeDocs || []).filter((x) => x.id !== d.id),
                            })
                          }
                        >
                          删
                        </button>
                      </div>
                    </div>
                    <div className="sp-muted">{d.content}</div>
                  </div>
                ),
              )}
            </details>

            <details className="sp-card">
              <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
                商品参数快捷配置 ({state.products.length})
              </summary>
              <div className="sp-row" style={{ flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
                <button
                  type="button"
                  className="sp-btn primary"
                  onClick={() =>
                    setEditingProd({
                      id: generateId('prod'),
                      linkNo: suggestNextLinkNo(state.products),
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
                      priceInfo: '以小黄车实际到手价为准',
                      shippingInfo: '',
                      sellingPoints: '',
                      enabled: true,
                    })
                  }
                >
                  + 新增链接 ({suggestNextLinkNo(state.products)})
                </button>
                <button
                  type="button"
                  className="sp-btn"
                  onClick={() => {
                    const text = buildBlankProductLinkTemplate(suggestNextLinkNo(state.products));
                    void navigator.clipboard?.writeText(text);
                    notify('已复制空白链接参数模板');
                  }}
                >
                  复制空白模板
                </button>
              </div>
              {editingProd && !state.products.some((item) => item.id === editingProd.id) && (
                <div className="sp-subbox">
                  <input
                    className="sp-input"
                    value={editingProd.linkNo}
                    onChange={(e) => setEditingProd({ ...editingProd, linkNo: e.target.value })}
                    placeholder="链接号（如 1号链接）"
                  />
                  <input
                    className="sp-input"
                    value={editingProd.name}
                    onChange={(e) => setEditingProd({ ...editingProd, name: e.target.value })}
                    placeholder="商品名称"
                  />
                  <input
                    className="sp-input"
                    value={editingProd.productType || ''}
                    onChange={(e) =>
                      setEditingProd({ ...editingProd, productType: e.target.value })
                    }
                    placeholder="产品品类（如 餐边柜 / 矮柜）"
                  />
                  <input
                    className="sp-input"
                    value={editingProd.material || ''}
                    onChange={(e) => setEditingProd({ ...editingProd, material: e.target.value })}
                    placeholder="材质工艺"
                  />
                  <input
                    className="sp-input"
                    value={editingProd.dimensions || ''}
                    onChange={(e) =>
                      setEditingProd({ ...editingProd, dimensions: e.target.value })
                    }
                    placeholder="尺寸规格"
                  />
                  <input
                    className="sp-input"
                    value={editingProd.colors || ''}
                    onChange={(e) => setEditingProd({ ...editingProd, colors: e.target.value })}
                    placeholder="可选颜色"
                  />
                  <input
                    className="sp-input"
                    value={editingProd.courier || ''}
                    onChange={(e) => setEditingProd({ ...editingProd, courier: e.target.value })}
                    placeholder="发货快递"
                  />
                  <input
                    className="sp-input"
                    value={editingProd.shipFrom || ''}
                    onChange={(e) => setEditingProd({ ...editingProd, shipFrom: e.target.value })}
                    placeholder="发货地"
                  />
                  <input
                    className="sp-input"
                    value={editingProd.freeShipping || ''}
                    onChange={(e) =>
                      setEditingProd({ ...editingProd, freeShipping: e.target.value })
                    }
                    placeholder="是否包邮（如 全国大部分包邮，偏远补差）"
                  />
                  <input
                    className="sp-input"
                    value={editingProd.installationInfo || ''}
                    onChange={(e) =>
                      setEditingProd({ ...editingProd, installationInfo: e.target.value })
                    }
                    placeholder="是否包安装（如 整装免安装 / 包安装）"
                  />
                  <div className="sp-row">
                    <button
                      className="sp-btn primary"
                      onClick={() => {
                        if (!editingProd.name.trim()) return notify('请填写商品名称', true);
                        void persistState(
                          { ...state, products: [editingProd, ...state.products] },
                          '已添加链接商品参数',
                        );
                        setEditingProd(null);
                      }}
                    >
                      保存新增
                    </button>
                    <button className="sp-btn" onClick={() => setEditingProd(null)}>
                      取消
                    </button>
                  </div>
                </div>
              )}
              {state.products.map((p) =>
                editingProd?.id === p.id ? (
                  <div key={p.id} className="sp-subbox">
                    <input
                      className="sp-input"
                      value={editingProd.linkNo}
                      onChange={(e) => setEditingProd({ ...editingProd, linkNo: e.target.value })}
                      placeholder="链接号"
                    />
                    <input
                      className="sp-input"
                      value={editingProd.name}
                      onChange={(e) => setEditingProd({ ...editingProd, name: e.target.value })}
                      placeholder="商品名称"
                    />
                    <input
                      className="sp-input"
                      value={editingProd.productType || ''}
                      onChange={(e) =>
                        setEditingProd({ ...editingProd, productType: e.target.value })
                      }
                      placeholder="产品品类"
                    />
                    <input
                      className="sp-input"
                      value={editingProd.material || ''}
                      onChange={(e) => setEditingProd({ ...editingProd, material: e.target.value })}
                      placeholder="材质"
                    />
                    <input
                      className="sp-input"
                      value={editingProd.dimensions || ''}
                      onChange={(e) =>
                        setEditingProd({ ...editingProd, dimensions: e.target.value })
                      }
                      placeholder="尺寸"
                    />
                    <input
                      className="sp-input"
                      value={editingProd.colors || ''}
                      onChange={(e) => setEditingProd({ ...editingProd, colors: e.target.value })}
                      placeholder="可选颜色"
                    />
                    <input
                      className="sp-input"
                      value={editingProd.courier || ''}
                      onChange={(e) => setEditingProd({ ...editingProd, courier: e.target.value })}
                      placeholder="快递"
                    />
                    <input
                      className="sp-input"
                      value={editingProd.shipFrom || ''}
                      onChange={(e) => setEditingProd({ ...editingProd, shipFrom: e.target.value })}
                      placeholder="发货地"
                    />
                    <input
                      className="sp-input"
                      value={editingProd.freeShipping || ''}
                      onChange={(e) =>
                        setEditingProd({ ...editingProd, freeShipping: e.target.value })
                      }
                      placeholder="是否包邮"
                    />
                    <input
                      className="sp-input"
                      value={editingProd.installationInfo || ''}
                      onChange={(e) =>
                        setEditingProd({ ...editingProd, installationInfo: e.target.value })
                      }
                      placeholder="是否包安装"
                    />
                    <div className="sp-row">
                      <button
                        className="sp-btn primary"
                        onClick={() => {
                          void persistState({
                            ...state,
                            products: state.products.map((x) => (x.id === p.id ? editingProd : x)),
                          });
                          setEditingProd(null);
                        }}
                      >
                        保存参数
                      </button>
                      <button className="sp-btn" onClick={() => setEditingProd(null)}>
                        取消
                      </button>
                    </div>
                  </div>
                ) : (
                  <div key={p.id} className="sp-subbox">
                    <div className="sp-between">
                      <strong>
                        [{p.linkNo}] {p.name}
                      </strong>
                      <div className="sp-row">
                        <button
                          className="sp-btn"
                          onClick={() => {
                            const draft = duplicateProductForNextLink(p, state.products);
                            const nextProd: ProductItem = {
                              ...draft,
                              id: generateId('prod'),
                              enabled: true,
                            };
                            void persistState(
                              { ...state, products: [nextProd, ...state.products] },
                              `已复制为 ${nextProd.linkNo}`,
                            );
                          }}
                        >
                          复制下一链接
                        </button>
                        <button
                          className="sp-btn"
                          onClick={() => {
                            void navigator.clipboard?.writeText(formatProductAsTemplateText(p));
                            notify(`已复制「${p.linkNo}」模板文本`);
                          }}
                        >
                          复制
                        </button>
                        <button className="sp-btn" onClick={() => setEditingProd({ ...p })}>
                          编辑
                        </button>
                      </div>
                    </div>
                    <div className="sp-muted">
                      {p.material || p.specs} | 颜色：{p.colors || '-'} | 快递：{p.courier || '-'} |
                      发货：{p.shipFrom || '-'} | 包邮：{p.freeShipping || '-'} | 安装：
                      {p.installationInfo || '-'}
                    </div>
                  </div>
                ),
              )}
            </details>

            <div className="sp-card">
              <strong>FAQ 导入/导出 ({state.faqs.length})</strong>
              <textarea
                className="sp-textarea"
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                placeholder="粘贴 CSV / 管道符 / Q:A 文本..."
              />
              <input
                type="file"
                accept=".csv,.txt,.json"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (file) setImportText(await file.text());
                }}
              />
              <div className="sp-row">
                <button
                  className="sp-btn primary"
                  onClick={() => {
                    const parsed = parseFaqText(importText);
                    if (parsed.length === 0) return notify('未识别到有效 FAQ', true);
                    setImportText('');
                    void persistState(
                      { ...state, faqs: [...parsed, ...state.faqs] },
                      `导入 ${parsed.length} 条 FAQ`,
                    );
                  }}
                >
                  追加导入 FAQ
                </button>
                <button
                  className="sp-btn"
                  onClick={() =>
                    downloadBlob(
                      'douyin-faqs.csv',
                      exportFaqsToCsv(state.faqs),
                      'text/csv;charset=utf-8',
                    )
                  }
                >
                  导出 FAQ CSV
                </button>
              </div>
            </div>

            <div className="sp-card">
              <strong>配置包导出 / 增量导入（含知识库、暖场、AI提示词）</strong>
              <div className="sp-row wrap">
                <label className="sp-row sp-muted">
                  <input
                    type="checkbox"
                    checked={bundleIncludeKeys}
                    onChange={(e) => setBundleIncludeKeys(e.target.checked)}
                  />
                  包含 API Key
                </label>
                <button
                  className="sp-btn primary"
                  onClick={async () => {
                    const res = await sendMessage<{ ok: boolean; bundle?: unknown }>('EXPORT_BUNDLE', {
                      sections: ['faqs', 'products', 'knowledgeDocs', 'warmups', 'scripts'],
                      includeApiKeys: false,
                    });
                    if (res?.ok && res.bundle) {
                      downloadBlob(
                        `jjzl-kb-${today}.json`,
                        JSON.stringify(res.bundle, null, 2),
                        'application/json;charset=utf-8',
                      );
                      notify('已导出话术与知识库配置包');
                    }
                  }}
                >
                  导出话术/知识包
                </button>
                <button
                  className="sp-btn success"
                  onClick={async () => {
                    const res = await sendMessage<{ ok: boolean; bundle?: unknown }>('EXPORT_BUNDLE', {
                      sections: ALL_BUNDLE_SECTION_KEYS,
                      includeApiKeys: bundleIncludeKeys,
                    });
                    if (res?.ok && res.bundle) {
                      downloadBlob(
                        `jjzl-full-${today}.json`,
                        JSON.stringify(res.bundle, null, 2),
                        'application/json;charset=utf-8',
                      );
                      notify('已导出全量配置包');
                    }
                  }}
                >
                  导出全量整包
                </button>
              </div>
              <textarea
                className="sp-textarea"
                value={bundleRawIn}
                onChange={(e) => setBundleRawIn(e.target.value)}
                placeholder="粘贴或上传配置包 .json 内容..."
              />
              <div className="sp-row wrap">
                <input
                  type="file"
                  accept=".json"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (f) setBundleRawIn(await f.text());
                  }}
                />
                <select
                  className="sp-select"
                  style={{ width: 110 }}
                  value={bundleModeIn}
                  onChange={(e) => setBundleModeIn(e.target.value as ConfigBundleImportMode)}
                >
                  <option value="merge">增量合并</option>
                  <option value="overwrite">全量覆盖</option>
                </select>
                <button
                  className="sp-btn primary"
                  onClick={async () => {
                    const res = await runSerializedStateAction(
                      () =>
                        sendMessage<{
                          ok: boolean;
                          summary?: { totalAdded: number; totalUpdated: number };
                          state?: AssistantStateBundle;
                          error?: string;
                        }>('IMPORT_BUNDLE', {
                          rawText: bundleRawIn,
                          mode: bundleModeIn,
                          preserveLocalApiKeys: true,
                        }),
                      { replaceAuthoritative: true },
                    );
                    if (res?.ok && res.state && res.summary) {
                      setBundleRawIn('');
                      notify(
                        `导入成功：新增 ${res.summary.totalAdded} 条，更新 ${res.summary.totalUpdated} 项`,
                      );
                    } else {
                      notify(res?.error || '配置包导入失败', true);
                    }
                  }}
                >
                  执行导入
                </button>
              </div>
            </div>
          </>
        )}

        {page === 'settings' && (
          <>
            <div className="sp-card">
              <div className="sp-between">
                <strong>界面显示偏好</strong>
                <span className="sp-tag ok">右侧侧边栏为主</span>
              </div>
              <label className="sp-row sp-muted" style={{ cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={showInPageDrawer}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setShowInPageDrawer(next);
                    try {
                      void chrome.storage.local.set({ jjzl_show_in_page_drawer_v1: next });
                      notify(next ? '已开启网页内悬浮窗' : '已隐藏网页内悬浮窗，仅保留右侧侧边栏');
                    } catch {
                      // ignore
                    }
                  }}
                />
                显示页内悬浮窗 / 最小化胶囊
              </label>
              <div className="sp-muted" style={{ fontSize: 11 }}>
                默认关闭，避免在直播间同时出现「左侧悬浮窗」与「右侧挤压网页侧边栏」两个插件栏。
              </div>
            </div>
            <div className="sp-card">
              <div className="sp-between">
                <strong>中控台默认首屏页签（仅本机）</strong>
                <span className="sp-tag q">不被云端覆盖</span>
              </div>
              <div className="zkb-seg-row" role="group" aria-label="中控台默认首屏页签">
                {(
                  [
                    { key: 'data', label: '实时数据' },
                    { key: 'automation', label: '中控自动化' },
                    { key: 'workspace', label: '互动答疑' },
                  ] as Array<{ key: LiveConsoleTabKey; label: string }>
                ).map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    className={`zkb-seg-btn ${activeLocalRuntime.defaultConsoleTab === opt.key ? 'active' : ''}`}
                    onClick={() => void handleUpdateDefaultConsoleTab(opt.key)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <div className="sp-muted" style={{ fontSize: 11 }}>
                进入商家中控台时默认打开该页签；纯盯盘电脑可设为「实时数据」，仅保存在当前设备（{activeStoreIdKey}）。
              </div>
            </div>
            <div className="sp-card">
              <div className="sp-between">
                <strong>员工云端自动登录与本场考核</strong>
                <span className={`sp-tag ${cloudStatus?.connected ? 'ok' : ''}`}>
                  {cloudStatus?.loggedIn
                    ? `${cloudStatus.user?.displayName || ''} · ${cloudStatus.connected ? '在线' : '离线'}`
                    : '未登录'}
                </span>
              </div>
              <div className="sp-stats">
                <div className="sp-stat">
                  <strong>{myTodayKpi.totalOps}</strong>
                  <span className="sp-muted">今日总操作</span>
                </div>
                <div className="sp-stat">
                  <strong>{myTodayKpi.totalWarmups}</strong>
                  <span className="sp-muted">暖场发言</span>
                </div>
                <div className="sp-stat">
                  <strong>{myTodayKpi.totalReplies}</strong>
                  <span className="sp-muted">观众答疑</span>
                </div>
              </div>
              <input
                className="sp-input"
                value={cloudUrlIn}
                onChange={(e) => {
                  cloudDraftDirtyRef.current = true;
                  setCloudUrlIn(e.target.value);
                }}
                placeholder="云端服务器地址 (如 http://IP:3900)"
              />
              <div className="sp-row">
                <input
                  className="sp-input"
                  value={cloudUserIn}
                  onChange={(e) => {
                    cloudDraftDirtyRef.current = true;
                    setCloudUserIn(e.target.value);
                  }}
                  placeholder="员工账号"
                />
                <input
                  className="sp-input"
                  type="password"
                  value={cloudPwdIn}
                  onChange={(e) => setCloudPwdIn(e.target.value)}
                  placeholder="登录密码"
                />
              </div>
              <div className="sp-row wrap">
                <button
                  className="sp-btn"
                  onClick={() => handleAuthorizeOrigin(cloudUrlIn)}
                >
                  授权云端域名
                </button>
                <button
                  className="sp-btn primary"
                  disabled={cloudBusy}
                  onClick={async () => {
                    setCloudBusy(true);
                    const res = await runSerializedStateAction(
                      () =>
                        sendMessage<{
                          ok: boolean;
                          status?: CloudClientStatus;
                          state?: AssistantStateBundle;
                          error?: string;
                        }>('CLOUD_LOGIN', {
                          serverUrl: cloudUrlIn,
                          username: cloudUserIn,
                          password: cloudPwdIn,
                        }),
                      { replaceAuthoritative: true },
                    );
                    setCloudBusy(false);
                    if (res?.ok) {
                      cloudDraftDirtyRef.current = false;
                      if (res.status) setCloudStatus(res.status);
                      setCloudPwdIn('');
                      notify(`已登录并开启自动同步 (${res.status?.user?.displayName || ''})`);
                    } else {
                      notify(res?.error || '登录失败', true);
                    }
                  }}
                >
                  {cloudBusy ? '登录中...' : '登录并自动同步'}
                </button>
                {cloudStatus?.loggedIn && (
                  <>
                    <button
                      className="sp-btn success"
                      onClick={async () => {
                        const res = await runSerializedStateAction(
                          () =>
                            sendMessage<{
                              ok: boolean;
                              status?: CloudClientStatus;
                              state?: AssistantStateBundle;
                              error?: string;
                            }>('CLOUD_SYNC_NOW'),
                          { replaceAuthoritative: true },
                        );
                        if (res?.ok) {
                          if (res.status) setCloudStatus(res.status);
                          if (res.state) {
                            setWarmupList(
                              pickWarmupSuggestions(
                                res.state.warmups,
                                res.state.faqs,
                                [],
                                3,
                                res.state.idleWarmupConfig.activeWarmupGroup,
                              ),
                            );
                          }
                          notify('已同步云端最新提示词与配置');
                        } else {
                          notify(res?.error || '同步失败', true);
                        }
                      }}
                    >
                      立即拉取
                    </button>
                    <button
                      className="sp-btn amber"
                      disabled={cloudBusy}
                      title="按云端最新数据覆盖校准，彻底清理本地已删除或串店残留的旧话术（保留本机API密钥）"
                      onClick={() => void handleCloudOverwriteCalibration()}
                    >
                      {cloudBusy ? '校准中...' : '云端覆盖校准'}
                    </button>
                    <button
                      className="sp-btn danger"
                      onClick={async () => {
                        const res = await sendMessage<{ ok: boolean; status?: CloudClientStatus }>(
                          'CLOUD_LOGOUT',
                        );
                        if (res?.status) setCloudStatus(res.status);
                        notify('已退出云端');
                      }}
                    >
                      退出
                    </button>
                  </>
                )}
              </div>
              <div className="sp-between wrap" style={{ marginTop: 6, gap: 8 }}>
                <div className="sp-row wrap">
                  <span className="sp-tag">{`当前版本 ${APP_VERSION_TAG}`}</span>
                  <span className="sp-muted">
                    {extensionUpdate?.updateAvailable
                      ? `可升级至 v${extensionUpdate.appVersion}`
                      : extensionUpdate
                        ? '已是最新版'
                        : '登录后自动检查更新'}
                  </span>
                </div>
                <div className="sp-row wrap">
                  <button
                    type="button"
                    className="sp-btn"
                    disabled={checkingUpdate}
                    onClick={async () => {
                      setCheckingUpdate(true);
                      try {
                        const res = await sendMessage<{
                          ok: boolean;
                          info?: ExtensionUpdateInfo | null;
                        }>('CHECK_EXTENSION_UPDATE', { force: true });
                        if (res?.info) {
                          setExtensionUpdate(res.info);
                          notify(
                            res.info.updateAvailable
                              ? `发现新版插件 v${res.info.appVersion}，可点击下载更新包`
                              : '当前插件已是最新版本',
                          );
                        } else {
                          notify(
                            cloudStatus?.loggedIn
                              ? '暂未获取到更新信息，请稍后重试'
                              : '请先登录云端账号后再检查更新',
                            true,
                          );
                        }
                      } finally {
                        setCheckingUpdate(false);
                      }
                    }}
                  >
                    {checkingUpdate ? '检查中...' : '检查插件更新'}
                  </button>
                  {extensionUpdate?.updateAvailable && (
                    <button
                      type="button"
                      className="sp-btn primary"
                      onClick={async () => {
                        const res = await sendMessage<{ ok: boolean; error?: string }>(
                          'DOWNLOAD_EXTENSION_UPDATE',
                        );
                        if (res?.ok) {
                          notify('已开始下载最新插件包，解压覆盖后在扩展页点击“重新加载”');
                        } else {
                          notify(res?.error || '下载更新包失败', true);
                        }
                      }}
                    >
                      下载更新包
                    </button>
                  )}
                </div>
              </div>
            </div>
            <div className="sp-card">
              <strong>多目标 AI 平台配置（各自独立保存 Key 与模型）</strong>
              <div className="sp-chips">
                {(state.llmProfiles || []).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`sp-chip ${state.activeLlmProfileId === p.id ? 'active' : ''}`}
                    onClick={() => switchProfileDraft(p.id)}
                  >
                    {p.label}
                    {p.apiKey.trim() ? ' ✓' : ''}
                  </button>
                ))}
              </div>

              <input
                className="sp-input"
                value={state.llmConfig.baseUrl}
                onChange={(e) => updateLlmDraft({ baseUrl: e.target.value })}
                placeholder="Base URL"
              />
              <input
                className="sp-input"
                value={state.llmConfig.model}
                onChange={(e) => updateLlmDraft({ model: e.target.value })}
                placeholder="Model"
              />
              <div className="sp-chips">
                {presetMeta.recommendedModels.map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`sp-chip ${state.llmConfig.model === m ? 'active' : ''}`}
                    onClick={() => updateLlmDraft({ model: m })}
                  >
                    {m}
                  </button>
                ))}
              </div>

              <input
                className="sp-input"
                type="password"
                value={state.llmConfig.apiKey}
                onChange={(e) => updateLlmDraft({ apiKey: e.target.value })}
                placeholder="API Key"
              />
              <input
                className="sp-input"
                value={state.llmConfig.userAgent}
                onChange={(e) => updateLlmDraft({ userAgent: e.target.value })}
                placeholder="User-Agent"
              />
              <div className="sp-row">
                <input
                  className="sp-input"
                  value={state.llmConfig.sessionId}
                  onChange={(e) => updateLlmDraft({ sessionId: e.target.value })}
                />
                <button
                  className="sp-btn"
                  onClick={() => updateLlmDraft({ sessionId: generateSessionId() })}
                >
                  换UUID
                </button>
              </div>

              <div className="sp-row wrap">
                <label className="sp-row sp-muted">
                  <input
                    type="checkbox"
                    checked={Boolean(state.llmConfig.thinkingEnabled)}
                    onChange={(e) => updateLlmDraft({ thinkingEnabled: e.target.checked })}
                  />
                  开启深度思考
                </label>
                <label className="sp-row sp-muted">
                  <input
                    type="checkbox"
                    checked={state.llmConfig.enableStream !== false}
                    onChange={(e) => updateLlmDraft({ enableStream: e.target.checked })}
                  />
                  SSE流式测速
                </label>
                <label className="sp-row sp-muted">
                  <input
                    type="checkbox"
                    checked={state.llmConfig.autoPrefillAiReply}
                    onChange={(e) => updateLlmDraft({ autoPrefillAiReply: e.target.checked })}
                  />
                  自动预填(不发)
                </label>
                <label
                  className="sp-row sp-muted"
                  title={
                    canAutoSendReply
                      ? '仅在抖店中控台生效，对45秒内新评论自动填入并点击发送（人工输入/验证码自动避让）'
                      : '默认关闭仅填入；需管理员在云端后台「团队账号管理」为该员工开启「允许自动回复自动填入发送」权限'
                  }
                  style={{ opacity: canAutoSendReply ? 1 : 0.65 }}
                >
                  <input
                    type="checkbox"
                    checked={autoSendReplyOn}
                    disabled={!canAutoSendReply}
                    onChange={(e) => requestToggleAutoSendAiReply(e.target.checked)}
                  />
                  自动回复填入并发送
                  <span>{canAutoSendReply ? '(管理员已授权)' : '(仅填入·需管理员后台开启)'}</span>
                </label>
                <div
                  className="sp-autosend-guard-row"
                  style={{ opacity: canAutoSendReply ? 1 : 0.65 }}
                >
                  <span className="sp-muted" style={{ whiteSpace: 'nowrap' }}>
                    自动发送策略
                  </span>
                  <select
                    className="sp-select"
                    aria-label="自动发送放行策略"
                    disabled={!canAutoSendReply}
                    value={state.llmConfig.autoSendGuardMode || 'faq_and_safe'}
                    onChange={(e) => {
                      if (!canAutoSendReply) return;
                      const nextMode = e.target.value as AutoSendGuardMode;
                      void persistState(
                        {
                          ...state,
                          llmConfig: {
                            ...state.llmConfig,
                            autoSendGuardMode: nextMode,
                          },
                        },
                        nextMode === 'faq_and_safe'
                          ? '已切换为保守放行（定制/议价/售后转人工）'
                          : '已切换为全部符合条件自动发送',
                      );
                    }}
                  >
                    <option value="faq_and_safe">保守放行(推荐·定制/议价/售后转人工)</option>
                    <option value="all_eligible">全部符合条件自动发送</option>
                  </select>
                </div>
                <div className="sp-row">
                  <span className="sp-muted" style={{ whiteSpace: 'nowrap' }}>
                    队列间隔(ms)
                  </span>
                  <input
                    className="sp-input"
                    style={{ width: 76 }}
                    type="number"
                    min={400}
                    max={15000}
                    step={100}
                    value={state.llmConfig.autoDraftCooldownMs ?? 1500}
                    onChange={(e) =>
                      updateLlmDraft({
                        autoDraftCooldownMs: Math.max(
                          400,
                          Math.min(15000, Number(e.target.value) || 1500),
                        ),
                      })
                    }
                    title="多条提问同时到来时，自动 AI 按此间隔陆续排队出结果"
                  />
                </div>
              </div>

              <div className="sp-row">
                <select
                  className="sp-select"
                  value={state.llmConfig.thinkingParamStyle || 'auto'}
                  onChange={(e) =>
                    updateLlmDraft({ thinkingParamStyle: e.target.value as ThinkingParamStyle })
                  }
                >
                  <option value="auto">自动适配思考参数</option>
                  <option value="thinking_object">thinking: &#123;type&#125;</option>
                  <option value="enable_thinking">enable_thinking</option>
                  <option value="reasoning_effort">reasoning_effort</option>
                  <option value="none">不发思考参数</option>
                </select>
                <input
                  className="sp-input"
                  style={{ width: 85 }}
                  type="number"
                  min={128}
                  max={8192}
                  value={state.llmConfig.maxTokens ?? 512}
                  onChange={(e) =>
                    updateLlmDraft({ maxTokens: Math.max(128, Number(e.target.value) || 512) })
                  }
                  title="最大输出 Token"
                />
              </div>

              {state.llmConfig.thinkingEnabled && (
                <div className="sp-row">
                  <input
                    className="sp-input"
                    type="number"
                    min={256}
                    max={8192}
                    value={state.llmConfig.thinkingBudget ?? 1024}
                    onChange={(e) =>
                      updateLlmDraft({
                        thinkingBudget: Math.max(256, Number(e.target.value) || 1024),
                      })
                    }
                    placeholder="思考预算"
                  />
                  <select
                    className="sp-select"
                    value={
                      state.llmConfig.reasoningEffort === 'none'
                        ? 'medium'
                        : state.llmConfig.reasoningEffort
                    }
                    onChange={(e) =>
                      updateLlmDraft({ reasoningEffort: e.target.value as ReasoningEffort })
                    }
                  >
                    <option value="low">effort: low</option>
                    <option value="medium">effort: medium</option>
                    <option value="high">effort: high</option>
                  </select>
                </div>
              )}

              <details>
                <summary className="sp-muted" style={{ cursor: 'pointer' }}>
                  提示词模板、风格与变量开关
                </summary>
                <div className="sp-chips" style={{ marginTop: 6 }}>
                  {PROMPT_STYLE_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className="sp-chip"
                      onClick={() =>
                        updateLlmDraft({
                          systemPrompt: preset.systemPrompt,
                          warmupSystemPrompt: preset.warmupSystemPrompt,
                          maxReplyChars: preset.maxReplyChars,
                          temperature: preset.temperature,
                        })
                      }
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <div className="sp-chips" style={{ marginTop: 6 }}>
                  {PROMPT_VARIABLES.map((v) => {
                    const checked = (state.llmConfig.promptVariables || []).includes(v.key);
                    return (
                      <label key={v.key} className="sp-chip">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            const next = new Set<PromptVariableKey>(
                              state.llmConfig.promptVariables || [],
                            );
                            if (e.target.checked) next.add(v.key);
                            else next.delete(v.key);
                            updateLlmDraft({ promptVariables: [...next] });
                          }}
                        />{' '}
                        {v.label}
                      </label>
                    );
                  })}
                </div>
                <textarea
                  className="sp-textarea"
                  style={{ marginTop: 6 }}
                  value={state.llmConfig.systemPrompt}
                  onChange={(e) => updateLlmDraft({ systemPrompt: e.target.value })}
                  placeholder="管理员 System Prompt"
                />
                <textarea
                  className="sp-textarea"
                  style={{ marginTop: 6 }}
                  value={state.llmConfig.userPromptTemplate}
                  onChange={(e) => updateLlmDraft({ userPromptTemplate: e.target.value })}
                  placeholder="User Prompt 模板"
                />
              </details>

              {state.llmConfig.customHeaders.map((h, idx) => (
                <div key={h.id} className="sp-row">
                  <input
                    className="sp-input"
                    placeholder="Header 名"
                    value={h.name}
                    onChange={(e) => {
                      const next = [...state.llmConfig.customHeaders];
                      next[idx] = { ...h, name: e.target.value };
                      updateLlmDraft({ customHeaders: next });
                    }}
                  />
                  <input
                    className="sp-input"
                    placeholder="值"
                    value={h.value}
                    onChange={(e) => {
                      const next = [...state.llmConfig.customHeaders];
                      next[idx] = { ...h, value: e.target.value };
                      updateLlmDraft({ customHeaders: next });
                    }}
                  />
                  <button
                    className="sp-btn danger"
                    onClick={() =>
                      updateLlmDraft({
                        customHeaders: state.llmConfig.customHeaders.filter((x) => x.id !== h.id),
                      })
                    }
                  >
                    ×
                  </button>
                </div>
              ))}
              <button
                className="sp-btn"
                onClick={() =>
                  updateLlmDraft({
                    customHeaders: [
                      ...state.llmConfig.customHeaders,
                      { id: generateId('hdr'), name: '', value: '', enabled: true },
                    ],
                  })
                }
              >
                + 添加请求头
              </button>

              <div className="sp-row wrap">
                <button
                  className="sp-btn primary"
                  onClick={() =>
                    void persistState(state, 'AI 配置已保存并同步 DNR 规则', {
                      clearLlmDraftDirty: true,
                    })
                  }
                >
                  保存
                </button>
                <button
                  className="sp-btn"
                  onClick={() => handleAuthorizeOrigin(state.llmConfig.baseUrl)}
                >
                  授权该接口域名
                </button>
                <button
                  className="sp-btn success"
                  disabled={testingLlm}
                  onClick={async () => {
                    setTestingLlm(true);
                    setTestResult(null);
                    const res = await sendMessage<LlmTestResult>('LLM_TEST', state.llmConfig);
                    setTestResult(res);
                    setTestingLlm(false);
                  }}
                >
                  {testingLlm ? '测试中...' : '测试连接'}
                </button>
              </div>
              {testResult && (
                <div className="sp-subbox">
                  <div className="sp-row wrap">
                    <span className={`sp-tag ${testResult.ok ? 'ok' : ''}`}>
                      {testResult.ok ? '成功' : '失败'} · {testResult.status || 'ERR'}
                    </span>
                    <span className="sp-tag q">
                      首字 {testResult.ttftMs ?? testResult.latencyMs}ms
                    </span>
                    <span className="sp-tag ok">{testResult.tokensPerSec ?? 0} tok/s</span>
                  </div>
                  {testResult.rawReply && <div>回复：{testResult.rawReply}</div>}
                  {testResult.error && <div style={{ color: '#fca5a5' }}>{testResult.error}</div>}
                  {testResult.reasoningPreview && (
                    <div className="sp-muted">思考：{testResult.reasoningPreview}</div>
                  )}
                </div>
              )}
            </div>

            <div className="sp-card">
              <strong>管理员屏蔽词与字词门限</strong>
              <div className="sp-row wrap">
                <label className="sp-row sp-muted">
                  <input
                    type="checkbox"
                    checked={state.filterConfig.enableBlockRules !== false}
                    onChange={(e) =>
                      void persistState({
                        ...state,
                        filterConfig: { ...state.filterConfig, enableBlockRules: e.target.checked },
                      })
                    }
                  />
                  启用屏蔽词
                </label>
                <span className="sp-muted">展示≥</span>
                <input
                  className="sp-input"
                  style={{ width: 52 }}
                  type="number"
                  min={0}
                  value={state.filterConfig.minDisplayChars ?? 2}
                  onChange={(e) =>
                    void persistState({
                      ...state,
                      filterConfig: {
                        ...state.filterConfig,
                        minDisplayChars: Math.max(0, Number(e.target.value) || 0),
                      },
                    })
                  }
                />
                <span className="sp-muted">字 · AI≥</span>
                <input
                  className="sp-input"
                  style={{ width: 52 }}
                  type="number"
                  min={0}
                  value={state.filterConfig.minAiDraftChars ?? 2}
                  onChange={(e) =>
                    void persistState({
                      ...state,
                      filterConfig: {
                        ...state.filterConfig,
                        minAiDraftChars: Math.max(0, Number(e.target.value) || 0),
                      },
                    })
                  }
                />
                <span className="sp-muted">字</span>
              </div>
              <div className="sp-row">
                <input
                  className="sp-input"
                  value={newBlockPat}
                  onChange={(e) => setNewBlockPat(e.target.value)}
                  placeholder="新增屏蔽词(如 扣1)"
                />
                <select
                  className="sp-select"
                  style={{ width: 90 }}
                  value={newBlockMode}
                  onChange={(e) => setNewBlockMode(e.target.value as BlockMatchMode)}
                >
                  <option value="core">中心词</option>
                  <option value="exact">精准</option>
                  <option value="broad">广泛</option>
                </select>
                <button
                  className="sp-btn primary"
                  onClick={() => {
                    if (!newBlockPat.trim()) return;
                    const rule: BlockRule = {
                      id: generateId('blk'),
                      pattern: newBlockPat.trim(),
                      mode: newBlockMode,
                      enabled: true,
                    };
                    setNewBlockPat('');
                    void persistState({
                      ...state,
                      filterConfig: {
                        ...state.filterConfig,
                        blockRules: [rule, ...(state.filterConfig.blockRules || [])],
                      },
                    });
                  }}
                >
                  +
                </button>
              </div>
              <div className="sp-chips">
                {(state.filterConfig.blockRules || []).map((r) => (
                  <span key={r.id} className="sp-tag">
                    {r.pattern}({r.mode === 'core' ? '中心' : r.mode === 'exact' ? '精准' : '广泛'}){' '}
                    <button
                      type="button"
                      style={{
                        background: 'none',
                        border: 'none',
                        color: '#fca5a5',
                        cursor: 'pointer',
                        padding: 0,
                      }}
                      onClick={() =>
                        void persistState({
                          ...state,
                          filterConfig: {
                            ...state.filterConfig,
                            blockRules: (state.filterConfig.blockRules || []).filter(
                              (x) => x.id !== r.id,
                            ),
                          },
                        })
                      }
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            </div>

            <div className="sp-card">
              <strong>直播防断流 / 中控台防闲置保活</strong>
              <div className="sp-row wrap">
                <label className="sp-row sp-muted">
                  <input
                    type="checkbox"
                    checked={state.streamKeepaliveConfig.autoClickBottomLeftPrompt}
                    onChange={(e) =>
                      void persistState({
                        ...state,
                        streamKeepaliveConfig: {
                          ...state.streamKeepaliveConfig,
                          autoClickBottomLeftPrompt: e.target.checked,
                        },
                      })
                    }
                  />
                  自动点恢复（含中控台保护弹窗）
                </label>
                <label className="sp-row sp-muted">
                  <input
                    type="checkbox"
                    checked={state.streamKeepaliveConfig.periodicPulseEnabled}
                    onChange={(e) =>
                      void persistState({
                        ...state,
                        streamKeepaliveConfig: {
                          ...state.streamKeepaliveConfig,
                          periodicPulseEnabled: e.target.checked,
                        },
                      })
                    }
                  />
                  定时防闲置保活
                </label>
                <label className="sp-row sp-muted">
                  <input
                    type="checkbox"
                    checked={state.streamKeepaliveConfig.measureOnlyMode}
                    onChange={(e) =>
                      void persistState({
                        ...state,
                        streamKeepaliveConfig: {
                          ...state.streamKeepaliveConfig,
                          measureOnlyMode: e.target.checked,
                        },
                      })
                    }
                  />
                  仅测算断流时长
                </label>
              </div>
              <div className="sp-chips">
                {[2, 3, 4, 5, 8].map((min) => (
                  <button
                    key={min}
                    type="button"
                    className={`sp-chip ${state.streamKeepaliveConfig.pulseIntervalMinutes === min ? 'active' : ''}`}
                    onClick={() =>
                      void persistState({
                        ...state,
                        streamKeepaliveConfig: {
                          ...state.streamKeepaliveConfig,
                          pulseIntervalMinutes: min,
                        },
                      })
                    }
                  >
                    每{min}分保活
                  </button>
                ))}
              </div>
              <div className="sp-between">
                <span className="sp-muted">
                  实测样本 {pauseSummary.sampleCount} · 最短{' '}
                  {pauseSummary.minTimeoutSec ? `${pauseSummary.minTimeoutSec}s` : '-'} · 建议每{' '}
                  {pauseSummary.recommendedPulseMinutes}分
                </span>
                <div className="sp-row">
                  <button
                    className="sp-btn"
                    onClick={() =>
                      void sendMessage('STREAM_KEEPALIVE_CMD', { action: 'recover_now' }).then(() =>
                        notify('已触发检查并点击保护恢复按钮'),
                      )
                    }
                  >
                    点恢复
                  </button>
                  <button
                    className="sp-btn"
                    onClick={() =>
                      void sendMessage('STREAM_KEEPALIVE_CMD', { action: 'pulse_now' })
                    }
                  >
                    立即测试
                  </button>
                  <button
                    className="sp-btn danger"
                    onClick={() => void persistState({ ...state, streamPauseSamples: [] })}
                  >
                    清空样本
                  </button>
                </div>
              </div>
            </div>

            {(llmLogs.length > 0 || cacheTestResult !== null) && (
              <div className="sp-card">
                <div className="sp-between">
                  <strong>
                    请求日志 ({llmLogs.length}) · 均首字 {llmMetrics.avgTtftMs || '-'}ms ·{' '}
                    {llmMetrics.avgTokensPerSec || '-'} tok/s
                    {(llmMetrics.totalPromptTokens || 0) > 0
                      ? ` · 缓存命中 ${llmMetrics.cacheHitRatePct || 0}%`
                      : ''}
                  </strong>
                  <div className="sp-row">
                    <button
                      className="sp-btn primary"
                      disabled={cacheTestLoading}
                      title="连续发送 2 条同前缀问题实测接口是否支持 KV Prefix Cache"
                      onClick={async () => {
                        setCacheTestLoading(true);
                        try {
                          const res = await sendMessage<LlmCacheTestResult>('LLM_CACHE_TEST');
                          setCacheTestResult(res);
                          const init = await sendMessage<{ llmLogs?: LlmLogEntry[] }>('GET_INIT_DATA');
                          if (init?.llmLogs) setLlmLogs(init.llmLogs);
                        } finally {
                          setCacheTestLoading(false);
                        }
                      }}
                    >
                      {cacheTestLoading ? '测缓存中...' : '测缓存命中'}
                    </button>
                    <button
                      className="sp-btn"
                      onClick={async () => {
                        await sendMessage('CLEAR_LOGS');
                        setLlmLogs([]);
                        setCacheTestResult(null);
                      }}
                    >
                      清空
                    </button>
                  </div>
                </div>
                {cacheTestResult && (
                  <div className="sp-subbox">
                    <span className={`sp-tag ${cacheTestResult.hitRatePct > 0 ? 'ok' : 'amber'}`}>
                      {cacheTestResult.model} · 前缀 #{cacheTestResult.prefixHash || '-'} (~
                      {cacheTestResult.prefixTokens} tok) · R1 输入{' '}
                      {cacheTestResult.round1.promptTokens ?? '-'} (缓存{' '}
                      {cacheTestResult.round1.cachedPromptTokens ?? 0}) → R2 输入{' '}
                      {cacheTestResult.round2.promptTokens ?? '-'} (缓存{' '}
                      {cacheTestResult.round2.cachedPromptTokens ?? 0})
                    </span>
                    <span className="sp-muted">{cacheTestResult.diagnosis}</span>
                  </div>
                )}
                {llmLogs.slice(0, 6).map((l) => (
                  <div key={l.id} className="sp-subbox">
                    <span className={`sp-tag ${l.ok ? 'ok' : ''}`}>
                      {l.kind}
                      {l.model ? `(${l.model.split('/').pop()})` : ''} · {l.status || 'ERR'} · 首字{' '}
                      {l.ttftMs ?? l.latencyMs}ms · {l.tokensPerSec ?? 0} tok/s
                      {typeof l.promptTokens === 'number'
                        ? ` · 输入 ${l.promptTokens}${typeof l.cachedPromptTokens === 'number' ? ` (缓存 ${l.cachedPromptTokens})` : ''}`
                        : ''}
                      {typeof l.matchedProductCount === 'number' &&
                      typeof l.totalCatalogProductCount === 'number'
                        ? ` · 筛 ${l.matchedProductCount}/${l.totalCatalogProductCount}款`
                        : ''}
                      {l.systemPrefixHash
                        ? ` · 前缀 #${l.systemPrefixHash}(~${l.systemPrefixTokens ?? 0})`
                        : ''}
                    </span>
                    {l.error && <span style={{ color: '#fca5a5' }}>{l.error}</span>}
                    {l.reasoningPreview && (
                      <span className="sp-muted">思考：{l.reasoningPreview}</span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {page === 'workspace' && showAdminPane && consoleSubTab === 'comments' && (
        <div
          className={`sp-footer ${
            isConsoleMode && page === 'workspace' ? 'zkb-workspace-footer' : ''
          }`}
        >
          {learnSuggestion && (
            <div className="sp-learn-banner">
              <span>💡 记住刚才微调的标准答法？AI 下次自动照答</span>
              <div className="sp-row">
                <button
                  type="button"
                  className="sp-btn xs primary"
                  disabled={savingMemory}
                  onClick={() =>
                    void handleSaveAiMemory({
                      question: learnSuggestion.question,
                      wrongAnswer: learnSuggestion.wrongAnswer,
                      preferredAnswer: learnSuggestion.preferredAnswer,
                      kind: 'correction',
                    })
                  }
                >
                  {savingMemory ? '记住中...' : '记住'}
                </button>
                <button
                  type="button"
                  className="sp-btn xs"
                  onClick={() => setLearnSuggestion(null)}
                >
                  忽略
                </button>
              </div>
            </div>
          )}
          <div className="sp-between">
            <span className="sp-muted">
              {isDualMode ? '管理员答疑草稿（只填答疑，不发）' : '待确认编辑框（只填不发）'}
            </span>
            <span className="sp-muted zkb-tabular">
              {composerText.length}/{state.llmConfig.maxReplyChars}字
            </span>
          </div>
          <textarea
            className="sp-textarea"
            value={composerText}
            onChange={(e) => setComposerText(e.target.value)}
            placeholder="微调 AI / FAQ 建议后填入直播间..."
          />
          <div className="sp-row">
            <button
              className="sp-btn success zkb-cmt-fill-btn"
              style={{ flex: 1 }}
              onClick={() => void handleFill(composerText, activeCommentId, 'composer')}
            >
              {isConsoleMode && activeCommentId && replyToCommentEnabled
                ? '点选并填入'
                : isConsoleMode
                  ? '直接填入'
                  : '填入答疑'}
            </button>
            {isConsoleMode && activeCommentId && replyToCommentEnabled && (
              <button
                className="sp-btn"
                onClick={() => void handleFill(composerText, activeCommentId, 'composer', false)}
              >
                直接填入
              </button>
            )}
            <button
              className="sp-btn"
              onClick={() => {
                setComposerText('');
                setActiveCommentId(undefined);
              }}
            >
              清空
            </button>
          </div>
        </div>
      )}

      {autoSendConfirmOpen && (
        <div
          className="sp-autosend-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="sp-autosend-modal-title"
          onClick={() => {
            setAutoSendConfirmOpen(false);
            setAutoSendConfirmAck(false);
          }}
        >
          <div className="sp-autosend-modal" onClick={(e) => e.stopPropagation()}>
            <div id="sp-autosend-modal-title" className="sp-autosend-modal-title">
              ⚠️ 确认开启「自动回复自动填入并发送」？
            </div>

            <div className="sp-autosend-risk-box">
              <ul>
                <li>
                  开启后，AI 对 45 秒内新评论生成的答疑将
                  <strong>自动填入中控台并直接点击发送</strong>，不再等待人工确认；
                </li>
                <li className="critical">
                  <strong>重要风险提示</strong>：AI
                  回答完全依赖云端商品参数、FAQ 话术、禁用词与纠错记忆。
                  <strong>
                    若数据后台尚未完善，AI 可能会乱回复、报错参数或引发合规风险，请务必确保数据后台已完善好！
                  </strong>
                </li>
                <li>
                  建议先在「仅填入」模式下观察一段时间 AI
                  建议质量，确认稳定后再开启；人工打字或遇验证码时系统会自动避让，也可随时一键关闭。
                </li>
              </ul>
            </div>

            <div className="sp-autosend-guard-group" role="radiogroup" aria-label="自动发送放行策略">
              <span className="sp-autosend-section-label">放行策略选择</span>
              <label
                className={`sp-autosend-guard-option ${
                  autoSendConfirmGuardMode === 'faq_and_safe' ? 'active' : ''
                }`}
              >
                <input
                  type="radio"
                  name="sp-autosend-guard-mode"
                  checked={autoSendConfirmGuardMode === 'faq_and_safe'}
                  onChange={() => setAutoSendConfirmGuardMode('faq_and_safe')}
                />
                <span>
                  <strong>保守放行（推荐）</strong>
                  <small>仅常规问询/FAQ 自动发送，定制/议价/售后/不确定回复转人工确认</small>
                </span>
              </label>
              <label
                className={`sp-autosend-guard-option ${
                  autoSendConfirmGuardMode === 'all_eligible' ? 'active' : ''
                }`}
              >
                <input
                  type="radio"
                  name="sp-autosend-guard-mode"
                  checked={autoSendConfirmGuardMode === 'all_eligible'}
                  onChange={() => setAutoSendConfirmGuardMode('all_eligible')}
                />
                <span>
                  <strong>全部符合条件放行</strong>
                  <small>除禁用词、45 秒超时、人工输入/验证码避让外，其余 AI 回复均自动发送</small>
                </span>
              </label>
            </div>

            <label className="sp-autosend-ack">
              <input
                type="checkbox"
                checked={autoSendConfirmAck}
                onChange={(e) => setAutoSendConfirmAck(e.target.checked)}
              />
              <span>我已确认云端数据后台已完善好，并充分了解开启自动发送的风险</span>
            </label>

            <div className="sp-autosend-modal-foot">
              <button
                type="button"
                className="sp-btn"
                onClick={() => {
                  setAutoSendConfirmOpen(false);
                  setAutoSendConfirmAck(false);
                }}
              >
                取消（保持仅填入）
              </button>
              <button
                type="button"
                className="sp-btn sp-autosend-confirm-btn"
                disabled={!canAutoSendReply || !autoSendConfirmAck}
                onClick={() => {
                  if (!canAutoSendReply || !autoSendConfirmAck) return;
                  const chosenMode = autoSendConfirmGuardMode;
                  setAutoSendConfirmOpen(false);
                  setAutoSendConfirmAck(false);
                  void persistState(
                    {
                      ...state,
                      llmConfig: {
                        ...state.llmConfig,
                        autoSendAiReply: true,
                        autoSendGuardMode: chosenMode,
                      },
                    },
                    state.llmConfig.autoDraftMode === 'off'
                      ? '已开启自动回复发送，请同时将“自动AI”切换为开启模式'
                      : chosenMode === 'faq_and_safe'
                        ? '已开启中控台自动回复自动发送（保守放行：高风险咨询转人工）'
                        : '已开启中控台自动回复自动发送（全部符合条件放行，人工输入/验证码自动避让）',
                  );
                }}
              >
                确认开启自动发送
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const rootEl = typeof document !== 'undefined' ? document.getElementById('root') : null;
if (rootEl) {
  createRoot(rootEl).render(
    <SidePanelErrorBoundary>
      <SidePanelApp />
    </SidePanelErrorBoundary>,
  );
}
