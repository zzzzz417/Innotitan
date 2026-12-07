const KNOWN_INDEXED_DB_NAMES = ['innocad-conversation-images'] as const;

type IndexedDbFactoryWithEnumeration = Pick<IDBFactory, 'deleteDatabase'> & {
  databases?: () => Promise<Array<{ name?: string }>>;
};

export interface BrowserDataCleanupEnvironment {
  localStorage: Pick<Storage, 'clear'>;
  sessionStorage: Pick<Storage, 'clear'>;
  indexedDb?: IndexedDbFactoryWithEnumeration;
  cacheStorage?: Pick<CacheStorage, 'keys' | 'delete'>;
}

function deleteIndexedDbDatabase(
  factory: Pick<IDBFactory, 'deleteDatabase'>,
  name: string
): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = factory.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () =>
      reject(request.error ?? new Error(`Failed to delete IndexedDB database: ${name}`));
    request.onblocked = () => reject(new Error(`IndexedDB database deletion is blocked: ${name}`));
  });
}

async function listIndexedDbNames(factory: IndexedDbFactoryWithEnumeration): Promise<string[]> {
  const names = new Set<string>(KNOWN_INDEXED_DB_NAMES);
  if (!factory.databases) return [...names];

  try {
    const databases = await factory.databases();
    for (const database of databases) {
      if (database.name) names.add(database.name);
    }
  } catch {
    // Some browsers expose databases() but reject access. The known app databases still provide
    // a useful compatibility fallback.
  }
  return [...names];
}

function defaultEnvironment(): BrowserDataCleanupEnvironment {
  return {
    localStorage: window.localStorage,
    sessionStorage: window.sessionStorage,
    indexedDb: typeof indexedDB === 'undefined' ? undefined : indexedDB,
    cacheStorage: typeof caches === 'undefined' ? undefined : caches,
  };
}

export async function clearBrowserData(
  environment: BrowserDataCleanupEnvironment = defaultEnvironment()
): Promise<void> {
  const failures: unknown[] = [];

  if (environment.indexedDb) {
    const databaseNames = await listIndexedDbNames(environment.indexedDb);
    const results = await Promise.allSettled(
      databaseNames.map((name) => deleteIndexedDbDatabase(environment.indexedDb!, name))
    );
    failures.push(...results.filter((result) => result.status === 'rejected'));
  }

  if (environment.cacheStorage) {
    try {
      const cacheNames = await environment.cacheStorage.keys();
      await Promise.all(cacheNames.map((name) => environment.cacheStorage!.delete(name)));
    } catch (error) {
      failures.push(error);
    }
  }

  try {
    environment.localStorage.clear();
  } catch (error) {
    failures.push(error);
  }

  try {
    environment.sessionStorage.clear();
  } catch (error) {
    failures.push(error);
  }

  if (failures.length > 0) {
    throw new Error(`Failed to clear ${failures.length} browser data store(s)`);
  }
}
