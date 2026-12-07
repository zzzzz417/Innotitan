/**
 * Durable, revision-aware upload manager for authenticated desktop conversations.
 *
 * The Web application has its own persistence coordinator because it also externalizes images and
 * binds conversations to cloud projects. This manager owns the shared/desktop save path: it
 * persists before sending, carries a real base revision, merges optimistic-lock conflicts, and
 * never lets an older in-flight acknowledgement remove a newer local edit.
 */

import type { AiConversationDetail } from '../types/aiConversation';
import { getAuthSession } from '../stores/authStore';
import {
  mergeConversationsById,
  parseConversationMessages,
  serializeConversationMessages,
} from '../utils/conversationPersistence';
import { ConversationConflictError } from './apiClient';
import { saveAiConversation } from './aiConversationService';
import {
  CLOUD_SYNC_MAX_CONSECUTIVE_FAILURES,
  getCloudSyncRetryDecision,
  isRetryableCloudError,
} from './cloudSyncRetryPolicy';
import {
  deletePendingConversation,
  getAllPendingConversations,
  pendingRecordKey,
  putPendingConversation,
  type PendingConversationRecord,
} from './conversationSyncDb';

export type ConversationSyncStatus = 'idle' | 'syncing' | 'retrying' | 'blocked';

export interface ConversationSyncSnapshot {
  status: ConversationSyncStatus;
  pendingCount: number;
  retryAt: number | null;
  error: string | null;
}

export interface EnqueueConversationInput {
  conversationId: string;
  title: string;
  messagesJson: string;
  projectId?: number | null;
  /** Cloud revision the local transcript was composed against (null if unknown). */
  baseRevision: number | null;
}

export interface ConversationSyncManagerDependencies {
  getOwnerId: () => string | null;
  saveConversation: (
    conversationId: string,
    payload: {
      title: string;
      messagesJson: string;
      projectId: number | null;
      baseRevision: number | null;
    }
  ) => Promise<AiConversationDetail>;
  getPending: (ownerId: string) => Promise<PendingConversationRecord[]>;
  putPending: (record: PendingConversationRecord) => Promise<void>;
  deletePending: (key: string, acknowledgedQueueRevision: number) => Promise<void>;
  now: () => number;
}

type SnapshotListener = (snapshot: ConversationSyncSnapshot) => void;
type RevisionListener = (
  conversationId: string,
  revision: number,
  syncedMessagesJson: string
) => void;

const IDLE_SNAPSHOT: ConversationSyncSnapshot = {
  status: 'idle',
  pendingCount: 0,
  retryAt: null,
  error: null,
};

const DEFAULT_DEPENDENCIES: ConversationSyncManagerDependencies = {
  getOwnerId: () => getAuthSession()?.user.userId ?? null,
  saveConversation: saveAiConversation,
  getPending: getAllPendingConversations,
  putPending: putPendingConversation,
  deletePending: deletePendingConversation,
  now: Date.now,
};

function normalizePendingRecord(record: PendingConversationRecord): PendingConversationRecord {
  return {
    ...record,
    baseRevision: record.baseRevision ?? null,
    queueRevision:
      typeof record.queueRevision === 'number' && Number.isFinite(record.queueRevision)
        ? record.queueRevision
        : 0,
    attempts:
      typeof record.attempts === 'number' && Number.isFinite(record.attempts)
        ? Math.max(0, record.attempts)
        : 0,
    nextAttemptAt:
      typeof record.nextAttemptAt === 'number' && Number.isFinite(record.nextAttemptAt)
        ? record.nextAttemptAt
        : null,
    blocked: record.blocked === true,
    error: typeof record.error === 'string' ? record.error : null,
  };
}

function errorMessage(error: unknown, fallback = '对话同步失败'): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function maxKnownRevision(left: number | null, right: number | null): number | null {
  if (left === null) return right;
  if (right === null) return left;
  return Math.max(left, right);
}

function mergeQueuedMessages(existingJson: string, nextJson: string): string {
  return serializeConversationMessages(
    mergeConversationsById(
      parseConversationMessages(existingJson),
      parseConversationMessages(nextJson)
    )
  );
}

export class ConversationSyncManager {
  private ownerId: string | null = null;
  private ownerEpoch = 0;
  private queue = new Map<string, PendingConversationRecord>();
  private snapshotListeners = new Set<SnapshotListener>();
  private revisionListeners = new Set<RevisionListener>();

  private flushing = false;
  private flushScheduled = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private nextQueueRevision = 0;
  private lifecycleError: string | null = null;

  constructor(private readonly dependencies: ConversationSyncManagerDependencies) {}

