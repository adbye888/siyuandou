import React, { useCallback, useEffect, useState } from 'react';
import {
  canAdminManageAsrAccounts,
  createDefaultAsrAccountQuotas,
  type AsrAccountHealth,
  type AsrAccountPublic,
  type AsrEngineKind,
  type AsrPoolOverview,
  type AsrRoutingConfig,
  type AsrRoutingStrategy,
  type CloudUserPublic,
} from '@douyin-assistant/shared';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { cloudAdminApi } from '../api';
import { ConfirmActionModal, type ConfirmActionRequest } from './ConfirmActionModal';

interface AsrQuotaMonitorTabProps {
  currentUser: CloudUserPublic;
  onNotify: (msg: string, err?: boolean) => void;
}

interface AccountFormState {
  editingId: string | null;
  name: string;
  appId: string;
  secretId: string;
  secretIdMasked?: string;
  secretKey: string;
  priority: string;
  enabled: boolean;
  flashEnabled: boolean;
  recFileEnabled: boolean;
  flashMonthlyFreeHours: string;
  flashExtraPackHours: string;
  recFileMonthlyFreeHours: string;
  recFileExtraPackHours: string;
  notes: string;
}

interface RoutingFormDraft {
  strategy: AsrRoutingStrategy;
  warningThresholdPct: string;
  reserveBufferSec: string;
  maxSessionDurationMin: string;
  autoStopSilenceMin: string;
}

interface CalibrateFormState {
  accountId: string;
  accountName: string;
  flashManualOffsetHours: string;
  recFileManualOffsetHours: string;
  flashExtraPackHours: string;
  recFileExtraPackHours: string;
  resetExhausted: boolean;
  resetAuthError: boolean;
}

interface TestFeedback {
  engine: AsrEngineKind;
  ok: boolean;
  latencyMs: number;
  errorCode?: string;
  errorMessage?: string;
  testedAt: number;
}

const HEALTH_META: Record<AsrAccountHealth, { label: string; tagClass: string }> = {
  healthy: { label: '正常', tagClass: 'ok' },
  warning: { label: '预警', tagClass: 'amber' },
  exhausted: { label: '已熔断', tagClass: 'danger' },
  auth_error: { label: '密钥异常', tagClass: 'danger' },
  disabled: { label: '已停用', tagClass: '' },
};

const STRATEGY_OPTIONS: Array<{ value: AsrRoutingStrategy; label: string }> = [
  { value: 'priority_cascade', label: '优先级顺延（优先主账号，耗尽自动切换下一个）' },
  { value: 'flash_first_round_robin', label: '极速版优先轮询（均衡消耗各账号 5h 极速额度）' },
  { value: 'balanced_round_robin', label: '均衡轮询（多账号分摊负载与额度）' },
];

function formatHours(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  return `${(safe / 3600).toFixed(2)}h`;
}

function formatSecondsText(sec: number): string {
  const safe = Math.max(0, Math.round(Number.isFinite(sec) ? sec : 0));
  if (safe < 60) return `${safe}s`;
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return s > 0 ? `${m}m ${s}s` : `${m}m`;
}

function secToHoursInput(sec: number): string {
  return String(Number((Math.max(0, sec) / 3600).toFixed(3)));
}

function hoursInputToSec(raw: string): number | undefined {
  const num = Number(raw.trim());
  if (!Number.isFinite(num) || num < 0) return undefined;
  return Math.round(num * 3600);
}

function parseClampedInt(raw: string, fallback: number, min: number, max?: number): number {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return fallback;
  let rounded = Math.round(num);
  if (rounded < min) rounded = min;
  if (max !== undefined && rounded > max) rounded = max;
  return rounded;
}

function routingToDraft(cfg: AsrRoutingConfig): RoutingFormDraft {
  return {
    strategy: cfg.strategy,
    warningThresholdPct: String(cfg.warningThresholdPct),
    reserveBufferSec: String(cfg.reserveBufferSec),
    maxSessionDurationMin: String(cfg.maxSessionDurationMin),
    autoStopSilenceMin: String(cfg.autoStopSilenceMin),
  };
}

function createEmptyAccountForm(nextPriority: number): AccountFormState {
  const defaults = createDefaultAsrAccountQuotas();
  return {
    editingId: null,
    name: '',
    appId: '',
    secretId: '',
    secretKey: '',
    priority: String(Math.max(1, Math.round(nextPriority))),
    enabled: true,
    flashEnabled: true,
    recFileEnabled: true,
    flashMonthlyFreeHours: secToHoursInput(defaults.flashMonthlyFreeSec),
    flashExtraPackHours: secToHoursInput(defaults.flashExtraPackSec),
    recFileMonthlyFreeHours: secToHoursInput(defaults.recFileMonthlyFreeSec),
    recFileExtraPackHours: secToHoursInput(defaults.recFileExtraPackSec),
    notes: '',
  };
}

function accountToForm(acc: AsrAccountPublic): AccountFormState {
  return {
    editingId: acc.id,
    name: acc.name,
    appId: acc.appId,
    secretId: '',
    secretIdMasked: acc.secretIdMasked,
    secretKey: '',
    priority: String(acc.priority),
    enabled: acc.enabled,
    flashEnabled: acc.engines.flash,
    recFileEnabled: acc.engines.recFile,
    flashMonthlyFreeHours: secToHoursInput(acc.quotas.flashMonthlyFreeSec),
    flashExtraPackHours: secToHoursInput(acc.quotas.flashExtraPackSec),
    recFileMonthlyFreeHours: secToHoursInput(acc.quotas.recFileMonthlyFreeSec),
    recFileExtraPackHours: secToHoursInput(acc.quotas.recFileExtraPackSec),
    notes: acc.notes || '',
  };
}

