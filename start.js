// 启动器:清除可能继承的 ELECTRON_RUN_AS_NODE 后再启动 Electron
// (该变量会让 electron.exe 退化为纯 Node 运行时就绪,导致应用无法启动)
const { spawn } = require('child_process');
const electronPath = require('electron');

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronPath, ['.'], { stdio: 'inherit', env, cwd: __dirname });
child.on('close', (code) => process.exit(code ?? 0));
