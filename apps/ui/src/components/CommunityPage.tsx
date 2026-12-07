import { CommunitySiteConfigContext } from './CommunitySiteConfigContext';
import {
  DEFAULT_COMMUNITY_SITE_CONFIG,
  getCommunitySiteConfig,
} from '../services/communitySiteConfig';
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import {
  TbArrowLeft,
  TbBox,
  TbCopy,
  TbHeart,
  TbLoader2,
  TbRefresh,
  TbShare3,
  TbEye,
  TbArrowUpRight,
} from 'react-icons/tb';
import { Button, Text } from './ui';
import { CommunityLayout, type CommunityLibrary } from './CommunityLayout';
import { CommunityModelGallery } from './CommunityModelGallery';
import { getCommunityModel, listCommunityModels } from '../services/communityService';
import { CommunityPublicationDetail } from './CommunityPublicationDetail';
import { CommunityAccountPanel } from './CommunityAccountPanel';
import { CommunityModelActions } from './CommunityModelActions';
import { CommunityModelThumbnail as ModelThumbnail } from './CommunityModelThumbnail';
import { CommunityIntroHero } from './CommunityIntroHero';
import { CommunityShareDialog } from './CommunityShareDialog';
import { getAuthSession, useAuthSession } from '../stores/authStore';
import { forkCommunityModelToWorkspace } from '../services/communityWorkspace';
import type { CommunityModel, CommunityModelDetail, CommunitySort } from '../types/community';
import { notifyError, notifySuccess } from '../utils/notifications';
import './CommunityPage.css';

const PAGE_SIZE = 24;
const SORT_LABELS: Record<CommunitySort, string> = {
  featured: '发现值得制作的作品',
  popular: '热门作品',
  latest: '最近发布',
};

interface BrowseState {
  library: CommunityLibrary;
  query: string;
  submittedQuery: string;
  sort: CommunitySort;
  page: number;
}
const INITIAL_BROWSE_STATE: BrowseState = {
  library: 'discover',
  query: '',
  submittedQuery: '',
  sort: 'featured',
  page: 1,
};

function formatCount(value: number | undefined): string {
  if (!value) return '0';
  if (value >= 1000) return `${(value / 1000).toFixed(value >= 10_000 ? 0 : 1)}k`;
  return String(value);
}

function formatDate(value?: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' }).format(date);
}

function getAuthorName(model: CommunityModel): string {
  return model.author?.name || model.authorName || 'InnoStudio 用户';
}

function AuthorLine({ model, showDate = true }: { model: CommunityModel; showDate?: boolean }) {
  const author = model.author;
  return (
    <div className="community-author-line">
      {author?.avatarUrl ? (
        <img src={author.avatarUrl} alt="" className="h-5 w-5 rounded-full object-cover" />
      ) : (
        <span
          className="flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-semibold"
          style={{ backgroundColor: 'var(--bg-tertiary)', color: 'var(--accent-primary)' }}
        >
          {getAuthorName(model).slice(0, 1).toUpperCase()}
        </span>
      )}
      <span className="truncate text-xs">{getAuthorName(model)}</span>
      {showDate && (model.updatedAt || model.createdAt) ? (
        <span className="shrink-0 text-[11px]">
          · {formatDate(model.updatedAt || model.createdAt)}
        </span>
      ) : null}
    </div>
  );
}

function ModelCard({
  model,
  onOpen,
}: {
  model: CommunityModel;
  onOpen: (model: CommunityModel) => void;
}) {
  return (
    <Button
      type="button"
      variant="toolbar"
      onClick={() => onOpen(model)}
      className="community-model-card group h-auto w-full min-w-0 flex-col items-stretch justify-start overflow-hidden rounded-xl p-0 text-left"
      aria-label={`查看 ${model.title}`}
    >
      <ModelThumbnail model={model} />
      <div className="community-card-copy">
        <div className="community-card-title">
          <span>{model.title}</span>
          {model.origin === 'official' ? (
            <span className="community-official-badge">官方示例</span>
          ) : null}
          {model.featured ? <span className="community-featured-badge">精选</span> : null}
          {model.category ? (
            <span className="community-card-category">{model.category}</span>
          ) : null}
        </div>
        <div className="community-card-meta">
          <AuthorLine model={model} showDate={false} />
          <span
            className="community-card-stats"
            aria-label={`${model.stats?.likes ?? 0} 次喜欢，${model.stats?.forks ?? 0} 次复制`}
          >
            <span>
              <TbHeart size={12} aria-hidden /> {formatCount(model.stats?.likes)}
            </span>
            <span>
              <TbCopy size={12} aria-hidden /> {formatCount(model.stats?.forks)}
            </span>
          </span>
        </div>
      </div>
    </Button>
  );
}

