import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import type { IDockviewPanelProps, IDockviewPanelHeaderProps } from 'dockview';
import { TbCode, TbEye, TbSparkles, TbTerminal2 } from 'react-icons/tb';
import type { IconType } from 'react-icons';
import { Editor } from '../Editor';
import { Preview } from '../Preview';
import { AiPromptPanel, type AiPromptPanelRef } from '../AiPromptPanel';
import {
  WorkspaceComposerNavigationSlot,
  WorkspaceProjectHeadingSlot,
  useWorkspaceProjectHeadingEnabled,
} from '../../contexts/WorkspaceComposerNavigationContext';
import { DiagnosticsPanel } from '../DiagnosticsPanel';
import { DiffViewer } from '../DiffViewer';
import { CustomizerPanel } from '../CustomizerPanel';
import { PanelErrorBoundary } from '../ErrorBoundary';
import { useWorkspace } from '../../contexts/WorkspaceContext';
import { useFullscreenElement } from '../../hooks/useFullscreen';
import { useProjectStore } from '../../stores/projectStore';
import { isExportValidationError } from '../../services/exportErrors';
import { exportModelWithContext } from '../../services/exportService';
import { t } from '../../i18n';
import { getPlatform } from '../../platform';
import { notifyError } from '../../utils/notifications';
import { MAIN_PREVIEW_VIEWER_ID } from '../../utils/capturePreview';
import { useAnalytics } from '../../analytics/runtime';
import { getExportFilename } from '../../utils/exportFilename';
import { Button } from '../ui';
import { CollapsibleWorkspacePanel } from './CollapsibleWorkspacePanel';
import WorkspacePet from '../workspace-pet/WorkspacePet';
import {
  clampFloatingPanelRect,
  createDefaultFloatingPanelRect,
  moveFloatingPanelRect,
  resizeFloatingPanelRect,
  DEFAULT_FLOATING_PANEL_CONSTRAINTS,
  type FloatingPanelBounds,
  type FloatingPanelConstraints,
  type FloatingPanelRect,
  type FloatingPanelResizeEdges,
} from '../../utils/floatingPanelGeometry';

// The workspace extends under the frosted app header; the floating customizer
// must stay clear of it. Keep in sync with --app-header-h in index.css.
const FLOATING_CUSTOMIZER_CONSTRAINTS: FloatingPanelConstraints = {
  ...DEFAULT_FLOATING_PANEL_CONSTRAINTS,
  topInset: 52,
};
const FLOATING_CUSTOMIZER_EXIT_DURATION_MS = 180;

interface DirectWorkspacePanelProps {
  underAppHeader?: boolean;
  mobileLayout?: boolean;
  collapseControl?: ReactNode;
}

interface DirectConversationPanelProps extends DirectWorkspacePanelProps {
  autoFocusComposer?: boolean;
}

export const WorkspaceEditorContent: React.FC<DirectWorkspacePanelProps> = ({
  underAppHeader = true,
  mobileLayout = false,
}) => {
  const {
    updateSource,
    diagnostics,
    onManualRender,
    settings,
    editorFocusRequestKey,
    tabs,
    activeTabId,
    onTabClick,
    onTabClose,
    onOpenAiConversation,
  } = useWorkspace();
  const activeTab = tabs.find((t) => t.id === activeTabId);
  const editorContent = useProjectStore((s) =>
    activeTab?.projectPath ? (s.files[activeTab.projectPath]?.content ?? '') : ''
  );
  const projectFiles = useProjectStore((s) => s.files);
  const showAiConversationButton = !getPlatform().capabilities.hasFileSystem;
  return (
    <PanelErrorBoundary panelId="editor" panelName="Editor">
      <div
        className={`${underAppHeader ? 'workspace-under-header ' : ''}flex h-full min-h-0 flex-col`}
      >
        {showAiConversationButton && (
          <div
            className="flex shrink-0 justify-end px-3 py-2"
            style={{
              backgroundColor: 'var(--bg-secondary)',
              borderBottom: '1px solid var(--border-subtle)',
            }}
          >
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="gap-1.5"
              onClick={onOpenAiConversation}
              data-testid="editor-open-ai-button"
            >
              <TbSparkles size={14} />
              {t('aiPanel.backToConversation')}
            </Button>
          </div>
        )}
        <div className="min-h-0 flex-1">
          <Editor
            value={editorContent}
            onChange={updateSource}
            activeFileId={activeTabId}
            openTabs={tabs.map((t) => ({
              id: t.id,
              name: t.name,
              isDirty: projectFiles[t.projectPath]?.isDirty ?? false,
            }))}
            onTabClick={onTabClick}
            onTabClose={onTabClose}
            diagnostics={diagnostics.filter((d) => !d.message.match(/^ECHO:/i))}
            onManualRender={onManualRender}
            settings={settings}
            focusRequestKey={editorFocusRequestKey}
            mobileLayout={mobileLayout}
          />
        </div>
      </div>
    </PanelErrorBoundary>
  );
};

