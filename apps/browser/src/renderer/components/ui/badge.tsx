import type { CSSProperties, ReactNode } from 'react';

export type BadgeTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export interface BadgeProps {
  tone?: BadgeTone;
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
}

export function Badge({ tone = 'neutral', children, className, style }: BadgeProps) {
  const cls = ['intra-badge', `intra-badge--${tone}`, className].filter(Boolean).join(' ');
  return (
    <span className={cls} style={style}>
      {children}
    </span>
  );
}
