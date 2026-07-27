// Electron 主进程:内置静态服务器 + 窗口管理 + SymPy 分析子进程管理
const { app, BrowserWindow, ipcMain, Menu } = require('electron');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

// 应用根目录:开发时即项目目录;打包后为 asar 内路径(fs 可读,静态服务器可服务)
const ROOT = app.getAppPath();

// 启动计时(单行低噪声日志;打包后用户不可见,供性能排查)
const bootT0 = Date.now();
function bootLog(msg) {
  console.log(`[boot] +${Date.now() - bootT0}ms ${msg}`);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

// 静态服务器:服务项目目录(含 node_modules),规避 file:// 下 ES module / 字体限制
function createStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      let urlPath;
      try {
        urlPath = decodeURIComponent(req.url.split('?')[0]);
      } catch {
        res.writeHead(400);
        res.end();
        return;
      }
      if (urlPath === '/') urlPath = '/index.html';
      const filePath = path.join(ROOT, path.normalize(urlPath));
      if (!filePath.startsWith(ROOT)) {
        res.writeHead(403);
        res.end();
        return;
      }
      fs.readFile(filePath, (err, data) => {
        if (err) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        res.writeHead(200, {
          'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
        });
        res.end(data);
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

// ---------- SymPy 分析子进程(stdin/stdout 逐行 JSON) ----------
let worker = null;
let nextId = 1;
let workerBuffer = '';
const pending = new Map(); // id -> { resolve, timer }
let quitting = false; // 退出中:不再重启 worker
let failCount = 0; // 连续快速失败次数(用于放弃重启)
let gaveUp = false; // CAS 已判定不可用
let workerStartedAt = 0;
let workerReady = false; // 收到 worker 的 {"ready": true} 握手行后置真

// CAS 引擎状态(starting|ready|unavailable),变化时经 'cas-status' 推送给渲染进程
let casStatus = 'starting';
function pushCasStatus(status) {
  if (status === casStatus && status !== 'starting') return;
  casStatus = status;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('cas-status', status);
  }
}

// Python 解释器解析顺序:env PYTHON → 打包内嵌 → 开发目录 build/python → 系统 PATH
function resolvePython() {
  if (process.env.PYTHON) return { cmd: process.env.PYTHON, via: '环境变量 PYTHON' };
  const candidates = [];
  if (app.isPackaged) {
    candidates.push([path.join(process.resourcesPath, 'python', 'python.exe'), '内嵌 Python']);
  }
  candidates.push([path.join(ROOT, 'build', 'python', 'python.exe'), '开发目录 build/python']);
  for (const [cmd, via] of candidates) {
    if (fs.existsSync(cmd)) return { cmd, via };
  }
  return { cmd: 'python', via: '系统 PATH' };
}

// worker 脚本:打包后 python 子进程无法以 asar 内路径作为脚本文件,故用 resources 下的副本
const WORKER_SCRIPT = app.isPackaged
  ? path.join(process.resourcesPath, 'sympy_worker.py')
  : path.join(ROOT, 'sympy_worker.py');

function startWorker() {
  if (gaveUp || quitting) return;
  const py = resolvePython();
  console.log(`[sympy] 启动分析服务(${py.via}): ${py.cmd}`);
  workerStartedAt = Date.now();
  workerReady = false;
  pushCasStatus('starting');
  worker = spawn(py.cmd, [WORKER_SCRIPT], { cwd: path.dirname(WORKER_SCRIPT) });
  worker.on('error', (err) => console.error('[sympy] 子进程启动失败:', err.message));
  // worker 在写入间隙死亡时 EPIPE 是异步 stream error,不处理会让主进程 uncaughtException 闪退
  worker.stdin.on('error', (err) => console.error('[sympy] stdin 写入失败:', err.message));
  worker.stdout.setEncoding('utf-8');
  worker.stdout.on('data', (chunk) => {
    workerBuffer += chunk;
    let idx;
    while ((idx = workerBuffer.indexOf('\n')) >= 0) {
      const line = workerBuffer.slice(0, idx).trim();
      workerBuffer = workerBuffer.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      // 就绪握手行无 id:引擎完成 import,后续请求可立即处理
      if (msg.ready) {
        workerReady = true;
        bootLog('sympy worker ready');
        pushCasStatus('ready');
        continue;
      }
      const p = pending.get(msg.id);
      if (p) {
        pending.delete(msg.id);
        clearTimeout(p.timer);
        p.resolve(msg);
      }
    }
  });
  worker.stderr.on('data', (d) => console.error('[sympy]', d.toString()));
  // 用 close 而非 exit:启动失败(ENOENT 等)时 exit 可能不触发,close 总会触发
  worker.on('close', (code) => {
    console.error('sympy worker exited, code =', code);
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      p.resolve({ id, ok: false, error: '分析服务异常退出' });
    }
    pending.clear();
    workerBuffer = '';
    worker = null;
    if (quitting || gaveUp) return;
    // 存活超过 10s 视为曾正常运行,重置计数;否则累计快速失败
    failCount = Date.now() - workerStartedAt > 10000 ? 1 : failCount + 1;
    if (failCount >= 3) {
      gaveUp = true;
      console.error('[sympy] 连续启动失败,已停止重启;符号分析功能不可用(其余功能不受影响)');
      pushCasStatus('unavailable');
      return;
    }
    setTimeout(startWorker, 1000); // 崩溃后自动重启
  });
}

function analyze(payload) {
  return new Promise((resolve) => {
    if (!worker) {
      resolve({ ok: false, error: '分析服务未就绪,请稍后重试' });
      return;
    }
    const id = nextId++;
    const timer = setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        // 超时即杀:卡死的 sympy 计算无法中断,杀掉后由 close 处理器以错误解决其余
        // pending 并 1s 后重启(存活 >10s 的 worker 被杀时 failCount 重置为 1)
        if (worker) worker.kill();
        resolve({ ok: false, error: '分析超时(表达式可能过于复杂),已重启符号服务' });
      }
    }, 15000);
    pending.set(id, { resolve, timer });
    try {
      worker.stdin.write(JSON.stringify({ ...payload, id }) + '\n');
    } catch (e) {
      clearTimeout(timer);
      pending.delete(id);
      resolve({ ok: false, error: String(e) });
    }
  });
}

