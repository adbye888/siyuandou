import {
  AudioChunkAccumulator,
  PRODUCT_SWITCH_MIN_SEC,
  uint8ArrayToBase64,
  type AudioAutoStopReason,
  type FlushedAudioChunk,
} from './wav-chunker.js';

interface StartRecordingPayload {
  streamId: string;
  mediaSource?: 'tab' | 'desktop';
  includeDummyVideo?: boolean;
  mutedMonitor?: boolean;
  autoStopSilenceSec?: number;
  maxSessionDurationSec?: number;
}

interface SerializedChunkPayload {
  chunkIndex: number;
  wavBase64: string;
  durationSec: number;
  startOffsetSec: number;
  endOffsetSec: number;
}

const OFFSCREEN_INBOUND_COMMANDS = new Set([
  'OFFSCREEN_START_RECORDING',
  'OFFSCREEN_STOP_RECORDING',
  'OFFSCREEN_FLUSH_PRODUCT_SWITCH',
  'OFFSCREEN_SET_MUTE',
]);

let activeStream: MediaStream | null = null;
let audioCtx: AudioContext | null = null;
let sourceNode: MediaStreamAudioSourceNode | null = null;
let monitorGainNode: GainNode | null = null;
let processorNode: ScriptProcessorNode | null = null;
let captureSilentGainNode: GainNode | null = null;
let accumulator: AudioChunkAccumulator | null = null;
let levelTimerId: number | null = null;
let nextChunkIndex = 0;
let latestRms = 0;
let latestSilenceWarning = false;
let isStopping = false;
let startSeq = 0;

