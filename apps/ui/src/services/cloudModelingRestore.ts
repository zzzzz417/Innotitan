import { z } from 'zod';
import { getAuthSession } from '../stores/authStore';
import { createRandomId } from '../utils/randomId';
import { productionDraftKey } from './production/draft';
import { validateCloudModelingTree, type ModelingSourceTree } from './cloudModelingContract';
import type { PreparedCloudModeling } from './cloudModelingSnapshot';
import {
  validateAutoSaveRecoverySnapshot,
  parseAutoSaveRecoveryPayload,
  readAutoSaveRecoverySnapshot,
  replaceExactAutoSaveRecoverySnapshot,
  type AutoSaveRecoverySnapshot,
} from './localAutoSave';
import { emptyModelingDraft } from './modeling/contracts';
import {
  assertModelingMutation,
  withModelingMutation,
  type ModelingMutationLease,
} from './modeling/mutation';
import {
  notifyModelingDrafts,
  readModelingDraftSnapshot,
  validateModelingDraftSnapshot,
  replaceModelingDraftSnapshotInMutation,
} from './modeling/storage';
import {
  emptyReferenceDocument,
  validateReferenceDocument,
  type ReferenceDocument,
} from './referenceAssets/document';
import {
  readReferenceDocumentSnapshot,
  replaceReferenceSnapshotsInMutation,
  notifyReferenceDocuments,
} from './referenceAssets/storage';
import { portableReferences } from './referenceAssets/portable';
import type { ProjectExportData } from '../utils/projectZip';
import { writeModelingRecoveryActivation } from './modelingRecoveryActivation';

