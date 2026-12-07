import { getAuthSession } from '@ui/stores/authStore';
import { getProjectStore } from '@ui/stores/projectStore';
import { getProjectDisplayName } from '@ui/stores/projectMetadataStore';
import { isProjectCloudSyncDeferred } from '@ui/stores/projectCloudSyncEligibilityStore';
import { getProjectCloudBinding, unbindProjectFromCloud } from '@ui/stores/cloudWorkspaceStore';
import { isUntouchedOpenScadStarterSource } from '@ui/stores/workspaceFactories';
import { getProjectClientSyncKey } from '@ui/services/projectCloudSync';
import { pruneUnusedCloudStarter } from '@ui/services/cloudProjectService';
import {
  isProjectDeleted,
  markProjectDeleted,
  withProjectCloudLock,
} from '@ui/services/projectLifecycle';
import { closeProjectTabsBeforeRemoval } from '@ui/services/projectPreviewActivation';
import { readReferenceDocument } from '@ui/services/referenceAssets/storage';
import { readModelingDraftSnapshot } from '@ui/services/modeling/storage';
import { productionDraftKey } from '@ui/services/production/draft';
import type { CloudProjectListItem } from '@ui/types/cloudProject';
import { hasLocalProjectConversations } from './aiConversationService.web';
import { deleteLocalProjectData } from './projectDeletion.web';
import {
  isEmptyStarterProject,
  listProjectPaths,
  projectContentSignature,
} from './projectList.web';

let running: Promise<number> | null = null;

/** Consolidate unused templates in storage, never by hiding cards. Failed checks preserve data. */
export function cleanupEmptyProjects(
  remoteProjects: readonly CloudProjectListItem[],
  activePath: () => string | null
): Promise<number> {
  if (running) return Promise.resolve(0);
  const owner = getAuthSession()?.user.userId ?? null;
  running = (async () => {
    const initial = getProjectStore().getState();
    if (initial.projectRoot) return 0;
    const candidates = listProjectPaths(initial.files)
      .filter((path) => {
        const file = initial.files[path];
        return (
          !isProjectDeleted(file.id, owner) &&
          // New projects stay local until modeling starts; they are intentional drafts.
          !isProjectCloudSyncDeferred(file.id) &&
          isEmptyStarterProject(getProjectDisplayName(file.id, path), file.content) &&
          isUntouchedOpenScadStarterSource(file.savedContent)
        );
      })
      .sort((a, b) => {
        // All tabs choose the same survivor. Prefer the ordinary main entry.
        const rank = (path: string) =>
          getProjectDisplayName(initial.files[path].id, path).toLowerCase() === 'main' ? 0 : 1;
        return rank(a) - rank(b) || initial.files[a].id.localeCompare(initial.files[b].id);
      });
    if (candidates.length < 2) return 0;
    const keeper = initial.files[candidates[0]];
    let count = 0;
    for (const path of candidates.slice(1)) {
      const captured = initial.files[path];
      const current = () => getProjectStore().getState();
      const valid = () =>
        (getAuthSession()?.user.userId ?? null) === owner &&
        current().projectRoot === null &&
        current().files[path]?.id === captured.id &&
        current().files[path]?.content === captured.content &&
        isUntouchedOpenScadStarterSource(current().files[path]?.savedContent ?? '') &&
        isEmptyStarterProject(getProjectDisplayName(captured.id, path), captured.content) &&
        Object.values(current().files).some((file) => file.id === keeper.id) &&
        activePath() !== path &&
        !isProjectCloudSyncDeferred(captured.id) &&
        !hasLocalProjectConversations(captured.id);
      if (!valid()) continue;
      try {
        await withProjectCloudLock(captured.id, owner, async () => {
          if (!valid()) return;
          // A source used by another model is a dependency, even if it looks like a template.
          if (
            listProjectPaths(current().files).some(
              (other) =>
                other !== path &&
                projectContentSignature(other, current().files)
                  .split('|')
                  .some((part) => part.startsWith(`${path}:`))
            )
          )
            return;
          const scope = productionDraftKey(owner, `file:${captured.id}`);
          if (readModelingDraftSnapshot(scope) !== null || localStorage.getItem(scope) !== null)
            return;
          const references = await readReferenceDocument(scope);
          if (references.items.length || Object.keys(references.records).length || !valid()) return;
          const remote = remoteProjects.find(
            (project) => project.clientSyncKey === getProjectClientSyncKey(captured.id)
          );
          const binding = getProjectCloudBinding(captured.id);
          // A missing bound row may represent a remote change; ordinary synchronization handles it.
          if (binding && !remote) return;
          if (remote) {
            const deleted = await pruneUnusedCloudStarter(
              remote.id,
              captured.id,
              remote.contentHash
            );
            if (!deleted || !valid()) return;
          }
          const latestReferences = await readReferenceDocument(scope);
          if (
            !valid() ||
            latestReferences.items.length ||
            Object.keys(latestReferences.records).length ||
            readModelingDraftSnapshot(scope) !== null ||
            localStorage.getItem(scope) !== null
          )
            return;
          markProjectDeleted(captured.id, owner);
          unbindProjectFromCloud(captured.id);
          closeProjectTabsBeforeRemoval(path);
          current().removeFile(path);
          deleteLocalProjectData({ fileId: captured.id, filePath: path, userId: owner });
          count += 1;
        });
      } catch (error) {
        // Offline, inaccessible metadata, conflicts and older servers must never imply emptiness.
        console.warn('Unused project cleanup deferred', error);
      }
    }
    return count;
  })().finally(() => {
    running = null;
  });
  return running;
}
