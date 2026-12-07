import { getAuthSession, subscribeAuthSession } from '../stores/authStore';
import { ApiError, ProjectConflictError } from './apiClient';
import { assertCloudAssetContext, type CloudAssetContext } from './cloudCadAssets';
import type { CapturedCloudProject } from './cloudModelingCapture';
import {
  commitCapturedCloudProject,
  validateCloudModelingDestination,
  type CloudModelingDestination,
} from './cloudModelingCommit';
import { preflightCapturedCloudModeling } from './cloudModelingSnapshot';
import { getCloudSyncRetryDecision } from './cloudSyncRetryPolicy';
import {
  acknowledgeCloudModeling,
  claimCloudModeling,
  cloudModelingQueueKey,
  enqueueCloudModeling,
  failCloudModeling,
  readCloudModelingQueue,
  releaseCloudModelingLease,
  renewCloudModelingLease,
  retryCloudModeling,
  subscribeCloudModelingQueue,
  tombstoneCloudModeling,
  type CloudModelingQueueRecord,
} from './cloudModelingQueueStore';

export interface CloudModelingQueueSnapshot {
  ownerId: string | null;
  records: readonly CloudModelingQueueRecord[];
  savingFileId: string | null;
  error: string | null;
}
interface QueueDependencies {
  commit: typeof commitCapturedCloudProject;
  now: () => number;
  token: () => string;
}
const DEFAULTS: QueueDependencies = {
  commit: commitCapturedCloudProject,
  now: Date.now,
  token: () => crypto.randomUUID(),
};
function currentOwner() {
  return getAuthSession()?.user.userId ?? null;
}
function message(error: unknown) {
  return (error instanceof Error ? error.message : '完整工程同步失败').slice(0, 1000);
}
function retryable(error: unknown) {
  if (error instanceof ApiError) {
    if (error.code >= 40000 && error.code < 50000) return false;
    return error.httpStatus === 408 || error.httpStatus === 429 || error.httpStatus >= 500;
  }
  return (
    (error instanceof Error && error.name === 'TimeoutError') ||
    (error instanceof TypeError && /fetch|network|load failed/i.test(error.message))
  );
}
function validateCaptureIdentity(projectFileId: string, capture: CapturedCloudProject) {
  if (capture.tree.fileIds?.[capture.tree.renderTarget] !== projectFileId)
    throw new Error('队列项目身份与捕获的渲染目标不一致');
  if (!Array.isArray(capture.revisions) || capture.revisions.length > 128)
    throw new Error('完整工程的本地修订清单无效');
  const seen = new Set<string>();
  for (const revision of capture.revisions) {
    if (
      !revision ||
      typeof revision.scope !== 'string' ||
      !revision.scope ||
      revision.scope.length > 4096 ||
      seen.has(revision.scope) ||
      !Number.isSafeInteger(revision.review) ||
      revision.review < 0 ||
      !Number.isSafeInteger(revision.references) ||
      revision.references < 0
    )
      throw new Error('完整工程的本地修订清单无效');
    seen.add(revision.scope);
  }
}

/**
 * One durable queue, shared by future product save entry points. Starting the runner is explicit:
 * uploading is not enabled in the UI until the complete read/restore path also preserves metadata.
 */
export class CloudModelingQueue {
  private dependencies: QueueDependencies;
  private listeners = new Set<(snapshot: CloudModelingQueueSnapshot) => void>();
  private state: CloudModelingQueueSnapshot = {
    ownerId: null,
    records: [],
    savingFileId: null,
    error: null,
  };
  private active: {
    ownerId: string;
    projectFileId: string;
    token: string;
    controller: AbortController;
  } | null = null;
  private running: Promise<void> | null = null;
  private wakeTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;
  private epoch = 0;
  private unsubscribe: Array<() => void> = [];

