// 非线性最小二乘拟合:Levenberg-Marquardt(纯逻辑,不依赖 DOM,可在 Node 中测试)
// 模型为 mathjs 语法:x 为自变量,其余自由符号为拟合参数(数值雅可比,参数 ≤ 8)

import { freeVariables, validateFunctionNames } from './expr.js';

// 懒加载 mathjs(浏览器中为全局 math;Node 测试中通过 setMath 注入)
let mathRef = null;
export function setMath(m) { mathRef = m; }
function getMath() {
  if (mathRef) return mathRef;
  if (typeof globalThis !== 'undefined' && globalThis.math) return globalThis.math;
  throw new Error('mathjs 未加载');
}

const MAX_PARAMS = 8;
const DEFAULT_MAX_ITER = 200;
const TOL_SSE = 1e-12; // 相对 SSE 改善收敛阈值
const TOL_DELTA = 1e-12; // 参数步长收敛阈值(相对)

/**
 * 从模型表达式提取拟合参数名:自由符号中排除 x、常量(pi/e 等)、mathjs 内置名与滑块参数。
 * fixedNames 为按当前值固定、不参与拟合的滑块参数;definedFuncs 为用户已定义的命名函数。
 * 返回 { params } 或 { error }(中文)。
 */
export function extractFitParams(modelExpr, fixedNames = [], definedFuncs = []) {
  const math = getMath();
  let parsed;
  try {
    parsed = math.parse(modelExpr);
  } catch (e) {
    return { error: `模型无法解析:${e.message}` };
  }
  const fnErr = validateFunctionNames([parsed], definedFuncs);
  if (fnErr) return { error: fnErr };
  const params = [...freeVariables(parsed, fixedNames)]
    .filter((s) => s !== 'x' && typeof math[s] === 'undefined');
  if (params.length === 0) {
    return { error: '模型中没有可拟合的参数(除 x、常量、内置函数与滑块参数外至少需 1 个未知符号,如 a*x+b)' };
  }
  if (params.length > MAX_PARAMS) {
    return { error: `拟合参数最多 ${MAX_PARAMS} 个,当前 ${params.length} 个:${params.join(', ')}` };
  }
  return { params };
}

// 高斯消元(部分主元)解 Ax=b;A、b 不被修改;奇异时返回 null
function solveLinear(A, b) {
  const n = A.length;
  const M = A.map((row, i) => [...row, b[i]]);
  let scale = 0;
  for (const row of M) for (let j = 0; j < n; j++) scale = Math.max(scale, Math.abs(row[j]));
  const tol = scale * 1e-14;
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let i = col + 1; i < n; i++) {
      if (Math.abs(M[i][col]) > Math.abs(M[piv][col])) piv = i;
    }
    if (Math.abs(M[piv][col]) <= tol) return null;
    [M[col], M[piv]] = [M[piv], M[col]];
    for (let i = col + 1; i < n; i++) {
      const f = M[i][col] / M[col][col];
      for (let j = col; j <= n; j++) M[i][j] -= f * M[col][j];
    }
  }
  const x = new Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let s = M[i][n];
    for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j];
    x[i] = s / M[i][i];
  }
  return x;
}

// 高斯-约当求逆;奇异时返回 null
function invertMatrix(A) {
  const n = A.length;
  const inv = [];
  for (let c = 0; c < n; c++) {
    const e = new Array(n).fill(0);
    e[c] = 1;
    const col = solveLinear(A, e);
    if (!col) return null;
    inv.push(col);
  }
  // inv[c][i] 为第 c 列 → 转置成行优先
  return A.map((_, i) => inv.map((col) => col[i]));
}

