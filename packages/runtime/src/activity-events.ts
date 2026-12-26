/**
 * Unified zero-body activity event stream (design doc §6.1, P0).
 *
 * Every authorization, execution and delivery boundary appends a typed, field-whitelisted
 * event here. Views (activity feed, action-state graph, lineage) are projections of this log.
 * Events never carry page text, titles, URL paths, form values, prompts, or credentials:
 * unknown keys are dropped and every value is validated against a strict pattern.
 */

import { originOfUrl } from './action-state-graph.ts';

export const ACTIVITY_EVENT_SCHEMA_VERSION = 1 as const;

export type ActivityEventKind =
  // Agent web actions (navigate / click / fill / scroll)
  | 'action.executed'
  | 'action.blocked'
  | 'action.failed'
  | 'page.observed'
  | 'guardrail.triggered'
  // Single-use read & delivery lifecycle
  | 'read.requested'
  | 'read.checked'
  | 'read.scanned'
  | 'read.redacted'
  | 'read.previewed'
  | 'read.approved'
  | 'read.released'
  | 'read.blocked'
  | 'read.located'
  // Access control
  | 'access.handoff_offered'
  | 'access.handoff_sent'
  | 'access.handoff_pending'
  | 'access.handoff_accepted'
  | 'access.handoff_stale'
  | 'access.granted'
  | 'access.revoked'
  | 'access.frozen'
  | 'access.resumed'
  // Runtime-initiated outbound data (model prompts, page writes)
  | 'egress.released'
  | 'egress.blocked';

export type ActivityEffect = 'executed' | 'not_executed' | 'unknown' | 'released' | 'withheld';

export type ActivityAction = 'navigate' | 'observe' | 'click' | 'fill' | 'scroll';

export interface ActivityEvent {
  schemaVersion: typeof ACTIVITY_EVENT_SCHEMA_VERSION;
  eventId: string;
  seq: number;
  occurredAt: string;
  principalId: string;
  /** Shared by every event of one operation (action op id, or read requestId). */
  operationId: string;
  kind: ActivityEventKind;
  tabRef?: string;
  action?: ActivityAction;
  targetRef?: string;
  reasonCode?: string;
  effect?: ActivityEffect;
  stateBefore?: string;
  stateAfter?: string;
  origin?: string;
  requestId?: string;
  evidenceId?: string;
  ruleId?: string;
  fieldCount?: number;
  excludedCount?: number;
  /** Outbound channel for egress events. */
  channel?: 'model' | 'page_write';
  /** Zero-body recipient alias (e.g. `model:api.openai.com:gpt-4o-mini`, or a page origin). */
  recipientId?: string;
  byteCount?: number;
}

export type ActivityEventInput = Omit<ActivityEvent, 'schemaVersion' | 'eventId' | 'seq' | 'occurredAt'> & {
  /** Raw URL is accepted only to be reduced to its origin; it is never stored. */
  url?: string;
  nowMs?: number;
};

const KINDS: ReadonlySet<string> = new Set<ActivityEventKind>([
  'action.executed', 'action.blocked', 'action.failed', 'page.observed', 'guardrail.triggered',
  'read.requested', 'read.checked', 'read.scanned', 'read.redacted', 'read.previewed',
  'read.approved', 'read.released', 'read.blocked', 'read.located',
  'access.handoff_offered',
  'access.handoff_sent',
  'access.handoff_pending',
  'access.handoff_accepted',
  'access.handoff_stale',
  'access.granted', 'access.revoked', 'access.frozen', 'access.resumed',
  'egress.released', 'egress.blocked',
]);
const EFFECTS: ReadonlySet<string> = new Set<ActivityEffect>([
  'executed', 'not_executed', 'unknown', 'released', 'withheld',
]);
const ACTIONS: ReadonlySet<string> = new Set<ActivityAction>([
  'navigate', 'observe', 'click', 'fill', 'scroll',
]);

const ID_RE = /^[A-Za-z0-9_.:@\-]{1,96}$/;
const RECIPIENT_RE = /^(?:model:[A-Za-z0-9._:\-]{1,88}|https?:\/\/[A-Za-z0-9.\-]{1,80}(?::\d{1,5})?|file:\/\/|page:unknown)$/;
// Principal ids are paired client ids, or code-defined local actor names (e.g. "Intra AI").
// Accepted verbatim (never slugified) but restricted to letters, digits, spaces and id punctuation.
const PRINCIPAL_RE = /^[\p{L}\p{N} _.:@\-]{1,64}$/u;
const REF_RE = /^@\d{1,5}$/;
const CODE_RE = /^[A-Za-z0-9_\-]{1,48}$/;

