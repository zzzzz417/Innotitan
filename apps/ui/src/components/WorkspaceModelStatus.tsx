import type { RenderStatus } from '../stores/workspaceTypes';
import { useProjectDisplayName } from '../stores/projectMetadataStore';

interface WorkspaceModelStatusProps {
  projectFileId: string | null;
  projectPath: string | null;
  isRendering: boolean;
  renderStatus: RenderStatus;
}

export function WorkspaceModelStatus({
  projectFileId,
  projectPath,
  isRendering,
  renderStatus,
}: WorkspaceModelStatusProps) {
  const projectName = useProjectDisplayName(projectFileId, projectPath);

  return (
    <div
      className="pointer-events-none hidden min-w-0 items-center gap-2 text-xs xl:flex"
      data-testid="workspace-model-title"
      style={{ color: 'var(--text-secondary)' }}
    >
      {isRendering ? (
        <div
          data-testid="render-spinner"
          className="h-3 w-3 shrink-0 animate-spin rounded-full border-2"
          style={{
            borderColor: 'var(--border-primary)',
            borderTopColor: 'var(--accent-primary)',
          }}
        />
      ) : (
        <span
          className="h-1.5 w-1.5 shrink-0 rounded-full"
          style={{
            backgroundColor:
              renderStatus === 'ready'
                ? 'var(--color-success)'
                : renderStatus === 'error'
                  ? 'var(--color-error)'
                  : 'var(--text-tertiary)',
          }}
        />
      )}
      <span
        className="min-w-0 max-w-[220px] truncate font-medium"
        style={{ color: 'var(--text-primary)' }}
      >
        {projectName}
      </span>
      {/* Wide enough for every state, so the title does not shift while rendering. */}
      <span className="w-[4em] shrink-0">
        {isRendering
          ? '渲染中'
          : renderStatus === 'ready'
            ? '已渲染'
            : renderStatus === 'error'
              ? '渲染失败'
              : '待渲染'}
      </span>
    </div>
  );
}