const DATABASE = 'innocad-modeling-restore';
const HINT_PREFIX = 'innocad-modeling-restore-pending:';
export function hasModelingRestoreHint(ownerId: string): boolean {
  return localStorage.getItem(HINT_PREFIX + ownerId) !== null;
}
export function clearStaleModelingRestoreHint(ownerId: string, expectedId: string): void {
  if (localStorage.getItem(HINT_PREFIX + ownerId) === expectedId)
    localStorage.removeItem(HINT_PREFIX + ownerId);
}
export function modelingRestoreHintId(ownerId: string): string | null {
  return localStorage.getItem(HINT_PREFIX + ownerId);
}
const headerSchema = z
  .object({
    schemaVersion: z.union([z.literal(1), z.literal(2)]),
    ownerId: z.string().min(1).max(512),
    id: z.string().min(1).max(128),
    phase: z.enum(['prepared', 'installing', 'installed', 'rolling-back']),
    createdAt: z.number().finite(),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export type ModelingRestoreHeader = z.infer<typeof headerSchema>;
interface RestoreEntry {
  scope: string;
  beforeReview: string | null;
  afterReview: string | null;
  beforeReferences: ReferenceDocument | null;
  afterReferences: ReferenceDocument | null;
}
export interface ModelingRestoreSnapshot {
  root: string | null;
  before: ModelingSourceTree | null;
  after: ModelingSourceTree;
  entries: RestoreEntry[];
  source?: {
    kind: 'local-recovery';
    before: AutoSaveRecoverySnapshot;
    after: AutoSaveRecoverySnapshot;
  };
}
export interface ModelingRestoreRecord extends ModelingRestoreHeader {
  snapshot: ModelingRestoreSnapshot;
}
export interface ModelingRestoreContext {
  ownerId: string;
  signal?: AbortSignal;
  /** Source/identity/deletion fence, captured before download or admission by the workspace adapter. */
  guard: () => boolean;
}
let databasePromise: Promise<IDBDatabase> | null = null;
function openDatabase(): Promise<IDBDatabase> {
  if (databasePromise) return databasePromise;
  const attempt = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('恢复日志存储不可用'));
      return;
    }
    const request = indexedDB.open(DATABASE, 1);
    let failed = false;
    request.onupgradeneeded = () => {
      request.result.createObjectStore('journals');
      request.result.createObjectStore('snapshots');
    };
    request.onerror = request.onblocked = () => {
      failed = true;
      reject(request.error ?? new Error('无法打开恢复日志；请关闭旧版本窗口后重试'));
    };
    request.onsuccess = () => {
      const db = request.result;
      if (failed) {
        db.close();
        return;
      }
      db.onversionchange = () => {
        db.close();
        databasePromise = null;
      };
      resolve(db);
    };
  });
  databasePromise = attempt.catch((error) => {
    databasePromise = null;
    throw error;
  });
  return databasePromise;
}
function assertOwner(ownerId: string) {
  if (!ownerId || getAuthSession()?.user.userId !== ownerId) throw new Error('恢复账户已变化');
}
function check(lease: ModelingMutationLease, ownerId: string) {
  assertModelingMutation(lease);
  assertOwner(ownerId);
  if (!lease.crossContext) throw new Error('完整恢复需要跨标签页存储锁');
}
function run<T>(
  context: ModelingRestoreContext,
  operation: (lease: ModelingMutationLease) => Promise<T>
) {
  assertOwner(context.ownerId);
  return withModelingMutation(operation, {
    signal: context.signal,
    requireCrossContext: true,
    guard: () => {
      assertOwner(context.ownerId);
      return context.guard();
    },
  });
}
function scopeFor(ownerId: string, root: string | null, path: string, id: string) {
  return productionDraftKey(ownerId, root ? `workspace:${root}\u0000${path}` : `file:${id}`);
}
function sourceScopes(ownerId: string, root: string | null, tree: ModelingSourceTree | null) {
  return Object.entries(tree?.fileIds ?? {})
    .filter(([path]) => path.toLowerCase().endsWith('.scad'))
    .map(([path, id]) => ({ id, scope: scopeFor(ownerId, root, path, id) }));
}
function sameTree(left: ModelingSourceTree | null, right: ModelingSourceTree | null): boolean {
  if (!left || !right) return left === right;
  return (
    left.renderTarget === right.renderTarget &&
    Object.keys(left.files).length === Object.keys(right.files).length &&
    Object.keys(left.files).every(
      (path) =>
        left.files[path] === right.files[path] && left.fileIds?.[path] === right.fileIds?.[path]
    )
  );
}
function sameSource(left: AutoSaveRecoverySnapshot, right: AutoSaveRecoverySnapshot): boolean {
  return (
    left.ownerId === right.ownerId &&
    left.tabId === right.tabId &&
    left.raw === right.raw &&
    left.indexRaw === right.indexRaw
  );
}
function validateSnapshot(snapshot: ModelingRestoreSnapshot, ownerId: string) {
  if (
    !snapshot ||
    (snapshot.root !== null &&
      (typeof snapshot.root !== 'string' || !snapshot.root || snapshot.root.length > 2048))
  )
    throw new Error('恢复工作区身份无效');
  for (const tree of [snapshot.before, snapshot.after])
    if (tree) validateCloudModelingTree(tree, { schemaVersion: 1, files: {} });
  if (!snapshot.after) throw new Error('恢复日志缺少目标源码');
  if (snapshot.source) {
    if (snapshot.root !== null || snapshot.source.kind !== 'local-recovery')
      throw new Error('此恢复目标需要原生文件安装器');
    const source = snapshot.source;
    for (const [destination, tree] of [
      [source.before, snapshot.before],
      [source.after, snapshot.after],
    ] as const) {
      validateAutoSaveRecoverySnapshot(destination);
      if (destination.ownerId !== ownerId || destination.tabId !== source.before.tabId)
        throw new Error('恢复日志的源码目标身份不匹配');
      const payload = parseAutoSaveRecoveryPayload(destination.raw);
      const persisted = payload
        ? { files: payload.files, fileIds: payload.fileIds, renderTarget: payload.renderTarget! }
        : null;
      if (!sameTree(persisted, tree)) throw new Error('恢复日志的源码与持久快照不一致');
    }
    const expectedIndex = JSON.parse(source.before.indexRaw ?? '[]') as string[];
    if (!expectedIndex.includes(source.before.tabId)) expectedIndex.push(source.before.tabId);
    if (JSON.stringify(expectedIndex) !== JSON.stringify(JSON.parse(source.after.indexRaw ?? '[]')))
      throw new Error('恢复不能更改其他标签的启动索引');
  }
  const scopes = new Set(
    [
      ...sourceScopes(ownerId, snapshot.root, snapshot.before),
      ...sourceScopes(ownerId, snapshot.root, snapshot.after),
    ].map((x) => x.scope)
  );
  if (
    !Array.isArray(snapshot.entries) ||
    snapshot.entries.length !== scopes.size ||
    scopes.size > 256
  )
    throw new Error('恢复日志文件关联无效');
  let originalBytes = 0,
    triangles = 0,
    reviewBytes = 0;
  for (const entry of snapshot.entries) {
    if (!scopes.delete(entry.scope)) throw new Error('恢复日志包含重复或其他账户的文件');
    for (const raw of [entry.beforeReview, entry.afterReview]) {
      const review = validateModelingDraftSnapshot(raw);
      if (review && !Number.isSafeInteger(review.revision)) throw new Error('恢复规格修订无效');
      reviewBytes += raw ? new TextEncoder().encode(raw).length : 0;
    }
    for (const document of [entry.beforeReferences, entry.afterReferences]) {
      if (document === null) continue;
      const valid = validateReferenceDocument(document);
      if (!Number.isSafeInteger(valid.revision)) throw new Error('恢复参考修订无效');
      for (const item of valid.items) {
        originalBytes += item.sourceBytes;
        triangles += item.triangles;
      }
    }
  }
  // Before and after are both retained. Bound the complete operation, not only each file.
  if (originalBytes > 100 * 1024 * 1024 || triangles > 1_000_000 || reviewBytes > 16 * 1024 * 1024)
    throw new Error('恢复日志超过工程预算；尚未修改本机工程');
}