const EditorPanel: React.FC<IDockviewPanelProps> = () => <WorkspaceEditorContent />;
export const WorkspacePreviewContent: React.FC<DirectWorkspacePanelProps> = ({
  underAppHeader = true,
  collapseControl,
}) => {
  const {
    updateSource,
    previewSrc,
    previewKind,
    previewTargets,
    isRendering,
    error,
    onPreviewVisualReady,
    onCancelRender,
    hasCurrentModelApiKey,
    canAttachViewerAnnotation,
    attachViewerAnnotationFile,
    isParameterPanelOpen,
    toggleParameterPanel,
    source,
    isStreaming,
    isApplyingDiff,
    onManualRender,
  } = useWorkspace();
  return (
    <PanelErrorBoundary panelId="preview" panelName="Preview">
      {/* full-bleed under the frosted header; viewer top chrome offsets via --viewer-top-inset */}
      <div
        className="panel-under-header h-full min-h-0"
        style={
          {
            '--viewer-top-inset': underAppHeader ? 'var(--app-header-h)' : '0px',
          } as React.CSSProperties
        }
      >
        <Preview
          src={previewSrc}
          kind={previewKind}
          previewTargets={previewTargets}
          isRendering={isRendering}
          error={error}
          viewerId={MAIN_PREVIEW_VIEWER_ID}
          onVisualReady={onPreviewVisualReady}
          onCancelRender={onCancelRender}
          hasCurrentModelApiKey={hasCurrentModelApiKey}
          canAttachViewerAnnotation={canAttachViewerAnnotation}
          onAttachViewerAnnotationFile={attachViewerAnnotationFile}
          parametersOpen={isParameterPanelOpen}
          onToggleParameters={toggleParameterPanel}
          sourceCode={source}
          onSourceCodeChange={updateSource}
          isAgentBusy={isStreaming || isApplyingDiff}
          onModelingRender={onManualRender}
          workspacePanelControl={collapseControl}
        />
      </div>
    </PanelErrorBoundary>
  );
};

const PreviewPanel: React.FC<IDockviewPanelProps> = (props) => (
  <CollapsibleWorkspacePanel {...props} label="建模显示面板">
    {(collapseControl) => <WorkspacePreviewContent collapseControl={collapseControl} />}
  </CollapsibleWorkspacePanel>
);

