import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { Projects, type ProjectHost } from './projects';

function setup(host: Partial<ProjectHost> = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'innotitan-projects-')));
  const home = join(base, 'user');
  const data = join(home, '.innotitan');
  mkdirSync(data, { recursive: true });
  const trashed: string[] = [];
  const full: ProjectHost = {
    confirmCreate: () => Promise.reject(new Error('不该问要不要新建')),
    pickEntry: () => Promise.reject(new Error('不该问入口')),
    trash: async (path) => void trashed.push(path),
    ...host,
  };
  const put = (path: string, content = 'cube(1);\n') => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    return path;
  };
  const state = (root: string) => JSON.parse(readFileSync(join(root, '.innotitan/project.json'), 'utf8')) as Record<string, unknown>;
  return { home, data, trashed, put, state, make: () => new Projects(data, home, full) };
}

test('新项目写进自己的目录，信息写在 project.json，不认识的字段留着', async () => {
  const { data, make, state, put } = setup();
  const projects = make();
  await projects.load();
  await projects.write('20270101-abc123/main.scad', 'cube(2);\n');
  await projects.saveProject('20270101-abc123', { id: 'p1', name: 'new_project', nameSource: 'default', entry: 'main.scad' });
  const root = join(data, 'projects/20270101-abc123');
  const first = state(root);
  assert.deepEqual([first.version, first.id, first.name, first.nameSource, first.renderTarget], [1, 'p1', 'new_project', 'default', 'main.scad']);
  put(join(root, '.innotitan/project.json'), JSON.stringify({ ...first, extra: 1 }));
  await projects.saveProject('20270101-abc123', { name: '机箱', nameSource: 'user' });
  assert.deepEqual(state(root), { ...first, extra: 1, name: '机箱', nameSource: 'user' });
  await projects.setActive('20270101-abc123');

  const again = await make().load();
  assert.equal(again.active, '20270101-abc123');
  assert.deepEqual(again.files, { '20270101-abc123/main.scad': 'cube(2);\n' });
  assert.deepEqual(again.projects, [
    { key: '20270101-abc123', root, id: 'p1', name: '机箱', nameSource: 'user', entry: 'main.scad', external: false },
  ]);
});

test('命令行建的目录也是项目；复制出来的换新 ID；路径不能跑出项目', async () => {
  const { data, make, put, state } = setup();
  put(join(data, 'projects/demo/main.scad'));
  put(join(data, 'projects/demo/parts/lid.scad'));
  put(join(data, 'projects/notes/readme.txt'), 'x');
  const projects = make();
  const [demo] = (await projects.load()).projects;
  assert.deepEqual([demo!.key, demo!.name, demo!.nameSource, demo!.entry], ['demo', 'demo', 'default', 'main.scad']);
  assert.equal(state(join(data, 'projects/demo')).id, demo!.id);

  cpSync(join(data, 'projects/demo'), join(data, 'projects/demo copy'), { recursive: true });
  const loaded = await make().load();
  assert.deepEqual(loaded.projects.map((project) => project.key), ['demo', 'demo copy']);
  assert.equal(loaded.projects[0]!.id, demo!.id);
  assert.notEqual(loaded.projects[1]!.id, demo!.id);

  for (const bad of ['main.scad', '../x/main.scad', 'demo/../../x.scad', 'ext-none/a.scad', '.hidden/a.scad']) {
    await assert.rejects(projects.write(bad, ''), /不在项目里|没有这个项目/, bad);
  }
});

