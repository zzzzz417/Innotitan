import { IconButton, LoadingSpinner, Text } from './ui';
import { useI18n } from '../i18n';

export function PreviewLoading({
  compiling = false,
  message,
  onCancel,
}: {
  compiling?: boolean;
  message?: string;
  onCancel?: () => void;
}) {
  const { t } = useI18n();
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="preview-loading-status"
      className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center"
    >
      <div
        className="flex items-center gap-3 rounded-lg border px-4 py-3 shadow-lg"
        style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
      >
        <LoadingSpinner size={22} />
        <Text variant="body" color="secondary">
          {message ?? t(compiling ? 'preview.compiling' : 'preview.loadingModel')}
        </Text>
        {onCancel && (
          <IconButton
            size="sm"
            className="pointer-events-auto"
            title={t(compiling ? 'preview.cancelCompilation' : 'preview.cancelLoading')}
            onClick={(event) => {
              event.stopPropagation();
              onCancel();
            }}
          >
            <span aria-hidden="true" className="text-xl leading-none">
              ×
            </span>
          </IconButton>
        )}
      </div>
    </div>
  );
}
