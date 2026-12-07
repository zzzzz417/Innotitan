import type { CommunityImageView } from '../types/community';
import type { CommunityPublicationImage } from './communityPublicationImages';
import { getCommunityPublicationSceneStyle, styleCommunitySvg } from './communityImageStyle';

export async function captureCommunityGeometryImages(
  source: Blob,
  kind: 'svg' | 'off',
  signal: AbortSignal
): Promise<CommunityPublicationImage[]> {
  const checkCancelled = (signal: AbortSignal) => {
    if (signal.aborted) throw new DOMException('截图已取消', 'AbortError');
  };
  const url = URL.createObjectURL(source);
  try {
    if (kind === 'svg') {
      const { captureSvgPreviewImage } = await import('../utils/captureSvgPreviewImage');
      checkCancelled(signal);
      const markup = await source.text();
      const images: CommunityPublicationImage[] = [];
      for (const theme of ['light', 'dark'] as const) {
        const dataUrl = await captureSvgPreviewImage({
          svgMarkup: styleCommunitySvg(markup, theme),
          targetWidth: 768,
          targetHeight: 576,
          backgroundColor: getCommunityPublicationSceneStyle(theme).backgroundColor,
        });
        checkCancelled(signal);
        if (!dataUrl) throw new Error('模型截图失败，请重试。');
        images.push({ view: 'front', theme, dataUrl });
      }
      return images;
    }
    const { captureOffscreenViews } = await import('./offscreenRenderer');
    checkCancelled(signal);
    const images: CommunityPublicationImage[] = [];
    for (const theme of ['light', 'dark'] as const) {
      const captured = await captureOffscreenViews(url, ['isometric', 'front', 'right', 'top'], {
        sceneStyle: getCommunityPublicationSceneStyle(theme),
        useModelColors: true,
        width: 768,
        height: 576,
      });
      checkCancelled(signal);
      images.push(
        ...captured.map((image) => ({ ...image, view: image.view as CommunityImageView, theme }))
      );
    }
    return images;
  } finally {
    URL.revokeObjectURL(url);
  }
}
