/**
 * Native OpenSCAD render service for desktop (Tauri).
 *
 * Routes render requests through Tauri IPC to a native OpenSCAD binary
 * instead of the WASM Web Worker. The native binary has full filesystem
 * access, system fonts, and runs faster.
 */

import { invoke } from '@tauri-apps/api/core';
import { strFromU8 } from 'fflate';
import {
  type IRenderService,
  type RenderOptions,
  type RenderResult,
  type ExportFormat,
  type SyntaxCheckResult,
  type Diagnostic,
  RenderCache,
  generateRenderCacheKey,
  hasOnlyTopLevelDimensionMismatchErrors,
  parseOpenScadStderr,
  readStepSubtreeOutput,
} from './renderService';
import type { StepExportReport } from './stepHybrid';
import { createExportValidationError } from './exportErrors';
import { convertOffTo3mf } from './offTo3mf';
import { convertOffToStep, deriveStepModelName } from './offToStep';

// ============================================================================
// Tauri IPC types (must match Rust structs)
// ============================================================================

interface RenderNativeResult {
  output: number[]; // Vec<u8> serialized as JSON array
  stderr: string;
  exit_code: number;
  duration_ms: number;
}

function diagnosticsFromNativeResult(result: RenderNativeResult): Diagnostic[] {
  const diagnostics = parseOpenScadStderr(result.stderr);
  if (
    result.exit_code !== 0 &&
    !diagnostics.some((diagnostic) => diagnostic.severity === 'error')
  ) {
    diagnostics.push({
      severity: 'error',
      line: undefined,
      col: undefined,
      message: `OpenSCAD exited with code ${result.exit_code}.`,
    });
  }
  return diagnostics;
}

function throwIfNativeRenderFailed(result: RenderNativeResult): void {
  if (result.exit_code === 0) return;
  const diagnostics = diagnosticsFromNativeResult(result);
  const error =
    diagnostics.find((diagnostic) => diagnostic.severity === 'error')?.message ??
    `OpenSCAD exited with code ${result.exit_code}.`;
  throw new Error(error);
}

// ============================================================================
// NativeRenderService
// ============================================================================

export class NativeRenderService implements IRenderService {
  private cache = new RenderCache();
  private initPromise: Promise<void> | null = null;
  private disposed = false;
  private version: string | null = null;
  private cancellationVersion = 0;
  private pendingRenders = new Map<string, Promise<{ result: RenderResult; failed: boolean }>>();

