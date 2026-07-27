// 显示列表 → 单页矢量 PDF(DOM 无关,可在 Node 中直接导入测试)
// 显示列表项(坐标系与 canvas/SVG 一致:原点左上,y 向下;写出时翻转为 PDF 坐标):
//   { kind:'rect',   x, y, w, h, fill:[r,g,b], alpha? }
//   { kind:'path',   d:[{cmd:'M'|'L', x, y}...], stroke?:[r,g,b], fill?:[r,g,b], width?, dash?:[...], cap?:'round', alpha? }
//   { kind:'circle', cx, cy, r, fill?:[r,g,b], stroke?:[r,g,b], width?, alpha? }  (PDF 无圆图元,按 20 边形折线近似)
//   { kind:'text',   x, y, size, text, color:[r,g,b], alpha? }                    (x,y 为基线起点,同 SVG <text>)
// 颜色为 [r,g,b](0–1);alpha 经 ExtGState(ca/CA)实现。
// 文字用标准 14 字体 Helvetica(不嵌入字体);字符串按 Latin-1 单字节写出,
// 非 Latin-1 字符(如中文)替换为 '?' —— 网格数字标注本身是 ASCII,不受影响。

// CSS 颜色 → [r,g,b](0–1):支持 #rgb、#rrggbb、hsl(h,s%,l%);无法识别返回 null
export function parseColor(c) {
  if (typeof c !== 'string') return null;
  const s = c.trim();
  const hex = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    let hstr = hex[1];
    if (hstr.length === 3) hstr = [...hstr].map((ch) => ch + ch).join('');
    const v = parseInt(hstr, 16);
    return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
  }
  const hsl = s.match(/^hsl\(\s*(-?[\d.]+)\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*\)$/i);
  if (hsl) {
    const h = (((Number(hsl[1]) % 360) + 360) % 360) / 360;
    const sat = Math.min(1, Math.max(0, Number(hsl[2]) / 100));
    const lig = Math.min(1, Math.max(0, Number(hsl[3]) / 100));
    if (sat === 0) return [lig, lig, lig];
    const q = lig < 0.5 ? lig * (1 + sat) : lig + sat - lig * sat;
    const p = 2 * lig - q;
    const hue = (t) => {
      let tt = t;
      if (tt < 0) tt += 1;
      if (tt > 1) tt -= 1;
      if (tt < 1 / 6) return p + (q - p) * 6 * tt;
      if (tt < 1 / 2) return q;
      if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
      return p;
    };
    return [hue(h + 1 / 3), hue(h), hue(h - 1 / 3)];
  }
  return null;
}

// 数值格式化:两位小数,去掉 -0
function n2(x) {
  const v = Math.round(x * 100) / 100;
  return Object.is(v, -0) ? 0 : v;
}

// PDF 字符串字面量:转义反斜杠/括号,换行替换为空格,非 Latin-1 字符替换为 '?'
function pdfString(text) {
  let s = '';
  for (const ch of String(text)) {
    const code = ch.codePointAt(0);
    if (ch === '\\') s += '\\\\';
    else if (ch === '(') s += '\\(';
    else if (ch === ')') s += '\\)';
    else if (ch === '\n' || ch === '\r') s += ' ';
    else if (code > 0xff) s += '?';
    else s += ch;
  }
  return s;
}

// 字符串 → 字节(内容流在 pdfString 清洗后只含 Latin-1;结构部分为纯 ASCII)
function strBytes(s) {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff;
  return b;
}

