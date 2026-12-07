/**
 * Synchronous key/value storage for local project recovery snapshots, persisted to IndexedDB.
 *
 * localStorage caps an origin at roughly 5 MB, which a multi-project workspace outgrows quickly
 * (the snapshot carries every project's source plus the last cloud baseline). Reads are served
 * from an in-memory mirror and writes update it immediately, so callers keep a synchronous API;
 * changed keys are then persisted to IndexedDB in one background transaction.
 *
 * Until `hydrateRecoveryStorage()` resolves, or when IndexedDB is unavailable, every call passes
 * straight through to localStorage, which was the previous behavior. Hydration moves existing
 * localStorage snapshots into IndexedDB; values written to localStorage before hydration win,
 * because they are newer than anything already persisted.
 */

import { t } from '../i18n';
import { notifyError } from '../utils/notifications';

const DATABASE_NAME = 'innocad-local-recovery';
const DATABASE_VERSION = 1;
const STORE_NAME = 'entries';
/** Covers the current owner-scoped snapshot/index keys and the legacy unscoped ones. */
const RECOVERY_KEY_PREFIX = 'innocad-autosave';
export const RECOVERY_STORAGE_HYDRATE_TIMEOUT_MS = 3_000;

interface RecoveryEntry {
  key: string;
  value: string;
}

export interface RecoveryReplacement {
  key: string;
  expected: string | null;
  next: string | null;
}

export interface RecoveryBackend {
  readAll(): Promise<RecoveryEntry[]>;
  /** Apply puts (string) and deletes (null) atomically. */
  write(changes: ReadonlyMap<string, string | null>): Promise<void>;
  /** Recovery installation requires an atomic comparison against persisted values. */
  replace?(entries: readonly RecoveryReplacement[], guard: () => void): Promise<void>;
  readKeys?(keys: readonly string[]): Promise<RecoveryEntry[]>;
}

let mirror: Map<string, string> | null = null;
/** Last committed values observed by this realm; a newer window must not be overwritten. */
let persistedBaseline = new Map<string, string>();
let backend: RecoveryBackend | null = null;
let hydratePromise: Promise<void> | null = null;
let dirty = new Map<string, string | null>();
/** Migrated localStorage keys, removed once their value is durably in IndexedDB. */
const legacyKeysAwaitingPersist = new Set<string>();
let flushPromise: Promise<void> | null = null;
let flushQueued = false;
let reportedPersistFailure = false;
let mirrorRevision = 0;

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Recovery storage request failed'));
  });
}

function transactionComplete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('Recovery storage transaction failed'));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('Recovery storage transaction was aborted'));
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('Unable to open local recovery storage'));
    request.onblocked = () => reject(new Error('Local recovery storage upgrade is blocked'));
  });
}

function createIndexedDbBackend(database: IDBDatabase): RecoveryBackend {
  return {
    async readKeys(keys) {
      const transaction = database.transaction(STORE_NAME, 'readonly');
      const completed = transactionComplete(transaction);
      const [results] = await Promise.all([
        Promise.all(
          keys.map((key) =>
            requestResult(
              transaction.objectStore(STORE_NAME).get(key) as IDBRequest<RecoveryEntry | undefined>
            )
          )
        ),
        completed,
      ]);
      return results.filter((entry): entry is RecoveryEntry => entry !== undefined);
    },
    async replace(entries, guard) {
      guard();
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(STORE_NAME, 'readwrite', { durability: 'strict' });
        const store = transaction.objectStore(STORE_NAME);
        let failure: unknown;
        transaction.oncomplete = () => resolve();
        transaction.onerror = transaction.onabort = () =>
          reject(failure ?? transaction.error ?? new Error('Recovery replacement failed'));
        let remaining = entries.length;
        for (const entry of entries) {
          const request = store.get(entry.key) as IDBRequest<RecoveryEntry | undefined>;
          request.onsuccess = () => {
            try {
              guard();
              if (
                request.result !== undefined &&
                (request.result.key !== entry.key || typeof request.result.value !== 'string')
              )
                throw new Error('本机源码存储记录已损坏，恢复日志已保留');
              if ((request.result?.value ?? null) !== entry.expected)
                throw new Error('本机源码快照已有后续修改，恢复日志已保留');
              if (--remaining !== 0) return;
              for (const replacement of entries) {
                guard();
                if (replacement.next === null) store.delete(replacement.key);
                else
                  store.put({
                    key: replacement.key,
                    value: replacement.next,
                  } satisfies RecoveryEntry);
              }
            } catch (error) {
              failure = error;
              transaction.abort();
            }
          };
        }
      });
    },
    async readAll() {
      const transaction = database.transaction(STORE_NAME, 'readonly');
      const entries = await requestResult(
        transaction.objectStore(STORE_NAME).getAll() as IDBRequest<RecoveryEntry[]>
      );
      await transactionComplete(transaction);
      return entries;
    },
    async write(changes) {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      for (const [key, value] of changes) {
        if (value === null) store.delete(key);
        else store.put({ key, value } satisfies RecoveryEntry);
      }
      await transactionComplete(transaction);
    },
  };
}

