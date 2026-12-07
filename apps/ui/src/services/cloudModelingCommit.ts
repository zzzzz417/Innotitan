import { canonicalModeling } from '../../../../packages/shared/src/projectModeling';
import type { CloudProjectContent } from '../types/cloudProject';
import {
  assertCloudAssetContext,
  withCloudRequestDeadline,
  type CloudAssetContext,
} from './cloudCadAssets';
import type { CapturedCloudProject } from './cloudModelingCapture';
import { prepareCloudProjectUpload } from './cloudModelingSnapshot';
import {
  createProjectWithSource,
  getProjectContent,
  updateProjectContent,
} from './cloudProjectService';
import { unpackCloudProjectContent, type CloudProjectFileTree } from './cloudProjectPayload';

export type CloudModelingDestination =
  | {
      kind: 'existing';
      projectId: number;
      version: number;
      contentHash: string;
      historyMode?: 'append' | 'replace';
    }
  | { kind: 'new'; projectName: string; clientSyncKey: string };

export function validateCloudModelingDestination(target: CloudModelingDestination): void {
  if (target.kind === 'existing') {
    if (
      !Number.isSafeInteger(target.projectId) ||
      target.projectId <= 0 ||
      !Number.isSafeInteger(target.version) ||
      target.version < 1 ||
      !/^[a-f0-9]{64}$/.test(target.contentHash) ||
      (target.historyMode !== undefined && !['append', 'replace'].includes(target.historyMode))
    )
      throw new Error('完整工程保存缺少有效的项目版本或内容哈希');
  } else if (
    target.kind !== 'new' ||
    typeof target.projectName !== 'string' ||
    !target.projectName.trim() ||
    typeof target.clientSyncKey !== 'string' ||
    !target.clientSyncKey.trim()
  ) {
    throw new Error('新云项目缺少名称或重试身份');
  }
}

function contentKey(tree: CloudProjectFileTree) {
  return JSON.stringify([
    tree.renderTarget,
    Object.entries(tree.files).sort(([a], [b]) => a.localeCompare(b)),
    Object.entries(tree.fileIds ?? {}).sort(([a], [b]) => a.localeCompare(b)),
    tree.modeling === undefined ? null : canonicalModeling(tree.modeling),
  ]);
}

/** One frozen operation. The queue/UI must acknowledge this capture, never newer live edits. */
export async function commitCapturedCloudProject(
  capture: CapturedCloudProject,
  destination: CloudModelingDestination,
  context: CloudAssetContext
): Promise<CloudProjectContent> {
  assertCloudAssetContext(context);
  const target = { ...destination };
  validateCloudModelingDestination(target);
  const prepared = await prepareCloudProjectUpload(capture.tree, capture.modeling, context);
  assertCloudAssetContext(context);
  return withCloudRequestDeadline(context, async (signal) => {
    let saved: CloudProjectContent;
    if (target.kind === 'existing') {
      // Conflicts propagate with both complete versions. Never refresh the base and overwrite.
      saved = await updateProjectContent(
        target.projectId,
        {
          ...prepared,
          baseVersion: target.version,
          baseContentHash: target.contentHash,
          historyMode: target.historyMode ?? 'replace',
        },
        signal
      );
    } else {
      const created = await createProjectWithSource(
        { ...prepared, projectName: target.projectName, clientSyncKey: target.clientSyncKey },
        signal
      );
      assertCloudAssetContext(context);
      if (!Number.isSafeInteger(created.id) || created.id <= 0)
        throw new Error('云项目创建返回了无效的身份');
      saved = await getProjectContent(created.id, signal);
      if (saved.id !== created.id) throw new Error('恢复的云项目身份与创建结果不一致');
    }
    assertCloudAssetContext(context);
    if (
      (target.kind === 'existing' && saved.id !== target.projectId) ||
      !Number.isSafeInteger(saved.version) ||
      saved.version < 1 ||
      !/^[a-f0-9]{64}$/.test(saved.contentHash) ||
      contentKey(unpackCloudProjectContent(saved)) !== contentKey(prepared)
    )
      throw new Error('服务器尚未确认对应的完整工程快照，请重新同步');
    return saved;
  });
}
