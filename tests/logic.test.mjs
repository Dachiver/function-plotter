// 纯逻辑测试:表达式识别/求值 + marching squares(运行:node tests/logic.test.mjs)
import { create, all } from 'mathjs';
import {
  setMath, classifyExpression, compileFunction, compileParametric,
  compilePolar, compilePoint, compileDomain, defineNamedFunction,
  injectPlotterFuncs, compileVectorField, compileVectorField3d, projectTo2D, exprToTeX,
  compileComplex, complexLandscapeExpr, preprocessInput,
} from '../js/expr.js';
import { sceneToPython, exprToPy } from '../js/exportpy.js';
import { buildStandaloneHTML } from '../js/exporthtml.js';
import { marchingSquares } from '../js/marching.js';
import { functionsToText, textToFunctions } from '../js/textmode.js';
import {
  MAX_FOLDERS, createFolder, renameFolder, dissolveFolder, moveFnToFolder, toggleFolderVisibility,
} from '../js/folders.js';
import { exprToGLSL, setMath as setGLMath, gpuAvailable } from '../js/glimplicit.js';
import {
  exprToComplexGLSL, setMath as setCGLMath, gpuComplexAvailable,
  complexColor, renderComplexCPU,
} from '../js/glcomplex.js';
import { fwdScale, invScale, clampLogRange, logTicks, decadeLabel } from '../js/scale.js';
import { parseCSV } from '../js/csvdata.js';
import {
  normalcdf, binompdf, basicStats, histogramBins, discreteProbSum, quantileBisect, DIST_DEFS,
  DISTRIBUTION_NAMES,
} from '../js/distributions.js';
import { latexToExpr } from '../js/latex.js';
import { MATH_FUNCS, extractPrefix, suggestCompletions } from '../js/suggest.js';
import { setMath as setFitMath, fitModel, extractFitParams } from '../js/lmfit.js';
import { classify2x2, cobwebIterate } from '../js/dynamics.js';
import { rectNormalize, pointsInRect, simpsonIntegrate, hitHandle } from '../js/roi.js';
import { pushPoint, popPoint, pointsToTSV } from '../js/digitize.js';
import { filterCommands } from '../js/commands.js';
import { HELP_SECTIONS, HELP_CATEGORIES, filterHelp } from '../js/helpdoc.js';
import { createGIF, buildPalette, rgbaToIndices, lzwEncode } from '../js/gifenc.js';
import { buildPDF, parseColor } from '../js/pdfexp.js';
import { encodePNG, drawIcon, wrapICO } from '../scripts/make-icon.mjs';
import { inflateSync } from 'node:zlib';

const math = create(all);
setMath(math);
setFitMath(math);

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log('  ok:', msg);
  else { failures++; console.error('  FAIL:', msg); }
}

console.log('[classifyExpression]');
assert(classifyExpression('sin(x)').type === 'explicit2d', 'sin(x) → 2D 显函数');
assert(classifyExpression('x^2').type === 'explicit2d', 'x^2 → 2D 显函数');
assert(classifyExpression('x*y + sin(y)').type === 'explicit3d', 'x*y+sin(y) → 3D 显函数');
assert(classifyExpression('x^2+y^2=9').type === 'implicit2d', 'x^2+y^2=9 → 2D 隐式');
assert(classifyExpression('x^3+y^3=3x*y').type === 'implicit2d', 'x^3+y^3=3xy(隐式乘法)→ 2D 隐式');
assert(classifyExpression('x^2+y^2+z^2=9').type === 'implicit3d', 'x^2+y^2+z^2=9 → 3D 隐式');
assert(classifyExpression('sin(a*x)', ['a']).type === 'explicit2d', 'sin(a*x) 带参数 → 2D 显函数');
assert(!!classifyExpression('sin(a*x)').error, '未声明的参数 a → 报错');
assert(!!classifyExpression('z+1').error, '单独的 z → 报错');
assert(!!classifyExpression('').error, '空表达式 → 报错');
assert(!!classifyExpression('x^2+').error, '语法错误 → 报错');
assert(classifyExpression('5').type === 'explicit2d', '常数 → 2D 显函数(水平线)');

console.log('[classifyExpression: 参数方程]');
assert(classifyExpression('cos(t), sin(t)').type === 'parametric2d', 'cos(t),sin(t) → 2D 参数曲线');
assert(classifyExpression('x=cos(t), y=sin(t)').type === 'parametric2d', 'x=…,y=… 前缀 → 2D 参数曲线');
assert(classifyExpression('cos(t), sin(t), t/2').type === 'parametric3d', '三分量含 t → 3D 参数曲线');
assert(classifyExpression('(3+cos(v))*cos(u), (3+cos(v))*sin(u), sin(v)').type === 'parametricSurface', '三分量含 u,v → 参数曲面');
assert(!!classifyExpression('cos(t), sin(u), 1').error, 't 与 u 混用 → 报错');
assert(!!classifyExpression('cos(u), sin(v)').error, '两分量用 u,v → 报错');
assert(!!classifyExpression('x=cos(t), sin(t)').error, '部分带前缀 → 报错');
assert(!!classifyExpression('t, t^2, t^3, t^4').error, '四分量 → 报错');
assert(classifyExpression('max(1,2)*t, sin(t)').type === 'parametric2d', '括号内逗号不算顶层分隔');
assert(classifyExpression('x^2+y^2=max(1,9)').type === 'implicit2d', '隐式中含函数逗号仍为隐式');
assert(classifyExpression('a*cos(t), a*sin(t)', ['a']).type === 'parametric2d', '参数方程引用滑块参数');

console.log('[classifyExpression: 极坐标]');
assert(classifyExpression('r=cos(3*θ)').type === 'polar2d', 'r=cos(3θ) → 极坐标');
assert(classifyExpression('r=1+sin(theta)').type === 'polar2d', 'theta 拼写 → 极坐标');
assert(classifyExpression('r=5').type === 'polar2d', 'r=5 常数 → 极坐标圆');
assert(!!classifyExpression('r=cos(x)').error, '极坐标含 x → 报错');
assert(!!classifyExpression('sin(θ)').error, 'θ 用于非极坐标 → 报错');

console.log('[classifyExpression: 不等式]');
{
  const c1 = classifyExpression('y>x^2');
  assert(c1.type === 'inequality2d' && c1.op === '>', 'y>x^2 → 不等式(>)');
  const c2 = classifyExpression('x^2+y^2<=9');
  assert(c2.type === 'inequality2d' && c2.op === '<=', 'x^2+y^2<=9 → 不等式(≤)');
  assert(classifyExpression('x>=-3').type === 'inequality2d', 'x>=-3 → 竖直区域');
  assert(!!classifyExpression('x<y<2').error, '双不等号 → 报错');
  assert(!!classifyExpression('x+y+z<5').error, '三维不等式 → 报错');
}

console.log('[classifyExpression: 点]');
{
  const c = classifyExpression('(1, 2)');
  assert(c.type === 'point2d' && c.coords.join('|') === '1|2', '(1,2) → 点');
  const cn = classifyExpression('P=(a, 2)', ['a']);
  assert(cn.type === 'point2d' && cn.pointName === 'P', 'P=(a,2) 带参数 → 命名点');
  const c3 = classifyExpression('(1,2,3)');
  assert(c3.type === 'point3d' && c3.coords.join('|') === '1|2|3', '(1,2,3) → 三维点');
  const c3n = classifyExpression('Q=(a, 2, a+1)', ['a']);
  assert(c3n.type === 'point3d' && c3n.pointName === 'Q', 'Q=(a,2,a+1) 带参数 → 命名三维点');
  assert(!!classifyExpression('(1,2,3,4)').error, '四维点 → 报错');
  assert(!!classifyExpression('(1,,3)').error, '空坐标 → 报错');
  assert(classifyExpression('(x, y, 1)').type === 'vectorfield3d', '三分量含 x/y → 三维向量场');
  assert(classifyExpression('(cos(t), sin(t), t/2)').type === 'parametric3d', '(…t…) 三分量含 t → 3D 参数曲线');
  assert(classifyExpression('(x, 2)').type === 'vectorfield2d', '(x, 2) 含变量 → 向量场(不再按点报错)');
  assert(classifyExpression('(x^2-2)/(x-1)').type === 'explicit2d', '全括号分式不误判为点');
}

console.log('[compilePoint: 三维点]');
{
  const pt = compilePoint(['a', '2', 'a+1'], { a: 3 });
  const [px, py, pz] = pt();
  assert(px === 3 && py === 2 && pz === 4, '三维点代入参数 a=3 → (3,2,4)');
}

console.log('[projectTo2D: 截面投影]');
{
  const g = compileFunction(projectTo2D('x^2+y^2', 'x', '1'), null, {});
  assert(Math.abs(g(3) - 10) < 1e-12, 'x=1 截面:z=1+y² 改名为 1+x²,x=3 → 10');
  const gp = compileFunction(projectTo2D('a*x+y', 'y', 'a'), null, { a: 2 });
  assert(Math.abs(gp(3) - 8) < 1e-12, 'y=a 截面(参数保持符号):a·x+a,a=2,x=3 → 8');
  const gx = compileFunction(projectTo2D('sin(x)*y', 'y', 'pi/2'), null, {});
  assert(Math.abs(gx(Math.PI / 2) - Math.PI / 2) < 1e-12, 'y=pi/2 截面(精确形式):sin(x)·(pi/2),π/2 → π/2');
  const imp = projectTo2D('x^2+y^2', 'z', '4');
  assert(imp === 'x^2+y^2 = (4)', 'z=4 截面 → 隐式等高线方程');
  const cls = classifyExpression(imp);
  assert(cls.type === 'implicit2d', 'z 截面结果可分类为 2D 隐式曲线');
}

console.log('[classifyExpression: 向量场]');
{
  assert(classifyExpression('(x, y)').type === 'vectorfield2d', '(x, y) → 向量场');
  assert(classifyExpression('(-y, x)').type === 'vectorfield2d', '(-y, x) → 向量场');
  assert(classifyExpression('-y, x').type === 'vectorfield2d', '-y, x(无括号)→ 向量场');
  assert(classifyExpression('(a*x, -y)', ['a']).type === 'vectorfield2d', '向量场引用滑块参数');
  assert(classifyExpression('(cos(t), sin(t))').type === 'parametric2d', '(cos(t), sin(t)) → 2D 参数曲线');
  assert(classifyExpression('(2, 3)').type === 'point2d', '(2, 3) 全常数仍为点');
  assert(!!classifyExpression('(x, t)').error, '分量中 x 与 t 混用 → 报错');
  assert(!!classifyExpression('x+y, cos(t)').error, '分量间 x/y 与 t 混用 → 报错');
  assert(!!classifyExpression('(w, x)').error, '向量场含未知符号 → 报错');
  assert(!!classifyExpression('(z, x)').error, '两分量含 z → 报错');
  const cd = classifyExpression('(-y, x){x>0}');
  assert(cd.type === 'vectorfield2d' && cd.domains && cd.domains.length === 1, '向量场带定义域后缀');
}

console.log('[compileVectorField]');
{
  const vf = compileVectorField(['-y', 'x'], {});
  const [p1, q1] = vf(1, 0);
  assert(Math.abs(p1) < 1e-12 && Math.abs(q1 - 1) < 1e-12, '(-y, x) 在 (1,0) → (0,1)');
  const [p2, q2] = vf(0, 1);
  assert(Math.abs(p2 + 1) < 1e-12 && Math.abs(q2) < 1e-12, '(-y, x) 在 (0,1) → (-1,0)');
  const saddle = compileVectorField(['x', '-y'], {});
  const [sp, sq] = saddle(2, 3);
  assert(Math.abs(sp - 2) < 1e-12 && Math.abs(sq + 3) < 1e-12, '(x, -y) 在 (2,3) → (2,-3)');
  const vp = compileVectorField(['a*x', '0'], { a: 2 });
  assert(Math.abs(vp(3, 0)[0] - 6) < 1e-12, '向量场代入参数 a=2 求值正确');
  const vnan = compileVectorField(['1/x', 'y'], {});
  assert(Number.isNaN(vnan(0, 1)[0]), '分量断点 → NaN');
}

console.log('[classifyExpression: 三维向量场]');
{
  assert(classifyExpression('(x, y, z)').type === 'vectorfield3d', '(x, y, z) → 三维向量场');
  assert(classifyExpression('(-y, x, 0)').type === 'vectorfield3d', '(-y, x, 0) → 三维向量场');
  assert(classifyExpression('-y, x, z/2').type === 'vectorfield3d', '无括号三分量 → 三维向量场');
  assert(classifyExpression('(a*x, -y, z)', ['a']).type === 'vectorfield3d', '三维向量场引用滑块参数');
  assert(classifyExpression('(2, 3, 4)').type === 'point3d', '(2,3,4) 全常数仍为三维点');
  assert(classifyExpression('(cos(t), sin(t), t)').type === 'parametric3d', '(…t…) 三分量含 t 仍为 3D 参数曲线');
  assert(classifyExpression('(u*cos(v), u*sin(v), v)').type === 'parametricSurface', '三分量含 u,v 仍为参数曲面');
  const cmix = classifyExpression('(x, y, t)');
  assert(!!cmix.error && cmix.error.includes('混用'), '三分量 x/y 与 t 混用 → 中文报错');
  const cbad = classifyExpression('(x, y, w)');
  assert(!!cbad.error && cbad.error.includes('未识别的符号'), '三维向量场含未知符号 → 报错');
  const cd = classifyExpression('(-y, x, 0){x>0}');
  assert(cd.type === 'vectorfield3d' && cd.domains && cd.domains.length === 1, '三维向量场带定义域后缀');
}

console.log('[compileVectorField3d]');
{
  const vf = compileVectorField3d(['-y', 'x', 'z'], {});
  const [p, q, r] = vf(1, 2, 3);
  assert(Math.abs(p + 2) < 1e-12 && Math.abs(q - 1) < 1e-12 && Math.abs(r - 3) < 1e-12,
    '(-y, x, z) 在 (1,2,3) → (-2,1,3)');
  const rot = compileVectorField3d(['-y', 'x', '0'], {});
  const [rp, rq, rr] = rot(3, 4, 9);
  assert(Math.abs(rp + 4) < 1e-12 && Math.abs(rq - 3) < 1e-12 && Math.abs(rr) < 1e-12,
    '(-y, x, 0) 绕 z 轴:与 z 无关,z 分量恒 0');
  const vp = compileVectorField3d(['a*x', '0', '0'], { a: 2 });
  assert(Math.abs(vp(3, 0, 0)[0] - 6) < 1e-12, '三维向量场代入参数 a=2 求值正确');
  const vnan = compileVectorField3d(['1/x', 'y', 'z'], {});
  assert(Number.isNaN(vnan(0, 1, 1)[0]), '分量断点 → NaN');
}

