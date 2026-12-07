import {
  useState,
  useRef,
  useCallback,
  useEffect,
  useMemo,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  getWorkbenchComponentBounds,
  applyWorkbenchTransform,
  type WorkbenchComponent,
  type WorkbenchComponentBounds,
  type WorkbenchGeometryParameters,
  type WorkbenchTransform,
} from '../../../services/componentWorkbench';
import {
  transformWorkbenchBounds,
  IDENTITY_WORKBENCH_TRANSFORM,
} from '../../../services/workbenchSpatial';
import type { WorkbenchViewportBridge } from './workbenchViewportBridge';
import type {
  DimensionMark,
  EditingDimension,
  EditingRotation,
  RotationAxis,
  RotationReadout,
  TransformHandleKind,
  TransformOverlayState,
} from './workbenchTransformOverlayTypes';

export interface WorkbenchViewportControllerOptions {
  source: string;
  selectedComponent: WorkbenchComponent | null;
  transform: WorkbenchTransform | null;
  geometryParameters?: WorkbenchGeometryParameters;
  bounds?: WorkbenchComponentBounds | null;
  enabled?: boolean;
  snapEnabled?: boolean;
  bridge?: React.MutableRefObject<WorkbenchViewportBridge | null>;
  onSourceChange: (source: string) => void;
  onTransformDraft?: (transform: WorkbenchTransform) => void;
  onCommitTransform?: (transform: WorkbenchTransform) => void;
}

function transformsEqual(a: WorkbenchTransform, b: WorkbenchTransform) {
  return (
    a.position[0] === b.position[0] &&
    a.position[1] === b.position[1] &&
    a.position[2] === b.position[2] &&
    a.rotation[0] === b.rotation[0] &&
    a.rotation[1] === b.rotation[1] &&
    a.rotation[2] === b.rotation[2] &&
    a.scale[0] === b.scale[0] &&
    a.scale[1] === b.scale[1] &&
    a.scale[2] === b.scale[2]
  );
}

