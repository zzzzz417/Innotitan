import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { TbCheck, TbChevronLeft, TbChevronRight, TbMessageQuestion } from 'react-icons/tb';
import { Button, IconButton } from './ui';
import { t } from '../i18n';
import {
  buildAskUserAnswers,
  parseAskUserResult,
  readAskUserQuestions,
  submitAskUserAnswers,
  useAskUserRequest,
  type AskUserAnswer,
  type AskUserQuestion,
  type AskUserSelection,
} from '../utils/aiAskUser';
import type { WorkTool } from '../utils/workProcess';

const OPTION_KEYS = ['A', 'B', 'C', 'D'];

function AskUserForm({
  toolCallId,
  questions,
}: {
  toolCallId: string;
  questions: AskUserQuestion[];
}) {
  const [index, setIndex] = useState(0);
  const [selections, setSelections] = useState<Array<AskUserSelection | undefined>>([]);
  const [submitting, setSubmitting] = useState(false);
  const formRef = useRef<HTMLDivElement>(null);
  const customInputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const question = questions[index]!;
  const selection = selections[index];
  const isLast = index === questions.length - 1;
  const choiceCount = question.options.length + (question.allowCustom ? 1 : 0);
  const customSelected = selection?.kind === 'custom';
  const canContinue =
    selection !== undefined &&
    selection.kind !== 'skipped' &&
    (selection.kind !== 'custom' || selection.text.trim().length > 0);

  useEffect(() => {
    if (customSelected) customInputRef.current?.focus();
  }, [customSelected, index]);

  // The turn is waiting on this card: bring it into view and put the keyboard on its first choice.
  useEffect(() => {
    const form = formRef.current;
    form?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    form?.querySelector<HTMLButtonElement>('[role="radio"]')?.focus({ preventScroll: true });
  }, []);

  const select = (next: AskUserSelection) =>
    setSelections((current) => {
      const copy = [...current];
      copy[index] = next;
      return copy;
    });

  const submit = (final: Array<AskUserSelection | undefined>) => {
    if (submitting) return;
    setSubmitting(true);
    if (!submitAskUserAnswers(toolCallId, buildAskUserAnswers(questions, final))) {
      setSubmitting(false);
    }
  };

  const advance = (final = selections) => {
    if (isLast) {
      submit(final);
      return;
    }
    setIndex(index + 1);
    requestAnimationFrame(() =>
      formRef.current?.querySelector<HTMLButtonElement>('[role="radio"]')?.focus()
    );
  };

  const skip = () => {
    const next = [...selections];
    next[index] = { kind: 'skipped' };
    setSelections(next);
    advance(next);
  };

  const chooseByNumber = (number: number) => {
    if (number < 1 || number > choiceCount) return;
    if (number <= question.options.length) select({ kind: 'option', index: number - 1 });
    else select({ kind: 'custom', text: customSelected ? selection.text : '' });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const inCustomInput = event.target === customInputRef.current;
    if (!inCustomInput && /^[1-9]$/.test(event.key)) {
      event.preventDefault();
      chooseByNumber(Number(event.key));
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && canContinue) {
      event.preventDefault();
      advance();
    }
  };

  return (
    <div
      ref={formRef}
      className="ai-ask"
      role="group"
      aria-labelledby={titleId}
      onKeyDown={handleKeyDown}
      data-testid="ai-ask-user-card"
    >
      <div className="ai-ask__header">
        <TbMessageQuestion className="ai-ask__icon" size={16} aria-hidden="true" />
        <span className="ai-ask__title" id={titleId}>
          {question.header}
        </span>
        {questions.length > 1 ? (
          <div className="ai-ask__pager">
            <IconButton
              size="sm"
              type="button"
              onClick={() => setIndex(index - 1)}
              disabled={index === 0}
              aria-label={t('aiPanel.ask.previous')}
            >
              <TbChevronLeft size={14} aria-hidden="true" />
            </IconButton>
            <span className="tabular-nums">
              {index + 1}/{questions.length}
            </span>
            <IconButton
              size="sm"
              type="button"
              onClick={() => setIndex(index + 1)}
              disabled={isLast || selection === undefined}
              aria-label={t('aiPanel.ask.next')}
            >
              <TbChevronRight size={14} aria-hidden="true" />
            </IconButton>
          </div>
        ) : null}
      </div>
      {questions.length > 1 ? (
        <div className="ai-ask__dots" aria-hidden="true">
          {questions.map((item, dotIndex) => (
            <span
              key={`${item.header}-${dotIndex}`}
              className={
                dotIndex === index ? 'is-current' : selections[dotIndex] ? 'is-answered' : ''
              }
            />
          ))}
        </div>
      ) : null}
      <p className="ai-ask__question">{question.question}</p>
      <div className="ai-ask__options" role="radiogroup" aria-label={question.header}>
        {/* eslint-disable no-restricted-syntax -- radio option cards use a two-row grid (key, label, badge, description) with checked styling from CSS; <Button>'s inline variant colors and hover mutations would override the selected state */}
        {question.options.map((option, optionIndex) => {
          const checked = selection?.kind === 'option' && selection.index === optionIndex;
          return (
            <button
              key={`${index}-${optionIndex}`}
              type="button"
              role="radio"
              aria-checked={checked}
              className="ai-ask__option"
              onClick={() => select({ kind: 'option', index: optionIndex })}
              data-testid="ai-ask-user-option"
            >
              <span className="ai-ask__key" aria-hidden="true">
                {OPTION_KEYS[optionIndex]}
              </span>
              <span className="ai-ask__label">{option.label}</span>
              {option.recommended ? (
                <span className="ai-ask__recommended">{t('aiPanel.ask.recommended')}</span>
              ) : (
                <span />
              )}
              {option.description ? (
                <span className="ai-ask__description">{option.description}</span>
              ) : null}
            </button>
          );
        })}
        {question.allowCustom ? (
          <button
            type="button"
            role="radio"
            aria-checked={customSelected}
            className="ai-ask__option"
            onClick={() => select({ kind: 'custom', text: customSelected ? selection.text : '' })}
          >
            <span className="ai-ask__key" aria-hidden="true">
              {OPTION_KEYS[question.options.length]}
            </span>
            <span className="ai-ask__label">{t('aiPanel.ask.custom')}</span>
            <span />
            <span className="ai-ask__description">{t('aiPanel.ask.customDescription')}</span>
          </button>
        ) : null}
        {/* eslint-enable no-restricted-syntax */}
      </div>
      {customSelected ? (
        <input
          ref={customInputRef}
          type="text"
          className="ai-ask__custom"
          value={selection.text}
          maxLength={200}
          placeholder={t('aiPanel.ask.customPlaceholder')}
          aria-label={t('aiPanel.ask.customPlaceholder')}
          onChange={(event) => select({ kind: 'custom', text: event.target.value })}
        />
      ) : null}
      <div className="ai-ask__footer">
        <span className="ai-ask__hint">{t('aiPanel.ask.hint', { count: choiceCount })}</span>
        <Button type="button" size="sm" variant="ghost" onClick={skip} disabled={submitting}>
          {t('aiPanel.ask.skip')}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="primary"
          onClick={() => advance()}
          disabled={!canContinue || submitting}
          data-testid="ai-ask-user-continue"
        >
          {isLast ? t('aiPanel.ask.submit') : t('aiPanel.ask.continue')}
        </Button>
      </div>
    </div>
  );
}

