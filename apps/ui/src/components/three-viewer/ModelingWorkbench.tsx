import {
  IDENTITY_WORKBENCH_TRANSFORM,
  workbenchDeltaMatrix,
} from '../../services/workbenchSpatial';
import type { WorkbenchViewportBridge } from './workbench/workbenchViewportBridge';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type MutableRefObject,
} from 'react';
import {
  TbAlertTriangle,
  TbArrowsMove,
  TbBox,
  TbChevronLeft,
  TbChevronRight,
  TbCube,
  TbDeviceFloppy,
  TbFlipHorizontal,
  TbGitMerge,
  TbLock,
  TbMagnet,
  TbRefresh,
  TbRotateClockwise,
  TbRulerMeasure,
  TbScale,
  TbSelect,
  TbSettings,
  TbTool,
  TbViewfinder,
  TbX,
} from 'react-icons/tb';
import { Button, IconButton, Text } from '../ui';
import {
  appendWorkbenchPrimitive,
  applyWorkbenchBoolean,
  applyWorkbenchGeometry,
  applyWorkbenchMirror,
  applyWorkbenchTransform,
  applyWorkbenchSelectionTransform,
  getWorkbenchSelectionBounds,
  type WorkbenchComponentBounds,
  applyWorkbenchVisibility,
  isWorkbenchRestricted,
  parseWorkbenchComponents,
  parseWorkbenchGeometry,
  reconcileWorkbenchIds,
  workbenchResultOwner,
  workbenchSceneObjects,
  type WorkbenchBooleanOperation,
  type WorkbenchComponent,
  type WorkbenchGeometryParameters,
  type WorkbenchMirrorAxis,
  type WorkbenchPrimitive,
  type WorkbenchTransform,
} from '../../services/componentWorkbench';
import { initParser, isParserReady } from '../../utils/formatter/parser';
import { WorkbenchObjectTree, OBJECT_TYPE_LABELS } from './WorkbenchObjectTree';
import { WorkbenchTransformOverlay } from './workbench/WorkbenchTransformOverlay';
import { useWorkbenchViewportController } from './workbench/useWorkbenchViewportController';
import {
  computeTransformOverlayState,
  computeWorkbenchSurfaceOverlayState,
} from './workbench/workbenchViewportMath';
import type { TransformOverlayState } from './workbench/workbenchTransformOverlayTypes';

interface ModelingWorkbenchProps {
  source: string;
  isAgentBusy: boolean;
  onSourceCodeChange: (source: string) => void;
  onRender?: (sourceCode?: string) => void;
  onFitView?: () => void;
  wireframe?: boolean;
  onToggleWireframe?: () => void;
  onViewportVisibilityChange?: (visible: boolean) => void;
  viewportOverlayState?: TransformOverlayState | null;
  /** Exact bounds reported after the isolated selected geometry finishes rendering. */
  viewportBoundsOverride?: WorkbenchComponentBounds | null;
  viewportBridge?: MutableRefObject<WorkbenchViewportBridge | null>;
  onViewportSelectionChange?: (
    selection: {
      source: string;
      components: WorkbenchComponent[];
      selectedIds: string[];
      component: WorkbenchComponent;
      transform: WorkbenchTransform;
      bounds: WorkbenchComponentBounds | null;
      baseBounds: WorkbenchComponentBounds | null;
    } | null
  ) => void;
  workspacePanelControl?: ReactNode;
  onClose: () => void;
}

const AXES = ['position', 'rotation', 'scale'] as const;
const AXIS_LABELS = {
  position: '位置',
  rotation: '旋转',
  scale: '缩放',
} as const;
const AXIS_NAMES = ['X', 'Y', 'Z'] as const;

function cloneTransform(transform: WorkbenchTransform): WorkbenchTransform {
  return {
    position: [...transform.position],
    rotation: [...transform.rotation],
    scale: [...transform.scale],
  };
}

function transformValue(transform: WorkbenchTransform, group: (typeof AXES)[number], axis: number) {
  return transform[group][axis];
}

