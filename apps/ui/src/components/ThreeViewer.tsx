import type { WorkbenchViewportBridge } from './three-viewer/workbench/workbenchViewportBridge';
import type { WorkbenchComponentBounds } from '../services/componentWorkbench';
import { useProjectStore } from '../stores/projectStore';
import { useAuthSession } from '../stores/authStore';
import { productionDraftKey } from '../services/production/draft';
import { useReferenceAssets } from '../hooks/useReferenceAssets';
import './three-viewer/PreviewToolbar.css';
import { ReferenceAssetsPanel } from './ReferenceAssetsPanel';
import { ReferenceAssetLayer, type ReferencePick } from './ReferenceAssetLayer';
import { referenceWorldBounds } from '../services/referenceAssets/document';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import {
  CameraControls,
  ContactShadows,
  GizmoHelper,
  GizmoViewcube,
  Grid,
  Html,
  Line,
  OrthographicCamera,
  PerspectiveCamera,
} from '@react-three/drei';
import type { CameraControls as CameraControlsType } from '@react-three/drei';
import * as THREE from 'three';
import { RoomEnvironment } from 'three-stdlib';
import { useTheme } from '../contexts/ThemeContext';
import { getPreviewSceneStyle, type PreviewSceneStyle } from '../services/previewSceneConfig';
import { useI18n } from '../i18n';
import {
  buildModelFrameFromSourceBox,
  boxFitsCameraView,
  boxUnderfillsCameraView,
  derivePreviewAxisMetrics,
  derivePreviewFramingMetrics,
  derivePreviewGridMetrics,
  getExpandedFitBox,
  getFitPaddingOptions,
  SIGNIFICANT_SHRINK_RATIO,
  type ModelFrame,
} from '../services/previewFraming';
import {
  createPreviewAxesOverlay,
  disposePreviewAxesOverlay,
  type PreviewAxisLabelVisibility,
} from '../services/previewAxes';
import {
  buildPreview3dObject,
  loadOffPreviewModelFromUrl,
  type BuiltPreview3dObject,
  type ParsedPreview3dModel,
} from '../services/preview3dModel';
import { threeToOpenScadDelta } from '../services/coordinateTransform';
import { createViewerInteractionConfig, VIEWER_CONTROL_ACTIONS } from './viewerInteractionConfig';
import { ViewerToolPalette } from './three-viewer/ViewerToolPalette';
import { SectionClipRedraw } from './three-viewer/SectionClipRedraw';
import { VIEWER_TOOLS } from './three-viewer/viewerToolRegistry';
import { ToolPanel } from './three-viewer/panels/ToolPanel';
import {
  createMeasurementRecord3D,
  formatMeasurementSummary3D,
  getMeasurementMidpoint3D,
  resolveMeasurementPick3D,
} from './three-viewer/measurementController3d';
import { ViewerMaterialManager } from './three-viewer/materialManager';
import {
  createSelectionStateFromRaycast,
  robustRaycastLoadedModel,
  shouldRaycastHover,
  type RaycastResult,
} from './three-viewer/selectionController';
import {
  clampSectionOffset,
  createClippingPlane,
  createDefaultSectionPlaneState,
  getSectionAxisBounds,
  getSectionPlaneVisualTransform,
} from './three-viewer/sectionPlaneController';
import { useThreeViewerAnalytics } from './three-viewer/useThreeViewerAnalytics';
import { useAnalytics } from '../analytics/runtime';
import type {
  InteractionMode,
  LoadedPreviewModel,
  MeasurementDraft3D,
  MeasurementRecord3D,
  SectionAxis,
  SectionPlaneState,
  SelectionState,
} from './three-viewer/types';
import { TbAlertTriangle, TbCube, TbPrinter, TbTool, TbX } from 'react-icons/tb';
import type { ToolContextPanelProps } from './three-viewer/types';
import { updateSetting, useSettings } from '../stores/settingsStore';
import {
  detectHardwareRenderingCapabilities,
  resolveRenderBackend,
  type RenderBackend,
} from '../services/hardwareRendering';
import { createWebGpuRenderer, deferWebGpuResourceDisposal } from '../services/webGpuRenderer';
import {
  getPreviewRenderRequestRevision,
  recordPreviewTiming,
  stopPreviewRenderTiming,
} from '../services/renderTiming';
import { RenderTimingBadge } from './three-viewer/RenderTimingBadge';
import { getPreviewRenderStatus } from './three-viewer/previewRenderStatus';
import {
  usePreviewModelLoadState,
  usePreviewRenderRequestRevision,
} from './three-viewer/usePreviewModelLoadState';
import { Button, IconButton, Text } from './ui';
import { PreviewLoading } from './PreviewLoading';
import {
  AnnotateIcon,
  FitViewIcon,
  OrthographicIcon,
  ParametersIcon,
  FullscreenExitIcon,
  ShadowsIcon,
  WireframeIcon,
  ZoomFitIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from './icons/PreviewToolIcons';
import { useFullscreen } from '../hooks/useFullscreen';
import { useMobileLayout } from '../hooks/useMobileLayout';
import {
  AnnotationOverlay,
  AnnotationPanel,
  composeAnnotatedImage,
  createAnnotationAttachmentFile,
  exportAnnotationOverlayDataUrl,
  normalizeViewerPoint,
  useViewerAnnotationSession,
  type ViewerAnnotationAttachResult,
} from './viewer-annotation';
import { notifyError, notifySuccess } from '../utils/notifications';
import type Konva from 'konva';
import { PrintCheckPanel, type MeshRepairStatus } from './PrintCheckPanel';
import { usePrintAnalysis } from './three-viewer/usePrintAnalysis';
const ProductionCheckPanel = lazy(() =>
  import('./ProductionCheckPanel').then((module) => ({ default: module.ProductionCheckPanel }))
);
import { ProductionResultOverlay, type ProductionVisualization } from './ProductionResultOverlay';
import {
  createMeshIssueOverlayGeometry,
  createOverhangOverlayGeometry,
  DEFAULT_PRINT_ENVIRONMENT,
  recommendPrintOrientation,
  type PrintEnvironment,
  type PrintIssue,
  type PrintStrategy,
} from '../services/printAnalysis';
import {
  createLoadedModelFromGeometry,
  exportRepairedModel,
  repairMesh,
  type MeshRepairReport,
} from '../services/meshRepair';
import { getPlatform } from '../platform';
import { getExportFilename } from '../utils/exportFilename';
import { ModelingWorkbench } from './three-viewer/ModelingWorkbench';
import { WorkbenchSelectionModel } from './three-viewer/workbench/WorkbenchSelectionModel';
import { WorkbenchViewportTracker } from './three-viewer/workbench/WorkbenchViewportTracker';
import { type WorkbenchComponent, type WorkbenchTransform } from '../services/componentWorkbench';
import type { TransformOverlayState } from './three-viewer/workbench/workbenchTransformOverlayTypes';

interface ThreeViewerProps {
  productionFilePath?: string;
  renderTimingTargetKey?: string;
  preview3dPath: string;
  isLoading?: boolean;
  renderCancelled?: boolean;
  onCancelRender?: () => void;
  viewerId?: string;
  onVisualReady?: () => void;
  hasCurrentModelApiKey: boolean;
  canAttachToAi: boolean;
  onAttachToAi: (file: File) => Promise<ViewerAnnotationAttachResult>;
  simplifiedUi?: boolean;
  parametersOpen?: boolean;
  onToggleParameters?: () => void;
  sourceCode?: string;
  onSourceCodeChange?: (source: string) => void;
  isAgentBusy?: boolean;
  onModelingRender?: (sourceCode?: string) => void;
  workspacePanelControl?: ReactNode;
}

const introAnimatedViewerIds = new Set<string>();

const EMPTY_SELECTION: SelectionState = {
  objectUuid: null,
  point: null,
  normal: null,
  bounds: null,
};

const INITIAL_DRAFT: MeasurementDraft3D = {
  status: 'idle',
  start: null,
  current: null,
  snapKind: null,
  axisLock: null,
};

declare global {
  interface Window {
    __TEST_PREVIEW__?: {
      currentFits: boolean;
      fitCount: number;
      maxDim: number | null;
      modelVersion: string | null;
      orthographic: boolean;
      cameraFar: number | null;
      cameraZoom: number | null;
      gridCellSize: number | null;
      gridSectionSize: number | null;
      axisExtent: number | null;
      axisMinorStep: number | null;
      axisMajorStep: number | null;
      axisLabelStep: number | null;
      axesVisible: boolean;
      axisLabelsVisible: boolean;
      cameraPosition: [number, number, number] | null;
      cameraTarget: [number, number, number] | null;
      interactionMode: InteractionMode;
      selectionActive: boolean;
      measurementCount: number;
      sectionEnabled: boolean;
      sectionAxis: SectionAxis | null;
      sectionOffset: number | null;
    };
  }
}

function formatVector3(vector: THREE.Vector3 | null) {
  if (!vector) {
    return 'n/a';
  }

  const formatValue = (value: number) =>
    (Math.abs(value) >= 100 ? value.toFixed(1) : value.toFixed(2))
      .replace(/\.00$/, '')
      .replace(/(\.\d)0$/, '$1');

  return `x ${formatValue(vector.x)}  y ${formatValue(vector.y)}  z ${formatValue(vector.z)}`;
}

function Preview3DModel({
  url,
  wireframe,
  sceneStyle,
  useModelColors,
  onModelFrameChange,
  onModelChange,
  onLoadError,
  loadingCancelled,
  retryRevision,
}: {
  url: string;
  wireframe: boolean;
  sceneStyle: PreviewSceneStyle;
  useModelColors: boolean;
  onModelFrameChange: (frame: ModelFrame | null) => void;
  onModelChange: (model: LoadedPreviewModel | null) => void;
  onLoadError: (url: string, requestRevision: number) => void;
  loadingCancelled: boolean;
  retryRevision: number;
}) {
  const [parsedModel, setParsedModel] = useState<ParsedPreview3dModel | null>(null);
  const [completeModel, setCompleteModel] = useState<ParsedPreview3dModel | null>(null);
  const [staleLoadRetry, setStaleLoadRetry] = useState(0);
  const renderer = useThree((state) => state.gl);

  useEffect(() => {
    if (loadingCancelled) return;
    const loadRequestRevision = getPreviewRenderRequestRevision(url);
    let cancelled = false;
    const controller = new AbortController();
    void loadOffPreviewModelFromUrl({
      url,
      fallbackColor: sceneStyle.modelColor,
      version: url,
      signal: controller.signal,
      onPreview: (model) => {
        if (cancelled) {
          model.dispose();
          return;
        }
        setParsedModel(model);
      },
    })
      .then((model) => {
        if (cancelled) {
          model.dispose();
          return;
        }

        setCompleteModel(model);

        // Dispose the previous parsed model from the effect cleanup below.
        // Releasing its GPU geometries inside the state updater can happen
        // before React commits the replacement, while the old scene is still
        // being submitted by WebGPU.
        setParsedModel(model);
      })
      .catch((error) => {
        if (!cancelled) {
          if (getPreviewRenderRequestRevision(url) !== loadRequestRevision) {
            // The same artifact was requested again while its previous fetch was
            // pending. Retry that current request instead of publishing stale failure.
            setStaleLoadRetry((attempt) => attempt + 1);
            return;
          }
          onModelFrameChange(null);
          onModelChange(null);
          onLoadError(url, loadRequestRevision);
          console.error('Error loading OFF preview:', error);
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    loadingCancelled,
    onLoadError,
    onModelChange,
    onModelFrameChange,
    sceneStyle.modelColor,
    retryRevision,
    staleLoadRetry,
    url,
  ]);

  useEffect(() => {
    return () => {
      if (parsedModel) {
        deferWebGpuResourceDisposal(renderer, () => parsedModel.dispose());
      }
      onModelChange(null);
      onModelFrameChange(null);
    };
  }, [onModelChange, onModelFrameChange, parsedModel, renderer]);

  const builtModel = useMemo<BuiltPreview3dObject | null>(() => {
    if (!parsedModel) {
      return null;
    }

    const buildStartedAt = performance.now();
    const model = buildPreview3dObject({
      parsed: parsedModel,
      sceneStyle,
      useModelColors,
      wireframe,
    });
    recordPreviewTiming(url, 'threeBuildMs', performance.now() - buildStartedAt);
    return model;
  }, [parsedModel, sceneStyle, url, useModelColors, wireframe]);

  useEffect(() => {
    if (!builtModel || !parsedModel) {
      return;
    }

    onModelFrameChange(parsedModel.frame);
    onModelChange({
      root: builtModel.root,
      meshes: builtModel.meshes,
      bounds: parsedModel.frame.box.clone(),
      size: parsedModel.frame.size.clone(),
      center: parsedModel.frame.center.clone(),
      diagonal: parsedModel.frame.size.length(),
      version: parsedModel.frame.version,
      isComplete: parsedModel === completeModel,
    });
  }, [builtModel, completeModel, onModelChange, onModelFrameChange, parsedModel]);

  useEffect(
    () => () => {
      if (builtModel) {
        deferWebGpuResourceDisposal(renderer, () => builtModel.dispose());
      }
    },
    [builtModel, renderer]
  );

  if (!builtModel) {
    return null;
  }

  // Resource ownership stays with the explicit cleanup above. R3F's default
  // primitive disposal can destroy buffers before WebGPU has finished submit.
  return <primitive object={builtModel.root} dispose={null} />;
}

function SelectionBoundsOverlay({
  bounds,
  color,
  opacity = 0.9,
}: {
  bounds: THREE.Box3;
  color: string;
  opacity?: number;
}) {
  const { center, size } = useMemo(() => {
    const safeSize = bounds.getSize(new THREE.Vector3());
    return {
      center: bounds.getCenter(new THREE.Vector3()),
      size: new THREE.Vector3(
        Math.max(safeSize.x, 0.001),
        Math.max(safeSize.y, 0.001),
        Math.max(safeSize.z, 0.001)
      ),
    };
  }, [bounds]);

  return (
    <mesh position={center.toArray()} renderOrder={25}>
      <boxGeometry args={[size.x, size.y, size.z]} />
      <meshBasicMaterial color={color} wireframe transparent opacity={opacity} depthTest={false} />
    </mesh>
  );
}

function BasicMeasurementLine({ points, color }: { points: THREE.Vector3[]; color: string }) {
  const geometry = useMemo(() => new THREE.BufferGeometry().setFromPoints(points), [points]);
  const material = useMemo(
    () => new THREE.LineBasicMaterial({ color, depthTest: false, depthWrite: false }),
    [color]
  );
  const line = useMemo(() => new THREE.Line(geometry, material), [geometry, material]);

  useEffect(
    () => () => {
      geometry.dispose();
      material.dispose();
    },
    [geometry, material]
  );

  return <primitive object={line} renderOrder={27} />;
}

function MeasurementLine({
  points,
  color,
  lineWidth = 1.5,
  dashed = false,
  dashSize,
  gapSize,
  rendererBackend,
}: {
  points: THREE.Vector3[];
  color: string;
  lineWidth?: number;
  dashed?: boolean;
  dashSize?: number;
  gapSize?: number;
  rendererBackend: RenderBackend;
}) {
  if (rendererBackend === 'webgpu') {
    return <BasicMeasurementLine points={points} color={color} />;
  }

  return (
    <Line
      points={points.map((point) => point.toArray())}
      color={color}
      lineWidth={lineWidth}
      dashed={dashed}
      dashSize={dashSize}
      gapSize={gapSize}
    />
  );
}

function MeasurementOverlay3D({
  measurements,
  draft,
  selectedMeasurementId,
  model,
  accentColor,
  accentHoverColor,
  unit,
  distanceLabel,
  rendererBackend,
}: {
  measurements: MeasurementRecord3D[];
  draft: MeasurementDraft3D;
  selectedMeasurementId: string | null;
  model: LoadedPreviewModel | null;
  accentColor: string;
  accentHoverColor: string;
  unit: import('../stores/settingsStore').MeasurementUnit;
  distanceLabel: string;
  rendererBackend: RenderBackend;
}) {
  const markerRadius = Math.max((model?.diagonal ?? 10) * 0.008, 0.15);

  return (
    <group name="overlayContainer">
      {measurements.map((measurement) => {
        const selected = measurement.id === selectedMeasurementId;
        const color = selected ? accentHoverColor : accentColor;
        const midpoint = getMeasurementMidpoint3D(measurement);
        return (
          <group key={measurement.id}>
            <MeasurementLine
              points={[measurement.start, measurement.end]}
              color={color}
              lineWidth={selected ? 2.5 : 1.5}
              rendererBackend={rendererBackend}
            />
            {[measurement.start, measurement.end].map((point, index) => (
              <Html
                key={`${measurement.id}-${index}`}
                position={point.toArray()}
                style={{ pointerEvents: 'none' }}
              >
                <div
                  style={{
                    width: '8px',
                    height: '8px',
                    borderRadius: '50%',
                    backgroundColor: color,
                    transform: 'translate(-50%, -50%)',
                    boxSizing: 'border-box',
                  }}
                />
              </Html>
            ))}
            <Html position={midpoint.toArray()} center distanceFactor={12}>
              <div
                style={{
                  padding: '3px 7px',
                  borderRadius: '5px',
                  border: '1px solid var(--border-primary)',
                  background: 'var(--bg-elevated)',
                  color: 'var(--text-primary)',
                  fontSize: '11px',
                  fontWeight: 500,
                  whiteSpace: 'nowrap',
                }}
              >
                {formatMeasurementSummary3D(measurement, unit, distanceLabel)}
              </div>
            </Html>
          </group>
        );
      })}

      {draft.status === 'placing-end' && draft.start && draft.current ? (
        <group>
          <MeasurementLine
            points={[draft.start, draft.current]}
            color={accentColor}
            lineWidth={1.5}
            dashed
            dashSize={markerRadius * 3}
            gapSize={markerRadius * 2}
            rendererBackend={rendererBackend}
          />
          {[draft.start, draft.current].map((point, index) => (
            <Html
              key={`draft-${index}`}
              position={point.toArray()}
              style={{ pointerEvents: 'none' }}
            >
              <div
                style={{
                  width: '8px',
                  height: '8px',
                  borderRadius: '50%',
                  backgroundColor: accentColor,
                  transform: 'translate(-50%, -50%)',
                  boxSizing: 'border-box',
                }}
              />
            </Html>
          ))}
          <Html
            position={getMeasurementMidpoint3D({
              start: draft.start,
              end: draft.current,
            }).toArray()}
            center
            distanceFactor={12}
          >
            <div
              style={{
                padding: '3px 7px',
                borderRadius: '5px',
                border: '1px solid var(--border-primary)',
                background: 'var(--bg-elevated)',
                color: 'var(--text-primary)',
                fontSize: '11px',
                fontWeight: 500,
                whiteSpace: 'nowrap',
              }}
            >
              {formatMeasurementSummary3D(
                createMeasurementRecord3D(draft.start, draft.current, 0),
                unit,
                distanceLabel
              )}
            </div>
          </Html>
        </group>
      ) : null}

      {(draft.status === 'placing-start' || draft.status === 'placing-end') && draft.current ? (
        <Html position={draft.current.toArray()} style={{ pointerEvents: 'none' }}>
          <div style={{ position: 'relative', transform: 'translate(-50%, -50%)' }}>
            <div
              style={{
                width: '14px',
                height: '14px',
                borderRadius: '50%',
                border: `1.5px solid ${accentColor}`,
                boxSizing: 'border-box',
                opacity: 0.85,
              }}
            />
            {draft.snapKind ? (
              <div
                style={{
                  position: 'absolute',
                  bottom: '100%',
                  left: '50%',
                  transform: 'translateX(-50%)',
                  marginBottom: '4px',
                  fontSize: '11px',
                  fontFamily: 'monospace',
                  color: accentColor,
                  whiteSpace: 'nowrap',
                  textShadow: '0 0 4px var(--bg-primary), 0 0 4px var(--bg-primary)',
                  lineHeight: 1,
                }}
              >
                Snap: {draft.snapKind}
              </div>
            ) : null}
          </div>
        </Html>
      ) : null}
    </group>
  );
}

function BBoxOverlay({ bounds }: { bounds: THREE.Box3 }) {
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());

  return (
    <group name="bboxOverlay">
      <SelectionBoundsOverlay bounds={bounds} color="#a855f7" opacity={0.8} />
      <Html position={[center.x + size.x / 2, center.y, center.z]} center distanceFactor={14}>
        <LabelBadge text={`X ${size.x.toFixed(2)}`} />
      </Html>
      <Html position={[center.x, center.y + size.y / 2, center.z]} center distanceFactor={14}>
        <LabelBadge text={`Z ${size.y.toFixed(2)}`} />
      </Html>
      <Html position={[center.x, center.y, center.z + size.z / 2]} center distanceFactor={14}>
        <LabelBadge text={`Y ${size.z.toFixed(2)}`} />
      </Html>
    </group>
  );
}

function LabelBadge({ text }: { text: string }) {
  return (
    <div
      style={{
        padding: '4px 8px',
        borderRadius: '6px',
        border: '1px solid var(--border-primary)',
        background: 'var(--bg-elevated)',
        color: 'var(--text-primary)',
        fontSize: '11px',
        fontWeight: 500,
        whiteSpace: 'nowrap',
      }}
    >
      {text}
    </div>
  );
}

function SectionPlaneOverlay({
  bounds,
  state,
  color,
  label,
}: {
  bounds: THREE.Box3;
  state: SectionPlaneState;
  color: string;
  label: string;
}) {
  const visual = useMemo(() => getSectionPlaneVisualTransform(bounds, state), [bounds, state]);

  return (
    <group name="sectionPlaneHelper">
      <mesh position={visual.position.toArray()} quaternion={visual.quaternion} renderOrder={22}>
        <planeGeometry args={[visual.size, visual.size]} />
        <meshBasicMaterial
          color={color}
          transparent
          opacity={0.14}
          side={THREE.DoubleSide}
          depthWrite={false}
        />
      </mesh>
      <Html position={visual.position.toArray()} center distanceFactor={12}>
        <LabelBadge
          text={`${label} ${{ x: 'X', y: 'Z', z: 'Y' }[state.axis] ?? state.axis.toUpperCase()}`}
        />
      </Html>
    </group>
  );
}

function ViewerInteractionController({
  mode,
  model,
  snapEnabled,
  draft,
  onHoverChange,
  onSelectionChange,
  onDraftChange,
  onCommitMeasurement,
}: {
  mode: InteractionMode;
  model: LoadedPreviewModel | null;
  snapEnabled: boolean;
  draft: MeasurementDraft3D;
  onHoverChange: (selection: SelectionState) => void;
  onSelectionChange: (selection: SelectionState) => void;
  onDraftChange: (draft: MeasurementDraft3D) => void;
  onCommitMeasurement: (measurement: MeasurementRecord3D) => void;
}) {
  const camera = useThree((state) => state.camera);
  const gl = useThree((state) => state.gl);
  const pointerDownRef = useRef<{ x: number; y: number } | null>(null);
  const isDraggingRef = useRef(false);
  const lastHoverRaycastAtRef = useRef(0);

  useEffect(() => {
    const dom = gl.domElement;
    const raycaster = new THREE.Raycaster();

    const resolveRaycast = (event: PointerEvent): RaycastResult | null => {
      const rect = dom.getBoundingClientRect();
      return robustRaycastLoadedModel({
        clientX: event.clientX,
        clientY: event.clientY,
        rect,
        camera,
        model,
        raycaster,
      });
    };

    const handlePointerMove = (event: PointerEvent) => {
      const pointerDown = pointerDownRef.current;
      if (
        pointerDown &&
        Math.hypot(event.clientX - pointerDown.x, event.clientY - pointerDown.y) > 4
      ) {
        isDraggingRef.current = true;
      }

      if (mode === 'orbit' || mode === 'measure-bbox') {
        const now = performance.now();
        if (!shouldRaycastHover(mode, isDraggingRef.current, now, lastHoverRaycastAtRef.current)) {
          return;
        }
        lastHoverRaycastAtRef.current = now;
        onHoverChange(createSelectionStateFromRaycast(model, resolveRaycast(event)));
        return;
      }

      if (mode !== 'measure-distance') {
        return;
      }

      const rect = dom.getBoundingClientRect();
      const hit = resolveRaycast(event);
      if (!hit) {
        return;
      }

      const resolved = resolveMeasurementPick3D({
        intersection: hit.intersection,
        camera,
        rect,
        clientX: event.clientX,
        clientY: event.clientY,
        snapEnabled,
        lockAxis: draft.status === 'placing-end' && event.shiftKey,
        start: draft.start,
        preferredAxis: draft.axisLock,
      });

      onDraftChange({
        ...draft,
        current: resolved.point.clone(),
        snapKind: resolved.snapKind,
        axisLock: draft.status === 'placing-end' ? resolved.axisLock : null,
      });
    };

    const handlePointerDown = (event: PointerEvent) => {
      pointerDownRef.current = { x: event.clientX, y: event.clientY };
      isDraggingRef.current = false;
    };

    const handlePointerLeave = () => {
      pointerDownRef.current = null;
      isDraggingRef.current = false;
      onHoverChange(EMPTY_SELECTION);
    };

    const handlePointerUp = (event: PointerEvent) => {
      if (!pointerDownRef.current) {
        return;
      }

      const moved =
        Math.hypot(
          event.clientX - pointerDownRef.current.x,
          event.clientY - pointerDownRef.current.y
        ) > 4;
      pointerDownRef.current = null;
      isDraggingRef.current = false;

      if (moved) {
        return;
      }

      const hit = resolveRaycast(event);
      if (!hit) {
        // Raycast can miss at silhouette edges/vertices due to floating-point precision in
        // Three.js triangle intersection. Fall back to the last known hover snap point so
        // that clicks exactly on edges and corners still place a measurement.
        if (mode === 'measure-distance' && draft.current) {
          if (draft.status !== 'placing-end' || !draft.start) {
            onDraftChange({
              status: 'placing-end',
              start: draft.current.clone(),
              current: draft.current.clone(),
              snapKind: draft.snapKind,
              axisLock: null,
            });
          } else {
            onCommitMeasurement(createMeasurementRecord3D(draft.start, draft.current));
            onDraftChange({
              status: 'placing-start',
              start: null,
              current: null,
              snapKind: draft.snapKind,
              axisLock: null,
            });
          }
          return;
        }
        if (mode === 'orbit') {
          onSelectionChange(EMPTY_SELECTION);
        }
        return;
      }

      if (mode === 'orbit' || mode === 'measure-bbox') {
        onSelectionChange(createSelectionStateFromRaycast(model, hit));
        return;
      }

      if (mode !== 'measure-distance') {
        return;
      }

      const rect = dom.getBoundingClientRect();
      const resolved = resolveMeasurementPick3D({
        intersection: hit.intersection,
        camera,
        rect,
        clientX: event.clientX,
        clientY: event.clientY,
        snapEnabled,
        lockAxis: event.shiftKey,
        start: draft.start,
        preferredAxis: draft.axisLock,
      });

      if (draft.status !== 'placing-end' || !draft.start) {
        onDraftChange({
          status: 'placing-end',
          start: resolved.point.clone(),
          current: resolved.point.clone(),
          snapKind: resolved.snapKind,
          axisLock: null,
        });
        return;
      }

      onCommitMeasurement(createMeasurementRecord3D(draft.start, resolved.point));
      onDraftChange({
        status: 'placing-start',
        start: null,
        current: null,
        snapKind: resolved.snapKind,
        axisLock: null,
      });
    };

    const handlePointerCancel = () => {
      pointerDownRef.current = null;
      isDraggingRef.current = false;
    };

    dom.addEventListener('pointermove', handlePointerMove);
    dom.addEventListener('pointerdown', handlePointerDown);
    dom.addEventListener('pointerup', handlePointerUp);
    dom.addEventListener('pointerleave', handlePointerLeave);
    dom.addEventListener('pointercancel', handlePointerCancel);

    return () => {
      dom.removeEventListener('pointermove', handlePointerMove);
      dom.removeEventListener('pointerdown', handlePointerDown);
      dom.removeEventListener('pointerup', handlePointerUp);
      dom.removeEventListener('pointerleave', handlePointerLeave);
      dom.removeEventListener('pointercancel', handlePointerCancel);
    };
  }, [
    camera,
    draft,
    gl.domElement,
    mode,
    model,
    onCommitMeasurement,
    onDraftChange,
    onHoverChange,
    onSelectionChange,
    snapEnabled,
  ]);

  return null;
}

function PreviewCanvasSizeSync({
  surfaceRef,
  renderReady = true,
  timingUrl,
  modelReady,
}: {
  surfaceRef: React.RefObject<HTMLDivElement | null>;
  renderReady?: boolean;
  timingUrl: string;
  modelReady: boolean;
}) {
  const getThreeState = useThree((state) => state.get);
  const invalidate = useThree((state) => state.invalidate);
  const requestRevision = usePreviewRenderRequestRevision(timingUrl);
  const firstFrameKeyRef = useRef<string | null>(null);
  const pendingFrameRef = useRef<number | null>(null);

  useEffect(() => {
    firstFrameKeyRef.current = null;
    // A cached/recomputed unchanged URL still needs one actual displayed frame
    // for this request; no geometry reload or continuous render loop is needed.
    if (renderReady && modelReady && requestRevision) invalidate();
    return () => {
      if (pendingFrameRef.current !== null) cancelAnimationFrame(pendingFrameRef.current);
      pendingFrameRef.current = null;
    };
  }, [invalidate, modelReady, renderReady, requestRevision, timingUrl]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && renderReady && modelReady) invalidate();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [invalidate, modelReady, renderReady]);

  const renderFrame = useCallback(
    (state: ReturnType<typeof getThreeState>) => {
      // WebGPURenderer.renderAsync() must not run alongside Fiber's render loop:
      // both paths build commands against the same device and can leave controls
      // with a rendered but no longer advancing frame. The parent keeps this
      // component gated until the WebGPU backend has finished initializing, so
      // a regular synchronous render is safe here.
      if (renderReady) state.gl.render(state.scene, state.camera);
    },
    [renderReady]
  );

  useEffect(() => {
    if (renderReady) invalidate();
  }, [invalidate, renderReady]);

  useFrame((state) => {
    const surface = surfaceRef.current;
    if (!surface) {
      return;
    }

    const rect = surface.getBoundingClientRect();
    const frameKey = `${timingUrl}\u0000${requestRevision}`;
    if (
      renderReady &&
      modelReady &&
      requestRevision &&
      firstFrameKeyRef.current !== frameKey &&
      pendingFrameRef.current === null &&
      rect.width > 0 &&
      rect.height > 0 &&
      document.visibilityState !== 'hidden'
    ) {
      firstFrameKeyRef.current = frameKey;
      pendingFrameRef.current = requestAnimationFrame(() => {
        pendingFrameRef.current = null;
        const displayedRect = surface.getBoundingClientRect();
        if (
          displayedRect.width <= 0 ||
          displayedRect.height <= 0 ||
          document.visibilityState === 'hidden'
        ) {
          firstFrameKeyRef.current = null;
          return;
        }
        recordPreviewTiming(timingUrl, 'firstFrameMs', undefined, requestRevision);
      });
    }
    const pixelRatio = state.gl.getPixelRatio();
    const expectedPixelWidth = Math.round(rect.width * pixelRatio);
    const expectedPixelHeight = Math.round(rect.height * pixelRatio);
    if (
      rect.width <= 0 ||
      rect.height <= 0 ||
      (Math.abs(state.size.width - rect.width) < 0.5 &&
        Math.abs(state.size.height - rect.height) < 0.5 &&
        Math.abs(state.gl.domElement.width - expectedPixelWidth) <= 1 &&
        Math.abs(state.gl.domElement.height - expectedPixelHeight) <= 1)
    ) {
      return;
    }

    // CSS transitions are sampled immediately before animation frames. Resize
    // observers can arrive a frame later, so update the camera and drawing
    // buffer here before Three renders the next visible frame. CSS owns the
    // fluid display size and therefore cannot stretch a stale fixed-width box.
    state.setSize(rect.width, rect.height, false, rect.top, rect.left);

    // Resizing clears WebGL's backing buffer. Repaint immediately so the
    // compositor never receives an empty transition frame.
    renderFrame(state);
  }, -100);

  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface || typeof ResizeObserver === 'undefined') {
      return;
    }

    const syncSize = () => {
      const rect = surface.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        return;
      }

      // Keep the camera and drawing buffer aligned with the animated surface.
      const state = getThreeState();
      state.setSize(rect.width, rect.height, false, rect.top, rect.left);
      renderFrame(state);
    };

    syncSize();
    const observer = new ResizeObserver(syncSize);
    observer.observe(surface);

    return () => observer.disconnect();
  }, [getThreeState, renderFrame, renderReady, surfaceRef]);

  return null;
}

