# Live Audio Recording, Multi-Account Tencent ASR & AI Script Studio Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add live-room audio recording to the Chrome MV3 extension, a multi-account Tencent Cloud ASR quota-monitoring & auto-failover pool plus dual-mode AI host-script optimizer to `cloud-server`, and employee recording permissions + Audio Script Studio UI to `cloud-admin`.

**Architecture:** The extension captures tab audio inside a single-instance MV3 Offscreen Document (hybrid `tabCapture` + `desktopCapture` fallback), encodes 60–90s silence-bounded 16kHz mono WAV chunks, and uploads them to `cloud-server`. `cloud-server` routes chunks across multiple Tencent Cloud accounts (`flash` 5h/mo + `rec_file` 10h/mo, zero COS, zero external SDK), meters usage in Asia/Shanghai monthly ledgers with instant error-code failover and pool-exhausted auto-stop, stores transcripts only (zero raw WAV retention), and runs single-shot (≤30 min) or two-stage Map-Reduce (>30 min) LLM analysis anchored to store product specs and forbidden phrases. `cloud-admin` stays admin-only, adds per-user recording & ASR-management permission switches, and adds an Audio Script Studio page with live quota progress bars and script rewriting workflows.

**Tech Stack:** TypeScript 5, pnpm monorepo, Chrome Manifest V3 (`tabCapture`, `activeTab`, `desktopCapture`, `offscreen`), Node.js (`node:crypto`, `fetch`, `ws`, atomic JSON/JSONL persistence), React 18, Vite, esbuild, Vitest.

