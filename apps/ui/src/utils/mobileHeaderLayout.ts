export const MOBILE_HEADER_BRAND_GAP_PX = 8;

interface HorizontalBounds {
  left: number;
  right: number;
}

/** Decide against the full wordmark's bounds so switching modes cannot oscillate. */
export function shouldUseMobileBrandSymbol(
  fullBrandBounds: HorizontalBounds,
  projectContextBounds: HorizontalBounds,
  minimumGap = MOBILE_HEADER_BRAND_GAP_PX
): boolean {
  return fullBrandBounds.right + minimumGap > projectContextBounds.left;
}
