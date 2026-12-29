import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
} from 'node:crypto';
import type { AsrEngineKind } from '@douyin-assistant/shared';

export interface TencentAsrCredentials {
  appId: string;
  secretId: string;
  secretKey: string;
}

export type TencentAsrErrorClass =
  | 'quota_exhausted'
  | 'auth_error'
  | 'rate_limited'
  | 'transient'
  | 'invalid_audio';

export type TencentAsrResult =
  | {
      ok: true;
      engine: AsrEngineKind;
      text: string;
      audioDurationSec: number;
      latencyMs: number;
      requestId?: string;
    }
  | {
      ok: false;
      engine: AsrEngineKind;
      errorClass: TencentAsrErrorClass;
      errorCode: string;
      errorMessage: string;
      latencyMs: number;
    };

const DEFAULT_MAX_WAV_BYTES = 5 * 1024 * 1024;
const DEFAULT_MAX_WAV_DURATION_SEC = 300;
const FLASH_MAX_WAV_DURATION_SEC = 65;
const MAX_CONSECUTIVE_POLL_ERRORS = 3;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const FLASH_ASR_HOST = 'asr.cloud.tencent.com';
const TC3_ASR_HOST = 'asr.tencentcloudapi.com';
const TC3_ASR_SERVICE = 'asr';
const TC3_ASR_VERSION = '2019-06-14';
const ENC_PREFIX = 'enc:v1:';

interface FlashAsrApiResponse {
  code?: number;
  message?: string;
  request_id?: string;
  audio_duration?: number;
  flash_result?: Array<{
    text?: string;
  }>;
}

interface Tc3ErrorBody {
  Code?: string;
  Message?: string;
}

interface Tc3CreateRecTaskResponse {
  Response?: {
    Data?: {
      TaskId?: number;
    };
    Error?: Tc3ErrorBody;
    RequestId?: string;
  };
}

interface Tc3DescribeTaskStatusResponse {
  Response?: {
    Data?: {
      TaskId?: number;
      Status?: number;
      StatusStr?: string;
      Result?: string;
      ResultDetail?: Array<{
        FinalSentence?: string;
      }>;
      AudioDuration?: number;
      ErrorMsg?: string;
    };
    Error?: Tc3ErrorBody;
    RequestId?: string;
  };
}

function deriveAesKey(masterSecret: string): Buffer {
  return createHash('sha256').update(masterSecret, 'utf8').digest();
}

function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function createTimeoutSignal(timeoutMs: number): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const safeMs = Math.max(1, timeoutMs);
  const timer = setTimeout(() => {
    controller.abort(new Error(`Request timed out after ${safeMs}ms`));
  }, safeMs);
  return {
    signal: controller.signal,
    cleanup: () => clearTimeout(timer),
  };
}

function classifyWithHttpFallback(
  code: string,
  message: string,
  httpStatus: number,
): TencentAsrErrorClass {
  const primary = classifyTencentAsrError(code, message);
  if (primary !== 'transient') {
    return primary;
  }
  if (httpStatus === 401 || httpStatus === 403 || httpStatus === 429) {
    return classifyTencentAsrError(`HTTP_${httpStatus}`, message);
  }
  return primary;
}

function parseJsonSafe<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function extractRecFileText(data: NonNullable<NonNullable<Tc3DescribeTaskStatusResponse['Response']>['Data']>): string {
  if (Array.isArray(data.ResultDetail) && data.ResultDetail.length > 0) {
    const sentences = data.ResultDetail
      .map((item) => (typeof item.FinalSentence === 'string' ? item.FinalSentence.trim() : ''))
      .filter(Boolean);
    if (sentences.length > 0) {
      return sentences.join('\n');
    }
  }

  if (typeof data.Result === 'string' && data.Result.trim()) {
    return data.Result
      .split(/\r?\n/)
      .map((line) => line.replace(/^\[\d+:\d+(?:\.\d+)?,\d+:\d+(?:\.\d+)?\]\s*/, '').trim())
      .filter(Boolean)
      .join('\n');
  }

  return '';
}

