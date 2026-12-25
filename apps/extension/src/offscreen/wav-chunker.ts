export const TARGET_SAMPLE_RATE = 16000;
export const SOFT_CHUNK_MIN_SEC = 60;
export const HARD_CHUNK_MAX_SEC = 90;
export const SILENCE_CUT_MS = 600;
export const PRODUCT_SWITCH_MIN_SEC = 15;
export const SILENCE_WARN_SEC = 15;

const DEFAULT_AUTO_STOP_SILENCE_SEC = 600;
const DEFAULT_MAX_SESSION_DURATION_SEC = 10800;
const DEFAULT_SILENCE_RMS_THRESHOLD = 0.01;

const SOFT_MIN_SAMPLES = SOFT_CHUNK_MIN_SEC * TARGET_SAMPLE_RATE;
const HARD_MAX_SAMPLES = HARD_CHUNK_MAX_SEC * TARGET_SAMPLE_RATE;
const SILENCE_CUT_SAMPLES = Math.round((SILENCE_CUT_MS / 1000) * TARGET_SAMPLE_RATE);

const BASE64_CODES = new TextEncoder().encode(
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/',
);
const BASE64_PAD = 61; // '='
const UTF8_DECODER = new TextDecoder();

export type AudioChunkEmitReason = 'silence_boundary' | 'max_chunk_sec';
export type AudioAutoStopReason = 'silence_timeout' | 'max_duration';
export type AudioFlushReason = 'manual_stop' | 'product_switch' | 'auto_stop';

export type AudioChunkAccumulatorOptions = {
  readonly autoStopSilenceSec?: number;
  readonly maxSessionDurationSec?: number;
  readonly silenceRmsThreshold?: number;
};

export type FlushedAudioChunk = {
  readonly wav: Uint8Array;
  readonly durationSec: number;
  readonly startOffsetSec: number;
  readonly endOffsetSec: number;
};

export type EmittedAudioChunk = FlushedAudioChunk & {
  readonly reason: AudioChunkEmitReason;
};

export type PushAudioFrameResult = {
  readonly emittedChunk?: EmittedAudioChunk;
  readonly rms: number;
  readonly silenceWarning: boolean;
  readonly autoStopReason?: AudioAutoStopReason;
};

export type AudioAccumulatorStats = {
  readonly totalElapsedSec: number;
  readonly bufferedSec: number;
  readonly continuousSilenceSec: number;
};

function floatToPcm16(sample: number): number {
  if (!Number.isFinite(sample)) return 0;
  const clamped = Math.max(-1, Math.min(1, sample));
  return clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
}