function ViewerCameraManager({
  cameraControlsRef,
  modelFrame,
  orthographic,
  sceneStyle,
  showAxes,
  showAxisLabels,
  animateInitialFrame,
  interactionMode,
  selectionActive,
  measurementCount,
  sectionState,
}: {
  cameraControlsRef: React.RefObject<CameraControlsType | null>;
  modelFrame: ModelFrame | null;
  orthographic: boolean;
  sceneStyle: PreviewSceneStyle;
  showAxes: boolean;
  showAxisLabels: boolean;
  animateInitialFrame: boolean;
  interactionMode: InteractionMode;
  selectionActive: boolean;
  measurementCount: number;
  sectionState: SectionPlaneState | null;
}) {
  const camera = useThree((state) => state.camera);
  const gl = useThree((state) => state.gl);
  const fitCountRef = useRef(0);
  const hasFramedOnceRef = useRef(false);
  const lastModelVersionRef = useRef<string | null>(null);
  const lastModelMaxDimRef = useRef<number | null>(null);
  const lastProjectionRef = useRef<boolean | null>(null);
  const latestModelFrameRef = useRef<ModelFrame | null>(modelFrame);
  const pendingAutoFitVersionRef = useRef<string | null>(null);
  const isUserControllingRef = useRef(false);
  const currentFitsRef = useRef(true);
  const isDevRuntime = Boolean((import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV);

  latestModelFrameRef.current = modelFrame;

  const publishTestState = useCallback(
    (frame = latestModelFrameRef.current) => {
      if (!isDevRuntime) {
        return;
      }

      currentFitsRef.current = frame ? boxFitsCameraView(camera, frame.box) : true;
      const gridMetrics = derivePreviewGridMetrics(frame);
      const axisMetrics = derivePreviewAxisMetrics(frame, gridMetrics);
      const cameraControls = cameraControlsRef.current;
      const cameraPosition = cameraControls?.getPosition(new THREE.Vector3(), true) ?? null;
      const cameraTarget = cameraControls?.getTarget(new THREE.Vector3(), true) ?? null;

      window.__TEST_PREVIEW__ = {
        currentFits: currentFitsRef.current,
        fitCount: fitCountRef.current,
        maxDim: frame?.maxDim ?? null,
        modelVersion: frame?.version ?? null,
        orthographic,
        cameraFar:
          camera instanceof THREE.PerspectiveCamera || camera instanceof THREE.OrthographicCamera
            ? camera.far
            : null,
        cameraZoom:
          camera instanceof THREE.PerspectiveCamera || camera instanceof THREE.OrthographicCamera
            ? camera.zoom
            : null,
        gridCellSize: gridMetrics.cellSize,
        gridSectionSize: gridMetrics.sectionSize,
        axisExtent: axisMetrics.axisExtent,
        axisMinorStep: axisMetrics.minorStep,
        axisMajorStep: axisMetrics.majorStep,
        axisLabelStep: axisMetrics.labelStep,
        axesVisible: showAxes,
        axisLabelsVisible: showAxes && showAxisLabels,
        cameraPosition: cameraPosition ? tupleFromVector(cameraPosition) : null,
        cameraTarget: cameraTarget ? tupleFromVector(cameraTarget) : null,
        interactionMode,
        selectionActive,
        measurementCount,
        sectionEnabled: sectionState?.enabled ?? false,
        sectionAxis: sectionState?.axis ?? null,
        sectionOffset: sectionState?.enabled ? sectionState.offset : null,
      };
    },
    [
      camera,
      cameraControlsRef,
      isDevRuntime,
      interactionMode,
      measurementCount,
      orthographic,
      sectionState,
      selectionActive,
      showAxes,
      showAxisLabels,
    ]
  );

  const fitModelToView = useCallback(
    (frame: ModelFrame, enableTransition: boolean) => {
      const cameraControls = cameraControlsRef.current;

      if (!cameraControls) {
        return;
      }

      fitCountRef.current += 1;
      pendingAutoFitVersionRef.current = null;
      hasFramedOnceRef.current = true;

      void fitCameraToModel({
        cameraControls,
        frame,
        orthographic,
        sceneStyle,
        enableTransition,
      }).then(() => {
        publishTestState();
      });
    },
    [cameraControlsRef, orthographic, publishTestState, sceneStyle]
  );

  useEffect(() => {
    const cameraControls = cameraControlsRef.current;

    if (!cameraControls) {
      return;
    }

    const handleControlStart = () => {
      isUserControllingRef.current = true;
    };

    const handleRest = () => {
      isUserControllingRef.current = false;

      const pendingVersion = pendingAutoFitVersionRef.current;
      const pendingFrame = latestModelFrameRef.current;

      if (!pendingVersion || !pendingFrame || pendingFrame.version !== pendingVersion) {
        publishTestState();
        return;
      }

      fitModelToView(pendingFrame, true);
    };

    const handleWheel = () => {
      isUserControllingRef.current = true;
    };

    cameraControls.addEventListener('controlstart', handleControlStart);
    cameraControls.addEventListener('rest', handleRest);
    gl.domElement.addEventListener('wheel', handleWheel, { passive: true });

    return () => {
      cameraControls.removeEventListener('controlstart', handleControlStart);
      cameraControls.removeEventListener('rest', handleRest);
      gl.domElement.removeEventListener('wheel', handleWheel);
    };
  }, [cameraControlsRef, fitModelToView, gl.domElement, publishTestState]);

  useEffect(() => {
    publishTestState(modelFrame);

    return () => {
      if (isDevRuntime) {
        delete window.__TEST_PREVIEW__;
      }
    };
  }, [isDevRuntime, modelFrame, publishTestState]);

  useEffect(() => {
    if (!modelFrame) {
      currentFitsRef.current = true;
      publishTestState(null);
      return;
    }

    const cameraControls = cameraControlsRef.current;

    if (!cameraControls) {
      return;
    }

    // If the camera type hasn't caught up to the orthographic setting yet, wait for the next
    // render. drei creates a new CameraControlsImpl when the R3F camera changes, which happens
    // one render after the orthographic state change. Acting on the mismatched state would call
    // fitToBox/setLookAt on the wrong camera type and leave the new camera unfitted.
    const cameraMatchesProjection = orthographic
      ? camera instanceof THREE.OrthographicCamera
      : camera instanceof THREE.PerspectiveCamera;

    if (!cameraMatchesProjection) {
      return;
    }

    const framing = derivePreviewFramingMetrics(modelFrame.box, sceneStyle);

    if (camera instanceof THREE.PerspectiveCamera) {
      camera.near = sceneStyle.camera.near;
      cameraControls.minDistance = framing.minDistance;
      cameraControls.maxDistance = framing.maxDistance;
    } else if (camera instanceof THREE.OrthographicCamera) {
      camera.near = sceneStyle.camera.orthographicNear;
    }

    if (camera instanceof THREE.PerspectiveCamera || camera instanceof THREE.OrthographicCamera) {
      camera.far = framing.cameraFar;
      camera.updateProjectionMatrix();
    }

    const isFirstFrame = !hasFramedOnceRef.current;
    const projectionChanged = lastProjectionRef.current !== orthographic;
    const modelVersionChanged = lastModelVersionRef.current !== modelFrame.version;
    const previousMaxDim = lastModelMaxDimRef.current;
    const shrankSignificantly =
      previousMaxDim !== null && modelFrame.maxDim < previousMaxDim * SIGNIFICANT_SHRINK_RATIO;
    const changedSlightly =
      previousMaxDim !== null &&
      modelFrame.maxDim >= previousMaxDim * SIGNIFICANT_SHRINK_RATIO &&
      modelFrame.maxDim <= previousMaxDim * 1.1;

    currentFitsRef.current = boxFitsCameraView(camera, modelFrame.box);
    const remainsVisibleInView = boxFitsCameraView(camera, modelFrame.box, -0.25);
    // Once a user has panned to a custom framing, small model edits should keep that composition
    // instead of snapping the camera back to center.
    const preserveExistingFraming =
      modelVersionChanged && !isFirstFrame && !projectionChanged && changedSlightly;
    const forceRefitForShrink = modelVersionChanged && shrankSignificantly;

    const needsFit =
      isFirstFrame ||
      projectionChanged ||
      (modelVersionChanged &&
        !preserveExistingFraming &&
        (!remainsVisibleInView ||
          shrankSignificantly ||
          boxUnderfillsCameraView(camera, modelFrame.box)));

    lastProjectionRef.current = orthographic;
    lastModelVersionRef.current = modelFrame.version;
    lastModelMaxDimRef.current = modelFrame.maxDim;

    if (forceRefitForShrink) {
      pendingAutoFitVersionRef.current = null;
      fitModelToView(modelFrame, true);
      return;
    }

    if (!needsFit) {
      pendingAutoFitVersionRef.current = null;
      publishTestState(modelFrame);
      return;
    }

    if (isUserControllingRef.current && !isFirstFrame && !projectionChanged) {
      pendingAutoFitVersionRef.current = modelFrame.version;
      publishTestState(modelFrame);
      return;
    }

    fitModelToView(modelFrame, isFirstFrame ? animateInitialFrame : true);
  }, [
    animateInitialFrame,
    camera,
    cameraControlsRef,
    fitModelToView,
    modelFrame,
    orthographic,
    publishTestState,
    sceneStyle,
  ]);

  return null;
}

function EnvironmentWithFallback({ enabled = true }: { enabled?: boolean }) {
  const { gl, scene } = useThree();

  useEffect(() => {
    if (!enabled) return;
    const pmremGenerator = new THREE.PMREMGenerator(gl);
    const environmentScene = RoomEnvironment();
    const environmentTarget = pmremGenerator.fromScene(environmentScene, 0.04);
    const previousEnvironment = scene.environment;

    scene.environment = environmentTarget.texture;

    return () => {
      scene.environment = previousEnvironment;
      deferWebGpuResourceDisposal(gl, () => {
        environmentTarget.dispose();
        pmremGenerator.dispose();
        environmentScene.traverse((child: THREE.Object3D) => {
          const disposableChild = child as THREE.Object3D & {
            geometry?: { dispose: () => void };
            material?: { dispose: () => void } | Array<{ dispose: () => void }>;
          };
          disposableChild.geometry?.dispose();
          if (Array.isArray(disposableChild.material)) {
            disposableChild.material.forEach((material) => material.dispose());
          } else {
            disposableChild.material?.dispose();
          }
        });
      });
    };
  }, [enabled, gl, scene]);

  return null;
}

function PrintOverhangOverlay({
  model,
  environment,
  revision,
  color,
}: {
  model: LoadedPreviewModel;
  environment: PrintEnvironment;
  revision: number;
  color: string;
}) {
  const geometry = useMemo(() => {
    model.root.updateMatrixWorld(revision >= 0);
    return createOverhangOverlayGeometry(model, environment);
  }, [environment, model, revision]);

  useEffect(() => () => geometry.dispose(), [geometry]);

  if ((geometry.getAttribute('position')?.count ?? 0) === 0) {
    return null;
  }

  return (
    <mesh geometry={geometry} renderOrder={24} raycast={() => null}>
      <meshBasicMaterial
        color={color}
        side={THREE.DoubleSide}
        transparent
        opacity={0.62}
        depthWrite={false}
        polygonOffset
        polygonOffsetFactor={-2}
        polygonOffsetUnits={-2}
      />
    </mesh>
  );
}

function PrintMeshIssueOverlay({
  model,
  revision,
  color,
}: {
  model: LoadedPreviewModel;
  revision: number;
  color: string;
}) {
  const geometry = useMemo(() => {
    model.root.updateMatrixWorld(revision >= 0);
    return createMeshIssueOverlayGeometry(model);
  }, [model, revision]);

  useEffect(
    () => () => {
      geometry.faces.dispose();
      geometry.edges.dispose();
    },
    [geometry]
  );

  if ((geometry.faces.getAttribute('position')?.count ?? 0) === 0) {
    return null;
  }

  return (
    <group>
      <mesh geometry={geometry.faces} renderOrder={25} raycast={() => null}>
        <meshBasicMaterial
          color={color}
          side={THREE.DoubleSide}
          transparent
          opacity={0.5}
          depthTest={false}
          depthWrite={false}
        />
      </mesh>
      <lineSegments geometry={geometry.edges} renderOrder={26} raycast={() => null}>
        <lineBasicMaterial
          color={color}
          transparent
          opacity={1}
          depthTest={false}
          depthWrite={false}
        />
      </lineSegments>
    </group>
  );
}

export function ThreeViewer({
  productionFilePath,
  renderTimingTargetKey,
  preview3dPath,
  isLoading,
  renderCancelled = false,
  onCancelRender,
  viewerId,
  onVisualReady,
  hasCurrentModelApiKey,
  canAttachToAi,
  onAttachToAi,
  simplifiedUi = false,
  parametersOpen = false,
  onToggleParameters,
  sourceCode = '',
  onSourceCodeChange,
  isAgentBusy = false,
  onModelingRender,
  workspacePanelControl,
}: ThreeViewerProps) {
  const session = useAuthSession();
  const draftIdentity = useProjectStore((s) => {
    const path = productionFilePath ?? s.renderTargetPath;
    const file = path ? s.files[path] : null;
    return file
      ? s.projectRoot
        ? `workspace:${s.projectRoot}\u0000${path}`
        : `file:${file.id}`
      : null;
  });
  const draftKey = draftIdentity
    ? productionDraftKey(session?.user.userId ?? null, draftIdentity)
    : null;
  const referencePath = useProjectStore((s) => productionFilePath ?? s.renderTargetPath);
  const references = useReferenceAssets(draftKey, referencePath);
  const [isReferenceOpen, setIsReferenceOpen] = useState(false);
  const [referenceMeasuring, setReferenceMeasuring] = useState(false);
  const [referencePoints, setReferencePoints] = useState<ReferencePick[]>([]);
  useEffect(() => {
    setReferencePoints([]);
  }, [draftKey, references.document.revision]);
  useEffect(() => {
    if (!isReferenceOpen) {
      setReferenceMeasuring(false);
      setReferencePoints([]);
    }
  }, [isReferenceOpen]);
  const { theme } = useTheme();
  const { t, locale } = useI18n();
  const [settings] = useSettings();
  const [activeRenderBackend, setActiveRenderBackend] = useState<RenderBackend>('webgl');
  const [webGpuReady, setWebGpuReady] = useState(false);
  const webGpuRendererGenerationRef = useRef(0);
  const { isMobile } = useMobileLayout();
  const sceneStyle = useMemo(() => getPreviewSceneStyle(theme), [theme]);
  const animateInitialFrameRef = useRef(viewerId ? !introAnimatedViewerIds.has(viewerId) : true);
  const materialManagerRef = useRef(new ViewerMaterialManager());
  const rootRef = useRef<HTMLDivElement>(null);
  const previewSurfaceRef = useRef<HTMLDivElement>(null);
  const { isFullscreen: isPreviewFullscreen, toggleFullscreen: togglePreviewFullscreen } =
    useFullscreen(previewSurfaceRef);
  const cameraControlsRef = useRef<CameraControlsType>(null);
  const annotationStageRef = useRef<Konva.Stage | null>(null);

  const [modelFrame, setModelFrame] = useState<ModelFrame | null>(null);
  const [loadedModel, setLoadedModel] = useState<LoadedPreviewModel | null>(null);
  const {
    cancelledModelUrl,
    setCancelledModelUrl,
    failedModelUrl,
    setFailedModelUrl,
    retryRevision,
  } = usePreviewModelLoadState({
    url: preview3dPath,
    compiling: Boolean(isLoading),
    renderCancelled,
  });
  const handlePreviewLoadError = useCallback(
    (url: string, requestRevision: number) => {
      stopPreviewRenderTiming(url, 'failed', requestRevision);
      setFailedModelUrl(url);
    },
    [setFailedModelUrl]
  );
  const lastVisualReadyVersionRef = useRef<string | null>(null);
  const lastLoadedGeometryVersionRef = useRef<string | null>(null);
  const [orthographic, setOrthographic] = useState(false);
  const [wireframe, setWireframe] = useState(false);
  const [previewSurfaceSize, setPreviewSurfaceSize] = useState({ width: 0, height: 0 });
  const [interactionMode, setInteractionMode] = useState<InteractionMode>('orbit');
  const [selection, setSelection] = useState<SelectionState>(EMPTY_SELECTION);
  const [hoverSelection, setHoverSelection] = useState<SelectionState>(EMPTY_SELECTION);
  const [draftMeasurement, setDraftMeasurement] = useState<MeasurementDraft3D>(INITIAL_DRAFT);
  const [measurements, setMeasurements] = useState<MeasurementRecord3D[]>([]);
  const [selectedMeasurementId, setSelectedMeasurementId] = useState<string | null>(null);
  const [sectionState, setSectionState] = useState<SectionPlaneState | null>(null);
  const [shiftPanActive, setShiftPanActive] = useState(false);
  const [liveMessage, setLiveMessage] = useState('');
  const [isAttachingAnnotation, setIsAttachingAnnotation] = useState(false);
  const [isPrintCheckOpen, setIsPrintCheckOpen] = useState(false);
  const [isProductionCheckOpen, setIsProductionCheckOpen] = useState(false);
  const [isModelingWorkbenchOpen, setIsModelingWorkbenchOpen] = useState(false);
  const workbenchViewportBridge = useRef<WorkbenchViewportBridge | null>(null);
  const [workbenchViewportVisible, setWorkbenchViewportVisible] = useState(true);
  const [workbenchViewportSelection, setWorkbenchViewportSelection] = useState<{
    source: string;
    components: WorkbenchComponent[];
    selectedIds: string[];
    component: WorkbenchComponent;
    transform: WorkbenchTransform;
    bounds: WorkbenchComponentBounds | null;
    baseBounds: WorkbenchComponentBounds | null;
  } | null>(null);
  const [workbenchOverlayState, setWorkbenchOverlayState] = useState<TransformOverlayState | null>(
    null
  );
  const [workbenchExactBounds, setWorkbenchExactBounds] = useState<{
    requestKey: string;
    bounds: WorkbenchComponentBounds | null;
  } | null>(null);
  const [hasOpenedProductionCheck, setHasOpenedProductionCheck] = useState(false);
  const [productionVisualization, setProductionVisualization] =
    useState<ProductionVisualization | null>(null);
  const [printEnvironment, setPrintEnvironment] = useState(DEFAULT_PRINT_ENVIRONMENT);
  const [printIssue, setPrintIssue] = useState<PrintIssue>('auto');
  const [printStrategy, setPrintStrategy] = useState<PrintStrategy>('balanced');
  const [printAnalysisRevision, setPrintAnalysisRevision] = useState(0);
  const [showPrintOverhang, setShowPrintOverhang] = useState(true);
  const [showPrintMeshIssues, setShowPrintMeshIssues] = useState(true);
  const [choosingPrintBase, setChoosingPrintBase] = useState(false);
  const [meshRepairStatus, setMeshRepairStatus] = useState<MeshRepairStatus>('idle');
  const [meshRepairError, setMeshRepairError] = useState<string | null>(null);
  const [appliedMeshRepair, setAppliedMeshRepair] = useState<{
    sourceVersion: string;
    model: LoadedPreviewModel;
    report: MeshRepairReport;
  } | null>(null);
  const printModelBaselineRef = useRef<{
    version: string;
    quaternion: THREE.Quaternion;
    position: THREE.Vector3;
    scale: THREE.Vector3;
  } | null>(null);
  const annotationSession = useViewerAnnotationSession();
  const resetAnnotationSession = annotationSession.resetSession;
  const analytics = useAnalytics();
  const displayedModel = appliedMeshRepair?.model ?? loadedModel;

  const renderBackendPreference = settings.viewer.renderBackend;
  const isWebRuntime = typeof window !== 'undefined' && !('__TAURI_INTERNALS__' in window);

  useEffect(() => {
    let cancelled = false;
    setActiveRenderBackend('webgl');
    setWebGpuReady(false);

    if (!isWebRuntime || renderBackendPreference === 'webgl') {
      return () => {
        cancelled = true;
      };
    }

    void detectHardwareRenderingCapabilities().then((capabilities) => {
      if (cancelled) return;
      const resolved = resolveRenderBackend(renderBackendPreference, capabilities);
      setActiveRenderBackend(resolved);
      setWebGpuReady(false);
    });

    return () => {
      cancelled = true;
    };
  }, [isWebRuntime, renderBackendPreference]);

  const toolbarActionStyle = (active = false) => ({
    height: isMobile ? '44px' : '32px',
    borderRadius: 'var(--radius-md)',
    borderColor: isMobile
      ? active
        ? 'var(--accent-primary)'
        : 'var(--border-subtle)'
      : 'transparent',
    backgroundColor: active
      ? 'color-mix(in srgb, var(--accent-primary) 14%, var(--bg-elevated))'
      : isMobile
        ? 'color-mix(in srgb, var(--bg-elevated) 88%, transparent)'
        : 'transparent',
    boxShadow: isMobile ? '0 4px 16px rgba(0, 0, 0, 0.10)' : 'none',
    WebkitBackdropFilter: isMobile ? 'blur(12px) saturate(140%)' : undefined,
    backdropFilter: isMobile ? 'blur(12px) saturate(140%)' : undefined,
  });

  const productionButton = (
    <Button
      type="button"
      variant="toolbar"
      size="md"
      isActive={isProductionCheckOpen}
      disabled={!displayedModel}
      onClick={() => {
        setIsReferenceOpen(false);
        setIsPrintCheckOpen(false);
        if (!isProductionCheckOpen && parametersOpen) onToggleParameters?.();
        setHasOpenedProductionCheck(true);
        setIsProductionCheckOpen((current) => !current);
      }}
      aria-label={locale === 'en' ? 'Production check' : '生成检查'}
      aria-expanded={isProductionCheckOpen}
      data-testid="preview-toggle-production-check"
      className="gap-1.5"
      style={toolbarActionStyle(isProductionCheckOpen)}
    >
      <TbTool aria-hidden size={16} />
      <span>{locale === 'en' ? 'Production check' : '生成检查'}</span>
    </Button>
  );

  const modelingWorkbenchButton = onSourceCodeChange ? (
    <Button
      type="button"
      variant="toolbar"
      size="md"
      isActive={isModelingWorkbenchOpen}
      disabled={!sourceCode || isLoading}
      onClick={() => {
        setIsPrintCheckOpen(false);
        setIsProductionCheckOpen(false);
        setIsReferenceOpen(false);
        if (!isModelingWorkbenchOpen && parametersOpen) onToggleParameters?.();
        setIsModelingWorkbenchOpen((current) => !current);
      }}
      aria-label="建模工作台"
      aria-expanded={isModelingWorkbenchOpen}
      data-testid="preview-toggle-modeling-workbench"
      className="gap-1.5"
      style={toolbarActionStyle(isModelingWorkbenchOpen)}
    >
      <TbTool aria-hidden size={16} />
      <span>建模工作台</span>
    </Button>
  ) : null;

  const sceneFrame = useMemo(() => {
    const sourceBox = new THREE.Box3();
    for (const item of references.document.items) {
      const record = references.document.records[item.id];
      if (item.visible && record) sourceBox.union(referenceWorldBounds(record, item));
    }
    if (sourceBox.isEmpty()) return modelFrame;
    const frame = buildModelFrameFromSourceBox(
      sourceBox,
      `${modelFrame?.version ?? 'empty'}:refs:${draftKey}:${references.document.revision}`
    );
    if (modelFrame) frame.box.union(modelFrame.box);
    frame.center = frame.box.getCenter(new THREE.Vector3());
    frame.size = frame.box.getSize(new THREE.Vector3());
    frame.maxDim = Math.max(frame.size.x, frame.size.y, frame.size.z);
    return frame;
  }, [modelFrame, draftKey, references.document]);
  const referenceButton = (
    <Button
      variant="toolbar"
      size="md"
      isActive={isReferenceOpen}
      disabled={!draftKey}
      aria-expanded={isReferenceOpen}
      data-testid="preview-toggle-references"
      className="gap-1.5"
      style={toolbarActionStyle(isReferenceOpen)}
      onClick={() => {
        setIsProductionCheckOpen(false);
        setIsPrintCheckOpen(false);
        setIsModelingWorkbenchOpen(false);
        if (!isReferenceOpen && parametersOpen) onToggleParameters?.();
        setInteractionMode('orbit');
        setIsReferenceOpen((value) => !value);
      }}
    >
      <TbCube aria-hidden size={16} />
      <span>{locale === 'en' ? 'References' : '参考模型'}</span>
    </Button>
  );
  const gridMetrics = useMemo(() => derivePreviewGridMetrics(sceneFrame), [sceneFrame]);
  const axisMetrics = useMemo(
    () => derivePreviewAxisMetrics(sceneFrame, gridMetrics),
    [gridMetrics, sceneFrame]
  );
  const interactionConfig = useMemo(
    () => createViewerInteractionConfig(shiftPanActive, orthographic),
    [orthographic, shiftPanActive]
  );
  const prefersTouchHint = useMemo(
    () => typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0,
    []
  );
  const showControlsHint = !simplifiedUi && !settings.ui.hasDismissedViewerControlsHint;
  const showAxes = settings.viewer.showAxes;
  const showAxisLabels = settings.viewer.showAxisLabels;
  const showGrid = settings.viewer.show3DGrid;
  const showShadows = settings.viewer.showShadows;
  const showModelColors = settings.viewer.showModelColors;
  const showViewcube = settings.viewer.showViewcube;
  const snapEnabled = settings.viewer.measurementSnapEnabled;
  const showSelectionInfo = settings.viewer.showSelectionInfo;

  const sectionPlane = useMemo(
    () =>
      displayedModel && sectionState?.enabled
        ? createClippingPlane(displayedModel.bounds, sectionState)
        : null,
    [displayedModel, sectionState]
  );
  const cameraControlsEnabled = interactionMode !== 'annotate';

  const activeBounds = selection.bounds ?? displayedModel?.bounds ?? null;

  useEffect(() => {
    setAppliedMeshRepair((current) => {
      if (current?.sourceVersion === loadedModel?.version) return current;
      return null;
    });
    setMeshRepairStatus('idle');
    setMeshRepairError(null);
  }, [loadedModel?.version]);

  useEffect(() => {
    if (!appliedMeshRepair) return undefined;
    return () => {
      appliedMeshRepair.model.meshes.forEach((mesh) => {
        mesh.geometry.dispose();
        const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        materials.forEach((material) => material.dispose());
      });
    };
  }, [appliedMeshRepair]);

  useEffect(() => {
    if (!loadedModel) return undefined;
    loadedModel.root.visible = !appliedMeshRepair;
    return () => {
      loadedModel.root.visible = true;
    };
  }, [appliedMeshRepair, loadedModel]);

  useEffect(() => {
    if (!displayedModel) {
      printModelBaselineRef.current = null;
      setChoosingPrintBase(false);
      return;
    }

    if (printModelBaselineRef.current?.version === displayedModel.version) {
      return;
    }

    printModelBaselineRef.current = {
      version: displayedModel.version,
      quaternion: displayedModel.root.quaternion.clone(),
      position: displayedModel.root.position.clone(),
      scale: displayedModel.root.scale.clone(),
    };
    setChoosingPrintBase(false);
    // The new model identity already invalidates analysis and overlays. A
    // revision bump here would scan the same geometry again after this effect.
  }, [displayedModel]);

  useEffect(() => {
    if (!isPrintCheckOpen) {
      setChoosingPrintBase(false);
    }
  }, [isPrintCheckOpen]);

  const refreshPrintModelFrame = useCallback(() => {
    if (!displayedModel) return;

    displayedModel.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(displayedModel.root);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const diagonal = size.length();

    displayedModel.bounds = box.clone();
    displayedModel.center = center.clone();
    displayedModel.size = size.clone();
    displayedModel.diagonal = diagonal;
    setSelection(EMPTY_SELECTION);
    setHoverSelection(EMPTY_SELECTION);
    setPrintAnalysisRevision((current) => {
      const next = current + 1;
      setModelFrame({
        box: box.clone(),
        center: center.clone(),
        size: size.clone(),
        maxDim: Math.max(size.x, size.y, size.z),
        version: `${displayedModel.version}:print-orientation:${next}`,
      });
      return next;
    });
  }, [displayedModel]);

  const placePrintModelOnBed = useCallback(() => {
    if (!displayedModel) return;
    displayedModel.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(displayedModel.root);
    if (Number.isFinite(box.min.y)) {
      displayedModel.root.position.y -= box.min.y;
      displayedModel.root.updateMatrixWorld(true);
    }
  }, [displayedModel]);

  const applyPrintOrientationDelta = useCallback(
    (delta: THREE.Quaternion) => {
      if (!displayedModel) return;

      displayedModel.root.updateMatrixWorld(true);
      const center = new THREE.Box3()
        .setFromObject(displayedModel.root)
        .getCenter(new THREE.Vector3());
      displayedModel.root.position.sub(center).applyQuaternion(delta).add(center);
      displayedModel.root.quaternion.premultiply(delta).normalize();
      displayedModel.root.updateMatrixWorld(true);
      placePrintModelOnBed();
      refreshPrintModelFrame();
    },
    [displayedModel, placePrintModelOnBed, refreshPrintModelFrame]
  );

  const restorePrintOrientation = useCallback(() => {
    if (!displayedModel) return;
    const baseline = printModelBaselineRef.current;
    if (!baseline || baseline.version !== displayedModel.version) return;

    displayedModel.root.quaternion.copy(baseline.quaternion);
    displayedModel.root.position.copy(baseline.position);
    displayedModel.root.scale.copy(baseline.scale);
    displayedModel.root.updateMatrixWorld(true);
    setChoosingPrintBase(false);
    refreshPrintModelFrame();
  }, [displayedModel, refreshPrintModelFrame]);

  const recommendCurrentPrintOrientation = useCallback(() => {
    if (!displayedModel) return;
    const recommendation = recommendPrintOrientation(
      displayedModel,
      printEnvironment,
      printStrategy,
      printIssue
    );
    applyPrintOrientationDelta(recommendation.delta);
    setChoosingPrintBase(false);
  }, [applyPrintOrientationDelta, displayedModel, printEnvironment, printIssue, printStrategy]);

  const togglePrintCheck = useCallback(() => {
    setIsReferenceOpen(false);
    setIsProductionCheckOpen(false);
    if (!isPrintCheckOpen && parametersOpen) {
      onToggleParameters?.();
    }
    setIsPrintCheckOpen((current) => !current);
  }, [isPrintCheckOpen, onToggleParameters, parametersOpen]);

  const printAnalysis = usePrintAnalysis({
    model: displayedModel,
    environment: printEnvironment,
    issue: printIssue,
    revision: printAnalysisRevision,
    enabled:
      isPrintCheckOpen &&
      !simplifiedUi &&
      !isLoading &&
      loadedModel?.version === preview3dPath &&
      (!appliedMeshRepair || appliedMeshRepair.sourceVersion === loadedModel?.version),
  });

  const handleRepairMesh = useCallback(async () => {
    if (!loadedModel || meshRepairStatus === 'repairing') return;

    setMeshRepairStatus('repairing');
    setMeshRepairError(null);
    setChoosingPrintBase(false);
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));

    try {
      const result = repairMesh(loadedModel);
      if (!result.report.safeToApply) {
        result.geometry.dispose();
        const message =
          result.report.unsafeReason === 'shape-change'
            ? t('printCheck.meshRepair.shapeChangeBlocked')
            : t('printCheck.meshRepair.noImprovement');
        setMeshRepairError(message);
        setMeshRepairStatus('error');
        notifyError({
          operation: 'print-mesh-repair-no-improvement',
          fallbackMessage: message,
          displayMessage: message,
          toastId: 'print-mesh-repair-error',
          handled: true,
        });
        return;
      }
      const repairedModel = createLoadedModelFromGeometry(
        result.geometry,
        `${loadedModel.version}:print-repair`,
        result.materials
      );
      setAppliedMeshRepair({
        sourceVersion: loadedModel.version,
        model: repairedModel,
        report: result.report,
      });
      setMeshRepairStatus(result.report.fullyRepaired ? 'complete' : 'partial');
      setShowPrintMeshIssues(!result.report.fullyRepaired);
      setSelection(EMPTY_SELECTION);
      setHoverSelection(EMPTY_SELECTION);
      setMeasurements([]);
      setSelectedMeasurementId(null);
      setSectionState(createDefaultSectionPlaneState(repairedModel.bounds));
      setModelFrame({
        box: repairedModel.bounds.clone(),
        center: repairedModel.center.clone(),
        size: repairedModel.size.clone(),
        maxDim: Math.max(repairedModel.size.x, repairedModel.size.y, repairedModel.size.z),
        version: repairedModel.version,
      });
      setPrintAnalysisRevision((current) => current + 1);
      notifySuccess(
        result.report.fullyRepaired
          ? t('printCheck.meshRepair.success')
          : t('printCheck.meshRepair.partialSuccess'),
        { toastId: 'print-mesh-repair-success' }
      );
    } catch (error) {
      const normalized = notifyError({
        operation: 'print-mesh-repair',
        error,
        fallbackMessage: t('printCheck.meshRepair.error'),
        displayMessage: t('printCheck.meshRepair.error'),
        toastId: 'print-mesh-repair-error',
      });
      setMeshRepairError(normalized.message);
      setMeshRepairStatus('error');
    }
  }, [loadedModel, meshRepairStatus, t]);

  const handleUndoMeshRepair = useCallback(() => {
    setAppliedMeshRepair(null);
    setMeshRepairStatus('idle');
    setMeshRepairError(null);
    setShowPrintMeshIssues(true);
    setSelection(EMPTY_SELECTION);
    setHoverSelection(EMPTY_SELECTION);
    if (loadedModel) {
      loadedModel.root.updateMatrixWorld(true);
      setModelFrame({
        box: loadedModel.bounds.clone(),
        center: loadedModel.center.clone(),
        size: loadedModel.size.clone(),
        maxDim: Math.max(loadedModel.size.x, loadedModel.size.y, loadedModel.size.z),
        version: `${loadedModel.version}:repair-undone`,
      });
      setSectionState(createDefaultSectionPlaneState(loadedModel.bounds));
    }
    setPrintAnalysisRevision((current) => current + 1);
    notifySuccess(t('printCheck.meshRepair.undoSuccess'), {
      toastId: 'print-mesh-repair-undo',
    });
  }, [loadedModel, t]);

  const handleExportRepairedMesh = useCallback(
    async (format: 'stl' | '3mf') => {
      if (!appliedMeshRepair) return;
      try {
        const exportBytes = exportRepairedModel(appliedMeshRepair.model, format);
        const defaultName = getExportFilename(format);
        const repairedName = defaultName.replace(
          new RegExp(`\\.${format}$`, 'i'),
          `-repaired.${format}`
        );
        await getPlatform().fileExport(exportBytes, repairedName, [
          {
            name: format === 'stl' ? 'STL mesh' : '3MF model',
            extensions: [format],
          },
        ]);
        notifySuccess(t('printCheck.meshRepair.exportSuccess', { format: format.toUpperCase() }), {
          toastId: 'print-mesh-repair-export',
        });
      } catch (error) {
        notifyError({
          operation: 'print-mesh-repair-export',
          error,
          fallbackMessage: t('printCheck.meshRepair.exportError'),
          displayMessage: t('printCheck.meshRepair.exportError'),
          toastId: 'print-mesh-repair-export-error',
        });
      }
    },
    [appliedMeshRepair, t]
  );

  useEffect(() => {
    const element = previewSurfaceRef.current;
    if (!element) {
      return;
    }

    const updateSize = () => {
      const rect = element.getBoundingClientRect();
      setPreviewSurfaceSize({ width: rect.width, height: rect.height });
    };

    updateSize();

    const observer = new ResizeObserver(() => {
      updateSize();
    });
    observer.observe(element);

    return () => {
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!viewerId) {
      return;
    }

    introAnimatedViewerIds.add(viewerId);
  }, [viewerId]);

  useEffect(() => {
    if (!loadedModel) {
      lastLoadedGeometryVersionRef.current = null;
      setSelection(EMPTY_SELECTION);
      setHoverSelection(EMPTY_SELECTION);
      setMeasurements([]);
      setSelectedMeasurementId(null);
      setDraftMeasurement(INITIAL_DRAFT);
      setSectionState(null);
      resetAnnotationSession();
      setIsAttachingAnnotation(false);
      return;
    }

    if (lastLoadedGeometryVersionRef.current === loadedModel.version) {
      return;
    }
    lastLoadedGeometryVersionRef.current = loadedModel.version;

    setSelection(EMPTY_SELECTION);
    setHoverSelection(EMPTY_SELECTION);
    setMeasurements([]);
    setSelectedMeasurementId(null);
    setDraftMeasurement((current) => ({
      ...INITIAL_DRAFT,
      status: current.status === 'idle' ? 'idle' : 'placing-start',
    }));
    setSectionState(createDefaultSectionPlaneState(loadedModel.bounds));
    resetAnnotationSession();
    setIsAttachingAnnotation(false);
  }, [loadedModel, resetAnnotationSession]);

  useEffect(() => {
    if (interactionMode !== 'annotate') {
      return;
    }

    setSelection(EMPTY_SELECTION);
    setHoverSelection(EMPTY_SELECTION);
  }, [interactionMode]);

  useEffect(() => {
    if (!sectionState || !displayedModel) {
      return;
    }

    if (interactionMode !== 'section-plane' && sectionState.enabled) {
      setSectionState({ ...sectionState, enabled: false });
      return;
    }

    if (interactionMode === 'section-plane' && !sectionState.enabled) {
      setSectionState({ ...sectionState, enabled: true });
    }
  }, [displayedModel, interactionMode, sectionState]);

  useEffect(() => {
    const manager = materialManagerRef.current;
    const root = displayedModel?.root ?? null;

    manager.apply(root, {
      clippingPlane: sectionPlane,
      selected: !!selection.objectUuid,
    });

    return () => {
      manager.restore(root);
    };
  }, [displayedModel?.root, sectionPlane, selection.objectUuid]);

  useEffect(() => {
    if (!appliedMeshRepair) return;
    appliedMeshRepair.model.meshes.forEach((mesh) => {
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      materials.forEach((material) => {
        if ('wireframe' in material) {
          (material as THREE.MeshBasicMaterial | THREE.MeshStandardMaterial).wireframe = wireframe;
        }
        material.needsUpdate = true;
      });
    });
  }, [appliedMeshRepair, wireframe]);

  const fitCurrentModelToView = () => {
    const cameraControls = cameraControlsRef.current;

    if (!cameraControls || !sceneFrame) {
      return;
    }

    void fitCameraToModel({
      cameraControls,
      frame: sceneFrame,
      orthographic,
      sceneStyle,
      enableTransition: true,
    });
  };

  const zoomPreview = (direction: 1 | -1) => {
    const cameraControls = cameraControlsRef.current;
    if (!cameraControls) return;

    if (orthographic) {
      // Orthographic cameras zoom by scaling; dollying has no visual effect.
      void cameraControls.zoom(cameraControls.camera.zoom * 0.25 * direction, true);
    } else {
      const factor = direction > 0 ? 0.8 : 1.25;
      void cameraControls.dollyTo(cameraControls.distance * factor, true);
    }
  };

  const removeSelectedMeasurement = () => {
    if (!selectedMeasurementId) {
      return;
    }

    setMeasurements((existing) =>
      existing.filter((measurement) => measurement.id !== selectedMeasurementId)
    );
    setSelectedMeasurementId(null);
    setLiveMessage(t('previewTools.measure.deleted'));
  };

  const { handleModeChange, trackMeasurementsCleared, trackDistanceMeasurementCommitted } =
    useThreeViewerAnalytics({
      interactionMode,
      setInteractionMode,
      setDraftMeasurement,
      initialDraft: INITIAL_DRAFT,
      activeBounds,
      loadedModel: displayedModel,
      selection,
      sectionState,
      measurementUnit: settings.viewer.measurementUnit,
      snapEnabled,
    });

  const clearAllMeasurements = useCallback(() => {
    trackMeasurementsCleared(measurements.length);
    setMeasurements([]);
    setSelectedMeasurementId(null);
    setLiveMessage(t('previewTools.measure.cleared'));
  }, [measurements.length, t, trackMeasurementsCleared]);

  const handleSectionReset = useCallback(() => {
    if (displayedModel) {
      setSectionState(createDefaultSectionPlaneState(displayedModel.bounds));
    }
  }, [displayedModel]);

  const exitAnnotationMode = useCallback(() => {
    resetAnnotationSession();
    setInteractionMode('orbit');
  }, [resetAnnotationSession]);

  const handleAnnotationCommit = useCallback(() => {
    const shape = annotationSession.completeDraft();
    if (shape) {
      analytics.track('annotation committed', { viewer_kind: '3d', shape_type: shape.kind });
    }
  }, [analytics, annotationSession]);

  const handleAnnotationClear = useCallback(() => {
    const count = annotationSession.shapes.length + (annotationSession.draft ? 1 : 0);
    annotationSession.clearAll();
    if (count > 0) {
      analytics.track('annotations cleared', { viewer_kind: '3d', cleared_count: count });
    }
  }, [analytics, annotationSession]);

  const handleAnnotationAttach = useCallback(async () => {
    if (!previewSurfaceRef.current || !annotationStageRef.current) {
      notifyError({
        operation: 'viewer-annotation-export',
        fallbackMessage: 'No preview is available to annotate.',
        toastId: 'viewer-annotation-export-error',
      });
      return;
    }

    const modelCanvas = previewSurfaceRef.current.querySelector(
      'canvas[data-engine]'
    ) as HTMLCanvasElement | null;
    if (!modelCanvas) {
      notifyError({
        operation: 'viewer-annotation-export',
        fallbackMessage: 'No preview is available to annotate.',
        toastId: 'viewer-annotation-export-error',
      });
      return;
    }

    setIsAttachingAnnotation(true);
    try {
      const baseImageDataUrl = modelCanvas.toDataURL('image/png');
      const rect = previewSurfaceRef.current.getBoundingClientRect();
      const overlay = await exportAnnotationOverlayDataUrl({
        stage: annotationStageRef.current,
        surface: { width: rect.width, height: rect.height },
        pixelRatio: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
      });

      const composedDataUrl = await composeAnnotatedImage({
        baseImageDataUrl,
        overlayImageDataUrl: overlay.dataUrl,
        width: overlay.width,
        height: overlay.height,
        backgroundColor: sceneStyle.backgroundColor,
      });
      const attachmentFile = await createAnnotationAttachmentFile(
        composedDataUrl,
        'viewer-annotation-3d.png'
      );
      const shapeCount = annotationSession.shapes.length;
      const result = await onAttachToAi(attachmentFile);

      if (result.status === 'attached') {
        analytics.track('annotation attached', {
          viewer_kind: '3d',
          shape_count: shapeCount,
          result: 'attached',
        });
        notifySuccess('Annotation attached to AI', {
          toastId: 'viewer-annotation-attached',
        });
        exitAnnotationMode();
        return;
      }

      if (result.status === 'missing-api-key') {
        analytics.track('annotation attached', {
          viewer_kind: '3d',
          shape_count: shapeCount,
          result: 'missing-api-key',
        });
        notifyError({
          operation: 'viewer-annotation-attach',
          fallbackMessage: 'Add an AI API key in Settings to attach annotations to the chat panel.',
          toastId: 'viewer-annotation-missing-key',
        });
        return;
      }

      if (result.status === 'busy') {
        analytics.track('annotation attached', {
          viewer_kind: '3d',
          shape_count: shapeCount,
          result: 'busy',
        });
        notifyError({
          operation: 'viewer-annotation-attach',
          fallbackMessage: 'Wait for the current AI request or attachment processing to finish.',
          toastId: 'viewer-annotation-ai-busy',
        });
        return;
      }

      analytics.track('annotation attached', {
        viewer_kind: '3d',
        shape_count: shapeCount,
        result: 'error',
      });
      notifyError({
        operation: 'viewer-annotation-attach',
        fallbackMessage: result.errors[0] ?? 'Failed to attach the annotation image.',
        toastId: 'viewer-annotation-attach-error',
      });
    } catch (error) {
      notifyError({
        operation: 'viewer-annotation-export',
        error,
        fallbackMessage: 'Failed to export the annotated preview.',
        toastId: 'viewer-annotation-export-error',
      });
    } finally {
      setIsAttachingAnnotation(false);
    }
  }, [
    analytics,
    annotationSession.shapes.length,
    exitAnnotationMode,
    onAttachToAi,
    sceneStyle.backgroundColor,
  ]);

  const handleMeasurementDelete = useCallback(
    (id: string) => {
      setMeasurements((existing) => existing.filter((m) => m.id !== id));
      setSelectedMeasurementId((current) => (current === id ? null : current));
      setLiveMessage(t('previewTools.measure.deleted'));
    },
    [t]
  );

  const handleSelectionChange = useCallback(
    (next: SelectionState) => {
      setSelection(next);
      if (choosingPrintBase && next.normal) {
        const delta = new THREE.Quaternion().setFromUnitVectors(
          next.normal.clone().normalize(),
          new THREE.Vector3(0, -1, 0)
        );
        applyPrintOrientationDelta(delta);
        setChoosingPrintBase(false);
        setLiveMessage(t('printCheck.baseApplied'));
        return;
      }
      if (next.objectUuid) {
        setLiveMessage('Selection updated');
      }
    },
    [applyPrintOrientationDelta, choosingPrintBase, setLiveMessage, t]
  );

  const handleCommitMeasurement = useCallback(
    (measurement: MeasurementRecord3D) => {
      setMeasurements((existing) => [measurement, ...existing]);
      setSelectedMeasurementId(measurement.id);
      setLiveMessage(t('previewTools.measure.added'));
      trackDistanceMeasurementCommitted(measurements.length + 1);
    },
    [measurements.length, t, trackDistanceMeasurementCommitted]
  );

  const updateSectionAxis = (axis: SectionAxis) => {
    if (!displayedModel || !sectionState) {
      return;
    }

    const bounds = getSectionAxisBounds(displayedModel.bounds, axis);
    setSectionState({
      enabled: true,
      axis,
      inverted: false,
      offset: (bounds.min + bounds.max) / 2,
    });
  };

  const contextPanelProps = useMemo<ToolContextPanelProps>(
    () => ({
      loadedModel: displayedModel,
      measurements,
      selectedMeasurementId,
      sectionState,
      draftMeasurement,
      selection,
      onSectionStateChange: setSectionState,
      onSectionReset: handleSectionReset,
      onMeasurementSelect: setSelectedMeasurementId,
      onMeasurementDelete: handleMeasurementDelete,
      onMeasurementsClear: clearAllMeasurements,
    }),
    [
      displayedModel,
      measurements,
      selectedMeasurementId,
      sectionState,
      draftMeasurement,
      selection,
      handleSectionReset,
      handleMeasurementDelete,
      clearAllMeasurements,
    ]
  );

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const target = event.target;
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      (target instanceof HTMLElement &&
        (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"]')))
    ) {
      return;
    }

    if (event.key === 'Shift') {
      setShiftPanActive(true);
    }

    switch (event.key) {
      case 'm':
      case 'M':
        event.preventDefault();
        handleModeChange('measure-distance', 'shortcut');
        break;
      case 'b':
      case 'B':
        event.preventDefault();
        handleModeChange('measure-bbox', 'shortcut');
        break;
      case 's':
      case 'S':
        event.preventDefault();
        handleModeChange('section-plane', 'shortcut');
        break;
      case 'a':
      case 'A':
        event.preventDefault();
        handleModeChange('annotate', 'shortcut');
        break;
      case 'Delete':
      case 'Backspace':
        if (selectedMeasurementId) {
          event.preventDefault();
          removeSelectedMeasurement();
        }
        break;
      case 'Escape':
        event.preventDefault();
        if (interactionMode === 'annotate') {
          exitAnnotationMode();
        } else if (
          interactionMode === 'measure-distance' &&
          draftMeasurement.status === 'placing-end'
        ) {
          setDraftMeasurement({ ...INITIAL_DRAFT, status: 'placing-start' });
        } else {
          handleModeChange('orbit', 'shortcut');
        }
        break;
      case 'ArrowLeft':
      case 'ArrowDown':
        if (interactionMode === 'section-plane' && sectionState && displayedModel) {
          event.preventDefault();
          setSectionState({
            ...sectionState,
            offset: clampSectionOffset(
              displayedModel.bounds,
              sectionState.axis,
              sectionState.offset - displayedModel.diagonal * 0.02
            ),
          });
        }
        break;
      case 'ArrowRight':
      case 'ArrowUp':
        if (interactionMode === 'section-plane' && sectionState && displayedModel) {
          event.preventDefault();
          setSectionState({
            ...sectionState,
            offset: clampSectionOffset(
              displayedModel.bounds,
              sectionState.axis,
              sectionState.offset + displayedModel.diagonal * 0.02
            ),
          });
        }
        break;
      case 'x':
      case 'X':
        if (interactionMode === 'section-plane') {
          event.preventDefault();
          updateSectionAxis('x');
        }
        break;
      case 'y':
      case 'Y':
        if (interactionMode === 'section-plane') {
          event.preventDefault();
          updateSectionAxis('y');
        }
        break;
      case 'z':
      case 'Z':
        if (interactionMode === 'section-plane') {
          event.preventDefault();
          updateSectionAxis('z');
        }
        break;
      case 'r':
      case 'R':
        if (interactionMode === 'section-plane' && displayedModel) {
          event.preventDefault();
          setSectionState(createDefaultSectionPlaneState(displayedModel.bounds));
          setInteractionMode('section-plane');
        }
        break;
      default:
        break;
    }
  };

  const handleKeyUp = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Shift') {
      setShiftPanActive(false);
      if (
        interactionMode === 'measure-distance' &&
        draftMeasurement.status === 'placing-end' &&
        draftMeasurement.start &&
        draftMeasurement.current
      ) {
        setDraftMeasurement((current) => ({ ...current, axisLock: null }));
      }
    }
  };

  const dismissControlsHint = () => {
    updateSetting('ui', { hasDismissedViewerControlsHint: true });
  };

  useEffect(() => {
    if (loadedModel?.version !== preview3dPath) {
      return;
    }

    if (!loadedModel || lastVisualReadyVersionRef.current === loadedModel.version) {
      return;
    }

    lastVisualReadyVersionRef.current = loadedModel.version;
    onVisualReady?.();
  }, [loadedModel, onVisualReady, preview3dPath]);

  const viewButtons = (
    <>
      <IconButton
        onClick={fitCurrentModelToView}
        title={t('viewer3d.fitView')}
        tooltipSide={isMobile ? 'bottom' : 'top'}
        data-testid="preview-fit-view"
        disabled={interactionMode === 'annotate'}
      >
        <FitViewIcon size={18} />
      </IconButton>

      <IconButton
        onClick={() => setOrthographic(!orthographic)}
        isActive={orthographic}
        title={t('viewer3d.orthographic')}
        tooltipSide={isMobile ? 'bottom' : 'top'}
        data-testid="preview-toggle-orthographic"
      >
        <OrthographicIcon size={18} />
      </IconButton>

      <IconButton
        onClick={() => setWireframe(!wireframe)}
        isActive={wireframe}
        title={t('viewer3d.wireframe')}
        data-testid="preview-toggle-wireframe"
        tooltipSide={isMobile ? 'bottom' : 'top'}
      >
        <WireframeIcon size={18} />
      </IconButton>

      <IconButton
        onClick={() => updateSetting('viewer', { showShadows: !showShadows })}
        isActive={showShadows}
        title={t('viewer3d.toggleShadows')}
        data-testid="preview-toggle-shadows"
        tooltipSide={isMobile ? 'bottom' : 'top'}
      >
        <ShadowsIcon size={18} />
      </IconButton>

      {isMobile ? (
        <IconButton
          onClick={() => handleModeChange('annotate', 'toolbar')}
          isActive={interactionMode === 'annotate'}
          title={t('viewer3d.annotationPreview')}
          tooltipSide={isMobile ? 'bottom' : 'top'}
          data-testid="preview-toggle-annotate"
        >
          <AnnotateIcon size={18} />
        </IconButton>
      ) : null}
    </>
  );

  const selectionSource = selection.objectUuid ? selection : hoverSelection;

  return (
    <div
      ref={rootRef}
      className="relative flex flex-col w-full h-full outline-none"
      style={{ backgroundColor: sceneStyle.backgroundColor }}
      onContextMenu={(event) => event.preventDefault()}
      onPointerDownCapture={(event) => {
        // Keep focus in toolbar menus and form controls; stealing it here can
        // dismiss their popovers before the pending click reaches its target.
        if (
          event.target instanceof Element &&
          event.target.closest(
            'button, input, textarea, select, a[href], [role="menu"], [role="dialog"], [contenteditable="true"]'
          )
        ) {
          return;
        }
        rootRef.current?.focus();
      }}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onBlur={() => setShiftPanActive(false)}
      tabIndex={0}
      data-testid="preview-3d-root"
    >
      <div className="flex flex-row flex-1 min-h-0">
        <div
          ref={previewSurfaceRef}
          className={`relative flex-1 min-w-0 ${isModelingWorkbenchOpen ? 'cursor-grab' : ''}`}
          style={{ backgroundColor: sceneStyle.backgroundColor }}
          data-preview-root={viewerId ?? 'default-preview'}
        >
          {(isLoading ||
            (preview3dPath &&
              cancelledModelUrl !== preview3dPath &&
              failedModelUrl !== preview3dPath &&
              loadedModel?.version !== preview3dPath)) && (
            <PreviewLoading
              compiling={isLoading}
              onCancel={
                isLoading
                  ? onCancelRender
                  : () => {
                      stopPreviewRenderTiming(preview3dPath, 'cancelled');
                      setCancelledModelUrl(preview3dPath);
                    }
              }
            />
          )}
          {!isLoading && failedModelUrl === preview3dPath && (
            <div
              role="alert"
              className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center"
            >
              <Text
                variant="body"
                color="error"
                className="rounded-lg bg-[var(--bg-elevated)] px-4 py-3"
              >
                {t('preview.loadFailed')}
              </Text>
            </div>
          )}
          {!isMobile && !simplifiedUi && !isModelingWorkbenchOpen && (
            <ViewerToolPalette
              mode={interactionMode}
              onModeChange={(mode) => handleModeChange(mode, 'toolbar')}
              loadedModel={displayedModel}
              referenceVisible={showAxes}
              onToggleReference={() => updateSetting('viewer', { showAxes: !showAxes })}
            />
          )}
          {!isModelingWorkbenchOpen ? (
            <div
              className="pointer-events-none absolute inset-x-3 z-10 flex items-start gap-2"
              style={{
                top: 'calc(var(--viewer-top-inset, 0px) + 12px)',
              }}
              onClick={(event) => event.stopPropagation()}
              onPointerDown={(event) => event.stopPropagation()}
              data-testid="preview-panel-actions"
            >
              {workspacePanelControl ? (
                <div className="pointer-events-auto flex h-10 shrink-0 items-center border-r border-[var(--border-subtle)] pr-1.5">
                  {workspacePanelControl}
                </div>
              ) : null}
              <div
                className={
                  isMobile
                    ? 'pointer-events-auto ml-auto flex min-w-0 flex-wrap justify-end items-center gap-2'
                    : 'preview-action-groups'
                }
              >
                {isMobile ? (
                  <div
                    className="glass-overlay flex shrink-0 items-center"
                    style={{
                      padding: '3px',
                      gap: '1px',
                      border: '1px solid var(--border-subtle)',
                      borderRadius: 'var(--radius-lg)',
                      boxShadow: '0 4px 16px rgba(0, 0, 0, 0.10), 0 1px 3px rgba(0, 0, 0, 0.06)',
                    }}
                  >
                    {viewButtons}
                  </div>
                ) : null}

                {!simplifiedUi && !isMobile ? (
                  <div
                    className="preview-action-group preview-action-group--checks"
                    role="group"
                    aria-label={locale === 'en' ? 'Model checks' : '模型检查'}
                  >
                    <Button
                      type="button"
                      variant="toolbar"
                      size="md"
                      isActive={isPrintCheckOpen}
                      onClick={togglePrintCheck}
                      aria-label={t('printCheck.title')}
                      aria-expanded={isPrintCheckOpen}
                      data-testid="preview-toggle-print-check"
                      data-placement="toolbar"
                      className="gap-1.5"
                      style={toolbarActionStyle(isPrintCheckOpen)}
                    >
                      <TbPrinter aria-hidden size={16} />
                      <span>{t('printCheck.title')}</span>
                    </Button>
                    {productionButton}
                  </div>
                ) : null}

                <div
                  className={
                    isMobile ? 'contents' : 'preview-action-group preview-action-group--modeling'
                  }
                  role="group"
                  aria-label={locale === 'en' ? 'Modeling tools' : '建模工具'}
                >
                  {onToggleParameters && !parametersOpen ? (
                    <Button
                      type="button"
                      variant="toolbar"
                      size="md"
                      onClick={() => {
                        setIsPrintCheckOpen(false);
                        setIsProductionCheckOpen(false);
                        onToggleParameters();
                      }}
                      aria-label={t('previewTools.parameters')}
                      data-testid="preview-toggle-parameters"
                      className="gap-1.5"
                      style={toolbarActionStyle()}
                    >
                      <ParametersIcon size={16} />
                      <span>{t('previewTools.parameters')}</span>
                    </Button>
                  ) : null}

                  {!simplifiedUi && !isMobile ? modelingWorkbenchButton : null}
                  {!simplifiedUi && !isMobile ? referenceButton : null}
                </div>
              </div>
            </div>
          ) : null}

          {!simplifiedUi && isMobile && !isModelingWorkbenchOpen ? (
            <div
              className="absolute right-3 z-30 flex gap-2"
              style={{ bottom: 'calc(44px + env(safe-area-inset-bottom, 0px))' }}
              onClick={(event) => event.stopPropagation()}
              onPointerDown={(event) => event.stopPropagation()}
            >
              <Button
                type="button"
                variant="toolbar"
                size="md"
                isActive={isPrintCheckOpen}
                onClick={togglePrintCheck}
                aria-label={t('printCheck.title')}
                aria-expanded={isPrintCheckOpen}
                data-testid="preview-toggle-print-check"
                data-placement="floating"
                className="gap-1.5 px-3"
                style={{
                  height: '44px',
                  minHeight: '44px',
                  borderRadius: 'var(--radius-lg)',
                  borderColor: isPrintCheckOpen ? 'var(--accent-primary)' : 'var(--border-subtle)',
                  boxShadow: '0 8px 24px rgba(0, 0, 0, 0.16), 0 2px 5px rgba(0, 0, 0, 0.08)',
                  backgroundColor: isPrintCheckOpen
                    ? 'color-mix(in srgb, var(--accent-primary) 15%, var(--bg-elevated))'
                    : 'color-mix(in srgb, var(--bg-elevated) 88%, transparent)',
                  WebkitBackdropFilter: 'blur(12px) saturate(140%)',
                  backdropFilter: 'blur(12px) saturate(140%)',
                }}
              >
                <TbPrinter aria-hidden size={17} />
                <span>{t('printCheck.title')}</span>
              </Button>
              {productionButton}
              {referenceButton}
            </div>
          ) : null}

          {!isMobile && !isModelingWorkbenchOpen && (
            <div
              className="preview-camera-controls absolute bottom-3 left-1/2 -translate-x-1/2 z-10"
              onClick={(event) => event.stopPropagation()}
              onPointerDown={(event) => event.stopPropagation()}
              data-testid="preview-zoom-controls"
              style={{ bottom: previewSurfaceSize.width < 900 ? '44px' : undefined }}
            >
              <div
                className="preview-camera-controls__group"
                role="group"
                aria-label={locale === 'en' ? 'View controls' : '视图控制'}
              >
                {viewButtons}
              </div>
              <div
                className="preview-camera-controls__group preview-camera-controls__zoom"
                role="group"
                aria-label={locale === 'en' ? 'Zoom and fullscreen' : '缩放与全屏'}
              >
                <IconButton
                  size="md"
                  onClick={() => zoomPreview(-1)}
                  title={t('viewer3d.zoomOut')}
                  tooltipSide="top"
                  data-testid="preview-zoom-out"
                  disabled={interactionMode === 'annotate'}
                >
                  <ZoomOutIcon size={15} />
                </IconButton>
                <IconButton
                  size="md"
                  onClick={() => zoomPreview(1)}
                  title={t('viewer3d.zoomIn')}
                  tooltipSide="top"
                  data-testid="preview-zoom-in"
                  disabled={interactionMode === 'annotate'}
                >
                  <ZoomInIcon size={15} />
                </IconButton>
                <IconButton
                  size="md"
                  onClick={togglePreviewFullscreen}
                  title={
                    isPreviewFullscreen
                      ? t('previewTools.fullscreenExit')
                      : t('previewTools.fullscreenEnter')
                  }
                  tooltipSide="top"
                  data-testid="preview-fullscreen"
                  isActive={isPreviewFullscreen}
                >
                  {isPreviewFullscreen ? (
                    <FullscreenExitIcon size={15} />
                  ) : (
                    <ZoomFitIcon size={15} />
                  )}
                </IconButton>
              </div>
            </div>
          )}

          <div aria-live="polite" className="sr-only">
            {liveMessage}
          </div>

          {!simplifiedUi &&
          !isModelingWorkbenchOpen &&
          showSelectionInfo &&
          interactionMode === 'orbit' &&
          selectionSource.point ? (
            <div
              className="glass-overlay glass-overlay--dense absolute right-3 bottom-3 z-20 w-72 rounded-lg p-3 space-y-2"
              style={{
                border: '1px solid var(--border-primary)',
                color: 'var(--text-secondary)',
                bottom: isMobile
                  ? 'calc(100px + env(safe-area-inset-bottom, 0px))'
                  : previewSurfaceSize.width < 1000
                    ? '104px'
                    : '44px',
              }}
              data-testid="preview-3d-inspector-hud"
            >
              <div className="text-xs font-medium" style={{ color: 'var(--text-primary)' }}>
                {t('viewer3d.inspector')}
              </div>
              <div className="text-[11px]">
                <div>
                  <span style={{ color: 'var(--text-tertiary)' }}>{t('viewer3d.point')}</span>{' '}
                  {formatVector3(
                    selectionSource.point ? threeToOpenScadDelta(selectionSource.point) : null
                  )}
                </div>
                <div>
                  <span style={{ color: 'var(--text-tertiary)' }}>{t('viewer3d.normal')}</span>{' '}
                  {formatVector3(
                    selectionSource.normal ? threeToOpenScadDelta(selectionSource.normal) : null
                  )}
                </div>
              </div>
            </div>
          ) : null}

          {showControlsHint && !isModelingWorkbenchOpen && (
            <div
              className="absolute bottom-3 right-3 z-30 rounded text-xs pr-8"
              style={{
                backgroundColor: 'rgba(0, 0, 0, 0.32)',
                border: '1px solid var(--border-secondary)',
                color: 'var(--text-primary)',
                backdropFilter: 'blur(8px)',
                maxWidth: '360px',
                padding: '10px 38px 10px 12px',
                bottom: isMobile
                  ? 'calc(100px + env(safe-area-inset-bottom, 0px))'
                  : previewSurfaceSize.width < 1000
                    ? '104px'
                    : '44px',
              }}
              data-testid="preview-controls-hint"
            >
              {/* eslint-disable-next-line no-restricted-syntax -- absolute 20×20px dismiss X on a floating hint badge; this sub-sm size doesn't fit any IconButton variant without className size fights */}
              <button
                type="button"
                onClick={dismissControlsHint}
                className="absolute top-2 right-2 rounded-lg transition-colors flex items-center justify-center"
                style={{
                  width: '20px',
                  height: '20px',
                  color: 'var(--text-secondary)',
                }}
                title={t('viewer3d.dismissHint')}
                aria-label={t('viewer3d.dismissHint')}
                data-testid="preview-controls-hint-dismiss"
              >
                <TbX size={14} />
              </button>
              {prefersTouchHint
                ? `${t('previewTools.controls.touch')} ${t('previewTools.controls.shortcuts')}`
                : `${t('previewTools.controls.desktop')} ${t('previewTools.controls.shortcuts')}`}
            </div>
          )}

          {isPrintCheckOpen &&
          !isModelingWorkbenchOpen &&
          ((showPrintOverhang && Boolean(printAnalysis?.overhangAreaMm2)) ||
            (showPrintMeshIssues &&
              Boolean(printAnalysis?.meshIntegrity.affectedTriangleCount))) ? (
            <div
              className="glass-overlay absolute right-3 bottom-3 z-20 flex flex-col items-start gap-1 rounded-lg border px-2.5 py-1.5 text-[10px] font-medium"
              style={{
                color: 'var(--text-primary)',
                borderColor: 'var(--border-subtle)',
                bottom: isMobile
                  ? 'calc(100px + env(safe-area-inset-bottom, 0px))'
                  : previewSurfaceSize.width < 900
                    ? '104px'
                    : '44px',
              }}
              data-testid="print-overhang-legend"
            >
              {showPrintMeshIssues && printAnalysis?.meshIntegrity.affectedTriangleCount ? (
                <span className="flex items-center gap-1.5">
                  <TbAlertTriangle aria-hidden size={14} style={{ color: 'var(--color-error)' }} />
                  {t('printCheck.meshIssueLegend')}
                </span>
              ) : null}
              {showPrintOverhang && printAnalysis?.overhangAreaMm2 ? (
                <span className="flex items-center gap-1.5">
                  <TbAlertTriangle
                    aria-hidden
                    size={14}
                    style={{ color: 'var(--color-warning)' }}
                  />
                  {t('printCheck.overhangLegend')}
                </span>
              ) : null}
            </div>
          ) : null}

          {!isModelingWorkbenchOpen && (
            <RenderTimingBadge
              url={preview3dPath}
              locale={locale}
              status={getPreviewRenderStatus({
                url: preview3dPath,
                compiling: isLoading,
                renderCancelled,
                cancelledModelUrl,
                failedModelUrl,
                loadedModel,
              })}
              targetKey={renderTimingTargetKey}
            />
          )}

          <Canvas
            key={`${viewerId ?? 'default'}-${activeRenderBackend}`}
            shadows={activeRenderBackend === 'webgl'}
            gl={(canvas) => {
              const rendererGeneration = ++webGpuRendererGenerationRef.current;
              if (activeRenderBackend === 'webgpu') {
                const isCurrentRenderer = () =>
                  rendererGeneration === webGpuRendererGenerationRef.current &&
                  (!('isConnected' in canvas) || canvas.isConnected);
                return createWebGpuRenderer(
                  canvas,
                  (backend) => {
                    if (!isCurrentRenderer()) return;
                    if (backend === 'webgl') {
                      setActiveRenderBackend('webgl');
                      setWebGpuReady(false);
                    } else {
                      setWebGpuReady(true);
                    }
                  },
                  () => {
                    if (!isCurrentRenderer()) return;
                    setActiveRenderBackend('webgl');
                    setWebGpuReady(false);
                  }
                );
              }

              return new THREE.WebGLRenderer({
                canvas,
                preserveDrawingBuffer: true,
                antialias: true,
                alpha: true,
                powerPreference: 'high-performance',
              });
            }}
            onCreated={({ gl }) => {
              gl.localClippingEnabled = true;
            }}
            frameloop={activeRenderBackend === 'webgpu' && !webGpuReady ? 'never' : 'demand'}
            style={{ width: '100%', height: '100%', background: sceneStyle.backgroundColor }}
          >
            <PreviewCanvasSizeSync
              surfaceRef={previewSurfaceRef}
              renderReady={activeRenderBackend !== 'webgpu' || webGpuReady}
              timingUrl={preview3dPath}
              modelReady={
                !isLoading &&
                !renderCancelled &&
                cancelledModelUrl !== preview3dPath &&
                failedModelUrl !== preview3dPath &&
                (!isModelingWorkbenchOpen || workbenchViewportVisible) &&
                displayedModel?.version === preview3dPath &&
                displayedModel.isComplete !== false
              }
            />

            {orthographic ? (
              <OrthographicCamera
                makeDefault
                position={sceneStyle.camera.defaultPosition}
                zoom={sceneStyle.camera.orthographicZoom}
                near={sceneStyle.camera.orthographicNear}
                far={sceneStyle.camera.baseFar}
              />
            ) : (
              <PerspectiveCamera
                makeDefault
                position={sceneStyle.camera.defaultPosition}
                fov={sceneStyle.camera.perspectiveFov}
                near={sceneStyle.camera.near}
                far={sceneStyle.camera.baseFar}
              />
            )}

            <ViewerCameraManager
              cameraControlsRef={cameraControlsRef}
              modelFrame={sceneFrame}
              orthographic={orthographic}
              sceneStyle={sceneStyle}
              showAxes={showAxes}
              showAxisLabels={showAxisLabels}
              animateInitialFrame={animateInitialFrameRef.current}
              interactionMode={interactionMode}
              selectionActive={!!selection.objectUuid}
              measurementCount={measurements.length}
              sectionState={sectionState}
            />

            {isModelingWorkbenchOpen && workbenchViewportVisible ? (
              <WorkbenchViewportTracker
                bridge={workbenchViewportBridge}
                component={workbenchViewportSelection?.component ?? null}
                bounds={workbenchViewportSelection?.bounds ?? null}
                transform={workbenchViewportSelection?.transform ?? null}
                onOverlayUpdate={setWorkbenchOverlayState}
              />
            ) : null}

            {isModelingWorkbenchOpen && workbenchViewportVisible && workbenchViewportSelection ? (
              <WorkbenchSelectionModel
                source={workbenchViewportSelection.source}
                components={workbenchViewportSelection.components}
                selectedIds={workbenchViewportSelection.selectedIds}
                baseBounds={workbenchViewportSelection.baseBounds}
                transform={workbenchViewportSelection.transform}
                color={theme.colors.accent.primary}
                onBoundsChange={(requestKey, bounds) =>
                  setWorkbenchExactBounds({ requestKey, bounds })
                }
              />
            ) : null}

            <EnvironmentWithFallback enabled={activeRenderBackend === 'webgl'} />
            <ambientLight
              color={sceneStyle.ambientLight.color}
              intensity={sceneStyle.ambientLight.intensity}
            />
            <directionalLight
              color={sceneStyle.directionalLight.color}
              position={sceneStyle.directionalLight.position}
              intensity={sceneStyle.directionalLight.intensity}
              castShadow={activeRenderBackend === 'webgl'}
              shadow-mapSize={sceneStyle.directionalLight.shadowMapSize}
            />

            <group name="helpersContainer">
              {showGrid && activeRenderBackend === 'webgl' ? (
                <Grid
                  infiniteGrid
                  cellSize={gridMetrics.cellSize}
                  sectionSize={gridMetrics.sectionSize}
                  fadeDistance={gridMetrics.fadeDistance}
                  cellThickness={gridMetrics.cellThickness}
                  sectionThickness={gridMetrics.sectionThickness}
                  cellColor={sceneStyle.gridColor}
                  sectionColor={sceneStyle.gridSectionColor}
                />
              ) : null}

              {showAxes && (
                <PreviewAxesOverlay
                  axisMetrics={axisMetrics}
                  sceneStyle={sceneStyle}
                  showLabels={showAxisLabels}
                />
              )}

              {showShadows &&
                activeRenderBackend === 'webgl' &&
                sceneStyle.contactShadows.enabledByDefault && (
                  <ContactShadows
                    position={[0, 0, 0]}
                    opacity={sceneStyle.contactShadows.opacity}
                    scale={sceneStyle.contactShadows.scale}
                    blur={sceneStyle.contactShadows.blur}
                    far={sceneStyle.contactShadows.far}
                  />
                )}
            </group>

            <ReferenceAssetLayer
              document={references.document}
              points={referencePoints}
              onPick={
                isReferenceOpen && referenceMeasuring
                  ? (pick) =>
                      setReferencePoints((old) => (old.length === 2 ? [pick] : [...old, pick]))
                  : undefined
              }
            />
            <group visible={!isModelingWorkbenchOpen || workbenchViewportVisible}>
              <SectionClipRedraw plane={sectionPlane} />
              {preview3dPath ? (
                <Preview3DModel
                  url={preview3dPath}
                  wireframe={wireframe}
                  sceneStyle={sceneStyle}
                  useModelColors={showModelColors}
                  onModelFrameChange={setModelFrame}
                  onModelChange={setLoadedModel}
                  onLoadError={handlePreviewLoadError}
                  loadingCancelled={cancelledModelUrl === preview3dPath}
                  retryRevision={retryRevision}
                />
              ) : null}

              {appliedMeshRepair ? (
                <primitive object={appliedMeshRepair.model.root} dispose={null} />
              ) : null}

              {isProductionCheckOpen &&
              productionVisualization &&
              displayedModel &&
              productionVisualization.version === displayedModel.version ? (
                <ProductionResultOverlay
                  model={displayedModel}
                  visualization={productionVisualization}
                />
              ) : null}
              {isPrintCheckOpen && printAnalysis && showPrintOverhang && displayedModel ? (
                <PrintOverhangOverlay
                  model={displayedModel}
                  environment={printEnvironment}
                  revision={printAnalysisRevision}
                  color={theme.colors.semantic.warning}
                />
              ) : null}

              {isPrintCheckOpen &&
              showPrintMeshIssues &&
              displayedModel &&
              printAnalysis?.meshIntegrity.affectedTriangleCount ? (
                <PrintMeshIssueOverlay
                  model={displayedModel}
                  revision={printAnalysisRevision}
                  color={theme.colors.semantic.error}
                />
              ) : null}

              {!isModelingWorkbenchOpen && interactionMode !== 'annotate' && selection.bounds ? (
                <SelectionBoundsOverlay bounds={selection.bounds} color="#3b82f6" />
              ) : null}
              {interactionMode === 'measure-bbox' && activeBounds ? (
                <BBoxOverlay bounds={activeBounds} />
              ) : null}
              {measurements.length > 0 || draftMeasurement.status !== 'idle' ? (
                <MeasurementOverlay3D
                  measurements={measurements}
                  draft={draftMeasurement}
                  selectedMeasurementId={selectedMeasurementId}
                  model={displayedModel}
                  accentColor={theme.colors.accent.primary}
                  accentHoverColor={theme.colors.accent.hover}
                  unit={settings.viewer.measurementUnit}
                  distanceLabel={t('previewTools.measure.distance')}
                  rendererBackend={activeRenderBackend}
                />
              ) : null}
              {interactionMode === 'section-plane' && displayedModel && sectionState?.enabled ? (
                <SectionPlaneOverlay
                  bounds={displayedModel.bounds}
                  state={sectionState}
                  color={sceneStyle.axis.xColor}
                  label={t('previewTools.section')}
                />
              ) : null}
            </group>
            <ViewerInteractionController
              mode={interactionMode}
              model={isModelingWorkbenchOpen ? null : displayedModel}
              snapEnabled={snapEnabled}
              draft={draftMeasurement}
              onHoverChange={setHoverSelection}
              onSelectionChange={handleSelectionChange}
              onDraftChange={setDraftMeasurement}
              onCommitMeasurement={handleCommitMeasurement}
            />

            <CameraControls
              ref={cameraControlsRef}
              makeDefault
              enabled={cameraControlsEnabled}
              minDistance={0.05}
              maxDistance={sceneStyle.camera.baseMaxDistance}
              mouseButtons={
                isModelingWorkbenchOpen
                  ? {
                      ...interactionConfig.mouseButtons,
                      left: VIEWER_CONTROL_ACTIONS.ROTATE,
                      right: VIEWER_CONTROL_ACTIONS.TRUCK,
                    }
                  : interactionConfig.mouseButtons
              }
              touches={interactionConfig.touches}
              dollyToCursor={!orthographic}
              dollySpeed={0.5}
              truckSpeed={1}
            />

            {showViewcube && activeRenderBackend === 'webgl' ? (
              <GizmoHelper alignment="bottom-left" margin={[80, 136]}>
                <GizmoViewcube
                  font="16px Inter, sans-serif"
                  opacity={1}
                  faces={['Front', 'Back', 'Top', 'Bottom', 'Left', 'Right']}
                  textColor={sceneStyle.backgroundColor}
                  color={sceneStyle.modelColor}
                />
              </GizmoHelper>
            ) : null}
          </Canvas>

          {!simplifiedUi && isModelingWorkbenchOpen && sourceCode && onSourceCodeChange ? (
            <ModelingWorkbench
              source={sourceCode}
              isAgentBusy={isAgentBusy}
              onSourceCodeChange={onSourceCodeChange}
              onRender={onModelingRender}
              onFitView={fitCurrentModelToView}
              wireframe={wireframe}
              onToggleWireframe={() => setWireframe((current) => !current)}
              onViewportVisibilityChange={setWorkbenchViewportVisible}
              viewportOverlayState={workbenchOverlayState}
              viewportBoundsOverride={
                workbenchViewportSelection &&
                workbenchExactBounds?.requestKey ===
                  `${workbenchViewportSelection.source}\u0000${workbenchViewportSelection.selectedIds.join('|')}`
                  ? workbenchExactBounds.bounds
                  : null
              }
              onViewportSelectionChange={setWorkbenchViewportSelection}
              viewportBridge={workbenchViewportBridge}
              workspacePanelControl={workspacePanelControl}
              onClose={() => setIsModelingWorkbenchOpen(false)}
            />
          ) : null}

          {interactionMode === 'annotate' &&
          previewSurfaceSize.width > 0 &&
          previewSurfaceSize.height > 0 ? (
            <AnnotationOverlay
              surface={previewSurfaceSize}
              shapes={annotationSession.shapes}
              draft={annotationSession.draft}
              onStageReady={(stage) => {
                annotationStageRef.current = stage;
              }}
              onStart={(point) => {
                annotationSession.beginDraft(normalizeViewerPoint(point, previewSurfaceSize));
              }}
              onMove={(point) => {
                if (!annotationSession.draft) {
                  return;
                }
                annotationSession.updateDraft(normalizeViewerPoint(point, previewSurfaceSize));
              }}
              onEnd={handleAnnotationCommit}
            />
          ) : null}

          {!simplifiedUi &&
            !isModelingWorkbenchOpen &&
            !isMobile &&
            (() => {
              const activeTool = VIEWER_TOOLS.find((t) => t.id === interactionMode);
              const ContextPanel = activeTool?.contextPanel;
              if (!ContextPanel) return null;
              return (
                <ToolPanel key={interactionMode} label={t(activeTool.labelKey)}>
                  <ContextPanel {...contextPanelProps} />
                </ToolPanel>
              );
            })()}

          {!simplifiedUi && interactionMode === 'annotate' ? (
            <AnnotationPanel
              tool={annotationSession.tool}
              onToolChange={annotationSession.setTool}
              onUndo={annotationSession.undoLast}
              onClear={handleAnnotationClear}
              onCancel={exitAnnotationMode}
              onAttach={handleAnnotationAttach}
              canUndo={Boolean(annotationSession.draft) || annotationSession.shapes.length > 0}
              canClear={Boolean(annotationSession.draft) || annotationSession.shapes.length > 0}
              canAttach={
                !isAttachingAnnotation && canAttachToAi && annotationSession.shapes.length > 0
              }
              attachState={
                !hasCurrentModelApiKey
                  ? 'add-api-key'
                  : isAttachingAnnotation
                    ? 'attaching'
                    : 'ready'
              }
            />
          ) : null}
        </div>
        {isReferenceOpen && !simplifiedUi ? (
          <ReferenceAssetsPanel
            key={draftKey ?? 'no-reference-scope'}
            workspace={references}
            onClose={() => setIsReferenceOpen(false)}
            measuring={referenceMeasuring}
            onMeasuring={(value) => {
              setReferenceMeasuring(value);
              setInteractionMode('orbit');
            }}
            points={referencePoints}
            onClearPoints={() => setReferencePoints([])}
            onFocus={(box) => {
              const controls = cameraControlsRef.current;
              if (controls)
                void fitCameraToModel({
                  cameraControls: controls,
                  frame: buildModelFrameFromSourceBox(box, 'reference-focus'),
                  orthographic,
                  sceneStyle,
                  enableTransition: true,
                });
            }}
          />
        ) : null}
        {hasOpenedProductionCheck && !simplifiedUi && displayedModel ? (
          <Suspense fallback={null}>
            <ProductionCheckPanel
              key={draftKey ?? 'temporary-production-review'}
              storageKey={draftKey}
              filePath={productionFilePath}
              model={displayedModel}
              active={isProductionCheckOpen && !isLoading}
              onClose={() => setIsProductionCheckOpen(false)}
              onVisualization={setProductionVisualization}
              meshRepair={{
                status: meshRepairStatus,
                report: appliedMeshRepair?.report ?? null,
                error: meshRepairError,
                repair: () => void handleRepairMesh(),
                undo: handleUndoMeshRepair,
              }}
            />
          </Suspense>
        ) : null}
        {isPrintCheckOpen && !simplifiedUi ? (
          <PrintCheckPanel
            analysis={printAnalysis}
            environment={printEnvironment}
            issue={printIssue}
            strategy={printStrategy}
            choosingBase={choosingPrintBase}
            showOverhang={showPrintOverhang}
            showMeshIssues={showPrintMeshIssues}
            meshRepairStatus={meshRepairStatus}
            meshRepairReport={appliedMeshRepair?.report ?? null}
            meshRepairError={meshRepairError}
            onEnvironmentChange={setPrintEnvironment}
            onIssueChange={setPrintIssue}
            onStrategyChange={setPrintStrategy}
            onChoosingBaseChange={(active) => {
              setChoosingPrintBase(active);
              if (active) {
                setInteractionMode('orbit');
                setLiveMessage(t('printCheck.chooseBaseHint'));
              }
            }}
            onShowOverhangChange={setShowPrintOverhang}
            onShowMeshIssuesChange={setShowPrintMeshIssues}
            onRestoreOrientation={restorePrintOrientation}
            onRecommendOrientation={recommendCurrentPrintOrientation}
            onReanalyze={() => setPrintAnalysisRevision((current) => current + 1)}
            onRepairMesh={() => void handleRepairMesh()}
            onUndoMeshRepair={handleUndoMeshRepair}
            onExportRepairedMesh={(format) => void handleExportRepairedMesh(format)}
            onClose={() => setIsPrintCheckOpen(false)}
          />
        ) : null}
      </div>
    </div>
  );
}

