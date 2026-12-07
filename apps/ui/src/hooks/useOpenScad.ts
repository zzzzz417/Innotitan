import { useState, useEffect, useCallback, useRef } from 'react';
import { useAnalytics, type RenderTrigger } from '../analytics/runtime';
import { getStoredModel, getProviderFromModel } from '../stores/apiKeyStore';
import { getSelectedAiProviderConfig } from '../stores/aiProviderConfigStore';
import {
  getRenderService,
  ensureRenderService,
  generateRenderCacheIdentity,
  generateRenderCacheKeyFromInputFingerprint,
  type IRenderService,
  type Diagnostic,
  type RenderOptions,
  type RenderResult,
} from '../services/renderService';
import {
  buildProjectRenderInputs,
  loadConfiguredLibraryAssets,
} from '../services/projectRenderInputs';
import { getPlatform } from '../platform';
import { clampWebRenderThreads } from '../services/webRenderThreads';
import { loadSettings, type LibrarySettings } from '../stores/settingsStore';
import { resolveWorkingDirDeps } from '../utils/resolveWorkingDirDeps';
import { getProjectState } from '../stores/projectStore';
import { DEFAULT_OPENSCAD_CODE } from '../stores/workspaceFactories';
import { notifyError } from '../utils/notifications';
import { hasRenderableOutput } from './renderOutput';
import {
  beginPreviewRenderSession,
  getPreviewRenderTargetKey,
  getPreviewRenderSession,
  registerPreviewRenderTiming,
  stopPreviewRenderSession,
} from '../services/renderTiming';
export type RenderKind = 'mesh' | 'svg';
export interface RenderOwner {
  tabId: string | null;
  requestId: number;
  renderTargetPath?: string | null;
}

export interface RenderSnapshot {
  previewSrc: string;
  previewKind: RenderKind;
  diagnostics: Diagnostic[];
  error: string;
  dimensionMode: '2d' | '3d';
}

const LOCAL_RENDERING_UNAVAILABLE_ERROR =
  'Local OpenSCAD preview is unavailable in this browser. Projects, cloud sync, settings, and AI conversation remain available.';

function getWebRenderThreadPreference(): number | undefined {
  if (typeof window === 'undefined' || '__TAURI_INTERNALS__' in window) return undefined;
  const hardwareConcurrency =
    typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : undefined;
  return clampWebRenderThreads(loadSettings().viewer.renderThreads, hardwareConcurrency);
}

export interface RenderRequestOptions {
  /** Viewer/artifact target receiving the result. */
  renderTargetPath?: string | null;
  /** Historical or alternate source path used inside the renderer. */
  inputPath?: string | null;
  /** Immutable project tree used for dependency resolution instead of the live editor tree. */
  projectFiles?: Record<string, string>;
}

interface UseOpenScadOptions {
  /** Render target content — provided by the caller (derived from projectStore). */
  source?: string;
  /**
   * Monotonically increasing counter that changes when any project file is
   * mutated. Used to trigger re-renders when an included dependency (not the
   * render target itself) changes.
   */
  contentVersion?: number;
  workingDir?: string | null;
  autoRenderOnIdle?: boolean;
  autoRenderDelayMs?: number;
  library?: LibrarySettings;
  createRenderOwner?: (args?: { renderTargetPath?: string | null }) => RenderOwner | null;
  suppressInitialRender?: boolean;
  onRenderCancelled?: (owner: RenderOwner | null) => void;
  onRenderSettled?: (event: {
    owner: RenderOwner | null;
    code: string;
    renderInputHash: string;
    trigger: RenderTrigger;
    snapshot: RenderSnapshot;
  }) => void;
  testOverrides?: {
    analytics?: ReturnType<typeof useAnalytics>;
    renderService?: IRenderService;
    getPlatform?: typeof getPlatform;
    resolveWorkingDirDeps?: typeof resolveWorkingDirDeps;
    notifyError?: typeof notifyError;
    isDevRuntime?: boolean;
    renderRuntimeAvailable?: boolean;
  };
}

