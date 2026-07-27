// 入口:状态管理、界面串联、整体调度
import {
  setMath, classifyExpression, compileFunction, compileParametric,
  compilePolar, compilePoint, compileDomain, defineNamedFunction, splitTopLevel,
  injectPlotterFuncs, compileVectorField, compileVectorField3d, projectTo2D, exprToTeX,
  compileComplex, preprocessInput,
} from './expr.js';
import { sceneToPython } from './exportpy.js';
import { buildStandaloneHTML } from './exporthtml.js';
import { functionsToText, textToFunctions } from './textmode.js';
import {
  MAX_FOLDERS, createFolder, renameFolder, dissolveFolder, moveFnToFolder, toggleFolderVisibility,
} from './folders.js';
import { parseCSV } from './csvdata.js';
import { DIST_DEFS, discreteProbSum, quantileBisect, basicStats, histogramBins, DISTRIBUTION_NAMES } from './distributions.js';
import { latexToExpr } from './latex.js';
import { MATH_FUNCS, MATH_CONSTANTS, extractPrefix, suggestCompletions } from './suggest.js';
import { setMath as setFitMath, fitModel, extractFitParams } from './lmfit.js';
import { pointsInRect, simpsonIntegrate } from './roi.js';
import { pushPoint, popPoint, pointsToTSV } from './digitize.js';
import { Plot2D } from './plot2d.js';
import { Plot3D } from './plot3d.js';
import { Keyboard } from './keyboard.js';
import { ParamManager } from './params.js';
import { AnalysisPanel } from './analysis.js';
import { initRecording } from './record.js';
import { initDropdowns } from './dropdown.js';
import { initAccordion } from './accordion.js';
import { initCommandPalette } from './commands.js';
import { initHelpModal } from './helpmodal.js';

setMath(window.math);
setFitMath(window.math);

const COLORS = ['#4fc3f7', '#ff8a65', '#aed581', '#ba68c8', '#fff176', '#f06292', '#4db6ac', '#ffab40'];
const TYPE_BADGE = {
  explicit2d: '2D',
  implicit2d: '隐式 2D',
  parametric2d: '参数 2D',
  polar2d: '极坐标',
  inequality2d: '不等式',
  point2d: '点',
  vectorfield2d: '向量场',
  contour2d: '等值线',
  cobweb: '蛛网图',
  complexmap: '复变',
  namedFunc: '定义',
  explicit3d: '3D',
  implicit3d: '隐式 3D',
  parametric3d: '参数曲线',
  parametricSurface: '参数曲面',
  point3d: '点 3D',
  vectorfield3d: '向量场 3D',
};
const TYPES_2D = ['explicit2d', 'implicit2d', 'parametric2d', 'polar2d', 'inequality2d', 'point2d', 'vectorfield2d', 'contour2d', 'cobweb', 'complexmap'];
// 分类成功反馈(经 exprHint 显示):仅对误判高发类型提示,显式 2D 等无歧义类型不啰嗦
const TYPE_SUCCESS_HINT = {
  explicit3d: '已识别为:3D 曲面 z=f(x,y)(想画隐式曲线请写成 F(x,y)=c,如 x^2+y^2=9)',
  parametric2d: '已识别为:参数曲线(想分别画两条曲线请分开两行输入)',
  parametric3d: '已识别为:3D 参数曲线(想分别画多条曲线请分开两行输入)',
  parametricSurface: '已识别为:参数曲面(想分别画多条曲线请分开两行输入)',
  vectorfield2d: '已识别为:向量场(想分别画两条曲线请分开两行输入)',
  vectorfield3d: '已识别为:3D 向量场(想分别画多条曲线请分开两行输入)',
};

// ---------- DOM ----------
const $ = (id) => document.getElementById(id);
const exprInput = $('exprInput');
const exprError = $('exprError');
const funcListEl = $('funcList');
const canvas2d = $('canvas2d');
const view3d = $('view3d');

// ---------- 状态 ----------
const functions = [];
// 文件夹分组:[{id, name, collapsed}];fn.folderId 指向文件夹 id,null/缺省为未分组
const folders = [];
let nextFnId = 1;
let activeTab = '2d';
let selectedId = null;
// 参数方程的参数范围(全局,对所有参数函数生效);θ 用于极坐标
const PARAM_RANGES_DEFAULT = {
  tMin: -Math.PI, tMax: Math.PI,
  uMin: -Math.PI, uMax: Math.PI,
  vMin: -Math.PI, vMax: Math.PI,
  thMin: 0, thMax: Math.PI * 2,
};
const paramRanges = { ...PARAM_RANGES_DEFAULT };

// 共享作用域:可变参数与命名函数都注入同一个对象,求值闭包按引用读取最新值
const sharedScope = {};
injectPlotterFuncs(sharedScope); // 分段函数 pw 等内置函数
// 命名函数注册表:name → [{ ownerId, named }](栈顶为当前生效定义,支持重定义与删除回退)
const namedFuncs = new Map();

// 3D 截面平面:[{axis:'x'|'y'|'z', text}](text 支持参数表达式,求值在重绘时进行;最多 3 个)
const planes3d = [];
const MAX_PLANES = 3;

// 求值后的平面规格(axis + 数值),供 plot3d 渲染;参数变化时随重绘联动
function evalPlanes() {
  return planes3d.map((p) => ({ axis: p.axis, value: evalBound(p.text) }));
}

function registerNamedFunc(ownerId, named) {
  const stack = namedFuncs.get(named.name) || [];
  stack.push({ ownerId, named });
  namedFuncs.set(named.name, stack);
  defineNamedFunction(named, sharedScope);
  plot2d.defsVersion++; // 采样/场缓存键随定义变化失效
  plot3d.defsVersion++;
}

function unregisterNamedFunc(ownerId, name) {
  const stack = namedFuncs.get(name);
  if (!stack) return;
  const i = stack.findIndex((e) => e.ownerId === ownerId);
  if (i < 0) return;
  stack.splice(i, 1);
  if (stack.length === 0) {
    namedFuncs.delete(name);
    delete sharedScope[name];
  } else {
    defineNamedFunction(stack[stack.length - 1].named, sharedScope);
  }
  plot2d.defsVersion++;
  plot3d.defsVersion++;
}

// 清空全部函数(含命名函数注册与文件夹分组),供演示场景/加载文件/文本模式应用使用
function clearAllFunctions() {
  functions.splice(0);
  folders.splice(0);
  for (const name of namedFuncs.keys()) delete sharedScope[name];
  namedFuncs.clear();
  plot2d.defsVersion++;
  plot3d.defsVersion++;
  selectedId = null;
  plot2d.setMarkers([]);
}

// ---------- 模块 ----------
const plot2d = new Plot2D(canvas2d);
const plot3d = new Plot3D(view3d);
const keyboard = new Keyboard($('keyboard'), () => exprInput);
const analysis = new AnalysisPanel($('infoContent'));
analysis.onAddExpr = (text) => addFunctionWithUndo(text); // 面板「＋」按钮:符号结果加为图像

const debounce = (fn, ms) => {
  let t = null;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
};

// 节流:两次执行间隔 ≥ms;窗口内的调用以最近一次参数排期一次 trailing 兜底(定时器已排期则不再
// 重排——纯防抖在参数动画 16ms 连续触发下会无限重排、永不执行),停止触发后 ms 内必补一次最终执行
const throttle = (fn, ms) => {
  let last = 0;       // 上次实际执行时间戳
  let timer = null;   // trailing 兜底定时器
  let pending = null; // 最近一次调用的参数
  return (...args) => {
    pending = args;
    const remain = ms - (Date.now() - last);
    if (remain <= 0) {
      clearTimeout(timer);
      timer = null;
      last = Date.now();
      fn(...pending);
    } else if (!timer) {
      timer = setTimeout(() => {
        timer = null;
        last = Date.now();
        fn(...pending);
      }, remain);
    }
  };
};

const redrawDraft = throttle(() => {
  plot3d.setPlanes(evalPlanes()); // 平面位置可引用参数,拖动时联动
  plot2d.renderDraftThenFine();
  plot3d.renderDraftThenFine();
}, 50);

// 录制/帧导出期间为 true:参数每帧直接精细渲染,避免 250ms 草稿→精细闪烁
let forceFineRender = false;
function renderFineNow() {
  plot3d.setPlanes(evalPlanes());
  plot2d.render('fine');
  plot3d.rebuild('fine', true); // 隐式场同步采样:录制/帧导出要求确定性
}

const params = new ParamManager($('paramList'), $('paramError'), () => {
  keyboard.setParams(params.getNames());
  if (recCtl) recCtl.refreshParams();
  if (forceFineRender) renderFineNow();
  else redrawDraft();
  scheduleAutosave();
});
params.scope = sharedScope; // 可变参数与命名函数共用同一作用域对象
plot2d.paramScope = sharedScope; // GPU 隐式渲染内联参数值用
// 3D 采样 Worker 重建作用域用:数值参数 + 命名函数定义(闭包无法跨线程,须传源码)
plot3d.fieldScope = { params: sharedScope, defs: namedFuncDefs };
params.onStructuralChange = () => pushUndo(); // 参数增/删前自动快照(restoreState 内会被 suppress)

// 参数动画录制(WebM)与帧序列导出
let recordingNow = false; // WebM 录制中(record.js 经 onRecordingChange 上报,供状态栏显示)
const recCtl = initRecording({
  params,
  canvas2d,
  plot3d,
  getActiveTab: () => activeTab,
  renderFineNow,
  setForceFine: (v) => { forceFineRender = v; },
  onRecordingChange: (on) => { recordingNow = on; updateStatusMode(); },
});

// ---------- 界面组件:下拉菜单 / 手风琴 / 信息面板标签 ----------
initDropdowns();
const sidebarAcc = initAccordion($('sidebar'), 'sidebarAccordion');
const toolsAcc = initAccordion($('toolsAccordion'), 'toolsAccordion');

function setInfoTab(tab) {
  $('btnInfoTabAnalysis').classList.toggle('active', tab === 'analysis');
  $('btnInfoTabData').classList.toggle('active', tab === 'data');
  $('infoTabAnalysis').style.display = tab === 'analysis' ? '' : 'none';
  $('infoTabData').style.display = tab === 'data' ? '' : 'none';
}
$('btnInfoTabAnalysis').addEventListener('click', () => setInfoTab('analysis'));
$('btnInfoTabData').addEventListener('click', () => setInfoTab('data'));

// ---------- 状态栏 ----------
let casPendingCount = 0; // 进行中的 CAS 请求数(>0 时状态栏提示「符号计算中…」)
// 汇总当前模式提示:追踪/斜率场/区域选择/数字化打点/录制(在各开关的事件处理内调用)
function updateStatusMode() {
  const parts = [];
  if (casPendingCount > 0) parts.push('符号计算中…');
  if ($('chkTrace').checked) parts.push('追踪中');
  if (slopeFieldOv) parts.push('斜率场:点击画布添加解曲线');
  if (roiMode) parts.push('区域选择中');
  if (digitizeMode) parts.push('数字化打点中');
  if (recordingNow) parts.push('录制中');
  $('statusMode').textContent = parts.join(' | ');
}

// 左区:鼠标悬停画布的实时数据坐标(离开画布清空)
plot2d.onMouseMove = (x, y) => {
  const el = $('statusCoords');
  if (x == null) { el.textContent = ''; return; }
  const f = (v) => Number(v.toPrecision(6)).toString();
  el.textContent = `x: ${f(x)}  y: ${f(y)}`;
};

// 右区:CAS 引擎状态,由主进程推送(starting|ready|unavailable)实时更新
function setCasStatus(state) {
  const text = {
    starting: '符号计算:启动中…',
    ready: '符号计算:就绪',
    unavailable: '符号计算:不可用(绘图不受影响)',
  }[state];
  if (text) $('statusCas').textContent = text;
  $('btnCasRetry').style.display = state === 'unavailable' ? '' : 'none'; // 重试入口仅不可用时显示
}
setCasStatus('starting');
window.cas.onStatus(setCasStatus);
window.cas.status().then(setCasStatus);

// 手动重试:主进程重置 gaveUp 并重启 Python worker,结果状态经 onStatus 推送与 retry 返回值同步
$('btnCasRetry').addEventListener('click', async () => {
  const btn = $('btnCasRetry');
  btn.disabled = true;
  btn.textContent = '重试中…';
  try {
    setCasStatus(await window.cas.retry());
  } catch (e) {
    console.warn('[cas] 重试失败', e);
    setCasStatus('unavailable');
  } finally {
    btn.disabled = false;
    btn.textContent = '重试';
  }
});

// ---------- 重绘 ----------
function redraw() {
  const withRanges = (f) => ({ ...f, paramRanges });
  plot2d.setFunctions(functions.filter((f) => TYPES_2D.includes(f.type)).map(withRanges));
  // 3D 页签不可见时跳过精细重建(setFunctions 内部即 rebuild);切回 3D 页签时 setTab→redraw 会补一次,
  // 添加 3D 表达式会先 setTab('3d') 再 redraw(见 addFunction),不受影响
  if (activeTab === '3d') {
    plot3d.setFunctions(functions.filter((f) => !TYPES_2D.includes(f.type)).map(withRanges));
  }
}

// ---------- 函数列表 ----------
// 表达式 → LaTeX(mathjs toTex;失败时调用方回退为纯文本)
function exprToLatex(expr) {
  const tex = (s) => window.math.parse(s).toTex();
  const body = expr.replace(/\{[^{}]+\}/g, '').trim(); // 去掉定义域后缀
  const parts = splitTopLevel(body);
  if (parts.length > 1) return parts.map(tex).join(',\\; ');
  // 找顶层关系符(= < > ≤ ≥)
  let depth = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (depth === 0 && (ch === '<' || ch === '>' || ch === '=')) {
      let op = ch;
      let end = i + 1;
      if ((ch === '<' || ch === '>') && body[i + 1] === '=') { op += '='; end = i + 2; }
      const opTex = { '<': '<', '>': '>', '<=': '\\leq', '>=': '\\geq', '=': '=' }[op];
      return `${tex(body.slice(0, i).trim())} ${opTex} ${tex(body.slice(end).trim())}`;
    }
  }
  return tex(body);
}

function renderFuncList() {
  funcListEl.innerHTML = '';
  // 全隐/全显为切换按钮,文案固定(index.html),不再随状态动态改写
  if (functions.length === 0 && folders.length === 0) {
    funcListEl.innerHTML = '<p class="muted">暂无函数,请在上方添加</p>';
    refreshFnSelects();
    scheduleAutosave();
    return;
  }
  // 分组:folderId 指向现存文件夹的归入该文件夹;失效引用按未分组处理
  const folderById = new Map(folders.map((fd) => [fd.id, fd]));
  const members = new Map(); // folderId → fn[](按 functions 数组序)
  for (const fn of functions) {
    if (fn.folderId != null && folderById.has(fn.folderId)) {
      const arr = members.get(fn.folderId) || [];
      arr.push(fn);
      members.set(fn.folderId, arr);
    }
  }
  // 未分组项与文件夹块按「首个成员在 functions 中的位置」交错排列;空文件夹排在末尾
  const renderedFolders = new Set();
  for (const fn of functions) {
    if (fn.folderId != null && folderById.has(fn.folderId)) {
      if (renderedFolders.has(fn.folderId)) continue;
      renderedFolders.add(fn.folderId);
      funcListEl.appendChild(createFolderBlock(folderById.get(fn.folderId), members.get(fn.folderId)));
    } else {
      funcListEl.appendChild(createFnItem(fn));
    }
  }
  for (const fd of folders) {
    if (!renderedFolders.has(fd.id)) funcListEl.appendChild(createFolderBlock(fd, []));
  }
  refreshFnSelects();
  scheduleAutosave();
}

// 文件夹块:折叠箭头 + 名称(点击行内重命名) + 成员数 + 整夹显示/隐藏 + 解散(成员移出,不删除)
// 折叠只是列表视觉状态,不影响成员函数的图像显示
function createFolderBlock(folder, fns) {
  const wrap = document.createElement('div');
  wrap.className = 'folder-block';

  const head = document.createElement('div');
  head.className = 'folder-head';

  const arrow = document.createElement('button');
  arrow.className = 'btn small folder-arrow';
  arrow.textContent = folder.collapsed ? '▸' : '▾';
  arrow.title = folder.collapsed ? '展开(仅影响列表显示)' : '折叠(仅影响列表显示)';
  arrow.addEventListener('click', () => {
    folder.collapsed = !folder.collapsed;
    renderFuncList();
  });

  const name = document.createElement('span');
  name.className = 'folder-name';
  name.textContent = folder.name;
  name.title = '点击重命名:' + folder.name;
  name.addEventListener('click', () => startRenameFolder(folder, name));

  const count = document.createElement('span');
  count.className = 'folder-count muted';
  count.textContent = `(${fns.length})`;

  const btnToggle = document.createElement('button');
  btnToggle.className = 'btn small';
  btnToggle.textContent = fns.some((f) => !f.visible) ? '显示' : '隐藏';
  btnToggle.title = '显示/隐藏本文件夹全部函数(影响图像显示)';
  btnToggle.addEventListener('click', () => {
    toggleFolderVisibility(functions, folder.id);
    renderFuncList();
    redraw();
  });

  const btnDel = document.createElement('button');
  btnDel.className = 'btn small';
  btnDel.textContent = '解散';
  btnDel.title = '解散文件夹:成员函数移出为未分组(不删除函数,可撤销)';
  btnDel.addEventListener('click', () => {
    pushUndo();
    dissolveFolder(folders, functions, folder.id);
    renderFuncList();
  });

  head.append(arrow, name, count, btnToggle, btnDel);
  wrap.appendChild(head);
  if (!folder.collapsed) {
    for (const fn of fns) wrap.appendChild(createFnItem(fn));
  }
  return wrap;
}

