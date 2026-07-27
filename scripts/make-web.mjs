// 生成在线版静态站点 web-dist/:根目录=落地页,app/=应用(浏览器可直接打开,无 Python 后端)。
// 用法:node scripts/make-web.mjs [仓库URL]  例:node scripts/make-web.mjs https://gitee.com/user/repo
// 仓库 URL 用于落地页「下载 Windows 版」按钮;缺省保留 __GITEE_REPO__ 占位,发布前替换。
// 输出原样拷入 pages 分支即完成 Gitee Pages 部署(见 docs/发布说明.md)。
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'web-dist');
const APP = join(OUT, 'app');
const REPO = (process.argv[2] || '__GITEE_REPO__').replace(/\/+$/, '');

// ---------- 1. 清空并重建输出目录 ----------
rmSync(OUT, { recursive: true, force: true });
mkdirSync(APP, { recursive: true });

// ---------- 2. 拷贝应用文件 ----------
cpSync(join(ROOT, 'js'), join(APP, 'js'), { recursive: true });
cpSync(join(ROOT, 'style.css'), join(APP, 'style.css'));
const NM = [
  'katex/dist/katex.min.css',
  'katex/dist/katex.min.js',
  'katex/dist/fonts',
  'mathjs/lib/browser/math.js',
  'three/build/three.module.js',
  'three/build/three.core.js',
];
for (const rel of NM) cpSync(join(ROOT, 'node_modules', rel), join(APP, 'node_modules', rel), { recursive: true });

// ---------- 3. 生成 app/index.html(注入 webshim、标题加「在线版」) ----------
let appHtml = readFileSync(join(ROOT, 'index.html'), 'utf8');
const RENDERER_TAG = '<script type="module" src="./js/renderer.js"></script>';
if (!appHtml.includes(RENDERER_TAG)) throw new Error('未找到 renderer.js 引用,index.html 结构已变化?');
appHtml = appHtml.replace(RENDERER_TAG, `<script src="./js/webshim.js"></script>\n  ${RENDERER_TAG}`);
appHtml = appHtml.replace(/<title>([^<]*)<\/title>/, '<title>$1 · 在线版</title>');
writeFileSync(join(APP, 'index.html'), appHtml);

// ---------- 4. 拷贝截图素材 ----------
if (existsSync(join(ROOT, 'docs', 'images'))) {
  cpSync(join(ROOT, 'docs', 'images'), join(OUT, 'images'), { recursive: true });
}

