// 桌面端的 localAutoSave：启动恢复从磁盘上的项目读（不是浏览器存储），其余照用 Web 端的实现。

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
  setProjectPreviewImageId,
  type AutoSavePayload,
} from '../../../ui/src/services/localAutoSave';
import { getProjectState } from '../../../ui/src/stores/projectStore';
import { createWorkspaceTab } from '../../../ui/src/stores/workspaceFactories';
import { getWorkspaceState, workspaceStore } from '../../../ui/src/stores/workspaceStore';
import { getRestoredActiveProjectPath } from './localAutoSave.web';
import type { ProjectInfo } from '../shared/bridge';
import { projects } from './desktop/projectPaths';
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
  setProjectPreviewImageId,
};
export type { AutoSavePayload };

/** 文件都在磁盘上，不在浏览器存储里再放一份。 */
export function saveToLocalStorage(_tabId: string, _payload: AutoSavePayload): void {}

export const WORKSPACE_TAB_ID = 'web-workspace';

/** 磁盘上的项目，做成 Web 端恢复用的格式。一个项目都没有时返回 null。 */
function diskPayload(): AutoSavePayload | null {
  const snapshot = workspaceSnapshot();
  if (!snapshot || projects.size === 0) return null;
  const entry = (project: ProjectInfo) => `${project.key}/${project.entry}`;
  const opened = [...projects.values()];
  const renderTarget = entry(projects.get(snapshot.active ?? '') ?? opened[0]!);
  return buildAutoSavePayload({
    workspaceName: renderTarget,
    files: snapshot.files,
    fileIds: Object.fromEntries(opened.map((project) => [entry(project), project.id])),
    renderTarget,
    savedAt: Date.now(),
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

/** App 启动时调用一次：返回磁盘上的项目，之后开始把修改写回磁盘。 */
export function loadAllAutoSaved(): Array<{ tabId: string; payload: AutoSavePayload }> {
  const payload = diskPayload();
  if (payload) hydrateWorkspaceForStartupRestore(payload);
  // App 在这次调用之后同步地把文件放进 projectStore；下一轮再开始写盘。
  setTimeout(startWorkspaceSync, 0);
  return payload ? [{ tabId: WORKSPACE_TAB_ID, payload }] : [];
}
