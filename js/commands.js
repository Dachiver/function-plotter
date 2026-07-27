// 命令搜索(Ctrl+K,Origin 风格):命令注册表过滤(纯逻辑)+ 居中命令面板(交互)
// 注册表在 renderer.js 运行时构建:条目 { id, title, keywords, category, run }
// filterCommands 为纯函数(不触 DOM,可在 Node 中直接测试);initCommandPalette 负责面板交互

// 过滤与排名:标题前缀匹配 > 标题包含 > 关键词包含(大小写不敏感);
// 同排名内短标题在前,再按注册顺序;空查询返回注册表原序;最多 limit 条
export function filterCommands(commands, query, limit = 15) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return commands.slice(0, limit);
  const ranked = [];
  commands.forEach((cmd, i) => {
    const title = String(cmd.title || '').toLowerCase();
    const keywords = String(cmd.keywords || '').toLowerCase();
    let rank = -1;
    if (title.startsWith(q)) rank = 0;
    else if (title.includes(q)) rank = 1;
    else if (keywords.includes(q)) rank = 2;
    if (rank >= 0) ranked.push({ cmd, rank, i });
  });
  ranked.sort((a, b) => a.rank - b.rank || a.cmd.title.length - b.cmd.title.length || a.i - b.i);
  return ranked.slice(0, limit).map((r) => r.cmd);
}

// 命令面板:居中覆盖层(输入框 + 结果列表)
// getCommands() 在每次打开/输入时求值,保证注册表之后追加的命令也能搜到
// 交互:Ctrl+K 开合;↑↓ 循环选择;Enter 执行(先关闭);Esc / 点击遮罩关闭;点击条目执行
// opts.onOpen:打开时回调(renderer 用它关闭帮助手册,保持两个覆盖层互斥)
export function initCommandPalette(getCommands, opts = {}) {
  const overlay = document.createElement('div');
  overlay.className = 'cmdk-overlay';
  overlay.style.display = 'none';

  const panel = document.createElement('div');
  panel.className = 'cmdk-panel';

  const input = document.createElement('input');
  input.className = 'cmdk-input';
  input.placeholder = '搜索命令、工具、示例…(↑↓ 选择,Enter 执行,Esc 关闭)';
  input.spellcheck = false;
  input.autocomplete = 'off';

  const list = document.createElement('div');
  list.className = 'cmdk-list';

  panel.append(input, list);
  overlay.appendChild(panel);
  document.body.appendChild(overlay);

  let items = [];
  let active = 0;

  const isOpen = () => overlay.style.display !== 'none';

  function close() {
    overlay.style.display = 'none';
  }

  function open() {
    if (opts.onOpen) opts.onOpen();
    overlay.style.display = '';
    input.value = '';
    refresh();
    input.focus();
  }

  function refresh() {
    items = filterCommands(getCommands(), input.value);
    active = 0;
    render();
  }

  function render() {
    list.innerHTML = '';
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'cmdk-empty';
      empty.textContent = '无匹配命令';
      list.appendChild(empty);
      return;
    }
    items.forEach((cmd, i) => {
      const row = document.createElement('div');
      row.className = 'cmdk-item' + (i === active ? ' active' : '');

      const title = document.createElement('span');
      title.className = 'cmdk-title';
      title.textContent = cmd.title;

      const kw = document.createElement('span');
      kw.className = 'cmdk-kw';
      kw.textContent = String(cmd.keywords || '').split(/\s+/).filter(Boolean)[0] || '';

      const cat = document.createElement('span');
      cat.className = 'cmdk-cat';
      cat.textContent = cmd.category;

      row.append(title, kw, cat);
      row.addEventListener('mousedown', (e) => e.preventDefault()); // 保持输入框焦点
      row.addEventListener('click', () => run(i));
      row.addEventListener('mousemove', () => {
        if (active !== i) { active = i; render(); }
      });
      list.appendChild(row);
    });
  }

  function scrollActive() {
    const row = list.querySelector('.cmdk-item.active');
    if (row) row.scrollIntoView({ block: 'nearest' });
  }

  function run(i = active) {
    const cmd = items[i];
    if (!cmd) return;
    close(); // 先关闭再执行:命令可能展开手风琴/切换标签/聚焦控件
    cmd.run();
  }

  input.addEventListener('input', refresh);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (items.length) { active = (active + 1) % items.length; render(); scrollActive(); }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (items.length) { active = (active - 1 + items.length) % items.length; render(); scrollActive(); }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      run();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  });

  // 仅点击遮罩(面板之外)关闭
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) close();
  });

  // 全局快捷键:Ctrl+K / Cmd+K 开合(与既有 Ctrl+Z/Y/S/O/E 快捷键无冲突)
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (isOpen()) close();
      else open();
    }
  });

  return { open, close, isOpen };
}
