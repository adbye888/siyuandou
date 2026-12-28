import { formatDateKey } from './presets.js';
import type {
  KpiStatusLevel,
  KpiTargetsConfig,
  OperatorActionEvent,
  OperatorActionType,
  OperatorKpiReportRow,
  OperatorKpiSummary,
  OperatorSessionKpi,
  WorkspaceRoleMode,
} from './types.js';

export const DEFAULT_KPI_TARGETS: KpiTargetsConfig = {
  minOpsPerHour: 20,
  minWarmupsPerHour: 8,
  minRepliesPerHour: 10,
  slackingIdleMinutes: 10,
};

const ACTIVE_OP_TYPES = new Set<OperatorActionType>([
  'warmup_fill',
  'reply_fill',
  'script_fill',
  'reminder_fill',
  'ai_draft',
  'ai_warmup',
  'manual_copy',
]);

export function isActiveOperatorAction(actionType: OperatorActionType): boolean {
  return ACTIVE_OP_TYPES.has(actionType);
}

export function classifyFillActionType(
  source?: string,
  commentId?: string,
  roleMode?: WorkspaceRoleMode,
): OperatorActionType {
  if (source === 'warmup') return 'warmup_fill';
  if (source === 'script') return 'script_fill';
  if (source === 'reminder') return 'reminder_fill';
  if (
    commentId ||
    source === 'faq' ||
    source === 'ai' ||
    source === 'ai-auto' ||
    source === 'ai-auto-send' ||
    source === 'manual'
  ) {
    return roleMode === 'warmup' && !commentId ? 'warmup_fill' : 'reply_fill';
  }
  return roleMode === 'warmup' ? 'warmup_fill' : 'reply_fill';
}

function evaluateStatusLevel(
  onlineMinutes: number,
  totalOps: number,
  opsPerHour: number,
  maxIdleGapMinutes: number,
  slackingAlertCount: number,
  targets: KpiTargetsConfig,
): KpiStatusLevel {
  const slackingThresholdMin = Math.max(2, targets.slackingIdleMinutes || 10);
  if (
    onlineMinutes >= slackingThresholdMin &&
    (totalOps === 0 ||
      maxIdleGapMinutes >= Math.ceil(slackingThresholdMin * 1.5) ||
      slackingAlertCount >= 2 ||
      (onlineMinutes >= 15 && opsPerHour < targets.minOpsPerHour * 0.4))
  ) {
    return 'slacking';
  }
  if (
    slackingAlertCount > 0 ||
    (onlineMinutes >= 15 && opsPerHour < targets.minOpsPerHour * 0.75)
  ) {
    return 'warning';
  }
  if (totalOps >= 5 && opsPerHour >= targets.minOpsPerHour * 1.25) {
    return 'excellent';
  }
  return 'normal';
}

function computeOnlineMinutes(sortedEvents: OperatorActionEvent[]): number {
  if (sortedEvents.length === 0) return 0;
  if (sortedEvents.length === 1) return 1;
  let totalMs = 0;
  for (let i = 1; i < sortedEvents.length; i += 1) {
    const gap = sortedEvents[i].timestamp - sortedEvents[i - 1].timestamp;
    if (gap > 0 && gap <= 5 * 60_000) {
      totalMs += gap;
    } else if (gap > 5 * 60_000 && sortedEvents[i].actionType === 'heartbeat') {
      // Heartbeats arrive intermittently; credit up to 5 min window
      totalMs += 60_000;
    }
  }
  return Math.max(1, Math.round(totalMs / 60_000));
}

