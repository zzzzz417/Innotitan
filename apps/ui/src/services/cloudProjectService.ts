/**
 * Cloud project sync service — talks to the CAD Fastify project backend.
 *
 * Endpoint contract: `docs/superpowers/specs/2026-05-21-sso-project-backend-requirements.md`
 * Used by the unified automatic/manual cloud synchronization service.
 */

import { apiGet, apiPost, apiRequest, assertApiRequestOwner } from './apiClient';
import { getAuthSession } from '../stores/authStore';
import type {
  CloudProjectContent,
  CloudProjectDeletion,
  CloudProjectSyncIdentity,
  CloudProjectListItem,
  CloudProjectStorageUsage,
  CloudProjectVersionContent,
  CloudProjectVersionListItem,
  CreateProjectWithSourceRequest,
  CreateProjectWithSourceResponse,
  UpdateProjectSourceRequest,
} from '../types/cloudProject';

export const CLOUD_PROJECT_STORAGE_CHANGED_EVENT = 'innocad:cloud-project-storage-changed';
/**
 * Automatic sync requests must settle so a stalled connection cannot hold the save loop or a
 * project lock forever. Callers passing their own signal own their deadline instead.
 */
export const CLOUD_SYNC_REQUEST_TIMEOUT_MS = 30_000;

function notifyCloudProjectStorageChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(CLOUD_PROJECT_STORAGE_CHANGED_EVENT));
  }
}

/** GET /api/project/my/list */
export function listMyProjects(): Promise<CloudProjectListItem[]> {
  return apiRequest<CloudProjectListItem[]>('/api/project/my/list', {
    timeoutMs: CLOUD_SYNC_REQUEST_TIMEOUT_MS,
  });
}

/** Bounded lookup; failed/unsupported checks must never be treated as no deletions. */
export async function getProjectDeletionStatus(
  projects: readonly CloudProjectSyncIdentity[]
): Promise<CloudProjectDeletion[]> {
  const ownerId = getAuthSession()?.user.userId ?? null;
  const result: CloudProjectDeletion[] = [];
  for (let offset = 0; offset < projects.length; offset += 200) {
    assertApiRequestOwner(ownerId);
    const batch = await apiRequest<CloudProjectDeletion[]>('/api/project/my/deletion-status', {
      method: 'POST',
      body: { projects: projects.slice(offset, offset + 200) },
      timeoutMs: CLOUD_SYNC_REQUEST_TIMEOUT_MS,
    });
    assertApiRequestOwner(ownerId);
    if (
      !Array.isArray(batch) ||
      batch.some(
        (entry) =>
          !entry ||
          !Number.isSafeInteger(entry.projectId) ||
          entry.projectId <= 0 ||
          !(
            entry.clientSyncKey === null ||
            (typeof entry.clientSyncKey === 'string' && entry.clientSyncKey.length > 0)
          ) ||
          typeof entry.deletedAt !== 'string' ||
          !Number.isFinite(Date.parse(entry.deletedAt))
      )
    )
      throw new Error('项目删除状态无效，已暂停上传以保护本地项目');
    result.push(...batch);
  }
  return result;
}

/** GET /api/project/my/storage */
export function getMyProjectStorageUsage(): Promise<CloudProjectStorageUsage> {
  return apiGet<CloudProjectStorageUsage>('/api/project/my/storage');
}

/** GET /api/project/{id}/content */
export function getProjectContent(id: number, signal?: AbortSignal): Promise<CloudProjectContent> {
  if (signal) return apiRequest<CloudProjectContent>(`/api/project/${id}/content`, { signal });
  return apiRequest<CloudProjectContent>(`/api/project/${id}/content`, {
    timeoutMs: CLOUD_SYNC_REQUEST_TIMEOUT_MS,
  });
}

export function listProjectVersions(
  id: number,
  page = 1,
  size = 20
): Promise<CloudProjectVersionListItem[]> {
  return apiGet<CloudProjectVersionListItem[]>(
    `/api/project/${id}/versions?page=${page}&size=${size}`
  );
}

export function getProjectVersion(
  id: number,
  version: number
): Promise<CloudProjectVersionContent> {
  return apiGet<CloudProjectVersionContent>(`/api/project/${id}/versions/${version}`);
}

/** POST /api/project/create-with-source */
export async function createProjectWithSource(
  payload: CreateProjectWithSourceRequest,
  signal?: AbortSignal
): Promise<CreateProjectWithSourceResponse> {
  const project = signal
    ? await apiRequest<CreateProjectWithSourceResponse>('/api/project/create-with-source', {
        method: 'POST',
        body: payload,
        signal,
      })
    : await apiRequest<CreateProjectWithSourceResponse>('/api/project/create-with-source', {
        method: 'POST',
        body: payload,
        timeoutMs: CLOUD_SYNC_REQUEST_TIMEOUT_MS,
      });
  notifyCloudProjectStorageChanged();
  return project;
}

/**
 * PUT /api/project/{id}/content
 * Throws ProjectConflictError on 40901 — handle it at the call site.
 */
export async function updateProjectContent(
  id: number,
  payload: UpdateProjectSourceRequest,
  signal?: AbortSignal
): Promise<CloudProjectContent> {
  const project = signal
    ? await apiRequest<CloudProjectContent>(`/api/project/${id}/content`, {
        method: 'PUT',
        body: payload,
        signal,
      })
    : await apiRequest<CloudProjectContent>(`/api/project/${id}/content`, {
        method: 'PUT',
        body: payload,
        timeoutMs: CLOUD_SYNC_REQUEST_TIMEOUT_MS,
      });
  notifyCloudProjectStorageChanged();
  return project;
}

/** PUT /api/project/{id} — rename / update description */
export async function updateProjectMetadata(
  id: number,
  metadata: { projectName?: string; description?: string }
): Promise<void> {
  await apiRequest<void>(`/api/project/${id}`, {
    method: 'PUT',
    query: metadata,
    timeoutMs: CLOUD_SYNC_REQUEST_TIMEOUT_MS,
  });
  notifyCloudProjectStorageChanged();
}

/** DELETE /api/project/{id} */
export async function deleteCloudProject(id: number): Promise<void> {
  await apiRequest<void>(`/api/project/${id}`, {
    method: 'DELETE',
    timeoutMs: CLOUD_SYNC_REQUEST_TIMEOUT_MS,
  });
  notifyCloudProjectStorageChanged();
}

/** Conditional cleanup refuses projects with edited sources, history or conversations. */
export async function pruneUnusedCloudStarter(
  id: number,
  fileId: string,
  contentHash: string
): Promise<boolean> {
  const result = await apiPost<{ deleted: boolean }>(`/api/project/${id}/prune-unused-starter`, {
    fileId,
    contentHash,
  });
  if (result.deleted) notifyCloudProjectStorageChanged();
  return result.deleted;
}