function pickId(value: unknown): string | undefined {
  return typeof value === 'string' && ID_RE.test(value) ? value : undefined;
}

function pickCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 1_000_000
    ? value
    : undefined;
}

export interface ActivityEventPage {
  events: ActivityEvent[];
  /** Highest assigned sequence number. */
  lastSeq: number;
  /** True when events after `sinceSeq` were already evicted (callers must show a gap). */
  gap: boolean;
}

/** Bounded in-memory, field-whitelisted activity event log with ordered delivery. */
export class ActivityEventLog {
  private events: ActivityEvent[] = [];
  private readonly listeners = new Set<(event: ActivityEvent) => void>();
  private seq = 0;
  private readonly maxEvents: number;

  constructor(options?: { maxEvents?: number }) {
    this.maxEvents = options?.maxEvents ?? 500;
  }

  subscribe(listener: (event: ActivityEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Appends a sanitized event. Returns null when required fields fail validation. */
  append(input: ActivityEventInput): ActivityEvent | null {
    if (!KINDS.has(input.kind)) return null;
    const principalId =
      typeof input.principalId === 'string' && PRINCIPAL_RE.test(input.principalId)
        ? input.principalId
        : 'unknown';
    const operationId = pickId(input.operationId);
    if (!operationId) return null;

    const nowMs = input.nowMs ?? Date.now();
    this.seq += 1;
    const event: ActivityEvent = {
      schemaVersion: ACTIVITY_EVENT_SCHEMA_VERSION,
      eventId: `evt_${this.seq}`,
      seq: this.seq,
      occurredAt: new Date(nowMs).toISOString(),
      principalId,
      operationId,
      kind: input.kind,
    };
    const tabRef = pickId(input.tabRef);
    if (tabRef) event.tabRef = tabRef;
    if (input.action && ACTIONS.has(input.action)) event.action = input.action;
    if (typeof input.targetRef === 'string' && REF_RE.test(input.targetRef)) event.targetRef = input.targetRef;
    if (typeof input.reasonCode === 'string' && CODE_RE.test(input.reasonCode)) event.reasonCode = input.reasonCode;
    if (input.effect && EFFECTS.has(input.effect)) event.effect = input.effect;
    const stateBefore = pickId(input.stateBefore);
    if (stateBefore) event.stateBefore = stateBefore;
    const stateAfter = pickId(input.stateAfter);
    if (stateAfter) event.stateAfter = stateAfter;
    const origin = originOfUrl(input.origin ?? input.url);
    if (origin) event.origin = origin.slice(0, 96);
    const requestId = pickId(input.requestId);
    if (requestId) event.requestId = requestId;
    const evidenceId = pickId(input.evidenceId);
    if (evidenceId) event.evidenceId = evidenceId;
    const ruleId = pickId(input.ruleId);
    if (ruleId) event.ruleId = ruleId;
    const fieldCount = pickCount(input.fieldCount);
    if (fieldCount !== undefined) event.fieldCount = fieldCount;
    const excludedCount = pickCount(input.excludedCount);
    if (excludedCount !== undefined) event.excludedCount = excludedCount;
    if (input.channel === 'model' || input.channel === 'page_write') event.channel = input.channel;
    if (typeof input.recipientId === 'string' && RECIPIENT_RE.test(input.recipientId)) {
      event.recipientId = input.recipientId;
    }
    const byteCount = pickCount(input.byteCount);
    if (byteCount !== undefined) event.byteCount = byteCount;

    this.events.push(event);
    if (this.events.length > this.maxEvents) {
      this.events.splice(0, this.events.length - this.maxEvents);
    }
    for (const listener of [...this.listeners]) {
      try {
        listener({ ...event });
      } catch {
        // A failing projection/UI subscriber must never change authorization or block the source.
      }
    }
    return { ...event };
  }

  /** Returns events with seq > sinceSeq, flagging a gap if some were evicted. */
  list(sinceSeq = 0): ActivityEventPage {
    const oldest = this.events[0]?.seq ?? this.seq + 1;
    return {
      events: this.events.filter((e) => e.seq > sinceSeq).map((e) => ({ ...e })),
      lastSeq: this.seq,
      gap: sinceSeq + 1 < oldest && this.seq > sinceSeq,
    };
  }

  /** All events sharing one operation (proposal → decision → execution → verification). */
  listByOperation(operationId: string): ActivityEvent[] {
    return this.events.filter((e) => e.operationId === operationId).map((e) => ({ ...e }));
  }

  clear(): void {
    this.events = [];
  }
}
