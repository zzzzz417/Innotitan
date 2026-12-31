import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { migrateProjects, planProjects, references } from './migrateProjects';
import { Projects } from './projects';

const kernelPath = (path: string) => (process.platform === 'win32' ? `\\\\?\\${path}` : path);
const ledger = (root: string, target: string) =>
  createHash('sha256').update(`workspace:${kernelPath(root)}\0${target}`).digest('hex') + '.json';

function oldHome() {
  const data = realpathSync.native(mkdtempSync(join(tmpdir(), 'innotitan-migrate-')));
  const put = (path: string, content: string) => {
    mkdirSync(dirname(join(data, path)), { recursive: true });
    writeFileSync(join(data, path), content);
  };
  const old = join(data, 'projects');
  put('projects/case.scad', 'include <lib/nut.scad>\nimport("fan.stl");\n// include <gone.scad>\n');
  put('projects/lib/nut.scad', 'module nut() {}\n');
  put('projects/fan.stl', 'solid');
  put('projects/new_project_1.scad', '');
  put('projects/import-box/main.scad', 'use <lid.scad>\n');
  put('projects/import-box/lid.scad', 'module lid() {}\n');
  put('projects/import-box/notes.txt', 'n');
  put('projects/20261231-already/main.scad', 'cube(1);\n');
  put('projects/20261231-already/.innotitan/project.json', '{"id":"kept","renderTarget":"main.scad"}');
  put('projects/.innotitan/screenshots/0001-front.png', 'png');
  put('projects/.innotitan/desktop.json', JSON.stringify({
    version: 1,
    fileIds: { 'case.scad': 'id-case', 'new_project_1.scad': 'id-empty', 'import-box/main.scad': 'id-box', 'lib/nut.scad': 'id-nut' },
    renderTarget: 'case.scad',
  }));
  put('projects/.innotitan/part-plans.json', JSON.stringify({ 'case.scad': { target: 'case.scad', parts: [1] } }));
  const session = (id: string, root: string, target: string) =>
    put(`sessions/${id}.jsonl`, [
      JSON.stringify({ type: 'thread', threadId: id, projectRoot: kernelPath(root), createdAt: 1, version: 1 }),
      JSON.stringify({ type: 'renderTarget', path: target }),
      JSON.stringify({ type: 'turn', text: 'case.scad' }),
      '',
    ].join('\n'));
  session('t-case', old, 'case.scad');
  session('t-loose', old, 'import-box/main.scad');
  session('t-other', join(data, 'elsewhere'), 'case.scad');
  put(`modeling/${ledger(old, 'case.scad')}`, '{"revision":3}');
  return { data, put };
}
const talks = [{ conversationId: 'web-file-conv:id-case', projectFileId: null, threadId: 't-case' }];

test('认得出引用的文件', () => {
  assert.deepEqual(references('use <a/b.scad> /* include <x.scad> */ surface(file = "h.dat", center=true); echo("// no"); import("c.stl", convexity=3);'), {
    paths: ['a/b.scad', 'h.dat', 'c.stl'],
    dynamic: false,
  });
  assert.equal(references('import(str(name, ".stl"));').dynamic, true);
});

test('零件不单独成项目，有自己对话的除外；互相引用的不会丢', () => {
  const files = ['a.scad', 'main.scad', 'part.scad', 'x.scad', 'y.scad'];
  const sources = { 'a.scad': 'use <main.scad>', 'main.scad': 'use <part.scad>', 'part.scad': '', 'x.scad': 'use <y.scad>', 'y.scad': 'use <x.scad>' };
  const plans = planProjects(files, sources, (path) => path === 'main.scad');
  assert.deepEqual(plans.map(({ target, entry }) => [target, entry]), [
    ['a.scad', 'a.scad'],
    ['main.scad', 'main.scad'],
    ['x.scad', 'x.scad'],
    ['y.scad', 'y.scad'],
  ]);
  assert.deepEqual(Object.keys(plans[0]!.files).sort(), ['a.scad', 'main.scad', 'part.scad']);
});

