import { withoutDeletedProjects } from './projectLifecycle';
import { computeAutoSaveContentHash } from './projectContentHash';
export { computeAutoSaveContentHash } from './projectContentHash';
/**
 * Local auto-save service for SCAD project files.
 *
 * Project files are serialized to recovery storage (IndexedDB behind a synchronous
 * in-memory mirror, see recoveryStorage.ts) so unauthenticated workspaces survive
 * refreshes and authenticated cloud writes retain a recovery fallback.
 */

import { createRandomId } from '../utils/randomId';
import { getAuthSession } from '../stores/authStore';
import {
  recoveryStorage,
  readPersistedRecoveryEntries,
  replaceRecoveryEntriesDurably,
} from './recoveryStorage';
import { validateCloudModelingTree } from './cloudModelingContract';
import { assertModelingMutation, type ModelingMutationLease } from './modeling/mutation';

const LEGACY_AUTOSAVE_KEY_PREFIX = 'innocad-autosave-';
const LEGACY_AUTOSAVE_INDEX_KEY = 'innocad-autosave-index';
const AUTOSAVE_KEY_PREFIX = 'innocad-autosave-v2:';
const AUTOSAVE_INDEX_KEY_PREFIX = 'innocad-autosave-index-v2:';
const pendingPreviewImageIds = new Map<string, Map<string, string>>();

export interface AutoSavePayload {
  workspaceName: string;
  clientSyncKey: string;
  files: Record<string, string>;
  fileIds: Record<string, string>;
  /** IndexedDB render-thumbnail record IDs, keyed by stable project file ID. */
  previewImageIds?: Record<string, string>;
  /** Last workspace tree successfully reconciled with cloud; retained across failed retries. */
  cloudBaselineFiles?: Record<string, string>;
  cloudBaselineFileIds?: Record<string, string>;
  renderTarget: string | null;
  contentHash: string;
  updatedAt: number;
  savedAt: number;
}

/** Exact source/index values retained by a full-project installation journal. */
export interface AutoSaveRecoverySnapshot {
  ownerId: string;
  tabId: string;
  raw: string | null;
  indexRaw: string | null;
}

function assertRecoveryOwner(snapshot: Pick<AutoSaveRecoverySnapshot, 'ownerId' | 'tabId'>) {
  if (!snapshot.ownerId || snapshot.ownerId !== getAuthSession()?.user.userId)
    throw new Error('源码恢复账户已变化');
  if (!snapshot.tabId || snapshot.tabId.length > 512) throw new Error('源码恢复标签身份无效');
}

function parseRecoveryIndex(raw: string | null): string[] {
  const index: unknown = raw === null ? [] : JSON.parse(raw);
  if (
    !Array.isArray(index) ||
    index.length > 4096 ||
    index.some((id) => typeof id !== 'string' || !id || id.length > 512) ||
    new Set(index).size !== index.length
  )
    throw new Error('源码恢复索引已损坏');
  return index;
}

export function validateAutoSaveRecoverySnapshot(snapshot: AutoSaveRecoverySnapshot): void {
  if (
    !snapshot ||
    typeof snapshot.ownerId !== 'string' ||
    !snapshot.ownerId ||
    typeof snapshot.tabId !== 'string' ||
    !snapshot.tabId ||
    snapshot.tabId.length > 512 ||
    (snapshot.raw !== null && typeof snapshot.raw !== 'string') ||
    (snapshot.indexRaw !== null && typeof snapshot.indexRaw !== 'string')
  )
    throw new Error('源码恢复目标无效');
  parseAutoSaveRecoveryPayload(snapshot.raw);
  const index = parseRecoveryIndex(snapshot.indexRaw);
  if (snapshot.raw !== null && !index.includes(snapshot.tabId))
    throw new Error('源码快照缺少恢复索引');
}

