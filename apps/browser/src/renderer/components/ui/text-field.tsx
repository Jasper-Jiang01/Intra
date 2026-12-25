import { Check, Copy, Eye, EyeOff } from 'lucide-react';
import { useId, useState, type InputHTMLAttributes } from 'react';

export interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  label?: string;
  hint?: string;
  error?: string;
  copyable?: boolean;
}

export function TextField({
  label,
  hint,
  error,
  type = 'text',
  copyable = false,
  readOnly,
  value,
  className,
  id,
  ...rest
}: TextFieldProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const [revealed, setRevealed] = useState(false);
  const [copied, setCopied] = useState(false);

  const isPassword = type === 'password';
  const effectiveType = isPassword && revealed ? 'text' : type;

  const handleCopy = async () => {
    const text = typeof value === 'string' ? value : String(value ?? '');
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard may be unavailable in restricted environments
    }
  };

  return (
    <div className={['intra-field', className].filter(Boolean).join(' ')}>
      {label ? (
        <label className="intra-field__label" htmlFor={inputId}>
          {label}
        </label>
      ) : null}
      <div className={['intra-field__control', error ? 'is-error' : ''].filter(Boolean).join(' ')}>
        <input
          id={inputId}
          type={effectiveType}
          value={value}
          readOnly={readOnly}
          className="intra-field__input"
          aria-invalid={error ? true : undefined}
          {...rest}
        />
        {isPassword ? (
          <button
            type="button"
            className="intra-field__action"
            onClick={() => setRevealed((prev) => !prev)}
            aria-label={revealed ? 'Hide password' : 'Show password'}
          >
            {revealed ? <EyeOff size={13} /> : <Eye size={13} />}
          </button>
        ) : null}
        {copyable ? (
          <button
            type="button"
            className="intra-field__action"
            onClick={() => void handleCopy()}
            aria-label={copied ? 'Copied' : 'Copy value'}
            title={copied ? 'Copied' : 'Copy'}
          >
            {copied ? <Check size={13} /> : <Copy size={13} />}
          </button>
        ) : null}
      </div>
      {error ? (
        <span className="intra-field__error">{error}</span>
      ) : hint ? (
        <span className="intra-field__hint">{hint}</span>
      ) : null}
    </div>
  );
}
