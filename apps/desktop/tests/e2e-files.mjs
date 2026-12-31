// 右侧文件列表的联调：真 Electron + 真内核 + 假模型服务。看零件文件只换预览，对话和项目还是原来的；
// 模型知道用户在看哪个；主文件由用户或模型换了，项目 ID、对话跟着换；文件没了回到主文件；窄窗口盖在预览上面。
//
//   pnpm test:e2e 会跑；数据都在临时目录里。

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { launchApp, sleep } from './desktop-app.mjs';

const work = realpathSync.native(mkdtempSync(join(tmpdir(), 'innotitan-e2e-files-')));
const home = join(work, 'home');
const put = (path, content) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};
const bracket = join(home, 'projects/20270101-aaaaaa');
const box = join(home, 'projects/20270101-bbbbbb');
const describe = (dir, id, name) =>
  put(join(dir, '.innotitan/project.json'), JSON.stringify({ version: 1, id, name, nameSource: 'user', renderTarget: 'main.scad' }));
describe(bracket, 'id-bracket', '支架');
put(join(bracket, 'main.scad'), 'use <lib/nut.scad>\ncube([30, 20, 10]);\nnut();\n');
put(join(bracket, 'parts/lid.scad'), 'cylinder(h=40, r=3);\n');
put(join(bracket, 'lib/nut.scad'), 'module nut() translate([0, 0, 10]) cylinder(h=5, r=4);\n');
put(join(bracket, 'photo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe]));
describe(box, 'id-box', '盒子');
put(join(box, 'main.scad'), 'cube(3);\n');
put(join(home, 'projects.json'), JSON.stringify({ version: 1, active: '20270101-aaaaaa', folders: [] }));

const message = (block, delta, stopReason) => [
  { type: 'message_start', message: { id: 'msg_1', role: 'assistant', content: [], usage: { input_tokens: 10, output_tokens: 1 } } },
  { type: 'content_block_start', index: 0, content_block: block },
  { type: 'content_block_delta', index: 0, delta },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: stopReason }, usage: { output_tokens: 2 } },
  { type: 'message_stop' },
];
let calls = 0;
const call = (name, args) =>
  message(
    { type: 'tool_use', id: `call_${(calls += 1)}`, name, input: {} },
    { type: 'input_json_delta', partial_json: JSON.stringify(args) },
    'tool_use'
  );
const answer = (text) => message({ type: 'text', text: '' }, { type: 'text_delta', text }, 'end_turn');
const scripts = {
  场景改主: [
    call('replace_file', { file_path: 'main.scad', new_content: 'use <lib/nut.scad>\ncube([31, 20, 10]);\nnut();\n' }),
    call('create_file', { file_path: 'parts/leg.scad', content: 'cube([2, 2, 30]);\n' }),
    answer('改主完成'),
  ],
  场景换主: [call('set_render_target', { file_path: 'parts/leg.scad' }), answer('换主完成')],
  场景换回: [answer('换回完成')],
};
const requests = [];
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    const json = (value) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if (req.url.startsWith('/v1/models')) return json({ data: [{ id: 'model-a', display_name: '模型甲' }], has_more: false });
    const parsed = JSON.parse(body);
    if (String(parsed.system).startsWith('You name conversations')) return json({ content: [{ type: 'text', text: '假标题' }] });
    const history = JSON.stringify(parsed.messages);
    const name = Object.keys(scripts).sort((a, b) => history.lastIndexOf(b) - history.lastIndexOf(a))[0];
    requests.push({ name, history });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end((scripts[name].shift() ?? answer(`${name}收尾`)).map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''));
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
put(join(home, 'auth.json'), JSON.stringify({ anthropic: { baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey: 'key-e2e' } }));

