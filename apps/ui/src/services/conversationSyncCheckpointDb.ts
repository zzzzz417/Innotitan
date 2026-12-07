/** Only confirmed message hashes and resumable upload identities; transcript text stays in queues. */
export interface ConversationSyncCheckpoint {
  key: string;
  updatedAt: number;
  baseline?: { revision: number; hashes: Array<[string, string]> };
  uploadPath?: string;
}
const DATABASE = 'innocad-conversation-sync-transport';
const STORE = 'checkpoints';
const LIMIT = 16;

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
function complete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = transaction.onerror = () => resolve();
  });
}
async function open(): Promise<IDBDatabase> {
  const request = indexedDB.open(DATABASE, 1);
  request.onupgradeneeded = () => {
    const store = request.result.createObjectStore(STORE, { keyPath: 'key' });
    store.createIndex('updatedAt', 'updatedAt');
  };
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    let blocked = false;
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error('Conversation sync checkpoint storage is blocked'));
    };
  });
  database.onversionchange = () => database.close();
  return database;
}

export async function readConversationSyncCheckpoint(
  ownerId: string | null,
  conversationId: string
): Promise<ConversationSyncCheckpoint | null> {
  if (ownerId === null || typeof indexedDB === 'undefined') return null;
  let database: IDBDatabase | undefined;
  try {
    database = await open();
    const transaction = database.transaction(STORE, 'readonly');
    const done = complete(transaction);
    const value = (await result(
      transaction.objectStore(STORE).get(JSON.stringify([ownerId, conversationId]))
    )) as ConversationSyncCheckpoint | undefined;
    await done;
    if (!value) return null;
    const baseline = value.baseline;
    if (
      baseline &&
      (!Number.isSafeInteger(baseline.revision) ||
        baseline.revision < 1 ||
        !Array.isArray(baseline.hashes) ||
        baseline.hashes.length > 100_000 ||
        baseline.hashes.some(
          (pair) =>
            !Array.isArray(pair) ||
            pair.length !== 2 ||
            typeof pair[0] !== 'string' ||
            pair[0].length > 256 ||
            !/^[a-f0-9]{64}$/.test(pair[1])
        ))
    )
      return null;
    const prefix = `/api/ai/conversations/${encodeURIComponent(conversationId)}/sync-uploads/`;
    const uploadPath =
      typeof value.uploadPath === 'string' &&
      value.uploadPath.startsWith(prefix) &&
      /^[a-f0-9]{64}$/.test(value.uploadPath.slice(prefix.length))
        ? value.uploadPath
        : undefined;
    return { ...value, uploadPath };
  } catch {
    return null;
  } finally {
    database?.close();
  }
}

export async function writeConversationSyncCheckpoint(
  ownerId: string | null,
  conversationId: string,
  changes: { baseline?: ConversationSyncCheckpoint['baseline'] | null; uploadPath?: string | null }
): Promise<void> {
  if (ownerId === null || typeof indexedDB === 'undefined') return;
  let database: IDBDatabase | undefined;
  try {
    database = await open();
    const transaction = database.transaction(STORE, 'readwrite');
    const done = complete(transaction);
    const store = transaction.objectStore(STORE);
    const key = JSON.stringify([ownerId, conversationId]);
    const existing = (await result(store.get(key))) as ConversationSyncCheckpoint | undefined;
    const next: ConversationSyncCheckpoint = { ...existing, key, updatedAt: Date.now() };
    if (changes.baseline !== undefined) next.baseline = changes.baseline ?? undefined;
    if (changes.uploadPath !== undefined) next.uploadPath = changes.uploadPath ?? undefined;
    store.put(next);
    const count = await result(store.count());
    if (count > LIMIT) {
      await new Promise<void>((resolve, reject) => {
        let remaining = count;
        const request = store.index('updatedAt').openCursor();
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor || remaining <= LIMIT) {
            resolve();
            return;
          }
          cursor.delete();
          remaining--;
          cursor.continue();
        };
      });
    }
    await done;
  } catch {
    // Checkpoints optimize transfer only. The existing durable queue remains authoritative.
  } finally {
    database?.close();
  }
}