// ---------- 5. 生成落地页 ----------
const landing = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Dachiver — 2D/3D 函数图像绘制与分析</title>
<style>
  :root { --bg:#1e1e2e; --panel:#2a2a3d; --text:#e4e4ef; --muted:#9a9ab0; --accent:#4fc3f7; --accent2:#2b93c7; }
  * { box-sizing:border-box; margin:0; padding:0; }
  body { background:var(--bg); color:var(--text); font-family:"Segoe UI","Microsoft YaHei",sans-serif; line-height:1.7; }
  .wrap { max-width:920px; margin:0 auto; padding:48px 20px 64px; }
  h1 { font-size:34px; margin-bottom:8px; }
  .sub { color:var(--muted); font-size:16px; margin-bottom:32px; }
  .cta { display:flex; gap:16px; flex-wrap:wrap; margin:28px 0 40px; }
  .cta a { display:inline-block; padding:14px 32px; border-radius:8px; font-size:17px; text-decoration:none; font-weight:600; }
  .cta .online { background:var(--accent2); color:#fff; }
  .cta .download { background:transparent; color:var(--accent); border:1px solid var(--accent); }
  .panel { background:var(--panel); border-radius:10px; padding:20px 24px; margin:18px 0; }
  .panel h2 { font-size:18px; margin-bottom:10px; color:var(--accent); }
  .panel ul { padding-left:22px; }
  .shots { display:grid; grid-template-columns:1fr 1fr; gap:14px; margin:18px 0; }
  .shots img { width:100%; border-radius:8px; border:1px solid #3a3a50; }
  .note { color:var(--muted); font-size:14px; }
  footer { margin-top:40px; color:var(--muted); font-size:14px; }
  footer a { color:var(--accent); }
  @media (max-width:720px) { .shots { grid-template-columns:1fr; } h1 { font-size:26px; } }
</style>
</head>
<body>
<div class="wrap">
  <h1>Dachiver</h1>
  <p class="sub">2D/3D 函数图像绘制与分析:显式/隐式/参数/极坐标曲线与曲面、精确符号分析、数据拟合,免费开源。</p>
  <div class="cta">
    <a class="online" href="./app/">🚀 在线使用(免安装)</a>
    <a class="download" href="${REPO}/releases">⬇ 下载 Windows 桌面版</a>
  </div>
  <div class="shots">
    <img src="./images/screenshot-welcome.png" alt="2D 绘图与内置手册">
    <img src="./images/screenshot-3d.png" alt="3D 曲面绘制">
  </div>
  <div class="panel">
    <h2>功能一览</h2>
    <ul>
      <li>显式 / 隐式 / 参数 / 极坐标曲线,3D 显式与隐式曲面、参数曲面、向量场、复变域着色、蛛网图</li>
      <li>不等式区域、交点、切线 / 切平面、积分、弧长、旋转体体积、泰勒展开、黎曼和</li>
      <li>滑杆参数动画,可录制 WebM / GIF / 帧序列</li>
      <li>数据拟合(线性 / 二次 / 非线性 LM)、直方图、图片数字化取点、统计分布</li>
      <li>导出 PNG / SVG / PDF / HTML 报告 / matplotlib 脚本,分享链接一键还原场景</li>
    </ul>
  </div>
  <div class="panel">
    <h2>在线版与桌面版的区别</h2>
    <p>在线版包含全部绘图、动画、拟合与导出功能;<b>符号计算(分析 / CAS:精确零点、极值、渐近线、分步求导积分等)仅在桌面版提供</b>(依赖内嵌 Python SymPy)。桌面版免费、免安装 Python,解压即用。</p>
  </div>
  <p class="note">桌面版下载:Release 页面提供安装包(约 128MB,内嵌 Python 运行时,无需任何依赖)。若下载为多个分卷,下载全部后用 <code>copy /b part1+part2 setup.exe</code> 合并。</p>
  <footer>
    开源项目 · 仓库与更新:<a href="${REPO}">${REPO}</a> · 桌面版支持 Windows 64 位
  </footer>
</div>
</body>
</html>
`;
writeFileSync(join(OUT, 'index.html'), landing);

// ---------- 6. 引用完整性自检:落地页与 app 页引用的每个文件都必须存在 ----------
const missing = [];
const checkRefs = (html, base, label) => {
  for (const m of html.matchAll(/(?:src|href)="(\.[^"]+)"/g)) {
    const p = resolve(base, m[1]);
    if (!existsSync(p)) missing.push(`${label}: ${m[1]}`);
  }
  for (const m of html.matchAll(/"(\.\/node_modules\/[^"]+)"/g)) {
    const p = resolve(base, m[1]);
    if (!existsSync(p)) missing.push(`${label} (importmap): ${m[1]}`);
  }
};
checkRefs(appHtml, APP, 'app/index.html');
checkRefs(landing, OUT, 'index.html');
// katex 字体目录必须非空(css 内部相对引用 fonts/)
const fontsDir = join(APP, 'node_modules', 'katex', 'dist', 'fonts');
if (!existsSync(fontsDir) || readdirSync(fontsDir).length === 0) missing.push('katex fonts 目录缺失或为空');
if (missing.length) {
  console.error('✗ 引用完整性检查失败:\n  ' + missing.join('\n  '));
  process.exit(1);
}
console.log(`✓ web-dist 生成完成(仓库 URL: ${REPO})`);
console.log('  根目录 = 落地页,app/ = 在线版应用;本地预览: npx serve web-dist');
