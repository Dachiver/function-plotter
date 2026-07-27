// GIF89a 编码器:RGBA 帧序列 → 单文件 GIF(全局 256 色调色板 + LZW 压缩)。
// 无 DOM 依赖,可在 Node 中直接 import 测试(record.js 的「导出 GIF」基于此)。

// ---------- 调色板 ----------
// 索引 0..215:6×6×6 RGB 立方体(每通道取 0/51/…/255);216..255:40 级灰度斜坡(0..255 等距)。
// 绘图以线条/坐标轴为主,灰色出现频繁,细灰阶可显著减少灰底的量化噪点。
const GRAY_BASE = 216;
const GRAY_COUNT = 40;

export function buildPalette() {
  const pal = new Uint8Array(256 * 3);
  let p = 0;
  for (let r = 0; r < 6; r++) {
    for (let g = 0; g < 6; g++) {
      for (let b = 0; b < 6; b++) {
        pal[p++] = r * 51;
        pal[p++] = g * 51;
        pal[p++] = b * 51;
      }
    }
  }
  for (let i = 0; i < GRAY_COUNT; i++) {
    const v = Math.round((i * 255) / (GRAY_COUNT - 1));
    pal[p++] = v;
    pal[p++] = v;
    pal[p++] = v;
  }
  return pal;
}

// 灰度快路径:纯灰像素只在「可表灰色」中找最近项(灰坡 ±1 候选 + 立方体对角线 ±1 候选)。
function grayIndex(v) {
  let best = -1;
  let bestD = Infinity;
  const consider = (idx, level) => {
    const d = Math.abs(level - v);
    if (d < bestD) { bestD = d; best = idx; }
  };
  const gi = Math.max(0, Math.min(GRAY_COUNT - 1, Math.round((v * (GRAY_COUNT - 1)) / 255)));
  for (let i = gi - 1; i <= gi + 1; i++) {
    if (i >= 0 && i < GRAY_COUNT) consider(GRAY_BASE + i, Math.round((i * 255) / (GRAY_COUNT - 1)));
  }
  const ci = Math.max(0, Math.min(5, Math.round(v / 51)));
  for (let k = ci - 1; k <= ci + 1; k++) {
    if (k >= 0 && k <= 5) consider(k * 43, k * 51); // 立方体灰色项 (k,k,k) → 索引 36k+6k+k
  }
  return best;
}

// 32³ 查找表:(r>>3, g>>3, b>>3) → 调色板索引。以格子中心色对全部 256 项做最近匹配,
// 建表一次约 3.3 万×256 次运算,之后每像素仅一次查表(逐像素全表搜索在 800×600×60 帧下不可行)。
function buildLUT() {
  const pal = getPalette();
  const lut = new Uint8Array(32 * 32 * 32);
  let t = 0;
  for (let ri = 0; ri < 32; ri++) {
    const r = (ri << 3) + 4;
    for (let gi = 0; gi < 32; gi++) {
      const g = (gi << 3) + 4;
      for (let bi = 0; bi < 32; bi++) {
        const b = (bi << 3) + 4;
        let best = 0;
        let bestD = Infinity;
        for (let i = 0; i < 256; i++) {
          const dr = pal[i * 3] - r;
          const dg = pal[i * 3 + 1] - g;
          const db = pal[i * 3 + 2] - b;
          const d = dr * dr + dg * dg + db * db;
          if (d < bestD) { bestD = d; best = i; }
        }
        lut[t++] = best;
      }
    }
  }
  return lut;
}

let paletteCache = null;
let lutCache = null;
function getPalette() { return paletteCache || (paletteCache = buildPalette()); }
function getLUT() { return lutCache || (lutCache = buildLUT()); }

// RGBA → 调色板索引。半透明像素合成到白底(与绘图页底色一致;GIF 不支持半透明,此处不做透明索引)。
export function rgbaToIndices(rgba, lut = getLUT()) {
  const n = rgba.length >> 2;
  const out = new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    let r = rgba[j];
    let g = rgba[j + 1];
    let b = rgba[j + 2];
    const a = rgba[j + 3];
    if (a < 255) {
      r = Math.round((r * a + 255 * (255 - a)) / 255);
      g = Math.round((g * a + 255 * (255 - a)) / 255);
      b = Math.round((b * a + 255 * (255 - a)) / 255);
    }
    if (Math.abs(r - g) <= 2 && Math.abs(g - b) <= 2 && Math.abs(r - b) <= 2) {
      out[i] = grayIndex(Math.round((r + g + b) / 3));
    } else {
      out[i] = lut[((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)];
    }
  }
  return out;
}

