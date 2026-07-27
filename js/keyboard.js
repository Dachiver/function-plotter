// 虚拟数学键盘:向当前聚焦的表达式输入框光标处插入内容

const KEYS = [
  ['7', '8', '9', '(', ')', '^'],
  ['4', '5', '6', '+', '-', '*'],
  ['1', '2', '3', '/', '=', '.'],
  ['0', 'x', 'y', 'z', 'π', 'e'],
  ['sin', 'cos', 'tan', '√', 'ln', 'e^'],
  ['abs', ',', 't', 'u', 'v', '⌫'],
  ['θ', 'r', '<', '>', '≤', '≥'],
  ['asin', 'acos', 'atan', 'sinh', 'cosh', 'tanh'],
  ['pw', '{', '}', 'C'],
];

// 按钮标签 → 实际插入文本
const INSERT = {
  'π': 'pi',
  '√': 'sqrt(',
  'ln': 'log(',
  'e^': 'exp(',
  'sin': 'sin(',
  'cos': 'cos(',
  'tan': 'tan(',
  'abs': 'abs(',
  '≤': '<=',
  '≥': '>=',
  'asin': 'asin(',
  'acos': 'acos(',
  'atan': 'atan(',
  'sinh': 'sinh(',
  'cosh': 'cosh(',
  'tanh': 'tanh(',
  'pw': 'pw(',
};

export class Keyboard {
  /**
   * @param {HTMLElement} container 键盘容器
   * @param {() => HTMLInputElement|null} getInput 获取目标输入框
   */
  constructor(container, getInput) {
    this.container = container;
    this.getInput = getInput;
    this.paramNames = [];
    this._render();
  }

  setParams(names) {
    this.paramNames = names;
    this._render();
  }

  _render() {
    this.container.innerHTML = '';
    for (const row of KEYS) {
      for (const key of row) this._addButton(key);
    }
    for (const name of this.paramNames) {
      this._addButton(name, true);
    }
  }

  _addButton(key, isParam = false) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = key;
    if (isParam) btn.classList.add('param-key');
    if (key === 'C') btn.style.gridColumn = 'span 2';
    // 保持输入框焦点不丢失
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => this._press(key));
    this.container.appendChild(btn);
  }

  _press(key) {
    const input = this.getInput();
    if (!input) return;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? start;

    if (key === '⌫') {
      if (start !== end) {
        input.setRangeText('', start, end, 'start');
      } else if (start > 0) {
        input.setRangeText('', start - 1, start, 'end');
      }
    } else if (key === 'C') {
      input.value = '';
    } else {
      const text = INSERT[key] ?? key;
      input.setRangeText(text, start, end, 'end');
    }
    input.focus();
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
}
