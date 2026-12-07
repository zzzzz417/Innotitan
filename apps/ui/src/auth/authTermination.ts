import { clearAllCloudBindings } from '../stores/cloudWorkspaceStore';
import { clearAuthSession, getPersistedAuthSession } from '../stores/authStore';
import { notifyAuthRequired } from '../services/authEvents';
import { logoutSso } from '../services/ssoService';
import { isPublicCommunityPathname } from './communityPathname';
import { getDesktopAuthBridge } from '../platform/desktopAuth';

export type AuthTerminationReason =
  | 'manual'
  | 'invalid-token'
  | 'refresh-rejected'
  | 'account-disabled';

export interface TerminateAuthSessionOptions {
  reason: AuthTerminationReason;
  revokeRemote?: boolean;
  redirectToLogin?: boolean;
}

let terminationInFlight: Promise<void> | null = null;

/**
 * Clear all user-scoped client state exactly once and optionally revoke the
 * captured access token. Local cleanup happens synchronously so callers cannot
 * keep issuing authenticated requests while remote logout is in flight.
 * Automatic expiry leaves public community pages readable as a signed-out user.
 */
export function terminateAuthSession({
  reason,
  revokeRemote = false,
  redirectToLogin = reason === 'manual' ||
    typeof window === 'undefined' ||
    !isPublicCommunityPathname(window.location.pathname),
}: TerminateAuthSessionOptions): Promise<void> {
  if (terminationInFlight) return terminationInFlight;

  const accessToken = getPersistedAuthSession()?.accessToken ?? null;
  clearAuthSession();
  clearAllCloudBindings();
  if (redirectToLogin) notifyAuthRequired();

  const desktop = getDesktopAuthBridge();
  const remoteLogout = desktop
    ? desktop.logout(revokeRemote)
    : revokeRemote && accessToken
      ? logoutSso(accessToken)
      : Promise.resolve();
  terminationInFlight = remoteLogout
    .catch((error) => {
      // Local logout must still succeed when the token is already invalid or
      // the SSO service is temporarily unavailable.
      console.warn(`[auth] Remote logout failed after ${reason}:`, error);
    })
    .finally(() => {
      terminationInFlight = null;
    });
  return terminationInFlight;
}

/** Test-only reset for module-level single-flight state. */
export function __resetAuthTerminationForTests(): void {
  terminationInFlight = null;
}
