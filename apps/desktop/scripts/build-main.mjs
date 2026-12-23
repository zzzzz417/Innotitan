// 把主进程和 preload 各打成一个文件：preload 在沙箱里只能 require('electron')，不能带本地模块。
import { build } from 'esbuild';

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  external: ['electron'],
  sourcemap: true,
  logLevel: 'warning',
  // 安装包默认连的后端；不设时用户要在 ~/.innotitan/settings.json 里写 apiBase。
  define: { __INNOTITAN_DEFAULT_API_BASE__: JSON.stringify(process.env.INNOTITAN_DEFAULT_API_BASE ?? '') },
};

await Promise.all([
  build({
    ...common,
    entryPoints: ['src/main/main.ts'],
    format: 'esm',
    outfile: 'dist/main/main.js',
  }),
  build({
    ...common,
    entryPoints: ['src/preload/preload.ts'],
    format: 'cjs',
    outfile: 'dist/preload/preload.cjs',
  }),
  build({
    ...common,
    entryPoints: ['src/main/kernel.test.ts', 'src/main/projectFiles.test.ts', 'src/main/conversations.test.ts'],
    format: 'esm',
    outdir: 'dist/test',
  }),
]);
