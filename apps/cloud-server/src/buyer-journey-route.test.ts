import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BuyerJourneyVersion } from '@douyin-assistant/shared';
import { createCloudServer } from './index.js';
import type { CloudChatExecutionResult } from './llm-executor.js';

const cleanupDirs: string[] = [];

afterEach(() => {
  for (const dir of cleanupDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function rawJsonRequest<T>(
  url: string,
  options: RequestInit & { token?: string } = {},
): Promise<{ status: number; data: T }> {
  const { token, ...init } = options;
  const resp = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers || {}),
    },
  });
  return {
    status: resp.status,
    data: (await resp.json()) as T,
  };
}

describe('POST /api/admin/buyer-journey/generate', () => {
  it('enforces admin auth, generates local scripts, handles missing API key fallback, and parses mocked AI versions', async () => {
    const tempRoot = mkdtempSync(resolve(tmpdir(), 'jjzl-bj-route-'));
    cleanupDirs.push(tempRoot);

    let mockMode: 'success' | 'fail' = 'success';
    const mockChatExecutor = async (): Promise<CloudChatExecutionResult> => {
      if (mockMode === 'fail') {
        return {
          ok: false,
          status: 502,
          latencyMs: 32,
          thinkingEnabled: false,
          streamed: false,
          url: 'https://mock.llm.local/v1/chat/completions',
          rawText: '',
          error: 'HTTP 502: Bad Gateway',
        };
      }
      return {
        ok: true,
        status: 200,
        latencyMs: 145,
        thinkingEnabled: false,
        streamed: false,
        url: 'https://mock.llm.local/v1/chat/completions',
        rawText: JSON.stringify({
          versions: [
            {
              title: '颜值配色控·2号',
              persona: 'style',
              targetLinkNo: '2号',
              replies: [
                '2号还有奶白吗',
                '2号岩板看下质感',
                '2号放卧室显乱吗',
                '2号券后多少包邮吗',
                '那我先拍2号奶白',
              ],
            },
            {
              title: '材质承重控·2号',
              persona: 'quality',
              targetLinkNo: '2号',
              replies: [
                '2号拉近看下做工',
                '2号不锈钢多厚呀',
                '挂冬衣会摇晃吗',
                '破损包赔几年质保',
                '行拍2号顶配款',
              ],
            },
          ],
        }),
      };
    };

    const app = createCloudServer({
      host: '127.0.0.1',
      port: 0,
      dataDir: resolve(tempRoot, 'cloud-data'),
      adminDistDir: resolve(tempRoot, 'admin-dist'),
      extensionDistDir: resolve(tempRoot, 'ext-dist'),
      jwtSecret: 'test-secret-that-is-long-enough-123456',
      adminPassword: 'admin-test-pass',
      buyerJourneyChatExecutor: mockChatExecutor,
    });
    const { port } = await app.start();
    const base = `http://127.0.0.1:${port}`;

    try {
      // 1. Unauthenticated -> 401
      const unauth = await rawJsonRequest<{ ok: boolean }>(`${base}/api/admin/buyer-journey/generate`, {
        method: 'POST',
        body: JSON.stringify({ mode: 'local' }),
      });
      expect(unauth.status).toBe(401);
      expect(unauth.data.ok).toBe(false);

      // Login as admin and create an operator user
      const adminLogin = await rawJsonRequest<{ ok: boolean; token: string }>(`${base}/api/auth/login`, {
        method: 'POST',
        body: JSON.stringify({ username: 'admin', password: 'admin-test-pass' }),
      });
      expect(adminLogin.data.ok).toBe(true);
      const adminToken = adminLogin.data.token;

      await rawJsonRequest(`${base}/api/admin/users`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          username: 'op1',
          password: 'op1password',
          displayName: '运营1',
          role: 'operator',
        }),
      });
      const opLogin = await rawJsonRequest<{ ok: boolean; token: string }>(`${base}/api/auth/login`, {
        method: 'POST',
        body: JSON.stringify({ username: 'op1', password: 'op1password' }),
      });
      const opForbidden = await rawJsonRequest<{ ok: boolean }>(`${base}/api/admin/buyer-journey/generate`, {
        method: 'POST',
        token: opLogin.data.token,
        body: JSON.stringify({ mode: 'local' }),
      });
      expect(opForbidden.status).toBe(403);
      expect(opForbidden.data.ok).toBe(false);

      // 2. Local mode -> 6 distinct versions anchored to 2号链接
      const localRes = await rawJsonRequest<{
        ok: boolean;
        source?: string;
        versions?: BuyerJourneyVersion[];
      }>(`${base}/api/admin/buyer-journey/generate`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          mode: 'local',
          targetLinkNo: '2号链接',
          versionCount: 6,
          focusTargetLink: true,
        }),
      });
      expect(localRes.status).toBe(200);
      expect(localRes.data.ok).toBe(true);
      expect(localRes.data.source).toBe('local');
      expect(localRes.data.versions).toHaveLength(6);
      expect(localRes.data.versions?.[0].steps.length).toBe(5);
      expect(localRes.data.versions?.[0].targetLinkNo).toBe('2号');

      // 3. AI mode without API key -> ok: false + fallbackVersions
      const noKeyRes = await rawJsonRequest<{
        ok: boolean;
        error?: string;
        fallbackVersions?: BuyerJourneyVersion[];
      }>(`${base}/api/admin/buyer-journey/generate`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          mode: 'ai',
          targetLinkNo: '2号链接',
          versionCount: 3,
        }),
      });
      expect(noKeyRes.status).toBe(200);
      expect(noKeyRes.data.ok).toBe(false);
      expect(noKeyRes.data.error).toContain('API Key');
      expect(noKeyRes.data.fallbackVersions).toHaveLength(3);

      // Configure API key in team config
      const teamState = app.store.getTeamRawState().state;
      app.store.updateTeamRawState(
        {
          state: {
            ...teamState,
            llmConfig: {
              ...teamState.llmConfig,
              baseUrl: 'https://mock.llm.local/v1',
              model: 'mock-fast-model',
              apiKey: 'sk-mock-123456',
            },
          },
        },
        'test',
      );

      // 4. AI mode with mocked chatExecutor success
      mockMode = 'success';
      const aiRes = await rawJsonRequest<{
        ok: boolean;
        source?: string;
        model?: string;
        latencyMs?: number;
        versions?: BuyerJourneyVersion[];
      }>(`${base}/api/admin/buyer-journey/generate`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          mode: 'ai',
          targetLinkNo: '2号链接',
          versionCount: 3,
        }),
      });
      expect(aiRes.status).toBe(200);
      expect(aiRes.data.ok).toBe(true);
      expect(aiRes.data.source).toBe('ai');
      expect(aiRes.data.model).toBe('mock-fast-model');
      expect(aiRes.data.latencyMs).toBe(145);
      expect(aiRes.data.versions).toHaveLength(2);
      expect(aiRes.data.versions?.[0].steps.map((s) => s.item.text)).toEqual([
        '2号还有奶白吗',
        '2号岩板看下质感',
        '2号放卧室显乱吗',
        '2号券后多少包邮吗',
        '那我先拍2号奶白',
      ]);

      // 5. AI mode failure -> ok: false + fallbackVersions
      mockMode = 'fail';
      const aiFailRes = await rawJsonRequest<{
        ok: boolean;
        error?: string;
        fallbackVersions?: BuyerJourneyVersion[];
      }>(`${base}/api/admin/buyer-journey/generate`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          mode: 'ai',
          targetLinkNo: '2号链接',
          versionCount: 3,
        }),
      });
      expect(aiFailRes.status).toBe(200);
      expect(aiFailRes.data.ok).toBe(false);
      expect(aiFailRes.data.error).toContain('HTTP 502');
      expect(aiFailRes.data.fallbackVersions).toHaveLength(3);
    } finally {
      await app.close();
    }
  });

  it('includes the 8th product in LLM prompt messages when store has 8 products and targetLinkNo is 8号链接', async () => {
    const tempRoot = mkdtempSync(resolve(tmpdir(), 'jjzl-bj-8th-'));
    cleanupDirs.push(tempRoot);

    let capturedMessages: Array<{ role: string; content: unknown }> = [];
    const mockChatExecutor: typeof import('./llm-executor.js').executeCloudChatCompletion = async (
      params,
    ) => {
      capturedMessages = params.messages as Array<{ role: string; content: unknown }>;
      return {
        ok: true,
        status: 200,
        latencyMs: 50,
        thinkingEnabled: false,
        streamed: false,
        url: 'https://mock.llm.local/v1/chat/completions',
        rawText: JSON.stringify({
          versions: [
            {
              title: '颜值配色控·8号',
              persona: 'style',
              targetLinkNo: '8号',
              replies: [
                '8号玄关架看看',
                '8号多层实木吗',
                '8号靠墙占地方吗',
                '8号券后多少包邮',
                '那拍8号胡桃色',
              ],
            },
          ],
        }),
      };
    };

    const app = createCloudServer({
      host: '127.0.0.1',
      port: 0,
      dataDir: resolve(tempRoot, 'cloud-data'),
      adminDistDir: resolve(tempRoot, 'admin-dist'),
      extensionDistDir: resolve(tempRoot, 'ext-dist'),
      jwtSecret: 'test-secret-that-is-long-enough-123456',
      adminPassword: 'admin-test-pass',
      buyerJourneyChatExecutor: mockChatExecutor,
    });
    const { port } = await app.start();
    const base = `http://127.0.0.1:${port}`;

    try {
      const adminLogin = await rawJsonRequest<{ ok: boolean; token: string }>(
        `${base}/api/auth/login`,
        {
          method: 'POST',
          body: JSON.stringify({ username: 'admin', password: 'admin-test-pass' }),
        },
      );
      expect(adminLogin.data.ok).toBe(true);
      const adminToken = adminLogin.data.token;

      const teamState = app.store.getTeamRawState().state;
      const baseProd = teamState.products[0];
      const eightProducts = Array.from({ length: 8 }, (_, idx) => {
        const num = idx + 1;
        return {
          ...baseProd,
          id: `prod_eight_${num}`,
          linkNo: `${num}号链接`,
          name: num === 8 ? '第8款胡桃木悬浮玄关架' : `测试商品${num}号`,
          priceInfo: num === 8 ? '券后399元' : `${100 + num * 10}元`,
          enabled: true,
        };
      });

      const activeStore = teamState.stores.find((s) => s.id === teamState.activeStoreId);
      app.store.updateTeamRawState(
        {
          state: {
            ...teamState,
            products: eightProducts,
            stores: teamState.stores.map((s) =>
              s.id === activeStore?.id ? { ...s, products: eightProducts } : s,
            ),
            llmConfig: {
              ...teamState.llmConfig,
              baseUrl: 'https://mock.llm.local/v1',
              model: 'mock-fast-model',
              apiKey: 'sk-mock-123456',
              maxProductsInPrompt: 5,
            },
          },
        },
        'test',
      );

      const res = await rawJsonRequest<{
        ok: boolean;
        versions?: BuyerJourneyVersion[];
      }>(`${base}/api/admin/buyer-journey/generate`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          mode: 'ai',
          targetLinkNo: '8号链接',
          versionCount: 3,
        }),
      });
      expect(res.status).toBe(200);
      expect(res.data.ok).toBe(true);
      expect(capturedMessages.length).toBeGreaterThanOrEqual(2);
      const userPrompt = String(capturedMessages[1]?.content || '');
      expect(userPrompt).toContain('8号链接');
      expect(userPrompt).toContain('第8款胡桃木悬浮玄关架');
      expect(userPrompt).toContain('券后399元');
    } finally {
      await app.close();
    }
  });

  it('filters forbidden phrases and host-voice steps from generated buyer journey versions and drops empty versions', async () => {
    const tempRoot = mkdtempSync(resolve(tmpdir(), 'jjzl-bj-filter-'));
    cleanupDirs.push(tempRoot);

    const mockChatExecutor = async (): Promise<CloudChatExecutionResult> => ({
      ok: true,
      status: 200,
      latencyMs: 60,
      thinkingEnabled: false,
      streamed: false,
      url: 'https://mock.llm.local/v1/chat/completions',
      rawText: JSON.stringify({
        versions: [
          {
            title: '全违规版本（应整条被丢弃）',
            persona: 'price',
            targetLinkNo: '1号',
            replies: [
              '家人们扣1，主播帮你安排1号',
              '1号今天全网最低价包终身质保吗',
            ],
          },
          {
            title: '混合版本（应仅保留合规买家短问）',
            persona: 'style',
            targetLinkNo: '1号',
            replies: [
              '1号还有奶白色吗',
              '全网最低价是真的吗',
              '想看1号的家人扣“1号”，主播马上报号',
              '1号放卧室占地方吗',
            ],
          },
        ],
      }),
    });

    const app = createCloudServer({
      host: '127.0.0.1',
      port: 0,
      dataDir: resolve(tempRoot, 'cloud-data'),
      adminDistDir: resolve(tempRoot, 'admin-dist'),
      extensionDistDir: resolve(tempRoot, 'ext-dist'),
      jwtSecret: 'test-secret-that-is-long-enough-123456',
      adminPassword: 'admin-test-pass',
      buyerJourneyChatExecutor: mockChatExecutor,
    });
    const { port } = await app.start();
    const base = `http://127.0.0.1:${port}`;

    try {
      const adminToken = (
        await rawJsonRequest<{ ok: boolean; token: string }>(`${base}/api/auth/login`, {
          method: 'POST',
          body: JSON.stringify({ username: 'admin', password: 'admin-test-pass' }),
        })
      ).data.token;

      const teamState = app.store.getTeamRawState().state;
      app.store.updateTeamRawState(
        {
          state: {
            ...teamState,
            llmConfig: {
              ...teamState.llmConfig,
              baseUrl: 'https://mock.llm.local/v1',
              model: 'mock-fast-model',
              apiKey: 'sk-mock-123456',
              forbiddenPhrases: ['全网最低价', '包终身质保'],
            },
          },
        },
        'test',
      );

      const res = await rawJsonRequest<{
        ok: boolean;
        versions?: BuyerJourneyVersion[];
      }>(`${base}/api/admin/buyer-journey/generate`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          mode: 'ai',
          targetLinkNo: '1号链接',
          versionCount: 3,
        }),
      });
      expect(res.status).toBe(200);
      expect(res.data.ok).toBe(true);
      expect(res.data.versions).toHaveLength(1);
      expect(res.data.versions?.[0].steps.map((s) => s.item.text)).toEqual([
        '1号还有奶白色吗',
        '1号放卧室占地方吗',
      ]);
    } finally {
      await app.close();
    }
  });
});