function PreviewAxesOverlay({
  axisMetrics,
  sceneStyle,
  showLabels,
}: {
  axisMetrics: ReturnType<typeof derivePreviewAxisMetrics>;
  sceneStyle: PreviewSceneStyle;
  showLabels: boolean;
}) {
  const overlay = useMemo(
    () => createPreviewAxesOverlay(axisMetrics, sceneStyle, { showLabels }),
    [axisMetrics, sceneStyle, showLabels]
  );
  const camera = useThree((state) => state.camera);
  const labelVisibilityRef = useRef<string | null>(null);

  useFrame(() => {
    const labelVisibility = getAxisLabelVisibility(camera, showLabels);
    const labelVisibilityKey = JSON.stringify(labelVisibility);
    const setAxisLabelsVisibility = overlay.userData.setAxisLabelsVisibility as
      | ((visibility: PreviewAxisLabelVisibility) => void)
      | undefined;

    if (setAxisLabelsVisibility && labelVisibilityRef.current !== labelVisibilityKey) {
      setAxisLabelsVisibility(labelVisibility);
      labelVisibilityRef.current = labelVisibilityKey;
    }

    const updateLabelScales = overlay.userData.updateLabelScales as
      | ((camera: THREE.Camera) => void)
      | undefined;
    updateLabelScales?.(camera);
  });

  useEffect(() => {
    labelVisibilityRef.current = null;
    return () => {
      disposePreviewAxesOverlay(overlay);
    };
  }, [overlay]);

  return <primitive object={overlay} />;
}

