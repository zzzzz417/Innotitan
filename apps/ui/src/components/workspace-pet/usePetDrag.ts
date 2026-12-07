import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';

/** The conversation panel; the pet may roam anywhere inside it, below the frosted header. */
const BOUNDARY_SELECTOR = '[data-ai-navigation-boundary]';
/** The panel's heading row (project name, new conversation); the pet stays below it. */
const PANEL_ACTIONS_SELECTOR = '.ai-panel-actions';
/** The drawn character, which extends above the pet's layout box. */
const AVATAR_SELECTOR = '.workspace-pet__avatar';
const STORAGE_KEY = 'innocad-studio-pet-offset-v1';
/** Pointer travel below this stays a click, so tapping the pet still opens its menu. */
const DRAG_THRESHOLD_PX = 4;
/** Breathing room between the pet and the panel edges. */
const EDGE_PADDING_PX = 4;

export interface PetOffset {
  x: number;
  y: number;
}

/** Which way the speech bubble and menu open, so they stay inside the panel. */
export interface PetPlacement {
  horizontal: 'start' | 'end';
  vertical: 'above' | 'below';
}

const ORIGIN: PetOffset = { x: 0, y: 0 };
const DEFAULT_PLACEMENT: PetPlacement = { horizontal: 'start', vertical: 'above' };

function readStoredOffset(): PetOffset {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      Number.isFinite((parsed as PetOffset).x) &&
      Number.isFinite((parsed as PetOffset).y)
    ) {
      return { x: (parsed as PetOffset).x, y: (parsed as PetOffset).y };
    }
  } catch {
    // Storage can be unavailable (private mode, blocked site data); the default spot works.
  }
  return ORIGIN;
}

function storeOffset(offset: PetOffset) {
  try {
    if (offset.x === 0 && offset.y === 0) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(offset));
  } catch {
    // Position memory is a convenience only.
  }
}

function boundaryRect(boundary: HTMLElement) {
  const rect = boundary.getBoundingClientRect();
  // The panel runs under the frosted app header; keep the pet in the visible part.
  const inset = parseFloat(getComputedStyle(boundary).getPropertyValue('--viewer-top-inset'));
  let top = rect.top + (Number.isFinite(inset) ? inset : 0);
  const actions = boundary.querySelector(PANEL_ACTIONS_SELECTOR)?.getBoundingClientRect();
  if (actions && actions.bottom > top && actions.bottom < rect.bottom) top = actions.bottom;
  return {
    left: rect.left + EDGE_PADDING_PX,
    right: rect.right - EDGE_PADDING_PX,
    top: top + EDGE_PADDING_PX,
    bottom: rect.bottom - EDGE_PADDING_PX,
  };
}

/** The pet's visible extent: its layout box plus the character drawn above it. */
function petRect(root: HTMLElement): DOMRect {
  const box = root.getBoundingClientRect();
  const avatar = root.querySelector(AVATAR_SELECTOR)?.getBoundingClientRect();
  if (!avatar) return box;
  const left = Math.min(box.left, avatar.left);
  const top = Math.min(box.top, avatar.top);
  return new DOMRect(
    left,
    top,
    Math.max(box.right, avatar.right) - left,
    Math.max(box.bottom, avatar.bottom) - top
  );
}

/**
 * Clamps a desired offset so the pet's box stays inside the boundary. `current` is the offset
 * the measured rect was taken at; the pet's untransformed spot is the rect minus that offset.
 */
function clampOffset(
  desired: PetOffset,
  current: PetOffset,
  pet: DOMRect,
  bounds: ReturnType<typeof boundaryRect>
): PetOffset {
  const baseLeft = pet.left - current.x;
  const baseTop = pet.top - current.y;
  const clamp = (value: number, min: number, max: number) =>
    max < min ? min : Math.min(max, Math.max(min, value));
  return {
    x: Math.round(clamp(desired.x, bounds.left - baseLeft, bounds.right - baseLeft - pet.width)),
    y: Math.round(clamp(desired.y, bounds.top - baseTop, bounds.bottom - baseTop - pet.height)),
  };
}

