// electron-builder 配置(采用 JS 形式,以便按 build/python 是否存在条件性加入内嵌 Python 运行时)
// 用法:npm run dist(electron-builder --config build/electron-builder.config.js)
const fs = require('node:fs');
const path = require('node:path');

// 内嵌 Python 由 scripts/fetch-python.mjs 准备到 build/python
const hasBundledPython = fs.existsSync(path.join(__dirname, 'python', 'python.exe'));

const extraResources = [
  // 打包后 python 子进程无法以 asar 内路径作为脚本文件,故 sympy_worker.py 复制到 resources 下
  { from: 'sympy_worker.py', to: 'sympy_worker.py' },
];
if (hasBundledPython) {
  extraResources.push({ from: 'build/python', to: 'python' });
} else {
  console.warn('[electron-builder] 警告:未发现 build/python/python.exe,安装包将不内嵌 Python;' +
    'CAS 符号分析在终端机器上回退到系统 Python(需用户自装 python + sympy)。');
}

module.exports = {
  appId: 'com.fplotter.app',
  productName: 'Dachiver',
  asar: true,
  compression: 'maximum',
  directories: {
    output: 'dist',
    buildResources: 'build',
  },
  files: [
    '**/*',
    '!tests/**',
    '!docs/**',
    '!scripts/**',
    '!build/**',
    // 所有打包输出目录都必须排除:'**/*' 不会自动忽略它们,上一轮构建产物会被
    // 嵌进新一轮 app.asar(曾因缺 '!dist101/**' 使安装包从 128MB 膨胀到 397MB)
    '!dist/**',
    '!dist-fixed/**',
    '!dist101/**',
    '!__pycache__/**',
    '!*.png',
    '!.gitignore',
    // 裁剪 node_modules 体积(只许用排除规则:出现含 node_modules 的包含规则会让
    // electron-builder 自动插入 !**/node_modules/** 白名单,误伤 katex 等依赖):
    // three 运行时只用 build/three.module.js(+ 其内部引用的 three.core.js);
    // OrbitControls/MarchingCubes 已内置到 js/vendor/(electron-builder 的依赖收集
    // 会默认裁掉所有包的 examples/ 目录,three/addons 在包内永远不可用,别再依赖它)。
    // 以下裁掉 three 未用的 src/ 与多余构建产物(字面目名,勿用 !(..) 扩展通配,
    // 目录剪枝不支持 extglob;mathjs 同理只留浏览器单文件包 lib/browser/math.js)。
    '!node_modules/three/src/**',
    '!node_modules/three/examples/**',
    '!node_modules/three/build/{three.cjs,three.core.min.js,three.module.min.js,three.tsl.js,three.tsl.min.js,three.webgpu.js,three.webgpu.min.js,three.webgpu.nodes.js,three.webgpu.nodes.min.js}',
    '!node_modules/mathjs/lib/{cjs,esm}{,/**}',
  ],
  extraResources,
  win: {
    // 默认只构建安装版(NSIS):便携版每次启动自解压约 500MB 到 %TEMP%,是「启动慢」差评主因,不推荐分发。
    // 如需便携版:electron-builder --config build/electron-builder.config.js --win portable 按需构建,
    // 但便携版每次启动自解压约 500MB,不推荐分发。
    target: [
      { target: 'nsis', arch: ['x64'] },
    ],
    icon: 'build/icon.ico',
  },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'Dachiver',
  },
};