// 点击文件夹名进入行内重命名;Enter/blur 提交,Escape 取消(与表达式行内编辑同一交互)
function startRenameFolder(folder, label) {
  if (label.dataset.editing) return;
  label.dataset.editing = '1';
  const input = document.createElement('input');
  input.className = 'func-edit-input';
  input.value = folder.name;
  input.spellcheck = false;
  input.maxLength = 40;
  label.replaceWith(input);
  input.focus();
  input.select();
  let committed = false;
  const commit = (ok) => {
    if (committed) return;
    committed = true;
    const text = input.value.trim();
    if (ok && text && text !== folder.name) {
      pushUndo();
      renameFolder(folders, folder.id, text);
    }
    renderFuncList(); // 无论成功与否都退出编辑态
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation(); // 不触发全局 Delete/Ctrl+Z 等快捷键
    if (e.key === 'Enter') commit(true);
    else if (e.key === 'Escape') commit(false);
  });
  input.addEventListener('blur', () => commit(true));
}

// 函数列表单项:色点 + 表达式(点击编辑) + 类型徽章 + 分析/CAS/复制/TeX/显隐/移至/删除
function createFnItem(fn) {
    const item = document.createElement('div');
    item.className = 'func-item' + (fn.visible ? '' : ' hidden-func');

    const dot = document.createElement('span');
    dot.className = 'color-dot';
    dot.style.background = fn.color;

    const label = document.createElement('span');
    label.className = 'func-expr';
    label.title = '点击编辑:' + fn.expr;
    try {
      window.katex.render(exprToLatex(fn.expr), label, { throwOnError: true });
    } catch {
      label.textContent = fn.expr; // 无法排版时回退纯文本
    }
    label.addEventListener('click', () => startEditLabel(fn, label));

    const badge = document.createElement('span');
    badge.className = 'type-badge';
    badge.textContent = TYPE_BADGE[fn.type];

    const btnAnalyze = document.createElement('button');
    btnAnalyze.className = 'btn small';
    btnAnalyze.textContent = '分析';
    btnAnalyze.addEventListener('click', () => analyzeFn(fn));

    const btnCas = document.createElement('button');
    btnCas.className = 'btn small';
    btnCas.textContent = 'CAS';
    btnCas.title = '通用符号运算:化简/展开/因式分解/求解/极限/不定积分/n阶导数';
    btnCas.addEventListener('click', () => {
      selectedId = fn.id;
      analysis.casMenu(fn, params.scope, plot2d.getView(), { definitions: namedFuncDefs() });
    });

    const btnDup = document.createElement('button');
    btnDup.className = 'btn small';
    btnDup.textContent = '复制';
    btnDup.title = '以此表达式新建一条';
    btnDup.addEventListener('click', () => {
      pushUndo();
      if (!addFunction(fn.expr)) undoStack.pop(); // 添加失败不留无效快照
    });

    const btnTex = document.createElement('button');
    btnTex.className = 'btn small';
    btnTex.textContent = 'TeX';
    btnTex.title = '复制该表达式的 LaTeX 代码到剪贴板';
    btnTex.addEventListener('click', async () => {
      const texStr = exprToTeX(fn.expr, fn.type, window.math);
      try {
        await navigator.clipboard.writeText(texStr);
        analysis.showMessage('已复制 LaTeX:' + texStr.slice(0, 80));
      } catch {
        analysis.showMessage('复制失败,LaTeX 为:' + texStr);
      }
    });

    const btnToggle = document.createElement('button');
    btnToggle.className = 'btn small';
    btnToggle.textContent = fn.visible ? '隐藏' : '显示';
    btnToggle.addEventListener('click', () => {
      fn.visible = !fn.visible;
      renderFuncList();
      redraw();
    });

    const btnDel = document.createElement('button');
    btnDel.className = 'btn small';
    btnDel.textContent = '删除';
    btnDel.addEventListener('click', () => {
      pushUndo();
      const i = functions.indexOf(fn);
      if (i >= 0) functions.splice(i, 1);
      if (fn.namedName) unregisterNamedFunc(fn.id, fn.namedName);
      if (selectedId === fn.id) {
        selectedId = null;
        plot2d.setMarkers([]);
      }
      renderFuncList();
      redraw();
    });

    item.append(dot, label, badge, btnAnalyze, btnCas, btnDup, btnTex, btnToggle);
    // 移至文件夹下拉(存在文件夹时才显示)
    if (folders.length > 0) {
      const moveSel = document.createElement('select');
      moveSel.className = 'folder-move';
      moveSel.title = '移至文件夹';
      const optNone = document.createElement('option');
      optNone.value = '';
      optNone.textContent = '未分组';
      moveSel.appendChild(optNone);
      for (const fd of folders) {
        const opt = document.createElement('option');
        opt.value = fd.id;
        opt.textContent = fd.name;
        moveSel.appendChild(opt);
      }
      moveSel.value = fn.folderId != null && folders.some((fd) => fd.id === fn.folderId)
        ? String(fn.folderId) : '';
      moveSel.addEventListener('change', () => {
        pushUndo();
        const fid = moveSel.value === '' ? null : Number(moveSel.value);
        moveFnToFolder(fn, fid, folders);
        renderFuncList();
      });
      item.appendChild(moveSel);
    }
    item.appendChild(btnDel);
    return item;
}

// 点击列表中的表达式进入行内编辑;Enter/blur 提交,Escape 取消
// 编辑失败:不退出编辑态、保留已输入文本,错误就地显示在列表项旁(不写主输入区 exprError)
function startEditLabel(fn, label) {
  if (label.dataset.editing) return;
  label.dataset.editing = '1';
  const input = document.createElement('input');
  input.className = 'func-edit-input';
  input.value = fn.expr;
  input.spellcheck = false;
  label.replaceWith(input);
  input.focus();
  input.select();
  // 就地错误提示:失败时插到列表项下方,成功/取消随列表重渲染消失
  const errEl = document.createElement('div');
  errEl.className = 'func-edit-error';
  let committed = false;
  const commit = (ok) => {
    if (committed) return;
    const text = input.value.trim();
    if (ok && text && text !== fn.expr) {
      const err = editFunction(fn, text);
      if (err) {
        errEl.textContent = err;
        if (!errEl.isConnected) input.closest('.func-item').after(errEl);
        input.focus(); // blur 触发的失败提交会把焦点还给输入框,便于就地改错;Esc 仍可取消
        return; // 不置 committed:留在编辑态,可修正后再次提交
      }
    }
    committed = true;
    errEl.remove();
    renderFuncList(); // 成功或取消:退出编辑态
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation(); // 不触发全局 Delete/Ctrl+Z 等快捷键
    if (e.key === 'Enter') commit(true);
    else if (e.key === 'Escape') commit(false);
  });
  input.addEventListener('blur', () => commit(true));
}

// ---------- 添加/编辑函数 ----------
// 按分类结果填充 fn 的求值器/定义域/命名函数注册(addFunction 与 editFunction 共用)
function applyClassification(fn, cls) {
  if (cls.named) {
    fn.namedName = cls.named.name;
    registerNamedFunc(fn.id, cls.named);
  }
  if (cls.domains) fn.mask = compileDomain(cls.domains, sharedScope);
  if (cls.type === 'point2d' || cls.type === 'point3d') {
    fn.coordEval = compilePoint(cls.coords, sharedScope);
    fn.pointName = cls.pointName;
  } else if (cls.type === 'polar2d') {
    fn.eval = compilePolar(cls.lhs, sharedScope);
  } else if (cls.type === 'inequality2d') {
    fn.eval = compileFunction(cls.lhs, cls.rhs, sharedScope);
    fn.op = cls.op;
  } else if (cls.type === 'vectorfield2d') {
    fn.eval = compileVectorField(cls.parts, sharedScope);
  } else if (cls.type === 'vectorfield3d') {
    fn.eval = compileVectorField3d(cls.parts, sharedScope);
  } else if (cls.type === 'contour2d') {
    fn.eval = compileFunction(cls.lhs, null, sharedScope);
    // 显式高度可含可变参数,复用点坐标编译(每次绘制时求值,随参数联动)
    if (cls.levels) fn.contourLevels = compilePoint(cls.levels, sharedScope);
  } else if (cls.type === 'cobweb') {
    fn.eval = compileFunction(cls.lhs, null, sharedScope);
    // 初值与迭代次数可含可变参数,复用点坐标编译(每次绘制时求值,随滑块联动)
    fn.iterInit = compilePoint([cls.x0, cls.steps], sharedScope);
  } else if (cls.type === 'complexmap') {
    fn.eval = compileComplex(cls.lhs, sharedScope);
    fn.csrc = cls.lhs; // f(z) 函数体源码,供 GPU 域着色生成 GLSL(参数值在绘制时内联)
  } else if (cls.parts) {
    fn.eval = compileParametric(cls.parts, sharedScope);
  } else {
    fn.eval = compileFunction(cls.lhs, cls.rhs, sharedScope);
  }
  // 隐式/不等式:保存 F=lhs-rhs 源码,供 GPU 渲染生成 GLSL(参数值在绘制时内联)
  if (cls.type === 'implicit2d' || cls.type === 'inequality2d') {
    fn.Fsrc = `(${cls.lhs})-(${cls.rhs})`;
  } else if (cls.type === 'implicit3d') {
    fn.implicit3d = { lhs: cls.lhs, rhs: cls.rhs }; // 采样 Worker 用源码(求值闭包无法跨线程)
  }
}

function addFunction(text) {
  // 提交前先自动纠错(**→^、ln(→log(、全角→半角等),见 expr.js preprocessInput)
  const pre = preprocessInput(text);
  const cls = classifyExpression(pre.text, params.getNames(), [...namedFuncs.keys()]);
  if (cls.error) {
    showExprError(cls.error);
    return false;
  }
  exprError.textContent = '';
  const fn = {
    id: nextFnId++,
    expr: pre.text.trim(),
    type: cls.type,
    color: COLORS[functions.length % COLORS.length],
    visible: true,
  };
  applyClassification(fn, cls);
  functions.push(fn);
  exprInput.value = '';
  // 纯函数定义(如 f(t)=t^2)不绘图,留在当前标签页
  if (fn.type !== 'namedFunc') setTab(TYPES_2D.includes(fn.type) ? '2d' : '3d');
  renderFuncList();
  redraw();
  // 成功反馈:自动纠错说明 + 易误判类型的识别提示;恢复存档(suppressUndo)等批量场景不打扰
  if (!suppressUndo) {
    const hints = [...pre.fixes];
    if (TYPE_SUCCESS_HINT[cls.type]) hints.push(TYPE_SUCCESS_HINT[cls.type]);
    if (hints.length) showExprHint(hints.join(';'));
  }
  return true;
}

// 编辑已有函数的表达式(保留 id 与颜色);返回错误消息,成功返回 null
function editFunction(fn, text) {
  // 与添加路径同一套自动纠错(preprocessInput)
  const pre = preprocessInput(text);
  const cls = classifyExpression(pre.text, params.getNames(), [...namedFuncs.keys()]);
  if (cls.error) return cls.error;
  pushUndo(); // 校验通过、修改前快照
  if (fn.namedName) unregisterNamedFunc(fn.id, fn.namedName);
  // 清掉旧求值器,避免类型变化后残留
  delete fn.namedName;
  delete fn.mask;
  delete fn.eval;
  delete fn.coordEval;
  delete fn.pointName;
  delete fn.op;
  delete fn.implicit3d;
  delete fn.contourLevels;
  delete fn.iterInit;
  delete fn.csrc;
  fn.expr = pre.text.trim();
  fn.type = cls.type;
  applyClassification(fn, cls);
  renderFuncList();
  redraw();
  if (pre.fixes.length) showExprHint(pre.fixes.join(';')); // 自动纠错说明(主输入区提示条)
  return null;
}

// 添加(带撤销快照;失败不留无效快照)
function addFunctionWithUndo(text) {
  pushUndo();
  if (!addFunction(text)) undoStack.pop();
}

// ---------- LaTeX 粘贴转换与输入自动补全 ----------
const exprHint = $('exprHint');
// exprHint(提示)与 exprError(报错)分工:实时校验只写报错;提交自动纠错与分类反馈写提示
// 优先级:报错优先于提示——写报错时清提示;提示数秒后自动消失,或在下次输入时清除
let exprHintTimer = null;
function showExprHint(text, ms = 4000) {
  clearTimeout(exprHintTimer);
  exprHintTimer = null;
  exprHint.textContent = text || '';
  if (text) exprHintTimer = setTimeout(() => { exprHint.textContent = ''; }, ms);
}
function showExprError(text) {
  exprError.textContent = text || '';
  if (text) showExprHint(''); // 报错优先于提示
}
// 粘贴含反斜杠的文本时尝试 LaTeX 转换;转换失败(含未支持命令)则原样粘贴
exprInput.addEventListener('paste', (e) => {
  const pasted = (e.clipboardData || window.clipboardData).getData('text') || '';
  if (!pasted.includes('\\')) return; // 普通文本走默认粘贴
  e.preventDefault();
  const r = latexToExpr(pasted);
  const text = r.ok ? r.text : pasted;
  const start = exprInput.selectionStart ?? exprInput.value.length;
  const end = exprInput.selectionEnd ?? start;
  exprInput.setRangeText(text, start, end, 'end');
  exprInput.dispatchEvent(new Event('input', { bubbles: true }));
  if (r.ok && r.changed) showExprHint('已从 LaTeX 转换');
});

// 自动补全下拉:内置函数 + 分布函数 + pw/contour/iter + 常量 + 用户命名函数 + 滑块参数
const PLOTTER_WORDS = ['pw', 'contour', 'iter'];
const SUGGEST_MAX = 12;
const suggestBox = document.createElement('div');
suggestBox.className = 'suggest-box';
suggestBox.style.display = 'none';
exprInput.closest('.expr-row').appendChild(suggestBox);
let suggestItems = [];
let suggestActive = 0;
let suggestPrefix = '';

function hideSuggest() {
  suggestBox.style.display = 'none';
  suggestItems = [];
}

function updateSuggest() {
  const caret = exprInput.selectionStart ?? exprInput.value.length;
  suggestPrefix = extractPrefix(exprInput.value.slice(0, caret));
  if (!suggestPrefix) { hideSuggest(); return; }
  // 多取一条判断是否超上限:单字符前缀匹配过多时不弹(噪音大)
  let items = suggestCompletions(suggestPrefix, [
    MATH_FUNCS, DISTRIBUTION_NAMES, PLOTTER_WORDS, MATH_CONSTANTS,
    [...namedFuncs.keys()], params.getNames(),
  ], SUGGEST_MAX + 1);
  if (suggestPrefix.length === 1 && items.length > SUGGEST_MAX) { hideSuggest(); return; }
  items = items.slice(0, SUGGEST_MAX);
  if (!items.length) { hideSuggest(); return; }
  suggestItems = items;
  suggestActive = 0;
  renderSuggest();
}

function renderSuggest() {
  suggestBox.innerHTML = '';
  suggestItems.forEach((name, i) => {
    const item = document.createElement('div');
    item.className = `suggest-item${i === suggestActive ? ' active' : ''}`;
    item.textContent = name;
    item.addEventListener('mousedown', (e) => e.preventDefault()); // 保持输入框焦点
    item.addEventListener('click', () => acceptSuggest(i));
    suggestBox.appendChild(item);
  });
  suggestBox.style.display = 'block';
}

// 接受补全:常量与滑块参数直接插入,函数名补 '('
function acceptSuggest(i = suggestActive) {
  const name = suggestItems[i];
  if (!name) return;
  const caret = exprInput.selectionStart ?? exprInput.value.length;
  const bare = MATH_CONSTANTS.includes(name) || params.getNames().includes(name);
  exprInput.setRangeText(bare ? name : `${name}(`, caret - suggestPrefix.length, caret, 'end');
  hideSuggest();
  exprInput.focus();
  exprInput.dispatchEvent(new Event('input', { bubbles: true }));
}

// 须在下方 Enter 提交监听之前注册:下拉打开时 Enter/Tab 只接受补全,不触发添加
exprInput.addEventListener('keydown', (e) => {
  if (suggestBox.style.display === 'none') return;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    suggestActive = (suggestActive + 1) % suggestItems.length;
    renderSuggest();
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    suggestActive = (suggestActive - 1 + suggestItems.length) % suggestItems.length;
    renderSuggest();
  } else if (e.key === 'Enter' || e.key === 'Tab') {
    e.preventDefault();
    e.stopImmediatePropagation();
    acceptSuggest();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    e.stopImmediatePropagation();
    hideSuggest();
  }
});
exprInput.addEventListener('input', updateSuggest);
exprInput.addEventListener('keyup', (e) => {
  if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) updateSuggest();
});
exprInput.addEventListener('click', updateSuggest); // 鼠标移动光标后按新位置重算前缀
exprInput.addEventListener('blur', hideSuggest);

$('btnAdd').addEventListener('click', () => addFunctionWithUndo(exprInput.value));
exprInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') addFunctionWithUndo(exprInput.value);
});
// 实时校验:输入防抖 300ms 后跑 preprocessInput + classifyExpression(只校验不添加);
// 失败把错误显示到 exprError,合法或为空则清除;Enter/「添加」提交的即时报错路径保留(见 addFunction)
const validateExprLive = debounce(() => {
  const text = exprInput.value.trim();
  if (!text) { showExprError(''); return; }
  const cls = classifyExpression(preprocessInput(text).text, params.getNames(), [...namedFuncs.keys()]);
  showExprError(cls.error || '');
}, 300);
exprInput.addEventListener('input', () => {
  showExprHint(''); // 提示在下次输入时清除
  validateExprLive();
});

