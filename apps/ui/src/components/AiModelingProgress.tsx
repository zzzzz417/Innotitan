import { forwardRef, useEffect, useId, useState } from 'react';
import {
  TbAlertTriangle,
  TbCheck,
  TbChevronDown,
  TbPlayerStopFilled,
  TbQuestionMark,
  TbX,
} from 'react-icons/tb';
import { Button } from './ui';
import { getStoredLocale, t } from '../i18n';
import type {
  ModelingProgress,
  ModelingStage,
  ModelingStageStatus,
  TurnModelingProgress,
} from '../utils/modelingProgress';
import { parseAskUserResult, readAskUserQuestions } from '../utils/aiAskUser';
import { summarizeToolCall } from '../utils/toolCallSummary';
import type { WorkTool } from '../utils/workProcess';

const STAGE_COUNT = 6;
const THINKING_HINT_MS = 30_000;
/** Before the first tool call, plain-language phases of working out a request. */
const THINKING_PHASES = [
  { fromMs: 0, key: 'aiPanel.progress.thinkingPhase.read' },
  { fromMs: 20_000, key: 'aiPanel.progress.thinkingPhase.layout' },
  { fromMs: 60_000, key: 'aiPanel.progress.thinkingPhase.questions' },
  { fromMs: 120_000, key: 'aiPanel.progress.thinkingPhase.structure' },
] as const;

/** True when most letters are CJK, so the thought already reads in Chinese. */
function readsAsChinese(text: string): boolean {
  const cjk = text.match(/[\u3400-\u9fff]/g)?.length ?? 0;
  const latin = text.match(/[A-Za-z]/g)?.length ?? 0;
  return cjk > 0 && cjk >= latin / 3;
}

/**
 * What the thought box shows. A Chinese interface shows the model's own sentence only when it is
 * Chinese; otherwise a Chinese summary of the phase the turn is in.
 */
function thoughtSummary(turn: TurnModelingProgress, elapsedMs: number | null): string | null {
  if (!turn.live) return null;
  if (turn.thought && (getStoredLocale() !== 'zh-CN' || readsAsChinese(turn.thought))) {
    return turn.thought;
  }
  if (turn.preTool) {
    const elapsed = elapsedMs ?? 0;
    const phase = [...THINKING_PHASES].reverse().find((item) => elapsed >= item.fromMs);
    return t((phase ?? THINKING_PHASES[0]).key);
  }
  return turn.thought ? t('aiPanel.progress.thinking') : null;
}
const LONG_THINKING_MS = 120_000;

function useNow(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  return now;
}

function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds >= 60
    ? t('aiPanel.work.elapsedMinutesSeconds', {
        minutes: Math.floor(seconds / 60),
        seconds: seconds % 60,
      })
    : t('aiPanel.work.elapsedSeconds', { seconds });
}

function stageName(stage: ModelingStage): string {
  return t(`aiPanel.progress.stage.${stage.id}` as Parameters<typeof t>[0]);
}

function stageShortName(stage: ModelingStage): string {
  return t(`aiPanel.progress.short.${stage.id}` as Parameters<typeof t>[0]);
}

function headerTitle(progress: ModelingProgress): string {
  if (progress.outcome === 'complete') return t('aiPanel.progress.complete');
  if (progress.outcome === 'cancelled') return t('aiPanel.progress.cancelled');
  if (progress.outcome === 'error') return t('aiPanel.progress.error');
  return stageName(progress.stages[progress.currentIndex]!);
}

/** Questions in the latest ask_user call of the confirm stage. */
function questionCount(stage: ModelingStage): number {
  const latest = stage.tools[stage.tools.length - 1];
  return latest ? readAskUserQuestions(latest.args).length : 0;
}

function waitingText(stage: ModelingStage): string {
  const count = questionCount(stage);
  return count > 0
    ? t('aiPanel.progress.waitingQuestions', { count })
    : t('aiPanel.progress.waitingUser');
}

/** One line on what the agent is doing right now. */
function liveActivity(
  progress: ModelingProgress,
  preTool: boolean
): { text: string; waiting: boolean } {
  const stage = progress.stages[progress.currentIndex]!;
  if (preTool && progress.outcome === 'live') {
    return { text: t('aiPanel.progress.thinkingRequest'), waiting: false };
  }
  if (stage.status === 'input') return { text: waitingText(stage), waiting: true };
  if (stage.id === 'deliver') return { text: t('aiPanel.progress.answering'), waiting: false };
  const tool = progress.currentTool;
  if (tool?.state === 'pending') {
    return {
      text: t('aiPanel.progress.running', { action: summarizeToolCall(tool).title }),
      waiting: false,
    };
  }
  return { text: t('aiPanel.progress.thinking'), waiting: false };
}

