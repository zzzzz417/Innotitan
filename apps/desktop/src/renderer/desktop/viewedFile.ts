// 正在看的文件和项目的主文件是两回事：对话、项目名都跟着主文件，预览、导出、检查跟着正在看的文件。

import { useProjectDisplayName } from '@ui/stores/projectMetadataStore';
import { useProjectStore } from '@ui/stores/projectStore';
import { splitPath } from '../../shared/projectKey';
import { mainOf } from './projectPaths';

/** 顶栏和窗口标题：项目名，看着别的文件时后面带上它。没有打开的项目时为空。 */
export function useViewedTitle(): string {
  const viewed = useProjectStore((state) => state.renderTargetPath);
  const main = useProjectStore((state) => mainOf(state.renderTargetPath, state.files));
  const id = useProjectStore((state) => (main ? (state.files[main]?.id ?? null) : null));
  const name = useProjectDisplayName(id, main);
  if (!viewed) return '';
  return viewed === main ? name : `${name} / ${splitPath(viewed)?.inner ?? viewed}`;
}

/** 在系统的文件管理器里显示。 */
export function revealLabel(): string {
  const { os } = document.documentElement.dataset;
  if (os === 'darwin') return '在访达中显示';
  return os === 'win32' ? '在文件资源管理器中显示' : '在文件管理器中显示';
}
