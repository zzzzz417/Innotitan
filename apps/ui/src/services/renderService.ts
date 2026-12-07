import type {
  WorkerRequest,
  WorkerResponse,
  WorkerRenderResult,
  WorkerErrorResult,
} from './openscad-worker';
import { strFromU8 } from 'fflate';
import { createExportValidationError, isImplicitOpenScadError } from './exportErrors';
import { notifyError } from '../utils/notifications';
import { convertOffTo3mf } from './offTo3mf';
import { convertOffToStep, deriveStepModelName } from './offToStep';
import type { StepExportReport } from './stepHybrid';

/**
 * How long one caller waits for the worker to become ready. Startup downloads the worker
 * bundle, the selected runtime's WASM and the bundled fonts — tens of MB — so on a
 * slow link it can legitimately take longer; a timeout fails the caller but keeps the startup
 * running, so the next call resumes waiting instead of downloading everything again.
 */
const RENDER_WORKER_INIT_TIMEOUT_MS = 60_000;

// ============================================================================
// Public types
// ============================================================================

export interface Diagnostic {
  severity: 'error' | 'warning' | 'info';
  line?: number;
  col?: number;
  message: string;
}

export type ExportFormat = 'stl' | 'obj' | 'amf' | '3mf' | 'step' | 'png' | 'svg' | 'dxf';

export interface ExportOptions extends Pick<
  RenderOptions,
  'auxiliaryFiles' | 'inputPath' | 'workingDir' | 'libraryFiles' | 'libraryPaths'
> {
  backend?: 'manifold' | 'cgal' | 'auto';
  stepMode?: 'exact' | 'faceted';
  /** Exact STEP only: receives which subtrees were embedded as mesh regions. */
  onStepReport?: (report: StepExportReport) => void;
}

export interface RenderOptions {
  view?: '2d' | '3d';
  backend?: 'manifold' | 'cgal' | 'auto';
  /** Project and working-directory files to materialize for include/use resolution. */
  auxiliaryFiles?: Record<string, string>;
  /** Project-relative path of the render target (e.g. "examples/keebcu/foo.scad").
   *  Passed to the worker so the input file is written at the correct nested path. */
  inputPath?: string;
  /** Absolute path to the project root directory (desktop only).
   *  Passed to the native binary as a search path for import() resolution. */
  workingDir?: string;
  /** Library file contents for WASM virtual FS. Native renderer ignores this
   *  when libraryPaths is provided (uses -L flags instead). */
  libraryFiles?: Record<string, string>;
  /** Absolute paths to library directories for native OpenSCAD -L flag resolution.
   *  WASM renderer ignores this. */
  libraryPaths?: string[];
  /** Maximum TBB parallelism for the verified Web pthread runtime. */
  renderThreads?: number;
}

export interface RenderResult {
  output: Uint8Array;
  kind: 'mesh' | 'svg';
  diagnostics: Diagnostic[];
  timings?: {
    compileMs?: number;
  };
}

export interface SyntaxCheckResult {
  diagnostics: Diagnostic[];
}

export interface RenderCacheIdentity {
  renderInputFingerprint: string;
  cacheKey: string;
}

function sortRecordEntries(record?: Record<string, string>): Array<[string, string]> {
  return Object.entries(record ?? {}).sort(([left], [right]) => left.localeCompare(right));
}

function sortStrings(values?: string[]): string[] {
  return [...(values ?? [])].sort((left, right) => left.localeCompare(right));
}

export async function generateRenderCacheKey(
  code: string,
  options: RenderOptions = {}
): Promise<string> {
  const renderInputFingerprint = await generateRenderInputFingerprint(code, options);
  return generateRenderCacheKeyFromInputFingerprint(renderInputFingerprint, options);
}

export async function generateRenderCacheKeyFromInputFingerprint(
  renderInputFingerprint: string,
  options: RenderOptions = {}
): Promise<string> {
  const { view = '3d', backend = 'manifold' } = options;
  const fingerprintPayload = JSON.stringify({
    renderInputFingerprint,
    view,
    backend,
  });

  return hashFingerprintPayload(fingerprintPayload);
}

