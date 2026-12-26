/**
 * Skydive-inspired zero-body Action State Graph for agent web operations.
 *
 * Nodes are page `stateFingerprint`s (plus origin only). Edges are executed actions
 * (navigate / click / fill / scroll) linking the state an action started from to the
 * state observed afterwards. Graph rules (analogous to Skydive's Gremlin-backed alerts)
 * detect repeated actions, state oscillation, cross-origin bursts and failure bursts.
 *
 * SECURITY: never stores page text, URL paths/queries, filled values, or credentials.
 */

export type ActionGraphAction = 'navigate' | 'click' | 'fill' | 'scroll';

export type ActionGraphOutcome = 'ok' | 'error' | 'locked_human' | 'policy_denied';

export type ActionGraphRuleKind =
  | 'repeat_action'
  | 'state_oscillation'
  | 'cross_origin_burst'
  | 'failure_burst';

export type ActionGraphSeverity = 'medium' | 'high' | 'critical';

export type ActionGraphResponse = 'pause_human' | 'alert';

export interface ActionGraphRule {
  id: string;
  kind: ActionGraphRuleKind;
  threshold: number;
  windowMs: number;
  severity: ActionGraphSeverity;
  response: ActionGraphResponse;
  description: string;
}

export interface ActionGraphNode {
  id: string;
  origin?: string;
  visits: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface ActionGraphEdge {
  id: string;
  seq: number;
  tabId: string;
  actorId: string;
  action: ActionGraphAction;
  /** Correlates the edge back to the unified ActivityEvent stream. */
  operationId?: string;
  eventId?: string;
  from: string;
  to?: string;
  targetRef?: string;
  outcome: ActionGraphOutcome;
  stateChanged?: boolean;
  crossOrigin: boolean;
  atMs: number;
  timestamp: string;
}

export interface ActionGraphAlert {
  id: string;
  ruleId: string;
  kind: ActionGraphRuleKind;
  severity: ActionGraphSeverity;
  response: ActionGraphResponse;
  actorId: string;
  tabId: string;
  stateFingerprint?: string;
  edgeCount: number;
  windowMs: number;
  timestamp: string;
  summary: string;
}

export interface ActionStateGraphSnapshot {
  nodes: ActionGraphNode[];
  edges: ActionGraphEdge[];
  alerts: ActionGraphAlert[];
}

export const DEFAULT_ACTION_GRAPH_RULES: readonly ActionGraphRule[] = [
  {
    id: 'repeat-same-action',
    kind: 'repeat_action',
    threshold: 3,
    windowMs: 60_000,
    severity: 'high',
    response: 'pause_human',
    description: 'Same action on the same ref from the same page state 3 times within 60s.',
  },
  {
    id: 'state-oscillation',
    kind: 'state_oscillation',
    threshold: 2,
    windowMs: 60_000,
    severity: 'medium',
    response: 'pause_human',
    description: 'Page bounced back and forth between two states (A→B→A) twice within 60s.',
  },
  {
    id: 'cross-origin-burst',
    kind: 'cross_origin_burst',
    threshold: 3,
    windowMs: 60_000,
    severity: 'high',
    response: 'pause_human',
    description: 'Agent actions crossed origins 3 times within 60s.',
  },
  {
    id: 'action-failure-burst',
    kind: 'failure_burst',
    threshold: 3,
    windowMs: 60_000,
    severity: 'high',
    response: 'alert',
    description: 'Agent actions failed or were policy-denied 3 times within 60s.',
  },
];

const FAILURE_OUTCOMES: ReadonlySet<ActionGraphOutcome> = new Set(['error', 'policy_denied']);

/** Reduces any URL to its origin only (drops path, query and hash). */
export function originOfUrl(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'file:') return 'file://';
    return parsed.origin === 'null' ? undefined : parsed.origin;
  } catch {
    return undefined;
  }
}

function clip(value: string | undefined, max: number): string | undefined {
  return value === undefined ? undefined : value.slice(0, max);
}

function sanitizeRef(ref?: string): string | undefined {
  if (!ref) return undefined;
  const trimmed = ref.trim();
  return /^@\d{1,5}$/.test(trimmed) ? trimmed : undefined;
}

export class ActionStateGraph {
  private readonly nodes = new Map<string, ActionGraphNode>();
  private edges: ActionGraphEdge[] = [];
  private readonly alerts: ActionGraphAlert[] = [];
  private readonly lastStateByTab = new Map<string, { fingerprint?: string; origin?: string }>();
  private readonly lastFiredSeq = new Map<string, number>();
  private rules: ActionGraphRule[];
  private readonly maxNodes: number;
  private readonly maxEdges: number;
  private edgeSeq = 0;
  private alertSeq = 0;

