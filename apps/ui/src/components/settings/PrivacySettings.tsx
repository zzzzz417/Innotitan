import { useAnalytics } from '../../analytics/runtime';
import { Toggle, Text } from '../ui';
import type { Settings } from '../../stores/settingsStore';
import { t } from '../../i18n';
import {
  SettingsCard,
  SettingsCardSection,
  SettingsControlRow,
  SettingsSubsectionLabel,
  SettingsSupportBlock,
} from './SettingsPrimitives';

interface PrivacySettingsProps {
  settings: Settings;
  onPrivacyChange: <K extends keyof Settings['privacy']>(
    key: K,
    value: Settings['privacy'][K]
  ) => void;
}

function getPrivacyBlocks() {
  return [
    { title: t('privacy.whatWeCollectTitle'), body: t('privacy.whatWeCollectDescription') },
    {
      title: t('privacy.whatWeDoNotCollectTitle'),
      body: t('privacy.whatWeDoNotCollectDescription'),
    },
    { title: t('privacy.disabledTitle'), body: t('privacy.disabledDescription') },
    { title: t('privacy.scopeTitle'), body: t('privacy.scopeDescription') },
  ];
}

export function PrivacySettings({ settings, onPrivacyChange }: PrivacySettingsProps) {
  const analytics = useAnalytics();

  return (
    <div className="flex flex-col" style={{ gap: 'var(--space-section-gap)' }}>
      <SettingsCard>
        <SettingsControlRow
          label={t('privacy.analyticsTitle')}
          description={t('privacy.analyticsDescription')}
          control={
            <Toggle
              checked={settings.privacy.analyticsEnabled}
              onChange={(v) => {
                onPrivacyChange('analyticsEnabled', v);
                analytics.setAnalyticsEnabled(v, { capturePreferenceChange: true });
              }}
            />
          }
        />
        <SettingsCardSection divided className="grid gap-3 md:grid-cols-2">
          {getPrivacyBlocks().map((block) => (
            <SettingsSupportBlock key={block.title}>
              <SettingsSubsectionLabel>{block.title}</SettingsSubsectionLabel>
              <Text variant="caption" className="mt-2 leading-5">
                {block.body}
              </Text>
            </SettingsSupportBlock>
          ))}
        </SettingsCardSection>
      </SettingsCard>
    </div>
  );
}