/** Hash metadata and typed-array bytes without expanding mesh buffers into numeric JSON. */
async function fingerprint(value: unknown, guard: () => void): Promise<string> {
  let bytes = 0,
    nodes = 0;
  const active = new WeakSet<object>();
  const digest = async (input: Uint8Array) => {
    guard();
    const result = await crypto.subtle.digest('SHA-256', Uint8Array.from(input));
    guard();
    return Array.from(new Uint8Array(result), (b) => b.toString(16).padStart(2, '0')).join('');
  };
  const walk = async (input: unknown, depth: number): Promise<unknown> => {
    if (++nodes > 2_000_000 || depth > 32) throw new Error('恢复日志结构超出限制');
    if (nodes % 1024 === 0) guard();
    if (input === null) return ['null'];
    if (input === undefined) return ['undefined'];
    if (typeof input === 'string') {
      bytes += new TextEncoder().encode(input).length;
    }
    if (bytes > 256 * 1024 * 1024) throw new Error('恢复日志超过存储预算');
    if (['string', 'boolean', 'number'].includes(typeof input)) {
      if (typeof input === 'number' && !Number.isFinite(input))
        throw new Error('恢复日志包含非法数值');
      return [typeof input, input];
    }
    if (typeof input !== 'object' || !input) throw new Error('恢复日志包含不支持的数据');
    if (ArrayBuffer.isView(input)) {
      bytes += input.byteLength;
      if (bytes > 256 * 1024 * 1024) throw new Error('恢复日志超过存储预算');
      return [
        'buffer',
        Object.prototype.toString.call(input),
        input.byteLength,
        await digest(new Uint8Array(input.buffer, input.byteOffset, input.byteLength)),
      ];
    }
    if (active.has(input)) throw new Error('恢复日志包含循环引用');
    active.add(input);
    const entries: unknown[] = [];
    if (Array.isArray(input)) {
      for (const child of input) entries.push(await walk(child, depth + 1));
    } else {
      // IndexedDB/structured clones may come from another realm. Check the plain-object
      // prototype shape instead of the identity of this window's Object.prototype.
      const prototype = Object.getPrototypeOf(input);
      if (
        Object.prototype.toString.call(input) !== '[object Object]' ||
        (prototype !== null && Object.getPrototypeOf(prototype) !== null)
      )
        throw new Error('恢复日志包含不支持的对象');
      for (const key of Object.keys(input).sort())
        entries.push([key, await walk((input as Record<string, unknown>)[key], depth + 1)]);
    }
    active.delete(input);
    return [Array.isArray(input) ? 'array' : 'object', entries];
  };
  return digest(new TextEncoder().encode(JSON.stringify(await walk(value, 0))));
}