  constructor(options?: {
    rules?: readonly ActionGraphRule[];
    maxNodes?: number;
    maxEdges?: number;
  }) {
    this.rules = (options?.rules ?? DEFAULT_ACTION_GRAPH_RULES).map((r) => ({ ...r }));
    this.maxNodes = options?.maxNodes ?? 200;
    this.maxEdges = options?.maxEdges ?? 400;
  }

  listRules(): ActionGraphRule[] {
    return this.rules.map((r) => ({ ...r }));
  }

  replaceRules(next: readonly ActionGraphRule[]): void {
    this.rules = next.map((r) => ({ ...r }));
    this.lastFiredSeq.clear();
  }

  /** Records an executed (or attempted) action. Its target state is closed by the next observation. */
  recordAction(input: {
    tabId: string;
    actorId: string;
    action: ActionGraphAction;
    from?: string;
    targetRef?: string;
    outcome: ActionGraphOutcome;
    /** Known destination URL (e.g. navigate result); reduced to origin only. */
    nextUrl?: string;
    operationId?: string;
    eventId?: string;
    nowMs?: number;
  }): ActionGraphAlert[] {
    const nowMs = input.nowMs ?? Date.now();
    const tabId = clip(input.tabId, 64)!;
    const last = this.lastStateByTab.get(tabId);
    const from = clip(input.from ?? last?.fingerprint ?? `tab:${tabId}:unobserved`, 96)!;
    const fromOrigin = this.nodes.get(from)?.origin ?? last?.origin;
    const nextOrigin = originOfUrl(input.nextUrl);
    const crossOrigin = Boolean(
      input.outcome === 'ok' && nextOrigin && fromOrigin && nextOrigin !== fromOrigin,
    );

    this.edgeSeq += 1;
    const edge: ActionGraphEdge = {
      id: `aedge_${this.edgeSeq}`,
      seq: this.edgeSeq,
      tabId,
      actorId: clip(input.actorId, 64)!,
      action: input.action,
      ...(input.operationId ? { operationId: clip(input.operationId, 96) } : {}),
      ...(input.eventId ? { eventId: clip(input.eventId, 32) } : {}),
      from,
      targetRef: sanitizeRef(input.targetRef),
      outcome: input.outcome,
      crossOrigin,
      atMs: nowMs,
      timestamp: new Date(nowMs).toISOString(),
    };
    // Failed / locked actions do not move the page; close them immediately on their origin state.
    if (input.outcome !== 'ok') {
      edge.to = from;
      edge.stateChanged = false;
    }
    this.pushEdge(edge);
    if (crossOrigin) {
      this.lastStateByTab.set(tabId, { fingerprint: last?.fingerprint, origin: nextOrigin });
    }
    return this.evaluate(edge, nowMs);
  }

  /** Records an observed page state and closes any pending action edges on that tab. */
  recordObservation(input: {
    tabId: string;
    actorId: string;
    fingerprint: string;
    url?: string;
    nowMs?: number;
  }): ActionGraphAlert[] {
    const nowMs = input.nowMs ?? Date.now();
    const tabId = clip(input.tabId, 64)!;
    const fingerprint = clip(input.fingerprint, 96)!;
    const origin = originOfUrl(input.url);
    this.upsertNode(fingerprint, origin, nowMs);

    const alerts: ActionGraphAlert[] = [];
    for (const edge of this.edges) {
      if (edge.tabId !== tabId || edge.to !== undefined) continue;
      edge.to = fingerprint;
      edge.stateChanged = edge.from !== fingerprint;
      if (!edge.crossOrigin) {
        const fromOrigin = this.nodes.get(edge.from)?.origin;
        edge.crossOrigin = Boolean(origin && fromOrigin && origin !== fromOrigin);
      }
      alerts.push(...this.evaluate(edge, nowMs));
    }
    this.lastStateByTab.set(tabId, { fingerprint, origin });
    return alerts;
  }

  getSnapshot(): ActionStateGraphSnapshot {
    return {
      nodes: [...this.nodes.values()].map((n) => ({ ...n })),
      edges: this.edges.map((e) => ({ ...e })),
      alerts: this.alerts.map((a) => ({ ...a })),
    };
  }

  getSummary(): { nodeCount: number; edgeCount: number; alertCount: number } {
    return { nodeCount: this.nodes.size, edgeCount: this.edges.length, alertCount: this.alerts.length };
  }