function StageNode({ status, index }: { status: ModelingStageStatus; index: number }) {
  if (status === 'done') return <TbCheck size={12} strokeWidth={3} aria-hidden="true" />;
  if (status === 'running') return <span className="ai-progress__spinner" aria-hidden="true" />;
  if (status === 'input') return <TbQuestionMark size={12} strokeWidth={3} aria-hidden="true" />;
  if (status === 'retry') return <TbAlertTriangle size={11} strokeWidth={2.4} aria-hidden="true" />;
  if (status === 'error') return <TbX size={12} strokeWidth={3} aria-hidden="true" />;
  if (status === 'stopped') return <TbPlayerStopFilled size={9} aria-hidden="true" />;
  return <span aria-hidden="true">{index + 1}</span>;
}

function stageSummary(stage: ModelingStage): string {
  if (stage.id === 'confirm') {
    if (stage.status === 'input') return waitingText(stage);
    if (stage.status === 'skipped') return t('aiPanel.progress.noQuestions');
    const answered = stage.tools.reduce((count, tool) => {
      const result = tool.state === 'completed' ? parseAskUserResult(tool.result) : null;
      return count + (result?.status === 'answered' ? result.answers.length : 0);
    }, 0);
    if (answered > 0) return t('aiPanel.ask.answeredTitle', { count: answered });
  }
  if (stage.status === 'skipped') return t('aiPanel.progress.skipped');
  if (stage.status === 'retry') return t('aiPanel.progress.fixing');
  if (stage.tools.length === 0) return '';
  return t('aiPanel.progress.toolCount', { count: stage.tools.length });
}

function ToolLine({ tool }: { tool: WorkTool }) {
  const summary = summarizeToolCall(tool);
  const failed = tool.state === 'error' || tool.state === 'denied' || summary.rejected;
  const running = tool.state === 'pending';
  return (
    <li
      className={`ai-progress__tool${running ? ' is-running' : ''}${failed ? ' is-failed' : ''}`}
      title={summary.outcome ?? undefined}
    >
      <span className="ai-progress__tool-mark" aria-hidden="true" />
      <span className="ai-progress__tool-text">{summary.title}</span>
      {summary.outcome && !running ? (
        <span className="ai-progress__tool-outcome">{summary.outcome}</span>
      ) : null}
    </li>
  );
}

export interface AiModelingProgressProps {
  turn: TurnModelingProgress;
  /** compact: a single docked row that jumps to the full tracker. */
  variant?: 'inline' | 'compact';
  onActivate?: () => void;
  /** Brings the waiting question card into view. */
  onShowQuestions?: () => void;
}

