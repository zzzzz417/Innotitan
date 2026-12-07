import { useEffect, useRef, useState } from 'react';
import { TbBookmark, TbExternalLink, TbRefresh, TbTrash } from 'react-icons/tb';
import { Button } from './ui';
import { CommunityDialog } from './CommunityDialog';
import { LoginButton } from './LoginButton';
import { CommunityModelThumbnail } from './CommunityModelThumbnail';
import {
  CommunityPublishEntry,
  COMMUNITY_PUBLICATION_CREATED_EVENT,
} from './CommunityPublishEntry';
import {
  listFavoriteCommunityModels,
  listLikedCommunityModels,
  listMyCommunityModels,
  deleteCommunityModel,
} from '../services/communityService';
import { getAuthSession } from '../stores/authStore';
import type { CommunityModel, CommunityModelListQuery } from '../types/community';

const STATUS_LABELS: Record<string, string> = {
  pending: '待审核',
  published: '已展示',
  hidden: '已隐藏',
  withdrawn: '已撤回',
};
const STATUS_NOTES: Record<string, string> = {
  pending: '管理员审核通过后，会出现在公开社区。',
  published: '其他用户可以浏览并复制这个发布快照。',
  hidden: '当前未在社区展示，私有工作区不受影响。',
  withdrawn: '你已撤回这次发布，私有工作区不受影响。',
};
type Library = 'liked' | 'favorites' | 'my';
const TITLES: Record<Library, string> = {
  liked: '我喜欢的模型',
  favorites: '我的收藏',
  my: '我的发布',
};

