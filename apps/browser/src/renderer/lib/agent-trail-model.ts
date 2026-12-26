import type {
  ActionGraphAlert,
  ActionGraphEdge,
  ActionStateGraphSnapshot,
  ActivityEvent,
  AgentActivityStep,
  AgentPlanStep,
  AgentSessionState,
} from '@intra/runtime';
import { formatDuration, type Locale, type MessageKey, type MessageParams } from '../i18n/core.ts';
import { buildActivity } from './agent-activity.ts';

type Translate = (key: MessageKey, params?: MessageParams) => string;

export type TrailSubstepState = 'done' | 'running' | 'pending' | 'waiting' | 'blocked' | 'declined';

export interface TaskTrailSubstep {
  id: string;
  title: string;
  state?: TrailSubstepState;
  detail?: string;
  evidenceId?: string;
  overviewOnly?: boolean;
}

export interface UnifiedTrailStep {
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
  attempt?: number;
  agent?: string;
  retry?: string;
  needsApprovalReview?: boolean;
}

export interface FoldedSubstepWindow {
  items: TaskTrailSubstep[];
  earlierCount: number;
  moreCount: number;
}

const RULE_LABEL_KEYS: Record<ActionGraphAlert['kind'], MessageKey> = {
  repeat_action: 'flow.rule.repeat',
  state_oscillation: 'flow.rule.oscillation',
  cross_origin_burst: 'flow.rule.crossOrigin',
  failure_burst: 'flow.rule.failure',
};

const ACTION_STATUS_KEYS: Record<AgentPlanStep['action'], MessageKey> = {
  navigate: 'trail.statusNavigate',
  observe: 'trail.statusObserve',
  click: 'trail.statusOperate',
  fill: 'trail.statusOperate',
  scroll: 'trail.statusOperate',
  read: 'trail.statusRead',
  reply: 'trail.statusReply',
};

const ACCESS_PHASES = new Set<AgentActivityStep['phase']>([
  'access_read_only',
  'access_actions',
  'access_content',
  'handoff_offered',
  'handoff_sent',
  'handoff_pending',
  'handoff_accepted',
  'handoff_stale',
  'tab_assigned',
  'tab_unassigned',
  'access_revoked',
]);

export function formatStepDuration(ms: number, locale: Locale): string {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return '<1s';
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  return formatDuration(seconds, locale);
}

/**
 * Folds long sub-step lists (> 6) into a 5-item window centered around the
 * currently running or waiting sub-step (or the tail if none is active).
 */
export function foldSubstepWindow(
  substeps: readonly TaskTrailSubstep[],
  showAll: boolean,
): FoldedSubstepWindow {
  if (showAll || substeps.length <= 6) {
    return { items: [...substeps], earlierCount: 0, moreCount: 0 };
  }
  const activeIdx = substeps.findIndex((s) => s.state === 'running' || s.state === 'waiting');
  const anchor = activeIdx >= 0 ? activeIdx : substeps.length - 1;
  const maxStart = substeps.length - 5;
  const start = Math.max(0, Math.min(anchor - 2, maxStart));
  const end = start + 5;
  return {
    items: substeps.slice(start, end),
    earlierCount: start,
    moreCount: substeps.length - end,
  };
}

function safeTargetRef(ref?: string): string | undefined {
  return ref && /^@\d{1,10}$/.test(ref) ? ref : undefined;
}

function computeBrowserStepDurationMs(
  step: AgentPlanStep,
  prev: AgentPlanStep | undefined,
): number | undefined {
  if (step.status !== 'done' && step.status !== 'blocked' && step.status !== 'failed') {
    return undefined;
  }
  if (typeof step.elapsedMs === 'number' && Number.isFinite(step.elapsedMs) && step.elapsedMs >= 0) {
    if (step.taskId || step.browserTaskId) return step.elapsedMs;
    if (
      prev &&
      typeof prev.elapsedMs === 'number' &&
      Number.isFinite(prev.elapsedMs) &&
      step.elapsedMs >= prev.elapsedMs
    ) {
      return step.elapsedMs - prev.elapsedMs;
    }
    return step.elapsedMs;
  }
  if (prev) {
    const curMs = Date.parse(step.timestamp);
    const prevMs = Date.parse(prev.timestamp);
    if (Number.isFinite(curMs) && Number.isFinite(prevMs) && curMs >= prevMs) {
      return curMs - prevMs;
    }
  }
  return undefined;
}

