import * as THREE from 'three';
import { RoomEnvironment } from 'three-stdlib';
import { FALLBACK_PREVIEW_SCENE_STYLE, type PreviewSceneStyle } from './previewSceneConfig';
import {
  derivePreviewAxisMetrics,
  derivePreviewFramingMetrics,
  derivePreviewGridMetrics,
  getExpandedFitBox,
  getOffsetCaptureCenter,
} from './previewFraming';
import { createPreviewAxesOverlay, disposePreviewAxesOverlay } from './previewAxes';
import { buildPreview3dObject, loadOffPreviewModelFromUrl } from './preview3dModel';

export type PresetView = 'front' | 'back' | 'top' | 'bottom' | 'left' | 'right' | 'isometric';

export type ModelAxis = 'x' | 'y' | 'z';

export interface SectionPlaneOptions {
  /** Cut axis in OpenSCAD model coordinates (z is "up"). */
  axis: ModelAxis;
  /** Cut position along the axis in model units. Defaults to the model's center on that axis. */
  position?: number;
  /** Which side of the cut stays visible. Defaults to 'below'. */
  keep?: 'below' | 'above';
}

export interface CaptureOptions {
  view?: PresetView | 'current';
  azimuth?: number;
  elevation?: number;
  width?: number;
  height?: number;
  sceneStyle?: PreviewSceneStyle;
  useModelColors?: boolean;
  /** Include the colored axis overlay in the capture. Defaults to true. */
  showAxesOverlay?: boolean;
  /** Use an orthographic camera (engineering views) instead of perspective. */
  orthographic?: boolean;
  /** Positive values move the model upward in the captured frame. */
  verticalFramingOffsetRatio?: number;
  /** Clip the model at a plane to expose interior geometry. */
  sectionPlane?: SectionPlaneOptions;
  /** Render over a translucent background (PNG alpha) instead of the scene's opaque color. */
  translucentBackground?: { color: string; alpha: number };
  /**
   * Output encoding. Defaults to PNG. AI captures ask for the model's format directly instead of
   * encoding a PNG only to decode and re-encode it.
   */
  encoding?: CaptureEncoding;
}

export interface CaptureEncoding {
  type: string;
  quality?: number;
}

export interface ContactSheetOptions {
  views?: PresetView[];
  /** Size of each individual view cell. */
  cellWidth?: number;
  cellHeight?: number;
  sceneStyle?: PreviewSceneStyle;
  useModelColors?: boolean;
  showAxesOverlay?: boolean;
  orthographic?: boolean;
  sectionPlane?: SectionPlaneOptions;
  /**
   * Output encoding. Defaults to PNG. AI captures ask for the model's format directly instead of
   * encoding a PNG only to decode and re-encode it.
   */
  encoding?: CaptureEncoding;
}

const PRESET_DIRECTIONS: Record<PresetView, [number, number, number]> = {
  front: [0, 0, 1],
  back: [0, 0, -1],
  top: [0, 1, 0],
  bottom: [0, -1, 0],
  left: [-1, 0, 0],
  right: [1, 0, 0],
  isometric: [1, 1, 1],
};

const DEFAULT_SHEET_VIEWS: PresetView[] = ['front', 'right', 'top', 'isometric'];

function computeCameraPosition(
  direction: [number, number, number],
  center: THREE.Vector3,
  distance: number
): THREE.Vector3 {
  const dir = new THREE.Vector3(...direction).normalize();
  return center.clone().add(dir.multiplyScalar(distance));
}

function azimuthElevationToDirection(
  azimuthDeg: number,
  elevationDeg: number
): [number, number, number] {
  const az = (azimuthDeg * Math.PI) / 180;
  const el = (elevationDeg * Math.PI) / 180;
  const cosEl = Math.cos(el);
  return [cosEl * Math.sin(az), Math.sin(el), cosEl * Math.cos(az)];
}

/**
 * Map a model-space (OpenSCAD, z-up) section plane to a world-space clipping
 * plane. The preview root applies rotation.x = -π/2, so model (x, y, z) maps
 * to world (x, z, -y).
 */
