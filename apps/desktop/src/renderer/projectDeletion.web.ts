import { assertApiRequestOwner } from '@ui/services/apiClient';
import { markProjectDeleted, withProjectCloudLock } from '@ui/services/projectLifecycle';
import { removeReferenceDocument } from '@ui/services/referenceAssets/storage';
import { notifyError } from '@ui/utils/notifications';
import { removeProductionDraft, productionDraftKey } from '@ui/services/production/draft';
import { removeModelingDraft } from '@ui/services/modeling/storage';
import { getRenderArtifactState } from '@ui/stores/renderArtifactStore';
import { removeProjectDisplayName } from '@ui/stores/projectMetadataStore';
import {
  isProjectCloudSyncDeferred,
  removeProjectCloudSyncDeferral,
} from '@ui/stores/projectCloudSyncEligibilityStore';
import {
  getProjectCloudBinding,
  restoreProjectCloudBinding,
  unbindProjectFromCloud,
} from '@ui/stores/cloudWorkspaceStore';
import { ApiError } from '@ui/services/apiClient';
import { deleteCloudProject, listMyProjects } from '@ui/services/cloudProjectService';
import { getProjectClientSyncKey } from '@ui/services/projectCloudSync';
import {
  createRenderThumbnailFileKey,
  deletePersistedRenderThumbnail,
} from '@ui/services/renderThumbnailService';
import { removeProjectFromLocalAutoSave } from '@ui/services/localAutoSave';
import { deleteLocalProjectAiConversations } from './aiConversationService.web';
import {
  clearProjectConversationSelection,
  getProjectConversationScopeKey,
} from './projectConversationScope.web';
import { deleteSidebarOrder, removeSidebarOrderItem } from './sidebarOrder.web';
import { cloudModelingQueue } from '@ui/services/cloudModelingQueue';

export interface DeleteLocalProjectDataInput {
  fileId: string;
  filePath: string;
  userId: string | null;
}

export interface DeleteCloudProjectDataInput {
  fileId: string;
  userId: string | null;
}

export interface DeleteProjectDialogCopy {
  title: string;
  message: string;
  okLabel: string;
  cancelLabel: string;
}

export function getDeleteProjectDialogCopy(projectName: string): DeleteProjectDialogCopy {
  return {
    title: '删除项目',
    message: `确定要删除项目“${projectName}”吗？该项目的本地对话和历史记录也会一并删除，且无法恢复。`,
    okLabel: '删除',
    cancelLabel: '取消',
  };
}

export function getDeleteProjectsDialogCopy(
  projectNames: readonly string[]
): DeleteProjectDialogCopy {
  if (projectNames.length === 1) {
    return getDeleteProjectDialogCopy(projectNames[0]);
  }

  return {
    title: '删除项目',
    message: `确定要删除已选的 ${projectNames.length} 个项目吗？这些项目的本地对话和历史记录也会一并删除，且无法恢复。`,
    okLabel: '删除',
    cancelLabel: '取消',
  };
}

export async function deleteCloudProjectData({
  fileId,
  userId,
}: DeleteCloudProjectDataInput): Promise<void> {
  await withProjectCloudLock(fileId, userId, async () => {
    assertApiRequestOwner(userId);
    if (userId === null) {
      markProjectDeleted(fileId, userId);
      return;
    }

    if (isProjectCloudSyncDeferred(fileId)) {
      markProjectDeleted(fileId, userId);
      assertApiRequestOwner(userId);
      unbindProjectFromCloud(fileId);
      return;
    }

    const clientSyncKey = getProjectClientSyncKey(fileId);
    const binding =
      getProjectCloudBinding(fileId) ?? restoreProjectCloudBinding(fileId, clientSyncKey);
    const projectId =
      binding?.projectId ??
      (await listMyProjects()).find((project) => project.clientSyncKey === clientSyncKey)?.id;

    if (projectId === undefined) {
      assertApiRequestOwner(userId);
      markProjectDeleted(fileId, userId);
      unbindProjectFromCloud(fileId);
      return;
    }

    assertApiRequestOwner(userId);
    try {
      await deleteCloudProject(projectId);
    } catch (error) {
      if (!(error instanceof ApiError && (error.httpStatus === 404 || error.code === 404))) {
        throw error;
      }
    }
    assertApiRequestOwner(userId);
    unbindProjectFromCloud(fileId);
    markProjectDeleted(fileId, userId);
  });
}

export function deleteLocalProjectData({
  fileId,
  filePath,
  userId,
}: DeleteLocalProjectDataInput): string[] {
  assertApiRequestOwner(userId);
  if (userId !== null) {
    void cloudModelingQueue.markDeleted(fileId).catch((error) =>
      notifyError({
        operation: 'Delete queued modeling snapshot',
        error,
        displayMessage: '项目同步队列清理失败 / Project sync queue cleanup failed',
      })
    );
  }
  const wasCloudSyncDeferred = isProjectCloudSyncDeferred(fileId);
  const conversationScopeKey = getProjectConversationScopeKey(userId, null, fileId);
  const deletedConversationIds = deleteLocalProjectAiConversations(fileId);

  clearProjectConversationSelection(conversationScopeKey);
  if (conversationScopeKey) {
    deleteSidebarOrder(`conversations:${conversationScopeKey}`);
  }
  removeSidebarOrderItem(`projects:${userId ?? 'anonymous'}`, fileId);
  removeProjectDisplayName(fileId);
  removeProductionDraft(userId, `file:${fileId}`);
  void removeModelingDraft(productionDraftKey(userId, `file:${fileId}`)).catch((error) =>
    notifyError({
      operation: 'Delete modeling metadata',
      error,
      displayMessage: '规格记录清理失败 / Modeling metadata cleanup failed',
    })
  );

  void deletePersistedRenderThumbnail(
    createRenderThumbnailFileKey({
      projectRoot: null,
      fullPath: filePath,
      fileId,
    })
  );
  removeProjectFromLocalAutoSave(fileId, {
    removeFromCloudBaseline: wasCloudSyncDeferred,
  });
  removeProjectCloudSyncDeferral(fileId);
  getRenderArtifactState().clearArtifactsForTarget(filePath);

  void removeReferenceDocument(productionDraftKey(userId, `file:${fileId}`)).catch((error) =>
    notifyError({
      operation: 'Delete reference originals',
      error,
      displayMessage: '参考原件清理失败 / Reference original cleanup failed',
    })
  );
  return deletedConversationIds;
}
