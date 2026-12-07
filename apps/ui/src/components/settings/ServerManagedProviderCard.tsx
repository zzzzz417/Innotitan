import type { AiProviderConfig } from '../../stores/aiProviderConfigStore';
import { t } from '../../i18n';
import { Text } from '../ui';
import { SettingsCard, SettingsCardHeader, SettingsCardSection } from './SettingsPrimitives';

interface ServerManagedProviderCardProps {
  config: AiProviderConfig;
}

export function ServerManagedProviderCard({ config }: ServerManagedProviderCardProps) {
  return (
    <SettingsCard className="ph-no-capture">
      <SettingsCardHeader
        title={config.name}
        description={t('settings.protocolModelSummary', {
          protocol: config.protocol.toUpperCase(),
          model: config.model,
        })}
      />
      <SettingsCardSection className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="flex flex-col gap-1">
          <Text variant="caption" color="secondary">
            {t('settings.baseUrl')}
          </Text>
          <Text variant="body">{config.baseUrl}</Text>
        </div>

        <div className="flex flex-col gap-1">
          <Text variant="caption" color="secondary">
            {t('settings.modelId')}
          </Text>
          <Text variant="body">{config.model}</Text>
        </div>

        <div className="flex flex-col gap-1 md:col-span-2">
          <Text variant="caption" color="secondary">
            {t('settings.apiKey')}
          </Text>
          <Text variant="caption" color="tertiary">
            {t('settings.serverManagedApiKeyDescription')}
          </Text>
        </div>
      </SettingsCardSection>
    </SettingsCard>
  );
}
