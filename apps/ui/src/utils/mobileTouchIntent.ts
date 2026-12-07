export const MOBILE_TOUCH_SCROLL_THRESHOLD_PX = 10;

/**
 * Keeps small finger jitter as a tap, but classifies a deliberate drag as scrolling.
 * Squared distance avoids a square root on every pointer-move event.
 */
export function hasMobileTouchMoved(
  startX: number,
  startY: number,
  currentX: number,
  currentY: number,
  threshold = MOBILE_TOUCH_SCROLL_THRESHOLD_PX
): boolean {
  const deltaX = currentX - startX;
  const deltaY = currentY - startY;
  return deltaX * deltaX + deltaY * deltaY >= threshold * threshold;
}

export function isMobileTouchMovementVertical(
  startX: number,
  startY: number,
  currentX: number,
  currentY: number
): boolean {
  return Math.abs(currentY - startY) > Math.abs(currentX - startX);
}
