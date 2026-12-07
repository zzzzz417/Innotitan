/**
 * SSO service: thin wrappers around the CAD backend's SSO proxy endpoints.
 *
 * These calls bypass `apiClient` because:
 *   - exchange/refresh must NOT carry our (possibly expired) accessToken
 *   - calling apiClient from inside its own refresh path would recurse
 *
 * The CAD backend owns the InnoSOC client id/secret and forwards these calls.
 */

import type { ApiEnvelope, TokenResponse, UserInfo } from '../types/auth';
import { getCadApiBaseUrl } from './cadApiConfig';
import { buildCadRequestUrl } from './cadRequestContext';

const ACCOUNT_DISABLED_CODE = 40302;
const REFRESH_TOKEN_REJECTION_PATTERNS = [
  /refresh[_\s-]*token.*(?:无效|过期|失效|撤销)/i,
  /(?:无效|过期|失效|撤销).*refresh[_\s-]*token/i,
  /refresh[_\s-]*token.*(?:invalid|expired|revoked)/i,
  /(?:invalid|expired|revoked).*refresh[_\s-]*token/i,
];

// ----------------------------------------------------------------------------
// Config (Vite env vars)
// ----------------------------------------------------------------------------

export interface SsoConfig {
  baseUrl: string;
  redirectUri: string;
}

let cachedConfig: SsoConfig | null = null;

export function getSsoConfig(): SsoConfig {
  if (cachedConfig) return cachedConfig;
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  cachedConfig = {
    baseUrl: getCadApiBaseUrl(),
    redirectUri: origin ? `${origin}/sso/callback` : '',
  };
  return cachedConfig;
}

export function isSsoConfigured(): boolean {
  const cfg = getSsoConfig();
  return Boolean(cfg.baseUrl && cfg.redirectUri);
}

/** Test-only — clears the memoized config so tests can change env between cases. */
export function __resetSsoConfigForTests(): void {
  cachedConfig = null;
}

/** Test-only — install a fixed config so tests don't have to mock `import.meta.env`. */
export function __setSsoConfigForTests(config: SsoConfig): void {
  cachedConfig = { ...config };
}

// ----------------------------------------------------------------------------
// Error types
// ----------------------------------------------------------------------------

export class SsoApiError extends Error {
  readonly code: number;
  readonly httpStatus: number;
  constructor(code: number, message: string, httpStatus = 200) {
    super(message);
    this.name = 'SsoApiError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

/**
 * True when the error is a definite "not logged in / token invalid" response
 * from the SSO proxy. Session recovery uses this distinction for userinfo
 * failures; refresh callers terminate authentication on every refresh error.
 */
export function isSsoUnauthorizedError(error: unknown): boolean {
  return (
    error instanceof SsoApiError &&
    (error.httpStatus === 401 ||
      error.code === 401 ||
      error.code === ACCOUNT_DISABLED_CODE ||
      REFRESH_TOKEN_REJECTION_PATTERNS.some((pattern) => pattern.test(error.message)))
  );
}

async function unwrapEnvelope<T>(response: Response): Promise<T> {
  let envelope: ApiEnvelope<T>;
  try {
    envelope = (await response.json()) as ApiEnvelope<T>;
  } catch {
    throw new SsoApiError(response.status, `HTTP ${response.status}`, response.status);
  }
  if (envelope.code !== 200 && envelope.code !== 0) {
    throw new SsoApiError(envelope.code, envelope.message || 'SSO 请求失败', response.status);
  }
  return envelope.data;
}

// ----------------------------------------------------------------------------
// Endpoints
// ----------------------------------------------------------------------------

/** POST /api/sso/token — exchange one-time auth code for tokens */
export async function exchangeCodeForToken(code: string): Promise<TokenResponse> {
  const cfg = getSsoConfig();
  const response = await fetch(buildCadRequestUrl(`${cfg.baseUrl}/api/sso/token`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code,
      redirectUri: cfg.redirectUri,
    }),
  });
  return unwrapEnvelope<TokenResponse>(response);
}

/** POST /api/sso/token/refresh — exchange refreshToken for a new accessToken */
export async function refreshAccessToken(refreshToken: string): Promise<TokenResponse> {
  const cfg = getSsoConfig();
  const response = await fetch(buildCadRequestUrl(`${cfg.baseUrl}/api/sso/token/refresh`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refreshToken }),
  });
  return unwrapEnvelope<TokenResponse>(response);
}

/** GET /api/sso/userinfo — fetch user profile via accessToken */
export async function getSsoUserInfo(accessToken: string): Promise<UserInfo> {
  const cfg = getSsoConfig();
  const response = await fetch(buildCadRequestUrl(`${cfg.baseUrl}/api/sso/userinfo`), {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const user = await unwrapEnvelope<UserInfo>(response);
  if (typeof user.userId !== 'string' || !/^[1-9]\d*$/.test(user.userId)) {
    throw new SsoApiError(500, 'CAD 后端返回了无效的 SSO 用户 ID', 500);
  }
  return { ...user, userId: BigInt(user.userId).toString() };
}

/** POST /api/sso/token/verify — cheap check that accessToken is still valid */
export async function verifyToken(accessToken: string): Promise<boolean> {
  const cfg = getSsoConfig();
  try {
    const response = await fetch(buildCadRequestUrl(`${cfg.baseUrl}/api/sso/token/verify`), {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const result = await unwrapEnvelope<{ valid?: boolean }>(response);
    return result.valid === true;
  } catch (error) {
    if (isSsoUnauthorizedError(error)) return false;
    throw error;
  }
}

/** POST /api/sso/logout — revoke the current access token through the CAD backend. */
export async function logoutSso(accessToken: string): Promise<void> {
  const cfg = getSsoConfig();
  const response = await fetch(buildCadRequestUrl(`${cfg.baseUrl}/api/sso/logout`), {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
    keepalive: true,
  });
  await unwrapEnvelope<null>(response);
}

// ----------------------------------------------------------------------------
// URL builders
// ----------------------------------------------------------------------------

/**
 * Build the main-site login URL the user is redirected to when starting login.
 * The CAD backend injects the SSO client id. The main site is responsible for
 * authenticating through /api/auth/login with the OAuth parameters and then
 * redirecting its returned code and state to the validated callback URL.
 */
export async function buildMainSiteLoginUrl(state: string): Promise<string> {
  const cfg = getSsoConfig();
  const url = new URL(`${cfg.baseUrl}/api/sso/login-url`);
  url.searchParams.set('state', state);
  url.searchParams.set('redirectUri', cfg.redirectUri);
  const response = await fetch(buildCadRequestUrl(url));
  return unwrapEnvelope<{ url: string }>(response).then((data) => data.url);
}

export function buildSsoCallbackPath(): string {
  try {
    return new URL(getSsoConfig().redirectUri).pathname;
  } catch {
    return '/sso/callback';
  }
}
