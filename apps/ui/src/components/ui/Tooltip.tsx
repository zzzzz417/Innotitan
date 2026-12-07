import { forwardRef, type ComponentPropsWithoutRef } from 'react';
import * as RadixTooltip from '@radix-ui/react-tooltip';

// ─── Provider ────────────────────────────────────────────────────────────────

export type TooltipProviderProps = ComponentPropsWithoutRef<typeof RadixTooltip.Provider>;

export const TooltipProvider = ({ delayDuration = 600, ...props }: TooltipProviderProps) => (
  <RadixTooltip.Provider delayDuration={delayDuration} {...props} />
);

// ─── Root ─────────────────────────────────────────────────────────────────────

export const Tooltip = RadixTooltip.Root;

// ─── Trigger ─────────────────────────────────────────────────────────────────

export const TooltipTrigger = RadixTooltip.Trigger;

// ─── Content ─────────────────────────────────────────────────────────────────

export const TooltipContent = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof RadixTooltip.Content>
>(({ className = '', style, children, sideOffset = 6, ...props }, ref) => {
  return (
    <RadixTooltip.Portal>
      <RadixTooltip.Content
        ref={ref}
        sideOffset={sideOffset}
        className={['select-none', className].filter(Boolean).join(' ')}
        style={{
          backgroundColor: 'var(--bg-elevated)',
          color: 'var(--text-primary)',
          border: '1px solid var(--border-secondary)',
          borderRadius: 'var(--radius-md)',
          boxShadow: '0 4px 12px rgba(0,0,0,0.3)',
          fontSize: '12px',
          lineHeight: '1.4',
          padding: '4px 8px',
          zIndex: 9999,
          maxWidth: '240px',
          ...style,
        }}
        {...props}
      >
        {children}
        {/* The arrow overlaps the content border by 1px so the border line never
            shows across its base, and strokes only its two slanted edges so it reads
            as one continuous outline with the bubble. Radix rotates it per side. */}
        <RadixTooltip.Arrow asChild width={12} height={7}>
          <svg viewBox="0 0 12 7" style={{ display: 'block', transform: 'translateY(-1px)' }}>
            <polygon points="0,0 12,0 6,6" fill="var(--bg-elevated)" />
            <polyline
              points="0,0 6,6 12,0"
              fill="none"
              stroke="var(--border-secondary)"
              strokeWidth={1}
              strokeLinejoin="round"
            />
          </svg>
        </RadixTooltip.Arrow>
      </RadixTooltip.Content>
    </RadixTooltip.Portal>
  );
});
TooltipContent.displayName = 'TooltipContent';