export async function generateRenderCacheIdentity(
  code: string,
  options: RenderOptions = {}
): Promise<RenderCacheIdentity> {
  const renderInputFingerprint = await generateRenderInputFingerprint(code, options);
  return {
    renderInputFingerprint,
    cacheKey: await generateRenderCacheKeyFromInputFingerprint(renderInputFingerprint, options),
  };
}

/**
 * Stable identity for the complete source tree that produced a preview artifact.
 * View/backend are intentionally excluded: they affect cache entries, but not whether
 * geometry evidence belongs to the current project revision.
 */
export async function generateRenderInputFingerprint(
  code: string,
  options: RenderOptions = {}
): Promise<string> {
  const { auxiliaryFiles, inputPath, workingDir, libraryFiles, libraryPaths } = options;
  const fingerprintPayload = JSON.stringify({
    code,
    inputPath: inputPath ?? null,
    workingDir: workingDir ?? null,
    auxiliaryFiles: sortRecordEntries(auxiliaryFiles),
    libraryFiles: sortRecordEntries(libraryFiles),
    libraryPaths: sortStrings(libraryPaths),
  });

  return hashFingerprintPayload(fingerprintPayload);
}

async function hashFingerprintPayload(fingerprintPayload: string): Promise<string> {
  const data = encodeUtf8(fingerprintPayload);
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    const hashArray = new Uint8Array(hashBuffer);
    return Array.from(hashArray)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  let hash = 0;
  for (let i = 0; i < data.length; i++) {
    hash = ((hash << 5) - hash + data[i]) | 0;
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function encodeUtf8(value: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(value);
  const encoded = encodeURIComponent(value);
  const bytes: number[] = [];
  for (let index = 0; index < encoded.length; index += 1) {
    if (encoded[index] === '%') {
      bytes.push(Number.parseInt(encoded.slice(index + 1, index + 3), 16));
      index += 2;
    } else {
      bytes.push(encoded.charCodeAt(index));
    }
  }
  return new Uint8Array(bytes);
}

// ============================================================================
// Diagnostic parser (port of Rust parser)
// ============================================================================

const ERROR_REGEX = /^(ERROR|WARNING|ECHO):\s*(.*)/i;
const LINE_NUMBER_REGEX = /line\s+(\d+)/i;

export function parseOpenScadStderr(stderr: string): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  for (const rawLine of stderr.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;

    const match = ERROR_REGEX.exec(line);
    const severityStr = match?.[1].toLowerCase();
    let severity: Diagnostic['severity'];
    if (severityStr) {
      switch (severityStr) {
        case 'error':
          severity = 'error';
          break;
        case 'warning':
          severity = 'warning';
          break;
        case 'echo':
          severity = 'info';
          break;
        default:
          continue;
      }
    } else if (isImplicitOpenScadError(line)) {
      severity = 'error';
    } else {
      continue;
    }

    const message = match?.[2] || line;
    const lineMatch = LINE_NUMBER_REGEX.exec(message);
    const lineNumber = lineMatch ? parseInt(lineMatch[1], 10) : undefined;

    diagnostics.push({
      severity,
      line: lineNumber,
      col: undefined,
      message: line,
    });
  }

  return diagnostics;
}

export function isTopLevelDimensionMismatchDiagnostic(message: string): boolean {
  const normalized = message.trim().toLowerCase();
  return (
    normalized.includes('current top level object is not a 2d object.') ||
    normalized.includes('current top level object is not a 3d object.') ||
    (normalized.includes('2d') && normalized.includes('3d mode')) ||
    (normalized.includes('3d') && normalized.includes('2d mode'))
  );
}

export function hasOnlyTopLevelDimensionMismatchErrors(diagnostics: Diagnostic[]): boolean {
  const errors = diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
  return (
    errors.length > 0 &&
    errors.every((diagnostic) => isTopLevelDimensionMismatchDiagnostic(diagnostic.message))
  );
}

/** Output of one hybrid-STEP subtree render: '' when the subtree is empty or has the other dimension. */
export function readStepSubtreeOutput(output: Uint8Array, stderr: string): string {
  if (output.length) return strFromU8(output);
  const errors = parseOpenScadStderr(stderr).filter(
    (d) => d.severity === 'error' && !isImplicitOpenScadError(d.message)
  );
  if (errors.length) throw createExportValidationError(errors.map((d) => d.message));
  return '';
}

// ============================================================================
// Cache
// ============================================================================

interface CacheEntry {
  output: Uint8Array;
  kind: 'mesh' | 'svg';
  diagnostics: Diagnostic[];
  timings?: {
    compileMs?: number;
  };
  timestamp: number;
}

const MAX_CACHE_ENTRIES = 50;
const MAX_CACHE_BYTES = 64 * 1024 * 1024;

/** Max cached syntax-check results. Content-hash keys self-invalidate, so no TTL. */
const MAX_SYNTAX_CACHE_ENTRIES = 16;

export class RenderCache {
  private entries = new Map<string, CacheEntry>();
  private bytes = 0;

  constructor(
    private maxBytes = MAX_CACHE_BYTES,
    private maxEntries = MAX_CACHE_ENTRIES
  ) {}

  get(key: string): CacheEntry | undefined {
    const entry = this.entries.get(key);
    if (entry) {
      this.entries.delete(key);
      this.entries.set(key, entry);
    }
    return entry;
  }

  set(key: string, entry: CacheEntry): void {
    const previous = this.entries.get(key);
    if (previous) {
      this.bytes -= previous.output.byteLength;
      this.entries.delete(key);
    }
    // A single large result must not evict every useful small preview.
    if (entry.output.byteLength > this.maxBytes || this.maxEntries <= 0) return;
    while (
      this.entries.size >= this.maxEntries ||
      this.bytes + entry.output.byteLength > this.maxBytes
    ) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.bytes -= this.entries.get(oldestKey)!.output.byteLength;
      this.entries.delete(oldestKey);
    }
    this.entries.set(key, entry);
    this.bytes += entry.output.byteLength;
  }

  clear(): void {
    this.entries.clear();
    this.bytes = 0;
  }
}

