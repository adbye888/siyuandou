import {
  AudioChunkAccumulator,
  PRODUCT_SWITCH_MIN_SEC,
  uint8ArrayToBase64,
  type AudioAutoStopReason,
  type FlushedAudioChunk,
} from '../offscreen/wav-chunker.js';
import type {
  AudioRecordingStopReason,
  OffscreenAudioChunkPayload,
  OffscreenAudioLevelPayload,
} from '../background/audio-recording-controller.js';

export type SidePanelStreamSourceKind = 'display_media' | 'desktop_legacy';

export interface AcquiredSidePanelStream {
  stream: MediaStream;
  sourceKind: SidePanelStreamSourceKind;
  mutedMonitor: boolean;
  localPlaybackSuppressed: boolean;
}

export interface AcquireStreamResult {
  ok: boolean;
  acquired?: AcquiredSidePanelStream;
  error?: string;
}

export interface SidePanelCaptureCallbacks {
  onChunk: (chunk: OffscreenAudioChunkPayload) => void;
  onLevel: (level: OffscreenAudioLevelPayload) => void;
  onAutoStop: (
    reason: AudioRecordingStopReason,
    flushedChunk: OffscreenAudioChunkPayload | null,
  ) => void;
}

export interface SidePanelCaptureLimits {
  autoStopSilenceSec?: number;
  maxSessionDurationSec?: number;
}

function stopMediaStreamTracks(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    track.onended = null;
    try {
      track.stop();
    } catch {
      // ignore
    }
  }
}

function pickLegacyDesktopStreamViaSidePanel(
  mutedMonitor: boolean,
): Promise<AcquireStreamResult> {
  if (
    typeof chrome === 'undefined' ||
    typeof chrome.desktopCapture?.chooseDesktopMedia !== 'function'
  ) {
    return Promise.resolve({
      ok: false,
      error: '当前浏览器不支持标签页音频采集，请更新浏览器或切换 Chrome 试录',
    });
  }

  return new Promise((resolve) => {
    try {
      chrome.desktopCapture.chooseDesktopMedia(['tab', 'audio'], (streamId, options) => {
        if (!streamId) {
          resolve({
            ok: false,
            error: '未完成标签页选择（如需录制请选择抖音直播间标签页并勾选「同时共享标签页音频」）',
          });
          return;
        }
        if (options?.canRequestAudioTrack === false) {
          resolve({
            ok: false,
            error: '请在共享弹窗中勾选「同时共享标签页音频」',
          });
          return;
        }
        const constraints = {
          audio: {
            mandatory: {
              chromeMediaSource: 'desktop',
              chromeMediaSourceId: streamId,
            },
          },
          video: {
            mandatory: {
              chromeMediaSource: 'desktop',
              chromeMediaSourceId: streamId,
            },
          },
        } as unknown as MediaStreamConstraints;

        navigator.mediaDevices
          .getUserMedia(constraints)
          .then((stream) => {
            for (const videoTrack of stream.getVideoTracks()) {
              try {
                videoTrack.stop();
              } catch {
                // ignore
              }
            }
            if (stream.getAudioTracks().length === 0) {
              stopMediaStreamTracks(stream);
              resolve({
                ok: false,
                error: '未捕获到标签页音轨，请在共享弹窗中勾选「同时共享标签页音频」',
              });
              return;
            }
            resolve({
              ok: true,
              acquired: {
                stream,
                sourceKind: 'desktop_legacy',
                mutedMonitor,
                localPlaybackSuppressed: true,
              },
            });
          })
          .catch((err) => {
            resolve({
              ok: false,
              error: err instanceof Error ? err.message : '标签页音频流启动失败',
            });
          });
      });
    } catch {
      resolve({
        ok: false,
        error: '无法打开标签页音频选择器',
      });
    }
  });
}

/**
 * Must be invoked synchronously inside a direct click handler so user activation is preserved.
 * Prefers standard `getDisplayMedia` consumed inside the side panel itself, avoiding
 * offscreen/cross-RenderFrameHost `TAB_CAPTURE_FAILURE` issues across Chromium forks.
 */