function failureResult(
  engine: AsrEngineKind,
  errorClass: TencentAsrErrorClass,
  errorCode: string,
  errorMessage: string,
  startedAt: number,
): TencentAsrResult {
  return {
    ok: false,
    engine,
    errorClass,
    errorCode,
    errorMessage,
    latencyMs: Math.max(0, Date.now() - startedAt),
  };
}

export function encryptSecretKey(plain: string, masterSecret: string): string {
  const key = deriveAesKey(masterSecret);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecretKey(stored: string, masterSecret: string): string {
  if (!stored.startsWith(ENC_PREFIX)) {
    throw new Error('Invalid encrypted secretKey format');
  }
  const rest = stored.slice(ENC_PREFIX.length);
  const parts = rest.split(':');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted secretKey payload');
  }
  const [ivHex, tagHex, dataHex] = parts;
  if (!ivHex || !tagHex || dataHex === undefined) {
    throw new Error('Incomplete encrypted secretKey payload');
  }
  const key = deriveAesKey(masterSecret);
  const iv = Buffer.from(ivHex, 'hex');
  const tag = Buffer.from(tagHex, 'hex');
  const ciphertext = Buffer.from(dataHex, 'hex');
  if (iv.length !== 12 || tag.length !== 16) {
    throw new Error('Invalid IV or auth tag length');
  }
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

export function maskSecretId(secretId: string): string {
  const trimmed = String(secretId || '').trim();
  if (!trimmed) return '';
  if (trimmed.length <= 4) {
    return '*'.repeat(trimmed.length);
  }
  if (trimmed.length <= 8) {
    return `${trimmed.slice(0, 2)}****${trimmed.slice(-2)}`;
  }
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
}

export function generateSilentWav16k(durationSec = 1): Buffer {
  const safeDuration = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 1;
  const sampleRate = 16000;
  const numChannels = 1;
  const bitsPerSample = 16;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const numSamples = Math.max(1, Math.round(safeDuration * sampleRate));
  const dataSize = numSamples * blockAlign;

  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

export function validateWavBuffer(
  buf: Buffer,
  maxBytes = DEFAULT_MAX_WAV_BYTES,
  options?: { maxDurationSec?: number; engine?: AsrEngineKind },
): { ok: true; durationSec: number } | { ok: false; error: string } {
  if (!Buffer.isBuffer(buf)) {
    return { ok: false, error: '音频数据必须是 Buffer' };
  }
  if (buf.length < 44) {
    return { ok: false, error: 'WAV 文件头部不足 44 字节' };
  }
  if (buf.length > maxBytes) {
    return { ok: false, error: `WAV 文件大小 (${buf.length} bytes) 超过上限 (${maxBytes} bytes)` };
  }
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    return { ok: false, error: '非有效的 RIFF/WAVE 格式文件' };
  }

  let foundFmt = false;
  let foundData = false;
  let byteRate = 0;
  let dataSize = 0;
  let offset = 12;

  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const payloadStart = offset + 8;
    const payloadEnd = payloadStart + chunkSize;

    if (payloadEnd > buf.length) {
      return { ok: false, error: `WAV chunk "${chunkId}" 长度 (${chunkSize}) 越界` };
    }

    if (chunkId === 'fmt ') {
      if (chunkSize < 16) {
        return { ok: false, error: 'WAV fmt chunk 长度不足 16 字节' };
      }
      const audioFormat = buf.readUInt16LE(payloadStart);
      const numChannels = buf.readUInt16LE(payloadStart + 2);
      const sampleRate = buf.readUInt32LE(payloadStart + 4);
      byteRate = buf.readUInt32LE(payloadStart + 8);
      const bitsPerSample = buf.readUInt16LE(payloadStart + 14);
      if (audioFormat !== 1) {
        return { ok: false, error: `仅支持 PCM (audioFormat=1) WAV 音频，当前格式为 ${audioFormat}` };
      }
      if (
        numChannels <= 0 ||
        sampleRate <= 0 ||
        byteRate <= 0 ||
        bitsPerSample <= 0 ||
        bitsPerSample % 8 !== 0
      ) {
        return { ok: false, error: 'WAV fmt 参数无效' };
      }
      const expectedByteRate = sampleRate * numChannels * (bitsPerSample / 8);
      if (byteRate !== expectedByteRate) {
        return {
          ok: false,
          error: `WAV byteRate (${byteRate}) 与 PCM 参数期望值 (${expectedByteRate}) 不一致`,
        };
      }
      foundFmt = true;
    } else if (chunkId === 'data') {
      dataSize = chunkSize;
      foundData = true;
    }

    offset = payloadEnd + (chunkSize % 2);
  }

  if (!foundFmt || byteRate <= 0) {
    return { ok: false, error: 'WAV 缺少有效 fmt chunk' };
  }
  if (!foundData || dataSize <= 0) {
    return { ok: false, error: 'WAV 缺少有效 data chunk 或音频数据为空' };
  }

  const durationSec = Number((dataSize / byteRate).toFixed(3));
  const rawCap =
    options?.maxDurationSec ??
    (options?.engine === 'flash' ? FLASH_MAX_WAV_DURATION_SEC : DEFAULT_MAX_WAV_DURATION_SEC);
  const maxDurationSec =
    typeof rawCap === 'number' && Number.isFinite(rawCap) && rawCap > 0
      ? Math.min(DEFAULT_MAX_WAV_DURATION_SEC, rawCap)
      : DEFAULT_MAX_WAV_DURATION_SEC;
  if (durationSec > maxDurationSec) {
    return {
      ok: false,
      error: `WAV 音频时长 (${durationSec}s) 超过单切片上限 (${maxDurationSec}s)`,
    };
  }
  return { ok: true, durationSec };
}

