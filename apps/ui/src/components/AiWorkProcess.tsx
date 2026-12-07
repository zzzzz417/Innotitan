import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from 'react';
import type { IconType } from 'react-icons';
import {
  TbBulb,
  TbChevronRight,
  TbClipboardList,
  TbDots,
  TbEye,
  TbFileCheck,
  TbFileCode,
  TbFilePlus,
  TbFileText,
  TbFolderOpen,
  TbFolderSearch,
  TbLayoutGrid,
  TbListCheck,
  TbPencil,
  TbPhoto,
  TbPhotoSearch,
  TbRefresh,
  TbRuler,
  TbRuler2,
  TbSlice,
  TbStethoscope,
  TbTag,
  TbTarget,
  TbTool,
  TbWorldSearch,
} from 'react-icons/tb';
import { ChatImage } from './ChatImage';
import { Button } from './ui';
import { MarkdownMessage } from './MarkdownMessage';
import { t } from '../i18n';
import type { AiRetryStatus, ReasoningMessage, ToolCallState } from '../types/aiChat';
import { getImageDataUrlFromResult, getImageDimensionsFromResult } from '../utils/aiMessages';
import { getToolDisplayName, summarizeToolCall } from '../utils/toolCallSummary';
import {
  findRunningTool,
  isWorkStepFailed,
  isWorkStepRunning,
  summarizeWorkProcess,
  type WorkProcessBlock,
  type WorkProcessTiming,
  type WorkStep,
  type WorkTool,
} from '../utils/workProcess';

const IMAGE_RESULT_TOOL_NAMES = new Set([
  'get_preview_screenshot',
  'get_orthographic_views',
  'get_section_view',
]);

/** Running tools show their elapsed time only once they are noticeably slow. */
const RUNNING_TIMER_THRESHOLD_SECONDS = 3;
/** A silent gap after thinking this long usually means unstreamed tool arguments. */
const LONG_OUTPUT_HINT_SECONDS = 15;

const TOOL_ICONS: Record<string, IconType> = {
  get_project_context: TbFolderOpen,
  list_folder_contents: TbFolderSearch,
  read_file: TbFileText,
  get_preview_screenshot: TbEye,
  inspect_geometry: TbRuler2,
  get_orthographic_views: TbLayoutGrid,
  get_section_view: TbSlice,
  analyze_reference_images: TbPhotoSearch,
  compare_reference_to_render: TbPhoto,
  update_design_state: TbClipboardList,
  apply_edit: TbPencil,
  replace_file: TbFileCode,
  create_file: TbFilePlus,
  set_render_target: TbTarget,
  get_diagnostics: TbStethoscope,
  validate_step_export: TbFileCheck,
  trigger_render: TbRefresh,
  set_measurement_unit: TbRuler,
  web_search: TbWorldSearch,
  google_search: TbWorldSearch,
  update_project_name: TbTag,
};

function iconForTool(toolName: string): IconType {
  return TOOL_ICONS[toolName] ?? TbTool;
}

// ─── Tool detail formatting ──────────────────────────────────────────────────

function sanitizeToolDetailString(value: string): string {
  if (value.startsWith('data:image/')) {
    return `[image data URL omitted, ${value.length.toLocaleString()} characters]`;
  }
  return value;
}

function sanitizeToolDetailValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') return sanitizeToolDetailString(value);
  if (
    value === null ||
    value === undefined ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map((item) => sanitizeToolDetailValue(item, seen));
  if (typeof value === 'object') {
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    if (value instanceof Error) {
      return {
        name: value.name,
        message: value.message,
        stack: value.stack ? sanitizeToolDetailString(value.stack) : undefined,
      };
    }
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => key !== 'rationale' && !key.startsWith('__'))
        .map(([key, entryValue]) => [key, sanitizeToolDetailValue(entryValue, seen)])
    );
  }
  return String(value);
}

function formatToolDetailValue(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return JSON.stringify(sanitizeToolDetailValue(JSON.parse(trimmed)), null, 2);
      } catch {
        return sanitizeToolDetailString(value);
      }
    }
    return sanitizeToolDetailString(value);
  }
  try {
    return JSON.stringify(sanitizeToolDetailValue(value), null, 2);
  } catch {
    return String(value);
  }
}

