import { removeReferenceDocument } from './referenceAssets/storage';
import { notifyError } from '../utils/notifications';
import { getProjectState } from '../stores/projectStore';
import { removeProductionDraft, productionDraftKey } from './production/draft';
import { removeModelingDraft } from './modeling/storage';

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

/** Desktop fallback. The Web build replaces this module with its cloud-aware implementation. */
export async function deleteCloudProjectData(input: DeleteCloudProjectDataInput): Promise<void> {
  void input;
}

/** Remove local review metadata; Web replaces this with its cloud-aware cleanup. */
export function deleteLocalProjectData(input: DeleteLocalProjectDataInput): string[] {
  const root = getProjectState().projectRoot;
  removeProductionDraft(
    input.userId,
    root ? `workspace:${root}\u0000${input.filePath}` : `file:${input.fileId}`
  );
  void removeModelingDraft(
    productionDraftKey(
      input.userId,
      root ? `workspace:${root}\u0000${input.filePath}` : `file:${input.fileId}`
    )
  ).catch((error) =>
    notifyError({
      operation: 'Delete modeling metadata',
      error,
      displayMessage: '规格记录清理失败 / Modeling metadata cleanup failed',
    })
  );
  void removeReferenceDocument(
    productionDraftKey(
      input.userId,
      root ? `workspace:${root}\u0000${input.filePath}` : `file:${input.fileId}`
    )
  ).catch((error) =>
    notifyError({
      operation: 'Delete reference originals',
      error,
      displayMessage: '参考原件清理失败 / Reference original cleanup failed',
    })
  );
  return [];
}

export function getDeleteProjectDialogCopy(projectName: string): DeleteProjectDialogCopy {
  return {
    title: '删除项目',
    message: `确定要删除项目“${projectName}”吗？该项目的本地对话和历史记录也会一并删除，且无法恢复。`,
    okLabel: '删除',
    cancelLabel: '取消',
  };
}