export function CommunityAccountPanel({
  library,
  query,
  ownerId,
  onOpen,
}: {
  library: Library;
  query: string;
  ownerId: string | null;
  onOpen: (model: CommunityModel) => void;
}) {
  const [models, setModels] = useState<CommunityModel[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState<CommunityModelListQuery['status']>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [deleting, setDeleting] = useState<CommunityModel | null>(null);
  const [deleteError, setDeleteError] = useState('');
  const [busy, setBusy] = useState(false);
  const deletingRef = useRef(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    setDeleting(null);
    setDeleteError('');
  }, [ownerId, library]);
  const confirmDelete = async () => {
    if (!deleting || deletingRef.current || !ownerId || getAuthSession()?.user.userId !== ownerId)
      return;
    deletingRef.current = true;
    setBusy(true);
    setDeleteError('');
    try {
      if (!deleting.revision || !deleting.updatedAt)
        throw new Error('发布信息已过期，请关闭弹窗并重新加载列表。');
      await deleteCommunityModel(deleting.id, {
        expectedRevision: deleting.revision,
        expectedUpdatedAt: deleting.updatedAt,
      });
      if (!active.current || getAuthSession()?.user.userId !== ownerId) return;
      setDeleting(null);
      setRetry((value) => value + 1);
    } catch (reason) {
      if (active.current && getAuthSession()?.user.userId === ownerId)
        setDeleteError(reason instanceof Error ? reason.message : '删除发布失败，请重试。');
    } finally {
      deletingRef.current = false;
      if (active.current) setBusy(false);
    }
  };
  useEffect(() => {
    setPage(1);
  }, [query, status]);
  useEffect(() => {
    if (library !== 'my' || !ownerId) return;
    const created = (event: Event) => {
      if (
        (event as CustomEvent<{ ownerId?: string }>).detail?.ownerId !== ownerId ||
        getAuthSession()?.user.userId !== ownerId
      )
        return;
      setPage(1);
      setRetry((value) => value + 1);
    };
    window.addEventListener(COMMUNITY_PUBLICATION_CREATED_EVENT, created);
    return () => window.removeEventListener(COMMUNITY_PUBLICATION_CREATED_EVENT, created);
  }, [library, ownerId]);
  useEffect(() => {
    let cancelled = false;
    if (!ownerId) {
      setModels([]);
      setTotal(0);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    setModels([]);
    setTotal(0);
    const list =
      library === 'my'
        ? listMyCommunityModels
        : library === 'liked'
          ? listLikedCommunityModels
          : listFavoriteCommunityModels;
    void list({ q: query, page, pageSize: 24, status })
      .then((result) => {
        if (cancelled || getAuthSession()?.user.userId !== ownerId) return;
        const count = result.total ?? result.items.length;
        if (page > Math.max(1, Math.ceil(count / 24))) {
          setPage(Math.max(1, Math.ceil(count / 24)));
          return;
        }
        setModels(result.items);
        setTotal(count);
      })
      .catch((reason) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : '列表暂时无法加载');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [library, ownerId, page, query, retry, status]);

  if (!ownerId)
    return (
      <section className="community-account-empty">
        <TbBookmark size={24} aria-hidden />
        <h2>{TITLES[library]}</h2>
        <p>登录后查看你的收藏、喜欢和发布记录。</p>
        <LoginButton />
      </section>
    );
  return (
    <section className="community-account-panel" aria-label={TITLES[library]}>
      <div className="community-account-heading">
        <div>
          <h2>{TITLES[library]}</h2>
          <p>
            {library === 'my'
              ? '查看审核状态，进入发布详情修改信息或管理发布。'
              : '只展示当前仍在社区公开的模型。'}
          </p>
        </div>
        {library === 'my' ? (
          <div className="community-account-tools">
            <CommunityPublishEntry />
            <label className="community-account-status">
              发布状态
              <select
                aria-label="发布状态"
                value={status ?? ''}
                onChange={(event) => setStatus((event.target.value || undefined) as typeof status)}
              >
                <option value="">全部状态</option>
                {Object.entries(STATUS_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="community-inline-error">
          {error}{' '}
          <Button size="sm" onClick={() => setRetry((value) => value + 1)}>
            <TbRefresh size={14} />
            重新加载
          </Button>
        </p>
      ) : null}
      {loading ? (
        <p role="status" className="community-account-empty">
          正在加载…
        </p>
      ) : models.length === 0 && !error ? (
        <div className="community-account-empty">
          <TbBookmark size={28} aria-hidden />
          <p>
            {query
              ? '没有找到匹配的模型。'
              : library === 'my'
                ? '还没有发布记录。在工作台完成模型后，选择“发布到社区”。'
                : '还没有模型。在模型详情中点喜欢或收藏，即可在这里找到。'}
          </p>
        </div>
      ) : (
        <div className="community-account-grid">
          {models.map((model) => {
            const state = String(model.status ?? 'published').toLowerCase();
            return (
              <article className="community-account-card" key={String(model.id)}>
                {library === 'my' || state === 'published' ? (
                  <Button
                    type="button"
                    variant="ghost"
                    className="community-account-thumbnail group h-auto p-0"
                    aria-label={`查看 ${model.title}`}
                    onClick={() => onOpen(model)}
                  >
                    <CommunityModelThumbnail model={model} />
                  </Button>
                ) : (
                  <div
                    className="community-account-thumbnail"
                    aria-label={`${model.title} ${STATUS_LABELS[state] ?? state}`}
                  >
                    <CommunityModelThumbnail model={model} />
                  </div>
                )}
                <div className="community-account-card-heading">
                  <h3>{model.title}</h3>
                  {library === 'my' ? (
                    <span className={`community-publication-status is-${state}`}>
                      {STATUS_LABELS[state] ?? state}
                    </span>
                  ) : null}
                </div>
                <p className="community-account-description">
                  {model.description || '没有添加模型简介。'}
                </p>
                <div className="community-account-meta">
                  <span>v{model.revision ?? model.version ?? 1}</span>
                  {model.category ? <span>{model.category}</span> : null}
                  {model.tags?.map((tag) => (
                    <span key={tag}>#{tag}</span>
                  ))}
                </div>
                {library === 'my' ? (
                  <p className="community-account-status-note">{STATUS_NOTES[state]}</p>
                ) : null}
                <div className="community-account-actions">
                  {library === 'my' || state === 'published' ? (
                    <Button size="sm" onClick={() => onOpen(model)}>
                      <TbExternalLink size={15} />
                      {library === 'my' ? '管理发布' : '查看模型'}
                    </Button>
                  ) : null}
                  {library === 'my' && state === 'withdrawn' ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="community-delete-publication"
                      onClick={() => {
                        setDeleteError('');
                        setDeleting(model);
                      }}
                    >
                      <TbTrash size={15} aria-hidden />
                      删除发布
                    </Button>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      )}
      <CommunityDialog
        open={Boolean(deleting)}
        title="删除已撤回的发布"
        onClose={() => {
          if (!busy) setDeleting(null);
        }}
      >
        <div className="community-delete-confirm">
          <p>确定删除“{deleting?.title}”的发布记录？删除后将从“我的发布”中移除。</p>
          <p>私有工作区和他人已有的副本不受影响。误删可联系管理员从社区回收站恢复。</p>
          {deleteError ? (
            <p role="alert" className="community-inline-error">
              {deleteError}
            </p>
          ) : null}
          <div className="community-account-actions">
            {deleteError ? (
              <Button
                disabled={busy}
                onClick={() => {
                  setDeleting(null);
                  setRetry((value) => value + 1);
                }}
              >
                重新加载列表
              </Button>
            ) : null}
            <Button disabled={busy} onClick={() => setDeleting(null)}>
              取消
            </Button>
            <Button variant="danger" disabled={busy} onClick={() => void confirmDelete()}>
              {busy ? '正在删除…' : '确认删除发布'}
            </Button>
          </div>
        </div>
      </CommunityDialog>
      {!loading && total > 24 ? (
        <nav className="community-account-pagination" aria-label="个人社区分页">
          <Button size="sm" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>
            上一页
          </Button>
          <span>
            第 {page} / {Math.max(1, Math.ceil(total / 24))} 页
          </span>
          <Button
            size="sm"
            disabled={page >= Math.ceil(total / 24)}
            onClick={() => setPage((value) => value + 1)}
          >
            下一页
          </Button>
        </nav>
      ) : null}
    </section>
  );
}
