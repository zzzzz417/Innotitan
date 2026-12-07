import {
  assertModelingMutation,
  withModelingMutation,
  type ModelingMutationLease,
} from '../modeling/mutation';
import {
  emptyReferenceDocument,
  initialReferencePlacement,
  referenceWorldBounds,
  validateReferenceManifest,
  validateReferenceRecord,
  validateReferenceDocument,
  type ReferenceDocument,
  type ReferenceManifest,
  type ReferencePlacement,
  type ReferenceRecord,
} from './document';
import { createRandomId } from '../../utils/randomId';

const DATABASE = 'innocad-reference-assets';
const listeners = new Set<(scope: string) => void>();
let databasePromise: Promise<IDBDatabase> | null = null;
let channel: BroadcastChannel | null = null;
const assetKey = (scope: string, id: string) => JSON.stringify([scope, id]);
function openDatabase(): Promise<IDBDatabase> {
  if (databasePromise) return databasePromise;
  const attempt = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('Local asset storage unavailable / 本地资产存储不可用'));
      return;
    }
    const request = indexedDB.open(DATABASE, 1);
    let failed = false;
    request.onupgradeneeded = () => {
      request.result.createObjectStore('documents');
      request.result.createObjectStore('assets');
    };
    request.onerror = () => {
      failed = true;
      reject(request.error ?? new Error('Cannot open reference storage'));
    };
    request.onblocked = () => {
      failed = true;
      reject(new Error('Reference storage upgrade blocked; close other tabs'));
    };
    request.onsuccess = () => {
      const database = request.result;
      if (failed) {
        database.close();
        return;
      }
      database.onversionchange = () => {
        database.close();
        databasePromise = null;
      };
      resolve(database);
    };
  });
  databasePromise = attempt.catch((error) => {
    databasePromise = null;
    throw error;
  });
  return databasePromise;
}
function broadcast(scope: string) {
  listeners.forEach((fn) => fn(scope));
  channel?.postMessage(scope);
}
export function subscribeReferenceDocuments(listener: (scope: string) => void) {
  listeners.add(listener);
  if (!channel && typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel(DATABASE);
    channel.onmessage = (event) => {
      if (typeof event.data === 'string') listeners.forEach((fn) => fn(event.data));
    };
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      channel?.close();
      channel = null;
    }
  };
}
export async function readReferenceDocument(
  scope: string,
  cached?: { scope: string; document: ReferenceDocument }
): Promise<ReferenceDocument> {
  return (await readReferenceDocumentSnapshot(scope, cached)) ?? emptyReferenceDocument();
}

export async function readReferenceDocumentSnapshot(
  scope: string,
  cached?: { scope: string; document: ReferenceDocument }
): Promise<ReferenceDocument | null> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(['documents', 'assets'], 'readonly');
    let result = emptyReferenceDocument();
    let failure: unknown;
    const fail = (error: unknown) => {
      failure = error;
      transaction.abort();
    };
    let exists = false;
    transaction.oncomplete = () => resolve(exists ? result : null);
    transaction.onabort = transaction.onerror = () =>
      reject(failure ?? transaction.error ?? new Error('Reference read failed'));
    const request = transaction.objectStore('documents').get(scope);
    request.onsuccess = () => {
      try {
        exists = request.result !== undefined;
        const manifest = validateReferenceManifest(request.result ?? emptyReferenceDocument());
        result = { ...manifest, records: {} };
        const sameAssets =
          cached?.scope === scope &&
          (manifest.assetSetId
            ? cached.document.assetSetId === manifest.assetSetId
            : !cached.document.assetSetId && cached.document.revision === manifest.revision);
        for (const item of manifest.items) {
          const known = sameAssets ? cached.document.records[item.id] : undefined;
          if (known) {
            result.records[item.id] = known;
            continue;
          }
          const read = transaction.objectStore('assets').get(assetKey(scope, item.id));
          read.onsuccess = () => {
            try {
              const record = validateReferenceRecord(read.result);
              if (
                record.id !== item.id ||
                initialReferencePlacement(record).sourceBytes !== item.sourceBytes ||
                record.parsed.triangleCount !== item.triangles
              )
                throw new Error('Reference manifest mismatch');
              referenceWorldBounds(record, item);
              result.records[item.id] = record;
            } catch (error) {
              fail(error);
            }
          };
        }
      } catch (error) {
        fail(error);
      }
    };
  });
}
export type ReferenceChange =
  | { type: 'add'; record: ReferenceRecord }
  | { type: 'update'; placement: ReferencePlacement }
  | { type: 'remove'; id: string }
  | { type: 'clear' };
