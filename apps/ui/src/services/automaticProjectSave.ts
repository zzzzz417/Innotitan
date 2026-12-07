import type { AutoSavePayload } from './localAutoSave';
import { buildAutoSavePayload, loadFromLocalStorage, saveToLocalStorage } from './localAutoSave';
import {
  PROJECT_WORKSPACE_SYNC_KEY,
  syncProjectWorkspaceToCloud,
  type CloudSyncProjectFailure,
  type CloudSyncUnavailableProject,
  type ProjectWorkspaceSyncInput,
} from './projectCloudSync';
import { getAuthSession, isLoggedIn } from '../stores/authStore';
import { assertApiRequestOwner } from './apiClient';
import { workspaceStore } from '../stores/workspaceStore';
import { DEFAULT_OPENSCAD_CODE } from '../stores/workspaceFactories';

export interface AutomaticProjectSaveInput {
  tabId: string;
  localStorageTabId?: string;
  workspaceName: string;
  files: Record<string, string>;
  fileIds?: Record<string, string>;
  renderTarget: string | null;
}

export interface AutomaticProjectSaveResult {
  target: 'cloud' | 'local';
  payload: AutoSavePayload;
  unavailableProjects?: string[];
  unavailableProjectDetails?: CloudSyncUnavailableProject[];
  failedProjects?: CloudSyncProjectFailure[];
  deletionStatusUnavailable?: boolean;
  syncedProjectCount?: number;
}

export interface AutomaticProjectSaveOptions {
  forceCloudMerge?: boolean;
  forceLocal?: boolean;
  deferredProjectFileIds?: readonly string[];
  createVersionProjectFileIds?: readonly string[];
  onRemoteProjectDeleted?: ProjectWorkspaceSyncInput['onRemoteProjectDeleted'];
  /** Aborted when the caller abandons the round; no later write may land. */
  signal?: AbortSignal;
}

/**
 * Persist one local workspace recovery snapshot first, then independently
 * synchronize every authenticated SCAD project to its CAD MySQL project row.
 */
export async function saveProjectAutomatically(
  input: AutomaticProjectSaveInput,
  options: AutomaticProjectSaveOptions = {}
): Promise<AutomaticProjectSaveResult> {
  const ownerId = getAuthSession()?.user.userId ?? null;
  const assertOwner = () => {
    assertApiRequestOwner(ownerId);
    if (options.signal?.aborted) throw options.signal.reason;
  };
  const localStorageTabId = input.localStorageTabId ?? input.tabId;
  const existing = loadFromLocalStorage(localStorageTabId);
  const loggedIn = isLoggedIn() && !options.forceLocal;
  const hasNonBlankInput = Object.values(input.files).some((source) => source.trim().length > 0);
  const inputSources = Object.values(input.files);
  const isWelcomePlaceholder =
    workspaceStore.getState().showWelcome &&
    inputSources.length === 1 &&
    inputSources[0] === DEFAULT_OPENSCAD_CODE;
  // On Web startup the login-triggered pull runs before App's local-recovery
  // effect. Reuse that recovery tree instead of treating the still-empty or
  // freshly seeded welcome placeholder as an intentional project update.
  const startupRecovery =
    options.forceCloudMerge && (!hasNonBlankInput || isWelcomePlaceholder) && existing
      ? existing
      : null;
  const sourceFiles = startupRecovery?.files ?? input.files;
  const sourceFileIds = startupRecovery?.fileIds ?? input.fileIds;
  const sourceRenderTarget = startupRecovery?.renderTarget ?? input.renderTarget;
  const sourceWorkspaceName = startupRecovery?.workspaceName ?? input.workspaceName;
  const localPayload = buildAutoSavePayload({
    workspaceName: sourceWorkspaceName,
    files: sourceFiles,
    fileIds: sourceFileIds,
    renderTarget: sourceRenderTarget,
    savedAt: Date.now(),
    existing,
  });
  const payload = loggedIn
    ? { ...localPayload, clientSyncKey: PROJECT_WORKSPACE_SYNC_KEY }
    : localPayload;
  if (loggedIn && existing) {
    payload.cloudBaselineFiles = existing.cloudBaselineFiles ?? existing.files;
    payload.cloudBaselineFileIds = existing.cloudBaselineFileIds ?? existing.fileIds;
  }
  assertOwner();
  saveToLocalStorage(localStorageTabId, payload);

  if (!loggedIn) {
    return { target: 'local', payload };
  }

  const synced = await syncProjectWorkspaceToCloud({
    files: payload.files,
    fileIds: payload.fileIds,
    renderTarget: payload.renderTarget,
    previousFiles: existing?.cloudBaselineFiles ?? existing?.files,
    previousFileIds: existing?.cloudBaselineFileIds ?? existing?.fileIds,
    forceCloudMerge: options.forceCloudMerge,
    deferredProjectFileIds: options.deferredProjectFileIds,
    createVersionProjectFileIds: options.createVersionProjectFileIds,
    onRemoteProjectDeleted: options.onRemoteProjectDeleted,
    signal: options.signal,
  });
  assertOwner();

  const syncedPayload = buildAutoSavePayload({
    workspaceName: synced.renderTarget ?? payload.workspaceName,
    files: synced.files,
    fileIds: synced.fileIds,
    renderTarget: synced.renderTarget,
    savedAt: Date.now(),
    existing: { ...payload, clientSyncKey: PROJECT_WORKSPACE_SYNC_KEY },
  });
  syncedPayload.cloudBaselineFiles = synced.files;
  syncedPayload.cloudBaselineFileIds = synced.fileIds;
  assertOwner();
  saveToLocalStorage(localStorageTabId, syncedPayload);
  return {
    target: 'cloud',
    payload: syncedPayload,
    unavailableProjects: synced.unavailableProjects,
    unavailableProjectDetails: synced.unavailableProjectDetails,
    failedProjects: synced.failedProjects,
    deletionStatusUnavailable: synced.deletionStatusUnavailable,
    syncedProjectCount: synced.syncedProjectCount,
  };
}
