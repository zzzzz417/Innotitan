import { setProjectDisplayName } from '../stores/projectMetadataStore';
import { getAuthSession } from '../stores/authStore';
import { getProjectStore } from '../stores/projectStore';
import { workspaceStore } from '../stores/workspaceStore';
import type { ProjectStoreState, ProjectFile } from '../stores/projectTypes';
import { createRandomId } from '../utils/randomId';
import type {
  ProjectExportData,
  ProjectImportResult,
  PortableModelingReview,
} from '../utils/projectZip';
import { emptyModelingDraft } from './modeling/contracts';
import { modelingScopeKey, readModelingDraft, saveNewModelingDrafts } from './modeling/storage';
import { activateProjectPreviewTarget } from './projectPreviewActivation';
import { requestRender } from '../stores/renderRequestStore';
import {
  createReferenceRecord,
  emptyReferenceDocument,
  initialReferencePlacement,
  validateReferenceManifest,
  type ReferenceDocument,
} from './referenceAssets/document';
import {
  portableReferences,
  portableReferenceInput,
  verifyReferenceHashes,
  checkRestoredSources,
  validatePortableReference,
} from './referenceAssets/portable';
import {
  readReferenceDocument,
  readReferenceRevisions,
  saveNewReferenceDocuments,
} from './referenceAssets/storage';
import { readReferenceAsset } from './referenceAssets/job';
import { ASSET_LIMITS } from './referenceAssets/types';

const packageChanged = () =>
  new Error(
    'Workspace or account changed during package operation / 项目包处理期间工作区或账户已变化'
  );
function checkContext(state: ProjectStoreState, owner: string | null, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (!isProjectPackageContextCurrent(state, owner)) throw packageChanged();
}

export const projectPackageOwner = () => getAuthSession()?.user.userId ?? null;

/** Save-state bookkeeping may change objects without changing source or identity. */
export function isProjectPackageContextCurrent(expected: ProjectStoreState, owner: string | null) {
  const current = getProjectStore().getState();
  if (
    current.projectRoot !== expected.projectRoot ||
    projectPackageOwner() !== owner ||
    current.renderTargetPath !== expected.renderTargetPath ||
    JSON.stringify(current.emptyFolders) !== JSON.stringify(expected.emptyFolders)
  )
    return false;
  const paths = Object.keys(current.files);
  return (
    paths.length === Object.keys(expected.files).length &&
    paths.every(
      (path) =>
        current.files[path].id === expected.files[path]?.id &&
        current.files[path].content === expected.files[path]?.content
    )
  );
}

export async function captureProjectPackage(
  state: ProjectStoreState,
  owner: string | null,
  signal?: AbortSignal
): Promise<ProjectExportData> {
  checkContext(state, owner, signal);
  if (!state.renderTargetPath) throw new Error('No project selected / 未选择项目');
  const modeling: Record<string, PortableModelingReview> = {};
  for (const path of Object.keys(state.files)) {
    const key = modelingScopeKey(state, path, owner);
    if (!key) continue;
    const draft = readModelingDraft(key);
    if (draft.report || draft.specification.title || draft.specification.requirements.length)
      modeling[path] = { specification: draft.specification, report: draft.report };
  }
  const references: NonNullable<ProjectExportData['references']> = {};
  const revisions = new Map<string, number>();
  let sourceBytes = 0,
    triangles = 0;
  for (const path of Object.keys(state.files)) {
    checkContext(state, owner, signal);
    const key = modelingScopeKey(state, path, owner)!;
    const document = await readReferenceDocument(key);
    revisions.set(key, document.revision);
    for (const item of document.items) {
      sourceBytes += item.sourceBytes;
      triangles += item.triangles;
    }
    if (sourceBytes > 50 * 1024 * 1024 || triangles > ASSET_LIMITS.renderedTriangles)
      throw new Error(
        'Project reference budget exceeded (50 MiB / 500,000 triangles) / 项目参考数据超出包预算'
      );
    if (document.items.length) references[path] = portableReferences(document);
  }
  const latest = await readReferenceRevisions([...revisions.keys()]);
  checkContext(state, owner, signal);
  if ([...revisions].some(([key, revision]) => latest.get(key) !== revision))
    throw new Error(
      'Reference models changed during export. Retry / 导出期间参考模型已变化，请重试'
    );
  return {
    files: Object.fromEntries(
      Object.entries(state.files).map(([path, file]) => [path, file.content])
    ),
    renderTargetPath: state.renderTargetPath,
    modeling,
    ...(Object.keys(references).length ? { references } : {}),
  };
}

