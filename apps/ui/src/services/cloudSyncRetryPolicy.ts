import { ApiError, ProjectConflictError } from './apiClient';
import { ProjectCloudLockTimeoutError } from './projectLifecycle';

export const CLOUD_SYNC_MIN_INTERVAL_MS = 15_000;
export const CLOUD_SYNC_MAX_CONSECUTIVE_FAILURES = 4;
/** One whole sync round; a stalled round is abandoned so later saves can run. */
export const CLOUD_SYNC_ROUND_TIMEOUT_MS = 120_000;
/** Slow automatic probe after fast retries stop, so a recovered network resumes sync. */
export const CLOUD_SYNC_RECOVERY_INTERVAL_MS = 120_000;

const CLOUD_SYNC_RETRY_DELAYS_MS = [5_000, 15_000, 30_000] as const;

/**
 * A cloud write is worth retrying automatically unless the backend rejected it
 * with a client error that a repeat request cannot fix. Timeout (408) and rate
 * limit (429) are the exceptions — those clear on their own, so we still retry.
 */
export function isRetryableCloudError(error: unknown): boolean {
  return !(
    error instanceof ApiError &&
    error.httpStatus >= 400 &&
    error.httpStatus < 500 &&
    error.httpStatus !== 408 &&
    error.httpStatus !== 429
  );
}

/**
 * Errors the backend raised for one project's payload or state. They are recorded for that
 * project while the rest of the workspace continues. Transport failures, timeouts, gateway
 * errors and authentication changes still stop the whole round.
 */
export function isProjectScopedCloudError(error: unknown): boolean {
  if (error instanceof ProjectConflictError || error instanceof ProjectCloudLockTimeoutError)
    return true;
  if (!(error instanceof ApiError)) return false;
  const status = error.httpStatus;
  return (
    (status >= 400 && status < 500 && status !== 401 && status !== 408 && status !== 429) ||
    status === 500
  );
}

export interface CloudSyncRetryDecision {
  shouldRetry: boolean;
  delayMs: number | null;
}

/** Decide whether another automatic request may be scheduled after a failure. */
export function getCloudSyncRetryDecision(consecutiveFailures: number): CloudSyncRetryDecision {
  if (consecutiveFailures >= CLOUD_SYNC_MAX_CONSECUTIVE_FAILURES) {
    return { shouldRetry: false, delayMs: null };
  }
  const index = Math.max(0, consecutiveFailures - 1);
  return {
    shouldRetry: true,
    delayMs: CLOUD_SYNC_RETRY_DELAYS_MS[Math.min(index, CLOUD_SYNC_RETRY_DELAYS_MS.length - 1)],
  };
}

/** Remaining delay before the next automatic cloud attempt is allowed. */
export function getCloudSyncSpacingDelay(lastAttemptAt: number, now: number): number {
  if (lastAttemptAt <= 0) return 0;
  return Math.max(0, lastAttemptAt + CLOUD_SYNC_MIN_INTERVAL_MS - now);
}
