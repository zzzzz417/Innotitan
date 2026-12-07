/**
 * SSO authentication types.
 *
 * Mirrors the InnoSOC SSO API contract:
 * see `docs/superpowers/docs/sso api 文档.md`
 * and `docs/superpowers/docs/2026-05-21-subsite-sso-integration-template.md`.
 */

/** Raw token response from POST /api/sso/token or /api/sso/token/refresh */
export interface TokenResponse {
  accessToken: string;
  refreshToken: string;
  /** Seconds until accessToken expires */
  expiresIn: number;
  tokenType: string;
}

/** User profile returned by GET /api/sso/userinfo or /api/user/info */
export interface UserInfo {
  /** Decimal SSO BIGINT. Keep as text because it can exceed Number.MAX_SAFE_INTEGER. */
  userId: string;
  username: string;
  nickname?: string;
  avatar?: string;
  email?: string;
  phone?: string;
  registerSource?: string;
  /** UTC Unix timestamp supplied by SSO (seconds or milliseconds). */
  create_at?: number;
  /** Normalized registration instant returned by the CAD SSO proxy. */
  registeredAt?: string;
  createTime?: string;
  roles?: string[];
}

export interface AccessAuthSession {
  accessToken: string;
  /** Absolute epoch ms when accessToken expires */
  accessTokenExpireAt: number;
  user: UserInfo;
}

/** Browser sessions own their refresh token and persistence. */
export interface WebAuthSession extends AccessAuthSession {
  source?: 'web';
  refreshToken: string;
}

/** Electron keeps its refresh credential exclusively in the main-process vault. */
export interface ElectronAuthSession extends AccessAuthSession {
  source: 'electron';
  refreshToken?: never;
}

export type AuthSession = WebAuthSession | ElectronAuthSession;

/** Standard envelope returned by every InnoSOC API */
export interface ApiEnvelope<T> {
  code: number;
  message: string;
  data: T;
}

/** Known SSO/business error codes used in UI branching */
export const AuthErrorCode = {
  Unauthorized: 401,
  ClientIdNotFound: 2001,
  RedirectUriMismatch: 2003,
  InvalidAuthorizationCode: 2004,
  AccountDisabled: 40302,
  ProjectSourceConflict: 40901,
  ConversationRevisionConflict: 40902,
} as const;

export type AuthErrorCode = (typeof AuthErrorCode)[keyof typeof AuthErrorCode];
