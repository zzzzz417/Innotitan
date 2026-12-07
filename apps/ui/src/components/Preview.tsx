import { useEffect, useState, type ReactNode } from 'react';
import { PreviewLoading } from './PreviewLoading';
import { ThreeViewer } from './ThreeViewer';
import { SvgViewer } from './SvgViewer';
import { InlineErrorBoundary } from './ErrorBoundary';
import { Button, Text } from './ui';
import type { RenderKind } from '../hooks/useOpenScad';
import type { ViewerAnnotationAttachResult } from './viewer-annotation';
import { useI18n } from '../i18n';
import { useAuthSession } from '../stores/authStore';
import { useProjectStore } from '../stores/projectStore';
import { modelingScopeKey } from '../services/modeling/storage';
import { useReferenceAssets } from '../hooks/useReferenceAssets';
import { RenderTimingBadge } from './three-viewer/RenderTimingBadge';
import { usePreviewRenderRequestRevision } from './three-viewer/usePreviewModelLoadState';
import {
  beginPreviewRenderSession,
  getPreviewRenderSession,
  getPreviewRenderTargetKey,
  registerPreviewRenderTiming,
  stopPreviewRenderSession,
  stopPreviewRenderTiming,
} from '../services/renderTiming';

const NO_OUTPUT_RENDER_ERROR = 'Render produced no output';

interface PreviewProps {
  src: string;
  kind: RenderKind;
  isRendering: boolean;
  error?: string;
  viewerId?: string;
  onVisualReady?: () => void;
  onCancelRender?: () => void;
  hasCurrentModelApiKey: boolean;
  canAttachViewerAnnotation: boolean;
  onAttachViewerAnnotationFile: (file: File) => Promise<ViewerAnnotationAttachResult>;
  previewTargets?: PreviewTarget[];
  simplifiedUi?: boolean;
  parametersOpen?: boolean;
  onToggleParameters?: () => void;
  sourceCode?: string;
  onSourceCodeChange?: (source: string) => void;
  isAgentBusy?: boolean;
  onModelingRender?: (sourceCode?: string) => void;
  workspacePanelControl?: ReactNode;
}

export interface PreviewTarget {
  path: string;
  src: string;
  kind: RenderKind;
  isRendering: boolean;
  error?: string;
  isPrimary: boolean;
}

function isNoOutputRenderError(error?: string): boolean {
  return error?.trim().toLowerCase() === NO_OUTPUT_RENDER_ERROR.toLowerCase();
}