export async function changeReferenceDocument(
  scope: string,
  expectedRevision: number | null,
  change: ReferenceChange,
  guard: () => boolean = () => true,
  signal?: AbortSignal
) {
  const frozen = structuredClone(change);
  return withModelingMutation(
    (lease) => changeReferenceDocumentInMutation(scope, expectedRevision, frozen, guard, lease),
    { signal }
  );
}

export async function changeReferenceDocumentInMutation(
  scope: string,
  expectedRevision: number | null,
  change: ReferenceChange,
  guard: () => boolean,
  lease: ModelingMutationLease
) {
  assertModelingMutation(lease);
  const signal = lease.signal;
  if (change.type === 'add') validateReferenceRecord(change.record);
  const database = await openDatabase();
  signal?.throwIfAborted();
  assertModelingMutation(lease);
  if (!guard()) throw new Error('Model/account changed / 模型或账户已变化');
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(['documents', 'assets'], 'readwrite');
    let failure: unknown;
    const abort = () => {
      failure = new DOMException('Cancelled', 'AbortError');
      try {
        transaction.abort();
      } catch {
        /* Already terminal. */
      }
    };
    const fail = (error: unknown) => {
      failure = error;
      transaction.abort();
    };
    signal?.addEventListener('abort', abort, { once: true });
    const cleanup = () => signal?.removeEventListener('abort', abort);
    transaction.oncomplete = () => {
      cleanup();
      resolve();
    };
    transaction.onabort = transaction.onerror = () => {
      cleanup();
      reject(failure ?? transaction.error ?? new Error('Reference save failed / 参考保存失败'));
    };
    const request = transaction.objectStore('documents').get(scope);
    request.onsuccess = () => {
      try {
        signal?.throwIfAborted();
        assertModelingMutation(lease);
        if (!guard()) throw new Error('Model/account changed / 模型或账户已变化');
        const current = validateReferenceManifest(request.result ?? emptyReferenceDocument());
        if (expectedRevision !== null && current.revision !== expectedRevision)
          throw new Error(
            'Reference models changed. Reload before saving / 参考模型已变更，请重试'
          );
        const assets = transaction.objectStore('assets');
        const save = (items: ReferencePlacement[]) => {
          signal?.throwIfAborted();
          assertModelingMutation(lease);
          if (!guard()) throw new Error('Model/account changed / 模型或账户已变化');
          const next: ReferenceManifest = validateReferenceManifest({
            schemaVersion: 1,
            revision: current.revision + 1,
            assetSetId:
              change.type === 'update'
                ? (current.assetSetId ?? createRandomId())
                : createRandomId(),
            items,
          });
          transaction.objectStore('documents').put(next, scope);
        };
        if (change.type === 'add') {
          const item = initialReferencePlacement(change.record);
          if (current.items.some((entry) => entry.id === item.id))
            throw new Error('Reference identity already exists');
          save([...current.items, item]);
          assets.add(change.record, assetKey(scope, item.id));
        } else if (change.type === 'update') {
          const old = current.items.find((item) => item.id === change.placement.id);
          if (!old) throw new Error('Reference model was removed');
          const next = {
            ...change.placement,
            sourceBytes: old.sourceBytes,
            triangles: old.triangles,
          };
          const read = assets.get(assetKey(scope, old.id));
          read.onsuccess = () => {
            try {
              referenceWorldBounds(read.result, next);
              save(current.items.map((item) => (item.id === old.id ? next : item)));
            } catch (error) {
              fail(error);
            }
          };
        } else if (change.type === 'remove') {
          save(current.items.filter((item) => item.id !== change.id));
          assets.delete(assetKey(scope, change.id));
        } else {
          save([]);
          for (const item of current.items) assets.delete(assetKey(scope, item.id));
        }
      } catch (error) {
        fail(error);
      }
    };
  });
  broadcast(scope);
}
/** Empty revision tombstones prevent pending imports resurrecting deleted models. */
export const removeReferenceDocument = (scope: string) =>
  changeReferenceDocument(scope, null, { type: 'clear' });