const start = async () => {
  const app = await launchApp({ home, userData: join(work, 'user-data') });
  await app.inMain(`
    const { shell } = process.getBuiltinModule('module').createRequire(process.cwd() + '/')('electron');
    shell.showItemInFolder = (path) => { globalThis.revealed = path; };
    shell.trashItem = async (path) => process.getBuiltinModule('fs').renameSync(path, ${JSON.stringify(join(work, 'trash'))});
    win.setSize(1440, 900);`);
  await sleep(300);
  const title = () => app.inMain('return win.getTitle()');
  return {
    ...app,
    titled: (text) => app.until(`窗口标题 ${text}`, async () => (await title()) === `${text} — INNO Studio`, 10).catch(async (error) => {
      throw new Error(`${error.message}\n现在是：${await title()}`);
    }),
    /** 列表里的文件，主文件带 `*`；没打开时为 null。 */
    files: () => app.page.run(`
      const panel = document.querySelector('[data-testid="project-files"]');
      return panel && [...panel.querySelectorAll('[data-testid="project-file"]')].map((x) => x.dataset.path + (x.dataset.main === 'true' ? '*' : ''));`),
    view: (path) => app.page.run(`document.querySelector('[data-testid="project-file"][data-path="${path}"]').click()`),
    project: (name) => app.page.run(`[...document.querySelectorAll('[data-testid="project-rail-item"]')].find((x) => x.title === '${name}').click()`),
    selected: () => app.page.run(`return document.querySelector('[data-testid="project-rail-item"][aria-current="page"]')?.title`),
    contextMenu: (selector, item) => app.page.run(`
      const row = ${selector};
      const { left, top } = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: left + 20, clientY: top + 10, button: 2 }));
      for (let i = 0; i < 30; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        const found = [...document.querySelectorAll('[role="menuitem"]')].find((x) => x.innerText.trim().startsWith(${JSON.stringify(item)}));
        if (found) { found.click(); return; }
      }
      throw new Error('没有这个菜单项');`),
    async say(text, reply) {
      await app.expect('输入框', `
        let node = [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === '发送' || b.innerText.trim() === '发送');
        while (node && !node.querySelector('textarea')) node = node.parentElement;
        const input = node?.querySelector('textarea');
        if (!input || input.disabled) return false;
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(text)});
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 200));
        [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === '发送' || b.innerText.trim() === '发送').click();
        return true;`);
      await app.until(`回答 ${reply}`, () => app.page.run(`return document.body.innerText.includes('${reply}')`), 30);
      await sleep(800);
    },
    shot: (name) => app.page.send('Page.captureScreenshot', { format: 'png' }).then(({ result }) =>
      writeFileSync(join(work, `${name}.png`), Buffer.from(result.data, 'base64'))),
  };
};
const file = (path) => `document.querySelector('[data-testid="project-file"][data-path="${path}"]')`;
const info = () => JSON.parse(readFileSync(join(bracket, '.innotitan/project.json'), 'utf8'));
const dots = `[...document.querySelectorAll('[data-testid="project-file"]')].filter((x) => x.querySelector('.project-files__dot')).map((x) => x.dataset.path)`;

const app = await start();

// ---- 列表 ----
await app.titled('支架');
await app.until('图片也列出来', async () => (await app.files())?.length === 4, 10);
assert.deepEqual(await app.files(), ['main.scad*', 'lib/nut.scad', 'parts/lid.scad', 'photo.png'], '好几个模型文件时自己打开，主文件在最上面');
await app.view('photo.png');
await sleep(300);
await app.titled('支架');

// ---- 看零件：只换预览 ----
await app.view('parts/lid.scad');
await app.titled('支架 / parts/lid.scad');
assert.equal(await app.selected(), '支架');
await app.expect('顶栏带上文件', `return document.querySelector('[data-testid="workspace-model-title"]').innerText.includes('支架 / parts/lid.scad')`);
await app.expect('零件渲染完', `return document.querySelector('[data-testid="workspace-model-title"]').innerText.includes('已渲染')`);
await app.shot('lid');
assert.equal(info().renderTarget, 'main.scad');
assert.equal((await app.page.run(`return document.querySelectorAll('[data-testid="project-rail-item"]').length`)), 2, '零件不能变成项目');

// ---- 看着零件说话：模型改别的文件，预览不跳 ----
await app.say('场景改主', '改主完成');
assert.match(requests.find((r) => r.name === '场景改主').history, /currently viewing parts\/lid\.scad in the preview, not the render target main\.scad/);
assert.match(readFileSync(join(bracket, 'main.scad'), 'utf8'), /31/);
await app.titled('支架 / parts/lid.scad');
await app.expect('改过的有标记', `return JSON.stringify(${dots}.sort()) === '["main.scad","parts/leg.scad"]'`);
await app.shot('dots');

// ---- 只有模块的文件：提示，不是报错 ----
await app.view('lib/nut.scad');
await app.titled('支架 / lib/nut.scad');
await app.expect('提示没有模型', `return document.body.innerText.includes('这个文件没有可显示的模型')`);
assert.ok(!(await app.page.run(`return !!document.querySelector('[data-testid="preview-error"]')`)));
await app.expect('顶栏不算失败', `return document.querySelector('[data-testid="workspace-model-title"]').innerText.includes('没有模型')`);
await app.shot('empty');
await app.expect('对话还在', `return document.body.innerText.includes('改主完成')`);

