import {
  DEFAULT_COMMUNITY_SITE_CONFIG,
  type CommunitySiteConfig,
} from '../services/communitySiteConfig';
import { useEffect, useRef, useState } from 'react';
import { useTheme } from '../contexts/ThemeContext';
import './CommunityBrandFooter.css';

export function CommunityBrandFooter({
  config = DEFAULT_COMMUNITY_SITE_CONFIG.footer,
}: { config?: CommunitySiteConfig['footer'] } = {}) {
  const brands = config.labels;
  const canvas = useRef<HTMLCanvasElement>(null);
  const host = useRef<HTMLElement>(null);
  const { theme } = useTheme();
  const colors = useRef({ ink: theme.colors.text.tertiary, accent: theme.colors.accent.primary });
  const redraw = useRef<() => void>(() => {});
  const [fallback, setFallback] = useState(false);
  useEffect(() => {
    colors.current = { ink: theme.colors.text.tertiary, accent: theme.colors.accent.primary };
    redraw.current();
  }, [theme]);
  useEffect(() => {
    const element = canvas.current;
    if (!element || !host.current) return;
    let mainContext: CanvasRenderingContext2D | null;
    let sampleContext: CanvasRenderingContext2D | null;
    try {
      mainContext = element.getContext('2d');
      sampleContext = document
        .createElement('canvas')
        .getContext('2d', { willReadFrequently: true });
    } catch {
      setFallback(true);
      return;
    }
    if (!mainContext || !sampleContext) {
      setFallback(true);
      return;
    }
    const ctx = mainContext,
      sample = sampleContext;
    let disposed = false,
      failed = false,
      visible = typeof IntersectionObserver === 'undefined',
      current = 0,
      previous = 0;
    let width = 1,
      height = 1,
      ratio = 1,
      frame = 0,
      timer = 0,
      start = 0,
      progress = 1;
    let points: { x: number; y: number }[] = [];
    let masks: Float32Array[] = [];
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const canAnimate = () => !disposed && !failed && visible && !document.hidden && !motion.matches;
    const draw = () => {
      if (disposed || failed) return;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, width, height);
      if (!masks[current]) return;
      points.forEach((point, i) => {
        const blend = Math.max(0, Math.min(1, (progress - (point.x / width) * 0.45) / 0.55));
        const ease = blend * blend * (3 - 2 * blend);
        const intensity = masks[previous][i] * (1 - ease) + masks[current][i] * ease;
        if (intensity < 0.07) return;
        ctx.globalAlpha = intensity;
        ctx.fillStyle =
          progress < 1 && Math.abs(progress - (point.x / width) * 0.45 - 0.25) < 0.045
            ? colors.current.accent
            : colors.current.ink;
        ctx.beginPath();
        ctx.arc(point.x, point.y, 1.02, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.globalAlpha = 1;
    };
    redraw.current = draw;
    const resize = () => {
      if (disposed || failed) return;
      const bounds = element.getBoundingClientRect();
      width = Math.max(1, bounds.width);
      height = Math.max(1, bounds.height);
      ratio = Math.min(devicePixelRatio || 1, 2);
      element.width = Math.round(width * ratio);
      element.height = Math.round(height * ratio);
      const pitch = Math.max(3.4, Math.sqrt((width * height) / 14000));
      const cols = Math.max(1, Math.floor(width / pitch)),
        rows = Math.max(1, Math.floor(height / pitch));
      points = Array.from({ length: cols * rows }, (_, i) => ({
        x: (width - (cols - 1) * pitch) / 2 + (i % cols) * pitch,
        y: (height - (rows - 1) * pitch) / 2 + Math.floor(i / cols) * pitch,
      }));
      try {
        masks = brands.map((word) => {
          sample.canvas.width = Math.ceil(width);
          sample.canvas.height = Math.ceil(height);
          let size = height * 0.84;
          const font = '"Arial Black", "Helvetica Neue", Arial, sans-serif';
          sample.font = `900 ${size}px ${font}`;
          size *= Math.min(1, (width * 0.94) / sample.measureText(word).width);
          sample.font = `900 ${size}px ${font}`;
          const metrics = sample.measureText(word);
          sample.textAlign = 'center';
          sample.fillStyle = '#fff';
          sample.fillText(
            word,
            width / 2,
            height / 2 +
              ((metrics.actualBoundingBoxAscent || size * 0.73) -
                (metrics.actualBoundingBoxDescent || 0)) /
                2
          );
          const pixels = sample.getImageData(0, 0, sample.canvas.width, sample.canvas.height).data;
          return Float32Array.from(points, (point) => {
            let alpha = 0;
            for (const dx of [-0.6, 0.6])
              for (const dy of [-0.6, 0.6]) {
                const x = Math.max(0, Math.min(sample.canvas.width - 1, Math.round(point.x + dx))),
                  y = Math.max(0, Math.min(sample.canvas.height - 1, Math.round(point.y + dy)));
                alpha += pixels[(y * sample.canvas.width + x) * 4 + 3];
              }
            return alpha / 1020;
          });
        });
        draw();
      } catch {
        failed = true;
        clearTimeout(timer);
        cancelAnimationFrame(frame);
        frame = 0;
        setFallback(true);
      }
    };
    const schedule = () => {
      clearTimeout(timer);
      if (canAnimate())
        timer = window.setTimeout(() => {
          previous = current;
          current = (current + 1) % brands.length;
          progress = 0;
          start = 0;
          element.setAttribute('aria-label', brands[current]);
          const tick = (time: number) => {
            if (disposed) return;
            if (!start) start = time;
            progress = Math.min(1, (time - start) / 360);
            draw();
            if (progress < 1) frame = requestAnimationFrame(tick);
            else {
              frame = 0;
              schedule();
            }
          };
          frame = requestAnimationFrame(tick);
        }, config.intervalMs);
    };
    const visibility = () => {
      if (disposed) return;
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      frame = 0;
      progress = 1;
      if (motion.matches) {
        current = 0;
        element.setAttribute('aria-label', brands[0]);
      }
      previous = current;
      draw();
      schedule();
    };
    const observer =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver(
            (entries) => {
              visible = entries.some((entry) => entry.isIntersecting);
              visibility();
            },
            { threshold: 0.01 }
          );
    observer?.observe(host.current);
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resize);
    ro?.observe(element);
    document.addEventListener('visibilitychange', visibility);
    motion.addEventListener?.('change', visibility);
    window.addEventListener('resize', resize);
    document.fonts?.addEventListener('loadingdone', resize);
    resize();
    schedule();
    return () => {
      disposed = true;
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      observer?.disconnect();
      ro?.disconnect();
      document.removeEventListener('visibilitychange', visibility);
      motion.removeEventListener?.('change', visibility);
      window.removeEventListener('resize', resize);
      document.fonts?.removeEventListener('loadingdone', resize);
      redraw.current = () => {};
    };
  }, [brands, config.intervalMs]);
  return (
    <footer ref={host} className="community-brand-footer">
      <canvas ref={canvas} role="img" aria-label={brands[0]} hidden={fallback} />
      {fallback && <span>{brands[0]}</span>}
    </footer>
  );
}
