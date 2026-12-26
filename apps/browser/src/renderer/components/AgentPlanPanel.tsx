import React, { useEffect, useMemo, useState } from 'react';
import { TaskResultCard } from './TaskResultCard';
import { ListFilter, Play } from 'lucide-react';
import type {
  ActionStateGraphSnapshot,
  ActivityEvent,
  AgentActivityStep,
  TaskResult,
  AgentSessionState,
  PairedClientRecord,
} from '@intra/runtime';
import { resolveAgentBrand } from '@/components/ui/agent-brand-logos';
import {
  AgentTaskCard,
  type TaskMenuItem,
  type TaskSecurityState,
  type TaskStatus,
} from '@/components/ui/agent-task-card';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/index.tsx';
import { buildUnifiedTrailSteps, filterTrail } from '@/lib/agent-trail-model';

export interface AgentPlanPanelProps {
  session: AgentSessionState;
  actionGraph?: ActionStateGraphSnapshot | null;
  taskResults?: TaskResult[];
  activityFeed?: AgentActivityStep[];
  activityEvents?: ActivityEvent[];
  activityGap?: boolean;
  pairedClients?: PairedClientRecord[];
  onTakeOver: () => void;
  onResume: () => void;
  onStop: () => void;
  onRewind: (stepId: string) => void;
  onClear: () => void;
  onOpenApproval?: () => void;
  onLocateEvidence?: (evidenceId: string) => void;
  onOpenChatTab?: () => void;
  onManageAccess?: () => void;
  onRunMultiAgentDemo?: () => void;
}

/**
 * Module 1 of the Right Pane: Unified Intra Agent Trail
 *   - Combines browser steps, zero-body ActionStateGraph transitions/alerts, and airlock activity
 *     into one quiet hierarchical orbital rail
 *   - Dashed orange gate rings for upcoming/pending approvals, neutral strikethrough for user declines
 *   - Per-step durations, live shimmering micro-status, flowing light pulse, +N earlier / +N more folding
 *   - Inline evidence locate pills (E1) & click-to-review opening the full 5-question Approval Modal
 */
