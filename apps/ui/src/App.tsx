import { closeProjectTabsBeforeRemoval } from './services/projectPreviewActivation';
import { useState, useEffect, useCallback, useRef, useMemo, type ReactNode } from 'react';
import { DockviewReact } from 'dockview';
import type { DockviewApi, DockviewReadyEvent } from 'dockview';
import 'dockview/dist/styles/dockview.css';
import { ExportDialog } from './components/ExportDialog';
import { ImportModelControl } from './components/ImportModelControl';
import { useStepRepairHandoff } from './hooks/useStepRepairHandoff';
import { ShareDialog } from './components/ShareDialog';
import { ShareBanner } from './components/ShareBanner';
import { AnnouncementCenter } from './components/AnnouncementCenter';
import { WorkspaceMoreActions } from './components/WorkspaceMoreActions';
import type { AiPromptPanelRef } from './components/AiPromptPanel';
import { SettingsDialog, type SettingsSection } from './components/SettingsDialog';
import { MobileSettingsDialog } from './components/MobileSettingsDialog';
import { WelcomeScreen } from './components/WelcomeScreen';
import { CommunityPage } from './components/CommunityPage';
import { CommunityPublishDialog } from './components/CommunityPublishDialog';
import { restoreCommunityWorkspaceHandoff } from './services/communityWorkspace';
import { restoreModelingRecoveryStartup } from './services/modelingRecoveryStartup';
import { buildCommunityPublicationSnapshot } from './services/communityPublication';
import { useCommunityEnabled } from './services/communityAvailability';
import { LoginButton } from './components/LoginButton';
import { UserMenu } from './components/UserMenu';
import { BrandLogo } from './components/BrandLogo';
import { WorkspaceModelStatus } from './components/WorkspaceModelStatus';
import { SaveToCloudButton } from './components/SaveToCloudButton';
import { MobileWorkspaceMenu } from './components/MobileWorkspaceMenu';
import { MobileWebWorkspace } from './components/MobileWebWorkspace';
import { NewUserGuide } from './components/NewUserGuide';
import { getAuthSession, useIsLoggedIn } from './stores/authStore';
import { WebMenuBar } from './components/WebMenuBar';
import { WindowControls } from './components/WindowControls';
import { WorkspaceSidebar } from './components/WorkspaceSidebar';
import { WorkspacePanelControls } from './components/WorkspacePanelControls';
import { restoreWebChatVisibility } from './stores/workspacePanelVisibility';
import { WorkspaceComposerNavigationProvider } from './contexts/WorkspaceComposerNavigationContext';
import { isValidDrop } from './utils/isValidDrop';
import {
  Button,
  IconButton,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from './components/ui';
import {
  panelComponents,
  tabComponents,
  WorkspaceFloatingCustomizer,
  WorkspaceTab,
} from './components/panels/PanelComponents';
import { useTheme } from './contexts/ThemeContext';
import { WorkspaceProvider } from './contexts/WorkspaceContext';
import type { WorkspaceState } from './contexts/WorkspaceContext';
import { useAnalytics, type RenderTrigger } from './analytics/runtime';
import {
  setDockviewApi,
  getDockviewApi,
  addPresetPanels,
  replacePresetPanels,
  saveLayout,
  clearSavedLayout,
  MOBILE_LAYOUT_MEDIA_QUERY,
  openPanel,
  openPanelInGroup,
  type LayoutMode,
} from './stores/layoutStore';
import { useRenderOrchestrator } from './hooks/useRenderOrchestrator';
import { useAiAgent } from './hooks/useAiAgent';
import { usePromptAssist } from './hooks/usePromptAssist';
import { useHistory } from './hooks/useHistory';
import { useMobileLayout } from './hooks/useMobileLayout';
import { useAutoSave } from './hooks/useAutoSave';
import { loadAllAutoSaved, clearLocalStorage, saveToLocalStorage } from './services/localAutoSave';
import { getPlatform, eventBus, type ExportFormat } from './platform';
import {
  notifyDesktopMcpRenderStarted,
  notifyDesktopMcpRenderSettled,
  syncDesktopMcpConfig,
  syncDesktopMcpWindowContext,
} from './services/desktopMcp';
import { recordAiUsagePageView } from './services/aiUsageService';
import { getPreviewSceneStyle } from './services/previewSceneConfig';
import { isShareEnabled } from './services/shareService';
import { openTemplateInEditor } from './services/templateSync';
import { openFileInWindow, openWorkspaceFolderInWindow } from './services/windowOpenService';
import {
  deleteCloudProjectData,
  deleteLocalProjectData,
  getDeleteProjectDialogCopy,
} from './services/projectDeletion';
import {
  activateProjectFile,
  activateProjectPreviewTarget,
  alignPreviewTargetWithActiveProject,
} from './services/projectPreviewActivation';
import { useSettings, loadSettings, updateSetting } from './stores/settingsStore';
import { getSelectedUsableAiProviderConfig } from './stores/aiProviderConfigStore';
import {
  selectActiveRender,
  selectActiveTab,
  selectActiveTabId,
  selectShowWelcome,
  selectTabs,
} from './stores/workspaceSelectors';
import { useWorkspaceStore, getWorkspaceState, workspaceStore } from './stores/workspaceStore';
import { getProjectStore, useProjectStore } from './stores/projectStore';
import { getProjectDisplayName, setProjectDisplayName } from './stores/projectMetadataStore';
import { deferProjectCloudSyncUntilAiModeling } from './stores/projectCloudSyncEligibilityStore';
import { requestRender } from './stores/renderRequestStore';
import {
  createSourceHash,
  getRenderArtifactState,
  useRenderArtifactStore,
} from './stores/renderArtifactStore';
import { DEFAULT_OPENSCAD_CODE, DEFAULT_TAB_NAME } from './stores/workspaceFactories';
import { formatOpenScadCode } from './utils/formatter';
import { captureCurrentPreview, MAIN_PREVIEW_VIEWER_ID } from './utils/capturePreview';
import { captureSvgPreviewImage } from './utils/captureSvgPreviewImage';
import { notifyError, notifySuccess } from './utils/notifications';
import { ProjectPackageDialog } from './components/ProjectPackageDialog';
import { getRelativeProjectPath } from './utils/projectFilePaths';
import { generateRandomProjectName } from './utils/projectNaming';
import {
  getUniqueNewProjectDisplayName,
  getUniqueNewScadEntryPath,
  type NewScadEntryKind,
} from './utils/newScadEntryPath';
import { useShareEntry } from './hooks/useShareEntry';
import { ConversationHistory } from './components/ConversationHistory';
import {
  TbDownload,
  TbMap2,
  TbPlayerPlayFilled,
  TbShare3,
  TbUpload,
  TbUsers,
} from 'react-icons/tb';
import { HomeIcon, SettingsGearIcon } from './components/icons/PreviewToolIcons';
import { Toaster } from 'sonner';
import type { AiDraft } from './types/aiChat';
import type { WorkspaceTab as WorkspaceDocumentTab } from './stores/workspaceTypes';
import { t } from './i18n';
import type { NewUserGuideStep } from './services/newUserGuide';
import {
  OPENSCAD_PROJECT_FILE_EXTENSIONS,
  isRenderableOpenScadFilePath,
} from '../../../packages/shared/src/openscadProjectFiles';

const OPENSCAD_FILE_FILTERS = [
  { name: 'OpenSCAD Files', extensions: [...OPENSCAD_PROJECT_FILE_EXTENSIONS] },
];

function isSafeProjectPathSegment(segment: string): boolean {
  const trimmed = segment.trim();
  const hasControlCharacter = Array.from(trimmed).some((char) => char.charCodeAt(0) <= 31);
  return (
    trimmed.length > 0 &&
    trimmed !== '.' &&
    trimmed !== '..' &&
    !/[\\/]/.test(trimmed) &&
    !/[<>:"|?*]/.test(trimmed) &&
    !hasControlCharacter
  );
}

function isIgnorableError(reason: unknown): boolean {
  // Raw DOM Events (e.g. from img.onerror = reject) carry no meaningful error
  // message and should not be forwarded to Sentry.
  if (typeof Event !== 'undefined' && reason instanceof Event) {
    return true;
  }

  const message =
    reason instanceof Error
      ? reason.message
      : typeof reason === 'string'
        ? reason
        : typeof reason === 'object' &&
            reason !== null &&
            'message' in reason &&
            typeof (reason as { message?: unknown }).message === 'string'
          ? (reason as { message: string }).message
          : '';

  const normalized = message.trim().toLowerCase();
  return (
    normalized === 'canceled' ||
    normalized === 'cancelled' ||
    normalized === 'render cancelled' ||
    normalized === 'render canceled' ||
    normalized.includes('aborterror') ||
    normalized.includes('aborted') ||
    // drei/three.js asset loader errors (e.g. HDR environment map fetch failures)
    // are handled locally by EnvironmentWithFallback and should not surface as toasts.
    normalized.startsWith('could not load ')
  );
}

function revokeBlobUrl(url: string | null | undefined) {
  if (!url || !url.startsWith('blob:')) {
    return;
  }

  URL.revokeObjectURL(url);
}

interface HeaderIconLinkProps {
  href: string;
  title: string;
  ariaLabel: string;
  children: ReactNode;
  label?: string;
  openInNewTab?: boolean;
  onClick?: (event: React.MouseEvent<HTMLAnchorElement>) => void;
}

function HeaderIconLink({
  href,
  title,
  ariaLabel,
  children,
  label,
  openInNewTab = false,
  onClick,
}: HeaderIconLinkProps) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <a
          href={href}
          aria-label={ariaLabel}
          title={title}
          target={openInNewTab ? '_blank' : undefined}
          rel={openInNewTab ? 'noreferrer' : undefined}
          onClick={onClick}
          className={`inline-flex h-7 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-transparent bg-transparent text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-tertiary)] hover:text-[var(--text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] ${label ? 'px-2 text-xs' : 'w-7'}`}
        >
          {children}
          {label ? <span className="workspace-header-optional-label">{label}</span> : null}
        </a>
      </TooltipTrigger>
      <TooltipContent side="bottom">{title}</TooltipContent>
    </Tooltip>
  );
}

/**
 * Returns a path that does not conflict with any path in `existing`.
 * Appends _1, _2, … to the filename stem until a free slot is found.
 */
function resolvePathConflict(candidatePath: string, existing: Set<string>): string {
  if (!existing.has(candidatePath)) return candidatePath;
  const lastSlash = candidatePath.lastIndexOf('/');
  const lastDot = candidatePath.lastIndexOf('.');
  const hasExt = lastDot > lastSlash + 1;
  const stem = hasExt ? candidatePath.slice(0, lastDot) : candidatePath;
  const ext = hasExt ? candidatePath.slice(lastDot) : '';
  let i = 1;
  while (existing.has(`${stem}_${i}${ext}`)) i++;
  return `${stem}_${i}${ext}`;
}