async function check(data: string) {
  const { projects, active, files } = await new Projects(data, dirname(data), {} as never).load();
  const byId = new Map(projects.map((project) => [project.id, project]));
  const box = byId.get('id-box')!;
  const found = byId.get('id-case')!;
  assert.deepEqual([...byId.keys()].sort(), ['id-box', 'id-case', 'id-empty', 'kept']);
  assert.match(found.key, /^\d{8}-[0-9a-z]{6}$/);
  assert.deepEqual([found.name, found.nameSource, found.entry, active], ['case', 'default', 'main.scad', found.key]);
  assert.deepEqual([box.name, box.entry], ['box', 'main.scad']);
  assert.deepEqual(Object.keys(files).filter((path) => path.startsWith(found.key)).sort(), ['fan.stl', 'lib/nut.scad', 'main.scad'].map((name) => `${found.key}/${name}`));
  assert.deepEqual(readdirSync(box.root).sort(), ['.innotitan', 'lid.scad', 'main.scad', 'notes.txt']);
  assert.ok(existsSync(join(data, 'projects/20261231-already/main.scad')));

  const session = (id: string) => readFileSync(join(data, `sessions/${id}.jsonl`), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.deepEqual([session('t-case')[0]!.projectRoot, session('t-case')[1]!.path], [kernelPath(found.root), 'main.scad']);
  assert.deepEqual(session('t-case')[2], { type: 'turn', text: 'case.scad' });
  assert.deepEqual([session('t-loose')[0]!.projectRoot, session('t-loose')[1]!.path], [kernelPath(box.root), 'main.scad']);
  assert.deepEqual([session('t-other')[0]!.projectRoot, session('t-other')[1]!.path], [kernelPath(join(data, 'elsewhere')), 'case.scad']);
  assert.deepEqual(JSON.parse(readFileSync(join(found.root, '.innotitan/part-plans.json'), 'utf8')), { 'main.scad': { target: 'main.scad', parts: [1] } });
  assert.equal(readFileSync(join(data, 'modeling', ledger(found.root, 'main.scad')), 'utf8'), '{"revision":3}');

  // 旧的都还在备份里。
  const backups = readdirSync(join(data, 'backups')).sort();
  assert.equal(backups.length, 2);
  assert.ok(existsSync(join(data, 'backups', backups[0]!, 'case.scad')));
  assert.ok(existsSync(join(data, 'backups', backups[0]!, '.innotitan/screenshots/0001-front.png')));
  assert.deepEqual(readdirSync(join(data, 'backups', backups[1]!)).sort(), ['t-case.jsonl', 't-loose.jsonl']);
  assert.ok(!existsSync(join(data, 'projects.migration.json')) && !existsSync(join(data, 'projects.new')));
}

test('旧工作区拆成一个目录一个项目，对话、计划和台账跟着走', async () => {
  const { data } = oldHome();
  await migrateProjects(data, talks);
  await check(data);
  const before = readdirSync(join(data, 'projects')).sort();
  await migrateProjects(data, talks);
  assert.deepEqual(readdirSync(join(data, 'projects')).sort(), before, '第二次启动不再动');
});

test('做到一半断了，下次接着做', async () => {
  const { data } = oldHome();
  // 目录换到一半：旧的已经改名，新的还在旁边。用一个占着位置的文件让第一次停在这里。
  writeFileSync(join(data, 'backups'), '');
  await assert.rejects(migrateProjects(data, talks));
  assert.ok(existsSync(join(data, 'projects/case.scad')), '没换成时旧文件原样在');
  renameSync(join(data, 'backups'), join(data, 'blocker'));
  const { stamp } = JSON.parse(readFileSync(join(data, 'projects.migration.json'), 'utf8')) as { stamp: string };
  mkdirSync(join(data, 'backups'));
  renameSync(join(data, 'projects'), join(data, 'backups', `projects-${stamp}`));
  await migrateProjects(data, talks);
  await check(data);
});

test('没有旧文件时什么都不做', async () => {
  const data = mkdtempSync(join(tmpdir(), 'innotitan-migrate-'));
  await migrateProjects(data, []);
  mkdirSync(join(data, 'projects'));
  await migrateProjects(data, []);
  assert.deepEqual(readdirSync(data), ['projects']);
});
