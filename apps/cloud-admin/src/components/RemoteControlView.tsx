import React, { useEffect, useRef, useState } from 'react';
import {
  ALL_BUNDLE_SECTION_KEYS,
  APP_SEMVER,
  applyLlmProfileToConfig,
  applyStoreToState,
  BUILTIN_STORE_PRESETS,
  CONFIG_BUNDLE_SECTIONS,
  copyStoreLibraryBetweenStores,
  createStoreProfile,
  DEFAULT_KPI_TARGETS,
  DEFAULT_SYSTEM_PROMPT,
  DEFAULT_WARMUP_SYSTEM_PROMPT,
  estimateStorePromptTokens,
  extractProfileFromConfig,
  extractProvidersPayload,
  generateId,
  LLM_PRESETS,
  normalizeForbiddenPhrases,
  STORE_LIBRARY_SECTIONS,
  type AssistantStateBundle,
  type AutoDraftMode,
  type CloudOnlineOperator,
  type CloudUserPublic,
  type ConfigBundleImportMode,
  type ConfigBundleSectionKey,
  type KpiTargetsConfig,
  type LlmBenchmarkMode,
  type LlmBenchmarkResponse,
  type PromptVariableKey,
  type StoreLibrarySectionKey,
  type StoreProfile,
  type WorkspaceRoleMode,
  PROMPT_VARIABLES,
} from '@douyin-assistant/shared';
import { CopyCheck, RotateCcw, Sparkles, Store } from 'lucide-react';
import { cloudAdminApi } from '../api';
import { AiMemoryEditor } from './AiMemoryEditor';
import { ConfirmActionModal, type ConfirmActionRequest } from './ConfirmActionModal';
import { ForbiddenPhrasesEditor } from './ForbiddenPhrasesEditor';
import { KnowledgeLibraryEditor, type LibrarySubTab } from './KnowledgeLibraryEditor';

export type RemoteConfigSection = 'knowledge' | 'stores' | 'ai_config' | 'remote_dispatch';

const STORE_SCOPED_DISPATCH_SECTIONS: ReadonlySet<ConfigBundleSectionKey> = new Set([
  'liveAutomation',
  'faqs',
  'products',
  'warmups',
  'scripts',
  'reminders',
  'knowledgeDocs',
  'filterConfig',
  'idleWarmupConfig',
  'streamKeepaliveConfig',
  'llmPrompts',
]);

interface RemoteControlViewProps {
  section: RemoteConfigSection;
  users: CloudUserPublic[];
  onlineOperators?: CloudOnlineOperator[];
  initialLibrarySubTab?: LibrarySubTab;
  initialLibrarySubTabNonce?: number;
  focusUserId?: string;
  onClearFocusUser: () => void;
  onStoresUpdated?: (stores: StoreProfile[]) => void;
  onOpenDailyDigest?: () => void;
  onNotify: (msg: string, err?: boolean) => void;
}

