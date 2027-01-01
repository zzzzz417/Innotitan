/**
 * Auto-hide native scrollbars across the UI:
 * - Hidden by default until an element actually scrolls.
 * - While visible, hovering over the scrollbar edge or dragging the thumb keeps
 *   it visible.
 * - After scrolling stops (and the pointer is not on the scrollbar), it lingers
 *   briefly then fades out.
 * - Hovering over a hidden scrollbar edge never wakes it up.
 */

const HIDE_DELAY_MS = 900;
const FADE_DURATION_MS = 200;
const MIN_HIT_ZONE_PX = 14;

function isPointerOverScrollbar(el: HTMLElement, x: number, y: number): boolean {
  const rect = el.getBoundingClientRect();
  if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) {
    return false;
  }

  const hasVertical = el.scrollHeight > el.clientHeight + 1;
  if (hasVertical) {
    const vWidth = Math.max(el.offsetWidth - el.clientWidth, MIN_HIT_ZONE_PX);
    if (x >= rect.right - vWidth) {
      return true;
    }
  }

  const hasHorizontal = el.scrollWidth > el.clientWidth + 1;
  if (hasHorizontal) {
    const hHeight = Math.max(el.offsetHeight - el.clientHeight, MIN_HIT_ZONE_PX);
    if (y >= rect.bottom - hHeight) {
      return true;
    }
  }

  return false;
}

function canScroll(el: HTMLElement): boolean {
  return el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
}

let installed = false;

export function installAutoHideScrollbars(): () => void {
  if (installed || typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {};
  }
  installed = true;

  const activeElements = new Set<HTMLElement>();
  const hideTimers = new Map<HTMLElement, number>();
  const fadeTimers = new Map<HTMLElement, number>();
  const lastPointer = { x: -1, y: -1, inside: false };
  let dragTarget: HTMLElement | null = null;

  const clearTimers = (el: HTMLElement) => {
    const hideId = hideTimers.get(el);
    if (hideId !== undefined) {
      window.clearTimeout(hideId);
      hideTimers.delete(el);
    }
    const fadeId = fadeTimers.get(el);
    if (fadeId !== undefined) {
      window.clearTimeout(fadeId);
      fadeTimers.delete(el);
    }
  };

  const cleanupElement = (el: HTMLElement) => {
    clearTimers(el);
    activeElements.delete(el);
    if (dragTarget === el) {
      dragTarget = null;
    }
    delete el.dataset.scrollbarState;
  };

  const scheduleHide = (el: HTMLElement) => {
    clearTimers(el);
    const hideId = window.setTimeout(() => {
      hideTimers.delete(el);
      if (!el.isConnected) {
        cleanupElement(el);
        return;
      }
      if (dragTarget === el || (lastPointer.inside && isPointerOverScrollbar(el, lastPointer.x, lastPointer.y))) {
        return;
      }
      el.dataset.scrollbarState = 'fading';
      const fadeId = window.setTimeout(() => {
        fadeTimers.delete(el);
        cleanupElement(el);
      }, FADE_DURATION_MS);
      fadeTimers.set(el, fadeId);
    }, HIDE_DELAY_MS);
    hideTimers.set(el, hideId);
  };

  const showElement = (el: HTMLElement) => {
    clearTimers(el);
    activeElements.add(el);
    el.dataset.scrollbarState = 'visible';
  };

  const onScroll = (event: Event) => {
    const target = event.target;
    const el =
      target instanceof HTMLElement
        ? target
        : target === document
          ? document.documentElement
          : null;
    if (!el || !canScroll(el)) return;

    showElement(el);
    if (
      dragTarget !== el &&
      !(lastPointer.inside && isPointerOverScrollbar(el, lastPointer.x, lastPointer.y))
    ) {
      scheduleHide(el);
    }
  };

  const onPointerMove = (event: PointerEvent) => {
    lastPointer.x = event.clientX;
    lastPointer.y = event.clientY;
    lastPointer.inside = true;

    if (activeElements.size === 0) return;

    for (const el of Array.from(activeElements)) {
      if (!el.isConnected) {
        cleanupElement(el);
        continue;
      }
      if (dragTarget === el) continue;

      if (isPointerOverScrollbar(el, event.clientX, event.clientY)) {
        showElement(el);
      } else if (!hideTimers.has(el) && !fadeTimers.has(el)) {
        scheduleHide(el);
      }
    }
  };

  const onPointerDown = (event: PointerEvent) => {
    lastPointer.x = event.clientX;
    lastPointer.y = event.clientY;
    lastPointer.inside = true;

    if (activeElements.size === 0) return;

    for (const el of Array.from(activeElements)) {
      if (!el.isConnected) {
        cleanupElement(el);
        continue;
      }
      if (isPointerOverScrollbar(el, event.clientX, event.clientY)) {
        dragTarget = el;
        showElement(el);
        break;
      }
    }
  };

  const releaseDrag = (x?: number, y?: number) => {
    if (!dragTarget) return;
    const el = dragTarget;
    dragTarget = null;
    if (!el.isConnected) {
      cleanupElement(el);
      return;
    }
    if (!activeElements.has(el)) return;
    const stillOver =
      x !== undefined && y !== undefined && lastPointer.inside && isPointerOverScrollbar(el, x, y);
    if (!stillOver) {
      scheduleHide(el);
    }
  };

  const onPointerUp = (event: PointerEvent) => {
    releaseDrag(event.clientX, event.clientY);
  };

  const onPointerCancel = () => {
    releaseDrag();
  };

  const onWindowLeave = () => {
    lastPointer.inside = false;
    releaseDrag();
    for (const el of Array.from(activeElements)) {
      if (!el.isConnected) {
        cleanupElement(el);
        continue;
      }
      if (!hideTimers.has(el) && !fadeTimers.has(el)) {
        scheduleHide(el);
      }
    }
  };

  const onMouseOut = (event: MouseEvent) => {
    if (event.relatedTarget === null) {
      onWindowLeave();
    }
  };

  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });
  window.addEventListener('pointerup', onPointerUp, { passive: true });
  window.addEventListener('pointercancel', onPointerCancel, { passive: true });
  window.addEventListener('mouseout', onMouseOut, { passive: true });
  window.addEventListener('blur', onWindowLeave);

  return () => {
    installed = false;
    document.removeEventListener('scroll', onScroll, { capture: true });
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerdown', onPointerDown, { capture: true });
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerCancel);
    window.removeEventListener('mouseout', onMouseOut);
    window.removeEventListener('blur', onWindowLeave);
    for (const el of Array.from(activeElements)) {
      cleanupElement(el);
    }
  };
}
