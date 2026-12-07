import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { listFiles, readFiles, resolveInProject } from './projectFiles';

test('路径只能落在项目里', () => {
  const root = '/p/project';
  assert.equal(resolveInProject(root, './lib//a.scad'), '/p/project/lib/a.scad');
  assert.equal(resolveInProject(root, 'lib\\a.scad'), '/p/project/lib/a.scad');
  for (const bad of ['../x.scad', '/etc/passwd', 'a/../../b', '.innotitan/project.json', '', 'lib/.secret']) {
    assert.equal(resolveInProject(root, bad), null, bad);
  }
});

test('列出和读取项目文件，跳过隐藏文件和被覆盖的文件', async () => {
  const root = mkdtempSync(join(tmpdir(), 'innotitan-desktop-'));
  mkdirSync(join(root, 'lib'));
  mkdirSync(join(root, '.innotitan'));
  writeFileSync(join(root, 'main.scad'), 'include <lib/a.scad>\n');
  writeFileSync(join(root, 'lib/a.scad'), 'cube(1);\n');
  writeFileSync(join(root, '.innotitan/project.json'), '{}');
  writeFileSync(join(root, '.hidden.scad'), '');
  assert.deepEqual(await listFiles(root), ['lib/a.scad', 'main.scad']);

  const files = await readFiles(root, ['main.scad', 'lib/a.scad', 'missing.scad'], new Set(['main.scad']));
  assert.deepEqual(Object.keys(files), ['lib/a.scad']);
  assert.equal(new TextDecoder().decode(files['lib/a.scad']), 'cube(1);\n');
  await assert.rejects(readFiles(root, ['../outside.scad']), /不在项目里/);
});
