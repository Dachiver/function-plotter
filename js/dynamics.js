// 2D 自治系统 ẋ=P(x,y), ẏ=Q(x,y) 平衡点分类(纯逻辑,可在 Node 中测试)
// 与 sympy_worker.py 的 _classify_jacobian 保持一致:按线性化 Jacobian 的特征值分类

/**
 * 按 2×2 矩阵 [[a, b], [c, d]](平衡点处线性化 Jacobian)分类平衡点。
 * 规则:det≈0 → 退化(零特征值);det<0 → 鞍点;特征值共轭复数按实部分螺旋/中心;
 * 其余同号实特征值按迹分稳定/不稳定结点。
 * @returns {{ classification: string, eigenvalues: [{re: number, im: number}] }}
 */
export function classify2x2(a, b, c, d) {
  const tr = a + d;
  const det = a * d - b * c;
  const disc = tr * tr - 4 * det;
  const eps = 1e-9 * Math.max(1, Math.abs(tr), Math.abs(det));
  let eigenvalues;
  if (disc >= 0) {
    const s = Math.sqrt(disc);
    eigenvalues = [{ re: (tr + s) / 2, im: 0 }, { re: (tr - s) / 2, im: 0 }];
  } else {
    const s = Math.sqrt(-disc) / 2;
    eigenvalues = [{ re: tr / 2, im: s }, { re: tr / 2, im: -s }];
  }
  eigenvalues.sort((p, q) => (p.re - q.re) || (p.im - q.im));
  let classification;
  if (Math.abs(det) < eps) classification = '退化(零特征值,无法分类)';
  else if (det < 0) classification = '鞍点';
  else if (disc < -eps) {
    if (tr < -eps) classification = '稳定螺旋';
    else if (tr > eps) classification = '不稳定螺旋';
    else classification = '中心(线性化为中心,非线性需进一步判断)';
  } else {
    classification = tr < 0 ? '稳定结点' : '不稳定结点';
  }
  return { classification, eigenvalues };
}

/**
 * 一维迭代 x_{n+1}=f(x_n) 的蛛网折线顶点(纯逻辑,可在 Node 中测试)。
 * 顶点序:(x0,0) → (x0,f(x0)) → (f(x0),f(x0)) → (f(x0),f(f(x0))) → …,
 * 即在 y=x 与 y=f(x) 之间交替画水平/竖直阶梯段;共 2n+1 个顶点。
 * f 求值为 NaN 或 |x| 超过 cap(默认 1e8)时提前截断。
 * @returns {Array<[number, number]>} 折线顶点(数据坐标)
 */
export function cobwebIterate(f, x0, n, cap = 1e8) {
  const pts = [];
  if (!Number.isFinite(x0) || !(n >= 1)) return pts;
  let x = x0;
  pts.push([x, 0]);
  for (let i = 0; i < n; i++) {
    const y = f(x);
    if (!Number.isFinite(y) || Math.abs(y) > cap) break;
    pts.push([x, y]); // 竖直:y=x 上的点 → y=f(x) 上的点
    pts.push([y, y]); // 水平:回到 y=x
    x = y;
  }
  return pts;
}