function stopStreamTracks(stream: MediaStream | null): void {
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

function serializeChunk(chunk: FlushedAudioChunk): SerializedChunkPayload {
  const chunkIndex = nextChunkIndex;
  nextChunkIndex += 1;
  return {
    chunkIndex,
    wavBase64: uint8ArrayToBase64(chunk.wav),
    durationSec: chunk.durationSec,
    startOffsetSec: chunk.startOffsetSec,
    endOffsetSec: chunk.endOffsetSec,
  };
}

function safeSendRuntimeMessage(type: string, payload?: unknown): void {
  try {
    const maybePromise = chrome.runtime.sendMessage({ type, payload });
    if (maybePromise && typeof (maybePromise as Promise<unknown>).catch === 'function') {
      void (maybePromise as Promise<unknown>).catch(() => {});
    }
  } catch {
    // Service worker might be temporarily inactive
  }
}

function cleanupAudioGraph(): void {
  startSeq += 1;
  if (levelTimerId !== null) {
    window.clearInterval(levelTimerId);
    levelTimerId = null;
  }

  if (processorNode) {
    processorNode.onaudioprocess = null;
    try {
      processorNode.disconnect();
    } catch {
      // ignore
    }
    processorNode = null;
  }

  if (captureSilentGainNode) {
    try {
      captureSilentGainNode.disconnect();
    } catch {
      // ignore
    }
    captureSilentGainNode = null;
  }

  if (monitorGainNode) {
    try {
      monitorGainNode.disconnect();
    } catch {
      // ignore
    }
    monitorGainNode = null;
  }

  if (sourceNode) {
    try {
      sourceNode.disconnect();
    } catch {
      // ignore
    }
    sourceNode = null;
  }

  if (activeStream) {
    for (const track of activeStream.getTracks()) {
      track.onended = null;
      try {
        track.stop();
      } catch {
        // ignore
      }
    }
    activeStream = null;
  }

  if (audioCtx) {
    const ctxToClose = audioCtx;
    audioCtx = null;
    void ctxToClose.close().catch(() => {});
  }

  accumulator = null;
  latestRms = 0;
  latestSilenceWarning = false;
}

function triggerAutoStop(reason: AudioAutoStopReason | 'track_ended'): void {
  if (isStopping || !accumulator) return;
  isStopping = true;
  let flushedChunk: SerializedChunkPayload | null = null;
  try {
    const flushed = accumulator.flush('auto_stop');
    if (flushed) {
      flushedChunk = serializeChunk(flushed);
    }
  } finally {
    cleanupAudioGraph();
    isStopping = false;
  }
  safeSendRuntimeMessage('OFFSCREEN_AUTO_STOP', {
    reason,
    flushedChunk,
  });
}

async function startRecording(payload: StartRecordingPayload): Promise<{ ok: boolean; error?: string }> {
  const streamId = String(payload?.streamId || '').trim();
  if (!streamId) {
    return { ok: false, error: '缺少采集流 ID' };
  }

  cleanupAudioGraph();
  const seq = ++startSeq;

  isStopping = false;
  nextChunkIndex = 0;
  latestRms = 0;
  latestSilenceWarning = false;

  const mediaSource = payload.mediaSource === 'desktop' ? 'desktop' : 'tab';
  const constraints = (
    mediaSource === 'desktop'
      ? {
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
        }
      : payload.includeDummyVideo
        ? {
            audio: {
              mandatory: {
                chromeMediaSource: 'tab',
                chromeMediaSourceId: streamId,
              },
            },
            video: {
              mandatory: {
                chromeMediaSource: 'tab',
                chromeMediaSourceId: streamId,
              },
            },
          }
        : {
            audio: {
              mandatory: {
                chromeMediaSource: 'tab',
                chromeMediaSourceId: streamId,
              },
            },
            video: false,
          }
  ) as unknown as MediaStreamConstraints;

  let localStream: MediaStream | null = null;
  let localCtx: AudioContext | null = null;

  try {
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    localStream = stream;

    if (seq !== startSeq) {
      stopStreamTracks(stream);
      return { ok: false, error: '录音启动已取消' };
    }

    activeStream = stream;

    // Desktop capture requires video mandatory constraints in Chrome; stop video tracks immediately.
    for (const videoTrack of stream.getVideoTracks()) {
      try {
        videoTrack.stop();
      } catch {
        // ignore
      }
    }

    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0) {
      cleanupAudioGraph();
      return { ok: false, error: '未捕获到标签页音轨，请确认勾选“分享标签页音频”' };
    }

    const AudioContextCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextCtor) {
      cleanupAudioGraph();
      return { ok: false, error: '当前环境不支持 AudioContext' };
    }

    const ctx = new AudioContextCtor();
    localCtx = ctx;
    audioCtx = ctx;
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    if (seq !== startSeq) {
      stopStreamTracks(stream);
      void ctx.close().catch(() => {});
      return { ok: false, error: '录音启动已取消' };
    }

    const acc = new AudioChunkAccumulator({
      autoStopSilenceSec: payload.autoStopSilenceSec,
      maxSessionDurationSec: payload.maxSessionDurationSec,
    });

    const source = ctx.createMediaStreamSource(stream);

    // Monitor branch: plays captured tab audio locally unless muted
    const monitorGain = ctx.createGain();
    monitorGain.gain.value = payload.mutedMonitor ? 0 : 1;
    source.connect(monitorGain);
    monitorGain.connect(ctx.destination);

    // Capture branch: CSP-safe ScriptProcessorNode -> silent gain -> destination
    const processor = ctx.createScriptProcessor(4096, 1, 1);
    const captureSilentGain = ctx.createGain();
    captureSilentGain.gain.value = 0;

    processor.onaudioprocess = (ev: AudioProcessingEvent) => {
      if (isStopping || !accumulator || seq !== startSeq) return;
      const channelData = ev.inputBuffer.getChannelData(0);
      const frameCopy = new Float32Array(channelData.length);
      frameCopy.set(channelData);

      const res = accumulator.pushFloat32Frame(frameCopy, ctx.sampleRate);
      latestRms = res.rms;
      latestSilenceWarning = res.silenceWarning;

      if (res.emittedChunk) {
        safeSendRuntimeMessage('OFFSCREEN_AUDIO_CHUNK', serializeChunk(res.emittedChunk));
      }

      if (res.autoStopReason) {
        triggerAutoStop(res.autoStopReason);
      }
    };

    source.connect(processor);
    processor.connect(captureSilentGain);
    captureSilentGain.connect(ctx.destination);

    for (const track of audioTracks) {
      track.onended = () => {
        if (seq !== startSeq) return;
        triggerAutoStop('track_ended');
      };
    }

    activeStream = stream;
    audioCtx = ctx;
    sourceNode = source;
    monitorGainNode = monitorGain;
    processorNode = processor;
    captureSilentGainNode = captureSilentGain;
    accumulator = acc;

    levelTimerId = window.setInterval(() => {
      if (!accumulator || isStopping || seq !== startSeq) return;
      const stats = accumulator.getStats();
      safeSendRuntimeMessage('OFFSCREEN_AUDIO_LEVEL', {
        rmsLevel: latestRms,
        elapsedSec: stats.totalElapsedSec,
        silenceWarning: latestSilenceWarning,
      });
    }, 400);

    return { ok: true };
  } catch (err) {
    if (seq === startSeq) {
      cleanupAudioGraph();
    } else {
      stopStreamTracks(localStream);
      if (localCtx) {
        void localCtx.close().catch(() => {});
      }
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : '启动音频采集失败',
    };
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const type = String(message?.type || '');
  if (!OFFSCREEN_INBOUND_COMMANDS.has(type)) {
    return undefined;
  }

  if (type === 'OFFSCREEN_START_RECORDING') {
    startRecording((message?.payload || {}) as StartRecordingPayload)
      .then((res) => sendResponse(res))
      .catch((err) => {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : '启动音频采集失败',
        });
      });
    return true;
  }

  if (type === 'OFFSCREEN_STOP_RECORDING') {
    const flush = (message?.payload as { flush?: boolean } | undefined)?.flush !== false;
    isStopping = true;
    let flushedChunk: SerializedChunkPayload | null = null;
    try {
      if (flush && accumulator) {
        const flushed = accumulator.flush('manual_stop');
        if (flushed) {
          flushedChunk = serializeChunk(flushed);
        }
      }
    } finally {
      cleanupAudioGraph();
      isStopping = false;
    }
    sendResponse({ ok: true, flushedChunk });
    return undefined;
  }

  if (type === 'OFFSCREEN_FLUSH_PRODUCT_SWITCH') {
    let chunk: SerializedChunkPayload | null = null;
    if (accumulator && !isStopping) {
      const flushed = accumulator.flush('product_switch', PRODUCT_SWITCH_MIN_SEC);
      if (flushed) {
        chunk = serializeChunk(flushed);
      }
    }
    sendResponse({ ok: true, chunk });
    return undefined;
  }

  if (type === 'OFFSCREEN_SET_MUTE') {
    const muted = Boolean((message?.payload as { muted?: boolean } | undefined)?.muted);
    if (monitorGainNode) {
      monitorGainNode.gain.value = muted ? 0 : 1;
    }
    sendResponse({ ok: true });
    return undefined;
  }

  return undefined;
});
