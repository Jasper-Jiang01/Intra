import type { ActivityEvent, ActivityEventKind } from '@intra/runtime';
import type { MessageKey, MessageParams } from '../i18n/core.ts';
import { evidenceLabel, isEvidenceId } from './evidence.ts';

type Translate = (key: MessageKey, params?: MessageParams) => string;

export type OperationCategory = 'read' | 'action' | 'observe' | 'model' | 'page_write' | 'access';

/**
 * Final state of an operation, derived only from recorded events.
 * `approved` is deliberately distinct from `released`: an approval is not proof of delivery,
 * and `unknown` means the runtime cannot prove whether an action took effect.
 */
export type OperationStatus =
  | 'in_progress'
  | 'approved'
  | 'released'
  | 'executed'
  | 'observed'
  | 'blocked'
  | 'withheld'
  | 'unknown'
  | 'done';

export interface OperationStage {
  eventId: string;
  seq: number;
  kind: ActivityEventKind;
  occurredAt: string;
  label: string;
  tone: 'normal' | 'good' | 'warning' | 'blocked';
}

export interface OperationGroup {
  operationId: string;
  principalId: string;
  actor: string;
  category: OperationCategory;
  status: OperationStatus;
  firstAt: string;
  lastAt: string;
  lastSeq: number;
  stages: OperationStage[];
  summary: string;
  evidenceId?: string;
  guardrail?: string;
}

const READ_KINDS = new Set<ActivityEventKind>([
  'read.requested', 'read.checked', 'read.scanned', 'read.redacted', 'read.previewed',
  'read.approved', 'read.released', 'read.blocked', 'read.located',
]);

function categoryOf(event: ActivityEvent): OperationCategory | null {
  if (READ_KINDS.has(event.kind)) return 'read';
  if (event.kind.startsWith('access.')) return 'access';
  if (event.kind === 'egress.released' || event.kind === 'egress.blocked') {
    return event.channel === 'page_write' ? 'page_write' : 'model';
  }
  if (event.kind === 'page.observed') return 'observe';
  if (event.kind.startsWith('action.')) return 'action';
  return null; // guardrail events attach to the operation that triggered them
}

function reasonLabel(code: string | undefined, t: Translate, prefix = 'timeline.reason.'): string {
  if (!code) return '';
  const key = `${prefix}${code}` as MessageKey;
  const label = t(key);
  return label === key ? code : label;
}

function stageFor(event: ActivityEvent, t: Translate): OperationStage {
  const base = { eventId: event.eventId, seq: event.seq, kind: event.kind, occurredAt: event.occurredAt };
  const target = event.targetRef ? ` ${event.targetRef}` : '';
  switch (event.kind) {
    case 'read.requested':
      return { ...base, label: t('timeline.stage.requested'), tone: 'normal' };
    case 'read.checked':
      return { ...base, label: t('timeline.stage.checked'), tone: 'blocked' };
    case 'read.scanned':
      return { ...base, label: t('timeline.stage.scanned', { count: event.fieldCount ?? 0 }), tone: 'normal' };
    case 'read.redacted':
      return { ...base, label: t('timeline.stage.redacted', { count: event.excludedCount ?? 0 }), tone: 'normal' };
    case 'read.previewed':
      return { ...base, label: t('timeline.stage.previewed', { count: event.fieldCount ?? 0 }), tone: 'normal' };
    case 'read.approved':
      return { ...base, label: t('timeline.stage.approved', { count: event.fieldCount ?? 0 }), tone: 'good' };
    case 'read.released':
      return {
        ...base,
        label: t('timeline.stage.released', { count: event.fieldCount ?? 0, evidenceId: evidenceLabel(event.evidenceId) }),
        tone: 'good',
      };
    case 'read.blocked':
      return { ...base, label: `${t('timeline.stage.readBlocked')} · ${reasonLabel(event.reasonCode, t)}`.replace(/ · $/, ''), tone: 'blocked' };
    case 'read.located':
      return { ...base, label: t('timeline.stage.located'), tone: 'normal' };
    case 'page.observed':
      return { ...base, label: t('timeline.stage.observed'), tone: 'normal' };
    case 'action.executed':
      return { ...base, label: t(`timeline.action.${event.action ?? 'click'}` as MessageKey) + target + ' · ' + t('timeline.stage.executed'), tone: 'normal' };
    case 'action.failed':
      return { ...base, label: t(`timeline.action.${event.action ?? 'click'}` as MessageKey) + target + ' · ' + t('timeline.stage.unknown'), tone: 'warning' };
    case 'action.blocked':
      return {
        ...base,
        label: t(`timeline.action.${event.action ?? 'click'}` as MessageKey) + target + ' · ' + reasonLabel(event.reasonCode, t),
        tone: 'blocked',
      };
    case 'guardrail.triggered':
      return {
        ...base,
        label: t('timeline.stage.guardrail', { rule: reasonLabel(event.ruleId, t, 'timeline.rule.') }),
        tone: 'warning',
      };
    case 'egress.released':
      return {
        ...base,
        label: t('timeline.stage.egressReleased', { recipient: event.recipientId ?? '', bytes: event.byteCount ?? 0 }),
        tone: 'good',
      };
    case 'egress.blocked':
      return {
        ...base,
        label: `${t('timeline.stage.egressBlocked', { recipient: event.recipientId ?? '' })} · ${reasonLabel(event.reasonCode, t)}`,
        tone: 'blocked',
      };
    case 'access.handoff_offered':
      return { ...base, label: t('activity.phase.handoff_offered'), tone: 'normal' };
    case 'access.handoff_sent':
      return { ...base, label: t('activity.phase.handoff_sent'), tone: 'normal' };
    case 'access.handoff_pending':
      return { ...base, label: t('activity.phase.handoff_pending'), tone: 'normal' };
    case 'access.handoff_accepted':
      return { ...base, label: t('activity.phase.handoff_accepted'), tone: 'normal' };
    case 'access.handoff_stale':
      return { ...base, label: t('activity.phase.handoff_stale'), tone: 'blocked' };
    case 'access.granted':
      return { ...base, label: t('timeline.stage.accessGranted'), tone: 'warning' };
    case 'access.revoked':
      return { ...base, label: t('timeline.stage.accessRevoked'), tone: 'normal' };
    case 'access.frozen':
      return { ...base, label: t(event.tabRef ? 'spaceTask.paused_human' : 'timeline.stage.frozen'), tone: 'blocked' };
    case 'access.resumed':
      return { ...base, label: t(event.tabRef ? 'spaceTask.resumed' : 'timeline.stage.resumed'), tone: 'normal' };
  }
}

