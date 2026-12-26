import React, { useEffect, useRef, useState } from 'react';
import { ChatIcon } from './chat-icon';
import { ChevronLeft, Trash2, X } from 'lucide-react';
import { useI18n } from '@/i18n/index.tsx';

export interface ChatChoice {
  id: string;
  name: string;
  icon?: React.ReactNode;
  note?: string;
  group?: string;
  trailing?: React.ReactNode;
  deletable?: boolean;
  disabled?: boolean;
  divider?: boolean;
}

interface ChatPickerProps {
  label: string;
  triggerSelector: string;
  items: ChatChoice[];
  value?: string;
  searchLabel?: string;
  onPick: (id: string) => void;
  onDelete?: (id: string) => void;
  deleteLabel?: string;
  footerAction?: { label: string; icon?: React.ReactNode; onClick: () => void };
  onClose: () => void;
  onBack?: () => void;
  className: string;
}

// Deletion always requires a second, explicit click. Leaving the button cancels it.
export function ChatDeleteButton({ label, onDelete, className }: {
  label: string;
  onDelete: () => void;
  className: string;
}) {
  const { locale } = useI18n();
  const [armed, setArmed] = useState(false);
  const confirm = locale === 'en' ? 'Confirm delete' : '确认删除';
  return (
    <button
      type="button"
      className={className}
      data-confirm={armed || undefined}
      title={armed ? confirm : label}
      aria-label={armed ? confirm : label}
      onBlur={() => setArmed(false)}
      onKeyDown={(event) => {
        if (armed && event.key === 'Escape') {
          event.stopPropagation();
          setArmed(false);
        }
      }}
      onClick={() => {
        if (armed) onDelete();
        setArmed(!armed);
      }}
    >
      {armed ? confirm : <Trash2 size={13} />}
    </button>
  );
}

export function ChatPicker({
  label, triggerSelector, items, value, searchLabel, onPick, onDelete, deleteLabel,
  footerAction, onClose, onBack, className,
}: ChatPickerProps) {
  const { locale } = useI18n();
  const isEn = locale === 'en';
  const ref = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const history = className.includes('chat-history');
  const term = query.trim().toLowerCase();
  const visible = items.filter(item =>
    !term || item.name.toLowerCase().includes(term) || item.note?.toLowerCase().includes(term),
  );

  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Element;
      if (!ref.current?.contains(target) && !target.closest(triggerSelector)) onClose();
    };
    document.addEventListener('pointerdown', dismiss);
    const root = ref.current;
    const focus = root?.querySelector('input') ??
      root?.querySelector<HTMLButtonElement>('[aria-pressed="true"]') ??
      root?.querySelector<HTMLButtonElement>('[data-choice]:enabled') ??
      root?.querySelector('button');
    focus?.focus();
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [onClose, triggerSelector]);

  const navigate = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    const choices = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-choice]:enabled'));
    const index = choices.indexOf(event.target as HTMLButtonElement);
    const typing = event.target instanceof HTMLInputElement;
    const last = choices.length - 1;
    if (event.key === 'Escape') (onBack ?? onClose)();
    else if (event.key === 'ArrowDown') choices[index >= last ? 0 : index + 1]?.focus();
    else if (event.key === 'ArrowUp') {
      if (index === 0 && searchLabel) ref.current?.querySelector('input')?.focus();
      else choices[index <= 0 ? last : index - 1]?.focus();
    } else if (!typing && event.key === 'Home') choices[0]?.focus();
    else if (!typing && event.key === 'End') choices[last]?.focus();
    else if (typing && event.key === 'Enter') choices[0]?.click();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div ref={ref} role="dialog" aria-label={label} onKeyDown={navigate}
      onBlur={event => {
        const next = event.relatedTarget;
        if (next && !event.currentTarget.contains(next) && !next.closest(triggerSelector) &&
          !next.closest('.uistack-chat-menu')) onClose();
      }}
      className={'uistack-chat-menu ' + className}>
      <div className="chat-picker-head">
        {onBack && (
          <button type="button" aria-label={isEn ? 'Back' : '返回'} onClick={onBack}>
            <ChevronLeft size={16} />
          </button>
        )}
        <span>{label}</span>
        <button type="button" aria-label={isEn ? 'Close' : '关闭'} onClick={onClose}>
          {history ? <ChatIcon name="Dismiss" /> : <X size={14} />}
        </button>
      </div>
      {searchLabel && (
        <label className="chat-picker-search">
          <ChatIcon name="Search" />
          <input type="search" value={query} placeholder={searchLabel} aria-label={searchLabel}
            onChange={event => setQuery(event.target.value)} />
        </label>
      )}
      <div className="chat-picker-list">
        {!visible.length && <p role="status">{isEn ? 'No matches' : '没有找到匹配项'}</p>}
        {visible.map((item, index) => (
          <React.Fragment key={item.id}>
            {item.group && item.group !== visible[index - 1]?.group && <h4>{item.group}</h4>}
            {item.divider && <div className="uistack-chat-menu-sep" />}
            <div className="uistack-chat-menu-row">
              <button type="button" data-choice={item.id} disabled={item.disabled}
                aria-pressed={value !== undefined ? item.id === value : undefined}
                title={[item.name, item.note].filter(Boolean).join(' · ')}
                className="uistack-chat-menu-item" onClick={() => onPick(item.id)}>
                {item.icon && <span className="uistack-chat-menu-icon">{item.icon}</span>}
                <span className="uistack-chat-menu-copy">
                  <span className="uistack-chat-menu-name">{item.name}</span>
                  {item.note && <span className="uistack-chat-menu-note">{item.note}</span>}
                </span>
                {item.id === value && !history ? <ChatIcon name="Selected" /> : item.trailing}
              </button>
              {item.deletable && onDelete && deleteLabel && (
                <ChatDeleteButton label={deleteLabel} className="uistack-chat-menu-del"
                  onDelete={() => {
                    onDelete(item.id);
                    ref.current?.querySelector('input')?.focus();
                  }} />
              )}
            </div>
          </React.Fragment>
        ))}
      </div>
      {footerAction && (
        <button type="button" data-choice className="uistack-chat-menu-item chat-picker-foot"
          onClick={footerAction.onClick}>
          {footerAction.icon}
          {footerAction.label}
          {className.includes('chat-model') && <ChatIcon name="Right" />}
        </button>
      )}
    </div>
  );
}
