import React, { useEffect, useState } from 'react';
import { Play } from 'lucide-react';
import type { AgentSessionState } from '@intra/runtime';
import { resolveAgentBrand } from '@/components/ui/agent-brand-logos';
import {
  AgentTaskCard,
  type TaskMenuItem,
  type TaskSecurityState,
  type TaskStatus,
  type TaskSubtask,
} from '@/components/ui/agent-task-card';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/index.tsx';

export interface AgentPlanPanelProps {
  session: AgentSessionState;
  onTakeOver: () => void;
  onResume: () => void;
  onStop: () => void;
  onRewind: (stepId: string) => void;
  onClear: () => void;
  onRunMultiAgentDemo?: () => void;
}

/**
 * Module 1 of the Right Pane: Intra Fusion AgentTaskCard
 *   - 2-line folded progress summary <-> FLIP expanded subtask rail
 *   - Safety status (安全隔离中 / 等你接管 / 已拦截高危) replacing Priority
 *   - Hover「回退重跑」on past steps wired to real agent:rewind branching
 *   - Instant human takeover controls right below
 */
export const AgentPlanPanel: React.FC<AgentPlanPanelProps> = ({
  session,
  onTakeOver,
  onResume,
  onStop,
  onRewind,
  onClear,
  onRunMultiAgentDemo,
}) => {
  const { t } = useI18n();
  const isRunning = session.status === 'running';
  const isPaused = session.takeoverActive || session.status === 'paused_human';
  const resumeLabel = t(session.demoResultPending ? 'plan.confirmDemo' : 'plan.handBack');
  const hasBlocked = session.steps.some((s) => s.status === 'blocked' || s.status === 'failed');

  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!isRunning) return;
    const t = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [isRunning]);

  const normalizeActorId = (name: string) => name.toLowerCase().replace(/\s+/g, '_') || 'intra_ai';
  const primaryBrand = resolveAgentBrand(session.actor);

  // Collect every unique actor that participated across steps (preserving first-seen order)
  const actorNames: string[] = [];
  for (const step of session.steps) {
    const actorName = (step.actor ?? session.actor).trim() || 'Intra AI';
    if (!actorNames.includes(actorName)) {
      actorNames.push(actorName);
    }
  }
  if (actorNames.length === 0) {
    actorNames.push(session.actor || 'Intra AI');
  }

  const agents = actorNames.map((name) => {
    const b = resolveAgentBrand(name);
    return { id: normalizeActorId(name), name, logo: b.logo, color: b.color };
  });

  // Build subtasks with per-step actor attribution and branch fork hints
  let attempt = 1;
  const subtasks: TaskSubtask[] = session.steps.map((step, i) => {
    const isBranchStart = i > 0 && Boolean(step.parentId) && step.parentId !== session.steps[i - 1]?.id;
    if (isBranchStart) {
      attempt += 1;
    }
    const stepActor = (step.actor ?? session.actor).trim() || 'Intra AI';
    return {
      id: step.id,
      label: step.status === 'interrupted' ? t('plan.interrupted') : step.title,
      interrupted: step.status === 'interrupted',
      done: step.status === 'done',
      working: step.status === 'running' || step.status === 'pending',
      paused: step.status === 'paused_human',
      blocked: step.status === 'blocked' || step.status === 'failed',
      attempt: isBranchStart ? attempt : undefined,
      agent: normalizeActorId(stepActor),
    };
  });

  // Mark the row immediately preceding each branch start with `retry` so the SVG rail forks
  session.steps.forEach((step, i) => {
    if (i > 0 && step.parentId && step.parentId !== session.steps[i - 1]?.id) {
      const prev = subtasks[i - 1];
      if (prev) {
        prev.retry = t('plan.rewoundAttempt');
      }
    }
  });

  const latestElapsedMs = session.steps.reduce((max, s) => Math.max(max, s.elapsedMs ?? 0), 0);
  const startedMs = session.startedAt ? Date.parse(session.startedAt) : NaN;
  const runtimeSeconds =
    session.steps.length === 0
      ? undefined
      : isRunning && Number.isFinite(startedMs)
        ? Math.max(0, Math.floor((Date.now() - startedMs) / 1000)) + tick * 0
        : Math.max(0, Math.round(latestElapsedMs / 1000));

  const status: TaskStatus = isRunning
    ? 'in-progress'
    : isPaused
      ? 'in-review'
      : session.status === 'completed'
        ? 'done'
        : session.status === 'stopped' ? 'stopped' : 'todo';

  const securityState: TaskSecurityState = isPaused ? 'paused' : hasBlocked ? 'blocked' : 'safe';

  const title =
    session.goal.trim() ||
    (agents.length > 1
      ? t('plan.multiCollabTask', { count: agents.length })
      : session.steps.length > 0
        ? t('plan.collabTask', { actor: session.actor })
        : t('plan.waitingTask'));

  const menu: TaskMenuItem[] = [
    ...(onRunMultiAgentDemo && !isRunning
      ? [{ id: 'multi-demo', label: t('plan.runMultiAgentDemo'), onSelect: onRunMultiAgentDemo }]
      : []),
    isPaused
      ? { id: 'resume', label: resumeLabel, onSelect: onResume }
      : { id: 'takeover', label: t('perm.humanTakeover'), onSelect: onTakeOver },
    ...(isRunning || isPaused
      ? [{ id: 'stop', label: t('plan.stopCurrent'), onSelect: onStop }]
      : []),
    ...(session.steps.length > 0 || session.messages.length > 0
      ? [{ id: 'clear', label: t('plan.clearRecords'), danger: true, onSelect: onClear }]
      : []),
  ];

  return (
    <section className="plan-panel" aria-label={t('plan.aria')}>
      <AgentTaskCard
        title={title}
        icon={primaryBrand.logo}
        color={primaryBrand.color}
        defaultOpen
        fitContainer
        status={status}
        securityState={securityState}
        runtime={runtimeSeconds}
        headId={session.headStepId}
        subtasks={subtasks}
        agents={agents}
        menu={menu}
        onRewind={(sub) => onRewind(sub.id)}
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
