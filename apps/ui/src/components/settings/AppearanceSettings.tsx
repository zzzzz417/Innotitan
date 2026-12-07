import { SegmentedControl } from '../ui';
import { getAvailableThemes } from '../../themes';
import { t } from '../../i18n';
import type { Settings } from '../../stores/settingsStore';
import {
  SettingsCard,
  SettingsCardHeader,
  SettingsCardSection,
  SettingsControlRow,
} from './SettingsPrimitives';
import { ThemePicker } from './ThemePicker';

function getLanguageOptions() {
  return [
    { value: 'zh-CN' as const, label: t('appearance.languageChinese') },
    { value: 'en' as const, label: t('appearance.languageEnglish') },
  ];
}

interface AppearanceSettingsProps {
  settings: Settings;
  onAppearanceChange: <K extends keyof Settings['appearance']>(
    key: K,
    value: Settings['appearance'][K]
  ) => void;
}

export function AppearanceSettings({ settings, onAppearanceChange }: AppearanceSettingsProps) {
  const availableThemes = getAvailableThemes();
  const languageOptions = getLanguageOptions();

  return (
    <div className="flex flex-col" style={{ gap: 'var(--space-section-gap)' }}>
      <SettingsCard>
        <SettingsControlRow
          label={t('appearance.languageTitle')}
          description={t('appearance.languageDescription')}
          control={
            <SegmentedControl
              size="sm"
              aria-label={t('appearance.languageTitle')}
              options={languageOptions}
              value={settings.appearance.locale}
              onChange={(locale) => onAppearanceChange('locale', locale)}
            />
          }
        />
      </SettingsCard>

      <SettingsCard data-testid="settings-theme-picker">
        <SettingsCardHeader
          title={t('appearance.themeTitle')}
          description={t('appearance.themeDescription')}
        />
        <SettingsCardSection className="flex flex-col" style={{ gap: 'var(--space-field-gap)' }}>
          <ThemePicker
            themes={availableThemes}
            value={settings.appearance.theme}
            onChange={(themeId) => onAppearanceChange('theme', themeId)}
          />
        </SettingsCardSection>
      </SettingsCard>
    </div>
  );
}