/** Small atomic revision read, used to reject mixed snapshots during package capture. */
export async function readReferenceRevisions(scopes: string[]) {
  const database = await openDatabase();
  return new Promise<Map<string, number>>((resolve, reject) => {
    const transaction = database.transaction('documents', 'readonly');
    const result = new Map<string, number>();
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = transaction.onerror = () =>
      reject(transaction.error ?? new Error('Reference revision read failed'));
    for (const scope of scopes) {
      const request = transaction.objectStore('documents').get(scope);
      request.onsuccess = () => result.set(scope, request.result?.revision ?? 0);
    }
  });
}

/** Install all new file identities in one IDB transaction before exposing any source files. */
export async function saveNewReferenceDocuments(
  entries: Array<{ scope: string; document: ReferenceDocument }>,
  guard: () => boolean,
  signal?: AbortSignal
) {
  const frozen = structuredClone(entries);
  return withModelingMutation(
    (lease) => saveNewReferenceDocumentsInMutation(frozen, guard, lease),
    { signal }
  );
}

async function saveNewReferenceDocumentsInMutation(
  entries: Array<{ scope: string; document: ReferenceDocument }>,
  guard: () => boolean,
  lease: ModelingMutationLease
) {
  assertModelingMutation(lease);
  const signal = lease.signal;
  const seen = new Set<string>();
  const prepared = entries.map(({ scope, document }) => {
    if (seen.has(scope)) throw new Error('Duplicate imported reference scope');
    seen.add(scope);
    const manifest = validateReferenceManifest({
      ...document,
      revision: 1,
      assetSetId: createRandomId(),
    });
    const records = manifest.items.map((item) => {
      const record = validateReferenceRecord(document.records[item.id]);
      const counts = initialReferencePlacement(record);
      if (
        record.id !== item.id ||
        counts.sourceBytes !== item.sourceBytes ||
        counts.triangles !== item.triangles
      )
        throw new Error('Imported reference manifest mismatch');
      referenceWorldBounds(record, item);
      return record;
    });
    return { scope, manifest, records };
  });
  signal?.throwIfAborted();
  const database = await openDatabase();
  signal?.throwIfAborted();
  assertModelingMutation(lease);
  if (!guard()) throw new Error('Workspace/account changed / 工作区或账户已变化');
  const transact = (remove: boolean) =>
    new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(['documents', 'assets'], 'readwrite');
      let failure: unknown;
      const fail = (error: unknown) => {
        failure = error;
        try {
          transaction.abort();
        } catch {
          /* Already terminal. */
        }
      };
      const abort = () => fail(new DOMException('Cancelled', 'AbortError'));
      if (!remove) signal?.addEventListener('abort', abort, { once: true });
      const cleanup = () => signal?.removeEventListener('abort', abort);
      transaction.oncomplete = () => {
        cleanup();
        resolve();
      };
      transaction.onabort = transaction.onerror = () => {
        cleanup();
        reject(
          failure ??
            transaction.error ??
            new Error('Reference package storage failed / 项目原件保存失败')
        );
      };
      const documents = transaction.objectStore('documents'),
        assets = transaction.objectStore('assets');
      for (const entry of prepared) {
        const request = documents.get(entry.scope);
        request.onsuccess = () => {
          try {
            if (remove) {
              if (request.result === undefined) return;
              // Never remove data another operation has changed after this staged import.
              if (JSON.stringify(request.result) !== JSON.stringify(entry.manifest))
                throw new Error(
                  'Imported references changed before rollback / 回滚前导入原件已变化'
                );
              documents.delete(entry.scope);
              for (const record of entry.records) assets.delete(assetKey(entry.scope, record.id));
            } else {
              signal?.throwIfAborted();
              assertModelingMutation(lease);
              if (!guard()) throw new Error('Workspace/account changed / 工作区或账户已变化');
              if (request.result !== undefined)
                throw new Error('Imported reference identity already exists / 导入原件身份已存在');
              documents.add(entry.manifest, entry.scope);
              for (const record of entry.records)
                assets.add(record, assetKey(entry.scope, record.id));
            }
          } catch (error) {
            fail(error);
          }
        };
      }
    });
  await transact(false);
  // Cancellation/identity may change between the last IDB request and commit delivery.
  if (signal?.aborted || !guard()) {
    await transact(true);
    signal?.throwIfAborted();
    throw new Error('Workspace/account changed / 工作区或账户已变化');
  }
  return {
    rollback: () => withModelingMutation(() => transact(true)),
    notify: () => prepared.forEach(({ scope }) => broadcast(scope)),
  };
}

