import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { TbBox, TbCheck, TbFolders, TbPlus, TbTrash, TbX } from 'react-icons/tb';
import { t } from '../i18n';
import { useProjectDisplayName } from '../stores/projectMetadataStore';
import { useWebProjectThumbnail } from './FileTree/useWebProjectThumbnail';
import { Button, IconButton } from './ui';

export interface MobileProjectItem {
  id: string;
  path: string;
}

interface MobileProjectDrawerProps {
  open: boolean;
  projects: MobileProjectItem[];
  activeProjectPath: string | null;
  footer?: ReactNode;
  returnFocusRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onCreateProject: () => void;
  onSelectProject: (path: string) => void;
  onDeleteProject: (id: string, path: string) => void | Promise<void>;
}

function MobileProjectDrawerItem({
  project,
  active,
  generationEnabled,
  onSelectProject,
  onDeleteProject,
}: {
  project: MobileProjectItem;
  active: boolean;
  generationEnabled: boolean;
  onSelectProject: (path: string) => void;
  onDeleteProject: (id: string, path: string) => void | Promise<void>;
}) {
  const [isDeleting, setIsDeleting] = useState(false);
  const displayName = useProjectDisplayName(project.id, project.path);
  const {
    thumbnailSrc,
    isGenerating,
    isRendering,
    isStale,
    status: thumbnailStatus,
    setVisibilityNode,
  } = useWebProjectThumbnail(project.path, {
    active,
    enabled: generationEnabled,
  });
  const thumbnailPending = isGenerating || isRendering;

  const handleDelete = async () => {
    if (isDeleting) return;
    setIsDeleting(true);
    try {
      await onDeleteProject(project.id, project.path);
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div
      ref={setVisibilityNode}
      className="mobile-project-drawer__item-row"
      data-active={active || undefined}
      data-thumbnail-status={thumbnailStatus}
    >
      <Button
        type="button"
        variant="secondary"
        size="md"
        isActive={active}
        className="mobile-project-drawer__item"
        style={{ border: 0, justifyContent: 'flex-start' }}
        data-active={active || undefined}
        data-testid="mobile-project-item"
        aria-current={active ? 'page' : undefined}
        onClick={() => onSelectProject(project.path)}
      >
        <span
          className="mobile-project-drawer__thumbnail"
          data-has-thumbnail={thumbnailSrc ? 'true' : 'false'}
          data-testid={
            thumbnailSrc ? 'mobile-project-thumbnail' : 'mobile-project-thumbnail-placeholder'
          }
          aria-hidden="true"
        >
          {thumbnailSrc ? (
            <img
              src={thumbnailSrc}
              alt=""
              draggable={false}
              style={{ opacity: isStale ? 0.72 : 1 }}
              data-stale={isStale ? 'true' : undefined}
            />
          ) : (
            <>
              <span className="mobile-project-drawer__thumbnail-grid" />
              <TbBox size={21} />
            </>
          )}
          {thumbnailPending ? (
            <span className="mobile-project-drawer__thumbnail-progress animate-pulse" />
          ) : null}
        </span>
        <span className="mobile-project-drawer__item-copy">
          <strong>{displayName}</strong>
        </span>
        {active ? (
          <TbCheck size={19} aria-hidden="true" title={t('mobileWorkspace.currentProject')} />
        ) : null}
      </Button>
      <IconButton
        type="button"
        size="md"
        variant="default"
        className="mobile-project-drawer__delete"
        aria-label={t('mobileWorkspace.deleteProject', { name: displayName })}
        title={t('mobileWorkspace.deleteProject', { name: displayName })}
        data-testid="mobile-project-delete"
        disabled={isDeleting}
        onClick={() => void handleDelete()}
      >
        <TbTrash size={18} aria-hidden="true" />
      </IconButton>
    </div>
  );
}

export function MobileProjectDrawer({
  open,
  projects,
  activeProjectPath,
  footer,
  returnFocusRef,
  onClose,
  onCreateProject,
  onSelectProject,
  onDeleteProject,
}: MobileProjectDrawerProps) {
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;

    const previousOverflow = document.body.style.overflow;
    const returnFocusTarget = returnFocusRef.current;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
      returnFocusTarget?.focus();
    };
  }, [onClose, open, returnFocusRef]);

  return createPortal(
    <div
      className="mobile-project-drawer__backdrop"
      hidden={!open}
      onPointerDown={(event) => {
        if (event.currentTarget === event.target) onClose();
      }}
    >
      <aside
        className="mobile-project-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="mobile-project-drawer-title"
        data-testid="mobile-project-drawer"
      >
        <header className="mobile-project-drawer__header">
          <div className="mobile-project-drawer__heading">
            <TbFolders size={20} aria-hidden="true" />
            <div>
              <h2 id="mobile-project-drawer-title">{t('mobileWorkspace.projects')}</h2>
              <p>{t('mobileWorkspace.chooseProject')}</p>
            </div>
          </div>
          <div className="mobile-project-drawer__header-actions">
            <IconButton
              type="button"
              size="md"
              className="mobile-project-drawer__create"
              onClick={onCreateProject}
              aria-label={t('mobileWorkspace.createProject')}
              title={t('mobileWorkspace.createProject')}
              data-testid="mobile-project-create"
            >
              <TbPlus size={20} />
            </IconButton>
            <IconButton
              ref={closeRef}
              type="button"
              size="md"
              className="mobile-project-drawer__close"
              onClick={onClose}
              aria-label={t('common.close')}
            >
              <TbX size={20} />
            </IconButton>
          </div>
        </header>

        <div className="mobile-project-drawer__list">
          {projects.map((project) => (
            <MobileProjectDrawerItem
              key={project.id}
              project={project}
              active={project.path === activeProjectPath}
              generationEnabled={open}
              onSelectProject={onSelectProject}
              onDeleteProject={onDeleteProject}
            />
          ))}
        </div>

        {footer ? <footer className="mobile-project-drawer__footer">{footer}</footer> : null}
      </aside>
    </div>,
    document.body
  );
}
