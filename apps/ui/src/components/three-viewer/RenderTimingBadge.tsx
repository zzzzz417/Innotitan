import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { TbChevronUp } from 'react-icons/tb';
import {
  getPreviewRenderSession,
  subscribePreviewRenderTimings,
} from '../../services/renderTiming';
import type { PreviewRenderStatus } from './previewRenderStatus';
import { Button, Text } from '../ui';

interface RenderTimingBadgeProps {
  url: string;
  locale: string;
  status?: PreviewRenderStatus;
  targetKey?: string;
}

function formatRenderDuration(durationMs: number): string {
  return durationMs < 1000
    ? `${Math.round(durationMs)} ms`
    : `${(durationMs / 1000).toFixed(durationMs < 10_000 ? 2 : 1)} s`;
}

const getServerSnapshot = () => null;

export function RenderTimingBadge({ url, locale, status, targetKey }: RenderTimingBadgeProps) {
  const getSnapshot = useCallback(() => getPreviewRenderSession(targetKey, url), [targetKey, url]);
  const session = useSyncExternalStore(
    subscribePreviewRenderTimings,
    getSnapshot,
    getServerSnapshot
  );
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const hovered = useRef(false);
  const pinned = useRef(false);
  const detailsId = useId();

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) {
        pinned.current = false;
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);

  let currentStatus = status ?? session?.status ?? 'idle';
  // Retained geometry does not make a new or interrupted request complete.
  if (
    session &&
    (currentStatus === 'complete' || (currentStatus === 'loading' && session.status !== 'complete'))
  ) {
    currentStatus = session.status;
  }
  const currentSession = session?.status === currentStatus ? session : null;
  const active = currentStatus === 'rendering' || currentStatus === 'loading';
  const running = active && currentSession !== null;
  const [now, setNow] = useState(() => performance.now());
  const startedAt = currentSession?.startedAt;
  const revision = currentSession?.revision;
  useEffect(() => {
    if (!running) return;
    // This updates only the status control, never the model or its render loop.
    setNow(performance.now());
    const timer = window.setInterval(() => setNow(performance.now()), 100);
    return () => window.clearInterval(timer);
  }, [running, revision, startedAt]);

  if (!status && !session) return null;
  const timing = currentSession?.timings;
  const elapsedMs = currentSession
    ? currentStatus === 'complete'
      ? (timing?.firstFrameMs ?? null)
      : currentSession.finishedAt !== null
        ? Math.max(0, currentSession.finishedAt - currentSession.startedAt)
        : running
          ? Math.max(0, now - currentSession.startedAt)
          : null
    : null;
  const duration = elapsedMs !== null ? `${(elapsedMs / 1000).toFixed(2)} s` : '—';
  const en = locale === 'en';
  const labels: Record<PreviewRenderStatus, string> = en
    ? {
        rendering: 'Rendering',
        loading: 'Loading model',
        complete: 'Complete',
        failed: 'Render failed',
        cancelled: 'Cancelled',
        idle: 'Ready to render',
      }
    : {
        rendering: '渲染中',
        loading: '加载模型',
        complete: '已完成',
        failed: '渲染失败',
        cancelled: '已取消',
        idle: '待渲染',
      };
  const color =
    currentStatus === 'complete'
      ? 'var(--color-success)'
      : currentStatus === 'failed'
        ? 'var(--color-error)'
        : active
          ? 'var(--color-warning)'
          : 'var(--text-tertiary)';
  const label = labels[currentStatus];
  const rows: Array<[string, string]> = [];
  if (timing) {
    if (timing.cacheHit) {
      rows.push([en ? 'Geometry calculation' : '几何计算', en ? 'Reused result' : '复用已有结果']);
    } else if (timing.compileMs !== null) {
      rows.push([en ? 'Geometry calculation' : '几何计算', formatRenderDuration(timing.compileMs)]);
    }
    if (timing.offParseMs !== null)
      rows.push([en ? 'Model loading' : '模型加载', formatRenderDuration(timing.offParseMs)]);
    if (timing.threeBuildMs !== null)
      rows.push([
        en ? 'Display preparation' : '显示准备',
        formatRenderDuration(timing.threeBuildMs),
      ]);
  }
  const explanations: Record<PreviewRenderStatus, string> = en
    ? {
        rendering: 'Generating the model. Total time updates until the full model is displayed.',
        loading: 'Preparing the complete model for display. The timer is still running.',
        complete: 'Total time from starting the render to displaying the complete model.',
        failed: 'Rendering did not finish. Check the model and try again.',
        cancelled: 'This render was stopped.',
        idle: 'Render a model to see its duration.',
      }
    : {
        rendering: '正在生成模型，计时持续到模型完整显示。',
        loading: '正在加载完整模型，计时仍在继续。',
        complete: '总耗时从开始渲染计至模型完整显示。',
        failed: '本次渲染未完成，请检查模型后重试。',
        cancelled: '已停止本次渲染。',
        idle: '渲染模型后显示耗时。',
      };
  const explanation =
    currentStatus === 'loading' && session?.status === 'complete'
      ? en
        ? 'Restoring the model preview.'
        : '正在恢复模型预览。'
      : explanations[currentStatus];

  return (
    <div
      ref={rootRef}
      className="pointer-events-none absolute left-3 right-3 z-50 flex flex-col items-end"
      style={{ bottom: 'calc(12px + env(safe-area-inset-bottom, 0px))' }}
      onMouseEnter={() => {
        hovered.current = true;
        setOpen(true);
      }}
      onMouseLeave={() => {
        hovered.current = false;
        if (!pinned.current && document.activeElement !== buttonRef.current) setOpen(false);
      }}
      onKeyDown={(event) => {
        // The viewport has its own hotkeys; this disclosure owns its keyboard input.
        event.stopPropagation();
        if (event.key === 'Escape') {
          pinned.current = false;
          setOpen(false);
        }
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      {open && (
        <div className="pointer-events-auto absolute bottom-full right-0 w-[304px] max-w-full pb-2">
          <div
            id={detailsId}
            role="tooltip"
            data-testid="preview-render-details"
            className="rounded-lg border px-3 py-3 text-[11px] leading-relaxed"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-secondary)',
              color: 'var(--text-secondary)',
              boxShadow: '0 3px 12px color-mix(in srgb, var(--bg-primary) 30%, transparent)',
              maxHeight: 'min(440px, calc(100dvh - 112px))',
              overflowY: 'auto',
            }}
          >
            <div className="mb-2 flex items-center justify-between gap-3">
              <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                {en ? 'Render details' : '渲染详情'}
              </span>
              <span style={{ color }}>{label}</span>
            </div>
            {rows.length > 0 && (
              <dl className="space-y-1">
                {rows.map(([name, value]) => (
                  <div key={name} className="flex items-baseline justify-between gap-3">
                    <dt>{name}</dt>
                    <dd className="shrink-0 tabular-nums" style={{ color: 'var(--text-primary)' }}>
                      {value}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
            <Text
              variant="caption"
              className={rows.length ? 'mt-2' : ''}
              style={{ fontSize: 'inherit' }}
            >
              {explanation}
            </Text>
          </div>
        </div>
      )}
      <Button
        variant="toolbar"
        size="sm"
        ref={buttonRef}
        type="button"
        data-testid="preview-render-timing"
        data-status={currentStatus}
        aria-label={`${label}${active ? '' : ` ${duration}`}. ${en ? 'Render details' : '渲染详情'}`}
        aria-expanded={open}
        aria-controls={open ? detailsId : undefined}
        aria-describedby={open ? detailsId : undefined}
        className="pointer-events-auto inline-flex min-h-7 max-w-full items-center gap-2 rounded-md border px-2.5 py-1 text-[11px] leading-4 outline-none transition-colors hover:border-[var(--border-secondary)] focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          fontSize: '11px',
          borderRadius: '6px',
          borderColor: open ? 'var(--border-secondary)' : 'var(--border-subtle)',
          color: 'var(--text-secondary)',
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          if (!pinned.current && !hovered.current) setOpen(false);
        }}
        onClick={() => {
          pinned.current = !pinned.current;
          setOpen(pinned.current);
        }}
      >
        <span
          aria-hidden="true"
          data-testid="preview-render-status-dot"
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${active ? 'motion-safe:animate-pulse' : ''}`}
          style={{ backgroundColor: color }}
        />
        <span className="truncate" role="status" aria-live="polite">
          {label}
        </span>
        <span
          data-testid="preview-render-duration"
          data-elapsed-ms={elapsedMs === null ? undefined : Math.round(elapsedMs)}
          aria-live="off"
          className="min-w-[6ch] border-l pl-2 text-right tabular-nums"
          style={{ borderColor: 'var(--border-secondary)', color: 'var(--text-primary)' }}
        >
          {duration}
        </span>
        <TbChevronUp
          aria-hidden="true"
          size={12}
          className={`shrink-0 ${open ? 'rotate-180' : ''}`}
        />
      </Button>
    </div>
  );
}
