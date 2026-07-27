// 信息面板:调用 SymPy 分析服务,用 KaTeX 渲染精确符号结果
import { splitTopLevel, complexLandscapeExpr } from './expr.js';

function mathNode(latex, fallbackText) {
  const s = document.createElement('span');
  try {
    katex.render(latex, s, { throwOnError: false });
  } catch {
    s.textContent = fallbackText ?? latex;
  }
  return s;
}

function approxNode(approx) {
  const s = document.createElement('span');
  s.className = 'numeric-tag';
  s.textContent = ` (≈ ${Number(approx.toPrecision(8))})`;
  return s;
}

export class AnalysisPanel {
  constructor(container) {
    this.el = container;
    this._reqSeq = 0; // CAS 请求序号:单调递增,仅最新请求的响应可更新面板(防竞态)
  }

  /** 判断序号对应的请求是否已被更新的请求取代(过期响应一律丢弃,不动面板) */
  _expired(seq) {
    return seq !== this._reqSeq;
  }

  _msg(text, cls = 'muted') {
    this.el.innerHTML = '';
    const p = document.createElement('p');
    p.className = cls;
    p.textContent = text;
    this.el.appendChild(p);
  }

  _section(title) {
    const sec = document.createElement('div');
    sec.className = 'info-section';
    const h = document.createElement('h3');
    h.textContent = title;
    sec.appendChild(h);
    this.el.appendChild(sec);
    return sec;
  }

  _item(sec, node, tag, addExpr) {
    const div = document.createElement('div');
    div.className = 'info-item';
    if (tag) {
      const t = document.createElement('span');
      t.className = 'tag';
      t.textContent = tag;
      div.appendChild(t);
    }
    div.appendChild(node);
    if (addExpr) div.appendChild(this._addBtn(addExpr));
    sec.appendChild(div);
  }

  // 「＋」按钮:把符号结果(sstr)转为 mathjs 语法加为图像
  _addBtn(exprText) {
    const btn = document.createElement('button');
    btn.className = 'btn tiny';
    btn.textContent = '＋';
    btn.title = '加为图像:' + exprText;
    btn.addEventListener('click', () => {
      if (this.onAddExpr) this.onAddExpr(exprText.replace(/\*\*/g, '^'));
    });
    return btn;
  }

  _text(text) {
    return document.createTextNode(text);
  }

  /** 对外暴露的纯文本消息接口 */
  showMessage(text) {
    this._msg(text);
  }

  /** CAS 运算菜单:在面板中列出通用符号运算(支持 2D/3D 显函数与隐式曲线)。
   * 显函数作用于表达式本体;隐式曲线「求解」按原方程处理,其余作用于左端减右端;
   * 参数/极坐标曲线不支持(变量不是 x,请用「分析」)。 */
  casMenu(fn, scope, view2d, extras = {}) {
    if (!['explicit2d', 'explicit3d', 'implicit2d'].includes(fn.type)) {
      this._msg('CAS 运算仅支持 2D/3D 显函数与隐式曲线(参数/极坐标曲线请用「分析」)。');
      return;
    }
    this._casCtx = { fn, scope, view2d, extras };
    this.el.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'info-expr';
    head.textContent = `CAS 运算:${fn.expr}`;
    this.el.appendChild(head);

    const sec = this._section('选择运算');
    const run = (op, extra = {}) => this.casOp(op, extra);
    const btn = (parent, text, title, onclick) => {
      const b = document.createElement('button');
      b.className = 'btn small';
      b.textContent = text;
      if (title) b.title = title;
      b.addEventListener('click', onclick);
      parent.appendChild(b);
    };

    const r1 = document.createElement('div');
    r1.className = 'tool-row';
    sec.appendChild(r1);
    btn(r1, '化简', 'simplify', () => run('simplify'));
    btn(r1, '展开', 'expand', () => run('expand'));
    btn(r1, '因式分解', 'factor', () => run('factor'));
    btn(r1, '求解', '解方程 expr = 0(实数解,限当前视图 x 范围)', () => run('solve_eq'));

    const r2 = document.createElement('div');
    r2.className = 'tool-row';
    sec.appendChild(r2);
    r2.appendChild(this._text('极限 x→'));
    const pt = document.createElement('input');
    pt.className = 'bound';
    pt.value = '0';
    pt.title = '极限点:数值、pi、oo、-oo、sqrt(2) 等';
    const dir = document.createElement('select');
    dir.title = '方向';
    for (const [v, t] of [['', '双侧'], ['+', '右'], ['-', '左']]) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = t;
      dir.appendChild(o);
    }
    r2.append(pt, dir);
    btn(r2, '求极限', 'limit', () => run('limit', { point: pt.value.trim() || '0', dir: dir.value }));

    const r3 = document.createElement('div');
    r3.className = 'tool-row';
    sec.appendChild(r3);
    btn(r3, '不定积分', '∫f dx(关于 x)', () => run('integrate_indef'));
    r3.appendChild(this._text(' n ='));
    const nn = document.createElement('input');
    nn.className = 'bound';
    nn.type = 'number';
    nn.value = '2';
    nn.min = '1';
    nn.max = '5';
    r3.appendChild(nn);
    btn(r3, 'n阶导数', 'dⁿf/dxⁿ(n 取 1–5)', () => run('diff_n', { n: parseInt(nn.value, 10) }));

    // 分步讲解(类 Wolfram 分步):仅单变量显函数(关于 x)
    if (fn.type === 'explicit2d') {
      const r4 = document.createElement('div');
      r4.className = 'tool-row';
      sec.appendChild(r4);
      btn(r4, '分步求导', '逐步展示求导过程(链式/乘法/商式等法则)', () => run('cas_diff_steps'));
      btn(r4, '分步积分', '逐步展示积分过程(换元/分部等法则)', () => run('cas_integral_steps'));
    }

