// 浏览器在线版垫片:桌面端由 preload 注入真实 window.cas / window.appInfo,已存在则不覆盖。
// 在线版无 Python 后端:符号计算(分析/CAS)返回明确的降级提示,绘图等其余功能不受影响。
// 该文件仅由在线版页面(web-dist/app/index.html,scripts/make-web.mjs 生成)引用,桌面版不加载。
if (!window.cas) {
  const unavailable = () =>
    Promise.resolve({
      ok: false,
      error: '在线版不支持符号计算(分析/CAS),请下载 Windows 桌面版使用完整功能',
    });
  window.cas = {
    analyze: unavailable,
    status: () => Promise.resolve('unavailable'),
    retry: () => Promise.resolve('unavailable'),
    onStatus: () => () => {},
  };
}
if (!window.appInfo) {
  window.appInfo = {
    name: 'Dachiver(在线版)',
    version: '1.0.1',
    description: 'Dachiver — 2D/3D 函数图像绘制(浏览器在线版)',
  };
}