function computeIdleGaps(
  sortedEvents: OperatorActionEvent[],
  slackingIdleMinutes: number,
): { maxIdleGapMinutes: number; slackingAlertCount: number } {
  if (sortedEvents.length <= 1) {
    return { maxIdleGapMinutes: 0, slackingAlertCount: 0 };
  }
  const thresholdMs = Math.max(2, slackingIdleMinutes) * 60_000;
  const SPAN_SPLIT_GAP_MS = 15 * 60_000;

  const spans: OperatorActionEvent[][] = [];
  let currentSpan: OperatorActionEvent[] = [sortedEvents[0]];
  for (let i = 1; i < sortedEvents.length; i += 1) {
    const gap = sortedEvents[i].timestamp - sortedEvents[i - 1].timestamp;
    if (gap > SPAN_SPLIT_GAP_MS) {
      spans.push(currentSpan);
      currentSpan = [sortedEvents[i]];
    } else {
      currentSpan.push(sortedEvents[i]);
    }
  }
  spans.push(currentSpan);

  let maxGapMs = 0;
  let slackingAlertCount = 0;

  for (const span of spans) {
    if (span.length <= 1) continue;
    const startTs = span[0].timestamp;
    const endTs = span[span.length - 1].timestamp;
    const activeTs = span
      .filter((e) => isActiveOperatorAction(e.actionType))
      .map((e) => e.timestamp);

    const boundaries = [startTs, ...activeTs, endTs];
    for (let i = 1; i < boundaries.length; i += 1) {
      const gap = boundaries[i] - boundaries[i - 1];
      if (gap > 0) {
        if (gap > maxGapMs) maxGapMs = gap;
        if (gap >= thresholdMs) slackingAlertCount += 1;
      }
    }
  }

  return {
    maxIdleGapMinutes: Math.round(maxGapMs / 60_000),
    slackingAlertCount,
  };
}

function computeHourlyRate(total: number, onlineMinutes: number): number {
  if (total <= 0 || onlineMinutes <= 0) return 0;
  return Number(((total / onlineMinutes) * 60).toFixed(1));
}

