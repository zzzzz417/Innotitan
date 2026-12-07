import { useEffect, useState, type CSSProperties } from 'react';

interface MobileVisualViewportGeometry {
  height: number;
  offsetTop: number;
}

export type MobileVisualViewportStyle = CSSProperties & {
  '--mobile-visual-viewport-height'?: string;
  '--mobile-visual-viewport-offset-top'?: string;
};

function readVisualViewportGeometry(): MobileVisualViewportGeometry | null {
  if (typeof window === 'undefined' || !window.visualViewport) return null;

  const height = Math.max(0, window.visualViewport.height);
  const offsetTop = Math.max(0, window.visualViewport.offsetTop);
  return {
    height,
    offsetTop,
  };
}

function geometryMatches(
  current: MobileVisualViewportGeometry | null,
  next: MobileVisualViewportGeometry | null
) {
  return current?.height === next?.height && current?.offsetTop === next?.offsetTop;
}

/**
 * Keeps the isolated phone workspace inside the part of the browser that remains visible when
 * the software keyboard opens. CSS viewport units still describe the layout viewport in several
 * mobile browsers, while VisualViewport reports the keyboard-adjusted height and pan offset.
 */
export function useMobileVisualViewport(): MobileVisualViewportStyle | undefined {
  const [geometry, setGeometry] = useState<MobileVisualViewportGeometry | null>(() =>
    readVisualViewportGeometry()
  );

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;

    let animationFrame = 0;
    const delayedUpdates = new Set<number>();

    const updateGeometry = () => {
      window.cancelAnimationFrame(animationFrame);
      animationFrame = window.requestAnimationFrame(() => {
        const next = readVisualViewportGeometry();
        setGeometry((current) => (geometryMatches(current, next) ? current : next));
      });
    };

    const updateAfterKeyboardTransition = () => {
      updateGeometry();
      for (const delay of [120, 320]) {
        const timeout = window.setTimeout(() => {
          delayedUpdates.delete(timeout);
          updateGeometry();
        }, delay);
        delayedUpdates.add(timeout);
      }
    };

    viewport.addEventListener('resize', updateGeometry);
    viewport.addEventListener('scroll', updateGeometry);
    window.addEventListener('resize', updateGeometry);
    window.addEventListener('orientationchange', updateGeometry);
    window.addEventListener('focusin', updateAfterKeyboardTransition);
    window.addEventListener('focusout', updateAfterKeyboardTransition);

    return () => {
      window.cancelAnimationFrame(animationFrame);
      for (const timeout of delayedUpdates) window.clearTimeout(timeout);
      viewport.removeEventListener('resize', updateGeometry);
      viewport.removeEventListener('scroll', updateGeometry);
      window.removeEventListener('resize', updateGeometry);
      window.removeEventListener('orientationchange', updateGeometry);
      window.removeEventListener('focusin', updateAfterKeyboardTransition);
      window.removeEventListener('focusout', updateAfterKeyboardTransition);
    };
  }, []);

  if (!geometry) return undefined;

  return {
    '--mobile-visual-viewport-height': `${geometry.height}px`,
    '--mobile-visual-viewport-offset-top': `${geometry.offsetTop}px`,
  };
}
