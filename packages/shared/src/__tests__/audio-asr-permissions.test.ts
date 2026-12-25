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
