import { useCallback, useEffect, useRef, useState } from 'react';
import { getProjectState } from '../stores/projectStore';
import { getAuthSession } from '../stores/authStore';
import { modelingScopeKey } from '../services/modeling/storage';
import {
  createReferenceRecord,
  emptyReferenceDocument,
  type ReferenceDocument,
  type ReferencePlacement,
} from '../services/referenceAssets/document';
import {
  changeReferenceDocument,
  readReferenceDocument,
  subscribeReferenceDocuments,
  type ReferenceChange,
} from '../services/referenceAssets/storage';
import { readReferenceAsset } from '../services/referenceAssets/job';
import type { ReferenceAssetInput } from '../services/referenceAssets/types';

const EMPTY = emptyReferenceDocument();
export function useReferenceAssets(scope: string | null, path: string | null) {
  const [state, setState] = useState<{
    scope: string | null;
    document: ReferenceDocument;
    ready: boolean;
    error: string;
  }>({ scope, document: EMPTY, ready: false, error: '' });
  const [busy, setBusy] = useState(false);
  const activeScope = useRef(scope);
  activeScope.current = scope;
  const cache = useRef<{ scope: string; document: ReferenceDocument }>();
  const generation = useRef(0);
  const pending = useRef<AbortController | null>(null);
  const reload = useCallback(async () => {
    const version = ++generation.current;
    if (!scope) return;
    try {
      const document = await readReferenceDocument(scope, cache.current);
      if (version !== generation.current || activeScope.current !== scope) return;
      cache.current = { scope, document };
      setState({ scope, document, ready: true, error: '' });
    } catch (error) {
      if (version !== generation.current || activeScope.current !== scope) return;
      setState({
        scope,
        document: EMPTY,
        ready: false,
        error: String(error instanceof Error ? error.message : error),
      });
    }
  }, [scope]);
  const invalidateReads = useCallback(() => {
    ++generation.current;
  }, []);
  useEffect(() => {
    cache.current = undefined;
    setBusy(false);
    void reload();
    const unsubscribe = subscribeReferenceDocuments((changed) => {
      if (changed === scope) void reload();
    });
    return () => {
      invalidateReads();
      pending.current?.abort();
      pending.current = null;
      unsubscribe();
    };
  }, [scope, reload, invalidateReads]);
  const document = state.scope === scope ? state.document : EMPTY;
  const ready = state.scope === scope && state.ready;
  const mutate = async (
    make: (signal: AbortSignal) => Promise<ReferenceChange>,
    signal?: AbortSignal
  ) => {
    if (!scope || !ready || pending.current)
      throw new Error('Reference workspace is not ready / 参考工作区尚未就绪');
    const controller = new AbortController();
    pending.current = controller;
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    const target = getProjectState().renderTargetPath;
    const guard = () =>
      activeScope.current === scope &&
      getProjectState().renderTargetPath === target &&
      modelingScopeKey(getProjectState(), path, getAuthSession()?.user.userId ?? null) === scope;
    setBusy(true);
    try {
      controller.signal.throwIfAborted();
      const change = await make(controller.signal);
      await changeReferenceDocument(scope, document.revision, change, guard, controller.signal);
      await reload();
      return change;
    } catch (error) {
      if (!controller.signal.aborted) await reload();
      throw error;
    } finally {
      signal?.removeEventListener('abort', cancel);
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  };
  return {
    document,
    ready,
    busy,
    error: state.scope === scope ? state.error : '',
    reload,
    createMachiningCopy: async (id: string, signal?: AbortSignal) => {
      if (!scope || !path || !ready || pending.current)
        throw new Error('Reference workspace is not ready / 参考工作区尚未就绪');
      const { createMachiningProject } =
        await import('../services/referenceAssets/createMachiningProject');
      return createMachiningProject(scope, path, id, document.revision, signal);
    },
    importAsset: (input: ReferenceAssetInput, signal?: AbortSignal) =>
      mutate(
        async (signal) => ({
          type: 'add',
          record: createReferenceRecord(
            crypto.randomUUID(),
            input,
            await readReferenceAsset(input, signal)
          ),
        }),
        signal
      ),
    update: (placement: ReferencePlacement) => mutate(async () => ({ type: 'update', placement })),
    remove: (id: string, signal?: AbortSignal) =>
      mutate(async () => ({ type: 'remove', id }), signal),
  };
}
export type ReferenceWorkspace = ReturnType<typeof useReferenceAssets>;
