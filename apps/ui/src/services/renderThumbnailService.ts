import { captureOffscreen } from './offscreenRenderer';
import type { RenderArtifact } from '../stores/renderArtifactStore';
import { getAuthSession } from '../stores/authStore';
import { createRandomId } from '../utils/randomId';

const THUMBNAIL_SIZE = 256;
const MAX_CACHED_THUMBNAILS = 64;
const THUMBNAIL_DATABASE_NAME = 'innocad-render-thumbnails';
// Version 1 may exist without a store if the database was opened manually in DevTools.
// Advancing the schema guarantees those empty databases receive the required store on upgrade.
const THUMBNAIL_DATABASE_VERSION = 2;
const THUMBNAIL_STORE_NAME = 'thumbnails';
const FILE_KEY_INDEX_NAME = 'fileKey';
const PERSISTED_THUMBNAILS_STORAGE_KEY = 'innocad-render-thumbnails-v2';
const LEGACY_PERSISTED_THUMBNAILS_STORAGE_KEY = 'innocad-render-thumbnails-v1';
const MAX_PERSISTED_THUMBNAILS = 64;
const MAX_PERSISTED_DATA_CHARS = 16_000_000;

const thumbnailCache = new Map<string, string>();
const pendingThumbnails = new Map<string, Promise<string>>();
const pendingPersistence = new Map<string, Promise<string | null>>();
let lastPersistedAt = 0;

interface LegacyPersistedRenderThumbnail {
  fileKey: string;
  sourceHash: string;
  dataUrl: string;
  updatedAt: number;
}

interface LegacyPersistedRenderThumbnailState {
  version: 2;
  entries: LegacyPersistedRenderThumbnail[];
}

interface PersistedRenderThumbnail {
  id: string;
  fileKey: string;
  sourceHash: string;
  dataUrl: string;
  updatedAt: number;
}

interface RenderThumbnailStorage {
  get(id: string): Promise<PersistedRenderThumbnail | undefined>;
  find(fileKey: string, sourceHash: string): Promise<PersistedRenderThumbnail | undefined>;
  findLatest(fileKey: string): Promise<PersistedRenderThumbnail | undefined>;
  put(record: PersistedRenderThumbnail): Promise<void>;
  replaceByFileKey(record: PersistedRenderThumbnail): Promise<void>;
  deleteByFileKey(fileKey: string): Promise<void>;
  clear(): Promise<void>;
}

export interface RenderThumbnailFileKeyOptions {
  projectRoot: string | null;
  fullPath: string;
  fileId: string;
}

export interface RenderThumbnailOptions {
  verticalFramingOffsetRatio?: number;
}

function requestPersistentStorage(): void {
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) return;
  void navigator.storage.persist().catch(() => false);
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Render thumbnail request failed'));
  });
}

function transactionComplete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('Render thumbnail transaction failed'));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('Render thumbnail transaction was aborted'));
  });
}

let databasePromise: Promise<IDBDatabase> | null = null;

function deleteThumbnailDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(THUMBNAIL_DATABASE_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () =>
      reject(request.error ?? new Error('Unable to repair render thumbnail storage'));
    request.onblocked = () => reject(new Error('Render thumbnail storage repair is blocked'));
  });
}

function openThumbnailDatabaseAttempt(repairedMissingStore: boolean): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(THUMBNAIL_DATABASE_NAME, THUMBNAIL_DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      const store = database.objectStoreNames.contains(THUMBNAIL_STORE_NAME)
        ? request.transaction!.objectStore(THUMBNAIL_STORE_NAME)
        : database.createObjectStore(THUMBNAIL_STORE_NAME, { keyPath: 'id' });
      if (!store.indexNames.contains(FILE_KEY_INDEX_NAME)) {
        store.createIndex(FILE_KEY_INDEX_NAME, 'fileKey', { unique: false });
      }
    };
    request.onsuccess = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(THUMBNAIL_STORE_NAME)) {
        database.close();
        if (repairedMissingStore) {
          reject(new Error('Render thumbnail storage is missing its object store'));
          return;
        }
        void deleteThumbnailDatabase()
          .then(() => openThumbnailDatabaseAttempt(true))
          .then(resolve, reject);
        return;
      }
      database.onversionchange = () => {
        database.close();
        databasePromise = null;
      };
      resolve(database);
    };
    request.onerror = () => {
      reject(request.error ?? new Error('Unable to open render thumbnail storage'));
    };
    request.onblocked = () => {
      reject(new Error('Render thumbnail storage upgrade is blocked'));
    };
  });
}

