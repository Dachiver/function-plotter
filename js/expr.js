// 表达式工具:类型识别、编译、求值(纯逻辑,不依赖 DOM,可在 Node 中测试)

import { injectDistributionFuncs, DISTRIBUTION_NAMES } from './distributions.js';

// mathjs 内置常量与保留名(不作为变量)
const CONSTANTS = new Set([
  'pi', 'PI', 'e', 'E', 'tau', 'phi', 'i',
  'Infinity', 'NaN', 'true', 'false', 'null', 'undefined',
  'LN2', 'LN10', 'LOG2E', 'LOG10E', 'SQRT1_2', 'SQRT2', 'version',
]);

// 递归收集表达式中的自由符号(跳过函数名)
function collectSymbols(node, out) {
  if (!node || typeof node !== 'object') return;
  if (node.isSymbolNode) {
    out.add(node.name);
    return;
  }
  if (node.isFunctionNode) {
    for (const a of node.args) collectSymbols(a, out);
    return;
  }
  if (node.isOperatorNode || node.isRelationalNode) {
    for (const a of node.args) collectSymbols(a, out);
    return;
  }
  if (node.isParenthesisNode) {
    collectSymbols(node.content, out);
    return;
  }
  // 兜底:遍历所有子节点
  for (const key of Object.keys(node)) {
    const v = node[key];
    if (v && typeof v === 'object' && v.isNode) collectSymbols(v, out);
    else if (Array.isArray(v)) {
      for (const item of v) if (item && item.isNode) collectSymbols(item, out);
    }
  }
}

export function freeVariables(parsed, paramNames) {
  const syms = new Set();
  collectSymbols(parsed, syms);
  for (const c of CONSTANTS) syms.delete(c);
  for (const p of paramNames) syms.delete(p);
  return syms;
}

// 递归收集表达式中调用的函数名(FunctionNode 的名字)
function collectFunctionNames(node, out) {
  if (!node || typeof node !== 'object') return;
  if (node.isFunctionNode) {
    const n = node.fn && node.fn.isSymbolNode
      ? node.fn.name
      : (typeof node.name === 'string' ? node.name : '');
    if (n) out.add(n);
    for (const a of node.args) collectFunctionNames(a, out);
    return;
  }
  if (node.isSymbolNode) return;
  if (node.isOperatorNode || node.isRelationalNode) {
    for (const a of node.args) collectFunctionNames(a, out);
    return;
  }
  if (node.isParenthesisNode) {
    collectFunctionNames(node.content, out);
    return;
  }
  for (const key of Object.keys(node)) {
    const v = node[key];
    if (v && typeof v === 'object' && v.isNode) collectFunctionNames(v, out);
    else if (Array.isArray(v)) {
      for (const item of v) if (item && item.isNode) collectFunctionNames(item, out);
    }
  }
}

// 校验函数调用名:必须是 mathjs 内置函数、绘图器内置函数(如分段 pw、分布函数)或用户已定义的命名函数
const PLOTTER_FUNCS = new Set(['pw', ...DISTRIBUTION_NAMES]); // pw(条件, 值, …, 默认值):分段函数;normalpdf 等见 js/distributions.js
export function validateFunctionNames(parsedList, definedFuncs) {
  const math = getMath();
  const used = new Set();
  for (const p of parsedList) collectFunctionNames(p, used);
  const bad = [...used].filter(
    (n) => !definedFuncs.includes(n) && !PLOTTER_FUNCS.has(n) && typeof math[n] !== 'function',
  );
  if (bad.length) return `未定义的函数:${bad.join(', ')}`;
  return null;
}

/** 找顶层(不在括号内)的不等号;返回 { index, op } 或 null */
function findTopLevelRel(text) {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (depth === 0 && (ch === '<' || ch === '>')) {
      return { index: i, op: text[i + 1] === '=' ? ch + '=' : ch };
    }
  }
  return null;
}

