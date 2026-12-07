/**
 * Policy for the browser's shared-memory render worker.
 *
 * This module deliberately does not probe or create a worker. A threaded
 * OpenSCAD/WASM artifact must explicitly report that it is available before
 * the setting is enabled. Keeping that signal outside this policy prevents a
 * browser with SharedArrayBuffer support from being mistaken for a runtime
 * with a threaded renderer.
 */

export const MAX_WEB_RENDER_THREADS = 32;

export interface WebRenderThreadEnvironment {
  /** True when this surface is the browser Web app (not Tauri). */
  isWebRuntime: boolean;
  /** The page is served from a secure origin. */
  secureContext: boolean;
  /** The page is cross-origin isolated (COOP + COEP). */
  crossOriginIsolated: boolean;
  /** SharedArrayBuffer is exposed in this browser context. */
  hasSharedArrayBuffer: boolean;
  /** The runtime can create a shared WebAssembly memory. */
  hasWebAssemblySharedMemory: boolean;
  /** The loaded OpenSCAD/WASM artifact has been verified as threaded. */
  runtimeAvailable: boolean;
  /** Optional navigator.hardwareConcurrency value for deterministic callers. */
  hardwareConcurrency?: number;
}

export type WebRenderThreadCapabilityReason =
  | 'not-web-runtime'
  | 'insecure-context'
  | 'not-cross-origin-isolated'
  | 'shared-array-buffer-unavailable'
  | 'wasm-shared-memory-unavailable'
  | 'threaded-runtime-unavailable'
  | 'available';

export interface WebRenderThreadCapability {
  available: boolean;
  maxThreads: number;
  reason: WebRenderThreadCapabilityReason;
}

/**
 * Return the browser's usable hardware-concurrency count.
 *
 * Browsers may redact or omit navigator.hardwareConcurrency. Invalid values
 * use one thread, and fractional values are floored because the worker pool
 * size must be an integer.
 */
export function resolveHardwareConcurrency(value?: number): number {
  if (!Number.isFinite(value) || value === undefined) return 1;
  return Math.max(1, Math.floor(value));
}

/** Return the upper bound exposed by the Web settings slider. */
export function getMaxWebRenderThreads(hardwareConcurrency?: number): number {
  return Math.min(MAX_WEB_RENDER_THREADS, resolveHardwareConcurrency(hardwareConcurrency));
}

/**
 * Clamp a persisted or UI value to the effective Web worker range.
 *
 * The upper bound follows the current browser's hardwareConcurrency, so a
 * preference saved on a larger machine remains safe when opened elsewhere.
 */
export function clampWebRenderThreads(value: number, hardwareConcurrency?: number): number {
  const maxThreads = getMaxWebRenderThreads(hardwareConcurrency);
  if (!Number.isFinite(value)) return 1;
  return Math.min(maxThreads, Math.max(1, Math.floor(value)));
}

/** Normalize a saved preference without depending on browser globals. */
export function normalizePersistedWebRenderThreads(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1;
  return Math.min(MAX_WEB_RENDER_THREADS, Math.max(1, Math.floor(value)));
}

/**
 * Resolve whether all prerequisites for a threaded Web renderer are present.
 * `runtimeAvailable` is intentionally required: browser primitives alone do
 * not prove that the shipped OpenSCAD/WASM artifact contains pthread support.
 */
export function resolveWebRenderThreadCapability(
  environment: WebRenderThreadEnvironment
): WebRenderThreadCapability {
  const maxThreads = getMaxWebRenderThreads(environment.hardwareConcurrency);
  let reason: WebRenderThreadCapabilityReason = 'available';

  if (!environment.isWebRuntime) reason = 'not-web-runtime';
  else if (!environment.secureContext) reason = 'insecure-context';
  else if (!environment.crossOriginIsolated) reason = 'not-cross-origin-isolated';
  else if (!environment.hasSharedArrayBuffer) reason = 'shared-array-buffer-unavailable';
  else if (!environment.hasWebAssemblySharedMemory) {
    reason = 'wasm-shared-memory-unavailable';
  } else if (!environment.runtimeAvailable) {
    reason = 'threaded-runtime-unavailable';
  }

  return { available: reason === 'available', maxThreads, reason };
}