// 函数列表头部:新建文件夹、全显/全隐、清空
$('btnNewFolder').addEventListener('click', () => {
  pushUndo();
  const folder = createFolder(folders);
  if (!folder) { // 已达上限,不留无效快照
    undoStack.pop();
    analysis.showMessage(`文件夹数量已达上限(${MAX_FOLDERS} 个)`);
    return;
  }
  renderFuncList();
});
$('btnToggleAll').addEventListener('click', () => {
  const showAll = functions.some((f) => !f.visible);
  for (const f of functions) f.visible = showAll;
  renderFuncList();
  redraw();
});
$('btnClearAll').addEventListener('click', () => {
  if (functions.length === 0 && folders.length === 0) return;
  pushUndo();
  clearAllFunctions();
  renderFuncList();
  redraw();
});

// ---------- 文本模式:以纯文本批量查看/编辑全部表达式 ----------
// 序列化/解析逻辑在 textmode.js(纯逻辑);行首 # 表示隐藏,空行忽略
let textMode = false;
function setTextMode(on) {
  textMode = on;
  $('btnTextMode').textContent = on ? '列表模式' : '文本模式';
  funcListEl.style.display = on ? 'none' : '';
  $('textModePanel').style.display = on ? '' : 'none';
  if (on) {
    $('tmText').value = functionsToText(functions);
    $('tmErrors').textContent = '';
    $('tmReplaceStatus').textContent = '';
    $('tmText').focus();
  }
}
$('btnTextMode').addEventListener('click', () => setTextMode(!textMode));
$('btnTmCancel').addEventListener('click', () => setTextMode(false)); // 放弃未应用的修改

// 查找替换:纯字符串替换(大小写敏感),只作用于文本框内容
$('btnTmReplaceAll').addEventListener('click', () => {
  const find = $('tmFind').value;
  const status = $('tmReplaceStatus');
  if (!find) { status.textContent = ''; return; }
  const ta = $('tmText');
  const count = ta.value.split(find).length - 1;
  ta.value = ta.value.replaceAll(find, $('tmReplace').value);
  status.textContent = `已替换 ${count} 处`;
});

// 应用:逐行校验(模拟从零构建,命名函数按行序生效);有错则全部列出并中止,保留文本框内容
$('btnTmApply').addEventListener('click', () => {
  const simNames = []; // 校验时按行序收集命名函数,避免依赖即将被清空的注册表
  const { entries, errors } = textToFunctions($('tmText').value, (expr) => {
    const cls = classifyExpression(expr, params.getNames(), simNames);
    if (cls.error) return cls.error;
    if (cls.named) simNames.push(cls.named.name);
    return null;
  });
  const errEl = $('tmErrors');
  errEl.innerHTML = '';
  if (errors.length) {
    for (const e of errors) {
      const div = document.createElement('div');
      div.textContent = `第 ${e.line} 行:${e.message}`;
      errEl.appendChild(div);
    }
    return;
  }
  // 数量一致时按原索引保留颜色,否则按新表达式自动分配
  const colors = entries.length === functions.length ? functions.map((f) => f.color) : null;
  pushUndo(); // 整个应用一次快照,可一步撤销
  clearAllFunctions();
  entries.forEach((entry, i) => {
    if (!addFunction(entry.expr)) return; // 已预先校验,理论上不会失败
    const fn = functions[functions.length - 1];
    fn.visible = !entry.hidden;
    if (colors) fn.color = colors[i];
  });
  renderFuncList();
  redraw();
  setTextMode(false);
});

// ---------- 示例库 ----------
// settings 可带 paramRanges 字段(tMin/tMax/thMin/thMax)与 polarGrid,加载时一并应用;
// params 字段([{name,min,max,value}])在添加表达式前创建滑块参数(供表达式引用)
const EXAMPLES = [
  { name: '三叶玫瑰线 r=cos(3θ)', exprs: ['r=cos(3*θ)'], settings: { polarGrid: true } },
  { name: '心形线 r=1+sin(θ)', exprs: ['r=1+sin(θ)'], settings: { polarGrid: true } },
  { name: '阿基米德螺线 r=θ/2', exprs: ['r=θ/2{θ>0}'], settings: { polarGrid: true, thMin: 0, thMax: 6 * Math.PI } },
  { name: '蝴蝶曲线(超越)', exprs: ['r=e^sin(θ)-2*cos(4*θ)+sin((2*θ-pi)/24)^5'], settings: { polarGrid: true, thMin: 0, thMax: 12 * Math.PI } },
  { name: '星形线(参数)', exprs: ['cos(t)^3, sin(t)^3'] },
  { name: '摆线(参数)', exprs: ['t-sin(t), 1-cos(t)'], settings: { tMin: -2 * Math.PI, tMax: 2 * Math.PI } },
  { name: '李萨如 3:2', exprs: ['sin(3*t), sin(2*t)'], settings: { tMin: 0, tMax: 2 * Math.PI } },
  { name: '笛卡尔叶形线(隐式)', exprs: ['x^3+y^3=3*x*y'] },
  { name: '圆与渐开线', exprs: ['x^2+y^2=4', 'cos(t)+t*sin(t), sin(t)-t*cos(t)'], settings: { tMin: 0, tMax: 4 * Math.PI } },
  { name: '分段函数 pw', exprs: ['pw(x<0, x^2, x)'] },
  { name: '向量场(-y, x) 旋转场', exprs: ['(-y, x)'] },
  { name: '向量场(x, -y) 鞍点场', exprs: ['(x, -y)'] },
  { name: '等值线 contour(x²-y²)', exprs: ['contour(x^2-y^2)'] },
  { name: '蛛网图 iter(cos(x)) 余弦迭代', exprs: ['iter(cos(x), 0.5, 30)'] },
  { name: '复变域着色 f(z)=z²-1', exprs: ['f(z)=z^2-1'] },
  { name: '复变域着色 f(z)=(z²-1)/(z²+1)', exprs: ['f(z)=(z^2-1)/(z^2+1)'] },
  { name: '复变域着色 f(z)=sin(z)', exprs: ['f(z)=sin(z)'] },
  { name: 'Logistic 映射蛛网图(参数 r)', exprs: ['iter(r*x*(1-x), 0.2, 80)'], settings: { params: [{ name: 'r', min: 0, max: 4, value: 2.8 }] } },
  { name: '向量场 3D(-y, x, 0) 绕 z 轴', exprs: ['(-y, x, 0)'] },
  { name: '双曲抛物面 z=x²-y²', exprs: ['x^2-y^2'] },
  { name: '马鞍面等高线(3D)', exprs: ['x^2-y^2'], settings: { contours3d: true } },
  { name: '抛物面与切点(3D)', exprs: ['x^2+y^2', '(1, 1, 2)'] },
  { name: '波纹面(3D)', exprs: ['sin(sqrt(x^2+y^2))'] },
  { name: '圆环面(参数曲面)', exprs: ['(3+cos(v))*cos(u), (3+cos(v))*sin(u), sin(v)'] },
  { name: '螺旋线(3D)', exprs: ['cos(t), sin(t), t/3'], settings: { tMin: -4 * Math.PI, tMax: 4 * Math.PI } },
];

function loadExample(ex) {
  pushUndo(); // 整体加载一次快照,可一步撤销
  const s = ex.settings || {};
  // 滑块参数须在表达式之前创建(分类校验需要参数名);已存在同名参数时跳过
  if (Array.isArray(s.params)) {
    for (const p of s.params) {
      if (!params.getNames().includes(p.name)) params.add(p.name, p.min, p.max, p.value);
    }
    keyboard.setParams(params.getNames());
  }
  for (const e of ex.exprs) addFunction(e);
  for (const k of ['tMin', 'tMax', 'thMin', 'thMax']) {
    if (Number.isFinite(s[k])) paramRanges[k] = s[k];
  }
  if (s.polarGrid != null) {
    plot2d.polarGrid = !!s.polarGrid;
    $('chkPolarGrid').checked = plot2d.polarGrid;
  }
  if (s.contours3d != null) {
    plot3d.showContours = !!s.contours3d;
    $('chkContours').checked = plot3d.showContours;
  }
  syncRangeInputs();
  redraw();
}

{
  const sel = $('exampleSel');
  for (const ex of EXAMPLES) {
    const opt = document.createElement('option');
    opt.textContent = ex.name;
    sel.appendChild(opt);
  }
  $('btnExample').addEventListener('click', () => loadExample(EXAMPLES[sel.selectedIndex]));
}

// ---------- 标签页 ----------
function setTab(tab) {
  activeTab = tab;
  $('tab2d').classList.toggle('active', tab === '2d');
  $('tab3d').classList.toggle('active', tab === '3d');
  canvas2d.style.display = tab === '2d' ? 'block' : 'none';
  view3d.style.display = tab === '3d' ? 'block' : 'none';
  $('cornerControls').style.display = tab === '2d' ? '' : 'none'; // 角部缩放按钮仅 2D 有效
  redraw();
  syncRangeInputs();
}
$('tab2d').addEventListener('click', () => setTab('2d'));
$('tab3d').addEventListener('click', () => setTab('3d'));

// ---------- 坐标范围 ----------
const rangeIds = ['rangeXMin', 'rangeXMax', 'rangeYMin', 'rangeYMax', 'rangeZMin', 'rangeZMax'];
const paramRangeIds = ['rangeTMin', 'rangeTMax', 'rangeUMin', 'rangeUMax', 'rangeVMin', 'rangeVMax', 'rangeThMin', 'rangeThMax'];

function syncRangeInputs() {
  const src = activeTab === '2d' ? plot2d.getView() : plot3d.ranges;
  const vals = {
    xMin: src.xMin, xMax: src.xMax,
    yMin: src.yMin, yMax: src.yMax,
    zMin: src.zMin ?? -10, zMax: src.zMax ?? 10,
    ...paramRanges,
  };
  for (const id of [...rangeIds, ...paramRangeIds]) {
    const key = id.replace(/^range/, '');
    const k = key[0].toLowerCase() + key.slice(1);
    $(id).value = Number(Number(vals[k]).toPrecision(8));
  }
}

plot2d.onViewChange = () => {
  syncRangeInputs();
  scheduleAutosave();
};

$('btnApplyRange').addEventListener('click', () => {
  const vals = {};
  for (const id of [...rangeIds, ...paramRangeIds]) {
    const v = parseFloat($(id).value);
    if (!Number.isFinite(v)) return;
    vals[id] = v;
  }
  if (vals.rangeXMin >= vals.rangeXMax || vals.rangeYMin >= vals.rangeYMax) return;
  if (vals.rangeTMin >= vals.rangeTMax || vals.rangeUMin >= vals.rangeUMax || vals.rangeVMin >= vals.rangeVMax) return;
  if (vals.rangeThMin >= vals.rangeThMax) return;
  // 参数方程范围
  paramRanges.tMin = vals.rangeTMin;
  paramRanges.tMax = vals.rangeTMax;
  paramRanges.uMin = vals.rangeUMin;
  paramRanges.uMax = vals.rangeUMax;
  paramRanges.vMin = vals.rangeVMin;
  paramRanges.vMax = vals.rangeVMax;
  paramRanges.thMin = vals.rangeThMin;
  paramRanges.thMax = vals.rangeThMax;
  if (activeTab === '2d') {
    plot2d.setView({
      xMin: vals.rangeXMin, xMax: vals.rangeXMax,
      yMin: vals.rangeYMin, yMax: vals.rangeYMax,
    });
  } else {
    if (vals.rangeZMin >= vals.rangeZMax) return;
    plot3d.setRanges({
      xMin: vals.rangeXMin, xMax: vals.rangeXMax,
      yMin: vals.rangeYMin, yMax: vals.rangeYMax,
      zMin: vals.rangeZMin, zMax: vals.rangeZMax,
    });
  }
  redraw();
});

// 重置当前活动视图的视口(顶栏「设置」菜单与角部 ⌂ 按钮共用)
function resetActiveView() {
  if (activeTab === '2d') plot2d.resetView();
  else plot3d.resetView();
  syncRangeInputs();
}
$('btnResetView').addEventListener('click', resetActiveView);

// ---------- 角部缩放按钮(仅 2D;3D 标签下隐藏,见 setTab) ----------
$('btnZoomIn').addEventListener('click', () => plot2d.zoomAtCenter(0.8));
$('btnZoomOut').addEventListener('click', () => plot2d.zoomAtCenter(1.25));
$('btnZoomHome').addEventListener('click', resetActiveView);

// ---------- 导出 ----------
$('btnExport').addEventListener('click', () => {
  if (activeTab === '2d') plot2d.exportPNG();
  else plot3d.exportPNG('3D函数图像.png', $('chkTransparentPng').checked);
});

$('btnExportSVG').addEventListener('click', () => {
  if (activeTab === '2d') plot2d.exportSVG();
  else analysis.showMessage('SVG 导出仅支持 2D 视图(3D 请用 PNG)');
});

$('btnExportPDF').addEventListener('click', () => {
  if (activeTab === '2d') plot2d.exportPDF();
  else analysis.showMessage('PDF 导出仅支持 2D 视图(3D 请用 PNG)');
});

