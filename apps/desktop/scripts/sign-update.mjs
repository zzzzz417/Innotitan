// 给 build-update.mjs 写出的清单签名：`update-<平台>.unsigned.json` → `update-<平台>.json`。
//
//   UPDATE_SIGNING_KEY="$(cat 私钥文件)" node scripts/sign-update.mjs <目录>
//
// 没有配置公钥（update-keys.json 是空的）时不发热更新，把更新文件删掉。

import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// 第二个参数是公钥文件，测试用。
const [, , dir, keysFile = new URL('../update-keys.json', import.meta.url)] = process.argv;
const keys = JSON.parse(readFileSync(keysFile, 'utf8'));
const names = readdirSync(dir).filter((name) => /^update-.*\.unsigned\.json$/.test(name));
if (names.length === 0) throw new Error(`${dir} 里没有要签名的清单`);

if (keys.length === 0) {
  for (const name of readdirSync(dir)) if (/^update-.*\.(gz|json)$/.test(name)) rmSync(join(dir, name));
  console.log('::warning::没有配置更新公钥（apps/desktop/update-keys.json），这次发布不带热更新');
  process.exit(0);
}
if (!process.env.UPDATE_SIGNING_KEY) throw new Error('没有配置密钥 UPDATE_SIGNING_KEY');
const key = createPrivateKey(process.env.UPDATE_SIGNING_KEY);
const mine = createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64');
if (!keys.includes(mine)) throw new Error('UPDATE_SIGNING_KEY 和 update-keys.json 里的公钥对不上，签了客户端也不认');
for (const name of names) {
  const manifest = readFileSync(join(dir, name), 'utf8');
  const signature = sign(null, Buffer.from(manifest), key).toString('base64');
  writeFileSync(join(dir, name.replace('.unsigned', '')), JSON.stringify({ manifest, signature }));
  rmSync(join(dir, name));
}
console.log(`签了 ${names.length} 份清单`);