function edgeToSubstep(
  edge: ActionGraphEdge,
  fromLabel: string,
  toLabel: string,
  seenFrom: ReadonlySet<string>,
  t: Translate,
): TaskTrailSubstep {
  const tags: string[] = [];
  let state: TrailSubstepState = 'done';
  if (edge.outcome === 'locked_human') {
    state = 'waiting';
    tags.push(t('flow.human'));
  } else if (edge.outcome !== 'ok') {
    state = 'blocked';
    tags.push(t('flow.failed'));
  } else if (edge.to === undefined) {
    state = 'running';
    tags.push(t('flow.pending'));
  } else if (!edge.stateChanged && edge.action !== 'scroll') {
    tags.push(t('flow.noChange'));
  } else if (edge.stateChanged && seenFrom.has(edge.to)) {
    tags.push(t('flow.revisit'));
  }
  if (edge.crossOrigin) {
    tags.push(t('flow.crossOrigin'));
  }
  const ref = safeTargetRef(edge.targetRef);
  const title = `${fromLabel} → ${edge.action}${ref ? ` ${ref}` : ''} → ${toLabel}`;
  return {
    id: `edge:${edge.id}`,
    title,
    state,
    detail: tags.length > 0 ? tags.join(' · ') : undefined,
  };
}

function alertToSubstep(alert: ActionGraphAlert, t: Translate): TaskTrailSubstep {
  return {
    id: `alert:${alert.id}`,
    title: t(RULE_LABEL_KEYS[alert.kind]),
    state: alert.response === 'pause_human' ? 'waiting' : 'blocked',
    detail: alert.response === 'pause_human' ? t('flow.paused') : t('flow.alertOnly'),
  };
}

export interface BuildUnifiedTrailInput {
  session: AgentSessionState;
  actionGraph?: ActionStateGraphSnapshot | null;
  activityFeed?: readonly AgentActivityStep[];
  activityEvents?: readonly ActivityEvent[];
  t: Translate;
}

