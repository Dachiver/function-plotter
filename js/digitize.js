// 图像数字化(Origin 风格取点)纯逻辑:点表追加/撤销/导出,不依赖 DOM,可在 node 中直接测试
// 画布事件、底图与覆盖层胶水在 plot2d.js / renderer.js
// 坐标约定:点存 [x, y] 数据坐标,与数据面板散点/回归管线一致(对数轴下由 plot2d 变换缝换算)

// 追加一个点。达到 cap 上限或坐标非有限 → 返回 null(原表不变);
// 否则返回新数组(不原地修改,便于测试与整体替换)。
export function pushPoint(list, pt, cap = 500) {
  if (list.length >= cap) return null;
  const [x, y] = pt;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return [...list, [x, y]];
}

// 撤销最后一个点;空表返回空表(恒有返回,调用方无需判空)
export function popPoint(list) {
  return list.slice(0, -1);
}

// 导出为 TSV 文本(每行 "x\ty",12 位有效数字去尾零),供写入数据面板文本框走既有解析流程
export function pointsToTSV(list) {
  const f = (v) => Number(v.toPrecision(12)).toString();
  return list.map(([x, y]) => `${f(x)}\t${f(y)}`).join('\n');
}
