import {
  captureOffscreen,
  captureViewContactSheet,
  type CaptureOptions,
  type ModelAxis,
  type PresetView,
} from './offscreenRenderer';
import type { PreviewSceneStyle } from './previewSceneConfig';
import { aiModelCaptureEncoding, encodeImageForModel } from '../utils/aiModelImage';
import { analyzeOffMesh, formatGeometryReport } from '../utils/meshAnalysis';

const MAX_CONTEXT_LINES = 200;
const TRUNCATION_LINES = 150;

export function isProjectContextSourceComplete(content: string | null): content is string {
  return content !== null && content.split('\n').length <= MAX_CONTEXT_LINES;
}

export const AI_PREVIEW_CAPTURE_WIDTH = 1200;
export const AI_PREVIEW_CAPTURE_HEIGHT = 900;
export const AI_2D_PREVIEW_CAPTURE_WIDTH = 1200;
export const AI_2D_PREVIEW_CAPTURE_HEIGHT = 630;

export interface ProjectContextOptions {
  renderTarget: string | null;
  renderTargetContent: string | null;
  allFiles: string[];
  activeProjectPath?: string | null;
  includeTopLevelListing?: boolean;
}

export interface PreviewScreenshotOptions {
  captureCurrentView: () => Promise<string | null>;
  get3dPreviewUrl: () => string | null;
  getPreviewSceneStyle: () => PreviewSceneStyle;
  getUseModelColors: () => boolean;
  view?: 'current' | 'front' | 'back' | 'top' | 'bottom' | 'left' | 'right' | 'isometric';
  azimuth?: number;
  elevation?: number;
}

export interface PreviewImageResult {
  image_data_url?: string;
  width?: number;
  height?: number;
  error?: string;
}

/**
 * List files and subfolders at a specific directory level.
 * Returns a formatted string with entries like:
 *   📁 lib/
 *   main.scad (render target)
 *   utils.scad
 */
export function listFolderEntries(
  allFiles: string[],
  folder: string,
  renderTarget?: string | null
): string {
  const prefix = folder ? `${folder}/` : '';
  const folders = new Set<string>();
  const files: string[] = [];

  for (const filePath of allFiles) {
    if (!filePath.startsWith(prefix)) continue;
    const remainder = filePath.slice(prefix.length);
    const slashIdx = remainder.indexOf('/');
    if (slashIdx >= 0) {
      folders.add(remainder.slice(0, slashIdx));
    } else {
      files.push(remainder);
    }
  }

  const lines: string[] = [];
  for (const dir of [...folders].sort()) {
    lines.push(`  📁 ${dir}/`);
  }
  for (const file of files.sort()) {
    const fullPath = prefix + file;
    lines.push(fullPath === renderTarget ? `  ${file} (render target)` : `  ${file}`);
  }

  return lines.join('\n');
}

export function buildProjectContextSummary({
  renderTarget,
  renderTargetContent,
  allFiles,
  activeProjectPath,
  includeTopLevelListing = true,
}: ProjectContextOptions): string {
  const parts: string[] = [];

  if (activeProjectPath && activeProjectPath !== renderTarget) {
    parts.push(`User is currently editing: ${activeProjectPath}`);
  }

  if (renderTarget) {
    parts.push(`Render target: ${renderTarget}`);
    if (renderTargetContent) {
      const lines = renderTargetContent.split('\n');
      if (lines.length > MAX_CONTEXT_LINES) {
        const truncated = lines.slice(0, TRUNCATION_LINES).join('\n');
        parts.push(
          `\n--- ${renderTarget} (showing ${TRUNCATION_LINES} of ${lines.length} lines) ---\n${truncated}\n\n[Truncated.]`
        );
      } else {
        parts.push(`\n--- ${renderTarget} ---\n${renderTargetContent}`);
      }
    }
  } else {
    parts.push('No render target set.');
  }

  if (allFiles.length === 0) {
    parts.push('\nNo project files.');
    return parts.join('\n');
  }

  if (includeTopLevelListing) {
    const topLevel = listFolderEntries(allFiles, '', renderTarget);
    parts.push(`\nProject files (${allFiles.length} total):\n${topLevel}`);
  } else {
    parts.push(`\nProject files: ${allFiles.length} total`);
  }

  return parts.join('\n');
}

const PREVIEW_SCREENSHOT_BACKGROUND = { color: '#000000', alpha: 0.3 };