console.log('[classifyExpression: 等值线 contour]');
{
  const c1 = classifyExpression('contour(x^2-y^2)');
  assert(c1.type === 'contour2d' && c1.lhs === 'x^2-y^2' && c1.levels === null,
    'contour(x^2-y^2) → 等值线(自动高度)');
  const c2 = classifyExpression('contour(x^2+y^2, 0, 1, 4)');
  assert(c2.type === 'contour2d' && c2.levels.join('|') === '0|1|4',
    'contour(f, 0, 1, 4) → 显式高度');
  const c3 = classifyExpression('contour(x*y, a, 2*a)', ['a']);
  assert(c3.type === 'contour2d' && c3.levels.join('|') === 'a|2*a',
    '等值线高度可用滑块参数表达式');
  const c4 = classifyExpression('contour(f(x,y))', [], ['f']);
  assert(c4.type === 'contour2d', 'contour 内引用已定义命名函数通过校验');
  assert(!classifyExpression('contour(x^2+y^2)').error, 'contour 不报未定义函数');
  const e1 = classifyExpression('contour(x)');
  assert(!!e1.error && e1.error.includes('二元'), 'contour(x) 单变量 → 中文报错');
  assert(!!classifyExpression('contour(y^2)').error, 'contour(y^2) 单变量 → 报错');
  assert(!!classifyExpression('contour()').error, 'contour() 空参数 → 报错');
  assert(!!classifyExpression('contour(x^2+y^2,)').error, '空的高度参数 → 报错');
  const e5 = classifyExpression('contour(x^2+y^2, z)');
  assert(!!e5.error && e5.error.includes('高度不能包含变量'), '高度含变量 z → 中文报错');
  const e6 = classifyExpression('contour(x^2+z)');
  assert(!!e6.error && e6.error.includes('二维'), '表达式含 z → 中文报错');
  assert(!!classifyExpression('contour(x^2+w+y)').error, '表达式含未知符号 → 报错');
  assert(!!classifyExpression('contour(x^2+y^2, 1+)').error, '高度无法解析 → 报错');
  assert(!!classifyExpression('contour(x)=').error || classifyExpression('contour(x)=').type !== 'contour2d',
    'contour 不可作为命名函数定义');
  const cd = classifyExpression('contour(x^2-y^2){x>0}');
  assert(cd.type === 'contour2d' && cd.domains && cd.domains.length === 1, '等值线带定义域后缀');
}

console.log('[compileFunction: 等值线求值]');
{
  const cf = compileFunction('x^2-y^2', null, {});
  assert(Math.abs(cf(2, 1) - 3) < 1e-12, 'contour 内层表达式 x^2-y^2 在 (2,1) → 3');
  const lv = compilePoint(['a', '2*a'], { a: 3 });
  assert(lv().join() === '3,6', '等值线高度代入参数 a=3 → [3,6]');
  // 圆 x^2+y^2 的 c=4 等值线:对 F-c 做 marching,端点半径≈2
  const N = 121, MIN = -3, MAX = 3;
  const F = compileFunction('x^2+y^2', null, {});
  const values = [];
  for (let j = 0; j < N; j++) {
    const row = [];
    for (let i = 0; i < N; i++) {
      row.push(F(MIN + (i / (N - 1)) * (MAX - MIN), MIN + (j / (N - 1)) * (MAX - MIN)) - 4);
    }
    values.push(row);
  }
  const segs = marchingSquares(values, N, N, MIN, MAX, MIN, MAX);
  let maxErr = 0;
  for (const [x1, y1, x2, y2] of segs) {
    for (const [px, py] of [[x1, y1], [x2, y2]]) {
      maxErr = Math.max(maxErr, Math.abs(Math.hypot(px, py) - 2));
    }
  }
  assert(segs.length > 100 && maxErr < 0.06, `contour 高度平移后 marching 提取正确(最大半径误差 ${maxErr.toFixed(4)})`);
}

console.log('[classifyExpression: 命名函数]');
{
  const nf = classifyExpression('f(x)=x^2');
  assert(nf.type === 'explicit2d' && nf.named && nf.named.name === 'f', 'f(x)=x^2 → 命名函数(按 2D 显式绘图)');
  assert(classifyExpression('g(x,y)=x+y').type === 'explicit3d', 'g(x,y)=x+y → 命名函数(按 3D 显式绘图)');
  assert(classifyExpression('h(t)=t^2').type === 'namedFunc', 'h(t)=t^2 → 仅定义不绘图');
  const cm = classifyExpression('f(z)=z^2+1');
  assert(cm.type === 'complexmap' && cm.named && cm.named.name === 'f', 'f(z)=z^2+1 → 复变域着色(仍注册命名函数)');
  assert(classifyExpression('f(z,w)=z+w').type === 'namedFunc', 'f(z,w)=z+w → 仅定义不绘图(多自变量)');
  assert(classifyExpression('f(z)=z^2+1', [], []).type === 'complexmap', 'f(z)=… 中 z 不再按保留变量报错');
  assert(!!classifyExpression('sin(x)=x^2').error, '与内置函数重名 → 报错');
  assert(!!classifyExpression('f(x)=x+w').error, '函数体含未声明符号 → 报错');

  const scope = {};
  defineNamedFunction({ name: 'f', args: ['x'], body: 'x^2' }, scope);
  assert(classifyExpression('f(x)+1', [], ['f']).type === 'explicit2d', '引用已定义函数通过校验');
  assert(!!classifyExpression('w(x)+1', [], ['f']).error, '引用未定义函数 → 报错');
  assert(!!classifyExpression('f(x)=f(x-1)', [], ['f']).error, '函数体引用自身(递归)→ 报错');
  const ff = compileFunction('f(x-1)+2', null, scope);
  assert(Math.abs(ff(3) - 6) < 1e-12, 'f(x-1)+2 在 x=3 → 6');
  const fg = compileFunction('x*f(2)', null, scope);
  assert(Math.abs(fg(5) - 20) < 1e-12, 'x*f(2) 在 x=5 → 20');
}

console.log('[classifyExpression: 定义域限制]');
{
  const cls = classifyExpression('sin(x){x>0}{x<6}');
  assert(cls.type === 'explicit2d' && cls.domains && cls.domains.length === 2, '{x>0}{x<6} → 两个定义域条件');
  const cp = classifyExpression('cos(t), sin(t){t>0}');
  assert(cp.type === 'parametric2d' && cp.domains && cp.domains.length === 1, '参数方程带定义域');
  assert(!!classifyExpression('sin(x){x+1}').error, '定义域非不等式 → 报错');
  assert(!!classifyExpression('sin(x){w>0}').error, '定义域含未知符号 → 报错');
  const mask = compileDomain(['x>0', 'x<6'], {});
  assert(mask({ x: 3 }) === true && mask({ x: -1 }) === false && mask({ x: 7 }) === false, '定义域掩码求值正确');
  const maskT = compileDomain(['t>0'], {});
  assert(maskT({ t: 1 }) === true && maskT({ t: -1 }) === false, '定义域掩码支持 t');
}

console.log('[compilePolar / compilePoint]');
{
  const p = compilePolar('cos(3*θ)', {});
  assert(Math.abs(p(0) - 1) < 1e-12, 'r=cos(3θ) 在 θ=0 → 1');
  const p2 = compilePolar('theta', {});
  assert(Math.abs(p2(2) - 2) < 1e-12, 'r=theta(theta 拼写)在 θ=2 → 2');
  const pt = compilePoint(['a+1', '2'], { a: 3 });
  assert(pt()[0] === 4 && pt()[1] === 2, '点坐标代入参数 a=3 → (4,2)');
}

console.log('[compileParametric]');
const pc = compileParametric(['cos(t)', 'sin(t)'], {});
{
  const [px, py] = pc(0);
  assert(Math.abs(px - 1) < 1e-12 && Math.abs(py) < 1e-12, '参数圆 t=0 → (1,0)');
  let maxErr = 0;
  for (let i = 0; i < 100; i++) {
    const [cx, cy] = pc((i / 99) * 2 * Math.PI - Math.PI);
    maxErr = Math.max(maxErr, Math.abs(Math.hypot(cx, cy) - 1));
  }
  assert(maxErr < 1e-9, `参数圆采样半径恒为 1(误差 ${maxErr.toExponential(1)})`);
}
const ps = compileParametric(['(3+cos(v))*cos(u)', '(3+cos(v))*sin(u)', 'sin(v)'], {});
{
  const [tx, ty, tz] = ps(0, 0);
  assert(Math.abs(tx - 4) < 1e-12 && Math.abs(ty) < 1e-12 && Math.abs(tz) < 1e-12, '圆环面 (u=0,v=0) → (4,0,0)');
}

console.log('[compileFunction]');
const f1 = compileFunction('1/x', null, {});
assert(Number.isNaN(f1(0)), '1/x 在 x=0 处为 NaN(断点)');
assert(Math.abs(f1(2) - 0.5) < 1e-12, '1/x 在 x=2 处为 0.5');
const fsin = compileFunction('sin(a*x)', null, { a: 2 });
assert(Math.abs(fsin(Math.PI / 4) - 1) < 1e-12, 'sin(a*x) 代入参数 a=2 求值正确');
const fimp = compileFunction('x^2+y^2', '9', {});
assert(Math.abs(fimp(3, 0)) < 1e-12, '隐式 F=x^2+y^2-9 在 (3,0) 处为 0');
assert(Math.abs(fimp(0, 0) + 9) < 1e-12, '隐式 F 在 (0,0) 处为 -9');
const fsqrt = compileFunction('sqrt(x)', null, {});
assert(Number.isNaN(fsqrt(-1)), 'sqrt(-1) 为 NaN');

console.log('[pw 分段函数]');
{
  assert(classifyExpression('pw(x<0, x^2, x)').type === 'explicit2d', 'pw(x<0, x^2, x) → 2D 显函数');
  assert(!!classifyExpression('pw(x<0, x^2, x)').error === false, 'pw 不报未知函数');
  const scope = {};
  injectPlotterFuncs(scope);
  const fpw = compileFunction('pw(x<0, x^2, x)', null, scope);
  assert(Math.abs(fpw(-2) - 4) < 1e-12, 'pw: x=-2 → x^2=4');
  assert(Math.abs(fpw(3) - 3) < 1e-12, 'pw: x=3 → 默认值 x=3');
  const fpw2 = compileFunction('pw(x<0, -x, x>=0, x)', null, scope);
  assert(Math.abs(fpw2(-5) - 5) < 1e-12 && Math.abs(fpw2(2) - 2) < 1e-12, 'pw 偶数参数(无默认)各段取值正确');
  const fpw3 = compileFunction('pw(x<0, 1)', null, scope);
  assert(fpw3(-1) === 1 && Number.isNaN(fpw3(1)), 'pw 无默认且条件不满足 → NaN(不画)');
}

console.log('[概率分布函数]');
{
  const scope = {};
  injectPlotterFuncs(scope);
  const f = (src) => compileFunction(src, null, scope);
  const fe = (src) => f(src)(0); // 与自变量无关的常量求值
  assert(classifyExpression('normalpdf(x)').type === 'explicit2d', 'normalpdf(x) → 2D 显函数');
  assert(classifyExpression('normalcdf(x)').type === 'explicit2d', 'normalcdf(x) → 2D 显函数');
  assert(!!classifyExpression('tpdf(x, nu)', []).error, '未声明参数 nu → 报错');
  assert(classifyExpression('tpdf(x, nu)', ['nu']).type === 'explicit2d', 'tpdf(x,nu) 带滑块参数 → 2D 显函数');

  // erf(A&S 7.1.26,|误差| ≤ 1.5e-7)
  assert(Math.abs(fe('erf(1)') - 0.8427008) < 2e-7, 'erf(1) ≈ 0.8427008');
  assert(Math.abs(fe('erf(-1)') + 0.8427008) < 2e-7, 'erf 奇函数:erf(-1) = -erf(1)');
  assert(Math.abs(fe('erf(0)')) < 2e-7, 'erf(0) ≈ 0');

  // 正态
  assert(Math.abs(fe('normalpdf(0)') - 1 / Math.sqrt(2 * Math.PI)) < 1e-12, 'normalpdf(0) = 1/√(2π)');
  assert(Math.abs(fe('normalcdf(1.96)') - 0.9750021) < 2e-6, 'normalcdf(1.96) ≈ 0.9750021');
  assert(Math.abs(fe('normalcdf(0)') - 0.5) < 2e-7, 'normalcdf(0) = 0.5');
  assert(Math.abs(fe('normalpdf(2, 2, 3)') - 1 / (3 * Math.sqrt(2 * Math.PI))) < 1e-12, 'normalpdf(2,2,3) = 1/(3√(2π))');
  assert(Math.abs(fe('normalcdf(3, 2, 2)') - fe('normalcdf(0.5)')) < 1e-12, 'normalcdf 标准化一致');
  assert(Number.isNaN(fe('normalpdf(0, 0, 0)')) && Number.isNaN(fe('normalcdf(0, 0, -1)')), 'sigma ≤ 0 → NaN');

  // 二项 / 泊松
  assert(Math.abs(fe('binompdf(10, 0.5, 5)') - 252 / 1024) < 1e-12, 'binompdf(10,0.5,5) = 252/1024');
  assert(fe('binompdf(10, 0.5, 5.5)') === 0 && fe('binompdf(10, 0.5, 11)') === 0, 'binompdf:k 非整数/越界 → 0');
  assert(Number.isNaN(fe('binompdf(10, 1.5, 3)')), 'binompdf:p 越界 → NaN');
  assert(Math.abs(fe('binompdf(200, 0.3, 60)') - 0.0614617) < 1e-6, 'binompdf 大 n(log-gamma 不溢出)');
  assert(Math.abs(fe('poissonpdf(2, 3)') - 4 * Math.exp(-2) / 3) < 1e-12, 'poissonpdf(2,3) = 4e⁻²/3 ≈ 0.180447');
  assert(fe('poissonpdf(2, -1)') === 0 && fe('poissonpdf(2, 2.5)') === 0, 'poissonpdf:k 负/非整数 → 0');
  assert(Number.isNaN(fe('poissonpdf(-1, 2)')), 'poissonpdf:lambda < 0 → NaN');

  // t 分布
  assert(Math.abs(fe('tpdf(0, 1)') - 1 / Math.PI) < 1e-12, 'tpdf(0,1) = 1/π(柯西)');
  assert(Math.abs(fe('tcdf(0, 5)') - 0.5) < 1e-12, 'tcdf(0,nu) = 0.5');
  assert(Math.abs(fe('tcdf(1.96, 100000)') - 0.9750021) < 1e-4, 'tcdf 大自由度 ≈ 正态 cdf');
  assert(Math.abs(fe('tcdf(1, 1)') - 0.75) < 1e-12, 'tcdf(1,1) = 0.75(柯西)');
  assert(Number.isNaN(fe('tpdf(1, 0)')) && Number.isNaN(fe('tcdf(1, -2)')), 't 分布:nu ≤ 0 → NaN');

  // 卡方
  assert(Math.abs(fe('chisqpdf(2, 2)') - 0.5 * Math.exp(-1)) < 1e-12, 'chisqpdf(2,2) = 0.5·e⁻¹ ≈ 0.183940');
  assert(fe('chisqpdf(-1, 2)') === 0, 'chisqpdf:x < 0 → 0');
  assert(Number.isNaN(fe('chisqpdf(1, 0)')), 'chisqpdf:k ≤ 0 → NaN');

  // 底层构件
  assert(Math.abs(fe('gammaln(5)') - Math.log(24)) < 1e-12, 'gammaln(5) = ln(24)');
  assert(Math.abs(fe('betainc(0.5, 2, 2)') - 0.5) < 1e-12, 'betainc(0.5,2,2) = 0.5(对称)');
  assert(Math.abs(fe('betainc(0.9, 4, 1.5)') - 0.8272309365) < 1e-9, 'betainc 对称分支(x 靠近 1,对照 scipy)');
  assert(Math.abs(fe('tcdf(-0.7, 5)') - 0.2575744742) < 1e-9, 'tcdf 负 x(走 betainc 对称分支,对照 scipy)');
  assert(Math.abs(fe('gammainc(1, 1)') - (1 - Math.exp(-1))) < 1e-12, 'gammainc(1,1) = 1-e⁻¹');
  assert(Number.isNaN(fe('betainc(0.5, 0, 1)')) && Number.isNaN(fe('gammainc(1, 0)')), 'betainc/gammainc 非法参数 → NaN');

  // 命名函数体与组合表达式中可用
  defineNamedFunction({ name: 'mypdf', args: ['x'], body: 'normalpdf(x, 1, 2)' }, scope);
  const mypdf = compileFunction('mypdf(x) + erf(x)', null, scope);
  assert(Math.abs(mypdf(1) - (1 / (2 * Math.sqrt(2 * Math.PI)) + 0.8427008)) < 2e-7, '命名函数体内调用分布函数');
}