// 单次 LM 运行:从 p0 出发;返回 { params(数组), sse, converged, iterations }
function lmRun(evalAt, xs, ys, p0, maxIter) {
  const p = p0.length;
  const n = xs.length;
  const residuals = (pv) => {
    const r = new Array(n);
    for (let i = 0; i < n; i++) r[i] = evalAt(xs[i], pv) - ys[i];
    return r;
  };
  const sseOf = (r) => {
    let s = 0;
    for (const v of r) {
      if (!Number.isFinite(v)) return Infinity; // 非有限残差 → 失败步
      s += v * v;
    }
    return s;
  };
  // 中心差分数值雅可比;任一元素非有限 → null(该点不可步进)
  const jacobian = (pv) => {
    const J = [];
    for (let i = 0; i < n; i++) J.push(new Array(p));
    for (let j = 0; j < p; j++) {
      const h = 1e-7 * (Math.abs(pv[j]) + 1);
      const up = pv.slice(); up[j] += h;
      const dn = pv.slice(); dn[j] -= h;
      for (let i = 0; i < n; i++) {
        const d = (evalAt(xs[i], up) - evalAt(xs[i], dn)) / (2 * h);
        if (!Number.isFinite(d)) return null;
        J[i][j] = d;
      }
    }
    return J;
  };

  let pv = p0.slice();
  let r = residuals(pv);
  let sse = sseOf(r);
  if (!Number.isFinite(sse)) return { params: pv, sse: Infinity, converged: false, iterations: 0 };

  let lambda = 1e-3;
  let converged = false;
  let iter = 0;
  while (iter < maxIter && !converged) {
    const J = jacobian(pv);
    if (!J) break;
    // 正规方程 A δ = -g:A = JᵀJ,g = Jᵀr
    const A = Array.from({ length: p }, () => new Array(p).fill(0));
    const g = new Array(p).fill(0);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < p; j++) {
        g[j] += J[i][j] * r[i];
        for (let k = j; k < p; k++) A[j][k] += J[i][j] * J[i][k];
      }
    }
    for (let j = 0; j < p; j++) for (let k = 0; k < j; k++) A[j][k] = A[k][j];

    let stepped = false;
    while (!stepped && !converged) {
      if (lambda > 1e12) break; // 阻尼爆炸:停滞,放弃本次运行
      // Marquardt 阻尼:A + λ·diag(A)(对角为零的参数用 λ·1 保持不动)
      const Al = A.map((row, i) => row.slice());
      for (let i = 0; i < p; i++) Al[i][i] += lambda * (A[i][i] > 0 ? A[i][i] : 1);
      const delta = solveLinear(Al, g.map((v) => -v));
      if (!delta) { lambda *= 10; continue; }
      const pNew = pv.map((v, j) => v + delta[j]);
      const rNew = residuals(pNew);
      const sseNew = sseOf(rNew);
      if (Number.isFinite(sseNew) && sseNew < sse) {
        const relImprove = (sse - sseNew) / Math.max(Math.abs(sse), 1e-300);
        let maxRelDelta = 0;
        for (let j = 0; j < p; j++) {
          maxRelDelta = Math.max(maxRelDelta, Math.abs(delta[j]) / (1 + Math.abs(pv[j])));
        }
        pv = pNew; r = rNew; sse = sseNew;
        lambda = Math.max(lambda * 0.1, 1e-15);
        stepped = true;
        if (relImprove < TOL_SSE || maxRelDelta < TOL_DELTA) converged = true;
      } else {
        lambda *= 10;
      }
    }
    if (!stepped) {
      // 有过进展后阻尼爆炸:已达数值精度内的极小点,视为收敛
      if (iter > 0) converged = true;
      break;
    }
    iter++;
  }
  return { params: pv, sse, converged, iterations: iter };
}

/**
 * Levenberg-Marquardt 拟合 modelExpr(mathjs 语法,含 x 与 paramNames 中的参数)。
 * options:{ maxIter, scope(额外求值作用域,如滑块参数当前值与命名函数) }
 * 成功返回 { params, sse, r2, rmse, converged, iterations, paramStdErr? };失败返回 { error }(中文)。
 */
