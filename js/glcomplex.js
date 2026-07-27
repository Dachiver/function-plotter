// 复变函数域着色(domain coloring):w=f(z) 的辐角→色相,模长→亮度,
// 叠加模等值线(|w| 跨越 10 的幂)与相等值线(arg 跨越 π/6 的倍数)。
// GPU 路径:WebGL2 片元着色器逐像素求值,复数以 vec2(re, im) 表示,复用 glimplicit 的共享上下文;
// CPU 回退:renderComplexCPU 逐像素 ImageData(与着色器同一套着色公式,见 complexColor)。
// GLSL 生成(exprToComplexGLSL)与着色公式(complexColor)为纯逻辑,不触碰 DOM,可在 Node 中测试。

import { getSharedGL } from './glimplicit.js';

// 懒加载 mathjs(与 js/expr.js 同一约定:浏览器用全局 math,Node 测试用 setMath 注入)
let mathRef = null;
export function setMath(m) { mathRef = m; }
function getMath() {
  if (mathRef) return mathRef;
  if (typeof globalThis !== 'undefined' && globalThis.math) return globalThis.math;
  throw new Error('mathjs 未加载');
}

// ---------- GLSL 生成(纯逻辑,复数 = vec2) ----------

// 数字字面量:GLSL 浮点常量须含小数点或指数(与 glimplicit 同规则)
function glslNum(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  if (Number.isInteger(v) && Math.abs(v) < 1e15) return `${v}.0`;
  let s = String(v);
  if (!/[.eE]/.test(s)) s += '.0';
  return s;
}

const CGLSL_CONST = {
  pi: '3.141592653589793',
  e: '2.718281828459045',
  tau: '6.283185307179586',
  phi: '1.618033988749895',
};

// 单参数复函数:mathjs 名 → 内嵌 GLSL 库函数(log 为自然对数,与 mathjs 一致)
const CGLSL_FN1 = {
  sin: 'csin', cos: 'ccos', tan: 'ctan',
  sinh: 'csinh', cosh: 'ccosh',
  exp: 'cexp', log: 'clog', sqrt: 'csqrt',
};

/**
 * 把 mathjs 表达式(字符串或已解析的节点树)转换为 GLSL vec2 复数表达式。
 * 变量 z 保留(着色器内 z = vec2(x, y));scope 中的数值参数就地内联为 vec2(v, 0)。
 * 支持 + - * / ^(小整数指数展开为 cmul 链,其余用极式 cpow)、
 * sin/cos/tan/sinh/cosh/exp/log/sqrt/abs/arg、常量 pi/e/tau/phi、虚数单位 i。
 * 遇到不支持的节点(未定义符号、未知函数、pw/命名函数调用等)返回 null,调用方回退 CPU。
 */
export function exprToComplexGLSL(src, scope = {}, math = null) {
  let node = src;
  if (typeof src === 'string') {
    const m = math || getMath();
    try {
      node = m.parse(src);
    } catch {
      return null;
    }
  }
  return nodeToCGLSL(node, scope);
}