export function RemoteControlView({
  section,
  users,
  onlineOperators = [],
  initialLibrarySubTab,
  initialLibrarySubTabNonce,
  focusUserId,
  onClearFocusUser,
  onStoresUpdated,
  onOpenDailyDigest,
  onNotify,
}: RemoteControlViewProps) {
  const [subTab, setSubTab] = useState<'global' | 'per_user' | 'bundle'>('global');
  const [configVersion, setConfigVersion] = useState(1);
  const [state, setState] = useState<AssistantStateBundle | null>(null);
  const [kpiTargets, setKpiTargets] = useState<KpiTargetsConfig>(DEFAULT_KPI_TARGETS);
  const [noticeText, setNoticeText] = useState('');
  const [pushMode, setPushMode] = useState<ConfigBundleImportMode>('merge');
  const [deletionSyncHint, setDeletionSyncHint] = useState(false);
  const [confirmModal, setConfirmModal] = useState<ConfirmActionRequest | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [pushSections, setPushSections] = useState<ConfigBundleSectionKey[]>(
    ALL_BUNDLE_SECTION_KEYS,
  );
  const [targetUserIds, setTargetUserIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [autoSaving, setAutoSaving] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const latestStateRef = useRef<AssistantStateBundle | null>(null);
  const saveQueueRef = useRef<Promise<boolean>>(Promise.resolve(true));
  const [benchmarkMode, setBenchmarkMode] = useState<LlmBenchmarkMode>('primary');
  const [benchmarkRuns, setBenchmarkRuns] = useState(3);
  const [benchmarking, setBenchmarking] = useState(false);
  const [benchmarkResult, setBenchmarkResult] = useState<LlmBenchmarkResponse | null>(null);

  // Multi-store form state
  const [newStoreName, setNewStoreName] = useState('');
  const [newStoreRoomIds, setNewStoreRoomIds] = useState('');
  const [newStoreTitleKeywords, setNewStoreTitleKeywords] = useState('');
  const [copySourceStoreId, setCopySourceStoreId] = useState('');
  const [copyTargetStoreId, setCopyTargetStoreId] = useState('');
  const [copySections, setCopySections] = useState<StoreLibrarySectionKey[]>(
    STORE_LIBRARY_SECTIONS.map((item) => item.key),
  );
  const [copyMode, setCopyMode] = useState<'append' | 'replace'>('append');

  // Per-user remote override state
  const [selectedUserId, setSelectedUserId] = useState(focusUserId || '');
  const [overrideRole, setOverrideRole] = useState<WorkspaceRoleMode | ''>('');
  const [overrideStoreId, setOverrideStoreId] = useState('');
  const [overrideSysPrompt, setOverrideSysPrompt] = useState('');
  const [overrideWarmupPrompt, setOverrideWarmupPrompt] = useState('');
  const [overrideModel, setOverrideModel] = useState('');
  const [overrideBaseUrl, setOverrideBaseUrl] = useState('');
  const [overrideApiKey, setOverrideApiKey] = useState('');
  const [overrideThinking, setOverrideThinking] = useState<boolean | 'inherit'>('inherit');

  // Bundle import/export
  const [importText, setImportText] = useState('');
  const [importMode, setImportMode] = useState<ConfigBundleImportMode>('merge');
  const [importPushNow, setImportPushNow] = useState(true);

  const loadConfig = async () => {
    const res = await cloudAdminApi.getTeamConfig();
    if (res.ok && res.state) {
      latestStateRef.current = res.state;
      setState(res.state);
      setKpiTargets(res.kpiTargets || DEFAULT_KPI_TARGETS);
      setConfigVersion(res.configVersion);
    }
  };

  useEffect(() => {
    latestStateRef.current = state;
  }, [state]);

  useEffect(() => {
    void loadConfig();
  }, []);

  useEffect(() => {
    if (focusUserId) {
      setSelectedUserId(focusUserId);
      setSubTab('per_user');
    }
  }, [focusUserId]);

  useEffect(() => {
    if (!selectedUserId) return;
    void (async () => {
      const res = await cloudAdminApi.getUserOverride(selectedUserId);
      if (res.ok) {
        const ov = res.override;
        setOverrideRole(ov?.forceRoleMode || '');
        setOverrideStoreId(ov?.assignedStoreId || '');
        const p = ov?.bundlePatch?.data?.llmPrompts;
        const prov = ov?.bundlePatch?.data?.llmProviders?.llmConfig;
        setOverrideSysPrompt(p?.systemPrompt || '');
        setOverrideWarmupPrompt(p?.warmupSystemPrompt || '');
        setOverrideBaseUrl(prov?.baseUrl || '');
        setOverrideModel(prov?.model || '');
        setOverrideApiKey(prov?.apiKey || '');
        setOverrideThinking(
          typeof prov?.thinkingEnabled === 'boolean' ? prov.thinkingEnabled : 'inherit',
        );
      }
    })();
  }, [selectedUserId]);

  if (!state) {
    return <div className="card muted">正在加载云端团队配置...</div>;
  }

  const llm = state.llmConfig;
  const presetMeta = LLM_PRESETS[llm.preset] || LLM_PRESETS['opencode-go'];
  const activeStore = state.stores.find((s) => s.id === state.activeStoreId);
  const activeStoreName = activeStore?.name || '默认店铺';

  const updateLlm = (patch: Partial<typeof llm>, sharedProfileUpdate = false) => {
    const nextLlm = { ...llm, ...patch };
    const nextProfiles = (state.llmProfiles || []).map((p) =>
      p.id === state.activeLlmProfileId ? extractProfileFromConfig(nextLlm, p) : p,
    );
    const nextStores = (state.stores || []).map((s) => {
      if (s.id === state.activeStoreId) {
        return {
          ...s,
          llmOverride: {
            ...s.llmOverride,
            activeLlmProfileId: state.activeLlmProfileId,
            systemPrompt: nextLlm.systemPrompt,
            warmupSystemPrompt: nextLlm.warmupSystemPrompt,
            userPromptTemplate: nextLlm.userPromptTemplate,
            warmupUserPromptTemplate: nextLlm.warmupUserPromptTemplate,
            promptVariables: [...(nextLlm.promptVariables || [])],
            forbiddenPhrases: normalizeForbiddenPhrases(nextLlm.forbiddenPhrases),
            maxReplyChars: nextLlm.maxReplyChars,
            temperature: nextLlm.temperature,
            autoDraftMode: nextLlm.autoDraftMode,
            autoDraftUnmatched: nextLlm.autoDraftUnmatched,
            autoPrefillAiReply: nextLlm.autoPrefillAiReply,
            autoSendAiReply: Boolean(nextLlm.autoSendAiReply),
            autoSendGuardMode: nextLlm.autoSendGuardMode ?? 'faq_and_safe',
            contextWindowSize: nextLlm.contextWindowSize,
            autoDraftCooldownMs: nextLlm.autoDraftCooldownMs,
          },
        };
      }
      return sharedProfileUpdate
        ? {
            ...s,
            llmOverride: {
              ...s.llmOverride,
              activeLlmProfileId: state.activeLlmProfileId,
            },
          }
        : s;
    });
    setState({ ...state, llmConfig: nextLlm, llmProfiles: nextProfiles, stores: nextStores });
  };

  const switchProfile = (targetId: string) => {
    const synced = (state.llmProfiles || []).map((p) =>
      p.id === state.activeLlmProfileId ? extractProfileFromConfig(llm, p) : p,
    );
    const target = synced.find((p) => p.id === targetId);
    if (!target) return;
    const nextLlm = applyLlmProfileToConfig(target, llm);
    if (llm.fallbackProfileId === target.id) {
      nextLlm.fallbackEnabled = false;
      nextLlm.fallbackProfileId = '';
    }
    const nextStores = (state.stores || []).map((s) => ({
      ...s,
      llmOverride: {
        ...s.llmOverride,
        activeLlmProfileId: target.id,
      },
    }));
    setState({
      ...state,
      llmProfiles: synced,
      activeLlmProfileId: target.id,
      llmConfig: nextLlm,
      stores: nextStores,
    });
  };

  const switchAiStore = (targetStoreId: string) => {
    if (!targetStoreId || targetStoreId === state.activeStoreId) return;
    const currentChannelProfileId = state.activeLlmProfileId;
    const syncedProfiles = (state.llmProfiles || []).map((p) =>
      p.id === currentChannelProfileId ? extractProfileFromConfig(llm, p) : p,
    );
    const syncedState: AssistantStateBundle = {
      ...state,
      llmProfiles: syncedProfiles,
      stores: state.stores.map((s) => ({
        ...s,
        llmOverride: {
          ...s.llmOverride,
          activeLlmProfileId: currentChannelProfileId,
        },
      })),
    };
    const nextState = applyStoreToState(syncedState, targetStoreId);
    setState(nextState);
    const targetName = nextState.stores.find((s) => s.id === targetStoreId)?.name || '目标店铺';
    onNotify(`已切换至「${targetName}」独立提示词与红线设置（模型通道与 API Key 全店共用）`);
  };

  const resolveBuiltinPromptPresetForActiveStore = () => {
    const matched = BUILTIN_STORE_PRESETS.find((p) =>
      activeStoreName.includes(p.storeName.replace(/家具旗舰店|严选家居店|旗舰店/g, '')),
    );
    return matched || null;
  };

  const handleApplyStorePromptsOnly = (warmupOnly = false) => {
    const preset = resolveBuiltinPromptPresetForActiveStore();
    const nextSys = preset?.systemPrompt || DEFAULT_SYSTEM_PROMPT;
    const nextWarm = preset?.warmupSystemPrompt || DEFAULT_WARMUP_SYSTEM_PROMPT;
    if (warmupOnly) {
      updateLlm({ warmupSystemPrompt: nextWarm });
      onNotify(`已将「${activeStoreName}」暖场提示词更新为买家视角发问模板，点击右上角保存生效`);
      return;
    }
    updateLlm({ systemPrompt: nextSys, warmupSystemPrompt: nextWarm });
    onNotify(`已为「${activeStoreName}」套用${preset ? '专属' : '标准'}答疑+暖场提示词模板，点击右上角保存生效`);
  };

  const handleSyncForbiddenToAllStores = () => {
    const normalized = normalizeForbiddenPhrases(llm.forbiddenPhrases);
    setState({
      ...state,
      llmConfig: { ...llm, forbiddenPhrases: normalized },
      stores: state.stores.map((s) => ({
        ...s,
        llmOverride: {
          ...s.llmOverride,
          forbiddenPhrases: [...normalized],
        },
      })),
    });
    onNotify(`已将当前 ${normalized.length} 条禁用词红线同步到全部 ${state.stores.length} 个店铺，记得点击右上角保存并下发`);
  };

  const runModelBenchmark = async () => {
    setBenchmarking(true);
    try {
      const res = await cloudAdminApi.benchmarkModels(benchmarkMode, benchmarkRuns);
      if (res.ok && res.benchmark) {
        setBenchmarkResult(res.benchmark);
        onNotify('模型通道测速完成，已更新首字延迟与平均输出耗时');
      } else {
        onNotify(res.error || '模型通道测速失败', true);
      }
    } finally {
      setBenchmarking(false);
    }
  };

  const handleCommitState = async (
    nextState: AssistantStateBundle,
    options: {
      pushImmediately?: boolean;
      successMessage?: string;
      pushModeOverride?: ConfigBundleImportMode;
      pushSectionsOverride?: ConfigBundleSectionKey[];
      targetStoreId?: string;
      isDeletion?: boolean;
    } = {},
  ): Promise<boolean> => {
    latestStateRef.current = nextState;
    setState(nextState);
    setAutoSaving(true);
    const pushNow = Boolean(options.pushImmediately);
    const effectivePushMode = options.pushModeOverride || pushMode;
    const effectivePushSections =
      options.pushSectionsOverride && options.pushSectionsOverride.length > 0
        ? options.pushSectionsOverride
        : section === 'remote_dispatch'
          ? pushSections.length
            ? pushSections
            : ALL_BUNDLE_SECTION_KEYS
          : ALL_BUNDLE_SECTION_KEYS;

    const runSave = async (): Promise<boolean> => {
      try {
        const isDispatchSection = section === 'remote_dispatch';
        const res = await cloudAdminApi.saveTeamConfig({
          state: nextState,
          kpiTargets,
          notice: isDispatchSection ? noticeText.trim() || undefined : undefined,
          pushImmediately: pushNow,
          pushSections: effectivePushSections,
          pushMode: effectivePushMode,
          targetUserIds:
            isDispatchSection && targetUserIds.length ? targetUserIds : undefined,
          targetStoreId: options.targetStoreId,
        });
        if (res.ok) {
          setConfigVersion(res.configVersion);
          setLastSavedAt(Date.now());
          onStoresUpdated?.(res.state.stores || []);
          if (latestStateRef.current === nextState) {
            latestStateRef.current = res.state;
            setState(res.state);
          }
          if (options.isDeletion && effectivePushMode === 'merge') {
            setDeletionSyncHint(true);
          } else if (pushNow && effectivePushMode === 'overwrite') {
            setDeletionSyncHint(false);
          }
          if (options.successMessage) {
            const deletionTip =
              options.isDeletion && effectivePushMode === 'merge' && !pushNow
                ? '；当前为「增量合并」模式，删除不会自动清除员工本地旧条目，请点上方「覆盖校准下发」清理残留'
                : '';
            if (pushNow && res.pushedClients === 0) {
              onNotify(
                `${options.successMessage}（已保存 v${res.configVersion}，但当前在线可接收推送的客户端为 0，员工登录/刷新插件后将自动同步）`,
                true,
              );
            } else {
              onNotify(
                pushNow
                  ? `${options.successMessage}（已保存 v${res.configVersion} 并实时推送至 ${res.pushedClients} 个在线客户端）`
                  : `${options.successMessage}（已自动保存到服务器 v${res.configVersion}${deletionTip}）`,
              );
            }
          }
          return true;
        }
        onNotify(res.error || '自动保存到服务器失败，请点击右上角手动保存', true);
        return false;
      } catch (err) {
        onNotify(
          `自动保存失败：${err instanceof Error ? err.message : String(err)}，请点击右上角重试保存`,
          true,
        );
        return false;
      }
    };

    const queued = saveQueueRef.current.then(runSave, runSave);
    saveQueueRef.current = queued;
    const ok = await queued;
    if (saveQueueRef.current === queued) {
      setAutoSaving(false);
    }
    return ok;
  };

  const executeSaveGlobal = async (
    pushImmediately: boolean,
    modeOverride?: ConfigBundleImportMode,
    sectionsOverride?: ConfigBundleSectionKey[],
  ) => {
    setSaving(true);
    const targetState = latestStateRef.current || state;
    if (!targetState) {
      setSaving(false);
      return;
    }
    const effectiveMode = modeOverride || pushMode;
    await handleCommitState(targetState, {
      pushImmediately,
      pushModeOverride: modeOverride,
      pushSectionsOverride: sectionsOverride,
      successMessage: pushImmediately
        ? effectiveMode === 'overwrite'
          ? '已保存团队配置并全量覆盖校准下发（保留员工本机 API 密钥）'
          : '已保存团队配置并增量合并下发'
        : '已保存团队配置',
    });
    setSaving(false);
  };

  const handleSaveGlobal = async (
    pushImmediately: boolean,
    modeOverride?: ConfigBundleImportMode,
    sectionsOverride?: ConfigBundleSectionKey[],
  ) => {
    const effectiveMode = modeOverride || pushMode;
    if (pushImmediately && effectiveMode === 'overwrite') {
      const effectiveSecs =
        sectionsOverride && sectionsOverride.length > 0
          ? sectionsOverride
          : section === 'remote_dispatch' && pushSections.length
            ? pushSections
            : ALL_BUNDLE_SECTION_KEYS;
      const secLabels = CONFIG_BUNDLE_SECTIONS.filter((s) => effectiveSecs.includes(s.key)).map(
        (s) => s.label,
      );
      const targetNames =
        section === 'remote_dispatch' && targetUserIds.length > 0
          ? users
              .filter((u) => targetUserIds.includes(u.id))
              .map((u) => u.displayName)
              .join('、')
          : '全部在线员工';
      setConfirmModal({
        title: '确认全量覆盖校准推送给员工？',
        subtitle: '覆盖推送将替换客户端对应模块，彻底清理已删除或串店残留的旧话术（保留员工本机 API 密钥）',
        warning:
          '本次将以「全量覆盖」模式立即下发：目标员工插件内的选中设置与资料库将按云端最新数据校准替换，员工本地独有或已删除残留条目将被清空。',
        details: [
          `影响目标：${targetNames}`,
          `覆盖模块：${secLabels.join('、')}`,
          '若只需补充新话术且保留员工原有条目，请取消并改用「增量合并」下发',
        ],
        ackLabel: '我已确认本次需要覆盖校准目标员工的设置与资料库',
        confirmLabel: '确认覆盖校准并下发',
        cancelLabel: '取消（建议改用增量）',
        onConfirm: async () => {
          setConfirmBusy(true);
          try {
            await executeSaveGlobal(true, modeOverride, sectionsOverride);
          } finally {
            setConfirmBusy(false);
          }
        },
      });
      return;
    }
    await executeSaveGlobal(pushImmediately, modeOverride, sectionsOverride);
  };

  const executeSaveUserOverride = async () => {
    const bundleData: Record<string, unknown> = {};
    const sections: ConfigBundleSectionKey[] = [];

    if (overrideSysPrompt.trim() || overrideWarmupPrompt.trim()) {
      sections.push('llmPrompts');
      bundleData.llmPrompts = {
        ...(overrideSysPrompt.trim() ? { systemPrompt: overrideSysPrompt.trim() } : {}),
        ...(overrideWarmupPrompt.trim()
          ? { warmupSystemPrompt: overrideWarmupPrompt.trim() }
          : {}),
      };
    }

    const hasOverrideApiKey = Boolean(overrideApiKey.trim());
    if (
      overrideBaseUrl.trim() ||
      overrideModel.trim() ||
      hasOverrideApiKey ||
      overrideThinking !== 'inherit'
    ) {
      sections.push('llmProviders');
      const patchedProfiles = state.llmProfiles.map((p) =>
        p.id === state.activeLlmProfileId
          ? {
              ...p,
              ...(overrideBaseUrl.trim() ? { baseUrl: overrideBaseUrl.trim() } : {}),
              ...(overrideModel.trim() ? { model: overrideModel.trim() } : {}),
              ...(hasOverrideApiKey ? { apiKey: overrideApiKey.trim() } : {}),
              ...(overrideThinking !== 'inherit' ? { thinkingEnabled: overrideThinking } : {}),
            }
          : p,
      );
      bundleData.llmProviders = {
        ...extractProvidersPayload(
          { ...state, llmProfiles: patchedProfiles },
          hasOverrideApiKey,
        ),
        llmConfig: {
          ...(overrideBaseUrl.trim() ? { baseUrl: overrideBaseUrl.trim() } : {}),
          ...(overrideModel.trim() ? { model: overrideModel.trim() } : {}),
          ...(hasOverrideApiKey ? { apiKey: overrideApiKey.trim() } : {}),
          ...(overrideThinking !== 'inherit' ? { thinkingEnabled: overrideThinking } : {}),
        },
      };
    }

    const res = await cloudAdminApi.saveUserOverride(selectedUserId, {
      forceRoleMode: overrideRole || null,
      assignedStoreId: overrideStoreId || null,
      bundlePatch:
        sections.length > 0
          ? {
              bundleFormat: 'jjzl-douyin-assistant-bundle',
              bundleVersion: 1,
              appVersion: APP_SEMVER,
              exportedAt: Date.now(),
              includeApiKeys: hasOverrideApiKey,
              sections,
              data: bundleData,
            }
          : null,
      pushImmediately: true,
      notice: '管理员为你单独远程调整了提示词或模型配置',
    });

    if (res.ok) {
      if (res.pushedClients === 0) {
        onNotify(
          '已保存该员工专属远程配置，但当前在线可接收推送的客户端为 0，员工登录/刷新插件后将自动同步',
          true,
        );
      } else {
        onNotify(`已保存并实时推送专属远程配置（影响在线客户端：${res.pushedClients}）`);
      }
    } else {
      onNotify(res.error || '保存失败', true);
    }
  };

  const handleSaveUserOverride = () => {
    if (!selectedUserId) {
      onNotify('请先选择目标员工', true);
      return;
    }
    const targetUser = users.find((u) => u.id === selectedUserId);
    const changedItems: string[] = [];
    if (overrideRole) changedItems.push(`强制工作模式：${overrideRole}`);
    if (overrideStoreId) {
      const stName = state.stores.find((s) => s.id === overrideStoreId)?.name || overrideStoreId;
      changedItems.push(`锁定店铺：${stName}`);
    }
    if (overrideSysPrompt.trim() || overrideWarmupPrompt.trim()) {
      changedItems.push('覆盖独立答疑/暖场提示词');
    }
    if (overrideBaseUrl.trim() || overrideModel.trim() || overrideApiKey.trim() || overrideThinking !== 'inherit') {
      changedItems.push('覆盖独立 AI 接口 / 模型 / 思考开关');
    }
    setConfirmModal({
      title: `确认覆盖推送给「${targetUser?.displayName || '该员工'}」？`,
      subtitle: '单人专属配置会立即推送并覆盖该员工对应参数',
      warning: '提交后会立即覆盖该员工的对应远程设置并同步到其在线插件端。',
      details: changedItems.length > 0 ? changedItems : ['同步当前单人专属配置覆盖项'],
      ackLabel: '我已核对目标员工与覆盖项，确认立即下发',
      confirmLabel: '确认覆盖并推送',
      onConfirm: async () => {
        setConfirmBusy(true);
        try {
          await executeSaveUserOverride();
        } finally {
          setConfirmBusy(false);
        }
      },
    });
  };

  const executeCopyStoreLibrary = () => {
    const targetStoreId = copyTargetStoreId || state.activeStoreId;
    const result = copyStoreLibraryBetweenStores(state, {
      sourceStoreId: copySourceStoreId,
      targetStoreId,
      sections: copySections,
      mode: copyMode,
    });
    const copiedTotal = Object.values(result.copied).reduce((sum, count) => sum + count, 0);
    const skippedTotal = Object.values(result.skipped).reduce((sum, count) => sum + count, 0);
    if (copiedTotal === 0 && skippedTotal === 0) {
      onNotify('没有可复制的内容');
      return;
    }
    setState(result.nextState);
    const sourceName = state.stores.find((store) => store.id === copySourceStoreId)?.name || '来源店';
    const targetName = state.stores.find((store) => store.id === targetStoreId)?.name || '目标店';
    onNotify(
      `已从「${sourceName}」复制 ${copiedTotal} 条到「${targetName}」${
        skippedTotal > 0 ? `，跳过 ${skippedTotal} 条重复内容` : ''
      }。请点击右上角保存并下发`,
    );
  };

  const handleCopyStoreLibrary = () => {
    const targetStoreId = copyTargetStoreId || state.activeStoreId;
    if (!copySourceStoreId) {
      onNotify('请先选择来源店铺', true);
      return;
    }
    if (copySourceStoreId === targetStoreId) {
      onNotify('来源店铺和目标店铺不能相同', true);
      return;
    }
    if (copySections.length === 0) {
      onNotify('请至少选择一个要复制的模块', true);
      return;
    }
    if (copyMode === 'replace') {
      const sourceName = state.stores.find((store) => store.id === copySourceStoreId)?.name || '来源店';
      const targetName = state.stores.find((store) => store.id === targetStoreId)?.name || '目标店';
      const secLabels = STORE_LIBRARY_SECTIONS.filter((s) => copySections.includes(s.key)).map(
        (s) => s.label,
      );
      setConfirmModal({
        title: `确认覆盖「${targetName}」的资料库？`,
        subtitle: '当前选择了覆盖目标店铺模式',
        warning: `将用「${sourceName}」的选中模块直接覆盖「${targetName}」原有内容，原有同模块条目会被替换。`,
        details: [`来源店铺：${sourceName}`, `目标店铺：${targetName}`, `覆盖模块：${secLabels.join('、')}`],
        ackLabel: '我已知晓将覆盖目标店铺现有资料库，确认执行',
        confirmLabel: '确认覆盖目标店铺',
        onConfirm: () => executeCopyStoreLibrary(),
      });
      return;
    }
    executeCopyStoreLibrary();
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="between" style={{ flexWrap: 'wrap' }}>
        <div className="row wrap">
          <span className="tag q">团队云端配置 v{configVersion}</span>
          <span className="tag ok">
            当前激活店铺：
            {state.stores.find((store) => store.id === state.activeStoreId)?.name || '默认店铺'}
          </span>
          {section === 'remote_dispatch' && (
            <>
              <button
                className={`btn ${subTab === 'global' ? 'primary' : ''}`}
                onClick={() => {
                  onClearFocusUser();
                  setSubTab('global');
                }}
              >
                全局下发与考核门槛
              </button>
              <button
                className={`btn ${subTab === 'per_user' ? 'primary' : ''}`}
                onClick={() => setSubTab('per_user')}
              >
                按员工单独远程控制
              </button>
              <button
                className={`btn ${subTab === 'bundle' ? 'primary' : ''}`}
                onClick={() => setSubTab('bundle')}
              >
                团队配置包导入 / 导出
              </button>
            </>
          )}
        </div>

        {(section !== 'remote_dispatch' || subTab === 'global') && (
          <div className="row wrap">
            {autoSaving ? (
              <span className="tag amber">正在自动保存...</span>
            ) : lastSavedAt ? (
              <span className="tag ok">✓ 已自动保存到服务器</span>
            ) : null}
            <select
              className="select"
              style={{ width: 215 }}
              title="选择下发给员工客户端时的同步方式（默认增量合并）"
              value={pushMode}
              onChange={(e) => setPushMode(e.target.value as ConfigBundleImportMode)}
            >
              <option value="merge">增量合并 · 保留员工自定义（默认）</option>
              <option value="overwrite">全量覆盖 · 清空客户端差异（需确认）</option>
            </select>
            {pushMode === 'overwrite' && (
              <span className="tag amber" title="全量覆盖下发前会弹出二次确认窗口">
                ⚠️ 覆盖模式
              </span>
            )}
            <button
              className="btn"
              disabled={saving || autoSaving}
              onClick={() => void handleSaveGlobal(false)}
            >
              仅保存团队配置
            </button>
            <button
              className="btn success"
              disabled={saving || autoSaving}
              onClick={() => void handleSaveGlobal(true)}
            >
              {saving ? '处理中...' : '保存并立即远程下发给员工'}
            </button>
            <button
              className="btn amber"
              disabled={saving || autoSaving}
              title="按云端全部配置覆盖校准员工端，彻底清理已删除或串店残留的旧话术（保留员工本机 API 密钥）"
              onClick={() => void handleSaveGlobal(true, 'overwrite', ALL_BUNDLE_SECTION_KEYS)}
            >
              覆盖校准下发（清员工旧残留）
            </button>
          </div>
        )}
      </div>

      {deletionSyncHint && pushMode === 'merge' && (
        <div
          className="card"
          style={{
            borderColor: 'rgba(245, 158, 11, 0.5)',
            background: 'rgba(245, 158, 11, 0.08)',
            padding: '8px 12px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          <span style={{ fontSize: 12.5 }}>
            ⚠️ 提示：你刚刚删除了配置条目，当前下发模式为「增量合并」。删除操作需要执行「覆盖校准下发」才能同步移除员工本地缓存中的已删旧话术。
          </span>
          <div className="row" style={{ gap: 6 }}>
            <button
              type="button"
              className="btn amber"
              disabled={saving || autoSaving}
              onClick={() => void handleSaveGlobal(true, 'overwrite', ALL_BUNDLE_SECTION_KEYS)}
            >
              覆盖校准下发（清员工旧残留）
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => setDeletionSyncHint(false)}
            >
              知道了
            </button>
          </div>
        </div>
      )}

      {section === 'knowledge' && (
        <KnowledgeLibraryEditor
          state={state}
          onChangeState={setState}
          onCommitState={handleCommitState}
          saving={saving || autoSaving}
          initialSubTab={initialLibrarySubTab}
          initialSubTabNonce={initialLibrarySubTabNonce}
          onlineOperators={onlineOperators}
          onOpenDailyDigest={onOpenDailyDigest}
          onNotify={onNotify}
        />
      )}

      {section === 'ai_config' && (
        <>
          <div className="ai-store-switcher-bar">
            <div className="row wrap" style={{ gap: 8 }}>
              <Store size={15} className="tone-blue" />
              <strong>按店铺独立编辑 AI 提示词与红线：</strong>
              <div className="row wrap" style={{ gap: 6 }}>
                {state.stores.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className={`chip ${state.activeStoreId === s.id ? 'active' : ''}`}
                    onClick={() => switchAiStore(s.id)}
                  >
                    {s.name}
                    {state.activeStoreId === s.id ? ' ✓' : ''}
                  </button>
                ))}
              </div>
              {state.stores.length > 3 && (
                <select
                  className="select"
                  style={{ width: 200 }}
                  value={state.activeStoreId}
                  onChange={(e) => switchAiStore(e.target.value)}
                >
                  {state.stores.map((s) => (
                    <option key={s.id} value={s.id}>
                      切换店铺：{s.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <span className="muted">
              左侧大模型通道与 Key 全店共用；右侧答疑 / 暖场提示词、变量与禁用词红线按所选店铺独立保存
            </span>
          </div>

          <div className="grid-2">
            {/* AI Providers & Interface */}
            <div className="card">
              <div className="between" style={{ flexWrap: 'wrap' }}>
                <strong>远程 AI 接口与深度思考控制</strong>
                <span className="tag">全店共用通道</span>
              </div>
              <span className="muted">默认模型通道（主通道）</span>
              <div className="chip-row">
                {(state.llmProfiles || []).map((p) => (
                  <button
                    key={p.id}
                    className={`chip ${state.activeLlmProfileId === p.id ? 'active' : ''}`}
                    onClick={() => switchProfile(p.id)}
                  >
                    {p.label}
                    {p.apiKey.trim() ? ' ✓' : ''}
                  </button>
                ))}
              </div>
              <span className="muted">接口 Base URL</span>
              <input
                className="input"
                value={llm.baseUrl}
                onChange={(e) => updateLlm({ baseUrl: e.target.value })}
              />
              <span className="muted">模型名称</span>
              <input
                className="input"
                value={llm.model}
                onChange={(e) => updateLlm({ model: e.target.value })}
              />
              <div className="chip-row">
                {presetMeta.recommendedModels.map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`chip ${llm.model === m ? 'active' : ''}`}
                    onClick={() => updateLlm({ model: m })}
                  >
                    {m}
                  </button>
                ))}
              </div>
              <span className="muted">API Key（下发后员工打开插件即可直接使用）</span>
              <input
                className="input"
                type="password"
                value={llm.apiKey}
                onChange={(e) => updateLlm({ apiKey: e.target.value })}
                placeholder="输入团队统一的平台 API Key"
              />
              <div className="row wrap">
                <label className="row">
                  <input
                    type="checkbox"
                    checked={Boolean(llm.thinkingEnabled)}
                    onChange={(e) => updateLlm({ thinkingEnabled: e.target.checked })}
                  />
                  开启深度思考
                </label>
                <label className="row">
                  <input
                    type="checkbox"
                    checked={llm.enableStream !== false}
                    onChange={(e) => updateLlm({ enableStream: e.target.checked })}
                  />
                  SSE 流式输出
                </label>
              </div>

              <div className="subbox">
                <strong>兜底通道与失败重试</strong>
                <span className="muted">
                  主通道按设定次数重试仍失败后，自动切换到兜底通道；兜底通道也按相同次数重试。
                </span>
                <span className="muted">兜底模型通道</span>
                <select
                  className="select"
                  value={llm.fallbackEnabled ? llm.fallbackProfileId : ''}
                  onChange={(e) => {
                    const fallbackProfileId = e.target.value;
                    updateLlm({
                      fallbackProfileId,
                      fallbackEnabled: Boolean(fallbackProfileId),
                    });
                  }}
                >
                  <option value="">不启用兜底通道</option>
                  {(state.llmProfiles || [])
                    .filter((p) => p.id !== state.activeLlmProfileId)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label} · {p.model}
                        {p.apiKey.trim() ? '（已配置 Key）' : '（未配置 Key）'}
                      </option>
                    ))}
                </select>
                <div className="grid-2 benchmark-settings">
                  <label className="field-label">
                    <span>失败重试次数（0-5）</span>
                    <input
                      className="input"
                      type="number"
                      min={0}
                      max={5}
                      value={llm.retryCount}
                      onChange={(e) =>
                        updateLlm({
                          retryCount: Math.max(0, Math.min(5, Number(e.target.value) || 0)),
                        })
                      }
                    />
                  </label>
                  <label className="field-label">
                    <span>失败重试间隔（秒）</span>
                    <input
                      className="input"
                      type="number"
                      min={0}
                      max={10}
                      step={0.5}
                      value={Number((llm.retryDelayMs / 1000).toFixed(1))}
                      onChange={(e) =>
                        updateLlm({
                          retryDelayMs: Math.max(
                            0,
                            Math.min(10_000, Math.round((Number(e.target.value) || 0) * 1000)),
                          ),
                        })
                      }
                    />
                  </label>
                </div>
              </div>
            </div>

            {/* Prompts & Variables */}
            <div className="card">
              <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                <div className="row wrap" style={{ gap: 6 }}>
                  <strong>远程提示词模板与变量管理</strong>
                  <span className="tag ok">当前店铺独立：{activeStoreName}</span>
                </div>
                <div className="row wrap" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => handleApplyStorePromptsOnly(false)}
                    title="只替换当前选中店铺的答疑与暖场 System Prompt，不覆盖商品与 FAQ"
                  >
                    <Sparkles size={12} />
                    <span>套用「{activeStoreName}」模板</span>
                  </button>
                  <button
                    type="button"
                    className="btn amber"
                    onClick={() => handleApplyStorePromptsOnly(true)}
                    title="一键把当前店铺的暖场提问提示词升级为买家视角"
                  >
                    <RotateCcw size={12} />
                    <span>更新买家视角暖场模板</span>
                  </button>
                </div>
              </div>

              <span className="muted">管理员 · 答疑 System Prompt（{activeStoreName} 专属）</span>
              <textarea
                className="textarea"
                style={{ minHeight: 108 }}
                value={llm.systemPrompt}
                onChange={(e) => updateLlm({ systemPrompt: e.target.value })}
              />
              <span className="muted">暖场 · 买家视角发问 System Prompt（{activeStoreName} 专属）</span>
              <textarea
                className="textarea"
                style={{ minHeight: 108 }}
                value={llm.warmupSystemPrompt}
                onChange={(e) => updateLlm({ warmupSystemPrompt: e.target.value })}
              />
              <div className="grid-2">
                <label className="field-label">
                  <span>单条回复最大字数（当前店铺）</span>
                  <input
                    className="input"
                    type="number"
                    min={15}
                    max={120}
                    value={llm.maxReplyChars || 45}
                    onChange={(e) =>
                      updateLlm({
                        maxReplyChars: Math.max(15, Math.min(120, Number(e.target.value) || 45)),
                      })
                    }
                  />
                </label>
                <label className="field-label">
                  <span>AI 表达随机度 Temperature（0-1）</span>
                  <input
                    className="input"
                    type="number"
                    min={0}
                    max={1}
                    step={0.1}
                    value={llm.temperature}
                    onChange={(e) =>
                      updateLlm({
                        temperature: Math.max(0, Math.min(1, Number(e.target.value) || 0)),
                      })
                    }
                  />
                </label>
              </div>
              <div className="grid-2">
                <label className="field-label">
                  <span>自动 AI 触发策略（当前店铺）</span>
                  <select
                    className="select"
                    value={llm.autoDraftMode || 'all_questions'}
                    onChange={(e) => {
                      const val = e.target.value as AutoDraftMode;
                      updateLlm({ autoDraftMode: val, autoDraftUnmatched: val !== 'off' });
                    }}
                  >
                    <option value="all_questions">提问 + 上下文追问 + 高意向买家（推荐）</option>
                    <option value="all_buyer">全部有效买家弹幕（不含纯应和/刷屏）</option>
                    <option value="unmatched">仅未命中 FAQ 时自动 AI</option>
                    <option value="off">关闭自动 AI</option>
                  </select>
                </label>
                <label className="field-label">
                  <span>自动 AI 队列防爆间隔（毫秒）</span>
                  <input
                    className="input"
                    type="number"
                    min={400}
                    max={15000}
                    step={100}
                    value={llm.autoDraftCooldownMs ?? 1500}
                    onChange={(e) =>
                      updateLlm({
                        autoDraftCooldownMs: Math.max(
                          400,
                          Math.min(15000, Number(e.target.value) || 1500),
                        ),
                      })
                    }
                  />
                  <span className="muted" style={{ fontSize: 11 }}>
                    多条弹幕同时进入时按优先级排队陆续分析，不再丢弃提问
                  </span>
                </label>
              </div>
              <span className="muted">变量开关：</span>
              <div className="chip-row">
                {PROMPT_VARIABLES.map((v) => {
                  const enabled = (llm.promptVariables || []).includes(v.key);
                  return (
                    <label
                      key={v.key}
                      className={`chip ${enabled ? 'active' : ''}`}
                      style={{ display: 'inline-flex', gap: 4 }}
                    >
                      <input
                        type="checkbox"
                        checked={enabled}
                        onChange={(e) => {
                          const cur = new Set<PromptVariableKey>(llm.promptVariables || []);
                          if (e.target.checked) cur.add(v.key);
                          else cur.delete(v.key);
                          updateLlm({ promptVariables: [...cur] });
                        }}
                      />
                      <span>{v.label}</span>
                    </label>
                  );
                })}
              </div>
              <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="subbox">
                  <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                    <strong>Token 降本与前缀缓存优化（百款链接智能筛查）</strong>
                    <span className="tag ok">
                      默认开启 · 已启用 {state.products.filter((p) => p.enabled).length} 款商品
                    </span>
                  </div>
                  <span className="muted">
                    将固定资料与标准 FAQ 置于不随每条弹幕变化的 System 前缀，并在本地先从上百个链接中精准筛选最相关商品发给 AI，可显著提高平台 KV Cache 缓存命中率并大幅降低输入 Token 消耗。
                  </span>
                  <div className="row wrap" style={{ gap: 14 }}>
                    <label className="row" style={{ gap: 6 }}>
                      <input
                        type="checkbox"
                        checked={llm.promptCacheOptimized !== false}
                        onChange={(e) => updateLlm({ promptCacheOptimized: e.target.checked })}
                      />
                      <span>前缀缓存优化（固定资料/FAQ 置入 System 前缀）</span>
                    </label>
                    <label className="row" style={{ gap: 6 }}>
                      <input
                        type="checkbox"
                        checked={llm.smartProductFilterEnabled !== false}
                        onChange={(e) => updateLlm({ smartProductFilterEnabled: e.target.checked })}
                      />
                      <span>本地智能筛选相关商品（避免每条都发全量链接）</span>
                    </label>
                  </div>
                  <div className="row wrap" style={{ gap: 12, alignItems: 'center' }}>
                    <label className="row" style={{ gap: 8 }}>
                      <span className="muted">单次最多提交给 AI 的商品数（1~20）：</span>
                      <input
                        className="input"
                        type="number"
                        min={1}
                        max={20}
                        style={{ width: 82 }}
                        value={llm.maxProductsInPrompt ?? 5}
                        onChange={(e) =>
                          updateLlm({
                            maxProductsInPrompt: Math.max(
                              1,
                              Math.min(20, Number(e.target.value) || 5),
                            ),
                          })
                        }
                      />
                    </label>
                  </div>
                  {(() => {
                    const est = estimateStorePromptTokens(
                      state.products,
                      state.faqs,
                      state.knowledgeDocs,
                      llm,
                    );
                    return (
                      <div className="row wrap" style={{ gap: 8 }}>
                        <span className="tag q">
                          全量模式 ≈ {est.fullCatalogTokens} tok/次
                        </span>
                        <span className="tag ok">
                          优化后 ≈ {est.smartTotalTokens} tok/次（固定前缀 {est.staticPrefixTokens} + 动态 {est.smartDynamicTokens}）
                        </span>
                        <span className="tag amber">
                          预计缓存占比 {est.estimatedCacheHitPct}% · 单次省 {est.savedPct}%
                        </span>
                      </div>
                    );
                  })()}
                </div>

                <div className="between" style={{ flexWrap: 'wrap', gap: 6 }}>
                  <span className="muted">
                    当前正在配置「<strong>{activeStoreName}</strong>」的 AI 禁用词红线
                  </span>
                  {state.stores.length > 1 && (
                    <button
                      type="button"
                      className="btn"
                      onClick={handleSyncForbiddenToAllStores}
                    >
                      <CopyCheck size={12} />
                      <span>同步当前红线到全部店铺</span>
                    </button>
                  )}
                </div>
                <ForbiddenPhrasesEditor
                  phrases={llm.forbiddenPhrases || []}
                  onChange={(nextPhrases) => updateLlm({ forbiddenPhrases: nextPhrases })}
                  scopeLabel={`当前店铺「${activeStoreName}」（点右上角保存并下发后生效）`}
                />
                <AiMemoryEditor
                  memories={llm.aiMemories || []}
                  onChange={(nextMemories) => updateLlm({ aiMemories: nextMemories })}
                  scopeLabel={`当前店铺「${activeStoreName}」（注入静态前缀）`}
                />
              </div>
            </div>
          </div>

          <div className="card benchmark-card">
            <div className="between benchmark-head">
              <div>
                <strong>模型通道速度测试</strong>
                <div className="muted">
                  使用固定 40-60 字任务实测平均首字延迟、平均完整输出耗时和平均输出速度。测速会按当前已保存的团队配置执行。
                </div>
              </div>
              <div className="row wrap">
                <select
                  className="select"
                  style={{ width: 190 }}
                  value={benchmarkMode}
                  onChange={(e) => setBenchmarkMode(e.target.value as LlmBenchmarkMode)}
                >
                  <option value="primary">只测默认通道</option>
                  <option value="fallback">只测兜底通道</option>
                  <option value="both">同时测试默认 + 兜底</option>
                </select>
                <label className="row benchmark-runs">
                  <span className="muted">次数</span>
                  <input
                    className="input"
                    type="number"
                    min={1}
                    max={5}
                    style={{ width: 76 }}
                    value={benchmarkRuns}
                    onChange={(e) =>
                      setBenchmarkRuns(Math.max(1, Math.min(5, Number(e.target.value) || 1)))
                    }
                  />
                </label>
                <button
                  className="btn primary"
                  disabled={benchmarking || saving}
                  onClick={() => void runModelBenchmark()}
                >
                  {benchmarking ? '正在测速...' : '开始测速'}
                </button>
              </div>
            </div>

            <div className="muted">
              测速前请先点击右上角“保存团队配置”，否则本次页面里的未保存修改不会参与测速。
            </div>

            {benchmarkResult && (
              <div className="benchmark-grid">
                {benchmarkResult.channels.map((channel) => (
                  <div key={`${channel.channel}_${channel.profileId}`} className="benchmark-result">
                    <div className="between">
                      <div>
                        <strong>{channel.label}</strong>
                        <div className="muted">
                          {channel.model} · {channel.baseUrl}
                        </div>
                      </div>
                      <span
                        className={`tag ${
                          channel.successCount === channel.runCount
                            ? 'ok'
                            : channel.successCount > 0
                              ? 'amber'
                              : 'danger'
                        }`}
                      >
                        成功 {channel.successCount}/{channel.runCount}
                      </span>
                    </div>

                    <div className="benchmark-metrics">
                      <div className="benchmark-metric">
                        <span>平均首字延迟</span>
                        <strong>
                          {channel.avgTtftMs !== undefined ? `${channel.avgTtftMs} ms` : '-'}
                        </strong>
                      </div>
                      <div className="benchmark-metric">
                        <span>平均完整输出</span>
                        <strong>
                          {channel.avgLatencyMs !== undefined
                            ? `${channel.avgLatencyMs} ms`
                            : '-'}
                        </strong>
                      </div>
                      <div className="benchmark-metric">
                        <span>平均输出速度</span>
                        <strong>
                          {channel.avgTokensPerSec !== undefined
                            ? `${channel.avgTokensPerSec} tok/s`
                            : '-'}
                        </strong>
                      </div>
                    </div>

                    <div className="benchmark-run-list">
                      {channel.runs.map((run, idx) => (
                        <span
                          key={idx}
                          className={`benchmark-run-chip ${run.ok ? 'ok' : 'err'}`}
                          title={run.error}
                        >
                          第 {idx + 1} 次：
                          {run.ok
                            ? `首字 ${run.ttftMs ?? run.latencyMs}ms / 完整 ${run.latencyMs}ms`
                            : run.error || `失败 HTTP ${run.status}`}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {section === 'stores' && (
        <>

          <div className="card">
            <div className="row wrap">
              <strong>多店铺配置与直播间自动识别（当前 {state.stores.length} 个店铺）</strong>
              <span className="tag ok">
                当前编辑：
                {state.stores.find((store) => store.id === state.activeStoreId)?.name || '默认店铺'}
              </span>
            </div>
            <div className="muted">
              修改店铺名称或房间号/标题关键词后，点击右上角“保存并立即远程下发给员工”；员工插件进入匹配直播间会自动切店。
            </div>

            <div className="subbox">
              <strong>跨店复制题库 / 话术</strong>
              <div className="row wrap">
                <select
                  className="select"
                  style={{ width: 190 }}
                  value={copySourceStoreId}
                  onChange={(e) => setCopySourceStoreId(e.target.value)}
                >
                  <option value="">选择来源店铺</option>
                  {state.stores
                    .filter((store) => store.id !== (copyTargetStoreId || state.activeStoreId))
                    .map((store) => (
                      <option key={store.id} value={store.id}>
                        {store.name}
                      </option>
                    ))}
                </select>
                <span className="muted">复制到</span>
                <select
                  className="select"
                  style={{ width: 190 }}
                  value={copyTargetStoreId || state.activeStoreId}
                  onChange={(e) => {
                    const nextTarget = e.target.value;
                    setCopyTargetStoreId(nextTarget);
                    if (copySourceStoreId === nextTarget) setCopySourceStoreId('');
                  }}
                >
                  {state.stores.map((store) => (
                    <option key={store.id} value={store.id}>
                      {store.name}
                    </option>
                  ))}
                </select>
                <select
                  className="select"
                  style={{ width: 150 }}
                  value={copyMode}
                  onChange={(e) => setCopyMode(e.target.value as 'append' | 'replace')}
                >
                  <option value="append">追加并去重</option>
                  <option value="replace">覆盖对应模块</option>
                </select>
                <button
                  className="btn primary"
                  disabled={!copySourceStoreId || copySections.length === 0}
                  onClick={handleCopyStoreLibrary}
                >
                  执行跨店复制
                </button>
              </div>
              <div className="chip-row">
                {STORE_LIBRARY_SECTIONS.map((item) => {
                  const checked = copySections.includes(item.key);
                  return (
                    <button
                      key={item.key}
                      type="button"
                      className={`chip ${checked ? 'active' : ''}`}
                      onClick={() =>
                        setCopySections(
                          checked
                            ? copySections.filter((key) => key !== item.key)
                            : [...copySections, item.key],
                        )
                      }
                    >
                      {checked ? '✓ ' : ''}
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {[...state.stores]
              .sort(
                (a, b) =>
                  Number(b.id === state.activeStoreId) -
                  Number(a.id === state.activeStoreId),
              )
              .map((store) => {
              const faqCount =
                store.id === state.activeStoreId ? state.faqs.length : store.faqs.length;
              const warmupCount =
                store.id === state.activeStoreId ? state.warmups.length : store.warmups.length;
              const docCount =
                store.id === state.activeStoreId
                  ? state.knowledgeDocs.length
                  : store.knowledgeDocs.length;
              return (
              <div key={store.id} className="subbox">
                <div className="row wrap">
                  <input
                    className="input"
                    style={{ width: 180 }}
                    value={store.name}
                    onChange={(e) =>
                      setState({
                        ...state,
                        stores: state.stores.map((s) =>
                          s.id === store.id ? { ...s, name: e.target.value } : s,
                        ),
                      })
                    }
                    placeholder="店铺名称"
                  />
                  <input
                    className="input"
                    style={{ flex: 1, minWidth: 240 }}
                    value={(store.matchRules.roomIds || []).join(',')}
                    onChange={(e) =>
                      setState({
                        ...state,
                        stores: state.stores.map((s) =>
                          s.id === store.id
                            ? {
                                ...s,
                                matchRules: {
                                  ...s.matchRules,
                                  roomIds: e.target.value
                                    .split(/[,，\s]+/)
                                    .map((x) => x.trim())
                                    .filter(Boolean),
                                },
                              }
                            : s,
                        ),
                      })
                    }
                    placeholder="直播间房间 ID（逗号分隔）"
                  />
                  <input
                    className="input"
                    style={{ flex: 1, minWidth: 260 }}
                    value={(store.matchRules.titleKeywords || []).join(',')}
                    onChange={(e) =>
                      setState({
                        ...state,
                        stores: state.stores.map((s) =>
                          s.id === store.id
                            ? {
                                ...s,
                                matchRules: {
                                  ...s.matchRules,
                                  titleKeywords: e.target.value
                                    .split(/[,，]+/)
                                    .map((x) => x.trim())
                                    .filter(Boolean),
                                },
                              }
                            : s,
                        ),
                      })
                    }
                    placeholder="直播间标题识别词（逗号分隔）"
                  />
                  <button
                    className="btn"
                    onClick={() => {
                      setState(applyStoreToState(state, store.id));
                      onNotify(`已切换到店铺「${store.name}」的团队话术草稿`);
                    }}
                  >
                    {store.id === state.activeStoreId ? '当前编辑中' : '编辑该店话术'}
                  </button>
                  <button
                    className="btn danger"
                    disabled={state.stores.length <= 1 || store.id === state.activeStoreId}
                    onClick={() =>
                      setState({
                        ...state,
                        stores: state.stores.filter((s) => s.id !== store.id),
                      })
                    }
                  >
                    删除
                  </button>
                </div>
                <div className="row wrap muted">
                  <span>FAQ {faqCount}</span>
                  <span>知识库 {docCount}</span>
                  <span>暖场 {warmupCount}</span>
                  <span>商品 {store.products.length}</span>
                  <span>快捷话术 {store.scripts.length}</span>
                </div>
              </div>
              );
            })}
            <div className="row wrap">
              <input
                className="input"
                style={{ width: 180 }}
                placeholder="新店铺名称"
                value={newStoreName}
                onChange={(e) => setNewStoreName(e.target.value)}
              />
              <input
                className="input"
                style={{ width: 210 }}
                placeholder="房间 ID（可选，逗号分隔）"
                value={newStoreRoomIds}
                onChange={(e) => setNewStoreRoomIds(e.target.value)}
              />
              <input
                className="input"
                style={{ flex: 1, minWidth: 220 }}
                placeholder="直播间标题关键词（可选，逗号分隔）"
                value={newStoreTitleKeywords}
                onChange={(e) => setNewStoreTitleKeywords(e.target.value)}
              />
              <button
                className="btn primary"
                onClick={() => {
                  if (!newStoreName.trim()) {
                    onNotify('请填写新店铺名称', true);
                    return;
                  }
                  if (state.stores.some((s) => s.name.trim() === newStoreName.trim())) {
                    onNotify('已存在同名店铺', true);
                    return;
                  }
                  const profile = createStoreProfile({
                    name: newStoreName.trim(),
                    matchRules: {
                      roomIds: newStoreRoomIds
                        .split(/[,，\s]+/)
                        .map((x) => x.trim())
                        .filter(Boolean),
                      titleKeywords: newStoreTitleKeywords
                        .split(/[,，]+/)
                        .map((x) => x.trim())
                        .filter(Boolean),
                      urlPatterns: [],
                    },
                    cloneFrom: state,
                  });
                  setState({ ...state, stores: [...state.stores, profile] });
                  setNewStoreName('');
                  setNewStoreRoomIds('');
                  setNewStoreTitleKeywords('');
                  onNotify('已创建店铺档案，记得点击保存并下发');
                }}
              >
                + 新增店铺
              </button>
            </div>
          </div>
        </>
      )}

      {section === 'remote_dispatch' && subTab === 'global' && (
        <>
          <div className="card">
            <strong>远程下发选项（仅推送勾选模块给指定或全体在线中控）</strong>
            <div className="row wrap">
              <select
                className="select"
                style={{ width: 215 }}
                value={pushMode}
                onChange={(e) => setPushMode(e.target.value as ConfigBundleImportMode)}
              >
                <option value="merge">增量合并 · 保留员工自定义（默认）</option>
                <option value="overwrite">全量覆盖 · 清空客户端差异（需确认）</option>
              </select>
              <input
                className="input"
                style={{ flex: 1, minWidth: 220 }}
                placeholder="下发通知语（员工端弹窗展示，如：今日新增2号链接顺丰物流口径）"
                value={noticeText}
                onChange={(e) => setNoticeText(e.target.value)}
              />
            </div>

            <div className="chip-row">
              {CONFIG_BUNDLE_SECTIONS.map((sec) => {
                const checked = pushSections.includes(sec.key);
                return (
                  <button
                    key={sec.key}
                    type="button"
                    className={`chip ${checked ? 'active' : ''}`}
                    onClick={() =>
                      setPushSections(
                        checked
                          ? pushSections.filter((x) => x !== sec.key)
                          : [...pushSections, sec.key],
                      )
                    }
                  >
                    {checked ? '✓ ' : ''}
                    {sec.label}
                  </button>
                );
              })}
            </div>

            {!pushSections.includes('stores') &&
              pushSections.some((k) => STORE_SCOPED_DISPATCH_SECTIONS.has(k)) && (
                <div className="la-dispatch-store-notice" role="status">
                  当前未勾选「多店铺配置」，仅会下发当前激活店铺「{activeStoreName}」的已选模块（如员工绑定其他店铺则按其绑定店铺下发）。
                </div>
              )}

            <div className="row wrap">
              <span className="muted">推送目标员工（不选则默认发给全部员工）：</span>
              {users
                .filter((u) => u.role === 'operator')
                .map((u) => {
                  const sel = targetUserIds.includes(u.id);
                  return (
                    <label key={u.id} className="chip" style={{ display: 'inline-flex', gap: 5 }}>
                      <input
                        type="checkbox"
                        checked={sel}
                        onChange={(e) =>
                          setTargetUserIds(
                            e.target.checked
                              ? [...targetUserIds, u.id]
                              : targetUserIds.filter((id) => id !== u.id),
                          )
                        }
                      />
                      <span>{u.displayName}</span>
                    </label>
                  );
                })}
            </div>
          </div>

          <div className="card">
            <strong>中控绩效考核与偷懒预警门槛设置</strong>
            <div className="grid-2">
              <div>
                <span className="muted">每小时达标操作次数</span>
                <input
                  className="input"
                  type="number"
                  min={1}
                  value={kpiTargets.minOpsPerHour}
                  onChange={(e) =>
                    setKpiTargets({
                      ...kpiTargets,
                      minOpsPerHour: Math.max(1, Number(e.target.value) || 20),
                    })
                  }
                />
              </div>
              <div>
                <span className="muted">连续无操作偷懒预警(分钟)</span>
                <input
                  className="input"
                  type="number"
                  min={2}
                  value={kpiTargets.slackingIdleMinutes}
                  onChange={(e) =>
                    setKpiTargets({
                      ...kpiTargets,
                      slackingIdleMinutes: Math.max(2, Number(e.target.value) || 10),
                    })
                  }
                />
              </div>
            </div>
          </div>
        </>
      )}

      {section === 'remote_dispatch' && subTab === 'per_user' && (
        <div className="card">
          <strong>针对单个员工的独立远程控制（修改某员工的提示词、AI 接口、强制工作模式）</strong>
          <div className="row wrap">
            <select
              className="select"
              style={{ width: 220 }}
              value={selectedUserId}
              onChange={(e) => setSelectedUserId(e.target.value)}
            >
              <option value="">-- 请选择要远程调整的员工 --</option>
              {users
                .filter((u) => !u.isSuperAdmin)
                .map((u) => (
                <option key={u.id} value={u.id}>
                  {u.displayName} ({u.username})
                </option>
              ))}
            </select>

            <select
              className="select"
              style={{ width: 170 }}
              value={overrideRole}
              onChange={(e) => setOverrideRole(e.target.value as WorkspaceRoleMode | '')}
            >
              <option value="">不限制工作模式</option>
              <option value="admin">强制为：管理员 · 答疑</option>
              <option value="warmup">强制为：暖场 · 提问</option>
              <option value="dual">强制为：双模式（独立分区）</option>
            </select>

            <select
              className="select"
              style={{ width: 190 }}
              value={overrideStoreId}
              onChange={(e) => setOverrideStoreId(e.target.value)}
            >
              <option value="">店铺跟随账号/房间</option>
              {state.stores.map((s) => (
                <option key={s.id} value={s.id}>
                  指定店铺：{s.name}
                </option>
              ))}
            </select>
          </div>

          <div className="grid-2">
            <div className="subbox">
              <strong>该员工专属提示词覆盖（留空则沿用团队全局）</strong>
              <span className="muted">专属答疑 System Prompt</span>
              <textarea
                className="textarea"
                value={overrideSysPrompt}
                onChange={(e) => setOverrideSysPrompt(e.target.value)}
                placeholder="例如：你是夜班售后优先客服，回答简短温和..."
              />
              <span className="muted">专属暖场 System Prompt</span>
              <textarea
                className="textarea"
                value={overrideWarmupPrompt}
                onChange={(e) => setOverrideWarmupPrompt(e.target.value)}
                placeholder="例如：专注提问材质细节和颜色实拍对比..."
              />
            </div>

            <div className="subbox">
              <strong>该员工专属 AI 接口与模型覆盖（留空则沿用团队全局）</strong>
              <span className="muted">专属 Base URL</span>
              <input
                className="input"
                value={overrideBaseUrl}
                onChange={(e) => setOverrideBaseUrl(e.target.value)}
                placeholder="如 https://api.deepseek.com/v1"
              />
              <span className="muted">专属模型名</span>
              <input
                className="input"
                value={overrideModel}
                onChange={(e) => setOverrideModel(e.target.value)}
                placeholder="如 deepseek-chat"
              />
              <span className="muted">专属 API Key</span>
              <input
                className="input"
                type="password"
                value={overrideApiKey}
                onChange={(e) => setOverrideApiKey(e.target.value)}
                placeholder="留空则使用团队默认 Key"
              />
              <span className="muted">深度思考覆盖</span>
              <select
                className="select"
                value={String(overrideThinking)}
                onChange={(e) => {
                  const v = e.target.value;
                  setOverrideThinking(v === 'inherit' ? 'inherit' : v === 'true');
                }}
              >
                <option value="inherit">跟随团队设置</option>
                <option value="false">强制关闭深度思考</option>
                <option value="true">强制开启深度思考</option>
              </select>
            </div>
          </div>

          <div className="row" style={{ justifyContent: 'flex-end' }}>
            {selectedUserId && (
              <button
                className="btn danger"
                onClick={() => {
                  const targetUser = users.find((u) => u.id === selectedUserId);
                  setConfirmModal({
                    title: `确认恢复「${targetUser?.displayName || '该员工'}」为团队默认？`,
                    subtitle: '将清除该员工的独立覆盖设置并推送默认配置',
                    warning: '确认后会清除该员工的所有个人专属提示词/模型/店铺覆盖，并同步下发团队默认配置。',
                    details: [`目标员工：${targetUser?.displayName || selectedUserId}`],
                    ackLabel: '我已核对，确认清除该员工专属配置并恢复团队默认',
                    confirmLabel: '确认恢复团队默认',
                    onConfirm: async () => {
                      setConfirmBusy(true);
                      try {
                        const res = await cloudAdminApi.saveUserOverride(selectedUserId, {
                          clear: true,
                          pushImmediately: true,
                        });
                        if (res.ok) {
                          setOverrideRole('');
                          setOverrideStoreId('');
                          setOverrideSysPrompt('');
                          setOverrideWarmupPrompt('');
                          setOverrideBaseUrl('');
                          setOverrideModel('');
                          setOverrideApiKey('');
                          setOverrideThinking('inherit');
                          if (res.pushedClients === 0) {
                            onNotify(
                              '已清除该员工的独立覆盖并恢复团队统一配置（当前在线可接收推送的客户端为 0，员工登录/刷新插件后将自动同步）',
                              true,
                            );
                          } else {
                            onNotify(
                              `已清除该员工的独立覆盖并恢复团队统一配置（已推送至 ${res.pushedClients} 个在线客户端）`,
                            );
                          }
                        }
                      } finally {
                        setConfirmBusy(false);
                      }
                    },
                  });
                }}
              >
                恢复团队默认
              </button>
            )}
            <button className="btn primary" onClick={() => void handleSaveUserOverride()}>
              保存并立即推送给该员工
            </button>
          </div>
        </div>
      )}

      {section === 'remote_dispatch' && subTab === 'bundle' && (
        <div className="grid-2">
          <div className="card">
            <strong>导出团队配置包（可发给本地工作台/插件直接增量导入）</strong>
            <div className="row wrap">
              <button
                className="btn primary"
                onClick={async () => {
                  const res = await cloudAdminApi.exportBundle(ALL_BUNDLE_SECTION_KEYS, false);
                  if (res.ok) {
                    const blob = new Blob([JSON.stringify(res.bundle, null, 2)], {
                      type: 'application/json;charset=utf-8',
                    });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `team-config-v${configVersion}-safe.json`;
                    a.click();
                    URL.revokeObjectURL(url);
                    onNotify('已导出脱敏团队全量配置包');
                  }
                }}
              >
                导出完整配置包（不含 Key）
              </button>
              <button
                className="btn amber"
                onClick={async () => {
                  const res = await cloudAdminApi.exportBundle(ALL_BUNDLE_SECTION_KEYS, true);
                  if (res.ok) {
                    const blob = new Blob([JSON.stringify(res.bundle, null, 2)], {
                      type: 'application/json;charset=utf-8',
                    });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `team-config-v${configVersion}-full.json`;
                    a.click();
                    URL.revokeObjectURL(url);
                    onNotify('已导出含 API Key 的团队全量配置包');
                  }
                }}
              >
                导出完整配置包（含 API Key）
              </button>
            </div>
          </div>

          <div className="card">
            <strong>导入配置包到团队云端库（支持增量合并 / 全量覆盖并远程推送）</strong>
            <textarea
              className="textarea"
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder="粘贴配置包 JSON 或下方选择文件..."
            />
            <div className="row wrap">
              <input
                type="file"
                accept=".json"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (f) setImportText(await f.text());
                }}
              />
              <select
                className="select"
                style={{ width: 155 }}
                value={importMode}
                onChange={(e) => setImportMode(e.target.value as ConfigBundleImportMode)}
              >
                <option value="merge">增量合并 (推荐)</option>
                <option value="overwrite">全量覆盖选中模块</option>
              </select>
              <label className="row">
                <input
                  type="checkbox"
                  checked={importPushNow}
                  onChange={(e) => setImportPushNow(e.target.checked)}
                />
                导入后立即推给在线员工
              </label>
              <button
                className="btn primary"
                onClick={() => {
                  const runImport = async () => {
                    const res = await cloudAdminApi.importBundle({
                      rawText: importText,
                      mode: importMode,
                      preserveLocalApiKeys: true,
                      pushImmediately: importPushNow,
                    });
                    if (res.ok && res.state && res.summary) {
                      setState(res.state);
                      setConfigVersion(res.configVersion || configVersion + 1);
                      setImportText('');
                      const pushedCount = res.pushedClients ?? 0;
                      if (importPushNow && pushedCount === 0) {
                        onNotify(
                          `导入成功：新增 ${res.summary.totalAdded} 项、更新 ${res.summary.totalUpdated} 项（已保存，但当前在线可接收推送的客户端为 0，员工登录/刷新插件后将自动同步）`,
                          true,
                        );
                      } else if (importPushNow) {
                        onNotify(
                          `导入成功：新增 ${res.summary.totalAdded} 项、更新 ${res.summary.totalUpdated} 项，已推送至 ${pushedCount} 个在线终端`,
                        );
                      } else {
                        onNotify(
                          `导入成功：新增 ${res.summary.totalAdded} 项、更新 ${res.summary.totalUpdated} 项（已保存到云端）`,
                        );
                      }
                    } else {
                      onNotify(res.error || '导入失败', true);
                    }
                  };
                  if (importMode === 'overwrite') {
                    setConfirmModal({
                      title: '确认以「全量覆盖」模式导入配置包？',
                      subtitle: '将覆盖后台团队资料库与选中模块（默认推荐增量合并）',
                      warning:
                        '你选择了「全量覆盖选中模块」导入配置包，后台原有同模块资料库将被替换为配置包内容' +
                        (importPushNow ? '，并立即覆盖推送给在线员工客户端！' : '。'),
                      details: [
                        '影响范围：云端团队配置包内包含的全部模块',
                        importPushNow ? '同步方式：导入后立即全量覆盖推送给在线员工' : '同步方式：仅更新云端团队配置，不立即推送',
                      ],
                      ackLabel: '我已核对配置包内容，确认执行全量覆盖导入',
                      confirmLabel: '确认覆盖导入',
                      cancelLabel: '取消（建议改选增量合并）',
                      onConfirm: async () => {
                        setConfirmBusy(true);
                        try {
                          await runImport();
                        } finally {
                          setConfirmBusy(false);
                        }
                      },
                    });
                    return;
                  }
                  void runImport();
                }}
              >
                执行导入
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmActionModal
        request={confirmModal}
        busy={confirmBusy}
        onClose={() => setConfirmModal(null)}
      />
    </div>
  );
}
