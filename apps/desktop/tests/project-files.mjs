// 数据目录里的项目：一个目录一个项目，目录名是日期加随机串，测试按内容找。

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** 全部项目：目录、`project.json` 的内容。 */
export function listProjects(home) {
  const root = join(home, 'projects');
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(root, entry.name, '.innotitan', 'project.json')))
    .map((entry) => {
      const dir = join(root, entry.name);
      return { key: entry.name, dir, info: JSON.parse(readFileSync(join(dir, '.innotitan', 'project.json'), 'utf8')) };
    });
}

/** 只有一个新建的项目时用；返回目录和信息，顺便检查没有零散文件。 */
export function onlyProject(home) {
  const projects = listProjects(home);
  assert.equal(projects.length, 1, `应该只有一个项目：${projects.map((p) => p.key).join(', ')}`);
  assert.match(projects[0].key, /^\d{8}-[0-9a-z]{6}$/);
  assert.deepEqual(readdirSync(join(home, 'projects')).filter((name) => name.endsWith('.scad')), [], '有没归进项目的文件');
  return projects[0];
}
