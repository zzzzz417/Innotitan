import { getAuthSession } from '../stores/authStore';
import { bindProjectToCloud } from '../stores/cloudWorkspaceStore';
import { setProjectDisplayName } from '../stores/projectMetadataStore';
import { getProjectStore } from '../stores/projectStore';
import { createWorkspaceTab, DEFAULT_OPENSCAD_CODE } from '../stores/workspaceFactories';
import { workspaceStore } from '../stores/workspaceStore';
import { createRandomId } from '../utils/randomId';
import { normalizeProjectRelativePath } from '../utils/projectFilePaths';
import { unpackCloudProjectContent } from './cloudProjectPayload';
import { getProjectContent } from './cloudProjectService';
import { ApiError } from './apiClient';
import { forkCommunityModel } from './communityService';
import {
  buildAutoSavePayload,
  computeAutoSaveContentHash,
  loadAllAutoSaved,
  loadFromLocalStorage,
  saveToLocalStorage,
} from './localAutoSave';
import { getProjectClientSyncKey } from './projectCloudSync';

const HANDOFF_KEY = 'innocad-community-workspace-handoff-v1';
interface PendingCopy {
  requestId: string;
  projectId?: number;
  prefix?: string;
  createdAt: number;
}
const pendingContentCopies = new Map<string, PendingCopy>();
const inFlightCopies = new Map<string, Promise<{ projectId: number; renderTarget: string }>>();
const COPY_RETRY_WINDOW_MS = 5 * 60_000;
const COPY_RETRY_KEY = 'innocad-community-copy-retry-v1:';

function rememberPendingCopy(key: string, copy: PendingCopy): void {
  pendingContentCopies.set(key, copy);
  try {
    sessionStorage.setItem(COPY_RETRY_KEY + key, JSON.stringify(copy));
  } catch {
    /* Memory recovery still works when browser storage is blocked. */
  }
}

function forgetPendingCopy(key: string): void {
  pendingContentCopies.delete(key);
  try {
    sessionStorage.removeItem(COPY_RETRY_KEY + key);
  } catch {
    /* Best effort metadata cleanup. */
  }
}

function readPendingCopy(key: string): PendingCopy | undefined {
  const inMemory = pendingContentCopies.get(key);
  if (inMemory) return inMemory;
  try {
    const value = JSON.parse(
      sessionStorage.getItem(COPY_RETRY_KEY + key) || 'null'
    ) as PendingCopy | null;
    if (
      value &&
      typeof value.requestId === 'string' &&
      /^[\da-f-]{36}$/i.test(value.requestId) &&
      Number.isFinite(value.createdAt) &&
      Date.now() - value.createdAt <= COPY_RETRY_WINDOW_MS &&
      (value.projectId === undefined ||
        (Number.isSafeInteger(value.projectId) && value.projectId > 0)) &&
      (value.prefix === undefined || normalizeProjectRelativePath(value.prefix) === value.prefix)
    )
      return value;
  } catch {
    /* Malformed recovery metadata cannot affect workspace files. */
  }
  forgetPendingCopy(key);
}

export function __resetCommunityWorkspaceForTests(): void {
  pendingContentCopies.clear();
  inFlightCopies.clear();
}

