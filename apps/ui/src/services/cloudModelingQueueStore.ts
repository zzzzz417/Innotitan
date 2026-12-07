import type { CloudProjectContent, ConflictData } from '../types/cloudProject';
import type { CapturedCloudProject } from './cloudModelingCapture';
import type { CloudModelingDestination } from './cloudModelingCommit';

const DATABASE = 'innocad-modeling-sync';
const STORE = 'projects';
const CAPTURES = 'captures';
export const CLOUD_MODELING_LEASE_MS = 90_000;

export interface CloudModelingQueueJob {
  revision: number;
  captureKey: string;
  localRevisions: CapturedCloudProject['revisions'];
  destination: CloudModelingDestination;
  enqueuedAt: number;
  attempts: number;
  status: 'queued' | 'retrying' | 'blocked' | 'conflict';
  retryAt: number | null;
  error: string | null;
  conflict?: ConflictData;
}
export interface CloudModelingReceipt {
  revision: number;
  content: Pick<
    CloudProjectContent,
    'id' | 'version' | 'contentHash' | 'projectName' | 'clientSyncKey' | 'updatedAt'
  >;
  localRevisions: CapturedCloudProject['revisions'];
}
export interface CloudModelingQueueRecord {
  schemaVersion: 1;
  key: string;
  ownerId: string;
  projectFileId: string;
  revision: number;
  active: CloudModelingQueueJob | null;
  pending: CloudModelingQueueJob | null;
  lease: { token: string; expiresAt: number } | null;
  acknowledged: CloudModelingReceipt | null;
  deletedAt: number | null;
}
export type CloudModelingQueueGuard = () => void;
export interface CloudModelingQueueClaim {
  token: string;
  job: CloudModelingQueueJob & { capture: CapturedCloudProject };
}

export function cloudModelingQueueKey(ownerId: string, projectFileId: string): string {
  if (
    !ownerId ||
    ownerId.length > 512 ||
    !projectFileId ||
    projectFileId.length > 128 ||
    [ownerId, projectFileId].some((value) =>
      [...value].some((character) => character.charCodeAt(0) < 32)
    )
  )
    throw new Error('完整工程队列缺少有效的账户或项目身份');
  return JSON.stringify([ownerId, projectFileId]);
}

function captureKey(ownerId: string, projectFileId: string, revision: number) {
  return JSON.stringify([cloudModelingQueueKey(ownerId, projectFileId), revision]);
}

/** Validate the durable envelope. Captures are fully revalidated before any network request. */
function readRecord(value: unknown, ownerId: string, projectFileId: string) {
  if (value === undefined) return null;
  const record = value as CloudModelingQueueRecord;
  if (
    !record ||
    record.schemaVersion !== 1 ||
    record.key !== cloudModelingQueueKey(ownerId, projectFileId) ||
    record.ownerId !== ownerId ||
    record.projectFileId !== projectFileId ||
    !Number.isSafeInteger(record.revision) ||
    record.revision < 0 ||
    !('active' in record) ||
    !('pending' in record) ||
    !('acknowledged' in record) ||
    (record.deletedAt !== null && !Number.isFinite(record.deletedAt)) ||
    (record.lease !== null &&
      (!record.lease ||
        typeof record.lease.token !== 'string' ||
        !record.lease.token ||
        !Number.isFinite(record.lease.expiresAt)))
  )
    throw new Error('完整工程队列损坏或版本不受支持；原记录已保留');
  for (const job of [record.active, record.pending]) {
    if (
      job !== null &&
      (!job ||
        !Number.isSafeInteger(job.revision) ||
        job.revision < 1 ||
        job.revision > record.revision ||
        !Number.isSafeInteger(job.attempts) ||
        job.attempts < 0 ||
        !Number.isFinite(job.enqueuedAt) ||
        !['queued', 'retrying', 'blocked', 'conflict'].includes(job.status) ||
        'capture' in job ||
        job.captureKey !== captureKey(ownerId, projectFileId, job.revision) ||
        !Array.isArray(job.localRevisions) ||
        job.localRevisions.length > 128 ||
        (job.retryAt !== null && !Number.isFinite(job.retryAt)))
    )
      throw new Error('完整工程队列任务损坏；原记录已保留');
  }
  if (record.active && record.pending && record.active.revision >= record.pending.revision)
    throw new Error('完整工程队列修订顺序无效');
  if (record.acknowledged) {
    const receipt = record.acknowledged;
    if (
      !Number.isSafeInteger(receipt.revision) ||
      receipt.revision < 1 ||
      receipt.revision > record.revision ||
      !Number.isSafeInteger(receipt.content?.id) ||
      receipt.content.id < 1 ||
      !Number.isSafeInteger(receipt.content?.version) ||
      receipt.content.version < 1 ||
      !/^[a-f0-9]{64}$/.test(receipt.content?.contentHash)
    )
      throw new Error('完整工程队列回执损坏');
  }
  return record;
}
function emptyRecord(ownerId: string, projectFileId: string): CloudModelingQueueRecord {
  return {
    schemaVersion: 1,
    key: cloudModelingQueueKey(ownerId, projectFileId),
    ownerId,
    projectFileId,
    revision: 0,
    active: null,
    pending: null,
    lease: null,
    acknowledged: null,
    deletedAt: null,
  };
}
function mutationKey(record: CloudModelingQueueRecord) {
  return JSON.stringify([
    record.revision,
    ...[record.active, record.pending].map((job) =>
      job ? [job.revision, job.attempts, job.status, job.retryAt, job.error, job.destination] : null
    ),
    record.lease,
    record.acknowledged?.revision,
    record.deletedAt,
  ]);
}
function sameBase(a: CloudModelingDestination, b: CloudModelingDestination) {
  if (a.kind === 'new')
    return (
      b.kind === 'new' && a.clientSyncKey === b.clientSyncKey && a.projectName === b.projectName
    );
  return (
    b.kind === 'existing' &&
    a.projectId === b.projectId &&
    a.version === b.version &&
    a.contentHash === b.contentHash
  );
}

