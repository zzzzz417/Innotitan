import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { Button } from '../../ui';

export type MoveDimensionAxis = 'x' | 'y' | 'z';

export type MoveDimensionLine = {
  axis: MoveDimensionAxis;
  value: number;
  label: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  labelX: number;
  labelY: number;
};

export type MoveDimensionGuide = {
  axis: MoveDimensionAxis;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
};

export type MoveDimensionOverlayData = {
  width: number;
  height: number;
  lines: MoveDimensionLine[];
  guides: MoveDimensionGuide[];
};

export function MoveDimensionOverlay({
  overlay,
  active,
  onCommit,
}: {
  overlay: MoveDimensionOverlayData;
  active: boolean;
  onCommit: (axis: MoveDimensionAxis, value: string) => void;
}) {
  const [editing, setEditing] = useState<{ axis: MoveDimensionAxis; value: string } | null>(null);
  const nextEditingAxisRef = useRef<MoveDimensionAxis | null>(null);
  const cancelEditRef = useRef(false);

  useEffect(() => {
    if (active) {
      setEditing(null);
    }
  }, [active]);

  const stopPointerPropagation = (event: PointerEvent<HTMLElement>) => {
    event.stopPropagation();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      event.currentTarget.blur();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      cancelEditRef.current = true;
      event.currentTarget.blur();
    } else if (event.key === 'Tab' && overlay.lines.length > 1) {
      event.preventDefault();
      const currentIndex = overlay.lines.findIndex((line) => line.axis === editing?.axis);
      const direction = event.shiftKey ? -1 : 1;
      const nextIndex = (currentIndex + direction + overlay.lines.length) % overlay.lines.length;
      nextEditingAxisRef.current = overlay.lines[nextIndex].axis;
      event.currentTarget.blur();
    }
  };

  const styleForLine = (line: MoveDimensionOverlayData['lines'][number]) =>
    ({
      '--overlay-x': `${line.labelX}px`,
      '--overlay-y': `${line.labelY}px`,
    }) as CSSProperties;

  return (
    <div
      className={`workbench-move-dimension-overlay ${active ? 'active' : 'settled'}`}
      aria-label="Movement dimensions"
    >
      <svg
        className="workbench-move-guides"
        viewBox={`0 0 ${overlay.width} ${overlay.height}`}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        {overlay.guides.map((guide, idx) => (
          <line
            key={`move-guide-${idx}`}
            className="workbench-move-guide-line"
            x1={guide.x1}
            y1={guide.y1}
            x2={guide.x2}
            y2={guide.y2}
          />
        ))}
        {overlay.lines.map((line, idx) => (
          <line
            key={`move-line-${idx}`}
            className="workbench-move-dim-line"
            x1={line.x1}
            y1={line.y1}
            x2={line.x2}
            y2={line.y2}
          />
        ))}
      </svg>

      {overlay.lines.map((line) => {
        if (editing?.axis === line.axis) {
          return (
            <input
              key={`edit-${line.axis}`}
              className="workbench-dimension-input workbench-move-dimension-input"
              aria-label={`${line.axis.toUpperCase()} movement`}
              value={editing.value}
              autoFocus
              inputMode="decimal"
              spellCheck={false}
              style={styleForLine(line)}
              onChange={(event) => setEditing({ axis: line.axis, value: event.target.value })}
              onBlur={() => {
                const nextAxis = nextEditingAxisRef.current;
                nextEditingAxisRef.current = null;
                if (!cancelEditRef.current) {
                  onCommit(line.axis, editing.value);
                }
                cancelEditRef.current = false;
                const nextLine = nextAxis
                  ? overlay.lines.find((candidate) => candidate.axis === nextAxis)
                  : null;
                setEditing(nextLine ? { axis: nextLine.axis, value: nextLine.label } : null);
              }}
              onKeyDown={handleKeyDown}
              onPointerDown={stopPointerPropagation}
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
            />
          );
        }

        return active ? (
          <span
            key={line.axis}
            className="workbench-dimension-label workbench-move-dimension-value"
            style={styleForLine(line)}
          >
            {line.label}
          </span>
        ) : (
          <Button
            key={line.axis}
            className="workbench-dimension-label workbench-move-dimension-value"
            type="button"
            aria-label={`${line.axis.toUpperCase()} movement`}
            style={styleForLine(line)}
            onClick={() => setEditing({ axis: line.axis, value: line.label })}
            onPointerDown={stopPointerPropagation}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
          >
            {line.label}
          </Button>
        );
      })}
    </div>
  );
}
