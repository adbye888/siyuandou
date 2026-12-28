import React, { useEffect, useRef, useState } from 'react';
import {
  canUserRecordLiveAudio,
  type AudioExplainingProductMeta,
  type AudioRecordingMode,
  type ClientAudioQuotaSummary,
  type CloudClientStatus,
  type StoreProfile,
} from '@douyin-assistant/shared';
import type {
  AudioRecordingStartParams,
  ExtensionAudioRecordingState,
  OffscreenAudioChunkPayload,
} from '../background/audio-recording-controller.js';
import {
  acquireSidePanelAudioStream,
  releaseAcquiredSidePanelStream,
  SidePanelAudioCapture,
} from './sidepanel-audio-capture.js';

interface AudioRecorderCardProps {
  recordingState: ExtensionAudioRecordingState;
  cloudStatus: CloudClientStatus | null;
  stores: StoreProfile[];
  activeStoreId: string;
  onStart: (params: AudioRecordingStartParams) => Promise<{
    ok: boolean;
    error?: string;
    needsDesktopPicker?: boolean;
    quotaSummary?: ClientAudioQuotaSummary;
    maxDurationSec?: number;
  }>;
  onStop: (flushedChunk?: OffscreenAudioChunkPayload | null) => Promise<void>;
  onToggleMute: (muted: boolean) => Promise<void>;
  onRefreshQuota: () => Promise<void>;
  onNotify?: (msg: string, err?: boolean) => void;
}

const DURATION_PREF_STORAGE_KEY = 'jjzl_audio_duration_pref_v1';
const DURATION_PRESET_MINUTES = [5, 10, 15, 30, 60] as const;

type DurationPrefMode = 'default' | 'preset' | 'custom';

interface StoredDurationPref {
  mode: DurationPrefMode;
  minutes: number;
}

function loadDurationPref(): StoredDurationPref {
  try {
    const raw = window.localStorage.getItem(DURATION_PREF_STORAGE_KEY);
    if (!raw) return { mode: 'default', minutes: 30 };
    const parsed = JSON.parse(raw) as Partial<StoredDurationPref>;
    const minutes =
      typeof parsed.minutes === 'number' && Number.isFinite(parsed.minutes) && parsed.minutes >= 1
        ? Math.round(parsed.minutes)
        : 30;
    if (parsed.mode === 'preset' || parsed.mode === 'custom' || parsed.mode === 'default') {
      return { mode: parsed.mode, minutes };
    }
  } catch {
    // ignore storage errors
  }
  return { mode: 'default', minutes: 30 };
}

function saveDurationPref(pref: StoredDurationPref): void {
  try {
    window.localStorage.setItem(DURATION_PREF_STORAGE_KEY, JSON.stringify(pref));
  } catch {
    // ignore storage errors
  }
}

function isDouyinLivePageUrl(url?: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.hostname === 'douyin.com' || parsed.hostname.endsWith('.douyin.com');
  } catch {
    return false;
  }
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

