// 把主进程和 preload 各打成一个文件：preload 在沙箱里只能 require('electron')，不能带本地模块。
import { build } from 'esbuild';

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  external: ['electron'],
  sourcemap: true,
  logLevel: 'warning',
};

await Promise.all([
  build({
    ...common,
    entryPoints: ['src/main/main.ts'],
    format: 'esm',
    outfile: 'dist/main/main.mjs', // 热更新后不在安装包里，旁边没有 package.json，靠扩展名认出是 ES 模块。
  }),
  build({
    ...common,
    entryPoints: ['src/boot/boot.ts'],
    format: 'esm',
    outfile: 'dist/boot/boot.mjs',
  }),
  build({
    ...common,
    entryPoints: ['src/preload/preload.ts'],
    format: 'cjs',
    outfile: 'dist/preload/preload.cjs',
  }),
  build({
    ...common,
    entryPoints: ['kernel', 'projectFiles', 'projects', 'migrateProjects', 'conversations', 'windowState', 'updater'].map((name) => `src/main/${name}.test.ts`),
    format: 'esm',
    outdir: 'dist/test',
  }),
]);
