import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { createPortal } from 'react-dom';
import {
  TbAdjustmentsHorizontal,
  TbArrowLeft,
  TbArrowRight,
  TbChevronRight,
  TbClock,
  TbDownload,
  TbFilePlus,
  TbMap2,
  TbMessageCircle,
  TbPrinter,
  TbX,
} from 'react-icons/tb';
import { t } from '../i18n';
import {
  createNewUserGuideInvitationState,
  createNewUserGuideState,
  loadNewUserGuideState,
  saveNewUserGuideState,
  type NewUserGuideState,
  type NewUserGuideStep,
} from '../services/newUserGuide';
import { Button, IconButton } from './ui';

interface NewUserGuideProps {
  enabled: boolean;
  isWelcomeVisible: boolean;
  isLoggedIn?: boolean;
  replayRequest?: number;
  onStepChange?: (step: NewUserGuideStep) => void;
}

interface GuideStepDefinition {
  id: NewUserGuideStep;
  selector: string;
  title: string;
  description: string;
  actionLabel: string;
  activateTarget?: boolean;
  advanceOnTargetClick?: boolean;
}

interface TargetSnapshot {
  element: HTMLElement;
  rect: DOMRect;
  disabled: boolean;
  kind: 'default' | 'empty-parameters';
  settled: boolean;
}

const SPOTLIGHT_PADDING = 7;
const VIEWPORT_MARGIN = 16;
const TOOLTIP_GAP = 14;
const TOOLTIP_WIDTH = 336;
const TOOLTIP_ESTIMATED_HEIGHT = 220;
const TARGET_STABLE_FRAME_COUNT = 3;
const TARGET_STABLE_TOLERANCE_PX = 0.25;

const INVITATION_FLOW_ITEMS = [
  { label: 'newUserGuide.flowCreateProject', Icon: TbFilePlus },
  { label: 'newUserGuide.flowStartConversation', Icon: TbMessageCircle },
  { label: 'newUserGuide.flowParameters', Icon: TbAdjustmentsHorizontal },
  { label: 'newUserGuide.flowPrintCheck', Icon: TbPrinter },
  { label: 'newUserGuide.flowExport', Icon: TbDownload },
] as const;

function getGuideSteps(isWelcomeVisible: boolean, isLoggedIn: boolean): GuideStepDefinition[] {
  return [
    isWelcomeVisible
      ? {
          id: 'create-project',
          selector: '[data-testid="welcome-enter-workspace"]',
          title: t('newUserGuide.createProjectTitle'),
          description: t('newUserGuide.createProjectDescription'),
          actionLabel: t('newUserGuide.createProjectAction'),
          activateTarget: true,
          advanceOnTargetClick: true,
        }
      : {
          id: 'create-project',
          selector: '[data-testid="project-rail-header-create"]',
          title: t('newUserGuide.createProjectWorkspaceTitle'),
          description: t('newUserGuide.createProjectWorkspaceDescription'),
          actionLabel: t('newUserGuide.next'),
          advanceOnTargetClick: true,
        },
    {
      id: 'start-conversation',
      selector: '[data-testid="ai-composer"]',
      title: t('newUserGuide.startConversationTitle'),
      description: t('newUserGuide.startConversationDescription'),
      actionLabel: t('newUserGuide.next'),
    },
    {
      id: 'conversation-strength',
      selector: '[data-testid="ai-model-strength-selector"]',
      title: t('newUserGuide.conversationStrengthTitle'),
      description: t('newUserGuide.conversationStrengthDescription'),
      actionLabel: t('newUserGuide.next'),
    },
    {
      id: 'parameter-entry',
      selector: '[data-testid="preview-toggle-parameters"]',
      title: t('newUserGuide.parameterEntryTitle'),
      description: t('newUserGuide.parameterEntryDescription'),
      actionLabel: t('newUserGuide.parameterEntryAction'),
      activateTarget: true,
      advanceOnTargetClick: true,
    },
    {
      id: 'parameters',
      selector: '[data-testid="floating-parameter-panel"]',
      title: t('newUserGuide.parametersTitle'),
      description: t('newUserGuide.parametersDescription'),
      actionLabel: t('newUserGuide.next'),
    },
    {
      id: 'print-check',
      selector: '[data-testid="preview-toggle-print-check"][data-placement="toolbar"]',
      title: t('newUserGuide.printCheckTitle'),
      description: t('newUserGuide.printCheckDescription'),
      actionLabel: t('newUserGuide.printCheckAction'),
      activateTarget: true,
      advanceOnTargetClick: true,
    },
    {
      id: 'print-check-content',
      selector: '[data-testid="print-check-panel"]',
      title: t('newUserGuide.printCheckContentTitle'),
      description: t('newUserGuide.printCheckContentDescription'),
      actionLabel: t('newUserGuide.next'),
    },
    {
      id: 'export-model',
      selector: '[data-testid="export-button"]',
      title: t('newUserGuide.exportTitle'),
      description: t('newUserGuide.exportDescription'),
      actionLabel: t('newUserGuide.exportAction'),
      activateTarget: true,
      advanceOnTargetClick: true,
    },
    {
      id: 'export-confirm',
      selector: '[data-new-user-guide-target="export-confirm"]',
      title: t('newUserGuide.exportConfirmTitle'),
      description: t('newUserGuide.exportConfirmDescription'),
      actionLabel: t('newUserGuide.next'),
    },
    isLoggedIn
      ? {
          id: 'plan-credits',
          selector: '[data-testid="account-plan-credits-page"]',
          title: t('newUserGuide.planCreditsTitle'),
          description: t('newUserGuide.planCreditsDescription'),
          actionLabel: t('newUserGuide.finish'),
        }
      : {
          id: 'plan-credits',
          selector: '[data-testid="login-button"]',
          title: t('newUserGuide.planCreditsLoginTitle'),
          description: t('newUserGuide.planCreditsLoginDescription'),
          actionLabel: t('newUserGuide.planCreditsLoginAction'),
          activateTarget: true,
        },
  ];
}

