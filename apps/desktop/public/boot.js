// 在界面脚本之前运行：检查 WebAssembly 和多线程渲染（需要跨源隔离）是否可用。
(function () {
  var hasThreadedRendering = typeof SharedArrayBuffer !== 'undefined' && window.crossOriginIsolated === true;
  window.__OPENSCAD_RENDERING_UNAVAILABLE = !hasThreadedRendering;
  if (typeof WebAssembly === 'undefined') window.__UNSUPPORTED_BROWSER = true;
  // 上次用的主题底色（见 pwaChrome.web.ts），深色主题启动时不闪白。
  var background = '#f7f3ea';
  try {
    background = JSON.parse(localStorage.getItem('innocad-pwa-chrome-v2')).backgroundColor || background;
  } catch (error) {
    // 第一次打开还没有记录。
  }
  document.documentElement.style.backgroundColor = background;
  document.documentElement.style.setProperty('--pwa-bootstrap-bg', background);
})();
