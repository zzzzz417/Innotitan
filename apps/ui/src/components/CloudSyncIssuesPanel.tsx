import { forwardRef, type CSSProperties, type ReactNode } from 'react';
import { TbAlertTriangle, TbCloudOff, TbMessage, TbRefresh, TbX } from 'react-icons/tb';
import { Button, IconButton } from './ui';
import { t } from '../i18n';
import type {
  CloudSyncIssueSummary,
  CloudSyncProjectIssue,
  CloudSyncRoundIssue,
} from '../services/cloudSyncIssues';
import type { PausedCloudSyncProject } from '../stores/projectCloudSyncEligibilityStore';
import './CloudSyncIssuesPanel.css';

export interface CloudSyncIssuesPanelProps {
  summary: CloudSyncIssueSummary;
  lastSavedAt: number | null;
  isSyncing: boolean;
  style?: CSSProperties;
  onRetry: () => void;
  onOpenProject: (fileId: string) => void;
  canOpenProject: (fileId: string) => boolean;
  onPause: (issue: CloudSyncProjectIssue) => void;
  onResume: (project: PausedCloudSyncProject) => void;
  onCopyDiagnostics: () => void;
  onClose: () => void;
}

function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

function formatLimit(bytes: number): string {
  const mib = bytes / (1024 * 1024);
  if (mib >= 1) return `${Number.isInteger(mib) ? mib : mib.toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function issueText(issue: CloudSyncProjectIssue): { title: string; description: string } {
  const message = issue.message.replace(/[。.]\s*$/, '');
  switch (issue.kind) {
    case 'quota':
      return {
        title: t('cloudSync.kind.quota.title'),
        description: t('cloudSync.kind.quota.description'),
      };
    case 'invalid':
      return issue.oversizedFile
        ? {
            title: t('cloudSync.kind.invalidFile.title'),
            description: t('cloudSync.kind.invalidFile.description', {
              path: issue.oversizedFile.path,
              limit: formatLimit(issue.oversizedFile.limitBytes),
            }),
          }
        : {
            title: t('cloudSync.kind.invalid.title'),
            description: t('cloudSync.kind.invalid.description', { message }),
          };
    case 'modeling-conflict':
      return {
        title: t('cloudSync.kind.modelingConflict.title'),
        description: t('cloudSync.kind.modelingConflict.description'),
      };
    case 'cloud-missing':
      return {
        title: t('cloudSync.kind.cloudMissing.title'),
        description: t('cloudSync.kind.cloudMissing.description'),
      };
    default:
      return {
        title: t('cloudSync.kind.rejected.title'),
        description: t('cloudSync.kind.rejected.description', { message }),
      };
  }
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="cloud-sync-panel-section">
      <h3 className="cloud-sync-panel-section-title">{title}</h3>
      {children}
    </section>
  );
}

function RoundCard({
  icon,
  title,
  issue,
  description,
}: {
  icon: ReactNode;
  title: string;
  issue: CloudSyncRoundIssue;
  description: string;
}) {
  return (
    <div className="cloud-sync-issue-card" data-tone="warning">
      <div className="cloud-sync-issue-heading">
        {icon}
        <span className="cloud-sync-issue-title">{title}</span>
      </div>
      <p className="cloud-sync-issue-description">{description}</p>
      {issue.retryAt ? (
        <p className="cloud-sync-issue-meta">
          {t('cloudSync.retryAt', { time: formatTime(issue.retryAt) })}
        </p>
      ) : null}
    </div>
  );
}

export const CloudSyncIssuesPanel = forwardRef<HTMLDivElement, CloudSyncIssuesPanelProps>(
  function CloudSyncIssuesPanel(
    {
      summary,
      lastSavedAt,
      isSyncing,
      style,
      onRetry,
      onOpenProject,
      canOpenProject,
      onPause,
      onResume,
      onCopyDiagnostics,
      onClose,
    },
    ref
  ) {
    const needsAction = summary.projectIssues.filter((issue) => issue.kind !== 'retrying');
    const retrying = summary.projectIssues.filter((issue) => issue.kind === 'retrying');

    return (
      <div
        ref={ref}
        className="cloud-sync-panel"
        role="dialog"
        aria-label={t('cloudSync.panelTitle')}
        style={style}
      >
        <header className="cloud-sync-panel-header">
          <div>
            <h2 className="cloud-sync-panel-title">{t('cloudSync.panelTitle')}</h2>
            {lastSavedAt ? (
              <p className="cloud-sync-panel-subtitle">
                {t('cloudSync.lastSynced', { time: formatTime(lastSavedAt) })}
              </p>
            ) : null}
          </div>
          <IconButton size="sm" onClick={onClose} aria-label={t('cloudSync.action.close')}>
            <TbX size={14} aria-hidden />
          </IconButton>
        </header>

        <div className="cloud-sync-panel-body">
          {summary.round ? (
            <RoundCard
              icon={<TbCloudOff size={14} aria-hidden />}
              title={t('cloudSync.round.title')}
              issue={summary.round}
              description={t('cloudSync.round.description', {
                message: summary.round.message.replace(/[。.]\s*$/, ''),
              })}
            />
          ) : null}

          {needsAction.length > 0 ? (
            <Section title={`${t('cloudSync.section.needsAction')} (${needsAction.length})`}>
              {needsAction.map((issue) => {
                const { title, description } = issueText(issue);
                const fileId = issue.fileId;
                return (
                  <div
                    key={issue.key}
                    className="cloud-sync-issue-card"
                    data-tone="error"
                    data-kind={issue.kind}
                  >
                    <div className="cloud-sync-issue-heading">
                      <TbAlertTriangle size={14} aria-hidden />
                      <span className="cloud-sync-issue-project">{issue.projectName}</span>
                      <span className="cloud-sync-issue-title">{title}</span>
                    </div>
                    <p className="cloud-sync-issue-description">{description}</p>
                    {issue.code !== null ? (
                      <p className="cloud-sync-issue-meta">
                        {t('cloudSync.errorCode', { code: issue.code })}
                      </p>
                    ) : null}
                    {fileId ? (
                      <div className="cloud-sync-issue-actions">
                        {canOpenProject(fileId) ? (
                          <Button size="sm" variant="ghost" onClick={() => onOpenProject(fileId)}>
                            {t('cloudSync.action.openProject')}
                          </Button>
                        ) : null}
                        <Button size="sm" variant="ghost" onClick={() => onPause(issue)}>
                          {t('cloudSync.action.pause')}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </Section>
          ) : null}

          {retrying.length > 0 ? (
            <Section title={`${t('cloudSync.section.retrying')} (${retrying.length})`}>
              <ul className="cloud-sync-issue-list">
                {retrying.map((issue) => (
                  <li key={issue.key} className="cloud-sync-issue-row">
                    <TbRefresh size={12} aria-hidden />
                    <span className="cloud-sync-issue-project">{issue.projectName}</span>
                    <span className="cloud-sync-issue-row-message">{issue.message}</span>
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}

          {summary.conversation ? (
            <RoundCard
              icon={<TbMessage size={14} aria-hidden />}
              title={t('cloudSync.conversation.title')}
              issue={summary.conversation}
              description={summary.conversation.message}
            />
          ) : null}

          {summary.paused.length > 0 ? (
            <Section title={`${t('cloudSync.section.paused')} (${summary.paused.length})`}>
              <p className="cloud-sync-issue-meta">{t('cloudSync.pausedDescription')}</p>
              <ul className="cloud-sync-issue-list">
                {summary.paused.map((project) => (
                  <li key={project.fileId} className="cloud-sync-issue-row">
                    <TbCloudOff size={12} aria-hidden />
                    <span className="cloud-sync-issue-project">{project.projectName}</span>
                    <Button size="sm" variant="ghost" onClick={() => onResume(project)}>
                      {t('cloudSync.action.resume')}
                    </Button>
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}
        </div>

        <footer className="cloud-sync-panel-footer">
          <Button size="sm" variant="ghost" onClick={onCopyDiagnostics}>
            {t('cloudSync.action.copyDiagnostics')}
          </Button>
          <Button size="sm" variant="primary" onClick={onRetry} isLoading={isSyncing}>
            {t('cloudSync.action.retry')}
          </Button>
        </footer>
      </div>
    );
  }
);
