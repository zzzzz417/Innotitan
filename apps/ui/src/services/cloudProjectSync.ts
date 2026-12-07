/**
 * User-level cloud workspace synchronization.
 *
 * The backend still stores a project row, but the frontend exposes one unified
 * workspace rather than a cloud-project directory. Local edits are uploaded to
 * the canonical row; a forced sync also imports legacy rows and merges every
 * text file into the active project tree.
 */

import { getProjectStore } from '../stores/projectStore';
import { workspaceStore } from '../stores/workspaceStore';
import { DEFAULT_OPENSCAD_CODE, DEFAULT_TAB_NAME } from '../stores/workspaceFactories';
import {
  bindTabToCloudProject,
  getCloudBinding,
  restoreCloudBinding,
  updateCloudBinding,
} from '../stores/cloudWorkspaceStore';
import type {
  CloudProjectBinding,
  CloudProjectContent,
  CloudProjectListItem,
} from '../types/cloudProject';
import { createRandomId } from '../utils/randomId';
import {
  createProjectWithSource,
  getProjectContent,
  listMyProjects,
  updateProjectContent,
} from './cloudProjectService';
import { unpackCloudProjectContent } from './cloudProjectPayload';
import { ProjectConflictError } from './apiClient';

export const UNIFIED_CLOUD_SYNC_KEY = 'innocad-unified-workspace-v1';
const UNIFIED_CLOUD_PROJECT_NAME = 'InnoCAD Workspace';

export interface UnifiedWorkspaceTree {
  files: Record<string, string>;
  fileIds: Record<string, string>;
  renderTarget: string | null;
}

export interface UnifiedWorkspaceSyncResult extends UnifiedWorkspaceTree {
  binding: CloudProjectBinding | null;
  tabId: string | null;
}

export interface AutoSyncProjectInput {
  tabId: string;
  workspaceName: string;
  clientSyncKey: string;
  files: Record<string, string>;
  fileIds?: Record<string, string>;
  renderTarget: string | null;
  deletedPaths?: string[];
}

interface MergeTreesInput {
  localFiles: Record<string, string>;
  localFileIds?: Record<string, string>;
  localRenderTarget: string | null;
  cloudFiles: Record<string, string>;
  cloudFileIds?: Record<string, string>;
  cloudRenderTarget: string | null;
}

interface LocalTreeSnapshot {
  tree: UnifiedWorkspaceTree;
  contentVersion: number;
}

function isNonBlankSource(source: string): boolean {
  return source.trim().length > 0;
}

function firstScadPath(files: Record<string, string>): string | null {
  return Object.keys(files).find((path) => path.toLowerCase().endsWith('.scad')) ?? null;
}

const CLOUD_CONFLICT_SUFFIX_CHAIN = /(?:\.cloud-conflict(?:-\d+)?)+$/i;

function getConflictBasePath(path: string): string | null {
  const slashIndex = path.lastIndexOf('/');
  const directory = slashIndex >= 0 ? path.slice(0, slashIndex + 1) : '';
  const fileName = slashIndex >= 0 ? path.slice(slashIndex + 1) : path;
  const dotIndex = fileName.lastIndexOf('.');
  const stem = dotIndex > 0 ? fileName.slice(0, dotIndex) : fileName;
  const extension = dotIndex > 0 ? fileName.slice(dotIndex) : '';
  const baseStem = stem.replace(CLOUD_CONFLICT_SUFFIX_CHAIN, '');
  if (!baseStem || baseStem === stem) return null;
  return `${directory}${baseStem}${extension}`;
}

function createConflictPath(path: string, occupied: Set<string>): string {
  const basePath = getConflictBasePath(path) ?? path;
  const slashIndex = basePath.lastIndexOf('/');
  const directory = slashIndex >= 0 ? basePath.slice(0, slashIndex + 1) : '';
  const fileName = slashIndex >= 0 ? basePath.slice(slashIndex + 1) : basePath;
  const dotIndex = fileName.lastIndexOf('.');
  const stem = dotIndex > 0 ? fileName.slice(0, dotIndex) : fileName;
  const extension = dotIndex > 0 ? fileName.slice(dotIndex) : '';
  let candidate = `${directory}${stem}.cloud-conflict${extension}`;
  let suffix = 2;
  while (occupied.has(candidate)) {
    candidate = `${directory}${stem}.cloud-conflict-${suffix}${extension}`;
    suffix += 1;
  }
  return candidate;
}