// ---------- LZW(GIF 变长码:9→12 位,字典满发清除码) ----------
// 码流 LSB 优先打包;返回纯数据字节(不含子块封装)。
export function lzwEncode(indices) {
  const MIN_CODE_SIZE = 8;
  const CLEAR = 1 << MIN_CODE_SIZE; // 256
  const EOI = CLEAR + 1; // 257
  const TABLE_FULL = 1 << 12; // 4096
  const bytes = [];
  let acc = 0;
  let accBits = 0;
  let codeSize = MIN_CODE_SIZE + 1;
  const emit = (code) => {
    acc |= code << accBits;
    accBits += codeSize;
    while (accBits >= 8) {
      bytes.push(acc & 255);
      acc >>>= 8;
      accBits -= 8;
    }
  };
  let dict = new Map(); // (prefixCode << 8) | k → 码字
  let nextCode = EOI + 1;
  emit(CLEAR);
  if (indices.length === 0) {
    emit(EOI);
    if (accBits > 0) bytes.push(acc & 255);
    return new Uint8Array(bytes);
  }
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = (prefix << 8) | k;
    const hit = dict.get(key);
    if (hit !== undefined) { prefix = hit; continue; }
    emit(prefix);
    if (nextCode < TABLE_FULL) {
      if (nextCode >= (1 << codeSize)) codeSize++; // 新码字将以当前位宽被引用,先扩位宽
      dict.set(key, nextCode++);
    } else {
      emit(CLEAR); // 字典满:清除重建(解码端同步复位)
      dict.clear();
      nextCode = EOI + 1;
      codeSize = MIN_CODE_SIZE + 1;
    }
    prefix = k;
  }
  emit(prefix);
  emit(EOI);
  if (accBits > 0) bytes.push(acc & 255);
  return new Uint8Array(bytes);
}

// ---------- GIF89a 文件组装 ----------
/**
 * @param {object} opts
 * @param {number} opts.width 帧宽(1..65535)
 * @param {number} opts.height 帧高(1..65535)
 * @param {Uint8ClampedArray[]} opts.frames 每帧 RGBA,长度必须恒为 width*height*4
 * @param {number} [opts.delayCs=5] 帧延迟(百分之一秒)
 * @param {boolean} [opts.loop=true] 写入 NETSCAPE2.0 无限循环扩展
 * @returns {Uint8Array} 完整 GIF 文件字节
 */
export function createGIF({ width, height, frames, delayCs = 5, loop = true }) {
  if (!Number.isInteger(width) || !Number.isInteger(height)
    || width < 1 || height < 1 || width > 65535 || height > 65535) {
    throw new Error(`非法 GIF 尺寸 ${width}×${height}`);
  }
  if (!frames || frames.length === 0) throw new Error('至少需要一帧');
  const npix = width * height;
  for (let i = 0; i < frames.length; i++) {
    if (!frames[i] || frames[i].length !== npix * 4) {
      throw new Error(`第 ${i + 1} 帧尺寸与其余帧不一致(GIF 要求所有帧同尺寸)`);
    }
  }
  const delay = Math.max(0, Math.min(65535, Math.round(delayCs)));
  const pal = getPalette();
  const lut = getLUT();

  const out = [];
  const u16 = (v) => { out.push(v & 255, (v >> 8) & 255); };
  const str = (s) => { for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i)); };

  // 文件头 + 逻辑屏幕描述符(全局色表 256 色)
  str('GIF89a');
  u16(width);
  u16(height);
  out.push(0xF7, 0, 0); // GCT 存在 | 色深 8 | GCT 大小 256;背景色 0;像素宽高比 0
  for (let i = 0; i < pal.length; i++) out.push(pal[i]);

  // 循环扩展(NETSCAPE2.0,0 = 无限循环)
  if (loop) {
    out.push(0x21, 0xFF, 0x0B);
    str('NETSCAPE2.0');
    out.push(3, 1);
    u16(0);
    out.push(0);
  }

  for (const frame of frames) {
    // 图形控制扩展:不透明整帧覆盖,无透明索引
    out.push(0x21, 0xF9, 4, 0);
    u16(delay);
    out.push(0, 0);
    // 图像描述符(无局部色表、非交错)
    out.push(0x2C);
    u16(0);
    u16(0);
    u16(width);
    u16(height);
    out.push(0);
    // LZW 数据:最小编码长度 8,子块封装(每块 ≤255 字节,0 终止)
    const data = lzwEncode(rgbaToIndices(frame, lut));
    out.push(8);
    for (let o = 0; o < data.length; o += 255) {
      const n = Math.min(255, data.length - o);
      out.push(n);
      for (let i = 0; i < n; i++) out.push(data[o + i]);
    }
    out.push(0);
  }

  out.push(0x3B); // 文件结尾
  return Uint8Array.from(out);
}
