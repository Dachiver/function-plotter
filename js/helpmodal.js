// 使用手册模态框(F1 / 顶栏「? 帮助」/ 菜单「使用手册」共用入口)
// 布局:顶部搜索框 + ×;左栏分类列表(带条目数)与条目列表;右栏条目内容(html 来自 helpdoc.js,可信本地内容)
// 交互:open() 幂等(已打开时仅聚焦,不重复开关);Esc / 点击遮罩 / × 关闭;↑↓ 选择条目,Enter 展示;
// 与 Ctrl+K 命令面板互斥 —— onOpen 回调由调用方注入(renderer 用它来关闭对方)

import { HELP_SECTIONS, filterHelp } from './helpdoc.js';

export function initHelpModal({ onOpen } = {}) {
  const overlay = document.createElement('div');
  overlay.className = 'help-overlay';
  overlay.style.display = 'none';

  const panel = document.createElement('div');
  panel.className = 'help-panel';

  const top = document.createElement('div');
  top.className = 'help-top';
  const input = document.createElement('input');
  input.className = 'help-search';
  input.placeholder = '搜索手册…(↑↓ 选择,Enter 打开,Esc 关闭)';
  input.spellcheck = false;
  input.autocomplete = 'off';
  const btnClose = document.createElement('button');
  btnClose.className = 'help-close';
  btnClose.textContent = '×';
  btnClose.title = '关闭(Esc)';
  top.append(input, btnClose);

  const body = document.createElement('div');
  body.className = 'help-body';
  const nav = document.createElement('div');
  nav.className = 'help-nav';
  const catList = document.createElement('div');
  catList.className = 'help-cats';
  const entryList = document.createElement('div');
  entryList.className = 'help-entries';
  nav.append(catList, entryList);
  const content = document.createElement('div');
  content.className = 'help-content';
  body.append(nav, content);

  panel.append(top, body);
  overlay.appendChild(panel);
  document.body.appendChild(overlay);

  // 分类列表:按数据首现顺序,附条目数;「全部」为伪分类(selCat = null)
  const cats = [];
  for (const s of HELP_SECTIONS) {
    let c = cats.find((it) => it.name === s.category);
    if (!c) { c = { name: s.category, count: 0 }; cats.push(c); }
    c.count++;
  }

  let selCat = null; // 当前分类(null = 全部)
  let entries = []; // 左栏当前条目(过滤后)
  let active = 0; // 高亮条目下标
  let currentId = null; // 右栏正在展示的条目 id

  const isOpen = () => overlay.style.display !== 'none';

  function close() {
    overlay.style.display = 'none';
  }

  // 幂等打开:已打开时只聚焦搜索框(F1/菜单/按钮多次触发不重复开关)
  function open() {
    if (isOpen()) {
      input.focus();
      return;
    }
    if (onOpen) onOpen();
    overlay.style.display = '';
    input.value = '';
    selCat = null;
    refresh();
    input.focus();
  }

  function currentSections() {
    const q = input.value.trim();
    // 搜索时跨所有分类过滤;无查询时按所选分类过滤
    const base = q || !selCat ? HELP_SECTIONS : HELP_SECTIONS.filter((s) => s.category === selCat);
    return filterHelp(base, q);
  }

  function refresh() {
    entries = currentSections();
    active = 0;
    if (!entries.some((s) => s.id === currentId)) {
      currentId = entries.length ? entries[0].id : null; // 当前条目被过滤掉时跟随第一条
    }
    renderCats();
    renderEntries();
    renderContent();
  }

  function renderCats() {
    catList.innerHTML = '';
    const searching = !!input.value.trim();
    const mk = (name, count, selected) => {
      const row = document.createElement('div');
      row.className = 'help-cat' + (selected ? ' active' : '');
      const label = document.createElement('span');
      label.className = 'help-cat-name';
      label.textContent = name;
      const n = document.createElement('span');
      n.className = 'help-cat-count';
      n.textContent = String(count);
      row.append(label, n);
      row.addEventListener('mousedown', (e) => e.preventDefault()); // 保持搜索框焦点
      row.addEventListener('click', () => {
        selCat = name === '全部' ? null : name;
        refresh();
      });
      catList.appendChild(row);
    };
    mk('全部', HELP_SECTIONS.length, !selCat && !searching);
    if (searching) return; // 搜索跨分类,分类高亮无意义
    for (const c of cats) mk(c.name, c.count, selCat === c.name);
  }

  function renderEntries() {
    entryList.innerHTML = '';
    if (!entries.length) {
      const empty = document.createElement('div');
      empty.className = 'help-empty';
      empty.textContent = '无匹配条目';
      entryList.appendChild(empty);
      return;
    }
    entries.forEach((sec, i) => {
      const row = document.createElement('div');
      row.className = 'help-entry'
        + (i === active ? ' active' : '')
        + (sec.id === currentId ? ' current' : '');
      const title = document.createElement('span');
      title.className = 'help-entry-title';
      title.textContent = sec.title;
      const cat = document.createElement('span');
      cat.className = 'help-entry-cat';
      cat.textContent = sec.category;
      row.append(title, cat);
      row.addEventListener('mousedown', (e) => e.preventDefault());
      row.addEventListener('click', () => {
        active = i;
        currentId = sec.id;
        renderEntries();
        renderContent();
      });
      row.addEventListener('mousemove', () => {
        if (active !== i) { active = i; renderEntries(); }
      });
      entryList.appendChild(row);
    });
  }

  function renderContent() {
    const sec = HELP_SECTIONS.find((s) => s.id === currentId);
    content.innerHTML = '';
    if (!sec) return;
    const head = document.createElement('h3');
    head.className = 'help-content-title';
    head.textContent = sec.title;
    const badge = document.createElement('span');
    badge.className = 'help-content-cat';
    badge.textContent = sec.category;
    head.appendChild(badge);
    const bodyEl = document.createElement('div');
    bodyEl.className = 'help-content-body';
    bodyEl.innerHTML = sec.html; // 可信本地内容(helpdoc.js 静态数据)
    content.append(head, bodyEl);
  }

  function scrollActive() {
    const row = entryList.querySelector('.help-entry.active');
    if (row) row.scrollIntoView({ block: 'nearest' });
  }

  input.addEventListener('input', refresh);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (entries.length) { active = (active + 1) % entries.length; renderEntries(); scrollActive(); }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (entries.length) { active = (active - 1 + entries.length) % entries.length; renderEntries(); scrollActive(); }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (entries[active]) { currentId = entries[active].id; renderEntries(); renderContent(); }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  });

  btnClose.addEventListener('click', close);
  // 仅点击遮罩(面板之外)关闭
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) close();
  });

  // 全局:F1 打开(浏览器环境;Electron 中菜单加速键 F1 经 menu-action → btnHelp 到达同一入口)
  // 焦点不在搜索框时按 Esc 也能关闭(搜索框内的 Esc 已在上方处理)
  document.addEventListener('keydown', (e) => {
    if (e.key === 'F1') {
      e.preventDefault();
      open(); // 幂等:已打开不关闭
    } else if (e.key === 'Escape' && isOpen() && e.target !== input) {
      close();
    }
  });

  return { open, close, isOpen };
}