async function readRecord(ownerId: string): Promise<ModelingRestoreRecord | null> {
  assertOwner(ownerId);
  const database = await openDatabase();
  const record = await new Promise<ModelingRestoreRecord | null>((resolve, reject) => {
    const tx = database.transaction(['journals', 'snapshots'], 'readonly');
    let result: ModelingRestoreRecord | null = null,
      failure: unknown;
    tx.oncomplete = () => resolve(result);
    tx.onerror = tx.onabort = () => reject(failure ?? tx.error ?? new Error('恢复日志读取失败'));
    const request = tx.objectStore('journals').get(ownerId);
    request.onsuccess = () => {
      try {
        if (request.result === undefined) return;
        const header = headerSchema.parse(request.result);
        if (header.ownerId !== ownerId) throw new Error('恢复日志账户不匹配');
        const payload = tx.objectStore('snapshots').get(header.id);
        payload.onsuccess = () => {
          result = { ...header, snapshot: payload.result };
        };
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
  });
  assertOwner(ownerId);
  return record;
}

/** Journal phase changes are atomic and never rewrite the large original/cache buffers. */
async function writeRecord(
  ownerId: string,
  expected: ModelingRestoreHeader | null,
  next: ModelingRestoreHeader | null,
  snapshot: ModelingRestoreSnapshot | undefined,
  lease: ModelingMutationLease
) {
  check(lease, ownerId);
  const database = await openDatabase();
  check(lease, ownerId);
  await new Promise<void>((resolve, reject) => {
    const tx = database.transaction(['journals', 'snapshots'], 'readwrite', {
      durability: 'strict',
    });
    let failure: unknown;
    const fail = (error: unknown) => {
      failure = error;
      try {
        tx.abort();
      } catch {
        /* terminal */
      }
    };
    const abort = () => fail(lease.signal.reason);
    lease.signal.addEventListener('abort', abort, { once: true });
    const cleanup = () => lease.signal.removeEventListener('abort', abort);
    tx.oncomplete = () => {
      cleanup();
      resolve();
    };
    tx.onerror = tx.onabort = () => {
      cleanup();
      reject(failure ?? tx.error ?? new Error('恢复日志写入失败'));
    };
    const store = tx.objectStore('journals'),
      request = store.get(ownerId);
    request.onsuccess = () => {
      try {
        check(lease, ownerId);
        const current = request.result === undefined ? null : headerSchema.parse(request.result);
        if (JSON.stringify(current) !== JSON.stringify(expected))
          throw new Error('恢复日志已变化或存在未完成的恢复');
        if (next) {
          store.put(next, ownerId);
          if (snapshot) tx.objectStore('snapshots').add(snapshot, next.id);
        } else {
          store.delete(ownerId);
          if (expected) tx.objectStore('snapshots').delete(expected.id);
        }
      } catch (error) {
        fail(error);
      }
    };
  });
  if (!next && expected) clearStaleModelingRestoreHint(ownerId, expected.id);
}
function header(record: ModelingRestoreRecord): ModelingRestoreHeader {
  return headerSchema.parse(
    Object.fromEntries(Object.entries(record).filter(([key]) => key !== 'snapshot'))
  );
}
async function checkedRecord(
  context: ModelingRestoreContext,
  id: string,
  lease: ModelingMutationLease
) {
  check(lease, context.ownerId);
  const record = await readRecord(context.ownerId);
  if (!record || record.id !== id) throw new Error('恢复记录不存在或已被替换');
  check(lease, context.ownerId);
  validateSnapshot(record.snapshot, context.ownerId);
  if ((record.schemaVersion === 2) !== Boolean(record.snapshot.source))
    throw new Error('恢复日志缺少受支持的源码目标');
  if ((await fingerprint(record.snapshot, () => check(lease, context.ownerId))) !== record.digest)
    throw new Error('恢复记录校验失败，原日志已保留');
  return record;
}

/** Persist the complete before/after image before the first metadata write. */
export async function prepareModelingRestore(
  input: {
    root: string | null;
    before: ModelingSourceTree | null;
    after: ModelingSourceTree;
    prepared: PreparedCloudModeling;
    source?: ModelingRestoreSnapshot['source'];
  },
  context: ModelingRestoreContext
): Promise<ModelingRestoreHeader> {
  const frozen = structuredClone(input);
  return run(context, async (lease) => {
    check(lease, context.ownerId);
    for (const tree of [frozen.before, frozen.after])
      if (tree) validateCloudModelingTree(tree, { schemaVersion: 1, files: {} });
    const beforeScopes = sourceScopes(context.ownerId, frozen.root, frozen.before);
    const afterScopes = sourceScopes(context.ownerId, frozen.root, frozen.after);
    const ids = new Set(afterScopes.map((x) => x.id));
    if (
      Object.keys(frozen.prepared.reviews).some((id) => !ids.has(id)) ||
      Object.keys(frozen.prepared.references).some((id) => !ids.has(id))
    )
      throw new Error('恢复元数据包含不存在的文件');
    const entries: RestoreEntry[] = [];
    const scopes = new Map([...beforeScopes, ...afterScopes].map((x) => [x.scope, x]));
    const desired = new Map(afterScopes.map((x) => [x.scope, x.id]));
    for (const scope of scopes.keys()) {
      const beforeReview = readModelingDraftSnapshot(scope);
      const beforeReferences = await readReferenceDocumentSnapshot(scope);
      check(lease, context.ownerId);
      const id = desired.get(scope);
      const review = id ? (frozen.prepared.reviews[id] ?? emptyModelingDraft()) : null;
      const afterReview = review
        ? JSON.stringify({
            ...review,
            revision: (validateModelingDraftSnapshot(beforeReview)?.revision ?? 0) + 1,
            report: review.report ? { ...review.report, requiresReview: true } : null,
          })
        : null;
      const afterReferences = validateReferenceDocument({
        ...(id
          ? (frozen.prepared.references[id] ?? emptyReferenceDocument())
          : emptyReferenceDocument()),
        revision: (beforeReferences?.revision ?? 0) + 1,
        assetSetId: createRandomId(),
      });
      entries.push({ scope, beforeReview, afterReview, beforeReferences, afterReferences });
    }
    const snapshot: ModelingRestoreSnapshot = {
      root: frozen.root,
      before: frozen.before,
      after: frozen.after,
      entries,
      ...(frozen.source ? { source: frozen.source } : {}),
    };
    validateSnapshot(snapshot, context.ownerId);
    if (snapshot.source) {
      const persisted = await readAutoSaveRecoverySnapshot(
        context.ownerId,
        snapshot.source.before.tabId
      );
      check(lease, context.ownerId);
      if (!sameSource(persisted, snapshot.source.before))
        throw new Error('准备恢复时本机源码已变化');
    }
    const next: ModelingRestoreHeader = {
      schemaVersion: snapshot.source ? 2 : 1,
      ownerId: context.ownerId,
      id: createRandomId(),
      phase: 'prepared',
      createdAt: Date.now(),
      digest: await fingerprint(snapshot, () => check(lease, context.ownerId)),
    };
    if (next.schemaVersion === 2) {
      if (await peekModelingRestore(context.ownerId)) throw new Error('存在未完成的恢复');
      check(lease, context.ownerId);
      // The hint is written first. A crash before the journal transaction leaves a harmless
      // stale hint; a committed journal can never be missed by ordinary editor startup.
      localStorage.setItem(HINT_PREFIX + context.ownerId, next.id);
    }
    try {
      await writeRecord(context.ownerId, null, next, snapshot, lease);
    } catch (error) {
      if (next.schemaVersion === 2) clearStaleModelingRestoreHint(context.ownerId, next.id);
      throw error;
    }
    return next;
  });
}

export async function getPendingModelingRestore(context: ModelingRestoreContext) {
  return run(context, async (lease) => {
    const pending = await readRecord(context.ownerId);
    check(lease, context.ownerId);
    return pending ? checkedRecord(context, pending.id, lease) : null;
  });
}

/** Startup discovery reads only the small header; it does not load original mesh buffers. */
export async function peekModelingRestore(ownerId: string): Promise<ModelingRestoreHeader | null> {
  assertOwner(ownerId);
  const database = await openDatabase();
  const pending = await new Promise<ModelingRestoreHeader | null>((resolve, reject) => {
    const tx = database.transaction('journals', 'readonly');
    let value: ModelingRestoreHeader | null = null,
      failure: unknown;
    tx.oncomplete = () => resolve(value);
    tx.onerror = tx.onabort = () => reject(failure ?? tx.error ?? new Error('恢复状态读取失败'));
    const request = tx.objectStore('journals').get(ownerId);
    request.onsuccess = () => {
      try {
        if (request.result !== undefined) value = headerSchema.parse(request.result);
        if (value && value.ownerId !== ownerId) throw new Error('恢复日志账户不匹配');
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
  });
  assertOwner(ownerId);
  return pending;
}

/** Check every target before changing any, including recovery from a partially written ledger set. */
async function inspectTargets(record: ModelingRestoreRecord, lease: ModelingMutationLease) {
  const states = [];
  for (const entry of record.snapshot.entries) {
    check(lease, record.ownerId);
    const review = readModelingDraftSnapshot(entry.scope);
    const references = await readReferenceDocumentSnapshot(entry.scope);
    check(lease, record.ownerId);
    const key = await fingerprint(references, () => check(lease, record.ownerId));
    const before = await fingerprint(entry.beforeReferences, () => check(lease, record.ownerId));
    const after = await fingerprint(entry.afterReferences, () => check(lease, record.ownerId));
    if (
      (review !== entry.beforeReview && review !== entry.afterReview) ||
      (key !== before && key !== after)
    )
      throw new Error('恢复目标已有后续修改；日志和当前工程均已保留');
    states.push({ entry, review, references, referenceAfter: key === after });
  }
  return states;
}

async function installMetadata(
  record: ModelingRestoreRecord,
  states: Awaited<ReturnType<typeof inspectTargets>>,
  rollback: boolean,
  lease: ModelingMutationLease
) {
  await replaceReferenceSnapshotsInMutation(
    states
      .filter((x) => x.referenceAfter === rollback)
      .map((x) => ({
        scope: x.entry.scope,
        expected: x.references,
        next: rollback ? x.entry.beforeReferences : x.entry.afterReferences,
      })),
    lease
  );
  for (const { entry, review } of states) {
    check(lease, record.ownerId);
    const next = rollback ? entry.beforeReview : entry.afterReview;
    if (review !== next) replaceModelingDraftSnapshotInMutation(entry.scope, review, next, lease);
  }
}

/** Install or undo the complete journal-bound local source and metadata before editor startup. */
export async function executeModelingRecovery(
  context: ModelingRestoreContext,
  id: string,
  direction: 'continue' | 'rollback'
): Promise<{ tabId: string; tree: ModelingSourceTree | null }> {
  return run(context, async (lease) => {
    const record = await checkedRecord(context, id, lease),
      source = record.snapshot.source;
    if (!source) throw new Error('此旧日志没有绑定源码目标，请先导出备份');
    const rollback = direction === 'rollback';
    if (!rollback && record.phase === 'rolling-back')
      throw new Error('此恢复已开始回滚，请继续回滚');
    const states = await inspectTargets(record, lease);
    const current = await readAutoSaveRecoverySnapshot(context.ownerId, source.before.tabId);
    check(lease, context.ownerId);
    if (!sameSource(current, source.before) && !sameSource(current, source.after))
      throw new Error('本机源码或启动索引已有后续修改；日志和当前内容均已保留');
    const nextHeader = {
      ...header(record),
      phase: rollback ? ('rolling-back' as const) : ('installing' as const),
    };
    await writeRecord(context.ownerId, header(record), nextHeader, undefined, lease);
    await installMetadata(record, states, rollback, lease);
    const desired = rollback ? source.before : source.after;
    // Even an already-written target is compared again. This also refuses an optimistic
    // mirror that diverged from the disk while a previous attempt was being cancelled.
    await replaceExactAutoSaveRecoverySnapshot(current, desired, lease);
    const persisted = await readAutoSaveRecoverySnapshot(context.ownerId, desired.tabId);
    check(lease, context.ownerId);
    if (!sameSource(persisted, desired)) throw new Error('持久源码核对失败，恢复日志已保留');
    await writeModelingRecoveryActivation(desired, () => check(lease, context.ownerId));
    await writeRecord(context.ownerId, nextHeader, null, undefined, lease);
    notifyModelingDrafts();
    notifyReferenceDocuments(record.snapshot.entries.map((entry) => entry.scope));
    return {
      tabId: desired.tabId,
      tree: structuredClone(rollback ? record.snapshot.before : record.snapshot.after),
    };
  });
}

/** Both sides remain exportable when a later edit prevents automatic installation or rollback. */
export async function captureModelingRecoveryPackage(
  context: ModelingRestoreContext,
  id: string,
  side: 'before' | 'after'
): Promise<ProjectExportData> {
  return run(context, async (lease) => {
    const record = await checkedRecord(context, id, lease),
      tree = record.snapshot[side];
    if (!tree) throw new Error('恢复之前没有保存的工程');
    const modeling: NonNullable<ProjectExportData['modeling']> = {};
    const references: NonNullable<ProjectExportData['references']> = {};
    const entries = new Map(record.snapshot.entries.map((entry) => [entry.scope, entry]));
    for (const [path, fileId] of Object.entries(tree.fileIds ?? {})) {
      if (!path.toLowerCase().endsWith('.scad')) continue;
      const entry = entries.get(scopeFor(context.ownerId, record.snapshot.root, path, fileId));
      if (!entry) throw new Error('备份缺少文件关联');
      const review = validateModelingDraftSnapshot(
        side === 'before' ? entry.beforeReview : entry.afterReview
      );
      if (review) modeling[path] = { specification: review.specification, report: review.report };
      const document = side === 'before' ? entry.beforeReferences : entry.afterReferences;
      if (document?.items.length) references[path] = portableReferences(document);
    }
    check(lease, context.ownerId);
    return structuredClone({
      files: tree.files,
      renderTargetPath: tree.renderTarget,
      modeling,
      references,
    });
  });
}

async function moveMetadata(context: ModelingRestoreContext, id: string, rollback: boolean) {
  return run(context, async (lease) => {
    const record = await checkedRecord(context, id, lease);
    if (record.snapshot.source) throw new Error('完整恢复必须同时处理源码和元数据');
    if (!rollback && record.phase === 'rolling-back')
      throw new Error('此恢复已开始回滚，请继续回滚');
    const states = await inspectTargets(record, lease);
    const direction = {
      ...header(record),
      phase: rollback ? ('rolling-back' as const) : ('installing' as const),
    };
    await writeRecord(context.ownerId, header(record), direction, undefined, lease);
    await installMetadata(record, states, rollback, lease);
    const next = rollback ? null : { ...direction, phase: 'installed' as const };
    await writeRecord(context.ownerId, direction, next, undefined, lease);
    notifyModelingDrafts();
    notifyReferenceDocuments(record.snapshot.entries.map((x) => x.scope));
    return next;
  });
}
export const applyModelingRestore = (context: ModelingRestoreContext, id: string) =>
  moveMetadata(context, id, false);
export const rollbackModelingRestore = (context: ModelingRestoreContext, id: string) =>
  moveMetadata(context, id, true);

/** Only a durable source read-back can release the recovery image; UI application alone is insufficient. */
export async function completeModelingRestore(
  context: ModelingRestoreContext,
  id: string,
  readDurableSource: () => Promise<{ root: string | null; tree: ModelingSourceTree }>
) {
  return run(context, async (lease) => {
    const record = await checkedRecord(context, id, lease);
    if (record.snapshot.source) throw new Error('完整恢复必须使用日志绑定的持久源码目标');
    if (record.phase !== 'installed') throw new Error('恢复元数据尚未安装完成');
    const states = await inspectTargets(record, lease);
    if (states.some((x) => x.review !== x.entry.afterReview || !x.referenceAfter))
      throw new Error('恢复元数据尚未完整安装');
    const persisted = await readDurableSource();
    check(lease, context.ownerId);
    const actual = await fingerprint(persisted, () => check(lease, context.ownerId));
    const expected = await fingerprint(
      { root: record.snapshot.root, tree: record.snapshot.after },
      () => check(lease, context.ownerId)
    );
    if (actual !== expected) throw new Error('源码尚未持久保存为恢复目标，日志已保留');
    await writeRecord(context.ownerId, header(record), null, undefined, lease);
  });
}
