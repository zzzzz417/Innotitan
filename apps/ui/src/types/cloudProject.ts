import type { ProjectModeling } from '../../../../packages/shared/src/projectModeling';

export interface CloudProjectSyncIdentity {
  clientSyncKey: string;
  projectId?: number;
}

export interface CloudProjectDeletion {
  projectId: number;
  clientSyncKey: string | null;
  projectName: string;
  contentHash: string | null;
  deletedAt: string;
}

/**
 * Cloud project types matching the CAD Fastify project backend contract.
 *
 * Spec: `docs/superpowers/specs/2026-05-21-sso-project-backend-requirements.md`
 * API docs: `docs/superpowers/docs/sso api 文档.md`
 */

/** Item shape returned by GET /api/project/my/list */
export interface CloudProjectListItem {
  id: number;
  clientSyncKey?: string | null;
  projectName: string;
  description: string;
  version: number;
  contentHash: string;
  sourcePreview: string;
  /** Cloud creation time; absent from older backends. */
  createdAt?: string;
  updatedAt: string;
}

/** Shape returned by GET /api/project/{id}/content and PUT /api/project/{id}/content */
export interface CloudProjectContent {
  id: number;
  clientSyncKey?: string | null;
  projectName: string;
  description: string;
  sourceCode: string;
  version: number;
  contentHash: string;
  updatedAt: string;
  createdAt?: string;
  renderTarget?: string;
  files?: Record<string, string>;
  fileIds?: Record<string, string>;
  modeling?: ProjectModeling;
}

export interface CloudProjectVersionListItem {
  version: number;
  contentHash: string;
  sourcePreview: string;
  createdAt: string;
  changeKind?: 'created' | 'model' | 'rename' | 'project' | 'duplicate';
}

export interface CloudProjectVersionContent extends CloudProjectVersionListItem {
  sourceCode: string;
  renderTarget?: string;
  files?: Record<string, string>;
  fileIds?: Record<string, string>;
  modeling?: ProjectModeling;
}

export interface CloudProjectStorageUsage {
  usedBytes: number;
  mysqlBytes: number;
  ossBytes: number;
  quotaBytes: number;
  remainingBytes: number;
  projectCount: number;
  objectCount: number;
  quotaOverrideBytes: number | null;
  quotaSource: 'user' | 'plan' | 'default';
  limitEnabled: boolean;
}

/** Shape returned by POST /api/project/create-with-source */
export interface CreateProjectWithSourceResponse {
  id: number;
  projectNo: string;
  clientSyncKey?: string | null;
  projectName: string;
  description: string;
  version: number;
  contentHash: string;
  updatedAt: string;
}

export interface CreateProjectWithSourceRequest {
  projectName: string;
  description?: string;
  clientSyncKey?: string;
  sourceCode?: string;
  renderTarget?: string;
  files?: Record<string, string>;
  fileIds?: Record<string, string>;
  modeling?: ProjectModeling;
}

export interface UpdateProjectSourceRequest {
  sourceCode?: string;
  baseVersion: number;
  /** Mandatory when submitting a modeling snapshot. */
  baseContentHash?: string;
  /** Replace for ordinary saves; append only at an explicit model-version boundary. */
  historyMode?: 'append' | 'replace';
  renderTarget?: string;
  files?: Record<string, string>;
  fileIds?: Record<string, string>;
  modeling?: ProjectModeling;
}

/** Conflict payload (HTTP 200 with business code 40901). */
export interface ConflictData {
  projectId: number;
  currentVersion: number;
  currentUpdatedAt: string;
  currentSourceCode: string;
  currentRenderTarget?: string;
  currentFiles?: Record<string, string>;
  currentFileIds?: Record<string, string>;
  currentContentHash?: string;
  currentModeling?: ProjectModeling;
}

/** Binding between an editor tab and a cloud project for sync purposes. */
export interface CloudProjectBinding {
  projectId: number;
  clientSyncKey?: string | null;
  projectName: string;
  description: string;
  /** Last version observed from the server. Used as baseVersion on next save. */
  version: number;
  contentHash: string;
  /** Hash of the last local project tree uploaded or pulled for this binding. */
  localContentHash?: string;
  /** Actual server modification time, separate from when this device fetched it. */
  updatedAt?: string;
  createdAt?: string;
  /** Epoch ms when the binding was last synced (created or saved). */
  syncedAt: number;
}
