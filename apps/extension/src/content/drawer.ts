import {
  APP_FULL_TITLE,
  APP_VERSION_TAG,
  applyLlmProfileToConfig,
  buildBlankProductLinkTemplate,
  buildBuyerJourneySequence,
  collectAllStoreWarmupTexts,
  createWarmupFromQuestion,
  evaluateCommentFilter,
  exportFaqsToCsv,
  exportTopicsToCsv,
  exportTopicsToMarkdown,
  extractMentionedLinkNumbers,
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
  normalizeText,
  parseFaqText,
  parseWarmupText,
  pickWarmupSuggestions,
  PROMPT_STYLE_PRESETS,
  PROMPT_VARIABLES,
  sanitizeBuyerJourneyVersionsForStore,
  suggestNextLinkNo,
  summarizePauseSamples,
  summarizeTopics,
  wrapAiRepliesAsBuyerJourney,
  type AssistantStateBundle,
  type AutoAiQueueStatus,
  type AutoDraftMode,
  type AutoExplainConfig,
  type AutoExplainUiSnapshot,
  type BlockMatchMode,
  type BuyerJourneyStep,
  type CloudClientStatus,
  type CommentItem,
  type ConsoleVideoMode,
  type ExplainingDetectionResult,
  type ExtensionUpdateInfo,
  type FillResult,
  type KnowledgeDocItem,
  type LiveConsoleMetricsSnapshot,
  type LiveConsoleProductItem,
  type LlmDraftResult,
  type LlmTestResult,
  type PageMode,
  type PromptVariableKey,
  type RemoteNoticePayload,
  type StreamKeepaliveStatus,
  type TopicRecord,
  type UserContextTurn,
  type WarmupTopicItem,
  type WorkspaceRoleMode,
} from '@douyin-assistant/shared';
import {
  buildStepStatusesFromSent,
  findNextUnsentStepIdx,
  normalizeWarmupKey,
  pickBestVersionAndProgress,
} from '../sidepanel/journey-progress.js';
import { renderAutoExplainSlotDom } from './auto-explain-ui.js';
import { DRAWER_CSS } from './drawer-styles.js';

export interface DrawerCallbacks {
  onSaveState: (next: AssistantStateBundle) => Promise<void>;
  onFill: (
    text: string,
    commentId?: string,
    source?: string,
    onlyIfEmpty?: boolean,
    options?: {
      replyToComment?: boolean;
      commentAuthor?: string;
      commentText?: string;
      pinAfterPublish?: boolean;
      autoSend?: boolean;
    },
  ) => Promise<FillResult>;
  onSendPrefilled?: (text: string) => Promise<{ ok: boolean; sent: boolean; message: string }>;
  onSelectComment?: (comment: CommentItem) => Promise<{
    ok: boolean;
    mentionPrefix?: string;
    replyBannerText?: string;
    error?: string;
  }>;
  onRefreshConsoleData?: () => Promise<void>;
  onSetAutoKeepLatest?: (enabled: boolean) => Promise<void>;
  onLocateProduct?: (linkIndex: number, productId?: string, title?: string) => Promise<boolean> | boolean;
  onAiDraft: (comment: CommentItem, userContext: UserContextTurn[]) => Promise<LlmDraftResult>;
  onAiWarmup: (
    recentWarmups: string[],
    recentViewerTopics: string[],
    opts?: { journeyMode?: boolean; targetLinkNo?: string },
  ) => Promise<LlmDraftResult>;
  onLlmTest: (config: AssistantStateBundle['llmConfig']) => Promise<LlmTestResult>;
  onSyncPull: () => Promise<{ ok: boolean; state?: AssistantStateBundle; error?: string }>;
  onSyncPush: () => Promise<{ ok: boolean; error?: string }>;
  onClearTopics: () => Promise<void>;
  onOpenSidePanel: () => Promise<void>;
  onSwitchStore: (storeId: string) => Promise<{ ok: boolean; state?: AssistantStateBundle }>;
  onBindCurrentRoom: (storeId: string) => Promise<{ ok: boolean; state?: AssistantStateBundle }>;
  onKeepaliveCmd: (action: 'pulse_now' | 'recover_now') => Promise<void>;
  onCloudLogin?: (
    serverUrl: string,
    username: string,
    password: string,
  ) => Promise<{
    ok: boolean;
    status?: CloudClientStatus;
    state?: AssistantStateBundle;
    error?: string;
  }>;
  onCloudLogout?: () => Promise<{ ok: boolean; status?: CloudClientStatus }>;
  onCloudSyncNow?: () => Promise<{
    ok: boolean;
    status?: CloudClientStatus;
    state?: AssistantStateBundle;
    error?: string;
  }>;
  onDownloadUpdate?: () => Promise<{ ok: boolean; error?: string }>;
  onCheckUpdate?: () => Promise<{ ok: boolean; info?: ExtensionUpdateInfo | null }>;
  onBackfillAutoAi?: () => Promise<{ ok: boolean; queuedCount?: number }>;
  onSyncCloudProducts?: () => Promise<{ ok: boolean; products?: LiveConsoleProductItem[] }>;
  onSaveAiMemory?: (payload: {
    question: string;
    preferredAnswer: string;
    wrongAnswer?: string;
    kind?: 'correction' | 'approved_example';
  }) => Promise<{
    ok: boolean;
    cloudSynced?: boolean;
    error?: string;
    state?: AssistantStateBundle;
  }>;
  onAutoExplainUpdateConfig?: (patch: Partial<AutoExplainConfig>) => Promise<void> | void;
  onAutoExplainCancelTask?: () => void;
  onAutoExplainTriggerNow?: () => Promise<void> | void;
  onAutoExplainReturnNow?: () => Promise<void> | void;
  onAutoExplainExtend?: (seconds: number) => void;
  onAutoExplainSetDefaultMain?: (linkIndex: number | null) => Promise<void> | void;
  onAutoExplainConfirmProposal?: (
    proposalId: string,
    linkIndex: number,
    alsoExplain: boolean,
  ) => Promise<void> | void;
  onAutoExplainDismissProposal?: (proposalId: string) => void;
  onAutoExplainCaptureRef?: (linkIndex: number) => Promise<boolean> | boolean;
  onAutoExplainVerifyNow?: () => Promise<void> | void;
  onAutoExplainManualExplain?: (linkIndex: number) => Promise<void> | void;
  onAutoExplainClearRefs?: () => Promise<void> | void;
  onAutoExplainDeleteRef?: (refId: string) => Promise<void> | void;
  onAutoExplainSetVisualNote?: (linkIndex: number, note: string) => Promise<void> | void;
}