export const WorkspaceAiConversationContent: React.FC<DirectConversationPanelProps> = ({
  underAppHeader = true,
  autoFocusComposer = true,
  collapseControl,
}) => {
  const ws = useWorkspace();
  const showProjectHeading = useWorkspaceProjectHeadingEnabled();
  return (
    <PanelErrorBoundary panelId="ai-chat" panelName="AI Chat">
      {/* full-bleed under the frosted header: the transcript scrolls beneath it,
          floating actions and initial content offset via --viewer-top-inset */}
      <div
        className="panel-under-header h-full min-h-0"
        data-ai-navigation-boundary
        style={
          {
            '--viewer-top-inset': underAppHeader ? 'var(--app-header-h)' : '0px',
            scrollPaddingTop: underAppHeader ? 'var(--app-header-h)' : '0px',
          } as React.CSSProperties
        }
      >
        <AiPromptPanel
          promptAssist={ws.promptAssist}
          ref={ws.aiPromptPanelRef as React.Ref<AiPromptPanelRef>}
          onSubmit={ws.submitDraft}
          onTextChange={ws.setDraftText}
          onFilesSelected={(files) => {
            void ws.addDraftFiles(files, 'ai_panel');
          }}
          onRemoveAttachment={(attachmentId) => ws.removeDraftAttachment(attachmentId, 'ai_panel')}
          draft={ws.draft}
          attachments={ws.attachments}
          draftErrors={ws.draftErrors}
          draftVisionBlockMessage={ws.draftVisionBlockMessage}
          draftVisionWarningMessage={ws.draftVisionWarningMessage}
          canSubmitDraft={ws.canSubmitDraft}
          isProcessingAttachments={ws.isProcessingAttachments}
          isStreaming={ws.isStreaming}
          streamingResponse={ws.streamingResponse}
          retryStatus={ws.aiRetryStatus}
          errorMessage={ws.aiError}
          onCancel={ws.cancelStream}
          messages={ws.messages}
          onNewConversation={ws.newConversation}
          canUndoNewConversation={ws.canUndoNewConversation}
          onUndoNewConversation={ws.undoNewConversation}
          currentToolCalls={ws.currentToolCalls}
          currentModel={ws.currentModel}
          requiresVisionModel={ws.requiresVisionModel}
          availableProviders={ws.availableProviders}
          onModelChange={ws.setCurrentModel}
          onRestoreCheckpoint={ws.handleRestoreCheckpoint}
          onBranchConversation={ws.branchConversation}
          onEditDraft={ws.setDraft}
          onSubmitDraft={ws.submitDraft}
          onOpenSettings={ws.onOpenAiSettings}
          showEditorButton={
            !getPlatform().capabilities.hasFileSystem &&
            ws.settings.debug.developerModeEnabled &&
            ws.settings.debug.editorEnabled
          }
          showFailedToolCalls={
            ws.settings.debug.developerModeEnabled && ws.settings.debug.showFailedToolCalls
          }
          showTurnTokenUsage={
            ws.settings.debug.developerModeEnabled && ws.settings.debug.showTurnTokenUsage
          }
          showContextJsonButton={
            ws.settings.debug.developerModeEnabled &&
            ws.settings.debug.copyConversationContextEnabled
          }
          onOpenEditor={ws.onOpenEditorFromAi}
          hideToolResults={ws.settings.debug.hideToolResults !== false}
          panelHeading={showProjectHeading ? <WorkspaceProjectHeadingSlot /> : undefined}
          composerNavigation={
            <div className="workspace-composer-meta">
              <WorkspaceComposerNavigationSlot />
              <WorkspacePet
                workspace={{
                  isRendering: ws.isRendering,
                  isApplyingDiff: ws.isApplyingDiff,
                  renderError: ws.error,
                  renderResultKey: ws.previewSrc,
                  isParameterPanelOpen: ws.isParameterPanelOpen,
                  fileId: ws.activeTabId,
                }}
                isStreaming={ws.isStreaming}
                isProcessingAttachments={ws.isProcessingAttachments}
                errorMessage={ws.aiError}
                messages={ws.messages}
                currentToolCalls={ws.currentToolCalls}
                onUseSuggestion={ws.setDraftText}
              />
            </div>
          }
          workspacePanelControl={collapseControl}
          autoFocusComposer={autoFocusComposer}
        />
      </div>
    </PanelErrorBoundary>
  );
};

const AiChatPanel: React.FC<IDockviewPanelProps> = (props) => (
  <CollapsibleWorkspacePanel {...props} label="AI 对话面板">
    {(collapseControl) => <WorkspaceAiConversationContent collapseControl={collapseControl} />}
  </CollapsibleWorkspacePanel>
);

const ConsolePanel: React.FC<IDockviewPanelProps> = () => {
  const { diagnostics } = useWorkspace();
  return (
    <PanelErrorBoundary panelId="console" panelName="Console">
      <div className="workspace-under-header h-full min-h-0">
        <DiagnosticsPanel diagnostics={diagnostics} />
      </div>
    </PanelErrorBoundary>
  );
};

const DiffViewerPanel: React.FC<IDockviewPanelProps> = () => {
  const { source, acceptDiff, rejectDiff, isApplyingDiff } = useWorkspace();
  return (
    <PanelErrorBoundary panelId="diff-viewer" panelName="Diff Viewer">
      <div className="workspace-under-header h-full min-h-0">
        <DiffViewer
          oldCode={source}
          newCode={source}
          onAccept={acceptDiff}
          onReject={rejectDiff}
          isApplying={isApplyingDiff}
        />
      </div>
    </PanelErrorBoundary>
  );
};

