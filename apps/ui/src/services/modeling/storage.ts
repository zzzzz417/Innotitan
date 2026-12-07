import { emptyModelingDraft, type ModelingDraft } from './contracts';
import type { ProjectStoreState } from '../../stores/projectTypes';
import { productionDraftKey } from '../production/draft';
import {
  assertModelingMutation,
  withModelingMutation,
  type ModelingMutationLease,
} from './mutation';
import { cloudReviewSchema } from '../../../../../packages/shared/src/projectModeling';

const PREFIX = 'innocad-modeling-v1:';
const MAX_BYTES = 512 * 1024;
const listeners = new Set<() => void>();
const deletedKeys = new Set<string>();
const cache = new Map<string, { raw: string | null; draft: ModelingDraft }>();

/** Same account/file identity as production review; never key by the selected tab alone. */
export function modelingScopeKey(
  state: ProjectStoreState,
  path: string | null,
  owner: string | null
) {
  const file = path ? state.files[path] : null;
  if (!file) return null;
  const identity = state.projectRoot
    ? `workspace:${state.projectRoot}\u0000${path}`
    : `file:${file.id}`;
  return productionDraftKey(owner, identity);
}

export function readModelingDraft(key: string): ModelingDraft {
  let raw: string | null = null;
  try {
    raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(PREFIX + key);
  } catch {
    raw = cache.get(key)?.raw ?? null;
  }
  const existing = cache.get(key);
  if (existing && existing.raw === raw) return existing.draft;
  let draft = emptyModelingDraft();
  if (raw && raw.length <= MAX_BYTES) {
    try {
      const parsed = cloudReviewSchema.safeParse(JSON.parse(raw));
      if (parsed.success) draft = parsed.data;
    } catch {
      /* An invalid saved draft must never become executable input. */
    }
  }
  if (cache.size > 64) cache.delete(cache.keys().next().value!);
  cache.set(key, { raw, draft });
  return draft;
}

/** Sync must distinguish an empty ledger from corrupt/inaccessible local storage. */
export function readModelingDraftForSync(key: string): ModelingDraft {
  if (deletedKeys.has(key)) throw new Error('This model was deleted / 此模型已删除');
  const raw = localStorage.getItem(PREFIX + key);
  if (raw === null) return emptyModelingDraft();
  if (new TextEncoder().encode(raw).length > MAX_BYTES)
    throw new Error('本机建模记录超过大小限制，未同步');
  try {
    return cloudReviewSchema.parse(JSON.parse(raw));
  } catch {
    throw new Error('本机建模记录已损坏或包含不支持的字段，未同步');
  }
}

export function replaceModelingDraftInMutation(
  key: string,
  draft: ModelingDraft,
  expectedRevision: number,
  lease: ModelingMutationLease,
  notify = true
) {
  assertModelingMutation(lease);
  if (deletedKeys.has(key)) throw new Error('This model was deleted / 此模型已删除');
  const current = readModelingDraftForSync(key);
  if (current.revision !== expectedRevision)
    throw new Error('Specification changed. Reload before saving / 规格已变更，请刷新后重试');
  const next = cloudReviewSchema.parse({ ...draft, revision: expectedRevision + 1 });
  const raw = JSON.stringify(next);
  if (new TextEncoder().encode(raw).length > MAX_BYTES)
    throw new Error('Modeling review exceeds local storage limit / 建模报告超出本地大小限制');
  assertModelingMutation(lease);
  localStorage.setItem(PREFIX + key, raw);
  cache.set(key, { raw, draft: next });
  if (notify) notifyModelingDrafts();
  return next;
}

export async function saveModelingDraft(
  key: string,
  draft: ModelingDraft,
  expectedRevision: number,
  signal?: AbortSignal,
  guard?: () => boolean
) {
  const frozen = cloudReviewSchema.parse(draft);
  return withModelingMutation(
    (lease) => replaceModelingDraftInMutation(key, frozen, expectedRevision, lease),
    { signal, guard }
  );
}

