import { Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';

export interface ThinkingLoaderProps {
  phases: string[];
  size?: 'sm' | 'md';
  intervalMs?: number;
}

export function ThinkingLoader({ phases, size = 'sm', intervalMs = 1800 }: ThinkingLoaderProps) {
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (phases.length <= 1) return;
    const timer = window.setInterval(() => {
      setIndex((prev) => (prev + 1) % phases.length);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs, phases.length]);

  const activeText = phases[index % Math.max(1, phases.length)] ?? 'Thinking…';

  return (
    <div
      className={['intra-thinking', `intra-thinking--${size}`].join(' ')}
      role="status"
      aria-live="polite"
    >
      <Loader2 size={size === 'sm' ? 13 : 15} className="intra-spin" aria-hidden="true" />
      <span className="intra-thinking__label">{activeText}</span>
    </div>
  );
}