interface CustomizerPanelContentProps {
  presentation?: 'dock' | 'floating';
  onClose?: () => void;
  floatingDragHandleProps?: React.HTMLAttributes<HTMLDivElement> & {
    'data-testid'?: string;
  };
}

export function CustomizerPanelContent({
  presentation = 'dock',
  onClose,
  floatingDragHandleProps,
}: CustomizerPanelContentProps) {
  const {
    source,
    previewKind,
    previewSrc,
    isRendering,
    error,
    diagnostics,
    settings,
    renderReady,
    onOpenCustomizerAiRefine,
    onOpenEditorPanel,
    onOpenExportDialog,
  } = useWorkspace();

  const renderTargetBaselineCode = useProjectStore((s) =>
    s.renderTargetPath ? (s.files[s.renderTargetPath]?.customizerBaseContent ?? source) : source
  );
  const analytics = useAnalytics();
  const [isDownloadingSvg, setIsDownloadingSvg] = useState(false);

  const handleDownloadSvg = useCallback(async () => {
    if (isDownloadingSvg) return;
    setIsDownloadingSvg(true);
    try {
      const exportBytes = await exportModelWithContext({
        format: 'svg',
        source,
        library: settings.library,
      });
      await getPlatform().fileExport(exportBytes, getExportFilename('svg'), [
        { name: 'SVG Files', extensions: ['svg'] },
      ]);
      analytics.track('file exported', { format: 'svg' });
    } catch (err) {
      notifyError({
        operation: 'export-file',
        error: err,
        capture: !isExportValidationError(err),
        fallbackMessage: 'SVG export failed',
        toastId: 'export-error',
        logLabel: 'SVG export failed',
      });
    } finally {
      setIsDownloadingSvg(false);
    }
  }, [isDownloadingSvg, source, analytics, settings.library]);

  return (
    <PanelErrorBoundary panelId="customizer" panelName="Customizer">
      <div
        className="h-full"
        style={{
          // floating: stay transparent so the shell's frosted-glass surface shows through
          backgroundColor: presentation === 'floating' ? 'transparent' : 'var(--bg-secondary)',
        }}
      >
        <CustomizerPanel
          code={source}
          baselineCode={renderTargetBaselineCode}
          presentation={presentation}
          onClose={onClose}
          isCustomizerFirstMode={settings.ui.defaultLayoutPreset === 'customizer-first'}
          previewKind={previewKind}
          previewAvailable={Boolean(previewSrc)}
          isRendering={isRendering}
          hasRenderErrors={
            Boolean(error) || diagnostics.some((entry) => entry.severity === 'error')
          }
          renderReady={renderReady}
          onRefineWithAi={onOpenCustomizerAiRefine}
          onEditCode={onOpenEditorPanel}
          onDownloadStl={onOpenExportDialog}
          isDownloadingStl={false}
          onDownloadSvg={handleDownloadSvg}
          isDownloadingSvg={isDownloadingSvg}
          floatingDragHandleProps={floatingDragHandleProps}
        />
      </div>
    </PanelErrorBoundary>
  );
}

const CustomizerPanelWrapper: React.FC<IDockviewPanelProps> = () => (
  <div className="workspace-under-header h-full min-h-0">
    <CustomizerPanelContent />
  </div>
);

interface FloatingPanelPointerInteraction {
  kind: 'drag' | 'resize';
  pointerId: number;
  startClientX: number;
  startClientY: number;
  startRect: FloatingPanelRect;
  edges?: FloatingPanelResizeEdges;
}

interface FloatingPanelResizeHandle {
  id: string;
  edges: FloatingPanelResizeEdges;
  className: string;
  keyboardLabel?: string;
}

