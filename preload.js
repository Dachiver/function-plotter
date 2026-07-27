// preload:以受控方式把分析接口暴露给渲染进程
// 注意:渲染进程默认处于沙箱中,preload 只能 require 受限模块(electron 等),故应用信息走 IPC
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cas', {
  analyze: (payload) => ipcRenderer.invoke('cas:analyze', payload),
  // 当前引擎状态(starting|ready|unavailable),启动时查询一次
  status: () => ipcRenderer.invoke('cas:status'),
  // 判定不可用后手动重试拉起符号服务,返回最新状态
  retry: () => ipcRenderer.invoke('cas:retry'),
  // 订阅状态推送(仅白名单 'cas-status' 通道),返回取消订阅函数
  onStatus: (cb) => {
    const listener = (_e, status) => cb(status);
    ipcRenderer.on('cas-status', listener);
    return () => ipcRenderer.removeListener('cas-status', listener);
  },
});

// 原生菜单动作:主进程 → 渲染进程(仅白名单 'menu-action' 通道),返回取消订阅函数
contextBridge.exposeInMainWorld('onMenuAction', (cb) => {
  const listener = (_e, id) => cb(id);
  ipcRenderer.on('menu-action', listener);
  return () => ipcRenderer.removeListener('menu-action', listener);
});

// 应用信息 { name, version, description },供「关于」展示;主进程读取 package.json
contextBridge.exposeInMainWorld('appInfo', ipcRenderer.sendSync('app:info-sync'));
