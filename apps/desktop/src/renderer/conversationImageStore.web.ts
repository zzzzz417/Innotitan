import type { Message, ToolCallMessage } from '@ui/types/aiChat';

const DATABASE_NAME = 'innocad-conversation-images';
const DATABASE_VERSION = 1;
const IMAGE_STORE_NAME = 'images';
const CONVERSATION_INDEX_NAME = 'byConversation';
const MAX_STORED_IMAGE_BYTES = 200 * 1024 * 1024;
const MAX_STORED_IMAGE_COUNT = 500;

export const LOCAL_IMAGE_ASSET_ID_KEY = 'image_asset_id';
export const LOCAL_IMAGE_MIME_TYPE_KEY = 'image_mime_type';

interface StoredConversationImage {
  id: string;
  ownerKey: string;
  conversationId: string;
  toolCallId: string;
  mimeType: string;
  blob: Blob;
  sizeBytes: number;
  createdAt: number;
  lastAccessedAt: number;
}

export interface ConversationImageStorage {
  get(id: string): Promise<StoredConversationImage | undefined>;
  put(record: StoredConversationImage): Promise<void>;
  deleteForConversation(conversationId: string, ownerKeys: string[]): Promise<void>;
  reassignConversation(
    previousConversationId: string,
    nextConversationId: string,
    ownerKeys: string[]
  ): Promise<void>;
}

export interface ExternalizedConversationImages {
  messages: Message[];
  ready: Promise<void>;
}

type ImageResultRecord = Record<string, unknown> & {
  image_data_url?: unknown;
  image_asset_id?: unknown;
  image_mime_type?: unknown;
};

let databasePromise: Promise<IDBDatabase> | null = null;
let storageOverride: ConversationImageStorage | null | undefined;
const completedAssetIds = new Set<string>();
const pendingAssetWrites = new Map<string, Promise<void>>();
let requestedPersistentStorage = false;

function requestPersistentStorage(): void {
  if (requestedPersistentStorage) return;
  requestedPersistentStorage = true;
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) return;
  void navigator.storage.persist().catch(() => false);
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
      reject(transaction.error ?? new Error('IndexedDB transaction was aborted'));
  });
}

function openConversationImageDatabase(): Promise<IDBDatabase> {
  if (databasePromise) return databasePromise;

  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      const imageStore = database.objectStoreNames.contains(IMAGE_STORE_NAME)
        ? request.transaction!.objectStore(IMAGE_STORE_NAME)
        : database.createObjectStore(IMAGE_STORE_NAME, { keyPath: 'id' });
      if (!imageStore.indexNames.contains(CONVERSATION_INDEX_NAME)) {
        imageStore.createIndex(CONVERSATION_INDEX_NAME, 'conversationId', { unique: false });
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
    request.onerror = () => {
      databasePromise = null;
      reject(request.error ?? new Error('Unable to open conversation image storage'));
    };
    request.onblocked = () => {
      databasePromise = null;
      reject(new Error('Conversation image storage upgrade is blocked'));
    };
  });

  return databasePromise;
}

class IndexedDbConversationImageStorage implements ConversationImageStorage {
  async get(id: string): Promise<StoredConversationImage | undefined> {
    const database = await openConversationImageDatabase();
    const transaction = database.transaction(IMAGE_STORE_NAME, 'readonly');
    const record = await requestResult(
      transaction.objectStore(IMAGE_STORE_NAME).get(id) as IDBRequest<
        StoredConversationImage | undefined
      >
    );
    await transactionComplete(transaction);

    if (record) {
      void this.put({ ...record, lastAccessedAt: Date.now() }).catch(() => undefined);
    }
    return record;
  }

  async put(record: StoredConversationImage): Promise<void> {
    requestPersistentStorage();
    const database = await openConversationImageDatabase();
    const transaction = database.transaction(IMAGE_STORE_NAME, 'readwrite');
    transaction.objectStore(IMAGE_STORE_NAME).put(record);
    await transactionComplete(transaction);
    await this.trimToLimits(record.id);
  }

  async deleteForConversation(conversationId: string, ownerKeys: string[]): Promise<void> {
    const records = await this.getConversationRecords(conversationId);
    const owners = new Set(ownerKeys);
    const ids = records.filter((record) => owners.has(record.ownerKey)).map((record) => record.id);
    if (ids.length === 0) return;

    const database = await openConversationImageDatabase();
    const transaction = database.transaction(IMAGE_STORE_NAME, 'readwrite');
    const store = transaction.objectStore(IMAGE_STORE_NAME);
    for (const id of ids) store.delete(id);
    await transactionComplete(transaction);
    for (const id of ids) completedAssetIds.delete(id);
  }