console.log('[分布工具助手:basicStats / histogramBins / discreteProbSum / quantileBisect / DIST_DEFS]');
{
  // basicStats(教材例题数据:均值 5,样本方差 32/7)
  const st = basicStats([2, 4, 4, 4, 5, 5, 7, 9]);
  assert(st.n === 8 && st.mean === 5, 'basicStats: n 与均值');
  assert(Math.abs(st.variance - 32 / 7) < 1e-12 && Math.abs(st.std - Math.sqrt(32 / 7)) < 1e-12, 'basicStats: 样本方差/标准差(n-1)');
  assert(st.min === 2 && st.max === 9, 'basicStats: min/max');
  assert(basicStats([]) === null && basicStats([NaN, Infinity]) === null, 'basicStats: 空/全无效 → null');
  assert(basicStats([7]).n === 1 && basicStats([7]).std === 0, 'basicStats: 单点方差为 0');

  // histogramBins
  const hb = histogramBins([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 5);
  assert(hb.counts.join(',') === '2,2,2,2,2' && hb.edges.length === 6, 'histogramBins: 指定 5 箱等宽,边界值入末箱');
  const hAuto = histogramBins([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 0);
  assert(hAuto.counts.length === Math.ceil(Math.log2(10)) + 1, 'histogramBins: Sturges 自动箱数');
  assert(hAuto.counts.reduce((s, c) => s + c, 0) === 10, 'histogramBins: 计数守恒');
  const hConst = histogramBins([3, 3, 3], 4);
  assert(hConst.counts.length === 1 && hConst.counts[0] === 3, 'histogramBins: 常数数据 → 单箱');
  assert(histogramBins([], 5) === null && histogramBins([NaN], 5) === null, 'histogramBins: 空 → null');

  // discreteProbSum:二项 P(3≤X≤5) = (C(10,3)+C(10,4)+C(10,5))/1024
  const dps = discreteProbSum((k) => binompdf(10, 0.5, k), 3, 5);
  assert(Math.abs(dps - (120 + 210 + 252) / 1024) < 1e-12, 'discreteProbSum: 二项 P(3≤X≤5) = 582/1024');
  assert(Math.abs(discreteProbSum((k) => binompdf(10, 0.5, k), 3.2, 4.8) - 210 / 1024) < 1e-12, 'discreteProbSum: 非整数边界按 ⌈a⌉..⌊b⌋ 取整');
  assert(Number.isNaN(discreteProbSum(() => 1, 0, 2e5)), 'discreteProbSum: 超 1e5 项 → NaN');
  assert(Number.isNaN(discreteProbSum(() => 1, 5, 3)), 'discreteProbSum: 空区间 → NaN');

  // quantileBisect:标准正态 0.975 分位 ≈ 1.959964
  const q975 = quantileBisect((x) => normalcdf(x, 0, 1), 0.975);
  assert(Math.abs(q975 - 1.959964) < 1e-5, 'quantileBisect: 正态 0.975 分位 ≈ 1.96');
  const qmed = quantileBisect((x) => normalcdf(x, 2, 3), 0.5);
  assert(Math.abs(qmed - 2) < 1e-8, 'quantileBisect: 中位数 = μ(自动扩括号)');
  assert(Number.isNaN(quantileBisect((x) => normalcdf(x), 1.5)), 'quantileBisect: p 越界 → NaN');

  // DIST_DEFS:表达式生成、参数校验、闭包
  assert(DIST_DEFS.binom.expr([20, 0.5], 'pdf') === 'binompdf(20, 0.5, floor(x))', 'DIST_DEFS: 二项绘图表达式(floor 阶梯)');
  assert(DIST_DEFS.poisson.expr([4], 'pdf') === 'poissonpdf(4, floor(x))', 'DIST_DEFS: 泊松绘图表达式');
  assert(DIST_DEFS.normal.expr([0, 1], 'cdf') === 'normalcdf(x, 0, 1)', 'DIST_DEFS: 正态 CDF 表达式');
  assert(DIST_DEFS.binom.check([20, 0.5]) === null && !!DIST_DEFS.binom.check([20.5, 0.5]), 'DIST_DEFS: 二项 n 整数校验');
  assert(!!DIST_DEFS.normal.check([0, 0]) && !!DIST_DEFS.poisson.check([-1]), 'DIST_DEFS: σ>0 / λ≥0 校验');
  // 连续区间概率 = CDF 差(对照 scipy:标准正态 P(-1≤X≤1) ≈ 0.6826895)
  const cdfN = DIST_DEFS.normal.cdf([0, 1]);
  assert(Math.abs(cdfN(1) - cdfN(-1) - 0.6826895) < 1e-6, 'DIST_DEFS: 正态区间概率 = CDF 差');
  // 卡方 cdf:k=2 时 F(x) = 1 - e^(-x/2)
  assert(Math.abs(DIST_DEFS.chisq.cdf([2])(2) - (1 - Math.exp(-1))) < 1e-12, 'DIST_DEFS: 卡方 cdf(k=2 对照指数分布)');
  // 离散 cdf = 累积求和(含 x<0 → 0)
  const cdfB = DIST_DEFS.binom.cdf([10, 0.5]);
  assert(Math.abs(cdfB(5) - 638 / 1024) < 1e-12 && cdfB(-1) === 0, 'DIST_DEFS: 二项 cdf 累积求和');
  // 离散 pdf 闭包按 floor 阶梯化(与绘图表达式一致)
  assert(DIST_DEFS.binom.pdf([10, 0.5])(5.7) === binompdf(10, 0.5, 5), 'DIST_DEFS: 二项 pdf 闭包 floor 阶梯');
}

console.log('[marching squares: 圆 x^2+y^2=4]');
{
  const N = 121, MIN = -3, MAX = 3;
  const F = compileFunction('x^2+y^2', '4', {});
  const values = [];
  for (let j = 0; j < N; j++) {
    const row = [];
    const yv = MIN + (j / (N - 1)) * (MAX - MIN);
    for (let i = 0; i < N; i++) {
      const xv = MIN + (i / (N - 1)) * (MAX - MIN);
      row.push(F(xv, yv));
    }
    values.push(row);
  }
  const segs = marchingSquares(values, N, N, MIN, MAX, MIN, MAX);
  assert(segs.length > 100, `提取到足够多线段(${segs.length} > 100)`);
  let maxErr = 0;
  for (const [x1, y1, x2, y2] of segs) {
    for (const [px, py] of [[x1, y1], [x2, y2]]) {
      const r = Math.hypot(px, py);
      maxErr = Math.max(maxErr, Math.abs(r - 2));
    }
  }
  assert(maxErr < 0.06, `所有端点半径≈2(最大误差 ${maxErr.toFixed(4)} < 0.06)`);
}

console.log('[exprToGLSL: GLSL 生成]');
setGLMath(math);
{
  const g1 = exprToGLSL('(x^2+y^2)-(9)');
  assert(g1 !== null && (g1.includes('pow') || g1.includes('*')), 'x^2+y^2-9 → 含 pow 或乘法形式');
  const g2 = exprToGLSL('sin(x*y)-cos(x/y)');
  assert(g2 !== null && g2.includes('sin(') && g2.includes('cos('), 'sin(x*y)-cos(x/y) → sin/cos 保留');
  const g3 = exprToGLSL('sin(a*x)+y', { a: 2.5 });
  assert(g3 !== null && g3.includes('2.5') && !/\bsin\(a\b/.test(g3), '滑块参数 a=2.5 内联为字面量');
  const g4 = exprToGLSL('x+pi');
  assert(g4 !== null && g4.includes('3.14159'), '常量 pi 内联');
  const g5 = exprToGLSL('log10(x)+log2(y)');
  assert(g5 !== null && g5.includes('log(') && g5.includes('log2('), 'log10/log2 可转换');
  assert(exprToGLSL('pw(x<0, x^2, x)') === null, '分段函数 pw → null(回退 CPU)');
  assert(exprToGLSL('normalpdf(x)') === null, '分布函数 normalpdf → null(回退 CPU)');
  assert(exprToGLSL('f(x)+y') === null, '用户命名函数 → null(回退 CPU)');
  assert(exprToGLSL('x+w') === null, '未知符号 → null(回退 CPU)');
  assert(exprToGLSL('x+') === null, '语法错误 → null');
  const g8 = exprToGLSL('x^2');
  assert(g8 !== null && !g8.includes('pow'), '整数小指数展开为乘法链(避免 GLSL pow 负底数 NaN)');
  const g9 = exprToGLSL('x^0.5');
  assert(g9 !== null && g9.includes('pow('), '非整数指数 → pow');
  assert(gpuAvailable() === false, 'Node 环境(无 DOM)gpuAvailable 为 false,模块可安全导入');
}

console.log('[compileComplex: 复变函数编译]');
{
  const fz = compileComplex('z^2', {});
  const v = fz(1, 1);
  assert(v && Math.abs(v[0]) < 1e-12 && Math.abs(v[1] - 2) < 1e-12, '(1+i)² → (0, 2)');
  const fe = compileComplex('exp(z)', {});
  const ve = fe(0, Math.PI);
  assert(ve && Math.abs(ve[0] + 1) < 1e-12 && Math.abs(ve[1]) < 1e-12, 'exp(πi) → (-1, 0)(实数结果视为 [v,0])');
  const fi = compileComplex('1/z', {});
  assert(fi(0, 0) === null, '1/z 在 z=0 → null(非有限)');
  assert(Math.abs(fi(2, 0)[0] - 0.5) < 1e-12 && Math.abs(fi(2, 0)[1]) < 1e-12, '1/z 在 z=2 → (0.5, 0)');
  const fs = compileComplex('sin(z)', {});
  const vs = fs(0, 1);
  assert(vs && Math.abs(vs[0]) < 1e-12 && Math.abs(vs[1] - Math.sinh(1)) < 1e-12, 'sin(i) → (0, sinh(1))');
  const fa = compileComplex('abs(z)', {});
  assert(fa(3, 4)[0] === 5 && fa(3, 4)[1] === 0, 'abs(3+4i) → (5, 0)');
  const fp = compileComplex('a*z', { a: 2.5 });
  assert(fp(1, 0)[0] === 2.5, '复变函数引用滑块参数');
  const fb = compileComplex('z>1', {});
  assert(fb(2, 0) === null, '布尔结果 → null');
}

console.log('[complexLandscapeExpr: |f(z)| 模曲面]');
{
  const src = complexLandscapeExpr('(z^2-1)/(z^2+1)');
  const cls = classifyExpression(src);
  assert(cls.type === 'explicit3d', '|f(z)| 模曲面 → 3D 显函数');
  const g = compileFunction(cls.lhs, cls.rhs, {});
  assert(Math.abs(g(0, 0) - 1) < 1e-12, 'z=0:|(-1)/1| = 1(复数中间过程取模)');
  assert(Math.abs(g(1, 0)) < 1e-12, 'z=1:|0/2| = 0(零点)');
  assert(!Number.isFinite(g(0, 1)), 'z=i 处为极点 → NaN(非有限)');
  assert(Math.abs(g(2, 0) - 0.6) < 1e-12, 'z=2:|3/5| = 0.6');
  const wb = complexLandscapeExpr('z*zz + 2');
  assert(wb.includes('zz') && !wb.includes('z*((x)'), '词边界替换:标识符内的 z 不动');
}

console.log('[exprToComplexGLSL: 复数 GLSL 生成]');
setCGLMath(math);
{
  const g1 = exprToComplexGLSL('z^2');
  assert(g1 !== null && g1.includes('cmul'), 'z^2 → 整数指数展开为 cmul 链');
  const g2 = exprToComplexGLSL('sin(z)');
  assert(g2 !== null && g2.includes('csin'), 'sin(z) → csin');
  const g3 = exprToComplexGLSL('(z^2-1)/(z^2+1)');
  assert(g3 !== null && g3.includes('cdiv'), '(z²-1)/(z²+1) → cdiv');
  const g4 = exprToComplexGLSL('a*z', { a: 2.5 });
  assert(g4 !== null && g4.includes('vec2(2.5, 0.0)') && !/\bz\s*=\s*a\b/.test(g4), '滑块参数 a=2.5 内联为 vec2 字面量');
  const g5 = exprToComplexGLSL('z+i');
  assert(g5 !== null && g5.includes('vec2(0.0, 1.0)'), '虚数单位 i → vec2(0,1)');
  const g6 = exprToComplexGLSL('z+pi');
  assert(g6 !== null && g6.includes('3.14159'), '常量 pi 内联');
  const g7 = exprToComplexGLSL('z^0.5');
  assert(g7 !== null && g7.includes('cpow'), '非整数指数 → 极式 cpow');
  const g8 = exprToComplexGLSL('exp(z)+log(z)+sqrt(z)+abs(z)+arg(z)');
  assert(g8 !== null && g8.includes('cexp') && g8.includes('clog') && g8.includes('csqrt'), 'exp/log/sqrt/abs/arg 可转换');
  assert(exprToComplexGLSL('pw(z<1, z, 1)') === null, '分段函数 pw → null(回退 CPU)');
  assert(exprToComplexGLSL('f(z)') === null, '用户命名函数 → null(回退 CPU)');
  assert(exprToComplexGLSL('z+w') === null, '未知符号 → null(回退 CPU)');
  assert(exprToComplexGLSL('z+') === null, '语法错误 → null');
  assert(gpuComplexAvailable() === false, 'Node 环境(无 DOM)gpuComplexAvailable 为 false,模块可安全导入');
}

console.log('[complexColor/renderComplexCPU: 域着色公式]');
{
  assert(complexColor(NaN, 0) === null && complexColor(0, Infinity) === null, 'NaN/Inf → null(透明标记)');
  const c0 = complexColor(0, 0);
  assert(c0[0] === 0 && c0[1] === 0 && c0[2] === 0, 'w=0 → 黑(零点)');
  const cn = complexColor(-2, 0); // arg=π → 青
  assert(cn[0] === 0 && cn[1] > 0 && cn[1] === cn[2], '负实轴 → 青(r=0, g=b)');
  const ang = 0.37;
  const rad = 1.7; // log10(1.7)≈0.23,ang 0.37 不在等值线上
  const cp = complexColor(rad * Math.cos(ang), rad * Math.sin(ang));
  const cq = complexColor(rad * Math.cos(ang - 2 * Math.PI), rad * Math.sin(ang - 2 * Math.PI));
  assert(cp.join() === cq.join(), '辐角回绕 ±2π 颜色一致');
  const big = complexColor(1e6, 0)[0];
  const small = complexColor(0.5, 0)[0];
  assert(big > small, '|w| 越大越亮(极点白)');
  // CPU 渲染:恒等映射 w=z,无定义点透明,域外透明
  const px = renderComplexCPU({
    evalFn: (re, im) => (re > 0 ? [re, im] : null),
    mask: ({ x }) => x < 0.75,
    pxW: 2, pxH: 1,
    sample: (i) => [0.25 + 0.5 * i, 0],
  });
  assert(px && px.length === 8 && px[3] === 255, '有效像素 alpha=255');
  assert(px[7] === 0, '域外像素(mask 排除)→ 透明');
  const px2 = renderComplexCPU({
    evalFn: () => [0, 0], pxW: 1, pxH: 1, sample: () => [NaN, 0],
  });
  assert(px2 && px2[3] === 0, '采样坐标非有限 → 透明');
}

console.log('[scale: 对数轴变换]');
{
  assert(fwdScale(false, 5) === 5 && invScale(false, -3.2) === -3.2, '线性轴 fwd/inv 为恒等映射');
  assert(Math.abs(fwdScale(true, 100) - 2) < 1e-12, 'log fwd:100 → 2');
  assert(Math.abs(invScale(true, 2) - 100) < 1e-9, 'log inv:2 → 100');
  let rtOk = true;
  for (const x of [1e-6, 0.01, 0.5, 1, 7.5, 1e6]) {
    if (Math.abs(invScale(true, fwdScale(true, x)) / x - 1) > 1e-9) rtOk = false;
  }
  assert(rtOk, 'log fwd/inv 往返一致(6 个数量级)');
  assert(!Number.isFinite(fwdScale(true, -3)) && !Number.isFinite(fwdScale(true, 0)), 'log fwd 非正数 → 非有限值(NaN/-∞,自然跳过)');
}

console.log('[scale: clampLogRange 范围钳制]');
{
  const [a1, b1] = clampLogRange(-5, 10);
  assert(a1 === 0.01 && b1 === 10, '下端非正 → 钳到上端的 1/1000:[0.01, 10]');
  const [a2, b2] = clampLogRange(-5, -1);
  assert(a2 === 0.1 && b2 === 10, '整段非正 → 默认 [0.1, 10]');
  const [a3, b3] = clampLogRange(3, 3);
  assert(a3 === 3 && b3 === 30, 'min >= max → 上限扩为 10 倍');
  const [a4, b4] = clampLogRange(0.5, 500);
  assert(a4 === 0.5 && b4 === 500, '已合法的正数范围保持不变');
}

console.log('[scale: logTicks 对数刻度]');
{
  const t1 = logTicks(-1, 2);
  assert(t1.majors.join(',') === '-1,0,1,2', '主线为可见整数十年级 [-1..2]');
  assert(t1.minors.length === 24, '三个完整十倍程 × 8 条次线(2..9)= 24');
  assert(Math.abs(t1.minors[0] - (Math.log10(2) - 1)) < 1e-12, '首条次线为 2×10^-1 的绘图坐标');
  const t2 = logTicks(Math.log10(3), Math.log10(20));
  assert(t2.majors.join(',') === '1', '范围 [3,20] 主线只含 10^1(10^0 在界外)');
  assert(t2.minors.every((u) => u > Math.log10(3) && u < Math.log10(20)), '次线全部落在范围内');
  const t3 = logTicks(2, -1);
  assert(t3.majors.length === 0 && t3.minors.length === 0, '倒置范围 → 空刻度');
}

console.log('[scale: decadeLabel 标签]');
{
  assert(decadeLabel(0) === '1' && decadeLabel(3) === '1000' && decadeLabel(-2) === '0.01', '小 |k| 用普通数值');
  assert(decadeLabel(7) === '10^7' && decadeLabel(-6) === '10^-6', '大 |k| 用 10^k 形式');
}

console.log('[exprToTeX: 表达式 → LaTeX]');
{
  assert(exprToTeX('sin(x)', 'explicit2d', math) === 'y = \\sin\\left( x\\right)', '显式 2D → y = sin(x)');
  assert(exprToTeX('x^2+y^2', 'explicit3d', math).startsWith('z = '), '显式 3D → z = …');
  assert(exprToTeX('x^2+y^2=9', 'implicit2d', math).includes('= 9'), '隐式方程保留等号');
  assert(exprToTeX('y>x^2', 'inequality2d', math).includes('>'), '不等式 > 保留');
  assert(exprToTeX('x^2+y^2<=9', 'inequality2d', math).includes('\\leq'), '不等式 ≤ → \\leq');
  assert(exprToTeX('x^2+y^2>=9', 'inequality2d', math).includes('\\geq'), '不等式 ≥ → \\geq');
  const polar = exprToTeX('r=cos(3*θ)', 'polar2d', math);
  assert(polar.startsWith('r = ') && polar.includes('\\theta'), '极坐标 → r = … 且 θ → \\theta');
  const para = exprToTeX('cos(t), sin(t)', 'parametric2d', math);
  assert(para.includes('\\begin{cases}') && para.includes('x = ') && para.includes('y = '), '参数 2D → cases{x,y}');
  const paraPre = exprToTeX('x=cos(t), y=sin(t)', 'parametric2d', math);
  assert(paraPre.includes('\\begin{cases}') && !/x = x/.test(paraPre), '带 x=/y= 前缀的参数方程去前缀');
  const p3 = exprToTeX('cos(t), sin(t), t/3', 'parametric3d', math);
  assert(p3.includes('z = '), '参数 3D → cases 含 z');
  assert(exprToTeX('(1, 2)', 'point2d', math).startsWith('\\left('), '点 → \\left(1, 2\\right)');
  assert(exprToTeX('P=(1, 2)', 'point2d', math).startsWith('P = \\left('), '命名点 → P = \\left(…\\right)');
  assert(exprToTeX('(1, 2, 3)', 'point3d', math).startsWith('\\left('), '三维点 → \\left(…\\right)');
  const vf = exprToTeX('(-y, x)', 'vectorfield2d', math);
  assert(vf.startsWith('\\left(') && vf.includes('- y'), '向量场 → \\left(-y, x\\right)');
  const vf3 = exprToTeX('(-y, x, 0)', 'vectorfield3d', math);
  assert(vf3.startsWith('\\left(') && vf3.includes(',\\;'), '三维向量场 → \\left(P, Q, R\\right)');
  const named = exprToTeX('f(x)=x^2', 'explicit2d', math);
  assert(named.startsWith('f\\left(') && named.includes(' = '), '命名函数 → f(x) = x²');
  assert(!exprToTeX('sin(x){x>0}', 'explicit2d', math).includes('{'), '{domain} 后缀被剥离');
  assert(exprToTeX('x^2+', 'explicit2d', math) === 'x^2+', 'toTex 失败回退原文');
}

console.log('[exprToPy: mathjs → numpy 文本]');
{
  assert(exprToPy('x^2+sin(x)') === 'x**2+np.sin(x)', '^ → ** 且 sin → np.sin');
  assert(exprToPy('cos(3*θ)') === 'np.cos(3*th)', 'θ → th');
  assert(exprToPy('2*pi+e') === '2*np.pi+np.e', 'pi/e → np.pi/np.e');
  assert(exprToPy('max(x, 0)') === 'np.maximum(x, 0)', 'max → np.maximum');
  assert(exprToPy('f(x)+1', ['f']) === 'f(x)+1', '命名函数名保持不变');
}

console.log('[sceneToPython: 场景复现脚本]');
{
  const py = sceneToPython({
    functions: [
      { expr: 'x^2', type: 'explicit2d', visible: true, color: '#4fc3f7' },
      { expr: 'x^2+y^2=9', type: 'implicit2d', visible: true, color: '#ff8a65' },
      { expr: 'y>x^2', type: 'inequality2d', visible: true, color: '#aed581' },
      { expr: 'cos(t), sin(t)', type: 'parametric2d', visible: true, color: '#ba68c8' },
      { expr: 'r=1+sin(θ)', type: 'polar2d', visible: true, color: '#fff176' },
      { expr: 'P=(a, 2)', type: 'point2d', visible: true, color: '#f06292' },
      { expr: '(-y, x)', type: 'vectorfield2d', visible: true, color: '#4db6ac' },
      { expr: 'contour(x^2-y^2)', type: 'contour2d', visible: true, color: '#ff8a65' },
      { expr: 'contour(x^2+y^2, 1, 4)', type: 'contour2d', visible: true, color: '#ba68c8' },
      { expr: '(-y, x, 0)', type: 'vectorfield3d', visible: true, color: '#fff176' },
      { expr: 'x^2-y^2', type: 'explicit3d', visible: true, color: '#ffab40' },
      { expr: 'cos(t), sin(t), t/3', type: 'parametric3d', visible: true, color: '#4fc3f7' },
      { expr: 'x^2+y^2+z^2=9', type: 'implicit3d', visible: true, color: '#ff8a65' },
      { expr: '(3+cos(v))*cos(u), (3+cos(v))*sin(u), sin(v)', type: 'parametricSurface', visible: true, color: '#aed581' },
      { expr: 'f(x)=x^2+1', type: 'namedFunc', visible: true, color: '#ba68c8' },
      { expr: 'g(z)=z^2-1', type: 'complexmap', visible: true, color: '#4fc3f7' },
      { expr: 'pw(x<0, x^2, x)', type: 'explicit2d', visible: true, color: '#fff176' },
      { expr: 'sin(x)', type: 'explicit2d', visible: false, color: '#f06292' },
    ],
    view: { xMin: -10, xMax: 10, yMin: -6, yMax: 6 },
    ranges3d: { xMin: -10, xMax: 10, yMin: -10, yMax: 10, zMin: -6, zMax: 6 },
    logX: true,
    logY: false,
    equalAspect: true,
    params: [{ name: 'a', value: 2 }],
    paramRanges: { tMin: -Math.PI, tMax: Math.PI, thMin: 0, thMax: 2 * Math.PI },
    date: '2026-07-23',
  });
  assert(py.includes('# ƒ Dachiver') && py.includes('2026-07-23'), '头部注释含应用名与日期');
  assert(py.includes('import numpy as np') && py.includes('import matplotlib.pyplot as plt'), 'numpy/matplotlib 导入');
  assert(py.includes('from mpl_toolkits.mplot3d import Axes3D'), '含 3D 时导入 mplot3d');
  assert(py.includes('# 拖动参数对应值') && py.includes('a = 2'), '滑块参数以当前值输出');
  assert(py.includes('y1 = x**2'), '显式 2D:^ → **');
  assert(py.includes('ax.contour(xx, yy, z2, levels=[0]'), '隐式 → contour levels=[0]');
  assert(py.includes('ax.contourf(xx, yy, z3, levels=[0, np.inf]'), '不等式 > → contourf 区域');
  assert(py.includes('t = np.linspace(-3.141592654, 3.141592654, 600)'), '参数方程按 t 范围采样');
  assert(py.includes('th = np.linspace(0, 6.283185307, 600)') && py.includes('np.cos(th)'), '极坐标按 θ 范围采样');
  assert(py.includes('ax.scatter([a], [2]') && py.includes("ax.annotate('P'"), '点 → scatter + annotate');
  assert(py.includes('ax.quiver(qx, qy'), '向量场 → quiver');
  assert(py.includes("ax.contour(xx, yy, z") && py.includes("levels=9, cmap='coolwarm'"), '等值线自动高度 → ax.contour levels=9');
  assert(py.includes("levels=[1, 4], cmap='coolwarm'"), '等值线显式高度 → ax.contour levels=[1, 4]');
  assert(py.includes('该类型暂不支持导出(vectorfield3d)'), '三维向量场 → 注释回退');
  assert(py.includes('ax3.plot_surface(xx3, yy3'), '显式 3D → plot_surface');
  assert(py.includes('ax3.plot(') && py.includes('t/3'), '参数 3D 曲线 → ax3.plot');
  assert(py.includes('该类型暂不支持导出(implicit3d)') && py.includes('该类型暂不支持导出(parametricSurface)'), 'implicit3d/参数曲面 → 注释回退');
  assert(py.includes('def f(x):') && py.includes('return x**2+1'), '命名函数 → Python def');
  assert(py.includes('# 复变函数域着色暂不支持导出:g(z)=z^2-1'), '复变域着色 → 注释回退');
  assert(py.includes('pw 暂不支持自动转换'), 'pw 分段函数 → 注释回退');
  assert(!py.includes('np.sin(x)'), '隐藏函数不导出');
  assert(py.includes("ax.set_xscale('log')") && !py.includes("ax.set_yscale('log')"), '对数轴 → xscale(log)');
  assert(py.includes("ax.set_aspect('equal')"), '等轴 → set_aspect(equal)');
  assert(py.includes('ax.set_xlim(-10, 10)') && py.includes('ax.set_ylim(-6, 6)'), '视图范围 → xlim/ylim');
  assert(py.trimEnd().endsWith('plt.show()'), '以 plt.show() 结尾');
}

console.log('[textmode: 文本模式序列化/解析往返]');
{
  const list = [
    { expr: 'sin(x)', visible: true },
    { expr: 'x^2+y^2=9', visible: false },
    { expr: 'cos(t), sin(t)', visible: true },
  ];
  const text = functionsToText(list);
  assert(text === 'sin(x)\n# x^2+y^2=9\ncos(t), sin(t)', '序列化:隐藏行加 # 前缀');
  const rt = textToFunctions(text);
  assert(rt.errors.length === 0 && rt.entries.length === 3, '解析:无错误且条目数一致');
  assert(rt.entries[0].expr === 'sin(x)' && rt.entries[0].hidden === false, '往返:可见行');
  assert(rt.entries[1].expr === 'x^2+y^2=9' && rt.entries[1].hidden === true, '往返:隐藏标记还原');
  assert(rt.entries[2].expr === 'cos(t), sin(t)', '往返:含逗号行不受影响');

  const blanks = textToFunctions('\nsin(x)\n   \n# cos(x)\n#');
  assert(blanks.entries.length === 2 && blanks.errors.length === 0, '空行/纯空白行/仅 # 行均忽略');
  assert(blanks.entries[1].expr === 'cos(x)' && blanks.entries[1].hidden === true, '忽略空行后隐藏标记仍正确');

  const validate = (e) => classifyExpression(e).error || null;
  const bad = textToFunctions('sin(x)\nw+1\n# y>\ncos(x)', validate);
  assert(bad.errors.length === 2, '坏行报错:2 个错误');
  assert(bad.errors[0].line === 2 && bad.errors[0].message.includes('w'), '坏行报错:行号与消息(未识别的符号 w)');
  assert(bad.errors[1].line === 3, '坏行报错:行号按原始行计(含隐藏标记行)');
  assert(bad.entries.length === 2 && bad.entries[1].expr === 'cos(x)', '错误行不进 entries,其余保留');

  const rt2 = textToFunctions(functionsToText(list));
  assert(functionsToText(rt2.entries.map((e) => ({ expr: e.expr, visible: !e.hidden }))) === text, '序列化→解析→序列化 完全往返');
}

console.log('[folders: 文件夹分组纯逻辑]');
{
  const folders = [];
  const fns = [
    { expr: 'sin(x)', visible: true },
    { expr: 'cos(x)', visible: true },
    { expr: 'x^2', visible: false },
    { expr: 'tan(x)', visible: true },
  ];

  // createFolder:默认名唯一递增、id 唯一、指定名去空白
  const f1 = createFolder(folders);
  const f2 = createFolder(folders);
  assert(f1.name === '文件夹 1' && f2.name === '文件夹 2', '默认名「文件夹 N」递增且不重复');
  assert(f1.id !== f2.id && f1.collapsed === false, 'id 唯一,默认展开');
  const custom = createFolder(folders, '  三角函数  ');
  assert(custom.name === '三角函数', '指定名生效并去除首尾空白');
  const f3 = createFolder(folders);
  assert(f3.name === '文件夹 3', '指定名不占用默认序号');
  const dupName = createFolder(folders, '三角函数');
  assert(dupName.name === '三角函数', '显式重名允许(与默认名查重无关)');

  // renameFolder:成功 / 空名拒绝 / 不存在拒绝
  assert(renameFolder(folders, f1.id, ' 组A ')?.name === '组A', '重命名成功(去空白)');
  assert(renameFolder(folders, f1.id, '   ') === null && f1.name === '组A', '空名拒绝并保持原名');
  assert(renameFolder(folders, 9999, 'x') === null, '不存在的 id 返回 null');

  // moveFnToFolder:有效 / null 移出 / 无效拒绝
  assert(moveFnToFolder(fns[0], f1.id, folders) && fns[0].folderId === f1.id, '移入文件夹');
  assert(moveFnToFolder(fns[1], f1.id, folders) && moveFnToFolder(fns[2], f2.id, folders), '多个成员分配');
  assert(moveFnToFolder(fns[3], 9999, folders) === false && fns[3].folderId == null, '无效 id 拒绝且不改动');
  assert(moveFnToFolder(fns[3], null, folders) && fns[3].folderId === null, 'null 表示未分组');

  // toggleFolderVisibility:显式目标 / 自动取反 / 返回变更信息
  let r = toggleFolderVisibility(fns, f1.id, false);
  assert(r.count === 2 && r.changed === 2 && r.visible === false, '整夹隐藏:返回 {count, changed, visible}');
  assert(fns[0].visible === false && fns[1].visible === false, '整夹隐藏生效');
  assert(fns[2].visible === false && fns[3].visible === true, '其他文件夹/未分组成员不受影响');
  r = toggleFolderVisibility(fns, f1.id, true);
  assert(r.changed === 2 && fns[0].visible === true, '整夹显示生效');
  fns[1].visible = false;
  r = toggleFolderVisibility(fns, f1.id);
  assert(r.visible === true && fns[0].visible === true && fns[1].visible === true, '自动模式:有隐藏成员则全部显示');
  r = toggleFolderVisibility(fns, f1.id);
  assert(r.visible === false && r.changed === 2, '自动模式:全部可见则全部隐藏');
  r = toggleFolderVisibility(fns, 9999);
  assert(r.count === 0 && r.changed === 0, '不存在的文件夹:无成员无改动');

  // dissolveFolder:成员移出为未分组,文件夹移除;不存在的 id 为空操作
  const d1 = dissolveFolder(folders, fns, f1.id);
  assert(d1.found === true && d1.moved === 2 && d1.name === '组A', '解散返回 {found, moved, name}');
  assert(fns[0].folderId === null && fns[1].folderId === null, '解散后成员回到未分组');
  assert(fns[2].folderId === f2.id, '解散不影响其他文件夹成员');
  assert(!folders.some((fd) => fd.id === f1.id) && folders.length === 4, '文件夹已移除');
  const d2 = dissolveFolder(folders, fns, 9999);
  assert(d2.found === false && d2.moved === 0 && folders.length === 4, '不存在的 id:空操作');

  // createFolder:上限与 id 复用(max+1)
  dissolveFolder(folders, fns, f2.id);
  const maxId = Math.max(...folders.map((fd) => fd.id));
  const next = createFolder(folders);
  assert(next.id === maxId + 1, '新 id 为现有最大 id + 1(解散后不冲突)');
  while (folders.length < MAX_FOLDERS) createFolder(folders);
  assert(createFolder(folders) === null && folders.length === MAX_FOLDERS, `数量达上限 ${MAX_FOLDERS} 后返回 null`);
}

console.log('[parseCSV]');
{
  // 分隔符:逗号
  let r = parseCSV('1,2\n3,4\n5,6');
  assert(r.columns.length === 2 && r.rows === 3, '逗号分隔:2 列 3 行');
  assert(r.columns[0].name === 'x' && r.columns[1].name === 'y', '无表头 2 列自动命名 x,y');
  assert(r.columns[0].values.join() === '1,3,5' && r.columns[1].values.join() === '2,4,6', '逗号分隔:数值正确');
  assert(r.warnings.length === 0, '干净输入无警告');

  // 分隔符:分号 / 制表符 / 空白
  r = parseCSV('1;2\n3;4');
  assert(r.columns.length === 2 && r.columns[1].values[1] === 4, '分号分隔');
  r = parseCSV('1\t2\n3\t4');
  assert(r.columns.length === 2 && r.columns[1].values[1] === 4, '制表符分隔');
  r = parseCSV('0 1\n1   3\n2\t7');
  assert(r.columns.length === 2 && r.columns[1].values.join() === '1,3,7', '空白(空格连续/制表)分隔');

  // 表头
  r = parseCSV('time,value\n0,1.5\n1,2.5');
  assert(r.hasHeader && r.columns[0].name === 'time' && r.columns[1].name === 'value', '非数值首行 → 表头列名');
  assert(r.rows === 2 && r.columns[1].values[0] === 1.5, '表头行不计入数据');
  r = parseCSV('a,b,c\n1,2,3');
  assert(r.columns.map((c) => c.name).join() === 'a,b,c', '3 列表头自定义名');
  r = parseCSV('1,2,3\n4,5,6');
  assert(r.columns.map((c) => c.name).join() === 'x,y,z', '无表头 3 列自动命名 x,y,z');
  r = parseCSV('1,2,3,4\n5,6,7,8');
  assert(r.columns[0].name === '列1' && r.columns[3].name === '列4', '4 列及以上自动命名 列N');

  // 引号
  r = parseCSV('name,val\n"a,b",1\n"c""d",2');
  assert(r.hasHeader && r.rows === 2, '引号:含逗号的表头单元格不拆列');
  assert(r.columns[0].name === 'name' && r.columns[1].values.join() === '1,2', '引号:数据列正确');
  r = parseCSV('1,2\n"3,4",5');
  assert(r.columns.length === 2 && Number.isNaN(r.columns[0].values[1]) && r.columns[1].values[1] === 5, '引号内含逗号不拆列(该单元格按非数值 → NaN)');

  // 非数值 / 缺列(参差行)
  r = parseCSV('1,2\nfoo,4\n5');
  assert(Number.isNaN(r.columns[0].values[1]), '非数值单元格 → NaN');
  assert(r.columns[0].values[2] === 5 && Number.isNaN(r.columns[1].values[2]), '缺列行 → NaN 补齐');
  assert(r.warnings.some((w) => w.includes('非数值')), '非数值产生警告');
  assert(r.warnings.some((w) => w.includes('列数不一致')), '参差行产生警告');

  // 空行跳过 / 空输入 / 单列
  r = parseCSV('1,2\n\n   \n3,4\n');
  assert(r.rows === 2 && r.columns[0].values[1] === 3, '空行与纯空白行跳过');
  r = parseCSV('');
  assert(r.columns.length === 0 && r.warnings.length > 0, '空输入 → 空列 + 警告');
  r = parseCSV('   \n  ');
  assert(r.columns.length === 0, '纯空白输入 → 空列');
  r = parseCSV('1\n2\n3');
  assert(r.columns.length === 1 && r.rows === 3, '单列数据可解析');
}

console.log('[lmfit: extractFitParams 参数提取]');
{
  let r = extractFitParams('a*sin(b*x+c)+d');
  assert(r.params && r.params.join() === 'a,b,c,d', '自由符号 → 拟合参数 a,b,c,d');
  r = extractFitParams('a*sin(b*x+c)+d', ['c']);
  assert(r.params && r.params.join() === 'a,b,d', '滑块参数 c 固定,不参与拟合');
  assert(!!extractFitParams('pi*x+e').error, '仅常量 pi/e → 无可拟合参数报错');
  assert(!!extractFitParams('sin(x)').error, '无未知符号 → 报错');
  const r9 = extractFitParams('a1*x+a2+a3+a4+a5+a6+a7+a8+a9');
  assert(r9.error && r9.error.includes('最多 8'), '9 个参数 → 超限报错');
  const rfoo = extractFitParams('foo(a*x)+b');
  assert(rfoo.error && rfoo.error.includes('未定义的函数'), '未知函数调用 → 报错');
  r = extractFitParams('f(a*x)+b', [], ['f']);
  assert(r.params && r.params.join() === 'a,b', '已定义命名函数可用');
  assert(!!extractFitParams('a*x+').error, '语法错误 → 中文报错');
}

console.log('[lmfit: fitModel 非线性拟合]');
{
  const lin = (a, b, n) => Array.from({ length: n }, (_, i) => a + (b - a) * i / (n - 1));
  // 正弦模型(存在等价参数化,故以预测值与 |a|、|b| 为准)
  const xs = lin(0, 10, 101);
  const truth = (x) => 2 * Math.sin(1.5 * x + 0.3) + 1;
  const predErr = (ps) => Math.max(...xs.map((x) => Math.abs(ps.a * Math.sin(ps.b * x + ps.c) + ps.d - truth(x))));
  let r = fitModel('a*sin(b*x+c)+d', ['a', 'b', 'c', 'd'], xs, xs.map(truth));
  assert(r.converged && r.sse < 1e-20, 'a*sin(b*x+c)+d 干净数据收敛');
  assert(predErr(r.params) < 1e-8, `干净数据预测误差 ${predErr(r.params).toExponential(2)} < 1e-8`);
  assert(Math.abs(Math.abs(r.params.a) - 2) < 1e-6 && Math.abs(Math.abs(r.params.b) - 1.5) < 1e-6
    && Math.abs(r.params.d - 1) < 1e-6, '干净数据恢复 |a|=2,|b|=1.5,d=1');

  // 加确定性小噪声
  const yn = xs.map((x, i) => truth(x) + Math.sin(i * 12.9898) * 0.02);
  r = fitModel('a*sin(b*x+c)+d', ['a', 'b', 'c', 'd'], xs, yn);
  assert(r.converged && predErr(r.params) < 0.02, `含噪数据收敛,预测误差 ${predErr(r.params).toFixed(4)} < 0.02`);
  assert(Math.abs(Math.abs(r.params.a) - 2) < 0.01 && Math.abs(r.params.d - 1) < 0.01, '含噪数据参数接近真值');
  assert(r.r2 > 0.999 && r.paramStdErr && r.paramStdErr.a > 0, 'R² 与参数标准误');

  // 指数模型
  const xe = lin(0, 5, 51);
  const ye = xe.map((x) => 3 * Math.exp(-0.5 * x) + 1);
  r = fitModel('a*exp(-b*x)+c', ['a', 'b', 'c'], xe, ye);
  assert(r.converged && Math.abs(r.params.a - 3) < 1e-6 && Math.abs(r.params.b - 0.5) < 1e-6
    && Math.abs(r.params.c - 1) < 1e-6, 'a*exp(-b*x)+c 恢复 a=3,b=0.5,c=1');

  // 线性模型对照已知最小二乘闭式解(含噪)
  const xl = lin(0, 5, 21);
  const yl = xl.map((x, i) => 2.5 * x - 1.2 + Math.sin(i * 7.13) * 0.1);
  const mx = xl.reduce((s, v) => s + v, 0) / xl.length;
  const my = yl.reduce((s, v) => s + v, 0) / yl.length;
  const slope = xl.reduce((s, v, i) => s + (v - mx) * (yl[i] - my), 0)
    / xl.reduce((s, v) => s + (v - mx) ** 2, 0);
  const intercept = my - slope * mx;
  r = fitModel('a*x+b', ['a', 'b'], xl, yl);
  assert(r.converged && Math.abs(r.params.a - slope) < 1e-9 && Math.abs(r.params.b - intercept) < 1e-9,
    '线性 a*x+b 与闭式最小二乘一致');

  // 错误与边界
  assert(!!fitModel('a*x+b', ['a', 'b'], [1], [1]).error, 'n < p → 中文报错');
  assert(!!fitModel('a/x', ['a'], [0, 1, 2], [1, 2, 3]).error, '模型溢出(非有限) → 中文报错,不抛异常');
  r = fitModel('a*exp(-b*x)+c', ['a', 'b', 'c'], xe, ye, { maxIter: 1 });
  assert(r.converged === false && Number.isFinite(r.sse), '迭代耗尽 → converged:false,不抛异常');
  const rBad = fitModel('b+0*a', ['a', 'b'], xl, yl);
  assert(!rBad.error && rBad.converged && Math.abs(rBad.params.b - my) < 1e-9, '不可识别参数(a 梯度为零)不崩溃,b 仍收敛到均值');
}

console.log('[dynamics: classify2x2 平衡点分类]');
{
  // 稳定结点(两负实特征值 -1, -2)
  let r = classify2x2(-2, 0, 0, -1);
  assert(r.classification === '稳定结点', 'diag(-2,-1) → 稳定结点');
  assert(r.eigenvalues[0].re === -2 && r.eigenvalues[1].re === -1, '特征值 -2, -1');
  // 不稳定结点(两正实特征值)
  r = classify2x2(2, 0, 0, 1);
  assert(r.classification === '不稳定结点', 'diag(2,1) → 不稳定结点');
  // 鞍点(P=x, Q=-y 的 Jacobian,特征值 ±1)
  r = classify2x2(1, 0, 0, -1);
  assert(r.classification === '鞍点', 'diag(1,-1) → 鞍点');
  assert(r.eigenvalues[0].re === -1 && r.eigenvalues[1].re === 1, '特征值 -1, 1');
  // 稳定螺旋(P=-y-x, Q=x-y,λ=-1±i)
  r = classify2x2(-1, -1, 1, -1);
  assert(r.classification === '稳定螺旋', '[[-1,-1],[1,-1]] → 稳定螺旋');
  assert(Math.abs(r.eigenvalues[0].re + 1) < 1e-12 && Math.abs(r.eigenvalues[0].im + 1) < 1e-12
    && Math.abs(r.eigenvalues[1].im - 1) < 1e-12, '特征值 -1±i');
  // 不稳定螺旋(Van der Pol μ=1 原点,λ=(1±i√3)/2)
  r = classify2x2(0, 1, -1, 1);
  assert(r.classification === '不稳定螺旋', '[[0,1],[-1,1]] → 不稳定螺旋');
  // 中心(单摆原点,λ=±i 纯虚)
  r = classify2x2(0, 1, -1, 0);
  assert(r.classification.startsWith('中心'), '[[0,1],[-1,0]] → 中心');
  assert(r.eigenvalues.every((e) => Math.abs(e.re) < 1e-12 && Math.abs(Math.abs(e.im) - 1) < 1e-12), '特征值 ±i');
  // 退化(P=x², Q=y 原点,零特征值)
  r = classify2x2(0, 0, 0, 1);
  assert(r.classification.startsWith('退化'), '[[0,0],[0,1]] → 退化');
}

console.log('[classifyExpression: 蛛网图 iter]');
{
  const c1 = classifyExpression('iter(cos(x), 0.5, 50)');
  assert(c1.type === 'cobweb' && c1.lhs === 'cos(x)' && c1.x0 === '0.5' && c1.steps === '50',
    'iter(cos(x), 0.5, 50) → 蛛网图');
  const c2 = classifyExpression('iter(r*x*(1-x), 0.2, 100)', ['r']);
  assert(c2.type === 'cobweb' && c2.lhs === 'r*x*(1-x)', 'iter 引用滑块参数 r → 蛛网图');
  const c3 = classifyExpression('iter(f(x), 0.5, 10)', [], ['f']);
  assert(c3.type === 'cobweb', 'iter 内调用已定义命名函数 f(x) → 蛛网图');
  const c4 = classifyExpression('iter(cos(x), sqrt(2)/2, n)', ['n']);
  assert(c4.type === 'cobweb' && c4.x0 === 'sqrt(2)/2' && c4.steps === 'n',
    '初值精确形式 + 参数迭代次数 → 蛛网图');
  const cd = classifyExpression('iter(cos(x), 0.5, 30){x>0}');
  assert(cd.type === 'cobweb' && cd.domains && cd.domains.length === 1, '蛛网图带定义域后缀');
  assert(!!classifyExpression('iter(cos(x), 0.5)').error, '参数个数不足 → 报错');
  assert(!!classifyExpression('iter(cos(x), 0.5, 10, 2)').error, '参数个数过多 → 报错');
  const e1 = classifyExpression('iter(x+y, 0.5, 10)');
  assert(!!e1.error && e1.error.includes('一元'), '迭代函数含 y → 中文报错');
  assert(!!classifyExpression('iter(2, 0.5, 10)').error, '迭代函数不含 x → 报错');
  assert(!!classifyExpression('iter(cos(x), x, 10)').error, '初值含变量 → 报错');
  assert(!!classifyExpression('iter(cos(x), 0.5, x)').error, '迭代次数含变量 → 报错');
  assert(!!classifyExpression('iter(cos(x), 0.5, 0)').error, 'n=0 → 报错');
  assert(!!classifyExpression('iter(cos(x), 0.5, 2.5)').error, 'n 非整数 → 报错');
  assert(!!classifyExpression('iter(cos(x), 0.5, 1001)').error, 'n>1000 → 报错');
  assert(!!classifyExpression('iter(cos(x), 0.5, )').error, '空的迭代次数 → 报错');
  assert(!!classifyExpression('iter(g(x), 0.5, 10)').error, '未定义函数 → 报错');
}

console.log('[dynamics: cobwebIterate 蛛网折线]');
{
  // f(x)=cos(x), x0=0.5, n=3:顶点 (x0,0)→(x0,f(x0))→(f(x0),f(x0))→… 共 2n+1 个
  const c = Math.cos;
  const pts = cobwebIterate(c, 0.5, 3);
  const expected = [
    [0.5, 0], [0.5, c(0.5)], [c(0.5), c(0.5)],
    [c(0.5), c(c(0.5))], [c(c(0.5)), c(c(0.5))],
    [c(c(0.5)), c(c(c(0.5)))], [c(c(c(0.5))), c(c(c(0.5)))],
  ];
  assert(pts.length === expected.length
    && pts.every((p, i) => Math.abs(p[0] - expected[i][0]) < 1e-12 && Math.abs(p[1] - expected[i][1]) < 1e-12),
  'cos 迭代 3 步 → 7 个顶点且坐标精确');
  // NaN 提前截断:f(0.7) 为 NaN,顶点止于 (0.7, 0.7)
  const ptsNaN = cobwebIterate((v) => (v > 0.6 ? NaN : v + 0.2), 0.5, 10);
  assert(ptsNaN.length === 3 && ptsNaN[2][0] === 0.7 && ptsNaN[2][1] === 0.7, 'NaN → 提前截断');
  // |x| 超 cap 提前截断:第一步 f(0.01)=1e7 正常,第二步 f(1e7)=1e16 > 1e8 → 截断
  const ptsCap = cobwebIterate((v) => v * 1e9, 0.01, 10);
  assert(ptsCap.length === 3 && ptsCap[2][0] === 1e7, '|x|>1e8 → 提前截断');
  // logistic 映射 r=2:x 收敛到稳定不动点 0.5
  const f = (v) => 2 * v * (1 - v);
  let xv = 0.2;
  const seq = [xv];
  for (let i = 0; i < 60; i++) { xv = f(xv); seq.push(xv); }
  assert(Math.abs(seq[1] - 0.32) < 1e-12 && Math.abs(seq[2] - 0.4352) < 1e-12,
    'logistic r=2 前两项 0.32, 0.4352');
  assert(Math.abs(seq[seq.length - 1] - 0.5) < 1e-9, 'logistic r=2 收敛到不动点 0.5');
  // 非法输入 → 空折线
  assert(cobwebIterate(c, NaN, 5).length === 0 && cobwebIterate(c, 0.5, 0).length === 0,
    'x0 非有限或 n<1 → 空折线');
}

console.log('[latexToExpr]');
{
  const cases = [
    ['\\frac{x+1}{x-1}', '((x+1)/(x-1))'],
    ['e^{x}', 'e^(x)'],
    ['\\sqrt{x}+\\sqrt[3]{y}', 'sqrt(x)+(y)^(1/(3))'],
    ['\\sin(\\pi x)', 'sin(pi x)'],
    ['\\log_{2}(x)', 'log(x, 2)'],
    ['x^{2}+y^{2}=9', 'x^(2)+y^(2)=9'],
    ['\\frac{dy}{dx}', '((dy)/(dx))'],
    ['\\{x>0\\}', '{x>0}'],
    ['\\binom{10}{3}', 'combinations(10, 3)'],
    ['\\frac{\\frac{1}{x}}{2}', '((((1)/(x)))/(2))'],
    ['\\ln(x)+\\lg(100)', 'log(x)+log10(100)'],
    ['\\alpha+\\beta', 'alpha+beta'],
    ['r=\\cos(3\\theta)', 'r=cos(3θ)'],
    ['a \\cdot b', 'a * b'],
    ['x \\leq 3', 'x <= 3'],
    ['y \\geq 1', 'y >= 1'],
    ['\\pm 1', '+ 1'],
    ['\\left( \\frac{1}{2} \\right)', '( ((1)/(2)) )'],
    ['x_{1}', 'x1'],
    ['\\arcsin(x)', 'asin(x)'],
    ['\\dfrac{a}{b}', '((a)/(b))'],
    ['\\tfrac{a}{b}', '((a)/(b))'],
    ['\\sqrt{x}', 'sqrt(x)'],
    ['\\frac 1 2', '((1)/(2))'],
  ];
  for (const [src, want] of cases) {
    const r = latexToExpr(src);
    assert(r.ok && r.changed && r.text === want, `LaTeX ${src} → ${want}(得 ${r.text})`);
  }
  // 无反斜杠:原样返回,未改动
  const plain = latexToExpr('sin(x)+1');
  assert(plain.ok && !plain.changed && plain.text === 'sin(x)+1', '无反斜杠输入原样返回');
  // 未支持命令:判定失败并返回原文
  for (const src of ['\\sum_{i=1}^{n} i', '\\infty', 'x \\neq 1', '\\int x dx']) {
    const r = latexToExpr(src);
    assert(!r.ok && !r.changed && r.text === src, `未支持 ${src} → ok:false 且返回原文`);
  }
  // 转换结果可被表达式分类接受
  assert(classifyExpression(latexToExpr('x^{2}+y^{2}=9').text).type === 'implicit2d',
    '转换后 x^(2)+y^(2)=9 → 2D 隐式');
  assert(classifyExpression(latexToExpr('\\frac{x+1}{x-1}').text).type === 'explicit2d',
    '转换后分式 → 2D 显函数');
  assert(classifyExpression(latexToExpr('\\log_{2}(x)').text).type === 'explicit2d',
    '转换后 log(x, 2) → 2D 显函数');
}

console.log('[suggestCompletions / extractPrefix]');
{
  // 前缀过滤 + 排序(短的在前,同长字典序)
  const r1 = suggestCompletions('lo', [['log10', 'log2', 'log']]);
  assert(r1.join(',') === 'log,log2,log10', `lo 排序(得 ${r1})`);
  // 跨来源去重
  const r2 = suggestCompletions('si', [['sin', 'sinh', 'sign'], ['sin', 'sqrt']]);
  assert(r2.join(',') === 'sin,sign,sinh', `si 跨来源去重(得 ${r2})`);
  // 空前缀 / 无匹配 → 空
  assert(suggestCompletions('', [['sin']]).length === 0, '空前缀 → 空');
  assert(suggestCompletions('zz', [['sin']]).length === 0, '无匹配 → 空');
  // 上限截断(默认 12,可自定义)
  const many = Array.from({ length: 30 }, (_, i) => `a${String(i).padStart(2, '0')}`);
  assert(suggestCompletions('a', [many]).length === 12, '默认截断到 12 条');
  assert(suggestCompletions('a', [many], 13).length === 13, '自定义上限 13 条');
  // 内置函数源:精确名排最前
  const rs = suggestCompletions('sin', [MATH_FUNCS]);
  assert(rs[0] === 'sin' && rs.includes('sinh'), 'sin 前缀:sin 在前且含 sinh');
  // 内置 + 分布函数合并来源
  const rn = suggestCompletions('norm', [MATH_FUNCS, DISTRIBUTION_NAMES]);
  assert(rn.join(',') === 'norm,normalcdf,normalpdf', `norm 合并来源(得 ${rn})`);
  // 用户命名函数与滑块参数也可作为来源
  const ru = suggestCompletions('f', [['floor'], ['f1', 'f2']]);
  assert(ru.includes('f1') && ru.includes('f2'), '用户名称来源参与补全');
  // extractPrefix
  assert(extractPrefix('sin(x)+sq') === 'sq', "extractPrefix('sin(x)+sq') → 'sq'");
  assert(extractPrefix('x^2+') === '', '运算符后 → 空前缀');
  assert(extractPrefix('') === '', '空串 → 空前缀');
  assert(extractPrefix('(con') === 'con', '括号后标识符');
  assert(extractPrefix('2*a_b') === 'a_b', '含下划线标识符');
}

console.log('[roi: rectNormalize]');
{
  const id = (x, y) => [x, y]; // 恒等 toPx:数据坐标即像素
  const r1 = rectNormalize({ x: 1, y: 2 }, { x: 4, y: 6 }, id);
  assert(r1 && r1.xMin === 1 && r1.xMax === 4 && r1.yMin === 2 && r1.yMax === 6, '正向拖拽 → 规范化');
  const r2 = rectNormalize({ x: 4, y: 6 }, { x: 1, y: 2 }, id);
  assert(r2 && r2.xMin === 1 && r2.xMax === 4 && r2.yMin === 2 && r2.yMax === 6, '反向拖拽 → 同一矩形');
  const r3 = rectNormalize({ x: 4, y: 2 }, { x: 1, y: 6 }, id);
  assert(r3 && r3.xMin === 1 && r3.xMax === 4 && r3.yMin === 2 && r3.yMax === 6, '对角交叉拖拽 → 同一矩形');
  assert(rectNormalize({ x: 1, y: 2 }, { x: 1, y: 6 }, id) === null, '零宽 → null');
  assert(rectNormalize({ x: 1, y: 2 }, { x: 2.5, y: 6 }, id) === null, 'x 跨度 < 2px → null(退化拒绝)');
  assert(rectNormalize({ x: 1, y: 2 }, { x: 3, y: 3.5 }, id) === null, 'y 跨度 < 2px → null(退化拒绝)');
  const r4 = rectNormalize({ x: 1, y: 2 }, { x: 3, y: 4 }, id);
  assert(r4 && r4.xMax === 3 && r4.yMax === 4, '恰好 2px 跨度 → 有效');
  assert(rectNormalize({ x: 1, y: 2 }, { x: 1.5, y: 2.5 }) !== null, '缺省 toPx:不做像素退化判定');
  assert(rectNormalize({ x: 1, y: 2 }, { x: 1, y: 2.5 }) === null, '缺省 toPx:零宽仍 → null');
}

console.log('[roi: pointsInRect]');
{
  const rect = { xMin: 0, xMax: 2, yMin: 0, yMax: 2 };
  const pts = [[1, 1], [0, 0], [2, 2], [3, 1], [1, 3], [-0.5, 1], [1, -1]];
  const inside = pointsInRect(pts, rect);
  assert(inside.length === 3
    && inside.every((p) => p[0] >= 0 && p[0] <= 2 && p[1] >= 0 && p[1] <= 2),
  `边界含端点,7 点中 3 点在矩形内(得 ${inside.length})`);
  assert(pointsInRect([], rect).length === 0, '空点集 → 空');
}

console.log('[roi: simpsonIntegrate]');
{
  const v1 = simpsonIntegrate((x) => x * x, 0, 1);
  assert(Math.abs(v1 - 1 / 3) < 1e-12, `∫₀¹ x² dx ≈ 1/3(得 ${v1})`);
  const v2 = simpsonIntegrate(Math.sin, 0, Math.PI);
  assert(Math.abs(v2 - 2) < 1e-10, `∫₀^π sin x dx ≈ 2(得 ${v2})`);
  const v3 = simpsonIntegrate((x) => x * x * x, 0, 1, 999); // 奇数 n 自动取偶
  assert(Math.abs(v3 - 0.25) < 1e-12, `∫₀¹ x³ dx ≈ 1/4(奇数 n=999,得 ${v3})`);
  const v4 = simpsonIntegrate((x) => x * x, 1, 0);
  assert(Math.abs(v4 + 1 / 3) < 1e-12, 'a > b → 定向积分反号');
  assert(!Number.isFinite(simpsonIntegrate(() => NaN, 0, 1)), '采样点 NaN → NaN');
}

console.log('[roi: hitHandle]');
{
  const id = (x, y) => [x, y];
  const rect = { xMin: 0, xMax: 20, yMin: 0, yMax: 20 }; // 大于 2×容差,中心不与角冲突
  assert(hitHandle(rect, [0, 20], 6, id) === 'nw', '西北角 (xMin,yMax) → nw');
  assert(hitHandle(rect, [20, 20], 6, id) === 'ne', '东北角 → ne');
  assert(hitHandle(rect, [0, 0], 6, id) === 'sw', '西南角 → sw');
  assert(hitHandle(rect, [20, 0], 6, id) === 'se', '东南角 → se');
  assert(hitHandle(rect, [3, 17], 6, id) === 'nw', '距 nw 角 (3,3) 在 6px 容差内 → nw(角优先于内部)');
  assert(hitHandle(rect, [10, 10], 6, id) === 'inside', '内部 → inside');
  assert(hitHandle(rect, [30, 10], 6, id) === null, '外部 → null');
  assert(hitHandle(null, [10, 10], 6, id) === null, '无矩形 → null');
}

console.log('[digitize: pushPoint/popPoint/pointsToTSV]');
{
  let pts = [];
  pts = pushPoint(pts, [1, 2]);
  pts = pushPoint(pts, [3.5, -4.25]);
  assert(pts.length === 2 && pts[0][0] === 1 && pts[1][1] === -4.25, '逐点追加(数据坐标原样保留)');
  assert(pushPoint(pts, [5, 6], 2) === null, '达到 cap → null(不修改)');
  assert(pushPoint(pts, [NaN, 1]) === null && pushPoint(pts, [1, Infinity]) === null, '非有限坐标 → null');
  const orig = [[1, 2]];
  const grown = pushPoint(orig, [3, 4]);
  assert(orig.length === 1 && grown.length === 2, '不原地修改(返回新数组)');
  assert(popPoint(pts).length === 1 && popPoint(pts)[0][0] === 1, '撤销末点');
  assert(popPoint([]).length === 0, '空表撤销 → 空表');
  let big = [];
  for (let i = 0; i < 500; i++) big = pushPoint(big, [i, i]);
  assert(big.length === 500 && pushPoint(big, [0, 0]) === null, '默认 cap=500,第 501 点拒绝');
  const tsv = pointsToTSV([[1, 2], [0.1, 1 / 3]]);
  assert(tsv.split('\n').length === 2 && tsv.split('\n')[0] === '1\t2', 'TSV 每行 "x\\ty"');
  assert(pointsToTSV([]) === '', '空表导出空串');
  const back = parseCSV(tsv); // 导入数据面板走的就是 parseCSV,这里验证往返
  assert(back.columns.length === 2 && back.rows === 2
    && Math.abs(back.columns[0].values[1] - 0.1) < 1e-12
    && Math.abs(back.columns[1].values[1] - 1 / 3) < 1e-12,
  'TSV 经 parseCSV 往返保数据(12 位有效数字)');
}

console.log('[gifenc: 调色板与像素映射]');
{
  const pal = buildPalette();
  assert(pal.length === 768, '调色板 256 项 × 3 字节');
  assert(pal[180 * 3] === 255 && pal[180 * 3 + 1] === 0 && pal[180 * 3 + 2] === 0,
    '立方体 (5,0,0) → 索引 180 = 纯红');
  assert(pal[0] === 0 && pal[215 * 3] === 255 && pal[215 * 3 + 1] === 255 && pal[215 * 3 + 2] === 255,
    '立方体端点:索引 0 = 黑,索引 215 = 白');
  let mono = true;
  for (let i = 216; i < 255; i++) if (!(pal[i * 3] < pal[(i + 1) * 3])) mono = false;
  assert(mono && pal[216 * 3] === 0 && pal[255 * 3] === 255, '灰度斜坡 40 级严格递增覆盖 0..255');

  const map1 = (r, g, b, a = 255) => rgbaToIndices(new Uint8ClampedArray([r, g, b, a]))[0];
  assert(map1(255, 0, 0) === 180, '纯红像素 → 立方体红 180');
  assert(map1(128, 128, 128) === 236, '灰 128 → 灰坡索引 236(灰级 131,灰度快路径)');
  const blk = map1(0, 0, 0);
  assert(pal[blk * 3] === 0 && pal[blk * 3 + 1] === 0 && pal[blk * 3 + 2] === 0, '纯黑 → 调色板黑色项');
  const transparent = map1(0, 0, 0, 0);
  assert(pal[transparent * 3] === 255 && pal[transparent * 3 + 1] === 255, '全透明像素 → 合成白底');
}

// 测试内嵌一个 GIF 解析器 + LZW 解码器:对编码结果做结构性往返验证(比逐字节金样更稳)
function gifTestParse(u8) {
  let p = 0;
  const u16 = () => { const v = u8[p] | (u8[p + 1] << 8); p += 2; return v; };
  const subBlocks = () => {
    const parts = [];
    let total = 0;
    for (;;) {
      const n = u8[p++];
      if (n === 0) break;
      parts.push(u8.subarray(p, p + n));
      total += n;
      p += n;
    }
    const out = new Uint8Array(total);
    let o = 0;
    for (const part of parts) { out.set(part, o); o += part.length; }
    return out;
  };
  const header = String.fromCharCode(...u8.subarray(0, 6));
  p = 6;
  const width = u16();
  const height = u16();
  const packed = u8[p++];
  p += 2; // 背景色索引 + 像素宽高比
  let gct = null;
  if (packed & 0x80) {
    const n = 3 * (1 << ((packed & 7) + 1));
    gct = u8.subarray(p, p + n);
    p += n;
  }
  const frames = [];
  let loop = false;
  let trailer = false;
  let pendingDelay = null;
  for (;;) {
    const b = u8[p++];
    if (b === 0x3B) { trailer = true; break; }
    if (b === 0x21) { // 扩展块
      const label = u8[p++];
      if (label === 0xFF) {
        const n = u8[p++];
        const app = String.fromCharCode(...u8.subarray(p, p + n));
        p += n;
        const data = subBlocks();
        if (app === 'NETSCAPE2.0' && data[0] === 1) loop = true;
      } else if (label === 0xF9) {
        const n = u8[p++];
        p++; // packed(处置方式/透明标志)
        pendingDelay = u16();
        p += n - 3; // 透明索引
        p++; // 块终止 0
      } else {
        subBlocks();
      }
      continue;
    }
    if (b === 0x2C) { // 图像描述符 + LZW 数据
      p += 4; // left/top
      const w = u16();
      const h = u16();
      const pk = u8[p++];
      if (pk & 0x80) p += 3 * (1 << ((pk & 7) + 1)); // 局部色表
      const minCode = u8[p++];
      const data = subBlocks();
      frames.push({ w, h, minCode, delay: pendingDelay, indices: gifTestLzwDecode(data, minCode) });
      pendingDelay = null;
      continue;
    }
    throw new Error(`未知块 0x${b.toString(16)} @${p - 1}`);
  }
  return { header, width, height, gct, loop, trailer, frames };
}

function gifTestLzwDecode(bytes, minCode) {
  const CLEAR = 1 << minCode;
  const EOI = CLEAR + 1;
  let dict;
  let nextCode;
  let codeSize;
  const reset = () => {
    dict = [];
    for (let i = 0; i < CLEAR; i++) dict[i] = [i];
    nextCode = EOI + 1;
    codeSize = minCode + 1;
  };
  reset();
  let bitPos = 0;
  const readCode = () => {
    let v = 0;
    for (let i = 0; i < codeSize; i++) {
      const b = bytes[bitPos >> 3];
      if (b === undefined) return -1;
      v |= ((b >> (bitPos & 7)) & 1) << i;
      bitPos++;
    }
    return v;
  };
  const out = [];
  let prev = null;
  for (;;) {
    const code = readCode();
    if (code < 0 || code === EOI) break;
    if (code === CLEAR) { reset(); prev = null; continue; }
    let entry;
    if (dict[code]) entry = dict[code];
    else if (code === nextCode && prev) entry = prev.concat(prev[0]); // KwKwK 情形
    else throw new Error(`LZW 非法码字 ${code}`);
    out.push(...entry);
    if (prev) {
      dict[nextCode++] = prev.concat(entry[0]);
      if (nextCode === (1 << codeSize) && codeSize < 12) codeSize++;
    }
    prev = entry;
  }
  return out;
}

console.log('[gifenc: GIF89a 结构与 LZW 往返]');
{
  const frame2x2 = new Uint8ClampedArray([
    255, 0, 0, 255, 0, 255, 0, 255,
    0, 0, 255, 255, 255, 255, 255, 255,
  ]);
  const gif1 = createGIF({ width: 2, height: 2, frames: [frame2x2], delayCs: 5, loop: true });
  const parsed = gifTestParse(gif1);
  assert(parsed.header === 'GIF89a' && parsed.trailer && gif1[gif1.length - 1] === 0x3B,
    '文件头 GIF89a + 结尾 0x3B');
  assert(parsed.width === 2 && parsed.height === 2 && parsed.gct && parsed.gct.length === 768,
    'LSD 尺寸 + 全局色表 256 色');
  assert(parsed.loop === true, 'loop:true → 含 NETSCAPE2.0 循环块');
  assert(parsed.frames.length === 1 && parsed.frames[0].delay === 5 && parsed.frames[0].minCode === 8,
    '单帧:GCE 延迟 5cs,最小编码长度 8');
  const expectIdx = [...rgbaToIndices(frame2x2)];
  assert(JSON.stringify(parsed.frames[0].indices) === JSON.stringify(expectIdx),
    '单帧 LZW 往返:解码索引与编码索引完全一致');
  const pal = buildPalette();
  const close = parsed.frames[0].indices.every((idx, i) => [0, 1, 2]
    .every((c) => Math.abs(pal[idx * 3 + c] - frame2x2[i * 4 + c]) <= 33));
  assert(close, '解码颜色经调色板还原,与原像素每通道误差 ≤33');

  const gif2 = createGIF({
    width: 2, height: 2, frames: [frame2x2, frame2x2.slice().reverse()], delayCs: 12, loop: true,
  });
  const parsed2 = gifTestParse(gif2);
  assert(parsed2.frames.length === 2 && parsed2.frames.every((f) => f.delay === 12),
    '两帧 → 两个图像描述符,延迟各自生效');
  assert(gifTestParse(createGIF({ width: 1, height: 1, frames: [new Uint8ClampedArray(4)], loop: false }))
    .loop === false, 'loop:false → 无 NETSCAPE 块');

  let threw = false;
  try {
    createGIF({ width: 2, height: 2, frames: [frame2x2, new Uint8ClampedArray(8)] });
  } catch (e) { threw = true; }
  assert(threw, '帧尺寸不一致 → 抛错(恒定帧尺寸防护)');

  // 随机索引直接过 LZW:字典必然涨满 4096,覆盖 10/11/12 位码与清除重建路径
  let seed = 12345;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x80000000;
  const big = new Uint8Array(64 * 80);
  for (let i = 0; i < big.length; i++) big[i] = Math.floor(rnd() * 256);
  const back = gifTestLzwDecode(lzwEncode(big), 8);
  assert(back.length === big.length && back.every((v, i) => v === big[i]),
    '随机 5120 索引 LZW 往返一致(含字典满清除路径)');
}

// ---------- PDF 矢量导出(pdfexp) ----------
console.log('[pdfexp]');
{
  const eq = (a, b) => a && b && a.every((v, i) => Math.abs(v - b[i]) < 1e-9);
  assert(eq(parseColor('#ffffff'), [1, 1, 1]), 'parseColor:#ffffff → [1,1,1]');
  assert(eq(parseColor('#4fc3f7'), [79 / 255, 195 / 255, 247 / 255]), 'parseColor:#4fc3f7 → 对应 RGB');
  assert(eq(parseColor('#0f0'), [0, 1, 0]), 'parseColor:#0f0 三位缩写');
  assert(eq(parseColor('hsl(0, 100%, 50%)'), [1, 0, 0]), 'parseColor:hsl(0,100%,50%) → 纯红');
  assert(eq(parseColor('hsl(240, 80%, 55%)'), [0.19, 0.19, 0.91]), 'parseColor:hsl(240,80%,55%) → 蓝');
  assert(parseColor('red') === null && parseColor(null) === null, 'parseColor:无法识别 → null');

  const latin1 = (u8) => Buffer.from(u8).toString('latin1');
  // xref 偏移校验:每个 n 条目指向 "N 0 obj"
  const checkXref = (s, count, label) => {
    const sx = Number(s.match(/startxref\n(\d+)/)[1]);
    const offs = [...s.slice(sx).matchAll(/^(\d{10}) 00000 n\r$/gm)].map((m) => Number(m[1]));
    assert(offs.length === count, `${label}:xref 条目数 = ${count}`);
    assert(offs.every((o, i) => s.slice(o, o + 12).startsWith(`${i + 1} 0 obj`)),
      `${label}:xref 偏移均指向 "N 0 obj"`);
  };
  // 提取并解压内容流(Node 有 CompressionStream,必走 FlateDecode)
  const contentOf = (s) => {
    const stStart = s.indexOf('stream\n') + 7;
    const stEnd = s.indexOf('\nendstream');
    return inflateSync(Buffer.from(s.slice(stStart, stEnd), 'latin1')).toString('latin1');
  };

  // 3 项显示列表往返:rect(填充)+ path(描边/圆头)+ text(转义)
  const items = [
    { kind: 'rect', x: 0, y: 0, w: 400, h: 300, fill: [0.1, 0.1, 0.12] },
    { kind: 'path', d: [{ cmd: 'M', x: 10, y: 30 }, { cmd: 'L', x: 50, y: 70 }], stroke: [1, 0, 0], width: 2, cap: 'round' },
    { kind: 'text', x: 20, y: 40, size: 11, text: 'a(b)c\\中文', color: [0, 0, 1] },
  ];
  const pdf = await buildPDF({ width: 400, height: 300, items });
  const s = latin1(pdf);
  assert(s.startsWith('%PDF-1.4\n'), '文件头 %PDF-1.4');
  assert(s.endsWith('%%EOF\n'), '%%EOF 结尾');
  assert(s.includes('/MediaBox [0 0 400 300]'), 'MediaBox 页面尺寸');
  assert(s.includes('/Count 1'), 'Pages /Count 1');
  assert((s.match(/\/Type \/Page \/Parent/g) || []).length === 1, '单页(/Type /Page 恰好 1 个)');
  assert(s.includes('/Filter /FlateDecode'), '内容流经 FlateDecode 压缩');
  checkXref(s, 5, '无透明度 5 对象');
  const c = contentOf(s);
  assert(c.includes('0.1 0.1 0.12 rg') && c.includes('0 0 400 300 re f'),
    'rect:填充色 rg + y 翻转后的 re f');
  assert(c.includes('1 0 0 RG') && c.includes('2 w') && c.includes('1 J'),
    'path:描边色 RG + 线宽 w + 圆头线帽 J');
  assert(c.includes('10 270 m') && c.includes('50 230 l'),
    'path:m/l 指令且 y 翻转(300-30=270、300-70=230)');
  assert(c.includes('BT /F1 11 Tf 20 260 Td (a\\(b\\)c\\\\??) Tj ET'),
    'text:括号/反斜杠转义,非 Latin-1(中文)→ ?,y 翻转');

  // alpha(ExtGState)+ 虚线/复位
  const pdf2 = await buildPDF({
    width: 100, height: 100,
    items: [
      { kind: 'rect', x: 10, y: 10, w: 20, h: 20, fill: [0, 1, 0], alpha: 0.5 },
      { kind: 'path', d: [{ cmd: 'M', x: 0, y: 0 }, { cmd: 'L', x: 10, y: 10 }], stroke: [0, 0, 0], width: 1, dash: [7, 5] },
      { kind: 'path', d: [{ cmd: 'M', x: 1, y: 1 }, { cmd: 'L', x: 2, y: 2 }], stroke: [0, 0, 0], width: 1 },
    ],
  });
  const s2 = latin1(pdf2);
  assert(s2.includes('/ExtGState << /GS1 6 0 R /GS2 7 0 R >>'), '含 alpha → ExtGState 资源字典');
  assert(s2.includes('<< /Type /ExtGState /ca 0.5 /CA 0.5 >>'), 'ExtGState 对象 ca/CA 0.5');
  checkXref(s2, 7, '含 2 个 ExtGState 共 7 对象');
  const c2 = contentOf(s2);
  assert(c2.includes('/GS1 gs') && c2.includes('/GS2 gs'), '内容流引用 GS1(半透明)与 GS2(复位不透明)');
  assert(c2.includes('[7 5] 0 d') && c2.includes('[] 0 d'), '虚线设定与复位');
}

// ---------- 自包含 HTML 导出(exporthtml) ----------
console.log('[exporthtml]');
{
  const html = buildStandaloneHTML({
    title: '测试<title>',
    svg2d: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="80"><rect width="100" height="80"/></svg>',
    png3dDataURL: null,
    functions: [
      { expr: 'x<3', tex: 'y = x<3', type: 'inequality2d', visible: true },
      { expr: 'sin(x)', tex: 'y = \\sin\\left(x\\right)', type: 'explicit2d', visible: false },
    ],
    params: [{ name: 'a<b', value: 1.5 }],
    stateJSON: '{"expr":"x</script><script>alert(1)</script>"}',
    date: '2026-07-26 10:00',
  });
  assert(html.startsWith('<!DOCTYPE html>'), 'DOCTYPE 开头');
  assert(html.includes('<svg xmlns='), '内联 2D SVG');
  assert(!html.includes('<img'), '无 3D PNG 时不出现 img');
  assert(html.includes('x&lt;3'), '表达式 HTML 转义(x<3 → x&lt;3)');
  assert(html.includes('a&lt;b'), '参数名 HTML 转义(a<b → a&lt;b)');
  assert(html.includes('测试&lt;title&gt;'), '标题 HTML 转义');
  assert(html.includes('katex@0.16'), 'KaTeX CDN 引用(css/js)');
  assert(html.includes('data-tex="y = x&lt;3"'), '预渲染 TeX 经 data-tex 属性传入(属性转义)');
  assert(html.includes('y = \\sin\\left(x\\right)'), 'TeX 反斜杠原样保留');
  assert(html.includes('不等式'), '类型徽章为中文名');
  assert(html.includes('is-hidden'), '隐藏函数带 is-hidden 标记');
  assert(html.includes('&lt;/script&gt;'), '状态 JSON 中 </script> 已转义保留');
  // script 闭合标签计数:仅 CDN 引用 + 内联渲染脚本 2 个,状态 JSON 未注入新脚本
  const closeTags = (html.match(/<\/script>/gi) || []).length;
  assert(closeTags === 2, `</script> 恰好 2 个(实际 ${closeTags}),无脚本逃逸`);
  assert(html.includes('Ctrl+O'), '含状态恢复说明(加载按钮 Ctrl+O)');

  // 3D 分支:无 SVG 时内嵌 PNG dataURL
  const html3d = buildStandaloneHTML({
    title: 't', svg2d: null, png3dDataURL: 'data:image/png;base64,AAAA',
    functions: [], params: [], stateJSON: '{}', date: 'd',
  });
  assert(html3d.includes('<img src="data:image/png;base64,AAAA"'), '无 SVG 时以 <img> 内嵌 3D PNG');
  assert(!html3d.includes('<svg'), '3D 分支不含 SVG');
  assert(!html3d.includes('<table>'), '无函数/参数时不生成空表格');
  const close3d = (html3d.match(/<\/script>/gi) || []).length;
  assert(close3d === 2, '3D 分支 </script> 同样恰好 2 个');

  // 全无图像:不生成 figure 区
  const htmlNone = buildStandaloneHTML({
    title: 't', svg2d: null, png3dDataURL: null, functions: [], params: [], stateJSON: '{}', date: 'd',
  });
  assert(!htmlNone.includes('class="figure"'), '无图像时不生成 figure 区');
}

// ---------- 命令搜索过滤(commands) ----------
console.log('[filterCommands]');
{
  const mk = (title, keywords = '', category = '工具') => ({ id: title, title, keywords, category, run() {} });
  const cmds = [
    mk('撤销', 'undo ctrl+z', '编辑'),
    mk('重做', 'redo ctrl+y', '编辑'),
    mk('导出 PNG', 'export png', '导出'),
    mk('导出 SVG', 'export svg', '导出'),
    mk('切线', 'tangent qiexian 法线'),
    mk('积分', 'integral jifen'),
    mk('区域选择', 'roi region 框选'),
  ];
  // 空查询:保持注册顺序
  assert(filterCommands(cmds, '').map((c) => c.title).join('|') === cmds.map((c) => c.title).join('|'),
    '空查询保持注册顺序');
  assert(filterCommands(cmds, '   ').length === cmds.length, '纯空白查询视同空查询');
  // 排名:标题前缀 > 标题包含 > 关键词包含
  const ranked = filterCommands([mk('zzz', 'abc'), mk('xabc'), mk('abc')], 'abc').map((c) => c.title);
  assert(ranked.join('|') === 'abc|xabc|zzz', '排名:前缀 > 标题包含 > 关键词包含');
  // 同排名:短标题在前
  const byLen = filterCommands([mk('abc'), mk('ab')], 'a').map((c) => c.title);
  assert(byLen.join('|') === 'ab|abc', '同排名短标题在前');
  // 同排名同长度:保持注册顺序
  const stable = filterCommands([mk('ab2'), mk('ab1')], 'ab').map((c) => c.title);
  assert(stable.join('|') === 'ab2|ab1', '同排名同长度保持注册顺序');
  // 大小写不敏感(标题与关键词)
  assert(filterCommands(cmds, 'PNG')[0].title === '导出 PNG', '标题匹配大小写不敏感');
  assert(filterCommands(cmds, 'UNDO')[0].title === '撤销', '关键词匹配大小写不敏感');
  // 关键词命中排在标题命中之后
  const kwAfter = filterCommands(cmds, 'png').map((c) => c.title);
  assert(kwAfter.length === 1 && kwAfter[0] === '导出 PNG', '仅关键词命中也可搜到');
  // 无匹配 → 空数组
  assert(filterCommands(cmds, '不存在的命令xyz').length === 0, '无匹配返回空数组');
  // 截断:默认 15,可自定义 limit
  const many = Array.from({ length: 20 }, (_, i) => mk(`cmd${String(i).padStart(2, '0')}`));
  assert(filterCommands(many, '').length === 15, '空查询截断到 15 条');
  assert(filterCommands(many, 'cmd').length === 15, '匹配结果截断到 15 条');
  assert(filterCommands(many, 'cmd', 5).length === 5, '自定义 limit 生效');
  assert(filterCommands(many, 'cmd')[0].title === 'cmd00', '截断后仍按排名取前 N 条');
}

console.log('[helpdoc: 结构]');
{
  const ids = new Set();
  let dup = false;
  let incomplete = false;
  let badCat = false;
  for (const s of HELP_SECTIONS) {
    if (ids.has(s.id)) dup = true;
    ids.add(s.id);
    if (!s.id || !s.title || !s.category || typeof s.keywords !== 'string' || !s.html) incomplete = true;
    if (!HELP_CATEGORIES.includes(s.category)) badCat = true;
  }
  assert(!dup, '条目 id 唯一');
  assert(!incomplete, '每条均有非空 id/title/category/html 与字符串 keywords');
  assert(!badCat, '每条 category 均在 HELP_CATEGORIES 内');
  assert(HELP_SECTIONS.length >= 25 && HELP_SECTIONS.length <= 40,
    `条目总数 ${HELP_SECTIONS.length} 在 25–40 之间`);
  for (const c of HELP_CATEGORIES) {
    assert(HELP_SECTIONS.some((s) => s.category === c), `分类「${c}」至少有一条`);
  }
  // html 为带标签的富文本且不含脚本
  assert(HELP_SECTIONS.every((s) => /<[a-z]+[ >]/.test(s.html)), 'html 均含标签');
  assert(!HELP_SECTIONS.some((s) => /<script/i.test(s.html)), 'html 不含 script');
}

console.log('[filterHelp]');
{
  // 空查询:保持原序返回全部
  assert(filterHelp(HELP_SECTIONS, '').length === HELP_SECTIONS.length, '空查询返回全部');
  assert(filterHelp(HELP_SECTIONS, '   ').length === HELP_SECTIONS.length, '纯空白查询视同空查询');
  assert(filterHelp(HELP_SECTIONS, '').map((s) => s.id).join('|') === HELP_SECTIONS.map((s) => s.id).join('|'),
    '空查询保持原顺序');
  // 标题前缀命中(rank 0)排在标题包含(rank 1)之前
  const pre = filterHelp(HELP_SECTIONS, '导出');
  assert(pre.length > 1 && pre[0].id === 'export-image', '标题前缀命中排最前(导出)');
  assert(pre[1].title.includes('导出'), '次条仍为标题命中');
  // 标题包含命中
  const tan = filterHelp(HELP_SECTIONS, '切线');
  assert(tan.length > 0 && tan[0].title.includes('切线'), '标题包含命中(切线)');
  // 关键词命中(大小写不敏感)
  assert(filterHelp(HELP_SECTIONS, 'TAYLOR').some((s) => s.id === 'tool-calc'), '关键词命中大小写不敏感');
  assert(filterHelp(HELP_SECTIONS, 'lm').some((s) => s.id === 'data-fit'), '关键词命中(lm → 非线性拟合)');
  // 正文命中(关键词中不存在的词)
  assert(filterHelp(HELP_SECTIONS, 'simpson').some((s) => s.id === 'tool-intersect-roi'), '正文命中(Simpson)');
  assert(filterHelp(HELP_SECTIONS, 'sturges').some((s) => s.id === 'data-fit'), '正文命中(Sturges)');
  // 排名一致性:标题命中排在纯正文命中之前
  const ranked = filterHelp(HELP_SECTIONS, '泰勒');
  assert(ranked[0].title.includes('泰勒'), '「泰勒」标题命中在前');
  // 无匹配 → 空数组
  assert(filterHelp(HELP_SECTIONS, 'zzz不存在zzz').length === 0, '无匹配返回空数组');
  // 在子集上过滤(模态框按分类过滤后搜索)
  const sub = HELP_SECTIONS.filter((s) => s.category === '常见问题');
  assert(filterHelp(sub, 'python').length === 1 && filterHelp(sub, 'python')[0].id === 'faq-cas',
    '子集内过滤(常见问题 + python)');
  // limit 生效
  assert(filterHelp(HELP_SECTIONS, '', 5).length === 5, 'limit 截断生效');
}

// ---------- 图标编码(scripts/make-icon:PNG/ICO 结构) ----------
console.log('[make-icon: PNG/ICO 结构]');
{
  const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const rgba = drawIcon(256);
  assert(rgba.length === 256 * 256 * 4, '绘制缓冲为 256×256×4');
  // 圆角外应透明,中心应不透明
  assert(rgba[3] === 0, '左上角(圆角外)透明');
  assert(rgba[(128 * 256 + 128) * 4 + 3] === 255, '中心像素不透明');
  const png = encodePNG(256, 256, rgba);
  assert(PNG_SIG.every((b, i) => png[i] === b), 'PNG 签名正确');
  assert(png.toString('ascii', 12, 16) === 'IHDR', '首块为 IHDR');
  assert(png.readUInt32BE(16) === 256 && png.readUInt32BE(20) === 256, 'IHDR 宽高为 256');
  assert(png[24] === 8 && png[25] === 6, 'IHDR 位深 8 / 颜色类型 6(RGBA)');
  const ico = wrapICO(png);
  assert(ico.readUInt16LE(0) === 0 && ico.readUInt16LE(2) === 1 && ico.readUInt16LE(4) === 1,
    'ICO 头:reserved=0, type=1, count=1');
  assert(ico[6] === 0 && ico[7] === 0, 'ICO 条目宽高字节为 0(=256)');
  assert(ico[8] === 0 && ico[9] === 0, 'ICO 调色板/保留字节为 0');
  assert(ico.readUInt16LE(10) === 1 && ico.readUInt16LE(12) === 32, 'ICO planes=1, bitcount=32');
  assert(ico.readUInt32LE(14) === png.length, 'ICO 记录的字节数等于 PNG 长度');
  assert(ico.readUInt32LE(18) === 22, 'ICO 图像数据偏移为 22');
  assert(PNG_SIG.every((b, i) => ico[22 + i] === b), 'ICO 载荷偏移处为 PNG 签名');
  // 尺寸不符时编码器拒绝
  let threw = false;
  try { encodePNG(4, 4, Buffer.alloc(3)); } catch { threw = true; }
  assert(threw, 'RGBA 长度与尺寸不符时抛错');
}

// ---------- 输入预处理与"未识别的符号"建议(js/expr:preprocessInput) ----------
console.log('[preprocessInput / 未识别符号建议]');
{
  // ** → ^
  const p1 = preprocessInput('x**2');
  assert(p1.text === 'x^2' && p1.fixes.length === 1 && p1.fixes[0].includes('**'), 'x**2 → x^2 并说明');
  // ln( → log((不误伤)
  const p2 = preprocessInput('ln(x)');
  assert(p2.text === 'log(x)' && p2.fixes.some((f) => f.includes('ln')), 'ln(x) → log(x)');
  assert(preprocessInput('ln(x*2)').text === 'log(x*2)', 'ln(x*2) → log(x*2)');
  assert(preprocessInput('2ln(x)').text === '2log(x)', '2ln(x) → 2log(x)(隐式乘法保留)');
  assert(preprocessInput('ln').text === 'ln' && preprocessInput('ln').fixes.length === 0, 'ln 后无括号不转换');
  assert(preprocessInput('aln(x)').text === 'aln(x)', '标识符内的 ln(aln)不转换');
  assert(preprocessInput('log(x)').text === 'log(x)' && preprocessInput('log(x)').fixes.length === 0, 'log 本身不动');
  // arcsin/arccos/arctan → asin/acos/atan
  assert(preprocessInput('arcsin(x)').text === 'asin(x)', 'arcsin(x) → asin(x)');
  assert(preprocessInput('arccos(x)').text === 'acos(x)', 'arccos(x) → acos(x)');
  assert(preprocessInput('arctan(x)').text === 'atan(x)', 'arctan(x) → atan(x)');
  // 全角符号 → 半角
  const p3 = preprocessInput('sin（x）');
  assert(p3.text === 'sin(x)' && p3.fixes.some((f) => f.includes('全角')), '全角括号 → 半角');
  assert(preprocessInput('（1，2）').text === '(1,2)', '全角逗号 → 半角');
  assert(preprocessInput('1。5').text === '1.5', '全角句号 → 半角');
  assert(preprocessInput('x：1').text === 'x:1', '全角冒号 → 半角');
  // × ÷ → * /
  assert(preprocessInput('x×y').text === 'x*y', '× → *');
  assert(preprocessInput('x÷y').text === 'x/y', '÷ → /');
  // 上标 → ^
  assert(preprocessInput('x²').text === 'x^2', 'x² → x^2');
  assert(preprocessInput('x³+2¹').text === 'x^3+2^1', '³¹ → ^3^1');
  // π → pi
  const p4 = preprocessInput('π*x');
  assert(p4.text === 'pi*x' && p4.fixes.some((f) => f.includes('π')), 'π → pi');
  // √ → sqrt
  assert(preprocessInput('√x').text === 'sqrt(x)', '√x → sqrt(x)');
  assert(preprocessInput('√2').text === 'sqrt(2)', '√2 → sqrt(2)');
  assert(preprocessInput('√(x+1)').text === 'sqrt(x+1)', '√(x+1) → sqrt(x+1)');
  assert(preprocessInput('√ x').text === 'sqrt(x)', '√ 后空格仍补括号');
  // 组合转换:一次给出多条说明
  const p5 = preprocessInput('ln(x)**2');
  assert(p5.text === 'log(x)^2' && p5.fixes.length === 2, 'ln+** 组合转换,fixes 两条');
  // 合法输入原样通过,fixes 为空
  for (const ok of ['sin(x)', 'x^2', 'log(x,10)', 'normalpdf(x,0,1)', 'pw(x>0,1,0)',
    'cos(t), sin(t)', 'r=cos(3*θ)', 'x*y+sin(y)', 'contour(x^2+y^2)', 'f(x)=x^2']) {
    const r = preprocessInput(ok);
    assert(r.text === ok && r.fixes.length === 0, `合法输入原样通过:${ok}`);
  }
  // 预处理后可直接分类
  assert(classifyExpression(preprocessInput('x**2').text).type === 'explicit2d', 'x**2 预处理后 → 2D 显函数');
  assert(classifyExpression(preprocessInput('π').text).type === 'explicit2d', 'π 预处理后 → 常数曲线');
  assert(classifyExpression(preprocessInput('√x').text).type === 'explicit2d', '√x 预处理后 → 2D 显函数');
  assert(classifyExpression(preprocessInput('ln(x)').text).type === 'explicit2d', 'ln(x) 预处理后 → 2D 显函数');
  // 未识别符号:可拼接 → 提示补 *
  const e1 = classifyExpression('xy').error;
  assert(!!e1 && e1.includes('未识别的符号:xy') && e1.includes('x*y'), 'xy → 提示 x*y');
  assert(classifyExpression('xpi').error.includes('x*pi'), 'xpi → 提示 x*pi');
  assert(classifyExpression('thetax=1').error.includes('theta*x'), 'thetax → 提示 theta*x');
  assert(classifyExpression('xy=1').error.includes('x*y'), '隐式 xy=1 → 提示 x*y');
  assert(classifyExpression('y>xy').error.includes('x*y'), '不等式 y>xy → 提示 x*y');
  assert(classifyExpression('contour(xy)').error.includes('x*y'), 'contour(xy) → 提示 x*y');
  assert(classifyExpression('x^2 {xy>0}').error.includes('x*y'), '定义域 {xy>0} → 提示 x*y');
  // 未识别符号:单字母/短符号 → 引导「参数与动画」
  const e2 = classifyExpression('a').error;
  assert(!!e2 && e2.includes('未识别的符号:a') && e2.includes('参数与动画'), 'a → 引导参数与动画');
  assert(classifyExpression('sin(a*x)').error.includes('参数与动画'), 'sin(a*x) → 引导参数与动画');
  assert(classifyExpression('x^2 {a>0}').error.includes('参数与动画'), '定义域 {a>0} → 引导参数与动画');
  assert(classifyExpression('contour(x*y+foo)').error.includes('参数与动画'), 'foo → 引导参数与动画');
}

console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项失败`);
process.exit(failures === 0 ? 0 : 1);
