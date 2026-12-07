import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
} from 'react';
import { toast } from 'sonner';
import { t } from '../i18n';
import { isPublicCommunityPathname } from '../auth/communityPathname';

const HISTORY_GUARD_KEY = '__innocadMobileBackGuard';
const EXIT_CONFIRM_WINDOW_MS = 2_000;
const EXIT_TOAST_ID = 'mobile-back-exit-confirmation';
const HISTORY_RESTORE_FALLBACK_MS = 100;

interface BackLayer {
  order: number;
  onBack: () => void;
}

interface MobileWebBackNavigationContextValue {
  register: (id: symbol, onBack: () => void) => () => void;
}

const MobileWebBackNavigationContext = createContext<MobileWebBackNavigationContextValue | null>(
  null
);

interface MobileWebBackNavigationProviderProps {
  enabled: boolean;
  children: ReactNode;
}

/**
 * Owns one same-URL browser history entry while the phone Web shell is active.
 * Secondary surfaces register callbacks instead of adding their own history entries, which keeps
 * button-driven transitions (for example drawer -> settings) free from stale "ghost" states.
 */
export function MobileWebBackNavigationProvider({
  enabled,
  children,
}: MobileWebBackNavigationProviderProps) {
  const layersRef = useRef(new Map<symbol, BackLayer>());
  const nextLayerOrderRef = useRef(0);
  const lastHomeBackAtRef = useRef(0);
  const exitConfirmTimerRef = useRef<number | null>(null);
  const rearmGuardRef = useRef<() => void>(() => {});

  const register = useCallback((id: symbol, onBack: () => void) => {
    const existing = layersRef.current.get(id);
    layersRef.current.set(id, {
      order: existing?.order ?? ++nextLayerOrderRef.current,
      onBack,
    });
    if (exitConfirmTimerRef.current !== null) {
      window.clearTimeout(exitConfirmTimerRef.current);
      exitConfirmTimerRef.current = null;
    }
    lastHomeBackAtRef.current = 0;
    toast.dismiss(EXIT_TOAST_ID);
    rearmGuardRef.current();

    return () => {
      layersRef.current.delete(id);
    };
  }, []);

  useEffect(() => {
    if (!enabled) return;

    const layers = layersRef.current;
    const guardId = `mobile-back-${Math.random().toString(36).slice(2)}`;
    const currentState =
      window.history.state && typeof window.history.state === 'object' ? window.history.state : {};
    const currentGuard = currentState[HISTORY_GUARD_KEY];
    const guardState = {
      ...currentState,
      [HISTORY_GUARD_KEY]: typeof currentGuard === 'string' ? currentGuard : guardId,
    };
    let releasingToBrowser = false;
    let guardArmed = typeof currentGuard === 'string';
    let restoreFallbackTimer: number | null = null;

    const clearRestoreFallback = () => {
      if (restoreFallbackTimer === null) return;
      window.clearTimeout(restoreFallbackTimer);
      restoreFallbackTimer = null;
    };

    const rearmGuard = () => {
      if (guardArmed || releasingToBrowser || restoreFallbackTimer !== null) return;

      // Returning to the existing guard entry is more reliable in Android Chrome/WebView than
      // synchronously calling pushState() from inside the popstate handler. Some Android builds
      // finish the original back navigation after that synchronous push, leaving the page on the
      // unguarded entry so the next hardware-back press exits immediately.
      window.history.forward();
      restoreFallbackTimer = window.setTimeout(() => {
        restoreFallbackTimer = null;
        if (guardArmed || releasingToBrowser) return;
        window.history.pushState(guardState, '', window.location.href);
        guardArmed = true;
      }, HISTORY_RESTORE_FALLBACK_MS);
    };
    rearmGuardRef.current = rearmGuard;

    if (typeof currentGuard !== 'string') {
      window.history.pushState(guardState, '', window.location.href);
      guardArmed = true;
    }

    const handlePopState = (event: PopStateEvent) => {
      // The route boundary updates after this event. Do not let the previous editor guard
      // intercept a browser navigation into the public community in that render gap.
      if (isPublicCommunityPathname(window.location.pathname)) return;
      if (event.state?.[HISTORY_GUARD_KEY] === guardState[HISTORY_GUARD_KEY]) {
        clearRestoreFallback();
        guardArmed = true;
        return;
      }
      if (releasingToBrowser) return;
      guardArmed = false;

      const topLayer = Array.from(layers.values()).reduce<BackLayer | null>(
        (top, layer) => (!top || layer.order > top.order ? layer : top),
        null
      );

      if (topLayer) {
        lastHomeBackAtRef.current = 0;
        topLayer.onBack();
        rearmGuard();
        return;
      }

      const now = Date.now();
      if (
        lastHomeBackAtRef.current > 0 &&
        now - lastHomeBackAtRef.current <= EXIT_CONFIRM_WINDOW_MS
      ) {
        lastHomeBackAtRef.current = 0;
        releasingToBrowser = true;
        if (exitConfirmTimerRef.current !== null) {
          window.clearTimeout(exitConfirmTimerRef.current);
          exitConfirmTimerRef.current = null;
        }
        toast.dismiss(EXIT_TOAST_ID);
        return;
      }

      lastHomeBackAtRef.current = now;
      toast.info(t('mobileWorkspace.backAgainToExit'), {
        id: EXIT_TOAST_ID,
        duration: EXIT_CONFIRM_WINDOW_MS,
      });
      exitConfirmTimerRef.current = window.setTimeout(() => {
        exitConfirmTimerRef.current = null;
        lastHomeBackAtRef.current = 0;
        rearmGuard();
      }, EXIT_CONFIRM_WINDOW_MS);
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      clearRestoreFallback();
      if (exitConfirmTimerRef.current !== null) {
        window.clearTimeout(exitConfirmTimerRef.current);
        exitConfirmTimerRef.current = null;
      }
      rearmGuardRef.current = () => {};
      toast.dismiss(EXIT_TOAST_ID);
      layers.clear();
      lastHomeBackAtRef.current = 0;
    };
  }, [enabled]);

  const value = useMemo(() => ({ register }), [register]);

  return (
    <MobileWebBackNavigationContext.Provider value={enabled ? value : null}>
      {children}
    </MobileWebBackNavigationContext.Provider>
  );
}

/** Registers one active mobile surface as a back-navigation layer. Later layers take priority. */
// eslint-disable-next-line react-refresh/only-export-components -- provider consumers share this registration hook
export function useMobileWebBackLayer(active: boolean, onBack: () => void) {
  const context = useContext(MobileWebBackNavigationContext);
  const idRef = useRef(Symbol('mobile-web-back-layer'));
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  useLayoutEffect(() => {
    if (!active || !context) return;
    return context.register(idRef.current, () => onBackRef.current());
  }, [active, context]);
}