function nodeToCGLSL(node, scope) {
  if (!node || typeof node !== 'object') return null;
  if (node.isConstantNode) {
    const n = glslNum(node.value);
    return n === null ? null : `vec2(${n}, 0.0)`;
  }
  if (node.isSymbolNode) {
    const n = node.name;
    if (n === 'z') return 'z';
    if (n === 'i') return 'vec2(0.0, 1.0)';
    if (CGLSL_CONST[n]) return `vec2(${CGLSL_CONST[n]}, 0.0)`;
    const v = scope ? scope[n] : undefined;
    if (typeof v === 'number') {
      const s = glslNum(v);
      return s === null ? null : `vec2(${s}, 0.0)`;
    }
    return null; // 未知符号 → 回退
  }
  if (node.isParenthesisNode) return nodeToCGLSL(node.content, scope);
  if (node.isOperatorNode) {
    const args = node.args;
    if (node.op === '-' && args.length === 1) {
      const a = nodeToCGLSL(args[0], scope);
      return a === null ? null : `(-(${a}))`;
    }
    if (node.op === '+' && args.length === 1) return nodeToCGLSL(args[0], scope);
    if (args.length !== 2) return null;
    const a = nodeToCGLSL(args[0], scope);
    const b = nodeToCGLSL(args[1], scope);
    if (a === null || b === null) return null;
    if (node.op === '+') return `((${a}) + (${b}))`;
    if (node.op === '-') return `((${a}) - (${b}))`;
    if (node.op === '*') return `cmul((${a}), (${b}))`;
    if (node.op === '/') return `cdiv((${a}), (${b}))`;
    if (node.op === '^') {
      // 小整数指数展开为 cmul 链(与 glimplicit 实数路径同思路);其余用极式 cpow = exp(w·log z)
      const e = args[1];
      if (e.isConstantNode && Number.isInteger(e.value) && Math.abs(e.value) >= 1 && Math.abs(e.value) <= 6) {
        const n = Math.abs(e.value);
        let chain = `(${a})`;
        for (let i = 1; i < n; i++) chain = `cmul(${chain}, (${a}))`;
        return e.value < 0 ? `cdiv(vec2(1.0, 0.0), ${chain})` : chain;
      }
      return `cpow((${a}), (${b}))`;
    }
    return null; // 比较/位运算等不支持
  }
  if (node.isFunctionNode) {
    const name = node.fn && node.fn.isSymbolNode
      ? node.fn.name
      : (typeof node.name === 'string' ? node.name : null);
    if (!name) return null;
    const args = node.args.map((c) => nodeToCGLSL(c, scope));
    if (args.some((a) => a === null)) return null;
    if (CGLSL_FN1[name] && args.length === 1) return `${CGLSL_FN1[name]}((${args[0]}))`;
    if (name === 'abs' && args.length === 1) return `vec2(length((${args[0]})), 0.0)`;
    if (name === 'arg' && args.length === 1) return `vec2(atan((${args[0]}).y, (${args[0]}).x), 0.0)`;
    if (name === 'pow' && args.length === 2) return `cpow((${args[0]}), (${args[1]}))`;
    return null; // 分段 pw、命名函数、多参数函数等 → 回退 CPU
  }
  return null;
}

// ---------- 着色公式(JS 参考实现,CPU 回退与测试共用;GPU 着色器为同一公式) ----------

const TWO_PI = Math.PI * 2;
const fract = (x) => x - Math.floor(x);
const smoothstep = (e0, e1, x) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/**
 * 域着色:w = wre + wim·i → [r, g, b](0–255);输入非有限(含 f(z) 无定义)→ null。
 * 色相 = arg(w)(正实轴为红);亮度 = log1p(|w|) 压缩(零点黑、极点白);
 * |w| 跨越 10 的幂、arg 跨越 π/6 倍数处压暗(等值网格线)。
 */
export function complexColor(wre, wim) {
  if (!Number.isFinite(wre) || !Number.isFinite(wim)) return null;
  const r = Math.hypot(wre, wim);
  const ang = Math.atan2(wim, wre);
  // 模等值线:log10|w| 的整数级
  const m = Math.log10(Math.max(r, 1e-300));
  const dm = Math.abs(fract(m + 0.5) - 0.5);
  const modLine = 1 - smoothstep(0, 0.02, dm);
  // 相等值线:arg 的 π/6 整数倍
  const pa = ang * (6 / Math.PI);
  const da = Math.abs(fract(pa + 0.5) - 0.5);
  const phaseLine = 1 - smoothstep(0, 0.025, da);
  // 亮度:log1p 压缩模长,网格线处压暗
  const t = Math.log1p(r);
  let L = t / (t + 1);
  L *= (1 - 0.45 * modLine) * (1 - 0.45 * phaseLine);
  // 色相 = 辐角(HSV S=V=1 的紧凑 hue 公式,h ∈ [0,1) 自然回绕)
  const h = fract(ang / TWO_PI);
  const chan = (o) => Math.min(1, Math.max(0, Math.abs(fract(h + o) * 6 - 3) - 1));
  return [chan(0), chan(2 / 3), chan(1 / 3)].map((v) => Math.round(v * L * 255));
}

