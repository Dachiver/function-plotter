// 3D 视图:显式曲面 z=f(x,y)、隐式曲面 F(x,y,z)=0(MarchingCubes)、参数曲线/曲面
// 两阶段渲染:参数拖动等交互中出草稿分辨率,停止 250ms 后自动重绘精细分辨率
// 隐式曲面的标量场采样在 Web Worker(js/sampleworker.js)中进行,避免主线程卡顿;
// Worker 不可用/超时,或录制、帧导出要求确定性时,回退到主线程同步采样。
import * as THREE from 'three';
// 内置副本(three/addons 的 examples/jsm 目录打包时会被 electron-builder 裁掉,见 js/vendor/)
import { OrbitControls } from './vendor/OrbitControls.js';
import { MarchingCubes } from './vendor/MarchingCubes.js';
import { marchingSquares } from './marching.js';

// 数学坐标 (x, y, z) → three.js 世界坐标(保持右手系):world = (x, z, -y)
function toWorld(mx, my, mz) {
  return [mx, mz, -my];
}

// 递归释放对象树的 GPU 资源:geometry、material(含数组)及其贴图。
// 调用时机:对象从场景移除之后。曲面网格与线框共享同一 geometry,重复 dispose 无害
// (three 的 dispose 幂等);本项目所有材质均为每次构建时新建、无跨对象共享,可安全整体释放。
function disposeObject(root) {
  root.traverse((obj) => {
    if (obj.geometry) obj.geometry.dispose();
    const mats = Array.isArray(obj.material) ? obj.material : (obj.material ? [obj.material] : []);
    for (const m of mats) {
      for (const key of Object.keys(m)) {
        const v = m[key];
        if (v && v.isTexture) v.dispose();
      }
      m.dispose();
    }
  });
}

const DEFAULT_RANGES = { xMin: -10, xMax: 10, yMin: -10, yMax: 10, zMin: -10, zMax: 10 };
const EXPLICIT_GRID = 160;   // 显式曲面网格 N×N
const MC_RES_FINE = 80;      // 隐式曲面 MarchingCubes 精细分辨率
const MC_RES_DRAFT = 40;     // 隐式曲面草稿分辨率
const CURVE_SAMPLES = 1200;  // 参数曲线采样点数

