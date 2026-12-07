import type { SaveAiConversationPayload } from '@ui/types/aiConversation';

const DATABASE_NAME = 'innocad-ai-conversation-sync';
const DATABASE_VERSION = 1;
const STORE_NAME = 'pending-conversations';

export interface PendingAiConversationRecord {
  key: string;
  conversationId: string;
  ownerUserId: string | null;
  payload: SaveAiConversationPayload;
  fingerprint: string;
  revision: number;
  updatedAt: number;
  attemptCount: number;
  nextRetryAt: number | null;
  blocked: boolean;
  lastError: string | null;
  sizeLimitRecoveryAttempted?: boolean;
}

export interface PendingAiConversationFailure {
  attemptCount: number;
  nextRetryAt: number | null;
  blocked: boolean;
  lastError: string | null;
  sizeLimitRecoveryAttempted?: boolean;
}

export interface AiConversationQueueStorage {
  putLatest(
    record: Omit<
      PendingAiConversationRecord,
      'key' | 'revision' | 'attemptCount' | 'nextRetryAt' | 'blocked' | 'lastError'
    >,
    resume: boolean
  ): Promise<PendingAiConversationRecord>;
  list(ownerUserId: string): Promise<PendingAiConversationRecord[]>;
  claimAnonymous(ownerUserId: string, conversationIds?: ReadonlySet<string>): Promise<void>;
  updateFailure(
    key: string,
    revision: number,
    failure: PendingAiConversationFailure
  ): Promise<void>;
  rebaseNewer(
    key: string,
    uploadedRevision: number,
    baseRevision: number
  ): Promise<PendingAiConversationRecord | null>;
  remove(key: string, revision: number): Promise<boolean>;
  resetFailures(ownerUserId: string): Promise<void>;
  deleteConversation(conversationId: string, ownerUserId: string | null): Promise<void>;
  clear(): Promise<void>;
}

export class MemoryAiConversationQueueStorage implements AiConversationQueueStorage {
  private readonly records = new Map<string, PendingAiConversationRecord>();

  async putLatest(
    input: Omit<
      PendingAiConversationRecord,
      'key' | 'revision' | 'attemptCount' | 'nextRetryAt' | 'blocked' | 'lastError'
    >,
    resume: boolean
  ): Promise<PendingAiConversationRecord> {
    const key = recordKey(input.ownerUserId, input.conversationId);
    const existing = this.records.get(key);
    const payloadChanged = existing?.fingerprint !== input.fingerprint;
    const next: PendingAiConversationRecord = {
      key,
      ...input,
      revision: payloadChanged ? (existing?.revision ?? 0) + 1 : (existing?.revision ?? 1),
      updatedAt: payloadChanged || !existing ? input.updatedAt : existing.updatedAt,
      attemptCount: payloadChanged || resume ? 0 : (existing?.attemptCount ?? 0),
      nextRetryAt: payloadChanged || resume ? null : (existing?.nextRetryAt ?? null),
      blocked: payloadChanged || resume ? false : (existing?.blocked ?? false),
      lastError: payloadChanged || resume ? null : (existing?.lastError ?? null),
      sizeLimitRecoveryAttempted: existing?.sizeLimitRecoveryAttempted ?? false,
    };
    this.records.set(key, next);
    return next;
  }

  async list(ownerUserId: string): Promise<PendingAiConversationRecord[]> {
    return [...this.records.values()]
      .filter((record) => record.ownerUserId === ownerUserId)
      .sort((left, right) => left.updatedAt - right.updatedAt);
  }

  async claimAnonymous(ownerUserId: string, conversationIds?: ReadonlySet<string>): Promise<void> {
    for (const anonymous of [...this.records.values()]) {
      if (anonymous.ownerUserId !== null) continue;
      if (conversationIds && !conversationIds.has(anonymous.conversationId)) continue;
      const key = recordKey(ownerUserId, anonymous.conversationId);
      const existing = this.records.get(key);
      const source = !existing || anonymous.updatedAt >= existing.updatedAt ? anonymous : existing;
      this.records.set(key, {
        ...source,
        key,
        ownerUserId,
        revision: Math.max(anonymous.revision, existing?.revision ?? 0) + 1,
        attemptCount: 0,
        nextRetryAt: null,
        blocked: false,
        lastError: null,
      });
      this.records.delete(anonymous.key);
    }
  }

