// 下拉菜单组件:点击按钮开合,点击菜单外或按 Esc 关闭;菜单内部控件(复选框/下拉框/按钮)的点击不关闭
// 结构约定:.dropdown > .dropdown-btn + .dropdown-body;开合状态挂在 .dropdown 的 open 类上(CSS 控制显隐)

export function initDropdown(root) {
  const btn = root.querySelector('.dropdown-btn');
  if (!btn) return;
  btn.addEventListener('click', () => {
    const willOpen = !root.classList.contains('open');
    closeAllDropdowns(); // 同时只展开一个菜单
    root.classList.toggle('open', willOpen);
  });
}

export function closeAllDropdowns() {
  for (const d of document.querySelectorAll('.dropdown.open')) d.classList.remove('open');
}

// 绑定页面内全部下拉菜单;全局监听只挂一次
export function initDropdowns() {
  for (const root of document.querySelectorAll('.dropdown')) initDropdown(root);
  document.addEventListener('click', (e) => {
    // 仅外部点击关闭:落在任意已展开菜单内部的点击(复选框/下拉框/按钮)都保留菜单
    for (const d of document.querySelectorAll('.dropdown.open')) {
      if (!d.contains(e.target)) d.classList.remove('open');
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeAllDropdowns();
  });
}
