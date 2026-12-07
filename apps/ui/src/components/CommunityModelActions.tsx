import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { TbBookmark, TbHeart } from 'react-icons/tb';
import { Button } from './ui';
import { LoginButton } from './LoginButton';
import { getAuthSession, useAuthSession } from '../stores/authStore';
import {
  getCommunityModelViewerState,
  setCommunityModelFavorite,
  setCommunityModelLike,
} from '../services/communityService';
import type { CommunityModel, CommunityModelViewerState } from '../types/community';

interface ReactionSnapshot {
  value: CommunityModelViewerState;
  loading: boolean;
  busy: boolean;
  error: string;
}

interface ReactionEntry {
  key: string;
  ownerId: string | null;
  slug: string;
  snapshot: ReactionSnapshot;
  loaded: boolean;
  listeners: Set<() => void>;
  load?: Promise<void>;
  mutation?: Promise<boolean | null>;
}

// A detail and its immersive viewer share one confirmed state and one mutation admission
// boundary. Entries live only while observed or awaiting a request, never in browser storage.
const reactions = new Map<string, ReactionEntry>();

function reactionEntry(ownerId: string | null, slug: string, initial: CommunityModelViewerState) {
  const key = JSON.stringify([ownerId, slug]);
  const existing = reactions.get(key);
  if (existing) return existing;
  const entry: ReactionEntry = {
    key,
    ownerId,
    slug,
    snapshot: { value: initial, loading: Boolean(ownerId), busy: false, error: '' },
    loaded: !ownerId,
    listeners: new Set(),
  };
  reactions.set(key, entry);
  return entry;
}

function publishReaction(entry: ReactionEntry, patch: Partial<ReactionSnapshot>) {
  entry.snapshot = { ...entry.snapshot, ...patch };
  for (const listener of entry.listeners) listener();
}

function releaseReaction(entry: ReactionEntry) {
  // React StrictMode resubscribes in the same turn; do not split its shared entry.
  queueMicrotask(() => {
    if (
      !entry.listeners.size &&
      !entry.load &&
      !entry.mutation &&
      reactions.get(entry.key) === entry
    ) {
      reactions.delete(entry.key);
    }
  });
}

function loadReaction(entry: ReactionEntry, retry = false): void {
  if (!entry.ownerId || entry.load || entry.mutation || (entry.loaded && !retry)) return;
  publishReaction(entry, { loading: true, error: '' });
  const request = getCommunityModelViewerState(entry.slug)
    .then((value) => {
      if (getAuthSession()?.user.userId !== entry.ownerId) return;
      entry.loaded = true;
      publishReaction(entry, { value });
    })
    .catch(() => {
      if (getAuthSession()?.user.userId === entry.ownerId) {
        entry.loaded = true;
        publishReaction(entry, { error: '互动状态暂时无法加载，请重试。' });
      }
    })
    .finally(() => {
      entry.load = undefined;
      publishReaction(entry, { loading: false });
      releaseReaction(entry);
    });
  entry.load = request;
}

function mutateReaction(entry: ReactionEntry, kind: 'like' | 'favorite'): Promise<boolean | null> {
  const { value: previous, loading, busy, error } = entry.snapshot;
  if (
    !entry.ownerId ||
    getAuthSession()?.user.userId !== entry.ownerId ||
    loading ||
    busy ||
    error
  ) {
    return Promise.resolve(null);
  }
  const active = kind === 'like' ? !previous.liked : !previous.favorited;
  const optimistic =
    kind === 'like'
      ? {
          ...previous,
          liked: active,
          likeCount: Math.max(0, previous.likeCount + (active ? 1 : -1)),
        }
      : {
          ...previous,
          favorited: active,
          favoriteCount: Math.max(0, previous.favoriteCount + (active ? 1 : -1)),
        };
  // This synchronous snapshot update blocks admission from every mounted instance, including
  // a second click before React has committed the optimistic UI.
  publishReaction(entry, { value: optimistic, busy: true });
  const request = (
    kind === 'like'
      ? setCommunityModelLike(entry.slug, active)
      : setCommunityModelFavorite(entry.slug, active)
  )
    .then((value) => {
      if (getAuthSession()?.user.userId !== entry.ownerId) {
        entry.loaded = false;
        publishReaction(entry, { value: previous });
        return null;
      }
      publishReaction(entry, { value, error: '' });
      return active;
    })
    .catch((reason: unknown) => {
      publishReaction(entry, { value: previous });
      if (getAuthSession()?.user.userId === entry.ownerId) {
        publishReaction(entry, {
          error: reason instanceof Error ? reason.message : '操作未保存，请重试。',
        });
      } else entry.loaded = false;
      return null;
    })
    .finally(() => {
      entry.mutation = undefined;
      publishReaction(entry, { busy: false });
      releaseReaction(entry);
    });
  entry.mutation = request;
  return request;
}