export function useWorkbenchViewportController({
  source,
  selectedComponent,
  transform,
  geometryParameters,
  bounds,
  enabled = true,
  snapEnabled = true,
  bridge,
  onSourceChange,
  onTransformDraft,
  onCommitTransform,
}: WorkbenchViewportControllerOptions) {
  const [isGizmoDragging, setIsGizmoDragging] = useState(false);
  const [measureKey, setMeasureKey] = useState<string | null>(null);
  const [editingDimension, setEditingDimension] = useState<EditingDimension | null>(null);
  const [editingRotation, setEditingRotation] = useState<EditingRotation | null>(null);
  const [rotationAxis, setRotationAxis] = useState<RotationAxis>('z');
  const [rotationReadout, setRotationReadout] = useState<RotationReadout>(null);
  const [overlayState, setOverlayState] = useState<TransformOverlayState | null>(null);
  const currentTransform = transform ?? IDENTITY_WORKBENCH_TRANSFORM;
  const baseBounds = useMemo(
    () =>
      bounds !== undefined
        ? bounds
        : selectedComponent
          ? getWorkbenchComponentBounds(selectedComponent, geometryParameters)
          : null,
    [bounds, selectedComponent, geometryParameters]
  );
  const currentBounds = useMemo(
    () => (baseBounds ? transformWorkbenchBounds(baseBounds, currentTransform) : null),
    [baseBounds, currentTransform]
  );
  const drag = useRef<{
    kind: TransformHandleKind;
    key: string;
    x: number;
    y: number;
    initial: WorkbenchTransform;
    latest: WorkbenchTransform;
    bounds: WorkbenchComponentBounds;
    axes: { x: number; y: number }[];
    wheel: { x: number; y: number };
    changed: boolean;
    pointerId: number;
  } | null>(null);
  const pendingDraft = useRef<{ transform: WorkbenchTransform; readout: RotationReadout } | null>(
    null
  );
  const draftFrame = useRef<number | null>(null);
  const draftFrameType = useRef<'raf' | 'timeout' | null>(null);
  const commitRef = useRef(onCommitTransform);
  commitRef.current = onCommitTransform;
  const draftRef = useRef(onTransformDraft);
  draftRef.current = onTransformDraft;

  const cancelDraftFrame = useCallback(() => {
    if (draftFrame.current !== null) {
      if (draftFrameType.current === 'raf') window.cancelAnimationFrame(draftFrame.current);
      else window.clearTimeout(draftFrame.current);
    }
    draftFrame.current = null;
    draftFrameType.current = null;
    pendingDraft.current = null;
  }, []);

  const flushDraftFrame = useCallback(() => {
    if (draftFrame.current !== null) {
      if (draftFrameType.current === 'raf') window.cancelAnimationFrame(draftFrame.current);
      else window.clearTimeout(draftFrame.current);
    }
    draftFrame.current = null;
    draftFrameType.current = null;
    const pending = pendingDraft.current;
    pendingDraft.current = null;
    if (pending) {
      draftRef.current?.(pending.transform);
      setRotationReadout(pending.readout);
    }
  }, []);

  const scheduleDraft = useCallback((next: WorkbenchTransform, readout: RotationReadout) => {
    // Apply the first pointer update immediately, then coalesce subsequent
    // events until the next paint. The visible model is still untouched.
    if (draftFrame.current === null && pendingDraft.current === null) {
      draftRef.current?.(next);
      setRotationReadout(readout);
      return;
    }
    pendingDraft.current = { transform: next, readout };
    if (draftFrame.current !== null) return;
    const flush = () => {
      draftFrame.current = null;
      draftFrameType.current = null;
      const pending = pendingDraft.current;
      pendingDraft.current = null;
      if (pending) {
        draftRef.current?.(pending.transform);
        setRotationReadout(pending.readout);
      }
    };
    if (typeof window.requestAnimationFrame === 'function') {
      draftFrameType.current = 'raf';
      draftFrame.current = window.requestAnimationFrame(flush);
    } else {
      draftFrameType.current = 'timeout';
      draftFrame.current = window.setTimeout(flush, 0);
    }
  }, []);

  const onCancelTransform = useCallback(() => {
    cancelDraftFrame();
    const previous = drag.current;
    drag.current = null;
    if (previous) draftRef.current?.(previous.initial);
    setIsGizmoDragging(false);
    setRotationReadout(null);
  }, [cancelDraftFrame]);

  useEffect(() => {
    onCancelTransform();
    setEditingDimension(null);
    setEditingRotation(null);
  }, [selectedComponent?.id, source, enabled, onCancelTransform]);

  const commit = useCallback(
    (next: WorkbenchTransform) => {
      if (!enabled || !selectedComponent) return;
      if (commitRef.current) commitRef.current(next);
      else onSourceChange(applyWorkbenchTransform(source, selectedComponent, next));
    },
    [enabled, selectedComponent, source, onSourceChange]
  );

  const onBeginTransform = useCallback(
    (kind: TransformHandleKind, key: string, event: ReactPointerEvent<Element>) => {
      if (!enabled || !selectedComponent || !currentBounds || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.setPointerCapture?.(event.pointerId);
      const center = currentBounds.worldCenter;
      const project = bridge?.current?.project;
      const origin = project?.(center);
      const axes = [0, 1, 2].map((axis) => {
        const point = { ...center };
        point[(['x', 'y', 'z'] as const)[axis]] += 1;
        const p = project?.(point);
        return origin && p
          ? { x: p.x - origin.x, y: p.y - origin.y }
          : { x: axis === 0 ? 4 : axis === 1 ? -4 : 0, y: axis === 2 ? -4 : 0 };
      });
      const axis: RotationAxis = key.includes('-x') ? 'x' : key.includes('-y') ? 'y' : 'z';
      setRotationAxis(axis);
      drag.current = {
        kind,
        key,
        x: event.clientX,
        y: event.clientY,
        initial: currentTransform,
        latest: currentTransform,
        bounds: currentBounds,
        axes,
        pointerId: event.pointerId,
        changed: false,
        wheel: { x: event.clientX, y: event.clientY },
      };
      const wheel = overlayState?.rotationWheels[axis];
      const viewport = event.currentTarget
        .closest('[data-testid="workbench-viewport-overlay"]')
        ?.getBoundingClientRect();
      if (wheel && viewport)
        drag.current.wheel = { x: viewport.left + wheel.x, y: viewport.top + wheel.y };
      setIsGizmoDragging(true);
    },
    [enabled, selectedComponent, currentBounds, currentTransform, bridge, overlayState]
  );

  const onMoveTransform = useCallback(
    (x: number, y: number, shiftKey: boolean, _altKey: boolean) => {
      void _altKey;
      const state = drag.current;
      if (!state || !enabled) return;
      const dx = x - state.x,
        dy = y - state.y;
      const snap = (value: number, step = 1) =>
        snapEnabled && !shiftKey ? Math.round(value / step) * step : value;
      const deltaForAxis = (axis: number) => {
        const v = state.axes[axis];
        const length = v.x * v.x + v.y * v.y;
        return length > 0.05 ? (dx * v.x + dy * v.y) / length : -dy / 4;
      };
      const next: WorkbenchTransform = {
        position: [...state.initial.position],
        rotation: [...state.initial.rotation],
        scale: [...state.initial.scale],
      };
      if (state.kind === 'move' || state.kind === 'lift') {
        const axis =
          state.kind === 'lift'
            ? 2
            : state.key.endsWith('-x')
              ? 0
              : state.key.endsWith('-y')
                ? 1
                : 2;
        next.position[axis] += snap(deltaForAxis(axis));
      } else if (state.kind === 'rotate') {
        const axis = state.key.includes('-x') ? 0 : state.key.includes('-y') ? 1 : 2;
        const start = Math.atan2(state.y - state.wheel.y, state.x - state.wheel.x);
        const now = Math.atan2(y - state.wheel.y, x - state.wheel.x);
        const degrees = (Math.atan2(Math.sin(now - start), Math.cos(now - start)) * 180) / Math.PI;
        next.rotation[axis] += snap(degrees, 15);
        scheduleDraft(next, {
          x,
          y: y - 30,
          text: `${next.rotation[axis].toFixed(1)}°`,
          angle: next.rotation[axis],
        });
      } else {
        const axis =
          state.kind === 'height'
            ? 2
            : state.key.startsWith('scale-') && state.key !== 'scale-uniform'
              ? state.key.endsWith('-x')
                ? 0
                : state.key.endsWith('-y')
                  ? 1
                  : 2
              : state.key.startsWith('edge-')
                ? state.key === 'edge-front' || state.key === 'edge-back'
                  ? 0
                  : 1
                : null;
        if (axis === null) {
          const factor = Math.max(0.01, 1 + (dx - dy) * 0.005);
          next.scale = next.scale.map((value) => value * factor) as [number, number, number];
        } else {
          const original = Math.max(0.001, state.bounds.size[axis]);
          const sign = state.key === 'edge-back' || state.key === 'edge-left' ? -1 : 1;
          next.scale[axis] *= Math.max(0.01, snap(original + sign * deltaForAxis(axis))) / original;
        }
      }
      state.latest = next;
      state.changed = !transformsEqual(next, state.initial);
      if (state.kind !== 'rotate') scheduleDraft(next, null);
    },
    [enabled, scheduleDraft, snapEnabled]
  );

  const onFinishTransform = useCallback(() => {
    const state = drag.current;
    flushDraftFrame();
    drag.current = null;
    setIsGizmoDragging(false);
    setRotationReadout(null);
    if (state?.changed) commit(state.latest);
  }, [commit, flushDraftFrame]);

  useEffect(() => {
    if (!isGizmoDragging) return;
    const move = (event: PointerEvent) => {
      if (event.pointerId === drag.current?.pointerId)
        onMoveTransform(event.clientX, event.clientY, event.shiftKey, event.altKey);
    };
    const up = (event: PointerEvent) => {
      if (event.pointerId === drag.current?.pointerId) onFinishTransform();
    };
    const cancel = () => onCancelTransform();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        cancel();
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', key, true);
    return () => {
      cancelDraftFrame();
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', key, true);
    };
  }, [isGizmoDragging, onMoveTransform, onFinishTransform, onCancelTransform, cancelDraftFrame]);

  const onCommitDimensionEdit = () => {
    if (!enabled || !editingDimension || !baseBounds) return;
    const value = Number(editingDimension.value);
    if (editingDimension.value.trim() && Number.isFinite(value)) {
      const next = {
        position: [...currentTransform.position],
        rotation: [...currentTransform.rotation],
        scale: [...currentTransform.scale],
      } as WorkbenchTransform;
      if (editingDimension.axis === 'elevation')
        next.position[2] = value - baseBounds.worldCorners[0].z;
      else if (value > 0) {
        const axis =
          editingDimension.axis === 'width' ? 0 : editingDimension.axis === 'depth' ? 1 : 2;
        next.scale[axis] = value / Math.max(0.001, baseBounds.size[axis]);
      }
      commit(next);
    }
    setEditingDimension(null);
  };
  return {
    isGizmoDragging,
    isRotating: isGizmoDragging && drag.current?.kind === 'rotate',
    measureKey,
    editingDimension,
    editingRotation,
    rotationAxis,
    rotationReadout,
    overlayState,
    setOverlayState,
    currentBounds,
    onBeginTransform,
    onMoveTransform,
    onFinishTransform,
    onCancelTransform,
    onHoverMeasure: setMeasureKey,
    onPinMeasure: setMeasureKey,
    onBeginDimensionEdit: (mark: DimensionMark) => {
      if (enabled)
        setEditingDimension({
          key: mark.key,
          axis: mark.axis,
          value: mark.label.replace(/[^\d.-]/g, ''),
          x: mark.labelX,
          y: mark.labelY,
        });
    },
    onBeginLiftEdit: (key: string, x: number, y: number) => {
      if (enabled)
        setEditingDimension({
          key,
          axis: 'elevation',
          value: String(baseBounds?.worldCorners[0].z ?? 0),
          x,
          y,
        });
    },
    onEditingDimensionChange: (value: string) =>
      setEditingDimension((current) => (current ? { ...current, value } : null)),
    onCommitDimensionEdit,
    onCancelDimensionEdit: () => setEditingDimension(null),
    onBeginRotationEdit: (key: string, x: number, y: number) => {
      if (enabled) setEditingRotation({ key, value: '0', x, y });
    },
    onEditingRotationChange: (value: string) =>
      setEditingRotation((current) => (current ? { ...current, value } : null)),
    onCommitRotationEdit: () => {
      if (
        enabled &&
        editingRotation?.value.trim() &&
        Number.isFinite(Number(editingRotation.value))
      ) {
        const rotation: [number, number, number] = [...currentTransform.rotation];
        rotation[
          editingRotation.key.includes('-x') ? 0 : editingRotation.key.includes('-y') ? 1 : 2
        ] = Number(editingRotation.value);
        commit({ ...currentTransform, rotation });
      }
      setEditingRotation(null);
    },
    onCancelRotationEdit: () => setEditingRotation(null),
  };
}
