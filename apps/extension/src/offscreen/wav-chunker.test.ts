import { describe, expect, it } from 'vitest';
import {
  AudioChunkAccumulator,
  HARD_CHUNK_MAX_SEC,
  PRODUCT_SWITCH_MIN_SEC,
  SILENCE_CUT_MS,
  SILENCE_WARN_SEC,
  SOFT_CHUNK_MIN_SEC,
  TARGET_SAMPLE_RATE,
  downsampleTo16kMonoInt16,
  encodePcm16ToWav,
  uint8ArrayToBase64,
} from './wav-chunker.js';

function makeTone(sampleRate: number, seconds: number, amplitude = 0.25): Float32Array {
  const len = Math.round(sampleRate * seconds);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * amplitude;
  }
  return out;
}

describe('wav-chunker resampling, WAV encoding, silence boundaries, and auto-stop', () => {
  it('exports expected protocol constants', () => {
    expect(TARGET_SAMPLE_RATE).toBe(16000);
    expect(SOFT_CHUNK_MIN_SEC).toBe(60);
    expect(HARD_CHUNK_MAX_SEC).toBe(90);
    expect(SILENCE_CUT_MS).toBe(600);
    expect(PRODUCT_SWITCH_MIN_SEC).toBe(15);
    expect(SILENCE_WARN_SEC).toBe(15);
  });

  it('downsamples 48kHz to 16kHz Int16 and emits valid 44-byte RIFF/WAVE header', () => {
    const pcm = downsampleTo16kMonoInt16(makeTone(48000, 1), 48000);
    expect(pcm.length).toBe(16000);

    const wav = encodePcm16ToWav(pcm, 16000);
    expect(wav.byteLength).toBe(44 + 32000);
    expect(String.fromCharCode(...wav.slice(0, 4))).toBe('RIFF');
    expect(String.fromCharCode(...wav.slice(8, 12))).toBe('WAVE');
    expect(String.fromCharCode(...wav.slice(12, 16))).toBe('fmt ');
    expect(String.fromCharCode(...wav.slice(36, 40))).toBe('data');

    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    expect(view.getUint32(4, true)).toBe(36 + 32000);
    expect(view.getUint32(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint32(28, true)).toBe(32000);
    expect(view.getUint16(32, true)).toBe(2);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(32000);
  });

  it('clamps out-of-range Float32 samples and handles 44.1kHz and empty/invalid inputs', () => {
    expect(downsampleTo16kMonoInt16(new Float32Array(0), 48000).length).toBe(0);
    expect(downsampleTo16kMonoInt16(new Float32Array(100), 0).length).toBe(0);
    expect(downsampleTo16kMonoInt16(new Float32Array(100), -16000).length).toBe(0);

    const clipped = downsampleTo16kMonoInt16(new Float32Array([2.5, -2.5, Number.NaN, 0]), 16000);
    expect(Array.from(clipped)).toEqual([32767, -32768, 0, 0]);

    const resampled44k = downsampleTo16kMonoInt16(makeTone(44100, 0.5), 44100);
    expect(resampled44k.length).toBe(Math.round((22050 * 16000) / 44100));
  });

  it('roundtrips Uint8Array to Base64 across edge lengths and 2.88MB WAV without stack overflow', () => {
    expect(uint8ArrayToBase64(new Uint8Array(0))).toBe('');

    for (const len of [1, 2, 3, 4, 5, 256, 16385]) {
      const sample = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        sample[i] = (i * 37 + 13) & 0xff;
      }
      const b64 = uint8ArrayToBase64(sample);
      expect(b64).toBe(Buffer.from(sample).toString('base64'));
      expect(new Uint8Array(Buffer.from(b64, 'base64'))).toEqual(sample);
    }

    const maxWav = encodePcm16ToWav(new Int16Array(90 * 16000), 16000);
    expect(maxWav.byteLength).toBe(44 + 90 * 32000);
    const largeB64 = uint8ArrayToBase64(maxWav);
    expect(largeB64).toBe(Buffer.from(maxWav).toString('base64'));
  });

  it('cuts at 600ms silence after 60s, force-cuts at 90s (<=2.88MB), and guards product-switch flush >=15s', () => {
    const acc = new AudioChunkAccumulator({ autoStopSilenceSec: 600, maxSessionDurationSec: 10800 });

    // 10s speech -> product switch ignored (<15s)
    acc.pushFloat32Frame(makeTone(16000, 10), 16000);
    expect(acc.flush('product_switch', 15)).toBeNull();
    expect(acc.getStats().bufferedSec).toBe(10);

    // +51s speech -> 61s total, then 0.7s silence -> emits silence_boundary chunk
    acc.pushFloat32Frame(makeTone(16000, 51), 16000);
    const cut = acc.pushFloat32Frame(new Float32Array(16000 * 0.7), 16000);
    expect(cut.emittedChunk?.reason).toBe('silence_boundary');
    expect(cut.emittedChunk?.durationSec).toBeCloseTo(61.7, 5);
    expect(cut.emittedChunk?.startOffsetSec).toBe(0);
    expect(cut.emittedChunk?.endOffsetSec).toBeCloseTo(61.7, 5);
    expect(cut.emittedChunk?.wav.byteLength).toBeLessThanOrEqual(44 + 90 * 32000);
    expect(acc.getStats().bufferedSec).toBe(0);

    // Continuous 90s speech with zero silence -> force-cuts at 90s
    let forced: ReturnType<AudioChunkAccumulator['pushFloat32Frame']>['emittedChunk'];
    for (let s = 0; s < 90; s++) {
      const r = acc.pushFloat32Frame(makeTone(16000, 1), 16000);
      if (r.emittedChunk) forced = r.emittedChunk;
    }
    expect(forced?.reason).toBe('max_chunk_sec');
    expect(forced?.durationSec).toBe(90);
    expect(forced?.wav.byteLength).toBeLessThanOrEqual(44 + 90 * 32000);

    // >=15s speech -> product_switch flush succeeds and resets buffer
    acc.pushFloat32Frame(makeTone(16000, 15), 16000);
    const switched = acc.flush('product_switch', 15);
    expect(switched).not.toBeNull();
    expect(switched?.durationSec).toBe(15);
    expect(acc.getStats().bufferedSec).toBe(0);
    expect(acc.flush('manual_stop')).toBeNull();
  });

  it('splits >90s single-push at exact 90s and carries overflow samples cleanly into next chunk', () => {
    const acc = new AudioChunkAccumulator({ autoStopSilenceSec: 600, maxSessionDurationSec: 10800 });

    acc.pushFloat32Frame(makeTone(16000, 10), 16000);
    const res = acc.pushFloat32Frame(makeTone(16000, 85), 16000);

    expect(res.emittedChunk?.reason).toBe('max_chunk_sec');
    expect(res.emittedChunk?.durationSec).toBe(90);
    expect(res.emittedChunk?.startOffsetSec).toBe(0);
    expect(res.emittedChunk?.endOffsetSec).toBe(90);
    expect(res.emittedChunk?.wav.byteLength).toBe(44 + 90 * 32000);
    expect(acc.getStats().bufferedSec).toBe(5);
    expect(acc.getStats().totalElapsedSec).toBe(95);

    const tail = acc.flush('manual_stop');
    expect(tail).not.toBeNull();
    expect(tail?.durationSec).toBe(5);
    expect(tail?.startOffsetSec).toBe(90);
    expect(tail?.endOffsetSec).toBe(95);
    expect(tail?.wav.byteLength).toBe(44 + 5 * 32000);
  });

  it('triggers 15s silenceWarning and auto-stops at autoStopSilenceSec', () => {
    const acc = new AudioChunkAccumulator({ autoStopSilenceSec: 30, maxSessionDurationSec: 50 });
    let warned = false;
    let stopReason: string | undefined;
    for (let s = 0; s < 31; s++) {
      const r = acc.pushFloat32Frame(new Float32Array(16000), 16000);
      if (r.silenceWarning) warned = true;
      if (r.autoStopReason) {
        stopReason = r.autoStopReason;
        break;
      }
    }
    expect(warned).toBe(true);
    expect(stopReason).toBe('silence_timeout');
  });

  it('auto-stops with max_duration when totalElapsedSec reaches maxSessionDurationSec', () => {
    const acc = new AudioChunkAccumulator({ autoStopSilenceSec: 30, maxSessionDurationSec: 20 });
    let stopReason: string | undefined;
    let warned = false;
    for (let s = 0; s < 25; s++) {
      const r = acc.pushFloat32Frame(makeTone(16000, 1), 16000);
      if (r.silenceWarning) warned = true;
      if (r.autoStopReason) {
        stopReason = r.autoStopReason;
        break;
      }
    }
    expect(warned).toBe(false);
    expect(stopReason).toBe('max_duration');
    expect(acc.getStats().totalElapsedSec).toBe(20);
  });
});