interface ConflictVersion {
  source: string;
  identity: string | null;
  path: string;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function createUniqueFileId(preferredId: string | null, occupiedIds: Set<string>): string {
  if (preferredId && !occupiedIds.has(preferredId)) {
    occupiedIds.add(preferredId);
    return preferredId;
  }

  let id = createRandomId();
  while (occupiedIds.has(id)) id = createRandomId();
  occupiedIds.add(id);
  return id;
}

function normalizeConflictCopyPaths(tree: UnifiedWorkspaceTree): UnifiedWorkspaceTree {
  const files: Record<string, string> = {};
  const fileIds: Record<string, string> = {};
  const occupiedPaths = new Set<string>();
  const occupiedIds = new Set<string>();
  const normalizedPathByOriginal = new Map<string, string>();
  const versionsByBasePath = new Map<string, ConflictVersion[]>();
  const conflictEntries: Array<[string, string]> = [];

  for (const [path, source] of Object.entries(tree.files)) {
    const basePath = getConflictBasePath(path);
    if (basePath) {
      conflictEntries.push([path, source]);
      continue;
    }

    const identity = tree.fileIds[path]?.trim() || null;
    files[path] = source;
    fileIds[path] = createUniqueFileId(identity, occupiedIds);
    occupiedPaths.add(path);
    normalizedPathByOriginal.set(path, path);
    versionsByBasePath.set(path, [{ source, identity, path }]);
  }

  conflictEntries.sort(([leftPath, leftSource], [rightPath, rightSource]) => {
    const leftBase = getConflictBasePath(leftPath) ?? leftPath;
    const rightBase = getConflictBasePath(rightPath) ?? rightPath;
    return (
      compareText(leftBase, rightBase) ||
      compareText(tree.fileIds[leftPath]?.trim() ?? '', tree.fileIds[rightPath]?.trim() ?? '') ||
      compareText(leftSource, rightSource) ||
      compareText(leftPath, rightPath)
    );
  });

  for (const [path, source] of conflictEntries) {
    const basePath = getConflictBasePath(path);
    if (!basePath) continue;
    const identity = tree.fileIds[path]?.trim() || null;
    const versions = versionsByBasePath.get(basePath) ?? [];
    const duplicate = versions.find(
      (version) => version.source === source && version.identity === identity
    );
    if (duplicate) {
      normalizedPathByOriginal.set(path, duplicate.path);
      continue;
    }

    const normalizedPath = createConflictPath(basePath, occupiedPaths);
    files[normalizedPath] = source;
    fileIds[normalizedPath] = createUniqueFileId(identity, occupiedIds);
    occupiedPaths.add(normalizedPath);
    normalizedPathByOriginal.set(path, normalizedPath);
    versions.push({ source, identity, path: normalizedPath });
    versionsByBasePath.set(basePath, versions);
  }

  const normalizedRenderTarget = tree.renderTarget
    ? (normalizedPathByOriginal.get(tree.renderTarget) ?? null)
    : null;
  const renderTarget =
    normalizedRenderTarget && files[normalizedRenderTarget] !== undefined
      ? normalizedRenderTarget
      : firstScadPath(files);

  return { files, fileIds, renderTarget };
}

/**
 * Merge cloud and local trees without dropping different same-path content.
 * Local content keeps the original path; the cloud version receives a stable,
 * visible conflict-copy path. Blank sources are intentionally omitted.
 */
export function mergeUnifiedWorkspaceTrees(input: MergeTreesInput): UnifiedWorkspaceTree {
  const files: Record<string, string> = {};
  const fileIds: Record<string, string> = {};

  for (const [path, source] of Object.entries(input.cloudFiles)) {
    if (!isNonBlankSource(source)) continue;
    files[path] = source;
    fileIds[path] = input.cloudFileIds?.[path]?.trim() || createRandomId();
  }

  const occupied = new Set(Object.keys(files));
  for (const [path, source] of Object.entries(input.localFiles)) {
    if (!isNonBlankSource(source)) continue;
    const cloudSource = files[path];
    if (cloudSource !== undefined && cloudSource !== source) {
      const conflictPath = createConflictPath(path, occupied);
      files[conflictPath] = cloudSource;
      fileIds[conflictPath] = fileIds[path] || createRandomId();
      occupied.add(conflictPath);
    }
    files[path] = source;
    fileIds[path] = input.localFileIds?.[path]?.trim() || fileIds[path] || createRandomId();
    occupied.add(path);
  }

  const renderTarget =
    (input.localRenderTarget && files[input.localRenderTarget] !== undefined
      ? input.localRenderTarget
      : null) ??
    (input.cloudRenderTarget && files[input.cloudRenderTarget] !== undefined
      ? input.cloudRenderTarget
      : null) ??
    firstScadPath(files);

  return normalizeConflictCopyPaths({ files, fileIds, renderTarget });
}

function snapshotCurrentLocalTree(fallback: UnifiedWorkspaceTree): LocalTreeSnapshot {
  const project = getProjectStore().getState();
  const liveFiles = Object.fromEntries(
    Object.entries(project.files).map(([path, file]) => [path, file.content])
  );
  const liveFileIds = Object.fromEntries(
    Object.entries(project.files).map(([path, file]) => [path, file.id])
  );
  const isWelcomePlaceholder =
    workspaceStore.getState().showWelcome &&
    Object.keys(liveFiles).length === 1 &&
    liveFiles[DEFAULT_TAB_NAME] === DEFAULT_OPENSCAD_CODE;
  const useLiveTree =
    !isWelcomePlaceholder &&
    (!workspaceStore.getState().showWelcome || Object.keys(liveFiles).length > 0);

  return {
    tree: mergeUnifiedWorkspaceTrees({
      localFiles: useLiveTree ? liveFiles : fallback.files,
      localFileIds: useLiveTree ? liveFileIds : fallback.fileIds,
      localRenderTarget: useLiveTree ? project.renderTargetPath : fallback.renderTarget,
      cloudFiles: {},
      cloudRenderTarget: null,
    }),
    contentVersion: project.contentVersion,
  };
}

function omitDeletedPaths(
  tree: UnifiedWorkspaceTree,
  deletedPaths: readonly string[] | undefined
): UnifiedWorkspaceTree {
  if (!deletedPaths?.length) return tree;
  const deleted = new Set(deletedPaths);
  const files = Object.fromEntries(
    Object.entries(tree.files).filter(([path]) => !deleted.has(path))
  );
  const fileIds = Object.fromEntries(
    Object.entries(tree.fileIds).filter(([path]) => !deleted.has(path))
  );
  const renderTarget =
    tree.renderTarget && files[tree.renderTarget] !== undefined
      ? tree.renderTarget
      : firstScadPath(files);
  return { files, fileIds, renderTarget };
}

function normalizeLegacyStem(project: CloudProjectContent): string {
  const withoutExtension = project.projectName.trim().replace(/\.(?:scad|h)$/i, '');
  const safe = [...withoutExtension]
    .map((character) =>
      character === '/' || character === '\\' || character.charCodeAt(0) < 32 ? '_' : character
    )
    .join('')
    .replace(/^\.+$/, '')
    .trim()
    .slice(0, 120);
  return `${safe || 'cloud-file'}-${project.id}`;
}

/**
 * Legacy project rows are namespaced deterministically so multiple historical
 * `main.scad` files can coexist in the unified left file tree.
 */
export function namespaceLegacyCloudProject(content: CloudProjectContent): UnifiedWorkspaceTree {
  const unpacked = unpackCloudProjectContent(content);
  const entries = Object.entries(unpacked.files).filter(([, source]) => isNonBlankSource(source));
  const stem = normalizeLegacyStem(content);
  const files: Record<string, string> = {};
  const fileIds: Record<string, string> = {};
  let renderTarget: string | null = null;

  for (const [path, source] of entries) {
    const namespacedPath =
      entries.length === 1
        ? `${stem}${path.toLowerCase().endsWith('.h') ? '.h' : '.scad'}`
        : `${stem}/${path}`;
    files[namespacedPath] = source;
    fileIds[namespacedPath] = unpacked.fileIds?.[path]?.trim() || createRandomId();
    if (path === unpacked.renderTarget) {
      renderTarget = namespacedPath;
    }
  }

  return {
    files,
    fileIds,
    renderTarget: renderTarget ?? firstScadPath(files),
  };
}

function treeFromContent(content: CloudProjectContent): UnifiedWorkspaceTree {
  const unpacked = unpackCloudProjectContent(content);
  return mergeUnifiedWorkspaceTrees({
    localFiles: unpacked.files,
    localFileIds: unpacked.fileIds,
    localRenderTarget: unpacked.renderTarget,
    cloudFiles: {},
    cloudRenderTarget: null,
  });
}

function bindingFromContent(content: CloudProjectContent): CloudProjectBinding {
  return {
    projectId: content.id,
    clientSyncKey: UNIFIED_CLOUD_SYNC_KEY,
    projectName: content.projectName,
    description: content.description,
    version: content.version,
    contentHash: content.contentHash,
    syncedAt: Date.now(),
  };
}

function bindingFromCreated(
  created: Awaited<ReturnType<typeof createProjectWithSource>>
): CloudProjectBinding {
  return {
    projectId: created.id,
    clientSyncKey: UNIFIED_CLOUD_SYNC_KEY,
    projectName: created.projectName,
    description: created.description,
    version: created.version,
    contentHash: created.contentHash,
    syncedAt: Date.now(),
  };
}

function applyUnifiedTreeToEditor(
  tree: UnifiedWorkspaceTree,
  binding: CloudProjectBinding,
  localSnapshot: LocalTreeSnapshot
): { tree: UnifiedWorkspaceTree; tabId: string | null } {
  let appliedTree = tree;
  if (getProjectStore().getState().contentVersion !== localSnapshot.contentVersion) {
    const latestLocal = snapshotCurrentLocalTree(tree).tree;
    const deletedSinceSnapshot = new Set(
      Object.keys(localSnapshot.tree.files).filter((path) => latestLocal.files[path] === undefined)
    );
    const persistedFiles = Object.fromEntries(
      Object.entries(tree.files).filter(([path]) => !deletedSinceSnapshot.has(path))
    );
    const persistedFileIds = Object.fromEntries(
      Object.entries(tree.fileIds).filter(([path]) => !deletedSinceSnapshot.has(path))
    );
    appliedTree = mergeUnifiedWorkspaceTrees({
      localFiles: latestLocal.files,
      localFileIds: latestLocal.fileIds,
      localRenderTarget: latestLocal.renderTarget,
      cloudFiles: persistedFiles,
      cloudFileIds: persistedFileIds,
      cloudRenderTarget: tree.renderTarget,
    });
  }
  if (!appliedTree.renderTarget || Object.keys(appliedTree.files).length === 0) {
    return { tree: appliedTree, tabId: null };
  }

  getProjectStore()
    .getState()
    .openProject(null, appliedTree.files, appliedTree.renderTarget, appliedTree.fileIds);

  const workspace = workspaceStore.getState();
  const activeTab = workspace.tabs.find((tab) => tab.id === workspace.activeTabId);
  const tabId = activeTab
    ? activeTab.id
    : workspace.replaceWelcomeTab({
        filePath: null,
        name: appliedTree.renderTarget,
        projectPath: appliedTree.renderTarget,
      });
  if (activeTab) {
    workspace.hydrateWorkspace({
      tabs: [
        {
          ...activeTab,
          filePath: null,
          name: appliedTree.renderTarget,
          projectPath: appliedTree.renderTarget,
        },
      ],
      activeTabId: activeTab.id,
      showWelcome: false,
    });
  } else {
    workspaceStore.getState().hideWelcomeScreen();
  }
  bindTabToCloudProject(tabId, binding);

  for (const [path, source] of Object.entries(appliedTree.files)) {
    getProjectStore().getState().markFileSaved(path, source);
  }
  return { tree: appliedTree, tabId };
}

async function updateCanonicalProject(
  project: CloudProjectContent,
  tree: UnifiedWorkspaceTree
): Promise<{ binding: CloudProjectBinding; tree: UnifiedWorkspaceTree }> {
  if (!tree.renderTarget) {
    return { binding: bindingFromContent(project), tree };
  }

  try {
    const updated = await updateProjectContent(project.id, {
      baseVersion: project.version,
      renderTarget: tree.renderTarget,
      files: tree.files,
      fileIds: tree.fileIds,
    });
    return { binding: bindingFromContent(updated), tree };
  } catch (error) {
    if (!(error instanceof ProjectConflictError)) throw error;

    const latest = await getProjectContent(project.id);
    const latestTree = treeFromContent(latest);
    const retryTree = mergeUnifiedWorkspaceTrees({
      localFiles: tree.files,
      localFileIds: tree.fileIds,
      localRenderTarget: tree.renderTarget,
      cloudFiles: latestTree.files,
      cloudFileIds: latestTree.fileIds,
      cloudRenderTarget: latestTree.renderTarget,
    });
    if (!retryTree.renderTarget) {
      return { binding: bindingFromContent(latest), tree: retryTree };
    }
    const updated = await updateProjectContent(project.id, {
      baseVersion: latest.version,
      renderTarget: retryTree.renderTarget,
      files: retryTree.files,
      fileIds: retryTree.fileIds,
    });
    return { binding: bindingFromContent(updated), tree: retryTree };
  }
}

async function createCanonicalProject(
  tree: UnifiedWorkspaceTree
): Promise<CloudProjectBinding | null> {
  if (!tree.renderTarget || Object.keys(tree.files).length === 0) return null;
  const created = await createProjectWithSource({
    projectName: UNIFIED_CLOUD_PROJECT_NAME,
    clientSyncKey: UNIFIED_CLOUD_SYNC_KEY,
    renderTarget: tree.renderTarget,
    files: tree.files,
    fileIds: tree.fileIds,
  });
  return bindingFromCreated(created);
}

async function fetchProjectContents(
  projects: CloudProjectListItem[]
): Promise<CloudProjectContent[]> {
  return Promise.all(projects.map((project) => getProjectContent(project.id)));
}

function mergeRemoteProjects(
  canonical: CloudProjectContent | null,
  legacyProjects: CloudProjectContent[]
): UnifiedWorkspaceTree {
  let merged: UnifiedWorkspaceTree = canonical
    ? treeFromContent(canonical)
    : { files: {}, fileIds: {}, renderTarget: null };

  for (const legacyProject of legacyProjects) {
    const legacy = namespaceLegacyCloudProject(legacyProject);
    merged = mergeUnifiedWorkspaceTrees({
      localFiles: merged.files,
      localFileIds: merged.fileIds,
      localRenderTarget: merged.renderTarget,
      cloudFiles: legacy.files,
      cloudFileIds: legacy.fileIds,
      cloudRenderTarget: legacy.renderTarget,
    });
  }
  return merged;
}

/**
 * Force a user-visible pull/merge. The canonical cloud text tree (or every
 * legacy row during first-time migration) is merged with the local tree,
 * persisted, and loaded so the left file panel reflects the full result.
 */
export async function forceMergeUnifiedCloudWorkspace(
  input: AutoSyncProjectInput
): Promise<UnifiedWorkspaceSyncResult> {
  const projects = await listMyProjects();
  const canonicalItem =
    projects.find((project) => project.clientSyncKey === UNIFIED_CLOUD_SYNC_KEY) ?? null;
  const contents = await fetchProjectContents(canonicalItem ? [canonicalItem] : projects);
  const canonical = canonicalItem
    ? (contents.find((content) => content.id === canonicalItem.id) ?? null)
    : null;
  const legacyProjects = canonical ? [] : contents;
  const remoteTree = omitDeletedPaths(
    mergeRemoteProjects(canonical, legacyProjects),
    input.deletedPaths
  );
  const inputTree = mergeUnifiedWorkspaceTrees({
    localFiles: input.files,
    localFileIds: input.fileIds,
    localRenderTarget: input.renderTarget,
    cloudFiles: {},
    cloudRenderTarget: null,
  });
  const localSnapshot = snapshotCurrentLocalTree(inputTree);
  const mergedTree = mergeUnifiedWorkspaceTrees({
    localFiles: localSnapshot.tree.files,
    localFileIds: localSnapshot.tree.fileIds,
    localRenderTarget: localSnapshot.tree.renderTarget,
    cloudFiles: remoteTree.files,
    cloudFileIds: remoteTree.fileIds,
    cloudRenderTarget: remoteTree.renderTarget,
  });

  if (!mergedTree.renderTarget || Object.keys(mergedTree.files).length === 0) {
    return { ...mergedTree, binding: null, tabId: null };
  }

  const persisted = canonical
    ? await updateCanonicalProject(canonical, mergedTree)
    : {
        binding: await createCanonicalProject(mergedTree),
        tree: mergedTree,
      };
  if (!persisted.binding) {
    return { ...persisted.tree, binding: null, tabId: null };
  }

  const applied = applyUnifiedTreeToEditor(persisted.tree, persisted.binding, localSnapshot);
  return { ...applied.tree, binding: persisted.binding, tabId: applied.tabId };
}

/**
 * Debounced local-to-cloud upload. Normal saves avoid reloading the file tree.
 * If the canonical version changed elsewhere, the service automatically pulls,
 * preserves both versions, retries the write, and exposes the merged tree.
 */
export async function autoSyncProjectToCloud(
  input: AutoSyncProjectInput
): Promise<UnifiedWorkspaceSyncResult> {
  const localTree = mergeUnifiedWorkspaceTrees({
    localFiles: input.files,
    localFileIds: input.fileIds,
    localRenderTarget: input.renderTarget,
    cloudFiles: {},
    cloudRenderTarget: null,
  });
  if (!localTree.renderTarget || Object.keys(localTree.files).length === 0) {
    return { ...localTree, binding: null, tabId: null };
  }

  const existingBinding = getCloudBinding(input.tabId);
  const unifiedBinding =
    existingBinding?.clientSyncKey === UNIFIED_CLOUD_SYNC_KEY
      ? existingBinding
      : restoreCloudBinding(input.tabId, UNIFIED_CLOUD_SYNC_KEY);

  if (unifiedBinding) {
    try {
      const updated = await updateProjectContent(unifiedBinding.projectId, {
        baseVersion: unifiedBinding.version,
        renderTarget: localTree.renderTarget,
        files: localTree.files,
        fileIds: localTree.fileIds,
      });
      const binding = bindingFromContent(updated);
      updateCloudBinding(input.tabId, binding);
      for (const [path, source] of Object.entries(localTree.files)) {
        getProjectStore().getState().markFileSaved(path, source);
      }
      return { ...localTree, binding, tabId: input.tabId };
    } catch (error) {
      if (!(error instanceof ProjectConflictError)) throw error;
      const latest = await getProjectContent(unifiedBinding.projectId);
      const remoteTree = omitDeletedPaths(treeFromContent(latest), input.deletedPaths);
      const localSnapshot = snapshotCurrentLocalTree(localTree);
      const mergedTree = mergeUnifiedWorkspaceTrees({
        localFiles: localSnapshot.tree.files,
        localFileIds: localSnapshot.tree.fileIds,
        localRenderTarget: localSnapshot.tree.renderTarget,
        cloudFiles: remoteTree.files,
        cloudFileIds: remoteTree.fileIds,
        cloudRenderTarget: remoteTree.renderTarget,
      });
      const persisted = await updateCanonicalProject(latest, mergedTree);
      const applied = applyUnifiedTreeToEditor(persisted.tree, persisted.binding, localSnapshot);
      return { ...applied.tree, binding: persisted.binding, tabId: applied.tabId };
    }
  }

  const projects = await listMyProjects();
  const canonicalItem = projects.find(
    (project) => project.clientSyncKey === UNIFIED_CLOUD_SYNC_KEY
  );
  if (canonicalItem) {
    const canonical = await getProjectContent(canonicalItem.id);
    const remoteTree = omitDeletedPaths(treeFromContent(canonical), input.deletedPaths);
    const localSnapshot = snapshotCurrentLocalTree(localTree);
    const mergedTree = mergeUnifiedWorkspaceTrees({
      localFiles: localSnapshot.tree.files,
      localFileIds: localSnapshot.tree.fileIds,
      localRenderTarget: localSnapshot.tree.renderTarget,
      cloudFiles: remoteTree.files,
      cloudFileIds: remoteTree.fileIds,
      cloudRenderTarget: remoteTree.renderTarget,
    });
    const persisted = await updateCanonicalProject(canonical, mergedTree);
    const applied = applyUnifiedTreeToEditor(persisted.tree, persisted.binding, localSnapshot);
    return { ...applied.tree, binding: persisted.binding, tabId: applied.tabId };
  }

  const legacyContents = await fetchProjectContents(projects);
  const remoteTree = mergeRemoteProjects(null, legacyContents);
  const localSnapshot = snapshotCurrentLocalTree(localTree);
  const mergedTree = mergeUnifiedWorkspaceTrees({
    localFiles: localSnapshot.tree.files,
    localFileIds: localSnapshot.tree.fileIds,
    localRenderTarget: localSnapshot.tree.renderTarget,
    cloudFiles: remoteTree.files,
    cloudFileIds: remoteTree.fileIds,
    cloudRenderTarget: remoteTree.renderTarget,
  });
  const binding = await createCanonicalProject(mergedTree);
  if (!binding) return { ...localTree, binding: null, tabId: null };
  if (legacyContents.length === 0) {
    bindTabToCloudProject(input.tabId, binding);
    for (const [path, source] of Object.entries(mergedTree.files)) {
      getProjectStore().getState().markFileSaved(path, source);
    }
    return { ...mergedTree, binding, tabId: input.tabId };
  }
  const applied = applyUnifiedTreeToEditor(mergedTree, binding, localSnapshot);
  return { ...applied.tree, binding, tabId: applied.tabId };
}
