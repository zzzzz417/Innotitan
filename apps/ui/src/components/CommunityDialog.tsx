import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { TbX } from 'react-icons/tb';
import { IconButton, Text } from './ui';
import './CommunityDialogs.css';

/** Shared focus boundary, including a share dialog opened above the immersive viewer. */
export function CommunityDialog({
  open,
  onClose,
  title,
  children,
  className = '',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  className?: string;
}) {
  const id = useId();
  const overlay = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.focus();
    const keydown = (event: KeyboardEvent) => {
      const dialogs = document.querySelectorAll('.community-dialog-overlay');
      if (dialogs[dialogs.length - 1] !== overlay.current) return;
      if (event.key === 'Escape') {
        const menu =
          event.target instanceof Element
            ? event.target.closest('details.community-viewer__menu[open]')
            : null;
        // The viewer's disclosure owns the first Escape; a second closes the dialog.
        if (menu && panel.current?.contains(menu)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        close.current();
      } else if (event.key === 'Tab') {
        const controls = Array.from(
          panel.current?.querySelectorAll<HTMLElement>(
            'button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex="0"]'
          ) ?? []
        ).filter((element) => !element.closest('[aria-hidden="true"]'));
        const first = controls[0],
          last = controls[controls.length - 1];
        if (!first) {
          event.preventDefault();
          panel.current?.focus();
        } else if (
          event.shiftKey &&
          (document.activeElement === first ||
            document.activeElement === panel.current ||
            !panel.current?.contains(document.activeElement))
        ) {
          event.preventDefault();
          last.focus();
        } else if (
          !event.shiftKey &&
          (document.activeElement === last || !panel.current?.contains(document.activeElement))
        ) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', keydown, true);
    return () => {
      document.removeEventListener('keydown', keydown, true);
      if (previous?.isConnected) previous.focus();
    };
  }, [open]);
  if (!open) return null;
  return createPortal(
    <div
      ref={overlay}
      className={`community-dialog-overlay ${className}`}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        tabIndex={-1}
        className="community-dialog-panel"
      >
        <header className="community-dialog-heading">
          <Text id={id} variant="section-heading">
            {title}
          </Text>
          <IconButton title="关闭" aria-label={`关闭${title}`} onClick={onClose}>
            <TbX size={20} />
          </IconButton>
        </header>
        {children}
      </div>
    </div>,
    document.body
  );
}
