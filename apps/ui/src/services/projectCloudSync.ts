import {
  getProjectClientSyncKey,
  PROJECT_SYNC_KEY_PREFIX,
} from '../../../../packages/shared/src/projectSyncIdentity';
import { isGeneratedProjectLibrary } from './projectEntries';
import {
  isProjectDeleted,
  markProjectDeleted,
  withProjectCloudLock,
  withoutDeletedProjects,
} from './projectLifecycle';
import { getProjectStore } from '../stores/projectStore';
import { getAuthSession } from '../stores/authStore';
import {
  getProjectDisplayName,
  getProjectNameSource,
  getStoredProjectName,
  setProjectDisplayName,
} from '../stores/projectMetadataStore';
import { workspaceStore } from '../stores/workspaceStore';
import {
  DEFAULT_OPENSCAD_CODE,
  isUntouchedOpenScadStarterSource,
} from '../stores/workspaceFactories';
import {
  bindProjectToCloud,
  getProjectCloudBinding,
  restoreProjectCloudBinding,
  unbindProjectFromCloud,
} from '../stores/cloudWorkspaceStore';
import {
  deferProjectCloudSyncUntilAiModeling,
  isProjectCloudSyncDeferred,
  forgetProjectCloudSyncPause,
  isProjectCloudSyncPaused,
} from '../stores/projectCloudSyncEligibilityStore';
import type {
  CloudProjectBinding,
  CloudProjectContent,
  CloudProjectDeletion,
  CloudProjectListItem,
  CreateProjectWithSourceResponse,
} from '../types/cloudProject';
import { parseImports, parseIncludes } from '../utils/includeParser';
import { getUniqueNewScadEntryPath } from '../utils/newScadEntryPath';
import { normalizePath } from '../utils/resolveWorkingDirDeps';
import { createRandomId } from '../utils/randomId';
import {
  ApiError,
  NotAuthenticatedError,
  ProjectConflictError,
  assertApiRequestOwner,
} from './apiClient';
import { isProjectScopedCloudError, isRetryableCloudError } from './cloudSyncRetryPolicy';
import { UNIFIED_CLOUD_SYNC_KEY } from './cloudProjectSync';
import { computeAutoSaveContentHash, removeProjectFromLocalAutoSave } from './localAutoSave';
import { unpackCloudProjectContent } from './cloudProjectPayload';
import { closeProjectTabsBeforeRemoval } from './projectPreviewActivation';
import {
  createProjectWithSource,
  deleteCloudProject,
  getProjectContent,
  getProjectDeletionStatus,
  listMyProjects,
  updateProjectContent,
  updateProjectMetadata,
} from './cloudProjectService';

export const PROJECT_WORKSPACE_SYNC_KEY = 'innocad-project-workspace-v1';
export {
  getProjectClientSyncKey,
  PROJECT_SYNC_KEY_PREFIX,
} from '../../../../packages/shared/src/projectSyncIdentity';
const LEGACY_MIGRATION_MARKER = '[innocad:per-project-migrated-v1]';
const PROJECT_CONTENT_PULL_CONCURRENCY = 4;
type OwnerRequest = {
  <T>(operation: () => Promise<T>): Promise<T>;
  assertOwner: () => void;
};

export interface ProjectWorkspaceTree {
  files: Record<string, string>;
  fileIds: Record<string, string>;
  renderTarget: string | null;
}

export interface ProjectWorkspaceSyncInput extends ProjectWorkspaceTree {
  previousFiles?: Record<string, string>;
  previousFileIds?: Record<string, string>;
  forceCloudMerge?: boolean;
  deferredProjectFileIds?: readonly string[];
  createVersionProjectFileIds?: readonly string[];
  onRemoteProjectDeleted?: (project: {
    fileId: string;
    filePath: string;
    userId: string | null;
  }) => void;
  /** Aborted when the caller abandons the round; checked wherever the owner is. */
  signal?: AbortSignal;
}

/** One project the backend rejected during a round; other projects still synchronized. */
export interface CloudSyncProjectFailure {
  /** Local project identity; null for a remote-only project that failed to download. */
  fileId: string | null;
  projectId: number | null;
  projectName: string;
  operation: 'upload' | 'pull';
  /** Backend business code (e.g. 41301 quota, 40910 modeling snapshot); null for client errors. */
  code: number | null;
  httpStatus: number | null;
  message: string;
  /** Whether an unchanged retry can succeed (conflict, lock wait) or user action is needed. */
  retryable: boolean;
}

/** A local project whose cloud row is missing without deletion evidence. */
export interface CloudSyncUnavailableProject {
  fileId: string;
  projectName: string;
}

