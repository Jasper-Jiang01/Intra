import { describe, expect, it } from 'vitest';
import type {
  ActionStateGraphSnapshot,
  ActivityEvent,
  AgentActivityStep,
  AgentSessionState,
} from '@intra/runtime';
import { translate } from '../../apps/browser/src/renderer/i18n/core.ts';
import { groupTasks } from '../../apps/browser/src/renderer/lib/collaboration-tasks.ts';
import {
  buildUnifiedTrailSteps,
  filterTrail,
  foldSubstepWindow,
  formatStepDuration,
  type TaskTrailSubstep,
} from '../../apps/browser/src/renderer/lib/agent-trail-model.ts';

const t = translate.bind(null, 'zh-CN');

function emptySession(overrides?: Partial<AgentSessionState>): AgentSessionState {
  return {
    sessionId: 'sess_1',
    actor: 'Intra AI',
    goal: 'Investigate payment error',
    status: 'idle',
    takeoverActive: false,
    steps: [],
    messages: [],
    ...overrides,
  };
}

describe('Unified Agent Trail view model', () => {
  it('keeps grants with the sole matching task without conflating same-name clients or historical tasks', () => {
    const common = {
      timestamp: '2026-12-25T10:00:00.000Z', status: 'done' as const,
      title: '', detail: '', clientLabel: 'Codex', requestId: '',
    };
    const activityFeed: AgentActivityStep[] = [
      { ...common, id: 'grant', principalId: 'a', phase: 'access_actions' },
      { ...common, id: 'assign', timestamp: '2026-12-25T10:00:00.500Z',
        principalId: 'a', phase: 'tab_assigned', tabId: 'tab_1' },
      { ...common, id: 'other', principalId: 'b', phase: 'access_read_only' },
    ];
    const groups = (session: AgentSessionState) => groupTasks(
      buildUnifiedTrailSteps({ session, activityFeed, t }), session, [{
        clientId: 'a', label: 'Codex', tokenPreview: '', pairedAt: common.timestamp,
        scopes: ['read_airlock', 'browser_actions'],
        task: { taskId: 'one', tabId: 'tab_1', status: 'ready' },
      }], Date.now(), false,
    );
    const waiting = groups(emptySession());
    expect(waiting).toHaveLength(2);
    expect(waiting.find(g => g.actors[0]?.id === 'client:a')?.status).toBe('waiting');
    const action = { ...common, timestamp: '2026-12-25T10:00:01.000Z', id: 'obs',
      actor: 'Codex', action: 'observe' as const, principalId: 'a', browserTaskId: 'one' };
    const active = groups(emptySession({ steps: [action] }));
    expect(active).toHaveLength(2);
    expect(active.find(g => g.actors[0]?.id === 'client:a')?.steps.map(s => s.id))
      .toEqual(['access:grant', 'access:assign', 'obs']);
    const history = groups(emptySession({ steps: [action, { ...action, id: 'old', browserTaskId: 'two' }] }));
    expect(history.find(g => g.steps.some(s => s.id === 'old'))?.steps.map(s => s.id)).toEqual(['old']);
  });

  it('filters by exact identity across actions, grants and reads even with duplicate display names', () => {
    const common = {
      timestamp: '2026-12-25T10:00:00.000Z', status: 'done' as const,
      title: 'private_page_text', detail: 'private_value', clientLabel: 'Cursor',
    };
    const trail = buildUnifiedTrailSteps({
      session: emptySession({ steps: [
        { ...common, id: 'obs', principalId: 'a', actor: 'Cursor', action: 'observe',
          observedChars: 0, observedRefs: 4 },
        { ...common, id: 'click', principalId: 'b', actor: 'Cursor', action: 'click' },
      ] }),
      activityFeed: [
        { ...common, id: 'x', requestId: 'req_a', principalId: 'a', phase: 'delivered_burned', evidenceId: 'E9' },
        { ...common, id: 'y', requestId: 'req_b', principalId: 'b', phase: 'approved_locked' },
        { ...common, id: 'z', requestId: '', principalId: 'b', phase: 'access_content' },
        { ...common, id: 'v', requestId: '', principalId: 'a', phase: 'access_actions' },
        { ...common, id: 't', requestId: '', principalId: 'a', phase: 'tab_assigned' },
      ], t,
    });
    const first = filterTrail(trail, 'client:a');
    const second = filterTrail(trail, 'client:b');
    expect(first.selected?.name).not.toBe(second.selected?.name);
    expect(first.steps.map((step) => step.id).sort()).toEqual(['access:t', 'access:v', 'airlock:req_a', 'obs']);
    expect(first.steps[0]?.label).toBe(t('activity.observed', { chars: 0, refs: 4 }));
    expect(first.steps.find((step) => step.id === 'access:v')?.detail).toBe(t('activity.controlsOnly'));
    expect(first.steps.find((step) => step.id === 'airlock:req_a')?.substeps?.[0]?.evidenceId).toBe('E9');
    expect(second.steps.map((step) => step.id).sort()).toEqual(['access:z', 'airlock:req_b', 'click']);
    expect(second.steps.find((step) => step.id === 'access:z')?.detail).toBe(t('activity.directRead'));
    expect(JSON.stringify(second)).not.toContain('E9');
    expect(JSON.stringify(trail)).not.toContain('private_');
    expect(filterTrail(trail, 'gone').steps).toEqual(trail.steps);
  });

  it('groups airlock phases by requestId with accurate gate, declined, blocked, and delivered states', () => {
    const feedNewestFirst: AgentActivityStep[] = [
      // req_delivered: completed & burned with E1
      {
        id: 'd3',
        requestId: 'req_delivered',
        principalId: 'client_a',
        clientLabel: 'Claude Code',
        timestamp: '2026-12-25T10:00:05.000Z',
        phase: 'delivered_burned',
        fieldCount: 5,
        evidenceId: 'E1',
        title: 'private_raw_title',
        detail: 'private_raw_body',
        status: 'done',
      },
      {
        id: 'd2',
        requestId: 'req_delivered',
        principalId: 'client_a',
        clientLabel: 'Claude Code',
        timestamp: '2026-12-25T10:00:02.000Z',
        phase: 'approved_locked',
        title: 'locked',
        detail: '',
        status: 'done',
      },
      {
        id: 'd1',
        requestId: 'req_delivered',
        principalId: 'client_a',
        clientLabel: 'Claude Code',
        timestamp: '2026-12-25T10:00:00.000Z',
        phase: 'request_received',
        title: 'received',
        detail: '',
        status: 'done',
      },
      // req_declined: user rejected -> declined (NOT blocked)
      {
        id: 'r2',
        requestId: 'req_declined',
        principalId: 'client_a',
        clientLabel: 'Claude Code',
        timestamp: '2026-12-25T10:01:02.000Z',
        phase: 'blocked_or_cancelled',
        reason: 'rejected',
        title: 'private_reject_msg',
        detail: '',
        status: 'blocked',
      },
      {
        id: 'r1',
        requestId: 'req_declined',
        principalId: 'client_a',
        clientLabel: 'Claude Code',
        timestamp: '2026-12-25T10:01:00.000Z',
        phase: 'awaiting_approval',
        title: 'awaiting',
        detail: '',
        status: 'active',
      },
      // req_policy: blocked by policy -> blocked (NOT declined)
      {
        id: 'p1',
        requestId: 'req_policy',
        principalId: 'client_b',
        clientLabel: 'Cursor',
        timestamp: '2026-12-25T10:02:00.000Z',
        phase: 'blocked_or_cancelled',
        reason: 'policy',
        title: 'private_policy_url',
        detail: '',
        status: 'blocked',
      },
      // req_waiting: currently awaiting user review
      {
        id: 'w1',
        requestId: 'req_waiting',
        principalId: 'client_b',
        clientLabel: 'Cursor',
        timestamp: '2026-12-25T10:03:00.000Z',
        phase: 'awaiting_approval',
        title: 'private_waiting',
        detail: '',
        status: 'active',
      },
    ];

    const { steps } = buildUnifiedTrailSteps({
      session: emptySession(),
      activityFeed: feedNewestFirst,
      t,
    });

    const delivered = steps.find((s) => s.id === 'airlock:req_delivered');
    expect(delivered).toMatchObject({ gate: true, done: true, durationMs: 5000 });
    expect(delivered?.substeps?.some((ss) => ss.evidenceId === 'E1')).toBe(true);

    const declined = steps.find((s) => s.id === 'airlock:req_declined');
    expect(declined).toMatchObject({ gate: true, declined: true, blocked: false });

    const blocked = steps.find((s) => s.id === 'airlock:req_policy');
    expect(blocked).toMatchObject({ gate: true, blocked: true, declined: false });

    const waiting = steps.find((s) => s.id === 'airlock:req_waiting');
    expect(waiting).toMatchObject({
      gate: true,
      paused: true,
      needsApprovalReview: true,
    });

    // Zero-body guarantee: raw private strings must never appear
    expect(JSON.stringify(steps)).not.toContain('private_');
  });

  it('preserves browser rewind forks, per-step durations, and embeds zero-body ActionStateGraph transitions and alerts', () => {
    const graph: ActionStateGraphSnapshot = {
      nodes: [
        { id: 'fp_1', visits: 1, firstSeenAt: '2026-12-25T10:00:00Z', lastSeenAt: '2026-12-25T10:00:00Z' },
        { id: 'fp_2', visits: 1, firstSeenAt: '2026-12-25T10:00:04Z', lastSeenAt: '2026-12-25T10:00:04Z' },
      ],
      edges: [
        {
          id: 'edge_1',
          seq: 1,
          tabId: 'tab_1',
          actorId: 'intra',
          action: 'click',
          from: 'fp_1',
          to: 'fp_2',
          targetRef: '@4',
          outcome: 'ok',
          stateChanged: true,
          crossOrigin: false,
          atMs: Date.parse('2026-12-25T10:00:04.000Z'),
          timestamp: '2026-12-25T10:00:04.000Z',
        },
      ],
      alerts: [
        {
          id: 'alert_1',
          ruleId: 'repeat-same-action',
          kind: 'repeat_action',
          severity: 'high',
          response: 'pause_human',
          actorId: 'intra',
          tabId: 'tab_1',
          edgeCount: 3,
          windowMs: 60_000,
          timestamp: '2026-12-25T10:00:05.000Z',
          summary: 'private_alert_summary',
        },
      ],
    };

    const { steps, actors } = buildUnifiedTrailSteps({
      session: emptySession({
        steps: [
          {
            id: 's1',
            actor: 'Intra AI',
            action: 'observe',
            status: 'done',
            title: 'Inspect page',
            observedRefs: 6,
            elapsedMs: 1200,
            timestamp: '2026-12-25T10:00:00.000Z',
          },
          {
            id: 's2',
            parentId: 's1',
            actor: 'Cursor',
            action: 'click',
            status: 'done',
            title: 'Click search',
            targetRef: '@4',
            elapsedMs: 4200,
            timestamp: '2026-12-25T10:00:04.000Z',
          },
          {
            id: 's3',
            parentId: 's1', // fork back to s1!
            actor: 'Cursor',
            action: 'fill',
            status: 'running',
            title: 'Fill retry query',
            targetRef: '@5',
            detail: 'private_filled_value',
            timestamp: '2026-12-25T10:00:06.000Z',
          },
        ],
      }),
      actionGraph: graph,
      t,
    });

    expect(actors.map((a) => a.name)).toEqual(['Intra AI', 'Cursor']);
    expect(steps[0]?.durationMs).toBe(1200);
    expect(steps[1]?.durationMs).toBe(3000);
    expect(steps[1]?.retry).toBeTruthy();
    expect(steps[2]?.attempt).toBe(2);
    expect(steps[2]?.working).toBe(true);
    expect(steps[2]?.statusText).toBe('操作中');
    expect(steps[1]?.substeps?.some((ss) => ss.title === 'S1 → click @4 → S2')).toBe(true);
    expect(steps[2]?.substeps?.some((ss) => ss.id === 'alert:alert_1')).toBe(true);

    // Zero-body: private form values & raw alert summaries never appear
    expect(JSON.stringify(steps)).not.toContain('private_filled_value');
    expect(JSON.stringify(steps)).not.toContain('private_alert_summary');
  });

  it('folds long sub-step lists (> 6) into a 5-item window centered on the running sub-step', () => {
    const sixItems: TaskTrailSubstep[] = Array.from({ length: 6 }, (_, i) => ({
      id: `ss_${i}`,
      title: `Step ${i}`,
      state: 'done',
    }));
    expect(foldSubstepWindow(sixItems, false)).toEqual({
      items: sixItems,
      earlierCount: 0,
      moreCount: 0,
    });

    const tenItems: TaskTrailSubstep[] = Array.from({ length: 10 }, (_, i) => ({
      id: `ss_${i}`,
      title: `Step ${i}`,
      state: i === 5 ? 'running' : i < 5 ? 'done' : 'pending',
    }));
    const folded = foldSubstepWindow(tenItems, false);
    expect(folded.items.map((x) => x.id)).toEqual(['ss_3', 'ss_4', 'ss_5', 'ss_6', 'ss_7']);
    expect(folded.earlierCount).toBe(3);
    expect(folded.moreCount).toBe(2);

    const expanded = foldSubstepWindow(tenItems, true);
    expect(expanded.items).toHaveLength(10);
    expect(expanded.earlierCount).toBe(0);
    expect(expanded.moreCount).toBe(0);
  });

  it('formats short step durations cleanly', () => {
    expect(formatStepDuration(420, 'zh-CN')).toBe('<1s');
    expect(formatStepDuration(8400, 'en')).toBe('8s');
    expect(formatStepDuration(65_000, 'en')).toBe('1m 5s');
  });

  it('attaches zero-body model egress ActivityEvents as sub-steps under planning/reply steps', () => {
    const egressEvents: ActivityEvent[] = [
      {
        schemaVersion: 1,
        eventId: 'ev_eg_1',
        seq: 1,
        occurredAt: '2026-12-25T10:00:01.000Z',
        principalId: 'Intra AI',
        operationId: 'op_1',
        kind: 'egress.released',
        channel: 'model',
        recipientId: 'model:api.openai.com:gpt-4o-mini',
        byteCount: 1536,
        effect: 'released',
      },
      {
        schemaVersion: 1,
        eventId: 'ev_eg_2',
        seq: 2,
        occurredAt: '2026-12-25T10:00:25.000Z',
        principalId: 'Intra AI',
        operationId: 'op_2',
        kind: 'egress.blocked',
        channel: 'model',
        recipientId: 'model:api.openai.com:gpt-4o-mini',
        byteCount: 256,
        reasonCode: 'SESSION_TAINT_LEAK',
        effect: 'withheld',
      },
    ];

    const { steps } = buildUnifiedTrailSteps({
      session: emptySession({
        steps: [
          {
            id: 'r1',
            taskId: 'task_1',
            taskGoal: 'Inspect order API',
            actor: 'Intra AI',
            action: 'reply',
            status: 'done',
            title: '分析任务并规划执行',
            timestamp: '2026-12-25T10:00:00.000Z',
          },
          {
            id: 'r2',
            taskId: 'task_2',
            taskGoal: 'Check billing token',
            actor: 'Intra AI',
            action: 'reply',
            status: 'blocked',
            title: '已拦截敏感内容出境',
            timestamp: '2026-12-25T10:00:24.000Z',
          },
        ],
      }),
      activityEvents: egressEvents,
      t,
    });

    expect(steps[0]?.substeps?.[0]).toMatchObject({
      id: 'egress:ev_eg_1',
      state: 'done',
      detail: 'model:api.openai.com:gpt-4o-mini · 1.5 KB',
    });
    expect(steps[1]?.substeps?.[0]).toMatchObject({
      id: 'egress:ev_eg_2',
      state: 'blocked',
      detail: 'model:api.openai.com:gpt-4o-mini · SESSION_TAINT_LEAK',
    });
    // Task separator marker shown when steps span multiple Chat tasks
    expect(steps[1]?.detail).toContain('Check billing token');
  });
});
