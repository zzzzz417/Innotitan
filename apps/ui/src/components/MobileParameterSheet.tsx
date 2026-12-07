import {
  useCallback,
  useEffect,
  useRef,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { useWorkspace } from '../contexts/WorkspaceContext';
import { CustomizerPanelContent } from './panels/PanelComponents';
import { Button } from './ui';
import { useMobileWebBackLayer } from '../hooks/useMobileWebBackNavigation';
import { hasMobileTouchMoved } from '../utils/mobileTouchIntent';

const PARAMETER_ACTIVATION_SELECTOR =
  'button, input, textarea, select, a, [role="button"], [role="checkbox"], [role="combobox"], [role="slider"]';

interface ParameterTouchGesture {
  pointerId: number;
  startX: number;
  startY: number;
  moved: boolean;
  initiallyFocused: Element | null;
  activationTarget: HTMLElement | null;
}

function findActivationTarget(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element
    ? target.closest<HTMLElement>(PARAMETER_ACTIVATION_SELECTOR)
    : null;
}

/** Phone-only parameter surface. Desktop keeps the movable floating parameter panel. */
export function MobileParameterSheet() {
  const { isParameterPanelOpen, closeParameterPanel } = useWorkspace();
  const sheetRef = useRef<HTMLElement | null>(null);
  const touchGestureRef = useRef<ParameterTouchGesture | null>(null);
  const suppressedActivationRef = useRef<HTMLElement | null>(null);
  useMobileWebBackLayer(isParameterPanelOpen, closeParameterPanel);

  useEffect(() => {
    if (!isParameterPanelOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeParameterPanel();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [closeParameterPanel, isParameterPanelOpen]);

  const blurNewlyFocusedControl = useCallback((gesture: ParameterTouchGesture) => {
    const activeElement = document.activeElement;
    if (
      activeElement instanceof HTMLElement &&
      activeElement !== gesture.initiallyFocused &&
      sheetRef.current?.contains(activeElement)
    ) {
      activeElement.blur();
    }
  }, []);

  const handlePointerDownCapture = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType !== 'touch' || event.isPrimary === false) return;

    // A new finger-down is an intentional new gesture, so it must not inherit suppression from
    // the synthetic click belonging to the previous scroll.
    suppressedActivationRef.current = null;
    touchGestureRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
      initiallyFocused: document.activeElement,
      activationTarget: findActivationTarget(event.target),
    };
  }, []);

  const handlePointerMoveCapture = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const gesture = touchGestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;

      if (
        !gesture.moved &&
        hasMobileTouchMoved(gesture.startX, gesture.startY, event.clientX, event.clientY)
      ) {
        gesture.moved = true;
        suppressedActivationRef.current = gesture.activationTarget;
        blurNewlyFocusedControl(gesture);
      }
    },
    [blurNewlyFocusedControl]
  );

  const finishTouchGesture = useCallback(
    (event: ReactPointerEvent<HTMLElement>, cancelled = false) => {
      const gesture = touchGestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;

      if (gesture.moved) {
        blurNewlyFocusedControl(gesture);
        if (!cancelled) {
          // Prevent the compatibility click generated after a drag. Pointer movement remains
          // untouched, so the sheet keeps native momentum scrolling.
          event.preventDefault();
        }
      }

      if (cancelled) {
        suppressedActivationRef.current = null;
      }
      touchGestureRef.current = null;
    },
    [blurNewlyFocusedControl]
  );

  const handleClickCapture = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    const suppressedTarget = suppressedActivationRef.current;
    if (!suppressedTarget) return;

    const clickTarget = event.target;
    if (clickTarget instanceof Node && suppressedTarget.contains(clickTarget)) {
      event.preventDefault();
      event.stopPropagation();
    }
    suppressedActivationRef.current = null;
  }, []);

  if (!isParameterPanelOpen) return null;

  return createPortal(
    <div className="mobile-parameter-sheet-layer" data-testid="mobile-parameter-sheet-layer">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="mobile-parameter-sheet__backdrop"
        aria-label="收起参数"
        onClick={closeParameterPanel}
      />
      <aside
        ref={sheetRef}
        className="mobile-parameter-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="参数"
        data-testid="mobile-parameter-sheet"
        onPointerDownCapture={handlePointerDownCapture}
        onPointerMoveCapture={handlePointerMoveCapture}
        onPointerUpCapture={finishTouchGesture}
        onPointerCancelCapture={(event) => finishTouchGesture(event, true)}
        onClickCapture={handleClickCapture}
      >
        <CustomizerPanelContent
          presentation="floating"
          onClose={closeParameterPanel}
          floatingDragHandleProps={{ className: 'mobile-parameter-sheet__heading' }}
        />
      </aside>
    </div>,
    document.body
  );
}