/** Consume the community navigation before the editor and its cloud auto-save hook mount. */
export function restoreCommunityWorkspaceHandoff(): boolean {
  let handoff: { ownerId?: string; tabId?: string; savedAt?: number };
  try {
    const raw = sessionStorage.getItem(HANDOFF_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as unknown;
    sessionStorage.removeItem(HANDOFF_KEY);
    if (!parsed || typeof parsed !== 'object') return false;
    handoff = parsed as typeof handoff;
  } catch {
    return false;
  }
  if (
    handoff.ownerId !== getAuthSession()?.user.userId ||
    typeof handoff.tabId !== 'string' ||
    !handoff.tabId
  ) {
    return false;
  }
  const payload = loadFromLocalStorage(handoff.tabId);
  if (
    !payload ||
    payload.savedAt !== handoff.savedAt ||
    !payload.renderTarget ||
    payload.files[payload.renderTarget] === undefined
  ) {
    return false;
  }
  getProjectStore()
    .getState()
    .openProject(null, payload.files, payload.renderTarget, payload.fileIds);
  const tab = createWorkspaceTab({
    id: handoff.tabId,
    name: payload.renderTarget.split('/').pop(),
    projectPath: payload.renderTarget,
  });
  workspaceStore.getState().hydrateWorkspace({
    tabs: [tab],
    activeTabId: tab.id,
    showWelcome: false,
  });
  return true;
}

/**
 * Prepare the editor's normal recovery snapshot before navigating from the public community.
 * Keep the full copied dependency tree together and never replace existing workspace files.
 */
export function forkCommunityModelToWorkspace(
  slugOrId: string
): Promise<{ projectId: number; renderTarget: string }> {
  const ownerId = getAuthSession()?.user.userId;
  if (!ownerId) return Promise.reject(new Error('请先登录后复制模型。'));
  const retryKey = `${ownerId}:${slugOrId}`;
  const existing = inFlightCopies.get(retryKey);
  if (existing) return existing;
  const operation = prepareCommunityWorkspace(slugOrId, ownerId).finally(() => {
    if (inFlightCopies.get(retryKey) === operation) inFlightCopies.delete(retryKey);
  });
  inFlightCopies.set(retryKey, operation);
  return operation;
}

async function prepareCommunityWorkspace(
  slugOrId: string,
  ownerId: string
): Promise<{ projectId: number; renderTarget: string }> {
  const retryKey = `${ownerId ?? 'anonymous'}:${slugOrId}`;
  for (const [key, copy] of pendingContentCopies) {
    if (Date.now() - copy.createdAt > COPY_RETRY_WINDOW_MS) forgetPendingCopy(key);
  }
  const pendingCopy: PendingCopy = readPendingCopy(retryKey) ?? {
    requestId: createRandomId(),
    createdAt: Date.now(),
  };
  // Retain the request identity before POST: a committed response can be lost in transit.
  rememberPendingCopy(retryKey, pendingCopy);
  while (pendingContentCopies.size > 24)
    forgetPendingCopy(pendingContentCopies.keys().next().value!);
  let projectId = pendingCopy.projectId;
  if (!projectId) {
    let forked;
    try {
      forked = await forkCommunityModel(slugOrId, pendingCopy.requestId);
    } catch (error) {
      // A definitive missing source/deleted copy ends this attempt. A later deliberate
      // copy needs a fresh identity; transient failures must keep the committed request.
      if (error instanceof ApiError && [404, 409, 410].includes(error.httpStatus)) {
        forgetPendingCopy(retryKey);
      }
      throw error;
    }
    projectId = Number(forked.projectId ?? forked.id);
    if (!Number.isSafeInteger(projectId) || projectId <= 0) {
      throw new Error('复制成功，但返回的项目编号无效。');
    }
    pendingCopy.projectId = projectId;
    rememberPendingCopy(retryKey, pendingCopy);
  }
  if (getAuthSession()?.user.userId !== ownerId) {
    forgetPendingCopy(retryKey);
    throw new Error('登录账号已变更，请重新复制模型。');
  }
  // If this read fails, a user retry resumes the existing copy instead of creating another
  // cloud project. Only this short recovery stage is cached; a later deliberate copy stays new.
  let project;
  try {
    project = await getProjectContent(projectId);
  } catch (error) {
    // A deleted or inaccessible copy cannot be resumed; transport failures can.
    if (error instanceof ApiError && [401, 403, 404, 410].includes(error.httpStatus)) {
      forgetPendingCopy(retryKey);
    }
    throw error;
  }
  if (getAuthSession()?.user.userId !== ownerId) {
    forgetPendingCopy(retryKey);
    throw new Error('登录账号已变更，请重新复制模型。');
  }
  const tree = unpackCloudProjectContent(project);
  const paths = Object.keys(tree.files);
  if (
    paths.length === 0 ||
    paths.some((path) => normalizeProjectRelativePath(path) !== path) ||
    tree.files[tree.renderTarget] === undefined ||
    !tree.renderTarget.toLowerCase().endsWith('.scad')
  ) {
    throw new Error('模型项目文件无效，暂时无法在工作台中打开。');
  }

  const recoveries = loadAllAutoSaved().sort((a, b) => b.payload.savedAt - a.payload.savedAt);
  const latest = recoveries[0];
  const currentProject = getProjectStore().getState();
  const workspace = workspaceStore.getState();
  const currentFiles = Object.fromEntries(
    Object.entries(currentProject.files).map(([path, file]) => [path, file.content])
  );
  const placeholder =
    workspace.showWelcome &&
    Object.keys(currentFiles).length === 1 &&
    Object.values(currentFiles)[0] === DEFAULT_OPENSCAD_CODE;
  const useCurrent = Object.keys(currentFiles).length > 0 && !placeholder;
  const files = { ...(useCurrent ? currentFiles : latest?.payload.files) };
  const fileIds = {
    ...(useCurrent
      ? Object.fromEntries(
          Object.entries(currentProject.files).map(([path, file]) => [path, file.id])
        )
      : latest?.payload.fileIds),
  };

  // Prefix the entire tree rather than renaming individual files: relative include/use/import
  // references then resolve exactly as in the published model, including nested directories.
  const basePrefix = `community/${projectId}`;
  let prefix = pendingCopy.prefix ?? basePrefix;
  let suffix = 2;
  const occupiedPaths = Object.keys(files);
  const resumesStagedCopy =
    pendingCopy.prefix === prefix &&
    typeof tree.fileIds?.[tree.renderTarget] === 'string' &&
    fileIds[`${prefix}/${tree.renderTarget}`] === tree.fileIds?.[tree.renderTarget];
  while (
    !resumesStagedCopy &&
    occupiedPaths.some(
      (path) => path === prefix || path.startsWith(`${prefix}/`) || prefix.startsWith(`${path}/`)
    )
  ) {
    prefix = `${basePrefix}-${suffix++}`;
  }
  pendingCopy.prefix = prefix;
  rememberPendingCopy(retryKey, pendingCopy);
  const copiedFiles: Record<string, string> = {};
  const cloudCopiedFiles: Record<string, string> = {};
  const copiedFileIds: Record<string, string> = {};
  const occupiedIds = new Set(Object.values(fileIds));
  for (const path of paths) {
    const importedPath = `${prefix}/${path}`;
    const fileId = tree.fileIds?.[path]?.trim() || createRandomId();
    // Fork endpoints issue fresh identities. Reject a stale server response rather than attaching
    // the copy to the original model's conversations or cloud binding.
    const resumesFile = resumesStagedCopy && fileIds[importedPath] === fileId;
    if (occupiedIds.has(fileId) && !resumesFile) {
      throw new Error('模型文件标识发生冲突，请重新复制模型。');
    }
    occupiedIds.add(fileId);
    copiedFiles[importedPath] = resumesFile
      ? (files[importedPath] ?? tree.files[path])
      : tree.files[path];
    cloudCopiedFiles[importedPath] = tree.files[path];
    copiedFileIds[importedPath] = fileId;
  }
  const renderTarget = `${prefix}/${tree.renderTarget}`;
  const targetFileId = copiedFileIds[renderTarget];
  const savedAt = Math.max(Date.now(), (latest?.payload.savedAt ?? 0) + 1);
  const recoveryTabId = latest?.tabId ?? workspace.activeTabId ?? `community-${projectId}`;
  const payload = buildAutoSavePayload({
    workspaceName: project.projectName,
    files: { ...files, ...copiedFiles },
    fileIds: { ...fileIds, ...copiedFileIds },
    renderTarget,
    savedAt,
    existing: latest?.payload ?? null,
  });
  saveToLocalStorage(recoveryTabId, payload);
  const persisted = loadAllAutoSaved().find((entry) => entry.tabId === recoveryTabId)?.payload;
  if (
    persisted?.savedAt !== savedAt ||
    persisted.renderTarget !== renderTarget ||
    persisted.contentHash !== payload.contentHash
  ) {
    throw new Error('项目已复制到云端，但浏览器存储空间不足，无法打开工作台。');
  }
  setProjectDisplayName(targetFileId, project.projectName);
  bindProjectToCloud(targetFileId, {
    projectId,
    clientSyncKey: project.clientSyncKey || getProjectClientSyncKey(targetFileId),
    projectName: project.projectName,
    description: project.description,
    version: project.version,
    contentHash: project.contentHash,
    localContentHash: computeAutoSaveContentHash(cloudCopiedFiles, renderTarget),
    syncedAt: Date.now(),
  });
  try {
    sessionStorage.setItem(HANDOFF_KEY, JSON.stringify({ ownerId, tabId: recoveryTabId, savedAt }));
  } catch {
    throw new Error('项目已复制到云端，但浏览器暂存不可用。请返回工作台，从云项目中打开副本。');
  }
  // Only a complete, durable handoff ends recovery. Every earlier failure reuses this copy.
  forgetPendingCopy(retryKey);
  return { projectId, renderTarget };
}
