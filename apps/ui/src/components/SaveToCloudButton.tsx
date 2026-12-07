import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from 'react';
import { TbAlertTriangle, TbCloudCheck, TbCloudDownload, TbCloudOff } from 'react-icons/tb';
import { Button } from './ui';
import { CloudSyncIssuesPanel } from './CloudSyncIssuesPanel';
import { useIsLoggedIn } from '../stores/authStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { getProjectStore, useProjectStore } from '../stores/projectStore';
import {
  listPausedCloudSyncProjects,
  pauseProjectCloudSync,
  resumeProjectCloudSync,
  subscribePausedCloudSyncProjects,
  type PausedCloudSyncProject,
} from '../stores/projectCloudSyncEligibilityStore';
import {
  buildCloudSyncDiagnostics,
  summarizeCloudSyncIssues,
  type CloudSyncIssueSummary,
  type CloudSyncProjectIssue,
} from '../services/cloudSyncIssues';
import { activateProjectFile } from '../services/projectPreviewActivation';
import { notifyError, notifySuccess } from '../utils/notifications';
import { t } from '../i18n';
import type { AutoSaveController } from '../hooks/useAutoSave';

interface SaveToCloudButtonProps {
  autoSave: AutoSaveController;
}

// Re-read on every change notification; the store returns a fresh array, so cache by content.
let pausedSnapshot: PausedCloudSyncProject[] = [];
let pausedSnapshotKey = '';
function getPausedSnapshot(): PausedCloudSyncProject[] {
  const next = listPausedCloudSyncProjects();
  const key = JSON.stringify(next);
  if (key !== pausedSnapshotKey) {
    pausedSnapshotKey = key;
    pausedSnapshot = next;
  }
  return pausedSnapshot;
}

function projectPathForFileId(fileId: string): string | null {
  const files = getProjectStore().getState().files;
  for (const [path, file] of Object.entries(files)) {
    if (file.id === fileId) return path;
  }
  return null;
}

type ToggleTone = 'error' | 'warning' | 'neutral';

const TONE_COLOR: Record<Exclude<ToggleTone, 'neutral'>, string> = {
  error: 'var(--color-error)',
  warning: 'var(--color-warning)',
};

const SYNC_LABEL_KEYS = [
  'saveToCloud.button',
  'saveToCloud.synced',
  'saveToCloud.retry',
  'saveToCloud.saving',
  'saveToCloud.merging',
] as const;

/**
 * Sizes the label to the widest sync state so the header does not shift each time a background
 * sync starts or finishes. The sizers are hidden and excluded from the accessible name.
 */
function StableSyncLabel({ text }: { text: string }) {
  return (
    <span className="cloud-sync-label">
      {SYNC_LABEL_KEYS.map((key) => (
        <span key={key} aria-hidden="true" className="cloud-sync-label-sizer">
          {t(key)}
        </span>
      ))}
      <span>{text}</span>
    </span>
  );
}

function toggleState(summary: CloudSyncIssueSummary): { tone: ToggleTone; label: string } {
  const needsAction = summary.needsActionCount + (summary.conversation ? 1 : 0);
  if (needsAction > 0) {
    return { tone: 'error', label: t('cloudSync.issuesToggle', { count: needsAction }) };
  }
  if (summary.round) return { tone: 'warning', label: t('cloudSync.roundToggle') };
  if (summary.retryingCount > 0) {
    return {
      tone: 'warning',
      label: t('cloudSync.retryingToggle', { count: summary.retryingCount }),
    };
  }
  return {
    tone: 'neutral',
    label: t('cloudSync.pausedToggle', { count: summary.paused.length }),
  };
}

