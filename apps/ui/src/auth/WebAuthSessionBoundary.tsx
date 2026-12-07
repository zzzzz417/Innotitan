import { Fragment, useCallback, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { Button } from '../components/ui';
import { t } from '../i18n';
import { getAuthSession, useAuthSession } from '../stores/authStore';
import { ensureFreshAccessToken } from '../services/apiClient';
import { isFrontendAuthRequired, isPublicCommunityPathname } from './frontendAuthPolicy';
import { redirectToSsoLogin } from './redirectToLogin';
import { clearAllCloudBindings } from '../stores/cloudWorkspaceStore';
import { getProjectStore } from '../stores/projectStore';
import { resetWorkspaceStore } from '../stores/workspaceStore';

export const AUTH_REFRESH_SAFETY_MS = 60_000;
export const AUTH_REFRESH_RETRY_MS = 30_000;
const MAX_TIMER_DELAY_MS = 2_147_483_647;

interface WebAuthSessionBoundaryProps {
  children: ReactNode;
}

function LoginRequiredScreen() {
  const [redirectFailed, setRedirectFailed] = useState(false);

  const startLogin = useCallback(() => {
    setRedirectFailed(false);
    void redirectToSsoLogin().then((started) => {
      if (!started) setRedirectFailed(true);
    });
  }, []);

  useEffect(() => {
    startLogin();
  }, [startLogin]);

  return (
    <div
      role="main"
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'var(--bg-primary, #002b36)',
        color: 'var(--text-primary, #eee8d5)',
        padding: '2rem',
      }}
    >
      <div
        style={{
          width: 'min(28rem, 100%)',
          padding: '2rem',
          borderRadius: 'var(--radius-lg, 12px)',
          border: '1px solid var(--border-primary, rgba(131, 148, 150, 0.35))',
          background: 'var(--bg-secondary, #073642)',
          textAlign: 'center',
        }}
      >
        <h1 style={{ margin: '0 0 0.75rem', fontSize: '1.25rem' }}>
          {t('login.sessionExpiredTitle')}
        </h1>
        <p
          style={{
            margin: '0 0 1.25rem',
            color: 'var(--text-secondary, #93a1a1)',
            lineHeight: 1.6,
          }}
        >
          {t(
            redirectFailed
              ? 'login.sessionExpiredRedirectFailed'
              : 'login.sessionExpiredDescription'
          )}
        </p>
        <Button type="button" variant="primary" onClick={startLogin}>
          {t('login.loginAgain')}
        </Button>
      </div>
    </div>
  );
}

function AccountScopedWorkspace({ children, userId }: { children: ReactNode; userId: string }) {
  useLayoutEffect(() => {
    clearAllCloudBindings();
    getProjectStore().getState().resetProject();
    resetWorkspaceStore();
  }, [userId]);

  return <Fragment key={userId}>{children}</Fragment>;
}

/**
 * Keep the Web session fresh while the app is open and replace the app shell
 * immediately when the shared auth store becomes unauthenticated.
 */
export function WebAuthSessionBoundary({ children }: WebAuthSessionBoundaryProps) {
  const session = useAuthSession();
  const authRequired = isFrontendAuthRequired();

  useEffect(() => {
    if (!authRequired || !session) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const schedule = (delayMs: number) => {
      if (cancelled) return;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(
        () => {
          timer = null;
          void checkSession();
        },
        Math.min(Math.max(0, delayMs), MAX_TIMER_DELAY_MS)
      );
    };

    const checkSession = async () => {
      if (cancelled) return;
      const current = getAuthSession();
      if (!current) return;

      const refreshDelay = current.accessTokenExpireAt - AUTH_REFRESH_SAFETY_MS - Date.now();
      if (refreshDelay > 0) {
        schedule(refreshDelay);
        return;
      }

      try {
        await ensureFreshAccessToken();
      } catch {
        // Confirmed authentication failures clear the shared session inside
        // apiClient. Keep retrying only when a transient failure left it intact.
        if (!cancelled && getAuthSession()) schedule(AUTH_REFRESH_RETRY_MS);
        return;
      }

      if (cancelled) return;
      const refreshed = getAuthSession();
      if (refreshed) {
        schedule(refreshed.accessTokenExpireAt - AUTH_REFRESH_SAFETY_MS - Date.now());
      }
    };

    const checkWhenForegrounded = () => {
      if (document.visibilityState !== 'hidden') void checkSession();
    };

    void checkSession();
    window.addEventListener('focus', checkWhenForegrounded);
    document.addEventListener('visibilitychange', checkWhenForegrounded);

    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
      window.removeEventListener('focus', checkWhenForegrounded);
      document.removeEventListener('visibilitychange', checkWhenForegrounded);
    };
  }, [authRequired, session]);

  const publicCommunityRoute = isPublicCommunityPathname(window.location.pathname);
  if (authRequired && !publicCommunityRoute && !session) return <LoginRequiredScreen />;
  if (!session) return children;
  return <AccountScopedWorkspace userId={session.user.userId}>{children}</AccountScopedWorkspace>;
}
