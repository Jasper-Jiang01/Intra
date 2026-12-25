"use client";

import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";

/*
 * Agent Checkpoints – an agent's run as a line of checkpoints, like git for agents, in a single self-contained file.
 * Localized and color-adapted for Intra so branch lanes, head dot, and human-pause state stay vibrant regardless of
 * the host monochrome --aui-info token.
 */

export type CheckpointStatus = "running" | "done" | "failed" | "stopped" | "paused";

export type Checkpoint = {
  id: string;
  /** What the agent had done by this point, in a few words */
  title: string;
  /** A small mark before the title – e.g. the icon of the action it performed */
  icon?: ReactNode;
  /** The checkpoint this one follows – leave out for the first. A checkpoint whose parent already has a later one starts a new branch */
  parent?: string;
  /** "running" while the agent still works toward it – defaults to "done" */
  status?: CheckpointStatus;
  /** When it was taken, in ms from the start of the run */
  at?: number;
  /** How many files changed since the checkpoint before */
  files?: number;
  /** What getting here cost */
  cost?: number;
};

export type AgentCheckpointsProps = {
  checkpoints: Checkpoint[];
  /** The checkpoint the agent stands on – defaults to the last one */
  head?: string;
  /** Rewind to a checkpoint – start a new attempt from it in your data. Without it, the rows have no Rewind button */
  onRewind?: (checkpoint: Checkpoint) => void;
  /** What the run is for / who is running it */
  task?: string;
  /** Formats a time – defaults to 0:42 / 1:05 */
  formatTime?: (ms: number) => string;
  /** Formats a cost – defaults to dollars */
  formatCost?: (amount: number) => string;
  title?: string;
  className?: string;
};

/* ---------- Helpers ---------- */

/** Every row is this tall, and the lanes of the rail this far apart */
const ROW = 30;
const LANE = 14;
/** Room under the last checkpoint */
const PAD = 10;
/** Where the first lane sits, from the card's left edge */
const RAIL = 22;

const pad2 = (n: number) => String(n).padStart(2, "0");
/** Seconds as 0:42 / 1:05 – an hour and more as 1:04:05 */
const clock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s >= 3600) return `${Math.floor(s / 3600)}:${pad2(Math.floor((s % 3600) / 60))}:${pad2(s % 60)}`;
  return `${Math.floor(s / 60)}:${pad2(s % 60)}`;
};
const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
/** $1,234.50 – and <$0.01 for a cost that's there but rounds to nothing */
const dollars = (n: number) =>
  n !== 0 && Math.abs(n) < 0.005 ? `${n < 0 ? "-" : ""}<$0.01` : usd.format(n);
/** A number from the outside: NaN and Infinity count as not given */
const num = (n: number | undefined) => (typeof n === "number" && Number.isFinite(n) ? n : undefined);

type Placed = {
  cp: Checkpoint;
  row: number;
  lane: number;
  /** The row of its parent – undefined for a first checkpoint */
  from?: number;
  /** The parent's lane */
  fromLane?: number;
  /** The first checkpoint of a new attempt: its number */
  attempt?: number;
};

/**
 * Lanes for the rail, like git's graph: a checkpoint continues its parent's lane, unless the parent already has a
 * later one – then it starts a new attempt on the first lane that's free between the two rows
 */
function layout(checkpoints: Checkpoint[]): Placed[] {
  const rowOf = new Map<string, number>();
  checkpoints.forEach((c, i) => {
    if (!rowOf.has(c.id)) rowOf.set(c.id, i);
  });
  const lastOn: number[] = [];
  const taken = new Set<string>();
  const placed: Placed[] = [];
  let attempts = 1;
  const free = (from: number) => {
    let lane = 0;
    while ((lastOn[lane] ?? -1) >= from) lane++;
    return lane;
  };
  checkpoints.forEach((cp, row) => {
    const from = cp.parent !== undefined ? rowOf.get(cp.parent) : undefined;
    // A parent that comes later (or is itself) can't be drawn – that checkpoint starts fresh
    const parent = from !== undefined && from < row ? placed[from] : undefined;
    let lane: number;
    let attempt: number | undefined;
    if (parent && !taken.has(parent.cp.id) && lastOn[parent.lane] === parent.row) {
      lane = parent.lane;
    } else {
      lane = free(parent ? parent.row : row);
      if (row > 0) attempt = ++attempts;
    }
    if (parent) taken.add(parent.cp.id);
    lastOn[lane] = row;
    placed.push({ cp, row, lane, from: parent?.row, fromLane: parent?.lane, attempt });
  });
  return placed;
}

