/**
 * Auth-required fan-out: when an action needs a signed-in user (or a request
 * returned 401), redirect the browser straight to the SSO login page.
 */

import { redirectToSsoLogin } from '../auth/redirectToLogin';

export const AUTH_REQUIRED_EVENT = 'innocad:auth-required';

export function notifyAuthRequired(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(AUTH_REQUIRED_EVENT));
  }
  void redirectToSsoLogin();
}