/** No legacy normalization or generated file identities: recovery must verify exact source IDs. */
export function parseAutoSaveRecoveryPayload(raw: string | null): AutoSavePayload | null {
  if (raw === null) return null;
  if (raw.length > 20 * 1024 * 1024) throw new Error('源码恢复快照超过限制');
  const payload = JSON.parse(raw) as AutoSavePayload;
  if (
    !payload ||
    typeof payload.workspaceName !== 'string' ||
    typeof payload.clientSyncKey !== 'string' ||
    !payload.clientSyncKey ||
    typeof payload.contentHash !== 'string' ||
    !Number.isFinite(payload.savedAt) ||
    !Number.isFinite(payload.updatedAt) ||
    typeof payload.renderTarget !== 'string'
  )
    throw new Error('源码恢复快照无效');
  validateCloudModelingTree(
    { files: payload.files, fileIds: payload.fileIds, renderTarget: payload.renderTarget },
    { schemaVersion: 1, files: {} }
  );
  return payload;
}

/** Read committed IndexedDB source, never the optimistic auto-save mirror. */
export async function readAutoSaveRecoverySnapshot(
  ownerId: string,
  tabId: string
): Promise<AutoSaveRecoverySnapshot> {
  const identity = { ownerId, tabId };
  assertRecoveryOwner(identity);
  const key = autoSaveStorageKeyForOwner(ownerId, tabId),
    indexKey = autoSaveIndexKeyForOwner(ownerId);
  const entries = await readPersistedRecoveryEntries([key, indexKey]);
  assertRecoveryOwner(identity);
  const snapshot = {
    ...identity,
    raw: entries.get(key) ?? null,
    indexRaw: entries.get(indexKey) ?? null,
  };
  validateAutoSaveRecoverySnapshot(snapshot);
  return snapshot;
}

/** Atomically install source plus its startup index; preserve unrelated recovery tabs. */
export function buildAutoSaveRecoverySnapshot(
  expected: AutoSaveRecoverySnapshot,
  payload: AutoSavePayload
): AutoSaveRecoverySnapshot {
  const frozen = { ...expected },
    raw = JSON.stringify(payload);
  parseAutoSaveRecoveryPayload(raw);
  validateAutoSaveRecoverySnapshot(frozen);
  const index = parseRecoveryIndex(frozen.indexRaw);
  if (!index.includes(frozen.tabId)) index.push(frozen.tabId);
  const next = { ...frozen, raw, indexRaw: JSON.stringify(index) };
  return next;
}

/** Exact pair replacement supports both installation and rollback to a missing snapshot. */
export async function replaceExactAutoSaveRecoverySnapshot(
  expected: AutoSaveRecoverySnapshot,
  desired: AutoSaveRecoverySnapshot,
  lease: ModelingMutationLease
): Promise<void> {
  const frozen = { ...expected },
    next = { ...desired };
  validateAutoSaveRecoverySnapshot(frozen);
  validateAutoSaveRecoverySnapshot(next);
  if (frozen.ownerId !== next.ownerId || frozen.tabId !== next.tabId)
    throw new Error('源码恢复目标身份不一致');
  const check = () => {
    assertModelingMutation(lease);
    assertRecoveryOwner(frozen);
    if (!lease.crossContext) throw new Error('完整源码恢复需要跨标签页存储锁');
  };
  check();
  await replaceRecoveryEntriesDurably(
    [
      {
        key: autoSaveStorageKeyForOwner(frozen.ownerId, frozen.tabId),
        expected: frozen.raw,
        next: next.raw,
      },
      {
        key: autoSaveIndexKeyForOwner(frozen.ownerId),
        expected: frozen.indexRaw,
        next: next.indexRaw,
      },
    ],
    check
  );
  check();
}

export async function replaceAutoSaveRecoverySnapshot(
  expected: AutoSaveRecoverySnapshot,
  payload: AutoSavePayload,
  lease: ModelingMutationLease
): Promise<AutoSaveRecoverySnapshot> {
  const next = buildAutoSaveRecoverySnapshot(expected, payload);
  await replaceExactAutoSaveRecoverySnapshot(expected, next, lease);
  return next;
}

interface BuildAutoSavePayloadInput {
  workspaceName: string;
  files: Record<string, string>;
  fileIds?: Record<string, string>;
  renderTarget: string | null;
  savedAt: number;
  existing: AutoSavePayload | null;
}