ipcMain.handle('cas:analyze', (_e, payload) => analyze(payload));
// 渲染进程启动时主动查询一次当前 CAS 状态(此后由 'cas-status' 推送更新)
ipcMain.handle('cas:status', () => casStatus);
// 不可用后的手动恢复通道(如用户恢复被杀软删除的 python.exe):重置失败计数,
// 当前无存活 worker 则重新拉起;worker 已 ready 时 casStatus 即 'ready',直接返回
ipcMain.handle('cas:retry', () => {
  gaveUp = false;
  failCount = 0;
  if (!worker) startWorker();
  return casStatus;
});

// ---------- 应用信息(供「关于」;preload 经 sendSync 同步获取) ----------
let appInfo = { name: '函数图像绘制', version: '', description: '' };
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));
  appInfo = {
    name: pkg.name || appInfo.name,
    version: pkg.version || '',
    description: pkg.description || '',
  };
} catch { /* 读取失败保持占位值 */ }
ipcMain.on('app:info-sync', (e) => { e.returnValue = appInfo; });

// ---------- 窗口 ----------
let mainWindow = null;

// ---------- 原生应用菜单 ----------
// 自定义菜单项点击统一经 'menu-action' 通道转发给渲染进程,由 renderer.js 分发到既有按钮/函数
function sendMenuAction(id) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('menu-action', id);
  }
}

