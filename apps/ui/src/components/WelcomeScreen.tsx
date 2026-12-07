import { useMemo } from 'react';
import type { ModelSelectionSurface } from '../analytics/runtime';
import { Button, IconButton, Text } from './ui';
import { AiComposer } from './AiComposer';
import type { PromptAssistController } from '../hooks/usePromptAssist';
import { ModelSelector } from './ModelSelector';
import { WelcomeTemplateBrowser } from './WelcomeTemplateBrowser';
import { LoginButton } from './LoginButton';
import { UserMenu } from './UserMenu';
import { BrandLogo } from './BrandLogo';
import { TbArrowRight, TbFolderOpen, TbUsers } from 'react-icons/tb';
import { SettingsGearIcon } from './icons/PreviewToolIcons';
import { t } from '../i18n';
import { useAiProviderConfigs } from '../stores/aiProviderConfigStore';
import { refreshServerManagedTierCatalog } from '../services/aiTierCatalog';
import { useIsLoggedIn } from '../stores/authStore';
import type { AiDraft, AttachmentStore } from '../types/aiChat';
import type { TemplateListItem } from '../types/template';

interface WelcomeScreenProps {
  promptAssist?: PromptAssistController;
  draft: AiDraft;
  attachments: AttachmentStore;
  draftErrors: string[];
  draftVisionBlockMessage?: string | null;
  draftVisionWarningMessage?: string | null;
  canSubmitDraft: boolean;
  isProcessingAttachments: boolean;
  onDraftTextChange: (text: string) => void;
  onDraftFilesSelected: (files: File[], sourceSurface?: ModelSelectionSurface) => void;
  onDraftRemoveAttachment: (attachmentId: string, sourceSurface?: ModelSelectionSurface) => void;
  onStartWithDraft: (draftOverride?: AiDraft) => void;
  onStartManually: () => void;
  onOpenTemplate?: (template: TemplateListItem) => void;
  onOpenSettings?: () => void;
  userSettingsOpen?: boolean;
  onUserSettingsOpenChange?: (open: boolean) => void;
  onOpenPreferences?: () => void;
  /** Opens the public model community. */
  onOpenCommunity?: () => void;
  currentModel?: string;
  requiresVisionModel?: boolean;
  availableProviders?: string[];
  onModelChange?: (model: string, sourceSurface?: ModelSelectionSurface) => void;
  /** Resolved default project directory path (null on web → hidden) */
  projectDirectory?: string | null;
  /** Called when user clicks "Change" to pick a different default project directory */
  onChangeProjectDirectory?: () => void;
}

function getExamplePrompts() {
  return [
    t('welcome.examplePromptLamp'),
    t('welcome.examplePromptPhoneStand'),
    t('welcome.examplePromptGear'),
    t('welcome.examplePromptBracket'),
    t('welcome.examplePromptPenHolder'),
  ];
}

