const PREFIX = 'innocad-prompt-draft-v1:';
export const PROMPT_DRAFT_SAVE_DELAY_MS = 1000;

export interface PromptDraftScope {
  projectId: string;
  conversationId: string | null;
}

export function getPromptDraftKey(ownerId: string | null, scope: PromptDraftScope): string {
  return PREFIX + JSON.stringify([ownerId, scope.projectId, scope.conversationId]);
}

export function readPromptDraft(key: string): string {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    return value && typeof value === 'object' && 'text' in value && typeof value.text === 'string'
      ? value.text
      : '';
  } catch {
    return '';
  }
}

/** One writer per mounted agent. Only dirty entries write; unrelated transcripts never enter here. */
export function createPromptDraftStore() {
  const entries = new Map<string, { text: string; saved: string }>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const read = (key: string) => {
    let entry = entries.get(key);
    if (!entry) {
      const text = readPromptDraft(key);
      entry = { text, saved: text };
      entries.set(key, entry);
    }
    return entry.text;
  };
  const flush = (key: string) => {
    clearTimeout(timers.get(key));
    timers.delete(key);
    const entry = entries.get(key);
    if (!entry || entry.text === entry.saved) return;
    try {
      if (entry.text) {
        localStorage.setItem(key, JSON.stringify({ text: entry.text, updatedAt: Date.now() }));
      } else {
        localStorage.removeItem(key);
      }
      entry.saved = entry.text;
    } catch {
      // Keep typing usable in private mode / at quota. Retry on the next lifecycle flush.
    }
  };
  const stage = (key: string, text: string) => {
    if (read(key) === text) return;
    entries.get(key)!.text = text;
    clearTimeout(timers.get(key));
    timers.delete(key);
    if (!text) {
      flush(key);
    } else {
      timers.set(
        key,
        setTimeout(() => flush(key), PROMPT_DRAFT_SAVE_DELAY_MS)
      );
    }
  };
  const flushAll = () => {
    for (const key of entries.keys()) flush(key);
  };
  return { read, stage, flush, flushAll };
}