let databasePromise: Promise<IDBDatabase> | null = null;
const listeners = new Set<(ownerId: string, projectFileId: string) => void>();
let channel: BroadcastChannel | null = null;
function announce(ownerId: string, projectFileId: string) {
  listeners.forEach((listener) => listener(ownerId, projectFileId));
  channel?.postMessage([ownerId, projectFileId]);
}
export function subscribeCloudModelingQueue(
  listener: (ownerId: string, projectFileId: string) => void
) {
  listeners.add(listener);
  if (!channel && typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel(DATABASE);
    channel.onmessage = ({ data }) => {
      if (
        Array.isArray(data) &&
        data.length === 2 &&
        data.every((item) => typeof item === 'string')
      )
        listeners.forEach((fn) => fn(data[0], data[1]));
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
function openDatabase(): Promise<IDBDatabase> {
  if (databasePromise) return databasePromise;
  const attempt = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('完整工程队列存储不可用；尚未入队'));
      return;
    }
    const request = indexedDB.open(DATABASE, 1);
    let failed = false;
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE, { keyPath: 'key' });
      store.createIndex('ownerId', 'ownerId');
      request.result.createObjectStore(CAPTURES);
    };
    request.onerror = () => {
      failed = true;
      reject(request.error ?? new Error('完整工程队列无法打开，请关闭旧版本标签页后重试'));
    };
    request.onblocked = () => {
      failed = true;
      reject(new Error('完整工程队列升级被阻塞，请关闭旧版本标签页后重试'));
    };
    request.onsuccess = () => {
      if (failed) {
        request.result.close();
        return;
      }
      request.result.onversionchange = () => {
        request.result.close();
        databasePromise = null;
      };
      resolve(request.result);
    };
  });
  databasePromise = attempt.catch((error) => {
    databasePromise = null;
    throw error;
  });
  return databasePromise;
}

/** Every mutation rechecks owner/cancellation inside the transaction, before it can commit. */
async function mutate<T>(
  ownerId: string,
  projectFileId: string,
  guard: CloudModelingQueueGuard,
  change: (record: CloudModelingQueueRecord, captures: IDBObjectStore) => T
): Promise<T> {
  const key = cloudModelingQueueKey(ownerId, projectFileId);
  guard();
  const database = await openDatabase();
  guard();
  let changed = false;
  const result = await new Promise<T>((resolve, reject) => {
    const transaction = database.transaction([STORE, CAPTURES], 'readwrite');
    let value: T;
    let failure: unknown;
    const fail = (error: unknown) => {
      failure = error;
      transaction.abort();
    };
    transaction.onabort = transaction.onerror = () =>
      reject(failure ?? transaction.error ?? new Error('完整工程队列写入失败；尚未确认保存'));
    transaction.oncomplete = () => resolve(value);
    const store = transaction.objectStore(STORE);
    const read = store.get(key);
    read.onsuccess = () => {
      try {
        guard();
        const record =
          readRecord(read.result, ownerId, projectFileId) ?? emptyRecord(ownerId, projectFileId);
        const before = mutationKey(record);
        value = change(record, transaction.objectStore(CAPTURES));
        changed = before !== mutationKey(record);
        if (!changed) return;
        // Structured cloning by IDB freezes the caller's buffers for the durable copy.
        const write = store.put(record);
        write.onsuccess = () => {
          try {
            guard();
          } catch (error) {
            fail(error);
          }
        };
      } catch (error) {
        fail(error);
      }
    };
  });
  if (changed) announce(ownerId, projectFileId);
  return result;
}