export async function acquireSidePanelAudioStream(
  mutedMonitor: boolean,
): Promise<AcquireStreamResult> {
  const canDisplayMedia =
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getDisplayMedia === 'function';

  if (!canDisplayMedia) {
    return pickLegacyDesktopStreamViaSidePanel(mutedMonitor);
  }

  let stream: MediaStream;
  try {
    const preferredAudioConstraint = {
      suppressLocalAudioPlayback: true,
    } as MediaTrackConstraints;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: preferredAudioConstraint,
      });
    } catch (firstErr) {
      const firstErrName = firstErr instanceof Error ? firstErr.name : '';
      if (firstErrName === 'TypeError' || firstErrName === 'OverconstrainedError') {
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: true,
        });
      } else {
        throw firstErr;
      }
    }
  } catch (err) {
    const errName = err instanceof Error ? err.name : '';
    if (errName === 'NotSupportedError' || errName === 'TypeError') {
      return pickLegacyDesktopStreamViaSidePanel(mutedMonitor);
    }
    if (errName === 'NotAllowedError' || errName === 'AbortError') {
      return {
        ok: false,
        error: '已取消选择录制标签页（请选择直播间标签页并勾选「同时共享标签页音频」）',
      };
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : '打开共享标签页弹窗失败',
    };
  }

  for (const videoTrack of stream.getVideoTracks()) {
    try {
      videoTrack.stop();
    } catch {
      // ignore
    }
  }

  const audioTracks = stream.getAudioTracks();
  if (audioTracks.length === 0) {
    stopMediaStreamTracks(stream);
    return {
      ok: false,
      error: '未捕获到标签页音轨，请在共享弹窗中勾选「同时共享标签页音频」',
    };
  }

  const audioSettings =
    typeof audioTracks[0]?.getSettings === 'function'
      ? (audioTracks[0].getSettings() as Record<string, unknown>)
      : undefined;
  const localPlaybackSuppressed = audioSettings?.suppressLocalAudioPlayback === true;

  return {
    ok: true,
    acquired: {
      stream,
      sourceKind: 'display_media',
      mutedMonitor,
      localPlaybackSuppressed,
    },
  };
}

export function releaseAcquiredSidePanelStream(acquired: AcquiredSidePanelStream | null): void {
  if (!acquired) return;
  stopMediaStreamTracks(acquired.stream);
}

export class SidePanelAudioCapture {
  private activeStream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private monitorGainNode: GainNode | null = null;
  private processorNode: ScriptProcessorNode | null = null;
  private captureSilentGainNode: GainNode | null = null;
  private accumulator: AudioChunkAccumulator | null = null;
  private levelTimerId: number | null = null;
  private nextChunkIndex = 0;
  private latestRms = 0;
  private latestSilenceWarning = false;
  private isStopping = false;
  private startSeq = 0;
  private canToggleMuteFlag = false;
  private callbacks: SidePanelCaptureCallbacks | null = null;

  isActive(): boolean {
    return this.accumulator !== null && this.activeStream !== null;
  }

  canToggleMute(): boolean {
    return this.canToggleMuteFlag;
  }

  private serializeChunk(chunk: FlushedAudioChunk): OffscreenAudioChunkPayload {
    const chunkIndex = this.nextChunkIndex;
    this.nextChunkIndex += 1;
    return {
      chunkIndex,
      wavBase64: uint8ArrayToBase64(chunk.wav),
      durationSec: chunk.durationSec,
      startOffsetSec: chunk.startOffsetSec,
      endOffsetSec: chunk.endOffsetSec,
    };
  }

  async start(
    acquired: AcquiredSidePanelStream,
    limits: SidePanelCaptureLimits,
    callbacks: SidePanelCaptureCallbacks,
  ): Promise<{ ok: boolean; error?: string; canToggleMute?: boolean }> {
    this.stop(false);
    const seq = ++this.startSeq;

    const AudioContextCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextCtor) {
      stopMediaStreamTracks(acquired.stream);
      return { ok: false, error: '当前环境不支持 AudioContext' };
    }

    this.callbacks = callbacks;
    this.isStopping = false;
    this.nextChunkIndex = 0;
    this.latestRms = 0;
    this.latestSilenceWarning = false;
    this.canToggleMuteFlag = false;

    const ctx = new AudioContextCtor();
    this.activeStream = acquired.stream;
    this.audioCtx = ctx;

    try {
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }

      if (seq !== this.startSeq) {
        stopMediaStreamTracks(acquired.stream);
        void ctx.close().catch(() => {});
        return { ok: false, error: '录音启动已取消' };
      }

      const audioTracks = acquired.stream.getAudioTracks();
      if (audioTracks.length === 0) {
        this.stop(false);
        return { ok: false, error: '未捕获到有效音轨' };
      }

      const acc = new AudioChunkAccumulator({
        autoStopSilenceSec: limits.autoStopSilenceSec,
        maxSessionDurationSec: limits.maxSessionDurationSec,
      });

      const source = ctx.createMediaStreamSource(acquired.stream);

      // Route local speaker monitoring through WebAudio whenever native tab playback is suppressed
      // (either via `suppressLocalAudioPlayback: true` or legacy `desktopCapture`), so live mute
      // toggling works cleanly in both directions without echo.
      const canMonitorViaWebAudio =
        acquired.localPlaybackSuppressed || acquired.sourceKind === 'desktop_legacy';
      let monitorGain: GainNode | null = null;
      if (canMonitorViaWebAudio) {
        monitorGain = ctx.createGain();
        monitorGain.gain.value = acquired.mutedMonitor ? 0 : 1;
        source.connect(monitorGain);
        monitorGain.connect(ctx.destination);
      }

