import React, {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
  Clock,
  GitBranch,
  Hand,
  MoreHorizontal,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { formatDuration, useI18n } from '@/i18n/index.tsx';
import { type TaskTrailSubstep } from '@/lib/agent-trail-model';

export type TaskStatus = 'todo' | 'in-progress' | 'in-review' | 'done' | 'stopped';
export type TaskSecurityState = 'safe' | 'paused' | 'blocked';

export interface TaskSubtask {
  id: string;
  label: string;
  done?: boolean;
  working?: boolean;
  interrupted?: boolean;
  paused?: boolean;
  blocked?: boolean;
  declined?: boolean;
  gate?: boolean;
  durationMs?: number;
  statusText?: string;
  startedAtMs?: number;
  detail?: string;
  substeps?: TaskTrailSubstep[];
  needsApprovalReview?: boolean;
  attempt?: number;
  agent?: string;
  retry?: string;
}

export interface TaskAgentItem {
  id: string;
  name: string;
  logo?: ReactNode;
  color?: string;
}

export interface TaskMenuItem {
  id: string;
  label: string;
  danger?: boolean;
  onSelect: () => void;
}

export interface AgentTaskCardProps {
  title: string;
  icon?: ReactNode;
  color?: string;
  defaultOpen?: boolean;
  fitContainer?: boolean;
  status: TaskStatus;
  securityState: TaskSecurityState;
  runtime?: number;
  headId?: string;
  subtasks: TaskSubtask[];
  agents: TaskAgentItem[];
  menu?: TaskMenuItem[];
  onRewind?: (subtask: TaskSubtask) => void;
  onOpenApproval?: () => void;
  onLocateEvidence?: (evidenceId: string) => void;
  onOpenChatTab?: () => void;
}

const STACK = 3;
const ROW = 30;
const MAIN = 6;
const LANE = 12;
const DEFAULT_RAIL_COLOR = '#83c7fe';

type DotState = 'done' | 'live' | 'paused' | 'blocked' | 'declined' | 'gate' | 'todo';
type RailRow = { state: DotState; lane: number; color: string };

function okColor(c?: string): boolean {
  return Boolean(c) && (typeof CSS === 'undefined' || CSS.supports('color', c!));
}

function getDotState(s: TaskSubtask): DotState {
  if (s.declined) return 'declined';
  if (s.blocked) return 'blocked';
  if (s.paused) return 'paused';
  if (s.done) return 'done';
  if (s.working) return 'live';
  if (s.gate) return 'gate';
  return 'todo';
}

function Rail({ rows }: { rows: RailRow[] }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  if (rows.length === 0) return null;

  const ys = rows.map((_, i) => i * ROW + ROW / 2);
  const x = (l: number) => MAIN + l * LANE;
  const lanes = Math.max(...rows.map((r) => r.lane)) + 1;
  const uniqueColors = new Set(rows.map((r) => r.color));
  const useMultiColor = uniqueColors.size > 1;
  const STUB = ROW * 0.85;

  const laneSegments: {
    key: string;
    d: string;
    gradId?: string;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    c1: string;
    c2: string;
  }[] = [];

  for (let l = 0; l < lanes; l += 1) {
    const own = rows.flatMap((r, i) => (r.lane === l ? [i] : []));
    if (own.length === 0) continue;

    // Fork curve from parent lane into this lane
    if (l > 0) {
      const first = own[0]!;
      const fork = first - 1;
      if (fork >= 0) {
        const m = (ys[fork]! + ys[first]!) / 2;
        const c1 = useMultiColor ? rows[fork]!.color : DEFAULT_RAIL_COLOR;
        const c2 = useMultiColor ? rows[first]!.color : DEFAULT_RAIL_COLOR;
        laneSegments.push({
          key: `fork-${l}-${first}`,
          d: `M${x(l - 1)} ${ys[fork]}C${x(l - 1)} ${m} ${x(l)} ${m} ${x(l)} ${ys[first]}`,
          gradId: useMultiColor && c1 !== c2 ? `${uid}-fg-${l}` : undefined,
          x1: x(l - 1),
          y1: ys[fork]!,
          x2: x(l),
          y2: ys[first]!,
          c1,
          c2,
        });
      }
    }

    // Vertical segments between consecutive rows on this lane
    for (let k = 0; k < own.length - 1; k += 1) {
      const i0 = own[k]!;
      const i1 = own[k + 1]!;
      const c1 = useMultiColor ? rows[i0]!.color : DEFAULT_RAIL_COLOR;
      const c2 = useMultiColor ? rows[i1]!.color : DEFAULT_RAIL_COLOR;
      laneSegments.push({
        key: `seg-${l}-${i0}-${i1}`,
        d: `M${x(l)} ${ys[i0]}V${ys[i1]}`,
        gradId: useMultiColor && c1 !== c2 ? `${uid}-sg-${l}-${i0}` : undefined,
        x1: x(l),
        y1: ys[i0]!,
        x2: x(l),
        y2: ys[i1]!,
        c1,
        c2,
      });
    }
  }

  const stubs = Array.from({ length: Math.max(0, lanes - 1) }, (_, l) => {
    const own = rows.flatMap((r, i) => (r.lane === l ? [i] : []));
    if (own.length === 0) return null;
    const lastIdx = own[own.length - 1]!;
    return {
      l,
      y: ys[lastIdx]!,
      color: useMultiColor ? rows[lastIdx]!.color : DEFAULT_RAIL_COLOR,
    };
  }).filter((s): s is { l: number; y: number; color: string } => s !== null);

  return (
    <svg
      className="intra-task-card__rail"
      width={x(Math.max(lanes, 2) - 1) + 10}
      height={rows.length * ROW}
      aria-hidden="true"
    >
      <defs>
        {laneSegments
          .filter((s) => s.gradId)
          .map((s) => (
            <linearGradient
              key={s.gradId}
              id={s.gradId}
              gradientUnits="userSpaceOnUse"
              x1={s.x1}
              y1={s.y1}
              x2={s.x2}
              y2={s.y2}
            >
              <stop offset="0" stopColor={s.c1} />
              <stop offset="1" stopColor={s.c2} />
            </linearGradient>
          ))}
        {stubs.map((s) => (
          <linearGradient
            key={`${uid}-fade-${s.l}`}
            id={`${uid}-fade-${s.l}`}
            gradientUnits="userSpaceOnUse"
            x1="0"
            y1={s.y}
            x2="0"
            y2={s.y + STUB}
          >
            <stop offset="0" stopColor={s.color} />
            <stop offset="1" stopColor={s.color} stopOpacity="0" />
          </linearGradient>
        ))}
      </defs>

      {stubs.map((s) => (
        <path
          key={`stub-${s.l}`}
          className="intra-task-card__wire"
          d={`M${x(s.l)} ${s.y}V${s.y + STUB}`}
          style={{ stroke: `url(#${uid}-fade-${s.l})` }}
        />
      ))}

      {laneSegments.map((s) => (
        <path
          key={s.key}
          className="intra-task-card__wire"
          d={s.d}
          style={{ stroke: s.gradId ? `url(#${s.gradId})` : s.c1 }}
        />
      ))}

      {rows.map((r, i) => {
        const dotFill = useMultiColor ? r.color : DEFAULT_RAIL_COLOR;
        return (
          <g
            key={`dot-${i}-${r.lane}`}
            transform={`translate(${x(r.lane)}, ${ys[i]})`}
            className="intra-task-card__dotnode"
            data-state={r.state}
          >
            {r.state === 'live' ? (
              <>
                <circle className="intra-task-card__dot-ring" r={6} />
                <circle className="intra-task-card__dot-spin" r={6} pathLength={1} />
                <circle className="intra-task-card__dot-core" r={2.5} />
              </>
            ) : r.state === 'paused' ? (
              <circle r={4.5} fill="#f59e0b" stroke="#ffffff" strokeWidth={2} />
            ) : r.state === 'blocked' ? (
              <circle r={4.5} fill="#ef4444" stroke="#ffffff" strokeWidth={2} />
            ) : r.state === 'declined' ? (
              <circle r={4} fill="#94a3b8" stroke="#ffffff" strokeWidth={2} />
            ) : r.state === 'gate' ? (
              <circle r={3.5} fill="#ffffff" stroke="#f59e0b" strokeWidth={1.5} />
            ) : r.state === 'todo' ? (
              <circle r={3.5} fill="#ffffff" stroke={dotFill} strokeWidth={1.5} />
            ) : (
              <circle r={4} fill={dotFill} stroke="#ffffff" strokeWidth={2} />
            )}
          </g>
        );
      })}
    </svg>
  );
}

/**
 * Native Apache-2.0 Intra Orbital-Rail AgentTaskCard:
 * - Folded: crisp 2-line summary with tinted brand icon, gradient bar + %, safety status, runtime, stacked logos
 * - Open: SVG orbital vertical/forking rail aligned to 30px step rows, right-aligned 14px colored brand logos,
 *         hover「回退重跑」pill, fixed footer facts (安全状态 / 运行耗时) & colored agent chips
 */
export function AgentTaskCard({
  title,
  icon,
  color = '#0070D6',
  defaultOpen = true,
  fitContainer = false,
  status,
  securityState,
  runtime,
  headId,
  subtasks,
  agents,
  menu = [],
  onRewind,
  onOpenApproval,
  onLocateEvidence: _onLocateEvidence,
  onOpenChatTab,
}: AgentTaskCardProps) {
  const { locale, t } = useI18n();
  const isEn = locale === 'en';
  const [open, setOpen] = useState(defaultOpen);
  const [menuOpen, setMenuOpen] = useState(false);
  const [announcement, setAnnouncement] = useState('');

  const menuWrapRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);
  const tail = subtasks.at(-1);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && followLatest.current) el.scrollTop = el.scrollHeight;
  }, [open, tail?.id, tail?.working, tail?.paused]);
  const prevStatesRef = useRef<Map<string, DotState>>(new Map());

  // Announce meaningful transitions politely for screen readers
  useEffect(() => {
    const prevMap = prevStatesRef.current;
    const nextMap = new Map<string, DotState>();
    let nextAnnouncement = '';
    for (const sub of subtasks) {
      const cur = getDotState(sub);
      nextMap.set(sub.id, cur);
      const prev = prevMap.get(sub.id);
      if (prev && prev !== cur) {
        if (cur === 'done') nextAnnouncement = t('trail.announceDone', { title: sub.label });
        else if (cur === 'paused') nextAnnouncement = t('trail.announceWaiting', { title: sub.label });
        else if (cur === 'blocked') nextAnnouncement = t('trail.announceBlocked', { title: sub.label });
        else if (cur === 'declined') nextAnnouncement = t('trail.announceDeclined', { title: sub.label });
      }
    }
    prevStatesRef.current = nextMap;
    if (nextAnnouncement) {
      setAnnouncement(nextAnnouncement);
    }
  }, [subtasks, t]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const agentMap = new Map(agents.map((a) => [a.id, a]));
  const doneCount = subtasks.filter((s) => s.done).length;
  // An observation interrupted by takeover stays in the timeline, not in the retry's denominator.
  const totalCount = subtasks.filter((s) => !s.interrupted).length;
  const hasWorking = subtasks.some((s) => s.working && !s.done);
  const pct =
    totalCount > 0
      ? Math.round(((doneCount + (hasWorking ? 0.35 : 0)) / totalCount) * 100)
      : status === 'done'
        ? 100
        : 0;
  const clampedPct = Math.min(100, Math.max(0, pct));

  const secLabel =
    securityState === 'paused'
      ? isEn
        ? 'Needs human'
        : '等你接管'
      : securityState === 'blocked'
        ? isEn
          ? 'Blocked'
          : '已拦截高危'
        : isEn
          ? 'Isolated'
          : '安全隔离中';

  const secIcon =
    securityState === 'paused' ? (
      <Hand size={13} />
    ) : securityState === 'blocked' ? (
      <ShieldAlert size={13} />
    ) : (
      <ShieldCheck size={13} />
    );

  // Build orbital rail rows with lane increments on rewind forks
  let lane = 0;
  const rows: RailRow[] = subtasks.map((s) => {
    const actor = s.agent ? agentMap.get(s.agent) : undefined;
    const rowColor = okColor(actor?.color) ? actor!.color! : DEFAULT_RAIL_COLOR;
    const row: RailRow = { state: getDotState(s), lane, color: rowColor };
    if (s.retry !== undefined) lane += 1;
    return row;
  });

  const maxLanes = Math.max(1, lane + 1);
  const primaryColor = okColor(color) ? color : '#0070D6';
  const runtimeText =
    runtime !== undefined && Number.isFinite(runtime) ? formatDuration(runtime, locale) : null;

  const menuNode =
    menu.length > 0 ? (
      <div ref={menuWrapRef} className="intra-task-card__more-at">
        <button
          type="button"
          className="intra-task-card__dots"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-label={isEn ? 'Task actions' : '任务操作'}
          onClick={() => setMenuOpen((prev) => !prev)}
        >
          <MoreHorizontal size={15} />
        </button>
        {menuOpen && (
          <div className="intra-task-card__menu" role="menu">
            {menu.map((item) => (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                className={['intra-task-card__menu-item', item.danger ? 'is-danger' : '']
                  .filter(Boolean)
                  .join(' ')}
                onClick={() => {
                  setMenuOpen(false);
                  item.onSelect();
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
        )}
      </div>
    ) : null;

  const progressBlock =
    status === 'stopped' ? (
      <span className="intra-task-card__prog">{isEn ? 'Stopped' : '已停止'}</span>
    ) : (
      <span className="intra-task-card__prog" aria-label={`${clampedPct}%`}>
        <span className="intra-task-card__bar" aria-hidden="true">
          <i
            style={{ width: `${clampedPct}%` }}
            data-live={hasWorking ? '' : undefined}
          />
        </span>
        <span className="intra-task-card__pct">{clampedPct}%</span>
      </span>
    );

  return (
    <div
      className={[
        'intra-task-card',
        open ? 'is-open' : 'is-folded',
        fitContainer && open ? 'is-fit' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={{ '--intra-tc-accent': primaryColor } as CSSProperties}
    >
      <span role="status" aria-live="polite" className="intra-task-card__sr">
        {announcement}
      </span>

      {menuNode}

      {!open ? (
        <button
          type="button"
          className="intra-task-card__face"
          aria-expanded={false}
          onClick={() => setOpen(true)}
        >
          <span
            className={['intra-task-card__line', menuNode ? 'has-menu' : '']
              .filter(Boolean)
              .join(' ')}
          >
            <span className="intra-task-card__ico" style={{ color: primaryColor }}>
              {icon}
            </span>
            <span className="intra-task-card__title" title={title}>
              {title}
            </span>
            {progressBlock}
          </span>

          <span className="intra-task-card__line">
            <span className={['intra-task-card__meta-item', `is-${securityState}`].join(' ')}>
              {secIcon}
              <span>{secLabel}</span>
            </span>
            {runtimeText && (
              <span className="intra-task-card__meta-item is-clock">
                <Clock size={13} />
                <span>{runtimeText}</span>
              </span>
            )}
            {agents.length > 0 && (
              <span className="intra-task-card__stack">
                {agents.slice(0, STACK).map((a) => (
                  <span
                    key={a.id}
                    className="intra-task-card__stack-av"
                    style={{ color: okColor(a.color) ? a.color : primaryColor }}
                    title={a.name}
                  >
                    {a.logo}
                  </span>
                ))}
                {agents.length > STACK && (
                  <span className="intra-task-card__stack-more">+{agents.length - STACK}</span>
                )}
              </span>
            )}
          </span>
        </button>
      ) : (
        <div className="intra-task-card__open">
          <div
            className={['intra-task-card__head', menuNode ? 'has-menu' : '']
              .filter(Boolean)
              .join(' ')}
          >
            <button
              type="button"
              className="intra-task-card__headbtn"
              aria-expanded={true}
              onClick={() => setOpen(false)}
            >
              <span className="intra-task-card__ico" style={{ color: primaryColor }}>
                {icon}
              </span>
              <span className="intra-task-card__title" title={title}>
                {title}
              </span>
            </button>
            {progressBlock}
          </div>

          {subtasks.length > 0 ? (
            <div
              className="intra-task-card__steps-scroll"
              ref={scrollRef}
              onScroll={({ currentTarget: el }) => {
                followLatest.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
              }}
              style={{ '--intra-tc-lanes': maxLanes } as CSSProperties}
            >
              <div className="intra-task-card__steps">
                <Rail rows={rows} />
                <ul className="intra-task-card__subs">
                  {subtasks.map((sub, i) => {
                    const actor = sub.agent ? agentMap.get(sub.agent) : undefined;
                    const actorColor = okColor(actor?.color) ? actor!.color! : primaryColor;
                    const isHead = headId === sub.id;
                    const canRewind = Boolean(
                      onRewind &&
                        !isHead &&
                        !sub.working &&
                        !sub.id.startsWith('airlock:') &&
                        !sub.id.startsWith('access:') &&
                        !sub.id.startsWith('graph:'),
                    );
                    const state = getDotState(sub);

                    return (
                      <li
                        key={sub.id}
                        className="intra-task-card__sub"
                        data-state={state}
                        data-head={isHead ? '' : undefined}
                      >
                        <span
                          className={[
                            'intra-task-card__sublabel',
                            state === 'declined' ? 'is-declined' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          dir="auto"
                          title={sub.label}
                        >
                          {sub.label}
                        </span>
                        {sub.attempt && (
                          <span className="intra-task-card__branch">
                            <GitBranch size={9.5} />#{sub.attempt}
                          </span>
                        )}
                        {state === 'paused' && sub.needsApprovalReview && onOpenApproval && (
                          <button
                            type="button"
                            className="intra-task-card__gate-pill is-review"
                            onClick={onOpenApproval}
                          >
                            {t('trail.gateReview')}
                          </button>
                        )}
                        {actor && (
                          <span
                            className="intra-task-card__step-logo"
                            style={{ color: actorColor }}
                            title={actor.name}
                            aria-hidden="true"
                          >
                            {actor.logo}
                          </span>
                        )}
                        {canRewind && (
                          <button
                            type="button"
                            className="intra-task-card__rewind"
                            aria-label={isEn ? 'Rewind & branch here' : '回退重跑'}
                            onClick={() => onRewind?.(sub)}
                          >
                            <RotateCcw size={11} />
                            <span>{isEn ? 'Rewind' : '回退重跑'}</span>
                          </button>
                        )}
                        <span className="intra-task-card__sr" aria-hidden="true">
                          {i + 1}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </div>
          ) : (
            <div className="intra-task-card__empty">
              <div style={{ lineHeight: 1.55 }}>{t('plan.emptyFlowHint')}</div>
              {onOpenChatTab && (
                <button
                  type="button"
                  onClick={onOpenChatTab}
                  style={{
                    marginTop: 10,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    height: 28,
                    padding: '0 11px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--surface-elevated, #ffffff)',
                    color: 'var(--text)',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {t('plan.goToChat')}
                </button>
              )}
            </div>
          )}

          <div className="intra-task-card__footer">
            <dl className="intra-task-card__facts">
              <div>
                <dt>{isEn ? 'Safety' : '安全状态'}</dt>
                <dd className={`is-${securityState}`}>
                  {secIcon}
                  <span>{secLabel}</span>
                </dd>
              </div>
              {runtimeText && (
                <div>
                  <dt>{isEn ? 'Runtime' : '运行耗时'}</dt>
                  <dd className="is-clock">
                    <Clock size={13} />
                    <span>{runtimeText}</span>
                  </dd>
                </div>
              )}
            </dl>

            {agents.length > 0 && (
              <ul className="intra-task-card__agents" aria-label={isEn ? 'Agents' : '参与 Agent'}>
                {agents.map((a) => (
                  <li key={a.id} className="intra-task-card__agent-chip">
                    <span
                      className="intra-task-card__agent-logo"
                      style={{ color: okColor(a.color) ? a.color : primaryColor }}
                      aria-hidden="true"
                    >
                      {a.logo}
                    </span>
                    <span>{a.name}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
