import { getProjectStore } from '../stores/projectStore';
import { requestRender } from '../stores/renderRequestStore';
import { getWorkspaceState, workspaceStore } from '../stores/workspaceStore';
import { isRenderableOpenScadFilePath } from '../../../../packages/shared/src/openscadProjectFiles';
import { listProjectEntryPaths } from './projectEntries';
import { isProjectDeleted } from './projectLifecycle';

/** Closing the sole open tab must not seed another main when other projects still exist. */
export function closeProjectTabsBeforeRemoval(projectPath: string): boolean {
  const workspace = workspaceStore.getState();
  const closing = workspace.tabs.filter((tab) => tab.projectPath === projectPath);
  if (!closing.length) return false;
  if (closing.length === workspace.tabs.length) {
    const files = getProjectStore().getState().files;
    const nextPath = listProjectEntryPaths(files).find(
      (path) => path !== projectPath && !isProjectDeleted(files[path].id)
    );
    if (nextPath) activateProjectPreviewTarget(nextPath);
  }
  for (const tab of closing) workspaceStore.getState().closeTabLocal(tab.id);
  return true;
}

/**
 * Make a project entry the source of the workspace preview.
 *
 * Project cards and editor tabs are separate from the render target. Keeping this transition in
 * one helper prevents a newly opened card from inheriting the previously selected model.
 */
export function activateProjectPreviewTarget(projectPath: string): boolean {
  const project = getProjectStore().getState();
  if (!isRenderableOpenScadFilePath(projectPath) || !project.files[projectPath]) {
    return false;
  }

  if (project.renderTargetPath !== projectPath) {
    project.setRenderTarget(projectPath);
    requestRender('tab_switch', { renderTargetPath: projectPath });
  }
  const workspace = workspaceStore.getState();
  const existingTab = workspace.tabs.find((tab) => tab.projectPath === projectPath);
  if (existingTab) {
    workspace.setActiveTab(existingTab.id);
  } else {
    const filePath = project.projectRoot ? `${project.projectRoot}/${projectPath}` : null;
    workspace.createTab({
      filePath,
      name: projectPath,
      projectPath,
    });
  }
  return true;
}

/**
 * Open or activate any project file while only moving the preview for renderable OpenSCAD files.
 * Headers remain editable without replacing the current model preview.
 */
export function activateProjectFile(projectPath: string): boolean {
  const project = getProjectStore().getState();
  if (!project.files[projectPath]) return false;

  if (isRenderableOpenScadFilePath(projectPath)) {
    return activateProjectPreviewTarget(projectPath);
  }

  const workspace = workspaceStore.getState();
  const existingTab = workspace.tabs.find((tab) => tab.projectPath === projectPath);
  if (existingTab) {
    workspace.setActiveTab(existingTab.id);
  } else {
    const filePath = project.projectRoot ? `${project.projectRoot}/${projectPath}` : null;
    workspace.createTab({
      filePath,
      name: projectPath,
      projectPath,
    });
  }
  return true;
}

/**
 * Reconcile state after a flow that changes tabs or replaces the project tree independently.
 * The active renderable project is authoritative; header/non-renderable tabs leave the current
 * project preview alone.
 */
export function alignPreviewTargetWithActiveProject(): boolean {
  const workspace = getWorkspaceState();
  const activeTab = workspace.tabs.find((tab) => tab.id === workspace.activeTabId);
  if (!activeTab) return false;
  return activateProjectPreviewTarget(activeTab.projectPath);
}
