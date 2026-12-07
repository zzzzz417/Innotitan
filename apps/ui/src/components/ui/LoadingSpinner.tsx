import type { CSSProperties } from 'react';

export interface LoadingSpinnerProps {
  size?: number;
  label?: string;
  className?: string;
  style?: CSSProperties;
}

/** Shared loading indicator for asynchronous UI work. */
export function LoadingSpinner({ size = 12, label, className = '', style }: LoadingSpinnerProps) {
  return (
    <span
      className={`inline-block shrink-0 animate-spin rounded-full border-2 ${className}`}
      role={label ? 'status' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      style={{
        width: size,
        height: size,
        borderColor: 'var(--border-primary)',
        borderTopColor: 'var(--accent-primary)',
        ...style,
      }}
    />
  );
}
