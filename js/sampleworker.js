// 采样 Worker:在后台线程计算三维隐式曲面的标量场(F(x,y,z) 在栅格上的取值),
// 避免主线程数十万级 mathjs 求值造成界面卡顿。
// 经典 Worker(非 module):mathjs 浏览器版为 UMD,模块 Worker 无法 importScripts;
// ESM 版(lib/esm)内部含裸导入(complex.js 等),页面 import map 不作用于 Worker,故不可用。
try {
  importScripts('../node_modules/mathjs/lib/browser/math.js');
} catch (e) {
  // mathjs 加载失败:通知主线程,主线程将永久回退到同步采样
  postMessage({ id: -1, fatal: true, error: '采样线程初始化失败(mathjs 加载失败)' });
}

// 以下作用域构建与求值逻辑与 js/expr.js 保持一致(经典 Worker 无法 import ES 模块,故在此复刻;
// 修改 expr.js 中对应函数时需同步此处):
// - toReal      ↔ compileRaw 的取值规则(非有限实数/近实复数 → NaN)
// - scope.pw    ↔ injectPlotterFuncs(分段函数 pw)
// - 分布函数     ↔ js/distributions.js(erf/normalpdf/normalcdf/binompdf/poissonpdf/tpdf/tcdf/chisqpdf 等)
// - 命名函数     ↔ defineNamedFunction(自变量映射,闭包按引用读取共享作用域)

function toReal(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  if (v && typeof v === 'object' && 're' in v) {
    return Math.abs(v.im) < 1e-10 ? v.re : NaN;
  }
  return NaN;
}

// ---------- 分布函数(复刻 js/distributions.js,修改需同步) ----------

function _num(v) { return typeof v === 'number' && Number.isFinite(v); }

