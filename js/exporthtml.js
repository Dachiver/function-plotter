// 自包含 HTML 报告导出(纯逻辑,不依赖 DOM,可在 Node 中测试):
// 内嵌图像(2D SVG / 3D PNG dataURL)+ KaTeX(CDN)渲染公式 + 可导入恢复的状态 JSON。

// 类型 → 徽章文字(与 renderer.js TYPE_BADGE 保持一致;renderer 依赖 DOM 无法复用,此处另存一份)
const TYPE_LABEL = {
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

// HTML 文本/属性转义:< > & " ' 全部转义;stateJSON 中的 </script> 因此无法逃逸出 <pre>
function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// 数值格式化(10 位有效数字,去多余零;与 exportpy.js fmtNum 同规则)
function fmtNum(v) {
  return Number.isFinite(v) ? String(Number(v.toPrecision(10))) : String(v ?? '');
}

const KATEX_CSS = 'https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css';
const KATEX_JS = 'https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.js';

/**
 * 生成自包含 HTML 报告字符串。
 * @param {object} opts
 * @param {string} opts.title 页面标题
 * @param {string|null} opts.svg2d 2D 视图 SVG 字符串(内联;为本应用生成,可信)
 * @param {string|null} opts.png3dDataURL 3D 视图 PNG dataURL(无 SVG 时以 <img> 内嵌)
 * @param {Array<{expr:string, tex:string, type:string, visible?:boolean}>} opts.functions
 *        tex 为调用方用 exprToTeX 预渲染的 LaTeX;页面起始显示 expr 源码,KaTeX 可用时替换为排版结果
 * @param {Array<{name:string, value:number}>} opts.params 拖动参数当前值
 * @param {string} opts.stateJSON collectState() 的 JSON(置于折叠 <details> 内,可导入应用恢复)
 * @param {string} opts.date 生成时间文本
 * @returns {string} 完整 HTML 文档
 */
export function buildStandaloneHTML({ title, svg2d, png3dDataURL, functions, params, stateJSON, date }) {
  const L = [];
  L.push('<!DOCTYPE html>');
  L.push('<html lang="zh-CN">');
  L.push('<head>');
  L.push('<meta charset="UTF-8">');
  L.push('<meta name="viewport" content="width=device-width, initial-scale=1">');
  L.push(`<title>${escapeHtml(title)}</title>`);
  L.push(`<link rel="stylesheet" href="${KATEX_CSS}">`);
  L.push(`<script src="${KATEX_JS}"></scr` + 'ipt>');
  L.push('<style>');
  L.push('body{margin:0;font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;background:#f6f7f9;color:#24292f;line-height:1.6}');
  L.push('.wrap{max-width:900px;margin:0 auto;padding:24px 16px 48px}');
  L.push('header.page h1{margin:0 0 4px;font-size:22px}');
  L.push('.meta{margin:0 0 20px;color:#666;font-size:13px}');
  L.push('.figure{background:#fff;border:1px solid #ddd;border-radius:8px;padding:12px;margin-bottom:20px;text-align:center;overflow:auto}');
  L.push('.figure svg,.figure img{max-width:100%;height:auto}');
  L.push('h2{font-size:16px;margin:20px 0 8px}');
  L.push('table{border-collapse:collapse;width:100%;background:#fff;border:1px solid #ddd;border-radius:8px;overflow:hidden}');
  L.push('th,td{border-bottom:1px solid #eee;padding:8px 12px;text-align:left;font-size:14px;vertical-align:middle}');
  L.push('th{background:#f0f1f4;font-weight:600}');
  L.push('tr:last-child td{border-bottom:none}');
  L.push('tr.is-hidden td{opacity:.45}');
  L.push('.badge{display:inline-block;padding:1px 8px;border-radius:10px;background:#e3ecff;color:#345;font-size:12px;white-space:nowrap}');
  L.push('details.state{margin-top:20px;background:#fff;border:1px solid #ddd;border-radius:8px;padding:10px 14px}');
  L.push('details.state summary{cursor:pointer;font-weight:600}');
  L.push('.hint{color:#666;font-size:13px}');
  L.push('details.state pre{background:#f6f8fa;border:1px solid #e5e7eb;border-radius:6px;padding:10px;overflow:auto;font-size:12px;white-space:pre-wrap;word-break:break-all;max-height:320px}');
  L.push('footer{margin-top:28px;color:#888;font-size:12px}');
  L.push('</style>');
  L.push('</head>');
  L.push('<body>');
  L.push('<main class="wrap">');
  L.push('<header class="page">');
  L.push(`<h1>${escapeHtml(title)}</h1>`);
  L.push(`<p class="meta">生成时间:${escapeHtml(date)} · ƒ Dachiver</p>`);
  L.push('</header>');

  if (svg2d) {
    L.push('<section class="figure">');
    L.push(svg2d); // 应用内 _buildScene 生成的可信 SVG,内联保留矢量
    L.push('</section>');
  } else if (png3dDataURL) {
    L.push('<section class="figure">');
    L.push(`<img src="${escapeHtml(png3dDataURL)}" alt="3D 函数图像">`);
    L.push('</section>');
  }

  const fns = functions || [];
  if (fns.length) {
    L.push('<section>');
    L.push('<h2>函数列表</h2>');
    L.push('<table>');
    L.push('<tr><th style="width:90px">类型</th><th>表达式</th></tr>');
    for (const f of fns) {
      if (!f || typeof f.expr !== 'string') continue;
      const label = TYPE_LABEL[f.type] || f.type || '';
      const hidden = f.visible === false;
      L.push(`<tr${hidden ? ' class="is-hidden"' : ''}>`
        + `<td><span class="badge">${escapeHtml(label)}</span>${hidden ? ' <span class="hint">已隐藏</span>' : ''}</td>`
        // 起始内容为表达式源码;KaTeX 可用时按 data-tex 渲染替换,不可用时保留源码
        + `<td><span class="tex" data-tex="${escapeHtml(f.tex ?? f.expr)}">${escapeHtml(f.expr)}</span></td>`
        + '</tr>');
    }
    L.push('</table>');
    L.push('</section>');
  }

  const ps = params || [];
  if (ps.length) {
    L.push('<section>');
    L.push('<h2>参数</h2>');
    L.push('<table>');
    L.push('<tr><th>参数</th><th>当前值</th></tr>');
    for (const p of ps) {
      if (!p || typeof p.name !== 'string') continue;
      L.push(`<tr><td>${escapeHtml(p.name)}</td><td>${escapeHtml(fmtNum(p.value))}</td></tr>`);
    }
    L.push('</table>');
    L.push('</section>');
  }

  L.push('<details class="state">');
  L.push('<summary>场景状态(JSON,可导入应用恢复)</summary>');
  L.push('<p class="hint">恢复方法:复制下方 JSON 全文并保存为 .json 文件,然后在应用中点击「加载」按钮(Ctrl+O)选择该文件导入。</p>');
  L.push(`<pre>${escapeHtml(stateJSON)}</pre>`);
  L.push('</details>');

  L.push('<footer>本页面为自包含导出文件;公式由 KaTeX(CDN)排版,需联网,无网络时显示表达式源码。</footer>');
  L.push('</main>');
  // KaTeX 逐个渲染 .tex 元素;CDN 不可达(typeof katex === 'undefined')或渲染出错时保留源码文本
  L.push('<script>');
  L.push('try {');
  L.push("  if (typeof katex !== 'undefined') {");
  L.push("    document.querySelectorAll('.tex').forEach(function (el) {");
  L.push("      katex.render(el.getAttribute('data-tex') || el.textContent, el, { throwOnError: false });");
  L.push('    });');
  L.push('  }');
  L.push('} catch (e) { /* 保留表达式源码 */ }');
  L.push('</scr' + 'ipt>');
  L.push('</body>');
  L.push('</html>');
  return L.join('\n') + '\n';
}