**Spec:** [2026-12-25-live-audio-script-studio-design.md](file:///Users/zhangqiang/抖音互动助手/docs/superpowers/specs/2026-12-25-live-audio-script-studio-design.md)

## Global Constraints

- `apps/cloud-server` MUST add zero external Tencent SDK dependencies (use Node.js built-in `node:crypto` + native `fetch` only) and persist state using atomic JSON (`writeJsonAtomic`) / JSONL files under `dataDir`.
- Tencent `secretKey` MUST NEVER be returned in any API response, WebSocket payload, log entry, or export bundle; encrypt/obfuscate at rest and mask `secretId` in all public responses.
- `apps/cloud-admin` MUST remain strictly `role === 'admin'` login-only; default permissions: super-admin all `true`, normal admin `canRecordLiveAudio: true`, `canManageAudioScripts: true`, `canManageAsrAccounts: false`, operator `canRecordLiveAudio: false`.
- Raw WAV audio chunks MUST be processed in memory and discarded immediately after transcription (zero long-term WAV files stored on disk); on full-pool exhaustion, `cloud-server` returns `HTTP 429` with `code: 'ASR_POOL_EXHAUSTED'` and the extension immediately auto-stops recording.
- Extension Manifest V3 rules: no inline scripts in `offscreen.html`, no `chrome.storage`/`chrome.tabs` calls inside `offscreen.js`, capture state machine locked in `chrome.storage.session`, silence-bounded 16kHz mono 16-bit PCM WAV slices (60s soft / 90s hard max ≤ 2.88MB binary / 3.84MB Base64).
- All AI-generated scripts, FAQs, and shortcuts MUST pass existing `filterRepliesByForbiddenPhrases` checks; violating FAQ/shortcut suggestions MUST be blocked from `apply-to-library`.
- Every task MUST leave `pnpm typecheck` and targeted `pnpm vitest run` green before commit.

## Review Focus

- **Asia/Shanghai month rollover vs UTC midnight:** An account marked `flashExhausted: true` on `2026-12-31 23:55+08:00` must reset cleanly at `2027-01-01 00:05+08:00` (not `08:00+08:00`) — pinned in Task 3.
- **Silent/empty-speech chunks & oversized/corrupt uploads:** Valid silence-only WAV returning `""` text still bills rounded-up seconds and saves cleanly without crashing; payloads >6MB or missing WAV header fail fast with `400` before calling Tencent ASR — pinned in Task 3 & Task 5.
- **MV3 double-start click race:** Rapid double-click on Start Recording while state is `starting` must be ignored via `chrome.storage.session` lock rather than throwing `"Cannot capture a tab with an active stream"` — pinned in Task 7.
- **RBAC privilege escalation & operator isolation:** Normal admins cannot grant `canManageAsrAccounts` or access `/api/admin/asr/*` without super-admin authorization; operators default to `403` on `/api/client/audio/*` until explicitly enabled, and always `403` on `/api/admin/audio/*` — pinned in Task 5.
- **Forbidden-phrase leakage into library:** Rewritten scripts hitting `forbiddenPhrases` receive `complianceWarnings`, and `POST /api/admin/audio/analyses/:id/apply-to-library` re-validates server-side and rejects/skips violating items — pinned in Task 4 & Task 5.

---

### Task 1: Shared Types, Permission Normalizers & Asia/Shanghai Quota Helpers

**Files:**
- Modify: `packages/shared/src/types.ts`
- Modify: `packages/shared/src/presets.ts`
- Modify: `packages/shared/src/index.ts`
- Test: `packages/shared/src/__tests__/audio-asr-permissions.test.ts`

**Interfaces:**
- Consumes: existing `AdminPermissions`, `CloudUserPublic`, `CloudUserRole`, `CloudWsServerMessage`, `ProductItem`, `FaqItem`, `QuickScriptItem` in `packages/shared/src/types.ts`.
- Produces:
  - Types in `packages/shared/src/types.ts`: `UserFeaturePermissions`, extended `AdminPermissions` (`canManageAudioScripts`, `canManageAsrAccounts`), extended `CloudUserPublic` (`featurePermissions?: UserFeaturePermissions`), `CloudWsServerMessage` union member `{ type: 'USER_PERMISSIONS_UPDATED'; payload: { user: CloudUserPublic } }`, `AsrEngineKind` (`'flash' | 'rec_file'`), `AsrRoutingStrategy` (`'priority_cascade' | 'flash_first_round_robin' | 'balanced_round_robin'`), `AsrAccountHealth` (`'healthy' | 'warning' | 'exhausted' | 'auth_error' | 'disabled'`), `AsrAccountQuotas`, `AsrAccountMonthlyState`, `AsrAccountPublic`, `AsrRoutingConfig`, `AsrUsageLogEntry`, `AsrPoolOverview`, `ClientAudioQuotaSummary`, `AudioRecordingMode` (`'own_review' | 'competitor_deconstruct'`), `AudioSessionStatus` (`'recording' | 'completed' | 'stopped_quota_exhausted' | 'stopped_silence' | 'stopped_max_duration' | 'failed'`), `AudioExplainingProductMeta`, `AudioChunkRecord`, `AudioSessionSummary`, `AudioSessionRecord`, `AudioScriptStructureItem`, `AudioScriptDiagnosisItem`, `AudioRewrittenScriptItem`, `AudioScriptAnalysisResult`, `AudioScriptAnalysisJob`, `AudioRecordingStateSnapshot`.
  - Helpers in `packages/shared/src/presets.ts` (re-exported by `packages/shared/src/index.ts`):
    - `normalizeAdminPermissions(raw?: Partial<AdminPermissions> | null, isSuperAdmin?: boolean): AdminPermissions`
    - `normalizeUserFeaturePermissions(raw: Partial<UserFeaturePermissions> | null | undefined, role: CloudUserRole, isSuperAdmin?: boolean): UserFeaturePermissions`
    - `canUserRecordLiveAudio(user?: CloudUserPublic | null): boolean`
    - `canAdminManageAudioScripts(user?: CloudUserPublic | null): boolean`
    - `canAdminManageAsrAccounts(user?: CloudUserPublic | null): boolean`
    - `formatChinaMonthKey(ts?: number): string`
    - `createDefaultAsrAccountQuotas(): AsrAccountQuotas` (`flashMonthlyFreeSec: 18000`, `flashExtraPackSec: 0`, `recFileMonthlyFreeSec: 36000`, `recFileExtraPackSec: 0`)
    - `createDefaultAsrRoutingConfig(): AsrRoutingConfig` (`strategy: 'priority_cascade'`, `warningThresholdPct: 85`, `reserveBufferSec: 60`, `maxSessionDurationMin: 180`, `autoStopSilenceMin: 10`)

- [ ] **Step 1: Write the failing test in `packages/shared/src/__tests__/audio-asr-permissions.test.ts`**

```ts
import { describe, expect, it } from 'vitest';
import {
  canAdminManageAsrAccounts,
  canAdminManageAudioScripts,
  canUserRecordLiveAudio,
  createDefaultAsrAccountQuotas,
  createDefaultAsrRoutingConfig,
  formatChinaMonthKey,
  normalizeAdminPermissions,
  normalizeUserFeaturePermissions,
  type CloudUserPublic,
} from '../index.js';

describe('audio/ASR permissions and defaults', () => {
  it('enforces default-admin-only recording and super-admin ASR governance', () => {
    expect(normalizeUserFeaturePermissions(undefined, 'operator', false)).toEqual({
      canRecordLiveAudio: false,
    });
    expect(normalizeUserFeaturePermissions(undefined, 'admin', false)).toEqual({
      canRecordLiveAudio: true,
    });
    expect(normalizeUserFeaturePermissions({ canRecordLiveAudio: false }, 'admin', true)).toEqual({
      canRecordLiveAudio: true,
    });
    expect(normalizeAdminPermissions(undefined, false)).toMatchObject({
      canManageAudioScripts: true,
      canManageAsrAccounts: false,
    });
    expect(normalizeAdminPermissions({ canManageAsrAccounts: false }, true)).toMatchObject({
      canManageAudioScripts: true,
      canManageAsrAccounts: true,
    });
  });

  it('evaluates user capability guards consistently for legacy and new user records', () => {
    const legacyOp: CloudUserPublic = {
      id: 'u1', username: 'op1', displayName: '员工1', role: 'operator',
      isSuperAdmin: false, enabled: true, createdAt: 1,
    };
    const grantedOp: CloudUserPublic = {
      ...legacyOp, featurePermissions: { canRecordLiveAudio: true },
    };
    const normalAdmin: CloudUserPublic = {
      ...legacyOp, id: 'u2', role: 'admin',
      adminPermissions: normalizeAdminPermissions(undefined, false),
    };
    expect(canUserRecordLiveAudio(legacyOp)).toBe(false);
    expect(canUserRecordLiveAudio(grantedOp)).toBe(true);
    expect(canUserRecordLiveAudio(normalAdmin)).toBe(true);
    expect(canAdminManageAudioScripts(grantedOp)).toBe(false);
    expect(canAdminManageAudioScripts(normalAdmin)).toBe(true);
    expect(canAdminManageAsrAccounts(normalAdmin)).toBe(false);
  });

  it('computes Asia/Shanghai month key and spec-pinned ASR defaults', () => {
    // 2026-12-31 16:05:00Z === 2027-01-01 00:05:00+08:00
    expect(formatChinaMonthKey(Date.UTC(2026, 11, 31, 16, 5, 0))).toBe('2027-01');
    // 2026-12-31 15:55:00Z === 2026-12-31 23:55:00+08:00
    expect(formatChinaMonthKey(Date.UTC(2026, 11, 31, 15, 55, 0))).toBe('2026-12');
    expect(createDefaultAsrAccountQuotas()).toEqual({
      flashMonthlyFreeSec: 18000,
      flashExtraPackSec: 0,
      recFileMonthlyFreeSec: 36000,
      recFileExtraPackSec: 0,
    });
    expect(createDefaultAsrRoutingConfig()).toEqual({
      strategy: 'priority_cascade',
      warningThresholdPct: 85,
      reserveBufferSec: 60,
      maxSessionDurationMin: 180,
      autoStopSilenceMin: 10,
    });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/shared/src/__tests__/audio-asr-permissions.test.ts`
Expected: FAIL with missing exports from `../index.js`.

- [ ] **Step 3: Implement shared types & helpers in `packages/shared/src/types.ts`, `presets.ts`, and `index.ts`**

Add all interfaces listed in `Produces` to `packages/shared/src/types.ts`, update `normalizeAdminPermissions` (defaulting `canManageAudioScripts: raw?.canManageAudioScripts !== false` and `canManageAsrAccounts: Boolean(raw?.canManageAsrAccounts)` for non-super-admins; both `true` for super-admin), implement the permission guards and `formatChinaMonthKey` (using `ts + 8 * 3600_000` UTC components so it never depends on host OS timezone), and re-export from `packages/shared/src/index.ts`.

- [ ] **Step 4: Run tests and shared build**

Run: `pnpm --filter @douyin-assistant/shared build && pnpm vitest run packages/shared/src/__tests__/audio-asr-permissions.test.ts packages/shared/src/__tests__/core.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/types.ts packages/shared/src/presets.ts packages/shared/src/index.ts packages/shared/src/__tests__/audio-asr-permissions.test.ts
git commit -m "feat(shared): add audio script studio types, ASR quota defaults, and recording permissions"
```

---

### Task 2: Zero-Dependency Tencent Cloud ASR Dual-Engine Client & Secret Encryption

**Files:**
- Create: `apps/cloud-server/src/tencent-asr.ts`
- Test: `apps/cloud-server/src/tencent-asr.test.ts`

**Interfaces:**
- Consumes: `AsrEngineKind` from `@douyin-assistant/shared`.
- Produces (exported from `apps/cloud-server/src/tencent-asr.ts`):
  - `TencentAsrCredentials`: `{ appId: string; secretId: string; secretKey: string }`
  - `TencentAsrErrorClass`: `'quota_exhausted' | 'auth_error' | 'rate_limited' | 'transient' | 'invalid_audio'`
  - `TencentAsrResult`: `{ ok: true; engine: AsrEngineKind; text: string; audioDurationSec: number; latencyMs: number; requestId?: string } | { ok: false; engine: AsrEngineKind; errorClass: TencentAsrErrorClass; errorCode: string; errorMessage: string; latencyMs: number }`
  - `encryptSecretKey(plain: string, masterSecret: string): string` & `decryptSecretKey(stored: string, masterSecret: string): string`
  - `maskSecretId(secretId: string): string`
  - `generateSilentWav16k(durationSec?: number): Buffer`
  - `validateWavBuffer(buf: Buffer, maxBytes?: number): { ok: true; durationSec: number } | { ok: false; error: string }`
  - `buildFlashAsrRequest(creds: TencentAsrCredentials, nowSec?: number): { url: string; authorization: string }`
  - `buildTc3Headers(creds: TencentAsrCredentials, action: string, payloadJson: string, nowSec?: number): Record<string, string>`
  - `classifyTencentAsrError(code: string, message: string): TencentAsrErrorClass`
  - `callTencentFlashAsr(creds: TencentAsrCredentials, wavBuffer: Buffer, fetchImpl?: typeof fetch): Promise<TencentAsrResult>`
  - `callTencentRecFileAsr(creds: TencentAsrCredentials, wavBuffer: Buffer, options?: { fetchImpl?: typeof fetch; pollIntervalMs?: number; maxWaitMs?: number }): Promise<TencentAsrResult>`

- [ ] **Step 1: Write the failing test in `apps/cloud-server/src/tencent-asr.test.ts`**

```ts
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

describe('tencent-asr crypto, signatures, wav validation, and dual engines', () => {
  it('round-trips AES-256-GCM secretKey encryption and masks secretId', () => {
    const enc = encryptSecretKey('my-super-secret-key', 'jwt-master-secret');
    expect(enc.startsWith('enc:v1:')).toBe(true);
    expect(enc).not.toContain('my-super-secret-key');
    expect(decryptSecretKey(enc, 'jwt-master-secret')).toBe('my-super-secret-key');
    expect(maskSecretId('AKID1234567890abcd')).toBe('AKID****abcd');
  });

  it('generates and validates 16kHz mono 16-bit WAV and rejects invalid/oversized buffers', () => {
    const wav = generateSilentWav16k(1);
    expect(wav.length).toBe(44 + 32000);
    expect(validateWavBuffer(wav)).toEqual({ ok: true, durationSec: 1 });
    expect(validateWavBuffer(Buffer.from('not-a-wav')).ok).toBe(false);
    expect(validateWavBuffer(wav, 100).ok).toBe(false);
  });

  it('builds deterministic Flash HMAC-SHA1 and TC3-HMAC-SHA256 headers and classifies errors', () => {
    const creds = { appId: '1250000001', secretId: 'AKIDTEST1234', secretKey: 'SECRETKEY5678' };
    const flash = buildFlashAsrRequest(creds, 1700000000);
    expect(flash.url).toContain('https://asr.cloud.tencent.com/asr/flash/v1/1250000001?');
    expect(flash.url).toContain('engine_type=16k_zh');
    expect(flash.url).toContain('voice_format=wav');
    expect(flash.authorization.length).toBeGreaterThan(20);

    const tc3 = buildTc3Headers(creds, 'CreateRecTask', '{"EngineModelType":"16k_zh"}', 1700000000);
    expect(tc3['X-TC-Action']).toBe('CreateRecTask');
    expect(tc3['X-TC-Version']).toBe('2019-06-14');
    expect(tc3.Authorization).toContain('TC3-HMAC-SHA256 Credential=AKIDTEST1234/2023-11-14/asr/tc3_request');

    expect(classifyTencentAsrError('FailedOperation.UserHasNoFreeAmount', '资源包已用尽')).toBe('quota_exhausted');
    expect(classifyTencentAsrError('FailedOperation.UserHasNoAmount', '欠费')).toBe('quota_exhausted');
    expect(classifyTencentAsrError('AuthFailure.SignatureFailure', '签名错误')).toBe('auth_error');
    expect(classifyTencentAsrError('RequestLimitExceeded', '限频')).toBe('rate_limited');
  });

  it('parses Flash success, empty-speech silence, and RecFile polling lifecycle', async () => {
    const creds = { appId: '1250000001', secretId: 'AKIDTEST1234', secretKey: 'SECRETKEY5678' };
    const wav = generateSilentWav16k(1);

    const flashFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        code: 0, message: 'success', request_id: 'req-1', audio_duration: 1200,
        flash_result: [{ text: '', sentence_list: [] }],
      }), { status: 200 }),
    );
    const flashRes = await callTencentFlashAsr(creds, wav, flashFetch as unknown as typeof fetch);
    expect(flashRes).toMatchObject({ ok: true, engine: 'flash', text: '', audioDurationSec: 2 });

    const recFetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ Response: { Data: { TaskId: 9981 }, RequestId: 'r1' } })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ Response: { Data: { Status: 1 } } })))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        Response: { Data: { Status: 2, Result: '[0:0.000,0:2.500]  这款全实木衣帽架今天199', AudioDuration: 2.2 } },
      })));
    const recRes = await callTencentRecFileAsr(creds, wav, {
      fetchImpl: recFetch as unknown as typeof fetch,
      pollIntervalMs: 1,
      maxWaitMs: 1000,
    });
    expect(recRes).toMatchObject({ ok: true, engine: 'rec_file', audioDurationSec: 3 });
    expect(recRes.ok && recRes.text).toContain('全实木衣帽架');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run apps/cloud-server/src/tencent-asr.test.ts`
Expected: FAIL with module `./tencent-asr.js` not found.

- [ ] **Step 3: Implement `apps/cloud-server/src/tencent-asr.ts`**

Implement AES-256-GCM key derivation from `sha256(masterSecret)`, WAV RIFF/WAVE header validation & 16kHz mono PCM generator, exact Flash HMAC-SHA1 signature (`POSTasr.cloud.tencent.com/asr/flash/v1/<appId>?<ascii-sorted k=v>`), TC3-HMAC-SHA256 signing (`service = 'asr'`, `host = 'asr.tencentcloudapi.com'`, `version = '2019-06-14'`), RecFile `CreateRecTask` (`SourceType: 1`, `Data: base64`, `DataLen: wavBuffer.length`, `ChannelNum: 1`, `ResTextFormat: 2`) + `DescribeTaskStatus` polling (stripping timestamp prefixes like `[0:0.000,0:2.500]` from `Result` or concatenating `ResultDetail[].FinalSentence`), rounding billed seconds up via `Math.max(1, Math.ceil(sec))`, and exact error classification (`UserHasNoAmount`, `UserHasNoFreeAmount`, Chinese balance/exhaustion phrases -> `'quota_exhausted'`).

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run apps/cloud-server/src/tencent-asr.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/cloud-server/src/tencent-asr.ts apps/cloud-server/src/tencent-asr.test.ts
git commit -m "feat(cloud-server): add zero-dependency Tencent ASR flash and rec_file client"
```

---

### Task 3: Multi-Account ASR Pool Manager, Monthly Ledger & Failover Router

**Files:**
- Create: `apps/cloud-server/src/asr-pool.ts`
- Test: `apps/cloud-server/src/asr-pool.test.ts`

**Interfaces:**
- Consumes: `Asr*` types & `formatChinaMonthKey` from `@douyin-assistant/shared`; `TencentAsrCredentials`, `TencentAsrResult`, `callTencentFlashAsr`, `callTencentRecFileAsr`, `encryptSecretKey`, `decryptSecretKey`, `maskSecretId`, `generateSilentWav16k`, `validateWavBuffer` from `./tencent-asr.js`.
- Produces (exported from `apps/cloud-server/src/asr-pool.ts`):
  - `AsrExecutorFn = (engine: AsrEngineKind, creds: TencentAsrCredentials, wavBuffer: Buffer) => Promise<TencentAsrResult>`
  - `AsrPoolExhaustedError extends Error` (`readonly code = 'ASR_POOL_EXHAUSTED'`)
  - `class AsrPoolManager`:
    - `constructor(dataDir: string, masterSecret: string, options?: { now?: () => number; executor?: AsrExecutorFn })`
    - `listPublicAccounts(): AsrAccountPublic[]`
    - `getRoutingConfig(): AsrRoutingConfig`
    - `updateRoutingConfig(patch: Partial<AsrRoutingConfig>): AsrRoutingConfig`
    - `createAccount(input: { name: string; appId: string; secretId: string; secretKey: string; priority?: number; enabled?: boolean; engines?: { flash: boolean; recFile: boolean }; quotas?: Partial<AsrAccountQuotas>; notes?: string }): { ok: true; account: AsrAccountPublic } | { ok: false; error: string }`
    - `updateAccount(id: string, patch: { name?: string; appId?: string; secretId?: string; secretKey?: string; priority?: number; enabled?: boolean; engines?: { flash: boolean; recFile: boolean }; quotas?: Partial<AsrAccountQuotas>; notes?: string }): { ok: true; account: AsrAccountPublic } | { ok: false; error: string }`
    - `deleteAccount(id: string): { ok: boolean; error?: string }`
    - `calibrateAccount(id: string, input: { flashManualOffsetSec?: number; recFileManualOffsetSec?: number; flashExtraPackSec?: number; recFileExtraPackSec?: number; resetExhausted?: boolean; resetAuthError?: boolean }): { ok: true; account: AsrAccountPublic } | { ok: false; error: string }`
    - `testAccount(id: string, engine?: AsrEngineKind): Promise<{ ok: boolean; engine: AsrEngineKind; latencyMs: number; errorCode?: string; errorMessage?: string }>`
    - `getOverview(recentLimit?: number): AsrPoolOverview`
    - `getClientQuotaSummary(): ClientAudioQuotaSummary`
    - `transcribeWithFailover(wavBuffer: Buffer, meta: { sessionId: string; userId: string; displayName: string; mode: AudioRecordingMode; chunkIndex: number }): Promise<{ text: string; audioDurationSec: number; accountId: string; accountName: string; engine: AsrEngineKind; failoverCount: number; failoverReason?: string; latencyMs: number }>`

- [ ] **Step 1: Write the failing test in `apps/cloud-server/src/asr-pool.test.ts`**

```ts
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AsrPoolExhaustedError, AsrPoolManager } from './asr-pool.js';
import { generateSilentWav16k } from './tencent-asr.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('AsrPoolManager multi-account routing, monthly reset, and failover', () => {
  it('cascades flash -> rec_file -> next account on quota_exhausted within one request and never leaks secretKey', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'asr-pool-'));
    tempDirs.push(dir);
    let nowMs = Date.UTC(2026, 11, 25, 10, 0, 0);
    const executor = vi.fn()
      .mockResolvedValueOnce({ ok: false, engine: 'flash', errorClass: 'quota_exhausted', errorCode: 'FailedOperation.UserHasNoFreeAmount', errorMessage: '极速版耗尽', latencyMs: 50 })
      .mockResolvedValueOnce({ ok: false, engine: 'rec_file', errorClass: 'quota_exhausted', errorCode: 'FailedOperation.UserHasNoAmount', errorMessage: '标准版耗尽', latencyMs: 60 })
      .mockResolvedValueOnce({ ok: true, engine: 'flash', text: '全实木衣帽架到手299', audioDurationSec: 65, latencyMs: 120 });

    const mgr = new AsrPoolManager(dir, 'master-secret-key', { now: () => nowMs, executor });
    const a1 = mgr.createAccount({ name: '账号A', appId: '1001', secretId: 'AKIDAAAA1111', secretKey: 'RAW_SECRET_A', priority: 1 });
    const a2 = mgr.createAccount({ name: '账号B', appId: '1002', secretId: 'AKIDBBBB2222', secretKey: 'RAW_SECRET_B', priority: 2 });
    expect(a1.ok && a2.ok).toBe(true);

    // Ensure disk file never stores plaintext secretKey
    expect(readFileSync(resolve(dir, 'asr-accounts.json'), 'utf8')).not.toContain('RAW_SECRET_A');

    const res = await mgr.transcribeWithFailover(generateSilentWav16k(1), {
      sessionId: 's1', userId: 'u1', displayName: '管理员', mode: 'own_review', chunkIndex: 0,
    });
    expect(res).toMatchObject({ accountName: '账号B', engine: 'flash', failoverCount: 2, audioDurationSec: 65 });

    const overview = mgr.getOverview();
    expect(overview.accounts[0].monthly.flashExhausted).toBe(true);
    expect(overview.accounts[0].monthly.recFileExhausted).toBe(true);
    expect(overview.accounts[0].health).toBe('exhausted');
    expect(overview.accounts[1].monthly.flashUsedSec).toBe(65);

    // Cross-month Asia/Shanghai reset: 2026-12-31 23:55+08 -> still exhausted; 2027-01-01 00:05+08 -> recovered
    nowMs = Date.UTC(2026, 11, 31, 15, 55, 0);
    expect(mgr.getOverview().accounts[0].monthly.flashExhausted).toBe(true);
    nowMs = Date.UTC(2026, 11, 31, 16, 5, 0);
    const janOverview = mgr.getOverview();
    expect(janOverview.monthKey).toBe('2027-01');
    expect(janOverview.accounts[0].monthly.flashExhausted).toBe(false);
    expect(janOverview.accounts[0].health).toBe('healthy');
  });

  it('supports flash_first_round_robin, calibration, and throws AsrPoolExhaustedError when all nodes fail', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'asr-pool-rr-'));
    tempDirs.push(dir);
    const executor = vi.fn().mockResolvedValue({
      ok: true, engine: 'flash', text: '测试', audioDurationSec: 10, latencyMs: 40,
    });
    const mgr = new AsrPoolManager(dir, 'master-secret', { executor });
    const a1 = mgr.createAccount({ name: '号1', appId: '1', secretId: 'AKID11111111', secretKey: 'S1', priority: 1 });
    const a2 = mgr.createAccount({ name: '号2', appId: '2', secretId: 'AKID22222222', secretKey: 'S2', priority: 2 });
    mgr.updateRoutingConfig({ strategy: 'flash_first_round_robin' });

    const r1 = await mgr.transcribeWithFailover(generateSilentWav16k(1), {
      sessionId: 's1', userId: 'u1', displayName: '管理员', mode: 'competitor_deconstruct', chunkIndex: 0,
    });
    const r2 = await mgr.transcribeWithFailover(generateSilentWav16k(1), {
      sessionId: 's1', userId: 'u1', displayName: '管理员', mode: 'competitor_deconstruct', chunkIndex: 1,
    });
    expect(new Set([r1.accountName, r2.accountName]).size).toBe(2);

    // Exhaust both accounts via calibration so remaining <= reserveBufferSec (60s)
    if (a1.ok && a2.ok) {
      mgr.calibrateAccount(a1.account.id, { flashManualOffsetSec: 17960, recFileManualOffsetSec: 35960 });
      mgr.calibrateAccount(a2.account.id, { flashManualOffsetSec: 17960, recFileManualOffsetSec: 35960 });
    }
    expect(mgr.getClientQuotaSummary().status).toBe('exhausted');
    await expect(
      mgr.transcribeWithFailover(generateSilentWav16k(1), {
        sessionId: 's1', userId: 'u1', displayName: '管理员', mode: 'own_review', chunkIndex: 2,
      }),
    ).rejects.toBeInstanceOf(AsrPoolExhaustedError);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run apps/cloud-server/src/asr-pool.test.ts`
Expected: FAIL with module `./asr-pool.js` not found.

- [ ] **Step 3: Implement `apps/cloud-server/src/asr-pool.ts`**

Persist accounts + routing config atomically to `dataDir/asr-accounts.json` and append usage/failover log entries to `dataDir/asr-usage/YYYY-MM.jsonl`. Auto-materialize fresh monthly state whenever `formatChinaMonthKey(now())` advances. Build candidate queue per strategy (`priority_cascade`, `flash_first_round_robin`, `balanced_round_robin` using an in-memory round-robin cursor), filtering out disabled accounts, `authError`, `exhausted`, active cooldowns, and engines with `remainingSec <= reserveBufferSec`. On each attempt, handle `quota_exhausted` (mark exhausted + continue), `auth_error` (mark account authError + skip account), `rate_limited`/`transient` (60s cooldown + continue), and on success deduct `audioDurationSec` and clear `authError`. If all candidates fail and at least one failed/was skipped due to exhaustion or no eligible candidates existed, throw `AsrPoolExhaustedError`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run apps/cloud-server/src/asr-pool.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/cloud-server/src/asr-pool.ts apps/cloud-server/src/asr-pool.test.ts
git commit -m "feat(cloud-server): add multi-account ASR pool, monthly quota ledger, and auto-failover"
```

