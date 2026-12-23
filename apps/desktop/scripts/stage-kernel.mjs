// 把 release 内核放到 dist/kernel，electron-builder 再放进安装包的 resources/bin（main.ts 在那里找）。
//
//   INNOTITAN_KERNEL=路径   用指定的内核（交叉编译时是 target/<目标>/release/innotitan）
//   默认                    仓库的 target/release/innotitan（Windows 加 .exe）

import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = fileURLToPath(new URL('..', import.meta.url));
const exe = process.platform === 'win32' ? 'innotitan.exe' : 'innotitan';
const source = process.env.INNOTITAN_KERNEL || join(app, '../../target/release', exe);
if (!existsSync(source)) {
  console.error(`找不到内核 ${source}：先在仓库根目录 cargo build --release -p innotitan-cli，或用 INNOTITAN_KERNEL 指定`);
  process.exit(1);
}
const dir = join(app, 'dist/kernel');
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
const target = join(dir, basename(source).endsWith('.exe') ? 'innotitan.exe' : 'innotitan');
copyFileSync(source, target);
chmodSync(target, 0o755);
console.log(`内核：${source} → ${target}`);
