import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { APP_SEMVER, type ExtensionPreconfig } from '@douyin-assistant/shared';
import { createZip, type ZipEntryInput } from './zip.js';

function collectFiles(rootDir: string, currentDir = rootDir): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    if (entry.name === '.DS_Store') continue;
    const fullPath = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(rootDir, fullPath));
    } else if (entry.isFile()) {
      files.push(fullPath);
    }
  }
  return files;
}

function normalizeOrigin(serverUrl: string): string {
  let url: URL;
  try {
    url = new URL(serverUrl);
  } catch {
    throw new Error('云端访问地址格式不正确，无法生成插件包');
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.origin === 'null') {
    throw new Error('云端访问地址必须使用有效的 http/https 协议，无法生成插件包');
  }
  return `${url.origin}/*`;
}

export function computeExtensionBuildId(extensionDistDir: string): string {
  const distDir = resolve(extensionDistDir);
  if (!existsSync(distDir)) {
    throw new Error('扩展构建产物不存在，请先在服务器执行 pnpm build:ext');
  }
  const excluded = new Set(['build-info.json', 'preconfig.json', 'USAGE.txt']);
  const files = collectFiles(distDir)
    .map((filePath) => ({
      filePath,
      rel: relative(distDir, filePath).replace(/\\/g, '/'),
    }))
    .filter((entry) => !excluded.has(entry.rel))
    .sort((a, b) => a.rel.localeCompare(b.rel));
  const hash = createHash('sha256');
  for (const entry of files) {
    hash.update(entry.rel);
    hash.update('\0');
    hash.update(readFileSync(entry.filePath));
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 20);
}

export function getExtensionDistBuiltAt(extensionDistDir: string): number {
  try {
    const manifestPath = resolve(extensionDistDir, 'manifest.json');
    if (existsSync(manifestPath)) {
      return Math.round(statSync(manifestPath).mtimeMs);
    }
  } catch {
    // ignore stat failure
  }
  return Date.now();
}

export function buildPreconfiguredExtensionZip(options: {
  extensionDistDir: string;
  serverUrl: string;
  preconfig: ExtensionPreconfig;
  packageName: string;
  expiresAt?: number;
  buildRevision?: number;
}): Buffer {
  const distDir = resolve(options.extensionDistDir);
  if (!existsSync(distDir)) {
    throw new Error('扩展构建产物不存在，请先在服务器执行 pnpm build:ext');
  }

  const entries: ZipEntryInput[] = [];
  const originPattern = normalizeOrigin(options.serverUrl);
  const buildId = computeExtensionBuildId(distDir);

  for (const filePath of collectFiles(distDir)) {
    const rel = relative(distDir, filePath).replace(/\\/g, '/');
    if (rel === 'preconfig.json' || rel === 'USAGE.txt' || rel === 'build-info.json') continue;
    if (rel === 'manifest.json') {
      const manifest = JSON.parse(readFileSync(filePath, 'utf8')) as Record<string, unknown>;
      const hosts = new Set<string>(
        Array.isArray(manifest.host_permissions)
          ? (manifest.host_permissions as string[])
          : [],
      );
      hosts.add('<all_urls>');
      hosts.add('https://douyin.com/*');
      hosts.add('https://*.douyin.com/*');
      hosts.add(originPattern);
      manifest.host_permissions = [...hosts];
      entries.push({ path: rel, data: `${JSON.stringify(manifest, null, 2)}\n` });
      continue;
    }
    entries.push({ path: rel, data: readFileSync(filePath) });
  }

  entries.push({
    path: 'preconfig.json',
    data: `${JSON.stringify(options.preconfig, null, 2)}\n`,
  });
  entries.push({
    path: 'build-info.json',
    data: `${JSON.stringify(
      {
        format: 'jjzl-extension-build',
        buildId,
        appVersion: APP_SEMVER,
        ...(typeof options.buildRevision === 'number'
          ? { buildRevision: options.buildRevision }
          : {}),
        builtAt: getExtensionDistBuiltAt(distDir),
      },
      null,
      2,
    )}\n`,
  });

  const expiresLine = options.expiresAt
    ? `激活码有效期至：${new Date(options.expiresAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}`
    : '激活码长期有效，后台停用/删除插件包后不可再激活';

  entries.push({
    path: 'USAGE.txt',
    data: [
      `${options.packageName} · 预配置浏览器插件使用说明`,
      '',
      '1. 解压整个压缩包到固定文件夹，不要只解压其中某一个文件。',
      '2. 打开 Chrome / Edge 地址栏 chrome://extensions/（Edge 为 edge://extensions/）。',
      '3. 打开右上角“开发者模式”，点击“加载已解压的扩展程序”，选择解压后的文件夹。',
      '4. 打开抖音页面（https://douyin.com 或任意 *.douyin.com 子域名，例如 https://live.douyin.com/...）。',
      '5. 插件首次启动会自动激活账号并同步后台配置，无需手动输入账号密码；如网络暂时不可用，等待数秒后刷新直播间即可自动重试。',
      '6. 点击浏览器右上角插件图标可打开侧边栏；抖音页面右侧同时会显示可收起的悬浮工作台。每次打开先选择管理员答疑、暖场提问或双模式。',
      '7. 插件会自动检测服务器新版构建，并在侧边栏或悬浮抽屉提示更新；下载新包解压覆盖后在扩展页点击“重新加载”。',
      '8. 后台提醒采用非阻塞通知卡和顶部弹幕条，不会覆盖直播画面或阻断操作。',
      '',
      `云端地址：${options.serverUrl}`,
      expiresLine,
      '安全提示：压缩包包含预登录激活码，请勿转发给无关人员。',
    ].join('\r\n'),
  });

  return createZip(entries);
}
