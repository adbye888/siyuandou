import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { formatDateKey, type CloudTopicRecord, type ConfigBundlePackage } from '@douyin-assistant/shared';
import { createCloudServer } from './index.js';

const cleanupDirs: string[] = [];

afterEach(() => {
  for (const dir of cleanupDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function jsonRequest<T>(
  url: string,
  options: RequestInit & { token?: string } = {},
): Promise<T> {
  const { token, ...init } = options;
  const resp = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers || {}),
    },
  });
  return (await resp.json()) as T;
}

describe('cloud-server preconfigured extension and topic workflow', () => {
  it('creates a package, activates it, syncs buyer questions and sends fullscreen notice', async () => {
    const tempRoot = mkdtempSync(resolve(tmpdir(), 'jjzl-cloud-test-'));
    cleanupDirs.push(tempRoot);
    const extensionDistDir = resolve(tempRoot, 'extension-dist');
    mkdirSync(extensionDistDir, { recursive: true });
    writeFileSync(
      resolve(extensionDistDir, 'manifest.json'),
      JSON.stringify({
        manifest_version: 3,
        name: 'test-extension',
        version: '1.0.0',
        background: { service_worker: 'background.js' },
      }),
    );
    writeFileSync(resolve(extensionDistDir, 'background.js'), 'console.log("ok");\n');

    const app = createCloudServer({
      host: '127.0.0.1',
      port: 0,
      dataDir: resolve(tempRoot, 'cloud-data'),
      adminDistDir: resolve(tempRoot, 'admin-dist'),
      extensionDistDir,
      jwtSecret: 'test-secret-that-is-long-enough-123456',
      adminPassword: 'admin-test-pass',
    });
    const { port } = await app.start();
    const base = `http://127.0.0.1:${port}`;

    try {
      const login = await jsonRequest<{ ok: boolean; token: string }>(`${base}/api/auth/login`, {
        method: 'POST',
        body: JSON.stringify({ username: 'admin', password: 'admin-test-pass' }),
      });
      expect(login.ok).toBe(true);
      const adminToken = login.token;

      const createdUser = await jsonRequest<{ ok: boolean; user: { id: string } }>(
        `${base}/api/admin/users`,
        {
          method: 'POST',
          token: adminToken,
          body: JSON.stringify({
            username: 'xiaoli',
            password: 'pass1234',
            displayName: '小李',
            role: 'operator',
          }),
        },
      );
      expect(createdUser.ok).toBe(true);

      const createdPkg = await jsonRequest<{
        ok: boolean;
        activationKey: string;
        package: { id: string; userId: string };
      }>(`${base}/api/admin/extension-packages`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          name: '小李晚班插件',
          userId: createdUser.user.id,
          expiresInDays: 30,
        }),
      });
      expect(createdPkg.ok).toBe(true);
      expect(createdPkg.activationKey.length).toBeGreaterThan(20);

      const downloadResp = await fetch(
        `${base}/api/admin/extension-packages/${createdPkg.package.id}/download?token=${encodeURIComponent(adminToken)}`,
      );
      expect(downloadResp.status).toBe(200);
      expect(downloadResp.headers.get('content-type')).toContain('application/zip');
      const zipBuffer = Buffer.from(await downloadResp.arrayBuffer());
      expect(zipBuffer.subarray(0, 2).toString('utf8')).toBe('PK');
      expect(zipBuffer.includes(Buffer.from('preconfig.json'))).toBe(true);
      expect(zipBuffer.includes(Buffer.from('manifest.json'))).toBe(true);
      expect(zipBuffer.includes(Buffer.from('build-info.json'))).toBe(true);

      const activated = await jsonRequest<{
        ok: boolean;
        token: string;
        user: { id: string; displayName: string };
        bundle: ConfigBundlePackage;
      }>(`${base}/api/client/activate`, {
        method: 'POST',
        body: JSON.stringify({ activationKey: createdPkg.activationKey }),
      });
      expect(activated.ok).toBe(true);
      expect(activated.user.id).toBe(createdUser.user.id);
      expect(activated.bundle.bundleFormat).toBe('jjzl-douyin-assistant-bundle');

      const updateCheck = await jsonRequest<{
        ok: boolean;
        update: {
          updateAvailable: boolean;
          latestBuildId: string;
          downloadPath?: string;
        };
      }>(
        `${base}/api/client/extension-update?currentBuildId=old-build&packageId=${encodeURIComponent(createdPkg.package.id)}`,
        { token: activated.token },
      );
      expect(updateCheck.ok).toBe(true);
      expect(updateCheck.update.updateAvailable).toBe(true);
      expect(updateCheck.update.downloadPath).toContain(
        `/api/client/extension-packages/${createdPkg.package.id}/download`,
      );
      const selfUpdateDownload = await fetch(`${base}${updateCheck.update.downloadPath}`);
      expect(selfUpdateDownload.status).toBe(200);
      expect(selfUpdateDownload.headers.get('content-type')).toContain('application/zip');
      const updateZip = Buffer.from(await selfUpdateDownload.arrayBuffer());
      expect(updateZip.subarray(0, 2).toString('utf8')).toBe('PK');
      expect(updateZip.includes(Buffer.from('build-info.json'))).toBe(true);

      const latestCheck = await jsonRequest<{
        ok: boolean;
        update: { updateAvailable: boolean };
      }>(
        `${base}/api/client/extension-update?currentBuildId=${encodeURIComponent(updateCheck.update.latestBuildId)}&packageId=${encodeURIComponent(createdPkg.package.id)}`,
        { token: activated.token },
      );
      expect(latestCheck.ok).toBe(true);
      expect(latestCheck.update.updateAvailable).toBe(false);

      // Omitting packageId should fall back to the user's latest enabled package.
      const fallbackUpdateCheck = await jsonRequest<{
        ok: boolean;
        update: {
          updateAvailable: boolean;
          packageId?: string;
          downloadPath?: string;
        };
      }>(`${base}/api/client/extension-update?currentBuildId=old-build`, {
        token: activated.token,
      });
      expect(fallbackUpdateCheck.ok).toBe(true);
      expect(fallbackUpdateCheck.update.updateAvailable).toBe(true);
      expect(fallbackUpdateCheck.update.packageId).toBe(createdPkg.package.id);
      expect(fallbackUpdateCheck.update.downloadPath).toContain(
        `/api/client/extension-packages/${createdPkg.package.id}/download`,
      );
      const fallbackDownload = await fetch(`${base}${fallbackUpdateCheck.update.downloadPath}`);
      expect(fallbackDownload.status).toBe(200);
      const fallbackZip = Buffer.from(await fallbackDownload.arrayBuffer());
      expect(fallbackZip.subarray(0, 2).toString('utf8')).toBe('PK');
      expect(fallbackZip.includes(Buffer.from('build-info.json'))).toBe(true);

      const topic: Partial<CloudTopicRecord> = {
        id: 'ext_topic_1',
        date: '2026-12-16',
        timestamp: Date.now(),
        roomId: 'room_88',
        roomTitle: '轻奢家居直播间',
        author: '买家A',
        text: '马鞍皮会掉皮吗',
        isQuestion: true,
        topics: ['材质工艺'],
      };
      const synced = await jsonRequest<{ ok: boolean; acceptedCount: number }>(
        `${base}/api/client/topics`,
        {
          method: 'POST',
          token: activated.token,
          body: JSON.stringify({ records: [topic], clientType: 'extension' }),
        },
      );
      expect(synced.ok).toBe(true);
      expect(synced.acceptedCount).toBe(1);

      const insight = await jsonRequest<{
        ok: boolean;
        insights: { totalMessages: number; totalQuestions: number; topQuestions: Array<{ text: string }> };
      }>(`${base}/api/admin/topics/insights?date=2026-12-16`, { token: adminToken });
      expect(insight.ok).toBe(true);
      expect(insight.insights.totalMessages).toBe(1);
      expect(insight.insights.totalQuestions).toBe(1);
      expect(insight.insights.topQuestions[0].text).toBe('马鞍皮会掉皮吗');

      const extraTopics = await jsonRequest<{ ok: boolean; acceptedCount: number }>(
        `${base}/api/client/topics`,
        {
          method: 'POST',
          token: activated.token,
          body: JSON.stringify({
            records: [
              {
                ...topic,
                id: 'ext_topic_spam',
                text: '扣1福袋冲冲冲',
                isQuestion: false,
                topics: ['福袋互动'],
              },
              {
                ...topic,
                id: 'ext_topic_anchor',
                text: '主播正在讲解材质',
                isQuestion: false,
                isAnchor: true,
                topics: [],
              },
            ],
            clientType: 'extension',
          }),
        },
      );
      expect(extraTopics.acceptedCount).toBe(2);

      const spamOnly = await jsonRequest<{
        ok: boolean;
        insights: { luckyBagSpamCount: number; totalMessages: number };
        records: Array<{ text: string; messageKind: string }>;
      }>(
        `${base}/api/admin/topics/insights?date=2026-12-16&messageKind=lucky_bag_spam`,
        { token: adminToken },
      );
      expect(spamOnly.ok).toBe(true);
      expect(spamOnly.insights.totalMessages).toBe(1);
      expect(spamOnly.insights.luckyBagSpamCount).toBe(1);
      expect(spamOnly.records[0]).toMatchObject({
        text: '扣1福袋冲冲冲',
        messageKind: 'lucky_bag_spam',
      });

      const staffOnly = await jsonRequest<{
        ok: boolean;
        records: Array<{ isAnchor: boolean; text: string }>;
      }>(`${base}/api/admin/topics/insights?date=2026-12-16&senderType=staff`, {
        token: adminToken,
      });
      expect(staffOnly.ok).toBe(true);
      expect(staffOnly.records).toHaveLength(1);
      expect(staffOnly.records[0].isAnchor).toBe(true);

      const ws = new WebSocket(
        `${base.replace(/^http/, 'ws')}/ws/cloud?clientType=extension&token=${encodeURIComponent(activated.token)}`,
      );
      await new Promise<void>((resolveOpen, rejectOpen) => {
        ws.once('open', () => resolveOpen());
        ws.once('error', rejectOpen);
      });
      const noticePromise = new Promise<{
        type: string;
        payload: { message: string; displayMode: string; from: string };
      }>((resolveNotice) => {
        ws.once('message', (raw) => resolveNotice(JSON.parse(String(raw))));
      });
      const sent = await jsonRequest<{ ok: boolean; sentCount: number }>(`${base}/api/admin/notify`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          targetUserIds: [createdUser.user.id],
          message: '马上检查公屏暖场',
          level: 'warning',
          displayMode: 'fullscreen_danmaku',
        }),
      });
      expect(sent.ok).toBe(true);
      expect(sent.sentCount).toBe(1);
      const notice = await noticePromise;
      expect(notice.type).toBe('REMOTE_NOTICE');
      expect(notice.payload.message).toBe('马上检查公屏暖场');
      expect(notice.payload.displayMode).toBe('fullscreen_danmaku');

      // Remote inspect roundtrip: admin requests tabs+screen -> extension responds with CLIENT_INSPECT_RESULT
      ws.on('message', (raw) => {
        const frame = JSON.parse(String(raw)) as {
          type: string;
          payload?: { requestId?: string; mode?: string };
        };
        if (frame.type === 'REMOTE_INSPECT_REQUEST' && frame.payload?.requestId) {
          ws.send(
            JSON.stringify({
              type: 'CLIENT_INSPECT_RESULT',
              payload: {
                requestId: frame.payload.requestId,
                userId: createdUser.user.id,
                mode: frame.payload.mode || 'both',
                capturedAt: Date.now(),
                activeTabTitle: '振林家具旗舰店的抖音直播间',
                activeTabUrl: 'https://live.douyin.com/941236185866',
                tabs: [
                  {
                    title: '振林家具旗舰店的抖音直播间',
                    url: 'https://live.douyin.com/941236185866',
                    domain: 'live.douyin.com',
                    active: true,
                    isDouyin: true,
                    isWorkRelated: true,
                  },
                ],
                totalTabCount: 1,
                douyinTabCount: 1,
                nonWorkTabCount: 0,
              },
            }),
          );
        }
      });

      const inspected = await jsonRequest<{
        ok: boolean;
        result: {
          userId: string;
          totalTabCount: number;
          tabs: Array<{ domain: string }>;
        };
      }>(`${base}/api/admin/online/${encodeURIComponent(createdUser.user.id)}/inspect`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ mode: 'tabs' }),
      });
      expect(inspected.ok).toBe(true);
      expect(inspected.result.userId).toBe(createdUser.user.id);
      expect(inspected.result.totalTabCount).toBe(1);
      expect(inspected.result.tabs[0].domain).toBe('live.douyin.com');
      ws.close();

      const overview = await jsonRequest<{
        ok: boolean;
        latestExtensionAppVersion?: string;
        latestExtensionBuildId?: string;
        latestExtension?: { appVersion: string; buildId: string; revision: number };
      }>(`${base}/api/admin/overview?date=2026-12-16`, { token: adminToken });
      expect(overview.ok).toBe(true);
      expect(overview.latestExtension?.buildId).toBe(updateCheck.update.latestBuildId);
      expect(overview.latestExtension?.revision).toBe(1);

      const deploy = await jsonRequest<{ ok: boolean; webhookEnabled: boolean }>(
        `${base}/api/admin/deploy/status`,
        { token: adminToken },
      );
      expect(deploy.ok).toBe(true);
      expect(deploy.webhookEnabled).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('verifies GitHub HMAC webhook signatures and ignores non-target branches without running deploy', async () => {
    const tempRoot = mkdtempSync(resolve(tmpdir(), 'jjzl-webhook-test-'));
    cleanupDirs.push(tempRoot);
    const secret = 'webhook-test-secret-123456';
    const app = createCloudServer({
      host: '127.0.0.1',
      port: 0,
      dataDir: resolve(tempRoot, 'data'),
      adminDistDir: resolve(tempRoot, 'admin-dist'),
      extensionDistDir: resolve(tempRoot, 'ext-dist'),
      jwtSecret: 'test-secret-that-is-long-enough-654321',
      adminPassword: 'admin-test-pass',
      deployWebhookSecret: secret,
      deployBranch: 'main',
    });
    const { port } = await app.start();
    const base = `http://127.0.0.1:${port}`;
    try {
      const raw = JSON.stringify({ ref: 'refs/heads/feature/demo' });
      const bad = await fetch(`${base}/api/deploy/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-webhook-secret': 'wrong-secret' },
        body: raw,
      });
      expect(bad.status).toBe(401);

      const signature = `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
      const ignored = await fetch(`${base}/api/deploy/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': signature },
        body: raw,
      });
      expect(ignored.status).toBe(200);
      const data = (await ignored.json()) as { ok: boolean; ignored: boolean };
      expect(data.ok).toBe(true);
      expect(data.ignored).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('protects the super administrator from admin edits, deletion and extension packaging', async () => {
    const tempRoot = mkdtempSync(resolve(tmpdir(), 'jjzl-super-admin-test-'));
    cleanupDirs.push(tempRoot);
    const app = createCloudServer({
      host: '127.0.0.1',
      port: 0,
      dataDir: resolve(tempRoot, 'data'),
      adminDistDir: resolve(tempRoot, 'admin-dist'),
      extensionDistDir: resolve(tempRoot, 'ext-dist'),
      jwtSecret: 'test-secret-that-is-long-enough-777777',
      adminPassword: 'admin-test-pass',
    });
    const { port } = await app.start();
    const base = `http://127.0.0.1:${port}`;
    try {
      const superLogin = await jsonRequest<{
        ok: boolean;
        token: string;
        user: { id: string; isSuperAdmin: boolean };
      }>(`${base}/api/auth/login`, {
        method: 'POST',
        body: JSON.stringify({ username: 'admin', password: 'admin-test-pass' }),
      });
      expect(superLogin.user.isSuperAdmin).toBe(true);

      const secondAdmin = await jsonRequest<{ ok: boolean; user: { id: string } }>(
        `${base}/api/admin/users`,
        {
          method: 'POST',
          token: superLogin.token,
          body: JSON.stringify({
            username: 'ops_admin',
            password: 'ops-pass-1234',
            displayName: '运营管理员',
            role: 'admin',
          }),
        },
      );
      expect(secondAdmin.ok).toBe(true);
      const opsLogin = await jsonRequest<{ ok: boolean; token: string }>(
        `${base}/api/auth/login`,
        {
          method: 'POST',
          body: JSON.stringify({ username: 'ops_admin', password: 'ops-pass-1234' }),
        },
      );
      expect(opsLogin.ok).toBe(true);

      const updateResp = await fetch(`${base}/api/admin/users/user_admin`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${opsLogin.token}`,
        },
        body: JSON.stringify({ enabled: false, displayName: '被修改' }),
      });
      expect(updateResp.status).toBe(403);

      const deleteResp = await fetch(`${base}/api/admin/users/user_admin`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${opsLogin.token}` },
      });
      expect(deleteResp.status).toBe(403);

      const packageResp = await fetch(`${base}/api/admin/extension-packages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${opsLogin.token}`,
        },
        body: JSON.stringify({ userId: 'user_admin' }),
      });
      expect(packageResp.status).toBe(400);
      const packageData = (await packageResp.json()) as { ok: boolean; error?: string };
      expect(packageData.ok).toBe(false);
      expect(packageData.error).toContain('超级管理员');

      // Ordinary admin cannot create/edit/delete other admins, alter inspect policy, or inspect without grants
      const createAdminDenied = await fetch(`${base}/api/admin/users`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${opsLogin.token}`,
        },
        body: JSON.stringify({
          username: 'third_admin',
          password: 'pass-1234',
          displayName: '三号管理员',
          role: 'admin',
        }),
      });
      expect(createAdminDenied.status).toBe(403);

      const editSelfAdminDenied = await fetch(`${base}/api/admin/users/${secondAdmin.user.id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${opsLogin.token}`,
        },
        body: JSON.stringify({
          adminPermissions: { canInspectScreen: true, canInspectTabs: true, inspectDouyinOnly: false },
        }),
      });
      expect(editSelfAdminDenied.status).toBe(403);

      const policyDefault = await jsonRequest<{ ok: boolean; policy: { douyinOnly: boolean } }>(
        `${base}/api/admin/inspect-policy`,
        { token: opsLogin.token },
      );
      expect(policyDefault.ok).toBe(true);
      expect(policyDefault.policy.douyinOnly).toBe(true);

      const policyDenied = await fetch(`${base}/api/admin/inspect-policy`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${opsLogin.token}`,
        },
        body: JSON.stringify({ douyinOnly: false }),
      });
      expect(policyDenied.status).toBe(403);

      const inspectDenied = await fetch(`${base}/api/admin/online/offline_emp/inspect`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${opsLogin.token}`,
        },
        body: JSON.stringify({ mode: 'both' }),
      });
      expect(inspectDenied.status).toBe(403);

      // Super admin grants screen-only inspect to ordinary admin
      const grantScreen = await jsonRequest<{
        ok: boolean;
        user: { adminPermissions?: { canInspectScreen: boolean; canInspectTabs: boolean; inspectDouyinOnly: boolean } };
      }>(`${base}/api/admin/users/${secondAdmin.user.id}`, {
        method: 'PUT',
        token: superLogin.token,
        body: JSON.stringify({
          adminPermissions: { canInspectScreen: true, canInspectTabs: false, inspectDouyinOnly: true },
        }),
      });
      expect(grantScreen.ok).toBe(true);
      expect(grantScreen.user.adminPermissions?.canInspectScreen).toBe(true);
      expect(grantScreen.user.adminPermissions?.canInspectTabs).toBe(false);

      const inspectScreenAllowed = await fetch(`${base}/api/admin/online/offline_emp/inspect`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${opsLogin.token}`,
        },
        body: JSON.stringify({ mode: 'screen' }),
      });
      expect(inspectScreenAllowed.status).toBe(404);

      const inspectTabsStillDenied = await fetch(`${base}/api/admin/online/offline_emp/inspect`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${opsLogin.token}`,
        },
        body: JSON.stringify({ mode: 'tabs' }),
      });
      expect(inspectTabsStillDenied.status).toBe(403);

      // Super admin can toggle global inspect policy
      const updatedPolicy = await jsonRequest<{ ok: boolean; policy: { douyinOnly: boolean } }>(
        `${base}/api/admin/inspect-policy`,
        {
          method: 'PUT',
          token: superLogin.token,
          body: JSON.stringify({ douyinOnly: false }),
        },
      );
      expect(updatedPolicy.ok).toBe(true);
      expect(updatedPolicy.policy.douyinOnly).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('returns an async AI analysis job immediately and exposes failure progress', async () => {
    const tempRoot = mkdtempSync(resolve(tmpdir(), 'jjzl-ai-job-test-'));
    cleanupDirs.push(tempRoot);
    const app = createCloudServer({
      host: '127.0.0.1',
      port: 0,
      dataDir: resolve(tempRoot, 'data'),
      adminDistDir: resolve(tempRoot, 'admin-dist'),
      extensionDistDir: resolve(tempRoot, 'ext-dist'),
      jwtSecret: 'test-secret-that-is-long-enough-999999',
      adminPassword: 'admin-test-pass',
    });
    const { port } = await app.start();
    const base = `http://127.0.0.1:${port}`;
    try {
      const login = await jsonRequest<{ ok: boolean; token: string }>(`${base}/api/auth/login`, {
        method: 'POST',
        body: JSON.stringify({ username: 'admin', password: 'admin-test-pass' }),
      });
      expect(login.ok).toBe(true);
      const started = await jsonRequest<{
        ok: boolean;
        job: { id: string; status: string; progress: number; stage: string };
      }>(`${base}/api/admin/ai/analyze-jobs`, {
        method: 'POST',
        token: login.token,
        body: JSON.stringify({ scope: 'both', date: '2026-12-16' }),
      });
      expect(started.ok).toBe(true);
      expect(started.job.status).toBe('running');
      expect(started.job.progress).toBeGreaterThan(0);

      let finalJob:
        | { status: string; progress: number; stage: string; error?: string }
        | undefined;
      for (let attempt = 0; attempt < 20; attempt += 1) {
        await new Promise((resolveWait) => setTimeout(resolveWait, 20));
        const polled = await jsonRequest<{
          ok: boolean;
          job: { status: string; progress: number; stage: string; error?: string };
        }>(`${base}/api/admin/ai/analyze-jobs/${encodeURIComponent(started.job.id)}`, {
          token: login.token,
        });
        finalJob = polled.job;
        if (polled.job.status !== 'running') break;
      }
      expect(finalJob?.status).toBe('failed');
      expect(finalJob?.error).toContain('API Key');

      const jobsList = await jsonRequest<{
        ok: boolean;
        jobs: Array<{ id: string; status: string }>;
      }>(`${base}/api/admin/ai/analyze-jobs`, { token: login.token });
      expect(jobsList.ok).toBe(true);
      expect(jobsList.jobs.some((j) => j.id === started.job.id)).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('syncs live control products and cumulative metrics, analyzes hot/potential links, and imports to library', async () => {
    const tempRoot = mkdtempSync(resolve(tmpdir(), 'jjzl-live-console-test-'));
    cleanupDirs.push(tempRoot);
    const app = createCloudServer({
      host: '127.0.0.1',
      port: 0,
      dataDir: resolve(tempRoot, 'data'),
      adminDistDir: resolve(tempRoot, 'admin-dist'),
      extensionDistDir: resolve(tempRoot, 'ext-dist'),
      jwtSecret: 'test-secret-that-is-long-enough-888888',
      adminPassword: 'admin-test-pass',
    });
    const { port } = await app.start();
    const base = `http://127.0.0.1:${port}`;
    try {
      const login = await jsonRequest<{ ok: boolean; token: string }>(`${base}/api/auth/login`, {
        method: 'POST',
        body: JSON.stringify({ username: 'admin', password: 'admin-test-pass' }),
      });
      const token = login.token;

      const cfgRes = await jsonRequest<{
        ok: boolean;
        state: { stores: Array<{ id: string; name: string }> };
      }>(`${base}/api/admin/config`, { token });
      const targetStoreId = cfgRes.state.stores[0].id;
      const targetStoreTitle = cfgRes.state.stores[0].name;
      const now = Date.now();
      const today = formatDateKey(now);

      // 1. Sync buyer topic with userTags referencing 2号链接
      const topicSync = await jsonRequest<{ ok: boolean; acceptedCount: number }>(
        `${base}/api/client/topics`,
        {
          method: 'POST',
          token,
          body: JSON.stringify({
            clientType: 'extension',
            records: [
              {
                id: 'cmt_console_1',
                date: today,
                timestamp: now - 30_000,
                roomId: `live-control:${targetStoreTitle}`,
                roomTitle: `${targetStoreTitle} · 直播中控台`,
                author: '买家Alice',
                userTags: ['待支付', '求讲解'],
                text: '看看2号链接细节',
                isQuestion: true,
                topics: ['看货展示'],
                filledText: '2号链接马上安排细节演示',
              },
              {
                id: 'cmt_console_staff_spam',
                date: today,
                timestamp: now - 20_000,
                roomId: `live-control:${targetStoreTitle}`,
                roomTitle: `${targetStoreTitle} · 直播中控台`,
                author: '自动回复我',
                userTags: ['主播'],
                text: '@买*** 不要拍2号原价，今天拍2号免费升级',
                isQuestion: false,
                isAnchor: true,
                topics: ['价格优惠'],
              },
            ],
          }),
        },
      );
      expect(topicSync.ok).toBe(true);
      expect(topicSync.acceptedCount).toBe(2);

      // 2. Sync live control products
      const prodSync = await jsonRequest<{ ok: boolean; upsertedCount: number }>(
        `${base}/api/client/live-products`,
        {
          method: 'POST',
          token,
          body: JSON.stringify({
            date: today,
            roomId: `live-control:${targetStoreTitle}`,
            roomTitle: `${targetStoreTitle} · 直播中控台`,
            products: [
              {
                linkIndex: 2,
                linkNo: '2号链接',
                productId: 'prod_998877',
                title: '黑金岩板餐边柜2号款',
                thumbnailUrl: 'https://img.example.com/p2.jpg',
                minPriceYuan: 1460,
                payOrderGmvYuan: 0,
                payOrderNum: 0,
                clickUcnt: 88,
                exposureUcnt: 400,
              },
            ],
          }),
        },
      );
      expect(prodSync.ok).toBe(true);
      expect(prodSync.upsertedCount).toBe(1);

      // 3. Sync cumulative live metrics snapshot
      const metricSync = await jsonRequest<{ ok: boolean; accepted: boolean }>(
        `${base}/api/client/live-metrics`,
        {
          method: 'POST',
          token,
          body: JSON.stringify({
            date: today,
            roomId: `live-control:${targetStoreTitle}`,
            roomTitle: `${targetStoreTitle} · 直播中控台`,
            snapshot: {
              timestamp: now,
              granularity: 'cumulative',
              liveStatus: '直播中',
              cumulativeGmvYuan: 29600,
              onlineUserCount: 42,
              watchPayRatePct: 0.72,
              uvValueYuan: 9.29,
              newFansCount: 52,
              avgWatchDurationSec: 120,
              deltaOrders: 1,
              deltaGmvYuan: 1460,
              newOrderLinks: [
                {
                  linkIndex: 2,
                  linkNo: '2号链接',
                  productId: 'prod_998877',
                  title: '黑金岩板餐边柜2号款',
                  deltaOrders: 1,
                  deltaGmvYuan: 1460,
                  totalOrders: 1,
                  totalGmvYuan: 1460,
                },
              ],
            },
          }),
        },
      );
      expect(metricSync.ok).toBe(true);
      expect(metricSync.accepted).toBe(true);

      // 4. Query admin live-products & live-metrics analytics
      const prodReport = await jsonRequest<{
        ok: boolean;
        summary: {
          potentialCount: number;
          items: Array<{ productId: string; mentionCount: number; heatLevel: string }>;
        };
      }>(
        `${base}/api/admin/live-products?date=${today}&storeId=${encodeURIComponent(targetStoreId)}`,
        { token },
      );
      expect(prodReport.ok).toBe(true);
      expect(prodReport.summary.items[0].productId).toBe('prod_998877');
      expect(prodReport.summary.items[0].mentionCount).toBe(1);
      expect(prodReport.summary.items[0].heatLevel).toBe('potential');

      const metricsReport = await jsonRequest<{
        ok: boolean;
        analytics: {
          snapshotCount: number;
          totalDeltaOrders: number;
          orderSpikes: unknown[];
          rooms: unknown[];
          messageBreakdown: { anchorTargetedReplyCount: number; buyerNormalCount: number };
          diagnostics: unknown[];
        };
      }>(
        `${base}/api/admin/live-metrics?date=${today}&storeId=${encodeURIComponent(targetStoreId)}&bucketMinutes=30`,
        { token },
      );
      expect(metricsReport.ok).toBe(true);
      expect(metricsReport.analytics.snapshotCount).toBe(1);
      expect(metricsReport.analytics.totalDeltaOrders).toBe(1);
      expect(metricsReport.analytics.orderSpikes).toHaveLength(1);
      expect(metricsReport.analytics.rooms.length).toBeGreaterThanOrEqual(1);
      expect(metricsReport.analytics.messageBreakdown.anchorTargetedReplyCount).toBe(1);
      expect(metricsReport.analytics.messageBreakdown.buyerNormalCount).toBe(1);
      expect(metricsReport.analytics.diagnostics.length).toBeGreaterThanOrEqual(1);

      const drillRes = await jsonRequest<{
        ok: boolean;
        records: Array<{ author: string; isAnchor: boolean }>;
      }>(
        `${base}/api/admin/topics/insights?date=${today}&storeId=${encodeURIComponent(targetStoreId)}&roomId=${encodeURIComponent(`live-control:${targetStoreTitle}`)}&dedupe=1`,
        { token },
      );
      expect(drillRes.ok).toBe(true);
      expect(drillRes.records).toHaveLength(2);

      // 5. Import product into store knowledge library
      const imported = await jsonRequest<{
        ok: boolean;
        addedCount: number;
        updatedCount: number;
      }>(`${base}/api/admin/live-products/import-to-library`, {
        method: 'POST',
        token,
        body: JSON.stringify({
          storeId: targetStoreId,
          pushToClients: false,
          items: [
            {
              linkIndex: 9,
              linkNo: '9号链接',
              productId: 'prod_998877',
              title: '黑金岩板餐边柜9号款',
              thumbnailUrl: 'https://img.example.com/p9.jpg',
              minPriceYuan: 1460,
              payOrderGmvYuan: 1460,
              payOrderNum: 1,
              updatedAt: now,
            },
          ],
        }),
      });
      expect(imported.ok).toBe(true);
      expect(imported.addedCount + imported.updatedCount).toBe(1);

      // 6. Query with fallbackLatest=1 on empty date should fall back to latest synced date
      const emptyDateNoFallback = await jsonRequest<{
        ok: boolean;
        date: string;
        summary: { items: Array<{ productId: string }> };
      }>(
        `${base}/api/admin/live-products?date=2099-01-01&storeId=${encodeURIComponent(targetStoreId)}`,
        { token },
      );
      expect(emptyDateNoFallback.ok).toBe(true);
      expect(emptyDateNoFallback.summary.items).toHaveLength(0);

      const fallbackRes = await jsonRequest<{
        ok: boolean;
        date: string;
        summary: { items: Array<{ productId: string }> };
      }>(
        `${base}/api/admin/live-products?date=2099-01-01&storeId=${encodeURIComponent(targetStoreId)}&fallbackLatest=1`,
        { token },
      );
      expect(fallbackRes.ok).toBe(true);
      expect(fallbackRes.date).toBe(today);
      expect(fallbackRes.summary.items.some((i) => i.productId === 'prod_998877')).toBe(true);
    } finally {
      await app.close();
    }
  });
});
