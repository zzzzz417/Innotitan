import { useSyncExternalStore } from 'react';
import type {
  AuthSession,
  WebAuthSession,
  ElectronAuthSession,
  TokenResponse,
  UserInfo,
} from '../types/auth';
import { getDesktopAuthBridge, type DesktopAccessSnapshot } from '../platform/desktopAuth';

// ============================================================================
// Storage
// ============================================================================

const STORAGE_KEY = 'openscad_studio_sso_session';
const OBF_PREFIX = 'obf1:';
export const AUTH_SESSION_CLEARING_EVENT = 'innocad:auth-session-clearing';

export type PersistedAuthSession = Omit<WebAuthSession, 'user'> & {
  user?: UserInfo;
};

type UserInfoInput = Omit<UserInfo, 'userId'> & { userId: string | number };
type AuthSessionInput = (Omit<WebAuthSession, 'user'> | Omit<ElectronAuthSession, 'user'>) & {
  user: UserInfoInput;
};

function normalizeUserInfo(user: UserInfoInput): UserInfo {
  if (typeof user.userId === 'number' && !Number.isSafeInteger(user.userId)) {
    throw new Error('SSO userId must not be supplied as an unsafe JavaScript number');
  }
  const text = String(user.userId);
  if (!/^[1-9]\d*$/.test(text)) throw new Error('SSO userId must be a positive decimal integer');
  return { ...user, userId: BigInt(text).toString() };
}

/** Light obfuscation — same scheme used by apiKeyStore. Not real encryption. */
function obfuscate(value: string): string {
  return OBF_PREFIX + btoa(unescape(encodeURIComponent(value)).split('').reverse().join(''));
}

function deobfuscate(stored: string): string | null {
  if (!stored.startsWith(OBF_PREFIX)) return null;
  try {
    return decodeURIComponent(
      escape(atob(stored.slice(OBF_PREFIX.length)).split('').reverse().join(''))
    );
  } catch {
    return null;
  }
}

function readPersistedFromStorage(): PersistedAuthSession | null {
  if (getDesktopAuthBridge()) return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const json = deobfuscate(raw);
    if (!json) return null;
    const parsed = JSON.parse(json) as Partial<PersistedAuthSession>;
    if (!parsed?.accessToken || !parsed?.refreshToken) {
      return null;
    }
    const persisted = {
      accessToken: parsed.accessToken,
      refreshToken: parsed.refreshToken,
      accessTokenExpireAt:
        typeof parsed.accessTokenExpireAt === 'number' ? parsed.accessTokenExpireAt : 0,
    };
    // Numeric user IDs may already have been rounded by an older build. Keep
    // the credentials but force userinfo to be fetched again before login is
    // considered complete.
    if (!parsed.user || typeof parsed.user.userId !== 'string') return persisted;
    return { ...persisted, user: normalizeUserInfo(parsed.user) };
  } catch {
    return null;
  }
}

function readFromStorage(): AuthSession | null {
  const persisted = readPersistedFromStorage();
  if (!persisted?.user) return null;
  return { ...persisted, user: persisted.user };
}

function writeToStorage(session: PersistedAuthSession | ElectronAuthSession | null): void {
  if (getDesktopAuthBridge()) {
    // Discard old browser credentials in this dedicated Electron storage partition.
    localStorage.removeItem(STORAGE_KEY);
    return;
  }
  if (session === null) {
    localStorage.removeItem(STORAGE_KEY);
    return;
  }
  localStorage.setItem(STORAGE_KEY, obfuscate(JSON.stringify(session)));
}

// ============================================================================
// Reactive store (useSyncExternalStore, like apiKeyStore)
// ============================================================================

let currentSession: AuthSession | null = readFromStorage();
let desktopRevision = -1;
const listeners = new Set<() => void>();