export function downsampleTo16kMonoInt16(input: Float32Array, inputSampleRate: number): Int16Array {
  if (input.length === 0 || !Number.isFinite(inputSampleRate) || inputSampleRate <= 0) {
    return new Int16Array(0);
  }

  const outputLength = Math.round((input.length * TARGET_SAMPLE_RATE) / inputSampleRate);
  if (outputLength <= 0) {
    return new Int16Array(0);
  }

  const output = new Int16Array(outputLength);
  if (inputSampleRate === TARGET_SAMPLE_RATE && outputLength === input.length) {
    for (let i = 0; i < outputLength; i++) {
      output[i] = floatToPcm16(input[i] ?? 0);
    }
    return output;
  }

  const ratio = inputSampleRate / TARGET_SAMPLE_RATE;
  const lastInputIdx = input.length - 1;
  for (let i = 0; i < outputLength; i++) {
    const srcPos = i * ratio;
    const idx = Math.floor(srcPos);
    const frac = srcPos - idx;
    const s0 = input[Math.min(idx, lastInputIdx)] ?? 0;
    const s1 = input[Math.min(idx + 1, lastInputIdx)] ?? s0;
    output[i] = floatToPcm16(s0 + (s1 - s0) * frac);
  }
  return output;
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

export function encodePcm16ToWav(pcm: Int16Array, sampleRate = TARGET_SAMPLE_RATE): Uint8Array {
  const safeRate = Number.isFinite(sampleRate) && sampleRate > 0 ? Math.round(sampleRate) : TARGET_SAMPLE_RATE;
  const dataByteLength = pcm.length * 2;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, safeRate, true);
  view.setUint32(28, safeRate * 2, true); // byteRate = sampleRate * 1 * 2
  view.setUint16(32, 2, true); // blockAlign = 1 * 2
  view.setUint16(34, 16, true); // bitsPerSample
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataByteLength, true);

  for (let i = 0; i < pcm.length; i++) {
    view.setInt16(44 + i * 2, pcm[i] ?? 0, true);
  }

  return new Uint8Array(buffer);
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const len = bytes.length;
  if (len === 0) return '';

  const outLen = Math.ceil(len / 3) * 4;
  const out = new Uint8Array(outLen);
  let i = 0;
  let j = 0;

  while (i + 2 < len) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    out[j++] = BASE64_CODES[b0 >> 2] ?? BASE64_PAD;
    out[j++] = BASE64_CODES[((b0 & 0x03) << 4) | (b1 >> 4)] ?? BASE64_PAD;
    out[j++] = BASE64_CODES[((b1 & 0x0f) << 2) | (b2 >> 6)] ?? BASE64_PAD;
    out[j++] = BASE64_CODES[b2 & 0x3f] ?? BASE64_PAD;
    i += 3;
  }

  const remaining = len - i;
  if (remaining === 1) {
    const b0 = bytes[i] ?? 0;
    out[j++] = BASE64_CODES[b0 >> 2] ?? BASE64_PAD;
    out[j++] = BASE64_CODES[(b0 & 0x03) << 4] ?? BASE64_PAD;
    out[j++] = BASE64_PAD;
    out[j++] = BASE64_PAD;
  } else if (remaining === 2) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    out[j++] = BASE64_CODES[b0 >> 2] ?? BASE64_PAD;
    out[j++] = BASE64_CODES[((b0 & 0x03) << 4) | (b1 >> 4)] ?? BASE64_PAD;
    out[j++] = BASE64_CODES[(b1 & 0x0f) << 2] ?? BASE64_PAD;
    out[j++] = BASE64_PAD;
  }

  return UTF8_DECODER.decode(out);
}

function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSquares = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i] ?? 0;
    if (Number.isFinite(s)) {
      sumSquares += s * s;
    }
  }
  return Math.sqrt(sumSquares / samples.length);
}

export class AudioChunkAccumulator {
  private readonly autoStopSilenceSec: number;
  private readonly maxSessionDurationSec: number;
  private readonly silenceRmsThreshold: number;

  private readonly chunks: Int16Array[] = [];
  private headChunkIdx = 0;
  private headOffset = 0;
  private bufferedSamples = 0;
  private totalSamples = 0;
  private chunkStartSample = 0;
  private continuousSilenceSamples = 0;

  constructor(options: AudioChunkAccumulatorOptions = {}) {
    this.autoStopSilenceSec = Math.max(1, options.autoStopSilenceSec ?? DEFAULT_AUTO_STOP_SILENCE_SEC);
    this.maxSessionDurationSec = Math.max(
      1,
      options.maxSessionDurationSec ?? DEFAULT_MAX_SESSION_DURATION_SEC,
    );
    this.silenceRmsThreshold = Math.max(
      0,
      options.silenceRmsThreshold ?? DEFAULT_SILENCE_RMS_THRESHOLD,
    );
  }