/**
 * CPU 域着色:逐像素求值 f(z) 并着色,返回 RGBA 像素数组(可构造 ImageData)。
 * opts: { evalFn(re,im)=>[re,im]|null, sample(i,j)=>[x,y](像素→数据坐标,由调用方处理对数轴),
 *         mask?(可选定义域限制), pxW, pxH }
 * 无定义/域外像素保持透明(alpha=0),露出下层网格。
 */
export function renderComplexCPU(opts) {
  const pxW = opts.pxW | 0;
  const pxH = opts.pxH | 0;
  if (pxW <= 0 || pxH <= 0) return null;
  const data = new Uint8ClampedArray(pxW * pxH * 4);
  for (let j = 0; j < pxH; j++) {
    for (let i = 0; i < pxW; i++) {
      const [x, y] = opts.sample(i, j);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (opts.mask && !opts.mask({ x, y })) continue;
      const w = opts.evalFn(x, y);
      if (!w) continue;
      const c = complexColor(w[0], w[1]);
      if (!c) continue;
      const k = (j * pxW + i) * 4;
      data[k] = c[0];
      data[k + 1] = c[1];
      data[k + 2] = c[2];
      data[k + 3] = 255;
    }
  }
  return data;
}

// ---------- WebGL2 渲染(DOM 访问全部在函数内,模块可在 Node 中直接 import) ----------

// 复数运算库:vec2 = (re, im)
const CLIB = `
vec2 cmul(vec2 a, vec2 b) { return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }
vec2 cdiv(vec2 a, vec2 b) { float d = dot(b, b); return vec2(a.x * b.x + a.y * b.y, a.y * b.x - a.x * b.y) / d; }
vec2 cexp(vec2 a) { return exp(a.x) * vec2(cos(a.y), sin(a.y)); }
vec2 clog(vec2 a) { return vec2(0.5 * log(dot(a, a)), atan(a.y, a.x)); }
vec2 cpow(vec2 a, vec2 b) { return cexp(cmul(b, clog(a))); }
vec2 csin(vec2 a) { return vec2(sin(a.x) * cosh(a.y), cos(a.x) * sinh(a.y)); }
vec2 ccos(vec2 a) { return vec2(cos(a.x) * cosh(a.y), -sin(a.x) * sinh(a.y)); }
vec2 ctan(vec2 a) { return cdiv(csin(a), ccos(a)); }
vec2 csinh(vec2 a) { return vec2(sinh(a.x) * cos(a.y), cosh(a.x) * sin(a.y)); }
vec2 ccosh(vec2 a) { return vec2(cosh(a.x) * cos(a.y), sinh(a.x) * sin(a.y)); }
vec2 csqrt(vec2 a) { float r = length(a); float h = 0.5 * atan(a.y, a.x); return sqrt(r) * vec2(cos(h), sin(h)); }
`;

const VERT_SRC = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

// f(z) 求值体由 GLSL 表达式拼接;着色公式与 JS 参考实现 complexColor 一致(线宽用 fwidth 抗锯齿)
function fragSrc(expr) {
  return `#version 300 es
precision highp float;
uniform vec2 u_min;
uniform vec2 u_span;
in vec2 v_uv;
out vec4 outColor;
${CLIB}
vec2 mapW(vec2 p) {
  vec2 z = p;
  return (${expr});
}
vec3 hue2rgb(float h) {
  vec3 p = abs(fract(vec3(h) + vec3(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  return clamp(p - 1.0, 0.0, 1.0);
}
void main() {
  vec2 p = u_min + v_uv * u_span;
  vec2 w = mapW(p);
  if (isnan(w.x) || isnan(w.y) || isinf(w.x) || isinf(w.y)) { outColor = vec4(0.0); return; }
  float r = length(w);
  float ang = atan(w.y, w.x);
  float m = log(max(r, 1e-30)) * 0.43429448190325176;
  float dm = abs(fract(m + 0.5) - 0.5);
  float modLine = 1.0 - smoothstep(0.0, max(fwidth(m), 1e-4) * 1.5, dm);
  float pa = ang * 1.909859317102744;
  float da = abs(fract(pa + 0.5) - 0.5);
  float phaseLine = 1.0 - smoothstep(0.0, max(fwidth(pa), 1e-4) * 1.5, da);
  float t = log(1.0 + r);
  float L = t / (t + 1.0);
  L *= (1.0 - 0.45 * modLine) * (1.0 - 0.45 * phaseLine);
  outColor = vec4(hue2rgb(fract(ang * 0.15915494309189535)) * L, 1.0);
}`;
}

