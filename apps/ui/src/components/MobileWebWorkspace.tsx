import {
  cloneElement,
  isValidElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  TbEye,
  TbMenu2,
  TbMessageCircle,
  TbRefresh,
  TbSettings,
  TbUpload,
  TbUsers,
} from 'react-icons/tb';
import type { WorkspaceState } from '../contexts/WorkspaceContext';
import { WorkspaceProvider } from '../contexts/WorkspaceContext';
import { useMobileVisualViewport } from '../hooks/useMobileVisualViewport';
import { useMobileWebBackLayer } from '../hooks/useMobileWebBackNavigation';
import { t } from '../i18n';
import { useProjectDisplayName } from '../stores/projectMetadataStore';
import { shouldUseMobileBrandSymbol } from '../utils/mobileHeaderLayout';
import { BrandLogo } from './BrandLogo';
import { MobileParameterSheet } from './MobileParameterSheet';
import {
  WorkspaceAiConversationContent,
  WorkspaceEditorContent,
  WorkspacePreviewContent,
} from './panels/PanelComponents';
import { MobileProjectDrawer, type MobileProjectItem } from './MobileProjectDrawer';
import { Button, IconButton } from './ui';

interface MobileWebWorkspaceProps {
  workspace: WorkspaceState;
  projects: MobileProjectItem[];
  activeProjectPath: string;
  previewAvailable: boolean;
  isRendering: boolean;
  renderReady: boolean;
  onCreateProject: () => Promise<string>;
  onSelectProject: (path: string) => void;
  onDeleteProject: (id: string, path: string) => void | Promise<void>;
  onManualRender: () => void;
  onReloadPage: () => void;
  onOpenSettings: () => void;
  onOpenCommunity?: () => void;
  onPublishCommunity?: () => void;
  accountControl: ReactNode;
  cloudControl?: ReactNode;
  announcementControl: ReactElement<{ onOpen?: () => void }>;
}

/**
 * Phone-only Web workspace. This deliberately does not render Dockview or the desktop toolbar;
 * mobile users move through one focused surface at a time: projects, conversation, preview, and
 * the optional Developer Mode editor.
 */