function EmptyReferenceWorkspace({
  filePath,
  children,
  renderCancelled = false,
}: {
  filePath?: string;
  children: ReactNode;
  renderCancelled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { locale } = useI18n();
  const owner = useAuthSession()?.user.userId ?? null;
  const path = useProjectStore((state) => filePath ?? state.renderTargetPath);
  const timingTargetKey = useProjectStore((state) =>
    getPreviewRenderTargetKey(filePath ?? state.renderTargetPath, state)
  );
  const scope = useProjectStore((state) => modelingScopeKey(state, path, owner));
  const references = useReferenceAssets(scope, path);
  if (open || references.document.items.some((item) => item.visible))
    return (
      <InlineErrorBoundary fallbackMessage="Reference preview failed">
        <ThreeViewer
          productionFilePath={filePath}
          renderTimingTargetKey={timingTargetKey}
          preview3dPath=""
          isLoading={false}
          renderCancelled={renderCancelled}
          hasCurrentModelApiKey={false}
          canAttachToAi={false}
          onAttachToAi={async () => ({ status: 'failed', errors: ['No source preview'] })}
        />
      </InlineErrorBoundary>
    );
  return (
    <div className="relative flex h-full w-full flex-col">
      <div className="min-h-0 flex-1">{children}</div>
      <div className="flex justify-center p-4">
        <Button onClick={() => setOpen(true)} data-testid="open-empty-references">
          {locale === 'en' ? 'Open reference workspace' : '打开参考模型工作区'}
        </Button>
      </div>
      <RenderTimingBadge
        url=""
        targetKey={timingTargetKey}
        locale={locale}
        status={renderCancelled ? 'cancelled' : 'idle'}
      />
    </div>
  );
}

function PreviewNoOutputState() {
  const { t } = useI18n();

  return (
    <div
      data-testid="preview-no-output"
      className="flex h-full w-full items-center justify-center px-4"
      style={{ backgroundColor: 'var(--bg-primary)' }}
    >
      <div
        className="w-full max-w-sm rounded border px-4 py-3"
        style={{
          backgroundColor: 'var(--bg-secondary)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex items-start gap-3">
          <div
            aria-hidden="true"
            className="mt-1.5 h-2 w-2 shrink-0 rounded-full"
            style={{ backgroundColor: 'var(--accent-primary)' }}
          />
          <div className="min-w-0">
            <Text variant="body" weight="semibold" color="primary">
              {t('preview.noOutputTitle')}
            </Text>
            <Text variant="body" color="tertiary" className="mt-1">
              {t('preview.noOutputDescription')}
            </Text>
          </div>
        </div>
      </div>
    </div>
  );
}

export function Preview({
  src,
  kind,
  isRendering,
  error,
  viewerId,
  onVisualReady,
  onCancelRender,
  hasCurrentModelApiKey,
  canAttachViewerAnnotation,
  onAttachViewerAnnotationFile,
  previewTargets = [],
  simplifiedUi = false,
  parametersOpen = false,
  onToggleParameters,
  sourceCode,
  onSourceCodeChange,
  isAgentBusy = false,
  onModelingRender,
  workspacePanelControl,
}: PreviewProps) {
  if (previewTargets.length > 1) {
    return (
      <div
        data-testid="multi-preview-grid"
        className="grid h-full w-full auto-rows-fr gap-2 overflow-auto p-2"
        style={{
          backgroundColor: 'var(--bg-primary)',
          gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
        }}
      >
        {previewTargets.map((target, index) => {
          const targetViewerId =
            target.isPrimary && viewerId ? viewerId : viewerId ? `${viewerId}-${index}` : undefined;
          return (
            <div
              key={target.path}
              className="flex min-h-[240px] flex-col overflow-hidden rounded border"
              style={{
                backgroundColor: 'var(--bg-secondary)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div
                className="flex h-8 shrink-0 items-center justify-between gap-2 border-b px-2"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <Text variant="caption" weight="semibold" className="truncate">
                  {target.path}
                </Text>
                {target.isPrimary && (
                  <span
                    className="shrink-0 rounded px-1.5 py-0.5 text-[10px] uppercase"
                    style={{
                      color: 'var(--accent-primary)',
                      backgroundColor: 'color-mix(in srgb, var(--accent-primary) 14%, transparent)',
                    }}
                  >
                    Primary
                  </span>
                )}
              </div>
              <div className="min-h-0 flex-1">
                <PreviewSurface
                  productionFilePath={target.path}
                  src={target.src}
                  kind={target.kind}
                  isRendering={target.isRendering}
                  onCancelRender={onCancelRender}
                  error={target.error}
                  viewerId={targetViewerId}
                  onVisualReady={target.isPrimary ? onVisualReady : undefined}
                  hasCurrentModelApiKey={hasCurrentModelApiKey}
                  canAttachViewerAnnotation={target.isPrimary && canAttachViewerAnnotation}
                  onAttachViewerAnnotationFile={onAttachViewerAnnotationFile}
                  simplifiedUi={simplifiedUi}
                  parametersOpen={parametersOpen}
                  onToggleParameters={onToggleParameters}
                  sourceCode={target.isPrimary ? sourceCode : undefined}
                  onSourceCodeChange={target.isPrimary ? onSourceCodeChange : undefined}
                  isAgentBusy={target.isPrimary ? isAgentBusy : false}
                  onModelingRender={target.isPrimary ? onModelingRender : undefined}
                  workspacePanelControl={target.isPrimary ? workspacePanelControl : undefined}
                />
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  const singleTarget = previewTargets[0];
  return (
    <PreviewSurface
      productionFilePath={singleTarget?.path}
      src={singleTarget?.src ?? src}
      kind={singleTarget?.kind ?? kind}
      isRendering={singleTarget?.isRendering ?? isRendering}
      onCancelRender={onCancelRender}
      error={singleTarget ? singleTarget.error : error}
      viewerId={
        !singleTarget || singleTarget.isPrimary ? viewerId : viewerId ? `${viewerId}-0` : undefined
      }
      onVisualReady={!singleTarget || singleTarget.isPrimary ? onVisualReady : undefined}
      hasCurrentModelApiKey={hasCurrentModelApiKey}
      canAttachViewerAnnotation={
        (!singleTarget || singleTarget.isPrimary) && canAttachViewerAnnotation
      }
      onAttachViewerAnnotationFile={onAttachViewerAnnotationFile}
      simplifiedUi={simplifiedUi}
      parametersOpen={parametersOpen}
      onToggleParameters={onToggleParameters}
      sourceCode={sourceCode}
      onSourceCodeChange={onSourceCodeChange}
      isAgentBusy={isAgentBusy}
      onModelingRender={onModelingRender}
      workspacePanelControl={workspacePanelControl}
    />
  );
}

interface PreviewSurfaceProps {
  productionFilePath?: string;
  src: string;
  kind: RenderKind;
  isRendering: boolean;
  error?: string;
  viewerId?: string;
  onVisualReady?: () => void;
  onCancelRender?: () => void;
  hasCurrentModelApiKey: boolean;
  canAttachViewerAnnotation: boolean;
  onAttachViewerAnnotationFile: (file: File) => Promise<ViewerAnnotationAttachResult>;
  simplifiedUi?: boolean;
  parametersOpen?: boolean;
  onToggleParameters?: () => void;
  sourceCode?: string;
  onSourceCodeChange?: (source: string) => void;
  isAgentBusy?: boolean;
  onModelingRender?: (sourceCode?: string) => void;
  workspacePanelControl?: ReactNode;
}

function PreviewSurface({
  productionFilePath,
  src,
  kind,
  isRendering,
  error,
  viewerId,
  onVisualReady,
  onCancelRender,
  hasCurrentModelApiKey,
  canAttachViewerAnnotation,
  onAttachViewerAnnotationFile,
  simplifiedUi = false,
  parametersOpen = false,
  onToggleParameters,
  sourceCode,
  onSourceCodeChange,
  isAgentBusy = false,
  onModelingRender,
  workspacePanelControl,
}: PreviewSurfaceProps) {
  const { locale } = useI18n();
  const targetIdentity = productionFilePath ?? viewerId ?? 'default';
  const timingTargetKey = useProjectStore((state) =>
    getPreviewRenderTargetKey(productionFilePath ?? state.renderTargetPath, state)
  );
  const requestRevision = usePreviewRenderRequestRevision(src);
  const [cancelledRender, setCancelledRender] = useState<{
    target: string;
    src: string;
    requestRevision: number;
  } | null>(null);
  useEffect(() => {
    if (isRendering) setCancelledRender(null);
  }, [isRendering]);
  const renderCancelled =
    !isRendering &&
    cancelledRender?.target === targetIdentity &&
    cancelledRender.src === src &&
    requestRevision <= cancelledRender.requestRevision;
  const cancelRender = onCancelRender
    ? () => {
        setCancelledRender({ target: targetIdentity, src, requestRevision });
        onCancelRender();
      }
    : undefined;

  if (!isRendering && !renderCancelled && isNoOutputRenderError(error)) {
    return (
      <EmptyReferenceWorkspace filePath={productionFilePath}>
        <PreviewNoOutputState />
      </EmptyReferenceWorkspace>
    );
  }

  if (error && !isRendering && !renderCancelled) {
    return (
      <div
        data-testid="preview-error"
        className="relative flex h-full w-full items-center justify-center"
        style={{ backgroundColor: 'var(--bg-primary)' }}
      >
        <div
          className="max-w-2xl rounded border px-4 py-2"
          style={{
            color: 'var(--color-error)',
            backgroundColor: 'rgba(220, 50, 47, 0.2)',
            borderColor: 'var(--color-error)',
          }}
        >
          <Text variant="body" weight="semibold" color="error">
            Render Error
          </Text>
          <Text variant="body" color="error" className="mt-1 whitespace-pre-wrap">
            {error}
          </Text>
        </div>
        <RenderTimingBadge url="" targetKey={timingTargetKey} locale={locale} status="failed" />
      </div>
    );
  }

  if (!src && !isRendering) {
    return (
      <EmptyReferenceWorkspace filePath={productionFilePath} renderCancelled={renderCancelled}>
        <div
          data-testid="preview-empty"
          className="flex h-full w-full items-center justify-center"
          style={{ backgroundColor: 'var(--bg-primary)' }}
        >
          <Text variant="body" color="tertiary">
            No preview available
          </Text>
        </div>
      </EmptyReferenceWorkspace>
    );
  }

  if (!src && isRendering) {
    return (
      <div
        data-testid="preview-loading-empty"
        className="relative h-full w-full"
        style={{ backgroundColor: 'var(--bg-primary)' }}
      >
        <PreviewLoading compiling onCancel={cancelRender} />
        <RenderTimingBadge url="" targetKey={timingTargetKey} locale={locale} status="rendering" />
      </div>
    );
  }

  if (kind === 'mesh') {
    return (
      <div className="relative h-full w-full">
        <InlineErrorBoundary
          fallbackMessage="3D preview failed to display"
          retryDisabled={isRendering}
          onError={() => {
            // A new request may still be computing while the prior model stays
            // visible. Freeze that current attempt rather than the retained URL.
            const session = getPreviewRenderSession(timingTargetKey, src);
            if (!session) return;
            stopPreviewRenderSession(timingTargetKey, session.revision, 'failed');
            stopPreviewRenderTiming(src, 'failed', session.revision);
          }}
          onRetry={() => {
            const startedAt = performance.now();
            const requestRevision = beginPreviewRenderSession(timingTargetKey, startedAt, src);
            registerPreviewRenderTiming(src, {
              startedAt,
              targetKey: timingTargetKey,
              requestRevision,
              cacheHit: true,
            });
          }}
          fallbackOverlay={
            <RenderTimingBadge url="" locale={locale} status="failed" targetKey={timingTargetKey} />
          }
        >
          <ThreeViewer
            productionFilePath={productionFilePath}
            renderTimingTargetKey={timingTargetKey}
            preview3dPath={src}
            isLoading={isRendering}
            renderCancelled={renderCancelled}
            onCancelRender={cancelRender}
            viewerId={viewerId}
            onVisualReady={onVisualReady}
            hasCurrentModelApiKey={hasCurrentModelApiKey}
            canAttachToAi={canAttachViewerAnnotation}
            onAttachToAi={onAttachViewerAnnotationFile}
            simplifiedUi={simplifiedUi}
            parametersOpen={parametersOpen}
            onToggleParameters={onToggleParameters}
            sourceCode={sourceCode}
            onSourceCodeChange={onSourceCodeChange}
            isAgentBusy={isAgentBusy}
            onModelingRender={onModelingRender}
            workspacePanelControl={workspacePanelControl}
          />
        </InlineErrorBoundary>
      </div>
    );
  }

  if (kind === 'svg') {
    return (
      <div className="relative h-full w-full">
        <SvgViewer
          isLoading={isRendering}
          onCancelRender={cancelRender}
          key={src}
          src={src}
          viewerId={viewerId}
          onVisualReady={onVisualReady}
          hasCurrentModelApiKey={hasCurrentModelApiKey}
          canAttachToAi={canAttachViewerAnnotation}
          onAttachToAi={onAttachViewerAnnotationFile}
          workspacePanelControl={workspacePanelControl}
        />
      </div>
    );
  }

  return (
    <div
      className="relative flex h-full w-full items-center justify-center"
      style={{ backgroundColor: 'var(--bg-primary)' }}
    >
      <Text variant="body" color="error">
        Unexpected render format: {kind}
      </Text>
    </div>
  );
}
