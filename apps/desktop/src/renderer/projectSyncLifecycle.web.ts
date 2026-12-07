export const PROJECT_SYNC_RESUME_THROTTLE_MS = 5_000;
export const PROJECT_SYNC_FOREGROUND_INTERVAL_MS = 60_000;

interface ProjectSyncLifecycleOptions {
  onResume: () => void;
  onSuspend: () => void;
  isOnline?: () => boolean;
  now?: () => number;
  throttleMs?: number;
  intervalMs?: number;
}

/**
 * Resume cloud reconciliation after mobile/PWA suspension and transient connectivity loss.
 * Browsers commonly emit both visibilitychange and focus for one foreground transition, so the
 * handlers share a small throttle rather than launching duplicate project-list requests.
 */
export function installProjectSyncLifecycle({
  onResume,
  onSuspend,
  isOnline = () => navigator.onLine,
  now = () => Date.now(),
  throttleMs = PROJECT_SYNC_RESUME_THROTTLE_MS,
  intervalMs = PROJECT_SYNC_FOREGROUND_INTERVAL_MS,
}: ProjectSyncLifecycleOptions): () => void {
  let lastResumeAt = Number.NEGATIVE_INFINITY;

  const resume = () => {
    if (!isOnline()) return;
    const resumedAt = now();
    if (resumedAt - lastResumeAt < throttleMs) return;
    lastResumeAt = resumedAt;
    onResume();
  };

  const handleVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      onSuspend();
      return;
    }
    resume();
  };

  window.addEventListener('online', resume);
  window.addEventListener('focus', resume);
  document.addEventListener('visibilitychange', handleVisibilityChange);
  const intervalId = window.setInterval(() => {
    if (document.visibilityState === 'visible') resume();
  }, intervalMs);

  return () => {
    window.removeEventListener('online', resume);
    window.removeEventListener('focus', resume);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    window.clearInterval(intervalId);
  };
}