export function buildFlashAsrRequest(
  creds: TencentAsrCredentials,
  nowSec = Math.floor(Date.now() / 1000),
): { url: string; authorization: string } {
  const appId = creds.appId.trim();
  const params: Record<string, string> = {
    convert_num_mode: '1',
    engine_type: '16k_zh',
    first_channel_only: '1',
    secretid: creds.secretId.trim(),
    timestamp: String(Math.floor(nowSec)),
    voice_format: 'wav',
  };

  const sortedQuery = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join('&');

  const pathWithQuery = `/asr/flash/v1/${appId}?${sortedQuery}`;
  const signSource = `POST${FLASH_ASR_HOST}${pathWithQuery}`;
  const authorization = createHmac('sha1', creds.secretKey).update(signSource, 'utf8').digest('base64');

  return {
    url: `https://${FLASH_ASR_HOST}${pathWithQuery}`,
    authorization,
  };
}

export function buildTc3Headers(
  creds: TencentAsrCredentials,
  action: string,
  payloadJson: string,
  nowSec = Math.floor(Date.now() / 1000),
): Record<string, string> {
  const ts = Math.floor(nowSec);
  const date = new Date(ts * 1000).toISOString().slice(0, 10);
  const contentType = 'application/json; charset=utf-8';
  const signedHeaders = 'content-type;host;x-tc-action';
  const canonicalHeaders =
    `content-type:${contentType}\n` +
    `host:${TC3_ASR_HOST}\n` +
    `x-tc-action:${action.toLowerCase()}\n`;
  const hashedPayload = sha256Hex(payloadJson);
  const canonicalRequest = [
    'POST',
    '/',
    '',
    canonicalHeaders,
    signedHeaders,
    hashedPayload,
  ].join('\n');

  const credentialScope = `${date}/${TC3_ASR_SERVICE}/tc3_request`;
  const stringToSign = [
    'TC3-HMAC-SHA256',
    String(ts),
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const secretDate = hmacSha256(`TC3${creds.secretKey}`, date);
  const secretService = hmacSha256(secretDate, TC3_ASR_SERVICE);
  const secretSigning = hmacSha256(secretService, 'tc3_request');
  const signature = hmacSha256(secretSigning, stringToSign).toString('hex');

  const authorization =
    `TC3-HMAC-SHA256 Credential=${creds.secretId.trim()}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    Authorization: authorization,
    'Content-Type': contentType,
    Host: TC3_ASR_HOST,
    'X-TC-Action': action,
    'X-TC-Timestamp': String(ts),
    'X-TC-Version': TC3_ASR_VERSION,
  };
}

export function classifyTencentAsrError(code: string, message: string): TencentAsrErrorClass {
  const codeText = String(code || '').trim();
  const msgText = String(message || '').trim();
  const combined = `${codeText} ${msgText}`.toLowerCase();

  if (
    codeText === '4004' ||
    codeText === '4005' ||
    codeText.includes('UserHasNoAmount') ||
    codeText.includes('UserHasNoFreeAmount') ||
    codeText.includes('ResourcePackageExhausted') ||
    codeText.includes('InsufficientBalance') ||
    combined.includes('userhasnoamount') ||
    combined.includes('userhasnofreeamount') ||
    combined.includes('资源包耗尽') ||
    combined.includes('资源包已耗尽') ||
    combined.includes('资源包已用尽') ||
    combined.includes('资源包用尽') ||
    combined.includes('免费额度已用尽') ||
    combined.includes('额度已用尽') ||
    combined.includes('额度耗尽') ||
    combined.includes('无可用资源包') ||
    combined.includes('余额不足') ||
    combined.includes('欠费') ||
    combined.includes('no free amount') ||
    combined.includes('quota exhausted') ||
    combined.includes('insufficient balance')
  ) {
    return 'quota_exhausted';
  }

  if (
    codeText === '4002' ||
    codeText === '4003' ||
    codeText.startsWith('AuthFailure') ||
    codeText.includes('SignatureFailure') ||
    codeText.includes('UnauthorizedOperation') ||
    codeText.includes('InvalidCredential') ||
    codeText.includes('SecretIdNotFound') ||
    codeText === 'MISSING_CREDENTIALS' ||
    codeText === 'HTTP_401' ||
    codeText === 'HTTP_403' ||
    combined.includes('signaturefailure') ||
    combined.includes('authfailure') ||
    combined.includes('signaturedoesnotmatch') ||
    combined.includes('签名错误') ||
    combined.includes('签名失败') ||
    combined.includes('鉴权失败') ||
    combined.includes('认证失败') ||
    combined.includes('服务未开通') ||
    combined.includes('authentication failed')
  ) {
    return 'auth_error';
  }

  if (
    codeText === '4006' ||
    codeText.includes('RequestLimitExceeded') ||
    codeText.includes('LimitExceeded') ||
    codeText.includes('TooManyRequests') ||
    codeText === 'HTTP_429' ||
    codeText === '429' ||
    combined.includes('并发超限') ||
    combined.includes('超过并发') ||
    combined.includes('限频') ||
    combined.includes('频率限制') ||
    combined.includes('请求过于频繁') ||
    combined.includes('rate limit') ||
    combined.includes('too many requests')
  ) {
    return 'rate_limited';
  }

  if (
    codeText === '4007' ||
    codeText === 'INVALID_WAV' ||
    codeText.includes('InvalidAudio') ||
    codeText.includes('UnsupportedAudio') ||
    codeText.includes('AudioDecodeFailed') ||
    codeText.includes('AudioTooLong') ||
    combined.includes('音频格式') ||
    combined.includes('音频过长') ||
    combined.includes('音频过大') ||
    combined.includes('采样率') ||
    combined.includes('解码失败') ||
    combined.includes('invalid audio') ||
    combined.includes('invalid wav')
  ) {
    return 'invalid_audio';
  }

  return 'transient';
}

export async function callTencentFlashAsr(
  creds: TencentAsrCredentials,
  wavBuffer: Buffer,
  fetchImpl: typeof fetch = fetch,
  options?: { timeoutMs?: number },
): Promise<TencentAsrResult> {
  const startedAt = Date.now();
  const wavCheck = validateWavBuffer(wavBuffer, DEFAULT_MAX_WAV_BYTES, { engine: 'flash' });
  if (!wavCheck.ok) {
    return failureResult('flash', 'invalid_audio', 'INVALID_WAV', wavCheck.error, startedAt);
  }

  if (!creds.appId.trim() || !creds.secretId.trim() || !creds.secretKey.trim()) {
    return failureResult('flash', 'auth_error', 'MISSING_CREDENTIALS', '腾讯云 ASR 凭据不完整', startedAt);
  }

  const { url, authorization } = buildFlashAsrRequest(creds);
  const timeoutMs = options?.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const { signal, cleanup } = createTimeoutSignal(timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        Authorization: authorization,
        'Content-Type': 'application/octet-stream',
      },
      body: new Uint8Array(wavBuffer),
      signal,
    });

    const rawBody = await res.text();
    const parsed = parseJsonSafe<FlashAsrApiResponse>(rawBody);

    if (!parsed) {
      const code = `HTTP_${res.status}`;
      const msg = rawBody.slice(0, 200) || `Flash ASR 返回非 JSON 响应 (${res.status})`;
      return failureResult('flash', classifyTencentAsrError(code, msg), code, msg, startedAt);
    }

    if (parsed.code !== 0) {
      const code = parsed.code !== undefined ? String(parsed.code) : `HTTP_${res.status}`;
      const msg = parsed.message || `Flash ASR 请求失败 (${code})`;
      return failureResult('flash', classifyWithHttpFallback(code, msg, res.status), code, msg, startedAt);
    }

    if (!res.ok) {
      const code = `HTTP_${res.status}`;
      const msg = parsed.message || `Flash ASR HTTP ${res.status}`;
      return failureResult('flash', classifyTencentAsrError(code, msg), code, msg, startedAt);
    }

    const text = Array.isArray(parsed.flash_result)
      ? parsed.flash_result
          .map((item) => (typeof item.text === 'string' ? item.text.trim() : ''))
          .filter(Boolean)
          .join('\n')
      : '';

    const rawDurationSec =
      typeof parsed.audio_duration === 'number' && parsed.audio_duration > 0
        ? parsed.audio_duration / 1000
        : wavCheck.durationSec;

    return {
      ok: true,
      engine: 'flash',
      text,
      audioDurationSec: Math.max(1, Math.ceil(rawDurationSec)),
      latencyMs: Math.max(0, Date.now() - startedAt),
      requestId: parsed.request_id,
    };
  } catch (err) {
    if (signal.aborted) {
      return failureResult(
        'flash',
        'transient',
        'REQUEST_TIMEOUT',
        `Flash ASR 请求超时 (${timeoutMs}ms)`,
        startedAt,
      );
    }
    const msg = err instanceof Error ? err.message : String(err);
    return failureResult('flash', 'transient', 'NETWORK_ERROR', msg, startedAt);
  } finally {
    cleanup();
  }
}

export async function callTencentRecFileAsr(
  creds: TencentAsrCredentials,
  wavBuffer: Buffer,
  options?: {
    fetchImpl?: typeof fetch;
    pollIntervalMs?: number;
    maxWaitMs?: number;
    requestTimeoutMs?: number;
  },
): Promise<TencentAsrResult> {
  const startedAt = Date.now();
  const wavCheck = validateWavBuffer(wavBuffer);
  if (!wavCheck.ok) {
    return failureResult('rec_file', 'invalid_audio', 'INVALID_WAV', wavCheck.error, startedAt);
  }

  if (!creds.secretId.trim() || !creds.secretKey.trim()) {
    return failureResult('rec_file', 'auth_error', 'MISSING_CREDENTIALS', '腾讯云 ASR 凭据不完整', startedAt);
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const pollIntervalMs = options?.pollIntervalMs ?? 1500;
  const maxWaitMs = options?.maxWaitMs ?? 90_000;
  const requestTimeoutMs = options?.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const endpoint = `https://${TC3_ASR_HOST}`;
  const deadline = startedAt + maxWaitMs;

  const createPayloadJson = JSON.stringify({
    EngineModelType: '16k_zh',
    ChannelNum: 1,
    ResTextFormat: 2,
    SourceType: 1,
    Data: wavBuffer.toString('base64'),
    DataLen: wavBuffer.length,
  });

  let taskId: number | undefined;
  const createTimeoutMs = Math.max(1, Math.min(requestTimeoutMs, maxWaitMs));
  const createAbort = createTimeoutSignal(createTimeoutMs);
  try {
    const createRes = await fetchImpl(endpoint, {
      method: 'POST',
      headers: buildTc3Headers(creds, 'CreateRecTask', createPayloadJson),
      body: createPayloadJson,
      signal: createAbort.signal,
    });
    const rawCreate = await createRes.text();
    const parsedCreate = parseJsonSafe<Tc3CreateRecTaskResponse>(rawCreate);

    if (!parsedCreate?.Response) {
      const code = `HTTP_${createRes.status}`;
      const msg = rawCreate.slice(0, 200) || `CreateRecTask 返回非 JSON 响应 (${createRes.status})`;
      return failureResult('rec_file', classifyTencentAsrError(code, msg), code, msg, startedAt);
    }

    if (parsedCreate.Response.Error) {
      const code = parsedCreate.Response.Error.Code || 'TC3_ERROR';
      const msg = parsedCreate.Response.Error.Message || code;
      return failureResult(
        'rec_file',
        classifyWithHttpFallback(code, msg, createRes.status),
        code,
        msg,
        startedAt,
      );
    }

    if (!createRes.ok) {
      const code = `HTTP_${createRes.status}`;
      return failureResult('rec_file', classifyTencentAsrError(code, rawCreate), code, rawCreate || code, startedAt);
    }

    taskId = parsedCreate.Response.Data?.TaskId;
    if (typeof taskId !== 'number') {
      return failureResult('rec_file', 'transient', 'MISSING_TASK_ID', 'CreateRecTask 未返回 TaskId', startedAt);
    }
  } catch (err) {
    if (createAbort.signal.aborted) {
      return failureResult(
        'rec_file',
        'transient',
        'REQUEST_TIMEOUT',
        `CreateRecTask 请求超时 (${createTimeoutMs}ms)`,
        startedAt,
      );
    }
    const msg = err instanceof Error ? err.message : String(err);
    return failureResult('rec_file', 'transient', 'NETWORK_ERROR', msg, startedAt);
  } finally {
    createAbort.cleanup();
  }

  const statusPayloadJson = JSON.stringify({ TaskId: taskId });
  let consecutivePollErrors = 0;

  while (Date.now() < deadline) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const waitMs =
      consecutivePollErrors > 0
        ? Math.min(pollIntervalMs * (1 << consecutivePollErrors), 5_000)
        : pollIntervalMs;
    await sleep(Math.min(waitMs, remaining));

    const remainingAfterSleep = deadline - Date.now();
    if (remainingAfterSleep <= 0) break;

    const pollTimeoutMs = Math.max(1, Math.min(requestTimeoutMs, remainingAfterSleep));
    const pollAbort = createTimeoutSignal(pollTimeoutMs);
    try {
      const statusRes = await fetchImpl(endpoint, {
        method: 'POST',
        headers: buildTc3Headers(creds, 'DescribeTaskStatus', statusPayloadJson),
        body: statusPayloadJson,
        signal: pollAbort.signal,
      });
      const rawStatus = await statusRes.text();
      const parsedStatus = parseJsonSafe<Tc3DescribeTaskStatusResponse>(rawStatus);

      if (!parsedStatus?.Response) {
        const code = `HTTP_${statusRes.status}`;
        const msg = rawStatus.slice(0, 200) || `DescribeTaskStatus 返回非 JSON 响应 (${statusRes.status})`;
        const errorClass = classifyTencentAsrError(code, msg);
        if (errorClass === 'transient' || errorClass === 'rate_limited') {
          consecutivePollErrors += 1;
          if (consecutivePollErrors < MAX_CONSECUTIVE_POLL_ERRORS && Date.now() < deadline) {
            continue;
          }
        }
        return failureResult('rec_file', errorClass, code, msg, startedAt);
      }

      if (parsedStatus.Response.Error) {
        const code = parsedStatus.Response.Error.Code || 'TC3_ERROR';
        const msg = parsedStatus.Response.Error.Message || code;
        const errorClass = classifyWithHttpFallback(code, msg, statusRes.status);
        if (errorClass === 'transient' || errorClass === 'rate_limited') {
          consecutivePollErrors += 1;
          if (consecutivePollErrors < MAX_CONSECUTIVE_POLL_ERRORS && Date.now() < deadline) {
            continue;
          }
        }
        return failureResult('rec_file', errorClass, code, msg, startedAt);
      }

      if (!statusRes.ok) {
        const code = `HTTP_${statusRes.status}`;
        const errorClass = classifyTencentAsrError(code, rawStatus);
        if (errorClass === 'transient' || errorClass === 'rate_limited') {
          consecutivePollErrors += 1;
          if (consecutivePollErrors < MAX_CONSECUTIVE_POLL_ERRORS && Date.now() < deadline) {
            continue;
          }
        }
        return failureResult('rec_file', errorClass, code, rawStatus || code, startedAt);
      }

      consecutivePollErrors = 0;

      const data = parsedStatus.Response.Data;
      if (!data) continue;

      if (data.Status === 2) {
        const text = extractRecFileText(data);
        const rawSec =
          typeof data.AudioDuration === 'number' && data.AudioDuration > 0
            ? data.AudioDuration
            : wavCheck.durationSec;
        return {
          ok: true,
          engine: 'rec_file',
          text,
          audioDurationSec: Math.max(1, Math.ceil(rawSec)),
          latencyMs: Math.max(0, Date.now() - startedAt),
          requestId: parsedStatus.Response.RequestId,
        };
      }

      if (data.Status === 3) {
        const errMsg = data.ErrorMsg || '录音文件识别任务失败';
        return failureResult(
          'rec_file',
          classifyTencentAsrError('FailedOperation.TaskFailed', errMsg),
          'FailedOperation.TaskFailed',
          errMsg,
          startedAt,
        );
      }
    } catch (err) {
      if (pollAbort.signal.aborted) {
        if (Date.now() >= deadline) {
          break;
        }
        consecutivePollErrors += 1;
        if (consecutivePollErrors < MAX_CONSECUTIVE_POLL_ERRORS && Date.now() < deadline) {
          continue;
        }
        return failureResult(
          'rec_file',
          'transient',
          'REQUEST_TIMEOUT',
          `DescribeTaskStatus 请求超时 (${pollTimeoutMs}ms)`,
          startedAt,
        );
      }
      const msg = err instanceof Error ? err.message : String(err);
      consecutivePollErrors += 1;
      if (consecutivePollErrors < MAX_CONSECUTIVE_POLL_ERRORS && Date.now() < deadline) {
        continue;
      }
      return failureResult('rec_file', 'transient', 'NETWORK_ERROR', msg, startedAt);
    } finally {
      pollAbort.cleanup();
    }
  }

  return failureResult(
    'rec_file',
    'transient',
    'TASK_TIMEOUT',
    `RecFile ASR 任务 ${taskId} 轮询超时 (${maxWaitMs}ms)`,
    startedAt,
  );
}
