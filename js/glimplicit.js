// GPU 隐式曲线/不等式区域渲染(WebGL2 片元着色器逐像素求值,fwidth 抗锯齿),
// 绘制到离屏画布后 drawImage 合成到 2D 主画布;任何失败都返回 false,由调用方回退 CPU。
// GLSL 生成是遍历 mathjs 表达式树的纯逻辑(exprToGLSL),不触碰 DOM,可在 Node 中测试。

// 懒加载 mathjs(与 js/expr.js 同一约定:浏览器用全局 math,Node 测试用 setMath 注入)
let mathRef = null;
export function setMath(m) { mathRef = m; }
function getMath() {
  if (mathRef) return mathRef;
  if (typeof globalThis !== 'undefined' && globalThis.math) return globalThis.math;
  throw new Error('mathjs 未加载');
}

// ---------- GLSL 生成(纯逻辑) ----------

// 数字字面量:GLSL 浮点常量须含小数点或指数
function glslNum(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  if (Number.isInteger(v) && Math.abs(v) < 1e15) return `${v}.0`;
  let s = String(v);
  if (!/[.eE]/.test(s)) s += '.0';
  return s;
}

const GLSL_CONST = {
  pi: '3.141592653589793',
  e: '2.718281828459045',
  tau: '6.283185307179586',
  phi: '1.618033988749895',
};

// 单参数函数:mathjs 名 → GLSL 名(log 为自然对数,与 mathjs 一致)
const GLSL_FN1 = {
  sin: 'sin', cos: 'cos', tan: 'tan',
  asin: 'asin', acos: 'acos', atan: 'atan',
  sinh: 'sinh', cosh: 'cosh', tanh: 'tanh',
  exp: 'exp', sqrt: 'sqrt', abs: 'abs',
  floor: 'floor', ceil: 'ceil', sign: 'sign',
  log: 'log', log2: 'log2',
};
const LN10_INV = '0.43429448190325176'; // 1/ln(10),用于 log10

/**
 * 把 mathjs 表达式(字符串或已解析的节点树)转换为 GLSL float 表达式。
 * 变量 x、y 保留;scope 中的数值参数就地内联为字面量(参数变化 → 源码变化 → 着色器重编译)。
 * 遇到不支持的节点(未定义符号、未知函数、关系/赋值等)返回 null,调用方回退 CPU。
 */
export function exprToGLSL(src, scope = {}, math = null) {
  let node = src;
  if (typeof src === 'string') {
    const m = math || getMath();
    try {
      node = m.parse(src);
    } catch {
      return null;
    }
  }
  return nodeToGLSL(node, scope);
}

function nodeToGLSL(node, scope) {
  if (!node || typeof node !== 'object') return null;
  if (node.isConstantNode) return glslNum(node.value);
  if (node.isSymbolNode) {
    const n = node.name;
    if (n === 'x' || n === 'y') return n;
    if (GLSL_CONST[n]) return GLSL_CONST[n];
    const v = scope ? scope[n] : undefined;
    if (typeof v === 'number') return glslNum(v);
    return null; // 未知符号(含命名函数名直接出现)→ 回退
  }
  if (node.isParenthesisNode) return nodeToGLSL(node.content, scope);
  if (node.isOperatorNode) {
    const args = node.args;
    if (node.op === '-' && args.length === 1) {
      const a = nodeToGLSL(args[0], scope);
      return a === null ? null : `(-(${a}))`;
    }
    if (node.op === '+' && args.length === 1) return nodeToGLSL(args[0], scope);
    if (args.length !== 2) return null;
    const a = nodeToGLSL(args[0], scope);
    const b = nodeToGLSL(args[1], scope);
    if (a === null || b === null) return null;
    if (node.op === '^') {
      // 小整数指数展开为乘法链:GLSL pow 对负底数未定义(如 x^2 在 x<0 处 NaN),
      // 与 mathjs 实数语义对齐;其余接受 GLSL pow 语义(非整数指数负底数本就无实数值)
      const e = args[1];
      if (e.isConstantNode && Number.isInteger(e.value) && Math.abs(e.value) >= 1 && Math.abs(e.value) <= 6) {
        const n = Math.abs(e.value);
        let chain = `(${a})`;
        for (let i = 1; i < n; i++) chain = `(${chain}*(${a}))`;
        return e.value < 0 ? `(1.0/${chain})` : chain;
      }
      return `pow((${a}), (${b}))`;
    }
    if (node.op === '+' || node.op === '-' || node.op === '*' || node.op === '/') {
      return `((${a}) ${node.op} (${b}))`;
    }
    return null; // 比较/位运算等不支持
  }
  if (node.isFunctionNode) {
    const name = node.fn && node.fn.isSymbolNode
      ? node.fn.name
      : (typeof node.name === 'string' ? node.name : null);
    if (!name) return null;
    const args = node.args.map((c) => nodeToGLSL(c, scope));
    if (args.some((a) => a === null)) return null;
    if (GLSL_FN1[name] && args.length === 1) return `${GLSL_FN1[name]}((${args[0]}))`;
    if (name === 'log10' && args.length === 1) return `(log((${args[0]})) * ${LN10_INV})`;
    if ((name === 'min' || name === 'max') && args.length === 2) {
      return `${name}((${args[0]}), (${args[1]}))`;
    }
    if (name === 'pow' && args.length === 2) return `pow((${args[0]}), (${args[1]}))`;
    return null; // 分段 pw、命名函数、多参数 log 等 → 回退 CPU
  }
  return null;
}

