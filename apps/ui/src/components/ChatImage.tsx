import { useState } from 'react';
import { TbChevronLeft, TbChevronRight, TbPhoto, TbX, TbZoomIn, TbZoomOut } from 'react-icons/tb';
import Lightbox from 'yet-another-react-lightbox';
import Zoom from 'yet-another-react-lightbox/plugins/zoom';
import 'yet-another-react-lightbox/styles.css';
import './ChatImage.css';
import { t } from '../i18n';
import { useMobileWebBackLayer } from '../hooks/useMobileWebBackNavigation';

export interface ChatImageItem {
  /** Small preview URL used for the thumbnail (256px) */
  src: string;
  /** Full-resolution data URL used for the lightbox (up to 1600px). Falls back to src. */
  fullSrc?: string;
  /** Pixel dimensions of the full-resolution image, used as hints for YARL */
  width?: number;
  height?: number;
  filename?: string;
}

// Thumbnail dimensions — sized to match the composer attachment thumbnails
const THUMB_W = 96;
const THUMB_H = 72;

interface ChatImageProps {
  src: string;
  fullSrc?: string;
  width?: number;
  height?: number;
  alt: string;
  filename?: string;
  /** When part of a grid, pass all slides + this image's index for carousel */
  slides?: ChatImageItem[];
  slideIndex?: number;
  presentation?: 'thumbnail' | 'preview';
}