function legacyRecoveryKeys(): string[] {
  const keys: string[] = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (key?.startsWith(RECOVERY_KEY_PREFIX)) keys.push(key);
  }
  return keys;
}

function reportPersistFailure(error: unknown): void {
  if (reportedPersistFailure) {
    console.warn('[recoveryStorage] Failed to persist local recovery snapshot:', error);
    return;
  }
  reportedPersistFailure = true;
  notifyError({
    operation: 'local-recovery-save',
    error,
    displayMessage: t('localRecovery.persistFailed'),
    toastId: 'local-recovery-persist-failed',
    logLabel: '[recoveryStorage] Failed to persist local recovery snapshot',
  });
}

async function flushOnce(): Promise<void> {
  if (!backend || dirty.size === 0) return;
  const targetBackend = backend,
    baseline = persistedBaseline;
  const batch = dirty;
  dirty = new Map();
  try {
    if (targetBackend.replace) {
      await targetBackend.replace(
        [...batch].map(([key, next]) => ({
          key,
          expected: baseline.get(key) ?? null,
          next,
        })),
        () => {
          if (backend !== targetBackend || persistedBaseline !== baseline)
            throw new Error('Recovery storage context changed');
        }
      );
    } else await targetBackend.write(batch);
    for (const [key, value] of batch) {
      if (value === null) baseline.delete(key);
      else baseline.set(key, value);
      // Removing the copy only after a write succeeds keeps a stale value from overriding
      // IndexedDB on the next start.
      if (legacyKeysAwaitingPersist.delete(key)) localStorage.removeItem(key);
    }
  } catch (error) {
    // Keep the failed changes queued for the next write unless a newer value superseded them.
    for (const [key, value] of batch) {
      if (!dirty.has(key)) dirty.set(key, value);
    }
    reportPersistFailure(error);
  }
}

/** Persist queued changes; one transaction runs at a time and later writes coalesce into the next. */
function scheduleFlush(): Promise<void> {
  if (flushQueued && flushPromise) return flushPromise;
  flushQueued = true;
  const previous = flushPromise ?? Promise.resolve();
  const next = previous.then(() => {
    flushQueued = false;
    return flushOnce();
  });
  flushPromise = next;
  void next.finally(() => {
    if (flushPromise === next) flushPromise = null;
  });
  return next;
}

/**
 * Load persisted snapshots into memory and move localStorage snapshots into IndexedDB.
 * Safe to call more than once; failures leave storage in localStorage pass-through mode.
 */
export function hydrateRecoveryStorage(customBackend?: RecoveryBackend): Promise<void> {
  if (hydratePromise) return hydratePromise;
  hydratePromise = (async () => {
    if (!customBackend && typeof indexedDB === 'undefined') return;
    try {
      const nextBackend = customBackend ?? createIndexedDbBackend(await openDatabase());
      const persisted = await nextBackend.readAll();
      persistedBaseline = new Map(persisted.map(({ key, value }) => [key, value]));
      // Everything below runs synchronously, so no localStorage write can slip in between.
      const next = new Map(persisted.map((entry) => [entry.key, entry.value]));
      for (const key of legacyRecoveryKeys()) {
        const value = localStorage.getItem(key);
        if (value === null) continue;
        next.set(key, value);
        dirty.set(key, value);
        legacyKeysAwaitingPersist.add(key);
      }
      mirror = next;
      backend = nextBackend;
      await scheduleFlush();
    } catch (error) {
      console.warn('[recoveryStorage] IndexedDB unavailable; using localStorage:', error);
    }
  })();
  return hydratePromise;
}

