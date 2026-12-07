/**
 * Durable pending-store for authenticated AI conversation uploads.
 *
 * A conversation turn that could not be uploaded yet (offline, a transient
 * server error, or a page closed mid-flight) is mirrored here so the next app
 * start can re-enqueue and finish the write instead of silently losing it. The
 * in-memory queue in `aiConversationSyncManager` remains the working copy; this
 * layer is a best-effort durability mirror, so every operation degrades to a
 * no-op when IndexedDB is unavailable rather than breaking the sync loop.
 *
 * Records are keyed by `${ownerId}:${conversationId}` and carry an `ownerId`
 * index so a logged-in user only ever rehydrates their own pending uploads.
 */

const DATABASE_NAME = 'innocad-conversation-sync';
const DATABASE_VERSION = 1;
const STORE_NAME = 'pending';
const OWNER_INDEX_NAME = 'ownerId';

export interface PendingConversationRecord {
  /** `${ownerId}:${conversationId}` — the object-store key. */
  key: string;
  ownerId: string;
  conversationId: string;
  title: string;
  messagesJson: string;
  projectId: number | null;
  /** Cloud revision this payload was composed against (null = create/unknown). */
  baseRevision: number | null;
  /** Monotonic local generation used to protect newer queue entries from stale acknowledgements. */
  queueRevision: number;
  enqueuedAt: number;
  attempts: number;
  nextAttemptAt: number | null;
  blocked: boolean;
  error: string | null;
  sizeLimitRecoveryAttempted?: boolean;
}

export function pendingRecordKey(ownerId: string, conversationId: string): string {
  return `${ownerId}:${conversationId}`;
}

function indexedDbAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Conversation sync request failed'));
  });
}

function transactionComplete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('Conversation sync transaction failed'));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('Conversation sync transaction was aborted'));
  });
}

let databasePromise: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (databasePromise) return databasePromise;

  databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      const store = database.objectStoreNames.contains(STORE_NAME)
        ? request.transaction!.objectStore(STORE_NAME)
        : database.createObjectStore(STORE_NAME, { keyPath: 'key' });
      if (!store.indexNames.contains(OWNER_INDEX_NAME)) {
        store.createIndex(OWNER_INDEX_NAME, 'ownerId', { unique: false });
      }
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => {
        database.close();
        databasePromise = null;
      };
      resolve(database);
    };
    request.onerror = () =>
      reject(request.error ?? new Error('Unable to open conversation sync storage'));
    request.onblocked = () => reject(new Error('Conversation sync storage upgrade is blocked'));
  }).catch((error) => {
    databasePromise = null;
    throw error;
  });

  return databasePromise;
}

/** Persist the payload only when it is not older than the durable generation. */
export async function putPendingConversation(record: PendingConversationRecord): Promise<void> {
  if (!indexedDbAvailable()) return;
  try {
    const database = await openDatabase();
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.get(record.key) as IDBRequest<PendingConversationRecord | undefined>;
    request.onsuccess = () => {
      const currentRevision = request.result?.queueRevision ?? -1;
      if (currentRevision <= record.queueRevision) store.put(record);
    };
    request.onerror = () => transaction.abort();
    await transactionComplete(transaction);
  } catch (error) {
    console.warn('[conversationSyncDb] Failed to persist pending conversation:', error);
  }
}

/**
 * Remove an uploaded payload without deleting a newer entry written while its request was in
 * flight. Older legacy generations can also be acknowledged safely.
 */
export async function deletePendingConversation(
  key: string,
  acknowledgedQueueRevision: number
): Promise<void> {
  if (!indexedDbAvailable()) return;
  try {
    const database = await openDatabase();
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.get(key) as IDBRequest<PendingConversationRecord | undefined>;
    request.onsuccess = () => {
      const current = request.result;
      if (current && (current.queueRevision ?? 0) <= acknowledgedQueueRevision) {
        store.delete(key);
      }
    };
    request.onerror = () => transaction.abort();
    await transactionComplete(transaction);
  } catch (error) {
    console.warn('[conversationSyncDb] Failed to delete pending conversation:', error);
  }
}

/** Load every pending payload belonging to one authenticated user. */
export async function getAllPendingConversations(
  ownerId: string
): Promise<PendingConversationRecord[]> {
  if (!indexedDbAvailable()) return [];
  try {
    const database = await openDatabase();
    const transaction = database.transaction(STORE_NAME, 'readonly');
    const records = await requestResult(
      transaction.objectStore(STORE_NAME).index(OWNER_INDEX_NAME).getAll(ownerId) as IDBRequest<
        PendingConversationRecord[]
      >
    );
    await transactionComplete(transaction);
    return records;
  } catch (error) {
    console.warn('[conversationSyncDb] Failed to read pending conversations:', error);
    return [];
  }
}
