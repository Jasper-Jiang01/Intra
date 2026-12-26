import React, { useCallback, useEffect, useRef, useState } from 'react';

export interface StartWordmarkProps {
  hasInput?: boolean;
  onInteract?: () => void;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function StartWordmark({ hasInput = false, onInteract }: StartWordmarkProps) {
  const btnRef = useRef<HTMLButtonElement>(null);
  const rafRef = useRef<number | null>(null);
  const sweepTimerRef = useRef<number | null>(null);

  const [hovered, setHovered] = useState(false);
  const [sweeping, setSweeping] = useState(false);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (sweepTimerRef.current !== null) {
        window.clearTimeout(sweepTimerRef.current);
        sweepTimerRef.current = null;
      }
    };
  }, []);

  const handlePointerMove = useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
    if (prefersReducedMotion()) return;
    const { clientX } = event;
    setHovered(true);

    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
    }

    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      const el = btnRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
      el.style.setProperty('--sheen-x', `${pct.toFixed(1)}%`);
    });
  }, []);

  const handlePointerLeave = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    setHovered(false);
  }, []);

  const handleClick = useCallback(() => {
    if (sweepTimerRef.current !== null) {
      window.clearTimeout(sweepTimerRef.current);
      sweepTimerRef.current = null;
    }

    if (!prefersReducedMotion()) {
      setSweeping(true);
      sweepTimerRef.current = window.setTimeout(() => {
        sweepTimerRef.current = null;
        setSweeping(false);
      }, 560);
    }

    onInteract?.();
  }, [onInteract]);

  return (
    <h1 className="start-wordmark" data-typing={hasInput ? 'true' : 'false'}>
      <button
        ref={btnRef}
        type="button"
        className="start-wordmark-btn"
        data-hover={hovered ? 'true' : 'false'}
        data-sweep={sweeping ? 'true' : 'false'}
        aria-label="Intra"
        onClick={handleClick}
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
      >
        Intra
      </button>
    </h1>
  );
}