function Section({
  title,
  eyebrow,
  models,
  onOpen,
}: {
  title: string;
  eyebrow?: string;
  models: CommunityModel[];
  onOpen: (model: CommunityModel) => void;
}) {
  if (models.length === 0) return null;
  return (
    <section className="community-catalog-section" aria-label={title}>
      <div className="community-section-heading">
        <div>
          {eyebrow ? (
            <div
              className="text-[10px] font-semibold uppercase tracking-[0.16em]"
              style={{ color: 'var(--accent-primary)' }}
            >
              {eyebrow}
            </div>
          ) : null}
          <h2
            className="mt-1 text-xl font-semibold tracking-tight"
            style={{ color: 'var(--text-primary)' }}
          >
            {title}
          </h2>
        </div>
        <span className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
          {models.length} 个模型
        </span>
      </div>
      <div className="community-model-grid" data-testid="community-model-grid">
        {models.map((model) => (
          <ModelCard key={String(model.id)} model={model} onOpen={onOpen} />
        ))}
      </div>
    </section>
  );
}

interface CommunityHomeProps {
  onOpen: (model: CommunityModel) => void;
  browse: BrowseState;
  setBrowse: Dispatch<SetStateAction<BrowseState>>;
}

function CommunityHome({ onOpen, browse, setBrowse }: CommunityHomeProps) {
  const { query, submittedQuery, sort, page, library } = browse;
  const isPublicLibrary = library === 'discover' || library === 'all';
  const session = useAuthSession();
  const [total, setTotal] = useState(0);
  const scrollContainer = useRef<HTMLDivElement>(null);
  const [models, setModels] = useState<CommunityModel[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    if (!isPublicLibrary) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    if (scrollContainer.current) scrollContainer.current.scrollTop = 0;
    let request = 0;
    let refreshing = false;
    const refresh = (foreground: boolean) => {
      if (refreshing && !foreground) return;
      refreshing = true;
      const generation = ++request;
      void listCommunityModels({ q: submittedQuery, sort, page, pageSize: PAGE_SIZE })
        .then((result) => {
          if (cancelled || generation !== request) return;
          const count = result.total ?? result.items.length;
          const lastPage = Math.max(1, Math.ceil(count / PAGE_SIZE));
          if (page > lastPage) {
            setBrowse((current) => ({ ...current, page: lastPage }));
            return;
          }
          setModels(result.items);
          setTotal(count);
          setError(null);
        })
        .catch((reason) => {
          if (!cancelled && generation === request && foreground)
            setError(reason instanceof Error ? reason.message : '社区暂时无法加载');
        })
        .finally(() => {
          if (!cancelled && generation === request) {
            refreshing = false;
            setLoading(false);
          }
        });
    };
    refresh(true);
    const refreshVisible = () => {
      if (!document.hidden) refresh(false);
    };
    const liveDiscovery =
      library === 'discover' && sort === 'featured' && !submittedQuery && page === 1;
    const timer = liveDiscovery ? setInterval(refreshVisible, 60_000) : undefined;
    if (liveDiscovery) {
      window.addEventListener('focus', refreshVisible);
      document.addEventListener('visibilitychange', refreshVisible);
    }
    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener('focus', refreshVisible);
      document.removeEventListener('visibilitychange', refreshVisible);
    };
  }, [isPublicLibrary, library, page, reloadToken, setBrowse, sort, submittedQuery]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const submitSearch = (event: React.FormEvent) => {
    event.preventDefault();
    setBrowse((current) => ({ ...current, submittedQuery: query.trim(), page: 1 }));
  };

  return (
    <CommunityLayout
      active={library}
      scrollRef={scrollContainer}
      query={query}
      onQuery={(value) => setBrowse((current) => ({ ...current, query: value }))}
      onSearch={submitSearch}
      onSelect={(value) =>
        setBrowse((current) => ({
          ...current,
          library: value,
          sort: value === 'all' ? 'latest' : value === 'discover' ? 'featured' : current.sort,
          page: 1,
          query: '',
          submittedQuery: '',
        }))
      }
    >
      <main className="community-home-content">
        {!isPublicLibrary ? (
          <CommunityAccountPanel
            key={`${library}:${session?.user.userId ?? 'anonymous'}`}
            library={library}
            query={submittedQuery}
            ownerId={session?.user.userId ?? null}
            onOpen={onOpen}
          />
        ) : (
          <>
            <div
              className="community-discovery-tabs flex items-center justify-between gap-3"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center gap-1">
                {(
                  [
                    ['featured', '推荐'],
                    ['popular', '热门'],
                    ['latest', '最新'],
                  ] as const
                ).map(([value, label]) => (
                  <Button
                    key={value}
                    type="button"
                    variant="secondary"
                    isActive={sort === value}
                    onClick={() => setBrowse((current) => ({ ...current, sort: value, page: 1 }))}
                    aria-pressed={sort === value}
                    className="rounded-lg px-3 py-1.5 text-xs font-medium"
                    style={{
                      color: sort === value ? 'var(--text-primary)' : 'var(--text-tertiary)',
                    }}
                  >
                    {label}
                  </Button>
                ))}
              </div>
              <span className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
                {!loading && !error ? `${total} 个公开模型` : ''}
              </span>
            </div>

            {library === 'discover' && sort === 'featured' && !submittedQuery && page === 1 ? (
              <CommunityIntroHero models={models} onOpen={onOpen} />
            ) : null}

            {loading ? (
              <div className="community-loading" aria-busy="true">
                <span role="status" className="community-loading-label">
                  正在加载社区…
                </span>
                <div className="community-skeleton-grid" aria-hidden="true">
                  {Array.from({ length: 4 }, (_, index) => (
                    <div className="community-skeleton-card" key={index}>
                      <div />
                      <span />
                      <span />
                    </div>
                  ))}
                </div>
              </div>
            ) : error ? (
              <div className="flex min-h-64 flex-col items-center justify-center gap-3 text-center">
                <Text variant="body" color="secondary">
                  {error}
                </Text>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setReloadToken((value) => value + 1)}
                >
                  <TbRefresh size={14} /> 重试
                </Button>
              </div>
            ) : models.length === 0 ? (
              <div
                className="flex min-h-64 flex-col items-center justify-center gap-3 rounded-xl border border-dashed text-center"
                style={{ borderColor: 'var(--border-primary)' }}
              >
                <TbBox size={32} style={{ color: 'var(--text-tertiary)' }} />
                <Text variant="body" color="secondary">
                  还没有找到匹配的公开模型
                </Text>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setBrowse((current) => ({
                      ...current,
                      query: '',
                      submittedQuery: '',
                      page: 1,
                    }));
                  }}
                >
                  清除筛选
                </Button>
              </div>
            ) : (
              <div className="space-y-7">
                <Section title={SORT_LABELS[sort]} models={models} onOpen={onOpen} />
                {totalPages > 1 ? (
                  <nav aria-label="社区模型分页" className="flex items-center justify-center gap-4">
                    <Button
                      size="sm"
                      disabled={page <= 1}
                      onClick={() => setBrowse((current) => ({ ...current, page: page - 1 }))}
                    >
                      上一页
                    </Button>
                    <span className="text-xs" aria-live="polite">
                      第 {page} / {totalPages} 页
                    </span>
                    <Button
                      size="sm"
                      disabled={page >= totalPages}
                      onClick={() => setBrowse((current) => ({ ...current, page: page + 1 }))}
                    >
                      下一页
                    </Button>
                  </nav>
                ) : null}
              </div>
            )}
          </>
        )}
      </main>
    </CommunityLayout>
  );
}

