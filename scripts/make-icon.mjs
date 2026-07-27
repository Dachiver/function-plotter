// 生成应用图标 build/icon.ico:程序化绘制 256×256 PNG(圆角矩形渐变底 + 白色正弦曲线),
// 再封装为 PNG-in-ICO。无任何图像依赖:像素级绘制(4× 超采样抗锯齿)+ node:zlib 手工编码 PNG。
// 运行:node scripts/make-icon.mjs
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SS = 4; // 超采样倍率(抗锯齿)

// ---------- 极简 PNG 编码器(RGBA8,无隔行,扫描线 filter=0) ----------
const CRC_TABLE = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c;
}
function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

// rgba: Buffer,长度 width*height*4
export function encodePNG(width, height, rgba) {
  if (rgba.length !== width * height * 4) throw new Error('RGBA 缓冲长度与尺寸不符');
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 位深
  ihdr[9] = 6; // 颜色类型 RGBA
  // [10]压缩 [11]过滤 [12]隔行 均为 0
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------- 图标绘制:圆角矩形渐变底 + 轴线 + 白色正弦曲线 ----------
export function drawIcon(size = 256) {
  const S = size * SS;
  const img = new Uint8Array(S * S * 4);
  const cTop = [0x2b, 0x93, 0xc7];
  const cBot = [0x4f, 0xc3, 0xf7];
  const radius = S * 0.22;
  const axisHalf = S * 0.006;
  const amp = S * 0.21;
  const strokeHalf = S * 0.024;
  const periods = 1.3;

  for (let y = 0; y < S; y++) {
    const t = y / (S - 1);
    const g = cTop.map((c, i) => Math.round(c + (cBot[i] - c) * t));
    // 该像素列处的正弦曲线中心 y(相位:左端起始于低位,向上穿越中心)
    for (let x = 0; x < S; x++) {
      const o = (y * S + x) * 4;
      // 圆角矩形掩膜(硬边,靠超采样取平均获得抗锯齿)
      const cx = Math.min(Math.max(x, radius), S - radius);
      const cy = Math.min(Math.max(y, radius), S - radius);
      if (Math.hypot(x - cx, y - cy) > radius) continue; // 透明
      img[o] = g[0];
      img[o + 1] = g[1];
      img[o + 2] = g[2];
      img[o + 3] = 255;
      // 轴线(淡白)
      if (Math.abs(x - S / 2) < axisHalf || Math.abs(y - S / 2) < axisHalf) {
        img[o] = Math.round(img[o] * 0.84 + 255 * 0.16);
        img[o + 1] = Math.round(img[o + 1] * 0.84 + 255 * 0.16);
        img[o + 2] = Math.round(img[o + 2] * 0.84 + 255 * 0.16);
      }
      // 正弦曲线(纯白)
      const curveY = S / 2 - amp * Math.sin(2 * Math.PI * periods * (x / S) - Math.PI * 0.65);
      if (Math.abs(y - curveY) < strokeHalf) {
        img[o] = 255;
        img[o + 1] = 255;
        img[o + 2] = 255;
      }
    }
  }

  // 4× 超采样 → 目标尺寸(盒式平均)
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let dy = 0; dy < SS; dy++) {
        for (let dx = 0; dx < SS; dx++) {
          const o = ((y * SS + dy) * S + (x * SS + dx)) * 4;
          r += img[o]; g += img[o + 1]; b += img[o + 2]; a += img[o + 3];
        }
      }
      const n = SS * SS;
      const o = (y * size + x) * 4;
      out[o] = Math.round(r / n);
      out[o + 1] = Math.round(g / n);
      out[o + 2] = Math.round(b / n);
      out[o + 3] = Math.round(a / n);
    }
  }
  return out;
}

// ---------- PNG → ICO(单幅 256×256,宽高字节按规范取 0) ----------
export function wrapICO(png) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(1, 4); // count
  const entry = Buffer.alloc(16);
  // [0]宽=0(256) [1]高=0(256) [2]调色板=0 [3]保留=0
  entry.writeUInt16LE(1, 4); // planes
  entry.writeUInt16LE(32, 6); // bitcount
  entry.writeUInt32LE(png.length, 8);
  entry.writeUInt32LE(6 + 16, 12); // 图像偏移 = 22
  return Buffer.concat([header, entry, png]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const png = encodePNG(256, 256, drawIcon(256));
  const ico = wrapICO(png);
  mkdirSync(join(ROOT, 'build'), { recursive: true });
  const out = join(ROOT, 'build', 'icon.ico');
  writeFileSync(out, ico);
  console.log(`图标已生成: ${out} (ICO ${ico.length} 字节, 内嵌 PNG ${png.length} 字节)`);
}