const FLOATING_PANEL_RESIZE_HANDLES: FloatingPanelResizeHandle[] = [
  {
    id: 'top',
    edges: { top: true },
    className: 'absolute left-4 right-4 top-0 h-1.5 cursor-ns-resize',
  },
  {
    id: 'right',
    edges: { right: true },
    className: 'absolute bottom-4 right-0 top-4 w-1.5 cursor-ew-resize',
  },
  {
    id: 'bottom',
    edges: { bottom: true },
    className: 'absolute bottom-0 left-4 right-4 h-1.5 cursor-ns-resize',
  },
  {
    id: 'left',
    edges: { left: true },
    className: 'absolute bottom-4 left-0 top-4 w-1.5 cursor-ew-resize',
  },
  {
    id: 'top-left',
    edges: { top: true, left: true },
    className: 'absolute left-0 top-0 h-4 w-4 cursor-nwse-resize',
  },
  {
    id: 'top-right',
    edges: { top: true, right: true },
    className: 'absolute right-0 top-0 h-4 w-4 cursor-nesw-resize',
  },
  {
    id: 'bottom-left',
    edges: { bottom: true, left: true },
    className:
      'absolute bottom-0 left-0 h-5 w-5 cursor-nesw-resize focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]',
    keyboardLabel: '从左下角调整参数面板大小',
  },
  {
    id: 'bottom-right',
    edges: { bottom: true, right: true },
    className:
      'absolute bottom-0 right-0 h-5 w-5 cursor-nwse-resize focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]',
    keyboardLabel: '从右下角调整参数面板大小',
  },
];

