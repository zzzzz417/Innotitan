/// <reference lib="webworker" />

import {
  createOpenScadInstanceWithBundledFonts,
  loadBundledOpenScadFonts,
} from './openscad-wasm-fonts';
import {
  createThreadedOpenScadInstance,
  loadThreadedOpenScadManifest,
  setOpenScadThreadLimit,
} from './threadedOpenScadWasm';
import { clampWebRenderThreads } from './webRenderThreads';

declare const self: DedicatedWorkerGlobalScope;

// ============================================================================
// Message types
// ============================================================================

export interface WorkerRenderRequest {
  type: 'render';
  id: string;
  code: string;
  args: string[];
  auxiliaryFiles?: Record<string, string>;
  /** Project-relative path of the render target (e.g. "examples/keebcu/foo.scad").
   *  When provided with auxiliaryFiles, the input file is written at this path
   *  inside /input_dir/ so that sibling includes resolve correctly. */
  inputPath?: string;
  /** Requested TBB parallelism for the verified threaded Web runtime. */
  threads?: number;
}

export interface WorkerInitRequest {
  type: 'init';
  /** False once the threaded runtime has failed to start in this session. */
  allowThreadedRuntime?: boolean;
}

export type WorkerRequest = WorkerRenderRequest | WorkerInitRequest;

export interface WorkerRenderResult {
  type: 'result';
  id: string;
  output: Uint8Array;
  stderr: string;
  exitCode: number;
  timings?: {
    compileMs?: number;
  };
}

export interface WorkerErrorResult {
  type: 'error';
  id: string;
  error: string;
}

export interface WorkerReadyResult {
  type: 'ready';
  threadedRuntimeAvailable?: boolean;
  /** The threaded runtime failed or hung while starting; the serial runtime took over. */
  threadedRuntimeFailed?: boolean;
}

export type WorkerResponse = WorkerRenderResult | WorkerErrorResult | WorkerReadyResult;

// ============================================================================
// Helpers
// ============================================================================

function getOutputPath(args: string[]): string | null {
  const idx = args.indexOf('-o');
  if (idx !== -1 && idx + 1 < args.length) {
    return args[idx + 1];
  }
  return null;
}

// ============================================================================
// Render handler
// ============================================================================

/**
 * Each render creates a fresh WASM instance because Emscripten's callMain()
 * calls exit() which sets ABORT=true, making the instance unusable for
 * subsequent calls. The browser's WebAssembly compilation cache ensures
 * that re-instantiation is fast (~50-100ms) after the first compile.
 */
function ensureParentDirs(fs: { mkdir(path: string): void }, filePath: string): void {
  const parts = filePath.split('/').filter(Boolean);
  for (let i = 1; i < parts.length; i++) {
    const dir = '/' + parts.slice(0, i).join('/');
    try {
      fs.mkdir(dir);
    } catch {
      // Directory already exists
    }
  }
}

/**
 * The threaded runtime waits for its whole pthread pool before resolving; a pool worker that
 * never loads leaves that promise pending forever instead of rejecting.
 */
const THREADED_RUNTIME_START_TIMEOUT_MS = 10_000;

let threadedRuntimeLoaded = false;
let threadedRuntimeAllowed = true;
let threadedRuntimeFailed = false;
/** Set while the init warm-up runs, so slow deployments show which startup stage is slow. */
let initLogging = false;

/** Worker time starts at worker creation, so the first stage includes the script download. */
function logInitStage(stage: string): void {
  if (!initLogging) return;
  console.info(`[OpenSCAD worker] init: ${stage} at ${Math.round(performance.now())} ms`);
}

function withStartTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error('The threaded OpenSCAD runtime did not start in time.')),
      THREADED_RUNTIME_START_TIMEOUT_MS
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function createWorkerOpenScadInstance(
  options: Parameters<typeof createOpenScadInstanceWithBundledFonts>[0]
) {
  const manifest =
    threadedRuntimeAllowed && !threadedRuntimeFailed ? await loadThreadedOpenScadManifest() : null;
  logInitStage(`threaded manifest ${manifest?.enabled && manifest.verified ? 'enabled' : 'off'}`);
  if (manifest?.enabled && manifest.verified) {
    try {
      const instance = await withStartTimeout(
        createOpenScadInstanceWithBundledFonts(options, {
          createOpenSCADImpl: createThreadedOpenScadInstance,
        })
      );
      threadedRuntimeLoaded = true;
      logInitStage('threaded runtime ready');
      return instance;
    } catch (error) {
      // Keep the existing serial runtime as a safe fallback when the optional
      // artifact is missing, cannot start in this browser, or hangs while starting.
      // Do not retry it: a hang would stall every later render by the same timeout.
      threadedRuntimeFailed = true;
      console.warn('[OpenSCAD] threaded runtime unavailable; using serial WASM', error);
      logInitStage('threaded runtime failed');
    }
  }
  threadedRuntimeLoaded = false;
  const instance = await createOpenScadInstanceWithBundledFonts(options);
  logInitStage('serial runtime ready');
  return instance;
}