  /**
   * Initialize: discover the OpenSCAD binary and verify it works.
   */
  async init(): Promise<void> {
    if (this.disposed) {
      throw new Error('NativeRenderService has been disposed');
    }

    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        const version = await invoke<string>('render_init');
        this.version = version;
        console.info(`[NativeRenderService] OpenSCAD initialized: ${version}`);
      } catch (e) {
        this.initPromise = null;
        throw new Error(`Failed to initialize native OpenSCAD: ${e}`);
      }
    })();

    return this.initPromise;
  }

  /**
   * Get the cached OpenSCAD version string (available after init).
   */
  getVersion(): string | null {
    return this.version;
  }

  /**
   * Check if a render result is already cached.
   */
  async getCached(
    code: string,
    options: RenderOptions = {},
    preparedCacheKey?: string
  ): Promise<RenderResult | null> {
    const cacheKey = preparedCacheKey ?? (await generateRenderCacheKey(code, options));
    const cached = this.cache.get(cacheKey);
    if (cached) {
      return {
        output: cached.output,
        kind: cached.kind,
        diagnostics: cached.diagnostics,
      };
    }
    return null;
  }

  /**
   * Render OpenSCAD code using the native binary.
   */
  async render(
    code: string,
    options: RenderOptions = {},
    preparedCacheKey?: string
  ): Promise<RenderResult> {
    const { result, failed } = await this.renderGeometry(code, options, preparedCacheKey);
    if (failed && !hasOnlyTopLevelDimensionMismatchErrors(result.diagnostics))
      throw new Error(result.diagnostics.find((entry) => entry.severity === 'error')!.message);
    return result;
  }

  private async renderGeometry(
    code: string,
    options: RenderOptions = {},
    preparedCacheKey?: string
  ): Promise<{ result: RenderResult; failed: boolean }> {
    if (this.disposed) throw new Error('NativeRenderService has been disposed');
    const version = this.cancellationVersion;
    const {
      view = '3d',
      backend = 'manifold',
      auxiliaryFiles,
      inputPath,
      workingDir,
      libraryPaths,
    } = options;
    const cacheKey = preparedCacheKey ?? (await generateRenderCacheKey(code, options));
    if (version !== this.cancellationVersion) throw new Error('Render cancelled');
    const cached = this.cache.get(cacheKey);
    if (cached)
      return {
        result: { output: cached.output, kind: cached.kind, diagnostics: cached.diagnostics },
        failed: false,
      };
    const pending = this.pendingRenders.get(cacheKey);
    if (pending) return pending;

    const renderPromise = (async () => {
      await this.init();
      if (version !== this.cancellationVersion) throw new Error('Render cancelled');
      const kind: 'mesh' | 'svg' = view === '3d' ? 'mesh' : 'svg';
      const args = ['/input.scad', '-o', view === '3d' ? '/output.off' : '/output.svg'];
      if (backend === 'manifold') args.push('--backend=manifold');
      else if (backend === 'cgal') args.push('--backend=cgal');
      const allFiles =
        options.libraryFiles || auxiliaryFiles
          ? { ...options.libraryFiles, ...auxiliaryFiles }
          : undefined;
      const nativeResult = await this.invokeRender(
        code,
        args,
        allFiles,
        inputPath,
        workingDir,
        libraryPaths
      );
      if (version !== this.cancellationVersion) throw new Error('Render cancelled');
      const result: RenderResult = {
        output: new Uint8Array(nativeResult.output),
        kind,
        diagnostics: diagnosticsFromNativeResult(nativeResult),
      };
      const failed = nativeResult.exit_code !== 0;
      // A dimension mismatch is a valid input evaluated in the wrong view. Keep
      // its diagnostics so the shared hook can reuse the opposite-view fallback.
      if (!failed || hasOnlyTopLevelDimensionMismatchErrors(result.diagnostics)) {
        this.cache.set(cacheKey, { ...result, timestamp: Date.now() });
      }
      return { result, failed };
    })();
    this.pendingRenders.set(cacheKey, renderPromise);
    try {
      return await renderPromise;
    } finally {
      if (this.pendingRenders.get(cacheKey) === renderPromise) this.pendingRenders.delete(cacheKey);
    }
  }

  /**
   * Export a model in a specific format.
   * For 3MF, uses the OFF-based pipeline to preserve per-face color() data.
   */
  async exportModel(
    code: string,
    format: ExportFormat,
    options: {
      backend?: 'manifold' | 'cgal' | 'auto';
      stepMode?: 'exact' | 'faceted';
      onStepReport?: (report: StepExportReport) => void;
      auxiliaryFiles?: Record<string, string>;
      inputPath?: string;
      workingDir?: string;
      libraryFiles?: Record<string, string>;
      libraryPaths?: string[];
    } = {}
  ): Promise<Uint8Array> {
    const { backend = 'manifold' } = options;

    await this.init();

    const allFiles =
      options.libraryFiles || options.auxiliaryFiles
        ? { ...(options.libraryFiles || {}), ...(options.auxiliaryFiles || {}) }
        : undefined;

    if (format === 'step' && options.stepMode !== 'faceted') {
      const result = await this.invokeRender(
        code,
        ['/input.scad', '-o', '/output.csg'],
        allFiles,
        options.inputPath,
        options.workingDir,
        options.libraryPaths
      );
      throwIfNativeRenderFailed(result);
      const errors = parseOpenScadStderr(result.stderr).filter((d) => d.severity === 'error');
      if (errors.length) throw createExportValidationError(errors.map((d) => d.message));
      if (!result.output.length)
        throw createExportValidationError(['OpenSCAD produced no CSG geometry.']);
      const { exportExactStep } = await import('./exactStepExport');
      return exportExactStep(
        strFromU8(new Uint8Array(result.output)),
        deriveStepModelName(options.inputPath),
        {
          renderSubtree: async (source, dimension) => {
            const subtree = await this.invokeRender(
              source,
              [
                '/input.scad',
                '-o',
                dimension === '3d' ? '/output.off' : '/output.svg',
                '--backend=manifold',
              ],
              allFiles,
              options.inputPath,
              options.workingDir,
              options.libraryPaths
            );
            return readStepSubtreeOutput(new Uint8Array(subtree.output), subtree.stderr);
          },
          onReport: options.onStepReport,
        }
      );
    }

    // 3MF/STEP: render as OFF (preserves per-face colors; STEP has no native
    // OpenSCAD writer) then convert in TypeScript
    if (format === '3mf' || format === 'step') {
      const outputPath = '/output.off';
      const args = ['/input.scad', '-o', outputPath];
      if (backend === 'manifold') args.push('--backend=manifold');
      else if (backend === 'cgal') args.push('--backend=cgal');

      const result = await this.invokeRender(
        code,
        args,
        allFiles,
        options.inputPath,
        options.workingDir,
        options.libraryPaths
      );
      throwIfNativeRenderFailed(result);
      const output = new Uint8Array(result.output);

      if (output.length === 0) {
        const diagnostics = parseOpenScadStderr(result.stderr);
        const errors = diagnostics.filter((d: Diagnostic) => d.severity === 'error');
        if (errors.length > 0) {
          throw createExportValidationError(errors.map((e: Diagnostic) => e.message));
        }
        throw new Error('Export produced no output');
      }

      if (format === 'step') {
        return convertOffToStep(strFromU8(output), {
          modelName: deriveStepModelName(options.inputPath),
        });
      }
      return convertOffTo3mf(strFromU8(output));
    }

    // Other formats: direct export
    const outputPath = `/output.${format}`;
    const args = ['/input.scad', '-o', outputPath];

    if (backend === 'manifold') args.push('--backend=manifold');
    else if (backend === 'cgal') args.push('--backend=cgal');

    if (format === 'stl') {
      args.push('--export-format=binstl');
    }

    const result = await this.invokeRender(
      code,
      args,
      allFiles,
      options.inputPath,
      options.workingDir,
      options.libraryPaths
    );
    throwIfNativeRenderFailed(result);
    const output = new Uint8Array(result.output);

    if (output.length === 0) {
      const diagnostics = parseOpenScadStderr(result.stderr);
      const errors = diagnostics.filter((d: Diagnostic) => d.severity === 'error');
      if (errors.length > 0) {
        throw createExportValidationError(errors.map((e: Diagnostic) => e.message));
      }
      throw new Error('Export produced no output');
    }

    return output;
  }

  /**
   * Check syntax by rendering (same as WASM approach).
   */
  async checkSyntax(code: string, options: RenderOptions = {}): Promise<SyntaxCheckResult> {
    const version = this.cancellationVersion;
    const preferredView = options.view ?? '3d';
    const runSyntaxCheck = async (view: '2d' | '3d') => {
      if (version !== this.cancellationVersion) throw new Error('Render cancelled');
      const { result } = await this.renderGeometry(code, { ...options, view, backend: 'manifold' });
      return result.diagnostics;
    };

    const diagnostics = await runSyntaxCheck(preferredView);
    if (!hasOnlyTopLevelDimensionMismatchErrors(diagnostics)) {
      return { diagnostics };
    }

    const fallbackView = preferredView === '3d' ? '2d' : '3d';
    return { diagnostics: await runSyntaxCheck(fallbackView) };
  }

  /**
   * Cancel running render.
   */
  cancel(): void {
    this.cancellationVersion += 1;
    this.pendingRenders.clear();
    invoke('render_cancel').catch(() => {
      // Best-effort cancellation
    });
  }

  clearCache(): void {
    this.cache.clear();
  }

  dispose(): void {
    this.disposed = true;
    this.cancel();
  }

  // --------------------------------------------------------------------------
  // Private
  // --------------------------------------------------------------------------

  private async invokeRender(
    code: string,
    args: string[],
    auxiliaryFiles?: Record<string, string>,
    inputPath?: string,
    workingDir?: string,
    libraryPaths?: string[]
  ): Promise<RenderNativeResult> {
    if (this.disposed) {
      throw new Error('NativeRenderService has been disposed');
    }

    const result = await invoke<RenderNativeResult>('render_native', {
      code,
      args,
      auxiliaryFiles:
        auxiliaryFiles && Object.keys(auxiliaryFiles).length > 0 ? auxiliaryFiles : null,
      inputPath: inputPath ?? null,
      workingDir: workingDir ?? null,
      libraryPaths: libraryPaths && libraryPaths.length > 0 ? libraryPaths : null,
    });

    return result;
  }
}