  async reassignConversation(
    previousConversationId: string,
    nextConversationId: string,
    ownerKeys: string[]
  ): Promise<void> {
    const records = await this.getConversationRecords(previousConversationId);
    const owners = new Set(ownerKeys);
    const matching = records.filter((record) => owners.has(record.ownerKey));
    if (matching.length === 0) return;

    const database = await openConversationImageDatabase();
    const transaction = database.transaction(IMAGE_STORE_NAME, 'readwrite');
    const store = transaction.objectStore(IMAGE_STORE_NAME);
    for (const record of matching) {
      store.put({
        ...record,
        conversationId: nextConversationId,
        lastAccessedAt: Date.now(),
      });
    }
    await transactionComplete(transaction);
  }

  private async getConversationRecords(conversationId: string): Promise<StoredConversationImage[]> {
    const database = await openConversationImageDatabase();
    const transaction = database.transaction(IMAGE_STORE_NAME, 'readonly');
    const records = await requestResult(
      transaction
        .objectStore(IMAGE_STORE_NAME)
        .index(CONVERSATION_INDEX_NAME)
        .getAll(IDBKeyRange.only(conversationId)) as IDBRequest<StoredConversationImage[]>
    );
    await transactionComplete(transaction);
    return records;
  }

  private async trimToLimits(pinnedId: string): Promise<void> {
    const database = await openConversationImageDatabase();
    const readTransaction = database.transaction(IMAGE_STORE_NAME, 'readonly');
    const records = await requestResult(
      readTransaction.objectStore(IMAGE_STORE_NAME).getAll() as IDBRequest<
        StoredConversationImage[]
      >
    );
    await transactionComplete(readTransaction);

    const newestFirst = records.sort((left, right) => right.lastAccessedAt - left.lastAccessedAt);
    const retainedIds = new Set<string>([pinnedId]);
    let retainedBytes = newestFirst.find((record) => record.id === pinnedId)?.sizeBytes ?? 0;

    for (const record of newestFirst) {
      if (record.id === pinnedId) continue;
      if (retainedIds.size >= MAX_STORED_IMAGE_COUNT) continue;
      if (retainedBytes + record.sizeBytes > MAX_STORED_IMAGE_BYTES) continue;
      retainedIds.add(record.id);
      retainedBytes += record.sizeBytes;
    }

    const evictedIds = newestFirst
      .filter((record) => !retainedIds.has(record.id))
      .map((record) => record.id);
    if (evictedIds.length === 0) return;

    const writeTransaction = database.transaction(IMAGE_STORE_NAME, 'readwrite');
    const store = writeTransaction.objectStore(IMAGE_STORE_NAME);
    for (const id of evictedIds) store.delete(id);
    await transactionComplete(writeTransaction);
    for (const id of evictedIds) completedAssetIds.delete(id);
  }
}

function getStorage(): ConversationImageStorage | null {
  if (storageOverride !== undefined) return storageOverride;
  if (typeof indexedDB === 'undefined') return null;
  return new IndexedDbConversationImageStorage();
}

function ownerKeysForDeletion(ownerKey: string): string[] {
  return ownerKey === 'anonymous' ? [ownerKey] : [ownerKey, 'anonymous'];
}

export function getConversationImageOwnerKey(userId: string | null | undefined): string {
  return userId == null ? 'anonymous' : `user:${userId}`;
}

function buildAssetId(ownerKey: string, conversationId: string, toolCallId: string): string {
  return [
    'innocad-image-v1',
    encodeURIComponent(ownerKey),
    encodeURIComponent(conversationId),
    encodeURIComponent(toolCallId),
  ].join(':');
}

function parseDataUrl(dataUrl: string): { mimeType: string; blob: Blob } | null {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=_-]+)$/i.exec(dataUrl);
  if (!match) return null;

  try {
    const binary = atob(match[2].replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return {
      mimeType: match[1].toLowerCase(),
      blob: new Blob([bytes], { type: match[1].toLowerCase() }),
    };
  } catch {
    return null;
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('Unable to read stored image'));
    reader.readAsDataURL(blob);
  });
}

function parseImageResult(result: unknown): {
  record: ImageResultRecord;
  serialize: (value: ImageResultRecord) => unknown;
} | null {
  if (typeof result === 'object' && result !== null && !Array.isArray(result)) {
    return {
      record: result as ImageResultRecord,
      serialize: (value) => value,
    };
  }

  if (typeof result !== 'string') return null;
  if (result.startsWith('data:image/')) {
    return {
      record: { image_data_url: result },
      serialize: (value) => value,
    };
  }

  try {
    const parsed = JSON.parse(result) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    return {
      record: parsed as ImageResultRecord,
      serialize: (value) => JSON.stringify(value),
    };
  } catch {
    return null;
  }
}