/**
 * Bootstrap helper: wait for hydration, but never block startup on a slow IndexedDB. If the
 * deadline passes, the app starts in pass-through mode and hydration finishes in the background;
 * anything written to localStorage meanwhile is migrated as the newer value.
 */
export function hydrateRecoveryStorageWithin(timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    hydrateRecoveryStorage(),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

export const recoveryStorage = {
  getItem(key: string): string | null {
    return mirror ? (mirror.get(key) ?? null) : localStorage.getItem(key);
  },
  setItem(key: string, value: string): void {
    if (!mirror) {
      localStorage.setItem(key, value);
      return;
    }
    mirror.set(key, value);
    mirrorRevision++;
    dirty.set(key, value);
    void scheduleFlush();
  },
  removeItem(key: string): void {
    if (!mirror) {
      localStorage.removeItem(key);
      return;
    }
    mirror.delete(key);
    mirrorRevision++;
    dirty.set(key, null);
    void scheduleFlush();
  },
};

/** Resolves once every queued change has been written (or has failed). */
export function flushRecoveryStorage(): Promise<void> {
  return flushPromise ?? Promise.resolve();
}

/** Read actual persisted values; never use the optimistic in-memory mirror as proof of save. */
export async function readPersistedRecoveryEntries(
  keys: readonly string[]
): Promise<Map<string, string | null>> {
  await hydrateRecoveryStorage();
  if (!backend || !mirror) throw new Error('完整恢复需要可用的 IndexedDB 源码存储');
  const entries = backend.readKeys ? await backend.readKeys(keys) : await backend.readAll();
  if (
    entries.some(
      (entry) => !entry || typeof entry.key !== 'string' || typeof entry.value !== 'string'
    )
  )
    throw new Error('本机源码存储记录已损坏，恢复日志已保留');
  const values = new Map(entries.map(({ key, value }) => [key, value]));
  return new Map(keys.map((key) => [key, values.get(key) ?? null]));
}

/**
 * Serialize with ordinary auto-save, then atomically compare and install the source/index pair.
 * The caller must retain its journal until a later persisted read-back and source fence succeed.
 * A new edit during the transaction is preserved in the mirror and makes this operation fail.
 */
export async function replaceRecoveryEntriesDurably(
  entries: readonly RecoveryReplacement[],
  guard: () => void
): Promise<void> {
  const frozen = entries.map((entry) => ({ ...entry }));
  if (
    !frozen.length ||
    new Set(frozen.map((entry) => entry.key)).size !== frozen.length ||
    frozen.some((entry) => !entry.key.startsWith(RECOVERY_KEY_PREFIX))
  )
    throw new Error('Invalid recovery replacement keys');
  guard();
  await hydrateRecoveryStorage();
  guard();
  const targetBackend = backend;
  if (!targetBackend?.replace || !mirror) throw new Error('完整恢复需要可用的 IndexedDB 条件写入');
  const previous = flushPromise ?? Promise.resolve();
  const operation = previous.then(async () => {
    guard();
    if (dirty.size) throw new Error('本机自动保存尚未落盘，恢复日志已保留');
    const revision = mirrorRevision;
    const check = () => {
      guard();
      const currentMirror = mirror;
      if (
        backend !== targetBackend ||
        !currentMirror ||
        revision !== mirrorRevision ||
        frozen.some((entry) => (currentMirror.get(entry.key) ?? null) !== entry.expected)
      )
        throw new Error('本机源码在恢复期间已变化，恢复日志已保留');
    };
    check();
    await targetBackend.replace!(frozen, check);
    check();
    for (const { key, next } of frozen) {
      if (next === null) {
        mirror!.delete(key);
        persistedBaseline.delete(key);
      } else {
        mirror!.set(key, next);
        persistedBaseline.set(key, next);
      }
    }
    mirrorRevision++;
  });
  // Keep the auto-save queue usable after a failed conditional install.
  const settled = operation.catch(() => undefined);
  flushPromise = settled;
  void settled.then(() => {
    if (flushPromise === settled) flushPromise = null;
  });
  return operation;
}

export function __resetRecoveryStorageForTests(): void {
  mirror = null;
  persistedBaseline = new Map();
  backend = null;
  hydratePromise = null;
  dirty = new Map();
  legacyKeysAwaitingPersist.clear();
  flushPromise = null;
  flushQueued = false;
  reportedPersistFailure = false;
  mirrorRevision = 0;
}
