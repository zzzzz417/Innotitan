// 把仓库里的多线程 OpenSCAD WASM（libs/openscad-wasm-threaded）复制到 public/openscad-threaded，
// 界面的渲染器从那里加载。同 CAD 仓库的 scripts/sync-threaded-openscad-wasm.mjs。

import { access, copyFile, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.resolve(app, '../../libs/openscad-wasm-threaded');
const target = path.join(app, 'public', 'openscad-threaded');
const files = ['manifest.json', 'openscad.js', 'openscad.wasm', 'COPYING'];

await Promise.all(files.map((name) => access(path.join(source, name))));
await rm(target, { recursive: true, force: true });
await mkdir(target, { recursive: true });
for (const name of files) await copyFile(path.join(source, name), path.join(target, name));
