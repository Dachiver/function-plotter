// 概率分布与特殊函数(纯逻辑,不依赖 DOM,可在 Node 中测试):
// erf / 正态 / 二项 / 泊松 / t / 卡方 的 pdf 与 cdf,以及底层构件
// gammaln(Lanczos)、betainc(正则化不完全 β,连分式)、gammainc(正则化下不完全 γ,级数+连分式)。
// 注意:js/sampleworker.js(经典 Worker,无法 import 本模块)复刻了同一份实现,修改时需同步。

// ---------- 基础工具 ----------

const SQRT2 = Math.SQRT2;
const SQRT2PI = Math.sqrt(2 * Math.PI);

function _num(v) { return typeof v === 'number' && Number.isFinite(v); }

// Lanczos 逼近的 ln Γ(z)(z>0 直接用;z<0 用反射公式;非有限 → NaN)
const _LANCZOS = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028,
  771.32342877765313, -176.61502916214059, 12.507343278686905,
  -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
];
export function gammaln(z) {
  if (!_num(z)) return NaN;
  if (z < 0.5) {
    // 反射公式:Γ(z)Γ(1-z) = π/sin(πz)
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

// erf:Abramowitz–Stegun 7.1.26(|误差| ≤ 1.5e-7)
export function erf(v) {
  if (!_num(v)) return NaN;
  const sign = v < 0 ? -1 : 1;
  const ax = Math.abs(v);
  const t = 1 / (1 + 0.3275911 * ax);
  const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741
    + t * (-1.453152027 + t * 1.061405429))));
  return sign * (1 - poly * Math.exp(-ax * ax));
}

// 正则化不完全贝塔 I_x(a,b):Numerical Recipes betacf 连分式
export function betainc(x, a, b) {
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
  // 连分式在 x 靠近 1 时改用对称形式 I_x(a,b) = 1 - I_{1-x}(b,a)(注意 a、b 交换)
  return x < (a + 1) / (a + b + 2) ? bt * betacf(a, b, x) / a : 1 - bt * betacf(b, a, 1 - x) / b;
}

