import { ArrowUp, Square } from 'lucide-react';
import { useRef, useState, type KeyboardEvent } from 'react';

export interface ChatModel {
  id: string;
  name: string;
  description?: string;
}

export interface ChatComposerProps {
  placeholder?: string;
  models?: ChatModel[];
  onModelChange?: (model: ChatModel) => void;
  onSend: (message: string) => void;
  running?: boolean;
  onStop?: () => void;
  folders?: unknown[];
  apps?: unknown[];
  tray?: boolean;
  disabled?: boolean;
}

export function ChatComposer({
  placeholder = 'Ask anything…',
  models = [],
  onModelChange,
  onSend,
  running = false,
  onStop,
  disabled = false,
}: ChatComposerProps) {
  const [text, setText] = useState('');
  const [selectedModelId, setSelectedModelId] = useState(models[0]?.id ?? '');
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const submit = () => {
    const trimmed = text.trim();
    if (!trimmed || disabled) return;
    onSend(trimmed);
    setText('');
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  const activeModel = models.find((m) => m.id === selectedModelId) ?? models[0];

  return (
    <div className="intra-composer">
      <textarea
        ref={textareaRef}
        rows={1}
        className="intra-composer__input"
        placeholder={placeholder}
        value={text}
        disabled={disabled}
        onChange={(e) => {
          setText(e.target.value);
          e.currentTarget.style.height = 'auto';
          e.currentTarget.style.height = `${Math.min(120, e.currentTarget.scrollHeight)}px`;
        }}
        onKeyDown={handleKeyDown}
      />
      <div className="intra-composer__bar">
        {models.length > 0 ? (
          <select
            className="intra-composer__model"
            aria-label="Select model"
            value={activeModel?.id ?? ''}
            onChange={(e) => {
              const nextId = e.target.value;
              setSelectedModelId(nextId);
              const found = models.find((m) => m.id === nextId);
              if (found) onModelChange?.(found);
            }}
          >
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        ) : (
          <span />
        )}
        {running && onStop ? (
          <button
            type="button"
            className="intra-composer__send"
            onClick={onStop}
            aria-label="Stop run"
          >
            <Square size={11} />
          </button>
        ) : (
          <button
            type="button"
            className="intra-composer__send"
            disabled={disabled || !text.trim()}
            onClick={submit}
            aria-label="Send message"
          >
            <ArrowUp size={14} />
          </button>
        )}
      </div>
    </div>
  );
}