export interface ProjectWorkspaceSyncResult extends ProjectWorkspaceTree {
  syncedProjectCount: number;
  /** Cloud state is unavailable/ambiguous; no deletion or re-creation is permitted. */
  unavailableProjects?: string[];
  /** The same projects with their local identity, so the user can act on each one. */
  unavailableProjectDetails?: CloudSyncUnavailableProject[];
  failedProjects?: CloudSyncProjectFailure[];
  /** Deletion lookup failed, so remote deletions were not applied this round. */
  deletionStatusUnavailable?: boolean;
}

interface ProjectDescriptor {
  path: string;
  fileId: string;
  source: string;
  projectName: string;
  clientSyncKey: string;
  tree: ProjectWorkspaceTree;
  localContentHash: string;
}

function projectFailure(
  error: unknown,
  target: Pick<CloudSyncProjectFailure, 'fileId' | 'projectId' | 'projectName' | 'operation'>
): CloudSyncProjectFailure {
  const conflict = error instanceof ProjectConflictError;
  return {
    ...target,
    code: error instanceof ApiError ? error.code : conflict ? 40901 : null,
    httpStatus: error instanceof ApiError ? error.httpStatus : conflict ? 409 : null,
    message: error instanceof Error ? error.message : String(error),
    retryable: isRetryableCloudError(error),
  };
}

async function pullProjectContents(
  projects: readonly CloudProjectListItem[],
  request: OwnerRequest,
  onProjectFailure: (project: CloudProjectListItem, error: unknown) => void
): Promise<CloudProjectContent[]> {
  const contents = new Array<CloudProjectContent>(projects.length);
  let nextIndex = 0;
  const workerCount = Math.min(PROJECT_CONTENT_PULL_CONCURRENCY, projects.length);

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < projects.length) {
        const index = nextIndex;
        nextIndex += 1;
        const project = projects[index];
        if (!project) return;
        try {
          contents[index] = await request(() => getProjectContent(project.id));
        } catch (error) {
          request.assertOwner();
          if (isMissingCloudProject(error)) continue;
          if (!isProjectScopedCloudError(error)) throw error;
          onProjectFailure(project, error);
        }
        request.assertOwner();
      }
    })
  );
  request.assertOwner();

  return contents;
}

function isScadPath(path: string): boolean {
  return path.toLowerCase().endsWith('.scad');
}

function isNonBlank(source: string): boolean {
  return source.trim().length > 0;
}

function isUntouchedWelcomePlaceholder(files: Record<string, string>): boolean {
  const sources = Object.values(files);
  return (
    workspaceStore.getState().showWelcome &&
    sources.length === 1 &&
    sources[0] === DEFAULT_OPENSCAD_CODE
  );
}

function isMissingCloudProject(error: unknown): error is ApiError {
  return error instanceof ApiError && (error.httpStatus === 404 || error.code === 404);
}

export function isPerProjectSyncKey(value: string | null | undefined): boolean {
  return Boolean(value?.startsWith(PROJECT_SYNC_KEY_PREFIX));
}

export function getCloudProjectName(path: string): string {
  const leaf = path.split('/').pop() ?? path;
  return leaf.replace(/\.scad$/i, '') || 'New Project';
}

function referencedProjectPath(currentPath: string, reference: string): string {
  const slashIndex = currentPath.lastIndexOf('/');
  const directory = slashIndex >= 0 ? currentPath.slice(0, slashIndex) : '';
  return normalizePath(directory ? `${directory}/${reference}` : reference);
}

function collectProjectTree(
  projectPath: string,
  files: Record<string, string>,
  fileIds: Record<string, string>
): ProjectWorkspaceTree {
  const projectFiles: Record<string, string> = {};
  const projectFileIds: Record<string, string> = {};
  const visited = new Set<string>();

  const visit = (path: string) => {
    if (visited.has(path) || files[path] === undefined) return;
    visited.add(path);
    projectFiles[path] = files[path];
    projectFileIds[path] = fileIds[path]?.trim() || createRandomId();

    const references = [
      ...parseIncludes(files[path]).map((directive) => directive.path),
      ...parseImports(files[path]).map((directive) => directive.path),
    ];
    for (const reference of references) {
      visit(referencedProjectPath(path, reference));
    }
  };

  visit(projectPath);
  return {
    files: projectFiles,
    fileIds: projectFileIds,
    renderTarget: projectPath,
  };
}

function listLocalProjects(
  files: Record<string, string>,
  fileIds: Record<string, string>
): ProjectDescriptor[] {
  return Object.keys(files)
    .filter((path) => isScadPath(path) && !isGeneratedProjectLibrary(path, files[path]))
    .map((path) => {
      const fileId = fileIds[path]?.trim() || createRandomId();
      const tree = collectProjectTree(path, files, { ...fileIds, [path]: fileId });
      return {
        path,
        fileId,
        source: files[path],
        projectName: getProjectDisplayName(fileId, path),
        clientSyncKey: getProjectClientSyncKey(fileId),
        tree,
        localContentHash: computeAutoSaveContentHash(tree.files, tree.renderTarget),
      };
    });
}