export function WelcomeScreen({
  promptAssist,
  draft,
  attachments,
  draftErrors,
  draftVisionBlockMessage,
  draftVisionWarningMessage,
  canSubmitDraft,
  isProcessingAttachments,
  onDraftTextChange,
  onDraftFilesSelected,
  onDraftRemoveAttachment,
  onStartWithDraft,
  onStartManually,
  onOpenTemplate,
  onOpenSettings,
  userSettingsOpen,
  onUserSettingsOpenChange,
  onOpenPreferences,
  onOpenCommunity,
  currentModel = 'claude-sonnet-4-5',
  requiresVisionModel = false,
  availableProviders = [],
  onModelChange,
  projectDirectory,
  onChangeProjectDirectory,
}: WelcomeScreenProps) {
  const { configs: aiProviderConfigs, catalogStatus } = useAiProviderConfigs();
  const hasApiKey = aiProviderConfigs.length > 0;
  const isLoggedIn = useIsLoggedIn();
  const examplePrompts = getExamplePrompts();

  // Shorten home directory to ~/ for display
  const displayPath = useMemo(() => {
    if (!projectDirectory) return null;
    try {
      // Match /Users/<username>/ or /home/<username>/
      return projectDirectory.replace(/^\/(?:Users|home)\/[^/]+/, '~');
    } catch {
      return projectDirectory;
    }
  }, [projectDirectory]);

  return (
    <div
      data-testid="welcome-screen"
      className="relative h-full overflow-y-auto overflow-x-hidden"
      style={{ backgroundColor: 'var(--bg-primary)' }}
    >
      {/* Keep account and community access available while working with personal templates. */}
      <div
        className="glass-header sticky top-0 z-20 flex h-[52px] items-center justify-between px-4"
        style={{ borderBottom: '1px solid var(--border-subtle)' }}
      >
        <div className="flex items-center">
          <BrandLogo />
          {onOpenCommunity ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onOpenCommunity}
              className="ml-3 gap-1.5 text-xs"
              data-testid="welcome-community-button"
            >
              <TbUsers size={15} aria-hidden />
              模型社区
            </Button>
          ) : null}
        </div>
        <div className="flex items-center" style={{ gap: 'var(--space-control-gap)' }}>
          {isLoggedIn ? (
            <UserMenu
              accountOpen={userSettingsOpen}
              onAccountOpenChange={onUserSettingsOpenChange}
              onOpenPreferences={onOpenPreferences}
            />
          ) : (
            <LoginButton />
          )}
          {(isLoggedIn ? onUserSettingsOpenChange : onOpenSettings) ? (
            <IconButton
              size="sm"
              onClick={() => (isLoggedIn ? onUserSettingsOpenChange?.(true) : onOpenSettings?.())}
              title={isLoggedIn ? t('userMenu.accountSettings') : t('common.settings')}
              aria-label={isLoggedIn ? t('userMenu.accountSettings') : t('common.settings')}
              data-testid="welcome-settings-button"
            >
              <SettingsGearIcon size={16} />
            </IconButton>
          ) : null}
        </div>
      </div>
      <div className="mx-auto flex min-h-[calc(100%-52px)] w-full max-w-3xl flex-col justify-center space-y-7 px-4 py-8 sm:px-8 sm:py-12">
        <Text variant="page-heading" className="text-center">
          {t('welcome.title')}
        </Text>

        {hasApiKey ? (
          <div data-testid="welcome-ai-entry" className="space-y-6 ph-no-capture">
            <div>
              <AiComposer
                promptAssist={promptAssist}
                draft={draft}
                attachments={attachments}
                isProcessingAttachments={isProcessingAttachments}
                canSubmit={canSubmitDraft}
                blockedMessage={draftVisionBlockMessage}
                warningMessage={draftVisionWarningMessage}
                errors={draftErrors}
                placeholder={t('welcome.placeholder')}
                rows={3}
                variant="welcome"
                submitLabel={t('welcome.generate')}
                submitTitle={t('welcome.generate')}
                trailingControls={
                  <ModelSelector
                    currentModel={currentModel}
                    availableProviders={availableProviders}
                    onChange={(model) => onModelChange?.(model, 'welcome')}
                    compact
                    requiresVision={requiresVisionModel}
                  />
                }
                onTextChange={onDraftTextChange}
                onFilesSelected={onDraftFilesSelected}
                onRemoveAttachment={onDraftRemoveAttachment}
                onSubmit={onStartWithDraft}
              />
              {displayPath && (
                <div
                  className="flex items-center gap-2 mt-2"
                  data-testid="welcome-project-directory"
                >
                  <TbFolderOpen
                    size={14}
                    style={{ color: 'var(--text-tertiary)', flexShrink: 0 }}
                  />
                  <Text
                    variant="caption"
                    color="tertiary"
                    className="truncate"
                    title={projectDirectory!}
                  >
                    {displayPath}
                  </Text>
                  {onChangeProjectDirectory && (
                    <a
                      href="#"
                      onClick={(e) => {
                        e.preventDefault();
                        onChangeProjectDirectory();
                      }}
                      className="text-xs shrink-0 underline hover:no-underline"
                      style={{ color: 'var(--accent-primary)' }}
                    >
                      {t('welcome.changeDirectory')}
                    </a>
                  )}
                </div>
              )}
            </div>
            <div className="space-y-3">
              <Text
                variant="section-heading"
                weight="semibold"
                color="tertiary"
                className="text-[11px] tracking-[0.08em]"
              >
                {t('welcome.examples')}
              </Text>
              <div className="flex flex-wrap gap-2">
                {examplePrompts.map((example) => (
                  <Button
                    key={example}
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      if (!hasApiKey) return;
                      onStartWithDraft({ text: example, attachmentIds: [] });
                    }}
                    disabled={!hasApiKey}
                    title={!hasApiKey ? t('welcome.modelUnavailableHint') : example}
                    style={{
                      borderRadius: 'var(--radius-full)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    {example}
                  </Button>
                ))}
              </div>
            </div>
          </div>
        ) : catalogStatus === 'loading' ? (
          <div
            className="rounded-xl p-4"
            style={{
              backgroundColor: 'var(--bg-secondary)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <div
              role="status"
              className="flex items-center justify-center gap-2 text-sm"
              style={{ color: 'var(--text-secondary)' }}
            >
              <span
                className="h-4 w-4 animate-spin rounded-full border-2"
                style={{
                  borderColor: 'var(--border-primary)',
                  borderTopColor: 'var(--accent-primary)',
                }}
                aria-hidden="true"
              />
              {t('aiAccess.loadingModels')}
            </div>
          </div>
        ) : (
          <div
            className="rounded-xl p-4 text-center"
            style={{
              backgroundColor: 'var(--bg-secondary)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <Text variant="body" className="mb-2">
              {t('aiAccess.modelCatalogFailed')}
            </Text>
            <div className="flex items-center justify-center gap-3">
              <Button
                type="button"
                variant="primary"
                onClick={() => {
                  void refreshServerManagedTierCatalog().catch(() => undefined);
                }}
              >
                {t('aiAccess.retryModels')}
              </Button>
              <Text variant="caption" color="tertiary">
                <a
                  href="#"
                  onClick={(event) => {
                    event.preventDefault();
                    onOpenSettings?.();
                  }}
                  className="underline hover:no-underline"
                  style={{ color: 'var(--accent-primary)' }}
                >
                  {t('common.openSettings')}
                </a>
              </Text>
            </div>
          </div>
        )}

        <div className="-mb-2 flex justify-center">
          <Button
            variant="toolbar"
            size="lg"
            onClick={onStartManually}
            className="welcome-workspace-entry group relative h-11 gap-0 overflow-hidden px-0 text-sm font-semibold"
            style={{
              minWidth: '11rem',
              height: '2.75rem',
              backgroundColor: 'color-mix(in srgb, var(--bg-elevated) 92%, var(--accent-primary))',
              borderColor: 'color-mix(in srgb, var(--border-primary) 78%, var(--accent-primary))',
              color: 'var(--text-primary)',
            }}
            data-testid="welcome-enter-workspace"
          >
            <span className="w-full px-10 text-center tracking-[0.02em]">
              {t('welcome.enterWorkspace')}
            </span>
            <span
              className="welcome-workspace-entry__arrow pointer-events-none absolute right-4 flex items-center justify-center"
              style={{ color: 'var(--accent-primary)' }}
              aria-hidden="true"
            >
              <TbArrowRight size={17} />
            </span>
          </Button>
        </div>

        {onOpenTemplate ? (
          <WelcomeTemplateBrowser isLoggedIn={isLoggedIn} onOpenTemplate={onOpenTemplate} />
        ) : null}
      </div>
    </div>
  );
}