export const AgentPlanPanel: React.FC<AgentPlanPanelProps> = ({
  session,
  actionGraph = null,
  taskResults = [],
  activityFeed = [],
  activityEvents = [],
  pairedClients = [],
  onTakeOver,
  onResume,
  onStop,
  onRewind,
  onClear,
  onOpenApproval,
  onLocateEvidence,
  onOpenChatTab,
  onManageAccess,
  onRunMultiAgentDemo,
}) => {
  const { t } = useI18n();
  const isRunning = session.status === 'running';
  const isPaused = session.takeoverActive || session.status === 'paused_human';
  const resumeLabel = t(session.demoResultPending ? 'plan.confirmDemo' : 'plan.handBack');

  const [, setTick] = useState(0);
  useEffect(() => {
    if (!isRunning) return;
    const timer = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [isRunning]);

  const [filter, setFilter] = useState('');
  const trail = useMemo(() => {
    // A historical protected step stays blocked after handback. It must not keep
    // the whole card waiting or imply that the protected operation succeeded.
    const paused = new Set(pairedClients
      .filter((client) => client.task?.status === 'paused_human')
      .map((client) => client.task?.taskId));
    const steps = session.steps.map((step) =>
      step.browserTaskId && step.status === 'paused_human' && !paused.has(step.browserTaskId)
        ? { ...step, status: 'blocked' as const } : step);
    return buildUnifiedTrailSteps({ session: { ...session, steps }, actionGraph, activityFeed, activityEvents, t });
  }, [session, pairedClients, actionGraph, activityFeed, activityEvents, t]);

  const { steps: subtasks, actors, selected } = useMemo(() => filterTrail(trail, filter), [trail, filter]);
  useEffect(() => {
    if (filter && !selected) setFilter('');
  }, [filter, selected]);
  const latest = session.steps.at(-1);
  const externalTask = selected ? selected.id.startsWith('client:') : Boolean(latest?.browserTaskId);
  const read = activityFeed.find((event) => event.requestId);
  const currentRead = read && (!latest || read.timestamp > latest.timestamp) ? read : undefined;
  const actor = selected?.name ?? currentRead?.clientLabel ?? latest?.actor ?? session.actor;
  const primaryBrand = resolveAgentBrand(actor);
  const agents = actors.map(({ id, name }) => {
    const b = resolveAgentBrand(name);
    return { id, name, logo: b.logo, color: b.color };
  });

  const hasBlocked = subtasks.some((s) => s.blocked);
  const hasWaiting = (!selected && isPaused) || subtasks.some((s) => s.paused);
  const hasWork = selected ? subtasks.some((s) => s.working) : isRunning;

  const latestElapsedMs = session.steps.reduce((max, s) => Math.max(max, s.elapsedMs ?? 0), 0);
  const startedMs = session.startedAt ? Date.parse(session.startedAt) : NaN;
  const runtimeSeconds =
    session.steps.length === 0
      ? undefined
      : isRunning && Number.isFinite(startedMs)
        ? Math.max(0, Math.floor((Date.now() - startedMs) / 1000))
        : Math.max(0, Math.round(latestElapsedMs / 1000));

  const status: TaskStatus = hasWork
    ? 'in-progress'
    : hasWaiting
      ? 'in-review'
      : selected ? (hasBlocked ? 'stopped' : 'done')
      : session.status === 'completed'
        ? 'done'
        : session.status === 'stopped'
          ? 'stopped'
          : 'todo';

  const securityState: TaskSecurityState = hasWaiting ? 'paused' : hasBlocked ? 'blocked' : 'safe';

  const title = agents.length > 1
    ? t('plan.multiCollabTask', { count: agents.length })
    : selected || currentRead || latest?.principalId
      ? t('plan.collabTask', { actor })
      : latest?.taskGoal || session.goal.trim() ||
        (subtasks.length ? t('plan.collabTask', { actor }) : t('plan.waitingTask'));

  const menu: TaskMenuItem[] = [
    ...(onOpenChatTab
      ? [{ id: 'back-to-chat', label: t('plan.backToChat'), onSelect: onOpenChatTab }]
      : []),
    ...(onRunMultiAgentDemo && !isRunning
      ? [{ id: 'multi-demo', label: t('plan.runMultiAgentDemo'), onSelect: onRunMultiAgentDemo }]
      : []),
    ...(!externalTask ? [isPaused
      ? { id: 'resume', label: resumeLabel, onSelect: onResume }
      : { id: 'takeover', label: t('perm.humanTakeover'), onSelect: onTakeOver }] : []),
    ...(!externalTask && (isRunning || isPaused)
      ? [{ id: 'stop', label: t('plan.stopCurrent'), onSelect: onStop }]
      : []),
    ...(onManageAccess
      ? [{ id: 'manage-access', label: t('activity.access'), onSelect: onManageAccess }]
      : []),
    ...(session.steps.length > 0 || session.messages.length > 0
      ? [{ id: 'clear', label: t('plan.clearRecords'), danger: true, onSelect: onClear }]
      : []),
  ];

  return (
    <section className="plan-panel" aria-label={t('plan.aria')}>
      {(trail.actors.length > 1 || (pairedClients.length > 0 && onManageAccess)) && (
        <div className="trail-filter-bar">
          {trail.actors.length > 1 ? (
            <label className="activity-filter">
              <ListFilter size={14} />
              <select
                aria-label={t('activity.filter')}
                value={selected?.id ?? ''}
                onChange={(event) => setFilter(event.target.value)}
              >
                <option value="">{t('activity.all')}</option>
                {trail.actors.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
              </select>
            </label>
          ) : <span className="muted">{t('activity.title')}</span>}
          {onManageAccess && (
            <Button size="sm" variant="ghost" onClick={onManageAccess}>{t('activity.access')}</Button>
          )}
        </div>
      )}
      <TaskResultCard results={taskResults} actorId={selected?.id} onLocateEvidence={onLocateEvidence} />
      <AgentTaskCard
        key={selected?.id ?? 'all'}
        title={title}
        icon={primaryBrand.logo}
        color={primaryBrand.color}
        defaultOpen
        fitContainer
        status={status}
        securityState={securityState}
        runtime={selected ? undefined : runtimeSeconds}
        headId={session.headStepId}
        subtasks={subtasks}
        agents={agents}
        menu={menu}
        onRewind={(sub) => onRewind(sub.id)}
        onOpenApproval={onOpenApproval}
        onLocateEvidence={onLocateEvidence}
        onOpenChatTab={onOpenChatTab}
      />

      {isPaused && session.pauseReason && (
        <div
          className="plan-pause-banner"
          style={{ display: 'flex', flexDirection: 'column', gap: 8, flexShrink: 0 }}
        >
          <span>{session.pauseReason}</span>
          <div>
            <Button size="sm" variant="primary" icon={<Play size={11.5} />} onClick={onResume}>
              {resumeLabel}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
};
