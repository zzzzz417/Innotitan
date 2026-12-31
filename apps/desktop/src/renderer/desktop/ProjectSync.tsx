// 不显示东西：项目改名后写进目录里的 project.json；启动时有打不开的项目就提示。

import { useEffect } from 'react';
import { toast } from 'sonner';
import { useProjectMetadataRevision } from '@ui/stores/projectMetadataStore';
import { desktopBridge } from './kernel';
import { bridgeMessage, openFolder, scheduleWorkspaceFlush, workspaceSnapshot } from './workspace';

let reported = false;

function reportProblems(): void {
  if (reported) return;
  reported = true;
  for (const { key, name, path, external, reason } of workspaceSnapshot()?.problems ?? []) {
    const id = `project-problem-${key}`;
    toast.warning(reason === 'missing' ? `找不到项目“${name}”的文件夹` : `项目“${name}”打不开`, {
      id,
      description: reason === 'missing' ? path : `${path}\n入口文件太大，或者不是 UTF-8 编码。`,
      duration: Infinity,
      closeButton: true,
      ...(external
        ? {
            action: {
              label: '重新指定…',
              onClick: (event) => {
                event.preventDefault(); // 选好了才收起提示。
                void openFolder(key).then(
                  (opened) => opened && toast.dismiss(id),
                  (error: unknown) => toast.error(bridgeMessage(error))
                );
              },
            },
            cancel: { label: '移除', onClick: () => void desktopBridge().workspace.removeProject(key) },
          }
        : {}),
    });
  }
}

export function ProjectSync() {
  const revision = useProjectMetadataRevision();
  useEffect(() => scheduleWorkspaceFlush(), [revision]);
  useEffect(() => {
    // App 里的提示条挂载好之后再弹。
    const timer = setTimeout(reportProblems, 1000);
    return () => clearTimeout(timer);
  }, []);
  return null;
}
