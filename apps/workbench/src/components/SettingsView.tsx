import React, { useEffect, useMemo, useState } from 'react';
import {
  applyLlmProfileToConfig,
  createDefaultCloudSyncConfig,
  createDefaultKpiTargets,
  createDefaultLlmConfig,
  detectQuestion,
  evaluateCommentFilter,
  extractProfileFromConfig,
  generateId,
  generateSessionId,
  LLM_PRESETS,
  MAX_IDLE_WARMUP_SECONDS,
  previewModeratorPrompt,
  PROMPT_STYLE_PRESETS,
  PROMPT_VARIABLES,
  summarizeLlmMetrics,
  summarizePauseSamples,
  type AssistantStateBundle,
  type AutoDraftMode,
  type BlockMatchMode,
  type BlockRule,
  type CloudClientStatus,
  type LlmLogEntry,
  type LlmTestResult,
  type PromptVariableKey,
  type ReasoningEffort,
  type StreamKeepaliveStatus,
  type ThinkingParamStyle,
} from '@douyin-assistant/shared';
import { api } from '../api';
import { LogsView } from './LogsView';

interface SettingsViewProps {
  state: AssistantStateBundle;
  logs: LlmLogEntry[];
  keepaliveStatus: StreamKeepaliveStatus | null;
  cloudStatus: CloudClientStatus | null;
  onCloudStatusChange: (status: CloudClientStatus) => void;
  onStateSynced: (next: AssistantStateBundle) => void;
  onOpenBundleTransfer: () => void;
  onKeepaliveCmd: (action: 'pulse_now' | 'recover_now') => void;
  onRefreshLogs: () => void;
  onClearLogs: () => void;
  onSaveState: (next: AssistantStateBundle) => Promise<AssistantStateBundle | null | void>;
  onNotify: (msg: string, err?: boolean) => void;
}

type SettingsSubTab = 'ai' | 'prompts' | 'automation' | 'cloud' | 'logs';
type TemplateFieldKey =
  | 'systemPrompt'
  | 'userPromptTemplate'
  | 'warmupSystemPrompt'
  | 'warmupUserPromptTemplate';

function formatShortTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

