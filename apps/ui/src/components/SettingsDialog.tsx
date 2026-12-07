import { useState, useEffect, useCallback, useRef } from 'react';
import { loadSettings, saveSettings, type Settings } from '../stores/settingsStore';
import { useTheme } from '../contexts/ThemeContext';
import { useAnalytics, type ViewerPreferenceKey } from '../analytics/runtime';
import { IconButton, Text } from './ui';
import {
  TbPalette,
  TbBox,
  TbCode,
  TbSparkles,
  TbInfoCircle,
  TbX,
  TbBooks,
  TbChevronLeft,
  TbChevronRight,
  TbShield,
  TbRuler,
  TbDeviceDesktopCode,
  TbMessageReport,
} from 'react-icons/tb';
import { getPlatform } from '../platform';
import { t } from '../i18n';
import { notifyError } from '../utils/notifications';
import { useMobileWebBackLayer } from '../hooks/useMobileWebBackNavigation';
import { probeThreadedOpenScadRuntime } from '../services/threadedOpenScadWasm';
import {
  AppearanceSettings,
  ViewerSettings,
  ProjectSettings,
  EditorSettings,
  PrivacySettings,
  LibrariesSettings,
  AiSettings,
  AboutSettings,
  DeveloperSettings,
  FeedbackSettings,
} from './settings';

export type SettingsSection =
  | 'appearance'
  | 'viewer'
  | 'editor'
  | 'privacy'
  | 'ai'
  | 'about'
  | 'libraries'
  | 'project'
  | 'feedback';

export interface SettingsDialogProps {
  isOpen: boolean;
  onClose: () => void;
  initialTab?: SettingsSection;
  layout?: 'desktop' | 'mobile';
}

type SettingsDialogSection = SettingsSection | 'developer';

function saveVimConfig(localVimConfig: string, currentSettings: Settings) {
  if (localVimConfig !== currentSettings.editor.vimConfig) {
    const updated = {
      ...currentSettings,
      editor: { ...currentSettings.editor, vimConfig: localVimConfig },
    };
    saveSettings(updated);
  }
}

function resolveSettingsSection(
  section: SettingsSection | undefined,
  isDesktop: boolean
): SettingsSection {
  if (isDesktop && section === 'about') return 'ai';
  return section ?? 'appearance';
}

