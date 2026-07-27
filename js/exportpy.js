// Python/matplotlib 场景复现脚本生成(纯逻辑,不依赖 DOM,可在 Node 中测试)
import { splitTopLevel } from './expr.js';

const TYPES_2D = ['explicit2d', 'implicit2d', 'parametric2d', 'polar2d', 'inequality2d', 'point2d', 'vectorfield2d', 'contour2d', 'namedFunc', 'complexmap'];
const TYPES_3D = ['explicit3d', 'parametric3d', 'implicit3d', 'parametricSurface', 'point3d', 'vectorfield3d'];

// 数值格式化(10 位有效数字,去多余零)
function fmtNum(v) {
  return Number.isFinite(v) ? String(Number(v.toPrecision(10))) : '0';
}

// mathjs 语法 → numpy 文本(纯文本转换):幂 ^→**、θ→th、常见函数/常量加 np. 前缀。
// skip 中的名字(用户命名函数)保持不变,由生成的 def 提供。
const PY_FUNCS = new Set(['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sinh', 'cosh', 'tanh', 'exp', 'sqrt', 'log', 'log2', 'log10', 'abs', 'floor', 'ceil', 'sign']);
const PY_FUNC_ALIAS = { min: 'np.minimum', max: 'np.maximum', mod: 'np.mod' };
export function exprToPy(src, skip = []) {
  let s = String(src).replace(/\^/g, '**').replace(/θ/g, 'th');
  s = s.replace(/\bpi\b/g, 'np.pi').replace(/\be\b/g, 'np.e');
  return s.replace(/\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/g, (m, name) => {
    if (skip.includes(name)) return m;
    if (PY_FUNC_ALIAS[name]) return `${PY_FUNC_ALIAS[name]}(`;
    if (PY_FUNCS.has(name)) return `np.${name}(`;
    return m; // 未知函数原样保留(调用方决定回退)
  });
}

// 拆分顶层分量;整体被一对括号包住时去外层括号;剥离 x=/y=/z= 前缀
function partsOf(body, n) {
  let parts = splitTopLevel(body);
  if (parts.length === 1) {
    const m = body.match(/^\((.*)\)$/s);
    if (m) parts = splitTopLevel(m[1]);
  }
  if (parts.length !== n) return null;
  return parts.map((p) => p.replace(/^[xyz]\s*=\s*/s, '').trim());
}

// 点:(x, y)/(x, y, z),可带 P= 名称前缀
function parsePoint(body) {
  const m = body.match(/^(?:([A-Za-z][A-Za-z0-9_]*)\s*=\s*)?\((.*)\)$/s);
  if (!m) return null;
  const coords = splitTopLevel(m[2]);
  if (coords.length < 2 || coords.length > 3) return null;
  return { name: m[1] || null, coords };
}

// 顶层不等号(与 expr.js findTopLevelRel 同规则)
function findRel(text) {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (depth === 0 && (ch === '<' || ch === '>')) {
      return { index: i, op: text[i + 1] === '=' ? ch + '=' : ch };
    }
  }
  return null;
}