  pushFloat32Frame(samples: Float32Array, sampleRate: number): PushAudioFrameResult {
    if (samples.length === 0 || !Number.isFinite(sampleRate) || sampleRate <= 0) {
      return {
        rms: 0,
        silenceWarning: this.continuousSilenceSamples / TARGET_SAMPLE_RATE >= SILENCE_WARN_SEC,
      };
    }

    const rms = computeRms(samples);
    const pcm = downsampleTo16kMonoInt16(samples, sampleRate);
    if (pcm.length === 0) {
      return {
        rms,
        silenceWarning: this.continuousSilenceSamples / TARGET_SAMPLE_RATE >= SILENCE_WARN_SEC,
      };
    }

    this.chunks.push(pcm);
    this.bufferedSamples += pcm.length;
    this.totalSamples += pcm.length;

    if (rms < this.silenceRmsThreshold) {
      this.continuousSilenceSamples += pcm.length;
    } else {
      this.continuousSilenceSamples = 0;
    }

    let emittedChunk: EmittedAudioChunk | undefined;
    if (this.bufferedSamples >= HARD_MAX_SAMPLES) {
      const drained = this.takeSamples(HARD_MAX_SAMPLES);
      emittedChunk = { ...drained, reason: 'max_chunk_sec' };
    } else if (
      this.bufferedSamples >= SOFT_MIN_SAMPLES &&
      this.continuousSilenceSamples >= SILENCE_CUT_SAMPLES
    ) {
      const drained = this.takeSamples(this.bufferedSamples);
      emittedChunk = { ...drained, reason: 'silence_boundary' };
    }

    const totalElapsedSec = this.totalSamples / TARGET_SAMPLE_RATE;
    const continuousSilenceSec = this.continuousSilenceSamples / TARGET_SAMPLE_RATE;
    const silenceWarning = continuousSilenceSec >= SILENCE_WARN_SEC;

    let autoStopReason: AudioAutoStopReason | undefined;
    if (totalElapsedSec >= this.maxSessionDurationSec) {
      autoStopReason = 'max_duration';
    } else if (continuousSilenceSec >= this.autoStopSilenceSec) {
      autoStopReason = 'silence_timeout';
    }

    return {
      ...(emittedChunk ? { emittedChunk } : {}),
      rms,
      silenceWarning,
      ...(autoStopReason ? { autoStopReason } : {}),
    };
  }

  flush(reason: AudioFlushReason, minDurationSec = 0): FlushedAudioChunk | null {
    void reason;
    if (this.bufferedSamples === 0) {
      return null;
    }
    const bufferedSec = this.bufferedSamples / TARGET_SAMPLE_RATE;
    if (bufferedSec < minDurationSec) {
      return null;
    }
    return this.takeSamples(this.bufferedSamples);
  }

  getStats(): AudioAccumulatorStats {
    return {
      totalElapsedSec: this.totalSamples / TARGET_SAMPLE_RATE,
      bufferedSec: this.bufferedSamples / TARGET_SAMPLE_RATE,
      continuousSilenceSec: this.continuousSilenceSamples / TARGET_SAMPLE_RATE,
    };
  }

  private takeSamples(sampleCount: number): FlushedAudioChunk {
    const count = Math.min(sampleCount, this.bufferedSamples);
    const pcm = new Int16Array(count);
    let written = 0;

    while (written < count && this.headChunkIdx < this.chunks.length) {
      const first = this.chunks[this.headChunkIdx];
      if (!first) break;

      const available = first.length - this.headOffset;
      const needed = count - written;
      if (available <= needed) {
        pcm.set(this.headOffset === 0 ? first : first.subarray(this.headOffset), written);
        written += available;
        this.headChunkIdx += 1;
        this.headOffset = 0;
      } else {
        pcm.set(first.subarray(this.headOffset, this.headOffset + needed), written);
        written += needed;
        this.headOffset += needed;
      }
    }

    if (this.headChunkIdx >= this.chunks.length) {
      this.chunks.length = 0;
      this.headChunkIdx = 0;
    } else if (this.headChunkIdx > 0) {
      this.chunks.splice(0, this.headChunkIdx);
      this.headChunkIdx = 0;
    }

    this.bufferedSamples -= written;
    const startOffsetSec = this.chunkStartSample / TARGET_SAMPLE_RATE;
    this.chunkStartSample += written;
    const endOffsetSec = this.chunkStartSample / TARGET_SAMPLE_RATE;

    return {
      wav: encodePcm16ToWav(pcm, TARGET_SAMPLE_RATE),
      durationSec: written / TARGET_SAMPLE_RATE,
      startOffsetSec,
      endOffsetSec,
    };
  }
}
