import {
  getRenderArtifactState,
  subscribeRenderArtifactStore,
} from '../stores/renderArtifactStore';
import { getProjectPreviewImageId } from './localAutoSave';
import {
  createRenderThumbnailFileKey,
  getLatestPersistedRenderThumbnail,
  getPersistedRenderThumbnail,
  persistRenderThumbnail,
} from './renderThumbnailService';
import {
  createWebProjectThumbnailRenderer,
  type WebProjectThumbnailRenderInput,
  type WebProjectThumbnailRenderer,
} from './webProjectThumbnailRenderer';

export const WEB_PROJECT_THUMBNAIL_IDLE_DELAY_MS = 1_200;
export const WEB_PROJECT_THUMBNAIL_RENDER_TIMEOUT_MS = 4_000;

export type WebProjectThumbnailStatus =
  | 'idle'
  | 'loading'
  | 'queued'
  | 'rendering'
  | 'fresh'
  | 'timeout'
  | 'error';

export interface WebProjectThumbnailState {
  revisionHash: string | null;
  imageRevisionHash: string | null;
  thumbnailSrc: string | null;
  status: WebProjectThumbnailStatus;
  error: string | null;
}

export interface WebProjectThumbnailCandidate extends WebProjectThumbnailRenderInput {
  fileId: string;
  active: boolean;
  visible: boolean;
  enabled: boolean;
}

export interface WebProjectThumbnailSchedulerDependencies {
  prepareRenderer: () => Promise<void>;
  render: (candidate: WebProjectThumbnailCandidate) => Promise<string>;
  cancelRender: () => void;
  getExact: (candidate: WebProjectThumbnailCandidate) => Promise<string | null>;
  getLatest: (
    candidate: WebProjectThumbnailCandidate
  ) => Promise<{ sourceHash: string; dataUrl: string } | null>;
  persist: (candidate: WebProjectThumbnailCandidate, dataUrl: string) => Promise<unknown>;
  setTimer: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  clearTimer: (timer: ReturnType<typeof setTimeout>) => void;
  idleDelayMs: number;
  timeoutMs: number;
}

interface RunningJob {
  candidate: WebProjectThumbnailCandidate;
  cancelReason: 'foreground' | 'hidden' | 'paused' | 'obsolete' | 'removed' | 'timeout' | null;
  rejectCancellation: ((error: Error) => void) | null;
}

const EMPTY_THUMBNAIL_STATE: WebProjectThumbnailState = Object.freeze({
  revisionHash: null,
  imageRevisionHash: null,
  thumbnailSrc: null,
  status: 'idle',
  error: null,
});

function renderIsActive(): boolean {
  return Object.keys(getRenderArtifactState().inFlightRequestIdByTarget).length > 0;
}

function failureKey(fileKey: string, revisionHash: string): string {
  return `${fileKey}\u0000${revisionHash}`;
}

function candidatePriority(candidate: WebProjectThumbnailCandidate): number {
  if (candidate.active) return 2;
  if (candidate.visible) return 1;
  return 0;
}

function isEligible(candidate: WebProjectThumbnailCandidate): boolean {
  return candidate.enabled && (candidate.active || candidate.visible);
}

export class WebProjectThumbnailScheduler {
  private readonly dependencies: WebProjectThumbnailSchedulerDependencies;
  private readonly registrations = new Map<string, WebProjectThumbnailCandidate>();
  private readonly candidates = new Map<string, WebProjectThumbnailCandidate>();
  private readonly states = new Map<string, WebProjectThumbnailState>();
  private readonly listeners = new Set<() => void>();
  private readonly queueOrder = new Map<string, number>();
  private readonly failedRevisions = new Set<string>();
  private nextQueueOrder = 1;
  private pumpTimer: ReturnType<typeof setTimeout> | null = null;
  private running: RunningJob | null = null;
  private foregroundRendering = false;
  private pageVisible = true;
  private disposed = false;

