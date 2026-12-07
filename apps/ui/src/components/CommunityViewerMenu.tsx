import { useCallback, useEffect, useRef, type ReactNode } from 'react';
import { TbChevronDown } from 'react-icons/tb';
import './CommunityViewer.css';

/** Native disclosure semantics with one open menu and predictable keyboard focus. */
export function CommunityViewerMenu({
  label,
  icon,
  children,
}: {
  label: string;
  icon?: ReactNode;
  children: ReactNode;
}) {
  const target = useRef<HTMLDetailsElement>(null);
  const close = useCallback((restoreFocus = false) => {
    if (!target.current) return;
    target.current.open = false;
    if (restoreFocus) target.current.querySelector('summary')?.focus();
  }, []);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (
        target.current?.open &&
        event.target instanceof Node &&
        !target.current.contains(event.target)
      )
        close();
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [close]);
  return (
    <details
      ref={target}
      className="community-viewer__menu"
      onToggle={() => {
        if (!target.current?.open) return;
        const viewer =
          target.current.closest('.community-gallery') ??
          target.current.closest('.community-viewer');
        for (const other of viewer?.querySelectorAll<HTMLDetailsElement>(
          'details.community-viewer__menu'
        ) ?? []) {
          if (other !== target.current) other.open = false;
        }
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !target.current?.open) return;
        event.preventDefault();
        event.stopPropagation();
        close(true);
      }}
    >
      <summary>
        {icon}
        {label}
        <TbChevronDown size={12} />
      </summary>
      <div
        className="community-viewer__menu-panel"
        onClick={(event) => {
          const button = event.target instanceof Element ? event.target.closest('button') : null;
          if (button && !button.disabled) close(true);
        }}
      >
        {children}
      </div>
    </details>
  );
}