function openThumbnailDatabase(): Promise<IDBDatabase> {
  if (databasePromise) return databasePromise;

  databasePromise = openThumbnailDatabaseAttempt(false).catch((error) => {
    databasePromise = null;
    throw error;
  });
  return databasePromise;
}

class IndexedDbRenderThumbnailStorage implements RenderThumbnailStorage {
  async get(id: string): Promise<PersistedRenderThumbnail | undefined> {
    const database = await openThumbnailDatabase();
    const transaction = database.transaction(THUMBNAIL_STORE_NAME, 'readonly');
    const record = await requestResult(
      transaction.objectStore(THUMBNAIL_STORE_NAME).get(id) as IDBRequest<
        PersistedRenderThumbnail | undefined
      >
    );
    await transactionComplete(transaction);
    return record;
  }

  async find(fileKey: string, sourceHash: string): Promise<PersistedRenderThumbnail | undefined> {
    const database = await openThumbnailDatabase();
    const transaction = database.transaction(THUMBNAIL_STORE_NAME, 'readonly');
    const records = await requestResult(
      transaction
        .objectStore(THUMBNAIL_STORE_NAME)
        .index(FILE_KEY_INDEX_NAME)
        .getAll(fileKey) as IDBRequest<PersistedRenderThumbnail[]>
    );
    await transactionComplete(transaction);
    return records
      .filter((record) => record.sourceHash === sourceHash)
      .sort((left, right) => right.updatedAt - left.updatedAt)[0];
  }

  async findLatest(fileKey: string): Promise<PersistedRenderThumbnail | undefined> {
    const database = await openThumbnailDatabase();
    const transaction = database.transaction(THUMBNAIL_STORE_NAME, 'readonly');
    const records = await requestResult(
      transaction
        .objectStore(THUMBNAIL_STORE_NAME)
        .index(FILE_KEY_INDEX_NAME)
        .getAll(fileKey) as IDBRequest<PersistedRenderThumbnail[]>
    );
    await transactionComplete(transaction);
    return records.sort((left, right) => right.updatedAt - left.updatedAt)[0];
  }

  async put(record: PersistedRenderThumbnail): Promise<void> {
    requestPersistentStorage();
    const database = await openThumbnailDatabase();
    const transaction = database.transaction(THUMBNAIL_STORE_NAME, 'readwrite');
    transaction.objectStore(THUMBNAIL_STORE_NAME).put(record);
    await transactionComplete(transaction);
    await this.trimToLimits(record.id);
  }

  async replaceByFileKey(record: PersistedRenderThumbnail): Promise<void> {
    requestPersistentStorage();
    const database = await openThumbnailDatabase();
    const readTransaction = database.transaction(THUMBNAIL_STORE_NAME, 'readonly');
    const records = await requestResult(
      readTransaction
        .objectStore(THUMBNAIL_STORE_NAME)
        .index(FILE_KEY_INDEX_NAME)
        .getAll(record.fileKey) as IDBRequest<PersistedRenderThumbnail[]>
    );
    await transactionComplete(readTransaction);

    const writeTransaction = database.transaction(THUMBNAIL_STORE_NAME, 'readwrite');
    const store = writeTransaction.objectStore(THUMBNAIL_STORE_NAME);
    for (const existing of records) store.delete(existing.id);
    store.put(record);
    await transactionComplete(writeTransaction);
    await this.trimToLimits(record.id);
  }

  async deleteByFileKey(fileKey: string): Promise<void> {
    const database = await openThumbnailDatabase();
    const readTransaction = database.transaction(THUMBNAIL_STORE_NAME, 'readonly');
    const records = await requestResult(
      readTransaction
        .objectStore(THUMBNAIL_STORE_NAME)
        .index(FILE_KEY_INDEX_NAME)
        .getAll(fileKey) as IDBRequest<PersistedRenderThumbnail[]>
    );
    await transactionComplete(readTransaction);
    if (records.length === 0) return;

    const writeTransaction = database.transaction(THUMBNAIL_STORE_NAME, 'readwrite');
    const store = writeTransaction.objectStore(THUMBNAIL_STORE_NAME);
    for (const record of records) store.delete(record.id);
    await transactionComplete(writeTransaction);
  }

  async clear(): Promise<void> {
    const database = await openThumbnailDatabase();
    const transaction = database.transaction(THUMBNAIL_STORE_NAME, 'readwrite');
    transaction.objectStore(THUMBNAIL_STORE_NAME).clear();
    await transactionComplete(transaction);
  }

