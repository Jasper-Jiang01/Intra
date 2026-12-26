import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { MoreHorizontal, RotateCcw } from 'lucide-react';
import { formatDuration, useI18n } from '@/i18n/index.tsx';
import type { UnifiedTrailStep } from '@/lib/agent-trail-model';
import type { CollaborationTask, Participant } from '@/lib/collaboration-tasks';
import { resolveAgentBrand } from './agent-brand-logos';
import { ActionIcon } from './action-icon';

export interface TaskMenuItem {
  id: string;
  label: string;
  danger?: boolean;
  onSelect: () => void;
}

const ROW = 30;
const MAIN = 6;
const LANE = 12;
const DEFAULT_RAIL_COLOR = '#83c7fe';

type DotState = 'done' | 'live' | 'paused' | 'blocked' | 'declined' | 'gate' | 'todo';
type RailRow = { state: DotState; lane: number; color: string };

function getDotState(s: UnifiedTrailStep): DotState {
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

function Brand({ actor, slot }: { actor: Participant; slot: 'Stack' | 'Tag' | 'Step' }) {
  const brand = resolveAgentBrand(actor.name);
  const prefix = brand.id === 'claude' ? 'Claude' : brand.id === 'cursor' ? 'Cursor' :
    brand.id === 'openai' ? 'Codex' : null;
  return <span className="act-brand" aria-label={actor.name} title={actor.name} style={{ color: brand.color }}>
    {prefix ? <ActionIcon name={`${prefix}${slot}`} /> : brand.logo}
  </span>;
}

interface Actions {
  onOpenApproval?: () => void;
  onLocateEvidence?: (id: string) => void;
  onRewind?: (id: string) => void;
  headId?: string;
  menu?: TaskMenuItem[];
}

function AgentTaskCard({ task, open, onToggle, menu = [], onRewind, onLocateEvidence, onOpenApproval, headId }:
  Actions & { task: CollaborationTask; open: boolean; onToggle: () => void }) {
  const { t, locale } = useI18n();
  const en = locale === 'en';
  const { actors, steps, retries, status, priority, illustration } = task;
  const [popup, setPopup] = useState<'menu' | 'retry' | null>(null);
  const [inspect, setInspect] = useState<string>();
  const card = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const more = useRef<HTMLButtonElement>(null);
  const retry = retries.at(-1);
  const actorFor = (id?: string) => actors.find(a => a.id === id);
  const retryActor = actorFor(retry?.actor);
  const detail = steps.find(s => s.id === inspect);
  useEffect(() => {
    setPopup(null);
    setInspect(undefined);
  }, [open]);
  useEffect(() => {
    if (!popup) return;
    function dismiss(event: PointerEvent) {
      if (!(event.target instanceof Element) || !card.current?.contains(event.target) ||
          !event.target.closest('.act-popup, .act-more, .act-retry')) setPopup(null);
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setPopup(null);
        (popup === 'retry' ? trigger : more).current?.focus();
      }
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    card.current?.querySelector<HTMLButtonElement>('.act-popup button')?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [popup]);
  const stateLabel = {
    waiting: en ? 'Waiting' : '待开始', running: en ? 'Running' : '执行中',
    done: en ? 'Complete' : '已完成', paused: en ? 'Needs review' : '待确认',
    blocked: en ? 'Blocked' : '已拦截', stopped: en ? 'Stopped' : '已停止',
  }[status];
  const level = en ? priority : { High: '高', Medium: '中', Low: '低' }[priority];
  const retryLabel = en ? 'View retry history' : '查看重试记录';
  const collapse = open ? (en ? 'Collapse task' : '收起任务详情') : (en ? 'Expand task' : '展开任务详情');
  const toggle = () => { setPopup(null); onToggle(); };
  let lane = 0;
  const rows = steps.map(s => {
    const row = { state: getDotState(s), color: DEFAULT_RAIL_COLOR, lane };
    if (retries.some(r => r.stepId === s.id)) lane = Math.min(3, lane + 1);
    return row;
  });
  const total = steps.filter(s => !s.interrupted);
  const pct = total.length ? Math.round(100 * total.reduce((sum, s) =>
    sum + (s.done ? 1 : s.working ? .35 : 0), 0) / total.length) : 0;
  const time = task.elapsed !== undefined ? formatDuration(task.elapsed, locale) : '';
  const elapsed = status === 'running' && time ? time : stateLabel;
  return <article className="act-card" ref={card} data-open={open} data-status={status} data-popup={popup}>
    <span className="act-status" role="status">{task.title} · {stateLabel} · {pct}%</span>
    <header>
      <button className="act-title" aria-expanded={open} aria-controls={panelId} onClick={toggle}
        title={task.title} aria-description={stateLabel + ' · ' + pct + '%'}>{task.title}
        {!illustration && open && <small>{stateLabel}{time && ' · ' + time}</small>}
      </button>
      <button className="act-more" ref={more} aria-label={en ? 'Task actions' : '任务操作'}
        aria-haspopup="menu" aria-expanded={popup === 'menu'}
        onClick={() => setPopup(popup === 'menu' ? null : 'menu')}><MoreHorizontal size={16} /></button>
    </header>
    {!open && <button className="act-summary" onClick={toggle} aria-label={collapse + ' · ' + task.title}>
      <span><ActionIcon name={priority} />{level}</span>
      <span title={time}><ActionIcon name={status === 'running' ? 'Clock' : status === 'done' ? 'Success' : 'Waiting'} />{elapsed}</span>
      <span className="act-stack">{actors.slice(0, 4).map(a => <Brand key={a.id} actor={a} slot="Stack" />)}
        {actors.length > 4 && <small>+{actors.length - 4}</small>}</span>
    </button>}
    {open && <div id={panelId}>
      {steps.length > 0 ? <div className="act-steps">
        <div className="act-rail" style={{ width: illustration === 'Fork' || illustration === 'Complete' ? 24 : 12 + 12 * lane }}>
          {illustration ? <ActionIcon name={illustration} /> : <Rail rows={rows} />}
        </div>
        <ol>{steps.map((s, i) => {
          const agent = actorFor(s.agent);
          const extra = !!s.substeps?.length || !!s.detail;
          const rewind = task.local && onRewind && s.id !== headId && !s.working && !s.paused && !s.interrupted;
          const isRetry = s.id === retry?.stepId;
          return <li key={s.id} data-state={rows[i]?.state}>
            {extra ? <button className="act-step-label" aria-expanded={inspect === s.id}
              title={s.label} onClick={() => setInspect(inspect === s.id ? undefined : s.id)}>{s.label}</button>
              : <span className="act-step-label" title={s.label}>{s.label}</span>}
            {s.needsApprovalReview && onOpenApproval && <button className="act-review" onClick={onOpenApproval}>{t('trail.gateReview')}</button>}
            {rewind && <button className="act-rewind" title={t('taskCard.rewind')} aria-label={t('taskCard.rewind')}
              onClick={() => onRewind(s.id)}><RotateCcw size={12} /></button>}
            {agent && <Brand actor={agent} slot="Step" />}
            {isRetry && <button className="act-retry" aria-expanded={popup === 'retry'} ref={trigger}
              aria-label={retryLabel} onClick={() => setPopup(popup === 'retry' ? null : 'retry')}>
              <ActionIcon name="Retry" />{retries.length}</button>}
          </li>;
        })}</ol>
      </div> : <p className="act-placeholder">{stateLabel}</p>}
      {detail && <div className="act-details">
        {detail.detail && <div>{detail.detail}</div>}
        {detail.substeps?.map(s => <div key={s.id}>{s.title} {s.detail}
          {s.evidenceId && onLocateEvidence && <button onClick={() => onLocateEvidence(s.evidenceId!)}>{s.evidenceId}</button>}
        </div>)}
      </div>}
      <div className="act-tags">{actors.map(a => <span key={a.id}><Brand actor={a} slot="Tag" />{a.name}</span>)}</div>
    </div>}
    {popup === 'menu' && <div className="act-popup act-menu" role="menu">
      {retry && open && <button role="menuitem" onClick={() => setPopup('retry')}><ActionIcon name="History" />{retryLabel}</button>}
      <button role="menuitem" onClick={toggle}><ActionIcon name="ChevronDown" />{collapse}</button>
      {menu.map(item => <button role="menuitem" key={item.id} data-danger={item.danger}
        onClick={() => { setPopup(null); item.onSelect(); }}>{item.label}</button>)}
    </div>}
    {popup === 'retry' && retry && <div role="dialog" aria-label={retryLabel} className="act-popup act-log"
      style={{ top: 52 + 30 * (1 + steps.findIndex(s => s.id === retry.stepId)) }}>
      <header>{retryActor && <><Brand actor={retryActor} slot="Tag" />{retryActor.name} · </>}
        <span>{en ? `Retries: ${retries.length}` : `已重试 ${retries.length} 次`}</span>
        <button aria-label={t('common.close')} onClick={() => { setPopup(null); trigger.current?.focus(); }}><ActionIcon name="Dismiss" /></button>
      </header>
      {retries.map(r => <p key={r.stepId + r.time}><time>{r.time}</time>{r.label}</p>)}
      {task.recovery && <p className="act-recovered"><ActionIcon name="Success" />{task.recovery}</p>}
    </div>}
  </article>;
}

export function TaskBoard({ tasks, footer, children, ...actions }: Actions & {
  tasks: CollaborationTask[]; footer: ReactNode; children?: ReactNode;
}) {
  const { locale } = useI18n();
  const en = locale === 'en';
  // undefined follows the active task. null preserves an explicit "collapse all".
  const [chosen, setChosen] = useState<string | null>();
  const primary = tasks.find(t => t.status === 'paused') ?? tasks.find(t => t.status === 'running') ?? tasks[0];
  const selected = chosen === null ? null : tasks.find(t => t.id === chosen) ?? primary;
  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const tail = selected?.steps.at(-1);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el || !follow.current || !tail || selected?.illustration) return;
    const row = el.querySelector('.act-card[data-open=true] li:last-child');
    if (!row) return;
    const delta = row.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom;
    if (delta > 0) el.scrollTop += delta + 12;
  }, [tail?.id, selected?.id, selected?.illustration]);
  return <div className="act-board">
    <header className="act-heading">
      <h2>{en ? 'Collaborative tasks' : '协作任务'}</h2><span>{tasks.length}</span>
      <button onClick={() => setChosen(selected ? null : primary?.id)}>{selected
        ? en ? 'Collapse details' : '收起详情' : en ? 'Show details' : '展开详情'}</button>
    </header>
    <div className="act-list" ref={list} onScroll={({ currentTarget: el }) => {
      follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
    }}>
      {children}
      {tasks.map(task => <AgentTaskCard key={task.id} task={task} open={selected?.id === task.id}
        onToggle={() => setChosen(selected?.id === task.id ? null : task.id)} {...actions}
        menu={actions.menu?.filter(item => !['resume', 'takeover', 'stop'].includes(item.id) ||
          (task.local && ['running', 'paused'].includes(task.status)))} />)}
    </div>
    <footer className="act-footer">{footer}</footer>
  </div>;
}
