// 桌面端没有云同步：项目文件自动存到本地工作区目录（desktop/workspace），顶栏不放云同步按钮，
// 只在写盘失败时提示。

import { useSyncExternalStore } from 'react';
import { TbAlertTriangle } from 'react-icons/tb';
import type { AutoSaveController } from '@ui/hooks/useAutoSave';
import { onWorkspaceStatus, workspaceError } from './desktop/workspace';

interface SaveToCloudButtonProps {
  autoSave: AutoSaveController;
}

export function SaveToCloudButton(_props: SaveToCloudButtonProps) {
  const error = useSyncExternalStore(onWorkspaceStatus, workspaceError, workspaceError);
  if (!error) return null;
  return (
    <span
      className="flex items-center gap-1 text-xs text-[var(--color-error)]"
      title={`项目文件没能存到本地：${error}`}
    >
      <TbAlertTriangle size={14} />
      保存失败
    </span>
  );
}