export function notifyReferenceDocuments(scopes: string[]) {
  scopes.forEach(broadcast);
}

/** Atomic conditional replacement for a journal, including existing identities and rollback. */
export async function replaceReferenceSnapshotsInMutation(
  entries: Array<{
    scope: string;
    expected: ReferenceDocument | null;
    next: ReferenceDocument | null;
  }>,
  lease: ModelingMutationLease
) {
  assertModelingMutation(lease);
  const frozen = structuredClone(entries);
  const scopes = new Set<string>();
  for (const entry of frozen) {
    if (!entry.scope || scopes.has(entry.scope)) throw new Error('Duplicate restore scope');
    scopes.add(entry.scope);
    if (entry.expected) entry.expected = validateReferenceDocument(entry.expected);
    if (entry.next) entry.next = validateReferenceDocument(entry.next);
  }
  if (!frozen.length) return;
  const database = await openDatabase();
  assertModelingMutation(lease);
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(['documents', 'assets'], 'readwrite', {
      durability: 'strict',
    });
    let failure: unknown;
    const fail = (error: unknown) => {
      failure = error;
      try {
        transaction.abort();
      } catch {
        // A completed transaction is recognized by the journal's conditional read on retry.
      }
    };
    const abort = () => fail(lease.signal.reason);
    lease.signal.addEventListener('abort', abort, { once: true });
    const cleanup = () => lease.signal.removeEventListener('abort', abort);
    transaction.oncomplete = () => {
      cleanup();
      resolve();
    };
    transaction.onabort = transaction.onerror = () => {
      cleanup();
      reject(failure ?? transaction.error ?? new Error('恢复参考数据写入失败'));
    };
    const documents = transaction.objectStore('documents'),
      assets = transaction.objectStore('assets');
    let remaining = frozen.length;
    for (const entry of frozen) {
      const request = documents.get(entry.scope);
      request.onsuccess = () => {
        try {
          assertModelingMutation(lease);
          const current =
            request.result === undefined ? null : validateReferenceManifest(request.result);
          const expected = entry.expected ? validateReferenceManifest(entry.expected) : null;
          if (JSON.stringify(current) !== JSON.stringify(expected))
            throw new Error('恢复期间参考数据已被修改，已保留当前记录');
          if (--remaining !== 0) return;
          // Check every manifest first; IDB makes all subsequent asset/manifest writes atomic.
          for (const item of frozen) {
            assertModelingMutation(lease);
            for (const previous of item.expected?.items ?? [])
              assets.delete(assetKey(item.scope, previous.id));
            if (item.next) {
              documents.put(validateReferenceManifest(item.next), item.scope);
              for (const record of Object.values(item.next.records))
                assets.put(record, assetKey(item.scope, record.id));
            } else documents.delete(item.scope);
          }
        } catch (error) {
          fail(error);
        }
      };
    }
  });
}
