// Marching Squares:从规则网格标量场提取零等值线(纯逻辑,可在 Node 中测试)

/**
 * @param {number[][]} values 二维数组,values[j][i] 为第 j 行(y)、第 i 列(x)的值
 * @param {number} nx 列数(x 方向采样数)
 * @param {number} ny 行数(y 方向采样数)
 * @returns {number[][]} 线段数组 [[x1,y1,x2,y2], ...](数据坐标)
 */
export function marchingSquares(values, nx, ny, xMin, xMax, yMin, yMax) {
  const segments = [];
  const dx = (xMax - xMin) / (nx - 1);
  const dy = (yMax - yMin) / (ny - 1);

  // 边上的线性插值点;t = (0-a)/(b-a)
  function interp(xa, ya, xb, yb, va, vb) {
    const t = va === vb ? 0.5 : (0 - va) / (vb - va);
    return [xa + t * (xb - xa), ya + t * (yb - ya)];
  }

  for (let j = 0; j < ny - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const v0 = values[j][i];       // 左下
      const v1 = values[j][i + 1];   // 右下
      const v2 = values[j + 1][i + 1]; // 右上
      const v3 = values[j + 1][i];   // 左上
      if ([v0, v1, v2, v3].some((v) => !Number.isFinite(v))) continue;

      let idx = 0;
      if (v0 > 0) idx |= 1;
      if (v1 > 0) idx |= 2;
      if (v2 > 0) idx |= 4;
      if (v3 > 0) idx |= 8;
      if (idx === 0 || idx === 15) continue;

      const x0 = xMin + i * dx;
      const x1 = x0 + dx;
      const y0 = yMin + j * dy;
      const y1 = y0 + dy;

      // 四条边上的交点(按需计算)
      const bottom = () => interp(x0, y0, x1, y0, v0, v1);
      const right = () => interp(x1, y0, x1, y1, v1, v2);
      const top = () => interp(x0, y1, x1, y1, v3, v2);
      const left = () => interp(x0, y0, x0, y1, v0, v3);

      switch (idx) {
        case 1: case 14:
          segments.push([...left(), ...bottom()]); break;
        case 2: case 13:
          segments.push([...bottom(), ...right()]); break;
        case 3: case 12:
          segments.push([...left(), ...right()]); break;
        case 4: case 11:
          segments.push([...right(), ...top()]); break;
        case 6: case 9:
          segments.push([...bottom(), ...top()]); break;
        case 7: case 8:
          segments.push([...left(), ...top()]); break;
        case 5: {
          // 鞍点:用中心值消歧
          const center = (v0 + v1 + v2 + v3) / 4;
          if (center > 0) {
            segments.push([...left(), ...top()]);
            segments.push([...bottom(), ...right()]);
          } else {
            segments.push([...left(), ...bottom()]);
            segments.push([...right(), ...top()]);
          }
          break;
        }
        case 10: {
          const center = (v0 + v1 + v2 + v3) / 4;
          if (center > 0) {
            segments.push([...left(), ...bottom()]);
            segments.push([...right(), ...top()]);
          } else {
            segments.push([...left(), ...top()]);
            segments.push([...bottom(), ...right()]);
          }
          break;
        }
      }
    }
  }
  return segments;
}