  subscribe(listener: SnapshotListener): () => void {
    this.snapshotListeners.add(listener);
    listener(this.snapshot());
    return () => this.snapshotListeners.delete(listener);
  }

  subscribeRevisions(listener: RevisionListener): () => void {
    this.revisionListeners.add(listener);
    return () => this.revisionListeners.delete(listener);
  }

  snapshot(): ConversationSyncSnapshot {
    if (this.queue.size === 0 && !this.lifecycleError) return IDLE_SNAPSHOT;

    const records = [...this.queue.values()];
    const retryAt = records.reduce<number | null>((earliest, record) => {
      if (record.blocked || record.nextAttemptAt === null) return earliest;
      return earliest === null ? record.nextAttemptAt : Math.min(earliest, record.nextAttemptAt);
    }, null);
    const recordError = records.find((record) => record.error)?.error ?? null;
    const hasBlockedRecord = records.some((record) => record.blocked);
    const status: ConversationSyncStatus = this.flushing
      ? 'syncing'
      : this.lifecycleError || hasBlockedRecord
        ? 'blocked'
        : retryAt !== null
          ? 'retrying'
          : records.length > 0
            ? 'syncing'
            : 'idle';

    return {
      status,
      pendingCount: records.length,
      retryAt,
      error: this.lifecycleError ?? recordError,
    };
  }

  private emit(): void {
    const snapshot = this.snapshot();
    for (const listener of this.snapshotListeners) listener(snapshot);
  }

  /** Load durable uploads left by a previous process or app session. */
  async hydrate(schedule = true): Promise<void> {
    const ownerId = this.dependencies.getOwnerId();
    if (!ownerId) return;
    this.setOwner(ownerId);
    const ownerEpoch = this.ownerEpoch;
    const records = await this.dependencies.getPending(ownerId);
    if (
      this.dependencies.getOwnerId() !== ownerId ||
      this.ownerId !== ownerId ||
      this.ownerEpoch !== ownerEpoch
    ) {
      return;
    }

    for (const rawRecord of records) {
      let record = normalizePendingRecord(rawRecord);
      this.nextQueueRevision = Math.max(this.nextQueueRevision, record.queueRevision);
      if (
        record.blocked &&
        !record.sizeLimitRecoveryAttempted &&
        /对话文本不能超过\s+2097152\s+字节/.test(record.error ?? '')
      ) {
        record = {
          ...record,
          queueRevision: this.allocateQueueRevision(),
          attempts: 0,
          nextAttemptAt: null,
          blocked: false,
          error: null,
          sizeLimitRecoveryAttempted: true,
        };
        await this.dependencies.putPending(record);
        if (this.dependencies.getOwnerId() !== ownerId || this.ownerEpoch !== ownerEpoch) return;
      }
      const current = this.queue.get(record.conversationId);
      if (!current || current.queueRevision < record.queueRevision) {
        this.queue.set(record.conversationId, record);
      }
    }
    this.emit();
    if (schedule) this.scheduleNextFlush();
  }

  private setOwner(ownerId: string): void {
    if (this.ownerId === ownerId) return;
    this.ownerEpoch += 1;
    this.ownerId = ownerId;
    this.queue.clear();
    this.lifecycleError = null;
    this.clearRetryTimer();
    this.emit();
  }

  /** Drop only in-memory state on logout; durable records remain owner-scoped. */
  handleLogout(): void {
    this.ownerEpoch += 1;
    this.ownerId = null;
    this.queue.clear();
    this.lifecycleError = null;
    this.clearRetryTimer();
    this.emit();
  }

  /** Persist the latest merged payload before making it eligible for upload. */
  async enqueue(input: EnqueueConversationInput): Promise<void> {
    const ownerId = this.dependencies.getOwnerId();
    if (!ownerId) return;
    this.setOwner(ownerId);

    const existing = this.queue.get(input.conversationId);
    const record: PendingConversationRecord = {
      key: pendingRecordKey(ownerId, input.conversationId),
      ownerId,
      conversationId: input.conversationId,
      title: input.title,
      messagesJson: existing
        ? mergeQueuedMessages(existing.messagesJson, input.messagesJson)
        : input.messagesJson,
      projectId: input.projectId ?? null,
      baseRevision: existing
        ? maxKnownRevision(existing.baseRevision, input.baseRevision)
        : input.baseRevision,
      queueRevision: this.allocateQueueRevision(),
      enqueuedAt: existing?.enqueuedAt ?? this.dependencies.now(),
      attempts: 0,
      nextAttemptAt: null,
      blocked: false,
      error: null,
      sizeLimitRecoveryAttempted: existing?.sizeLimitRecoveryAttempted,
    };
    this.queue.set(input.conversationId, record);
    this.lifecycleError = null;
    this.clearRetryTimer();
    this.emit();

    await this.dependencies.putPending(record);
    if (this.isCurrent(record)) this.scheduleNextFlush();
  }