function getMissingToolResultLabel(state: ToolCallState): string {
  if (state === 'pending') return t('aiPanel.missingResultPending');
  if (state === 'error') return t('aiPanel.missingResultError');
  if (state === 'denied') return t('aiPanel.missingResultDenied');
  return t('aiPanel.missingResultDefault');
}

function ToolDetailSection({
  label,
  value,
  emptyLabel,
}: {
  label: string;
  value?: unknown;
  emptyLabel: string;
}) {
  const formattedValue = value === undefined ? '' : formatToolDetailValue(value);
  return (
    <div className="ai-work-detail__section">
      <div className="ai-work-detail__label">{label}</div>
      {formattedValue ? (
        <pre className="ai-work-detail__code">{formattedValue}</pre>
      ) : (
        <div className="ai-work-detail__empty">{emptyLabel}</div>
      )}
    </div>
  );
}

// ─── Shared pieces ───────────────────────────────────────────────────────────

function Chevron({ expanded }: { expanded: boolean }) {
  return (
    <TbChevronRight
      size={14}
      aria-hidden
      className="ai-work__chevron"
      style={{ transform: expanded ? 'rotate(90deg)' : 'rotate(0deg)' }}
    />
  );
}

/**
 * A timeline row. Rows with details are ghost buttons; rows with nothing to open render as
 * plain text so they never look disabled.
 */
function RowShell({
  interactive,
  className = '',
  children,
  ...buttonProps
}: {
  interactive: boolean;
  className?: string;
  children: ReactNode;
} & ButtonHTMLAttributes<HTMLButtonElement> & { 'data-testid'?: string; 'data-state'?: string }) {
  if (!interactive) {
    return (
      <div
        className={`ai-work-row is-static ${className}`}
        aria-label={buttonProps['aria-label']}
        data-testid={buttonProps['data-testid']}
        data-state={buttonProps['data-state']}
      >
        {children}
      </div>
    );
  }
  return (
    <Button variant="ghost" size="sm" className={`ai-work-row ${className}`} {...buttonProps}>
      {children}
    </Button>
  );
}

/** Matches the `ai-work-collapse` animation; unmounting waits at most this long for it. */
const COLLAPSE_MS = 240;
// Give the final received packet a visible frame before folding; no text playback is queued.
const REASONING_SETTLE_MS = 320;

function skipMotion(): boolean {
  return (
    document.visibilityState === 'hidden' ||
    Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)
  );
}

/**
 * Expanded content grows open (CSS grid 0fr → 1fr) and folds shut the same way: on close it
 * stays mounted, inert to assistive tech and pointers, until the collapse animation ends.
 */
function Reveal({
  open,
  id,
  className = '',
  animateEntry = true,
  onClosed,
  children,
}: {
  open: boolean;
  id?: string;
  className?: string;
  animateEntry?: boolean;
  onClosed?: () => void;
  children: ReactNode;
}) {
  const [mounted, setMounted] = useState(open);
  const closing = mounted && !open;

  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    if (!mounted) return;
    if (skipMotion()) {
      setMounted(false);
      return;
    }
    // Fallback for environments that never fire animationend (reduced motion, background tabs).
    const timer = window.setTimeout(() => setMounted(false), COLLAPSE_MS + 60);
    return () => window.clearTimeout(timer);
  }, [open, mounted]);

  useEffect(() => {
    if (!open && !mounted) onClosed?.();
  }, [open, mounted, onClosed]);

  if (!open && !mounted) return null;
  return (
    <div
      id={id}
      className={`ai-work-reveal${closing ? ' is-closing' : ''}${!animateEntry ? ' without-entry-motion' : ''} ${className}`}
      aria-hidden={closing || undefined}
      onAnimationEnd={(event) => {
        if (closing && event.target === event.currentTarget) setMounted(false);
      }}
    >
      <div className="ai-work-reveal__inner">{children}</div>
    </div>
  );
}

type NodeTone = 'running' | 'done' | 'failed';

/**
 * A timeline node: a fixed gutter with the icon badge, and connector lines drawn by CSS so
 * they never affect layout. Nodes connect up to the block header; the last stops at its badge.
 */
function TimelineNode({
  icon: Icon,
  tone,
  isLast,
  children,
}: {
  icon: IconType;
  tone: NodeTone;
  isLast: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`ai-work-node${isLast ? ' is-last' : ''}`}>
      <div className="ai-work-node__gutter" aria-hidden>
        <span className={`ai-work-node__badge is-${tone}`}>
          <Icon size={12} />
        </span>
      </div>
      <div className="ai-work-node__body">{children}</div>
    </div>
  );
}