function tupleFromVector(vector: THREE.Vector3): [number, number, number] {
  return [vector.x, vector.y, vector.z];
}

function getAxisLabelVisibility(
  camera: THREE.Camera,
  showLabels: boolean
): PreviewAxisLabelVisibility {
  if (!showLabels) {
    return { x: false, y: false, z: false, origin: false };
  }

  const viewDirection = camera.getWorldDirection(new THREE.Vector3());
  const axisAlignmentThreshold = 0.96;
  const alignments = {
    x: Math.abs(viewDirection.x),
    y: Math.abs(viewDirection.z),
    z: Math.abs(viewDirection.y),
  } satisfies Record<'x' | 'y' | 'z', number>;

  let hiddenAxis: keyof typeof alignments | null = null;
  let strongestAlignment = 0;

  for (const axis of Object.keys(alignments) as Array<keyof typeof alignments>) {
    if (alignments[axis] > strongestAlignment) {
      strongestAlignment = alignments[axis];
      hiddenAxis = axis;
    }
  }

  if (!hiddenAxis || strongestAlignment < axisAlignmentThreshold) {
    return { x: true, y: true, z: true, origin: true };
  }

  return {
    x: hiddenAxis !== 'x',
    y: hiddenAxis !== 'y',
    z: hiddenAxis !== 'z',
    origin: true,
  };
}

