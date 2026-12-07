import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  TbArrowBackUp,
  TbLoader2,
  TbPaperclip,
  TbPhoto,
  TbPlayerStopFilled,
  TbSend,
  TbWand,
  TbX,
} from 'react-icons/tb';
import { LuDices } from 'react-icons/lu';
import { Button, IconButton } from './ui';
import type { ModelSelectionSurface } from '../analytics/runtime';
import { usePromptAssist, type PromptAssistController } from '../hooks/usePromptAssist';
import type { AiDraft, AttachmentStore } from '../types/aiChat';
import { t } from '../i18n';

interface AiComposerProps {
  promptAssist?: PromptAssistController;
  draft: AiDraft;
  attachments: AttachmentStore;
  disabled?: boolean;
  isProcessingAttachments: boolean;
  canSubmit: boolean;
  blockedMessage?: string | null;
  warningMessage?: string | null;
  errors?: string[];
  placeholder: string;
  rows?: number;
  maxRows?: number;
  variant?: 'panel' | 'welcome';
  submitLabel?: string;
  submitTitle?: string;
  helperText?: ReactNode;
  trailingControls?: ReactNode;
  autoFocus?: boolean;
  /** Offer "I'm feeling lucky" on an empty draft; hosts hide it once a conversation exists. */
  showLuckyPrompt?: boolean;
  onTextChange: (text: string) => void;
  onFilesSelected: (files: File[], sourceSurface?: ModelSelectionSurface) => void;
  onRemoveAttachment: (attachmentId: string, sourceSurface?: ModelSelectionSurface) => void;
  onSubmit: () => void;
  onCancel?: () => void;
}

export interface AiComposerRef {
  focus: () => void;
}

function hasFilePayload(event: React.DragEvent | DragEvent) {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files');
}

function getComposerSourceSurface(variant: 'panel' | 'welcome'): ModelSelectionSurface {
  return variant === 'welcome' ? 'welcome' : 'ai_panel';
}

function getClipboardImageExtension(mimeType: string): string {
  if (mimeType === 'image/jpeg') return 'jpg';
  if (mimeType === 'image/webp') return 'webp';
  return 'png';
}

function prepareClipboardImage(file: File, index: number, fallbackMimeType?: string): File {
  const mimeType = file.type || fallbackMimeType || 'image/png';
  if (file.name.trim() && file.type) return file;

  return new File(
    [file],
    `pasted-image-${Date.now()}-${index + 1}.${getClipboardImageExtension(mimeType)}`,
    {
      type: mimeType,
      lastModified: file.lastModified || Date.now(),
    }
  );
}

function getClipboardImageFiles(clipboardData: DataTransfer): File[] {
  const itemFiles = Array.from(clipboardData.items ?? [])
    .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
    .map((item) => ({ file: item.getAsFile(), mimeType: item.type }))
    .filter((entry): entry is { file: File; mimeType: string } => entry.file instanceof File)
    .map((entry, index) => prepareClipboardImage(entry.file, index, entry.mimeType));

  if (itemFiles.length > 0) return itemFiles;

  return Array.from(clipboardData.files ?? [])
    .filter((file) => file.type.startsWith('image/'))
    .map((file, index) => prepareClipboardImage(file, index));
}

// App supplies a controller whose requests survive switching welcome/workspace surfaces.
// Standalone composers retain their own lifecycle (e.g. isolated embeds and tests).
export const AiComposer = forwardRef<AiComposerRef, AiComposerProps>((props, ref) =>
  props.promptAssist ? (
    <AiComposerView {...props} promptAssist={props.promptAssist} ref={ref} />
  ) : (
    <StandaloneAiComposer {...props} ref={ref} />
  )
);

const StandaloneAiComposer = forwardRef<AiComposerRef, AiComposerProps>((props, ref) => {
  const promptAssist = usePromptAssist({
    text: props.draft.text,
    onTextChange: props.onTextChange,
    enabled: !props.disabled,
  });
  return <AiComposerView {...props} promptAssist={promptAssist} ref={ref} />;
});
StandaloneAiComposer.displayName = 'StandaloneAiComposer';

