/**
 * Shared SSO login redirect for explicit login buttons and auth-required gates.
 *
 * Web: starts the main-site SSO flow (full page navigation).
 * Desktop: login is not available yet; surfaces a toast and returns false.
 */

import { generateOAuthState, saveOAuthState } from './ssoCallback';
import { getPlatform } from '../platform';
import { buildMainSiteLoginUrl, isSsoConfigured } from '../services/ssoService';
import { t } from '../i18n';
import { notifyError } from '../utils/notifications';
import { getDesktopAuthBridge } from '../platform/desktopAuth';

let redirectInFlight = false;

/** True while the browser is intentionally leaving for the SSO login flow. */
export function isSsoLoginRedirectInProgress(): boolean {
  return redirectInFlight;
}

async function defaultRedirectToSsoLogin(): Promise<boolean> {
  const desktop = getDesktopAuthBridge();
  if (desktop) {
    await desktop.login();
    return true;
  }
  if (redirectInFlight) return true;

  if (getPlatform().capabilities.hasNativeMenu) {
    notifyError({
      operation: 'sso-login',
      error: new Error(t('login.desktopComingSoon')),
      displayMessage: t('login.desktopComingSoon'),
    });
    return false;
  }

  if (!isSsoConfigured()) {
    notifyError({
      operation: 'sso-login',
      error: new Error(t('login.notConfiguredError')),
      displayMessage: t('login.notConfiguredTitle'),
      description: t('login.notConfiguredDescription'),
    });
    return false;
  }

  redirectInFlight = true;
  try {
    const state = generateOAuthState();
    saveOAuthState(state);
    window.location.href = await buildMainSiteLoginUrl(state);
    return true;
  } catch (err) {
    redirectInFlight = false;
    notifyError({
      operation: 'sso-login',
      error: err,
      displayMessage: t('login.redirectFailed'),
    });
    return false;
  }
}

let redirectImpl: () => Promise<boolean> = defaultRedirectToSsoLogin;

/** Reset in-flight guard and restore the default redirect implementation (tests only). */
export function __resetRedirectToLoginForTests(): void {
  redirectInFlight = false;
  redirectImpl = defaultRedirectToSsoLogin;
}

/** Replace the redirect implementation (tests only). */
export function __setRedirectToSsoLoginImplForTests(impl: (() => Promise<boolean>) | null): void {
  redirectImpl = impl ?? defaultRedirectToSsoLogin;
}

/**
 * Redirect the browser to the SSO login page.
 *
 * @returns true when navigation was started (or is already in flight).
 */
export async function redirectToSsoLogin(): Promise<boolean> {
  return redirectImpl();
}
