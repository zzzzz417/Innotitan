// 在 Linux 上把一个目录做成 macOS 能直接打开的 dmg（macOS 自带的 hdiutil 在这里没有）。
//
//   node make-dmg.mjs <目录> <卷名> <输出.dmg>
//
// 先用 xorrisofs 做成带 Rock Ridge 的 ISO（保留权限和符号链接），再按 UDIF 格式分块 zlib 压缩。

import { execFileSync } from 'node:child_process';
import { randomFillSync } from 'node:crypto';
import { closeSync, fstatSync, openSync, readSync, rmSync, writeSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';

const [dir, volume, output] = process.argv.slice(2);
if (!output) {
  console.error('用法：node make-dmg.mjs <目录> <卷名> <输出.dmg>');
  process.exit(1);
}

const SECTOR = 512;
const CHUNK_SECTORS = 2048; // 每块 1 MB
const raw = `${output}.iso`;
execFileSync('xorrisofs', ['-quiet', '-D', '-l', '-r', '-dir-mode', '0755', '-V', volume, '-o', raw, dir], {
  stdio: 'inherit',
});

const input = openSync(raw, 'r');
const out = openSync(output, 'w');
const size = fstatSync(input).size; // ISO 按 2048 字节对齐，一定是 512 的整数倍
const sectors = size / SECTOR;

const runs = [];
let written = 0;
let dataCrc = 0; // 压缩后数据的校验和
let imageCrc = 0; // 原始镜像的校验和
const buffer = Buffer.alloc(CHUNK_SECTORS * SECTOR);
for (let sector = 0; sector < sectors; sector += CHUNK_SECTORS) {
  const count = Math.min(CHUNK_SECTORS, sectors - sector);
  const chunk = buffer.subarray(0, count * SECTOR);
  let filled = 0;
  while (filled < chunk.length) {
    const n = readSync(input, chunk, filled, chunk.length - filled, sector * SECTOR + filled);
    if (n === 0) throw new Error(`${raw} 读到一半就结束了`);
    filled += n;
  }
  imageCrc = crc32(chunk, imageCrc);
  const packed = deflateSync(chunk, { level: 9 });
  const smaller = packed.length < chunk.length;
  const data = smaller ? packed : chunk;
  writeSync(out, data);
  dataCrc = crc32(data, dataCrc);
  runs.push({ type: smaller ? 0x80000005 : 0x00000001, sector, count, offset: written, length: data.length });
  written += data.length;
}
runs.push({ type: 0xffffffff, sector: sectors, count: 0, offset: written, length: 0 });
closeSync(input);
rmSync(raw);

function checksum(target, at, value) {
  target.writeUInt32BE(2, at); // CRC32
  target.writeUInt32BE(32, at + 4);
  target.writeUInt32BE(value, at + 8);
}

// mish：每个压缩块在镜像和文件里的位置。
const mish = Buffer.alloc(204 + runs.length * 40);
mish.write('mish', 0, 'latin1');
mish.writeUInt32BE(1, 4);
mish.writeBigUInt64BE(BigInt(sectors), 16);
mish.writeUInt32BE(CHUNK_SECTORS + 8, 32);
mish.writeUInt32BE(0xfffffffe, 36); // 没有分区表，整个镜像就是一个卷
checksum(mish, 64, imageCrc);
mish.writeUInt32BE(runs.length, 200);
runs.forEach((run, i) => {
  const at = 204 + i * 40;
  mish.writeUInt32BE(run.type, at);
  mish.writeBigUInt64BE(BigInt(run.sector), at + 8);
  mish.writeBigUInt64BE(BigInt(run.count), at + 16);
  mish.writeBigUInt64BE(BigInt(run.offset), at + 24);
  mish.writeBigUInt64BE(BigInt(run.length), at + 32);
});

const plist = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>resource-fork</key><dict><key>blkx</key><array><dict>
<key>Attributes</key><string>0x0050</string>
<key>CFName</key><string>whole disk</string>
<key>Data</key><data>${mish.toString('base64')}</data>
<key>ID</key><string>0</string>
<key>Name</key><string>whole disk</string>
</dict></array></dict></dict></plist>
`);
writeSync(out, plist);

// koly：文件末尾 512 字节的总目录。
const koly = Buffer.alloc(512);
koly.write('koly', 0, 'latin1');
koly.writeUInt32BE(4, 4);
koly.writeUInt32BE(512, 8);
koly.writeUInt32BE(1, 12);
koly.writeBigUInt64BE(BigInt(written), 32);
koly.writeUInt32BE(1, 56);
koly.writeUInt32BE(1, 60);
randomFillSync(koly, 64, 16); // 分段 ID
checksum(koly, 80, dataCrc);
koly.writeBigUInt64BE(BigInt(written), 216);
koly.writeBigUInt64BE(BigInt(plist.length), 224);
// 总校验和是各分块表校验和拼起来再算一次。
const master = Buffer.alloc(4);
master.writeUInt32BE(imageCrc);
checksum(koly, 352, crc32(master));
koly.writeUInt32BE(2, 488); // 镜像类型：单个卷，不是整块磁盘
koly.writeBigUInt64BE(BigInt(sectors), 492);
writeSync(out, koly);
closeSync(out);
console.log(`${output}：${(size / 1048576).toFixed(0)} MB → ${((written + plist.length + 512) / 1048576).toFixed(0)} MB`);
