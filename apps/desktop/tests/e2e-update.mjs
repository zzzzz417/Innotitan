// 热更新的联调：真 Electron + 真内核 + 本机的更新服务器，发版脚本打包签名。
// 从菜单检查 → 下载 → 重启换上新版；界面起不来的版本试两次后退回；主进程加载就出错的版本当场退回。
//
//   pnpm test:e2e 会跑；数据都在临时目录里。

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { cpSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = fileURLToPath(new URL('..', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'innotitan-e2e-update-'));
const home = join(work, 'home');
const userData = join(work, 'user-data');
const published = join(work, 'published');
const platform = `${process.platform}-${process.arch}`;
const exe = process.platform === 'win32' ? 'innotitan.exe' : 'innotitan';
mkdirSync(join(home, 'projects'), { recursive: true });
writeFileSync(join(home, 'projects/main.scad'), 'cube([20, 10, 5]);\n');

const requests = [];
const server = createServer((req, res) => {
  if (!req.url.startsWith('/update/')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ data: [{ id: 'model-a', display_name: '模型甲' }], has_more: false }));
  }
  const name = req.url.slice('/update/'.length);
  requests.push(name);
  if (!existsSync(join(published, name))) return res.writeHead(404).end();
  createReadStream(join(published, name)).pipe(res);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;
writeFileSync(join(home, 'auth.json'), JSON.stringify({ anthropic: { baseUrl, apiKey: 'key-e2e' } }));
writeFileSync(join(home, 'settings.json'), JSON.stringify({ update: { auto: false, url: `${baseUrl}/update` } }));

// ---- 发版 ----
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const publicText = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
writeFileSync(join(work, 'keys.json'), JSON.stringify([publicText]));
const dist = join(work, 'dist');
for (const part of ['main', 'preload', 'renderer']) cpSync(join(app, 'dist', part), join(dist, part), { recursive: true });
mkdirSync(join(dist, 'kernel'));
cpSync(join(app, '../../target/debug', exe), join(dist, 'kernel', exe));
const extension = { darwin: 'dmg', win32: 'exe', linux: 'AppImage' }[process.platform];

/** 用改过的 dist 发一版，照发版流程打包、签名。 */
function publish(version, change) {
  const undo = change();
  const release = join(work, 'release');
  rmSync(release, { recursive: true, force: true });
  mkdirSync(release);
  writeFileSync(join(release, `Innotitan-${version}-test.${extension}`), 'installer');
  const run = (script, args, env = {}) =>
    execFileSync(process.execPath, [join(app, 'scripts', script), ...args], { env: { ...process.env, ...env }, stdio: 'inherit' });
  run('build-update.mjs', ['--platform', platform, '--version', version, '--dist', dist, '--release', release]);
  run('sign-update.mjs', [join(release, 'update'), join(work, 'keys.json')], {
    UPDATE_SIGNING_KEY: privateKey.export({ format: 'pem', type: 'pkcs8' }),
  });
  rmSync(published, { recursive: true, force: true });
  cpSync(join(release, 'update'), published, { recursive: true });
  requests.length = 0;
  undo();
}
const edit = (path, change) => () => {
  const file = join(dist, path);
  const before = readFileSync(file, 'utf8');
  writeFileSync(file, change(before));
  return () => writeFileSync(file, before);
};

// ---- 应用 ----
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const state = () => JSON.parse(readFileSync(join(home, 'updates/state.json'), 'utf8'));
async function until(what, check, seconds = 40) {
  let last;
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(100)) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      last = error;
    }
  }
  throw new Error(`等不到：${what}（${work}）${last ? `\n${last}` : ''}`);
}

async function attach(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => ((socket.onopen = resolve), (socket.onerror = reject)));
  let next = 0;
  const waiting = new Map();
  socket.onmessage = ({ data }) => waiting.get(JSON.parse(data).id)?.(JSON.parse(data));
  return (method, params = {}) =>
    new Promise((resolve) => {
      waiting.set((next += 1), ({ result }) => resolve(result));
      socket.send(JSON.stringify({ id: next, method, params }));
    });
}

// 重启后的进程不是这里起的：调试端口从用户数据目录的文件里读。
const portFile = join(userData, 'DevToolsActivePort');
let pid = 0;
process.on('exit', () => {
  try {
    if (pid) process.kill(pid, 'SIGKILL');
  } catch {
    // 已经退出。
  }
});

function start() {
  rmSync(portFile, { force: true });
  spawn(createRequire(import.meta.url)('electron'), ['.', '--remote-debugging-port=0'], {
    cwd: app,
    env: { ...process.env, INNOTITAN_HOME: home, INNOTITAN_DESKTOP_USER_DATA: userData, INNOTITAN_DESKTOP_UPDATE_KEY: publicText },
    stdio: 'ignore',
  });
}

