import { THEME_APPLIED_EVENT, type ThemeChromeState } from '@ui/themes';

export const PWA_CHROME_STORAGE_KEY = 'innocad-pwa-chrome-v2';
const PWA_CHROME_REFRESH_DELAY_MS = 80;

let activeChromeState: ThemeChromeState | null = null;

function setDocumentMetaContent(name: string, content: string): void {
  let meta = document.head.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = name;
    document.head.appendChild(meta);
  }
  meta.content = content;
}

function setDocumentThemeColor(content: string): void {
  let metas = Array.from(
    document.head.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')
  );
  if (metas.length === 0) {
    const meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.appendChild(meta);
    metas = [meta];
  }

  const [primaryMeta, ...duplicates] = metas;
  primaryMeta.removeAttribute('media');
  primaryMeta.setAttribute('content', content);
  for (const duplicate of duplicates) {
    duplicate.remove();
  }
}

function applyPwaChromeState(state: ThemeChromeState): void {
  const root = document.documentElement;
  root.style.setProperty('--pwa-bootstrap-bg', state.backgroundColor);
  root.style.setProperty('--pwa-system-bar-bg', state.backgroundColor);
  root.style.backgroundColor = state.backgroundColor;
  root.style.colorScheme = state.colorScheme;
  document.body.style.backgroundColor = state.backgroundColor;
  document.body.style.setProperty('--pwa-system-bar-bg', state.backgroundColor);
  document.body.style.colorScheme = state.colorScheme;

  setDocumentThemeColor(state.backgroundColor);
  setDocumentMetaContent('color-scheme', state.colorScheme);
  setDocumentMetaContent('apple-mobile-web-app-status-bar-style', state.appleStatusBarStyle);
  setDocumentMetaContent('msapplication-TileColor', state.backgroundColor);
  setDocumentMetaContent('msapplication-navbutton-color', state.backgroundColor);
}

export function applyPwaChrome(state: ThemeChromeState): void {
  activeChromeState = state;
  applyPwaChromeState(state);

  try {
    localStorage.setItem(PWA_CHROME_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Private browsing and locked-down WebViews can reject localStorage writes. Live metadata and
    // document colors still apply, so there is nothing else to recover here.
  }
}

export function initializePwaChromeSync(): () => void {
  const root = document.documentElement;
  let refreshTimer: number | null = null;
  const onThemeApplied = (event: Event) => {
    const state = (event as CustomEvent<ThemeChromeState>).detail;
    if (!state?.backgroundColor || !state.colorScheme || !state.appleStatusBarStyle) return;
    applyPwaChrome(state);
  };

  const refreshActiveChrome = () => {
    if (!activeChromeState) return;
    applyPwaChromeState(activeChromeState);
  };

  const scheduleChromeRefresh = () => {
    if (refreshTimer !== null) window.clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(() => {
      refreshTimer = null;
      refreshActiveChrome();
    }, PWA_CHROME_REFRESH_DELAY_MS);
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') scheduleChromeRefresh();
  };

  root.addEventListener(THEME_APPLIED_EVENT, onThemeApplied);
  window.visualViewport?.addEventListener('resize', scheduleChromeRefresh);
  window.addEventListener('focus', scheduleChromeRefresh);
  window.addEventListener('pageshow', scheduleChromeRefresh);
  document.addEventListener('visibilitychange', onVisibilityChange);

  return () => {
    root.removeEventListener(THEME_APPLIED_EVENT, onThemeApplied);
    window.visualViewport?.removeEventListener('resize', scheduleChromeRefresh);
    window.removeEventListener('focus', scheduleChromeRefresh);
    window.removeEventListener('pageshow', scheduleChromeRefresh);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    if (refreshTimer !== null) window.clearTimeout(refreshTimer);
  };
}
