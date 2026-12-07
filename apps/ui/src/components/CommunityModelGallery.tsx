import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  TbBox,
  TbLayersIntersect,
  TbCheck,
  TbLoader2,
  TbPhoto,
  TbRefresh,
  TbMaximize,
  TbShare,
  TbArrowUpRight,
} from 'react-icons/tb';
import { Button, Text } from './ui';
import { BrandLogo } from './BrandLogo';
import { CommunityImage } from './CommunityImage';
import { CommunityDialog } from './CommunityDialog';
import { CommunityViewerMenu } from './CommunityViewerMenu';
import { CommunityShareDialog } from './CommunityShareDialog';
import { CommunityModelActions } from './CommunityModelActions';
import { InlineErrorBoundary } from './ErrorBoundary';
import { useTheme } from '../contexts/ThemeContext';
import {
  invalidateCommunityPreview,
  loadCommunityPreview,
  loadCommunityThumbnail,
  type CommunityPreview,
} from '../services/communityPreview';
import type { PreviewSceneStyle } from '../services/previewSceneConfig';
import { getCommunityPublicationSceneStyle } from '../services/communityImageStyle';
import { communityGalleryImages } from '../services/communityModelImages';
import { isLightTheme } from '../themes';
import type { CommunityModel } from '../types/community';
import './CommunityModelGallery.css';

const GeometryPreview = lazy(() => import('./CommunityGeometryPreview'));
const SvgPreview = lazy(() => import('./CommunitySvgPreview'));
const VIEWS = [
  ['isometric', '等轴'],
  ['front', '正面'],
  ['right', '右面'],
  ['top', '顶面'],
] as const;
type GalleryView = (typeof VIEWS)[number][0];
type GallerySelection = 'interactive' | GalleryView;
type GalleryImages = Partial<Record<GalleryView, string>>;
type GalleryErrors = Partial<Record<GalleryView, boolean>>;

function ViewThumbnail({
  model,
  sceneStyle,
  view,
  label,
  selected,
  image,
  savedImage,
  failed,
  onSelect,
  onReady,
  onFailure,
}: {
  model: CommunityModel;
  sceneStyle: PreviewSceneStyle;
  view: GalleryView;
  label: string;
  selected: boolean;
  image?: string;
  savedImage?: string;
  failed?: boolean;
  onSelect: () => void;
  onReady: (view: GalleryView, image: string) => void;
  onFailure: (view: GalleryView) => void;
}) {
  const host = useRef<HTMLButtonElement>(null);
  const imageElement = useRef<HTMLImageElement>(null);
  const [visible, setVisible] = useState(false);
  const shouldLoad = visible || selected;
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined' || !host.current) {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '80px' }
    );
    observer.observe(host.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (savedImage) return;
    if (!shouldLoad) return;
    const controller = new AbortController();
    void loadCommunityThumbnail(model, sceneStyle, controller.signal, view)
      .then((url) => {
        if (!controller.signal.aborted) onReady(view, url);
      })
      .catch(() => {
        if (!controller.signal.aborted) onFailure(view);
      });
    return () => controller.abort();
  }, [model, onFailure, onReady, savedImage, sceneStyle, shouldLoad, view]);
  return (
    <Button
      ref={host}
      type="button"
      variant="ghost"
      className={`community-gallery__tile${selected ? ' is-selected' : ''}`}
      aria-label={`查看${label}视图`}
      aria-pressed={selected}
      onClick={onSelect}
    >
      <span className="community-gallery__thumbnail">
        {image && !failed ? (
          <CommunityImage
            fallbackBackground={sceneStyle.backgroundColor}
            key={image}
            ref={imageElement}
            src={image}
            alt={`${model.title} ${label}视图缩略图`}
            onError={(event) => {
              if (event.currentTarget === imageElement.current) onFailure(view);
            }}
          />
        ) : (
          <span className="community-gallery__placeholder" aria-hidden>
            {failed ? (
              <TbPhoto size={21} />
            ) : (
              <TbLoader2 size={18} className="community-gallery__spinner" />
            )}
          </span>
        )}
      </span>
      <span className="community-gallery__tile-label">
        {label}
        {failed ? ' · 加载失败' : ''}
      </span>
    </Button>
  );
}

interface GalleryProps {
  model: CommunityModel;
  onOpenInStudio?: () => void;
  onShare?: () => void;
  isOpening?: boolean;
  openError?: string;
}