export function AsrQuotaMonitorTab({ currentUser, onNotify }: AsrQuotaMonitorTabProps) {
  const [overview, setOverview] = useState<AsrPoolOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [routingDraft, setRoutingDraft] = useState<RoutingFormDraft | null>(null);
  const [savingRouting, setSavingRouting] = useState(false);
  const [accountForm, setAccountForm] = useState<AccountFormState | null>(null);
  const [savingAccount, setSavingAccount] = useState(false);
  const [calibrateForm, setCalibrateForm] = useState<CalibrateFormState | null>(null);
  const [savingCalibrate, setSavingCalibrate] = useState(false);
  const [testingKey, setTestingKey] = useState<string | null>(null);
  const [togglingIds, setTogglingIds] = useState<Record<string, boolean>>({});
  const [testFeedbackById, setTestFeedbackById] = useState<Record<string, TestFeedback>>({});
  const [confirmRequest, setConfirmRequest] = useState<ConfirmActionRequest | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const canManage = canAdminManageAsrAccounts(currentUser);

  const loadOverview = useCallback(async () => {
    if (!canManage) return;
    setLoading(true);
    try {
      const res = await cloudAdminApi.getAsrOverview(50);
      if (res.ok && res.overview) {
        setOverview(res.overview);
        setRoutingDraft(routingToDraft(res.overview.routing));
      } else {
        onNotify(res.error || '读取腾讯云 ASR 池状态失败', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '读取腾讯云 ASR 池状态失败', true);
    } finally {
      setLoading(false);
    }
  }, [canManage, onNotify]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  if (!canManage) {
    return (
      <div className="card">
        <strong>无权访问腾讯云 ASR 多账号与额度配置</strong>
        <div className="muted">请联系超级管理员在“员工账号管理”中开启“管理腾讯云ASR多账号与额度”权限。</div>
      </div>
    );
  }

  const summary = overview?.summary;
  const accounts = overview?.accounts || [];
  const recentLogs = overview?.recentLogs || [];

  const handleSaveRouting = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!routingDraft) return;
    const base = overview?.routing;
    const parsedRouting: AsrRoutingConfig = {
      strategy: routingDraft.strategy,
      warningThresholdPct: parseClampedInt(
        routingDraft.warningThresholdPct,
        base?.warningThresholdPct ?? 85,
        1,
        100,
      ),
      reserveBufferSec: parseClampedInt(
        routingDraft.reserveBufferSec,
        base?.reserveBufferSec ?? 60,
        0,
      ),
      maxSessionDurationMin: parseClampedInt(
        routingDraft.maxSessionDurationMin,
        base?.maxSessionDurationMin ?? 180,
        1,
      ),
      autoStopSilenceMin: parseClampedInt(
        routingDraft.autoStopSilenceMin,
        base?.autoStopSilenceMin ?? 10,
        1,
      ),
    };
    setRoutingDraft(routingToDraft(parsedRouting));
    setSavingRouting(true);
    try {
      const res = await cloudAdminApi.updateAsrRouting(parsedRouting);
      if (res.ok && res.overview) {
        setOverview(res.overview);
        setRoutingDraft(routingToDraft(res.overview.routing));
        onNotify('已保存 ASR 多账号调度策略与录屏自动停录保护参数');
      } else {
        onNotify(res.error || '保存调度配置失败', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '保存调度配置失败', true);
    } finally {
      setSavingRouting(false);
    }
  };

  const handleSaveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accountForm) return;
    const priority = parseClampedInt(accountForm.priority, 1, 1);
    const flashMonthlyFreeSec = hoursInputToSec(accountForm.flashMonthlyFreeHours);
    const flashExtraPackSec = hoursInputToSec(accountForm.flashExtraPackHours);
    const recFileMonthlyFreeSec = hoursInputToSec(accountForm.recFileMonthlyFreeHours);
    const recFileExtraPackSec = hoursInputToSec(accountForm.recFileExtraPackHours);

    if (
      flashMonthlyFreeSec === undefined ||
      flashExtraPackSec === undefined ||
      recFileMonthlyFreeSec === undefined ||
      recFileExtraPackSec === undefined
    ) {
      onNotify('请填写合法的非负小时数额度', true);
      return;
    }

    const quotas = {
      flashMonthlyFreeSec,
      flashExtraPackSec,
      recFileMonthlyFreeSec,
      recFileExtraPackSec,
    };

    setSavingAccount(true);
    try {
      if (accountForm.editingId) {
        const payload: Parameters<typeof cloudAdminApi.updateAsrAccount>[1] = {
          name: accountForm.name.trim(),
          appId: accountForm.appId.trim(),
          priority,
          enabled: accountForm.enabled,
          engines: {
            flash: accountForm.flashEnabled,
            recFile: accountForm.recFileEnabled,
          },
          quotas,
          notes: accountForm.notes.trim(),
        };
        const trimmedSecretId = accountForm.secretId.trim();
        if (trimmedSecretId) {
          payload.secretId = trimmedSecretId;
        }
        const trimmedSecretKey = accountForm.secretKey.trim();
        if (trimmedSecretKey) {
          payload.secretKey = trimmedSecretKey;
        }
        const res = await cloudAdminApi.updateAsrAccount(accountForm.editingId, payload);
        if (res.ok && res.overview) {
          setOverview(res.overview);
          setAccountForm(null);
          onNotify(`已更新腾讯云 ASR 账号「${res.account?.name || payload.name}」`);
        } else {
          onNotify(res.error || '更新 ASR 账号失败', true);
        }
      } else {
        const res = await cloudAdminApi.createAsrAccount({
          name: accountForm.name.trim(),
          appId: accountForm.appId.trim(),
          secretId: accountForm.secretId.trim(),
          secretKey: accountForm.secretKey.trim(),
          priority,
          enabled: accountForm.enabled,
          engines: {
            flash: accountForm.flashEnabled,
            recFile: accountForm.recFileEnabled,
          },
          quotas,
          notes: accountForm.notes.trim() || undefined,
        });
        if (res.ok && res.overview) {
          setOverview(res.overview);
          setAccountForm(null);
          onNotify(`已新增腾讯云 ASR 账号「${res.account?.name || accountForm.name}」`);
        } else {
          onNotify(res.error || '新增 ASR 账号失败', true);
        }
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '保存 ASR 账号失败', true);
    } finally {
      setSavingAccount(false);
    }
  };

  const handleToggleEnabled = async (acc: AsrAccountPublic) => {
    if (togglingIds[acc.id]) return;
    setTogglingIds((prev) => ({ ...prev, [acc.id]: true }));
    try {
      const res = await cloudAdminApi.updateAsrAccount(acc.id, { enabled: !acc.enabled });
      if (res.ok && res.overview) {
        setOverview(res.overview);
        onNotify(`已${acc.enabled ? '停用' : '启用'}账号「${acc.name}」`);
      } else {
        onNotify(res.error || '切换账号状态失败', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '切换账号状态失败', true);
    } finally {
      setTogglingIds((prev) => {
        const next = { ...prev };
        delete next[acc.id];
        return next;
      });
    }
  };

  const handleTestAccount = async (acc: AsrAccountPublic, engine: AsrEngineKind) => {
    const key = `${acc.id}:${engine}`;
    setTestingKey(key);
    try {
      const res = await cloudAdminApi.testAsrAccount(acc.id, engine);
      if (res.overview) {
        setOverview(res.overview);
      }
      if (res.ok && res.result) {
        setTestFeedbackById((prev) => ({
          ...prev,
          [acc.id]: {
            ...res.result!,
            testedAt: Date.now(),
          },
        }));
        const engineLabel = engine === 'flash' ? '极速版' : '标准版';
        if (res.result.ok) {
          onNotify(`账号「${acc.name}」${engineLabel}测试通过（耗时 ${res.result.latencyMs}ms）`);
        } else {
          onNotify(
            `账号「${acc.name}」${engineLabel}测试失败：${res.result.errorMessage || res.result.errorCode || '未知错误'}`,
            true,
          );
        }
      } else {
        onNotify(res.error || '连通性测试失败', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '连通性测试失败', true);
    } finally {
      setTestingKey(null);
    }
  };

  const handleSaveCalibrate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!calibrateForm) return;
    const flashManualOffsetSec = hoursInputToSec(calibrateForm.flashManualOffsetHours);
    const recFileManualOffsetSec = hoursInputToSec(calibrateForm.recFileManualOffsetHours);
    const flashExtraPackSec = hoursInputToSec(calibrateForm.flashExtraPackHours);
    const recFileExtraPackSec = hoursInputToSec(calibrateForm.recFileExtraPackHours);

    if (
      flashManualOffsetSec === undefined ||
      recFileManualOffsetSec === undefined ||
      flashExtraPackSec === undefined ||
      recFileExtraPackSec === undefined
    ) {
      onNotify('请输入合法的非负小时数', true);
      return;
    }

    setSavingCalibrate(true);
    try {
      const res = await cloudAdminApi.calibrateAsrAccount(calibrateForm.accountId, {
        flashManualOffsetSec,
        recFileManualOffsetSec,
        flashExtraPackSec,
        recFileExtraPackSec,
        resetExhausted: calibrateForm.resetExhausted,
        resetAuthError: calibrateForm.resetAuthError,
      });
      if (res.ok && res.overview) {
        setOverview(res.overview);
        setCalibrateForm(null);
        onNotify(`已校准账号「${calibrateForm.accountName}」额度与状态`);
      } else {
        onNotify(res.error || '校准失败', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '校准失败', true);
    } finally {
      setSavingCalibrate(false);
    }
  };

  const requestDeleteAccount = (acc: AsrAccountPublic) => {
    setConfirmRequest({
      title: `删除腾讯云 ASR 账号「${acc.name}」`,
      subtitle: '此操作不可恢复，将从语音识别账号池中移除该凭证',
      warning: '删除后，进行中或后续的直播录音切片将不再调度该账号；请确保池内仍有其他可用账号。',
      details: [
        `AppID：${acc.appId}`,
        `SecretId：${acc.secretIdMasked}`,
        `极速版剩余 ${formatHours(acc.flashRemainingSec)} / 标准版剩余 ${formatHours(acc.recFileRemainingSec)}`,
      ],
      ackLabel: '我已确认不再使用该腾讯云 ASR 账号并执行删除',
      confirmLabel: '确认删除账号',
      onConfirm: async () => {
        setConfirmBusy(true);
        try {
          const res = await cloudAdminApi.deleteAsrAccount(acc.id);
          if (res.ok && res.overview) {
            setOverview(res.overview);
            onNotify(`已删除腾讯云 ASR 账号「${acc.name}」`);
          } else {
            onNotify(res.error || '删除失败', true);
          }
        } catch (err) {
          onNotify(err instanceof Error ? err.message : '删除 ASR 账号失败', true);
        } finally {
          setConfirmBusy(false);
        }
      },
    });
  };

  const poolTag =
    summary?.poolStatus === 'available'
      ? { label: '池状态正常', cls: 'ok' }
      : summary?.poolStatus === 'warning'
        ? { label: '池额度预警', cls: 'amber' }
        : { label: '池额度耗尽', cls: 'danger' };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* KPI Summary Strip */}
      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="between">
            <span className="muted">当前计费周期</span>
            {summary && <span className={`tag ${poolTag.cls}`}>{poolTag.label}</span>}
          </div>
          <div className="kpi-num">{overview?.monthKey || '-'}</div>
          <div className="muted">自然月（东八区）自动重置免费额度</div>
        </div>

        <div className="kpi-card">
          <div className="muted">全池剩余总时长</div>
          <div className="kpi-num">{summary ? formatHours(summary.totalRemainingSec) : '-'}</div>
          <div className="muted tabular-nums">
            极速版剩余 {summary ? formatHours(summary.totalFlashRemainingSec) : '-'} · 标准版剩余{' '}
            {summary ? formatHours(summary.totalRecFileRemainingSec) : '-'}
          </div>
        </div>

        <div className="kpi-card">
          <div className="muted">本月累计已用 / 今日已用</div>
          <div className="kpi-num">
            {summary ? formatHours(summary.totalUsedSecThisMonth) : '-'}
          </div>
          <div className="muted tabular-nums">
            今日已用 {summary ? formatHours(summary.todayUsedSec) : '-'}
          </div>
        </div>

        <div className="kpi-card">
          <div className="muted">账号健康状态分布</div>
          <div className="kpi-num">
            {summary ? `${summary.enabledAccounts} / ${summary.totalAccounts}` : '-'}
          </div>
          <div className="row wrap" style={{ gap: 4, marginTop: 4 }}>
            <span className="tag ok">可用 {summary?.healthyAccounts ?? 0}</span>
            <span className="tag amber">预警 {summary?.warningAccounts ?? 0}</span>
            <span className="tag danger">熔断 {summary?.exhaustedAccounts ?? 0}</span>
            <span className="tag danger">异常 {summary?.authErrorAccounts ?? 0}</span>
          </div>
        </div>
      </div>

      {/* Global Routing & Auto-Stop Guard */}
      {routingDraft && (
        <form className="card" onSubmit={(e) => void handleSaveRouting(e)}>
          <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
            <div className="row" style={{ gap: 8 }}>
              <SlidersHorizontal size={16} />
              <strong>全局调度策略与录屏自动停录保护</strong>
            </div>
            <button className="btn primary" type="submit" disabled={savingRouting}>
              {savingRouting ? '保存中...' : '保存调度与保护参数'}
            </button>
          </div>
          <div className="asr-routing-grid">
            <label className="field-label">
              <span>多账号调度策略</span>
              <select
                className="select"
                value={routingDraft.strategy}
                onChange={(e) =>
                  setRoutingDraft({
                    ...routingDraft,
                    strategy: e.target.value as AsrRoutingStrategy,
                  })
                }
              >
                {STRATEGY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field-label">
              <span>预警阈值 (%)</span>
              <input
                className="input"
                type="number"
                min={1}
                max={100}
                value={routingDraft.warningThresholdPct}
                onChange={(e) =>
                  setRoutingDraft({
                    ...routingDraft,
                    warningThresholdPct: e.target.value,
                  })
                }
                onBlur={() =>
                  setRoutingDraft((prev) =>
                    prev
                      ? {
                          ...prev,
                          warningThresholdPct: String(
                            parseClampedInt(
                              prev.warningThresholdPct,
                              overview?.routing.warningThresholdPct ?? 85,
                              1,
                              100,
                            ),
                          ),
                        }
                      : prev,
                  )
                }
              />
            </label>
            <label className="field-label">
              <span>保留缓冲时长 (秒)</span>
              <input
                className="input"
                type="number"
                min={0}
                value={routingDraft.reserveBufferSec}
                onChange={(e) =>
                  setRoutingDraft({
                    ...routingDraft,
                    reserveBufferSec: e.target.value,
                  })
                }
                onBlur={() =>
                  setRoutingDraft((prev) =>
                    prev
                      ? {
                          ...prev,
                          reserveBufferSec: String(
                            parseClampedInt(
                              prev.reserveBufferSec,
                              overview?.routing.reserveBufferSec ?? 60,
                              0,
                            ),
                          ),
                        }
                      : prev,
                  )
                }
              />
            </label>
            <label className="field-label">
              <span>单场最长录屏上限 (分钟)</span>
              <input
                className="input"
                type="number"
                min={1}
                value={routingDraft.maxSessionDurationMin}
                onChange={(e) =>
                  setRoutingDraft({
                    ...routingDraft,
                    maxSessionDurationMin: e.target.value,
                  })
                }
                onBlur={() =>
                  setRoutingDraft((prev) =>
                    prev
                      ? {
                          ...prev,
                          maxSessionDurationMin: String(
                            parseClampedInt(
                              prev.maxSessionDurationMin,
                              overview?.routing.maxSessionDurationMin ?? 180,
                              1,
                            ),
                          ),
                        }
                      : prev,
                  )
                }
              />
            </label>
            <label className="field-label">
              <span>连续静音自动停录 (分钟)</span>
              <input
                className="input"
                type="number"
                min={1}
                value={routingDraft.autoStopSilenceMin}
                onChange={(e) =>
                  setRoutingDraft({
                    ...routingDraft,
                    autoStopSilenceMin: e.target.value,
                  })
                }
                onBlur={() =>
                  setRoutingDraft((prev) =>
                    prev
                      ? {
                          ...prev,
                          autoStopSilenceMin: String(
                            parseClampedInt(
                              prev.autoStopSilenceMin,
                              overview?.routing.autoStopSilenceMin ?? 10,
                              1,
                            ),
                          ),
                        }
                      : prev,
                  )
                }
              />
            </label>
          </div>
        </form>
      )}

      {/* Accounts Section */}
      <div className="card">
        <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div>
            <strong>腾讯云 ASR 多账号池 ({accounts.length} 个账号)</strong>
            <div className="muted">
              每个腾讯云账号每月通常含极速版 5 小时（flash）与标准版 10 小时（rec_file）免费额度；系统按调度策略自动切换并永不回显 SecretKey 明文。
            </div>
          </div>
          <div className="row wrap">
            <button
              type="button"
              className="btn"
              onClick={() => void loadOverview()}
              disabled={loading}
            >
              <RefreshCw size={14} />
              {loading ? '刷新中...' : '刷新状态'}
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => setAccountForm(createEmptyAccountForm(accounts.length + 1))}
            >
              <Plus size={14} />
              新增腾讯云 ASR 账号
            </button>
          </div>
        </div>

        {/* Add / Edit Inline Panel */}
        {accountForm && (
          <form className="subbox editing" onSubmit={(e) => void handleSaveAccount(e)}>
            <div className="between">
              <strong>
                {accountForm.editingId ? `编辑 ASR 账号：${accountForm.name}` : '新增腾讯云 ASR 账号'}
              </strong>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setAccountForm(null)}
                aria-label="关闭账号表单"
              >
                <X size={15} />
              </button>
            </div>

            <div className="grid-3">
              <label className="field-label">
                <span>账号名称 *</span>
                <input
                  className="input"
                  placeholder="如：主账号-旗舰店A"
                  value={accountForm.name}
                  onChange={(e) => setAccountForm({ ...accountForm, name: e.target.value })}
                  required
                />
              </label>
              <label className="field-label">
                <span>腾讯云 AppId *</span>
                <input
                  className="input"
                  placeholder="如：1300000000"
                  value={accountForm.appId}
                  onChange={(e) => setAccountForm({ ...accountForm, appId: e.target.value })}
                  required
                />
                <span className="muted" style={{ fontSize: 11, lineHeight: 1.4 }}>
                  在腾讯云「账号信息」(console.cloud.tencent.com/developer) 查看 10 位数字 APPID（通常 125/13x 开头，注意不是 1000 开头的 12 位账号 ID）
                </span>
                {/^1000\d{8}$/.test(accountForm.appId.trim()) && (
                  <span className="tone-amber" style={{ fontSize: 11, lineHeight: 1.4, fontWeight: 500 }}>
                    ⚠️ 当前输入像 12 位「账号 ID (UIN)」，极速版需要 10 位「APPID」（通常 125/13x 开头），请前往腾讯云账号信息页核对！
                  </span>
                )}
              </label>
              <label className="field-label">
                <span>优先级（数字越小越优先）</span>
                <input
                  className="input"
                  type="number"
                  min={1}
                  value={accountForm.priority}
                  onChange={(e) =>
                    setAccountForm({
                      ...accountForm,
                      priority: e.target.value,
                    })
                  }
                  onBlur={() =>
                    setAccountForm((prev) =>
                      prev
                        ? {
                            ...prev,
                            priority: String(parseClampedInt(prev.priority, 1, 1)),
                          }
                        : prev,
                    )
                  }
                />
              </label>
              <label className="field-label">
                <span>
                  SecretId{' '}
                  {accountForm.editingId
                    ? `(当前：${accountForm.secretIdMasked || '已配置'}，留空保持不变)`
                    : '*'}
                </span>
                <input
                  className="input"
                  placeholder={
                    accountForm.editingId
                      ? `当前：${accountForm.secretIdMasked || ''}，留空保持不变`
                      : 'AKID...'
                  }
                  value={accountForm.secretId}
                  onChange={(e) => setAccountForm({ ...accountForm, secretId: e.target.value })}
                  required={!accountForm.editingId}
                />
              </label>
              <label className="field-label">
                <span>SecretKey {accountForm.editingId ? '(留空保持原密钥不变)' : '*'}</span>
                <input
                  className="input"
                  type="password"
                  autoComplete="new-password"
                  placeholder={accountForm.editingId ? '留空保持原密钥不变' : '请输入腾讯云 SecretKey'}
                  value={accountForm.secretKey}
                  onChange={(e) => setAccountForm({ ...accountForm, secretKey: e.target.value })}
                  required={!accountForm.editingId}
                />
              </label>
              <label className="field-label">
                <span>备注</span>
                <input
                  className="input"
                  placeholder="如：个人实名号 / 企业号"
                  value={accountForm.notes}
                  onChange={(e) => setAccountForm({ ...accountForm, notes: e.target.value })}
                />
              </label>
            </div>

            <div className="asr-quota-inputs-grid">
              <label className="field-label">
                <span>极速版月免费额度 (小时)</span>
                <input
                  className="input"
                  type="number"
                  step="0.1"
                  min={0}
                  value={accountForm.flashMonthlyFreeHours}
                  onChange={(e) =>
                    setAccountForm({ ...accountForm, flashMonthlyFreeHours: e.target.value })
                  }
                />
              </label>
              <label className="field-label">
                <span>极速版加购资源包 (小时)</span>
                <input
                  className="input"
                  type="number"
                  step="0.1"
                  min={0}
                  value={accountForm.flashExtraPackHours}
                  onChange={(e) =>
                    setAccountForm({ ...accountForm, flashExtraPackHours: e.target.value })
                  }
                />
              </label>
              <label className="field-label">
                <span>标准版月免费额度 (小时)</span>
                <input
                  className="input"
                  type="number"
                  step="0.1"
                  min={0}
                  value={accountForm.recFileMonthlyFreeHours}
                  onChange={(e) =>
                    setAccountForm({ ...accountForm, recFileMonthlyFreeHours: e.target.value })
                  }
                />
              </label>
              <label className="field-label">
                <span>标准版加购资源包 (小时)</span>
                <input
                  className="input"
                  type="number"
                  step="0.1"
                  min={0}
                  value={accountForm.recFileExtraPackHours}
                  onChange={(e) =>
                    setAccountForm({ ...accountForm, recFileExtraPackHours: e.target.value })
                  }
                />
              </label>
            </div>

            <div className="between" style={{ flexWrap: 'wrap', gap: 10 }}>
              <div className="row wrap" style={{ gap: 14 }}>
                <label className="row" style={{ gap: 6 }}>
                  <input
                    type="checkbox"
                    checked={accountForm.enabled}
                    onChange={(e) =>
                      setAccountForm({ ...accountForm, enabled: e.target.checked })
                    }
                  />
                  <span>启用该账号</span>
                </label>
                <label className="row" style={{ gap: 6 }}>
                  <input
                    type="checkbox"
                    checked={accountForm.flashEnabled}
                    onChange={(e) =>
                      setAccountForm({ ...accountForm, flashEnabled: e.target.checked })
                    }
                  />
                  <span>启用极速版 (flash)</span>
                </label>
                <label className="row" style={{ gap: 6 }}>
                  <input
                    type="checkbox"
                    checked={accountForm.recFileEnabled}
                    onChange={(e) =>
                      setAccountForm({ ...accountForm, recFileEnabled: e.target.checked })
                    }
                  />
                  <span>启用标准版 (rec_file)</span>
                </label>
              </div>
              <div className="row">
                <button
                  type="button"
                  className="btn"
                  onClick={() => setAccountForm(null)}
                  disabled={savingAccount}
                >
                  取消
                </button>
                <button type="submit" className="btn primary" disabled={savingAccount}>
                  {savingAccount
                    ? '保存中...'
                    : accountForm.editingId
                      ? '保存修改'
                      : '添加账号'}
                </button>
              </div>
            </div>
          </form>
        )}

        {accounts.length === 0 ? (
          <div className="subbox">
            <div className="muted">
              暂未配置腾讯云 ASR 账号。点击右上角「新增腾讯云 ASR 账号」添加 1 个或多个账号即可开启插件端直播录音转写。
            </div>
          </div>
        ) : (
          <div className="asr-account-grid">
            {accounts.map((acc) => {
              const healthMeta = HEALTH_META[acc.health] || HEALTH_META.healthy;
              const flashPct = Math.max(0, Math.min(100, acc.flashUsagePct));
              const recPct = Math.max(0, Math.min(100, acc.recFileUsagePct));
              const feedback = testFeedbackById[acc.id];
              const isTestingFlash = testingKey === `${acc.id}:flash`;
              const isTestingRec = testingKey === `${acc.id}:rec_file`;

              return (
                <div key={acc.id} className="asr-account-card">
                  <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                    <div className="row wrap" style={{ gap: 8 }}>
                      <strong style={{ fontSize: 14 }}>{acc.name}</strong>
                      <span className="tag">优先级 #{acc.priority}</span>
                      <span className={`tag ${healthMeta.tagClass}`}>{healthMeta.label}</span>
                      <span className="tag">AppID: {acc.appId}</span>
                      <span className="tag">
                        <KeyRound size={11} />
                        {acc.secretIdMasked}
                      </span>
                      <span className={`tag ${acc.hasSecretKey ? 'ok' : 'danger'}`}>
                        {acc.hasSecretKey ? '已配置密钥' : '未配置密钥'}
                      </span>
                    </div>
                    <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={acc.enabled}
                        disabled={Boolean(togglingIds[acc.id])}
                        onChange={() => void handleToggleEnabled(acc)}
                      />
                      <span>{acc.enabled ? '已启用' : '已停用'}</span>
                    </label>
                  </div>

                  {acc.notes && <div className="muted">备注：{acc.notes}</div>}

                  {/* Dual Engine Live Progress Bars */}
                  <div className="asr-engine-bars">
                    <div className="asr-engine-bar-box">
                      <div className="between" style={{ fontSize: 11.5 }}>
                        <div className="row" style={{ gap: 6 }}>
                          <strong>极速版 (flash)</strong>
                          {!acc.engines.flash && <span className="tag">未启用</span>}
                          {acc.monthly.flashExhausted && <span className="tag danger">已熔断</span>}
                        </div>
                        <span className="muted tabular-nums">
                          已用 {formatHours(acc.flashUsedTotalSec)} / 总额{' '}
                          {formatHours(acc.flashTotalSec)} · 剩余{' '}
                          <strong>{formatHours(acc.flashRemainingSec)}</strong> ({flashPct.toFixed(1)}%)
                        </span>
                      </div>
                      <div className="asr-progress-track">
                        <div
                          className={`asr-progress-fill ${
                            acc.monthly.flashExhausted || flashPct >= 95
                              ? 'danger'
                              : flashPct >= (overview?.routing.warningThresholdPct ?? 85)
                                ? 'amber'
                                : 'ok'
                          }`}
                          style={{ width: `${flashPct}%` }}
                        />
                      </div>
                    </div>

                    <div className="asr-engine-bar-box">
                      <div className="between" style={{ fontSize: 11.5 }}>
                        <div className="row" style={{ gap: 6 }}>
                          <strong>标准版 (rec_file)</strong>
                          {!acc.engines.recFile && <span className="tag">未启用</span>}
                          {acc.monthly.recFileExhausted && <span className="tag danger">已熔断</span>}
                        </div>
                        <span className="muted tabular-nums">
                          已用 {formatHours(acc.recFileUsedTotalSec)} / 总额{' '}
                          {formatHours(acc.recFileTotalSec)} · 剩余{' '}
                          <strong>{formatHours(acc.recFileRemainingSec)}</strong> ({recPct.toFixed(1)}%)
                        </span>
                      </div>
                      <div className="asr-progress-track">
                        <div
                          className={`asr-progress-fill ${
                            acc.monthly.recFileExhausted || recPct >= 95
                              ? 'danger'
                              : recPct >= (overview?.routing.warningThresholdPct ?? 85)
                                ? 'amber'
                                : 'ok'
                          }`}
                          style={{ width: `${recPct}%` }}
                        />
                      </div>
                    </div>
                  </div>

                  {(acc.monthly.authError || acc.monthly.lastError) && (
                    <div className="asr-error-banner">
                      <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2 }} />
                      <div>
                        {acc.monthly.authError && (
                          <div>
                            <strong>鉴权异常：</strong>
                            {acc.monthly.authError}
                          </div>
                        )}
                        {acc.monthly.lastError && (
                          <div>
                            <strong>最近错误 ({acc.monthly.lastError.engine})：</strong>[
                            {acc.monthly.lastError.code}] {acc.monthly.lastError.message} ·{' '}
                            {new Date(acc.monthly.lastError.at).toLocaleString('zh-CN')}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {feedback && (
                    <div className={`banner-toast ${feedback.ok ? '' : 'err'}`} style={{ margin: 0 }}>
                      <div className="row" style={{ gap: 6 }}>
                        {feedback.ok ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
                        <span>
                          {feedback.engine === 'flash' ? '极速版' : '标准版'}测试
                          {feedback.ok
                            ? `通过 · 耗时 ${feedback.latencyMs}ms`
                            : `失败 · [${feedback.errorCode || 'ERR'}] ${feedback.errorMessage || '请检查凭证'}`}
                        </span>
                      </div>
                      <span className="muted">
                        {new Date(feedback.testedAt).toLocaleTimeString('zh-CN')}
                      </span>
                    </div>
                  )}

                  <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
                    <div className="row wrap" style={{ gap: 6 }}>
                      <button
                        type="button"
                        className="btn"
                        disabled={testingKey !== null}
                        onClick={() => void handleTestAccount(acc, 'flash')}
                      >
                        <Activity size={13} />
                        {isTestingFlash ? '测试中...' : '测试极速版'}
                      </button>
                      <button
                        type="button"
                        className="btn"
                        disabled={testingKey !== null}
                        onClick={() => void handleTestAccount(acc, 'rec_file')}
                      >
                        <Activity size={13} />
                        {isTestingRec ? '测试中...' : '测试标准版'}
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() =>
                          setCalibrateForm({
                            accountId: acc.id,
                            accountName: acc.name,
                            flashManualOffsetHours: secToHoursInput(acc.monthly.flashManualOffsetSec),
                            recFileManualOffsetHours: secToHoursInput(
                              acc.monthly.recFileManualOffsetSec,
                            ),
                            flashExtraPackHours: secToHoursInput(acc.quotas.flashExtraPackSec),
                            recFileExtraPackHours: secToHoursInput(acc.quotas.recFileExtraPackSec),
                            resetExhausted:
                              acc.monthly.flashExhausted || acc.monthly.recFileExhausted,
                            resetAuthError: Boolean(acc.monthly.authError),
                          })
                        }
                      >
                        <Wrench size={13} />
                        手动校准/解熔断
                      </button>
                    </div>
                    <div className="row wrap" style={{ gap: 6 }}>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => setAccountForm(accountToForm(acc))}
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        className="btn danger"
                        onClick={() => requestDeleteAccount(acc)}
                      >
                        <Trash2 size={13} />
                        删除
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Recent Usage & Failover Logs */}
      <div className="card">
        <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
          <strong>最近识别流水与故障转移记录 ({recentLogs.length} 条)</strong>
          <span className="muted">自动记录每次切片转写的计费时长、耗时与多账号 Failover 轨迹</span>
        </div>
        {recentLogs.length === 0 ? (
          <div className="muted">暂无识别调用流水</div>
        ) : (
          <div className="table-scroll" tabIndex={0} role="region" aria-label="ASR调用流水">
            <table className="tbl">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>操作员</th>
                  <th>模式</th>
                  <th>调度账号与引擎</th>
                  <th>计费时长</th>
                  <th>耗时</th>
                  <th>状态</th>
                  <th>故障转移 / 备注</th>
                </tr>
              </thead>
              <tbody>
                {recentLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="muted" style={{ whiteSpace: 'nowrap' }}>
                      {new Date(log.timestamp).toLocaleString('zh-CN', { hour12: false })}
                    </td>
                    <td>{log.displayName}</td>
                    <td>
                      <span className={`tag ${log.mode === 'own_review' ? 'ok' : 'q'}`}>
                        {log.mode === 'own_review' ? '自家复盘' : '同行拆解'}
                      </span>
                    </td>
                    <td>
                      <strong>{log.accountName}</strong>{' '}
                      <span className="tag">
                        {log.engine === 'flash' ? '极速版' : '标准版'}
                      </span>
                    </td>
                    <td className="tabular-nums">{formatSecondsText(log.audioDurationSec)}</td>
                    <td className="tabular-nums">{log.latencyMs}ms</td>
                    <td>
                      <span className={`tag ${log.ok ? 'ok' : 'danger'}`}>
                        {log.ok ? '成功' : log.errorCode || '失败'}
                      </span>
                    </td>
                    <td>
                      <div className="row wrap" style={{ gap: 4 }}>
                        {log.failoverCount > 0 && (
                          <span className="tag amber">切换 {log.failoverCount} 次</span>
                        )}
                        {log.failoverReason && (
                          <span className="muted">{log.failoverReason}</span>
                        )}
                        {!log.ok && log.errorMessage && (
                          <span className="tone-danger">{log.errorMessage}</span>
                        )}
                        {log.ok && log.failoverCount === 0 && !log.failoverReason && (
                          <span className="muted">-</span>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Calibrate Modal */}
      {calibrateForm && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.currentTarget === e.target && !savingCalibrate) setCalibrateForm(null);
          }}
        >
          <form
            className="modal-card"
            style={{ width: 'min(520px, 100%)' }}
            onSubmit={(e) => void handleSaveCalibrate(e)}
          >
            <div className="modal-head">
              <div className="modal-title-group">
                <span className="modal-icon">
                  <Wrench size={17} />
                </span>
                <div>
                  <strong>手动校准额度 / 解除熔断</strong>
                  <span className="muted">{calibrateForm.accountName}（输入小时自动换算为秒）</span>
                </div>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setCalibrateForm(null)}
                disabled={savingCalibrate}
                aria-label="关闭校准弹窗"
              >
                <X size={16} />
              </button>
            </div>

            <div className="grid-2">
              <label className="field-label">
                <span>极速版人工校准已用偏移 (小时)</span>
                <input
                  className="input"
                  type="number"
                  step="0.01"
                  min={0}
                  value={calibrateForm.flashManualOffsetHours}
                  onChange={(e) =>
                    setCalibrateForm({
                      ...calibrateForm,
                      flashManualOffsetHours: e.target.value,
                    })
                  }
                />
              </label>
              <label className="field-label">
                <span>标准版人工校准已用偏移 (小时)</span>
                <input
                  className="input"
                  type="number"
                  step="0.01"
                  min={0}
                  value={calibrateForm.recFileManualOffsetHours}
                  onChange={(e) =>
                    setCalibrateForm({
                      ...calibrateForm,
                      recFileManualOffsetHours: e.target.value,
                    })
                  }
                />
              </label>
              <label className="field-label">
                <span>极速版加购资源包 (小时)</span>
                <input
                  className="input"
                  type="number"
                  step="0.1"
                  min={0}
                  value={calibrateForm.flashExtraPackHours}
                  onChange={(e) =>
                    setCalibrateForm({
                      ...calibrateForm,
                      flashExtraPackHours: e.target.value,
                    })
                  }
                />
              </label>
              <label className="field-label">
                <span>标准版加购资源包 (小时)</span>
                <input
                  className="input"
                  type="number"
                  step="0.1"
                  min={0}
                  value={calibrateForm.recFileExtraPackHours}
                  onChange={(e) =>
                    setCalibrateForm({
                      ...calibrateForm,
                      recFileExtraPackHours: e.target.value,
                    })
                  }
                />
              </label>
            </div>

            <div className="subbox">
              <label className="row" style={{ gap: 8 }}>
                <input
                  type="checkbox"
                  checked={calibrateForm.resetExhausted}
                  onChange={(e) =>
                    setCalibrateForm({ ...calibrateForm, resetExhausted: e.target.checked })
                  }
                />
                <span>解除本月熔断标记（如已加购新资源包后需重新投入调度）</span>
              </label>
              <label className="row" style={{ gap: 8 }}>
                <input
                  type="checkbox"
                  checked={calibrateForm.resetAuthError}
                  onChange={(e) =>
                    setCalibrateForm({ ...calibrateForm, resetAuthError: e.target.checked })
                  }
                />
                <span>清除密钥鉴权异常标记</span>
              </label>
            </div>

            <div className="modal-actions">
              <button
                type="button"
                className="btn"
                onClick={() => setCalibrateForm(null)}
                disabled={savingCalibrate}
              >
                取消
              </button>
              <button type="submit" className="btn primary" disabled={savingCalibrate}>
                {savingCalibrate ? '提交中...' : '保存校准'}
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmActionModal
        request={confirmRequest}
        busy={confirmBusy}
        onClose={() => setConfirmRequest(null)}
      />
    </div>
  );
}
