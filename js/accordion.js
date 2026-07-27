// 手风琴分组:点击组头开合(chevron ▸/▾ 由 CSS 按 open 类绘制);各组独立,可同时展开多组
// 结构约定:root 的直接子级 .acc-group[data-acc] > .acc-head + .acc-body
// 展开状态持久化到 localStorage(键为 storageKey,值为 { 组key: 是否展开 });
// 无持久化记录时以 HTML 中预设的 open 类为默认(如「表达式」「微积分」默认展开)

export function initAccordion(root, storageKey) {
  const groups = [...root.querySelectorAll(':scope > .acc-group')];
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(storageKey)) || {};
  } catch { /* 存储不可用/损坏时按默认 */ }

  const persist = () => {
    const state = {};
    for (const g of groups) {
      if (g.dataset.acc) state[g.dataset.acc] = g.classList.contains('open');
    }
    try {
      localStorage.setItem(storageKey, JSON.stringify(state));
    } catch { /* 存储不可用时忽略 */ }
  };

  for (const g of groups) {
    const key = g.dataset.acc;
    if (key && key in saved) g.classList.toggle('open', !!saved[key]);
    const head = g.querySelector('.acc-head');
    if (!head) continue;
    head.addEventListener('click', () => {
      g.classList.toggle('open');
      persist();
    });
  }

  return {
    // 程序化展开:传组的 data-acc 键,或传元素展开其所属组(命令搜索聚焦定位用);已展开则无操作
    open(keyOrEl) {
      const g = typeof keyOrEl === 'string'
        ? groups.find((x) => x.dataset.acc === keyOrEl)
        : keyOrEl && keyOrEl.closest('.acc-group');
      if (g && groups.includes(g) && !g.classList.contains('open')) {
        g.classList.add('open');
        persist();
      }
    },
  };
}
