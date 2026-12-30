// 发版时每个平台跑一次：把 dist 和内核打成热更新的下载文件，写出还没签名的清单。在 electron-builder 之后跑。
//
//   node scripts/build-update.mjs --platform win32-x64 --version 0.2.0
//
// 输出到 release/update/：`update-<哈希>.gz`（各平台内容一样的只有一份）和 `update-<平台>.unsigned.json`。

import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

const app = fileURLToPath(new URL('..', import.meta.url));
const { values } = parseArgs({
  options: {
    platform: { type: 'string' },
    version: { type: 'string' },
    dist: { type: 'string', default: join(app, 'dist') },
    release: { type: 'string', default: join(app, 'release') },
  },
});
const { platform, dist, release } = values;
if (!platform) throw new Error('要用 --platform 指定平台，如 win32-x64');
const version = values.version || JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')).version;
/** 和 src/main/release.ts 的一致。 */
const shell = Number(/export const SHELL = (\d+);/.exec(readFileSync(join(app, 'src/main/release.ts'), 'utf8'))[1]);
const electron = createRequire(import.meta.url)('electron/package.json').version;
/** 大文件各下各的：只有变了的要重新下载。 */
const OWN_PACK = 1024 * 1024;

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const files = [];
for (const [folder, from] of [['main', 'main'], ['preload', 'preload'], ['renderer', 'renderer'], ['bin', 'kernel']]) {
  const entries = readdirSync(join(dist, from), { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || entry.name.endsWith('.map')) continue;
    const path = join(entry.parentPath, entry.name);
    const inside = path.slice(join(dist, from).length + 1).replaceAll('\\', '/');
    files.push({ path: `${folder}/${inside}`, data: readFileSync(path) });
  }
}
files.sort((a, b) => (a.path < b.path ? -1 : 1));

const out = join(release, 'update');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const own = (file) => file.data.length >= OWN_PACK || file.path.startsWith('bin/');
const groups = [files.filter((file) => !own(file)), ...files.filter(own).map((file) => [file])];
const packs = groups.map((group) => {
  const raw = Buffer.concat(group.map((file) => file.data));
  const body = gzipSync(raw, { level: 9 });
  // 按压缩后的内容起名：各平台的 zlib 压出来不一样也不会撞名。
  const asset = `update-${sha256(body).slice(0, 24)}.gz`;
  writeFileSync(join(out, asset), body);
  return {
    asset,
    size: body.length,
    files: group.map((file) => ({ path: file.path, size: file.data.length, sha256: sha256(file.data) })),
  };
});

const extension = { darwin: '.dmg', win32: '.exe', linux: '.AppImage' }[platform.split('-')[0]];
const installers = readdirSync(release).filter((name) => name.endsWith(extension) && name.includes(`-${version}-`));
if (installers.length !== 1) throw new Error(`release/ 里要正好有一个 ${version} 的 ${extension}，找到 ${installers.length} 个`);
const installer = readFileSync(join(release, installers[0]));
const manifest = {
  format: 1,
  version,
  platform,
  electron,
  shell,
  packs,
  installer: { asset: installers[0], size: statSync(join(release, installers[0])).size, sha256: sha256(installer) },
};
writeFileSync(join(out, `update-${platform}.unsigned.json`), JSON.stringify(manifest));
const total = packs.reduce((sum, pack) => sum + pack.size, 0);
console.log(`${platform} ${version}：${packs.length} 个下载文件，共 ${(total / 1e6).toFixed(1)} MB`);
