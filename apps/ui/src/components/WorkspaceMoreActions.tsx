import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { TbDots } from 'react-icons/tb';
import { useI18n } from '../i18n';
import { Button } from './ui';
import './WorkspaceMoreActions.css';

/** Keep children mounted so opening a child dialog survives closing this popover. */
export function WorkspaceMoreActions({ children }: { children: ReactNode }) {
  const { locale } = useI18n();
  const label = locale === 'en' ? 'More actions' : '更多操作';
  const id = useId();
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const positionPanel = () => {
      const trigger = triggerRef.current?.getBoundingClientRect();
      const panel = panelRef.current;
      if (!trigger || !panel) return;
      setPosition({
        top: trigger.bottom + 6,
        left: Math.max(
          8,
          Math.min(trigger.right - panel.offsetWidth, window.innerWidth - panel.offsetWidth - 8)
        ),
      });
    };
    positionPanel();
    panelRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    window.addEventListener('resize', positionPanel);
    return () => window.removeEventListener('resize', positionPanel);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!panelRef.current?.contains(target) && !triggerRef.current?.contains(target)) {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);

  const closeAndFocusTrigger = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  return (
    <>
      <Button
        ref={triggerRef}
        size="sm"
        variant="ghost"
        className="workspace-more-actions__trigger gap-1.5"
        data-testid="workspace-more-actions-button"
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <TbDots size={16} aria-hidden />
        <span className="workspace-header-optional-label">{locale === 'en' ? 'More' : '更多'}</span>
      </Button>
      {createPortal(
        <div
          ref={panelRef}
          id={id}
          hidden={!open}
          role="dialog"
          aria-label={label}
          className="workspace-more-actions__panel"
          data-testid="workspace-more-actions-panel"
          style={position}
          onKeyDown={(event) => {
            if (!event.currentTarget.contains(event.target as Node)) return;
            if (event.key === 'Tab') {
              const actions =
                event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
              const boundary = actions[event.shiftKey ? 0 : actions.length - 1];
              if (event.target === boundary) {
                // Continue through the toolbar rather than the portal's document order.
                closeAndFocusTrigger();
                if (event.shiftKey) event.preventDefault();
              }
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              closeAndFocusTrigger();
            }
          }}
          onBlur={(event) => {
            if (
              event.relatedTarget &&
              event.relatedTarget !== triggerRef.current &&
              !event.currentTarget.contains(event.relatedTarget)
            ) {
              setOpen(false);
            }
          }}
          onClickCapture={(event) => {
            // Portaled child dialogs bubble through React; only handle actual popover rows.
            if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target))
              return;
            if (event.target.closest('button:not(:disabled)')) closeAndFocusTrigger();
          }}
        >
          {children}
        </div>,
        document.body
      )}
    </>
  );
}
