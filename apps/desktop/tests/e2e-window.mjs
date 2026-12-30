// 窗口和菜单的联调：真 Electron + 真内核。第一次启动从应用菜单走一遍命令、缩放，新建项目后马上退出；
// 第二次启动按 Windows 的排版，检查窗口照上次的样子打开、文件没丢、标题栏里的菜单能用。
//
//   pnpm test:e2e 会跑；数据都在临时目录里。

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'innotitan-e2e-window-'));
const home = join(work, 'home');
const projects = join(home, 'projects');
mkdirSync(projects, { recursive: true });
writeFileSync(join(projects, 'main.scad'), 'cube([200, 10, 10]);\n');

const server = createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ data: [{ id: 'model-a', display_name: '模型甲' }], has_more: false }));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;
writeFileSync(join(home, 'auth.json'), JSON.stringify({ anthropic: { baseUrl, apiKey: 'key-e2e' } }));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 连上一个调试端口，返回“执行表达式”的函数。 */
async function attach(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => ((socket.onopen = resolve), (socket.onerror = reject)));
  let next = 0;
  const waiting = new Map();
  socket.onmessage = ({ data }) => {
    const reply = JSON.parse(data);
    waiting.get(reply.id)?.(reply);
  };
  const send = (method, params) =>
    new Promise((resolve) => {
      waiting.set((next += 1), resolve);
      socket.send(JSON.stringify({ id: next, method, params }));
    });
  return {
    close: () => socket.close(),
    send,
    async run(body) {
      const { result } = await send('Runtime.evaluate', {
        expression: `(async () => { ${body} })()`,
        awaitPromise: true,
        returnByValue: true,
      });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value;
    },
  };
}

