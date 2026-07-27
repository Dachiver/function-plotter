// LaTeX → mathjs 表达式转换(纯逻辑,不依赖 DOM,可在 Node 中测试)
// 覆盖从网页/论文复制公式的常见场景:分式、根式、上下标、常见函数、希腊字母与关系符。
//
// 约定与取舍(均为机械转换,语义不改变;无法支持的一律保留反斜杠使整体判定失败):
//   \frac{a}{b} / \dfrac / \tfrac → ((a)/(b));\binom{n}{k} → combinations(n, k)
//   \sqrt{x} → sqrt(x);\sqrt[n]{x} → (x)^(1/(n))
//   ^{...} → ^(...);单字符 ^x 保持原样
//   \ln → log(mathjs 的 log 即自然对数);\log → log;\lg → log10
//   \log_{b}(x) → log(x, b)(mathjs 的 log 支持第二参数为底数)
//   \arcsin/\arccos/\arctan → asin/acos/atan(mathjs 命名)
//   \pi → pi;\theta → θ;其余小写希腊字母 → 拼写名(alpha、beta…)
//     (拼写名多为未识别符号,会在分类时报错,或恰好命中滑块参数名——可接受)
//   \cdot/\times → *;\pm → +(± 无对应语法,取正号);\le/\leq → <=;\ge/\geq → >=
//   \left( \right)(含 \[ \] \{ \})→ 普通括号;\{x>0\} → {x>0}(定义域语法保留)
//   下标:x_{1} → x1(仅当下标为单段字母数字且前接标识符字符,否则整个丢弃)
//   \sum/\int/\prod/\infty/\neq 等未支持命令:原样保留 → 返回 ok:false
//
// 返回 { text, changed, ok }:
//   输入不含可转换构造(无反斜杠命令、无 ^{ } 上标组)→ 原样返回 { changed:false, ok:true }
//   转换后不含反斜杠 → { text:转换结果, changed:是否有改动, ok:true }
//   转换后仍含反斜杠(有未支持命令)→ { text:原文, changed:false, ok:false }

// 单命令直接替换表(读取完命令名后无需参数)
const SIMPLE_CMDS = {
  sin: 'sin', cos: 'cos', tan: 'tan', sec: 'sec', csc: 'csc', cot: 'cot',
  arcsin: 'asin', arccos: 'acos', arctan: 'atan',
  sinh: 'sinh', cosh: 'cosh', tanh: 'tanh',
  ln: 'log', exp: 'exp', min: 'min', max: 'max',
  pi: 'pi', theta: 'θ',
  cdot: '*', times: '*', pm: '+',
  le: '<=', leq: '<=', ge: '>=', geq: '>=',
  left: '', right: '',
};

// 小写希腊字母 → 拼写名(\pi、\theta 在上表特判)
const GREEK_CMDS = {
  alpha: 'alpha', beta: 'beta', gamma: 'gamma', delta: 'delta',
  epsilon: 'epsilon', zeta: 'zeta', eta: 'eta', iota: 'iota', kappa: 'kappa',
  lambda: 'lambda', mu: 'mu', nu: 'nu', xi: 'xi', omicron: 'omicron',
  rho: 'rho', sigma: 'sigma', tau: 'tau', upsilon: 'upsilon',
  phi: 'phi', chi: 'chi', psi: 'psi', omega: 'omega',
};

/**
 * LaTeX 字符串 → mathjs 表达式。
 * @param {string} src 粘贴/输入的原始文本
 * @returns {{ text: string, changed: boolean, ok: boolean }}
 */
export function latexToExpr(src) {
  const original = String(src ?? '');
  const out = convert(original);
  if (out.includes('\\')) return { text: original, changed: false, ok: false };
  return { text: out, changed: out !== original, ok: true };
}

