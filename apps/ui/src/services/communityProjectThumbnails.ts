import { getAuthSession } from '../stores/authStore';
import type { CloudProjectListItem } from '../types/cloudProject';
import { getAutoSaveIndex, loadFromLocalStorage } from './localAutoSave';
import {
  createRenderThumbnailFileKey,
  getLatestPersistedRenderThumbnail,
} from './renderThumbnailService';

/** Reuse this account's workbench photos only; choosing a model must not start a render farm. */
export async function getCommunityProjectThumbnails(
  projects: CloudProjectListItem[],
  ownerId: string
): Promise<Record<number, string>> {
  if (getAuthSession()?.user.userId !== ownerId) return {};
  const localFiles = new Map<string, { fileId: string; path: string }>();
  for (const tabId of getAutoSaveIndex()) {
    const saved = loadFromLocalStorage(tabId);
    if (!saved) continue;
    for (const [path, fileId] of Object.entries(saved.fileIds)) {
      // Project-centered cloud sync uses this stable file identity. Never guess an unowned ID.
      localFiles.set(`innocad_project_${fileId}`, { fileId, path });
      if (path === saved.renderTarget) localFiles.set(saved.clientSyncKey, { fileId, path });
    }
  }
  const result: Record<number, string> = {};
  await Promise.all(
    projects.map(async (project) => {
      const local = project.clientSyncKey ? localFiles.get(project.clientSyncKey) : undefined;
      if (!local) return;
      const image = await getLatestPersistedRenderThumbnail(
        createRenderThumbnailFileKey({
          projectRoot: null,
          fullPath: local.path,
          fileId: local.fileId,
        })
      );
      if (image && getAuthSession()?.user.userId === ownerId) result[project.id] = image.dataUrl;
    })
  );
  return getAuthSession()?.user.userId === ownerId ? result : {};
}
