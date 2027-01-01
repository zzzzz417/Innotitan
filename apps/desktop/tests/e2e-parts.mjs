// 分部件建模的联调：真 Electron + 真内核 + 假模型服务。一次启动里依次走
// 定计划、逐件做、逐个装入（含一次装不进去再改好）、真的算一次仿真、带参考图提问。
//
//   pnpm test:e2e 会在 e2e-link.mjs 之后跑；数据都在临时目录里。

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
const work = mkdtempSync(join(tmpdir(), 'innotitan-e2e-parts-'));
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

// 显卡装进机箱：金手指插进插槽，挡板用螺丝锁在后墙上（同内核测试 mounts_are_verified）。
const part = (name, group, [x, y, z], connects, at) => ({
  name, group, role: name, color: 'Gray', size: { x, y, z }, features: [], connects, placements: [at],
});
const plan = {
  shared: 'deep = 6;\n/* [Hidden] */\nt = 3;\nslot_h = 10;\ncard_t = 2;\n',
  groups: [
    { name: 'case', role: 'base', placement: '' },
    {
      name: 'gpu', role: 'graphics card', placement: 'translate([0, 19, t + slot_h - deep])', insert: '-z',
      mounts: [
        { part: 'card', to: 'slot', kind: 'plug', depth: 'deep', how: 'gold fingers in the PCIe slot' },
        { part: 'bracket', to: 'frame', kind: 'screw', fastener: 'fix', how: 'bracket flange on the rear wall' },
      ],
    },
  ],
  parts: [
    part('frame', 'case', ['80', '40', '43'], [], ''),
    part('slot', 'case', ['50', '6', 'slot_h'], [{ part: 'frame', how: 'on the floor' }], 'translate([20, 17, t])'),
    part('card', 'gpu', ['70', 'card_t', '40'], [{ part: 'bracket', how: 'riveted' }], 'translate([6, 0, 0])'),
    part('bracket', 'gpu', ['6', '12', '2'], [], 'translate([0, -5, 43 - t - slot_h + deep])'),
    { name: 'fix', group: 'gpu', role: 'screw', hardware: { kind: 'pan_screw', size: 'M3x8' }, placements: ['translate([3, -2, 45 - t - slot_h + deep])'] },
  ],
};
// 显示器的插头从后面（-x）来，接在挡板上。
plan.parts[3].clear = [{ what: 'monitor plug', shape: 'translate([-20, 8, 0.5]) cube([20, 3, 1])', use: 'plug_monitor' }];
const outline = {
  purpose: '小机箱',
  components: [
    { name: 'case', role: 'base', standard: 'own design', size: [80, 40, 43], position: [0, 0, 0], encloses: true },
    { name: 'gpu', role: 'graphics card', standard: 'own design', size: [76, 12, 42], position: [0, 14, 7] },
  ],
  uses: [{ name: 'plug_monitor', action: 'plug in the monitor', component: 'gpu', from: '-x' }],
};
const slot = (height) =>
  `module slot() { difference() { cube([50, 6, slot_h]); translate([-1, 1.8, 3]) cube([52, card_t + 0.4, ${height}]); } }`;
const build = (name, source) => call('build_part', { name, source });

const scripts = {
  场景分件: [
    call('outline_assembly', outline),
    call('plan_parts', plan),
    build('frame', 'module frame() { difference() { union() { cube([80, 40, t]); cube([6, 40, 43]); } translate([3, 17, 43]) fix_tap(8); } }'),
    build('slot', slot('deep + 0.2')),
    build('card', 'module card() { cube([70, card_t, 40]); }'),
    build('bracket', 'module bracket() { difference() { cube([6, 12, 2]); translate([3, 3, 2]) fix_hole(5); } }'),
    call('install_group', { name: 'gpu' }), // 插槽顶上封死了：装不进去。
    build('slot', slot('slot_h')),
    call('install_group', { name: 'gpu' }),
    answer('分件完成'),
  ],
  场景计算: [
    call('simulate', {
      spec: {
        parts: { a: { module: 'cube([40, 10, 5]);', material: 'pla' } },
        cases: [{ name: '压', support: { face: 'left', kind: 'fixed' }, extra: [{ on: 'a', at: 'right', force_n: [0, 0, -5] }] }],
      },
    }),
    answer('计算完成'),
  ],
  场景看图: [answer('看图完成')],
};
const requests = [];