// GLSL 表达式字符串 → 编译好的 program(参数内联使参数变化自动换缓存键)。
// 拖滑杆时每个参数值产生一条新键,缓存必须有界:上限 8 条,LRU 淘汰最久未用并 deleteProgram
// (Map 迭代序即插入序:命中后重插到末尾,队首即最久未用)。
const PROG_CACHE_MAX = 8;
const _progCache = new Map();

function compileShader(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

function getProgram(gl, expr) {
  if (_progCache.has(expr)) {
    // LRU:命中后重插到末尾(最近使用)
    const hit = _progCache.get(expr);
    _progCache.delete(expr);
    _progCache.set(expr, hit);
    return hit;
  }
  let prog = null;
  try {
    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc(expr));
    if (vs && fs) {
      const p = gl.createProgram();
      gl.attachShader(p, vs);
      gl.attachShader(p, fs);
      gl.linkProgram(p);
      if (gl.getProgramParameter(p, gl.LINK_STATUS)) {
        prog = {
          prog: p,
          a_pos: gl.getAttribLocation(p, 'a_pos'),
          u_min: gl.getUniformLocation(p, 'u_min'),
          u_span: gl.getUniformLocation(p, 'u_span'),
        };
      } else {
        gl.deleteProgram(p);
      }
    }
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
  } catch {
    prog = null;
  }
  _progCache.set(expr, prog); // 编译失败也缓存 null,避免每帧重试
  // 超出上限:淘汰队首(最久未用)并释放其 GL program
  while (_progCache.size > PROG_CACHE_MAX) {
    const oldestKey = _progCache.keys().next().value;
    const oldest = _progCache.get(oldestKey);
    _progCache.delete(oldestKey);
    if (oldest) gl.deleteProgram(oldest.prog);
  }
  return prog;
}

/** 复变域着色的 GPU 是否可用(复用 glimplicit 共享上下文;失败则此后恒为 false) */
export function gpuComplexAvailable() {
  const st = getSharedGL();
  return !!(st && st.ok);
}

/**
 * 用 GPU 把 w=f(z) 的域着色画进 ctx2d。
 * opts: { W(GLSL vec2 表达式), view:{xMin,xMax,yMin,yMax}(线性数据坐标;对数轴请走 CPU),
 *         cssW, cssH, dpr, supersample(精细档 2,草稿档 1) }
 * 返回 true 表示已绘制;任何异常/失败返回 false,调用方走 CPU 路径。
 */
export function drawComplexGPU(ctx2d, opts) {
  const st = getSharedGL();
  if (!st || !st.ok) return false;
  try {
    const ss = opts.supersample >= 2 ? 2 : 1;
    const W = Math.max(1, Math.round(opts.cssW * opts.dpr * ss));
    const H = Math.max(1, Math.round(opts.cssH * opts.dpr * ss));
    if (st.canvas.width !== W) st.canvas.width = W;
    if (st.canvas.height !== H) st.canvas.height = H;
    const gl = st.gl;
    const prog = getProgram(gl, opts.W);
    if (!prog) return false;
    const v = opts.view;
    gl.viewport(0, 0, W, H);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(prog.prog);
    gl.uniform2f(prog.u_min, v.xMin, v.yMin);
    gl.uniform2f(prog.u_span, v.xMax - v.xMin, v.yMax - v.yMin);
    gl.bindBuffer(gl.ARRAY_BUFFER, st.buf);
    gl.enableVertexAttribArray(prog.a_pos);
    gl.vertexAttribPointer(prog.a_pos, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    ctx2d.drawImage(st.canvas, 0, 0, opts.cssW, opts.cssH);
    return true;
  } catch {
    return false;
  }
}
