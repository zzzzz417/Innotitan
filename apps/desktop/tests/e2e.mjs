// 端到端：假后端 + 真内核 + 真 Electron（Web 端界面）。在工作区里发一句话，模型改文件、截图，
// 渲染全部经界面里的 OpenSCAD WASM；项目文件和对话记录落在数据目录里。
//
//   pnpm test:e2e（会先 cargo build 内核、pnpm build 界面）
//
// 数据目录和界面的浏览器存储都在临时目录里，不碰 ~/.innotitan。

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const app = join(here, '..');
const work = mkdtempSync(join(tmpdir(), 'innotitan-e2e-'));
const home = join(work, 'home');

const tiers = {
  code: 200,
  message: 'ok',
  data: {
    defaultTierCode: 'high',
    maxAgentSteps: 10,
    tiers: [{ code: 'high', label: '高', description: '强', supportsImages: true, supportsWebSearch: false }],
  },
};

const usage = { input_tokens: 10, output_tokens: 2 };
const call = (id, name, args) => {
  const item = { type: 'function_call', id: `fc_${id}`, call_id: id, name, arguments: JSON.stringify(args) };
  return [
    { type: 'response.output_item.added', output_index: 0, item: { ...item, arguments: '' } },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { usage } },
  ];
};
const answer = (text) => [
  { type: 'response.output_item.added', output_index: 0, item: { type: 'message', id: 'm1' } },
  { type: 'response.output_text.delta', output_index: 0, item_id: 'm1', delta: text },
  { type: 'response.output_item.done', output_index: 0, item: { type: 'message', id: 'm1', content: [{ type: 'output_text', text }] } },
  { type: 'response.completed', response: { usage } },
];
const steps = [
  call('call_1', 'replace_file', { new_content: 'cube([20, 20, 20]);\n' }),
  call('call_2', 'get_preview_screenshot', {}),
  answer('**做好了**：20 毫米的立方体。'),
];
const requests = [];

const server = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/api/sso/userinfo') {
      const user = { userId: '42', username: 'e2e', nickname: 'E2E' };
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ code: 200, message: 'ok', data: user }));
      return;
    }
    if (url.pathname === '/api/ai/tiers') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(tiers));
      return;
    }
    if (url.pathname === '/api/ai/models/responses') {
      requests.push(JSON.parse(body));
      // 策略可能插入额外的步骤（如强制 update_design_state）：脚本用完后一律回答。
      const events = steps.shift() ?? answer('好的。');
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n');
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' }).end('{"code":404,"message":"not found"}');
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

// 直接起 Electron 本体：node_modules/.bin/electron 只是个启动脚本，杀掉它 Electron 还在。
const electron = createRequire(import.meta.url)('electron');
const turnScript = readFileSync(join(here, 'e2e-turn.js'), 'utf8');

/** 起一次应用，跑页面脚本，返回脚本结果和控制台输出。同一个数据目录和浏览器存储。 */
async function launch(name, reopen) {
  const script = join(work, `${name}.js`);
  writeFileSync(script, `window.__E2E_REOPEN__ = ${reopen};\n${turnScript}`);
  const shot = join(work, `${name}.png`);
  // 不能用 spawnSync：它会卡住事件循环，假后端就回不了请求。
  const child = spawn(electron, ['.'], {
    cwd: app,
    env: {
      ...process.env,
      INNOTITAN_HOME: home,
      INNOTITAN_DESKTOP_USER_DATA: join(work, 'user-data'),
      INNOTITAN_API_BASE: base,
      INNOTITAN_ACCESS_TOKEN: 'token-e2e',
      INNOTITAN_DESKTOP_SMOKE: shot,
      INNOTITAN_DESKTOP_SMOKE_WAIT: '1500',
      INNOTITAN_DESKTOP_SMOKE_SCRIPT: script,
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const killer = setTimeout(() => child.kill('SIGKILL'), 180_000);
  const status = await new Promise((resolve) => child.on('exit', resolve));
  clearTimeout(killer);
  if (status !== 0) console.error(`Electron 退出码 ${status}`);
  const text = existsSync(`${shot}.txt`) ? readFileSync(`${shot}.txt`, 'utf8') : '';
  console.log(`截图：${shot}\n---\n${text}\n---`);
  return text;
}

const text = await launch('first', false);
assert.match(text, /做好了/, '这一轮没有完成');
assert.equal(readFileSync(join(home, 'projects', 'main.scad'), 'utf8'), 'cube([20, 20, 20]);\n');

// 对话存在数据目录里，记着内核会话。
const conversations = readdirSync(join(home, 'conversations')).filter((name) => name.endsWith('.json'));
assert.equal(conversations.length, 1, `对话记录：${conversations.join(', ')}`);
const record = JSON.parse(readFileSync(join(home, 'conversations', conversations[0]), 'utf8'));
assert.match(record.messagesJson, /做好了/);
assert.ok(record.threadId, '对话没有记内核会话');
assert.ok(existsSync(join(home, 'sessions')), '内核没有存会话');
// 截图单独存文件，对话里只留 ID，不会被换成占位文字。
assert.doesNotMatch(record.messagesJson, /本地图片未上传/, '截图被换成了占位文字');
assert.match(record.messagesJson, /image_asset_id/, '对话里没有截图的 ID');
const imageDir = join(home, 'conversations', conversations[0].replace(/\.json$/, '.images'));
assert.ok(existsSync(imageDir) && readdirSync(imageDir).some((n) => n.endsWith('.png')), '截图没有存下来');

// 第二步的输入里有 replace_file 的结果：编译通过（由 Electron 渲染）。
const outputs = requests.flatMap((r) => r.input).filter((i) => i.type === 'function_call_output');
const replaced = outputs.find((o) => o.call_id === 'call_1');
assert.ok(replaced, '没有 replace_file 的结果');
assert.match(String(replaced.output), /watertight/, String(replaced.output));
assert.match(String(replaced.output), /Bounding box: 20 × 20 × 20/, String(replaced.output));
// 截图交给了模型：Electron 用 three.js 画的 PNG。
const lastInput = JSON.stringify(requests.at(-1).input);
assert.match(lastInput, /data:image\/png;base64,/, '截图没有交给模型');

// 重开应用：对话从数据目录恢复，接着问一句，还是同一个内核会话（重启后 thread/resume）。
const before = requests.length;
const reopened = await launch('reopen', true);
server.close();
assert.match(reopened, /好的。/, '重开后的一轮没有完成');
assert.match(reopened, /E2E-IMAGES: [1-9]/, '重开后截图没有恢复');
assert.doesNotMatch(reopened, /本地图片未上传/);
const after = JSON.parse(readFileSync(join(home, 'conversations', conversations[0]), 'utf8'));
assert.equal(readdirSync(join(home, 'conversations')).filter((n) => n.endsWith('.json')).length, 1);
assert.equal(after.threadId, record.threadId, '重开后换了内核会话');
assert.match(after.messagesJson, /再高一点/);
// 内核把上一轮带给了模型。
assert.ok(requests.length > before, '重开后没有请求模型');
assert.match(JSON.stringify(requests.at(-1).input), /做一个 20 毫米的立方体/, '上一轮没有带上');
console.log('通过');
