import { useEffect, useState } from 'react';
import { TbBox, TbLoader2 } from 'react-icons/tb';
import type { PreviewSceneStyle } from '@ui/services/previewSceneConfig';
import type { ProjectFileModelVersion } from './projectModelHistory.web';
import { getOrCreateProjectVersionThumbnail } from './projectVersionThumbnail.web';

interface VersionModelThumbnailProps {
  version: ProjectFileModelVersion;
  sceneStyle: PreviewSceneStyle;
  useModelColors: boolean;
}

type ThumbnailState =
  | { status: 'loading'; dataUrl: null }
  | { status: 'ready'; dataUrl: string }
  | { status: 'unavailable'; dataUrl: null };

export function VersionModelThumbnail({
  version,
  sceneStyle,
  useModelColors,
}: VersionModelThumbnailProps) {
  const [thumbnail, setThumbnail] = useState<ThumbnailState>({
    status: 'loading',
    dataUrl: null,
  });

  useEffect(() => {
    let active = true;
    setThumbnail({ status: 'loading', dataUrl: null });
    void getOrCreateProjectVersionThumbnail(version, sceneStyle, useModelColors).then(
      (dataUrl) => {
        if (active) setThumbnail({ status: 'ready', dataUrl });
      },
      () => {
        if (active) setThumbnail({ status: 'unavailable', dataUrl: null });
      }
    );
    return () => {
      active = false;
    };
  }, [sceneStyle, useModelColors, version]);

  return (
    <div
      className="flex h-[88px] w-[88px] shrink-0 items-center justify-center overflow-hidden rounded-md border"
      style={{
        borderColor: 'var(--border-subtle)',
        background: 'var(--bg-primary)',
      }}
    >
      {thumbnail.status === 'ready' ? (
        <img
          className="h-full w-full object-contain"
          src={thumbnail.dataUrl}
          alt={`模型版本 v${version.modelVersion} 缩略图`}
          draggable={false}
        />
      ) : null}
      {thumbnail.status === 'loading' ? (
        <div
          className="flex h-full w-full flex-col items-center justify-center gap-1.5 text-[9px] text-[var(--text-tertiary)] motion-safe:animate-pulse"
          role="status"
        >
          <TbLoader2 className="motion-safe:animate-spin" size={16} aria-hidden="true" />
          <span>本地生成预览</span>
        </div>
      ) : null}
      {thumbnail.status === 'unavailable' ? (
        <div
          className="flex flex-col items-center justify-center gap-1.5 text-[9px] text-[var(--text-tertiary)]"
          role="img"
          aria-label={`模型版本 v${version.modelVersion} 暂时无法预览`}
        >
          <TbBox size={18} aria-hidden="true" />
          <span>此版本暂时无法预览</span>
        </div>
      ) : null}
    </div>
  );
}