// 导出 Python/matplotlib 复现脚本(场景数据 → exportpy 生成器 → 下载)
$('btnExportPy').addEventListener('click', () => {
  const scene = {
    functions: functions.map((f) => ({ expr: f.expr, type: f.type, visible: f.visible, color: f.color })),
    view: plot2d.getView(),
    ranges3d: { ...plot3d.ranges },
    logX: plot2d.logX,
    logY: plot2d.logY,
    equalAspect: plot2d.equalAspect,
    params: [...params.params.entries()].map(([name, p]) => ({ name, value: p.value })),
    paramRanges: { ...paramRanges },
  };
  const blob = new Blob([sceneToPython(scene)], { type: 'text/x-python' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'plot_reproduce.py';
  a.click();
  URL.revokeObjectURL(a.href);
});

// 导出自包含 HTML 报告(2D 内联 SVG / 3D 内嵌 PNG + KaTeX 公式 + 状态 JSON),并复制 iframe 嵌入代码
$('btnExportHTML').addEventListener('click', async () => {
  let svg2d = null;
  let png3dDataURL = null;
  if (activeTab === '2d') {
    svg2d = plot2d.buildSVG();
    if (!svg2d) { analysis.showMessage('2D 画布为空,无法导出 HTML'); return; }
  } else {
    png3dDataURL = plot3d.snapshotPNG($('chkTransparentPng').checked);
  }
  const html = buildStandaloneHTML({
    title: '函数图像导出',
    svg2d,
    png3dDataURL,
    functions: functions.map((f) => ({
      expr: f.expr, tex: exprToTeX(f.expr, f.type, window.math), type: f.type, visible: f.visible,
    })),
    params: [...params.params.entries()].map(([name, p]) => ({ name, value: p.value })),
    stateJSON: JSON.stringify(collectState()),
    date: new Date().toLocaleString('zh-CN'),
  });
  const blob = new Blob([html], { type: 'text/html' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'plot.html';
  a.click();
  URL.revokeObjectURL(a.href);
  // iframe 嵌入代码:src 指向刚下载的文件名,实际使用时需按存放路径调整
  const iframe = '<iframe src="plot.html" width="900" height="620" style="border:1px solid #ccc"></iframe>';
  try {
    await navigator.clipboard.writeText(iframe);
    analysis.showMessage('已下载 plot.html,并已复制 iframe 嵌入代码(src 需按实际路径调整)');
  } catch {
    analysis.showMessage('已下载 plot.html;嵌入代码复制失败,请手动复制:' + iframe);
  }
});

// ---------- 极坐标网格 ----------
$('chkPolarGrid').addEventListener('change', () => {
  plot2d.polarGrid = $('chkPolarGrid').checked;
  scheduleAutosave();
  redraw();
});

// ---------- 等轴 / π 刻度 ----------
$('chkEqualAspect').addEventListener('change', () => {
  plot2d.equalAspect = $('chkEqualAspect').checked;
  scheduleAutosave();
  redraw();
  syncRangeInputs(); // 等轴会按画布比例重算 y 跨度,同步显示
});
$('chkPiTicks').addEventListener('change', () => {
  plot2d.piTicks = $('chkPiTicks').checked;
  scheduleAutosave();
  redraw();
});

// ---------- 对数刻度 / 锁定视口 ----------
// 对数轴下 π 刻度与等轴(1:1)无意义,开启时自动取消;视图范围输入框始终为数据坐标
$('chkLogX').addEventListener('change', () => {
  plot2d.logX = $('chkLogX').checked;
  if (plot2d.logX && plot2d.piTicks) { plot2d.piTicks = false; $('chkPiTicks').checked = false; }
  if ((plot2d.logX || plot2d.logY) && plot2d.equalAspect) {
    plot2d.equalAspect = false;
    $('chkEqualAspect').checked = false;
  }
  redraw();          // render 内将范围钳制为正数
  syncRangeInputs(); // 显示钳制后的数据范围
  scheduleAutosave();
});
$('chkLogY').addEventListener('change', () => {
  plot2d.logY = $('chkLogY').checked;
  if ((plot2d.logX || plot2d.logY) && plot2d.equalAspect) {
    plot2d.equalAspect = false;
    $('chkEqualAspect').checked = false;
  }
  redraw();
  syncRangeInputs();
  scheduleAutosave();
});
$('chkLockView').addEventListener('change', () => {
  plot2d.viewLocked = $('chkLockView').checked;
  scheduleAutosave();
});

// ---------- 分享链接(#s=base64(state)) ----------
$('btnShare').addEventListener('click', async () => {
  const json = JSON.stringify(collectState());
  const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(json)));
  const url = `${location.origin}${location.pathname}#s=${b64}`;
  try {
    await navigator.clipboard.writeText(url);
    analysis.showMessage('分享链接已复制到剪贴板(包含全部函数/参数/视图状态)');
  } catch {
    analysis.showMessage('复制失败,请手动复制地址栏中的链接:' + url.slice(0, 80) + '…');
  }
});

// ---------- 数值表格与工具面板 ----------
let lastTableText = '';

// 命名函数定义表(每个名字取栈顶生效定义),供 SymPy 重建用户函数
function namedFuncDefs() {
  const defs = {};
  for (const [name, stack] of namedFuncs) {
    const { named } = stack[stack.length - 1];
    defs[name] = { args: named.args, body: named.body };
  }
  return defs;
}

// CAS 调用:自动附带数值参数与命名函数定义,失败时在信息面板提示;
// 计算期间状态栏显示「符号计算中…」并禁用发起按钮(防重复提交)
async function callCas(payload) {
  payload.params = AnalysisPanel.numericParams(sharedScope);
  payload.definitions = namedFuncDefs();
  // 点击触发的按钮通常是焦点元素;找不到焦点按钮时仅显示状态栏提示
  const src = document.activeElement;
  const btn = src && src.tagName === 'BUTTON' ? src : null;
  if (btn) btn.disabled = true;
  casPendingCount++;
  updateStatusMode();
  try {
    const resp = await window.cas.analyze(payload);
    if (!resp.ok) {
      analysis.showMessage('计算失败:' + (resp.error || '未知错误'));
      return null;
    }
    setCasStatus('ready'); // 有响应即引擎可用(兜底;正常由主进程推送)
    return resp.data;
  } catch (e) {
    analysis.showMessage('计算失败:' + e);
    return null;
  } finally {
    casPendingCount--;
    updateStatusMode();
    if (btn) btn.disabled = false;
  }
}

// 工具面板的边界输入:支持 pi、sqrt(2)、e 及参数表达式;返回数值(NaN 表示无效)
function evalBound(text) {
  try {
    const v = window.math.evaluate(String(text), AnalysisPanel.numericParams(sharedScope));
    return typeof v === 'number' && Number.isFinite(v) ? v : NaN;
  } catch {
    return NaN;
  }
}

// 函数列表变化后刷新各处下拉框(表格/切线/积分限 2D 显函数;交点含隐式)
function refreshFnSelects() {
  const fill = (sel, candidates) => {
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = '';
    for (const f of candidates) {
      const opt = document.createElement('option');
      opt.value = f.id;
      opt.textContent = f.expr;
      sel.appendChild(opt);
    }
    if (candidates.some((f) => String(f.id) === prev)) sel.value = prev;
  };
  const explicit = functions.filter((f) => f.type === 'explicit2d');
  const curves = functions.filter((f) => f.type === 'explicit2d' || f.type === 'implicit2d');
  const surfaces = functions.filter((f) => f.type === 'explicit3d' || f.type === 'implicit3d');
  const vfields = functions.filter((f) => f.type === 'vectorfield2d');
  fill($('tableFn'), explicit);
  fill($('tanFn'), curves);
  fill($('intFn'), explicit);
  fill($('roiFn'), explicit);
  fill($('intFn1'), curves);
  fill($('intFn2'), curves.length > 1 ? curves.slice(1) : curves);
  fill($('areaFn1'), explicit);
  fill($('areaFn2'), explicit.length > 1 ? explicit.slice(1) : explicit);
  fill($('tylFn'), explicit);
  fill($('tpFn'), surfaces);
  fill($('vfFn'), vfields);
  syncTanY();
  syncTpZ();
}

// 隐函数切线需要额外输入 y₀
function syncTanY() {
  const el = $('tanY');
  if (!el) return;
  const fn = functions.find((f) => String(f.id) === $('tanFn').value);
  el.style.display = fn && fn.type === 'implicit2d' ? '' : 'none';
}
if ($('tanFn')) $('tanFn').addEventListener('change', syncTanY);

// 隐式曲面切平面需要额外输入 z₀(近似即可,不在曲面上时 SymPy 端自动吸附)
function syncTpZ() {
  const el = $('tpZ');
  if (!el) return;
  const fn = functions.find((f) => String(f.id) === $('tpFn').value);
  el.style.display = fn && fn.type === 'implicit3d' ? '' : 'none';
}
if ($('tpFn')) $('tpFn').addEventListener('change', syncTpZ);

$('btnGenTable').addEventListener('click', () => {
  const fn = functions.find((f) => String(f.id) === $('tableFn').value);
  const x0 = parseFloat($('tableXMin').value);
  const x1 = parseFloat($('tableXMax').value);
  const step = parseFloat($('tableStep').value);
  const out = $('tableOut');
  if (!fn) { out.innerHTML = '<p class="muted">请先添加一个 2D 显函数</p>'; return; }
  if (!Number.isFinite(x0) || !Number.isFinite(x1) || !(step > 0) || x0 >= x1) {
    out.innerHTML = '<p class="muted">范围或步长无效(要求 起始 &lt; 结束,步长 &gt; 0)</p>';
    return;
  }
  const n = Math.min(2001, Math.floor((x1 - x0) / step) + 1);
  const fmt = (num) => Number(num.toPrecision(8)).toString();
  let text = 'x\tf(x)\n';
  let html = '<table class="val-table"><tr><th>x</th><th>f(x)</th></tr>';
  for (let i = 0; i < n; i++) {
    const x = x0 + i * step;
    const y = fn.eval(x);
    const ys = Number.isFinite(y) ? fmt(y) : '—';
    html += `<tr><td>${fmt(x)}</td><td>${ys}</td></tr>`;
    text += `${fmt(x)}\t${ys}\n`;
  }
  html += '</table>';
  lastTableText = text;
  out.innerHTML = html;
});

$('btnCopyTable').addEventListener('click', () => {
  if (lastTableText) navigator.clipboard.writeText(lastTableText);
});

// ---------- 工具:追踪 ----------
plot2d.traceTip = $('traceTip');
$('chkTrace').addEventListener('change', () => {
  plot2d.traceMode = $('chkTrace').checked;
  if (!plot2d.traceMode) plot2d.clearTrace();
  else plot2d.render('fine'); // 开启追踪时补一次 CPU 精细渲染,确保隐式线段缓存供吸附(GPU 路径不产生)
  updateStatusMode();
});
// 追踪锁定点 → 填入切线工具(隐式曲线同时填 x₀、y₀ 作吸附近似点)
plot2d.onTraceLock = (cand) => {
  if (!cand || !cand.fn) return;
  if (cand.fn.type === 'explicit2d') {
    $('tanFn').value = cand.fn.id;
    $('tanX').value = Number(cand.x.toPrecision(8)).toString();
  } else if (cand.fn.type === 'implicit2d') {
    $('tanFn').value = cand.fn.id;
    $('tanX').value = Number(cand.x.toPrecision(8)).toString();
    $('tanY').value = Number(cand.y.toPrecision(8)).toString();
    syncTanY();
  }
  // 异步还原精确坐标(如 sqrt(2)、pi/4);返回时若锁定点未变则叠加到追踪提示框
  const lx = cand.x;
  const ly = cand.y;
  window.cas.analyze({ action: 'nsimplify_point', x: lx, y: ly }).then((resp) => {
    if (!resp || !resp.ok) return;
    const d = resp.data;
    if (!d || !(d.changedX || d.changedY)) return;
    const cur = plot2d._traceCandidate;
    if (!cur || cur.x !== lx || cur.y !== ly) return; // 已解锁或移到别的点,丢弃过期结果
    plot2d.setTraceExact({
      x: lx, y: ly,
      changedX: !!d.changedX, changedY: !!d.changedY,
      xLatex: d.x && d.x.latex, yLatex: d.y && d.y.latex,
      xText: d.x && d.x.text, yText: d.y && d.y.text,
    });
  }).catch(() => {});
};

// ---------- 覆盖层管理 ----------
// transient(切线/积分/面积/弧长/体积/泰勒,互相替换)+ 斜率场与解曲线 + 数据散点与回归曲线(各自独立保留)
// + 数字化取点十字(图像数字化模式,压在最上)
let transientOv = null;
let slopeFieldOv = null;
const slopeSolutions = [];
let dataPointsOv = null;
let regCurveOv = null;
let histOv = null;
let roiResultOv = null; // 区域选择结果(区域内积分着色 / 区域内拟合曲线;新结果替换旧结果)
let digitizeOv = null;  // 数字化取点(十字标记;撤销/清空时整体替换)
function rebuildOverlays() {
  const list = [];
  if (transientOv) list.push(transientOv);
  if (slopeFieldOv) list.push(slopeFieldOv);
  list.push(...slopeSolutions);
  if (roiResultOv) list.push(roiResultOv); // 先画区域结果,散点/回归曲线压在其上
  if (dataPointsOv) list.push(dataPointsOv);
  if (regCurveOv) list.push(regCurveOv);
  if (histOv) list.push(histOv);
  if (digitizeOv) list.push(digitizeOv); // 取点十字压在最上,底图上清晰可见
  plot2d.setOverlays(list);
}

// ---------- 工具:切线(显函数与隐函数;显函数另返回法线) ----------
$('btnTangent').addEventListener('click', async () => {
  const fn = functions.find((f) => String(f.id) === $('tanFn').value
    && (f.type === 'explicit2d' || f.type === 'implicit2d'));
  const x0Text = $('tanX').value.trim();
  const x0 = evalBound(x0Text);
  if (!fn) { analysis.showMessage('请先在下拉框中选择一个 2D 曲线'); return; }
  if (!Number.isFinite(x0)) { analysis.showMessage('切点 x₀ 无效,可输入数值、pi、sqrt(2) 或参数表达式'); return; }

  if (fn.type === 'implicit2d') {
    // y₀ 可留空:留空时以 (x₀, 0) 为近似点,SymPy 端自动吸附到曲线上最近点
    const y0Text = $('tanY').value.trim();
    const y0 = y0Text ? evalBound(y0Text) : 0;
    if (y0Text && !Number.isFinite(y0)) {
      analysis.showMessage('切点 y₀ 无效,可输入数值、pi、sqrt(2) 或参数表达式,也可留空自动吸附');
      return;
    }
    analysis.showMessage('正在计算隐式切线…');
    const data = await callCas({
      action: 'tangentImplicit',
      curve: { kind: 'implicit', expr: fn.expr },
      x0: x0Text || x0,
      y0: y0Text || y0,
      snap: true,
    });
    if (!data) return;
    if (data.error) { analysis.showMessage('该点处梯度为零(奇点),切线不存在'); return; }
    const xa = data.point.x.approx;
    const ya = data.point.y.approx;
    if (xa != null && ya != null) {
      let ov = null;
      if (data.vertical) ov = { kind: 'line', vertical: true, x0: xa, color: fn.color };
      else if (data.slope && data.slope.approx != null) {
        ov = { kind: 'line', m: data.slope.approx, b: ya - data.slope.approx * xa, color: fn.color };
      }
      transientOv = ov;
      rebuildOverlays();
      plot2d.setMarkers([{ x: xa, y: ya, color: fn.color, label: '切点' }]);
    }
    analysis.renderTangent(fn, data);
    return;
  }

  analysis.showMessage('正在计算切线…');
  const data = await callCas({ action: 'tangent', expr: fn.expr, x0: x0Text || x0 });
  if (!data) return;
  const m = data.slope.approx;
  const xa = data.point.x.approx;
  const ya = data.point.y.approx;
  if (m != null && xa != null && ya != null) {
    transientOv = { kind: 'line', m, b: ya - m * xa, color: fn.color };
    rebuildOverlays();
    plot2d.setMarkers([{ x: xa, y: ya, color: fn.color, label: '切点' }]);
  }
  analysis.renderTangent(fn, data);
});

// ---------- 工具:3D 切平面(显式曲面 z=f(x,y) 与隐式曲面 F(x,y,z)=0) ----------
$('btnTanPlane').addEventListener('click', async () => {
  const fn = functions.find((f) => String(f.id) === $('tpFn').value
    && (f.type === 'explicit3d' || f.type === 'implicit3d'));
  const x0Text = $('tpX').value.trim();
  const y0Text = $('tpY').value.trim();
  const x0 = evalBound(x0Text);
  const y0 = evalBound(y0Text);
  if (!fn) { analysis.showMessage('请先在下拉框中选择一个 3D 曲面(显式或隐式)'); return; }
  if (!Number.isFinite(x0) || !Number.isFinite(y0)) {
    analysis.showMessage('切点坐标无效,可输入数值、pi、sqrt(2) 或参数表达式');
    return;
  }

  if (fn.type === 'implicit3d') {
    // z₀ 可留空:留空时以 z₀=0 为近似点,SymPy 端自动吸附到曲面上最近点
    const z0Text = $('tpZ').value.trim();
    const z0 = z0Text ? evalBound(z0Text) : 0;
    if (z0Text && !Number.isFinite(z0)) {
      analysis.showMessage('切点 z₀ 无效,可输入数值、pi、sqrt(2) 或参数表达式,也可留空自动吸附');
      return;
    }
    analysis.showMessage('正在计算隐式曲面切平面…');
    const data = await callCas({
      action: 'tangent_plane_implicit',
      lhs: fn.implicit3d.lhs,
      rhs: fn.implicit3d.rhs,
      x0: x0Text || x0,
      y0: y0Text || y0,
      z0: z0Text || z0,
    });
    if (!data) return;
    const pa = [data.point.x.approx, data.point.y.approx, data.point.z.approx];
    const ga = [data.gradient.x.approx, data.gradient.y.approx, data.gradient.z.approx];
    if (pa.every(Number.isFinite) && ga.every(Number.isFinite)) {
      const [px, py, pz] = pa;
      const [gx, gy, gz] = ga;
      if (Math.abs(gz) >= Math.max(Math.abs(gx), Math.abs(gy))) {
        // Fz 主导:可写成 z=f(x,y),沿用显式小块画法
        plot3d.setTangentPlane({ x0: px, y0: py, z0: pz, fx: -gx / gz, fy: -gy / gz, color: fn.color });
      } else {
        // 否则按法向量定向的方形小块(平面可能竖直)
        plot3d.setTangentPlane({ point: { x: px, y: py, z: pz }, normal: { x: gx, y: gy, z: gz }, color: fn.color });
      }
      setTab('3d');
    }
    analysis.renderTangentPlaneImplicit(fn, data);
    return;
  }

  analysis.showMessage('正在计算切平面…');
  const data = await callCas({
    action: 'tangent_plane',
    expr: fn.expr.replace(/\{[^{}]+\}/g, '').trim(),
    x0: x0Text || x0,
    y0: y0Text || y0,
  });
  if (!data) return;
  const xa = data.point.x.approx;
  const ya = data.point.y.approx;
  const za = data.point.z.approx;
  const fx = data.partialX.approx;
  const fy = data.partialY.approx;
  if ([xa, ya, za, fx, fy].every(Number.isFinite)) {
    plot3d.setTangentPlane({ x0: xa, y0: ya, z0: za, fx, fy, color: fn.color });
    setTab('3d');
  }
  analysis.renderTangentPlane(fn, data);
});

// ---------- 工具:3D 截面平面(x=a / y=b / z=c,最多 3 个;随保存/分享持久化) ----------
function syncPlanes() {
  plot3d.setPlanes(evalPlanes());
  plot3d.rebuild('fine');
  renderPlaneList();
  scheduleAutosave();
}

function renderPlaneList() {
  const el = $('planeList');
  el.innerHTML = '';
  planes3d.forEach((p, i) => {
    const row = document.createElement('div');
    row.className = 'tool-row';
    const label = document.createElement('span');
    label.className = 'tool-label';
    label.textContent = `${p.axis} = ${p.text}`;

    const btnProj = document.createElement('button');
    btnProj.className = 'btn small';
    btnProj.textContent = '投到 2D';
    btnProj.title = '把各 3D 显式曲面与该平面的截面添加为 2D 函数(z 平面生成等高线隐式曲线)';
    btnProj.addEventListener('click', () => projectPlaneTo2D(p));

    const btnDel = document.createElement('button');
    btnDel.className = 'btn small';
    btnDel.textContent = '删除';
    btnDel.addEventListener('click', () => {
      pushUndo();
      planes3d.splice(i, 1);
      syncPlanes();
    });

    row.append(label, btnProj, btnDel);
    el.appendChild(row);
  });
}

$('btnPlaneAdd').addEventListener('click', () => {
  if (planes3d.length >= MAX_PLANES) {
    analysis.showMessage(`截面平面最多 ${MAX_PLANES} 个,请先删除`);
    return;
  }
  const axis = $('planeAxis').value;
  const text = $('planeVal').value.trim() || '0';
  if (!Number.isFinite(evalBound(text))) {
    analysis.showMessage('平面位置无效,可输入数值、pi、sqrt(2) 或参数表达式');
    return;
  }
  pushUndo();
  planes3d.push({ axis, text });
  syncPlanes();
});

// 截面 → 2D:固定变量代入平面位置(加括号),另一变量改名为 x;z 平面生成 f(x,y)=c 隐式曲线
function projectPlaneTo2D(p) {
  const targets = functions.filter((f) => f.type === 'explicit3d');
  if (!targets.length) { analysis.showMessage('没有可投影的 3D 显函数 z=f(x,y)'); return; }
  pushUndo();
  let added = 0;
  for (const fn of targets) {
    const body = fn.expr.replace(/\{[^{}]+\}/g, '').trim(); // 定义域后缀不参与投影
    let expr2d;
    try {
      expr2d = projectTo2D(body, p.axis, p.text);
    } catch {
      continue;
    }
    if (addFunction(expr2d)) added++;
  }
  if (!added) {
    undoStack.pop();
    analysis.showMessage('投影失败:表达式无法代入');
    return;
  }
  setTab('2d');
}

// ---------- 等高线投影(3D 显式曲面,z=zMin 平面) ----------
$('chkContours').addEventListener('change', () => {
  plot3d.showContours = $('chkContours').checked;
  scheduleAutosave();
  redraw();
});

// ---------- 3D 曲面外观:不透明度 / 双面渲染 / 透明背景导出 ----------
$('opacityRange').addEventListener('input', () => {
  plot3d.setSurfaceOpacity(parseFloat($('opacityRange').value));
  scheduleAutosave();
});
$('chkDoubleSide').addEventListener('change', () => {
  plot3d.setDoubleSide($('chkDoubleSide').checked);
  scheduleAutosave();
});
$('chkTransparentPng').addEventListener('change', () => scheduleAutosave());

// ---------- 工具:积分 ----------
$('btnIntegral').addEventListener('click', async () => {
  const fn = functions.find((f) => String(f.id) === $('intFn').value && f.type === 'explicit2d');
  const aText = $('intA').value.trim();
  const bText = $('intB').value.trim();
  const a = evalBound(aText);
  const b = evalBound(bText);
  if (!fn) { analysis.showMessage('请先在下拉框中选择一个 2D 显函数'); return; }
  if (!Number.isFinite(a) || !Number.isFinite(b) || a >= b) {
    analysis.showMessage('积分区间无效(要求 a < b;可输入 pi、sqrt(2) 或参数表达式)');
    return;
  }
  analysis.showMessage('正在计算积分…');
  const data = await callCas({ action: 'integral', expr: fn.expr, a: aText, b: bText });
  if (!data) return;
  transientOv = { kind: 'shade', eval: fn.eval, a, b, color: fn.color };
  rebuildOverlays();
  analysis.renderIntegral(fn, data);
});

// ---------- 工具:弧长 / 旋转体体积(与积分共用函数与区间) ----------
async function runMeasure(action) {
  const fn = functions.find((f) => String(f.id) === $('intFn').value && f.type === 'explicit2d');
  const aText = $('intA').value.trim();
  const bText = $('intB').value.trim();
  const a = evalBound(aText);
  const b = evalBound(bText);
  if (!fn) { analysis.showMessage('请先在下拉框中选择一个 2D 显函数'); return; }
  if (!Number.isFinite(a) || !Number.isFinite(b) || a >= b) {
    analysis.showMessage('区间无效(要求 a < b;可输入 pi、sqrt(2) 或参数表达式)');
    return;
  }
  analysis.showMessage('正在计算…');
  const data = await callCas({ action, expr: fn.expr, a: aText, b: bText });
  if (!data) return;
  if (action === 'arclength') analysis.renderMeasure(fn, data, '弧长', 'L = ∫√(1 + f′(x)²) dx');
  else analysis.renderMeasure(fn, data, '体积(绕 x 轴)', 'V = π∫f(x)² dx');
  transientOv = { kind: 'shade', eval: fn.eval, a, b, color: fn.color };
  rebuildOverlays();
}
$('btnArc').addEventListener('click', () => runMeasure('arclength'));
$('btnVolume').addEventListener('click', () => runMeasure('volume'));

// ---------- 工具:两曲线间面积 ----------
$('btnArea').addEventListener('click', async () => {
  const f1 = functions.find((f) => String(f.id) === $('areaFn1').value && f.type === 'explicit2d');
  const f2 = functions.find((f) => String(f.id) === $('areaFn2').value && f.type === 'explicit2d');
  const aText = $('areaA').value.trim();
  const bText = $('areaB').value.trim();
  const a = evalBound(aText);
  const b = evalBound(bText);
  if (!f1 || !f2) { analysis.showMessage('请选择两个 2D 显函数'); return; }
  if (!Number.isFinite(a) || !Number.isFinite(b) || a >= b) {
    analysis.showMessage('区间无效(要求 a < b)');
    return;
  }
  analysis.showMessage('正在计算面积…');
  const data = await callCas({
    action: 'areabetween', expr1: f1.expr, expr2: f2.expr, a: aText, b: bText,
  });
  if (!data) return;
  transientOv = { kind: 'shade', eval: f1.eval, eval2: f2.eval, a, b, color: f1.color };
  rebuildOverlays();
  analysis.renderAreaBetween(f1, f2, data);
});

// ---------- 工具:泰勒展开 ----------
$('btnTaylor').addEventListener('click', async () => {
  const fn = functions.find((f) => String(f.id) === $('tylFn').value && f.type === 'explicit2d');
  const x0Text = $('tylX').value.trim();
  const x0 = evalBound(x0Text);
  const n = parseInt($('tylN').value, 10);
  if (!fn) { analysis.showMessage('请先在下拉框中选择一个 2D 显函数'); return; }
  if (!Number.isFinite(x0)) { analysis.showMessage('展开点 x₀ 无效'); return; }
  if (!Number.isFinite(n) || n < 1 || n > 32) { analysis.showMessage('阶数 n 取 1–32'); return; }
  analysis.showMessage('正在计算泰勒展开…');
  const data = await callCas({ action: 'taylor', expr: fn.expr, x0: x0Text || x0, n });
  if (!data) return;
  // 虚线叠加泰勒多项式(polyText 为 mathjs 可编译语法)
  const src = (data.polyText || '').replace(/\*\*/g, '^');
  try {
    const evalP = compileFunction(src, null, sharedScope);
    transientOv = { kind: 'curve', eval: evalP, color: fn.color };
  } catch {
    transientOv = null;
  }
  rebuildOverlays();
  analysis.renderTaylor(fn, data);
});

// ---------- 工具:黎曼和(复用积分的函数与区间) ----------
$('btnRiemann').addEventListener('click', async () => {
  const fn = functions.find((f) => String(f.id) === $('intFn').value && f.type === 'explicit2d');
  const aText = $('intA').value.trim();
  const bText = $('intB').value.trim();
  const a = evalBound(aText);
  const b = evalBound(bText);
  const n = parseInt($('rimN').value, 10);
  const method = $('rimMethod').value;
  if (!fn) { analysis.showMessage('请先在下拉框中选择一个 2D 显函数'); return; }
  if (!Number.isFinite(a) || !Number.isFinite(b) || a >= b) {
    analysis.showMessage('区间无效(要求 a < b)');
    return;
  }
  if (!Number.isFinite(n) || n < 1 || n > 1000000) { analysis.showMessage('n 须为 1–1000000 的整数'); return; }
  analysis.showMessage('正在计算黎曼和…');
  const data = await callCas({ action: 'riemann', expr: fn.expr, a: aText, b: bText, n, method });
  if (!data) return;
  // 矩形绘制上限 400 个(求和本身按实际 n 精确计算)
  transientOv = { kind: 'rects', eval: fn.eval, a, b, n: Math.min(n, 400), method, color: fn.color };
  rebuildOverlays();
  analysis.renderRiemann(fn, data);
});

// ---------- 工具:斜率场与数值解曲线 ----------
function compileSlopeF() {
  const src = $('sfExpr').value.trim();
  if (!src) return null;
  try {
    return compileFunction(src, null, sharedScope); // F(x, y)
  } catch {
    return undefined;
  }
}

$('btnSlopeField').addEventListener('click', () => {
  if (slopeFieldOv) {
    slopeFieldOv = null;
    plot2d.onPlotClick = null; // 退出点击加解曲线模式,恢复追踪锁定点击
    rebuildOverlays();
    analysis.showMessage('已隐藏斜率场');
    updateStatusMode();
    return;
  }
  const F = compileSlopeF();
  if (F === null) { analysis.showMessage('请先输入 y′ = F(x,y) 的右端,如 x+y'); return; }
  if (F === undefined) { analysis.showMessage('表达式无法解析'); return; }
  slopeFieldOv = { kind: 'slopefield', evalF: F };
  // 斜率场显示期间:画布原地点击 → 过点击点添加 RK4 解曲线;此期间追踪锁定点击填充暂停(plot2d 侧裁决)
  plot2d.onPlotClick = (x, y) => addSlopeSolution(x, y);
  rebuildOverlays();
  analysis.showMessage('斜率场已显示;点击画布直接添加解曲线,或填种子点用「解曲线」按钮(再次点「场」隐藏)');
  updateStatusMode();
});

// 过 (x0, y0) 添加一条 RK4 数值解曲线(向 ±x 两个方向积分);种子点输入与画布点击共用
const SLOPE_SOLUTION_MAX = 30; // 解曲线上限;超出时丢弃最旧的一条
function addSlopeSolution(x0, y0) {
  const F = compileSlopeF();
  if (F == null || typeof F !== 'function') {
    analysis.showMessage(F === undefined ? '表达式无法解析' : '请先输入 y′ = F(x,y) 的右端');
    return;
  }
  if (!Number.isFinite(x0) || !Number.isFinite(y0)) { analysis.showMessage('种子点无效'); return; }
  const v = plot2d.getView();
  const spanX = v.xMax - v.xMin;
  const spanY = v.yMax - v.yMin;
  const step = spanX / 400;
  // 经典 RK4,向 ±x 两个方向积分;出视口(留半幅余量)或发散即停
  const solve = (dir) => {
    const pts = [[x0, y0]];
    let X = x0;
    let Y = y0;
    const h = dir * step;
    const xStop = dir > 0 ? v.xMax + spanX * 0.5 : v.xMin - spanX * 0.5;
    for (let i = 0; i < 4000; i++) {
      const k1 = F(X, Y);
      const k2 = F(X + h / 2, Y + (h / 2) * k1);
      const k3 = F(X + h / 2, Y + (h / 2) * k2);
      const k4 = F(X + h, Y + h * k3);
      if (![k1, k2, k3, k4].every(Number.isFinite)) break;
      X += h;
      Y += (h / 6) * (k1 + 2 * k2 + 2 * k3 + k4);
      if (!Number.isFinite(Y) || Math.abs(Y) > 1e8) break;
      pts.push([X, Y]);
      if (dir > 0 ? X >= xStop : X <= xStop) break;
      if (Y < v.yMin - spanY || Y > v.yMax + spanY) break;
    }
    return pts;
  };
  const back = solve(-1);
  const fwd = solve(1);
  const pts = [...back.reverse().slice(1), ...fwd];
  const color = COLORS[(functions.length + slopeSolutions.length) % COLORS.length];
  slopeSolutions.push({ kind: 'polyline', pts, color });
  const dropped = slopeSolutions.length > SLOPE_SOLUTION_MAX;
  if (dropped) slopeSolutions.shift();
  rebuildOverlays();
  const fmt = (num) => Number(num.toPrecision(8)).toString();
  analysis.showMessage(`已添加过 (${fmt(x0)}, ${fmt(y0)}) 的数值解曲线(RK4,共 ${pts.length} 点)`
    + (dropped ? `;已达 ${SLOPE_SOLUTION_MAX} 条上限,最旧的解曲线已被移除` : ''));
}

$('btnSlopeAdd').addEventListener('click', () => {
  addSlopeSolution(evalBound($('sfX0').value.trim()), evalBound($('sfY0').value.trim()));
});

$('btnSlopeClear').addEventListener('click', () => {
  if (!slopeSolutions.length) { analysis.showMessage('当前没有解曲线'); return; }
  slopeSolutions.length = 0;
  rebuildOverlays();
  analysis.showMessage('已清除全部解曲线');
});

// ---------- 工具:相图(2D 自治系统 ẋ=P, ẏ=Q 的流线 + 零倾线) ----------
// 开关状态记在函数对象上(fn.phasePortrait),绘制在 plot2d._drawVectorField 内随向量场一起进行
$('btnPhase').addEventListener('click', () => {
  const fn = functions.find((f) => String(f.id) === $('vfFn').value && f.type === 'vectorfield2d');
  if (!fn) { analysis.showMessage('请先在下拉框中选择一个 2D 向量场 (P, Q)'); return; }
  fn.phasePortrait = !fn.phasePortrait;
  plot2d.render();
  analysis.showMessage(fn.phasePortrait
    ? `已显示相图:${fn.expr}(流线 + 零倾线,P=0 橙色虚线、Q=0 紫色虚线;「分析」可看平衡点分类)`
    : '已隐藏相图');
});

// ---------- 工具:分布(PDF/CDF 绘制、区间概率、分位数;纯 JS 数值,不经 Worker) ----------
const _distFmt = (v) => Number(v.toPrecision(8)).toString();

// 读取当前所选分布与参数(参数支持 pi、sqrt(2) 等精确形式);失败返回 { error }
function distCurrent() {
  const def = DIST_DEFS[$('distSel').value];
  const ps = [];
  for (let i = 0; i < def.params.length; i++) {
    const raw = $(`distP${i + 1}`).value.trim() || def.params[i].def;
    const v = evalBound(raw);
    if (!Number.isFinite(v)) return { error: `参数 ${def.params[i].label} 无效(可输入数值、pi、sqrt(2) 等)` };
    ps.push(v);
  }
  const err = def.check(ps);
  return err ? { error: err } : { def, ps };
}

// 按所选分布更新参数输入框的标签/默认值/可见性(最多 3 个)
function syncDistParams() {
  const def = DIST_DEFS[$('distSel').value];
  for (let i = 1; i <= 3; i++) {
    const p = def.params[i - 1];
    $(`distL${i}`).style.display = p ? '' : 'none';
    $(`distP${i}`).style.display = p ? '' : 'none';
    if (p) {
      $(`distL${i}`).textContent = p.label;
      $(`distP${i}`).value = p.def;
      $(`distP${i}`).title = `参数 ${p.label}`;
    }
  }
}
$('distSel').addEventListener('change', syncDistParams);
syncDistParams();

$('btnDistPlot').addEventListener('click', () => {
  const r = distCurrent();
  if (r.error) { analysis.showMessage(r.error); return; }
  const kind = $('distKind').value;
  if (r.def.discrete && kind === 'cdf') {
    analysis.showMessage('离散分布的 CDF 不能绘图,请用「区间概率」计算(绘制仅支持 PDF 阶梯图)');
    return;
  }
  addFunctionWithUndo(r.def.expr(r.ps, kind));
});

$('btnDistProb').addEventListener('click', () => {
  const r = distCurrent();
  if (r.error) { analysis.showMessage(r.error); return; }
  const a = evalBound($('distA').value.trim());
  const b = evalBound($('distB').value.trim());
  if (!Number.isFinite(a) || !Number.isFinite(b) || a >= b) {
    analysis.showMessage('区间无效(要求 a < b;可输入 pi、sqrt(2) 或参数表达式)');
    return;
  }
  let prob;
  if (r.def.discrete) {
    prob = discreteProbSum(r.def.pdf(r.ps), a, b);
  } else {
    const cdf = r.def.cdf(r.ps);
    prob = cdf(b) - cdf(a);
  }
  if (!Number.isFinite(prob)) {
    analysis.showMessage('概率计算失败(离散求和超过 1e5 项或区间不含整数值)');
    return;
  }
  transientOv = { kind: 'shade', eval: r.def.pdf(r.ps), a, b, color: '#4fc3f7' };
  rebuildOverlays();
  analysis.renderDistResult(
    `区间概率:${r.def.label}分布`,
    `P(${_distFmt(a)} \\le X \\le ${_distFmt(b)}) = ${_distFmt(prob)}`);
});

$('btnDistQuantile').addEventListener('click', () => {
  const r = distCurrent();
  if (r.error) { analysis.showMessage(r.error); return; }
  if (r.def.discrete) { analysis.showMessage('分位数仅支持连续分布(正态/t/卡方)'); return; }
  const p = evalBound($('distQ').value.trim());
  if (!Number.isFinite(p) || p <= 0 || p >= 1) { analysis.showMessage('p 必须在 (0,1) 内'); return; }
  const q = quantileBisect(r.def.cdf(r.ps), p);
  if (!Number.isFinite(q)) { analysis.showMessage('分位数求解失败'); return; }
  transientOv = { kind: 'line', vertical: true, x0: q, color: '#4fc3f7' };
  rebuildOverlays();
  analysis.renderDistResult(
    `分位数:${r.def.label}分布`,
    `F(x) = ${_distFmt(p)} \\Rightarrow x \\approx ${_distFmt(q)}`);
});

// ---------- 数据点与最小二乘回归 ----------
// 已解析的数据表(「解析为数据表」/导入 CSV 后生效);为 null 时直接用 parseCSV 解析文本框前两列
let dataTable = null;

function pointsFromColumns(xs, ys) {
  const pts = [];
  for (let i = 0; i < xs.length; i++) {
    if (Number.isFinite(xs[i]) && Number.isFinite(ys[i])) pts.push([xs[i], ys[i]]);
  }
  return pts;
}

function parseDataPoints() {
  if (dataTable) {
    const xi = Number($('dataColX').value);
    const yi = Number($('dataColY').value);
    const cx = dataTable.columns[xi];
    const cy = dataTable.columns[yi];
    if (!cx || !cy) return { error: '请选择 X/Y 数据列' };
    const pts = pointsFromColumns(cx.values, cy.values);
    if (pts.length < 2) return { error: '所选列中有效数据点不足 2 个(缺失值已跳过)' };
    return { pts };
  }
  const r = parseCSV($('dataInput').value);
  if (r.columns.length < 2) return { error: '无法解析数据(每行应为:x y)' };
  const pts = pointsFromColumns(r.columns[0].values, r.columns[1].values);
  if (pts.length < 2) return { error: '至少需要 2 个数据点' };
  return { pts, warnings: r.warnings };
}

function renderDataPreview(result) {
  const el = $('dataPreview');
  el.textContent = '';
  const info = document.createElement('p');
  info.className = 'muted';
  info.textContent = `${result.columns.length} 列 × ${result.rows} 行:${result.columns.map((c) => c.name).join(', ')}`;
  el.appendChild(info);
  if (result.warnings.length) {
    const warn = document.createElement('p');
    warn.className = 'muted';
    warn.textContent = '警告:' + result.warnings.join(';');
    el.appendChild(warn);
  }
  const table = document.createElement('table');
  table.className = 'data-preview-table';
  const head = document.createElement('tr');
  for (const c of result.columns) {
    const th = document.createElement('th');
    th.textContent = c.name;
    head.appendChild(th);
  }
  table.appendChild(head);
  const n = Math.min(5, result.rows);
  for (let i = 0; i < n; i++) {
    const tr = document.createElement('tr');
    for (const c of result.columns) {
      const td = document.createElement('td');
      const v = c.values[i];
      td.textContent = Number.isFinite(v) ? String(v) : '—';
      tr.appendChild(td);
    }
    table.appendChild(tr);
  }
  el.appendChild(table);
}

function applyParseResult(result) {
  if (!result.columns.length || result.rows === 0) {
    analysis.showMessage('没有可解析的数据行');
    return false;
  }
  if (result.columns.length < 2) {
    analysis.showMessage('只解析出 1 列数据,画点/回归需要至少 2 列');
    return false;
  }
  dataTable = result;
  const selX = $('dataColX');
  const selY = $('dataColY');
  selX.textContent = '';
  selY.textContent = '';
  result.columns.forEach((c, i) => {
    const ox = document.createElement('option');
    ox.value = i; ox.textContent = c.name;
    const oy = document.createElement('option');
    oy.value = i; oy.textContent = c.name;
    selX.appendChild(ox);
    selY.appendChild(oy);
  });
  selX.value = '0';
  selY.value = '1';
  $('dataColRow').style.display = '';
  renderDataPreview(result);
  analysis.showMessage(`已解析 ${result.rows} 行 × ${result.columns.length} 列${result.warnings.length ? '(' + result.warnings.join(';') + ')' : ''}`);
  return true;
}

$('btnParseTable').addEventListener('click', () => {
  applyParseResult(parseCSV($('dataInput').value));
});

// 手动编辑文本框后,已解析的数据表失效,回到直接解析文本框的模式
$('dataInput').addEventListener('input', () => {
  dataTable = null;
  $('dataColRow').style.display = 'none';
  $('dataPreview').textContent = '';
});

function importCsvText(text) {
  $('dataInput').value = text;
  dataTable = null; // value 赋值不触发 input 事件,这里显式重置
  applyParseResult(parseCSV(text));
}

$('btnCsvImport').addEventListener('click', () => $('csvFileInput').click());
$('csvFileInput').addEventListener('change', (e) => {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => importCsvText(String(reader.result ?? ''));
  reader.onerror = () => analysis.showMessage('文件读取失败');
  reader.readAsText(file);
});

// 拖拽 .csv 文件到数据面板 → 同导入路径
const dataPanelEl = $('dataPanel');
dataPanelEl.addEventListener('dragover', (e) => { e.preventDefault(); });
dataPanelEl.addEventListener('drop', (e) => {
  e.preventDefault();
  const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => importCsvText(String(reader.result ?? ''));
  reader.onerror = () => analysis.showMessage('文件读取失败');
  reader.readAsText(file);
});

$('btnDataPlot').addEventListener('click', () => {
  const r = parseDataPoints();
  if (r.error) { analysis.showMessage(r.error); return; }
  dataPointsOv = { kind: 'points', pts: r.pts, color: '#ffd54f' };
  clearRoi(); // 数据重画后旧选区与区域拟合/积分结果失效(模式保持开启,可直接重新框选)
  rebuildOverlays();
  analysis.showMessage(`已绘制 ${r.pts.length} 个数据点${r.warnings && r.warnings.length ? '(' + r.warnings.join(';') + ')' : ''}`);
});

// ---------- 数据:直方图(取 X 列原始数值,非 xy 点对) ----------
function dataXValues() {
  if (dataTable) {
    const c = dataTable.columns[Number($('dataColX').value)];
    if (!c) return { error: '请选择 X 数据列' };
    const vals = c.values.filter(Number.isFinite);
    if (!vals.length) return { error: 'X 列没有有效数值' };
    return { vals };
  }
  const r = parseCSV($('dataInput').value);
  if (!r.columns.length) return { error: '无法解析数据' };
  const vals = r.columns[0].values.filter(Number.isFinite);
  if (!vals.length) return { error: '没有有效数值' };
  return { vals };
}

$('btnHist').addEventListener('click', () => {
  const r = dataXValues();
  if (r.error) { analysis.showMessage(r.error); return; }
  const bins = histogramBins(r.vals, parseInt($('histBins').value, 10) || 0);
  if (!bins) { analysis.showMessage('没有可用于直方图的数据'); return; }
  histOv = { kind: 'hist', edges: bins.edges, counts: bins.counts, color: '#81c784' };
  rebuildOverlays();
  const st = basicStats(r.vals);
  const f8 = (v) => Number(v.toPrecision(8)).toString();
  $('histInfo').textContent = `样本数 n=${st.n},均值=${f8(st.mean)},标准差=${f8(st.std)}(样本),范围 [${f8(st.min)}, ${f8(st.max)}],${bins.counts.length} 箱`;
  analysis.showMessage(`已绘制直方图:${bins.counts.length} 箱(均值/标准差见数据面板;「清除」可移除)`);
});

async function runRegression(degree) {
  const r = parseDataPoints();
  if (r.error) { analysis.showMessage(r.error); return; }
  if (r.pts.length < degree + 1) { analysis.showMessage(`${degree === 1 ? '线性' : '二次'}回归至少需要 ${degree + 1} 个点`); return; }
  analysis.showMessage('正在拟合…');
  const data = await callCas({
    action: 'regression',
    xs: r.pts.map((p) => p[0]),
    ys: r.pts.map((p) => p[1]),
    degree,
  });
  if (!data) return;
  dataPointsOv = { kind: 'points', pts: r.pts, color: '#ffd54f' };
  try {
    const evalP = compileFunction((data.polyText || '').replace(/\*\*/g, '^'), null, sharedScope);
    regCurveOv = { kind: 'curve', eval: evalP, color: '#ff8a65' };
  } catch {
    regCurveOv = null;
  }
  rebuildOverlays();
  analysis.renderRegression(degree, r.pts.length, data);
}
$('btnReg1').addEventListener('click', () => runRegression(1));
$('btnReg2').addEventListener('click', () => runRegression(2));

// ---------- 工具:非线性拟合(自定义模型,Levenberg-Marquardt,纯 JS) ----------
// 把拟合值代入模型字符串(参数名按词边界替换,约 10 位有效数字),供「＋添加为图像」
function substituteParams(text, values) {
  let out = text;
  const names = Object.keys(values).sort((a, b) => b.length - a.length);
  for (const k of names) {
    out = out.replace(new RegExp(`\\b${k}\\b`, 'g'), `(${Number(values[k].toPrecision(10))})`);
  }
  return out;
}

$('btnNLFit').addEventListener('click', () => {
  const model = $('nlModel').value.trim();
  if (!model) { analysis.showMessage('请输入拟合模型,如 a*sin(b*x+c)+d'); return; }
  // 拟合参数 = 自由符号中除 x、常量、mathjs 内置与滑块参数(按当前值固定)之外的符号
  const ex = extractFitParams(model, params.getNames(), [...namedFuncs.keys()]);
  if (ex.error) { analysis.showMessage(ex.error); return; }
  const r = parseDataPoints();
  if (r.error) { analysis.showMessage(r.error); return; }
  let res;
  try {
    res = fitModel(model, ex.params, r.pts.map((p) => p[0]), r.pts.map((p) => p[1]), { scope: sharedScope });
  } catch {
    analysis.showMessage('拟合失败:模型求值出错');
    return;
  }
  if (res.error) { analysis.showMessage(res.error); return; }
  dataPointsOv = { kind: 'points', pts: r.pts, color: '#ffd54f' };
  try {
    const evalM = compileFunction(model, null, { ...sharedScope, ...res.params });
    regCurveOv = { kind: 'curve', eval: evalM, color: '#ff8a65' };
  } catch {
    regCurveOv = null;
  }
  rebuildOverlays();
  analysis.renderNLFit(model, r.pts.length, res, substituteParams(model, res.params));
});

$('btnDataClear').addEventListener('click', () => {
  dataPointsOv = null;
  regCurveOv = null;
  histOv = null;
  clearRoi(); // 数据清除后区域选区与区域结果一并失效
  $('histInfo').textContent = '';
  rebuildOverlays();
  analysis.showMessage('已清除散点、拟合曲线与直方图');
});

// ---------- 工具:区域选择(ROI,Origin 风格框选) ----------
// 选区矩形存数据坐标(对数轴下由 plot2d 变换缝正确绘制);拖拽/命中测试在 plot2d,这里只管动作。
// 结果只在点击按钮时重算(移动/调整选区不实时重算,简单可预期)。
let roiMode = false;
let roiRect = null;

// 清除选区与区域结果(模式本身保持不变)
function clearRoi() {
  roiRect = null;
  roiResultOv = null;
  plot2d.setRoiRect(null);
  const el = $('roiInfo');
  if (el) el.textContent = '';
}

function setRoiMode(on) {
  if (on === roiMode) return;
  roiMode = on;
  plot2d.setRoiMode(on);
  $('btnRoi').textContent = on ? '退出区域选择' : '区域选择';
  $('roiActions').style.display = on ? '' : 'none';
  if (on) {
    if (digitizeMode) setDigitizeMode(false); // 与数字化打点互斥(都占用画布点击/拖拽)
    analysis.showMessage('区域选择:在画布上拖拽框选;框内拖动移动,拖四角调整;Esc 或再点按钮退出');
  } else {
    clearRoi(); // 退出模式:清除选区与区域结果
    rebuildOverlays();
  }
  updateStatusMode();
}

$('btnRoi').addEventListener('click', () => setRoiMode(!roiMode));

// Esc 退出区域选择/数字化打点(输入框内的 Esc 留给行内编辑取消,不拦截)
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const tag = (e.target && e.target.tagName) || '';
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  if (roiMode) setRoiMode(false);
  else if (digitizeMode) setDigitizeMode(false);
});

