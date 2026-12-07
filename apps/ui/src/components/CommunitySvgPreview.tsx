import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { TbArrowsMaximize, TbMaximize, TbMinimize, TbZoomIn, TbZoomOut } from 'react-icons/tb';
import { Button, IconButton } from './ui';
import {
  COMMUNITY_SVG_FIT,
  zoomCommunitySvg,
  type CommunitySvgTransform,
} from './communityViewerMath';
import { useCommunityFullscreen, useCommunityMedia } from './communityViewerHooks';
import { useTheme } from '../contexts/ThemeContext';
import { isLightTheme } from '../themes';
import {
  getCommunityPublicationSceneStyle,
  styleCommunitySvg,
} from '../services/communityImageStyle';
import './CommunityViewer.css';

/** SVG stays in an image sandbox; source markup is never injected into the page. */
export default function CommunitySvgPreview({
  content,
  title = '社区模型',
  onRetry,
  onFullscreen,
  fullscreenActive = false,
}: {
  content: string;
  title?: string;
  onRetry?: () => void;
  onFullscreen?: () => void;
  fullscreenActive?: boolean;
}) {
  const { theme } = useTheme();
  const imageTheme = isLightTheme(theme) ? 'light' : 'dark';
  const sceneStyle = getCommunityPublicationSceneStyle(imageTheme);
  const root = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const hintId = useId();
  const coarse = useCommunityMedia('(pointer: coarse)');
  const { fullscreen: nativeFullscreen, expanded, toggleFullscreen } = useCommunityFullscreen(root);
  const fullscreen = fullscreenActive || nativeFullscreen;
  const [touchActive, setTouchActive] = useState(false);
  const [error, setError] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [transform, setTransform] = useState<CommunitySvgTransform>(COMMUNITY_SVG_FIT);
  const transformRef = useRef(transform);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const image = useMemo(
    () =>
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent(styleCommunitySvg(content, imageTheme))}`,
    [content, imageTheme]
  );
  const update = useCallback((next: CommunitySvgTransform) => {
    transformRef.current = next;
    setTransform(next);
  }, []);
  const fit = useCallback(() => update({ ...COMMUNITY_SVG_FIT }), [update]);
  useEffect(() => {
    if (coarse) setTouchActive(fullscreen);
  }, [coarse, fullscreen]);
  useEffect(() => {
    setError(false);
    fit();
    pointers.current.clear();
    setDragging(false);
  }, [content, fit]);
  useEffect(() => {
    const element = surface.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      if (coarse && !touchActive) return;
      event.preventDefault();
      const box = element.getBoundingClientRect();
      update(
        zoomCommunitySvg(transformRef.current, Math.exp(-event.deltaY * 0.0015), {
          x: event.clientX - box.left - box.width / 2,
          y: event.clientY - box.top - box.height / 2,
        })
      );
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [coarse, error, touchActive, update]);
  const clearPointer = (pointerId: number) => {
    pointers.current.delete(pointerId);
    setDragging(pointers.current.size > 0);
  };
  return (
    <div
      ref={root}
      className={`community-viewer${expanded ? ' is-expanded' : ''}`}
      role="region"
      tabIndex={0}
      aria-label={`${title} 二维模型预览`}
      aria-describedby={hintId}
      data-testid="community-svg-preview"
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey || event.altKey)
          return;
        if (['+', '=', '-'].includes(event.key)) {
          event.preventDefault();
          update(zoomCommunitySvg(transformRef.current, event.key === '-' ? 0.8 : 1.25));
        } else if (event.key === '0' || event.key === 'Home') {
          event.preventDefault();
          fit();
        } else if (event.key.startsWith('Arrow')) {
          event.preventDefault();
          const current = transformRef.current;
          update({
            ...current,
            x: current.x + (event.key === 'ArrowLeft' ? -24 : event.key === 'ArrowRight' ? 24 : 0),
            y: current.y + (event.key === 'ArrowUp' ? -24 : event.key === 'ArrowDown' ? 24 : 0),
          });
        } else if (event.key === 'Escape') {
          setTouchActive(false);
          pointers.current.clear();
          setDragging(false);
        }
      }}
    >
      <div className="community-viewer__surface">
        {error ? (
          <div className="community-viewer__status">
            <p role="alert">二维预览无法显示，请重新加载。</p>
            {onRetry && (
              <Button size="sm" onClick={onRetry}>
                重试预览
              </Button>
            )}
          </div>
        ) : (
          <div
            ref={surface}
            className={`community-viewer__svg-stage${dragging ? ' is-dragging' : ''}${!coarse || touchActive ? ' is-interactive' : ''}`}
            style={{ backgroundColor: sceneStyle.backgroundColor }}
            onPointerDown={(event) => {
              if ((coarse && !touchActive) || (event.pointerType !== 'touch' && event.button !== 0))
                return;
              pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
              event.currentTarget.setPointerCapture?.(event.pointerId);
              setDragging(true);
            }}
            onPointerMove={(event) => {
              const before = pointers.current.get(event.pointerId);
              if (!before) return;
              const previousPoints = [...pointers.current.values()];
              pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
              const points = [...pointers.current.values()];
              if (points.length === 1) {
                const current = transformRef.current;
                update({
                  ...current,
                  x: current.x + event.clientX - before.x,
                  y: current.y + event.clientY - before.y,
                });
              } else if (points.length === 2) {
                const midpoint = (items: typeof points) => ({
                  x: (items[0].x + items[1].x) / 2,
                  y: (items[0].y + items[1].y) / 2,
                });
                const distance = (items: typeof points) =>
                  Math.hypot(items[0].x - items[1].x, items[0].y - items[1].y);
                const oldCenter = midpoint(previousPoints);
                const nextCenter = midpoint(points);
                const box = event.currentTarget.getBoundingClientRect();
                const next = zoomCommunitySvg(
                  transformRef.current,
                  distance(points) / Math.max(1, distance(previousPoints)),
                  {
                    x: oldCenter.x - box.left - box.width / 2,
                    y: oldCenter.y - box.top - box.height / 2,
                  }
                );
                update({
                  ...next,
                  x: next.x + nextCenter.x - oldCenter.x,
                  y: next.y + nextCenter.y - oldCenter.y,
                });
              }
            }}
            onPointerUp={(event) => clearPointer(event.pointerId)}
            onPointerCancel={(event) => clearPointer(event.pointerId)}
            onLostPointerCapture={(event) => clearPointer(event.pointerId)}
          >
            <img
              src={image}
              alt={`${title} 二维预览`}
              draggable={false}
              className="community-viewer__svg-image"
              onError={() => setError(true)}
              style={{
                transform: `translate(${transform.x}px, ${transform.y}px) scale(${transform.zoom})`,
              }}
            />
          </div>
        )}
        {coarse && !error && (
          <Button
            className="community-viewer__touch"
            size="sm"
            aria-pressed={touchActive}
            onClick={() => {
              setTouchActive((active) => !active);
              pointers.current.clear();
              setDragging(false);
            }}
          >
            {touchActive ? '退出触摸查看' : '触摸查看图形'}
          </Button>
        )}
      </div>
      <div className="community-viewer__toolbar" role="toolbar" aria-label="二维模型查看工具">
        <span className="community-viewer__label">2D</span>
        <IconButton variant="toolbar" title="适配图形 (0)" onClick={fit} disabled={error}>
          <TbArrowsMaximize size={16} />
        </IconButton>
        <IconButton
          variant="toolbar"
          title="缩小 (-)"
          onClick={() => update(zoomCommunitySvg(transformRef.current, 0.8))}
          disabled={error || transform.zoom <= 0.25}
        >
          <TbZoomOut size={16} />
        </IconButton>
        <span className="community-viewer__zoom" aria-live="polite">
          {Math.round(transform.zoom * 100)}%
        </span>
        <IconButton
          variant="toolbar"
          title="放大 (+)"
          onClick={() => update(zoomCommunitySvg(transformRef.current, 1.25))}
          disabled={error || transform.zoom >= 8}
        >
          <TbZoomIn size={16} />
        </IconButton>
        <span className="community-viewer__spacer" />
        <IconButton
          variant="toolbar"
          title={fullscreen ? '退出全屏' : '全屏查看'}
          aria-pressed={fullscreen}
          onClick={() => {
            if (onFullscreen) onFullscreen();
            else void toggleFullscreen();
          }}
        >
          {fullscreen ? <TbMinimize size={16} /> : <TbMaximize size={16} />}
        </IconButton>
      </div>
      <p id={hintId} className="community-viewer__hint">
        {coarse
          ? touchActive
            ? '单指平移 · 双指缩放 · 退出后可滑动页面'
            : '滑动浏览页面，点击「触摸查看图形」后可平移和缩放'
          : '拖动平移 · 滚轮缩放 · 聚焦后方向键平移，0 适配'}
      </p>
    </div>
  );
}
