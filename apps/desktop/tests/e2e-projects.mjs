// 项目管理的联调：真 Electron + 真内核。旧版平铺的工作区拆成一个目录一个项目；打开文件夹（系统对话框换成固定的回答）；
// 改名写进项目目录；删项目进回收站、打开的文件夹只从列表去掉；应用外面改了文件能读回来；文件夹不见了能重新指定。
//
//   pnpm test:e2e 会跑；数据都在临时目录里。

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { launchApp, sleep } from './desktop-app.mjs';
import { listProjects } from './project-files.mjs';

const work = realpathSync.native(mkdtempSync(join(tmpdir(), 'innotitan-e2e-projects-')));
const home = join(work, 'home');
const put = (path, content) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};

// 旧版的样子：两个项目平铺着，一个带零件。
put(join(home, 'projects/case.scad'), 'use <lib/nut.scad>\ncube([30, 20, 10]);\nnut();\n');
put(join(home, 'projects/lib/nut.scad'), 'module nut() translate([0, 0, 10]) cylinder(h=5, r=4);\n');
put(join(home, 'projects/new_project_1.scad'), 'cube([5, 5, 5]);\n');
put(join(home, 'projects/.innotitan/desktop.json'), JSON.stringify({
  version: 1, fileIds: { 'case.scad': 'id-case', 'new_project_1.scad': 'id-one', 'lib/nut.scad': 'id-nut' }, renderTarget: 'case.scad', savedAt: 1,
}));
const conversation = {
  version: 1, conversationId: 'web-file-conv:id-case', title: '旧对话', projectFileId: null, threadId: 't-old',
  messagesJson: JSON.stringify([{ id: 'm1', type: 'user', parts: [{ type: 'text', text: '以前说过的话' }], timestamp: 1 }]),
  createTime: '2026-12-01T00:00:00.000Z', updateTime: '2026-12-01T00:00:00.000Z',
};
put(join(home, 'conversations', `${encodeURIComponent(conversation.conversationId)}.json`), JSON.stringify(conversation));

// 别处的文件夹。
const bracket = join(work, '支架');
put(join(bracket, 'bracket.scad'), 'include <parts/arm.scad>\ncube([40, 4, 4]);\narm();\n');
put(join(bracket, 'parts/arm.scad'), 'module arm() cube([4, 40, 4]);\n');
put(join(bracket, 'photo.raw'), 'keep me');

const server = createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ data: [{ id: 'model-a', display_name: '模型甲' }], has_more: false }));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
put(join(home, 'auth.json'), JSON.stringify({ anthropic: { baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey: 'key-e2e' } }));

const start = async () => {
  const app = await launchApp({ home, userData: join(work, 'user-data') });
  // 系统对话框和回收站不能真的弹、真的删：换成固定的回答，删的挪到旁边。
  await app.inMain(`
    const { dialog, shell } = process.getBuiltinModule('module').createRequire(process.cwd() + '/')('electron');
    globalThis.folder = null;
    win.webContents.session.on('will-download', (event) => event.preventDefault());
    dialog.showOpenDialog = async () => ({ canceled: !globalThis.folder, filePaths: [globalThis.folder].filter(Boolean) });
    shell.trashItem = async (path) => process.getBuiltinModule('fs').renameSync(path, ${JSON.stringify(join(work, 'trash'))});`);
  return {
    ...app,
    names: () => app.page.run(`return [...document.querySelectorAll('[data-testid="project-rail-item"]')].map((x) => x.title).sort()`),
    title: () => app.inMain('return win.getTitle()'),
    open: async (path) => {
      await app.inMain(`globalThis.folder = ${JSON.stringify(path)}`);
      await app.menu('openFolder');
    },
  };
};
const rail = (name) => `[...document.querySelectorAll('[data-testid="project-rail-item"]')].find((x) => x.title === ${JSON.stringify(name)})`;
const contextMenu = (app, name, item) =>
  app.page.run(`
    const row = ${rail(name)};
    const { left, top } = row.getBoundingClientRect();
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: left + 20, clientY: top + 20, button: 2 }));
    for (let i = 0; i < 30; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const found = [...document.querySelectorAll('[role="menuitem"]')].find((x) => x.innerText.trim() === ${JSON.stringify(item)});
      if (found) { found.click(); return true; }
    }
    throw new Error('没有这个菜单项：' + [...document.querySelectorAll('[role="menuitem"]')].map((x) => x.innerText.trim()));`);
const confirm = (app, label) =>
  app.expect(`对话框里的“${label}”`, `
    const button = [...document.querySelectorAll('[role="dialog"] button, [role="alertdialog"] button')].find((x) => x.innerText.trim() === '${label}');
    if (!button) return false;
    window.__dialogText = button.closest('[role="dialog"], [role="alertdialog"]').innerText;
    button.click();
    return true;`);
const byId = (id) => listProjects(home).find((project) => project.info.id === id);

const app = await start();

// ---- 迁移 ----
assert.deepEqual(await app.names(), ['case', 'new_project_1']);
const old = byId('id-case');
assert.match(old.key, /^\d{8}-[0-9a-z]{6}$/);
assert.deepEqual(readdirSync(join(old.dir, 'lib')), ['nut.scad']);
assert.match(await app.title(), /^case — /);
await app.expect('以前的对话还在', `return document.body.innerText.includes('以前说过的话')`);
await app.expect('带零件的模型能渲染', `return document.body.innerText.includes('已完成')`);
const backups = readdirSync(join(home, 'backups'));
assert.ok(existsSync(join(home, 'backups', backups.find((name) => name.startsWith('projects-')), 'case.scad')), '没有留备份');