// ---------- WebGL2 渲染(DOM 访问全部在函数内,模块可在 Node 中直接 import) ----------

const VERT_SRC = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

// F(x,y) 求值体由 GLSL 表达式拼接;u_mode: 0=曲线, 1=填充 F<0, 2=填充 F>0
// u_log: 对数轴标记 —— 视图坐标(u_min/u_span)为绘图坐标(log10),求值前映射回数据坐标 10^p
function fragSrc(expr) {
  return `#version 300 es
precision highp float;
uniform vec2 u_min;
uniform vec2 u_span;
uniform vec3 u_color;
uniform float u_half;
uniform int u_mode;
uniform bvec2 u_log;
in vec2 v_uv;
out vec4 outColor;
float mapF(vec2 p) {
  float x = p.x;
  float y = p.y;
  return (${expr});
}
void main() {
  vec2 p = u_min + v_uv * u_span;
  if (u_log.x) p.x = pow(10.0, p.x);
  if (u_log.y) p.y = pow(10.0, p.y);
  float f = mapF(p);
  if (isnan(f) || isinf(f)) { outColor = vec4(0.0); return; }
  float w = max(fwidth(f), 1e-12);
  float lineA = 1.0 - smoothstep((u_half - 0.5) * w, (u_half + 0.5) * w, abs(f));
  float fillA = 0.0;
  if (u_mode == 1) fillA = f < 0.0 ? 0.16 : 0.0;
  else if (u_mode == 2) fillA = f > 0.0 ? 0.16 : 0.0;
  outColor = vec4(u_color, max(fillA, lineA));
}`;
}

// 共享的离屏画布/上下文(懒初始化;上下文丢失后永久回退 CPU)
let _state = null;
// GLSL 表达式字符串 → 编译好的 program(参数内联使参数变化自动换缓存键)。
// 拖滑杆时每个参数值产生一条新键,缓存必须有界:上限 8 条,LRU 淘汰最久未用并 deleteProgram
// (Map 迭代序即插入序:命中后重插到末尾,队首即最久未用)。
const PROG_CACHE_MAX = 8;
const _progCache = new Map();

function initGL() {
  if (_state) return _state.ok ? _state : null;
  const st = { ok: false };
  _state = st;
  try {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', {
      alpha: true, premultipliedAlpha: false, antialias: false, depth: false, stencil: false,
    });
    if (!gl) return null;
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); st.ok = false; });
    const buf = gl.createBuffer(); // 全屏三角形
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    st.canvas = canvas;
    st.gl = gl;
    st.buf = buf;
    st.ok = true;
  } catch {
    st.ok = false;
  }
  return st.ok ? st : null;
}

/** WebGL2 是否可用(首次调用时尝试创建上下文;失败则此后恒为 false) */
export function gpuAvailable() {
  const st = initGL();
  return !!(st && st.ok);
}

/** 内部:共享离屏 GL 状态(供 js/glcomplex.js 复用同一 WebGL2 上下文,不重复建画布) */
export function getSharedGL() {
  return initGL();
}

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
          u_color: gl.getUniformLocation(p, 'u_color'),
          u_half: gl.getUniformLocation(p, 'u_half'),
          u_mode: gl.getUniformLocation(p, 'u_mode'),
          u_log: gl.getUniformLocation(p, 'u_log'),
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

// 解析 #rgb / #rrggbb;无法解析时回退白色
function parseColor(c) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(c || '').trim());
  if (!m) return [1, 1, 1];
  let h = m[1];
  if (h.length === 3) h = h.split('').map((ch) => ch + ch).join('');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
}

/**
 * 用 GPU 把 F(x,y) 的曲线/区域画进 ctx2d。
 * opts: { F(GLSL 表达式), color, view:{xMin,xMax,yMin,yMax}(绘图坐标;对数轴为 log10 界限),
 *         logX/logY(对应轴按 10^p 映射回数据坐标), cssW, cssH, dpr,
 *         supersample(精细档 2,草稿档 1), mode:'curve'|'lt'|'gt' }
 * 返回 true 表示已绘制;任何异常/失败返回 false,调用方走 CPU 路径。
 */
export function drawImplicitGPU(ctx2d, opts) {
  const st = initGL();
  if (!st || !st.ok) return false;
  try {
    const ss = opts.supersample >= 2 ? 2 : 1;
    const W = Math.max(1, Math.round(opts.cssW * opts.dpr * ss));
    const H = Math.max(1, Math.round(opts.cssH * opts.dpr * ss));
    if (st.canvas.width !== W) st.canvas.width = W;
    if (st.canvas.height !== H) st.canvas.height = H;
    const gl = st.gl;
    const prog = getProgram(gl, opts.F);
    if (!prog) return false;
    const v = opts.view;
    gl.viewport(0, 0, W, H);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(prog.prog);
    gl.uniform2f(prog.u_min, v.xMin, v.yMin);
    gl.uniform2f(prog.u_span, v.xMax - v.xMin, v.yMax - v.yMin);
    const [r, g, b] = parseColor(opts.color);
    gl.uniform3f(prog.u_color, r, g, b);
    gl.uniform1f(prog.u_half, Math.max(1, opts.dpr * ss)); // 半宽 1 CSS px → 线宽约 2 CSS px,与 CPU 一致
    gl.uniform1i(prog.u_mode, opts.mode === 'lt' ? 1 : opts.mode === 'gt' ? 2 : 0);
    gl.uniform2i(prog.u_log, opts.logX ? 1 : 0, opts.logY ? 1 : 0);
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