// ============================================================================
// IRenderService interface
// ============================================================================

export interface IRenderService {
  init(): Promise<void>;
  render(code: string, options?: RenderOptions, cacheKey?: string): Promise<RenderResult>;
  getCached(code: string, options?: RenderOptions, cacheKey?: string): Promise<RenderResult | null>;
  exportModel(code: string, format: ExportFormat, options?: ExportOptions): Promise<Uint8Array>;
  checkSyntax(code: string, options?: RenderOptions): Promise<SyntaxCheckResult>;
  cancel(): void;
  clearCache(): void;
  dispose(): void;
}

// ============================================================================
// WasmRenderService (Web Worker–based, used on web)
// ============================================================================

type PendingRequest = {
  resolve: (result: WorkerRenderResult) => void;
  reject: (error: Error) => void;
};

export class WasmRenderService implements IRenderService {
  private worker: Worker | null = null;
  private pending = new Map<string, PendingRequest>();
  private cache = new RenderCache();
  private syntaxCache = new Map<string, SyntaxCheckResult>();
  private pendingSyntaxChecks = new Map<string, Promise<SyntaxCheckResult>>();
  private pendingRenders = new Map<string, Promise<RenderResult>>();
  private idCounter = 0;
  /** The worker's startup, without a caller timeout; settles when it is ready or fails. */
  private initPromise: Promise<void> | null = null;
  private workerReady = false;
  /** Callers currently waiting on startup, so cancel() can release them immediately. */
  private initWaiters = new Set<(error: Error) => void>();
  private cancellationVersion = 0;
  private disposed = false;
  private threadedRuntimeAvailable = false;
  /** Survives worker restarts so a runtime that hung once is not retried this session. */
  private threadedRuntimeDisabled = false;

