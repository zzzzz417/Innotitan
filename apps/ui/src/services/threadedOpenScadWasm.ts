import type { InitOptions, OpenSCAD, OpenSCADInstance } from 'openscad-wasm';
import {
  resolveWebRenderThreadCapability,
  type WebRenderThreadCapability,
  type WebRenderThreadEnvironment,
} from './webRenderThreads';

export interface ThreadedOpenScadManifest {
  enabled: boolean;
  verified: boolean;
  entry: string;
  wasm: string;
  threadEnvironmentVariable: 'OPENSCAD_MAX_THREADS';
  openScadWasmRef?: string;
  openScadRef?: string;
}

const MANIFEST_PATH = '/openscad-threaded/manifest.json';
let manifestPromise: Promise<ThreadedOpenScadManifest | null> | null = null;

function isWebRuntime(): boolean {
  // Both the page and the dedicated OpenSCAD Worker expose location. Tauri
  // exposes its marker on globalThis, so this remains safe in either realm.
  return typeof location !== 'undefined' && !('__TAURI_INTERNALS__' in globalThis);
}

function getManifestUrl(): string | null {
  if (typeof location === 'undefined') return null;
  return new URL(MANIFEST_PATH, location.origin).href;
}

function parseManifest(value: unknown): ThreadedOpenScadManifest | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Partial<ThreadedOpenScadManifest>;
  if (
    typeof candidate.enabled !== 'boolean' ||
    typeof candidate.verified !== 'boolean' ||
    typeof candidate.entry !== 'string' ||
    typeof candidate.wasm !== 'string' ||
    candidate.threadEnvironmentVariable !== 'OPENSCAD_MAX_THREADS'
  ) {
    return null;
  }
  return {
    enabled: candidate.enabled,
    verified: candidate.verified,
    entry: candidate.entry,
    wasm: candidate.wasm,
    threadEnvironmentVariable: candidate.threadEnvironmentVariable,
    openScadWasmRef: candidate.openScadWasmRef,
    openScadRef: candidate.openScadRef,
  };
}

export async function loadThreadedOpenScadManifest(
  fetchImpl?: typeof fetch
): Promise<ThreadedOpenScadManifest | null> {
  if (!isWebRuntime()) return null;
  const fetcher = fetchImpl ?? (typeof fetch === 'function' ? fetch : null);
  if (!fetcher) return null;
  if (!manifestPromise) {
    const manifestUrl = getManifestUrl();
    manifestPromise = manifestUrl
      ? fetcher(manifestUrl, { cache: 'no-store' })
          .then(async (response) => (response.ok ? parseManifest(await response.json()) : null))
          .catch(() => null)
      : Promise.resolve(null);
  }
  return manifestPromise;
}

export function resetThreadedOpenScadManifestForTesting(): void {
  manifestPromise = null;
}

function hasSharedWebAssemblyMemory(): boolean {
  if (typeof WebAssembly === 'undefined') return false;
  try {
    const memory = new WebAssembly.Memory({ initial: 0, maximum: 1, shared: true });
    return typeof SharedArrayBuffer !== 'undefined' && memory.buffer instanceof SharedArrayBuffer;
  } catch {
    return false;
  }
}

export async function probeThreadedOpenScadRuntime(): Promise<WebRenderThreadCapability> {
  const manifest = await loadThreadedOpenScadManifest();
  const environment: WebRenderThreadEnvironment = {
    isWebRuntime: isWebRuntime(),
    secureContext: typeof window === 'undefined' || window.isSecureContext,
    crossOriginIsolated: typeof crossOriginIsolated !== 'undefined' ? crossOriginIsolated : false,
    hasSharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
    hasWebAssemblySharedMemory: hasSharedWebAssemblyMemory(),
    runtimeAvailable: Boolean(manifest?.enabled && manifest.verified),
    hardwareConcurrency: typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : 1,
  };
  return resolveWebRenderThreadCapability(environment);
}

type EmscriptenFactory = (options?: Record<string, unknown>) => Promise<OpenSCAD>;

interface EmscriptenModule extends OpenSCAD {
  ENV?: Record<string, string>;
}

/**
 * Load the separately built pthread artifact and adapt its raw Emscripten
 * module to the same OpenSCADInstance shape used by openscad-wasm.
 */
export async function createThreadedOpenScadInstance(
  options: InitOptions = {}
): Promise<OpenSCADInstance> {
  const manifest = await loadThreadedOpenScadManifest();
  if (!manifest?.enabled || !manifest.verified) {
    throw new Error('The verified threaded OpenSCAD WASM artifact is not available.');
  }

  const manifestUrl = getManifestUrl();
  if (!manifestUrl) throw new Error('Unable to resolve the threaded OpenSCAD WASM URL.');
  const entryUrl = new URL(manifest.entry, new URL(manifestUrl));
  const moduleNamespace = (await import(/* @vite-ignore */ entryUrl.href)) as {
    default?: EmscriptenFactory;
    OpenSCAD?: EmscriptenFactory;
  };
  const factory = moduleNamespace.default ?? moduleNamespace.OpenSCAD;
  if (!factory) throw new Error('The threaded OpenSCAD WASM module has no factory export.');

  const module = (await factory({
    ...options,
    locateFile: (fileName: string) => new URL(fileName, entryUrl).href,
  })) as EmscriptenModule;

  return {
    getInstance: () => module,
    renderToStl: async (code: string) => {
      module.FS.writeFile('/input.scad', code);
      try {
        module.callMain(['/input.scad', '-o', '/output.stl']);
      } catch (error) {
        if (!(error && typeof error === 'object' && 'status' in error)) throw error;
      }
      return module.FS.readFile('/output.stl', { encoding: 'utf8' });
    },
  };
}

export function setOpenScadThreadLimit(instance: OpenSCAD, threads: number): void {
  const module = instance as EmscriptenModule;
  if (module.ENV) {
    module.ENV.OPENSCAD_MAX_THREADS = String(Math.max(1, Math.floor(threads)));
  }
}

export function getThreadedOpenScadManifestPath(): string {
  return MANIFEST_PATH;
}
