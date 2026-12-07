import { useEffect, useRef, useState } from 'react';
import { TbPhotoOff, TbSparkles } from 'react-icons/tb';
import { useTheme } from '../contexts/ThemeContext';
import { isLightTheme } from '../themes';
import { communityThumbnailSources } from '../services/communityModelImages';
import type { CommunityModel } from '../types/community';
import { CommunityImage } from './CommunityImage';
import { getCommunityPublicationSceneStyle } from '../services/communityImageStyle';

export function CommunityModelThumbnail({
  model,
  large = false,
}: {
  model: CommunityModel;
  large?: boolean;
}) {
  const { theme } = useTheme();
  const sources = communityThumbnailSources(model, isLightTheme(theme) ? 'light' : 'dark');
  const sourceKey = JSON.stringify(sources);
  const [failedCovers, setFailedCovers] = useState<string[]>([]);
  const imageRef = useRef<HTMLImageElement>(null);
  useEffect(() => {
    setFailedCovers([]);
  }, [model.id, model.revision, sourceKey]);
  const image = sources.find((url) => !failedCovers.includes(url));
  return (
    <div
      className={`relative w-full shrink-0 overflow-hidden ${large ? 'aspect-[16/10]' : 'aspect-[4/3]'}`}
      style={{
        background:
          'linear-gradient(135deg, color-mix(in srgb, var(--accent-primary) 19%, var(--bg-tertiary)), var(--bg-primary))',
      }}
    >
      {image ? (
        <CommunityImage
          fallbackBackground={
            getCommunityPublicationSceneStyle(
              model.previewImages?.find((item) => item.url === image)?.theme ??
                (isLightTheme(theme) ? 'light' : 'dark')
            ).backgroundColor
          }
          key={image}
          ref={imageRef}
          src={image}
          alt={`${model.title} 模型预览`}
          loading="lazy"
          className="h-full w-full"
          onError={(event) => {
            // A replaced cover may finish failing after a newer image is mounted.
            if (event.currentTarget !== imageRef.current) return;
            setFailedCovers((current) => [...current, image]);
          }}
        />
      ) : (
        <div
          className="flex h-full w-full flex-col items-center justify-center gap-2"
          style={{ color: 'var(--text-tertiary)' }}
        >
          <TbPhotoOff size={28} aria-hidden />
          <span className="text-xs">{failedCovers.length ? '封面暂不可用' : '暂无封面'}</span>
        </div>
      )}
      {model.featured ? (
        <span
          className="absolute left-3 top-3 inline-flex items-center gap-1 rounded-full px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.09em]"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--accent-primary) 88%, var(--bg-primary))',
            color: 'var(--bg-primary)',
          }}
        >
          <TbSparkles size={11} /> 精选
        </span>
      ) : null}
    </div>
  );
}
