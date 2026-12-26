import React, { useEffect, useId, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Globe,
  Hand,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Square,
  X,
  Pencil,
} from 'lucide-react';
import type { AgentPlanStep } from '@intra/runtime';

export interface ThreadDockOption {
  id: string;
  title: string;
  summary?: string;
  recommended?: boolean;
  onSelect: () => void;
}

export interface ThreadDockDecision {
  id: string;
  badge: string;
  icon?: React.ReactNode;
  taskLabel: string;
  question: string;
  facts?: { label: string; value: string }[];
  options: ThreadDockOption[];
  onCustomReply?: (text: string) => void;
  customPlaceholder?: string;
}

function seconds1(ms: number): string {
  const clamped = Math.max(0, ms);
  return `${(clamped / 1000).toFixed(1)}s`;
}

function stepElapsedMs(step: AgentPlanStep, now: number): number {
  if (typeof step.elapsedMs === 'number' && Number.isFinite(step.elapsedMs) && step.elapsedMs >= 0) {
    return step.elapsedMs;
  }
  if (step.status !== 'running') return 0;
  const start = Date.parse(step.timestamp);
  if (Number.isNaN(start)) return 0;
  return Math.max(0, now - start);
}

/**
 * Auto-folding tool execution group:
 * - Expands automatically while any step is running (spinner, shimmer, live 0.1s timer)
 * - Holds 650ms after the last step completes, then folds smoothly into 1 summary line
 * - Stays expanded if any step failed/blocked or the user manually toggled it
 */