  private async trimToLimits(pinnedId: string): Promise<void> {
    const database = await openThumbnailDatabase();
    const readTransaction = database.transaction(THUMBNAIL_STORE_NAME, 'readonly');
    const records = await requestResult(
      readTransaction.objectStore(THUMBNAIL_STORE_NAME).getAll() as IDBRequest<
        PersistedRenderThumbnail[]
      >
    );
    await transactionComplete(readTransaction);

    const newestFirst = records.sort((left, right) => right.updatedAt - left.updatedAt);
    const retainedIds = new Set<string>([pinnedId]);
    let retainedDataChars =
      newestFirst.find((record) => record.id === pinnedId)?.dataUrl.length ?? 0;
    for (const record of newestFirst) {
      if (record.id === pinnedId) continue;
      if (retainedIds.size >= MAX_PERSISTED_THUMBNAILS) continue;
      if (retainedDataChars + record.dataUrl.length > MAX_PERSISTED_DATA_CHARS) continue;
      retainedIds.add(record.id);
      retainedDataChars += record.dataUrl.length;
    }

    const evicted = newestFirst.filter((record) => !retainedIds.has(record.id));
    if (evicted.length === 0) return;
    const writeTransaction = database.transaction(THUMBNAIL_STORE_NAME, 'readwrite');
    const store = writeTransaction.objectStore(THUMBNAIL_STORE_NAME);
    for (const record of evicted) store.delete(record.id);
    await transactionComplete(writeTransaction);
  }
}

const memoryRecords = new Map<string, PersistedRenderThumbnail>();
const memoryStorage: RenderThumbnailStorage = {
  async get(id) {
    return memoryRecords.get(id);
  },
  async find(fileKey, sourceHash) {
    return [...memoryRecords.values()]
      .filter((record) => record.fileKey === fileKey && record.sourceHash === sourceHash)
      .sort((left, right) => right.updatedAt - left.updatedAt)[0];
  },
  async findLatest(fileKey) {
    return [...memoryRecords.values()]
      .filter((record) => record.fileKey === fileKey)
      .sort((left, right) => right.updatedAt - left.updatedAt)[0];
  },
  async put(record) {
    memoryRecords.set(record.id, record);
    const newestFirst = [...memoryRecords.values()].sort(
      (left, right) => right.updatedAt - left.updatedAt
    );
    const retainedIds = new Set<string>([record.id]);
    let retainedDataChars = record.dataUrl.length;
    for (const candidate of newestFirst) {
      if (candidate.id === record.id) continue;
      if (retainedIds.size >= MAX_PERSISTED_THUMBNAILS) continue;
      if (retainedDataChars + candidate.dataUrl.length > MAX_PERSISTED_DATA_CHARS) continue;
      retainedIds.add(candidate.id);
      retainedDataChars += candidate.dataUrl.length;
    }
    for (const id of memoryRecords.keys()) {
      if (!retainedIds.has(id)) memoryRecords.delete(id);
    }
  },
  async replaceByFileKey(record) {
    for (const [id, existing] of memoryRecords) {
      if (existing.fileKey === record.fileKey) memoryRecords.delete(id);
    }
    await this.put(record);
  },
  async deleteByFileKey(fileKey) {
    for (const [id, record] of memoryRecords) {
      if (record.fileKey === fileKey) memoryRecords.delete(id);
    }
  },
  async clear() {
    memoryRecords.clear();
  },
};

function getThumbnailStorage(): RenderThumbnailStorage {
  return typeof indexedDB === 'undefined' ? memoryStorage : new IndexedDbRenderThumbnailStorage();
}

function isLegacyPersistedRenderThumbnail(value: unknown): value is LegacyPersistedRenderThumbnail {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<LegacyPersistedRenderThumbnail>;
  return (
    typeof candidate.fileKey === 'string' &&
    typeof candidate.sourceHash === 'string' &&
    typeof candidate.dataUrl === 'string' &&
    candidate.dataUrl.startsWith('data:image/') &&
    typeof candidate.updatedAt === 'number' &&
    Number.isFinite(candidate.updatedAt)
  );
}

function readLegacyPersistedThumbnails(): LegacyPersistedRenderThumbnail[] {
  if (typeof localStorage === 'undefined') return [];

  try {
    const raw = localStorage.getItem(PERSISTED_THUMBNAILS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Partial<LegacyPersistedRenderThumbnailState>;
    if (parsed.version !== 2 || !Array.isArray(parsed.entries)) return [];
    return parsed.entries.filter(isLegacyPersistedRenderThumbnail);
  } catch {
    return [];
  }
}

function writeLegacyPersistedThumbnails(entries: LegacyPersistedRenderThumbnail[]): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (entries.length === 0) {
      localStorage.removeItem(PERSISTED_THUMBNAILS_STORAGE_KEY);
    } else {
      localStorage.setItem(
        PERSISTED_THUMBNAILS_STORAGE_KEY,
        JSON.stringify({ version: 2, entries } satisfies LegacyPersistedRenderThumbnailState)
      );
    }
    localStorage.removeItem(LEGACY_PERSISTED_THUMBNAILS_STORAGE_KEY);
  } catch {
    // Legacy cleanup is best-effort; the database record is already durable.
  }
}

