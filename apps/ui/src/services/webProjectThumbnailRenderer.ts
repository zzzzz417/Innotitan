import type { RenderArtifact } from '../stores/renderArtifactStore';
import {
  WasmRenderService,
  hasOnlyTopLevelDimensionMismatchErrors,
  type IRenderService,
  type RenderResult,
} from './renderService';
import { getOrCreateRenderThumbnail } from './renderThumbnailService';
import type { PreviewSceneStyle } from './previewSceneConfig';

export interface WebProjectThumbnailRenderInput {
  fileKey: string;
  path: string;
  revisionHash: string;
  entrySourceHash: string;
  sourceCode: string;
  auxiliaryFiles: Record<string, string>;
  isStandalone: boolean;
  sceneStyle: PreviewSceneStyle;
  useModelColors: boolean;
  artifact: RenderArtifact | null;
}

export interface WebProjectThumbnailRenderer {
  prepare: () => Promise<void>;
  render: (input: WebProjectThumbnailRenderInput) => Promise<string>;
  cancel: () => void;
}

interface RendererDependencies {
  service: IRenderService;
  createThumbnail: typeof getOrCreateRenderThumbnail;
  createObjectUrl: (blob: Blob) => string;
  revokeObjectUrl: (url: string) => void;
}

function renderError(result: RenderResult): Error {
  const message = result.diagnostics
    .filter((diagnostic) => diagnostic.severity === 'error')
    .map((diagnostic) => diagnostic.message)
    .join('\n');
  return new Error(message || 'OpenSCAD did not produce a project thumbnail');
}

function artifactMatchesInput(
  artifact: RenderArtifact | null,
  input: WebProjectThumbnailRenderInput
): artifact is RenderArtifact {
  return Boolean(
    input.isStandalone &&
    artifact?.previewSrc &&
    (artifact.entrySourceHash ?? artifact.sourceHash) === input.entrySourceHash &&
    artifact.useModelColors === input.useModelColors &&
    JSON.stringify(artifact.sceneStyle) === JSON.stringify(input.sceneStyle)
  );
}

async function renderProjectThumbnail(
  input: WebProjectThumbnailRenderInput,
  dependencies: RendererDependencies
): Promise<string> {
  if (artifactMatchesInput(input.artifact, input)) {
    try {
      return await dependencies.createThumbnail(input.artifact);
    } catch {
      // A retained artifact may point at a revoked Blob URL. Fall through to an isolated render.
    }
  }

  const baseOptions = {
    backend: 'manifold' as const,
    auxiliaryFiles: Object.keys(input.auxiliaryFiles).length > 0 ? input.auxiliaryFiles : undefined,
    inputPath: input.path,
  };
  let result = await dependencies.service.render(input.sourceCode, {
    ...baseOptions,
    view: '3d',
  });

  if (
    result.output.length === 0 &&
    (result.diagnostics.every((diagnostic) => diagnostic.severity !== 'error') ||
      hasOnlyTopLevelDimensionMismatchErrors(result.diagnostics))
  ) {
    result = await dependencies.service.render(input.sourceCode, {
      ...baseOptions,
      view: '2d',
    });
  }

  if (result.output.length === 0) throw renderError(result);

  const previewUrl = dependencies.createObjectUrl(
    new Blob([result.output], {
      type: result.kind === 'mesh' ? 'text/plain;charset=utf-8' : 'image/svg+xml',
    })
  );

  try {
    return await dependencies.createThumbnail({
      artifactId: `web-project-thumbnail:${input.fileKey}:${input.revisionHash}`,
      requestId: 0,
      renderTargetPath: input.path,
      workspaceRoot: null,
      sourceHash: input.revisionHash,
      entrySourceHash: input.entrySourceHash,
      previewKind: result.kind,
      previewSrc: previewUrl,
      diagnostics: result.diagnostics,
      error: '',
      dimensionMode: result.kind === 'mesh' ? '3d' : '2d',
      sceneStyle: input.sceneStyle,
      useModelColors: input.useModelColors,
      createdAt: Date.now(),
    });
  } finally {
    dependencies.revokeObjectUrl(previewUrl);
  }
}

export function createWebProjectThumbnailRenderer(
  overrides: Partial<RendererDependencies> = {}
): WebProjectThumbnailRenderer {
  const service = overrides.service ?? new WasmRenderService();
  const dependencies: RendererDependencies = {
    service,
    createThumbnail: overrides.createThumbnail ?? getOrCreateRenderThumbnail,
    createObjectUrl: overrides.createObjectUrl ?? ((blob) => URL.createObjectURL(blob)),
    revokeObjectUrl: overrides.revokeObjectUrl ?? ((url) => URL.revokeObjectURL(url)),
  };

  return {
    prepare: () => service.init(),
    render: (input) => renderProjectThumbnail(input, dependencies),
    cancel: () => service.cancel(),
  };
}
