// 桌面端没有登录。界面在未登录时才放登录按钮，这个位置改放工作区的写盘失败提示
// （Web 端放在云同步按钮里，未登录时那个按钮不显示）。

import { useSyncExternalStore } from 'react';
import { TbAlertTriangle } from 'react-icons/tb';
import { onWorkspaceStatus, workspaceError } from './desktop/workspace';

export function LoginButton(_props: { compact?: boolean }) {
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
