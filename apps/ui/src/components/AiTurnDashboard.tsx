import { useEffect, useId, useState } from 'react';
import { TbAlertTriangle, TbChevronDown } from 'react-icons/tb';
import { Button } from './ui';
import { getStoredLocale, t } from '../i18n';
import { useAiTurnCharge, type AiTurnChargeState } from '../hooks/useAiTurnCharge';
import { formatCredits } from '../utils/formatCredits';
import type { AiTurnTiming, AiTurnTokenUsage } from '../types/aiChat';
import {
  buildTurnDashboardStats,
  type RuntimeKind,
  type TurnDashboardStats,
} from '../utils/aiTurnTiming';

const formatCount = (value: number) => value.toLocaleString('en-US');

/** 192,406 → "19.2 万" in Chinese, "192.4K" otherwise. */
function formatCompact(value: number): string {
  if (getStoredLocale() === 'zh-CN') {
    return value >= 10_000 ? `${(value / 10_000).toFixed(1)} 万` : formatCount(value);
  }
  return value >= 1_000 ? `${(value / 1_000).toFixed(1)}K` : formatCount(value);
}

function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 100) / 10;
  if (seconds < 60) {
    return t('aiPanel.dashboard.seconds', {
      seconds: seconds < 10 ? seconds : Math.round(seconds),
    });
  }
  const whole = Math.round(seconds);
  return t('aiPanel.work.elapsedMinutesSeconds', {
    minutes: Math.floor(whole / 60),
    seconds: whole % 60,
  });
}

interface CreditsReadout {
  /** Tile value. */
  value: string;
  /** Credits computed in shadow mode, which were not deducted. */
  shadow: boolean;
  /** Settled credits for the collapsed summary. */
  summary: string | null;
}

function creditsReadout(state: AiTurnChargeState): CreditsReadout | null {
  if (state.status === 'loading') return { value: '…', shadow: false, summary: null };
  if (state.status !== 'ready' && state.status !== 'pending') return null;
  const { charge } = state;
  // No billed request: billing was off for this turn.
  if (charge.billedRequests === 0) {
    return { value: t('aiPanel.dashboard.creditsNotBilled'), shadow: false, summary: null };
  }
  if (state.status === 'pending') {
    return { value: t('aiPanel.dashboard.creditsPending'), shadow: false, summary: null };
  }
  if (charge.chargedCredits === 0 && charge.shadowCredits > 0) {
    return { value: formatCredits(charge.shadowCredits), shadow: true, summary: null };
  }
  const value = formatCredits(charge.chargedCredits);
  return {
    value,
    shadow: false,
    summary: t('aiPanel.dashboard.creditsSummary', { credits: value }),
  };
}

const RUNTIME_ROWS: Array<{ kind: RuntimeKind; labelKey: Parameters<typeof t>[0] }> = [
  { kind: 'model', labelKey: 'aiPanel.dashboard.runtimeModel' },
  { kind: 'tool', labelKey: 'aiPanel.dashboard.runtimeTool' },
  { kind: 'wait', labelKey: 'aiPanel.dashboard.runtimeWait' },
];

function RuntimeDistribution({ stats }: { stats: TurnDashboardStats }) {
  const totals: Record<RuntimeKind, number> = {
    model: stats.modelMs,
    tool: stats.toolMs,
    wait: stats.waitMs,
  };
  const rows = RUNTIME_ROWS.filter(({ kind }) => totals[kind] > 0);
  if (rows.length === 0 || stats.spanMs <= 0) return null;
  return (
    <div className="ai-dashboard__runtime">
      <div className="ai-dashboard__runtime-title">{t('aiPanel.dashboard.runtime')}</div>
      {rows.map(({ kind, labelKey }) => (
        <div key={kind} className="ai-dashboard__runtime-row">
          <span>{t(labelKey)}</span>
          <div className={`ai-dashboard__track is-${kind}`} aria-hidden="true">
            {stats.segments
              .filter((segment) => segment.kind === kind)
              .map((segment, index) => (
                <i
                  key={index}
                  style={{
                    left: `${(segment.startMs / stats.spanMs) * 100}%`,
                    width: `${((segment.endMs - segment.startMs) / stats.spanMs) * 100}%`,
                  }}
                />
              ))}
          </div>
          <output>{formatDuration(totals[kind])}</output>
        </div>
      ))}
      <p className="ai-dashboard__note">{t('aiPanel.dashboard.runtimeNote')}</p>
    </div>
  );
}

export interface AiTurnDashboardProps {
  usage: AiTurnTokenUsage;
  timing?: AiTurnTiming | null;
  durationMs?: number;
  /** The turn's ID, which its model requests were billed under. */
  turnId?: string;
  /** Load the credits right away instead of when the panel opens (the latest turn). */
  autoLoadCredits?: boolean;
  /** Published tier name; model IDs are never shown to CAD users. */
  tierLabel?: string | null;
  timestamp?: number;
  defaultOpen?: boolean;
}