const x = (lane: number) => RAIL + lane * LANE;
const y = (row: number) => row * ROW + ROW / 2;
/** From a parent to its checkpoint: straight down its lane – or, for a new attempt, out sideways right under the parent */
const path = (p: Placed) => {
  const x0 = x(p.fromLane!);
  const y0 = y(p.from!);
  const x1 = x(p.lane);
  const y1 = y(p.row);
  if (x0 === x1) return `M${x0} ${y0}V${y1}`;
  const bend = y0 + ROW * 0.85;
  return `M${x0} ${y0}C${x0} ${y0 + ROW * 0.5} ${x1} ${bend - ROW * 0.45} ${x1} ${bend}V${y1}`;
};

/* ---------- Icons ---------- */

const CheckpointMark = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M5 2.5v11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" opacity="0.45" />
    <path d="M5 8c0 2 1.6 2.6 3.2 2.6H9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" opacity="0.45" />
    <circle cx="5" cy="5" r="2.25" fill="currentColor" />
    <circle cx="11.25" cy="10.6" r="2.25" fill="currentColor" />
  </svg>
);

const FolderIcon = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
    <path d="M1.4 3.1c0-.72.58-1.3 1.3-1.3h1.72c.38 0 .73.19.94.5l.6.9h3.34c.72 0 1.3.58 1.3 1.3V6H1.4Z" fill="currentColor" />
    <path d="M1 6.95C.86 6.3 1.36 5.7 2.02 5.7h7.96c.66 0 1.16.6 1.02 1.25l-.5 2.4a1.3 1.3 0 0 1-1.27 1.05H2.77A1.3 1.3 0 0 1 1.5 9.35Z" fill="currentColor" opacity="0.45" />
  </svg>
);

const RewindIcon = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
    <path d="M2.6 3.6A4 4 0 1 1 2 6.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    <path d="M2.2 1.6v2.4h2.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const STATUS_ZH: Record<CheckpointStatus, string> = {
  running: "执行中",
  done: "已完成",
  failed: "已拦截",
  stopped: "已停止",
  paused: "等你接管",
};

/* ---------- Component ---------- */

