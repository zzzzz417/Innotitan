// 端到端：假模型服务（Anthropic 协议）+ 真内核 + 真 Electron（Web 端界面）。在工作区里发一句话，模型改文件、截图，
// 渲染全部经界面里的 OpenSCAD WASM；项目文件和对话记录落在数据目录里。
//
//   pnpm test:e2e（会先 cargo build 内核、pnpm build 界面）
//
// 第一次启动时还没填密钥，界面要提示；过几秒写好 auth.json 后自动进入。
// 数据目录和界面的浏览器存储都在临时目录里，不碰 ~/.innotitan。

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { onlyProject } from './project-files.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const app = join(here, '..');
const work = mkdtempSync(join(tmpdir(), 'innotitan-e2e-'));
const home = join(work, 'home');

const message = (block, deltas, stopReason) => [
  { type: 'message_start', message: { id: 'msg_1', role: 'assistant', content: [], usage: { input_tokens: 10, output_tokens: 1 } } },
  { type: 'content_block_start', index: 0, content_block: block },
  ...deltas.map((delta) => ({ type: 'content_block_delta', index: 0, delta })),
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: stopReason }, usage: { output_tokens: 2 } },
  { type: 'message_stop' },
];
const call = (id, name, args) =>
  message({ type: 'tool_use', id, name, input: {} }, [{ type: 'input_json_delta', partial_json: JSON.stringify(args) }], 'tool_use');
const answer = (text) => message({ type: 'text', text: '' }, [{ type: 'text_delta', text }], 'end_turn');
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
    if (url.pathname === '/v1/models') {
      const data = [{ id: 'model-a', display_name: '模型甲' }, { id: 'model-b', display_name: '模型乙' }];
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data, has_more: false }));
      return;
    }
    // 起标题的请求和对话同时进行，不算在脚本里。
    if (String(JSON.parse(body || '{}').system).startsWith('You name conversations')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ content: [{ type: 'text', text: '假标题\n立方体' }] }));
      return;
    }
    if (url.pathname === '/v1/messages' && req.headers['x-api-key'] === 'key-e2e') {
      requests.push(JSON.parse(body));
      // 策略可能插入额外的步骤（如强制 update_design_state）：脚本用完后一律回答。
      const events = steps.shift() ?? answer('好的。');
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' }).end('{"type":"error","error":{"type":"not_found_error","message":"not found"}}');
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
  // 不能用 spawnSync：它会卡住事件循环，假模型服务就回不了请求。
  const child = spawn(electron, ['.'], {
    cwd: app,
    env: {
      ...process.env,
      INNOTITAN_HOME: home,
      INNOTITAN_DESKTOP_USER_DATA: join(work, 'user-data'),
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

setTimeout(() => {
  mkdirSync(home, { recursive: true });
  const anthropic = { baseUrl: base, apiKey: 'key-e2e' };
  writeFileSync(join(home, 'auth.json'), JSON.stringify({ anthropic }));
}, 6000);
const text = await launch('first', false);
assert.match(text, /E2E-BOOT: .*auth\.json/, '没填密钥时没有提示');
assert.doesNotMatch(text, /登录|公告|社区/, '界面上还有依赖后端的入口');
assert.match(text, /做好了/, '这一轮没有完成');
const project = onlyProject(home);
assert.equal(readFileSync(join(project.dir, 'main.scad'), 'utf8'), 'cube([20, 20, 20]);\n');
assert.deepEqual([project.info.name, project.info.nameSource, project.info.renderTarget], ['立方体', 'auto', 'main.scad'], '第一轮聊完没有起项目名');

// 不选时是默认模型（列表第一个），这一轮用的是在界面上换的那个。
assert.match(text, /E2E-MODEL: 模型甲 → 模型乙/, '没有选到模型');
assert.deepEqual([...new Set(requests.map((r) => r.model))], ['model-b'], '没有用选的模型');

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
const results = requests
  .flatMap((r) => r.messages)
  .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
  .filter((block) => block.type === 'tool_result');
const replaced = results.find((block) => block.tool_use_id === 'call_1');
assert.ok(replaced, '没有 replace_file 的结果');
const output = JSON.stringify(replaced.content);
assert.match(output, /watertight/, output);
assert.match(output, /Bounding box: 20 × 20 × 20/, output);
// 截图交给了模型：Electron 用 three.js 画的 PNG。
assert.match(JSON.stringify(requests.at(-1).messages), /"media_type":"image\/png"/, '截图没有交给模型');

// 把对话改成以前版本的样子（绑着后端的档位）：重开后要能接着聊，用上次选的模型。
const legacy = record.messagesJson.replaceAll('tier-model-b', 'tier-high');
assert.notEqual(legacy, record.messagesJson, '对话里没有记模型');
writeFileSync(join(home, 'conversations', conversations[0]), JSON.stringify({ ...record, messagesJson: legacy }));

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
assert.deepEqual(onlyProject(home).info, project.info, '重开后项目信息变了');
assert.match(after.messagesJson, /再高一点/);
// 内核把上一轮带给了模型。
assert.ok(requests.length > before, '重开后没有请求模型');
assert.equal(requests.at(-1).model, 'model-b', '重开后没有用上次选的模型');
assert.match(JSON.stringify(requests.at(-1).messages), /做一个 20 毫米的立方体/, '上一轮没有带上');
console.log('通过');