// 有 CompressionStream 时 deflate 压缩(zlib 格式,即 PDF 的 FlateDecode);否则返回 null
async function deflate(bytes) {
  try {
    if (typeof CompressionStream === 'undefined' || typeof Response === 'undefined') return null;
    const stream = new Response(bytes).body.pipeThrough(new CompressionStream('deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

// 圆 → 20 边形折线段(PDF 导出足够平滑:r≈5px 时最大偏差约 0.06px)
function circleSegs(cx, cy, r) {
  const N = 20;
  const segs = [];
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2;
    segs.push({ cmd: i === 0 ? 'M' : 'L', x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
  return segs;
}

// 构建单页 PDF,返回 Uint8Array(异步:内容流可能经 CompressionStream 压缩)
export async function buildPDF({ width, height, items }) {
  const W = n2(width);
  const H = n2(height);
  const fy = (y) => n2(H - y); // y 轴翻转(canvas 左上原点 → PDF 左下原点)

  // ---- 内容流:状态跟踪,跳过冗余的颜色/线宽/虚线/透明度设定 ----
  const ops = [];
  const cur = { sc: null, fc: null, lw: null, dash: null, cap: null, alpha: 1 };
  const gsNames = new Map(); // alpha 值 → 图形状态名(按需创建 ExtGState 对象)
  const setAlpha = (a) => {
    const v = a == null ? 1 : n2(a);
    if (v === cur.alpha) return;
    cur.alpha = v;
    if (!gsNames.has(v)) gsNames.set(v, `GS${gsNames.size + 1}`);
    ops.push(`/${gsNames.get(v)} gs`);
  };
  const setStroke = (c) => {
    const k = c.join(',');
    if (k === cur.sc) return;
    cur.sc = k;
    ops.push(`${c.map(n2).join(' ')} RG`);
  };
  const setFill = (c) => {
    const k = c.join(',');
    if (k === cur.fc) return;
    cur.fc = k;
    ops.push(`${c.map(n2).join(' ')} rg`);
  };
  const setWidth = (w) => {
    const v = n2(w == null ? 1 : w);
    if (v === cur.lw) return;
    cur.lw = v;
    ops.push(`${v} w`);
  };
  const setDash = (dash) => {
    const k = dash ? dash.join(',') : '';
    if (k === cur.dash) return;
    cur.dash = k;
    ops.push(dash ? `[${dash.map(n2).join(' ')}] 0 d` : '[] 0 d');
  };
  const setCap = (cap) => {
    const v = cap === 'round' ? 1 : 0;
    if (v === cur.cap) return;
    cur.cap = v;
    ops.push(`${v} J`);
  };
  const emitPathOps = (segs) => {
    for (const s of segs) ops.push(`${n2(s.x)} ${fy(s.y)} ${s.cmd === 'M' ? 'm' : 'l'}`);
  };

  for (const it of items || []) {
    if (!it || !it.kind) continue;
    setAlpha(it.alpha);
    if (it.kind === 'rect') {
      if (!it.fill) continue;
      setFill(it.fill);
      ops.push(`${n2(it.x)} ${n2(H - it.y - it.h)} ${n2(it.w)} ${n2(it.h)} re f`);
    } else if (it.kind === 'path') {
      if (!it.d || !it.d.length) continue;
      const hasStroke = !!it.stroke;
      const hasFill = !!it.fill;
      if (!hasStroke && !hasFill) { setStroke([0, 0, 0]); setWidth(it.width); } // 无颜色时兜底:黑色描边
      if (hasStroke) { setStroke(it.stroke); setWidth(it.width); setDash(it.dash); setCap(it.cap); }
      if (hasFill) setFill(it.fill);
      emitPathOps(it.d);
      ops.push(hasStroke && hasFill ? 'B' : hasFill ? 'f' : 'S');
    } else if (it.kind === 'circle') {
      const hasStroke = !!it.stroke;
      const hasFill = !!it.fill;
      if (!hasStroke && !hasFill) continue;
      if (hasStroke) { setStroke(it.stroke); setWidth(it.width); setDash(null); }
      if (hasFill) setFill(it.fill);
      emitPathOps(circleSegs(it.cx, it.cy, it.r));
      ops.push(hasStroke && hasFill ? 'B' : hasFill ? 'f' : 'S');
    } else if (it.kind === 'text') {
      setFill(it.color || [0, 0, 0]);
      ops.push(`BT /F1 ${n2(it.size || 10)} Tf ${n2(it.x)} ${fy(it.y)} Td (${pdfString(it.text)}) Tj ET`);
    }
  }
  const contentStr = ops.join('\n') + '\n';

  // ---- 压缩(可选)----
  let streamBytes = strBytes(contentStr);
  let filter = '';
  const packed = await deflate(streamBytes);
  if (packed) {
    streamBytes = packed;
    filter = ' /Filter /FlateDecode';
  }

  // ---- 对象装配:1 Catalog / 2 Pages / 3 Page / 4 Font / 5 Contents / 6+ ExtGState ----
  const gsList = [...gsNames.entries()]; // [[alpha, name]...] 按创建顺序
  const extRes = gsList.length
    ? ` /ExtGState <<${gsList.map(([, name], i) => ` /${name} ${6 + i} 0 R`).join('')} >>`
    : '';
  const objStrs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] ` +
      `/Resources << /Font << /F1 4 0 R >>${extRes} >> /Contents 5 0 R >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    null, // Contents:字典 + 二进制流,单独处理
    ...gsList.map(([a]) => `<< /Type /ExtGState /ca ${a} /CA ${a} >>`),
  ];

  const parts = [];
  const offsets = [];
  let pos = 0;
  const push = (bytes) => { parts.push(bytes); pos += bytes.length; };
  push(strBytes('%PDF-1.4\n'));
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // 二进制标记注释
  objStrs.forEach((body, i) => {
    offsets.push(pos);
    if (body === null) {
      push(strBytes(`${i + 1} 0 obj\n<< /Length ${streamBytes.length}${filter} >>\nstream\n`));
      push(streamBytes);
      push(strBytes('\nendstream\nendobj\n'));
    } else {
      push(strBytes(`${i + 1} 0 obj\n${body}\nendobj\n`));
    }
  });

  // ---- xref 表 + trailer(每条目 20 字节:10 位偏移 + 空格 + 5 位世代 + 空格 + f/n + CRLF)----
  const xrefPos = pos;
  let xref = `xref\n0 ${objStrs.length + 1}\n0000000000 65535 f\r\n`;
  for (const off of offsets) xref += `${String(off).padStart(10, '0')} 00000 n\r\n`;
  xref += `trailer\n<< /Size ${objStrs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  push(strBytes(xref));

  const out = new Uint8Array(pos);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