function bindingFromCloudProject(
  project: CloudProjectListItem | CloudProjectContent | CreateProjectWithSourceResponse,
  localContentHash?: string
): CloudProjectBinding {
  return {
    projectId: project.id,
    clientSyncKey: project.clientSyncKey,
    projectName: project.projectName,
    description: project.description,
    version: project.version,
    contentHash: project.contentHash,
    localContentHash,
    updatedAt: project.updatedAt,
    createdAt: 'createdAt' in project ? project.createdAt : undefined,
    syncedAt: Date.now(),
  };
}

function bindDescriptor(
  descriptor: ProjectDescriptor,
  project: CloudProjectListItem | CloudProjectContent | CreateProjectWithSourceResponse,
  localContentHash = descriptor.localContentHash
): CloudProjectBinding {
  setProjectDisplayName(descriptor.fileId, descriptor.projectName, {
    source: getProjectNameSource(descriptor.fileId),
  });
  const binding = bindingFromCloudProject(project, localContentHash);
  bindProjectToCloud(descriptor.fileId, binding);
  return binding;
}

async function createProject(
  descriptor: ProjectDescriptor,
  request: OwnerRequest
): Promise<CloudProjectBinding> {
  const created = await request(() =>
    createProjectWithSource({
      projectName: descriptor.projectName,
      clientSyncKey: descriptor.clientSyncKey,
      renderTarget: descriptor.tree.renderTarget ?? descriptor.path,
      files: descriptor.tree.files,
      fileIds: descriptor.tree.fileIds,
    })
  );
  request.assertOwner();
  const content = await request(() => getProjectContent(created.id));
  request.assertOwner();
  const target = remoteProjectTarget(content);
  const uploadedContentMatches =
    target?.fileId === descriptor.fileId &&
    computeAutoSaveContentHash(target.tree.files, target.tree.renderTarget) ===
      descriptor.localContentHash;
  if (uploadedContentMatches && content.projectName === descriptor.projectName) {
    return bindDescriptor(descriptor, content);
  }
  return updateProject(descriptor, bindingFromCloudProject(content), request);
}

async function updateProject(
  descriptor: ProjectDescriptor,
  binding: CloudProjectBinding,
  request: OwnerRequest,
  historyMode: 'append' | 'replace' = 'replace'
): Promise<CloudProjectBinding> {
  try {
    let updated: CloudProjectContent;
    try {
      updated = await request(() =>
        updateProjectContent(binding.projectId, {
          baseVersion: binding.version,
          historyMode,
          renderTarget: descriptor.tree.renderTarget ?? descriptor.path,
          files: descriptor.tree.files,
          fileIds: descriptor.tree.fileIds,
        })
      );
      request.assertOwner();
    } catch (error) {
      request.assertOwner();
      if (!(error instanceof ProjectConflictError)) throw error;
      const latest = await request(() => getProjectContent(binding.projectId));
      request.assertOwner();
      updated = await request(() =>
        updateProjectContent(binding.projectId, {
          baseVersion: latest.version,
          historyMode: 'append',
          renderTarget: descriptor.tree.renderTarget ?? descriptor.path,
          files: descriptor.tree.files,
          fileIds: descriptor.tree.fileIds,
        })
      );
      request.assertOwner();
    }

    if (updated.projectName !== descriptor.projectName) {
      await request(() =>
        updateProjectMetadata(updated.id, { projectName: descriptor.projectName })
      );
      request.assertOwner();
      updated = { ...updated, projectName: descriptor.projectName };
    }
    return bindDescriptor(descriptor, updated);
  } catch (error) {
    request.assertOwner();
    if (!isMissingCloudProject(error)) throw error;
    // A missing row alone is not deletion evidence. The caller rechecks tombstones.
    throw new ApiError(40902, '云端项目暂不可用，需要核对删除状态。', 409);
  }
}

