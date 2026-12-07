import { getAuthSession, subscribeAuthSession } from '../../stores/authStore';

const LOCK_NAME = 'innocad-modeling-mutation-v1';
const live = new WeakSet<ModelingMutationLease>();
let fallback: Promise<unknown> = Promise.resolve();

export interface ModelingMutationLease {
  readonly crossContext: boolean;
  readonly signal: AbortSignal;
  assertCurrent(): void;
}
export function assertModelingMutation(lease: ModelingMutationLease) {
  if (!live.has(lease)) throw new Error('建模存储事务已结束或无效');
  lease.assertCurrent();
}

/** Serializes metadata writers; a multi-store restore requires native cross-tab locking. */
export async function withModelingMutation<T>(
  operation: (lease: ModelingMutationLease) => T | Promise<T>,
  options: { signal?: AbortSignal; requireCrossContext?: boolean; guard?: () => boolean } = {}
): Promise<T> {
  const ownerId = getAuthSession()?.user.userId ?? null;
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  const controller = new AbortController();
  const cancel = () =>
    controller.abort(options.signal?.reason ?? new DOMException('Cancelled', 'AbortError'));
  const unsubscribe = subscribeAuthSession(() => {
    if ((getAuthSession()?.user.userId ?? null) !== ownerId)
      controller.abort(new Error('Model/account changed / 模型或账户已变化'));
  });
  options.signal?.addEventListener('abort', cancel, { once: true });
  if (options.signal?.aborted) cancel();
  const check = () => {
    if (controller.signal.aborted) throw controller.signal.reason;
    if ((getAuthSession()?.user.userId ?? null) !== ownerId || options.guard?.() === false)
      throw new Error('Model/account changed / 模型或账户已变化');
  };
  const run = async () => {
    check();
    const lease: ModelingMutationLease = {
      crossContext: Boolean(locks),
      signal: controller.signal,
      assertCurrent: check,
    };
    live.add(lease);
    try {
      return await operation(lease);
    } finally {
      live.delete(lease);
    }
  };
  try {
    check();
    if (options.requireCrossContext && !locks)
      throw new Error('此环境不支持跨标签页存储锁，完整工程恢复尚未执行');
    if (locks)
      return await locks.request(LOCK_NAME, { mode: 'exclusive', signal: controller.signal }, run);
    // This realm-only fallback supports ordinary local edits, never full cloud installation.
    const result = fallback.then(run, run);
    fallback = result.catch(() => undefined);
    return await result;
  } finally {
    unsubscribe();
    options.signal?.removeEventListener('abort', cancel);
  }
}
