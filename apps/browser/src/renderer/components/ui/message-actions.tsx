import { Check, ChevronLeft, ChevronRight, Copy, RefreshCw } from 'lucide-react';
import { useState } from 'react';

export interface MessageActionsProps {
  text: string;
  actions?: Array<'copy' | 'regenerate'>;
  versions?: number;
  version?: number;
  onVersionChange?: (idx: number) => void;
  regenerating?: boolean;
  onRegenerate?: () => void;
}

export function MessageActions({
  text,
  actions = ['copy'],
  versions = 1,
  version = 0,
  onVersionChange,
  regenerating = false,
  onRegenerate,
}: MessageActionsProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <div className="intra-msg-actions">
      {actions.includes('copy') ? (
        <button
          type="button"
          className="intra-msg-actions__btn"
          onClick={() => void handleCopy()}
          title={copied ? 'Copied' : 'Copy'}
          aria-label={copied ? 'Copied' : 'Copy'}
        >
          {copied ? <Check size={13} /> : <Copy size={13} />}
        </button>
      ) : null}

      {actions.includes('regenerate') && onRegenerate ? (
        <button
          type="button"
          className="intra-msg-actions__btn"
          onClick={onRegenerate}
          disabled={regenerating}
          title="Regenerate"
          aria-label="Regenerate"
        >
          <RefreshCw size={13} className={regenerating ? 'intra-spin' : undefined} />
        </button>
      ) : null}

      {versions > 1 && onVersionChange ? (
        <div className="intra-msg-actions__pager">
          <button
            type="button"
            className="intra-msg-actions__btn"
            disabled={version <= 0}
            onClick={() => onVersionChange(Math.max(0, version - 1))}
            aria-label="Previous version"
          >
            <ChevronLeft size={13} />
          </button>
          <span className="intra-msg-actions__count">
            {version + 1} / {versions}
          </span>
          <button
            type="button"
            className="intra-msg-actions__btn"
            disabled={version >= versions - 1}
            onClick={() => onVersionChange(Math.min(versions - 1, version + 1))}
            aria-label="Next version"
          >
            <ChevronRight size={13} />
          </button>
        </div>
      ) : null}
    </div>
  );
}