async function migrateUnifiedWorkspace(
  projects: CloudProjectListItem[],
  request: OwnerRequest
): Promise<boolean> {
  const legacy = projects.find((project) => project.clientSyncKey === UNIFIED_CLOUD_SYNC_KEY);
  if (!legacy || legacy.description.includes(LEGACY_MIGRATION_MARKER)) return false;

  const content = await request(() => getProjectContent(legacy.id));
  request.assertOwner();
  const unpacked = unpackCloudProjectContent(content);
  const fileIds = Object.fromEntries(
    Object.keys(unpacked.files).map((path) => [
      path,
      unpacked.fileIds?.[path]?.trim() || createRandomId(),
    ])
  );
  const existingKeys = new Set(projects.map((project) => project.clientSyncKey).filter(Boolean));
  const candidates = listLocalProjects(unpacked.files, fileIds).filter(
    (descriptor) => isNonBlank(descriptor.source) && !existingKeys.has(descriptor.clientSyncKey)
  );
  const deletedKeys = new Set(
    (
      await request(() =>
        getProjectDeletionStatus(
          candidates.map((entry) => ({
            clientSyncKey: entry.clientSyncKey,
          }))
        )
      )
    ).map((entry) => entry.clientSyncKey)
  );

  await Promise.all(
    candidates
      .filter((descriptor) => !deletedKeys.has(descriptor.clientSyncKey))
      .map((descriptor) =>
        request(() =>
          createProjectWithSource({
            projectName: descriptor.projectName,
            clientSyncKey: descriptor.clientSyncKey,
            renderTarget: descriptor.tree.renderTarget ?? descriptor.path,
            files: descriptor.tree.files,
            fileIds: descriptor.tree.fileIds,
          })
        )
      )
  );
  request.assertOwner();
  await request(() =>
    updateProjectMetadata(legacy.id, {
      description: `${legacy.description}\n${LEGACY_MIGRATION_MARKER}`.trim(),
    })
  );
  request.assertOwner();
  return true;
}

function remoteProjectTarget(
  project: CloudProjectContent
): { path: string; fileId: string; source: string; tree: ProjectWorkspaceTree } | null {
  const unpacked = unpackCloudProjectContent(project);
  const path =
    (unpacked.renderTarget && unpacked.files[unpacked.renderTarget] !== undefined
      ? unpacked.renderTarget
      : Object.keys(unpacked.files).find(isScadPath)) ?? null;
  if (!path) return null;
  const fileId = unpacked.fileIds?.[path]?.trim() || createRandomId();
  const fileIds = Object.fromEntries(
    Object.keys(unpacked.files).map((candidate) => [
      candidate,
      unpacked.fileIds?.[candidate]?.trim() || createRandomId(),
    ])
  );
  return {
    path,
    fileId,
    source: unpacked.files[path],
    tree: {
      files: unpacked.files,
      fileIds,
      renderTarget: path,
    },
  };
}

function importRemoteProjectTree(
  remote: ReturnType<typeof remoteProjectTarget> & {},
  files: Record<string, string>,
  fileIds: Record<string, string>
): string {
  const remotePaths = Object.keys(remote.tree.files);
  const hasPathCollision = remotePaths.some(
    (path) => files[path] !== undefined && fileIds[path] !== remote.tree.fileIds[path]
  );
  let importPrefix = '';
  if (hasPathCollision) {
    const safeProjectId =
      remote.fileId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 72) || 'remote-project';
    let suffix = 1;
    do {
      importPrefix = `cloud-projects/${safeProjectId}${suffix === 1 ? '' : `-${suffix}`}`;
      suffix += 1;
    } while (
      remotePaths.some((path) => {
        const importedPath = `${importPrefix}/${path.replace(/^\/+/, '')}`;
        return (
          files[importedPath] !== undefined && fileIds[importedPath] !== remote.tree.fileIds[path]
        );
      })
    );
  }

  const importedPathFor = (path: string) =>
    importPrefix ? `${importPrefix}/${path.replace(/^\/+/, '')}` : path;
  const importedTargetPath = importedPathFor(remote.path);
  for (const [path, source] of Object.entries(remote.tree.files)) {
    const remoteFileId = remote.tree.fileIds[path];
    const importedPath = importedPathFor(path);
    if (files[importedPath] === undefined || fileIds[importedPath] === remoteFileId) {
      files[importedPath] = source;
      fileIds[importedPath] = remoteFileId;
    }
  }
  return importedTargetPath;
}

function isBlankStarterSource(source: string): boolean {
  return source.trim().length === 0 || source === DEFAULT_OPENSCAD_CODE;
}

/**
 * The welcome screen never yields to a background cloud pull: the user may be composing
 * a prompt there. Remote projects load into the file tree behind it, while the welcome
 * tab keeps a blank starter project of its own, so submitting from the welcome screen
 * always models a new project instead of editing one that just arrived from the cloud.
 */