function fitCameraToModel({
  cameraControls,
  frame,
  orthographic,
  sceneStyle,
  enableTransition,
}: {
  cameraControls: CameraControlsType;
  frame: ModelFrame;
  orthographic: boolean;
  sceneStyle: PreviewSceneStyle;
  enableTransition: boolean;
}) {
  if (!orthographic) {
    const expandedFitBox = getExpandedFitBox(frame.box, sceneStyle);
    const fitSphere = expandedFitBox.getBoundingSphere(new THREE.Sphere());
    const currentPosition = cameraControls.getPosition(new THREE.Vector3(), true);
    const currentTarget = cameraControls.getTarget(new THREE.Vector3(), true);
    const viewDirection = currentPosition.clone().sub(currentTarget);

    if (viewDirection.lengthSq() === 0) {
      viewDirection.set(...sceneStyle.camera.defaultPosition);
    }

    viewDirection.normalize();

    const nextDistance = cameraControls.getDistanceToFitSphere(fitSphere.radius);
    const nextPosition = fitSphere.center.clone().addScaledVector(viewDirection, nextDistance);

    return cameraControls.setLookAt(
      nextPosition.x,
      nextPosition.y,
      nextPosition.z,
      fitSphere.center.x,
      fitSphere.center.y,
      fitSphere.center.z,
      enableTransition
    );
  }

  return cameraControls.fitToBox(
    frame.box,
    enableTransition,
    getFitPaddingOptions(frame.box, sceneStyle)
  );
}
