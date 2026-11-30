import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';

const ICON_SIZES = [16, 32, 48, 128];
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let crc = i;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
    table[i] = crc >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(typeAscii, dataBuffer) {
  const typeBuf = Buffer.from(typeAscii, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(dataBuffer.length, 0);

  const crcInput = Buffer.concat([typeBuf, dataBuffer]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);

  return Buffer.concat([lenBuf, typeBuf, dataBuffer, crcBuf]);
}

export function encodeRgbaPng(width, height, rgba) {
  if (rgba.length !== width * height * 4) {
    throw new Error(`Expected ${width * height * 4} RGBA bytes, got ${rgba.length}`);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 6; // RGBA color type
  ihdr[10] = 0; // deflate compression
  ihdr[11] = 0; // adaptive filter 0
  ihdr[12] = 0; // non-interlaced

  const stride = width * 4;
  const rawScanlines = Buffer.alloc(height * (1 + stride));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + stride);
    rawScanlines[rowStart] = 0; // Filter type 0 (None)
    rgba.copy(rawScanlines, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = deflateSync(rawScanlines, { level: 9 });

  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function insideRoundedRect(nx, ny, halfExtent, radius) {
  const dx = Math.max(Math.abs(nx) - (halfExtent - radius), 0);
  const dy = Math.max(Math.abs(ny) - (halfExtent - radius), 0);
  return Math.hypot(dx, dy) <= radius;
}

function insideShield(nx, ny, scale = 1) {
  const x = nx / scale;
  const y = ny / scale;
  if (y < -0.58 || y > 0.64) return false;
  if (y <= -0.34) {
    // Crested top shoulders
    const progress = (y - -0.58) / 0.24;
    const maxWidth = lerp(0.06, 0.50, clamp01(progress));
    return Math.abs(x) <= maxWidth;
  }
  if (y <= 0.06) {
    return Math.abs(x) <= 0.50;
  }
  const taper = 1 - (y - 0.06) / 0.58;
  const maxWidth = 0.50 * Math.pow(clamp01(taper), 0.78);
  return Math.abs(x) <= maxWidth;
}

function sampleSubpixel(nx, ny) {
  // nx, ny in [-1, 1]
  if (!insideRoundedRect(nx, ny, 0.92, 0.24)) {
    return [0, 0, 0, 0];
  }

  // Obsidian -> deep indigo background gradient
  const diag = clamp01((nx + ny + 2) / 4);
  let r = lerp(17, 36, diag);
  let g = lerp(21, 32, diag);
  let b = lerp(38, 76, diag);

  // Subtle rounded inner border highlight
  if (!insideRoundedRect(nx, ny, 0.87, 0.20)) {
    r = lerp(r, 97, 0.45);
    g = lerp(g, 84, 0.45);
    b = lerp(b, 232, 0.45);
  }

  // Outer VaultLens Indigo shield
  if (insideShield(nx, ny, 1.0)) {
    const shieldGrad = clamp01((ny + 0.58) / 1.22);
    r = lerp(124, 78, shieldGrad);
    g = lerp(110, 68, shieldGrad);
    b = lerp(246, 218, shieldGrad);

    // Inner obsidian shield recess
    if (insideShield(nx, ny, 0.80)) {
      r = lerp(18, 28, shieldGrad);
      g = lerp(25, 38, shieldGrad);
      b = lerp(42, 62, shieldGrad);
    }

    // Vivid Emerald privacy core
    const coreDist = Math.hypot(nx, ny + 0.02);
    if (coreDist <= 0.25) {
      const coreGlow = clamp01(1 - coreDist / 0.25);
      r = lerp(8, 28, coreGlow);
      g = lerp(138, 214, coreGlow);
      b = lerp(105, 154, coreGlow);

      // Crisp luminous privacy center point
      if (coreDist <= 0.09) {
        r = 232;
        g = 252;
        b = 245;
      }
    }
  }

  return [Math.round(r), Math.round(g), Math.round(b), 255];
}

export function renderVaultLensIconPng(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const samples = 4;

  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;

      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const u = (px + (sx + 0.5) / samples) / size;
          const v = (py + (sy + 0.5) / samples) / size;
          const nx = u * 2 - 1;
          const ny = v * 2 - 1;
          const [sr, sg, sb, sa] = sampleSubpixel(nx, ny);
          const alphaWeight = sa / 255;
          accR += sr * alphaWeight;
          accG += sg * alphaWeight;
          accB += sb * alphaWeight;
          accA += sa;
        }
      }

      const totalSamples = samples * samples;
      const finalAlpha = Math.round(accA / totalSamples);
      const offset = (py * size + px) * 4;
      if (finalAlpha === 0) {
        rgba[offset] = 0;
        rgba[offset + 1] = 0;
        rgba[offset + 2] = 0;
        rgba[offset + 3] = 0;
      } else {
        const alphaSum = accA / 255;
        rgba[offset] = Math.round(accR / alphaSum);
        rgba[offset + 1] = Math.round(accG / alphaSum);
        rgba[offset + 2] = Math.round(accB / alphaSum);
        rgba[offset + 3] = finalAlpha;
      }
    }
  }

  return encodeRgbaPng(size, size, rgba);
}

export function generateExtensionIcons(
  outputDir = resolve(dirname(fileURLToPath(import.meta.url)), '../public/icons'),
) {
  mkdirSync(outputDir, { recursive: true });
  const writtenPaths = [];
  for (const size of ICON_SIZES) {
    const targetPath = resolve(outputDir, `icon-${size}.png`);
    const pngBuffer = renderVaultLensIconPng(size);
    writeFileSync(targetPath, pngBuffer);
    writtenPaths.push(targetPath);
  }
  return writtenPaths;
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : '';
if (import.meta.url === invokedPath) {
  generateExtensionIcons();
}