// 选区拖拽(新建/移动/调整)实时回调:同步数据坐标选区并刷新状态行
plot2d.onRoiChange = (rect) => {
  roiRect = rect;
  const el = $('roiInfo');
  if (!rect) { el.textContent = ''; return; }
  const f = (v) => Number(v.toPrecision(6)).toString();
  el.textContent = `选区:x ∈ [${f(rect.xMin)}, ${f(rect.xMax)}],y ∈ [${f(rect.yMin)}, ${f(rect.yMax)}]`;
};

$('btnRoiZoom').addEventListener('click', () => {
  if (!roiRect) { analysis.showMessage('请先在画布上拖拽框选一个区域'); return; }
  const r = roiRect;
  if (plot2d.logX && !(r.xMin > 0)) { analysis.showMessage('对数 x 轴下选区含非正数,无法缩放到该区域'); return; }
  if (plot2d.logY && !(r.yMin > 0)) { analysis.showMessage('对数 y 轴下选区含非正数,无法缩放到该区域'); return; }
  plot2d.setView({ xMin: r.xMin, xMax: r.xMax, yMin: r.yMin, yMax: r.yMax });
  syncRangeInputs();
  scheduleAutosave();
  setRoiMode(false); // 缩放到区域后退出模式
  analysis.showMessage('已缩放到选区');
});