async function handleRender(request: WorkerRenderRequest): Promise<void> {
  const { id, code, args, auxiliaryFiles, inputPath: renderTargetPath, threads = 1 } = request;
  const compileStartedAt = performance.now();

  try {
    const stderrLines: string[] = [];

    const instance = await createWorkerOpenScadInstance({
      noInitialRun: true,
      print: () => {},
      printErr: (text: string) => {
        stderrLines.push(text);
      },
    });

    const wasm = instance.getInstance();

    // Write auxiliary files (e.g. included/used .scad files from working directory)
    if (auxiliaryFiles) {
      for (const [relativePath, content] of Object.entries(auxiliaryFiles)) {
        const fullPath = '/input_dir/' + relativePath;
        ensureParentDirs(wasm.FS, fullPath);
        wasm.FS.writeFile(fullPath, content);
      }
    }

    // Write input file at its project-relative path so sibling includes resolve.
    // e.g. "examples/keebcu/foo.scad" → "/input_dir/examples/keebcu/foo.scad"
    const inputPath = auxiliaryFiles
      ? '/input_dir/' + (renderTargetPath || 'input.scad')
      : '/input.scad';
    ensureParentDirs(wasm.FS, inputPath);
    wasm.FS.writeFile(inputPath, code);

    // Rewrite input path in args to match where we wrote the file
    const finalArgs = args.map((a) => (a === '/input.scad' ? inputPath : a));

    // Determine output path
    const outputPath = getOutputPath(finalArgs);

    // Set the TBB limit before callMain. The patched runtime reads this from
    // Emscripten's exported ENV while entering openscad_main.
    if (threadedRuntimeLoaded) {
      setOpenScadThreadLimit(
        wasm,
        clampWebRenderThreads(
          threads,
          typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : 1
        )
      );
    }

    // Run OpenSCAD
    let exitCode: number;
    try {
      exitCode = wasm.callMain(finalArgs);
    } catch (e) {
      // callMain throws ExitStatus on exit() — extract the exit code
      if (e && typeof e === 'object' && 'status' in e) {
        exitCode = (e as { status: number }).status;
      } else {
        const response: WorkerErrorResult = {
          type: 'error',
          id,
          error: `OpenSCAD crashed: ${e}`,
        };
        self.postMessage(response);
        return;
      }
    }

    // Read output file if it exists
    let output = new Uint8Array(0);
    if (outputPath) {
      try {
        output = wasm.FS.readFile(outputPath, { encoding: 'binary' });
      } catch {
        // Output file may not have been created (compilation error)
      }
    }

    const stderr = stderrLines.join('\n');

    // No need to cleanup files — the entire WASM instance is discarded

    const response: WorkerRenderResult = {
      type: 'result',
      id,
      output,
      stderr,
      exitCode,
      timings: {
        compileMs: Math.round(performance.now() - compileStartedAt),
      },
    };
    self.postMessage(response, [output.buffer]);
  } catch (e) {
    const response: WorkerErrorResult = {
      type: 'error',
      id,
      error: `Worker error: ${e}`,
    };
    self.postMessage(response);
  }
}

// ============================================================================
// Message handler
// ============================================================================

self.addEventListener('message', async (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;

  switch (request.type) {
    case 'init': {
      threadedRuntimeAllowed = request.allowThreadedRuntime !== false;
      initLogging = true;
      logInitStage('worker script loaded');
      try {
        // Fonts are cached for every later instance; loading them first times them separately.
        await loadBundledOpenScadFonts();
        logInitStage('fonts loaded');
        // Warm up: create one instance to trigger WASM compilation + caching
        // and verify bundled font assets are available before reporting ready.
        // The instance is discarded; subsequent createOpenSCAD calls will
        // reuse the browser's compiled module cache.
        await createWorkerOpenScadInstance({
          noInitialRun: true,
          print: () => {},
          printErr: () => {},
        });
        const response: WorkerReadyResult = {
          type: 'ready',
          threadedRuntimeAvailable: threadedRuntimeLoaded,
          threadedRuntimeFailed,
        };
        logInitStage('ready');
        initLogging = false;
        self.postMessage(response);
      } catch (e) {
        logInitStage('failed');
        initLogging = false;
        const response: WorkerErrorResult = {
          type: 'error',
          id: '__init__',
          error: `Failed to initialize OpenSCAD WASM: ${e}`,
        };
        self.postMessage(response);
      }
      break;
    }
    case 'render': {
      await handleRender(request);
      break;
    }
  }
});
