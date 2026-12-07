import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createProductionDraft,
  readProductionDraft,
  writeProductionDraft,
  type ProductionDraft,
} from '../services/production/draft';

/** Caller keys the panel by owner/file, so an outgoing draft always flushes to its own scope. */
export function useProductionDraft(storageKey: string | null, english: boolean) {
  const [draft, setDraft] = useState(
    () => (storageKey && readProductionDraft(storageKey)) || createProductionDraft(english)
  );
  const latest = useRef(draft);
  latest.current = draft;
  const saved = useRef(JSON.stringify(draft));
  const [status, setStatus] = useState<'idle' | 'saved' | 'error'>('idle');
  const flush = useCallback(() => {
    if (!storageKey) return;
    const serialized = JSON.stringify(latest.current);
    if (serialized === saved.current) return;
    const ok = storageKey !== null && writeProductionDraft(storageKey, latest.current);
    if (ok) saved.current = serialized;
    return ok;
  }, [storageKey]);
  useEffect(() => {
    const timer = setTimeout(() => {
      const ok = flush();
      if (ok !== undefined) setStatus(ok ? 'saved' : 'error');
    }, 250);
    return () => clearTimeout(timer);
  }, [draft, flush]);
  useEffect(() => {
    const persist = () => {
      flush();
    };
    window.addEventListener('pagehide', persist);
    return () => {
      window.removeEventListener('pagehide', persist);
      flush();
    };
  }, [flush]);
  const update = useCallback(
    <K extends keyof ProductionDraft>(
      key: K,
      value: ProductionDraft[K] | ((previous: ProductionDraft[K]) => ProductionDraft[K])
    ) => {
      setDraft((previous) => ({
        ...previous,
        [key]: typeof value === 'function' ? value(previous[key]) : value,
      }));
    },
    []
  );
  return { draft, update, status, reset: () => setDraft(createProductionDraft(english)) };
}
