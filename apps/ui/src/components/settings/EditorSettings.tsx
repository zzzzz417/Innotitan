import { useRef } from 'react';
import { Editor as MonacoEditor } from '@monaco-editor/react';
import type * as Monaco from 'monaco-editor';
import {
  Button,
  Label,
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
  Toggle,
  Text,
} from '../ui';
import { getTheme } from '../../themes';
import { getDefaultVimConfig } from '../../stores/settingsStore';
import { registerVimConfigLanguage } from '../../languages/vimConfigLanguage';
import type { Settings } from '../../stores/settingsStore';
import { t } from '../../i18n';
import {
  SettingsCard,
  SettingsCardHeader,
  SettingsCardSection,
  SettingsControlRow,
} from './SettingsPrimitives';

interface EditorSettingsProps {
  settings: Settings;
  onEditorChange: <K extends keyof Settings['editor']>(
    key: K,
    value: Settings['editor'][K]
  ) => void;
  localVimConfig: string;
  onLocalVimConfigChange: (val: string) => void;
}

export function EditorSettings({
  settings,
  onEditorChange,
  localVimConfig,
  onLocalVimConfigChange,
}: EditorSettingsProps) {
  const vimEditorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);

  return (
    <div className="flex flex-col" style={{ gap: 'var(--space-section-gap)' }}>
      {/* General */}
      <SettingsCard>
        <SettingsControlRow
          data-testid="settings-format-on-save"
          label={t('editor.formatOnSaveLabel')}
          description={t('editor.formatOnSaveDescription')}
          control={
            <Toggle
              checked={settings.editor.formatOnSave}
              onChange={(v) => onEditorChange('formatOnSave', v)}
            />
          }
        />

        <SettingsCardSection
          divided
          className="flex flex-col"
          style={{ gap: 'var(--space-label-gap)' }}
        >
          <Label>{t('editor.indentSize')}</Label>
          <Select
            value={String(settings.editor.indentSize)}
            onValueChange={(v) => onEditorChange('indentSize', Number(v) as 2 | 4 | 8)}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="2">{t('editor.indent2')}</SelectItem>
              <SelectItem value="4">{t('editor.indent4')}</SelectItem>
              <SelectItem value="8">{t('editor.indent8')}</SelectItem>
            </SelectContent>
          </Select>
        </SettingsCardSection>

        <SettingsControlRow
          divided
          label={t('editor.useTabsLabel')}
          description={t('editor.useTabsDescription')}
          control={
            <Toggle
              checked={settings.editor.useTabs}
              onChange={(v) => onEditorChange('useTabs', v)}
            />
          }
        />

        <SettingsControlRow
          divided
          label={t('editor.autoRenderOnIdleLabel')}
          description={t('editor.autoRenderOnIdleDescription')}
          control={
            <Toggle
              checked={settings.editor.autoRenderOnIdle}
              onChange={(v) => onEditorChange('autoRenderOnIdle', v)}
            />
          }
        />

        {settings.editor.autoRenderOnIdle && (
          <SettingsCardSection
            divided
            className="flex flex-col"
            style={{ gap: 'var(--space-label-gap)' }}
          >
            <Label>{t('editor.autoRenderDelay')}</Label>
            <Select
              value={String(settings.editor.autoRenderDelayMs)}
              onValueChange={(v) => onEditorChange('autoRenderDelayMs', Number(v))}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="300">{t('editor.autoRenderDelay300')}</SelectItem>
                <SelectItem value="500">{t('editor.autoRenderDelay500')}</SelectItem>
                <SelectItem value="1000">{t('editor.autoRenderDelay1000')}</SelectItem>
                <SelectItem value="2000">{t('editor.autoRenderDelay2000')}</SelectItem>
              </SelectContent>
            </Select>
          </SettingsCardSection>
        )}
      </SettingsCard>

      {/* Vim */}
      <SettingsCard>
        <SettingsControlRow
          label={t('editor.vimModeLabel')}
          description={t('editor.vimModeDescription')}
          control={
            <Toggle
              checked={settings.editor.vimMode}
              onChange={(v) => onEditorChange('vimMode', v)}
              data-testid="vim-mode-toggle"
            />
          }
        />
      </SettingsCard>

      {settings.editor.vimMode && (
        <SettingsCard>
          <SettingsCardHeader
            title={t('editor.vimConfigTitle')}
            description={t('editor.vimConfigDescription')}
            action={
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => onLocalVimConfigChange(getDefaultVimConfig())}
                style={{
                  color: 'var(--accent-primary)',
                  border: '1px solid var(--border-primary)',
                }}
              >
                {t('common.restoreDefault')}
              </Button>
            }
          />
          <SettingsCardSection className="flex flex-col" style={{ gap: 'var(--space-field-gap)' }}>
            <div
              style={{
                height: '260px',
                border: '1px solid var(--border-primary)',
                borderRadius: 'var(--radius-md)',
                overflow: 'hidden',
              }}
            >
              <MonacoEditor
                key={`vim-config-editor-${settings.editor.vimMode}`}
                height="100%"
                defaultLanguage="vimconfig"
                theme={getTheme(settings.appearance.theme).monaco}
                value={localVimConfig}
                onChange={(val) => onLocalVimConfigChange(val ?? '')}
                beforeMount={(monaco) => {
                  registerVimConfigLanguage(monaco);

                  const themeIds = [
                    'solarized-dark',
                    'solarized-light',
                    'monokai',
                    'dracula',
                    'one-dark-pro',
                    'github-dark',
                    'github-light',
                    'nord',
                    'tokyo-night',
                    'gruvbox-dark',
                    'gruvbox-light',
                  ];

                  themeIds.forEach((id) => {
                    const theme = getTheme(id);
                    if (theme.monacoTheme) {
                      try {
                        monaco.editor.defineTheme(id, theme.monacoTheme);
                      } catch {
                        // Theme might already be registered, ignore error
                      }
                    }
                  });
                }}
                onMount={(editor) => {
                  vimEditorRef.current = editor;
                  editor.updateOptions({ readOnly: false, domReadOnly: false });
                  editor.focus();
                }}
                options={{
                  minimap: { enabled: false },
                  fontSize: 13,
                  lineNumbers: 'on',
                  scrollBeyondLastLine: false,
                  automaticLayout: true,
                  wordWrap: 'on',
                  tabSize: 2,
                  renderLineHighlight: 'line',
                  contextmenu: true,
                  quickSuggestions: false,
                  parameterHints: { enabled: false },
                }}
              />
            </div>
            <div
              className="flex items-center justify-between"
              style={{ gap: 'var(--space-control-gap)' }}
            >
              <Text variant="caption" color="tertiary">
                {t('editor.vimSupportedPrefix')}{' '}
                <code style={{ color: 'var(--text-primary)' }}>map</code>,{' '}
                <code style={{ color: 'var(--text-primary)' }}>imap</code>,{' '}
                <code style={{ color: 'var(--text-primary)' }}>nmap</code>,{' '}
                <code style={{ color: 'var(--text-primary)' }}>vmap</code>
                {' • '}
                {t('editor.vimExamplePrefix')}{' '}
                <code style={{ color: 'var(--text-primary)' }}>map kj &lt;Esc&gt; insert</code>
              </Text>
              <Button
                type="button"
                size="sm"
                variant={localVimConfig !== settings.editor.vimConfig ? 'primary' : 'ghost'}
                onClick={() => onEditorChange('vimConfig', localVimConfig)}
                disabled={localVimConfig === settings.editor.vimConfig}
                className="shrink-0"
              >
                {t('common.apply')}
              </Button>
            </div>
          </SettingsCardSection>
        </SettingsCard>
      )}
    </div>
  );
}