function getFloatingPanelBounds(panel: HTMLElement | null): FloatingPanelBounds | null {
  const container = panel?.parentElement;
  if (!container) return null;

  const rect = container.getBoundingClientRect();
  const width = container.clientWidth || rect.width;
  const height = container.clientHeight || rect.height;

  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

export function WorkspaceFloatingCustomizer() {
  const { isParameterPanelOpen, closeParameterPanel } = useWorkspace();
  // While the preview is in browser fullscreen, only the fullscreen subtree is
  // visible — portal the panel into it so 参数 keeps working there.
  const fullscreenElement = useFullscreenElement();
  const [shouldRender, setShouldRender] = useState(isParameterPanelOpen);
  const [isVisible, setIsVisible] = useState(false);
  const [panelRect, setPanelRect] = useState<FloatingPanelRect | null>(null);
  const [activeInteraction, setActiveInteraction] = useState<'dragging' | 'resizing' | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const panelRectRef = useRef<FloatingPanelRect | null>(null);
  const pointerInteractionRef = useRef<FloatingPanelPointerInteraction | null>(null);

  const commitPanelRect = useCallback((nextRect: FloatingPanelRect) => {
    panelRectRef.current = nextRect;
    setPanelRect(nextRect);
  }, []);

  useEffect(() => {
    if (isParameterPanelOpen) {
      setShouldRender(true);
      return;
    }

    pointerInteractionRef.current = null;
    setActiveInteraction(null);
    setIsVisible(false);
    const timer = window.setTimeout(
      () => setShouldRender(false),
      FLOATING_CUSTOMIZER_EXIT_DURATION_MS
    );
    return () => window.clearTimeout(timer);
  }, [isParameterPanelOpen]);

  useEffect(() => {
    if (!shouldRender || !isParameterPanelOpen) return;

    // Mount in the closed state first, then transition on the next frame.
    // Scheduling visibility in the same effect as the mount can run before the
    // browser paints, which makes the entrance appear instantaneous.
    const frame = window.requestAnimationFrame(() => setIsVisible(true));
    return () => window.cancelAnimationFrame(frame);
  }, [isParameterPanelOpen, shouldRender]);

  useLayoutEffect(() => {
    if (!shouldRender) return;

    const panel = panelRef.current;
    const container = panel?.parentElement;
    if (!panel || !container) return;

    const syncPanelToWorkspace = () => {
      const bounds = getFloatingPanelBounds(panel);
      if (!bounds) return;

      commitPanelRect(
        panelRectRef.current
          ? clampFloatingPanelRect(panelRectRef.current, bounds, FLOATING_CUSTOMIZER_CONSTRAINTS)
          : createDefaultFloatingPanelRect(bounds, FLOATING_CUSTOMIZER_CONSTRAINTS)
      );
    };

    syncPanelToWorkspace();
    window.addEventListener('resize', syncPanelToWorkspace);

    if (typeof ResizeObserver === 'undefined') {
      return () => window.removeEventListener('resize', syncPanelToWorkspace);
    }

    const observer = new ResizeObserver(syncPanelToWorkspace);
    observer.observe(container);

    return () => {
      observer.disconnect();
      window.removeEventListener('resize', syncPanelToWorkspace);
    };
    // fullscreenElement: re-clamp against the new container after the panel
    // portals into (or out of) the fullscreen subtree.
  }, [commitPanelRect, shouldRender, fullscreenElement]);

  useEffect(() => {
    if (!isParameterPanelOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeParameterPanel();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [closeParameterPanel, isParameterPanelOpen]);

  const beginPointerInteraction = useCallback(
    (
      event: React.PointerEvent<HTMLDivElement>,
      kind: FloatingPanelPointerInteraction['kind'],
      edges?: FloatingPanelResizeEdges
    ) => {
      if (event.button !== 0 || !panelRectRef.current) return;

      event.preventDefault();
      event.stopPropagation();
      pointerInteractionRef.current = {
        kind,
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startRect: panelRectRef.current,
        edges,
      };
      setActiveInteraction(kind === 'drag' ? 'dragging' : 'resizing');
    },
    []
  );

  const handlePointerMove = useCallback(
    (event: PointerEvent) => {
      const interaction = pointerInteractionRef.current;
      if (!interaction || interaction.pointerId !== event.pointerId) return;

      const bounds = getFloatingPanelBounds(panelRef.current);
      if (!bounds) return;

      event.preventDefault();
      event.stopPropagation();
      const deltaX = event.clientX - interaction.startClientX;
      const deltaY = event.clientY - interaction.startClientY;
      const nextRect =
        interaction.kind === 'drag'
          ? moveFloatingPanelRect(
              interaction.startRect,
              deltaX,
              deltaY,
              bounds,
              FLOATING_CUSTOMIZER_CONSTRAINTS
            )
          : resizeFloatingPanelRect(
              interaction.startRect,
              deltaX,
              deltaY,
              interaction.edges ?? {},
              bounds,
              FLOATING_CUSTOMIZER_CONSTRAINTS
            );

      commitPanelRect(nextRect);
    },
    [commitPanelRect]
  );

  const finishPointerInteraction = useCallback((event: PointerEvent) => {
    const interaction = pointerInteractionRef.current;
    if (!interaction || interaction.pointerId !== event.pointerId) return;

    event.preventDefault();
    event.stopPropagation();
    pointerInteractionRef.current = null;
    setActiveInteraction(null);
  }, []);

  useEffect(() => {
    if (!activeInteraction) return;

    const previousUserSelect = document.body.style.userSelect;
    const previousCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = activeInteraction === 'dragging' ? 'grabbing' : 'nwse-resize';

    window.addEventListener('pointermove', handlePointerMove, { passive: false });
    window.addEventListener('pointerup', finishPointerInteraction);
    window.addEventListener('pointercancel', finishPointerInteraction);

    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', finishPointerInteraction);
      window.removeEventListener('pointercancel', finishPointerInteraction);
      document.body.style.userSelect = previousUserSelect;
      document.body.style.cursor = previousCursor;
    };
  }, [activeInteraction, finishPointerInteraction, handlePointerMove]);

  const getKeyboardDelta = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 40 : 12;
    switch (event.key) {
      case 'ArrowLeft':
        return { x: -step, y: 0 };
      case 'ArrowRight':
        return { x: step, y: 0 };
      case 'ArrowUp':
        return { x: 0, y: -step };
      case 'ArrowDown':
        return { x: 0, y: step };
      default:
        return null;
    }
  }, []);

  const handleDragKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const delta = getKeyboardDelta(event);
      const currentRect = panelRectRef.current;
      const bounds = getFloatingPanelBounds(panelRef.current);
      if (!delta || !currentRect || !bounds) return;

      event.preventDefault();
      event.stopPropagation();
      commitPanelRect(
        moveFloatingPanelRect(
          currentRect,
          delta.x,
          delta.y,
          bounds,
          FLOATING_CUSTOMIZER_CONSTRAINTS
        )
      );
    },
    [commitPanelRect, getKeyboardDelta]
  );

  const handleResizeKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>, edges: FloatingPanelResizeEdges) => {
      const delta = getKeyboardDelta(event);
      const currentRect = panelRectRef.current;
      const bounds = getFloatingPanelBounds(panelRef.current);
      if (!delta || !currentRect || !bounds) return;

      event.preventDefault();
      event.stopPropagation();
      commitPanelRect(
        resizeFloatingPanelRect(
          currentRect,
          delta.x,
          delta.y,
          edges,
          bounds,
          FLOATING_CUSTOMIZER_CONSTRAINTS
        )
      );
    },
    [commitPanelRect, getKeyboardDelta]
  );

  if (!shouldRender) return null;

  const panel = (
    <aside
      ref={panelRef}
      role="dialog"
      aria-label="参数"
      data-testid="floating-parameter-panel"
      data-state={isVisible ? 'open' : 'closed'}
      data-interaction={activeInteraction ?? undefined}
      className="floating-parameter-panel glass-overlay glass-overlay--dense absolute z-50 overflow-hidden border"
      style={{
        left: panelRect?.x ?? 16,
        top: panelRect?.y ?? 16,
        width: panelRect?.width ?? 300,
        height: panelRect?.height ?? 'calc(100% - 5rem)',
        visibility: panelRect ? 'visible' : 'hidden',
        borderColor: 'var(--border-primary)',
        borderRadius: 'var(--radius-xl)',
        boxShadow: '0 22px 70px rgba(68, 54, 35, 0.2), 0 4px 16px rgba(68, 54, 35, 0.1)',
      }}
    >
      <div className="floating-parameter-panel__content h-full">
        <CustomizerPanelContent
          presentation="floating"
          onClose={closeParameterPanel}
          floatingDragHandleProps={{
            role: 'button',
            tabIndex: 0,
            title: '拖动参数面板',
            'aria-label': '拖动参数面板',
            'data-testid': 'floating-parameter-drag-handle',
            className: `touch-none select-none ${
              activeInteraction === 'dragging' ? 'cursor-grabbing' : 'cursor-grab'
            }`,
            onPointerDown: (event) => beginPointerInteraction(event, 'drag'),
            onKeyDown: handleDragKeyDown,
          }}
        />
      </div>

      {FLOATING_PANEL_RESIZE_HANDLES.map((handle) => (
        <div
          key={handle.id}
          role={handle.keyboardLabel ? 'separator' : undefined}
          aria-label={handle.keyboardLabel}
          aria-hidden={handle.keyboardLabel ? undefined : true}
          tabIndex={handle.keyboardLabel ? 0 : undefined}
          data-testid={`floating-parameter-resize-${handle.id}`}
          className={`z-[60] touch-none select-none ${handle.className}`}
          onPointerDown={(event) => beginPointerInteraction(event, 'resize', handle.edges)}
          onKeyDown={
            handle.keyboardLabel ? (event) => handleResizeKeyDown(event, handle.edges) : undefined
          }
        />
      ))}
    </aside>
  );

  return fullscreenElement ? createPortal(panel, fullscreenElement) : panel;
}