export function CommunityModelActions({ model }: { model: CommunityModel }) {
  const session = useAuthSession();
  const ownerId = session?.user.userId ?? null;
  const slug = model.slug || String(model.id);
  const initial = useMemo<CommunityModelViewerState>(
    () => ({
      liked: false,
      favorited: false,
      likeCount: model.stats?.likes ?? model.likeCount ?? 0,
      favoriteCount: model.stats?.favorites ?? model.favoriteCount ?? 0,
    }),
    [model.stats?.likes, model.likeCount, model.stats?.favorites, model.favoriteCount]
  );
  const entry = useMemo(() => reactionEntry(ownerId, slug, initial), [ownerId, slug, initial]);
  const subscribe = useCallback(
    (listener: () => void) => {
      entry.listeners.add(listener);
      return () => {
        entry.listeners.delete(listener);
        releaseReaction(entry);
      };
    },
    [entry]
  );
  const snapshot = useSyncExternalStore(
    subscribe,
    () => entry.snapshot,
    () => entry.snapshot
  );
  const { value: state, loading, busy, error } = snapshot;
  const [feedback, setFeedback] = useState<{ text: string; snapshot: ReactionSnapshot } | null>(
    null
  );
  const [needsLogin, setNeedsLogin] = useState(false);
  const activeEntry = useRef<ReactionEntry | null>(entry);
  activeEntry.current = entry;

  useEffect(() => {
    activeEntry.current = entry;
    setFeedback(null);
    setNeedsLogin(false);
    loadReaction(entry);
    return () => {
      if (activeEntry.current === entry) activeEntry.current = null;
    };
  }, [entry]);

  async function toggle(kind: 'like' | 'favorite') {
    if (!ownerId) {
      setNeedsLogin(true);
      return;
    }
    setFeedback(null);
    const active = await mutateReaction(entry, kind);
    if (
      active !== null &&
      activeEntry.current === entry &&
      getAuthSession()?.user.userId === ownerId
    ) {
      setFeedback({
        snapshot: entry.snapshot,
        text:
          kind === 'like'
            ? active
              ? '已喜欢这个模型'
              : '已取消喜欢'
            : active
              ? '已加入我的收藏'
              : '已取消收藏',
      });
    }
  }

  return (
    <div className="community-reactions" aria-busy={loading || busy}>
      <div className="community-reaction-buttons">
        <Button
          size="sm"
          isActive={state.liked}
          aria-pressed={state.liked}
          disabled={Boolean(ownerId) && (loading || busy || Boolean(error))}
          onClick={() => void toggle('like')}
        >
          <TbHeart size={16} fill={state.liked ? 'currentColor' : 'none'} aria-hidden />
          {state.liked ? '已喜欢' : '喜欢'} <span>{format(state.likeCount)}</span>
        </Button>
        <Button
          size="sm"
          isActive={state.favorited}
          aria-pressed={state.favorited}
          disabled={Boolean(ownerId) && (loading || busy || Boolean(error))}
          onClick={() => void toggle('favorite')}
        >
          <TbBookmark size={16} fill={state.favorited ? 'currentColor' : 'none'} aria-hidden />
          {state.favorited ? '已收藏' : '收藏'} <span>{format(state.favoriteCount)}</span>
        </Button>
      </div>
      {needsLogin ? (
        <div className="community-inline-login">
          <span>登录后即可喜欢和收藏模型。</span>
          <LoginButton />
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="community-inline-error">
          {error}
          <Button size="sm" variant="ghost" onClick={() => loadReaction(entry, true)}>
            重新加载状态
          </Button>
        </p>
      ) : null}
      <span role="status" className="community-feedback">
        {(feedback?.snapshot === snapshot ? feedback.text : '') ||
          (loading ? '正在加载互动状态…' : '')}
      </span>
    </div>
  );
}

function format(value: number) {
  return new Intl.NumberFormat('zh-CN', { notation: 'compact' }).format(value || 0);
}