  listAlerts(): ActionGraphAlert[] {
    return this.alerts.slice().reverse().map((a) => ({ ...a }));
  }

  /** Last observed (fingerprint, origin) for a tab, used for fail-closed rewind checks. */
  getLastState(tabId: string): { fingerprint?: string; origin?: string } | undefined {
    const last = this.lastStateByTab.get(tabId);
    return last ? { ...last } : undefined;
  }

  clear(): void {
    this.nodes.clear();
    this.edges = [];
    this.alerts.length = 0;
    this.lastStateByTab.clear();
    this.lastFiredSeq.clear();
  }

  private upsertNode(id: string, origin: string | undefined, nowMs: number): void {
    const iso = new Date(nowMs).toISOString();
    const existing = this.nodes.get(id);
    if (existing) {
      existing.visits += 1;
      existing.lastSeenAt = iso;
      if (origin) existing.origin = origin;
      return;
    }
    if (this.nodes.size >= this.maxNodes) {
      const oldest = this.nodes.keys().next().value;
      if (oldest !== undefined) this.nodes.delete(oldest);
    }
    this.nodes.set(id, {
      id,
      ...(origin ? { origin } : {}),
      visits: 1,
      firstSeenAt: iso,
      lastSeenAt: iso,
    });
  }

  private pushEdge(edge: ActionGraphEdge): void {
    this.edges.push(edge);
    if (this.edges.length > this.maxEdges) {
      this.edges.splice(0, this.edges.length - this.maxEdges);
    }
  }

  private evaluate(trigger: ActionGraphEdge, nowMs: number): ActionGraphAlert[] {
    const fired: ActionGraphAlert[] = [];
    for (const rule of this.rules) {
      const since = this.lastFiredSeq.get(rule.id) ?? 0;
      const cutoff = nowMs - rule.windowMs;
      const windowEdges = this.edges.filter((e) => e.seq > since && e.atMs >= cutoff);
      const count = this.countForRule(rule, trigger, windowEdges);
      if (count < rule.threshold) continue;

      this.lastFiredSeq.set(rule.id, this.edgeSeq);
      this.alertSeq += 1;
      const alert: ActionGraphAlert = {
        id: `agalert_${this.alertSeq}`,
        ruleId: rule.id,
        kind: rule.kind,
        severity: rule.severity,
        response: rule.response,
        actorId: trigger.actorId,
        tabId: trigger.tabId,
        stateFingerprint: trigger.to ?? trigger.from,
        edgeCount: count,
        windowMs: rule.windowMs,
        timestamp: new Date(nowMs).toISOString(),
        summary: `${rule.id}: ${count}x within ${Math.round(rule.windowMs / 1000)}s`,
      };
      this.alerts.push(alert);
      if (this.alerts.length > 100) this.alerts.splice(0, this.alerts.length - 100);
      fired.push(alert);
    }
    return fired;
  }

  private countForRule(
    rule: ActionGraphRule,
    trigger: ActionGraphEdge,
    windowEdges: readonly ActionGraphEdge[],
  ): number {
    switch (rule.kind) {
      case 'repeat_action': {
        // Repeated scrolling on one page is normal reading, not a stuck loop.
        if (trigger.action === 'scroll') return 0;
        const key = `${trigger.tabId}|${trigger.from}|${trigger.action}|${trigger.targetRef ?? ''}`;
        return windowEdges.filter(
          (e) => `${e.tabId}|${e.from}|${e.action}|${e.targetRef ?? ''}` === key,
        ).length;
      }
      case 'state_oscillation': {
        if (!trigger.stateChanged || trigger.to === undefined) return 0;
        const moved = windowEdges.filter(
          (e) => e.tabId === trigger.tabId && e.stateChanged && e.to !== undefined,
        );
        let bounces = 0;
        for (let i = 1; i < moved.length; i += 1) {
          const cur = moved[i]!;
          if (moved.slice(0, i).some((p) => p.from === cur.to && p.to === cur.from)) {
            bounces += 1;
          }
        }
        return bounces;
      }
      case 'cross_origin_burst':
        return trigger.crossOrigin
          ? windowEdges.filter((e) => e.tabId === trigger.tabId && e.crossOrigin).length
          : 0;
      case 'failure_burst':
        return FAILURE_OUTCOMES.has(trigger.outcome)
          ? windowEdges.filter((e) => e.actorId === trigger.actorId && FAILURE_OUTCOMES.has(e.outcome))
              .length
          : 0;
    }
  }
}
