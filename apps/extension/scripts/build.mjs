import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as viteBuild } from 'vite';
import { build as esbuild } from 'esbuild';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const distDir = resolve(rootDir, 'dist');
const publicDir = resolve(rootDir, 'public');

function collectFiles(root, current = root) {
  const files = [];
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    if (entry.name === '.DS_Store') continue;
    const fullPath = join(current, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(root, fullPath));
    } else if (entry.isFile()) {
      files.push(fullPath);
    }
  }
  return files;
}

function computeBuildId(directory) {
  const excluded = new Set(['build-info.json', 'preconfig.json', 'USAGE.txt']);
  const files = collectFiles(directory)
    .map((filePath) => ({
      filePath,
      rel: relative(directory, filePath).replace(/\\/g, '/'),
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

async function main() {
  // 1. Build Side Panel React page with Vite (cleans dist)
  await viteBuild({
    configFile: resolve(rootDir, 'vite.config.ts'),
  });

  // 2. Bundle Content Script as classic self-contained IIFE
  await esbuild({
    entryPoints: [resolve(rootDir, 'src/content/index.ts')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'chrome120',
    outfile: resolve(distDir, 'content.js'),
    sourcemap: false,
    minify: false,
  });

  // 2b. Bundle Main-World read-only React bridge for Live Control console
  await esbuild({
    entryPoints: [resolve(rootDir, 'src/content/live-control-page-bridge.ts')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'chrome120',
    outfile: resolve(distDir, 'live-control-page-bridge.js'),
    sourcemap: false,
    minify: false,
  });

  // 2c. Bundle Main-World React bridge for Douyin live room yellow cart & popcard
  await esbuild({
    entryPoints: [resolve(rootDir, 'src/content/douyin-ecom-page-bridge.ts')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'chrome120',
    outfile: resolve(distDir, 'douyin-ecom-page-bridge.js'),
    sourcemap: false,
    minify: false,
  });

  // 2d. Bundle Compass & Qianchuan live data bridges & content scripts
  for (const scriptName of [
    'compass-page-bridge',
    'compass-content',
    'qianchuan-page-bridge',
    'qianchuan-content',
  ]) {
    await esbuild({
      entryPoints: [resolve(rootDir, `src/content/${scriptName}.ts`)],
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: 'chrome120',
      outfile: resolve(distDir, `${scriptName}.js`),
      sourcemap: false,
      minify: false,
    });
  }

  // 3. Bundle Background Service Worker as ESM
  await esbuild({
    entryPoints: [resolve(rootDir, 'src/background/service-worker.ts')],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'chrome120',
    outfile: resolve(distDir, 'background.js'),
    sourcemap: false,
    minify: false,
  });

  // 3b. Bundle Offscreen Audio Recorder as IIFE
  await esbuild({
    entryPoints: [resolve(rootDir, 'src/offscreen/audio-recorder.ts')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'chrome120',
    outfile: resolve(distDir, 'offscreen.js'),
    sourcemap: false,
    minify: false,
  });

  // 4. Copy manifest.json & icons into dist
  if (existsSync(publicDir)) {
    mkdirSync(distDir, { recursive: true });
    cpSync(publicDir, distDir, { recursive: true });
  }

  const packageJson = JSON.parse(readFileSync(resolve(rootDir, 'package.json'), 'utf8'));
  const buildInfo = {
    format: 'jjzl-extension-build',
    buildId: computeBuildId(distDir),
    appVersion: String(packageJson.version || '0.0.0'),
    builtAt: Date.now(),
  };
  writeFileSync(resolve(distDir, 'build-info.json'), `${JSON.stringify(buildInfo, null, 2)}\n`);

  console.log('Extension build complete:', distDir);
  console.log('Extension build ID:', buildInfo.buildId);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
