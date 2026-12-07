import { useCallback, useEffect, useRef } from 'react';
import { useOpenScad, type RenderOwner, type RenderSnapshot } from './useOpenScad';
import {
  resolveRenderRequestSource,
  useRenderRequestStore,
  type RenderRequest,
} from '../stores/renderRequestStore';
import { getProjectState, useProjectStore } from '../stores/projectStore';
import type { RenderTrigger } from '../analytics/runtime';
import type { LibrarySettings } from '../stores/settingsStore';
import type { IRenderService } from '../services/renderService';
import { useAnalytics } from '../analytics/runtime';
import { getPlatform } from '../platform';
import { resolveWorkingDirDeps } from '../utils/resolveWorkingDirDeps';
import { notifyError } from '../utils/notifications';

interface UseRenderOrchestratorOptions {
  source: string;
  contentVersion: number;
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
  };
}

function hasRenderSource(source: string): boolean {
  return source.trim().length > 0;
}

export function useRenderOrchestrator(options: UseRenderOrchestratorOptions) {
  const {
    source,
    contentVersion,
    autoRenderOnIdle = false,
    autoRenderDelayMs = 500,
    suppressInitialRender = false,
  } = options;

  // Delegate WASM, caching, blob URLs, etc. to useOpenScad.
  // Disable its internal auto-render and initial-render — we handle both.
  const openscad = useOpenScad({
    ...options,
    autoRenderOnIdle: false,
    suppressInitialRender: true,
  });

  const { ready, renderCode } = openscad;
  const pendingRequest = useRenderRequestStore((s) => s.pendingRequest);
  const consumeRequest = useRenderRequestStore((s) => s.consumeRequest);
  const renderTargetPath = useProjectStore((s) => s.renderTargetPath);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduledTriggerRef = useRef<RenderTrigger | null>(null);
  const hasInitialRendered = useRef(false);
  const previousTarget = useRef({ path: renderTargetPath, root: options.workingDir ?? null });
  const lastRequested = useRef({ source, contentVersion });

  const clearScheduledRender = useCallback(() => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = null;
    scheduledTriggerRef.current = null;
  }, []);
  useEffect(() => clearScheduledRender, [clearScheduledRender]);

  // All automatic and explicit requests share one timer. A stable selection renders once;
  // an explicit render/verification replaces any pending selection or idle render.
  useEffect(() => {
    if (!ready) return;
    if (!autoRenderOnIdle && scheduledTriggerRef.current === 'auto_idle') {
      clearScheduledRender();
    }
    const targetChanged =
      previousTarget.current.path !== renderTargetPath ||
      previousTarget.current.root !== (options.workingDir ?? null);
    previousTarget.current = { path: renderTargetPath, root: options.workingDir ?? null };

    let request: Pick<RenderRequest, 'trigger' | 'immediate' | 'code' | 'renderTargetPath'>;
    let delay = 0;
    if (pendingRequest) {
      request = pendingRequest;
      consumeRequest();
      hasInitialRendered.current = true;
      delay = request.immediate ? 0 : request.trigger === 'tab_switch' ? 150 : autoRenderDelayMs;
    } else if (!hasInitialRendered.current && !suppressInitialRender) {
      hasInitialRendered.current = true;
      request = { trigger: 'initial', immediate: true, renderTargetPath };
    } else if (targetChanged) {
      // A null target also invalidates a delayed render of the previous selection.
      clearScheduledRender();
      if (!renderTargetPath) return;
      request = { trigger: 'tab_switch', immediate: false, renderTargetPath };
      delay = 150;
    } else if (
      autoRenderOnIdle &&
      (source !== lastRequested.current.source ||
        contentVersion !== lastRequested.current.contentVersion)
    ) {
      request = { trigger: 'auto_idle', immediate: false, renderTargetPath };
      delay = autoRenderDelayMs;
    } else {
      // React can briefly observe the new target with the preceding source props.
      // Once props catch up to an explicit render, discard that stale idle timer.
      if (scheduledTriggerRef.current === 'auto_idle') clearScheduledRender();
      return;
    }

    clearScheduledRender();
    if (request.trigger !== 'auto_idle') lastRequested.current = { source, contentVersion };
    const dispatch = () => {
      lastRequested.current = { source, contentVersion };
      timerRef.current = null;
      scheduledTriggerRef.current = null;
      const files = getProjectState().files;
      if (request.renderTargetPath && !files[request.renderTargetPath]) return;
      const requestedSource = resolveRenderRequestSource(request, source, files);
      if (hasRenderSource(requestedSource)) {
        void renderCode(requestedSource, request.trigger, {
          renderTargetPath: request.renderTargetPath,
        });
      }
    };
    if (delay > 0) {
      scheduledTriggerRef.current = request.trigger;
      timerRef.current = setTimeout(dispatch, delay);
    } else dispatch();
  }, [
    autoRenderDelayMs,
    autoRenderOnIdle,
    clearScheduledRender,
    consumeRequest,
    contentVersion,
    options.workingDir,
    pendingRequest,
    ready,
    renderCode,
    renderTargetPath,
    source,
    suppressInitialRender,
  ]);

  const prepareExplicitRender = useCallback(() => {
    clearScheduledRender();
    consumeRequest();
    // A direct call can follow a store update in the same event, before React has
    // observed the new selection. Mark the live scope to avoid scheduling it again.
    const state = getProjectState();
    previousTarget.current = { path: state.renderTargetPath, root: state.projectRoot };
    lastRequested.current = {
      source: state.renderTargetPath
        ? (state.files[state.renderTargetPath]?.content ?? source)
        : source,
      contentVersion: state.contentVersion,
    };
    if (ready) hasInitialRendered.current = true;
  }, [clearScheduledRender, consumeRequest, ready, source]);

  const directRenderCode = useCallback(
    (...args: Parameters<typeof renderCode>) => {
      prepareExplicitRender();
      return renderCode(...args);
    },
    [prepareExplicitRender, renderCode]
  );
  const renderWithTrigger = useCallback(
    (trigger: RenderTrigger) => directRenderCode(source, trigger),
    [directRenderCode, source]
  );
  const manualRender = useCallback(() => renderWithTrigger('manual'), [renderWithTrigger]);
  const renderOnSave = useCallback(() => renderWithTrigger('save'), [renderWithTrigger]);
  const cancelOpenScadRender = openscad.cancelRender;
  const cancelRender = useCallback(() => {
    prepareExplicitRender();
    cancelOpenScadRender();
  }, [cancelOpenScadRender, prepareExplicitRender]);

  return {
    ...openscad,
    renderCode: directRenderCode,
    renderWithTrigger,
    manualRender,
    renderOnSave,
    cancelRender,
  };
}
