import type { UserInfo } from '../types/auth';

export interface DesktopAccessSession {
  accessToken: string;
  accessTokenExpireAt: number;
  user: UserInfo;
}

export interface DesktopAccessSnapshot {
  revision: number;
  session: DesktopAccessSession | null;
}

export interface DesktopAuthBridge {
  readonly version: 1;
  getSession(): Promise<DesktopAccessSnapshot>;
  refreshSession(rejectedAccessToken?: string): Promise<DesktopAccessSnapshot>;
  login(): Promise<void>;
  logout(revokeRemote?: boolean): Promise<void>;
  ready(): Promise<void>;
  onSessionChanged(callback: (snapshot: DesktopAccessSnapshot) => void): () => void;
}

declare global {
  interface Window {
    innocadDesktop?: DesktopAuthBridge;
  }
}

export function getDesktopAuthBridge(): DesktopAuthBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = window.innocadDesktop;
  return bridge?.version === 1 ? bridge : null;
}

export function isDesktopRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    ('__TAURI_INTERNALS__' in window || getDesktopAuthBridge() !== null)
  );
}