test('打开文件夹：用文件夹名，移除时不动文件，换了位置能重新指定', async () => {
  const { home, data, trashed, put, make } = setup();
  const folder = join(home, 'work/支架');
  put(join(folder, 'bracket.scad'));
  put(join(folder, 'lib/nut.scad'));
  put(join(folder, 'photo.raw'), 'binary-ish');
  const projects = make();
  await projects.load();
  const result = await projects.openFolder(folder);
  const { project, files } = result!.opened!;
  assert.deepEqual([project.name, project.nameSource, project.entry, project.external], ['支架', 'user', 'bracket.scad', true]);
  assert.deepEqual(Object.keys(files).sort(), [`${project.key}/bracket.scad`, `${project.key}/lib/nut.scad`]);
  assert.deepEqual(await projects.openFolder(folder), { key: project.key, opened: null }, '再打开一次是同一个');
  await projects.write(`${project.key}/bracket.scad`, 'cube(9);\n');
  assert.equal(readFileSync(join(folder, 'bracket.scad'), 'utf8'), 'cube(9);\n');

  renameSync(folder, join(home, 'moved'));
  const later = make();
  const loaded = await later.load();
  assert.deepEqual(loaded.problems, [{ key: project.key, path: folder, name: '支架', external: true, reason: 'missing' }]);
  await assert.rejects(later.write(`${project.key}/bracket.scad`, ''), /找不到文件夹/);
  assert.ok(!existsSync(folder), '不能在原处重新建一个');
  const moved = await later.openFolder(join(home, 'moved'), project.key);
  assert.deepEqual([moved!.key, moved!.opened!.project.id], [project.key, project.id]);

  await later.removeProject(project.key);
  assert.deepEqual(readdirSync(join(home, 'moved')).sort(), ['.innotitan', 'bracket.scad', 'lib', 'photo.raw']);
  assert.deepEqual(trashed, []);
  assert.deepEqual((await make().load()).projects, []);

  put(join(data, 'projects/demo/main.scad'));
  await later.load();
  await later.removeProject('demo');
  assert.deepEqual(trashed, [join(data, 'projects/demo')]);
});

test('打开文件夹：没有模型时先问，有好几个时让用户选，范围太大的不开', async () => {
  let create = false;
  let pick: string | null = null;
  const { home, data, put, make } = setup({
    confirmCreate: async () => create,
    pickEntry: async () => pick,
  });
  const projects = make();
  await projects.load();
  const empty = join(home, 'empty');
  mkdirSync(empty);
  assert.equal(await projects.openFolder(empty), null);
  assert.deepEqual(readdirSync(empty), [], '取消后什么都不留');
  create = true;
  assert.equal((await projects.openFolder(empty))!.opened!.project.entry, 'main.scad');

  const many = join(home, 'many');
  put(join(many, 'a.scad'));
  put(join(many, 'b.scad'));
  assert.equal(await projects.openFolder(many), null);
  assert.deepEqual(readdirSync(many).sort(), ['a.scad', 'b.scad']);
  pick = put(join(home, 'other.scad'));
  await assert.rejects(projects.openFolder(many), /在这个文件夹里面/);
  pick = join(many, 'b.scad');
  assert.equal((await projects.openFolder(many))!.opened!.project.entry, 'b.scad');

  for (const bad of ['/', home, dirname(home), data]) await assert.rejects(projects.openFolder(bad), /范围太大/, bad);
  mkdirSync(join(data, 'sessions'));
  await assert.rejects(projects.openFolder(join(data, 'sessions')), /数据目录/);
  const gbk = join(home, 'gbk');
  mkdirSync(gbk);
  writeFileSync(join(gbk, 'main.scad'), Buffer.from([0x2f, 0x2f, 0xd6, 0xd0]));
  await assert.rejects(projects.openFolder(gbk), /UTF-8/);
});

test('发现应用外面的修改，自己写的不算', async () => {
  const { data, put, make } = setup();
  const file = put(join(data, 'projects/demo/main.scad'));
  put(join(data, 'projects/demo/old.scad'));
  const projects = make();
  await projects.load();
  await projects.write('demo/main.scad', 'cube(3);\n');
  assert.deepEqual(await projects.changes(), { changed: [], removed: [] });
  put(file, 'cube(44);\n');
  utimesSync(file, new Date(), new Date(Date.now() + 5000));
  put(join(data, 'projects/demo/new.scad'));
  renameSync(join(data, 'projects/demo/old.scad'), join(data, 'gone.scad'));
  assert.deepEqual(await projects.changes(), { changed: ['demo/main.scad', 'demo/new.scad'], removed: ['demo/old.scad'] });
  assert.deepEqual(await projects.changes(), { changed: [], removed: [] });
  await projects.makeFolder('demo/empty');
  await assert.rejects(projects.removeFolder('demo'), /不在项目里/);
  await projects.removeFolder('demo/empty');
  assert.deepEqual(readdirSync(join(data, 'projects/demo')).sort(), ['.innotitan', 'main.scad', 'new.scad']);
});
