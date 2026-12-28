import React from 'react';
import {
  formatLiveDataMetricValue,
  type LiveAggregatedScreenData,
  type LiveAutoUiSnapshot,
} from '@douyin-assistant/shared';

export type LiveConsoleTabKey = 'data' | 'automation' | 'workspace';
export type LiveAutoModuleKey = 'autoComment' | 'explainCarousel' | 'autoLuckyBag';

export interface LiveConsoleTopStripProps {
  data: LiveAggregatedScreenData | null;
  autoSnap: LiveAutoUiSnapshot | null;
  activeConsoleTab: LiveConsoleTabKey;
  onSelectTab: (tab: LiveConsoleTabKey) => void;
  onToggleModule: (mod: LiveAutoModuleKey, next: boolean) => void;
}

const MODULE_META: Array<{ key: LiveAutoModuleKey; label: string; title: string }> = [
  { key: 'autoComment', label: '发评', title: '定时自动发评' },
  { key: 'explainCarousel', label: '讲解', title: '自动讲解轮播' },
  { key: 'autoLuckyBag', label: '福袋', title: '自动发福袋' },
];

const TAB_META: Array<{ key: LiveConsoleTabKey; label: string }> = [
  { key: 'data', label: '实时数据' },
  { key: 'automation', label: '中控自动化' },
  { key: 'workspace', label: '互动答疑' },
];

function resolveSourceStatus(data: LiveAggregatedScreenData | null): {
  tone: 'green' | 'blue' | 'amber';
  label: string;
  title: string;
} {
  const compassReady = Boolean(data?.sources.compassTabOpen);
  const qianchuanReady = Boolean(data?.sources.qianchuanConnected);
  if (compassReady && qianchuanReady) {
    return {
      tone: 'green',
      label: '罗盘+千川',
      title: '已同时连接罗盘大屏与巨量千川',
    };
  }
  if (qianchuanReady) {
    return {
      tone: 'blue',
      label: '基础+千川',
      title: '当前使用中控台基础数据与巨量千川直连',
    };
  }
  if (compassReady) {
    return {
      tone: 'blue',
      label: '基础+罗盘',
      title: '已连接罗盘大屏，千川尚未接入',
    };
  }
  return {
    tone: 'amber',
    label: '仅中控台',
    title: '仅中控台本页基础数据，建议连接罗盘或千川大屏',
  };
}

function resolveModulePillState(
  autoSnap: LiveAutoUiSnapshot | null,
  mod: LiveAutoModuleKey,
): {
  running: boolean;
  tone: 'running' | 'paused' | 'error' | 'idle';
  dot: string;
  statusText: string;
} {
  const snap = autoSnap?.[mod];
  if (!snap) {
    return {
      running: false,
      tone: 'idle',
      dot: '○',
      statusText: '未连接',
    };
  }
  if (snap.status === 'error_paused') {
    return {
      running: false,
      tone: 'error',
      dot: '●',
      statusText: snap.lastError || '异常暂停',
    };
  }
  if (snap.running) {
    if (snap.status === 'yielded_to_ai') {
      return {
        running: true,
        tone: 'paused',
        dot: '●',
        statusText: '让位AI讲解',
      };
    }
    if (snap.status === 'paused_offline') {
      return {
        running: true,
        tone: 'paused',
        dot: '●',
        statusText: '等待开播',
      };
    }
    return {
      running: true,
      tone: 'running',
      dot: '●',
      statusText: '运行中',
    };
  }
  return {
    running: false,
    tone: 'idle',
    dot: '○',
    statusText: snap.status === 'exhausted' ? '已用尽' : '已关闭',
  };
}

export function LiveConsoleTopStrip({
  data,
  autoSnap,
  activeConsoleTab,
  onSelectTab,
  onToggleModule,
}: LiveConsoleTopStripProps) {
  const sourceStatus = resolveSourceStatus(data);
  const gmvText = formatLiveDataMetricValue('gmv', data?.metrics.gmv);
  const onlineText = formatLiveDataMetricValue('online_users', data?.metrics.online_users);

  const hasRoi1h =
    typeof data?.metrics.qc_roi_1h === 'number' && Number.isFinite(data.metrics.qc_roi_1h);
  const thirdLabel = hasRoi1h ? '1h ROI' : '消耗';
  const thirdText = hasRoi1h
    ? formatLiveDataMetricValue('qc_roi_1h', data?.metrics.qc_roi_1h)
    : formatLiveDataMetricValue('qc_cost', data?.metrics.qc_cost);

  return (
    <div className="zkb-top-strip">
      <div className="zkb-mini-kpi-bar">
        <div className="zkb-mini-kpi-items">
          <div className="zkb-mini-kpi" title="成交金额">
            <span className="zkb-mini-kpi-label">成交</span>
            <strong className="zkb-mini-kpi-val zkb-tabular">{gmvText}</strong>
          </div>
          <span className="zkb-mini-sep" aria-hidden="true" />
          <div className="zkb-mini-kpi" title="实时在线人数">
            <span className="zkb-mini-kpi-label">在线</span>
            <strong className="zkb-mini-kpi-val zkb-tabular">{onlineText}</strong>
          </div>
          <span className="zkb-mini-sep" aria-hidden="true" />
          <div className="zkb-mini-kpi" title={hasRoi1h ? '千川1h净成交ROI' : '千川消耗'}>
            <span className="zkb-mini-kpi-label">{thirdLabel}</span>
            <strong className="zkb-mini-kpi-val zkb-tabular">{thirdText}</strong>
          </div>
        </div>
        <span
          className={`zkb-source-badge tone-${sourceStatus.tone}`}
          title={sourceStatus.title}
        >
          <span className={`zkb-dot tone-${sourceStatus.tone}`} />
          <span>{sourceStatus.label}</span>
        </span>
      </div>

      <div className="zkb-pill-row" role="group" aria-label="中控自动化快捷开关">
        {MODULE_META.map((mod) => {
          const st = resolveModulePillState(autoSnap, mod.key);
          const nextRunning = !st.running;
          return (
            <button
              key={mod.key}
              type="button"
              className={`zkb-auto-pill state-${st.tone}`}
              aria-pressed={st.running}
              title={`${mod.title}：${st.statusText}（点击${nextRunning ? '开启' : '关闭'}）`}
              onClick={() => onToggleModule(mod.key, nextRunning)}
            >
              <span className="zkb-auto-pill-dot" aria-hidden="true">
                {st.dot}
              </span>
              <span>{mod.label}</span>
            </button>
          );
        })}
      </div>

      <div className="zkb-primary-tabs" role="tablist" aria-label="中控台主视图">
        {TAB_META.map((tab) => {
          const active = activeConsoleTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={active}
              className={`zkb-primary-tab ${active ? 'active' : ''}`}
              onClick={() => onSelectTab(tab.key)}
            >
              {tab.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