type DrawerPage = 'workspace' | 'knowledge' | 'settings';

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function downloadText(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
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

export const SHOW_IN_PAGE_DRAWER_STORAGE_KEY = 'jjzl_show_in_page_drawer_v1';

export class AssistantDrawer {
  private host: HTMLElement;
  private shadow: ShadowRoot;
  private callbacks: DrawerCallbacks;

  private state: AssistantStateBundle;
  private comments: CommentItem[] = [];
  private topicRecords: TopicRecord[] = [];
  private bridgeConnected = false;
  private cloudStatus: CloudClientStatus | null = null;
  private keepaliveStatus: StreamKeepaliveStatus | null = null;
  private extensionUpdate: ExtensionUpdateInfo | null = null;

  private collapsed = false;
  private page: DrawerPage = 'workspace';
  private unreadQuestions = 0;
  private showBlockedInAdmin = false;

  private draftsByComment = new Map<string, string[]>();
  private draftIndexByComment = new Map<string, number>();
  private filledReplies = new Map<string, string>();
  private loadingDraftIds = new Set<string>();
  private expandedFaqIds = new Set<string>();
  private openMoreMenuId: string | null = null;
  private memoryEditState: {
    commentId: string;
    question: string;
    wrongAnswer?: string;
    preferredAnswer: string;
  } | null = null;
  private filterDrawerOpen = false;
  private autoAiQueueStatus: AutoAiQueueStatus | null = null;
  private composerText = '';
  private activeCommentId: string | undefined;
  private pageMode: PageMode = 'live_room';
  private consoleVideoMode: ConsoleVideoMode = 'no_video';
  private consoleSubTab: 'comments' | 'products' = 'comments';
  private replyToCommentEnabled = true;
  private autoKeepLatestEnabled = true;
  private selectedTagFilter = 'ALL';
  private liveProducts: LiveConsoleProductItem[] = [];
  private liveMetrics: LiveConsoleMetricsSnapshot | null = null;
  private explainingDetection: ExplainingDetectionResult | null = null;
  private productSearchQuery = '';
  private consoleDockPush = true;
  private consoleCompactWidth = false;
  private pinAfterPublish = false;
  private autoExplainSnap: AutoExplainUiSnapshot | null = null;
  private autoExplainPanelOpen = false;
  private autoExplainAlsoSwitch = true;
  private autoExplainSlot: HTMLDivElement | null = null;
  private publicRepliedMap = new Map<string, string>();
  private pinHighIntent = (() => {
    try {
      return window.localStorage.getItem('jjzl_pin_high_intent') !== '0';
    } catch {
      return true;
    }
  })();
  private highIntentSound = (() => {
    try {
      return window.localStorage.getItem('jjzl_high_intent_sound') !== '0';
    } catch {
      return true;
    }
  })();
  private lastHighIntentChimeAt = 0;
  private lastHighIntentRefreshAt = 0;
  private lastExplainingLinkNo = '';
  private prevHtmlPaddingRight: string | null = null;
  private prevHtmlBoxSizing: string | null = null;

  private lastInteractionAt = Date.now();
  private lastWarmupAlertAt = 0;
  private recentUsedWarmups: string[] = [];
  private sentWarmupNorms = new Set<string>();
  private currentWarmupSuggestions: WarmupTopicItem[] = [];
  private journeySteps: BuyerJourneyStep[] = [];
  private journeyStepIdx = 0;
  private journeyRound = 1;
  private journeyLinkNo = '';
  private journeyAiReady = false;
  private journeyStatuses: Record<
    number,
    { status: 'pending' | 'prefilling' | 'prefilled' | 'sending' | 'sent' | 'failed'; note?: string }
  > = {};
  private journeyAutoRunning = false;
  private journeyQueueEpoch = 0;
  private journeyIntervalSec = 15;
  private journeyTimerId: number | null = null;
  private warmupBannerVisible = false;
  private loadingAiWarmup = false;

  private editingWarmupId: string | null = null;
  private editingDocId: string | null = null;

  private toastMsg = '';
  private toastErr = false;
  private invalidatedNotice = false;
  private testDiagText = '';
  private importRawText = '';

  private pillEl!: HTMLButtonElement;
  private drawerEl!: HTMLDivElement;
  private roleBarEl!: HTMLDivElement;
  private roleSwitchEl!: HTMLDivElement;
  private consoleHeaderEl!: HTMLDivElement;
  private storeSelectEl!: HTMLSelectElement;
  private adminRoleBtn!: HTMLButtonElement;
  private warmupRoleBtn!: HTMLButtonElement;
  private dualRoleBtn!: HTMLButtonElement;
  private subnavBarEl!: HTMLDivElement;
  private subnavTitleEl!: HTMLSpanElement;
  private toastSlot!: HTMLDivElement;
  private updateNoticeSlot!: HTMLDivElement;
  private bodyEl!: HTMLDivElement;
  private footerEl!: HTMLDivElement;
  private bridgeDotEl!: HTMLSpanElement;
  private modeBtnEl!: HTMLButtonElement;

  private liveCommentsWrap: HTMLDivElement | null = null;
  private queueStatusEl: HTMLDivElement | null = null;
  private deferredBannerEl: HTMLButtonElement | null = null;
  private deferredNewCount = 0;
  private composerTextareaEl: HTMLTextAreaElement | null = null;
  private composerCounterEl: HTMLSpanElement | null = null;
  private knowledgeStatsWrap: HTMLDivElement | null = null;
  private warmupProgressSlot: HTMLDivElement | null = null;

  private commentFlushTimer: number | null = null;
  private timerHandle: number | null = null;
  private hostVisible = false;

  constructor(initialState: AssistantStateBundle, callbacks: DrawerCallbacks) {
    this.state = initialState;
    this.callbacks = callbacks;
    try {
      this.consoleDockPush = window.localStorage.getItem('jjzl_console_dock_push') !== '0';
      this.consoleCompactWidth = window.localStorage.getItem('jjzl_console_compact') === '1';
    } catch {
      // ignore storage access issues
    }

    const existing = document.getElementById('douyin-live-assistant-host');
    if (existing) existing.remove();

    this.host = document.createElement('div');
    this.host.id = 'douyin-live-assistant-host';
    // Hidden by default so users get only the native squeezing Chrome Side Panel without duplicate UI.
    this.host.style.display = 'none';
    this.shadow = this.host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = DRAWER_CSS;
    this.shadow.appendChild(style);

    this.buildShell();
    document.documentElement.appendChild(this.host);

    this.refreshWarmupPool(false);
    this.renderAll();

    this.timerHandle = window.setInterval(() => this.onTick(), 1000);
  }

  private consoleMetricsExpanded = false;

  destroy(): void {
    this.stopJourneyAutoQueue();
    if (this.timerHandle !== null) {
      window.clearInterval(this.timerHandle);
      this.timerHandle = null;
    }
    if (this.commentFlushTimer !== null) {
      window.clearTimeout(this.commentFlushTimer);
      this.commentFlushTimer = null;
    }
    this.restorePageDockOffset();
    this.host.remove();
  }

  setHostVisible(visible: boolean): void {
    this.hostVisible = Boolean(visible);
    this.host.style.display = this.hostVisible ? '' : 'none';
    this.syncPageDockOffset();
    if (this.hostVisible) {
      this.renderAll();
    }
  }

  private restorePageDockOffset(): void {
    if (this.prevHtmlPaddingRight !== null) {
      document.documentElement.style.paddingRight = this.prevHtmlPaddingRight;
      this.prevHtmlPaddingRight = null;
    }
    if (this.prevHtmlBoxSizing !== null) {
      document.documentElement.style.boxSizing = this.prevHtmlBoxSizing;
      this.prevHtmlBoxSizing = null;
    }
  }

  private syncPageDockOffset(): void {
    this.drawerEl?.classList.toggle('compact', this.consoleCompactWidth);
    const shouldPush =
      this.hostVisible && this.isConsoleMode && !this.collapsed && this.consoleDockPush;
    if (!shouldPush) {
      this.restorePageDockOffset();
      return;
    }
    if (this.prevHtmlPaddingRight === null) {
      this.prevHtmlPaddingRight = document.documentElement.style.paddingRight || '';
    }
    if (this.prevHtmlBoxSizing === null) {
      this.prevHtmlBoxSizing = document.documentElement.style.boxSizing || '';
    }
    const offsetPx = this.consoleCompactWidth ? 334 : 376;
    document.documentElement.style.boxSizing = 'border-box';
    document.documentElement.style.paddingRight = `${offsetPx}px`;
  }

  private get isBridgeOwned(): boolean {
    return this.state.mode === 'bridge' && this.bridgeConnected;
  }

  showInvalidatedNotice(): void {
    this.invalidatedNotice = true;
    this.stopJourneyAutoQueue();
    if (this.timerHandle !== null) {
      window.clearInterval(this.timerHandle);
      this.timerHandle = null;
    }
    this.showToast('扩展已更新或重载，请刷新当前直播间页面恢复连接', true);
  }

  resetInteractionTimer(): void {
    this.lastInteractionAt = Date.now();
    this.warmupBannerVisible = false;
    this.renderPill();
    this.renderWarmupStatusBar();
  }

  setKeepaliveStatus(status: StreamKeepaliveStatus): void {
    this.keepaliveStatus = status;
    this.renderPill();
    if (
      this.page === 'workspace' &&
      (this.state.roleMode === 'warmup' || this.state.roleMode === 'dual')
    ) {
      this.renderWarmupStatusBar();
    }
  }

  setState(next: AssistantStateBundle, topics?: TopicRecord[]): void {
    this.state = next;
    if (topics) this.topicRecords = topics;
    this.renderHeader();
    this.renderStoreSelect();
    this.renderRoleSwitch();
    this.refreshWarmupPool(false);
    this.renderPage();
  }

  setCloudStatus(status: CloudClientStatus): void {
    this.cloudStatus = status;
    if (this.page === 'settings') this.renderPage();
  }

  setRoomMeta(meta: {
    pageMode?: PageMode;
    consoleVideoMode?: ConsoleVideoMode;
    roomId?: string;
    roomTitle?: string;
  }): void {
    const prevPageMode = this.pageMode;
    const prevVideoMode = this.consoleVideoMode;
    if (meta.pageMode) this.pageMode = meta.pageMode;
    if (meta.consoleVideoMode) this.consoleVideoMode = meta.consoleVideoMode;
    if (this.pageMode === 'live_control') {
      this.drawerEl.querySelector('.mode-gate-overlay')?.remove();
    }
    if (prevPageMode !== this.pageMode || prevVideoMode !== this.consoleVideoMode) {
      this.renderAll();
    }
  }

  private isJourneyInProgress(): boolean {
    if (this.journeyAutoRunning) return true;
    if (this.journeySteps.length === 0) return false;
    const sentCountInCurrent = Object.values(this.journeyStatuses).filter(
      (s) => s.status === 'sent' || s.status === 'prefilled',
    ).length;
    return (
      (this.journeyStepIdx > 0 || sentCountInCurrent > 0) &&
      this.journeyStepIdx < this.journeySteps.length
    );
  }

  setLiveProducts(products: LiveConsoleProductItem[]): void {
    this.liveProducts = products;
    const nextExplaining = this.getCurrentExplainingLinkNo();
    const explainingChanged = nextExplaining !== this.lastExplainingLinkNo;
    if (explainingChanged) {
      this.lastExplainingLinkNo = nextExplaining;
      if (!this.isJourneyInProgress()) {
        this.refreshWarmupPool(false);
      }
    }
    this.renderConsoleBar();
    if (this.page === 'workspace') {
      if (this.consoleSubTab === 'products' || !this.isConsoleMode || explainingChanged) {
        this.renderPage();
      }
    }
  }

  setLiveMetrics(snapshot: LiveConsoleMetricsSnapshot): void {
    this.liveMetrics = snapshot;
    const nextExplaining = this.getCurrentExplainingLinkNo();
    const explainingChanged = nextExplaining !== this.lastExplainingLinkNo;
    if (explainingChanged) {
      this.lastExplainingLinkNo = nextExplaining;
      if (!this.isJourneyInProgress()) {
        this.refreshWarmupPool(false);
      }
    }
    this.renderConsoleBar();
    if (explainingChanged && this.page === 'workspace' && !this.isConsoleMode) {
      this.renderPage();
    }
  }

  setExplainingDetection(detection: ExplainingDetectionResult | null): void {
    this.explainingDetection = detection;
    const nextExplaining = this.getCurrentExplainingLinkNo();
    const explainingChanged = nextExplaining !== this.lastExplainingLinkNo;
    if (explainingChanged) {
      this.lastExplainingLinkNo = nextExplaining;
      if (!this.isJourneyInProgress()) {
        this.refreshWarmupPool(false);
      }
    }
    this.renderConsoleBar();
    if (explainingChanged && this.page === 'workspace' && !this.isConsoleMode) {
      this.renderPage();
    }
  }

  private getCurrentExplainingLinkNo(): string {
    if (this.explainingDetection?.linkNo?.trim()) {
      return this.explainingDetection.linkNo.trim();
    }
    if (this.explainingDetection?.linkIndex && this.explainingDetection.linkIndex > 0) {
      return `${this.explainingDetection.linkIndex}号链接`;
    }
    const prod = this.liveProducts.find((p) => p.isExplaining);
    if (prod?.linkNo) return prod.linkNo;
    if (prod && prod.linkIndex > 0) return `${prod.linkIndex}号链接`;
    return String(this.liveMetrics?.explainingLinkNo || '').trim();
  }

  private playHighIntentChime(): void {
    if (!this.hostVisible || !this.highIntentSound) return;
    const now = Date.now();
    if (now - this.lastHighIntentChimeAt < 8_000) return;
    this.lastHighIntentChimeAt = now;
    try {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;
      const ctx = new AudioCtor();
      if (ctx.state === 'suspended') {
        void ctx.close().catch(() => {});
        return;
      }
      let closed = false;
      const closeCtx = () => {
        if (closed) return;
        closed = true;
        void ctx.close().catch(() => {});
      };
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
      osc.addEventListener('ended', closeCtx, { once: true });
      osc.start();
      osc.stop(ctx.currentTime + 0.25);
      window.setTimeout(closeCtx, 500);
    } catch {
      // autoplay restriction or unsupported AudioContext
    }
  }

  setAutoKeepLatest(enabled: boolean): void {
    this.autoKeepLatestEnabled = Boolean(enabled);
    if (this.page === 'workspace' && this.pageMode === 'live_control') {
      this.renderConsoleBar();
    }
  }

  setAutoExplainSnapshot(snap: AutoExplainUiSnapshot): void {
    this.autoExplainSnap = snap;
    if (this.autoExplainSlot) {
      this.renderAutoExplainSlot();
    } else if (this.isConsoleMode && this.page === 'workspace') {
      this.renderConsoleBar();
    }
  }

  showExternalToast(msg: string, err = false): void {
    this.showToast(msg, err);
  }

  private renderAutoExplainSlot(): void {
    if (!this.autoExplainSlot) return;
    renderAutoExplainSlotDom(this.autoExplainSlot, this.autoExplainSnap, this.liveProducts, {
      panelOpen: this.autoExplainPanelOpen,
      alsoSwitch: this.autoExplainAlsoSwitch,
      onTogglePanel: () => {
        this.autoExplainPanelOpen = !this.autoExplainPanelOpen;
        this.renderAutoExplainSlot();
      },
      onChangeAlsoSwitch: (checked) => {
        this.autoExplainAlsoSwitch = checked;
      },
      onUpdateConfig: (patch) => this.callbacks.onAutoExplainUpdateConfig?.(patch),
      onCancelTask: () => this.callbacks.onAutoExplainCancelTask?.(),
      onTriggerNow: () => this.callbacks.onAutoExplainTriggerNow?.(),
      onReturnNow: () => this.callbacks.onAutoExplainReturnNow?.(),
      onExtend: (sec) => this.callbacks.onAutoExplainExtend?.(sec),
      onSetDefaultMain: (linkIndex) => this.callbacks.onAutoExplainSetDefaultMain?.(linkIndex),
      onConfirmProposal: (id, linkIndex, alsoExplain) =>
        this.callbacks.onAutoExplainConfirmProposal?.(id, linkIndex, alsoExplain),
      onDismissProposal: (id) => this.callbacks.onAutoExplainDismissProposal?.(id),
      onVerifyNow: () => this.callbacks.onAutoExplainVerifyNow?.(),
      onClearRefs: () => this.callbacks.onAutoExplainClearRefs?.(),
      onDeleteRef: (refId) => this.callbacks.onAutoExplainDeleteRef?.(refId),
    });
  }

  private get isConsoleMode(): boolean {
    return this.pageMode === 'live_control';
  }

  private showModeGate(): void {
    if (this.isConsoleMode) {
      this.drawerEl.querySelector('.mode-gate-overlay')?.remove();
      return;
    }
    this.drawerEl.querySelector('.mode-gate-overlay')?.remove();
    const overlay = el('div', 'mode-gate-overlay');
    const card = el('div', 'mode-gate-card');
    card.append(
      el('span', 'tag q', '开始前确认工作模式'),
      el('div', 'section-title', '请选择本次直播的工作模式'),
      el(
        'div',
        'muted',
        '管理员答疑、暖场提问和双模式使用不同界面。双模式会同时展示两个独立分区，所有填入按钮都会标明用途，减少误填。',
      ),
    );
    const choices: Array<{
      mode: WorkspaceRoleMode;
      title: string;
      desc: string;
      className: string;
    }> = [
      {
        mode: 'admin',
        title: '管理员 · 答疑模式',
        desc: '只显示观众问题、FAQ 与 AI 答疑回复',
        className: 'admin',
      },
      {
        mode: 'warmup',
        title: '暖场 · 提问模式',
        desc: '只显示冷场监测、暖场话题与快捷话术',
        className: 'warmup',
      },
      {
        mode: 'dual',
        title: '双模式 · 独立分区',
        desc: '同时显示答疑区与暖场区，分别标识填入按钮',
        className: 'dual',
      },
    ];
    for (const item of choices) {
      const btn = el('button', `mode-gate-choice ${item.className}`) as HTMLButtonElement;
      btn.type = 'button';
      btn.append(el('strong', '', item.title), el('span', '', item.desc));
      btn.addEventListener('click', () => {
        overlay.remove();
        void this.switchRoleMode(item.mode);
      });
      card.appendChild(btn);
    }
    overlay.appendChild(card);
    this.drawerEl.appendChild(overlay);
  }

  showRemoteNotice(notice: RemoteNoticePayload): void {
    const displayMode =
      notice.displayMode || (notice.level === 'warning' ? 'modal' : 'toast');
    if (displayMode === 'toast') {
      this.showToast(`【${notice.from}】${notice.message}`, notice.level === 'warning');
      return;
    }

    this.shadow.querySelector('.remote-notice-overlay')?.remove();
    const overlay = el('div', `remote-notice-overlay ${displayMode}`);
    const danmakuLayer = el('div', 'remote-danmaku-layer');
    if (displayMode === 'fullscreen_danmaku') {
      for (let i = 0; i < 3; i += 1) {
        const item = el('div', 'remote-danmaku-item', notice.message);
        item.style.setProperty('--delay', `${i * 0.9}s`);
        item.style.setProperty('--duration', `${9 + i * 1.4}s`);
        danmakuLayer.appendChild(item);
      }
    }

    const card = el('div', 'remote-notice-card');
    const top = el('div', 'remote-notice-top');
    top.appendChild(
      el(
        'span',
        `remote-notice-badge ${notice.level === 'warning' ? 'warning' : ''}`,
        notice.level === 'warning' ? '⚠ 强提醒' : '后台通知',
      ),
    );
    top.appendChild(el('span', 'remote-notice-from', `来自：${notice.from}`));
    const message = el('div', 'remote-notice-message', notice.message);
    const footer = el('div', 'remote-notice-footer');
    footer.appendChild(
      el(
        'span',
        'muted',
        new Date(notice.timestamp || Date.now()).toLocaleTimeString('zh-CN', {
          hour12: false,
        }),
      ),
    );
    const closeBtn = el(
      'button',
      'btn btn-amber',
      displayMode === 'fullscreen_danmaku' ? '我已知悉 · 关闭弹幕提醒' : '我已知悉',
    );
    footer.appendChild(closeBtn);
    card.append(top, message, footer);
    overlay.append(danmakuLayer, card);

    let autoCloseTimer: number | null = null;
    const close = () => {
      if (autoCloseTimer !== null) window.clearTimeout(autoCloseTimer);
      overlay.remove();
    };
    closeBtn.addEventListener('click', close);
    if (notice.autoCloseSeconds && notice.autoCloseSeconds > 0) {
      autoCloseTimer = window.setTimeout(close, notice.autoCloseSeconds * 1000);
    }
    this.shadow.appendChild(overlay);

    if (!this.hostVisible) return;
    try {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;
      const audioCtx = new AudioCtor();
      if (audioCtx.state === 'suspended') {
        void audioCtx.close().catch(() => {});
        return;
      }
      let closed = false;
      const closeCtx = () => {
        if (closed) return;
        closed = true;
        void audioCtx.close().catch(() => {});
      };
      const oscillator = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(notice.level === 'warning' ? 880 : 660, audioCtx.currentTime);
      gain.gain.setValueAtTime(0.0001, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.08, audioCtx.currentTime + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.35);
      oscillator.connect(gain).connect(audioCtx.destination);
      oscillator.addEventListener('ended', closeCtx, { once: true });
      oscillator.start();
      oscillator.stop(audioCtx.currentTime + 0.36);
      window.setTimeout(closeCtx, 600);
    } catch {
      // Browser may block audio until the user interacts with the page.
    }
  }

  showUpdateAvailable(info: ExtensionUpdateInfo): void {
    this.extensionUpdate = info;
    if (!info.updateAvailable) {
      this.updateNoticeSlot.classList.add('hidden');
      this.updateNoticeSlot.replaceChildren();
      this.renderPill();
      if (this.page === 'settings') this.renderPage();
      return;
    }
    this.updateNoticeSlot.classList.remove('hidden');
    this.updateNoticeSlot.replaceChildren();
    const card = el('div', 'update-banner');
    const content = el('div', 'update-banner-copy');
    content.append(
      el('strong', '', `发现新版插件 v${info.appVersion}`),
      el('span', '', info.releaseNotes || '下载最新预配置包并解压覆盖后重新加载。'),
    );
    const button = el('button', 'btn btn-primary', '下载更新包') as HTMLButtonElement;
    button.addEventListener('click', async () => {
      button.disabled = true;
      button.textContent = '正在下载...';
      const res = await this.callbacks.onDownloadUpdate?.();
      if (res?.ok) {
        button.textContent = '已开始下载';
        this.showToast('请解压覆盖当前插件目录，并在扩展页点击“重新加载”');
      } else {
        button.disabled = false;
        button.textContent = '重试下载';
        this.showToast(res?.error || '下载更新包失败', true);
      }
    });
    card.append(content, button);
    this.updateNoticeSlot.appendChild(card);
    this.renderPill();
    if (this.page === 'settings') this.renderPage();
  }

  setInitialData(
    state: AssistantStateBundle,
    comments: CommentItem[],
    topics: TopicRecord[],
    bridgeConnected: boolean,
    cloudStatus?: CloudClientStatus,
  ): void {
    this.state = state;
    this.comments = comments;
    this.topicRecords = topics;
    for (const r of topics) {
      if (r.aiDrafts?.length) this.draftsByComment.set(r.id, r.aiDrafts);
      if (r.filledText) this.filledReplies.set(r.id, r.filledText);
    }
    this.bridgeConnected = bridgeConnected;
    if (cloudStatus) this.cloudStatus = cloudStatus;
    this.refreshWarmupPool(false);
    this.renderAll();
    if (!this.isConsoleMode) {
      this.showModeGate();
    }
  }

  setBridgeConnected(connected: boolean): void {
    this.bridgeConnected = connected;
    this.renderHeader();
  }

  applyTopicUpdate(record: TopicRecord): void {
    if (!record?.id) return;
    const idx = this.topicRecords.findIndex((item) => item.id === record.id);
    if (idx !== -1) {
      this.topicRecords[idx] = record;
    } else {
      this.topicRecords.unshift(record);
      if (this.topicRecords.length > 3000) this.topicRecords.length = 3000;
    }
    if (record.userTags?.length) {
      this.comments = this.comments.map((c) =>
        c.id === record.id ? { ...c, userTags: record.userTags } : c,
      );
    }
    if (record.aiDrafts?.length) {
      this.draftsByComment.set(record.id, record.aiDrafts);
    }
    if (record.filledText) {
      this.filledReplies.set(record.id, record.filledText);
    }
    if (
      this.page === 'workspace' &&
      (this.isConsoleMode || this.state.roleMode === 'admin' || this.state.roleMode === 'dual') &&
      !(this.isConsoleMode && this.consoleSubTab === 'products')
    ) {
      const prevTop = this.bodyEl.scrollTop;
      this.renderLiveCommentsOnly();
      this.bodyEl.scrollTop = prevTop;
    }
  }

  setAutoAiQueueStatus(status: AutoAiQueueStatus): void {
    this.autoAiQueueStatus = status;
    this.renderQueueStatusEl();
    if (
      this.page === 'workspace' &&
      (this.isConsoleMode || this.state.roleMode === 'admin' || this.state.roleMode === 'dual') &&
      !(this.isConsoleMode && this.consoleSubTab === 'products')
    ) {
      const prevTop = this.bodyEl.scrollTop;
      this.renderLiveCommentsOnly();
      this.bodyEl.scrollTop = prevTop;
    }
  }

  private renderQueueStatusEl(): void {
    if (!this.queueStatusEl) return;
    const q = this.autoAiQueueStatus;
    if (!q || (!q.processingCommentId && q.pendingCount === 0)) {
      if (q?.lastDiagnostic) {
        this.queueStatusEl.classList.remove('hidden');
        this.queueStatusEl.className = 'diag-banner';
        this.queueStatusEl.textContent = `⚠️ ${q.lastDiagnostic.message}`;
        return;
      }
      this.queueStatusEl.classList.add('hidden');
      this.queueStatusEl.textContent = '';
      return;
    }
    this.queueStatusEl.className = 'muted';
    this.queueStatusEl.classList.remove('hidden');
    const spacingSec = (q.spacingMs / 1000).toFixed(1);
    const activeLabel = q.processingCommentId ? '正在分析 1 条' : '准备中';
    const pendingLabel = q.pendingCount > 0 ? ` · 排队等待 ${q.pendingCount} 条` : '';
    this.queueStatusEl.textContent = `⏳ 自动AI队列：${activeLabel}${pendingLabel}（每 ${spacingSec}s 陆续生成，高意向买家优先）`;
  }

  pushComment(comment: CommentItem, record: TopicRecord): void {
    const dupExisting = this.comments.slice(0, 35).find(
      (item) =>
        item.roomId === comment.roomId &&
        normalizeText(item.author) === normalizeText(comment.author) &&
        normalizeText(item.text) === normalizeText(comment.text) &&
        Math.abs(comment.timestamp - item.timestamp) < 25_000,
    );
    if (dupExisting) {
      const mergedTags = Array.from(
        new Set([...(dupExisting.userTags || []), ...(comment.userTags || [])]),
      );
      if (mergedTags.length > (dupExisting.userTags?.length || 0)) {
        dupExisting.userTags = mergedTags;
        this.scheduleIncrementalRefresh();
      }
      return;
    }

    this.topicRecords.unshift(record);
    if (this.topicRecords.length > 3000) this.topicRecords.length = 3000;

    this.comments.unshift(comment);
    const maxLen = Math.max(30, this.state.filterConfig.maxDisplayComments || 200);
    if (this.comments.length > maxLen) this.comments.length = maxLen;

    if (comment.isAnchor) {
      const mentionMatch = String(comment.text || '').trim().match(/^@([^\s@*]+)/);
      if (mentionMatch?.[1]) {
        const prefix = mentionMatch[1].toLowerCase();
        const cutoff = (comment.timestamp || Date.now()) - 8 * 60_000;
        const matchedBuyer = this.comments.find(
          (item) =>
            !item.isAnchor &&
            !item.isSystem &&
            item.timestamp >= cutoff &&
            item.author.toLowerCase().startsWith(prefix),
        );
        if (matchedBuyer) {
          this.publicRepliedMap.set(
            matchedBuyer.id,
            comment.text.replace(/^@\S+\s*/, '').slice(0, 80),
          );
        }
      }
    }

    if (!comment.isSystem && !comment.isAnchor && !comment.isWarmupAccount) {
      this.lastInteractionAt = Date.now();
      this.warmupBannerVisible = false;
      const verdict = evaluateCommentFilter(comment, this.state.filterConfig, {
        warmupTexts: collectAllStoreWarmupTexts(this.state),
      });
      if (this.collapsed && verdict.visibleInAdmin && comment.isQuestion) {
        this.unreadQuestions += 1;
      }
      if (verdict.visibleInAdmin && hasHighIntentTag(comment.userTags)) {
        this.playHighIntentChime();
      }
    }

    this.renderPill();
    this.renderWarmupStatusBar();
    this.scheduleIncrementalRefresh();
  }

  private scheduleIncrementalRefresh(): void {
    if (this.commentFlushTimer !== null) return;
    this.commentFlushTimer = window.setTimeout(() => {
      this.commentFlushTimer = null;
      if (
        this.page === 'workspace' &&
        (this.isConsoleMode || this.state.roleMode === 'admin' || this.state.roleMode === 'dual')
      ) {
        if (this.isConsoleMode && this.consoleSubTab === 'products') return;
        if (this.bodyEl.scrollTop > 40) {
          this.deferredNewCount += 1;
          this.renderDeferredBanner();
        } else {
          this.deferredNewCount = 0;
          this.renderLiveCommentsOnly();
        }
      } else if (this.page === 'knowledge') {
        this.renderKnowledgeStatsOnly();
      }
    }, 350);
  }

  private renderDeferredBanner(): void {
    if (!this.deferredBannerEl) return;
    if (this.deferredNewCount > 0) {
      this.deferredBannerEl.classList.remove('hidden');
      this.deferredBannerEl.textContent = `↑ 有 ${this.deferredNewCount} 条新消息，点击回顶部查看`;
    } else {
      this.deferredBannerEl.classList.add('hidden');
    }
  }

  private showToast(msg: string, err = false): void {
    this.toastMsg = msg;
    this.toastErr = err;
    this.renderToast();
    if (!this.invalidatedNotice) {
      window.setTimeout(() => {
        if (this.toastMsg === msg) {
          this.toastMsg = '';
          this.renderToast();
        }
      }, 3200);
    }
  }

  private buildShell(): void {
    this.pillEl = el('button', 'pill-toggle hidden') as HTMLButtonElement;
    this.pillEl.addEventListener('click', () => {
      this.collapsed = false;
      this.unreadQuestions = 0;
      this.renderAll();
    });
    this.shadow.appendChild(this.pillEl);

    this.drawerEl = el('div', 'drawer');

    const header = el('div', 'header');
    const titleWrap = el('div', 'header-title');
    this.bridgeDotEl = el('span', 'dot');
    const titleText = el('span', '', `敬杰振林助手 ${APP_VERSION_TAG}`);
    titleText.title = APP_FULL_TITLE;
    titleWrap.append(this.bridgeDotEl, titleText);

    const actions = el('div', 'header-actions');
    this.modeBtnEl = el('button', 'btn') as HTMLButtonElement;
    this.modeBtnEl.addEventListener('click', async () => {
      const nextMode = this.state.mode === 'standalone' ? 'bridge' : 'standalone';
      const next: AssistantStateBundle = { ...this.state, mode: nextMode };
      this.state = next;
      await this.callbacks.onSaveState(next);
      this.showToast(nextMode === 'bridge' ? '已切到联动工作台' : '已切到纯插件模式');
      this.renderHeader();
    });

    const kbBtn = el('button', 'btn', '话术/知识');
    kbBtn.addEventListener('click', () => {
      this.page = this.page === 'knowledge' ? 'workspace' : 'knowledge';
      this.renderPage();
    });

    const cfgBtn = el('button', 'btn', '设置');
    cfgBtn.addEventListener('click', () => {
      this.page = this.page === 'settings' ? 'workspace' : 'settings';
      this.renderPage();
    });

    const spBtn = el('button', 'btn', '侧栏');
    spBtn.addEventListener('click', () => void this.callbacks.onOpenSidePanel());

    const collapseBtn = el('button', 'btn', '—');
    collapseBtn.title = '收起悬浮窗';
    collapseBtn.addEventListener('click', () => {
      this.collapsed = true;
      this.renderAll();
    });

    actions.append(this.modeBtnEl, kbBtn, cfgBtn, spBtn, collapseBtn);
    header.append(titleWrap, actions);

    // Role + Multi-Store Switch Bar
    this.roleBarEl = el('div', 'role-bar');
    const storeRow = el('div', 'row');
    storeRow.style.marginBottom = '5px';
    this.storeSelectEl = document.createElement('select');
    this.storeSelectEl.style.flex = '1';
    this.storeSelectEl.style.padding = '3px 6px';
    this.storeSelectEl.style.fontSize = '11px';
    this.storeSelectEl.addEventListener('change', async () => {
      const res = await this.callbacks.onSwitchStore(this.storeSelectEl.value);
      if (res?.state) {
        this.state = res.state;
        const active = this.state.stores.find((s) => s.id === this.state.activeStoreId);
        this.showToast(`已切到店铺「${active?.name || ''}」`);
        this.refreshWarmupPool(false);
        this.renderPage();
      }
    });
    const bindBtn = el('button', 'btn', '绑当前房');
    bindBtn.style.flexShrink = '0';
    bindBtn.addEventListener('click', async () => {
      const res = await this.callbacks.onBindCurrentRoom(this.state.activeStoreId);
      if (res?.state) this.state = res.state;
      this.showToast('已将当前直播间绑定到当前店铺');
    });
    storeRow.append(this.storeSelectEl, bindBtn);

    const roleSwitch = el('div', 'role-switch');
    this.roleSwitchEl = roleSwitch;
    this.adminRoleBtn = el('button', 'role-btn', '管理员 · 答疑') as HTMLButtonElement;
    this.adminRoleBtn.addEventListener('click', () => void this.switchRoleMode('admin'));
    this.warmupRoleBtn = el('button', 'role-btn', '暖场 · 提问') as HTMLButtonElement;
    this.warmupRoleBtn.addEventListener('click', () => void this.switchRoleMode('warmup'));
    this.dualRoleBtn = el('button', 'role-btn', '双模式') as HTMLButtonElement;
    this.dualRoleBtn.addEventListener('click', () => void this.switchRoleMode('dual'));
    roleSwitch.append(this.adminRoleBtn, this.warmupRoleBtn, this.dualRoleBtn);

    this.consoleHeaderEl = el('div', 'console-banner hidden');
    this.roleBarEl.append(storeRow, roleSwitch, this.consoleHeaderEl);

    this.subnavBarEl = el('div', 'subnav-bar hidden');
    this.subnavTitleEl = el('span', 'section-title');
    const backBtn = el('button', 'btn', '← 返回工作区');
    backBtn.addEventListener('click', () => {
      this.page = 'workspace';
      this.renderPage();
    });
    this.subnavBarEl.append(this.subnavTitleEl, backBtn);

    this.toastSlot = el('div');
    this.updateNoticeSlot = el('div', 'update-notice-slot hidden');
    this.bodyEl = el('div', 'body');
    this.footerEl = el('div', 'dock-footer hidden');

    this.drawerEl.append(
      header,
      this.updateNoticeSlot,
      this.roleBarEl,
      this.subnavBarEl,
      this.toastSlot,
      this.bodyEl,
      this.footerEl,
    );
    this.shadow.appendChild(this.drawerEl);
  }

  private renderStoreSelect(): void {
    if (!this.storeSelectEl) return;
    this.storeSelectEl.replaceChildren();
    for (const s of this.state.stores || []) {
      const opt = document.createElement('option');
      opt.value = s.id;
      opt.textContent = `🏪 ${s.name}`;
      if (s.id === this.state.activeStoreId) opt.selected = true;
      this.storeSelectEl.appendChild(opt);
    }
  }

  private async switchRoleMode(roleMode: WorkspaceRoleMode): Promise<void> {
    this.page = 'workspace';
    if (this.state.roleMode !== roleMode) {
      this.state = { ...this.state, roleMode };
      await this.callbacks.onSaveState(this.state);
      this.showToast(
        roleMode === 'admin'
          ? '已切到【管理员 · 答疑】'
          : roleMode === 'warmup'
            ? '已切到【暖场 · 提问】'
            : '已切到【双模式 · 独立分区】',
      );
    }
    if (roleMode === 'admin' || roleMode === 'dual') {
      void this.callbacks.onSyncCloudProducts?.();
      void this.callbacks.onBackfillAutoAi?.();
    }
    this.renderAll();
  }

  private renderAll(): void {
    this.syncPageDockOffset();
    this.renderPill();
    this.renderHeader();
    this.renderStoreSelect();
    this.renderRoleSwitch();
    this.renderConsoleBar();
    this.renderToast();
    this.renderPage();
  }

  private renderConsoleBar(): void {
    if (!this.roleSwitchEl || !this.consoleHeaderEl) return;
    if (!this.isConsoleMode) {
      this.roleSwitchEl.classList.remove('hidden');
      this.consoleHeaderEl.classList.add('hidden');
      return;
    }

    this.roleSwitchEl.classList.add('hidden');
    this.consoleHeaderEl.classList.remove('hidden');
    this.consoleHeaderEl.replaceChildren();

    const badgesRow = el('div', 'console-badges');
    const leftBadges = el('div', 'row');
    leftBadges.append(
      el('span', 'console-pill', '直播中控台 · 管理员'),
      el(
        'span',
        `console-pill ${this.consoleVideoMode === 'video' ? 'video' : 'no-video'}`,
        this.consoleVideoMode === 'video' ? '有画面' : '无画面',
      ),
    );
    const rightControls = el('div', 'row');
    rightControls.style.gap = '4px';

    const pushBtn = el(
      'button',
      `btn ${this.consoleDockPush ? 'console-toggle-active' : ''}`,
      '让位',
    ) as HTMLButtonElement;
    pushBtn.title = '自动将页面右侧商品列表向左让位，避免遮挡「讲解/弹卡」按钮';
    pushBtn.addEventListener('click', () => {
      this.consoleDockPush = !this.consoleDockPush;
      try {
        window.localStorage.setItem('jjzl_console_dock_push', this.consoleDockPush ? '1' : '0');
      } catch {
        // ignore
      }
      this.syncPageDockOffset();
      this.renderConsoleBar();
      this.showToast(this.consoleDockPush ? '已开启右侧让位，不再遮挡讲解按钮' : '已切换为悬浮覆盖模式');
    });

    const widthBtn = el(
      'button',
      `btn ${this.consoleCompactWidth ? 'console-toggle-active' : ''}`,
      this.consoleCompactWidth ? '标准宽' : '窄栏',
    ) as HTMLButtonElement;
    widthBtn.title = '切换浮窗宽度（316px 窄栏 / 358px 标准）';
    widthBtn.addEventListener('click', () => {
      this.consoleCompactWidth = !this.consoleCompactWidth;
      try {
        window.localStorage.setItem('jjzl_console_compact', this.consoleCompactWidth ? '1' : '0');
      } catch {
        // ignore
      }
      this.syncPageDockOffset();
      this.renderConsoleBar();
    });

    const refreshBtn = el('button', 'btn', '刷新') as HTMLButtonElement;
    refreshBtn.title = '立即同步中控台商品与累计经营指标';
    refreshBtn.addEventListener('click', async () => {
      await this.callbacks.onRefreshConsoleData?.();
      this.showToast('已触发中控台商品与累计经营指标同步');
    });
    rightControls.append(pushBtn, widthBtn, refreshBtn);
    badgesRow.append(leftBadges, rightControls);
    this.consoleHeaderEl.appendChild(badgesRow);

    const explainingProd = this.liveProducts.find((p) => p.isExplaining);
    if (explainingProd) {
      const expBtn = el('button', 'console-explaining-bar') as HTMLButtonElement;
      expBtn.type = 'button';
      const leftTxt = el(
        'span',
        '',
        `讲解中 · ${explainingProd.linkNo} · ¥${explainingProd.minPriceYuan} · 售${explainingProd.payOrderNum}单`,
      );
      const rightTxt = el('span', '', '定位行');
      expBtn.append(leftTxt, rightTxt);
      expBtn.addEventListener('click', async () => {
        const located = await this.callbacks.onLocateProduct?.(
          explainingProd.linkIndex,
          explainingProd.productId,
          explainingProd.title,
        );
        this.showToast(
          located ? `已在页面定位并高亮 ${explainingProd.linkNo}` : `未在当前列表找到 ${explainingProd.linkNo}`,
          !located,
        );
      });
      this.consoleHeaderEl.appendChild(expBtn);
    }

    if (this.liveMetrics) {
      const m = this.liveMetrics;
      const gmvStr =
        m.cumulativeGmvYuan >= 10_000
          ? `¥${(m.cumulativeGmvYuan / 10_000).toFixed(2)}万`
          : `¥${m.cumulativeGmvYuan.toFixed(0)}`;
      if (!this.consoleMetricsExpanded) {
        const sumBar = el('button', 'console-summary-bar') as HTMLButtonElement;
        sumBar.type = 'button';
        sumBar.append(
          el(
            'span',
            '',
            `${gmvStr} · ${m.onlineUserCount}人 · ${m.watchPayRatePct.toFixed(2)}% · UV¥${m.uvValueYuan.toFixed(2)}`,
          ),
          el('span', 'muted', '详情 ▾'),
        );
        sumBar.addEventListener('click', () => {
          this.consoleMetricsExpanded = true;
          this.renderConsoleBar();
        });
        this.consoleHeaderEl.appendChild(sumBar);
      } else {
        const sumBar = el('button', 'console-summary-bar expanded') as HTMLButtonElement;
        sumBar.type = 'button';
        sumBar.append(el('span', '', '实时经营指标'), el('span', 'muted', '收起 ▴'));
        sumBar.addEventListener('click', () => {
          this.consoleMetricsExpanded = false;
          this.renderConsoleBar();
        });
        const strip = el('div', 'console-metrics-strip');
        const cells: Array<[string, string]> = [
          ['累计成交', gmvStr],
          ['在线人数', `${m.onlineUserCount}`],
          ['观看成交', `${m.watchPayRatePct.toFixed(2)}%`],
          ['UV价值', `¥${m.uvValueYuan.toFixed(2)}`],
        ];
        for (const [label, val] of cells) {
          const cell = el('div');
          cell.append(document.createTextNode(label), el('strong', '', val));
          strip.appendChild(cell);
        }
        this.consoleHeaderEl.append(sumBar, strip);
      }
    }

    const subtabs = el('div', 'console-subtabs');
    const commentsTab = el(
      'button',
      `console-subtab ${this.consoleSubTab === 'comments' ? 'active' : ''}`,
      '公屏答疑',
    ) as HTMLButtonElement;
    commentsTab.addEventListener('click', () => {
      this.consoleSubTab = 'comments';
      this.renderConsoleBar();
      this.renderPage();
    });
    const productsTab = el(
      'button',
      `console-subtab ${this.consoleSubTab === 'products' ? 'active' : ''}`,
      `直播商品 (${this.liveProducts.length})`,
    ) as HTMLButtonElement;
    productsTab.addEventListener('click', () => {
      this.consoleSubTab = 'products';
      this.renderConsoleBar();
      this.renderPage();
    });
    subtabs.append(commentsTab, productsTab);
    this.autoExplainSlot = el('div', 'ae-slot');
    this.renderAutoExplainSlot();
    this.consoleHeaderEl.append(this.autoExplainSlot, subtabs);
  }

  private renderPill(): void {
    this.pillEl.classList.toggle('hidden', !this.collapsed);
    this.drawerEl.classList.toggle('hidden', this.collapsed);
    this.pillEl.replaceChildren();

    const idleSec = Math.floor((Date.now() - this.lastInteractionAt) / 1000);
    this.pillEl.append(
      el(
        'span',
        '',
        `敬杰振林 ${APP_VERSION_TAG} · ${
          this.isConsoleMode
            ? '中控台管理'
            : this.state.roleMode === 'admin'
              ? '答疑中'
              : this.state.roleMode === 'warmup'
                ? '暖场中'
                : '双模式'
        }`,
      ),
    );
    if (this.unreadQuestions > 0) {
      this.pillEl.append(el('span', 'pill-badge', `${this.unreadQuestions}问`));
    }
    if (this.keepaliveStatus && this.keepaliveStatus.pausedDurationSec > 0) {
      this.pillEl.append(el('span', 'pill-idle', `停${this.keepaliveStatus.pausedDurationSec}s`));
    } else if (
      this.keepaliveStatus?.lastRecoveredAt &&
      Date.now() - this.keepaliveStatus.lastRecoveredAt < 60_000
    ) {
      this.pillEl.append(el('span', 'pill-badge', '已自动恢复'));
    } else if (this.state.idleWarmupConfig.enabled && idleSec >= this.state.idleWarmupConfig.idleSeconds) {
      this.pillEl.append(el('span', 'pill-idle', `静默${idleSec}s`));
    }
    if (this.extensionUpdate?.updateAvailable) {
      this.pillEl.append(el('span', 'pill-update', '有新版'));
    }
  }

  private renderHeader(): void {
    const isBridge = this.state.mode === 'bridge';
    this.bridgeDotEl.className = `dot ${isBridge ? (this.bridgeConnected ? 'ok' : '') : 'ok'}`;
    this.modeBtnEl.textContent = isBridge
      ? this.bridgeConnected
        ? '联动在线'
        : '联动离线'
      : '纯插件';
  }

  private renderRoleSwitch(): void {
    this.adminRoleBtn.className = `role-btn ${
      this.state.roleMode === 'admin' ? 'admin-active' : ''
    }`;
    this.warmupRoleBtn.className = `role-btn ${
      this.state.roleMode === 'warmup' ? 'warmup-active' : ''
    }`;
    this.dualRoleBtn.className = `role-btn ${
      this.state.roleMode === 'dual' ? 'dual-active' : ''
    }`;
  }

  private renderToast(): void {
    this.toastSlot.replaceChildren();
    if (!this.toastMsg) return;
    this.toastSlot.appendChild(
      el('div', `toast ${this.toastErr ? 'err' : ''}`, this.toastMsg),
    );
  }

  private onTick(): void {
    // When the in-page drawer is hidden (default), the native Side Panel is the sole owner of
    // warmup queue & cold-room auto-prefill/auto-send so we never silently fill a stale queue.
    if (!this.hostVisible) {
      return;
    }
    const now = Date.now();
    const cfg = this.state.idleWarmupConfig;
    if (cfg.enabled && !this.isConsoleMode) {
      const elapsedSec = (now - this.lastInteractionAt) / 1000;
      const sinceAlert = (now - this.lastWarmupAlertAt) / 1000;
      if (elapsedSec >= cfg.idleSeconds && sinceAlert >= cfg.cooldownSeconds) {
        this.lastWarmupAlertAt = now;
        this.refreshWarmupPool(true);
        this.warmupBannerVisible = true;

        if (!this.isBridgeOwned && this.state.roleMode === 'warmup') {
          const isJourney = cfg.warmupMode !== 'random';
          if (isJourney) {
            const needFreshAi =
              cfg.useAiWhenIdle &&
              Boolean(this.state.llmConfig.apiKey.trim()) &&
              (this.journeySteps.length === 0 ||
                this.journeyStepIdx >= this.journeySteps.length ||
                (this.journeyStepIdx === 0 && !this.journeyAiReady));
            if (needFreshAi) {
              void this.triggerAiWarmup();
            } else if (cfg.autoPrefillWhenEmpty && this.journeySteps[this.journeyStepIdx]) {
              void this.runJourneyStepTwoPhase(
                this.journeyStepIdx,
                Boolean(cfg.autoSendAfterPrefill),
              );
            }
          } else if (cfg.useAiWhenIdle && this.state.llmConfig.apiKey.trim()) {
            void this.triggerAiWarmup();
          } else if (cfg.autoPrefillWhenEmpty && this.currentWarmupSuggestions[0]) {
            void this.handleFillAction(
              this.currentWarmupSuggestions[0].text,
              undefined,
              'warmup',
              true,
              undefined,
              Boolean(cfg.autoSendAfterPrefill),
            );
          }
        }
      }
    }

    if (this.collapsed) {
      this.renderPill();
    } else if (
      !this.isConsoleMode &&
      this.page === 'workspace' &&
      (this.state.roleMode === 'warmup' || this.state.roleMode === 'dual')
    ) {
      this.renderWarmupStatusBar();
    }

    if (
      !this.collapsed &&
      this.page === 'workspace' &&
      (this.isConsoleMode || this.state.roleMode === 'admin' || this.state.roleMode === 'dual') &&
      !(this.isConsoleMode && this.consoleSubTab === 'products') &&
      this.bodyEl.scrollTop <= 40 &&
      now - this.lastHighIntentRefreshAt >= 5_000
    ) {
      const hasPendingHi = this.comments.some(
        (c) =>
          !c.isSystem &&
          !c.isAnchor &&
          !c.isWarmupAccount &&
          now - c.timestamp <= 5 * 60_000 &&
          hasHighIntentTag(c.userTags) &&
          !this.filledReplies.has(c.id) &&
          !this.publicRepliedMap.has(c.id),
      );
      if (hasPendingHi) {
        this.lastHighIntentRefreshAt = now;
        this.renderLiveCommentsOnly();
      }
    }
  }

  private refreshWarmupPool(markOldUsed: boolean, forceNewBuyer = false): void {
    const cfg = this.state.idleWarmupConfig;
    const isJourney = cfg.warmupMode !== 'random';
    const curLink = this.getCurrentExplainingLinkNo() || '';

    if (isJourney) {
      const linkChanged = Boolean(curLink && this.journeyLinkNo && curLink !== this.journeyLinkNo);
      if (!forceNewBuyer && this.journeySteps.length > 0 && this.isJourneyInProgress()) {
        this.currentWarmupSuggestions = this.journeySteps.map((s) => s.item);
        return;
      }
      if (forceNewBuyer || this.journeySteps.length === 0 || linkChanged) {
        if (markOldUsed && this.journeySteps.length > 0) {
          const used = this.journeySteps.map((s) => s.item.text);
          this.recentUsedWarmups = [...used, ...this.recentUsedWarmups].slice(0, 120);
        }
        if (forceNewBuyer) {
          this.journeyRound += 1;
        }
        this.journeyLinkNo = curLink;
        this.journeyAiReady = false;
        this.stopJourneyAutoQueue();
        const usedAll = [...new Set([...this.recentUsedWarmups, ...this.sentWarmupNorms])];
        const savedScripts = Array.isArray(this.state?.buyerJourneyScripts)
          ? sanitizeBuyerJourneyVersionsForStore(
              this.state.buyerJourneyScripts.filter(
                (v) => v && Array.isArray(v.steps) && v.steps.length > 0,
              ),
              this.state.products,
              this.state.warmups,
            )
          : [];
        if (savedScripts.length > 0 && !forceNewBuyer) {
          const targetNum = curLink.match(/(?:^|[^\d])(\d+)\s*号/)?.[1] || '';
          const matched = targetNum
            ? savedScripts.filter(
                (v) => (v.targetLinkNo || '').match(/(?:^|[^\d])(\d+)\s*号/)?.[1] === targetNum,
              )
            : [];
          const rest = matched.length > 0 ? savedScripts.filter((v) => !matched.includes(v)) : [];
          const candidateVersions = matched.length > 0 ? [...matched, ...rest] : savedScripts;
          const picked = pickBestVersionAndProgress(candidateVersions, this.sentWarmupNorms, 0);
          this.journeySteps = candidateVersions[picked.versionIdx]?.steps || [];
          this.journeyStepIdx = picked.nextUnsentIdx;
          this.journeyStatuses = picked.statuses;
        } else {
          this.journeySteps = buildBuyerJourneySequence(
            this.state.warmups,
            this.state.faqs,
            usedAll,
            cfg.activeWarmupGroup,
            curLink,
            this.state.products,
          );
          const progress = buildStepStatusesFromSent(this.journeySteps, this.sentWarmupNorms);
          this.journeyStepIdx = progress.nextUnsentIdx;
          this.journeyStatuses = progress.statuses;
        }
      }
      this.currentWarmupSuggestions = this.journeySteps.map((s) => s.item);
      return;
    }

    if (markOldUsed && this.currentWarmupSuggestions.length > 0) {
      const used = this.currentWarmupSuggestions.map((w) => w.text);
      this.recentUsedWarmups = [...used, ...this.recentUsedWarmups].slice(0, 120);
    }
    this.currentWarmupSuggestions = pickWarmupSuggestions(
      this.state.warmups,
      this.state.faqs,
      this.recentUsedWarmups,
      3,
      cfg.activeWarmupGroup,
      curLink,
    );
  }

  private stopJourneyAutoQueue(): void {
    this.journeyAutoRunning = false;
    this.journeyQueueEpoch += 1;
    if (this.journeyTimerId !== null) {
      window.clearTimeout(this.journeyTimerId);
      this.journeyTimerId = null;
    }
  }

  private async runJourneyStepTwoPhase(
    idx: number,
    allowAutoSend: boolean,
  ): Promise<boolean> {
    if (this.invalidatedNotice) return false;
    const step = this.journeySteps[idx];
    if (!step) return false;
    const text = step.item.text.trim();
    if (!text) return false;

    const queueEpoch = this.journeyQueueEpoch;
    this.journeyStatuses[idx] = { status: 'prefilling' };
    this.renderPage();

    const fillRes = await this.callbacks.onFill(text, undefined, 'warmup', true, {
      autoSend: false,
    });
    if (this.invalidatedNotice || this.journeyQueueEpoch !== queueEpoch) {
      return false;
    }
    const prefillOk =
      Boolean(fillRes.ok) &&
      fillRes.method !== 'clipboard-fallback' &&
      fillRes.method !== 'skipped-not-empty';

    if (!prefillOk) {
      this.journeyStatuses[idx] = { status: 'failed', note: fillRes.message };
      this.stopJourneyAutoQueue();
      this.showToast(fillRes.message, true);
      this.renderPage();
      return false;
    }

    this.resetInteractionTimer();
    this.recentUsedWarmups = [text, ...this.recentUsedWarmups].slice(0, 120);
    this.journeyStatuses[idx] = { status: 'prefilled', note: '预填成功' };
    this.renderPage();

    if (!allowAutoSend || !this.callbacks.onSendPrefilled) {
      const norm = normalizeWarmupKey(text);
      if (norm) this.sentWarmupNorms.add(norm);
      this.journeyStepIdx = findNextUnsentStepIdx(
        this.journeySteps,
        this.journeyStatuses,
        this.sentWarmupNorms,
        idx + 1,
      );
      this.showToast(`已预填第 ${idx + 1} 步（未开启自动发送）`);
      this.renderPage();
      return true;
    }

    await new Promise((resolve) => window.setTimeout(resolve, 260));
    if (this.invalidatedNotice || this.journeyQueueEpoch !== queueEpoch) {
      return false;
    }
    this.journeyStatuses[idx] = { status: 'sending' };
    this.renderPage();

    const sendRes = await this.callbacks.onSendPrefilled(text);
    if (!sendRes.sent) {
      this.journeyStatuses[idx] = { status: 'failed', note: sendRes.message };
      this.stopJourneyAutoQueue();
      this.showToast(sendRes.message, true);
      this.renderPage();
      return false;
    }

    this.resetInteractionTimer();
    const norm = normalizeWarmupKey(text);
    if (norm) this.sentWarmupNorms.add(norm);
    this.journeyStatuses[idx] = { status: 'sent', note: '已发出' };
    const total = this.journeySteps.length;
    const nextIdx = findNextUnsentStepIdx(
      this.journeySteps,
      this.journeyStatuses,
      this.sentWarmupNorms,
      idx + 1,
    );
    const isLastStep = nextIdx >= total;
    this.journeyStepIdx = nextIdx;
    if (isLastStep) {
      this.stopJourneyAutoQueue();
      if (this.state.idleWarmupConfig.autoSendAfterPrefill) {
        this.state = {
          ...this.state,
          idleWarmupConfig: {
            ...this.state.idleWarmupConfig,
            autoSendAfterPrefill: false,
          },
        };
        await this.callbacks.onSaveState(this.state);
        this.showToast('本组剧本已全部发出，已自动取消「自动发送」防止同号重复发');
      } else {
        this.showToast('本组剧本已全部发出');
      }
      this.renderPage();
      return true;
    }
    this.showToast(`已预填并自动发出（${idx + 1}/${total}）：${text}`);
    this.renderPage();
    return true;
  }

  private startJourneyAutoQueue(): void {
    if (this.journeyAutoRunning) return;
    if (this.journeySteps.length === 0) {
      this.refreshWarmupPool(false, false);
    }
    if (this.journeySteps.length === 0) return;
    const firstUnsentIdx = findNextUnsentStepIdx(
      this.journeySteps,
      this.journeyStatuses,
      this.sentWarmupNorms,
      this.journeyStepIdx,
    );
    if (firstUnsentIdx >= this.journeySteps.length) {
      this.showToast('本组剧本已全部发完，请点击「换一位」或「AI 剧本」切换下一组');
      return;
    }
    this.journeyStepIdx = firstUnsentIdx;

    this.journeyAutoRunning = true;
    this.renderPage();

    const runNext = async () => {
      if (!this.journeyAutoRunning) return;
      const idx = this.journeyStepIdx;
      if (idx >= this.journeySteps.length) {
        this.stopJourneyAutoQueue();
        this.showToast('本组剧本已全部完成');
        this.renderPage();
        return;
      }
      const allowAutoSend = Boolean(
        this.state.idleWarmupConfig.autoPrefillWhenEmpty &&
          this.state.idleWarmupConfig.autoSendAfterPrefill,
      );
      const ok = await this.runJourneyStepTwoPhase(idx, allowAutoSend);
      if (!ok || !this.journeyAutoRunning) return;
      if (this.journeyStepIdx >= this.journeySteps.length) {
        this.stopJourneyAutoQueue();
        if (!allowAutoSend) {
          this.showToast('本组剧本已全部预填完成，点「换一位」或「AI 剧本」可开启下一位');
        }
        this.renderPage();
        return;
      }
      this.journeyTimerId = window.setTimeout(() => {
        void runNext();
      }, this.journeyIntervalSec * 1000);
    };

    void runNext();
  }

  private advanceJourneyStep(stepIdxUsed?: number, textUsed?: string): void {
    if (textUsed) {
      this.recentUsedWarmups = [textUsed, ...this.recentUsedWarmups].slice(0, 120);
    }
    const nextIdx = (stepIdxUsed ?? this.journeyStepIdx) + 1;
    if (nextIdx >= this.journeySteps.length) {
      this.refreshWarmupPool(true, true);
    } else {
      this.journeyStepIdx = nextIdx;
    }
  }

  private async addQuestionToWarmup(text: string, topics: string[] = []): Promise<void> {
    if (hasSimilarWarmup(this.state.warmups, text)) {
      this.showToast('暖场库已存在相同或相近问题');
      return;
    }
    const item = createWarmupFromQuestion(text, topics);
    this.state = { ...this.state, warmups: [item, ...this.state.warmups] };
    await this.callbacks.onSaveState(this.state);
    this.refreshWarmupPool(false);
    this.showToast('已添加到暖场话术库');
  }

  private async handleFillAction(
    text: string,
    commentId?: string,
    source?: string,
    onlyIfEmpty = false,
    replyToCommentOverride?: boolean,
    autoSend = false,
    journeyStepIdxUsed?: number,
  ): Promise<void> {
    const cleaned = text.trim();
    if (!cleaned) return;
    const targetComment = commentId ? this.comments.find((c) => c.id === commentId) : undefined;
    const replyToComment =
      this.isConsoleMode && Boolean(commentId)
        ? replyToCommentOverride ?? this.replyToCommentEnabled
        : false;
    const res = await this.callbacks.onFill(cleaned, commentId, source, onlyIfEmpty, {
      replyToComment,
      commentAuthor: targetComment?.author,
      commentText: targetComment?.text,
      pinAfterPublish: this.isConsoleMode ? this.pinAfterPublish : undefined,
      autoSend: Boolean(autoSend && onlyIfEmpty && !this.isConsoleMode),
    });
    if (res.ok) {
      this.resetInteractionTimer();
      if (source === 'warmup') {
        const norm = normalizeWarmupKey(cleaned);
        if (norm) this.sentWarmupNorms.add(norm);
        this.recentUsedWarmups = [cleaned, ...this.recentUsedWarmups].slice(0, 120);
      }
      if (commentId) this.filledReplies.set(commentId, cleaned);
      if (
        journeyStepIdxUsed !== undefined &&
        source === 'warmup' &&
        !this.isConsoleMode &&
        this.state.idleWarmupConfig.warmupMode !== 'random'
      ) {
        this.advanceJourneyStep(journeyStepIdxUsed, cleaned);
        if (
          !this.collapsed &&
          this.page === 'workspace' &&
          (this.state.roleMode === 'warmup' || this.state.roleMode === 'dual')
        ) {
          this.renderPage();
        }
      }
      if (res.autoSent) {
        this.showToast(`已自动发送暖场：${cleaned}`);
      } else if (!onlyIfEmpty || (autoSend && res.autoSent === false)) {
        this.showToast(res.message, autoSend && res.autoSent === false);
      }
      if (
        this.page === 'workspace' &&
        (this.isConsoleMode || this.state.roleMode === 'admin' || this.state.roleMode === 'dual')
      ) {
        this.renderLiveCommentsOnly();
      }
    } else if (res.method !== 'skipped-not-empty') {
      this.showToast(res.message, true);
    }
  }

  private setComposerValue(text: string, commentId?: string): void {
    this.composerText = text;
    this.activeCommentId = commentId;
    if (this.composerTextareaEl) this.composerTextareaEl.value = text;
    if (this.composerCounterEl) {
      const maxChars = this.state.llmConfig.maxReplyChars || 45;
      this.composerCounterEl.textContent = `${text.length}/${maxChars}字`;
    }
  }

  private async triggerAiDraft(comment: CommentItem, isAuto = false): Promise<void> {
    if (this.loadingDraftIds.has(comment.id)) return;
    this.loadingDraftIds.add(comment.id);
    if (
      this.page === 'workspace' &&
      (this.isConsoleMode || this.state.roleMode === 'admin' || this.state.roleMode === 'dual')
    ) {
      this.renderLiveCommentsOnly();
    }

    const historyWithReplies = this.comments.map((c) => ({
      ...c,
      filledText: this.filledReplies.get(c.id),
    }));
    const ctx = extractUserContext(
      comment,
      historyWithReplies,
      this.state.llmConfig.contextWindowSize || 5,
    );

    const res = await this.callbacks.onAiDraft(comment, ctx);
    this.loadingDraftIds.delete(comment.id);

    if (res.ok && res.replies.length > 0) {
      this.draftsByComment.set(comment.id, res.replies);
      this.draftIndexByComment.set(comment.id, 0);
      if (!isAuto) {
        this.setComposerValue(res.replies[0], comment.id);
        this.showToast(
          `AI 生成 ${res.replies.length} 条（首字 ${res.ttftMs ?? res.latencyMs}ms · ${res.tokensPerSec ?? 0} tok/s）`,
        );
      }
      if (
        isAuto &&
        !this.isBridgeOwned &&
        (this.isConsoleMode || this.state.roleMode === 'admin' || this.state.roleMode === 'dual') &&
        this.state.llmConfig.autoPrefillAiReply
      ) {
        await this.handleFillAction(res.replies[0], comment.id, 'ai-auto', true);
      }
    } else if (!isAuto) {
      this.showToast(res.error || 'AI 起草失败，请检查配置与协议头', true);
    }

    if (
      this.page === 'workspace' &&
      (this.isConsoleMode || this.state.roleMode === 'admin' || this.state.roleMode === 'dual')
    ) {
      this.renderLiveCommentsOnly();
    }
  }

  private async triggerAiWarmup(): Promise<void> {
    if (this.loadingAiWarmup) return;
    const isJourney = this.state.idleWarmupConfig.warmupMode !== 'random';
    const curLink = this.getCurrentExplainingLinkNo() || '';
    this.loadingAiWarmup = true;
    this.renderPage();
    const recentTopics = [...new Set(this.comments.slice(0, 20).flatMap((c) => c.topics))].slice(0, 6);
    const res = await this.callbacks.onAiWarmup(this.recentUsedWarmups, recentTopics, {
      journeyMode: isJourney,
      targetLinkNo: curLink || undefined,
    });
    this.loadingAiWarmup = false;
    if (res.ok && res.replies.length > 0) {
      if (isJourney) {
        this.journeySteps = wrapAiRepliesAsBuyerJourney(res.replies);
        this.journeyStepIdx = 0;
        this.journeyLinkNo = curLink;
        this.journeyAiReady = true;
        this.journeyStatuses = {};
        this.stopJourneyAutoQueue();
        this.currentWarmupSuggestions = this.journeySteps.map((s) => s.item);
        this.showToast(
          `AI 已生成 ${this.journeySteps.length} 步连贯新买家剧本 (${res.ttftMs ?? res.latencyMs}ms)`,
        );
      } else {
        this.currentWarmupSuggestions = res.replies.map((text, idx) => ({
          id: `ai_w_${Date.now()}_${idx}`,
          category: 'AI暖场',
          text,
          enabled: true,
        }));
        this.showToast(`AI 生成 ${res.replies.length} 条暖场话题 (${res.ttftMs ?? res.latencyMs}ms)`);
      }
      this.warmupBannerVisible = true;
      if (
        this.state.idleWarmupConfig.autoPrefillWhenEmpty &&
        !this.isBridgeOwned &&
        this.state.roleMode === 'warmup'
      ) {
        await this.handleFillAction(
          res.replies[0],
          undefined,
          'warmup',
          true,
          undefined,
          Boolean(this.state.idleWarmupConfig.autoSendAfterPrefill),
          isJourney ? 0 : undefined,
        );
      }
    } else {
      this.showToast(res.error || 'AI 暖场生成失败', true);
    }
    this.renderPage();
  }

  private renderPage(): void {
    this.bodyEl.replaceChildren();
    this.footerEl.replaceChildren();
    this.footerEl.classList.add('hidden');
    this.liveCommentsWrap = null;
    this.deferredBannerEl = null;
    this.composerTextareaEl = null;
    this.composerCounterEl = null;
    this.knowledgeStatsWrap = null;
    this.warmupProgressSlot = null;

    if (this.page === 'workspace') {
      this.roleBarEl.classList.remove('hidden');
      this.subnavBarEl.classList.add('hidden');
      this.renderConsoleBar();
      if (this.isConsoleMode) {
        if (this.consoleSubTab === 'products') {
          this.renderConsoleProductsWorkspace();
        } else {
          this.renderAdminWorkspace();
        }
        return;
      }
      if (
        (this.state.roleMode === 'admin' || this.state.roleMode === 'dual') &&
        this.liveProducts.length > 0 &&
        this.consoleSubTab === 'products'
      ) {
        this.renderConsoleProductsWorkspace();
        return;
      }
      if (this.state.roleMode === 'dual') {
        const originalBody = this.bodyEl;
        const originalFooter = this.footerEl;

        const adminPane = el('div', 'mode-pane admin-pane');
        const adminBody = el('div', 'mode-pane-body');
        const adminFooter = el('div', 'dock-footer dual-dock hidden');
        adminPane.append(adminBody, adminFooter);

        const warmupPane = el('div', 'mode-pane warmup-pane');
        const warmupBody = el('div', 'mode-pane-body');
        warmupPane.appendChild(warmupBody);

        originalBody.append(adminPane, warmupPane);

        this.bodyEl = adminBody;
        this.footerEl = adminFooter;
        this.renderAdminWorkspace();

        this.bodyEl = warmupBody;
        this.renderWarmupWorkspace();

        this.bodyEl = originalBody;
        this.footerEl = originalFooter;
      } else if (this.state.roleMode === 'admin') {
        this.renderAdminWorkspace();
      } else {
        this.renderWarmupWorkspace();
      }
      return;
    }

    this.roleBarEl.classList.add('hidden');
    this.subnavBarEl.classList.remove('hidden');
    if (this.page === 'knowledge') {
      this.subnavTitleEl.textContent = '话术、知识库与话题导出';
      this.renderKnowledgePage();
    } else {
      this.subnavTitleEl.textContent = '多平台 AI、保活与屏蔽设置';
      this.renderSettingsPage();
    }
  }

  private renderAdminWorkspace(): void {
    const f = this.state.filterConfig;
    const llm = this.state.llmConfig;
    if (this.state.roleMode === 'dual' && !this.isConsoleMode) {
      this.bodyEl.appendChild(
        el('div', 'mode-pane-heading admin', '管理员 · 答疑区（以下按钮仅填入答疑回复）'),
      );
    }

    if (!this.isConsoleMode && this.liveProducts.length > 0) {
      const subtabs = el('div', 'console-subtabs');
      subtabs.style.marginBottom = '4px';
      const commentsTab = el(
        'button',
        `console-subtab ${this.consoleSubTab === 'comments' ? 'active' : ''}`,
        '公屏答疑',
      ) as HTMLButtonElement;
      commentsTab.addEventListener('click', () => {
        this.consoleSubTab = 'comments';
        this.renderPage();
      });
      const productsTab = el(
        'button',
        `console-subtab ${this.consoleSubTab === 'products' ? 'active' : ''}`,
        `直播商品 (${this.liveProducts.length})`,
      ) as HTMLButtonElement;
      productsTab.addEventListener('click', () => {
        this.consoleSubTab = 'products';
        this.renderPage();
      });
      subtabs.append(commentsTab, productsTab);
      this.bodyEl.appendChild(subtabs);
    }

    const ctrlRow = el('div', 'filter-row');
    ctrlRow.style.flexWrap = 'wrap';
    const leftGroup = el('div', 'row');
    const autoSel = document.createElement('select');
    autoSel.style.width = '128px';
    autoSel.style.padding = '3px 6px';
    autoSel.style.fontSize = '11px';
    for (const [val, lbl] of [
      ['all_questions', '自动AI: 提问+追问'],
      ['all_buyer', '自动AI: 全部有效买家'],
      ['unmatched', '自动AI: 仅未命中'],
      ['off', '自动AI: 关闭'],
    ] as Array<[AutoDraftMode, string]>) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = lbl;
      if (llm.autoDraftMode === val) opt.selected = true;
      autoSel.appendChild(opt);
    }
    autoSel.addEventListener('change', async () => {
      const mode = autoSel.value as AutoDraftMode;
      this.state = {
        ...this.state,
        llmConfig: { ...llm, autoDraftMode: mode, autoDraftUnmatched: mode !== 'off' },
      };
      await this.callbacks.onSaveState(this.state);
    });

    const backfillBtn = el('button', 'btn btn-xs', '补分析') as HTMLButtonElement;
    backfillBtn.title = '立即给最近未生成 AI 建议的提问/追问排入队列';
    backfillBtn.addEventListener('click', async () => {
      backfillBtn.disabled = true;
      const res = await this.callbacks.onBackfillAutoAi?.();
      backfillBtn.disabled = false;
      this.showToast(
        res?.queuedCount
          ? `已将 ${res.queuedCount} 条未答提问加入自动 AI 队列`
          : '最近提问均已有 AI 建议或正在队列中',
      );
    });
    leftGroup.append(autoSel, backfillBtn);

    const filterToggleBtn = el(
      'button',
      'btn btn-xs',
      `筛选 ${this.filterDrawerOpen ? '▴' : '▾'}`,
    ) as HTMLButtonElement;
    filterToggleBtn.addEventListener('click', () => {
      this.filterDrawerOpen = !this.filterDrawerOpen;
      this.renderPage();
    });
    ctrlRow.append(leftGroup, filterToggleBtn);
    this.bodyEl.appendChild(ctrlRow);

    if (this.filterDrawerOpen) {
      const drawerBox = el('div', 'filter-drawer');
      const qOnlyWrap = el('label', 'check-label');
      const qCb = document.createElement('input');
      qCb.type = 'checkbox';
      qCb.checked = f.questionOnly;
      qCb.addEventListener('change', async () => {
        this.state = { ...this.state, filterConfig: { ...f, questionOnly: qCb.checked } };
        await this.callbacks.onSaveState(this.state);
        this.renderLiveCommentsOnly();
      });
      qOnlyWrap.append(qCb, document.createTextNode('只看提问'));

      const blkWrap = el('label', 'check-label');
      const blkCb = document.createElement('input');
      blkCb.type = 'checkbox';
      blkCb.checked = this.showBlockedInAdmin;
      blkCb.addEventListener('change', () => {
        this.showBlockedInAdmin = blkCb.checked;
        this.renderLiveCommentsOnly();
      });
      blkWrap.append(blkCb, document.createTextNode('显屏蔽'));

      const pinHiWrap = el('label', 'check-label');
      const pinHiCb = document.createElement('input');
      pinHiCb.type = 'checkbox';
      pinHiCb.checked = this.pinHighIntent;
      pinHiCb.addEventListener('change', () => {
        this.pinHighIntent = pinHiCb.checked;
        try {
          window.localStorage.setItem('jjzl_pin_high_intent', pinHiCb.checked ? '1' : '0');
        } catch {
          // ignore
        }
        this.renderLiveCommentsOnly();
      });
      pinHiWrap.append(pinHiCb, document.createTextNode('高意向置顶'));

      const soundWrap = el('label', 'check-label');
      const soundCb = document.createElement('input');
      soundCb.type = 'checkbox';
      soundCb.checked = this.highIntentSound;
      soundCb.addEventListener('change', () => {
        this.highIntentSound = soundCb.checked;
        try {
          window.localStorage.setItem('jjzl_high_intent_sound', soundCb.checked ? '1' : '0');
        } catch {
          // ignore
        }
        if (soundCb.checked) this.playHighIntentChime();
      });
      soundWrap.append(soundCb, document.createTextNode('🔔 抢单音'));

      drawerBox.append(qOnlyWrap, blkWrap, pinHiWrap, soundWrap);

      if (this.isConsoleMode) {
        const replyModeWrap = el('label', 'check-label');
        const rmCb = document.createElement('input');
        rmCb.type = 'checkbox';
        rmCb.checked = this.replyToCommentEnabled;
        rmCb.addEventListener('change', () => {
          this.replyToCommentEnabled = rmCb.checked;
          this.renderPage();
        });
        replyModeWrap.append(rmCb, document.createTextNode('点选@买家'));

        const keepLatestWrap = el('label', 'check-label');
        const klCb = document.createElement('input');
        klCb.type = 'checkbox';
        klCb.checked = this.autoKeepLatestEnabled;
        klCb.addEventListener('change', () => {
          this.autoKeepLatestEnabled = klCb.checked;
          void this.callbacks.onSetAutoKeepLatest?.(klCb.checked);
        });
        keepLatestWrap.append(klCb, document.createTextNode('展开新消息'));
        drawerBox.append(replyModeWrap, keepLatestWrap);
      }
      this.bodyEl.appendChild(drawerBox);
    }

    if (this.isConsoleMode) {
      const tagCounts = new Map<string, number>();
      let taggedTotal = 0;
      for (const c of this.comments) {
        if (c.isAnchor || c.isSystem) continue;
        if (c.userTags?.length) {
          taggedTotal += 1;
          for (const t of c.userTags) {
            tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
          }
        }
      }
      if (taggedTotal > 0 || this.selectedTagFilter !== 'ALL') {
        const tagBar = el('div', 'tag-filter-bar');
        const chips: Array<{ key: string; label: string }> = [{ key: 'ALL', label: '全部' }];
        if (taggedTotal > 0) {
          chips.push({ key: '__TAGGED__', label: `有标签(${taggedTotal})` });
        }
        for (const lbl of KNOWN_BUYER_TAG_LABELS) {
          const cnt = tagCounts.get(lbl) || 0;
          if (cnt > 0 || this.selectedTagFilter === lbl) {
            chips.push({ key: lbl, label: cnt ? `${lbl}(${cnt})` : lbl });
          }
        }
        for (const item of chips) {
          const chip = el(
            'button',
            `tag-chip ${this.selectedTagFilter === item.key ? 'active' : ''}`,
            item.label,
          ) as HTMLButtonElement;
          chip.addEventListener('click', () => {
            this.selectedTagFilter =
              this.selectedTagFilter === item.key && item.key !== 'ALL' ? 'ALL' : item.key;
            this.renderPage();
          });
          tagBar.appendChild(chip);
        }
        this.bodyEl.appendChild(tagBar);
      }
    }

    this.deferredBannerEl = el('button', 'btn btn-primary hidden') as HTMLButtonElement;
    this.deferredBannerEl.addEventListener('click', () => {
      this.deferredNewCount = 0;
      this.renderDeferredBanner();
      this.bodyEl.scrollTop = 0;
      this.renderLiveCommentsOnly();
    });
    this.bodyEl.appendChild(this.deferredBannerEl);

    this.queueStatusEl = el('div', 'muted hidden');
    this.queueStatusEl.style.fontSize = '11px';
    this.queueStatusEl.style.padding = '2px 4px';
    this.bodyEl.appendChild(this.queueStatusEl);
    this.renderQueueStatusEl();

    this.liveCommentsWrap = el('div', 'col');
    this.liveCommentsWrap.style.gap = '8px';
    this.bodyEl.appendChild(this.liveCommentsWrap);
    this.renderLiveCommentsOnly();

    this.footerEl.classList.remove('hidden');
    const footHead = el('div', 'row');
    footHead.style.justifyContent = 'space-between';
    const maxChars = llm.maxReplyChars || 45;
    this.composerCounterEl = el(
      'span',
      'muted',
      `${this.composerText.length}/${maxChars}字`,
    ) as HTMLSpanElement;
    footHead.append(el('span', 'muted', '待确认编辑框（只填不发）'), this.composerCounterEl);

    const ta = el('textarea') as HTMLTextAreaElement;
    ta.placeholder = '点选 AI / FAQ 建议微调，或直接输入填入...';
    ta.value = this.composerText;
    ta.addEventListener('input', () => {
      this.composerText = ta.value;
      if (this.composerCounterEl) {
        this.composerCounterEl.textContent = `${this.composerText.length}/${maxChars}字`;
      }
    });
    this.composerTextareaEl = ta;

    const btnRow = el('div', 'row');
    const primaryLabel =
      this.isConsoleMode && this.activeCommentId && this.replyToCommentEnabled
        ? '点选并填入'
        : this.isConsoleMode
          ? '直接填入'
          : '填入答疑';
    const fillBtn = el('button', 'btn btn-success', primaryLabel);
    fillBtn.style.flex = '1';
    fillBtn.style.padding = '6px 10px';
    fillBtn.addEventListener('click', () =>
      void this.handleFillAction(this.composerText, this.activeCommentId, 'composer'),
    );
    btnRow.append(fillBtn);
    if (this.isConsoleMode && this.activeCommentId && this.replyToCommentEnabled) {
      const directBtn = el('button', 'btn', '直接填入');
      directBtn.addEventListener('click', () =>
        void this.handleFillAction(this.composerText, this.activeCommentId, 'composer', false, false),
      );
      btnRow.append(directBtn);
    }
    const clrBtn = el('button', 'btn', '清空');
    clrBtn.addEventListener('click', () => this.setComposerValue('', undefined));
    btnRow.append(clrBtn);

    this.footerEl.append(footHead, ta);
    if (this.isConsoleMode) {
      const pinWrap = el('label', 'check-label');
      const pinCb = document.createElement('input');
      pinCb.type = 'checkbox';
      pinCb.checked = this.pinAfterPublish;
      pinCb.addEventListener('change', () => {
        this.pinAfterPublish = pinCb.checked;
      });
      pinWrap.append(pinCb, document.createTextNode('填入时自动勾选「发布后置顶」（仍需手动点发布）'));
      this.footerEl.appendChild(pinWrap);
    }
    this.footerEl.appendChild(btnRow);
  }

  private renderConsoleProductsWorkspace(): void {
    if (!this.isConsoleMode && this.liveProducts.length > 0) {
      const subtabs = el('div', 'console-subtabs');
      subtabs.style.marginBottom = '4px';
      const commentsTab = el('button', 'console-subtab', '公屏答疑') as HTMLButtonElement;
      commentsTab.addEventListener('click', () => {
        this.consoleSubTab = 'comments';
        this.renderPage();
      });
      const productsTab = el(
        'button',
        'console-subtab active',
        `直播商品 (${this.liveProducts.length})`,
      ) as HTMLButtonElement;
      subtabs.append(commentsTab, productsTab);
      this.bodyEl.appendChild(subtabs);
    }
    const searchRow = el('div', 'row');
    const inp = el('input') as HTMLInputElement;
    inp.placeholder = '搜索链接编号 / 商品标题 / 商品ID...';
    inp.value = this.productSearchQuery;
    inp.addEventListener('input', () => {
      this.productSearchQuery = inp.value;
      this.renderConsoleProductsWorkspaceList(listWrap);
    });
    const refreshBtn = el('button', 'btn btn-primary', '刷新同步') as HTMLButtonElement;
    refreshBtn.addEventListener('click', async () => {
      if (this.isConsoleMode) {
        await this.callbacks.onRefreshConsoleData?.();
        this.showToast('正在刷新中控台直播商品列表...');
      } else {
        const res = await this.callbacks.onSyncCloudProducts?.();
        if (res?.products) {
          this.liveProducts = res.products;
          this.renderPage();
        }
        this.showToast('已从云端同步最新直播商品');
      }
    });
    searchRow.append(inp, refreshBtn);
    this.bodyEl.appendChild(searchRow);

    const listWrap = el('div', 'col');
    listWrap.style.gap = '6px';
    this.bodyEl.appendChild(listWrap);
    this.renderConsoleProductsWorkspaceList(listWrap);
  }

  private renderConsoleProductsWorkspaceList(container: HTMLDivElement): void {
    container.replaceChildren();
    const q = this.productSearchQuery.trim().toLowerCase();
    const filtered = this.liveProducts.filter(
      (p) =>
        !q ||
        p.title.toLowerCase().includes(q) ||
        p.linkNo.toLowerCase().includes(q) ||
        p.productId.toLowerCase().includes(q),
    );

    if (filtered.length === 0) {
      container.appendChild(
        el('div', 'card muted', '暂未检测到中控台直播商品，请确认当前页面已展开“直播商品”列表。'),
      );
      return;
    }

    container.appendChild(
      el(
        'div',
        'muted',
        q
          ? `匹配 ${filtered.length} / ${this.liveProducts.length} 款直播商品`
          : `共 ${this.liveProducts.length} 款直播商品（已全部展示）`,
      ),
    );

    for (const p of filtered) {
      const card = el('div', 'console-product-card');
      if (p.thumbnailUrl) {
        const img = document.createElement('img');
        img.className = 'console-product-thumb';
        img.loading = 'lazy';
        img.src = p.thumbnailUrl;
        img.alt = p.title;
        card.appendChild(img);
      }
      const info = el('div', 'console-product-info');
      const head = el('div', 'row');
      head.append(el('span', 'tag q', p.linkNo));
      if (p.isExplaining) head.append(el('span', 'tag ok', '讲解中'));
      if (this.autoExplainSnap?.config.defaultMainLinkIndex === p.linkIndex) {
        head.append(el('span', 'tag q', '默认主讲'));
      }
      const refCnt = this.autoExplainSnap?.refCountByLink[p.linkIndex] || 0;
      if (refCnt > 0) head.append(el('span', 'tag amber', `实拍${refCnt}张`));
      if (p.payOrderNum > 0) head.append(el('span', 'tag amber', `售${p.payOrderNum}单`));
      info.append(
        head,
        el('div', 'console-product-title', p.title),
        el(
          'div',
          'muted',
          `到手价 ${p.minPriceYuan > 0 ? `¥${p.minPriceYuan}` : '-'} · 成交 ¥${p.payOrderGmvYuan.toFixed(0)} · ID:${p.productId.slice(-6)}`,
        ),
      );
      const actRow = el('div', 'row');
      actRow.style.flexWrap = 'wrap';
      actRow.style.gap = '4px';
      const fillSpecBtn = el('button', 'btn btn-xs btn-success', '引用到回复框');
      fillSpecBtn.addEventListener('click', () => {
        const snippet = `${p.linkNo}【${p.title.slice(0, 14)}】当前直播间到手价 ¥${p.minPriceYuan}，可点击下方小黄车查看规格细节哦`;
        void this.handleFillAction(snippet, undefined, 'product', false, false);
      });
      actRow.appendChild(fillSpecBtn);
      if (this.isConsoleMode) {
        const expBtn = el(
          'button',
          `btn btn-xs ${p.isExplaining ? '' : 'btn-primary'}`,
          p.isExplaining ? '讲解中' : '讲解',
        ) as HTMLButtonElement;
        expBtn.disabled = Boolean(p.isExplaining);
        expBtn.addEventListener('click', () => void this.callbacks.onAutoExplainManualExplain?.(p.linkIndex));

        const isDef = this.autoExplainSnap?.config.defaultMainLinkIndex === p.linkIndex;
        const defBtn = el(
          'button',
          `btn btn-xs ${isDef ? 'btn-amber' : ''}`,
          isDef ? '已设主讲' : '设默认',
        ) as HTMLButtonElement;
        defBtn.addEventListener('click', () =>
          void this.callbacks.onAutoExplainSetDefaultMain?.(isDef ? null : p.linkIndex),
        );

        const capBtn = el('button', 'btn btn-xs', '截帧参考') as HTMLButtonElement;
        capBtn.title = '截取当前直播间画面存为该商品历史实拍参考图';
        capBtn.addEventListener('click', () => void this.callbacks.onAutoExplainCaptureRef?.(p.linkIndex));

        const existingNote = this.autoExplainSnap?.config.visualNotesByLink?.[p.linkIndex] || '';
        const noteBtn = el(
          'button',
          `btn btn-xs ${existingNote ? 'btn-amber' : ''}`,
          existingNote ? '改特征' : '填特征',
        ) as HTMLButtonElement;
        noteBtn.title = existingNote
          ? `当前外观特征：${existingNote}`
          : '填入一眼区分该款的结构特征（如：圆拱顶+竖条镂空篮）';
        noteBtn.addEventListener('click', () => {
          const input = window.prompt(
            `设置 ${p.linkNo} 外观区分特征（供 AI 识别比对，如：圆拱顶+竖条镂空篮 / 平顶4圆钩+双层白面抽屉）：`,
            existingNote,
          );
          if (input !== null) {
            void this.callbacks.onAutoExplainSetVisualNote?.(p.linkIndex, input);
          }
        });
        actRow.append(expBtn, defBtn, capBtn, noteBtn);
      }
      info.appendChild(actRow);
      card.appendChild(info);
      container.appendChild(card);
    }
  }

  private renderLiveCommentsOnly(): void {
    if (!this.liveCommentsWrap) return;
    this.liveCommentsWrap.replaceChildren();

    const f = this.state.filterConfig;
    const warmupTexts = collectAllStoreWarmupTexts(this.state);
    let hiddenNoise = 0;
    const visible: Array<{ comment: CommentItem; hiddenReason?: string }> = [];

    for (const c of this.comments) {
      if (f.hideSystem && c.isSystem) continue;
      if (f.hideAnchor && c.isAnchor) continue;
      if (this.isConsoleMode && this.selectedTagFilter !== 'ALL') {
        if (this.selectedTagFilter === '__TAGGED__') {
          if (!c.userTags?.length) continue;
        } else if (!c.userTags?.includes(this.selectedTagFilter)) {
          continue;
        }
      }
      const verdict = evaluateCommentFilter(c, f, { warmupTexts });
      if (!verdict.visibleInAdmin) {
        if (verdict.hiddenReason !== '非提问消息') hiddenNoise += 1;
        if (!this.showBlockedInAdmin) continue;
      }
      visible.push({
        comment: c,
        hiddenReason: verdict.visibleInAdmin ? undefined : verdict.hiddenReason,
      });
    }

    if (hiddenNoise > 0) {
      this.liveCommentsWrap.appendChild(
        el('div', 'muted', `已自动屏蔽 ${hiddenNoise} 条扣1/已拍/暖场自发/短弹幕（仍会采集保存）`),
      );
    }

    if (visible.length === 0) {
      this.liveCommentsWrap.appendChild(
        el('div', 'card muted', '等待符合过滤规则的观众提问...'),
      );
      return;
    }

    const now = Date.now();
    const isPendingHighIntent = (c: CommentItem): boolean =>
      !c.isSystem &&
      !c.isAnchor &&
      !c.isWarmupAccount &&
      now - c.timestamp <= 5 * 60_000 &&
      hasHighIntentTag(c.userTags) &&
      !this.filledReplies.has(c.id) &&
      !this.publicRepliedMap.has(c.id);

    const pendingHiItems = visible.filter((item) => isPendingHighIntent(item.comment));
    if (pendingHiItems.length > 0) {
      const oldestWaitSec = Math.max(
        0,
        ...pendingHiItems.map((item) => Math.floor((now - item.comment.timestamp) / 1000)),
      );
      const urgent = oldestWaitSec >= 25;
      const hiBar = el('div', `hi-banner ${urgent ? 'hi-urgent' : ''}`);
      const hiText = el(
        'span',
        '',
        `🔥 高意向待抢单 (${pendingHiItems.length}) · 最久已等 ${oldestWaitSec}s${urgent ? '（快回复！）' : ''}`,
      );
      const hiActions = el('div', 'row');
      const soundBtn = el(
        'button',
        'btn btn-xs',
        this.highIntentSound ? '🔊' : '🔇',
      ) as HTMLButtonElement;
      soundBtn.title = this.highIntentSound ? '点击关闭抢单提示音' : '点击开启抢单提示音';
      soundBtn.addEventListener('click', () => {
        this.highIntentSound = !this.highIntentSound;
        try {
          window.localStorage.setItem('jjzl_high_intent_sound', this.highIntentSound ? '1' : '0');
        } catch {
          // ignore
        }
        this.renderLiveCommentsOnly();
      });
      const pinBtn = el(
        'button',
        `btn btn-xs ${this.pinHighIntent ? 'btn-amber' : ''}`,
        this.pinHighIntent ? '已置顶' : '置顶抢单',
      ) as HTMLButtonElement;
      pinBtn.addEventListener('click', () => {
        this.pinHighIntent = !this.pinHighIntent;
        try {
          window.localStorage.setItem('jjzl_pin_high_intent', this.pinHighIntent ? '1' : '0');
        } catch {
          // ignore
        }
        this.renderLiveCommentsOnly();
      });
      hiActions.append(soundBtn, pinBtn);
      hiBar.append(hiText, hiActions);
      this.liveCommentsWrap.appendChild(hiBar);
    }

    const orderedVisible = this.pinHighIntent
      ? [
          ...visible.filter((item) => isPendingHighIntent(item.comment)),
          ...visible.filter((item) => !isPendingHighIntent(item.comment)),
        ]
      : visible;

    const historyWithReplies = this.comments.map((item) => ({
      ...item,
      filledText: this.filledReplies.get(item.id),
    }));

    for (const { comment: c, hiddenReason } of orderedVisible.slice(0, 50)) {
      const pendingHi = isPendingHighIntent(c);
      const hiWaitSec = pendingHi ? Math.max(0, Math.floor((now - c.timestamp) / 1000)) : 0;
      const hiOverdue = pendingHi && hiWaitSec >= 25;
      const card = el(
        'div',
        `card ${c.isQuestion ? 'question' : ''} ${hiOverdue ? 'hi-overdue' : pendingHi ? 'hi-priority' : ''}`,
      );
      const head = el('div', 'card-head');
      const leftHead = el('div', 'row');
      leftHead.append(el('span', 'author', c.author));
      if (pendingHi) {
        leftHead.append(
          el(
            'span',
            `tag hi-wait ${hiOverdue ? 'overdue' : ''}`,
            hiOverdue ? `🔥 超时 ${hiWaitSec}s` : `🔥 抢单 ${hiWaitSec}s`,
          ),
        );
      }
      if (c.userTags?.length) {
        for (const tag of c.userTags) {
          const meta = getBuyerTagMeta(tag);
          leftHead.append(el('span', `tag tone-${meta.tone}`, tag));
        }
      }
      if (c.isQuestion && !c.isWarmupAccount) leftHead.append(el('span', 'tag q', '问'));
      if (hiddenReason) leftHead.append(el('span', 'tag amber', hiddenReason));

      const ctx = extractUserContext(
        c,
        historyWithReplies,
        this.state.llmConfig.contextWindowSize || 5,
      );
      if (ctx.length > 0) {
        leftHead.append(el('span', 'tag', `上下文×${ctx.length}`));
      }
      if (this.filledReplies.has(c.id)) {
        leftHead.append(el('span', 'tag ok', '已填入'));
      }
      const isAutoProcessing = this.autoAiQueueStatus?.processingCommentId === c.id;
      const queuePos = this.autoAiQueueStatus
        ? this.autoAiQueueStatus.queuedCommentIds.indexOf(c.id)
        : -1;
      if (isAutoProcessing) {
        leftHead.append(el('span', 'tag q', '⏳ AI分析中'));
      } else if (queuePos >= 0) {
        leftHead.append(el('span', 'tag amber', `⏳ 队列 #${queuePos + 1}`));
      }
      const pubReply = this.publicRepliedMap.get(c.id);
      if (pubReply) {
        const prTag = el('span', 'tag tone-emerald', '公屏已回');
        prTag.title = `主播/管理员已公屏回复：${pubReply}`;
        leftHead.append(prTag);
      }

      const d = new Date(c.timestamp);
      const timeStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
      head.append(leftHead, el('span', '', timeStr));

      card.append(head, el('div', 'comment-text', c.text));

      if (this.isConsoleMode && !c.isSystem && !c.isAnchor && this.liveProducts.length > 0) {
        const mentionedNums = extractMentionedLinkNumbers(c.text);
        const matchedProds = mentionedNums
          .map((n) => this.liveProducts.find((p) => p.linkIndex === n))
          .filter((p): p is LiveConsoleProductItem => Boolean(p))
          .slice(0, 3);
        if (matchedProds.length > 0) {
          const refRow = el('div', 'chip-row');
          for (const mp of matchedProds) {
            const chipBtn = el(
              'button',
              'link-ref-chip',
              `定位 ${mp.linkNo} · ¥${mp.minPriceYuan} · 存${mp.stockNum ?? '-'}`,
            ) as HTMLButtonElement;
            chipBtn.type = 'button';
            chipBtn.title = mp.title;
            chipBtn.addEventListener('click', async () => {
              const ok = await this.callbacks.onLocateProduct?.(
                mp.linkIndex,
                mp.productId,
                mp.title,
              );
              this.showToast(
                ok ? `已在页面定位 ${mp.linkNo}（${mp.title.slice(0, 14)}）` : `未找到 ${mp.linkNo} 商品行`,
                !ok,
              );
            });
            refRow.appendChild(chipBtn);
          }
          card.appendChild(refRow);
        }
      }

      if (ctx.length > 0) {
        const lastTurn = ctx[ctx.length - 1];
        const ctxNote = lastTurn.reply
          ? `前文：${lastTurn.text} → ${lastTurn.reply}`
          : `前文：${lastTurn.text}`;
        card.appendChild(el('div', 'ctx-mini', ctxNote));
      }

      const aiDrafts = this.draftsByComment.get(c.id) || [];
      const matches = matchFaqs(c.text, this.state.faqs, 1);
      const draftIdx =
        aiDrafts.length > 0 ? (this.draftIndexByComment.get(c.id) || 0) % aiDrafts.length : 0;
      const activeAiReply = aiDrafts.length > 0 ? aiDrafts[draftIdx] : '';
      const fillLabel =
        this.isConsoleMode && this.replyToCommentEnabled ? '点选并填入' : '填入答疑';
      const primaryReply = activeAiReply || matches[0]?.faq.answer || '';
      const primarySource: 'ai' | 'faq' = activeAiReply ? 'ai' : 'faq';

      if (aiDrafts.length > 0) {
        const box = el('div', 'reply-pill');
        const rHead = el('div', 'row');
        rHead.style.justifyContent = 'space-between';
        const leftGrp = el('div', 'row');
        leftGrp.append(el('span', 'tag q', ctx.length > 0 ? 'AI · 上下文' : 'AI 建议'));
        if (aiDrafts.length > 1) {
          const cycleBtn = el('button', 'btn btn-xs', `换一版 ${draftIdx + 1}/${aiDrafts.length}`);
          cycleBtn.addEventListener('click', () => {
            this.draftIndexByComment.set(c.id, (draftIdx + 1) % aiDrafts.length);
            this.renderLiveCommentsOnly();
          });
          leftGrp.appendChild(cycleBtn);
        }
        const btns = el('div', 'row');
        const editBtn = el('button', 'btn btn-xs', '微调');
        editBtn.addEventListener('click', () => this.setComposerValue(activeAiReply, c.id));
        const fillBtn = el('button', 'btn btn-xs btn-success', fillLabel);
        fillBtn.addEventListener('click', () => void this.handleFillAction(activeAiReply, c.id, 'ai'));
        btns.append(editBtn, fillBtn);
        rHead.append(leftGrp, btns);
        box.append(rHead, el('div', '', activeAiReply));
        card.appendChild(box);
      }

      if (matches.length > 0) {
        const m = matches[0];
        const faqExpanded = this.expandedFaqIds.has(c.id);
        if (aiDrafts.length > 0 && !faqExpanded) {
          const bar = el('div', 'faq-collapse-bar');
          const preview =
            m.faq.answer.length > 18 ? `${m.faq.answer.slice(0, 18)}…` : m.faq.answer;
          bar.append(
            el('span', '', `参考 FAQ · ${Math.round(m.score * 100)}% ${preview}`),
            el('span', '', '对比 ▾'),
          );
          bar.addEventListener('click', () => {
            this.expandedFaqIds.add(c.id);
            this.renderLiveCommentsOnly();
          });
          card.appendChild(bar);
        } else {
          const box = el('div', 'reply-pill');
          const rHead = el('div', 'row');
          rHead.style.justifyContent = 'space-between';
          const leftGrp = el('div', 'row');
          leftGrp.append(el('span', 'tag ok', `FAQ · ${Math.round(m.score * 100)}%`));
          if (aiDrafts.length > 0) {
            const collapseBtn = el('button', 'btn btn-xs', '收起 ▴');
            collapseBtn.addEventListener('click', () => {
              this.expandedFaqIds.delete(c.id);
              this.renderLiveCommentsOnly();
            });
            leftGrp.appendChild(collapseBtn);
          }
          const btns = el('div', 'row');
          const editBtn = el('button', 'btn btn-xs', '微调');
          editBtn.addEventListener('click', () => this.setComposerValue(m.faq.answer, c.id));
          const fillBtn = el('button', 'btn btn-xs btn-success', fillLabel);
          fillBtn.addEventListener('click', () =>
            void this.handleFillAction(m.faq.answer, c.id, 'faq'),
          );
          btns.append(editBtn, fillBtn);
          rHead.append(leftGrp, btns);
          box.append(rHead, el('div', '', m.faq.answer));
          card.appendChild(box);
        }
      }

      const actRow = el('div', 'row');
      actRow.style.justifyContent = 'space-between';
      const isLoading = this.loadingDraftIds.has(c.id) || isAutoProcessing;
      const leftAct = el('div', 'row');
      if (aiDrafts.length === 0 || isLoading) {
        const btnText = isLoading
          ? 'AI 分析中...'
          : queuePos >= 0
            ? '⚡ 立即起草'
            : '✨ AI 起草';
        const aiBtn = el('button', 'btn btn-xs btn-primary', btnText) as HTMLButtonElement;
        aiBtn.disabled = isLoading;
        aiBtn.addEventListener('click', () => void this.triggerAiDraft(c, false));
        leftAct.appendChild(aiBtn);
      }
      const isMoreOpen = this.openMoreMenuId === c.id;
      const moreBtn = el('button', 'btn btn-xs', isMoreOpen ? '··· 收起' : '··· 更多');
      moreBtn.addEventListener('click', () => {
        this.openMoreMenuId = isMoreOpen ? null : c.id;
        this.renderLiveCommentsOnly();
      });
      actRow.append(leftAct, moreBtn);
      card.appendChild(actRow);
      if (isMoreOpen) {
        const menu = el('div', 'more-menu');
        if (this.isConsoleMode && this.replyToCommentEnabled && primaryReply) {
          const directBtn = el('button', 'btn btn-xs', '直填(不@)');
          directBtn.addEventListener('click', () => {
            this.openMoreMenuId = null;
            void this.handleFillAction(primaryReply, c.id, primarySource, false, false);
          });
          menu.appendChild(directBtn);
        }
        if (aiDrafts.length > 0) {
          const redraftBtn = el(
            'button',
            'btn btn-xs btn-primary',
            '🔄 重新起草',
          ) as HTMLButtonElement;
          redraftBtn.disabled = isLoading;
          redraftBtn.addEventListener('click', () => {
            this.openMoreMenuId = null;
            void this.triggerAiDraft(c, false);
          });
          menu.appendChild(redraftBtn);
        }
        if (this.isConsoleMode && this.callbacks.onSelectComment) {
          const pickBtn = el('button', 'btn btn-xs', '点选提问');
          pickBtn.addEventListener('click', async () => {
            this.openMoreMenuId = null;
            const sel = await this.callbacks.onSelectComment!(c);
            if (sel.ok) {
              this.activeCommentId = c.id;
              this.showToast(`已点选「${c.author}」触发 @回复，请输入或填入答疑`);
            } else {
              this.showToast(sel.error || '未能点选该评论', true);
            }
          });
          menu.appendChild(pickBtn);
        }
        const addWBtn = el('button', 'btn btn-xs btn-amber', '+加暖场');
        addWBtn.addEventListener('click', () => {
          this.openMoreMenuId = null;
          void this.addQuestionToWarmup(c.text, c.topics);
        });
        menu.appendChild(addWBtn);
        if (this.callbacks.onSaveAiMemory) {
          const memBtn = el('button', 'btn btn-xs', '✏️ 纠错记住');
          memBtn.addEventListener('click', () => {
            this.openMoreMenuId = null;
            this.memoryEditState = {
              commentId: c.id,
              question: c.text,
              wrongAnswer: primaryReply || undefined,
              preferredAnswer: primaryReply,
            };
            this.renderLiveCommentsOnly();
          });
          menu.appendChild(memBtn);
        }
        card.appendChild(menu);
      }

      if (this.memoryEditState && this.memoryEditState.commentId === c.id) {
        const memSt = this.memoryEditState;
        const memBox = el('div', 'reply-pill');
        memBox.style.borderColor = 'rgba(245, 158, 11, 0.45)';
        memBox.appendChild(
          el('div', 'muted', '写入店铺 AI 长期纠错记忆（后续同类问题优先遵循）：'),
        );
        if (memSt.wrongAnswer) {
          memBox.appendChild(el('div', 'muted', `原建议：${memSt.wrongAnswer}`));
        }
        const memInput = document.createElement('textarea');
        memInput.rows = 2;
        memInput.value = memSt.preferredAnswer;
        memInput.placeholder = '输入正确标准答法，保存后同步团队与当前店铺';
        memInput.addEventListener('input', () => {
          if (this.memoryEditState && this.memoryEditState.commentId === c.id) {
            this.memoryEditState.preferredAnswer = memInput.value;
          }
        });
        const memBtns = el('div', 'row');
        const saveMemBtn = el('button', 'btn btn-xs btn-primary', '保存并记住') as HTMLButtonElement;
        saveMemBtn.addEventListener('click', async () => {
          const clean = (this.memoryEditState?.preferredAnswer || '').trim();
          if (!clean) {
            this.showToast('请先输入标准答法', true);
            return;
          }
          if (!this.callbacks.onSaveAiMemory) return;
          saveMemBtn.disabled = true;
          const res = await this.callbacks.onSaveAiMemory({
            question: memSt.question,
            preferredAnswer: clean,
            wrongAnswer: memSt.wrongAnswer,
            kind: memSt.wrongAnswer ? 'correction' : 'approved_example',
          });
          saveMemBtn.disabled = false;
          if (res.ok) {
            if (res.state) this.state = res.state;
            this.memoryEditState = null;
            this.showToast(
              res.cloudSynced
                ? '已记住标准答法并同步云端'
                : '已本地记住标准答法（未连接云端）',
            );
            this.renderLiveCommentsOnly();
          } else {
            this.showToast(res.error || '保存纠错失败', true);
          }
        });
        const cancelMemBtn = el('button', 'btn btn-xs', '取消');
        cancelMemBtn.addEventListener('click', () => {
          this.memoryEditState = null;
          this.renderLiveCommentsOnly();
        });
        memBtns.append(saveMemBtn, cancelMemBtn);
        memBox.append(memInput, memBtns);
        card.appendChild(memBox);
      }

      this.liveCommentsWrap.appendChild(card);
    }
  }

  private renderWarmupStatusBar(): void {
    if (!this.warmupProgressSlot) return;
    this.warmupProgressSlot.replaceChildren();
    const cfg = this.state.idleWarmupConfig;
    const elapsed = Math.floor((Date.now() - this.lastInteractionAt) / 1000);
    const threshold = Math.max(
      15,
      Math.min(MAX_IDLE_WARMUP_SECONDS, cfg.idleSeconds || 60),
    );
    const pct = Math.min(100, Math.round((elapsed / threshold) * 100));

    const head = el('div', 'row');
    head.style.justifyContent = 'space-between';
    const pauseNote =
      this.keepaliveStatus && this.keepaliveStatus.pausedDurationSec > 0
        ? ` · 画面停${this.keepaliveStatus.pausedDurationSec}s`
        : '';
    head.append(
      el(
        'span',
        'muted',
        (cfg.enabled ? `静默 ${elapsed}s / ${threshold}s` : '冷场计时暂停') + pauseNote,
      ),
      (() => {
        const b = el('button', 'btn', '重置计时');
        b.addEventListener('click', () => this.resetInteractionTimer());
        return b;
      })(),
    );
    const track = el('div', 'progress-track');
    const fill = el('div', 'progress-fill');
    fill.style.width = `${pct}%`;
    track.appendChild(fill);
    this.warmupProgressSlot.append(head, track);
  }

  private renderWarmupWorkspace(): void {
    const cfg = this.state.idleWarmupConfig;
    if (this.state.roleMode === 'dual') {
      this.bodyEl.appendChild(
        el('div', 'mode-pane-heading warmup', '暖场 · 提问区（以下按钮仅填入暖场内容）'),
      );
    }

    const statusCard = el('div', `card ${this.warmupBannerVisible ? 'amber' : ''}`);
    this.warmupProgressSlot = el('div', 'col');
    statusCard.appendChild(this.warmupProgressSlot);

    const chipRow = el('div', 'chip-row');
    for (const sec of [30, 60, 120, 180, 300]) {
      const chip = el('button', `chip amber ${cfg.idleSeconds === sec ? 'active' : ''}`, `${sec}s`);
      chip.addEventListener('click', async () => {
        this.state = {
          ...this.state,
          idleWarmupConfig: { ...cfg, idleSeconds: sec },
        };
        await this.callbacks.onSaveState(this.state);
        this.renderWarmupWorkspace();
        this.renderPage();
      });
      chipRow.appendChild(chip);
    }
    statusCard.appendChild(chipRow);

    const optRow = el('div', 'row');
    optRow.style.flexWrap = 'wrap';
    const makeCb = (
      label: string,
      checked: boolean,
      onChange: (v: boolean) => void,
      title?: string,
    ) => {
      const lbl = el('label', 'check-label');
      if (title) lbl.title = title;
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = checked;
      cb.addEventListener('change', () => onChange(cb.checked));
      lbl.append(cb, document.createTextNode(label));
      return lbl;
    };
    const autoSendEnabled = Boolean(cfg.autoPrefillWhenEmpty && cfg.autoSendAfterPrefill);
    optRow.append(
      makeCb('冷场监测', cfg.enabled, async (v) => {
        const cur = this.state.idleWarmupConfig;
        this.state = { ...this.state, idleWarmupConfig: { ...cur, enabled: v } };
        await this.callbacks.onSaveState(this.state);
        this.renderWarmupStatusBar();
      }),
      makeCb(
        autoSendEnabled ? '空框自动预填' : '空框自动预填(不发)',
        cfg.autoPrefillWhenEmpty,
        async (v) => {
          const cur = this.state.idleWarmupConfig;
          this.state = {
            ...this.state,
            idleWarmupConfig: {
              ...cur,
              autoPrefillWhenEmpty: v,
              autoSendAfterPrefill: v ? Boolean(cur.autoSendAfterPrefill) : false,
            },
          };
          await this.callbacks.onSaveState(this.state);
          this.renderPage();
        },
      ),
      makeCb(
        '自动发送(识别按钮)',
        autoSendEnabled,
        async (v) => {
          const cur = this.state.idleWarmupConfig;
          this.state = {
            ...this.state,
            idleWarmupConfig: {
              ...cur,
              autoPrefillWhenEmpty: v ? true : cur.autoPrefillWhenEmpty,
              autoSendAfterPrefill: v,
            },
          };
          await this.callbacks.onSaveState(this.state);
          this.renderPage();
        },
        '仅在暖场空框自动预填成功后，识别抖音直播间发送按钮并自动点击发出（默认关闭，请留意平台频控）',
      ),
    );
    statusCard.appendChild(optRow);

    const modeRow = el('div', 'chip-row');
    modeRow.style.alignItems = 'center';
    const isJourneyMode = cfg.warmupMode !== 'random';
    const modeLabel = el('span', 'muted', '暖场方式：');
    modeLabel.style.fontSize = '11px';
    const journeyChip = el(
      'button',
      `chip amber ${isJourneyMode ? 'active' : ''}`,
      '连贯剧本(新买家)',
    );
    journeyChip.title = '按「破冰→材质尺寸→细节顾虑→价格售后→拍下收口」模拟同 1 位新买家连贯发问';
    journeyChip.addEventListener('click', async () => {
      const cur = this.state.idleWarmupConfig;
      this.state = { ...this.state, idleWarmupConfig: { ...cur, warmupMode: 'journey' } };
      this.journeySteps = [];
      this.refreshWarmupPool(false);
      await this.callbacks.onSaveState(this.state);
      this.renderPage();
    });
    const randomChip = el(
      'button',
      `chip amber ${!isJourneyMode ? 'active' : ''}`,
      '随机单条',
    );
    randomChip.title = '恢复传统随机抽样暖场话题';
    randomChip.addEventListener('click', async () => {
      const cur = this.state.idleWarmupConfig;
      this.state = { ...this.state, idleWarmupConfig: { ...cur, warmupMode: 'random' } };
      this.refreshWarmupPool(false);
      await this.callbacks.onSaveState(this.state);
      this.renderPage();
    });
    modeRow.append(modeLabel, journeyChip, randomChip);
    statusCard.appendChild(modeRow);

    this.bodyEl.appendChild(statusCard);
    this.renderWarmupStatusBar();

    const activeGroup = cfg.activeWarmupGroup || '';
    const warmupGroups = getWarmupGroups(this.state.warmups);
    const filteredWarmups = this.state.warmups.filter(
      (w) =>
        w.enabled &&
        (!activeGroup || (w.category || '默认分组').trim() === activeGroup),
    );

    const groupRow = el('div', 'chip-row');
    const allChip = el(
      'button',
      `chip amber ${!activeGroup ? 'active' : ''}`,
      `全部(${this.state.warmups.filter((w) => w.enabled).length})`,
    );
    allChip.addEventListener('click', async () => {
      const cur = this.state.idleWarmupConfig;
      this.state = { ...this.state, idleWarmupConfig: { ...cur, activeWarmupGroup: '' } };
      this.journeySteps = [];
      this.refreshWarmupPool(false);
      await this.callbacks.onSaveState(this.state);
      this.renderPage();
    });
    groupRow.appendChild(allChip);
    for (const g of warmupGroups) {
      const gb = el(
        'button',
        `chip amber ${activeGroup === g.name ? 'active' : ''}`,
        `${g.name}(${g.enabled})`,
      );
      gb.addEventListener('click', async () => {
        const cur = this.state.idleWarmupConfig;
        this.state = {
          ...this.state,
          idleWarmupConfig: { ...cur, activeWarmupGroup: g.name },
        };
        this.journeySteps = [];
        this.refreshWarmupPool(false);
        await this.callbacks.onSaveState(this.state);
        this.renderPage();
      });
      groupRow.appendChild(gb);
    }
    this.bodyEl.appendChild(groupRow);

    const actionRow = el('div', 'row');
    actionRow.style.justifyContent = 'space-between';
    actionRow.style.flexWrap = 'wrap';
    const titleWrap = el('div', 'row');
    titleWrap.style.gap = '6px';
    const explainingLink = this.getCurrentExplainingLinkNo();
    if (isJourneyMode) {
      if (this.journeySteps.length === 0) {
        this.refreshWarmupPool(false, false);
      }
      const stepNo = Math.min(this.journeyStepIdx + 1, Math.max(1, this.journeySteps.length));
      titleWrap.append(
        el(
          'span',
          'section-title',
          `第 ${this.journeyRound} 位新买家 · 步骤 ${stepNo}/${this.journeySteps.length}`,
        ),
      );
    } else {
      titleWrap.append(el('span', 'section-title', `暖场话题 (${activeGroup || '全部分组'})`));
    }
    if (explainingLink) {
      titleWrap.append(el('span', 'explaining-pill', `🎙️ 讲解中 ${explainingLink}`));
    }
    actionRow.append(titleWrap);
    const actBtns = el('div', 'row');
    actBtns.style.flexWrap = 'wrap';
    if (isJourneyMode) {
      const prevBtn = el('button', 'btn btn-xs', '上一步') as HTMLButtonElement;
      prevBtn.disabled = this.journeyStepIdx <= 0;
      prevBtn.addEventListener('click', () => {
        this.journeyStepIdx = Math.max(0, this.journeyStepIdx - 1);
        this.renderPage();
      });
      const skipBtn = el('button', 'btn btn-xs', '跳过') as HTMLButtonElement;
      skipBtn.addEventListener('click', () => {
        this.advanceJourneyStep(this.journeyStepIdx);
        this.renderPage();
      });
      const nextBuyerBtn = el('button', 'btn btn-xs', '换一位') as HTMLButtonElement;
      nextBuyerBtn.title = '结束当前买家剧本，切换到下一位新买家（自动避开重复句子）';
      nextBuyerBtn.addEventListener('click', () => {
        this.refreshWarmupPool(true, true);
        this.renderPage();
      });
      const aiBtn = el('button', 'btn btn-xs btn-amber', this.loadingAiWarmup ? '生成中...' : 'AI 剧本') as HTMLButtonElement;
      aiBtn.disabled = this.loadingAiWarmup;
      aiBtn.addEventListener('click', () => void this.triggerAiWarmup());
      actBtns.append(prevBtn, skipBtn, nextBuyerBtn, aiBtn);
      actionRow.appendChild(actBtns);
      this.bodyEl.appendChild(actionRow);

      const allowAutoSend = Boolean(cfg.autoPrefillWhenEmpty && cfg.autoSendAfterPrefill);
      const pendingCount = this.journeySteps.filter((_, i) => {
        const st = this.journeyStatuses[i]?.status;
        return st !== 'sent' && st !== 'prefilled';
      }).length;
      const queueBar = el('div', 'card');
      const queueHead = el('div', 'row');
      queueHead.style.justifyContent = 'space-between';
      queueHead.style.flexWrap = 'wrap';
      queueHead.append(
        el(
          'span',
          'muted',
          `待发列表（待发 ${pendingCount}/${this.journeySteps.length} · ${allowAutoSend ? '先预填校验→再自动发' : '仅依次预填'}）`,
        ),
      );
      const queueCtrl = el('div', 'row');
      queueCtrl.style.gap = '4px';
      for (const sec of [15, 30, 60]) {
        const chip = el(
          'button',
          `chip amber ${this.journeyIntervalSec === sec ? 'active' : ''}`,
          `${sec}s`,
        ) as HTMLButtonElement;
        chip.disabled = this.journeyAutoRunning;
        chip.addEventListener('click', () => {
          this.journeyIntervalSec = sec;
          this.renderPage();
        });
        queueCtrl.appendChild(chip);
      }
      const runBtn = el(
        'button',
        `btn btn-xs ${this.journeyAutoRunning ? 'btn-danger' : 'btn-primary'}`,
        this.journeyAutoRunning ? '暂停连发' : allowAutoSend ? '开始连发' : '依次预填',
      ) as HTMLButtonElement;
      runBtn.addEventListener('click', () => {
        if (this.journeyAutoRunning) {
          this.stopJourneyAutoQueue();
          this.renderPage();
        } else {
          this.startJourneyAutoQueue();
        }
      });
      queueCtrl.appendChild(runBtn);
      queueHead.appendChild(queueCtrl);
      queueBar.appendChild(queueHead);
      this.bodyEl.appendChild(queueBar);

      this.journeySteps.forEach((step, idx) => {
        const st = this.journeyStatuses[idx];
        const status = st?.status || (idx < this.journeyStepIdx ? 'sent' : 'pending');
        const active = idx === this.journeyStepIdx && status !== 'sent';
        const card = el('div', `card ${active ? 'amber' : ''}`);
        if (status === 'sent') card.style.opacity = '0.62';
        const head = el('div', 'card-head');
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
        const label = el(
          'span',
          `tag ${status === 'failed' ? 'danger' : status === 'sent' ? 'ok' : active ? 'amber' : ''}`,
          `${idx + 1}. ${step.stageLabel}${statusText}`,
        );
        const fillBtn = el(
          'button',
          `btn ${active ? 'btn-primary' : 'btn-xs'}`,
          status === 'sent' ? '重发' : allowAutoSend ? '预填并发' : `填入第 ${idx + 1} 步`,
        );
        fillBtn.addEventListener('click', () => {
          void this.runJourneyStepTwoPhase(idx, allowAutoSend);
        });
        head.append(label, fillBtn);
        card.append(head, el('div', 'comment-text', step.item.text));
        if (status === 'failed' && st?.note) {
          const noteEl = el('div', 'muted', st.note);
          noteEl.style.fontSize = '10.5px';
          noteEl.style.color = '#f87171';
          card.appendChild(noteEl);
        }
        this.bodyEl.appendChild(card);
      });
    } else {
      const randBtn = el('button', 'btn', '🎲随机填');
      randBtn.addEventListener('click', () => {
        if (filteredWarmups.length === 0) {
          this.showToast('该分组暂无可用暖场话术', true);
          return;
        }
        const pick = filteredWarmups[Math.floor(Math.random() * filteredWarmups.length)];
        this.recentUsedWarmups = [pick.text, ...this.recentUsedWarmups].slice(0, 120);
        void this.handleFillAction(pick.text, undefined, 'warmup');
      });
      const swapBtn = el('button', 'btn', '换一批');
      swapBtn.addEventListener('click', () => {
        this.refreshWarmupPool(true);
        this.renderPage();
      });
      const aiBtn = el('button', 'btn btn-amber', this.loadingAiWarmup ? '生成中...' : 'AI 出题') as HTMLButtonElement;
      aiBtn.disabled = this.loadingAiWarmup;
      aiBtn.addEventListener('click', () => void this.triggerAiWarmup());
      actBtns.append(randBtn, swapBtn, aiBtn);
      actionRow.appendChild(actBtns);
      this.bodyEl.appendChild(actionRow);

      for (const w of this.currentWarmupSuggestions) {
        const card = el('div', 'card');
        const head = el('div', 'card-head');
        head.append(el('span', 'tag amber', w.category));
        const fillBtn = el('button', 'btn btn-primary', '填入暖场');
        fillBtn.addEventListener('click', () => {
          this.recentUsedWarmups = [w.text, ...this.recentUsedWarmups].slice(0, 120);
          void this.handleFillAction(w.text, undefined, 'warmup');
        });
        head.appendChild(fillBtn);
        card.append(head, el('div', 'comment-text', w.text));
        this.bodyEl.appendChild(card);
      }
    }

    if (filteredWarmups.length > 0) {
      const listCard = el('div', 'card');
      listCard.appendChild(
        el('div', 'section-title', `${activeGroup || '全部'}暖场直选 (${filteredWarmups.length}条)`),
      );
      for (const w of filteredWarmups.slice(0, 10)) {
        const box = el('div', 'reply-pill');
        const h = el('div', 'row');
        h.style.justifyContent = 'space-between';
        h.append(el('span', 'tag', w.category));
        const fb = el('button', 'btn btn-success', '填入暖场');
        fb.addEventListener('click', () => void this.handleFillAction(w.text, undefined, 'warmup'));
        h.appendChild(fb);
        box.append(h, el('div', '', w.text));
        listCard.appendChild(box);
      }
      this.bodyEl.appendChild(listCard);
    }

    const scCard = el('div', 'card');
    scCard.appendChild(el('div', 'section-title', `快捷常用话术 (${this.state.scripts.length})`));
    for (const sc of this.state.scripts) {
      const box = el('div', 'reply-pill');
      const head = el('div', 'row');
      head.style.justifyContent = 'space-between';
      head.append(el('span', 'muted', `[${sc.category}] ${sc.title}`));
      const fillBtn = el('button', 'btn btn-success', '填入暖场');
      fillBtn.addEventListener('click', () =>
        void this.handleFillAction(sc.content, undefined, 'script'),
      );
      head.appendChild(fillBtn);
      box.append(head, el('div', '', sc.content));
      scCard.appendChild(box);
    }
    this.bodyEl.appendChild(scCard);
  }

  private renderKnowledgePage(): void {
    this.knowledgeStatsWrap = el('div');
    this.bodyEl.appendChild(this.knowledgeStatsWrap);
    this.renderKnowledgeStatsOnly();

    // Warmup library full add/edit/delete
    const wCard = el('div', 'card');
    wCard.appendChild(el('div', 'section-title', `暖场话术库增删改 (${this.state.warmups.length}条)`));
    const wRow = el('div', 'row');
    const wCatIn = el('input') as HTMLInputElement;
    wCatIn.type = 'text';
    wCatIn.value = '暖场引导';
    wCatIn.style.width = '86px';
    const wIn = el('input') as HTMLInputElement;
    wIn.type = 'text';
    wIn.placeholder = '新增暖场问题...';
    const wBtn = el('button', 'btn btn-primary', '添加');
    wBtn.style.flexShrink = '0';
    wBtn.addEventListener('click', async () => {
      if (!wIn.value.trim()) return;
      const item: WarmupTopicItem = {
        id: generateId('warmup'),
        category: wCatIn.value.trim() || '暖场引导',
        text: wIn.value.trim(),
        enabled: true,
      };
      this.state = { ...this.state, warmups: [item, ...this.state.warmups] };
      await this.callbacks.onSaveState(this.state);
      this.refreshWarmupPool(false);
      this.renderPage();
    });
    wRow.append(wCatIn, wIn, wBtn);
    wCard.appendChild(wRow);

    for (const w of this.state.warmups) {
      const box = el('div', 'reply-pill');
      if (this.editingWarmupId === w.id) {
        const editCat = el('input') as HTMLInputElement;
        editCat.type = 'text';
        editCat.value = w.category;
        const editTxt = el('input') as HTMLInputElement;
        editTxt.type = 'text';
        editTxt.value = w.text;
        const bRow = el('div', 'row');
        const saveB = el('button', 'btn btn-primary', '保存');
        saveB.addEventListener('click', async () => {
          this.state = {
            ...this.state,
            warmups: this.state.warmups.map((x) =>
              x.id === w.id
                ? { ...x, category: editCat.value.trim() || '暖场引导', text: editTxt.value.trim() }
                : x,
            ),
          };
          this.editingWarmupId = null;
          await this.callbacks.onSaveState(this.state);
          this.refreshWarmupPool(false);
          this.renderPage();
        });
        const cancelB = el('button', 'btn', '取消');
        cancelB.addEventListener('click', () => {
          this.editingWarmupId = null;
          this.renderPage();
        });
        bRow.append(saveB, cancelB);
        box.append(editCat, editTxt, bRow);
      } else {
        const h = el('div', 'row');
        h.style.justifyContent = 'space-between';
        h.append(el('span', 'tag', w.category));
        const btns = el('div', 'row');
        const eBtn = el('button', 'btn', '编');
        eBtn.addEventListener('click', () => {
          this.editingWarmupId = w.id;
          this.renderPage();
        });
        const dBtn = el('button', 'btn btn-danger', '删');
        dBtn.addEventListener('click', async () => {
          this.state = { ...this.state, warmups: this.state.warmups.filter((x) => x.id !== w.id) };
          await this.callbacks.onSaveState(this.state);
          this.refreshWarmupPool(false);
          this.renderPage();
        });
        btns.append(eBtn, dBtn);
        h.appendChild(btns);
        box.append(h, el('div', '', w.text));
      }
      wCard.appendChild(box);
    }
    this.bodyEl.appendChild(wCard);

    // Knowledge Docs management
    const kCard = el('div', 'card');
    kCard.appendChild(
      el('div', 'section-title', `资料库 / 知识库 (${(this.state.knowledgeDocs || []).length}条)`),
    );
    const kTitleIn = el('input') as HTMLInputElement;
    kTitleIn.type = 'text';
    kTitleIn.placeholder = '知识标题（如：1/2/3号链接尺寸材质包邮与安装说明）';
    const kContentIn = el('textarea') as HTMLTextAreaElement;
    kContentIn.placeholder = '输入知识内容，AI 将直接引用...';
    const kTplRow = el('div', 'row');
    kTplRow.style.flexWrap = 'wrap';
    for (const tpl of KNOWLEDGE_DOC_TEMPLATES.slice(0, 3)) {
      const tBtn = el('button', 'btn', `套用:${tpl.name.replace(/模板$/, '')}`);
      tBtn.addEventListener('click', () => {
        kTitleIn.value = tpl.title;
        kContentIn.value = tpl.content;
        this.showToast(`已套用「${tpl.name}」`);
      });
      kTplRow.appendChild(tBtn);
    }
    const copyLinkTplBtn = el('button', 'btn', '复制链接参数模板');
    copyLinkTplBtn.addEventListener('click', () => {
      const text = buildBlankProductLinkTemplate(suggestNextLinkNo(this.state.products));
      void navigator.clipboard?.writeText(text);
      this.showToast('已复制 1/2/3 号链接参数模板');
    });
    kTplRow.appendChild(copyLinkTplBtn);
    const kAddBtn = el('button', 'btn btn-primary', '+ 添加知识条目');
    kAddBtn.addEventListener('click', async () => {
      if (!kTitleIn.value.trim() || !kContentIn.value.trim()) return;
      const doc: KnowledgeDocItem = {
        id: generateId('doc'),
        category: '店铺知识',
        title: kTitleIn.value.trim(),
        tags: [],
        content: kContentIn.value.trim(),
        enabled: true,
      };
      this.state = { ...this.state, knowledgeDocs: [doc, ...(this.state.knowledgeDocs || [])] };
      await this.callbacks.onSaveState(this.state);
      this.showToast('已添加知识条目');
      this.renderPage();
    });
    kCard.append(kTplRow, kTitleIn, kContentIn, kAddBtn);

    for (const d of this.state.knowledgeDocs || []) {
      const box = el('div', 'reply-pill');
      if (this.editingDocId === d.id) {
        const dtIn = el('input') as HTMLInputElement;
        dtIn.type = 'text';
        dtIn.value = d.title;
        const dcIn = el('textarea') as HTMLTextAreaElement;
        dcIn.value = d.content;
        const bRow = el('div', 'row');
        const sv = el('button', 'btn btn-primary', '保存');
        sv.addEventListener('click', async () => {
          this.state = {
            ...this.state,
            knowledgeDocs: (this.state.knowledgeDocs || []).map((x) =>
              x.id === d.id ? { ...x, title: dtIn.value.trim(), content: dcIn.value.trim() } : x,
            ),
          };
          this.editingDocId = null;
          await this.callbacks.onSaveState(this.state);
          this.renderPage();
        });
        const cn = el('button', 'btn', '取消');
        cn.addEventListener('click', () => {
          this.editingDocId = null;
          this.renderPage();
        });
        bRow.append(sv, cn);
        box.append(dtIn, dcIn, bRow);
      } else {
        const h = el('div', 'row');
        h.style.justifyContent = 'space-between';
        h.append(el('span', 'muted', `[${d.category}] ${d.title}`));
        const btns = el('div', 'row');
        const eb = el('button', 'btn', '编');
        eb.addEventListener('click', () => {
          this.editingDocId = d.id;
          this.renderPage();
        });
        const db = el('button', 'btn btn-danger', '删');
        db.addEventListener('click', async () => {
          this.state = {
            ...this.state,
            knowledgeDocs: (this.state.knowledgeDocs || []).filter((x) => x.id !== d.id),
          };
          await this.callbacks.onSaveState(this.state);
          this.renderPage();
        });
        btns.append(eb, db);
        h.appendChild(btns);
        box.append(h, el('div', '', d.content));
      }
      kCard.appendChild(box);
    }
    this.bodyEl.appendChild(kCard);

    // Product quick reference
    const pCard = el('div', 'card');
    pCard.appendChild(el('div', 'section-title', `商品参数速查 (${this.state.products.length})`));
    for (const p of this.state.products) {
      const box = el('div', 'reply-pill');
      const head = el('div', 'row');
      head.style.justifyContent = 'space-between';
      head.appendChild(el('div', '', `[${p.linkNo}] ${p.name}`));
      const cpBtn = el('button', 'btn', '复制');
      cpBtn.addEventListener('click', () => {
        void navigator.clipboard?.writeText(formatProductAsTemplateText(p));
        this.showToast(`已复制「${p.linkNo}」参数模板`);
      });
      head.appendChild(cpBtn);
      box.append(
        head,
        el(
          'div',
          'muted',
          `${p.material || p.specs} | 颜色:${p.colors || '-'} | 快递:${p.courier || '-'} | 发货:${p.shipFrom || '-'} | 包邮:${p.freeShipping || '-'} | 安装:${p.installationInfo || '-'}`,
        ),
      );
      pCard.appendChild(box);
    }
    this.bodyEl.appendChild(pCard);

    // FAQ import/export
    const faqCard = el('div', 'card');
    faqCard.appendChild(el('div', 'section-title', `FAQ 导入/导出 (${this.state.faqs.length}条)`));
    const importTa = el('textarea') as HTMLTextAreaElement;
    importTa.placeholder = '粘贴 CSV / 管道符 / Q:A 文本，或选择文件导入...';
    importTa.value = this.importRawText;
    importTa.addEventListener('input', () => {
      this.importRawText = importTa.value;
    });

    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = '.csv,.txt,.json';
    fileInput.style.fontSize = '11px';
    fileInput.addEventListener('change', async () => {
      const f = fileInput.files?.[0];
      if (!f) return;
      importTa.value = await f.text();
      this.importRawText = importTa.value;
    });

    const faqBtns = el('div', 'row');
    const appendBtn = el('button', 'btn btn-primary', '追加导入 FAQ');
    appendBtn.addEventListener('click', async () => {
      const parsed = parseFaqText(importTa.value);
      if (parsed.length === 0) {
        this.showToast('未能识别有效 FAQ 条目', true);
        return;
      }
      this.state = { ...this.state, faqs: [...parsed, ...this.state.faqs] };
      await this.callbacks.onSaveState(this.state);
      this.importRawText = '';
      this.showToast(`已导入 ${parsed.length} 条 FAQ`);
      this.renderPage();
    });
    const exportFaqBtn = el('button', 'btn', '导出 FAQ CSV');
    exportFaqBtn.addEventListener('click', () => {
      downloadText('douyin-faqs.csv', exportFaqsToCsv(this.state.faqs), 'text/csv;charset=utf-8');
    });
    faqBtns.append(appendBtn, exportFaqBtn);
    faqCard.append(importTa, fileInput, faqBtns);
    this.bodyEl.appendChild(faqCard);
  }

  private renderKnowledgeStatsOnly(): void {
    if (!this.knowledgeStatsWrap) return;
    this.knowledgeStatsWrap.replaceChildren();

    const today = formatDateKey();
    const todayRecords = this.topicRecords.filter((r) => r.date === today);
    const summary = summarizeTopics(todayRecords, today);

    const expCard = el('div', 'card');
    expCard.appendChild(el('div', 'section-title', `今日话题导出与高频转暖场 (${today})`));
    const grid = el('div', 'stats-grid');
    for (const [lbl, num] of [
      ['总弹幕', summary.totalMessages],
      ['提问数', summary.questionCount],
      ['未命中', summary.unmatchedQuestionCount],
    ] as Array<[string, number]>) {
      const cell = el('div', 'stat-cell');
      cell.append(el('div', 'stat-num', String(num)), el('div', 'muted', lbl));
      grid.appendChild(cell);
    }
    expCard.appendChild(grid);

    const expBtns = el('div', 'row');
    expBtns.style.flexWrap = 'wrap';
    const csvBtn = el('button', 'btn btn-primary', '导出 CSV');
    csvBtn.addEventListener('click', () => {
      downloadText(`topics-${today}.csv`, exportTopicsToCsv(todayRecords), 'text/csv;charset=utf-8');
      this.showToast(`已导出 ${todayRecords.length} 条记录`);
    });
    const jsonBtn = el('button', 'btn btn-primary', '导出 JSON');
    jsonBtn.addEventListener('click', () => {
      downloadText(
        `topics-${today}.json`,
        JSON.stringify({ summary, records: todayRecords }, null, 2),
        'application/json;charset=utf-8',
      );
    });
    const mdBtn = el('button', 'btn btn-success', '导出 MD 复盘');
    mdBtn.addEventListener('click', () => {
      downloadText(
        `topics-report-${today}.md`,
        exportTopicsToMarkdown(todayRecords, summary),
        'text/markdown;charset=utf-8',
      );
    });
    const clrBtn = el('button', 'btn btn-danger', '清空');
    clrBtn.addEventListener('click', async () => {
      await this.callbacks.onClearTopics();
      this.topicRecords = [];
      this.renderKnowledgeStatsOnly();
    });
    expBtns.append(csvBtn, jsonBtn, mdBtn, clrBtn);
    expCard.appendChild(expBtns);

    if (summary.topQuestions?.length > 0) {
      for (const q of summary.topQuestions.slice(0, 6)) {
        const r = el('div', 'reply-pill');
        const h = el('div', 'row');
        h.style.justifyContent = 'space-between';
        h.append(el('span', '', `${q.text} (${q.count}次)`));
        const btns = el('div', 'row');
        const wBtn = el('button', 'btn btn-amber', hasSimilarWarmup(this.state.warmups, q.text) ? '已有' : '+暖场');
        wBtn.disabled = hasSimilarWarmup(this.state.warmups, q.text);
        wBtn.addEventListener('click', async () => {
          await this.addQuestionToWarmup(q.text, q.topics);
          this.renderKnowledgeStatsOnly();
        });
        const fBtn = el('button', 'btn', '+FAQ');
        fBtn.addEventListener('click', () => {
          this.importRawText = `${q.topics[0] || '高频问题'} | ${q.text} | ${q.text} | 亲，`;
          this.renderPage();
        });
        btns.append(wBtn, fBtn);
        h.appendChild(btns);
        r.appendChild(h);
        expCard.appendChild(r);
      }
    }
    this.knowledgeStatsWrap.appendChild(expCard);
  }

  private renderSettingsPage(): void {
    const llm = { ...this.state.llmConfig };

    const syncCard = el('div', 'card');
    syncCard.appendChild(el('div', 'section-title', '本地双屏工作台地址'));
    const srvIn = el('input') as HTMLInputElement;
    srvIn.type = 'text';
    srvIn.value = this.state.serverUrl;
    const syncRow = el('div', 'row');
    const pullBtn = el('button', 'btn btn-primary', '从工作台拉取');
    pullBtn.addEventListener('click', async () => {
      this.state = { ...this.state, serverUrl: srvIn.value.trim() || 'http://127.0.0.1:3880' };
      await this.callbacks.onSaveState(this.state);
      const res = await this.callbacks.onSyncPull();
      if (res.ok && res.state) {
        this.state = res.state;
        this.showToast('已同步本地工作台');
        this.renderPage();
      } else {
        this.showToast(res.error || '拉取失败', true);
      }
    });
    const pushBtn = el('button', 'btn', '推送到工作台');
    pushBtn.addEventListener('click', async () => {
      this.state = { ...this.state, serverUrl: srvIn.value.trim() || 'http://127.0.0.1:3880' };
      await this.callbacks.onSaveState(this.state);
      const res = await this.callbacks.onSyncPush();
      this.showToast(res.ok ? '已推送到工作台' : res.error || '推送失败', !res.ok);
    });
    syncRow.append(pullBtn, pushBtn);
    syncCard.append(srvIn, syncRow);
    this.bodyEl.appendChild(syncCard);

    if (this.callbacks.onCloudLogin) {
      const cloudCard = el('div', 'card');
      const cHead = el('div', 'row');
      cHead.style.justifyContent = 'space-between';
      cHead.append(
        el('div', 'section-title', '团队云端自动登录（宝塔后端）'),
        el(
          'span',
          `tag ${this.cloudStatus?.connected ? 'ok' : ''}`,
          this.cloudStatus?.loggedIn
            ? `${this.cloudStatus.user?.displayName || ''}·${this.cloudStatus.connected ? '在线' : '离线'}`
            : '未登录',
        ),
      );
      const cUrl = el('input') as HTMLInputElement;
      cUrl.type = 'text';
      cUrl.value = this.state.cloudConfig?.serverUrl || 'http://127.0.0.1:3900';
      cUrl.placeholder = '云端地址 http://IP:3900';
      const cRow = el('div', 'row');
      const cUser = el('input') as HTMLInputElement;
      cUser.type = 'text';
      cUser.value = this.state.cloudConfig?.username || '';
      cUser.placeholder = '员工账号';
      const cPwd = el('input') as HTMLInputElement;
      cPwd.type = 'password';
      cPwd.placeholder = '密码';
      cRow.append(cUser, cPwd);
      const cBtns = el('div', 'row');
      const cLoginBtn = el('button', 'btn btn-primary', '登录并同步');
      cLoginBtn.addEventListener('click', async () => {
        const res = await this.callbacks.onCloudLogin!(
          cUrl.value.trim(),
          cUser.value.trim(),
          cPwd.value,
        );
        if (res?.ok) {
          if (res.status) this.cloudStatus = res.status;
          if (res.state) this.state = res.state;
          this.showToast(`云端登录成功 (${res.status?.user?.displayName || ''})`);
          this.renderPage();
        } else {
          this.showToast(res?.error || '登录失败', true);
        }
      });
      cBtns.appendChild(cLoginBtn);
      if (this.cloudStatus?.loggedIn && this.callbacks.onCloudSyncNow && this.callbacks.onCloudLogout) {
        const cSyncBtn = el('button', 'btn btn-success', '拉取');
        cSyncBtn.addEventListener('click', async () => {
          const res = await this.callbacks.onCloudSyncNow!();
          if (res?.ok && res.state) {
            this.state = res.state;
            this.showToast('已同步最新云端配置');
            this.renderPage();
          } else {
            this.showToast(res?.error || '同步失败', true);
          }
        });
        const cOutBtn = el('button', 'btn btn-danger', '退出');
        cOutBtn.addEventListener('click', async () => {
          const res = await this.callbacks.onCloudLogout!();
          if (res?.status) this.cloudStatus = res.status;
          this.renderPage();
        });
        cBtns.append(cSyncBtn, cOutBtn);
      }
      const cVerRow = el('div', 'row');
      cVerRow.style.justifyContent = 'space-between';
      cVerRow.style.alignItems = 'center';
      cVerRow.style.flexWrap = 'wrap';
      cVerRow.style.gap = '6px';
      const cVerLabel = el(
        'span',
        'muted',
        `当前插件 ${APP_VERSION_TAG} · ${
          this.extensionUpdate?.updateAvailable
            ? `发现新版 v${this.extensionUpdate.appVersion}`
            : this.extensionUpdate
              ? '已是最新'
              : '未检查更新'
        }`,
      );
      const cVerActions = el('div', 'row');
      cVerActions.style.gap = '6px';
      if (this.callbacks.onCheckUpdate) {
        const checkBtn = el('button', 'btn', '检查更新') as HTMLButtonElement;
        checkBtn.addEventListener('click', async () => {
          checkBtn.disabled = true;
          checkBtn.textContent = '检查中...';
          try {
            const res = await this.callbacks.onCheckUpdate!();
            if (res?.info) {
              this.showUpdateAvailable(res.info);
              this.showToast(
                res.info.updateAvailable
                  ? `发现新版插件 v${res.info.appVersion}，可点击下载更新包`
                  : '当前插件已是最新版本',
              );
            } else {
              this.showToast(
                this.cloudStatus?.loggedIn ? '暂未获取到版本信息，请稍后再试' : '请先登录云端账号后再检查更新',
                true,
              );
            }
          } finally {
            checkBtn.disabled = false;
            checkBtn.textContent = '检查更新';
          }
        });
        cVerActions.appendChild(checkBtn);
      }
      if (this.extensionUpdate?.updateAvailable && this.callbacks.onDownloadUpdate) {
        const dlBtn = el('button', 'btn btn-primary', '下载更新包') as HTMLButtonElement;
        dlBtn.addEventListener('click', async () => {
          dlBtn.disabled = true;
          dlBtn.textContent = '下载中...';
          const res = await this.callbacks.onDownloadUpdate!();
          if (res?.ok) {
            dlBtn.textContent = '已开始下载';
            this.showToast('请解压覆盖当前插件目录，并在扩展页点击“重新加载”');
          } else {
            dlBtn.disabled = false;
            dlBtn.textContent = '下载更新包';
            this.showToast(res?.error || '下载更新包失败', true);
          }
        });
        cVerActions.appendChild(dlBtn);
      }
      cVerRow.append(cVerLabel, cVerActions);
      cloudCard.append(cHead, cUrl, cRow, cBtns, cVerRow);
      this.bodyEl.appendChild(cloudCard);
    }

    const aiCard = el('div', 'card');
    aiCard.appendChild(el('div', 'section-title', '多平台 AI 独立配置（OpenCode Go / DeepSeek / 硅基流动）'));

    const profChips = el('div', 'chip-row');
    for (const p of this.state.llmProfiles || []) {
      const b = el(
        'button',
        `chip ${this.state.activeLlmProfileId === p.id ? 'active' : ''}`,
        `${p.label}${p.apiKey.trim() ? '✓' : ''}`,
      );
      b.addEventListener('click', () => {
        const synced = (this.state.llmProfiles || []).map((item) =>
          item.id === this.state.activeLlmProfileId
            ? extractProfileFromConfig(this.state.llmConfig, item)
            : item,
        );
        const target = synced.find((item) => item.id === p.id);
        if (!target) return;
        this.state = {
          ...this.state,
          llmProfiles: synced,
          activeLlmProfileId: target.id,
          llmConfig: applyLlmProfileToConfig(target, this.state.llmConfig),
        };
        this.renderPage();
      });
      profChips.appendChild(b);
    }

    const baseUrlIn = el('input') as HTMLInputElement;
    baseUrlIn.type = 'text';
    baseUrlIn.value = llm.baseUrl;
    const modelIn = el('input') as HTMLInputElement;
    modelIn.type = 'text';
    modelIn.value = llm.model;

    const modelChips = el('div', 'chip-row');
    const presetMeta = LLM_PRESETS[llm.preset] || LLM_PRESETS['opencode-go'];
    for (const m of presetMeta.recommendedModels) {
      const b = el('button', `chip ${llm.model === m ? 'active' : ''}`, m);
      b.addEventListener('click', () => {
        modelIn.value = m;
      });
      modelChips.appendChild(b);
    }

    const keyIn = el('input') as HTMLInputElement;
    keyIn.type = 'password';
    keyIn.value = llm.apiKey;
    keyIn.placeholder = 'API Key';
    const uaIn = el('input') as HTMLInputElement;
    uaIn.type = 'text';
    uaIn.value = llm.userAgent;

    const sessRow = el('div', 'row');
    const sessIn = el('input') as HTMLInputElement;
    sessIn.type = 'text';
    sessIn.value = llm.sessionId;
    const regenBtn = el('button', 'btn', '换UUID');
    regenBtn.style.flexShrink = '0';
    regenBtn.addEventListener('click', () => {
      sessIn.value = generateSessionId();
    });
    sessRow.append(sessIn, regenBtn);

    const flagsRow = el('div', 'row');
    flagsRow.style.flexWrap = 'wrap';
    const thinkCb = document.createElement('input');
    thinkCb.type = 'checkbox';
    thinkCb.checked = Boolean(llm.thinkingEnabled);
    const thinkLbl = el('label', 'check-label');
    thinkLbl.append(thinkCb, document.createTextNode('开启深度思考'));

    const streamCb = document.createElement('input');
    streamCb.type = 'checkbox';
    streamCb.checked = llm.enableStream !== false;
    const streamLbl = el('label', 'check-label');
    streamLbl.append(streamCb, document.createTextNode('SSE流式测速'));

    const prefillCb = document.createElement('input');
    prefillCb.type = 'checkbox';
    prefillCb.checked = Boolean(llm.autoPrefillAiReply);
    const prefillLbl = el('label', 'check-label');
    prefillLbl.append(prefillCb, document.createTextNode('自动预填'));
    flagsRow.append(thinkLbl, streamLbl, prefillLbl);

    const tokRow = el('div', 'row');
    const maxTokIn = el('input') as HTMLInputElement;
    maxTokIn.type = 'number';
    maxTokIn.min = '128';
    maxTokIn.max = '8192';
    maxTokIn.value = String(llm.maxTokens ?? 512);
    maxTokIn.style.width = '72px';
    const ctxIn = el('input') as HTMLInputElement;
    ctxIn.type = 'number';
    ctxIn.min = '0';
    ctxIn.max = '12';
    ctxIn.value = String(llm.contextWindowSize ?? 5);
    ctxIn.style.width = '56px';
    tokRow.append(el('span', 'muted', 'MaxTok'), maxTokIn, el('span', 'muted', '上下文'), ctxIn);

    // Style presets & variable toggles
    const styleRow = el('div', 'chip-row');
    for (const sp of PROMPT_STYLE_PRESETS) {
      const sb = el('button', 'chip', sp.label);
      sb.addEventListener('click', async () => {
        this.state = {
          ...this.state,
          llmConfig: {
            ...this.state.llmConfig,
            systemPrompt: sp.systemPrompt,
            warmupSystemPrompt: sp.warmupSystemPrompt,
            maxReplyChars: sp.maxReplyChars,
            temperature: sp.temperature,
          },
        };
        await this.callbacks.onSaveState(this.state);
        this.showToast(`已套用「${sp.label}」提示词预设`);
      });
      styleRow.appendChild(sb);
    }

    const varRow = el('div', 'chip-row');
    for (const v of PROMPT_VARIABLES) {
      const vl = el('label', 'chip');
      const vcb = document.createElement('input');
      vcb.type = 'checkbox';
      vcb.checked = (llm.promptVariables || []).includes(v.key);
      vcb.addEventListener('change', () => {
        const set = new Set<PromptVariableKey>(this.state.llmConfig.promptVariables || []);
        if (vcb.checked) set.add(v.key);
        else set.delete(v.key);
        this.state = {
          ...this.state,
          llmConfig: { ...this.state.llmConfig, promptVariables: [...set] },
        };
      });
      vl.append(vcb, document.createTextNode(` ${v.label}`));
      varRow.appendChild(vl);
    }

    const buildNextLlm = () => ({
      ...this.state.llmConfig,
      baseUrl: baseUrlIn.value.trim(),
      model: modelIn.value.trim(),
      apiKey: keyIn.value.trim(),
      userAgent: uaIn.value.trim(),
      sessionId: sessIn.value.trim(),
      thinkingEnabled: thinkCb.checked,
      enableStream: streamCb.checked,
      autoPrefillAiReply: prefillCb.checked,
      maxTokens: Math.max(128, Number(maxTokIn.value) || 512),
      contextWindowSize: Math.max(0, Math.min(12, Number(ctxIn.value) || 0)),
    });

    const btnRow = el('div', 'row');
    const saveBtn = el('button', 'btn btn-primary', '保存配置');
    saveBtn.addEventListener('click', async () => {
      const nextLlm = buildNextLlm();
      const nextProfiles = (this.state.llmProfiles || []).map((p) =>
        p.id === this.state.activeLlmProfileId ? extractProfileFromConfig(nextLlm, p) : p,
      );
      this.state = {
        ...this.state,
        serverUrl: srvIn.value.trim() || 'http://127.0.0.1:3880',
        llmProfiles: nextProfiles,
        llmConfig: nextLlm,
      };
      await this.callbacks.onSaveState(this.state);
      this.showToast('配置已保存并更新 DNR 规则');
    });
    const testBtn = el('button', 'btn btn-success', '测试连接');
    testBtn.addEventListener('click', async () => {
      this.testDiagText = '测试连接并测速中...';
      this.renderPage();
      const res = await this.callbacks.onLlmTest(buildNextLlm());
      this.testDiagText = JSON.stringify(
        {
          ok: res.ok,
          status: res.status,
          ttftMs: res.ttftMs,
          tokensPerSec: res.tokensPerSec,
          completionTokens: res.completionTokens,
          rawReply: res.rawReply,
          error: res.error,
          reasoningPreview: res.reasoningPreview,
        },
        null,
        2,
      );
      this.renderPage();
    });
    const authBtn = el('button', 'btn', '侧栏授权域名');
    authBtn.addEventListener('click', () => void this.callbacks.onOpenSidePanel());
    btnRow.append(saveBtn, testBtn, authBtn);

    aiCard.append(
      profChips,
      el('div', 'muted', 'Base URL'),
      baseUrlIn,
      el('div', 'muted', '模型'),
      modelIn,
      modelChips,
      el('div', 'muted', 'API Key'),
      keyIn,
      el('div', 'muted', 'User-Agent'),
      uaIn,
      el('div', 'muted', 'x-opencode-session'),
      sessRow,
      flagsRow,
      tokRow,
      el('div', 'muted', '快捷风格与变量'),
      styleRow,
      varRow,
      btnRow,
    );
    if (this.testDiagText) aiCard.appendChild(el('pre', 'diag', this.testDiagText));
    this.bodyEl.appendChild(aiCard);

    // Compact Block Rules Card
    const fc = this.state.filterConfig;
    const blkCard = el('div', 'card');
    blkCard.appendChild(el('div', 'section-title', '管理员屏蔽词与字词门限'));
    const blkInputRow = el('div', 'row');
    const blkIn = el('input') as HTMLInputElement;
    blkIn.type = 'text';
    blkIn.placeholder = '输入屏蔽词(如 扣1)';
    const blkMode = document.createElement('select');
    blkMode.style.width = '88px';
    for (const [m, l] of [
      ['core', '中心词'],
      ['exact', '精准'],
      ['broad', '广泛'],
    ] as Array<[BlockMatchMode, string]>) {
      const opt = document.createElement('option');
      opt.value = m;
      opt.textContent = l;
      blkMode.appendChild(opt);
    }
    const blkAddBtn = el('button', 'btn btn-primary', '+');
    blkAddBtn.addEventListener('click', async () => {
      if (!blkIn.value.trim()) return;
      this.state = {
        ...this.state,
        filterConfig: {
          ...fc,
          blockRules: [
            {
              id: generateId('blk'),
              pattern: blkIn.value.trim(),
              mode: blkMode.value as BlockMatchMode,
              enabled: true,
            },
            ...(fc.blockRules || []),
          ],
        },
      };
      await this.callbacks.onSaveState(this.state);
      this.renderPage();
    });
    blkInputRow.append(blkIn, blkMode, blkAddBtn);
    const blkChips = el('div', 'chip-row');
    for (const r of fc.blockRules || []) {
      const rb = el('button', 'chip', `${r.pattern}(${r.mode}) ×`);
      rb.addEventListener('click', async () => {
        this.state = {
          ...this.state,
          filterConfig: {
            ...fc,
            blockRules: (fc.blockRules || []).filter((x) => x.id !== r.id),
          },
        };
        await this.callbacks.onSaveState(this.state);
        this.renderPage();
      });
      blkChips.appendChild(rb);
    }
    blkCard.append(blkInputRow, blkChips);
    this.bodyEl.appendChild(blkCard);

    // Compact Stream Keepalive Card
    const ka = this.state.streamKeepaliveConfig;
    const kaSummary = summarizePauseSamples(this.state.streamPauseSamples || []);
    const kaCard = el('div', 'card');
    kaCard.appendChild(el('div', 'section-title', '直播防断流保活与暂停断流测算'));
    const kaInfo = el(
      'div',
      'muted',
      `测算样本 ${kaSummary.sampleCount} · 最短 ${kaSummary.minTimeoutSec ? `${kaSummary.minTimeoutSec}s` : '-'} · 建议每 ${kaSummary.recommendedPulseMinutes} 分保活`,
    );
    const kaIntervals = el('div', 'chip-row');
    for (const min of [2, 3, 4, 5, 8]) {
      const mb = el('button', `chip ${ka.pulseIntervalMinutes === min ? 'active' : ''}`, `每${min}分`);
      mb.addEventListener('click', async () => {
        this.state = {
          ...this.state,
          streamKeepaliveConfig: { ...ka, pulseIntervalMinutes: min },
        };
        await this.callbacks.onSaveState(this.state);
        this.renderPage();
      });
      kaIntervals.appendChild(mb);
    }
    const kaActRow = el('div', 'row');
    const measureCb = document.createElement('input');
    measureCb.type = 'checkbox';
    measureCb.checked = ka.measureOnlyMode;
    measureCb.addEventListener('change', async () => {
      this.state = {
        ...this.state,
        streamKeepaliveConfig: { ...ka, measureOnlyMode: measureCb.checked },
      };
      await this.callbacks.onSaveState(this.state);
    });
    const measureLbl = el('label', 'check-label');
    measureLbl.append(measureCb, document.createTextNode('仅测算时长'));
    const pulseNowBtn = el('button', 'btn', '立即保活');
    pulseNowBtn.addEventListener('click', () => void this.callbacks.onKeepaliveCmd('pulse_now'));
    const recNowBtn = el('button', 'btn', '点恢复');
    recNowBtn.addEventListener('click', () => void this.callbacks.onKeepaliveCmd('recover_now'));
    kaActRow.append(measureLbl, pulseNowBtn, recNowBtn);
    kaCard.append(kaInfo, kaIntervals, kaActRow);
    this.bodyEl.appendChild(kaCard);
  }
}
