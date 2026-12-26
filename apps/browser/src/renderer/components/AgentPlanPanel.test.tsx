// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSessionState, AgentPlanStep, PairedClientRecord } from '@intra/runtime';
import { AgentPlanPanel } from './AgentPlanPanel';
import { PreviewMonitor, PreviewTasks } from './ActionPreview';

const base: AgentSessionState = {
  actor: 'Intra AI', sessionId: 's', goal: '', status: 'idle', takeoverActive: false, messages: [], steps: [],
};
function step(id: string, extra: Partial<AgentPlanStep> = {}): AgentPlanStep {
  return { id, title: 'Step ' + id, action: 'observe', status: 'done',
    timestamp: new Date(1700000000000 + Number(id) * 1000).toISOString(), ...extra };
}
const client = (id: string): PairedClientRecord => ({
  clientId: id, label: 'Cursor', pairedAt: '', scopes: ['browser_actions'], tokenPreview: '',
  task: { taskId: 'same', status: 'ready', tabId: 'tab_' + id },
});

describe('Action collaboration panel', () => {
  let host: HTMLDivElement;
  let root: Root;
  const actions = {
    onTakeOver: vi.fn(), onResume: vi.fn(), onStop: vi.fn(), onClear: vi.fn(), onRewind: vi.fn(),
    onOpenApproval: vi.fn(),
  };
  const all = (selector: string) => [...host.querySelectorAll<HTMLElement>(selector)];
  const click = (selector: string, index = 0) => act(() => all(selector)[index]!.click());
  const render = (state: Partial<AgentSessionState>, clients: PairedClientRecord[] = []) =>
    act(() => root.render(<AgentPlanPanel session={{ ...base, ...state }} pairedClients={clients} {...actions} />));
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('starts cleanly from the empty state without demo buttons', () => {
    render({});
    expect(all('.act-card')).toHaveLength(0);
    expect(all('.act-empty')).toHaveLength(1);
    expect(all('.act-start button')).toHaveLength(0);
    expect(actions.onRewind).not.toHaveBeenCalled();
  });

  it('does not confuse freeze or resume with a new read request', () => {
    act(() => root.render(<AgentPlanPanel session={base} {...actions} activityFeed={[{
      id: 'restore', timestamp: new Date().toISOString(), clientLabel: 'Host User', requestId: 'kill_switch',
      phase: 'blocked_or_cancelled', status: 'done', reason: 'resumed', title: '', detail: '',
    }]} />));
    expect(all('.act-card')).toHaveLength(0);
    expect(all('.act-empty')).toHaveLength(1);
  });

  it('opens approval review without authorizing a pending read', () => {
    act(() => root.render(<AgentPlanPanel session={base} {...actions} activityFeed={[{
      id: 'pending', timestamp: new Date().toISOString(), clientLabel: 'Cursor', requestId: '1',
      principalId: 'one', phase: 'awaiting_approval', status: 'active', title: '', detail: '',
    }]} />));
    click('.act-review');
    expect(actions.onOpenApproval).toHaveBeenCalledOnce();
    expect(actions.onResume).not.toHaveBeenCalled();
    expect(all('.act-rewind')).toHaveLength(0);
  });

  it('uses a single expanded task and preserves explicit collapse through updates', () => {
    const state = { steps: [step('1', {taskId: 'a', taskGoal: 'First'}), step('2', {taskId: 'b', taskGoal: 'Second'})] };
    render(state);
    expect(all('.act-card')).toHaveLength(2);
    click('.act-summary');
    expect(all('.act-card[data-open=true] .act-title')[0]?.textContent).toContain('First');
    click('.act-heading button');
    render({ steps: [...state.steps, step('3', {taskId: 'b'})] });
    expect(all('.act-steps')).toHaveLength(0);
    click('.act-heading button');
    expect(all('.act-steps')).toHaveLength(1);
  });

  it('keeps rewind markers in the parent task and supports closing the retry log without replay', () => {
    const steps = [step('1', {taskId: 'a'}), step('2', {taskId: 'a', parentId: '1', status: 'failed'}),
      step('3', {parentId: '1', action: 'navigate'})];
    render({steps, headStepId: '3'});
    expect(all('.act-card')).toHaveLength(1);
    click('.act-retry');
    expect(all('[role=dialog]')[0]?.textContent).toContain('Step 2');
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape'})); });
    expect(all('.act-log')).toHaveLength(0);
    expect(actions.onRewind).not.toHaveBeenCalled();
    click('.act-rewind');
    expect(actions.onRewind).toHaveBeenCalledWith('1');

  });

  it('isolates assigned tasks by client ID, including a client that has not started', () => {
    render({steps: [step('1', { principalId: 'one', browserTaskId: 'same', actor: 'Cursor' })]},
      [client('one'),client('two')]);
    expect(all('.act-card')).toHaveLength(2);
    click('.act-summary');
    expect(all('.act-rewind')).toHaveLength(0);
    expect(all('.act-retry')).toHaveLength(0);
  });

  it('does not expose a rewind while an action requires manual handoff', () => {
    render({status: 'paused_human', pauseReason: 'Human approval needed',
      steps: [step('1'), step('2', {status: 'paused_human', humanOnly: 'protected'})]});
    expect(all('.act-rewind')).toHaveLength(0);
    click('.plan-pause-banner .intra-btn--ghost');
    expect(actions.onStop).toHaveBeenCalledOnce();
    expect(actions.onResume).not.toHaveBeenCalled();
  });

  it('covers task switching, retry menu, completion and exit without changing live tasks', () => {
    const onExit = vi.fn(), onToggle = vi.fn();
    function preview(done: boolean) {
      act(() => root.render(<><PreviewMonitor done={done} onToggle={onToggle} onExit={onExit} />
        <PreviewTasks done={done} /></>));
    }
    preview(false);
    expect(all('.act-steps [data-state=live]')).toHaveLength(2);
    click('.act-more');
    click('.act-menu button');
    expect(all('.act-log time')).toHaveLength(2);
    click('.act-log button');
    click('.act-title', 1);
    expect(all('.act-steps li')).toHaveLength(5);
    click('.act-title', 2);
    expect(all('.act-steps [data-state=todo]')).toHaveLength(3);
    click('.act-title');
    click('.act-sample footer button');
    expect(onToggle).toHaveBeenCalledOnce();
    preview(true);
    expect(all('.act-steps [data-state=done]')).toHaveLength(7);
    click('.act-sample footer button', 1);
    expect(onExit).toHaveBeenCalledOnce();
  });
});
