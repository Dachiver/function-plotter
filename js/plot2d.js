// 2D 画布:显函数折线 + 隐式曲线(marching squares)+ 参数曲线 + 向量场 + 网格/坐标轴 + 缩放平移
// 两阶段渲染:交互中出草稿分辨率,停止 250ms 后自动重绘精细分辨率
import { marchingSquares } from './marching.js';
import { gpuAvailable, drawImplicitGPU, exprToGLSL } from './glimplicit.js';
import { exprToComplexGLSL, gpuComplexAvailable, drawComplexGPU, renderComplexCPU } from './glcomplex.js';
import { clampLogRange, logTicks, decadeLabel } from './scale.js';
import { cobwebIterate } from './dynamics.js';
import { rectNormalize, hitHandle } from './roi.js';
import { buildPDF, parseColor } from './pdfexp.js';

// 明暗两套画布配色
const PALETTES = {
  dark: { bg: '#14141f', grid: '#2a2a3d', axis: '#5a5a7a', label: '#8a8aa5', stroke: '#ffffff' },
  light: { bg: '#ffffff', grid: '#e4e6f0', axis: '#9aa0b5', label: '#6a6a80', stroke: '#1e1e2e' },
};

// SVG 坐标格式化(两位小数)
function f2s(n) {
  return Number(n.toFixed(2));
}

// 折线段数组 [{cmd:'M'|'L', x, y}] → SVG path d 字符串(与原先内联拼接格式一致:`M12 34L56 78`)
function segsToD(segs) {
  let d = '';
  for (const s of segs) d += `${s.cmd}${s.x} ${s.y}`;
  return d;
}

