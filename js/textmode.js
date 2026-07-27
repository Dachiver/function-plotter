// 文本模式:函数列表 ⇄ 纯文本 的序列化/解析(纯逻辑,不依赖 DOM,可在 Node 中测试)
// 格式:每行一个表达式;行首 # 表示该函数隐藏(如 `# sin(x)`);空行忽略

/**
 * 函数列表 → 文本(每行一个表达式,隐藏函数加 `# ` 前缀)。
 * list 元素需含 expr 与 visible 字段。
 */
export function functionsToText(list) {
  return list.map((f) => (f.visible ? '' : '# ') + f.expr).join('\n');
}

/**
 * 文本 → 条目列表。
 * @param {string} text 文本框内容
 * @param {(expr: string) => (string|null)} [validate] 可选校验器:返回错误消息或 null
 * @returns {{ entries: Array<{expr: string, hidden: boolean}>, errors: Array<{line: number, message: string}> }}
 * entries 仅含通过校验的行;errors 的 line 为原文 1 起始行号(空行也计入)
 */
export function textToFunctions(text, validate) {
  const entries = [];
  const errors = [];
  String(text ?? '').split('\n').forEach((raw, i) => {
    let line = raw.trim();
    if (!line) return; // 空行忽略
    let hidden = false;
    if (line.startsWith('#')) {
      hidden = true;
      line = line.slice(1).trim();
      if (!line) return; // 仅标记符也视为空行
    }
    if (validate) {
      const message = validate(line);
      if (message) {
        errors.push({ line: i + 1, message });
        return;
      }
    }
    entries.push({ expr: line, hidden });
  });
  return { entries, errors };
}