$('btnRoiInt').addEventListener('click', () => {
  const fn = functions.find((f) => String(f.id) === $('roiFn').value && f.type === 'explicit2d');
  if (!fn) { analysis.showMessage('请先在下拉框中选择一个 2D 显函数'); return; }
  if (!roiRect) { analysis.showMessage('请先在画布上拖拽框选一个区域'); return; }
  const { xMin: a, xMax: b } = roiRect;
  const v = simpsonIntegrate(fn.eval, a, b); // 纯 JS Simpson,不经过 worker
  if (!Number.isFinite(v)) { analysis.showMessage('选区内函数存在非有限值,数值积分失败'); return; }
  roiResultOv = { kind: 'shade', eval: fn.eval, a, b, color: fn.color };
  rebuildOverlays();
  const f8 = (num) => Number(num.toPrecision(8)).toString();
  analysis.showMessage(`区域内积分:∫[${f8(a)}, ${f8(b)}] ${fn.expr} dx ≈ ${f8(v)}`
    + `(Simpson 数值积分;选区 y ∈ [${f8(roiRect.yMin)}, ${f8(roiRect.yMax)}])`);
});

$('btnRoiFit').addEventListener('click', async () => {
  if (!roiRect) { analysis.showMessage('请先在画布上拖拽框选一个区域'); return; }
  const degree = Number($('roiDeg').value);
  const r = parseDataPoints();
  if (r.error) { analysis.showMessage(r.error); return; }
  const inside = pointsInRect(r.pts, roiRect);
  if (inside.length < 3) {
    analysis.showMessage(`选区内只有 ${inside.length} 个数据点(不足 3 个),无法拟合`);
    return;
  }
  analysis.showMessage('正在拟合…');
  const data = await callCas({ // 复用 worker 回归(精确系数 + R²),仅数据换成选区内子集
    action: 'regression',
    xs: inside.map((p) => p[0]),
    ys: inside.map((p) => p[1]),
    degree,
  });
  if (!data) return;
  try {
    const evalP = compileFunction((data.polyText || '').replace(/\*\*/g, '^'), null, sharedScope);
    roiResultOv = { kind: 'curve', eval: evalP, color: '#ff8a65' };
  } catch {
    roiResultOv = null;
  }
  rebuildOverlays();
  analysis.renderRegression(degree, inside.length, data); // 面板展示拟合方程、R² 与点数
});

$('btnRoiClear').addEventListener('click', () => {
  clearRoi();
  rebuildOverlays();
  analysis.showMessage('已清除选区与区域结果(积分着色 / 拟合曲线)');
});

// ---------- 数据:图像数字化(Origin 风格取点) ----------
// 无校准数学:底图画在画布像素空间,取点直接读当前视口的 pxToX/pxToY 数据坐标(对数轴经变换缝自动正确),
// 因此工作流是「导入底图 → 调整视口使坐标轴读数与图片一致 → 数字化打点逐点点击」。
// 底图不随工作区保存(图片太大);取点以「导入数据面板」为持久化出口(复用既有解析/回归管线)。
let digitizeMode = false;
let digitizedPts = []; // [[x, y], ...] 数据坐标,上限 500
let bgImage = null;    // 底图 HTMLImageElement(仅本次会话,不持久化)

// 状态行:点数 + 最近一点坐标
function updateDigitizeInfo() {
  const el = $('digitizeInfo');
  const n = digitizedPts.length;
  if (!n) { el.textContent = digitizeMode ? '尚未取点:在画布上点击开始(先对齐视口与底图坐标轴)' : ''; return; }
  const f = (v) => Number(v.toPrecision(6)).toString();
  const [x, y] = digitizedPts[n - 1];
  el.textContent = `已取 ${n} 点,最近:(${f(x)}, ${f(y)})`;
}

// 取点十字覆盖层整体重建(追加/撤销/清空后调用)
function refreshDigitizeOv() {
  digitizeOv = digitizedPts.length ? { kind: 'cross', pts: digitizedPts, color: '#ff5252' } : null;
  rebuildOverlays();
}

$('btnBgImport').addEventListener('click', () => $('bgFileInput').click());
$('bgFileInput').addEventListener('change', (e) => {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      bgImage = img;
      plot2d.setBackground(img, Number($('bgOpacity').value));
      analysis.showMessage('底图已加载:滚轮缩放/拖拽平移(或范围输入框)使坐标轴读数与图片一致,再点「数字化打点」');
    };
    img.onerror = () => analysis.showMessage('图片加载失败');
    img.src = String(reader.result ?? '');
  };
  reader.onerror = () => analysis.showMessage('文件读取失败');
  reader.readAsDataURL(file);
});

$('bgOpacity').addEventListener('input', () => {
  if (bgImage) plot2d.setBackground(bgImage, Number($('bgOpacity').value));
});

$('btnBgClear').addEventListener('click', () => {
  bgImage = null;
  plot2d.setBackground(null);
  analysis.showMessage('已清除底图(数字化点保留,可继续编辑或导入数据面板)');
});

function setDigitizeMode(on) {
  if (on === digitizeMode) return;
  digitizeMode = on;
  plot2d.setDigitizeMode(on);
  $('btnDigitize').textContent = on ? '退出打点' : '数字化打点';
  $('digitizeActions').style.display = on ? '' : 'none';
  if (on) {
    if (roiMode) setRoiMode(false); // 与区域选择互斥(都占用画布点击/拖拽)
    analysis.showMessage('数字化打点:点击画布逐点取坐标(读当前视口坐标);此期间拖拽不平移、滚轮仍可缩放,Esc 或再点按钮退出');
  }
  // 退出模式保留取点与底图(便于对照检查;「清空点」/「清除底图」显式移除)
  updateDigitizeInfo();
  updateStatusMode();
}

$('btnDigitize').addEventListener('click', () => setDigitizeMode(!digitizeMode));

// 取点回调:画布原地点击(数据坐标,经 pxToX/pxToY;对数轴自动正确)
plot2d.onDigitizePoint = (x, y) => {
  const next = pushPoint(digitizedPts, [x, y], 500);
  if (!next) { analysis.showMessage('最多 500 个点:可撤销/清空,或先「导入数据面板」'); return; }
  digitizedPts = next;
  refreshDigitizeOv();
  updateDigitizeInfo();
};

$('btnDigitizeUndo').addEventListener('click', () => {
  if (!digitizedPts.length) { analysis.showMessage('没有可撤销的点'); return; }
  digitizedPts = popPoint(digitizedPts);
  refreshDigitizeOv();
  updateDigitizeInfo();
});

$('btnDigitizeClear').addEventListener('click', () => {
  if (!digitizedPts.length) return;
  digitizedPts = [];
  refreshDigitizeOv();
  updateDigitizeInfo();
  analysis.showMessage('已清空数字化点(底图保留)');
});

