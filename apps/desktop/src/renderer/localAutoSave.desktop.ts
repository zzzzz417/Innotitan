// 桌面端的 localAutoSave：启动恢复从工作区目录读（不是浏览器存储），其余照用 Web 端的实现。

import {
  buildAutoSavePayload,
  clearLocalStorage,
  computeAutoSaveContentHash,
  generateClientSyncKey,
  getAutoSaveIndex,
  getProjectPreviewImageId,
  hasAutoSavedData,
  loadFromLocalStorage,
  removeProjectPreviewImageId,
  saveToLocalStorage,
  setProjectPreviewImageId,
  type AutoSavePayload,
} from '../../../ui/src/services/localAutoSave';
import { getProjectState } from '../../../ui/src/stores/projectStore';
import { createWorkspaceTab } from '../../../ui/src/stores/workspaceFactories';
import { getWorkspaceState, workspaceStore } from '../../../ui/src/stores/workspaceStore';
import { getRestoredActiveProjectPath } from './localAutoSave.web';
import { startWorkspaceSync, workspaceSnapshot } from './desktop/workspace';

export {
  buildAutoSavePayload,
  clearLocalStorage,
  computeAutoSaveContentHash,
  generateClientSyncKey,
  getAutoSaveIndex,
  getProjectPreviewImageId,
  getRestoredActiveProjectPath,
  hasAutoSavedData,
  loadFromLocalStorage,
  removeProjectPreviewImageId,
  saveToLocalStorage,
  setProjectPreviewImageId,
};
export type { AutoSavePayload };

export const WORKSPACE_TAB_ID = 'web-workspace';

/** 工作区目录里的文件，做成 Web 端恢复用的格式。目录是空的返回 null。 */
function diskPayload(): AutoSavePayload | null {
  const snapshot = workspaceSnapshot();
  if (!snapshot || Object.keys(snapshot.files).length === 0) return null;
  const files = snapshot.files;
  const fileIds = Object.fromEntries(
    Object.entries(snapshot.meta?.fileIds ?? {}).filter(([path]) => path in files)
  );
  const recorded = snapshot.meta?.renderTarget;
  const renderTarget =
    recorded && recorded in files
      ? recorded
      : (Object.keys(files).find((path) => path.endsWith('.scad')) ?? Object.keys(files)[0] ?? null);
  return buildAutoSavePayload({
    workspaceName: renderTarget ?? 'main.scad',
    files,
    fileIds,
    renderTarget,
    savedAt: snapshot.meta?.savedAt ?? Date.now(),
    existing: null,
  });
}

function hydrateWorkspaceForStartupRestore(payload: AutoSavePayload): void {
  if (Object.keys(getProjectState().files).length > 0) return;
  const activeProjectPath = getRestoredActiveProjectPath(payload);
  if (!activeProjectPath) return;
  const workspace = getWorkspaceState();
  const existingTab = workspace.tabs.find((tab) => tab.projectPath === activeProjectPath);
  if (existingTab) {
    workspaceStore.getState().setActiveTab(existingTab.id);
    workspaceStore.getState().hideWelcomeScreen();
    return;
  }
  const restoredTab = createWorkspaceTab({ filePath: null, name: activeProjectPath, projectPath: activeProjectPath });
  workspaceStore.getState().hydrateWorkspace({ tabs: [restoredTab], activeTabId: restoredTab.id, showWelcome: false });
}

/** App 启动时调用一次：返回工作区目录的内容，之后开始把修改写回磁盘。 */
export function loadAllAutoSaved(): Array<{ tabId: string; payload: AutoSavePayload }> {
  const payload = diskPayload();
  if (payload) hydrateWorkspaceForStartupRestore(payload);
  // App 在这次调用之后同步地把文件放进 projectStore；下一轮再开始写盘。
  setTimeout(startWorkspaceSync, 0);
  return payload ? [{ tabId: WORKSPACE_TAB_ID, payload }] : [];
}