function CommunityDetail({
  model,
  onManage,
  onBack,
  onOpen,
  onModelOpen,
  browse,
  setBrowse,
}: {
  model: CommunityModelDetail;
  onManage: () => void;
  onBack: () => void;
  onOpen: () => void;
  onModelOpen: (model: CommunityModel) => void;
  browse: BrowseState;
  setBrowse: Dispatch<SetStateAction<BrowseState>>;
}) {
  const [recommended, setRecommended] = useState<CommunityModel[]>([]);
  useEffect(() => {
    let cancelled = false;
    void listCommunityModels({ sort: 'popular', page: 1, pageSize: 8 })
      .then((result) => {
        if (!cancelled)
          setRecommended(
            result.items.filter((item) => String(item.id) !== String(model.id)).slice(0, 6)
          );
      })
      .catch(() => {
        /* Discovery remains available from the sidebar. */
      });
    return () => {
      cancelled = true;
    };
  }, [model.id]);
  const ownerId = useAuthSession()?.user.userId ?? null;
  const [isForking, setIsForking] = useState(false);
  const [forkError, setForkError] = useState('');
  const [shareOpen, setShareOpen] = useState(false);
  const forkOperation = useRef<symbol | null>(null);
  useEffect(() => {
    forkOperation.current = null;
    setIsForking(false);
    setForkError('');
    return () => {
      forkOperation.current = null;
    };
  }, [model.id, ownerId]);
  const fork = async () => {
    if (forkOperation.current) return;
    const operation = Symbol('community-open');
    forkOperation.current = operation;
    setIsForking(true);
    setForkError('');
    try {
      await forkCommunityModelToWorkspace(String(model.slug || model.id));
      if (
        forkOperation.current !== operation ||
        (getAuthSession()?.user.userId ?? null) !== ownerId
      )
        return;
      notifySuccess('模型已复制到你的工作台');
      onOpen();
    } catch (reason) {
      if (
        forkOperation.current !== operation ||
        (getAuthSession()?.user.userId ?? null) !== ownerId
      )
        return;
      setForkError(reason instanceof Error ? reason.message : '复制模型失败，请稍后重试');
      notifyError({
        operation: 'community-fork',
        error: reason,
        fallbackMessage: '复制模型失败，请稍后重试',
      });
    } finally {
      if (forkOperation.current === operation) {
        forkOperation.current = null;
        setIsForking(false);
      }
    }
  };
  return (
    <CommunityLayout
      active={browse.library}
      query={browse.query}
      onQuery={(query) => setBrowse((current) => ({ ...current, query }))}
      onSearch={(event) => {
        event.preventDefault();
        setBrowse((current) => ({
          ...current,
          library: 'all',
          submittedQuery: current.query.trim(),
          page: 1,
        }));
        onBack();
      }}
      onSelect={(library) => {
        setBrowse((current) => ({
          ...current,
          library,
          query: '',
          submittedQuery: '',
          page: 1,
          sort: library === 'all' ? 'latest' : 'featured',
        }));
        onBack();
      }}
    >
      <main className="community-detail-content" data-testid="community-detail-content">
        <Button variant="ghost" size="sm" onClick={onBack} className="community-detail-back">
          <TbArrowLeft size={16} />
          返回社区
        </Button>
        <div className="community-detail-heading">
          <div>
            <h1>{model.title}</h1>
            <AuthorLine model={model} />
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setShareOpen(true)}
            className="community-heading-share"
            aria-label="分享模型"
          >
            <TbShare3 size={16} aria-hidden /> <span>分享模型</span>
          </Button>
        </div>
        <div className="community-detail-grid">
          <div className="community-detail-main">
            <CommunityModelGallery
              model={model}
              onOpenInStudio={() => void fork()}
              onShare={() => setShareOpen(true)}
              isOpening={isForking}
              openError={forkError}
            />
            <section className="community-description" aria-label="模型介绍">
              <h2>设计介绍</h2>
              <p>
                {model.description ||
                  '作者还没有添加模型介绍。可以先旋转预览，查看模型的结构与细节。'}
              </p>
              {model.introductionImages?.length ? (
                <div className="community-introduction-gallery" aria-label="介绍图片">
                  {model.introductionImages.map((url, index) => (
                    <a
                      key={`${index}:${url}`}
                      href={url}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`查看介绍图片 ${index + 1}`}
                    >
                      <img
                        src={url}
                        alt={`${model.title} · 介绍图片 ${index + 1}`}
                        loading="lazy"
                      />
                    </a>
                  ))}
                </div>
              ) : null}
              {model.tags?.length ? (
                <div className="community-detail-tags">
                  {model.tags.map((tag) => (
                    <span key={tag}>#{tag}</span>
                  ))}
                </div>
              ) : null}
            </section>
          </div>
          <aside className="community-detail-sidebar">
            <section className="community-action-card">
              <div className="community-action-card-heading">
                <div>
                  <p>把灵感，带回工作台</p>
                  <h2>模型文件</h2>
                </div>
              </div>
              <div className="community-snapshot-file">
                <TbBox size={28} />
                <div>
                  <strong>
                    {(model.renderTarget?.split('/').pop() || model.title).replace(/\.scad$/i, '')}
                  </strong>
                  <span>完整项目 · 支持继续编辑</span>
                </div>
                <span className="community-snapshot-badge">
                  v{model.revision ?? model.version ?? 1}
                </span>
              </div>
              <Button
                variant="primary"
                size="lg"
                className="community-detail-copy"
                onClick={() => void fork()}
                disabled={isForking}
              >
                {isForking ? (
                  <TbLoader2 className="animate-spin" size={17} />
                ) : (
                  <TbArrowUpRight size={17} aria-hidden />
                )}
                {isForking ? '正在打开…' : '在你的 InnoStudio 中打开'}
              </Button>
              <p className="community-copy-note">打开时创建独立副本，保留作者的原始设计。</p>
              <div className="community-detail-interactions">
                <CommunityModelActions model={model} />
                <div className="community-share-row">
                  <Button size="sm" variant="ghost" onClick={() => setShareOpen(true)}>
                    <TbShare3 size={16} />
                    分享
                  </Button>
                </div>
              </div>
              <div className="community-detail-stats">
                <span>
                  <TbCopy size={14} />
                  {formatCount(model.stats?.forks)} 次复制
                </span>
                <span>
                  <TbEye size={14} />
                  {formatCount(model.stats?.views)} 次浏览
                </span>
                {ownerId && String(model.author?.id ?? '') === ownerId ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="community-manage-publication"
                    title="修改信息或管理发布状态"
                    onClick={onManage}
                  >
                    管理发布
                  </Button>
                ) : null}
              </div>
              {forkError ? (
                <p role="alert" className="community-inline-error">
                  {forkError}
                </p>
              ) : null}
            </section>
            <section className="community-model-information">
              <h2>关于这份设计</h2>
              <dl>
                <div>
                  <dt>作者</dt>
                  <dd>{getAuthorName(model)}</dd>
                </div>
                <div>
                  <dt>发布版本</dt>
                  <dd>v{model.revision ?? model.version ?? 1}</dd>
                </div>
                {model.createdAt ? (
                  <div>
                    <dt>发布时间</dt>
                    <dd>{formatDate(model.createdAt)}</dd>
                  </div>
                ) : null}
                {model.category ? (
                  <div>
                    <dt>分类</dt>
                    <dd>{model.category}</dd>
                  </div>
                ) : null}
              </dl>
              <p>复制会创建独立的私有项目。你可以继续编辑，原作者的发布快照不会改变。</p>
            </section>
          </aside>
        </div>
        {recommended.length ? (
          <div className="community-related-models" data-testid="community-related-models">
            <Section title="继续发现" models={recommended} onOpen={onModelOpen} />
          </div>
        ) : null}
      </main>
      <CommunityShareDialog
        model={model}
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        immersive={new URLSearchParams(window.location.search).get('view') === 'showcase'}
      />
    </CommunityLayout>
  );
}

