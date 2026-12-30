// 生成更新清单的签名密钥：私钥写到指定的文件（不要放进仓库），公钥加进 update-keys.json。
//
//   pnpm update:keygen <私钥文件>
//
// 之后把私钥文件的内容存进 GitHub 仓库的密钥 UPDATE_SIGNING_KEY，再离线备份一份。
// 公钥跟着安装包走：装着旧安装包的用户只认旧公钥，换私钥前要先发一版同时带新旧公钥的安装包。

import { generateKeyPairSync } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const target = process.argv[2];
if (!target) {
  console.error('用法：pnpm update:keygen <私钥文件>');
  process.exit(1);
}
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const path = resolve(process.env.INIT_CWD ?? '.', target);
writeFileSync(path, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600, flag: 'wx' });
const keysPath = fileURLToPath(new URL('../update-keys.json', import.meta.url));
const keys = [...JSON.parse(readFileSync(keysPath, 'utf8')), publicKey.export({ format: 'der', type: 'spki' }).toString('base64')];
writeFileSync(keysPath, `${JSON.stringify(keys, null, 2)}\n`);
console.log(`私钥：${path}\n公钥已加进 ${keysPath}`);