function EditorApp() {
  const { isMobile } = useMobileLayout();
  const tabs = useWorkspaceStore(selectTabs);
  const activeTabId = useWorkspaceStore(selectActiveTabId) ?? '';
  const showWelcome = useWorkspaceStore(selectShowWelcome);

  // The Web auth boundary resets account state in a layout effect. Restore the copy after
  // that reset and before useAutoSave's passive effects can synchronize the starter project.
  const communityHandoffRestored = useRef(false);
  useEffect(() => {
    if (communityHandoffRestored.current) return;
    communityHandoffRestored.current =
      restoreModelingRecoveryStartup() || restoreCommunityWorkspaceHandoff();
  }, []);

  // Auto-save: monitors file changes and persists to cloud or localStorage
  const autoSave = useAutoSave(activeTabId || null);

  useEffect(() => {
    void recordAiUsagePageView();
  }, []);

  // Restore auto-saved files from localStorage on app startup
  useEffect(() => {
    if (communityHandoffRestored.current) return;
    const saved = loadAllAutoSaved();
    if (saved.length === 0) return;

    // Restore the most recent auto-save
    const latest = saved.sort((a, b) => b.payload.savedAt - a.payload.savedAt)[0];
    const { payload } = latest;

    if (Object.keys(payload.files).length > 0) {
      const projectStore = getProjectStore().getState();
      const files: Record<string, string> = payload.files;
      const renderTarget = payload.renderTarget || Object.keys(files)[0] || '';
      projectStore.openProject(null, files, renderTarget, payload.fileIds);

      const ws = getWorkspaceState();
      if (ws.showWelcome) {
        workspaceStore.getState().hideWelcomeScreen();
      }

      // Mark all restored files as saved
      for (const [path, content] of Object.entries(files)) {
        getProjectStore().getState().markFileSaved(path, content);
      }

      const isWebRecovery = !getPlatform().capabilities.hasFileSystem;
      const restoredTabId = isWebRecovery ? 'web-workspace' : workspaceStore.getState().activeTabId;
      if (restoredTabId) {
        saveToLocalStorage(restoredTabId, payload);
      }

      // Clean up the restored data from localStorage
      for (const { tabId } of saved) {
        if (!isWebRecovery && tabId !== restoredTabId) {
          clearLocalStorage(tabId);
        }
      }
    }
  }, []);
  const activeTab = useWorkspaceStore(selectActiveTab) ?? tabs[0];
  const activeRender = useWorkspaceStore(selectActiveRender) ?? activeTab?.render;
  // The render target tab holds the preview — use its render state regardless of
  // which tab is currently active in the editor.
  const renderTargetPath = useProjectStore((s) => s.renderTargetPath);
  const renderTargetProjectFileId = useProjectStore((s) =>
    s.renderTargetPath ? (s.files[s.renderTargetPath]?.id ?? null) : null
  );
  const projectRoot = useProjectStore((s) => s.projectRoot);
  const renderTargetTab = tabs.find((t) => t.projectPath === renderTargetPath);
  // Never borrow another tab's preview while a newly selected target is waiting for its first
  // render. That makes the old project look like it is still the active render target.
  const renderTargetRender =
    renderTargetTab?.render ??
    (activeTab.projectPath === renderTargetPath ? activeRender : undefined);
  const activeRenderArtifact = useRenderArtifactStore((state) =>
    renderTargetPath ? (state.artifactsByTarget[renderTargetPath] ?? null) : null
  );
  const inFlightRenderRequestsByTarget = useRenderArtifactStore(
    (state) => state.inFlightRequestIdByTarget
  );
  const createTab = useWorkspaceStore((state) => state.createTab);
  const markTabSaved = useWorkspaceStore((state) => state.markTabSaved);
  const renameTab = useWorkspaceStore((state) => state.renameTab);
  const closeTabLocal = useWorkspaceStore((state) => state.closeTabLocal);
  const openSharedDocument = useWorkspaceStore((state) => state.openSharedDocument);
  const reorderWorkspaceTabs = useWorkspaceStore((state) => state.reorderTabs);
  const beginTabRender = useWorkspaceStore((state) => state.beginTabRender);
  const commitTabRenderResult = useWorkspaceStore((state) => state.commitTabRenderResult);
  const commitTabRenderError = useWorkspaceStore((state) => state.commitTabRenderError);
  const showWelcomeScreen = useWorkspaceStore((state) => state.showWelcomeScreen);
  const hideWelcomeScreen = useWorkspaceStore((state) => state.hideWelcomeScreen);

  if (!activeTab) {
    throw new Error('Workspace store must always provide an active tab');
  }

  const activeTabRef = useRef<WorkspaceDocumentTab>(activeTab);
  const tabsRef = useRef<WorkspaceDocumentTab[]>(tabs);
  const auxiliaryRenderRequestIdRef = useRef(0);

  const [showExportDialog, setShowExportDialog] = useState(false);
  const [projectPackageMode, setProjectPackageMode] = useState<'import' | 'export' | null>(null);
  const [requestedExportFormat, setRequestedExportFormat] = useState<ExportFormat | null>(null);
  const [showShareDialog, setShowShareDialog] = useState(false);
  const [showCommunityPublishDialog, setShowCommunityPublishDialog] = useState(false);
  const [showSettingsDialog, setShowSettingsDialog] = useState(false);
  const [showUserSettingsDialog, setShowUserSettingsDialog] = useState(false);
  const [showConversationHistory, setShowConversationHistory] = useState(false);
  const [isParameterPanelOpen, setIsParameterPanelOpen] = useState(false);
  const [newUserGuideReplayRequest, setNewUserGuideReplayRequest] = useState(0);
  const [newUserGuideFocusPlanCredits, setNewUserGuideFocusPlanCredits] = useState(false);
  const isLoggedIn = useIsLoggedIn();
  const communityEnabled = useCommunityEnabled();
  const openCommunity = communityEnabled ? () => window.location.assign('/community') : undefined;
  const openCommunityPublish =
    communityEnabled && isLoggedIn ? () => setShowCommunityPublishDialog(true) : undefined;
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsSection | undefined>(
    undefined
  );
  const [settings] = useSettings();
  const { theme } = useTheme();
  const previewSceneStyle = useMemo(() => getPreviewSceneStyle(theme), [theme]);
  const { capabilities } = getPlatform();
  const isMobileWeb = isMobile && !capabilities.hasFileSystem;

  const handleNewUserGuideStepChange = useCallback(
    (step: NewUserGuideStep) => {
      if (step === 'create-project') {
        updateSetting('ui', { fileTreeVisible: true });
      }
      if (step === 'parameter-entry' || step === 'print-check') {
        setIsParameterPanelOpen(false);
      }
      if (step === 'parameters') {
        setIsParameterPanelOpen(true);
      }
      if (step === 'export-confirm') {
        setNewUserGuideFocusPlanCredits(false);
        setShowUserSettingsDialog(false);
        setShowExportDialog(true);
      }
      if (step === 'plan-credits' && isLoggedIn) {
        setShowExportDialog(false);
        setNewUserGuideFocusPlanCredits(true);
        setShowUserSettingsDialog(true);
      }
    },
    [isLoggedIn]
  );

  const handleViewNewUserGuide = useCallback(() => {
    setNewUserGuideReplayRequest((current) => current + 1);
  }, []);

  const handleUserSettingsOpenChange = useCallback((open: boolean) => {
    setShowUserSettingsDialog(open);
    if (!open) setNewUserGuideFocusPlanCredits(false);
  }, []);

  const handleOpenSettingsEntry = useCallback(
    (initialTab?: SettingsSection) => {
      if (isLoggedIn) {
        setShowUserSettingsDialog(true);
        return;
      }

      setSettingsInitialTab(initialTab);
      setShowSettingsDialog(true);
    },
    [isLoggedIn]
  );

  const handleOpenSystemSettingsFromUser = useCallback(() => {
    setShowUserSettingsDialog(false);
    setSettingsInitialTab('appearance');
    setShowSettingsDialog(true);
  }, []);

  useEffect(() => {
    if (!isLoggedIn) {
      setShowUserSettingsDialog(false);
      setNewUserGuideFocusPlanCredits(false);
    }
  }, [isLoggedIn]);

  const { undo, redo } = useHistory();
  const [resolvedProjectDir, setResolvedProjectDir] = useState<string | null>(null);
  /** Pre-generated project name shown on welcome screen (not yet created on disk) */
  const [pendingProjectName, setPendingProjectName] = useState<string>(() =>
    generateRandomProjectName()
  );
  const initialShareContext = useMemo(
    () => (typeof window === 'undefined' ? null : (window.__SHARE_CONTEXT ?? null)),
    []
  );

  // Resolve the effective default project directory from settings or platform default
  useEffect(() => {
    if (!capabilities.hasFileSystem) return;
    const configured = settings.project.defaultProjectDirectory;
    if (configured) {
      setResolvedProjectDir(configured);
    } else {
      void getPlatform()
        .getDefaultProjectsDirectory()
        .then((dir) => {
          if (dir) setResolvedProjectDir(dir);
        });
    }
  }, [capabilities.hasFileSystem, settings.project.defaultProjectDirectory]);

  useEffect(() => {
    if (!capabilities.hasFileSystem) return;

    let disposed = false;
    void syncDesktopMcpConfig({
      enabled: settings.mcp.enabled,
      port: settings.mcp.port,
    }).catch((error) => {
      if (!disposed) {
        console.error('[App] Failed to sync MCP config:', error);
      }
    });

    return () => {
      disposed = true;
    };
  }, [capabilities.hasFileSystem, settings.mcp.enabled, settings.mcp.port]);

  const renderTargetContent = useProjectStore((s) =>
    s.renderTargetPath ? (s.files[s.renderTargetPath]?.content ?? '') : ''
  );
  const contentVersion = useProjectStore((s) => s.contentVersion);
  const hasMultipleFiles = useProjectStore((s) => Object.keys(s.files).length > 1);
  const projectFiles = useProjectStore((s) => s.files);
  const communitySnapshot = useMemo(
    () => buildCommunityPublicationSnapshot(projectFiles, renderTargetPath),
    [projectFiles, renderTargetPath]
  );
  const mobileProjects = useMemo(() => {
    if (!isMobileWeb) return [];
    return Object.keys(projectFiles)
      .filter(isRenderableOpenScadFilePath)
      .map((path) => ({ id: projectFiles[path]?.id ?? path, path }));
  }, [isMobileWeb, projectFiles]);

  // Web exposes each renderable SCAD file as a project card. Keep the selected card authoritative
  // even when startup restore or cloud reconciliation replaces project and workspace state through
  // separate stores. Desktop can legitimately edit a header while previewing its SCAD entry point.
  useEffect(() => {
    if (capabilities.hasFileSystem) return;
    const selectedProjectPath = activeTab.projectPath;
    if (
      !isRenderableOpenScadFilePath(selectedProjectPath) ||
      !projectFiles[selectedProjectPath] ||
      renderTargetPath === selectedProjectPath
    ) {
      return;
    }
    activateProjectPreviewTarget(selectedProjectPath);
  }, [activeTab.projectPath, capabilities.hasFileSystem, projectFiles, renderTargetPath]);

  const {
    previewKind,
    diagnostics,
    isRendering,
    error,
    ready,
    renderCode: renderCodeDirect,
    cancelRender,
    releasePreviewTarget,
    movePreviewTarget,
  } = useRenderOrchestrator({
    source: renderTargetContent,
    contentVersion,
    suppressInitialRender: Boolean(initialShareContext) || showWelcome,
    workingDir: projectRoot,
    autoRenderOnIdle: settings.editor.autoRenderOnIdle,
    autoRenderDelayMs: settings.editor.autoRenderDelayMs,
    library: settings.library,
    createRenderOwner: (args) => {
      // Bind tab render state only when the target already has an open tab.
      const targetPath =
        args?.renderTargetPath ??
        getProjectStore().getState().renderTargetPath ??
        activeTabRef.current.projectPath;
      const targetTab = targetPath
        ? getWorkspaceState().tabs.find((t) => t.projectPath === targetPath)
        : null;
      const tabId = targetTab?.id ?? null;
      const requestId = tabId
        ? beginTabRender(tabId, {
            preferredDimension: targetTab?.render.dimensionMode,
          })
        : (auxiliaryRenderRequestIdRef.current += 1);
      const currentProjectRoot = getProjectStore().getState().projectRoot;

      if (targetPath) {
        getRenderArtifactState().setActiveRenderTarget(targetPath, currentProjectRoot);
        getRenderArtifactState().markRenderStarted(targetPath, requestId);
        notifyDesktopMcpRenderStarted({
          renderTargetPath: targetPath,
          requestId,
        });
      }

      return {
        tabId,
        requestId,
        renderTargetPath: targetPath,
      };
    },
    onRenderCancelled: (owner) => {
      if (owner?.renderTargetPath) {
        getRenderArtifactState().markRenderCancelled(owner.renderTargetPath, owner.requestId);
      }
      const workspace = getWorkspaceState();
      const tab = workspace.tabs.find((entry) => entry.id === owner?.tabId);
      if (tab && tab.render.requestId === owner?.requestId) {
        workspace.invalidateTabRender(tab.id);
      }
      notifyDesktopMcpRenderSettled(owner?.requestId ?? null);
    },
    onRenderSettled: ({ owner, code, renderInputHash, snapshot }) => {
      const settledRenderTargetPath =
        owner?.renderTargetPath ??
        getProjectStore().getState().renderTargetPath ??
        (owner
          ? (getWorkspaceState().tabs.find((tab) => tab.id === owner.tabId)?.projectPath ?? null)
          : null);
      if (owner && settledRenderTargetPath) {
        getRenderArtifactState().publishSettledArtifact({
          requestId: owner.requestId,
          renderTargetPath: settledRenderTargetPath,
          workspaceRoot: getProjectStore().getState().projectRoot,
          sourceHash: renderInputHash,
          entrySourceHash: createSourceHash(code),
          previewKind: snapshot.previewKind,
          previewSrc: snapshot.previewSrc,
          diagnostics: snapshot.diagnostics,
          error: snapshot.error,
          dimensionMode: snapshot.dimensionMode,
          sceneStyle: previewSceneStyle,
          useModelColors: settings.viewer.showModelColors,
          createdAt: Date.now(),
        });
      }
      notifyDesktopMcpRenderSettled(owner?.requestId ?? null);

      if (!owner?.tabId) {
        return;
      }

      const currentTab = getWorkspaceState().tabs.find((tab) => tab.id === owner.tabId);
      if (currentTab?.projectPath !== settledRenderTargetPath) {
        return;
      }
      const previousPreviewSrc = currentTab?.render.previewSrc ?? '';

      if (snapshot.error) {
        commitTabRenderError(owner.tabId, {
          requestId: owner.requestId,
          error: snapshot.error,
          diagnostics: snapshot.diagnostics,
          lastRenderedContent: code,
        });
        return;
      }

      if (previousPreviewSrc && previousPreviewSrc !== snapshot.previewSrc) {
        revokeBlobUrl(previousPreviewSrc);
      }

      commitTabRenderResult(owner.tabId, {
        requestId: owner.requestId,
        previewSrc: snapshot.previewSrc,
        previewKind: snapshot.previewKind,
        diagnostics: snapshot.diagnostics,
        dimensionMode: snapshot.dimensionMode,
        lastRenderedContent: code,
      });
    },
  });
  const activePreviewSrc = activeRenderArtifact?.previewSrc ?? renderTargetRender?.previewSrc ?? '';
  const activePreviewKind =
    activeRenderArtifact?.previewKind ?? renderTargetRender?.previewKind ?? previewKind;
  const activeDiagnostics =
    activeRenderArtifact?.diagnostics ?? renderTargetRender?.diagnostics ?? diagnostics;
  const activeError = activeRenderArtifact?.error ?? renderTargetRender?.error ?? error;

  const renderPreviewTargets = useCallback(
    async (trigger: RenderTrigger, targetPaths?: string[]) => {
      const state = getProjectStore().getState();
      const paths = targetPaths ?? (state.renderTargetPath ? [state.renderTargetPath] : []);

      for (const path of paths) {
        const file = state.files[path];
        if (!file) continue;
        await renderCodeDirect(file.content, trigger, { renderTargetPath: path });
      }
    },
    [renderCodeDirect]
  );

  const handleManualRender = useCallback(
    (sourceCode?: string) => {
      if (sourceCode !== undefined) {
        const state = getProjectStore().getState();
        const targetPath = state.renderTargetPath ?? activeTabRef.current.projectPath;
        void renderCodeDirect(sourceCode, 'manual', { renderTargetPath: targetPath });
        return;
      }
      void renderPreviewTargets('manual');
    },
    [renderCodeDirect, renderPreviewTargets]
  );

  const handlePreviewProjectVersion = useCallback(
    async ({
      sourceCode,
      inputPath,
      displayTargetPath,
      files,
    }: {
      sourceCode: string;
      inputPath: string;
      displayTargetPath: string;
      files: Record<string, string>;
    }) => {
      const snapshot = await renderCodeDirect(sourceCode, 'history_restore', {
        renderTargetPath: displayTargetPath,
        inputPath,
        projectFiles: files,
      });
      if (!snapshot || snapshot.error) {
        throw new Error(snapshot?.error || '历史版本渲染失败');
      }
    },
    [renderCodeDirect]
  );

  const previewTargetsForPanel = useMemo(() => {
    if (!renderTargetPath || !(renderTargetPath in projectFiles)) {
      return [];
    }
    return [
      {
        path: renderTargetPath,
        src: activePreviewSrc,
        kind: activePreviewKind,
        isRendering: Boolean(inFlightRenderRequestsByTarget[renderTargetPath]),
        error: activeError ?? '',
        isPrimary: true,
      },
    ];
  }, [
    activeError,
    activePreviewKind,
    activePreviewSrc,
    inFlightRenderRequestsByTarget,
    projectFiles,
    renderTargetPath,
  ]);

  const handleOpenFallbackEditor = useCallback(() => {
    hideWelcomeScreen();
    window.history.replaceState({}, document.title, '/');

    if (!renderTargetRender?.lastRenderedContent && ready) {
      requestRender('initial', { immediate: true });
    }
  }, [renderTargetRender?.lastRenderedContent, hideWelcomeScreen, ready]);

  useEffect(() => {
    getRenderArtifactState().setActiveRenderTarget(renderTargetPath ?? null, projectRoot);
  }, [projectRoot, renderTargetPath]);

  const initializeProject = useCallback(
    async (filePath: string | null, fileName: string, content: string) => {
      if (!filePath) {
        const name = fileName || DEFAULT_TAB_NAME;
        getProjectStore()
          .getState()
          .openProject(null, { [name]: content }, name);
        return;
      }

      await openFileInWindow({
        path: filePath,
        name: fileName || DEFAULT_TAB_NAME,
        content,
      });
    },
    []
  );

  const handleOpenSharedDocument = useCallback(
    (share: {
      title: string;
      code: string;
      files?: Record<string, string>;
      renderTarget?: string;
    }) => {
      if (share.files && share.renderTarget) {
        const store = getProjectStore();
        store.getState().openProject(null, share.files, share.renderTarget);
        return openSharedDocument({
          name: share.title,
          projectPath: share.renderTarget,
        });
      }
      void initializeProject(null, share.title, share.code);
      return openSharedDocument({
        name: share.title,
        projectPath: share.title,
      });
    },
    [initializeProject, openSharedDocument]
  );

  const handleRenderSharedDocument = useCallback(
    ({ code }: { tabId: string; code: string }) => {
      // projectStore is already populated by handleOpenSharedDocument — just render.
      // Returns RenderSnapshot for the share entry loading flow.
      return renderCodeDirect(code, 'file_open');
    },
    [renderCodeDirect]
  );

  const {
    context: shareContext,
    origin: shareOrigin,
    error: shareLoadError,
    phase: sharePhase,
    shouldBlockUi: shouldBlockShareUi,
    shouldShowError: shouldShowShareError,
    isActive: isShareEntry,
    retry: retryShareLoad,
    skip: skipShareEntry,
    dismissBanner: dismissShareBanner,
    markVisualReady: markSharePreviewReady,
    isBannerDismissed: isShareBannerDismissed,
  } = useShareEntry({
    renderReady: ready,
    openSharedDocument: handleOpenSharedDocument,
    renderSharedDocument: handleRenderSharedDocument,
    openFallbackEditor: handleOpenFallbackEditor,
  });
  const shouldEnableNewUserGuide = !capabilities.hasFileSystem && !isMobile && !isShareEntry;

  const handleUndo = useCallback(async () => {
    const checkpoint = await undo();
    if (checkpoint) {
      const store = getProjectStore().getState();
      const projectPath = activeTab.projectPath;
      store.updateFileContent(projectPath, checkpoint.code);
      store.setCustomizerBase(projectPath, checkpoint.code);
      requestRender('history_restore', { immediate: true, code: checkpoint.code });
    }
  }, [activeTab.projectPath, undo]);

  const handleRedo = useCallback(async () => {
    const checkpoint = await redo();
    if (checkpoint) {
      const store = getProjectStore().getState();
      const projectPath = activeTab.projectPath;
      store.updateFileContent(projectPath, checkpoint.code);
      store.setCustomizerBase(projectPath, checkpoint.code);
      requestRender('history_restore', { immediate: true, code: checkpoint.code });
    }
  }, [activeTab.projectPath, redo]);

  const aiPromptPanelRef = useRef<AiPromptPanelRef>(null);
  const analytics = useAnalytics();

  const prepareAiPreviewCapture = useCallback(
    async (projectPath: string | null) => {
      if (!projectPath) return null;

      const project = getProjectStore().getState();
      // An AI turn remains bound to the tab where it started. If the user has switched projects,
      // do not render in the background and do not fall back to the newly active project's image.
      if (project.renderTargetPath !== projectPath) return null;

      // A render that another request superseded (such as the debounced auto-render after an
      // edit) resolves to null without an error; render again rather than report no preview.
      let snapshot: Awaited<ReturnType<typeof renderCodeDirect>> = null;
      for (let attempt = 0; attempt < 3 && !snapshot; attempt += 1) {
        const current = getProjectStore().getState();
        if (current.renderTargetPath !== projectPath) return null;
        const file = current.files[projectPath];
        if (!file) return null;
        snapshot = await renderCodeDirect(file.content, 'ai_edit', {
          renderTargetPath: projectPath,
        });
      }
      if (!snapshot?.previewSrc || snapshot.error) return null;

      return {
        preview3dUrl: snapshot.previewKind === 'mesh' ? snapshot.previewSrc : null,
        captureCurrentView:
          snapshot.previewKind === 'svg'
            ? () =>
                captureSvgPreviewImage({
                  svgSourceUrl: snapshot.previewSrc,
                  targetWidth: 1200,
                  targetHeight: 630,
                })
            : () =>
                captureCurrentPreview({
                  viewerId: MAIN_PREVIEW_VIEWER_ID,
                  targetWidth: 1200,
                  targetHeight: 630,
                }),
      };
    },
    [renderCodeDirect]
  );

  // AI Agent state
  const {
    isStreaming,
    streamingResponse,
    retryStatus: aiRetryStatus,
    proposedDiff,
    error: aiError,
    errorObject: aiErrorObject,
    isApplyingDiff,
    messages,
    draft,
    attachments,
    draftErrors,
    draftVisionBlockMessage,
    draftVisionWarningMessage,
    canSubmitDraft,
    isProcessingAttachments,
    currentToolCalls,
    currentModel,
    currentModelVisionSupport,
    requiresVisionModel,
    availableProviders,
    submitDraft,
    setDraft,
    setDraftText,
    draftScopeKey,
    addDraftFiles,
    removeDraftAttachment,
    cancelStream,
    acceptDiff,
    rejectDiff,
    clearError: clearAiError,
    newConversation,
    canUndoNewConversation,
    undoNewConversation,
    loadConversation,
    saveConversation,
    setCurrentModel,
    handleRestoreCheckpoint,
    branchConversation,
    updateCapturePreview,
    updatePreviewSceneStyle,
    updateUseModelColors,
    loadModelAndProviders,
  } = useAiAgent({
    activeTabId,
    activeProjectPath: activeTab.projectPath,
    preparePreviewCapture: prepareAiPreviewCapture,
    onTurnStarted: ({ turnId, projectPath }) => {
      const projectFileId = projectPath
        ? (getProjectStore().getState().files[projectPath]?.id ?? null)
        : null;
      autoSave.beginAiTurn(turnId, projectFileId);
    },
    onTurnFinished: ({ turnId, didModifyProject }) => {
      autoSave.finishAiTurn(turnId, didModifyProject);
    },
  });
  const promptAssist = usePromptAssist({
    scopeKey: draftScopeKey,
    text: draft.text,
    onTextChange: setDraftText,
    enabled: !isStreaming,
  });
  const saveConversationRef = useRef(saveConversation);
  useEffect(() => {
    saveConversationRef.current = saveConversation;
  }, [saveConversation]);
  useEffect(() => {
    if (!capabilities.hasFileSystem || isStreaming || messages.length === 0) return;
    const timer = window.setTimeout(() => {
      void saveConversationRef.current();
    }, 300);
    return () => window.clearTimeout(timer);
  }, [capabilities.hasFileSystem, isStreaming, messages]);

  // Tab management functions
  const createNewTab = useCallback(
    (filePath?: string | null, content?: string, name?: string): string => {
      const projectPath = name ?? DEFAULT_TAB_NAME;

      // Ensure the file exists in projectStore
      const store = getProjectStore().getState();
      if (!store.files[projectPath]) {
        store.addFile(projectPath, content ?? DEFAULT_OPENSCAD_CODE);
      }

      const newId = createTab({
        filePath: filePath || null,
        name,
        projectPath,
      });
      return newId;
    },
    [createTab]
  );

  const [editorFocusRequestKey, setEditorFocusRequestKey] = useState(0);

  const focusEditorPanel = useCallback(() => {
    openPanel('editor', 'editor', 'Editor');
    setEditorFocusRequestKey((current) => current + 1);
  }, []);

  const focusEditorInAiGroup = useCallback(() => {
    openPanelInGroup('editor', 'editor', 'Editor', 'ai-chat');
    setEditorFocusRequestKey((current) => current + 1);
  }, []);

  const switchTab = useCallback(
    (id: string) => {
      const nextTab = getWorkspaceState().tabs.find((tab) => tab.id === id);
      if (!nextTab) return;
      if (isRenderableOpenScadFilePath(nextTab.projectPath)) {
        activateProjectPreviewTarget(nextTab.projectPath);
        return;
      }
      if (id === activeTabId) return;
      workspaceStore.getState().setActiveTab(id);
    },
    [activeTabId]
  );

  const closeTab = useCallback(
    async (id: string) => {
      const tab = tabs.find((t) => t.id === id);
      if (!tab) return;

      const isDirty = getProjectStore().getState().files[tab.projectPath]?.isDirty ?? false;
      if (isDirty && capabilities.hasFileSystem) {
        const platform = getPlatform();
        const wantsToSave = await platform.ask(t('dialog.saveChangesFile', { name: tab.name }), {
          title: t('fileTree.unsavedChanges'),
          kind: 'warning',
          okLabel: t('common.save'),
          cancelLabel: t('common.dontSave'),
        });

        if (wantsToSave) {
          return;
        } else {
          const confirmDiscard = await platform.confirm(t('dialog.discardChangesConfirm'), {
            title: t('dialog.discardChangesTitle'),
            kind: 'warning',
            okLabel: t('common.discard'),
            cancelLabel: t('common.cancel'),
          });
          if (!confirmDiscard) return;
        }

        // Revert file content to saved state so the file tree dirty indicator clears
        getProjectStore().getState().revertFile(tab.projectPath);
      }

      closeTabLocal(id);
      alignPreviewTargetWithActiveProject();
      analytics.track('tab closed', { had_unsaved_changes: isDirty });

      // If closing this tab caused workspace to reset to welcome, also reset project
      const wsState = getWorkspaceState();
      if (wsState.showWelcome && wsState.tabs.length === 1 && !wsState.tabs[0].filePath) {
        getProjectStore().getState().resetToUntitledProject();
      }
    },
    [analytics, closeTabLocal, tabs, capabilities.hasFileSystem]
  );

  const reorderTabs = useCallback(
    (newTabs: WorkspaceDocumentTab[]) => {
      reorderWorkspaceTabs(newTabs.map((tab) => tab.id));
    },
    [reorderWorkspaceTabs]
  );

  // File tree handlers
  const handleFileTreeClick = useCallback(
    (filePath: string) => {
      focusEditorPanel();
      activateProjectFile(filePath);
    },
    [focusEditorPanel]
  );

  const handleProjectCardClick = useCallback((filePath: string) => {
    activateProjectPreviewTarget(filePath);
  }, []);

  // Editor onChange: single write to projectStore. The render pipeline reacts
  // automatically via the source prop (render target content) and contentVersion.
  const handleEditorChange = useCallback((content: string) => {
    const projectPath = activeTabRef.current.projectPath;
    getProjectStore().getState().updateFileContent(projectPath, content);
  }, []);

  const handleToggleFileTree = useCallback(() => {
    updateSetting('ui', { fileTreeVisible: !settings.ui.fileTreeVisible });
  }, [settings.ui.fileTreeVisible]);

  const handleCreateFile = useCallback(
    async (parentDir: string, kind: NewScadEntryKind = 'file'): Promise<string> => {
      // Explicit New actions need a fresh identity even when an existing project has no source
      // edits: that project may already own a conversation, an unsent draft, or imported assets.
      const store = getProjectStore().getState();
      const path = getUniqueNewScadEntryPath(Object.keys(store.files), parentDir, kind);
      const projectDisplayName =
        kind === 'project'
          ? getUniqueNewProjectDisplayName(
              Object.entries(store.files)
                .filter(([existingPath]) => isRenderableOpenScadFilePath(existingPath))
                .map(([existingPath, file]) => getProjectDisplayName(file.id, existingPath))
            )
          : null;

      const content = '';
      store.addFile(path, content, { isVirtual: store.projectRoot === null });
      if (projectDisplayName) {
        const projectFile = getProjectStore().getState().files[path];
        if (projectFile) {
          setProjectDisplayName(projectFile.id, projectDisplayName, { source: 'system' });
          deferProjectCloudSyncUntilAiModeling(projectFile.id);
        }
      }

      // Write to disk on desktop
      if (store.projectRoot) {
        const platform = getPlatform();
        const absolutePath = `${store.projectRoot}/${path}`;
        await platform.writeTextFile(absolutePath, content);
        // Mark as saved since we just wrote it
        store.markFileSaved(path, content);
      }

      // Open in a new tab
      const absolutePath = store.projectRoot ? `${store.projectRoot}/${path}` : null;
      createNewTab(absolutePath, content, path);
      if (kind === 'project') {
        activateProjectPreviewTarget(path);
      }
      analytics.track('file created', { in_subfolder: parentDir !== '' });

      return path;
    },
    [analytics, createNewTab]
  );

  const handleCreateFolder = useCallback(
    async (parentDir: string, folderName: string): Promise<void> => {
      if (!isSafeProjectPathSegment(folderName)) return;
      const store = getProjectStore().getState();
      const folderPath = parentDir ? `${parentDir}/${folderName}` : folderName;
      if (store.projectRoot) {
        await getPlatform().createDirectory(`${store.projectRoot}/${folderPath}`);
      }
      store.addFolder(folderPath);
      analytics.track('folder created', { in_subfolder: parentDir !== '' });
    },
    [analytics]
  );

  const handleRenameFile = useCallback(
    async (oldPath: string, newName: string) => {
      if (!isSafeProjectPathSegment(newName)) return;
      const store = getProjectStore().getState();
      const parentDir = oldPath.includes('/') ? oldPath.substring(0, oldPath.lastIndexOf('/')) : '';
      const newPath = parentDir ? `${parentDir}/${newName}` : newName;

      if (newPath === oldPath) return;
      if (newPath in store.files) return; // Name already taken

      movePreviewTarget(oldPath, newPath);
      getRenderArtifactState().clearArtifactsForTarget(oldPath);
      store.renameFile(oldPath, newPath);

      // Rename on disk
      if (store.projectRoot) {
        const platform = getPlatform();
        await platform.renameFile(
          `${store.projectRoot}/${oldPath}`,
          `${store.projectRoot}/${newPath}`
        );
      }

      // Update any open tab that references this file
      const tab = tabs.find((t) => t.projectPath === oldPath);
      if (tab) {
        const absolutePath = store.projectRoot ? `${store.projectRoot}/${newPath}` : null;
        markTabSaved(tab.id, { filePath: absolutePath, name: newName });
        renameTab(tab.id, newName, newPath);
      }
      analytics.track('file renamed');
    },
    [analytics, tabs, markTabSaved, movePreviewTarget, renameTab]
  );

  const removeFileFromWorkspace = useCallback(
    async (filePath: string) => {
      const platform = getPlatform();
      const store = getProjectStore().getState();

      // Delete from disk first
      if (store.projectRoot) {
        await platform.deleteFile(`${store.projectRoot}/${filePath}`);
      }

      // Close any open tab for this file
      const hadOpenTab = closeProjectTabsBeforeRemoval(filePath);

      releasePreviewTarget(filePath);
      getRenderArtifactState().clearArtifactsForTarget(filePath);
      store.removeFile(filePath);
      alignPreviewTargetWithActiveProject();
      analytics.track('file deleted', { had_open_tab: hadOpenTab });

      // If we deleted everything, reset to a fresh untitled project
      const remaining = Object.keys(getProjectStore().getState().files);
      if (remaining.length === 0) {
        store.resetToUntitledProject();
        createNewTab(null, undefined, DEFAULT_TAB_NAME);
      }
    },
    [analytics, createNewTab, releasePreviewTarget]
  );

  const handleDeleteFile = useCallback(
    async (filePath: string) => {
      const platform = getPlatform();
      const fileName = filePath.split('/').pop() || filePath;

      const confirmed = await platform.confirm(t('dialog.deleteFileConfirm', { name: fileName }), {
        title: t('dialog.deleteFileTitle'),
        kind: 'warning',
        okLabel: t('common.delete'),
        cancelLabel: t('common.cancel'),
      });
      if (!confirmed) return;

      await removeFileFromWorkspace(filePath);
    },
    [removeFileFromWorkspace]
  );

  const handleDeleteProject = useCallback(
    async (filePath: string) => {
      await removeFileFromWorkspace(filePath);
      autoSave.syncNow();
    },
    [autoSave, removeFileFromWorkspace]
  );

  const handleDeleteMobileProject = useCallback(
    async (fileId: string, filePath: string) => {
      const copy = getDeleteProjectDialogCopy(getProjectDisplayName(fileId, filePath));
      const confirmed = await getPlatform().confirm(copy.message, {
        title: copy.title,
        kind: 'warning',
        okLabel: copy.okLabel,
        cancelLabel: copy.cancelLabel,
      });
      if (!confirmed) return;

      const userId = getAuthSession()?.user.userId ?? null;
      try {
        await deleteCloudProjectData({ fileId, userId });
        await removeFileFromWorkspace(filePath);
        deleteLocalProjectData({ fileId, filePath, userId });
        autoSave.syncNow();
      } catch (error) {
        notifyError({
          operation: 'delete-mobile-project',
          error,
          displayMessage: '云端项目删除失败，本地项目已保留，请重试',
        });
      }
    },
    [autoSave, removeFileFromWorkspace]
  );

  const handleDeleteFolder = useCallback(
    async (folderPath: string) => {
      const platform = getPlatform();
      const store = getProjectStore().getState();
      const prefix = folderPath + '/';
      const affected = Object.keys(store.files).filter((p) => p.startsWith(prefix));
      const folderName = folderPath.split('/').pop() || folderPath;

      const message =
        affected.length === 0
          ? t('dialog.deleteEmptyFolder', { name: folderName })
          : affected.length === 1
            ? t('dialog.deleteFolderWithFile', { name: folderName })
            : t('dialog.deleteFolderWithFiles', { name: folderName, count: affected.length });

      const confirmed = await platform.confirm(message, {
        title: t('dialog.deleteFolderTitle'),
        kind: 'warning',
        okLabel: t('common.delete'),
        cancelLabel: t('common.cancel'),
      });
      if (!confirmed) return;

      // Disk delete first (atomic recursive remove)
      if (store.projectRoot) {
        try {
          await platform.removeDirectory(`${store.projectRoot}/${folderPath}`);
        } catch (error) {
          notifyError({ operation: 'delete-folder', error });
          return;
        }
      }

      // Close tabs for affected files
      for (const fp of affected) {
        const tab = tabs.find((t) => t.projectPath === fp);
        if (tab) {
          closeTabLocal(tab.id);
        }
        releasePreviewTarget(fp);
        getRenderArtifactState().clearArtifactsForTarget(fp);
      }

      store.removeFolder(folderPath);
      alignPreviewTargetWithActiveProject();
      analytics.track('folder deleted', { file_count: affected.length });

      // If we deleted everything, reset to a fresh untitled project
      if (Object.keys(store.files).length === 0) {
        store.resetToUntitledProject();
        createNewTab(null, undefined, DEFAULT_TAB_NAME);
      }
    },
    [analytics, tabs, closeTabLocal, createNewTab, releasePreviewTarget]
  );

  const handleSetRenderTarget = useCallback(
    (filePath: string) => {
      if (!activateProjectPreviewTarget(filePath)) return;
      analytics.track('render target changed');
    },
    [analytics]
  );

  const handleMoveItem = useCallback(
    async (sourcePath: string, destFolderPath: string, isFolder: boolean) => {
      const store = getProjectStore().getState();
      if (!isValidDrop(sourcePath, isFolder, destFolderPath)) return;
      try {
        const platform = getPlatform();
        if (isFolder) {
          const folderName = sourcePath.split('/').pop()!;
          const newFolderPath = destFolderPath ? `${destFolderPath}/${folderName}` : folderName;
          const affected = Object.keys(store.files).filter(
            (p) => p.startsWith(sourcePath + '/') || p === sourcePath
          );
          if (store.projectRoot) {
            // Ensure destination parent directories exist before moving
            const destDirs = new Set(
              affected
                .map((p) => {
                  const newRel = newFolderPath + p.slice(sourcePath.length);
                  const parent = newRel.includes('/')
                    ? newRel.substring(0, newRel.lastIndexOf('/'))
                    : '';
                  return parent ? `${store.projectRoot}/${parent}` : null;
                })
                .filter((d): d is string => d !== null)
            );
            for (const dir of destDirs) {
              await platform.createDirectory(dir);
            }
            for (const oldRel of affected) {
              const newRel = newFolderPath + oldRel.slice(sourcePath.length);
              await platform.renameFile(
                `${store.projectRoot}/${oldRel}`,
                `${store.projectRoot}/${newRel}`
              );
            }
          }
          for (const oldPath of affected) {
            const newPath = newFolderPath + oldPath.slice(sourcePath.length);
            movePreviewTarget(oldPath, newPath);
            getRenderArtifactState().clearArtifactsForTarget(oldPath);
          }
          store.moveFolder(sourcePath, newFolderPath);
          // Update any open tabs whose paths were under the moved folder
          for (const tab of tabs) {
            if (!tab.projectPath) continue;
            if (tab.projectPath.startsWith(sourcePath + '/') || tab.projectPath === sourcePath) {
              const newRel = newFolderPath + tab.projectPath.slice(sourcePath.length);
              const absPath = store.projectRoot ? `${store.projectRoot}/${newRel}` : null;
              markTabSaved(tab.id, { filePath: absPath, name: newRel.split('/').pop()! });
              renameTab(tab.id, newRel.split('/').pop()!, newRel);
            }
          }
        } else {
          const fileName = sourcePath.split('/').pop()!;
          const rawDest = destFolderPath ? `${destFolderPath}/${fileName}` : fileName;
          const existingPaths = new Set(Object.keys(store.files));
          existingPaths.delete(sourcePath);
          const newPath = resolvePathConflict(rawDest, existingPaths);
          if (store.projectRoot) {
            const parentDir = newPath.includes('/')
              ? newPath.substring(0, newPath.lastIndexOf('/'))
              : '';
            if (parentDir) await platform.createDirectory(`${store.projectRoot}/${parentDir}`);
            await platform.renameFile(
              `${store.projectRoot}/${sourcePath}`,
              `${store.projectRoot}/${newPath}`
            );
          }
          movePreviewTarget(sourcePath, newPath);
          getRenderArtifactState().clearArtifactsForTarget(sourcePath);
          store.renameFile(sourcePath, newPath);
          const tab = tabs.find((t) => t.projectPath === sourcePath);
          if (tab) {
            const absPath = store.projectRoot ? `${store.projectRoot}/${newPath}` : null;
            markTabSaved(tab.id, { filePath: absPath, name: newPath.split('/').pop()! });
            renameTab(tab.id, newPath.split('/').pop()!, newPath);
          }
        }
        analytics.track('item moved', { kind: isFolder ? 'folder' : 'file' });
      } catch (err) {
        notifyError({ operation: 'Move failed', error: err });
      }
    },
    [analytics, tabs, markTabSaved, movePreviewTarget, renameTab]
  );

  const handleAddExternalFiles = useCallback(
    async (files: Record<string, string>, targetFolderPath: string) => {
      const store = getProjectStore().getState();
      const existing = new Set(Object.keys(store.files));
      try {
        const platform = getPlatform();
        for (const [relName, content] of Object.entries(files)) {
          const rawPath = targetFolderPath ? `${targetFolderPath}/${relName}` : relName;
          const finalPath = resolvePathConflict(rawPath, existing);
          existing.add(finalPath);
          store.addFile(finalPath, content, { isVirtual: store.projectRoot === null });
          if (store.projectRoot) {
            const parentDir = finalPath.includes('/')
              ? finalPath.substring(0, finalPath.lastIndexOf('/'))
              : '';
            if (parentDir) await platform.createDirectory(`${store.projectRoot}/${parentDir}`);
            await platform.writeTextFile(`${store.projectRoot}/${finalPath}`, content);
            store.markFileSaved(finalPath, content);
          }
        }
      } catch (err) {
        notifyError({ operation: 'Add external files', error: err });
      }
    },
    []
  );

  // Note: Tree-sitter formatter is initialized in main.tsx for optimal performance

  // Initialize project store with the default untitled file on mount
  useEffect(() => {
    const state = getProjectStore().getState();
    // Only initialize if the project store is empty (no files loaded yet)
    if (Object.keys(state.files).length === 0) {
      const tab = activeTabRef.current;
      // Seed the untitled web project without hydrating workspace state.
      // Explicit file/folder opens should transition out of welcome, but the
      // initial empty project should stay behind the welcome screen.
      state.openProject(null, { [tab.name]: DEFAULT_OPENSCAD_CODE }, tab.name);
    }
  }, []);

  // Keep refs in sync with state
  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  useEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);

  useEffect(() => {
    updateCapturePreview((artifact) => {
      if (artifact.previewKind !== 'svg') return Promise.resolve(null);
      return captureSvgPreviewImage({
        svgSourceUrl: artifact.previewSrc,
        targetWidth: 1200,
        targetHeight: 630,
      });
    });
    return () => updateCapturePreview(null);
  }, [updateCapturePreview]);

  useEffect(() => {
    updatePreviewSceneStyle(previewSceneStyle);
  }, [previewSceneStyle, updatePreviewSceneStyle]);

  useEffect(() => {
    updateUseModelColors(settings.viewer.showModelColors);
  }, [settings.viewer.showModelColors, updateUseModelColors]);

  // Tab switches no longer trigger renders — the render pipeline only renders
  // the pinned render target. Editing any file that the render target includes
  // will trigger a re-render via the project store dependency chain.

  // Source-to-tab and project store sync is handled by handleEditorChange.
  // No separate sync effects needed.

  // Helper function to save file to current path or prompt for new path
  const saveProjectToDirectory = useCallback(async (): Promise<boolean> => {
    try {
      const platform = getPlatform();
      const dirPath = await platform.pickDirectory();
      if (!dirPath) return false;

      const store = getProjectStore().getState();
      const currentSettings = loadSettings();

      // Write all files to the selected directory
      for (const [relativePath, file] of Object.entries(store.files)) {
        let content = file.content;

        if (currentSettings.editor.formatOnSave) {
          try {
            content = await formatOpenScadCode(content, {
              indentSize: currentSettings.editor.indentSize,
              useTabs: currentSettings.editor.useTabs,
            });
            if (content !== file.content) {
              getProjectStore().getState().updateFileContent(relativePath, content);
              getProjectStore().getState().setCustomizerBase(relativePath, content);
            }
          } catch {
            // Continue with unformatted content
          }
        }

        const absolutePath = `${dirPath}/${relativePath}`;
        await platform.writeTextFile(absolutePath, content);
      }

      // Transition project from virtual to disk-backed
      const updatedStore = getProjectStore().getState();
      updatedStore.openProject(
        dirPath,
        Object.fromEntries(
          Object.entries(updatedStore.files).map(([path, file]) => [path, file.content])
        ),
        updatedStore.renderTargetPath ?? DEFAULT_TAB_NAME
      );

      // Update workspace tabs with their new disk paths
      for (const tab of tabsRef.current) {
        const absolutePath = `${dirPath}/${tab.projectPath}`;
        markTabSaved(tab.id, { filePath: absolutePath, name: tab.name });
      }

      requestRender('save', { immediate: true });

      notifySuccess('Project saved to folder', { toastId: 'save-project-dir-success' });
      return true;
    } catch (err) {
      notifyError({
        operation: 'save-project-to-directory',
        error: err,
        fallbackMessage: 'Failed to save project to folder',
        toastId: 'save-project-dir-error',
        logLabel: 'Save project to directory failed',
      });
      return false;
    }
  }, [markTabSaved]);

  const saveFile = useCallback(
    async (promptForPath: boolean = false): Promise<boolean> => {
      try {
        const currentTab = activeTabRef.current;
        const platform = getPlatform();
        const filters = OPENSCAD_FILE_FILTERS;

        const store = getProjectStore().getState();

        // Virtual multi-file project on desktop: redirect to folder save
        if (
          !promptForPath &&
          store.projectRoot === null &&
          Object.keys(store.files).length > 1 &&
          platform.capabilities.hasFileSystem
        ) {
          return saveProjectToDirectory();
        }

        let currentSource = store.files[currentTab.projectPath]?.content ?? '';

        const currentSettings = loadSettings();
        if (currentSettings.editor.formatOnSave) {
          try {
            const formatted = await formatOpenScadCode(currentSource, {
              indentSize: currentSettings.editor.indentSize,
              useTabs: currentSettings.editor.useTabs,
            });
            if (formatted !== currentSource) {
              currentSource = formatted;
              store.updateFileContent(currentTab.projectPath, formatted);
              store.setCustomizerBase(currentTab.projectPath, formatted);
            }
          } catch (err) {
            console.error('[saveFile] Failed to format code:', err);
          }
        }

        let savePath: string | null;
        const suggestedName = currentTab.name || 'untitled';
        if (promptForPath) {
          savePath = await platform.fileSaveAs(currentSource, filters, suggestedName);
        } else {
          savePath = await platform.fileSave(
            currentSource,
            currentTab.filePath,
            filters,
            suggestedName
          );
        }

        if (!savePath) return false;

        const shouldNotifySaveSuccess = promptForPath || !currentTab.filePath;
        const projectRoot = getProjectStore().getState().projectRoot;
        const relativePath = getRelativeProjectPath(projectRoot, savePath);
        const fileName = relativePath || savePath.split('/').pop() || savePath;

        // If the file was renamed (e.g., "Untitled" → "lamp.scad"), update projectStore
        if (fileName !== currentTab.projectPath) {
          movePreviewTarget(currentTab.projectPath, fileName);
          getRenderArtifactState().clearArtifactsForTarget(currentTab.projectPath);
          getProjectStore().getState().renameFile(currentTab.projectPath, fileName);
          renameTab(currentTab.id, fileName, fileName);
        }

        markTabSaved(currentTab.id, {
          filePath: savePath,
          name: fileName,
        });
        getProjectStore().getState().markFileSaved(fileName, currentSource);

        const dockPanel = getDockviewApi()?.getPanel(currentTab.id);
        if (dockPanel) {
          dockPanel.api.setTitle(savePath.split('/').pop() || fileName);
        }

        requestRender('save', { immediate: true });

        analytics.track('file saved', {
          source: promptForPath ? 'save_as' : 'save',
          had_existing_path: Boolean(currentTab.filePath),
          format_on_save: currentSettings.editor.formatOnSave,
          render_after_save: true,
        });

        if (shouldNotifySaveSuccess) {
          notifySuccess('File saved successfully', {
            toastId: 'save-success',
          });
        }

        return true;
      } catch (err) {
        notifyError({
          operation: 'save-file',
          error: err,
          fallbackMessage: 'Failed to save file',
          toastId: 'save-file-error',
          logLabel: '[saveFile] Save failed',
        });
        return false;
      }
    },
    [analytics, markTabSaved, movePreviewTarget, renameTab, saveProjectToDirectory]
  );

  const saveAllFiles = useCallback(async () => {
    const store = getProjectStore().getState();
    const platform = getPlatform();
    const currentSettings = loadSettings();
    const filters = OPENSCAD_FILE_FILTERS;
    let savedCount = 0;

    for (const [relativePath, file] of Object.entries(store.files)) {
      if (!file.isDirty) continue;

      let content = file.content;

      // Auto-format on save if enabled
      if (currentSettings.editor.formatOnSave) {
        try {
          const formatted = await formatOpenScadCode(content, {
            indentSize: currentSettings.editor.indentSize,
            useTabs: currentSettings.editor.useTabs,
          });
          if (formatted !== content) {
            content = formatted;
            getProjectStore().getState().updateFileContent(relativePath, formatted);
            getProjectStore().getState().setCustomizerBase(relativePath, formatted);
          }
        } catch {
          // Continue with unformatted content
        }
      }

      // Build absolute path for desktop projects
      const absolutePath = store.projectRoot ? `${store.projectRoot}/${relativePath}` : null;

      const savePath = await platform.fileSave(content, absolutePath, filters, relativePath);
      if (savePath) {
        getProjectStore().getState().markFileSaved(relativePath, content);

        // Update matching workspace tab if one exists
        const tab = tabsRef.current.find((t) => t.projectPath === relativePath);
        if (tab) {
          markTabSaved(tab.id, { filePath: savePath, name: tab.name });
        }
        savedCount++;
      }
    }

    if (savedCount > 0) {
      requestRender('save', { immediate: true });
      notifySuccess(`Saved ${savedCount} file${savedCount > 1 ? 's' : ''}`, {
        toastId: 'save-all-success',
      });
    }
  }, [markTabSaved]);

  // Track whether the user explicitly chose a directory (persisted setting
  // or ephemeral welcome-screen pick). When true, we use the directory
  // directly instead of creating a random-named subdirectory.
  const [hasEphemeralProjectDir, setHasEphemeralProjectDir] = useState(false);
  const hasCustomProjectDir = !!settings.project.defaultProjectDirectory || hasEphemeralProjectDir;
  const displayProjectDir = resolvedProjectDir
    ? hasCustomProjectDir
      ? resolvedProjectDir
      : `${resolvedProjectDir}/${pendingProjectName}`
    : null;

  /**
   * On desktop, create a project directory on disk and transition the project
   * from virtual to disk-backed. Returns the created directory path, or null
   * if on web or if directory creation failed.
   */
  const initProjectDirectory = useCallback(async (): Promise<string | null> => {
    if (!capabilities.hasFileSystem || !resolvedProjectDir) return null;

    const platform = getPlatform();
    let dirPath: string | null;

    if (hasCustomProjectDir) {
      dirPath = resolvedProjectDir;
    } else {
      // Default base dir — create a random-named subdirectory
      dirPath = await platform.createProjectDirectory(resolvedProjectDir, pendingProjectName);
      // Generate a fresh name for the next project
      setPendingProjectName(generateRandomProjectName());

      if (!dirPath) return null;
    }
    if (!dirPath) return null;

    await openWorkspaceFolderInWindow(dirPath, {
      createIfEmpty: true,
    });

    return dirPath;
  }, [capabilities.hasFileSystem, resolvedProjectDir, pendingProjectName, hasCustomProjectDir]);

  const handleStartWithDraft = useCallback(
    (draftOverride?: AiDraft) => {
      if (draftOverride) {
        setDraft(draftOverride);
      }
      hideWelcomeScreen();

      // Create project directory before submitting AI draft
      void initProjectDirectory().then(() => {
        void submitDraft(draftOverride);
      });
    },
    [hideWelcomeScreen, setDraft, submitDraft, initProjectDirectory]
  );

  const handleStartManually = useCallback(() => {
    hideWelcomeScreen();
    void initProjectDirectory();
  }, [hideWelcomeScreen, initProjectDirectory]);

  const handleChangeProjectDirectory = useCallback(async () => {
    const platform = getPlatform();
    const picked = await platform.pickDirectory();
    if (picked) {
      setResolvedProjectDir(picked);
      setHasEphemeralProjectDir(true);
    }
  }, []);

  const handleOpenCustomizerAiRefine = useCallback(() => {
    if (!draft.text.trim()) {
      setDraftText(t('customizer.refinePrompt'));
    }
    openPanel('ai-chat', 'ai-chat', 'AI');
    window.setTimeout(() => {
      aiPromptPanelRef.current?.focusPrompt();
    }, 0);
  }, [draft.text, setDraftText]);

  const hasCurrentModelApiKey = Boolean(getSelectedUsableAiProviderConfig());
  const requestStepRepair = useStepRepairHandoff({
    activePath: activeTab.projectPath,
    draftText: draft.text,
    setDraftText,
    activateTarget: activateProjectPreviewTarget,
    openComposer: () => {
      openPanel('ai-chat', 'ai-chat', 'AI');
      window.setTimeout(() => aiPromptPanelRef.current?.focusPrompt(), 0);
    },
  });
  const canAttachViewerAnnotation = !isStreaming && !isProcessingAttachments;

  const attachViewerAnnotationFile = useCallback<WorkspaceState['attachViewerAnnotationFile']>(
    async (file) => {
      openPanel('ai-chat', 'ai-chat', 'AI');

      if (!hasCurrentModelApiKey) {
        handleOpenSettingsEntry('ai');
        return { status: 'missing-api-key' };
      }

      if (!canAttachViewerAnnotation) {
        return { status: 'busy' };
      }

      const result = await addDraftFiles([file], 'viewer_annotation');
      if (!result || result.readyCount < 1) {
        return {
          status: 'failed',
          errors: result?.errors ?? ['Failed to add the annotation image.'],
        };
      }

      window.setTimeout(() => {
        aiPromptPanelRef.current?.focusPrompt();
      }, 0);

      return { status: 'attached' };
    },
    [addDraftFiles, canAttachViewerAnnotation, handleOpenSettingsEntry, hasCurrentModelApiKey]
  );

  const handleOpenEditorPanel = useCallback(() => {
    focusEditorPanel();
  }, [focusEditorPanel]);

  const handleOpenEditorFromAi = useCallback(() => {
    focusEditorInAiGroup();
  }, [focusEditorInAiGroup]);

  const handleOpenAiConversation = useCallback(() => {
    openPanelInGroup('ai-chat', 'ai-chat', 'AI', 'editor');
    window.setTimeout(() => {
      aiPromptPanelRef.current?.focusPrompt();
    }, 0);
  }, []);

  const handleOpenPreviewPanel = useCallback(() => {
    getDockviewApi()?.getPanel('preview')?.api.setActive();
  }, []);

  useEffect(() => {
    if (!(import.meta.env.DEV || window.__PLAYWRIGHT__)) return;

    window.__TEST_WORKSPACE__ = {
      openEditor: handleOpenEditorPanel,
      openAi: handleOpenAiConversation,
      openPreview: handleOpenPreviewPanel,
    };

    return () => {
      delete window.__TEST_WORKSPACE__;
    };
  }, [handleOpenAiConversation, handleOpenEditorPanel, handleOpenPreviewPanel]);

  const handleOpenExportDialog = useCallback(() => {
    setRequestedExportFormat(null);
    setShowExportDialog(true);
  }, []);

  const handleExportSourceChange = useCallback((code: string) => {
    const renderTargetPath = getProjectStore().getState().renderTargetPath;
    eventBus.emit('code-updated', {
      code,
      source: 'customizer',
      projectPath: renderTargetPath ?? undefined,
    });
  }, []);

  const handleOpenShareDialog = useCallback(() => {
    if (!isShareEnabled()) {
      return;
    }
    setShowShareDialog(true);
  }, []);

  // Helper function to check for unsaved changes before destructive operations
  // Returns: true if ok to proceed, false if user wants to cancel
  const checkUnsavedChangesRef = useRef<() => Promise<boolean>>();

  checkUnsavedChangesRef.current = async (): Promise<boolean> => {
    const file = getProjectStore().getState().files[activeTabRef.current.projectPath];
    // Compare content directly rather than relying on isDirty — virtual files
    // (web) keep isDirty false to suppress UI indicators, but we still want to
    // warn before discarding in-memory edits.
    const hasUnsavedEdits = file ? file.content !== file.savedContent : false;
    if (!hasUnsavedEdits) return true;

    const platform = getPlatform();

    const wantsToSave = await platform.ask(t('dialog.saveChangesGeneric'), {
      title: t('fileTree.unsavedChanges'),
      kind: 'warning',
      okLabel: t('common.save'),
      cancelLabel: t('common.dontSave'),
    });

    if (wantsToSave) {
      return await saveFile(false);
    } else {
      const confirmDiscard = await platform.confirm(t('dialog.discardChangesConfirm'), {
        title: t('dialog.discardChangesTitle'),
        kind: 'warning',
        okLabel: t('common.discard'),
        cancelLabel: t('common.cancel'),
      });
      return confirmDiscard;
    }
  };

  useEffect(() => {
    const unlistenFns: Array<() => void> = [];

    unlistenFns.push(
      eventBus.on('menu:file:save', async () => {
        await saveFile(false);
      })
    );

    unlistenFns.push(
      eventBus.on('menu:file:save_as', async () => {
        await saveFile(true);
      })
    );

    unlistenFns.push(
      eventBus.on('menu:file:save_all', async () => {
        await saveAllFiles();
      })
    );

    unlistenFns.push(
      eventBus.on('menu:file:export', (format: ExportFormat) => {
        setRequestedExportFormat(format);
        setShowExportDialog(true);
      })
    );

    unlistenFns.push(eventBus.on('menu:file:save_project', () => setProjectPackageMode('export')));
    unlistenFns.push(eventBus.on('menu:file:open_project', () => setProjectPackageMode('import')));

    return () => {
      unlistenFns.forEach((fn) => fn());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analytics, saveAllFiles]);

  useEffect(() => {
    const platform = getPlatform();
    const unlisten = platform.onCloseRequested(async () => {
      const projectFiles = getProjectStore().getState().files;
      const anyDirty = Object.values(projectFiles).some((f) => f.isDirty);
      if (!anyDirty) return true;
      return checkUnsavedChangesRef.current ? await checkUnsavedChangesRef.current() : true;
    });

    return () => {
      unlisten();
    };
  }, []);

  const activeFileDirty = useProjectStore((s) => s.files[activeTab.projectPath]?.isDirty ?? false);
  const anyFileDirty = useProjectStore((s) => Object.values(s.files).some((f) => f.isDirty));
  const activeRenderStatus = activeRender?.status ?? 'idle';

  useEffect(() => {
    const workspaceName = projectRoot
      ? (projectRoot.split('/').filter(Boolean).pop() ?? activeTab.name)
      : activeTab.filePath
        ? activeTab.name
        : 'Untitled Project';
    const dirtyIndicator = activeFileDirty ? '\u2022 ' : '';
    const title = `${dirtyIndicator}${workspaceName} - InnoCAD Studio`;
    getPlatform().setWindowTitle(title);

    if (capabilities.hasFileSystem) {
      void syncDesktopMcpWindowContext({
        title,
        workspaceRoot: projectRoot,
        renderTargetPath,
        showWelcome,
        mode: showWelcome ? 'welcome' : 'ready',
      }).catch((error) => {
        console.error('[App] Failed to sync MCP window context:', error);
      });
    }
  }, [
    activeFileDirty,
    activeTab.filePath,
    activeTab.name,
    capabilities.hasFileSystem,
    projectRoot,
    renderTargetPath,
    showWelcome,
  ]);

  useEffect(() => {
    const platform = getPlatform();
    if ('setDirtyState' in platform) {
      (platform as { setDirtyState: (d: boolean) => void }).setDirtyState(anyFileDirty);
    }
  }, [anyFileDirty]);

  // Watch project directory for external file changes (desktop only)
  useEffect(() => {
    if (!projectRoot) return;
    const platform = getPlatform();
    if (!platform.capabilities.hasFileSystem) return;

    let unwatchFn: (() => void) | null = null;

    platform
      .watchDirectory(projectRoot, (relativePath, content) => {
        const store = getProjectStore().getState();
        if (content === null) {
          // File was deleted externally — only remove if it exists and isn't dirty
          if (relativePath in store.files && !store.files[relativePath].isDirty) {
            store.removeFile(relativePath);
          }
          return;
        }
        // File was created or modified externally
        if (relativePath in store.files) {
          // Only update if the file isn't dirty (don't overwrite unsaved user edits)
          if (!store.files[relativePath].isDirty && store.files[relativePath].content !== content) {
            store.updateFileContent(relativePath, content);
            store.markFileSaved(relativePath, content);
          }
        } else {
          store.addFile(relativePath, content);
          store.markFileSaved(relativePath, content);
        }
      })
      .then((fn) => {
        unwatchFn = fn;
      });

    return () => {
      unwatchFn?.();
    };
  }, [projectRoot]);

  useEffect(() => {
    const unlisten = eventBus.on('render-requested', ({ source }) => {
      requestRender(source === 'ai' ? 'ai_edit' : 'manual', { immediate: true });
    });
    return unlisten;
  }, []);

  useEffect(() => {
    const unlisten = eventBus.on('code-updated', ({ code, source: eventSource, projectPath }) => {
      const store = getProjectStore().getState();
      // Customizer changes target the render target file, not the active editor
      // tab — the user may be viewing a different file while the customizer
      // operates on the render target.
      const targetProjectPath =
        projectPath ??
        (eventSource === 'customizer'
          ? (store.renderTargetPath ?? activeTabRef.current.projectPath)
          : activeTabRef.current.projectPath);
      store.updateFileContent(targetProjectPath, code);
      if (eventSource !== 'customizer') {
        store.setCustomizerBase(targetProjectPath, code);
      }
      // AI mutations request their preview through ensurePreviewReady, which also waits
      // for the geometry evidence. This event only synchronizes editor/customizer state.
      if (eventSource === 'ai') return;
      requestRender(eventSource === 'history' ? 'history_restore' : 'code_update', {
        immediate: true,
      });
    });
    return unlisten;
  }, []);

  const previousSettingsDialogRef = useRef(false);
  useEffect(() => {
    if (showSettingsDialog && !previousSettingsDialogRef.current) {
      analytics.track('settings opened', {
        section: settingsInitialTab ?? 'appearance',
      });
    }
    previousSettingsDialogRef.current = showSettingsDialog;
  }, [analytics, settingsInitialTab, showSettingsDialog]);

  // Global keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // ⌘K or Ctrl+K to focus AI prompt
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        openPanel('ai-chat', 'ai-chat', 'AI');
        setTimeout(() => {
          aiPromptPanelRef.current?.focusPrompt();
        }, 0);
      }
      // ⌘, or Ctrl+, to open settings
      if ((e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault();
        handleOpenSettingsEntry();
      }
      // ⌘T or Ctrl+T for new tab
      if ((e.metaKey || e.ctrlKey) && e.key === 't') {
        e.preventDefault();
        createNewTab();
      }
      // ⌘W or Ctrl+W to close tab
      if ((e.metaKey || e.ctrlKey) && e.key === 'w') {
        e.preventDefault();
        closeTab(activeTabId);
      }
      // ⌘⌥S or Ctrl+Alt+S to save all
      if ((e.metaKey || e.ctrlKey) && e.altKey && e.key === 's') {
        e.preventDefault();
        eventBus.emit('menu:file:save_all');
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [createNewTab, closeTab, activeTabId, handleOpenSettingsEntry]);

  useEffect(() => {
    if (aiError) {
      notifyError({
        operation: 'ai-stream',
        error: aiErrorObject ?? aiError,
        displayMessage: aiError,
        fallbackMessage: 'AI request failed',
        toastId: 'ai-stream-error',
      });
    }
  }, [aiError, aiErrorObject]);

  useEffect(() => {
    const handleWindowError = (event: ErrorEvent) => {
      if (isIgnorableError(event.error ?? event.message)) {
        return;
      }
      notifyError({
        operation: 'unexpected-runtime-error',
        error: event.error ?? event.message,
        fallbackMessage: 'Something went wrong in the app',
        toastId: 'unexpected-runtime-error',
        logLabel: '[App] Unhandled window error',
      });
    };

    const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
      if (isIgnorableError(event.reason)) {
        return;
      }

      notifyError({
        operation: 'unexpected-runtime-error',
        error: event.reason,
        fallbackMessage: 'An unexpected error interrupted the current action',
        toastId: 'unexpected-runtime-error',
        logLabel: '[App] Unhandled promise rejection',
      });
    };

    window.addEventListener('error', handleWindowError);
    window.addEventListener('unhandledrejection', handleUnhandledRejection);

    return () => {
      window.removeEventListener('error', handleWindowError);
      window.removeEventListener('unhandledrejection', handleUnhandledRejection);
    };
  }, []);

  // Listen for conversation history open event from AiPromptPanel
  useEffect(() => {
    const handleOpenConversationHistory = () => {
      if (isMobile || !settings.ui.sidebarConversationVisible) {
        setShowConversationHistory(true);
      }
    };
    window.addEventListener('open-conversation-history', handleOpenConversationHistory);
    return () =>
      window.removeEventListener('open-conversation-history', handleOpenConversationHistory);
  }, [isMobile, settings.ui.sidebarConversationVisible]);

  const dockviewLayoutModeRef = useRef<LayoutMode | null>(null);
  const [workspaceApi, setWorkspaceApi] = useState<DockviewApi | null>(null);

  useEffect(() => {
    if (!isMobileWeb) return;
    setDockviewApi(null);
    setWorkspaceApi(null);
    dockviewLayoutModeRef.current = null;
  }, [isMobileWeb]);

  const onDockviewReady = useCallback(
    (event: DockviewReadyEvent) => {
      const { api } = event;
      setDockviewApi(api);

      const layoutMode: LayoutMode =
        typeof window !== 'undefined' && window.matchMedia(MOBILE_LAYOUT_MEDIA_QUERY).matches
          ? 'mobile'
          : 'desktop';
      const sharePreset = isShareEntry && shareContext ? shareContext.mode : null;
      dockviewLayoutModeRef.current = layoutMode;

      if (!sharePreset) {
        clearSavedLayout();
      }

      addPresetPanels(api, sharePreset ?? 'ai-first', layoutMode);
      if (!capabilities.hasFileSystem && layoutMode === 'desktop' && !sharePreset) {
        restoreWebChatVisibility(api);
      }
      setWorkspaceApi(api);

      let timer: ReturnType<typeof setTimeout> | null = null;
      if (!sharePreset) {
        api.onDidLayoutChange(() => {
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => {
            saveLayout();
          }, 300);
        });
      }
    },
    [isShareEntry, shareContext, capabilities.hasFileSystem]
  );

  useEffect(() => {
    if (showWelcome && !isShareEntry) return;

    const nextLayoutMode: LayoutMode = isMobile ? 'mobile' : 'desktop';
    const currentLayoutMode = dockviewLayoutModeRef.current;
    if (!currentLayoutMode || currentLayoutMode === nextLayoutMode) return;

    const api = getDockviewApi();
    if (!api) return;

    dockviewLayoutModeRef.current = nextLayoutMode;
    const sharePreset = isShareEntry && shareContext ? shareContext.mode : null;
    replacePresetPanels(api, sharePreset ?? 'ai-first', nextLayoutMode);
    if (!capabilities.hasFileSystem && nextLayoutMode === 'desktop' && !sharePreset) {
      restoreWebChatVisibility(api);
    }
  }, [isMobile, isShareEntry, shareContext, showWelcome, capabilities.hasFileSystem]);

  const workspaceState: WorkspaceState = useMemo(
    () => ({
      source: renderTargetContent,
      updateSource: handleEditorChange,
      diagnostics: activeDiagnostics,
      onManualRender: handleManualRender,
      settings,
      editorFocusRequestKey,
      tabs,
      activeTabId,
      onTabClick: switchTab,
      onTabClose: closeTab,
      onNewTab: () => createNewTab(),
      onReorderTabs: reorderTabs,
      previewSrc: activePreviewSrc,
      previewKind: activePreviewKind,
      previewTargets: previewTargetsForPanel,
      onCancelRender: cancelRender,
      isRendering,
      error: activeError,
      renderReady: ready,
      onPreviewVisualReady: isShareEntry ? markSharePreviewReady : undefined,
      isParameterPanelOpen,
      openParameterPanel: () => setIsParameterPanelOpen(true),
      closeParameterPanel: () => setIsParameterPanelOpen(false),
      toggleParameterPanel: () => setIsParameterPanelOpen((current) => !current),
      isStreaming,
      streamingResponse,
      aiRetryStatus: aiRetryStatus ?? null,
      proposedDiff,
      aiError,
      isApplyingDiff,
      messages,
      draft,
      attachments,
      draftErrors,
      draftVisionBlockMessage,
      draftVisionWarningMessage,
      canSubmitDraft,
      isProcessingAttachments,
      currentToolCalls,
      currentModel,
      currentModelVisionSupport,
      requiresVisionModel,
      availableProviders,
      submitDraft,
      setDraftText,
      promptAssist,
      setDraft,
      addDraftFiles,
      removeDraftAttachment,
      hasCurrentModelApiKey,
      canAttachViewerAnnotation,
      attachViewerAnnotationFile,
      cancelStream,
      acceptDiff,
      rejectDiff,
      clearAiError,
      newConversation,
      canUndoNewConversation,
      undoNewConversation,
      loadConversation,
      saveConversation,
      setCurrentModel,
      handleRestoreCheckpoint,
      branchConversation,
      aiPromptPanelRef,
      onAcceptDiff: acceptDiff,
      onRejectDiff: rejectDiff,
      onOpenAiSettings: () => handleOpenSettingsEntry('ai'),
      onOpenCustomizerAiRefine: handleOpenCustomizerAiRefine,
      onOpenEditorPanel: handleOpenEditorPanel,
      onOpenEditorFromAi: handleOpenEditorFromAi,
      onOpenAiConversation: handleOpenAiConversation,
      onOpenExportDialog: handleOpenExportDialog,
    }),
    [
      renderTargetContent,
      handleEditorChange,
      activeDiagnostics,
      handleManualRender,
      settings,
      editorFocusRequestKey,
      tabs,
      activeTabId,
      switchTab,
      closeTab,
      createNewTab,
      reorderTabs,
      activePreviewSrc,
      activePreviewKind,
      previewTargetsForPanel,
      cancelRender,
      isRendering,
      activeError,
      ready,
      isShareEntry,
      markSharePreviewReady,
      isParameterPanelOpen,
      isStreaming,
      streamingResponse,
      aiRetryStatus,
      proposedDiff,
      aiError,
      isApplyingDiff,
      messages,
      draft,
      attachments,
      draftErrors,
      draftVisionBlockMessage,
      draftVisionWarningMessage,
      canSubmitDraft,
      isProcessingAttachments,
      currentToolCalls,
      currentModel,
      currentModelVisionSupport,
      requiresVisionModel,
      availableProviders,
      submitDraft,
      setDraftText,
      promptAssist,
      setDraft,
      addDraftFiles,
      removeDraftAttachment,
      hasCurrentModelApiKey,
      canAttachViewerAnnotation,
      attachViewerAnnotationFile,
      cancelStream,
      acceptDiff,
      rejectDiff,
      clearAiError,
      newConversation,
      canUndoNewConversation,
      undoNewConversation,
      loadConversation,
      saveConversation,
      setCurrentModel,
      handleRestoreCheckpoint,
      branchConversation,
      handleOpenCustomizerAiRefine,
      handleOpenEditorPanel,
      handleOpenEditorFromAi,
      handleOpenAiConversation,
      handleOpenExportDialog,
      handleOpenSettingsEntry,
    ]
  );

  const shouldShowWelcome = showWelcome && !isShareEntry;
  const canUseShare = !capabilities.hasNativeMenu && isShareEnabled();
  const shouldShowShareBanner = Boolean(
    shareOrigin && sharePhase === 'ready' && !isShareBannerDismissed
  );

  const shareBlockingOverlay = shouldBlockShareUi ? (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center"
      data-testid="share-loading-screen"
      style={{ backgroundColor: 'var(--bg-primary)', color: 'var(--text-primary)' }}
    >
      <div
        className="flex w-full max-w-md flex-col items-center text-center rounded-2xl"
        style={{
          backgroundColor: 'var(--bg-secondary)',
          border: '1px solid var(--border-primary)',
          gap: 'var(--space-helper-gap)',
          padding: `var(--space-dialog-padding-y) var(--space-dialog-padding-x)`,
        }}
      >
        <div
          className="h-8 w-8 animate-spin rounded-full border-2"
          style={{
            borderColor: 'var(--border-primary)',
            borderTopColor: 'var(--accent-primary)',
          }}
        />
        <div className="text-lg font-semibold">{t('share.openingTitle')}</div>
        <div className="text-sm" style={{ color: 'var(--text-secondary)' }}>
          {t('share.openingDescription')}
        </div>
      </div>
    </div>
  ) : null;

  const content = shouldShowShareError ? (
    <div
      className="flex h-screen items-center justify-center"
      data-testid="share-error-screen"
      style={{ backgroundColor: 'var(--bg-primary)', color: 'var(--text-primary)' }}
    >
      <div
        className="flex w-full max-w-md flex-col rounded-2xl"
        style={{
          backgroundColor: 'var(--bg-secondary)',
          border: '1px solid var(--border-primary)',
          gap: 'var(--space-section-gap)',
          padding: `var(--space-dialog-padding-y) var(--space-dialog-padding-x)`,
        }}
      >
        <div className="text-lg font-semibold">{t('share.openErrorTitle')}</div>
        <div className="text-sm" style={{ color: 'var(--text-secondary)' }}>
          {shareLoadError}
        </div>
        <div
          className="flex items-center justify-end"
          style={{ gap: 'var(--space-dialog-footer-gap)' }}
        >
          <Button variant="secondary" onClick={skipShareEntry}>
            {t('share.goToEditor')}
          </Button>
          <Button variant="primary" onClick={retryShareLoad}>
            {t('share.retry')}
          </Button>
        </div>
      </div>
    </div>
  ) : shouldShowWelcome ? (
    <div
      className="h-screen"
      data-testid="welcome-container"
      style={{ backgroundColor: 'var(--bg-primary)' }}
    >
      <WelcomeScreen
        promptAssist={promptAssist}
        draft={draft}
        attachments={attachments}
        draftErrors={draftErrors}
        draftVisionBlockMessage={draftVisionBlockMessage}
        draftVisionWarningMessage={draftVisionWarningMessage}
        canSubmitDraft={canSubmitDraft}
        isProcessingAttachments={isProcessingAttachments}
        onDraftTextChange={setDraftText}
        onDraftFilesSelected={(files) => {
          void addDraftFiles(files);
        }}
        onDraftRemoveAttachment={removeDraftAttachment}
        onStartWithDraft={handleStartWithDraft}
        onStartManually={handleStartManually}
        onOpenTemplate={(template) => {
          openTemplateInEditor(template);
        }}
        onOpenCommunity={openCommunity}
        currentModel={currentModel}
        requiresVisionModel={requiresVisionModel}
        availableProviders={availableProviders}
        onModelChange={setCurrentModel}
        onOpenSettings={() => handleOpenSettingsEntry('ai')}
        userSettingsOpen={showUserSettingsDialog}
        onUserSettingsOpenChange={handleUserSettingsOpenChange}
        onOpenPreferences={handleOpenSystemSettingsFromUser}
        projectDirectory={displayProjectDir}
        onChangeProjectDirectory={handleChangeProjectDirectory}
      />
      {isMobileWeb ? (
        <MobileSettingsDialog
          isOpen={showSettingsDialog}
          onClose={() => {
            setShowSettingsDialog(false);
            setSettingsInitialTab(undefined);
            loadModelAndProviders();
          }}
          initialTab={settingsInitialTab}
        />
      ) : (
        <SettingsDialog
          isOpen={showSettingsDialog}
          onClose={() => {
            setShowSettingsDialog(false);
            setSettingsInitialTab(undefined);
            loadModelAndProviders();
          }}
          initialTab={settingsInitialTab}
        />
      )}
    </div>
  ) : (
    <div
      className={`app-shell relative h-screen flex flex-col ${isMobile ? 'mobile-workspace' : ''}`}
      data-testid="app-container"
      style={{ backgroundColor: 'var(--bg-primary)', color: 'var(--text-primary)' }}
    >
      {isMobileWeb ? (
        <MobileWebWorkspace
          workspace={workspaceState}
          projects={mobileProjects}
          activeProjectPath={renderTargetPath ?? activeTab.projectPath}
          previewAvailable={Boolean(activePreviewSrc)}
          isRendering={isRendering}
          renderReady={ready}
          onCreateProject={() => handleCreateFile('', 'project')}
          onSelectProject={handleProjectCardClick}
          onDeleteProject={handleDeleteMobileProject}
          onManualRender={handleManualRender}
          onReloadPage={() => window.location.reload()}
          onOpenSettings={() => handleOpenSettingsEntry()}
          onOpenCommunity={openCommunity}
          onPublishCommunity={openCommunityPublish}
          announcementControl={<AnnouncementCenter />}
          cloudControl={isLoggedIn ? <SaveToCloudButton autoSave={autoSave} /> : undefined}
          accountControl={
            isLoggedIn ? (
              <UserMenu
                accountOpen={showUserSettingsDialog}
                accountFocusRedemption={newUserGuideFocusPlanCredits}
                onAccountOpenChange={handleUserSettingsOpenChange}
                onOpenPreferences={handleOpenSystemSettingsFromUser}
              />
            ) : (
              <LoginButton />
            )
          }
        />
      ) : (
        <>
          <header
            className={`glass-header absolute inset-x-0 top-0 z-30 flex items-center gap-1.5 ${!capabilities.hasFileSystem && !isMobile ? 'workspace-web-header' : ''} ${
              isMobile ? 'app-header' : 'h-[52px]'
            }`}
            style={{
              borderBottom: '1px solid var(--border-subtle)',
            }}
          >
            {isMobile ? (
              <>
                <div className="mobile-workspace-header__brand">
                  <BrandLogo compact />
                  <span title={activeTab.name}>{activeTab.name}</span>
                </div>

                <div className="flex-1" />

                {isRendering && (
                  <div data-testid="render-spinner" className="mobile-workspace-header__status">
                    <div
                      className="animate-spin h-3 w-3 border-2 rounded-full"
                      style={{
                        borderColor: 'var(--border-primary)',
                        borderTopColor: 'var(--accent-primary)',
                      }}
                    />
                    <span>{t('mobileWorkspace.rendering')}</span>
                  </div>
                )}

                {isLoggedIn ? (
                  <div className="mobile-workspace-header__account">
                    <UserMenu
                      accountOpen={showUserSettingsDialog}
                      accountFocusRedemption={newUserGuideFocusPlanCredits}
                      onAccountOpenChange={handleUserSettingsOpenChange}
                      onOpenPreferences={handleOpenSystemSettingsFromUser}
                    />
                  </div>
                ) : null}

                <ImportModelControl onImported={handleOpenPreviewPanel} />
                <MobileWorkspaceMenu
                  canRender={!isRendering && ready}
                  canExport={!isRendering && ready}
                  onRender={handleManualRender}
                  onSave={() => eventBus.emit('menu:file:save')}
                  onUndo={() => void handleUndo()}
                  onRedo={() => void handleRedo()}
                  onExport={() => setShowExportDialog(true)}
                  onShare={canUseShare ? handleOpenShareDialog : undefined}
                  onPublish={openCommunityPublish}
                  onSettings={() => handleOpenSettingsEntry()}
                  onHome={() => {
                    if (capabilities.hasNativeMenu) showWelcomeScreen();
                    else window.location.assign('/home/');
                  }}
                  onCommunity={openCommunity}
                  announcementControl={<AnnouncementCenter />}
                  cloudControl={isLoggedIn ? <SaveToCloudButton autoSave={autoSave} /> : undefined}
                  loginControl={!isLoggedIn ? <LoginButton /> : undefined}
                />
              </>
            ) : (
              <>
                <div className="workspace-header-brand flex h-full items-center px-3">
                  <BrandLogo compact />
                </div>

                {!capabilities.hasFileSystem && (
                  <WorkspacePanelControls
                    api={workspaceApi}
                    projectsVisible={settings.ui.fileTreeVisible}
                    onProjectsVisibilityChange={(visible) =>
                      updateSetting('ui', { fileTreeVisible: visible })
                    }
                  />
                )}

                {!capabilities.hasNativeMenu && (
                  <WebMenuBar
                    onExport={() => setShowExportDialog(true)}
                    onShare={canUseShare ? handleOpenShareDialog : undefined}
                    onSettings={() => handleOpenSettingsEntry()}
                    onUndo={handleUndo}
                    onRedo={handleRedo}
                    hasMultipleFiles={hasMultipleFiles}
                  />
                )}

                {/* In flow between the menus and the actions, so the actions never cover it. */}
                <div className="flex min-w-0 flex-1 justify-center px-3">
                  <WorkspaceModelStatus
                    projectFileId={renderTargetProjectFileId}
                    projectPath={renderTargetPath ?? activeTab.projectPath}
                    isRendering={isRendering}
                    renderStatus={activeRenderStatus}
                  />
                </div>

                <div className="workspace-header-actions flex items-center gap-1.5 px-3 py-1 shrink-0">
                  <Button
                    data-testid="render-button"
                    aria-label="渲染 (⌘↵)"
                    title="渲染 (⌘↵)"
                    variant="primary"
                    onClick={() => handleManualRender()}
                    disabled={isRendering || !ready}
                    size="sm"
                    className="text-xs px-2.5 py-1"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <TbPlayerPlayFilled size={11} />
                      <span className="hidden lg:inline">渲染 (⌘↵)</span>
                    </span>
                  </Button>

                  <ImportModelControl onImported={handleOpenPreviewPanel} />
                  <Button
                    data-testid="export-button"
                    aria-label="导出"
                    title="导出"
                    variant="secondary"
                    onClick={() => setShowExportDialog(true)}
                    size="sm"
                    disabled={isRendering || !ready}
                    className="text-xs px-2 py-1"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <TbDownload size={14} />
                      <span className="hidden lg:inline">导出</span>
                    </span>
                  </Button>
                  <SaveToCloudButton autoSave={autoSave} />

                  <WorkspaceMoreActions>
                    <AnnouncementCenter />

                    {shouldEnableNewUserGuide && settings.debug.developerModeEnabled ? (
                      <Button
                        data-testid="view-user-guide-button"
                        variant="secondary"
                        onClick={handleViewNewUserGuide}
                        size="sm"
                        className="px-2 py-1 text-xs"
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <TbMap2 size={14} />
                          <span>{t('newUserGuide.viewGuide')}</span>
                        </span>
                      </Button>
                    ) : null}

                    {canUseShare && (
                      <Button
                        data-testid="share-button"
                        variant="secondary"
                        onClick={handleOpenShareDialog}
                        size="sm"
                        disabled={isRendering || !ready}
                        className="text-xs px-2 py-1"
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <TbShare3 size={14} />
                          <span>{t('share.buttonLabel')}</span>
                        </span>
                      </Button>
                    )}

                    {communityEnabled && (
                      <Button
                        data-testid="community-publish-button"
                        aria-label="发布到社区"
                        variant="secondary"
                        onClick={() => setShowCommunityPublishDialog(true)}
                        size="sm"
                        disabled={isRendering || !ready || !isLoggedIn}
                        title={!isLoggedIn ? '登录后发布到社区' : '发布到社区'}
                        className="text-xs px-2 py-1"
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <TbUpload size={14} />
                          <span>发布到社区</span>
                        </span>
                      </Button>
                    )}
                  </WorkspaceMoreActions>

                  <div
                    style={{
                      width: '1px',
                      height: '16px',
                      backgroundColor: 'var(--border-subtle)',
                    }}
                  />

                  {!capabilities.hasNativeMenu && communityEnabled && (
                    <HeaderIconLink
                      href="/community"
                      title="浏览社区模型"
                      ariaLabel="模型社区"
                      label="社区"
                      openInNewTab={false}
                    >
                      <TbUsers size={16} aria-hidden />
                    </HeaderIconLink>
                  )}

                  {!capabilities.hasNativeMenu && (
                    <HeaderIconLink
                      href="/home/"
                      title="回到首页"
                      ariaLabel="回到首页"
                      openInNewTab={false}
                    >
                      <HomeIcon size={16} />
                    </HeaderIconLink>
                  )}

                  <IconButton
                    data-testid="settings-button"
                    onClick={() => handleOpenSettingsEntry()}
                    size="sm"
                    title={`${isLoggedIn ? t('userMenu.accountSettings') : t('common.settings')} (⌘,)`}
                    aria-label={isLoggedIn ? t('userMenu.accountSettings') : t('common.settings')}
                  >
                    <SettingsGearIcon size={16} />
                  </IconButton>

                  {isLoggedIn ? (
                    <UserMenu
                      accountOpen={showUserSettingsDialog}
                      accountFocusRedemption={newUserGuideFocusPlanCredits}
                      onAccountOpenChange={handleUserSettingsOpenChange}
                      onOpenPreferences={handleOpenSystemSettingsFromUser}
                    />
                  ) : (
                    <LoginButton />
                  )}
                </div>
                <WindowControls />
              </>
            )}
          </header>

          {shouldShowShareBanner && shareOrigin && (
            <div className="workspace-under-header shrink-0">
              <ShareBanner
                origin={shareOrigin}
                onShareRemix={handleOpenShareDialog}
                onDismiss={dismissShareBanner}
              />
            </div>
          )}

          <WorkspaceComposerNavigationProvider enabled={!capabilities.hasFileSystem && !isMobile}>
            <div className="flex-1 overflow-hidden flex">
              {!isMobile && (
                <WorkspaceSidebar
                  activeTabId={activeTabId}
                  activeFilePath={activeTab.projectPath}
                  onCreateProject={() => handleCreateFile('', 'project')}
                  onProjectClick={handleProjectCardClick}
                  onNewConversation={newConversation}
                  onLoadConversation={loadConversation}
                  onFileClick={handleFileTreeClick}
                  onRenameFile={handleRenameFile}
                  onDeleteFile={handleDeleteFile}
                  onDeleteProject={handleDeleteProject}
                  onPreviewProjectVersion={handlePreviewProjectVersion}
                  onDeleteFolder={handleDeleteFolder}
                  onSetRenderTarget={handleSetRenderTarget}
                  onCreateFile={handleCreateFile}
                  onCreateFolder={handleCreateFolder}
                  onMoveItem={handleMoveItem}
                  onAddExternalFiles={handleAddExternalFiles}
                  collapsed={!settings.ui.fileTreeVisible}
                  onToggleCollapse={handleToggleFileTree}
                  width={settings.ui.fileTreeWidth}
                />
              )}
              <div className="flex-1 overflow-hidden">
                <WorkspaceProvider value={workspaceState}>
                  <div className="ai-first-workspace relative h-full overflow-hidden">
                    <DockviewReact
                      components={panelComponents}
                      tabComponents={tabComponents}
                      defaultTabComponent={WorkspaceTab}
                      onReady={onDockviewReady}
                      className="dockview-theme-openscad"
                      disableFloatingGroups={true}
                    />
                    <WorkspaceFloatingCustomizer />
                  </div>
                </WorkspaceProvider>
              </div>
            </div>
          </WorkspaceComposerNavigationProvider>
        </>
      )}

      {projectPackageMode && (
        <ProjectPackageDialog
          key={projectPackageMode}
          mode={projectPackageMode}
          onClose={() => setProjectPackageMode(null)}
        />
      )}
      <ExportDialog
        key={renderTargetPath}
        isOpen={showExportDialog}
        onClose={() => {
          setShowExportDialog(false);
          setRequestedExportFormat(null);
        }}
        source={renderTargetContent}
        workingDir={projectRoot}
        previewKind={activePreviewKind}
        initialFormat={requestedExportFormat}
        onSourceChange={handleExportSourceChange}
        onRequestStepRepair={(diagnostic) => {
          requestStepRepair(renderTargetPath, diagnostic);
        }}
      />
      <ShareDialog
        isOpen={showShareDialog}
        onClose={() => setShowShareDialog(false)}
        source={renderTargetContent}
        tabName={activeTab.name}
        forkedFrom={shareOrigin?.shareId ?? null}
        capturePreview={() =>
          captureCurrentPreview({
            viewerId: MAIN_PREVIEW_VIEWER_ID,
            svgSourceUrl: activePreviewKind === 'svg' ? activePreviewSrc : null,
            targetWidth: 1200,
            targetHeight: 630,
          })
        }
        preview3dUrl={activePreviewKind === 'mesh' ? activePreviewSrc : null}
        previewKind={activePreviewKind}
        useModelColors={settings.viewer.showModelColors}
      />

      <CommunityPublishDialog
        isOpen={communityEnabled && showCommunityPublishDialog}
        onClose={() => setShowCommunityPublishDialog(false)}
        title={getProjectDisplayName(renderTargetProjectFileId, renderTargetPath)}
        sourceCode={communitySnapshot.sourceCode}
        files={communitySnapshot.files}
        renderTarget={communitySnapshot.renderTarget}
        snapshotError={communitySnapshot.error}
        previewContext={{
          artifact: activeRenderArtifact,
          renderFiles: Object.fromEntries(
            Object.entries(projectFiles).map(([path, file]) => [path, file.content])
          ),
          workingDir: projectRoot,
        }}
        // The editor's local file IDs are opaque strings, while the cloud project API expects
        // a numeric project ID. Send the immutable source snapshot until a cloud binding is
        // available so local and unsaved projects can still be published safely.
        projectId={null}
      />

      {isMobileWeb ? (
        <MobileSettingsDialog
          isOpen={showSettingsDialog}
          onClose={() => {
            setShowSettingsDialog(false);
            setSettingsInitialTab(undefined);
            loadModelAndProviders();
          }}
          initialTab={settingsInitialTab}
        />
      ) : (
        <SettingsDialog
          isOpen={showSettingsDialog}
          onClose={() => {
            setShowSettingsDialog(false);
            setSettingsInitialTab(undefined);
            loadModelAndProviders();
          }}
          initialTab={settingsInitialTab}
        />
      )}

      <ConversationHistory
        isOpen={showConversationHistory}
        onClose={() => setShowConversationHistory(false)}
        onLoadConversation={(conversationId) => {
          loadConversation(conversationId);
          setShowConversationHistory(false);
        }}
      />
    </div>
  );

  return (
    <TooltipProvider>
      {content}
      {shareBlockingOverlay}
      <NewUserGuide
        enabled={shouldEnableNewUserGuide}
        isWelcomeVisible={shouldShowWelcome}
        isLoggedIn={isLoggedIn}
        replayRequest={newUserGuideReplayRequest}
        onStepChange={handleNewUserGuideStepChange}
      />
      <Toaster
        richColors
        position="bottom-right"
        toastOptions={{
          style: {
            background: 'var(--bg-elevated)',
            color: 'var(--text-primary)',
            border: '1px solid var(--border-primary)',
          },
        }}
      />
    </TooltipProvider>
  );
}

/** Lightweight pathname switch for the public community surface. Keeping it outside the
 * editor component prevents the CAD workers and Dockview layout from mounting on /community. */
function App() {
  const [path, setPath] = useState(() => window.location.pathname);

  useEffect(() => {
    const onPopState = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  if (path === '/community' || path === '/community/' || path.startsWith('/community/models/')) {
    return <CommunityPage />;
  }

  return <EditorApp />;
}

export default App;
