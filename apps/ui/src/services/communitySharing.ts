import type { CommunityModel } from '../types/community';

/** Share the canonical public route, excluding private query values or transient UI state. */
export function communityModelShareUrl(
  model: Pick<CommunityModel, 'id' | 'slug'>,
  immersive = false,
  origin = window.location.origin
): string {
  const url = new URL(
    `/community/models/${encodeURIComponent(model.slug || String(model.id))}`,
    origin
  );
  if (immersive) url.searchParams.set('view', 'showcase');
  return url.href;
}
