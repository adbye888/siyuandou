import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  createDefaultLiveAutomationConfig,
  SECONDARY_METRIC_PRESETS,
  type BuyerJourneyVersion,
  type CloudUserPublic,
  type TopicRecord,
} from '@douyin-assistant/shared';
import { sanitizeUnauthorizedAutoSend } from './cloud-bridge.js';
import { createAppServer } from './index.js';
import { LocalDataStorage } from './storage.js';

const tempDirs: string[] = [];

function createTempDir(prefix = 'douyin-server-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function sampleBuyerJourneyScripts(): BuyerJourneyVersion[] {
  return [
    {
      id: 'bj_v1',
      title: '奶油风质感路线',
      shortLabel: '质感线',
      persona: 'quality',
      personaLabel: '品质买家',
      targetLinkNo: '2号链接',
      targetProductName: '轻奢实木岩板衣帽架',
      source: 'local',
      steps: [
        {
          stage: 'entry',
          stageLabel: '进房开场',
          item: {
            id: 'w_step_1',
            category: '材质',
            text: '主播2号链接岩板防刮吗',
            enabled: true,
          },
        },
        {
          stage: 'closing',
          stageLabel: '促单临门',
          item: {
            id: 'w_step_2',
            category: '发货',
            text: '今天拍什么时候发顺丰呀',
            enabled: true,
          },
        },
      ],
    },
  ];
}

