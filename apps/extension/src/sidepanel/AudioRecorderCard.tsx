import React, { useEffect, useState } from 'react';
import {
  canUserRecordLiveAudio,
  type AudioRecordingMode,
  type CloudClientStatus,
  type StoreProfile,
} from '@douyin-assistant/shared';
import type {
  AudioRecordingStartParams,
  ExtensionAudioRecordingState,
} from '../background/audio-recording-controller.js';

interface AudioRecorderCardProps {
  recordingState: ExtensionAudioRecordingState;
  cloudStatus: CloudClientStatus | null;
  stores: StoreProfile[];
  activeStoreId: string;
  onStart: (params: AudioRecordingStartParams) => Promise<{
    ok: boolean;
    error?: string;
    needsDesktopPicker?: boolean;
  }>;
  onStop: () => Promise<void>;
  onToggleMute: (muted: boolean) => Promise<void>;
  onRefreshQuota: () => Promise<void>;
  onNotify?: (msg: string, err?: boolean) => void;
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

function pickDesktopTabAudioStream(): Promise<{
  streamId: string;
  error?: string;
}> {
  return new Promise((resolve) => {
    try {
      chrome.desktopCapture.chooseDesktopMedia(['tab', 'audio'], (streamId, options) => {
        if (!streamId) {
          resolve({ streamId: '', error: '已取消选择录制标签页' });
          return;
        }
        if (options?.canRequestAudioTrack === false) {
          resolve({
            streamId: '',
            error: '请在共享弹窗中勾选「同时共享标签页音频」',
          });
          return;
        }
        resolve({ streamId });
      });
    } catch {
      resolve({ streamId: '', error: '无法打开标签页音频选择器' });
    }
  });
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
  const [localError, setLocalError] = useState<string | null>(null);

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
  }, [recordingState.mutedMonitor]);

  useEffect(() => {
    if (isActive || recordingState.lastAlert) {
      setExpanded(true);
    }
  }, [isActive, recordingState.lastAlert]);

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

  const handleStartClick = async () => {
    setLocalError(null);
    if (recordingState.quotaSummary?.status === 'exhausted') {
      const msg = '云端 ASR 本月可用额度已耗尽，无法开启录制';
      setLocalError(msg);
      onNotify?.(msg, true);
      return;
    }

    const baseParams: AudioRecordingStartParams = {
      mode,
      storeId: mode === 'own_review' ? activeStore?.id : undefined,
      storeName: mode === 'own_review' ? activeStore?.name : undefined,
      competitorLabel: mode === 'competitor_deconstruct' ? competitorLabel.trim() : undefined,
      mutedMonitor,
      preferSidePanelDesktopPicker: true,
    };

    let preAcquiredStreamId: AudioRecordingStartParams['preAcquiredStreamId'];

    try {
      let activeUrl = '';
      if (typeof chrome !== 'undefined' && chrome.tabs?.query) {
        const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        activeUrl = String(activeTab?.url || '');
      }
      if (
        !isDouyinLivePageUrl(activeUrl) &&
        typeof chrome !== 'undefined' &&
        typeof chrome.desktopCapture?.chooseDesktopMedia === 'function'
      ) {
        setPickingStream(true);
        const picked = await pickDesktopTabAudioStream().finally(() => {
          setPickingStream(false);
        });
        if (!picked.streamId) {
          const msg = picked.error || '已取消选择录制标签页';
          setLocalError(msg);
          onNotify?.(msg, true);
          return;
        }
        preAcquiredStreamId = {
          streamId: picked.streamId,
          mediaSource: 'desktop',
        };
      }
    } catch {
      setPickingStream(false);
    }

    const firstRes = await onStart({
      ...baseParams,
      ...(preAcquiredStreamId ? { preAcquiredStreamId } : {}),
    });

    if (!firstRes.ok && firstRes.needsDesktopPicker) {
      if (
        typeof chrome !== 'undefined' &&
        typeof chrome.desktopCapture?.chooseDesktopMedia === 'function'
      ) {
        setPickingStream(true);
        const picked = await pickDesktopTabAudioStream().finally(() => {
          setPickingStream(false);
        });
        if (!picked.streamId) {
          const msg =
            picked.error && picked.error !== '已取消选择录制标签页'
              ? picked.error
              : '未完成标签页选择，请点击「选标签页录」手动选择直播间标签页并勾选「同时共享标签页音频」';
          setLocalError(msg);
          onNotify?.(msg, true);
          return;
        }
        await onStart({
          ...baseParams,
          preAcquiredStreamId: {
            streamId: picked.streamId,
            mediaSource: 'desktop',
          },
        });
      } else if (firstRes.error) {
        setLocalError(firstRes.error);
        onNotify?.(firstRes.error, true);
      }
    }
  };

  const handlePickAndStartClick = () => {
    setLocalError(null);
    if (recordingState.quotaSummary?.status === 'exhausted') {
      const msg = '云端 ASR 本月可用额度已耗尽，无法开启录制';
      setLocalError(msg);
      onNotify?.(msg, true);
      return;
    }

    const baseParams: AudioRecordingStartParams = {
      mode,
      storeId: mode === 'own_review' ? activeStore?.id : undefined,
      storeName: mode === 'own_review' ? activeStore?.name : undefined,
      competitorLabel: mode === 'competitor_deconstruct' ? competitorLabel.trim() : undefined,
      mutedMonitor,
      preferSidePanelDesktopPicker: true,
    };

    // Invoke chooseDesktopMedia synchronously inside the click gesture so strict Chromium forks preserve user activation.
    setPickingStream(true);
    void pickDesktopTabAudioStream()
      .finally(() => {
        setPickingStream(false);
      })
      .then(async (picked) => {
        if (!picked.streamId) {
          const msg = picked.error || '已取消选择录制标签页';
          setLocalError(msg);
          onNotify?.(msg, true);
          return;
        }
        try {
          await onStart({
            ...baseParams,
            preAcquiredStreamId: {
              streamId: picked.streamId,
              mediaSource: 'desktop',
            },
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : '启动录音失败，请重试';
          setLocalError(msg);
          onNotify?.(msg, true);
        }
      });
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
                onClick={() => void onStop()}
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
                  className="sp-btn xs"
                  style={{ flexShrink: 0, whiteSpace: 'nowrap' }}
                  title="直接弹出标签页音频选择器（静默采集失败或切换其它标签页时使用）"
                  disabled={isBusy || (mode === 'competitor_deconstruct' && !competitorLabel.trim())}
                  onClick={handlePickAndStartClick}
                >
                  选标签页录
                </button>
              </>
            )}
          </div>

          {recordingState.phase === 'recording' && (
            <>
              <div className="sp-between" style={{ fontSize: 10.5 }}>
                <span className="sp-muted tabular-nums">
                  音量电平 · 已转写 {recordingState.uploadedChunks}/{recordingState.chunkCount} 段
                </span>
                {recordingState.mode === 'own_review' && recordingState.explainingProduct?.linkNo && (
                  <span className="sp-explaining-pill">
                    讲解中：{recordingState.explainingProduct.linkNo}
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