export const AiModelingProgress = forwardRef<HTMLDivElement, AiModelingProgressProps>(
  ({ turn, variant = 'inline', onActivate, onShowQuestions }, ref) => {
    const { progress, live } = turn;
    const waiting = live && progress.stages[progress.currentIndex]?.status === 'input';
    // null follows the turn: open while it runs, folded once it ends or while a question waits
    // (so the question card sits right below it). A click takes over.
    const [manualExpanded, setManualExpanded] = useState<boolean | null>(null);
    const expanded = variant === 'inline' && (manualExpanded ?? (live && !waiting));
    const timelineId = useId();
    const now = useNow(live);
    const elapsedMs = live ? now - turn.startedAt : (turn.durationMs ?? null);
    const activity = live ? liveActivity(progress, turn.preTool) : null;
    const thought = thoughtSummary(turn, elapsedMs);
    // Before the first tool call the model can think for minutes; say what is normal.
    const thinkingHint =
      live && turn.preTool && elapsedMs !== null
        ? elapsedMs >= LONG_THINKING_MS
          ? t('aiPanel.progress.thinkingHintLong')
          : elapsedMs >= THINKING_HINT_MS
            ? t('aiPanel.progress.thinkingHintNormal')
            : null
        : null;
    const verify = progress.stages.find((stage) => stage.id === 'verify');

    const header = (
      <>
        <span className="ai-progress__title">{headerTitle(progress)}</span>
        <span className="ai-progress__count">
          {progress.doneCount}/{STAGE_COUNT}
        </span>
        {elapsedMs !== null && Number.isFinite(elapsedMs) ? (
          <span className="ai-progress__time">{formatElapsed(elapsedMs)}</span>
        ) : null}
        <TbChevronDown
          className="ai-progress__chevron"
          size={14}
          aria-hidden="true"
          style={variant === 'compact' ? { transform: 'rotate(180deg)' } : undefined}
        />
      </>
    );

    return (
      <section
        ref={ref}
        className={`ai-progress ai-progress--${variant}${expanded ? ' is-expanded' : ''}${live ? ' is-live' : ''}`}
        aria-label={t('aiPanel.progress.title')}
        data-testid={variant === 'inline' ? 'ai-modeling-progress' : 'ai-modeling-progress-dock'}
      >
        <Button
          variant="ghost"
          size="sm"
          className="ai-progress__header"
          onClick={() => (variant === 'compact' ? onActivate?.() : setManualExpanded(!expanded))}
          aria-expanded={variant === 'inline' ? expanded : undefined}
          aria-controls={variant === 'inline' ? timelineId : undefined}
          title={
            variant === 'compact'
              ? t('aiPanel.progress.showDetails')
              : t(expanded ? 'aiPanel.progress.collapse' : 'aiPanel.progress.expand')
          }
        >
          {header}
        </Button>
        <ol className="ai-progress__bars" aria-hidden={variant === 'compact' || undefined}>
          {progress.stages.map((stage) => (
            <li
              key={stage.id}
              className={`ai-progress__bar is-${stage.status}`}
              data-status={stage.status}
            >
              <span className="ai-progress__bar-track" />
              <span className="ai-progress__bar-label">{stageShortName(stage)}</span>
            </li>
          ))}
        </ol>
        {activity ? (
          <div className="ai-progress__live">
            <span
              className={`ai-progress__dot${activity.waiting ? ' is-waiting' : ''}`}
              aria-hidden="true"
            />
            <span className="ai-progress__live-text">{activity.text}</span>
            {activity.waiting && onShowQuestions ? (
              <Button
                variant="ghost"
                size="sm"
                className="ai-progress__answer"
                onClick={onShowQuestions}
                data-testid="ai-modeling-progress-answer"
              >
                {t('aiPanel.progress.answerQuestions')}
              </Button>
            ) : null}
          </div>
        ) : null}
        {variant === 'inline' && live && (thought || thinkingHint) ? (
          <div className="ai-progress__thought" data-testid="ai-modeling-progress-thought">
            {thought ? (
              <>
                <span className="ai-progress__thought-label">
                  {t('aiPanel.progress.latestThought')}
                </span>
                <p className="ai-progress__thought-text">{thought}</p>
              </>
            ) : null}
            {thinkingHint ? <p className="ai-progress__thought-hint">{thinkingHint}</p> : null}
          </div>
        ) : null}
        {expanded ? (
          <ol className="ai-progress__timeline" id={timelineId}>
            {progress.stages.map((stage, index) => (
              <li
                key={stage.id}
                className={`ai-progress__stage is-${stage.status}`}
                data-testid={`ai-modeling-stage-${stage.id}`}
                data-status={stage.status}
              >
                <span className="ai-progress__node">
                  <StageNode status={stage.status} index={index} />
                </span>
                <div className="ai-progress__stage-main">
                  <div className="ai-progress__stage-row">
                    <span className="ai-progress__stage-name">{stageName(stage)}</span>
                    {stage === verify && progress.fixRounds > 0 ? (
                      <span className="ai-progress__badge">
                        {t('aiPanel.progress.fixRounds', { count: progress.fixRounds })}
                      </span>
                    ) : null}
                    <span className="ai-progress__stage-summary">
                      {stage.id === 'understand' && live && turn.preTool
                        ? t('aiPanel.progress.thinkingSummary')
                        : stageSummary(stage)}
                    </span>
                  </div>
                  {stage.tools.length > 0 && stage.id !== 'confirm' ? (
                    <ul className="ai-progress__tools">
                      {stage.tools.map((tool) => (
                        <ToolLine key={tool.id} tool={tool} />
                      ))}
                    </ul>
                  ) : null}
                </div>
              </li>
            ))}
          </ol>
        ) : null}
      </section>
    );
  }
);

AiModelingProgress.displayName = 'AiModelingProgress';
