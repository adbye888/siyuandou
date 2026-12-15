import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const iconsDir = resolve(__dirname, '../public/icons');

// Build CRC32 table once
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function renderIconPng(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const radius = size * 0.24;
  const pad = Math.max(1, Math.floor(size * 0.06));
  const innerSize = size - pad * 2;

  const isInsideRoundedRect = (x, y) => {
    const lx = x - pad;
    const ly = y - pad;
    if (lx < 0 || ly < 0 || lx >= innerSize || ly >= innerSize) return false;
    const cx = lx < radius ? radius : lx > innerSize - radius ? innerSize - radius : lx;
    const cy = ly < radius ? radius : ly > innerSize - radius ? innerSize - radius : ly;
    const dx = lx - cx;
    const dy = ly - cy;
    return dx * dx + dy * dy <= radius * radius;
  };

  // Draw speech-bubble + spark glyph in crisp white inside rounded indigo/rose gradient
  const isGlyphPixel = (nx, ny) => {
    // Chat bubble box: x in [0.22, 0.78], y in [0.24, 0.66], tail at bottom-left
    const inBox = nx >= 0.23 && nx <= 0.77 && ny >= 0.25 && ny <= 0.65;
    const inInnerCut = nx >= 0.31 && nx <= 0.69 && ny >= 0.33 && ny <= 0.57;
    const inDot1 = Math.hypot(nx - 0.39, ny - 0.45) <= 0.045;
    const inDot2 = Math.hypot(nx - 0.50, ny - 0.45) <= 0.045;
    const inDot3 = Math.hypot(nx - 0.61, ny - 0.45) <= 0.045;
    const inTail = nx >= 0.31 && nx <= 0.46 && ny > 0.64 && ny <= 0.77 && ny - 0.64 <= 0.46 - nx + 0.03;
    return (inBox && !inInnerCut) || inDot1 || inDot2 || inDot3 || inTail;
  };

  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter none
    for (let x = 0; x < size; x += 1) {
      const idx = rowStart + 1 + x * 4;
      if (!isInsideRoundedRect(x + 0.5, y + 0.5)) {
        raw[idx] = 0;
        raw[idx + 1] = 0;
        raw[idx + 2] = 0;
        raw[idx + 3] = 0;
        continue;
      }

      const nx = (x + 0.5) / size;
      const ny = (y + 0.5) / size;
      if (isGlyphPixel(nx, ny)) {
        raw[idx] = 255;
        raw[idx + 1] = 255;
        raw[idx + 2] = 255;
        raw[idx + 3] = 255;
      } else {
        // Rich indigo-to-coral accent gradient
        const t = (nx + ny) * 0.5;
        raw[idx] = Math.round(37 + t * 188); // 37 -> 225
        raw[idx + 1] = Math.round(99 - t * 42); // 99 -> 57
        raw[idx + 2] = Math.round(235 - t * 125); // 235 -> 110
        raw[idx + 3] = 255;
      }
    }
  }

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

mkdirSync(iconsDir, { recursive: true });
for (const size of [16, 48, 128]) {
  const out = resolve(iconsDir, `icon-${size}.png`);
  writeFileSync(out, renderIconPng(size));
  console.log(`Generated ${out} (${size}x${size})`);
}
