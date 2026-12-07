import { useCallback, useEffect, useRef, useState } from 'react';
import { buildStepRepairPrompt } from '../services/stepAiRepair';

interface Options {
  activePath: string | null | undefined;
  draftText: string;
  setDraftText: (text: string) => void;
  activateTarget: (path: string) => boolean;
  openComposer: () => void;
}

/** Wait for the target's AI session before touching its draft. */
export function useStepRepairHandoff({
  activePath,
  draftText,
  setDraftText,
  activateTarget,
  openComposer,
}: Options) {
  const [pending, setPending] = useState<{ path: string; diagnostic: string } | null>(null);
  const handled = useRef<typeof pending>(null);
  useEffect(() => {
    if (!pending || pending.path !== activePath || handled.current === pending) return;
    handled.current = pending;
    const repair = buildStepRepairPrompt(pending.path, pending.diagnostic);
    setDraftText(draftText.trim() ? `${draftText}\n\n${repair}` : repair);
    setPending(null);
    openComposer();
  }, [activePath, draftText, openComposer, pending, setDraftText]);
  return useCallback(
    (path: string | null, diagnostic: string) => {
      if (!path || (path !== activePath && !activateTarget(path))) return;
      setPending({ path, diagnostic });
    },
    [activePath, activateTarget]
  );
}
