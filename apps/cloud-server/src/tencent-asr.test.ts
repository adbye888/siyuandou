import { describe, expect, it, vi } from 'vitest';
import {
  buildFlashAsrRequest,
  buildTc3Headers,
  callTencentFlashAsr,
  callTencentRecFileAsr,
  classifyTencentAsrError,
  decryptSecretKey,
  encryptSecretKey,
  generateSilentWav16k,
  maskSecretId,
  validateWavBuffer,
} from './tencent-asr.js';

function buildWavWithExtraChunk(extraChunkId: string, extraData: Buffer, pcmBytes: number): Buffer {
  const fmtSize = 16;
  const extraChunkSize = extraData.length;
  const pad = extraChunkSize % 2;
  const totalSize = 4 + (8 + fmtSize) + (8 + extraChunkSize + pad) + (8 + pcmBytes);
  const buf = Buffer.alloc(8 + totalSize);
  let offset = 0;

  buf.write('RIFF', offset, 'ascii'); offset += 4;
  buf.writeUInt32LE(totalSize, offset); offset += 4;
  buf.write('WAVE', offset, 'ascii'); offset += 4;

  buf.write('fmt ', offset, 'ascii'); offset += 4;
  buf.writeUInt32LE(fmtSize, offset); offset += 4;
  buf.writeUInt16LE(1, offset); offset += 2; // PCM
  buf.writeUInt16LE(1, offset); offset += 2; // mono
  buf.writeUInt32LE(16000, offset); offset += 4; // sampleRate
  buf.writeUInt32LE(32000, offset); offset += 4; // byteRate
  buf.writeUInt16LE(2, offset); offset += 2; // blockAlign
  buf.writeUInt16LE(16, offset); offset += 2; // bitsPerSample

  buf.write(extraChunkId.slice(0, 4).padEnd(4, ' '), offset, 'ascii'); offset += 4;
  buf.writeUInt32LE(extraChunkSize, offset); offset += 4;
  extraData.copy(buf, offset); offset += extraChunkSize + pad;

  buf.write('data', offset, 'ascii'); offset += 4;
  buf.writeUInt32LE(pcmBytes, offset);
  return buf;
}