export async function capturePreviewScreenshot({
  captureCurrentView,
  get3dPreviewUrl,
  getPreviewSceneStyle,
  getUseModelColors,
  view = 'current',
  azimuth,
  elevation,
}: PreviewScreenshotOptions): Promise<PreviewImageResult> {
  const preview3dUrl = get3dPreviewUrl();

  if (!preview3dUrl && view === 'current' && azimuth === undefined && elevation === undefined) {
    const dataUrl = await captureCurrentView();
    if (dataUrl) {
      return {
        image_data_url: await encodeImageForModel(dataUrl),
        width: AI_2D_PREVIEW_CAPTURE_WIDTH,
        height: AI_2D_PREVIEW_CAPTURE_HEIGHT,
      };
    }
    return {
      error:
        'No preview available. The code may not have been rendered yet, or the preview panel is not visible.',
    };
  }

  if (!preview3dUrl) {
    return {
      error:
        'No 3D model available for angle-specific views. Render the code first, or use view="current" to capture the 2D SVG preview.',
    };
  }

  try {
    const opts: CaptureOptions = {};
    if (azimuth !== undefined || elevation !== undefined) {
      opts.azimuth = azimuth;
      opts.elevation = elevation;
    } else {
      opts.view = view === 'current' ? 'isometric' : view;
    }
    opts.width = AI_PREVIEW_CAPTURE_WIDTH;
    opts.height = AI_PREVIEW_CAPTURE_HEIGHT;
    opts.showAxesOverlay = false;
    opts.sceneStyle = getPreviewSceneStyle();
    opts.useModelColors = getUseModelColors();
    // A neutral translucent black reads well over every theme in the chat.
    opts.translucentBackground = PREVIEW_SCREENSHOT_BACKGROUND;
    opts.encoding = aiModelCaptureEncoding();
    const dataUrl = await captureOffscreen(preview3dUrl, opts);
    return {
      image_data_url: await encodeImageForModel(dataUrl),
      width: AI_PREVIEW_CAPTURE_WIDTH,
      height: AI_PREVIEW_CAPTURE_HEIGHT,
    };
  } catch (err) {
    return {
      error: `Failed to capture screenshot: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

const NO_MESH_ERROR =
  'No 3D model available. The preview has not produced a 3D mesh; fix any compile errors and retry. 2D (SVG) designs have no mesh to inspect.';

export interface PreviewEvidenceContext {
  get3dPreviewUrl: () => string | null;
  getPreviewSceneStyle: () => PreviewSceneStyle;
  getUseModelColors: () => boolean;
}

/** Default camera view that faces the cut plane of a section. */
export function defaultSectionView(axis: ModelAxis, keep: 'below' | 'above'): PresetView {
  if (axis === 'x') return keep === 'below' ? 'right' : 'left';
  if (axis === 'y') return keep === 'below' ? 'back' : 'front';
  return keep === 'below' ? 'top' : 'bottom';
}

/**
 * Deterministic geometry evidence: fetch the last rendered OFF mesh and
 * report bounds, volume, shells, and manifold problems as text (no vision
 * tokens needed).
 */
export async function inspectPreviewGeometry(
  get3dPreviewUrl: () => string | null
): Promise<string> {
  const preview3dUrl = get3dPreviewUrl();
  if (!preview3dUrl) {
    return `❌ ${NO_MESH_ERROR}`;
  }

  try {
    const response = await fetch(preview3dUrl);
    if ('ok' in response && response.ok === false) {
      return `❌ Failed to load the rendered mesh (${response.status}).`;
    }
    const report = analyzeOffMesh(await response.text());
    return [
      formatGeometryReport(report),
      '',
      'Dimensions are in OpenSCAD model units (conventionally mm).',
    ].join('\n');
  } catch (err) {
    return `❌ Failed to analyze geometry: ${err instanceof Error ? err.message : String(err)}`;
  }
}

/** Capture a labeled multi-view contact sheet (orthographic engineering views). */
export async function captureOrthographicViews(
  context: PreviewEvidenceContext,
  views?: PresetView[]
): Promise<PreviewImageResult> {
  const preview3dUrl = context.get3dPreviewUrl();
  if (!preview3dUrl) {
    return { error: NO_MESH_ERROR };
  }

  try {
    const viewCount = views && views.length > 0 ? views.length : 4;
    const columns = Math.min(2, viewCount);
    const rows = Math.ceil(viewCount / columns);
    const cellWidth = AI_PREVIEW_CAPTURE_WIDTH / 2;
    const cellHeight = AI_PREVIEW_CAPTURE_HEIGHT / 2;
    const dataUrl = await captureViewContactSheet(preview3dUrl, {
      views,
      cellWidth,
      cellHeight,
      showAxesOverlay: false,
      sceneStyle: context.getPreviewSceneStyle(),
      useModelColors: context.getUseModelColors(),
      encoding: aiModelCaptureEncoding(),
    });
    return {
      image_data_url: await encodeImageForModel(dataUrl),
      width: cellWidth * columns,
      height: cellHeight * rows,
    };
  } catch (err) {
    return {
      error: `Failed to capture orthographic views: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/** Capture a cross-section view exposing interior geometry at a cut plane. */
export async function captureSectionView(
  context: PreviewEvidenceContext,
  section: {
    axis: ModelAxis;
    position?: number;
    keep?: 'below' | 'above';
    view?: PresetView;
  }
): Promise<PreviewImageResult> {
  const preview3dUrl = context.get3dPreviewUrl();
  if (!preview3dUrl) {
    return { error: NO_MESH_ERROR };
  }

  const keep = section.keep ?? 'below';
  try {
    const dataUrl = await captureOffscreen(preview3dUrl, {
      view: section.view ?? defaultSectionView(section.axis, keep),
      width: AI_PREVIEW_CAPTURE_WIDTH,
      height: AI_PREVIEW_CAPTURE_HEIGHT,
      showAxesOverlay: false,
      orthographic: true,
      sectionPlane: {
        axis: section.axis,
        position: section.position,
        keep,
      },
      sceneStyle: context.getPreviewSceneStyle(),
      useModelColors: context.getUseModelColors(),
      encoding: aiModelCaptureEncoding(),
    });
    return {
      image_data_url: await encodeImageForModel(dataUrl),
      width: AI_PREVIEW_CAPTURE_WIDTH,
      height: AI_PREVIEW_CAPTURE_HEIGHT,
    };
  } catch (err) {
    return {
      error: `Failed to capture section view: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
