// 轴刻度变换的纯逻辑:对数轴的 fwd/inv 映射、范围钳制、十进制刻度位置。
// 无 DOM 依赖,可在 Node 中直接 import 测试(plot2d 的坐标缝基于这些函数)。

// fwd: 数据坐标 → 绘图坐标(屏幕插值所在空间);对数轴取 log10,非正数 → NaN/-Infinity(自然跳过)
export function fwdScale(log, x) {
  return log ? Math.log10(x) : x;
}

// inv: 绘图坐标 → 数据坐标;对数轴取 10^u(任意实数 u 均有定义)
export function invScale(log, u) {
  return log ? Math.pow(10, u) : u;
}

// 对数轴范围钳制:保证 (min, max) 为正且 min < max。
// 下端非正时取上端的 1/1000;上端也非正(整段不可见)时回退默认 [0.1, 10]。
export function clampLogRange(min, max) {
  let a = Number.isFinite(min) ? min : 0.1;
  let b = Number.isFinite(max) ? max : 10;
  if (b <= 0) { a = 0.1; b = 10; }
  else if (a <= 0) a = b / 1000;
  if (a >= b) b = a * 10;
  return [a, b];
}

// 对数轴刻度:u 为绘图坐标(log10 数据)。
// 返回 { majors: 可见的整数十年级 k(对应数据 10^k), minors: 各十倍程内 2..9 倍数的绘图坐标 }
export function logTicks(uMin, uMax) {
  const majors = [];
  const minors = [];
  if (!Number.isFinite(uMin) || !Number.isFinite(uMax) || !(uMin < uMax)) {
    return { majors, minors };
  }
  const k0 = Math.ceil(uMin - 1e-12);
  const k1 = Math.floor(uMax + 1e-12);
  for (let k = k0; k <= k1; k++) majors.push(k);
  for (let k = Math.floor(uMin); k <= k1; k++) {
    for (let m = 2; m <= 9; m++) {
      const u = k + Math.log10(m);
      if (u > uMin && u < uMax) minors.push(u);
    }
  }
  return { majors, minors };
}

// 十年级标签:|k| 小时写普通数值(0.01、1、1000),否则写 10^k
export function decadeLabel(k) {
  if (k >= -4 && k <= 4) return String(Number(Math.pow(10, k).toPrecision(12)));
  return `10^${k}`;
}