  getThreadedRuntimeAvailable(): boolean {
    return this.threadedRuntimeAvailable;
  }

  private createWorker(): Worker {
    return new Worker(new URL('./openscad-worker.ts', import.meta.url), {
      type: 'module',
    });
  }

  private setupWorker(worker: Worker): void {
    worker.addEventListener('message', (event: MessageEvent<WorkerResponse>) => {
      if (this.worker !== worker) return;
      const response = event.data;

      if (response.type === 'ready') {
        this.threadedRuntimeAvailable = response.threadedRuntimeAvailable === true;
        if (response.threadedRuntimeFailed) this.threadedRuntimeDisabled = true;
        // Handled by init()
        return;
      }

      if (response.type === 'result' || response.type === 'error') {
        const pending = this.pending.get(response.id);
        if (!pending) return;

        this.pending.delete(response.id);

        if (response.type === 'error') {
          pending.reject(new Error(response.error));
        } else {
          pending.resolve(response);
        }
      }
    });

    worker.addEventListener('error', (event) => {
      if (this.worker !== worker) return;
      notifyError({
        operation: 'render-worker',
        error: event.error ?? event.message,
        fallbackMessage: 'The OpenSCAD render worker crashed',
        toastId: 'render-runtime-error',
        logLabel: '[RenderService] Worker error',
      });
      // Reject all pending requests
      for (const [id, pending] of this.pending) {
        pending.reject(new Error(`Worker error: ${event.message}`));
        this.pending.delete(id);
      }
    });
  }

  /**
   * Initialize the WASM instance in the worker.
   * Call this early (e.g., on app startup) to warm up the instance.
   */
  async init(): Promise<void> {
    if (this.disposed) {
      throw new Error('RenderService has been disposed');
    }

    const startup = this.startWorker();
    if (this.workerReady) return startup;

    return new Promise<void>((resolve, reject) => {
      const release = (error?: Error) => {
        clearTimeout(timer);
        this.initWaiters.delete(fail);
        if (error) reject(error);
        else resolve();
      };
      const fail = (error: Error) => release(error);
      const timer = setTimeout(() => {
        release(new Error('OpenSCAD render worker initialization timed out. Please retry.'));
      }, RENDER_WORKER_INIT_TIMEOUT_MS);
      this.initWaiters.add(fail);
      startup.then(
        () => release(),
        (error: unknown) =>
          release(error instanceof Error ? error : new Error('Render worker failed to start'))
      );
    });
  }

  /** Start the worker once; the returned promise has no timeout. */
  private startWorker(): Promise<void> {
    if (this.initPromise) return this.initPromise;

    this.initPromise = new Promise<void>((resolve, reject) => {
      let worker: Worker;
      try {
        worker = this.createWorker();
        this.worker = worker;
        this.setupWorker(worker);
      } catch (error) {
        this.worker = null;
        this.initPromise = null;
        reject(error instanceof Error ? error : new Error('Unable to create the render worker'));
        return;
      }

      let settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        if (this.worker !== worker) return;
        if (error) {
          worker.terminate();
          this.worker = null;
          this.initPromise = null;
          reject(error);
        } else {
          this.workerReady = true;
          resolve();
        }
      };

      const onMessage = (event: MessageEvent<WorkerResponse>) => {
        if (event.data.type === 'ready') {
          finish();
        } else if (
          event.data.type === 'error' &&
          (event.data as WorkerErrorResult).id === '__init__'
        ) {
          finish(new Error((event.data as WorkerErrorResult).error));
        }
      };

      const onError = (event: ErrorEvent) => {
        finish(new Error(event.message || 'OpenSCAD render worker failed to initialize.'));
      };

      worker.addEventListener('message', onMessage);
      worker.addEventListener('error', onError);

      const initRequest: WorkerRequest = {
        type: 'init',
        allowThreadedRuntime: !this.threadedRuntimeDisabled,
      };
      try {
        worker.postMessage(initRequest);
      } catch (error) {
        finish(error instanceof Error ? error : new Error('Unable to start the render worker'));
      }
    });
    // Callers observe failures through init(); this keeps an unobserved startup quiet.
    this.initPromise.catch(() => {});