export const ThreadToolGroup: React.FC<{
  steps: AgentPlanStep[];
  now: number;
  isEn: boolean;
  defaultOpen?: boolean;
  onOpenActivity?: () => void;
}> = ({ steps, now, isEn, defaultOpen, onOpenActivity }) => {
  const groupId = `intra-th-tools-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const runningCount = steps.filter((s) => s.status === 'running').length;
  const failedCount = steps.filter((s) => s.status === 'failed' || s.status === 'blocked').length;
  const pausedCount = steps.filter((s) => s.status === 'paused_human').length;
  const interruptedCount = steps.filter((s) => s.status === 'interrupted').length;
  const allDone = runningCount === 0;

  const [manual, setManual] = useState<boolean | null>(defaultOpen ?? null);
  const [hold, setHold] = useState(false);
  const wasRunningRef = useRef(!allDone);

  useEffect(() => {
    if (!allDone) {
      wasRunningRef.current = true;
      return;
    }
    if (!wasRunningRef.current) return;
    wasRunningRef.current = false;
    setHold(true);
    const timer = window.setTimeout(() => setHold(false), 650);
    return () => window.clearTimeout(timer);
  }, [allDone]);

  if (steps.length === 0) return null;

  const open = manual ?? (!allDone || hold || failedCount > 0 || pausedCount > 0);
  const n = steps.length;
  const totalMs = steps.reduce((acc, s) => acc + stepElapsedMs(s, now), 0);

  const title = !allDone
    ? isEn
      ? n === 1
        ? 'Running a step…'
        : `Running ${n} steps…`
      : n === 1
        ? '正在执行步骤…'
        : `正在执行 ${n} 步…`
    : failedCount > 0
      ? isEn
        ? `Ran ${n} ${n === 1 ? 'step' : 'steps'} · ${failedCount} need attention`
        : `已执行 ${n} 步 · ${failedCount} 项需注意`
      : pausedCount > 0
        ? isEn
          ? `Paused · ${steps.filter((s) => s.status === 'done').length} of ${n} done`
          : `已暂停 · 已完成 ${steps.filter((s) => s.status === 'done').length}/${n} 步`
        : interruptedCount > 0
          ? isEn
            ? `Stopped · ${steps.filter((s) => s.status === 'done').length} of ${n} done`
            : `已停止 · 已完成 ${steps.filter((s) => s.status === 'done').length}/${n} 步`
          : isEn
            ? `Ran ${n} ${n === 1 ? 'step' : 'steps'} · ${seconds1(totalMs)}`
            : `已执行 ${n} 步 · ${seconds1(totalMs)}`;

  const state = !allDone
    ? 'running'
    : failedCount > 0
      ? 'failed'
      : pausedCount > 0
        ? 'paused'
        : interruptedCount > 0
          ? 'stopped'
          : 'done';

  return (
    <div className="intra-th-tools" data-open={open ? 'true' : 'false'} data-state={state}>
      <div className="intra-th-tools__bar">
        <button
          type="button"
          className="intra-th-tools__head"
          aria-expanded={open}
          aria-controls={groupId}
          onClick={() => setManual(!open)}
        >
          <span className="intra-th-tools__glyph" aria-hidden="true">
            {!allDone ? (
              <Loader2 size={13} className="intra-spin" />
            ) : failedCount > 0 ? (
              <AlertTriangle size={13} />
            ) : pausedCount > 0 ? (
              <Hand size={13} />
            ) : interruptedCount > 0 ? (
              <Square size={10} fill="currentColor" />
            ) : (
              <Check size={13} strokeWidth={2.4} />
            )}
          </span>
          <span
            key={allDone ? 'done' : 'run'}
            className="intra-th-tools__title"
            data-shimmer={!allDone ? '' : undefined}
            data-text={title}
          >
            {title}
          </span>
          <span className="intra-th-tools__chev" aria-hidden="true">
            <ChevronRight size={12} />
          </span>
        </button>
        {onOpenActivity && (
          <button type="button" className="uistack-msg-action-btn" onClick={onOpenActivity}>
            {isEn ? 'View Action' : '查看 Action'} <ArrowUpRight size={13} />
          </button>
        )}
      </div>

      <div className="intra-th-tools__wrap" id={groupId} inert={!open || undefined}>
        <ul className="intra-th-tools__list">
          {steps.map((step) => {
            const elapsed =
              step.status === 'running'
                ? seconds1(stepElapsedMs(step, now))
                : step.elapsedMs !== undefined
                  ? seconds1(step.elapsedMs)
                  : '';
            const formattedDetail =
              step.detail === 'REF_LOCKED_HUMAN_ONLY'
                ? isEn
                  ? 'Locked for human click'
                  : '需你亲自确认'
                : step.status === 'interrupted' && !step.detail
                  ? isEn
                    ? 'Stopped'
                    : '已停止'
                  : step.detail;
            const showDetail =
              formattedDetail &&
              (step.status === 'blocked' || step.status === 'failed' ||
                step.status === 'paused_human' || step.status === 'interrupted');

            return (
              <li key={step.id} className="intra-th-tool" data-status={step.status}>
                <span className="intra-th-tool__mark" aria-hidden="true">
                  {step.status === 'running' ? (
                    <Loader2 size={11.5} className="intra-spin" />
                  ) : step.status === 'failed' || step.status === 'blocked' ? (
                    <AlertTriangle size={11.5} />
                  ) : step.status === 'paused_human' ? (
                    <Hand size={11.5} />
                  ) : step.status === 'interrupted' ? (
                    <Square size={8.5} fill="currentColor" />
                  ) : (
                    <Check size={11.5} strokeWidth={2.5} />
                  )}
                </span>
                <span className="intra-th-tool__label" dir="auto" title={formattedDetail ? `${step.title} — ${formattedDetail}` : step.title}>
                  {step.title}
                  {showDetail && <span className="intra-th-tool__detail"> · {formattedDetail}</span>}
                </span>
                {elapsed && <span className="intra-th-tool__time intra-th-num">{elapsed}</span>}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
};

export type ThreadTaskVisualState = 'running' | 'paused' | 'done' | 'failed' | 'stopped';

function ringColor(state: ThreadTaskVisualState): string {
  switch (state) {
    case 'running':
      return '#0190fe';
    case 'paused':
      return '#d97706';
    case 'stopped':
      return '#71717a';
    case 'failed':
      return '#dc2626';
    default:
      return '#16a34a';
  }
}

export const ThreadTaskRing: React.FC<{
  doneSteps: number;
  totalSteps: number;
  state: ThreadTaskVisualState;
}> = ({ doneSteps, totalSteps, state }) => {
  const value =
    state === 'done'
      ? 1
      : totalSteps > 0
        ? Math.min(1, Math.max(0, doneSteps / totalSteps))
        : 0;
  const r = 2;
  const c = 2 * Math.PI * r;
  return (
    <svg
      className="intra-th-ring"
      viewBox="0 0 14 14"
      width="14"
      height="14"
      aria-hidden="true"
      style={{ color: ringColor(state) }}
    >
      <circle cx="7" cy="7" r="6" fill="none" stroke="currentColor" strokeWidth="1.5" />
      {value > 0 && (
        <circle
          cx="7"
          cy="7"
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth={r * 2}
          strokeDasharray={`${c * value} ${c}`}
          transform="rotate(-90 7 7)"
        />
      )}
    </svg>
  );
};

/**
 * Compact 1-line inline task summary card jumping straight to the AI 协作 tab.
 */
export const ThreadTaskCard: React.FC<{
  title: string;
  statusText: string;
  doneSteps: number;
  totalSteps: number;
  state: ThreadTaskVisualState;
  openLabel: string;
  onOpen: () => void;
}> = ({ title, statusText, doneSteps, totalSteps, state, openLabel, onOpen }) => (
  <div
    className="intra-th-task"
    data-state={state}
    role="button"
    tabIndex={0}
    onClick={onOpen}
    onKeyDown={(e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onOpen();
      }
    }}
  >
    <ThreadTaskRing doneSteps={doneSteps} totalSteps={totalSteps} state={state} />
    <span className="intra-th-task__main">
      <span className="intra-th-task__title" dir="auto" title={title}>
        {title}
      </span>
      <span className="intra-th-task__status" dir="auto">
        {statusText}
      </span>
    </span>
    {totalSteps > 0 && (
      <span className="intra-th-task__steps intra-th-num">
        {doneSteps}/{totalSteps}
      </span>
    )}
    <button
      type="button"
      className="intra-th-btn-quiet"
      onClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
    >
      {openLabel}
    </button>
  </div>
);

/**
 * Quiet inline line inside the thread showing where the agent asked for confirmation.
 */
export const ThreadAskLine: React.FC<{
  question: string;
  state: 'waiting' | 'answered';
  askedLabel: string;
  waitingLabel: string;
  answeredLabel: string;
  onClick: () => void;
}> = ({ question, state, askedLabel, waitingLabel, answeredLabel, onClick }) => (
  <button type="button" className="intra-th-ask" data-state={state} onClick={onClick}>
    <span className="intra-th-ask__dot" aria-hidden="true" />
    <span className="intra-th-ask__text" dir="auto" title={question}>
      {askedLabel}: <span className="intra-th-ask__q">{question}</span>
    </span>
    <span className="intra-th-ask__state">
      · {state === 'answered' ? answeredLabel : waitingLabel}
    </span>
  </button>
);

/**
 * Calm inline error line with optional retry action.
 */
export const ThreadErrorLine: React.FC<{
  text: string;
  retryLabel: string;
  onRetry?: () => void;
}> = ({ text, retryLabel, onRetry }) => (
  <div className="intra-th-error" role="alert">
    <span className="intra-th-errmark" aria-hidden="true">
      <AlertTriangle size={13} />
    </span>
    <span className="intra-th-error__text" dir="auto">
      {text}
    </span>
    {onRetry && (
      <button type="button" className="intra-th-btn-quiet intra-th-error__retry" onClick={onRetry}>
        <RotateCcw size={11.5} />
        <span>{retryLabel}</span>
      </button>
    )}
  </div>
);

/**
 * Floating jump-to-latest pill showing unseen new lines and a live dot while streaming.
 */
export const ThreadJumpPill: React.FC<{
  lines: number;
  live: boolean;
  jumpLabel: string;
  newLinesLabel?: string;
  onJump: () => void;
}> = ({ lines, live, jumpLabel, newLinesLabel, onJump }) => (
  <button
    type="button"
    className="intra-th-jump"
    aria-keyshortcuts="End"
    onClick={onJump}
  >
    {live && <span className="intra-th-jump__live" aria-hidden="true" />}
    <span>{jumpLabel}</span>
    {lines > 0 && newLinesLabel && (
      <span className="intra-th-jump__count intra-th-num">· {newLinesLabel}</span>
    )}
    <ArrowDown size={12.5} />
  </button>
);

/**
 * Decision dock card anchored right above the composer.
 * Supports keyboard shortcuts: 1-5 trigger option directly, ArrowUp/ArrowDown move,
 * Enter/Space triggers focused option, Escape folds to reminder bar.
 */
export const ThreadDockSlot: React.FC<{
  decisions: ThreadDockDecision[];
  activeIndex: number;
  folded: boolean;
  flash: number;
  isEn: boolean;
  onPage: (step: number) => void;
  onLater: () => void;
  onShow: () => void;
  dockRef: React.RefObject<HTMLDivElement | null>;
}> = ({ decisions, activeIndex, folded, flash, isEn, onPage, onLater, onShow, dockRef }) => {
  const safeIndex =
    decisions.length > 0 ? Math.min(Math.max(0, activeIndex), decisions.length - 1) : 0;
  const current = decisions[safeIndex] ?? null;
  const lastRef = useRef<ThreadDockDecision | null>(current);
  if (current) lastRef.current = current;
  const shown = current ?? lastRef.current;

  const mode = !current ? 'none' : folded ? 'min' : 'full';
  const count = decisions.length;

  return (
    <div
      className="intra-th-dockwrap"
      data-mode={mode}
      inert={mode === 'none' || undefined}
    >
      <div className="intra-th-dockwrap__inner">
        {mode === 'min' ? (
          <div className="intra-th-dockmin">
            <span className="intra-th-dockmin__dot" aria-hidden="true" />
            <span className="intra-th-num">
              {isEn
                ? count === 1
                  ? '1 decision waiting'
                  : `${count} decisions waiting`
                : `${count} 项待确认`}
            </span>
            <button type="button" className="intra-th-dock-link" onClick={onShow}>
              {isEn ? 'Show' : '展开'}
            </button>
          </div>
        ) : shown ? (
          <ThreadDock
            key={shown.id}
            decision={shown}
            count={count}
            index={safeIndex}
            flash={flash}
            isEn={isEn}
            dockRef={dockRef}
            onPage={onPage}
            onLater={onLater}
          />
        ) : null}
      </div>
    </div>
  );
};

const ThreadDock: React.FC<{
  decision: ThreadDockDecision;
  count: number;
  index: number;
  flash: number;
  isEn: boolean;
  dockRef: React.RefObject<HTMLDivElement | null>;
  onPage: (step: number) => void;
  onLater: () => void;
}> = ({ decision: d, count, index, flash, isEn, dockRef, onPage, onLater }) => {
  const qid = `intra-th-dock-q-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const options = d.options.slice(0, 5);
  const [selectedIdx, setSelectedIdx] = useState(() =>
    Math.max(0, options.findIndex((o) => o.recommended)),
  );
  const [own, setOwn] = useState('');
  const ownRef = useRef<HTMLInputElement>(null);

  const [pulse, setPulse] = useState(false);
  const firstFlashRef = useRef(flash);
  useEffect(() => {
    if (flash === firstFlashRef.current) return;
    setPulse(true);
    const t = window.setTimeout(() => setPulse(false), 700);
    return () => window.clearTimeout(t);
  }, [flash]);

  const focusRow = (i: number) => {
    setSelectedIdx(i);
    dockRef.current?.querySelector<HTMLElement>(`[data-row="${i}"]`)?.focus();
  };

  const sendOwn = () => {
    const text = own.trim();
    if (!text) {
      ownRef.current?.focus();
      return;
    }
    setOwn('');
    d.onCustomReply?.(text);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onLater();
      return;
    }
    const target = e.target as HTMLElement;
    if (target.getAttribute('role') !== 'option') return;

    const num = Number(e.key);
    if (num >= 1 && num <= options.length) {
      e.preventDefault();
      options[num - 1]?.onSelect();
      return;
    }
    if (d.onCustomReply && (num === options.length + 1 || (e.key === 'ArrowDown' && selectedIdx === options.length - 1))) {
      e.preventDefault();
      ownRef.current?.focus();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      focusRow(Math.min(options.length - 1, selectedIdx + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      focusRow(Math.max(0, selectedIdx - 1));
    } else if (e.key === 'Home') {
      e.preventDefault();
      focusRow(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      e.stopPropagation();
      focusRow(options.length - 1);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      options[selectedIdx]?.onSelect();
    }
  };

  return (
    <div
      ref={dockRef}
      className="intra-th-dock"
      role="group"
      aria-labelledby={qid}
      data-pulse={pulse ? '' : undefined}
      onKeyDown={handleKeyDown}
    >
      <div className="intra-th-dock__head">
        <span className="intra-th-dock__badge">{d.icon}{d.badge}</span>
        <span className="intra-th-dock__task" title={d.taskLabel} dir="auto">
          {d.taskLabel}
        </span>
        <span className="intra-th-dock__tools">
          {count > 1 && (
            <span className="intra-th-dock__pager">
              <button
                type="button"
                className="intra-th-dock__page"
                aria-label={isEn ? 'Previous decision' : '上一项'}
                onClick={() => onPage(-1)}
              >
                <ChevronLeft size={12} />
              </button>
              <span className="intra-th-num" aria-live="polite">
                {index + 1} / {count}
              </span>
              <button
                type="button"
                className="intra-th-dock__page"
                aria-label={isEn ? 'Next decision' : '下一项'}
                onClick={() => onPage(1)}
              >
                <ChevronRight size={12} />
              </button>
            </span>
          )}
          <button
            type="button"
            className="intra-th-dock-link"
            aria-keyshortcuts="Escape"
            onClick={onLater}
          >
            {isEn ? 'Later' : '稍后处理'}
          </button>
        </span>
      </div>

      <p id={qid} className="intra-th-dock__q" dir="auto">
        {d.question}
      </p>

      {d.facts && d.facts.length > 0 && (
        <dl className="intra-th-dock__facts">
          {d.facts.slice(0, 3).map((f) => (
            <div key={f.label}>
              <dt>{f.label}</dt>
              <dd dir="auto" title={f.value}>
                {f.value}
              </dd>
            </div>
          ))}
        </dl>
      )}

      <div className="intra-th-dock__rows" role="listbox" aria-labelledby={qid}>
        {options.map((opt, i) => (
          <button
            key={opt.id}
            type="button"
            role="option"
            className="intra-th-opt"
            data-action={opt.id}
            data-row={i}
            aria-selected={i === selectedIdx}
            aria-keyshortcuts={String(i + 1)}
            tabIndex={i === selectedIdx ? 0 : -1}
            onFocus={() => setSelectedIdx(i)}
            onClick={opt.onSelect}
          >
            <span className="intra-th-opt__num intra-th-num" aria-hidden="true">
              {i + 1}
            </span>
            <span className="intra-th-opt__text">
              <span className="intra-th-opt__title" dir="auto">
                {opt.title}
              </span>
              {opt.summary && (
                <span className="intra-th-opt__summary" dir="auto">
                  {opt.summary}
                </span>
              )}
            </span>
            {opt.recommended && (
              <span className="intra-th-opt__tag">{isEn ? 'Recommended' : '推荐'}</span>
            )}
          </button>
        ))}
      </div>

      {d.onCustomReply && (
        <div
          className="intra-th-own"
          onClick={(e) => {
            if (e.target === e.currentTarget) ownRef.current?.focus();
          }}
        >
          <span className="intra-th-opt__num intra-th-num" aria-hidden="true">
            {options.length + 1}
          </span>
          <input
            ref={ownRef}
            className="intra-th-own__input"
            value={own}
            placeholder={
              d.customPlaceholder ||
              (isEn ? 'Or type a new instruction…' : '或输入新的指令替代继续…')
            }
            aria-label={isEn ? 'Custom reply' : '输入替代指令'}
            aria-keyshortcuts={String(options.length + 1)}
            dir="auto"
            onChange={(e) => setOwn(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                sendOwn();
              } else if (e.key === 'ArrowUp' && !own) {
                e.preventDefault();
                focusRow(options.length - 1);
              }
            }}
          />
          <button
            type="button"
            className="intra-th-own__send"
            aria-label={isEn ? 'Send' : '发送'}
            data-shown={own.trim() ? '' : undefined}
            onClick={sendOwn}
          >
            <ArrowUp size={13} strokeWidth={2.2} />
          </button>
        </div>
      )}
    </div>
  );
};

/* ---------- Thread Citation Row ---------- */

export interface ThreadCitationSource {
  id: string;
  title: string;
  domain: string;
  tabId?: string;
  url?: string;
  quote?: string;
}

export const ThreadCitationRow: React.FC<{
  sources: ThreadCitationSource[];
  isEn: boolean;
  onSelectSource: (source: ThreadCitationSource) => void;
}> = ({ sources, isEn, onSelectSource }) => {
  const listId = `intra-cite-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const wrapRef = useRef<HTMLDivElement>(null);
  const chipRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  if (sources.length === 0) return null;

  const badgeSources = sources.slice(0, 4);
  const visibleSources = showAll ? sources : sources.slice(0, 4);
  const countLabel = isEn
    ? `${sources.length} ${sources.length === 1 ? 'source' : 'sources'}`
    : `${sources.length} 个来源`;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!open) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      chipRef.current?.focus();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const items = Array.from(
        wrapRef.current?.querySelectorAll<HTMLButtonElement>('.intra-cite-item') ?? [],
      );
      if (items.length === 0) return;
      e.preventDefault();
      const idx = items.indexOf(document.activeElement as HTMLButtonElement);
      const next =
        e.key === 'ArrowDown'
          ? (idx + 1 + items.length) % items.length
          : (idx - 1 + items.length) % items.length;
      items[next]?.focus();
    }
  };

  return (
    <div ref={wrapRef} className="intra-cite-row" onKeyDown={handleKeyDown}>
      <button
        ref={chipRef}
        type="button"
        className="intra-cite-chip"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="intra-cite-badges" aria-hidden="true">
          {badgeSources.map((src) => {
            const clean = src.domain.replace(/^www\./i, '').trim();
            const ch = clean ? clean[0]!.toUpperCase() : '';
            return (
              <span key={src.id} className="intra-cite-badge">
                {ch || <Globe size={9} />}
              </span>
            );
          })}
        </span>
        <span className="intra-cite-label intra-th-num">{countLabel}</span>
        <ChevronDown
          size={12}
          className={`intra-cite-chev ${open ? 'is-open' : ''}`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div id={listId} className="intra-cite-card" role="region" aria-label={countLabel}>
          <ul className="intra-cite-list">
            {visibleSources.map((src, idx) => (
              <li key={src.id}>
                <button
                  type="button"
                  className="intra-cite-item"
                  onClick={() => {
                    onSelectSource(src);
                    setOpen(false);
                  }}
                >
                  <span className="intra-cite-item__idx intra-th-num">{idx + 1}</span>
                  <span className="intra-cite-item__copy">
                    <span className="intra-cite-item__title" dir="auto">
                      {src.title}
                    </span>
                    <span className="intra-cite-item__domain" dir="auto">
                      {src.domain}
                    </span>
                  </span>
                  <ArrowUpRight size={12.5} className="intra-cite-item__arrow" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
          {sources.length > 4 && !showAll && (
            <button
              type="button"
              className="intra-cite-more"
              onClick={() => setShowAll(true)}
            >
              {isEn ? `Show all (${sources.length})` : `展开全部（${sources.length}）`}
            </button>
          )}
        </div>
      )}
    </div>
  );
};

/* ---------- Inline Approval Card ---------- */

export const ThreadApprovalCard: React.FC<{
  overline: string;
  title: string;
  risk?: 'medium' | 'high';
  details?: { label: string; value: string }[];
  status: 'pending' | 'approved' | 'denied';
  approveLabel: string;
  denyLabel: string;
  resolvedLabel?: string;
  onApprove: () => void;
  onDeny: () => void;
}> = ({
  overline,
  title,
  risk = 'medium',
  details,
  status,
  approveLabel,
  denyLabel,
  resolvedLabel,
  onApprove,
  onDeny,
}) => {
  const headingId = `intra-ap-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const isPending = status === 'pending';

  return (
    <div
      className="intra-approval-card"
      data-status={status}
      data-risk={risk}
      role="region"
      aria-labelledby={headingId}
    >
      <div className="intra-approval-card__head">
        <span className="intra-approval-card__icon" aria-hidden="true">
          {risk === 'high' ? <ShieldAlert size={13.5} /> : <ShieldCheck size={13.5} />}
        </span>
        <span className="intra-approval-card__overline" dir="auto">
          {overline}
        </span>
        {isPending ? (
          <span className="intra-approval-card__risk" data-risk={risk}>
            {risk === 'high' ? 'High risk' : 'Review'}
          </span>
        ) : (
          <span className="intra-approval-card__settled" data-status={status}>
            {status === 'approved' ? <Check size={11} /> : <X size={11} />}
            <span>{resolvedLabel || (status === 'approved' ? approveLabel : denyLabel)}</span>
          </span>
        )}
      </div>

      <p id={headingId} className="intra-approval-card__title" dir="auto">
        {title}
      </p>

      {details && details.length > 0 && (
        <dl className="intra-approval-card__details">
          {details.map((row) => (
            <div key={row.label} className="intra-approval-card__detail-row">
              <dt>{row.label}</dt>
              <dd dir="auto" title={row.value}>
                {row.value}
              </dd>
            </div>
          ))}
        </dl>
      )}

      {isPending && (
        <div className="intra-approval-card__actions">
          <button
            type="button"
            className="intra-approval-card__btn is-deny"
            onClick={onDeny}
          >
            {denyLabel}
          </button>
          <button
            type="button"
            className="intra-approval-card__btn is-approve"
            onClick={onApprove}
          >
            {approveLabel}
          </button>
        </div>
      )}
    </div>
  );
};

/* ---------- Queued Follow-Ups Strip ---------- */

export interface ThreadQueuedItem {
  id: string;
  text: string;
  targetTabTitle?: string;
}

export const ThreadQueuedFollowUps: React.FC<{
  items: ThreadQueuedItem[];
  pausedReason: string | null;
  runningLabel: string;
  isRunning: boolean;
  editingId: string | null;
  isEn: boolean;
  onEditingChange: (id: string | null) => void;
  onUpdateText: (id: string, text: string) => void;
  onRemove: (id: string) => void;
  onMove: (id: string, direction: -1 | 1) => void;
  onResume: () => void;
}> = ({
  items,
  pausedReason,
  runningLabel,
  isRunning,
  editingId,
  isEn,
  onEditingChange,
  onUpdateText,
  onRemove,
  onMove,
  onResume,
}) => {
  const [draftText, setDraftText] = useState('');

  if (items.length === 0) return null;

  const isPaused = Boolean(pausedReason);
  const statusText = isPaused ? pausedReason : runningLabel;

  const startEdit = (item: ThreadQueuedItem) => {
    setDraftText(item.text);
    onEditingChange(item.id);
  };

  const commitEdit = (id: string) => {
    const trimmed = draftText.trim();
    if (trimmed) {
      onUpdateText(id, trimmed);
    }
    onEditingChange(null);
  };

  return (
    <section
      className="intra-queue-card"
      data-paused={isPaused ? 'true' : 'false'}
      aria-label={isEn ? 'Queued follow-ups' : '追问队列'}
    >
      <div className="intra-queue-head">
        <span className="intra-queue-head__left">
          <span className="intra-queue-head__icon" aria-hidden="true">
            {isPaused ? (
              <Pause size={10.5} fill="currentColor" />
            ) : (
              <span className={`intra-queue-head__dot ${isRunning ? 'is-live' : ''}`} />
            )}
          </span>
          <span className="intra-queue-head__count intra-th-num">
            {isEn ? `Queued (${items.length})` : `排队中 (${items.length})`}
          </span>
          <span className="intra-queue-head__status" dir="auto">
            {statusText}
          </span>
        </span>
        {isPaused && !isRunning && (
          <button
            type="button"
            className="intra-queue-resume"
            onClick={onResume}
          >
            <Play size={10} fill="currentColor" />
            <span>{isEn ? 'Resume' : '继续'}</span>
          </button>
        )}
      </div>

      <ul className="intra-queue-list">
        {items.map((item, idx) => {
          const isEditing = editingId === item.id;
          return (
            <li key={item.id} className="intra-queue-row">
              {isEditing ? (
                <div className="intra-queue-edit-wrap">
                  <input
                    autoFocus
                    className="intra-queue-edit-input"
                    value={draftText}
                    onChange={(e) => setDraftText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return;
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        commitEdit(item.id);
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        onEditingChange(null);
                      }
                    }}
                    onBlur={() => commitEdit(item.id)}
                  />
                </div>
              ) : (
                <div className="intra-queue-body">
                  <span className="intra-queue-text" dir="auto" title={item.text}>
                    {item.text}
                  </span>
                  {item.targetTabTitle && (
                    <span className="intra-queue-tab" title={item.targetTabTitle}>
                      <Globe size={9.5} aria-hidden="true" />
                      <span>{item.targetTabTitle}</span>
                    </span>
                  )}
                </div>
              )}

              <div className="intra-queue-actions">
                <button
                  type="button"
                  className="intra-queue-btn"
                  aria-label={isEn ? 'Move up' : '上移'}
                  title={isEn ? 'Move up' : '上移'}
                  disabled={idx === 0 || isEditing}
                  onClick={() => onMove(item.id, -1)}
                >
                  <ArrowUp size={11} />
                </button>
                <button
                  type="button"
                  className="intra-queue-btn"
                  aria-label={isEn ? 'Move down' : '下移'}
                  title={isEn ? 'Move down' : '下移'}
                  disabled={idx === items.length - 1 || isEditing}
                  onClick={() => onMove(item.id, 1)}
                >
                  <ArrowDown size={11} />
                </button>
                <button
                  type="button"
                  className="intra-queue-btn"
                  aria-label={isEn ? 'Edit queued message' : '编辑排队消息'}
                  title={isEn ? 'Edit' : '编辑'}
                  disabled={isEditing}
                  onClick={() => startEdit(item)}
                >
                  <Pencil size={10.5} />
                </button>
                <button
                  type="button"
                  className="intra-queue-btn is-remove"
                  aria-label={isEn ? 'Remove queued message' : '移除排队消息'}
                  title={isEn ? 'Remove' : '移除'}
                  onClick={() => onRemove(item.id)}
                >
                  <X size={11.5} />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
};