/** 按顶层分隔符切分(忽略括号内的分隔符) */
export function splitTopLevel(text, sep = ',') {
  const parts = [];
  let depth = 0;
  let cur = '';
  for (const ch of text) {
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    if (ch === sep && depth === 0) {
      parts.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  parts.push(cur);
  return parts.map((s) => s.trim());
}

// 全角符号 → 半角对照表(预处理用;键必须保持为真正的全角字符)
const FULLWIDTH_CHARS = {
  '（': '(', '）': ')', '，': ',', '：': ':', '。': '.',
};
// 上标数字 → 普通数字(预处理用)
const SUPERSCRIPT_DIGITS = { '¹': '1', '²': '2', '³': '3' };

/**
 * 输入预处理:把常见的"习惯写法"自动转成 mathjs 语法。
 * 返回 { text, fixes }:text 为转换后的表达式;fixes 为实际发生转换的中文说明数组(无转换为 [])。
 * 规则:**→^、ln(/arcsin(/arccos(/arctan( → log(/asin(/acos(/atan(、全角(),:,.→半角、
 * ×→*、÷→/、上标 ¹²³→^1/^2/^3、π→pi、√→sqrt(√x→sqrt(x)、√2→sqrt(2)、√(…)→sqrt(…))。
 * 合法输入原样通过(fixes 为空)。
 */
export function preprocessInput(text) {
  let out = String(text ?? '');
  const fixes = [];
  const rule = (next, fix) => { if (next !== out) { out = next; fixes.push(fix); } };

  // 全角符号先做,后续规则只认半角
  rule(out.replace(/[（），：。]/g, (ch) => FULLWIDTH_CHARS[ch]), '已自动将全角符号转为半角');
  rule(out.replace(/\*\*/g, '^'), '已自动将 ** 转为 ^');
  rule(out.replace(/×/g, '*'), '已自动将 × 转为 *');
  rule(out.replace(/÷/g, '/'), '已自动将 ÷ 转为 /');
  rule(out.replace(/[¹²³]/g, (ch) => `^${SUPERSCRIPT_DIGITS[ch]}`), '已自动将上标 ¹²³ 转为 ^1/^2/^3');
  rule(out.replace(/π/g, 'pi'), '已自动将 π 转为 pi');
  // √:跟 ( 直接转 sqrt;跟单个变量/数字补括号
  rule(out.replace(/√\s*(\(|[A-Za-z][A-Za-z0-9_]*|[0-9]+(?:\.[0-9]+)?)?/g,
    (m, tok) => (tok ? (tok === '(' ? 'sqrt(' : `sqrt(${tok})`) : 'sqrt')), '已自动将 √ 转为 sqrt');
  // 习惯函数名:仅当整体是函数调用(前面不是字母/下划线、后面跟括号)时转换,不误伤 log/aln 等
  rule(out.replace(/(?<![A-Za-z_])ln(?=\s*\()/g, 'log'), '已自动将 ln 转为 log(自然对数)');
  rule(out.replace(/(?<![A-Za-z_])arcsin(?=\s*\()/g, 'asin'), '已自动将 arcsin 转为 asin');
  rule(out.replace(/(?<![A-Za-z_])arccos(?=\s*\()/g, 'acos'), '已自动将 arccos 转为 acos');
  rule(out.replace(/(?<![A-Za-z_])arctan(?=\s*\()/g, 'atan'), '已自动将 arctan 转为 atan');

  return { text: out, fixes };
}

// 拼接拆分用的已知符号(变量、常量);可变参数在运行时追加
const CONCAT_ATOMS = ['theta', 'pi', 'tau', 'phi', 'x', 'y', 'z', 't', 'u', 'v', 'θ', 'e', 'E', 'i'];

// 尝试把符号拆成已知变量/常量/参数的拼接(如 xy→x·y、xpi→x·pi、thetax→theta·x);
// 拆不出(或整体本就是单个已知名)返回 null
function splitConcatSymbol(sym, paramNames) {
  const atoms = [...new Set([...CONCAT_ATOMS, ...paramNames.filter(Boolean)])]
    .sort((a, b) => b.length - a.length);
  const parts = [];
  let i = 0;
  while (i < sym.length) {
    const hit = atoms.find((a) => sym.startsWith(a, i));
    if (!hit) return null;
    parts.push(hit);
    i += hit.length;
  }
  return parts.length > 1 ? parts : null;
}

// 为"未识别的符号"错误追加针对性建议(返回 '' 或以 ; 开头的后缀):
// 能拆成已知符号拼接的 → 提示补 *;其余 → 引导到「参数与动画」面板添加可调参数
function unknownSymbolHint(symbols, paramNames) {
  const concat = [];
  let plain = 0;
  for (const s of symbols) {
    const parts = splitConcatSymbol(s, paramNames);
    if (parts) concat.push(parts.join('*'));
    else plain++;
  }
  const tips = [];
  if (concat.length) tips.push(`是否想写 ${concat.join('、')}(变量之间需要 *)`);
  if (plain) tips.push(`如果${plain > 1 ? '它们' : '它'}是可调参数,请在左侧「参数与动画」面板添加`);
  return tips.length ? `;${tips.join(';')}` : '';
}

/**
 * 识别表达式类型。
 * 返回 { type, lhs, rhs, ... } 或 { error }
 * type: explicit2d | explicit3d | implicit2d | implicit3d
 *     | parametric2d | parametric3d | parametricSurface
 *     | polar2d | inequality2d | point2d | point3d
 *     | vectorfield2d | vectorfield3d | contour2d | cobweb | namedFunc
 *     | complexmap(命名定义 f(z)=…,自变量恰为 z,按复变域着色绘图)
 * 附加字段:domains(定义域限制)、named(函数定义)、op(不等号)、coords/pointName(点)
 * @param {string[]} paramNames 可变参数名
 * @param {string[]} definedFuncs 已定义的命名函数名(供校验函数调用)
 */
export function classifyExpression(exprStr, paramNames = [], definedFuncs = []) {
  let text = (exprStr || '').trim();
  if (!text) return { error: '表达式为空' };
  const math = getMath();

  // 定义域限制:表达式中的 {x>0} 条件(可多个),先剥离再识别主体
  const domains = [];
  text = text.replace(/\{([^{}]+)\}/g, (m, c) => { domains.push(c.trim()); return ''; }).trim();
  if (!text) return { error: '表达式为空' };
  for (const d of domains) {
    const err = validateDomain(d, paramNames, definedFuncs);
    if (err) return { error: err };
  }
  const withDomains = (cls) => {
    if (!cls.error && domains.length) cls.domains = domains;
    return cls;
  };

  // 等值线 contour(f(x,y)) 或 contour(f(x,y), c1, c2, …):整体括号包装,须先于常规解析识别
  const cm = text.match(/^contour\s*\((.*)\)$/s);
  if (cm) return withDomains(classifyContour(cm[1], paramNames, definedFuncs));

  // 迭代蛛网图 iter(f(x), x0, n):整体括号包装,须先于常规解析识别
  const im = text.match(/^iter\s*\((.*)\)$/s);
  if (im) return withDomains(classifyIter(im[1], paramNames, definedFuncs));

  // 顶层逗号 → 参数方程(曲线用 t,曲面用 u、v)或向量场(两分量,用 x、y)
  const commaParts = splitTopLevel(text);
  if (commaParts.length > 1) return withDomains(classifyParametric(commaParts, paramNames, definedFuncs));

  // (a, b)/(a, b, c) 括号分量:含 x/y/z/t/u/v → 参数曲线/曲面或向量场;否则 → 点
  // 括号内须恰好 2 或 3 个顶层分量,否则(如 (x^2-2)/(x-1) 这类分式)走常规解析
  const bare = text.match(/^\((.*)\)$/s);
  if (bare) {
    const innerParts = splitTopLevel(bare[1]);
    if (innerParts.length === 2) {
      return withDomains(classifyPair(bare[1], paramNames, definedFuncs));
    }
    if (innerParts.length === 3) {
      return withDomains(classifyTriple(bare[1], paramNames, definedFuncs));
    }
  }

  // 不等式 → 区域着色
  const rel = findTopLevelRel(text);
  if (rel) return withDomains(classifyInequality(text, rel, paramNames, definedFuncs));

  const eq = text.indexOf('=');
  try {
    if (eq >= 0) {
      const lhs = text.slice(0, eq).trim();
      const rhs = text.slice(eq + 1).trim();
      if (!lhs || !rhs) return { error: '等号两侧不能为空' };
      if (rhs.includes('=')) return { error: '表达式中只能有一个等号' };

      // 命名点:P = (x, y) 或 P = (x, y, z)(括号内恰好 2/3 个分量才按点处理)
      const rhsPoint = rhs.match(/^\((.*)\)$/s);
      if (/^[A-Za-z][A-Za-z0-9_]*$/.test(lhs) && rhsPoint) {
        const nParts = splitTopLevel(rhsPoint[1]).length;
        if (nParts === 2 || nParts === 3) {
          return withDomains(classifyPoint(rhsPoint[1], lhs, paramNames, definedFuncs));
        }
      }
      // 函数定义:f(x) = …
      const defMatch = lhs.match(/^([A-Za-z][A-Za-z0-9_]*)\s*\(([^()]*)\)$/);
      if (defMatch) {
        return withDomains(classifyNamedFunc(defMatch[1], defMatch[2], rhs, paramNames, definedFuncs));
      }
      // 极坐标:r = f(θ)
      if (lhs === 'r') return withDomains(classifyPolar(rhs, paramNames, definedFuncs));

      const pl = math.parse(lhs);
      const pr = math.parse(rhs);
      const fnErr = validateFunctionNames([pl, pr], definedFuncs);
      if (fnErr) return { error: fnErr };
      const vars = new Set([...freeVariables(pl, paramNames), ...freeVariables(pr, paramNames)]);
      if (vars.has('θ') || vars.has('theta')) return { error: 'θ 仅用于极坐标方程(如 r=cos(3θ))' };
      const unknown = [...vars].filter((v) => !['x', 'y', 'z'].includes(v));
      if (unknown.length) return { error: `未识别的符号:${unknown.join(', ')}${unknownSymbolHint(unknown, paramNames)}` };
      if (vars.size === 0) return { error: '方程中至少需要变量 x 或 y' };
      if (vars.has('z')) return withDomains({ type: 'implicit3d', lhs, rhs });
      return withDomains({ type: 'implicit2d', lhs, rhs });
    }
    const parsed = math.parse(text);
    const fnErr = validateFunctionNames([parsed], definedFuncs);
    if (fnErr) return { error: fnErr };
    const vars = freeVariables(parsed, paramNames);
    if (vars.has('θ') || vars.has('theta')) return { error: 'θ 仅用于极坐标方程(如 r=cos(3θ))' };
    const unknown = [...vars].filter((v) => !['x', 'y', 'z'].includes(v));
    if (unknown.length) return { error: `未识别的符号:${unknown.join(', ')}${unknownSymbolHint(unknown, paramNames)}` };
    if (vars.has('z')) return { error: '变量 z 仅用于隐式方程(如 x^2+y^2+z^2=9)' };
    if (vars.has('y')) return withDomains({ type: 'explicit3d', lhs: text, rhs: null });
    return withDomains({ type: 'explicit2d', lhs: text, rhs: null });
  } catch (e) {
    return { error: `表达式无法解析:${e.message}` };
  }
}

// (a, b) 双分量括号输入:分量含 x/y/z/t/u/v 之一 → 交给参数/向量场分类;否则 → 点
function classifyPair(inner, paramNames, definedFuncs) {
  const parts = splitTopLevel(inner);
  const math = getMath();
  let parsedList = null;
  try {
    parsedList = parts.map((p) => math.parse(p));
  } catch {
    parsedList = null; // 解析失败交给 classifyPoint 统一报错
  }
  if (parsedList) {
    const vars = new Set();
    for (const p of parsedList) {
      for (const v of freeVariables(p, paramNames)) vars.add(v);
    }
    if (['x', 'y', 'z', 't', 'u', 'v'].some((s) => vars.has(s))) {
      return classifyParametric(parts, paramNames, definedFuncs);
    }
  }
  return classifyPoint(inner, null, paramNames, definedFuncs);
}

// (a, b, c) 三分量括号输入:分量含 x/y/z/t/u/v 之一 → 交给参数分类(曲线 t、曲面 u,v、向量场 x,y,z);否则 → 三维点
function classifyTriple(inner, paramNames, definedFuncs) {
  const parts = splitTopLevel(inner);
  const math = getMath();
  let parsedList = null;
  try {
    parsedList = parts.map((p) => math.parse(p));
  } catch {
    parsedList = null; // 解析失败交给 classifyPoint 统一报错
  }
  if (parsedList) {
    const vars = new Set();
    for (const p of parsedList) {
      for (const v of freeVariables(p, paramNames)) vars.add(v);
    }
    if (['x', 'y', 'z', 't', 'u', 'v'].some((s) => vars.has(s))) {
      return classifyParametric(parts, paramNames, definedFuncs);
    }
  }
  return classifyPoint(inner, null, paramNames, definedFuncs);
}

// 等值线 contour(f(x,y)) 或 contour(f(x,y), c1, c2, …):2D 等值线图
// 高度可省略(自动取漂亮等值)或为数值/精确形式/可变参数表达式;f 必须是含 x、y 的二元表达式
function classifyContour(inner, paramNames, definedFuncs) {
  const parts = splitTopLevel(inner);
  if (parts.some((p) => !p)) {
    return { error: 'contour 存在空的参数(用法:contour(f(x,y)) 或 contour(f(x,y), c1, c2, …))' };
  }
  const math = getMath();
  let parsedList;
  try {
    parsedList = parts.map((p) => math.parse(p));
  } catch (e) {
    return { error: `表达式无法解析:${e.message}` };
  }
  const fnErr = validateFunctionNames(parsedList, definedFuncs);
  if (fnErr) return { error: fnErr };
  const vars = freeVariables(parsedList[0], paramNames);
  if (vars.has('z')) return { error: '等值线是二维图形,表达式不能含变量 z' };
  if (vars.has('θ') || vars.has('theta')) return { error: 'θ 仅用于极坐标方程(如 r=cos(3θ))' };
  const unknown = [...vars].filter((v) => !['x', 'y'].includes(v));
  if (unknown.length) return { error: `未识别的符号:${unknown.join(', ')}${unknownSymbolHint(unknown, paramNames)}` };
  if (!vars.has('x') || !vars.has('y')) {
    return { error: '等值线 contour 需要同时含 x 和 y 的二元表达式,如 contour(x^2+y^2)' };
  }
  const levelTexts = parts.slice(1);
  for (let i = 0; i < levelTexts.length; i++) {
    const lv = freeVariables(parsedList[i + 1], paramNames);
    if (lv.size) {
      return { error: `等值线高度不能包含变量:${[...lv].join(', ')}(可用数值、精确形式或可变参数)` };
    }
  }
  return { type: 'contour2d', lhs: parts[0], levels: levelTexts.length ? levelTexts : null };
}

// 迭代蛛网图 iter(f(x), x0, n):一维映射 x_{n+1}=f(x_n) 的蛛网图
// f 为关于 x 的一元表达式(可调用已定义命名函数,如 iter(f(x), 0.5, 50));
// x0 为初值(数值/精确形式/可变参数,随滑块联动);n 为 1–1000 的整数(或取值为整数的可变参数)
function classifyIter(inner, paramNames, definedFuncs) {
  const parts = splitTopLevel(inner);
  if (parts.length !== 3 || parts.some((p) => !p)) {
    return { error: 'iter 的用法为 iter(f(x), x0, n):迭代函数、初值与迭代次数(如 iter(cos(x), 0.5, 50))' };
  }
  const math = getMath();
  let parsedList;
  try {
    parsedList = parts.map((p) => math.parse(p));
  } catch (e) {
    return { error: `表达式无法解析:${e.message}` };
  }
  const fnErr = validateFunctionNames(parsedList, definedFuncs);
  if (fnErr) return { error: fnErr };
  // 迭代函数:仅含 x 的一元表达式
  const fvars = freeVariables(parsedList[0], paramNames);
  if (fvars.has('θ') || fvars.has('theta')) return { error: 'θ 仅用于极坐标方程(如 r=cos(3θ))' };
  const bad = [...fvars].filter((v) => v !== 'x');
  if (bad.length) {
    return { error: `iter 的迭代函数只能是关于 x 的一元表达式;未识别:${bad.join(', ')}` };
  }
  if (!fvars.has('x')) return { error: 'iter 的迭代函数需要含变量 x,如 iter(cos(x), 0.5, 50)' };
  // x0 与 n:不能含变量(可用数值、精确形式或可变参数)
  const x0vars = freeVariables(parsedList[1], paramNames);
  if (x0vars.size) {
    return { error: `初值 x0 不能包含变量:${[...x0vars].join(', ')}(可用数值、精确形式或可变参数)` };
  }
  const nvars = freeVariables(parsedList[2], paramNames);
  if (nvars.size) {
    return { error: `迭代次数 n 不能包含变量:${[...nvars].join(', ')}(可用正整数或可变参数)` };
  }
  // 纯数值的 n 立即校验范围;含可变参数的留待求值时校验(超出范围按 1–1000 钳制)
  let nv = NaN;
  try { nv = Number(parsedList[2].evaluate({})); } catch { nv = NaN; }
  if (Number.isFinite(nv) && (!Number.isInteger(nv) || nv < 1 || nv > 1000)) {
    return { error: `迭代次数 n 须为 1 到 1000 的整数(收到:${parts[2]})` };
  }
  return { type: 'cobweb', lhs: parts[0], x0: parts[1], steps: parts[2] };
}

// 点:(x, y) 或 (x, y, z);坐标可为数值或含可变参数的表达式
function classifyPoint(inner, name, paramNames, definedFuncs) {
  const parts = splitTopLevel(inner);
  if (parts.length < 2 || parts.length > 3) {
    return { error: '点的格式为 (x, y) 或 (x, y, z)' };
  }
  if (parts.some((p) => !p)) return { error: '点坐标不能为空' };
  const math = getMath();
  let parsedList;
  try {
    parsedList = parts.map((p) => math.parse(p));
  } catch (e) {
    return { error: `点坐标无法解析:${e.message}` };
  }
  const fnErr = validateFunctionNames(parsedList, definedFuncs);
  if (fnErr) return { error: fnErr };
  for (const p of parsedList) {
    const vars = freeVariables(p, paramNames);
    if (vars.size) return { error: `点坐标不能包含变量:${[...vars].join(', ')}(可用可变参数)` };
  }
  return { type: parts.length === 3 ? 'point3d' : 'point2d', coords: parts, pointName: name };
}

// 不等式:lhs < rhs 区域着色(编译为 F=lhs-rhs,按符号填充)
function classifyInequality(text, rel, paramNames, definedFuncs) {
  const lhs = text.slice(0, rel.index).trim();
  const rhs = text.slice(rel.index + rel.op.length).trim();
  if (!lhs || !rhs) return { error: '不等号两侧不能为空' };
  if (findTopLevelRel(lhs) || findTopLevelRel(rhs)) {
    return { error: '一次只支持一个不等号(定义域请用 {x>0} 后缀)' };
  }
  const math = getMath();
  try {
    const pl = math.parse(lhs);
    const pr = math.parse(rhs);
    const fnErr = validateFunctionNames([pl, pr], definedFuncs);
    if (fnErr) return { error: fnErr };
    const vars = new Set([...freeVariables(pl, paramNames), ...freeVariables(pr, paramNames)]);
    if (vars.has('z')) return { error: '暂不支持三维不等式' };
    if (vars.has('θ') || vars.has('theta')) return { error: 'θ 仅用于极坐标方程(如 r=cos(3θ))' };
    const unknown = [...vars].filter((v) => !['x', 'y'].includes(v));
    if (unknown.length) return { error: `未识别的符号:${unknown.join(', ')}${unknownSymbolHint(unknown, paramNames)}` };
    if (vars.size === 0) return { error: '不等式中至少需要变量 x 或 y' };
    return { type: 'inequality2d', lhs, rhs, op: rel.op };
  } catch (e) {
    return { error: `表达式无法解析:${e.message}` };
  }
}

// 极坐标:r = f(θ);θ 或 theta 均可
function classifyPolar(rhs, paramNames, definedFuncs) {
  const math = getMath();
  try {
    const pr = math.parse(rhs);
    const fnErr = validateFunctionNames([pr], definedFuncs);
    if (fnErr) return { error: fnErr };
    const vars = freeVariables(pr, paramNames);
    const bad = [...vars].filter((v) => v !== 'θ' && v !== 'theta');
    if (bad.length) return { error: `极坐标方程 r=f(θ) 中请使用 θ;未识别:${bad.join(', ')}` };
    return { type: 'polar2d', lhs: rhs, rhs: null };
  } catch (e) {
    return { error: `表达式无法解析:${e.message}` };
  }
}

// 函数定义:f(x) = …;自变量恰为 x(或 x,y)时按显函数绘图,恰为 z 时按复变域着色绘图,否则仅注册定义
function classifyNamedFunc(name, argsText, body, paramNames, definedFuncs) {
  const math = getMath();
  if (CONSTANTS.has(name) || PLOTTER_FUNCS.has(name) || name === 'contour' || name === 'iter' || typeof math[name] !== 'undefined') {
    return { error: `"${name}" 与内置函数或常量重名,请换一个` };
  }
  if (paramNames.includes(name)) return { error: `"${name}" 已是可变参数名` };
  const args = argsText.split(',').map((s) => s.trim());
  if (args.some((a) => !/^[A-Za-z][A-Za-z0-9_]*$/.test(a))) {
    return { error: '函数自变量须为字母开头的标识符,如 f(x, y)' };
  }
  if (new Set(args).size !== args.length) return { error: '函数自变量不能重复' };
  let parsed;
  try {
    parsed = math.parse(body);
  } catch (e) {
    return { error: `函数体无法解析:${e.message}` };
  }
  // 函数体可引用此前已定义的命名函数(不含自身,避免递归)
  const fnErr = validateFunctionNames([parsed], definedFuncs.filter((n) => n !== name));
  if (fnErr) return { error: fnErr };
  const vars = freeVariables(parsed, paramNames);
  const bad = [...vars].filter((v) => !args.includes(v));
  if (bad.length) return { error: `函数体含未声明的符号:${bad.join(', ')}(须为自变量或可变参数)` };
  const plotType = args.join(',') === 'x' ? 'explicit2d'
    : args.join(',') === 'x,y' ? 'explicit3d'
    : args.join(',') === 'z' ? 'complexmap' : null;
  return { type: plotType || 'namedFunc', lhs: body, rhs: null, named: { name, args, body } };
}

// 校验定义域限制:单个不等式,变量限 x/y/z/t/u/v/θ
function validateDomain(cond, paramNames, definedFuncs) {
  if (!findTopLevelRel(cond)) return `定义域限制须为不等式,如 {x>0}(收到:${cond})`;
  const math = getMath();
  let parsed;
  try {
    parsed = math.parse(cond);
  } catch (e) {
    return `定义域无法解析:${e.message}`;
  }
  const fnErr = validateFunctionNames([parsed], definedFuncs);
  if (fnErr) return fnErr;
  const vars = freeVariables(parsed, paramNames);
  const bad = [...vars].filter((v) => !['x', 'y', 'z', 't', 'u', 'v', 'θ', 'theta'].includes(v));
  if (bad.length) return `定义域含未识别的符号:${bad.join(', ')}${unknownSymbolHint(bad, paramNames)}`;
  return null;
}

// 参数方程:2 分量 → 平面曲线(t)或向量场(x、y);3 分量 → 空间曲线(t)、参数曲面(u,v)或三维向量场(x、y、z)
// 分量可带 x=/y=/z= 前缀(全带或全不带)
function classifyParametric(rawParts, paramNames, definedFuncs) {
  if (rawParts.length > 3) return { error: '参数方程最多 3 个分量' };
  const roles = [];
  const parts = [];
  for (const p of rawParts) {
    const m = p.match(/^([xyz])\s*=\s*(.+)$/s);
    if (m) {
      roles.push(m[1]);
      parts.push(m[2].trim());
    } else {
      roles.push(null);
      parts.push(p);
    }
  }
  const withRole = roles.filter((r) => r !== null).length;
  if (withRole > 0 && withRole !== roles.length) {
    return { error: '请为全部分量添加 x=/y=/z= 前缀,或都不添加' };
  }
  if (withRole > 0) {
    const need = roles.length === 2 ? ['x', 'y'] : ['x', 'y', 'z'];
    if (roles.join(',') !== need.join(',')) {
      return { error: `分量前缀应依次为 ${need.join('、')}` };
    }
  }
  if (parts.some((p) => !p)) return { error: '存在空的分量表达式' };

  const math = getMath();
  let parsedList;
  try {
    parsedList = parts.map((p) => math.parse(p));
  } catch (e) {
    return { error: `表达式无法解析:${e.message}` };
  }
  const fnErr = validateFunctionNames(parsedList, definedFuncs);
  if (fnErr) return { error: fnErr };
  const vars = new Set();
  for (const p of parsedList) {
    for (const v of freeVariables(p, paramNames)) vars.add(v);
  }
  const hasT = vars.has('t');
  const hasU = vars.has('u');
  const hasV = vars.has('v');
  if (hasT && (hasU || hasV)) return { error: '曲线参数 t 与曲面参数 u、v 不能混用' };

  // 两分量且含 x/y(无 z)→ 平面向量场 (P(x,y), Q(x,y));与 t/u/v 混用则报错
  if (rawParts.length === 2 && (vars.has('x') || vars.has('y')) && !vars.has('z')) {
    if (hasT || hasU || hasV) {
      return { error: '分量中参数 t/u/v 与变量 x、y 不能混用(参数曲线统一用 t,向量场统一用 x、y)' };
    }
    const badVF = [...vars].filter((v) => v !== 'x' && v !== 'y');
    if (badVF.length) {
      return { error: `未识别的符号:${badVF.join(', ')}(向量场分量请用 x、y 或可变参数)` };
    }
    return { type: 'vectorfield2d', parts };
  }

  // 三分量且含 x/y/z → 空间向量场 (P,Q,R);与 t/u/v 混用则报错
  if (rawParts.length === 3 && (vars.has('x') || vars.has('y') || vars.has('z'))) {
    if (hasT || hasU || hasV) {
      return { error: '分量中参数 t/u/v 与变量 x、y、z 不能混用(曲线统一用 t,曲面用 u、v,向量场统一用 x、y、z)' };
    }
    const badVF = [...vars].filter((v) => !['x', 'y', 'z'].includes(v));
    if (badVF.length) {
      return { error: `未识别的符号:${badVF.join(', ')}(向量场分量请用 x、y、z 或可变参数)` };
    }
    return { type: 'vectorfield3d', parts };
  }

  const unknown = [...vars].filter((v) => !['t', 'u', 'v'].includes(v));
  if (unknown.length) {
    return { error: `未识别的符号:${unknown.join(', ')}(参数方程请用 t 或 u、v 作参数)` };
  }

  if (rawParts.length === 2) {
    if (hasU || hasV) return { error: '两分量参数方程是平面曲线,请使用参数 t' };
    return { type: 'parametric2d', parts };
  }
  if (hasT) return { type: 'parametric3d', parts };
  if (hasU || hasV) return { type: 'parametricSurface', parts };
  return { error: '三分量参数方程:曲线请用参数 t,曲面请用参数 u、v' };
}

// 懒加载 mathjs(浏览器中为全局 math;Node 测试中通过 setMath 注入)
let mathRef = null;
export function setMath(m) { mathRef = m; }
function getMath() {
  if (mathRef) return mathRef;
  if (typeof globalThis !== 'undefined' && globalThis.math) return globalThis.math;
  throw new Error('mathjs 未加载');
}

// 编译单个表达式;makeVars 把求值实参映射为作用域变量
function compileRaw(src, scope, makeVars) {
  const math = getMath();
  const compiled = math.compile(src);
  return function evaluate(...args) {
    try {
      const s = { ...scope, ...makeVars(...args) };
      const v = compiled.evaluate(s);
      if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
      if (v && typeof v === 'object' && 're' in v) {
        return Math.abs(v.im) < 1e-10 ? v.re : NaN;
      }
      return NaN;
    } catch {
      return NaN;
    }
  };
}

/** 编译为可求值函数 f(x, y, z),参数值由 scope 提供;结果非有限实数时返回 NaN。 */
export function compileFunction(lhs, rhs, scope) {
  const src = rhs != null ? `(${lhs})-(${rhs})` : `(${lhs})`;
  return compileRaw(src, scope, (a, b, c) => ({ x: a, y: b, z: c }));
}

/** 编译参数方程:曲线传 (t),曲面传 (u, v);返回 [分量值…]。 */
export function compileParametric(parts, scope) {
  const fns = parts.map((p) => compileRaw(p, scope, (a, b) => ({ t: a, u: a, v: b })));
  return function evaluate(a, b) {
    const out = new Array(fns.length);
    for (let i = 0; i < fns.length; i++) out[i] = fns[i](a, b);
    return out;
  };
}

/** 编译向量场 (P, Q),返回 (x, y) => [P, Q];分量非有限实数时为 NaN。 */
export function compileVectorField(parts, scope) {
  const fns = parts.map((p) => compileRaw(p, scope, (a, b) => ({ x: a, y: b })));
  return function evaluate(x, y) {
    return [fns[0](x, y), fns[1](x, y)];
  };
}

/** 编译三维向量场 (P, Q, R),返回 (x, y, z) => [P, Q, R];分量非有限实数时为 NaN。 */
export function compileVectorField3d(parts, scope) {
  const fns = parts.map((p) => compileRaw(p, scope, (a, b, c) => ({ x: a, y: b, z: c })));
  return function evaluate(x, y, z) {
    return [fns[0](x, y, z), fns[1](x, y, z), fns[2](x, y, z)];
  };
}

/** 编译极坐标方程 r=f(θ),返回 f(θ);θ 与 theta 两种写法都可用。 */
export function compilePolar(src, scope) {
  return compileRaw(src, scope, (th) => ({ 'θ': th, theta: th }));
}

/** 编译复变函数 f(z):返回 (re, im) => [re, im] | null。
 * 以 mathjs 复数求值(z = re+im·i);mathjs 结果为实数时视为 [v, 0],
 * 结果为复数取 [re, im];非有限值(如 1/z 在 z=0)或不支持的类型 → null。
 */
export function compileComplex(body, scope) {
  const math = getMath();
  const compiled = math.compile(body);
  return function evaluate(re, im) {
    try {
      const s = { ...scope, z: math.complex(re, im) };
      const v = compiled.evaluate(s);
      let r;
      let i;
      if (typeof v === 'number') { r = v; i = 0; }
      else if (v && typeof v === 'object' && 're' in v) { r = v.re; i = v.im; }
      else return null; // 布尔/矩阵等非复数结果
      if (!Number.isFinite(r) || !Number.isFinite(i)) return null;
      return [r, i];
    } catch {
      return null;
    }
  };
}

/**
 * 复变函数 f(z) 的模曲面(解析景观)表达式:|f(z)| 投到 3D 显式曲面。
 * 把函数体中独立的 z 文本替换为 ((x)+(y)*i)(词边界感知,不动标识符内的字母),
 * mathjs 以复数求值中间过程,abs 取模后即为实值 z=|f(x+iy)|,分类为 explicit3d。
 */
export function complexLandscapeExpr(body) {
  return `abs((${String(body).replace(/\bz\b/g, '((x)+(y)*i)')}))`;
}

/** 编译点坐标,返回 () => [x, y] 或 [x, y, z];坐标可为含可变参数的表达式,随参数联动。 */
export function compilePoint(coords, scope) {
  const fns = coords.map((c) => compileRaw(c, scope, () => ({})));
  return () => fns.map((f) => f());
}

/**
 * 截面投影:把 z=f(x,y) 的表达式沿平面 axis=value 投到 2D(纯逻辑,可在 Node 中测试)。
 * axis 为 'x' 或 'y':固定该变量为 valueText,另一变量改名为 x,返回 2D 显式表达式;
 * axis 为 'z':返回隐式方程 `lhs = (valueText)`(即等高线)。
 * valueText 加括号保护,可为参数名(保持符号)或精确形式(如 sqrt(2))。
 */
export function projectTo2D(lhs, axis, valueText) {
  if (axis === 'z') return `${lhs} = (${valueText})`;
  const math = getMath();
  const node = math.parse(lhs);
  const val = math.parse(`(${valueText})`);
  const free = axis === 'x' ? 'y' : 'x';
  const out = node.transform((n) => {
    if (!n.isSymbolNode) return n;
    if (n.name === axis) return val.cloneDeep();
    if (n.name === free) return new math.SymbolNode('x');
    return n;
  });
  return out.toString();
}

/** 编译定义域限制,返回 (vars) => boolean;vars 如 { x, y, t, θ }。 */
export function compileDomain(conds, scope) {
  const math = getMath();
  const compiledList = conds.map((c) => math.compile(c));
  return function test(vars) {
    try {
      const s = { ...scope, ...vars };
      for (const c of compiledList) if (c.evaluate(s) !== true) return false;
      return true;
    } catch {
      return false;
    }
  };
}

/**
 * 注册命名函数到共享作用域,供其他表达式调用(如 f(x)=x^2 之后用 f(x-1)+2)。
 * 求值时把自变量映射到函数体内的局部变量。
 */
export function defineNamedFunction(named, scope) {
  const math = getMath();
  const compiled = math.compile(named.body);
  scope[named.name] = (...vals) => {
    const local = { ...scope };
    for (let i = 0; i < named.args.length; i++) local[named.args[i]] = vals[i];
    try {
      const v = compiled.evaluate(local);
      if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
      if (v && typeof v === 'object' && 're' in v) {
        return Math.abs(v.im) < 1e-10 ? v.re : NaN;
      }
      return NaN;
    } catch {
      return NaN;
    }
  };
}

/**
 * 表达式 → LaTeX(纯逻辑,不依赖 DOM,可在 Node 中测试)。
 * 按类型组织数学形式:显式 y=/z=、隐式与不等式保留关系符、参数方程 cases、
 * 极坐标 r=、点 \left(x, y\right)、向量场 \left(P, Q\right)、命名函数 f(x)=…。
 * {domain} 后缀直接剥离;mathjs toTex 失败时回退原始字符串。
 * @param {string} exprString 原始表达式
 * @param {string} type classifyExpression 的类型
 * @param {object} math mathjs 实例(浏览器 window.math;Node 测试注入)
 */
export function exprToTeX(exprString, type, math) {
  try {
    const body = String(exprString || '').replace(/\{[^{}]+\}/g, '').trim();
    if (!body) throw new Error('empty');
    const tex = (s) => math.parse(s).toTex().replace(/θ/g, '\\theta');
    // 拆分顶层分量;整体被一对括号包住且内部为多分量时去掉外层括号
    const partsOf = (n) => {
      let parts = splitTopLevel(body);
      if (parts.length === 1) {
        const m = body.match(/^\((.*)\)$/s);
        if (m) parts = splitTopLevel(m[1]);
      }
      if (parts.length !== n) return null;
      return parts.map((p) => p.replace(/^[xyz]\s*=\s*/s, '').trim());
    };
    // 命名函数定义:f(x) = …
    const def = body.match(/^([A-Za-z][A-Za-z0-9_]*)\s*\(([^()]*)\)\s*=\s*(.+)$/s);
    if (def) {
      const args = splitTopLevel(def[2]).map(tex).join(',\\; ');
      return `${def[1]}\\left(${args}\\right) = ${tex(def[3])}`;
    }
    switch (type) {
      case 'explicit2d': return `y = ${tex(body)}`;
      case 'cobweb': {
        const m = body.match(/^iter\s*\((.*)\)$/s);
        const parts = m ? splitTopLevel(m[1]) : null;
        if (!parts || parts.length !== 3) break;
        return `x_{n+1} = ${tex(parts[0])},\\; x_0 = ${tex(parts[1])}`;
      }
      case 'explicit3d': return `z = ${tex(body)}`;
      case 'implicit2d':
      case 'implicit3d':
      case 'inequality2d': {
        const rel = findTopLevelRel(body);
        if (rel) {
          const opTex = { '<': '<', '>': '>', '<=': '\\leq', '>=': '\\geq' }[rel.op];
          return `${tex(body.slice(0, rel.index))} ${opTex} ${tex(body.slice(rel.index + rel.op.length))}`;
        }
        const eq = body.indexOf('=');
        if (eq > 0) return `${tex(body.slice(0, eq))} = ${tex(body.slice(eq + 1))}`;
        return tex(body);
      }
      case 'polar2d': {
        const eq = body.indexOf('=');
        return `r = ${tex(eq > 0 ? body.slice(eq + 1) : body)}`;
      }
      case 'parametric2d': {
        const parts = partsOf(2);
        if (!parts) break;
        return `\\begin{cases} x = ${tex(parts[0])} \\\\ y = ${tex(parts[1])} \\end{cases}`;
      }
      case 'parametric3d':
      case 'parametricSurface': {
        const parts = partsOf(3);
        if (!parts) break;
        return `\\begin{cases} x = ${tex(parts[0])} \\\\ y = ${tex(parts[1])} \\\\ z = ${tex(parts[2])} \\end{cases}`;
      }
      case 'point2d':
      case 'point3d': {
        const m = body.match(/^(?:([A-Za-z][A-Za-z0-9_]*)\s*=\s*)?\((.*)\)$/s);
        if (!m) break;
        const coords = splitTopLevel(m[2]).map(tex).join(',\\; ');
        return `${m[1] ? `${m[1]} = ` : ''}\\left(${coords}\\right)`;
      }
      case 'vectorfield2d': {
        const parts = partsOf(2);
        if (!parts) break;
        return `\\left(${tex(parts[0])},\\; ${tex(parts[1])}\\right)`;
      }
      case 'vectorfield3d': {
        const parts = partsOf(3);
        if (!parts) break;
        return `\\left(${tex(parts[0])},\\; ${tex(parts[1])},\\; ${tex(parts[2])}\\right)`;
      }
      default: return tex(body);
    }
    return tex(body);
  } catch {
    return exprString; // 转换失败回退原文
  }
}

/**
 * 注入绘图器内置函数到作用域(分段函数 pw 与概率分布函数 erf/normalpdf/…)。
 * 用法:pw(条件1, 值1, 条件2, 值2, …, 默认值);无默认值时不满足任何条件返回 NaN。
 */
export function injectPlotterFuncs(scope) {
  scope.pw = (...args) => {
    for (let i = 0; i + 1 < args.length; i += 2) {
      if (args[i] === true) {
        return typeof args[i + 1] === 'number' && Number.isFinite(args[i + 1]) ? args[i + 1] : NaN;
      }
    }
    if (args.length % 2 === 1) {
      const def = args[args.length - 1];
      return typeof def === 'number' && Number.isFinite(def) ? def : NaN;
    }
    return NaN;
  };
  injectDistributionFuncs(scope); // erf/normalpdf/normalcdf/binompdf/poissonpdf/tpdf/tcdf/chisqpdf 等
}
