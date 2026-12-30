import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { gzipSync } from 'node:zlib';
import type { UpdateStatus } from '../shared/bridge';
import { compareVersions, openManifest, readState, selectPayload, sha256, SHELL, versionDir, writeState, type Boot } from './release';
import { DEFAULT_URL, readUpdateSettings, Updater } from './updater';

const pair = generateKeyPairSync('ed25519');
const KEY = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
const PLATFORM = 'linux-x64';
const ELECTRON = '45.0.0';
const shell = { version: '1.0.0', keys: [KEY], platform: PLATFORM, electron: ELECTRON };
const big = 'x'.repeat(200_000) + Array.from({ length: 20_000 }, (_, i) => i * 7919).join('');
const OLD = { 'main/main.mjs': 'old main', 'preload/preload.cjs': 'preload', 'renderer/big.wasm': big, 'bin/innotitan': 'kernel 1' };
const NEW = { ...OLD, 'main/main.mjs': 'new main', 'bin/innotitan': 'kernel 2' };

type Files = Record<string, string>;

function put(root: string, files: Files): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

/** 一次发布：清单和下载文件，每个文件一个包。 */
function publish(version: string, files: Files, change: object = {}, key = pair.privateKey): Record<string, Buffer> {
  const assets: Record<string, Buffer> = { 'app.AppImage': Buffer.from(`installer ${version}`) };
  const packs = Object.entries(files).map(([path, text]) => {
    const body = gzipSync(text);
    const asset = `update-${sha256(body).slice(0, 24)}.gz`;
    assets[asset] = body;
    return { asset, size: body.length, files: [{ path, size: Buffer.byteLength(text), sha256: sha256(Buffer.from(text)) }] };
  });
  const installer = { asset: 'app.AppImage', size: assets['app.AppImage']!.length, sha256: sha256(assets['app.AppImage']!) };
  const manifest = JSON.stringify({ format: 1, version, platform: PLATFORM, electron: ELECTRON, shell: SHELL, packs, installer, ...change });
  const signature = sign(null, Buffer.from(manifest), key).toString('base64');
  assets[`update-${PLATFORM}.json`] = Buffer.from(JSON.stringify({ manifest, signature }));
  return assets;
}