    return this.initPromise;
  }

  private nextId(): string {
    return `req_${++this.idCounter}_${Date.now()}`;
  }

  private async sendRequest(
    code: string,
    args: string[],
    auxiliaryFiles?: Record<string, string>,
    inputPath?: string,
    threads?: number
  ): Promise<WorkerRenderResult> {
    if (this.disposed) {
      throw new Error('RenderService has been disposed');
    }

    const version = this.cancellationVersion;
    await this.init();
    if (version !== this.cancellationVersion) throw new Error('Render cancelled');

    if (!this.worker || this.disposed) {
      throw new Error('RenderService has been disposed');
    }

    const id = this.nextId();

    return new Promise<WorkerRenderResult>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });

      const request: WorkerRequest = {
        type: 'render',
        id,
        code,
        args,
        auxiliaryFiles,
        inputPath,
        threads,
      };

      try {
        this.worker!.postMessage(request);
      } catch (error) {
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error('Unable to send render request'));
      }
    });
  }

  private buildArgs(outputPath: string, options: RenderOptions = {}): string[] {
    const { backend = 'manifold' } = options;

    const args = ['/input.scad', '-o', outputPath];

    switch (backend) {
      case 'manifold':
        args.push('--backend=manifold');
        break;
      case 'cgal':
        args.push('--backend=cgal');
        break;
      case 'auto':
        // Let OpenSCAD choose
        break;
    }

    return args;
  }

  /**
   * Render OpenSCAD code and return the output bytes + diagnostics.
   * 3D mode returns OFF (kind: 'mesh'), 2D mode returns SVG (kind: 'svg').
   */
  /**
   * Check if a render result is already cached for the given parameters.
   * Returns the cached result if found, or null if not cached.
   */
  async getCached(
    code: string,
    options: RenderOptions = {},
    preparedCacheKey?: string
  ): Promise<RenderResult | null> {
    const { auxiliaryFiles, libraryFiles } = options;
    const allFiles =
      libraryFiles || auxiliaryFiles
        ? { ...(libraryFiles || {}), ...(auxiliaryFiles || {}) }
        : undefined;
    const cacheKey =
      preparedCacheKey ??
      (await generateRenderCacheKey(code, {
        ...options,
        auxiliaryFiles: allFiles,
        libraryFiles,
      }));
    const cached = this.cache.get(cacheKey);
    if (cached) {
      return {
        output: cached.output,
        kind: cached.kind,
        diagnostics: cached.diagnostics,
        timings: cached.timings,
      };
    }
    return null;
  }

  async render(
    code: string,
    options: RenderOptions = {},
    preparedCacheKey?: string
  ): Promise<RenderResult> {
    if (this.disposed) throw new Error('RenderService has been disposed');
    const version = this.cancellationVersion;
    const {
      view = '3d',
      backend = 'manifold',
      auxiliaryFiles,
      libraryFiles,
      inputPath,
      renderThreads,
    } = options;

    // Merge library files into auxiliary files for WASM virtual FS
    const allFiles =
      libraryFiles || auxiliaryFiles
        ? { ...(libraryFiles || {}), ...(auxiliaryFiles || {}) }
        : undefined;

    // Check cache
    const cacheKey =
      preparedCacheKey ??
      (await generateRenderCacheKey(code, {
        ...options,
        auxiliaryFiles: allFiles,
        libraryFiles,
      }));
    if (version !== this.cancellationVersion) throw new Error('Render cancelled');
    const cached = this.cache.get(cacheKey);
    if (cached) {
      return {
        output: cached.output,
        kind: cached.kind,
        diagnostics: cached.diagnostics,
        timings: cached.timings,
      };
    }

    const pending = this.pendingRenders.get(cacheKey);
    if (pending) return pending;

    const renderPromise = (async (): Promise<RenderResult> => {
      const kind = view === '3d' ? 'mesh' : 'svg';
      const args = this.buildArgs(view === '3d' ? '/output.off' : '/output.svg', { view, backend });
      const result = await this.sendRequest(code, args, allFiles, inputPath, renderThreads);
      if (version !== this.cancellationVersion) throw new Error('Render cancelled');
      const rendered: RenderResult = {
        output: result.output,
        kind,
        diagnostics: parseOpenScadStderr(result.stderr),
        timings: result.timings,
      };
      this.cache.set(cacheKey, { ...rendered, timestamp: Date.now() });
      return rendered;
    })();
    this.pendingRenders.set(cacheKey, renderPromise);
    try {
      return await renderPromise;
    } finally {
      if (this.pendingRenders.get(cacheKey) === renderPromise) this.pendingRenders.delete(cacheKey);
    }
  }

  private getSyntaxCacheEntry(key: string): SyntaxCheckResult | undefined {
    const entry = this.syntaxCache.get(key);
    if (entry) {
      // Refresh recency: Map insertion order doubles as the LRU order.
      this.syntaxCache.delete(key);
      this.syntaxCache.set(key, entry);
    }
    return entry;
  }

  private setSyntaxCacheEntry(key: string, result: SyntaxCheckResult): void {
    this.syntaxCache.delete(key);
    if (this.syntaxCache.size >= MAX_SYNTAX_CACHE_ENTRIES) {
      const oldestKey = this.syntaxCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.syntaxCache.delete(oldestKey);
      }
    }
    this.syntaxCache.set(key, result);
  }

  /**
   * Check syntax by attempting to render. Returns diagnostics only.
   * Results are cached by content hash, and concurrent identical calls
   * share a single in-flight render.
   */
  async checkSyntax(code: string, options: RenderOptions = {}): Promise<SyntaxCheckResult> {
    if (this.disposed) throw new Error('RenderService has been disposed');
    const version = this.cancellationVersion;
    const preferredView = options.view ?? '3d';
    const cacheKey = await generateRenderCacheKey(code, {
      ...options,
      view: preferredView,
      backend: 'manifold',
    });
    if (version !== this.cancellationVersion) throw new Error('Render cancelled');
    const cached = this.getSyntaxCacheEntry(cacheKey);
    if (cached) return cached;
    const pending = this.pendingSyntaxChecks.get(cacheKey);
    if (pending) return pending;

    // Validation already evaluates full geometry. Keep the OFF/SVG result so the
    // next preview (or a concurrent request for it) does not build it again.
    const runSyntaxCheck = async (view: '2d' | '3d') => {
      if (version !== this.cancellationVersion) throw new Error('Render cancelled');
      return (await this.render(code, { ...options, view, backend: 'manifold' })).diagnostics;
    };

    const checkPromise = (async (): Promise<SyntaxCheckResult> => {
      const diagnostics = await runSyntaxCheck(preferredView);
      if (!hasOnlyTopLevelDimensionMismatchErrors(diagnostics)) {
        return { diagnostics };
      }

      const fallbackView = preferredView === '3d' ? '2d' : '3d';
      return { diagnostics: await runSyntaxCheck(fallbackView) };
    })();

    this.pendingSyntaxChecks.set(cacheKey, checkPromise);
    try {
      const result = await checkPromise;
      if (version !== this.cancellationVersion) throw new Error('Render cancelled');
      this.setSyntaxCacheEntry(cacheKey, result);
      return result;
    } finally {
      if (this.pendingSyntaxChecks.get(cacheKey) === checkPromise)
        this.pendingSyntaxChecks.delete(cacheKey);
    }
  }

  /**
   * Export a model in a specific format.
   * For 3MF, uses the OFF-based pipeline to preserve per-face color() data.
   */
  async exportModel(
    code: string,
    format: ExportFormat,
    options: ExportOptions = {}
  ): Promise<Uint8Array> {
    const { backend = 'manifold' } = options;
    const allFiles =
      options.libraryFiles || options.auxiliaryFiles
        ? { ...(options.libraryFiles || {}), ...(options.auxiliaryFiles || {}) }
        : undefined;

    if (format === 'step' && options.stepMode !== 'faceted') {
      const result = await this.sendRequest(
        code,
        this.buildArgs('/output.csg', { backend }),
        allFiles,
        options.inputPath
      );
      const errors = parseOpenScadStderr(result.stderr).filter((d) => d.severity === 'error');
      if (errors.length) throw createExportValidationError(errors.map((d) => d.message));
      if (!result.output.length)
        throw createExportValidationError(['OpenSCAD produced no CSG geometry.']);
      const { exportExactStep } = await import('./exactStepExport');
      return exportExactStep(strFromU8(result.output), deriveStepModelName(options.inputPath), {
        renderSubtree: async (source, dimension) => {
          const subtree = await this.sendRequest(
            source,
            this.buildArgs(dimension === '3d' ? '/output.off' : '/output.svg', { backend }),
            allFiles,
            options.inputPath
          );
          return readStepSubtreeOutput(subtree.output, subtree.stderr);
        },
        onReport: options.onStepReport,
      });
    }

    // 3MF/STEP: render as OFF (preserves per-face colors; STEP has no native
    // OpenSCAD writer) then convert in TypeScript
    if (format === '3mf' || format === 'step') {
      const convertOff = (offText: string): Uint8Array =>
        format === '3mf'
          ? convertOffTo3mf(offText)
          : convertOffToStep(offText, { modelName: deriveStepModelName(options.inputPath) });
      const outputPath = '/output.off';
      const args = this.buildArgs(outputPath, { backend });
      try {
        const result = await this.sendRequest(code, args, allFiles, options.inputPath);
        if (result.output.length === 0) {
          const diagnostics = parseOpenScadStderr(result.stderr);
          const errors = diagnostics.filter((d) => d.severity === 'error');
          if (errors.length > 0) {
            throw createExportValidationError(errors.map((e) => e.message));
          }
          throw new Error('Export produced no output');
        }
        return convertOff(strFromU8(result.output));
      } catch (error) {
        // Fallback to CGAL backend for WASM function signature mismatch errors
        if (
          backend === 'manifold' &&
          error instanceof Error &&
          /function signature mismatch|abort/i.test(error.message)
        ) {
          const fallbackArgs = this.buildArgs(outputPath, { backend: 'cgal' });
          const fallbackResult = await this.sendRequest(
            code,
            fallbackArgs,
            allFiles,
            options.inputPath
          );
          if (fallbackResult.output.length === 0) {
            const diagnostics = parseOpenScadStderr(fallbackResult.stderr);
            const errors = diagnostics.filter((d) => d.severity === 'error');
            if (errors.length > 0) {
              throw createExportValidationError(errors.map((e) => e.message));
            }
            throw new Error('Export produced no output');
          }
          return convertOff(strFromU8(fallbackResult.output));
        }
        throw error;
      }
    }

    // Other formats: direct export
    const outputPath = `/output.${format}`;
    const args = this.buildArgs(outputPath, { backend });

    // For binary STL (more compact)
    if (format === 'stl') {
      args.push('--export-format=binstl');
    }

    try {
      const result = await this.sendRequest(code, args, allFiles, options.inputPath);

      if (result.output.length === 0) {
        const diagnostics = parseOpenScadStderr(result.stderr);
        const errors = diagnostics.filter((d) => d.severity === 'error');
        if (errors.length > 0) {
          throw createExportValidationError(errors.map((e) => e.message));
        }
        throw new Error('Export produced no output');
      }

      return result.output;
    } catch (error) {
      // Fallback to CGAL backend for WASM function signature mismatch errors
      if (
        backend === 'manifold' &&
        error instanceof Error &&
        /function signature mismatch|abort/i.test(error.message)
      ) {
        const fallbackArgs = this.buildArgs(outputPath, { backend: 'cgal' });
        if (format === 'stl') {
          fallbackArgs.push('--export-format=binstl');
        }
        const fallbackResult = await this.sendRequest(
          code,
          fallbackArgs,
          allFiles,
          options.inputPath
        );

        if (fallbackResult.output.length === 0) {
          const diagnostics = parseOpenScadStderr(fallbackResult.stderr);
          const errors = diagnostics.filter((d) => d.severity === 'error');
          if (errors.length > 0) {
            throw createExportValidationError(errors.map((e) => e.message));
          }
          throw new Error('Export produced no output');
        }

        return fallbackResult.output;
      }
      throw error;
    }
  }

  /**
   * Cancel all pending renders by terminating the worker.
   * A new worker will be created on the next render call.
   */
  cancel(): void {
    this.cancelWork({ keepStartingWorker: true });
  }

  /**
   * A worker that is still starting runs no render yet, so cancelling keeps it: terminating it
   * would throw away a partly downloaded runtime and make the next start begin from zero.
   */
  private cancelWork({ keepStartingWorker }: { keepStartingWorker: boolean }): void {
    this.cancellationVersion += 1;
    for (const fail of [...this.initWaiters]) fail(new Error('Render cancelled'));
    if (this.worker && (this.workerReady || !keepStartingWorker)) {
      this.worker.terminate();
      this.worker = null;
      this.workerReady = false;
      this.initPromise = null;
    }
    // Reject all pending requests
    for (const [, pending] of this.pending) {
      pending.reject(new Error('Render cancelled'));
    }
    this.pending.clear();
    this.pendingRenders.clear();
    this.pendingSyntaxChecks.clear();
  }

  /**
   * Clear the render cache.
   */
  clearCache(): void {
    this.cache.clear();
    this.syntaxCache.clear();
  }

  /**
   * Permanently dispose the service.
   */
  dispose(): void {
    this.disposed = true;
    this.cancelWork({ keepStartingWorker: false });
  }
}