  async updateFailure(
    key: string,
    revision: number,
    failure: PendingAiConversationFailure
  ): Promise<void> {
    const existing = this.records.get(key);
    if (existing?.revision === revision) this.records.set(key, { ...existing, ...failure });
  }

  async rebaseNewer(
    key: string,
    uploadedRevision: number,
    baseRevision: number
  ): Promise<PendingAiConversationRecord | null> {
    const existing = this.records.get(key);
    if (!existing || existing.revision <= uploadedRevision) return null;
    const rebased = {
      ...existing,
      payload: {
        ...existing.payload,
        baseRevision: Math.max(existing.payload.baseRevision ?? 0, baseRevision),
      },
    };
    this.records.set(key, rebased);
    return rebased;
  }

  async remove(key: string, revision: number): Promise<boolean> {
    if (this.records.get(key)?.revision !== revision) return false;
    this.records.delete(key);
    return true;
  }

  async resetFailures(ownerUserId: string): Promise<void> {
    for (const [key, record] of this.records) {
      if (record.ownerUserId !== ownerUserId) continue;
      this.records.set(key, {
        ...record,
        attemptCount: 0,
        nextRetryAt: null,
        blocked: false,
        lastError: null,
      });
    }
  }

  async deleteConversation(conversationId: string, ownerUserId: string | null): Promise<void> {
    this.records.delete(recordKey(ownerUserId, conversationId));
  }

  async clear(): Promise<void> {
    this.records.clear();
  }
}

let storageOverride: AiConversationQueueStorage | null | undefined;
let databasePromise: Promise<IDBDatabase> | null = null;

function ownerKey(ownerUserId: string | null): string {
  return ownerUserId === null ? 'anonymous' : `user:${ownerUserId}`;
}

function recordKey(ownerUserId: string | null, conversationId: string): string {
  return `${ownerKey(ownerUserId)}:${encodeURIComponent(conversationId)}`;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

function transactionComplete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('IndexedDB transaction failed'));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('IndexedDB transaction aborted'));
  });
}

function openDatabase(): Promise<IDBDatabase> {
  if (databasePromise) return databasePromise;
  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Unable to open conversation queue'));
  });
  return databasePromise;
}

class IndexedDbAiConversationQueueStorage implements AiConversationQueueStorage {
  async putLatest(
    input: Omit<
      PendingAiConversationRecord,
      'key' | 'revision' | 'attemptCount' | 'nextRetryAt' | 'blocked' | 'lastError'
    >,
    resume: boolean
  ): Promise<PendingAiConversationRecord> {
    const database = await openDatabase();
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const key = recordKey(input.ownerUserId, input.conversationId);
    const existing = await requestResult(
      store.get(key) as IDBRequest<PendingAiConversationRecord | undefined>
    );
    const payloadChanged = existing?.fingerprint !== input.fingerprint;
    const next: PendingAiConversationRecord = {
      key,
      conversationId: input.conversationId,
      ownerUserId: input.ownerUserId,
      payload: input.payload,
      fingerprint: input.fingerprint,
      revision: payloadChanged ? (existing?.revision ?? 0) + 1 : (existing?.revision ?? 1),
      updatedAt: payloadChanged || !existing ? input.updatedAt : existing.updatedAt,
      attemptCount: payloadChanged || resume ? 0 : (existing?.attemptCount ?? 0),
      nextRetryAt: payloadChanged || resume ? null : (existing?.nextRetryAt ?? null),
      blocked: payloadChanged || resume ? false : (existing?.blocked ?? false),
      lastError: payloadChanged || resume ? null : (existing?.lastError ?? null),
      sizeLimitRecoveryAttempted: existing?.sizeLimitRecoveryAttempted ?? false,
    };
    store.put(next);
    await transactionComplete(transaction);
    return next;
  }

