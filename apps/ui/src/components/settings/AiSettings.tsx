import { forwardRef, useEffect, useImperativeHandle, useMemo } from 'react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Text } from '../ui';
import { useAiProviderConfigs } from '../../stores/aiProviderConfigStore';
import {
  resolveAiDefaultModel,
  useSettings,
  type AiModelStrength,
} from '../../stores/settingsStore';
import { getPlatform } from '../../platform';
import { t } from '../../i18n';
import { getServerManagedDefaultModel } from '../../services/aiTierCatalog';
import {
  SettingsCard,
  SettingsCardHeader,
  SettingsCardSection,
  SettingsControlRow,
} from './SettingsPrimitives';
import { ExternalAgentsCard } from './ExternalAgentsCard';
import { ServerManagedProviderCard } from './ServerManagedProviderCard';

export interface AiSettingsHandle {
  save: () => void;
}

interface AiSettingsProps {
  isOpen: boolean;
  onCanSaveChange: (canSave: boolean) => void;
  showProviderSettings?: boolean;
}

export const AiSettings = forwardRef<AiSettingsHandle, AiSettingsProps>(
  ({ isOpen, onCanSaveChange, showProviderSettings = true }, ref) => {
    const [settings, setSettings] = useSettings();
    const { configs, selectedConfigId } = useAiProviderConfigs();

    useEffect(() => {
      onCanSaveChange(false);
    }, [onCanSaveChange]);

    useImperativeHandle(ref, () => ({ save: () => {} }), []);

    const selectedConfig = useMemo(
      () => configs.find((config) => config.id === selectedConfigId) ?? null,
      [configs, selectedConfigId]
    );
    const serverManagedConfigs = configs;
    const strengthConfigs = useMemo(
      () => configs.filter((config) => config.managedBy === 'server'),
      [configs]
    );
    const followsAdministrator = settings.ai.defaultModelStrengthSource === 'administrator';
    const effectiveDefaultModel = resolveAiDefaultModel(settings.ai, getServerManagedDefaultModel);
    const selectValue = followsAdministrator
      ? 'follow-administrator'
      : settings.ai.defaultModelStrength;

    return (
      <div className="flex flex-col ph-no-capture" style={{ gap: 'var(--space-section-gap)' }}>
        <Text variant="body">{t('settings.aiDefaultStrengthIntro')}</Text>

        <SettingsCard data-testid="ai-default-strength-card">
          <SettingsCardHeader
            title={t('settings.aiDefaultStrength')}
            description={t(
              followsAdministrator
                ? 'settings.aiDefaultStrengthManagedDescription'
                : 'settings.aiDefaultStrengthUserDescription'
            )}
          />
          <SettingsControlRow
            label={t('settings.aiDefaultStrengthLabel')}
            description={
              strengthConfigs.find((config) => config.model === effectiveDefaultModel)?.description
            }
            control={
              <Select
                value={selectValue}
                onValueChange={(value) => {
                  if (value === 'follow-administrator') {
                    setSettings({
                      ...settings,
                      ai: {
                        ...settings.ai,
                        defaultModelStrengthSource: 'administrator',
                      },
                    });
                    return;
                  }
                  setSettings({
                    ...settings,
                    ai: {
                      ...settings.ai,
                      defaultModelStrength: value as AiModelStrength,
                      defaultModelStrengthSource: 'user',
                    },
                  });
                }}
              >
                <SelectTrigger
                  size="sm"
                  aria-label={t('settings.aiDefaultStrengthLabel')}
                  style={{ minWidth: '132px' }}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="follow-administrator">
                    {t('settings.aiFollowAdministratorDefault')}
                  </SelectItem>
                  {strengthConfigs.map((config) => (
                    <SelectItem key={config.id} value={config.model}>
                      {config.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            }
          />
        </SettingsCard>

        {showProviderSettings ? (
          <>
            <Text variant="body">{t('settings.aiIntro')}</Text>

            {selectedConfig ? (
              <SettingsCard>
                <SettingsCardHeader
                  title={t('settings.currentProvider')}
                  description={`${selectedConfig.name} / ${selectedConfig.model}`}
                />
                <SettingsCardSection>
                  <Text variant="caption" color="tertiary">
                    {t('settings.protocolBaseUrlSummary', {
                      protocol: selectedConfig.protocol.toUpperCase(),
                      baseUrl: selectedConfig.baseUrl,
                    })}
                  </Text>
                </SettingsCardSection>
              </SettingsCard>
            ) : null}

            {serverManagedConfigs.map((config) => (
              <ServerManagedProviderCard key={config.id} config={config} />
            ))}

            {getPlatform().capabilities.hasFileSystem ? (
              <ExternalAgentsCard settings={settings} isOpen={isOpen} />
            ) : null}
          </>
        ) : null}
      </div>
    );
  }
);

AiSettings.displayName = 'AiSettings';