describe('tencent-asr crypto, signatures, wav validation, and dual engines', () => {
  it('round-trips AES-256-GCM secretKey encryption and masks secretId', () => {
    const enc = encryptSecretKey('my-super-secret-key', 'jwt-master-secret');
    expect(enc.startsWith('enc:v1:')).toBe(true);
    expect(enc).not.toContain('my-super-secret-key');
    expect(decryptSecretKey(enc, 'jwt-master-secret')).toBe('my-super-secret-key');
    expect(() => decryptSecretKey(enc, 'wrong-master-secret')).toThrow();
    expect(() => decryptSecretKey('plaintext-not-encrypted', 'jwt-master-secret')).toThrow();

    expect(maskSecretId('AKID1234567890abcd')).toBe('AKID****abcd');
    expect(maskSecretId('SHORT1')).toBe('SH****T1');
    expect(maskSecretId('')).toBe('');
  });

  it('generates and validates 16kHz mono 16-bit WAV and rejects invalid/oversized/zero-data buffers', () => {
    const wav = generateSilentWav16k(1);
    expect(wav.length).toBe(44 + 32000);
    expect(validateWavBuffer(wav)).toEqual({ ok: true, durationSec: 1 });
    expect(validateWavBuffer(Buffer.from('not-a-wav')).ok).toBe(false);
    expect(validateWavBuffer(wav, 100).ok).toBe(false);

    // Zero-length data chunk must be rejected
    const zeroDataWav = generateSilentWav16k(1).subarray(0, 44);
    zeroDataWav.writeUInt32LE(36, 4);
    zeroDataWav.writeUInt32LE(0, 40);
    expect(validateWavBuffer(zeroDataWav).ok).toBe(false);

    // Extra metadata chunk before data chunk must still compute accurate duration
    const wavWithList = buildWavWithExtraChunk('LIST', Buffer.from('abc'), 64000);
    expect(validateWavBuffer(wavWithList)).toEqual({ ok: true, durationSec: 2 });
  });

  it('builds deterministic Flash HMAC-SHA1 and TC3-HMAC-SHA256 headers and classifies errors', () => {
    const creds = { appId: '1250000001', secretId: 'AKIDTEST1234', secretKey: 'SECRETKEY5678' };
    const flash = buildFlashAsrRequest(creds, 1700000000);
    const flash2 = buildFlashAsrRequest(creds, 1700000000);
    expect(flash).toEqual(flash2);
    expect(flash.url).toContain('https://asr.cloud.tencent.com/asr/flash/v1/1250000001?');
    expect(flash.url).toContain('engine_type=16k_zh');
    expect(flash.url).toContain('voice_format=wav');
    expect(flash.authorization.length).toBeGreaterThan(20);

    const tc3 = buildTc3Headers(creds, 'CreateRecTask', '{"EngineModelType":"16k_zh"}', 1700000000);
    expect(tc3['X-TC-Action']).toBe('CreateRecTask');
    expect(tc3['X-TC-Version']).toBe('2019-06-14');
    expect(tc3['X-TC-Timestamp']).toBe('1700000000');
    expect(tc3.Host).toBe('asr.tencentcloudapi.com');
    expect(tc3.Authorization).toContain('TC3-HMAC-SHA256 Credential=AKIDTEST1234/2023-11-14/asr/tc3_request');

    expect(classifyTencentAsrError('FailedOperation.UserHasNoFreeAmount', '资源包已用尽')).toBe('quota_exhausted');
    expect(classifyTencentAsrError('FailedOperation.UserHasNoAmount', '欠费')).toBe('quota_exhausted');
    expect(classifyTencentAsrError('AuthFailure.SignatureFailure', '签名错误')).toBe('auth_error');
    expect(classifyTencentAsrError('RequestLimitExceeded', '限频')).toBe('rate_limited');
    expect(classifyTencentAsrError('InvalidParameter.InvalidAudio', '音频格式不支持')).toBe('invalid_audio');
    expect(classifyTencentAsrError('InternalError', '服务内部错误')).toBe('transient');
  });

  it('parses Flash success, empty-speech silence, and Flash error responses', async () => {
    const creds = { appId: '1250000001', secretId: 'AKIDTEST1234', secretKey: 'SECRETKEY5678' };
    const wav = generateSilentWav16k(1);

    const flashFetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({
        code: 0,
        message: 'success',
        request_id: 'req-1',
        audio_duration: 1200,
        flash_result: [{ text: '', sentence_list: [] }],
      }), { status: 200 }),
    );
    const flashRes = await callTencentFlashAsr(creds, wav, flashFetch as unknown as typeof fetch);
    expect(flashRes).toMatchObject({ ok: true, engine: 'flash', text: '', audioDurationSec: 2, requestId: 'req-1' });

    const quotaFetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({
        code: 4004,
        message: 'FailedOperation.UserHasNoFreeAmount: 本月免费资源包已用尽',
      }), { status: 200 }),
    );
    const quotaRes = await callTencentFlashAsr(creds, wav, quotaFetch as unknown as typeof fetch);
    expect(quotaRes).toMatchObject({ ok: false, engine: 'flash', errorClass: 'quota_exhausted' });

    // Invalid WAV must short-circuit without network calls
    const neverCalledFetch = vi.fn();
    const invalidRes = await callTencentFlashAsr(creds, Buffer.from('bad'), neverCalledFetch as unknown as typeof fetch);
    expect(invalidRes).toMatchObject({ ok: false, engine: 'flash', errorClass: 'invalid_audio' });
    expect(neverCalledFetch).not.toHaveBeenCalled();
  });

  it('parses RecFile polling lifecycle, ResultDetail fallback, failures, and timeout', async () => {
    const creds = { appId: '1250000001', secretId: 'AKIDTEST1234', secretKey: 'SECRETKEY5678' };
    const wav = generateSilentWav16k(1);

    const recFetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ Response: { Data: { TaskId: 9981 }, RequestId: 'r1' } })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ Response: { Data: { Status: 1 } } })))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        Response: {
          Data: {
            Status: 2,
            Result: '[0:0.000,0:2.500]  这款全实木衣帽架今天199',
            AudioDuration: 2.2,
          },
          RequestId: 'r2',
        },
      })));
    const recRes = await callTencentRecFileAsr(creds, wav, {
      fetchImpl: recFetch as unknown as typeof fetch,
      pollIntervalMs: 1,
      maxWaitMs: 1000,
    });
    expect(recRes).toMatchObject({ ok: true, engine: 'rec_file', audioDurationSec: 3 });
    expect(recRes.ok && recRes.text).toBe('这款全实木衣帽架今天199');

    // ResultDetail[].FinalSentence fallback
    const detailFetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ Response: { Data: { TaskId: 9982 } } })))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        Response: {
          Data: {
            Status: 2,
            ResultDetail: [
              { FinalSentence: '第一句欢迎来到直播间。' },
              { FinalSentence: '第二句全实木承重不摇晃。' },
            ],
            AudioDuration: 4.1,
          },
        },
      })));
    const detailRes = await callTencentRecFileAsr(creds, wav, {
      fetchImpl: detailFetch as unknown as typeof fetch,
      pollIntervalMs: 1,
      maxWaitMs: 1000,
    });
    expect(detailRes).toMatchObject({
      ok: true,
      engine: 'rec_file',
      text: '第一句欢迎来到直播间。\n第二句全实木承重不摇晃。',
      audioDurationSec: 5,
    });

    // Status === 3 task failure classification
    const failFetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ Response: { Data: { TaskId: 99825 } } })))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        Response: { Data: { Status: 3, ErrorMsg: 'UserHasNoAmount: 账号已欠费' } },
      })));
    const failRes = await callTencentRecFileAsr(creds, wav, {
      fetchImpl: failFetch as unknown as typeof fetch,
      pollIntervalMs: 1,
      maxWaitMs: 1000,
    });
    expect(failRes).toMatchObject({ ok: false, engine: 'rec_file', errorClass: 'quota_exhausted' });

    // Polling timeout (must construct a fresh Response per fetch call)
    let callIdx = 0;
    const timeoutFetch = vi.fn(async () => {
      callIdx += 1;
      if (callIdx === 1) {
        return new Response(JSON.stringify({ Response: { Data: { TaskId: 9983 } } }));
      }
      return new Response(JSON.stringify({ Response: { Data: { Status: 1 } } }));
    });
    const timeoutRes = await callTencentRecFileAsr(creds, wav, {
      fetchImpl: timeoutFetch as unknown as typeof fetch,
      pollIntervalMs: 5,
      maxWaitMs: 15,
    });
    expect(timeoutRes).toMatchObject({ ok: false, engine: 'rec_file', errorClass: 'transient', errorCode: 'TASK_TIMEOUT' });
  });
});
