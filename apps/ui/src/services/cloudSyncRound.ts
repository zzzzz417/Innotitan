import { ApiError, API_REQUEST_TIMEOUT_CODE } from './apiClient';
import type { AutomaticProjectSaveResult } from './automaticProjectSave';
import { CLOUD_SYNC_ROUND_TIMEOUT_MS } from './cloudSyncRetryPolicy';
import { isProjectCloudSyncPaused } from '../stores/projectCloudSyncEligibilityStore';
import type { CloudSyncProjectFailure } from './projectCloudSync';
import { t } from '../i18n';

/** A whole round outlived its deadline; the stalled work is abandoned and retried later. */
export class CloudSyncRoundTimeoutError extends ApiError {
  constructor() {
    super(API_REQUEST_TIMEOUT_CODE, t('saveToCloud.roundTimeout'), 408);
    this.name = 'CloudSyncRoundTimeoutError';
  }
}

/**
 * Bound one automatic save round so a stalled request or lock can never keep the caller's
 * in-flight flag set. The signal aborts with the deadline: an abandoned round stops at its next
 * checkpoint instead of later writing an older snapshot, baseline or binding over a newer round.
 */
export async function runCloudSyncRound<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs = CLOUD_SYNC_ROUND_TIMEOUT_MS
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const error = new CloudSyncRoundTimeoutError();
          controller.abort(error);
          reject(error);
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export interface CloudSyncRoundAssessment {
  failedProjects: CloudSyncProjectFailure[];
  /** Something a later identical round can still fix, so the retry schedule must continue. */
  needsRetry: boolean;
  message: string | null;
}

/**
 * A round that reached the server can still leave work behind: rejected projects, or deletions
 * that could not be checked. Retry when any of it is transient, or when nothing got through.
 */
export function assessCloudSyncResult(
  result: Pick<
    AutomaticProjectSaveResult,
    'target' | 'failedProjects' | 'deletionStatusUnavailable' | 'syncedProjectCount'
  >
): CloudSyncRoundAssessment {
  const failedProjects = result.target === 'cloud' ? (result.failedProjects ?? []) : [];
  const deletionStatusUnavailable =
    result.target === 'cloud' && Boolean(result.deletionStatusUnavailable);
  const needsRetry =
    deletionStatusUnavailable ||
    failedProjects.some((failure) => failure.retryable) ||
    (failedProjects.length > 0 && (result.syncedProjectCount ?? 0) === 0);
  const messages: string[] = [];
  if (failedProjects.length) {
    messages.push(
      t('saveToCloud.projectFailures', {
        count: failedProjects.length,
        names: failedProjects.map((failure) => failure.projectName).join('、'),
      })
    );
  }
  if (deletionStatusUnavailable) messages.push(t('saveToCloud.deletionStatusUnavailable'));
  return { failedProjects, needsRetry, message: messages.length ? messages.join(' ') : null };
}

/**
 * The requested version commits this round actually delivered. A project that failed, has no
 * cloud row or is kept local was not uploaded, so its pending AI-turn version must survive.
 */
export function deliveredVersionCommitFileIds(
  result: Pick<
    AutomaticProjectSaveResult,
    'target' | 'failedProjects' | 'unavailableProjectDetails'
  >,
  requested: readonly string[]
): string[] {
  if (result.target !== 'cloud') return [];
  const undelivered = new Set<string>([
    ...(result.failedProjects ?? []).flatMap((failure) => (failure.fileId ? [failure.fileId] : [])),
    ...(result.unavailableProjectDetails ?? []).map((project) => project.fileId),
  ]);
  return requested.filter(
    (fileId) => !undelivered.has(fileId) && !isProjectCloudSyncPaused(fileId)
  );
}