function placementFor(pet: DOMRect, bounds: ReturnType<typeof boundaryRect>): PetPlacement {
  const centerX = pet.left + pet.width / 2;
  return {
    // The bubble and menu sit beside/above the pet; flip them toward the roomier side.
    horizontal: centerX - bounds.left < bounds.right - centerX ? 'end' : 'start',
    vertical: pet.top - bounds.top < bounds.bottom - pet.bottom ? 'below' : 'above',
  };
}

/**
 * Lets the pet be dragged anywhere within the conversation panel. A press that barely moves
 * is still a click; a real drag swallows the click that follows it. The spot is remembered
 * per browser and re-clamped whenever the panel resizes.
 */
export function usePetDrag(rootRef: RefObject<HTMLElement>, enabled: boolean) {
  const [offset, setOffset] = useState<PetOffset>(readStoredOffset);
  const [placement, setPlacement] = useState<PetPlacement>(DEFAULT_PLACEMENT);
  const [dragging, setDragging] = useState(false);
  const offsetRef = useRef(offset);
  offsetRef.current = offset;
  const suppressClickRef = useRef(false);

  const measure = useCallback(() => {
    const root = rootRef.current;
    const boundary = root?.closest<HTMLElement>(BOUNDARY_SELECTOR);
    if (!root || !boundary) return null;
    return { pet: petRect(root), bounds: boundaryRect(boundary), boundary };
  }, [rootRef]);

  // Keep the remembered spot valid as the panel or window changes size.
  useLayoutEffect(() => {
    if (!enabled) return;
    const settle = () => {
      const measured = measure();
      if (!measured) return;
      const current = offsetRef.current;
      const next = clampOffset(current, current, measured.pet, measured.bounds);
      const pet = new DOMRect(
        measured.pet.left + next.x - current.x,
        measured.pet.top + next.y - current.y,
        measured.pet.width,
        measured.pet.height
      );
      setPlacement(placementFor(pet, measured.bounds));
      if (next.x !== current.x || next.y !== current.y) setOffset(next);
    };
    settle();
    const boundary = rootRef.current?.closest<HTMLElement>(BOUNDARY_SELECTOR);
    if (!boundary || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(settle);
    observer.observe(boundary);
    return () => observer.disconnect();
  }, [enabled, measure, rootRef]);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (!enabled || event.button !== 0) return;
      const measured = measure();
      if (!measured) return;
      const target = event.currentTarget;
      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startY = event.clientY;
      const startOffset = offsetRef.current;
      let moved = false;

      const onMove = (move: PointerEvent) => {
        if (move.pointerId !== pointerId) return;
        const dx = move.clientX - startX;
        const dy = move.clientY - startY;
        if (!moved) {
          if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
          moved = true;
          setDragging(true);
          try {
            target.setPointerCapture(pointerId);
          } catch {
            // Capture is best effort; window listeners still follow the pointer.
          }
        }
        move.preventDefault();
        const next = clampOffset(
          { x: startOffset.x + dx, y: startOffset.y + dy },
          startOffset,
          measured.pet,
          measured.bounds
        );
        setOffset(next);
        setPlacement(
          placementFor(
            new DOMRect(
              measured.pet.left + next.x - startOffset.x,
              measured.pet.top + next.y - startOffset.y,
              measured.pet.width,
              measured.pet.height
            ),
            measured.bounds
          )
        );
      };
      const finish = (end: PointerEvent) => {
        if (end.pointerId !== pointerId) return;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        if (!moved) return;
        suppressClickRef.current = true;
        setDragging(false);
        storeOffset(offsetRef.current);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
    },
    [enabled, measure]
  );

  /** Call at the top of the click handler; true means the click ended a drag. */
  const consumeDragClick = useCallback(() => {
    const suppressed = suppressClickRef.current;
    suppressClickRef.current = false;
    return suppressed;
  }, []);

  const reset = useCallback(() => {
    setOffset(ORIGIN);
    storeOffset(ORIGIN);
    setPlacement(DEFAULT_PLACEMENT);
  }, []);

  // A drag that ends with no click event (e.g. released off the button) must not eat the next one.
  useEffect(() => {
    if (dragging) return;
    const timer = window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);
    return () => window.clearTimeout(timer);
  }, [dragging]);

  return { offset, placement, dragging, onPointerDown, consumeDragClick, reset };
}
