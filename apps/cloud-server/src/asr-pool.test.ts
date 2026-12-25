import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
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
});
