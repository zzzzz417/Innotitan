import {
  buildAutoSavePayload,
  clearLocalStorage,
  computeAutoSaveContentHash,
  generateClientSyncKey,
  getAutoSaveIndex,
  getProjectPreviewImageId,
  hasAutoSavedData,
  loadAllAutoSaved as loadSharedAllAutoSaved,
  loadFromLocalStorage,
  removeProjectPreviewImageId,
  saveToLocalStorage,
  setProjectPreviewImageId,
  type AutoSavePayload,
} from '../../../ui/src/services/localAutoSave';
import { getProjectState } from '../../../ui/src/stores/projectStore';
import { createWorkspaceTab } from '../../../ui/src/stores/workspaceFactories';
import { getWorkspaceState, workspaceStore } from '../../../ui/src/stores/workspaceStore';

export {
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
};
export type { AutoSavePayload };

export function getRestoredActiveProjectPath(payload: AutoSavePayload): string | null {
  if (payload.renderTarget && payload.files[payload.renderTarget] !== undefined) {
    return payload.renderTarget;
  }

  const workspaceName = payload.workspaceName.trim();
  if (workspaceName && payload.files[workspaceName] !== undefined) {
    return workspaceName;
  }

  return Object.keys(payload.files)[0] ?? null;
}

function hydrateWorkspaceForStartupRestore(entries: Array<{ payload: AutoSavePayload }>) {
  if (Object.keys(getProjectState().files).length > 0) return;
  if (entries.length === 0) return;

  const latest = [...entries].sort((a, b) => b.payload.savedAt - a.payload.savedAt)[0];
  const activeProjectPath = getRestoredActiveProjectPath(latest.payload);
  if (!activeProjectPath) return;

  const workspace = getWorkspaceState();
  const existingTab = workspace.tabs.find((tab) => tab.projectPath === activeProjectPath);
  if (existingTab) {
    workspaceStore.getState().setActiveTab(existingTab.id);
    workspaceStore.getState().hideWelcomeScreen();
    return;
  }

  const restoredTab = createWorkspaceTab({
    filePath: null,
    name: activeProjectPath,
    projectPath: activeProjectPath,
  });

  workspaceStore.getState().hydrateWorkspace({
    tabs: [restoredTab],
    activeTabId: restoredTab.id,
    showWelcome: false,
  });
}

export function loadAllAutoSaved(): Array<{ tabId: string; payload: AutoSavePayload }> {
  const entries = loadSharedAllAutoSaved();
  hydrateWorkspaceForStartupRestore(entries);
  return entries;
}