function statusOf(group: { category: OperationCategory; kinds: ActivityEventKind[] }): OperationStatus {
  const has = (k: ActivityEventKind) => group.kinds.includes(k);
  switch (group.category) {
    case 'read':
      if (has('read.released')) return 'released';
      if (has('read.blocked') || has('read.checked')) return 'blocked';
      if (has('read.approved')) return 'approved';
      return 'in_progress';
    case 'action':
      if (has('action.blocked')) return 'blocked';
      if (has('action.failed')) return 'unknown';
      return 'executed';
    case 'observe':
      return 'observed';
    case 'model':
    case 'page_write':
      return has('egress.blocked') ? 'withheld' : 'released';
    case 'access':
      return 'done';
  }
}

/**
 * Groups the unified zero-body event stream into operation cards (newest first).
 * Every label is built from enums, counts and ids only — never page text or titles.
 */
export function buildOperationTimeline(
  events: readonly ActivityEvent[],
  labelFor: (principalId: string) => string,
  t: Translate,
): OperationGroup[] {
  const groups = new Map<string, { group: OperationGroup; kinds: ActivityEventKind[] }>();
  const ordered = [...events].sort((a, b) => a.seq - b.seq);

  for (const event of ordered) {
    const key = event.operationId;
    let entry = groups.get(key);
    const category = categoryOf(event);
    if (!entry) {
      if (!category) continue; // orphan guardrail without its source operation in view
      entry = {
        kinds: [],
        group: {
          operationId: key,
          principalId: event.principalId,
          actor: labelFor(event.principalId),
          category,
          status: 'in_progress',
          firstAt: event.occurredAt,
          lastAt: event.occurredAt,
          lastSeq: event.seq,
          stages: [],
          summary: '',
        },
      };
      groups.set(key, entry);
    }
    entry.kinds.push(event.kind);
    entry.group.stages.push(stageFor(event, t));
    entry.group.lastAt = event.occurredAt;
    entry.group.lastSeq = event.seq;
    if (isEvidenceId(event.evidenceId)) entry.group.evidenceId = event.evidenceId;
    if (event.kind === 'guardrail.triggered' && event.ruleId) entry.group.guardrail = event.ruleId;
  }

  const result: OperationGroup[] = [];
  for (const { group, kinds } of groups.values()) {
    group.status = statusOf({ category: group.category, kinds });
    group.summary = t(`timeline.category.${group.category}` as MessageKey);
    result.push(group);
  }

  // Same display label for different principals must stay distinguishable.
  const idsByLabel = new Map<string, Set<string>>();
  for (const g of result) {
    const ids = idsByLabel.get(g.actor) ?? new Set<string>();
    ids.add(g.principalId);
    idsByLabel.set(g.actor, ids);
  }
  for (const g of result) {
    if ((idsByLabel.get(g.actor)?.size ?? 0) > 1) g.actor = `${g.actor} · ${g.principalId.slice(-6)}`;
  }

  return result.sort((a, b) => b.lastSeq - a.lastSeq);
}
