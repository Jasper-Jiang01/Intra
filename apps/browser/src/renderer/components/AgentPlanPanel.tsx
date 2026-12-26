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
import { ActionIcon } from './ui/action-icon';
import { TaskBoard, type TaskMenuItem } from './ui/agent-task-card';
import { groupTasks } from '@/lib/collaboration-tasks';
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
  frozen?: boolean;
}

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
  frozen,
  activityGap,
}) => {
  const { t, locale } = useI18n();
  const en = locale === 'en';
  const isRunning = session.status === 'running';
  const isPaused = session.takeoverActive || session.status === 'paused_human';
  const resumeLabel = t(session.demoResultPending ? 'plan.confirmDemo' : 'plan.handBack');

  const ticking = isRunning || pairedClients.some(c => c.task?.status === 'running') ||
    activityFeed.some(event => event.status === 'active');
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [ticking]);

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
    // Global freeze/resume events belong to the access log, not a new read task.
    const taskEvents = activityFeed.filter(e => e.principalId || e.requestId !== 'kill_switch');
    return buildUnifiedTrailSteps({ session: { ...session, steps }, actionGraph, activityFeed: taskEvents, activityEvents, t });
  }, [session, pairedClients, actionGraph, activityFeed, activityEvents, t]);

  const filtered = useMemo(() => filterTrail(trail, filter), [trail, filter]);
  const { selected } = filtered;
  useEffect(() => {
    if (filter && !selected) setFilter('');
  }, [filter, selected]);
  const tasks = groupTasks(filtered, session, pairedClients, Date.now(), en, selected?.id);
  const externalTask = !!selected?.id.startsWith('client:') || (!isPaused && !!session.steps.at(-1)?.browserTaskId);
  const waiting = trail.steps.some(s => s.paused) || isPaused;
  const blocked = tasks.some(task => task.status === 'blocked');
  const security = frozen ? (en ? 'AI paused' : 'AI 已暂停')
    : waiting ? (en ? 'Review needed' : '等待确认')
    : blocked ? (en ? 'Action blocked' : '操作已拦截')
    : en ? 'Isolated' : '安全隔离中';

  const menu: TaskMenuItem[] = [
    ...(onOpenChatTab
      ? [{ id: 'back-to-chat', label: t('plan.backToChat'), onSelect: onOpenChatTab }]
      : []),
    ...(!externalTask && (isRunning || isPaused) ? [isPaused
      ? { id: 'resume', label: resumeLabel, onSelect: onResume }
      : { id: 'takeover', label: t('perm.humanTakeover'), onSelect: onTakeOver }] : []),
    ...(!externalTask && (isRunning || isPaused)
      ? [{ id: 'stop', label: t('plan.stopCurrent'), onSelect: onStop }]
      : []),
    ...(onManageAccess
      ? [{ id: 'manage-access', label: t('activity.access'), onSelect: onManageAccess }]
      : []),
    ...(!isRunning && !isPaused && (session.steps.length > 0 || session.messages.length > 0)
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
      {activityGap && <div role="status" className="act-gap">{en ? 'Some earlier events are unavailable' : '部分历史事件已过期'}</div>}
      {tasks.length ? (
        <TaskBoard key={selected?.id ?? 'all'} tasks={tasks} menu={menu}
          onRewind={isRunning || isPaused || frozen ? undefined : onRewind}
          headId={session.headStepId} onOpenApproval={onOpenApproval} onLocateEvidence={onLocateEvidence}
          footer={<>
            <span data-warning={!!(waiting || blocked || frozen)}>
              <ActionIcon name={frozen || blocked ? 'ShieldOff' : 'ShieldCheck'} />{security}
            </span>
            <button onClick={onManageAccess} disabled={!onManageAccess}>
              {pairedClients.length ? (en ? pairedClients.length + ' paired' : pairedClients.length + ' 个 Agent 已配对')
                : (en ? filtered.actors.length + ' participants' : filtered.actors.length + ' 个 Agent 参与')}
            </button>
          </>}>
          <TaskResultCard results={taskResults} actorId={selected?.id} onLocateEvidence={onLocateEvidence} />
        </TaskBoard>
      ) : (
        <div className="act-empty">
          <TaskResultCard results={taskResults} actorId={selected?.id} onLocateEvidence={onLocateEvidence} />
          <h2><ActionIcon name={frozen ? 'ShieldOff' : 'GitBranch'} />{frozen ? t('activity.reason.frozen') : t('plan.waitingTask')}</h2>
          {frozen ? <p>{en ? 'Resume access in the toolbar to run tasks.' : '需要继续任务时，请在顶部恢复 AI 访问。'}</p> :
          <p>{en ? 'Send instructions in Chat or from a paired agent.' : '在 Chat 或已配对的 Agent 中发出指令。'}<br />
            {en ? 'Follow each step here or return to an earlier checkpoint.' : '执行时，你可以查看每一步，或回到之前的节点。'}</p>}
        </div>
      )}

      {isPaused && session.pauseReason && (
        <div
          className="plan-pause-banner"
          style={{ display: 'flex', flexDirection: 'column', gap: 8, flexShrink: 0 }}
        >
          <span>{session.pauseReason}</span>
          <div>
            <Button size="sm" variant="ghost" onClick={onStop}>{t('plan.stopCurrent')}</Button>
            <Button size="sm" variant="primary" icon={<Play size={11.5} />} onClick={onResume}>
              {resumeLabel}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
};
