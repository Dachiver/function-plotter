// 表达式输入自动补全(纯逻辑,不依赖 DOM,可在 Node 中测试)

// 常用 mathjs 内置函数(绘图常用子集,均已核对存在于 mathjs;erf 等分布函数由
// DISTRIBUTION_NAMES 来源提供,不在此重复)
export const MATH_FUNCS = [
  'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2',
  'sinh', 'cosh', 'tanh', 'asinh', 'acosh', 'atanh',
  'sec', 'csc', 'cot', 'asec', 'acsc', 'acot',
  'sech', 'csch', 'coth', 'asech', 'acsch', 'acoth',
  'exp', 'expm1', 'log', 'log10', 'log2', 'log1p',
  'sqrt', 'cbrt', 'nthRoot', 'abs', 'sign',
  'floor', 'ceil', 'round', 'fix', 'min', 'max', 'mod', 'pow',
  'hypot', 'gcd', 'lcm', 'combinations', 'permutations', 'factorial',
  'gamma', 'zeta', 'norm', 'square', 'cube',
  're', 'im', 'arg', 'conj',
];

// 常量补全(接受时不补括号)
export const MATH_CONSTANTS = ['pi', 'e', 'θ'];

/**
 * 提取光标前的标识符前缀:字母/下划线/希腊字母(α–ω、θ)开头,后续可含数字。
 * 无匹配(光标前是运算符、括号、空白等)返回 ''。
 */
export function extractPrefix(textBeforeCaret) {
  const m = /[A-Za-z_θα-ω][A-Za-z0-9_θα-ω]*$/.exec(String(textBeforeCaret ?? ''));
  return m ? m[0] : '';
}

/**
 * 前缀补全:多来源合并、去重、排序(短的在前,同长字典序),截断到 cap 条。
 * @param {string} prefix 标识符前缀(空串 → 返回 [])
 * @param {string[][]} sources 名称来源数组的内置函数、分布函数、用户命名函数、滑块参数名等
 * @param {number} cap 最多返回条数
 */
export function suggestCompletions(prefix, sources, cap = 12) {
  if (!prefix) return [];
  const seen = new Set();
  const out = [];
  for (const list of sources) {
    if (!Array.isArray(list)) continue;
    for (const name of list) {
      if (typeof name !== 'string' || !name.startsWith(prefix) || seen.has(name)) continue;
      seen.add(name);
      out.push(name);
    }
  }
  out.sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));
  return out.slice(0, cap);
}