// eslint-disable-next-line react-refresh/only-export-components
export const panelComponents: Record<string, React.FC<IDockviewPanelProps>> = {
  editor: EditorPanel,
  preview: PreviewPanel,
  'ai-chat': AiChatPanel,
  console: ConsolePanel,
  'diff-viewer': DiffViewerPanel,
  customizer: CustomizerPanelWrapper,
};

export interface PanelTypeInfo {
  id: string;
  label: string;
  icon: IconType;
}

// eslint-disable-next-line react-refresh/only-export-components
export function getPanelTypes(): PanelTypeInfo[] {
  return [
    { id: 'editor', label: t('panel.editor'), icon: TbCode },
    { id: 'preview', label: t('panel.preview'), icon: TbEye },
    { id: 'ai-chat', label: 'AI', icon: TbSparkles },
    { id: 'console', label: t('panel.console'), icon: TbTerminal2 },
  ];
}

export const WorkspaceTab: React.FC<IDockviewPanelHeaderProps> = (props) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const panelTypes = getPanelTypes();

  const panelId = props.api.id;
  const currentType =
    panelTypes.find((type) => type.id === panelId) ??
    panelTypes.find((type) => panelId.startsWith(type.id));
  const Icon = currentType?.icon;

  const { previewKind } = useWorkspace();
  const isPreviewPanel = currentType?.id === 'preview';
  const dimensionLabel = isPreviewPanel ? (previewKind === 'svg' ? '2D' : '3D') : null;
  const translatedTitle =
    currentType?.id === 'preview'
      ? t('panel.preview')
      : currentType?.id === 'console'
        ? t('panel.console')
        : currentType?.id === 'editor'
          ? t('panel.editor')
          : panelId.startsWith('customizer')
            ? t('panel.customizer')
            : props.api.title;

  const handleTypeChange = useCallback(
    (newTypeId: string) => {
      setMenuOpen(false);
      const newType = panelTypes.find((type) => type.id === newTypeId);
      if (!newType) return;

      const containerApi = props.containerApi;
      const groupId = props.api.group.api.id;
      const oldId = props.api.id;

      const panel = containerApi.getPanel(oldId);
      if (!panel) return;

      containerApi.removePanel(panel);
      containerApi.addPanel({
        id: `${newTypeId}-${Date.now()}`,
        component: newTypeId,
        title: newType.label,
        position: { referenceGroup: groupId },
      });
    },
    [panelTypes, props.api, props.containerApi]
  );

  React.useEffect(() => {
    if (!menuOpen) return;
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [menuOpen]);

  return (
    <div
      className="workspace-tab"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '4px',
        padding: '0 8px',
        height: '100%',
        fontSize: '0.75rem',
        color: 'var(--text-secondary)',
        position: 'relative',
        userSelect: 'none',
        cursor: 'pointer',
      }}
    >
      {/* eslint-disable-next-line no-restricted-syntax -- panel-type icon trigger is a 14px icon button embedded in a dockview tab header (height: 100%); <IconButton>'s h-7 or h-8 sizes are larger than the tab strip allows */}
      <button
        className="workspace-tab__switch"
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setMenuOpen(!menuOpen);
        }}
        style={{
          background: 'none',
          border: 'none',
          cursor: 'pointer',
          padding: '2px',
          fontSize: '0.8rem',
          lineHeight: 1,
          color: 'var(--text-tertiary)',
          display: 'flex',
          alignItems: 'center',
        }}
        title={t('panel.switchType')}
        aria-label={`${t('panel.switchType')}: ${translatedTitle}`}
      >
        {Icon && <Icon size={14} />}
      </button>
      <span className="workspace-tab__mobile-icon" aria-hidden>
        {Icon && <Icon size={17} />}
      </span>
      <span
        className="workspace-tab__label"
        style={{
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {translatedTitle}
        {dimensionLabel && (
          <span style={{ color: 'var(--text-tertiary)', marginLeft: '4px' }}>
            ({dimensionLabel})
          </span>
        )}
      </span>

      {menuOpen && (
        <div
          ref={menuRef}
          style={{
            position: 'absolute',
            top: '100%',
            left: 0,
            zIndex: 1000,
            background: 'var(--bg-secondary)',
            border: '1px solid var(--border-primary)',
            borderRadius: 'var(--radius-md)',
            boxShadow: '0 4px 12px rgba(0,0,0,0.3)',
            minWidth: '160px',
            padding: '4px 0',
          }}
        >
          {/* eslint-disable no-restricted-syntax -- panel-type menu items use imperative inline style overrides on hover and match the dockview dropdown container's raw styling; migrating to <Button> would fight the dropdown's compact padding */}
          {panelTypes.map((type) => (
            <button
              key={type.id}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleTypeChange(type.id);
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                width: '100%',
                padding: '6px 12px',
                background: type.id === currentType?.id ? 'var(--bg-tertiary)' : 'transparent',
                border: 'none',
                color:
                  type.id === currentType?.id ? 'var(--text-primary)' : 'var(--text-secondary)',
                fontSize: '0.8rem',
                cursor: 'pointer',
                textAlign: 'left',
                fontFamily: 'inherit',
              }}
              onMouseEnter={(e) => {
                if (type.id !== currentType?.id) {
                  e.currentTarget.style.background = 'var(--bg-tertiary)';
                }
              }}
              onMouseLeave={(e) => {
                if (type.id !== currentType?.id) {
                  e.currentTarget.style.background = 'transparent';
                }
              }}
            >
              <span
                style={{
                  width: '16px',
                  textAlign: 'center',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <type.icon size={14} />
              </span>
              <span>{type.label}</span>
            </button>
          ))}
          {/* eslint-enable no-restricted-syntax */}
        </div>
      )}
    </div>
  );
};

// eslint-disable-next-line react-refresh/only-export-components
export const tabComponents: Record<string, React.FC<IDockviewPanelHeaderProps>> = {
  'workspace-tab': WorkspaceTab,
};