export class Plot2D {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.view = { xMin: -10, xMax: 10, yMin: -6, yMax: 6 };
    this.functions = []; // [{ eval, type, color, visible, paramRanges? }]
    this.markers = [];   // [{ x, y, color, label }]
    this.theme = 'dark';
    this.onViewChange = null; // 视图被鼠标改变后的回调(用于同步范围输入框)
    this.precision = 1.0;     // 隐式/参数曲线精细档采样密度(相对画布宽度的倍率)
    this.paramScope = null;   // 可变参数作用域(GPU 隐式渲染内联参数值;renderer 注入)
    this.defsVersion = 0;     // 命名函数定义版本(renderer 在定义变化时递增,用于采样缓存键)
    this._gridCache = new Map(); // fnId → { key, values } 隐式/不等式 CPU 采样网格缓存
    this._cmapCache = new Map(); // fnId → { key, data, rw, rh } 复变域着色 CPU 像素缓存
    this._cmapCanvas = null;     // 复变域着色 CPU 路径的离屏合成画布(懒创建)
    this.polarGrid = false;   // true 时使用极坐标网格(同心圆+射线)替代直角网格
    this.equalAspect = false; // true 时强制 x、y 单位长度一致(按画布比例重算 y 跨度)
    this.piTicks = false;     // true 时 x 轴刻度以 π 的分数显示(π/2、3π/4 …)
    this.logX = false;        // true 时 x 轴对数刻度(视图范围仍为数据坐标,仅正数可见)
    this.logY = false;        // true 时 y 轴对数刻度
    this.viewLocked = false;  // true 时禁用滚轮缩放与拖拽平移(范围输入框仍可修改)
    this.overlays = [];       // 工具覆盖层:[{ kind:'line', m, b, color } | { kind:'shade', eval, a, b, color }]
    this.traceMode = false;   // 追踪模式:悬停吸附最近曲线点
    this.traceTip = null;     // 追踪提示框 HTML 元素
    this.onTraceLock = null;  // 追踪模式下点击锁定点的回调
    this.onPlotClick = null;  // 画布原地点击回调(数据坐标);设置后优先于追踪锁定(斜率场点击加解曲线用)
    this._traceCandidate = null;
    this._traceExact = null;  // 锁定点的精确坐标(异步 CAS 结果,坐标吻合时叠加到提示框)
    this._tipArgs = null;     // 最近一次提示框参数,供精确值返回后重绘
    this._drag = null;
    this._fineTimer = null;
    this._draftRaf = null;    // 待执行的合帧草稿 requestAnimationFrame id(null 表示无)
    this.roiMode = false;   // 区域选择模式:拖拽画矩形选区(此期间拖拽不平移;滚轮缩放仍可用)
    this.roiRect = null;    // 当前选区(数据坐标 {xMin,xMax,yMin,yMax};renderer 经 setRoiRect 同步/清除)
    this.onRoiChange = null; // 选区变化回调(rect, done);done=true 表示一次拖拽结束
    this._roiDrag = null;   // 进行中的选区拖拽({kind:'new'|'move'|'resize', ...})
    this.digitizeMode = false; // 数字化取点模式:原地点击追加取点(同 ROI 思路,此期间拖拽不平移;滚轮缩放仍可用)
    this.onDigitizePoint = null; // 取点回调(数据坐标 x, y;经 pxToX/pxToY 变换缝,对数轴自动正确)
    this.onMouseMove = null;  // 悬停回调(数据坐标 x, y;离开画布时传 null, null,供状态栏坐标显示)
    this.background = null;   // 底图 { image, opacity }:图像数字化时衬在网格之下(画布像素空间,不随视图动)
    this._bindEvents();
    new ResizeObserver(() => this.renderDraftThenFine()).observe(canvas.parentElement);
  }

  setFunctions(fns) {
    this.functions = fns;
    // 清理已删除函数的采样缓存
    const ids = new Set(fns.map((f) => f.id));
    for (const id of this._gridCache.keys()) {
      if (!ids.has(id)) this._gridCache.delete(id);
    }
    for (const id of this._cmapCache.keys()) {
      if (!ids.has(id)) this._cmapCache.delete(id);
    }
    this.render();
  }
  setMarkers(markers) { this.markers = markers; this.render(); }

  // 主题切换(明暗)
  setTheme(theme) {
    this.theme = theme;
    this.render();
  }

  _pal() { return PALETTES[this.theme] || PALETTES.dark; }

  // 设置精细档采样密度倍率
  setPrecision(factor) {
    this.precision = factor;
    this.render('fine');
  }

  getView() { return { ...this.view }; }

  // 视口字段白名单校验:存档/分享链接可能带脏数据(如 xMin:"abc"),逐项 Number.isFinite 校验,
  // 非法字段保留当前值;一个有效字段都没有时整体忽略。绝不抛异常(renderer.restoreState 依赖)
  setView(v) {
    let applied = 0;
    if (v && typeof v === 'object') {
      for (const k of ['xMin', 'xMax', 'yMin', 'yMax']) {
        if (!(k in v)) continue;
        if (Number.isFinite(v[k])) { this.view[k] = v[k]; applied++; }
        else console.warn(`[plot2d] setView: 忽略非法字段 ${k}=`, v[k]);
      }
    }
    if (!applied) {
      console.warn('[plot2d] setView: 无有效视口字段,本次调用已忽略', v);
      return;
    }
    this.render();
  }

  // 工具覆盖层(切线、积分面积等);传入 [] 清除
  setOverlays(overlays) {
    this.overlays = overlays || [];
    this.render();
  }

  // 区域选择模式开关:进入时十字光标,退出时丢弃进行中的拖拽并恢复默认光标
  setRoiMode(on) {
    this.roiMode = on;
    this.canvas.classList.toggle('roi-active', on);
    this._roiDrag = null;
    this.canvas.style.cursor = on ? 'crosshair' : '';
  }

  // 设置/清除区域选择选区(数据坐标;null 清除)。选区存数据坐标,视图缩放平移后仍指向同一区域
  setRoiRect(rect) {
    this.roiRect = rect;
    this.render();
  }

  // 底图(图像数字化取点用):image 为 HTMLImageElement/ImageBitmap,null 清除;opacity 0.2–1
  // 底图衬在画布像素空间(覆盖整个绘图区),不参与保存;与图片坐标轴的对齐靠用户调整视口完成
  setBackground(image, opacity = 0.5) {
    this.background = image ? { image, opacity } : null;
    this.render();
  }

  // 数字化取点模式开关:进入时十字光标(与区域选择同思路;此期间拖拽不平移,原地点击加点)
  setDigitizeMode(on) {
    this.digitizeMode = on;
    this.canvas.classList.toggle('digitize-active', on);
    this.canvas.style.cursor = on ? 'crosshair' : '';
  }

  // 清除追踪状态(关闭追踪模式时调用)
  clearTrace() {
    this._traceCandidate = null;
    this._traceExact = null;
    this._tipArgs = null;
    this._showTip(null);
    this.render();
  }

  // 锁定点的精确坐标(异步 CAS 结果):与当前吸附点吻合时叠加显示
  setTraceExact(exact) {
    this._traceExact = exact;
    const a = this._tipArgs;
    if (a) this._showTip(a[0], a[1], a[2], a[3], a[4], a[5]);
  }

  resetView() {
    this.view.xMin = this.logX ? 0.1 : -10;
    this.view.xMax = 10;
    this._autoFitY();
    this._clampLogAxes();
    this.render();
    this.onViewChange && this.onViewChange();
  }

  // 以画布中心为锚点按 factor 缩放视口(角部 ＋/− 按钮用;与滚轮缩放同一套绘图坐标空间数学)
  zoomAtCenter(factor) {
    if (this.viewLocked) return; // 锁定视口:与滚轮缩放同门控
    this._clampLogAxes();
    const b = this._plotBounds();
    const au = (b.u0 + b.u1) / 2;
    const aw = (b.w0 + b.w1) / 2;
    const zoom = (min, max, a) => {
      const nMin = a - (a - min) * factor;
      const nMax = a + (max - a) * factor;
      const span = nMax - nMin;
      if (span < 1e-9 || span > 1e9) return [min, max];
      return [nMin, nMax];
    };
    const v = this.view;
    [v.xMin, v.xMax] = zoom(b.u0, b.u1, au).map((u) => this._gx(u));
    [v.yMin, v.yMax] = zoom(b.w0, b.w1, aw).map((w) => this._gy(w));
    this.render('draft');
    this._scheduleFine();
    this.onViewChange && this.onViewChange();
  }

  // 根据可见显函数在 x∈[-10,10] 上的取值自适应 y 范围(对数轴按绘图坐标均匀采样)
  _autoFitY() {
    const b = this._plotBounds();
    let lo = Infinity, hi = -Infinity;
    for (const fn of this.functions) {
      if (fn.type !== 'explicit2d' || !fn.visible) continue;
      for (let i = 0; i <= 400; i++) {
        const x = this._gx(b.u0 + (i / 400) * (b.u1 - b.u0));
        const y = fn.eval(x);
        if (Number.isFinite(y) && Math.abs(y) < 1e6) {
          if (y < lo) lo = y;
          if (y > hi) hi = y;
        }
      }
    }
    if (lo > hi) { lo = -6; hi = 6; }
    if (hi - lo < 1e-6) { lo -= 1; hi += 1; }
    const pad = (hi - lo) * 0.12;
    this.view.yMin = lo - pad;
    this.view.yMax = hi + pad;
  }

  exportPNG(filename = '函数图像.png') {
    const a = document.createElement('a');
    a.download = filename;
    a.href = this.canvas.toDataURL('image/png');
    a.click();
  }

  // 返回 2D 视图的 SVG 字符串(不触发下载,供 SVG 导出与 HTML 导出内嵌复用)
  buildSVG() {
    const scene = this._buildScene();
    return scene ? scene.svg : null;
  }

  // 导出 2D 视图为 SVG 矢量图(网格 + 曲线 + 不等式区域填充 + 标记及标签)
  exportSVG(filename = '函数图像.svg') {
    const svg = this.buildSVG();
    if (!svg) return;
    const blob = new Blob([svg], { type: 'image/svg+xml' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  // 导出 2D 视图为 PDF 矢量图(与 SVG 同一场景构建;页面尺寸 = 画布 CSS 像素,1px=1pt)
  async exportPDF(filename = '函数图像.pdf') {
    const scene = this._buildScene();
    if (!scene) return;
    const bytes = await buildPDF({ width: scene.w, height: scene.h, items: scene.items });
    const blob = new Blob([bytes], { type: 'application/pdf' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  // 场景构建:遍历网格/曲线/标记,同时产出 SVG 字符串与显示列表(供 PDF 导出复用同一几何)
  // 显示列表项格式见 js/pdfexp.js 头部注释
  _buildScene() {
    const w = this._w;
    const h = this._h;
    if (!w || !h) return null;
    const pal = this._pal();
    const v = this.view;
    const b = this._plotBounds();
    const X = (x) => this.xToPx(x);   // 数据坐标 → 像素(经变换缝,对数轴自动适配)
    const Y = (y) => this.yToPx(y);
    const Xu = (u) => this._uToPx(u, b); // 绘图坐标 → 像素(对数网格/隐式线段)
    const Yv = (w2) => this._vToPy(w2, b);
    const f2 = (n) => Number(n.toFixed(2));

    const items = []; // PDF 显示列表(与 out 同顺序,保持画家算法层次)
    const cGrid = parseColor(pal.grid);
    const cAxis = parseColor(pal.axis);
    const cLabel = parseColor(pal.label);
    const cStroke = parseColor(pal.stroke);

    const out = [];
    out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`);
    out.push(`<rect width="${w}" height="${h}" fill="${pal.bg}"/>`);
    items.push({ kind: 'rect', x: 0, y: 0, w, h, fill: parseColor(pal.bg) });

    // 网格(与画布一致,不含文字标注;对数轴为十年级主线+淡化次线)
    const gridEls = [];
    if (this.logX) {
      const { majors, minors } = logTicks(b.u0, b.u1);
      for (const u of minors) {
        const gx = f2(Xu(u));
        gridEls.push(`<line x1="${gx}" y1="0" x2="${gx}" y2="${h}" stroke="${pal.grid}" stroke-width="1" opacity="0.45"/>`);
        items.push({ kind: 'path', d: [{ cmd: 'M', x: gx, y: 0 }, { cmd: 'L', x: gx, y: h }], stroke: cGrid, width: 1, alpha: 0.45 });
      }
      for (const k of majors) {
        const gx = f2(Xu(k));
        gridEls.push(`<line x1="${gx}" y1="0" x2="${gx}" y2="${h}" stroke="${pal.grid}" stroke-width="1"/>`);
        items.push({ kind: 'path', d: [{ cmd: 'M', x: gx, y: 0 }, { cmd: 'L', x: gx, y: h }], stroke: cGrid, width: 1 });
      }
    } else {
      const stepX = this._niceStep(((v.xMax - v.xMin) * 90) / w);
      for (let gx = Math.ceil(v.xMin / stepX) * stepX; gx <= v.xMax; gx += stepX) {
        const isAxis = Math.abs(gx) < stepX * 1e-6;
        const px = f2(X(gx));
        gridEls.push(`<line x1="${px}" y1="0" x2="${px}" y2="${h}" stroke="${isAxis ? pal.axis : pal.grid}" stroke-width="${isAxis ? 1.5 : 1}"/>`);
        items.push({ kind: 'path', d: [{ cmd: 'M', x: px, y: 0 }, { cmd: 'L', x: px, y: h }], stroke: isAxis ? cAxis : cGrid, width: isAxis ? 1.5 : 1 });
      }
    }
    if (this.logY) {
      const { majors, minors } = logTicks(b.w0, b.w1);
      for (const w2 of minors) {
        const gy = f2(Yv(w2));
        gridEls.push(`<line x1="0" y1="${gy}" x2="${w}" y2="${gy}" stroke="${pal.grid}" stroke-width="1" opacity="0.45"/>`);
        items.push({ kind: 'path', d: [{ cmd: 'M', x: 0, y: gy }, { cmd: 'L', x: w, y: gy }], stroke: cGrid, width: 1, alpha: 0.45 });
      }
      for (const k of majors) {
        const gy = f2(Yv(k));
        gridEls.push(`<line x1="0" y1="${gy}" x2="${w}" y2="${gy}" stroke="${pal.grid}" stroke-width="1"/>`);
        items.push({ kind: 'path', d: [{ cmd: 'M', x: 0, y: gy }, { cmd: 'L', x: w, y: gy }], stroke: cGrid, width: 1 });
      }
    } else {
      const stepY = this._niceStep(((v.yMax - v.yMin) * 60) / h);
      for (let gy = Math.ceil(v.yMin / stepY) * stepY; gy <= v.yMax; gy += stepY) {
        const isAxis = Math.abs(gy) < stepY * 1e-6;
        const py = f2(Y(gy));
        gridEls.push(`<line x1="0" y1="${py}" x2="${w}" y2="${py}" stroke="${isAxis ? pal.axis : pal.grid}" stroke-width="${isAxis ? 1.5 : 1}"/>`);
        items.push({ kind: 'path', d: [{ cmd: 'M', x: 0, y: py }, { cmd: 'L', x: w, y: py }], stroke: isAxis ? cAxis : cGrid, width: isAxis ? 1.5 : 1 });
      }
    }
    out.push(`<g>${gridEls.join('')}</g>`);

    // 曲线
    for (const fn of this.functions) {
      if (!fn.visible) continue;
      if (fn.type === 'contour2d') {
        this._svgContour(fn, out, items, w, h); // 多色等值线,逐高度各一条路径
        continue;
      }
      if (fn.type === 'cobweb') {
        this._svgCobweb(fn, out, items, X, Y, v, pal, w);
        continue;
      }
      const col = fn.color;
      let segs = null;
      if (fn.type === 'explicit2d') segs = this._segsExplicit(fn, Y, w);
      else if (fn.type === 'implicit2d' || fn.type === 'inequality2d') segs = this._segsImplicit(fn, Xu, Yv, w, h);
      else if (fn.type === 'parametric2d') segs = this._segsParametric(fn, X, Y, w);
      else if (fn.type === 'polar2d') segs = this._segsPolar(fn, X, Y, w);
      else if (fn.type === 'vectorfield2d') segs = this._segsVectorField(fn);
      else if (fn.type === 'point2d') {
        const [px, py] = fn.coordEval();
        if (Number.isFinite(px) && Number.isFinite(py)) {
          const cx = f2(X(px));
          const cy = f2(Y(py));
          out.push(`<circle cx="${cx}" cy="${cy}" r="5" fill="${col}" stroke="${pal.stroke}" stroke-width="1.5"/>`);
          items.push({ kind: 'circle', cx, cy, r: 5, fill: parseColor(col), stroke: cStroke, width: 1.5 });
        }
        continue;
      }
      if (fn.type === 'inequality2d') {
        const fill = this._svgInequalityFill(fn, w, h, items); // 区域填充(置于边界之下)
        if (fill) out.push(fill);
      }
      // 严格不等式(< >)边界画虚线,与画布一致
      const dashArr = fn.type === 'inequality2d' && fn.op && fn.op.length === 1 ? [7, 5] : null;
      if (segs && segs.length) {
        out.push(`<path d="${segsToD(segs)}" fill="none" stroke="${col}" stroke-width="2" stroke-linecap="round"${dashArr ? ' stroke-dasharray="7,5"' : ''}/>`);
        items.push({
          kind: 'path', d: segs, stroke: parseColor(col), width: 2, cap: 'round',
          ...(dashArr ? { dash: dashArr } : {}),
        });
      }
    }

    // 分析/工具标记点(与 _drawMarkers 一致:视口外剔除,≤12 个时带标签)
    const showLabel = this.markers.length <= 12;
    const escXml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    for (const m of this.markers) {
      if (!Number.isFinite(m.x) || !Number.isFinite(m.y)) continue;
      const px = X(m.x);
      const py = Y(m.y);
      if (px < -20 || px > w + 20 || py < -20 || py > h + 20) continue;
      out.push(`<circle cx="${f2(px)}" cy="${f2(py)}" r="4.5" fill="${m.color}" stroke="${pal.stroke}" stroke-width="1.5"/>`);
      items.push({ kind: 'circle', cx: f2(px), cy: f2(py), r: 4.5, fill: parseColor(m.color), stroke: cStroke, width: 1.5 });
      if (showLabel && m.label) {
        out.push(`<text x="${f2(px + 7)}" y="${f2(py - 6)}" font-size="11" font-family="sans-serif" fill="${m.color}">${escXml(m.label)}</text>`);
        items.push({ kind: 'text', x: f2(px + 7), y: f2(py - 6), size: 11, text: String(m.label), color: parseColor(m.color) });
      }
    }
    out.push('</svg>');

    return { w, h, svg: out.join('\n'), items };
  }

  // 折线段:显函数(与 _drawExplicit 同规则的断线处理;SVG/PDF 共用,经 segsToD 拼 path 字符串)
  _segsExplicit(fn, Y, w) {
    const v = this.view;
    const span = v.yMax - v.yMin;
    const segs = [];
    let pen = false;
    let prevY = 0;
    for (let px = 0; px <= w; px++) {
      const x = this.pxToX(px + 0.5); // 经逆变换采样:对数轴下小值区域自动加密
      const y = fn.eval(x);
      if (fn.mask && !fn.mask({ x, y })) { pen = false; continue; }
      const valid = Number.isFinite(y) && y > v.yMin - 2 * span && y < v.yMax + 2 * span;
      if (valid && pen && Math.abs(y - prevY) > span) pen = false;
      if (!valid) { pen = false; continue; }
      segs.push({ cmd: pen ? 'L' : 'M', x: px, y: f2s(Y(y)) });
      pen = true;
      prevY = y;
    }
    return segs;
  }

  // 蛛网图(与 _drawCobweb 一致:y=f(x) 路径 + y=x 虚线对角线 + 阶梯折线路径)
  _svgCobweb(fn, out, items, X, Y, v, pal, w) {
    const segsFn = this._segsExplicit(fn, Y, w);
    if (segsFn.length) {
      out.push(`<path d="${segsToD(segsFn)}" fill="none" stroke="${fn.color}" stroke-width="2" stroke-linecap="round"/>`);
      items.push({ kind: 'path', d: segsFn, stroke: parseColor(fn.color), width: 2, cap: 'round' });
    }
    const dMin = { cmd: 'M', x: f2s(X(v.xMin)), y: f2s(Y(v.xMin)) };
    const dMax = { cmd: 'L', x: f2s(X(v.xMax)), y: f2s(Y(v.xMax)) };
    out.push(`<line x1="${dMin.x}" y1="${dMin.y}" x2="${dMax.x}" y2="${dMax.y}" stroke="${pal.label}" stroke-width="1.2" stroke-dasharray="6,5"/>`);
    items.push({ kind: 'path', d: [dMin, dMax], stroke: parseColor(pal.label), width: 1.2, dash: [6, 5] });
    const [x0, nRaw] = fn.iterInit();
    const n = Math.min(1000, Math.round(nRaw));
    if (!Number.isFinite(x0) || !(n >= 1)) return;
    const segs = [];
    let pen = false;
    for (const [wx, wy] of cobwebIterate(fn.eval, x0, n)) {
      if (fn.mask && !fn.mask({ x: wx, y: wy })) { pen = false; continue; }
      const px = X(wx);
      const py = Y(wy);
      if (!Number.isFinite(px) || !Number.isFinite(py)) { pen = false; continue; }
      segs.push({ cmd: pen ? 'L' : 'M', x: f2s(px), y: f2s(py) });
      pen = true;
    }
    if (segs.length) {
      out.push(`<path d="${segsToD(segs)}" fill="none" stroke="${fn.color}" stroke-width="1.6"/>`);
      items.push({ kind: 'path', d: segs, stroke: parseColor(fn.color), width: 1.6 });
    }
  }

  // 折线段:隐式曲线/不等式边界(marching squares 线段)
  // 与画布 CPU 路径一致:绘图坐标空间均匀采样,marching 输出绘图坐标,X/Y 为绘图坐标映射
  _segsImplicit(fn, X, Y, w, h) {
    const b = this._plotBounds();
    const nx = Math.max(300, Math.round(w * this.precision));
    const ny = Math.max(60, Math.round((nx * h) / w));
    const values = [];
    for (let j = 0; j < ny; j++) {
      const yv = this._gy(b.w0 + (j / (ny - 1)) * (b.w1 - b.w0));
      const row = new Array(nx);
      for (let i = 0; i < nx; i++) {
        const xv = this._gx(b.u0 + (i / (nx - 1)) * (b.u1 - b.u0));
        row[i] = fn.eval(xv, yv);
      }
      values.push(row);
    }
    const msegs = marchingSquares(values, nx, ny, b.u0, b.u1, b.w0, b.w1);
    const segs = [];
    for (const [x1, y1, x2, y2] of msegs) {
      if (fn.mask && !fn.mask({ x: this._gx((x1 + x2) / 2), y: this._gy((y1 + y2) / 2) })) continue;
      segs.push(
        { cmd: 'M', x: f2s(X(x1)), y: f2s(Y(y1)) },
        { cmd: 'L', x: f2s(X(x2)), y: f2s(Y(y2)) },
      );
    }
    return segs;
  }

  // SVG:不等式区域填充(与 _drawInequality 相同的格心判定,半透明 rect 单元;对数轴经同一变换)
  // 同时把每个填充单元追加进显示列表(PDF 导出;alpha 0.16 经 ExtGState 实现)
  _svgInequalityFill(fn, w, h, items) {
    const b = this._plotBounds();
    const nx = Math.max(120, Math.round(w / 3));
    const ny = Math.max(60, Math.round((nx * h) / w));
    const values = [];
    for (let j = 0; j < ny; j++) {
      const yv = this._gy(b.w0 + (j / (ny - 1)) * (b.w1 - b.w0));
      const row = new Array(nx);
      for (let i = 0; i < nx; i++) {
        const xv = this._gx(b.u0 + (i / (nx - 1)) * (b.u1 - b.u0));
        row[i] = fn.eval(xv, yv);
      }
      values.push(row);
    }
    const inside = fn.op.startsWith('<') ? (val) => val < 0 : (val) => val > 0;
    const du = (b.u1 - b.u0) / (nx - 1);
    const dw = (b.w1 - b.w0) / (ny - 1);
    const cells = [];
    for (let j = 0; j < ny - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const val = (values[j][i] + values[j][i + 1] + values[j + 1][i] + values[j + 1][i + 1]) / 4;
        if (!Number.isFinite(val) || !inside(val)) continue;
        const cx = this._gx(b.u0 + (i + 0.5) * du);
        const cy = this._gy(b.w0 + (j + 0.5) * dw);
        if (fn.mask && !fn.mask({ x: cx, y: cy })) continue;
        const px0 = this._uToPx(b.u0 + i * du, b);
        const px1 = this._uToPx(b.u0 + (i + 1) * du, b);
        const py0 = this._vToPy(b.w0 + (j + 1) * dw, b);
        const py1 = this._vToPy(b.w0 + j * dw, b);
        const rx = f2s(px0);
        const ry = f2s(py0);
        const rw = f2s(px1 - px0 + 0.5);
        const rh = f2s(py1 - py0 + 0.5);
        cells.push(`<rect x="${rx}" y="${ry}" width="${rw}" height="${rh}"/>`);
        items.push({ kind: 'rect', x: rx, y: ry, w: rw, h: rh, fill: parseColor(fn.color), alpha: 0.16 });
      }
    }
    if (!cells.length) return '';
    return `<g fill="${fn.color}" opacity="0.16">${cells.join('')}</g>`;
  }

  // 折线段:参数曲线
  _segsParametric(fn, X, Y, w) {
    const { tMin, tMax } = fn.paramRanges || { tMin: -Math.PI, tMax: Math.PI };
    const n = Math.max(600, Math.round(w * this.precision));
    const segs = [];
    let pen = false;
    for (let i = 0; i <= n; i++) {
      const t = tMin + (i / n) * (tMax - tMin);
      const [fx, fy] = fn.eval(t);
      if (fn.mask && !fn.mask({ t, x: fx, y: fy })) { pen = false; continue; }
      if (!Number.isFinite(fx) || !Number.isFinite(fy)) { pen = false; continue; }
      segs.push({ cmd: pen ? 'L' : 'M', x: f2s(X(fx)), y: f2s(Y(fy)) });
      pen = true;
    }
    return segs;
  }

  // 折线段:极坐标曲线
  _segsPolar(fn, X, Y, w) {
    const { thMin, thMax } = fn.paramRanges || { thMin: 0, thMax: Math.PI * 2 };
    const n = Math.max(600, Math.round(w * this.precision));
    const segs = [];
    let pen = false;
    for (let i = 0; i <= n; i++) {
      const th = thMin + (i / n) * (thMax - thMin);
      const r = fn.eval(th);
      if (!Number.isFinite(r)) { pen = false; continue; }
      const fx = r * Math.cos(th);
      const fy = r * Math.sin(th);
      if (fn.mask && !fn.mask({ 'θ': th, theta: th, x: fx, y: fy })) { pen = false; continue; }
      segs.push({ cmd: pen ? 'L' : 'M', x: f2s(X(fx)), y: f2s(Y(fy)) });
      pen = true;
    }
    return segs;
  }

  // 折线段:向量场箭头(复用与画布相同的箭头几何)
  _segsVectorField(fn) {
    const segs = [];
    for (const arrow of this._vectorFieldArrows(fn, 'fine')) {
      for (const [x0, y0, x1, y1] of arrow) {
        segs.push(
          { cmd: 'M', x: f2s(x0), y: f2s(y0) },
          { cmd: 'L', x: f2s(x1), y: f2s(y1) },
        );
      }
    }
    return segs;
  }

  // SVG:等值线(与画布 _drawContour 相同的采样与高度选取;每条等值线一条路径,颜色按高度渐变)
  _svgContour(fn, out, items, w, h) {
    const b = this._plotBounds();
    const nx = Math.max(300, Math.round(w * this.precision));
    const ny = Math.max(60, Math.round((nx * h) / w));
    const values = this._sampleGrid(fn, b, nx, ny);
    const levels = this._contourLevels(fn, values, 9);
    if (!levels.length) return;
    const lMin = levels[0];
    const lSpan = levels[levels.length - 1] - lMin || 1;
    for (const c of levels) {
      const shifted = values.map((row) => row.map((v) => v - c));
      const msegs = marchingSquares(shifted, nx, ny, b.u0, b.u1, b.w0, b.w1);
      const segs = [];
      for (const [x1, y1, x2, y2] of msegs) {
        if (fn.mask && !fn.mask({ x: this._gx((x1 + x2) / 2), y: this._gy((y1 + y2) / 2) })) continue;
        segs.push(
          { cmd: 'M', x: f2s(this._uToPx(x1, b)), y: f2s(this._vToPy(y1, b)) },
          { cmd: 'L', x: f2s(this._uToPx(x2, b)), y: f2s(this._vToPy(y2, b)) },
        );
      }
      if (segs.length) {
        const color = this._contourColor((c - lMin) / lSpan);
        out.push(`<path d="${segsToD(segs)}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round"/>`);
        items.push({ kind: 'path', d: segs, stroke: parseColor(color), width: 1.5, cap: 'round' });
      }
    }
  }

  // ---------- 两阶段渲染 ----------
  _scheduleFine() {
    clearTimeout(this._fineTimer);
    this._fineTimer = setTimeout(() => this.render('fine'), 250);
  }

  // 草稿帧合帧:滚轮/拖拽/追踪等高频事件同一帧内多次触发只重绘一次,避免打满主线程。
  // 视图数据仍逐事件同步更新,rAF 触发时画的是最新状态,手感不变
  _scheduleDraft() {
    if (this._draftRaf !== null) return;
    this._draftRaf = requestAnimationFrame(() => {
      this._draftRaf = null;
      this.render('draft');
    });
  }

  _cancelDraft() {
    if (this._draftRaf === null) return;
    cancelAnimationFrame(this._draftRaf);
    this._draftRaf = null;
  }

  renderDraftThenFine() {
    this.render('draft');
    this._scheduleFine();
  }

  // ---------- 坐标变换 ----------
  // 变换缝:对数轴下视图范围仍是数据坐标,绘制在"绘图坐标"(log10)空间进行。
  // _fx/_fy: 数据 → 绘图(非正数 → NaN,自然跳过);_gx/_gy: 绘图 → 数据。
  // 所有绘制路径都经 xToPx/yToPx/pxToX/pxToY(或 _uToPx/_vToPy)换算,对数轴因此全局生效。
  _fx(x) { return this.logX ? Math.log10(x) : x; }
  _fy(y) { return this.logY ? Math.log10(y) : y; }
  _gx(u) { return this.logX ? Math.pow(10, u) : u; }
  _gy(w) { return this.logY ? Math.pow(10, w) : w; }

  // 当前视图的绘图坐标界限 {u0,u1,w0,w1}(x→u,y→w)
  _plotBounds() {
    const v = this.view;
    return { u0: this._fx(v.xMin), u1: this._fx(v.xMax), w0: this._fy(v.yMin), w1: this._fy(v.yMax) };
  }

  // 对数轴钳制:保证可见范围为正且 min<max(切换对数轴、输入非正范围、reset 时调用)
  _clampLogAxes() {
    const v = this.view;
    if (this.logX) [v.xMin, v.xMax] = clampLogRange(v.xMin, v.xMax);
    if (this.logY) [v.yMin, v.yMax] = clampLogRange(v.yMin, v.yMax);
  }

  _uToPx(u, b) { b = b || this._plotBounds(); return ((u - b.u0) / (b.u1 - b.u0)) * this._w; }
  _vToPy(w, b) { b = b || this._plotBounds(); return this._h - ((w - b.w0) / (b.w1 - b.w0)) * this._h; }
  xToPx(x) { return this._uToPx(this._fx(x)); }
  yToPx(y) { return this._vToPy(this._fy(y)); }
  pxToX(px) { const b = this._plotBounds(); return this._gx(b.u0 + (px / this._w) * (b.u1 - b.u0)); }
  pxToY(py) { const b = this._plotBounds(); return this._gy(b.w1 - (py / this._h) * (b.w1 - b.w0)); }

  // ---------- 事件 ----------
  _bindEvents() {
    const c = this.canvas;
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (this.viewLocked) return; // 锁定视口:滚轮不缩放
      this._clampLogAxes();
      const rect = c.getBoundingClientRect();
      // deltaMode 统一到像素:1=行(Firefox 默认;一档约 3 行,按现有步长一档≈100px 折算 33px/行);2=页(按视口高)
      let dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 33;
      else if (e.deltaMode === 2) dy *= this._h || 600;
      const factor = Math.exp(dy * 0.0012);
      const v = this.view;
      // 在绘图坐标空间缩放(对数轴下即按十年级等比缩放);锚点为光标处
      const b = this._plotBounds();
      const au = b.u0 + ((e.clientX - rect.left) / this._w) * (b.u1 - b.u0);
      const aw = b.w1 - ((e.clientY - rect.top) / this._h) * (b.w1 - b.w0);
      const zoom = (min, max, a) => {
        let nMin = a - (a - min) * factor;
        let nMax = a + (max - a) * factor;
        const span = nMax - nMin;
        if (span < 1e-9 || span > 1e9) return [min, max];
        return [nMin, nMax];
      };
      // Shift+滚轮:仅缩放 x;Alt+滚轮:仅缩放 y;普通滚轮:两轴同时
      const onlyX = e.shiftKey && !e.altKey;
      const onlyY = e.altKey && !e.shiftKey;
      if (!onlyY) [v.xMin, v.xMax] = zoom(b.u0, b.u1, au).map((u) => this._gx(u));
      if (!onlyX) [v.yMin, v.yMax] = zoom(b.w0, b.w1, aw).map((w) => this._gy(w));
      this._scheduleDraft(); // 合帧:高频滚轮事件一帧内只重绘一次
      this._scheduleFine();
      this.onViewChange && this.onViewChange();
    }, { passive: false });

    c.addEventListener('mousedown', (e) => {
      if (this.roiMode) { this._roiStart(e); return; } // 区域选择:拖拽画选区,不平移(同锁定视口的门控思路)
      this._drag = { x: e.clientX, y: e.clientY, view: { ...this.view }, moved: 0 };
      c.classList.add('dragging');
    });
    window.addEventListener('mousemove', (e) => {
      if (this._roiDrag) { this._roiMove(e); return; }
      if (!this._drag) return;
      const d = this._drag;
      d.moved = Math.max(d.moved, Math.hypot(e.clientX - d.x, e.clientY - d.y));
      if (this.viewLocked || this.digitizeMode) return; // 锁定视口/数字化取点:只跟踪位移(供原地点击判定),不平移
      // 在绘图坐标空间平移(对数轴下按十年级等比移动)
      const du0 = this._fx(d.view.xMin);
      const du1 = this._fx(d.view.xMax);
      const dw0 = this._fy(d.view.yMin);
      const dw1 = this._fy(d.view.yMax);
      const du = ((e.clientX - d.x) / this._w) * (du1 - du0);
      const dw = ((e.clientY - d.y) / this._h) * (dw1 - dw0);
      this.view.xMin = this._gx(du0 - du);
      this.view.xMax = this._gx(du1 - du);
      this.view.yMin = this._gy(dw0 + dw);
      this.view.yMax = this._gy(dw1 + dw);
      this._scheduleDraft(); // 合帧:视图已逐事件更新,一帧内只重绘一次
    });
    window.addEventListener('mouseup', (e) => {
      if (this._roiDrag) { // 区域选择拖拽结束:视图未变,只补精细渲染并上报 done
        this._roiDrag = null;
        this.render('fine');
        this.onRoiChange && this.onRoiChange(this.roiRect, true);
        return;
      }
      if (this._drag) {
        const d = this._drag;
        this._drag = null;
        c.classList.remove('dragging');
        // 原地点击(位移 < 4px,与拖拽平移区分)分三种用途:
        // 1) 数字化取点模式 → 追加取点(最优先;此期间拖拽本就不平移,点击即取点)
        // 2) 设置了 onPlotClick(斜率场显示期间)→ 添加解曲线,此时跳过追踪锁定填充,
        //    避免一次点击同时触发两种行为(冲突由 renderer 侧按工具状态裁决)
        // 3) 否则追踪模式下 → 锁定候选点(供切线等工具使用)
        if (d.moved < 4) {
          const rect = c.getBoundingClientRect();
          if (e.clientX >= rect.left && e.clientX <= rect.right
            && e.clientY >= rect.top && e.clientY <= rect.bottom) {
            if (this.digitizeMode) {
              this.onDigitizePoint && this.onDigitizePoint(
                this.pxToX(e.clientX - rect.left), this.pxToY(e.clientY - rect.top));
            } else if (this.onPlotClick) {
              this.onPlotClick(this.pxToX(e.clientX - rect.left), this.pxToY(e.clientY - rect.top));
            } else if (this.traceMode && this._traceCandidate) {
              this._traceExact = null;  // 新锁定点:丢弃上一点的精确值
              this.onTraceLock && this.onTraceLock(this._traceCandidate);
            }
          }
        }
        this.render('fine');
        this.onViewChange && this.onViewChange();
      }
    });

    // 追踪模式:悬停吸附(区域选择/数字化取点期间暂停,避免与取点/选区拖拽及光标冲突)
    c.addEventListener('mousemove', (e) => {
      if (!this.traceMode || this.roiMode || this.digitizeMode || this._drag) return;
      const rect = c.getBoundingClientRect();
      this._updateTrace(e.clientX - rect.left, e.clientY - rect.top);
    });
    // 区域选择:悬停光标反馈(角 → 调整方向,内 → 移动,其余 → 十字)
    c.addEventListener('mousemove', (e) => {
      if (!this.roiMode || this._roiDrag) return;
      const rect = c.getBoundingClientRect();
      const hit = hitHandle(this.roiRect, [e.clientX - rect.left, e.clientY - rect.top], 6,
        (x, y) => [this.xToPx(x), this.yToPx(y)]);
      c.style.cursor = hit === 'inside' ? 'move'
        : hit === 'nw' || hit === 'se' ? 'nwse-resize'
        : hit ? 'nesw-resize' : 'crosshair';
    });
    c.addEventListener('mouseleave', () => {
      if (this.onMouseMove) this.onMouseMove(null, null); // 离开画布:清空状态栏坐标
      if (!this.traceMode) return;
      this._traceCandidate = null;
      this._tipArgs = null;
      this._showTip(null);
      this.render('draft');
    });
    // 状态栏坐标:轻量悬停回调(与追踪/选区逻辑互不干扰,始终上报数据坐标)
    c.addEventListener('mousemove', (e) => {
      if (!this.onMouseMove) return;
      const rect = c.getBoundingClientRect();
      this.onMouseMove(this.pxToX(e.clientX - rect.left), this.pxToY(e.clientY - rect.top));
    });
  }

  // ---------- 区域选择(ROI)拖拽 ----------
  // 开始:角手柄(6px 容差)→ 调整(固定对角);矩形内 → 移动;否则 → 新建选区
  _roiStart(e) {
    const c = this.canvas;
    const b = c.getBoundingClientRect();
    const px = e.clientX - b.left;
    const py = e.clientY - b.top;
    const hit = hitHandle(this.roiRect, [px, py], 6, (x, y) => [this.xToPx(x), this.yToPx(y)]);
    const cur = { x: this.pxToX(px), y: this.pxToY(py) };
    if (hit === 'inside') {
      this._roiDrag = { kind: 'move', grab: cur, orig: { ...this.roiRect } };
      c.style.cursor = 'move';
    } else if (hit) {
      const r = this.roiRect;
      const anchor = {
        nw: { x: r.xMax, y: r.yMin }, ne: { x: r.xMin, y: r.yMin },
        sw: { x: r.xMax, y: r.yMax }, se: { x: r.xMin, y: r.yMax },
      }[hit];
      this._roiDrag = { kind: 'resize', anchor };
      c.style.cursor = hit === 'nw' || hit === 'se' ? 'nwse-resize' : 'nesw-resize';
    } else {
      this._roiDrag = { kind: 'new', start: cur };
      c.style.cursor = 'crosshair';
    }
  }

  // 拖动:新建/调整经 rectNormalize 规范化(任一轴 <2px 退化时保留原选区,即原地点击不清除);
  // 移动按抓取点的数据坐标位移整体平移(对数轴下经变换缝换算,仍贴合光标)
  _roiMove(e) {
    const d = this._roiDrag;
    const b = this.canvas.getBoundingClientRect();
    // 钳到画布内:拖出画布时选区边缘跟随画布边界,松手仍在有效区域
    const px = Math.min(Math.max(e.clientX - b.left, 0), this._w);
    const py = Math.min(Math.max(e.clientY - b.top, 0), this._h);
    const cur = { x: this.pxToX(px), y: this.pxToY(py) };
    let next = null;
    if (d.kind === 'move') {
      const dx = cur.x - d.grab.x;
      const dy = cur.y - d.grab.y;
      next = {
        xMin: d.orig.xMin + dx, xMax: d.orig.xMax + dx,
        yMin: d.orig.yMin + dy, yMax: d.orig.yMax + dy,
      };
      if (![next.xMin, next.xMax, next.yMin, next.yMax].every(Number.isFinite)) next = null;
    } else {
      next = rectNormalize(d.kind === 'new' ? d.start : d.anchor, cur,
        (x, y) => [this.xToPx(x), this.yToPx(y)]);
    }
    if (next) this.roiRect = next;
    this.render('draft');
    this.onRoiChange && this.onRoiChange(this.roiRect, false);
  }

  // ---------- 绘制 ----------
  // 等轴模式:按画布宽高比,由 x 跨度重算 y 跨度(保持 y 中心),使圆为正圆
  // 仅线性轴有意义:任一轴为对数刻度时跳过
  _applyEqualAspect() {
    if (!this.equalAspect || this.logX || this.logY || !this._w || !this._h) return;
    const v = this.view;
    const span = (v.xMax - v.xMin) * (this._h / this._w);
    const center = (v.yMin + v.yMax) / 2;
    v.yMin = center - span / 2;
    v.yMax = center + span / 2;
  }

  render(quality = 'fine') {
    // 精细渲染取代待执行的合帧草稿(如 mouseup 后的 fine),防止滞后的草稿帧覆盖精细结果
    if (quality === 'fine') this._cancelDraft();
    const dpr = window.devicePixelRatio || 1;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (!w || !h) return;
    if (this.canvas.width !== Math.round(w * dpr)) this.canvas.width = Math.round(w * dpr);
    if (this.canvas.height !== Math.round(h * dpr)) this.canvas.height = Math.round(h * dpr);
    this._w = w;
    this._h = h;
    this._clampLogAxes();
    this._applyEqualAspect();
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = this._pal().bg;
    ctx.fillRect(0, 0, w, h);
    this._drawBackground();

    // 极坐标网格仅在线性轴下使用(对数轴上同心圆无意义)
    if (this.polarGrid && !this.logX && !this.logY) this._drawPolarGrid();
    else this._drawGrid();
    for (const fn of this.functions) {
      if (!fn.visible) continue;
      if (fn.type === 'explicit2d') this._drawExplicit(fn);
      else if (fn.type === 'implicit2d') this._drawImplicit(fn, quality);
      else if (fn.type === 'parametric2d') this._drawParametric(fn, quality);
      else if (fn.type === 'polar2d') this._drawPolar(fn, quality);
      else if (fn.type === 'inequality2d') this._drawInequality(fn, quality);
      else if (fn.type === 'point2d') this._drawPoint(fn);
      else if (fn.type === 'vectorfield2d') this._drawVectorField(fn, quality);
      else if (fn.type === 'contour2d') this._drawContour(fn, quality);
      else if (fn.type === 'cobweb') this._drawCobweb(fn, quality);
      else if (fn.type === 'complexmap') this._drawComplexmap(fn, quality);
    }
    this._drawOverlays(quality);
    this._drawRoiRect();
    this._drawMarkers();
    this._drawTracePoint();
  }

  // 底图:等比缩放至覆盖整个绘图区(cover)、居中,画在网格/曲线/覆盖层之下。
  // 图片锚在画布像素空间(不随视图平移缩放);与图片坐标轴对齐靠用户调整视口完成
  _drawBackground() {
    const bg = this.background;
    if (!bg) return;
    const img = bg.image;
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    if (!iw || !ih) return;
    const s = Math.max(this._w / iw, this._h / ih);
    const dw = iw * s;
    const dh = ih * s;
    const ctx = this.ctx;
    ctx.globalAlpha = Math.min(1, Math.max(0.2, bg.opacity));
    ctx.drawImage(img, (this._w - dw) / 2, (this._h - dh) / 2, dw, dh);
    ctx.globalAlpha = 1;
  }

  // 区域选择选区:半透明填充 + 虚线边框 + 四角手柄。
  // 存数据坐标经变换缝绘制;对数轴下含非正数无法映射时整体跳过(与曲线采样的 NaN 跳过一致)
  _drawRoiRect() {
    const r = this.roiRect;
    if (!r) return;
    const x0 = this.xToPx(r.xMin);
    const x1 = this.xToPx(r.xMax);
    const y0 = this.yToPx(r.yMax); // y 像素向下:上边缘对应 yMax
    const y1 = this.yToPx(r.yMin);
    if (![x0, x1, y0, y1].every(Number.isFinite)) return;
    const ctx = this.ctx;
    ctx.fillStyle = '#4fc3f7';
    ctx.strokeStyle = '#4fc3f7';
    ctx.globalAlpha = 0.12;
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    ctx.globalAlpha = 0.9;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    for (const [hx, hy] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) {
      ctx.fillRect(hx - 3, hy - 3, 6, 6);
    }
  }

  // 追踪:在画布坐标 (px, py) 附近寻找最近的曲线点(像素距离 ≤45 才吸附)
  _updateTrace(px, py) {
    const mx = this.pxToX(px);
    const my = this.pxToY(py);
    let best = null;
    const consider = (X, Y, fn) => {
      if (!Number.isFinite(X) || !Number.isFinite(Y)) return;
      const ddx = this.xToPx(X) - px;
      const ddy = this.yToPx(Y) - py;
      const d2 = ddx * ddx + ddy * ddy;
      if (!best || d2 < best.d2) best = { x: X, y: Y, d2, color: fn.color, fn };
    };
    for (const fn of this.functions) {
      if (!fn.visible) continue;
      if (fn.type === 'explicit2d' || fn.type === 'cobweb') {
        consider(mx, fn.eval(mx), fn);
      } else if (fn.type === 'point2d') {
        const [X, Y] = fn.coordEval();
        consider(X, Y, fn);
      } else if (fn.type === 'parametric2d') {
        const { tMin, tMax } = fn.paramRanges || { tMin: -Math.PI, tMax: Math.PI };
        for (let i = 0; i <= 160; i++) {
          const t = tMin + (i / 160) * (tMax - tMin);
          const [X, Y] = fn.eval(t);
          consider(X, Y, fn);
        }
      } else if (fn.type === 'polar2d') {
        const { thMin, thMax } = fn.paramRanges || { thMin: 0, thMax: Math.PI * 2 };
        for (let i = 0; i <= 160; i++) {
          const th = thMin + (i / 160) * (thMax - thMin);
          const r = fn.eval(th);
          if (!Number.isFinite(r)) continue;
          consider(r * Math.cos(th), r * Math.sin(th), fn);
        }
      } else if (fn.type === 'implicit2d' && Array.isArray(fn._segs)) {
        // 用上次精细渲染的 marching 线段中点做吸附候选(过多则等距抽稀)
        // _segs 为绘图坐标(对数轴下为 log10),需映射回数据坐标
        const segs = fn._segs;
        const stride = Math.max(1, Math.floor(segs.length / 400));
        for (let i = 0; i < segs.length; i += stride) {
          const s = segs[i];
          consider(this._gx((s[0] + s[2]) / 2), this._gy((s[1] + s[3]) / 2), fn);
        }
      }
    }
    if (best && best.d2 > 45 * 45) best = null;
    this._traceCandidate = best;
    // 复变域着色无吸附点:自由坐标提示附加 z 与 f(z) 读数
    const cmapTip = best ? null : this._complexmapTip(mx, my);
    this._tipArgs = [best, px, py, mx, my, cmapTip];
    this._showTip(best, px, py, mx, my, cmapTip);
    this._scheduleDraft(); // 合帧:提示框为 DOM 即时更新,画布追踪点一帧内只重绘一次
  }

  // 复变域着色追踪读数:光标处 z 与 f(z)(复数形如 0.3+0.5i);无可见复变函数或域外 → null
  _complexmapTip(mx, my) {
    if (!Number.isFinite(mx) || !Number.isFinite(my)) return null;
    const cfn = this.functions.find((f) => f.type === 'complexmap' && f.visible);
    if (!cfn) return null;
    if (cfn.mask && !cfn.mask({ x: mx, y: my })) return null;
    const w = cfn.eval(mx, my);
    const fmt = (num) => Number(num.toPrecision(6)).toString();
    const fmtC = (re, im) => `${fmt(re)}${im < 0 ? '-' : '+'}${fmt(Math.abs(im))}i`;
    return {
      color: cfn.color,
      text: `z = ${fmtC(mx, my)} → f(z) = ${w ? fmtC(w[0], w[1]) : '未定义'}`,
    };
  }

  // 追踪提示框:吸附时显示曲线点,否则显示光标处的自由坐标(复变域着色附加 f(z) 读数)
  _showTip(best, px, py, mx, my, cmapTip) {
    const tip = this.traceTip;
    if (!tip) return;
    if (best === null && px == null) {
      tip.style.display = 'none';
      return;
    }
    const fmt = (num) => Number(num.toPrecision(6)).toString();
    let tx;
    let ty;
    if (best) {
      tx = this.xToPx(best.x);
      ty = this.yToPx(best.y);
      tip.style.borderColor = best.color;
      const ex = this._traceExact;
      if (ex && ex.x === best.x && ex.y === best.y && (ex.changedX || ex.changedY)) {
        // 锁定点已还原出精确坐标:第一行精确式(KaTeX),第二行原十进制近似
        tip.textContent = '';
        const line1 = document.createElement('div');
        const xL = ex.changedX ? ex.xLatex : fmt(best.x);
        const yL = ex.changedY ? ex.yLatex : fmt(best.y);
        try {
          katex.render(`\\left(${xL},\\ ${yL}\\right)`, line1, { throwOnError: false });
        } catch {
          line1.textContent = `(${ex.changedX ? ex.xText : fmt(best.x)}, ${ex.changedY ? ex.yText : fmt(best.y)})`;
        }
        const line2 = document.createElement('div');
        line2.textContent = `≈ (${fmt(best.x)}, ${fmt(best.y)})`;
        tip.appendChild(line1);
        tip.appendChild(line2);
      } else {
        tip.textContent = `(${fmt(best.x)}, ${fmt(best.y)})`;
      }
    } else {
      tx = px;
      ty = py;
      if (cmapTip) {
        // 复变域着色:第一行光标坐标,第二行 z → f(z) 读数
        tip.textContent = '';
        const line1 = document.createElement('div');
        line1.textContent = `(${fmt(mx)}, ${fmt(my)})`;
        const line2 = document.createElement('div');
        line2.textContent = cmapTip.text;
        tip.appendChild(line1);
        tip.appendChild(line2);
        tip.style.borderColor = cmapTip.color;
      } else {
        tip.textContent = `(${fmt(mx)}, ${fmt(my)})`;
        tip.style.borderColor = this._pal().label;
      }
    }
    tip.style.display = 'block';
    const pad = 12;
    const left = Math.min(Math.max(tx + pad, 2), this._w - tip.offsetWidth - 2);
    const top = Math.min(Math.max(ty - tip.offsetHeight - pad, 2), this._h - tip.offsetHeight - 2);
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }

  _drawTracePoint() {
    const t = this._traceCandidate;
    if (!this.traceMode || !t) return;
    const ctx = this.ctx;
    const px = this.xToPx(t.x);
    const py = this.yToPx(t.y);
    ctx.beginPath();
    ctx.arc(px, py, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = t.color;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = this._pal().stroke;
    ctx.stroke();
  }

  // 工具覆盖层:切线/法线(line:y=mx+b,或 vertical 竖直线)、面积阴影(shade:到 y=0 或两曲线之间)、
  // 虚线拟合曲线(curve:泰勒多项式等)
  _drawOverlays(quality = 'fine') {
    const ctx = this.ctx;
    const v = this.view;
    for (const ov of this.overlays) {
      if (ov.kind === 'line') {
        ctx.strokeStyle = ov.color;
        ctx.lineWidth = 1.8;
        ctx.setLineDash([9, 6]);
        ctx.beginPath();
        if (ov.vertical && Number.isFinite(ov.x0)) {
          const px = this.xToPx(ov.x0);
          ctx.moveTo(px, 0);
          ctx.lineTo(px, this._h);
        } else if (Number.isFinite(ov.m) && Number.isFinite(ov.b)) {
          ctx.moveTo(this.xToPx(v.xMin), this.yToPx(ov.m * v.xMin + ov.b));
          ctx.lineTo(this.xToPx(v.xMax), this.yToPx(ov.m * v.xMax + ov.b));
        } else {
          ctx.setLineDash([]);
          continue;
        }
        ctx.stroke();
        ctx.setLineDash([]);
      } else if (ov.kind === 'shade' && typeof ov.eval === 'function') {
        const n = 240;
        const has2 = typeof ov.eval2 === 'function'; // 两曲线之间;否则到 y=0
        ctx.fillStyle = ov.color;
        ctx.globalAlpha = 0.22;
        ctx.beginPath();
        let started = false;
        for (let i = 0; i <= n; i++) {
          const X = ov.a + (i / n) * (ov.b - ov.a);
          const Y = ov.eval(X);
          const B = has2 ? ov.eval2(X) : 0;
          if (!Number.isFinite(Y) || !Number.isFinite(B)) { started = false; continue; }
          const cx = this.xToPx(X);
          if (!started) {
            ctx.moveTo(cx, this.yToPx(B));
            ctx.lineTo(cx, this.yToPx(Y));
            started = true;
          } else {
            ctx.lineTo(cx, this.yToPx(Y));
          }
        }
        if (started) {
          // 闭合路径:沿下边界(或 y=0)折返
          if (has2) {
            for (let i = n; i >= 0; i--) {
              const X = ov.a + (i / n) * (ov.b - ov.a);
              const B = ov.eval2(X);
              if (Number.isFinite(B)) ctx.lineTo(this.xToPx(X), this.yToPx(B));
            }
          } else {
            ctx.lineTo(this.xToPx(ov.b), this.yToPx(0));
          }
          ctx.closePath();
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      } else if (ov.kind === 'curve' && typeof ov.eval === 'function') {
        const span = v.yMax - v.yMin;
        ctx.strokeStyle = ov.color;
        ctx.lineWidth = 1.8;
        ctx.setLineDash([5, 5]);
        ctx.beginPath();
        let pen = false;
        for (let px = 0; px <= this._w; px++) {
          const X = this.pxToX(px + 0.5);
          const Y = ov.eval(X);
          const ok = Number.isFinite(Y) && Y > v.yMin - 2 * span && Y < v.yMax + 2 * span;
          if (!ok) { pen = false; continue; }
          if (!pen) { ctx.moveTo(px, this.yToPx(Y)); pen = true; }
          else ctx.lineTo(px, this.yToPx(Y));
        }
        ctx.stroke();
        ctx.setLineDash([]);
      } else if (ov.kind === 'rects' && typeof ov.eval === 'function') {
        // 黎曼和矩形/梯形
        const n = Math.max(1, ov.n | 0);
        const h = (ov.b - ov.a) / n;
        ctx.fillStyle = ov.color;
        ctx.strokeStyle = ov.color;
        ctx.globalAlpha = 0.18;
        ctx.lineWidth = 1;
        const y0px = this.yToPx(0);
        for (let i = 0; i < n; i++) {
          const xl = ov.a + i * h;
          const xr = xl + h;
          let yl;
          if (ov.method === 'left') yl = ov.eval(xl);
          else if (ov.method === 'right') yl = ov.eval(xr);
          else if (ov.method === 'midpoint') yl = ov.eval(xl + h / 2);
          else yl = null; // trapezoid
          ctx.beginPath();
          if (yl == null) {
            const fL = ov.eval(xl);
            const fR = ov.eval(xr);
            if (!Number.isFinite(fL) || !Number.isFinite(fR)) continue;
            ctx.moveTo(this.xToPx(xl), y0px);
            ctx.lineTo(this.xToPx(xl), this.yToPx(fL));
            ctx.lineTo(this.xToPx(xr), this.yToPx(fR));
            ctx.lineTo(this.xToPx(xr), y0px);
          } else {
            if (!Number.isFinite(yl)) continue;
            const px = this.xToPx(xl);
            const pw = this.xToPx(xr) - px;
            const py = this.yToPx(yl);
            ctx.rect(px, Math.min(py, y0px), pw, Math.abs(y0px - py));
          }
          ctx.fill();
          ctx.globalAlpha = 0.55;
          ctx.stroke();
          ctx.globalAlpha = 0.18;
        }
        ctx.globalAlpha = 1;
      } else if (ov.kind === 'hist' && Array.isArray(ov.edges) && Array.isArray(ov.counts)) {
        // 直方图:基线 y=0 的轴对齐矩形,半透明填充 + 描边(与黎曼和矩形同款透明度)
        ctx.fillStyle = ov.color;
        ctx.strokeStyle = ov.color;
        ctx.lineWidth = 1;
        const y0px = this.yToPx(0);
        ctx.globalAlpha = 0.18;
        for (let i = 0; i < ov.counts.length; i++) {
          const c = ov.counts[i];
          if (!Number.isFinite(c) || c <= 0) continue;
          const px = this.xToPx(ov.edges[i]);
          const pw = this.xToPx(ov.edges[i + 1]) - px;
          const py = this.yToPx(c);
          ctx.fillRect(px, Math.min(py, y0px), pw, Math.abs(y0px - py));
        }
        ctx.globalAlpha = 0.55;
        for (let i = 0; i < ov.counts.length; i++) {
          const c = ov.counts[i];
          if (!Number.isFinite(c) || c <= 0) continue;
          const px = this.xToPx(ov.edges[i]);
          const pw = this.xToPx(ov.edges[i + 1]) - px;
          const py = this.yToPx(c);
          ctx.strokeRect(px, Math.min(py, y0px), pw, Math.abs(y0px - py));
        }
        ctx.globalAlpha = 1;
      } else if (ov.kind === 'slopefield' && typeof ov.evalF === 'function') {
        // 斜率场:规则网格上的单位方向线段 (1, F)/|(1,F)|
        const NX = 26;
        const NY = 17;
        const lenPx = 10; // 线段半长(像素)
        const b = this._plotBounds(); // 绘图坐标空间均匀取格(对数轴适配)
        ctx.strokeStyle = ov.color || this._pal().grid;
        ctx.lineWidth = 1;
        ctx.globalAlpha = 0.75;
        for (let i = 0; i < NX; i++) {
          for (let j = 0; j < NY; j++) {
            const X = this._gx(b.u0 + ((i + 0.5) / NX) * (b.u1 - b.u0));
            const Y = this._gy(b.w0 + ((j + 0.5) / NY) * (b.w1 - b.w0));
            const F = ov.evalF(X, Y);
            if (!Number.isFinite(F)) continue;
            const norm = Math.hypot(1, F);
            const dx = lenPx / norm;
            const dy = (-lenPx * F) / norm; // y 像素向下
            const cx = this.xToPx(X);
            const cy = this.yToPx(Y);
            ctx.beginPath();
            ctx.moveTo(cx - dx, cy - dy);
            ctx.lineTo(cx + dx, cy + dy);
            ctx.stroke();
          }
        }
        ctx.globalAlpha = 1;
      } else if (ov.kind === 'polyline' && Array.isArray(ov.pts)) {
        // 数值解曲线等折线
        ctx.strokeStyle = ov.color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        let pen = false;
        for (const [X, Y] of ov.pts) {
          if (!Number.isFinite(X) || !Number.isFinite(Y)) { pen = false; continue; }
          if (!pen) { ctx.moveTo(this.xToPx(X), this.yToPx(Y)); pen = true; }
          else ctx.lineTo(this.xToPx(X), this.yToPx(Y));
        }
        ctx.stroke();
      } else if (ov.kind === 'points' && Array.isArray(ov.pts)) {
        // 数据散点:超阈值时等距抽稀(草稿档 ~5 千保证交互流畅,精细档上限 ~5 万防止极端数据卡死)
        const pts = ov.pts;
        const cap = quality === 'draft' ? 5000 : 50000;
        const stride = Math.max(1, Math.ceil(pts.length / cap));
        ctx.fillStyle = ov.color;
        for (let i = 0; i < pts.length; i += stride) {
          const [X, Y] = pts[i];
          if (!Number.isFinite(X) || !Number.isFinite(Y)) continue;
          ctx.beginPath();
          ctx.arc(this.xToPx(X), this.yToPx(Y), 3.5, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (ov.kind === 'cross' && Array.isArray(ov.pts)) {
        // 数字化取点:小十字标记(上限 500 点,不抽稀)
        ctx.strokeStyle = ov.color;
        ctx.lineWidth = 1.5;
        for (const [X, Y] of ov.pts) {
          if (!Number.isFinite(X) || !Number.isFinite(Y)) continue;
          const cx = this.xToPx(X);
          const cy = this.yToPx(Y);
          ctx.beginPath();
          ctx.moveTo(cx - 5, cy);
          ctx.lineTo(cx + 5, cy);
          ctx.moveTo(cx, cy - 5);
          ctx.lineTo(cx, cy + 5);
          ctx.stroke();
        }
      }
    }
  }

  _niceStep(raw) {
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    for (const m of [1, 2, 5, 10]) if (m * mag >= raw) return m * mag;
    return 10 * mag;
  }

  _fmtNum(v, step) {
    const decimals = Math.max(0, -Math.floor(Math.log10(step)));
    return Number(v.toFixed(Math.min(decimals + 1, 12))).toString();
  }

  _drawGrid() {
    const ctx = this.ctx;
    const v = this.view;
    const pal = this._pal();
    const b = this._plotBounds();
    const stepX = this._niceStep(((v.xMax - v.xMin) * 90) / this._w);
    const stepY = this._niceStep(((v.yMax - v.yMin) * 60) / this._h);

    ctx.font = '11px sans-serif';
    ctx.textBaseline = 'top';

    // 标签锚点:对数轴下 xToPx(0)/yToPx(0) 为 NaN,回退到画布边缘
    let xText = this.xToPx(0) + 4;
    if (!Number.isFinite(xText)) xText = 4;
    let yText = this.yToPx(0) + 4;
    if (!Number.isFinite(yText) || yText > this._h - 14) yText = this._h - 14;

    // 竖线(对数:十年级+次刻度;π 刻度:x 轴按 π 的分数步进;否则 1/2/5 步进)
    if (this.logX) {
      this._drawLogGridX(ctx, pal, b, yText);
    } else if (this.piTicks) {
      this._drawPiTicksX(ctx, v, pal);
    } else {
      for (let gx = Math.ceil(v.xMin / stepX) * stepX; gx <= v.xMax; gx += stepX) {
        const px = this.xToPx(gx);
        const isAxis = Math.abs(gx) < stepX * 1e-6;
        ctx.strokeStyle = isAxis ? pal.axis : pal.grid;
        ctx.lineWidth = isAxis ? 1.5 : 1;
        ctx.beginPath();
        ctx.moveTo(px, 0);
        ctx.lineTo(px, this._h);
        ctx.stroke();
        if (!isAxis) {
          ctx.fillStyle = pal.label;
          ctx.fillText(this._fmtNum(gx, stepX), px + 3, yText);
        }
      }
    }
    // 横线
    if (this.logY) {
      this._drawLogGridY(ctx, pal, b, xText);
    } else {
      for (let gy = Math.ceil(v.yMin / stepY) * stepY; gy <= v.yMax; gy += stepY) {
        const py = this.yToPx(gy);
        const isAxis = Math.abs(gy) < stepY * 1e-6;
        ctx.strokeStyle = isAxis ? pal.axis : pal.grid;
        ctx.lineWidth = isAxis ? 1.5 : 1;
        ctx.beginPath();
        ctx.moveTo(0, py);
        ctx.lineTo(this._w, py);
        ctx.stroke();
        if (!isAxis) {
          ctx.fillStyle = pal.label;
          ctx.fillText(this._fmtNum(gy, stepY), xText, py + 2);
        }
      }
    }
    // 原点(对数轴下无原点)
    if (!this.logX && !this.logY) {
      ctx.fillStyle = pal.label;
      ctx.fillText('O', this.xToPx(0) + 4, this.yToPx(0) + 4);
    }
  }

  // 对数 x 网格:主线 10^k(带标签),次线 2..9×10^k(淡化)
  _drawLogGridX(ctx, pal, b, yText) {
    const { majors, minors } = logTicks(b.u0, b.u1);
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.45;
    ctx.beginPath();
    for (const u of minors) {
      const px = this._uToPx(u, b);
      ctx.moveTo(px, 0);
      ctx.lineTo(px, this._h);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
    for (const k of majors) {
      const px = this._uToPx(k, b);
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, this._h);
      ctx.stroke();
      ctx.fillStyle = pal.label;
      ctx.fillText(decadeLabel(k), px + 3, yText);
    }
  }

  // 对数 y 网格:主线 10^k(带标签),次线 2..9×10^k(淡化)
  _drawLogGridY(ctx, pal, b, xText) {
    const { majors, minors } = logTicks(b.w0, b.w1);
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.45;
    ctx.beginPath();
    for (const w of minors) {
      const py = this._vToPy(w, b);
      ctx.moveTo(0, py);
      ctx.lineTo(this._w, py);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
    for (const k of majors) {
      const py = this._vToPy(k, b);
      ctx.beginPath();
      ctx.moveTo(0, py);
      ctx.lineTo(this._w, py);
      ctx.stroke();
      ctx.fillStyle = pal.label;
      ctx.fillText(decadeLabel(k), xText, py + 2);
    }
  }

  // π 刻度:x 轴网格线/标签按 π 的分数步进(π/12 … 24π)
  _drawPiTicksX(ctx, v, pal) {
    const FRACS = [[1, 12], [1, 6], [1, 4], [1, 3], [1, 2], [1, 1], [2, 1], [3, 1], [4, 1], [6, 1], [8, 1], [12, 1], [16, 1], [24, 1]];
    const span = v.xMax - v.xMin;
    let p = 1, q = 1;
    for (const [fp, fq] of FRACS) {
      p = fp; q = fq;
      if (((p / q) * Math.PI * this._w) / span >= 64) break; // 保证标签间距
    }
    const unit = (p / q) * Math.PI;
    const gcd = (a, b) => (b ? gcd(b, a % b) : a);
    const label = (k) => {
      let num = k * p;
      let den = q;
      const g = gcd(Math.abs(num), den);
      num /= g; den /= g;
      const sign = num < 0 ? '-' : '';
      const coef = Math.abs(num) === 1 ? 'π' : `${Math.abs(num)}π`;
      return den === 1 ? sign + coef : `${sign}${coef}/${den}`;
    };
    let yText = this.yToPx(0) + 4;
    if (!Number.isFinite(yText) || yText > this._h - 14) yText = this._h - 14; // 对数 y 轴下无 y=0
    for (let k = Math.ceil(v.xMin / unit); k * unit <= v.xMax; k++) {
      const px = this.xToPx(k * unit);
      const isAxis = k === 0;
      ctx.strokeStyle = isAxis ? pal.axis : pal.grid;
      ctx.lineWidth = isAxis ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, this._h);
      ctx.stroke();
      if (!isAxis) {
        ctx.fillStyle = pal.label;
        ctx.fillText(label(k), px + 3, yText);
      }
    }
  }

  _drawExplicit(fn) {
    const ctx = this.ctx;
    const v = this.view;
    const span = v.yMax - v.yMin;
    ctx.strokeStyle = fn.color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    // 先逐像素采样:超出视窗两倍跨度记为无效(避免渐近线附近画出竖直连线)
    const W = this._w;
    const ys = new Float64Array(W + 1);
    for (let px = 0; px <= W; px++) {
      const x = this.pxToX(px + 0.5);
      const y = fn.eval(x);
      const masked = fn.mask && !fn.mask({ x, y }); // 定义域限制
      ys[px] = (!masked && Number.isFinite(y) && y > v.yMin - 2 * span && y < v.yMax + 2 * span) ? y : NaN;
    }
    let pen = false;
    for (let px = 0; px <= W; px++) {
      const y = ys[px];
      if (!Number.isFinite(y)) { pen = false; continue; }
      // 跳变断线:本步变化远大于相邻步(孤立的陡直连线,如分段函数断点),不连这一段
      if (pen) {
        const dPrev = Math.abs(y - ys[px - 1]);
        const dPrev2 = (px > 1 && Number.isFinite(ys[px - 2])) ? Math.abs(ys[px - 1] - ys[px - 2]) : 0;
        const dNext = (px < W && Number.isFinite(ys[px + 1])) ? Math.abs(ys[px + 1] - y) : 0;
        if (dPrev > span / 32 && dPrev > 6 * Math.max(dPrev2, dNext)) pen = false;
      }
      const cy = this.yToPx(y);
      if (!pen) { ctx.moveTo(px, cy); pen = true; }
      else ctx.lineTo(px, cy);
    }
    ctx.stroke();
  }

  // GPU 隐式渲染:成功返回 true;不可用/表达式不支持/任何异常 → false,调用方走 CPU 路径。
  // 线宽/区域透明度与 CPU 一致;严格不等式的虚线边界在 GPU 下退化为实线(取舍见 drawInequality 注释)。
  _gpuImplicit(fn, mode, quality) {
    try {
      if (!fn.Fsrc || fn.mask || !gpuAvailable()) return false; // 定义域限制仅 CPU 支持
      const glsl = exprToGLSL(fn.Fsrc, this.paramScope || {});
      if (!glsl) return false;
      const dpr = window.devicePixelRatio || 1;
      // 质量映射:草稿档 1×,精细档精度倍率 ≥1.5 时 2× 超采样
      const supersample = quality !== 'draft' && this.precision >= 1.5 ? 2 : 1;
      // 视图以绘图坐标传入(对数轴为 log10 界限),着色器内按 u_log 映射回数据坐标
      const b = this._plotBounds();
      return drawImplicitGPU(this.ctx, {
        F: glsl, color: fn.color,
        view: { xMin: b.u0, xMax: b.u1, yMin: b.w0, yMax: b.w1 },
        logX: this.logX, logY: this.logY,
        cssW: this._w, cssH: this._h, dpr, supersample, mode,
      });
    } catch {
      return false;
    }
  }

  // 隐式/不等式 CPU 采样网格缓存:键含表达式、绘图坐标界限、网格尺寸、对数轴、
  // 命名函数版本与数值参数;无关变化(如其他函数增删、可见性切换)时命中,避免重采样
  _sampleGrid(fn, b, nx, ny) {
    const nums = {};
    for (const [k, v] of Object.entries(this.paramScope || {})) {
      if (typeof v === 'number') nums[k] = v;
    }
    const key = JSON.stringify([
      fn.expr, b.u0, b.u1, b.w0, b.w1, nx, ny,
      this.logX, this.logY, this.defsVersion, nums,
    ]);
    const cached = this._gridCache.get(fn.id);
    if (cached && cached.key === key) return cached.values;
    // 在绘图坐标空间均匀采样(对数轴下小值区域自动加密),F 在数据坐标求值
    const values = [];
    for (let j = 0; j < ny; j++) {
      const yv = this._gy(b.w0 + (j / (ny - 1)) * (b.w1 - b.w0));
      const row = new Array(nx);
      for (let i = 0; i < nx; i++) {
        const xv = this._gx(b.u0 + (i / (nx - 1)) * (b.u1 - b.u0));
        row[i] = fn.eval(xv, yv);
      }
      values.push(row);
    }
    this._gridCache.set(fn.id, { key, values });
    return values;
  }

  _drawImplicit(fn, quality) {
    // 追踪模式吸附候选取自 CPU marching 线段(fn._segs),此时保持 CPU 完整路径
    if (!this.traceMode && this._gpuImplicit(fn, 'curve', quality)) return;
    const ctx = this.ctx;
    const b = this._plotBounds();
    // 草稿档粗网格保证流畅,精细档按用户精度倍率采样(默认与屏幕像素对齐)
    const nx = quality === 'draft'
      ? Math.max(120, Math.round(this._w / 3))
      : Math.max(300, Math.round(this._w * this.precision));
    const ny = Math.max(60, Math.round((nx * this._h) / this._w));
    const values = this._sampleGrid(fn, b, nx, ny);
    // marching 输出为绘图坐标线段(对数轴下为 log10),绘制时经 _uToPx/_vToPy 映射
    const segs = marchingSquares(values, nx, ny, b.u0, b.u1, b.w0, b.w1);
    // 精细档缓存线段供追踪吸附(草稿档不覆盖,保留上次精细结果)
    if (quality !== 'draft') fn._segs = segs;
    ctx.strokeStyle = fn.color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (const [x1, y1, x2, y2] of segs) {
      // 定义域限制:线段中点(换算回数据坐标)落在域外则不画
      if (fn.mask && !fn.mask({ x: this._gx((x1 + x2) / 2), y: this._gy((y1 + y2) / 2) })) continue;
      ctx.moveTo(this._uToPx(x1, b), this._vToPy(y1, b));
      ctx.lineTo(this._uToPx(x2, b), this._vToPy(y2, b));
    }
    ctx.stroke();
  }

  _drawParametric(fn, quality) {
    const ctx = this.ctx;
    const v = this.view;
    const { tMin, tMax } = fn.paramRanges || { tMin: -Math.PI, tMax: Math.PI };
    const n = quality === 'draft'
      ? Math.max(200, Math.round(this._w / 2))
      : Math.max(600, Math.round(this._w * this.precision));
    const xSpan = v.xMax - v.xMin;
    const ySpan = v.yMax - v.yMin;
    ctx.strokeStyle = fn.color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    let pen = false;
    let prevX = 0;
    let prevY = 0;
    for (let i = 0; i <= n; i++) {
      const t = tMin + (i / n) * (tMax - tMin);
      const [fx, fy] = fn.eval(t);
      if (fn.mask && !fn.mask({ t, x: fx, y: fy })) { pen = false; continue; } // 定义域限制
      // 超出视窗两倍跨度视为无效(渐近行为时断开)
      const valid = Number.isFinite(fx) && Number.isFinite(fy)
        && fx > v.xMin - 2 * xSpan && fx < v.xMax + 2 * xSpan
        && fy > v.yMin - 2 * ySpan && fy < v.yMax + 2 * ySpan;
      if (valid && pen && (Math.abs(fx - prevX) > xSpan || Math.abs(fy - prevY) > ySpan)) pen = false;
      if (!valid) { pen = false; continue; }
      const cx = this.xToPx(fx);
      const cy = this.yToPx(fy);
      if (!pen) { ctx.moveTo(cx, cy); pen = true; }
      else ctx.lineTo(cx, cy);
      prevX = fx;
      prevY = fy;
    }
    ctx.stroke();
  }

  // 极坐标 r=f(θ):按 θ 采样转成直角坐标折线;r 为负时按极坐标惯例自动翻转
  _drawPolar(fn, quality) {
    const ctx = this.ctx;
    const v = this.view;
    const { thMin, thMax } = fn.paramRanges || { thMin: 0, thMax: Math.PI * 2 };
    const n = quality === 'draft'
      ? Math.max(200, Math.round(this._w / 2))
      : Math.max(600, Math.round(this._w * this.precision));
    const xSpan = v.xMax - v.xMin;
    const ySpan = v.yMax - v.yMin;
    ctx.strokeStyle = fn.color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    let pen = false;
    let prevX = 0;
    let prevY = 0;
    for (let i = 0; i <= n; i++) {
      const th = thMin + (i / n) * (thMax - thMin);
      const r = fn.eval(th);
      if (!Number.isFinite(r)) { pen = false; continue; }
      const fx = r * Math.cos(th);
      const fy = r * Math.sin(th);
      if (fn.mask && !fn.mask({ 'θ': th, theta: th, x: fx, y: fy })) { pen = false; continue; }
      const valid = fx > v.xMin - 2 * xSpan && fx < v.xMax + 2 * xSpan
        && fy > v.yMin - 2 * ySpan && fy < v.yMax + 2 * ySpan;
      if (valid && pen && (Math.abs(fx - prevX) > xSpan || Math.abs(fy - prevY) > ySpan)) pen = false;
      if (!valid) { pen = false; continue; }
      const cx = this.xToPx(fx);
      const cy = this.yToPx(fy);
      if (!pen) { ctx.moveTo(cx, cy); pen = true; }
      else ctx.lineTo(cx, cy);
      prevX = fx;
      prevY = fy;
    }
    ctx.stroke();
  }

  // 不等式:网格符号判定的半透明区域填充 + marching squares 边界线
  // 严格不等号(< >)边界画虚线,非严格(≤ ≥)画实线
  // GPU 路径:逐像素填充 + fwidth 边界;取舍是严格不等式边界退化为实线(无虚线),换来任意精度下的流畅度
  _drawInequality(fn, quality) {
    // 追踪只吸附隐式曲线,不等式不受 traceMode 限制
    if (this._gpuImplicit(fn, fn.op.startsWith('<') ? 'lt' : 'gt', quality)) return;
    const ctx = this.ctx;
    // 与 _drawImplicit 相同:绘图坐标空间均匀采样,F 在数据坐标求值
    const b = this._plotBounds();
    const nx = quality === 'draft'
      ? Math.max(120, Math.round(this._w / 3))
      : Math.max(300, Math.round(this._w * this.precision));
    const ny = Math.max(60, Math.round((nx * this._h) / this._w));
    const values = this._sampleGrid(fn, b, nx, ny);
    const inside = fn.op.startsWith('<') ? (val) => val < 0 : (val) => val > 0;
    const du = (b.u1 - b.u0) / (nx - 1);
    const dw = (b.w1 - b.w0) / (ny - 1);

    // 区域填充(按格心四角均值判定,半透明)
    ctx.fillStyle = fn.color;
    ctx.globalAlpha = 0.16;
    for (let j = 0; j < ny - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const val = (values[j][i] + values[j][i + 1] + values[j + 1][i] + values[j + 1][i + 1]) / 4;
        if (!Number.isFinite(val) || !inside(val)) continue;
        const cx = this._gx(b.u0 + (i + 0.5) * du);
        const cy = this._gy(b.w0 + (j + 0.5) * dw);
        if (fn.mask && !fn.mask({ x: cx, y: cy })) continue;
        const px0 = this._uToPx(b.u0 + i * du, b);
        const px1 = this._uToPx(b.u0 + (i + 1) * du, b);
        const py0 = this._vToPy(b.w0 + (j + 1) * dw, b);
        const py1 = this._vToPy(b.w0 + j * dw, b);
        ctx.fillRect(px0, py0, px1 - px0 + 0.5, py1 - py0 + 0.5);
      }
    }
    ctx.globalAlpha = 1;

    // 边界线(绘图坐标,经 _uToPx/_vToPy 映射)
    const segs = marchingSquares(values, nx, ny, b.u0, b.u1, b.w0, b.w1);
    ctx.strokeStyle = fn.color;
    ctx.lineWidth = 2;
    ctx.setLineDash(fn.op.length === 1 ? [7, 5] : []);
    ctx.beginPath();
    for (const [x1, y1, x2, y2] of segs) {
      if (fn.mask && !fn.mask({ x: this._gx((x1 + x2) / 2), y: this._gy((y1 + y2) / 2) })) continue;
      ctx.moveTo(this._uToPx(x1, b), this._vToPy(y1, b));
      ctx.lineTo(this._uToPx(x2, b), this._vToPy(y2, b));
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // 点:(x, y);坐标可随可变参数联动
  _drawPoint(fn) {
    const [x, y] = fn.coordEval();
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const ctx = this.ctx;
    const px = this.xToPx(x);
    const py = this.yToPx(y);
    ctx.beginPath();
    ctx.arc(px, py, 5, 0, Math.PI * 2);
    ctx.fillStyle = fn.color;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = this._pal().stroke;
    ctx.stroke();
    const fmt = (num) => Number(num.toPrecision(6)).toString();
    const label = fn.pointName
      ? `${fn.pointName}(${fmt(x)}, ${fmt(y)})`
      : `(${fmt(x)}, ${fmt(y)})`;
    ctx.font = '12px sans-serif';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = fn.color;
    ctx.fillText(label, px + 8, py - 6);
  }

  // 向量场 (P(x,y), Q(x,y)):视图网格上逐格画箭头(像素坐标线段三元组:箭杆+两翼)。
  // 长度按 log(1+|v|) 相对本场最大模长缩放,封顶为单元格尺寸;设最小长度使弱场可见,零向量跳过。
  _vectorFieldArrows(fn, quality) {
    const s = Math.max(0.6, Math.min(2, this.precision)); // 精度倍率(限制范围,防止过密)
    const NX = quality === 'draft' ? 16 : Math.round(24 * s);
    const NY = quality === 'draft' ? 11 : Math.round(16 * s);
    const maxLen = 0.42 * Math.min(this._w / NX, this._h / NY);
    const minLen = 3;
    // 先采样全场,求最大模长用于相对缩放(绘图坐标空间均匀取格,对数轴下小值区域加密)
    const b = this._plotBounds();
    const cells = [];
    let magMax = 0;
    for (let i = 0; i < NX; i++) {
      for (let j = 0; j < NY; j++) {
        const X = this._gx(b.u0 + ((i + 0.5) / NX) * (b.u1 - b.u0));
        const Y = this._gy(b.w0 + ((j + 0.5) / NY) * (b.w1 - b.w0));
        if (fn.mask && !fn.mask({ x: X, y: Y })) continue; // 定义域限制
        const [P, Q] = fn.eval(X, Y);
        if (!Number.isFinite(P) || !Number.isFinite(Q)) continue;
        const mag = Math.hypot(P, Q);
        if (mag < 1e-12) continue; // 零向量不画
        cells.push({ cx: this.xToPx(X), cy: this.yToPx(Y), ux: P / mag, uy: Q / mag, mag });
        if (mag > magMax) magMax = mag;
      }
    }
    const arrows = [];
    if (magMax <= 0) return arrows;
    const logMax = Math.log1p(magMax);
    for (const c of cells) {
      let len = (maxLen * Math.log1p(c.mag)) / logMax;
      if (len < minLen) len = minLen;
      const dx = c.ux * len;
      const dy = -c.uy * len; // 像素 y 向下
      const x0 = c.cx - dx / 2;
      const y0 = c.cy - dy / 2;
      const x1 = c.cx + dx / 2;
      const y1 = c.cy + dy / 2;
      // 箭头:顶点处向后张开两条短翼
      const head = Math.min(5.5, len * 0.45);
      const ang = Math.atan2(dy, dx);
      const a1 = ang + Math.PI * 0.82;
      const a2 = ang - Math.PI * 0.82;
      arrows.push([
        [x0, y0, x1, y1],
        [x1, y1, x1 + head * Math.cos(a1), y1 + head * Math.sin(a1)],
        [x1, y1, x1 + head * Math.cos(a2), y1 + head * Math.sin(a2)],
      ]);
    }
    return arrows;
  }

  _drawVectorField(fn, quality) {
    const ctx = this.ctx;
    ctx.strokeStyle = fn.color;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    for (const arrow of this._vectorFieldArrows(fn, quality)) {
      for (const [x0, y0, x1, y1] of arrow) {
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
      }
    }
    ctx.stroke();
    // 相图(向量场作为自治系统 ẋ=P, ẏ=Q):零倾线 + 流线
    if (fn.phasePortrait) this._drawPhasePortrait(fn, quality);
  }

  // 相图:零倾线 P=0(橙色虚线)与 Q=0(紫色虚线),复用 marching squares 网格采样
  // (与隐式曲线相同的绘图坐标空间采样,对数轴适配);流线仅精细档绘制(草稿档保证平移流畅)
  _drawPhasePortrait(fn, quality) {
    const ctx = this.ctx;
    const b = this._plotBounds();
    const nx = quality === 'draft'
      ? Math.max(120, Math.round(this._w / 3))
      : Math.max(240, Math.round(this._w * 0.7 * this.precision));
    const ny = Math.max(60, Math.round((nx * this._h) / this._w));
    const pVals = [];
    const qVals = [];
    for (let j = 0; j < ny; j++) {
      const yv = this._gy(b.w0 + (j / (ny - 1)) * (b.w1 - b.w0));
      const pRow = new Array(nx);
      const qRow = new Array(nx);
      for (let i = 0; i < nx; i++) {
        const xv = this._gx(b.u0 + (i / (nx - 1)) * (b.u1 - b.u0));
        const [P, Q] = fn.eval(xv, yv);
        pRow[i] = P;
        qRow[i] = Q;
      }
      pVals.push(pRow);
      qVals.push(qRow);
    }
    ctx.lineWidth = 1.5;
    ctx.setLineDash([7, 5]); // 与严格不等式边界相同的虚线样式
    for (const [values, color] of [[pVals, '#f5a623'], [qVals, '#ba68c8']]) {
      const segs = marchingSquares(values, nx, ny, b.u0, b.u1, b.w0, b.w1);
      ctx.strokeStyle = color;
      ctx.beginPath();
      for (const [x1, y1, x2, y2] of segs) {
        // 定义域限制:线段中点(换算回数据坐标)落在域外则不画
        if (fn.mask && !fn.mask({ x: this._gx((x1 + x2) / 2), y: this._gy((y1 + y2) / 2) })) continue;
        ctx.moveTo(this._uToPx(x1, b), this._vToPy(y1, b));
        ctx.lineTo(this._uToPx(x2, b), this._vToPy(y2, b));
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);
    if (quality !== 'draft') this._drawStreamlines(fn);
  }

  // 流线:视口 6×6 种子网格,经典 RK4 向 ±t 两个方向积分(步长 h ∝ 跨度,与斜率场解曲线同约定);
  // 出视口(留半幅余量)、发散、NaN 即停;连续 5 步位移 < 1e-6·跨度视为抵达平衡点附近,停滞停止。
  // 沿程约每 1/4 段画一对小翼指示流向(与向量场箭头同形)
  _drawStreamlines(fn) {
    const ctx = this.ctx;
    const v = this.view;
    const spanX = v.xMax - v.xMin;
    const spanY = v.yMax - v.yMin;
    const span = Math.max(spanX, spanY);
    const b = this._plotBounds();
    const N = 6;
    const h = span / 400;
    const MAX_STEPS = 1200;
    const stagnationTol = 1e-6 * span;
    const integrate = (x0, y0, dir) => {
      const pts = [[x0, y0]];
      let X = x0;
      let Y = y0;
      let slow = 0;
      const step = dir * h;
      for (let i = 0; i < MAX_STEPS; i++) {
        const [p1, q1] = fn.eval(X, Y);
        const [p2, q2] = fn.eval(X + (step / 2) * p1, Y + (step / 2) * q1);
        const [p3, q3] = fn.eval(X + (step / 2) * p2, Y + (step / 2) * q2);
        const [p4, q4] = fn.eval(X + step * p3, Y + step * q3);
        if (![p1, q1, p2, q2, p3, q3, p4, q4].every(Number.isFinite)) break;
        const dX = (step / 6) * (p1 + 2 * p2 + 2 * p3 + p4);
        const dY = (step / 6) * (q1 + 2 * q2 + 2 * q3 + q4);
        X += dX;
        Y += dY;
        if (!Number.isFinite(X) || !Number.isFinite(Y) || Math.abs(X) > 1e8 || Math.abs(Y) > 1e8) break;
        pts.push([X, Y]);
        if (X < v.xMin - spanX * 0.5 || X > v.xMax + spanX * 0.5
          || Y < v.yMin - spanY * 0.5 || Y > v.yMax + spanY * 0.5) break;
        if (Math.hypot(dX, dY) < stagnationTol) { if (++slow >= 5) break; } else slow = 0;
      }
      return pts;
    };
    ctx.strokeStyle = fn.color;
    ctx.lineWidth = 1.4;
    ctx.globalAlpha = 0.85;
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < N; j++) {
        const x0 = this._gx(b.u0 + ((i + 0.5) / N) * (b.u1 - b.u0));
        const y0 = this._gy(b.w0 + ((j + 0.5) / N) * (b.w1 - b.w0));
        if (fn.mask && !fn.mask({ x: x0, y: y0 })) continue; // 定义域限制
        const [P0, Q0] = fn.eval(x0, y0);
        // 种子无效或恰在平衡点上(零向量)则跳过
        if (!Number.isFinite(P0) || !Number.isFinite(Q0) || Math.hypot(P0, Q0) < 1e-12) continue;
        const back = integrate(x0, y0, -1);
        const fwd = integrate(x0, y0, 1);
        const pts = [...back.reverse().slice(1), ...fwd];
        if (pts.length < 2) continue;
        ctx.beginPath();
        ctx.moveTo(this.xToPx(pts[0][0]), this.yToPx(pts[0][1]));
        for (let k = 1; k < pts.length; k++) ctx.lineTo(this.xToPx(pts[k][0]), this.yToPx(pts[k][1]));
        ctx.stroke();
        // 方向箭头:沿折线(即时间增加方向)约每 1/4 程一个
        const every = Math.max(4, Math.floor(pts.length / 4));
        for (let k = every; k < pts.length; k += every) {
          const ax = this.xToPx(pts[k - 1][0]);
          const ay = this.yToPx(pts[k - 1][1]);
          const bx = this.xToPx(pts[k][0]);
          const by = this.yToPx(pts[k][1]);
          const dx = bx - ax;
          const dy = by - ay;
          if (Math.hypot(dx, dy) < 2) continue;
          const ang = Math.atan2(dy, dx);
          const head = 5;
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.lineTo(bx + head * Math.cos(ang + Math.PI * 0.82), by + head * Math.sin(ang + Math.PI * 0.82));
          ctx.moveTo(bx, by);
          ctx.lineTo(bx + head * Math.cos(ang - Math.PI * 0.82), by + head * Math.sin(ang - Math.PI * 0.82));
          ctx.stroke();
        }
      }
    }
    ctx.globalAlpha = 1;
  }

  // 等值线高度:显式高度(可含可变参数,随求值联动)过滤非有限值并去重排序;
  // 省略时按网格值域取约 count 个漂亮等值(1/2/5 步进)
  _contourLevels(fn, values, count) {
    if (fn.contourLevels) {
      const lv = fn.contourLevels().filter((v) => Number.isFinite(v));
      return [...new Set(lv)].sort((a, b) => a - b);
    }
    let lo = Infinity, hi = -Infinity;
    for (const row of values) {
      for (const v of row) {
        if (Number.isFinite(v)) {
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
    }
    const span = hi - lo;
    if (!(span > 0)) return [];
    const step = this._niceStep(span / count);
    const levels = [];
    for (let c = Math.ceil(lo / step) * step; c <= hi && levels.length < 60; c += step) {
      levels.push(c);
    }
    return levels;
  }

  // 等值线颜色:按高度在高度集合内归一化,冷(蓝)→暖(红) HSL 渐变
  _contourColor(t) {
    return `hsl(${Math.round(240 * (1 - t))}, 80%, 55%)`;
  }

  // 等值线 contour(f(x,y)):与隐式曲线相同的绘图坐标空间采样(对数轴适配),
  // 每个高度做一次 marching squares;颜色按高度渐变,精细档每条等值线最多标注一次高度值
  _drawContour(fn, quality) {
    const ctx = this.ctx;
    const b = this._plotBounds();
    const nx = quality === 'draft'
      ? Math.max(120, Math.round(this._w / 3))
      : Math.max(300, Math.round(this._w * this.precision));
    const ny = Math.max(60, Math.round((nx * this._h) / this._w));
    const values = this._sampleGrid(fn, b, nx, ny);
    const levels = this._contourLevels(fn, values, quality === 'draft' ? 5 : 9);
    if (!levels.length) return;
    const lMin = levels[0];
    const lSpan = levels[levels.length - 1] - lMin || 1;
    // 每级至多一个标注;级数过多(显得杂乱)时全部不标
    const showLabel = quality !== 'draft' && levels.length <= 14;
    ctx.lineWidth = 1.5;
    ctx.font = '10px sans-serif';
    for (const c of levels) {
      const shifted = values.map((row) => row.map((v) => v - c));
      const segs = marchingSquares(shifted, nx, ny, b.u0, b.u1, b.w0, b.w1);
      if (!segs.length) continue;
      const col = this._contourColor((c - lMin) / lSpan);
      ctx.strokeStyle = col;
      ctx.beginPath();
      for (const [x1, y1, x2, y2] of segs) {
        // 定义域限制:线段中点(换算回数据坐标)落在域外则不画
        if (fn.mask && !fn.mask({ x: this._gx((x1 + x2) / 2), y: this._gy((y1 + y2) / 2) })) continue;
        ctx.moveTo(this._uToPx(x1, b), this._vToPy(y1, b));
        ctx.lineTo(this._uToPx(x2, b), this._vToPy(y2, b));
      }
      ctx.stroke();
      if (showLabel) {
        // 取中段一条线段的像素中点标注高度值
        const s = segs[Math.floor(segs.length / 2)];
        const mx = this._uToPx((s[0] + s[2]) / 2, b);
        const my = this._vToPy((s[1] + s[3]) / 2, b);
        ctx.fillStyle = col;
        ctx.fillText(String(Number(c.toPrecision(4))), mx + 3, my - 3);
      }
    }
  }

  // 迭代蛛网图 iter(f(x), x0, n):y=f(x) 曲线 + y=x 灰色虚线对角线 + 阶梯折线(fn 颜色)。
  // 阶梯在数据空间生成,逐顶点经 xToPx/yToPx 映射(对数轴自动适配;像素非有限时断开)。
  // 草稿档限 100 步(约 200 顶点)保证流畅;精细档按输入步数(上限 1000)
  _drawCobweb(fn, quality) {
    const ctx = this.ctx;
    const v = this.view;
    // y = x 对角线(灰色虚线)
    ctx.strokeStyle = this._pal().label;
    ctx.lineWidth = 1.2;
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    ctx.moveTo(this.xToPx(v.xMin), this.yToPx(v.xMin));
    ctx.lineTo(this.xToPx(v.xMax), this.yToPx(v.xMax));
    ctx.stroke();
    ctx.setLineDash([]);
    // y = f(x) 本体(复用显函数绘制:断线/定义域规则一致)
    this._drawExplicit(fn);
    // 阶梯折线:初值与步数可含可变参数,逐次绘制时求值(随滑块联动)
    const [x0, nRaw] = fn.iterInit();
    const n = Math.min(1000, Math.round(nRaw));
    if (!Number.isFinite(x0) || !(n >= 1)) return;
    const pts = cobwebIterate(fn.eval, x0, quality === 'draft' ? Math.min(n, 100) : n);
    ctx.strokeStyle = fn.color;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    let pen = false;
    for (const [X, Y] of pts) {
      if (fn.mask && !fn.mask({ x: X, y: Y })) { pen = false; continue; }
      const px = this.xToPx(X);
      const py = this.yToPx(Y);
      if (!Number.isFinite(px) || !Number.isFinite(py)) { pen = false; continue; }
      if (!pen) { ctx.moveTo(px, py); pen = true; }
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
  }

  // 复变域着色 GPU 渲染:成功返回 true;不可用/表达式不支持/定义域限制/对数轴/任何异常 → false 走 CPU。
  // 对数轴下视图与数据坐标非线性,着色器按线性插值会错位,因此直接回退 CPU(CPU 采样经 pxToX/pxToY 自动适配)。
  _gpuComplexmap(fn, quality) {
    try {
      if (!fn.csrc || fn.mask || this.logX || this.logY || !gpuComplexAvailable()) return false;
      const glsl = exprToComplexGLSL(fn.csrc, this.paramScope || {});
      if (!glsl) return false;
      const dpr = window.devicePixelRatio || 1;
      // 质量映射:草稿档 1×,精细档精度倍率 ≥1.5 时 2× 超采样(与隐式一致)
      const supersample = quality !== 'draft' && this.precision >= 1.5 ? 2 : 1;
      const v = this.view;
      return drawComplexGPU(this.ctx, {
        W: glsl,
        view: { xMin: v.xMin, xMax: v.xMax, yMin: v.yMin, yMax: v.yMax },
        cssW: this._w, cssH: this._h, dpr, supersample,
      });
    } catch {
      return false;
    }
  }

  // 复变函数 f(z) 域着色:辐角→色相,模长→亮度,模/相等值网格线压暗(见 glcomplex.js)。
  // CPU 回退:降分辨率 ImageData + drawImage 放大(草稿 1/3,精细 1/2,高精度档全分辨率;总像素封顶 ~120 万)
  _drawComplexmap(fn, quality) {
    if (this._gpuComplexmap(fn, quality)) return;
    const div = quality === 'draft' ? 3 : (this.precision >= 1.5 ? 1 : 2);
    let rw = Math.max(2, Math.ceil(this._w / div));
    let rh = Math.max(2, Math.ceil(this._h / div));
    const cap = 1200000;
    if (rw * rh > cap) {
      const s = Math.sqrt(cap / (rw * rh));
      rw = Math.max(2, Math.floor(rw * s));
      rh = Math.max(2, Math.floor(rh * s));
    }
    // 像素缓存:键含表达式(含定义域文本)、视图、尺寸、命名函数版本与数值参数(与 _sampleGrid 同思路)
    const nums = {};
    for (const [k, val] of Object.entries(this.paramScope || {})) {
      if (typeof val === 'number') nums[k] = val;
    }
    const v = this.view;
    const key = JSON.stringify([fn.expr, v.xMin, v.xMax, v.yMin, v.yMax, rw, rh, this.defsVersion, nums]);
    let entry = this._cmapCache.get(fn.id);
    if (!entry || entry.key !== key) {
      // 像素中心经 pxToX/pxToY 取数据坐标(对数轴自动适配,非正数区域自然透明)
      const data = renderComplexCPU({
        evalFn: fn.eval,
        mask: fn.mask,
        pxW: rw,
        pxH: rh,
        sample: (i, j) => [
          this.pxToX(((i + 0.5) / rw) * this._w),
          this.pxToY(((j + 0.5) / rh) * this._h),
        ],
      });
      if (!data) return;
      entry = { key, data, rw, rh };
      this._cmapCache.set(fn.id, entry);
    }
    if (!this._cmapCanvas) this._cmapCanvas = document.createElement('canvas');
    const cv = this._cmapCanvas;
    if (cv.width !== entry.rw) cv.width = entry.rw;
    if (cv.height !== entry.rh) cv.height = entry.rh;
    const cctx = cv.getContext('2d');
    cctx.putImageData(new ImageData(entry.data, entry.rw, entry.rh), 0, 0);
    const ctx = this.ctx;
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = quality === 'draft' ? 'low' : 'high';
    ctx.drawImage(cv, 0, 0, this._w, this._h);
    ctx.restore();
  }

  // 极坐标网格:同心圆 + 每 30° 射线 + 半径标注
  _drawPolarGrid() {
    const ctx = this.ctx;
    const v = this.view;
    const pal = this._pal();
    const ox = this.xToPx(0);
    const oy = this.yToPx(0);
    const corners = [
      [v.xMin, v.yMin], [v.xMin, v.yMax],
      [v.xMax, v.yMin], [v.xMax, v.yMax],
    ];
    const rMax = Math.max(...corners.map(([x, y]) => Math.hypot(x, y)));
    if (!(rMax > 0) || !Number.isFinite(rMax)) return;
    const step = this._niceStep((rMax * 150) / Math.min(this._w, this._h));
    const scaleX = this._w / (v.xMax - v.xMin); // 像素/单位(允许非等比)
    const scaleY = this._h / (v.yMax - v.yMin);

    ctx.font = '11px sans-serif';
    ctx.textBaseline = 'top';
    // 射线(每 30°)
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    for (let k = 0; k < 12; k++) {
      const a = (k * Math.PI) / 6;
      const ex = Math.cos(a) * rMax;
      const ey = Math.sin(a) * rMax;
      ctx.beginPath();
      ctx.moveTo(this.xToPx(-ex), this.yToPx(-ey));
      ctx.lineTo(this.xToPx(ex), this.yToPx(ey));
      ctx.stroke();
    }
    // 同心圆(非等比视图下呈椭圆,与数据一致)
    for (let r = step; r <= rMax; r += step) {
      ctx.beginPath();
      ctx.ellipse(ox, oy, r * scaleX, r * scaleY, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = pal.label;
      ctx.fillText(this._fmtNum(r, step), ox + r * scaleX + 3, oy + 3);
    }
    // 坐标轴
    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, oy);
    ctx.lineTo(this._w, oy);
    ctx.moveTo(ox, 0);
    ctx.lineTo(ox, this._h);
    ctx.stroke();
    ctx.fillStyle = pal.label;
    ctx.fillText('O', ox + 4, oy + 4);
  }

  _drawMarkers() {
    const ctx = this.ctx;
    const pal = this._pal();
    const showLabel = this.markers.length <= 12;
    ctx.font = '11px sans-serif';
    for (const m of this.markers) {
      if (!Number.isFinite(m.x) || !Number.isFinite(m.y)) continue;
      const px = this.xToPx(m.x);
      const py = this.yToPx(m.y);
      if (px < -20 || px > this._w + 20 || py < -20 || py > this._h + 20) continue;
      ctx.beginPath();
      ctx.arc(px, py, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = m.color;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = pal.stroke;
      ctx.stroke();
      if (showLabel && m.label) {
        ctx.fillStyle = m.color;
        ctx.fillText(m.label, px + 7, py - 6);
      }
    }
  }
}
