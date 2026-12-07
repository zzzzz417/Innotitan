import { useEffect, useState } from 'react';
import { createPromptDraftStore } from '../services/promptDraftStore';

export function usePromptDraftStore() {
  const [store] = useState(createPromptDraftStore);
  useEffect(() => {
    const flush = () => store.flushAll();
    const hide = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    const blur = (event: FocusEvent) => {
      if (event.target instanceof HTMLTextAreaElement) flush();
    };
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    document.addEventListener('visibilitychange', hide);
    document.addEventListener('focusout', blur);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
      document.removeEventListener('visibilitychange', hide);
      document.removeEventListener('focusout', blur);
      flush();
    };
  }, [store]);
  return store;
}
