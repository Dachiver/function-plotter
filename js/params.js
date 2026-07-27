// 可变参数管理:滑块 + 数值框,表达式通过作用域引用当前值

const RESERVED = new Set([
  'x', 'y', 'z', 't', 'u', 'v', 'e', 'E', 'pi', 'PI', 'i', 'pw',
  'sin', 'cos', 'tan', 'log', 'ln', 'exp', 'abs', 'sqrt',
  'min', 'max', 'mod', 'floor', 'ceil', 'round',
]);

export class ParamManager {
  /**
   * @param {HTMLElement} listEl 参数列表容器
   * @param {HTMLElement} errorEl 错误提示元素
   * @param {() => void} onChange 参数变化回调(重绘等)
   */
  constructor(listEl, errorEl, onChange) {
    this.listEl = listEl;
    this.errorEl = errorEl;
    this.onChange = onChange;
    this.params = new Map(); // name -> { min, max, value }
    this.scope = {};         // name -> 当前数值(被求值闭包按引用共享)
    this._inputRefs = new Map(); // name -> { range, num, play }
    this._anim = null;       // 正在动画播放的参数名(同时只播一个)
    this._animDir = 1;
    this._raf = null;
  }

  /** 动画播放/暂停:在 [min, max] 间往返扫动(约 5 秒单程) */
  togglePlay(name) {
    if (this._anim === name) {
      this._stopAnim();
      return;
    }
    this._stopAnim();
    if (!this.params.has(name)) return;
    this._anim = name;
    this._animDir = 1;
    const refs = this._inputRefs.get(name);
    if (refs) refs.play.textContent = '⏸';
    const tick = () => {
      if (this._anim !== name) return;
      const p = this.params.get(name);
      if (!p) { this._stopAnim(); return; }
      const span = p.max - p.min;
      let v = p.value + (this._animDir * span) / 300;
      if (v >= p.max) { v = p.max; this._animDir = -1; }
      else if (v <= p.min) { v = p.min; this._animDir = 1; }
      p.value = v;
      this.scope[name] = v;
      const r = this._inputRefs.get(name);
      if (r) {
        r.range.value = v;
        r.num.value = Number(v.toPrecision(10));
      }
      this.onChange();
      this._raf = requestAnimationFrame(tick);
    };
    this._raf = requestAnimationFrame(tick);
  }

  _stopAnim() {
    if (!this._anim) return;
    cancelAnimationFrame(this._raf);
    const refs = this._inputRefs.get(this._anim);
    if (refs) refs.play.textContent = '▶';
    this._anim = null;
    this._raf = null;
  }

  getNames() {
    return [...this.params.keys()];
  }

  /** 读取参数记录 { min, max, value }(录制/导出用,引用共享) */
  get(name) {
    return this.params.get(name);
  }

  /** 当前正在动画播放的参数名(无则 null) */
  getAnimating() {
    return this._anim;
  }

  /** 仅写入数值:不重建 DOM、不触发回调(逐帧录制/导出时由调用方负责重绘) */
  setValueSilent(name, v) {
    const p = this.params.get(name);
    if (!p || !Number.isFinite(v)) return;
    p.value = Math.min(Math.max(v, p.min), p.max);
    this.scope[name] = p.value;
  }

  /** 设置数值并刷新界面(_setValue 的公开入口) */
  setValue(name, v) {
    this._setValue(name, v);
  }

  /** 返回错误消息;成功返回 null */
  add(name, min, max, value) {
    name = (name || '').trim();
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) return '参数名须以字母开头,只含字母数字下划线';
    if (RESERVED.has(name)) return `"${name}" 是保留名,请换一个`;
    if (this.params.has(name)) return `参数 "${name}" 已存在`;
    if (!(min < max)) return '最小值必须小于最大值';
    if (!Number.isFinite(value)) return '初值不是有效数字';
    value = Math.min(Math.max(value, min), max);
    if (this.onStructuralChange) this.onStructuralChange(); // 撤销快照(校验通过后、修改前)
    this.params.set(name, { min, max, value });
    this.scope[name] = value;
    this._render();
    this.onChange();
    return null;
  }

  remove(name) {
    if (this._anim === name) this._stopAnim();
    if (this.onStructuralChange) this.onStructuralChange();
    this.params.delete(name);
    delete this.scope[name];
    this._render();
    this.onChange();
  }

  /** 清空全部参数(加载状态时用) */
  clear() {
    this._stopAnim();
    for (const name of this.params.keys()) delete this.scope[name];
    this.params.clear();
    this._render();
    this.onChange();
  }

  _setValue(name, v) {
    const p = this.params.get(name);
    if (!p || !Number.isFinite(v)) return;
    p.value = Math.min(Math.max(v, p.min), p.max);
    this.scope[name] = p.value;
    // 不重建 DOM(否则拖动滑杆时 input 被移除导致指针捕获失效),仅就地更新该行数值
    const refs = this._inputRefs.get(name);
    if (refs) {
      refs.range.value = p.value;
      refs.num.value = Number(p.value.toPrecision(10));
    }
    this.onChange();
  }

  showError(msg) {
    this.errorEl.textContent = msg || '';
  }

  _render() {
    this.listEl.innerHTML = '';
    this._inputRefs.clear();
    for (const [name, p] of this.params) {
      const row = document.createElement('div');
      row.className = 'param-item';
      const head = document.createElement('div');
      head.className = 'param-head';

      const label = document.createElement('span');
      label.className = 'param-name';
      label.textContent = name;

      const range = document.createElement('input');
      range.type = 'range';
      range.min = p.min;
      range.max = p.max;
      range.step = (p.max - p.min) / 200 || 0.01;
      range.value = p.value;

      const num = document.createElement('input');
      num.type = 'number';
      num.step = 'any';
      num.value = Number(p.value.toPrecision(10));

      range.addEventListener('input', () => this._setValue(name, parseFloat(range.value)));
      num.addEventListener('change', () => this._setValue(name, parseFloat(num.value)));

      const play = document.createElement('button');
      play.className = 'btn small param-play';
      play.textContent = this._anim === name ? '⏸' : '▶';
      play.title = '动画播放/暂停(在最小值与最大值间往返)';
      play.addEventListener('click', () => this.togglePlay(name));

      const del = document.createElement('button');
      del.className = 'btn small param-del';
      del.textContent = '删除';
      del.addEventListener('click', () => this.remove(name));

      this._inputRefs.set(name, { range, num, play });
      head.append(label, range, num, play, del);
      row.appendChild(head);
      this.listEl.appendChild(row);
    }
  }
}
