// 项目名：界面照 Web 端按项目 ID 记（projectMetadataStore），真正的在项目目录的 `project.json` 里。

import {
  getProjectDisplayName,
  getProjectNameSource,
  getStoredProjectName,
  setProjectDisplayName,
  type ProjectNameSource,
} from '@ui/stores/projectMetadataStore';
import { getProjectState } from '@ui/stores/projectStore';
import type { ProjectInfo, ProjectNameOrigin } from '../../shared/bridge';
import { listEntries } from './projectPaths';

const TO_STORE = { default: 'system', auto: 'ai', user: 'user' } as const satisfies Record<ProjectNameOrigin, ProjectNameSource>;
const TO_DISK = { system: 'default', ai: 'auto', user: 'user' } as const satisfies Record<ProjectNameSource, ProjectNameOrigin>;
/** 没起过名字时的样子。导入的项目包也是默认名，但用的是包的名字，不自动改。 */
const UNNAMED = /^(new_project(_\d+)?|main|未命名项目)$/;

/** 目录里记的名字放进界面。目录里还是默认名、界面里已经起过名的（旧版迁移来的），用界面里的。 */
export function showProjectName(project: ProjectInfo): void {
  if (project.nameSource === 'default' && getStoredProjectName(project.id)) return;
  setProjectDisplayName(project.id, project.name, { source: TO_STORE[project.nameSource] });
}

export function storedName(id: string, path: string): Pick<ProjectInfo, 'name' | 'nameSource'> {
  return { name: getProjectDisplayName(id, path), nameSource: TO_DISK[getProjectNameSource(id)] };
}

/** 和别的项目重名时加 `_1`、`_2`。 */
export function uniqueName(name: string, id?: string): string {
  const { files } = getProjectState();
  const used = new Set(
    listEntries(files).flatMap((path) => (files[path]!.id === id ? [] : getProjectDisplayName(files[path]!.id, path).toLowerCase()))
  );
  let next = name;
  for (let n = 1; used.has(next.toLowerCase()); n += 1) next = `${name}_${n}`;
  return next;
}

/** 第一轮聊完，用模型起的名字换掉默认名；用户起过的、已经起过的不动。 */
export function nameProjectOnce(id: string, name: string): void {
  const { files } = getProjectState();
  const path = Object.keys(files).find((candidate) => files[candidate]!.id === id);
  if (!path || getProjectNameSource(id) !== 'system' || !UNNAMED.test(getProjectDisplayName(id, path))) return;
  setProjectDisplayName(id, uniqueName(name, id), { source: 'ai' });
}