const AiComposerView = forwardRef<
  AiComposerRef,
  AiComposerProps & { promptAssist: PromptAssistController }
>(
  (
    {
      promptAssist,
      draft,
      attachments,
      disabled = false,
      isProcessingAttachments,
      canSubmit,
      blockedMessage,
      warningMessage,
      errors = [],
      placeholder,
      rows = 2,
      maxRows = rows,
      variant = 'panel',
      submitLabel = 'Send',
      submitTitle,
      helperText,
      trailingControls,
      autoFocus = true,
      showLuckyPrompt = true,
      onTextChange,
      onFilesSelected,
      onRemoveAttachment,
      onSubmit,
      onCancel,
    },
    ref
  ) => {
    const [isDragActive, setIsDragActive] = useState(false);
    const isAssisting = promptAssist.pending !== null;
    // While an assist request runs, the draft is owned by it: no edits, uploads or sends.
    const inputLocked = disabled || isAssisting;
    const hasDraftText = draft.text.trim().length > 0;
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const dragDepthRef = useRef(0);

    useImperativeHandle(ref, () => ({
      focus: () => {
        textareaRef.current?.focus();
      },
    }));

    useEffect(() => {
      if (autoFocus && !disabled) {
        textareaRef.current?.focus();
      }
    }, [autoFocus, disabled]);

    useLayoutEffect(() => {
      if (variant !== 'panel' || !textareaRef.current) return;

      const textarea = textareaRef.current;
      textarea.style.height = '0px';

      const computedStyle = window.getComputedStyle(textarea);
      const lineHeight = Number.parseFloat(computedStyle.lineHeight) || 20;
      const paddingTop = Number.parseFloat(computedStyle.paddingTop) || 0;
      const paddingBottom = Number.parseFloat(computedStyle.paddingBottom) || 0;
      const borderTop = Number.parseFloat(computedStyle.borderTopWidth) || 0;
      const borderBottom = Number.parseFloat(computedStyle.borderBottomWidth) || 0;
      const minHeight = lineHeight * rows + paddingTop + paddingBottom + borderTop + borderBottom;
      const maxHeight =
        lineHeight * maxRows + paddingTop + paddingBottom + borderTop + borderBottom;
      const nextHeight = Math.min(Math.max(textarea.scrollHeight, minHeight), maxHeight);

      textarea.style.height = `${nextHeight}px`;
      textarea.style.overflowY = textarea.scrollHeight > maxHeight ? 'auto' : 'hidden';
    }, [draft.text, maxRows, rows, variant]);

    const draftAttachments = useMemo(
      () =>
        draft.attachmentIds
          .map((id) => attachments[id])
          .filter((attachment): attachment is NonNullable<(typeof attachments)[string]> =>
            Boolean(attachment)
          ),
      [attachments, draft.attachmentIds]
    );

    const submitDisabled =
      inputLocked || isProcessingAttachments || !canSubmit || Boolean(blockedMessage);

    const handleFiles = (files: FileList | File[] | null) => {
      if (inputLocked || !files?.length) return;
      onFilesSelected(Array.from(files), getComposerSourceSurface(variant));
    };

    const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
        event.preventDefault();
        if (!submitDisabled) {
          onSubmit();
        }
      }

      if (event.key === 'Escape' && onCancel && disabled) {
        event.preventDefault();
        onCancel();
      }
    };

    const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
      if (inputLocked) return;

      const imageFiles = getClipboardImageFiles(event.clipboardData);
      if (imageFiles.length === 0) return;

      event.preventDefault();
      handleFiles(imageFiles);
    };

    const resetDragState = () => {
      dragDepthRef.current = 0;
      setIsDragActive(false);
    };

    const handleDragEnter = (event: React.DragEvent<HTMLDivElement>) => {
      if (inputLocked || !hasFilePayload(event)) return;
      event.preventDefault();
      dragDepthRef.current += 1;
      setIsDragActive(true);
    };

    const handleDragOver = (event: React.DragEvent<HTMLDivElement>) => {
      if (inputLocked || !hasFilePayload(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';

      if (!isDragActive) {
        setIsDragActive(true);
      }
    };

    const handleDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
      if (inputLocked || !hasFilePayload(event)) return;

      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setIsDragActive(false);
      }
    };

    const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
      if (inputLocked || !hasFilePayload(event)) return;
      event.preventDefault();
      resetDragState();
      handleFiles(event.dataTransfer.files);
    };

    const rootBorderColor = isDragActive
      ? 'var(--accent-primary)'
      : variant === 'welcome'
        ? 'var(--border-secondary)'
        : 'var(--border-primary)';

    return (
      <div
        data-testid="ai-composer"
        className={`ai-composer border transition-colors ph-no-capture ${
          variant === 'panel' ? 'ai-composer--panel' : ''
        } ${isAssisting ? 'is-assisting' : ''}`}
        aria-busy={isAssisting || undefined}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        style={{
          borderColor: isDragActive ? rootBorderColor : 'var(--border-subtle)',
          boxShadow: isDragActive
            ? '0 0 0 1px var(--accent-primary)'
            : variant === 'panel'
              ? '0 8px 24px rgba(0, 0, 0, 0.10), 0 2px 6px rgba(0, 0, 0, 0.06)'
              : '0 10px 30px rgba(0, 0, 0, 0.08), 0 2px 6px rgba(0, 0, 0, 0.05)',
          borderRadius: 'var(--radius-xl)',
        }}
      >
        <div className={variant === 'welcome' ? 'p-4' : 'p-3'}>
          <div className="ai-composer__input">
            <textarea
              ref={textareaRef}
              value={draft.text}
              readOnly={isAssisting}
              onChange={(event) => {
                if (!isAssisting) onTextChange(event.target.value);
              }}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              enterKeyHint={variant === 'panel' ? 'send' : undefined}
              placeholder={placeholder}
              className="w-full resize-none focus:outline-none text-sm"
              style={{
                backgroundColor: 'transparent',
                color: 'var(--text-primary)',
                minHeight: variant === 'welcome' ? (rows >= 4 ? '84px' : undefined) : undefined,
                fontFamily: 'inherit',
                padding: variant === 'welcome' ? undefined : '0.125rem 0.25rem 0.25rem',
                lineHeight: variant === 'welcome' ? undefined : '1.45',
              }}
              rows={rows}
              disabled={disabled}
              title={variant === 'panel' ? 'Enter submits. Shift+Enter adds a newline.' : undefined}
            />
            {isAssisting && (
              <div className="ai-composer__assist-overlay" role="status" aria-live="polite">
                <span className="ai-composer__assist-shimmer" aria-hidden="true" />
                <span className="ai-composer__assist-label">
                  {promptAssist.pending === 'lucky'
                    ? t('promptAssist.luckyPending')
                    : t('promptAssist.optimizePending')}
                </span>
              </div>
            )}
          </div>

          {draftAttachments.length > 0 && (
            <div
              className={
                variant === 'welcome'
                  ? 'mt-3 flex flex-wrap gap-2'
                  : 'mt-2 flex gap-2 overflow-x-auto pb-1'
              }
            >
              {draftAttachments.map((attachment) => (
                <div
                  key={attachment.id}
                  className="group relative rounded-md border p-1.5"
                  style={{
                    width: variant === 'welcome' ? '112px' : '84px',
                    flex: variant === 'welcome' ? undefined : '0 0 auto',
                    backgroundColor: 'var(--bg-secondary)',
                    borderColor:
                      attachment.status === 'error'
                        ? 'var(--color-error)'
                        : attachment.status === 'pending'
                          ? 'var(--color-warning)'
                          : 'var(--border-secondary)',
                  }}
                >
                  {/* eslint-disable-next-line no-restricted-syntax -- absolute overlay X button on an image thumbnail (h-5 w-5 rounded-full); neither <Button> nor <IconButton> supports this 20px pill-dismiss size without className fights */}
                  <button
                    type="button"
                    onClick={() =>
                      onRemoveAttachment(attachment.id, getComposerSourceSurface(variant))
                    }
                    className="ai-composer__remove-attachment absolute right-1 top-1 z-10 flex h-5 w-5 items-center justify-center rounded-full opacity-0 transition-opacity group-hover:opacity-100"
                    style={{
                      color: 'var(--text-primary)',
                      backgroundColor: 'rgba(0, 0, 0, 0.55)',
                    }}
                    disabled={isAssisting}
                    title={t('aiComposer.removeAttachment', { filename: attachment.filename })}
                    aria-label={t('aiComposer.removeAttachment', {
                      filename: attachment.filename,
                    })}
                  >
                    <TbX size={12} />
                  </button>

                  {attachment.previewUrl ? (
                    <img
                      src={attachment.previewUrl}
                      alt={attachment.filename}
                      className="w-full rounded object-cover"
                      style={{
                        height: variant === 'welcome' ? '60px' : '52px',
                        backgroundColor: 'var(--bg-tertiary)',
                      }}
                    />
                  ) : (
                    <div
                      className="w-full rounded flex items-center justify-center text-xs"
                      style={{
                        height: variant === 'welcome' ? '60px' : '52px',
                        backgroundColor: 'var(--bg-tertiary)',
                        color: 'var(--text-tertiary)',
                      }}
                    >
                      {t('aiComposer.noPreview')}
                    </div>
                  )}

                  <div className="mt-1.5 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div
                        className="text-[11px] font-medium truncate"
                        style={{ color: 'var(--text-primary)' }}
                        title={attachment.filename}
                      >
                        {attachment.filename}
                      </div>
                      <div
                        className="text-[10px] truncate"
                        style={{ color: 'var(--text-tertiary)' }}
                      >
                        {attachment.status === 'ready'
                          ? `${Math.round(attachment.sizeBytes / 1024)} KB`
                          : attachment.status === 'pending'
                            ? t('aiComposer.processing')
                            : t('aiComposer.notAttached')}
                      </div>
                    </div>
                  </div>

                  {attachment.errorMessage && (
                    <div className="mt-1 text-[10px]" style={{ color: 'var(--color-error)' }}>
                      {attachment.errorMessage}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {(errors.length > 0 || blockedMessage || warningMessage || isDragActive) && (
            <div className={variant === 'welcome' ? 'mt-3 space-y-1' : 'mt-1.5 space-y-1'}>
              {isDragActive && (
                <div className="text-xs" style={{ color: 'var(--accent-primary)' }}>
                  {t('aiComposer.dropHint')}
                </div>
              )}
              {blockedMessage && (
                <div className="text-xs" style={{ color: 'var(--color-error)' }}>
                  {blockedMessage}
                </div>
              )}
              {warningMessage && !blockedMessage && (
                <div className="text-xs" style={{ color: 'var(--color-warning)' }}>
                  {warningMessage}
                </div>
              )}
              {errors.map((error) => (
                <div key={error} className="text-xs" style={{ color: 'var(--color-error)' }}>
                  {error}
                </div>
              ))}
            </div>
          )}

          <div className="ai-composer__actions mt-2 flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                multiple
                className="hidden"
                onChange={(event) => {
                  handleFiles(event.target.files);
                  event.currentTarget.value = '';
                }}
              />
              <IconButton
                type="button"
                size={variant === 'panel' ? 'md' : 'sm'}
                variant={variant === 'panel' ? 'toolbar' : 'default'}
                className={variant === 'panel' ? 'ai-composer__upload' : undefined}
                onClick={() => fileInputRef.current?.click()}
                disabled={inputLocked}
                aria-label={t('aiComposer.uploadImage')}
                title={t('aiComposer.uploadImage')}
                style={
                  variant === 'panel'
                    ? {
                        width: '32px',
                        height: '32px',
                        borderRadius: 'var(--radius-md)',
                      }
                    : undefined
                }
              >
                {variant === 'panel' ? <TbPhoto size={15} /> : <TbPaperclip size={14} />}
              </IconButton>
              {promptAssist.available &&
                (promptAssist.pending === 'lucky' || (showLuckyPrompt && !hasDraftText)) && (
                  <PromptAssistButton
                    variant={variant}
                    mode="lucky"
                    pending={promptAssist.pending === 'lucky'}
                    disabled={isAssisting || promptAssist.remaining('lucky') === 0}
                    remaining={promptAssist.remaining('lucky')}
                    onClick={() =>
                      promptAssist.pending === 'lucky'
                        ? promptAssist.cancel()
                        : promptAssist.run('lucky')
                    }
                  />
                )}
              {variant === 'welcome' && (
                <div
                  className="min-w-0 truncate text-xs whitespace-nowrap"
                  style={{ color: 'var(--text-tertiary)' }}
                >
                  {t('aiComposer.maxImages')}
                </div>
              )}
            </div>

            <div
              className="flex items-center gap-2"
              style={{
                marginLeft: variant === 'welcome' ? undefined : 'auto',
                justifyContent: 'flex-end',
              }}
            >
              {helperText ? (
                <div
                  className="text-xs text-right"
                  style={{
                    color: 'var(--text-tertiary)',
                    display: variant === 'welcome' ? 'block' : 'none',
                  }}
                >
                  {helperText}
                </div>
              ) : null}
              {promptAssist.canUndo && (
                <PromptAssistUndoButton variant={variant} onClick={promptAssist.undo} />
              )}
              {promptAssist.available &&
                (promptAssist.pending === 'optimize' ||
                  (hasDraftText && promptAssist.pending !== 'lucky')) && (
                  <PromptAssistButton
                    variant={variant}
                    mode="optimize"
                    pending={promptAssist.pending === 'optimize'}
                    disabled={isAssisting || promptAssist.remaining('optimize') === 0}
                    remaining={promptAssist.remaining('optimize')}
                    onClick={() =>
                      promptAssist.pending === 'optimize'
                        ? promptAssist.cancel()
                        : promptAssist.run('optimize')
                    }
                  />
                )}
              {trailingControls}
              {disabled && onCancel ? (
                <Button
                  variant="danger"
                  size={variant === 'panel' ? 'sm' : 'md'}
                  className={variant === 'panel' ? 'ai-composer__submit' : undefined}
                  onClick={() => onCancel()}
                  data-testid="ai-cancel-button"
                  title={t('aiComposer.cancel')}
                  aria-label={t('aiComposer.cancel')}
                  style={
                    variant === 'panel'
                      ? {
                          width: '40px',
                          height: '32px',
                          minWidth: '40px',
                          padding: 0,
                          borderRadius: 'var(--radius-md)',
                        }
                      : undefined
                  }
                >
                  {variant === 'panel' ? <TbPlayerStopFilled size={15} /> : t('aiComposer.cancel')}
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size={variant === 'panel' ? 'sm' : 'md'}
                  onClick={() => onSubmit()}
                  disabled={submitDisabled}
                  title={submitTitle}
                  aria-label={variant === 'panel' ? submitLabel : undefined}
                  data-testid="ai-submit-button"
                  className={variant === 'panel' ? 'ai-composer__submit' : undefined}
                  style={
                    variant === 'panel'
                      ? {
                          width: '40px',
                          height: '32px',
                          minWidth: '40px',
                          padding: 0,
                          borderRadius: 'var(--radius-md)',
                          backgroundColor: 'var(--accent-primary)',
                          border: '1px solid var(--accent-primary)',
                          color: 'var(--text-inverse)',
                          opacity: 1,
                        }
                      : undefined
                  }
                >
                  {variant === 'panel' ? <TbSend size={16} /> : submitLabel}
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }
);

AiComposer.displayName = 'AiComposer';
AiComposerView.displayName = 'AiComposerView';

function promptAssistTitle(mode: 'lucky' | 'optimize', remaining: number | null): string {
  const label = mode === 'lucky' ? t('promptAssist.lucky') : t('promptAssist.optimize');
  if (remaining === null) return label;
  if (remaining === 0) return t('promptAssist.quotaExhausted');
  return `${label} · ${t('promptAssist.remainingToday', { count: remaining })}`;
}

function PromptAssistButton({
  variant,
  mode,
  pending,
  disabled,
  remaining,
  onClick,
}: {
  variant: 'panel' | 'welcome';
  mode: 'lucky' | 'optimize';
  pending: boolean;
  disabled: boolean;
  remaining: number | null;
  onClick: () => void;
}) {
  // While its request runs, the same button cancels it and unlocks the draft.
  const title = pending ? t('promptAssist.cancel') : promptAssistTitle(mode, remaining);
  const iconSize = variant === 'panel' ? 16 : 15;
  const icon = pending ? (
    <TbLoader2 size={iconSize} className="ai-composer__assist-spinner" aria-hidden="true" />
  ) : mode === 'lucky' ? (
    <LuDices size={iconSize} aria-hidden="true" />
  ) : (
    <TbWand size={iconSize} aria-hidden="true" />
  );
  const testId = mode === 'lucky' ? 'prompt-assist-lucky' : 'prompt-assist-optimize';

  // The welcome composer has room to name the lucky action; elsewhere icons keep the row compact.
  if (variant === 'welcome' && mode === 'lucky') {
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="ai-composer__assist ai-composer__assist--labeled shrink-0"
        onClick={onClick}
        disabled={!pending && disabled}
        aria-busy={pending || undefined}
        isActive={pending}
        title={title}
        aria-label={title}
        data-testid={testId}
        style={{ gap: '0.375rem' }}
      >
        {icon}
        <span>{pending ? t('promptAssist.cancel') : t('promptAssist.lucky')}</span>
      </Button>
    );
  }

  return (
    <IconButton
      type="button"
      size={variant === 'panel' ? 'md' : 'sm'}
      variant={variant === 'panel' ? 'toolbar' : 'default'}
      className="ai-composer__assist shrink-0"
      onClick={onClick}
      disabled={!pending && disabled}
      aria-busy={pending || undefined}
      isActive={pending}
      title={title}
      aria-label={title}
      data-testid={testId}
      style={
        variant === 'panel'
          ? { width: '32px', height: '32px', borderRadius: 'var(--radius-md)' }
          : undefined
      }
    >
      {icon}
    </IconButton>
  );
}

function PromptAssistUndoButton({
  variant,
  onClick,
}: {
  variant: 'panel' | 'welcome';
  onClick: () => void;
}) {
  if (variant === 'welcome') {
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="ai-composer__assist-undo shrink-0"
        onClick={onClick}
        title={t('promptAssist.undoTitle')}
        aria-label={t('promptAssist.undoTitle')}
        data-testid="prompt-assist-undo"
        style={{ gap: '0.375rem' }}
      >
        <TbArrowBackUp size={15} aria-hidden="true" />
        <span>{t('promptAssist.undo')}</span>
      </Button>
    );
  }
  return (
    <IconButton
      type="button"
      size="md"
      variant="toolbar"
      className="ai-composer__assist-undo shrink-0"
      onClick={onClick}
      title={t('promptAssist.undoTitle')}
      aria-label={t('promptAssist.undoTitle')}
      data-testid="prompt-assist-undo"
      style={{ width: '32px', height: '32px', borderRadius: 'var(--radius-md)' }}
    >
      <TbArrowBackUp size={16} aria-hidden="true" />
    </IconButton>
  );
}
