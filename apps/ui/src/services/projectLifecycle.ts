import { getAuthSession } from '../stores/authStore';

const prefix = 'innocad-deleted-project-v1:';
const deletedInMemory = new Set<string>();
const unpersistedDeletions = new Set<string>();
const pending = new Map<string, Promise<unknown>>();

function key(fileId: string, ownerId: string | null): string {
  return `${prefix}${encodeURIComponent(ownerId ?? 'anonymous')}:${encodeURIComponent(fileId)}`;
}

export function isProjectDeleted(
  fileId: string,
  ownerId = getAuthSession()?.user.userId ?? null
): boolean {
  if (!fileId) return false;
  const storageKey = key(fileId, ownerId);
  // Quota failures can reject writes while reads still succeed with null.
  if (unpersistedDeletions.has(storageKey)) return true;
  try {
    return localStorage.getItem(storageKey) !== null;
  } catch {
    return deletedInMemory.has(storageKey);
  }
}

/** Stable identities are never reused. Keep the marker so old snapshots cannot resurrect them. */
export function markProjectDeleted(
  fileId: string,
  ownerId = getAuthSession()?.user.userId ?? null
): void {
  const storageKey = key(fileId, ownerId);
  deletedInMemory.add(storageKey);
  try {
    localStorage.setItem(storageKey, '1');
    unpersistedDeletions.delete(storageKey);
  } catch {
    // Preserve the fence for this session when browser storage is unavailable.
    unpersistedDeletions.add(storageKey);
  }
}

/** Upper bound for waiting on another holder; Web Locks are shared by every tab of the origin. */
export const PROJECT_CLOUD_LOCK_TIMEOUT_MS = 60_000;

/** Another tab or a stalled save still holds the project; retry later instead of waiting forever. */
export class ProjectCloudLockTimeoutError extends Error {
  constructor() {
    super('项目正在其他窗口同步，稍后自动重试');
    this.name = 'ProjectCloudLockTimeoutError';
  }
}

function waitForPreviousHolder(previous: Promise<unknown>, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    previous.then(
      () => undefined,
      () => undefined
    ),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ProjectCloudLockTimeoutError()), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Deletion waits for an in-flight create/update; later saves observe the deletion marker. */
export async function withProjectCloudLock<T>(
  fileId: string,
  ownerId: string | null,
  operation: () => Promise<T>,
  timeoutMs = PROJECT_CLOUD_LOCK_TIMEOUT_MS
): Promise<T> {
  const lockKey = key(fileId, ownerId);
  if (typeof navigator !== 'undefined' && navigator.locks) {
    // The signal only bounds the wait; once granted, request deadlines bound the operation.
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      return await navigator.locks.request(lockKey, { signal }, operation);
    } catch (error) {
      if (signal.aborted && error === signal.reason) throw new ProjectCloudLockTimeoutError();
      throw error;
    }
  }
  const previous = pending.get(lockKey) ?? Promise.resolve();
  let release!: () => void;
  const finished = new Promise<void>((resolve) => {
    release = resolve;
  });
  // The tail settles only after every earlier holder and this caller are done, so a waiter that
  // times out never lets a later caller run beside a holder that is still working. Holders are
  // bounded by their request deadlines, as with Web Locks.
  const tail = previous.then(
    () => finished,
    () => finished
  );
  pending.set(lockKey, tail);
  void tail.then(() => {
    if (pending.get(lockKey) === tail) pending.delete(lockKey);
  });
  try {
    await waitForPreviousHolder(previous, timeoutMs);
    return await operation();
  } finally {
    release();
  }
}

export function withoutDeletedProjects<
  T extends {
    files: Record<string, string>;
    fileIds: Record<string, string>;
    renderTarget: string | null;
  },
>(tree: T): T {
  const removed = Object.keys(tree.files).filter((path) => isProjectDeleted(tree.fileIds[path]));
  if (!removed.length) return tree;
  const files = { ...tree.files },
    fileIds = { ...tree.fileIds };
  for (const path of removed) {
    delete files[path];
    delete fileIds[path];
  }
  return {
    ...tree,
    files,
    fileIds,
    renderTarget:
      tree.renderTarget && files[tree.renderTarget] !== undefined
        ? tree.renderTarget
        : (Object.keys(files).find((path) => path.endsWith('.scad')) ?? null),
  };
}
