import { describe, expect, it } from 'vitest';
import {
  applyConfigBundleImport,
  applyStoreToState,
  canAdminManageAsrAccounts,
  canAdminManageAudioScripts,
  canUserAutoSendAiReply,
  canUserRecordLiveAudio,
  createDefaultAsrAccountQuotas,
  createDefaultAsrRoutingConfig,
  createDefaultLlmConfig,
  createDefaultStateBundle,
  createStoreProfile,
  exportConfigBundle,
  formatChinaMonthKey,
  normalizeAdminPermissions,
  normalizeStateBundle,
  normalizeUserFeaturePermissions,
  syncActiveStoreFromState,
  type CloudUserPublic,
} from '../index.js';

describe('audio/ASR permissions and defaults', () => {
  it('enforces default-admin-only recording/auto-send and super-admin ASR governance', () => {
    expect(normalizeUserFeaturePermissions(undefined, 'operator', false)).toEqual({
      canRecordLiveAudio: false,
      canAutoSendAiReply: false,
    });
    expect(normalizeUserFeaturePermissions(undefined, 'admin', false)).toEqual({
      canRecordLiveAudio: true,
      canAutoSendAiReply: true,
    });
    expect(
      normalizeUserFeaturePermissions(
        { canRecordLiveAudio: false, canAutoSendAiReply: false },
        'admin',
        false,
      ),
    ).toEqual({
      canRecordLiveAudio: false,
      canAutoSendAiReply: false,
    });
    expect(
      normalizeUserFeaturePermissions(
        { canRecordLiveAudio: false, canAutoSendAiReply: false },
        'admin',
        true,
      ),
    ).toEqual({
      canRecordLiveAudio: true,
      canAutoSendAiReply: true,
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
    const grantedAudioOp: CloudUserPublic = {
      ...legacyOp,
      featurePermissions: { canRecordLiveAudio: true, canAutoSendAiReply: false },
    };
    const grantedAutoSendOp: CloudUserPublic = {
      ...legacyOp,
      featurePermissions: { canRecordLiveAudio: false, canAutoSendAiReply: true },
    };
    const disabledOp: CloudUserPublic = {
      ...grantedAutoSendOp,
      enabled: false,
    };
    const normalAdmin: CloudUserPublic = {
      ...legacyOp, id: 'u2', role: 'admin',
      adminPermissions: normalizeAdminPermissions(undefined, false),
    };
    const revokedAdmin: CloudUserPublic = {
      ...normalAdmin,
      featurePermissions: { canRecordLiveAudio: true, canAutoSendAiReply: false },
    };
    const superAdmin: CloudUserPublic = {
      ...normalAdmin,
      id: 'u_super',
      isSuperAdmin: true,
      featurePermissions: { canRecordLiveAudio: false, canAutoSendAiReply: false },
    };

    expect(canUserRecordLiveAudio(legacyOp)).toBe(false);
    expect(canUserRecordLiveAudio(grantedAudioOp)).toBe(true);
    expect(canUserRecordLiveAudio(normalAdmin)).toBe(true);
    expect(canAdminManageAudioScripts(grantedAudioOp)).toBe(false);
    expect(canAdminManageAudioScripts(normalAdmin)).toBe(true);
    expect(canAdminManageAsrAccounts(normalAdmin)).toBe(false);

    expect(canUserAutoSendAiReply(null)).toBe(false);
    expect(canUserAutoSendAiReply(undefined)).toBe(false);
    expect(canUserAutoSendAiReply(legacyOp)).toBe(false);
    expect(canUserAutoSendAiReply(grantedAudioOp)).toBe(false);
    expect(canUserAutoSendAiReply(grantedAutoSendOp)).toBe(true);
    expect(canUserAutoSendAiReply(disabledOp)).toBe(false);
    expect(canUserAutoSendAiReply(normalAdmin)).toBe(true);
    expect(canUserAutoSendAiReply(revokedAdmin)).toBe(false);
    expect(canUserAutoSendAiReply(superAdmin)).toBe(true);
  });

  it('defaults autoSendAiReply to false and preserves it across store switches and bundle import/export', () => {
    expect(createDefaultLlmConfig().autoSendAiReply).toBe(false);

    const base = createDefaultStateBundle();
    expect(base.llmConfig.autoSendAiReply).toBe(false);
    expect(base.stores[0].llmOverride.autoSendAiReply).toBe(false);

    const store2 = createStoreProfile({
      id: 'store_2',
      name: '二号店铺',
      cloneFrom: base,
    });
    const withTwoStores = normalizeStateBundle({
      ...base,
      llmConfig: { ...base.llmConfig, autoSendAiReply: true },
      stores: [base.stores[0], store2],
    });
    expect(withTwoStores.llmConfig.autoSendAiReply).toBe(true);
    expect(withTwoStores.stores[0].llmOverride.autoSendAiReply).toBe(true);
    expect(withTwoStores.stores[1].llmOverride.autoSendAiReply).toBe(false);

    const switchedTo2 = applyStoreToState(syncActiveStoreFromState(withTwoStores), 'store_2');
    expect(switchedTo2.llmConfig.autoSendAiReply).toBe(false);

    const switchedBack = applyStoreToState(switchedTo2, base.stores[0].id);
    expect(switchedBack.llmConfig.autoSendAiReply).toBe(true);

    const exported = exportConfigBundle(withTwoStores, { sections: ['llmPrompts', 'stores'] });
    expect(exported.data.llmPrompts?.autoSendAiReply).toBe(true);
    const imported = applyConfigBundleImport(createDefaultStateBundle(), exported, {
      mode: 'overwrite',
    }).nextState;
    expect(imported.llmConfig.autoSendAiReply).toBe(true);
    expect(imported.stores.find((s) => s.id === 'store_2')?.llmOverride.autoSendAiReply).toBe(false);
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