/** Exact persisted value for conditional recovery; absence differs from an empty saved ledger. */
export function readModelingDraftSnapshot(key: string): string | null {
  readModelingDraftForSync(key);
  return localStorage.getItem(PREFIX + key);
}

export function validateModelingDraftSnapshot(raw: string | null) {
  if (raw === null) return null;
  if (typeof raw !== 'string' || new TextEncoder().encode(raw).length > MAX_BYTES)
    throw new Error('恢复规格记录超出大小限制');
  return cloudReviewSchema.parse(JSON.parse(raw));
}

/** Restore/rollback exact journal values; never overwrite a later edit or resurrect a deletion. */
export function replaceModelingDraftSnapshotInMutation(
  key: string,
  expected: string | null,
  next: string | null,
  lease: ModelingMutationLease
) {
  assertModelingMutation(lease);
  validateModelingDraftSnapshot(expected);
  const draft = validateModelingDraftSnapshot(next);
  if (readModelingDraftSnapshot(key) !== expected)
    throw new Error('恢复期间规格已被修改，已保留当前记录');
  assertModelingMutation(lease);
  if (next === null) localStorage.removeItem(PREFIX + key);
  else localStorage.setItem(PREFIX + key, next);
  if (draft) cache.set(key, { raw: next, draft });
  else cache.delete(key);
}

export function notifyModelingDrafts() {
  listeners.forEach((listener) => listener());
}

export function subscribeModelingDraft(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(PREFIX)) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export async function removeModelingDraft(key: string) {
  // Fence already queued writes immediately; physical deletion follows the shared transaction lock.
  deletedKeys.add(key);
  return withModelingMutation(() => {
    localStorage.removeItem(PREFIX + key);
    cache.delete(key);
    notifyModelingDrafts();
  });
}

/** Stage new imported identities together; storage failure leaves no partial ledger behind. */
export async function saveNewModelingDrafts(
  entries: Array<{ key: string; draft: ModelingDraft }>,
  guard?: () => boolean,
  signal?: AbortSignal
) {
  const frozen = entries.map(({ key, draft }) => ({ key, draft: cloudReviewSchema.parse(draft) }));
  return withModelingMutation(
    (lease) => {
      assertModelingMutation(lease);
      const unique = new Set<string>();
      const prepared = frozen.map(({ key, draft }) => {
        if (unique.has(key) || deletedKeys.has(key) || localStorage.getItem(PREFIX + key) !== null)
          throw new Error('Imported review identity already exists / 导入验收身份已存在');
        unique.add(key);
        const next = cloudReviewSchema.parse({ ...draft, revision: 1 });
        const raw = JSON.stringify(next);
        if (new TextEncoder().encode(raw).length > MAX_BYTES)
          throw new Error('Imported review exceeds storage limit / 导入验收超过存储限制');
        return { key, draft: next, raw };
      });
      const written: string[] = [];
      const rollbackNow = () => {
        for (const key of written) {
          const expected = prepared.find((item) => item.key === key)!;
          const current = localStorage.getItem(PREFIX + key);
          if (current === null) continue;
          if (current !== expected.raw)
            throw new Error('Imported review changed before rollback / 回滚前导入规格已变化');
        }
        // Preflight every entry before removing any; a later conflict must not partially roll back.
        for (const key of written) {
          localStorage.removeItem(PREFIX + key);
          cache.delete(key);
        }
      };
      try {
        for (const item of prepared) {
          assertModelingMutation(lease);
          localStorage.setItem(PREFIX + item.key, item.raw);
          written.push(item.key);
          cache.set(item.key, { raw: item.raw, draft: item.draft });
        }
      } catch (error) {
        rollbackNow();
        throw error;
      }
      return { rollback: () => withModelingMutation(rollbackNow), notify: notifyModelingDrafts };
    },
    { guard, signal }
  );
}
