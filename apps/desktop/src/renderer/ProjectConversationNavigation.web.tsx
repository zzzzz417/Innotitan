import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { TbX } from 'react-icons/tb';
import './ProjectConversationNavigation.css';

export type ProjectContextTab = 'conversations' | 'versions';

interface ProjectConversationNavigationProps {
  projectName: string;
  conversationCount: number;
  conversationsLoading: boolean;
  currentModelVersion: number | null;
  tab: ProjectContextTab | null;
  onTabChange: (tab: ProjectContextTab | null) => void;
  children: ReactNode;
}

export function ProjectConversationNavigation({
  projectName,
  conversationCount,
  conversationsLoading,
  currentModelVersion,
  tab,
  onTabChange,
  children,
}: ProjectConversationNavigationProps) {
  const panelRef = useRef<HTMLElement>(null);
  const triggers = useRef<Partial<Record<ProjectContextTab, HTMLButtonElement | null>>>({});
  const retained = useRef<{ tab: ProjectContextTab; children: ReactNode } | null>(null);
  const [present, setPresent] = useState(false);
  const panelId = useId();
  const latestTab = useRef(tab);
  latestTab.current = tab;

  // Keep the selected list mounted during its short exit, including on selection.
  useLayoutEffect(() => {
    if (!tab) return;
    retained.current = { tab, children };
    setPresent(true);
  }, [tab, children]);
  useEffect(() => {
    if (tab || !present) return;
    const timer = window.setTimeout(
      () => {
        setPresent(false);
        retained.current = null;
      },
      window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 140
    );
    return () => window.clearTimeout(timer);
  }, [tab, present]);

  useEffect(() => {
    if (!tab) return;
    const panel = panelRef.current;
    const trigger = triggers.current[tab];
    panel?.focus({ preventScroll: true });
    // Context menus and confirmation dialogs are portaled by their own owners.
    const hasNestedOverlay = () =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          '[role="dialog"], [role="alertdialog"], [role="menu"], [data-radix-popper-content-wrapper]'
        )
      ).some(
        (node) => node !== panel && !panel?.contains(node) && node.getClientRects().length > 0
      );
    const focusable = () =>
      Array.from(
        panel?.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), a[href], select:not(:disabled), [tabindex="0"]'
        ) ?? []
      ).filter((node) => node.getClientRects().length > 0);
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || hasNestedOverlay()) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onTabChange(null);
      } else if (event.key === 'Tab') {
        const items = focusable();
        const first = items[0];
        const last = items[items.length - 1];
        if (
          !first ||
          (event.shiftKey
            ? document.activeElement === first || document.activeElement === panel
            : document.activeElement === last || document.activeElement === panel)
        ) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      }
    };
    const focusin = (event: FocusEvent) => {
      if (!(event.target instanceof Node) || panel?.contains(event.target) || hasNestedOverlay())
        return;
      panel?.focus({ preventScroll: true });
    };
    document.addEventListener('keydown', keydown);
    document.addEventListener('focusin', focusin);
    return () => {
      document.removeEventListener('keydown', keydown);
      document.removeEventListener('focusin', focusin);
      queueMicrotask(() => {
        if (!latestTab.current && trigger?.isConnected && trigger.getClientRects().length) {
          trigger.focus({ preventScroll: true });
        }
      });
    };
  }, [tab, onTabChange]);

  useLayoutEffect(() => {
    if (panelRef.current) panelRef.current.inert = !tab;
  }, [tab, present]);

  const displayedTab = tab ?? retained.current?.tab;
  const title = displayedTab === 'conversations' ? '对话记录' : '历史版本';
  return (
    <div className="project-context-navigation" data-testid="project-conversation-navigation">
      {(['conversations', 'versions'] as const).map((value) => (
        <button
          key={value}
          ref={(node) => {
            triggers.current[value] = node;
          }}
          type="button"
          className="project-context-navigation__link"
          aria-haspopup="dialog"
          aria-expanded={tab === value}
          aria-controls={tab === value ? panelId : undefined}
          onClick={() => onTabChange(value)}
          data-testid={`project-${value}-trigger`}
        >
          {value === 'conversations' ? '对话记录' : '历史版本'}
        </button>
      ))}
      {(tab || present) && displayedTab
        ? createPortal(
            <div
              className="project-context-overlay"
              data-state={tab ? 'open' : 'closing'}
              onPointerDown={(event) => {
                if (event.target === event.currentTarget && tab) {
                  // Do not let the backdrop's default pointer focus override restoration.
                  event.preventDefault();
                  onTabChange(null);
                }
              }}
            >
              <section
                ref={panelRef}
                id={panelId}
                role="dialog"
                aria-modal="true"
                aria-labelledby={`${panelId}-title`}
                aria-describedby={`${panelId}-description`}
                tabIndex={-1}
                className="project-context-dialog glass-dialog"
                data-testid="project-context-dialog"
              >
                <header className="project-context-dialog__header">
                  <div className="min-w-0 flex-1">
                    <h2
                      id={`${panelId}-title`}
                      className="text-sm font-semibold text-[var(--text-primary)]"
                    >
                      {title}
                    </h2>
                    <p
                      id={`${panelId}-description`}
                      className="mt-1 truncate text-xs text-[var(--text-tertiary)]"
                    >
                      {projectName}
                      {displayedTab === 'conversations'
                        ? ` · ${conversationsLoading ? '加载中' : `${conversationCount} 个对话`}`
                        : currentModelVersion
                          ? ` · 当前 v${currentModelVersion}`
                          : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="project-context-dialog__close"
                    aria-label={`关闭${title}`}
                    onClick={() => onTabChange(null)}
                  >
                    <TbX size={18} aria-hidden="true" />
                  </button>
                </header>
                {tab ? children : retained.current?.children}
              </section>
            </div>,
            document.body
          )
        : null}
    </div>
  );
}