interface LegacyAutoSavePayload extends Partial<AutoSavePayload> {
  files?: Record<string, string>;
  fileIds?: Record<string, string>;
  renderTarget?: string | null;
  savedAt?: number;
}

function currentOwnerKey(): string {
  return getAuthSession()?.user.userId ?? 'anonymous';
}

function autoSaveIndexKey(): string {
  return autoSaveIndexKeyForOwner(currentOwnerKey());
}

function autoSaveStorageKey(tabId: string): string {
  return autoSaveStorageKeyForOwner(currentOwnerKey(), tabId);
}

function autoSaveIndexKeyForOwner(ownerKey: string): string {
  return `${AUTOSAVE_INDEX_KEY_PREFIX}${ownerKey}`;
}

function autoSaveStorageKeyForOwner(ownerKey: string, tabId: string): string {
  return `${AUTOSAVE_KEY_PREFIX}${ownerKey}:${encodeURIComponent(tabId)}`;
}

function currentPreviewImageIds(): Map<string, string> {
  const ownerKey = currentOwnerKey();
  const existing = pendingPreviewImageIds.get(ownerKey);
  if (existing) return existing;
  const created = new Map<string, string>();
  pendingPreviewImageIds.set(ownerKey, created);
  return created;
}

/**
 * Move the old browser-wide recovery snapshot into the anonymous recovery scope.
 * Those snapshots have no trustworthy owner field, so assigning them to whichever
 * authenticated account happens to load first would preserve the original leak.
 */
function migrateLegacyAutoSaveScope(): void {
  const rawLegacyIndex = recoveryStorage.getItem(LEGACY_AUTOSAVE_INDEX_KEY);
  if (!rawLegacyIndex) return;

  try {
    const parsed = JSON.parse(rawLegacyIndex) as unknown;
    const legacyTabIds = Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === 'string')
      : [];
    const migrationOwnerKey = 'anonymous';
    const scopedIndexKey = autoSaveIndexKeyForOwner(migrationOwnerKey);
    const scopedIndexRaw = recoveryStorage.getItem(scopedIndexKey);
    const scopedIndexParsed = scopedIndexRaw ? (JSON.parse(scopedIndexRaw) as unknown) : [];
    const scopedTabIds = Array.isArray(scopedIndexParsed)
      ? scopedIndexParsed.filter((value): value is string => typeof value === 'string')
      : [];

    for (const tabId of legacyTabIds) {
      const legacyKey = LEGACY_AUTOSAVE_KEY_PREFIX + tabId;
      const payload = recoveryStorage.getItem(legacyKey);
      const scopedStorageKey = autoSaveStorageKeyForOwner(migrationOwnerKey, tabId);
      if (payload !== null && recoveryStorage.getItem(scopedStorageKey) === null) {
        recoveryStorage.setItem(scopedStorageKey, payload);
      }
      recoveryStorage.removeItem(legacyKey);
    }
    recoveryStorage.setItem(
      scopedIndexKey,
      JSON.stringify([...new Set([...scopedTabIds, ...legacyTabIds])])
    );
    recoveryStorage.removeItem(LEGACY_AUTOSAVE_INDEX_KEY);
  } catch (error) {
    console.warn('[localAutoSave] Failed to migrate legacy browser recovery:', error);
  }
}