export function useOpenScad(options: UseOpenScadOptions = {}) {
  const defaultAnalytics = useAnalytics();
  const {
    source = DEFAULT_OPENSCAD_CODE,
    contentVersion = 0,
    autoRenderOnIdle = false,
    autoRenderDelayMs = 500,
    library,
    createRenderOwner,
    suppressInitialRender = false,
    onRenderSettled,
    onRenderCancelled,
    testOverrides,
  } = options;
  const analytics = testOverrides?.analytics ?? defaultAnalytics;
  const getPlatformImpl = testOverrides?.getPlatform ?? getPlatform;
  const resolveWorkingDirDepsImpl = testOverrides?.resolveWorkingDirDeps ?? resolveWorkingDirDeps;
  const notifyErrorImpl = testOverrides?.notifyError ?? notifyError;
  const [ready, setReady] = useState(false);
  const [previewSrc, setPreviewSrc] = useState<string>('');
  const [previewKind, setPreviewKind] = useState<RenderKind>('mesh');
  const [diagnostics, setDiagnostics] = useState<Diagnostic[]>([]);
  const [isRendering, setIsRendering] = useState(false);
  const [error, setError] = useState<string>('');
  const [dimensionMode, setDimensionMode] = useState<'2d' | '3d'>('3d');
  const isDevRuntime =
    testOverrides?.isDevRuntime ??
    Boolean((import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV);
  const renderRuntimeAvailable =
    testOverrides?.renderRuntimeAvailable ??
    (typeof window === 'undefined' || window.__OPENSCAD_RENDERING_UNAVAILABLE !== true);

  // Track Blob URLs for cleanup
  // Render artifacts are retained per target so switching projects can restore the last settled
  // preview immediately. A single "previous URL" would revoke project A's artifact as soon as
  // project B rendered, leaving tabs and the artifact store pointing at an invalid blob URL.
  const previewBlobUrlsByTargetRef = useRef(new Map<string, string>());
  const previewCacheKeysByTargetRef = useRef(new Map<string, string>());
  const previewTargetGenerationRef = useRef(new Map<string, number>());
  const currentPreviewTargetRef = useRef<string | null>(null);
  const renderSequenceRef = useRef(0);
  const pendingRenderOwnersRef = useRef(new Map<number, RenderOwner | null>());
  const latestRenderTargetKeyRef = useRef<string | null>(null);
  const activeTimingRef = useRef<{ targetKey: string; revision: number } | null>(null);
  const ownedTimingsRef = useRef(new Map<string, { targetKey: string; revision: number }>());
  const stopActiveTiming = useCallback((status: 'failed' | 'cancelled') => {
    const active = activeTimingRef.current;
    if (active) stopPreviewRenderSession(active.targetKey, active.revision, status);
  }, []);
  const initialRenderRequestedRef = useRef(false);
  const onRenderCancelledRef = useRef(onRenderCancelled);
  onRenderCancelledRef.current = onRenderCancelled;
  // Keep at most one preview compilation in the worker. Requests waiting behind it
  // recheck their sequence before dispatch, so only the latest selection is compiled.
  const activeServiceRenderRef = useRef<Promise<RenderResult> | null>(null);

  const renderServiceRef = useRef<IRenderService>(
    testOverrides?.renderService ?? getRenderService()
  );
  const [auxiliaryFiles, setAuxiliaryFiles] = useState<Record<string, string>>({});
  const auxiliaryFilesRef = useRef<Record<string, string>>({});
  const auxFilesPromiseRef = useRef<Promise<void>>(Promise.resolve());

  // Separate refs for library files and working directory files
  const libraryFilesRef = useRef<Record<string, string>>({});
  const libraryPathsRef = useRef<string[]>([]);
  const workingDirFilesRef = useRef<Record<string, string>>({});

  // Serialize customPaths for stable dependency comparison
  const customPathsKey = library?.customPaths.join('\0') ?? '';

  // Helper to merge library + working dir files and update state only if changed
  const mergeAndSetAuxFiles = useCallback(() => {
    const merged: Record<string, string> = {
      ...libraryFilesRef.current,
      ...workingDirFilesRef.current,
    };

    // Only update if the file map actually changed (avoid triggering re-renders)
    const prev = auxiliaryFilesRef.current;
    const prevKeys = Object.keys(prev);
    const mergedKeys = Object.keys(merged);

    if (prevKeys.length === mergedKeys.length && mergedKeys.every((k) => prev[k] === merged[k])) {
      // No change — skip update
      return;
    }

    auxiliaryFilesRef.current = merged;
    setAuxiliaryFiles(merged);
  }, []);

  // Effect 1: Load library files (rarely changes — only when library settings change)
  useEffect(() => {
    const platform = getPlatformImpl();

    const loadLibraryFiles = async () => {
      const { libraryFiles, libraryPaths } = await loadConfiguredLibraryAssets(library, platform);
      libraryFilesRef.current = libraryFiles;
      libraryPathsRef.current = libraryPaths;
      mergeAndSetAuxFiles();
    };

    // Chain onto the aux files promise so doRender waits for this
    auxFilesPromiseRef.current = loadLibraryFiles();
  }, [customPathsKey, getPlatformImpl, library?.autoDiscoverSystem, mergeAndSetAuxFiles]); // eslint-disable-line react-hooks/exhaustive-deps

  // Effect 2: Resolve working directory dependencies at render time.
  // Instead of blindly scanning the working directory (which is slow for large dirs
  // like ~/Documents), we parse include/use statements and read only referenced files.
  // This is done in doRender via resolveWorkingDirDeps, not in an effect,
  // because the deps depend on the code being rendered (which may change on each render).
  // We keep a ref to workingDir so doRender can access it.
  const workingDirRef = useRef(options.workingDir);
  useEffect(() => {
    workingDirRef.current = options.workingDir;
  }, [options.workingDir]);

  const applyPreviewOutput = useCallback(
    (result: RenderResult, renderTargetPath: string | null, cacheKey: string) => {
      const targetKey = renderTargetPath ?? '__workspace_preview__';
      const previousBlobUrl = previewBlobUrlsByTargetRef.current.get(targetKey);
      // The viewer keys parsing/loading by URL. Recreating a URL for an unchanged
      // artifact would reparse large geometry on every cached switch or manual render.
      if (previousBlobUrl && previewCacheKeysByTargetRef.current.get(targetKey) === cacheKey) {
        currentPreviewTargetRef.current = targetKey;
        setPreviewSrc(previousBlobUrl);
        return previousBlobUrl;
      }
      const mimeType = result.kind === 'mesh' ? 'text/plain;charset=utf-8' : 'image/svg+xml';
      const blobUrl = URL.createObjectURL(new Blob([result.output], { type: mimeType }));
      if (previousBlobUrl && previousBlobUrl !== blobUrl) {
        URL.revokeObjectURL(previousBlobUrl);
      }
      previewBlobUrlsByTargetRef.current.set(targetKey, blobUrl);
      previewCacheKeysByTargetRef.current.set(targetKey, cacheKey);
      currentPreviewTargetRef.current = targetKey;
      setPreviewSrc(blobUrl);
      return blobUrl;
    },
    []
  );

  const clearPreviewBlobUrl = useCallback(() => {
    setPreviewSrc('');
  }, []);

  const releasePreviewTarget = useCallback(
    (renderTargetPath: string) => {
      const timing = ownedTimingsRef.current.get(renderTargetPath);
      if (timing) stopPreviewRenderSession(timing.targetKey, timing.revision, 'cancelled');
      ownedTimingsRef.current.delete(renderTargetPath);
      previewTargetGenerationRef.current.set(
        renderTargetPath,
        (previewTargetGenerationRef.current.get(renderTargetPath) ?? 0) + 1
      );
      if (latestRenderTargetKeyRef.current === renderTargetPath) {
        renderSequenceRef.current += 1;
        stopActiveTiming('cancelled');
        latestRenderTargetKeyRef.current = null;
        setIsRendering(false);
      }
      const blobUrl = previewBlobUrlsByTargetRef.current.get(renderTargetPath);
      if (blobUrl) {
        URL.revokeObjectURL(blobUrl);
        previewBlobUrlsByTargetRef.current.delete(renderTargetPath);
      }
      previewCacheKeysByTargetRef.current.delete(renderTargetPath);
      if (currentPreviewTargetRef.current === renderTargetPath) {
        currentPreviewTargetRef.current = null;
        setPreviewSrc('');
      }
    },
    [stopActiveTiming]
  );

  const movePreviewTarget = useCallback(
    (oldPath: string, newPath: string) => {
      if (oldPath === newPath) return;
      const timing = ownedTimingsRef.current.get(oldPath);
      if (timing) stopPreviewRenderSession(timing.targetKey, timing.revision, 'cancelled');
      ownedTimingsRef.current.delete(oldPath);
      previewTargetGenerationRef.current.set(
        oldPath,
        (previewTargetGenerationRef.current.get(oldPath) ?? 0) + 1
      );
      if (latestRenderTargetKeyRef.current === oldPath) {
        renderSequenceRef.current += 1;
        stopActiveTiming('cancelled');
        latestRenderTargetKeyRef.current = null;
        setIsRendering(false);
      }
      const blobUrl = previewBlobUrlsByTargetRef.current.get(oldPath);
      if (!blobUrl) return;

      const replacedBlobUrl = previewBlobUrlsByTargetRef.current.get(newPath);
      if (replacedBlobUrl && replacedBlobUrl !== blobUrl) {
        URL.revokeObjectURL(replacedBlobUrl);
      }
      previewBlobUrlsByTargetRef.current.delete(oldPath);
      previewBlobUrlsByTargetRef.current.set(newPath, blobUrl);
      // Input paths are part of the cache identity. A renamed target retains its
      // display until rendering, but must establish a new identity for that path.
      previewCacheKeysByTargetRef.current.delete(oldPath);
      previewCacheKeysByTargetRef.current.delete(newPath);
      if (currentPreviewTargetRef.current === oldPath) {
        currentPreviewTargetRef.current = newPath;
      }
    },
    [stopActiveTiming]
  );

  const releaseCurrentPreviewBlobUrl = useCallback(() => {
    const targetKey = currentPreviewTargetRef.current;
    if (targetKey) {
      const blobUrl = previewBlobUrlsByTargetRef.current.get(targetKey);
      if (blobUrl) {
        URL.revokeObjectURL(blobUrl);
        previewBlobUrlsByTargetRef.current.delete(targetKey);
      }
      previewCacheKeysByTargetRef.current.delete(targetKey);
    }
    currentPreviewTargetRef.current = null;
    setPreviewSrc('');
  }, []);

  // Initialize render service on mount.
  // On Tauri, this waits for NativeRenderService to load before calling init().
  // On web, ensureRenderService() resolves immediately with WasmRenderService.
  useEffect(() => {
    if (!renderRuntimeAvailable) {
      setReady(false);
      setError(LOCAL_RENDERING_UNAVAILABLE_ERROR);
      return;
    }

    const initService = testOverrides?.renderService
      ? Promise.resolve(testOverrides.renderService)
      : ensureRenderService();

    let disposed = false;
    initService
      .then((service) => {
        if (disposed) return;
        renderServiceRef.current = service;
        return service.init();
      })
      .then(() => {
        if (!disposed) setReady(true);
      })
      .catch((err) => {
        if (disposed) return;
        setError(`Failed to initialize OpenSCAD: ${err}`);
        notifyErrorImpl({
          operation: 'openscad-init',
          error: err,
          fallbackMessage: 'Failed to initialize OpenSCAD rendering',
          toastId: 'openscad-init-error',
          logLabel: '[useOpenScad] render service init error',
        });
      });
    return () => {
      disposed = true;
    };
  }, [notifyErrorImpl, renderRuntimeAvailable]); // eslint-disable-line react-hooks/exhaustive-deps

  const doRender = useCallback(
    async (
      code: string,
      dimension: '2d' | '3d' = '3d',
      trigger: RenderTrigger = 'manual',
      requestOptions: RenderRequestOptions = {}
    ) => {
      if (!renderRuntimeAvailable) {
        setError(LOCAL_RENDERING_UNAVAILABLE_ERROR);
        return null;
      }

      if (!renderServiceRef.current) {
        setError('RenderService not available');
        return null;
      }

      initialRenderRequestedRef.current = true;

      const renderStartedAt = performance.now();
      const renderSequence = (renderSequenceRef.current += 1);
      const owner =
        createRenderOwner?.({ renderTargetPath: requestOptions.renderTargetPath }) ?? null;
      const requestedTargetKey =
        owner?.renderTargetPath ??
        requestOptions.renderTargetPath ??
        getProjectState().renderTargetPath ??
        '__workspace_preview__';
      const timingTargetKey = getPreviewRenderTargetKey(requestedTargetKey, getProjectState());
      const previousTiming = activeTimingRef.current;
      if (
        previousTiming &&
        (previousTiming.targetKey === timingTargetKey ||
          getPreviewRenderSession(previousTiming.targetKey)?.status === 'rendering')
      ) {
        stopActiveTiming('cancelled');
      }
      const timingRevision = beginPreviewRenderSession(
        timingTargetKey,
        renderStartedAt,
        previewBlobUrlsByTargetRef.current.get(requestedTargetKey) ?? null
      );
      activeTimingRef.current = { targetKey: timingTargetKey, revision: timingRevision };
      ownedTimingsRef.current.set(requestedTargetKey, activeTimingRef.current);
      const registerTiming = (previewUrl: string, compileMs?: number) =>
        registerPreviewRenderTiming(previewUrl, {
          startedAt: renderStartedAt,
          compileMs,
          cacheHit,
          targetKey: timingTargetKey,
          requestRevision: timingRevision,
        });
      latestRenderTargetKeyRef.current = requestedTargetKey;
      pendingRenderOwnersRef.current.set(renderSequence, owner);
      const targetGeneration = previewTargetGenerationRef.current.get(requestedTargetKey) ?? 0;
      const isLatestRender = () =>
        renderSequence === renderSequenceRef.current &&
        (previewTargetGenerationRef.current.get(requestedTargetKey) ?? 0) === targetGeneration;
      let cacheHit = false;
      let resolvedDimension: '2d' | '3d' = dimension;
      let switchedDimension = false;
      let settledSnapshot: RenderSnapshot | null = null;
      let settledRenderInputHash: string | null = null;

      const renderLatest = async (renderOptions: RenderOptions, cacheKey: string) => {
        const activeRender = activeServiceRenderRef.current;
        if (activeRender) {
          // A failed/superseded render must not prevent the newest request from running.
          await activeRender.catch(() => undefined);
          if (!isLatestRender()) return null;
          // The running render may have produced this exact input while we waited.
          const cached = await renderServiceRef.current.getCached(code, renderOptions, cacheKey);
          if (!isLatestRender()) return null;
          if (cached) {
            cacheHit = true;
            return cached;
          }
        }
        if (!isLatestRender()) return null;
        const render = renderServiceRef.current.render(code, renderOptions, cacheKey);
        activeServiceRenderRef.current = render;
        try {
          return await render;
        } finally {
          if (activeServiceRenderRef.current === render) activeServiceRenderRef.current = null;
        }
      };

      const trackRenderCompleted = (renderDiagnostics: Diagnostic[]) => {
        const selectedModelConfig = getSelectedAiProviderConfig();
        const aiMeta =
          trigger === 'ai_edit'
            ? {
                ai_model_id: selectedModelConfig?.model ?? getStoredModel(),
                ai_provider:
                  selectedModelConfig?.protocol ?? getProviderFromModel(getStoredModel()),
              }
            : {};
        analytics.track('render completed', {
          trigger,
          duration_ms: Math.round(performance.now() - renderStartedAt),
          cache_hit: cacheHit,
          requested_dimension: dimension,
          resolved_dimension: resolvedDimension,
          switched_dimension: switchedDimension,
          warning_count: renderDiagnostics.filter((d) => d.severity === 'warning').length,
          error_count: renderDiagnostics.filter((d) => d.severity === 'error').length,
          ...aiMeta,
        });
      };

      setIsRendering(true);
      setError('');

      try {
        // Resolve the current dependency bundle before touching the cache so
        // dependency-only edits invalidate cached renders correctly.
        await auxFilesPromiseRef.current;
        if (!isLatestRender()) return null;

        // Resolve working directory dependencies by parsing include/use statements
        // instead of blindly scanning the entire working directory.
        // On web (no workingDir), project store files are the only source.
        const workingDir = workingDirRef.current;
        const renderInputs = await buildProjectRenderInputs({
          code,
          state: getProjectState(),
          renderTargetPath: requestOptions.inputPath ?? requestOptions.renderTargetPath,
          projectFiles: requestOptions.projectFiles,
          workingDir,
          libraryFiles: libraryFilesRef.current,
          libraryPaths: libraryPathsRef.current,
          platform: workingDir ? getPlatformImpl() : undefined,
          resolveWorkingDirDepsImpl,
        });
        if (!isLatestRender()) return null;
        const settledRenderTargetPath = owner?.renderTargetPath ?? renderInputs.renderTargetPath;

        // Update refs so the cache check uses consistent data on next render.
        workingDirFilesRef.current = renderInputs.workingDirDependencyFiles;
        mergeAndSetAuxFiles();

        const renderOptions = {
          ...renderInputs.renderOptions,
          view: dimension,
          backend: 'manifold',
          renderThreads: getWebRenderThreadPreference(),
        } as const;
        const renderCacheIdentity = await generateRenderCacheIdentity(code, renderOptions);
        if (!isLatestRender()) return null;
        settledRenderInputHash = renderCacheIdentity.renderInputFingerprint;

        const cached = await renderServiceRef.current.getCached(
          code,
          renderOptions,
          renderCacheIdentity.cacheKey
        );
        if (!isLatestRender()) return null;
        // Only short-circuit on cached renders that actually contain displayable output.
        // Empty 3D results for 2D code still need to flow through the dimension-fallback path.
        if (cached && hasRenderableOutput(cached.output)) {
          cacheHit = true;
          setDimensionMode(resolvedDimension);
          setDiagnostics(cached.diagnostics);
          setPreviewKind(cached.kind);

          const blobUrl = applyPreviewOutput(
            cached,
            settledRenderTargetPath,
            renderCacheIdentity.cacheKey
          );
          registerTiming(blobUrl, cached.timings?.compileMs);
          settledSnapshot = {
            previewSrc: blobUrl,
            previewKind: cached.kind,
            diagnostics: cached.diagnostics,
            error: '',
            dimensionMode: resolvedDimension,
          };

          setIsRendering(false);
          trackRenderCompleted(cached.diagnostics);
          return settledSnapshot;
        }

        const result = await renderLatest(renderOptions, renderCacheIdentity.cacheKey);
        if (!result || !isLatestRender()) return null;

        setDimensionMode(resolvedDimension);
        setDiagnostics(result.diagnostics);
        setPreviewKind(result.kind);

        // Revoke previous Blob URL to prevent memory leaks
        if (result.output.length > 0) {
          const blobUrl = applyPreviewOutput(
            result,
            settledRenderTargetPath,
            renderCacheIdentity.cacheKey
          );
          registerTiming(blobUrl, result.timings?.compileMs);
          settledSnapshot = {
            previewSrc: blobUrl,
            previewKind: result.kind,
            diagnostics: result.diagnostics,
            error: '',
            dimensionMode: resolvedDimension,
          };
          trackRenderCompleted(result.diagnostics);
        } else {
          // No output — check for dimension mismatch and auto-retry with opposite mode.
          // The WASM Manifold backend silently produces empty output (no diagnostics)
          // when rendering 2D code in 3D mode or vice versa.
          const hasErrors = result.diagnostics.some((d) => d.severity === 'error');

          // Also check for explicit dimension mismatch error messages (CLI OpenSCAD)
          const errorMessages = result.diagnostics
            .filter((d) => d.severity === 'error')
            .map((d) => d.message.toLowerCase())
            .join(' ');
          const hasExplicitMismatch =
            errorMessages.includes('not a 3d object') ||
            errorMessages.includes('not a 2d object') ||
            (errorMessages.includes('2d') && errorMessages.includes('3d mode')) ||
            (errorMessages.includes('3d') && errorMessages.includes('2d mode'));

          if (!hasErrors || hasExplicitMismatch) {
            const newDimension: '2d' | '3d' = dimension === '3d' ? '2d' : '3d';

            // Retry render with the opposite dimension
            const retryOptions = {
              ...renderOptions,
              view: newDimension,
            };
            const retryCacheKey = await generateRenderCacheKeyFromInputFingerprint(
              renderCacheIdentity.renderInputFingerprint,
              retryOptions
            );
            if (!isLatestRender()) return null;
            const retryResult = await renderLatest(retryOptions, retryCacheKey);
            if (!retryResult || !isLatestRender()) return null;

            if (retryResult.output.length > 0) {
              // Opposite dimension worked — switch to it
              resolvedDimension = newDimension;
              switchedDimension = true;
              setDimensionMode(newDimension);
              setDiagnostics(retryResult.diagnostics);
              setPreviewKind(retryResult.kind);

              const blobUrl = applyPreviewOutput(
                retryResult,
                settledRenderTargetPath,
                retryCacheKey
              );
              registerTiming(blobUrl, retryResult.timings?.compileMs);
              settledSnapshot = {
                previewSrc: blobUrl,
                previewKind: retryResult.kind,
                diagnostics: retryResult.diagnostics,
                error: '',
                dimensionMode: resolvedDimension,
              };
              trackRenderCompleted(retryResult.diagnostics);
            } else {
              // Neither dimension produced output
              setError('Render produced no output');
              clearPreviewBlobUrl();
              settledSnapshot = {
                previewSrc: '',
                previewKind: retryResult.kind,
                diagnostics: retryResult.diagnostics,
                error: 'Render produced no output',
                dimensionMode: resolvedDimension,
              };
              trackRenderCompleted(retryResult.diagnostics);
            }
          } else {
            // Has real errors (not dimension mismatch) — report them
            const errors = result.diagnostics.filter((d) => d.severity === 'error');
            const errorMessage = errors.map((e) => e.message).join('\n');
            setError(errorMessage);
            clearPreviewBlobUrl();
            settledSnapshot = {
              previewSrc: '',
              previewKind: result.kind,
              diagnostics: result.diagnostics,
              error: errorMessage,
              dimensionMode: resolvedDimension,
            };
            trackRenderCompleted(result.diagnostics);
          }
        }
      } catch (err) {
        if (!isLatestRender()) return null;
        const errorMsg = typeof err === 'string' ? err : String(err);
        setError(errorMsg);
        clearPreviewBlobUrl();
        settledSnapshot = {
          previewSrc: '',
          previewKind: dimension === '2d' ? 'svg' : 'mesh',
          diagnostics: [],
          error: errorMsg,
          dimensionMode: resolvedDimension,
        };
        notifyErrorImpl({
          operation: 'render-runtime',
          error: err,
          fallbackMessage: 'Rendering failed unexpectedly',
          toastId: 'render-runtime-error',
          logLabel: '[useOpenScad] Render error',
        });
      } finally {
        const wasPending = pendingRenderOwnersRef.current.has(renderSequence);
        pendingRenderOwnersRef.current.delete(renderSequence);
        if (isLatestRender()) {
          if (!settledSnapshot?.previewSrc) {
            stopPreviewRenderSession(
              timingTargetKey,
              timingRevision,
              settledSnapshot?.error ? 'failed' : 'cancelled'
            );
          }
          setIsRendering(false);
        } else {
          stopPreviewRenderSession(timingTargetKey, timingRevision, 'cancelled');
        }
        if (settledSnapshot && settledRenderInputHash && isLatestRender()) {
          onRenderSettled?.({
            owner,
            code,
            renderInputHash: settledRenderInputHash,
            trigger,
            snapshot: settledSnapshot,
          });
        } else if (wasPending) {
          onRenderCancelled?.(owner);
        }
      }

      return settledSnapshot;
    },
    [
      analytics,
      createRenderOwner,
      getPlatformImpl,
      mergeAndSetAuxFiles,
      notifyErrorImpl,
      onRenderSettled,
      onRenderCancelled,
      clearPreviewBlobUrl,
      applyPreviewOutput,
      renderRuntimeAvailable,
      resolveWorkingDirDepsImpl,
      stopActiveTiming,
    ]
  );

  // Debounced auto-render on idle
  const autoRenderTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastRenderedSourceRef = useRef<string>(source);
  const lastRenderedVersionRef = useRef<number>(contentVersion);

  const markLatestRenderRequest = useCallback(
    (nextSource: string) => {
      if (autoRenderTimerRef.current) {
        clearTimeout(autoRenderTimerRef.current);
        autoRenderTimerRef.current = null;
      }
      lastRenderedSourceRef.current = nextSource;
      lastRenderedVersionRef.current = contentVersion;
    },
    [contentVersion]
  );

  /**
   * Render specific code immediately, bypassing debounce.
   * Use this when you have the code in hand and can't wait for the prop to update
   * (e.g., file open, AI edits, history restore).
   */
  const renderCode = useCallback(
    (
      code: string,
      trigger: RenderTrigger = 'code_update',
      requestOptions?: RenderRequestOptions
    ) => {
      markLatestRenderRequest(code);
      return doRender(code, dimensionMode, trigger, requestOptions);
    },
    [dimensionMode, doRender, markLatestRenderRequest]
  );

  const cancelRender = useCallback(() => {
    // Invalidate continuations before terminating the worker, so cancellation cannot
    // publish a late result, report an error, or stop a subsequent render.
    renderSequenceRef.current += 1;
    stopActiveTiming('cancelled');
    latestRenderTargetKeyRef.current = null;
    // Native cancellation can leave its IPC promise pending. New preview work
    // must not wait for that cancelled process to finish or time out.
    activeServiceRenderRef.current = null;
    if (autoRenderTimerRef.current) clearTimeout(autoRenderTimerRef.current);
    markLatestRenderRequest(source);
    renderServiceRef.current.cancel();
    setIsRendering(false);
    for (const owner of pendingRenderOwnersRef.current.values()) {
      onRenderCancelled?.(owner);
    }
    pendingRenderOwnersRef.current.clear();
  }, [markLatestRenderRequest, onRenderCancelled, source, stopActiveTiming]);

  // Initial render is a mount-time fallback. Source/owner callback changes and a
  // successful dimension fallback must not start another implicit compilation.
  useEffect(() => {
    if (!initialRenderRequestedRef.current && !suppressInitialRender && ready && source) {
      initialRenderRequestedRef.current = true;
      markLatestRenderRequest(source);
      void doRender(source, dimensionMode, 'initial');
    }
  }, [dimensionMode, doRender, markLatestRenderRequest, ready, source, suppressInitialRender]);

  // Function to clear preview (for when opening new files)
  const clearPreview = useCallback(() => {
    releaseCurrentPreviewBlobUrl();
    setDiagnostics([]);
    setError('');
  }, [releaseCurrentPreviewBlobUrl]);

  // Manual render function (stable callback)
  const manualRender = useCallback(() => {
    markLatestRenderRequest(source);
    return doRender(source, dimensionMode, 'manual');
  }, [source, dimensionMode, doRender, markLatestRenderRequest]);

  // Render on save function (stable callback)
  const renderOnSave = useCallback(() => {
    markLatestRenderRequest(source);
    return doRender(source, dimensionMode, 'save');
  }, [source, dimensionMode, doRender, markLatestRenderRequest]);

  const renderWithTrigger = useCallback(
    (trigger: RenderTrigger) => {
      markLatestRenderRequest(source);
      return doRender(source, dimensionMode, trigger);
    },
    [dimensionMode, doRender, markLatestRenderRequest, source]
  );

  // contentVersion changes when ANY project file is mutated (including non-render-target
  // includes). Together with source, this ensures the debounced auto-render fires for
  // both render-target edits and dependency edits.
  useEffect(() => {
    if (!autoRenderOnIdle || !ready) return;
    // Skip if source AND version haven't changed since the last render.
    if (
      source === lastRenderedSourceRef.current &&
      contentVersion === lastRenderedVersionRef.current
    )
      return;

    if (autoRenderTimerRef.current) {
      clearTimeout(autoRenderTimerRef.current);
    }

    autoRenderTimerRef.current = setTimeout(() => {
      autoRenderTimerRef.current = null;
      if (
        source === lastRenderedSourceRef.current &&
        contentVersion === lastRenderedVersionRef.current
      )
        return;
      lastRenderedSourceRef.current = source;
      lastRenderedVersionRef.current = contentVersion;
      void doRender(source, dimensionMode, 'auto_idle');
    }, autoRenderDelayMs);

    return () => {
      if (autoRenderTimerRef.current) {
        clearTimeout(autoRenderTimerRef.current);
        autoRenderTimerRef.current = null;
      }
    };
  }, [source, contentVersion, autoRenderOnIdle, autoRenderDelayMs, ready, doRender, dimensionMode]);

  useEffect(() => {
    const ownedTimings = ownedTimingsRef.current;
    return () => {
      for (const timing of ownedTimings.values())
        stopPreviewRenderSession(timing.targetKey, timing.revision, 'cancelled');
      ownedTimings.clear();
    };
  }, []);

  // Cleanup Blob URLs on unmount
  useEffect(() => {
    const previewBlobUrlsByTarget = previewBlobUrlsByTargetRef.current;
    const previewCacheKeysByTarget = previewCacheKeysByTargetRef.current;
    const previewTargetGeneration = previewTargetGenerationRef.current;
    const pendingRenderOwners = pendingRenderOwnersRef.current;
    return () => {
      renderSequenceRef.current += 1;
      if (autoRenderTimerRef.current) clearTimeout(autoRenderTimerRef.current);
      for (const owner of pendingRenderOwners.values()) onRenderCancelledRef.current?.(owner);
      pendingRenderOwners.clear();
      const blobUrls = new Set(previewBlobUrlsByTarget.values());
      for (const blobUrl of blobUrls) {
        URL.revokeObjectURL(blobUrl);
      }
      previewBlobUrlsByTarget.clear();
      previewCacheKeysByTarget.clear();
      previewTargetGeneration.clear();
      currentPreviewTargetRef.current = null;
    };
  }, []);

  // Expose render functions for E2E testing
  useEffect(() => {
    if (isDevRuntime || window.__PLAYWRIGHT__) {
      window.__TEST_OPENSCAD__ = {
        doRender,
        manualRender,
        renderCode,
        renderWithTrigger,
        dimensionMode,
        renderService: renderServiceRef.current,
        setTestAuxiliaryFiles: (files: Record<string, string>) => {
          // Set both library and auxiliary refs so doRender picks these up
          libraryFilesRef.current = files;
          auxiliaryFilesRef.current = files;
          setAuxiliaryFiles(files);
        },
      };
    }
    return () => {
      if (window.__TEST_OPENSCAD__) {
        delete window.__TEST_OPENSCAD__;
      }
    };
  }, [dimensionMode, doRender, isDevRuntime, manualRender, renderCode, renderWithTrigger]);

  return {
    previewSrc,
    previewKind,
    diagnostics,
    isRendering,
    error,
    ready,
    dimensionMode,
    manualRender,
    renderOnSave,
    renderWithTrigger,
    renderCode,
    clearPreview,
    cancelRender,
    releasePreviewTarget,
    movePreviewTarget,
    auxiliaryFiles,
  };
}