export function CommunityPage() {
  const [config, setConfig] = useState(DEFAULT_COMMUNITY_SITE_CONFIG);
  useEffect(() => {
    let cancelled = false;
    void getCommunitySiteConfig()
      .then((value) => {
        if (!cancelled) setConfig(value);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  return (
    <CommunitySiteConfigContext.Provider value={config}>
      <CommunityPageContent />
    </CommunitySiteConfigContext.Provider>
  );
}

function CommunityPageContent() {
  const session = useAuthSession();
  const ownerId = session?.user.userId ?? null;
  const [path, setPath] = useState(() => window.location.pathname);
  const [detail, setDetail] = useState<CommunityModelDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailSlug, setDetailSlug] = useState<string | null>(null);
  const [detailRetry, setDetailRetry] = useState(0);
  const [browse, setBrowse] = useState<BrowseState>(INITIAL_BROWSE_STATE);

  useEffect(() => {
    const onPopState = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const manageMatch = /^\/community\/models\/(\d+)\/manage\/?$/.exec(path);
  const modelRoute = !manageMatch && path.startsWith('/community/models/');
  let slug: string | null = null;
  if (modelRoute) {
    try {
      slug = decodeURIComponent(path.slice('/community/models/'.length).replace(/\/$/, ''));
    } catch {
      // A malformed shared URL should remain a recoverable community page.
    }
  }
  useEffect(() => {
    if (!slug) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    setDetail(null);
    setDetailSlug(slug);
    setDetailError(null);
    void getCommunityModel(slug)
      .then((item) => {
        if (!cancelled) setDetail(item);
      })
      .catch((reason) => {
        if (!cancelled)
          setDetailError(reason instanceof Error ? reason.message : '模型详情加载失败');
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [detailRetry, slug]);

  const go = (nextPath: string) => {
    window.history.pushState({}, '', nextPath);
    setPath(nextPath);
  };
  const back = () => go('/community');
  const openEditor = () => {
    window.location.assign('/');
  };

  if (manageMatch) {
    const returnToMine = () => {
      setBrowse({ ...INITIAL_BROWSE_STATE, library: 'my' });
      back();
    };
    return (
      <CommunityLayout
        active="my"
        query={browse.query}
        onQuery={(query) => setBrowse((current) => ({ ...current, query }))}
        onSearch={(event) => {
          event.preventDefault();
          setBrowse((current) => ({
            ...current,
            library: 'all',
            submittedQuery: current.query.trim(),
            page: 1,
          }));
          back();
        }}
        onSelect={(library) => {
          setBrowse({ ...INITIAL_BROWSE_STATE, library });
          back();
        }}
      >
        <CommunityPublicationDetail
          key={`${manageMatch[1]}:${ownerId}`}
          modelId={manageMatch[1]}
          ownerId={ownerId}
          onBack={returnToMine}
          onPublic={(model) =>
            go(`/community/models/${encodeURIComponent(model.slug || String(model.id))}`)
          }
        />
      </CommunityLayout>
    );
  }

  if (modelRoute) {
    if (slug && (detailLoading || detailSlug !== slug))
      return (
        <div
          className="flex min-h-screen items-center justify-center"
          style={{ backgroundColor: 'var(--bg-primary)', color: 'var(--text-secondary)' }}
        >
          <TbLoader2 className="animate-spin" size={20} />
        </div>
      );
    if (!slug || detailError || !detail)
      return (
        <div
          className="flex min-h-screen flex-col items-center justify-center gap-4"
          style={{ backgroundColor: 'var(--bg-primary)', color: 'var(--text-primary)' }}
        >
          <Text variant="body" color="secondary">
            {!slug ? '模型链接无效，请返回社区重新选择。' : detailError || '找不到这个社区模型'}
          </Text>
          {slug ? (
            <Button variant="secondary" onClick={() => setDetailRetry((value) => value + 1)}>
              重试加载
            </Button>
          ) : null}
          <Button variant="secondary" onClick={back}>
            <TbArrowLeft size={15} /> 返回社区
          </Button>
        </div>
      );
    return (
      <CommunityDetail
        key={path}
        model={detail}
        onManage={() => go(`/community/models/${detail.id}/manage`)}
        onBack={back}
        onOpen={openEditor}
        browse={browse}
        setBrowse={setBrowse}
        onModelOpen={(model) =>
          go(`/community/models/${encodeURIComponent(model.slug || String(model.id))}`)
        }
      />
    );
  }
  return (
    <CommunityHome
      key={path}
      browse={browse}
      setBrowse={setBrowse}
      onOpen={(model) =>
        go(
          browse.library === 'my'
            ? `/community/models/${model.id}/manage`
            : `/community/models/${encodeURIComponent(model.slug || String(model.id))}`
        )
      }
    />
  );
}