export function generateClientSyncKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sync-${Math.random().toString(36).slice(2, 12)}`;
}

function normalizeFileIds(
  files: Record<string, string>,
  fileIds?: Record<string, string>,
  fallbackFileIds?: Record<string, string>
): Record<string, string> {
  return Object.fromEntries(
    Object.keys(files).map((path) => {
      const candidate = fileIds?.[path]?.trim() || fallbackFileIds?.[path]?.trim();
      return [path, candidate || createRandomId()];
    })
  );
}

function normalizePreviewImageIds(
  fileIds: Record<string, string>,
  previewImageIds?: Record<string, string>
): Record<string, string> | undefined {
  const pendingForOwner = currentPreviewImageIds();
  const entries = Object.values(fileIds).flatMap((fileId) => {
    const candidate = pendingForOwner.get(fileId) ?? previewImageIds?.[fileId]?.trim();
    return candidate ? [[fileId, candidate] as const] : [];
  });
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

export function buildAutoSavePayload(input: BuildAutoSavePayloadInput): AutoSavePayload {
  const fileIds = normalizeFileIds(input.files, input.fileIds, input.existing?.fileIds);
  return {
    workspaceName: input.workspaceName.trim() || input.renderTarget || 'main.scad',
    clientSyncKey: input.existing?.clientSyncKey || generateClientSyncKey(),
    files: input.files,
    fileIds,
    previewImageIds: normalizePreviewImageIds(fileIds, input.existing?.previewImageIds),
    cloudBaselineFiles: input.existing?.cloudBaselineFiles,
    cloudBaselineFileIds: input.existing?.cloudBaselineFileIds,
    renderTarget: input.renderTarget,
    contentHash: computeAutoSaveContentHash(input.files, input.renderTarget),
    updatedAt: input.savedAt,
    savedAt: input.savedAt,
  };
}

function normalizeLoadedPayload(raw: LegacyAutoSavePayload): AutoSavePayload | null {
  if (!raw.files || typeof raw.files !== 'object') return null;

  const files = raw.files;
  const renderTarget = raw.renderTarget ?? null;
  const savedAt = typeof raw.savedAt === 'number' ? raw.savedAt : Date.now();

  const fileIds = normalizeFileIds(files, raw.fileIds);
  return {
    workspaceName:
      raw.workspaceName?.trim() || renderTarget || Object.keys(files)[0] || 'main.scad',
    clientSyncKey: raw.clientSyncKey?.trim() || generateClientSyncKey(),
    files,
    fileIds,
    previewImageIds: normalizePreviewImageIds(
      fileIds,
      raw.previewImageIds && typeof raw.previewImageIds === 'object'
        ? raw.previewImageIds
        : undefined
    ),
    cloudBaselineFiles:
      raw.cloudBaselineFiles && typeof raw.cloudBaselineFiles === 'object'
        ? raw.cloudBaselineFiles
        : undefined,
    cloudBaselineFileIds:
      raw.cloudBaselineFileIds && typeof raw.cloudBaselineFileIds === 'object'
        ? raw.cloudBaselineFileIds
        : undefined,
    renderTarget,
    contentHash: raw.contentHash?.trim() || computeAutoSaveContentHash(files, renderTarget),
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : savedAt,
    savedAt,
  };
}

function filterDeletedAutoSave(payload: AutoSavePayload): AutoSavePayload {
  const filtered = withoutDeletedProjects(payload);
  const baseline =
    payload.cloudBaselineFiles && payload.cloudBaselineFileIds
      ? withoutDeletedProjects({
          files: payload.cloudBaselineFiles,
          fileIds: payload.cloudBaselineFileIds,
          renderTarget: null,
        })
      : null;
  return {
    ...filtered,
    ...(baseline
      ? { cloudBaselineFiles: baseline.files, cloudBaselineFileIds: baseline.fileIds }
      : {}),
    contentHash:
      filtered === payload
        ? payload.contentHash
        : computeAutoSaveContentHash(filtered.files, filtered.renderTarget),
  };
}

/** Save project files to local recovery storage for a given tab. */
export function saveToLocalStorage(tabId: string, payload: AutoSavePayload): void {
  payload = filterDeletedAutoSave(payload);
  try {
    migrateLegacyAutoSaveScope();
    const key = autoSaveStorageKey(tabId);
    recoveryStorage.setItem(key, JSON.stringify(payload));
    // Maintain an index of auto-saved tabs for recovery on startup
    const index = getAutoSaveIndex();
    if (!index.includes(tabId)) {
      index.push(tabId);
      recoveryStorage.setItem(autoSaveIndexKey(), JSON.stringify(index));
    }
  } catch (e) {
    // Only reachable in localStorage pass-through mode (IndexedDB unavailable), e.g. quota exceeded.
    console.warn('[localAutoSave] Failed to save local recovery snapshot:', e);
  }
}

/** Load auto-saved project files from local recovery storage for a given tab. */
export function loadFromLocalStorage(tabId: string): AutoSavePayload | null {
  try {
    migrateLegacyAutoSaveScope();
    let raw = recoveryStorage.getItem(autoSaveStorageKey(tabId));
    if (!raw) {
      const legacyKey = LEGACY_AUTOSAVE_KEY_PREFIX + tabId;
      raw = recoveryStorage.getItem(legacyKey);
      if (raw) {
        const anonymousStorageKey = autoSaveStorageKeyForOwner('anonymous', tabId);
        recoveryStorage.setItem(anonymousStorageKey, raw);
        const anonymousIndexKey = autoSaveIndexKeyForOwner('anonymous');
        const parsedIndex = JSON.parse(
          recoveryStorage.getItem(anonymousIndexKey) ?? '[]'
        ) as unknown;
        const index = Array.isArray(parsedIndex)
          ? parsedIndex.filter((value): value is string => typeof value === 'string')
          : [];
        if (!index.includes(tabId)) {
          recoveryStorage.setItem(anonymousIndexKey, JSON.stringify([...index, tabId]));
        }
        recoveryStorage.removeItem(legacyKey);
        if (currentOwnerKey() !== 'anonymous') return null;
      }
    }
    if (!raw) return null;
    const normalized = normalizeLoadedPayload(JSON.parse(raw) as LegacyAutoSavePayload);
    if (!normalized) return null;
    return filterDeletedAutoSave(normalized);
  } catch {
    return null;
  }
}

/** Remove auto-save data for a given tab. */
export function clearLocalStorage(tabId: string): void {
  migrateLegacyAutoSaveScope();
  recoveryStorage.removeItem(autoSaveStorageKey(tabId));
  const index = getAutoSaveIndex().filter((id) => id !== tabId);
  recoveryStorage.setItem(autoSaveIndexKey(), JSON.stringify(index));
}

/**
 * Remove a deleted project entry from every browser recovery snapshot.
 *
 * Cloud deletion and the live project-store update are asynchronous, so the
 * recovery copy must be corrected explicitly instead of waiting for the next
 * auto-save. The previous cloud baseline remains intact so a later sync can
 * still recognize and confirm the remote deletion.
 */
export function removeProjectFromLocalAutoSave(
  projectFileId: string,
  options: { removeFromCloudBaseline?: boolean } = {}
): string[] {
  if (!projectFileId.trim()) return [];

  currentPreviewImageIds().delete(projectFileId);
  const removedPaths = new Set<string>();
  for (const tabId of [...getAutoSaveIndex()]) {
    const payload = loadFromLocalStorage(tabId);
    if (!payload) continue;

    const projectPaths = Object.entries(payload.fileIds)
      .filter(([, fileId]) => fileId === projectFileId)
      .map(([path]) => path);
    const previewImageIds = { ...payload.previewImageIds };
    delete previewImageIds[projectFileId];

    if (projectPaths.length === 0) {
      if (payload.previewImageIds?.[projectFileId]) {
        saveToLocalStorage(tabId, {
          ...payload,
          previewImageIds: Object.keys(previewImageIds).length > 0 ? previewImageIds : undefined,
        });
      }
      continue;
    }

    const files = { ...payload.files };
    const fileIds = { ...payload.fileIds };
    for (const path of projectPaths) {
      removedPaths.add(path);
      delete files[path];
      delete fileIds[path];
    }

    if (Object.keys(files).length === 0) {
      clearLocalStorage(tabId);
      continue;
    }

    const renderTarget =
      payload.renderTarget && files[payload.renderTarget] !== undefined
        ? payload.renderTarget
        : (Object.keys(files).find((path) => path.toLowerCase().endsWith('.scad')) ??
          Object.keys(files)[0] ??
          null);
    const savedAt = Date.now();
    const cloudBaselineFiles = { ...payload.cloudBaselineFiles };
    const cloudBaselineFileIds = { ...payload.cloudBaselineFileIds };
    if (options.removeFromCloudBaseline) {
      for (const [path, fileId] of Object.entries(cloudBaselineFileIds)) {
        if (fileId !== projectFileId) continue;
        delete cloudBaselineFiles[path];
        delete cloudBaselineFileIds[path];
      }
    }
    saveToLocalStorage(tabId, {
      ...payload,
      workspaceName:
        files[payload.workspaceName] !== undefined
          ? payload.workspaceName
          : (renderTarget ?? 'main.scad'),
      files,
      fileIds,
      previewImageIds: Object.keys(previewImageIds).length > 0 ? previewImageIds : undefined,
      cloudBaselineFiles: options.removeFromCloudBaseline
        ? cloudBaselineFiles
        : payload.cloudBaselineFiles,
      cloudBaselineFileIds: options.removeFromCloudBaseline
        ? cloudBaselineFileIds
        : payload.cloudBaselineFileIds,
      renderTarget,
      contentHash: computeAutoSaveContentHash(files, renderTarget),
      updatedAt: savedAt,
      savedAt,
    });
  }

  return [...removedPaths];
}

/** Get all tab IDs that have auto-saved data. */
export function getAutoSaveIndex(): string[] {
  try {
    migrateLegacyAutoSaveScope();
    const raw = recoveryStorage.getItem(autoSaveIndexKey());
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Check if any tab has auto-saved data available for recovery. */
export function hasAutoSavedData(): boolean {
  return getAutoSaveIndex().length > 0;
}

/**
 * Collect all auto-saved payloads (for recovery on startup).
 * Returns entries with their tab IDs for restoration.
 */
export function loadAllAutoSaved(): Array<{ tabId: string; payload: AutoSavePayload }> {
  const results: Array<{ tabId: string; payload: AutoSavePayload }> = [];
  for (const tabId of getAutoSaveIndex()) {
    const payload = loadFromLocalStorage(tabId);
    if (payload) {
      results.push({ tabId, payload });
    }
  }
  return results;
}

/** Return the local-database preview record associated with a stable project file ID. */
export function getProjectPreviewImageId(projectFileId: string): string | null {
  const pendingForOwner = currentPreviewImageIds();
  const pending = pendingForOwner.get(projectFileId);
  if (pending) return pending;

  for (const tabId of getAutoSaveIndex()) {
    const candidate = loadFromLocalStorage(tabId)?.previewImageIds?.[projectFileId];
    if (candidate) {
      pendingForOwner.set(projectFileId, candidate);
      return candidate;
    }
  }
  return null;
}

/**
 * Attach a committed IndexedDB preview record to every local project snapshot that owns the file.
 * The in-memory entry also lets the next auto-save carry the reference if rendering wins the
 * initial project-save race.
 */
export function setProjectPreviewImageId(projectFileId: string, previewImageId: string): void {
  if (!projectFileId.trim() || !previewImageId.trim()) return;
  currentPreviewImageIds().set(projectFileId, previewImageId);

  for (const tabId of getAutoSaveIndex()) {
    const payload = loadFromLocalStorage(tabId);
    if (!payload || !Object.values(payload.fileIds).includes(projectFileId)) continue;
    saveToLocalStorage(tabId, {
      ...payload,
      previewImageIds: {
        ...payload.previewImageIds,
        [projectFileId]: previewImageId,
      },
    });
  }
}

/** Remove a deleted project's preview reference from local recovery snapshots. */
export function removeProjectPreviewImageId(projectFileId: string): void {
  currentPreviewImageIds().delete(projectFileId);

  for (const tabId of getAutoSaveIndex()) {
    const payload = loadFromLocalStorage(tabId);
    if (!payload?.previewImageIds?.[projectFileId]) continue;
    const previewImageIds = { ...payload.previewImageIds };
    delete previewImageIds[projectFileId];
    saveToLocalStorage(tabId, {
      ...payload,
      previewImageIds: Object.keys(previewImageIds).length > 0 ? previewImageIds : undefined,
    });
  }
}

export function __resetProjectPreviewImageIdsForTests(): void {
  pendingPreviewImageIds.clear();
}
