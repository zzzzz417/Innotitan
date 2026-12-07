import {
  getRenderService,
  hasOnlyTopLevelDimensionMismatchErrors,
  type RenderOptions,
  type RenderResult,
} from '@ui/services/renderService';
import { getOrCreateRenderThumbnail } from '@ui/services/renderThumbnailService';
import type { PreviewSceneStyle } from '@ui/services/previewSceneConfig';
import type { RenderArtifact } from '@ui/stores/renderArtifactStore';
import type { ProjectFileModelVersion } from './projectModelHistory.web';

const MAX_CACHED_THUMBNAILS = 48;

interface ProjectVersionThumbnailDependencies {
  render: (code: string, options: RenderOptions) => Promise<RenderResult>;
  createThumbnail: (artifact: RenderArtifact) => Promise<string>;
  createObjectUrl: (blob: Blob) => string;
  revokeObjectUrl: (url: string) => void;
}

export interface ProjectVersionThumbnailGenerator {
  getOrCreate: (
    version: ProjectFileModelVersion,
    sceneStyle: PreviewSceneStyle,
    useModelColors: boolean
  ) => Promise<string>;
  clear: () => void;
}

function createCacheKey(
  version: ProjectFileModelVersion,
  sceneStyle: PreviewSceneStyle,
  useModelColors: boolean
): string {
  return [
    version.contentHash,
    version.renderTargetPath,
    sceneStyle.backgroundColor,
    sceneStyle.modelColor,
    sceneStyle.gridColor,
    useModelColors ? 'colors' : 'solid',
  ].join(':');
}

function renderError(result: RenderResult): Error {
  const message = result.diagnostics
    .filter((diagnostic) => diagnostic.severity === 'error')
    .map((diagnostic) => diagnostic.message)
    .join('\n');
  return new Error(message || 'OpenSCAD did not produce a preview');
}

async function renderHistoricalVersion(
  version: ProjectFileModelVersion,
  sceneStyle: PreviewSceneStyle,
  useModelColors: boolean,
  dependencies: ProjectVersionThumbnailDependencies
): Promise<string> {
  const baseOptions: RenderOptions = {
    backend: 'manifold',
    auxiliaryFiles: version.files,
    inputPath: version.renderTargetPath,
  };
  let result = await dependencies.render(version.sourceCode, {
    ...baseOptions,
    view: '3d',
  });

  if (
    result.output.length === 0 &&
    (result.diagnostics.every((diagnostic) => diagnostic.severity !== 'error') ||
      hasOnlyTopLevelDimensionMismatchErrors(result.diagnostics))
  ) {
    result = await dependencies.render(version.sourceCode, {
      ...baseOptions,
      view: '2d',
    });
  }

  if (result.output.length === 0) {
    throw renderError(result);
  }

  const previewUrl = dependencies.createObjectUrl(
    new Blob([result.output], {
      type: result.kind === 'mesh' ? 'text/plain;charset=utf-8' : 'image/svg+xml',
    })
  );
  try {
    const artifact: RenderArtifact = {
      artifactId: `history:${createCacheKey(version, sceneStyle, useModelColors)}`,
      requestId: version.projectVersion,
      renderTargetPath: version.renderTargetPath,
      workspaceRoot: null,
      sourceHash: version.contentHash,
      previewKind: result.kind,
      previewSrc: previewUrl,
      diagnostics: result.diagnostics,
      error: '',
      dimensionMode: result.kind === 'mesh' ? '3d' : '2d',
      sceneStyle,
      useModelColors,
      createdAt: Date.parse(version.createdAt),
    };
    return await dependencies.createThumbnail(artifact);
  } finally {
    dependencies.revokeObjectUrl(previewUrl);
  }
}

export function createProjectVersionThumbnailGenerator(
  dependencies: ProjectVersionThumbnailDependencies
): ProjectVersionThumbnailGenerator {
  const cache = new Map<string, string>();
  const pending = new Map<string, Promise<string>>();
  let queue = Promise.resolve();

  function remember(key: string, dataUrl: string): string {
    cache.delete(key);
    cache.set(key, dataUrl);
    while (cache.size > MAX_CACHED_THUMBNAILS) {
      const oldestKey = cache.keys().next().value;
      if (!oldestKey) break;
      cache.delete(oldestKey);
    }
    return dataUrl;
  }

  return {
    getOrCreate(version, sceneStyle, useModelColors) {
      const key = createCacheKey(version, sceneStyle, useModelColors);
      const cached = cache.get(key);
      if (cached) return Promise.resolve(cached);

      const inFlight = pending.get(key);
      if (inFlight) return inFlight;

      const thumbnailPromise = queue
        .then(() => renderHistoricalVersion(version, sceneStyle, useModelColors, dependencies))
        .then((dataUrl) => remember(key, dataUrl))
        .finally(() => pending.delete(key));

      queue = thumbnailPromise.then(
        () => undefined,
        () => undefined
      );
      pending.set(key, thumbnailPromise);
      return thumbnailPromise;
    },
    clear() {
      cache.clear();
      pending.clear();
      queue = Promise.resolve();
    },
  };
}

const projectVersionThumbnailGenerator = createProjectVersionThumbnailGenerator({
  render: (code, options) => getRenderService().render(code, options),
  createThumbnail: (artifact) => getOrCreateRenderThumbnail(artifact),
  createObjectUrl: (blob) => URL.createObjectURL(blob),
  revokeObjectUrl: (url) => URL.revokeObjectURL(url),
});

export function getOrCreateProjectVersionThumbnail(
  version: ProjectFileModelVersion,
  sceneStyle: PreviewSceneStyle,
  useModelColors: boolean
): Promise<string> {
  return projectVersionThumbnailGenerator.getOrCreate(version, sceneStyle, useModelColors);
}
