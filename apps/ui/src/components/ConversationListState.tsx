import { TbLoader2 } from 'react-icons/tb';

interface ConversationListStateProps {
  isLoading: boolean;
  isEmpty: boolean;
  loadingLabel?: string;
  emptyTitle?: string;
  emptyDescription?: string;
  className?: string;
}

const SKELETON_ROWS = [
  { titleWidth: '62%', metaWidth: '42%' },
  { titleWidth: '76%', metaWidth: '50%' },
  { titleWidth: '54%', metaWidth: '38%' },
] as const;

export function ConversationListState({
  isLoading,
  isEmpty,
  loadingLabel = '正在加载对话…',
  emptyTitle = '暂无对话历史',
  emptyDescription,
  className = '',
}: ConversationListStateProps) {
  if (isLoading) {
    return (
      <div
        className={`px-3 py-5 ${className}`}
        role="status"
        aria-live="polite"
        aria-label={loadingLabel}
        data-testid="conversation-list-loading"
      >
        <div className="flex items-center gap-2 px-1 text-[11px] font-medium text-[var(--text-secondary)]">
          <span
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border"
            style={{
              background: 'color-mix(in srgb, var(--accent-primary) 10%, var(--bg-primary))',
              borderColor: 'color-mix(in srgb, var(--accent-primary) 28%, var(--border-subtle))',
              color: 'var(--accent-primary)',
            }}
          >
            <TbLoader2
              size={13}
              strokeWidth={2.2}
              className="motion-safe:animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
          </span>
          <span>{loadingLabel}</span>
          <span
            className="ml-auto h-px flex-1 opacity-70"
            style={{
              background: 'linear-gradient(90deg, var(--border-primary), transparent)',
            }}
            aria-hidden="true"
          />
        </div>

        <div
          className="mt-3 space-y-1 motion-safe:animate-pulse motion-reduce:animate-none"
          aria-hidden="true"
        >
          {SKELETON_ROWS.map((row, index) => (
            <div
              key={row.titleWidth}
              className="flex h-12 items-center gap-2.5 rounded-lg px-2.5"
              style={{
                background:
                  index === 0
                    ? 'color-mix(in srgb, var(--bg-tertiary) 66%, transparent)'
                    : 'transparent',
              }}
            >
              <span
                className="h-6 w-0.5 shrink-0 rounded-full"
                style={{
                  background:
                    'color-mix(in srgb, var(--accent-primary) 40%, var(--border-primary))',
                  opacity: 1 - index * 0.2,
                }}
              />
              <span className="min-w-0 flex-1 space-y-2">
                <span
                  className="block h-1.5 rounded-full bg-[var(--border-primary)]"
                  style={{ width: row.titleWidth }}
                />
                <span
                  className="block h-1 rounded-full bg-[var(--border-subtle)]"
                  style={{ width: row.metaWidth }}
                />
              </span>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (!isEmpty) return null;

  return (
    <div
      className={`px-3 py-8 text-center text-xs text-[var(--text-tertiary)] ${className}`}
      data-testid="conversation-list-empty"
    >
      {emptyTitle}
      {emptyDescription ? <div className="mt-1 text-[10px]">{emptyDescription}</div> : null}
    </div>
  );
}
