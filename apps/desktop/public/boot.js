// 在界面脚本之前运行：检查 WebAssembly 和多线程渲染（需要跨源隔离）是否可用。
(function () {
  var hasThreadedRendering = typeof SharedArrayBuffer !== 'undefined' && window.crossOriginIsolated === true;
  window.__OPENSCAD_RENDERING_UNAVAILABLE = !hasThreadedRendering;
  if (typeof WebAssembly === 'undefined') window.__UNSUPPORTED_BROWSER = true;
  document.documentElement.style.backgroundColor = '#f7f3ea';
})();
