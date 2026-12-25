import { ChevronDown } from 'lucide-react';
import { useId } from 'react';

export interface SelectOption {
  value: string;
  label: string;
  description?: string;
}

export interface SelectProps {
  label?: string;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  className?: string;
}

export function Select({
  label,
  value,
  options,
  onChange,
  disabled = false,
  className,
}: SelectProps) {
  const id = useId();
  const activeOption = options.find((o) => o.value === value);

  return (
    <div className={['intra-field', className].filter(Boolean).join(' ')}>
      {label ? (
        <label className="intra-field__label" htmlFor={id}>
          {label}
        </label>
      ) : null}
      <div className="intra-select-wrap">
        <select
          id={id}
          className="intra-select"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        >
          {options.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <ChevronDown size={13} className="intra-select__chevron" aria-hidden="true" />
      </div>
      {activeOption?.description ? (
        <span className="intra-field__hint">{activeOption.description}</span>
      ) : null}
    </div>
  );
}
