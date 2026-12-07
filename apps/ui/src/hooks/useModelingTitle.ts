import { useEffect, useRef, useState } from 'react';
import { withModelingMutation } from '../services/modeling/mutation';
import {
  readModelingDraftForSync,
  replaceModelingDraftInMutation,
} from '../services/modeling/storage';

/** Coalesce keystrokes while a storage lock is held; compare only the field being edited. */
export function useModelingTitle(key: string, savedTitle: string, isCurrent: () => boolean) {
  type Session = {
    key: string;
    expected: string;
    value: string;
    pending: number;
    failure: string | null;
    controller: AbortController;
  };
  const session = useRef<Session | null>(null);
  const current = useRef({ key, isCurrent });
  current.current = { key, isCurrent };
  const [edit, setEdit] = useState<{
    key: string;
    value: string;
    pending: number;
    error: string | null;
  } | null>(null);
  useEffect(
    () => () => {
      session.current?.controller.abort();
      session.current = null;
    },
    [key]
  );
  const change = (value: string) => {
    const active = session.current ?? {
      key,
      expected: savedTitle,
      value,
      pending: 0,
      failure: null,
      controller: new AbortController(),
    };
    session.current = active;
    active.value = value;
    active.pending++;
    const alive = () =>
      session.current === active && current.current.key === key && current.current.isCurrent();
    const publish = () => {
      if (!alive()) return;
      setEdit(
        active.pending || active.failure
          ? { key, value: active.value, pending: active.pending, error: active.failure }
          : null
      );
      if (!active.pending && !active.failure) session.current = null;
    };
    publish();
    void withModelingMutation(
      (lease) => {
        if (active.failure) throw new Error(active.failure);
        const draft = readModelingDraftForSync(key);
        if (draft.specification.title !== active.expected)
          throw new Error(
            'Task title changed elsewhere. Your text is retained / 任务名称已在其他位置更改，输入已保留'
          );
        const value = active.value;
        if (value !== active.expected)
          replaceModelingDraftInMutation(
            key,
            {
              ...draft,
              specification: { ...draft.specification, title: value },
            },
            draft.revision,
            lease
          );
        active.expected = value;
      },
      { signal: active.controller.signal, guard: alive }
    )
      .catch((reason) => {
        active.failure = reason instanceof Error ? reason.message : String(reason);
      })
      .finally(() => {
        active.pending--;
        publish();
      });
  };
  const relevant = edit?.key === key ? edit : null;
  return {
    value: relevant?.value ?? savedTitle,
    unsettled: relevant !== null,
    saving: (relevant?.pending ?? 0) > 0,
    error: relevant?.error ?? null,
    change,
    discard: () => {
      session.current?.controller.abort();
      session.current = null;
      setEdit(null);
    },
  };
}
