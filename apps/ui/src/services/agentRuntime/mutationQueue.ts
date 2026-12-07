type Task<T> = () => Promise<T>;

/** Serializes side-effecting Agent tools and replays completed idempotent mutations. */
export class KeyedMutationQueue {
  private tails = new Map<string, Promise<unknown>>();
  private completed = new Map<string, unknown>();

  run<T>(key: string, task: Task<T>, idempotencyKey?: string): Promise<T> {
    if (idempotencyKey && this.completed.has(idempotencyKey)) {
      return Promise.resolve(this.completed.get(idempotencyKey) as T);
    }
    const previous = this.tails.get(key) ?? Promise.resolve();
    const current = previous
      .catch(() => undefined)
      .then(async () => {
        if (idempotencyKey && this.completed.has(idempotencyKey)) {
          return this.completed.get(idempotencyKey) as T;
        }
        const result = await task();
        if (idempotencyKey) {
          this.completed.set(idempotencyKey, result);
          while (this.completed.size > 256) {
            this.completed.delete(this.completed.keys().next().value as string);
          }
        }
        return result;
      });
    this.tails.set(key, current);
    return current.finally(() => {
      if (this.tails.get(key) === current) this.tails.delete(key);
    });
  }
}

/**
 * Replay is scoped to one tool call: re-executing the same call returns its first result, while
 * a later call with identical arguments (after an undo, or once a conflict clears) runs again.
 * Without a call id there is nothing safe to replay, so no key is produced.
 */
export function buildMutationIdempotencyKey(
  operation: string,
  target: string,
  payload: string,
  toolCallId: string | undefined
): string | undefined {
  if (!toolCallId) return undefined;
  let hash = 2166136261;
  for (const char of `${operation}\0${target}\0${toolCallId}\0${payload}`) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return `${operation}:${target}:${(hash >>> 0).toString(16)}`;
}

export const aiMutationQueue = new KeyedMutationQueue();