// ---- 改名：只改信息，目录不动 ----
await contextMenu(app, 'new_project_1', '重命名');
await app.expect('改名输入框', `
  const input = document.querySelector('[data-testid="project-rename-input"]');
  if (!input) return false;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '小方块');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 100));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  return true;`);
await app.until('名字写进 project.json', async () => byId('id-one').info.name === '小方块' && byId('id-one').info.nameSource === 'user', 10);

// ---- 打开文件夹 ----
await app.open(null);
await sleep(500);
assert.equal((await app.names()).length, 2, '取消后不该多出项目');
await app.open(home);
await app.expect('范围太大的不给开', `return document.body.innerText.includes('范围太大')`);
await app.open(bracket);
await app.until('窗口换到打开的文件夹', async () => (await app.title()).startsWith('支架 — '), 10);
assert.deepEqual(await app.names(), ['case', '小方块', '支架'].sort());
const infoPath = join(bracket, '.innotitan/project.json');
assert.equal(JSON.parse(readFileSync(infoPath, 'utf8')).renderTarget, 'bracket.scad');
await app.open(bracket);
await sleep(500);
assert.equal((await app.names()).length, 3, '同一个文件夹不能开两份');

// 应用外面改了文件，窗口回到前面时读回来，不会被旧内容盖掉。
await app.expect('渲染完', `return document.body.innerText.includes('已完成')`);
writeFileSync(join(bracket, 'bracket.scad'), 'cube([41, 5, 5]); // 外面改的\n');
await app.page.run(`window.dispatchEvent(new Event('focus'))`);
await app.expect('读回外面的修改', `return (await window.innotitan.workspace.changes()).changed.length === 0`);
await sleep(800);
assert.equal(readFileSync(join(bracket, 'bracket.scad'), 'utf8'), 'cube([41, 5, 5]); // 外面改的\n');

// 项目包只装正在看的项目，路径从项目目录算起。
await app.page.run(`
  const create = URL.createObjectURL;
  URL.createObjectURL = (blob) => { (window.__blobs ??= []).push(blob); return create.call(URL, blob); };`);
await app.menu('saveProject');
await app.expect('项目包写出来', `
  const button = document.querySelector('[data-testid="project-package-run"]');
  if (button && !window.__asked) button.click();
  window.__asked ||= !!button;
  for (const blob of window.__blobs ?? []) {
    const text = new TextDecoder('latin1').decode(await blob.arrayBuffer());
    if (text.startsWith('PK')) window.__zipText = text;
  }
  if (!window.__zipText) return false;
  return true;`);
const zip = await app.page.run('return window.__zipText');
assert.ok(zip.includes('bracket.scad') && zip.includes('parts/arm.scad'), '项目包里少了文件');
assert.ok(!/ext-|nut\.scad|\d{8}-[0-9a-z]{6}/.test(zip), '项目包里混进了别的项目或目录名');
await app.expect('项目包对话框关掉', `return !document.querySelector('.project-package-dialog')`);

// ---- 移除、删除 ----
const other = join(work, '盒子');
put(join(other, 'main.scad'), 'cube(3);\n');
put(join(other, 'lid.scad'), 'cube(2);\n');
await app.open(other);
await app.until('打开第二个文件夹', async () => (await app.names()).includes('盒子'), 10);
await contextMenu(app, '盒子', '从列表移除');
await confirm(app, '移除');
assert.match(await app.page.run('return window.__dialogText'), /文件都不会动/);
await app.until('从列表去掉', async () => !(await app.names()).includes('盒子'), 10);
await contextMenu(app, '小方块', '删除');
await confirm(app, '删除');
assert.match(await app.page.run('return window.__dialogText'), /回收站/);
await app.until('目录进回收站', async () => existsSync(join(work, 'trash/main.scad')), 10);
await sleep(600);
await app.quit();
assert.deepEqual(readdirSync(other).sort(), ['.innotitan', 'lid.scad', 'main.scad'], '移除不能动文件');
assert.deepEqual(listProjects(home).map((project) => project.info.id), ['id-case'], '删掉的项目又写回来了');
assert.deepEqual(JSON.parse(readFileSync(join(home, 'projects.json'), 'utf8')).folders.map((folder) => folder.path), [bracket]);

// ---- 文件夹挪走后重开：提示找不到，重新指定 ----
const moved = join(work, '挪走的支架');
renameSync(bracket, moved);
const again = await start();
assert.deepEqual(await again.names(), ['case']);
await again.expect('提示找不到', `return document.body.innerText.includes('找不到项目“支架”的文件夹')`);
assert.ok(!existsSync(bracket), '不能在原处重新建一个');
await again.inMain(`globalThis.folder = ${JSON.stringify(moved)}`);
await again.page.run(`[...document.querySelectorAll('[data-sonner-toast] button')].find((x) => x.innerText.trim() === '重新指定…').click()`);
await again.until('重新指定后回到列表', async () => (await again.names()).includes('支架'), 10);
await again.expect('提示收起', `return !document.body.innerText.includes('找不到项目')`);
await again.page.send('Page.captureScreenshot', { format: 'png' }).then(({ result }) =>
  writeFileSync(join(work, 'projects.png'), Buffer.from(result.data, 'base64'))
);
await again.quit();
assert.ok(existsSync(join(moved, 'photo.raw')));
assert.equal(JSON.parse(readFileSync(join(home, 'projects.json'), 'utf8')).folders[0].path, moved);

server.close();
console.log(`项目管理联调通过（${work}）`);
process.exit(0);
