// 准备内嵌 Python 运行时(构建期使用,不随应用发布):
//   1. 下载 python-3.13.13-embed-amd64.zip(SHA256 校验)解压到 build/python
//   2. 启用 site(取消 python313._pth 中 `import site` 注释),bootstrap pip
//   3. pip 安装锁定版本的 sympy / mpmath 到 build/python/Lib/site-packages
//   4. 验证 import 可用
// 运行:npm run fetch-python(可重复执行;已下载的 zip 缓存在 build/tmp)
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { get } from 'node:https';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const PY_VERSION = '3.13.13';
const PY_ZIP_URL = `https://www.python.org/ftp/python/${PY_VERSION}/python-${PY_VERSION}-embed-amd64.zip`;
// python-${PY_VERSION}-embed-amd64.zip 的 SHA256(下载后校验,保证构建可复现)。
// 升级 PY_VERSION 时必须同步更新该哈希。
const PY_ZIP_SHA256 = '8766a8775746235e23cf5aee5027ab1060bb981d93110577adcf3508aa0cbd55';
// 锁定 CAS 依赖版本(去掉 --upgrade,保证可复现);升级时同步修改并用 tests 验证 sympy_worker 兼容。
const SYMPY_VERSION = '1.14.0';
const MPMATH_VERSION = '1.3.0';
const GET_PIP_URL = 'https://bootstrap.pypa.io/get-pip.py';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TMP = join(ROOT, 'build', 'tmp');
const PY_DIR = join(ROOT, 'build', 'python');
const PY_EXE = join(PY_DIR, 'python.exe');
const SITE_PACKAGES = join(PY_DIR, 'Lib', 'site-packages');

// Windows 10+ 自带 bsdtar 可解 zip(Git Bash 的 GNU tar 不行),显式取 System32 版本
const TAR = existsSync('C:\\Windows\\System32\\tar.exe') ? 'C:\\Windows\\System32\\tar.exe' : 'tar';

function download(url, dest, redirects = 5) {
  return new Promise((resolve, reject) => {
    get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirects <= 0) return reject(new Error(`重定向次数过多: ${url}`));
        return resolve(download(new URL(res.headers.location, url).href, dest, redirects - 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`下载失败 HTTP ${res.statusCode}: ${url}`));
      }
      const total = Number(res.headers['content-length'] || 0);
      let got = 0;
      let lastLog = 0;
      const out = createWriteStream(dest);
      res.on('data', (chunk) => {
        got += chunk.length;
        if (got - lastLog >= 8 * 1024 * 1024) {
          lastLog = got;
          console.log(`  … ${(got / 1048576).toFixed(1)} MB${total ? ` / ${(total / 1048576).toFixed(1)} MB` : ''}`);
        }
      });
      res.pipe(out);
      out.on('finish', () => out.close(() => {
        console.log(`  已下载 ${dest} (${(got / 1048576).toFixed(1)} MB)`);
        resolve();
      }));
      out.on('error', reject);
    }).on('error', reject);
  });
}

function dirSizeMB(dir) {
  let total = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) total += dirSizeMB(p);
    else total += statSyncSafe(p);
  }
  return total / 1048576;
}
function statSyncSafe(p) {
  try { return Number(statSync(p).size); } catch { return 0; }
}

async function main() {
  mkdirSync(TMP, { recursive: true });

  // 1. 下载 + 解压 embeddable distro
  const zipPath = join(TMP, `python-${PY_VERSION}-embed-amd64.zip`);
  if (existsSync(zipPath)) {
    console.log(`使用缓存: ${zipPath}`);
  } else {
    console.log(`下载内嵌 Python: ${PY_ZIP_URL}`);
    await download(PY_ZIP_URL, zipPath);
  }
  // SHA256 完整性校验(缓存与新鲜下载都校验);不匹配则删除缓存并报错,下次运行重新下载
  const actualSha256 = createHash('sha256').update(readFileSync(zipPath)).digest('hex');
  if (actualSha256 !== PY_ZIP_SHA256) {
    rmSync(zipPath, { force: true });
    throw new Error(`Python embed zip SHA256 不匹配,已删除缓存 ${zipPath}(请重跑以重新下载):\n` +
      `  期望 ${PY_ZIP_SHA256}\n  实际 ${actualSha256}`);
  }
  console.log(`SHA256 校验通过: ${actualSha256.slice(0, 16)}…`);
  rmSync(PY_DIR, { recursive: true, force: true });
  mkdirSync(PY_DIR, { recursive: true });
  console.log('解压到 build/python …');
  execFileSync(TAR, ['-xf', zipPath, '-C', PY_DIR], { stdio: 'inherit' });

  // 2. 启用 site(embeddable distro 默认注释掉 import site,pip/sympy 需要)
  const pthFile = readdirSync(PY_DIR).find((f) => /^python\d+\._pth$/.test(f));
  if (!pthFile) throw new Error('未找到 python*._pth 文件,解压结果异常');
  const pthPath = join(PY_DIR, pthFile);
  let pth = readFileSync(pthPath, 'utf-8');
  if (pth.includes('#import site')) pth = pth.replace('#import site', 'import site');
  else if (!/^\s*import site/m.test(pth)) pth += '\nimport site\n';
  writeFileSync(pthPath, pth);
  console.log(`已启用 ${pthFile} 中的 import site`);

  // 3. bootstrap pip 并安装 sympy / mpmath
  const getPip = join(TMP, 'get-pip.py');
  if (!existsSync(getPip)) {
    console.log(`下载 get-pip: ${GET_PIP_URL}`);
    await download(GET_PIP_URL, getPip);
  }
  console.log('安装 pip …');
  execFileSync(PY_EXE, [getPip, '--no-warn-script-location'], { stdio: 'inherit' });
  console.log(`安装 sympy==${SYMPY_VERSION} / mpmath==${MPMATH_VERSION}(锁定版本)…`);
  execFileSync(PY_EXE, ['-m', 'pip', 'install', '--no-warn-script-location',
    '--target', SITE_PACKAGES, `sympy==${SYMPY_VERSION}`, `mpmath==${MPMATH_VERSION}`], { stdio: 'inherit' });

  // 4. 验证
  const out = execFileSync(PY_EXE, ['-c',
    'import sympy, mpmath; print("sympy", sympy.__version__, "/ mpmath", mpmath.__version__)'],
    { encoding: 'utf-8' });
  console.log(`验证通过: ${out.trim()}`);
  console.log(`内嵌 Python 就绪: ${PY_DIR} (${dirSizeMB(PY_DIR).toFixed(1)} MB)`);
}

main().catch((e) => {
  console.error(`fetch-python 失败: ${e.message}`);
  console.error('应用仍可在运行期回退到系统 Python(见 docs/打包说明.md)。');
  process.exit(1);
});