export function computeOperatorKpi(
  events: OperatorActionEvent[],
  targetsInput?: Partial<KpiTargetsConfig>,
): OperatorKpiSummary {
  const targets: KpiTargetsConfig = {
    ...DEFAULT_KPI_TARGETS,
    ...(targetsInput || {}),
  };

  const hourBuckets = Array.from({ length: 24 }, (_, hour) => ({
    hour: `${String(hour).padStart(2, '0')}:00`,
    warmups: 0,
    replies: 0,
    total: 0,
  }));

  const byOperator = new Map<string, OperatorActionEvent[]>();
  for (const ev of events) {
    const opKey = ev.operatorId || ev.operatorName || 'local_operator';
    const arr = byOperator.get(opKey) || [];
    arr.push(ev);
    byOperator.set(opKey, arr);

    if (isActiveOperatorAction(ev.actionType)) {
      const h = new Date(ev.timestamp).getHours();
      if (hourBuckets[h]) {
        hourBuckets[h].total += 1;
        if (ev.actionType === 'warmup_fill') hourBuckets[h].warmups += 1;
        if (ev.actionType === 'reply_fill') hourBuckets[h].replies += 1;
      }
    }
  }

  const rows: OperatorKpiReportRow[] = [];
  let grandSessions = 0;
  let grandOps = 0;
  let grandWarmups = 0;
  let grandReplies = 0;
  let grandAiAssists = 0;
  const allLatencies: number[] = [];

  for (const [operatorId, opEvents] of byOperator.entries()) {
    const sorted = [...opEvents].sort((a, b) => a.timestamp - b.timestamp);
    const operatorName =
      [...sorted].reverse().find((e) => e.operatorName)?.operatorName || operatorId;

    const bySession = new Map<string, OperatorActionEvent[]>();
    for (const ev of sorted) {
      const sKey = ev.sessionId || `${ev.date || formatDateKey(ev.timestamp)}_${ev.roomId || 'default'}`;
      const list = bySession.get(sKey) || [];
      list.push(ev);
      bySession.set(sKey, list);
    }

    const sessions: OperatorSessionKpi[] = [];
    for (const [sessionId, sEvents] of bySession.entries()) {
      const sSorted = [...sEvents].sort((a, b) => a.timestamp - b.timestamp);
      const startedAt = sSorted[0].timestamp;
      const endedAt = sSorted[sSorted.length - 1].timestamp;
      const onlineMinutes = computeOnlineMinutes(sSorted);
      const { maxIdleGapMinutes, slackingAlertCount } = computeIdleGaps(
        sSorted,
        targets.slackingIdleMinutes,
      );

      let warmupCount = 0;
      let replyCount = 0;
      let scriptCount = 0;
      let reminderCount = 0;
      let aiAssistCount = 0;
      let copyCount = 0;
      let keepaliveCount = 0;
      const sLatencies: number[] = [];

      for (const e of sSorted) {
        if (e.actionType === 'warmup_fill') warmupCount += 1;
        else if (e.actionType === 'reply_fill') replyCount += 1;
        else if (e.actionType === 'script_fill') scriptCount += 1;
        else if (e.actionType === 'reminder_fill') reminderCount += 1;
        else if (e.actionType === 'ai_draft' || e.actionType === 'ai_warmup') aiAssistCount += 1;
        else if (e.actionType === 'manual_copy') copyCount += 1;
        else if (e.actionType === 'keepalive_recover') keepaliveCount += 1;

        if (
          typeof e.responseLatencyMs === 'number' &&
          e.responseLatencyMs > 0 &&
          e.responseLatencyMs <= 600_000
        ) {
          sLatencies.push(e.responseLatencyMs);
          allLatencies.push(e.responseLatencyMs);
        }
      }

      const totalOps =
        warmupCount +
        replyCount +
        scriptCount +
        reminderCount +
        aiAssistCount +
        copyCount;
      const opsPerHour = computeHourlyRate(totalOps, onlineMinutes);
      const avgResponseSec =
        sLatencies.length > 0
          ? Math.round(sLatencies.reduce((sum, v) => sum + v, 0) / sLatencies.length / 1000)
          : 0;

      const lastEv = sSorted[sSorted.length - 1];
      const status = evaluateStatusLevel(
        onlineMinutes,
        totalOps,
        opsPerHour,
        maxIdleGapMinutes,
        slackingAlertCount,
        targets,
      );

      sessions.push({
        sessionId,
        operatorId,
        operatorName,
        roomId: lastEv.roomId || 'unknown',
        roomTitle: lastEv.roomTitle || '未知直播间',
        storeName: lastEv.storeName || '默认店铺',
        startedAt,
        endedAt,
        onlineMinutes,
        totalOps,
        warmupCount,
        replyCount,
        scriptCount,
        reminderCount,
        aiAssistCount,
        copyCount,
        keepaliveCount,
        opsPerHour,
        avgResponseSec,
        maxIdleGapMinutes,
        slackingAlertCount,
        status,
      });
    }

    sessions.sort((a, b) => b.startedAt - a.startedAt);

    const onlineMinutes = sessions.reduce((sum, s) => sum + s.onlineMinutes, 0);
    const totalOps = sessions.reduce((sum, s) => sum + s.totalOps, 0);
    const warmupCount = sessions.reduce((sum, s) => sum + s.warmupCount, 0);
    const replyCount = sessions.reduce((sum, s) => sum + s.replyCount, 0);
    const scriptCount = sessions.reduce((sum, s) => sum + s.scriptCount, 0);
    const reminderCount = sessions.reduce((sum, s) => sum + s.reminderCount, 0);
    const aiAssistCount = sessions.reduce((sum, s) => sum + s.aiAssistCount, 0);
    const copyCount = sessions.reduce((sum, s) => sum + s.copyCount, 0);
    const keepaliveCount = sessions.reduce((sum, s) => sum + s.keepaliveCount, 0);
    const maxIdleGapMinutes = sessions.reduce(
      (max, s) => Math.max(max, s.maxIdleGapMinutes),
      0,
    );
    const slackingAlertCount = sessions.reduce((sum, s) => sum + s.slackingAlertCount, 0);

    const opLatencies = sorted
      .filter(
        (e) =>
          typeof e.responseLatencyMs === 'number' &&
          e.responseLatencyMs > 0 &&
          e.responseLatencyMs <= 600_000,
      )
      .map((e) => e.responseLatencyMs!);

    const avgResponseSec =
      opLatencies.length > 0
        ? Math.round(opLatencies.reduce((s, n) => s + n, 0) / opLatencies.length / 1000)
        : 0;
    const opsPerHour = computeHourlyRate(totalOps, onlineMinutes);
    const warmupsPerHour = computeHourlyRate(warmupCount, onlineMinutes);
    const repliesPerHour = computeHourlyRate(replyCount, onlineMinutes);

    const status = evaluateStatusLevel(
      onlineMinutes,
      totalOps,
      opsPerHour,
      maxIdleGapMinutes,
      slackingAlertCount,
      targets,
    );

    rows.push({
      operatorId,
      operatorName,
      sessionCount: sessions.length,
      onlineMinutes,
      totalOps,
      warmupCount,
      replyCount,
      scriptCount,
      reminderCount,
      aiAssistCount,
      copyCount,
      keepaliveCount,
      opsPerHour,
      warmupsPerHour,
      repliesPerHour,
      avgResponseSec,
      maxIdleGapMinutes,
      slackingAlertCount,
      status,
      lastActiveAt: sorted[sorted.length - 1].timestamp,
      sessions,
    });

    grandSessions += sessions.length;
    grandOps += totalOps;
    grandWarmups += warmupCount;
    grandReplies += replyCount;
    grandAiAssists += aiAssistCount;
  }

  rows.sort((a, b) => b.totalOps - a.totalOps || b.lastActiveAt - a.lastActiveAt);

  const avgOpsPerHour =
    rows.length > 0
      ? Number((rows.reduce((s, r) => s + r.opsPerHour, 0) / rows.length).toFixed(1))
      : 0;
  const avgResponseSec =
    allLatencies.length > 0
      ? Math.round(allLatencies.reduce((s, v) => s + v, 0) / allLatencies.length / 1000)
      : 0;
  const slackingOperators = rows.filter((r) => r.status === 'slacking').length;

  return {
    totalOperators: rows.length,
    totalSessions: grandSessions,
    totalOps: grandOps,
    totalWarmups: grandWarmups,
    totalReplies: grandReplies,
    totalAiAssists: grandAiAssists,
    avgOpsPerHour,
    avgResponseSec,
    slackingOperators,
    rows,
    hourlyBreakdown: hourBuckets,
  };
}

