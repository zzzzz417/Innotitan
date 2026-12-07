import { useCallback, useEffect, useState, type RefObject } from 'react';

export function useCommunityMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const sync = () => setMatches(media.matches);
    sync();
    media.addEventListener?.('change', sync);
    return () => media.removeEventListener?.('change', sync);
  }, [query]);
  return matches;
}

export function useCommunityVisibility(target: RefObject<HTMLElement | null>): boolean {
  const [intersecting, setIntersecting] = useState(true);
  const [foreground, setForeground] = useState(() => document.visibilityState !== 'hidden');
  useEffect(() => {
    const sync = () => setForeground(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);
  useEffect(() => {
    if (!target.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      setIntersecting(entries.some((entry) => entry.isIntersecting));
    });
    observer.observe(target.current);
    return () => observer.disconnect();
  }, [target]);
  return intersecting && foreground;
}

type FullscreenTarget = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
type FullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};

/** iPhone and embedded browsers without Fullscreen API still get a reversible expanded view. */
export function useCommunityFullscreen(target: RefObject<HTMLElement | null>) {
  const [native, setNative] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const doc = document as FullscreenDocument;
    const sync = () => {
      const current = doc.fullscreenElement ?? doc.webkitFullscreenElement;
      setNative(Boolean(current && current === target.current));
    };
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('webkitfullscreenchange', sync);
    return () => {
      document.removeEventListener('fullscreenchange', sync);
      document.removeEventListener('webkitfullscreenchange', sync);
    };
  }, [target]);
  useEffect(() => {
    if (!expanded) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setExpanded(false);
      target.current?.focus();
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [expanded, target]);
  const toggleFullscreen = useCallback(async () => {
    const doc = document as FullscreenDocument;
    const element = target.current as FullscreenTarget | null;
    if (expanded) {
      setExpanded(false);
      element?.focus();
    } else if (native) {
      if (doc.exitFullscreen) await doc.exitFullscreen().catch(() => undefined);
      else await doc.webkitExitFullscreen?.();
    } else if (element) {
      try {
        if (element.requestFullscreen) await element.requestFullscreen();
        else if (element.webkitRequestFullscreen) await element.webkitRequestFullscreen();
        else setExpanded(true);
      } catch {
        setExpanded(true);
      }
    }
  }, [expanded, native, target]);
  return { fullscreen: expanded || native, expanded, toggleFullscreen };
}
