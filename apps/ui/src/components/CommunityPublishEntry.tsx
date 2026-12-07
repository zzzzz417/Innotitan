import { useCallback, useEffect, useRef, useState } from 'react';
import {
  TbArrowRight,
  TbBox,
  TbCheck,
  TbLoader2,
  TbPlus,
  TbRefresh,
  TbSearch,
} from 'react-icons/tb';
import { useAuthSession, getAuthSession } from '../stores/authStore';
import { listMyProjects, getProjectContent } from '../services/cloudProjectService';
import { buildCommunityPublicationSnapshot } from '../services/communityPublication';
import { getCommunityProjectThumbnails } from '../services/communityProjectThumbnails';
import type { CloudProjectContent, CloudProjectListItem } from '../types/cloudProject';
import { CommunityDialog } from './CommunityDialog';
import { CommunityPublishDialog } from './CommunityPublishDialog';
import { LoginButton } from './LoginButton';
import { Button, Input, Text } from './ui';

export const COMMUNITY_PUBLICATION_CREATED_EVENT = 'innocad-community-publication-created';

function ProjectPicker({
  open,
  onClose,
  ownerId,
}: {
  open: boolean;
  onClose: () => void;
  ownerId: string | null;
}) {
  const [projects, setProjects] = useState<CloudProjectListItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [project, setProject] = useState<CloudProjectContent | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [retry, setRetry] = useState(0);
  const [submitted, setSubmitted] = useState(false);
  const [thumbnails, setThumbnails] = useState<Record<number, string>>({});
  const operation = useRef(0);
  const invalidate = useCallback(() => {
    operation.current++;
  }, []);
  useEffect(() => {
    const request = ++operation.current;
    setProject(null);
    setSelected(null);
    setSubmitted(false);
    setQuery('');
    setError('');
    setProjects([]);
    setThumbnails({});
    if (!open || !ownerId) return;
    setLoading(true);
    void listMyProjects()
      .then((items) => {
        if (request === operation.current && getAuthSession()?.user.userId === ownerId) {
          setProjects(items);
          void getCommunityProjectThumbnails(items, ownerId)
            .then((images) => {
              if (request === operation.current && getAuthSession()?.user.userId === ownerId)
                setThumbnails(images);
            })
            .catch(() => {
              /* The model picker remains usable without local images. */
            });
        }
      })
      .catch((reason) => {
        if (request === operation.current)
          setError(reason instanceof Error ? reason.message : '项目暂时无法加载');
      })
      .finally(() => {
        if (request === operation.current) setLoading(false);
      });
    return invalidate;
  }, [open, ownerId, retry, invalidate]);
  const choose = async (id: number) => {
    if (loading || getAuthSession()?.user.userId !== ownerId) return;
    const request = ++operation.current;
    setSelected(id);
    setLoading(true);
    setError('');
    try {
      const content = await getProjectContent(id);
      if (request !== operation.current || getAuthSession()?.user.userId !== ownerId) return;
      setProject(content);
    } catch (reason) {
      if (request === operation.current)
        setError(reason instanceof Error ? reason.message : '无法读取项目，请重试');
    } finally {
      if (request === operation.current) setLoading(false);
    }
  };
  if (project && open) {
    const files =
      project.files && Object.keys(project.files).length
        ? project.files
        : { 'model.scad': project.sourceCode };
    const target =
      project.renderTarget || (Object.keys(files).length === 1 ? Object.keys(files)[0] : null);
    const snapshot = buildCommunityPublicationSnapshot(
      Object.fromEntries(Object.entries(files).map(([path, content]) => [path, { content }])),
      target
    );
    // Confirm and publish the exact version just read. Passing projectId would make the
    // server re-read a newer autosave instead of preserving this selected snapshot.
    return (
      <CommunityPublishDialog
        isOpen
        onClose={() => {
          setProject(null);
          onClose();
        }}
        onBack={() => {
          setProject(null);
          setSelected(null);
        }}
        title={project.projectName}
        sourceCode={snapshot.sourceCode}
        files={snapshot.files}
        renderTarget={snapshot.renderTarget}
        snapshotError={snapshot.error}
        projectId={null}
        onPublished={() => {
          setProject(null);
          setSubmitted(true);
          if (ownerId && getAuthSession()?.user.userId === ownerId) {
            window.dispatchEvent(
              new CustomEvent(COMMUNITY_PUBLICATION_CREATED_EVENT, { detail: { ownerId } })
            );
          }
        }}
      />
    );
  }
  const filtered = projects.filter((item) =>
    `${item.projectName} ${item.description}`
      .toLocaleLowerCase()
      .includes(query.trim().toLocaleLowerCase())
  );
  return (
    <CommunityDialog
      open={open}
      onClose={onClose}
      title={submitted ? '已提交审核' : '添加模型'}
      className={ownerId && !submitted ? 'community-project-picker' : ''}
    >
      <div className="community-dialog-body">
        {submitted ? (
          <>
            <TbCheck size={32} />
            <Text variant="body">
              审核通过后，模型会出现在社区。你可以在「我的发布」中查看状态。
            </Text>
            <Button variant="primary" onClick={onClose}>
              完成
            </Button>
          </>
        ) : !ownerId ? (
          <>
            <Text variant="body">登录后，选择你的模型发布到社区。</Text>
            <LoginButton />
          </>
        ) : (
          <>
            <div className="community-project-toolbar">
              <div className="community-project-library-heading">
                <h3>工作台模型库</h3>
                <span>{projects.length} 个模型</span>
              </div>
              <div className="community-project-search">
                <TbSearch size={18} aria-hidden />
                <Input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="搜索模型名称或简介"
                  aria-label="搜索我的项目"
                />
              </div>
            </div>
            <div className="community-project-scroll">
              {error && (
                <div role="alert">
                  {error}
                  <Button variant="ghost" onClick={() => setRetry((value) => value + 1)}>
                    <TbRefresh size={15} />
                    重新加载
                  </Button>
                </div>
              )}
              {loading && <span role="status">{selected ? '正在读取模型…' : '正在加载项目…'}</span>}
              <div className="community-project-options" aria-label="我的工作台模型">
                {filtered.map((item) => (
                  <button
                    type="button"
                    key={item.id}
                    className={`community-project-option${selected === item.id ? ' is-selected' : ''}`}
                    disabled={loading}
                    onClick={() => void choose(item.id)}
                  >
                    <span className="community-project-photo">
                      {thumbnails[item.id] ? (
                        <img
                          src={thumbnails[item.id]}
                          alt=""
                          loading="lazy"
                          onError={() =>
                            setThumbnails((current) => {
                              const next = { ...current };
                              delete next[item.id];
                              return next;
                            })
                          }
                        />
                      ) : (
                        <TbBox size={42} strokeWidth={1.15} aria-hidden />
                      )}
                      <span className="community-project-filetype">SCAD</span>
                      {selected === item.id && loading ? (
                        <span className="community-project-loading">
                          <TbLoader2 className="animate-spin" size={24} />
                        </span>
                      ) : (
                        <span className="community-project-select">
                          <TbArrowRight size={18} />
                        </span>
                      )}
                    </span>
                    <span className="community-project-caption">
                      <strong>{item.projectName}</strong>
                      <small>
                        v{item.version} · {new Date(item.updatedAt).toLocaleDateString('zh-CN')}{' '}
                        更新
                      </small>
                    </span>
                  </button>
                ))}
              </div>
              {!loading && !error && !filtered.length && (
                <Text variant="body">
                  {projects.length
                    ? '没有找到匹配的项目。'
                    : '还没有云端项目。完成建模并保存后，就可以在这里发布。'}
                </Text>
              )}
            </div>
            <div className="community-project-footer">
              <a href="/" className="community-dialog-link">
                在 InnoStudio 中创作
                <TbArrowRight size={16} />
              </a>
            </div>
          </>
        )}
      </div>
    </CommunityDialog>
  );
}

export function CommunityPublishEntry() {
  const session = useAuthSession();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        className="community-publish-entry"
        aria-label="添加模型"
        onClick={() => setOpen(true)}
      >
        <TbPlus size={20} />
        <span>添加模型</span>
      </Button>
      <ProjectPicker
        key={session?.user.userId ?? 'anonymous'}
        ownerId={session?.user.userId ?? null}
        open={open}
        onClose={() => setOpen(false)}
      />
    </>
  );
}