function persistAsset(
  storage: ConversationImageStorage,
  record: StoredConversationImage
): Promise<void> {
  if (completedAssetIds.has(record.id)) return Promise.resolve();
  const existing = pendingAssetWrites.get(record.id);
  if (existing) return existing;

  const pending = storage
    .put(record)
    .then(() => {
      completedAssetIds.add(record.id);
    })
    .catch((error) => {
      console.warn('[conversationImageStore] Failed to persist generated image:', error);
    })
    .finally(() => {
      pendingAssetWrites.delete(record.id);
    });
  pendingAssetWrites.set(record.id, pending);
  return pending;
}

export function externalizeConversationImages(
  conversationId: string,
  messages: Message[],
  ownerKey: string
): ExternalizedConversationImages {
  const storage = getStorage();
  if (!storage) return { messages, ready: Promise.resolve() };

  const writes: Promise<void>[] = [];
  const externalizedMessages = messages.map((message) => {
    if (message.type !== 'tool-call') return message;
    const parsedResult = parseImageResult(message.result);
    if (!parsedResult || typeof parsedResult.record.image_data_url !== 'string') return message;

    const parsedDataUrl = parseDataUrl(parsedResult.record.image_data_url);
    if (!parsedDataUrl) return message;

    const existingAssetId =
      typeof parsedResult.record[LOCAL_IMAGE_ASSET_ID_KEY] === 'string'
        ? parsedResult.record[LOCAL_IMAGE_ASSET_ID_KEY]
        : null;
    const assetId = existingAssetId ?? buildAssetId(ownerKey, conversationId, message.toolCallId);
    const now = Date.now();
    writes.push(
      persistAsset(storage, {
        id: assetId,
        ownerKey,
        conversationId,
        toolCallId: message.toolCallId,
        mimeType: parsedDataUrl.mimeType,
        blob: parsedDataUrl.blob,
        sizeBytes: parsedDataUrl.blob.size,
        createdAt: now,
        lastAccessedAt: now,
      })
    );

    const nextResult = {
      ...parsedResult.record,
      [LOCAL_IMAGE_ASSET_ID_KEY]: assetId,
      [LOCAL_IMAGE_MIME_TYPE_KEY]: parsedDataUrl.mimeType,
    };
    delete nextResult.image_data_url;
    return {
      ...message,
      result: parsedResult.serialize(nextResult),
    };
  });

  return {
    messages: externalizedMessages,
    ready: Promise.all(writes).then(() => undefined),
  };
}

export async function hydrateConversationImages(messages: Message[]): Promise<Message[]> {
  const storage = getStorage();
  if (!storage) return messages;

  return Promise.all(
    messages.map(async (message) => {
      if (message.type !== 'tool-call') return message;
      const parsedResult = parseImageResult(message.result);
      if (!parsedResult) return message;

      const assetId = parsedResult.record[LOCAL_IMAGE_ASSET_ID_KEY];
      if (typeof assetId !== 'string') return message;
      if (
        typeof parsedResult.record.image_data_url === 'string' &&
        parsedResult.record.image_data_url.startsWith('data:image/')
      ) {
        return message;
      }

      try {
        const storedImage = await storage.get(assetId);
        if (!storedImage) return message;
        const imageDataUrl = await blobToDataUrl(storedImage.blob);
        return {
          ...message,
          result: parsedResult.serialize({
            ...parsedResult.record,
            image_data_url: imageDataUrl,
            [LOCAL_IMAGE_MIME_TYPE_KEY]: storedImage.mimeType,
          }),
        } satisfies ToolCallMessage;
      } catch (error) {
        console.warn('[conversationImageStore] Failed to restore generated image:', error);
        return message;
      }
    })
  );
}

export async function deleteConversationImages(
  conversationId: string,
  ownerKey: string
): Promise<void> {
  const storage = getStorage();
  if (!storage) return;
  try {
    await storage.deleteForConversation(conversationId, ownerKeysForDeletion(ownerKey));
  } catch (error) {
    console.warn('[conversationImageStore] Failed to delete generated images:', error);
  }
}

export async function reassignConversationImages(
  previousConversationId: string,
  nextConversationId: string,
  ownerKey: string
): Promise<void> {
  const storage = getStorage();
  if (!storage) return;
  try {
    await storage.reassignConversation(
      previousConversationId,
      nextConversationId,
      ownerKeysForDeletion(ownerKey)
    );
  } catch (error) {
    console.warn('[conversationImageStore] Failed to reassign generated images:', error);
  }
}

export function __setConversationImageStorageForTests(
  storage: ConversationImageStorage | null | undefined
): void {
  storageOverride = storage;
  completedAssetIds.clear();
  pendingAssetWrites.clear();
}
