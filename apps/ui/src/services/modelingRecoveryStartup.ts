import { getAuthSession } from '../stores/authStore';
import { getProjectStore } from '../stores/projectStore';
import { createWorkspaceTab } from '../stores/workspaceFactories';
import { workspaceStore } from '../stores/workspaceStore';
import { parseAutoSaveRecoveryPayload, type AutoSaveRecoverySnapshot } from './localAutoSave';
import { clearModelingRecoveryActivation } from './modelingRecoveryActivation';

let handoff: { snapshot: AutoSaveRecoverySnapshot; raw: string } | null = null;
export function stageModelingRecoveryStartup(value: NonNullable<typeof handoff>): void {
  handoff = structuredClone(value);
}
/** Runs before editor auto-save effects and takes precedence over normal latest-file selection. */
export function restoreModelingRecoveryStartup(): boolean {
  const pending = handoff;
  handoff = null;
  if (!pending || pending.snapshot.ownerId !== getAuthSession()?.user.userId) return false;
  const { snapshot, raw } = pending;
  const payload = parseAutoSaveRecoveryPayload(snapshot.raw);
  if (payload) {
    const target = payload.renderTarget!;
    getProjectStore().getState().openProject(null, payload.files, target, payload.fileIds);
    const tab = createWorkspaceTab({ name: target, projectPath: target });
    workspaceStore
      .getState()
      .hydrateWorkspace({ tabs: [tab], activeTabId: tab.id, showWelcome: false });
    for (const [path, content] of Object.entries(payload.files))
      getProjectStore().getState().markFileSaved(path, content);
  }
  // A rollback to absence keeps the welcome workspace and skips unrelated recovery entries.
  clearModelingRecoveryActivation(snapshot.ownerId, raw);
  return true;
}