const _SQRT2PI = Math.sqrt(2 * Math.PI);
const _LANCZOS = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028,
  771.32342877765313, -176.61502916214059, 12.507343278686905,
  -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
];
function gammaln(z) {
  if (!_num(z)) return NaN;
  if (z < 0.5) {
    const s = Math.sin(Math.PI * z);
    if (s === 0) return NaN;
    return Math.log(Math.PI / Math.abs(s)) - gammaln(1 - z);
  }
  z -= 1;
  let acc = _LANCZOS[0];
  for (let i = 1; i < 9; i++) acc += _LANCZOS[i] / (z + i);
  const t = z + 7.5;
  return 0.9189385332046727 + (z + 0.5) * Math.log(t) - t + Math.log(acc);
}
function erf(v) {
  if (!_num(v)) return NaN;
  const sign = v < 0 ? -1 : 1;
  const ax = Math.abs(v);
  const t = 1 / (1 + 0.3275911 * ax);
  const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741
    + t * (-1.453152027 + t * 1.061405429))));
  return sign * (1 - poly * Math.exp(-ax * ax));
}
function betainc(x, a, b) {
  if (!_num(x) || !_num(a) || !_num(b)) return NaN;
  if (a <= 0 || b <= 0) return NaN;
  if (x < 0 || x > 1) return NaN;
  if (x === 0) return 0;
  if (x === 1) return 1;
  const betacf = (aa_, bb_, xx) => {
    const qab = aa_ + bb_, qap = aa_ + 1, qam = aa_ - 1;
    let c = 1, d = 1 - qab * xx / qap;
    if (Math.abs(d) < 1e-300) d = 1e-300;
    d = 1 / d;
    let h = d;
    for (let m = 1; m <= 200; m++) {
      const m2 = 2 * m;
      let aa = m * (bb_ - m) * xx / ((qam + m2) * (aa_ + m2));
      d = 1 + aa * d;
      if (Math.abs(d) < 1e-300) d = 1e-300;
      c = 1 + aa / c;
      if (Math.abs(c) < 1e-300) c = 1e-300;
      d = 1 / d;
      h *= d * c;
      aa = -(aa_ + m) * (qab + m) * xx / ((aa_ + m2) * (qap + m2));
      d = 1 + aa * d;
      if (Math.abs(d) < 1e-300) d = 1e-300;
      c = 1 + aa / c;
      if (Math.abs(c) < 1e-300) c = 1e-300;
      d = 1 / d;
      const del = d * c;
      h *= del;
      if (Math.abs(del - 1) < 3e-14) break;
    }
    return h;
  };
  const bt = Math.exp(gammaln(a + b) - gammaln(a) - gammaln(b)
    + a * Math.log(x) + b * Math.log(1 - x));
  // 对称分支:I_x(a,b) = 1 - I_{1-x}(b,a)(a、b 交换)
  return x < (a + 1) / (a + b + 2) ? bt * betacf(a, b, x) / a : 1 - bt * betacf(b, a, 1 - x) / b;
}
function gammainc(x, a) {
  if (!_num(x) || !_num(a)) return NaN;
  if (a <= 0) return NaN;
  if (x < 0) return NaN;
  if (x === 0) return 0;
  const gln = gammaln(a);
  if (x < a + 1) {
    let ap = a, sum = 1 / a, del = sum;
    for (let n = 1; n <= 200; n++) {
      ap += 1;
      del *= x / ap;
      sum += del;
      if (Math.abs(del) < Math.abs(sum) * 3e-14) break;
    }
    return sum * Math.exp(-x + a * Math.log(x) - gln);
  }
  let bcf = x + 1 - a, c = 1e300, d = 1 / bcf, h = d;
  for (let i = 1; i <= 200; i++) {
    const an = -i * (i - a);
    bcf += 2;
    d = an * d + bcf;
    if (Math.abs(d) < 1e-300) d = 1e-300;
    c = bcf + an / c;
    if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 3e-14) break;
  }
  return 1 - Math.exp(-x + a * Math.log(x) - gln) * h;
}
function normalpdf(x, mu = 0, sigma = 1) {
  if (!_num(x) || !_num(mu) || !_num(sigma) || sigma <= 0) return NaN;
  const u = (x - mu) / sigma;
  return Math.exp(-u * u / 2) / (sigma * _SQRT2PI);
}
function normalcdf(x, mu = 0, sigma = 1) {
  if (!_num(x) || !_num(mu) || !_num(sigma) || sigma <= 0) return NaN;
  return 0.5 * (1 + erf((x - mu) / (sigma * Math.SQRT2)));
}
function binompdf(n, p, k) {
  if (!_num(n) || !_num(p) || !_num(k)) return NaN;
  if (!Number.isInteger(n) || n < 0 || p < 0 || p > 1) return NaN;
  if (!Number.isInteger(k) || k < 0 || k > n) return 0;
  if (p === 0) return k === 0 ? 1 : 0;
  if (p === 1) return k === n ? 1 : 0;
  return Math.exp(gammaln(n + 1) - gammaln(k + 1) - gammaln(n - k + 1)
    + k * Math.log(p) + (n - k) * Math.log(1 - p));
}
function poissonpdf(lambda, k) {
  if (!_num(lambda) || !_num(k)) return NaN;
  if (lambda < 0) return NaN;
  if (!Number.isInteger(k) || k < 0) return 0;
  if (lambda === 0) return k === 0 ? 1 : 0;
  return Math.exp(k * Math.log(lambda) - lambda - gammaln(k + 1));
}
function tpdf(x, nu) {
  if (!_num(x) || !_num(nu) || nu <= 0) return NaN;
  return Math.exp(gammaln((nu + 1) / 2) - gammaln(nu / 2)) / Math.sqrt(nu * Math.PI)
    * Math.pow(1 + x * x / nu, -(nu + 1) / 2);
}
function tcdf(x, nu) {
  if (!_num(x) || !_num(nu) || nu <= 0) return NaN;
  const ib = betainc(nu / (nu + x * x), nu / 2, 0.5);
  return x >= 0 ? 1 - ib / 2 : ib / 2;
}
function chisqpdf(x, k) {
  if (!_num(x) || !_num(k) || k <= 0) return NaN;
  if (x < 0) return 0;
  if (x === 0) return k === 2 ? 0.5 : (k > 2 ? 0 : NaN);
  return Math.exp((k / 2 - 1) * Math.log(x) - x / 2
    - (k / 2) * Math.LN2 - gammaln(k / 2));
}
const DISTRIBUTION_FUNCS = {
  gammaln, erf, betainc, gammainc,
  normalpdf, normalcdf, binompdf, poissonpdf, tpdf, tcdf, chisqpdf,
};

