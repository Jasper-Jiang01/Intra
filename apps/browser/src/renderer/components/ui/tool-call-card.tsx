import { AlertCircle, Check, ChevronDown, ChevronRight, Copy, Loader2, Terminal } from 'lucide-react';
import { useState, type ReactNode } from 'react';

export type ToolCallStatus = 'running' | 'success' | 'error';

export interface ToolCallGroupProps {
  label: string;
  runningLabel?: string;
  defaultOpen?: boolean;
  children: ReactNode;
}

export function ToolCallGroup({
  label,
  defaultOpen = false,
  children,
}: ToolCallGroupProps) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div className="intra-tool-group">
      <button
        type="button"
        className="intra-tool-group__toggle"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        <span>{label}</span>
      </button>
      {open ? <div className="intra-tool-group__list">{children}</div> : null}
    </div>
  );
}

export interface ToolCallCardProps {
  name: string;
  summary?: string;
  status: ToolCallStatus;
  startedAt?: number;
  duration?: number;
  args?: unknown;
  result?: unknown;
  error?: string;
}

function formatJson(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function ToolCallCard({
  name,
  summary,
  status,
  duration,
  args,
  result,
  error,
}: ToolCallCardProps) {
  const [open, setOpen] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1400);
    } catch {
      // Ignore clipboard failures
    }
  };

  const hasDetail = args !== undefined || result !== undefined || Boolean(error);

  return (
    <div className={['intra-tool-card', `is-${status}`].join(' ')}>
      <button
        type="button"
        className="intra-tool-card__head"
        disabled={!hasDetail}
        aria-expanded={hasDetail ? open : undefined}
        onClick={() => hasDetail && setOpen((prev) => !prev)}
      >
        <span className="intra-tool-card__status" aria-hidden="true">
          {status === 'running' ? (
            <Loader2 size={12} className="intra-spin" />
          ) : status === 'error' ? (
            <AlertCircle size={12} />
          ) : (
            <Check size={12} />
          )}
        </span>
        <Terminal size={12} className="intra-tool-card__icon" aria-hidden="true" />
        <code className="intra-tool-card__name">{name}</code>
        {summary ? <span className="intra-tool-card__summary">{summary}</span> : null}
        {duration !== undefined ? (
          <span className="intra-tool-card__dur">
            {duration >= 1000 ? `${(duration / 1000).toFixed(1)}s` : `${Math.round(duration)}ms`}
          </span>
        ) : null}
        {hasDetail ? (
          <span className="intra-tool-card__chev" aria-hidden="true">
            {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </span>
        ) : null}
      </button>

      {open && hasDetail ? (
        <div className="intra-tool-card__body">
          {args !== undefined ? (
            <div className="intra-tool-card__block">
              <div className="intra-tool-card__block-head">
                <span>Arguments</span>
                <button
                  type="button"
                  className="intra-tool-card__copy"
                  onClick={() => void handleCopy('args', formatJson(args))}
                >
                  {copiedKey === 'args' ? <Check size={11} /> : <Copy size={11} />}
                </button>
              </div>
              <pre>{formatJson(args)}</pre>
            </div>
          ) : null}
          {result !== undefined ? (
            <div className="intra-tool-card__block">
              <div className="intra-tool-card__block-head">
                <span>Result</span>
                <button
                  type="button"
                  className="intra-tool-card__copy"
                  onClick={() => void handleCopy('result', formatJson(result))}
                >
                  {copiedKey === 'result' ? <Check size={11} /> : <Copy size={11} />}
                </button>
              </div>
              <pre>{formatJson(result)}</pre>
            </div>
          ) : null}
          {error ? (
            <div className="intra-tool-card__error">{error}</div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
