import type { AgentSessionState, PairedClientRecord } from '@intra/runtime';
import type { UnifiedTrailResult, UnifiedTrailStep } from './agent-trail-model.ts';

export type Participant = UnifiedTrailResult['actors'][number];
export interface CollaborationTask {
  id: string;
  title: string;
  actors: Participant[];
  steps: UnifiedTrailStep[];
  priority: 'High' | 'Medium' | 'Low';
  status: 'running' | 'waiting' | 'paused' | 'done' | 'stopped' | 'blocked';
  elapsed?: number;
  retries: { time: string; label: string; actor?: string; stepId: string }[];
  recovery?: string;
  local: boolean;
  illustration?: 'Fork' | 'Sequential' | 'Pending' | 'Complete';
}

export function clockLabel(seconds: number) {
  const two = (v: number) => String(Math.floor(v)).padStart(2, '0');
  return two(seconds / 60) + ':' + two(seconds % 60);
}

// Labels and brand icons are presentation only. Two agents with the same name
// must never share controls, retries, or an approval just because they look alike.
export function groupTasks(
  trail: UnifiedTrailResult, session: AgentSessionState, clients: PairedClientRecord[],
  now: number, en: boolean, selected?: string,
): CollaborationTask[] {
  const byId = new Map(session.steps.map(s => [s.id, s]));
  const actors = new Map(trail.actors.map(a => [a.id, a]));
  const groups = new Map<string, CollaborationTask>();
  // Rewind markers are emitted after the run ends and inherit the checkpoint's task.
  const localIds = new Map<string, string>();
  for (const step of session.steps) {
    if (step.principalId || step.browserTaskId) continue;
    localIds.set(step.id, step.taskId ?? localIds.get(step.parentId ?? '') ?? session.sessionId);
  }
  const current = Array.from(localIds.values()).at(-1);
  const live = session.status === 'running' || session.status === 'paused_human' || session.takeoverActive;
  const clientTasks = new Map(clients.map(c => ['client:' + c.clientId, c.task]));
  // Access events identify the client but carry no task ID. Only associate
  // them when that exact client has a single unambiguous browser task.
  const accessTasks = new Map<string, string | undefined>();
  for (const [actor, task] of clientTasks) {
    if (task) accessTasks.set(actor, task.taskId);
  }
  for (const step of session.steps) {
    if (!step.principalId || !step.browserTaskId) continue;
    const actor = 'client:' + step.principalId;
    if (!accessTasks.has(actor)) accessTasks.set(actor, step.browserTaskId);
    else if (accessTasks.get(actor) !== step.browserTaskId) accessTasks.set(actor, undefined);
  }
  const taskKey = (actor: string, id: string) => JSON.stringify([actor, id]);

  function ensure(id: string, title: string, local: boolean) {
    let group = groups.get(id);
    if (!group) {
      group = { id, title, local, actors: [], steps: [], retries: [], priority: 'Low', status: 'waiting' };
      groups.set(id, group);
    }
    return group;
  }

  for (const step of trail.steps) {
    const raw = byId.get(step.id);
    const actor = step.agent ?? 'host';
    const who = actors.get(actor);
    const local = !!raw && !raw.principalId && !raw.browserTaskId;
    const source = local ? 'local' : actor;
    const key = raw?.browserTaskId || raw?.taskId || (local ? localIds.get(step.id)! :
      step.id.startsWith('airlock:') ? step.id :
      step.id.startsWith('access:') ? accessTasks.get(actor) ?? 'activity' : 'activity');
    const title = (local ? raw?.taskGoal || session.goal : '') ||
      (step.id.startsWith('airlock:') ? step.label : who?.name || session.actor);
    const task = ensure(taskKey(source, key), title, local);
    if (who && !task.actors.some(a => a.id === actor)) task.actors.push(who);
    const label = raw?.action === 'navigate' && step.label.includes('file://')
      ? (en ? 'Open local page' : '打开本地页面') : step.label;
    task.steps.push({ ...step, label, working: raw?.status === 'pending' ? false : step.working });
  }

  for (const client of clients) {
    const actor = 'client:' + client.clientId;
    if (!client.task || (selected && actor !== selected)) continue;
    const who = actors.get(actor) ?? { id: actor, name: client.label };
    const task = ensure(taskKey(actor, client.task.taskId), who.name, false);
    if (!task.actors.length) task.actors.push(who);
  }

  for (const task of groups.values()) {
    const { steps } = task;
    const first = steps[0];
    const last = steps.at(-1);
    const raw = last && byId.get(last.id);
    const isCurrent = task.local && raw && localIds.get(raw.id) === current;
    const client = task.actors[0] && clientTasks.get(task.actors[0].id);
    const assigned = client && task.id === taskKey(task.actors[0]!.id, client.taskId) ? client : undefined;
    const paused = steps.some(s => s.paused) || assigned?.status === 'paused_human' ||
      (isCurrent && (session.takeoverActive || session.status === 'paused_human'));
    task.status = paused ? 'paused'
      : isCurrent && session.status === 'stopped' ? 'stopped'
      : steps.some(s => s.working) || assigned?.status === 'running' || (isCurrent && live) ? 'running'
      : last?.blocked || last?.declined ? 'blocked'
      : last?.interrupted ? 'stopped'
      : assigned && steps.every(s => s.id.startsWith('access:')) ? 'waiting'
      : last?.done ? 'done' : 'waiting';
    // The runtime has no explicit priority. Rank urgency by the required user attention.
    task.priority = paused || task.status === 'blocked' ? 'High' : task.status === 'running' ? 'Medium' : 'Low';
    const start = first && byId.get(first.id)?.timestamp;
    const startMs = start ? Date.parse(start) : first?.startedAtMs;
    if (startMs !== undefined && Number.isFinite(startMs) && task.status !== 'waiting') {
      const duration = raw?.taskId || raw?.browserTaskId ? raw.elapsedMs ?? 0 : 0;
      const end = task.status === 'running' ? now : raw ? Date.parse(raw.timestamp) + duration :
        startMs + (last?.durationMs ?? 0);
      if (Number.isFinite(end)) task.elapsed = Math.max(0, Math.floor((end - startMs) / 1000));
    }
    // Only an actual fork back to a checkpoint in this same task is a retry.
    const seen = new Set<string>();
    for (const [index, step] of steps.entries()) {
      const entry = byId.get(step.id);
      const previous = steps[index - 1];
      if (entry?.parentId && previous && previous.id !== entry.parentId && seen.has(entry.parentId)) {
        const delta = Date.parse(entry.timestamp) - (startMs ?? NaN);
        task.retries.push({ time: Number.isFinite(delta) ? clockLabel(Math.max(0, delta / 1000)) : '—',
          label: previous.label, stepId: previous.id, actor: previous.agent });
      }
      seen.add(step.id);
    }
    if (task.retries.length && last?.done && !raw?.checkpointStale) task.recovery = en ? 'Last step completed' : '最近一步已完成';
  }
  return Array.from(groups.values()).reverse();
}