/** Bottom-right readout of one turn's tokens and speed that opens into a usage dashboard. */
export function AiTurnDashboard({
  usage,
  timing,
  durationMs,
  turnId,
  autoLoadCredits = false,
  tierLabel,
  timestamp,
  defaultOpen = false,
}: AiTurnDashboardProps) {
  const [open, setOpen] = useState(defaultOpen);
  // Turning the developer option on or off opens or folds dashboards already on screen.
  useEffect(() => setOpen(defaultOpen), [defaultOpen]);
  const [showMore, setShowMore] = useState(false);
  const panelId = useId();
  const stats = buildTurnDashboardStats({ usage, timing, durationMs });
  const speed = stats.generationTokensPerSecond;
  const limit = stats.outputLimit;
  const credits = creditsReadout(useAiTurnCharge(turnId, open || autoLoadCredits));

  const summary = [
    t('aiPanel.dashboard.tokens', { count: formatCompact(stats.totalTokens) }),
    speed !== null ? t('aiPanel.dashboard.speed', { speed }) : null,
    credits?.summary ?? null,
  ]
    .filter(Boolean)
    .join(' · ');

  const unknown = t('aiPanel.dashboard.unknown');
  const details: Array<[string, string]> = [
    [
      t('aiPanel.dashboard.reasoning'),
      t('aiPanel.dashboard.tokenCount', { count: formatCount(usage.reasoningTokens) }),
    ],
    [
      t('aiPanel.dashboard.cacheRead'),
      t('aiPanel.dashboard.tokenCount', { count: formatCount(usage.cachedInputTokens) }),
    ],
    [
      t('aiPanel.dashboard.uncached'),
      t('aiPanel.dashboard.tokenCount', {
        count: formatCount(Math.max(0, usage.inputTokens - usage.cachedInputTokens)),
      }),
    ],
    [
      t('aiPanel.dashboard.firstOutput'),
      stats.firstOutputMs !== null ? formatDuration(stats.firstOutputMs) : unknown,
    ],
    [
      t('aiPanel.dashboard.endToEndSpeed'),
      stats.endToEndTokensPerSecond !== null
        ? t('aiPanel.dashboard.speed', { speed: stats.endToEndTokensPerSecond })
        : unknown,
    ],
    [
      t('aiPanel.dashboard.endToEndDuration'),
      stats.workingMs !== null ? formatDuration(stats.workingMs) : unknown,
    ],
  ];

  return (
    <div className="ai-dashboard" data-testid="ai-turn-dashboard">
      <div className="ai-dashboard__trigger-row">
        <Button
          variant="ghost"
          size="sm"
          className="ai-dashboard__trigger"
          aria-expanded={open}
          aria-controls={panelId}
          title={t(open ? 'aiPanel.dashboard.hide' : 'aiPanel.dashboard.show')}
          onClick={() => setOpen(!open)}
          data-testid="ai-turn-dashboard-trigger"
        >
          {limit ? <span className="ai-dashboard__warn-dot" aria-hidden="true" /> : null}
          {summary}
        </Button>
      </div>
      {open ? (
        <section
          id={panelId}
          className="ai-dashboard__panel"
          aria-label={t('aiPanel.dashboard.title')}
          data-testid="ai-turn-dashboard-panel"
        >
          <header className="ai-dashboard__head">
            <span className="ai-dashboard__badge" aria-hidden="true">
              {(tierLabel ?? 'AI').slice(0, 1).toUpperCase()}
            </span>
            <div className="ai-dashboard__head-text">
              <b>{tierLabel ?? t('aiPanel.dashboard.title')}</b>
              <small>{t('aiPanel.dashboard.steps', { count: usage.steps })}</small>
            </div>
            {timestamp ? (
              <time dateTime={new Date(timestamp).toISOString()}>
                {new Date(timestamp).toLocaleString(
                  getStoredLocale() === 'zh-CN' ? 'zh-CN' : 'en',
                  { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
                )}
              </time>
            ) : null}
          </header>
          <div className={`ai-dashboard__tiles${credits ? ' ai-dashboard__tiles--four' : ''}`}>
            <div>
              <span>{t('aiPanel.dashboard.input')}</span>
              <strong>{formatCompact(usage.inputTokens)}</strong>
            </div>
            <div>
              <span>{t('aiPanel.dashboard.output')}</span>
              <strong>{formatCompact(usage.outputTokens)}</strong>
            </div>
            <div>
              <span>{t('aiPanel.dashboard.generationSpeed')}</span>
              <strong>{speed !== null ? speed : '—'}</strong>
            </div>
            {credits ? (
              <div className="ai-dashboard__credits" data-testid="ai-turn-dashboard-credits">
                <span>
                  {t(
                    credits.shadow ? 'aiPanel.dashboard.creditsShadow' : 'aiPanel.dashboard.credits'
                  )}
                </span>
                <strong>{credits.value}</strong>
              </div>
            ) : null}
          </div>
          {credits?.shadow ? (
            <p className="ai-dashboard__note ai-dashboard__note--padded">
              {t('aiPanel.dashboard.creditsShadowNote')}
            </p>
          ) : null}
          {limit ? (
            <div className="ai-dashboard__alert" role="note">
              <TbAlertTriangle size={14} aria-hidden="true" />
              <span>
                {t(
                  limit.allReasoning
                    ? 'aiPanel.dashboard.limitReasoning'
                    : 'aiPanel.dashboard.limitOutput',
                  { step: limit.step, count: formatCount(limit.outputTokens) }
                )}
              </span>
            </div>
          ) : null}
          <dl className="ai-dashboard__grid">
            {details.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          {usage.unreportedSteps > 0 ? (
            <p className="ai-dashboard__note ai-dashboard__note--padded">
              {t('aiPanel.dashboard.unreported', { count: usage.unreportedSteps })}
            </p>
          ) : null}
          {timing ? (
            <>
              <Button
                variant="ghost"
                size="sm"
                className="ai-dashboard__more"
                aria-expanded={showMore}
                onClick={() => setShowMore(!showMore)}
              >
                {t(showMore ? 'aiPanel.dashboard.less' : 'aiPanel.dashboard.more')}
                <TbChevronDown size={14} aria-hidden="true" />
              </Button>
              {showMore ? <RuntimeDistribution stats={stats} /> : null}
            </>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
