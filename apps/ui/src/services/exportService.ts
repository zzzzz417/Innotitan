import { strFromU8 } from 'fflate';
import {
  AssemblyModeExportError,
  ExportValidationError,
  MultipartExportValidationError,
  createExportValidationError,
} from './exportErrors';
import { getPlatform } from '../platform';
import type { FileExportCompanion, PlatformBridge } from '../platform/types';
import { getProjectState } from '../stores/projectStore';
import type { ProjectStoreState } from '../stores/projectTypes';
import type { LibrarySettings } from '../stores/settingsStore';
import { convertOffTo3mf } from './offTo3mf';
import { convertOffToObj } from './offToObj';
import { convertOffToStep, deriveStepModelName } from './offToStep';
import { buildProjectRenderInputs, loadConfiguredLibraryAssets } from './projectRenderInputs';
import { getRenderService, type ExportFormat, type IRenderService } from './renderService';
import type { StepExportReport } from './stepHybrid';
import { analyzeOffMesh } from '../utils/meshAnalysis';
import {
  assessPartsLayout,
  getMultipartModelContract,
  is3dManufacturingExportFormat,
} from '../utils/multipartModel';

interface ExportModelWithContextOptions {
  format: ExportFormat;
  stepMode?: 'exact' | 'faceted';
  /** Exact STEP: reports subtrees embedded as faceted mesh regions. */
  onStepReport?: (report: StepExportReport) => void;
  library: LibrarySettings;
  source?: string | null;
  state?: ProjectStoreState;
  workingDir?: string | null;
  platform?: PlatformBridge;
  renderService?: Pick<IRenderService, 'render' | 'exportModel'>;
  /** Deliberate user override after the assembly-mode warning. */
  allowAssemblyExport?: boolean;
  /** Name of the OBJ companion material file, including the `.mtl` extension. */
  objMaterialFilename?: string;
  /** Receives extra files required by a format, such as the MTL for an OBJ. */
  onAdditionalFiles?: (files: FileExportCompanion[]) => void;
}

async function renderExportMesh(
  renderService: Pick<IRenderService, 'render'>,
  code: string,
  renderOptions: Parameters<IRenderService['render']>[1],
  format: ExportFormat
) {
  const renderResult = await renderService.render(code, renderOptions);
  if (renderResult.output.length === 0 || renderResult.kind !== 'mesh') {
    const errors = renderResult.diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
    if (errors.length > 0) {
      throw createExportValidationError(errors.map((error) => error.message));
    }
    throw new ExportValidationError(
      `${format.toUpperCase()} export requires a rendered 3D mesh, but the render produced ${
        renderResult.kind === 'mesh' ? 'no output' : `${renderResult.kind} output`
      }`
    );
  }
  return renderResult;
}

export async function exportModelWithContext(
  options: ExportModelWithContextOptions
): Promise<Uint8Array> {
  const state = options.state ?? getProjectState();
  const workingDir = options.workingDir ?? state.projectRoot;
  const platform = options.platform ?? getPlatform();
  const renderService = options.renderService ?? getRenderService();
  const { libraryFiles, libraryPaths } = await loadConfiguredLibraryAssets(
    options.library,
    platform
  );
  const renderInputs = await buildProjectRenderInputs({
    state,
    code: options.source,
    workingDir,
    libraryFiles,
    libraryPaths,
    platform: workingDir ? platform : undefined,
  });

  const exportOptions = {
    backend: 'manifold',
    stepMode: options.stepMode,
    onStepReport: options.onStepReport,
    ...renderInputs.renderOptions,
  } as const;

  const multipartContract = is3dManufacturingExportFormat(options.format)
    ? getMultipartModelContract(renderInputs.code)
    : { status: 'not_declared' as const };
  if (multipartContract.status === 'invalid') {
    throw new MultipartExportValidationError(
      `Invalid multi-part export contract: ${multipartContract.reason}`
    );
  }
  if (multipartContract.status === 'assembly' && !options.allowAssemblyExport) {
    throw new AssemblyModeExportError();
  }

  let validatedOffText: string | null = null;
  if (multipartContract.status === 'parts') {
    const renderResult = await renderExportMesh(
      renderService,
      renderInputs.code,
      exportOptions,
      options.format
    );
    validatedOffText = strFromU8(renderResult.output);
    let assessment;
    try {
      assessment = assessPartsLayout(analyzeOffMesh(validatedOffText));
    } catch (error) {
      throw new MultipartExportValidationError(
        `Parts-mode geometry could not be validated: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    if (!assessment.valid) {
      throw new MultipartExportValidationError(
        'Parts-mode export validation failed.',
        assessment.issues
      );
    }
  }

  if (options.format === 'step' && options.stepMode !== 'faceted') {
    return renderService.exportModel(renderInputs.code, 'step', exportOptions);
  }

  if (options.format === 'obj') {
    const offText =
      validatedOffText ??
      strFromU8(
        (await renderExportMesh(renderService, renderInputs.code, exportOptions, options.format))
          .output
      );
    const files = convertOffToObj(offText, options.objMaterialFilename ?? 'model.mtl');
    options.onAdditionalFiles?.([{ filename: files.mtlFilename, data: files.mtl }]);
    return files.obj;
  }

  if (options.format === '3mf' || options.format === 'step') {
    // OFF-based pipeline: 3MF preserves per-face color() data; STEP has no
    // native OpenSCAD writer, so the rendered mesh is converted to a faceted
    // BREP solid in TypeScript.
    const offText =
      validatedOffText ??
      strFromU8(
        (await renderExportMesh(renderService, renderInputs.code, exportOptions, options.format))
          .output
      );
    if (options.format === 'step') {
      return convertOffToStep(offText, { modelName: deriveStepModelName(state.renderTargetPath) });
    }
    return convertOffTo3mf(offText);
  }

  return renderService.exportModel(renderInputs.code, options.format, exportOptions);
}
