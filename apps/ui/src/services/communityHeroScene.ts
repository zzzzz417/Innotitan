import { mountHeroObject, type HeroSceneHandle } from '../components/communityBrand/heroScene';
import { buildPreview3dObject, loadOffPreviewModelFromUrl } from './preview3dModel';
import { FALLBACK_PREVIEW_SCENE_STYLE } from './previewSceneConfig';
import { loadCommunityPreview } from './communityPreview';
import type { CommunityModel } from '../types/community';

export async function mountCommunityHeroScene(
  canvas: HTMLCanvasElement,
  model: CommunityModel,
  signal: AbortSignal
): Promise<HeroSceneHandle> {
  const preview = await loadCommunityPreview(model, signal);
  signal.throwIfAborted();
  if (preview.kind !== 'mesh') throw new Error('此精选模型没有三维预览');
  const url = URL.createObjectURL(new Blob([preview.content], { type: 'text/plain' }));
  const parsed = await loadOffPreviewModelFromUrl({
    url,
    fallbackColor: FALLBACK_PREVIEW_SCENE_STYLE.modelColor,
    version: `community-hero:${model.id}:${model.revision ?? 1}`,
    signal,
  }).finally(() => URL.revokeObjectURL(url));
  let built: ReturnType<typeof buildPreview3dObject> | undefined;
  try {
    signal.throwIfAborted();
    if (!parsed.groups.length || !Number.isFinite(parsed.frame.maxDim) || parsed.frame.maxDim <= 0)
      throw new Error('精选模型没有可显示的几何体');
    built = buildPreview3dObject({ parsed, sceneStyle: FALLBACK_PREVIEW_SCENE_STYLE });
    // Keep very large CAD units within the lighting and camera scale of the brand scene.
    built.root.scale.setScalar(3 / parsed.frame.maxDim);
    return mountHeroObject(canvas, built.root, () => {
      built!.dispose();
      parsed.dispose();
    });
  } catch (error) {
    built?.dispose();
    parsed.dispose();
    throw error;
  }
}