function buildMenu() {
  const item = (label, id, accelerator) => ({
    label, id, accelerator, click: () => sendMenuAction(id),
  });
  const template = [
    {
      label: '文件',
      submenu: [
        item('新建工作区', 'new'),
        item('打开…', 'open', 'CommandOrControl+O'),
        item('保存', 'save', 'CommandOrControl+S'),
        item('分享链接', 'share'),
        { type: 'separator' },
        item('导出 PNG', 'export-png', 'CommandOrControl+E'),
        item('导出 SVG', 'export-svg'),
        item('导出 PDF', 'export-pdf'),
        item('导出 HTML', 'export-html'),
        item('导出 Python', 'export-py'),
        { type: 'separator' },
        { role: 'quit', label: '退出' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        item('撤销', 'undo', 'CommandOrControl+Z'),
        item('重做', 'redo', 'CommandOrControl+Y'),
        { type: 'separator' },
        item('文本模式', 'text-mode'),
      ],
    },
    {
      label: '视图',
      submenu: [
        item('重置视图', 'reset-view'),
        { type: 'separator' },
        item('等轴', 'toggle-equal-aspect'),
        item('π 刻度', 'toggle-pi-ticks'),
        item('极坐标网格', 'toggle-polar-grid'),
        item('x 对数轴', 'toggle-log-x'),
        item('y 对数轴', 'toggle-log-y'),
        item('锁定视口', 'toggle-lock-view'),
        { type: 'separator' },
        item('明暗主题', 'toggle-theme'),
        { type: 'separator' },
        { role: 'toggleDevTools', label: '开发者工具', accelerator: 'F12' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        item('命令搜索…', 'command-palette', 'CommandOrControl+K'),
        item('使用手册', 'help', 'F1'),
        item('关于', 'about'),
      ],
    },
  ];
  return Menu.buildFromTemplate(template);
}

// 截图自检模式:使用临时 userData(避免锁占/权限问题);
// 某些环境下 GPU 合成异常导致 capturePage 失败(UnknownVizError),故用离屏渲染窗口
const SHOT_MODE = !!process.env.PLOTTER_SCREENSHOT;
if (SHOT_MODE) {
  app.setPath('userData', path.join(require('os').tmpdir(), 'function-plotter-shot'));
  app.commandLine.appendSwitch('enable-unsafe-swiftshader'); // 离屏软件 WebGL(3D 演示用)
}

// 任务栏分组 / 通知归属(与 electron-builder 的 appId 一致)
app.setAppUserModelId('com.fplotter.app');

// 单实例:重复启动时聚焦已有窗口(SHOT_MODE 使用独立 userData,锁互不影响)
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return;
  bootLog('whenReady');
  Menu.setApplicationMenu(buildMenu());
  const server = await createStaticServer();
  const port = server.address().port;
  bootLog(`static server listening :${port}`);

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    show: !SHOT_MODE,
    backgroundColor: '#1e1e2e',
    title: '函数图像绘制',
    webPreferences: {
      preload: path.join(ROOT, 'preload.js'),
      ...(SHOT_MODE ? { offscreen: true } : {}),
    },
  });
  const query = process.env.PLOTTER_QUERY || '';
  mainWindow.loadURL(`http://127.0.0.1:${port}/index.html${query}`);
  bootLog('loadURL');
  // worker 延迟启动:页面加载完成后再 spawn Python(sympy import 约 1s),
  // 避免与 Chromium 页面加载抢 CPU/磁盘;就绪后推送 cas-status
  mainWindow.webContents.on('did-finish-load', () => {
    bootLog('did-finish-load');
    startWorker();
  });
  mainWindow.webContents.on('console-message', (_e, _level, message, line, sourceId) => {
    console.log('[renderer]', message, `(${sourceId}:${line})`);
  });

  if (process.env.PLOTTER_DEVTOOLS) {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }
  // 开发辅助:设置 PLOTTER_SCREENSHOT=文件路径 时,加载后自动截图并退出
  if (process.env.PLOTTER_SCREENSHOT) {
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const img = await mainWindow.webContents.capturePage();
          fs.writeFileSync(process.env.PLOTTER_SCREENSHOT, img.toPNG());
          console.log('screenshot saved to', process.env.PLOTTER_SCREENSHOT);
        } catch (e) {
          console.error('screenshot failed:', e);
        }
        app.quit();
      }, 7000);
    });
  }
});

app.on('window-all-closed', () => {
  quitting = true; // 阻止 close 处理器再重启 worker
  if (worker) worker.kill();
  app.quit();
});