// ---- 模型换主文件：预览跟着换，项目和对话不变 ----
await app.say('场景换主', '换主完成');
await app.titled('支架');
await app.until('主文件标记换了', async () => (await app.files())[0] === 'parts/leg.scad*', 10);
assert.deepEqual([info().id, info().renderTarget], ['id-bracket', 'parts/leg.scad']);
assert.ok(await app.page.run(`return document.body.innerText.includes('改主完成')`), '对话丢了');
assert.equal(await app.selected(), '支架');

// ---- 用户换回来：同一段对话下一轮就用新的主文件 ----
await app.contextMenu(file('main.scad'), '设为主文件');
await app.until('存进 project.json', async () => info().renderTarget === 'main.scad' && info().id === 'id-bracket', 10);
await app.titled('支架');
await app.say('场景换回', '换回完成');
const sessions = readdirSync(join(home, 'sessions')).filter((name) => name.endsWith('.jsonl'));
assert.equal(sessions.length, 1, '换主文件不能开新对话');
const targets = readFileSync(join(home, 'sessions', sessions[0]), 'utf8').trim().split('\n').map(JSON.parse).filter((line) => line.type === 'renderTarget');
assert.equal(targets.at(-1).path, 'main.scad');
await app.contextMenu(file('photo.png'), '在');
await app.until('在文件管理器里显示那个文件', async () => (await app.inMain('return globalThis.revealed')) === join(bracket, 'photo.png'), 10);

// ---- 换项目：只有一个文件时收着；回来从主文件看起 ----
await app.view('parts/lid.scad');
await app.titled('支架 / parts/lid.scad');
await app.project('盒子');
await app.titled('盒子');
await app.until('只有一个文件时收着', async () => (await app.files()) === null, 10);
await app.project('支架');
await app.titled('支架');

// ---- 正在看的文件在外面删了：回到主文件 ----
await app.view('parts/leg.scad');
await app.titled('支架 / parts/leg.scad');
rmSync(join(bracket, 'parts/leg.scad'));
await app.page.run(`window.dispatchEvent(new Event('focus'))`);
await app.titled('支架');
await app.until('列表里去掉', async () => !(await app.files()).includes('parts/leg.scad'), 10);

// ---- 窄窗口：盖在预览上面，不挤模型 ----
const previewWidth = () => app.page.run(`return Math.round(document.querySelector('.ai-first-workspace').getBoundingClientRect().width)`);
await app.inMain('win.setSize(1000, 700)');
await app.until('窄了先收起', async () => (await app.files()) === null, 10);
const width = await previewWidth();
await app.menu('toggleFiles');
await app.until('盖着打开', async () => (await app.files()) !== null, 10);
assert.equal(await previewWidth(), width);
await app.shot('narrow');
await app.inMain('win.setSize(1440, 900)');
await app.until('宽了照旧开着', async () => (await app.files()) !== null, 10);

// ---- 收起后重开还是收着，从主文件看起 ----
await app.view('parts/lid.scad');
await app.titled('支架 / parts/lid.scad');
await app.page.run(`document.querySelector('[data-testid="toggle-project-files"]').click()`);
await app.until('收起', async () => (await app.files()) === null, 10);
await sleep(500);
await app.quit();
assert.equal(info().renderTarget, 'main.scad');

const again = await start();
await again.titled('支架');
assert.equal(await again.files(), null);
assert.ok(await again.page.run(`return document.body.innerText.includes('换回完成')`), '重开后对话不见了');
await again.menu('toggleFiles');
await again.until('再打开', async () => (await again.files()) !== null, 10);

// ---- 看着零件时删项目 ----
await again.view('parts/lid.scad');
await again.titled('支架 / parts/lid.scad');
await again.contextMenu(`[...document.querySelectorAll('[data-testid="project-rail-item"]')].find((x) => x.title === '支架')`, '删除');
await again.expect('确认删除', `
  const button = [...document.querySelectorAll('[role="dialog"] button, [role="alertdialog"] button')].find((x) => x.innerText.trim() === '删除');
  button?.click();
  return !!button;`);
await again.titled('盒子');
await again.until('整个目录进回收站', async () => existsSync(join(work, 'trash/parts/lid.scad')), 10);
await sleep(600);
await again.quit();
assert.deepEqual(readdirSync(join(home, 'projects')).filter((name) => !name.startsWith('.')), ['20270101-bbbbbb']);

server.close();
console.log(`文件列表联调通过（${work}）`);
process.exit(0);