// ============================================================================
// Factory
// ============================================================================

let globalInstance: IRenderService | null = null;

function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

// Promise that resolves once the NativeRenderService module is loaded (Tauri only).
// Kicked off eagerly at module load time so it's ready before first use.
let nativeServicePromise: Promise<typeof import('./nativeRenderService')> | null = null;
if (isTauri()) {
  nativeServicePromise = import('./nativeRenderService').catch((err) => {
    console.warn('[getRenderService] Failed to load NativeRenderService:', err);
    return null;
  }) as Promise<typeof import('./nativeRenderService')>;
}

/**
 * Get the singleton render service instance.
 * Returns NativeRenderService on desktop (Tauri), WasmRenderService on web.
 */
export function getRenderService(): IRenderService {
  if (!globalInstance) {
    globalInstance = new WasmRenderService();
  }
  return globalInstance;
}

/**
 * Ensure the correct render service is loaded.
 * On Tauri, waits for NativeRenderService to load and swaps it in.
 * On web, resolves immediately.
 * Call this once at startup before the first render.
 */
export async function ensureRenderService(): Promise<IRenderService> {
  if (nativeServicePromise) {
    const mod = await nativeServicePromise;
    if (mod && (!globalInstance || globalInstance instanceof WasmRenderService)) {
      if (globalInstance) globalInstance.dispose();
      globalInstance = new mod.NativeRenderService();
    }
  }
  if (!globalInstance) {
    globalInstance = new WasmRenderService();
  }
  return globalInstance;
}

/**
 * Replace the global render service instance (for testing).
 */
export function setRenderServiceForTesting(service: IRenderService | null): void {
  globalInstance = service;
}

// Keep backward compat alias during migration
export { WasmRenderService as RenderService };
