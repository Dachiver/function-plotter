// 参数动画录制:WebM 视频(MediaRecorder + canvas.captureStream)、PNG 帧序列与 GIF 动画导出

import { createGIF } from './gifenc.js';

const MIME_CANDIDATES = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
const MAX_FRAMES = 120; // 帧序列上限:逐张下载,过多会卡死浏览器

/**
 * @param {object} deps
 * @param {import('./params.js').ParamManager} deps.params
 * @param {HTMLCanvasElement} deps.canvas2d
 * @param {import('./plot3d.js').Plot3D} deps.plot3d
 * @param {() => string} deps.getActiveTab 返回 '2d' | '3d',据此选择录制的画布
 * @param {() => void} deps.renderFineNow 同步精细重绘两个视图
 * @param {(on: boolean) => void} deps.setForceFine 录制期间让参数回调走精细渲染(避免草稿→精细闪烁)
 * @param {(on: boolean) => void} [deps.onRecordingChange] WebM 录制开始/结束回调(供状态栏显示「录制中」)
 * @returns {{ refreshParams: () => void }}
 */
export function initRecording({ params, canvas2d, plot3d, getActiveTab, renderFineNow, setForceFine, onRecordingChange }) {
  const $ = (id) => document.getElementById(id);
  const sel = $('recParam');
  const frameInput = $('recFrameCount');
  const btnRecord = $('btnRecord');
  const btnFrames = $('btnFrames');
  const btnGif = $('btnGif');
  const statusEl = $('recStatus');

  let rec = null; // { recorder, name, raf, prevValue, prevAnim }
  let busyExport = false; // 帧序列/GIF 导出走同一忙锁(都逐帧扫参数,不能并行)
  let lastNamesKey = '';

  const status = (msg) => { statusEl.textContent = msg || ''; };

  // 环境不支持视频录制时禁用按钮(帧序列导出始终可用)
  const captureOK = typeof MediaRecorder !== 'undefined'
    && typeof HTMLCanvasElement !== 'undefined'
    && !!HTMLCanvasElement.prototype.captureStream;
  if (!captureOK) {
    btnRecord.disabled = true;
    btnRecord.title = '当前环境不支持 canvas.captureStream/MediaRecorder,无法录制视频;可改用「导出帧序列」';
  }

  const activeCanvas = () => (getActiveTab() === '3d' ? plot3d.renderer.domElement : canvas2d);

  function pickParam() {
    const names = params.getNames();
    if (!names.length) return null;
    return names.includes(sel.value) ? sel.value : names[0];
  }

  function refreshParams() {
    const names = params.getNames();
    const key = names.join('\n');
    if (key === lastNamesKey) return; // 动画播放期间回调频繁,仅在列表变化时重建
    lastNamesKey = key;
    const prev = sel.value;
    sel.innerHTML = '';
    for (const n of names) {
      const opt = document.createElement('option');
      opt.value = n;
      opt.textContent = n;
      sel.appendChild(opt);
    }
    if (names.includes(prev)) sel.value = prev;
  }

  function download(href, filename) {
    const a = document.createElement('a');
    a.download = filename;
    a.href = href;
    a.click();
  }

  // ---------- WebM 录制 ----------
  function startRecording() {
    if (!captureOK) return;
    const name = pickParam();
    if (!name) { status('请先添加至少一个可变参数'); return; }
    const mime = MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported(m));
    if (!mime) { status('无法录制:当前浏览器不支持 WebM 编码,可改用「导出帧序列」'); return; }

    const p = params.get(name);
    const prevAnim = params.getAnimating();
    if (prevAnim) params.togglePlay(prevAnim); // 停止当前播放,结束后恢复
    const prevValue = p.value;

    let recorder;
    try {
      recorder = new MediaRecorder(activeCanvas().captureStream(30), { mimeType: mime });
    } catch (e) {
      status('录制初始化失败:' + (e && e.message ? e.message : e));
      if (prevAnim) params.togglePlay(prevAnim);
      return;
    }
    const chunks = [];
    recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    recorder.onstop = () => {
      if (chunks.length) {
        download(URL.createObjectURL(new Blob(chunks, { type: mime })), `animation-${name}.webm`);
        status(`已保存 animation-${name}.webm`);
      } else {
        status('录制结束但没有数据,未生成文件');
      }
    };

    rec = { recorder, name, raf: null, prevValue, prevAnim };
    setForceFine(true); // 录制期间逐帧精细渲染
    params.setValueSilent(name, p.min); // 从最小值开始扫动(不重建 DOM)
    recorder.start();
    params.togglePlay(name); // 复用现有播放机制
    btnRecord.textContent = '● 停止录制';
    btnRecord.classList.add('recording');
    if (onRecordingChange) onRecordingChange(true);
    status(`正在录制参数 ${name}(最小值 → 最大值)…`);

    // 监视:一次扫动到达最大值即自动停止(tick 在 max 处钳制后折返,此处恰能捕获)
    const watch = () => {
      if (!rec) return;
      const cur = params.get(name);
      if (!cur || cur.value >= cur.max) { stopRecording(false); return; }
      rec.raf = requestAnimationFrame(watch);
    };
    rec.raf = requestAnimationFrame(watch);
  }

  function stopRecording(early) {
    if (!rec) return;
    const { recorder, name, raf, prevValue, prevAnim } = rec;
    rec = null;
    cancelAnimationFrame(raf);
    if (params.getAnimating() === name) params.togglePlay(name); // 停止扫动
    params.setValue(name, prevValue); // 恢复原值(精细渲染一帧,因 forceFine 仍开启)
    setForceFine(false);
    if (prevAnim) params.togglePlay(prevAnim); // 恢复之前的播放状态
    btnRecord.textContent = '录制 WebM';
    btnRecord.classList.remove('recording');
    if (onRecordingChange) onRecordingChange(false);
    status(early ? '已提前停止,正在保存…' : '一次扫动完成,正在保存…');
    if (recorder.state !== 'inactive') recorder.stop(); // onstop 中生成下载
  }

  // ---------- PNG 帧序列 ----------
  function exportFrames() {
    if (rec) { status('请先停止录制再导出帧序列'); return; }
    if (busyExport) return;
    const name = pickParam();
    if (!name) { status('请先添加至少一个可变参数'); return; }
    let n = parseInt(frameInput.value, 10);
    if (!Number.isFinite(n)) n = 60;
    n = Math.max(1, Math.min(MAX_FRAMES, n));
    frameInput.value = n;

    const p = params.get(name);
    const prevAnim = params.getAnimating();
    if (prevAnim) params.togglePlay(prevAnim);
    const prevValue = p.value;

    busyExport = true;
    btnFrames.disabled = true;
    btnGif.disabled = true;
    const is3d = getActiveTab() === '3d';
    const canvas = activeCanvas();
    try {
      for (let i = 0; i < n; i++) {
        const v = n === 1 ? p.min : p.min + ((p.max - p.min) * i) / (n - 1);
        params.setValueSilent(name, v);
        renderFineNow(); // 确定性:始终精细画质
        if (is3d) plot3d.renderer.render(plot3d.scene, plot3d.camera); // 常驻 rAF 循环之外同步呈现一帧
        download(canvas.toDataURL('image/png'), `frame-${String(i + 1).padStart(3, '0')}.png`);
        status(`正在导出帧序列 ${i + 1}/${n} …`);
      }
      status(`已导出 ${n} 帧(frame-001.png … frame-${String(n).padStart(3, '0')}.png)`);
    } finally {
      busyExport = false;
      btnFrames.disabled = false;
      btnGif.disabled = false;
      params.setValue(name, prevValue); // 恢复原值并刷新界面
      if (prevAnim) params.togglePlay(prevAnim);
    }
  }

  // ---------- GIF 动画 ----------
  const GIF_MAX_DIM = 640; // 最长边上限,超出等比缩小以控制文件体积
  const GIF_DELAY_CS = 5; // 50ms/帧 ≈ 20fps

  async function exportGIF() {
    if (rec) { status('请先停止录制再导出 GIF'); return; }
    if (busyExport) return;
    const name = pickParam();
    if (!name) { status('请先添加至少一个可变参数'); return; }
    let n = parseInt(frameInput.value, 10);
    if (!Number.isFinite(n)) n = 60;
    n = Math.max(1, Math.min(MAX_FRAMES, n));
    frameInput.value = n;

    const p = params.get(name);
    const prevAnim = params.getAnimating();
    if (prevAnim) params.togglePlay(prevAnim);
    const prevValue = p.value;

    busyExport = true;
    btnFrames.disabled = true;
    btnGif.disabled = true;
    const is3d = getActiveTab() === '3d';
    const canvas = activeCanvas();
    const srcW = canvas.width;
    const srcH = canvas.height;
    const scale = Math.min(1, GIF_MAX_DIM / Math.max(srcW, srcH));
    const w = Math.max(1, Math.round(srcW * scale));
    const h = Math.max(1, Math.round(srcH * scale));
    // 离屏 2D 画布统一取像素:2D/3D 都 drawImage 进来,同时完成等比缩小
    const tmp = document.createElement('canvas');
    tmp.width = w;
    tmp.height = h;
    const ctx = tmp.getContext('2d');
    try {
      const frames = [];
      for (let i = 0; i < n; i++) {
        if (canvas.width !== srcW || canvas.height !== srcH) {
          throw new Error('画布尺寸在导出期间发生变化,已中止(请勿中途缩放窗口/切换布局)');
        }
        const v = n === 1 ? p.min : p.min + ((p.max - p.min) * i) / (n - 1);
        params.setValueSilent(name, v);
        renderFineNow(); // 确定性:始终精细画质
        if (is3d) plot3d.renderer.render(plot3d.scene, plot3d.camera); // 常驻 rAF 循环之外同步呈现一帧
        ctx.drawImage(canvas, 0, 0, w, h);
        frames.push(ctx.getImageData(0, 0, w, h).data);
        status(`正在渲染 GIF 帧 ${i + 1}/${n} …`);
        await new Promise((r) => setTimeout(r)); // 让出主线程,状态行/界面可刷新
      }
      status('正在编码 GIF …');
      await new Promise((r) => setTimeout(r)); // 先让状态行显示出来再同步编码
      const bytes = createGIF({ width: w, height: h, frames, delayCs: GIF_DELAY_CS, loop: true });
      download(URL.createObjectURL(new Blob([bytes], { type: 'image/gif' })), `animation-${name}.gif`);
      status(`已保存 animation-${name}.gif(${n} 帧,${w}×${h})`);
    } catch (e) {
      status('GIF 导出失败:' + (e && e.message ? e.message : e));
    } finally {
      busyExport = false;
      btnFrames.disabled = false;
      btnGif.disabled = false;
      params.setValue(name, prevValue); // 恢复原值并刷新界面
      if (prevAnim) params.togglePlay(prevAnim);
    }
  }

  btnRecord.addEventListener('click', () => (rec ? stopRecording(true) : startRecording()));
  btnFrames.addEventListener('click', exportFrames);
  btnGif.addEventListener('click', exportGIF);
  refreshParams();
  return { refreshParams };
}