export function MobileWebWorkspace({
  workspace,
  projects,
  activeProjectPath,
  previewAvailable,
  isRendering,
  renderReady,
  onCreateProject,
  onSelectProject,
  onDeleteProject,
  onManualRender,
  onReloadPage,
  onOpenSettings,
  onOpenCommunity,
  onPublishCommunity,
  accountControl,
  cloudControl,
  announcementControl,
}: MobileWebWorkspaceProps) {
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [view, setView] = useState<'chat' | 'preview' | 'editor'>('chat');
  const [useSymbolLogo, setUseSymbolLogo] = useState(false);
  const projectTriggerRef = useRef<HTMLButtonElement>(null);
  const fullBrandProbeRef = useRef<HTMLSpanElement>(null);
  const projectContextRef = useRef<HTMLDivElement>(null);
  const visualViewportStyle = useMobileVisualViewport();
  const activeProject = projects.find((project) => project.path === activeProjectPath);
  const activeProjectName = useProjectDisplayName(
    activeProject?.id ?? null,
    activeProject?.path ?? activeProjectPath
  );
  const editorAvailable =
    workspace.settings.debug.developerModeEnabled && workspace.settings.debug.editorEnabled;

  const closeProjects = useCallback(() => setProjectsOpen(false), []);

  const handleSelectProject = useCallback(
    (path: string) => {
      onSelectProject(path);
      setProjectsOpen(false);
      setView('chat');
    },
    [onSelectProject]
  );

  const handleCreateProject = useCallback(async () => {
    await onCreateProject();
    setProjectsOpen(false);
    setView('chat');
  }, [onCreateProject]);

  const handleOpenPreview = useCallback(() => {
    setView('preview');
    if (!previewAvailable && !isRendering && renderReady) {
      onManualRender();
    }
  }, [isRendering, onManualRender, previewAvailable, renderReady]);

  const handleOpenEditor = useCallback(() => {
    if (editorAvailable) setView('editor');
  }, [editorAvailable]);

  const handleOpenConversation = useCallback(() => setView('chat'), []);

  useMobileWebBackLayer(view !== 'chat', handleOpenConversation);
  useMobileWebBackLayer(projectsOpen, closeProjects);

  const mobileWorkspace = useMemo<WorkspaceState>(
    () => ({
      ...workspace,
      onOpenEditorPanel: handleOpenEditor,
      onOpenEditorFromAi: handleOpenEditor,
      onOpenAiConversation: handleOpenConversation,
    }),
    [handleOpenConversation, handleOpenEditor, workspace]
  );

  useEffect(() => {
    if (view === 'editor' && !editorAvailable) setView('chat');
  }, [editorAvailable, view]);

  useLayoutEffect(() => {
    let active = true;
    const updateBrandMode = () => {
      const fullBrandProbe = fullBrandProbeRef.current;
      const projectContext = projectContextRef.current;
      if (!active || !fullBrandProbe || !projectContext) return;

      const fullBrandBounds = fullBrandProbe.getBoundingClientRect();
      const projectContextBounds = projectContext.getBoundingClientRect();
      if (fullBrandBounds.width <= 0 || projectContextBounds.width <= 0) return;

      const shouldUseSymbol = shouldUseMobileBrandSymbol(fullBrandBounds, projectContextBounds);
      setUseSymbolLogo((current) => (current === shouldUseSymbol ? current : shouldUseSymbol));
    };

    updateBrandMode();

    const resizeObserver =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateBrandMode);
    if (resizeObserver) {
      if (fullBrandProbeRef.current) resizeObserver.observe(fullBrandProbeRef.current);
      if (projectContextRef.current) resizeObserver.observe(projectContextRef.current);
    }
    window.addEventListener('resize', updateBrandMode);
    void document.fonts?.ready.then(updateBrandMode);

    return () => {
      active = false;
      resizeObserver?.disconnect();
      window.removeEventListener('resize', updateBrandMode);
    };
  }, [activeProjectName]);

  const mobileAccountControl = isValidElement<{
    mobileDrawerMode?: boolean;
    onOpenAccount?: () => void;
  }>(accountControl)
    ? cloneElement(accountControl, {
        mobileDrawerMode: true,
        onOpenAccount: closeProjects,
      })
    : accountControl;

  return (
    <div className="mobile-web-workspace" style={visualViewportStyle}>
      <header
        className="app-header glass-header mobile-conversation-header absolute inset-x-0 top-0 z-30 flex items-center gap-1.5"
        style={{ borderBottom: '1px solid var(--border-subtle)' }}
      >
        <IconButton
          ref={projectTriggerRef}
          type="button"
          size="md"
          variant="default"
          className="mobile-conversation-header__menu-trigger"
          onClick={() => setProjectsOpen(true)}
          aria-label={t('mobileWorkspace.openProjects')}
          aria-haspopup="dialog"
          aria-expanded={projectsOpen}
          data-testid="mobile-projects-button"
        >
          <TbMenu2 size={21} aria-hidden="true" />
        </IconButton>

        <div
          className={`mobile-conversation-header__brand${useSymbolLogo ? ' is-symbol-only' : ''}`}
          data-logo-mode={useSymbolLogo ? 'symbol' : 'wordmark'}
          data-testid="mobile-brand"
        >
          <BrandLogo compact />
          <span
            ref={fullBrandProbeRef}
            className="mobile-conversation-header__brand-fit-probe"
            aria-hidden="true"
          />
        </div>

        <div
          ref={projectContextRef}
          className="mobile-conversation-header__project-context"
          data-testid="mobile-project-context"
          title={activeProjectPath}
        >
          <span
            className="mobile-conversation-header__status-dot"
            data-state={isRendering ? 'rendering' : previewAvailable ? 'rendered' : 'chat'}
            aria-hidden="true"
          />
          <span className="mobile-conversation-header__project-copy">
            <strong>{activeProjectName}</strong>
            <span>
              {isRendering
                ? t('mobileWorkspace.rendering')
                : previewAvailable
                  ? t('mobileWorkspace.rendered')
                  : t('mobileWorkspace.aiConversation')}
            </span>
          </span>
        </div>

        <div className="flex-1" />

        <IconButton
          type="button"
          size="md"
          variant="default"
          className="mobile-conversation-header__refresh"
          aria-label={t('common.refresh')}
          title={t('common.refresh')}
          onClick={onReloadPage}
          data-testid="mobile-refresh-button"
        >
          <TbRefresh size={17} aria-hidden="true" />
        </IconButton>

        <IconButton
          type="button"
          size="md"
          variant="default"
          className="mobile-conversation-header__view-toggle"
          aria-label={
            view !== 'chat'
              ? t('mobileWorkspace.openConversation')
              : t('mobileWorkspace.openPreview')
          }
          onClick={() => (view !== 'chat' ? handleOpenConversation() : handleOpenPreview())}
          data-testid={view !== 'chat' ? 'mobile-chat-button' : 'mobile-preview-button'}
        >
          {view !== 'chat' ? <TbMessageCircle size={16} /> : <TbEye size={16} />}
        </IconButton>
      </header>

      <WorkspaceProvider value={mobileWorkspace}>
        <main className="mobile-conversation-workspace" data-testid="mobile-conversation-workspace">
          {view === 'chat' ? (
            <section className="mobile-conversation-workspace__view" data-testid="mobile-chat-view">
              <WorkspaceAiConversationContent underAppHeader={false} autoFocusComposer={false} />
            </section>
          ) : view === 'editor' && editorAvailable ? (
            <section
              className="mobile-conversation-workspace__view"
              data-testid="mobile-editor-view"
            >
              <WorkspaceEditorContent underAppHeader={false} mobileLayout />
            </section>
          ) : (
            <section
              className="mobile-conversation-workspace__view"
              data-testid="mobile-preview-view"
            >
              <WorkspacePreviewContent underAppHeader={false} />
            </section>
          )}
        </main>
        <MobileParameterSheet />
      </WorkspaceProvider>

      <MobileProjectDrawer
        open={projectsOpen}
        projects={projects}
        activeProjectPath={activeProjectPath}
        returnFocusRef={projectTriggerRef}
        onClose={closeProjects}
        onCreateProject={() => void handleCreateProject()}
        onSelectProject={handleSelectProject}
        onDeleteProject={onDeleteProject}
        footer={
          <div className="mobile-project-drawer__utilities">
            <h3>{t('mobileWorkspace.accountAndSettings')}</h3>
            {onOpenCommunity ? (
              <Button
                type="button"
                variant="secondary"
                size="md"
                className="mobile-project-drawer__settings"
                onClick={() => {
                  setProjectsOpen(false);
                  onOpenCommunity();
                }}
                data-testid="mobile-community-button"
              >
                <TbUsers size={18} aria-hidden="true" />
                <span>模型社区</span>
              </Button>
            ) : null}
            {onPublishCommunity ? (
              <Button
                type="button"
                variant="secondary"
                size="md"
                className="mobile-project-drawer__settings"
                disabled={isRendering || !renderReady}
                onClick={() => {
                  setProjectsOpen(false);
                  onPublishCommunity();
                }}
                data-testid="mobile-community-publish-button"
              >
                <TbUpload size={18} aria-hidden="true" />
                <span>发布当前模型</span>
              </Button>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              size="md"
              className="mobile-project-drawer__settings"
              onClick={() => {
                setProjectsOpen(false);
                onOpenSettings();
              }}
              data-testid="mobile-settings-button"
            >
              <TbSettings size={18} />
              <span>{t('menu.settings')}</span>
            </Button>
            <div className="mobile-project-drawer__utility-controls">
              {cloneElement(announcementControl, { onOpen: closeProjects })}
              {cloudControl}
              {mobileAccountControl}
            </div>
          </div>
        }
      />
    </div>
  );
}
