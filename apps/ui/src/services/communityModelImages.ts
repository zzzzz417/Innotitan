import type { CommunityImageView, CommunityModel, CommunityPreviewImage } from '../types/community';

const views: CommunityImageView[] = ['isometric', 'front', 'right', 'top'];
type ImageTheme = 'light' | 'dark';

function orderedImages(model: CommunityModel, theme: ImageTheme): CommunityPreviewImage[] {
  const images = model.previewImages ?? [];
  return [...images].sort((left, right) => {
    const rank = (image: CommunityPreviewImage) => ((image.theme ?? 'light') === theme ? 0 : 1);
    return (
      rank(left) - rank(right) ||
      views.indexOf(left.view) - views.indexOf(right.view) ||
      Number(!left.theme) - Number(!right.theme)
    );
  });
}

function editorialCover(model: CommunityModel): string | null {
  if (model.coverUrl !== undefined) return model.coverUrl || null;
  // Older APIs expose only thumbnailUrl. A URL distinct from saved views is a custom cover.
  return model.thumbnailUrl &&
    !model.previewImages?.some((image) => image.url === model.thumbnailUrl)
    ? model.thumbnailUrl
    : null;
}

/** Saved images only: switching themes or failing an image must never start a render. */
export function communityThumbnailSources(model: CommunityModel, theme: ImageTheme): string[] {
  const images = orderedImages(model, theme);
  return [
    ...new Set(
      [editorialCover(model), ...images.map((image) => image.url), model.thumbnailUrl].filter(
        (url): url is string => Boolean(url)
      )
    ),
  ];
}

export function communityGalleryImages(
  model: CommunityModel,
  theme: ImageTheme
): Partial<Record<CommunityImageView, string>> {
  const result: Partial<Record<CommunityImageView, string>> = {};
  for (const image of orderedImages(model, theme)) result[image.view] ??= image.url;
  const cover = editorialCover(model);
  if (cover) result.isometric = cover;
  else if (!Object.keys(result).length && model.thumbnailUrl) result.isometric = model.thumbnailUrl;
  return result;
}
