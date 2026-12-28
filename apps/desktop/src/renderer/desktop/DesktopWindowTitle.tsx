import { useEffect } from 'react';
import { useProjectDisplayName } from '@ui/stores/projectMetadataStore';
import { useProjectStore } from '@ui/stores/projectStore';
import { desktopBridge } from './kernel';

/** 窗口标题（任务栏、调度中心、切换窗口时看到的）跟着当前项目。 */
export function DesktopWindowTitle() {
  const path = useProjectStore((state) => state.renderTargetPath);
  const id = useProjectStore((state) => (path ? (state.files[path]?.id ?? null) : null));
  const name = useProjectDisplayName(id, path);
  useEffect(() => {
    desktopBridge().window.setTitle(path ? `${name} — INNO Studio` : 'INNO Studio');
  }, [name, path]);
  return null;
}
