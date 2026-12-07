import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { boundsFromBox } from '../../../services/workbenchSpatial';
import type { WorkbenchSceneObject } from '../../../services/workbenchScene';
import type { WorkbenchViewportBridge } from './workbenchViewportBridge';

export function WorkbenchSelectionLayer({
  bridge,
  objects,
  onSelect,
}: {
  bridge: MutableRefObject<WorkbenchViewportBridge | null>;
  objects: WorkbenchSceneObject[];
  onSelect: (ids: string[], additive: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef({ objects, onSelect });
  latest.current = { objects, onSelect };
  const [rect, setRect] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  useEffect(() => {
    const overlay = ref.current;
    const canvas = overlay?.closest('[data-preview-root]')?.querySelector('canvas');
    if (!canvas || !overlay) return;
    let drag: { x: number; y: number; id: number; additive: boolean } | null = null;
    const point = (event: PointerEvent) => {
      const bounds = canvas.getBoundingClientRect();
      return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    };
    const down = (event: PointerEvent) => {
      if (event.button !== 0 || !bridge.current) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      drag = {
        ...point(event),
        id: event.pointerId,
        additive: event.shiftKey || event.ctrlKey || event.metaKey,
      };
      canvas.setPointerCapture(event.pointerId);
    };
    const move = (event: PointerEvent) => {
      if (!drag || drag.id !== event.pointerId) return;
      const p = point(event);
      if (Math.hypot(p.x - drag.x, p.y - drag.y) < 4) return;
      setRect({
        left: Math.min(p.x, drag.x),
        top: Math.min(p.y, drag.y),
        width: Math.abs(p.x - drag.x),
        height: Math.abs(p.y - drag.y),
      });
    };
    const up = (event: PointerEvent) => {
      if (!drag || drag.id !== event.pointerId) return;
      const start = drag;
      drag = null;
      setRect(null);
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      const p = point(event),
        viewport = bridge.current;
      if (!viewport) return;
      if (Math.hypot(p.x - start.x, p.y - start.y) < 4) {
        const id = viewport.pick(p.x, p.y, latest.current.objects);
        latest.current.onSelect(id ? [id] : [], start.additive);
      } else {
        const left = Math.min(p.x, start.x),
          right = Math.max(p.x, start.x),
          top = Math.min(p.y, start.y),
          bottom = Math.max(p.y, start.y);
        const ids = latest.current.objects
          .filter((object) => {
            const corners = boundsFromBox(object.box).worldCorners.map(viewport.project);
            if (!corners.some((corner) => corner.visible)) return false;
            const xs = corners.map((v) => v.x),
              ys = corners.map((v) => v.y);
            return (
              Math.max(...xs) >= left &&
              Math.min(...xs) <= right &&
              Math.max(...ys) >= top &&
              Math.min(...ys) <= bottom
            );
          })
          .map((object) => object.id);
        latest.current.onSelect(ids, start.additive);
      }
    };
    const cancel = () => {
      drag = null;
      setRect(null);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && drag) {
        event.preventDefault();
        event.stopImmediatePropagation();
        cancel();
      }
    };
    canvas.addEventListener('pointerdown', down, true);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', key, true);
    return () => {
      canvas.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', key, true);
    };
  }, [bridge]);
  return (
    <div
      ref={ref}
      className="pointer-events-none absolute inset-0"
      data-testid="workbench-selection-layer"
    >
      {rect ? (
        <div
          data-testid="workbench-selection-marquee"
          className="absolute border border-[var(--accent-primary)] bg-[var(--accent-primary)]/10"
          style={{
            ...rect,
            background: 'color-mix(in srgb, var(--accent-primary) 12%, transparent)',
          }}
        />
      ) : null}
    </div>
  );
}