// Keep login-state detection correct across tabs: a login/logout in another
// tab fires a `storage` event here, so this tab re-reads the persisted
// session instead of holding on to a stale in-memory copy.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (getDesktopAuthBridge()) return;
    if (event.key !== null && event.key !== STORAGE_KEY) return;
    currentSession = readFromStorage();
    notify();
  });
}

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Non-React workers cancel owner-bound work in the same turn as a session change. */
export const subscribeAuthSession = subscribe;

function getSnapshot(): AuthSession | null {
  return currentSession;
}

// ============================================================================
// Public API
// ============================================================================

export function getAuthSession(): AuthSession | null {
  return currentSession;
}

/** Return token state even when the cached user profile is missing. */
export function getPersistedAuthSession(): PersistedAuthSession | ElectronAuthSession | null {
  if (getDesktopAuthBridge()) return currentSession ? { ...currentSession } : null;
  const persisted = readPersistedFromStorage();
  return persisted ? { ...persisted } : null;
}

export function setAuthSession(session: AuthSessionInput): void {
  if (getDesktopAuthBridge() && session.source !== 'electron') return;
  currentSession = { ...session, user: normalizeUserInfo(session.user) };
  writeToStorage(currentSession);
  notify();
}

/** Only monotonic snapshots from the main process can install a desktop session. */
export function applyDesktopAccessSnapshot(snapshot: DesktopAccessSnapshot): void {
  if (!getDesktopAuthBridge() || snapshot.revision <= desktopRevision) return;
  desktopRevision = snapshot.revision;
  if (!snapshot.session) {
    clearAuthSession();
    return;
  }
  const { accessToken, accessTokenExpireAt, user } = snapshot.session;
  const profile =
    currentSession?.user.userId === user.userId ? { ...currentSession.user, ...user } : user;
  setAuthSession({ accessToken, accessTokenExpireAt, user: profile, source: 'electron' });
}

export function clearAuthSession(): void {
  if (currentSession && typeof window !== 'undefined') {
    // Recovery listeners must still see the outgoing account when saving their final snapshot.
    window.dispatchEvent(new Event(AUTH_SESSION_CLEARING_EVENT));
  }
  currentSession = null;
  writeToStorage(null);
  notify();
}

export function buildAuthSession(token: TokenResponse, user: UserInfoInput): WebAuthSession {
  return {
    accessToken: token.accessToken,
    refreshToken: token.refreshToken,
    accessTokenExpireAt: Date.now() + token.expiresIn * 1000,
    user: normalizeUserInfo(user),
  };
}

/** Persist newly issued tokens before userinfo has completed. */
export function setAuthCredentials(token: TokenResponse): void {
  currentSession = null;
  writeToStorage({
    accessToken: token.accessToken,
    refreshToken: token.refreshToken,
    accessTokenExpireAt: Date.now() + token.expiresIn * 1000,
  });
  notify();
}

/** Update only the token fields, keeping the existing user profile. */
export function updateAuthTokens(token: TokenResponse): void {
  if (!currentSession || currentSession.source === 'electron') return;
  currentSession = {
    ...currentSession,
    accessToken: token.accessToken,
    refreshToken: token.refreshToken,
    accessTokenExpireAt: Date.now() + token.expiresIn * 1000,
  };
  writeToStorage(currentSession);
  notify();
}

/** Update locally cached profile fields returned by a CAD-owned profile action. */
export function updateAuthUser(user: Partial<UserInfo>): void {
  if (!currentSession) return;
  currentSession = {
    ...currentSession,
    user: { ...currentSession.user, ...user },
  };
  writeToStorage(currentSession);
  notify();
}

export function isLoggedIn(): boolean {
  return currentSession !== null;
}

/** Returns true when accessToken is expired or expires within `safetyMs`. */
export function isAccessTokenExpiringSoon(safetyMs = 60_000): boolean {
  if (!currentSession) return false;
  return Date.now() > currentSession.accessTokenExpireAt - safetyMs;
}

// ============================================================================
// React hooks
// ============================================================================

export function useAuthSession(): AuthSession | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useIsLoggedIn(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => currentSession !== null,
    () => currentSession !== null
  );
}