function evalSafe(compiled, scope) {
  try {
    return toReal(compiled.evaluate(scope));
  } catch {
    return NaN;
  }
}

function buildScope(params, defs) {
  const scope = Object.assign({}, params);
  // 分段函数 pw(条件1, 值1, 条件2, 值2, …, 默认值);无默认值时不满足任何条件返回 NaN
  scope.pw = (...args) => {
    for (let i = 0; i + 1 < args.length; i += 2) {
      if (args[i] === true) {
        return typeof args[i + 1] === 'number' && Number.isFinite(args[i + 1]) ? args[i + 1] : NaN;
      }
    }
    if (args.length % 2 === 1) {
      const def = args[args.length - 1];
      return typeof def === 'number' && Number.isFinite(def) ? def : NaN;
    }
    return NaN;
  };
  // 分布函数(与 injectPlotterFuncs → injectDistributionFuncs 一致)
  for (const n of Object.keys(DISTRIBUTION_FUNCS)) scope[n] = DISTRIBUTION_FUNCS[n];
  // 命名函数:求值时把自变量映射到函数体内的局部变量(与 defineNamedFunction 相同)
  for (const d of defs) {
    if (!d || !d.name || !Array.isArray(d.args)) continue;
    const compiled = math.compile(d.body);
    scope[d.name] = (...vals) => {
      const local = Object.assign({}, scope);
      for (let i = 0; i < d.args.length; i++) local[d.args[i]] = vals[i];
      return evalSafe(compiled, local);
    };
  }
  return scope;
}

// 在 res³ 栅格上求值 F(x,y,z);xs/ys/zs 为主线程预计算的三轴采样坐标
// (已含 MC 内部坐标 → 数学坐标的映射),填充顺序 qz→qy→qx 与 MarchingCubes.field 一致
function sampleField(m) {
  const res = m.res | 0;
  const scope = buildScope(m.params || {}, m.defs || []);
  const src = m.rhs != null ? `(${m.lhs})-(${m.rhs})` : `(${m.lhs})`;
  const compiled = math.compile(src);
  const { xs, ys, zs } = m;
  const field = new Float32Array(res * res * res);
  let k = 0;
  for (let qz = 0; qz < res; qz++) {
    scope.y = ys[qz];
    for (let qy = 0; qy < res; qy++) {
      scope.z = zs[qy];
      for (let qx = 0; qx < res; qx++) {
        scope.x = xs[qx];
        const v = evalSafe(compiled, scope);
        field[k++] = Number.isFinite(v) ? v : 1e9; // 与主线程同步路径一致:无效值填大数
      }
    }
  }
  return field;
}

self.onmessage = (e) => {
  const m = e.data;
  if (!m || m.kind !== 'field3d') return;
  if (typeof math === 'undefined') {
    postMessage({ id: m.id, ok: false, error: '采样线程未初始化(mathjs 缺失)' });
    return;
  }
  try {
    const field = sampleField(m);
    postMessage({ id: m.id, ok: true, field }, [field.buffer]);
  } catch (err) {
    postMessage({ id: m.id, ok: false, error: String((err && err.message) || err) });
  }
};