function applyWorkspaceTreeBehindWelcome(tree: ProjectWorkspaceTree): void {
  const live = getProjectStore().getState();
  const workspace = workspaceStore.getState();
  const activeTab = workspace.tabs.find((tab) => tab.id === workspace.activeTabId);
  const welcomePath = activeTab?.projectPath ?? live.renderTargetPath;
  const welcomeFile = welcomePath ? live.files[welcomePath] : undefined;
  const files = { ...tree.files };
  const fileIds = { ...tree.fileIds };
  const remoteIds = new Set(Object.values(tree.fileIds));

  // A previous pull may already have set this local-only starter aside in the tree.
  const isOwnStarter = Boolean(
    welcomePath &&
    welcomeFile &&
    fileIds[welcomePath] === welcomeFile.id &&
    isProjectCloudSyncDeferred(welcomeFile.id)
  );
  // The file ID scopes the welcome draft's conversation, so keep it whenever no cloud
  // project owns it; a remote path collision only moves the starter to a free path.
  // Anything aliasing a cloud file ID gets a fresh starter so no cloud project is touched.
  const keepsId =
    welcomeFile !== undefined &&
    isBlankStarterSource(welcomeFile.content) &&
    (isOwnStarter || !remoteIds.has(welcomeFile.id));
  const keepsPath =
    keepsId && welcomePath !== null && (isOwnStarter || files[welcomePath] === undefined);
  const starterPath =
    keepsPath && welcomePath
      ? welcomePath
      : getUniqueNewScadEntryPath(Object.keys(files), '', 'project');
  const starterId = keepsId ? welcomeFile.id : createRandomId();
  files[starterPath] = keepsId ? welcomeFile.content : DEFAULT_OPENSCAD_CODE;
  fileIds[starterPath] = starterId;
  // Like a project made with "New project", the starter stays local until AI models it.
  deferProjectCloudSyncUntilAiModeling(starterId);

  const project = getProjectStore().getState();
  project.openProject(null, files, starterPath, fileIds);
  for (const [path, source] of Object.entries(tree.files)) {
    project.markFileSaved(path, source);
  }

  if (activeTab && activeTab.projectPath !== starterPath) {
    workspace.hydrateWorkspace({
      tabs: workspace.tabs.map((tab) =>
        tab.id === activeTab.id
          ? {
              ...tab,
              filePath: null,
              name: starterPath.split('/').pop() ?? starterPath,
              projectPath: starterPath,
            }
          : tab
      ),
      activeTabId: activeTab.id,
      showWelcome: true,
    });
  }
}

function applyWorkspaceTree(
  tree: ProjectWorkspaceTree,
  snapshotVersion: number,
  snapshotFiles: Record<string, string>
): void {
  let nextTree = tree;
  const liveProject = getProjectStore().getState();
  if (liveProject.contentVersion !== snapshotVersion) {
    const liveFiles = Object.fromEntries(
      Object.entries(liveProject.files).map(([path, file]) => [path, file.content])
    );
    const liveFileIds = Object.fromEntries(
      Object.entries(liveProject.files).map(([path, file]) => [path, file.id])
    );
    // App seeds its default cube while the login-triggered cloud pull is in
    // flight. It is a welcome-screen placeholder, not a user edit, so it must
    // never win over the project that just arrived from the server.
    if (!isUntouchedWelcomePlaceholder(liveFiles)) {
      const deletedDuringSync = new Set(
        Object.keys(snapshotFiles).filter((path) => liveFiles[path] === undefined)
      );
      nextTree = {
        files: {
          ...Object.fromEntries(
            Object.entries(tree.files).filter(([path]) => !deletedDuringSync.has(path))
          ),
          ...liveFiles,
        },
        fileIds: {
          ...Object.fromEntries(
            Object.entries(tree.fileIds).filter(([path]) => !deletedDuringSync.has(path))
          ),
          ...liveFileIds,
        },
        renderTarget: liveProject.renderTargetPath ?? tree.renderTarget,
      };
    }
  }

  nextTree = withoutDeletedProjects(nextTree);
  if (!nextTree.renderTarget || nextTree.files[nextTree.renderTarget] === undefined) {
    // An entirely deleted remote workspace still needs to remove confirmed local copies.
    const live = getProjectStore().getState();
    for (const [path, file] of Object.entries(live.files)) {
      if (isProjectDeleted(file.id)) live.removeFile(path);
    }
    return;
  }
  if (workspaceStore.getState().showWelcome) {
    applyWorkspaceTreeBehindWelcome(nextTree);
    return;
  }
  getProjectStore()
    .getState()
    .openProject(null, nextTree.files, nextTree.renderTarget, nextTree.fileIds);
  for (const [path, source] of Object.entries(nextTree.files)) {
    getProjectStore().getState().markFileSaved(path, source);
  }

  const workspace = workspaceStore.getState();
  const activeTab = workspace.tabs.find((tab) => tab.id === workspace.activeTabId);
  if (activeTab) {
    workspace.hydrateWorkspace({
      tabs: [
        {
          ...activeTab,
          filePath: null,
          name: nextTree.renderTarget.split('/').pop() ?? nextTree.renderTarget,
          projectPath: nextTree.renderTarget,
        },
      ],
      activeTabId: activeTab.id,
      showWelcome: false,
    });
  } else {
    workspace.hideWelcomeScreen();
  }
}

