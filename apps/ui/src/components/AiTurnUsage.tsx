import { t } from '../i18n';
import type { AiTurnTokenUsage } from '../types/aiChat';

const formatCount = (value: number) => value.toLocaleString();

/** Developer readout of the tokens one turn spent, shown under its final reply. */
export function AiTurnUsage({ usage }: { usage: AiTurnTokenUsage }) {
  const parts = [
    t('aiPanel.turnUsage.input', { count: formatCount(usage.inputTokens) }) +
      (usage.cachedInputTokens > 0
        ? t('aiPanel.turnUsage.cached', { count: formatCount(usage.cachedInputTokens) })
        : ''),
    t('aiPanel.turnUsage.output', { count: formatCount(usage.outputTokens) }) +
      (usage.reasoningTokens > 0
        ? t('aiPanel.turnUsage.reasoning', { count: formatCount(usage.reasoningTokens) })
        : ''),
    t('aiPanel.turnUsage.total', {
      count: formatCount(usage.inputTokens + usage.outputTokens),
    }),
    t('aiPanel.turnUsage.steps', { count: usage.steps }),
  ];
  if (usage.unreportedSteps > 0)
    parts.push(t('aiPanel.turnUsage.unreported', { count: usage.unreportedSteps }));

  return (
    <div
      className="ai-turn-usage mt-0.5 text-xs tabular-nums"
      style={{ color: 'var(--text-tertiary)' }}
      data-testid="ai-turn-usage"
    >
      <span className="mr-1.5" style={{ color: 'var(--text-secondary)' }}>
        {t('aiPanel.turnUsage.label')}
      </span>
      {parts.map((part, index) => (
        // Break between figures, never inside one such as “输出 1,842（推理 940）”.
        <span key={index} className="whitespace-nowrap">
          {index > 0 ? ' · ' : ''}
          {part}
        </span>
      ))}
    </div>
  );
}