export function SaveToCloudButton({ autoSave }: SaveToCloudButtonProps) {
  const isLoggedIn = useIsLoggedIn();
  const activeTab = useWorkspaceStore((state) =>
    state.activeTabId ? state.tabs.find((tab) => tab.id === state.activeTabId) : undefined
  );
  const pausedEntries = useSyncExternalStore(subscribePausedCloudSyncProjects, getPausedSnapshot);
  const projectFiles = useProjectStore((state) => state.files);
  // Only projects still in the workspace; a removed project's marker is cleared on next sync.
  const paused = useMemo(() => {
    const ids = new Set(Object.values(projectFiles).map((file) => file.id));
    return pausedEntries.filter((project) => ids.has(project.fileId));
  }, [pausedEntries, projectFiles]);
  const summary = useMemo(
    () =>
      summarizeCloudSyncIssues(
        {
          error: autoSave.error,
          retryAt: autoSave.retryAt,
          failedProjects: autoSave.failedProjects,
          unavailableProjectDetails: autoSave.unavailableProjectDetails,
          conversationSync: autoSave.conversationSync,
        },
        paused
      ),
    [
      autoSave.error,
      autoSave.retryAt,
      autoSave.failedProjects,
      autoSave.unavailableProjectDetails,
      autoSave.conversationSync,
      paused,
    ]
  );
  const [isPanelOpen, setPanelOpen] = useState(false);
  const [panelStyle, setPanelStyle] = useState<CSSProperties>({});
  const rootRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelOpen = isPanelOpen && summary.hasIssues;

  const closePanel = useCallback((restoreFocus = false) => {
    setPanelOpen(false);
    if (restoreFocus) window.setTimeout(() => toggleRef.current?.focus(), 0);
  }, []);

  useEffect(() => {
    if (!panelOpen) return;
    const handleOutside = (event: Event) => {
      if (!rootRef.current?.contains(event.target as Node)) closePanel();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      closePanel(true);
    };
    document.addEventListener('pointerdown', handleOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handleOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [closePanel, panelOpen]);

  useLayoutEffect(() => {
    if (!panelOpen) return;
    const updatePosition = () => {
      const root = rootRef.current;
      const panel = panelRef.current;
      if (!root || !panel) return;
      const rect = root.getBoundingClientRect();
      const padding = window.innerWidth <= 760 ? 12 : 16;
      const width = Math.min(380, window.innerWidth - padding * 2);
      const left = Math.min(
        Math.max(padding, rect.right - width),
        window.innerWidth - width - padding
      );
      const height = panel.offsetHeight;
      const below = rect.bottom + 6;
      const top =
        below + height <= window.innerHeight - padding
          ? below
          : Math.max(padding, rect.top - height - 6);
      setPanelStyle({ top, left, width });
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [panelOpen, summary]);

  const handleOpenProject = useCallback(
    (fileId: string) => {
      const path = projectPathForFileId(fileId);
      if (path && activateProjectFile(path)) closePanel();
    },
    [closePanel]
  );

  const handlePause = useCallback(
    (issue: CloudSyncProjectIssue) => {
      if (!issue.fileId) return;
      pauseProjectCloudSync(issue.fileId, issue.projectName);
      notifySuccess(t('cloudSync.pausedToast', { name: issue.projectName }));
      // Re-run the round so the failure it reported (and its retry schedule) clears now.
      autoSave.syncNow();
    },
    [autoSave]
  );

  const handleResume = useCallback(
    (project: PausedCloudSyncProject) => {
      if (!resumeProjectCloudSync(project.fileId)) return;
      notifySuccess(t('cloudSync.resumedToast', { name: project.projectName }));
      autoSave.syncNow();
    },
    [autoSave]
  );

  const handleCopyDiagnostics = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(buildCloudSyncDiagnostics(summary));
      notifySuccess(t('cloudSync.diagnosticsCopied'));
    } catch (error) {
      notifyError({
        operation: 'copy-cloud-sync-diagnostics',
        error,
        capture: false,
        displayMessage: t('cloudSync.diagnosticsCopyFailed'),
      });
    }
  }, [summary]);

  if (!isLoggedIn || !activeTab) return null;

  const conversationError = autoSave.conversationSync?.error
    ? t('saveToCloud.conversationFailure', { error: autoSave.conversationSync.error })
    : null;
  const syncError = autoSave.error ?? conversationError;
  const retryAt = autoSave.retryAt ?? autoSave.conversationSync?.retryAt ?? null;
  const hasRetry = Boolean(syncError);
  const isConversationSyncing = autoSave.conversationSync?.status === 'syncing';
  const isSyncing = autoSave.isSaving || isConversationSyncing;
  const isSynced =
    autoSave.saveTarget === 'cloud' &&
    autoSave.lastSavedAt !== null &&
    (!autoSave.conversationSync || autoSave.conversationSync.status === 'idle');
  const label = hasRetry
    ? t('saveToCloud.retry')
    : isSynced
      ? t('saveToCloud.synced')
      : t('saveToCloud.button');
  const title = syncError
    ? t(retryAt ? 'saveToCloud.retryTitle' : 'saveToCloud.failureTitle', {
        error: syncError,
      })
    : t('saveToCloud.mergeHint');
  const toggle = summary.hasIssues ? toggleState(summary) : null;

  return (
    <div className="cloud-sync-control" ref={rootRef}>
      <Button
        variant="secondary"
        size="sm"
        onClick={autoSave.syncNow}
        isLoading={isSyncing}
        loadingLabel={
          <StableSyncLabel
            text={t(autoSave.isMerging ? 'saveToCloud.merging' : 'saveToCloud.saving')}
          />
        }
        style={{
          gap: 'var(--space-control-gap)',
          color: hasRetry ? 'var(--color-error)' : undefined,
          borderColor: hasRetry ? 'var(--color-error)' : undefined,
        }}
        title={title}
      >
        {hasRetry ? (
          <TbAlertTriangle size={14} aria-hidden />
        ) : isSynced ? (
          <TbCloudCheck size={14} aria-hidden />
        ) : (
          <TbCloudDownload size={14} aria-hidden />
        )}
        <StableSyncLabel text={label} />
      </Button>
      {toggle ? (
        <Button
          ref={toggleRef}
          variant="secondary"
          size="sm"
          className="cloud-sync-issues-toggle"
          data-tone={toggle.tone}
          aria-haspopup="dialog"
          aria-expanded={panelOpen}
          title={t('cloudSync.issuesToggleTitle')}
          onClick={() => setPanelOpen((open) => !open)}
          style={{
            gap: 'var(--space-1)',
            ...(toggle.tone === 'neutral'
              ? {}
              : {
                  color: TONE_COLOR[toggle.tone],
                  borderColor: TONE_COLOR[toggle.tone],
                }),
          }}
        >
          {toggle.tone === 'neutral' ? (
            <TbCloudOff size={13} aria-hidden />
          ) : (
            <TbAlertTriangle size={13} aria-hidden />
          )}
          {toggle.label}
        </Button>
      ) : null}
      {panelOpen ? (
        <CloudSyncIssuesPanel
          ref={panelRef}
          summary={summary}
          lastSavedAt={autoSave.saveTarget === 'cloud' ? autoSave.lastSavedAt : null}
          isSyncing={isSyncing}
          style={panelStyle}
          onRetry={autoSave.syncNow}
          onOpenProject={handleOpenProject}
          canOpenProject={(fileId) => projectPathForFileId(fileId) !== null}
          onPause={handlePause}
          onResume={handleResume}
          onCopyDiagnostics={() => void handleCopyDiagnostics()}
          onClose={() => closePanel(true)}
        />
      ) : null}
    </div>
  );
}
