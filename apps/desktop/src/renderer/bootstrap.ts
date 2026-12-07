// A desktop authorization code is handed to the backend before importing the
// editor, analytics, authStore or any ordinary Web login/recovery side effects.
if (!(window as Window & { __DESKTOP_SSO_HANDOFF__?: boolean }).__DESKTOP_SSO_HANDOFF__) {
  void import('./main');
}
export {};