const server = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    const { pathname } = new URL(req.url, 'http://x');
    const json = (value) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    if (pathname === '/v1/models') return json({ data: [{ id: 'model-a', display_name: '模型甲' }], has_more: false });
    const parsed = JSON.parse(body || '{}');
    // 起标题的请求和对话同时进行，不算在脚本里。
    if (String(parsed.system).startsWith('You name conversations')) return json({ content: [{ type: 'text', text: '假标题' }] });
    const history = JSON.stringify(parsed.messages);
    const name = Object.keys(scripts).sort((a, b) => history.lastIndexOf(b) - history.lastIndexOf(a))[0];
    requests.push({ name, messages: parsed.messages });
    // 策略可能插入额外的步骤：脚本用完后一律回答。
    const events = scripts[name].shift() ?? answer(`${name}多余的一步`);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''));
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
mkdirSync(home, { recursive: true });
const anthropic = { baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey: 'key-e2e' };
writeFileSync(join(home, 'auth.json'), JSON.stringify({ anthropic }));
// CI 的屏幕小，窗口窄时布局不一样：E2E_WINDOW=1024x700 在本地按那个大小跑。
if (process.env.E2E_WINDOW) {
  const [width, height] = process.env.E2E_WINDOW.split('x').map(Number);
  mkdirSync(join(work, 'user-data'), { recursive: true });
  writeFileSync(join(work, 'user-data', 'window.json'), JSON.stringify({ bounds: { x: 0, y: 40, width, height } }));
}

/** 起一次应用，跑页面脚本，返回脚本结果和控制台输出。 */
async function launch(name, script) {
  const shot = join(work, `${name}.png`);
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
  const killer = setTimeout(() => child.kill('SIGKILL'), 170_000);
  await new Promise((resolve) => child.on('exit', resolve));
  clearTimeout(killer);
  const text = existsSync(`${shot}.txt`) ? readFileSync(`${shot}.txt`, 'utf8') : '';
  console.log(`截图：${shot}\n---\n${text}\n---`);
  return text;
}

// 工具返回的内容默认不显示，先打开这个设置，下一次启动生效。
const prepare = join(work, 'prepare.js');
writeFileSync(prepare, "localStorage.setItem('innocad-studio-settings', JSON.stringify({ debug: { hideToolResults: false } }));");
await launch('prepare', prepare);
const text = await launch('parts', join(here, 'e2e-parts-page.js'));
server.close();
server.closeAllConnections();

const results = requests.at(-1)?.messages
  .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
  .filter((b) => b.type === 'tool_result')
  .map((b) => ({ text: JSON.stringify(b.content), images: JSON.stringify(b.content).includes('image/png') })) ?? [];
if (process.env.E2E_VERBOSE) for (const r of results) console.log('TOOL', r.images, r.text.slice(0, 500));
const line = text.split('\n').find((l) => l.startsWith('{"steps"'));
assert.ok(line, '页面脚本没有跑完');
assert.deepEqual(JSON.parse(line).steps.filter((s) => !s.ok), [], '有流程没走通');

const find = (pattern) => results.find((r) => pattern.test(r.text));
for (const pattern of [/Outline recorded, 2 components and 1 uses/, /Plan recorded, 5 parts/, /frame passes/, /card passes/, /Group gpu is complete and passes/, /gpu does not fit yet/, /gpu is installed\./]) {
  assert.ok(find(pattern), `没有得到 ${pattern}`);
}
// 磁盘上是装好的总装，计划存在项目目录里。
const { dir } = onlyProject(home);
const read = (path) => readFileSync(join(dir, path), 'utf8');
assert.match(read('main.scad'), /include <params\.scad>[\s\S]*use <parts\/gpu\/card\.scad>/);
assert.deepEqual(readdirSync(join(dir, 'parts')).sort(), ['case', 'gpu', 'hardware.scad']);
assert.deepEqual(readdirSync(join(dir, 'parts', 'gpu')).sort(), ['bracket.scad', 'card.scad']);
assert.match(read('parts/gpu/card.scad'), /^include <\.\.\/\.\.\/params\.scad>[\s\S]*module card\(\)/);
// 参数面板改的是 params.scad，零件文件和主文件不动。
assert.match(read('params.scad'), /^deep = 5;/);
assert.ok(existsSync(join(dir, '.innotitan', 'part-plans.json')), '计划没有存进项目');
// 旧轮次的图不再带上，但检查结论还在（results 取自最后一轮）。
assert.match(find(/frame passes/).text, /image_omitted/);
// 参考图交给了模型。
assert.match(JSON.stringify(requests.filter((r) => r.name === '场景看图')[0]?.messages.at(-1)), /"type":"image"/, '参考图没有交给模型');
// 对话记录里带着图的编号，重开后能恢复。
const file = readdirSync(join(home, 'conversations')).find((name) => name.endsWith('.json'));
const record = JSON.parse(readFileSync(join(home, 'conversations', file), 'utf8'));
const saved = JSON.parse(record.messagesJson);
assert.ok((JSON.stringify(saved).match(/image_asset_id/g) ?? []).length >= 8, '方案、零件和装配的图没有存进对话');
console.log('通过');