$('btnDigitizeImport').addEventListener('click', () => {
  if (!digitizedPts.length) { analysis.showMessage('还没有数字化点,先在画布上点击取点'); return; }
  const n = digitizedPts.length;
  importCsvText(pointsToTSV(digitizedPts)); // 复用 CSV 导入路径:写文本框 + 解析为数据表
  analysis.showMessage(`已导入 ${n} 个数字化点到数据面板(覆盖原文本框内容;点「画点」绘制散点或回归)`);
});

// ---------- 工具:交点 ----------
$('btnIntersections').addEventListener('click', async () => {
  const f1 = functions.find((f) => String(f.id) === $('intFn1').value);
  const f2 = functions.find((f) => String(f.id) === $('intFn2').value);
  if (!f1 || !f2 || f1 === f2) { analysis.showMessage('请选择两条不同的 2D 曲线'); return; }
  const spec = (fn) => ({ kind: fn.type === 'implicit2d' ? 'implicit' : 'explicit', expr: fn.expr });
  analysis.showMessage('正在求解交点…');
  const v = plot2d.getView();
  const data = await callCas({
    action: 'intersections',
    curve1: spec(f1),
    curve2: spec(f2),
    xRange: [v.xMin, v.xMax],
    yRange: [v.yMin, v.yMax],
  });
  if (!data) return;
  const markers = data.points
    .filter((p) => p.x.approx != null && p.y.approx != null)
    .map((p) => ({ x: p.x.approx, y: p.y.approx, color: '#ffffff', label: '交点' }));
  plot2d.setMarkers(markers);
  analysis.renderIntersections(f1, f2, data);
});

// ---------- 精度调节 ----------
// 档位 1–10:mcRes 隐式 3D 栅格,nxFactor 隐式 2D 采样倍率(相对画布宽),explicitN 显式 3D 网格
const PRECISION_LEVELS = [
  { mcRes: 24, nxFactor: 0.25, explicitN: 64 },
  { mcRes: 32, nxFactor: 0.4, explicitN: 80 },
  { mcRes: 40, nxFactor: 0.55, explicitN: 100 },
  { mcRes: 56, nxFactor: 0.7, explicitN: 120 },
  { mcRes: 64, nxFactor: 0.85, explicitN: 140 },
  { mcRes: 80, nxFactor: 1.0, explicitN: 160 },
  { mcRes: 96, nxFactor: 1.25, explicitN: 192 },
  { mcRes: 112, nxFactor: 1.5, explicitN: 224 },
  { mcRes: 128, nxFactor: 1.75, explicitN: 288 },
  { mcRes: 160, nxFactor: 2.0, explicitN: 352 },
];

// 档位映射:1–10 用预设表;>10 按档差外推(分辨率设安全上限,防止内存溢出,计算时间不限制)
function levelToConfig(level) {
  if (level <= 10) return PRECISION_LEVELS[level - 1];
  const d = level - 10;
  return {
    mcRes: Math.min(256, 160 + 32 * d),
    nxFactor: Math.min(4, 2.0 + 0.2 * d),
    explicitN: Math.min(512, 352 + 32 * d),
  };
}

let currentPrecision = 6;
function applyPrecision(level) {
  level = Math.max(1, Math.round(level));
  currentPrecision = level;
  const lv = levelToConfig(level);
  $('precisionRange').value = Math.min(10, level); // 滑块只有 1–10,超出时停在 10
  $('precisionInput').value = level;
  plot2d.setPrecision(lv.nxFactor);
  plot3d.setPrecision({ mcRes: lv.mcRes, explicitN: lv.explicitN });
  scheduleAutosave();
}
// 启动即为默认 6 档;滑块松开或输入框回车/失焦时才应用,不操作则一直保持默认
$('precisionRange').addEventListener('change', () => applyPrecision(parseInt($('precisionRange').value, 10)));
$('precisionInput').addEventListener('change', () => {
  const v = parseFloat($('precisionInput').value);
  if (Number.isFinite(v)) applyPrecision(v);
  else $('precisionInput').value = $('precisionRange').value;
});

// 测试钩子:?precision=N
const precisionQuery = new URLSearchParams(location.search).get('precision');
if (precisionQuery) applyPrecision(parseFloat(precisionQuery));

// ---------- 参数 ----------
$('btnAddParam').addEventListener('click', () => {
  const err = params.add(
    $('paramName').value,
    parseFloat($('paramMin').value),
    parseFloat($('paramMax').value),
    parseFloat($('paramValue').value),
  );
  params.showError(err || '');
  if (!err) {
    $('paramName').value = '';
    keyboard.setParams(params.getNames());
  }
});

// ---------- 符号分析 ----------
async function analyzeFn(fn) {
  selectedId = fn.id;
  plot2d.setMarkers([]);
  const markers = await analysis.analyze(fn, params.scope, plot2d.getView(), plot3d.ranges, {
    tRange: [paramRanges.tMin, paramRanges.tMax],
    thRange: [paramRanges.thMin, paramRanges.thMax],
    definitions: namedFuncDefs(),
  });
  // 分析返回时若用户已切换到别的函数,不覆盖标记
  if (markers && selectedId === fn.id && TYPES_2D.includes(fn.type)) {
    plot2d.setMarkers(markers.map((m) => ({ ...m, color: fn.color })));
  }
}

// ---------- 主题 ----------
let currentTheme = 'dark';
function applyTheme(theme) {
  currentTheme = theme === 'light' ? 'light' : 'dark';
  document.body.classList.toggle('light', currentTheme === 'light');
  plot2d.setTheme(currentTheme);
  plot3d.setTheme(currentTheme);
  $('btnTheme').textContent = currentTheme === 'light' ? '🌙 暗色' : '☀ 亮色';
  scheduleAutosave();
}
$('btnTheme').addEventListener('click', () => {
  applyTheme(currentTheme === 'light' ? 'dark' : 'light');
});

// ---------- 保存 / 加载 ----------
const STORAGE_KEY = 'function-plotter-state-v1';

function collectState() {
  return {
    version: 1,
    functions: functions.map((f) => ({ expr: f.expr, visible: f.visible, folderId: f.folderId ?? null })),
    folders: folders.map((fd) => ({ id: fd.id, name: fd.name, collapsed: !!fd.collapsed })),
    params: [...params.params.entries()].map(([name, p]) => ({
      name, min: p.min, max: p.max, value: p.value,
    })),
    paramRanges: { ...paramRanges },
    view2d: plot2d.getView(),
    ranges3d: { ...plot3d.ranges },
    precision: currentPrecision,
    polarGrid: plot2d.polarGrid,
    equalAspect: plot2d.equalAspect,
    piTicks: plot2d.piTicks,
    logX: plot2d.logX,
    logY: plot2d.logY,
    viewLocked: plot2d.viewLocked,
    contours3d: plot3d.showContours,
    opacity3d: plot3d.surfaceOpacity,
    doubleSide3d: plot3d.doubleSide,
    transparentPng: $('chkTransparentPng').checked,
    planes3d: planes3d.map((p) => ({ ...p })),
    theme: currentTheme,
    tab: activeTab,
  };
}

function restoreState(s) {
  if (!s || typeof s !== 'object') return false;
  suppressUndo = true; // 恢复属批量操作,内部 addFunction/params.add 不产生撤销快照
  try {
    clearAllFunctions();
    params.clear();
    // params.add 返回错误消息(成功为 null):收集失败项,结束后统一提示,不再静默忽略
    const failedParams = [];
    for (const p of s.params || []) {
      if (!p || typeof p !== 'object') { failedParams.push('(无效条目)'); continue; }
      const err = params.add(p.name, p.min, p.max, p.value);
      if (err) failedParams.push(`${p.name || '?'}:${err}`);
    }
    keyboard.setParams(params.getNames());
    if (failedParams.length) {
      console.warn('[restoreState] 部分参数恢复失败:', failedParams.join('; '));
      params.showError(`部分参数恢复失败:${failedParams.join('; ')}`);
    }
    // t/u/v/θ 范围逐项校验:脏存档的非法值回退默认值,避免 NaN 传染参数采样
    if (s.paramRanges && typeof s.paramRanges === 'object') {
      for (const k of Object.keys(paramRanges)) {
        if (!(k in s.paramRanges)) continue;
        if (Number.isFinite(s.paramRanges[k])) paramRanges[k] = s.paramRanges[k];
        else {
          paramRanges[k] = PARAM_RANGES_DEFAULT[k];
          console.warn(`[restoreState] paramRanges.${k} 非法,已回退默认值:`, s.paramRanges[k]);
        }
      }
    }
    // 文件夹先于函数恢复(clearAllFunctions 已清空);旧存档无 folders 键 → 空,向后兼容
    for (const fd of s.folders || []) {
      if (fd && Number.isFinite(fd.id) && typeof fd.name === 'string' && fd.name
        && folders.length < MAX_FOLDERS && !folders.some((e) => e.id === fd.id)) {
        folders.push({ id: fd.id, name: fd.name, collapsed: !!fd.collapsed });
      }
    }
    for (const f of s.functions || []) {
      if (addFunction(f.expr)) {
        const fn = functions[functions.length - 1];
        fn.visible = f.visible !== false;
        // folderId 仅当指向已恢复的文件夹时生效,失效引用按未分组处理
        if (f.folderId != null && folders.some((fd) => fd.id === f.folderId)) fn.folderId = f.folderId;
      }
    }
    if (s.view2d) plot2d.setView(s.view2d);
    if (s.ranges3d) plot3d.setRanges(s.ranges3d);
    if (Number.isFinite(s.precision)) applyPrecision(s.precision);
    plot2d.polarGrid = !!s.polarGrid;
    $('chkPolarGrid').checked = plot2d.polarGrid;
    plot2d.equalAspect = !!s.equalAspect;
    $('chkEqualAspect').checked = plot2d.equalAspect;
    plot2d.piTicks = !!s.piTicks;
    $('chkPiTicks').checked = plot2d.piTicks;
    plot2d.logX = !!s.logX;
    $('chkLogX').checked = plot2d.logX;
    plot2d.logY = !!s.logY;
    $('chkLogY').checked = plot2d.logY;
    plot2d.viewLocked = !!s.viewLocked;
    $('chkLockView').checked = plot2d.viewLocked;
    plot3d.showContours = !!s.contours3d;
    $('chkContours').checked = plot3d.showContours;
    if (Number.isFinite(s.opacity3d)) plot3d.setSurfaceOpacity(s.opacity3d);
    $('opacityRange').value = plot3d.surfaceOpacity;
    plot3d.setDoubleSide(s.doubleSide3d !== false);
    $('chkDoubleSide').checked = plot3d.doubleSide;
    $('chkTransparentPng').checked = !!s.transparentPng;
    planes3d.splice(0);
    for (const p of s.planes3d || []) {
      if (p && ['x', 'y', 'z'].includes(p.axis) && typeof p.text === 'string'
        && planes3d.length < MAX_PLANES) {
        planes3d.push({ axis: p.axis, text: p.text });
      }
    }
    syncPlanes();
    applyTheme(s.theme || 'dark');
    setTab(s.tab === '3d' ? '3d' : '2d');
    renderFuncList();
    redraw();
    syncRangeInputs();
    // 工具覆盖层(切线/积分/解曲线/数据散点等)引用旧工作区的函数与数据,属瞬态产物,恢复时整体清空,
    // 消除「撤销删除函数后幽灵切线仍在画」;斜率场/数字化打点与模式状态联动,不在此清理
    transientOv = null;
    slopeSolutions.length = 0;
    dataPointsOv = null;
    regCurveOv = null;
    histOv = null;
    roiResultOv = null;
    rebuildOverlays();
    return true;
  } catch (e) {
    console.error('状态恢复失败', e);
    return false;
  } finally {
    suppressUndo = false;
  }
}

// ---------- 撤销 / 重做 ----------
// 快照为 collectState 的 JSON;用户级操作(增/删/改/清空/参数增删/加载)前先 pushUndo
const undoStack = [];
const redoStack = [];
let suppressUndo = false;
const UNDO_LIMIT = 50;

function pushUndo() {
  if (suppressUndo) return;
  undoStack.push(JSON.stringify(collectState()));
  if (undoStack.length > UNDO_LIMIT) undoStack.shift();
  redoStack.length = 0; // 新操作清空重做栈
}

function undo() {
  if (!undoStack.length) return;
  const snapshot = undoStack.pop();
  const current = JSON.stringify(collectState());
  // 恢复失败:快照回栈、不把当前态压入 redo 栈,避免历史点丢失且 redo 栈被污染
  if (!restoreState(JSON.parse(snapshot))) {
    undoStack.push(snapshot);
    console.warn('[undo] 状态恢复失败');
    $('statusMode').textContent = '撤销失败:状态恢复失败';
    return;
  }
  redoStack.push(current);
}

function redo() {
  if (!redoStack.length) return;
  const snapshot = redoStack.pop();
  const current = JSON.stringify(collectState());
  // 恢复失败:快照回栈、不把当前态压入 undo 栈,避免历史点丢失且 undo 栈被污染
  if (!restoreState(JSON.parse(snapshot))) {
    redoStack.push(snapshot);
    console.warn('[redo] 状态恢复失败');
    $('statusMode').textContent = '重做失败:状态恢复失败';
    return;
  }
  undoStack.push(current);
}

// 顶栏撤销/重做图标按钮(快捷键 Ctrl+Z / Ctrl+Y 见「快捷键」一节)
$('btnUndo').addEventListener('click', undo);
$('btnRedo').addEventListener('click', redo);

function saveStateToFile() {
  const blob = new Blob([JSON.stringify(collectState(), null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = '函数图像.json';
  a.click();
  URL.revokeObjectURL(a.href);
}

$('btnSave').addEventListener('click', saveStateToFile);
$('btnLoad').addEventListener('click', () => $('fileInput').click());
$('fileInput').addEventListener('change', async () => {
  const file = $('fileInput').files[0];
  $('fileInput').value = '';
  if (!file) return;
  try {
    const s = JSON.parse(await file.text());
    pushUndo(); // 加载前快照,可撤销
    if (!restoreState(s)) { undoStack.pop(); analysis.showMessage('加载失败:文件格式不正确'); }
  } catch (e) {
    analysis.showMessage('加载失败:' + e.message);
  }
});

// localStorage 自动保存(防抖);启动时无查询串才恢复,保证演示/截图场景纯净
let _saveTimer = null;
function scheduleAutosave() {
  clearTimeout(_saveTimer);
  _saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(collectState()));
    } catch { /* 存储不可用时忽略 */ }
  }, 500);
}

function restoreFromLocal() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return false;
    return restoreState(JSON.parse(raw));
  } catch {
    return false;
  }
}

// ---------- 快捷键 ----------
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) && e.key !== 'Delete') return;
  const tag = (e.target && e.target.tagName) || '';
  const k = e.key.toLowerCase();
  // 撤销/重做(输入框内不拦截,保留原生文本撤销)
  if ((e.ctrlKey || e.metaKey) && tag !== 'INPUT' && tag !== 'TEXTAREA') {
    if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return; }
    if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); redo(); return; }
  }
  if (e.key === 'Delete') {
    // 输入框内不拦截
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (selectedId != null) {
      const fn = functions.find((f) => f.id === selectedId);
      if (fn) {
        pushUndo();
        const i = functions.indexOf(fn);
        if (i >= 0) functions.splice(i, 1);
        if (fn.namedName) unregisterNamedFunc(fn.id, fn.namedName);
        selectedId = null;
        plot2d.setMarkers([]);
        renderFuncList();
        redraw();
      }
    }
    return;
  }
  if (k === 's') { e.preventDefault(); saveStateToFile(); }
  else if (k === 'o') { e.preventDefault(); $('fileInput').click(); }
  else if (k === 'e') { e.preventDefault(); $('btnExport').click(); }
});

// ---------- 原生菜单动作分发 ----------
// Electron 主进程把菜单点击经 'menu-action' 通道转发至此;浏览器直开时无此桥接,仅注册跳过
// 全部复用既有按钮点击:checkbox 翻转 .checked 后派发 change,保证与界面交互路径完全一致
// menuActions 表与命令搜索(Ctrl+K)共用同一 dispatch,见下方「命令搜索」一节
const toggleChk = (id) => {
  const el = $(id);
  el.checked = !el.checked;
  el.dispatchEvent(new Event('change'));
};
const menuActions = {
  'new': () => $('btnClearAll').click(), // 清空函数/文件夹(参数保留,见 btnClearAll 处理)
  'open': () => $('btnLoad').click(),
  'save': () => $('btnSave').click(),
  'share': () => $('btnShare').click(),
  'export-png': () => $('btnExport').click(),
  'export-svg': () => $('btnExportSVG').click(),
  'export-pdf': () => $('btnExportPDF').click(),
  'export-html': () => $('btnExportHTML').click(),
  'export-py': () => $('btnExportPy').click(),
  'undo': () => $('btnUndo').click(),
  'redo': () => $('btnRedo').click(),
  'text-mode': () => $('btnTextMode').click(),
  'reset-view': () => $('btnResetView').click(),
  'toggle-equal-aspect': () => toggleChk('chkEqualAspect'),
  'toggle-pi-ticks': () => toggleChk('chkPiTicks'),
  'toggle-polar-grid': () => toggleChk('chkPolarGrid'),
  'toggle-log-x': () => toggleChk('chkLogX'),
  'toggle-log-y': () => toggleChk('chkLogY'),
  'toggle-lock-view': () => toggleChk('chkLockView'),
  'toggle-theme': () => $('btnTheme').click(),
  'help': () => $('btnHelp').click(),
  'command-palette': () => { if (palette) palette.open(); }, // 原生菜单「命令搜索…」(palette 初始化前到达则忽略)
  'about': () => {
    const info = window.appInfo || {};
    analysis.showMessage(`${info.description || 'Dachiver'} — 版本 ${info.version || '未知'}`);
  },
};
if (window.onMenuAction) {
  window.onMenuAction((id) => {
    const fn = menuActions[id];
    if (fn) fn();
  });
}

