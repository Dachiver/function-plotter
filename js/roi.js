// 区域选择(ROI,Origin 风格框选)纯逻辑:矩形规范化、点过滤、Simpson 数值积分、手柄命中测试
// 本模块不依赖 DOM,可被 tests 直接导入;画布事件与覆盖层胶水在 plot2d.js / renderer.js

// 把两个对角点规范化为 {xMin,xMax,yMin,yMax}(支持任意拖拽方向)。
// 零跨度(点或线)始终返回 null;toPx(x, y) → [px, py] 提供时按像素跨度判定退化:
// 任一轴 < 2px 视为误触返回 null(缺省时只做数据坐标零跨度判定)。
export function rectNormalize(p1, p2, toPx) {
  const xMin = Math.min(p1.x, p2.x);
  const xMax = Math.max(p1.x, p2.x);
  const yMin = Math.min(p1.y, p2.y);
  const yMax = Math.max(p1.y, p2.y);
  if (!(xMax > xMin) || !(yMax > yMin)) return null;
  if (toPx) {
    const a = toPx(p1.x, p1.y);
    const b = toPx(p2.x, p2.y);
    if (![a[0], a[1], b[0], b[1]].every(Number.isFinite)) return null;
    if (Math.abs(b[0] - a[0]) < 2 || Math.abs(b[1] - a[1]) < 2) return null;
  }
  return { xMin, xMax, yMin, yMax };
}

// 过滤出矩形内的数据点(含边界);pts 为 [[x, y], ...],返回同构子数组
export function pointsInRect(pts, rect) {
  return pts.filter((p) => p[0] >= rect.xMin && p[0] <= rect.xMax
    && p[1] >= rect.yMin && p[1] <= rect.yMax);
}

// 复合 Simpson 数值积分(∫[a,b] f(x) dx)。n 为分段数,奇数自动 +1 取偶。
// 任一采样点非有限(奇点/定义域外)→ NaN;a > b 时按定向积分反号。
export function simpsonIntegrate(f, a, b, n = 1000) {
  if (typeof f !== 'function' || !Number.isFinite(a) || !Number.isFinite(b) || a === b) return NaN;
  let m = Math.max(2, Math.floor(n));
  if (m % 2) m += 1;
  const h = (b - a) / m;
  let s = f(a) + f(b);
  for (let i = 1; i < m; i++) s += (i % 2 ? 4 : 2) * f(a + i * h);
  const v = (s * h) / 3;
  return Number.isFinite(v) ? v : NaN;
}

// 角手柄/内部命中测试。ptPx 为像素坐标 [px, py];toPx(x, y) 把数据坐标换算为像素
// (对数轴下矩形在像素空间仍轴对齐,命中测试在像素空间进行)。
// 距某角 ≤tolPx → 'nw'|'ne'|'sw'|'se'(按数据方向命名:nw = (xMin, yMax) 角,角优先于内部);
// 否则在矩形内 → 'inside';之外(或 rect 为 null / 角无法映射)→ null。
export function hitHandle(rect, ptPx, tolPx, toPx) {
  if (!rect) return null;
  const corners = {
    nw: [rect.xMin, rect.yMax],
    ne: [rect.xMax, rect.yMax],
    sw: [rect.xMin, rect.yMin],
    se: [rect.xMax, rect.yMin],
  };
  const px = {};
  for (const k of Object.keys(corners)) {
    const p = toPx(corners[k][0], corners[k][1]);
    if (!p.every(Number.isFinite)) return null;
    px[k] = p;
  }
  for (const k of Object.keys(px)) {
    if (Math.abs(ptPx[0] - px[k][0]) <= tolPx && Math.abs(ptPx[1] - px[k][1]) <= tolPx) return k;
  }
  const x0 = Math.min(px.nw[0], px.se[0]);
  const x1 = Math.max(px.nw[0], px.se[0]);
  const y0 = Math.min(px.nw[1], px.se[1]);
  const y1 = Math.max(px.nw[1], px.se[1]);
  if (ptPx[0] >= x0 && ptPx[0] <= x1 && ptPx[1] >= y0 && ptPx[1] <= y1) return 'inside';
  return null;
}
