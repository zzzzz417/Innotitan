import { getProjectStore } from '../stores/projectStore';
import type { ProjectStoreState } from '../stores/projectTypes';
import { assertCloudAssetContext, type CloudAssetContext } from './cloudCadAssets';
import type { CapturedCloudModeling, ModelingSourceTree } from './cloudModelingSnapshot';
import { modelingScopeKey, readModelingDraftForSync } from './modeling/storage';
import { portableReferences } from './referenceAssets/portable';
import { readReferenceDocument, readReferenceRevisions } from './referenceAssets/storage';

export interface CapturedCloudProject {
  tree: ModelingSourceTree;
  modeling: CapturedCloudModeling;
  /** Local revisions are guards for capture/acknowledgement, never server save preconditions. */
  revisions: Array<{ scope: string; review: number; references: number }>;
}

/** Freeze source first, then reject mixed metadata revisions before admitting any upload. */
export async function captureCloudProjectModeling(
  state: ProjectStoreState,
  sourceTree: ModelingSourceTree,
  context: CloudAssetContext
): Promise<CapturedCloudProject> {
  const tree = structuredClone(sourceTree);
  const check = () => {
    assertCloudAssetContext(context);
    const current = getProjectStore().getState();
    if (
      current.projectRoot !== state.projectRoot ||
      Object.keys(tree.files).some(
        (path) =>
          state.files[path]?.id !== tree.fileIds?.[path] ||
          state.files[path]?.content !== tree.files[path] ||
          current.files[path]?.id !== tree.fileIds?.[path] ||
          current.files[path]?.content !== tree.files[path]
      )
    )
      throw new Error('捕获工程期间源码或文件身份已变化，请重试');
  };
  check();
  const modeling: CapturedCloudModeling = { schemaVersion: 1, files: {} };
  const revisions: CapturedCloudProject['revisions'] = [];
  for (const path of Object.keys(tree.files)) {
    if (!path.toLowerCase().endsWith('.scad')) continue;
    const scope = modelingScopeKey(state, path, context.ownerId);
    const fileId = tree.fileIds?.[path];
    if (!scope || !fileId || ['__proto__', 'constructor', 'prototype'].includes(fileId))
      throw new Error('无法确定建模记录所属的文件身份');
    const review = structuredClone(readModelingDraftForSync(scope));
    const document = await readReferenceDocument(scope);
    check();
    revisions.push({ scope, review: review.revision, references: document.revision });
    // Include explicit empty records so deleting the last requirement/reference survives sync.
    const references = portableReferences(document).map((reference, index) => ({
      ...reference,
      id: document.items[index].id,
    }));
    modeling.files[fileId] = { review, references };
  }
  const latest = await readReferenceRevisions(revisions.map(({ scope }) => scope));
  check();
  if (
    revisions.some(
      ({ scope, review, references }) =>
        readModelingDraftForSync(scope).revision !== review || latest.get(scope) !== references
    )
  )
    throw new Error('捕获工程期间规格或参考模型已变化，请重试');
  return structuredClone({ tree, modeling, revisions });
}
