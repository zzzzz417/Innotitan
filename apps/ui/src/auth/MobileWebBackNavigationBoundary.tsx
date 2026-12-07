import { useEffect, useState, type ReactNode } from 'react';
import { MobileWebBackNavigationProvider } from '../hooks/useMobileWebBackNavigation';
import { MOBILE_LAYOUT_MEDIA_QUERY } from '../stores/layoutStore';
import { isPublicCommunityPathname } from './communityPathname';

/** The editor owns mobile back layers; community routes use ordinary browser history. */
export function MobileWebBackNavigationBoundary({ children }: { children: ReactNode }) {
  const [isMobile, setIsMobile] = useState(
    () => window.matchMedia(MOBILE_LAYOUT_MEDIA_QUERY).matches
  );
  const [pathname, setPathname] = useState(() => window.location.pathname);

  useEffect(() => {
    const mediaQuery = window.matchMedia(MOBILE_LAYOUT_MEDIA_QUERY);
    const onMediaChange = (event: MediaQueryListEvent) => setIsMobile(event.matches);
    const onPopState = () => setPathname(window.location.pathname);
    mediaQuery.addEventListener('change', onMediaChange);
    window.addEventListener('popstate', onPopState);
    return () => {
      mediaQuery.removeEventListener('change', onMediaChange);
      window.removeEventListener('popstate', onPopState);
    };
  }, []);

  return (
    <MobileWebBackNavigationProvider enabled={isMobile && !isPublicCommunityPathname(pathname)}>
      {children}
    </MobileWebBackNavigationProvider>
  );
}