export async function syncProjectWorkspaceToCloud(
  input: ProjectWorkspaceSyncInput
): Promise<ProjectWorkspaceSyncResult> {
  const ownerId = getAuthSession()?.user.userId ?? null;
  const assertOwner = () => {
    assertApiRequestOwner(ownerId);
    if (input.signal?.aborted) throw input.signal.reason;
  };
  const request: OwnerRequest = Object.assign(
    async <T>(operation: () => Promise<T>) => {
      assertOwner();
      try {
        const result = await operation();
        assertOwner();
        return result;
      } catch (error) {
        // Reject stale 404/conflict responses before their recovery path can mutate another account.
        assertOwner();
        throw error;
      }
    },
    { assertOwner }
  );
  const snapshotVersion = getProjectStore().getState().contentVersion;
  const ignoreStartupPlaceholder =
    Boolean(input.forceCloudMerge) && isUntouchedWelcomePlaceholder(input.files);
  // A forced merge is the startup/login reconciliation path. If App has only
  // mounted its untouched default cube, begin from an empty local tree so the
  // remote project is imported instead of updated or deleted.
  const liveInput = withoutDeletedProjects(input);
  const files = ignoreStartupPlaceholder ? {} : { ...liveInput.files };
  const fileIds = ignoreStartupPlaceholder ? {} : { ...liveInput.fileIds };
  const descriptors = listLocalProjects(files, fileIds);
  const syncableDescriptors = descriptors.filter(
    (descriptor) => !isProjectCloudSyncDeferred(descriptor.fileId)
  );
  const deferredProjectFileIds = new Set(input.deferredProjectFileIds ?? []);
  const createVersionProjectFileIds = new Set(input.createVersionProjectFileIds ?? []);
  // Dependencies still present in the tree are not deletions, even when they are not rail entries.
  const currentProjectIds = new Set(
    Object.entries(fileIds)
      .filter(([path]) => isScadPath(path) && files[path] !== undefined)
      .map(([, id]) => id)
  );
  const removedProjectIds = ignoreStartupPlaceholder
    ? new Set<string>()
    : new Set(
        Object.entries(input.previousFileIds ?? {})
          .filter(
            ([path, fileId]) =>
              isScadPath(path) &&
              !isProjectCloudSyncDeferred(fileId) &&
              !currentProjectIds.has(fileId) &&
              input.previousFiles?.[path] !== undefined
          )
          .map(([, fileId]) => fileId)
      );

  const needsProjectList =
    Boolean(input.forceCloudMerge) ||
    syncableDescriptors.some(
      (descriptor) =>
        !getProjectCloudBinding(descriptor.fileId) &&
        !restoreProjectCloudBinding(descriptor.fileId, descriptor.clientSyncKey)
    ) ||
    [...removedProjectIds].some((fileId) => !getProjectCloudBinding(fileId));
  let projects = needsProjectList ? await request(listMyProjects) : [];
  assertOwner();
  if (input.forceCloudMerge && (await migrateUnifiedWorkspace(projects, request))) {
    projects = await request(listMyProjects);
  }
  assertOwner();
  const remoteBySyncKey = new Map(
    projects
      .filter((project) => isPerProjectSyncKey(project.clientSyncKey))
      .map((project) => [project.clientSyncKey as string, project])
  );

  let deletions: CloudProjectDeletion[] = [];
  let deletionStatusUnavailable = false;
  try {
    deletions = await request(() =>
      getProjectDeletionStatus(
        syncableDescriptors.map((entry) => ({
          clientSyncKey: entry.clientSyncKey,
          projectId: getProjectCloudBinding(entry.fileId)?.projectId,
        }))
      )
    );
  } catch (error) {
    assertOwner();
    if (error instanceof NotAuthenticatedError) throw error;
    // Unknown deletion state only postpones client-side discards. Uploads remain fenced by the
    // backend: deleted rows reject updates (404) and deleted identities reject creation (41001).
    console.warn(
      '[projectCloudSync] Deletion status unavailable; deletions apply next round:',
      error
    );
    deletionStatusUnavailable = true;
  }
  const deletedByKey = new Map(deletions.map((entry) => [entry.clientSyncKey, entry]));
  const deletedById = new Map(deletions.map((entry) => [entry.projectId, entry]));
  const unavailableProjects: string[] = [];
  const unavailableProjectDetails: CloudSyncUnavailableProject[] = [];
  const failedProjects: CloudSyncProjectFailure[] = [];
  let removedRemoteProject = false;

  await Promise.all(
    [...removedProjectIds].map(async (fileId) => {
      assertOwner();
      // A locally deleted project leaves no local-only marker, and its cloud copy is deleted
      // like any other project's even if it was kept local.
      forgetProjectCloudSyncPause(fileId);
      const syncKey = getProjectClientSyncKey(fileId);
      const binding =
        getProjectCloudBinding(fileId) ??
        restoreProjectCloudBinding(fileId, syncKey) ??
        (remoteBySyncKey.get(syncKey)
          ? bindingFromCloudProject(remoteBySyncKey.get(syncKey)!)
          : undefined);
      if (!binding) return;
      try {
        await request(() => deleteCloudProject(binding.projectId));
        assertOwner();
      } catch (error) {
        assertOwner();
        if (!isMissingCloudProject(error)) throw error;
      }
      unbindProjectFromCloud(fileId);
    })
  );
  assertOwner();

  let syncedProjectCount = 0;
  for (const descriptor of syncableDescriptors) {
    try {
      await syncDescriptor(descriptor);
    } catch (error) {
      assertOwner();
      if (!isProjectScopedCloudError(error)) throw error;
      // One rejected project (quota, validation, snapshot format) must not block the others.
      failedProjects.push(
        projectFailure(error, {
          fileId: descriptor.fileId,
          projectId: getProjectCloudBinding(descriptor.fileId)?.projectId ?? null,
          projectName: descriptor.projectName,
          operation: 'upload',
        })
      );
    }
  }

  async function syncDescriptor(descriptor: ProjectDescriptor): Promise<void> {
    await withProjectCloudLock(descriptor.fileId, ownerId, async () => {
      assertOwner();
      if (isProjectDeleted(descriptor.fileId, ownerId)) return;
      const preserveUnavailableProject = () => {
        const liveFiles = getProjectStore().getState().files;
        const path = Object.keys(liveFiles).find(
          (path) => liveFiles[path].id === descriptor.fileId
        );
        if (path) {
          const liveTree = collectProjectTree(
            path,
            Object.fromEntries(
              Object.entries(liveFiles).map(([path, file]) => [path, file.content])
            ),
            Object.fromEntries(Object.entries(liveFiles).map(([path, file]) => [path, file.id]))
          );
          if (path !== descriptor.path) {
            delete files[descriptor.path];
            delete fileIds[descriptor.path];
          }
          Object.assign(files, liveTree.files);
          Object.assign(fileIds, liveTree.fileIds);
        }
        unavailableProjects.push(descriptor.projectName);
        unavailableProjectDetails.push({
          fileId: descriptor.fileId,
          projectName: descriptor.projectName,
        });
      };
      const discardDeletedProject = () => {
        assertOwner();
        // Retire the identity first: cloud deletion wins over offline edits and
        // stale in-flight saves, without changing unrelated project identities.
        markProjectDeleted(descriptor.fileId, ownerId);
        forgetProjectCloudSyncPause(descriptor.fileId);
        unbindProjectFromCloud(descriptor.fileId);
        for (const path of Object.keys(fileIds)) {
          if (fileIds[path] !== descriptor.fileId) continue;
          delete files[path];
          delete fileIds[path];
        }
        const live = getProjectStore().getState();
        const livePaths = Object.keys(live.files).filter(
          (path) => live.files[path].id === descriptor.fileId
        );
        for (const path of livePaths) {
          closeProjectTabsBeforeRemoval(path);
          getProjectStore().getState().removeFile(path);
        }
        removeProjectFromLocalAutoSave(descriptor.fileId, { removeFromCloudBaseline: true });
        input.onRemoteProjectDeleted?.({
          fileId: descriptor.fileId,
          filePath: livePaths[0] ?? descriptor.path,
          userId: ownerId,
        });
        removedRemoteProject = true;
        if (livePaths.length && Object.keys(getProjectStore().getState().files).length === 0) {
          getProjectStore().getState().resetToUntitledProject();
        }
      };
      let binding =
        getProjectCloudBinding(descriptor.fileId) ??
        restoreProjectCloudBinding(descriptor.fileId, descriptor.clientSyncKey);
      const remoteSummary = remoteBySyncKey.get(descriptor.clientSyncKey);
      if (binding && !getStoredProjectName(descriptor.fileId)) {
        descriptor.projectName = setProjectDisplayName(descriptor.fileId, binding.projectName);
      }
      if (!binding && remoteSummary) {
        if (!getStoredProjectName(descriptor.fileId)) {
          descriptor.projectName = setProjectDisplayName(
            descriptor.fileId,
            remoteSummary.projectName
          );
        }
        binding = bindingFromCloudProject(remoteSummary);
        bindProjectToCloud(descriptor.fileId, binding);
      }
      const deletion =
        deletedByKey.get(descriptor.clientSyncKey) ??
        (binding ? deletedById.get(binding.projectId) : undefined);
      if (deletion) {
        discardDeletedProject();
        return;
      }
      // Confirmed deletions are applied even during an AI turn that defers uploads, and to
      // projects the user chose to keep on this device only.
      if (deferredProjectFileIds.has(descriptor.fileId)) return;
      if (isProjectCloudSyncPaused(descriptor.fileId)) return;
      const handleMissingProject = async (error: unknown) => {
        assertOwner();
        if (error instanceof ApiError && error.code === 41001) {
          discardDeletedProject();
          return;
        }
        if (!(isMissingCloudProject(error) || (error instanceof ApiError && error.code === 40902)))
          throw error;
        const confirmed = await request(() =>
          getProjectDeletionStatus([
            {
              clientSyncKey: descriptor.clientSyncKey,
              projectId: binding?.projectId,
            },
          ])
        );
        if (
          confirmed.some(
            (entry) =>
              entry.clientSyncKey === descriptor.clientSyncKey ||
              (binding && entry.projectId === binding.projectId)
          )
        ) {
          discardDeletedProject();
        } else {
          preserveUnavailableProject();
        }
      };
      if (input.forceCloudMerge && binding && !remoteSummary) {
        // Older physical deletions have no tombstone. Missing alone cannot justify
        // discarding local work or creating a new row with its existing identity.
        preserveUnavailableProject();
        return;
      }

      if (
        input.forceCloudMerge &&
        binding?.localContentHash === descriptor.localContentHash &&
        binding.projectName === descriptor.projectName &&
        remoteSummary &&
        remoteSummary.version > binding.version
      ) {
        let remote: CloudProjectContent;
        try {
          remote = await request(() => getProjectContent(remoteSummary.id));
        } catch (error) {
          await handleMissingProject(error);
          return;
        }
        assertOwner();
        const target = remoteProjectTarget(remote);
        if (target) {
          delete files[descriptor.path];
          delete fileIds[descriptor.path];
          importRemoteProjectTree(target, files, fileIds);
          bindProjectToCloud(
            target.fileId,
            bindingFromCloudProject(
              remote,
              computeAutoSaveContentHash(target.tree.files, target.tree.renderTarget)
            )
          );
          syncedProjectCount += 1;
          return;
        }
      }

      if (!binding) {
        if (
          !isNonBlank(descriptor.source) ||
          (isUntouchedOpenScadStarterSource(descriptor.source) &&
            getProjectNameSource(descriptor.fileId) === 'system')
        )
          return;
        try {
          await createProject(descriptor, request);
        } catch (error) {
          // A deletion may commit after the status lookup. The backend is the final fence.
          await handleMissingProject(error);
          return;
        }
        assertOwner();
        syncedProjectCount += 1;
        return;
      }

      if (
        binding.localContentHash === descriptor.localContentHash &&
        binding.projectName === descriptor.projectName
      ) {
        return;
      }
      try {
        await updateProject(
          descriptor,
          binding,
          request,
          createVersionProjectFileIds.has(descriptor.fileId) ? 'append' : 'replace'
        );
      } catch (error) {
        await handleMissingProject(error);
        return;
      }
      assertOwner();
      syncedProjectCount += 1;
    });
  }

  if (input.forceCloudMerge) {
    const refreshedProjects = await request(listMyProjects);
    assertOwner();
    const localProjectSyncKeys = new Set(descriptors.map((descriptor) => descriptor.clientSyncKey));
    const remoteOnlyProjects = refreshedProjects.filter(
      (project) =>
        isPerProjectSyncKey(project.clientSyncKey) &&
        !localProjectSyncKeys.has(project.clientSyncKey as string)
    );
    const remoteContents = await pullProjectContents(
      remoteOnlyProjects,
      request,
      (project, error) =>
        failedProjects.push(
          projectFailure(error, {
            fileId: null,
            projectId: project.id,
            projectName: project.projectName,
            operation: 'pull',
          })
        )
    );
    assertOwner();
    const localIds = new Set(Object.values(fileIds));
    for (let index = 0; index < remoteOnlyProjects.length; index += 1) {
      const remoteSummary = remoteOnlyProjects[index];
      const remote = remoteContents[index];
      if (!remoteSummary || !remote) continue;
      const target = remoteProjectTarget(remote);
      if (!target || localIds.has(target.fileId) || isProjectDeleted(target.fileId, ownerId))
        continue;
      importRemoteProjectTree(target, files, fileIds);
      localIds.add(target.fileId);
      setProjectDisplayName(target.fileId, remoteSummary.projectName);
      bindProjectToCloud(
        target.fileId,
        bindingFromCloudProject(
          remote,
          computeAutoSaveContentHash(target.tree.files, target.tree.renderTarget)
        )
      );
      syncedProjectCount += 1;
    }
  }

  const renderTarget =
    input.renderTarget && files[input.renderTarget] !== undefined
      ? input.renderTarget
      : (Object.keys(files).find(isScadPath) ?? null);
  const result = withoutDeletedProjects({
    files,
    fileIds,
    renderTarget,
    syncedProjectCount,
    ...(unavailableProjects.length ? { unavailableProjects, unavailableProjectDetails } : {}),
    ...(failedProjects.length ? { failedProjects } : {}),
    ...(deletionStatusUnavailable ? { deletionStatusUnavailable } : {}),
  });
  assertOwner();
  if (input.forceCloudMerge || removedRemoteProject)
    applyWorkspaceTree(result, snapshotVersion, input.files);
  return result;
}