// 递归转换:扫描字符串,遇到 \命令、^、_ 就地处理,其余字符原样输出
function convert(s) {
  let out = '';
  let i = 0;
  const isLetter = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');

  // 读取一个命令参数:{…} 花括号组(可嵌套)、单个 \命令、或单个字符;返回转换后的文本
  function readArg() {
    while (s[i] === ' ') i++;
    if (s[i] === '{') return convert(readGroup());
    if (s[i] === '\\') {
      const start = i;
      i++;
      while (i < s.length && isLetter(s[i])) i++;
      return convert(s.slice(start, i));
    }
    if (i < s.length) { const ch = s[i]; i++; return ch; }
    return '';
  }

  // 读取平衡花括号组;s[i] 须为 '{';返回组内原文(未转换);\{ \} 不参与计数
  function readGroup() {
    i++; // 跳过 '{'
    let depth = 1;
    let inner = '';
    while (i < s.length && depth > 0) {
      const ch = s[i];
      if (ch === '\\' && (s[i + 1] === '{' || s[i + 1] === '}')) { inner += ch + s[i + 1]; i += 2; continue; }
      if (ch === '{') depth++;
      else if (ch === '}') { depth--; if (depth === 0) { i++; break; } }
      inner += ch;
      i++;
    }
    return inner;
  }

  // 读取平衡圆括号组(供 \log_{b}(x) 取参数);s[i] 须为 '(';返回组内原文
  function readParen() {
    i++; // 跳过 '('
    let depth = 1;
    let inner = '';
    while (i < s.length && depth > 0) {
      const ch = s[i];
      if (ch === '(') depth++;
      else if (ch === ')') { depth--; if (depth === 0) { i++; break; } }
      inner += ch;
      i++;
    }
    return inner;
  }

  // 跳过空格后返回当前字符(不推进)
  function peek() {
    let j = i;
    while (s[j] === ' ') j++;
    return j;
  }

  while (i < s.length) {
    const ch = s[i];
    if (ch === '\\') {
      i++;
      if (i >= s.length) { out += '\\'; break; }
      if (!isLetter(s[i])) {
        // 单字符命令:\{ \} → 花括号;\, \; \! \␣ 微调空格丢弃;\% → % 等其余保留字符本身
        const c = s[i];
        i++;
        if (c === '{') out += '{';
        else if (c === '}') out += '}';
        else if (c === ',' || c === ';' || c === '!' || c === ' ') { /* 丢弃 */ }
        else out += c;
        continue;
      }
      let name = '';
      while (i < s.length && isLetter(s[i])) { name += s[i]; i++; }
      if (name === 'frac' || name === 'dfrac' || name === 'tfrac') {
        const a = readArg();
        const b = readArg();
        out += `((${a})/(${b}))`;
      } else if (name === 'sqrt') {
        if (s[peek()] === '[') {
          i = peek() + 1;
          let n = '';
          while (i < s.length && s[i] !== ']') { n += s[i]; i++; }
          i++; // 跳过 ']'
          out += `(${readArg()})^(1/(${convert(n)}))`;
        } else {
          out += `sqrt(${readArg()})`;
        }
      } else if (name === 'binom') {
        const a = readArg();
        const b = readArg();
        out += `combinations(${a}, ${b})`;
      } else if (name === 'log' || name === 'lg') {
        const fname = name === 'lg' ? 'log10' : 'log';
        if (s[peek()] === '_') {
          // 带底数:\log_{2}(x) → log(x, 2);参数取圆括号组或单 token
          i = peek() + 1;
          const base = readArg();
          let arg = null;
          if (s[peek()] === '(') { i = peek(); arg = convert(readParen()); }
          else if (peek() < s.length) { i = peek(); arg = readArg(); }
          out += arg != null ? `${fname}(${arg}, ${base})` : fname;
        } else {
          out += fname;
        }
      } else if (Object.hasOwn(SIMPLE_CMDS, name)) {
        out += SIMPLE_CMDS[name];
      } else if (Object.hasOwn(GREEK_CMDS, name)) {
        out += GREEK_CMDS[name];
      } else {
        out += `\\${name}`; // 未支持命令:保留反斜杠,整体判定失败
      }
    } else if (ch === '^') {
      i++;
      if (s[i] === '{') out += `^(${convert(readGroup())})`;
      else out += '^'; // 单字符上标保持原样
    } else if (ch === '_') {
      i++;
      let sub = '';
      if (s[i] === '{') sub = convert(readGroup());
      else if (i < s.length) { sub = s[i]; i++; }
      // 仅当单段字母数字且前接标识符字符时合并(x_{1} → x1),否则丢弃
      if (/^[A-Za-z0-9]+$/.test(sub) && /[A-Za-z0-9_]$/.test(out)) out += sub;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}