function useElapsedSeconds(running: boolean): number | null {
  const startedAt = useRef<number | null>(null);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!running) {
      startedAt.current = null;
      setSeconds(0);
      return;
    }
    startedAt.current ??= Date.now();
    const timer = window.setInterval(() => {
      setSeconds(Math.floor((Date.now() - (startedAt.current ?? Date.now())) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  return running ? seconds : null;
}

/** Isolated from the timeline so a one-second tick never re-renders tool details or Markdown. */
function WorkProcessTimer({ timing, id }: { timing: WorkProcessTiming; id: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!timing.running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [timing.running, timing.startedAt]);
  const elapsedMs = timing.running ? now - timing.startedAt : (timing.durationMs ?? 0);
  const seconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const duration =
    seconds >= 60
      ? t('aiPanel.work.elapsedMinutesSeconds', {
          minutes: Math.floor(seconds / 60),
          seconds: seconds % 60,
        })
      : t('aiPanel.work.elapsedSeconds', { seconds });
  const label = t(
    timing.running ? 'aiPanel.work.processingDuration' : 'aiPanel.work.completedDuration',
    { duration }
  );

  return (
    <span
      id={id}
      className="ai-work-row__meta ai-work__duration"
      data-testid="ai-work-duration"
      role="timer"
      aria-live="off"
    >
      {label}
    </span>
  );
}

function toolTone(tool: WorkTool, live: boolean): NodeTone {
  if (tool.state === 'error' || tool.state === 'denied') return 'failed';
  if (tool.state === 'pending' && live) return 'running';
  return 'done';
}

// ─── Rows ────────────────────────────────────────────────────────────────────

interface ToolRowProps {
  tool: WorkTool;
  live: boolean;
  hideToolResults: boolean;
  showTitle?: boolean;
}

function ToolDetail({ tool, hideToolResults }: { tool: WorkTool; hideToolResults: boolean }) {
  const imageDataUrl = IMAGE_RESULT_TOOL_NAMES.has(tool.toolName)
    ? getImageDataUrlFromResult(tool.result)
    : null;
  const imageDimensions = imageDataUrl ? getImageDimensionsFromResult(tool.result) : null;
  return (
    <div className="ai-work-detail">
      {tool.errorText ? <div className="ai-work-detail__error">{tool.errorText}</div> : null}
      {!hideToolResults && imageDataUrl ? (
        <ChatImage
          src={imageDataUrl}
          width={imageDimensions?.width}
          height={imageDimensions?.height}
          alt={t('aiPanel.previewScreenshot')}
          filename="preview.png"
        />
      ) : null}
      {!hideToolResults ? (
        <>
          <ToolDetailSection
            label={t('aiPanel.input')}
            value={tool.args}
            emptyLabel={t('aiPanel.noInput')}
          />
          <ToolDetailSection
            label={t('aiPanel.result')}
            value={tool.result}
            emptyLabel={getMissingToolResultLabel(tool.state)}
          />
        </>
      ) : null}
    </div>
  );
}

function ToolRow({ tool, live, hideToolResults, showTitle = true }: ToolRowProps) {
  const [expanded, setExpanded] = useState(false);
  const detailId = useId();
  const running = tool.state === 'pending' && live;
  const elapsed = useElapsedSeconds(running);
  const displayName = getToolDisplayName(tool.toolName);
  const summary = summarizeToolCall(tool);
  const failed = tool.state === 'error' || tool.state === 'denied';
  const subtitle = failed
    ? (tool.errorText ?? t('aiPanel.toolStateError'))
    : tool.state === 'pending' && !live
      ? t('aiPanel.work.interrupted')
      : summary.outcome;
  const subtitleIsError = failed || summary.rejected;
  const hasDetail = !hideToolResults || Boolean(tool.errorText);

  return (
    <div className="ai-work-row-wrap">
      <RowShell
        interactive={hasDetail}
        onClick={() => setExpanded((current) => !current)}
        aria-expanded={hasDetail ? expanded : undefined}
        aria-controls={hasDetail ? detailId : undefined}
        aria-label={
          hasDetail
            ? t(expanded ? 'aiPanel.collapseToolDetails' : 'aiPanel.expandToolDetails', {
                toolName: displayName,
              })
            : displayName
        }
        data-testid="ai-work-tool"
        data-state={tool.state}
      >
        <span className="ai-work-row__text">
          {showTitle ? (
            <ShimmerText className="ai-work-row__title" active={running}>
              {summary.title}
            </ShimmerText>
          ) : null}
          {subtitle ? (
            <span className={`ai-work-row__subtitle${subtitleIsError ? ' is-error' : ''}`}>
              {subtitle}
            </span>
          ) : null}
        </span>
        {elapsed !== null && elapsed >= RUNNING_TIMER_THRESHOLD_SECONDS ? (
          <span className="ai-work-row__meta">
            {t('aiPanel.work.elapsedSeconds', { seconds: elapsed })}
          </span>
        ) : null}
        {hasDetail ? <Chevron expanded={expanded} /> : null}
      </RowShell>
      <Reveal open={expanded} id={detailId}>
        <ToolDetail tool={tool} hideToolResults={hideToolResults} />
      </Reveal>
    </div>
  );
}

function ToolGroupRow({
  toolName,
  tools,
  live,
  hideToolResults,
}: {
  toolName: string;
  tools: WorkTool[];
  live: boolean;
  hideToolResults: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const detailId = useId();
  const running = live && tools.some((tool) => tool.state === 'pending');
  const failedCount = tools.filter(
    (tool) => tool.state === 'error' || tool.state === 'denied'
  ).length;
  const displayName = getToolDisplayName(toolName);
  const title = t('aiPanel.work.toolGroup', { name: displayName, count: tools.length });
  const latest = tools[tools.length - 1];
  const subtitle = running
    ? latest
      ? summarizeToolCall(latest).title
      : null
    : failedCount > 0
      ? t('aiPanel.work.failedCount', { count: failedCount })
      : null;

  return (
    <div className="ai-work-row-wrap">
      <RowShell
        interactive
        onClick={() => setExpanded((current) => !current)}
        aria-expanded={expanded}
        aria-controls={detailId}
        data-testid="ai-work-tool-group"
      >
        <span className="ai-work-row__text">
          <ShimmerText className="ai-work-row__title" active={running}>
            {title}
          </ShimmerText>
          {subtitle ? (
            <span className={`ai-work-row__subtitle${!running ? ' is-error' : ''}`}>
              {subtitle}
            </span>
          ) : null}
        </span>
        <Chevron expanded={expanded} />
      </RowShell>
      <Reveal open={expanded} id={detailId} className="ai-work-group">
        {tools.map((tool) => (
          <div key={tool.id} className="ai-work-group__item">
            <span className={`ai-work-group__dot is-${toolTone(tool, live)}`} aria-hidden />
            <ToolRow tool={tool} live={live} hideToolResults={hideToolResults} />
          </div>
        ))}
      </Reveal>
    </div>
  );
}

function reasoningLabel(message: ReasoningMessage): string {
  if (message.isStreaming) return t('aiPanel.reasoning.inProgress');
  const seconds = Math.round((message.durationMs ?? 0) / 1000);
  return seconds > 0
    ? t('aiPanel.reasoning.completedSeconds', { seconds })
    : t('aiPanel.reasoning.completed');
}

function ReasoningRow({
  message,
  blockActive,
  holdOpen,
  onContentRendered,
}: {
  message: ReasoningMessage;
  /** The surrounding work block is still live; finished thinking folds itself. */
  blockActive: boolean;
  /** The work block is folding as a whole; thinking still open stays open inside it. */
  holdOpen: boolean;
  onContentRendered?: () => void;
}) {
  // null follows the thinking lifecycle (open while streaming); a click takes over.
  const [manualExpanded, setManualExpanded] = useState<boolean | null>(null);
  const detailId = useId();
  const streaming = Boolean(message.isStreaming);
  const hasText = message.text.trim().length > 0;
  // A just-finished thought keeps its final packet visible briefly before folding.
  const [settling, setSettling] = useState(
    () => !streaming && hasText && !blockActive && holdOpen && !skipMotion()
  );
  const [wasStreaming, setWasStreaming] = useState(streaming);
  if (wasStreaming !== streaming) {
    setWasStreaming(streaming);
    setSettling(!streaming && hasText && !skipMotion());
  }
  useEffect(() => {
    // Once the block ends, the outer fold owns timing so the two never collapse together.
    if (!settling || !blockActive) return;
    const timer = window.setTimeout(() => setSettling(false), REASONING_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [settling, blockActive]);
  const autoExpanded = streaming || (settling && (blockActive || holdOpen));
  const expanded = hasText && (manualExpanded ?? autoExpanded);
  // Auto-opened thinking shows only its newest lines, through to the end of its fold, so
  // packets never push the transcript taller. A click asks for the full text.
  const tail = expanded && manualExpanded === null;
  const label = reasoningLabel(message);
  const tailRef = useRef<HTMLDivElement>(null);
  const [overflowing, setOverflowing] = useState(false);
  const measureTail = useCallback(() => {
    // Overflow clipped off the top is unscrollable, so scrollHeight misses it; compare heights.
    const node = tailRef.current;
    const inner = node?.firstElementChild;
    setOverflowing(Boolean(node && inner && inner.scrollHeight > node.clientHeight + 1));
  }, []);
  useLayoutEffect(() => {
    if (!tail) {
      setOverflowing(false);
      return;
    }
    measureTail();
    const inner = tailRef.current?.firstElementChild;
    if (!inner || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measureTail);
    observer.observe(inner);
    return () => observer.disconnect();
  }, [tail, measureTail]);
  const handleContentRendered = useCallback(() => {
    if (tail) measureTail();
    onContentRendered?.();
  }, [tail, measureTail, onContentRendered]);

  return (
    <div className="ai-work-row-wrap ai-work-thought">
      <RowShell
        interactive={hasText}
        onClick={() => setManualExpanded(tail || !expanded)}
        aria-expanded={hasText ? expanded : undefined}
        aria-controls={hasText ? detailId : undefined}
        aria-label={
          hasText
            ? `${label}，${t(expanded && !tail ? 'aiPanel.reasoning.collapse' : 'aiPanel.reasoning.expand')}`
            : label
        }
        data-testid="ai-work-reasoning"
      >
        <span className="ai-work-row__text">
          <ShimmerText className="ai-work-row__title" active={streaming}>
            {label}
          </ShimmerText>
        </span>
        {hasText ? <Chevron expanded={expanded} /> : null}
      </RowShell>
      <Reveal open={expanded} id={detailId} animateEntry={manualExpanded !== null}>
        <div
          ref={tailRef}
          className={`ai-work-reasoning${tail ? ' is-tail' : ''}${tail && overflowing ? ' is-overflowing' : ''}`}
          data-testid="ai-work-reasoning-text"
        >
          <div className="ai-work-reasoning__inner ai-message-markdown break-words">
            {/* Received packets append directly, without a text playback queue. */}
            <MarkdownMessage content={message.text} onContentRendered={handleContentRendered} />
          </div>
        </div>
      </Reveal>
    </div>
  );
}

function WorkStepNode({
  step,
  isLast,
  live,
  hideToolResults,
  blockActive,
  holdReasoning,
  onContentRendered,
}: {
  step: WorkStep;
  isLast: boolean;
  live: boolean;
  hideToolResults: boolean;
  blockActive: boolean;
  holdReasoning: boolean;
  onContentRendered?: () => void;
}) {
  if (step.kind === 'reasoning') {
    return (
      <TimelineNode
        icon={TbBulb}
        tone={step.message.isStreaming ? 'running' : 'done'}
        isLast={isLast}
      >
        <ReasoningRow
          message={step.message}
          blockActive={blockActive}
          holdOpen={holdReasoning}
          onContentRendered={onContentRendered}
        />
      </TimelineNode>
    );
  }
  if (step.kind === 'tool-group') {
    const running = live && step.tools.some((tool) => tool.state === 'pending');
    return (
      <TimelineNode
        icon={iconForTool(step.toolName)}
        tone={running ? 'running' : isWorkStepFailed(step) ? 'failed' : 'done'}
        isLast={isLast}
      >
        <ToolGroupRow
          toolName={step.toolName}
          tools={step.tools}
          live={live}
          hideToolResults={hideToolResults}
        />
      </TimelineNode>
    );
  }
  return (
    <TimelineNode
      icon={iconForTool(step.tool.toolName)}
      tone={toolTone(step.tool, live)}
      isLast={isLast}
    >
      <ToolRow tool={step.tool} live={live} hideToolResults={hideToolResults} />
    </TimelineNode>
  );
}

/**
 * A highlight sweeping across running titles. It moves a masked band and counter-moves its
 * copy of the text, both with transforms, so the sweep runs on the compositor and keeps
 * gliding while the main thread is busy starting a turn (a background-position sweep stalls).
 */
function ShimmerText({
  className,
  active,
  children,
}: {
  className: string;
  active: boolean;
  children: string;
}) {
  if (!active) return <span className={className}>{children}</span>;
  return (
    <span className={`${className} ai-work-shimmer`}>
      {children}
      <span className="ai-work-shimmer__band" data-text={children} aria-hidden />
    </span>
  );
}

/** What the model is most likely doing during a silent gap, from the step before it. */
function waitingText(steps: WorkStep[], retryStatus: AiRetryStatus | null): string {
  if (retryStatus) {
    if (retryStatus.reasoningLimit) return t('aiPanel.work.recoveringReasoningLimit');
    if (retryStatus.emptyResponse)
      return t('aiPanel.work.retryingEmpty', {
        attempt: retryStatus.attempt,
        max: retryStatus.maxAttempts,
      });
    return t(retryStatus.stalled ? 'aiPanel.work.retryingStalled' : 'aiPanel.work.retryingFailed', {
      attempt: retryStatus.attempt,
      max: retryStatus.maxAttempts,
    });
  }
  const previous = steps[steps.length - 1];
  if (!previous) return t('aiPanel.work.waitingFirstResponse');
  if (previous.kind === 'reasoning') return t('aiPanel.work.waitingAfterThinking');
  const toolName = previous.kind === 'tool' ? previous.tool.toolName : previous.toolName;
  return t('aiPanel.work.waitingAfterTool', { name: getToolDisplayName(toolName) });
}

/**
 * Between steps the model can stay silent for a long while (first token after a tool result,
 * tool arguments a provider only sends once complete, a retry backoff). A live row naming the
 * likely cause, with an elapsed timer, keeps that gap from looking like a stalled timeline.
 */
function WaitingNode({
  steps,
  retryStatus,
}: {
  steps: WorkStep[];
  retryStatus: AiRetryStatus | null;
}) {
  const elapsed = useElapsedSeconds(true) ?? 0;
  const previous = steps[steps.length - 1];
  const subtitle = retryStatus
    ? t(
        retryStatus.reasoningLimit
          ? 'aiPanel.work.recoveringReasoningLimitHint'
          : 'aiPanel.work.retryingHint'
      )
    : previous?.kind === 'reasoning' && elapsed >= LONG_OUTPUT_HINT_SECONDS
      ? t('aiPanel.work.waitingLongOutput')
      : null;
  return (
    <TimelineNode icon={retryStatus ? TbRefresh : TbDots} tone="running" isLast>
      <div className="ai-work-row-wrap">
        <RowShell interactive={false} data-testid="ai-work-waiting">
          <span className="ai-work-row__text">
            <ShimmerText className="ai-work-row__title" active>
              {waitingText(steps, retryStatus)}
            </ShimmerText>
            {subtitle ? <span className="ai-work-row__subtitle">{subtitle}</span> : null}
          </span>
          {elapsed >= RUNNING_TIMER_THRESHOLD_SECONDS ? (
            <span className="ai-work-row__meta">
              {t('aiPanel.work.elapsedSeconds', { seconds: elapsed })}
            </span>
          ) : null}
        </RowShell>
      </div>
    </TimelineNode>
  );
}

function headerText(
  block: WorkProcessBlock,
  live: boolean,
  retryStatus: AiRetryStatus | null
): string {
  if (block.active) {
    if (retryStatus) return waitingText(block.steps, retryStatus);
    const runningTool = live ? findRunningTool(block.steps) : null;
    if (runningTool) {
      return t('aiPanel.work.running', { name: summarizeToolCall(runningTool).title });
    }
    const lastStep = block.steps[block.steps.length - 1];
    if (lastStep?.kind === 'reasoning' && lastStep.message.isStreaming) {
      return t('aiPanel.reasoning.inProgress');
    }
    return t('aiPanel.work.analyzing');
  }
  const summary = summarizeWorkProcess(block.steps);
  const parts = [
    summary.thinkingCount > 0
      ? t('aiPanel.work.summaryThinking', { count: summary.thinkingCount })
      : '',
    summary.toolCount > 0 ? t('aiPanel.work.summaryTools', { count: summary.toolCount }) : '',
    summary.failedCount > 0 ? t('aiPanel.work.failedCount', { count: summary.failedCount }) : '',
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : t('aiPanel.work.completed');
}

function headerIcon(block: WorkProcessBlock, live: boolean): IconType {
  if (!block.active) return TbListCheck;
  const runningTool = live ? findRunningTool(block.steps) : null;
  return runningTool ? iconForTool(runningTool.toolName) : TbBulb;
}

/**
 * The thinking and tool calls between two pieces of answer text, folded into one line
 * ("Thought 3× · 7 tool calls") that opens into a connected timeline. The live block opens
 * by itself and folds once the answer arrives, unless the user toggled it.
 */
export function AiWorkProcess({
  block,
  live,
  hideToolResults,
  receivedLive = false,
  retryStatus = null,
  onContentRendered,
}: {
  block: WorkProcessBlock;
  /** The conversation is streaming, so pending tools are genuinely running. */
  live: boolean;
  hideToolResults: boolean;
  /** This turn was observed live, including a completed part delivered in one React update. */
  receivedLive?: boolean;
  /** The live step is being retried; only meaningful on the active block. */
  retryStatus?: AiRetryStatus | null;
  onContentRendered?: () => void;
}) {
  const reasoningText = block.steps
    .flatMap((step) => (step.kind === 'reasoning' ? [step.message.text] : []))
    .join('');
  const [manualExpanded, setManualExpanded] = useState<boolean | null>(null);
  const [settling, setSettling] = useState(
    () => receivedLive && !block.active && Boolean(reasoningText.trim()) && !skipMotion()
  );
  // Keep inner reasoning open until the outer fold has finished, avoiding two competing folds.
  const [autoExpandReasoning, setAutoExpandReasoning] = useState(block.active || settling);
  // A toggle made while live lasts until the answer arrives; completed history stays folded.
  const [wasActive, setWasActive] = useState(block.active);
  if (wasActive !== block.active) {
    setWasActive(block.active);
    if (block.active) {
      setAutoExpandReasoning(true);
      setSettling(false);
    } else {
      setSettling(Boolean(reasoningText.trim()) && manualExpanded !== false && !skipMotion());
      setManualExpanded(null);
    }
  }
  useEffect(() => {
    if (!settling) return;
    const timer = window.setTimeout(() => setSettling(false), REASONING_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [settling, reasoningText]);
  const handleBodyClosed = useCallback(() => {
    if (!block.active) setAutoExpandReasoning(false);
  }, [block.active]);
  const expanded = manualExpanded ?? (block.active || settling);
  const bodyId = useId();
  const timingId = useId();
  const Icon = headerIcon(block, live);
  const text = headerText(block, live, block.active ? retryStatus : null);
  const waiting = block.active && live && !block.steps.some(isWorkStepRunning);

  return (
    <div
      className={`ai-work ai-message-appear${block.active ? ' is-active' : ''}`}
      data-testid="ai-work-process"
    >
      <Button
        variant="ghost"
        size="sm"
        className="ai-work__header"
        onClick={() => setManualExpanded(!expanded)}
        aria-expanded={expanded}
        aria-controls={bodyId}
        aria-describedby={block.timing ? timingId : undefined}
        aria-label={`${text}，${t(expanded ? 'aiPanel.work.collapse' : 'aiPanel.work.expand')}`}
        data-testid="ai-work-process-header"
      >
        <span className="ai-work__header-icon" aria-hidden>
          <Icon size={15} />
        </span>
        <ShimmerText className="ai-work__header-text" active={block.active}>
          {text}
        </ShimmerText>
        {block.timing ? <WorkProcessTimer timing={block.timing} id={timingId} /> : null}
        <Chevron expanded={expanded} />
      </Button>
      <Reveal
        open={expanded}
        id={bodyId}
        className="ai-work__body"
        animateEntry={!autoExpandReasoning}
        onClosed={handleBodyClosed}
      >
        {block.steps.map((step, index) => (
          <WorkStepNode
            key={step.key}
            step={step}
            isLast={!waiting && index === block.steps.length - 1}
            live={live}
            hideToolResults={hideToolResults}
            blockActive={block.active}
            holdReasoning={autoExpandReasoning}
            onContentRendered={onContentRendered}
          />
        ))}
        {/* Keyed by position so the timer restarts for each new silent gap. */}
        {waiting ? (
          <WaitingNode
            key={`waiting-${block.steps.length}`}
            steps={block.steps}
            retryStatus={retryStatus}
          />
        ) : null}
      </Reveal>
    </div>
  );
}