    const note = document.createElement('p');
    note.className = 'info-note';
    note.textContent = fn.type === 'implicit2d'
      ? '隐式曲线:「求解」按原方程 F(x,y)=0 处理,其余运算作用于左端减右端。'
      : '求解在当前视图 x 范围内求实数解;极限点支持 oo、-oo、pi、sqrt(2) 等。';
    sec.appendChild(note);
  }

  /** 执行一次 CAS 运算并渲染结果(op 即 worker action 名;额外输入由菜单内联控件给出) */
  async casOp(op, extra = {}) {
    const ctx = this._casCtx;
    if (!ctx) return;
    const { fn, scope, view2d, extras } = ctx;
    const expr = fn.expr.replace(/\{[^{}]+\}/g, '').trim(); // 去掉定义域后缀 {…}
    const payload = {
      action: op,
      expr,
      params: AnalysisPanel.numericParams(scope),
      definitions: extras.definitions,
      ...extra,
    };
    if (op === 'solve_eq') payload.xRange = [view2d.xMin, view2d.xMax];
    const seq = ++this._reqSeq; // 取新序号:此前的在途请求响应将被丢弃
    this._msg('正在计算,请稍候…', 'info-loading');
    let resp;
    try {
      resp = await window.cas.analyze(payload);
    } catch (e) {
      if (this._expired(seq)) return;
      this._msg('计算失败:' + e);
      return;
    }
    if (this._expired(seq)) return; // 已有更新请求:保留面板当前内容(如新的「正在计算」)
    if (!resp.ok) {
      this._msg('计算失败:' + (resp.error || '未知错误'));
      return;
    }
    this._renderCas(fn, op, resp.data);
  }

  /** 渲染 CAS 结果(KaTeX);显函数结果带「＋」可加为图像 */
  _renderCas(fn, op, d) {
    this.el.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'info-expr';
    head.textContent = `CAS:${fn.expr}`;
    this.el.appendChild(head);
    const back = document.createElement('button');
    back.className = 'btn tiny';
    back.textContent = '‹ 返回 CAS 菜单';
    back.addEventListener('click', () => {
      const c = this._casCtx;
      if (c) this.casMenu(c.fn, c.scope, c.view2d, c.extras);
    });
    this.el.appendChild(back);

    // 结果可绘制成图像的条件:显函数(结果只含 x)
    const plottable = fn.type === 'explicit2d';

    if (op === 'solve_eq') {
      const sec = this._section(`求解 = 0${d.domainText ? `,x ∈ ${d.domainText}` : ''}`);
      if (d.error) this._item(sec, this._text('无法精确求解'));
      else {
        for (const s of d.solutions) {
          const n = document.createElement('span');
          n.append(this._text('x = '), mathNode(s.latex, s.text));
          if (s.approx != null) n.appendChild(approxNode(s.approx));
          this._item(sec, n);
        }
        if (d.note) {
          const p = document.createElement('p');
          p.className = 'info-note';
          p.textContent = d.note;
          sec.appendChild(p);
        }
        for (const s of d.complexSolutions || []) {
          const n = document.createElement('span');
          n.append(this._text('x = '), mathNode(s.latex, s.text));
          this._item(sec, n, '复数');
        }
      }
      return;
    }
    if (op === 'limit') {
      const arrow = d.dirText === '+' ? '⁺' : d.dirText === '-' ? '⁻' : '';
      const sec = this._section(`极限 x→${d.pointText}${arrow}`);
      const n = document.createElement('span');
      n.append(this._text('= '), mathNode(d.value.latex, d.value.text));
      if (d.value.approx != null) n.appendChild(approxNode(d.value.approx));
      this._item(sec, n);
      return;
    }
    if (op === 'integrate_indef' && d.unevaluated) {
      const sec = this._section('不定积分');
      this._item(sec, this._text(d.note || '无法求出初等原函数'));
      return;
    }
    if (op === 'cas_diff_steps' || op === 'cas_integral_steps') {
      const sec = this._section(op === 'cas_diff_steps' ? '分步求导' : '分步积分');
      this._renderSteps(sec, d);
      return;
    }
    const titles = {
      simplify: '化简',
      expand: '展开',
      factor: '因式分解',
      integrate_indef: '不定积分(省略 +C)',
      diff_n: `${d.nText || ''} 阶导数`,
    };
    const sec = this._section(titles[op] || op);
    const n = document.createElement('span');
    n.append(this._text('= '), mathNode(d.result.latex, d.result.text));
    if (d.result.approx != null) n.appendChild(approxNode(d.result.approx));
    this._item(sec, n, null, plottable ? d.result.text : null);
  }

  /** 渲染分步讲解(分步求导/分步积分):可折叠有序列表,每项为规则名(粗体)+ KaTeX 等式 + 注解;
   * 最终结果带「结果」标签高亮,并可「＋」加为图像(结果只含 x,必定可绘制) */
  _renderSteps(sec, d) {
    const steps = d.steps || [];
    if (steps.length) {
      const det = document.createElement('details');
      det.className = 'step-details';
      det.open = true;
      const sum = document.createElement('summary');
      sum.textContent = `求解步骤(共 ${steps.length} 步)`;
      det.appendChild(sum);
      const ol = document.createElement('ol');
      ol.className = 'step-list';
      for (const st of steps) {
        const li = document.createElement('li');
        const t = document.createElement('b');
        t.textContent = st.title;
        li.appendChild(t);
        if (st.latex) li.appendChild(mathNode(st.latex, ''));
        if (st.note) {
          const nt = document.createElement('span');
          nt.className = 'step-note';
          nt.textContent = st.note;
          li.appendChild(nt);
        }
        ol.appendChild(li);
      }
      det.appendChild(ol);
      sec.appendChild(det);
    }
    if (d.result) {
      const n = document.createElement('span');
      n.append(this._text('= '), mathNode(d.result.latex, d.result.text));
      if (d.result.approx != null) n.appendChild(approxNode(d.result.approx));
      this._item(sec, n, '结果', d.result.text);
    }
    if (d.note) {
      const p = document.createElement('p');
      p.className = 'info-note';
      p.textContent = d.note;
      sec.appendChild(p);
    }
  }

  /** 过滤出数值参数(命名函数是函数值,无法通过 IPC 结构化克隆) */
  static numericParams(scope) {
    return Object.fromEntries(Object.entries(scope).filter(([, v]) => typeof v === 'number'));
  }

  /** 分析指定函数;2D 曲线返回图像标记点数组,3D 返回 null。
   * extras: { tRange, thRange, definitions }(参数/极坐标范围与命名函数定义,由 renderer 提供) */
  async analyze(fn, scope, view2d, ranges3d, extras = {}) {
    const seq = ++this._reqSeq; // 取新序号:此前的在途请求响应将被丢弃
    const expr = fn.expr.replace(/\{[^{}]+\}/g, '').trim(); // 去掉定义域后缀 {…}
    const payload = {
      params: AnalysisPanel.numericParams(scope),
      definitions: extras.definitions,
      xRange: [view2d.xMin, view2d.xMax],
      yRange: [view2d.yMin, view2d.yMax],
    };
    let kind;
    if (fn.type === 'explicit2d') {
      kind = '2d';
      Object.assign(payload, { action: 'analyze2d', expr });
    } else if (fn.type === 'explicit3d') {
      kind = '3d';
      Object.assign(payload, { action: 'analyze3d', expr });
      payload.xRange = [ranges3d.xMin, ranges3d.xMax];
      payload.yRange = [ranges3d.yMin, ranges3d.yMax];
    } else if (fn.type === 'implicit2d') {
      kind = 'implicit';
      Object.assign(payload, { action: 'analyze_implicit', expr });
    } else if (fn.type === 'vectorfield2d') {
      kind = 'system';
      const parts = this._vectorParts(expr, 2);
      if (!parts) {
        this._msg('无法解析向量场分量。');
        return null;
      }
      Object.assign(payload, { action: 'analyze_system', exprP: parts[0], exprQ: parts[1] });
    } else if (fn.type === 'vectorfield3d') {
      kind = 'vf3';
      const parts3 = this._vectorParts(expr, 3);
      if (!parts3) {
        this._msg('无法解析向量场分量。');
        return null;
      }
      Object.assign(payload, {
        action: 'div_curl', exprP: parts3[0], exprQ: parts3[1], exprR: parts3[2],
      });
    } else if (fn.type === 'contour2d') {
      kind = 'gradfield';
      const cm = expr.match(/^contour\s*\((.*)\)$/s);
      const inner = cm ? splitTopLevel(cm[1])[0] : expr; // 取 contour(f, …) 的内层 f
      Object.assign(payload, { action: 'gradient_field', expr: inner });
    } else if (fn.type === 'parametric2d') {
      kind = 'parametric';
      const parts = splitTopLevel(expr).map((p) => {
        const m = p.match(/^[xyz]\s*=\s*(.+)$/s); // 剥离 x=/y= 前缀
        return m ? m[1].trim() : p;
      });
      Object.assign(payload, {
        action: 'analyze_parametric', exprX: parts[0], exprY: parts[1], tRange: extras.tRange,
      });
    } else if (fn.type === 'polar2d') {
      kind = 'polar';
      Object.assign(payload, { action: 'analyze_polar', expr, thRange: extras.thRange });
    } else if (fn.type === 'cobweb') {
      kind = 'iter';
      const m = expr.match(/^iter\s*\((.*)\)$/s);
      const parts = m ? splitTopLevel(m[1]) : [expr];
      Object.assign(payload, { action: 'analyze_iter', expr: parts[0] });
    } else if (fn.type === 'complexmap') {
      kind = 'complex';
      Object.assign(payload, { action: 'analyze_complex', expr: this._complexBody(fn) });
    } else {
      this._msg('该类型暂不支持符号分析,可绘制图像。');
      return null;
    }
    this._msg('正在分析,请稍候…', 'info-loading');
    let resp;
    try {
      resp = await window.cas.analyze(payload);
    } catch (e) {
      if (this._expired(seq)) return null;
      this._msg('分析失败:' + e);
      return null;
    }
    if (this._expired(seq)) return null; // 已有更新请求:不覆盖面板、不返回标记
    if (!resp.ok) {
      this._msg('分析失败:' + (resp.error || '未知错误'));
      return null;
    }
    if (kind === '2d') {
      return this._render2d(fn, resp.data, {
        params: payload.params, definitions: payload.definitions, xRange: payload.xRange,
      });
    }
    if (kind === '3d') {
      return this._render3d(fn, resp.data, {
        expr, params: payload.params, definitions: payload.definitions,
        xRange: payload.xRange, yRange: payload.yRange,
      });
    }
    if (kind === 'implicit') return this._renderImplicit(fn, resp.data);
    if (kind === 'system') {
      // 相图分析之外再取散度/旋度(第二次调用;失败不拖垮主分析,仅隐藏该节)
      let dc = null;
      try {
        const dcResp = await window.cas.analyze({
          action: 'div_curl',
          exprP: payload.exprP,
          exprQ: payload.exprQ,
          params: payload.params,
          definitions: payload.definitions,
        });
        if (dcResp.ok) dc = dcResp.data;
      } catch { /* 忽略:无散度/旋度数据时仅渲染平衡点部分 */ }
      if (this._expired(seq)) return null; // 第二次调用期间已有更新请求
      return this._renderSystem(fn, resp.data, dc, {
        exprP: payload.exprP, exprQ: payload.exprQ,
        params: payload.params, definitions: payload.definitions,
      });
    }
    if (kind === 'vf3') return this._renderVF3(fn, resp.data);
    if (kind === 'gradfield') return this._renderGradField(fn, resp.data);
    if (kind === 'iter') return this._renderIter(fn, resp.data);
    if (kind === 'complex') return this._renderComplex(fn, resp.data);
    if (kind === 'parametric') {
      return this._renderParametric(fn, resp.data, {
        exprX: payload.exprX, exprY: payload.exprY, tRange: extras.tRange,
        params: payload.params, definitions: payload.definitions,
      });
    }
    return this._renderPolar(fn, resp.data);
  }

  /** 取复变函数定义 f(z)=body 的函数体(顶层等号右侧;无等号则整体视为函数体) */
  _complexBody(fn) {
    const expr = fn.expr.replace(/\{[^{}]+\}/g, '').trim();
    const eq = expr.indexOf('=');
    return eq >= 0 ? expr.slice(eq + 1).trim() : expr;
  }

  /** 取向量场表达式的 n 个分量:兼容 P, Q 顶层逗号与 (P, Q) 括号两种写法;
   * 并剥离可选的 x=/y=/z= 分量前缀(与 classifyParametric 一致) */
  _vectorParts(expr, n) {
    let parts = splitTopLevel(expr);
    if (parts.length === 1) {
      const m = expr.match(/^\((.*)\)$/s);
      if (m) parts = splitTopLevel(m[1]);
    }
    if (parts.length !== n) return null;
    return parts.map((p) => {
      const m = p.match(/^[xyz]\s*=\s*(.+)$/s);
      return m ? m[1].trim() : p;
    });
  }

  /** 渲染复变函数分析:零点/极点(视窗内,含重数,打上「零」「极」标记),
   * 附 |f(z)| 模曲面「投到 3D 曲面」按钮(经 onAddExpr 加为 explicit3d 图像) */
  _renderComplex(fn, d) {
    this.el.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'info-expr';
    head.textContent = `复变函数:${fn.expr}`;
    this.el.appendChild(head);
    const note = document.createElement('p');
    note.className = 'info-note';
    note.textContent = `零点与极点在当前视窗 ${d.boxText} 内求解(z = x + iy)。`;
    this.el.appendChild(note);

    const markers = [];

    const secZ = this._section('零点');
    if (d.numeric) {
      const p = document.createElement('p');
      p.className = 'info-note';
      p.textContent = '无法精确求解,以下含数值近似解。';
      secZ.appendChild(p);
    }
    if (!d.zeros || !d.zeros.length) this._item(secZ, this._text('视窗内无零点'));
    for (const zp of d.zeros || []) {
      const n = document.createElement('span');
      n.append(this._text('z = '), mathNode(zp.z.latex, zp.z.text));
      this._item(secZ, n, `重数 ${zp.multiplicity}`);
      if (zp.x.approx != null && zp.y.approx != null) {
        markers.push({ x: zp.x.approx, y: zp.y.approx, label: '零' });
      }
    }

    const secP = this._section('极点');
    if (!d.poles || !d.poles.length) this._item(secP, this._text('视窗内无极点'));
    for (const pp of d.poles || []) {
      const n = document.createElement('span');
      n.append(this._text('z = '), mathNode(pp.z.latex, pp.z.text));
      this._item(secP, n, `重数 ${pp.multiplicity}`);
      if (pp.x.approx != null && pp.y.approx != null) {
        markers.push({ x: pp.x.approx, y: pp.y.approx, label: '极' });
      }
    }
    if (d.note) {
      const p = document.createElement('p');
      p.className = 'info-note';
      p.textContent = d.note;
      secP.appendChild(p);
    }

    // |f(z)| 模曲面:加为 3D 显式曲面(纵轴为模;复数中间过程由 mathjs 求值)
    const secL = this._section('|f(z)| 模曲面(解析景观)');
    const landscape = complexLandscapeExpr(this._complexBody(fn));
    const btnL = document.createElement('button');
    btnL.className = 'btn small';
    btnL.textContent = '投到 3D 曲面';
    btnL.title = '加为图像:' + landscape;
    btnL.addEventListener('click', () => {
      if (this.onAddExpr) this.onAddExpr(landscape);
    });
    secL.appendChild(btnL);

    return markers;
  }

  _render2d(fn, d, ctx) {
    this.el.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'info-expr';
    head.textContent = `f(x) = ${fn.expr}`;
    this.el.appendChild(head);
    const note = document.createElement('p');
    note.className = 'info-note';
    note.textContent = `零点/极值等在区间 ${d.domainText} 内求解;导数与奇偶性为全局性质。`;
    this.el.appendChild(note);

    const markers = [];

    // 定义域与值域(全局性质;求解失败时不显示该行)
    const secDR = this._section('定义域 / 值域');
    let hasDR = false;
    if (d.naturalDomain) {
      hasDR = true;
      const n = document.createElement('span');
      n.append(this._text('定义域:'), mathNode(d.naturalDomain.latex, d.naturalDomain.text));
      this._item(secDR, n);
    }
    if (d.range) {
      hasDR = true;
      const n = document.createElement('span');
      n.append(this._text('值域:'), mathNode(d.range.latex, d.range.text));
      this._item(secDR, n);
    }
    if (!hasDR) this._item(secDR, this._text('无法求解'));

    // 导数(「＋」可直接把 f′、f″ 加为图像)
    const secD = this._section('导数');
    if (!d.derivative1.error) {
      const n = document.createElement('span');
      n.append(this._text("f'(x) = "), mathNode(d.derivative1.latex, d.derivative1.text));
      this._item(secD, n, null, d.derivative1.text);
    }
    if (!d.derivative2.error) {
      const n = document.createElement('span');
      n.append(this._text("f''(x) = "), mathNode(d.derivative2.latex, d.derivative2.text));
      this._item(secD, n, null, d.derivative2.text);
    }

    // 零点
    const secZ = this._section('零点');
    if (d.zeros.error) this._item(secZ, this._text('无法精确求解'));
    else if (d.zeros.length === 0) this._item(secZ, this._text('区间内无零点'));
    else {
      for (const z of d.zeros) {
        const n = document.createElement('span');
        n.append(this._text('x = '), mathNode(z.latex, z.text));
        if (z.approx != null) n.appendChild(approxNode(z.approx));
        this._item(secZ, n);
        if (z.approx != null) markers.push({ x: z.approx, y: 0, label: '零点' });
      }
    }

    // y 轴截距
    const secY = this._section('y 轴截距');
    if (!d.yIntercept) this._item(secY, this._text('不存在(x = 0 不在定义域内)'));
    else {
      const n = document.createElement('span');
      n.append(this._text('y = '), mathNode(d.yIntercept.latex, d.yIntercept.text));
      if (d.yIntercept.approx != null) n.appendChild(approxNode(d.yIntercept.approx));
      this._item(secY, n);
      if (d.yIntercept.approx != null) markers.push({ x: 0, y: d.yIntercept.approx, label: '截距' });
    }

    // 极值点
    const secE = this._section('极值点');
    if (d.extrema.error) this._item(secE, this._text('无法精确求解'));
    else if (d.extrema.length === 0) this._item(secE, this._text('区间内无极值点'));
    else {
      for (const p of d.extrema) {
        const n = document.createElement('span');
        n.append(this._text('('), mathNode(p.x.latex, p.x.text), this._text(', '),
          mathNode(p.y.latex, p.y.text), this._text(')'));
        if (p.x.approx != null && p.y.approx != null) {
          markers.push({ x: p.x.approx, y: p.y.approx, label: p.kind });
        }
        this._item(secE, n, p.kind);
      }
    }

    // 拐点
    const secI = this._section('拐点');
    if (d.inflections.error) this._item(secI, this._text('无法精确求解'));
    else if (d.inflections.length === 0) this._item(secI, this._text('区间内无拐点'));
    else {
      for (const p of d.inflections) {
        const n = document.createElement('span');
        n.append(this._text('('), mathNode(p.x.latex, p.x.text), this._text(', '),
          mathNode(p.y.latex, p.y.text), this._text(')'));
        if (p.x.approx != null && p.y.approx != null) {
          markers.push({ x: p.x.approx, y: p.y.approx, label: '拐点' });
        }
        this._item(secI, n);
      }
    }

    // 渐近线
    const secA = this._section('渐近线');
    let hasAsym = false;
    if (!d.verticalAsymptotes.error && d.verticalAsymptotes.length) {
      hasAsym = true;
      for (const v of d.verticalAsymptotes) {
        const n = document.createElement('span');
        n.append(this._text('x = '), mathNode(v.latex, v.text));
        this._item(secA, n, '垂直');
      }
    }
    for (const h of d.horizontalAsymptotes) {
      hasAsym = true;
      const n = document.createElement('span');
      n.append(this._text('y = '), mathNode(h.latex, h.text));
      this._item(secA, n, `水平 x→${h.dir === '+oo' ? '+∞' : '-∞'}`);
    }
    for (const o of d.obliqueAsymptotes) {
      hasAsym = true;
      const n = document.createElement('span');
      n.append(this._text(`y = ${o.slope.text}·x + (${o.intercept.text})`));
      this._item(secA, n, `斜 x→${o.dir === '+oo' ? '+∞' : '-∞'}`);
    }
    if (!hasAsym) this._item(secA, this._text('无'));

    // 奇偶性
    const secP = this._section('奇偶性');
    this._item(secP, this._text(d.parity || '无法判定'));

    // 反函数:y=f(x) 的反函数即参数曲线 (f(t), t)
    const secInv = this._section('反函数');
    {
      const n = this._text('以参数曲线 (f(t), t) 绘制');
      this._item(secInv, n, null, `${fn.expr.replace(/\bx\b/g, 't')}, t`);
    }

    // 线积分:以曲线本身为路径(x = t 参数化,x 区间默认取当前视图)
    if (ctx) {
      const secL = this._section('线积分(沿曲线 C)');
      const exprT = fn.expr.replace(/\{[^{}]+\}/g, '').trim().replace(/\bx\b/g, 't');
      const defA = String(ctx.xRange[0]);
      const defB = String(ctx.xRange[1]);
      this._lineIntegralUI(secL, {
        params: ctx.params,
        definitions: ctx.definitions,
        bounds: { defA, defB },
        makePath: (a, b) => ({
          kind: 'param', exprX: 't', exprY: exprT, tRange: [a || defA, b || defB],
        }),
      });
    }

    return markers;
  }

  _render3d(fn, d, ctx) {
    this.el.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'info-expr';
    head.textContent = `z = ${fn.expr}`;
    this.el.appendChild(head);

    const secD = this._section('偏导数');
    if (!d.partialX.error) {
      const n = document.createElement('span');
      n.append(this._text('∂z/∂x = '), mathNode(d.partialX.latex, d.partialX.text));
      this._item(secD, n, null, d.partialX.text);
    }
    if (!d.partialY.error) {
      const n = document.createElement('span');
      n.append(this._text('∂z/∂y = '), mathNode(d.partialY.latex, d.partialY.text));
      this._item(secD, n, null, d.partialY.text);
    }

    const secS = this._section('驻点');
    if (d.stationary.error) this._item(secS, this._text('无法精确求解'));
    else if (d.stationary.length === 0) this._item(secS, this._text('范围内无驻点'));
    else {
      for (const p of d.stationary) {
        const n = document.createElement('span');
        n.append(this._text('('), mathNode(p.x.latex, p.x.text), this._text(', '),
          mathNode(p.y.latex, p.y.text), this._text(', '), mathNode(p.z.latex, p.z.text),
          this._text(')'));
        this._item(secS, n, p.kind);
      }
    }

    // 投到 2D:梯度场 ∇f 加为向量场(复用上方偏导结果);f 本身加为 contour 等值线
    const inner = fn.expr.replace(/\{[^{}]+\}/g, '').trim();
    const canGrad = !d.partialX.error && !d.partialY.error;
    const canContour = /\bx\b/.test(inner) && /\by\b/.test(inner); // contour 需同时含 x 与 y
    if (canGrad || canContour) {
      const secG = this._section('梯度场与等值线(2D)');
      if (canGrad) {
        const grad = `(${d.partialX.text}, ${d.partialY.text})`;
        const btnG = document.createElement('button');
        btnG.className = 'btn small';
        btnG.textContent = '添加梯度场 ∇f';
        btnG.title = '加为 2D 向量场:' + grad;
        btnG.addEventListener('click', () => {
          if (this.onAddExpr) this.onAddExpr(grad.replace(/\*\*/g, '^'));
        });
        secG.appendChild(btnG);
      }
      if (canContour) {
        const cont = `contour(${inner})`;
        const btnC = document.createElement('button');
        btnC.className = 'btn small';
        btnC.textContent = '叠加等值线';
        btnC.title = '加为 2D 等值线:' + cont;
        btnC.addEventListener('click', () => {
          if (this.onAddExpr) this.onAddExpr(cont);
        });
        secG.appendChild(btnC);
      }
    }

    // 面积分:曲面 z=f(x,y) 上的标量场/通量积分,积分域默认取当前 3D 视窗
    if (ctx) {
      const secI = this._section('面积分(曲面 S 上)');
      this._surfaceIntegralUI(secI, ctx);
    }
    return null;
  }

  /** 渲染一组点结果({error} 或 {points, numeric}),把有近似坐标的点加入 markers */
  _renderPoints(sec, res, emptyText, markers, labelOf) {
    if (res.error) { this._item(sec, this._text('无法求解')); return; }
    const pts = res.points || [];
    if (!pts.length) { this._item(sec, this._text(emptyText)); return; }
    if (res.numeric) {
      const note = document.createElement('p');
      note.className = 'info-note';
      note.textContent = '无法精确求解,以下为数值近似解。';
      sec.appendChild(note);
    }
    for (const p of pts) {
      const n = document.createElement('span');
      n.append(this._text('('), mathNode(p.x.latex, p.x.text), this._text(', '),
        mathNode(p.y.latex, p.y.text), this._text(')'));
      if (p.t) n.append(this._text(`(t = ${p.t.text})`));
      if (p.theta) n.append(this._text(`(θ = ${p.theta.text}, r = ${p.r.text})`));
      this._item(sec, n, p.kind || null);
      const label = labelOf(p);
      if (label && p.x.approx != null && p.y.approx != null) {
        markers.push({ x: p.x.approx, y: p.y.approx, label });
      }
    }
  }

  /** 渲染一段公式行(label = 值),值带 error 时跳过 */
  _renderFormula(sec, label, v) {
    if (!v || v.error) return;
    const n = document.createElement('span');
    n.append(this._text(`${label} = `), mathNode(v.latex, v.text));
    this._item(sec, n);
  }

  /** 渲染弧长行(参数/极坐标分析共用) */
  _renderArcLength(d, formula) {
    if (!d.arcLength || d.arcLength.error) return;
    const sec = this._section(`${formula},[${d.arcLength.aText}, ${d.arcLength.bText}]`);
    const n = document.createElement('span');
    n.append(this._text('= '), mathNode(d.arcLength.value.latex, d.arcLength.value.text));
    if (d.arcLength.value.approx != null) n.appendChild(approxNode(d.arcLength.value.approx));
    this._item(sec, n, d.arcLength.numeric ? '数值' : '精确');
  }

  /** 渲染线/面积分结果:精确/数值标签 + 值(KaTeX + 近似),附代入后的被积函数与可选说明 */
  _renderIntegralResult(out, d, label) {
    out.textContent = '';
    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = d.exact ? '精确' : '数值';
    const n = document.createElement('span');
    n.append(this._text(`${label} = `), mathNode(d.value.latex, d.value.text));
    if (d.value.approx != null) n.appendChild(approxNode(d.value.approx));
    out.append(tag, n);
    if (d.integrand) {
      const p = document.createElement('p');
      p.className = 'info-note';
      p.append(this._text('代入后被积函数:'), mathNode(d.integrand.latex, d.integrand.text));
      out.appendChild(p);
    }
    if (d.note) {
      const p = document.createElement('p');
      p.className = 'info-note';
      p.textContent = d.note;
      out.appendChild(p);
    }
  }

  /** 线积分工具行:被积函数输入(标量场 f(x,y) 求 ∫C f ds;向量场 (P, Q) 求 ∫C P dx + Q dy,
   * 按顶层逗号自动识别)+ 「计算」按钮,结果就地渲染。路径为当前曲线本身。
   * opts: { params, definitions, makePath(a, b), bounds?: {defA, defB} };
   * bounds 存在时附 x 区间输入(显函数以 x=t 参数化),否则路径完全由 makePath() 给出。 */
  _lineIntegralUI(sec, opts) {
    const row = document.createElement('div');
    row.className = 'tool-row';
    const inp = document.createElement('input');
    inp.className = 'bound';
    inp.style.width = '0';
    inp.style.flex = '1';
    inp.style.minWidth = '0';
    inp.placeholder = 'f(x,y) 或 (P, Q)';
    inp.title = '标量场 f(x,y):∫C f ds;向量场 (P, Q):∫C P dx + Q dy(按顶层逗号自动识别)';
    row.appendChild(inp);
    let aIn = null;
    let bIn = null;
    if (opts.bounds) {
      aIn = document.createElement('input');
      aIn.className = 'bound';
      aIn.value = opts.bounds.defA;
      aIn.title = 'x 下限:数值、pi、sqrt(2) 等';
      bIn = document.createElement('input');
      bIn.className = 'bound';
      bIn.value = opts.bounds.defB;
      bIn.title = 'x 上限:数值、pi、sqrt(2) 等';
      row.append(this._text('x∈['), aIn, this._text(','), bIn, this._text(']'));
    }
    const btn = document.createElement('button');
    btn.className = 'btn small';
    btn.textContent = '计算';
    row.appendChild(btn);
    sec.appendChild(row);
    const out = document.createElement('div');
    out.className = 'info-item';
    sec.appendChild(out);
    const note = document.createElement('p');
    note.className = 'info-note';
    note.textContent = '路径为当前曲线本身;标量场输入 f(x,y),向量场输入 (P, Q)。';
    sec.appendChild(note);
    btn.addEventListener('click', async () => {
      const body = inp.value.trim();
      if (!body) {
        out.textContent = '请输入被积函数。';
        return;
      }
      const vec = this._vectorParts(body, 2);
      const payload = {
        action: 'line_integral',
        params: opts.params,
        definitions: opts.definitions,
        path: opts.makePath(aIn ? aIn.value.trim() : undefined, bIn ? bIn.value.trim() : undefined),
      };
      if (vec) Object.assign(payload, { kind: 'vector', exprP: vec[0], exprQ: vec[1] });
      else Object.assign(payload, { kind: 'scalar', exprF: body });
      const seq = ++this._reqSeq; // 防竞态:仅最新一次计算可写入结果
      out.textContent = '计算中…';
      let resp;
      try {
        resp = await window.cas.analyze(payload);
      } catch (e) {
        if (this._expired(seq)) return;
        out.textContent = '计算失败:' + e;
        return;
      }
      if (this._expired(seq)) return;
      if (!resp.ok) {
        out.textContent = '计算失败:' + (resp.error || '未知错误');
        return;
      }
      this._renderIntegralResult(out, resp.data, vec ? '∫C P dx + Q dy' : '∫C f ds');
    });
  }

  /** 面积分工具:模式选择(标量场 ∬ g dS / 通量 ∬ F·n dS)+ 被积函数 + 矩形域 + 计算。
   * ctx: { expr(曲面 z=f(x,y) 右端), params, definitions, xRange, yRange }(域默认取当前 3D 视窗)。 */
  _surfaceIntegralUI(sec, ctx) {
    const row1 = document.createElement('div');
    row1.className = 'tool-row';
    const mode = document.createElement('select');
    for (const [v, t] of [['scalar', '标量场 ∬ g dS'], ['flux', '通量 ∬ F·n dS']]) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = t;
      mode.appendChild(o);
    }
    const inp = document.createElement('input');
    inp.className = 'bound';
    inp.style.width = '0';
    inp.style.flex = '1';
    inp.style.minWidth = '0';
    const ph = () => {
      inp.placeholder = mode.value === 'flux' ? '(P, Q, R)' : 'g(x,y,z)';
      inp.title = mode.value === 'flux'
        ? '向量场 (P, Q, R):∬S F·n dS(取上侧朝向)'
        : '标量场 g(x,y,z):∬S g dS(可含 z,代入 z=f(x,y))';
    };
    ph();
    mode.addEventListener('change', ph);
    row1.append(mode, inp);
    sec.appendChild(row1);

    const row2 = document.createElement('div');
    row2.className = 'tool-row';
    const mk = (val, title) => {
      const i = document.createElement('input');
      i.className = 'bound';
      i.value = val;
      i.title = title;
      return i;
    };
    const x0 = mk(ctx.xRange[0], 'x 下限:数值、pi、sqrt(2) 等');
    const x1 = mk(ctx.xRange[1], 'x 上限');
    const y0 = mk(ctx.yRange[0], 'y 下限');
    const y1 = mk(ctx.yRange[1], 'y 上限');
    row2.append(this._text('x∈['), x0, this._text(','), x1, this._text(']'),
      this._text('y∈['), y0, this._text(','), y1, this._text(']'));
    const btn = document.createElement('button');
    btn.className = 'btn small';
    btn.textContent = '计算';
    row2.appendChild(btn);
    sec.appendChild(row2);

    const out = document.createElement('div');
    out.className = 'info-item';
    sec.appendChild(out);
    const note = document.createElement('p');
    note.className = 'info-note';
    note.textContent = '在曲面 S:z = f(x,y) 上积分;通量取上侧朝向 n dS = (−∂z/∂x, −∂z/∂y, 1) dA。';
    sec.appendChild(note);

    btn.addEventListener('click', async () => {
      const body = inp.value.trim();
      if (!body) {
        out.textContent = '请输入被积函数。';
        return;
      }
      const isFlux = mode.value === 'flux';
      const payload = {
        action: 'surface_integral',
        kind: mode.value,
        exprF: ctx.expr,
        xRange: [x0.value.trim(), x1.value.trim()],
        yRange: [y0.value.trim(), y1.value.trim()],
        params: ctx.params,
        definitions: ctx.definitions,
      };
      if (isFlux) {
        const vec = this._vectorParts(body, 3);
        if (!vec) {
          out.textContent = '通量需输入 (P, Q, R) 三个分量。';
          return;
        }
        Object.assign(payload, { exprP: vec[0], exprQ: vec[1], exprR: vec[2] });
      } else {
        payload.exprG = body;
      }
      const seq = ++this._reqSeq; // 防竞态:仅最新一次计算可写入结果
      out.textContent = '计算中…';
      let resp;
      try {
        resp = await window.cas.analyze(payload);
      } catch (e) {
        if (this._expired(seq)) return;
        out.textContent = '计算失败:' + e;
        return;
      }
      if (this._expired(seq)) return;
      if (!resp.ok) {
        out.textContent = '计算失败:' + (resp.error || '未知错误');
        return;
      }
      this._renderIntegralResult(out, resp.data, isFlux ? '∬S F·n dS' : '∬S g dS');
    });
  }

  /** 渲染隐式曲线分析(隐式求导、水平/竖直切点、奇点) */
  _renderImplicit(fn, d) {
    this.el.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'info-expr';
    head.textContent = `隐式曲线 F(x,y) = 0:${fn.expr}`;
    this.el.appendChild(head);
    const note = document.createElement('p');
    note.className = 'info-note';
    note.textContent = `切点与奇点在当前视窗 ${d.boxText} 内求解;导数为全局性质。`;
    this.el.appendChild(note);

    const markers = [];

    const secD = this._section('偏导数与隐式求导');
    this._renderFormula(secD, '∂F/∂x', d.partialX);
    this._renderFormula(secD, '∂F/∂y', d.partialY);
    this._renderFormula(secD, 'dy/dx = −Fₓ/F_y', d.dydx);
    this._renderFormula(secD, 'd²y/dx²', d.d2ydx2);

    this._renderPoints(this._section('水平切点(Fₓ = 0)'), d.horizontalTangents,
      '视窗内无水平切点', markers, () => '水平切点');
    this._renderPoints(this._section('竖直切点(F_y = 0)'), d.verticalTangents,
      '视窗内无竖直切点', markers, () => '竖直切点');
    this._renderPoints(this._section('奇点(Fₓ = F_y = 0)'), d.singular,
      '视窗内无奇点', markers, () => '奇点');

    return markers;
  }

  /** 渲染 2D 自治系统相图分析:平衡点(P = Q = 0)、Jacobian、特征值与稳定性分类;
   * 平衡点加入 markers(标签取分类短名,标记数 ≤12 时才显示标签,由 plot2d 截断)。
   * dc 为 div_curl 结果(可空):追加散度/旋度节(标量场可「＋」加为 contour 等值线);
   * vfCtx 提供 P、Q 与参数,供「指定点求值」再次调用 div_curl。 */
  _renderSystem(fn, d, dc, vfCtx) {
    this.el.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'info-expr';
    head.textContent = `自治系统 ẋ = P, ẏ = Q:${fn.expr}`;
    this.el.appendChild(head);
    const note = document.createElement('p');
    note.className = 'info-note';
    note.textContent = `平衡点在当前视窗 ${d.boxText} 内求解;分类基于该点线性化 Jacobian 的特征值。`;
    this.el.appendChild(note);

    const markers = [];

    const sec = this._section('平衡点与稳定性');
    if (d.numeric) {
      const p = document.createElement('p');
      p.className = 'info-note';
      p.textContent = '无法精确求解,以下含数值近似解。';
      sec.appendChild(p);
    }
    if (!d.equilibria || !d.equilibria.length) this._item(sec, this._text('视窗内无平衡点'));
    for (const eq of d.equilibria || []) {
      const n = document.createElement('span');
      n.append(this._text('('), mathNode(eq.x.latex, eq.x.text), this._text(', '),
        mathNode(eq.y.latex, eq.y.text), this._text(')'));
      this._item(sec, n, eq.classification);
      if (eq.x.approx != null && eq.y.approx != null) {
        markers.push({ x: eq.x.approx, y: eq.y.approx, label: eq.classification.split(/[(（]/)[0] });
      }
      if (eq.jacobian) {
        const j = eq.jacobian;
        const jn = document.createElement('span');
        jn.append(this._text('J = '), mathNode(
          `\\begin{pmatrix} ${j[0][0].latex} & ${j[0][1].latex} \\\\ ${j[1][0].latex} & ${j[1][1].latex} \\end{pmatrix}`,
          'J'));
        this._item(sec, jn);
      }
      if (eq.eigenvalues && eq.eigenvalues.length) {
        const en = document.createElement('span');
        en.append(this._text('λ = '));
        eq.eigenvalues.forEach((e, i) => {
          if (i) en.append(this._text(', '));
          en.appendChild(mathNode(e.latex, e.text));
          if (e.approx != null) en.appendChild(approxNode(e.approx));
        });
        this._item(sec, en, '特征值');
      }
    }

    // 散度与旋度(向量场的标量特征;「＋」以 contour(…) 等值线形式加为图像)
    if (dc) {
      const secDC = this._section('散度与旋度');
      // contour 需同时含 x 与 y(常数/单变量结果不提供「＋」)
      const plottable = (t) => /\bx\b/.test(t) && /\by\b/.test(t);
      {
        const n = document.createElement('span');
        n.append(this._text('div F = ∂P/∂x + ∂Q/∂y = '), mathNode(dc.div.latex, dc.div.text));
        this._item(secDC, n, '散度', plottable(dc.div.text) ? `contour(${dc.div.text})` : null);
      }
      {
        const n = document.createElement('span');
        n.append(this._text('curl F = ∂Q/∂x − ∂P/∂y = '), mathNode(dc.curl.latex, dc.curl.text));
        this._item(secDC, n, '旋度', plottable(dc.curl.text) ? `contour(${dc.curl.text})` : null);
      }
      const noteDC = document.createElement('p');
      noteDC.className = 'info-note';
      noteDC.textContent = '散度/旋度是标量场;「＋」按 contour(…) 等值线绘制(结果含 x 与 y 时可用)。';
      secDC.appendChild(noteDC);

      // 指定点处的散度/旋度值(坐标支持 pi、sqrt(2) 等精确形式)
      if (vfCtx) {
        const row = document.createElement('div');
        row.className = 'tool-row';
        row.appendChild(this._text('点 ('));
        const px = document.createElement('input');
        px.className = 'bound';
        px.value = '0';
        px.title = 'x₀:数值、pi、sqrt(2) 等';
        const py = document.createElement('input');
        py.className = 'bound';
        py.value = '0';
        py.title = 'y₀:数值、pi、sqrt(2) 等';
        const btnEval = document.createElement('button');
        btnEval.className = 'btn small';
        btnEval.textContent = '求值';
        btnEval.title = '计算该点处的散度与旋度值';
        row.append(px, this._text(', '), py, this._text(') '), btnEval);
        secDC.appendChild(row);
        const out = document.createElement('div');
        out.className = 'info-item';
        secDC.appendChild(out);
        btnEval.addEventListener('click', async () => {
          const seq = ++this._reqSeq; // 防竞态:仅最新一次求值可写入结果
          out.textContent = '计算中…';
          let r2;
          try {
            r2 = await window.cas.analyze({
              action: 'div_curl',
              exprP: vfCtx.exprP,
              exprQ: vfCtx.exprQ,
              params: vfCtx.params,
              definitions: vfCtx.definitions,
              point: [px.value.trim() || '0', py.value.trim() || '0'],
            });
          } catch (e) {
            if (this._expired(seq)) return;
            out.textContent = '计算失败:' + e;
            return;
          }
          if (this._expired(seq)) return;
          if (!r2.ok || !r2.data.atPoint) {
            out.textContent = '计算失败:' + (r2.error || '未知错误');
            return;
          }
          const at = r2.data.atPoint;
          out.textContent = '';
          const n = document.createElement('span');
          n.append(this._text('div = '), mathNode(at.div.latex, at.div.text));
          if (at.div.approx != null) n.appendChild(approxNode(at.div.approx));
          n.append(this._text(',curl = '), mathNode(at.curl.latex, at.curl.text));
          if (at.curl.approx != null) n.appendChild(approxNode(at.curl.approx));
          out.appendChild(n);
        });
      }
    }
    return markers;
  }

  /** 渲染等值线的梯度场分析:∇f = (∂f/∂x, ∂f/∂y),「＋」把梯度场加为 2D 向量场 */
  _renderGradField(fn, d) {
    this.el.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'info-expr';
    head.textContent = `等值线的梯度场:${fn.expr}`;
    this.el.appendChild(head);

    const sec = this._section('梯度 ∇f');
    {
      const n = document.createElement('span');
      n.append(this._text('∇f = ('), mathNode(d.gradX.latex, d.gradX.text), this._text(', '),
        mathNode(d.gradY.latex, d.gradY.text), this._text(')'));
      this._item(sec, n, null, `(${d.gradX.text}, ${d.gradY.text})`);
    }
    const note = document.createElement('p');
    note.className = 'info-note';
    note.textContent = '「＋」把梯度场加为 2D 向量场图像;梯度方向处处与等值线垂直(指向 f 增长最快方向)。';
    sec.appendChild(note);
    return null;
  }

  /** 渲染 3D 向量场分析:散度(标量场,4D 无法直接绘制,仅展示)与旋度(向量,「＋」加为 3D 向量场) */
  _renderVF3(fn, d) {
    this.el.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'info-expr';
    head.textContent = `向量场 F = (P, Q, R):${fn.expr}`;
    this.el.appendChild(head);

    const sec = this._section('散度与旋度');
    {
      const n = document.createElement('span');
      n.append(this._text('div F = ∇·F = '), mathNode(d.div.latex, d.div.text));
      this._item(sec, n, '散度');
    }
    {
      const c = d.curl;
      const n = document.createElement('span');
      n.append(this._text('curl F = ∇×F = ('), mathNode(c.x.latex, c.x.text), this._text(', '),
        mathNode(c.y.latex, c.y.text), this._text(', '), mathNode(c.z.latex, c.z.text),
        this._text(')'));
      this._item(sec, n, '旋度', `(${c.x.text}, ${c.y.text}, ${c.z.text})`);
    }
    const note = document.createElement('p');
    note.className = 'info-note';
    note.textContent = '「＋」把旋度场加为 3D 向量场图像。';
    sec.appendChild(note);
    return null;
  }

  /** 渲染迭代蛛网图分析:迭代序列(前 15 项,JS 端数值迭代)、导数、不动点与稳定性;
   * 不动点位于 y=x 上,加入 markers(坐标 (x*, x*),标签为稳定性) */
  _renderIter(fn, d) {
    this.el.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'info-expr';
    head.textContent = `迭代蛛网图 x_{n+1} = f(x_n):${fn.expr}`;
    this.el.appendChild(head);
    const note = document.createElement('p');
    note.className = 'info-note';
    note.textContent = `不动点在区间 ${d.domainText} 内求解;稳定性按乘子 |f'(x*)| 判定。`;
    this.el.appendChild(note);

    const markers = [];

    // 迭代序列(前 15 项,JS 端从初值数值迭代;NaN 或 |x|>1e8 视为发散并截断)
    const secSeq = this._section('迭代序列');
    {
      const [x0, nRaw] = fn.iterInit();
      const nTotal = Number.isFinite(nRaw) ? Math.min(1000, Math.round(nRaw)) : 0;
      const fmt = (num) => Number(num.toPrecision(6)).toString();
      if (!Number.isFinite(x0) || !(nTotal >= 1)) {
        this._item(secSeq, this._text('初值或迭代次数无效'));
      } else {
        const seq = [x0];
        let xv = x0;
        let diverged = false;
        while (seq.length < Math.min(nTotal + 1, 15)) {
          const nx = fn.eval(xv);
          if (!Number.isFinite(nx) || Math.abs(nx) > 1e8) { diverged = true; break; }
          seq.push(nx);
          xv = nx;
        }
        let text = seq.map((v, i) => `x${i} = ${fmt(v)}`).join(', ');
        if (diverged) text += '(发散,提前中止)';
        else if (nTotal + 1 > seq.length) text += ', …';
        this._item(secSeq, this._text(text));
      }
    }

    // 导数(「＋」可直接把 f′ 加为图像)
    const secD = this._section('导数');
    if (!d.derivative.error) {
      const n = document.createElement('span');
      n.append(this._text("f'(x) = "), mathNode(d.derivative.latex, d.derivative.text));
      this._item(secD, n, null, d.derivative.text);
    }

    // 不动点与稳定性
    const secF = this._section('不动点(f(x) = x)');
    if (d.numeric) {
      const p = document.createElement('p');
      p.className = 'info-note';
      p.textContent = '无法精确求解,以下含数值近似解。';
      secF.appendChild(p);
    }
    if (!d.fixedPoints || !d.fixedPoints.length) {
      this._item(secF, this._text('区间内无不动点'));
    }
    for (const fp of d.fixedPoints || []) {
      const n = document.createElement('span');
      n.append(this._text('x* = '), mathNode(fp.x.latex, fp.x.text));
      if (fp.x.approx != null) n.appendChild(approxNode(fp.x.approx));
      this._item(secF, n, fp.stability || null);
      if (fp.multiplier) {
        const mn = document.createElement('span');
        mn.append(this._text("f'(x*) = "), mathNode(fp.multiplier.latex, fp.multiplier.text));
        if (fp.multiplier.approx != null) mn.appendChild(approxNode(fp.multiplier.approx));
        this._item(secF, mn, '乘子');
      }
      if (fp.stability && fp.x.approx != null) {
        markers.push({ x: fp.x.approx, y: fp.x.approx, label: fp.stability.split(/[(（]/)[0] });
      }
    }
    return markers;
  }

  /** 渲染参数曲线分析(导数、驻点、竖直切点、弧长、线积分) */
  _renderParametric(fn, d, ctx) {
    this.el.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'info-expr';
    head.textContent = `参数曲线:${fn.expr}`;
    this.el.appendChild(head);
    const note = document.createElement('p');
    note.className = 'info-note';
    note.textContent = `驻点与切点在 t ∈ ${d.tRangeText} 内求解。`;
    this.el.appendChild(note);

    const markers = [];

    const secD = this._section('导数');
    this._renderFormula(secD, 'ẋ = dx/dt', d.dxdt);
    this._renderFormula(secD, 'ẏ = dy/dt', d.dydt);
    this._renderFormula(secD, 'dy/dx = ẏ/ẋ', d.dydx);
    this._renderFormula(secD, 'd²y/dx²', d.d2ydx2);

    this._renderPoints(this._section('驻点(ẏ = 0)'), d.stationary,
      '范围内无驻点', markers, () => '驻点');
    this._renderPoints(this._section('竖直切点(ẋ = 0,ẏ ≠ 0)'), d.verticalTangents,
      '范围内无竖直切点', markers, () => '竖直切点');

    this._renderArcLength(d, '弧长 L = ∫√(ẋ² + ẏ²) dt,t ∈ ');

    // 线积分:以曲线自身为路径(t 范围同上方分析)
    if (ctx) {
      const secL = this._section('线积分(沿曲线 C)');
      this._lineIntegralUI(secL, {
        params: ctx.params,
        definitions: ctx.definitions,
        makePath: () => ({ kind: 'param', exprX: ctx.exprX, exprY: ctx.exprY, tRange: ctx.tRange }),
      });
    }

    return markers;
  }

  /** 渲染极坐标曲线分析(dr/dθ、dy/dx、r 的极值点、弧长) */
  _renderPolar(fn, d) {
    this.el.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'info-expr';
    head.textContent = `极坐标曲线:${fn.expr}`;
    this.el.appendChild(head);
    const note = document.createElement('p');
    note.className = 'info-note';
    note.textContent = `r 的极值点在 θ ∈ ${d.thRangeText} 内求解。`;
    this.el.appendChild(note);

    const markers = [];

    const secD = this._section('导数');
    this._renderFormula(secD, 'dr/dθ', d.drdth);
    this._renderFormula(secD, 'dy/dx = (r′sinθ + rcosθ)/(r′cosθ − rsinθ)', d.dydx);

    this._renderPoints(this._section('r 的极值点(dr/dθ = 0)'), d.rExtrema,
      '范围内无极值点', markers, (p) => (p.kind === '未知' ? 'r 极值' : p.kind));

    this._renderArcLength(d, '弧长 L = ∫√(r² + r′²) dθ,θ ∈ ');

    return markers;
  }

  /** 渲染切线结果(精确符号;含法线;隐式结果可能为竖直切线并带残差提示) */
  renderTangent(fn, d) {
    this.el.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'info-expr';
    head.textContent = `切线:${fn.expr}`;
    this.el.appendChild(head);

    if (d.snapped) {
      const note = document.createElement('p');
      note.className = 'info-note';
      note.textContent = '已将近似点自动吸附到曲线上最近点。';
      this.el.appendChild(note);
    }

    if (d.residual != null && Math.abs(d.residual) > 1e-6) {
      const warn = document.createElement('p');
      warn.className = 'info-note';
      warn.textContent = `注意:F(x₀,y₀) ≈ ${Number(d.residual.toPrecision(4))} ≠ 0,该点可能不在曲线上。`;
      this.el.appendChild(warn);
    }

    const secP = this._section('切点');
    {
      const n = document.createElement('span');
      n.append(this._text('('), mathNode(d.point.x.latex, d.point.x.text), this._text(', '),
        mathNode(d.point.y.latex, d.point.y.text), this._text(')'));
      if (d.point.x.approx != null) n.appendChild(approxNode(d.point.x.approx));
      this._item(secP, n);
    }
    const secL = this._section('切线方程');
    if (d.slope) {
      const n = document.createElement('span');
      n.append(this._text('m = '), mathNode(d.slope.latex, d.slope.text));
      if (d.slope.approx != null) n.appendChild(approxNode(d.slope.approx));
      this._item(secL, n, '斜率');
    }
    {
      const n = document.createElement('span');
      if (d.vertical) n.append(this._text(''), mathNode(d.line.latex, d.line.text));
      else n.append(this._text('y = '), mathNode(d.line.latex, d.line.text));
      // 竖直切线加为隐式图像 x=x0;斜切线加为显函数
      const addExpr = d.vertical ? `x=${d.point.x.text}` : d.line.text;
      this._item(secL, n, d.vertical ? '竖直' : null, addExpr);
    }

    // 法线(仅显函数切线返回)
    if (d.normal && !d.normal.error) {
      const secN = this._section('法线方程');
      if (d.normal.vertical) {
        const n = document.createElement('span');
        n.append(this._text(''), mathNode(d.normal.line.latex, d.normal.line.text));
        this._item(secN, n, '竖直', `x=${d.point.x.text}`);
      } else {
        if (d.normal.slope) {
          const ns = document.createElement('span');
          ns.append(this._text('m = '), mathNode(d.normal.slope.latex, d.normal.slope.text));
          if (d.normal.slope.approx != null) ns.appendChild(approxNode(d.normal.slope.approx));
          this._item(secN, ns, '斜率');
        }
        const n = document.createElement('span');
        n.append(this._text('y = '), mathNode(d.normal.line.latex, d.normal.line.text));
        this._item(secN, n, null, d.normal.line.text);
      }
    }
  }

  /** 渲染切平面结果(3D 显式曲面;含切点、偏导、平面方程与法向量) */
  renderTangentPlane(fn, d) {
    this.el.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'info-expr';
    head.textContent = `切平面:z = ${fn.expr}`;
    this.el.appendChild(head);

    const secP = this._section('切点');
    {
      const n = document.createElement('span');
      n.append(this._text('('), mathNode(d.point.x.latex, d.point.x.text), this._text(', '),
        mathNode(d.point.y.latex, d.point.y.text), this._text(', '),
        mathNode(d.point.z.latex, d.point.z.text), this._text(')'));
      if (d.point.z.approx != null) n.appendChild(approxNode(d.point.z.approx));
      this._item(secP, n);
    }

    const secD = this._section('偏导数(切点处)');
    this._renderFormula(secD, '∂z/∂x', d.partialX);
    this._renderFormula(secD, '∂z/∂y', d.partialY);

    const secL = this._section('切平面方程');
    {
      const n = document.createElement('span');
      n.append(this._text('z = '), mathNode(d.plane.latex, d.plane.text));
      // 平面方程只含 x、y,「＋」可直接加为 3D 显式曲面
      this._item(secL, n, null, d.planeText);
    }

    const secN = this._section('法向量');
    {
      const n = document.createElement('span');
      n.append(this._text('n = ('), mathNode(d.normal.x.latex, d.normal.x.text), this._text(', '),
        mathNode(d.normal.y.latex, d.normal.y.text), this._text(', '),
        mathNode(d.normal.z.latex, d.normal.z.text), this._text(')'));
      this._item(secN, n);
    }

    const note = document.createElement('p');
    note.className = 'info-note';
    note.textContent = '3D 视图中已叠加切平面(半透明小块)、法向量箭头与切点。';
    this.el.appendChild(note);
  }

  /** 渲染隐式曲面切平面结果(切点、梯度、切平面方程、单位法向量;Fz≠0 时附显式形式,可「＋」加为图像) */
  renderTangentPlaneImplicit(fn, d) {
    this.el.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'info-expr';
    head.textContent = `切平面:${fn.expr}`;
    this.el.appendChild(head);

    const secP = this._section('切点');
    {
      const n = document.createElement('span');
      n.append(this._text('('), mathNode(d.point.x.latex, d.point.x.text), this._text(', '),
        mathNode(d.point.y.latex, d.point.y.text), this._text(', '),
        mathNode(d.point.z.latex, d.point.z.text), this._text(')'));
      if (d.point.z.approx != null) n.appendChild(approxNode(d.point.z.approx));
      this._item(secP, n, d.snapped ? '已自动吸附到曲面上最近点' : null);
    }

    const secG = this._section('梯度(切点处)');
    {
      const n = document.createElement('span');
      n.append(this._text('∇F = ('), mathNode(d.gradient.x.latex, d.gradient.x.text), this._text(', '),
        mathNode(d.gradient.y.latex, d.gradient.y.text), this._text(', '),
        mathNode(d.gradient.z.latex, d.gradient.z.text), this._text(')'));
      this._item(secG, n);
    }

    const secL = this._section('切平面方程');
    {
      const n = document.createElement('span');
      n.append(mathNode(d.plane.latex, d.plane.text), this._text(' = 0'));
      this._item(secL, n);
    }
    if (d.explicitZ) {
      const n = document.createElement('span');
      n.append(this._text('z = '), mathNode(d.explicitZ.latex, d.explicitZ.text));
      // 显式形式只含 x、y,「＋」可直接加为 3D 显式曲面
      this._item(secL, n, '显式形式', d.explicitZ.text);
    }

    const secN = this._section('单位法向量');
    {
      const n = document.createElement('span');
      n.append(this._text('n = ('), mathNode(d.normal.x.latex, d.normal.x.text), this._text(', '),
        mathNode(d.normal.y.latex, d.normal.y.text), this._text(', '),
        mathNode(d.normal.z.latex, d.normal.z.text), this._text(')'));
      if (d.normal.x.approx != null) n.appendChild(approxNode(d.normal.x.approx));
      this._item(secN, n);
    }

    const note = document.createElement('p');
    note.className = 'info-note';
    note.textContent = '3D 视图中已叠加切平面(半透明小块)、法向量箭头与切点。';
    this.el.appendChild(note);
  }

  /** 渲染两曲线间面积(精确或数值) */
  renderAreaBetween(f1, f2, d) {
    this.el.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'info-expr';
    head.textContent = `面积:${f1.expr} 与 ${f2.expr} 之间`;
    this.el.appendChild(head);
    const sec = this._section(`区间 [${d.aText}, ${d.bText}]`);
    if (d.area) {
      const n = document.createElement('span');
      n.append(this._text('S = ∫|f−g| = '), mathNode(d.area.latex, d.area.text));
      if (d.area.approx != null) n.appendChild(approxNode(d.area.approx));
      this._item(sec, n, d.areaNumeric ? '数值' : '精确');
    }
    if (d.signed) {
      const n = document.createElement('span');
      n.append(this._text('∫(f−g) = '), mathNode(d.signed.latex, d.signed.text));
      if (d.signed.approx != null) n.appendChild(approxNode(d.signed.approx));
      this._item(sec, n, d.signedNumeric ? '数值' : '有符号');
    }
  }

  /** 渲染弧长/旋转体体积结果(kind 为 '弧长' 或 '体积') */
  renderMeasure(fn, d, kind, formula) {
    this.el.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'info-expr';
    head.textContent = `${kind}:f(x) = ${fn.expr}`;
    this.el.appendChild(head);
    const sec = this._section(`${formula},x ∈ [${d.aText}, ${d.bText}]`);
    const n = document.createElement('span');
    n.append(this._text('= '), mathNode(d.value.latex, d.value.text));
    if (d.value.approx != null) n.appendChild(approxNode(d.value.approx));
    this._item(sec, n, d.numeric ? '数值' : '精确');
  }

  /** 渲染泰勒多项式(附「＋」加为图像) */
  renderTaylor(fn, d) {
    this.el.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'info-expr';
    head.textContent = `泰勒展开:f(x) = ${fn.expr}`;
    this.el.appendChild(head);
    const sec = this._section(`x₀ = ${d.x0Text} 处的 ${d.nText} 阶泰勒多项式`);
    const n = document.createElement('span');
    n.append(this._text('P(x) = '), mathNode(d.poly.latex, d.poly.text));
    this._item(sec, n, null, d.polyText);
    const note = document.createElement('p');
    note.className = 'info-note';
    note.textContent = '虚线为泰勒多项式图像;点「＋」可将其加入函数列表。';
    sec.appendChild(note);
  }

  /** 渲染黎曼和结果 */
  renderRiemann(fn, d) {
    this.el.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'info-expr';
    head.textContent = `黎曼和:f(x) = ${fn.expr}`;
    this.el.appendChild(head);
    const sec = this._section(`${d.methodText},n = ${d.nText},x ∈ [${d.aText}, ${d.bText}]`);
    const n = document.createElement('span');
    n.append(this._text('S = '), mathNode(d.value.latex, d.value.text));
    if (d.value.approx != null) n.appendChild(approxNode(d.value.approx));
    this._item(sec, n, d.numeric ? '数值' : '精确');
    const note = document.createElement('p');
    note.className = 'info-note';
    note.textContent = '增大 n 观察和式收敛;可用「积分」工具求精确极限值对照。';
    sec.appendChild(note);
  }

  /** 渲染最小二乘回归结果(精确系数) */
  renderRegression(degree, nPts, d) {
    this.el.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'info-expr';
    head.textContent = `${degree === 1 ? '线性' : '二次'}回归(${nPts} 个点)`;
    this.el.appendChild(head);
    const sec = this._section('拟合方程');
    {
      const n = document.createElement('span');
      n.append(this._text('y = '), mathNode(d.poly.latex, d.poly.text));
      this._item(sec, n, '最小二乘', d.polyText);
    }
    if (d.r2 != null) {
      const n = document.createElement('span');
      n.textContent = `R² = ${d.r2}`;
      this._item(sec, n, d.r2 > 0.99 ? '拟合优' : null);
    }
    const note = document.createElement('p');
    note.className = 'info-note';
    note.textContent = '系数为精确分数;虚线为拟合曲线,点「＋」可加入函数列表。';
    sec.appendChild(note);
  }

  /** 渲染非线性拟合(LM)结果;fittedText 为代入拟合值后的模型(供「＋」加为图像) */
  renderNLFit(model, nPts, res, fittedText) {
    this.el.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'info-expr';
    head.textContent = `非线性拟合(${nPts} 个点)`;
    this.el.appendChild(head);
    const sec = this._section('拟合结果');
    {
      const n = document.createElement('span');
      n.textContent = `y = ${model}`;
      this._item(sec, n, 'Levenberg-Marquardt', fittedText);
    }
    const fmt = (v) => String(Number(v.toPrecision(6)));
    for (const [name, value] of Object.entries(res.params)) {
      const n = document.createElement('span');
      const se = res.paramStdErr && Number.isFinite(res.paramStdErr[name])
        ? ` ± ${fmt(res.paramStdErr[name])}` : '';
      n.textContent = `${name} = ${fmt(value)}${se}`;
      this._item(sec, n);
    }
    if (Number.isFinite(res.r2)) {
      const n = document.createElement('span');
      n.textContent = `R² = ${fmt(res.r2)}`;
      this._item(sec, n, res.r2 > 0.99 ? '拟合优' : null);
    }
    {
      const n = document.createElement('span');
      n.textContent = `RMSE = ${fmt(res.rmse)}`;
      this._item(sec, n);
    }
    {
      const n = document.createElement('span');
      n.textContent = res.converged
        ? `已收敛(${res.iterations} 次迭代)`
        : `未完全收敛(${res.iterations} 次迭代),参数可能不可靠`;
      this._item(sec, n, res.converged ? null : '注意');
    }
    const note = document.createElement('p');
    note.className = 'info-note';
    note.textContent = '参数为数值解(LM,初值 1 并自动重试);虚线为拟合曲线,点「＋」可将代入参数后的模型加入函数列表。';
    sec.appendChild(note);
  }

  /** 渲染定积分结果(精确符号) */
  renderIntegral(fn, d) {
    this.el.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'info-expr';
    head.textContent = `积分:f(x) = ${fn.expr}`;
    this.el.appendChild(head);
    const sec = this._section(`∫[${d.aText}, ${d.bText}] f(x) dx`);
    const n = document.createElement('span');
    n.append(this._text('= '), mathNode(d.value.latex, d.value.text));
    if (d.value.approx != null) n.appendChild(approxNode(d.value.approx));
    this._item(sec, n);
  }

  /** 渲染分布工具的数值结果(区间概率/分位数;纯 JS 数值,无符号精确值) */
  renderDistResult(title, latex) {
    this.el.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'info-expr';
    head.textContent = title;
    this.el.appendChild(head);
    const sec = this._section('结果');
    this._item(sec, mathNode(latex, latex));
  }

  /** 渲染交点结果;numeric 为 true 时表示符号求解失败、结果为数值近似 */
  renderIntersections(f1, f2, d) {
    this.el.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'info-expr';
    head.textContent = `交点:${f1.expr} ∩ ${f2.expr}`;
    this.el.appendChild(head);
    const sec = this._section('交点');
    if (d.numeric) {
      const note = document.createElement('p');
      note.className = 'info-note';
      note.textContent = '无法精确求解,以下为数值近似解。';
      sec.appendChild(note);
    }
    if (!d.points.length) this._item(sec, this._text('当前视图范围内无交点'));
    for (const p of d.points) {
      const n = document.createElement('span');
      n.append(this._text('('), mathNode(p.x.latex, p.x.text), this._text(', '),
        mathNode(p.y.latex, p.y.text), this._text(')'));
      if (!d.numeric && p.x.approx != null) n.appendChild(approxNode(p.x.approx));
      this._item(sec, n);
    }
  }
}