export class Plot3D {
  constructor(container) {
    this.container = container;
    this.ranges = { ...DEFAULT_RANGES };
    this.functions = []; // [{ eval, type, color, visible, paramRanges? }]
    this.mcResFine = MC_RES_FINE;   // 精细档隐式曲面栅格
    this.explicitN = EXPLICIT_GRID; // 显式/参数曲面网格
    this.planes = [];               // 截面平面 [{axis:'x'|'y'|'z', value}]
    this.showContours = false;      // 显式曲面等高线投影(z=zMin 平面)
    this.tangentPlane = null;       // 切平面叠加:显式 {x0, y0, z0, fx, fy, color} 或一般平面 {point:{x,y,z}, normal:{x,y,z}, color}
    this.surfaceOpacity = 1;        // 曲面不透明度(0.2–1,仅曲面材质)
    this.doubleSide = true;         // 双面渲染(关闭后仅曲面正面)
    this._fineTimer = null;
    this.fieldScope = null;         // { params, defs } renderer 注入,供 Worker 重建求值作用域
    this.defsVersion = 0;           // 命名函数定义版本(renderer 在定义变化时递增,用于缓存键)
    this._rebuildGen = 0;           // 重建代际:异步场回包时校验,过期丢弃
    this._sampler = null;           // 标量场采样 Worker(惰性创建)
    this._samplerBroken = false;    // Worker 连续失败 → 永久回退同步采样
    this._samplerFails = 0;         // 采样线程连续失败次数(单次失败下次重建重试,≥2 才降级)
    this._samplerBusy = false;      // 当前有在途请求
    this._samplerQueue = [];        // 待发送请求(同一函数只保留最新)
    this._samplerTimer = null;      // 在途请求超时计时
    this._fieldSeq = 1;             // 请求 id 自增
    this._fieldMeta = new Map();    // 请求 id → { gen, fnId, color, res }
    this._fnLatestReq = new Map();  // fnId → 最新请求 id(同函数旧回包丢弃)
    this._explicitCache = new Map(); // fnId → { key, zs } 显式曲面 z 栅格缓存

    // alpha: true 使画布带透明通道,配合 setClearAlpha(0) 可导出透明背景 PNG
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: true });
    this.renderer.setPixelRatio(window.devicePixelRatio || 1);
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.theme = 'dark';
    this.scene.background = new THREE.Color(0x14141f);

    this.camera = new THREE.PerspectiveCamera(45, 1, 0.1, 5000);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.resetCamera();

    this.scene.add(new THREE.AmbientLight(0xffffff, 0.55));
    const dir1 = new THREE.DirectionalLight(0xffffff, 1.1);
    dir1.position.set(30, 40, 20);
    this.scene.add(dir1);
    const dir2 = new THREE.DirectionalLight(0x8899ff, 0.4);
    dir2.position.set(-25, -15, -20);
    this.scene.add(dir2);

    this.surfaceGroup = new THREE.Group();
    this.scene.add(this.surfaceGroup);
    this.helperGroup = new THREE.Group();
    this.scene.add(this.helperGroup);
    this._rebuildHelpers();

    new ResizeObserver(() => this._resize()).observe(container);
    this._resize();

    const glCanvas = this.renderer.domElement;
    const loop = () => {
      requestAnimationFrame(loop);
      // 画布不可见(如用户在 2D 页签,3D 容器 display:none → offsetParent 为 null)时
      // 跳过更新与渲染,保持 rAF 链不断,重新可见后自动恢复
      if (!glCanvas.offsetParent) return;
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    };
    loop();
  }

  resetCamera() {
    this.camera.position.set(16, 14, 16);
    this.controls.target.set(0, 0, 0);
    this.controls.update();
  }

  resetView() {
    this.ranges = { ...DEFAULT_RANGES };
    this.resetCamera();
    this.rebuild('fine');
  }

  // 范围字段白名单校验:存档可能带脏数据(如 xMin:"abc"),逐项 Number.isFinite 校验,
  // 非法字段保留当前值;一个有效字段都没有时整体忽略。绝不抛异常(renderer.restoreState 依赖)
  setRanges(r) {
    let applied = 0;
    if (r && typeof r === 'object') {
      for (const k of ['xMin', 'xMax', 'yMin', 'yMax', 'zMin', 'zMax']) {
        if (!(k in r)) continue;
        if (Number.isFinite(r[k])) { this.ranges[k] = r[k]; applied++; }
        else console.warn(`[plot3d] setRanges: 忽略非法字段 ${k}=`, r[k]);
      }
    }
    if (!applied) {
      console.warn('[plot3d] setRanges: 无有效范围字段,本次调用已忽略', r);
      return;
    }
    this.rebuild('fine');
  }

  setFunctions(fns) {
    this.functions = fns;
    // 清理已删除函数的缓存
    const ids = new Set(fns.map((f) => f.id));
    for (const id of this._explicitCache.keys()) {
      if (!ids.has(id)) this._explicitCache.delete(id);
    }
    this.rebuild('fine');
  }

  // 设置精细档分辨率:mcRes 隐式曲面栅格,explicitN 显式/参数曲面网格
  setPrecision({ mcRes, explicitN }) {
    this.mcResFine = mcRes;
    this.explicitN = explicitN;
    this.rebuild('fine');
  }

  // 截面平面列表(不触发重建;由调用方安排 redraw/rebuild)
  setPlanes(planes) {
    this.planes = planes || [];
  }

  // 切平面叠加(null 清除)
  setTangentPlane(spec) {
    this.tangentPlane = spec;
    this.rebuild('fine');
  }

  // 曲面不透明度(0.2–1;只更新已有曲面材质,不重建)
  setSurfaceOpacity(v) {
    this.surfaceOpacity = Math.min(1, Math.max(0.2, v));
    this._applySurfaceMaterial();
  }

  // 双面渲染开关(只更新已有曲面材质,不重建)
  setDoubleSide(on) {
    this.doubleSide = !!on;
    this._applySurfaceMaterial();
  }

  // 同步曲面材质(userData.isSurface 标记;线框/等高线/叠加层不受影响)
  _applySurfaceMaterial() {
    const side = this.doubleSide ? THREE.DoubleSide : THREE.FrontSide;
    this.surfaceGroup.traverse((obj) => {
      if (!obj.userData.isSurface) return;
      obj.material.opacity = this.surfaceOpacity;
      if (obj.material.side !== side) {
        obj.material.side = side;
        obj.material.needsUpdate = true;
      }
    });
  }

  // 交互中:先草稿,停止 250ms 后精细
  renderDraftThenFine() {
    this.rebuild('draft');
    clearTimeout(this._fineTimer);
    this._fineTimer = setTimeout(() => this.rebuild('fine'), 250);
  }

  // 渲染当前场景并返回 PNG dataURL(transparent 含义同 exportPNG;供下载与 HTML 导出复用)
  snapshotPNG(transparent = false) {
    const prevBg = this.scene.background;
    const prevAlpha = this.renderer.getClearAlpha();
    if (transparent) {
      this.scene.background = null;
      this.renderer.setClearAlpha(0);
    }
    this.renderer.render(this.scene, this.camera);
    const url = this.renderer.domElement.toDataURL('image/png');
    if (transparent) {
      this.scene.background = prevBg;
      this.renderer.setClearAlpha(prevAlpha);
    }
    return url;
  }

  // transparent: 透明背景(临时去掉场景底色、清屏 alpha=0,导出后恢复)
  exportPNG(filename = '3D函数图像.png', transparent = false) {
    const a = document.createElement('a');
    a.download = filename;
    a.href = this.snapshotPNG(transparent);
    a.click();
  }

  _resize() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  // 坐标轴与底面网格
  // 主题切换:背景与网格颜色
  setTheme(theme) {
    this.theme = theme;
    this.scene.background = new THREE.Color(theme === 'light' ? 0xffffff : 0x14141f);
    this._rebuildHelpers();
    this.renderDraftThenFine();
  }

  _rebuildHelpers() {
    for (const child of [...this.helperGroup.children]) {
      this.helperGroup.remove(child);
      disposeObject(child);
    }
    const r = this.ranges;
    const mkAxis = (from, to, color) => {
      const geo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(...toWorld(...from)),
        new THREE.Vector3(...toWorld(...to)),
      ]);
      return new THREE.Line(geo, new THREE.LineBasicMaterial({ color }));
    };
    this.helperGroup.add(mkAxis([r.xMin, 0, 0], [r.xMax, 0, 0], 0xef5350)); // x 红
    this.helperGroup.add(mkAxis([0, r.yMin, 0], [0, r.yMax, 0], 0x9ccc65)); // y 绿
    this.helperGroup.add(mkAxis([0, 0, r.zMin], [0, 0, r.zMax], 0x4fc3f7)); // z 蓝

    // 底面(z=0)网格
    const light = this.theme === 'light';
    const grid = new THREE.GridHelper(1, 20, light ? 0xa8adc0 : 0x4a4a66, light ? 0xdde0ea : 0x2a2a3d);
    const spanX = r.xMax - r.xMin;
    const spanY = r.yMax - r.yMin;
    grid.scale.set(spanX, 1, spanY);
    const [cx, , cy] = [(r.xMin + r.xMax) / 2, 0, (r.yMin + r.yMax) / 2];
    grid.position.set(...toWorld(cx, cy, 0));
    this.helperGroup.add(grid);
  }

  // syncFields: true 时隐式场在主线程同步采样(录制/帧导出要求确定性)
  rebuild(quality = 'fine', syncFields = false) {
    this._rebuildGen++;
    this._rebuildHelpers();
    // 异步采样期间保留旧的隐式曲面,等新场回包后替换(避免闪烁);
    // 其余对象立即移除(与原 surfaceGroup.clear() 一致)
    const keepAsync = new Set();
    if (!syncFields) {
      for (const fn of this.functions) {
        if (fn.visible && fn.type === 'implicit3d' && fn.implicit3d && this._canUseSampler()) {
          keepAsync.add(fn.id);
        }
      }
    }
    for (const child of [...this.surfaceGroup.children]) {
      if (child.userData.asyncField && keepAsync.has(child.userData.fnId)) continue;
      this.surfaceGroup.remove(child);
      disposeObject(child);
    }
    const mcRes = quality === 'draft' ? MC_RES_DRAFT : this.mcResFine;
    for (const fn of this.functions) {
      if (!fn.visible) continue;
      if (fn.type === 'explicit3d') {
        this._buildExplicit(fn);
        if (quality === 'fine' && this.showContours) this._buildContours(fn);
      } else if (fn.type === 'implicit3d') this._buildImplicit(fn, mcRes, syncFields);
      else if (fn.type === 'parametric3d') this._buildParametricCurve(fn);
      else if (fn.type === 'parametricSurface') this._buildParametricSurface(fn);
      else if (fn.type === 'point3d') this._buildPoint(fn);
      else if (fn.type === 'vectorfield3d') this._buildVectorField(fn, quality);
    }
    // 截面平面与切平面只在精细档重建(采样成本高)
    if (quality === 'fine') {
      this._buildPlanes();
      this._buildTangentPlane();
    }
  }

  // 通用曲面网格:sampler(i, j) → [mx, my, mz](分量非有限则该点无效)
  _buildSurfaceGrid(N, sampler) {
    const pts = new Float64Array(N * N * 3);
    const valid = new Uint8Array(N * N);
    let zLo = Infinity, zHi = -Infinity;
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const idx = j * N + i;
        const p = sampler(i, j);
        if (p && p.every((v) => Number.isFinite(v) && Math.abs(v) < 1e7)) {
          pts[idx * 3] = p[0];
          pts[idx * 3 + 1] = p[1];
          pts[idx * 3 + 2] = p[2];
          valid[idx] = 1;
          if (p[2] < zLo) zLo = p[2];
          if (p[2] > zHi) zHi = p[2];
        }
      }
    }
    if (zLo > zHi) return; // 全部无效
    const zSpan = zHi - zLo || 1;

    const positions = [];
    const colors = [];
    const color = new THREE.Color();
    for (let idx = 0; idx < N * N; idx++) {
      positions.push(...toWorld(pts[idx * 3], pts[idx * 3 + 1], pts[idx * 3 + 2]));
      const t = valid[idx] ? (pts[idx * 3 + 2] - zLo) / zSpan : 0;
      color.setHSL(0.66 * (1 - t), 0.85, 0.55);
      colors.push(color.r, color.g, color.b);
    }

    const indices = [];
    for (let j = 0; j < N - 1; j++) {
      for (let i = 0; i < N - 1; i++) {
        const a = j * N + i;
        const b = a + 1;
        const c = a + N;
        const d = c + 1;
        if (valid[a] && valid[b] && valid[c] && valid[d]) {
          indices.push(a, c, b, b, c, d);
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
      vertexColors: true,
      side: this.doubleSide ? THREE.DoubleSide : THREE.FrontSide,
      roughness: 0.75,
      metalness: 0.1,
      transparent: true,
      opacity: this.surfaceOpacity,
    }));
    mesh.userData.isSurface = true; // 供不透明度/双面开关定位(线框不受影响)
    this.surfaceGroup.add(mesh);

    const wire = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
      wireframe: true,
      color: 0x000000,
      transparent: true,
      opacity: 0.08,
    }));
    this.surfaceGroup.add(wire);
  }

  // 当前数值参数签名(缓存键的一部分;参数拖动时值变则缓存自然失效)
  _paramsSig() {
    const p = this.fieldScope && this.fieldScope.params;
    if (!p) return '';
    const nums = {};
    for (const [k, v] of Object.entries(p)) if (typeof v === 'number') nums[k] = v;
    return JSON.stringify(nums);
  }

  _buildExplicit(fn) {
    const r = this.ranges;
    const N = this.explicitN;
    // z 栅格缓存:键含表达式、x/y 范围、网格数、命名函数版本与数值参数;
    // 仅材质/等高线开关等无关变化(或草稿→精细同网格重绘)时命中,避免重采样
    const key = JSON.stringify([fn.expr, r.xMin, r.xMax, r.yMin, r.yMax, N, this.defsVersion, this._paramsSig()]);
    let entry = this._explicitCache.get(fn.id);
    if (!entry || entry.key !== key) {
      const zs = new Float64Array(N * N);
      for (let j = 0; j < N; j++) {
        const my = r.yMin + (j / (N - 1)) * (r.yMax - r.yMin);
        for (let i = 0; i < N; i++) {
          const mx = r.xMin + (i / (N - 1)) * (r.xMax - r.xMin);
          zs[j * N + i] = fn.eval(mx, my);
        }
      }
      entry = { key, zs };
      this._explicitCache.set(fn.id, entry);
    }
    const zs = entry.zs;
    this._buildSurfaceGrid(N, (i, j) => {
      const mx = r.xMin + (i / (N - 1)) * (r.xMax - r.xMin);
      const my = r.yMin + (j / (N - 1)) * (r.yMax - r.yMin);
      return [mx, my, zs[j * N + i]];
    });
  }

  _buildParametricSurface(fn) {
    const pr = fn.paramRanges || {};
    const uMin = pr.uMin ?? -Math.PI;
    const uMax = pr.uMax ?? Math.PI;
    const vMin = pr.vMin ?? -Math.PI;
    const vMax = pr.vMax ?? Math.PI;
    const N = Math.min(this.explicitN, 160); // 参数曲面网格,过高意义不大
    this._buildSurfaceGrid(N, (i, j) => {
      const u = uMin + (i / (N - 1)) * (uMax - uMin);
      const vv = vMin + (j / (N - 1)) * (vMax - vMin);
      return fn.eval(u, vv);
    });
  }

  _buildParametricCurve(fn) {
    const pr = fn.paramRanges || {};
    const tMin = pr.tMin ?? -Math.PI;
    const tMax = pr.tMax ?? Math.PI;
    const r = this.ranges;
    const diag = (r.xMax - r.xMin) + (r.yMax - r.yMin) + (r.zMax - r.zMin);
    const positions = [];
    let prev = null;
    for (let i = 0; i <= CURVE_SAMPLES; i++) {
      const t = tMin + (i / CURVE_SAMPLES) * (tMax - tMin);
      const p = fn.eval(t);
      const ok = p.every((v) => Number.isFinite(v) && Math.abs(v) < 1e7);
      if (ok && prev) {
        const dist = Math.hypot(p[0] - prev[0], p[1] - prev[1], p[2] - prev[2]);
        if (dist <= diag) { // 跳变断开(渐近行为)
          positions.push(...toWorld(...prev), ...toWorld(...p));
        }
      }
      prev = ok ? p : null;
    }
    if (positions.length === 0) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    const line = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({
      color: new THREE.Color(fn.color),
    }));
    this.surfaceGroup.add(line);
  }

  // 惰性创建采样 Worker;不可用返回 false(调用方走同步路径)
  // 连续失败 2 次(_samplerFails ≥ 2 → _samplerBroken)才永久回退;单次失败下次调用时重建重试
  _canUseSampler() {
    if (this._samplerBroken || !this.fieldScope) return false;
    if (this._sampler) return true;
    try {
      const w = new Worker(new URL('./sampleworker.js', import.meta.url));
      w.onmessage = (e) => this._onFieldMessage(e.data || {});
      w.onerror = () => this._onSamplerFatal('采样线程启动失败');
      this._sampler = w;
      return true;
    } catch {
      this._samplerFails++;
      if (this._samplerFails >= 2) this._samplerBroken = true;
      return false;
    }
  }

  // Worker 失败(启动失败/超时/mathjs 缺失):终止并计数;连续 2 次才永久回退同步采样。
  // 不在此 rebuild('fine')(同步精细采样会当场秒级冻结),按草稿档重绘补齐即可;
  // 首次失败时本次 rebuild 会经 _canUseSampler 重建 Worker 自动重试一次。
  _onSamplerFatal(msg) {
    this._samplerFails++;
    clearTimeout(this._samplerTimer);
    if (this._sampler) {
      try { this._sampler.terminate(); } catch { /* 忽略 */ }
    }
    this._sampler = null;
    this._samplerBusy = false;
    this._samplerQueue.length = 0;
    this._fieldMeta.clear();
    if (this._samplerFails >= 2) {
      if (!this._samplerBroken) console.warn(`${msg},已回退到主线程同步采样`);
      this._samplerBroken = true;
    } else {
      console.warn(`${msg},将在下次采样时重建采样线程重试`);
    }
    this.rebuild('draft');
  }

  // 发起异步场采样;新重建会使旧回包自然失效(代际校验)
  _requestField(fn, res, xs, ys, zs) {
    const defs = this.fieldScope.defs ? this.fieldScope.defs() : {};
    const params = {};
    for (const [k, v] of Object.entries(this.fieldScope.params || {})) {
      if (typeof v === 'number') params[k] = v;
    }
    const req = {
      id: this._fieldSeq++,
      kind: 'field3d',
      lhs: fn.implicit3d.lhs,
      rhs: fn.implicit3d.rhs,
      params,
      defs: Object.entries(defs).map(([name, d]) => ({ name, args: d.args, body: d.body })),
      res, xs, ys, zs,
    };
    this._fieldMeta.set(req.id, { gen: this._rebuildGen, fnId: fn.id, color: fn.color, res });
    this._fnLatestReq.set(fn.id, req.id);
    // Worker 忙时按函数合并队列:同一函数只保留最新请求
    for (let i = this._samplerQueue.length - 1; i >= 0; i--) {
      const q = this._fieldMeta.get(this._samplerQueue[i].id);
      if (q && q.fnId === fn.id) {
        this._fieldMeta.delete(this._samplerQueue[i].id);
        this._samplerQueue.splice(i, 1);
      }
    }
    if (this._samplerBusy) this._samplerQueue.push(req);
    else this._sendField(req);
  }

  _sendField(req) {
    this._samplerBusy = true;
    clearTimeout(this._samplerTimer);
    this._samplerTimer = setTimeout(() => this._onSamplerFatal('采样线程响应超时'), 20000);
    try {
      this._sampler.postMessage(req);
    } catch {
      this._onSamplerFatal('采样线程通信失败');
    }
  }

  _onFieldMessage(data) {
    if (data.fatal) {
      this._onSamplerFatal(data.error || '采样线程初始化失败');
      return;
    }
    this._samplerFails = 0; // 收到正常回包即 Worker 健康,连续失败计数清零
    const meta = this._fieldMeta.get(data.id);
    this._fieldMeta.delete(data.id);
    this._samplerBusy = false;
    clearTimeout(this._samplerTimer);
    const next = this._samplerQueue.shift();
    if (next) this._sendField(next);
    if (!meta) return;
    if (meta.gen !== this._rebuildGen) return; // 过期重建的结果丢弃
    if (this._fnLatestReq.get(meta.fnId) !== data.id) return; // 同函数已有更新请求
    if (!data.ok) return; // 求值/编译失败:保留旧曲面(表达式在添加时已校验)
    // 替换该函数的旧异步曲面
    for (const child of [...this.surfaceGroup.children]) {
      if (child.userData.asyncField && child.userData.fnId === meta.fnId) {
        this.surfaceGroup.remove(child);
        disposeObject(child);
      }
    }
    this._attachImplicit({ id: meta.fnId, color: meta.color }, meta.res, data.field, true);
  }

  _buildImplicit(fn, res, syncFields = false) {
    const r = this.ranges;
    const half = res / 2;
    const cx = (r.xMin + r.xMax) / 2, sx = (r.xMax - r.xMin) / 2;
    const cy = (r.yMin + r.yMax) / 2, sy = (r.yMax - r.yMin) / 2;
    const cz = (r.zMin + r.zMax) / 2, sz = (r.zMax - r.zMin) / 2;

    // 预计算三轴采样坐标;内部坐标 (fx, fy, fz)∈[-1,1]³,three 的 z 轴对应 -数学 y、y 轴对应数学 z
    const xs = new Float64Array(res);
    const ys = new Float64Array(res);
    const zs = new Float64Array(res);
    for (let qx = 0; qx < res; qx++) xs[qx] = ((qx - half) / half) * sx + cx;
    for (let qz = 0; qz < res; qz++) ys[qz] = -(((qz - half) / half) * sy + cy);
    for (let qy = 0; qy < res; qy++) zs[qy] = ((qy - half) / half) * sz + cz;

    if (!syncFields && fn.implicit3d && this._canUseSampler()) {
      this._requestField(fn, res, xs, ys, zs);
      return;
    }
    // 同步路径:Worker 不可用,或录制/帧导出要求确定性
    const field = new Float32Array(res * res * res);
    let k = 0;
    for (let qz = 0; qz < res; qz++) {
      for (let qy = 0; qy < res; qy++) {
        for (let qx = 0; qx < res; qx++) {
          const v = fn.eval(xs[qx], ys[qz], zs[qy]);
          field[k++] = Number.isFinite(v) ? v : 1e9;
        }
      }
    }
    this._attachImplicit(fn, res, field, false);
  }

  // 由采样场构建 MarchingCubes 网格并加入场景(同步与异步回包共用)
  _attachImplicit(fn, res, field, isAsync) {
    const r = this.ranges;
    const cx = (r.xMin + r.xMax) / 2, sx = (r.xMax - r.xMin) / 2;
    const cy = (r.yMin + r.yMax) / 2, sy = (r.yMax - r.yMin) / 2;
    const cz = (r.zMin + r.zMax) / 2, sz = (r.zMax - r.zMin) / 2;

    const material = new THREE.MeshStandardMaterial({
      color: new THREE.Color(fn.color),
      side: this.doubleSide ? THREE.DoubleSide : THREE.FrontSide,
      roughness: 0.7,
      metalness: 0.1,
      transparent: true,
      opacity: this.surfaceOpacity,
    });
    const mc = new MarchingCubes(res, material, false, false, Math.max(400000, res * res * 8));
    mc.isolation = 0;
    mc.field.set(field);
    mc.update();
    if (mc.count === 0) { // 范围内无等值面:未入场景,直接释放
      mc.geometry.dispose();
      material.dispose();
      return;
    }
    mc.userData.isSurface = true; // 供不透明度/双面开关定位
    mc.userData.fnId = fn.id;     // 供异步替换定位
    if (isAsync) mc.userData.asyncField = true;
    mc.scale.set(sx, sz, sy);
    mc.position.set(...toWorld(cx, cy, cz));
    this.surfaceGroup.add(mc);
  }

  // 三维点:小球标记,用函数颜色
  _buildPoint(fn) {
    const p = fn.coordEval();
    if (!p || !p.every((v) => Number.isFinite(v) && Math.abs(v) < 1e7)) return;
    const r = this.ranges;
    const diag = (r.xMax - r.xMin) + (r.yMax - r.yMin) + (r.zMax - r.zMin);
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(diag * 0.008, 24, 16),
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(fn.color), roughness: 0.4, metalness: 0.1,
      }),
    );
    mesh.position.set(...toWorld(p[0], p[1], p[2]));
    this.surfaceGroup.add(mesh);
  }

  // 三维向量场 (P,Q,R):范围网格上逐格画箭头(箭杆+两翼,单次 LineSegments 提交)。
  // 长度按 log(1+|v|) 相对本场最大模长缩放,封顶为单元格尺寸;零向量/NaN 跳过;颜色用函数颜色。
  _buildVectorField(fn, quality) {
    const r = this.ranges;
    // 密度 ~6³,随精度档缩放,上限 12³(≈1700 箭头)
    const n = quality === 'draft'
      ? 5
      : Math.max(4, Math.min(12, Math.round((6 * this.explicitN) / 160)));
    const cells = [];
    let magMax = 0;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        for (let k = 0; k < n; k++) {
          const mx = r.xMin + ((i + 0.5) / n) * (r.xMax - r.xMin);
          const my = r.yMin + ((j + 0.5) / n) * (r.yMax - r.yMin);
          const mz = r.zMin + ((k + 0.5) / n) * (r.zMax - r.zMin);
          if (fn.mask && !fn.mask({ x: mx, y: my, z: mz })) continue; // 定义域限制
          const v = fn.eval(mx, my, mz);
          if (!v || !v.every((q) => Number.isFinite(q))) continue;
          const mag = Math.hypot(v[0], v[1], v[2]);
          if (mag < 1e-12) continue; // 零向量不画
          cells.push({ p: [mx, my, mz], u: [v[0] / mag, v[1] / mag, v[2] / mag], mag });
          if (mag > magMax) magMax = mag;
        }
      }
    }
    if (!cells.length) return;
    const maxLen = 0.42 * Math.min(
      (r.xMax - r.xMin) / n, (r.yMax - r.yMin) / n, (r.zMax - r.zMin) / n,
    );
    const minLen = maxLen * 0.18; // 弱场保留可见的小箭头
    const logMax = Math.log1p(magMax);
    const positions = [];
    for (const c of cells) {
      const len = Math.max(minLen, (maxLen * Math.log1p(c.mag)) / logMax);
      const [ux, uy, uz] = c.u;
      const tail = [c.p[0] - (ux * len) / 2, c.p[1] - (uy * len) / 2, c.p[2] - (uz * len) / 2];
      const tip = [c.p[0] + (ux * len) / 2, c.p[1] + (uy * len) / 2, c.p[2] + (uz * len) / 2];
      positions.push(...toWorld(...tail), ...toWorld(...tip));
      // 箭头两翼:取与方向垂直的任一单位向量,顶点向后 45° 张开
      const head = Math.min(maxLen * 0.28, len * 0.45);
      const ax = Math.abs(ux) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      let perp = [
        uy * ax[2] - uz * ax[1],
        uz * ax[0] - ux * ax[2],
        ux * ax[1] - uy * ax[0],
      ];
      const pl = Math.hypot(...perp) || 1;
      perp = perp.map((q) => q / pl);
      const COS = Math.SQRT1_2;
      for (const s of [1, -1]) {
        const w = [
          tip[0] + head * (-ux * COS + perp[0] * COS * s),
          tip[1] + head * (-uy * COS + perp[1] * COS * s),
          tip[2] + head * (-uz * COS + perp[2] * COS * s),
        ];
        positions.push(...toWorld(...tip), ...toWorld(...w));
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    this.surfaceGroup.add(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({
      color: new THREE.Color(fn.color),
    })));
  }

  // 等高线族:对 levels 各高度提取 f(x,y)=c 的线段(marching squares),zOf(c) 为绘制高度
  _buildContourLines(fn, levels, zOf, color, opacity) {
    const r = this.ranges;
    const N = 100;
    const base = [];
    for (let j = 0; j < N; j++) {
      const my = r.yMin + (j / (N - 1)) * (r.yMax - r.yMin);
      const row = [];
      for (let i = 0; i < N; i++) {
        const mx = r.xMin + (i / (N - 1)) * (r.xMax - r.xMin);
        row.push(fn.eval(mx, my));
      }
      base.push(row);
    }
    const positions = [];
    for (const c of levels) {
      const grid = base.map((row) => row.map((v) => v - c));
      const segs = marchingSquares(grid, N, N, r.xMin, r.xMax, r.yMin, r.yMax);
      const z = zOf(c);
      for (const [x1, y1, x2, y2] of segs) {
        positions.push(...toWorld(x1, y1, z), ...toWorld(x2, y2, z));
      }
    }
    if (positions.length === 0) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    this.surfaceGroup.add(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({
      color: new THREE.Color(color), transparent: true, opacity,
    })));
  }

  // 等高线投影:8 条等间距等高线投到 z=zMin 平面,淡色(仅精细档)
  _buildContours(fn) {
    const r = this.ranges;
    const M = 60; // 粗网格估计 z 范围
    let zLo = Infinity, zHi = -Infinity;
    for (let j = 0; j < M; j++) {
      const my = r.yMin + (j / (M - 1)) * (r.yMax - r.yMin);
      for (let i = 0; i < M; i++) {
        const mx = r.xMin + (i / (M - 1)) * (r.xMax - r.xMin);
        const v = fn.eval(mx, my);
        if (Number.isFinite(v) && Math.abs(v) < 1e7) {
          if (v < zLo) zLo = v;
          if (v > zHi) zHi = v;
        }
      }
    }
    const span = zHi - zLo;
    if (!(span > 0)) return;
    const LEVELS = 8;
    const levels = [];
    for (let k = 1; k <= LEVELS; k++) levels.push(zLo + (k / (LEVELS + 1)) * span);
    this._buildContourLines(fn, levels, () => r.zMin, fn.color, 0.35);
  }

  // 截面平面:半透明矩形(裁剪到当前范围)+ 与各显式曲面的交线
  _buildPlanes() {
    const PLANE_COLORS = [0xffd54f, 0x4db6ac, 0xf06292];
    this.planes.forEach((p, idx) => {
      if (!p || !Number.isFinite(p.value)) return;
      const corners = this._planeCorners(p);
      if (!corners) return;
      const [a, b, c, d] = corners.map((q) => toWorld(...q));
      const pos = [...a, ...b, ...c, ...a, ...c, ...d];
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      this.surfaceGroup.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
        color: PLANE_COLORS[idx % PLANE_COLORS.length],
        transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false,
      })));
      for (const fn of this.functions) {
        if (!fn.visible || fn.type !== 'explicit3d') continue;
        if (p.axis === 'z') {
          // z=c 平面:交线即 c 高度的等高线,画在平面内
          this._buildContourLines(fn, [p.value], () => p.value, fn.color, 0.9);
        } else {
          this._buildTraceLine(fn, p);
        }
      }
    });
  }

  _planeCorners(p) {
    const r = this.ranges;
    const v = p.value;
    if (p.axis === 'x') {
      return [[v, r.yMin, r.zMin], [v, r.yMax, r.zMin], [v, r.yMax, r.zMax], [v, r.yMin, r.zMax]];
    }
    if (p.axis === 'y') {
      return [[r.xMin, v, r.zMin], [r.xMax, v, r.zMin], [r.xMax, v, r.zMax], [r.xMin, v, r.zMax]];
    }
    if (p.axis === 'z') {
      return [[r.xMin, r.yMin, v], [r.xMax, r.yMin, v], [r.xMax, r.yMax, v], [r.xMin, r.yMax, v]];
    }
    return null;
  }

  // 截面交线:x=a 沿 y 采样、y=b 沿 x 采样;断点/跳变截断(同参数曲线)
  _buildTraceLine(fn, p) {
    const r = this.ranges;
    const SAMPLES = 400;
    const diag = (r.xMax - r.xMin) + (r.yMax - r.yMin) + (r.zMax - r.zMin);
    const positions = [];
    let prev = null;
    for (let i = 0; i <= SAMPLES; i++) {
      const t = i / SAMPLES;
      let q;
      if (p.axis === 'x') {
        const my = r.yMin + t * (r.yMax - r.yMin);
        q = [p.value, my, fn.eval(p.value, my)];
      } else {
        const mx = r.xMin + t * (r.xMax - r.xMin);
        q = [mx, p.value, fn.eval(mx, p.value)];
      }
      const ok = q.every((v) => Number.isFinite(v) && Math.abs(v) < 1e7);
      if (ok && prev) {
        const dist = Math.hypot(q[0] - prev[0], q[1] - prev[1], q[2] - prev[2]);
        if (dist <= diag) {
          positions.push(...toWorld(...prev), ...toWorld(...q));
        }
      }
      prev = ok ? q : null;
    }
    if (positions.length === 0) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    this.surfaceGroup.add(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({
      color: new THREE.Color(fn.color),
    })));
  }

  // 切平面叠加:切点附近的半透明小块 + 法向量箭头 + 切点标记
  // 两种规格:显式 {x0,y0,z0,fx,fy}(z=z0+fx·Δx+fy·Δy 矩形小块);
  // 一般平面 {point:{x,y,z}, normal:{x,y,z}}(Fz 不主导、无法写成 z=f(x,y) 时,按法向量定向的方形小块)
  _buildTangentPlane() {
    const tp = this.tangentPlane;
    if (!tp) return;
    const r = this.ranges;
    const diag = (r.xMax - r.xMin) + (r.yMax - r.yMin) + (r.zMax - r.zMin);
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(tp.color), transparent: true, opacity: 0.55,
      side: THREE.DoubleSide, roughness: 0.6, metalness: 0.1,
    });
    let origin;  // 切点(世界坐标)
    let normal;  // 法向量(数学坐标分量)
    if (tp.point && tp.normal) {
      origin = new THREE.Vector3(...toWorld(tp.point.x, tp.point.y, tp.point.z));
      normal = tp.normal;
      const size = diag * 0.12;
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(size, size), mat);
      const w = new THREE.Vector3(...toWorld(normal.x, normal.y, normal.z)).normalize();
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), w);
      mesh.position.copy(origin);
      this.surfaceGroup.add(mesh);
    } else {
      const hx = (r.xMax - r.xMin) * 0.12;
      const hy = (r.yMax - r.yMin) * 0.12;
      const z = (mx, my) => tp.z0 + tp.fx * (mx - tp.x0) + tp.fy * (my - tp.y0);
      const corners = [
        [tp.x0 - hx, tp.y0 - hy], [tp.x0 + hx, tp.y0 - hy],
        [tp.x0 + hx, tp.y0 + hy], [tp.x0 - hx, tp.y0 + hy],
      ].map(([mx, my]) => toWorld(mx, my, z(mx, my)));
      const pos = [...corners[0], ...corners[1], ...corners[2], ...corners[0], ...corners[2], ...corners[3]];
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.computeVertexNormals();
      this.surfaceGroup.add(new THREE.Mesh(geo, mat));
      origin = new THREE.Vector3(...toWorld(tp.x0, tp.y0, tp.z0));
      normal = { x: -tp.fx, y: -tp.fy, z: 1 }; // 法向量 n = (−fx, −fy, 1)
    }
    const dir = new THREE.Vector3(...toWorld(normal.x, normal.y, normal.z)).normalize();
    this.surfaceGroup.add(new THREE.ArrowHelper(
      dir, origin, diag * 0.12, new THREE.Color(tp.color).getHex(), diag * 0.03, diag * 0.015,
    ));
    const dot = new THREE.Mesh(
      new THREE.SphereGeometry(diag * 0.006, 16, 12),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(tp.color) }),
    );
    dot.position.copy(origin);
    this.surfaceGroup.add(dot);
  }
}