function answerText(answer: AskUserAnswer): string {
  if (answer.source === 'skipped') return t('aiPanel.ask.skippedAnswer');
  if (answer.source === 'recommended-default')
    return `${answer.answer}（${t('aiPanel.ask.defaulted')}）`;
  return answer.answer;
}

function AskUserSummary({ answers }: { answers: AskUserAnswer[] }) {
  return (
    <div className="ai-card ai-ask-summary" data-testid="ai-ask-user-summary">
      <div className="ai-card__header">
        <TbCheck className="ai-card__icon" size={15} aria-hidden="true" />
        <span className="ai-card__title">
          {t('aiPanel.ask.answeredTitle', { count: answers.length })}
        </span>
      </div>
      <dl className="ai-ask-summary__list">
        {answers.map((answer, index) => (
          <div key={`${answer.header}-${index}`}>
            <dt>{answer.header}</dt>
            <dd className={answer.source === 'skipped' ? 'is-muted' : undefined}>
              {answerText(answer)}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function AiAskUserCard({ tool, live = true }: { tool: WorkTool; live?: boolean }) {
  const request = useAskUserRequest(tool.state === 'pending' ? tool.toolCallId : undefined);

  // A pending call restored after a reload has nobody waiting for it: show it as unanswered.
  if (tool.state === 'pending' && (request || live)) {
    if (request) {
      return <AskUserForm toolCallId={request.toolCallId} questions={request.questions} />;
    }
    return (
      <div className="ai-ask is-preparing" role="status">
        <TbMessageQuestion className="ai-ask__icon" size={16} aria-hidden="true" />
        <span className="ai-ask__hint">{t('aiPanel.ask.preparing')}</span>
      </div>
    );
  }

  const result = tool.state === 'completed' ? parseAskUserResult(tool.result) : null;
  if (result?.status === 'answered' && result.answers.length > 0) {
    return <AskUserSummary answers={result.answers} />;
  }
  const questions = readAskUserQuestions(tool.args);
  return (
    <div className="ai-card ai-ask-summary is-unanswered" data-testid="ai-ask-user-unanswered">
      <div className="ai-card__header">
        <TbMessageQuestion className="ai-card__icon" size={15} aria-hidden="true" />
        <span className="ai-card__title">{t('aiPanel.ask.unanswered')}</span>
      </div>
      {questions.length > 0 ? (
        <ul className="ai-ask-summary__questions">
          {questions.map((question, index) => (
            <li key={`${question.header}-${index}`}>{question.question}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