  constructor(dependencies: WebProjectThumbnailSchedulerDependencies) {
    this.dependencies = dependencies;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getState(fileKey: string | null): WebProjectThumbnailState {
    if (!fileKey) return EMPTY_THUMBNAIL_STATE;
    return this.states.get(fileKey) ?? EMPTY_THUMBNAIL_STATE;
  }

  register(registrationId: string, candidate: WebProjectThumbnailCandidate): void {
    const previousFileKey = this.registrations.get(registrationId)?.fileKey;
    this.registrations.set(registrationId, candidate);
    if (previousFileKey && previousFileKey !== candidate.fileKey) {
      this.reconcileCandidate(previousFileKey);
    }
    this.reconcileCandidate(candidate.fileKey);
  }

  updateVisibility(registrationId: string, visible: boolean): void {
    const registration = this.registrations.get(registrationId);
    if (!registration || registration.visible === visible) return;
    this.registrations.set(registrationId, { ...registration, visible });
    this.reconcileCandidate(registration.fileKey);
  }

  unregister(registrationId: string): void {
    const registration = this.registrations.get(registrationId);
    if (!registration) return;
    this.registrations.delete(registrationId);
    this.reconcileCandidate(registration.fileKey);
  }

  retry(fileKey: string): void {
    const candidate = this.candidates.get(fileKey);
    if (!candidate || !isEligible(candidate)) return;
    this.failedRevisions.delete(failureKey(fileKey, candidate.revisionHash));
    this.setState(fileKey, {
      ...this.getState(fileKey),
      revisionHash: candidate.revisionHash,
      status: 'idle',
      error: null,
    });
    this.enqueue(candidate, 0, true);
  }

  setForegroundRendering(active: boolean): void {
    if (this.foregroundRendering === active) return;
    this.foregroundRendering = active;
    if (active) {
      this.cancelRunning('foreground');
      return;
    }
    this.schedulePump(0);
  }

  setPageVisible(visible: boolean): void {
    if (this.pageVisible === visible) return;
    this.pageVisible = visible;
    if (!visible) {
      this.cancelRunning('hidden');
      return;
    }
    this.schedulePump(0);
  }

  dispose(): void {
    this.disposed = true;
    if (this.pumpTimer) this.dependencies.clearTimer(this.pumpTimer);
    this.pumpTimer = null;
    this.cancelRunning('removed');
    this.registrations.clear();
    this.candidates.clear();
    this.queueOrder.clear();
    this.states.clear();
    this.listeners.clear();
  }

  private reconcileCandidate(fileKey: string): void {
    const registrations = [...this.registrations.values()].filter(
      (candidate) => candidate.fileKey === fileKey
    );
    if (registrations.length === 0) {
      this.candidates.delete(fileKey);
      this.queueOrder.delete(fileKey);
      if (this.running?.candidate.fileKey === fileKey) this.cancelRunning('removed');
      return;
    }

    registrations.sort(
      (left, right) =>
        (right.enabled ? candidatePriority(right) : 0) -
        (left.enabled ? candidatePriority(left) : 0)
    );
    const preferred = registrations[0];
    const candidate: WebProjectThumbnailCandidate = {
      ...preferred,
      active: registrations.some((entry) => entry.enabled && entry.active),
      visible: registrations.some((entry) => entry.enabled && entry.visible),
      enabled: registrations.some((entry) => entry.enabled),
    };
    const previous = this.candidates.get(fileKey);
    this.candidates.set(fileKey, candidate);

    if (!previous || previous.revisionHash !== candidate.revisionHash) {
      this.queueOrder.delete(fileKey);
      if (this.running?.candidate.fileKey === fileKey) this.cancelRunning('obsolete');
      const current = this.getState(fileKey);
      this.setState(fileKey, {
        revisionHash: candidate.revisionHash,
        imageRevisionHash: current.imageRevisionHash,
        thumbnailSrc: current.thumbnailSrc,
        status: 'loading',
        error: null,
      });
      void this.hydrate(candidate);
      return;
    }

    let state = this.getState(fileKey);
    if (
      candidate.artifact &&
      candidate.artifact.artifactId !== previous.artifact?.artifactId &&
      (state.status === 'timeout' || state.status === 'error')
    ) {
      this.failedRevisions.delete(failureKey(fileKey, candidate.revisionHash));
      state = { ...state, status: 'idle', error: null };
      this.setState(fileKey, state);
    }
    if (!isEligible(candidate)) {
      this.queueOrder.delete(fileKey);
      if (this.running?.candidate.fileKey === fileKey) {
        this.cancelRunning('paused');
        this.setState(fileKey, { ...state, status: 'idle' });
      } else if (state.status === 'queued') {
        this.setState(fileKey, { ...state, status: 'idle' });
      }
      return;
    }

    if (state.status === 'idle') this.enqueue(candidate, this.dependencies.idleDelayMs);
  }

  private async hydrate(candidate: WebProjectThumbnailCandidate): Promise<void> {
    const exact = await this.dependencies.getExact(candidate);
    if (!this.isCurrent(candidate)) return;
    if (exact) {
      this.setState(candidate.fileKey, {
        revisionHash: candidate.revisionHash,
        imageRevisionHash: candidate.revisionHash,
        thumbnailSrc: exact,
        status: 'fresh',
        error: null,
      });
      return;
    }

    const current = this.getState(candidate.fileKey);
    const latest = current.thumbnailSrc ? null : await this.dependencies.getLatest(candidate);
    if (!this.isCurrent(candidate)) return;
    this.setState(candidate.fileKey, {
      revisionHash: candidate.revisionHash,
      imageRevisionHash: current.imageRevisionHash ?? latest?.sourceHash ?? null,
      thumbnailSrc: current.thumbnailSrc ?? latest?.dataUrl ?? null,
      status: 'idle',
      error: null,
    });

    const latestCandidate = this.candidates.get(candidate.fileKey);
    if (latestCandidate && isEligible(latestCandidate)) {
      this.enqueue(latestCandidate, this.dependencies.idleDelayMs, true);
    }
  }

  private enqueue(
    candidate: WebProjectThumbnailCandidate,
    delayMs: number,
    resetTimer = false
  ): void {
    if (
      !isEligible(candidate) ||
      this.failedRevisions.has(failureKey(candidate.fileKey, candidate.revisionHash))
    ) {
      return;
    }
    if (!this.queueOrder.has(candidate.fileKey)) {
      this.queueOrder.set(candidate.fileKey, this.nextQueueOrder++);
    }
    const state = this.getState(candidate.fileKey);
    if (state.status !== 'rendering') {
      this.setState(candidate.fileKey, {
        ...state,
        revisionHash: candidate.revisionHash,
        status: 'queued',
        error: null,
      });
    }
    this.schedulePump(delayMs, resetTimer);
  }

  private schedulePump(delayMs: number, reset = false): void {
    if (this.disposed) return;
    if (reset && this.pumpTimer) {
      this.dependencies.clearTimer(this.pumpTimer);
      this.pumpTimer = null;
    }
    if (this.pumpTimer || this.running) return;
    this.pumpTimer = this.dependencies.setTimer(() => {
      this.pumpTimer = null;
      void this.pump();
    }, delayMs);
  }

  private async pump(): Promise<void> {
    if (this.disposed || this.running || this.foregroundRendering || !this.pageVisible) {
      return;
    }

    const candidate = this.nextCandidate();
    if (!candidate) return;

    this.queueOrder.delete(candidate.fileKey);
    const job: RunningJob = { candidate, cancelReason: null, rejectCancellation: null };
    this.running = job;
    this.setState(candidate.fileKey, {
      ...this.getState(candidate.fileKey),
      revisionHash: candidate.revisionHash,
      status: 'rendering',
      error: null,
    });

    let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
    const cancellation = new Promise<never>((_, reject) => {
      job.rejectCancellation = reject;
    });
    const timeout = new Promise<never>((_, reject) => {
      timeoutTimer = this.dependencies.setTimer(() => {
        job.cancelReason = 'timeout';
        this.dependencies.cancelRender();
        reject(new Error('Project thumbnail rendering timed out'));
      }, this.dependencies.timeoutMs);
    });
    const render = (async () => {
      await this.dependencies.prepareRenderer();
      if (job.cancelReason) throw new Error('Project thumbnail rendering cancelled');
      return this.dependencies.render(candidate);
    })();

    try {
      const thumbnailSrc = await Promise.race([render, timeout, cancellation]);
      if (job.cancelReason || !this.isCurrent(candidate)) return;
      this.setState(candidate.fileKey, {
        revisionHash: candidate.revisionHash,
        imageRevisionHash: candidate.revisionHash,
        thumbnailSrc,
        status: 'fresh',
        error: null,
      });
      void this.dependencies.persist(candidate, thumbnailSrc);
    } catch (error) {
      if (job.cancelReason === 'timeout') {
        this.failCandidate(candidate, 'timeout', error);
      } else if (!job.cancelReason) {
        this.failCandidate(candidate, 'error', error);
      }
    } finally {
      if (timeoutTimer) this.dependencies.clearTimer(timeoutTimer);
      job.rejectCancellation = null;
      if (this.running === job) this.running = null;

      if (!this.disposed) {
        if (
          (job.cancelReason === 'foreground' ||
            job.cancelReason === 'hidden' ||
            job.cancelReason === 'paused') &&
          this.isCurrent(candidate)
        ) {
          const latestCandidate = this.candidates.get(candidate.fileKey);
          if (latestCandidate && isEligible(latestCandidate)) {
            this.enqueue(latestCandidate, 0);
          } else {
            this.setState(candidate.fileKey, {
              ...this.getState(candidate.fileKey),
              status: 'idle',
            });
          }
        }
        this.schedulePump(0);
      }
    }
  }

  private nextCandidate(): WebProjectThumbnailCandidate | null {
    return (
      [...this.queueOrder.entries()]
        .map(([fileKey, order]) => ({ candidate: this.candidates.get(fileKey), order }))
        .filter((entry): entry is { candidate: WebProjectThumbnailCandidate; order: number } =>
          Boolean(
            entry.candidate &&
            isEligible(entry.candidate) &&
            !this.failedRevisions.has(
              failureKey(entry.candidate.fileKey, entry.candidate.revisionHash)
            )
          )
        )
        .sort(
          (left, right) =>
            candidatePriority(right.candidate) - candidatePriority(left.candidate) ||
            left.order - right.order
        )[0]?.candidate ?? null
    );
  }

  private failCandidate(
    candidate: WebProjectThumbnailCandidate,
    status: 'timeout' | 'error',
    error: unknown
  ): void {
    if (!this.isCurrent(candidate)) return;
    this.queueOrder.delete(candidate.fileKey);
    this.failedRevisions.add(failureKey(candidate.fileKey, candidate.revisionHash));
    this.setState(candidate.fileKey, {
      ...this.getState(candidate.fileKey),
      revisionHash: candidate.revisionHash,
      status,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  private cancelRunning(reason: NonNullable<RunningJob['cancelReason']>): void {
    if (!this.running || this.running.cancelReason) return;
    this.running.cancelReason = reason;
    this.dependencies.cancelRender();
    this.running.rejectCancellation?.(new Error('Project thumbnail rendering cancelled'));
  }

  private isCurrent(candidate: WebProjectThumbnailCandidate): boolean {
    return this.candidates.get(candidate.fileKey)?.revisionHash === candidate.revisionHash;
  }

  private setState(fileKey: string, state: WebProjectThumbnailState): void {
    if (this.disposed) return;
    this.states.set(fileKey, state);
    for (const listener of this.listeners) listener();
  }
}

function createDefaultDependencies(
  renderer: WebProjectThumbnailRenderer
): WebProjectThumbnailSchedulerDependencies {
  return {
    prepareRenderer: renderer.prepare,
    render: renderer.render,
    cancelRender: renderer.cancel,
    getExact: (candidate) =>
      getPersistedRenderThumbnail(
        candidate.fileKey,
        candidate.revisionHash,
        getProjectPreviewImageId(candidate.fileId),
        candidate.fileId
      ),
    getLatest: (candidate) => getLatestPersistedRenderThumbnail(candidate.fileKey),
    persist: (candidate, dataUrl) =>
      persistRenderThumbnail(candidate.fileKey, candidate.revisionHash, dataUrl, candidate.fileId),
    setTimer: (callback, delayMs) => setTimeout(callback, delayMs),
    clearTimer: (timer) => clearTimeout(timer),
    idleDelayMs: WEB_PROJECT_THUMBNAIL_IDLE_DELAY_MS,
    timeoutMs: WEB_PROJECT_THUMBNAIL_RENDER_TIMEOUT_MS,
  };
}

let singletonScheduler: WebProjectThumbnailScheduler | null = null;
let renderArtifactUnsubscribe: (() => void) | null = null;
let visibilityListener: (() => void) | null = null;

export function getWebProjectThumbnailScheduler(): WebProjectThumbnailScheduler {
  if (singletonScheduler) return singletonScheduler;

  const renderer = createWebProjectThumbnailRenderer();
  singletonScheduler = new WebProjectThumbnailScheduler(createDefaultDependencies(renderer));
  singletonScheduler.setForegroundRendering(renderIsActive());
  renderArtifactUnsubscribe = subscribeRenderArtifactStore(() => {
    singletonScheduler?.setForegroundRendering(renderIsActive());
  });

  if (typeof document !== 'undefined') {
    singletonScheduler.setPageVisible(document.visibilityState !== 'hidden');
    visibilityListener = () => {
      singletonScheduler?.setPageVisible(document.visibilityState !== 'hidden');
    };
    document.addEventListener('visibilitychange', visibilityListener);
  }

  return singletonScheduler;
}

export function createWebProjectThumbnailFileKey(fileId: string, path: string): string {
  return createRenderThumbnailFileKey({ projectRoot: null, fullPath: path, fileId });
}

export function __resetWebProjectThumbnailSchedulerForTests(): void {
  singletonScheduler?.dispose();
  singletonScheduler = null;
  renderArtifactUnsubscribe?.();
  renderArtifactUnsubscribe = null;
  if (visibilityListener && typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', visibilityListener);
  }
  visibilityListener = null;
}