export function ChatImage({
  src,
  fullSrc,
  width,
  height,
  alt,
  filename,
  slides,
  slideIndex = 0,
  presentation = 'thumbnail',
}: ChatImageProps) {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [activeSlideIndex, setActiveSlideIndex] = useState(slideIndex);
  useMobileWebBackLayer(lightboxOpen, () => setLightboxOpen(false));

  // Use full-res src for lightbox if available; pass real dimensions so YARL
  // fills the viewport correctly rather than rendering at thumbnail size.
  const lightboxItems = slides ?? [{ src, fullSrc, width, height, filename }];
  const lightboxSlides = lightboxItems.map((img) => ({
    src: img.fullSrc ?? img.src,
    alt: img.filename ?? alt,
    width: img.width ?? 1600,
    height: img.height ?? 1600,
  }));
  const activeImage = lightboxItems[activeSlideIndex] ?? lightboxItems[0];
  const activeFilename = activeImage?.filename ?? filename ?? t('chatImage.previewTitle');
  const activeWidth = activeImage?.width ?? width;
  const activeHeight = activeImage?.height ?? height;
  const hasDimensions = Boolean(activeWidth && activeHeight);
  const hasMultipleSlides = lightboxItems.length > 1;
  const isPreview = presentation === 'preview';
  const previewAspectRatio =
    isPreview && width && height ? `${width} / ${height}` : isPreview ? '4 / 3' : undefined;

  if (error) {
    return (
      <div
        style={{
          width: THUMB_W,
          height: THUMB_H,
          flexShrink: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 4,
          borderRadius: 6,
          backgroundColor: 'var(--bg-tertiary)',
          color: 'var(--text-tertiary)',
          border: '1px solid var(--border-secondary)',
          fontSize: 10,
        }}
      >
        <TbPhoto size={16} />
        <span>{t('chatImage.unavailable')}</span>
      </div>
    );
  }

  return (
    <>
      {/* Thumbnail */}
      <div
        style={{
          width: isPreview ? '100%' : THUMB_W,
          height: isPreview ? 'auto' : THUMB_H,
          aspectRatio: previewAspectRatio,
          flexShrink: 0,
          position: 'relative',
          borderRadius: isPreview ? 'var(--radius-lg)' : 6,
          overflow: 'hidden',
          cursor: 'zoom-in',
          border: '1px solid rgba(255, 255, 255, 0.18)',
          backgroundColor: 'var(--bg-tertiary)',
        }}
        onClick={() => {
          setActiveSlideIndex(slideIndex);
          setLightboxOpen(true);
        }}
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
      >
        <img
          src={src}
          alt={alt}
          style={{
            width: '100%',
            height: '100%',
            objectFit: isPreview ? 'contain' : 'cover',
            display: 'block',
            opacity: loaded ? 1 : 0,
            transition: 'opacity 150ms ease',
          }}
          onLoad={() => setLoaded(true)}
          onError={() => setError(true)}
        />
        {/* Hover overlay */}
        <div
          className="chat-image__hover-overlay"
          data-visible={isHovered && loaded}
          style={{
            position: 'absolute',
            inset: 0,
            backgroundColor: 'rgba(0, 0, 0, 0.28)',
            opacity: isHovered && loaded ? 1 : 0,
            transition: 'opacity 120ms ease',
            pointerEvents: 'none',
          }}
        >
          <span className="chat-image__zoom-affordance" aria-hidden>
            <TbZoomIn size={18} />
          </span>
        </div>
      </div>

      {/* Always mounted — YARL controls visibility via `open` */}
      <Lightbox
        className={`chat-image-lightbox${hasMultipleSlides ? '' : ' chat-image-lightbox--single'}`}
        open={lightboxOpen}
        close={() => setLightboxOpen(false)}
        slides={lightboxSlides}
        index={slideIndex}
        plugins={[Zoom]}
        animation={{
          swipe: 180,
          fade: 180,
          navigation: 220,
          easing: {
            fade: 'cubic-bezier(0.22, 1, 0.36, 1)',
            swipe: 'cubic-bezier(0.22, 1, 0.36, 1)',
            navigation: 'cubic-bezier(0.22, 1, 0.36, 1)',
          },
        }}
        carousel={{ finite: true, padding: 0, spacing: 32 }}
        controller={{ closeOnBackdropClick: true }}
        zoom={{ maxZoomPixelRatio: 4, scrollToZoom: true }}
        labels={{
          Previous: t('chatImage.previous'),
          Next: t('chatImage.next'),
          Close: t('chatImage.closePreview'),
          Lightbox: t('chatImage.previewTitle'),
          'Photo gallery': t('chatImage.previewTitle'),
          'Zoom in': t('chatImage.zoomIn'),
          'Zoom out': t('chatImage.zoomOut'),
        }}
        on={{ view: ({ index }) => setActiveSlideIndex(index) }}
        render={{
          iconPrev: () => <TbChevronLeft size={21} aria-hidden />,
          iconNext: () => <TbChevronRight size={21} aria-hidden />,
          iconClose: () => <TbX size={21} aria-hidden />,
          iconZoomIn: () => <TbZoomIn size={20} aria-hidden />,
          iconZoomOut: () => <TbZoomOut size={20} aria-hidden />,
          controls: () => (
            <div className="chat-image-lightbox__identity" aria-live="polite">
              <span className="chat-image-lightbox__identity-icon" aria-hidden>
                <TbPhoto size={16} />
              </span>
              <span className="chat-image-lightbox__identity-copy">
                <span className="chat-image-lightbox__eyebrow">{t('chatImage.previewTitle')}</span>
                <span className="chat-image-lightbox__filename">{activeFilename}</span>
              </span>
              {(hasDimensions || hasMultipleSlides) && (
                <span className="chat-image-lightbox__details">
                  {hasDimensions && (
                    <span>
                      {activeWidth} × {activeHeight}
                    </span>
                  )}
                  {hasMultipleSlides && (
                    <span className="chat-image-lightbox__count">
                      {t('chatImage.position', {
                        index: activeSlideIndex + 1,
                        total: lightboxItems.length,
                      })}
                    </span>
                  )}
                </span>
              )}
            </div>
          ),
        }}
      />
    </>
  );
}

interface ChatImageGridProps {
  images: ChatImageItem[];
  className?: string;
}

export function ChatImageGrid({ images, className = '' }: ChatImageGridProps) {
  const valid = images.filter((img) => Boolean(img.src));
  if (valid.length === 0) return null;

  return (
    <div className={className} style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
      {valid.map((image, index) => (
        <ChatImage
          key={`${image.src}-${index}`}
          src={image.src}
          fullSrc={image.fullSrc}
          width={image.width}
          height={image.height}
          alt={image.filename ?? t('chatImage.defaultAlt', { index: index + 1 })}
          filename={image.filename}
          slides={valid}
          slideIndex={index}
        />
      ))}
    </div>
  );
}