---

### Task 4: Audio Sessions Store & Dual-Mode Two-Stage AI Script Analyzer

**Files:**
- Create: `apps/cloud-server/src/audio-sessions-store.ts`
- Create: `apps/cloud-server/src/audio-script-analysis.ts`
- Test: `apps/cloud-server/src/audio-script-analysis.test.ts`

**Interfaces:**
- Consumes: `AudioSessionRecord`, `AudioSessionSummary`, `AudioChunkRecord`, `AudioScriptAnalysisResult`, `AssistantStateBundle`, `CloudTopicRecord`, `CloudLiveProductRecord`, `applyLlmProfileToConfig`, `filterRepliesByForbiddenPhrases`, `normalizeForbiddenPhrases`, `aggregateTopicInsights`, `analyzeLiveProducts`, `collectAllWarmupAccountNicknames`, `collectAllStoreWarmupTexts` from `@douyin-assistant/shared`; `executeCloudChatCompletion` from `./llm-executor.js`.
- Produces:
  - `class AudioSessionsStore` in `apps/cloud-server/src/audio-sessions-store.ts`:
    - `constructor(dataDir: string)`
    - `createSession(input): AudioSessionRecord`
    - `appendChunk(sessionId: string, chunk: AudioChunkRecord): AudioSessionRecord | null`
    - `finishSession(sessionId: string, status: AudioSessionStatus, note?: string): AudioSessionRecord | null`
    - `listSessions(filters?: { mode?: AudioRecordingMode; storeId?: string; userId?: string; date?: string }): AudioSessionSummary[]`
    - `getSession(sessionId: string): AudioSessionRecord | null`
    - `updateChunkText(sessionId: string, chunkIndex: number, editedText: string): AudioSessionRecord | null`
    - `deleteSession(sessionId: string): boolean`
    - `listAnalyses(sessionId?: string): AudioScriptAnalysisResult[]`
    - `getAnalysis(id: string): AudioScriptAnalysisResult | null`
    - `saveAnalysis(result: AudioScriptAnalysisResult): void`
    - `deleteAnalysis(id: string): boolean`
  - Functions in `apps/cloud-server/src/audio-script-analysis.ts`:
    - `LONG_AUDIO_SINGLE_SHOT_MAX_SEC = 1800` (30 min)
    - `buildAudioScriptPrompt(options: { session: AudioSessionRecord; chunks: AudioChunkRecord[]; mode: AudioRecordingMode; targetStoreName: string; targetProducts: ProductItem[]; forbiddenPhrases: string[]; buyerQuestions?: string[]; funnelNotes?: string[]; mapSummaries?: string[] }): Array<{ role: 'system' | 'user'; content: string }>`
    - `analyzeAudioSessionWithLlm(options: { session: AudioSessionRecord; state: AssistantStateBundle; targetStoreId: string; targetProductIds?: string[]; selectedChunkIndexes?: number[]; llmProfileId?: string; topics?: CloudTopicRecord[]; liveProducts?: CloudLiveProductRecord[]; createdBy: string; onProgress?: (progress: number, stage: string) => void; chatExecutor?: typeof executeCloudChatCompletion }): Promise<AudioScriptAnalysisResult>`

