import { ButtonHTMLAttributes, CSSProperties, forwardRef, type ReactNode } from 'react';
import { CONTROL_RADIUS_CLASS, CONTROL_SIZE_CLASSES } from './controlStyles';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'success' | 'danger' | 'ghost' | 'toolbar';
  size?: 'sm' | 'md' | 'lg';
  isActive?: boolean;
  isLoading?: boolean;
  loadingLabel?: ReactNode;
}

const DISABLED_STYLE: CSSProperties = {
  backgroundColor: 'var(--bg-secondary)',
  color: 'var(--text-secondary)',
  cursor: 'not-allowed',
  opacity: 0.65,
  border: '1px solid var(--border-primary)',
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      variant = 'secondary',
      size = 'md',
      isActive,
      isLoading = false,
      loadingLabel,
      className = '',
      disabled,
      type = 'button',
      style,
      onMouseEnter: userMouseEnter,
      onMouseLeave: userMouseLeave,
      ...props
    },
    ref
  ) => {
    const isDisabled = disabled || isLoading;

    const getBaseStyle = (): CSSProperties => {
      if (isDisabled) return DISABLED_STYLE;
      switch (variant) {
        case 'primary':
          return {
            backgroundColor: 'var(--accent-primary)',
            color: 'var(--text-inverse)',
            border: '1px solid var(--accent-primary)',
            boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.06)',
          };
        case 'secondary':
          return {
            backgroundColor: isActive
              ? 'color-mix(in srgb, var(--accent-primary) 15%, var(--bg-secondary))'
              : 'var(--bg-secondary)',
            color: 'var(--text-primary)',
            border: `1px solid ${isActive ? 'var(--accent-primary)' : 'var(--border-primary)'}`,
          };
        case 'ghost':
          return { backgroundColor: 'transparent', color: 'var(--text-secondary)' };
        case 'toolbar':
          return {
            backgroundColor: 'var(--bg-elevated)',
            color: 'var(--text-secondary)',
            border: '1px solid var(--border-primary)',
          };
        case 'success':
          return {
            backgroundColor: 'var(--color-success)',
            color: 'var(--text-inverse)',
            border: 'none',
          };
        case 'danger':
          return {
            backgroundColor: 'var(--color-error)',
            color: 'var(--text-inverse)',
            border: 'none',
          };
      }
    };

    const handleMouseEnter = (e: React.MouseEvent<HTMLButtonElement>) => {
      if (!isDisabled) {
        const el = e.currentTarget;
        switch (variant) {
          case 'primary':
            el.style.backgroundColor = 'var(--accent-hover)';
            el.style.borderColor = 'var(--accent-hover)';
            break;
          case 'secondary':
            el.style.backgroundColor = isActive
              ? 'color-mix(in srgb, var(--accent-primary) 22%, var(--bg-secondary))'
              : 'color-mix(in srgb, var(--accent-primary) 12%, var(--bg-secondary))';
            break;
          case 'ghost':
            el.style.backgroundColor = 'var(--bg-secondary)';
            el.style.color = 'var(--text-primary)';
            break;
          case 'toolbar':
            el.style.backgroundColor = 'var(--bg-tertiary)';
            el.style.color = 'var(--text-primary)';
            break;
        }
      }
      userMouseEnter?.(e);
    };

    const handleMouseLeave = (e: React.MouseEvent<HTMLButtonElement>) => {
      if (!isDisabled) {
        const el = e.currentTarget;
        switch (variant) {
          case 'primary':
            el.style.backgroundColor = 'var(--accent-primary)';
            el.style.borderColor = 'var(--accent-primary)';
            break;
          case 'secondary':
            el.style.backgroundColor = isActive
              ? 'color-mix(in srgb, var(--accent-primary) 15%, var(--bg-secondary))'
              : 'var(--bg-secondary)';
            break;
          case 'ghost':
            el.style.backgroundColor = 'transparent';
            el.style.color = 'var(--text-secondary)';
            break;
          case 'toolbar':
            // restore a caller-supplied surface (e.g. frosted-glass overrides) instead of the variant default
            el.style.backgroundColor = (style?.backgroundColor as string) ?? 'var(--bg-elevated)';
            el.style.color = 'var(--text-secondary)';
            break;
        }
      }
      userMouseLeave?.(e);
    };

    const baseClasses = `inline-flex items-center justify-center ${CONTROL_RADIUS_CLASS} font-medium transition-colors focus:outline-none focus-visible:ring-2`;

    return (
      <button
        ref={ref}
        type={type}
        className={`${baseClasses} ${CONTROL_SIZE_CLASSES[size]} ${className}`}
        style={{ ...getBaseStyle(), ...style }}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        disabled={isDisabled}
        aria-busy={isLoading || undefined}
        {...props}
      >
        {isLoading ? (
          <>
            <span
              aria-hidden
              className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent"
            />
            {loadingLabel ?? props.children}
          </>
        ) : (
          props.children
        )}
      </button>
    );
  }
);

Button.displayName = 'Button';
