import type { AgentActivityStep, AgentPlanStep } from '@intra/runtime';
import type { MessageKey, MessageParams } from '../i18n/core.ts';
import { isEvidenceId } from './evidence.ts';

type Translate = (key: MessageKey, params?: MessageParams) => string;
type Tone = 'normal' | 'active' | 'warning' | 'blocked' | 'delivered';

export interface ActivityRow {
  id: string;
  timestamp: string;
  actorKey: string;
  actor: string;
  title: string;
  detail?: string;
  tone: Tone;
  evidenceId?: string;
  canLocate?: boolean;
}

// Only project structured metadata. Step titles and details may contain page text,
// user instructions, URLs or error messages and do not belong in this view.
function browserRow(step: AgentPlanStep, fallbackActor: string, t: Translate): ActivityRow {
  const actor = step.actor ?? fallbackActor;
  const target = step.targetRef && /^@\d{1,10}$/.test(step.targetRef) ? ' ' + step.targetRef : '';
  const status = step.humanOnly ? 'humanOnly' : step.status;
  const tone = {
    humanOnly: 'blocked', blocked: 'blocked', failed: 'blocked',
    paused_human: 'warning', interrupted: 'warning',
    running: 'active', pending: 'active', done: 'normal',
  } as const;
  const observation = step.observedChars !== undefined && step.observedRefs !== undefined
    ? t(step.principalId ? 'activity.observed' : 'activity.inspected', {
        chars: step.observedChars, refs: step.observedRefs,
      })
    : undefined;
  return {
    id: 'browser:' + step.id,
    timestamp: step.timestamp,
    actorKey: step.principalId ? 'client:' + step.principalId : 'session:' + actor,
    actor,
    title: (step.humanOnly ? t(`activity.lock.${step.humanOnly}`) : t(`activity.action.${step.action}`)) + target,
    detail: [t(`activity.status.${status}`), observation].filter(Boolean).join(' · '),
    tone: tone[status],
  };
}

function readRow(step: AgentActivityStep, t: Translate): ActivityRow {
  const row: ActivityRow = {
    id: 'read:' + step.id,
    timestamp: step.timestamp,
    actorKey: step.principalId ? 'client:' + step.principalId : 'host',
    actor: step.principalId ? step.clientLabel : t('activity.host'),
    title: t(`activity.phase.${step.phase}`, { count: step.fieldCount ?? 0 }),
    tone: step.status === 'blocked' ? 'blocked' : 'normal',
    evidenceId: isEvidenceId(step.evidenceId) ? step.evidenceId : undefined,
  };
  // These phases describe historical events. A past approval is not proof of delivery.
  switch (step.phase) {
    case 'access_actions':
      row.tone = 'warning';
      row.detail = t('activity.controlsOnly');
      break;
    case 'access_content':
      row.tone = 'warning';
      row.detail = t('activity.directRead');
      break;
    case 'isolated_scan':
      if (step.status === 'blocked') row.title = t('activity.scanBlocked');
      break;
    case 'redaction_applied':
      row.detail = [
        t('activity.excluded', { count: step.excludedCount ?? 0 }),
        step.suspiciousCount && t('activity.suspicious', { count: step.suspiciousCount }),
        step.injectionDetected && t('activity.injection'),
      ].filter(Boolean).join(' · ');
      if (step.suspiciousCount || step.injectionDetected) row.tone = 'warning';
      break;
    case 'blocked_or_cancelled':
      if (step.reason) row.title = t(`activity.reason.${step.reason}`);
      break;
    case 'delivered_burned':
      row.tone = 'delivered';
      row.detail = t('activity.burned');
      row.canLocate = true;
      break;
  }
  return row;
}

export function clientIdentityLabel(label: string, id: string, peers: Iterable<string>): string {
  const shortId = (value: string) => value.replace(/^client_\d+_(\d+)$/, '#$1');
  const short = shortId(id);
  const collision = [...peers].some((other) => other !== id && shortId(other) === short);
  return label + ' · ' + (collision ? id : short);
}

export function buildActivity(
  steps: readonly AgentPlanStep[],
  actor: string,
  feed: readonly AgentActivityStep[],
  t: Translate,
): ActivityRow[] {
  // Broker events arrive newest-first, session steps oldest-first. Keep this
  // ordering for scan, redaction and review events in the same millisecond.
  const rows = [
    ...feed.map((event) => readRow(event, t)),
    ...steps.map((step) => browserRow(step, actor, t)).reverse(),
  ].sort((a, b) => b.timestamp.localeCompare(a.timestamp));

  const actors = new Map<string, Set<string>>();
  for (const row of rows) {
    const keys = actors.get(row.actor) ?? new Set<string>();
    keys.add(row.actorKey);
    actors.set(row.actor, keys);
  }
  for (const row of rows) {
    if ((actors.get(row.actor)?.size ?? 0) > 1 && row.actorKey.startsWith('client:')) {
      const peers = [...actors.get(row.actor)!].filter((key) => key.startsWith('client:'));
      row.actor = clientIdentityLabel(row.actor, row.actorKey.slice(7), peers.map((key) => key.slice(7)));
    }
  }
  return rows;
}
