import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as viteBuild } from 'vite';
import { build as esbuild } from 'esbuild';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const distDir = resolve(rootDir, 'dist');
const publicDir = resolve(rootDir, 'public');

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

  // 4. Copy manifest.json & icons into dist
  if (existsSync(publicDir)) {
    mkdirSync(distDir, { recursive: true });
    cpSync(publicDir, distDir, { recursive: true });
  }

  console.log('Extension build complete:', distDir);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
