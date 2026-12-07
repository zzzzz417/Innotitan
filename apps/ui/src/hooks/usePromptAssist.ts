import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { getStoredLocale, t } from '../i18n';
import { getPlatform } from '../platform';
import { ApiError, NotAuthenticatedError } from '../services/apiClient';
import {
  PROMPT_ASSIST_QUOTA_EXHAUSTED_CODE,
  getPromptAssistStatus,
  requestPromptAssist,
  type PromptAssistMode,
  type PromptAssistStatus,
} from '../services/promptAssistService';
import { useAuthSession } from '../stores/authStore';

interface UndoSnapshot {
  /** Text the user had before the assist replaced it. */
  previousText: string;
  /** Text the assist produced; undo stays offered only while the draft still equals it. */
  resultText: string;
}

export interface PromptAssistController {
  /** False on desktop, when logged out, or until Admin enables the feature. */
  available: boolean;
  pending: PromptAssistMode | null;
  remaining: (mode: PromptAssistMode) => number | null;
  canUndo: boolean;
  run: (mode: PromptAssistMode) => void;
  /** Abort the running request and give the draft back to the user unchanged. */
  cancel: () => void;
  undo: () => void;
}

function isDesktopShell(): boolean {
  try {
    return getPlatform().capabilities.hasNativeMenu;
  } catch {
    return false;
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiError && error.code === PROMPT_ASSIST_QUOTA_EXHAUSTED_CODE) {
    return error.message || t('promptAssist.quotaExhausted');
  }
  if (error instanceof ApiError && error.message) return error.message;
  return t('promptAssist.failed');
}

export function usePromptAssist(input: {
  text: string;
  onTextChange: (text: string, expectedText?: string) => boolean | void;
  /** Stable account/project/conversation identity; App owns the hook across composer changes. */
  scopeKey?: string;
  /** Hidden entirely when false, e.g. while an AI turn is streaming. */
  enabled?: boolean;
}): PromptAssistController {
  const { text, onTextChange, enabled = true, scopeKey = 'local-composer' } = input;
  const ownerId = useAuthSession()?.user.userId ?? null;
  const [desktop] = useState(isDesktopShell);
  const [status, setStatus] = useState<PromptAssistStatus | null>(null);
  const [pendingByScope, setPendingByScope] = useState<Record<string, PromptAssistMode>>({});
  const [undoByScope, setUndoByScope] = useState<Record<string, UndoSnapshot>>({});
  const abortRef = useRef(new Map<string, AbortController>());
  const pending = pendingByScope[scopeKey] ?? null;
  const undoSnapshot = undoByScope[scopeKey] ?? null;
  const clearUndo = useCallback((key: string) => {
    setUndoByScope((current) => {
      if (!current[key]) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  }, []);

  useEffect(() => {
    if (desktop || !ownerId) {
      setStatus(null);
      return;
    }
    let cancelled = false;
    void getPromptAssistStatus()
      .then((next) => {
        if (!cancelled) setStatus(next);
      })
      .catch(() => {
        // The buttons simply stay hidden when the status cannot be loaded.
        if (!cancelled) setStatus(null);
      });
    return () => {
      cancelled = true;
    };
  }, [desktop, ownerId]);

  useEffect(() => {
    const controllers = abortRef.current;
    setPendingByScope({});
    setUndoByScope({});
    return () => {
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
    };
  }, [ownerId]);

  // Any edit after an assist means the user has taken ownership of the text.
  useEffect(() => {
    if (undoSnapshot && text !== undoSnapshot.resultText) clearUndo(scopeKey);
  }, [text, undoSnapshot, scopeKey, clearUndo]);

  const run = useCallback(
    (mode: PromptAssistMode) => {
      if (!enabled || !ownerId || desktop || !status?.enabled || abortRef.current.has(scopeKey))
        return;
      const previousText = text;
      if (mode === 'optimize' && !previousText.trim()) return;
      const controller = new AbortController();
      abortRef.current.set(scopeKey, controller);
      setPendingByScope((current) => ({ ...current, [scopeKey]: mode }));
      void requestPromptAssist({
        mode,
        prompt: previousText,
        locale: getStoredLocale() === 'en' ? 'en' : 'zh-CN',
        signal: controller.signal,
      })
        .then((result) => {
          if (controller.signal.aborted) return;
          setStatus((current) =>
            current ? { ...current, quota: { ...current.quota, [mode]: result.quota } } : current
          );
          if (onTextChange(result.prompt, previousText) === false) return;
          setUndoByScope((current) => ({
            ...current,
            [scopeKey]: { previousText, resultText: result.prompt },
          }));
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          if (error instanceof ApiError && error.code === PROMPT_ASSIST_QUOTA_EXHAUSTED_CODE) {
            setStatus((current) =>
              current
                ? {
                    ...current,
                    quota: {
                      ...current.quota,
                      [mode]: { ...current.quota[mode], remaining: 0 },
                    },
                  }
                : current
            );
          }
          if (!(error instanceof NotAuthenticatedError)) toast.error(errorMessage(error));
        })
        .finally(() => {
          if (abortRef.current.get(scopeKey) !== controller) return;
          abortRef.current.delete(scopeKey);
          setPendingByScope((current) => {
            const next = { ...current };
            delete next[scopeKey];
            return next;
          });
        });
    },
    [onTextChange, scopeKey, text, enabled, ownerId, desktop, status?.enabled]
  );

  const cancel = useCallback(() => {
    abortRef.current.get(scopeKey)?.abort();
    abortRef.current.delete(scopeKey);
    setPendingByScope((current) => {
      const next = { ...current };
      delete next[scopeKey];
      return next;
    });
  }, [scopeKey]);

  const undo = useCallback(() => {
    if (!undoSnapshot) return;
    clearUndo(scopeKey);
    onTextChange(undoSnapshot.previousText, undoSnapshot.resultText);
  }, [onTextChange, undoSnapshot, scopeKey, clearUndo]);

  const remaining = useCallback(
    (mode: PromptAssistMode) => status?.quota[mode]?.remaining ?? null,
    [status]
  );

  return {
    available: enabled && !desktop && ownerId !== null && status?.enabled === true,
    pending,
    remaining,
    canUndo: undoSnapshot !== null && pending === null && text === undoSnapshot.resultText,
    run,
    cancel,
    undo,
  };
}