function rememberThumbnail(artifactId: string, dataUrl: string): string {
  thumbnailCache.delete(artifactId);
  thumbnailCache.set(artifactId, dataUrl);

  while (thumbnailCache.size > MAX_CACHED_THUMBNAILS) {
    const oldestArtifactId = thumbnailCache.keys().next().value;
    if (!oldestArtifactId) break;
    thumbnailCache.delete(oldestArtifactId);
  }

  return dataUrl;
}

async function svgPreviewToDataUrl(previewSrc: string): Promise<string> {
  if (previewSrc.startsWith('data:image/')) {
    return previewSrc;
  }

  const response = await fetch(previewSrc);
  if (!response.ok) {
    throw new Error(`Unable to load SVG preview (${response.status})`);
  }

  const svgMarkup = await response.text();
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
}

export function getCachedRenderThumbnail(artifactId: string): string | null {
  return thumbnailCache.get(artifactId) ?? null;
}

export function createRenderThumbnailFileKey({
  projectRoot,
  fullPath,
  fileId,
}: RenderThumbnailFileKeyOptions): string {
  return projectRoot ? `workspace:${projectRoot}\u0000${fullPath}` : `file:${fileId}`;
}

async function associateProjectThumbnail(
  projectFileId: string,
  databaseId: string,
  ownerId: string | null
): Promise<void> {
  if ((getAuthSession()?.user.userId ?? null) !== ownerId) return;
  // Admin and community reads need only the image cache, not editor recovery/AI stores.
  const { setProjectPreviewImageId } = await import('./localAutoSave');
  if ((getAuthSession()?.user.userId ?? null) === ownerId)
    setProjectPreviewImageId(projectFileId, databaseId);
}

export async function getPersistedRenderThumbnail(
  fileKey: string,
  sourceHash: string,
  databaseId: string | null = null,
  projectFileId?: string
): Promise<string | null> {
  const ownerId = getAuthSession()?.user.userId ?? null;
  const storage = getThumbnailStorage();
  try {
    const referenced = databaseId ? await storage.get(databaseId) : undefined;
    const record =
      referenced?.fileKey === fileKey && referenced.sourceHash === sourceHash
        ? referenced
        : await storage.find(fileKey, sourceHash);
    if (record) {
      if (projectFileId) await associateProjectThumbnail(projectFileId, record.id, ownerId);
      return record.dataUrl;
    }
  } catch (error) {
    console.warn('[renderThumbnailService] Failed to restore thumbnail database record:', error);
  }

  const legacy = readLegacyPersistedThumbnails().find(
    (entry) => entry.fileKey === fileKey && entry.sourceHash === sourceHash
  );
  if (!legacy) return null;
  await persistRenderThumbnail(
    fileKey,
    sourceHash,
    legacy.dataUrl,
    (getAuthSession()?.user.userId ?? null) === ownerId ? projectFileId : undefined
  );
  writeLegacyPersistedThumbnails(
    readLegacyPersistedThumbnails().filter((entry) => entry.fileKey !== fileKey)
  );
  return legacy.dataUrl;
}

export interface LatestPersistedRenderThumbnail {
  sourceHash: string;
  dataUrl: string;
}

export async function getLatestPersistedRenderThumbnail(
  fileKey: string
): Promise<LatestPersistedRenderThumbnail | null> {
  try {
    const record = await getThumbnailStorage().findLatest(fileKey);
    return record ? { sourceHash: record.sourceHash, dataUrl: record.dataUrl } : null;
  } catch (error) {
    console.warn('[renderThumbnailService] Failed to restore latest thumbnail record:', error);
    return null;
  }
}