export function AgentCheckpoints({
  checkpoints: given,
  head: givenHead,
  onRewind,
  task,
  formatTime = clock,
  formatCost = dollars,
  title = "执行过程",
  className,
}: AgentCheckpointsProps) {
  const label = useId();
  const clip = `ui-ackc-${label.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const listRef = useRef<HTMLOListElement>(null);
  const [stop, setStop] = useState<string | null>(null);

  const checkpoints = given.map((c) => ({
    ...c,
    at: num(c.at),
    files: num(c.files),
    cost: num(c.cost),
  }));
  const placed = layout(checkpoints);
  const byId = new Map(placed.map((p) => [p.cp.id, p]));
  const head = (givenHead !== undefined && byId.get(givenHead)) || placed[placed.length - 1];

  // The way to the checkpoint the agent stands on – everything off it is an attempt it left
  const live = new Set<number>();
  for (let p: Placed | undefined = head; p; p = p.from !== undefined ? placed[p.from] : undefined) {
    live.add(p.row);
  }

  const lanes = Math.max(1, ...placed.map((p) => p.lane + 1));
  const attempts = 1 + placed.filter((p) => p.attempt).length;
  const hasCost = checkpoints.some((c) => c.cost !== undefined);
  const spent = checkpoints.reduce((n, c) => n + (c.cost ?? 0), 0);

  // One tab stop for the list: the row that had focus last, else the agent's checkpoint
  const current = stop !== null && byId.has(stop) ? stop : head?.cp.id;

  // How tall the list may get before it scrolls
  const [max, setMax] = useState(Infinity);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (list) setMax(parseFloat(getComputedStyle(list).maxHeight) || Infinity);
  }, [placed.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const full = placed.length * ROW + PAD;
  const scrolls = full > max;

  // Keep the agent's checkpoint in view once the list scrolls
  useEffect(() => {
    const list = listRef.current;
    if (!list || !head || !scrolls) return;
    const view = Math.min(full, max);
    const top = head.row * ROW;
    if (top < list.scrollTop) list.scrollTo({ top, behavior: "smooth" });
    else if (top + ROW > list.scrollTop + view - PAD) {
      list.scrollTo({ top: top + ROW - view + PAD, behavior: "smooth" });
    }
  }, [head?.cp.id, placed.length, scrolls]); // eslint-disable-line react-hooks/exhaustive-deps

  const move = (e: KeyboardEvent<HTMLOListElement>) => {
    const at = placed.findIndex((p) => p.cp.id === current);
    const to =
      e.key === "ArrowDown"
        ? at + 1
        : e.key === "ArrowUp"
          ? at - 1
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? placed.length - 1
              : -1;
    if (to < 0 || to >= placed.length || (e.key !== "Home" && e.key !== "End" && at < 0)) return;
    e.preventDefault();
    setStop(placed[to].cp.id);
    listRef.current?.querySelectorAll<HTMLElement>(".ui-ackc__row")[to]?.focus();
  };

  const rewind = (p: Placed) => {
    if (onRewind && p !== head) onRewind(p.cp);
  };

  return (
    <div
      className={["ui-ackc", className].filter(Boolean).join(" ")}
      style={{ "--ui-ackc-gutter": `${RAIL + (lanes - 1) * LANE + 16}px` } as CSSProperties}
    >
      <style href="ui-agent-checkpoints-clean" precedence="default">
        {css}
      </style>

      <header className="ui-ackc__head">
        <span className="ui-ackc__mark">
          <CheckpointMark />
        </span>
        <span className="ui-ackc__title" id={label} dir="auto" title={title}>
          {title}
        </span>
        {task && (
          <span className="ui-ackc__task" dir="auto" title={task}>
            {task}
          </span>
        )}
        <span className="ui-ackc__sum" aria-live="polite">
          {placed.length} 步
          {attempts > 1 && <> · {attempts} 次尝试</>}
          {hasCost && <> · {formatCost(spent)}</>}
        </span>
      </header>

      {placed.length === 0 ? (
        <p className="ui-ackc__empty">
          在下方发指令，或从 Claude Code / Cursor 发起操作，AI 的每一步都会实时记录在这里。
        </p>
      ) : (
        <ol
          ref={listRef}
          className="ui-ackc__list"
          style={{ "--ui-ackc-rows": placed.length } as CSSProperties}
          data-scrolls={scrolls ? "" : undefined}
          aria-labelledby={label}
          onKeyDown={move}
        >
          {/* The rail behind the rows: a lane per attempt, the lines between checkpoints and their dots */}
          <svg
            className="ui-ackc__rail"
            width={RAIL + lanes * LANE}
            height={placed.length * ROW}
            aria-hidden="true"
          >
            <defs>
              <linearGradient id={`${clip}-glint`} x1="0" x2="1" y1="0" y2="0">
                <stop offset="0" stopColor="#fff" stopOpacity="0" />
                <stop offset="0.5" stopColor="#fff" stopOpacity="0.55" />
                <stop offset="1" stopColor="#fff" stopOpacity="0" />
              </linearGradient>
            </defs>
            {placed.map(
              (p) =>
                p.from !== undefined && (
                  <path
                    key={`${p.cp.id}:line`}
                    className="ui-ackc__line"
                    d={path(p)}
                    pathLength={1}
                    data-live={live.has(p.row) ? "" : undefined}
                    data-fork={p.lane !== p.fromLane ? "" : undefined}
                  />
                ),
            )}
            {placed.map((p) => (
              <g
                key={`${p.cp.id}:dot`}
                className="ui-ackc__dot"
                data-live={live.has(p.row) ? "" : undefined}
                data-head={p === head ? "" : undefined}
                data-status={p.cp.status ?? "done"}
              >
                <circle cx={x(p.lane)} cy={y(p.row)} r={p === head ? 4.5 : 3.5} />
                {p === head && (
                  <>
                    <clipPath id={`${clip}-${p.row}`}>
                      <circle cx={x(p.lane)} cy={y(p.row)} r={4.5} />
                    </clipPath>
                    <g clipPath={`url(#${clip}-${p.row})`}>
                      <rect
                        className="ui-ackc__glint"
                        x={x(p.lane) - 4}
                        y={y(p.row) - 8}
                        width={8}
                        height={16}
                        fill={`url(#${clip}-glint)`}
                      />
                    </g>
                  </>
                )}
              </g>
            ))}
          </svg>

          {placed.map((p) => {
            const status = p.cp.status ?? "done";
            const isHead = p === head;
            const canRewind = !!onRewind && !isHead;
            return (
              <li
                key={p.cp.id}
                className="ui-ackc__row"
                tabIndex={current === p.cp.id ? 0 : -1}
                data-live={live.has(p.row) ? "" : undefined}
                data-head={isHead ? "" : undefined}
                data-status={status}
                aria-current={isHead ? "step" : undefined}
                aria-label={`${p.cp.title}${p.attempt ? `，第 ${p.attempt} 次尝试` : ""}${status !== "done" ? `，${STATUS_ZH[status]}` : ""}${isHead ? "，当前步骤" : live.has(p.row) ? "" : "，旧分支"}${canRewind ? "，按 Enter 回退重跑" : ""}`}
                onFocus={() => setStop(p.cp.id)}
                onKeyDown={(e) => {
                  if ((e.key === "Enter" || e.key === " ") && e.target === e.currentTarget) {
                    e.preventDefault();
                    rewind(p);
                  }
                }}
              >
                {p.cp.icon && <span className="ui-ackc__icon">{p.cp.icon}</span>}
                <span className="ui-ackc__name" dir="auto" title={p.cp.title}>
                  {p.cp.title}
                </span>
                {p.attempt && <span className="ui-ackc__attempt">第 {p.attempt} 次尝试</span>}
                {status === "failed" && <span className="ui-ackc__badge">已拦截</span>}
                {status === "paused" && (
                  <span className="ui-ackc__badge ui-ackc__badge--paused">等你接管</span>
                )}
                <span className="ui-ackc__meta" aria-hidden="true">
                  {status === "stopped" && <span className="ui-ackc__stopped">已停止</span>}
                  {p.cp.files !== undefined && p.cp.files > 0 && (
                    <span className="ui-ackc__files">
                      <FolderIcon />
                      {p.cp.files}
                    </span>
                  )}
                  {p.cp.at !== undefined && (
                    <span className="ui-ackc__time">{formatTime(p.cp.at)}</span>
                  )}
                </span>
                {canRewind && (
                  <button
                    type="button"
                    className="ui-ackc__rewind"
                    tabIndex={-1}
                    aria-hidden="true"
                    onClick={() => rewind(p)}
                  >
                    <RewindIcon />
                    回退重跑
                  </button>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

const css = /* css */ `
/* Colors, sizes and motion as variables – override them on .ui-ackc */
.ui-ackc {
  --ui-ackc-card: #ffffff;
  --ui-ackc-strong: var(--aui-ink, #000000);
  --ui-ackc-ink: var(--aui-ink, rgba(0, 0, 0, 0.88));
  --ui-ackc-text: var(--aui-muted, rgba(0, 0, 0, 0.61));
  --ui-ackc-muted: var(--aui-muted, rgba(0, 0, 0, 0.45));
  --ui-ackc-faint: var(--aui-placeholder, rgba(0, 0, 0, 0.27));
  --ui-ackc-line: var(--aui-border, rgba(0, 0, 0, 0.06));
  --ui-ackc-hover: var(--aui-subtle, rgba(0, 0, 0, 0.025));
  --ui-ackc-chip: var(--aui-subtle, rgba(0, 0, 0, 0.05));
  /* Hardcoded vibrant rail tokens so host monochrome --aui-info does not turn the rail black */
  --ui-ackc-link: #83c7fe;
  --ui-ackc-rail: rgba(0, 0, 0, 0.12);
  --ui-ackc-dot: #83c7fe;
  --ui-ackc-head: #0070d6;
  --ui-ackc-paused-dot: #d97706;
  --ui-ackc-paused-bg: rgba(245, 158, 11, 0.14);
  --ui-ackc-paused-ink: #b45309;
  --ui-ackc-failed-bg: color-mix(in srgb, #f04438 10%, transparent);
  --ui-ackc-failed-ink: #c4320a;
  --ui-ackc-focus: rgba(0, 96, 226, 0.7);
  /* How far an attempt left behind fades */
  --ui-ackc-dim: 0.5;
  /* Strokes are shadows: a 0.5px hairline plus a soft lift */
  --ui-ackc-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.08), 0 1px 1px -1px rgba(0, 0, 0, 0.1), 0 1px 2px 0 rgba(0, 0, 0, 0.05);
  --ui-ackc-row: ${ROW}px;
  --ui-ackc-max: 230px;
  --ui-ackc-ease: cubic-bezier(0.32, 0.72, 0.24, 1);
  position: relative;
  box-sizing: border-box;
  width: 100%;
  border-radius: calc(var(--aui-radius-lg, 10px) + 2px);
  background: var(--aui-surface, var(--ui-ackc-card));
  box-shadow: var(--aui-shadow-card, var(--ui-ackc-shadow));
  container: ui-ackc / inline-size;
  font-family: var(--aui-font, "Inter", "InterVariable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif);
  font-size: 12.5px;
  font-weight: 400;
  line-height: 20px;
  color: var(--ui-ackc-text);
  text-align: left;
  -webkit-font-smoothing: antialiased;
}
.ui-ackc *, .ui-ackc *::before, .ui-ackc *::after { box-sizing: border-box; }
.ui-ackc svg { display: block; flex: none; }

/* ----- Header ----- */
.ui-ackc__head { display: flex; align-items: center; gap: 7px; min-width: 0; padding: 10px 13px 6px 12px; }
.ui-ackc__mark { display: grid; flex: none; place-items: center; width: 16px; color: var(--ui-ackc-muted); }
.ui-ackc__title { flex: 0 1 auto; min-width: 0; overflow: hidden; font-weight: 600; color: var(--ui-ackc-strong); white-space: nowrap; text-overflow: ellipsis; }
.ui-ackc__task { flex: 1 1 0; min-width: 0; overflow: hidden; font-size: 11.5px; color: var(--ui-ackc-muted); white-space: nowrap; text-overflow: ellipsis; }
.ui-ackc__sum { flex: none; margin-left: auto; font-size: 11px; line-height: 16px; color: var(--ui-ackc-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }

.ui-ackc__empty { margin: 0; padding: 14px 13px 16px; font-size: 11.5px; line-height: 1.5; text-align: left; color: var(--ui-ackc-muted); }

/* ----- Rows and rail ----- */
.ui-ackc__list {
  position: relative;
  height: calc(var(--ui-ackc-rows) * var(--ui-ackc-row) + ${PAD}px);
  max-height: var(--ui-ackc-max);
  transition: height 220ms var(--ui-ackc-ease);
  margin: 0;
  padding: 0 0 ${PAD}px;
  overflow: hidden;
  overscroll-behavior: contain;
  list-style: none;
  scrollbar-width: thin;
  isolation: isolate;
}
.ui-ackc__list[data-scrolls] { overflow-y: auto; }
.ui-ackc__list:focus { outline: none; }
.ui-ackc__rail { position: absolute; top: 0; left: 0; overflow: visible; pointer-events: none; }

.ui-ackc__line {
  fill: none;
  stroke: var(--ui-ackc-rail);
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-dasharray: 1;
  stroke-dashoffset: 0;
  transition: stroke 200ms ease;
  animation: ui-ackc-draw 220ms var(--ui-ackc-ease) both;
}
.ui-ackc__line[data-live] { stroke: var(--ui-ackc-link); }
.ui-ackc__line[data-fork] { animation-duration: 380ms; }

.ui-ackc__dot circle { fill: var(--aui-surface, var(--ui-ackc-card)); stroke: var(--ui-ackc-rail); stroke-width: 1.5; transition: fill 200ms ease, stroke 200ms ease; }
.ui-ackc__dot[data-live] circle { fill: var(--ui-ackc-dot); stroke: var(--aui-surface, var(--ui-ackc-card)); }
.ui-ackc__dot[data-head] circle { fill: var(--ui-ackc-head); stroke: var(--aui-surface, var(--ui-ackc-card)); }
.ui-ackc__dot[data-live][data-status="paused"] circle { fill: var(--ui-ackc-paused-dot); stroke: var(--aui-surface, var(--ui-ackc-card)); }
.ui-ackc__dot:not([data-live])[data-status="paused"] circle { fill: color-mix(in srgb, var(--ui-ackc-paused-dot) 38%, var(--aui-surface, var(--ui-ackc-card))); stroke: var(--ui-ackc-paused-dot); stroke-opacity: 0.4; }
.ui-ackc__dot { animation: ui-ackc-pop 180ms var(--ui-ackc-ease) both; transform-box: fill-box; transform-origin: center; }
.ui-ackc__glint { transform-box: fill-box; transform-origin: center; animation: ui-ackc-glint 700ms 120ms ease-in-out both; }

.ui-ackc__row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  height: var(--ui-ackc-row);
  padding: 0 12px 0 var(--ui-ackc-gutter);
  outline: none;
  color: var(--ui-ackc-ink);
  transition: padding-left 240ms var(--ui-ackc-ease);
  animation: ui-ackc-rise 180ms var(--ui-ackc-ease) both;
}
.ui-ackc__row::before {
  content: "";
  position: absolute;
  inset: 2px 6px;
  z-index: -1;
  border-radius: calc(var(--aui-radius-sm, 5px) + 2px);
  background: var(--ui-ackc-hover);
  opacity: 0;
  transition: opacity 150ms ease;
}
.ui-ackc__row:hover::before, .ui-ackc__row:focus-visible::before { opacity: 1; }
.ui-ackc__row:focus-visible::before { outline: 2px solid var(--ui-ackc-focus); outline-offset: -2px; }

.ui-ackc__row:not([data-live]) > :not(.ui-ackc__rewind) { opacity: var(--ui-ackc-dim); transition: opacity 200ms ease; }
.ui-ackc__row:not([data-live]):is(:hover, :focus-visible) > :not(.ui-ackc__rewind) { opacity: 0.85; }

.ui-ackc__icon { display: grid; flex: none; place-items: center; width: 18px; height: 18px; margin-right: 0; border-radius: 5px; background: var(--ui-ackc-card); box-shadow: var(--ui-ackc-shadow); color: var(--ui-ackc-text); }
.ui-ackc__icon > svg { width: 11px; height: 11px; }
.ui-ackc__name { flex: 0 1 auto; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 12px; transition: opacity 200ms ease; }
.ui-ackc__row[data-status="running"] .ui-ackc__name {
  background: linear-gradient(90deg, var(--ui-ackc-ink) 0 40%, var(--ui-ackc-faint) 50%, var(--ui-ackc-ink) 60% 100%) 0 0 / 250% 100%;
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  animation: ui-ackc-shine 800ms linear infinite;
}
.ui-ackc__row[data-status="stopped"] .ui-ackc__name { color: var(--ui-ackc-muted); }

.ui-ackc__attempt, .ui-ackc__badge {
  flex: none;
  height: 17px;
  padding: 0 5px;
  border-radius: var(--aui-radius-sm, 5px);
  background: var(--ui-ackc-chip);
  font-size: 10px;
  font-weight: 500;
  line-height: 17px;
  color: var(--ui-ackc-text);
  white-space: nowrap;
}
.ui-ackc__badge { background: var(--ui-ackc-failed-bg); color: var(--ui-ackc-failed-ink); }
.ui-ackc__badge--paused { background: var(--ui-ackc-paused-bg); color: var(--ui-ackc-paused-ink); }

.ui-ackc__meta { display: flex; flex: none; align-items: center; gap: 8px; margin-left: auto; font-size: 11px; line-height: 16px; color: var(--ui-ackc-muted); font-variant-numeric: tabular-nums; white-space: nowrap; transition: opacity 150ms ease; }
.ui-ackc__time { min-width: 28px; text-align: right; }
.ui-ackc__files, .ui-ackc__stopped { color: var(--ui-ackc-faint); }
.ui-ackc__files { display: inline-flex; align-items: center; gap: 4px; width: 42px; }
.ui-ackc__files svg { color: var(--ui-ackc-muted); }

.ui-ackc__rewind {
  position: absolute;
  top: 50%;
  right: 8px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  margin: 0;
  padding: 0 8px 0 6px;
  border: 0;
  border-radius: calc(var(--aui-radius-sm, 5px) + 1px);
  background: var(--aui-surface, var(--ui-ackc-card));
  box-shadow: var(--ui-ackc-shadow);
  font: inherit;
  font-size: 11px;
  font-weight: 500;
  line-height: 16px;
  color: var(--ui-ackc-ink);
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
  transform: translateY(-50%) scale(0.96);
  transition: opacity 150ms ease, transform 150ms ease;
}
.ui-ackc__rewind svg { color: var(--ui-ackc-muted); }
.ui-ackc__row:is(:hover, :focus-visible) .ui-ackc__rewind { opacity: 1; pointer-events: auto; transform: translateY(-50%); }
.ui-ackc__row:has(.ui-ackc__rewind):is(:hover, :focus-visible) .ui-ackc__meta { opacity: 0; }
.ui-ackc__rewind:active { transform: translateY(-50%) scale(0.97); }
@media (hover: none) {
  .ui-ackc__rewind { right: 6px; height: 26px; }
}

@container ui-ackc (max-width: 260px) {
  .ui-ackc__task, .ui-ackc__files { display: none; }
}

@keyframes ui-ackc-draw { from { stroke-dashoffset: 1; } }
@keyframes ui-ackc-pop { from { opacity: 0; transform: scale(0.4); } }
@keyframes ui-ackc-rise { from { opacity: 0; transform: translateY(4px); } }
@keyframes ui-ackc-glint { from { transform: translateX(-10px) rotate(20deg); } to { transform: translateX(10px) rotate(20deg); } }
@keyframes ui-ackc-shine { from { background-position: 100% 0; } to { background-position: 0 0; } }

@media (prefers-reduced-motion: reduce) {
  .ui-ackc *, .ui-ackc *::before, .ui-ackc *::after { animation: none !important; transition: none !important; }
  .ui-ackc__row[data-status="running"] .ui-ackc__name { background: none; color: var(--ui-ackc-ink); }
  .ui-ackc__glint { display: none; }
}

/* Dark mode */
:where(.dark, [data-theme="dark"]) .ui-ackc {
  --ui-ackc-card: #1c1c1f;
  --ui-ackc-strong: var(--aui-ink, #ffffff);
  --ui-ackc-ink: var(--aui-ink, rgba(255, 255, 255, 0.9));
  --ui-ackc-text: var(--aui-muted, rgba(255, 255, 255, 0.62));
  --ui-ackc-muted: var(--aui-muted, rgba(255, 255, 255, 0.45));
  --ui-ackc-faint: var(--aui-placeholder, rgba(255, 255, 255, 0.28));
  --ui-ackc-line: var(--aui-border, rgba(255, 255, 255, 0.08));
  --ui-ackc-hover: var(--aui-subtle, rgba(255, 255, 255, 0.04));
  --ui-ackc-chip: var(--aui-subtle, rgba(255, 255, 255, 0.07));
  --ui-ackc-link: #0190fe;
  --ui-ackc-rail: rgba(255, 255, 255, 0.16);
  --ui-ackc-dot: #0190fe;
  --ui-ackc-head: #4fb0fe;
  --ui-ackc-paused-dot: #f59e0b;
  --ui-ackc-paused-bg: rgba(245, 158, 11, 0.2);
  --ui-ackc-paused-ink: #fbbf24;
  --ui-ackc-failed-bg: color-mix(in srgb, #ff6b5f 14%, transparent);
  --ui-ackc-failed-ink: #ff8a7a;
  --ui-ackc-focus: rgba(77, 141, 255, 0.8);
  --ui-ackc-shadow: 0 0 0 0.5px rgba(255, 255, 255, 0.1), 0 1px 2px 0 rgba(0, 0, 0, 0.4);
}
`;