export function SettingsView({
  state,
  logs,
  keepaliveStatus,
  cloudStatus,
  onCloudStatusChange,
  onStateSynced,
  onOpenBundleTransfer,
  onKeepaliveCmd,
  onRefreshLogs,
  onClearLogs,
  onSaveState,
  onNotify,
}: SettingsViewProps) {
  const [subTab, setSubTab] = useState<SettingsSubTab>('ai');
  const [draft, setDraft] = useState<AssistantStateBundle>(state);
  const [dirty, setDirty] = useState(false);
  const [externalChanged, setExternalChanged] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<LlmTestResult | null>(null);
  const [activeTemplateField, setActiveTemplateField] =
    useState<TemplateFieldKey>('userPromptTemplate');
  const [showPromptPreview, setShowPromptPreview] = useState(false);
  const [newBlockPattern, setNewBlockPattern] = useState('');
  const [newBlockMode, setNewBlockMode] = useState<BlockMatchMode>('core');
  const [filterTestText, setFilterTestText] = useState('扣1');

  const [cloudUrlInput, setCloudUrlInput] = useState(
    state.cloudConfig?.serverUrl || 'http://127.0.0.1:3900',
  );
  const [cloudUserInput, setCloudUserInput] = useState(state.cloudConfig?.username || '');
  const [cloudPwdInput, setCloudPwdInput] = useState('');
  const [cloudBusy, setCloudBusy] = useState(false);

  useEffect(() => {
    if (!dirty) {
      setDraft(state);
      setExternalChanged(false);
    } else {
      setExternalChanged(true);
    }
  }, [state, dirty]);

  useEffect(() => {
    if (!dirty) {
      setCloudUrlInput(state.cloudConfig?.serverUrl || 'http://127.0.0.1:3900');
      setCloudUserInput(state.cloudConfig?.username || '');
    }
  }, [state.cloudConfig?.serverUrl, state.cloudConfig?.username, dirty]);

  const llm = draft.llmConfig;
  const idle = draft.idleWarmupConfig;
  const fc = draft.filterConfig;
  const keepalive = draft.streamKeepaliveConfig;
  const presetMeta = LLM_PRESETS[llm.preset] || LLM_PRESETS['opencode-go'];

  const filterPreviewVerdict = useMemo(
    () =>
      evaluateCommentFilter(
        {
          author: '测试观众',
          text: filterTestText,
          isAnchor: false,
          isSystem: false,
          isQuestion: detectQuestion(filterTestText),
        },
        fc,
      ),
    [filterTestText, fc],
  );

  const llmMetrics = useMemo(() => summarizeLlmMetrics(logs), [logs]);
  const pauseSummary = useMemo(
    () => summarizePauseSamples(draft.streamPauseSamples || []),
    [draft.streamPauseSamples],
  );
  const livePreview = useMemo(
    () => previewModeratorPrompt(llm, draft.products, draft.faqs, draft.knowledgeDocs),
    [llm, draft.products, draft.faqs, draft.knowledgeDocs],
  );

  const updateDraft = (updater: (prev: AssistantStateBundle) => AssistantStateBundle) => {
    setDirty(true);
    setDraft(updater);
  };

  const updateLlm = (
    patchOrUpdater:
      | Partial<typeof llm>
      | ((prevLlm: typeof llm) => Partial<typeof llm>),
  ) =>
    updateDraft((prev) => {
      const patch =
        typeof patchOrUpdater === 'function' ? patchOrUpdater(prev.llmConfig) : patchOrUpdater;
      const nextLlm = { ...prev.llmConfig, ...patch };
      const syncedProfiles = (prev.llmProfiles || []).map((p) =>
        p.id === prev.activeLlmProfileId ? extractProfileFromConfig(nextLlm, p) : p,
      );
      return {
        ...prev,
        llmConfig: nextLlm,
        llmProfiles: syncedProfiles,
      };
    });

  const handleSwitchProfile = (targetId: string) => {
    updateDraft((prev) => {
      const profiles = prev.llmProfiles || [];
      const synced = profiles.map((p) =>
        p.id === prev.activeLlmProfileId ? extractProfileFromConfig(prev.llmConfig, p) : p,
      );
      const target = synced.find((p) => p.id === targetId);
      if (!target) return prev;
      return {
        ...prev,
        llmProfiles: synced,
        activeLlmProfileId: target.id,
        llmConfig: applyLlmProfileToConfig(target, prev.llmConfig),
      };
    });
  };

  const handleSave = async () => {
    const cleanedHeaders = llm.customHeaders.filter((h) => h.name.trim() || h.value.trim());
    const nextLlm = {
      ...llm,
      autoDraftUnmatched: llm.autoDraftMode !== 'off',
      customHeaders: cleanedHeaders,
    };
    const nextProfiles = (draft.llmProfiles || []).map((p) =>
      p.id === draft.activeLlmProfileId ? extractProfileFromConfig(nextLlm, p) : p,
    );
    // Merge ONLY Settings-owned slices onto the latest `state` so concurrent edits elsewhere are preserved
    const next: AssistantStateBundle = {
      ...state,
      llmConfig: nextLlm,
      llmProfiles: nextProfiles,
      activeLlmProfileId: draft.activeLlmProfileId,
      filterConfig: draft.filterConfig,
      idleWarmupConfig: draft.idleWarmupConfig,
      streamKeepaliveConfig: draft.streamKeepaliveConfig,
      streamPauseSamples: draft.streamPauseSamples,
      selectors: draft.selectors,
      cloudConfig: draft.cloudConfig,
      kpiTargets: draft.kpiTargets,
    };
    try {
      const saved = await onSaveState(next);
      if (saved === null) return;
      setDraft(saved || next);
      setDirty(false);
      setExternalChanged(false);
      onNotify('配置与协议头已保存并同步');
    } catch (err) {
      onNotify(err instanceof Error ? `保存设置失败：${err.message}` : '保存设置失败', true);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testLlm(llm, draft.llmProfiles);
      setTestResult(res);
      onRefreshLogs();
      onNotify(
        res.ok
          ? `测试成功 · 首字 ${res.ttftMs ?? res.latencyMs}ms · ${res.tokensPerSec ?? 0} tok/s`
          : `测试失败：${res.error}`,
        !res.ok,
      );
    } catch (err) {
      onNotify(err instanceof Error ? `测试连接失败：${err.message}` : '测试连接失败', true);
    } finally {
      setTesting(false);
    }
  };

  const togglePromptVariable = (key: PromptVariableKey, enabled: boolean) => {
    updateLlm((prevLlm) => {
      const cur = new Set(prevLlm.promptVariables || []);
      if (enabled) {
        cur.add(key);
      } else {
        cur.delete(key);
      }
      return { promptVariables: [...cur] };
    });
  };

  const insertVariableToken = (token: string) => {
    updateLlm((prevLlm) => {
      const existing = prevLlm[activeTemplateField] || '';
      const sep = existing && !existing.endsWith('\n') && !existing.endsWith(' ') ? ' ' : '';
      return { [activeTemplateField]: `${existing}${sep}${token}` };
    });
  };

  return (
    <div className="page-scroll">
      <div className="between" style={{ flexWrap: 'wrap' }}>
        <div className="row wrap">
          {(
            [
              ['ai', 'AI 与多平台'],
              ['prompts', '提示词与变量'],
              ['automation', '自动回复与防断流'],
              ['cloud', `团队云端与登录${cloudStatus?.loggedIn ? ' ✓' : ''}`],
              ['logs', `日志与测速 (${logs.length})`],
            ] as Array<[SettingsSubTab, string]>
          ).map(([k, lbl]) => (
            <button
              key={k}
              className={`btn ${subTab === k ? 'primary' : ''}`}
              onClick={() => setSubTab(k)}
            >
              {lbl}
            </button>
          ))}
        </div>

        {subTab !== 'logs' && (
          <div className="row">
            {externalChanged && (
              <button
                className="btn amber"
                onClick={() => {
                  setDraft(state);
                  setDirty(false);
                  setExternalChanged(false);
                }}
              >
                同步外部更改
              </button>
            )}
            <button className="btn primary" onClick={() => void handleSave()}>
              {dirty ? '保存设置 *' : '保存设置'}
            </button>
            {subTab === 'ai' && (
              <button className="btn success" disabled={testing} onClick={() => void handleTest()}>
                {testing ? '测速连接中...' : '测试连接 & 测速'}
              </button>
            )}
          </div>
        )}
      </div>

      {subTab === 'ai' && (
        <>
          <div className="metrics-strip">
            <span className="metric-pill">
              平均首字 TTFT：
              <strong>{llmMetrics.avgTtftMs ? `${llmMetrics.avgTtftMs}ms` : '-'}</strong>
            </span>
            <span className="metric-pill">
              平均输出速度：
              <strong>
                {llmMetrics.avgTokensPerSec ? `${llmMetrics.avgTokensPerSec} tok/s` : '-'}
              </strong>
            </span>
            <span className="metric-pill">
              成功率：<strong>{llmMetrics.successRate}%</strong>
            </span>
            <span className="metric-pill">
              最近响应：
              <strong>
                {llmMetrics.lastTtftMs
                  ? `${llmMetrics.lastTtftMs}ms · ${llmMetrics.lastTokensPerSec ?? 0} tok/s`
                  : '-'}
              </strong>
            </span>
          </div>

          <div className="card">
            <div className="between" style={{ flexWrap: 'wrap' }}>
              <strong>独立目标平台配置（各自独立保存 Key、模型与请求头）</strong>
              <span className="muted">{presetMeta.description}</span>
            </div>
            <div className="chip-row">
              {(draft.llmProfiles || []).map((p) => (
                <button
                  key={p.id}
                  className={`chip ${draft.activeLlmProfileId === p.id ? 'active' : ''}`}
                  onClick={() => handleSwitchProfile(p.id)}
                >
                  {p.label}
                  {p.apiKey.trim() ? ' ✓' : ''}
                </button>
              ))}
            </div>

            <div className="grid-3" style={{ flex: 'none', gridTemplateColumns: '1fr 1fr' }}>
              <div className="subbox">
                <span className="muted">当前目标平台 URL</span>
                <input
                  className="input"
                  value={llm.baseUrl}
                  onChange={(e) => updateLlm({ baseUrl: e.target.value })}
                />

                <span className="muted">Chat 接口路径</span>
                <input
                  className="input"
                  value={llm.chatPath}
                  onChange={(e) => updateLlm({ chatPath: e.target.value })}
                />

                <span className="muted">模型名称（可点推荐模型快速填充）</span>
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

                <span className="muted">API Key（本地保存，日志自动脱敏）</span>
                <div className="row">
                  <input
                    className="input"
                    type={showKey ? 'text' : 'password'}
                    value={llm.apiKey}
                    onChange={(e) => updateLlm({ apiKey: e.target.value })}
                    placeholder="输入该平台专属 API Key"
                  />
                  <button
                    className="btn"
                    style={{ flexShrink: 0 }}
                    onClick={() => setShowKey(!showKey)}
                  >
                    {showKey ? '隐藏' : '显示'}
                  </button>
                </div>

                <span className="muted">User-Agent 协议头（OpenCode Go 建议保留）</span>
                <input
                  className="input"
                  value={llm.userAgent}
                  onChange={(e) => updateLlm({ userAgent: e.target.value })}
                />

                <span className="muted">x-opencode-session 协议头</span>
                <div className="row">
                  <input
                    className="input"
                    value={llm.sessionId}
                    onChange={(e) => updateLlm({ sessionId: e.target.value })}
                  />
                  <button
                    className="btn"
                    style={{ flexShrink: 0 }}
                    onClick={() => updateLlm({ sessionId: generateSessionId() })}
                  >
                    换 UUID
                  </button>
                </div>
              </div>

              <div className="subbox">
                <strong>深度思考与流式输出控制（解决 200 返回内容为空）</strong>
                <div className="muted">
                  直播间日常互动建议关闭深度思考（更快出字且避免思考耗尽 max_tokens 导致正文为空）。
                </div>

                <label className="row">
                  <input
                    type="checkbox"
                    checked={Boolean(llm.thinkingEnabled)}
                    onChange={(e) => updateLlm({ thinkingEnabled: e.target.checked })}
                  />
                  <strong>开启深度思考（Thinking Mode）</strong>
                </label>

                <label className="row">
                  <input
                    type="checkbox"
                    checked={llm.enableStream !== false}
                    onChange={(e) => updateLlm({ enableStream: e.target.checked })}
                  />
                  开启 SSE 流式输出（统计首字 TTFT 与输出 tok/s）
                </label>

                <div className="row">
                  <div style={{ flex: 1 }}>
                    <span className="muted">思考参数协议风格</span>
                    <select
                      className="select"
                      value={llm.thinkingParamStyle || 'auto'}
                      onChange={(e) =>
                        updateLlm({ thinkingParamStyle: e.target.value as ThinkingParamStyle })
                      }
                    >
                      <option value="auto">自动适配当前平台</option>
                      <option value="thinking_object">thinking: &#123;type&#125; (DeepSeek)</option>
                      <option value="enable_thinking">enable_thinking (硅基流动)</option>
                      <option value="reasoning_effort">reasoning_effort (OpenCode/OpenAI)</option>
                      <option value="none">不发送思考控制字段</option>
                    </select>
                  </div>
                  <div style={{ flex: 1 }}>
                    <span className="muted">最大输出 Token</span>
                    <input
                      className="input"
                      type="number"
                      min={128}
                      max={8192}
                      value={llm.maxTokens ?? 512}
                      onChange={(e) =>
                        updateLlm({ maxTokens: Math.max(128, Number(e.target.value) || 512) })
                      }
                    />
                  </div>
                </div>

                {llm.thinkingEnabled && (
                  <div className="row">
                    <div style={{ flex: 1 }}>
                      <span className="muted">思考预算 (thinking_budget)</span>
                      <input
                        className="input"
                        type="number"
                        min={256}
                        max={8192}
                        value={llm.thinkingBudget ?? 1024}
                        onChange={(e) =>
                          updateLlm({
                            thinkingBudget: Math.max(256, Number(e.target.value) || 1024),
                          })
                        }
                      />
                    </div>
                    <div style={{ flex: 1 }}>
                      <span className="muted">思考深度 (reasoning_effort)</span>
                      <select
                        className="select"
                        value={llm.reasoningEffort === 'none' ? 'medium' : llm.reasoningEffort}
                        onChange={(e) =>
                          updateLlm({ reasoningEffort: e.target.value as ReasoningEffort })
                        }
                      >
                        <option value="low">low</option>
                        <option value="medium">medium</option>
                        <option value="high">high</option>
                      </select>
                    </div>
                  </div>
                )}

                <div className="row">
                  <div style={{ flex: 1 }}>
                    <span className="muted">单条回复字数上限</span>
                    <input
                      className="input"
                      type="number"
                      min={15}
                      max={180}
                      value={llm.maxReplyChars}
                      onChange={(e) => updateLlm({ maxReplyChars: Number(e.target.value) || 45 })}
                    />
                  </div>
                  <div style={{ flex: 1 }}>
                    <span className="muted">Temperature</span>
                    <input
                      className="input"
                      type="number"
                      step={0.1}
                      min={0}
                      max={1.5}
                      value={llm.temperature}
                      onChange={(e) => {
                        const raw = Number(e.target.value);
                        const clamped = Number.isFinite(raw)
                          ? Math.max(0, Math.min(1.5, raw))
                          : 0.4;
                        updateLlm({ temperature: clamped });
                      }}
                    />
                  </div>
                </div>

                <span className="muted">额外自定义协议头 (Key / Value)</span>
                {llm.customHeaders.map((h, idx) => (
                  <div key={h.id} className="row">
                    <input
                      type="checkbox"
                      checked={h.enabled}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        updateLlm((prevLlm) => ({
                          customHeaders: prevLlm.customHeaders.map((item, i) =>
                            i === idx ? { ...item, enabled: checked } : item,
                          ),
                        }));
                      }}
                    />
                    <input
                      className="input"
                      placeholder="Header 名称"
                      value={h.name}
                      onChange={(e) => {
                        const value = e.target.value;
                        updateLlm((prevLlm) => ({
                          customHeaders: prevLlm.customHeaders.map((item, i) =>
                            i === idx ? { ...item, name: value } : item,
                          ),
                        }));
                      }}
                    />
                    <input
                      className="input"
                      placeholder="Header 值"
                      value={h.value}
                      onChange={(e) => {
                        const value = e.target.value;
                        updateLlm((prevLlm) => ({
                          customHeaders: prevLlm.customHeaders.map((item, i) =>
                            i === idx ? { ...item, value } : item,
                          ),
                        }));
                      }}
                    />
                    <button
                      className="btn danger"
                      onClick={() =>
                        updateLlm((prevLlm) => ({
                          customHeaders: prevLlm.customHeaders.filter((x) => x.id !== h.id),
                        }))
                      }
                    >
                      ×
                    </button>
                  </div>
                ))}
                <button
                  className="btn"
                  onClick={() =>
                    updateLlm((prevLlm) => ({
                      customHeaders: [
                        ...prevLlm.customHeaders,
                        { id: generateId('hdr'), name: '', value: '', enabled: true },
                      ],
                    }))
                  }
                >
                  + 添加自定义请求头
                </button>
              </div>
            </div>

            {testResult && (
              <div className="subbox" style={{ marginTop: 6 }}>
                <div className="between" style={{ flexWrap: 'wrap' }}>
                  <div className="row wrap">
                    <span className={`tag ${testResult.ok ? 'ok' : ''}`}>
                      {testResult.ok ? '连接正常' : '连接失败'} · HTTP {testResult.status || 'ERR'}
                    </span>
                    <span className="tag q">首字 {testResult.ttftMs ?? testResult.latencyMs}ms</span>
                    <span className="tag ok">
                      {testResult.tokensPerSec ?? 0} tok/s · {testResult.completionTokens ?? 0} tok
                    </span>
                    <span className="tag">{testResult.streamed ? 'SSE 流式' : '标准 JSON'}</span>
                    {testResult.finishReason && (
                      <span className="tag">finish: {testResult.finishReason}</span>
                    )}
                  </div>
                  <span className="muted">总耗时 {testResult.latencyMs}ms</span>
                </div>
                {testResult.rawReply && <div>正文回复：{testResult.rawReply}</div>}
                {testResult.error && <div style={{ color: '#fca5a5' }}>{testResult.error}</div>}
                {testResult.reasoningPreview && (
                  <div className="muted">思考摘录：{testResult.reasoningPreview}</div>
                )}
                <details>
                  <summary className="muted" style={{ cursor: 'pointer' }}>
                    查看完整原始诊断 JSON
                  </summary>
                  <pre className="pre-diag" style={{ marginTop: 6 }}>
                    {JSON.stringify(testResult, null, 2)}
                  </pre>
                </details>
              </div>
            )}
          </div>
        </>
      )}

      {subTab === 'prompts' && (
        <>
          <div className="card">
            <div className="between" style={{ flexWrap: 'wrap' }}>
              <strong>快捷话术风格预设（一键套用，再微调）</strong>
              <button
                className="btn"
                onClick={() => {
                  const def = createDefaultLlmConfig(llm.preset);
                  updateLlm({
                    systemPrompt: def.systemPrompt,
                    warmupSystemPrompt: def.warmupSystemPrompt,
                    userPromptTemplate: def.userPromptTemplate,
                    warmupUserPromptTemplate: def.warmupUserPromptTemplate,
                    promptVariables: def.promptVariables,
                  });
                  onNotify('已恢复默认提示词模板与变量配置');
                }}
              >
                恢复默认模板
              </button>
            </div>
            <div className="chip-row">
              {PROMPT_STYLE_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  className="chip"
                  title={preset.description}
                  onClick={() => {
                    updateLlm({
                      systemPrompt: preset.systemPrompt,
                      warmupSystemPrompt: preset.warmupSystemPrompt,
                      maxReplyChars: preset.maxReplyChars,
                      temperature: preset.temperature,
                    });
                    onNotify(`已套用「${preset.label}」提示词预设，记得点击保存`);
                  }}
                >
                  {preset.label}（≤{preset.maxReplyChars}字）
                </button>
              ))}
            </div>
          </div>

          <div className="card">
            <div className="between">
              <strong>注入变量开关与点击插入（点击下方「插入」会自动添加到当前光标所在的模板）</strong>
              <span className="tag q">当前焦点：{activeTemplateField}</span>
            </div>
            <div className="chip-row">
              {PROMPT_VARIABLES.map((v) => {
                const enabled = (llm.promptVariables || []).includes(v.key);
                return (
                  <div key={v.key} className="row" style={{ gap: 4 }}>
                    <label className="chip" style={{ display: 'inline-flex', gap: 5, alignItems: 'center' }}>
                      <input
                        type="checkbox"
                        checked={enabled}
                        onChange={(e) => togglePromptVariable(v.key, e.target.checked)}
                      />
                      <span>{v.label}</span>
                    </label>
                    <button
                      type="button"
                      className="chip active"
                      title={`${v.description}，点击插入 ${v.token}`}
                      onClick={() => insertVariableToken(v.token)}
                    >
                      +{v.token}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="grid-3" style={{ flex: 'none', gridTemplateColumns: '1fr 1fr' }}>
            <div className="card">
              <strong>管理员 · 答疑提示词</strong>
              <span className="muted">System Prompt（角色、语气、纪律规则）</span>
              <textarea
                className="textarea"
                style={{ minHeight: 110 }}
                onFocus={() => setActiveTemplateField('systemPrompt')}
                value={llm.systemPrompt}
                onChange={(e) => updateLlm({ systemPrompt: e.target.value })}
              />
              <span className="muted">User 模板（含商品参数、资料库与上下文变量）</span>
              <textarea
                className="textarea"
                style={{ minHeight: 170 }}
                onFocus={() => setActiveTemplateField('userPromptTemplate')}
                value={llm.userPromptTemplate}
                onChange={(e) => updateLlm({ userPromptTemplate: e.target.value })}
              />
            </div>

            <div className="card">
              <strong>暖场 · 防冷场提问提示词</strong>
              <span className="muted">暖场 System Prompt</span>
              <textarea
                className="textarea"
                style={{ minHeight: 110 }}
                onFocus={() => setActiveTemplateField('warmupSystemPrompt')}
                value={llm.warmupSystemPrompt}
                onChange={(e) => updateLlm({ warmupSystemPrompt: e.target.value })}
              />
              <span className="muted">暖场 User 模板（可用参数、热点话题与已用避重）</span>
              <textarea
                className="textarea"
                style={{ minHeight: 170 }}
                onFocus={() => setActiveTemplateField('warmupUserPromptTemplate')}
                value={llm.warmupUserPromptTemplate}
                onChange={(e) => updateLlm({ warmupUserPromptTemplate: e.target.value })}
              />
            </div>
          </div>

          <div className="card">
            <div className="between">
              <strong>真实发送给 AI 的提示词效果预览（已结合商品参数库 + 资料库 + 变量开关）</strong>
              <button
                className="btn"
                onClick={() => setShowPromptPreview((v) => !v)}
              >
                {showPromptPreview ? '收起预览' : '展开实时预览'}
              </button>
            </div>
            {showPromptPreview && (
              <div className="grid-3" style={{ flex: 'none', gridTemplateColumns: '1fr 1fr' }}>
                <pre className="pre-diag">{livePreview.system}</pre>
                <pre className="pre-diag">{livePreview.user}</pre>
              </div>
            )}
          </div>
        </>
      )}

      {subTab === 'automation' && (
        <>
          <div className="card">
            <strong>管理员模式：问题自动 AI 回复与上下文记忆</strong>
            <div className="row wrap">
              <span>自动起草策略：</span>
              <select
                className="select"
                style={{ width: 240 }}
                value={llm.autoDraftMode}
                onChange={(e) => {
                  const val = e.target.value as AutoDraftMode;
                  updateLlm({ autoDraftMode: val, autoDraftUnmatched: val !== 'off' });
                }}
              >
                <option value="all_questions">提问 + 上下文追问 + 高意向买家（推荐）</option>
                <option value="all_buyer">全部有效买家弹幕（不含纯应和/刷屏）</option>
                <option value="unmatched">仅未命中 FAQ 的提问自动起草</option>
                <option value="off">关闭自动起草（仅手动点击）</option>
              </select>

              <span>同用户上下文记忆条数：</span>
              <input
                className="input"
                style={{ width: 80 }}
                type="number"
                min={0}
                max={12}
                value={llm.contextWindowSize}
                onChange={(e) =>
                  updateLlm({
                    contextWindowSize: Math.max(0, Math.min(12, Number(e.target.value) || 0)),
                  })
                }
              />

              <span>起草节流冷却(ms)：</span>
              <input
                className="input"
                style={{ width: 95 }}
                type="number"
                min={800}
                max={30000}
                value={llm.autoDraftCooldownMs}
                onChange={(e) =>
                  updateLlm({
                    autoDraftCooldownMs: Math.max(800, Number(e.target.value) || 2500),
                  })
                }
              />
            </div>

            <label className="row">
              <input
                type="checkbox"
                checked={llm.autoPrefillAiReply}
                onChange={(e) => updateLlm({ autoPrefillAiReply: e.target.checked })}
              />
              管理员模式下，AI 生成回复后自动预填到空白直播间编辑框（已有文字时不覆盖，绝不自动发送）
            </label>
          </div>

          <div className="card">
            <div className="between" style={{ flexWrap: 'wrap' }}>
              <strong>管理员答疑屏蔽词、三模式匹配与字词门限（被隐藏弹幕仅不展示且不自动起草 AI，依然采集保存到话题分析）</strong>
              <span className="tag">共 {(fc.blockRules || []).length} 条屏蔽规则</span>
            </div>

            <div className="row wrap">
              <label className="row">
                <input
                  type="checkbox"
                  checked={fc.enableBlockRules !== false}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    updateDraft((prev) => ({
                      ...prev,
                      filterConfig: { ...prev.filterConfig, enableBlockRules: checked },
                    }));
                  }}
                />
                启用屏蔽词/屏蔽短语过滤
              </label>
              <label className="row">
                <input
                  type="checkbox"
                  checked={fc.hideNumericOnly !== false}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    updateDraft((prev) => ({
                      ...prev,
                      filterConfig: { ...prev.filterConfig, hideNumericOnly: checked },
                    }));
                  }}
                />
                自动隐藏纯数字/符号刷屏（如 1、2、666）
              </label>
            </div>

            <div className="row wrap">
              <span>答疑展示最少字数：</span>
              <div className="chip-row">
                {[0, 2, 3, 4, 6].map((n) => (
                  <button
                    key={n}
                    type="button"
                    className={`chip ${fc.minDisplayChars === n ? 'active' : ''}`}
                    onClick={() =>
                      updateDraft((prev) => ({
                        ...prev,
                        filterConfig: { ...prev.filterConfig, minDisplayChars: n },
                      }))
                    }
                  >
                    {n === 0 ? '不限' : `≥${n}字`}
                  </button>
                ))}
              </div>
              <input
                className="input"
                style={{ width: 65 }}
                type="number"
                min={0}
                max={30}
                value={fc.minDisplayChars ?? 2}
                onChange={(e) => {
                  const val = Math.max(0, Number(e.target.value) || 0);
                  updateDraft((prev) => ({
                    ...prev,
                    filterConfig: {
                      ...prev.filterConfig,
                      minDisplayChars: val,
                    },
                  }));
                }}
              />
              <span>最少词数：</span>
              <input
                className="input"
                style={{ width: 65 }}
                type="number"
                min={0}
                max={20}
                value={fc.minDisplayWords ?? 0}
                onChange={(e) => {
                  const val = Math.max(0, Number(e.target.value) || 0);
                  updateDraft((prev) => ({
                    ...prev,
                    filterConfig: {
                      ...prev.filterConfig,
                      minDisplayWords: val,
                    },
                  }));
                }}
              />

              <span>自动 AI 起草最少字数：</span>
              <div className="chip-row">
                {[0, 3, 4, 6, 8].map((n) => (
                  <button
                    key={n}
                    type="button"
                    className={`chip ${fc.minAiDraftChars === n ? 'active' : ''}`}
                    onClick={() =>
                      updateDraft((prev) => ({
                        ...prev,
                        filterConfig: { ...prev.filterConfig, minAiDraftChars: n },
                      }))
                    }
                  >
                    {n === 0 ? '不限' : `≥${n}字`}
                  </button>
                ))}
              </div>
              <input
                className="input"
                style={{ width: 65 }}
                type="number"
                min={0}
                max={30}
                value={fc.minAiDraftChars ?? 3}
                onChange={(e) => {
                  const val = Math.max(0, Number(e.target.value) || 0);
                  updateDraft((prev) => ({
                    ...prev,
                    filterConfig: {
                      ...prev.filterConfig,
                      minAiDraftChars: val,
                    },
                  }));
                }}
              />
              <span>最少词数：</span>
              <input
                className="input"
                style={{ width: 65 }}
                type="number"
                min={0}
                max={20}
                value={fc.minAiDraftWords ?? 0}
                onChange={(e) => {
                  const val = Math.max(0, Number(e.target.value) || 0);
                  updateDraft((prev) => ({
                    ...prev,
                    filterConfig: {
                      ...prev.filterConfig,
                      minAiDraftWords: val,
                    },
                  }));
                }}
              />
            </div>

            <div className="row wrap">
              <input
                className="input"
                style={{ flex: 1, minWidth: 200 }}
                placeholder="输入屏蔽词或短语（逗号或 | 分隔批量添加；中心词多词用 + 如：已拍+催单）"
                value={newBlockPattern}
                onChange={(e) => setNewBlockPattern(e.target.value)}
              />
              <select
                className="select"
                style={{ width: 250 }}
                value={newBlockMode}
                onChange={(e) => setNewBlockMode(e.target.value as BlockMatchMode)}
              >
                <option value="core">中心词匹配（屏蔽纯口语刷屏，保留实质追问）</option>
                <option value="exact">精准匹配（完全一致才屏蔽）</option>
                <option value="broad">广泛匹配（只要包含该词即屏蔽）</option>
              </select>
              <button
                className="btn primary"
                onClick={() => {
                  const tokens = newBlockPattern
                    .split(/[|,\n，]+/)
                    .map((s) => s.trim())
                    .filter(Boolean);
                  if (tokens.length === 0) return;
                  const newRules: BlockRule[] = tokens.map((pattern) => ({
                    id: generateId('blk'),
                    pattern,
                    mode: newBlockMode,
                    enabled: true,
                  }));
                  setNewBlockPattern('');
                  updateDraft((prev) => ({
                    ...prev,
                    filterConfig: {
                      ...prev.filterConfig,
                      blockRules: [...newRules, ...(prev.filterConfig.blockRules || [])],
                    },
                  }));
                }}
              >
                + 添加屏蔽规则
              </button>
            </div>

            <div className="subbox">
              <div className="row wrap">
                <span className="muted">效果实时测试：</span>
                <input
                  className="input"
                  style={{ flex: 1, minWidth: 200 }}
                  value={filterTestText}
                  onChange={(e) => setFilterTestText(e.target.value)}
                  placeholder="输入弹幕测试（如：扣 1 / 我刚已拍啦 / 已拍，请问发什么快递？）"
                />
                <span className="tag">
                  {filterPreviewVerdict.charCount} 字 · {filterPreviewVerdict.wordCount} 词
                </span>
                <span className={`tag ${filterPreviewVerdict.visibleInAdmin ? 'ok' : 'amber'}`}>
                  {filterPreviewVerdict.visibleInAdmin
                    ? '答疑区展示'
                    : `已隐藏 (${filterPreviewVerdict.hiddenReason})`}
                </span>
                <span className={`tag ${filterPreviewVerdict.eligibleForAutoAi ? 'q' : ''}`}>
                  {filterPreviewVerdict.eligibleForAutoAi ? '触发自动 AI 起草' : '不触发自动 AI'}
                </span>
              </div>
            </div>

            <div className="row wrap">
              {(fc.blockRules || []).map((rule) => (
                <div
                  key={rule.id}
                  className="subbox"
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 6, padding: '5px 8px' }}
                >
                  <input
                    type="checkbox"
                    checked={rule.enabled}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      updateDraft((prev) => ({
                        ...prev,
                        filterConfig: {
                          ...prev.filterConfig,
                          blockRules: (prev.filterConfig.blockRules || []).map((r) =>
                            r.id === rule.id ? { ...r, enabled: checked } : r,
                          ),
                        },
                      }));
                    }}
                  />
                  <strong>{rule.pattern}</strong>
                  <select
                    className="select"
                    style={{ width: 92, padding: '2px 4px', fontSize: 11 }}
                    value={rule.mode}
                    onChange={(e) => {
                      const mode = e.target.value as BlockMatchMode;
                      updateDraft((prev) => ({
                        ...prev,
                        filterConfig: {
                          ...prev.filterConfig,
                          blockRules: (prev.filterConfig.blockRules || []).map((r) =>
                            r.id === rule.id ? { ...r, mode } : r,
                          ),
                        },
                      }));
                    }}
                  >
                    <option value="core">中心词</option>
                    <option value="exact">精准</option>
                    <option value="broad">广泛</option>
                  </select>
                  <button
                    className="btn danger"
                    style={{ padding: '2px 6px' }}
                    onClick={() =>
                      updateDraft((prev) => ({
                        ...prev,
                        filterConfig: {
                          ...prev.filterConfig,
                          blockRules: (prev.filterConfig.blockRules || []).filter(
                            (r) => r.id !== rule.id,
                          ),
                        },
                      }))
                    }
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div className="card">
            <strong>暖场模式：冷场提醒阈值与快捷配置</strong>
            <div className="row wrap">
              <label className="row">
                <input
                  type="checkbox"
                  checked={idle.enabled}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    updateDraft((prev) => ({
                      ...prev,
                      idleWarmupConfig: { ...prev.idleWarmupConfig, enabled: checked },
                    }));
                  }}
                />
                启用冷场监测
              </label>
              <label className="row">
                <input
                  type="checkbox"
                  checked={idle.useAiWhenIdle}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    updateDraft((prev) => ({
                      ...prev,
                      idleWarmupConfig: { ...prev.idleWarmupConfig, useAiWhenIdle: checked },
                    }));
                  }}
                />
                冷场时自动调用 AI 生成暖场问题
              </label>
              <label className="row">
                <input
                  type="checkbox"
                  checked={idle.autoPrefillWhenEmpty}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    updateDraft((prev) => ({
                      ...prev,
                      idleWarmupConfig: {
                        ...prev.idleWarmupConfig,
                        autoPrefillWhenEmpty: checked,
                      },
                    }));
                  }}
                />
                空框自动预填暖场话术（仍由人工确认回车发送）
              </label>
            </div>
            <div className="row wrap">
              <span>静默阈值(秒)：</span>
              <div className="chip-row">
                {[30, 60, 120, 180, 300].map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    className={`chip amber ${idle.idleSeconds === sec ? 'active' : ''}`}
                    onClick={() =>
                      updateDraft((prev) => ({
                        ...prev,
                        idleWarmupConfig: { ...prev.idleWarmupConfig, idleSeconds: sec },
                      }))
                    }
                  >
                    {sec}s
                  </button>
                ))}
              </div>
              <input
                className="input"
                style={{ width: 90 }}
                type="number"
                min={15}
                max={MAX_IDLE_WARMUP_SECONDS}
                value={idle.idleSeconds}
                onChange={(e) => {
                  const val = Math.max(
                    15,
                    Math.min(MAX_IDLE_WARMUP_SECONDS, Number(e.target.value) || 60),
                  );
                  updateDraft((prev) => ({
                    ...prev,
                    idleWarmupConfig: {
                      ...prev.idleWarmupConfig,
                      idleSeconds: val,
                    },
                  }));
                }}
              />
              <span>冷却时间(秒)：</span>
              <input
                className="input"
                style={{ width: 90 }}
                type="number"
                min={15}
                max={600}
                value={idle.cooldownSeconds}
                onChange={(e) => {
                  const val = Math.max(15, Number(e.target.value) || 60);
                  updateDraft((prev) => ({
                    ...prev,
                    idleWarmupConfig: {
                      ...prev.idleWarmupConfig,
                      cooldownSeconds: val,
                    },
                  }));
                }}
              />
            </div>
          </div>

          <div className="card">
            <div className="between" style={{ flexWrap: 'wrap' }}>
              <strong>直播画面防断流保活与暂停断流时长测算</strong>
              <div className="row wrap">
                <button className="btn" onClick={() => onKeepaliveCmd('recover_now')}>
                  立即检测左下角并恢复
                </button>
                <button className="btn primary" onClick={() => onKeepaliveCmd('pulse_now')}>
                  立即测试一次「播几秒再暂停」
                </button>
              </div>
            </div>

            <div className="metrics-strip">
              <span className="metric-pill">
                播放器状态：
                <strong>
                  {keepaliveStatus
                    ? keepaliveStatus.videoState === 'paused'
                      ? '已暂停'
                      : keepaliveStatus.videoState === 'playing'
                        ? '播放中'
                        : keepaliveStatus.videoState === 'stalled'
                          ? '疑似停流/报错'
                          : '未检测到视频'
                    : '未连接插件'}
                </strong>
              </span>
              <span className="metric-pill">
                已暂停时长：
                <strong>{keepaliveStatus ? `${keepaliveStatus.pausedDurationSec}s` : '-'}</strong>
              </span>
              <span className="metric-pill">
                距离下次保活：
                <strong>
                  {keepaliveStatus?.nextPulseInSec !== null &&
                  keepaliveStatus?.nextPulseInSec !== undefined
                    ? `${keepaliveStatus.nextPulseInSec}s`
                    : '-'}
                </strong>
              </span>
              {keepaliveStatus?.lastAction && (
                <span className="metric-pill">
                  最近动作：<strong>{keepaliveStatus.lastAction}</strong>
                </span>
              )}
            </div>

            <div className="row wrap">
              <label className="row">
                <input
                  type="checkbox"
                  checked={keepalive.enabled}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    updateDraft((prev) => ({
                      ...prev,
                      streamKeepaliveConfig: { ...prev.streamKeepaliveConfig, enabled: checked },
                    }));
                  }}
                />
                启用防断流守护
              </label>
              <label className="row">
                <input
                  type="checkbox"
                  checked={keepalive.autoClickBottomLeftPrompt}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    updateDraft((prev) => ({
                      ...prev,
                      streamKeepaliveConfig: {
                        ...prev.streamKeepaliveConfig,
                        autoClickBottomLeftPrompt: checked,
                      },
                    }));
                  }}
                />
                自动点击左下角「继续播放 / 重新加载」提示恢复
              </label>
              <label className="row">
                <input
                  type="checkbox"
                  checked={keepalive.autoClickPlayerReload}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    updateDraft((prev) => ({
                      ...prev,
                      streamKeepaliveConfig: {
                        ...prev.streamKeepaliveConfig,
                        autoClickPlayerReload: checked,
                      },
                    }));
                  }}
                />
                未恢复时点击播放器刷新
              </label>
              <label className="row">
                <input
                  type="checkbox"
                  checked={keepalive.periodicPulseEnabled}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    updateDraft((prev) => ({
                      ...prev,
                      streamKeepaliveConfig: {
                        ...prev.streamKeepaliveConfig,
                        periodicPulseEnabled: checked,
                      },
                    }));
                  }}
                />
                公屏静默后自动“播几秒再暂停”保活
              </label>
              <label className="row">
                <input
                  type="checkbox"
                  checked={keepalive.muteDuringPulse}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    updateDraft((prev) => ({
                      ...prev,
                      streamKeepaliveConfig: {
                        ...prev.streamKeepaliveConfig,
                        muteDuringPulse: checked,
                      },
                    }));
                  }}
                />
                保活播放期间静音（恢复后还原）
              </label>
              <label className="row">
                <input
                  type="checkbox"
                  checked={keepalive.measureOnlyMode}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    updateDraft((prev) => ({
                      ...prev,
                      streamKeepaliveConfig: {
                        ...prev.streamKeepaliveConfig,
                        measureOnlyMode: checked,
                      },
                    }));
                  }}
                />
                仅测算模式（暂不自动点恢复，精准测抖音暂停几分钟断开）
              </label>
              <label className="row">
                <input
                  type="checkbox"
                  checked={keepalive.allowPageReloadFallback}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    updateDraft((prev) => ({
                      ...prev,
                      streamKeepaliveConfig: {
                        ...prev.streamKeepaliveConfig,
                        allowPageReloadFallback: checked,
                      },
                    }));
                  }}
                />
                兜底整页刷新（最后手段，防刷屏掉线）
              </label>
            </div>

            <div className="row wrap">
              <span>每隔</span>
              <div className="chip-row">
                {[2, 3, 4, 5, 8, 10].map((min) => (
                  <button
                    key={min}
                    type="button"
                    className={`chip ${keepalive.pulseIntervalMinutes === min ? 'active' : ''}`}
                    onClick={() =>
                      updateDraft((prev) => ({
                        ...prev,
                        streamKeepaliveConfig: {
                          ...prev.streamKeepaliveConfig,
                          pulseIntervalMinutes: min,
                        },
                      }))
                    }
                  >
                    {min}分钟
                  </button>
                ))}
              </div>
              <input
                className="input"
                style={{ width: 70 }}
                type="number"
                min={1}
                max={60}
                value={keepalive.pulseIntervalMinutes}
                onChange={(e) => {
                  const val = Math.max(1, Number(e.target.value) || 4);
                  updateDraft((prev) => ({
                    ...prev,
                    streamKeepaliveConfig: {
                      ...prev.streamKeepaliveConfig,
                      pulseIntervalMinutes: val,
                    },
                  }));
                }}
              />
              <span>分触发播放</span>
              <input
                className="input"
                style={{ width: 70 }}
                type="number"
                min={2}
                max={20}
                value={keepalive.pulsePlaySeconds}
                onChange={(e) => {
                  const val = Math.max(2, Number(e.target.value) || 4);
                  updateDraft((prev) => ({
                    ...prev,
                    streamKeepaliveConfig: {
                      ...prev.streamKeepaliveConfig,
                      pulsePlaySeconds: val,
                    },
                  }));
                }}
              />
              <span>秒后再暂停 · 暂停公屏停更判定(秒)：</span>
              <input
                className="input"
                style={{ width: 75 }}
                type="number"
                min={30}
                max={600}
                value={keepalive.commentStallSeconds}
                onChange={(e) => {
                  const val = Math.max(30, Number(e.target.value) || 90);
                  updateDraft((prev) => ({
                    ...prev,
                    streamKeepaliveConfig: {
                      ...prev.streamKeepaliveConfig,
                      commentStallSeconds: val,
                    },
                  }));
                }}
              />
            </div>

            <div className="grid-3" style={{ flex: 'none', gridTemplateColumns: '1fr 1fr' }}>
              <div>
                <span className="muted">左下角恢复提示关键词（逗号或 | 分隔）</span>
                <input
                  className="input"
                  value={(keepalive.promptKeywords || []).join('|')}
                  onChange={(e) => {
                    const keywords = e.target.value
                      .split(/[|,\s，]+/)
                      .map((s) => s.trim())
                      .filter(Boolean);
                    updateDraft((prev) => ({
                      ...prev,
                      streamKeepaliveConfig: {
                        ...prev.streamKeepaliveConfig,
                        promptKeywords: keywords,
                      },
                    }));
                  }}
                />
              </div>
              <div>
                <span className="muted">自定义左下角提示选择器（可选，留空自动匹配）</span>
                <input
                  className="input"
                  placeholder="例如：.xgplayer-pause-tip button"
                  value={keepalive.customPromptSelector || ''}
                  onChange={(e) => {
                    const selector = e.target.value;
                    updateDraft((prev) => ({
                      ...prev,
                      streamKeepaliveConfig: {
                        ...prev.streamKeepaliveConfig,
                        customPromptSelector: selector,
                      },
                    }));
                  }}
                />
              </div>
            </div>

            <div className="subbox">
              <div className="between" style={{ flexWrap: 'wrap' }}>
                <div className="row wrap">
                  <strong>抖音暂停断流实测汇总：</strong>
                  <span className="tag">样本数 {pauseSummary.sampleCount}</span>
                  <span className="tag amber">
                    最短断流：{pauseSummary.minTimeoutSec ? `${pauseSummary.minTimeoutSec}s` : '待实测'}
                  </span>
                  <span className="tag">
                    平均断流：{pauseSummary.avgTimeoutSec ? `${pauseSummary.avgTimeoutSec}s` : '-'}
                  </span>
                  <span className="tag ok">
                    推荐保活间隔：每 {pauseSummary.recommendedPulseMinutes} 分钟播几秒
                  </span>
                </div>
                <div className="row">
                  <button
                    className="btn primary"
                    disabled={pauseSummary.sampleCount === 0}
                    onClick={() =>
                      updateDraft((prev) => ({
                        ...prev,
                        streamKeepaliveConfig: {
                          ...prev.streamKeepaliveConfig,
                          pulseIntervalMinutes: pauseSummary.recommendedPulseMinutes,
                        },
                      }))
                    }
                  >
                    一键应用推荐周期
                  </button>
                  <button
                    className="btn danger"
                    disabled={(draft.streamPauseSamples || []).length === 0}
                    onClick={() => updateDraft((prev) => ({ ...prev, streamPauseSamples: [] }))}
                  >
                    清空样本
                  </button>
                </div>
              </div>

              {(draft.streamPauseSamples || []).length > 0 && (
                <table className="tbl">
                  <thead>
                    <tr>
                      <th>时间</th>
                      <th>触发源</th>
                      <th>暂停耗时</th>
                      <th>识别提示 / 选择器</th>
                      <th>执行动作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(draft.streamPauseSamples || []).slice(0, 10).map((s) => (
                      <tr key={s.id}>
                        <td>{formatShortTime(s.timestamp)}</td>
                        <td>
                          <span className="tag">{s.trigger}</span>
                        </td>
                        <td>
                          <strong>{s.pausedDurationSec}s</strong>
                        </td>
                        <td className="muted">
                          {s.promptText || '-'} {s.promptSelector ? `(${s.promptSelector})` : ''}
                        </td>
                        <td>{s.actionTaken}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>

          <div className="card">
            <strong>抖音页面 DOM 选择器配置</strong>
            <div className="grid-3" style={{ flex: 'none' }}>
              {(
                [
                  ['chatListSelector', '弹幕列表容器'],
                  ['chatItemSelector', '单条弹幕选择器'],
                  ['contentTextSelector', '正文内容选择器'],
                  ['editorSelector', 'Slate 输入框选择器'],
                ] as Array<[keyof typeof draft.selectors, string]>
              ).map(([field, label]) => (
                <div key={field}>
                  <div className="muted">{label}</div>
                  <input
                    className="input"
                    value={draft.selectors[field]}
                    onChange={(e) =>
                      updateDraft((prev) => ({
                        ...prev,
                        selectors: { ...prev.selectors, [field]: e.target.value },
                      }))
                    }
                  />
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      {subTab === 'cloud' && (
        <>
          <div className="card">
            <div className="between" style={{ flexWrap: 'wrap' }}>
              <strong>团队云端服务器连接与员工自动登录（适配 Linux 宝塔服务端）</strong>
              <div className="row">
                <span className={`tag ${cloudStatus?.connected ? 'ok' : cloudStatus?.loggedIn ? 'amber' : ''}`}>
                  {cloudStatus?.loggedIn
                    ? cloudStatus.connected
                      ? `● 已连接云端 · ${cloudStatus.user?.displayName || ''}`
                      : `○ 已登录 (${cloudStatus.user?.displayName || ''}) 离线重连中`
                    : '未登录云端'}
                </span>
                {cloudStatus?.loggedIn && (
                  <span className="tag q">
                    已同步版本 v{cloudStatus.appliedConfigVersion}
                  </span>
                )}
              </div>
            </div>

            {cloudStatus?.lastError && (
              <div className="banner-toast err" style={{ margin: 0 }}>
                <span>{cloudStatus.lastError}</span>
              </div>
            )}

            <div className="grid-3" style={{ flex: 'none' }}>
              <div>
                <span className="muted">宝塔云端地址（如 https://zk.xxx.com 或 http://IP:3900）</span>
                <input
                  className="input"
                  value={cloudUrlInput}
                  onChange={(e) => setCloudUrlInput(e.target.value)}
                  placeholder="http://127.0.0.1:3900"
                />
              </div>
              <div>
                <span className="muted">中控员工账号</span>
                <input
                  className="input"
                  value={cloudUserInput}
                  onChange={(e) => setCloudUserInput(e.target.value)}
                  placeholder="管理员分配的员工账号"
                />
              </div>
              <div>
                <span className="muted">登录密码</span>
                <input
                  className="input"
                  type="password"
                  value={cloudPwdInput}
                  onChange={(e) => setCloudPwdInput(e.target.value)}
                  placeholder="输入密码登录一次即可自动保持"
                />
              </div>
            </div>

            <div className="row wrap">
              <button
                className="btn primary"
                disabled={cloudBusy}
                onClick={async () => {
                  setCloudBusy(true);
                  try {
                    const res = await api.cloudLogin(cloudUrlInput, cloudUserInput, cloudPwdInput);
                    if (res.ok) {
                      const freshStatus = res.status.connected
                        ? res.status
                        : (await api.getCloudStatus().catch(() => null))?.status || res.status;
                      onCloudStatusChange(freshStatus);
                      setCloudPwdInput('');
                      const synced = await api.getState();
                      onStateSynced(synced);
                      setDraft(synced);
                      setDirty(false);
                      onNotify(
                        `登录成功：${freshStatus.user?.displayName}，已同步团队配置并开启自动上报`,
                      );
                    } else {
                      onNotify(res.error || '登录失败', true);
                    }
                  } catch (err) {
                    onNotify(err instanceof Error ? `登录失败：${err.message}` : '登录失败', true);
                  } finally {
                    setCloudBusy(false);
                  }
                }}
              >
                {cloudBusy ? '登录同步中...' : cloudStatus?.loggedIn ? '重新登录并刷新' : '登录并开启自动登录'}
              </button>

              {cloudStatus?.loggedIn && (
                <>
                  <button
                    className="btn success"
                    disabled={cloudBusy}
                    onClick={async () => {
                      setCloudBusy(true);
                      try {
                        const res = await api.cloudSyncNow();
                        if (res.ok) {
                          onCloudStatusChange(res.status);
                          if (res.state) {
                            onStateSynced(res.state);
                            setDraft(res.state);
                            setDirty(false);
                          }
                          onNotify('已从云端拉取并应用最新团队与个人专属配置');
                        } else {
                          onNotify(res.error || '同步失败', true);
                        }
                      } catch (err) {
                        onNotify(
                          err instanceof Error ? `同步失败：${err.message}` : '同步失败',
                          true,
                        );
                      } finally {
                        setCloudBusy(false);
                      }
                    }}
                  >
                    立即同步云端远程配置
                  </button>
                  <button
                    className="btn danger"
                    disabled={cloudBusy}
                    onClick={async () => {
                      setCloudBusy(true);
                      try {
                        const res = await api.cloudLogout();
                        onCloudStatusChange(res.status);
                        onNotify('已退出云端账号');
                      } catch (err) {
                        onNotify(
                          err instanceof Error ? `退出登录失败：${err.message}` : '退出登录失败',
                          true,
                        );
                      } finally {
                        setCloudBusy(false);
                      }
                    }}
                  >
                    退出云端账号
                  </button>
                  {cloudStatus.user?.role === 'admin' && (
                    <a
                      className="btn amber"
                      href={cloudStatus.serverUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      打开老板云端管理后台 ↗
                    </a>
                  )}
                </>
              )}
            </div>

            <div className="row wrap">
              <label className="row">
                <input
                  type="checkbox"
                  checked={draft.cloudConfig?.autoLogin !== false}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    updateDraft((prev) => ({
                      ...prev,
                      cloudConfig: {
                        ...(prev.cloudConfig || createDefaultCloudSyncConfig()),
                        autoLogin: checked,
                      },
                    }));
                  }}
                />
                打开工作台/插件自动免密登录云端
              </label>
              <label className="row">
                <input
                  type="checkbox"
                  checked={draft.cloudConfig?.autoSyncConfig !== false}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    updateDraft((prev) => ({
                      ...prev,
                      cloudConfig: {
                        ...(prev.cloudConfig || createDefaultCloudSyncConfig()),
                        autoSyncConfig: checked,
                      },
                    }));
                  }}
                />
                自动接收老板远程下发的提示词、接口与话术配置
              </label>
              <label className="row">
                <input
                  type="checkbox"
                  checked={draft.cloudConfig?.autoReportKpi !== false}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    updateDraft((prev) => ({
                      ...prev,
                      cloudConfig: {
                        ...(prev.cloudConfig || createDefaultCloudSyncConfig()),
                        autoReportKpi: checked,
                      },
                    }));
                  }}
                />
                自动上报本场操作至老板考核报表
              </label>
            </div>
          </div>

          <div className="card">
            <strong>本地 / 团队考核参考指标设置</strong>
            <div className="row wrap">
              <span>每小时最低操作次数：</span>
              <input
                className="input"
                style={{ width: 85 }}
                type="number"
                min={1}
                value={(draft.kpiTargets || createDefaultKpiTargets()).minOpsPerHour}
                onChange={(e) => {
                  const val = Math.max(1, Number(e.target.value) || 20);
                  updateDraft((prev) => ({
                    ...prev,
                    kpiTargets: {
                      ...(prev.kpiTargets || createDefaultKpiTargets()),
                      minOpsPerHour: val,
                    },
                  }));
                }}
              />
              <span>连续无操作预警空窗(分钟)：</span>
              <input
                className="input"
                style={{ width: 85 }}
                type="number"
                min={2}
                value={(draft.kpiTargets || createDefaultKpiTargets()).slackingIdleMinutes}
                onChange={(e) => {
                  const val = Math.max(2, Number(e.target.value) || 10);
                  updateDraft((prev) => ({
                    ...prev,
                    kpiTargets: {
                      ...(prev.kpiTargets || createDefaultKpiTargets()),
                      slackingIdleMinutes: val,
                    },
                  }));
                }}
              />
              <span className="muted">（修改后请点击上方「保存设置」）</span>
            </div>
          </div>

          <div className="card">
            <div className="between">
              <div>
                <strong>需要给其他中控电脑快速配置？</strong>
                <div className="muted">
                  支持仅导出知识库、话术、AI 提示词或整包一键导出，以及「增量合并 / 全量覆盖」导入。
                </div>
              </div>
              <button className="btn primary" onClick={onOpenBundleTransfer}>
                前往「配置包导出 / 增量导入」→
              </button>
            </div>
          </div>
        </>
      )}

      {subTab === 'logs' && (
        <LogsView logs={logs} onRefresh={onRefreshLogs} onClear={onClearLogs} />
      )}
    </div>
  );
}
