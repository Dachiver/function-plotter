// 把本地 git 历史完整镜像到 GitHub(走 api.github.com 的 Git Data API,
// 适用于 github.com:443 不可达但 api.github.com 可达的网络;可重复运行,幂等)。
// 用法: GH_TOKEN=ghp_xxx [GH_REPO=Dachiver/function-plotter] node scripts/mirror-github.mjs
import { execFileSync } from 'node:child_process';

const TOKEN = process.env.GH_TOKEN;
const REPO = process.env.GH_REPO || 'Dachiver/function-plotter';
if (!TOKEN) { console.error('需要 GH_TOKEN 环境变量'); process.exit(1); }

const API = 'https://api.github.com';
const H = {
  Authorization: `token ${TOKEN}`,
  Accept: 'application/vnd.github+json',
  'Content-Type': 'application/json',
  'User-Agent': 'mirror-github',
};

async function gh(method, url, body) {
  const res = await fetch(API + url, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = { raw: text }; }
  if (!res.ok) throw new Error(`${method} ${url} → ${res.status}: ${text.slice(0, 200)}`);
  return json;
}

const git = (args, buf) =>
  execFileSync('git', args, { maxBuffer: 64 * 1024 * 1024, ...(buf ? {} : { encoding: 'utf-8' }) });

// 0. 空仓库的 Git Data API 会拒绝写对象(409 Git Repository is empty),
// 先用 Contents API 播一个初始提交解锁;镜像完成后把默认分支切到 master 并删掉种子分支
let seeded = false;
const heads = await gh('GET', `/repos/${REPO}/git/refs/heads`);
if (Array.isArray(heads) && heads.length === 0) {
  const readme = Buffer.from('# ' + REPO.split('/')[1] + '\n').toString('base64');
  await gh('PUT', `/repos/${REPO}/contents/README.md`, { message: 'init', content: readme });
  seeded = true;
  console.log('空仓库,已播种初始提交');
}

// 1. 收集全部提交(老→新)与去重后的 blob
const commits = git(['rev-list', '--reverse', 'HEAD']).trim().split('\n');
const treeOf = {};   // commitSha -> [{path, mode, sha}]
const blobShas = new Set();
for (const c of commits) {
  const lines = git(['ls-tree', '-r', c]).trim().split('\n').filter(Boolean);
  treeOf[c] = lines.map((l) => {
    const m = l.match(/^(\d+) blob ([0-9a-f]+)\t(.+)$/);
    if (!m) throw new Error('ls-tree 解析失败: ' + l);
    blobShas.add(m[2]);
    return { path: m[3], mode: m[1], type: 'blob', sha: m[2] };
  });
}
console.log(`提交 ${commits.length} 个,去重 blob ${blobShas.size} 个`);

// 2. 上传 blob(GitHub 与 git 的 blob sha 算法一致,返回 sha 应等于本地 sha)
let i = 0;
for (const sha of blobShas) {
  const content = git(['cat-file', 'blob', sha], true).toString('base64');
  const r = await gh('POST', `/repos/${REPO}/git/blobs`, { content, encoding: 'base64' });
  if (r.sha !== sha) throw new Error(`blob sha 不一致: 本地 ${sha} vs 远端 ${r.sha}`);
  if (++i % 20 === 0 || i === blobShas.size) console.log(`blob ${i}/${blobShas.size}`);
}

// 3. 逐提交建 tree 与 commit(内容寻址,重复运行产生相同 sha,天然幂等)
const remoteSha = {};
for (const c of commits) {
  const tree = await gh('POST', `/repos/${REPO}/git/trees`, { tree: treeOf[c] });
  const msg = git(['log', '-1', '--format=%B', c]).replace(/\n+$/, '');
  const parents = git(['log', '-1', '--format=%P', c]).trim().split(/\s+/).filter(Boolean).map((p) => remoteSha[p]);
  if (parents.includes(undefined)) throw new Error('父提交尚未镜像: ' + c);
  const author = git(['log', '-1', '--format=%an|%ae|%aI', c]).trim();
  const [name, email, date] = author.split('|');
  const commit = await gh('POST', `/repos/${REPO}/git/commits`, {
    message: msg, tree: tree.sha, parents, author: { name, email, date },
  });
  remoteSha[c] = commit.sha;
  console.log(`commit ${c.slice(0, 7)} → ${commit.sha.slice(0, 7)} ${msg.split('\n')[0]}`);
}

// 4. 引用:master + 全部本地 tag
const head = remoteSha[commits[commits.length - 1]];
async function upsertRef(ref, sha) {
  try { await gh('POST', `/repos/${REPO}/git/refs`, { ref, sha }); }
  catch (e) {
    if (!String(e.message).includes('422')) throw e;
    await gh('PATCH', `/repos/${REPO}/git/refs/${ref.replace('refs/', '')}`, { sha, force: true });
  }
}
await upsertRef('refs/heads/master', head);
console.log('master →', head.slice(0, 7));
if (seeded) {
  // 默认分支切到 master,删掉播种分支(种子提交随分支删除)
  await gh('PATCH', `/repos/${REPO}`, { default_branch: 'master' });
  await gh('DELETE', `/repos/${REPO}/git/refs/heads/main`);
  console.log('默认分支已切到 master,种子分支已删');
}
const tags = git(['tag', '-l']).trim().split('\n').filter(Boolean);
for (const t of tags) {
  const target = git(['rev-list', '-1', t]).trim();
  await upsertRef(`refs/tags/${t}`, remoteSha[target]);
  console.log(`tag ${t} → ${remoteSha[target].slice(0, 7)}`);
}
console.log('镜像完成');