- [ ] **Step 1: Write the failing test in `apps/cloud-server/src/audio-script-analysis.test.ts`**

```ts
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultStateBundle, type AudioChunkRecord } from '@douyin-assistant/shared';
import { AudioSessionsStore } from './audio-sessions-store.js';
import { analyzeAudioSessionWithLlm } from './audio-script-analysis.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('AudioSessionsStore and dual-mode AI script analyzer', () => {
  it('runs single-shot competitor_deconstruct, flags forbidden script phrases, and blocks violating FAQ suggestions', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'audio-store-'));
    tempDirs.push(dir);
    const store = new AudioSessionsStore(dir);
    const session = store.createSession({
      mode: 'competitor_deconstruct',
      createdByUserId: 'user_admin',
      createdByName: '管理员',
      roomId: 'room-peer',
      roomTitle: '同行头部衣帽架直播间',
      competitorLabel: '头部同行A',
    });
    store.appendChunk(session.id, {
      chunkIndex: 0, startOffsetSec: 0, endOffsetSec: 75, durationSec: 75,
      transcriptText: '姐妹们今天最后十单只要99带走，纯橡木的', asrAccountId: 'a1',
      asrAccountName: '号1', asrEngine: 'flash', status: 'transcribed', createdAt: Date.now(),
    });
    const fullSession = store.getSession(session.id)!;

    const state = createDefaultStateBundle();
    state.llmConfig.apiKey = 'test-key';
    state.llmConfig.forbiddenPhrases = ['全网最低价', '永久质保'];
    state.products = [{
      id: 'prod-1', linkNo: '3号链接', name: '北美黑胡桃实木衣帽架',
      priceInfo: '到手价 ¥599', material: '北美黑胡桃实木', dimensions: '175cm',
      colors: '胡桃色', weightCapacity: '50kg', courier: '顺丰', shipFrom: '浙江',
      shipTime: '48小时', freeShipping: '包邮', installationInfo: '免工具快装',
      afterSales: '7天无理由', specs: '', shippingInfo: '', sellingPoints: '加粗立柱不晃', enabled: true,
    }];

    const chatExecutor = vi.fn().mockResolvedValue({
      ok: true, status: 200, latencyMs: 100, thinkingEnabled: false, streamed: false, url: 'http://mock',
      rawText: JSON.stringify({
        summary: '同行以紧迫感逼单，但价位偏低端；已替换为我家黑胡桃高客单价值锚点。',
        structureBreakdown: [{ stage: '逼单收口', originalExcerpt: '最后十单99', technique: '稀缺逼单', strengthOrIssue: '不能抄低价' }],
        diagnosis: [{ category: 'compliance_risk', title: '禁止抄低价', detail: '我家客单599需讲材质价值', evidence: '到手价 ¥599' }],
        rewrittenScripts: [{
          title: '2分钟过款版', productLinkNo: '3号链接', productName: '北美黑胡桃实木衣帽架',
          scenarioTag: '完整过款', durationHint: '2分钟',
          scriptBody: '家人们看3号链接北美黑胡桃实木衣帽架，今天全网最低价599包邮带走',
          deliveryTips: '摸木纹近景展示', comparisonFromOriginal: '把低价逼单改为材质价值锚定',
        }],
        suggestedFaqs: [
          { category: '材质', question: '承重多少', keywords: ['承重'], answer: '亲，这款加粗黑胡桃实木承重50kg很稳的。', reason: '承重核心卖点' },
          { category: '售后', question: '保修多久', keywords: ['质保'], answer: '亲，支持永久质保放心拍。', reason: '打消顾虑' },
        ],
        suggestedShortcuts: [
          { category: '过款', title: '材质卖点', content: '3号北美黑胡桃实木，承重50kg免工具快装，到手599包邮。' },
        ],
      }),
    });

    const result = await analyzeAudioSessionWithLlm({
      session: fullSession,
      state,
      targetStoreId: state.activeStoreId,
      targetProductIds: ['prod-1'],
      createdBy: '管理员',
      chatExecutor,
    });

    expect(result.mode).toBe('competitor_deconstruct');
    expect(result.pipelineMode).toBe('single_shot');
    expect(result.rewrittenScripts[0].complianceWarnings).toContain('全网最低价');
    // Violating FAQ ("永久质保") must be filtered out from suggestedFaqs and counted in blockedComplianceCount
    expect(result.suggestedFaqs).toHaveLength(1);
    expect(result.blockedComplianceCount).toBeGreaterThanOrEqual(2);
    expect(chatExecutor).toHaveBeenCalledTimes(1);
  });

  it('switches to two-stage Map-Reduce automatically when selected chunks exceed 30 minutes (1800s)', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'audio-long-'));
    tempDirs.push(dir);
    const store = new AudioSessionsStore(dir);
    const session = store.createSession({
      mode: 'own_review', createdByUserId: 'user_admin', createdByName: '管理员',
      storeId: 'store-1', storeName: '主店', roomId: 'r1', roomTitle: '自家直播间',
    });
    for (let i = 0; i < 25; i++) {
      const chunk: AudioChunkRecord = {
        chunkIndex: i, startOffsetSec: i * 80, endOffsetSec: (i + 1) * 80, durationSec: 80,
        transcriptText: `第${i + 1}段主播讲解实木衣帽架细节与价格`, asrAccountId: 'a1',
        asrAccountName: '号1', asrEngine: 'flash', status: 'transcribed', createdAt: Date.now(),
      };
      store.appendChunk(session.id, chunk);
    }
    const state = createDefaultStateBundle();
    state.llmConfig.apiKey = 'test-key';
    const stages: string[] = [];
    const chatExecutor = vi.fn().mockImplementation(async ({ messages }) => {
      const sys = messages[0]?.content || '';
      if (sys.includes('分段提炼')) {
        return { ok: true, status: 200, latencyMs: 20, thinkingEnabled: false, streamed: false, url: 'http://mock', rawText: '本段要点：强调了实木材质，缺少安装说明。' };
      }
      return {
        ok: true, status: 200, latencyMs: 30, thinkingEnabled: false, streamed: false, url: 'http://mock',
        rawText: JSON.stringify({
          summary: '整场复盘完成', structureBreakdown: [], diagnosis: [],
          rewrittenScripts: [{ title: '开场版', scenarioTag: '开场留人', durationHint: '30秒', scriptBody: '欢迎来到直播间，看3号实木衣帽架', deliveryTips: '语速明快' }],
          suggestedFaqs: [], suggestedShortcuts: [],
        }),
      };
    });

    const result = await analyzeAudioSessionWithLlm({
      session: store.getSession(session.id)!,
      state,
      targetStoreId: state.activeStoreId,
      createdBy: '管理员',
      onProgress: (_p, stage) => stages.push(stage),
      chatExecutor,
    });
    expect(result.pipelineMode).toBe('two_stage_map_reduce');
    expect(chatExecutor.mock.calls.length).toBeGreaterThanOrEqual(3); // >=2 map + 1 reduce
    expect(stages.some((s) => s.includes('分段提炼'))).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run apps/cloud-server/src/audio-script-analysis.test.ts`