function Gallery({ model, onOpenInStudio, isOpening, openError }: GalleryProps) {
  const [showcase, setShowcase] = useState(
    () => new URLSearchParams(window.location.search).get('view') === 'showcase'
  );
  const [shareOpen, setShareOpen] = useState(false);
  const expandButton = useRef<HTMLButtonElement>(null);
  const stillImage = useRef<HTMLImageElement>(null);
  const wasShowcase = useRef(showcase);
  useEffect(() => {
    const restoreFocus = wasShowcase.current && !showcase;
    wasShowcase.current = showcase;
    const frame = restoreFocus ? requestAnimationFrame(() => expandButton.current?.focus()) : 0;
    return () => cancelAnimationFrame(frame);
  }, [showcase]);
  const gesture = useRef<{ x: number; y: number; dragged: boolean } | null>(null);
  useEffect(() => {
    const sync = () => {
      setShowcase(new URLSearchParams(window.location.search).get('view') === 'showcase');
      setShareOpen(false);
    };
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  const enterShowcase = () => {
    selectInteractive();
    setShareOpen(false);
    const url = new URL(window.location.href);
    url.searchParams.set('view', 'showcase');
    window.history.pushState(
      { ...window.history.state, communityShowcase: window.location.pathname },
      '',
      url
    );
    setShowcase(true);
  };
  const leaveShowcase = () => {
    if (window.history.state?.communityShowcase === window.location.pathname) window.history.back();
    else {
      const url = new URL(window.location.href);
      url.searchParams.delete('view');
      window.history.replaceState(window.history.state, '', url);
    }
    setShowcase(false);
  };
  const { theme } = useTheme();
  const imageTheme = isLightTheme(theme) ? 'light' : 'dark';
  const sceneStyle = getCommunityPublicationSceneStyle(imageTheme);
  const savedImages = useMemo<GalleryImages>(
    () => communityGalleryImages(model, imageTheme),
    [model.previewImages, model.thumbnailUrl, model.coverUrl, imageTheme]
  );
  const initialView = VIEWS.find(([view]) => savedImages[view])?.[0];
  const hasSavedImages = Boolean(initialView);
  const [displayMode, setDisplayMode] = useState(model.displayMode?.value);
  const modeOverride = displayMode === model.displayMode?.value ? undefined : displayMode;
  const [preview, setPreview] = useState<CommunityPreview | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [selection, setSelection] = useState<GallerySelection>(
    () => (showcase ? undefined : initialView) ?? 'interactive'
  );
  const [previewRequested, setPreviewRequested] = useState(!hasSavedImages || showcase);
  const shouldLoadPreview = previewRequested || showcase;
  const selectInteractive = useCallback(() => {
    setPreviewRequested(true);
    setSelection('interactive');
  }, []);
  const [images, setImages] = useState<GalleryImages>(savedImages);
  const [failures, setFailures] = useState<GalleryErrors>({});
  const ready = useCallback((view: GalleryView, image: string) => {
    setImages((current) => ({ ...current, [view]: image }));
    setFailures((current) => ({ ...current, [view]: false }));
  }, []);
  const failure = useCallback((view: GalleryView) => {
    setFailures((current) => ({ ...current, [view]: true }));
  }, []);
  const retryPreview = useCallback(() => {
    invalidateCommunityPreview(model);
    setImages(savedImages);
    setFailures({});
    selectInteractive();
    setRetry((current) => current + 1);
  }, [model, savedImages, selectInteractive]);
  useEffect(() => {
    setImages(savedImages);
    setFailures({});
  }, [sceneStyle, savedImages]);
  useEffect(() => {
    if (!shouldLoadPreview) return;
    const controller = new AbortController();
    setPreview(null);
    setError('');
    void (
      modeOverride === undefined
        ? loadCommunityPreview(model, controller.signal)
        : loadCommunityPreview(model, controller.signal, modeOverride)
    )
      .then((result) => {
        if (!controller.signal.aborted) setPreview(result);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('模型预览生成失败，请重试。');
      });
    return () => controller.abort();
  }, [model, retry, shouldLoadPreview, modeOverride]);
  const mesh = preview?.kind === 'mesh';
  const interactive = selection === 'interactive' || showcase || preview?.kind === 'svg';
  const selectedLabel = interactive
    ? preview?.kind === 'svg'
      ? '二维预览'
      : '交互 3D 预览'
    : `${VIEWS.find(([view]) => view === selection)?.[1]}视图`;
  const svgImage =
    preview?.kind === 'svg'
      ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(preview.content)}`
      : undefined;
  const stage = (
    <div
      className="community-gallery__stage"
      onPointerDownCapture={(event) => {
        if (
          showcase ||
          event.button !== 0 ||
          (event.target as Element).closest(
            'button,a,input,textarea,select,summary,details,[role="button"],[role="slider"],.community-viewer__toolbar,.community-viewer__hint'
          )
        )
          return;
        gesture.current = { x: event.clientX, y: event.clientY, dragged: false };
      }}
      onPointerMoveCapture={(event) => {
        const start = gesture.current;
        if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6)
          start.dragged = true;
      }}
      onPointerCancelCapture={() => {
        gesture.current = null;
      }}
      onPointerUpCapture={(event) => {
        const start = gesture.current;
        gesture.current = null;
        if (
          !start ||
          start.dragged ||
          Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6 ||
          (interactive ? !preview || Boolean(error) : !images[selection] || failures[selection])
        )
          return;
        enterShowcase();
      }}
    >
      <div className="community-gallery__toolbar">
        {!showcase &&
        (interactive ? preview && !error : images[selection] && !failures[selection]) ? (
          <Button
            variant="ghost"
            type="button"
            className="community-gallery__expand"
            ref={expandButton}
            onClick={enterShowcase}
          >
            <TbMaximize size={16} />
            {interactive ? (mesh ? '实时 3D 预览' : '二维预览') : '交互 3D 预览'}
            <span>全屏查看</span>
          </Button>
        ) : null}
        {interactive && model.displayMode ? (
          <div className="community-gallery__mode">
            <CommunityViewerMenu label="模式" icon={<TbLayersIntersect size={16} aria-hidden />}>
              {model.displayMode.options.map((option) => (
                <Button
                  key={option.id}
                  size="sm"
                  variant="ghost"
                  aria-pressed={displayMode === option.id}
                  onClick={() => setDisplayMode(option.id)}
                >
                  <TbCheck
                    size={14}
                    aria-hidden
                    style={{ visibility: displayMode === option.id ? 'visible' : 'hidden' }}
                  />
                  {option.label}
                </Button>
              ))}
            </CommunityViewerMenu>
          </div>
        ) : !interactive && !showcase ? (
          <Button size="sm" variant="secondary" onClick={selectInteractive}>
            <TbBox size={15} />
            交互查看
          </Button>
        ) : null}
      </div>
      {interactive && error ? (
        <div className="community-gallery__state">
          <p role="alert">{error}</p>
          <Button size="sm" onClick={retryPreview}>
            <TbRefresh size={14} />
            重试预览
          </Button>
        </div>
      ) : interactive && !preview ? (
        <div className="community-gallery__state" role="status">
          <TbLoader2 size={22} className="community-gallery__spinner" />
          <span>正在准备模型预览…</span>
        </div>
      ) : null}
      {preview && !error ? (
        <div
          className={`community-gallery__interactive${interactive ? '' : ' is-hidden'}`}
          aria-hidden={!interactive}
        >
          <InlineErrorBoundary
            key={retry}
            fallbackMessage="模型预览暂时不可用，可以重试或复制到工作台。"
          >
            <Suspense
              fallback={
                <div className="community-gallery__state" role="status">
                  正在加载查看器…
                </div>
              }
            >
              {preview.kind === 'svg' ? (
                <SvgPreview
                  content={preview.content}
                  title={model.title}
                  onRetry={retryPreview}
                  onFullscreen={showcase ? leaveShowcase : enterShowcase}
                  fullscreenActive={showcase}
                />
              ) : (
                <GeometryPreview
                  content={preview.content}
                  onRetry={retryPreview}
                  active={interactive}
                  onFullscreen={showcase ? leaveShowcase : enterShowcase}
                  fullscreenActive={showcase}
                />
              )}
            </Suspense>
          </InlineErrorBoundary>
        </div>
      ) : null}
      {!interactive ? (
        <div className="community-gallery__still">
          {failures[selection] ? (
            <div className="community-gallery__state">
              <p role="alert">这个视角暂时无法显示。</p>
              <Button size="sm" onClick={savedImages[selection] ? selectInteractive : retryPreview}>
                <TbRefresh size={14} />
                {savedImages[selection] ? '交互查看' : '重新生成预览'}
              </Button>
            </div>
          ) : images[selection] ? (
            <CommunityImage
              fallbackBackground={
                getCommunityPublicationSceneStyle(
                  model.previewImages?.find((image) => image.url === images[selection])?.theme ??
                    imageTheme
                ).backgroundColor
              }
              key={images[selection]}
              ref={stillImage}
              src={images[selection]}
              alt={`${model.title} ${selectedLabel}，由模型生成`}
              onError={(event) => {
                if (event.currentTarget === stillImage.current) failure(selection);
              }}
            />
          ) : (
            <div className="community-gallery__state" role="status">
              <TbLoader2 size={22} className="community-gallery__spinner" />
              正在生成{selectedLabel}…
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
  return (
    <section className="community-gallery" aria-label={`${model.title} 模型画廊`}>
      {showcase ? (
        <div className="community-gallery__stage community-gallery__state">正在沉浸查看</div>
      ) : (
        stage
      )}
      <CommunityDialog
        open={showcase}
        onClose={leaveShowcase}
        title="沉浸查看"
        className="community-showcase"
      >
        <div className="community-showcase-brand">
          <BrandLogo compact />
          <span>模型社区</span>
        </div>
        <div className="community-showcase-layout">
          <div className="community-showcase-stage">{showcase ? stage : null}</div>
          <aside className="community-showcase-info">
            <div>
              <Text variant="page-heading">{model.title}</Text>
              <Text variant="body">
                {model.author?.name || model.authorName || 'InnoStudio 创作者'}
              </Text>
            </div>
            {model.description && (
              <Text variant="body" className="community-showcase-description">
                {model.description}
              </Text>
            )}
            <dl>
              <div>
                <dt>发布版本</dt>
                <dd>v{model.revision ?? model.version ?? 1}</dd>
              </div>
              {model.createdAt && (
                <div>
                  <dt>发布时间</dt>
                  <dd>{new Date(model.createdAt).toLocaleDateString('zh-CN')}</dd>
                </div>
              )}
            </dl>
            {model.tags?.length ? (
              <div className="community-showcase-tags">
                {model.tags.map((tag) => (
                  <span key={tag}># {tag}</span>
                ))}
              </div>
            ) : null}
            <div className="community-showcase-actions">
              {onOpenInStudio && (
                <Button variant="primary" disabled={isOpening} onClick={onOpenInStudio}>
                  {isOpening ? '正在打开…' : '在你的 InnoStudio 中打开'}
                  <TbArrowUpRight size={18} />
                </Button>
              )}
              {openError && (
                <Text variant="body" role="alert" className="community-inline-error">
                  {openError}
                </Text>
              )}
              <CommunityModelActions model={model} />
              <Button variant="secondary" onClick={() => setShareOpen(true)}>
                <TbShare size={17} />
                分享这个视图
              </Button>
            </div>
          </aside>
        </div>
      </CommunityDialog>
      <CommunityShareDialog
        model={model}
        open={showcase && shareOpen}
        onClose={() => setShareOpen(false)}
        immersive
      />
      {preview || hasSavedImages ? (
        <>
          <div className="community-gallery__strip" role="group" aria-label="模型预览视图">
            <Button
              type="button"
              variant="ghost"
              className={`community-gallery__tile${interactive ? ' is-selected' : ''}`}
              aria-label={preview?.kind === 'svg' ? '查看二维预览' : '查看交互 3D 预览'}
              aria-pressed={interactive}
              onClick={selectInteractive}
            >
              <span className="community-gallery__thumbnail">
                {(preview?.kind === 'svg' ? svgImage : images.isometric) ? (
                  <CommunityImage
                    fallbackBackground={sceneStyle.backgroundColor}
                    src={preview?.kind === 'svg' ? svgImage : images.isometric}
                    alt={
                      preview?.kind === 'svg'
                        ? `${model.title} 二维预览缩略图`
                        : `${model.title} 交互模型预览缩略图`
                    }
                  />
                ) : null}
                <span className="community-gallery__interactive-badge">
                  <TbBox size={20} />
                  {preview?.kind === 'svg' ? '2D' : '3D'}
                </span>
              </span>
              <span className="community-gallery__tile-label">
                {preview?.kind === 'svg' ? '二维预览' : '交互预览'}
              </span>
            </Button>
            {preview?.kind !== 'svg'
              ? VIEWS.filter(([view]) => !hasSavedImages || savedImages[view]).map(
                  ([view, label]) => (
                    <ViewThumbnail
                      key={`${retry}:${view}`}
                      model={model}
                      sceneStyle={sceneStyle}
                      view={view}
                      label={label}
                      selected={selection === view}
                      image={images[view]}
                      savedImage={savedImages[view]}
                      failed={failures[view]}
                      onSelect={() => setSelection(view)}
                      onReady={ready}
                      onFailure={failure}
                    />
                  )
                )
              : null}
          </div>
          <div className="community-gallery__caption">
            <span role="status">{selectedLabel}</span>
            {hasSavedImages ? (
              <span>发布时保存的图片</span>
            ) : mesh ? (
              <span>视图由已发布模型生成</span>
            ) : null}
          </div>
        </>
      ) : null}
    </section>
  );
}

/** Preserve viewer controls across still-image selections; a new revision starts a new gallery. */
export function CommunityModelGallery(props: GalleryProps) {
  const { model } = props;
  return (
    <Gallery
      key={`${model.id}:${model.revision ?? model.version ?? model.updatedAt ?? ''}`}
      {...props}
    />
  );
}