function isVisibleTarget(element: HTMLElement): boolean {
  const rect = element.getBoundingClientRect();
  const style = window.getComputedStyle(element);
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    element.dataset.state !== 'closed' &&
    style.display !== 'none' &&
    style.visibility !== 'hidden'
  );
}

function findTarget(selector: string): HTMLElement | null {
  return Array.from(document.querySelectorAll<HTMLElement>(selector)).find(isVisibleTarget) ?? null;
}

function isDisabledTarget(element: HTMLElement): boolean {
  return element instanceof HTMLButtonElement ? element.disabled : false;
}

function areRectsStable(previous: DOMRect | null, next: DOMRect): boolean {
  if (!previous) return false;
  return (
    Math.abs(previous.left - next.left) <= TARGET_STABLE_TOLERANCE_PX &&
    Math.abs(previous.top - next.top) <= TARGET_STABLE_TOLERANCE_PX &&
    Math.abs(previous.width - next.width) <= TARGET_STABLE_TOLERANCE_PX &&
    Math.abs(previous.height - next.height) <= TARGET_STABLE_TOLERANCE_PX
  );
}

function hasRunningTargetMotion(element: HTMLElement): boolean {
  const parameterPanel = element.closest<HTMLElement>('[data-testid="floating-parameter-panel"]');
  const parameterContent = parameterPanel?.querySelector<HTMLElement>(
    '.floating-parameter-panel__content'
  );
  const motionElements = Array.from(
    new Set(
      [
        element,
        parameterPanel,
        parameterContent,
        element.closest<HTMLElement>('[data-testid="print-check-panel"]'),
        element.closest<HTMLElement>('.user-account-shell'),
      ].filter((candidate): candidate is HTMLElement => Boolean(candidate))
    )
  );

  return motionElements.some((candidate) => {
    const getAnimations = (candidate as HTMLElement & { getAnimations?: () => Animation[] })
      .getAnimations;
    if (!getAnimations) return false;
    return getAnimations.call(candidate).some((animation) => animation.playState === 'running');
  });
}