/** 连上（重新）打开的应用。 */
async function connect() {
  const [port, path] = await until('调试端口', async () => {
    const lines = readFileSync(portFile, 'utf8').split('\n');
    return (await fetch(`http://127.0.0.1:${lines[0]}/json/version`)).ok && lines;
  });
  const browser = await attach(`ws://127.0.0.1:${port}${path}`);
  pid = (await browser('SystemInfo.getProcessInfo')).processInfo.find((item) => item.type === 'browser').id;
  const target = await until('页面', async () =>
    (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((item) => item.type === 'page' && item.url.startsWith('app://'))
  );
  const send = await attach(target.webSocketDebuggerUrl);
  const run = async (body) => {
    const reply = await send('Runtime.evaluate', { expression: `(async () => { ${body} })()`, awaitPromise: true, returnByValue: true });
    if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
    return reply.result.value;
  };
  return {
    run,
    version: () => run('return (await window.innotitan.updates.info()).version'),
    shot: async (name) => writeFileSync(join(work, `${name}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64')),
  };
}

async function gone(old) {
  await until('旧进程退出', () => {
    try {
      process.kill(old, 0);
      return false;
    } catch {
      return true;
    }
  });
}
async function kill() {
  process.kill(pid, 'SIGKILL');
  await gone(pid);
  rmSync(portFile, { force: true });
}
const notice = `document.querySelector('[data-testid="update-notice"]')`;
const button = `document.querySelector('[data-testid="update-restart"]')`;
const started = (page) => until('工作区', () => page.run(`return !!document.querySelector('[data-testid="workspace-toggle-chat"]')`));

/** 从菜单检查，等下载好，点“重启并更新”。 */
async function update(page, version) {
  await page.run(`window.innotitan.window.run('checkUpdates')`);
  await until(`${version} 下载好`, () => page.run(`return ${notice}?.innerText.includes('${version} 已经下载好') && !!${button}`), 60);
  await page.shot(`ready-${version}`);
  const old = pid;
  rmSync(portFile, { force: true });
  await page.run(`setTimeout(() => ${button}.click(), 50)`);
  await gone(old);
}

const current = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')).version;
start();
let page = await connect();
await started(page);
assert.equal(await page.version(), current);

// 没有新版：说已经是最新。
publish(current, () => () => {});
await page.run(`window.innotitan.window.run('checkUpdates')`);
await until('已经是最新', () => page.run(`return ${notice}?.innerText.includes('已经是最新版本（${current}）')`));

// 设置 → 关于：版本、来源、检查按钮。
await page.run(`[...document.querySelectorAll('button')].find((x) => x.innerText.trim() === '暂不需要')?.click()`);
await page.run(`[...${notice}.querySelectorAll('button')].find((x) => x.innerText === '关闭').click()`);
await page.run(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', ctrlKey: true, metaKey: true, bubbles: true }))`);
if (!(await page.run(`return !!document.querySelector('[data-testid="settings-nav-about"]')`))) {
  await page.run(`document.querySelector('[data-testid="workspace-settings-button"], button[title="设置"], button[aria-label="设置"]').click()`);
}
await until('设置', () => page.run(`return !!document.querySelector('[data-testid="settings-nav-about"]')`));
await page.run(`document.querySelector('[data-testid="settings-nav-about"]').click()`);
await until('关于', () => page.run(`return !!document.querySelector('[data-testid="update-check"]')`));
await sleep(300);
await page.shot('about');
assert.ok(await page.run(`return document.querySelector('[data-testid="about-settings"]').innerText.includes('${baseUrl}/update')`));
await page.run(`document.querySelector('[data-testid="update-check"]').click()`);
await until('按钮检查', async () => requests.length >= 2);

// 新版只改了主进程：只下清单和主进程所在的那一包。
publish('9.0.0', edit('main/main.mjs', (text) => `${text}\n// 9.0.0\n`));
await update(page, '9.0.0');
assert.equal(requests.length, 2, `下载了 ${requests}`);
page = await connect();
await started(page);
assert.equal(await page.version(), '9.0.0');
await until('确认能用', () => state().confirmed);

// 页面起不来：两次后退回 9.0.0。
publish('9.1.0', edit('renderer/index.html', () => '<!doctype html><title>坏了</title>'));
await update(page, '9.1.0');
page = await connect();
assert.equal(await page.version(), '9.1.0');
await kill();
start();
await connect();
assert.deepEqual([state().active, state().tries, state().confirmed], ['9.1.0', 2, false]);
await kill();
start();
page = await connect();
await started(page);
assert.equal(await page.version(), '9.0.0');
assert.deepEqual(state().rejected, ['9.1.0']);

// 主进程一加载就出错：当场退回，自己重开。
publish('9.2.0', edit('main/main.mjs', () => `throw new Error('坏版本');\n`));
await update(page, '9.2.0');
page = await connect();
await started(page);
assert.equal(await page.version(), '9.0.0');
assert.deepEqual(state().rejected, ['9.1.0', '9.2.0']);

await kill();
pid = 0;
server.close();
console.log(`热更新联调通过（${work}）`);
process.exit(0);
