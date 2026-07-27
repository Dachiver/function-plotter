// CSV/分隔文本解析:纯逻辑、无 DOM 依赖(可在 node 中直接测试)
// parseCSV(text) → { columns: [{ name, values: number[] }], rows, warnings: string[] }

const MAX_CELLS = 1e6; // 单元格硬上限,超出截断并告警

// 拆分一行为单元格;delim 为 ',' / ';' / '\t' / 'ws'(空白连续)。
// 支持双引号包裹的单元格(引号内可含分隔符,'""' 表示字面引号)。
function splitRow(line, delim) {
  const cells = [];
  let cur = '';
  let inQ = false;
  const isDelim = (ch) => (delim === 'ws' ? /\s/.test(ch) : ch === delim);
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; }
        else inQ = false;
      } else cur += ch;
    } else if (ch === '"') {
      inQ = true;
    } else if (isDelim(ch)) {
      cells.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  if (delim === 'ws') return cells.map((c) => c.trim()).filter((c) => c !== '');
  return cells.map((c) => c.trim());
}

function toNumber(cell) {
  if (cell === '') return NaN;
  const n = Number(cell);
  return Number.isFinite(n) ? n : NaN;
}

// 选择各候选分隔符中列数最一致的;单列数据回退到 'ws'
function detectDelimiter(lines) {
  let best = null;
  for (const d of [',', ';', '\t', 'ws']) {
    const counts = lines.map((l) => splitRow(l, d).length);
    const max = Math.max(...counts);
    if (max < 2) continue;
    const consistent = counts.filter((c) => c === max).length;
    const score = consistent * 1000 + max;
    if (!best || score > best.score) best = { d, score };
  }
  return best ? best.d : 'ws';
}

function autoNames(n) {
  if (n === 2) return ['x', 'y'];
  if (n === 3) return ['x', 'y', 'z'];
  return Array.from({ length: n }, (_, i) => `列${i + 1}`);
}

export function parseCSV(text) {
  const warnings = [];
  if (text == null || String(text).trim() === '') {
    return { columns: [], rows: 0, warnings: ['输入为空'] };
  }
  const lines = String(text).split(/\r\n|\r|\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '');
  const delim = detectDelimiter(lines);

  // 第一遍:确定列数与表头
  const rawRows = [];
  let totalCells = 0;
  let truncated = false;
  for (const line of lines) {
    const cells = splitRow(line, delim);
    totalCells += cells.length;
    if (totalCells > MAX_CELLS) { truncated = true; break; }
    rawRows.push(cells);
  }
  if (truncated) warnings.push(`超过 ${MAX_CELLS} 单元格上限,已截断`);
  const nCols = Math.max(...rawRows.map((r) => r.length));

  // 表头:首行存在非空且非数值的单元格 → 整行作为列名
  const first = rawRows[0] || [];
  const hasHeader = first.some((c) => c.trim() !== '' && !Number.isFinite(Number(c.trim())));
  let names;
  let dataRows;
  if (hasHeader) {
    names = autoNames(nCols).map((auto, i) => {
      const c = (first[i] || '').trim();
      return c !== '' ? c : auto;
    });
    dataRows = rawRows.slice(1);
  } else {
    names = autoNames(nCols);
    dataRows = rawRows;
  }

  // 第二遍:转数值,缺失/非数值 → NaN(非数值计数告警)
  const values = names.map(() => []);
  let badCells = 0;
  for (const row of dataRows) {
    for (let i = 0; i < nCols; i++) {
      const cell = i < row.length ? row[i] : '';
      const n = toNumber(cell);
      if (Number.isNaN(n) && cell !== '') badCells++;
      values[i].push(n);
    }
  }
  if (badCells > 0) warnings.push(`${badCells} 个非数值单元格已按缺失值(NaN)处理`);
  const ragged = dataRows.some((r) => r.length !== nCols);
  if (ragged) warnings.push('存在列数不一致的行,缺失值已按 NaN 补齐');

  return {
    columns: names.map((name, i) => ({ name, values: values[i] })),
    rows: dataRows.length,
    delimiter: delim === 'ws' ? '空白' : delim,
    hasHeader,
    warnings,
  };
}
