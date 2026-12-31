// 新建项目 = 新建一个目录，入口是里面的 main.scad；新建文件放在正在看的项目里。

import {
  getUniqueNewScadEntryPath as uniquePath,
  type NewScadEntryKind,
} from '../../../ui/src/utils/newScadEntryPath';
import { newProjectKey } from '../shared/projectKey';
import { currentKey, projects } from './desktop/projectPaths';

export { getUniqueNewProjectDisplayName, type NewScadEntryKind } from '../../../ui/src/utils/newScadEntryPath';

export function getUniqueNewScadEntryPath(
  existingPaths: Iterable<string>,
  parentDir: string,
  kind: NewScadEntryKind = 'file'
): string {
  if (kind === 'project') {
    const used = [...existingPaths];
    return `${newProjectKey((key) => projects.has(key) || used.some((path) => path.startsWith(`${key}/`)))}/main.scad`;
  }
  return uniquePath(existingPaths, parentDir || currentKey() || '', kind);
}
