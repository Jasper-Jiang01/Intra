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
  const cls = [
    'intra-segmented',
    `intra-segmented--${variant}`,
    `intra-segmented--${size}`,
    fullWidth ? 'is-full' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className={cls}
      role={isTabs ? 'tablist' : 'radiogroup'}
      aria-label={ariaLabel}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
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