export function ModelingWorkbench({
  source,
  isAgentBusy,
  onSourceCodeChange,
  onRender,
  onFitView,
  wireframe = false,
  onToggleWireframe,
  onViewportVisibilityChange,
  viewportOverlayState,
  viewportBoundsOverride = null,
  viewportBridge,
  onViewportSelectionChange,
  workspacePanelControl,
  onClose,
}: ModelingWorkbenchProps) {
  const [parserReady, setParserReady] = useState(isParserReady);
  const [parserError, setParserError] = useState(false);
  const [draftSource, setDraftSource] = useState(source);
  const [isDirty, setIsDirty] = useState(false);
  const [selectionIds, setSelectionIds] = useState<Set<string> | null>(null);
  const [viewportDelta, setViewportDelta] = useState<WorkbenchTransform>(
    IDENTITY_WORKBENCH_TRANSFORM
  );
  const [drafts, setDrafts] = useState<Record<string, WorkbenchTransform>>({});
  const [operandId, setOperandId] = useState<string | null>(null);
  const [booleanOperation, setBooleanOperation] = useState<WorkbenchBooleanOperation>('difference');
  const [activeSection, setActiveSection] = useState<
    'transform' | 'geometry' | 'primitives' | 'boolean'
  >('transform');
  const [transformTool, setTransformTool] = useState<'select' | 'move' | 'rotate' | 'scale'>(
    'select'
  );
  const [mirrorAxis, setMirrorAxis] = useState<WorkbenchMirrorAxis | null>(null);
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => new Set());
  const [lockedIds, setLockedIds] = useState<Set<string>>(() => new Set());
  const [collapsedPanels, setCollapsedPanels] = useState({ modelTree: false, properties: false });
  const [geometryDraft, setGeometryDraft] = useState<WorkbenchGeometryParameters>({});
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 });
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const viewportVisibilityCallback = useRef(onViewportVisibilityChange);
  viewportVisibilityCallback.current = onViewportVisibilityChange;
  const effectiveSource = isDirty ? draftSource : source;
  const activeComponents = useMemo(
    () => (parserReady ? parseWorkbenchComponents(effectiveSource) : []),
    [effectiveSource, parserReady]
  );
  const selectedIds = useMemo(
    () =>
      selectionIds ??
      new Set(
        workbenchSceneObjects(activeComponents)
          .filter((node) => !node.disabled && !node.empty)
          .map((node) => node.id)
      ),
    [selectionIds, activeComponents]
  );
  const resolvedSelectedId = [...selectedIds][0] ?? null;
  const setSelectedId = (id: string | null) => setSelectionIds(id ? new Set([id]) : null);
  const selectComponents = useCallback(
    (ids: string[], additive: boolean) => {
      setSelectionIds((previous) => {
        const next = additive ? new Set(previous ?? selectedIds) : new Set<string>();
        for (const id of ids) {
          // A child selection replaces its selected ancestor, avoiding double transforms.
          for (const selected of next)
            if (id.startsWith(`${selected}/`) || selected.startsWith(`${id}/`))
              next.delete(selected);
          if (additive && next.has(id)) next.delete(id);
          else next.add(id);
        }
        return next;
      });
      setViewportDelta(IDENTITY_WORKBENCH_TRANSFORM);
      setOperandId(null);
    },
    [selectedIds]
  );
  const selected =
    activeComponents.find((component) => component.id === resolvedSelectedId) ?? null;
  const operand = activeComponents.find((component) => component.id === operandId) ?? null;
  const selectedTransform = selected ? (drafts[selected.id] ?? selected.transform) : null;
  const geometryParameters = useMemo(
    () => (selected ? parseWorkbenchGeometry(selected) : {}),
    [selected]
  );
  const hasChanges = Boolean(
    selected &&
    selectedTransform &&
    AXES.some((group) =>
      selectedTransform[group].some((value, axis) => value !== selected.transform[group][axis])
    )
  );
  const sourceBase = useRef(source);
  const sourceConflict = isDirty && sourceBase.current !== source;
  const selectionLocked = Boolean(
    selected && isWorkbenchRestricted(selected, activeComponents, lockedIds)
  );
  const editingDisabled = isAgentBusy || sourceConflict || selectionLocked;
  const sourceDisabledIds = new Set(
    activeComponents.filter((component) => component.disabled).map((component) => component.id)
  );
  const selectionHidden = Boolean(
    selected &&
    isWorkbenchRestricted(selected, activeComponents, new Set([...hiddenIds, ...sourceDisabledIds]))
  );
  const sceneObjects = workbenchSceneObjects(activeComponents);
  const siblingOperands = activeComponents.filter(
    (component) =>
      component.id !== selected?.id &&
      component.parentId === selected?.parentId &&
      JSON.stringify(component.editScopes) === JSON.stringify(selected?.editScopes) &&
      !isWorkbenchRestricted(component, activeComponents, lockedIds)
  );

  const renderDraft = (
    nextSource: string,
    visibility = hiddenIds,
    parsedNodes?: WorkbenchComponent[]
  ) => {
    const nodes = parsedNodes ?? parseWorkbenchComponents(nextSource);
    const objects = workbenchSceneObjects(nodes);
    const hidden = new Set([
      ...visibility,
      ...nodes.filter((component) => component.disabled).map((component) => component.id),
    ]);
    const allHidden =
      nodes.length > 0 &&
      objects.every((component) => isWorkbenchRestricted(component, nodes, hidden));
    viewportVisibilityCallback.current?.(!allHidden);
    // Empty model renders have no mesh; keep the viewport empty without
    // asking the renderer to retain its previous successful geometry.
    if (!allHidden || !viewportVisibilityCallback.current)
      onRender?.(applyWorkbenchVisibility(nextSource, nodes, visibility));
  };

  useEffect(() => {
    let mounted = true;
    void initParser()
      .then(() => {
        if (mounted) setParserReady(true);
      })
      .catch(() => {
        if (mounted) setParserError(true);
      });
    return () => {
      mounted = false;
    };
  }, []);

  const stageSource = (nextSource: string, selectionStart?: number) => {
    if (nextSource === effectiveSource) return;
    const nextComponents = parseWorkbenchComponents(nextSource);
    const mapping = reconcileWorkbenchIds(activeComponents, nextComponents);
    const remap = (ids: Set<string>) =>
      new Set([...ids].flatMap((id) => (mapping.has(id) ? [mapping.get(id)!] : [])));
    const nextHidden = new Set(
      [...remap(hiddenIds)].filter((id) => {
        const node = nextComponents.find((item) => item.id === id);
        return node && !workbenchResultOwner(node, nextComponents);
      })
    );
    setHiddenIds(nextHidden);
    setLockedIds(remap(lockedIds));
    setSelectionIds(
      selectionStart !== undefined
        ? new Set(
            nextComponents
              .filter((component) => component.start === selectionStart)
              .slice(0, 1)
              .map((node) => node.id)
          )
        : remap(selectedIds)
    );
    setViewportDelta(IDENTITY_WORKBENCH_TRANSFORM);
    setDraftSource(nextSource);
    setIsDirty(true);
    setDrafts({});
    renderDraft(nextSource, nextHidden, nextComponents);
  };

  const selectedBounds = useMemo(() => {
    return getWorkbenchSelectionBounds(
      activeComponents,
      selectedIds,
      new Set([
        ...hiddenIds,
        ...activeComponents.filter((node) => node.disabled).map((node) => node.id),
      ])
    );
  }, [selectedIds, activeComponents, hiddenIds]);
  const effectiveSelectedBounds = viewportBoundsOverride ?? selectedBounds;
  const viewportComponent = useMemo(
    () => (selected ? { ...selected, id: [...selectedIds].join('|') } : null),
    [selected, selectedIds]
  );
  const viewportEditingDisabled =
    isAgentBusy ||
    sourceConflict ||
    activeComponents.some(
      (node) => selectedIds.has(node.id) && isWorkbenchRestricted(node, activeComponents, lockedIds)
    );
  const viewportController = useWorkbenchViewportController({
    source: effectiveSource,
    selectedComponent: viewportComponent,
    transform: viewportDelta,
    bounds: effectiveSelectedBounds,
    bridge: viewportBridge,
    snapEnabled,
    enabled: !viewportEditingDisabled,
    onSourceChange: (nextSource) => {
      if (!viewportEditingDisabled) stageSource(nextSource);
    },
    onTransformDraft: setViewportDelta,
    onCommitTransform: (delta) => {
      if (!effectiveSelectedBounds || viewportEditingDisabled) return;
      stageSource(
        applyWorkbenchSelectionTransform(
          effectiveSource,
          activeComponents,
          selectedIds,
          workbenchDeltaMatrix(delta, effectiveSelectedBounds.worldCenter)
        )
      );
      setViewportDelta(IDENTITY_WORKBENCH_TRANSFORM);
    },
  });

  useEffect(() => {
    const element = viewportRef.current;
    if (!element) return;
    const updateSize = () =>
      setViewportSize({
        width: element.clientWidth || 800,
        height: element.clientHeight || 560,
      });
    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const viewportBounds = viewportController.currentBounds;
  const setOverlayState = viewportController.setOverlayState;
  const bridgeCamera = viewportBridge?.current?.camera ?? null;
  const bridgeProject = viewportBridge?.current?.project ?? null;
  const surfaceOverlay = useMemo(() => {
    if (
      !selected ||
      selectionHidden ||
      !viewportSize.width ||
      !viewportSize.height ||
      !viewportBounds
    )
      return null;
    if (bridgeCamera) {
      const cameraOverlay = computeTransformOverlayState(
        bridgeCamera,
        viewportSize.width,
        viewportSize.height,
        selected,
        viewportBounds,
        viewportDelta
      );
      if (cameraOverlay) return cameraOverlay;
    }
    const projectedCenter = bridgeProject?.(viewportBounds.worldCenter) ?? null;
    return computeWorkbenchSurfaceOverlayState(
      selected,
      viewportBounds,
      viewportSize.width,
      viewportSize.height,
      projectedCenter
    );
  }, [
    bridgeProject,
    bridgeCamera,
    selected,
    selectionHidden,
    viewportSize.width,
    viewportSize.height,
    viewportBounds,
    viewportDelta,
  ]);

  // The R3F tracker publishes asynchronously. Ignore its previous selection
  // for one render so a newly selected component never inherits a gizmo
  // anchored to the old object's center.
  const currentOverlayState =
    viewportOverlayState && viewportComponent && viewportOverlayState.id === viewportComponent.id
      ? viewportOverlayState
      : (surfaceOverlay ?? viewportController.overlayState);

  useEffect(() => {
    const nextState =
      viewportOverlayState && viewportComponent && viewportOverlayState.id === viewportComponent.id
        ? viewportOverlayState
        : surfaceOverlay;
    setOverlayState(nextState);
  }, [surfaceOverlay, setOverlayState, viewportComponent, viewportOverlayState]);

  useEffect(() => {
    onViewportSelectionChange?.(
      viewportComponent && !selectionHidden
        ? {
            source: effectiveSource,
            components: activeComponents,
            selectedIds: [...selectedIds],
            component: viewportComponent,
            transform: viewportDelta,
            bounds: viewportBounds,
            baseBounds: effectiveSelectedBounds,
          }
        : null
    );
  }, [
    activeComponents,
    effectiveSource,
    onViewportSelectionChange,
    effectiveSelectedBounds,
    selectedIds,
    selectionHidden,
    viewportComponent,
    viewportDelta,
    viewportBounds,
  ]);

  const closeWorkbench = () => {
    onClose();
  };

  const togglePanel = (panel: 'modelTree' | 'properties') => {
    setCollapsedPanels((current) => ({ ...current, [panel]: !current[panel] }));
  };

  const restorePreview = useRef(() => {});
  restorePreview.current = () => {
    viewportVisibilityCallback.current?.(true);
    if (hiddenIds.size || isDirty) onRender?.(source);
  };
  useEffect(() => () => restorePreview.current(), []);

  useEffect(() => {
    if (isDirty) return;
    if (sourceBase.current !== source) {
      viewportVisibilityCallback.current?.(true);
      setSelectedId(null);
      setHiddenIds(new Set());
      setLockedIds(new Set());
    }
    sourceBase.current = source;
    setDraftSource(source);
    setDrafts({});
  }, [isDirty, source]);

  useEffect(() => {
    setGeometryDraft(geometryParameters);
    // The selected source line is the identity for the inspector draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id, selected?.source]);

  const focusSection = (section: 'transform' | 'geometry' | 'primitives' | 'boolean') => {
    setActiveSection(section);
    requestAnimationFrame(() => {
      document
        .querySelector(`[data-workbench-section="${section}"]`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  };

  const selectTransformTool = (tool: 'select' | 'move' | 'rotate' | 'scale') => {
    setTransformTool(tool);
    setActiveSection('transform');
  };

  const activeTransformGroup: (typeof AXES)[number] | null =
    transformTool === 'move'
      ? 'position'
      : transformTool === 'rotate'
        ? 'rotation'
        : transformTool === 'scale'
          ? 'scale'
          : null;

  const updateTransform = (group: (typeof AXES)[number], axis: number, value: string) => {
    if (!selected || editingDisabled) return;
    const next = cloneTransform(selectedTransform ?? selected.transform);
    next[group][axis] = Number.isFinite(Number(value)) ? Number(value) : 0;
    setDrafts((current) => ({ ...current, [selected.id]: next }));
  };

  const updateGeometryNumber = (key: 'radius' | 'radius2' | 'height', value: string) => {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return;
    setGeometryDraft((current) => ({ ...current, [key]: numeric }));
  };

  const updateGeometrySize = (axis: number, value: string) => {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return;
    const size = geometryDraft.size ?? [20, 20, 20];
    const nextSize: [number, number, number] = [...size];
    nextSize[axis] = numeric;
    setGeometryDraft((current) => ({ ...current, size: nextSize }));
  };

  const resetTransform = () => {
    if (!selected || editingDisabled) return;
    setDrafts((current) => ({ ...current, [selected.id]: cloneTransform(selected.transform) }));
  };

  const stageTransform = () => {
    if (!selected || !selectedTransform || editingDisabled || !hasChanges) return;
    stageSource(applyWorkbenchTransform(effectiveSource, selected, selectedTransform));
  };

  const stagePrimitive = (primitive: WorkbenchPrimitive) => {
    if (isAgentBusy || sourceConflict) return;
    const nextSource = appendWorkbenchPrimitive(effectiveSource, primitive);
    const roots = parseWorkbenchComponents(nextSource).filter((component) => !component.parentId);
    stageSource(nextSource, roots[roots.length - 1]?.start);
  };

  const stageBoolean = () => {
    if (
      !selected ||
      !operand ||
      editingDisabled ||
      isWorkbenchRestricted(operand, activeComponents, lockedIds)
    )
      return;
    stageSource(
      applyWorkbenchBoolean(effectiveSource, selected, operand, booleanOperation),
      Math.min(selected.start, operand.start)
    );
    setOperandId(null);
  };

  const stageMirror = () => {
    if (!selected || !mirrorAxis || editingDisabled) return;
    stageSource(applyWorkbenchMirror(effectiveSource, selected, mirrorAxis));
    setMirrorAxis(null);
  };

  const stageGeometry = () => {
    if (!selected || editingDisabled) return;
    stageSource(applyWorkbenchGeometry(effectiveSource, selected, geometryDraft));
  };

  const saveDraft = () => {
    if (isAgentBusy || sourceConflict || !isDirty) return;
    sourceBase.current = draftSource;
    onSourceCodeChange(draftSource);
    renderDraft(draftSource);
    setIsDirty(false);
    setDrafts({});
  };

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      const isTyping =
        target instanceof HTMLElement && ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName);
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        saveDraft();
        return;
      }
      if (!isTyping && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
        event.preventDefault();
        selectComponents(
          sceneObjects
            .filter(
              (node) =>
                !isWorkbenchRestricted(
                  node,
                  activeComponents,
                  new Set([...hiddenIds, ...lockedIds, ...sourceDisabledIds])
                )
            )
            .map((node) => node.id),
          false
        );
        return;
      }
      if (isTyping || event.metaKey || event.ctrlKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === 'escape' && !viewportController.isGizmoDragging) selectComponents([], false);
      if (key === 'v') selectTransformTool('select');
      if (key === 'g' || key === 'r' || key === 's') {
        selectTransformTool(key === 'g' ? 'move' : key === 'r' ? 'rotate' : 'scale');
      }
      if (key === 'a') setActiveSection('primitives');
      if (key === 'b') setActiveSection('boolean');
      if (key === 'm') setMirrorAxis('x');
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  const modeButtonStyle = (active: boolean) => ({
    height: '30px',
    paddingInline: '10px',
    borderRadius: '6px',
    border: `1px solid ${active ? 'color-mix(in srgb, var(--accent-primary) 65%, transparent)' : 'transparent'}`,
    backgroundColor: active
      ? 'color-mix(in srgb, var(--accent-primary) 16%, transparent)'
      : 'transparent',
    color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
  });

  return (
    <div
      className="absolute inset-x-0 bottom-0 z-30 pointer-events-none"
      style={{ top: 'var(--viewer-top-inset, 0px)' }}
      data-testid="modeling-workbench"
    >
      <div
        className="pointer-events-auto absolute inset-x-0 top-0 z-20 flex h-[52px] min-w-0 items-center gap-3 border-b px-3"
        style={{
          background: 'color-mix(in srgb, var(--bg-elevated) 96%, transparent)',
          borderColor: 'var(--border-primary)',
          backdropFilter: 'blur(18px) saturate(130%)',
        }}
        data-testid="workbench-topbar"
      >
        {workspacePanelControl ? (
          <div className="flex shrink-0 items-center border-r border-[var(--border-subtle)] pr-2">
            {workspacePanelControl}
          </div>
        ) : null}
        <div className="flex min-w-0 flex-1 items-center gap-3 overflow-x-auto whitespace-nowrap">
          <div
            className="flex shrink-0 items-center gap-2 border-r pr-3"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <span
              className="flex h-7 w-7 items-center justify-center rounded-md"
              style={{ background: 'var(--accent-primary)', color: 'var(--bg-primary)' }}
            >
              <TbTool size={15} />
            </span>
            <div>
              <Text variant="caption" weight="semibold">
                建模工作台
              </Text>
              <Text variant="caption" color="tertiary" className="block text-[10px]">
                MODELING
              </Text>
            </div>
          </div>
          <div
            className="flex shrink-0 items-center gap-1 rounded-lg p-1"
            style={{ background: 'var(--bg-secondary)' }}
          >
            <Button type="button" size="sm" variant="ghost" style={modeButtonStyle(true)}>
              模型
            </Button>
            <Button type="button" size="sm" variant="ghost" style={modeButtonStyle(false)} disabled>
              草图
            </Button>
          </div>
          <div
            className="flex shrink-0 items-center gap-1"
            role="toolbar"
            aria-label="选择与变换工具"
          >
            {(
              [
                ['select', '选择', TbSelect, 'V'],
                ['move', '移动', TbArrowsMove, 'G'],
                ['rotate', '旋转', TbRotateClockwise, 'R'],
                ['scale', '缩放', TbScale, 'S'],
              ] as const
            ).map(([tool, label, Icon, shortcut]) => (
              <Button
                key={tool}
                type="button"
                size="sm"
                variant="ghost"
                className="gap-1.5"
                style={modeButtonStyle(transformTool === tool)}
                onClick={() => selectTransformTool(tool)}
                title={`${label} (${shortcut})`}
                aria-pressed={transformTool === tool}
              >
                <Icon size={15} />
                {label}
              </Button>
            ))}
          </div>
          <div
            className="flex shrink-0 items-center gap-1 border-l pl-3"
            style={{ borderColor: 'var(--border-subtle)' }}
            role="toolbar"
            aria-label="建模操作"
          >
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="gap-1.5"
              style={modeButtonStyle(activeSection === 'geometry')}
              onClick={() => focusSection('geometry')}
              title="参数面板"
            >
              <TbSettings size={15} />
              参数
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="gap-1.5"
              style={modeButtonStyle(activeSection === 'primitives')}
              onClick={() => focusSection('primitives')}
              title="快捷键 A"
            >
              <TbCube size={15} />
              添加
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="gap-1.5"
              style={modeButtonStyle(activeSection === 'boolean')}
              onClick={() => focusSection('boolean')}
              title="快捷键 B"
            >
              <TbGitMerge size={15} />
              布尔
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="gap-1.5"
              style={modeButtonStyle(Boolean(mirrorAxis))}
              onClick={() => {
                setMirrorAxis(mirrorAxis ?? 'x');
                setActiveSection('transform');
              }}
              title="快捷键 M"
            >
              <TbFlipHorizontal size={15} />
              镜像
            </Button>
          </div>
          <div
            className="flex shrink-0 items-center gap-1 border-l pl-3"
            style={{ borderColor: 'var(--border-subtle)' }}
            role="toolbar"
            aria-label="视图工具"
          >
            <IconButton size="sm" title="适配视图" aria-label="适配视图" onClick={onFitView}>
              <TbViewfinder size={16} />
            </IconButton>
            <IconButton
              size="sm"
              title="线框显示"
              aria-label="线框显示"
              aria-pressed={wireframe}
              isActive={wireframe}
              onClick={onToggleWireframe}
            >
              <TbBox size={16} />
            </IconButton>
            <IconButton
              size="sm"
              title={snapEnabled ? '关闭吸附' : '开启吸附'}
              aria-label="切换网格吸附"
              aria-pressed={snapEnabled}
              isActive={snapEnabled}
              onClick={() => setSnapEnabled((current) => !current)}
            >
              <TbMagnet size={16} />
            </IconButton>
            <IconButton
              size="sm"
              title="测量"
              aria-label="测量工具"
              onClick={() => setActiveSection('transform')}
            >
              <TbRulerMeasure size={16} />
            </IconButton>
          </div>
          <div
            className="ml-auto flex shrink-0 items-center gap-3 text-[10px]"
            style={{ color: 'var(--text-tertiary)' }}
          >
            <span>单位 mm</span>
            <span>网格 1 mm</span>
            <span className="hidden xl:inline">V 选择 · G 移动 · R 旋转 · S 缩放</span>
            {isAgentBusy ? (
              <span className="flex items-center gap-1" style={{ color: 'var(--color-warning)' }}>
                <TbLock size={13} /> Agent 锁定
              </span>
            ) : null}
          </div>
        </div>
        <IconButton size="sm" title="关闭建模台" aria-label="关闭建模台" onClick={closeWorkbench}>
          <TbX size={15} />
        </IconButton>
      </div>

      <div
        ref={viewportRef}
        className="pointer-events-none absolute inset-0 z-10"
        style={{ top: 'calc(-1 * var(--viewer-top-inset, 0px))' }}
        data-testid="workbench-viewport-overlay"
        aria-label="视口变换手柄"
      >
        {selected && selectedTransform && !selectionHidden && currentOverlayState ? (
          <WorkbenchTransformOverlay
            box={currentOverlayState}
            mode={transformTool}
            disabled={viewportEditingDisabled}
            onCancelTransform={viewportController.onCancelTransform}
            measureKey={viewportController.measureKey}
            editingDimension={viewportController.editingDimension}
            editingRotation={viewportController.editingRotation}
            rotationReadout={viewportController.rotationReadout}
            showRotationWheel={viewportController.isRotating}
            rotationWheelAxis={viewportController.rotationAxis}
            onBeginTransform={viewportController.onBeginTransform}
            onMoveTransform={viewportController.onMoveTransform}
            onFinishTransform={viewportController.onFinishTransform}
            onHoverMeasure={viewportController.onHoverMeasure}
            onPinMeasure={viewportController.onPinMeasure}
            onBeginDimensionEdit={viewportController.onBeginDimensionEdit}
            onBeginLiftEdit={viewportController.onBeginLiftEdit}
            onEditingDimensionChange={viewportController.onEditingDimensionChange}
            onCommitDimensionEdit={viewportController.onCommitDimensionEdit}
            onCancelDimensionEdit={viewportController.onCancelDimensionEdit}
            onBeginRotationEdit={viewportController.onBeginRotationEdit}
            onEditingRotationChange={viewportController.onEditingRotationChange}
            onCommitRotationEdit={viewportController.onCommitRotationEdit}
            onCancelRotationEdit={viewportController.onCancelRotationEdit}
          />
        ) : null}
      </div>

      <div
        className={`pointer-events-auto absolute right-3 top-[64px] z-20 flex flex-col overflow-hidden rounded-xl ${collapsedPanels.modelTree ? 'bottom-[32px] w-10' : 'bottom-[32px] w-[268px]'}`}
        style={{
          background: 'color-mix(in srgb, var(--bg-elevated) 94%, transparent)',
          border: '1px solid var(--border-primary)',
          boxShadow: '0 12px 32px rgba(0,0,0,.22)',
          backdropFilter: 'blur(18px) saturate(130%)',
        }}
        data-testid="workbench-model-tree-panel"
        data-collapsed={collapsedPanels.modelTree}
      >
        <div
          className={`flex items-center gap-2 border-b py-2.5 ${collapsedPanels.modelTree ? 'justify-center px-1' : 'justify-between px-3'}`}
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          {!collapsedPanels.modelTree ? (
            <div className="flex min-w-0 items-center gap-2">
              <TbTool size={16} style={{ color: 'var(--accent-primary)' }} />
              <Text variant="caption" weight="semibold" className="truncate">
                模型树
              </Text>
            </div>
          ) : null}
          <IconButton
            size="sm"
            title={collapsedPanels.modelTree ? '展开模型树' : '折叠模型树'}
            aria-label={collapsedPanels.modelTree ? '展开模型树' : '折叠模型树'}
            aria-expanded={!collapsedPanels.modelTree}
            onClick={() => togglePanel('modelTree')}
          >
            {collapsedPanels.modelTree ? <TbChevronLeft size={15} /> : <TbChevronRight size={15} />}
          </IconButton>
          {!collapsedPanels.modelTree ? (
            <IconButton
              size="sm"
              title="关闭建模台"
              aria-label="关闭建模台"
              onClick={closeWorkbench}
            >
              <TbX size={15} />
            </IconButton>
          ) : null}
        </div>
        {!collapsedPanels.modelTree ? (
          <WorkbenchObjectTree
            components={activeComponents}
            selectedId={resolvedSelectedId}
            selectedIds={selectedIds}
            hiddenIds={hiddenIds}
            lockedIds={lockedIds}
            loading={!parserReady && !parserError}
            error={
              parserError
                ? '对象列表加载失败，请刷新后重试。'
                : parserReady && !activeComponents.length && source.trim()
                  ? '当前模型没有可编辑对象，请检查模型或添加组件。'
                  : undefined
            }
            onSelect={(id, additive) => selectComponents([id], Boolean(additive))}
            onToggleVisibility={(id) => {
              const nextHidden = new Set(hiddenIds);
              if (nextHidden.has(id)) nextHidden.delete(id);
              else nextHidden.add(id);
              setHiddenIds(nextHidden);
              renderDraft(effectiveSource, nextHidden);
            }}
            onToggleLock={(id) => {
              const nextLocked = new Set(lockedIds);
              if (nextLocked.has(id)) nextLocked.delete(id);
              else nextLocked.add(id);
              setLockedIds(nextLocked);
            }}
          />
        ) : null}
      </div>

      <div
        className={`pointer-events-auto absolute left-3 top-[64px] z-20 flex flex-col overflow-hidden rounded-xl ${collapsedPanels.properties ? 'bottom-[32px] w-10' : 'bottom-[32px] w-[268px]'}`}
        style={{
          background: 'color-mix(in srgb, var(--bg-elevated) 94%, transparent)',
          border: '1px solid var(--border-primary)',
          boxShadow: '0 12px 32px rgba(0,0,0,.22)',
          backdropFilter: 'blur(18px) saturate(130%)',
        }}
        data-testid="workbench-properties-panel"
        data-collapsed={collapsedPanels.properties}
      >
        <div
          className={`border-b py-2.5 ${collapsedPanels.properties ? 'flex justify-center px-1' : 'px-3'}`}
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div
            className={`flex items-center gap-2 ${collapsedPanels.properties ? 'justify-center' : 'justify-between'}`}
          >
            {!collapsedPanels.properties ? (
              <div className="min-w-0">
                <Text variant="caption" weight="semibold">
                  {activeSection === 'primitives'
                    ? '添加组件'
                    : activeSection === 'boolean'
                      ? '布尔运算'
                      : activeSection === 'geometry'
                        ? '几何参数'
                        : '对象属性'}
                </Text>
                <Text variant="caption" color="tertiary" className="mt-0.5 block truncate">
                  {activeSection === 'primitives'
                    ? '无需先选择模型'
                    : activeSection === 'boolean'
                      ? '选择两个同级组件'
                      : selected
                        ? `${selected.name} · ${OBJECT_TYPE_LABELS[selected.type]}`
                        : '选择一个组件开始'}
                </Text>
              </div>
            ) : null}
            <IconButton
              size="sm"
              title={collapsedPanels.properties ? '展开对象属性' : '折叠对象属性'}
              aria-label={collapsedPanels.properties ? '展开对象属性' : '折叠对象属性'}
              aria-expanded={!collapsedPanels.properties}
              onClick={() => togglePanel('properties')}
            >
              {collapsedPanels.properties ? (
                <TbChevronRight size={15} />
              ) : (
                <TbChevronLeft size={15} />
              )}
            </IconButton>
            {!collapsedPanels.properties ? (
              <IconButton
                size="sm"
                title="关闭建模台"
                aria-label="关闭建模台"
                onClick={closeWorkbench}
              >
                <TbX size={15} />
              </IconButton>
            ) : null}
            {!collapsedPanels.properties && isAgentBusy ? (
              <TbLock size={16} style={{ color: 'var(--color-warning)' }} title="Agent 正在建模" />
            ) : null}
          </div>
          {!collapsedPanels.properties && isAgentBusy ? (
            <div
              className="mt-2 flex items-center gap-1.5 text-[10px]"
              style={{ color: 'var(--color-warning)' }}
            >
              <TbAlertTriangle size={13} /> Agent 正在建模，保存已锁定
            </div>
          ) : null}
        </div>
        {!collapsedPanels.properties ? (
          <div className="min-h-0 flex-1 overflow-auto px-3 py-3">
            {sourceConflict ? (
              <div role="alert" className="mb-3 text-xs" style={{ color: 'var(--color-warning)' }}>
                模型已更新，当前草稿不能覆盖新版本。
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setIsDirty(false);
                    setDraftSource(source);
                    onRender?.(source);
                  }}
                >
                  放弃草稿并重新载入
                </Button>
              </div>
            ) : null}
            {activeSection === 'transform' && selectedIds.size > 1 ? (
              <div className="space-y-3 text-xs" style={{ color: 'var(--text-secondary)' }}>
                {transformTool === 'select' ? (
                  <div
                    className="rounded-lg border px-3 py-4 text-center"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    请选择移动、旋转或缩放工具
                  </div>
                ) : (
                  <>
                    <Text weight="semibold">已选择 {selectedIds.size} 个组件</Text>
                    <p>
                      拖动视口手柄可统一移动、旋转或缩放所选组件。松手应用到草稿，Esc 取消拖动。
                    </p>
                    <p>在模型树中选择组件；Shift / Ctrl / Cmd 点击可加减选择。</p>
                  </>
                )}
              </div>
            ) : (selected && selectedTransform) ||
              activeSection === 'primitives' ||
              activeSection === 'boolean' ? (
              <div className="space-y-4">
                {selected && activeSection !== 'primitives' && activeSection !== 'boolean' ? (
                  <div className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                    {selected.type === 'instance'
                      ? '独立实例 · 变换仅作用于当前调用，共享组件定义保持不变。'
                      : selected.type === 'generator'
                        ? '生成器 · 当前操作作用于整个生成结果。'
                        : selected.type === 'boolean' || selected.type === 'group'
                          ? '父对象 · 变换、隐藏与锁定会作用于全部子对象。'
                          : '参数化对象 · 可单独调整几何和变换。'}
                    <span className="mt-1 block">
                      {selected.parentId ? '坐标相对于父对象' : '坐标相对于场景'} · 第{' '}
                      {selected.line} 行
                    </span>
                    {workbenchResultOwner(selected, activeComponents) ? (
                      <span className="mt-1 block">
                        作为运算输入，显示由结果对象控制；几何与变换仍可单独调整。
                      </span>
                    ) : null}
                    {selectionLocked ? <span className="mt-1 block">对象或父级已锁定</span> : null}
                  </div>
                ) : null}
                {activeSection === 'geometry' &&
                selected &&
                Object.keys(geometryParameters).length > 0 ? (
                  <div
                    className="rounded-lg border p-2.5"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      background: 'color-mix(in srgb, var(--bg-secondary) 70%, transparent)',
                    }}
                    data-workbench-section="geometry"
                  >
                    <div className="mb-2 flex items-center justify-between">
                      <div
                        className="text-[10px] font-semibold uppercase tracking-[0.12em]"
                        style={{ color: 'var(--text-tertiary)' }}
                      >
                        几何参数
                      </div>
                      <TbCube size={14} style={{ color: 'var(--accent-primary)' }} />
                    </div>
                    {geometryDraft.size ? (
                      <div className="mb-2 grid grid-cols-3 gap-1.5">
                        {geometryDraft.size.map((value, index) => (
                          <label key={AXIS_NAMES[index]}>
                            <span
                              className="mb-1 block text-[10px]"
                              style={{ color: 'var(--text-tertiary)' }}
                            >
                              {AXIS_NAMES[index]}
                            </span>
                            <input
                              type="number"
                              min="0.01"
                              step="1"
                              value={value}
                              onChange={(event) => updateGeometrySize(index, event.target.value)}
                              disabled={editingDisabled}
                              className="h-8 w-full rounded border px-2 text-xs outline-none"
                              style={{
                                background: 'var(--bg-primary)',
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--text-primary)',
                              }}
                              aria-label={`尺寸 ${AXIS_NAMES[index]}`}
                            />
                          </label>
                        ))}
                      </div>
                    ) : null}
                    <div className="grid grid-cols-2 gap-1.5">
                      {(['height', 'radius', 'radius2'] as const)
                        .filter((key) => geometryDraft[key] !== undefined)
                        .map((key) => (
                          <label key={key}>
                            <span
                              className="mb-1 block text-[10px]"
                              style={{ color: 'var(--text-tertiary)' }}
                            >
                              {key === 'height' ? '高度' : key === 'radius2' ? '顶部半径' : '半径'}
                            </span>
                            <input
                              type="number"
                              min="0.01"
                              step="1"
                              value={geometryDraft[key]}
                              onChange={(event) => updateGeometryNumber(key, event.target.value)}
                              disabled={editingDisabled}
                              className="h-8 w-full rounded border px-2 text-xs outline-none"
                              style={{
                                background: 'var(--bg-primary)',
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--text-primary)',
                              }}
                              aria-label={
                                key === 'height' ? '高度' : key === 'radius2' ? '顶部半径' : '半径'
                              }
                            />
                          </label>
                        ))}
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      className="mt-2 w-full"
                      onClick={stageGeometry}
                      disabled={editingDisabled}
                    >
                      应用几何参数到草稿
                    </Button>
                  </div>
                ) : null}
                {activeSection === 'transform' &&
                selected &&
                selectedTransform &&
                activeTransformGroup
                  ? [activeTransformGroup].map((group) => (
                      <div
                        key={group}
                        data-workbench-section={group === 'position' ? 'transform' : undefined}
                      >
                        <div
                          className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.12em]"
                          style={{ color: 'var(--text-tertiary)' }}
                        >
                          {AXIS_LABELS[group]}
                        </div>
                        <div className="grid grid-cols-3 gap-1.5">
                          {AXIS_NAMES.map((axis, index) => (
                            <label key={axis} className="min-w-0">
                              <span
                                className="mb-1 block text-[10px]"
                                style={{
                                  color:
                                    group === 'position'
                                      ? 'var(--text-secondary)'
                                      : 'var(--text-tertiary)',
                                }}
                              >
                                {axis}
                              </span>
                              <input
                                type="number"
                                step={group === 'scale' ? '0.1' : '1'}
                                value={transformValue(selectedTransform, group, index)}
                                onChange={(event) =>
                                  updateTransform(group, index, event.target.value)
                                }
                                disabled={editingDisabled}
                                className="h-8 w-full rounded border px-2 text-xs outline-none"
                                style={{
                                  background: 'var(--bg-secondary)',
                                  borderColor: 'var(--border-subtle)',
                                  color: 'var(--text-primary)',
                                }}
                                aria-label={`${AXIS_LABELS[group]} ${axis}`}
                              />
                            </label>
                          ))}
                        </div>
                      </div>
                    ))
                  : null}
                {activeSection === 'transform' &&
                selected &&
                selectedTransform &&
                (activeTransformGroup || mirrorAxis) ? (
                  <>
                    {activeTransformGroup ? (
                      <>
                        <div
                          className="rounded-lg px-2.5 py-2 text-[10px]"
                          style={{
                            color: 'var(--text-tertiary)',
                            background: 'color-mix(in srgb, var(--accent-primary) 8%, transparent)',
                          }}
                        >
                          当前调整暂存为草稿，点击“保存模型”保存更改。
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          className="w-full"
                          onClick={stageTransform}
                          disabled={editingDisabled || !hasChanges}
                        >
                          应用变换到草稿
                        </Button>
                      </>
                    ) : null}

                    <div className="border-t pt-3" style={{ borderColor: 'var(--border-subtle)' }}>
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <div
                          className="text-[10px] font-semibold uppercase tracking-[0.12em]"
                          style={{ color: 'var(--text-tertiary)' }}
                        >
                          镜像轴
                        </div>
                        <div className="flex items-center gap-1">
                          {(['x', 'y', 'z'] as WorkbenchMirrorAxis[]).map((axis) => (
                            <Button
                              key={axis}
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-7 min-w-7 px-2 text-[10px] uppercase"
                              style={modeButtonStyle(mirrorAxis === axis)}
                              onClick={() => setMirrorAxis(axis)}
                              disabled={editingDisabled}
                            >
                              {axis}
                            </Button>
                          ))}
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        className="w-full gap-1.5"
                        onClick={stageMirror}
                        disabled={editingDisabled || !mirrorAxis}
                      >
                        <TbFlipHorizontal size={14} />
                        应用镜像到草稿
                      </Button>
                    </div>
                  </>
                ) : activeSection === 'transform' && !activeTransformGroup && !mirrorAxis ? (
                  <div
                    className="rounded-lg border px-3 py-4 text-center text-xs"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-tertiary)',
                      background: 'color-mix(in srgb, var(--bg-secondary) 70%, transparent)',
                    }}
                  >
                    请选择移动、旋转或缩放工具
                  </div>
                ) : null}

                {activeSection === 'primitives' ? (
                  <div
                    className="border-t pt-3"
                    style={{ borderColor: 'var(--border-subtle)' }}
                    data-workbench-section="primitives"
                  >
                    <div
                      className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.12em]"
                      style={{ color: 'var(--text-tertiary)' }}
                    >
                      添加参数化组件
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {(['cube', 'cylinder', 'sphere', 'cone'] as WorkbenchPrimitive[]).map(
                        (primitive) => (
                          <Button
                            key={primitive}
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="justify-start border"
                            style={{ border: '1px solid var(--border-subtle)' }}
                            onClick={() => stagePrimitive(primitive)}
                            disabled={editingDisabled}
                          >
                            +{' '}
                            {primitive === 'cube'
                              ? '立方体'
                              : primitive === 'cylinder'
                                ? '圆柱体'
                                : primitive === 'sphere'
                                  ? '球体'
                                  : '圆锥体'}
                          </Button>
                        )
                      )}
                    </div>
                  </div>
                ) : null}

                {activeSection === 'boolean' ? (
                  <div
                    className="border-t pt-3"
                    style={{ borderColor: 'var(--border-subtle)' }}
                    data-workbench-section="boolean"
                  >
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <div
                        className="text-[10px] font-semibold uppercase tracking-[0.12em]"
                        style={{ color: 'var(--text-tertiary)' }}
                      >
                        布尔运算
                      </div>
                      <select
                        value={booleanOperation}
                        onChange={(event) =>
                          setBooleanOperation(event.target.value as WorkbenchBooleanOperation)
                        }
                        disabled={editingDisabled}
                        className="h-7 rounded border px-1.5 text-[10px]"
                        style={{
                          background: 'var(--bg-secondary)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-primary)',
                        }}
                        aria-label="布尔操作"
                      >
                        <option value="difference">差集</option>
                        <option value="union">并集</option>
                        <option value="intersection">交集</option>
                      </select>
                    </div>
                    <select
                      value={operandId ?? ''}
                      onChange={(event) => setOperandId(event.target.value || null)}
                      disabled={editingDisabled || !siblingOperands.length}
                      className="mb-1.5 h-8 w-full rounded border px-2 text-xs"
                      style={{
                        background: 'var(--bg-secondary)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                      aria-label="布尔第二个组件"
                    >
                      <option value="">选择第二个组件…</option>
                      {siblingOperands.map((component) => (
                        <option key={component.id} value={component.id}>
                          {component.name} · 第 {component.line} 行
                        </option>
                      ))}
                    </select>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      className="w-full"
                      onClick={stageBoolean}
                      disabled={editingDisabled || !selected || !operand}
                    >
                      应用{' '}
                      {booleanOperation === 'difference'
                        ? '差集'
                        : booleanOperation === 'union'
                          ? '并集'
                          : '交集'}{' '}
                      到草稿
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="flex h-full items-center justify-center text-center">
                <Text variant="caption" color="tertiary">
                  点击模型或在模型树中选择组件
                </Text>
              </div>
            )}
          </div>
        ) : null}
        {!collapsedPanels.properties ? (
          <div
            className="flex items-center gap-2 border-t px-3 py-2"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="flex-1 gap-1.5"
              onClick={resetTransform}
              disabled={!selected || editingDisabled || !hasChanges}
            >
              <TbRefresh size={14} /> 重置
            </Button>
            <Button
              type="button"
              size="sm"
              variant="primary"
              className="flex-1 gap-1.5"
              onClick={saveDraft}
              disabled={isAgentBusy || sourceConflict || !isDirty}
              data-testid="workbench-save"
            >
              <TbDeviceFloppy size={14} /> 保存模型
            </Button>
          </div>
        ) : null}
      </div>

      <div
        className="pointer-events-auto absolute inset-x-0 bottom-0 z-20 flex h-[32px] items-center gap-2 border-t px-3 text-[9px] leading-none"
        style={{
          background: 'color-mix(in srgb, var(--bg-elevated) 96%, transparent)',
          borderColor: 'var(--border-primary)',
          color: 'var(--text-tertiary)',
          backdropFilter: 'blur(18px) saturate(130%)',
        }}
        data-testid="workbench-statusbar"
      >
        <span className="flex items-center gap-1.5">
          <span
            className="h-1.5 w-1.5 rounded-full"
            style={{ background: isDirty ? 'var(--color-warning)' : 'var(--color-success)' }}
          />
          {isDirty ? '草稿未保存' : '已保存'}
        </span>
        <span>{sceneObjects.length} 个组件</span>
        <span className="hidden md:inline">
          {selectedIds.size ? `已选 ${selectedIds.size} 个组件` : '未选择组件'}
        </span>
        <span className="hidden lg:inline">
          模型树选择 · Shift 加减选 · 左键旋转 · 右键平移 · 滚轮缩放
        </span>
        <span className="ml-auto">Ctrl/Cmd + S 保存</span>
      </div>
    </div>
  );
}