describe('LocalDataStorage persistence & cache hygiene', () => {
  it('preserves liveAutomationConfig (18 metrics & alerts) and buyerJourneyScripts across restarts', () => {
    const dataDir = createTempDir();
    const storage1 = new LocalDataStorage(dataDir);
    const base = storage1.loadState();

    const customLiveAuto = createDefaultLiveAutomationConfig();
    customLiveAuto.dataPanel.primaryMetric = 'user_pay_amt';
    customLiveAuto.dataPanel.secondaryMetrics = [...SECONDARY_METRIC_PRESETS.full18];
    customLiveAuto.dataPanel.qianchuanAavid = '1829304455';
    customLiveAuto.dataPanel.refreshIntervalSec = 15;
    customLiveAuto.dataPanel.alerts = {
      enabled: true,
      soundEnabled: true,
      minRoi1h: 2.35,
      minOnlineUsers: 45,
      minLuckyBagRemaining: 3,
      maxQcCostYuan: 8800,
    };
    customLiveAuto.autoComment.persistent = true;
    customLiveAuto.autoComment.intervalSec = 35;
    customLiveAuto.explainCarousel.multiEnabled = true;
    customLiveAuto.autoLuckyBag.maxConcurrent = 2;

    const journeys = sampleBuyerJourneyScripts();
    storage1.saveState({
      ...base,
      liveAutomationConfig: customLiveAuto,
      buyerJourneyScripts: journeys,
    });

    // Restart with a fresh LocalDataStorage instance reading from disk
    const storage2 = new LocalDataStorage(dataDir);
    const reloaded = storage2.loadState();

    expect(reloaded.liveAutomationConfig?.dataPanel.primaryMetric).toBe('user_pay_amt');
    expect(reloaded.liveAutomationConfig?.dataPanel.secondaryMetrics).toHaveLength(18);
    expect(reloaded.liveAutomationConfig?.dataPanel.secondaryMetrics).toEqual([
      ...SECONDARY_METRIC_PRESETS.full18,
    ]);
    expect(reloaded.liveAutomationConfig?.dataPanel.qianchuanAavid).toBe('1829304455');
    expect(reloaded.liveAutomationConfig?.dataPanel.alerts).toEqual({
      enabled: true,
      soundEnabled: true,
      minRoi1h: 2.35,
      minOnlineUsers: 45,
      minLuckyBagRemaining: 3,
      maxQcCostYuan: 8800,
    });
    expect(reloaded.liveAutomationConfig?.autoComment.persistent).toBe(true);
    expect(reloaded.liveAutomationConfig?.explainCarousel.multiEnabled).toBe(true);
    expect(reloaded.liveAutomationConfig?.autoLuckyBag.maxConcurrent).toBe(2);
    expect(reloaded.buyerJourneyScripts).toHaveLength(1);
    expect(reloaded.buyerJourneyScripts?.[0].id).toBe('bj_v1');
    expect(reloaded.buyerJourneyScripts?.[0].steps).toHaveLength(2);
  });

  it('does not wipe stores.json liveAutomationConfig or buyerJourneyScripts when loading legacy config.local.json', () => {
    const dataDir = createTempDir();
    const storage1 = new LocalDataStorage(dataDir);
    const base = storage1.loadState();

    const customLiveAuto = createDefaultLiveAutomationConfig();
    customLiveAuto.dataPanel.secondaryMetrics = [...SECONDARY_METRIC_PRESETS.full18];
    customLiveAuto.dataPanel.alerts = {
      enabled: true,
      soundEnabled: true,
      minRoi1h: 3.1,
      minOnlineUsers: 60,
      minLuckyBagRemaining: 5,
      maxQcCostYuan: 5000,
    };

    const journeys = sampleBuyerJourneyScripts();
    storage1.saveState({
      ...base,
      liveAutomationConfig: customLiveAuto,
      buyerJourneyScripts: journeys,
    });

    // Simulate legacy config.local.json that did not persist liveAutomationConfig or buyerJourneyScripts
    const configPath = join(dataDir, 'config.local.json');
    const rawCfg = JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, unknown>;
    delete rawCfg.liveAutomationConfig;
    delete rawCfg.buyerJourneyScripts;
    writeFileSync(configPath, `${JSON.stringify(rawCfg, null, 2)}\n`, 'utf8');

    const storage2 = new LocalDataStorage(dataDir);
    const reloaded = storage2.loadState();

    expect(reloaded.liveAutomationConfig?.dataPanel.secondaryMetrics).toHaveLength(18);
    expect(reloaded.liveAutomationConfig?.dataPanel.alerts?.minRoi1h).toBe(3.1);
    expect(reloaded.buyerJourneyScripts).toHaveLength(1);
    expect(reloaded.buyerJourneyScripts?.[0].title).toBe('奶油风质感路线');
  });

  it('does not pollute listTopicDates() when querying non-existent dates and evicts old caches', () => {
    const dataDir = createTempDir();
    const storage = new LocalDataStorage(dataDir);

    expect(storage.getTopicsByDate('2025-01-01')).toEqual([]);
    expect(storage.getTopicsByDate('2025-01-02')).toEqual([]);
    expect(storage.listTopicDates()).not.toContain('2025-01-01');
    expect(storage.listTopicDates()).not.toContain('2025-01-02');

    // Write 9 distinct historical topic dates, flush, and verify all exist on disk without error
    for (let day = 1; day <= 9; day += 1) {
      const date = `2026-02-0${day}`;
      const rec: TopicRecord = {
        id: `t_${day}`,
        date,
        timestamp: Date.parse(`${date}T10:00:00Z`),
        roomId: 'r1',
        roomTitle: '测试房',
        author: '买家',
        text: `测试问题 ${day}`,
        isQuestion: true,
        topics: ['尺寸'],
      };
      storage.appendTopicRecord(rec);
    }
    storage.flushAll();

    const dates = storage.listTopicDates();
    expect(dates).toContain('2026-02-09');
    expect(dates).toContain('2026-02-01');
    expect(storage.getTopicsByDate('2026-02-01')).toHaveLength(1);
  });
});