export function persistRenderThumbnail(
  fileKey: string,
  sourceHash: string,
  dataUrl: string,
  projectFileId?: string
): Promise<string | null> {
  const ownerId = getAuthSession()?.user.userId ?? null;
  if (!dataUrl.startsWith('data:image/')) return Promise.resolve(null);
  const persistenceKey = `${fileKey}\u0000${sourceHash}`;
  const pending = pendingPersistence.get(persistenceKey);
  if (pending) return pending;

  const operation = (async () => {
    const storage = getThumbnailStorage();
    try {
      const existing = await storage.find(fileKey, sourceHash);
      lastPersistedAt = Math.max(Date.now(), lastPersistedAt + 1);
      const record: PersistedRenderThumbnail = {
        id: existing?.id ?? `render-thumbnail-${createRandomId()}`,
        fileKey,
        sourceHash,
        dataUrl,
        updatedAt: lastPersistedAt,
      };
      await storage.put(record);
      if (projectFileId) await associateProjectThumbnail(projectFileId, record.id, ownerId);
      writeLegacyPersistedThumbnails(
        readLegacyPersistedThumbnails().filter((entry) => entry.fileKey !== fileKey)
      );
      return record.id;
    } catch (error) {
      console.warn('[renderThumbnailService] Failed to persist thumbnail:', error);
      return null;
    }
  })().finally(() => {
    pendingPersistence.delete(persistenceKey);
  });

  pendingPersistence.set(persistenceKey, operation);
  return operation;
}

export function replacePersistedRenderThumbnail(
  fileKey: string,
  sourceHash: string,
  dataUrl: string
): Promise<string | null> {
  if (!dataUrl.startsWith('data:image/')) return Promise.resolve(null);
  const persistenceKey = `replace\u0000${fileKey}\u0000${sourceHash}`;
  const pending = pendingPersistence.get(persistenceKey);
  if (pending) return pending;

  const operation = (async () => {
    try {
      lastPersistedAt = Math.max(Date.now(), lastPersistedAt + 1);
      const record: PersistedRenderThumbnail = {
        id: `render-thumbnail-${createRandomId()}`,
        fileKey,
        sourceHash,
        dataUrl,
        updatedAt: lastPersistedAt,
      };
      await getThumbnailStorage().replaceByFileKey(record);
      return record.id;
    } catch (error) {
      console.warn('[renderThumbnailService] Failed to replace thumbnail:', error);
      return null;
    }
  })().finally(() => pendingPersistence.delete(persistenceKey));

  pendingPersistence.set(persistenceKey, operation);
  return operation;
}

export async function deletePersistedRenderThumbnail(fileKey: string): Promise<void> {
  try {
    await getThumbnailStorage().deleteByFileKey(fileKey);
  } catch (error) {
    console.warn('[renderThumbnailService] Failed to delete persisted thumbnail:', error);
  }
  writeLegacyPersistedThumbnails(
    readLegacyPersistedThumbnails().filter((entry) => entry.fileKey !== fileKey)
  );
}

export function getOrCreateRenderThumbnail(
  artifact: RenderArtifact,
  options: RenderThumbnailOptions = {}
): Promise<string> {
  const cachedThumbnail = getCachedRenderThumbnail(artifact.artifactId);
  if (cachedThumbnail) {
    return Promise.resolve(cachedThumbnail);
  }

  const pendingThumbnail = pendingThumbnails.get(artifact.artifactId);
  if (pendingThumbnail) {
    return pendingThumbnail;
  }

  const thumbnailPromise =
    artifact.previewKind === 'svg'
      ? svgPreviewToDataUrl(artifact.previewSrc)
      : captureOffscreen(artifact.previewSrc, {
          view: 'isometric',
          width: THUMBNAIL_SIZE,
          height: THUMBNAIL_SIZE,
          sceneStyle: artifact.sceneStyle,
          useModelColors: artifact.useModelColors,
          showAxesOverlay: false,
          ...(options.verticalFramingOffsetRatio !== undefined
            ? { verticalFramingOffsetRatio: options.verticalFramingOffsetRatio }
            : {}),
        });

  const cachedPromise = thumbnailPromise
    .then((dataUrl) => rememberThumbnail(artifact.artifactId, dataUrl))
    .finally(() => {
      pendingThumbnails.delete(artifact.artifactId);
    });

  pendingThumbnails.set(artifact.artifactId, cachedPromise);
  return cachedPromise;
}

export function __resetRenderThumbnailCacheForTests(): void {
  thumbnailCache.clear();
  pendingThumbnails.clear();
  pendingPersistence.clear();
  lastPersistedAt = 0;
}

export async function __resetPersistedRenderThumbnailsForTests(): Promise<void> {
  await memoryStorage.clear();
  if (typeof indexedDB !== 'undefined') {
    try {
      await getThumbnailStorage().clear();
    } catch {
      // Tests without a working IndexedDB implementation still use the memory store.
    }
  }
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem(PERSISTED_THUMBNAILS_STORAGE_KEY);
    localStorage.removeItem(LEGACY_PERSISTED_THUMBNAILS_STORAGE_KEY);
  }
}