const hasPw = (s) => /\bpw\s*\(/.test(s);

// 网格求值时把数据变量改名为网格数组名(x → xx,y → yy;词边界匹配,参数与函数名不受影响)
const renameXY = (s, xName, yName) => s.replace(/\bx\b/g, xName).replace(/\by\b/g, yName);

/**
 * 由场景数据生成 matplotlib 复现脚本(返回文件内容字符串)。
 * scene: { functions: [{expr, type, visible, color}],
 *          view: {xMin,xMax,yMin,yMax}, ranges3d?, logX?, logY?, equalAspect?,
 *          params?: [{name, value}], paramRanges?: {tMin,tMax,thMin,thMax}, date? }
 * 不支持的对象生成注释回退:pw 分段函数、3D 隐式曲面、参数曲面、复变域着色。
 */
export function sceneToPython(scene) {
  const fns = (scene.functions || []).filter((f) => f && f.visible !== false && typeof f.expr === 'string');
  const view = scene.view || { xMin: -10, xMax: 10, yMin: -6, yMax: 6 };
  const r3 = scene.ranges3d || view;
  const pr = scene.paramRanges || {};
  const tMin = fmtNum(pr.tMin ?? -Math.PI);
  const tMax = fmtNum(pr.tMax ?? Math.PI);
  const thMin = fmtNum(pr.thMin ?? 0);
  const thMax = fmtNum(pr.thMax ?? Math.PI * 2);
  const escLabel = (s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

  // 命名函数定义(f(x)=… / g(x,y)=…):生成 def,绘图时直接调用
  const defs = [];
  for (const f of fns) {
    const body = f.expr.replace(/\{[^{}]+\}/g, '').trim();
    const m = body.match(/^([A-Za-z][A-Za-z0-9_]*)\s*\(([^()]*)\)\s*=\s*(.+)$/s);
    if (m) defs.push({ name: m[1], args: m[2].split(',').map((s) => s.trim()), body: m[3], fn: f });
  }
  const defNames = defs.map((d) => d.name);
  const fns2d = fns.filter((f) => TYPES_2D.includes(f.type));
  const fns3d = fns.filter((f) => TYPES_3D.includes(f.type));

  const L = [];
  L.push('# ƒ Dachiver — Python/matplotlib 场景复现脚本');
  L.push(`# 生成时间:${scene.date || new Date().toISOString().slice(0, 10)}`);
  L.push('import numpy as np');
  L.push('import matplotlib.pyplot as plt');
  if (fns3d.length) L.push('from mpl_toolkits.mplot3d import Axes3D  # noqa: F401(注册 3D 投影)');
  L.push('');
  if (scene.params && scene.params.length) {
    L.push('# 拖动参数对应值');
    for (const p of scene.params) L.push(`${p.name} = ${fmtNum(p.value)}`);
    L.push('');
  }
  for (const d of defs) {
    if (hasPw(d.body)) {
      L.push(`# 分段函数 pw 暂不支持自动转换:${d.name}(${d.args.join(', ')}) = ${d.body}`);
    } else {
      L.push(`def ${d.name}(${d.args.join(', ')}):`);
      L.push(`    return ${exprToPy(d.body, defNames)}`);
      L.push('');
    }
  }

  // ---------- 2D ----------
  const plottable2d = fns2d.filter((f) => f.type !== 'namedFunc'); // 纯定义只生成 def,不开空图
  if (plottable2d.length) {
    L.push('fig, ax = plt.subplots()');
    L.push(`x = np.linspace(${fmtNum(view.xMin)}, ${fmtNum(view.xMax)}, 500)`);
    let meshEmitted = false;
    let hasLabel = false;
    const emitMesh = () => {
      if (meshEmitted) return;
      meshEmitted = true;
      L.push(`xx, yy = np.meshgrid(np.linspace(${fmtNum(view.xMin)}, ${fmtNum(view.xMax)}, 400), np.linspace(${fmtNum(view.yMin)}, ${fmtNum(view.yMax)}, 400))`);
    };
    let idx = 0;
    for (const f of plottable2d) {
      idx++;
      const body = f.expr.replace(/\{[^{}]+\}/g, '').trim();
      const color = f.color || '#4fc3f7';
      if (hasPw(body)) { L.push(`# 分段函数 pw 暂不支持自动转换:${f.expr}`); continue; }
      const label = `label='${escLabel(f.expr)}'`;
      const def = defs.find((d) => d.fn === f);
      if (def) {
        // 命名显函数:def 已生成,f(x)=… 按 2D 显式、f(x,y)=… 按 3D 显式绘图
        if (f.type === 'explicit2d' && def.args.join(',') === 'x') {
          L.push(`ax.plot(x, ${def.name}(x), color='${color}', ${label})`);
          hasLabel = true;
        } else if (f.type === 'complexmap') {
          L.push(`# 复变函数域着色暂不支持导出:${f.expr}`);
        }
        continue; // namedFunc 纯定义不绘图
      }
      if (f.type === 'explicit2d') {
        L.push(`y${idx} = ${exprToPy(body, defNames)}`);
        L.push(`ax.plot(x, y${idx}, color='${color}', ${label})`);
        hasLabel = true;
      } else if (f.type === 'implicit2d') {
        emitMesh();
        const eq = body.indexOf('=');
        const lhs = eq > 0 ? body.slice(0, eq) : body;
        const rhs = eq > 0 ? body.slice(eq + 1) : '0';
        L.push(`z${idx} = (${renameXY(exprToPy(lhs, defNames), 'xx', 'yy')}) - (${renameXY(exprToPy(rhs, defNames), 'xx', 'yy')})`);
        L.push(`ax.contour(xx, yy, z${idx}, levels=[0], colors=['${color}'])`);
      } else if (f.type === 'inequality2d') {
        emitMesh();
        const rel = findRel(body);
        const lhs = rel ? body.slice(0, rel.index) : body;
        const rhs = rel ? body.slice(rel.index + rel.op.length) : '0';
        const levels = rel && rel.op.startsWith('<') ? '[-np.inf, 0]' : '[0, np.inf]';
        L.push(`z${idx} = (${renameXY(exprToPy(lhs, defNames), 'xx', 'yy')}) - (${renameXY(exprToPy(rhs, defNames), 'xx', 'yy')})`);
        L.push(`ax.contourf(xx, yy, z${idx}, levels=${levels}, colors=['${color}'], alpha=0.25)`);
        L.push(`ax.contour(xx, yy, z${idx}, levels=[0], colors=['${color}'])`);
      } else if (f.type === 'parametric2d') {
        const parts = partsOf(body, 2);
        if (!parts) { L.push(`# 无法解析参数方程:${f.expr}`); continue; }
        L.push(`t = np.linspace(${tMin}, ${tMax}, 600)`);
        L.push(`x${idx} = ${exprToPy(parts[0], defNames)}`);
        L.push(`y${idx} = ${exprToPy(parts[1], defNames)}`);
        L.push(`ax.plot(x${idx}, y${idx}, color='${color}', ${label})`);
        hasLabel = true;
      } else if (f.type === 'polar2d') {
        const eq = body.indexOf('=');
        const rhs = eq > 0 ? body.slice(eq + 1) : body;
        L.push(`th = np.linspace(${thMin}, ${thMax}, 600)`);
        L.push(`r${idx} = ${exprToPy(rhs, defNames)}`);
        L.push(`ax.plot(r${idx} * np.cos(th), r${idx} * np.sin(th), color='${color}', ${label})`);
        hasLabel = true;
      } else if (f.type === 'point2d') {
        const pt = parsePoint(body);
        if (!pt) { L.push(`# 无法解析点:${f.expr}`); continue; }
        const px = exprToPy(pt.coords[0], defNames);
        const py = exprToPy(pt.coords[1], defNames);
        L.push(`ax.scatter([${px}], [${py}], color='${color}', zorder=5)`);
        if (pt.name) L.push(`ax.annotate('${escLabel(pt.name)}', (${px}, ${py}))`);
      } else if (f.type === 'vectorfield2d') {
        const parts = partsOf(body, 2);
        if (!parts) { L.push(`# 无法解析向量场:${f.expr}`); continue; }
        L.push(`qx, qy = np.meshgrid(np.linspace(${fmtNum(view.xMin)}, ${fmtNum(view.xMax)}, 21), np.linspace(${fmtNum(view.yMin)}, ${fmtNum(view.yMax)}, 21))`);
        L.push(`u${idx} = ${renameXY(exprToPy(parts[0], defNames), 'qx', 'qy')}`);
        L.push(`v${idx} = ${renameXY(exprToPy(parts[1], defNames), 'qx', 'qy')}`);
        L.push(`ax.quiver(qx, qy, u${idx}, v${idx}, color='${color}')`);
      } else if (f.type === 'contour2d') {
        // contour(f(x,y)) → matplotlib 自动等值;contour(f, c1, …) → 显式高度
        const cm = body.match(/^contour\s*\((.*)\)$/s);
        if (!cm) { L.push(`# 无法解析等值线:${f.expr}`); continue; }
        const cargs = splitTopLevel(cm[1]);
        emitMesh();
        L.push(`z${idx} = ${renameXY(exprToPy(cargs[0], defNames), 'xx', 'yy')}`);
        const lv = cargs.length > 1
          ? `[${cargs.slice(1).map((s) => exprToPy(s, defNames)).join(', ')}]`
          : '9';
        L.push(`ax.contour(xx, yy, z${idx}, levels=${lv}, cmap='coolwarm')`);
      }
    }
    L.push(`ax.set_xlim(${fmtNum(view.xMin)}, ${fmtNum(view.xMax)})`);
    L.push(`ax.set_ylim(${fmtNum(view.yMin)}, ${fmtNum(view.yMax)})`);
    if (scene.logX) L.push("ax.set_xscale('log')");
    if (scene.logY) L.push("ax.set_yscale('log')");
    if (scene.equalAspect) L.push("ax.set_aspect('equal')");
    if (hasLabel) L.push('ax.legend()');
    L.push('');
  }

  // ---------- 3D ----------
  if (fns3d.length) {
    L.push('fig3d = plt.figure()');
    L.push("ax3 = fig3d.add_subplot(111, projection='3d')");
    let mesh3Emitted = false;
    const emitMesh3 = () => {
      if (mesh3Emitted) return;
      mesh3Emitted = true;
      L.push(`xx3, yy3 = np.meshgrid(np.linspace(${fmtNum(r3.xMin)}, ${fmtNum(r3.xMax)}, 120), np.linspace(${fmtNum(r3.yMin)}, ${fmtNum(r3.yMax)}, 120))`);
    };
    let idx = 0;
    for (const f of fns3d) {
      idx++;
      const body = f.expr.replace(/\{[^{}]+\}/g, '').trim();
      const color = f.color || '#4fc3f7';
      if (hasPw(body)) { L.push(`# 分段函数 pw 暂不支持自动转换:${f.expr}`); continue; }
      const def = defs.find((d) => d.fn === f);
      if (f.type === 'explicit3d') {
        emitMesh3();
        const src = def && def.args.join(',') === 'x,y' ? `${def.name}(xx3, yy3)` : renameXY(exprToPy(body, defNames), 'xx3', 'yy3');
        L.push(`z3_${idx} = ${src}`);
        L.push(`ax3.plot_surface(xx3, yy3, z3_${idx}, color='${color}', alpha=0.9)`);
      } else if (f.type === 'parametric3d') {
        const parts = partsOf(body, 3);
        if (!parts) { L.push(`# 无法解析参数曲线:${f.expr}`); continue; }
        L.push(`t = np.linspace(${tMin}, ${tMax}, 600)`);
        L.push(`ax3.plot(${exprToPy(parts[0], defNames)}, ${exprToPy(parts[1], defNames)}, ${exprToPy(parts[2], defNames)}, color='${color}')`);
      } else if (f.type === 'point3d') {
        const pt = parsePoint(body);
        if (!pt || pt.coords.length !== 3) { L.push(`# 无法解析点:${f.expr}`); continue; }
        L.push(`ax3.scatter([${exprToPy(pt.coords[0], defNames)}], [${exprToPy(pt.coords[1], defNames)}], [${exprToPy(pt.coords[2], defNames)}], color='${color}')`);
      } else {
        L.push(`# 该类型暂不支持导出(${f.type}):${f.expr}`);
      }
    }
    L.push(`ax3.set_xlim(${fmtNum(r3.xMin)}, ${fmtNum(r3.xMax)})`);
    L.push(`ax3.set_ylim(${fmtNum(r3.yMin)}, ${fmtNum(r3.yMax)})`);
    if (Number.isFinite(r3.zMin) && Number.isFinite(r3.zMax)) {
      L.push(`ax3.set_zlim(${fmtNum(r3.zMin)}, ${fmtNum(r3.zMax)})`);
    }
    L.push('');
  }

  L.push('plt.show()');
  return L.join('\n') + '\n';
}