export function SettingsDialog({
  isOpen,
  onClose,
  initialTab,
  layout = 'desktop',
}: SettingsDialogProps) {
  const isDesktop = '__TAURI_INTERNALS__' in window;
  const [activeSection, setActiveSection] = useState<SettingsDialogSection>(() =>
    resolveSettingsSection(initialTab, isDesktop)
  );
  const [developerModeUnlocked, setDeveloperModeUnlocked] = useState(
    () => loadSettings().debug.developerModeEnabled
  );
  const [settings, setSettings] = useState<Settings>(loadSettings());
  const [autoDiscoveredPaths, setAutoDiscoveredPaths] = useState<string[]>([]);
  const [localVimConfig, setLocalVimConfig] = useState<string>(settings.editor.vimConfig);
  const [mobilePage, setMobilePage] = useState<'home' | 'section'>(() =>
    initialTab ? 'section' : 'home'
  );
  const [webRenderThreadsAvailable, setWebRenderThreadsAvailable] = useState(false);
  const mobileHomeRef = useRef<HTMLElement>(null);
  const restoreMobileSectionRef = useRef(false);

  const { updateTheme } = useTheme();
  const analytics = useAnalytics();
  const lastTrackedSectionRef = { current: null as SettingsDialogSection | null };

  useEffect(() => {
    if (isOpen) {
      const loaded = loadSettings();
      setSettings(loaded);
      setLocalVimConfig(loaded.editor.vimConfig);
      setActiveSection(resolveSettingsSection(initialTab, isDesktop));
      setMobilePage(initialTab ? 'section' : 'home');
      restoreMobileSectionRef.current = false;
      setDeveloperModeUnlocked(loaded.debug.developerModeEnabled);
      getPlatform().getLibraryPaths().then(setAutoDiscoveredPaths);
      lastTrackedSectionRef.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, initialTab, isDesktop]);

  useEffect(() => {
    let active = true;
    if (!isOpen || isDesktop) {
      setWebRenderThreadsAvailable(false);
      return () => {
        active = false;
      };
    }
    probeThreadedOpenScadRuntime().then((capability) => {
      if (active) setWebRenderThreadsAvailable(capability.available);
    });
    return () => {
      active = false;
    };
  }, [isDesktop, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    if (activeSection === 'ai' && lastTrackedSectionRef.current !== 'ai') {
      analytics.track('ai settings opened', {
        source_surface: initialTab === 'ai' ? 'unknown' : 'ai_panel',
      });
    }
    lastTrackedSectionRef.current = activeSection;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSection, isOpen]);

  useEffect(() => {
    if (
      !isOpen ||
      layout !== 'mobile' ||
      mobilePage !== 'home' ||
      !restoreMobileSectionRef.current
    ) {
      return;
    }

    const restoreTimer = window.setTimeout(() => {
      const activeItem = mobileHomeRef.current?.querySelector<HTMLButtonElement>(
        `[data-settings-section="${activeSection}"]`
      );
      activeItem?.scrollIntoView?.({ block: 'nearest' });
      activeItem?.focus();
      restoreMobileSectionRef.current = false;
    }, 0);

    return () => window.clearTimeout(restoreTimer);
  }, [activeSection, isOpen, layout, mobilePage]);

  const handleAppearanceChange = useCallback(
    <K extends keyof Settings['appearance']>(key: K, value: Settings['appearance'][K]) => {
      const updated = { ...settings, appearance: { ...settings.appearance, [key]: value } };
      setSettings(updated);
      saveSettings(updated);
      if (key === 'theme') updateTheme(value as string);
    },
    [settings, updateTheme]
  );

  const handleEditorChange = useCallback(
    <K extends keyof Settings['editor']>(key: K, value: Settings['editor'][K]) => {
      const updated = { ...settings, editor: { ...settings.editor, [key]: value } };
      setSettings(updated);
      saveSettings(updated);
    },
    [settings]
  );

  const handleProjectChange = useCallback(
    <K extends keyof Settings['project']>(key: K, value: Settings['project'][K]) => {
      const updated = { ...settings, project: { ...settings.project, [key]: value } };
      setSettings(updated);
      saveSettings(updated);
    },
    [settings]
  );

  const handleViewerChange = useCallback(
    <K extends keyof Settings['viewer']>(key: K, value: Settings['viewer'][K]) => {
      const updated = { ...settings, viewer: { ...settings.viewer, [key]: value } };
      setSettings(updated);
      saveSettings(updated);

      if (key === 'measurementUnit') {
        analytics.track('viewer preference changed', {
          setting: 'measurement_unit' satisfies ViewerPreferenceKey,
          value,
        });
      }
      if (key === 'measurementSnapEnabled') {
        analytics.track('viewer preference changed', {
          setting: 'measurement_snap_enabled' satisfies ViewerPreferenceKey,
          enabled: value,
        });
      }
      if (key === 'showModelColors') {
        analytics.track('viewer preference changed', {
          setting: 'show_model_colors' satisfies ViewerPreferenceKey,
          enabled: value,
        });
      }
    },
    [settings, analytics]
  );

  const handlePrivacyChange = useCallback(
    <K extends keyof Settings['privacy']>(key: K, value: Settings['privacy'][K]) => {
      const updated = { ...settings, privacy: { ...settings.privacy, [key]: value } };
      setSettings(updated);
      saveSettings(updated);
    },
    [settings]
  );

  const handleDeveloperPreferenceChange = useCallback(
    <K extends keyof Settings['debug']>(key: K, value: Settings['debug'][K]) => {
      const updated = { ...settings, debug: { ...settings.debug, [key]: value } };
      setSettings(updated);
      saveSettings(updated);
    },
    [settings]
  );

  const handleDeveloperModeUnlock = useCallback(() => {
    setDeveloperModeUnlocked(true);
    handleDeveloperPreferenceChange('developerModeEnabled', true);
  }, [handleDeveloperPreferenceChange]);

  const handleClearBrowserData = useCallback(async () => {
    const platform = getPlatform();
    const confirmed = await platform.confirm(t('settings.clearBrowserDataConfirm'), {
      title: t('settings.clearBrowserDataConfirmTitle'),
      kind: 'warning',
      okLabel: t('settings.clearBrowserDataAction'),
      cancelLabel: t('common.cancel'),
    });
    if (!confirmed) return;

    try {
      await platform.clearBrowserData();
    } catch (error) {
      notifyError({
        operation: 'clear-browser-data',
        error,
        fallbackMessage: t('settings.clearBrowserDataError'),
        displayMessage: t('settings.clearBrowserDataError'),
        toastId: 'clear-browser-data-error',
        logLabel: '[SettingsDialog] Failed to clear browser data',
      });
    }
  }, []);

  const handleLibraryChange = useCallback(
    <K extends keyof Settings['library']>(key: K, value: Settings['library'][K]) => {
      const updated = { ...settings, library: { ...settings.library, [key]: value } };
      setSettings(updated);
      saveSettings(updated);
    },
    [settings]
  );

  const handleAddLibraryPath = useCallback(async () => {
    try {
      const path = await getPlatform().pickDirectory();
      if (path) {
        if (settings.library.customPaths.includes(path)) return;
        handleLibraryChange('customPaths', [...settings.library.customPaths, path]);
      }
    } catch (err) {
      notifyError({
        operation: 'add-library-path',
        error: err,
        fallbackMessage: t('settings.addLibraryPathError'),
        toastId: 'add-library-path-error',
        logLabel: '[SettingsDialog] Failed to add library path',
      });
    }
  }, [settings, handleLibraryChange]);

  const handleRemoveLibraryPath = useCallback(
    (pathToRemove: string) => {
      handleLibraryChange(
        'customPaths',
        settings.library.customPaths.filter((p) => p !== pathToRemove)
      );
    },
    [settings, handleLibraryChange]
  );

  const handleClose = useCallback(() => {
    saveVimConfig(localVimConfig, settings);
    onClose();
  }, [localVimConfig, settings, onClose]);

  const handleOpenMobileSection = useCallback((section: SettingsDialogSection) => {
    setActiveSection(section);
    setMobilePage('section');
  }, []);

  const handleMobileBack = useCallback(() => {
    restoreMobileSectionRef.current = true;
    setMobilePage('home');
  }, []);

  useMobileWebBackLayer(isOpen && layout === 'mobile', handleClose);
  useMobileWebBackLayer(
    isOpen && layout === 'mobile' && mobilePage === 'section',
    handleMobileBack
  );

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // defaultPrevented: an inner layer (dropdown, popover) already consumed this Escape
      if (event.key === 'Escape' && !event.defaultPrevented) handleClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, handleClose]);

  if (!isOpen) return null;

  const navItems: { key: SettingsDialogSection; label: string; icon: React.ReactNode }[] = [
    { key: 'appearance', label: t('settings.sectionAppearance'), icon: <TbPalette size={16} /> },
    { key: 'viewer', label: t('settings.sectionViewer'), icon: <TbBox size={16} /> },
    { key: 'editor', label: t('settings.sectionEditor'), icon: <TbCode size={16} /> },
    { key: 'project', label: t('settings.sectionProject'), icon: <TbRuler size={16} /> },
    { key: 'privacy', label: t('settings.sectionPrivacy'), icon: <TbShield size={16} /> },
    ...(!isDesktop
      ? [
          {
            key: 'feedback' as const,
            label: t('settings.sectionFeedback'),
            icon: <TbMessageReport size={16} />,
          },
        ]
      : []),
    ...(isDesktop
      ? [
          {
            key: 'libraries' as const,
            label: t('settings.sectionLibraries'),
            icon: <TbBooks size={16} />,
          },
        ]
      : []),
    { key: 'ai', label: t('settings.sectionAi'), icon: <TbSparkles size={16} /> },
    ...(!isDesktop
      ? [
          {
            key: 'about' as const,
            label: t('settings.sectionAbout'),
            icon: <TbInfoCircle size={16} />,
          },
        ]
      : []),
    ...(!isDesktop && developerModeUnlocked
      ? [
          {
            key: 'developer' as const,
            label: t('settings.sectionDeveloper'),
            icon: <TbDeviceDesktopCode size={16} data-testid="developer-mode-nav-icon" />,
          },
        ]
      : []),
  ];

  const sectionTitle: Record<SettingsDialogSection, string> = {
    appearance: t('settings.sectionAppearance'),
    viewer: t('settings.sectionViewer'),
    editor: t('settings.sectionEditor'),
    project: t('settings.sectionProject'),
    privacy: t('settings.sectionPrivacy'),
    libraries: t('settings.sectionLibraries'),
    ai: t('settings.sectionAi'),
    about: t('settings.sectionAbout'),
    developer: t('settings.sectionDeveloper'),
    feedback: t('settings.sectionFeedback'),
  };

  const activeContent = (
    <>
      {activeSection === 'appearance' && (
        <AppearanceSettings settings={settings} onAppearanceChange={handleAppearanceChange} />
      )}
      {activeSection === 'viewer' && (
        <ViewerSettings
          settings={settings}
          onViewerChange={handleViewerChange}
          webRenderThreadsAvailable={webRenderThreadsAvailable}
        />
      )}
      {activeSection === 'project' && (
        <ProjectSettings
          settings={settings}
          onViewerChange={handleViewerChange}
          onProjectChange={handleProjectChange}
        />
      )}
      {activeSection === 'editor' && (
        <EditorSettings
          settings={settings}
          onEditorChange={handleEditorChange}
          localVimConfig={localVimConfig}
          onLocalVimConfigChange={setLocalVimConfig}
        />
      )}
      {activeSection === 'privacy' && (
        <PrivacySettings settings={settings} onPrivacyChange={handlePrivacyChange} />
      )}
      {activeSection === 'feedback' && <FeedbackSettings />}
      {activeSection === 'libraries' && (
        <LibrariesSettings
          settings={settings}
          autoDiscoveredPaths={autoDiscoveredPaths}
          onLibraryChange={handleLibraryChange}
          onAddPath={handleAddLibraryPath}
          onRemovePath={handleRemoveLibraryPath}
        />
      )}
      {activeSection === 'ai' && (
        <AiSettings isOpen={isOpen} onCanSaveChange={() => {}} showProviderSettings={isDesktop} />
      )}
      {activeSection === 'about' && (
        <AboutSettings onDeveloperModeUnlock={handleDeveloperModeUnlock} />
      )}
      {activeSection === 'developer' && (
        <DeveloperSettings
          developerModeEnabled={settings.debug.developerModeEnabled}
          editorEnabled={settings.debug.editorEnabled}
          showFailedToolCalls={settings.debug.showFailedToolCalls}
          copyConversationContextEnabled={settings.debug.copyConversationContextEnabled}
          showTurnTokenUsage={settings.debug.showTurnTokenUsage}
          hideToolResults={settings.debug.hideToolResults !== false}
          onDeveloperModeEnabledChange={(enabled) =>
            handleDeveloperPreferenceChange('developerModeEnabled', enabled)
          }
          onEditorEnabledChange={(enabled) =>
            handleDeveloperPreferenceChange('editorEnabled', enabled)
          }
          onShowFailedToolCallsChange={(enabled) =>
            handleDeveloperPreferenceChange('showFailedToolCalls', enabled)
          }
          onCopyConversationContextEnabledChange={(enabled) =>
            handleDeveloperPreferenceChange('copyConversationContextEnabled', enabled)
          }
          onShowTurnTokenUsageChange={(enabled) =>
            handleDeveloperPreferenceChange('showTurnTokenUsage', enabled)
          }
          onHideToolResultsChange={(enabled) =>
            handleDeveloperPreferenceChange('hideToolResults', enabled)
          }
          onClearBrowserData={handleClearBrowserData}
        />
      )}
    </>
  );

  if (layout === 'mobile') {
    return (
      <div className="mobile-settings-dialog__backdrop fixed inset-0 z-[200]">
        <section
          className="mobile-settings-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mobile-settings-dialog-title"
          data-testid="mobile-settings-dialog"
        >
          <header className="mobile-settings-dialog__header">
            <IconButton
              size="md"
              className="mobile-settings-dialog__close"
              onClick={mobilePage === 'section' ? handleMobileBack : handleClose}
              title={
                mobilePage === 'section'
                  ? t('settings.mobileBackToIndex')
                  : t('common.closeSettings')
              }
              aria-label={
                mobilePage === 'section'
                  ? t('settings.mobileBackToIndex')
                  : t('common.closeSettings')
              }
              data-testid={
                mobilePage === 'section' ? 'mobile-settings-back-button' : 'settings-close-button'
              }
            >
              {mobilePage === 'section' ? <TbChevronLeft size={21} /> : <TbX size={18} />}
            </IconButton>
            <div className="mobile-settings-dialog__heading">
              <Text id="mobile-settings-dialog-title" variant="section-heading" color="primary">
                {mobilePage === 'section' ? sectionTitle[activeSection] : t('common.settings')}
              </Text>
              <Text variant="caption" color="tertiary">
                {mobilePage === 'section'
                  ? t('common.settings')
                  : t('settings.mobileChooseSection')}
              </Text>
            </div>
          </header>

          {mobilePage === 'home' ? (
            <main ref={mobileHomeRef} className="mobile-settings-dialog__home">
              <nav
                className="mobile-settings-dialog__home-list"
                aria-label={t('common.settings')}
                data-testid="mobile-settings-home"
              >
                {/* eslint-disable no-restricted-syntax -- the mobile first-level settings list uses a dedicated full-width navigation row */}
                {navItems.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    data-testid={`settings-nav-${item.key}`}
                    data-settings-section={item.key}
                    data-active={activeSection === item.key}
                    aria-current={activeSection === item.key ? 'page' : undefined}
                    onClick={() => handleOpenMobileSection(item.key)}
                    className="mobile-settings-dialog__home-item"
                  >
                    <span className="settings-nav-icon">{item.icon}</span>
                    <span className="mobile-settings-dialog__home-label">{item.label}</span>
                    <TbChevronRight
                      className="mobile-settings-dialog__home-chevron"
                      size={18}
                      aria-hidden="true"
                    />
                  </button>
                ))}
                {/* eslint-enable no-restricted-syntax */}
              </nav>
            </main>
          ) : (
            <main className="mobile-settings-dialog__content">
              <div className="mobile-settings-dialog__section">{activeContent}</div>
            </main>
          )}
        </section>
      </div>
    );
  }

  return (
    <div
      className="settings-dialog-backdrop fixed inset-0 flex items-center justify-center z-50"
      style={{ backgroundColor: 'rgba(0, 0, 0, 0.18)' }}
      onClick={handleClose}
    >
      <div
        className="settings-dialog settings-dialog-enter glass-dialog rounded-2xl shadow-2xl w-full max-w-4xl mx-4 flex h-[min(660px,85vh)] overflow-hidden"
        style={{
          border: '1px solid var(--border-primary)',
        }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-dialog-title"
      >
        {/* Left Sidebar */}
        <div
          className="settings-dialog__nav-shell glass-dialog-side w-48 flex flex-col shrink-0"
          style={{
            borderRight: '1px solid var(--border-primary)',
          }}
        >
          <div
            className="settings-dialog__eyebrow"
            style={{ padding: 'var(--space-5) var(--space-4) var(--space-3)' }}
          >
            <Text id="settings-dialog-title" variant="overline" as="h2" color="tertiary">
              {t('common.settings')}
            </Text>
          </div>
          <nav className="settings-dialog__nav flex-1 px-2 flex flex-col" style={{ gap: '2px' }}>
            {/* eslint-disable no-restricted-syntax -- nav items rely on the .settings-nav-item CSS states (active rail, hover); <Button> doesn't support them */}
            {navItems.map((item) => (
              <button
                key={item.key}
                type="button"
                data-testid={`settings-nav-${item.key}`}
                data-active={activeSection === item.key}
                onClick={() => setActiveSection(item.key)}
                className="settings-nav-item"
              >
                <span className="settings-nav-icon">{item.icon}</span>
                {item.label}
              </button>
            ))}
            {/* eslint-enable no-restricted-syntax */}
          </nav>
        </div>

        {/* Right Content */}
        <div className="settings-dialog__content flex-1 flex flex-col min-w-0">
          {/* Header */}
          <div
            className="settings-dialog__content-header flex items-center justify-between shrink-0"
            style={{
              borderBottom: '1px solid var(--border-primary)',
              padding: `var(--space-3) var(--space-dialog-padding-x)`,
            }}
          >
            <Text variant="section-heading" color="primary">
              {sectionTitle[activeSection]}
            </Text>
            <IconButton
              size="sm"
              onClick={handleClose}
              title={t('common.closeSettings')}
              aria-label={t('common.closeSettings')}
              data-testid="settings-close-button"
            >
              <TbX size={16} />
            </IconButton>
          </div>

          {/* Content */}
          <div
            className="settings-scrollbar flex-1 overflow-y-auto"
            style={{ padding: `var(--space-dialog-padding-y) var(--space-dialog-padding-x)` }}
          >
            {activeContent}
          </div>
        </div>
      </div>
    </div>
  );
}
