/**
 * Handles `/sso/callback?code=...&state=...` at app boot.
 *
 * Called once from `apps/web/src/main.tsx` before the React tree renders.
 * Successful exchange writes the session to authStore and strips the URL.
 */

import { buildAuthSession, setAuthCredentials, setAuthSession } from '../stores/authStore';
import { exchangeCodeForToken, getSsoUserInfo, isSsoConfigured } from '../services/ssoService';

const STATE_STORAGE_KEY = 'openscad_studio_sso_state';

export function saveOAuthState(state: string): void {
  try {
    sessionStorage.setItem(STATE_STORAGE_KEY, state);
  } catch {
    // sessionStorage might be unavailable in some embeddings — non-fatal
  }
}

export function takeOAuthState(): string | null {
  try {
    const value = sessionStorage.getItem(STATE_STORAGE_KEY);
    if (value !== null) sessionStorage.removeItem(STATE_STORAGE_KEY);
    return value;
  } catch {
    return null;
  }
}

export function generateOAuthState(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface SsoCallbackResult {
  /** Whether the current URL was an SSO callback URL we tried to handle. */
  handled: boolean;
  /** Whether the SSO login flow succeeded end to end. */
  success: boolean;
  /** Human-readable error message if `success` is false. */
  error?: string;
}

/**
 * If the current URL is the SSO callback, exchange the code for a token,
 * fetch the user profile, persist the session, and strip the code from the URL.
 *
 * Safe to call when there's no callback in the URL — returns `{ handled: false }`.
 */
export async function handleSsoCallbackIfPresent(): Promise<SsoCallbackResult> {
  if (typeof window === 'undefined') {
    return { handled: false, success: false };
  }

  if (window.location.pathname !== '/sso/callback') {
    return { handled: false, success: false };
  }

  const params = new URLSearchParams(window.location.search);
  const code = params.get('code');
  const state = params.get('state');
  const errorParam = params.get('error');

  // Always strip the callback params from the URL afterwards
  const cleanUp = () => {
    try {
      window.history.replaceState({}, document.title, '/');
    } catch {
      // ignore
    }
  };

  if (errorParam) {
    cleanUp();
    return { handled: true, success: false, error: errorParam };
  }

  if (!code) {
    cleanUp();
    return { handled: true, success: false, error: '回调链接缺少 code 参数' };
  }

  if (!isSsoConfigured()) {
    cleanUp();
    return {
      handled: true,
      success: false,
      error: 'CAD 后端 SSO 代理未配置，请检查前端 /api 代理和后端 SSO_* 环境变量',
    };
  }

  const expectedState = takeOAuthState();
  if (!expectedState || !state || expectedState !== state) {
    cleanUp();
    return { handled: true, success: false, error: '登录状态校验失败 (state mismatch)' };
  }

  try {
    const tokens = await exchangeCodeForToken(code);
    setAuthCredentials(tokens);
    const user = await getSsoUserInfo(tokens.accessToken);
    setAuthSession(buildAuthSession(tokens, user));
    cleanUp();
    return { handled: true, success: true };
  } catch (err) {
    cleanUp();
    const message = err instanceof Error ? err.message : String(err);
    return { handled: true, success: false, error: message };
  }
}