function getSpotlightRect(rect: DOMRect) {
  const left = Math.max(0, rect.left - SPOTLIGHT_PADDING);
  const top = Math.max(0, rect.top - SPOTLIGHT_PADDING);
  const right = Math.min(window.innerWidth, rect.right + SPOTLIGHT_PADDING);
  const bottom = Math.min(window.innerHeight, rect.bottom + SPOTLIGHT_PADDING);
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

function getTooltipStyle(rect: DOMRect): CSSProperties {
  const availableBelow = window.innerHeight - rect.bottom;
  const availableAbove = rect.top;
  const availableLeft = rect.left;
  const centeredLeft = Math.min(
    window.innerWidth - VIEWPORT_MARGIN - TOOLTIP_WIDTH,
    Math.max(VIEWPORT_MARGIN, rect.left + rect.width / 2 - TOOLTIP_WIDTH / 2)
  );

  if (availableBelow >= TOOLTIP_ESTIMATED_HEIGHT + TOOLTIP_GAP) {
    return { left: centeredLeft, top: rect.bottom + TOOLTIP_GAP };
  }

  if (availableAbove >= TOOLTIP_ESTIMATED_HEIGHT + TOOLTIP_GAP) {
    return {
      left: centeredLeft,
      top: rect.top - TOOLTIP_GAP,
      transform: 'translateY(-100%)',
    };
  }

  if (availableLeft >= TOOLTIP_WIDTH + TOOLTIP_GAP + VIEWPORT_MARGIN) {
    return {
      left: rect.left - TOOLTIP_GAP,
      top: Math.min(
        window.innerHeight - VIEWPORT_MARGIN - TOOLTIP_ESTIMATED_HEIGHT,
        Math.max(VIEWPORT_MARGIN, rect.top + rect.height / 2 - TOOLTIP_ESTIMATED_HEIGHT / 2)
      ),
      transform: 'translateX(-100%)',
    };
  }

  return {
    left: Math.min(window.innerWidth - VIEWPORT_MARGIN - TOOLTIP_WIDTH, rect.right + TOOLTIP_GAP),
    top: Math.min(
      window.innerHeight - VIEWPORT_MARGIN - TOOLTIP_ESTIMATED_HEIGHT,
      Math.max(VIEWPORT_MARGIN, rect.top + rect.height / 2 - TOOLTIP_ESTIMATED_HEIGHT / 2)
    ),
  };
}

export function NewUserGuide({
  enabled,
  isWelcomeVisible,
  isLoggedIn = false,
  replayRequest = 0,
  onStepChange,
}: NewUserGuideProps) {
  const [guideState, setGuideState] = useState<NewUserGuideState>(loadNewUserGuideState);
  const [target, setTarget] = useState<TargetSnapshot | null>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const invitationDialogRef = useRef<HTMLDivElement>(null);
  const previousReplayRequestRef = useRef(replayRequest);
  const steps = useMemo(
    () => getGuideSteps(isWelcomeVisible, isLoggedIn),
    [isLoggedIn, isWelcomeVisible]
  );
  const stepIndex = Math.max(
    0,
    steps.findIndex((candidate) => candidate.id === guideState.currentStep)
  );
  const step = steps[stepIndex];
  const invitationVisible = enabled && guideState.status === 'unseen';
  const active = enabled && guideState.status === 'active';

  const updateState = useCallback((nextState: NewUserGuideState) => {
    saveNewUserGuideState(nextState);
    setGuideState(nextState);
  }, []);

  useEffect(() => {
    if (previousReplayRequestRef.current === replayRequest) return;
    previousReplayRequestRef.current = replayRequest;
    updateState(createNewUserGuideInvitationState());
  }, [replayRequest, updateState]);

  const finish = useCallback(
    (status: 'completed' | 'skipped') => {
      updateState({ ...guideState, status });
    },
    [guideState, updateState]
  );

  const startGuide = useCallback(() => {
    updateState(createNewUserGuideState('create-project'));
  }, [updateState]);

  useEffect(() => {
    if (!invitationVisible) return;

    const previouslyFocused = document.activeElement as HTMLElement | null;
    const focusFrame = window.requestAnimationFrame(() => invitationDialogRef.current?.focus());
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        finish('skipped');
        return;
      }
      if (event.key !== 'Tab') return;

      const focusable = Array.from(
        invitationDialogRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        ) ?? []
      );
      if (focusable.length === 0) {
        event.preventDefault();
        invitationDialogRef.current?.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      window.removeEventListener('keydown', handleKeyDown);
      previouslyFocused?.focus();
    };
  }, [finish, invitationVisible]);

  const goToIndex = useCallback(
    (nextIndex: number) => {
      const nextStep = steps[nextIndex];
      if (!nextStep) {
        finish('completed');
        return;
      }
      updateState({ ...guideState, currentStep: nextStep.id });
    },
    [finish, guideState, steps, updateState]
  );

  const advance = useCallback(() => goToIndex(stepIndex + 1), [goToIndex, stepIndex]);

  const activatesTarget = Boolean(step.activateTarget || target?.kind === 'empty-parameters');
  const advancesOnTargetClick = Boolean(
    step.advanceOnTargetClick || target?.kind === 'empty-parameters'
  );

  const handlePrimaryAction = useCallback(() => {
    if (activatesTarget) {
      if (!target || target.disabled) return;
      target.element.click();
      return;
    }
    advance();
  }, [activatesTarget, advance, target]);

  useEffect(() => {
    if (!active) return;
    onStepChange?.(step.id);
  }, [active, onStepChange, step.id]);

  useLayoutEffect(() => {
    if (!active) {
      setTarget(null);
      return;
    }

    let resizeObserver: ResizeObserver | null = null;
    let observedElement: HTMLElement | null = null;
    let animationFrameId: number | null = null;
    let motionElement: HTMLElement | null = null;
    let previousMotionRect: DOMRect | null = null;
    let stableFrameCount = 0;
    let observedFrameCount = 0;
    let settledElement: HTMLElement | null = null;
    const prefersReducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const measureTarget = (): Omit<TargetSnapshot, 'settled'> | null => {
      const stepTarget = findTarget(step.selector);
      const emptyParameterState =
        step.id === 'parameters'
          ? stepTarget?.querySelector<HTMLElement>('[data-testid="customizer-empty-state"]')
          : null;
      const emptyParameterTarget =
        emptyParameterState && isVisibleTarget(emptyParameterState)
          ? Array.from(
              emptyParameterState.querySelectorAll<HTMLElement>(
                '[data-testid="customizer-refine-button"]'
              )
            ).find(isVisibleTarget)
          : null;
      const element = emptyParameterTarget ?? stepTarget;
      if (!element) {
        return null;
      }

      if (observedElement !== element) {
        resizeObserver?.disconnect();
        observedElement = element;
        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(syncTarget);
          resizeObserver.observe(element);
        }
      }

      const rect = element.getBoundingClientRect();
      const disabled = isDisabledTarget(element);
      const kind = emptyParameterTarget ? 'empty-parameters' : 'default';
      return { element, rect, disabled, kind };
    };

    const commitTarget = (snapshot: Omit<TargetSnapshot, 'settled'> | null, settled: boolean) => {
      if (!snapshot) {
        setTarget(null);
        return;
      }

      const { element, rect, disabled, kind } = snapshot;
      setTarget((current) => {
        if (
          current?.element === element &&
          current.disabled === disabled &&
          current.kind === kind &&
          current.settled === settled &&
          current.rect.left === rect.left &&
          current.rect.top === rect.top &&
          current.rect.width === rect.width &&
          current.rect.height === rect.height
        ) {
          return current;
        }
        return { element, rect, disabled, kind, settled };
      });
    };

    const scheduleMotionTracking = () => {
      if (animationFrameId !== null) return;
      animationFrameId = window.requestAnimationFrame(trackMotionUntilStable);
    };

    function trackMotionUntilStable() {
      animationFrameId = null;
      const snapshot = measureTarget();
      if (!snapshot) {
        motionElement = null;
        previousMotionRect = null;
        stableFrameCount = 0;
        observedFrameCount = 0;
        commitTarget(null, false);
        return;
      }

      if (motionElement !== snapshot.element) {
        motionElement = snapshot.element;
        previousMotionRect = null;
        stableFrameCount = 0;
        observedFrameCount = 0;
        commitTarget(snapshot, false);
      }

      observedFrameCount += 1;
      stableFrameCount = areRectsStable(previousMotionRect, snapshot.rect)
        ? stableFrameCount + 1
        : 0;
      previousMotionRect = snapshot.rect;

      const settled =
        prefersReducedMotion ||
        (!hasRunningTargetMotion(snapshot.element) &&
          observedFrameCount >= TARGET_STABLE_FRAME_COUNT &&
          stableFrameCount >= TARGET_STABLE_FRAME_COUNT);

      if (settled) {
        settledElement = snapshot.element;
        commitTarget(snapshot, true);
        return;
      }
      scheduleMotionTracking();
    }

    const syncTarget = () => {
      const snapshot = measureTarget();
      if (!snapshot) {
        commitTarget(null, false);
        return;
      }

      const needsMotionTracking =
        (step.id === 'parameters' ||
          step.id === 'print-check-content' ||
          step.id === 'plan-credits') &&
        !prefersReducedMotion &&
        settledElement !== snapshot.element;
      commitTarget(snapshot, !needsMotionTracking);
      if (needsMotionTracking) scheduleMotionTracking();
    };

    syncTarget();
    const mutationObserver = new MutationObserver(syncTarget);
    mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'disabled', 'data-state'],
    });
    window.addEventListener('resize', syncTarget);
    window.addEventListener('scroll', syncTarget, true);

    return () => {
      mutationObserver.disconnect();
      resizeObserver?.disconnect();
      if (animationFrameId !== null) window.cancelAnimationFrame(animationFrameId);
      window.removeEventListener('resize', syncTarget);
      window.removeEventListener('scroll', syncTarget, true);
    };
  }, [active, step.id, step.selector]);

  useEffect(() => {
    if (!active || !advancesOnTargetClick) return;

    const handleTargetClick = (event: MouseEvent) => {
      if (!target?.element.contains(event.target as Node)) return;
      advance();
    };

    document.addEventListener('click', handleTargetClick, true);
    return () => document.removeEventListener('click', handleTargetClick, true);
  }, [active, advance, advancesOnTargetClick, target]);

  useEffect(() => {
    if (!active) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      finish('skipped');
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [active, finish]);

  useEffect(() => {
    if (target) tooltipRef.current?.focus();
  }, [step.id, target]);

  if (invitationVisible && typeof document !== 'undefined') {
    return createPortal(
      <div
        className="new-user-guide-invitation-backdrop fixed inset-0 z-[300] flex items-center justify-center px-4 py-8"
        style={{ backgroundColor: 'rgba(0, 0, 0, 0.56)' }}
        data-testid="new-user-guide-invitation-backdrop"
      >
        <div
          ref={invitationDialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="new-user-guide-invitation-label new-user-guide-invitation-heading"
          aria-describedby="new-user-guide-invitation-description"
          tabIndex={-1}
          className="new-user-guide-invitation w-full max-w-[620px] overflow-hidden border shadow-2xl outline-none"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-primary)',
            borderRadius: 'var(--radius-xl)',
            color: 'var(--text-primary)',
          }}
          data-testid="new-user-guide-invitation"
        >
          <header
            className="flex items-center gap-2.5 px-5 py-4"
            style={{ borderBottom: '1px solid var(--border-subtle)' }}
          >
            <TbMap2 aria-hidden size={17} style={{ color: 'var(--accent-primary)' }} />
            <h2 id="new-user-guide-invitation-label" className="text-sm font-semibold">
              {t('newUserGuide.invitationLabel')}
            </h2>
          </header>

          <div className="px-6 py-5">
            <h3 id="new-user-guide-invitation-heading" className="text-lg font-semibold">
              {t('newUserGuide.invitationHeading')}
            </h3>
            <p
              id="new-user-guide-invitation-description"
              className="mt-1.5 text-sm leading-6"
              style={{ color: 'var(--text-secondary)' }}
            >
              {t('newUserGuide.invitationDescription')}
            </p>

            <div
              className="mt-6 flex items-start"
              aria-label={t('newUserGuide.invitationFlowLabel')}
              data-testid="new-user-guide-invitation-flow"
            >
              {INVITATION_FLOW_ITEMS.map(({ label, Icon }, index) => (
                <div key={label} className="contents">
                  <div className="flex min-w-0 flex-1 flex-col items-center gap-2 text-center">
                    <Icon aria-hidden size={19} style={{ color: 'var(--text-secondary)' }} />
                    <span
                      className="whitespace-nowrap text-xs"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {t(label)}
                    </span>
                  </div>
                  {index < INVITATION_FLOW_ITEMS.length - 1 ? (
                    <TbChevronRight
                      aria-hidden
                      className="mt-0.5 shrink-0"
                      size={15}
                      style={{ color: 'var(--text-tertiary)' }}
                    />
                  ) : null}
                </div>
              ))}
            </div>

            <div
              className="mt-6 flex items-center gap-1.5 text-xs"
              style={{ color: 'var(--text-tertiary)' }}
            >
              <TbClock aria-hidden size={14} />
              <span>{t('newUserGuide.invitationDuration')}</span>
            </div>
          </div>

          <footer
            className="flex items-center justify-end gap-2 px-5 py-4"
            style={{ borderTop: '1px solid var(--border-subtle)' }}
          >
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => finish('skipped')}
              data-testid="new-user-guide-invitation-skip"
            >
              {t('newUserGuide.invitationSkip')}
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={startGuide}
              data-testid="new-user-guide-invitation-start"
            >
              {t('newUserGuide.invitationStart')}
            </Button>
          </footer>
        </div>
      </div>,
      document.body
    );
  }

  if (!active || !target?.settled || typeof document === 'undefined') return null;

  const isEmptyParameterStep = step.id === 'parameters' && target.kind === 'empty-parameters';
  const title = isEmptyParameterStep ? t('newUserGuide.parametersEmptyTitle') : step.title;
  const description = isEmptyParameterStep
    ? t('newUserGuide.parametersEmptyDescription')
    : step.description;
  const actionLabel = isEmptyParameterStep
    ? t('newUserGuide.parametersEmptyAction')
    : step.actionLabel;

  const spotlight = getSpotlightRect(target.rect);
  const scrimStyle: CSSProperties = {
    position: 'fixed',
    zIndex: 300,
    backgroundColor: 'rgba(18, 20, 17, 0.64)',
    pointerEvents: 'auto',
  };
  const tooltipStyle = getTooltipStyle(target.rect);

  return createPortal(
    <div data-testid="new-user-guide" data-step={step.id}>
      <div aria-hidden style={{ ...scrimStyle, inset: `0 0 auto 0`, height: spotlight.top }} />
      <div
        aria-hidden
        style={{
          ...scrimStyle,
          left: 0,
          top: spotlight.top,
          width: spotlight.left,
          height: spotlight.height,
        }}
      />
      <div
        aria-hidden
        style={{
          ...scrimStyle,
          left: spotlight.right,
          right: 0,
          top: spotlight.top,
          height: spotlight.height,
        }}
      />
      <div aria-hidden style={{ ...scrimStyle, inset: `${spotlight.bottom}px 0 0 0` }} />

      <div
        aria-hidden
        data-testid="new-user-guide-spotlight"
        className="pointer-events-none fixed"
        style={{
          zIndex: 301,
          left: spotlight.left,
          top: spotlight.top,
          width: spotlight.width,
          height: spotlight.height,
          border: '2px solid var(--accent-primary)',
          borderRadius: 'var(--radius-xl)',
          boxShadow:
            '0 0 0 3px color-mix(in srgb, var(--accent-primary) 22%, transparent), 0 10px 32px rgba(0, 0, 0, 0.24)',
          transition:
            'left 180ms ease-out, top 180ms ease-out, width 180ms ease-out, height 180ms ease-out',
        }}
      />

      <div
        ref={tooltipRef}
        role="dialog"
        aria-modal="false"
        aria-labelledby="new-user-guide-title"
        aria-describedby="new-user-guide-description"
        tabIndex={-1}
        data-testid="new-user-guide-card"
        className="fixed overflow-hidden border shadow-2xl outline-none"
        style={{
          zIndex: 302,
          width: TOOLTIP_WIDTH,
          maxWidth: `calc(100vw - ${VIEWPORT_MARGIN * 2}px)`,
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-primary)',
          borderRadius: 'var(--radius-xl)',
          color: 'var(--text-primary)',
          ...tooltipStyle,
        }}
      >
        <div className="flex items-center justify-between px-4 pt-3">
          <span
            className="text-[11px] font-semibold tracking-[0.12em]"
            style={{ color: 'var(--text-tertiary)' }}
          >
            {t('newUserGuide.progress', { current: stepIndex + 1, total: steps.length })}
          </span>
          <IconButton
            size="sm"
            variant="default"
            onClick={() => finish('skipped')}
            aria-label={t('newUserGuide.skip')}
            title={t('newUserGuide.skip')}
          >
            <TbX size={15} />
          </IconButton>
        </div>

        <div className="px-4 pb-4 pt-2">
          <h2 id="new-user-guide-title" className="text-base font-semibold">
            {title}
          </h2>
          <p
            id="new-user-guide-description"
            className="mt-1.5 text-sm leading-6"
            style={{ color: 'var(--text-secondary)' }}
          >
            {description}
          </p>

          <div className="mt-4 flex items-center justify-between gap-3">
            <Button type="button" variant="ghost" size="sm" onClick={() => finish('skipped')}>
              {t('newUserGuide.skip')}
            </Button>
            <div className="flex items-center gap-2">
              {stepIndex > 0 ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="gap-1.5"
                  onClick={() => goToIndex(stepIndex - 1)}
                >
                  <TbArrowLeft size={14} />
                  {t('newUserGuide.back')}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="primary"
                size="sm"
                className="gap-1.5"
                disabled={Boolean(activatesTarget && target.disabled)}
                onClick={handlePrimaryAction}
                data-testid="new-user-guide-primary"
              >
                {actionLabel}
                <TbArrowRight size={14} />
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