/** 装着 1.0.0 的机器，和一个更新服务器。 */
async function setup(t: TestContext, assets: Record<string, Buffer>, intercept?: (req: IncomingMessage, res: ServerResponse) => boolean) {
  const home = mkdtempSync(join(tmpdir(), 'innotitan-update-'));
  const root = join(home, 'app');
  put(root, OLD);
  const requests: string[] = [];
  const server = createServer((req, res) => {
    const name = req.url!.slice(1);
    requests.push(name);
    if (intercept?.(req, res)) return;
    const body = assets[name];
    if (!body) return void res.writeHead(404).end();
    const from = Number(/^bytes=(\d+)-$/.exec(req.headers.range ?? '')?.[1] ?? 0);
    if (from) res.writeHead(206, { 'content-range': `bytes ${from}-${body.length - 1}/${body.length}` });
    res.end(body.subarray(from));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => (server.closeAllConnections(), server.close()));
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ update: { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/` } }));
  const updates = join(home, 'updates');
  const boot: Boot = {
    version: '1.0.0', root, kernel: join(root, 'bin/innotitan'), platform: PLATFORM, keys: [KEY], updates,
    confirm: () => undefined, forgive: () => undefined,
  };
  const seen: UpdateStatus[] = [];
  const make = (canInstall = false) =>
    new Updater({ boot, home, electron: ELECTRON, fetch, canInstall, onStatus: (status) => seen.push(status), log: () => undefined, idleMs: 500 });
  return { home, updates, requests, seen, make };
}

const select = (updates: string, change: Partial<typeof shell> = {}) => selectPayload(updates, { ...shell, ...change }, () => undefined);

test('版本号按 semver 比', () => {
  const order = ['0.9.9', '1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0', '1.0.10', '1.2.0'];
  for (let i = 1; i < order.length; i += 1) {
    assert.ok(compareVersions(order[i]!, order[i - 1]!) > 0, `${order[i]} > ${order[i - 1]}`);
    assert.ok(compareVersions(order[i - 1]!, order[i]!) < 0);
  }
  assert.equal(compareVersions('1.2.0', '1.2.0'), 0);
});

test('更新设置：默认开着、取 GitHub 最新发布；写错了报出来', async () => {
  const home = mkdtempSync(join(tmpdir(), 'innotitan-update-'));
  const write = (text: string) => writeFileSync(join(home, 'settings.json'), text);
  assert.deepEqual(await readUpdateSettings(home), { auto: true, url: DEFAULT_URL });
  write('{ "openscadPath": "" }');
  assert.deepEqual(await readUpdateSettings(home), { auto: true, url: DEFAULT_URL });
  write('{ "update": { "auto": false, "url": "https://cdn.example.com/app/" } }');
  assert.deepEqual(await readUpdateSettings(home), { auto: false, url: 'https://cdn.example.com/app' });
  write('{ "update": { "url": "file:///etc" } }');
  await assert.rejects(readUpdateSettings(home), /https/);
  write('{');
  await assert.rejects(readUpdateSettings(home), /settings.json/);
});

test('清单：签名不对、别的平台、路径越界的都不收', () => {
  const text = (assets: Record<string, Buffer>) => assets[`update-${PLATFORM}.json`]!.toString();
  assert.equal(openManifest(text(publish('1.1.0', NEW)), [KEY], PLATFORM).version, '1.1.0');
  const other = generateKeyPairSync('ed25519');
  assert.throws(() => openManifest(text(publish('1.1.0', NEW, {}, other.privateKey)), [KEY], PLATFORM), /签名/);
  const changed = JSON.parse(text(publish('1.1.0', NEW))) as { manifest: string };
  changed.manifest = changed.manifest.replace('1.1.0', '1.1.1');
  assert.throws(() => openManifest(JSON.stringify(changed), [KEY], PLATFORM), /签名/);
  assert.throws(() => openManifest(text(publish('1.1.0', NEW)), [KEY], 'win32-x64'), /linux-x64/);
  for (const path of ['main/../../evil', '/etc/passwd', 'main\\evil', 'other/file', 'main//x']) {
    assert.throws(() => openManifest(text(publish('1.1.0', { [path]: 'x' })), [KEY], PLATFORM), /内容不对/, path);
  }
});

test('只下变了的文件，凑成完整的一版，下次启动用它；确认后不再计次数', async (t) => {
  const assets = publish('1.1.0', NEW);
  const { updates, requests, seen, make } = await setup(t, assets);
  const updater = make();
  await updater.check(false);
  assert.deepEqual(seen.at(-1), { phase: 'ready', version: '1.1.0' });
  assert.equal(requests.length, 3, '清单、main、内核');
  const dir = versionDir(updates, '1.1.0');
  for (const [path, text] of Object.entries(NEW)) assert.equal(readFileSync(join(dir, path), 'utf8'), text);
  if (process.platform !== 'win32') assert.equal(statSync(join(dir, 'bin/innotitan')).mode & 0o777, 0o755);
  assert.equal(select(updates), '1.1.0');
  assert.deepEqual(readState(updates), { active: '1.1.0', previous: null, tries: 1, confirmed: false, rejected: [] });
  writeState(updates, { ...readState(updates), confirmed: true, tries: 0 });
  for (let i = 0; i < 5; i += 1) assert.equal(select(updates), '1.1.0');
});

test('已经最新、更旧的版本都不装', async (t) => {
  for (const version of ['1.0.0', '0.9.0']) {
    const { updates, seen, make } = await setup(t, publish(version, NEW));
    await make().check(true);
    assert.deepEqual(seen.at(-1), { phase: 'latest' });
    assert.equal(existsSync(updates), false);
  }
});

test('两次没启动成功就退回上一版，不再自动装，用户点了才再试', async (t) => {
  const { updates, seen, make } = await setup(t, publish('1.1.0', NEW));
  await make().check(false);
  assert.equal(select(updates), '1.1.0');
  assert.equal(select(updates), '1.1.0');
  assert.equal(select(updates), null);
  assert.deepEqual(readState(updates).rejected, ['1.1.0']);
  await make().check(false);
  assert.deepEqual(seen.at(-1), { phase: 'latest' });
  await make().check(true);
  assert.deepEqual(seen.at(-1), { phase: 'ready', version: '1.1.0' });
  assert.equal(select(updates), '1.1.0');
});

test('下载的版本被改过、外壳换了、安装包更新，都不用它', async (t) => {
  const { updates, make } = await setup(t, publish('1.1.0', NEW));
  await make().check(false);
  const saved = readState(updates);
  const restore = () => writeState(updates, { ...saved, confirmed: true });
  restore();
  assert.equal(select(updates, { version: '1.1.0' }), null);
  restore();
  assert.equal(select(updates, { electron: '46.0.0' }), null);
  restore();
  assert.equal(select(updates, { keys: [] }), null);
  restore();
  assert.equal(select(updates), '1.1.0');
  writeFileSync(join(versionDir(updates, '1.1.0'), 'main/main.mjs'), 'evil');
  assert.equal(select(updates), null);
  assert.deepEqual(readState(updates).rejected, [], '坏了可以重新下，不算起不来');
});

test('下载断了接着下；内容不对就不装', async (t) => {
  const files = { ...NEW, 'renderer/big.wasm': `${big}!` };
  const assets = publish('1.1.0', files);
  const [name, body] = Object.entries(assets).filter(([key]) => key.endsWith('.gz')).sort((a, b) => b[1].length - a[1].length)[0]!;
  const ranges: Array<string | undefined> = [];
  const { updates, seen, make } = await setup(t, assets, (req, res) => {
    if (req.url !== `/${name}`) return false;
    ranges.push(req.headers.range);
    if (ranges.length > 1) return false;
    res.writeHead(200, { 'content-length': body.length });
    res.write(body.subarray(0, 5000), () => setTimeout(() => res.destroy(), 100));
    return true;
  });
  await make().check(false);
  assert.deepEqual(seen.at(-1), { phase: 'ready', version: '1.1.0' });
  assert.deepEqual(ranges, [undefined, 'bytes=5000-']);
  assert.equal(select(updates), '1.1.0');

  const bad = publish('1.2.0', files);
  bad[name] = Buffer.from(body.map((byte, i) => (i > 100 ? byte ^ 1 : byte)));
  const second = await setup(t, bad);
  await second.make().check(false);
  assert.equal(second.seen.at(-1)!.phase, 'error');
  assert.equal(select(second.updates), null);
});

test('服务器不响应时停下来报错', async (t) => {
  const { seen, make } = await setup(t, {}, () => true);
  await make().check(true);
  const last = seen.at(-1)!;
  assert.ok(last.phase === 'error' && last.message.includes('没有响应'), JSON.stringify(last));
});

test('Electron 变了要换安装包：能换就下载好，不能就给链接', async (t) => {
  const assets = publish('1.1.0', NEW, { electron: '46.0.0' });
  const { updates, seen, make } = await setup(t, assets);
  await make(false).check(false);
  const manual = seen.at(-1)!;
  assert.ok(manual.phase === 'manual' && manual.url.endsWith('/app.AppImage'));
  const updater = make(true);
  await updater.check(false);
  assert.deepEqual(updater.ready, { kind: 'installer', version: '1.1.0', path: join(updates, 'downloads/app.AppImage') });
  assert.equal(readFileSync(join(updates, 'downloads/app.AppImage'), 'utf8'), 'installer 1.1.0');
  assert.equal(select(updates), null);
});
