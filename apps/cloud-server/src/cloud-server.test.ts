import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  formatDateKey,
  type CloudOnlineOperator,
  type CloudTopicRecord,
  type ConfigBundlePackage,
  type LiveAutomationConfig,
} from '@douyin-assistant/shared';
import { createCloudServer } from './index.js';
import { CloudDataStore } from './store.js';

function extractZipEntryText(zipBuffer: Buffer, targetPath: string): string | null {
  let offset = 0;
  while (offset + 30 <= zipBuffer.length) {
    const sig = zipBuffer.readUInt32LE(offset);
    if (sig !== 0x04034b50) break;
    const method = zipBuffer.readUInt16LE(offset + 8);
    const compressedSize = zipBuffer.readUInt32LE(offset + 18);
    const nameLen = zipBuffer.readUInt16LE(offset + 26);
    const extraLen = zipBuffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const name = zipBuffer.subarray(nameStart, nameStart + nameLen).toString('utf8');
    const dataStart = nameStart + nameLen + extraLen;
    const payload = zipBuffer.subarray(dataStart, dataStart + compressedSize);
    if (name === targetPath) {
      const raw = method === 8 ? inflateRawSync(payload) : payload;
      return raw.toString('utf8');
    }
    offset = dataStart + compressedSize;
  }
  return null;
}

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

      const pingBody = JSON.stringify({ zen: 'Keep it logically awesome.' });
      const pingSig = `sha256=${createHmac('sha256', secret).update(pingBody).digest('hex')}`;
      const pingRes = await fetch(`${base}/api/deploy/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-github-event': 'ping',
          'x-hub-signature-256': pingSig,
        },
        body: pingBody,
      });
      expect(pingRes.status).toBe(200);
      const pingData = (await pingRes.json()) as { ok: boolean; pong?: boolean };
      expect(pingData.ok).toBe(true);
      expect(pingData.pong).toBe(true);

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

  it('retains unlimited AI analyses, unlimited append-only JSONL live metrics with legacy compat, and multi-session product totals', () => {
    const tempRoot = mkdtempSync(resolve(tmpdir(), 'jjzl-durability-test-'));
    cleanupDirs.push(tempRoot);
    const dataDir = resolve(tempRoot, 'cloud-data');

    // Pre-seed legacy live-metrics JSON array before constructing store
    const legacyDate = '2026-12-10';
    mkdirSync(resolve(dataDir, 'live-metrics'), { recursive: true });
    writeFileSync(
      resolve(dataDir, 'live-metrics', `live-metrics-${legacyDate}.json`),
      JSON.stringify([
        {
          id: 'lm_legacy_1',
          date: legacyDate,
          timestamp: 1797000000000,
          roomId: 'room_legacy',
          roomTitle: '历史兼容直播间',
          storeId: 'store_legacy',
          granularity: 'cumulative',
          cumulativeGmvYuan: 5000,
          onlineUserCount: 25,
          watchPayRatePct: 0.65,
          uvValueYuan: 6.2,
          newFansCount: 10,
          avgWatchDurationSec: 95,
        },
      ]),
    );

    const store = new CloudDataStore(dataDir, {
      jwtSecret: 'test-secret-that-is-long-enough-111111',
      adminPassword: 'admin-test-pass',
    });

    // 1. Save 45 AI analyses — none should be dropped
    for (let i = 1; i <= 45; i += 1) {
      store.saveAiAnalysis({
        id: `ai_${i}`,
        createdAt: 1797000000000 + i * 1000,
        createdBy: 'admin',
        model: 'test-model',
        scope: 'both',
        sourceRecordCount: 100 + i,
        sourceQuestionCount: 50 + i,
        summary: `分析摘要 ${i}`,
        buyerPainPoints: [],
        suggestedFaqs: [],
        suggestedWarmups: [],
        improvedReplies: [],
      });
    }
    expect(store.listAiAnalyses()).toHaveLength(45);

    const reloadedStore = new CloudDataStore(dataDir, {
      jwtSecret: 'test-secret-that-is-long-enough-111111',
      adminPassword: 'admin-test-pass',
    });
    expect(reloadedStore.listAiAnalyses()).toHaveLength(45);

    // 2. Append live-metrics alongside legacy date and verify >4000 records retained in JSONL
    const appendedLegacy = reloadedStore.appendLiveMetricsSnapshot({
      id: 'lm_new_on_legacy_date',
      date: legacyDate,
      timestamp: 1797000120000,
      roomId: 'room_legacy',
      roomTitle: '历史兼容直播间',
      storeId: 'store_legacy',
      granularity: 'cumulative',
      cumulativeGmvYuan: 6500,
      onlineUserCount: 30,
      watchPayRatePct: 0.8,
      uvValueYuan: 7.4,
      newFansCount: 14,
      avgWatchDurationSec: 110,
    });
    expect(appendedLegacy.accepted).toBe(true);
    expect(appendedLegacy.record.deltaGmvYuan).toBe(1500);
    expect(reloadedStore.listLiveMetricsDates()).toContain(legacyDate);
    const mergedLegacy = reloadedStore.queryLiveMetrics({ date: legacyDate });
    expect(mergedLegacy).toHaveLength(2);
    expect(mergedLegacy.map((m) => m.id)).toEqual(['lm_legacy_1', 'lm_new_on_legacy_date']);

    const bulkDate = '2026-12-11';
    for (let i = 0; i < 4005; i += 1) {
      reloadedStore.appendLiveMetricsSnapshot({
        id: `lm_bulk_${i}`,
        date: bulkDate,
        timestamp: 1797100000000 + i * 60_000,
        roomId: 'room_bulk',
        roomTitle: '全天不裁剪直播间',
        storeId: 'store_bulk',
        granularity: 'cumulative',
        cumulativeGmvYuan: 100 + i,
        onlineUserCount: 20,
        watchPayRatePct: 0.5,
        uvValueYuan: 5,
        newFansCount: i,
        avgWatchDurationSec: 60,
      });
    }
    const bulkQueried = reloadedStore.queryLiveMetrics({ date: bulkDate });
    expect(bulkQueried).toHaveLength(4005);

    // 3. Same-day multi-session product reset accumulation without refund double-counting
    const t0 = 1797500000000;
    const prodDate = formatDateKey(t0);
    const baseProd = {
      id: 'prod_multi_1',
      date: prodDate,
      linkIndex: 1,
      linkNo: '1号链接',
      productId: 'p_1001',
      title: '实木餐边柜1号',
      thumbnailUrl: 'https://img.example.com/1.jpg',
      minPriceYuan: 1460,
      roomId: 'room_a',
      roomTitle: '敬杰直播间',
      storeId: 'store_jj',
      storeName: '敬杰家具旗舰店',
      updatedAt: t0,
    };

    // Session 1: 3 orders, ¥4380
    reloadedStore.upsertLiveProducts([
      {
        ...baseProd,
        payOrderNum: 3,
        payOrderGmvYuan: 4380,
        exposureUcnt: 500,
        syncedAt: t0,
      },
    ]);
    // Same-session refund (exposure continues 500 -> 520): should drop to 2 orders / ¥2920 without reset
    reloadedStore.upsertLiveProducts([
      {
        ...baseProd,
        payOrderNum: 2,
        payOrderGmvYuan: 2920,
        exposureUcnt: 520,
        syncedAt: t0 + 120_000,
      },
    ]);
    let dayProds = reloadedStore.queryLiveProducts({ date: prodDate, storeId: 'store_jj' });
    expect(dayProds[0].sessionCount).toBe(1);
    expect(dayProds[0].payOrderGmvYuan).toBe(2920);
    expect(dayProds[0].payOrderNum).toBe(2);

    // Session 2 restart 5 min later: platform counters reset to 0
    reloadedStore.upsertLiveProducts([
      {
        ...baseProd,
        payOrderNum: 0,
        payOrderGmvYuan: 0,
        exposureUcnt: 5,
        syncedAt: t0 + 420_000,
      },
    ]);
    dayProds = reloadedStore.queryLiveProducts({ date: prodDate, storeId: 'store_jj' });
    expect(dayProds[0].sessionCount).toBe(2);
    expect(dayProds[0].priorSessionsGmvYuan).toBe(2920);
    expect(dayProds[0].payOrderGmvYuan).toBe(2920);
    expect(dayProds[0].payOrderNum).toBe(2);

    // Session 2 sells 1 new order: total should accumulate to 3 orders / ¥4380
    reloadedStore.upsertLiveProducts([
      {
        ...baseProd,
        payOrderNum: 1,
        payOrderGmvYuan: 1460,
        exposureUcnt: 100,
        syncedAt: t0 + 480_000,
      },
    ]);
    dayProds = reloadedStore.queryLiveProducts({ date: prodDate, storeId: 'store_jj' });
    expect(dayProds[0].sessionCount).toBe(2);
    expect(dayProds[0].priorSessionsGmvYuan).toBe(2920);
    expect(dayProds[0].currentSessionRawGmvYuan).toBe(1460);
    expect(dayProds[0].payOrderGmvYuan).toBe(4380);
    expect(dayProds[0].payOrderNum).toBe(3);

    const historyPath = resolve(dataDir, 'live-products', `live-products-history-${prodDate}.jsonl`);
    const historyLines = readFileSync(historyPath, 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { reason: string });
    expect(historyLines.some((entry) => entry.reason === 'session_reset')).toBe(true);
    expect(historyLines.some((entry) => entry.reason === 'order_delta')).toBe(true);
  });

  it('exposes storage summary and full backup zip download to admins while excluding secret.key', async () => {
    const tempRoot = mkdtempSync(resolve(tmpdir(), 'jjzl-backup-test-'));
    cleanupDirs.push(tempRoot);
    const dataDir = resolve(tempRoot, 'cloud-data');
    const app = createCloudServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      adminDistDir: resolve(tempRoot, 'admin-dist'),
      extensionDistDir: resolve(tempRoot, 'ext-dist'),
      adminPassword: 'admin-test-pass',
    });
    const { port } = await app.start();
    const base = `http://127.0.0.1:${port}`;
    try {
      // Plant a transient tmp file to confirm exclusion alongside secret.key
      writeFileSync(resolve(dataDir, 'users.json.tmp-999-1'), 'temp-ignored');

      const unauthSummary = await fetch(`${base}/api/admin/backup/summary`);
      expect(unauthSummary.status).toBe(401);

      const adminLogin = await jsonRequest<{ ok: boolean; token: string }>(`${base}/api/auth/login`, {
        method: 'POST',
        body: JSON.stringify({ username: 'admin', password: 'admin-test-pass' }),
      });
      const adminToken = adminLogin.token;

      // Create an operator account and confirm operator receives 403
      const createdOp = await jsonRequest<{ ok: boolean }>(`${base}/api/admin/users`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          username: 'op_backup_test',
          password: 'op-pass-1234',
          displayName: '测试员工',
          role: 'operator',
        }),
      });
      expect(createdOp.ok).toBe(true);
      const opLogin = await jsonRequest<{ ok: boolean; token: string }>(`${base}/api/auth/login`, {
        method: 'POST',
        body: JSON.stringify({ username: 'op_backup_test', password: 'op-pass-1234' }),
      });
      const opForbidden = await fetch(`${base}/api/admin/backup/summary`, {
        headers: { Authorization: `Bearer ${opLogin.token}` },
      });
      expect(opForbidden.status).toBe(403);
      const opDownloadForbidden = await fetch(
        `${base}/api/admin/backup/download?token=${encodeURIComponent(opLogin.token)}`,
      );
      expect(opDownloadForbidden.status).toBe(403);

      const summaryRes = await jsonRequest<{
        ok: boolean;
        summary: {
          totalFiles: number;
          totalBytes: number;
          aiAnalysesCount: number;
          usersCount: number;
        };
      }>(`${base}/api/admin/backup/summary`, { token: adminToken });
      expect(summaryRes.ok).toBe(true);
      expect(summaryRes.summary.totalFiles).toBeGreaterThanOrEqual(2);
      expect(summaryRes.summary.totalBytes).toBeGreaterThan(0);
      expect(summaryRes.summary.usersCount).toBe(2);

      // Test Bearer header download and ?token= query download
      for (const resp of [
        await fetch(`${base}/api/admin/backup/download`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        }),
        await fetch(
          `${base}/api/admin/backup/download?token=${encodeURIComponent(adminToken)}`,
        ),
      ]) {
        expect(resp.status).toBe(200);
        expect(resp.headers.get('content-type')).toContain('application/zip');
        const zipBuf = Buffer.from(await resp.arrayBuffer());
        expect(zipBuf.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(true);

        const entryNames: string[] = [];
        let pos = 0;
        while (pos + 30 <= zipBuf.length && zipBuf.readUInt32LE(pos) === 0x04034b50) {
          const compressedSize = zipBuf.readUInt32LE(pos + 18);
          const nameLen = zipBuf.readUInt16LE(pos + 26);
          const extraLen = zipBuf.readUInt16LE(pos + 28);
          const name = zipBuf.subarray(pos + 30, pos + 30 + nameLen).toString('utf8');
          entryNames.push(name);
          pos += 30 + nameLen + extraLen + compressedSize;
        }
        expect(entryNames).toContain('BACKUP_README.txt');
        expect(entryNames).toContain('cloud-data/users.json');
        expect(entryNames.some((n) => n.endsWith('secret.key'))).toBe(false);
        expect(entryNames.some((n) => n.includes('.tmp-'))).toBe(false);
      }
    } finally {
      await app.close();
    }
  });

  it('persists lastPushMode in bootstrap and auto-pushes missed overwrite updates on outdated WS heartbeat', async () => {
    const tempRoot = mkdtempSync(resolve(tmpdir(), 'jjzl-sync-catchup-test-'));
    cleanupDirs.push(tempRoot);
    const dataDir = resolve(tempRoot, 'data');
    const app = createCloudServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      adminDistDir: resolve(tempRoot, 'admin-dist'),
      extensionDistDir: resolve(tempRoot, 'ext-dist'),
      jwtSecret: 'test-secret-that-is-long-enough-777888',
      adminPassword: 'admin-test-pass',
    });
    const { port } = await app.start();
    const base = `http://127.0.0.1:${port}`;
    try {
      const adminLogin = await jsonRequest<{ ok: boolean; token: string }>(`${base}/api/auth/login`, {
        method: 'POST',
        body: JSON.stringify({ username: 'admin', password: 'admin-test-pass' }),
      });
      const adminToken = adminLogin.token;

      await jsonRequest(`${base}/api/admin/users`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          username: 'op_sync_test',
          password: 'op-pass-1234',
          displayName: '同步员工',
          role: 'operator',
        }),
      });
      const opLogin = await jsonRequest<{ ok: boolean; token: string }>(`${base}/api/auth/login`, {
        method: 'POST',
        body: JSON.stringify({ username: 'op_sync_test', password: 'op-pass-1234' }),
      });

      const cfgRes = await jsonRequest<{ ok: boolean; state: Record<string, unknown> }>(
        `${base}/api/admin/config`,
        { token: adminToken },
      );
      expect(cfgRes.ok).toBe(true);

      const newWarmups = [
        { id: 'w_sync_1', category: '尺寸对比', text: '精准下发暖场1号', enabled: true },
        { id: 'w_sync_2', category: '材质工艺', text: '精准下发暖场2号', enabled: true },
      ];
      const saveRes = await jsonRequest<{ ok: boolean; configVersion: number }>(
        `${base}/api/admin/config`,
        {
          method: 'PUT',
          token: adminToken,
          body: JSON.stringify({
            state: { ...cfgRes.state, warmups: newWarmups },
            pushImmediately: true,
            pushSections: ['warmups', 'stores'],
            pushMode: 'overwrite',
          }),
        },
      );
      expect(saveRes.ok).toBe(true);
      expect(saveRes.configVersion).toBeGreaterThanOrEqual(2);

      const bootRes = await jsonRequest<{
        ok: boolean;
        configVersion: number;
        mode?: string;
        bundle: ConfigBundlePackage;
      }>(`${base}/api/client/bootstrap`, { token: opLogin.token });
      expect(bootRes.ok).toBe(true);
      expect(bootRes.mode).toBe('overwrite');
      expect(bootRes.bundle.data.warmups).toHaveLength(2);

      // Connect WS and send outdated heartbeat configVersion -> expect automatic REMOTE_CONFIG_PUSH catch-up
      const ws = new WebSocket(
        `${base.replace(/^http/, 'ws')}/ws/cloud?clientType=extension&token=${encodeURIComponent(opLogin.token)}`,
      );
      await new Promise<void>((resolveOpen, rejectOpen) => {
        ws.once('open', () => resolveOpen());
        ws.once('error', rejectOpen);
      });
      const pushPromise = new Promise<{
        type: string;
        payload: { configVersion: number; mode: string; bundle: ConfigBundlePackage };
      }>((resolvePush) => {
        ws.on('message', (raw) => {
          const msg = JSON.parse(String(raw)) as {
            type: string;
            payload: { configVersion: number; mode: string; bundle: ConfigBundlePackage };
          };
          if (msg.type === 'REMOTE_CONFIG_PUSH') {
            resolvePush(msg);
          }
        });
      });

      ws.send(
        JSON.stringify({
          type: 'CLIENT_HEARTBEAT',
          payload: {
            clientType: 'extension',
            roomId: 'room_1',
            roomTitle: '测试直播间',
            storeName: '敬杰家具旗舰店',
            roleMode: 'dual',
            idleSeconds: 5,
            configVersion: 1,
            sessionOps: 0,
            sessionWarmups: 0,
            sessionReplies: 0,
          },
        }),
      );

      const catchup = await pushPromise;
      expect(catchup.type).toBe('REMOTE_CONFIG_PUSH');
      expect(catchup.payload.mode).toBe('overwrite');
      expect(catchup.payload.configVersion).toBe(bootRes.configVersion);
      expect(catchup.payload.bundle.data.warmups).toHaveLength(2);
      ws.close();
    } finally {
      await app.close();
    }
  });

  it('persists custom product field quick tags independently without bumping team configVersion or requiring extension changes', async () => {
    const tempRoot = mkdtempSync(resolve(tmpdir(), 'jjzl-quick-tags-test-'));
    cleanupDirs.push(tempRoot);
    const dataDir = resolve(tempRoot, 'data');

    const startServer = async () => {
      const app = createCloudServer({
        host: '127.0.0.1',
        port: 0,
        dataDir,
        adminDistDir: resolve(tempRoot, 'admin-dist'),
        extensionDistDir: resolve(tempRoot, 'ext-dist'),
        adminPassword: 'admin-test-pass',
      });
      const { port } = await app.start();
      return { app, base: `http://127.0.0.1:${port}` };
    };

    const s1 = await startServer();
    try {
      const unauth = await fetch(`${s1.base}/api/admin/product-quick-tags`);
      expect(unauth.status).toBe(401);

      const adminLogin = await jsonRequest<{ ok: boolean; token: string }>(
        `${s1.base}/api/auth/login`,
        {
          method: 'POST',
          body: JSON.stringify({ username: 'admin', password: 'admin-test-pass' }),
        },
      );
      const token = adminLogin.token;

      // Record baseline teamConfig version to verify quick-tag updates do not alter plugin configVersion
      const cfgBefore = await jsonRequest<{ ok: boolean; configVersion: number }>(
        `${s1.base}/api/admin/config`,
        { token },
      );

      // Verify curated defaults requested by store operations
      const initial = await jsonRequest<{
        ok: boolean;
        tags: Record<string, string[]>;
        defaults: Record<string, string[]>;
      }>(`${s1.base}/api/admin/product-quick-tags`, { token });
      expect(initial.ok).toBe(true);
      expect(initial.tags.shipFrom).toEqual(
        expect.arrayContaining(['广东佛山仓直发', '江西仓库直发', '河北仓库直发']),
      );
      expect(initial.tags.shipTime).toEqual(
        expect.arrayContaining([
          '48小时内发货',
          '72小时内发货',
          '现货直发',
          '根据下单顺序排单发货',
          '预售款式出货后先发货',
        ]),
      );
      expect(initial.tags.afterSales).toEqual(
        expect.arrayContaining(['质保三年', '质保五年', '质保十年', '签收破损免费补发']),
      );
      expect(initial.tags.material).toContain('进口实木材质+环保水性漆');
      expect(initial.tags.shippingInfo).toEqual(
        expect.arrayContaining([
          '快递物流送货上楼，送货送到家',
          '快递物流送货上楼',
          '送货送到家',
        ]),
      );

      // Invalid resetField is rejected
      const badReset = await fetch(`${s1.base}/api/admin/product-quick-tags`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ resetField: 'unknown_field' }),
      });
      expect(badReset.status).toBe(400);

      // Update shipFrom & afterSales with duplicates/whitespace to verify sanitization
      const saved = await jsonRequest<{
        ok: boolean;
        tags: Record<string, string[]>;
      }>(`${s1.base}/api/admin/product-quick-tags`, {
        method: 'PUT',
        token,
        body: JSON.stringify({
          tags: {
            shipFrom: ['  浙江嘉兴仓直发 ', '广东佛山仓直发', '浙江嘉兴仓直发', ''],
            afterSales: ['终身维护五金配件', '质保五年'],
          },
        }),
      });
      expect(saved.ok).toBe(true);
      expect(saved.tags.shipFrom).toEqual(['浙江嘉兴仓直发', '广东佛山仓直发']);
      expect(saved.tags.afterSales).toEqual(['终身维护五金配件', '质保五年']);

      // teamConfig version remains unchanged
      const cfgAfter = await jsonRequest<{ ok: boolean; configVersion: number }>(
        `${s1.base}/api/admin/config`,
        { token },
      );
      expect(cfgAfter.configVersion).toBe(cfgBefore.configVersion);
    } finally {
      await s1.app.close();
    }

    // Restart server against same dataDir and verify persistence + field/full resets
    const s2 = await startServer();
    try {
      const adminLogin2 = await jsonRequest<{ ok: boolean; token: string }>(
        `${s2.base}/api/auth/login`,
        {
          method: 'POST',
          body: JSON.stringify({ username: 'admin', password: 'admin-test-pass' }),
        },
      );
      const token2 = adminLogin2.token;

      const reloaded = await jsonRequest<{
        ok: boolean;
        tags: Record<string, string[]>;
        defaults: Record<string, string[]>;
      }>(`${s2.base}/api/admin/product-quick-tags`, { token: token2 });
      expect(reloaded.tags.shipFrom).toEqual(['浙江嘉兴仓直发', '广东佛山仓直发']);
      expect(reloaded.tags.afterSales).toEqual(['终身维护五金配件', '质保五年']);

      // Reset only shipFrom -> preserves custom afterSales
      const fieldReset = await jsonRequest<{
        ok: boolean;
        tags: Record<string, string[]>;
      }>(`${s2.base}/api/admin/product-quick-tags`, {
        method: 'PUT',
        token: token2,
        body: JSON.stringify({ resetField: 'shipFrom' }),
      });
      expect(fieldReset.tags.shipFrom).toEqual(reloaded.defaults.shipFrom);
      expect(fieldReset.tags.afterSales).toEqual(['终身维护五金配件', '质保五年']);

      // Full reset restores everything
      const fullReset = await jsonRequest<{
        ok: boolean;
        tags: Record<string, string[]>;
      }>(`${s2.base}/api/admin/product-quick-tags`, {
        method: 'PUT',
        token: token2,
        body: JSON.stringify({ reset: true }),
      });
      expect(fullReset.tags.afterSales).toEqual(reloaded.defaults.afterSales);
    } finally {
      await s2.app.close();
    }
  });

  it('persists client-submitted AI correction memories per store and returns synced live products via GET /api/client/live-products', async () => {
    const tempRoot = mkdtempSync(resolve(tmpdir(), 'jjzl-ai-memory-test-'));
    cleanupDirs.push(tempRoot);
    const dataDir = resolve(tempRoot, 'data');

    const startServer = async () => {
      const app = createCloudServer({
        host: '127.0.0.1',
        port: 0,
        dataDir,
        adminDistDir: resolve(tempRoot, 'admin-dist'),
        extensionDistDir: resolve(tempRoot, 'ext-dist'),
        jwtSecret: 'test-secret-that-is-long-enough-777777',
        adminPassword: 'admin-test-pass',
      });
      const { port } = await app.start();
      return { app, base: `http://127.0.0.1:${port}` };
    };

    const s1 = await startServer();
    let targetStoreId = '';
    const today = formatDateKey();
    try {
      const login = await jsonRequest<{ ok: boolean; token: string }>(`${s1.base}/api/auth/login`, {
        method: 'POST',
        body: JSON.stringify({ username: 'admin', password: 'admin-test-pass' }),
      });
      const token = login.token;

      const cfgBefore = await jsonRequest<{
        ok: boolean;
        configVersion: number;
        state: {
          activeStoreId: string;
          stores: Array<{ id: string; name: string }>;
        };
      }>(`${s1.base}/api/admin/config`, { token });
      targetStoreId = cfgBefore.state.stores[0].id;
      const targetStoreName = cfgBefore.state.stores[0].name;

      // 1. Submit AI correction memory from client endpoint
      const memSave = await jsonRequest<{
        ok: boolean;
        configVersion: number;
        item: { id: string; question: string; preferredAnswer: string };
      }>(`${s1.base}/api/client/ai-memory`, {
        method: 'POST',
        token,
        body: JSON.stringify({
          storeId: targetStoreId,
          memory: {
            kind: 'correction',
            question: '1号能自己装吗？',
            wrongAnswer: '需要自己按图纸安装',
            preferredAnswer: '亲，1号整装发出，拆箱直接就能用不用自己装~',
          },
        }),
      });
      expect(memSave.ok).toBe(true);
      expect(memSave.configVersion).toBeGreaterThan(cfgBefore.configVersion);
      expect(memSave.item.preferredAnswer).toContain('拆箱直接就能用');

      // Updating the same question dedupes cleanly instead of duplicating
      await jsonRequest(`${s1.base}/api/client/ai-memory`, {
        method: 'POST',
        token,
        body: JSON.stringify({
          storeId: targetStoreId,
          memory: {
            kind: 'correction',
            question: '1号能自己装吗？',
            preferredAnswer: '亲，1号整装发货免安装，拆箱即用~',
          },
        }),
      });

      // 2. Sync live console products then fetch them via GET /api/client/live-products
      const prodSync = await jsonRequest<{ ok: boolean; upsertedCount: number }>(
        `${s1.base}/api/client/live-products`,
        {
          method: 'POST',
          token,
          body: JSON.stringify({
            date: today,
            roomId: `live:${targetStoreName}`,
            roomTitle: `${targetStoreName}的直播间`,
            storeName: targetStoreName,
            products: [
              {
                linkIndex: 5,
                linkNo: '5号链接',
                productId: 'p_500',
                title: '实木旋转镜衣帽架5号',
                minPriceYuan: 1680,
                payOrderGmvYuan: 3360,
                payOrderNum: 2,
              },
              {
                linkIndex: 1,
                linkNo: '1号链接',
                productId: 'p_100',
                title: '实木落地衣帽架1号',
                minPriceYuan: 980,
                payOrderGmvYuan: 1960,
                payOrderNum: 2,
              },
            ],
          }),
        },
      );
      expect(prodSync.ok).toBe(true);
      expect(prodSync.upsertedCount).toBe(2);

      const clientProds = await jsonRequest<{
        ok: boolean;
        date: string;
        products: Array<{ linkIndex: number; linkNo: string; productId: string }>;
      }>(
        `${s1.base}/api/client/live-products?date=${encodeURIComponent(today)}&storeId=${encodeURIComponent(targetStoreId)}`,
        { token },
      );
      expect(clientProds.ok).toBe(true);
      expect(clientProds.products.map((p) => p.linkIndex)).toEqual([1, 5]);
    } finally {
      await s1.app.close();
    }

    // Verify AI memory persisted across server restart
    const s2 = await startServer();
    try {
      const login2 = await jsonRequest<{ ok: boolean; token: string }>(`${s2.base}/api/auth/login`, {
        method: 'POST',
        body: JSON.stringify({ username: 'admin', password: 'admin-test-pass' }),
      });
      const reloaded = await jsonRequest<{
        ok: boolean;
        state: {
          llmConfig: { aiMemories?: Array<{ question: string; preferredAnswer: string }> };
          stores: Array<{
            id: string;
            llmOverride?: { aiMemories?: Array<{ question: string; preferredAnswer: string }> };
          }>;
        };
      }>(`${s2.base}/api/admin/config`, { token: login2.token });
      const targetStore = reloaded.state.stores.find((st) => st.id === targetStoreId);
      const savedMems =
        targetStore?.llmOverride?.aiMemories || reloaded.state.llmConfig.aiMemories || [];
      expect(savedMems).toHaveLength(1);
      expect(savedMems[0].preferredAnswer).toBe('亲，1号整装发货免安装，拆箱即用~');
    } finally {
      await s2.app.close();
    }
  });

  it('auto-migrates legacy built-in warmups on startup, captures unmasked warmup accounts, and excludes them from insights/products/metrics', async () => {
    const tempRoot = mkdtempSync(resolve(tmpdir(), 'jjzl-warmup-filter-test-'));
    cleanupDirs.push(tempRoot);
    const dataDir = resolve(tempRoot, 'data');
    mkdirSync(dataDir, { recursive: true });

    const legacyWarmupA = '岩板挺重的，如果快递途中不小心压裂了包不包赔、能不能免费补发？';
    const legacyWarmupB =
      '主播能拉近镜头对比一下不锈钢真空电镀杆和马鞍皮缝线的细节吗？想看看质感~';
    const customWarmup = '我家电梯门宽70cm能进吗';
    const { createDefaultStateBundle } = await import('@douyin-assistant/shared');
    const seedState = createDefaultStateBundle();
    seedState.warmups = [
      { id: 'leg_a', text: legacyWarmupA, category: '售后保障', enabled: true },
      { id: 'leg_b', text: legacyWarmupB, category: '材质工艺', enabled: true },
      { id: 'cust_1', text: customWarmup, category: '物流配送', enabled: true },
    ];
    seedState.stores = seedState.stores.map((store, idx) =>
      idx === 0 ? { ...store, warmups: [...seedState.warmups] } : store,
    );

    writeFileSync(
      resolve(dataDir, 'team-config.json'),
      JSON.stringify(
        {
          configVersion: 12,
          updatedAt: Date.now() - 60_000,
          updatedBy: 'legacy-seed',
          state: seedState,
        },
        null,
        2,
      ),
      'utf8',
    );
    mkdirSync(resolve(dataDir, 'topics'), { recursive: true });
    writeFileSync(
      resolve(dataDir, 'topics', 'topics-2026-12-15.jsonl'),
      `${JSON.stringify({
        id: 'hist_legacy_warmup_1',
        date: '2026-12-15',
        timestamp: Date.now() - 86_400_000,
        roomId: 'live:legacy',
        roomTitle: '敬杰家具旗舰店的直播间',
        operatorId: 'op_legacy',
        operatorName: '老运营',
        author: '历史己方小号',
        text: legacyWarmupA,
        topics: ['售后保障'],
        isQuestion: true,
      })}\n`,
      'utf8',
    );

    const app = createCloudServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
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

      // 1. Legacy verbose built-in warmups were automatically migrated on startup
      const cfg = await jsonRequest<{
        ok: boolean;
        configVersion: number;
        state: {
          warmups: Array<{ text: string }>;
          filterConfig: { warmupAccountNicknames?: string[] };
          stores: Array<{
            id: string;
            name: string;
            warmups: Array<{ text: string }>;
          }>;
        };
      }>(`${base}/api/admin/config`, { token });
      expect(cfg.configVersion).toBeGreaterThan(12);
      expect(cfg.state.warmups.some((w) => w.text === legacyWarmupA)).toBe(false);
      expect(cfg.state.warmups.some((w) => w.text === legacyWarmupB)).toBe(false);
      expect(cfg.state.warmups.some((w) => w.text === customWarmup)).toBe(true);
      expect(cfg.state.filterConfig.warmupAccountNicknames).toContain('历史己方小号');

      const store = cfg.state.stores[0];
      const migratedWarmupText =
        store.warmups.find((w) => w.text !== customWarmup)?.text ||
        cfg.state.warmups.find((w) => w.text !== customWarmup)!.text;

      // 2. Upload topics: 芷萱家具 posts exact migrated warmup + follow-up; 阿***** posts real buyer question
      const today = formatDateKey();
      const baseTs = Date.now() - 30_000;
      const roomId = `live:${store.name}`;
      const upload = await jsonRequest<{
        ok: boolean;
        acceptedCount: number;
      }>(`${base}/api/client/topics`, {
        method: 'POST',
        token,
        body: JSON.stringify({
          records: [
            {
              id: 't_warmup_exact',
              date: today,
              timestamp: baseTs,
              roomId,
              roomTitle: `${store.name}的直播间`,
              storeId: store.id,
              storeName: store.name,
              author: '芷萱家具',
              text: migratedWarmupText,
              topics: ['售后保障'],
              isQuestion: true,
            },
            {
              id: 't_warmup_followup',
              date: today,
              timestamp: baseTs + 4000,
              roomId,
              roomTitle: `${store.name}的直播间`,
              storeId: store.id,
              storeName: store.name,
              author: '芷萱家具',
              text: '1号链接有现货吗',
              topics: ['其他咨询'],
              isQuestion: true,
            },
            {
              id: 't_real_buyer',
              date: today,
              timestamp: baseTs + 8000,
              roomId,
              roomTitle: `${store.name}的直播间`,
              storeId: store.id,
              storeName: store.name,
              author: '阿*****',
              text: '1号还有优惠吗',
              topics: ['价格优惠'],
              isQuestion: true,
            },
          ],
        }),
      });
      expect(upload.ok).toBe(true);
      expect(upload.acceptedCount).toBe(3);

      const cfgAfterUpload = await jsonRequest<{
        ok: boolean;
        state: { filterConfig: { warmupAccountNicknames?: string[] } };
      }>(`${base}/api/admin/config`, { token });
      expect(cfgAfterUpload.state.filterConfig.warmupAccountNicknames).toContain('芷萱家具');

      // 3. Insights exclude both 芷萱家具 messages from totalMessages, default records, buyer totals & unmatched questions
      const insightsRes = await jsonRequest<{
        ok: boolean;
        records: Array<{ author: string; text: string }>;
        insights: {
          totalMessages: number;
          normalBuyerMessageCount: number;
          totalQuestions: number;
          warmupAccountMessageCount?: number;
          unmatchedQuestions: Array<{ text: string }>;
        };
      }>(`${base}/api/admin/topics/insights?date=${encodeURIComponent(today)}`, { token });
      expect(insightsRes.insights.totalMessages).toBe(1);
      expect(insightsRes.insights.normalBuyerMessageCount).toBe(1);
      expect(insightsRes.insights.totalQuestions).toBe(1);
      expect(insightsRes.insights.warmupAccountMessageCount).toBe(2);
      expect(insightsRes.records).toHaveLength(1);
      expect(insightsRes.records[0].author).toBe('阿*****');
      expect(insightsRes.insights.unmatchedQuestions.map((q) => q.text)).toEqual([
        '1号还有优惠吗',
      ]);

      // Default CSV export also omits small-account messages; senderType=warmup surfaces them for audit
      const exportCsv = await fetch(
        `${base}/api/admin/topics/export?date=${encodeURIComponent(today)}`,
        { headers: { Authorization: `Bearer ${token}` } },
      ).then((r) => r.text());
      expect(exportCsv).toContain('1号还有优惠吗');
      expect(exportCsv).not.toContain('芷萱家具');

      const warmupAuditRes = await jsonRequest<{
        ok: boolean;
        records: Array<{ author: string }>;
      }>(`${base}/api/admin/topics/insights?date=${encodeURIComponent(today)}&senderType=warmup`, {
        token,
      });
      expect(warmupAuditRes.records).toHaveLength(2);
      expect(warmupAuditRes.records.every((r) => r.author === '芷萱家具')).toBe(true);

      // 4. Live product mentions & war-room metrics also exclude 芷萱家具
      await jsonRequest(`${base}/api/client/live-products`, {
        method: 'POST',
        token,
        body: JSON.stringify({
          date: today,
          roomId,
          roomTitle: `${store.name}的直播间`,
          storeName: store.name,
          products: [
            {
              linkIndex: 1,
              linkNo: '1号链接',
              productId: 'p_1',
              title: '1号衣帽架',
              minPriceYuan: 980,
              payOrderGmvYuan: 980,
              payOrderNum: 1,
            },
          ],
        }),
      });
      const prodsRes = await jsonRequest<{
        ok: boolean;
        summary: { items: Array<{ linkNo: string; mentionCount: number }> };
      }>(`${base}/api/admin/live-products?date=${encodeURIComponent(today)}`, { token });
      expect(prodsRes.summary.items[0].mentionCount).toBe(1);

      await jsonRequest(`${base}/api/client/live-metrics`, {
        method: 'POST',
        token,
        body: JSON.stringify({
          date: today,
          roomId,
          roomTitle: `${store.name}的直播间`,
          storeName: store.name,
          snapshot: {
            capturedAt: baseTs + 12_000,
            granularity: 'cumulative',
            cumulativeGmvYuan: 980,
            onlineUserCount: 22,
            watchPayRatePct: 0.8,
            uvValueYuan: 11,
            newFansCount: 6,
            avgWatchDurationSec: 80,
          },
        }),
      });
      const metricsRes = await jsonRequest<{
        ok: boolean;
        analytics: {
          messageBreakdown: {
            dedupedTotal: number;
            buyerNormalCount: number;
            buyerQuestionCount: number;
            warmupAccountCount?: number;
          };
        };
      }>(`${base}/api/admin/live-metrics?date=${encodeURIComponent(today)}`, { token });
      expect(metricsRes.analytics.messageBreakdown.dedupedTotal).toBe(1);
      expect(metricsRes.analytics.messageBreakdown.buyerNormalCount).toBe(1);
      expect(metricsRes.analytics.messageBreakdown.buyerQuestionCount).toBe(1);
      expect(metricsRes.analytics.messageBreakdown.warmupAccountCount).toBe(2);

      // 5. Client register & admin PUT /api/admin/warmup-accounts work cleanly
      const clientAdd = await jsonRequest<{
        ok: boolean;
        added: boolean;
        nicknames: string[];
      }>(`${base}/api/client/warmup-account`, {
        method: 'POST',
        token,
        body: JSON.stringify({ nickname: '自建测试暖场号' }),
      });
      expect(clientAdd.ok).toBe(true);
      expect(clientAdd.added).toBe(true);
      expect(clientAdd.nicknames).toContain('自建测试暖场号');

      const adminPut = await jsonRequest<{
        ok: boolean;
        nicknames: string[];
        configVersion: number;
      }>(`${base}/api/admin/warmup-accounts`, {
        method: 'PUT',
        token,
        body: JSON.stringify({ nicknames: ['芷萱家具', '手动测试暖场号'], pushToClients: false }),
      });
      expect(adminPut.ok).toBe(true);
      expect(adminPut.nicknames).toEqual(['芷萱家具', '手动测试暖场号']);

      // 6. Daily digest config, generation (strictly excluding 芷萱家具), and admin approval into store library
      const cfgPut = await jsonRequest<{
        ok: boolean;
        config: { enabled: boolean; runHour: number; maxWarmupCandidatesPerStore: number };
      }>(`${base}/api/admin/daily-digests/config`, {
        method: 'PUT',
        token,
        body: JSON.stringify({ enabled: true, runHour: 2, runMinute: 15, maxWarmupCandidatesPerStore: 10 }),
      });
      expect(cfgPut.ok).toBe(true);
      expect(cfgPut.config.runHour).toBe(2);
      expect(cfgPut.config.maxWarmupCandidatesPerStore).toBe(10);

      // Add a second distinct real buyer question for richer approval testing
      await jsonRequest(`${base}/api/client/topics`, {
        method: 'POST',
        token,
        body: JSON.stringify({
          records: [
            {
              id: 't_real_buyer_2',
              date: today,
              timestamp: baseTs + 20_000,
              roomId,
              roomTitle: `${store.name}的直播间`,
              storeId: store.id,
              storeName: store.name,
              author: '冰*****',
              text: '1号实木承重多少斤',
              topics: ['材质工艺'],
              isQuestion: true,
            },
          ],
        }),
      });

      const genRes = await jsonRequest<{
        ok: boolean;
        digest: {
          date: string;
          totalExcludedWarmupMessages: number;
          pendingWarmupCount: number;
          stores: Array<{
            storeId: string;
            excludedWarmupAccountCount: number;
            warmupCandidates: Array<{ id: string; text: string; status: string }>;
            faqCandidates: Array<{ id: string; question: string; status: string }>;
          }>;
        };
      }>(`${base}/api/admin/daily-digests/generate`, {
        method: 'POST',
        token,
        body: JSON.stringify({ date: today }),
      });
      expect(genRes.ok).toBe(true);
      expect(genRes.digest.totalExcludedWarmupMessages).toBe(2);
      const digestStore = genRes.digest.stores.find((s) => s.storeId === store.id)!;
      expect(digestStore.excludedWarmupAccountCount).toBe(2);
      expect(digestStore.warmupCandidates.some((w) => w.text.includes('1号链接有现货吗'))).toBe(false);
      expect(digestStore.warmupCandidates.length).toBeGreaterThanOrEqual(2);

      const acceptCand = digestStore.warmupCandidates[0];
      const dismissCand = digestStore.warmupCandidates[1];
      const faqCand = digestStore.faqCandidates[0];

      const decideRes = await jsonRequest<{
        ok: boolean;
        addedWarmupCount: number;
        addedFaqCount: number;
        totalPendingWarmups: number;
        digest: {
          stores: Array<{
            storeId: string;
            warmupCandidates: Array<{ id: string; status: string; text: string }>;
          }>;
        };
      }>(`${base}/api/admin/daily-digests/decide`, {
        method: 'POST',
        token,
        body: JSON.stringify({
          date: today,
          storeId: store.id,
          warmupActions: [
            { id: acceptCand.id, action: 'accept', text: `${acceptCand.text}？`, category: '精选热问' },
            { id: dismissCand.id, action: 'dismiss' },
          ],
          faqActions: faqCand
            ? [{ id: faqCand.id, action: 'accept', answer: '亲，1号承重200斤没问题，具体看小黄车参数~' }]
            : [],
          pushToClients: false,
        }),
      });
      expect(decideRes.ok).toBe(true);
      expect(decideRes.addedWarmupCount).toBe(1);
      expect(decideRes.addedFaqCount).toBe(faqCand ? 1 : 0);

      // Verify approved warmup & FAQ landed in that store's persisted library
      const cfgAfterApprove = await jsonRequest<{
        ok: boolean;
        state: {
          stores: Array<{
            id: string;
            warmups: Array<{ text: string }>;
            faqs: Array<{ question: string; answer: string }>;
          }>;
        };
      }>(`${base}/api/admin/config`, { token });
      const updatedStore = cfgAfterApprove.state.stores.find((s) => s.id === store.id)!;
      expect(updatedStore.warmups.some((w) => w.text === `${acceptCand.text}？`)).toBe(true);
      if (faqCand) {
        expect(
          updatedStore.faqs.some((f) => f.answer.includes('1号承重200斤')),
        ).toBe(true);
      }

      // Regenerating preserves accepted/dismissed decisions
      const regenRes = await jsonRequest<{
        ok: boolean;
        digest: {
          stores: Array<{
            storeId: string;
            warmupCandidates: Array<{ id: string; status: string }>;
          }>;
        };
      }>(`${base}/api/admin/daily-digests/generate`, {
        method: 'POST',
        token,
        body: JSON.stringify({ date: today }),
      });
      const regenStore = regenRes.digest.stores.find((s) => s.storeId === store.id)!;
      expect(regenStore.warmupCandidates.find((w) => w.id === acceptCand.id)?.status).toBe('accepted');
      expect(regenStore.warmupCandidates.find((w) => w.id === dismissCand.id)?.status).toBe('dismissed');
    } finally {
      await app.close();
    }
  });

  it('defaults push mode to incremental merge, supports disabling low-impact warmups, 10s quick-fill product, and webhook test notify', async () => {
    const tempRoot = mkdtempSync(resolve(tmpdir(), 'jjzl-v1120-test-'));
    cleanupDirs.push(tempRoot);
    // Capture Feishu/DingTalk/WeCom webhook payload via mock fetcher (passing SSRF public HTTPS check)
    const receivedWebhookBodies: Array<Record<string, unknown>> = [];
    const app = createCloudServer({
      host: '127.0.0.1',
      port: 0,
      dataDir: resolve(tempRoot, 'data'),
      adminDistDir: resolve(tempRoot, 'admin-dist'),
      extensionDistDir: resolve(tempRoot, 'ext-dist'),
      jwtSecret: 'test-secret-that-is-long-enough-v1120',
      adminPassword: 'admin-test-pass',
      dnsLookup: async () => [{ address: '110.242.68.66', family: 4 }],
      webhookFetcher: async (_url, init) => {
        if (typeof init.body === 'string') {
          receivedWebhookBodies.push(JSON.parse(init.body) as Record<string, unknown>);
        }
        return new Response(JSON.stringify({ code: 0, msg: 'ok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });
    const { port } = await app.start();
    const base = `http://127.0.0.1:${port}`;

    try {
      const login = await jsonRequest<{ ok: boolean; token: string }>(`${base}/api/auth/login`, {
        method: 'POST',
        body: JSON.stringify({ username: 'admin', password: 'admin-test-pass' }),
      });
      const token = login.token;

      // 1. Verify fresh server defaults bootstrap mode to incremental 'merge'
      const bootDefault = await jsonRequest<{ ok: boolean; mode?: string }>(
        `${base}/api/client/bootstrap`,
        { token },
      );
      expect(bootDefault.ok).toBe(true);
      expect(bootDefault.mode).toBe('merge');

      const cfgRes = await jsonRequest<{
        ok: boolean;
        state: {
          stores: Array<{
            id: string;
            name: string;
            warmups: Array<{ id: string; category: string; text: string; enabled: boolean }>;
            products: Array<{ id: string; linkNo: string }>;
          }>;
        };
      }>(`${base}/api/admin/config`, { token });
      const store = cfgRes.state.stores[0];
      const warmupToDisable = store.warmups[0];

      const today = formatDateKey();
      const baseTs = Date.now() - 120_000;
      await jsonRequest(`${base}/api/client/topics`, {
        method: 'POST',
        token,
        body: JSON.stringify({
          records: [
            {
              id: 'gap_q1',
              date: today,
              timestamp: baseTs,
              roomId: 'room_gap',
              roomTitle: `${store.name}直播间`,
              storeId: store.id,
              storeName: store.name,
              author: '买*****',
              text: '18号链接多大尺寸？什么材质？',
              topics: ['尺寸规格', '材质工艺'],
              isQuestion: true,
            },
            {
              id: 'gap_q2',
              date: today,
              timestamp: baseTs + 5_000,
              roomId: 'room_gap',
              roomTitle: `${store.name}直播间`,
              storeId: store.id,
              storeName: store.name,
              author: '客*****',
              text: '看看18号链接细节',
              topics: ['看货展示'],
              isQuestion: true,
            },
          ],
        }),
      });

      const genRes = await jsonRequest<{
        ok: boolean;
        digest: {
          stores: Array<{
            storeId: string;
            missingProductGaps?: Array<{ linkNo: string; linkIndex: number }>;
          }>;
        };
      }>(`${base}/api/admin/daily-digests/generate`, {
        method: 'POST',
        token,
        body: JSON.stringify({ date: today }),
      });
      expect(genRes.ok).toBe(true);
      const digestStore = genRes.digest.stores.find((s) => s.storeId === store.id)!;
      expect(digestStore.missingProductGaps?.some((g) => g.linkIndex === 18)).toBe(true);

      // 2. Disable a warmup via daily-digests/decide
      const disableRes = await jsonRequest<{ ok: boolean; disabledWarmupCount: number }>(
        `${base}/api/admin/daily-digests/decide`,
        {
          method: 'POST',
          token,
          body: JSON.stringify({
            date: today,
            storeId: store.id,
            disableWarmupIds: [warmupToDisable.id],
            pushToClients: false,
          }),
        },
      );
      expect(disableRes.ok).toBe(true);
      expect(disableRes.disabledWarmupCount).toBe(1);

      // 3. 10s quick-fill product clears the gap from refreshed digest
      const fillRes = await jsonRequest<{
        ok: boolean;
        created: boolean;
        digest?: {
          stores: Array<{
            storeId: string;
            missingProductGaps?: Array<{ linkIndex: number }>;
          }>;
        };
      }>(`${base}/api/admin/daily-digests/quick-fill-product`, {
        method: 'POST',
        token,
        body: JSON.stringify({
          date: today,
          storeId: store.id,
          linkNo: '18号链接',
          name: '18号实木落地衣帽架',
          dimensions: '长120cm×深40cm×高180cm',
          material: '进口白蜡木全实木+环保水性漆',
          colors: '胡桃色 / 原木色 / 白色',
          installationInfo: '整装发货免安装',
          shipFrom: '广东佛山仓直发',
          pushToClients: false,
        }),
      });
      expect(fillRes.ok).toBe(true);
      expect(fillRes.created).toBe(true);
      const refreshedStore = fillRes.digest?.stores.find((s) => s.storeId === store.id);
      expect(refreshedStore?.missingProductGaps?.some((g) => g.linkIndex === 18)).toBe(false);

      // 4. Test webhook notify delivers formatted payload to public HTTPS webhook URL
      const notifyRes = await jsonRequest<{
        ok: boolean;
        platform: string;
        config: { lastNotifyAt?: number; lastNotifyError?: string };
      }>(`${base}/api/admin/daily-digests/test-notify`, {
        method: 'POST',
        token,
        body: JSON.stringify({
          date: today,
          webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-v1120',
          webhookType: 'feishu',
          adminBaseUrl: 'http://42.194.206.191:3900',
        }),
      });
      expect(notifyRes.ok).toBe(true);
      expect(notifyRes.platform).toBe('feishu');
      expect(notifyRes.config.lastNotifyError || '').toBe('');
      expect(receivedWebhookBodies[0]?.msg_type).toBe('interactive');
    } finally {
      await app.close();
    }
  });

  it('normalizes liveAutomationConfig on save/import, includes liveAutomation in effective user bundle, and embeds it in preconfigured extension ZIP preconfig.json', async () => {
    const tempRoot = mkdtempSync(resolve(tmpdir(), 'jjzl-live-auto-test-'));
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
      dataDir: resolve(tempRoot, 'data'),
      adminDistDir: resolve(tempRoot, 'admin-dist'),
      extensionDistDir,
      jwtSecret: 'test-secret-that-is-long-enough-live-auto',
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

      const cfgRes = await jsonRequest<{
        ok: boolean;
        state: {
          activeStoreId: string;
          stores: Array<{
            id: string;
            name: string;
            liveAutomationConfig?: LiveAutomationConfig;
          }>;
        };
      }>(`${base}/api/admin/config`, { token: adminToken });
      expect(cfgRes.ok).toBe(true);
      const targetStore = cfgRes.state.stores[0];

      const createdUser = await jsonRequest<{ ok: boolean; user: { id: string } }>(
        `${base}/api/admin/users`,
        {
          method: 'POST',
          token: adminToken,
          body: JSON.stringify({
            username: 'auto_operator',
            password: 'pass1234',
            displayName: '自动化中控',
            role: 'operator',
            boundStoreId: targetStore.id,
          }),
        },
      );
      expect(createdUser.ok).toBe(true);

      const rawLiveAutomation = {
        dataPanel: {
          primaryMetric: 'gmv',
          secondaryMetrics: [
            'avg_watch_duration',
            'new_fans',
            'pay_users',
            'gpm',
            'qc_cost',
            'qc_roi_1h',
          ],
          defaultDetailTab: 'traffic',
          qianchuanAavid: '  1737597317264398  ',
          refreshIntervalSec: 1,
        },
        commentGroups: [
          {
            id: 'cg_promo',
            name: '主推逼单组',
            items: ['  拍下今天顺丰包邮发出  ', '', '   ', '1号链接现在有立减券'],
            updatedAt: 1700000000000,
          },
        ],
        autoComment: {
          persistent: true,
          intervalSec: 2,
          cycleIntervalSec: 3,
          order: 'sequential',
          activeGroupId: 'cg_promo',
          autoPinIndices: [1, 0, -2, 1],
        },
        explainCarousel: {
          persistent: true,
          singleMode: 'periodic',
          intervalSec: 10,
          durationSec: 9,
          autoPromptBoard: true,
          autoSendSellingPoint: true,
          autoPinSellingPoint: true,
          multiEnabled: true,
          order: 'sequential',
          loopRestart: true,
          selectionMode: 'by_index',
          selectedProductIds: [],
          selectedIndices: [1, 2, 4, 5],
          interleaveWithAiExplain: true,
        },
        autoLuckyBag: {
          persistent: false,
          intervalSec: 999,
          mode: 'multi_loop',
          maxConcurrent: 9,
        },
      };

      // Update store's liveAutomationConfig directly via PUT /api/admin/config
      const nextStores = cfgRes.state.stores.map((s) =>
        s.id === targetStore.id ? { ...s, liveAutomationConfig: rawLiveAutomation } : s,
      );
      const saved = await jsonRequest<{
        ok: boolean;
        state: {
          liveAutomationConfig?: LiveAutomationConfig;
          stores: Array<{ id: string; liveAutomationConfig?: LiveAutomationConfig }>;
        };
      }>(`${base}/api/admin/config`, {
        method: 'PUT',
        token: adminToken,
        body: JSON.stringify({
          state: {
            stores: nextStores,
          },
        }),
      });
      expect(saved.ok).toBe(true);
      const persistedStoreCfg = saved.state.stores.find(
        (s) => s.id === targetStore.id,
      )?.liveAutomationConfig;
      expect(persistedStoreCfg).toBeDefined();
      expect(persistedStoreCfg?.autoLuckyBag.maxConcurrent).toBe(2);
      expect(persistedStoreCfg?.autoLuckyBag.intervalSec).toBe(120);
      expect(persistedStoreCfg?.autoComment.intervalSec).toBe(5);
      expect(persistedStoreCfg?.autoComment.cycleIntervalSec).toBe(5);
      expect(persistedStoreCfg?.autoComment.autoPinIndices).toEqual([1]);
      expect(persistedStoreCfg?.dataPanel.refreshIntervalSec).toBe(3);
      expect(persistedStoreCfg?.dataPanel.qianchuanAavid).toBe('1737597317264398');
      expect(persistedStoreCfg?.explainCarousel.selectedIndices).toEqual([1, 2, 4, 5]);
      expect(persistedStoreCfg?.commentGroups[0]?.items).toEqual([
        '拍下今天顺丰包邮发出',
        '1号链接现在有立减券',
      ]);
      expect(saved.state.liveAutomationConfig?.autoLuckyBag.maxConcurrent).toBe(2);
      expect(saved.state.liveAutomationConfig?.dataPanel.qianchuanAavid).toBe('1737597317264398');

      // Verify buildEffectiveBundleForUser includes 'liveAutomation' with normalized payload
      const effective = app.store.buildEffectiveBundleForUser(createdUser.user.id, {
        includeApiKeys: false,
      });
      expect(effective.bundle.sections).toContain('liveAutomation');
      expect(effective.bundle.data.liveAutomationConfig?.autoLuckyBag.maxConcurrent).toBe(2);
      expect(effective.bundle.data.liveAutomationConfig?.dataPanel.qianchuanAavid).toBe(
        '1737597317264398',
      );
      expect(effective.bundle.data.liveAutomationConfig?.explainCarousel.selectedIndices).toEqual([
        1, 2, 4, 5,
      ]);
      expect(effective.bundle.data.liveAutomationConfig?.commentGroups[0]?.items).toEqual([
        '拍下今天顺丰包邮发出',
        '1号链接现在有立减券',
      ]);

      // Verify preconfigured extension ZIP embeds normalized liveAutomationConfig in preconfig.json
      const createdPkg = await jsonRequest<{
        ok: boolean;
        package: { id: string };
      }>(`${base}/api/admin/extension-packages`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          name: '中控自动化预配置包',
          userId: createdUser.user.id,
          storeId: targetStore.id,
          expiresInDays: 30,
        }),
      });
      expect(createdPkg.ok).toBe(true);

      const downloadResp = await fetch(
        `${base}/api/admin/extension-packages/${createdPkg.package.id}/download?token=${encodeURIComponent(adminToken)}`,
      );
      expect(downloadResp.status).toBe(200);
      const zipBuffer = Buffer.from(await downloadResp.arrayBuffer());
      const preconfigRaw = extractZipEntryText(zipBuffer, 'preconfig.json');
      expect(preconfigRaw).not.toBeNull();
      const preconfig = JSON.parse(preconfigRaw!) as {
        liveAutomationConfig?: LiveAutomationConfig;
      };
      expect(preconfig.liveAutomationConfig).toBeDefined();
      expect(preconfig.liveAutomationConfig?.autoLuckyBag.maxConcurrent).toBe(2);
      expect(preconfig.liveAutomationConfig?.dataPanel.qianchuanAavid).toBe('1737597317264398');
      expect(preconfig.liveAutomationConfig?.explainCarousel.selectedIndices).toEqual([1, 2, 4, 5]);
      expect(preconfig.liveAutomationConfig?.commentGroups[0]?.items).toEqual([
        '拍下今天顺丰包邮发出',
        '1号链接现在有立减券',
      ]);

      // Verify import-bundle path also normalizes liveAutomationConfig (maxConcurrent: 7 -> 2, empty lines stripped)
      const imported = await jsonRequest<{
        ok: boolean;
        state: {
          liveAutomationConfig?: LiveAutomationConfig;
          stores: Array<{ id: string; liveAutomationConfig?: LiveAutomationConfig }>;
        };
      }>(`${base}/api/admin/config/import-bundle`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          mode: 'overwrite',
          selectedSections: ['liveAutomation'],
          bundle: {
            bundleFormat: 'jjzl-douyin-assistant-bundle',
            bundleVersion: 1,
            appVersion: '1.1.21',
            exportedAt: Date.now(),
            includeApiKeys: false,
            sections: ['liveAutomation'],
            data: {
              liveAutomationConfig: {
                ...rawLiveAutomation,
                commentGroups: [
                  {
                    id: 'cg_import',
                    name: '导入测试组',
                    items: ['  导入有效话术  ', '   ', ''],
                    updatedAt: Date.now(),
                  },
                ],
                autoLuckyBag: {
                  persistent: true,
                  intervalSec: 0,
                  mode: 'multi_loop',
                  maxConcurrent: 7,
                },
              },
            },
          },
        }),
      });
      expect(imported.ok).toBe(true);
      expect(imported.state.liveAutomationConfig?.autoLuckyBag.maxConcurrent).toBe(2);
      expect(imported.state.liveAutomationConfig?.autoLuckyBag.intervalSec).toBe(1);
      expect(imported.state.liveAutomationConfig?.commentGroups[0]?.items).toEqual([
        '导入有效话术',
      ]);
      expect(
        imported.state.stores.find((s) => s.id === targetStore.id)?.liveAutomationConfig
          ?.autoLuckyBag.maxConcurrent,
      ).toBe(2);
    } finally {
      await app.close();
    }
  });

  it('exposes detectedQianchuanAavid and detectedQianchuanRoomId from CLIENT_HEARTBEAT on /api/admin/operators without mutating stored teamConfig', async () => {
    const tempRoot = mkdtempSync(resolve(tmpdir(), 'jjzl-qc-heartbeat-test-'));
    cleanupDirs.push(tempRoot);
    const app = createCloudServer({
      host: '127.0.0.1',
      port: 0,
      dataDir: resolve(tempRoot, 'data'),
      adminDistDir: resolve(tempRoot, 'admin-dist'),
      extensionDistDir: resolve(tempRoot, 'ext-dist'),
      jwtSecret: 'test-secret-that-is-long-enough-qc-hb',
      adminPassword: 'admin-test-pass',
    });
    const { port } = await app.start();
    const base = `http://127.0.0.1:${port}`;

    try {
      const adminLogin = await jsonRequest<{ ok: boolean; token: string }>(
        `${base}/api/auth/login`,
        {
          method: 'POST',
          body: JSON.stringify({ username: 'admin', password: 'admin-test-pass' }),
        },
      );
      const adminToken = adminLogin.token;

      const cfgBefore = await jsonRequest<{
        ok: boolean;
        configVersion: number;
        state: {
          liveAutomationConfig?: LiveAutomationConfig;
          stores: Array<{ id: string; name: string; liveAutomationConfig?: LiveAutomationConfig }>;
        };
      }>(`${base}/api/admin/config`, { token: adminToken });
      expect(cfgBefore.ok).toBe(true);
      const targetStore = cfgBefore.state.stores[0];
      expect(targetStore.liveAutomationConfig?.dataPanel.qianchuanAavid).toBeUndefined();

      const createdUser = await jsonRequest<{ ok: boolean; user: { id: string } }>(
        `${base}/api/admin/users`,
        {
          method: 'POST',
          token: adminToken,
          body: JSON.stringify({
            username: 'qc_operator',
            password: 'pass1234',
            displayName: '千川值班中控',
            role: 'operator',
            boundStoreId: targetStore.id,
          }),
        },
      );
      expect(createdUser.ok).toBe(true);

      const opLogin = await jsonRequest<{ ok: boolean; token: string }>(`${base}/api/auth/login`, {
        method: 'POST',
        body: JSON.stringify({ username: 'qc_operator', password: 'pass1234' }),
      });
      expect(opLogin.ok).toBe(true);

      const ws = new WebSocket(
        `${base.replace(/^http/, 'ws')}/ws/cloud?clientType=extension&token=${encodeURIComponent(opLogin.token)}`,
      );
      await new Promise<void>((resolveOpen, rejectOpen) => {
        ws.once('open', () => resolveOpen());
        ws.once('error', rejectOpen);
      });

      ws.send(
        JSON.stringify({
          type: 'CLIENT_HEARTBEAT',
          payload: {
            clientType: 'extension',
            roomId: '7724153917747055387',
            roomTitle: `${targetStore.name}直播间`,
            storeName: targetStore.name,
            roleMode: 'admin',
            idleSeconds: 5,
            configVersion: cfgBefore.configVersion * 10_000,
            sessionOps: 12,
            sessionWarmups: 3,
            sessionReplies: 9,
            detectedQianchuanAavid: '1737597317264398',
            detectedQianchuanRoomId: '7724153917747055387',
          },
        }),
      );

      // Give WS frame a brief tick to process
      await new Promise((resolveWait) => setTimeout(resolveWait, 80));

      const operatorsRes = await jsonRequest<{
        ok: boolean;
        operators: CloudOnlineOperator[];
      }>(`${base}/api/admin/operators`, { token: adminToken });
      expect(operatorsRes.ok).toBe(true);
      const opEntry = operatorsRes.operators.find((o) => o.userId === createdUser.user.id);
      expect(opEntry).toBeDefined();
      expect(opEntry?.detectedQianchuanAavid).toBe('1737597317264398');
      expect(opEntry?.detectedQianchuanRoomId).toBe('7724153917747055387');

      const overviewRes = await jsonRequest<{
        ok: boolean;
        online: CloudOnlineOperator[];
      }>(`${base}/api/admin/overview`, { token: adminToken });
      expect(overviewRes.ok).toBe(true);
      const overviewOp = overviewRes.online.find((o) => o.userId === createdUser.user.id);
      expect(overviewOp?.detectedQianchuanAavid).toBe('1737597317264398');
      expect(overviewOp?.detectedQianchuanRoomId).toBe('7724153917747055387');

      // Stored teamConfig must NOT be mutated by ephemeral heartbeat fields
      const cfgAfter = await jsonRequest<{
        ok: boolean;
        configVersion: number;
        state: {
          liveAutomationConfig?: LiveAutomationConfig;
          stores: Array<{ id: string; liveAutomationConfig?: LiveAutomationConfig }>;
        };
      }>(`${base}/api/admin/config`, { token: adminToken });
      expect(cfgAfter.configVersion).toBe(cfgBefore.configVersion);
      expect(cfgAfter.state.liveAutomationConfig?.dataPanel.qianchuanAavid).toBeUndefined();
      expect(
        cfgAfter.state.stores.find((s) => s.id === targetStore.id)?.liveAutomationConfig?.dataPanel
          .qianchuanAavid,
      ).toBeUndefined();

      // Switching to another store on the same WebSocket without detectedQianchuanAavid must clear stale aavid/roomId
      ws.send(
        JSON.stringify({
          type: 'CLIENT_HEARTBEAT',
          payload: {
            clientType: 'extension',
            roomId: '8800112233445566778',
            roomTitle: '另一家切换店铺直播间',
            storeName: '另一家切换店铺',
            roleMode: 'admin',
            idleSeconds: 2,
            configVersion: cfgBefore.configVersion * 10_000,
            sessionOps: 13,
            sessionWarmups: 3,
            sessionReplies: 10,
          },
        }),
      );
      await new Promise((resolveWait) => setTimeout(resolveWait, 80));

      const afterSwitchRes = await jsonRequest<{
        ok: boolean;
        operators: CloudOnlineOperator[];
      }>(`${base}/api/admin/operators`, { token: adminToken });
      expect(afterSwitchRes.ok).toBe(true);
      const switchedOp = afterSwitchRes.operators.find((o) => o.userId === createdUser.user.id);
      expect(switchedOp).toBeDefined();
      expect(switchedOp?.storeName).toBe('另一家切换店铺');
      expect(switchedOp?.detectedQianchuanAavid).toBeUndefined();
      expect(switchedOp?.detectedQianchuanRoomId).toBeUndefined();

      // Explicit empty detectedQianchuanAavid on the same store also clears cached aavid/roomId
      ws.send(
        JSON.stringify({
          type: 'CLIENT_HEARTBEAT',
          payload: {
            clientType: 'extension',
            roomId: '8800112233445566778',
            roomTitle: '另一家切换店铺直播间',
            storeName: '另一家切换店铺',
            roleMode: 'admin',
            idleSeconds: 1,
            configVersion: cfgBefore.configVersion * 10_000,
            sessionOps: 14,
            sessionWarmups: 3,
            sessionReplies: 11,
            detectedQianchuanAavid: '9988776655443322',
            detectedQianchuanRoomId: '8800112233445566778',
          },
        }),
      );
      await new Promise((resolveWait) => setTimeout(resolveWait, 60));
      ws.send(
        JSON.stringify({
          type: 'CLIENT_HEARTBEAT',
          payload: {
            clientType: 'extension',
            roomId: '8800112233445566778',
            roomTitle: '另一家切换店铺直播间',
            storeName: '另一家切换店铺',
            roleMode: 'admin',
            idleSeconds: 1,
            configVersion: cfgBefore.configVersion * 10_000,
            sessionOps: 15,
            sessionWarmups: 3,
            sessionReplies: 12,
            detectedQianchuanAavid: '',
          },
        }),
      );
      await new Promise((resolveWait) => setTimeout(resolveWait, 60));

      const afterClearRes = await jsonRequest<{
        ok: boolean;
        operators: CloudOnlineOperator[];
      }>(`${base}/api/admin/operators`, { token: adminToken });
      const clearedOp = afterClearRes.operators.find((o) => o.userId === createdUser.user.id);
      expect(clearedOp?.detectedQianchuanAavid).toBeUndefined();
      expect(clearedOp?.detectedQianchuanRoomId).toBeUndefined();

      ws.close();
    } finally {
      await app.close();
    }
  });

  it('prevents narrow liveAutomation overwrite from poisoning bootstrap lastPushMode or pushing to other bound stores', async () => {
    const tempRoot = mkdtempSync(resolve(tmpdir(), 'jjzl-p0-store-push-'));
    cleanupDirs.push(tempRoot);
    const app = createCloudServer({
      host: '127.0.0.1',
      port: 0,
      dataDir: resolve(tempRoot, 'data'),
      adminDistDir: resolve(tempRoot, 'admin-dist'),
      extensionDistDir: resolve(tempRoot, 'ext-dist'),
      jwtSecret: 'test-secret-that-is-long-enough-p0-store',
      adminPassword: 'admin-test-pass',
    });
    const { port } = await app.start();
    const base = `http://127.0.0.1:${port}`;

    try {
      const adminLogin = await jsonRequest<{ ok: boolean; token: string }>(
        `${base}/api/auth/login`,
        {
          method: 'POST',
          body: JSON.stringify({ username: 'admin', password: 'admin-test-pass' }),
        },
      );
      const adminToken = adminLogin.token;

      const cfgRes = await jsonRequest<{
        ok: boolean;
        state: {
          activeStoreId: string;
          stores: Array<{
            id: string;
            name: string;
            liveAutomationConfig?: LiveAutomationConfig;
            [k: string]: unknown;
          }>;
        };
      }>(`${base}/api/admin/config`, { token: adminToken });
      const storeA = cfgRes.state.stores[0];
      const storeB = {
        ...JSON.parse(JSON.stringify(storeA)),
        id: 'store_b_isolated',
        name: '隔离分店B',
        isDefault: false,
      };

      // Save both stores without overwrite
      await jsonRequest(`${base}/api/admin/config`, {
        method: 'PUT',
        token: adminToken,
        body: JSON.stringify({
          state: {
            stores: [storeA, storeB],
            activeStoreId: storeA.id,
          },
        }),
      });

      const opA = await jsonRequest<{ ok: boolean; user: { id: string } }>(
        `${base}/api/admin/users`,
        {
          method: 'POST',
          token: adminToken,
          body: JSON.stringify({
            username: 'op_store_a',
            password: 'pass1234',
            displayName: 'A店员工',
            role: 'operator',
            boundStoreId: storeA.id,
          }),
        },
      );
      const opB = await jsonRequest<{ ok: boolean; user: { id: string } }>(
        `${base}/api/admin/users`,
        {
          method: 'POST',
          token: adminToken,
          body: JSON.stringify({
            username: 'op_store_b',
            password: 'pass1234',
            displayName: 'B店员工',
            role: 'operator',
            boundStoreId: storeB.id,
          }),
        },
      );

      const loginA = await jsonRequest<{ ok: boolean; token: string }>(`${base}/api/auth/login`, {
        method: 'POST',
        body: JSON.stringify({ username: 'op_store_a', password: 'pass1234' }),
      });
      const loginB = await jsonRequest<{ ok: boolean; token: string }>(`${base}/api/auth/login`, {
        method: 'POST',
        body: JSON.stringify({ username: 'op_store_b', password: 'pass1234' }),
      });

      const wsA = new WebSocket(
        `${base.replace(/^http/, 'ws')}/ws/cloud?clientType=extension&token=${encodeURIComponent(loginA.token)}`,
      );
      const wsB = new WebSocket(
        `${base.replace(/^http/, 'ws')}/ws/cloud?clientType=extension&token=${encodeURIComponent(loginB.token)}`,
      );
      await Promise.all([
        new Promise<void>((res, rej) => {
          wsA.once('open', () => res());
          wsA.once('error', rej);
        }),
        new Promise<void>((res, rej) => {
          wsB.once('open', () => res());
          wsB.once('error', rej);
        }),
      ]);

      const receivedA: Array<{ type: string; payload?: unknown }> = [];
      const receivedB: Array<{
        type: string;
        payload?: {
          mode?: string;
          bundle?: ConfigBundlePackage;
        };
      }> = [];
      wsA.on('message', (raw) => receivedA.push(JSON.parse(String(raw))));
      wsB.on('message', (raw) => receivedB.push(JSON.parse(String(raw))));

      const updatedStoreB = {
        ...storeB,
        liveAutomationConfig: {
          ...storeB.liveAutomationConfig,
          dataPanel: {
            ...(storeB.liveAutomationConfig?.dataPanel || {}),
            primaryMetric: 'gmv',
            secondaryMetrics: ['pay_orders', 'exposure_count', 'watch_count'],
            defaultDetailTab: 'qianchuan',
            qianchuanAavid: '8888777766665555',
            refreshIntervalSec: 15,
          },
        },
      };

      const pushRes = await jsonRequest<{ ok: boolean; pushedClients: number }>(
        `${base}/api/admin/config`,
        {
          method: 'PUT',
          token: adminToken,
          body: JSON.stringify({
            state: {
              stores: [storeA, updatedStoreB],
              activeStoreId: storeA.id,
            },
            pushImmediately: true,
            pushSections: ['liveAutomation'],
            pushMode: 'overwrite',
            targetStoreId: storeB.id,
            notice: '仅更新隔离分店B的中控自动化',
          }),
        },
      );
      expect(pushRes.ok).toBe(true);
      expect(pushRes.pushedClients).toBe(1);

      await new Promise((resolveWait) => setTimeout(resolveWait, 80));

      // Op A (bound to Store A) must NOT receive Store B's push
      expect(receivedA.filter((m) => m.type === 'REMOTE_CONFIG_PUSH')).toHaveLength(0);
      // Op B (bound to Store B) receives Store B's scoped liveAutomation overwrite
      const pushesB = receivedB.filter((m) => m.type === 'REMOTE_CONFIG_PUSH');
      expect(pushesB).toHaveLength(1);
      expect(pushesB[0].payload?.mode).toBe('overwrite');
      expect(pushesB[0].payload?.bundle?.sections).toEqual(['liveAutomation']);
      expect(pushesB[0].payload?.bundle?.data.activeStoreId).toBe(storeB.id);
      expect(pushesB[0].payload?.bundle?.sourceStoreName).toBe('隔离分店B');
      expect(
        pushesB[0].payload?.bundle?.data.liveAutomationConfig?.dataPanel.qianchuanAavid,
      ).toBe('8888777766665555');

      // Offline client bootstrap must NOT be poisoned with mode='overwrite'
      const bootstrapA = await jsonRequest<{ ok: boolean; mode: string }>(
        `${base}/api/client/bootstrap`,
        { token: loginA.token },
      );
      expect(bootstrapA.ok).toBe(true);
      expect(bootstrapA.mode).toBe('merge');

      // Explicit full-bundle overwrite (no narrow pushSections) DOES set bootstrap mode='overwrite'
      await jsonRequest(`${base}/api/admin/config`, {
        method: 'PUT',
        token: adminToken,
        body: JSON.stringify({
          state: { stores: [storeA, updatedStoreB], activeStoreId: storeA.id },
          pushMode: 'overwrite',
        }),
      });
      const bootstrapAfterFull = await jsonRequest<{ ok: boolean; mode: string }>(
        `${base}/api/client/bootstrap`,
        { token: loginA.token },
      );
      expect(bootstrapAfterFull.ok).toBe(true);
      expect(bootstrapAfterFull.mode).toBe('overwrite');

      wsA.close();
      wsB.close();
      expect(opA.ok && opB.ok).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('enforces sub-admin privilege guards, disconnects disabled/deleted user WebSockets, clears bindings with null, and strips autoSend fields from cloud bundles', async () => {
    const tempRoot = mkdtempSync(resolve(tmpdir(), 'jjzl-security-sync-test-'));
    cleanupDirs.push(tempRoot);
    const app = createCloudServer({
      host: '127.0.0.1',
      port: 0,
      dataDir: resolve(tempRoot, 'data'),
      adminDistDir: resolve(tempRoot, 'admin-dist'),
      extensionDistDir: resolve(tempRoot, 'ext-dist'),
      jwtSecret: 'test-secret-that-is-long-enough-444555',
      adminPassword: 'admin-test-pass',
    });
    const { port } = await app.start();
    const base = `http://127.0.0.1:${port}`;
    try {
      const superLogin = await jsonRequest<{ ok: boolean; token: string }>(
        `${base}/api/auth/login`,
        {
          method: 'POST',
          body: JSON.stringify({ username: 'admin', password: 'admin-test-pass' }),
        },
      );
      expect(superLogin.ok).toBe(true);
      const superToken = superLogin.token;

      const adminA = await jsonRequest<{ ok: boolean; user: { id: string } }>(
        `${base}/api/admin/users`,
        {
          method: 'POST',
          token: superToken,
          body: JSON.stringify({
            username: 'sub_admin_a',
            password: 'pass1234',
            displayName: '子管A',
            role: 'admin',
          }),
        },
      );
      const adminB = await jsonRequest<{ ok: boolean; user: { id: string } }>(
        `${base}/api/admin/users`,
        {
          method: 'POST',
          token: superToken,
          body: JSON.stringify({
            username: 'sub_admin_b',
            password: 'pass1234',
            displayName: '子管B',
            role: 'admin',
          }),
        },
      );
      const opUser = await jsonRequest<{ ok: boolean; user: { id: string } }>(
        `${base}/api/admin/users`,
        {
          method: 'POST',
          token: superToken,
          body: JSON.stringify({
            username: 'op_sec_1',
            password: 'pass1234',
            displayName: '运营1',
            role: 'operator',
          }),
        },
      );
      expect(adminA.ok && adminB.ok && opUser.ok).toBe(true);

      const loginSubA = await jsonRequest<{ ok: boolean; token: string }>(
        `${base}/api/auth/login`,
        {
          method: 'POST',
          body: JSON.stringify({ username: 'sub_admin_a', password: 'pass1234' }),
        },
      );
      const loginSubB = await jsonRequest<{ ok: boolean; token: string }>(
        `${base}/api/auth/login`,
        {
          method: 'POST',
          body: JSON.stringify({ username: 'sub_admin_b', password: 'pass1234' }),
        },
      );
      const loginOp = await jsonRequest<{ ok: boolean; token: string }>(
        `${base}/api/auth/login`,
        {
          method: 'POST',
          body: JSON.stringify({ username: 'op_sec_1', password: 'pass1234' }),
        },
      );

      // 1. Sub-admin blocked (403) from creating extension package for another admin
      const pkgForAdminResp = await fetch(`${base}/api/admin/extension-packages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${loginSubA.token}`,
        },
        body: JSON.stringify({ userId: adminB.user.id }),
      });
      expect(pkgForAdminResp.status).toBe(403);
      const pkgForAdminData = (await pkgForAdminResp.json()) as { ok: boolean; error?: string };
      expect(pkgForAdminData.error).toBe('仅超级管理员可为管理员账号生成预配置扩展包');

      // 2. Sub-admin blocked (403) from overriding another admin
      const overrideAdminResp = await fetch(
        `${base}/api/admin/users/${encodeURIComponent(adminB.user.id)}/override`,
        {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${loginSubA.token}`,
          },
          body: JSON.stringify({ forceRoleMode: 'warmup' }),
        },
      );
      expect(overrideAdminResp.status).toBe(403);

      // 3. Clearing boundStoreId / forceRoleMode / assignedStoreId with null
      const cfg = await jsonRequest<{
        ok: boolean;
        state: { stores: Array<{ id: string }>; llmConfig: { apiKey: string } };
      }>(`${base}/api/admin/config`, { token: superToken });
      const firstStoreId = cfg.state.stores[0].id;

      await jsonRequest(`${base}/api/admin/users/${encodeURIComponent(opUser.user.id)}`, {
        method: 'PUT',
        token: superToken,
        body: JSON.stringify({ boundStoreId: firstStoreId }),
      });
      const clearedUser = await jsonRequest<{
        ok: boolean;
        user: { boundStoreId?: string };
      }>(`${base}/api/admin/users/${encodeURIComponent(opUser.user.id)}`, {
        method: 'PUT',
        token: superToken,
        body: JSON.stringify({ boundStoreId: null }),
      });
      expect(clearedUser.ok).toBe(true);
      expect(clearedUser.user.boundStoreId).toBeUndefined();

      await jsonRequest(`${base}/api/admin/users/${encodeURIComponent(opUser.user.id)}/override`, {
        method: 'PUT',
        token: superToken,
        body: JSON.stringify({
          forceRoleMode: 'admin',
          assignedStoreId: firstStoreId,
          pushImmediately: false,
        }),
      });
      const clearedOverride = await jsonRequest<{
        ok: boolean;
        override: { forceRoleMode?: string; assignedStoreId?: string };
      }>(`${base}/api/admin/users/${encodeURIComponent(opUser.user.id)}/override`, {
        method: 'PUT',
        token: superToken,
        body: JSON.stringify({
          forceRoleMode: null,
          assignedStoreId: null,
          pushImmediately: false,
        }),
      });
      expect(clearedOverride.ok).toBe(true);
      expect(clearedOverride.override.forceRoleMode).toBeUndefined();
      expect(clearedOverride.override.assignedStoreId).toBeUndefined();

      // 4. Cloud bootstrap omits autoSendAiReply / autoSendGuardMode from llmPrompts & stores[].llmOverride
      const boot = await jsonRequest<{
        ok: boolean;
        bundle: ConfigBundlePackage;
      }>(`${base}/api/client/bootstrap`, { token: loginOp.token });
      expect(boot.ok).toBe(true);
      expect(boot.bundle.data.llmPrompts?.autoSendAiReply).toBeUndefined();
      expect(boot.bundle.data.llmPrompts?.autoSendGuardMode).toBeUndefined();
      for (const s of boot.bundle.data.stores || []) {
        expect(s.llmOverride?.autoSendAiReply).toBeUndefined();
        expect(s.llmOverride?.autoSendGuardMode).toBeUndefined();
      }

      // 5. Disabling an operator disconnects their active WS immediately with 4003
      const opWs = new WebSocket(
        `${base.replace(/^http/, 'ws')}/ws/cloud?clientType=extension&token=${encodeURIComponent(loginOp.token)}`,
      );
      await new Promise<void>((res, rej) => {
        opWs.once('open', () => res());
        opWs.once('error', rej);
      });
      const opClosed = new Promise<number>((res) => {
        opWs.once('close', (code) => res(code));
      });
      await jsonRequest(`${base}/api/admin/users/${encodeURIComponent(opUser.user.id)}`, {
        method: 'PUT',
        token: superToken,
        body: JSON.stringify({ enabled: false }),
      });
      expect(await opClosed).toBe(4003);

      // 6. Deleting an admin disconnects their active /ws/admin WS immediately with 4003
      const adminWs = new WebSocket(
        `${base.replace(/^http/, 'ws')}/ws/admin?token=${encodeURIComponent(loginSubB.token)}`,
      );
      await new Promise<void>((res, rej) => {
        adminWs.once('open', () => res());
        adminWs.once('error', rej);
      });
      const adminClosed = new Promise<number>((res) => {
        adminWs.once('close', (code) => res(code));
      });
      await jsonRequest(`${base}/api/admin/users/${encodeURIComponent(adminB.user.id)}`, {
        method: 'DELETE',
        token: superToken,
      });
      expect(await adminClosed).toBe(4003);
    } finally {
      await app.close();
    }
  });

  it('enforces Round-2 security guards: super-admin-only backup & admin-bound packages, tokenVersion revocation, SSRF rejection, and input caps', async () => {
    const tempRoot = mkdtempSync(resolve(tmpdir(), 'jjzl-round2-sec-'));
    cleanupDirs.push(tempRoot);
    const adminDistDir = resolve(tempRoot, 'admin-dist');
    const extensionDistDir = resolve(tempRoot, 'ext-dist');
    mkdirSync(resolve(adminDistDir, 'subdir'), { recursive: true });
    writeFileSync(resolve(adminDistDir, 'index.html'), '<html><body>ok</body></html>');
    mkdirSync(extensionDistDir, { recursive: true });
    writeFileSync(
      resolve(extensionDistDir, 'manifest.json'),
      JSON.stringify({ manifest_version: 3, name: 'ext', version: '1.0.0' }),
    );

    const app = createCloudServer({
      host: '127.0.0.1',
      port: 0,
      dataDir: resolve(tempRoot, 'data'),
      adminDistDir,
      extensionDistDir,
      jwtSecret: 'round2-security-test-secret-123456',
      adminPassword: 'super-admin-password',
      dnsLookup: async (host) => {
        if (host === 'rebind.example.com') {
          return [{ address: '169.254.169.254', family: 4 }];
        }
        return [{ address: '110.242.68.66', family: 4 }];
      },
    });
    const { port } = await app.start();
    const base = `http://127.0.0.1:${port}`;
    const wsBase = `ws://127.0.0.1:${port}`;

    try {
      const superLogin = await jsonRequest<{ ok: boolean; token: string }>(`${base}/api/auth/login`, {
        method: 'POST',
        body: JSON.stringify({ username: 'admin', password: 'super-admin-password' }),
      });
      const superToken = superLogin.token;

      // Create two sub-admins: subA and subB
      const subA = await jsonRequest<{ ok: boolean; user: { id: string } }>(`${base}/api/admin/users`, {
        method: 'POST',
        token: superToken,
        body: JSON.stringify({
          username: 'sub_admin_a',
          password: 'sub-pass-a',
          displayName: '普通管理员A',
          role: 'admin',
        }),
      });
      const subB = await jsonRequest<{ ok: boolean; user: { id: string } }>(`${base}/api/admin/users`, {
        method: 'POST',
        token: superToken,
        body: JSON.stringify({
          username: 'sub_admin_b',
          password: 'sub-pass-b',
          displayName: '普通管理员B',
          role: 'admin',
        }),
      });
      expect(subA.ok && subB.ok).toBe(true);

      const subALogin = await jsonRequest<{ ok: boolean; token: string }>(`${base}/api/auth/login`, {
        method: 'POST',
        body: JSON.stringify({ username: 'sub_admin_a', password: 'sub-pass-a' }),
      });
      const subAToken = subALogin.token;

      // 1. C-P0-1: Non-super admin blocked (403) on /api/admin/backup/summary & /download
      const subBackupSummary = await fetch(`${base}/api/admin/backup/summary`, {
        headers: { Authorization: `Bearer ${subAToken}` },
      });
      expect(subBackupSummary.status).toBe(403);
      const subBackupDownload = await fetch(
        `${base}/api/admin/backup/download?token=${encodeURIComponent(subAToken)}`,
      );
      expect(subBackupDownload.status).toBe(403);
      const superBackupSummary = await fetch(`${base}/api/admin/backup/summary`, {
        headers: { Authorization: `Bearer ${superToken}` },
      });
      expect(superBackupSummary.status).toBe(200);

      // 2. C-P0-2: Admin-bound extension package hidden and 403 on download/PUT/DELETE for non-super admin
      const adminPkg = await jsonRequest<{ ok: boolean; package: { id: string } }>(
        `${base}/api/admin/extension-packages`,
        {
          method: 'POST',
          token: superToken,
          body: JSON.stringify({ userId: subB.user.id, name: '管理员B插件包' }),
        },
      );
      expect(adminPkg.ok).toBe(true);
      const pkgId = adminPkg.package.id;

      const subListPkgs = await jsonRequest<{
        ok: boolean;
        packages: Array<{ id: string }>;
      }>(`${base}/api/admin/extension-packages`, { token: subAToken });
      expect(subListPkgs.ok).toBe(true);
      expect(subListPkgs.packages.some((p) => p.id === pkgId)).toBe(false);

      const subDownloadPkg = await fetch(
        `${base}/api/admin/extension-packages/${encodeURIComponent(pkgId)}/download?token=${encodeURIComponent(subAToken)}`,
      );
      expect(subDownloadPkg.status).toBe(403);

      const subPutPkg = await fetch(
        `${base}/api/admin/extension-packages/${encodeURIComponent(pkgId)}`,
        {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${subAToken}`,
          },
          body: JSON.stringify({ enabled: false }),
        },
      );
      expect(subPutPkg.status).toBe(403);

      const subDeletePkg = await fetch(
        `${base}/api/admin/extension-packages/${encodeURIComponent(pkgId)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${subAToken}` },
        },
      );
      expect(subDeletePkg.status).toBe(403);

      // 3. C-P1-6: SSRF private IP / loopback / http / DNS-to-private webhook rejected with 400
      for (const badUrl of [
        'http://open.feishu.cn/open-apis/bot/v2/hook/abc',
        'https://127.0.0.1/hook',
        'https://localhost/hook',
        'https://10.0.0.1/hook',
        'https://169.254.169.254/latest/meta-data/',
        'https://192.168.1.5/hook',
        'https://[::1]/hook',
        'https://printer.local/hook',
        'https://rebind.example.com/hook',
      ]) {
        const cfgResp = await fetch(`${base}/api/admin/daily-digests/config`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${superToken}`,
          },
          body: JSON.stringify({ notifyWebhookUrl: badUrl }),
        });
        expect(cfgResp.status, `config should reject ${badUrl}`).toBe(400);

        const testResp = await fetch(`${base}/api/admin/daily-digests/test-notify`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${superToken}`,
          },
          body: JSON.stringify({ webhookUrl: badUrl, webhookType: 'feishu' }),
        });
        expect(testResp.status, `test-notify should reject ${badUrl}`).toBe(400);
      }

      // 4. C-P1-7: Role downgrade & password reset invalidate old JWT (401) and disconnect WS (4003)
      const subBLogin = await jsonRequest<{ ok: boolean; token: string }>(`${base}/api/auth/login`, {
        method: 'POST',
        body: JSON.stringify({ username: 'sub_admin_b', password: 'sub-pass-b' }),
      });
      const subBWs = new WebSocket(
        `${wsBase}/ws/admin?token=${encodeURIComponent(subBLogin.token)}`,
      );
      await new Promise<void>((res, rej) => {
        subBWs.once('open', () => res());
        subBWs.once('error', rej);
      });
      const subBClosedOnRole = new Promise<number>((res) => {
        subBWs.once('close', (code) => res(code));
      });
      await jsonRequest(`${base}/api/admin/users/${encodeURIComponent(subB.user.id)}`, {
        method: 'PUT',
        token: superToken,
        body: JSON.stringify({ role: 'operator' }),
      });
      expect(await subBClosedOnRole).toBe(4003);
      const staleRoleResp = await fetch(`${base}/api/auth/me`, {
        headers: { Authorization: `Bearer ${subBLogin.token}` },
      });
      expect(staleRoleResp.status).toBe(401);

      // Re-login as operator, connect WS, then reset password -> disconnects WS (4003) & invalidates token (401)
      const subBOpLogin = await jsonRequest<{ ok: boolean; token: string }>(
        `${base}/api/auth/login`,
        {
          method: 'POST',
          body: JSON.stringify({ username: 'sub_admin_b', password: 'sub-pass-b' }),
        },
      );
      const opWs = new WebSocket(
        `${wsBase}/ws/cloud?clientType=extension&token=${encodeURIComponent(subBOpLogin.token)}`,
      );
      await new Promise<void>((res, rej) => {
        opWs.once('open', () => res());
        opWs.once('error', rej);
      });
      const opClosedOnPwd = new Promise<number>((res) => {
        opWs.once('close', (code) => res(code));
      });
      await jsonRequest(`${base}/api/admin/users/${encodeURIComponent(subB.user.id)}`, {
        method: 'PUT',
        token: superToken,
        body: JSON.stringify({ password: 'new-reset-pass-123' }),
      });
      expect(await opClosedOnPwd).toBe(4003);
      const stalePwdResp = await fetch(`${base}/api/auth/me`, {
        headers: { Authorization: `Bearer ${subBOpLogin.token}` },
      });
      expect(stalePwdResp.status).toBe(401);

      // 5. C-P2-1 / C-P2-2: Directory static request falls back to index.html (not 500), malformed JSON -> 400
      const dirStaticResp = await fetch(`${base}/subdir`);
      expect(dirStaticResp.status).toBe(200);
      expect(await dirStaticResp.text()).toContain('ok');

      const badJsonResp = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{invalid-json',
      });
      expect(badJsonResp.status).toBe(400);

      // 6. C-P1-8: POST /api/client/events caps batch to 500 and truncates oversized textPreview
      const hugeEvents = Array.from({ length: 520 }, (_, i) => ({
        id: `cap_ev_${i}`,
        sessionId: 'sess_cap',
        date: formatDateKey(),
        timestamp: Date.now() - i * 1000,
        roomId: 'r_cap',
        roomTitle: 'R'.repeat(700),
        roleMode: 'admin',
        actionType: 'reply_fill',
        textPreview: 'X'.repeat(800),
      }));
      const evResp = await jsonRequest<{ ok: boolean; acceptedCount: number }>(
        `${base}/api/client/events`,
        {
          method: 'POST',
          token: superToken,
          body: JSON.stringify({ events: hugeEvents }),
        },
      );
      expect(evResp.ok).toBe(true);
      expect(evResp.acceptedCount).toBe(500);
      const storedEvents = app.store.queryEvents({ date: formatDateKey() });
      const sample = storedEvents.find((e) => e.id === 'cap_ev_0');
      expect(sample?.textPreview?.length).toBe(500);
      expect(sample?.roomTitle?.length).toBe(500);
    } finally {
      await app.close();
    }
  });
});

describe('cloud-server data-panel-config persistence', () => {
  const EIGHTEEN_METRICS = [
    'online_users',
    'user_pay_amt',
    'pay_users',
    'pay_orders',
    'pay_items',
    'avg_order_value',
    'gpm',
    'exposure_count',
    'exposure_watch_rate',
    'watch_count',
    'avg_watch_duration',
    'product_click_count',
    'watch_click_rate',
    'click_pay_rate',
    'watch_pay_rate',
    'qc_cost',
    'qc_roi_1h',
    'new_fans',
  ] as const;

  it('persists operator dataPanel prefs across bootstrap, activate, and REMOTE_CONFIG_PUSH without mutating teamConfig or qianchuanAavid', async () => {
    const tempRoot = mkdtempSync(resolve(tmpdir(), 'jjzl-cloud-dp-op-'));
    cleanupDirs.push(tempRoot);
    const dataDir = resolve(tempRoot, 'cloud-data');

    const app = createCloudServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      adminDistDir: resolve(tempRoot, 'admin-dist'),
      extensionDistDir: resolve(tempRoot, 'extension-dist'),
      jwtSecret: 'test-secret-that-is-long-enough-123456',
      adminPassword: 'admin-test-pass',
    });
    const { port } = await app.start();
    const base = `http://127.0.0.1:${port}`;
    const wsBase = `ws://127.0.0.1:${port}`;

    try {
      const adminLogin = await jsonRequest<{ ok: boolean; token: string }>(`${base}/api/auth/login`, {
        method: 'POST',
        body: JSON.stringify({ username: 'admin', password: 'admin-test-pass' }),
      });
      const adminToken = adminLogin.token;

      // Seed store with a store-level qianchuanAavid
      const initialCfg = await jsonRequest<{
        ok: boolean;
        state: { activeStoreId: string; stores: Array<{ id: string; name: string; liveAutomationConfig?: LiveAutomationConfig }> };
      }>(`${base}/api/admin/config`, { token: adminToken });
      const defaultStoreId = initialCfg.state.activeStoreId;
      const defaultStore = initialCfg.state.stores.find((s) => s.id === defaultStoreId)!;
      await jsonRequest(`${base}/api/admin/config`, {
        method: 'PUT',
        token: adminToken,
        body: JSON.stringify({
          state: {
            stores: initialCfg.state.stores.map((s) =>
              s.id === defaultStoreId
                ? {
                    ...s,
                    liveAutomationConfig: {
                      ...s.liveAutomationConfig,
                      dataPanel: {
                        ...s.liveAutomationConfig?.dataPanel,
                        qianchuanAavid: '188000999888',
                      },
                    },
                  }
                : s,
            ),
          },
        }),
      });

      // Create two operators + an extension package for op1
      const op1Created = await jsonRequest<{ ok: boolean; user: { id: string } }>(
        `${base}/api/admin/users`,
        {
          method: 'POST',
          token: adminToken,
          body: JSON.stringify({
            username: 'op_one',
            password: 'pass1234',
            displayName: '运营一号',
            role: 'operator',
          }),
        },
      );
      const op2Created = await jsonRequest<{ ok: boolean; user: { id: string } }>(
        `${base}/api/admin/users`,
        {
          method: 'POST',
          token: adminToken,
          body: JSON.stringify({
            username: 'op_two',
            password: 'pass1234',
            displayName: '运营二号',
            role: 'operator',
          }),
        },
      );
      const pkg = await jsonRequest<{ ok: boolean; activationKey: string }>(
        `${base}/api/admin/extension-packages`,
        {
          method: 'POST',
          token: adminToken,
          body: JSON.stringify({
            name: '运营一号插件',
            userId: op1Created.user.id,
            expiresInDays: 30,
          }),
        },
      );

      const op1Login = await jsonRequest<{ ok: boolean; token: string }>(`${base}/api/auth/login`, {
        method: 'POST',
        body: JSON.stringify({ username: 'op_one', password: 'pass1234' }),
      });
      const op2Login = await jsonRequest<{ ok: boolean; token: string }>(`${base}/api/auth/login`, {
        method: 'POST',
        body: JSON.stringify({ username: 'op_two', password: 'pass1234' }),
      });

      // Operator 1 saves 18 secondary metrics + 10s refresh + custom alerts (+ spoofed qianchuanAavid that must be ignored)
      const saveResp = await jsonRequest<{
        ok: boolean;
        storeId: string;
        syncedToTeamConfig: boolean;
        dataPanel: LiveAutomationConfig['dataPanel'];
      }>(`${base}/api/client/data-panel-config`, {
        method: 'POST',
        token: op1Login.token,
        body: JSON.stringify({
          storeId: defaultStoreId,
          storeName: defaultStore.name,
          dataPanel: {
            primaryMetric: 'user_pay_amt',
            secondaryMetrics: [...EIGHTEEN_METRICS],
            defaultDetailTab: 'qianchuan',
            qianchuanAavid: 'SPOOFED_SHOULD_NOT_SAVE',
            autoRefreshEnabled: false,
            refreshIntervalSec: 10,
            alerts: {
              enabled: true,
              soundEnabled: true,
              minRoi1h: 2.6,
              minOnlineUsers: 45,
              minLuckyBagRemaining: 9,
              maxQcCostYuan: 2800,
            },
          },
        }),
      });
      expect(saveResp.ok).toBe(true);
      expect(saveResp.storeId).toBe(defaultStoreId);
      expect(saveResp.syncedToTeamConfig).toBe(false);
      expect(saveResp.dataPanel.secondaryMetrics).toEqual([...EIGHTEEN_METRICS]);
      expect(saveResp.dataPanel.refreshIntervalSec).toBe(10);
      expect('qianchuanAavid' in saveResp.dataPanel).toBe(false);

      // Verify persisted on disk in user-data-panel-prefs.json
      const diskPrefs = JSON.parse(
        readFileSync(resolve(dataDir, 'user-data-panel-prefs.json'), 'utf8'),
      ) as Record<string, Record<string, { dataPanel: LiveAutomationConfig['dataPanel'] }>>;
      expect(diskPrefs[op1Created.user.id][defaultStoreId].dataPanel.secondaryMetrics).toEqual([
        ...EIGHTEEN_METRICS,
      ]);
      expect(diskPrefs[op1Created.user.id][defaultStoreId].dataPanel.refreshIntervalSec).toBe(10);

      // Verify teamConfig & operator 2 were NOT mutated
      const adminCfgAfter = await jsonRequest<{
        ok: boolean;
        state: { liveAutomationConfig?: LiveAutomationConfig };
      }>(`${base}/api/admin/config`, { token: adminToken });
      expect(adminCfgAfter.state.liveAutomationConfig?.dataPanel.refreshIntervalSec).toBe(30);
      expect(adminCfgAfter.state.liveAutomationConfig?.dataPanel.secondaryMetrics).toHaveLength(6);
      expect(adminCfgAfter.state.liveAutomationConfig?.dataPanel.qianchuanAavid).toBe(
        '188000999888',
      );

      const op2Bootstrap = await jsonRequest<{ ok: boolean; bundle: ConfigBundlePackage }>(
        `${base}/api/client/bootstrap`,
        { token: op2Login.token },
      );
      expect(op2Bootstrap.bundle.data.liveAutomationConfig?.dataPanel.refreshIntervalSec).toBe(30);
      expect(op2Bootstrap.bundle.data.liveAutomationConfig?.dataPanel.secondaryMetrics).toHaveLength(
        6,
      );

      // Verify op1 bootstrap returns 18 metrics + 10s + preserved store qianchuanAavid
      const op1Bootstrap = await jsonRequest<{ ok: boolean; bundle: ConfigBundlePackage }>(
        `${base}/api/client/bootstrap`,
        { token: op1Login.token },
      );
      expect(op1Bootstrap.bundle.data.liveAutomationConfig?.dataPanel.primaryMetric).toBe(
        'user_pay_amt',
      );
      expect(op1Bootstrap.bundle.data.liveAutomationConfig?.dataPanel.secondaryMetrics).toEqual([
        ...EIGHTEEN_METRICS,
      ]);
      expect(op1Bootstrap.bundle.data.liveAutomationConfig?.dataPanel.refreshIntervalSec).toBe(10);
      expect(op1Bootstrap.bundle.data.liveAutomationConfig?.dataPanel.autoRefreshEnabled).toBe(
        false,
      );
      expect(op1Bootstrap.bundle.data.liveAutomationConfig?.dataPanel.alerts?.minRoi1h).toBe(2.6);
      expect(op1Bootstrap.bundle.data.liveAutomationConfig?.dataPanel.qianchuanAavid).toBe(
        '188000999888',
      );

      // Verify op1 activate (update package install) also preserves 18 metrics + 10s + qianchuanAavid
      const activated = await jsonRequest<{ ok: boolean; bundle: ConfigBundlePackage }>(
        `${base}/api/client/activate`,
        {
          method: 'POST',
          body: JSON.stringify({ activationKey: pkg.activationKey }),
        },
      );
      expect(activated.ok).toBe(true);
      expect(activated.bundle.data.liveAutomationConfig?.dataPanel.secondaryMetrics).toEqual([
        ...EIGHTEEN_METRICS,
      ]);
      expect(activated.bundle.data.liveAutomationConfig?.dataPanel.refreshIntervalSec).toBe(10);
      expect(activated.bundle.data.liveAutomationConfig?.dataPanel.qianchuanAavid).toBe(
        '188000999888',
      );

      // Connect op1 WebSocket and verify REMOTE_CONFIG_PUSH from warmup-account & admin FAQ edit keeps op1's 18 metrics
      const op1Ws = new WebSocket(
        `${wsBase}/ws/cloud?clientType=extension&token=${encodeURIComponent(op1Login.token)}`,
      );
      const pushes: Array<{ bundle: ConfigBundlePackage }> = [];
      await new Promise<void>((res, rej) => {
        op1Ws.once('open', () => res());
        op1Ws.once('error', rej);
      });
      const waitForNextPush = () =>
        new Promise<{ bundle: ConfigBundlePackage }>((res) => {
          const handler = (raw: WebSocket.RawData) => {
            const msg = JSON.parse(String(raw)) as {
              type: string;
              payload?: { bundle: ConfigBundlePackage };
            };
            if (msg.type === 'REMOTE_CONFIG_PUSH' && msg.payload) {
              op1Ws.off('message', handler);
              pushes.push(msg.payload);
              res(msg.payload);
            }
          };
          op1Ws.on('message', handler);
        });

      const warmupPushPromise = waitForNextPush();
      await jsonRequest(`${base}/api/client/warmup-account`, {
        method: 'POST',
        token: op2Login.token,
        body: JSON.stringify({ nickname: '暖场测试账号阿明' }),
      });
      const warmupPush = await warmupPushPromise;
      const warmupPushStore = warmupPush.bundle.data.stores?.find((s) => s.id === defaultStoreId);
      expect(warmupPushStore?.liveAutomationConfig?.dataPanel.secondaryMetrics).toEqual([
        ...EIGHTEEN_METRICS,
      ]);
      expect(warmupPushStore?.liveAutomationConfig?.dataPanel.refreshIntervalSec).toBe(10);
      expect(warmupPushStore?.liveAutomationConfig?.dataPanel.qianchuanAavid).toBe('188000999888');

      const faqPushPromise = waitForNextPush();
      await jsonRequest(`${base}/api/admin/config`, {
        method: 'PUT',
        token: adminToken,
        body: JSON.stringify({
          pushImmediately: true,
          state: {
            faqs: [
              {
                id: 'faq_dp_test',
                question: '支持发货吗',
                keywords: ['发货'],
                answer: '现货当天发',
                enabled: true,
              },
            ],
          },
        }),
      });
      const faqPush = await faqPushPromise;
      expect(faqPush.bundle.data.liveAutomationConfig?.dataPanel.secondaryMetrics).toEqual([
        ...EIGHTEEN_METRICS,
      ]);
      expect(faqPush.bundle.data.liveAutomationConfig?.dataPanel.refreshIntervalSec).toBe(10);
      expect(faqPush.bundle.data.liveAutomationConfig?.dataPanel.qianchuanAavid).toBe(
        '188000999888',
      );
      op1Ws.close();

      // Deleting op1 cleans up their persisted dataPanel prefs
      await jsonRequest(`${base}/api/admin/users/${encodeURIComponent(op1Created.user.id)}`, {
        method: 'DELETE',
        token: adminToken,
      });
      const diskPrefsAfterDelete = JSON.parse(
        readFileSync(resolve(dataDir, 'user-data-panel-prefs.json'), 'utf8'),
      ) as Record<string, unknown>;
      expect(diskPrefsAfterDelete[op1Created.user.id]).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('syncs admin dataPanel prefs to both user-data-panel-prefs and teamConfig, survives reload, and yields to newer Cloud Admin edits', async () => {
    const tempRoot = mkdtempSync(resolve(tmpdir(), 'jjzl-cloud-dp-admin-'));
    cleanupDirs.push(tempRoot);
    const dataDir = resolve(tempRoot, 'cloud-data');

    const app = createCloudServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      adminDistDir: resolve(tempRoot, 'admin-dist'),
      extensionDistDir: resolve(tempRoot, 'extension-dist'),
      jwtSecret: 'test-secret-that-is-long-enough-123456',
      adminPassword: 'admin-test-pass',
    });
    const { port } = await app.start();
    const base = `http://127.0.0.1:${port}`;

    try {
      const adminLogin = await jsonRequest<{ ok: boolean; token: string; user: { id: string } }>(
        `${base}/api/auth/login`,
        {
          method: 'POST',
          body: JSON.stringify({ username: 'admin', password: 'admin-test-pass' }),
        },
      );
      const adminToken = adminLogin.token;

      // Seed store with qianchuanAavid
      const initialCfg = await jsonRequest<{
        ok: boolean;
        configVersion: number;
        state: { activeStoreId: string; stores: Array<{ id: string; name: string; liveAutomationConfig?: LiveAutomationConfig }> };
      }>(`${base}/api/admin/config`, { token: adminToken });
      const defaultStoreId = initialCfg.state.activeStoreId;
      await jsonRequest(`${base}/api/admin/config`, {
        method: 'PUT',
        token: adminToken,
        body: JSON.stringify({
          state: {
            stores: initialCfg.state.stores.map((s) =>
              s.id === defaultStoreId
                ? {
                    ...s,
                    liveAutomationConfig: {
                      ...s.liveAutomationConfig,
                      dataPanel: {
                        ...s.liveAutomationConfig?.dataPanel,
                        qianchuanAavid: '1999111222',
                      },
                    },
                  }
                : s,
            ),
          },
        }),
      });
      const cfgBeforeSave = await jsonRequest<{ ok: boolean; configVersion: number }>(
        `${base}/api/admin/config`,
        { token: adminToken },
      );

      // Admin saves 18 metrics + 10s from extension
      const saveResp = await jsonRequest<{
        ok: boolean;
        storeId: string;
        syncedToTeamConfig: boolean;
      }>(`${base}/api/client/data-panel-config`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          storeId: defaultStoreId,
          dataPanel: {
            primaryMetric: 'qc_pay_amt_1h',
            secondaryMetrics: [...EIGHTEEN_METRICS],
            defaultDetailTab: 'sales',
            autoRefreshEnabled: true,
            refreshIntervalSec: 10,
            alerts: {
              enabled: true,
              soundEnabled: true,
              minRoi1h: 2.2,
              minOnlineUsers: 30,
              minLuckyBagRemaining: 10,
              maxQcCostYuan: 4000,
            },
          },
        }),
      });
      expect(saveResp.ok).toBe(true);
      expect(saveResp.syncedToTeamConfig).toBe(true);

      // GET /api/admin/config immediately reflects 18 metrics + 10s, keeps qianchuanAavid, and does NOT bump configVersion
      const cfgAfterSave = await jsonRequest<{
        ok: boolean;
        configVersion: number;
        state: {
          liveAutomationConfig?: LiveAutomationConfig;
          stores: Array<{ id: string; liveAutomationConfig?: LiveAutomationConfig }>;
        };
      }>(`${base}/api/admin/config`, { token: adminToken });
      expect(cfgAfterSave.configVersion).toBe(cfgBeforeSave.configVersion);
      expect(cfgAfterSave.state.liveAutomationConfig?.dataPanel.secondaryMetrics).toEqual([
        ...EIGHTEEN_METRICS,
      ]);
      expect(cfgAfterSave.state.liveAutomationConfig?.dataPanel.refreshIntervalSec).toBe(10);
      expect(cfgAfterSave.state.liveAutomationConfig?.dataPanel.qianchuanAavid).toBe('1999111222');
      const savedStore = cfgAfterSave.state.stores.find((s) => s.id === defaultStoreId)!;
      expect(savedStore.liveAutomationConfig?.dataPanel.secondaryMetrics).toEqual([
        ...EIGHTEEN_METRICS,
      ]);
      expect(savedStore.liveAutomationConfig?.dataPanel.qianchuanAavid).toBe('1999111222');

      // Reload from disk via a fresh CloudDataStore instance
      const reloadedStore = new CloudDataStore(dataDir, {
        jwtSecret: 'test-secret-that-is-long-enough-123456',
      });
      expect(
        reloadedStore.getTeamRawState().state.liveAutomationConfig?.dataPanel.secondaryMetrics,
      ).toEqual([...EIGHTEEN_METRICS]);
      expect(
        reloadedStore.getTeamRawState().state.liveAutomationConfig?.dataPanel.refreshIntervalSec,
      ).toBe(10);
      const reloadedBundle = reloadedStore.buildEffectiveBundleForUser(adminLogin.user.id);
      expect(reloadedBundle.bundle.data.liveAutomationConfig?.dataPanel.secondaryMetrics).toEqual([
        ...EIGHTEEN_METRICS,
      ]);
      expect(reloadedBundle.bundle.data.liveAutomationConfig?.dataPanel.qianchuanAavid).toBe(
        '1999111222',
      );

      // Admin later edits dataPanel explicitly via Cloud Admin PUT /api/admin/config -> new Cloud Admin edit wins in bootstrap!
      await jsonRequest(`${base}/api/admin/config`, {
        method: 'PUT',
        token: adminToken,
        body: JSON.stringify({
          state: {
            liveAutomationConfig: {
              ...cfgAfterSave.state.liveAutomationConfig,
              dataPanel: {
                ...cfgAfterSave.state.liveAutomationConfig?.dataPanel,
                primaryMetric: 'gmv',
                secondaryMetrics: ['online_users', 'pay_users', 'gpm', 'qc_roi_1h'],
                refreshIntervalSec: 20,
              },
            },
          },
        }),
      });

      const adminBootstrapAfterAdminEdit = await jsonRequest<{
        ok: boolean;
        bundle: ConfigBundlePackage;
      }>(`${base}/api/client/bootstrap`, { token: adminToken });
      expect(
        adminBootstrapAfterAdminEdit.bundle.data.liveAutomationConfig?.dataPanel.primaryMetric,
      ).toBe('gmv');
      expect(
        adminBootstrapAfterAdminEdit.bundle.data.liveAutomationConfig?.dataPanel.secondaryMetrics,
      ).toEqual(['online_users', 'pay_users', 'gpm', 'qc_roi_1h']);
      expect(
        adminBootstrapAfterAdminEdit.bundle.data.liveAutomationConfig?.dataPanel.refreshIntervalSec,
      ).toBe(20);
      expect(
        adminBootstrapAfterAdminEdit.bundle.data.liveAutomationConfig?.dataPanel.qianchuanAavid,
      ).toBe('1999111222');
    } finally {
      await app.close();
    }
  });

  it('rejects unauthenticated or invalid data-panel-config requests with 401/400', async () => {
    const tempRoot = mkdtempSync(resolve(tmpdir(), 'jjzl-cloud-dp-val-'));
    cleanupDirs.push(tempRoot);

    const app = createCloudServer({
      host: '127.0.0.1',
      port: 0,
      dataDir: resolve(tempRoot, 'cloud-data'),
      adminDistDir: resolve(tempRoot, 'admin-dist'),
      extensionDistDir: resolve(tempRoot, 'extension-dist'),
      jwtSecret: 'test-secret-that-is-long-enough-123456',
      adminPassword: 'admin-test-pass',
    });
    const { port } = await app.start();
    const base = `http://127.0.0.1:${port}`;

    try {
      const unauthResp = await fetch(`${base}/api/client/data-panel-config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataPanel: { refreshIntervalSec: 10 } }),
      });
      expect(unauthResp.status).toBe(401);

      const login = await jsonRequest<{ ok: boolean; token: string }>(`${base}/api/auth/login`, {
        method: 'POST',
        body: JSON.stringify({ username: 'admin', password: 'admin-test-pass' }),
      });

      for (const badBody of [{}, { dataPanel: null }, { dataPanel: [] }, { dataPanel: 'bad' }]) {
        const resp = await fetch(`${base}/api/client/data-panel-config`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${login.token}`,
          },
          body: JSON.stringify(badBody),
        });
        expect(resp.status).toBe(400);
        const json = (await resp.json()) as { ok: boolean; error?: string };
        expect(json.ok).toBe(false);
      }
    } finally {
      await app.close();
    }
  });
});