      const processor = ctx.createScriptProcessor(4096, 1, 1);
      const captureSilentGain = ctx.createGain();
      captureSilentGain.gain.value = 0;

      processor.onaudioprocess = (ev: AudioProcessingEvent) => {
        if (this.isStopping || !this.accumulator || seq !== this.startSeq) return;
        const channelData = ev.inputBuffer.getChannelData(0);
        const frameCopy = new Float32Array(channelData.length);
        frameCopy.set(channelData);

        const res = this.accumulator.pushFloat32Frame(frameCopy, ctx.sampleRate);
        this.latestRms = res.rms;
        this.latestSilenceWarning = res.silenceWarning;

        if (res.emittedChunk) {
          this.callbacks?.onChunk(this.serializeChunk(res.emittedChunk));
        }

        if (res.autoStopReason) {
          this.triggerAutoStop(res.autoStopReason);
        }
      };

      source.connect(processor);
      processor.connect(captureSilentGain);
      captureSilentGain.connect(ctx.destination);

      for (const track of audioTracks) {
        track.onended = () => {
          if (seq !== this.startSeq) return;
          this.triggerAutoStop('track_ended');
        };
      }

      this.sourceNode = source;
      this.monitorGainNode = monitorGain;
      this.processorNode = processor;
      this.captureSilentGainNode = captureSilentGain;
      this.accumulator = acc;
      this.canToggleMuteFlag = canMonitorViaWebAudio;

      this.levelTimerId = window.setInterval(() => {
        if (!this.accumulator || this.isStopping || seq !== this.startSeq) return;
        const stats = this.accumulator.getStats();
        this.callbacks?.onLevel({
          rmsLevel: this.latestRms,
          elapsedSec: stats.totalElapsedSec,
          silenceWarning: this.latestSilenceWarning,
        });
      }, 400);

      return { ok: true, canToggleMute: canMonitorViaWebAudio };
    } catch (err) {
      if (seq === this.startSeq) {
        this.stop(false);
      } else {
        stopMediaStreamTracks(acquired.stream);
        void ctx.close().catch(() => {});
      }
      return {
        ok: false,
        error: err instanceof Error ? err.message : '启动侧边栏音频处理失败',
      };
    }
  }

  setMuted(muted: boolean): void {
    if (this.monitorGainNode) {
      this.monitorGainNode.gain.value = muted ? 0 : 1;
    }
  }

  flushProductSwitch(): OffscreenAudioChunkPayload | null {
    if (!this.accumulator || this.isStopping) return null;
    const flushed = this.accumulator.flush('product_switch', PRODUCT_SWITCH_MIN_SEC);
    return flushed ? this.serializeChunk(flushed) : null;
  }

  stop(flush: boolean): OffscreenAudioChunkPayload | null {
    this.startSeq += 1;
    this.isStopping = true;
    let flushedChunk: OffscreenAudioChunkPayload | null = null;
    try {
      if (flush && this.accumulator) {
        const flushed = this.accumulator.flush('manual_stop');
        if (flushed) {
          flushedChunk = this.serializeChunk(flushed);
        }
      }
    } finally {
      this.cleanupGraph();
      this.isStopping = false;
    }
    return flushedChunk;
  }

  private triggerAutoStop(reason: AudioAutoStopReason | 'track_ended'): void {
    if (this.isStopping || !this.accumulator) return;
    const cb = this.callbacks;
    this.startSeq += 1;
    this.isStopping = true;
    let flushedChunk: OffscreenAudioChunkPayload | null = null;
    try {
      const flushed = this.accumulator.flush('auto_stop');
      if (flushed) {
        flushedChunk = this.serializeChunk(flushed);
      }
    } finally {
      this.cleanupGraph();
      this.isStopping = false;
    }
    cb?.onAutoStop(reason, flushedChunk);
  }

  private cleanupGraph(): void {
    if (this.levelTimerId !== null) {
      window.clearInterval(this.levelTimerId);
      this.levelTimerId = null;
    }
    if (this.processorNode) {
      this.processorNode.onaudioprocess = null;
      try {
        this.processorNode.disconnect();
      } catch {
        // ignore
      }
      this.processorNode = null;
    }
    if (this.captureSilentGainNode) {
      try {
        this.captureSilentGainNode.disconnect();
      } catch {
        // ignore
      }
      this.captureSilentGainNode = null;
    }
    if (this.monitorGainNode) {
      try {
        this.monitorGainNode.disconnect();
      } catch {
        // ignore
      }
      this.monitorGainNode = null;
    }
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // ignore
      }
      this.sourceNode = null;
    }
    stopMediaStreamTracks(this.activeStream);
    this.activeStream = null;

    if (this.audioCtx) {
      const ctxToClose = this.audioCtx;
      this.audioCtx = null;
      void ctxToClose.close().catch(() => {});
    }

    this.accumulator = null;
    this.latestRms = 0;
    this.latestSilenceWarning = false;
    this.canToggleMuteFlag = false;
    this.callbacks = null;
  }
}