export function buildWorldClippingPlane(section: {
  axis: ModelAxis;
  position: number;
  keep: 'below' | 'above';
}): THREE.Plane {
  const { axis, position, keep } = section;
  let normal: THREE.Vector3;
  if (axis === 'x') {
    normal = new THREE.Vector3(1, 0, 0);
  } else if (axis === 'z') {
    normal = new THREE.Vector3(0, 1, 0); // model z → world y
  } else {
    normal = new THREE.Vector3(0, 0, -1); // model y → world -z
  }

  // THREE keeps geometry where normal·p + constant >= 0. For 'below' we keep
  // the side where the model coordinate is <= position.
  if (keep === 'below') {
    return new THREE.Plane(normal.clone().negate(), position);
  }
  return new THREE.Plane(normal, -position);
}

/** Model-axis coordinate range derived from the world-space (rotated) box. */
export function modelAxisRangeFromWorldBox(
  box: THREE.Box3,
  axis: ModelAxis
): { min: number; max: number } {
  if (axis === 'x') return { min: box.min.x, max: box.max.x };
  if (axis === 'z') return { min: box.min.y, max: box.max.y };
  return { min: -box.max.z, max: -box.min.z };
}

interface OffscreenScene {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  canvas: HTMLCanvasElement;
  fitSphere: THREE.Sphere;
  cameraFar: number;
  sceneStyle: PreviewSceneStyle;
  width: number;
  height: number;
  worldBox: THREE.Box3;
  dispose: () => void;
}

/**
 * One WebGL renderer, its prefiltered room environment and the last parsed mesh are reused across
 * captures. Creating a context, compiling its shaders, prefiltering the environment and parsing the
 * mesh again in a fresh worker cost far more than drawing a frame, and an AI review step takes
 * several captures of the same mesh. Everything is released after a short idle period.
 */
interface SharedCaptureRenderer {
  renderer: THREE.WebGLRenderer;
  canvas: HTMLCanvasElement;
  environment: THREE.WebGLRenderTarget;
  lost: boolean;
  dispose: () => void;
}

const SHARED_CAPTURE_IDLE_MS = 60_000;
let sharedRenderer: SharedCaptureRenderer | null = null;
let cachedCaptureModel: {
  key: string;
  model: Promise<Awaited<ReturnType<typeof loadOffPreviewModelFromUrl>>>;
} | null = null;
let releaseTimer: ReturnType<typeof setTimeout> | undefined;
let captureQueue: Promise<unknown> = Promise.resolve();
let pendingCaptures = 0;

