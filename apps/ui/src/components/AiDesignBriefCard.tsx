import { useState } from 'react';
import { TbTarget } from 'react-icons/tb';
import { Button } from './ui';
import { t } from '../i18n';
import { designStateFromToolResult, type AiDesignState } from '../utils/aiDesignState';
import type { WorkTool } from '../utils/workProcess';

const VISIBLE_PARAMETERS = 6;
const VISIBLE_ASSUMPTIONS = 3;

type ParameterSource = AiDesignState['parameters'][number]['source'];

const SOURCE_LABEL_KEYS = {
  user: 'aiPanel.brief.source.user',
  'reference-image': 'aiPanel.brief.source.referenceImage',
  assumed: 'aiPanel.brief.source.assumed',
  derived: 'aiPanel.brief.source.derived',
} as const satisfies Record<ParameterSource, Parameters<typeof t>[0]>;

/** The requirement summary from the turn's first design-state record. */
export function AiDesignBriefCard({ tool }: { tool: WorkTool }) {
  const [showAll, setShowAll] = useState(false);
  const state = designStateFromToolResult(tool.result);
  if (!state) return null;

  const parameters = showAll ? state.parameters : state.parameters.slice(0, VISIBLE_PARAMETERS);
  const hiddenParameters = state.parameters.length - VISIBLE_PARAMETERS;
  const assumptions = state.assumptions.slice(0, VISIBLE_ASSUMPTIONS);
  const openQuestions = state.unresolvedQuestions.length;

  return (
    <article className="ai-card ai-brief" data-testid="ai-design-brief">
      <div className="ai-card__header">
        <TbTarget className="ai-card__icon" size={15} aria-hidden="true" />
        <span className="ai-card__title">{t('aiPanel.brief.title')}</span>
        <span className="ai-card__meta">
          {t('aiPanel.brief.meta', {
            params: state.parameters.length,
            assumptions: state.assumptions.length,
          })}
        </span>
      </div>
      {state.objective ? <p className="ai-brief__objective">{state.objective}</p> : null}
      {parameters.length > 0 ? (
        <dl className="ai-brief__params">
          {parameters.map((parameter, index) => (
            <div key={`${parameter.name}-${index}`} className="ai-brief__param">
              <dt>{parameter.name}</dt>
              <dd className="ai-brief__value">
                {parameter.value}
                {parameter.unit ? ` ${parameter.unit}` : ''}
              </dd>
              <dd>
                <span className={`ai-brief__source is-${parameter.source}`}>
                  {t(SOURCE_LABEL_KEYS[parameter.source])}
                </span>
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {hiddenParameters > 0 ? (
        <Button
          variant="ghost"
          size="sm"
          className="ai-card__link"
          onClick={() => setShowAll(!showAll)}
          aria-expanded={showAll}
        >
          {showAll
            ? t('aiPanel.brief.showLess')
            : t('aiPanel.brief.showAll', { count: state.parameters.length })}
        </Button>
      ) : null}
      {assumptions.length > 0 ? (
        <div className="ai-brief__section">
          <div className="ai-brief__section-title">{t('aiPanel.brief.assumptions')}</div>
          <ul className="ai-brief__list">
            {assumptions.map((assumption, index) => (
              <li key={`${assumption}-${index}`}>{assumption}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {openQuestions > 0 ? (
        <span className="ai-brief__open">
          {t('aiPanel.brief.openQuestions', { count: openQuestions })}
        </span>
      ) : null}
    </article>
  );
}
