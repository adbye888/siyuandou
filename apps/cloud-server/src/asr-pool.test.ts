import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AsrPoolExhaustedError, AsrPoolManager, AsrTransientError, type AsrExecutorFn } from './asr-pool.js';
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
    const diskText = readFileSync(resolve(dir, 'asr-accounts.json'), 'utf8');
    expect(diskText).not.toContain('RAW_SECRET_A');
    expect(diskText).not.toContain('RAW_SECRET_B');

    const res = await mgr.transcribeWithFailover(generateSilentWav16k(1), {
      sessionId: 's1', userId: 'u1', displayName: '管理员', mode: 'own_review', chunkIndex: 0,
    });
    expect(res).toMatchObject({ accountName: '账号B', engine: 'flash', failoverCount: 2, audioDurationSec: 65 });

    const overview = mgr.getOverview();
    expect(overview.accounts[0].monthly.flashExhausted).toBe(true);
    expect(overview.accounts[0].monthly.recFileExhausted).toBe(true);
    expect(overview.accounts[0].health).toBe('exhausted');
    expect(overview.accounts[1].monthly.flashUsedSec).toBe(65);
    expect(JSON.stringify(overview)).not.toContain('RAW_SECRET');
    expect(JSON.stringify(overview)).not.toContain('AKIDAAAA1111');
    expect(JSON.stringify(overview)).not.toContain('AKIDBBBB2222');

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

  it('handles silence-only empty transcript chunks cleanly and logs usage to monthly JSONL', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'asr-pool-silence-'));
    tempDirs.push(dir);
    const nowMs = Date.UTC(2026, 11, 25, 10, 0, 0);
    const executor = vi.fn().mockResolvedValue({
      ok: true,
      engine: 'flash',
      text: '',
      audioDurationSec: 30,
      latencyMs: 25,
    });

    const mgr = new AsrPoolManager(dir, 'master-secret', { now: () => nowMs, executor });
    const created = mgr.createAccount({
      name: '静音测试号',
      appId: '2001',
      secretId: 'AKIDSILENT9999',
      secretKey: 'SECRET_SILENT',
    });
    expect(created.ok).toBe(true);

    const res = await mgr.transcribeWithFailover(generateSilentWav16k(1), {
      sessionId: 's-silence',
      userId: 'u1',
      displayName: '主播',
      mode: 'own_review',
      chunkIndex: 0,
    });

    expect(res).toMatchObject({
      text: '',
      audioDurationSec: 30,
      engine: 'flash',
      failoverCount: 0,
    });

    const overview = mgr.getOverview();
    expect(overview.accounts[0].monthly.flashUsedSec).toBe(30);
    expect(overview.summary.totalUsedSecThisMonth).toBe(30);
    expect(overview.recentLogs).toHaveLength(1);
    expect(overview.recentLogs[0]).toMatchObject({
      ok: true,
      audioDurationSec: 30,
      sessionId: 's-silence',
      chunkIndex: 0,
    });
    expect(existsSync(resolve(dir, 'asr-usage', '2026-12.jsonl'))).toBe(true);
  });

  it('rejects invalid WAV buffers before calling executor without burning retries or exhausting accounts', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'asr-pool-invalid-wav-'));
    tempDirs.push(dir);
    const executor = vi.fn();

    const mgr = new AsrPoolManager(dir, 'master-secret', { executor });
    mgr.createAccount({
      name: '正常号',
      appId: '3001',
      secretId: 'AKIDVALID8888',
      secretKey: 'SECRET_VALID',
    });

    await expect(
      mgr.transcribeWithFailover(Buffer.from('not-a-valid-wav'), {
        sessionId: 's-bad',
        userId: 'u1',
        displayName: '管理员',
        mode: 'own_review',
        chunkIndex: 0,
      }),
    ).rejects.toThrow(/WAV|RIFF|音频/);

    expect(executor).not.toHaveBeenCalled();
    const overview = mgr.getOverview();
    expect(overview.accounts[0].health).toBe('healthy');
    expect(overview.accounts[0].monthly.flashExhausted).toBe(false);
    expect(overview.accounts[0].monthly.recFileExhausted).toBe(false);
  });

  it('marks auth_error across the entire account and sets 60s cooldown on rate_limited/transient', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'asr-pool-errors-'));
    tempDirs.push(dir);
    let nowMs = Date.UTC(2026, 11, 25, 10, 0, 0);
    const executor = vi.fn()
      // Account 1 flash -> auth_error (should skip Account 1 rec_file!)
      .mockResolvedValueOnce({
        ok: false,
        engine: 'flash',
        errorClass: 'auth_error',
        errorCode: 'AuthFailure.SignatureFailure',
        errorMessage: '签名错误',
        latencyMs: 30,
      })
      // Account 2 flash -> rate_limited (60s cooldown, fall back to Account 2 rec_file)
      .mockResolvedValueOnce({
        ok: false,
        engine: 'flash',
        errorClass: 'rate_limited',
        errorCode: 'RequestLimitExceeded',
        errorMessage: '限频',
        latencyMs: 25,
      })
      // Account 2 rec_file -> success
      .mockResolvedValueOnce({
        ok: true,
        engine: 'rec_file',
        text: '恢复成功',
        audioDurationSec: 20,
        latencyMs: 90,
      });

    const mgr = new AsrPoolManager(dir, 'master-secret', { now: () => nowMs, executor });
    const a1 = mgr.createAccount({ name: '鉴权失败号', appId: '1', secretId: 'AKIDAUTH1111', secretKey: 'BAD_KEY', priority: 1 });
    const a2 = mgr.createAccount({ name: '备用号', appId: '2', secretId: 'AKIDBACK2222', secretKey: 'GOOD_KEY', priority: 2 });
    expect(a1.ok && a2.ok).toBe(true);

    const res = await mgr.transcribeWithFailover(generateSilentWav16k(1), {
      sessionId: 's-err',
      userId: 'u1',
      displayName: '管理员',
      mode: 'own_review',
      chunkIndex: 0,
    });

    expect(res).toMatchObject({
      accountName: '备用号',
      engine: 'rec_file',
      text: '恢复成功',
      failoverCount: 2,
    });
    expect(executor).toHaveBeenCalledTimes(3);

    const overview = mgr.getOverview();
    expect(overview.accounts[0].health).toBe('auth_error');
    expect(overview.accounts[0].monthly.authError).toBeTruthy();
    expect(overview.accounts[1].monthly.flashCooldownUntil).toBe(nowMs + 60_000);

    // Within 60s, Account 2 flash is still in cooldown so rec_file is used directly
    executor.mockResolvedValueOnce({
      ok: true,
      engine: 'rec_file',
      text: '冷却期内继续使用标准版',
      audioDurationSec: 15,
      latencyMs: 80,
    });
    nowMs += 30_000;
    const res2 = await mgr.transcribeWithFailover(generateSilentWav16k(1), {
      sessionId: 's-err',
      userId: 'u1',
      displayName: '管理员',
      mode: 'own_review',
      chunkIndex: 1,
    });
    expect(res2.engine).toBe('rec_file');

    // After 60s expires, Account 2 flash becomes eligible again
    nowMs += 35_000;
    executor.mockResolvedValueOnce({
      ok: true,
      engine: 'flash',
      text: '冷却结束回到极速版',
      audioDurationSec: 12,
      latencyMs: 40,
    });
    const res3 = await mgr.transcribeWithFailover(generateSilentWav16k(1), {
      sessionId: 's-err',
      userId: 'u1',
      displayName: '管理员',
      mode: 'own_review',
      chunkIndex: 2,
    });
    expect(res3.engine).toBe('flash');

    // Resetting authError on Account 1 restores it
    if (a1.ok) {
      const cal = mgr.calibrateAccount(a1.account.id, { resetAuthError: true });
      expect(cal.ok).toBe(true);
      if (cal.ok) expect(cal.account.health).toBe('healthy');
    }
  });

  it('supports balanced_round_robin, CRUD, testAccount, and reloads persisted state from disk', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'asr-pool-persist-'));
    tempDirs.push(dir);
    const executor = vi.fn().mockImplementation(async (engine) => ({
      ok: true,
      engine,
      text: `ok-${engine}`,
      audioDurationSec: 10,
      latencyMs: 30,
    }));

    const mgr1 = new AsrPoolManager(dir, 'master-secret', { executor });
    const a1 = mgr1.createAccount({ name: '号A', appId: '1', secretId: 'AKIDAAAA1111', secretKey: 'KEY_A', priority: 1 });
    const a2 = mgr1.createAccount({ name: '号B', appId: '2', secretId: 'AKIDBBBB2222', secretKey: 'KEY_B', priority: 2 });
    expect(a1.ok && a2.ok).toBe(true);
    if (!a1.ok || !a2.ok) return;

    mgr1.updateRoutingConfig({ strategy: 'balanced_round_robin', warningThresholdPct: 80 });
    const r1 = await mgr1.transcribeWithFailover(generateSilentWav16k(1), {
      sessionId: 's-bal', userId: 'u1', displayName: '管理员', mode: 'own_review', chunkIndex: 0,
    });
    const r2 = await mgr1.transcribeWithFailover(generateSilentWav16k(1), {
      sessionId: 's-bal', userId: 'u1', displayName: '管理员', mode: 'own_review', chunkIndex: 1,
    });
    expect(new Set([r1.accountId, r2.accountId]).size).toBe(2);

    const testRes = await mgr1.testAccount(a1.account.id, 'flash');
    expect(testRes).toMatchObject({ ok: true, engine: 'flash' });

    const upd = mgr1.updateAccount(a1.account.id, { name: '号A-改', notes: '主账号' });
    expect(upd.ok && upd.account.name).toBe('号A-改');

    // Reload from disk with same masterSecret
    const mgr2 = new AsrPoolManager(dir, 'master-secret', { executor });
    const overview2 = mgr2.getOverview();
    expect(overview2.routing.strategy).toBe('balanced_round_robin');
    expect(overview2.routing.warningThresholdPct).toBe(80);
    expect(overview2.accounts).toHaveLength(2);
    expect(overview2.accounts.find((a) => a.id === a1.account.id)?.name).toBe('号A-改');
    expect(overview2.recentLogs.length).toBeGreaterThanOrEqual(2);

    const del = mgr2.deleteAccount(a2.account.id);
    expect(del.ok).toBe(true);
    expect(mgr2.listPublicAccounts()).toHaveLength(1);
  });

  it('rejects empty or whitespace-only masterSecret in constructor', () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'asr-pool-secret-'));
    tempDirs.push(dir);
    expect(() => new AsrPoolManager(dir, '')).toThrow(/masterSecret/);
    expect(() => new AsrPoolManager(dir, '   \t\n  ')).toThrow(/masterSecret/);
  });

  it('quarantines corrupt asr-accounts.json instead of wiping silently and keeps valid accounts on partial entry corruption', () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'asr-pool-corrupt-'));
    tempDirs.push(dir);
    const nowMs = Date.UTC(2026, 11, 25, 10, 0, 0);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const corruptPayload = '{bad json!!!';
      writeFileSync(resolve(dir, 'asr-accounts.json'), corruptPayload, 'utf8');
      const mgr = new AsrPoolManager(dir, 'master-secret', { now: () => nowMs });
      expect(mgr.listPublicAccounts()).toEqual([]);
      const backupName = readdirSync(dir).find((f) => f.startsWith('asr-accounts.json.corrupt-'));
      expect(backupName).toBeDefined();
      expect(readFileSync(resolve(dir, backupName!), 'utf8')).toBe(corruptPayload);
      expect(warnSpy).toHaveBeenCalled();

      // Partial entry corruption: 1 valid account + 1 malformed entry -> valid account survives
      const dir2 = mkdtempSync(resolve(tmpdir(), 'asr-pool-partial-'));
      tempDirs.push(dir2);
      const seedMgr = new AsrPoolManager(dir2, 'master-secret', { now: () => nowMs });
      const created = seedMgr.createAccount({
        name: '保留号',
        appId: '1001',
        secretId: 'AKIDKEEP1111',
        secretKey: 'SECRET_KEEP',
      });
      expect(created.ok).toBe(true);
      const rawState = JSON.parse(readFileSync(resolve(dir2, 'asr-accounts.json'), 'utf8'));
      rawState.accounts.push({ id: 'broken-only-id' });
      writeFileSync(resolve(dir2, 'asr-accounts.json'), JSON.stringify(rawState), 'utf8');

      const reloaded = new AsrPoolManager(dir2, 'master-secret', { now: () => nowMs });
      expect(reloaded.listPublicAccounts()).toHaveLength(1);
      expect(reloaded.listPublicAccounts()[0].name).toBe('保留号');
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('throws AsrTransientError (not AsrPoolExhaustedError) on transient/rate_limited failures and active cooldowns', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'asr-pool-transient-'));
    tempDirs.push(dir);
    let nowMs = Date.UTC(2026, 11, 25, 10, 0, 0);
    const executor = vi.fn().mockResolvedValue({
      ok: false,
      engine: 'flash',
      errorClass: 'rate_limited',
      errorCode: 'RequestLimitExceeded',
      errorMessage: '触发限频',
      latencyMs: 15,
    });

    const mgr = new AsrPoolManager(dir, 'master-secret', { now: () => nowMs, executor });
    mgr.createAccount({
      name: '限频测试号',
      appId: '1001',
      secretId: 'AKIDRATE1111',
      secretKey: 'SECRET_RATE',
    });

    // All eligible candidates fail with rate_limited -> AsrTransientError (quota still exists)
    await expect(
      mgr.transcribeWithFailover(generateSilentWav16k(1), {
        sessionId: 's-rl',
        userId: 'u1',
        displayName: '管理员',
        mode: 'own_review',
        chunkIndex: 0,
      }),
    ).rejects.toSatisfy((err: unknown) => err instanceof AsrTransientError && err.code === 'ASR_TEMPORARY_UNAVAILABLE');

    // Immediate retry within 60s cooldown -> still AsrTransientError (not AsrPoolExhaustedError)
    nowMs += 10_000;
    await expect(
      mgr.transcribeWithFailover(generateSilentWav16k(1), {
        sessionId: 's-rl',
        userId: 'u1',
        displayName: '管理员',
        mode: 'own_review',
        chunkIndex: 1,
      }),
    ).rejects.toBeInstanceOf(AsrTransientError);
  });

  it('avoids polluting new month counters on cross-month executor completion and handles concurrent account deletion', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'asr-pool-crossmonth-'));
    tempDirs.push(dir);
    // 2026-12-31 23:59:55+08:00 === 2026-12-31 15:59:55Z
    let nowMs = Date.UTC(2026, 11, 31, 15, 59, 55);
    const mgr = new AsrPoolManager(dir, 'master-secret', {
      now: () => nowMs,
      executor: async (engine) => {
        // Simulate request crossing midnight into 2027-01-01 00:00:05+08:00
        nowMs = Date.UTC(2026, 11, 31, 16, 0, 5);
        return {
          ok: false,
          engine,
          errorClass: 'quota_exhausted',
          errorCode: 'FailedOperation.UserHasNoFreeAmount',
          errorMessage: '12月额度耗尽',
          latencyMs: 50,
        };
      },
    });

    const a1 = mgr.createAccount({
      name: '跨月测试号',
      appId: '1001',
      secretId: 'AKIDMONTH111',
      secretKey: 'SECRET_MONTH',
    });
    expect(a1.ok).toBe(true);

    // Fails across month boundary: January must NOT be marked exhausted, and throws AsrTransientError
    await expect(
      mgr.transcribeWithFailover(generateSilentWav16k(1), {
        sessionId: 's-cross',
        userId: 'u1',
        displayName: '管理员',
        mode: 'own_review',
        chunkIndex: 0,
      }),
    ).rejects.toBeInstanceOf(AsrTransientError);

    const janOverview = mgr.getOverview();
    expect(janOverview.monthKey).toBe('2027-01');
    expect(janOverview.accounts[0].monthly.flashExhausted).toBe(false);
    expect(janOverview.accounts[0].monthly.recFileExhausted).toBe(false);
    expect(janOverview.accounts[0].health).toBe('healthy');
    expect(existsSync(resolve(dir, 'asr-usage', '2027-01.jsonl'))).toBe(true);

    // Concurrent account deletion during executor await does not crash or resurrect account
    let mgrDeleteRef: AsrPoolManager;
    let deletedId = '';
    const mgr2 = new AsrPoolManager(dir, 'master-secret', {
      now: () => nowMs,
      executor: async (engine) => {
        mgrDeleteRef.deleteAccount(deletedId);
        return {
          ok: true,
          engine,
          text: '已完成',
          audioDurationSec: 12,
          latencyMs: 30,
        };
      },
    });
    mgrDeleteRef = mgr2;
    const acc = mgr2.listPublicAccounts()[0];
    deletedId = acc.id;
    const delRes = await mgr2.transcribeWithFailover(generateSilentWav16k(1), {
      sessionId: 's-del',
      userId: 'u1',
      displayName: '管理员',
      mode: 'own_review',
      chunkIndex: 0,
    });
    expect(delRes.text).toBe('已完成');
    expect(mgr2.listPublicAccounts()).toHaveLength(0);
  });

  it('computes getClientQuotaSummary without scanning JSONL logs and includes manualOffsetSec in summary.totalUsedSecThisMonth', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'asr-pool-summary-'));
    tempDirs.push(dir);
    const executor = vi.fn().mockResolvedValue({
      ok: true,
      engine: 'flash',
      text: '测试',
      audioDurationSec: 45,
      latencyMs: 20,
    });
    const mgr = new AsrPoolManager(dir, 'master-secret', { executor });
    const created = mgr.createAccount({
      name: '统计测试号',
      appId: '1001',
      secretId: 'AKIDSUM1111',
      secretKey: 'SECRET_SUM',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    await mgr.transcribeWithFailover(generateSilentWav16k(1), {
      sessionId: 's-sum',
      userId: 'u1',
      displayName: '管理员',
      mode: 'own_review',
      chunkIndex: 0,
    });

    mgr.calibrateAccount(created.account.id, {
      flashManualOffsetSec: 120,
      recFileManualOffsetSec: 300,
    });

    const overview = mgr.getOverview();
    expect(overview.accounts[0].flashUsedTotalSec).toBe(165);
    expect(overview.accounts[0].recFileUsedTotalSec).toBe(300);
    expect(overview.summary.totalUsedSecThisMonth).toBe(465);

    const readLogsSpy = vi.spyOn(
      mgr as unknown as { readMonthlyLogs: (monthKey: string) => unknown[] },
      'readMonthlyLogs',
    );
    const quotaSummary = mgr.getClientQuotaSummary();
    expect(readLogsSpy).not.toHaveBeenCalled();
    expect(quotaSummary).toMatchObject({
      status: overview.summary.poolStatus,
      monthKey: overview.monthKey,
      totalRemainingSec: overview.summary.totalRemainingSec,
      flashRemainingSec: overview.summary.totalFlashRemainingSec,
      recFileRemainingSec: overview.summary.totalRecFileRemainingSec,
      activeAccountCount: overview.summary.healthyAccounts + overview.summary.warningAccounts,
    });
  });

  it('reserves in-flight quota to prevent concurrent overrun, validates updateAccount string fields, and clears stale exhausted flags on testAccount/quota raise', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'asr-pool-r3-'));
    tempDirs.push(dir);
    let nowMs = Date.UTC(2026, 11, 25, 10, 0, 0);

    let firstEntered: (() => void) | null = null;
    let releaseFirst: (() => void) | null = null;
    const seenAccounts: string[] = [];

    const executor = vi.fn<AsrExecutorFn>(async (engine, creds) => {
      seenAccounts.push(`${creds.appId}:${engine}`);
      if (seenAccounts.length === 1) {
        firstEntered?.();
        await new Promise<void>((resolveGate) => {
          releaseFirst = resolveGate;
        });
      }
      return {
        ok: true,
        engine,
        text: `ok-${creds.appId}`,
        audioDurationSec: 15,
        latencyMs: 20,
      };
    });

    const mgr = new AsrPoolManager(dir, 'master-secret', { now: () => nowMs, executor });
    // Account 1: flash has 70s total, reserveBuffer=60s -> only 10s above reserve; 1st 15s chunk reserves 15s -> remaining drops to 55 <= 60!
    const a1 = mgr.createAccount({
      name: '小额主号',
      appId: '1001',
      secretId: 'AKIDSMALL1111',
      secretKey: 'SECRET_1',
      priority: 1,
      engines: { flash: true, recFile: false },
      quotas: { flashMonthlyFreeSec: 70, flashExtraPackSec: 0, recFileMonthlyFreeSec: 0, recFileExtraPackSec: 0 },
    });
    const a2 = mgr.createAccount({
      name: '备选号',
      appId: '1002',
      secretId: 'AKIDBACK2222',
      secretKey: 'SECRET_2',
      priority: 2,
      engines: { flash: true, recFile: true },
    });
    expect(a1.ok && a2.ok).toBe(true);
    if (!a1.ok || !a2.ok) return;

    const wav15s = generateSilentWav16k(15);
    const enteredPromise = new Promise<void>((r) => {
      firstEntered = r;
    });
    const p1 = mgr.transcribeWithFailover(wav15s, {
      sessionId: 's-conc',
      userId: 'u1',
      displayName: '运营',
      mode: 'own_review',
      chunkIndex: 0,
    });
    await enteredPromise;

    // Concurrent second request must NOT overrun Account 1; it routes directly to Account 2
    const p2 = mgr.transcribeWithFailover(wav15s, {
      sessionId: 's-conc',
      userId: 'u1',
      displayName: '运营',
      mode: 'own_review',
      chunkIndex: 1,
    });
    const res2 = await p2;
    expect(res2.accountId).toBe(a2.account.id);

    releaseFirst!();
    const res1 = await p1;
    expect(res1.accountId).toBe(a1.account.id);
    expect(seenAccounts).toEqual(['1001:flash', '1002:flash']);

    // updateAccount rejects non-string fields cleanly without throwing TypeError
    const badName = mgr.updateAccount(a1.account.id, { name: 123 as unknown as string });
    expect(badName.ok).toBe(false);
    const badAppId = mgr.updateAccount(a1.account.id, { appId: null as unknown as string });
    expect(badAppId.ok).toBe(false);
    const badNotes = mgr.updateAccount(a1.account.id, { notes: { bad: true } as unknown as string });
    expect(badNotes.ok).toBe(false);

    // Exhaust Account 2 flash, verify testAccount clears stale flashExhausted on success
    executor.mockResolvedValueOnce({
      ok: false,
      engine: 'flash',
      errorClass: 'quota_exhausted',
      errorCode: '4004',
      errorMessage: '资源包耗尽',
      latencyMs: 10,
    });
    const failedTest = await mgr.testAccount(a2.account.id, 'flash');
    expect(failedTest.ok).toBe(false);
    expect(mgr.listPublicAccounts().find((x) => x.id === a2.account.id)?.monthly.flashExhausted).toBe(true);

    executor.mockResolvedValueOnce({
      ok: true,
      engine: 'flash',
      text: '',
      audioDurationSec: 1,
      latencyMs: 12,
    });
    const recoveredTest = await mgr.testAccount(a2.account.id, 'flash');
    expect(recoveredTest.ok).toBe(true);
    expect(mgr.listPublicAccounts().find((x) => x.id === a2.account.id)?.monthly.flashExhausted).toBe(false);

    // Raising quota via updateAccount clears stale flashExhausted
    executor.mockResolvedValueOnce({
      ok: false,
      engine: 'flash',
      errorClass: 'quota_exhausted',
      errorCode: '4004',
      errorMessage: '资源包耗尽',
      latencyMs: 10,
    });
    await mgr.testAccount(a2.account.id, 'flash');
    expect(mgr.listPublicAccounts().find((x) => x.id === a2.account.id)?.monthly.flashExhausted).toBe(true);
    const raised = mgr.updateAccount(a2.account.id, {
      quotas: { flashExtraPackSec: 36000 },
    });
    expect(raised.ok).toBe(true);
    if (raised.ok) {
      expect(raised.account.monthly.flashExhausted).toBe(false);
    }

    // Flash-only 4003 error must NOT set account-wide authError, keeping rec_file usable on the same account
    executor
      .mockResolvedValueOnce({
        ok: false,
        engine: 'flash',
        errorClass: 'auth_error',
        errorCode: '4003',
        errorMessage: 'AppID 服务未开通',
        latencyMs: 10,
      })
      .mockResolvedValueOnce({
        ok: true,
        engine: 'rec_file',
        text: '标准版依然可用',
        audioDurationSec: 5,
        latencyMs: 25,
      });
    const failoverRes = await mgr.transcribeWithFailover(generateSilentWav16k(1), {
      sessionId: 's-4003',
      userId: 'u1',
      displayName: '运营',
      mode: 'own_review',
      chunkIndex: 0,
    });
    expect(failoverRes).toMatchObject({
      accountId: a2.account.id,
      engine: 'rec_file',
      text: '标准版依然可用',
    });
    const acc2After = mgr.listPublicAccounts().find((x) => x.id === a2.account.id);
    expect(acc2After?.monthly.authError).toBeUndefined();
    expect(acc2After?.health).not.toBe('auth_error');

    // getOverview caches monthly JSONL and avoids re-reading disk on subsequent calls in same month
    mgr.getOverview();
    const readLogsSpy = vi.spyOn(
      mgr as unknown as { readMonthlyLogs: (monthKey: string) => unknown[] },
      'readMonthlyLogs',
    );
    const ov1 = mgr.getOverview();
    const ov2 = mgr.getOverview();
    expect(readLogsSpy).not.toHaveBeenCalled();
    expect(ov1.summary.todayUsedSec).toBe(ov2.summary.todayUsedSec);
    expect(ov1.summary.todayUsedSec).toBeGreaterThanOrEqual(35);
    nowMs += 1000;
  });
});
