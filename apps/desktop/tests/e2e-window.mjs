// 窗口和菜单的联调：真 Electron + 真内核。第一次启动从应用菜单走一遍命令、缩放，新建项目后马上退出；
// 第二次启动按 Windows 的排版，检查窗口照上次的样子打开、文件没丢、标题栏里的菜单能用。
//
//   pnpm test:e2e 会跑；数据都在临时目录里。

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchApp, sleep } from './desktop-app.mjs';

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

const launch = (platform) => launchApp({ home, userData: join(work, 'user-data'), platform });
const expanded = (id) => `document.querySelector('[data-testid="${id}"]').getAttribute('aria-expanded')`;
const scadFiles = () => readdirSync(projects, { recursive: true }).filter((name) => String(name).endsWith('.scad'));
const inProject = /^\d{8}-[0-9a-z]{6}[\\/]main\.scad$/;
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

await first.menu('settings');
await first.expect('打开设置', `return !!document.querySelector('[data-testid="settings-nav-feedback"]')`);
await first.page.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
await first.expect('设置关掉', `return !document.querySelector('[data-testid="settings-nav-feedback"]')`);
assert.match(await first.inMain('return win.getTitle()'), /^main — /);

await first.menu('save');
await first.expect('保存的提示', `return document.body.innerText.includes('已保存')`);
assert.equal(scadFiles().length, 1, '保存不能多出文件');
assert.match(scadFiles()[0], inProject);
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
assert.ok(scadFiles().every((name) => inProject.test(name)), `新项目不在自己的目录里：${scadFiles()}`);
const saved = JSON.parse(readFileSync(join(work, 'user-data', 'window.json'), 'utf8'));
assert.equal(saved.zoom, zoom);

// ---- 第二次：Windows 的排版，用标题栏里的菜单 ----
const second = await launch('win32');
const reopened = await second.inMain('return { bounds: win.getNormalBounds(), zoom: win.webContents.getZoomFactor() }');
assert.ok(Math.abs(reopened.zoom - zoom) < 0.001, `缩放没有恢复：${reopened.zoom}`);
// 比屏幕大的收进屏幕。
assert.deepEqual([reopened.bounds.width, reopened.bounds.height], [Math.min(saved.bounds.width, area.width), Math.min(saved.bounds.height, area.height)]);
const bar = await second.page.run(`
  const controls = document.querySelector('[data-testid="window-controls"]');
  const actionsRight = document.querySelector('.workspace-header-actions').getBoundingClientRect().right;
  return {
    menus: [...document.querySelectorAll('.web-menubar__trigger')].map((x) => x.innerText),
    controlsCount: controls?.querySelectorAll('button').length ?? 0,
    controlsLeft: controls?.getBoundingClientRect().left ?? 0,
    actionsRight,
  }`);
assert.deepEqual(bar.menus, ['文件', '编辑', '视图', '模型', '帮助']);
assert.equal(bar.controlsCount, 3, 'Windows 排版下应有三个窗口控制按钮');
assert.ok(bar.controlsLeft >= bar.actionsRight, `窗口按钮不能和工具区重叠：${JSON.stringify(bar)}`);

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

// 没有首页；工程模板在“文件”菜单里，选一个就是新项目。
assert.equal(await second.page.run(`return document.querySelectorAll('a[href="/home/"]').length`), 0, '还有回到首页的入口');
await second.page.run(`document.querySelectorAll('.web-menubar__trigger')[0].click()`);
await second.expect('“文件”菜单', opened('文件'));
await second.page.run(`[...document.querySelectorAll('[role="menu"] button')].find((x) => x.innerText.includes('从模板新建')).click()`);
await second.expect('模板对话框', `return document.querySelectorAll('[data-testid="template-dialog"] button').length > 1`);
await second.page.run(`[...document.querySelectorAll('[data-testid="template-dialog"] button')].find((x) => x.innerText.includes('双孔 L 支架')).click()`);
await second.expect('对话框关掉', `return !document.querySelector('[data-testid="template-dialog"]')`);
await second.until('模板建成项目', async () => scadFiles().length === 3 && (await second.inMain('return win.getTitle()')).startsWith('双孔 L 支架'), 15);
assert.ok(scadFiles().every((name) => inProject.test(name)), `模板不在自己的目录里：${scadFiles()}`);
await second.expect('模板渲染完', `return document.body.innerText.includes('已完成')`);
await second.quit();

server.close();
console.log(`窗口和菜单联调通过（${work}）`);
process.exit(0);