function formatByteCount(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export interface UnifiedTrailResult {
  steps: UnifiedTrailStep[];
  actors: { id: string; name: string }[];
}

/**
 * Merges browser execution steps, Skydive zero-body ActionStateGraph edges/alerts,
 * and airlock activity events into one calm, hierarchical, strictly zero-body trail.
 */
export function buildUnifiedTrailSteps({
  session,
  actionGraph = null,
  activityFeed = [],
  activityEvents = [],
  t,
}: BuildUnifiedTrailInput): UnifiedTrailResult {
  const projectedRows = buildActivity(session.steps, session.actor, activityFeed, t);
  const rowByEventId = new Map(projectedRows.map((row) => [row.id, row]));
  const actors = new Map<string, string>();
  const registerActor = (name: string, id = 'session:' + name) => {
    actors.set(id, name.trim() || 'Intra AI');
    return id;
  };

  // Pre-build zero-body ActionStateGraph sub-step metadata
  const edgeSubsteps: Array<{
    actorId: string;
    tabId: string;
    action: ActionGraphEdge['action'];
    targetRef?: string;
    atMs: number;
    substep: TaskTrailSubstep;
  }> = [];

  if (actionGraph && actionGraph.edges.length > 0) {
    const labels = new Map<string, string>();
    const labelOf = (id: string | undefined) => {
      if (!id) return '…';
      let label = labels.get(id);
      if (!label) {
        label = `S${labels.size + 1}`;
        labels.set(id, label);
      }
      return label;
    };
    const seenFrom = new Set<string>();
    for (const edge of actionGraph.edges) {
      const from = labelOf(edge.from);
      const to = edge.to !== undefined ? labelOf(edge.to) : '…';
      edgeSubsteps.push({
        actorId: edge.actorId,
        tabId: edge.tabId,
        action: edge.action,
        targetRef: safeTargetRef(edge.targetRef),
        atMs: edge.atMs,
        substep: edgeToSubstep(edge, from, to, seenFrom, t),
      });
      seenFrom.add(edge.from);
    }
  }

  // Pre-build zero-body model egress events (recipient alias + byte count only — zero prompt text)
  const modelEgressEvents = activityEvents.filter(
    (ev) =>
      (ev.kind === 'egress.released' || ev.kind === 'egress.blocked') &&
      ev.channel === 'model',
  );
  const matchedEgressIds = new Set<string>();

  // 1. Browser execution steps (with rewind forks, per-step duration, and matched graph/egress sub-steps)
  const matchedEdgeIndexes = new Set<number>();
  const distinctTaskIds = new Set(session.steps.map((s) => s.taskId).filter(Boolean));
  const hasMultipleTasks = distinctTaskIds.size > 1;
  let lastSeenTaskId: string | undefined;
  let attempt = 1;
  const browserSteps: Array<{ sortMs: number; step: UnifiedTrailStep }> = session.steps.map(
    (step, i) => {
      const prev = i > 0 ? session.steps[i - 1] : undefined;
      const isBranchStart = i > 0 && Boolean(step.parentId) && step.parentId !== prev?.id;
      if (isBranchStart) {
        attempt += 1;
      }
      const row = rowByEventId.get('browser:' + step.id)!;
      const actorId = registerActor(row.actor, row.actorKey);
      const ref = safeTargetRef(step.targetRef);
      const stepMs = Date.parse(step.timestamp);
      const sortMs = Number.isFinite(stepMs) ? stepMs : i;

      // Match zero-body ActionStateGraph edges to this browser action step
      const substeps: TaskTrailSubstep[] = [];
      for (let eIdx = 0; eIdx < edgeSubsteps.length; eIdx += 1) {
        if (matchedEdgeIndexes.has(eIdx)) continue;
        const candidate = edgeSubsteps[eIdx]!;
        if (candidate.action !== step.action) continue;
        if (step.principalId && candidate.actorId !== step.principalId) continue;
        if (step.tabId && candidate.tabId !== step.tabId) continue;
        if (ref && candidate.targetRef && candidate.targetRef !== ref) continue;
        const delta =
          Number.isFinite(stepMs) && Number.isFinite(candidate.atMs)
            ? Math.abs(candidate.atMs - stepMs)
            : 0;
        if (delta <= 15_000) {
          matchedEdgeIndexes.add(eIdx);
          substeps.push(candidate.substep);
          break;
        }
      }

      // Attach matching zero-body model egress event to planning/reply steps
      if (step.action === 'reply') {
        for (const ev of modelEgressEvents) {
          if (matchedEgressIds.has(ev.eventId)) continue;
          const evMs = Date.parse(ev.occurredAt);
          if (Number.isFinite(stepMs) && Number.isFinite(evMs) && Math.abs(evMs - stepMs) <= 15_000) {
            matchedEgressIds.add(ev.eventId);
            const isBlockedEgress = ev.kind === 'egress.blocked';
            const detailParts = [
              ev.recipientId,
              isBlockedEgress ? ev.reasonCode : formatByteCount(ev.byteCount),
            ].filter(Boolean);
            substeps.push({
              id: `egress:${ev.eventId}`,
              title: t(isBlockedEgress ? 'trail.egressBlocked' : 'trail.egressReleased'),
              state: isBlockedEgress ? 'blocked' : 'done',
              detail: detailParts.length > 0 ? detailParts.join(' · ') : undefined,
            });
            break;
          }
        }
      }

      const detailParts: string[] = [];
      if (!step.principalId && hasMultipleTasks && step.taskId && step.taskId !== lastSeenTaskId) {
        lastSeenTaskId = step.taskId;
        if (step.taskGoal) {
          detailParts.push(step.taskGoal.slice(0, 20));
        }
      }
      if (ref && !step.principalId) detailParts.push(ref);
      const externalLabel = step.observedChars !== undefined && step.observedRefs !== undefined
        ? t('activity.observed', { chars: step.observedChars, refs: step.observedRefs })
        : row.title;
      if (step.principalId) {
        if (step.tabId && /^tab_\d+$/.test(step.tabId)) detailParts.push(step.tabId);
      } else if (step.observedRefs !== undefined) {
        detailParts.push(`${step.observedRefs} refs`);
      }

      const isRunning = step.status === 'running' || step.status === 'pending';
      const isDone = step.status === 'done';
      const isPaused = step.status === 'paused_human';
      const isBlocked = step.status === 'blocked' || step.status === 'failed';

      return {
        sortMs,
        step: {
          id: step.id,
          label: step.principalId
            ? externalLabel
            : step.status === 'interrupted'
              ? t('plan.interrupted')
              : step.checkpointStale
                ? `${step.title} · ${t('plan.checkpointStale')}`
                : step.title,
          interrupted: step.status === 'interrupted',
          done: isDone,
          working: isRunning,
          paused: isPaused,
          blocked: isBlocked,
          gate: Boolean(step.humanOnly || isPaused),
          durationMs: computeBrowserStepDurationMs(step, prev),
          statusText: isRunning ? t(ACTION_STATUS_KEYS[step.action]) : undefined,
          startedAtMs: isRunning && Number.isFinite(stepMs) ? stepMs : undefined,
          detail: detailParts.length > 0 ? detailParts.join(' · ') : undefined,
          substeps: substeps.length > 0 ? substeps : undefined,
          attempt: isBranchStart ? attempt : undefined,
          agent: actorId,
        },
      };
    },
  );

  // Mark retry fork edge on the step immediately preceding a branch start
  session.steps.forEach((step, i) => {
    if (i > 0 && step.parentId && step.parentId !== session.steps[i - 1]?.id) {
      const prev = browserSteps[i - 1]?.step;
      if (prev) {
        prev.retry = t('plan.rewoundAttempt');
      }
    }
  });

  // Attach unmatched graph edges or guardrail alerts so zero Skydive observability is dropped
  const orphanSubsteps: TaskTrailSubstep[] = [];
  edgeSubsteps.forEach((entry, idx) => {
    if (!matchedEdgeIndexes.has(idx)) {
      orphanSubsteps.push({ ...entry.substep, overviewOnly: true });
    }
  });
  if (actionGraph?.alerts) {
    for (const alert of actionGraph.alerts.slice(-5)) {
      orphanSubsteps.push({ ...alertToSubstep(alert, t), overviewOnly: true });
    }
  }
  if (orphanSubsteps.length > 0) {
    const lastBrowser = browserSteps[browserSteps.length - 1]?.step;
    if (lastBrowser) {
      lastBrowser.substeps = [...(lastBrowser.substeps ?? []), ...orphanSubsteps];
    } else {
      const firstAlert = actionGraph?.alerts?.[actionGraph.alerts.length - 1];
      browserSteps.push({
        sortMs: firstAlert ? Date.parse(firstAlert.timestamp) || Date.now() : Date.now(),
        step: {
          id: 'graph:guardrails',
          label: t('flow.title'),
          working: orphanSubsteps.some((s) => s.state === 'running'),
          paused: orphanSubsteps.some((s) => s.state === 'waiting'),
          blocked: orphanSubsteps.some((s) => s.state === 'blocked'),
          done: orphanSubsteps.every((s) => s.state === 'done'),
          gate: orphanSubsteps.some((s) => s.state === 'waiting'),
          detail: t('flow.summary', {
            states: actionGraph?.nodes.length ?? 0,
            steps: actionGraph?.edges.length ?? 0,
          }),
          substeps: orphanSubsteps,
          agent: registerActor(session.actor),
        },
      });
    }
  }

  // 2. Project airlock & access events strictly through buildActivity's zero-body whitelist

  const requestGroups = new Map<string, AgentActivityStep[]>();
  const accessEvents: AgentActivityStep[] = [];
  // activityFeed arrives newest-first; iterate oldest-first to keep chronological phase order
  for (const ev of [...activityFeed].reverse()) {
    if (ACCESS_PHASES.has(ev.phase)) {
      accessEvents.push(ev);
      continue;
    }
    const key = JSON.stringify([ev.principalId, ev.requestId || ev.id]);
    const list = requestGroups.get(key) ?? [];
    list.push(ev);
    requestGroups.set(key, list);
  }

  const airlockSteps: Array<{ sortMs: number; step: UnifiedTrailStep }> = [];

  for (const events of requestGroups.values()) {
    const first = events[0]!;
    const latest = events[events.length - 1]!;
    const latestRow = rowByEventId.get('read:' + latest.id);
    const actorLabel = latestRow?.actor ?? (latest.principalId ? latest.clientLabel : t('activity.host'));
    const actorId = registerActor(actorLabel, latestRow?.actorKey);

    const firstMs = Date.parse(first.timestamp);
    const latestMs = Date.parse(latest.timestamp);
    const durationMs =
      Number.isFinite(firstMs) && Number.isFinite(latestMs) && latestMs >= firstMs
        ? latestMs - firstMs
        : undefined;

    const isDeclined =
      latest.phase === 'blocked_or_cancelled' &&
      (latest.reason === 'rejected' || latest.reason === 'cancelled');
    const isBlocked =
      !isDeclined &&
      (latest.phase === 'blocked_or_cancelled' || latest.status === 'blocked');
    const isWaiting = latest.phase === 'awaiting_approval';
    const isDelivered = latest.phase === 'delivered_burned' || latest.phase === 'evidence_located';
    const isDelivering = latest.phase === 'approved_locked';
    const isWorking = !isDeclined && !isBlocked && !isWaiting && !isDelivered;

    const substeps: TaskTrailSubstep[] = events.map((ev) => {
      const row = rowByEventId.get('read:' + ev.id);
      const evIsDeclined =
        ev.phase === 'blocked_or_cancelled' &&
        (ev.reason === 'rejected' || ev.reason === 'cancelled');
      const state: TrailSubstepState = evIsDeclined
        ? 'declined'
        : ev.status === 'blocked' || ev.phase === 'blocked_or_cancelled'
          ? 'blocked'
          : ev.phase === 'awaiting_approval'
            ? 'waiting'
            : ev.phase === 'approved_locked'
              ? 'running'
              : ev.status === 'active'
                ? 'running'
                : 'done';
      return {
        id: `read:${ev.id}`,
        title: row?.title ?? t(`activity.phase.${ev.phase}`, { count: ev.fieldCount ?? 0 }),
        state,
        detail: row?.detail,
        evidenceId: row?.canLocate ? row.evidenceId : undefined,
      };
    });

    const latestDeliveredEvidence = [...substeps]
      .reverse()
      .find((s) => Boolean(s.evidenceId))?.evidenceId;

    airlockSteps.push({
      sortMs: Number.isFinite(firstMs) ? firstMs : Date.now(),
      step: {
        id: `airlock:${first.requestId || first.id}`,
        label: t('trail.airlockGroupTitle', { actor: actorLabel }),
        gate: true,
        done: isDelivered,
        working: isWorking,
        paused: isWaiting,
        needsApprovalReview: isWaiting,
        blocked: isBlocked,
        declined: isDeclined,
        durationMs: isDelivered || isBlocked || isDeclined ? durationMs : undefined,
        statusText: isDelivering
          ? t('trail.statusDelivering')
          : isWorking
            ? t('trail.statusScanning')
            : undefined,
        startedAtMs: isWorking && Number.isFinite(firstMs) ? firstMs : undefined,
        detail: latestDeliveredEvidence ?? (latest.fieldCount ? `${latest.fieldCount}` : undefined),
        substeps,
        agent: actorId,
      },
    });
  }

  for (const ev of accessEvents) {
    const row = rowByEventId.get('read:' + ev.id);
    const actorLabel = row?.actor ?? (ev.principalId ? ev.clientLabel : t('activity.host'));
    const actorId = registerActor(actorLabel, row?.actorKey);
    const evMs = Date.parse(ev.timestamp);
    airlockSteps.push({
      sortMs: Number.isFinite(evMs) ? evMs : Date.now(),
      step: {
        id: `access:${ev.id}`,
        label: row?.title ?? t(`activity.phase.${ev.phase}`, { count: 0 }),
        detail: ev.tabId && /^tab_\d+$/.test(ev.tabId) ? ev.tabId : row?.detail,
        done: ev.phase !== 'access_revoked',
        declined: ev.phase === 'access_revoked',
        agent: actorId,
      },
    });
  }

  if (!actors.size) registerActor(session.actor);

  // Keep browser steps in their original rail order when no airlock events exist;
  // otherwise interleave chronologically by timestamp.
  const combined =
    airlockSteps.length === 0
      ? browserSteps.map((x) => x.step)
      : [...browserSteps, ...airlockSteps]
          .sort((a, b) => a.sortMs - b.sortMs)
          .map((x) => x.step);

  return {
    steps: combined,
    actors: Array.from(actors, ([id, name]) => ({ id, name })),
  };
}


/** Keep graph events without a correlated actor in the overview only. */
export function filterTrail(trail: UnifiedTrailResult, actorId: string) {
  const selected = trail.actors.find((actor) => actor.id === actorId);
  if (!selected) return { actors: trail.actors, steps: trail.steps, selected };
  return {
    selected,
    actors: [selected],
    steps: trail.steps.filter((step) => step.agent === selected.id).map((step) => ({
      ...step,
      substeps: step.substeps?.filter((entry) => !entry.overviewOnly),
    })),
  };
}
