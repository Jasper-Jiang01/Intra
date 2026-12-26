import { useCallback, useLayoutEffect, useRef, useState } from 'react';

export interface SegmentedOption {
  value: string;
  label: string;
}

export interface SegmentedControlProps {
  value: string;
  onChange: (value: string) => void;
  options: SegmentedOption[];
  size?: 'sm' | 'md';
  variant?: 'tray' | 'buttons';
  kind?: 'segment' | 'tabs';
  fullWidth?: boolean;
  'aria-label'?: string;
  className?: string;
}

export function SegmentedControl({
  value,
  onChange,
  options,
  size = 'sm',
  variant = 'tray',
  kind = 'segment',
  fullWidth = false,
  'aria-label': ariaLabel,
  className,
}: SegmentedControlProps) {
  const isTabs = kind === 'tabs';
  const rootRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [thumb, setThumb] = useState<{ left: number; width: number } | null>(null);
  const [animated, setAnimated] = useState(false);

  const measure = useCallback(() => {
    if (variant !== 'tray') {
      setThumb(null);
      return;
    }
    const idx = options.findIndex((opt) => opt.value === value);
    const activeBtn = idx >= 0 ? btnRefs.current[idx] : null;
    if (!activeBtn) {
      setThumb(null);
      return;
    }
    setThumb((prev) => {
      const next = { left: activeBtn.offsetLeft, width: activeBtn.offsetWidth };
      if (prev && prev.left === next.left && prev.width === next.width) return prev;
      return next;
    });
  }, [options, value, variant]);

  useLayoutEffect(() => {
    measure();
    if (variant !== 'tray' || animated) return;
    const raf = requestAnimationFrame(() => setAnimated(true));
    return () => cancelAnimationFrame(raf);
  }, [measure, variant, animated]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || variant !== 'tray' || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(root);
    return () => observer.disconnect();
  }, [measure, variant]);

  const hasThumb = variant === 'tray' && thumb !== null;
  const cls = [
    'intra-segmented',
    `intra-segmented--${variant}`,
    `intra-segmented--${size}`,
    fullWidth ? 'is-full' : '',
    hasThumb ? 'has-thumb' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      ref={rootRef}
      className={cls}
      role={isTabs ? 'tablist' : 'radiogroup'}
      aria-label={ariaLabel}
    >
      {hasThumb && thumb && (
        <span
          aria-hidden="true"
          className={`intra-segmented__thumb${animated ? ' is-animated' : ''}`}
          style={{ width: `${thumb.width}px`, transform: `translateX(${thumb.left}px)` }}
        />
      )}
      {options.map((opt, idx) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(el) => {
              btnRefs.current[idx] = el;
            }}
            type="button"
            role={isTabs ? 'tab' : 'radio'}
            aria-selected={isTabs ? active : undefined}
            aria-checked={isTabs ? undefined : active}
            className={['intra-segmented__item', active ? 'is-active' : '']
              .filter(Boolean)
              .join(' ')}
            onClick={() => onChange(opt.value)}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