/** Append to the workspace. Replacing a Web tree could make cloud sync delete prior projects. */
export async function restoreProjectPackage(
  data: ProjectImportResult,
  filename: string,
  expected: ProjectStoreState,
  owner: string | null,
  signal?: AbortSignal
) {
  const store = getProjectStore();
  checkContext(expected, owner, signal);
  const stem =
    filename
      .replace(/\.zip$/i, '')
      .replace(/[^\p{L}\p{N}_-]/gu, '_')
      .slice(0, 60) || 'project';
  const base = 'import-' + stem;
  let folder = base,
    suffix = 2;
  const occupied = [...Object.keys(expected.files), ...store.getState().emptyFolders];
  while (occupied.some((p) => p === folder || p.startsWith(folder + '/')))
    folder = base + '-' + suffix++;
  const files: Record<string, string> = {},
    fileIds: Record<string, string> = {};
  const additions: Record<string, ProjectFile> = {};
  for (const [path, content] of Object.entries(data.files)) {
    const next = folder + '/' + path,
      id = createRandomId();
    files[next] = content;
    fileIds[next] = id;
    additions[next] = {
      id,
      content,
      savedContent: content,
      customizerBaseContent: content,
      isDirty: true,
      isVirtual: true,
    };
  }
  const state = { ...expected, files: { ...expected.files, ...additions } };
  const referenceEntries: Array<{ scope: string; document: ReferenceDocument }> = [];
  let referenceCount = 0,
    triangles = 0;
  for (const [path, references] of Object.entries(data.references ?? {})) {
    if (!Object.prototype.hasOwnProperty.call(data.files, path) || references.length > 32)
      throw new Error('Invalid packaged reference owner/count / 项目包原件所属文件或数量无效');
    const document = emptyReferenceDocument();
    for (const value of references) {
      const reference = validatePortableReference(value);
      checkContext(expected, owner, signal);
      await verifyReferenceHashes(reference, signal);
      checkContext(expected, owner, signal);
      const input = portableReferenceInput(reference);
      const parsed = await readReferenceAsset(input, signal);
      checkContext(expected, owner, signal);
      const record = createReferenceRecord(createRandomId(), input, parsed);
      record.originParser = reference.parser;
      checkRestoredSources(record, reference);
      const placement = { ...initialReferencePlacement(record), ...reference.placement };
      triangles += record.parsed.triangleCount;
      if (triangles > ASSET_LIMITS.renderedTriangles)
        throw new Error('Project references exceed 500,000 triangles / 项目参考网格总量超出限制');
      document.records[record.id] = record;
      document.items.push(placement);
      validateReferenceManifest(document);
      referenceCount++;
    }
    if (document.items.length)
      referenceEntries.push({
        scope: modelingScopeKey(state, folder + '/' + path, owner)!,
        document,
      });
  }
  checkContext(expected, owner, signal);
  const assets = referenceEntries.length
    ? await saveNewReferenceDocuments(
        referenceEntries,
        () => isProjectPackageContextCurrent(expected, owner),
        signal
      )
    : { rollback: async () => {}, notify: () => {} };
  let staged: Awaited<ReturnType<typeof saveNewModelingDrafts>> | undefined;
  try {
    checkContext(expected, owner, signal);
    staged = await saveNewModelingDrafts(
      Object.entries(data.modeling ?? {}).map(([path, review]) => ({
        key: modelingScopeKey(state, folder + '/' + path, owner)!,
        draft: {
          ...emptyModelingDraft(),
          specification: review.specification,
          report: review.report ? { ...review.report, requiresReview: true } : null,
        },
      })),
      () => isProjectPackageContextCurrent(expected, owner),
      signal
    );
    checkContext(expected, owner, signal);
    store.getState().addFiles(files, fileIds);
  } catch (error) {
    try {
      await staged?.rollback();
    } finally {
      await assets.rollback();
    }
    throw error;
  }
  const target = folder + '/' + data.renderTargetPath;
  setProjectDisplayName(fileIds[target], stem, { source: 'system' });
  const tabId = workspaceStore
    .getState()
    .openSharedDocument({ name: data.renderTargetPath.split('/').pop()!, projectPath: target });
  workspaceStore.getState().setShowWelcome(false);
  activateProjectPreviewTarget(target);
  staged.notify();
  assets.notify();
  requestRender('file_open', { immediate: true, code: files[target] });
  return {
    folder,
    target,
    tabId,
    fileCount: Object.keys(files).length,
    reviewCount: Object.keys(data.modeling ?? {}).length,
    referenceCount,
  };
}