  /** Manual sync restores blocked records and attempts every durable upload immediately. */
  async retryNow(): Promise<void> {
    await this.hydrate(false);
    const ownerId = this.ownerId;
    if (!ownerId) return;
    this.lifecycleError = null;
    this.clearRetryTimer();

    const pendingWrites: Promise<void>[] = [];
    for (const current of [...this.queue.values()]) {
      const record: PendingConversationRecord = {
        ...current,
        queueRevision: this.allocateQueueRevision(),
        attempts: 0,
        nextAttemptAt: null,
        blocked: false,
        error: null,
      };
      this.queue.set(record.conversationId, record);
      pendingWrites.push(this.dependencies.putPending(record));
    }
    this.emit();
    await Promise.all(pendingWrites);
    if (this.ownerId === ownerId) this.scheduleNextFlush();
  }

  private allocateQueueRevision(): number {
    const timeRevision = this.dependencies.now() * 1_000;
    this.nextQueueRevision = Math.max(this.nextQueueRevision + 1, timeRevision);
    return this.nextQueueRevision;
  }

  private isCurrent(record: PendingConversationRecord): boolean {
    return (
      this.ownerId === record.ownerId &&
      this.queue.get(record.conversationId)?.queueRevision === record.queueRevision
    );
  }

  private scheduleNextFlush(): void {
    this.clearRetryTimer();
    if (this.flushing || !this.ownerId || this.queue.size === 0) {
      this.emit();
      return;
    }

    const runnable = [...this.queue.values()].filter((record) => !record.blocked);
    if (runnable.length === 0) {
      this.emit();
      return;
    }
    const now = this.dependencies.now();
    const earliest = Math.min(...runnable.map((record) => record.nextAttemptAt ?? now));
    const delayMs = Math.max(0, earliest - now);
    if (delayMs === 0) {
      if (this.flushScheduled) return;
      this.flushScheduled = true;
      void Promise.resolve().then(() => {
        this.flushScheduled = false;
        void this.flush();
      });
      return;
    }

    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.flush();
    }, delayMs);
    this.emit();
  }

  private clearRetryTimer(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private async flush(): Promise<void> {
    if (this.flushing) return;
    const ownerId = this.ownerId;
    const ownerEpoch = this.ownerEpoch;
    if (!ownerId) return;

    const now = this.dependencies.now();
    const due = [...this.queue.values()].filter(
      (record) => !record.blocked && (record.nextAttemptAt === null || record.nextAttemptAt <= now)
    );
    if (due.length === 0) {
      this.scheduleNextFlush();
      return;
    }

    this.flushing = true;
    this.emit();
    try {
      for (const record of due) {
        if (this.ownerId !== ownerId || this.ownerEpoch !== ownerEpoch) break;
        if (!this.isCurrent(record)) continue;
        await this.flushOne(record);
      }
    } finally {
      this.flushing = false;
      this.scheduleNextFlush();
    }
  }

  private async flushOne(record: PendingConversationRecord): Promise<void> {
    try {
      const detail = await this.upload(record);
      await this.completeSuccessfulUpload(record, detail.revision);
    } catch (error) {
      if (error instanceof ConversationConflictError) {
        await this.resolveConflict(record, error);
        return;
      }
      await this.deferFailure(record, error, isRetryableCloudError(error));
    }
  }

  private upload(record: PendingConversationRecord): Promise<AiConversationDetail> {
    return this.dependencies.saveConversation(record.conversationId, {
      title: record.title,
      messagesJson: record.messagesJson,
      projectId: record.projectId,
      baseRevision: record.baseRevision,
    });
  }

  private async completeSuccessfulUpload(
    uploaded: PendingConversationRecord,
    cloudRevision: number | undefined
  ): Promise<void> {
    const current = this.queue.get(uploaded.conversationId);
    if (this.ownerId !== uploaded.ownerId || !current) {
      await this.dependencies.deletePending(uploaded.key, uploaded.queueRevision);
      return;
    }

    if (current.queueRevision === uploaded.queueRevision) {
      this.queue.delete(uploaded.conversationId);
      await this.dependencies.deletePending(uploaded.key, uploaded.queueRevision);
    } else if (typeof cloudRevision === 'number') {
      // enqueue() merged the in-flight payload into this newer snapshot. Rebase
      // it onto the revision just committed, then leave it queued for one more PUT.
      const rebased: PendingConversationRecord = {
        ...current,
        baseRevision: cloudRevision,
        queueRevision: this.allocateQueueRevision(),
        attempts: 0,
        nextAttemptAt: null,
        blocked: false,
        error: null,
      };
      this.queue.set(rebased.conversationId, rebased);
      await this.dependencies.putPending(rebased);
    }

    if (typeof cloudRevision === 'number' && this.ownerId === uploaded.ownerId) {
      for (const listener of this.revisionListeners) {
        listener(uploaded.conversationId, cloudRevision, uploaded.messagesJson);
      }
    }
  }

  private async resolveConflict(
    uploaded: PendingConversationRecord,
    error: ConversationConflictError
  ): Promise<void> {
    if (!this.isCurrentOwner(uploaded)) return;
    if (error.conflict.deleted) {
      await this.dropDeletedConversation(uploaded);
      return;
    }

    const merged = await this.mergeConflictIntoCurrent(uploaded, error);
    if (!merged || !this.isCurrent(merged)) return;

    try {
      const detail = await this.upload(merged);
      await this.completeSuccessfulUpload(merged, detail.revision);
    } catch (retryError) {
      if (retryError instanceof ConversationConflictError) {
        if (retryError.conflict.deleted) {
          await this.dropDeletedConversation(merged);
          return;
        }
        const latestMerged = await this.mergeConflictIntoCurrent(merged, retryError);
        if (latestMerged) await this.deferFailure(latestMerged, retryError, true);
        return;
      }
      await this.deferFailure(merged, retryError, isRetryableCloudError(retryError));
    }
  }

  private isCurrentOwner(record: PendingConversationRecord): boolean {
    return this.ownerId === record.ownerId && this.dependencies.getOwnerId() === record.ownerId;
  }

  private async mergeConflictIntoCurrent(
    source: PendingConversationRecord,
    error: ConversationConflictError
  ): Promise<PendingConversationRecord | null> {
    if (!this.isCurrentOwner(source)) return null;
    const current = this.queue.get(source.conversationId);
    if (!current) return null;
    const remoteMessages = parseConversationMessages(error.conflict.current?.messagesJson ?? '[]');
    const localMessages = parseConversationMessages(current.messagesJson);
    const merged: PendingConversationRecord = {
      ...current,
      messagesJson: serializeConversationMessages(
        mergeConversationsById(localMessages, remoteMessages)
      ),
      baseRevision: error.conflict.currentRevision,
      queueRevision: this.allocateQueueRevision(),
      nextAttemptAt: null,
      blocked: false,
      error: null,
    };
    this.queue.set(merged.conversationId, merged);
    await this.dependencies.putPending(merged);
    return this.isCurrent(merged) ? merged : (this.queue.get(merged.conversationId) ?? null);
  }

  private async dropDeletedConversation(record: PendingConversationRecord): Promise<void> {
    const current = this.queue.get(record.conversationId);
    if (this.ownerId === record.ownerId && current) {
      this.queue.delete(record.conversationId);
      await this.dependencies.deletePending(current.key, current.queueRevision);
      this.lifecycleError = '聊天记录已在另一端删除，本地待同步副本未重新创建';
    } else {
      await this.dependencies.deletePending(record.key, record.queueRevision);
    }
  }

  private async deferFailure(
    source: PendingConversationRecord,
    error: unknown,
    retryable: boolean
  ): Promise<void> {
    if (!this.isCurrentOwner(source)) return;
    const current = this.queue.get(source.conversationId);
    if (!current) return;
    const attempts = current.attempts + 1;
    const decision = retryable
      ? getCloudSyncRetryDecision(attempts)
      : { shouldRetry: false, delayMs: null };
    const deferred: PendingConversationRecord = {
      ...current,
      queueRevision: this.allocateQueueRevision(),
      attempts,
      nextAttemptAt:
        decision.shouldRetry && decision.delayMs !== null
          ? this.dependencies.now() + decision.delayMs
          : null,
      blocked: !decision.shouldRetry,
      error: errorMessage(error),
    };
    this.queue.set(deferred.conversationId, deferred);
    await this.dependencies.putPending(deferred);
    if (!retryable) {
      console.warn('[aiConversationSync] Non-retryable conversation upload error:', error);
    }
  }

  /** Test-only timer cleanup for isolated manager instances. */
  dispose(): void {
    this.clearRetryTimer();
    this.snapshotListeners.clear();
    this.revisionListeners.clear();
  }
}

export const conversationSyncManager = new ConversationSyncManager(DEFAULT_DEPENDENCIES);
export const MAX_CONVERSATION_SYNC_FAILURES = CLOUD_SYNC_MAX_CONSECUTIVE_FAILURES;
