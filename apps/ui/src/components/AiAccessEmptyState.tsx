import { Button, Text } from './ui';
import { t } from '../i18n';
import { useSettings } from '../stores/settingsStore';
import { AgentSetupTabs } from './mcp/AgentSetupTabs';

interface AiAccessEmptyStateProps {
  onOpenSettings?: () => void;
  onRetryModels?: () => void;
  modelCatalogFailed?: boolean;
  variant?: 'panel' | 'inline';
  panelLayout?: 'stacked' | 'split';
}

export function AiAccessEmptyState({
  onOpenSettings,
  onRetryModels,
  modelCatalogFailed = false,
  variant = 'panel',
  panelLayout = 'stacked',
}: AiAccessEmptyStateProps) {
  const [settings] = useSettings();
  const port = settings.mcp.port;
  const isPanel = variant === 'panel';
  const useLandscapeLayout = isPanel && panelLayout === 'split';

  return (
    <div
      data-testid={`ai-access-empty-state-${variant}`}
      className={`rounded-xl border ${isPanel ? (useLandscapeLayout ? 'w-full max-w-5xl p-5' : 'max-w-xl p-6') : 'p-4'} mx-auto`}
      style={{
        backgroundColor: 'var(--bg-secondary)',
        borderColor: 'var(--border-secondary)',
      }}
    >
      {isPanel && useLandscapeLayout ? (
        <div className="grid grid-cols-[minmax(0,16rem)_minmax(0,1fr)] gap-5">
          <div
            className="flex min-w-0 flex-col gap-4 pr-5 text-left"
            style={{ borderRight: '1px solid var(--border-secondary)' }}
          >
            <div className="space-y-2">
              <Text variant="section-heading" weight="medium">
                {t('aiAccess.builtInTitle')}
              </Text>
              <Text variant="caption" color="secondary">
                {t(
                  modelCatalogFailed ? 'aiAccess.modelCatalogFailed' : 'aiAccess.builtInDescription'
                )}
              </Text>
            </div>

            <div className="flex justify-start gap-2">
              {modelCatalogFailed && onRetryModels ? (
                <Button type="button" variant="primary" onClick={onRetryModels}>
                  {t('aiAccess.retryModels')}
                </Button>
              ) : null}
              <Button
                type="button"
                variant={modelCatalogFailed ? 'secondary' : 'primary'}
                onClick={() => onOpenSettings?.()}
              >
                {t('common.openSettings')}
              </Button>
            </div>
          </div>

          <div className="min-w-0 space-y-3 text-left">
            <Text variant="section-heading" weight="medium">
              {t('aiAccess.desktopTitle')}
            </Text>

            <AgentSetupTabs port={port} surface="panel" layout="split" />

            <Text variant="caption" color="secondary">
              {t('aiAccess.desktopOnly')}
            </Text>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-5">
          <div className="space-y-2 text-left">
            <Text variant={isPanel ? 'section-heading' : 'body'} weight="medium">
              {t('aiAccess.panelTitle')}
            </Text>
            <Text variant="caption" color="secondary">
              {t(modelCatalogFailed ? 'aiAccess.modelCatalogFailed' : 'aiAccess.panelDescription')}
            </Text>
          </div>

          <div className="flex justify-start gap-2">
            {modelCatalogFailed && onRetryModels ? (
              <Button type="button" variant="primary" onClick={onRetryModels}>
                {t('aiAccess.retryModels')}
              </Button>
            ) : null}
            <Button
              type="button"
              variant={modelCatalogFailed ? 'secondary' : 'primary'}
              onClick={() => onOpenSettings?.()}
            >
              {t('common.openSettings')}
            </Button>
          </div>

          <div className="w-full space-y-2 text-left">
            <Text variant="caption" weight="semibold" color="secondary">
              {t('aiAccess.desktopTitle')}
            </Text>

            <AgentSetupTabs port={port} surface="panel" />

            <Text variant="caption" color="secondary">
              {t('aiAccess.desktopOnly')}
            </Text>
          </div>
        </div>
      )}
    </div>
  );
}