async function launch(platform) {
  const child = spawn(createRequire(import.meta.url)('electron'), ['--inspect=0', '.', '--remote-debugging-port=0'], {
    cwd: join(here, '..'),
    env: {
      ...process.env,
      INNOTITAN_HOME: home,
      INNOTITAN_DESKTOP_USER_DATA: join(work, 'user-data'),
      ...(platform ? { INNOTITAN_DESKTOP_PLATFORM: platform } : {}),
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  process.on('exit', () => child.kill('SIGKILL'));
  let log = '';
  child.stderr.on('data', (chunk) => (log += chunk));
  const exited = new Promise((resolve) => child.on('exit', resolve));
  const until = async (what, check, seconds = 40) => {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(100)) {
      const value = await check().catch(() => null);
      if (value) return value;
    }
    throw new Error(`等不到：${what}\n${log.slice(-2000)}`);
  };
  const main = await attach(await until('主进程调试端口', async () => log.match(/Debugger listening on (ws:\S+)/)?.[1]));
  const devtools = await until('页面调试端口', async () => log.match(/DevTools listening on ws:\/\/([^/]+)/)?.[1]);
  const target = await until('页面', async () => {
    const list = await (await fetch(`http://${devtools}/json`)).json();
    return list.find((item) => item.type === 'page' && item.url.startsWith('app://'));
  });
  const page = await attach(target.webSocketDebuggerUrl);
  const electron = `const { app, BrowserWindow, Menu, screen } = process.getBuiltinModule('module').createRequire(process.cwd() + '/')('electron'); const win = BrowserWindow.getAllWindows()[0];`;
  const inMain = (body) => main.run(`${electron} ${body}`);
  await until('工作区', () => page.run(`return !!document.querySelector('[data-testid="workspace-toggle-chat"]')`));
  await sleep(800);
  // 第一次打开的新手引导。
  await page.run(`[...document.querySelectorAll('button')].find((x) => x.innerText.trim() === '暂不需要')?.click()`);
  await sleep(500);
  return {
    inMain,
    page,
    until,
    exited,
    menu: (id) => inMain(`Menu.getApplicationMenu().getMenuItemById(${JSON.stringify(id)}).click()`),
    expect: (what, body) => until(what, () => page.run(body), 10),
    async quit() {
      await inMain('setTimeout(() => app.quit(), 0)');
      main.close(); // 接着调试器时 Node 不肯退出。
      const code = await Promise.race([exited, sleep(15000).then(() => 'timeout')]);
      assert.equal(code, 0, `退出不了：${code}`);
    },
  };
}

const expanded = (id) => `document.querySelector('[data-testid="${id}"]').getAttribute('aria-expanded')`;
const scadFiles = () => readdirSync(projects, { recursive: true }).filter((name) => String(name).endsWith('.scad'));
const mac = process.platform === 'darwin';

// ---- 第一次：本机的排版，从应用菜单操作 ----
const first = await launch();
const layout = await first.page.run(`
  const header = document.querySelector('.glass-header');
  const style = getComputedStyle(header);
  return { os: document.documentElement.dataset.os, height: header.offsetHeight, left: parseFloat(style.paddingLeft),
    drag: style.webkitAppRegion, button: getComputedStyle(header.querySelector('button')).webkitAppRegion,
    pageMenu: !!document.querySelector('.web-menubar') }`);
assert.deepEqual(layout, {
  os: mac ? 'darwin' : process.platform === 'win32' ? 'win32' : 'linux',
  height: 44,
  left: mac ? 80 : 0,
  drag: 'drag',
  button: 'no-drag',
  pageMenu: !mac,
});
assert.match(await first.inMain('return win.getTitle()'), /^main — /);

for (const [id, button] of [['toggleProjects', 'workspace-toggle-projects'], ['toggleChat', 'workspace-toggle-chat']]) {
  const before = await first.page.run(`return ${expanded(button)}`);
  await first.menu(id);
  await first.expect(`${id} 生效`, `return ${expanded(button)} !== '${before}'`);
  await sleep(400);
  await first.menu(id);
  await first.expect(`${id} 还原`, `return ${expanded(button)} === '${before}'`);
  await sleep(400);
}

// 切到正交投影：视角不变，整根长条还在画面里（以前会转到端面再放得很大）。相机没有对外的接口，从 React 里找。
const camera = `
  const button = document.querySelector('[data-testid="preview-toggle-orthographic"]');
  let controls = null;
  for (let fiber = button[Object.keys(button).find((k) => k.startsWith('__reactFiber'))]; fiber && !controls; fiber = fiber.return)
    for (let hook = fiber.memoizedState; hook?.next !== undefined && !controls; hook = hook.next)
      if (hook.memoizedState?.current?.fitToSphere) controls = hook.memoizedState.current;
  const { theta, phi } = controls._spherical;
  const { type, zoom, left, right, top, bottom } = controls.camera;
  return { type, theta, phi, moving: controls.active, seen: Math.min(right - left, top - bottom) / zoom };`;
const settled = (type) =>
  first.until(type, async () => {
    const now = await first.page.run(camera);
    return now.type === type && !now.moving && now;
  }, 20);
const toggle = `document.querySelector('[data-testid="preview-toggle-orthographic"]').click()`;
await first.expect('模型渲染完', `return document.body.innerText.includes('已完成')`);
await sleep(500);
const perspective = await settled('PerspectiveCamera');
await first.page.run(toggle);
await sleep(500);
const flat = await settled('OrthographicCamera');
assert.ok(Math.abs(flat.theta - perspective.theta) < 0.01 && Math.abs(flat.phi - perspective.phi) < 0.01, `视角变了：${JSON.stringify([perspective, flat])}`);
assert.ok(flat.seen > 200 && flat.seen < 300, `画面里能看到 ${flat.seen} mm，模型长 200 mm`);
await first.page.run(toggle);
await settled('PerspectiveCamera');

// 首页是启动页，不是空白页；从那里回到原来的项目。
await first.page.run(`document.querySelector('a[href="/home/"]').click()`);
await first.expect('首页', `return !!document.querySelector('[data-testid="welcome-screen"]')`);
await first.menu('settings');
await first.expect('首页上打开设置', `return !!document.querySelector('[data-testid="settings-nav-feedback"]')`);
await first.page.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
await first.expect('设置关掉', `return !document.querySelector('[data-testid="settings-nav-feedback"]')`);
await first.page.run(`document.querySelector('[data-testid="welcome-enter-workspace"]').click()`);
await first.expect('回到工作区', `return !!document.querySelector('[data-testid="workspace-toggle-chat"]')`);
assert.match(await first.inMain('return win.getTitle()'), /^main — /);

await first.menu('save');
await first.expect('保存的提示', `return document.body.innerText.includes('已保存')`);
assert.deepEqual(scadFiles(), ['main.scad'], '保存不能给文件改名');
await first.menu('export');
await first.expect('导出对话框', `return !!document.querySelector('[role="dialog"]')`);
await first.page.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);

// 放大后标题栏留的位置不变（系统按钮不跟着缩放），窗口不会小到变成手机版。
// 小屏幕放不到 125%（GitHub 的 macOS 机器只有 1024 宽），按这块屏幕能放到的算。
await first.inMain('win.setSize(1000, 700)');
const area = await first.inMain('return screen.getDisplayMatching(win.getBounds()).workArea');
const zoom = [1.25, 1.1].find((step) => 900 * step <= area.width);
assert.ok(zoom, `屏幕太小，测不了放大：${area.width}`);
await first.menu('zoomIn');
await first.menu('zoomIn');
await first.expect('放大', `return getComputedStyle(document.documentElement).getPropertyValue('--window-zoom') === '${zoom}'`);
const zoomed = await first.inMain('return { size: win.getSize(), min: win.getMinimumSize() }');
assert.ok(zoomed.size[0] >= zoomed.min[0] && zoomed.min[0] > 900, JSON.stringify(zoomed));
if (mac) {
  const left = await first.page.run(`return parseFloat(getComputedStyle(document.querySelector('.glass-header')).paddingLeft)`);
  assert.ok(Math.abs(left - 80 / zoom) < 0.1, `标题栏左边留了 ${left}`);
}

// 新建完马上退出：页面拦着不让关也得能退，文件要写进磁盘。
await first.page.run(`window.addEventListener('beforeunload', (event) => event.preventDefault())`);
await first.menu('newProject');
await sleep(120);
await first.quit();
assert.equal(scadFiles().length, 2, `新项目没有写盘：${scadFiles()}`);
const saved = JSON.parse(readFileSync(join(work, 'user-data', 'window.json'), 'utf8'));
assert.equal(saved.zoom, zoom);

// ---- 第二次：Windows 的排版，用标题栏里的菜单 ----
const second = await launch('win32');
const reopened = await second.inMain('return { bounds: win.getNormalBounds(), zoom: win.webContents.getZoomFactor() }');
assert.ok(Math.abs(reopened.zoom - zoom) < 0.001, `缩放没有恢复：${reopened.zoom}`);
// 比屏幕大的收进屏幕。
assert.deepEqual([reopened.bounds.width, reopened.bounds.height], [Math.min(saved.bounds.width, area.width), Math.min(saved.bounds.height, area.height)]);
const bar = await second.page.run(`
  const right = [...document.querySelectorAll('.glass-header button, .glass-header a')].map((x) => x.getBoundingClientRect().right);
  return { menus: [...document.querySelectorAll('.web-menubar__trigger')].map((x) => x.innerText), room: (innerWidth - Math.max(...right)) * ${zoom} }`);
assert.deepEqual(bar.menus, ['文件', '编辑', '视图', '模型', '帮助']);
assert.ok(bar.room >= 100, `没有给窗口按钮留位置：${bar.room}`);

const before = await second.page.run(`return ${expanded('workspace-toggle-chat')}`);
await second.page.run(`document.querySelectorAll('.web-menubar__trigger')[2].click()`);
await second.expect('视图菜单', `return document.querySelector('[role="menu"]')?.innerText.includes('Ctrl+J')`);
await second.page.send('Page.captureScreenshot', { format: 'png' }).then(({ result }) =>
  writeFileSync(join(work, 'menu.png'), Buffer.from(result.data, 'base64'))
);
await second.page.run(`[...document.querySelectorAll('[role="menu"] button')].find((x) => x.innerText.includes('对话')).click()`);
await second.expect('菜单收起并生效', `return !document.querySelector('[role="menu"]') && ${expanded('workspace-toggle-chat')} !== '${before}'`);
// 键盘：F10 打开，→ 换到“编辑”，Esc 关。
const key = (name) => second.page.run(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '${name}' }))`);
const opened = (label) => `return document.querySelector('[role="menu"]')?.getAttribute('aria-label') === '${label}'`;
await key('F10');
await second.expect('F10 打开“文件”', opened('文件'));
await key('ArrowRight');
await second.expect('→ 换到“编辑”', opened('编辑'));
await key('Escape');
await second.expect('Esc 关掉菜单', `return !document.querySelector('[role="menu"]')`);
await second.quit();

server.close();
console.log(`窗口和菜单联调通过（${work}）`);
process.exit(0);
