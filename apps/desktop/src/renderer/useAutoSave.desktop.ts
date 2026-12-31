// 桌面端的自动保存：项目文件写进各自的目录（desktop/workspace.ts 负责），没有云同步。

import { useCallback, useEffect, useState } from 'react';
import type { AutoSaveController, AutoSaveState } from '@ui/hooks/useAutoSave';
import { getProjectStore } from '@ui/stores/projectStore';
import { flushWorkspace, onWorkspaceStatus, scheduleWorkspaceFlush, workspaceError } from './desktop/workspace';

export function useAutoSave(_activeTabId: string | null): AutoSaveController {
  const [state, setState] = useState<AutoSaveState>({
    lastSavedAt: null,
    isSaving: false,
    isMerging: false,
    saveTarget: 'local',
    error: workspaceError(),
    retryAt: null,
  });

  useEffect(
    () => onWorkspaceStatus(() => setState((current) => ({ ...current, error: workspaceError() }))),
    []
  );

  useEffect(
    () =>
      getProjectStore().subscribe((next, previous) => {
        if (next.contentVersion !== previous.contentVersion) {
          setState((current) => ({ ...current, lastSavedAt: Date.now() }));
        }
      }),
    []
  );

  useEffect(() => {
    const flush = () => void flushWorkspace().catch(() => undefined);
    window.addEventListener('beforeunload', flush);
    return () => window.removeEventListener('beforeunload', flush);
  }, []);

  const syncNow = useCallback(() => {
    setState((current) => ({ ...current, isSaving: true }));
    void flushWorkspace()
      .catch(() => undefined)
      .finally(() => setState((current) => ({ ...current, isSaving: false, lastSavedAt: Date.now() })));
  }, []);

  // 模型的修改由内核直接写盘，一轮结束时把界面这边的修改也落盘。
  const beginAiTurn = useCallback(() => undefined, []);
  const finishAiTurn = useCallback(() => scheduleWorkspaceFlush(0), []);

  return { ...state, syncNow, beginAiTurn, finishAiTurn };
}