export function fitModel(modelExpr, paramNames, xs, ys, options = {}) {
  const p = paramNames.length;
  const n = xs.length;
  if (p === 0) return { error: '没有可拟合的参数' };
  if (p > MAX_PARAMS) return { error: `拟合参数最多 ${MAX_PARAMS} 个,当前 ${p} 个` };
  if (n !== ys.length) return { error: 'x 与 y 数据个数不一致' };
  if (n < p) {
    return { error: `数据点不足:模型含 ${p} 个参数,至少需要 ${p} 个点(当前 ${n} 个)` };
  }
  const math = getMath();
  let compiled;
  try {
    compiled = math.compile(modelExpr);
  } catch (e) {
    return { error: `模型无法解析:${e.message}` };
  }
  const base = options.scope || {};
  const evalAt = (x, pv) => {
    const s = { ...base, x };
    for (let j = 0; j < p; j++) s[paramNames[j]] = pv[j];
    let v;
    try {
      v = compiled.evaluate(s);
    } catch {
      return NaN;
    }
    if (typeof v === 'number') return v;
    if (v && typeof v === 'object' && 're' in v && Math.abs(v.im) < 1e-10) return v.re;
    return NaN;
  };

  const maxIter = options.maxIter || DEFAULT_MAX_ITER;
  // 初值全 1;失败时按确定性变体重试(逐参数扫 -1、0.1、10),取 SSE 最优
  let best = lmRun(evalAt, xs, ys, new Array(p).fill(1), maxIter);
  if (!best.converged) {
    for (let j = 0; j < p; j++) {
      for (const v of [-1, 0.1, 10]) {
        const p0 = new Array(p).fill(1);
        p0[j] = v;
        const r = lmRun(evalAt, xs, ys, p0, maxIter);
        if (Number.isFinite(r.sse) && r.sse < best.sse) best = r;
      }
    }
  }
  if (!Number.isFinite(best.sse)) {
    return { error: '模型在数据点上求值结果非有限(溢出或复数),无法拟合,请检查模型' };
  }

  const params = {};
  paramNames.forEach((name, j) => { params[name] = best.params[j]; });
  const meanY = ys.reduce((s, v) => s + v, 0) / n;
  const sst = ys.reduce((s, v) => s + (v - meanY) ** 2, 0);
  const result = {
    params,
    sse: best.sse,
    r2: sst > 0 ? 1 - best.sse / sst : (best.sse === 0 ? 1 : NaN),
    rmse: Math.sqrt(best.sse / n),
    converged: best.converged,
    iterations: best.iterations,
  };
  // 参数标准误:diag((JᵀJ)⁻¹) × SSE/(n−p);n==p 或矩阵奇异时略去
  if (n > p) {
    const pv = best.params;
    const J = [];
    let ok = true;
    for (let i = 0; i < n && ok; i++) J.push(new Array(p));
    for (let j = 0; j < p && ok; j++) {
      const h = 1e-7 * (Math.abs(pv[j]) + 1);
      const up = pv.slice(); up[j] += h;
      const dn = pv.slice(); dn[j] -= h;
      for (let i = 0; i < n; i++) {
        const d = (evalAt(xs[i], up) - evalAt(xs[i], dn)) / (2 * h);
        if (!Number.isFinite(d)) { ok = false; break; }
        J[i][j] = d;
      }
    }
    if (ok) {
      const A = Array.from({ length: p }, () => new Array(p).fill(0));
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < p; j++) for (let k = j; k < p; k++) A[j][k] += J[i][j] * J[i][k];
      }
      for (let j = 0; j < p; j++) for (let k = 0; k < j; k++) A[j][k] = A[k][j];
      const inv = invertMatrix(A);
      if (inv) {
        const s2 = best.sse / (n - p);
        const paramStdErr = {};
        paramNames.forEach((name, j) => {
          paramStdErr[name] = Math.sqrt(Math.max(inv[j][j], 0) * s2);
        });
        result.paramStdErr = paramStdErr;
      }
    }
  }
  return result;
}