Expected: FAIL with modules not found.

- [ ] **Step 3: Implement `audio-sessions-store.ts` and `audio-script-analysis.ts`**

Persist `index.json`, `<sessionId>.json`, and `audio-analyses.json` atomically without ever storing audio binary data. In `audio-script-analysis.ts`, resolve target store via `applyStoreToState`, resolve optional `llmProfileId` via `applyLlmProfileToConfig`, inject real non-warmup buyer questions & product funnel diagnostics for `own_review` mode, enforce strict competitor-parameter-stripping prompts for `competitor_deconstruct` mode, run single-shot when total selected duration ≤ 1800s and two-stage Map-Reduce (grouping by `explainingProduct` or 1200s windows) when > 1800s, parse JSON defensively (reusing sanitization pattern from `ai-analysis.ts`), and scan all scripts/FAQs/shortcuts with `filterRepliesByForbiddenPhrases`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run apps/cloud-server/src/audio-script-analysis.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/cloud-server/src/audio-sessions-store.ts apps/cloud-server/src/audio-script-analysis.ts apps/cloud-server/src/audio-script-analysis.test.ts
git commit -m "feat(cloud-server): add audio session store and dual-mode two-stage AI script analyzer"
```

---

### Task 5: Cloud Server RBAC Permissions, Audio/ASR HTTP Routes & WS Permission Sync

**Files:**
- Modify: `apps/cloud-server/src/store.ts` (update `toPublicUser`, `createUser`, `updateUser`, add `applyAudioSuggestionsToStore`)
- Modify: `apps/cloud-server/src/index.ts` (wire `AsrPoolManager`, `AudioSessionsStore`, `audioAnalysisJobs`, all `/api/client/audio/*`, `/api/admin/audio/*`, `/api/admin/asr/*` routes, WS `USER_PERMISSIONS_UPDATED` push, and `asrExecutor`/`audioChatExecutor` test DI options)
- Test: `apps/cloud-server/src/audio-api.test.ts`

**Interfaces:**
- Consumes: `AsrPoolManager`, `AsrPoolExhaustedError` from `./asr-pool.js`; `AudioSessionsStore` from `./audio-sessions-store.js`; `analyzeAudioSessionWithLlm` from `./audio-script-analysis.js`; `canUserRecordLiveAudio`, `canAdminManageAudioScripts`, `canAdminManageAsrAccounts`, `normalizeUserFeaturePermissions`, `normalizeAdminPermissions`, `filterRepliesByForbiddenPhrases` from `@douyin-assistant/shared`.
- Produces:
  - Client HTTP routes (require auth + `canUserRecordLiveAudio`):
    - `GET /api/client/audio/quota-summary`
    - `POST /api/client/audio/sessions`
    - `POST /api/client/audio/sessions/:id/chunks` (max body `6 * 1024 * 1024`, accepts JSON `{ chunkIndex, startOffsetSec, endOffsetSec, durationSec, wavBase64, explainingProduct? }`, validates WAV header & size, transcribes in memory, returns `429 { ok: false, code: 'ASR_POOL_EXHAUSTED', error }`)
    - `POST /api/client/audio/sessions/:id/finish`
  - Admin Audio routes (require `role === 'admin'` + `canAdminManageAudioScripts`):
    - `GET /api/admin/audio/sessions`, `GET /api/admin/audio/sessions/:id`, `DELETE /api/admin/audio/sessions/:id`
    - `PATCH /api/admin/audio/sessions/:id/chunks/:chunkIndex`
    - `GET /api/admin/audio/analyses`, `DELETE /api/admin/audio/analyses/:id`
    - `POST /api/admin/audio/analyze-jobs`, `GET /api/admin/audio/analyze-jobs`, `GET /api/admin/audio/analyze-jobs/:id`
    - `POST /api/admin/audio/analyses/:id/apply-to-library` (re-checks `forbiddenPhrases` server-side before saving FAQs/shortcuts to store and bumping `configVersion`)
  - Admin ASR Pool routes (require `role === 'admin'` + `canAdminManageAsrAccounts`):
    - `GET /api/admin/asr/overview`
    - `POST /api/admin/asr/accounts`, `PUT /api/admin/asr/accounts/:id`, `DELETE /api/admin/asr/accounts/:id`
    - `POST /api/admin/asr/accounts/:id/calibrate`, `POST /api/admin/asr/accounts/:id/test`
    - `PUT /api/admin/asr/routing`
  - Extended `POST/PUT /api/admin/users`: accepts `featurePermissions?: Partial<UserFeaturePermissions>` (both super-admin and normal admin may set for operators; only super-admin may set for admins or modify `adminPermissions`) and pushes `{ type: 'USER_PERMISSIONS_UPDATED', payload: { user } }` to that user's live WS connections.

- [ ] **Step 1: Write the failing test in `apps/cloud-server/src/audio-api.test.ts`**

Write an integration test against `createCloudServer({ port: 0, ..., asrExecutor, audioChatExecutor })` asserting:
1. Operator cannot call `POST /api/client/audio/sessions` by default (`403`) and cannot call `GET /api/admin/audio/sessions` or `GET /api/admin/asr/overview` (`403`).
2. Normal admin can call `GET /api/admin/audio/sessions` (`200`) and grant `featurePermissions: { canRecordLiveAudio: true }` to operator via `PUT /api/admin/users/:id`, but gets `403` when attempting to set `adminPermissions.canManageAsrAccounts` or access `GET /api/admin/asr/overview`.
3. Super-admin adds a Tencent ASR account (`secretKey` never echoed in response), pushes operator permission update (verified via WS `USER_PERMISSIONS_UPDATED`), operator starts a session, uploads a valid 1s WAV chunk (transcribed cleanly; verify `readdirSync` under `dataDir` contains zero `.wav` files), invalid/corrupt base64 fails with `400` without calling `asrExecutor`, and when pool runs dry, `POST /api/client/audio/sessions/:id/chunks` returns `429` with `code === 'ASR_POOL_EXHAUSTED'`.
4. Admin triggers `POST /api/admin/audio/analyze-jobs`, polls until `status === 'success'`, calls `POST /api/admin/audio/analyses/:id/apply-to-library` and verifies safe FAQs/shortcuts land in the store while any phrase matching `forbiddenPhrases` is skipped/rejected.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run apps/cloud-server/src/audio-api.test.ts`
Expected: FAIL (`404` / missing options).

- [ ] **Step 3: Implement store updates in `apps/cloud-server/src/store.ts` and routes in `apps/cloud-server/src/index.ts`**

Follow the exact `authenticateRequest` + `sendJson` + `readJsonBody` conventions in `apps/cloud-server/src/index.ts` (pass `6 * 1024 * 1024` limit to `readJsonBody` for `/chunks`). Enforce super-admin guard on `adminPermissions` edits and `canAdminManageAsrAccounts` on `/api/admin/asr/*`. Push `USER_PERMISSIONS_UPDATED` over active client WS sockets whenever `updateUser` succeeds.

- [ ] **Step 4: Run tests and cloud-server typecheck**

Run: `pnpm vitest run apps/cloud-server/src/audio-api.test.ts apps/cloud-server/src/cloud-server.test.ts && pnpm --filter @douyin-assistant/cloud-server typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/cloud-server/src/store.ts apps/cloud-server/src/index.ts apps/cloud-server/src/audio-api.test.ts
git commit -m "feat(cloud-server): expose RBAC audio recording, ASR pool, and AI script studio APIs"
```

---

### Task 6: Pure 16kHz WAV Encoder & Silence-Boundary Audio Chunker

**Files:**
- Create: `apps/extension/src/offscreen/wav-chunker.ts`
- Test: `apps/extension/src/offscreen/wav-chunker.test.ts`

**Interfaces:**
- Consumes: none (pure TypeScript, browser & Node compatible).
- Produces (exported from `apps/extension/src/offscreen/wav-chunker.ts`):
  - `TARGET_SAMPLE_RATE = 16000`
  - `SOFT_CHUNK_MIN_SEC = 60`, `HARD_CHUNK_MAX_SEC = 90`, `SILENCE_CUT_MS = 600`, `PRODUCT_SWITCH_MIN_SEC = 15`, `SILENCE_WARN_SEC = 15`
  - `downsampleTo16kMonoInt16(input: Float32Array, inputSampleRate: number): Int16Array`
  - `encodePcm16ToWav(pcm: Int16Array, sampleRate?: number): Uint8Array`
  - `uint8ArrayToBase64(bytes: Uint8Array): string`
  - `class AudioChunkAccumulator`:
    - `constructor(options: { autoStopSilenceSec?: number; maxSessionDurationSec?: number; silenceRmsThreshold?: number })`
    - `pushFloat32Frame(samples: Float32Array, sampleRate: number): { emittedChunk?: { wav: Uint8Array; durationSec: number; startOffsetSec: number; endOffsetSec: number; reason: 'silence_boundary' | 'max_chunk_sec' }; rms: number; silenceWarning: boolean; autoStopReason?: 'silence_timeout' | 'max_duration' }`
    - `flush(reason: 'manual_stop' | 'product_switch' | 'auto_stop', minDurationSec?: number): { wav: Uint8Array; durationSec: number; startOffsetSec: number; endOffsetSec: number } | null`
    - `getStats(): { totalElapsedSec: number; bufferedSec: number; continuousSilenceSec: number }`

- [ ] **Step 1: Write the failing test in `apps/extension/src/offscreen/wav-chunker.test.ts`**

```ts
import { describe, expect, it } from 'vitest';
import {
  AudioChunkAccumulator,
  downsampleTo16kMonoInt16,
  encodePcm16ToWav,
} from './wav-chunker.js';

function makeTone(sampleRate: number, seconds: number, amplitude = 0.25): Float32Array {
  const len = Math.round(sampleRate * seconds);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) out[i] = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * amplitude;
  return out;
}

describe('wav-chunker resampling, WAV encoding, silence boundaries, and auto-stop', () => {
  it('downsamples 48kHz to 16kHz Int16 and emits valid 44-byte RIFF/WAVE header', () => {
    const pcm = downsampleTo16kMonoInt16(makeTone(48000, 1), 48000);
    expect(pcm.length).toBe(16000);
    const wav = encodePcm16ToWav(pcm, 16000);
    expect(wav.byteLength).toBe(44 + 32000);
    expect(String.fromCharCode(...wav.slice(0, 4))).toBe('RIFF');
    expect(String.fromCharCode(...wav.slice(8, 12))).toBe('WAVE');
  });

  it('cuts at 600ms silence after 60s, force-cuts at 90s (<=2.88MB), and guards product-switch flush >=15s', () => {
    const acc = new AudioChunkAccumulator({ autoStopSilenceSec: 600, maxSessionDurationSec: 10800 });
    // 10s speech -> product switch ignored (<15s)
    acc.pushFloat32Frame(makeTone(16000, 10), 16000);
    expect(acc.flush('product_switch', 15)).toBeNull();
    // +51s speech -> 61s total, then 0.7s silence -> emits silence_boundary chunk
    acc.pushFloat32Frame(makeTone(16000, 51), 16000);
    const cut = acc.pushFloat32Frame(new Float32Array(16000 * 0.7), 16000);
    expect(cut.emittedChunk?.reason).toBe('silence_boundary');
    expect(cut.emittedChunk!.wav.byteLength).toBeLessThanOrEqual(44 + 90 * 32000);

    // Continuous 90s speech with zero silence -> force-cuts at 90s
    let forced: ReturnType<AudioChunkAccumulator['pushFloat32Frame']>['emittedChunk'];
    for (let s = 0; s < 90; s++) {
      const r = acc.pushFloat32Frame(makeTone(16000, 1), 16000);
      if (r.emittedChunk) forced = r.emittedChunk;
    }
    expect(forced?.reason).toBe('max_chunk_sec');
    expect(forced!.wav.byteLength).toBeLessThanOrEqual(44 + 90 * 32000);
  });

  it('triggers 15s silenceWarning, auto-stops at autoStopSilenceSec, and caps at maxSessionDurationSec', () => {
    const acc = new AudioChunkAccumulator({ autoStopSilenceSec: 30, maxSessionDurationSec: 50 });
    let warned = false;
    let stopReason: string | undefined;
    for (let s = 0; s < 31; s++) {
      const r = acc.pushFloat32Frame(new Float32Array(16000), 16000);
      if (r.silenceWarning) warned = true;
      if (r.autoStopReason) { stopReason = r.autoStopReason; break; }
    }
    expect(warned).toBe(true);
    expect(stopReason).toBe('silence_timeout');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run apps/extension/src/offscreen/wav-chunker.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `apps/extension/src/offscreen/wav-chunker.ts`**

Implement linear-interpolation downsampler to 16kHz Int16, little-endian 44-byte WAV header writer, chunked Base64 encoder (avoiding `String.fromCharCode(...hugeArray)` call-stack overflow), and `AudioChunkAccumulator` tracking RMS, continuous silence, soft/hard boundaries, and auto-stop thresholds.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run apps/extension/src/offscreen/wav-chunker.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/extension/src/offscreen/wav-chunker.ts apps/extension/src/offscreen/wav-chunker.test.ts
git commit -m "feat(extension): add 16kHz WAV encoder and silence-boundary audio chunker"
```

---

### Task 7: Extension MV3 Offscreen Recorder, Service Worker Lock/Upload & SidePanel UI

**Files:**
- Modify: `apps/extension/public/manifest.json` (add `"tabCapture"`, `"activeTab"`, `"desktopCapture"`, `"offscreen"`)
- Create: `apps/extension/public/offscreen.html`
- Create: `apps/extension/src/offscreen/audio-recorder.ts`
- Create: `apps/extension/src/background/audio-recording-controller.ts`
- Modify: `apps/extension/scripts/build.mjs` (bundle `dist/offscreen.js`)
- Modify: `apps/extension/src/content/stream-keepalive.ts` & `apps/extension/src/content/index.ts` (add `setRecordingPauseSuppress(active: boolean)`)
- Modify: `apps/extension/src/background/service-worker.ts` (wire `AudioRecordingController`, `USER_PERMISSIONS_UPDATED` WS handling, explaining-product change flush hook, and SidePanel IPC handlers)
- Create: `apps/extension/src/sidepanel/AudioRecorderCard.tsx`
- Modify: `apps/extension/src/sidepanel/main.tsx` & `apps/extension/src/sidepanel/sidepanel.css`
- Test: `apps/extension/src/background/audio-recording-controller.test.ts`

**Interfaces:**
- Consumes: `AudioChunkAccumulator`, `uint8ArrayToBase64` from `../offscreen/wav-chunker.js`; `canUserRecordLiveAudio`, `AudioRecordingMode`, `AudioRecordingStateSnapshot`, `AudioExplainingProductMeta` from `@douyin-assistant/shared`.
- Produces:
  - `class AudioRecordingController` in `apps/extension/src/background/audio-recording-controller.ts` (injectable chrome/session/fetch deps for unit testing):
    - State machine persisted in `chrome.storage.session` under `jjzl_audio_recording_state_v1`: `'idle' | 'starting' | 'recording' | 'stopping'`.
    - `start(params: { mode: AudioRecordingMode; storeId?: string; storeName?: string; competitorLabel?: string; mutedMonitor?: boolean }): Promise<{ ok: boolean; error?: string; state: AudioRecordingStateSnapshot }>`
    - `stop(reason?: 'manual' | 'quota_exhausted' | 'silence_timeout' | 'max_duration'): Promise<{ ok: boolean; state: AudioRecordingStateSnapshot }>`
    - `setMutedMonitor(muted: boolean): Promise<void>`
    - `handleChunkFromOffscreen(payload: { wavBase64: string; durationSec: number; startOffsetSec: number; endOffsetSec: number; chunkIndex: number }): Promise<void>` (retries transient errors 2x; on `429 ASR_POOL_EXHAUSTED` immediately triggers `stop('quota_exhausted')` and notifies SidePanel)
    - `notifyExplainingProductChanged(meta?: AudioExplainingProductMeta): Promise<void>` (flushes active chunk if `mode === 'own_review'` and `recording`)
  - `AudioRecorderCard` React component rendered in SidePanel workspace tab (gated by `canUserRecordLiveAudio(cloudStatus.user)`).

- [ ] **Step 1: Write the failing test in `apps/extension/src/background/audio-recording-controller.test.ts`**

Test `AudioRecordingController` with mocked `sessionStorage`, `tabCapture`, `desktopCapture`, `offscreen`, and `fetch`:
1. Rejects `start()` immediately when `!canUserRecordLiveAudio(user)` without touching `tabCapture`.
2. Double-click guard: two concurrent `start()` calls result in only ONE `tabCapture.getMediaStreamId` call (second returns ignored/busy cleanly without throwing).
3. Hybrid fallback: when active tab is `buyin.jinritemai.com` (中控台) or `tabCapture` throws `"Extension has not been invoked"`, automatically invokes `desktopCapture.chooseDesktopMedia(['tab'], activeTab, ...)`.
4. Mid-session `429 { code: 'ASR_POOL_EXHAUSTED' }` on chunk upload immediately triggers offscreen stop, calls `/finish` with `'stopped_quota_exhausted'`, resets state lock to `'idle'`, and emits exhausted alert message.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run apps/extension/src/background/audio-recording-controller.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `audio-recording-controller.ts`, `offscreen.html`, `audio-recorder.ts`, `build.mjs`, `manifest.json`, keepalive guard, `service-worker.ts`, and `AudioRecorderCard.tsx`**

Key MV3 constraints to enforce:
- `offscreen.html` has only `<script src="offscreen.js"></script>` (no inline JS).
- `audio-recorder.ts` uses ONLY `chrome.runtime.onMessage` / `chrome.runtime.sendMessage` (never `chrome.storage` / `chrome.tabs` / `chrome.action`), routes tab audio to `GainNode(muted ? 0 : 1) -> ctx.destination` AND captures 16kHz PCM into `AudioChunkAccumulator`.
- `service-worker.ts` handles `USER_PERMISSIONS_UPDATED` by updating `cloudAuth.user` in `chrome.storage.local` and calling `broadcastCloudStatus()`, passes `AUDIO_RECORDING_KEEPALIVE_GUARD` to target tab content script while recording, and triggers `audioRecorder.notifyExplainingProductChanged` when `liveMetricsCache` / `liveProductsCache` changes explaining link.
- `AudioRecorderCard.tsx` shows unauthorized lock banner if `!canUserRecordLiveAudio`, and when authorized shows mode switch (`自家复盘` / `同行拆解`), mute-monitor toggle, live REC timer, audio level meter, active explaining link badge, silence warning banner, chunk count, and last 2 transcribed previews.

- [ ] **Step 4: Run extension tests, typecheck, and full build**

Run: `pnpm vitest run apps/extension/src/background/audio-recording-controller.test.ts apps/extension/src/offscreen/wav-chunker.test.ts && pnpm --filter @douyin-assistant/extension typecheck && pnpm --filter @douyin-assistant/extension build`
Expected: PASS and `dist/offscreen.js` + `dist/offscreen.html` emitted into `apps/extension/dist`.

- [ ] **Step 5: Commit**

```bash
git add apps/extension/public/manifest.json apps/extension/public/offscreen.html apps/extension/scripts/build.mjs apps/extension/src/offscreen/ apps/extension/src/background/ apps/extension/src/content/ apps/extension/src/sidepanel/
git commit -m "feat(extension): add MV3 offscreen live audio recording, keepalive guard, and sidepanel controls"
```

---

### Task 8: Cloud Admin Permissions UI, Audio Script Studio & Tencent ASR Quota Dashboard

**Files:**
- Modify: `apps/cloud-admin/src/api.ts`
- Modify: `apps/cloud-admin/src/components/UsersView.tsx`
- Create: `apps/cloud-admin/src/components/AsrQuotaMonitorTab.tsx`
- Create: `apps/cloud-admin/src/components/AudioScriptStudioView.tsx`
- Modify: `apps/cloud-admin/src/App.tsx`
- Modify: `apps/cloud-admin/src/styles.css`

**Interfaces:**
- Consumes: All `/api/admin/audio/*`, `/api/admin/asr/*`, and extended `/api/admin/users` endpoints from Task 5; `canUserRecordLiveAudio`, `canAdminManageAudioScripts`, `canAdminManageAsrAccounts`, `normalizeUserFeaturePermissions`, `normalizeAdminPermissions` from `@douyin-assistant/shared`.
- Produces:
  - Updated `UsersView.tsx`: per-user `允许直播间录音` checkbox (operator & admin; default `false` for operators, `true` for admins), plus `允许查看/AI拆解录音话术` and `管理腾讯云ASR账号与额度` checkboxes for admins (super-admin only), with clear status badges in the table.
  - `AsrQuotaMonitorTab.tsx`: live pool overview cards (flash & rec_file remaining hours, monthly used, healthy/warning/exhausted counts), routing strategy & auto-stop settings (`maxSessionDurationMin`, `autoStopSilenceMin`), multi-account cards with dual real-time progress bars (5h flash / 10h rec_file), add/edit form, one-click connectivity test, manual calibration / clear-exhausted action, and recent usage/failover table.
  - `AudioScriptStudioView.tsx`: 3 sub-tabs (`录音记录与逐字稿` / `AI 主播脚本库` / `腾讯云 ASR 账号与额度监控` gated by `canAdminManageAsrAccounts`), filters (mode/store/user/date), inline chunk transcript edit, explaining-product quick-select, target store + 1–3 product selector + optional LLM profile picker, async analyze job progress bar, competitor side-by-side rewrite table, Markdown prompt-card export, and one-click apply safe FAQs/shortcuts to store library.
  - New `audio_studio` nav item in `App.tsx` under `monitor` group (visible when `canAdminManageAudioScripts(user) || canAdminManageAsrAccounts(user)`).

- [ ] **Step 1: Extend `apps/cloud-admin/src/api.ts` and `UsersView.tsx`**

Add all typed methods on `cloudAdminApi` for audio sessions, analyses, analyze-jobs, apply-to-library, and ASR pool CRUD/calibrate/test/routing. Update `UsersView.tsx` create & inline edit forms + table badges to manage `featurePermissions.canRecordLiveAudio` and `adminPermissions.{canManageAudioScripts, canManageAsrAccounts}` respecting super-admin vs normal-admin edit boundaries.

- [ ] **Step 2: Create `AsrQuotaMonitorTab.tsx` and `AudioScriptStudioView.tsx` and wire into `App.tsx` + `styles.css`**

Follow existing `cloud-admin` card/tag/table/button CSS classes and theme variables (`styles.css`), adding clean progress-bar, transcript-timeline, and script-card styles (responsive for narrow viewports).

- [ ] **Step 3: Run full monorepo typecheck, test suite, and production build**

Run: `pnpm typecheck && pnpm test && pnpm build`
Expected: All packages (`shared`, `extension`, `workbench`, `server`, `cloud-admin`, `cloud-server`) typecheck cleanly, all Vitest suites pass with 0 failures, and all production bundles build cleanly.

- [ ] **Step 4: Commit**

```bash
git add apps/cloud-admin/src/api.ts apps/cloud-admin/src/components/UsersView.tsx apps/cloud-admin/src/components/AsrQuotaMonitorTab.tsx apps/cloud-admin/src/components/AudioScriptStudioView.tsx apps/cloud-admin/src/App.tsx apps/cloud-admin/src/styles.css
git commit -m "feat(cloud-admin): add recording permissions, Audio Script Studio, and Tencent ASR quota monitor"
```

---

## Final Verification Gate (Before Reporting Complete)

- [ ] Run `pnpm typecheck && pnpm test && pnpm build` across the entire workspace and verify exit code 0.
- [ ] Verify `apps/extension/dist/manifest.json`, `apps/extension/dist/offscreen.html`, and `apps/extension/dist/offscreen.js` exist and contain zero inline scripts.
- [ ] Start `cloud-server` + `cloud-admin` build preview locally and verify UI rendering (UsersView permission switches + AudioScriptStudioView + AsrQuotaMonitorTab) visually and functionally with zero console errors.