  constructor(dependencies: Partial<QueueDependencies> = {}) {
    this.dependencies = { ...DEFAULTS, ...dependencies };
  }
  snapshot() {
    return this.state;
  }
  subscribe(listener: (snapshot: CloudModelingQueueSnapshot) => void) {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }
  private emit(update: Partial<CloudModelingQueueSnapshot>) {
    this.state = { ...this.state, ...update };
    this.listeners.forEach((listener) => listener(this.state));
  }
  private owner() {
    const ownerId = currentOwner();
    if (!ownerId) throw new Error('请登录后同步完整工程');
    return ownerId;
  }
  private guard(ownerId: string, epoch = this.epoch, signal?: AbortSignal) {
    assertCloudAssetContext({ ownerId, signal });
    if (this.epoch !== epoch) throw new DOMException('工程同步生命周期已变化', 'AbortError');
  }
  async refresh() {
    const ownerId = currentOwner();
    const epoch = this.epoch;
    if (!ownerId) {
      this.emit({ ownerId: null, records: [], savingFileId: null, error: null });
      return [];
    }
    const records = await readCloudModelingQueue(ownerId);
    this.guard(ownerId, epoch);
    this.emit({ ownerId, records });
    const active = this.active;
    if (active?.ownerId === ownerId) {
      const record = records.find((item) => item.projectFileId === active.projectFileId);
      if (!record || record.deletedAt !== null || record.lease?.token !== active.token)
        active.controller.abort(new DOMException('项目已删除或提交租约已变化', 'AbortError'));
    }
    return records;
  }
  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.unsubscribe = [
      subscribeAuthSession(() => {
        if (this.state.ownerId === currentOwner() && this.active?.ownerId === currentOwner())
          return;
        if (this.state.ownerId === currentOwner() && !this.active) return;
        this.epoch += 1;
        this.active?.controller.abort(new DOMException('账户已切换', 'AbortError'));
        this.emit({ ownerId: currentOwner(), records: [], savingFileId: null, error: null });
        this.wake();
      }),
      subscribeCloudModelingQueue((ownerId) => {
        if (ownerId !== currentOwner()) return;
        void this.refresh()
          .then(() => this.wake())
          .catch((error) => this.report(error));
      }),
    ];
    if (typeof window !== 'undefined') {
      const online = () => this.wake();
      window.addEventListener('online', online);
      this.unsubscribe.push(() => window.removeEventListener('online', online));
    }
    this.wake();
  }
  stop() {
    this.stopped = true;
    this.epoch += 1;
    this.active?.controller.abort(new DOMException('工程同步已停止', 'AbortError'));
    this.unsubscribe.forEach((fn) => fn());
    this.unsubscribe = [];
    if (this.wakeTimer) clearTimeout(this.wakeTimer);
    this.wakeTimer = null;
    this.emit({ ownerId: null, records: [], savingFileId: null, error: null });
  }
  private report(error: unknown) {
    if (error instanceof Error && error.name === 'AbortError') return;
    this.emit({ error: message(error) });
  }
  private wake(delay = 0) {
    if (this.stopped) return;
    if (this.wakeTimer) clearTimeout(this.wakeTimer);
    this.wakeTimer = setTimeout(
      () => {
        this.wakeTimer = null;
        const epoch = this.epoch;
        void this.flush().catch((error) => {
          if (epoch === this.epoch) this.report(error);
        });
      },
      Math.min(Math.max(0, delay), 60_000)
    );
  }

  /** Freeze synchronously; persistence is mandatory, including when the network is unavailable. */
  async enqueue(input: {
    projectFileId: string;
    expectedRevision: number;
    capture: CapturedCloudProject;
    destination: CloudModelingDestination;
    signal?: AbortSignal;
  }): Promise<number> {
    const { projectFileId, expectedRevision, signal } = input;
    const ownerId = this.owner();
    const epoch = this.epoch;
    const { capture, destination } = structuredClone({
      capture: input.capture,
      destination: input.destination,
    });
    const guard = () => this.guard(ownerId, epoch, signal);
    cloudModelingQueueKey(ownerId, projectFileId);
    guard();
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
      throw new Error('队列基线修订无效');
    validateCaptureIdentity(projectFileId, capture);
    validateCloudModelingDestination(destination);
    await preflightCapturedCloudModeling(capture.tree, capture.modeling, { ownerId, signal });
    guard();
    const revision = await enqueueCloudModeling(
      ownerId,
      projectFileId,
      expectedRevision,
      capture,
      destination,
      this.dependencies.now(),
      guard
    );
    guard();
    await this.refresh();
    this.wake();
    return revision;
  }
  async markDeleted(projectFileId: string) {
    const ownerId = this.owner();
    const epoch = this.epoch;
    if (this.active?.ownerId === ownerId && this.active.projectFileId === projectFileId)
      this.active.controller.abort(new DOMException('项目已删除', 'AbortError'));
    await tombstoneCloudModeling(ownerId, projectFileId, this.dependencies.now(), () =>
      this.guard(ownerId, epoch)
    );
    await this.refresh();
  }
  async retryNow(projectFileId: string) {
    const ownerId = this.owner();
    const epoch = this.epoch;
    await retryCloudModeling(ownerId, projectFileId, () => this.guard(ownerId, epoch));
    await this.flush();
  }
  flush(): Promise<void> {
    if (this.running) return this.running;
    const epoch = this.epoch;
    this.running = this.run(epoch).finally(() => {
      this.running = null;
      // A new owner may have arrived while the old transport was terminating.
      if (epoch !== this.epoch) this.wake();
    });
    return this.running;
  }
  private async run(epoch: number) {
    const ownerId = currentOwner();
    if (!ownerId) {
      await this.refresh();
      return;
    }
    this.emit({ ownerId, error: null });
    while (true) {
      this.guard(ownerId, epoch);
      const records = await this.refresh();
      this.guard(ownerId, epoch);
      const now = this.dependencies.now();
      let nextWake: number | null = null;
      const record = records.find((item) => {
        const job = item.active ?? item.pending;
        if (item.deletedAt !== null || !job || ['blocked', 'conflict'].includes(job.status))
          return false;
        const due = Math.max(job.retryAt ?? 0, item.lease?.expiresAt ?? 0);
        if (due > now) {
          nextWake = Math.min(nextWake ?? due, due);
          return false;
        }
        return true;
      });
      if (!record) {
        if (nextWake !== null) this.wake(nextWake - now);
        return;
      }
      const token = this.dependencies.token();
      const claim = await claimCloudModeling(ownerId, record.projectFileId, token, now, () =>
        this.guard(ownerId, epoch)
      );
      this.guard(ownerId, epoch);
      if (!claim) continue;
      const controller = new AbortController();
      const context: CloudAssetContext = { ownerId, signal: controller.signal };
      this.active = { ownerId, projectFileId: record.projectFileId, token, controller };
      this.emit({ savingFileId: record.projectFileId });
      let renewal: ReturnType<typeof setTimeout> | null = null;
      let finished = false;
      const renew = async () => {
        try {
          if (finished) return;
          const kept = await renewCloudModelingLease(
            ownerId,
            record.projectFileId,
            token,
            this.dependencies.now(),
            () => this.guard(ownerId, epoch, controller.signal)
          );
          if (!kept) throw new Error('工程提交租约已变化');
          if (!finished)
            renewal = setTimeout(() => {
              void renew();
            }, 20_000);
        } catch (error) {
          controller.abort(error);
        }
      };
      renewal = setTimeout(() => {
        void renew();
      }, 20_000);
      try {
        validateCaptureIdentity(record.projectFileId, claim.job.capture);
        // Recheck deletion/lease after admission. The commit service revalidates all stored bytes.
        await this.refresh();
        this.guard(ownerId, epoch, controller.signal);
        const content = await this.dependencies.commit(
          claim.job.capture,
          claim.job.destination,
          context
        );
        this.guard(ownerId, epoch, controller.signal);
        await acknowledgeCloudModeling(ownerId, record.projectFileId, token, content, () =>
          this.guard(ownerId, epoch, controller.signal)
        );
      } catch (error) {
        if (controller.signal.aborted || epoch !== this.epoch || currentOwner() !== ownerId) {
          // Leave another owner's lease to expire; never mutate its queue under a new session.
          if (currentOwner() === ownerId)
            await releaseCloudModelingLease(ownerId, record.projectFileId, token, () =>
              assertCloudAssetContext({ ownerId })
            );
          throw error;
        }
        const decision = getCloudSyncRetryDecision(claim.job.attempts + 1);
        const shouldRetry = retryable(error) && decision.shouldRetry;
        await failCloudModeling(
          ownerId,
          record.projectFileId,
          token,
          {
            status:
              error instanceof ProjectConflictError
                ? 'conflict'
                : shouldRetry
                  ? 'retrying'
                  : 'blocked',
            retryAt:
              shouldRetry && decision.delayMs !== null
                ? this.dependencies.now() + decision.delayMs
                : null,
            error: message(error),
            ...(error instanceof ProjectConflictError ? { conflict: error.conflict } : {}),
          },
          () => this.guard(ownerId, epoch)
        );
      } finally {
        finished = true;
        if (renewal) clearTimeout(renewal);
        controller.abort();
        this.active = null;
        if (epoch === this.epoch) this.emit({ savingFileId: null });
      }
    }
  }
}

export const cloudModelingQueue = new CloudModelingQueue();