function formatRecDuration(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  return hrs > 0 ? `${String(hrs).padStart(2, '0')}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function AudioRecorderCard({
  recordingState,
  cloudStatus,
  stores,
  activeStoreId,
  onStart,
  onStop,
  onToggleMute,
  onRefreshQuota,
  onNotify,
}: AudioRecorderCardProps) {
  const authorized = canUserRecordLiveAudio(cloudStatus?.user);
  const isActive = recordingState.phase === 'recording' || recordingState.phase === 'starting';
  const [pickingStream, setPickingStream] = useState(false);
  const [highlightPickerBtn, setHighlightPickerBtn] = useState(false);
  const isBusy =
    pickingStream ||
    recordingState.phase === 'starting' ||
    recordingState.phase === 'stopping';

  const [expanded, setExpanded] = useState(false);
  const [mode, setMode] = useState<AudioRecordingMode>(recordingState.mode || 'own_review');
  const [selectedStoreId, setSelectedStoreId] = useState<string>(
    recordingState.storeId || activeStoreId || stores[0]?.id || '',
  );
  const [competitorLabel, setCompetitorLabel] = useState<string>(
    recordingState.competitorLabel || '',
  );
  const [mutedMonitor, setMutedMonitor] = useState<boolean>(recordingState.mutedMonitor);
  const [durationPref, setDurationPref] = useState<StoredDurationPref>(() => loadDurationPref());
  const [localError, setLocalError] = useState<string | null>(null);

  const serverMaxMin = Math.max(1, Math.floor(recordingState.quotaSummary?.maxSessionDurationMin ?? 180));
  const selectedMaxDurationMin =
    durationPref.mode === 'default'
      ? undefined
      : Math.max(1, Math.min(Math.round(durationPref.minutes) || 1, serverMaxMin));

  const updateDurationPref = (next: StoredDurationPref) => {
    setDurationPref(next);
    saveDurationPref(next);
  };

  const captureRef = useRef<SidePanelAudioCapture | null>(null);
  const lastExplainingKeyRef = useRef<string>('');
  const prevExplainingRef = useRef<AudioExplainingProductMeta | undefined>(undefined);
  const prevPhaseRef = useRef(recordingState.phase);

  useEffect(() => {
    if (recordingState.phase !== 'idle') {
      if (recordingState.mode) {
        setMode(recordingState.mode);
      }
      if (recordingState.storeId) {
        setSelectedStoreId(recordingState.storeId);
      }
      if (recordingState.competitorLabel !== undefined) {
        setCompetitorLabel(recordingState.competitorLabel);
      }
    }
  }, [
    recordingState.phase,
    recordingState.mode,
    recordingState.storeId,
    recordingState.competitorLabel,
  ]);

  useEffect(() => {
    if (!isActive && activeStoreId) {
      setSelectedStoreId((prev) => prev || activeStoreId);
    }
  }, [activeStoreId, isActive]);

  useEffect(() => {
    setMutedMonitor(recordingState.mutedMonitor);
    captureRef.current?.setMuted(recordingState.mutedMonitor);
  }, [recordingState.mutedMonitor]);

  useEffect(() => {
    if (isActive || recordingState.lastAlert) {
      setExpanded(true);
    }
  }, [isActive, recordingState.lastAlert]);

  // If background SW stops recording (e.g. quota_exhausted or permission_revoked), tear down local sidepanel stream.
  useEffect(() => {
    const prevPhase = prevPhaseRef.current;
    prevPhaseRef.current = recordingState.phase;
    if (
      prevPhase !== 'idle' &&
      recordingState.phase === 'idle' &&
      captureRef.current?.isActive()
    ) {
      captureRef.current.stop(false);
    }
  }, [recordingState.phase]);

  // Flush chunk on explaining product switch when capturing directly in side panel.
  useEffect(() => {
    if (
      recordingState.phase !== 'recording' ||
      recordingState.captureHost !== 'sidepanel' ||
      !captureRef.current?.isActive()
    ) {
      lastExplainingKeyRef.current = '';
      prevExplainingRef.current = undefined;
      return;
    }
    const p = recordingState.explainingProduct;
    const key = p ? `${p.linkNo || ''}|${p.linkIndex ?? 0}|${p.productId || ''}|${p.title || ''}` : '';
    if (!lastExplainingKeyRef.current) {
      lastExplainingKeyRef.current = key;
      prevExplainingRef.current = p;
      return;
    }
    if (lastExplainingKeyRef.current !== key) {
      const prevExplaining = prevExplainingRef.current;
      lastExplainingKeyRef.current = key;
      prevExplainingRef.current = p;
      const chunk = captureRef.current.flushProductSwitch();
      if (chunk) {
        sendRuntimeEvent('OFFSCREEN_AUDIO_CHUNK', {
          ...chunk,
          ...(prevExplaining ? { explainingProduct: prevExplaining } : {}),
        });
      }
    }
  }, [
    recordingState.phase,
    recordingState.captureHost,
    recordingState.mode,
    recordingState.explainingProduct,
  ]);

  useEffect(() => {
    const handlePageHide = () => {
      if (captureRef.current?.isActive()) {
        const flushed = captureRef.current.stop(true);
        sendRuntimeEvent('AUDIO_RECORDING_STOP', {
          reason: 'track_ended',
          flushedChunk: flushed,
        });
      }
    };
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      window.removeEventListener('pagehide', handlePageHide);
      if (captureRef.current?.isActive()) {
        const flushed = captureRef.current.stop(true);
        sendRuntimeEvent('AUDIO_RECORDING_STOP', {
          reason: 'track_ended',
          flushedChunk: flushed,
        });
      }
    };
  }, []);

  if (!authorized) {
    return (
      <div className="sp-rec-slot">
        <div className="sp-rec-locked">
          <span>🎙 直播音频录制</span>
          <span className="sp-muted">
            仅授权账号可录制直播间音频，请联系管理员在后台开启权限
          </span>
        </div>
      </div>
    );
  }

  const levelPct = Math.min(100, Math.max(2, Math.round(recordingState.rmsLevel * 450)));
  const activeStore = stores.find((s) => s.id === (selectedStoreId || activeStoreId));
  const quotaMin =
    recordingState.quotaSummary !== undefined
      ? Math.max(0, Math.floor(recordingState.quotaSummary.totalRemainingSec / 60))
      : null;

  const buildBaseParams = (): AudioRecordingStartParams => ({
    mode,
    storeId: mode === 'own_review' ? activeStore?.id : undefined,
    storeName: mode === 'own_review' ? activeStore?.name : undefined,
    competitorLabel: mode === 'competitor_deconstruct' ? competitorLabel.trim() : undefined,
    mutedMonitor,
    preferSidePanelDesktopPicker: true,
    ...(selectedMaxDurationMin !== undefined ? { maxDurationMin: selectedMaxDurationMin } : {}),
  });

  const handlePickAndStartClick = () => {
    setLocalError(null);
    setHighlightPickerBtn(false);
    if (recordingState.quotaSummary?.status === 'exhausted') {
      const msg = '云端 ASR 本月可用额度已耗尽，无法开启录制';
      setLocalError(msg);
      onNotify?.(msg, true);
      return;
    }

    const baseParams = buildBaseParams();

    // Must call getDisplayMedia / chooseDesktopMedia synchronously inside the click gesture.
    // Audio is consumed directly inside the side panel to avoid offscreen/RenderFrameHost failures.
    setPickingStream(true);
    void acquireSidePanelAudioStream(mutedMonitor)
      .then(async (acquireRes) => {
        if (!acquireRes.ok || !acquireRes.acquired) {
          const msg = acquireRes.error || '未完成标签页选择';
          setLocalError(msg);
          onNotify?.(msg, true);
          return;
        }

        const acquired = acquireRes.acquired;
        let startRes: {
          ok: boolean;
          error?: string;
          quotaSummary?: ClientAudioQuotaSummary;
          maxDurationSec?: number;
        };
        try {
          startRes = await onStart({
            ...baseParams,
            captureHost: 'sidepanel',
          });
        } catch (err) {
          releaseAcquiredSidePanelStream(acquired);
          const msg = err instanceof Error ? err.message : '启动录音会话失败，请重试';
          setLocalError(msg);
          onNotify?.(msg, true);
          return;
        }

        if (!startRes.ok) {
          releaseAcquiredSidePanelStream(acquired);
          if (startRes.error) {
            setLocalError(startRes.error);
          }
          return;
        }

        if (!captureRef.current) {
          captureRef.current = new SidePanelAudioCapture();
        }
        const effectiveQuota = startRes.quotaSummary ?? recordingState.quotaSummary;
        const effectiveMaxDurationSec =
          startRes.maxDurationSec ??
          (selectedMaxDurationMin !== undefined
            ? selectedMaxDurationMin * 60
            : Math.max(60, (effectiveQuota?.maxSessionDurationMin ?? 180) * 60));
        const captureRes = await captureRef.current.start(
          acquired,
          {
            autoStopSilenceSec: Math.max(60, (effectiveQuota?.autoStopSilenceMin ?? 10) * 60),
            maxSessionDurationSec: effectiveMaxDurationSec,
          },
          {
            onChunk: (chunk) => sendRuntimeEvent('OFFSCREEN_AUDIO_CHUNK', chunk),
            onLevel: (level) => sendRuntimeEvent('OFFSCREEN_AUDIO_LEVEL', level),
            onAutoStop: (reason, flushedChunk) =>
              sendRuntimeEvent('OFFSCREEN_AUTO_STOP', { reason, flushedChunk }),
          },
        );
        if (!captureRes.ok) {
          const msg = captureRes.error || '启动侧边栏音频处理失败';
          setLocalError(msg);
          onNotify?.(msg, true);
          await onStop(null);
        }
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : '启动标签页录制失败';
        setLocalError(msg);
        onNotify?.(msg, true);
      })
      .finally(() => {
        setPickingStream(false);
      });
  };

  const handleStartClick = async () => {
    setLocalError(null);
    setHighlightPickerBtn(false);
    if (recordingState.quotaSummary?.status === 'exhausted') {
      const msg = '云端 ASR 本月可用额度已耗尽，无法开启录制';
      setLocalError(msg);
      onNotify?.(msg, true);
      return;
    }

    try {
      let activeUrl = '';
      if (typeof chrome !== 'undefined' && chrome.tabs?.query) {
        const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        activeUrl = String(activeTab?.url || '');
      }
      if (!isDouyinLivePageUrl(activeUrl)) {
        const msg = '当前不在抖音直播页，请点击右侧「选标签页录」直接选择要录制的直播间标签页';
        setHighlightPickerBtn(true);
        setLocalError(msg);
        onNotify?.(msg, true);
        return;
      }
    } catch {
      // fall through to silent tabCapture
    }

    const firstRes = await onStart(buildBaseParams());

    if (!firstRes.ok && firstRes.needsDesktopPicker) {
      const msg =
        firstRes.error ||
        '当前浏览器静默采集标签页失败，请点击右侧「选标签页录」选择直播间标签页并勾选「同时共享标签页音频」';
      setHighlightPickerBtn(true);
      setLocalError(msg);
      onNotify?.(msg, true);
    }
  };

  const handleStopClick = async () => {
    let flushedChunk: OffscreenAudioChunkPayload | null = null;
    if (captureRef.current?.isActive()) {
      flushedChunk = captureRef.current.stop(true);
    }
    await onStop(flushedChunk);
  };

  return (
    <div className="sp-rec-slot">
      <button
        type="button"
        className={`sp-rec-bar ${recordingState.phase === 'recording' ? 'recording' : ''}`}
        onClick={() => {
          const next = !expanded;
          setExpanded(next);
          if (next && !isActive) {
            void onRefreshQuota();
          }
        }}
      >
        <span className="sp-row" style={{ gap: 6 }}>
          {recordingState.phase === 'recording' ? (
            <>
              <span className="sp-rec-dot" />
              <strong className="tabular-nums">
                REC {formatRecDuration(recordingState.elapsedSec)}
                {recordingState.maxDurationSec
                  ? ` / ${formatRecDuration(recordingState.maxDurationSec)}`
                  : ''}
              </strong>
              <span>· 已传 {recordingState.uploadedChunks} 段</span>
            </>
          ) : recordingState.phase === 'starting' ? (
            <span>🎙 正在请求标签页音频权限...</span>
          ) : recordingState.phase === 'stopping' ? (
            <span>🎙 正在上传尾段并结束录制...</span>
          ) : (
            <span>
              🎙 直播音频录制 · 待机
              {quotaMin !== null ? `（余 ${quotaMin} 分）` : ''}
            </span>
          )}
        </span>
        <span className="sp-muted">{expanded ? '收起 ▴' : '展开 ▾'}</span>
      </button>

      {expanded && (
        <div className="sp-rec-panel">
          <div className="sp-between" style={{ gap: 6 }}>
            <div className="sp-row" style={{ gap: 4 }}>
              <button
                type="button"
                className={`sp-btn xs ${mode === 'own_review' ? 'primary' : ''}`}
                disabled={isActive || isBusy}
                onClick={() => setMode('own_review')}
              >
                自家复盘
              </button>
              <button
                type="button"
                className={`sp-btn xs ${mode === 'competitor_deconstruct' ? 'amber' : ''}`}
                disabled={isActive || isBusy}
                onClick={() => setMode('competitor_deconstruct')}
              >
                同行拆解
              </button>
            </div>

            <label className="sp-row" style={{ gap: 4, fontSize: 11, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={mutedMonitor}
                onChange={(e) => {
                  const next = e.target.checked;
                  setMutedMonitor(next);
                  if (isActive) {
                    captureRef.current?.setMuted(next);
                    void onToggleMute(next);
                  }
                }}
              />
              静音内录
            </label>
          </div>

          <div className="sp-row" style={{ gap: 6 }}>
            {mode === 'own_review' ? (
              <select
                style={{ flex: 1, minWidth: 0, fontSize: 11 }}
                disabled={isActive || isBusy}
                value={selectedStoreId || activeStoreId}
                onChange={(e) => setSelectedStoreId(e.target.value)}
              >
                {stores.map((st) => (
                  <option key={st.id} value={st.id}>
                    店铺：{st.name}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                style={{ flex: 1, minWidth: 0, fontSize: 11 }}
                disabled={isActive || isBusy}
                value={competitorLabel}
                onChange={(e) => setCompetitorLabel(e.target.value)}
                placeholder="同行标识（如：某某旗舰店直播间）"
              />
            )}

            {recordingState.phase === 'recording' ? (
              <button
                type="button"
                className="sp-btn xs danger"
                style={{ flexShrink: 0, whiteSpace: 'nowrap' }}
                disabled={isBusy}
                onClick={() => void handleStopClick()}
              >
                停止录制
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="sp-btn xs primary"
                  style={{ flexShrink: 0, whiteSpace: 'nowrap' }}
                  disabled={isBusy || (mode === 'competitor_deconstruct' && !competitorLabel.trim())}
                  onClick={() => void handleStartClick()}
                >
                  {recordingState.phase === 'starting'
                    ? '启动中...'
                    : recordingState.phase === 'stopping'
                      ? '收尾中...'
                      : '开始录制'}
                </button>
                <button
                  type="button"
                  className={`sp-btn xs ${highlightPickerBtn ? 'amber' : ''}`}
                  style={{ flexShrink: 0, whiteSpace: 'nowrap' }}
                  title="通过浏览器标准共享弹窗直接采集标签页音频（在 ego-lite 或静默采集失败时推荐）"
                  disabled={isBusy || (mode === 'competitor_deconstruct' && !competitorLabel.trim())}
                  onClick={handlePickAndStartClick}
                >
                  选标签页录
                </button>
              </>
            )}
          </div>

          {recordingState.phase !== 'recording' && (
            <div className="sp-row" style={{ gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
              <span
                className="sp-muted"
                style={{ fontSize: 10.5 }}
                title="仅录制直播音频并实时转文字，不保存视频文件；到点自动上传尾段并停录"
              >
                定时停录：
              </span>
              <button
                type="button"
                className={`sp-btn xs ${durationPref.mode === 'default' ? 'primary' : ''}`}
                disabled={isBusy}
                onClick={() => updateDurationPref({ mode: 'default', minutes: durationPref.minutes })}
                title={`使用后台全局上限（当前 ${serverMaxMin} 分钟）`}
              >
                默认({serverMaxMin}分)
              </button>
              {DURATION_PRESET_MINUTES.map((mins) => (
                <button
                  key={mins}
                  type="button"
                  className={`sp-btn xs ${durationPref.mode === 'preset' && durationPref.minutes === mins ? 'primary' : ''}`}
                  disabled={isBusy || mins > serverMaxMin}
                  title={
                    mins > serverMaxMin
                      ? `超过后台全局上限 ${serverMaxMin} 分钟`
                      : `录制满 ${mins} 分钟自动停止并上传尾段`
                  }
                  onClick={() => updateDurationPref({ mode: 'preset', minutes: mins })}
                >
                  {mins}分
                </button>
              ))}
              <button
                type="button"
                className={`sp-btn xs ${durationPref.mode === 'custom' ? 'primary' : ''}`}
                disabled={isBusy}
                onClick={() =>
                  updateDurationPref({
                    mode: 'custom',
                    minutes: Math.max(1, Math.min(durationPref.minutes || 30, serverMaxMin)),
                  })
                }
              >
                自定义
              </button>
              {durationPref.mode === 'custom' && (
                <span className="sp-row" style={{ gap: 3, fontSize: 10.5 }}>
                  <input
                    type="number"
                    min={1}
                    max={serverMaxMin}
                    disabled={isBusy}
                    value={durationPref.minutes}
                    onChange={(e) => {
                      const raw = Math.round(Number(e.target.value) || 1);
                      updateDurationPref({
                        mode: 'custom',
                        minutes: Math.max(1, Math.min(raw, serverMaxMin)),
                      });
                    }}
                    style={{ width: 48, fontSize: 11, padding: '2px 4px' }}
                  />
                  <span className="sp-muted">分</span>
                </span>
              )}
            </div>
          )}

          {recordingState.phase === 'recording' && (
            <>
              <div className="sp-between" style={{ fontSize: 10.5 }}>
                <span className="sp-muted tabular-nums">
                  已转写 {recordingState.uploadedChunks}/{recordingState.chunkCount} 段
                  {recordingState.captureHost === 'sidepanel' ? ' · 侧边栏直采' : ''}
                  {recordingState.maxDurationSec
                    ? ` · 剩 ${formatRecDuration(
                        Math.max(0, recordingState.maxDurationSec - recordingState.elapsedSec),
                      )}`
                    : ''}
                </span>
                {(recordingState.mode === 'own_review' ||
                  recordingState.mode === 'competitor_deconstruct') &&
                  recordingState.explainingProduct &&
                  (recordingState.explainingProduct.linkNo ||
                    recordingState.explainingProduct.title) && (
                    <span className="sp-explaining-pill">
                      讲解中：
                      {recordingState.explainingProduct.linkNo ||
                        recordingState.explainingProduct.title?.slice(0, 14)}
                      {recordingState.explainingProduct.source === 'yellow_cart_card' ||
                      recordingState.explainingProduct.source === 'yellow_cart_list'
                        ? ' · 小黄车'
                        : recordingState.explainingProduct.source === 'audio_asr'
                          ? ' · 口播'
                          : ''}
                    </span>
                  )}
              </div>
              <div className="sp-rec-meter">
                <div className="sp-rec-meter-fill" style={{ width: `${levelPct}%` }} />
              </div>
            </>
          )}

          {recordingState.silenceWarning && recordingState.phase === 'recording' && (
            <div className="sp-rec-alert warning">
              ⚠️ 检测到持续静音，若长时间无有效声音将自动停止录制
            </div>
          )}

          {(recordingState.lastAlert || localError || recordingState.lastError) && (
            <div className="sp-rec-alert danger">
              {recordingState.lastAlert || localError || recordingState.lastError}
            </div>
          )}

          {recordingState.recentTranscripts.length > 0 && (
            <div className="sp-rec-transcripts">
              {recordingState.recentTranscripts.slice(0, 2).map((item) => (
                <div key={`${item.chunkIndex}-${item.at}`} className="sp-rec-transcript-item">
                  <span className="sp-muted">
                    #{item.chunkIndex + 1} · {item.engine === 'flash' ? '极速' : '高精度'} ·{' '}
                    {item.accountName}：
                  </span>
                  <span>{item.text || '（空片段）'}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
