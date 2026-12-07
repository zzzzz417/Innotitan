import { useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { hasMobileTouchMoved, isMobileTouchMovementVertical } from '../../utils/mobileTouchIntent';

interface RangeSliderProps {
  id?: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  onChange: (value: number) => void;
  'aria-label'?: string;
  'aria-describedby'?: string;
  'aria-valuetext'?: string;
  disabled?: boolean;
  className?: string;
  'data-testid'?: string;
}

interface RangeTouchGesture {
  pointerId: number;
  startX: number;
  startY: number;
  startValue: number;
  pendingValue: number | null;
  isVerticalScroll: boolean;
}

export function RangeSlider({
  id,
  min,
  max,
  step = 1,
  value,
  onChange,
  'aria-label': ariaLabel,
  'aria-describedby': ariaDescribedBy,
  'aria-valuetext': ariaValueText,
  disabled = false,
  className = '',
  'data-testid': testId,
}: RangeSliderProps) {
  const touchGestureRef = useRef<RangeTouchGesture | null>(null);
  const fillPercent = max > min ? ((value - min) / (max - min)) * 100 : 0;

  const handlePointerDown = (event: ReactPointerEvent<HTMLInputElement>) => {
    if (event.pointerType !== 'touch' || event.isPrimary === false) return;
    touchGestureRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startValue: value,
      pendingValue: null,
      isVerticalScroll: false,
    };
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLInputElement>) => {
    const gesture = touchGestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId || gesture.isVerticalScroll) return;

    if (
      hasMobileTouchMoved(gesture.startX, gesture.startY, event.clientX, event.clientY) &&
      isMobileTouchMovementVertical(gesture.startX, gesture.startY, event.clientX, event.clientY)
    ) {
      gesture.isVerticalScroll = true;
    }
  };

  const finishTouchGesture = (event: ReactPointerEvent<HTMLInputElement>, cancelled = false) => {
    const gesture = touchGestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;

    if (cancelled || gesture.isVerticalScroll) {
      event.currentTarget.value = String(gesture.startValue);
    } else if (gesture.pendingValue !== null) {
      onChange(gesture.pendingValue);
    }
    touchGestureRef.current = null;
  };

  const handleChange = (nextValue: number) => {
    const gesture = touchGestureRef.current;
    if (gesture) {
      gesture.pendingValue = nextValue;
      return;
    }
    onChange(nextValue);
  };

  return (
    <input
      id={id}
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(event) => handleChange(Number(event.target.value))}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishTouchGesture}
      onPointerCancel={(event) => finishTouchGesture(event, true)}
      aria-label={ariaLabel}
      aria-describedby={ariaDescribedBy}
      aria-valuetext={ariaValueText}
      disabled={disabled}
      data-testid={testId}
      className={`h-1.5 touch-pan-y rounded-full appearance-none cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
      style={{
        background: `linear-gradient(to right, var(--accent-primary) 0%, var(--accent-primary) ${fillPercent}%, color-mix(in srgb, var(--bg-tertiary) 80%, var(--border-primary)) ${fillPercent}%, color-mix(in srgb, var(--bg-tertiary) 80%, var(--border-primary)) 100%)`,
      }}
    />
  );
}