  async list(ownerUserId: string): Promise<PendingAiConversationRecord[]> {
    const database = await openDatabase();
    const transaction = database.transaction(STORE_NAME, 'readonly');
    const records = await requestResult(
      transaction.objectStore(STORE_NAME).getAll() as IDBRequest<PendingAiConversationRecord[]>
    );
    await transactionComplete(transaction);
    return records
      .filter((record) => record.ownerUserId === ownerUserId)
      .sort((left, right) => left.updatedAt - right.updatedAt);
  }

  async claimAnonymous(ownerUserId: string, conversationIds?: ReadonlySet<string>): Promise<void> {
    const database = await openDatabase();
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const records = await requestResult(
      store.getAll() as IDBRequest<PendingAiConversationRecord[]>
    );
    for (const anonymous of records.filter((record) => record.ownerUserId === null)) {
      if (conversationIds && !conversationIds.has(anonymous.conversationId)) continue;
      const key = recordKey(ownerUserId, anonymous.conversationId);
      const existing = records.find((record) => record.key === key);
      const source = !existing || anonymous.updatedAt >= existing.updatedAt ? anonymous : existing;
      store.put({
        ...source,
        key,
        ownerUserId,
        revision: Math.max(anonymous.revision, existing?.revision ?? 0) + 1,
        attemptCount: 0,
        nextRetryAt: null,
        blocked: false,
        lastError: null,
      } satisfies PendingAiConversationRecord);
      store.delete(anonymous.key);
    }
    await transactionComplete(transaction);
  }

  async updateFailure(
    key: string,
    revision: number,
    failure: PendingAiConversationFailure
  ): Promise<void> {
    const database = await openDatabase();
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const existing = await requestResult(
      store.get(key) as IDBRequest<PendingAiConversationRecord | undefined>
    );
    if (existing?.revision === revision) store.put({ ...existing, ...failure });
    await transactionComplete(transaction);
  }

  async rebaseNewer(
    key: string,
    uploadedRevision: number,
    baseRevision: number
  ): Promise<PendingAiConversationRecord | null> {
    const database = await openDatabase();
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const existing = await requestResult(
      store.get(key) as IDBRequest<PendingAiConversationRecord | undefined>
    );
    const rebased =
      existing && existing.revision > uploadedRevision
        ? {
            ...existing,
            payload: {
              ...existing.payload,
              baseRevision: Math.max(existing.payload.baseRevision ?? 0, baseRevision),
            },
          }
        : null;
    if (rebased) store.put(rebased);
    await transactionComplete(transaction);
    return rebased;
  }

  async remove(key: string, revision: number): Promise<boolean> {
    const database = await openDatabase();
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const existing = await requestResult(
      store.get(key) as IDBRequest<PendingAiConversationRecord | undefined>
    );
    const removed = existing?.revision === revision;
    if (removed) store.delete(key);
    await transactionComplete(transaction);
    return removed;
  }

  async resetFailures(ownerUserId: string): Promise<void> {
    const database = await openDatabase();
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const records = await requestResult(
      store.getAll() as IDBRequest<PendingAiConversationRecord[]>
    );
    for (const record of records) {
      if (record.ownerUserId !== ownerUserId) continue;
      store.put({
        ...record,
        attemptCount: 0,
        nextRetryAt: null,
        blocked: false,
        lastError: null,
      } satisfies PendingAiConversationRecord);
    }
    await transactionComplete(transaction);
  }

  async deleteConversation(conversationId: string, ownerUserId: string | null): Promise<void> {
    const database = await openDatabase();
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    transaction.objectStore(STORE_NAME).delete(recordKey(ownerUserId, conversationId));
    await transactionComplete(transaction);
  }

  async clear(): Promise<void> {
    const database = await openDatabase();
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    transaction.objectStore(STORE_NAME).clear();
    await transactionComplete(transaction);
  }
}

export function getAiConversationQueueStorage(): AiConversationQueueStorage | null {
  if (storageOverride !== undefined) return storageOverride;
  if (typeof indexedDB === 'undefined') return null;
  return new IndexedDbAiConversationQueueStorage();
}

export function disableAiConversationQueueStorage(): void {
  storageOverride = null;
  databasePromise = null;
}

export function __setAiConversationQueueStorageForTests(
  storage: AiConversationQueueStorage | null | undefined
): void {
  storageOverride = storage;
  databasePromise = null;
}
