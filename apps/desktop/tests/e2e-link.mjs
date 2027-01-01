// 桌面端和内核的联调：真 Electron + 真内核 + 假模型服务，一次启动里依次走
// 提问、编译失败后改好、停止、模型报错、内核中途崩溃（生成时和提问时）、崩溃后接着聊。
//
//   pnpm test:e2e 会在 e2e.mjs 之后跑；数据都在临时目录里。

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { onlyProject } from './project-files.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'innotitan-e2e-link-'));
const home = join(work, 'home');

const message = (block, deltas, stopReason) => [
  { type: 'message_start', message: { id: 'msg_1', role: 'assistant', content: [], usage: { input_tokens: 10, output_tokens: 1 } } },
  { type: 'content_block_start', index: 0, content_block: block },
  ...deltas.map((delta) => ({ type: 'content_block_delta', index: 0, delta })),
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: stopReason }, usage: { output_tokens: 2 } },
  { type: 'message_stop' },
];
let calls = 0;
const call = (name, args) =>
  message(
    { type: 'tool_use', id: `call_${(calls += 1)}`, name, input: {} },
    [{ type: 'input_json_delta', partial_json: JSON.stringify(args) }],
    'tool_use'
  );
const answer = (text) => message({ type: 'text', text: '' }, [{ type: 'text_delta', text }], 'end_turn');
const ask = () =>
  call('ask_user', {
    questions: [
      { header: '材料', question: '用什么材料？', options: [{ label: 'PLA', recommended: true }, { label: 'PETG' }] },
    ],
  });
const HANG = 'hang';
const KILL = 'kill';

// 每轮按用户那句话里的关键词走一段脚本；脚本用完后一律回答。
const scripts = {
  场景提问: [ask(), answer('提问完成')],
  // 9 个工况：内核自己先问用户，用户说先不算。
  场景仿真: [
    call('simulate', {
      spec: {
        parts: { a: { module: 'cube(10);', material: 'pla' } },
        cases: Array.from({ length: 9 }, (_, n) => ({ name: `工况${n}`, support: { face: 'bottom' } })),
      },
    }),
    answer('仿真先不算'),
  ],
  场景编译: [
    call('replace_file', { new_content: 'cube([10, 10, 10)\n' }),
    call('replace_file', { new_content: 'cube([12, 12, 12]);\n' }),
    answer('编译完成'),
  ],
  场景改名: [call('rename_project', { name: '我的盒子' }), answer('改名完成')],
  场景停止: [HANG],
  场景停后: [answer('停后完成')],
  场景报错: [400],
  // 内核自己重试 3 次，还不行就报错。
  场景过载: [503, 503, 503, 503],
  场景崩溃: [KILL],
  场景崩后: [answer('崩后完成')],
  场景问崩: [ask()],
  场景收尾: [answer('收尾完成')],
};
const requests = [];
const closed = [];
let electronPid = 0;

/** 杀掉这次启动的 Electron 自己的内核子进程。 */
function killKernel() {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' }).split('\n');
  const row = rows.map((line) => line.trim().split(/\s+/)).find((c) => Number(c[1]) === electronPid && c.includes('app-server'));
  assert.ok(row, '没有找到内核进程');
  process.kill(Number(row[0]), 'SIGKILL');
}

const server = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    const { pathname } = new URL(req.url, 'http://x');
    if (pathname === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'model-a', display_name: '模型甲' }], has_more: false }));
      return;
    }
    // 起标题的请求和对话同时进行，不算在脚本里。
    if (String(JSON.parse(body || '{}').system).startsWith('You name conversations')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ content: [{ type: 'text', text: '假标题' }] }));
      return;
    }
    const parsed = JSON.parse(body);
    const history = JSON.stringify(parsed.messages);
    const name = Object.keys(scripts).sort((a, b) => history.lastIndexOf(b) - history.lastIndexOf(a))[0];
    requests.push({ name, history });
    const step = scripts[name].shift() ?? answer(`${name}多余的一步`);
    if (step === 400 || step === 503) {
      res.writeHead(step, { 'content-type': 'application/json' });
      const error = step === 400 ? { type: 'invalid_request_error', message: '假服务拒绝' } : { type: 'overloaded_error', message: '假服务过载' };
      res.end(JSON.stringify({ type: 'error', error }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const write = (events) => res.write(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''));
    if (step === HANG || step === KILL) {
      // 说到一半不动了。
      write(answer('说到一半').slice(0, 3));
      res.on('close', () => closed.push(name));
      if (step === KILL) setTimeout(killKernel, 800);
      return;
    }
    write(step);
    res.end();
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
mkdirSync(home, { recursive: true });
writeFileSync(join(home, 'auth.json'), JSON.stringify({ anthropic: { baseUrl: base, apiKey: 'key-e2e' } }));

const script = join(work, 'link.js');
writeFileSync(script, readFileSync(join(here, 'e2e-link-page.js'), 'utf8'));
const shot = join(work, 'link.png');
const child = spawn(createRequire(import.meta.url)('electron'), ['.'], {
  cwd: join(here, '..'),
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
electronPid = child.pid;
// 提问卡片显示出来、等人回答时杀内核。
const watch = setInterval(() => {
  if (requests.at(-1)?.name !== '场景问崩') return;
  clearInterval(watch);
  setTimeout(killKernel, 2500);
}, 100);
const killer = setTimeout(() => child.kill('SIGKILL'), 150_000);
await new Promise((resolve) => child.on('exit', resolve));
clearTimeout(killer);
clearInterval(watch);
server.close();
server.closeAllConnections();

const text = existsSync(`${shot}.txt`) ? readFileSync(`${shot}.txt`, 'utf8') : '';
console.log(`截图：${shot}\n---\n${text}\n---`);
const line = text.split('\n').find((l) => l.startsWith('{"steps"'));
assert.ok(line, '页面脚本没有跑完');
const { steps } = JSON.parse(line);
const failed = steps.filter((s) => !s.ok);
assert.deepEqual(failed, [], '有流程没走通');

const lastOf = (name) => requests.filter((r) => r.name === name).at(-1)?.history ?? '';
assert.match(lastOf('场景提问'), /PETG/, '答案没有交给模型');
assert.match(lastOf('场景仿真'), /chose not to run/, '用户不同意时没有告诉模型');
const compile = requests.filter((r) => r.name === '场景编译');
assert.match(compile[1].history, /[Pp]arser error|syntax error/, '编译错误没有告诉模型');
assert.equal(readFileSync(join(onlyProject(home).dir, 'main.scad'), 'utf8'), 'cube([12, 12, 12]);\n');
assert.deepEqual([onlyProject(home).info.name, onlyProject(home).info.nameSource], ['我的盒子', 'user'], '让模型改的项目名没有存下来');
assert.equal(requests.filter((r) => r.name === '场景过载').length, 4, '界面不能在内核重试完之后再发一遍');
assert.ok(closed.includes('场景停止'), '停止后模型请求没有断开');
// 崩溃后还是同一个会话：之前聊过的都带上。
assert.match(lastOf('场景收尾'), /场景提问/, '崩溃后会话没有接上');
console.log('通过');