export async function readCloudModelingQueue(ownerId: string): Promise<CloudModelingQueueRecord[]> {
  if (!ownerId) throw new Error('完整工程队列缺少账户');
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE, 'readonly');
    let records: CloudModelingQueueRecord[] = [];
    let failure: unknown;
    const request = transaction.objectStore(STORE).index('ownerId').getAll(ownerId);
    request.onsuccess = () => {
      try {
        records = request.result.map(
          (value: CloudModelingQueueRecord) => readRecord(value, ownerId, value.projectFileId)!
        );
      } catch (error) {
        failure = error;
        transaction.abort();
      }
    };
    transaction.oncomplete = () => resolve(records);
    transaction.onerror = transaction.onabort = () =>
      reject(failure ?? transaction.error ?? new Error('完整工程队列读取失败'));
  });
}

/** expectedRevision fences other tabs and slow captures; the caller must recapture on conflict. */
export async function enqueueCloudModeling(
  ownerId: string,
  projectFileId: string,
  expectedRevision: number,
  capture: CapturedCloudProject,
  destination: CloudModelingDestination,
  now: number,
  guard: CloudModelingQueueGuard
): Promise<number> {
  const frozen = structuredClone({ capture, destination });
  return mutate(ownerId, projectFileId, guard, (record, captures) => {
    if (record.deletedAt !== null) throw new Error('项目已删除，旧队列不能重新创建它');
    if (record.revision !== expectedRevision) throw new Error('待保存工程已变化，请重新捕获');
    const revision = record.revision + 1;
    if (!Number.isSafeInteger(revision)) throw new Error('队列修订超出范围');
    if (record.pending) captures.delete(record.pending.captureKey);
    const key = captureKey(ownerId, projectFileId, revision);
    captures.put(frozen.capture, key);
    record.revision = revision;
    record.pending = {
      captureKey: key,
      localRevisions: frozen.capture.revisions,
      destination: frozen.destination,
      revision,
      enqueuedAt: now,
      attempts: 0,
      status: 'queued',
      retryAt: null,
      error: null,
    };
    return revision;
  });
}

export async function claimCloudModeling(
  ownerId: string,
  projectFileId: string,
  token: string,
  now: number,
  guard: CloudModelingQueueGuard
): Promise<CloudModelingQueueClaim | null> {
  if (!token) throw new Error('队列租约缺少身份');
  const claim = await mutate(ownerId, projectFileId, guard, (record) => {
    if (record.deletedAt !== null || (record.lease && record.lease.expiresAt > now)) return null;
    const job = record.active ?? record.pending;
    if (
      !job ||
      ['blocked', 'conflict'].includes(job.status) ||
      (job.retryAt !== null && job.retryAt > now)
    )
      return null;
    if (!record.active) {
      record.active = job;
      record.pending = null;
    }
    record.lease = { token, expiresAt: now + CLOUD_MODELING_LEASE_MS };
    return { token, job };
  });
  if (!claim) return null;
  try {
    const capture = await readCloudModelingQueuedCapture(
      ownerId,
      projectFileId,
      claim.job.revision
    );
    guard();
    if (JSON.stringify(capture.revisions) !== JSON.stringify(claim.job.localRevisions))
      throw new Error('持久工程快照与队列修订不一致');
    return { token, job: { ...claim.job, capture } };
  } catch (error) {
    await failCloudModeling(
      ownerId,
      projectFileId,
      token,
      {
        status: 'blocked',
        retryAt: null,
        error: '持久快照无法读取；原记录已保留',
      },
      guard
    );
    throw error;
  }
}

