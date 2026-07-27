// id 存在性检查:js/renderer.js(及其余 js 模块)中 $('...')/getElementById('...') 引用的每个 id
// 都必须能在 index.html 中找到 ——  renderer 等模块按 id 绑定事件,缺 id 会在启动时抛 TypeError
// 运行:node tests/check-ids.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(root, 'index.html'), 'utf8');
const htmlIds = new Set([...html.matchAll(/id="([A-Za-z0-9_]+)"/g)].map((m) => m[1]));

const REF = /\$\('([A-Za-z0-9_]+)'\)|getElementById\('([A-Za-z0-9_]+)'\)/g;
let fail = 0;
for (const f of readdirSync(join(root, 'js')).filter((f) => f.endsWith('.js'))) {
  const src = readFileSync(join(root, 'js', f), 'utf8');
  const ids = new Set([...src.matchAll(REF)].map((m) => m[1] || m[2]));
  const missing = [...ids].filter((id) => !htmlIds.has(id));
  if (missing.length) {
    fail += missing.length;
    console.error(`✗ ${f}: 缺失 id → ${missing.join(', ')}`);
  } else {
    console.log(`✓ ${f}: ${ids.size} 个 id 全部存在`);
  }
}
if (fail) {
  console.error(`\n共 ${fail} 个 id 在 index.html 中不存在`);
  process.exit(1);
}
console.log('\n所有 js 引用的 id 均存在于 index.html');
