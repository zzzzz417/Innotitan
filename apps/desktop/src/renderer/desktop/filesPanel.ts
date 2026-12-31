// 右侧文件列表的状态：开着还是收着、哪些文件刚改过。不引用 workspace.ts，它也要用这里。

import { create } from 'zustand';
import { isRenderableOpenScadFilePath } from '../../../../../packages/shared/src/openscadProjectFiles';
import { getProjectState } from '@ui/stores/projectStore';
import { splitPath } from '../../shared/projectKey';

const STORAGE_KEY = 'innotitan.filesPanel';

interface FilesPanelState {
  /** 用户选过开或收；没选过时有好几个模型文件就打开。 */
  chosen: boolean | null;
  /** 窗口窄，列表盖在预览上面。每次都从收着开始，不记。 */
  floating: boolean;
  floatingOpen: boolean;
  /** 改过、还没看过的文件。 */
  changed: ReadonlySet<string>;
  /** 磁盘上的文件变了就加一，列表重新读。 */
  revision: number;
}

const narrow = window.matchMedia('(max-width: 1179px)');

function readChoice(): boolean | null {
  const value = localStorage.getItem(STORAGE_KEY);
  return value === 'open' ? true : value === 'closed' ? false : null;
}

export const useFilesPanel = create<FilesPanelState>(() => ({
  chosen: readChoice(),
  floating: narrow.matches,
  floatingOpen: false,
  changed: new Set(),
  revision: 0,
}));

narrow.addEventListener('change', () => useFilesPanel.setState({ floating: narrow.matches, floatingOpen: false }));

/** 正在看的项目里有几个模型文件。 */
export function countModels(files: Record<string, unknown>, viewed: string | null): number {
  const key = viewed && splitPath(viewed)?.key;
  if (!key) return 0;
  return Object.keys(files).filter((path) => path.startsWith(`${key}/`) && isRenderableOpenScadFilePath(path)).length;
}

export const isPanelOpen = (state: FilesPanelState, models: number): boolean =>
  state.floating ? state.floatingOpen : (state.chosen ?? models > 1);

export function toggleFilesPanel(): void {
  const state = useFilesPanel.getState();
  const { files, renderTargetPath } = getProjectState();
  const open = !isPanelOpen(state, countModels(files, renderTargetPath));
  if (state.floating) return useFilesPanel.setState({ floatingOpen: open });
  localStorage.setItem(STORAGE_KEY, open ? 'open' : 'closed');
  useFilesPanel.setState({ chosen: open });
}

/** 磁盘上的文件变了；`edited` 是内容变了的，在列表里标一下，正在看的不用标。 */
export function filesChanged(edited: Iterable<string>, viewed: string | null): void {
  useFilesPanel.setState(({ changed, revision }) => {
    const next = new Set([...changed, ...edited]);
    if (viewed) next.delete(viewed);
    return { changed: next, revision: revision + 1 };
  });
}

/** 看过了，或者这个项目开始新的一轮：去掉标记。 */
export function clearChanged(match: (path: string) => boolean): void {
  const { changed } = useFilesPanel.getState();
  const next = new Set([...changed].filter((path) => !match(path)));
  if (next.size !== changed.size) useFilesPanel.setState({ changed: next });
}
