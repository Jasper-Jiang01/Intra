import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { useEffect, useState } from 'react';

export type ToastKind = 'default' | 'success' | 'info' | 'error';

export interface ToastOptions {
  description?: string;
  duration?: number;
}

interface ToastItem {
  id: number;
  kind: ToastKind;
  title: string;
  description?: string;
}

type Listener = (items: ToastItem[]) => void;

let seq = 0;
let currentToasts: ToastItem[] = [];
const listeners = new Set<Listener>();
const timers = new Map<number, number>();

function notify() {
  const snapshot = [...currentToasts];
  for (const listener of listeners) {
    listener(snapshot);
  }
}

function dismissToast(id: number) {
  const timer = timers.get(id);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    timers.delete(id);
  }
  currentToasts = currentToasts.filter((t) => t.id !== id);
  notify();
}

function pushToast(kind: ToastKind, title: string, opts?: ToastOptions): number {
  seq += 1;
  const id = seq;
  const entry: ToastItem = {
    id,
    kind,
    title,
    description: opts?.description,
  };
  currentToasts = [...currentToasts.slice(-4), entry];
  notify();

  const duration = opts?.duration ?? 3200;
  if (duration > 0) {
    const timer = window.setTimeout(() => dismissToast(id), duration);
    timers.set(id, timer);
  }
  return id;
}

interface ToastApi {
  (title: string, opts?: ToastOptions): number;
  success: (title: string, opts?: ToastOptions) => number;
  info: (title: string, opts?: ToastOptions) => number;
  error: (title: string, opts?: ToastOptions) => number;
  dismiss: (id: number) => void;
}

export const toast: ToastApi = Object.assign(
  (title: string, opts?: ToastOptions) => pushToast('default', title, opts),
  {
    success: (title: string, opts?: ToastOptions) => pushToast('success', title, opts),
    info: (title: string, opts?: ToastOptions) => pushToast('info', title, opts),
    error: (title: string, opts?: ToastOptions) => pushToast('error', title, opts),
    dismiss: dismissToast,
  },
);

export interface ToasterProps {
  position?: 'bottom-right' | 'top-right';
}

export function Toaster({ position = 'bottom-right' }: ToasterProps) {
  const [items, setItems] = useState<ToastItem[]>(currentToasts);

  useEffect(() => {
    listeners.add(setItems);
    return () => {
      listeners.delete(setItems);
    };
  }, []);

  if (items.length === 0) return null;

  return (
    <div
      className={['intra-toaster', `intra-toaster--${position}`].join(' ')}
      role="status"
      aria-live="polite"
    >
      {items.map((item) => (
        <div key={item.id} className={['intra-toast', `intra-toast--${item.kind}`].join(' ')}>
          <span className="intra-toast__icon" aria-hidden="true">
            {item.kind === 'success' ? (
              <CheckCircle2 size={15} />
            ) : item.kind === 'error' ? (
              <AlertCircle size={15} />
            ) : (
              <Info size={15} />
            )}
          </span>
          <div className="intra-toast__body">
            <div className="intra-toast__title">{item.title}</div>
            {item.description ? (
              <div className="intra-toast__desc">{item.description}</div>
            ) : null}
          </div>
          <button
            type="button"
            className="intra-toast__close"
            onClick={() => dismissToast(item.id)}
            aria-label="Dismiss notification"
          >
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}