// 正则化下不完全伽马 P(a,x):Numerical Recipes gser(级数)/gcf(连分式)
export function gammainc(x, a) {
  if (!_num(x) || !_num(a)) return NaN;
  if (a <= 0) return NaN;
  if (x < 0) return NaN;
  if (x === 0) return 0;
  const gln = gammaln(a);
  if (x < a + 1) {
    // 级数表示
    let ap = a, sum = 1 / a, del = sum;
    for (let n = 1; n <= 200; n++) {
      ap += 1;
      del *= x / ap;
      sum += del;
      if (Math.abs(del) < Math.abs(sum) * 3e-14) break;
    }
    return sum * Math.exp(-x + a * Math.log(x) - gln);
  }
  // 连分式表示(上不完全伽马 Q),P = 1 - Q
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

// ---------- 分布函数 ----------

// 标准/一般正态 pdf:mu 缺省 0,sigma 缺省 1;sigma ≤ 0 → NaN
export function normalpdf(x, mu = 0, sigma = 1) {
  if (!_num(x) || !_num(mu) || !_num(sigma) || sigma <= 0) return NaN;
  const u = (x - mu) / sigma;
  return Math.exp(-u * u / 2) / (sigma * SQRT2PI);
}

// 正态 cdf(经 erf);sigma ≤ 0 → NaN
export function normalcdf(x, mu = 0, sigma = 1) {
  if (!_num(x) || !_num(mu) || !_num(sigma) || sigma <= 0) return NaN;
  return 0.5 * (1 + erf((x - mu) / (sigma * SQRT2)));
}

// 二项分布 pmf:log-gamma 精确计算(大 n 不溢出);k 非整数或越界 → 0
export function binompdf(n, p, k) {
  if (!_num(n) || !_num(p) || !_num(k)) return NaN;
  if (!Number.isInteger(n) || n < 0 || p < 0 || p > 1) return NaN;
  if (!Number.isInteger(k) || k < 0 || k > n) return 0;
  if (p === 0) return k === 0 ? 1 : 0;
  if (p === 1) return k === n ? 1 : 0;
  return Math.exp(gammaln(n + 1) - gammaln(k + 1) - gammaln(n - k + 1)
    + k * Math.log(p) + (n - k) * Math.log(1 - p));
}

// 泊松分布 pmf:log-gamma 计算;k 非整数或负 → 0;lambda < 0 → NaN
export function poissonpdf(lambda, k) {
  if (!_num(lambda) || !_num(k)) return NaN;
  if (lambda < 0) return NaN;
  if (!Number.isInteger(k) || k < 0) return 0;
  if (lambda === 0) return k === 0 ? 1 : 0;
  return Math.exp(k * Math.log(lambda) - lambda - gammaln(k + 1));
}

// 学生 t 分布 pdf:nu > 0
export function tpdf(x, nu) {
  if (!_num(x) || !_num(nu) || nu <= 0) return NaN;
  return Math.exp(gammaln((nu + 1) / 2) - gammaln(nu / 2)) / Math.sqrt(nu * Math.PI)
    * Math.pow(1 + x * x / nu, -(nu + 1) / 2);
}

// 学生 t 分布 cdf(经正则化不完全 β);nu ≤ 0 → NaN
export function tcdf(x, nu) {
  if (!_num(x) || !_num(nu) || nu <= 0) return NaN;
  const ib = betainc(nu / (nu + x * x), nu / 2, 0.5);
  return x >= 0 ? 1 - ib / 2 : ib / 2;
}

// 卡方分布 pdf:x < 0 → 0;k ≤ 0 → NaN
export function chisqpdf(x, k) {
  if (!_num(x) || !_num(k) || k <= 0) return NaN;
  if (x < 0) return 0;
  if (x === 0) return k === 2 ? 0.5 : (k > 2 ? 0 : NaN); // k<2 时 pdf(0) 发散
  return Math.exp((k / 2 - 1) * Math.log(x) - x / 2
    - (k / 2) * Math.LN2 - gammaln(k / 2));
}

// ---------- 注册 ----------

// 注入到求值作用域的名称表(校验白名单与 Worker 同步也以此为据)
export const DISTRIBUTION_FUNCS = {
  gammaln, erf, betainc, gammainc,
  normalpdf, normalcdf, binompdf, poissonpdf, tpdf, tcdf, chisqpdf,
};
export const DISTRIBUTION_NAMES = Object.keys(DISTRIBUTION_FUNCS);

/** 把分布/特殊函数注入 mathjs 求值作用域(与 injectPlotterFuncs 的 pw 同款机制)。 */
export function injectDistributionFuncs(scope) {
  for (const n of DISTRIBUTION_NAMES) scope[n] = DISTRIBUTION_FUNCS[n];
}

// ---------- 分布工具 / 直方图的 UI 助手 ----------
// 以下为界面层纯逻辑(采样 Worker 不使用,无需与 js/sampleworker.js 同步)

/** 基本统计量:忽略非有限值;无有效值 → null。方差/标准差为样本口径(n-1)。 */
export function basicStats(values) {
  const xs = [];
  for (const v of values) if (Number.isFinite(v)) xs.push(v);
  const n = xs.length;
  if (!n) return null;
  let mean = 0;
  let min = xs[0];
  let max = xs[0];
  for (const v of xs) {
    mean += v;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  mean /= n;
  let s2 = 0;
  for (const v of xs) s2 += (v - mean) * (v - mean);
  const variance = n > 1 ? s2 / (n - 1) : 0;
  return { n, mean, variance, std: Math.sqrt(variance), min, max };
}

/**
 * 直方图等宽分箱:binCount < 1 时按 Sturges 公式自动取箱数(上限 500)。
 * 返回 { edges(箱界,m+1 个), counts(m 个), n } 或 null(无有效数据)。
 * 常数数据退化为单箱 [v-0.5, v+0.5]。
 */
export function histogramBins(values, binCount = 0) {
  const xs = [];
  for (const v of values) if (Number.isFinite(v)) xs.push(v);
  const n = xs.length;
  if (!n) return null;
  let lo = xs[0];
  let hi = xs[0];
  for (const v of xs) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (lo === hi) return { edges: [lo - 0.5, hi + 0.5], counts: [n], n };
  let m = Math.floor(binCount);
  if (!(m >= 1)) m = Math.ceil(Math.log2(n)) + 1; // Sturges
  m = Math.min(m, 500);
  const w = (hi - lo) / m;
  const counts = new Array(m).fill(0);
  for (const v of xs) {
    let i = Math.floor((v - lo) / w);
    if (i >= m) i = m - 1; // v === hi 落入末箱
    counts[i]++;
  }
  const edges = Array.from({ length: m + 1 }, (_, i) => lo + i * w);
  return { edges, counts, n };
}

/** 离散分布区间概率 P(a≤X≤b) = Σ pmf(k),k = ⌈a⌉..⌊b⌋;超过 1e5 项或区间为空 → NaN。 */
export function discreteProbSum(pmf, a, b) {
  const k0 = Math.ceil(a);
  const k1 = Math.floor(b);
  if (!(k1 >= k0) || k1 - k0 > 1e5) return NaN;
  let s = 0;
  for (let k = k0; k <= k1; k++) s += pmf(k);
  return s;
}

/** 连续 cdf 的分位数:求 x 使 cdf(x)=p(0<p<1)。自动向两侧扩括号后二分;失败 → NaN。 */
export function quantileBisect(cdf, p, lo = -1, hi = 1) {
  if (!Number.isFinite(p) || p <= 0 || p >= 1) return NaN;
  let flo = cdf(lo);
  let fhi = cdf(hi);
  for (let i = 0; i < 100 && !(Number.isFinite(flo) && flo <= p); i++) {
    lo -= hi - lo;
    flo = cdf(lo);
  }
  for (let i = 0; i < 100 && !(Number.isFinite(fhi) && fhi >= p); i++) {
    hi += hi - lo;
    fhi = cdf(hi);
  }
  if (!(Number.isFinite(flo) && Number.isFinite(fhi) && flo <= p && fhi >= p)) return NaN;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const fm = cdf(mid);
    if (!Number.isFinite(fm)) return NaN;
    if (fm < p) lo = mid;
    else hi = mid;
    if (hi - lo < 1e-12 * Math.max(1, Math.abs(mid))) break;
  }
  return (lo + hi) / 2;
}

// 数值 → 表达式字面量(限制有效数字,避免 π 等输入展开成长小数)
const _fnum = (v) => String(Number(v.toPrecision(10)));

/**
 * 分布工具面板的元数据:
 * params 为参数标签/默认值;check(ps) 返回错误消息或 null;
 * pdf(ps)/cdf(ps) 返回一元闭包(离散分布的 pdf 闭包按 floor(x) 阶梯化,供绘图/着色);
 * expr(ps, kind) 生成可加入函数列表的绘图表达式(离散分布仅支持 pdf 阶梯)。
 */
export const DIST_DEFS = {
  normal: {
    label: '正态', discrete: false,
    params: [{ label: 'μ', def: '0' }, { label: 'σ', def: '1' }],
    check: ([, s]) => (s > 0 ? null : 'σ 必须 > 0'),
    pdf: ([mu, s]) => (x) => normalpdf(x, mu, s),
    cdf: ([mu, s]) => (x) => normalcdf(x, mu, s),
    expr: ([mu, s], kind) => `${kind === 'cdf' ? 'normalcdf' : 'normalpdf'}(x, ${_fnum(mu)}, ${_fnum(s)})`,
  },
  t: {
    label: 't 分布', discrete: false,
    params: [{ label: 'ν', def: '5' }],
    check: ([nu]) => (nu > 0 ? null : 'ν 必须 > 0'),
    pdf: ([nu]) => (x) => tpdf(x, nu),
    cdf: ([nu]) => (x) => tcdf(x, nu),
    expr: ([nu], kind) => `${kind === 'cdf' ? 'tcdf' : 'tpdf'}(x, ${_fnum(nu)})`,
  },
  chisq: {
    label: '卡方', discrete: false,
    params: [{ label: 'k', def: '3' }],
    check: ([k]) => (k > 0 ? null : 'k 必须 > 0'),
    pdf: ([k]) => (x) => chisqpdf(x, k),
    cdf: ([k]) => (x) => (x <= 0 ? 0 : gammainc(x / 2, k / 2)),
    expr: ([k], kind) => (kind === 'cdf'
      ? `gammainc(x / 2, ${_fnum(k)} / 2)`
      : `chisqpdf(x, ${_fnum(k)})`),
  },
  binom: {
    label: '二项', discrete: true,
    params: [{ label: 'n', def: '20' }, { label: 'p', def: '0.5' }],
    check: ([n, p]) => {
      if (!Number.isInteger(n) || n < 0) return 'n 必须是非负整数';
      return p >= 0 && p <= 1 ? null : 'p 必须在 [0,1] 内';
    },
    pdf: ([n, p]) => (x) => binompdf(n, p, Math.floor(x)),
    cdf: ([n, p]) => (x) => (x < 0 ? 0 : discreteProbSum((k) => binompdf(n, p, k), 0, Math.floor(x))),
    expr: ([n, p]) => `binompdf(${_fnum(n)}, ${_fnum(p)}, floor(x))`,
  },
  poisson: {
    label: '泊松', discrete: true,
    params: [{ label: 'λ', def: '4' }],
    check: ([lam]) => (lam >= 0 ? null : 'λ 必须 ≥ 0'),
    pdf: ([lam]) => (x) => poissonpdf(lam, Math.floor(x)),
    cdf: ([lam]) => (x) => (x < 0 ? 0 : discreteProbSum((k) => poissonpdf(lam, k), 0, Math.floor(x))),
    expr: ([lam]) => `poissonpdf(${_fnum(lam)}, floor(x))`,
  },
};