describe('Server security, permissions & validation', () => {
  it('sanitizeUnauthorizedAutoSend strips autoSendAiReply for unauthorized or logged-out users', () => {
    const dataDir = createTempDir();
    const storage = new LocalDataStorage(dataDir);
    const base = storage.loadState();
    const enabledState = {
      ...base,
      llmConfig: { ...base.llmConfig, autoSendAiReply: true },
      stores: base.stores.map((s) => ({
        ...s,
        llmOverride: { ...s.llmOverride, autoSendAiReply: true },
      })),
    };

    const unauthUser: CloudUserPublic = {
      id: 'u1',
      username: 'op1',
      displayName: '中控1',
      role: 'operator',
      isSuperAdmin: false,
      enabled: true,
      featurePermissions: { canRecordLiveAudio: false, canAutoSendAiReply: false },
      createdAt: Date.now(),
    };
    const authUser: CloudUserPublic = {
      ...unauthUser,
      id: 'u2',
      featurePermissions: { canRecordLiveAudio: false, canAutoSendAiReply: true },
    };

    const strippedLoggedOut = sanitizeUnauthorizedAutoSend(enabledState, undefined);
    expect(strippedLoggedOut.changed).toBe(true);
    expect(strippedLoggedOut.state.llmConfig.autoSendAiReply).toBe(false);
    expect(strippedLoggedOut.state.stores.every((s) => !s.llmOverride.autoSendAiReply)).toBe(true);

    const strippedUnauth = sanitizeUnauthorizedAutoSend(enabledState, unauthUser);
    expect(strippedUnauth.changed).toBe(true);
    expect(strippedUnauth.state.llmConfig.autoSendAiReply).toBe(false);

    const keptAuth = sanitizeUnauthorizedAutoSend(enabledState, authUser);
    expect(keptAuth.changed).toBe(false);
    expect(keptAuth.state.llmConfig.autoSendAiReply).toBe(true);
  });

  it('enforces CORS allowlist, WS Origin check, PUT sanitization, and input validation', async () => {
    const dataDir = createTempDir();
    const app = createAppServer({ host: '127.0.0.1', port: 0, dataDir });
    const { port } = await app.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // Untrusted browser origin rejected with 403 and no wildcard ACAO
      const badCors = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: 'https://evil.example.com' },
      });
      expect(badCors.status).toBe(403);
      expect(badCors.headers.get('access-control-allow-origin')).toBeNull();

      // Allowed localhost origin echoed with Vary: Origin
      const goodCors = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: 'http://localhost:5173' },
      });
      expect(goodCors.status).toBe(200);
      expect(goodCors.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
      expect(goodCors.headers.get('vary')).toContain('Origin');

      // PUT /api/state strips unauthorized autoSendAiReply when logged out
      const currentState = await (await fetch(`${baseUrl}/api/state`)).json();
      const putResp = await fetch(`${baseUrl}/api/state`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...currentState,
          llmConfig: { ...currentState.llmConfig, autoSendAiReply: true },
        }),
      });
      expect(putResp.status).toBe(200);
      const savedState = await putResp.json();
      expect(savedState.llmConfig.autoSendAiReply).toBe(false);

      // Collection PUT rejects non-array with 400; malformed JSON returns 400
      const nonArrayResp = await fetch(`${baseUrl}/api/faqs`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ notAnArray: true }),
      });
      expect(nonArrayResp.status).toBe(400);

      const badJsonResp = await fetch(`${baseUrl}/api/state`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: '{invalid-json',
      });
      expect(badJsonResp.status).toBe(400);

      // Export date query sanitized against header injection
      const exportResp = await fetch(
        `${baseUrl}/api/topics/export?date=bad-date%22;evil&format=csv`,
      );
      expect(exportResp.status).toBe(200);
      const disposition = exportResp.headers.get('content-disposition') || '';
      expect(disposition).toMatch(/^attachment; filename="topics-\d{4}-\d{2}-\d{2}\.csv"$/);

      // Untrusted WS origin closed with 4003
      const wsCloseCode = await new Promise<number>((resolveClose, rejectClose) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=workbench`, {
          origin: 'https://evil.example.com',
        });
        ws.once('close', (code) => resolveClose(code));
        ws.once('error', (err) => rejectClose(err));
      });
      expect(wsCloseCode).toBe(4003);
    } finally {
      await app.close();
    }
  });
});