function escapeCsvCell(value: unknown): string {
  const text = String(value ?? '');
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

const STATUS_LABELS: Record<KpiStatusLevel, string> = {
  excellent: '高效标兵',
  normal: '正常达标',
  warning: '活跃偏低预警',
  slacking: '疑似偷懒/长时间无操作',
};

export function formatStatusLabel(status: KpiStatusLevel): string {
  return STATUS_LABELS[status] || status;
}

export function exportOperatorKpiToCsv(summary: OperatorKpiSummary): string {
  const header = [
    '员工姓名',
    '员工ID',
    '场次数',
    '在线时长(分钟)',
    '总有效操作数',
    '暖场发送次数',
    '答疑回复次数',
    '快捷话术次数',
    'AI辅助次数',
    '每小时操作频率',
    '平均响应秒数',
    '最长空窗(分钟)',
    '偷懒预警次数',
    '考核状态',
  ]
    .map(escapeCsvCell)
    .join(',');

  const lines = summary.rows.map((r) =>
    [
      r.operatorName,
      r.operatorId,
      r.sessionCount,
      r.onlineMinutes,
      r.totalOps,
      r.warmupCount,
      r.replyCount,
      r.scriptCount,
      r.aiAssistCount,
      r.opsPerHour,
      r.avgResponseSec,
      r.maxIdleGapMinutes,
      r.slackingAlertCount,
      formatStatusLabel(r.status),
    ]
      .map(escapeCsvCell)
      .join(','),
  );

  return `\uFEFF${[header, ...lines].join('\r\n')}`;
}

export function exportOperatorEventsToCsv(events: OperatorActionEvent[]): string {
  const header = [
    '时间',
    '员工姓名',
    '直播间',
    '店铺',
    '工作模式',
    '操作类型',
    '来源',
    '响应耗时(ms)',
    '对应观众',
    '观众原问题',
    '操作内容摘要',
  ]
    .map(escapeCsvCell)
    .join(',');

  const formatTs = (ts: number) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
  };

  const lines = events.map((e) =>
    [
      formatTs(e.timestamp),
      e.operatorName,
      e.roomTitle || e.roomId,
      e.storeName || '',
      e.roleMode === 'warmup'
        ? '暖场模式'
        : e.roleMode === 'dual'
          ? '双模式'
          : '管理员答疑',
      e.actionType,
      e.source || '',
      e.responseLatencyMs ?? '',
      e.commentAuthor || '',
      e.commentText || '',
      e.textPreview || '',
    ]
      .map(escapeCsvCell)
      .join(','),
  );

  return `\uFEFF${[header, ...lines].join('\r\n')}`;
}
