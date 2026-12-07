import {
  getAuthSession,
  getPersistedAuthSession,
  isLoggedIn,
  setAuthCredentials,
  setAuthSession,
  updateAuthTokens,
  applyDesktopAccessSnapshot,
} from '../stores/authStore';
import { getDesktopAuthBridge } from '../platform/desktopAuth';
import { clearAllCloudBindings } from '../stores/cloudWorkspaceStore';
import { terminateAuthSession } from './authTermination';
import { getPlatform } from '../platform';
import {
  getSsoUserInfo,
  isSsoUnauthorizedError,
  refreshAccessToken,
  verifyToken,
} from '../services/ssoService';
import { redirectToSsoLogin } from './redirectToLogin';
import { handleSsoCallbackIfPresent, type SsoCallbackResult } from './ssoCallback';
import { isFrontendAuthRequired } from './frontendAuthPolicy';

const TOKEN_EXPIRY_SAFETY_MS = 60_000;

const isUnauthorized = isSsoUnauthorizedError;

function hasRegistrationTime(user: {
  create_at?: number;
  registeredAt?: string;
  createTime?: string;
}): boolean {
  return (
    user.create_at !== undefined || Boolean(user.registeredAt?.trim() || user.createTime?.trim())
  );
}

/**
 * Complete a token-only persisted session by fetching its user profile.
 *
 * Existing profiles created before SSO exposed the registration timestamp are
 * refreshed once as a lightweight persisted-session migration. A refresh
 * failure clears authentication; a transient userinfo-only failure retains
 * the credentials so a later startup can retry.
 */
export async function restoreMissingSsoUserInfo(): Promise<boolean> {
  const currentSession = getAuthSession();
  if (currentSession && hasRegistrationTime(currentSession.user)) return false;

  const persisted = getPersistedAuthSession();
  if (!persisted || persisted.source === 'electron' || !persisted.refreshToken) return false;

  let credentials = persisted;
  let refreshed = false;

  const refreshCredentials = async () => {
    try {
      const tokens = await refreshAccessToken(credentials.refreshToken!);
      setAuthCredentials(tokens);
      const refreshedCredentials = getPersistedAuthSession();
      if (!refreshedCredentials || refreshedCredentials.source === 'electron') {
        throw new Error('SSO session changed during credential recovery');
      }
      credentials = refreshedCredentials;
      refreshed = true;
    } catch (error) {
      await terminateAuthSession({ reason: 'refresh-rejected' });
      throw error;
    }
  };

  try {
    if (Date.now() > credentials.accessTokenExpireAt - TOKEN_EXPIRY_SAFETY_MS) {
      await refreshCredentials();
    }

    let user;
    try {
      user = await getSsoUserInfo(credentials.accessToken);
    } catch (error) {
      if (!refreshed && isUnauthorized(error)) {
        await refreshCredentials();
        user = await getSsoUserInfo(credentials.accessToken);
      } else {
        throw error;
      }
    }

    setAuthSession({ ...credentials, user });
    return true;
  } catch (error) {
    // refreshCredentials already terminates the session for every refresh
    // failure. Keep ordinary transient userinfo failures recoverable.
    if (!getPersistedAuthSession()) {
      return false;
    }
    if (isUnauthorized(error)) {
      await terminateAuthSession({ reason: 'refresh-rejected' });
    } else {
      console.warn('[auth] Failed to restore missing SSO user info:', error);
    }
    return false;
  }
}

/**
 * Validate a fully restored session at boot instead of blindly trusting
 * localStorage: an expired access token is refreshed so the login gate sees
 * the real auth state. Any failed refresh clears the session, and the auth
 * termination flow redirects the user to login.
 */
export async function validateExistingSsoSession(): Promise<void> {
  const session = getAuthSession();
  if (!session) return;
  if (session.source === 'electron' || !session.refreshToken) return;

  if (Date.now() <= session.accessTokenExpireAt - TOKEN_EXPIRY_SAFETY_MS) {
    try {
      if (await verifyToken(session.accessToken)) return;
    } catch (error) {
      // Verification transport and upstream failures are not proof that the
      // session is invalid. Let authenticated business requests use their
      // normal retry behavior instead of logging the user out at startup.
      console.warn('[auth] Failed to verify the restored SSO session:', error);
      return;
    }
  }

  try {
    const tokens = await refreshAccessToken(session.refreshToken);
    updateAuthTokens(tokens);
  } catch {
    await terminateAuthSession({ reason: 'refresh-rejected' });
  }
}

/** Run callback handling and token-only session recovery through one boot path. */
export async function initializeSsoSession(): Promise<SsoCallbackResult> {
  const desktop = getDesktopAuthBridge();
  if (desktop) {
    desktop.onSessionChanged((snapshot) => {
      applyDesktopAccessSnapshot(snapshot);
      if (!snapshot.session && !getAuthSession()) clearAllCloudBindings();
    });
    applyDesktopAccessSnapshot(await desktop.getSession());
    const session = getAuthSession();
    if (session && session.accessTokenExpireAt <= Date.now() + TOKEN_EXPIRY_SAFETY_MS) {
      // Transient refresh failure keeps the encrypted session and the local recovery intact.
      try {
        applyDesktopAccessSnapshot(await desktop.refreshSession());
      } catch (error) {
        console.warn('[auth] Desktop session refresh temporarily unavailable:', error);
      }
    }
    return { handled: false, success: false };
  }
  const callbackResult = await handleSsoCallbackIfPresent();
  if (!callbackResult.handled) {
    const restored = await restoreMissingSsoUserInfo();
    if (!restored) {
      await validateExistingSsoSession();
    }
  }
  return callbackResult;
}

/**
 * Cold-start auth gate for the web app.
 *
 * After SSO callback handling / session restore, unauthenticated web users are
 * sent straight to the main-site login page and must not enter the app shell.
 * Desktop builds skip this (SSO login is not available there yet).
 *
 * Callers must still refuse to render the app when this returns false and
 * `isLoggedIn()` is still false (e.g. SSO config/redirect failure).
 *
 * @returns true when navigation to login was started and bootstrap should stop.
 */
export async function redirectUnauthenticatedWebUserToLogin(): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  if (!isFrontendAuthRequired()) return false;
  // Prefer the explicit web platform marker so a missing/uninitialized bridge
  // never accidentally skips the login gate.
  const isWebPlatform =
    typeof document !== 'undefined' && document.documentElement.dataset.platform === 'web';
  if (!isWebPlatform && getPlatform().capabilities.hasNativeMenu) return false;
  if (isLoggedIn()) return false;
  return redirectToSsoLogin();
}