function createSharedRenderer(): SharedCaptureRenderer {
  const canvas = document.createElement('canvas');
  // Alpha is always available: opaque captures draw an opaque scene background over it.
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    preserveDrawingBuffer: true,
    alpha: true,
  });
  renderer.setPixelRatio(1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const pmremGenerator = new THREE.PMREMGenerator(renderer);
  const environmentScene = RoomEnvironment();
  const environment = pmremGenerator.fromScene(environmentScene, 0.04);
  pmremGenerator.dispose();
  environmentScene.traverse((child) => {
    disposeObjectResources(
      child as THREE.Object3D & {
        geometry?: { dispose: () => void };
        material?: { dispose: () => void } | Array<{ dispose: () => void }>;
      }
    );
  });
  const shared: SharedCaptureRenderer = {
    renderer,
    canvas,
    environment,
    lost: false,
    dispose: () => {
      environment.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
  canvas.addEventListener('webglcontextlost', () => {
    shared.lost = true;
  });
  return shared;
}

function acquireSharedRenderer(): SharedCaptureRenderer {
  if (sharedRenderer?.lost) {
    sharedRenderer.dispose();
    sharedRenderer = null;
  }
  sharedRenderer ??= createSharedRenderer();
  return sharedRenderer;
}

function releaseSharedCaptureResources(): void {
  releaseTimer = undefined;
  sharedRenderer?.dispose();
  sharedRenderer = null;
  const cached = cachedCaptureModel;
  cachedCaptureModel = null;
  void cached?.model.then(
    (model) => model.dispose(),
    () => undefined
  );
}

/** The parsed mesh of the latest preview; a new preview URL replaces (and frees) the old one. */
function loadCaptureModel(preview3dUrl: string, fallbackColor: string) {
  const key = `${preview3dUrl}\0${fallbackColor}`;
  if (cachedCaptureModel?.key === key) return cachedCaptureModel.model;
  const previous = cachedCaptureModel;
  const model = loadOffPreviewModelFromUrl({
    url: preview3dUrl,
    fallbackColor,
    version: 'offscreen-capture',
  });
  const entry = { key, model };
  cachedCaptureModel = entry;
  model.catch(() => {
    if (cachedCaptureModel === entry) cachedCaptureModel = null;
  });
  // Captures run one at a time, so no capture still draws the previous mesh.
  void previous?.model.then(
    (parsed) => parsed.dispose(),
    () => undefined
  );
  return model;
}

function encodeCanvas(canvas: HTMLCanvasElement, encoding?: CaptureEncoding): string {
  return encoding
    ? canvas.toDataURL(encoding.type, encoding.quality)
    : canvas.toDataURL('image/png');
}

/** Captures share one renderer, so they run one at a time in request order. */
function enqueueCapture<T>(run: () => Promise<T>): Promise<T> {
  clearTimeout(releaseTimer);
  releaseTimer = undefined;
  pendingCaptures += 1;
  const result = captureQueue.then(run, run);
  captureQueue = result.then(
    () => undefined,
    () => undefined
  );
  void captureQueue.then(() => {
    pendingCaptures -= 1;
    if (pendingCaptures === 0) {
      clearTimeout(releaseTimer);
      releaseTimer = setTimeout(releaseSharedCaptureResources, SHARED_CAPTURE_IDLE_MS);
    }
  });
  return result;
}

async function setupOffscreenScene(
  preview3dUrl: string,
  options: {
    width: number;
    height: number;
    sceneStyle: PreviewSceneStyle;
    useModelColors: boolean;
    showAxesOverlay: boolean;
    sectionPlane?: SectionPlaneOptions;
    translucentBackground?: { color: string; alpha: number };
  }
): Promise<OffscreenScene> {
  const { width, height, sceneStyle, useModelColors } = options;
  const parsedModel = await loadCaptureModel(preview3dUrl, sceneStyle.modelColor);
  const previewObject = buildPreview3dObject({
    parsed: parsedModel,
    sceneStyle,
    useModelColors,
  });

  const { renderer, canvas, environment } = acquireSharedRenderer();
  const translucentBackground = options.translucentBackground;
  if (translucentBackground) {
    renderer.setClearColor(translucentBackground.color, translucentBackground.alpha);
  } else {
    renderer.setClearColor(sceneStyle.backgroundColor, 1);
  }
  renderer.setSize(width, height, false);
  renderer.shadowMap.enabled =
    sceneStyle.contactShadows.enabledByDefault || sceneStyle.directionalLight.intensity > 0;
  renderer.localClippingEnabled = Boolean(options.sectionPlane);

  if (options.sectionPlane) {
    const axis = options.sectionPlane.axis;
    const keep = options.sectionPlane.keep ?? 'below';
    const range = modelAxisRangeFromWorldBox(parsedModel.frame.box, axis);
    const position = options.sectionPlane.position ?? (range.min + range.max) / 2;
    const plane = buildWorldClippingPlane({ axis, position, keep });
    for (const mesh of previewObject.meshes) {
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials) {
        material.clippingPlanes = [plane];
        material.clipShadows = true;
      }
    }
  }

  const scene = new THREE.Scene();
  scene.background = translucentBackground ? null : new THREE.Color(sceneStyle.backgroundColor);
  scene.environment = environment.texture;

  scene.add(previewObject.root);

  const ambientLight = new THREE.AmbientLight(
    sceneStyle.ambientLight.color,
    sceneStyle.ambientLight.intensity
  );
  scene.add(ambientLight);

  const directionalLight = new THREE.DirectionalLight(
    sceneStyle.directionalLight.color,
    sceneStyle.directionalLight.intensity
  );
  directionalLight.position.set(...sceneStyle.directionalLight.position);
  directionalLight.castShadow = true;
  directionalLight.shadow.mapSize.set(...sceneStyle.directionalLight.shadowMapSize);
  scene.add(directionalLight);

  const modelFrame = parsedModel.frame;
  const framing = derivePreviewFramingMetrics(modelFrame.box, sceneStyle);
  const axesOverlay = options.showAxesOverlay
    ? createPreviewAxesOverlay(
        derivePreviewAxisMetrics(modelFrame, derivePreviewGridMetrics(modelFrame)),
        sceneStyle,
        { showLabels: false }
      )
    : null;
  if (axesOverlay) {
    scene.add(axesOverlay);
  }

  const fitSphere = getExpandedFitBox(modelFrame.box, sceneStyle).getBoundingSphere(
    new THREE.Sphere()
  );

  // The renderer, environment and parsed mesh are shared; free only this capture's objects.
  const dispose = () => {
    if (axesOverlay) {
      disposePreviewAxesOverlay(axesOverlay);
    }
    previewObject.dispose();
    directionalLight.dispose();
  };

  return {
    renderer,
    scene,
    canvas,
    fitSphere,
    cameraFar: framing.cameraFar,
    sceneStyle,
    width,
    height,
    worldBox: modelFrame.box,
    dispose,
  };
}

function buildCameraForDirection(
  context: OffscreenScene,
  direction: [number, number, number],
  orthographic: boolean,
  verticalFramingOffsetRatio = 0
): THREE.Camera {
  const { fitSphere, sceneStyle, width, height, cameraFar } = context;
  const aspect = width / height;
  const captureCenter = getOffsetCaptureCenter(
    fitSphere.center,
    fitSphere.radius,
    verticalFramingOffsetRatio
  );

  if (orthographic) {
    const margin = 1.05;
    const radius = Math.max(fitSphere.radius, 0.001) * margin;
    const halfHeight = aspect >= 1 ? radius : radius / aspect;
    const halfWidth = halfHeight * aspect;
    const distance = radius * 3;
    const camera = new THREE.OrthographicCamera(
      -halfWidth,
      halfWidth,
      halfHeight,
      -halfHeight,
      0.01,
      distance + radius * 4
    );
    camera.position.copy(computeCameraPosition(direction, captureCenter, distance));
    camera.up.set(0, 1, 0);
    camera.lookAt(captureCenter);
    return camera;
  }

  const camera = new THREE.PerspectiveCamera(
    sceneStyle.camera.perspectiveFov,
    aspect,
    sceneStyle.camera.near,
    cameraFar
  );
  camera.position.copy(
    computeCameraPosition(
      direction,
      captureCenter,
      getDistanceToFitSphere(camera, fitSphere.radius)
    )
  );
  camera.lookAt(captureCenter);
  return camera;
}

function resolveDirection(options: CaptureOptions): [number, number, number] {
  if (options.azimuth !== undefined || options.elevation !== undefined) {
    return azimuthElevationToDirection(options.azimuth ?? 45, options.elevation ?? 30);
  }
  const preset = (options.view as PresetView) || 'isometric';
  return PRESET_DIRECTIONS[preset] ?? PRESET_DIRECTIONS.isometric;
}

async function captureOffscreenNow(
  preview3dUrl: string,
  options: CaptureOptions = {}
): Promise<string> {
  const sceneStyle = options.sceneStyle ?? FALLBACK_PREVIEW_SCENE_STYLE;
  const useModelColors = options.useModelColors ?? true;
  const { width = sceneStyle.screenshot.width, height = sceneStyle.screenshot.height } = options;

  const context = await setupOffscreenScene(preview3dUrl, {
    width,
    height,
    sceneStyle,
    useModelColors,
    showAxesOverlay: options.showAxesOverlay ?? true,
    sectionPlane: options.sectionPlane,
    translucentBackground: options.translucentBackground,
  });

  try {
    const camera = buildCameraForDirection(
      context,
      resolveDirection(options),
      options.orthographic ?? false,
      options.verticalFramingOffsetRatio
    );
    context.renderer.render(context.scene, camera);
    return encodeCanvas(context.canvas, options.encoding);
  } finally {
    context.dispose();
  }
}

/** Capture publication views from one loaded mesh and one disposable WebGL context. */
async function captureOffscreenViewsNow(
  preview3dUrl: string,
  views: PresetView[],
  options: CaptureOptions = {}
): Promise<Array<{ view: PresetView; dataUrl: string }>> {
  const sceneStyle = options.sceneStyle ?? FALLBACK_PREVIEW_SCENE_STYLE;
  const context = await setupOffscreenScene(preview3dUrl, {
    width: options.width ?? 768,
    height: options.height ?? 576,
    sceneStyle,
    useModelColors: options.useModelColors ?? true,
    showAxesOverlay: false,
  });
  try {
    return views.map((view) => {
      const camera = buildCameraForDirection(
        context,
        PRESET_DIRECTIONS[view],
        view !== 'isometric'
      );
      context.renderer.render(context.scene, camera);
      return { view, dataUrl: context.canvas.toDataURL('image/png') };
    });
  } finally {
    context.dispose();
  }
}

/**
 * Render several preset views of the model and composite them into a single
 * labeled contact sheet (2 columns). Used by the AI copilot to inspect a model
 * from multiple angles with one image.
 */
async function captureViewContactSheetNow(
  preview3dUrl: string,
  options: ContactSheetOptions = {}
): Promise<string> {
  const sceneStyle = options.sceneStyle ?? FALLBACK_PREVIEW_SCENE_STYLE;
  const useModelColors = options.useModelColors ?? true;
  const views = options.views && options.views.length > 0 ? options.views : DEFAULT_SHEET_VIEWS;
  const cellWidth = options.cellWidth ?? Math.floor(sceneStyle.screenshot.width / 2);
  const cellHeight = options.cellHeight ?? Math.floor(sceneStyle.screenshot.height / 2);

  const context = await setupOffscreenScene(preview3dUrl, {
    width: cellWidth,
    height: cellHeight,
    sceneStyle,
    useModelColors,
    showAxesOverlay: options.showAxesOverlay ?? true,
    sectionPlane: options.sectionPlane,
  });

  try {
    const columns = Math.min(2, views.length);
    const rows = Math.ceil(views.length / columns);
    const sheet = document.createElement('canvas');
    sheet.width = cellWidth * columns;
    sheet.height = cellHeight * rows;
    const sheetContext = sheet.getContext('2d');
    if (!sheetContext) {
      throw new Error('Canvas 2D context is unavailable for contact sheet composition.');
    }
    sheetContext.fillStyle = '#000000';
    sheetContext.fillRect(0, 0, sheet.width, sheet.height);

    const orthographic = options.orthographic ?? true;
    for (let index = 0; index < views.length; index += 1) {
      const view = views[index];
      const direction = PRESET_DIRECTIONS[view] ?? PRESET_DIRECTIONS.isometric;
      const camera = buildCameraForDirection(
        context,
        direction,
        // Isometric reads better with perspective-style depth even on ortho sheets.
        view === 'isometric' ? false : orthographic
      );
      context.renderer.render(context.scene, camera);

      const cellX = (index % columns) * cellWidth;
      const cellY = Math.floor(index / columns) * cellHeight;
      sheetContext.drawImage(context.canvas, cellX, cellY, cellWidth, cellHeight);

      const label = view === 'isometric' ? 'isometric' : `${view} (ortho)`;
      const fontSize = Math.max(12, Math.round(cellHeight / 24));
      sheetContext.font = `${fontSize}px sans-serif`;
      const labelWidth = sheetContext.measureText(label).width;
      sheetContext.fillStyle = 'rgba(0, 0, 0, 0.6)';
      sheetContext.fillRect(cellX, cellY, labelWidth + fontSize, fontSize * 1.8);
      sheetContext.fillStyle = '#ffffff';
      sheetContext.fillText(label, cellX + fontSize / 2, cellY + fontSize * 1.25);
    }

    return encodeCanvas(sheet, options.encoding);
  } finally {
    context.dispose();
  }
}

/** Render one view of the model to a PNG data URL. */
export function captureOffscreen(preview3dUrl: string, options: CaptureOptions = {}) {
  return enqueueCapture(() => captureOffscreenNow(preview3dUrl, options));
}

/** Capture publication views from one loaded mesh. */
export function captureOffscreenViews(
  preview3dUrl: string,
  views: PresetView[],
  options: CaptureOptions = {}
) {
  return enqueueCapture(() => captureOffscreenViewsNow(preview3dUrl, views, options));
}

/** Render several preset views into one labeled contact sheet (2 columns). */
export function captureViewContactSheet(preview3dUrl: string, options: ContactSheetOptions = {}) {
  return enqueueCapture(() => captureViewContactSheetNow(preview3dUrl, options));
}

function getDistanceToFitSphere(camera: THREE.PerspectiveCamera, radius: number) {
  const verticalFov = THREE.MathUtils.degToRad(camera.fov);
  const horizontalFov = 2 * Math.atan(Math.tan(verticalFov / 2) * camera.aspect);
  const limitingFov = Math.min(verticalFov, horizontalFov);

  return radius / Math.sin(limitingFov / 2);
}

function disposeObjectResources(
  object: THREE.Object3D & {
    geometry?: { dispose: () => void };
    material?: { dispose: () => void } | Array<{ dispose: () => void }>;
  }
) {
  object.geometry?.dispose();

  if (Array.isArray(object.material)) {
    object.material.forEach((entry) => entry.dispose());
    return;
  }

  object.material?.dispose();
}
