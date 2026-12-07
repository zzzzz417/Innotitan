import { forwardRef, useId, useRef, useState, type ImgHTMLAttributes } from 'react';

/** Keep the complete model, extending the image's own background into any unused space. */
export const CommunityImage = forwardRef<
  HTMLImageElement,
  ImgHTMLAttributes<HTMLImageElement> & { fallbackBackground: string }
>(function CommunityImage({ src, fallbackBackground, style, onLoad, ...props }, ref) {
  const patternId = `community-image-${useId().replace(/:/g, '')}`;
  const currentSrc = useRef(src);
  currentSrc.current = src;
  const [loaded, setLoaded] = useState<{ src: string; width: number; height: number }>();
  const background = loaded && loaded.src === src ? loaded : undefined;
  return (
    <>
      {background && (
        <svg
          aria-hidden="true"
          focusable="false"
          width="100%"
          height="100%"
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            background: fallbackBackground,
          }}
        >
          <defs>
            {/* Tile the original corner pixel as paint, without reading cross-origin OSS pixels.
                A transparent PNG naturally leaves the themed surface visible underneath. */}
            <pattern id={patternId} width="1" height="1" patternUnits="userSpaceOnUse">
              <image href={src} width={background.width} height={background.height} />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill={`url(#${patternId})`} />
        </svg>
      )}
      <img
        {...props}
        src={src}
        ref={ref}
        style={{
          ...style,
          position: style?.position ?? 'relative',
          objectFit: 'contain',
          backgroundColor: background ? 'transparent' : fallbackBackground,
        }}
        onLoad={(event) => {
          onLoad?.(event);
          const image = event.currentTarget;
          if (
            src &&
            currentSrc.current === src &&
            image.naturalWidth > 0 &&
            image.naturalHeight > 0
          )
            setLoaded({ src, width: image.naturalWidth, height: image.naturalHeight });
        }}
      />
    </>
  );
});