// 「帮助」按钮、菜单「使用手册」(F1 经 menu-action 到达)与 Ctrl+K「使用手册」命令共用的手册模态框
// 内容与搜索见 helpdoc.js;onOpen 关闭命令面板,命令面板打开时亦关闭手册(两个覆盖层互斥)
let palette = null;
const helpModal = initHelpModal({ onOpen: () => { if (palette) palette.close(); } });
$('btnHelp').addEventListener('click', () => helpModal.open());

// ---------- 命令搜索(Ctrl+K) ----------
// 注册表:22 个菜单动作(与原生菜单共用 menuActions dispatch 表)+ 工具定位 + 示例库;过滤逻辑见 commands.js
// 工具命令定位:展开所属手风琴组、按需切换信息面板标签、滚动到位并聚焦首个输入(不直接点击,避免误提交)
function focusEl(el) {
  if (!el) return;
  if (el.closest('#infoTabData')) setInfoTab('data');
  else if (el.closest('#infoTabAnalysis')) setInfoTab('analysis');
  sidebarAcc.open(el);
  toolsAcc.open(el);
  el.scrollIntoView({ block: 'center' });
  el.focus({ preventScroll: true });
  if (typeof el.select === 'function') el.select();
}

const commandRegistry = [];
{
  const addCmd = (id, title, keywords, category, run) => {
    commandRegistry.push({ id, title, keywords, category, run });
  };
  // 菜单动作:分类对齐原生菜单(文件/编辑/视图/导出/帮助)
  const MENU_CMDS = [
    ['new', '新建工作区', '新建 清空 new clear', '文件'],
    ['open', '打开…', '打开 加载 open load json ctrl+o', '文件'],
    ['save', '保存', '保存 save ctrl+s json', '文件'],
    ['share', '分享链接', '分享 链接 share link url', '文件'],
    ['export-png', '导出 PNG', '导出 图片 export png ctrl+e', '导出'],
    ['export-svg', '导出 SVG', '导出 矢量 export svg', '导出'],
    ['export-pdf', '导出 PDF', '导出 矢量 export pdf', '导出'],
    ['export-html', '导出 HTML', '导出 网页 报告 export html iframe', '导出'],
    ['export-py', '导出 Python', '导出 脚本 export python matplotlib py', '导出'],
    ['undo', '撤销', '撤销 undo ctrl+z', '编辑'],
    ['redo', '重做', '重做 redo ctrl+y', '编辑'],
    ['text-mode', '文本模式', '文本 批量 编辑 text mode', '编辑'],
    ['reset-view', '重置视图', '重置 视图 reset view 默认范围', '视图'],
    ['toggle-equal-aspect', '等轴(1:1)', '等轴 比例 equal aspect', '视图'],
    ['toggle-pi-ticks', 'x 轴 π 刻度', '刻度 pi ticks π', '视图'],
    ['toggle-polar-grid', '极坐标网格', '极坐标 网格 polar grid', '视图'],
    ['toggle-log-x', 'x 轴对数刻度', '对数 log x 轴', '视图'],
    ['toggle-log-y', 'y 轴对数刻度', '对数 log y 轴', '视图'],
    ['toggle-lock-view', '锁定视口', '锁定 视口 lock view 禁止缩放', '视图'],
    ['toggle-theme', '明暗主题切换', '主题 暗色 亮色 theme dark light', '视图'],
    ['help', '使用手册', '帮助 手册 help manual 快捷键', '帮助'],
    ['about', '关于', '关于 版本 about version', '帮助'],
  ];
  for (const [id, title, keywords, category] of MENU_CMDS) {
    addCmd('menu-' + id, title, keywords, category, () => menuActions[id]());
  }
  // 工具:需输入的命令定位到对应控件;无必需输入的开关类(区域选择/追踪)直接点击
  const focusTool = (elId) => () => focusEl($(elId));
  addCmd('tool-tangent', '切线', '切线 法线 tangent qiexian', '工具', focusTool('tanFn'));
  addCmd('tool-integral', '积分', '积分 定积分 integral jifen', '工具', focusTool('intFn'));
  addCmd('tool-arclength', '弧长', '弧长 曲线长度 arclength huchang', '工具', focusTool('intFn'));
  addCmd('tool-volume', '体积(旋转体)', '体积 旋转体 volume tiji xuanzhuan', '工具', focusTool('intFn'));
  addCmd('tool-area', '面积(两曲线间)', '面积 曲线间 area mianji', '工具', focusTool('areaFn1'));
  addCmd('tool-taylor', '泰勒展开', '泰勒 展开 taylor taile', '工具', focusTool('tylFn'));
  addCmd('tool-riemann', '黎曼和', '黎曼和 矩形 求和 riemann limanhe', '工具', focusTool('intFn'));
  addCmd('tool-slopefield', '斜率场', '斜率场 微分方程 解曲线 slope field ode xielv', '工具', focusTool('sfExpr'));
  addCmd('tool-phase', '相图', '相图 向量场 流线 零倾线 phase portrait xiangtu', '工具', focusTool('vfFn'));
  addCmd('tool-intersections', '交点', '交点 求解 intersection jiaodian', '工具', focusTool('intFn1'));
  addCmd('tool-roi', '区域选择', '区域选择 框选 roi region quyu', '工具', () => $('btnRoi').click());
  addCmd('tool-tanplane', '切平面(3D)', '切平面 法向量 tangent plane qiepingmian 3d', '工具', focusTool('tpFn'));
  addCmd('tool-plane', '加平面(3D 截面)', '截面 平面 plane section jiemian pingmian 3d', '工具', focusTool('planeVal'));
  addCmd('tool-distplot', '分布绘制', '分布 正态 绘制 distribution pdf cdf fenbu', '工具', focusTool('distSel'));
  addCmd('tool-distprob', '区间概率', '区间 概率 probability gailv', '工具', focusTool('distA'));
  addCmd('tool-distquantile', '分位数', '分位数 quantile fenweishu', '工具', focusTool('distQ'));
  addCmd('tool-trace', '追踪(悬停取点)', '追踪 取点 悬停 trace zhuizong', '工具', () => $('chkTrace').click());
  // 示例库:与「加载示例」按钮同一路径(loadExample)
  EXAMPLES.forEach((ex, i) => {
    addCmd('example-' + i, ex.name, `示例 example shili ${ex.exprs[0]}`, '示例', () => loadExample(ex));
  });
  palette = initCommandPalette(() => commandRegistry, { onOpen: () => helpModal.close() });
  // 顶栏「🔍 命令」按钮:Ctrl+K 的可见入口
  $('btnCommands').addEventListener('click', () => palette.open());
}

// ---------- 初始示例 ----------
// 优先级:演示场景 > 分享链接(#s=)> localStorage 恢复 > 首次运行引导
function stateFromHash() {
  const m = location.hash.match(/#s=([A-Za-z0-9+/=]+)/);
  if (!m) return null;
  try {
    const bytes = Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

// 首次运行引导:无分享链接且无 localStorage 存档时,加载展示性示例并自动打开使用手册
// 注:该分支本身只在「无存档」时进入;plotter_welcomed 标记的语义是「用户曾见过引导」——
// 手册只自动打开这一次,之后即使清空存档重开也不再打扰
const WELCOMED_KEY = 'plotter_welcomed';
function loadWelcomeExamples() {
  addFunction('sin(x)');
  addFunction('r=cos(3*θ)'); // 三叶玫瑰线(EXAMPLES 首条同款),顺带开启极坐标网格展示效果
  plot2d.polarGrid = true;
  $('chkPolarGrid').checked = true;
  let welcomed = false;
  try { welcomed = localStorage.getItem(WELCOMED_KEY) === '1'; } catch { /* 存储不可用时按未见过处理 */ }
  if (!welcomed) {
    try { localStorage.setItem(WELCOMED_KEY, '1'); } catch { /* 存储不可用时忽略 */ }
    helpModal.open(); // 手册默认落在首条「五分钟上手:画第一条曲线」
  }
}

const demoNameInit = new URLSearchParams(location.search).get('demo');
const hashState = demoNameInit ? null : stateFromHash();
if (hashState) {
  if (!restoreState(hashState)) addFunction('sin(x)');
} else if (!demoNameInit && !location.search.includes('precision=')) {
  if (!restoreFromLocal()) loadWelcomeExamples();
} else if (!demoNameInit) {
  addFunction('sin(x)');
}
syncRangeInputs();

// ---------- 开发/测试场景:?demo=xxx ----------
const demoName = new URLSearchParams(location.search).get('demo');
if (demoName) runDemo(demoName);

async function runDemo(name) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  clearAllFunctions();
  if (name === 'implicit2d') {
    addFunction('x^2+y^2=9');
    addFunction('x^3+y^3=3*x*y');
  } else if (name === '3d') {
    addFunction('sin(sqrt(x^2+y^2))');
    addFunction('x^2+y^2+z^2=64');
  } else if (name === 'analysis') {
    addFunction('(x^2-2)/(x-1)');
    await sleep(300);
    analyzeFn(functions[0]);
    return;
  } else if (name === 'params') {
    params.add('a', -5, 5, 1);
    keyboard.setParams(params.getNames());
    addFunction('sin(a*x)');
    return;
  } else if (name === 'param2') {
    addFunction('t-sin(t), 1-cos(t)'); // 摆线
    addFunction('cos(3*t)*cos(t), cos(3*t)*sin(t)'); // 三叶玫瑰线
  } else if (name === 'param3d') {
    addFunction('cos(t), sin(t), t/3'); // 螺旋线
    addFunction('(3+cos(v))*cos(u), (3+cos(v))*sin(u), sin(v)'); // 圆环面
  } else if (name === 'polar') {
    addFunction('r=cos(3*θ)'); // 三叶玫瑰线
    addFunction('r=1+sin(θ)'); // 心脏线
    addFunction('r=θ/2{θ>0}'); // 螺线(定义域限制)
    plot2d.polarGrid = true;
    $('chkPolarGrid').checked = true;
  } else if (name === 'inequality') {
    addFunction('y>x^2');
    addFunction('x^2+y^2<=9');
    addFunction('y<sin(x){x>-3}{x<3}');
  } else if (name === 'pw') {
    addFunction('pw(x<0, x^2, x)');
    addFunction('pw(x<-2, -2, x>2, 2, sin(x))');
  } else if (name === 'edit') {
    addFunction('x^2/4');
    await sleep(200);
    const err = editFunction(functions[0], 'sin(x)+1');
    console.log('[demo-edit] err=', err, '| expr=', functions[0].expr, '| id kept:', functions[0].id);
    undo(); // 撤销编辑应恢复 x^2/4
    console.log('[demo-edit] after undo expr=', functions[0].expr);
    redo();
    console.log('[demo-edit] after redo expr=', functions[0].expr);
  } else if (name === 'undo') {
    addFunction('x^2/4');
    addFunctionWithUndo('sin(x)');
    addFunctionWithUndo('cos(x)');
    await sleep(100);
    undo();
    undo();
    console.log('[demo-undo] after 2x undo:', functions.map((f) => f.expr).join(' | '));
    redo();
    console.log('[demo-undo] after 1x redo:', functions.map((f) => f.expr).join(' | '));
  } else if (name === 'gallery') {
    loadExample(EXAMPLES[0]); // 三叶玫瑰
    loadExample(EXAMPLES[6]); // 李萨如
    loadExample(EXAMPLES[3]); // 蝴蝶曲线
    console.log('[demo-gallery] loaded:', functions.map((f) => f.expr).join(' | '));
  } else if (name === 'areabetween') {
    addFunction('sin(x)');
    addFunction('x^2/8');
    await sleep(300);
    $('areaFn1').value = functions[0].id;
    $('areaFn2').value = functions[1].id;
    $('areaA').value = '0';
    $('areaB').value = 'pi';
    $('btnArea').click();
    return;
  } else if (name === 'arclength') {
    addFunction('sin(x)');
    await sleep(300);
    $('intFn').value = functions[0].id;
    $('intA').value = '0';
    $('intB').value = 'pi';
    $('btnArc').click();
    return;
  } else if (name === 'volume') {
    addFunction('sqrt(x)');
    await sleep(300);
    $('intFn').value = functions[0].id;
    $('intA').value = '0';
    $('intB').value = '4';
    $('btnVolume').click();
    return;
  } else if (name === 'taylor') {
    addFunction('e^x');
    await sleep(300);
    $('tylFn').value = functions[0].id;
    $('tylX').value = '0';
    $('tylN').value = '4';
    $('btnTaylor').click();
    return;
  } else if (name === 'tanimplicit') {
    addFunction('x^2+y^2=9');
    await sleep(300);
    $('tanFn').value = functions[0].id;
    syncTanY();
    $('tanX').value = '0';
    $('tanY').value = '3';
    $('btnTangent').click();
    return;
  } else if (name === 'equalaspect') {
    addFunction('x^2+y^2=9');
    plot2d.equalAspect = true;
    $('chkEqualAspect').checked = true;
    redraw();
  } else if (name === 'riemann') {
    addFunction('x^2/4');
    await sleep(300);
    $('intFn').value = functions[0].id;
    $('intA').value = '0';
    $('intB').value = '4';
    $('rimN').value = '8';
    $('btnRiemann').click();
    return;
  } else if (name === 'slopefield') {
    $('sfExpr').value = 'x+y';
    $('btnSlopeField').click();
    $('sfX0').value = '0';
    $('sfY0').value = '1';
    $('btnSlopeAdd').click();
    await sleep(200);
    return;
  } else if (name === 'regression') {
    $('dataInput').value = '0 1\n1 3\n2 5\n3 7\n4 9.5\n5 10.8';
    $('btnDataPlot').click();
    $('btnReg1').click();
    return;
  } else if (name === 'invtrace') {
    addFunction('x^2+y^2=9');
    $('chkTrace').checked = true;
    plot2d.traceMode = true;
    await sleep(400);
    // 合成悬停:靠近圆右端 (3,0) 处,验证隐式曲线吸附
    const rect = canvas2d.getBoundingClientRect();
    canvas2d.dispatchEvent(new MouseEvent('mousemove', {
      clientX: rect.left + rect.width * 0.66,
      clientY: rect.top + rect.height * 0.5,
      bubbles: true,
    }));
    return;
  } else if (name === 'piticks') {
    addFunction('sin(x)');
    plot2d.piTicks = true;
    $('chkPiTicks').checked = true;
    redraw();
  } else if (name === 'share') {
    // 分享链接:collectState → hash → 解析 → 恢复 往返自检
    addFunction('x^2/4');
    params.add('a', -5, 5, 2);
    keyboard.setParams(params.getNames());
    addFunction('sin(a*x)');
    const json = JSON.stringify(collectState());
    const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(json)));
    location.hash = '#s=' + b64;
    const s = stateFromHash();
    console.log('[demo-share] roundtrip ok:', !!s, '| fns:', s ? s.functions.map((f) => f.expr).join(' | ') : '-');
    if (s) {
      restoreState(s);
      console.log('[demo-share] restored fns:', functions.map((f) => f.expr).join(' | '), '| params:', params.getNames().join(','));
    }
    return;
  } else if (name === 'named') {
    addFunction('f(x)=x^2');
    addFunction('f(x-1)+2');
    addFunction('g(x)=f(x)/4');
    addFunction('P=(1, f(1))');
  } else if (name === 'tangent') {
    addFunction('x^2/4');
    await sleep(300);
    $('tanFn').value = functions[0].id;
    $('tanX').value = 'sqrt(2)';
    $('btnTangent').click();
    return;
  } else if (name === 'integral') {
    addFunction('sin(x)+1');
    await sleep(300);
    $('intFn').value = functions[0].id;
    $('intA').value = '0';
    $('intB').value = 'pi';
    $('btnIntegral').click();
    return;
  } else if (name === 'intersect') {
    addFunction('x^2/4');
    addFunction('x^2+y^2=9');
    await sleep(300);
    $('intFn1').value = functions[0].id;
    $('intFn2').value = functions[1].id;
    $('btnIntersections').click();
    return;
  } else if (name === 'anim') {
    params.add('a', -5, 5, 1);
    keyboard.setParams(params.getNames());
    addFunction('sin(a*x)');
    await sleep(200);
    params.togglePlay('a');
    return;
  } else if (name === 'trace') {
    addFunction('sin(x)');
    addFunction('r=2');
    $('chkTrace').checked = true;
    plot2d.traceMode = true;
    await sleep(400);
    // 合成悬停事件验证吸附(截图模式下没有真实鼠标)
    const rect = canvas2d.getBoundingClientRect();
    canvas2d.dispatchEvent(new MouseEvent('mousemove', {
      clientX: rect.left + rect.width * 0.6,
      clientY: rect.top + rect.height * 0.35,
      bubbles: true,
    }));
    return;
  } else if (name === 'save') {
    // 保存→清空→恢复 往返自检
    addFunction('f(x)=x^2/4');
    params.add('a', -5, 5, 2);
    keyboard.setParams(params.getNames());
    addFunction('cos(a*x)');
    addFunction('r=1.5');
    await sleep(200);
    const s = collectState();
    clearAllFunctions();
    params.clear();
    await sleep(200);
    restoreState(s);
    return;
  } else if (name === 'theme') {
    addFunction('sin(x)');
    addFunction('x^2+y^2=16');
    applyTheme('light');
    return;
  } else if (name === 'svg') {
    addFunction('sin(x)');
    addFunction('r=1.5');
    addFunction('(2, 1)');
    await sleep(300);
    plot2d.exportSVG(); // 触发一次导出(截图模式仅验证无运行错误)
    return;
  } else if (name === 'help') {
    addFunction('sin(x)');
    $('btnHelp').click(); // 打开使用手册模态框(F1/菜单/按钮同一入口)
    return;
  }
  renderFuncList();
  redraw();
}
