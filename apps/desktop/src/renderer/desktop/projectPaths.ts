// 界面里所有项目的文件在一棵树上，路径是 `<项目键>/<相对路径>`。这里只管哪些项目开着、各自的入口是哪个文件，
// 不引用界面的状态，替换 apps/ui 模块的文件也能用。

import type { ProjectInfo } from '../../shared/bridge';
import { splitPath } from '../../shared/projectKey';

type Files = Record<string, { id?: string }>;

/** 磁盘上有的项目。 */
export const projects = new Map<string, ProjectInfo>();

/** 刚加进来、还没存过的项目，正在看的文件就是入口。 */
let current: string | null = null;
export const setCurrentPath = (path: string | null): void => void (current = path);

/** 正在看的项目的键。 */
export const currentKey = (): string | null => (current ? (splitPath(current)?.key ?? null) : null);

const isScad = (path: string) => path.toLowerCase().endsWith('.scad');

function pickEntry(key: string, paths: string[], files: Files): string | null {
  const known = projects.get(key);
  if (known) {
    const recorded = `${key}/${known.entry}`;
    if (recorded in files) return recorded;
    const renamed = paths.find((path) => files[path]!.id === known.id);
    if (renamed) return renamed;
  } else if (current && paths.includes(current)) return current;
  const main = `${key}/main.scad`;
  return paths.includes(main) ? main : (paths.find((path) => path.split('/').length === 2) ?? paths[0] ?? null);
}

/** 每个项目的入口文件，按加进来的顺序。没归进项目的零散 `.scad` 各算一个（很快会归进去）。 */
export function listEntries(files: Files): string[] {
  const groups = new Map<string, string[]>();
  for (const path of Object.keys(files)) {
    if (!isScad(path)) continue;
    const key = splitPath(path)?.key ?? `\0${path}`;
    const group = groups.get(key);
    if (group) group.push(path);
    else groups.set(key, [path]);
  }
  return [...groups].flatMap(([key, paths]) => (key.startsWith('\0') ? paths : (pickEntry(key, paths, files) ?? [])));
}

export function entryOf(key: string, files: Files): string | null {
  const paths = Object.keys(files).filter((path) => path.startsWith(`${key}/`) && isScad(path));
  return pickEntry(key, paths, files);
}

/** 这个文件所在项目的主文件；没归进项目的就是它自己。 */
export function mainOf(path: string | null, files: Files): string | null {
  const key = path && splitPath(path)?.key;
  return (key && entryOf(key, files)) || path;
}