/** Only the claimed project loads its raw original bytes; polling reads compact records. */
export async function readCloudModelingQueuedCapture(
  ownerId: string,
  projectFileId: string,
  revision: number
): Promise<CapturedCloudProject> {
  const key = captureKey(ownerId, projectFileId, revision);
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(CAPTURES, 'readonly');
    const read = transaction.objectStore(CAPTURES).get(key);
    transaction.oncomplete = () => {
      if (!read.result) reject(new Error('持久工程快照缺失；未发送网络请求'));
      else resolve(read.result as CapturedCloudProject);
    };
    transaction.onerror = transaction.onabort = () =>
      reject(transaction.error ?? new Error('持久工程快照读取失败'));
  });
}

export async function renewCloudModelingLease(
  ownerId: string,
  projectFileId: string,
  token: string,
  now: number,
  guard: CloudModelingQueueGuard
): Promise<boolean> {
  return mutate(ownerId, projectFileId, guard, (record) => {
    if (record.deletedAt !== null || record.lease?.token !== token) return false;
    record.lease.expiresAt = now + CLOUD_MODELING_LEASE_MS;
    return true;
  });
}

export async function acknowledgeCloudModeling(
  ownerId: string,
  projectFileId: string,
  token: string,
  content: CloudProjectContent,
  guard: CloudModelingQueueGuard
): Promise<boolean> {
  const { id, version, contentHash, projectName, clientSyncKey, updatedAt } = content;
  const frozen = { id, version, contentHash, projectName, clientSyncKey, updatedAt };
  return mutate(ownerId, projectFileId, guard, (record, captures) => {
    const active = record.active;
    if (record.deletedAt !== null || record.lease?.token !== token || !active) return false;
    if (
      !Number.isSafeInteger(frozen.id) ||
      frozen.id < 1 ||
      !Number.isSafeInteger(frozen.version) ||
      frozen.version < 1 ||
      !/^[a-f0-9]{64}$/.test(frozen.contentHash)
    )
      throw new Error('队列收到无效的项目回执');
    if (active.destination.kind === 'existing' && active.destination.projectId !== frozen.id)
      throw new Error('队列回执项目身份不一致');
    if (record.pending && sameBase(record.pending.destination, active.destination)) {
      record.pending.destination = {
        kind: 'existing',
        projectId: frozen.id,
        version: frozen.version,
        contentHash: frozen.contentHash,
        historyMode:
          record.pending.destination.kind === 'existing'
            ? record.pending.destination.historyMode
            : 'replace',
      };
    }
    record.acknowledged = {
      revision: active.revision,
      content: frozen,
      localRevisions: active.localRevisions,
    };
    captures.delete(active.captureKey);
    record.active = null;
    record.lease = null;
    return true;
  });
}

export async function failCloudModeling(
  ownerId: string,
  projectFileId: string,
  token: string,
  failure: {
    status: 'blocked' | 'conflict' | 'retrying';
    retryAt: number | null;
    error: string;
    conflict?: ConflictData;
  },
  guard: CloudModelingQueueGuard
): Promise<boolean> {
  const frozen = structuredClone(failure);
  return mutate(ownerId, projectFileId, guard, (record) => {
    if (record.deletedAt !== null || record.lease?.token !== token || !record.active) return false;
    record.active.attempts += 1;
    Object.assign(record.active, frozen);
    record.lease = null;
    return true;
  });
}

/** Cancellation retains the exact active operation, since its remote outcome may be unknown. */
export async function releaseCloudModelingLease(
  ownerId: string,
  projectFileId: string,
  token: string,
  guard: CloudModelingQueueGuard
) {
  return mutate(ownerId, projectFileId, guard, (record) => {
    if (record.lease?.token !== token) return false;
    record.lease = null;
    return true;
  });
}

/** Retain uncertain in-flight content for remote-deletion reconciliation; never auto-recreate. */
export async function tombstoneCloudModeling(
  ownerId: string,
  projectFileId: string,
  now: number,
  guard: CloudModelingQueueGuard
) {
  return mutate(ownerId, projectFileId, guard, (record) => {
    record.deletedAt = now;
    record.lease = null;
  });
}

export async function retryCloudModeling(
  ownerId: string,
  projectFileId: string,
  guard: CloudModelingQueueGuard
) {
  return mutate(ownerId, projectFileId, guard, (record) => {
    if (record.deletedAt !== null) throw new Error('已删除项目不能重试上传');
    if (record.lease) throw new Error('项目仍在提交中');
    if (record.active?.status === 'conflict') throw new Error('请先处理完整工程冲突');
    if (record.active) {
      record.active.attempts = 0;
      record.active.retryAt = null;
      record.active.status = 'queued';
      record.active.error = null;
    }
  });
}
