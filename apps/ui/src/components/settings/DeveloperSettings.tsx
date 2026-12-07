import { useState } from 'react';
import { t } from '../../i18n';
import { Button, Toggle } from '../ui';
import { SettingsCard, SettingsControlRow } from './SettingsPrimitives';

interface DeveloperSettingsProps {
  developerModeEnabled: boolean;
  editorEnabled: boolean;
  showFailedToolCalls: boolean;
  copyConversationContextEnabled: boolean;
  showTurnTokenUsage: boolean;
  hideToolResults: boolean;
  onDeveloperModeEnabledChange: (enabled: boolean) => void;
  onEditorEnabledChange: (enabled: boolean) => void;
  onShowFailedToolCallsChange: (enabled: boolean) => void;
  onCopyConversationContextEnabledChange: (enabled: boolean) => void;
  onShowTurnTokenUsageChange: (enabled: boolean) => void;
  onHideToolResultsChange: (enabled: boolean) => void;
  onClearBrowserData: () => Promise<void>;
}

export function DeveloperSettings({
  developerModeEnabled,
  editorEnabled,
  showFailedToolCalls,
  copyConversationContextEnabled,
  showTurnTokenUsage,
  hideToolResults,
  onDeveloperModeEnabledChange,
  onEditorEnabledChange,
  onShowFailedToolCallsChange,
  onCopyConversationContextEnabledChange,
  onShowTurnTokenUsageChange,
  onHideToolResultsChange,
  onClearBrowserData,
}: DeveloperSettingsProps) {
  const [isClearingBrowserData, setIsClearingBrowserData] = useState(false);

  const handleClearBrowserData = async () => {
    setIsClearingBrowserData(true);
    try {
      await onClearBrowserData();
    } finally {
      setIsClearingBrowserData(false);
    }
  };

  return (
    <SettingsCard data-testid="developer-settings">
      <SettingsControlRow
        label={t('settings.developerMode')}
        description={t('settings.developerModeDescription')}
        control={
          <Toggle
            checked={developerModeEnabled}
            onChange={onDeveloperModeEnabledChange}
            aria-label={t('settings.developerMode')}
          />
        }
      />
      <SettingsControlRow
        label={t('settings.debugOpenEditor')}
        description={t('settings.debugEditorDescription')}
        divided
        control={
          <Toggle
            checked={editorEnabled}
            onChange={onEditorEnabledChange}
            aria-label={t('settings.debugOpenEditor')}
            disabled={!developerModeEnabled}
          />
        }
      />
      <SettingsControlRow
        label={t('settings.hideToolResults')}
        description={t('settings.hideToolResultsDescription')}
        divided
        control={
          <Toggle
            checked={hideToolResults}
            onChange={onHideToolResultsChange}
            aria-label={t('settings.hideToolResults')}
            disabled={!developerModeEnabled}
          />
        }
      />
      <SettingsControlRow
        label={t('settings.showFailedToolCalls')}
        description={t('settings.showFailedToolCallsDescription')}
        divided
        control={
          <Toggle
            checked={showFailedToolCalls}
            onChange={onShowFailedToolCallsChange}
            aria-label={t('settings.showFailedToolCalls')}
            disabled={!developerModeEnabled}
          />
        }
      />
      <SettingsControlRow
        label={t('settings.copyConversationContext')}
        description={t('settings.copyConversationContextDescription')}
        divided
        control={
          <Toggle
            checked={copyConversationContextEnabled}
            onChange={onCopyConversationContextEnabledChange}
            aria-label={t('settings.copyConversationContext')}
            disabled={!developerModeEnabled}
          />
        }
      />
      <SettingsControlRow
        label={t('settings.showTurnTokenUsage')}
        description={t('settings.showTurnTokenUsageDescription')}
        divided
        control={
          <Toggle
            checked={showTurnTokenUsage}
            onChange={onShowTurnTokenUsageChange}
            aria-label={t('settings.showTurnTokenUsage')}
            disabled={!developerModeEnabled}
          />
        }
      />
      <SettingsControlRow
        label={t('settings.clearBrowserData')}
        description={t('settings.clearBrowserDataDescription')}
        divided
        control={
          <Button
            variant="danger"
            size="sm"
            disabled={!developerModeEnabled}
            isLoading={isClearingBrowserData}
            loadingLabel={t('settings.clearingBrowserData')}
            onClick={() => void handleClearBrowserData()}
          >
            {t('settings.clearBrowserDataAction')}
          </Button>
        }
      />
    </SettingsCard>
  );
}
