// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccessControlStateView, BrowserTabInfo } from '../../shared/ipc-types.ts';
import { ControlReviewCard } from './ControlReviewCard';
import { BrowserTaskSpaces } from './BrowserTaskSpaces';
import { AgentPlanPanel } from './AgentPlanPanel';
import { ApprovalPreviewDrawer } from './ApprovalPreviewDrawer';
import { ToolSettings } from './settings/AccessSettings';

const tabs = ['first', 'work', 'local'].map((id): BrowserTabInfo => ({
  id, title: 'Page', url: '', sanitizedUrl: id === 'local' ? 'file:///tmp/page.html' : 'https://example.org/',
  isNewTab: false, documentVersion: 'doc', isLoading: false, canGoBack: false,
  canGoForward: false, selectedForTask: false,
}));
const state: AccessControlStateView = {
  pendingPairings: [{ pairingId: 'new', requestedLabel: 'Claude', status: 'pending_user', createdAt: '' }],
  pairedClients: [{ clientId: 'old', label: 'Cursor', tokenPreview: 'preview',
    pairedAt: '', scopes: ['read_airlock', 'browser_actions'], assignedTabId: 'first' }],
  activePreview: null, deliveryAudits: [], waitingRequests: [], lockedRequests: [],
  pairClaudeCmd: '', pairCursorCmd: '',
};

describe('Agent access in the desktop renderer', () => {
  let host: HTMLDivElement;
  let root: Root;
  const simulatePolicy = vi.fn().mockResolvedValue({
    decision: 'deny', allowedBy: ['allow-work'], deniedBy: ['deny-account'],
  });
  const assignClientTab = vi.fn().mockResolvedValue(true);
  const confirmPairing = vi.fn().mockResolvedValue({ approved: true, tabAssigned: true });
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('intra', { accessControl: { assignClientTab, confirmPairing, simulatePolicy } });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('requires model configuration and scopes the review result to its original document', async () => {
    const configure = vi.fn();
    const reviewControls = vi.fn().mockResolvedValue({ stage: 'confirmed' });
    vi.stubGlobal('intra', { agentSession: { reviewControls } });
    const render = (key: boolean, frozen: boolean, version: string) => act(() => root.render(
      <ControlReviewCard tab={{ ...tabs[0]!, documentVersion: version }} frozen={frozen} onConfigure={configure}
        settings={{ mode: 'byok', baseUrl: 'https://model.invalid', modelId: 'sample', hasApiKey: key,
          ipcSocketPath: '', pairClaudeCmd: '', pairCursorCmd: '' }}
        session={{ actor: 'Intra AI', sessionId: 's', goal: '', status: 'completed', takeoverActive: false,
          messages: [], steps: [], controlReview: { tabId: 'first', documentVersion: 'old', stage: 'confirmed',
            focus: 'protected', count: 2 } }} />,
    ));
    render(false, false, 'doc');
    expect(host.querySelector('[data-action="review-controls"]')).toBeNull();
    act(() => host.querySelector('button')!.click());
    expect(configure).toHaveBeenCalledOnce();
    render(true, true, 'doc');
    expect(host.querySelector('button')!.disabled).toBe(true);
    expect(host.querySelector('[data-review="confirmed"]')).toBeNull();
    render(true, false, 'doc');
    await act(async () => host.querySelector('button')!.click());
    expect(reviewControls).toHaveBeenCalledWith('first', 'doc');
    render(true, false, 'old');
    expect(host.querySelector('[data-review="confirmed"]')).not.toBeNull();
  });

  async function select(value: string) {
    const picker = host.querySelector('select')!;
    await act(async () => {
      picker.value = value;
      picker.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }

  it('keeps an in-flight initial preview through unrelated state broadcasts', async () => {
    let complete!: (preview: unknown) => void;
    const preparePreview = vi.fn(() => new Promise((resolve) => { complete = resolve; }));
    vi.stubGlobal('intra', { accessControl: { preparePreview } });
    const render = () => act(() => root.render(<ApprovalPreviewDrawer state={{
      ...state, pendingPairings: [], waitingRequests: [{
        requestId: 'req', principalId: 'old', clientLabel: 'Cursor', purpose: 'Read', requestedFields: [],
        status: 'waiting_user', createdAt: '', updatedAt: '',
      }],
    }} tabs={[...tabs]} activeTabId="first" />));
    render();
    render();
    expect(preparePreview).toHaveBeenCalledTimes(1);
    await act(async () => complete({
      requestId: 'req', tabId: 'first', extractionError: { code: 'MISSING_IDENTITY_ANCHOR' },
      availableFields: [], selectedFieldKeys: [],
    }));
    expect(host.querySelector('[data-action="extract-landmark"]')).not.toBeNull();
    expect(host.querySelector<HTMLButtonElement>('[data-action="approve-once"]')?.disabled).toBe(true);
  });

  it('requires a deliberate selection and confirms the exact offer for same-label clients', async () => {
    const transferTask = vi.fn().mockResolvedValue(true);
    vi.stubGlobal('intra', { accessControl: { transferTask } });
    const base = state.pairedClients[0]!;
    const render = (frozen: boolean) => act(() => root.render(<BrowserTaskSpaces clients={[
      { ...base, task: { taskId: 'taskA', tabId: 'first', status: 'ready', handoff: {
        handoffId: 'offer', workflowId: 'taskA', nextTask: 'verify', stage: 'offered', previousSteps: [],
      } } },
      { ...base, clientId: 'taken', assignedTabId: 'work' },
      { ...base, clientId: 'reader', assignedTabId: undefined, scopes: ['read_airlock'] },
      { ...base, clientId: 'other', assignedTabId: undefined, scopes: ['browser_actions', 'page_content'] },
    ]} frozen={frozen} onFollow={vi.fn()} />));
    render(false);
    const button = () => host.querySelector<HTMLButtonElement>('[data-action="transfer"]')!;
    expect(button().disabled).toBe(true);
    expect([...host.querySelectorAll('option')].map((o) => o.value)).toEqual(['', 'other']);
    await select('other');
    expect(host.querySelector('.intra-field__hint')?.textContent).toMatch(/正文|page content/);
    expect(transferTask).not.toHaveBeenCalled();
    render(true);
    expect(button().disabled).toBe(true);
    render(false);
    await act(async () => button().click());
    expect(transferTask).toHaveBeenCalledWith('old', 'taskA', 'offer', 'other');
  });

  it('defaults to approval only, excludes taken/local tabs and keeps body permission independent', async () => {
    act(() => root.render(<ApprovalPreviewDrawer state={state} tabs={tabs} activeTabId="first" />));
    const actions = host.querySelector('input')!;
    expect(actions.checked).toBe(false);
    expect(host.querySelector('select')).toBeNull();
    act(() => actions.click());
    expect([...host.querySelectorAll('option')].map((o) => o.value)).toEqual(['', 'work']);
    await select('work');
    expect(host.querySelectorAll('input')[1].checked).toBe(false);
    await act(async () => host.querySelectorAll('button')[1].click());
    expect(confirmPairing).toHaveBeenCalledWith('new', true, ['read_airlock', 'browser_actions'], 'work');
  });

  it('resets the content and tab choices when actions are unchecked', async () => {
    act(() => root.render(<ApprovalPreviewDrawer state={state} tabs={tabs} activeTabId="work" />));
    const actions = host.querySelector('input')!;
    act(() => actions.click());
    await select('work');
    act(() => host.querySelectorAll('input')[1].click());
    act(() => actions.click());
    act(() => actions.click());
    expect(host.querySelector('select')!.value).toBe('');
    expect(host.querySelectorAll('input')[1].checked).toBe(false);
    act(() => actions.click());
    await act(async () => host.querySelectorAll('button')[1].click());
    expect(confirmPairing).toHaveBeenCalledWith('new', true, ['read_airlock'], undefined);
  });

  it('lets the user switch or remove a binding from the existing access panel', async () => {
    await act(async () => root.render(<ToolSettings state={state} tabs={tabs} settings={null} confirm={vi.fn()} />));
    expect(simulatePolicy).toHaveBeenCalledWith('old', 'first', 'doc');
    expect(host.querySelector('[data-testid="policy-decision"]')?.textContent).toContain('deny-account');
    expect(assignClientTab).not.toHaveBeenCalled();
    expect(host.querySelector('select')!.value).toBe('first');
    await select('work');
    expect(assignClientTab).toHaveBeenCalledWith('old', 'work');
    await select('');
    expect(assignClientTab).toHaveBeenCalledWith('old', null);
  });

  it('filters the actual task card and restores all agents without exposing raw labels', async () => {
    const step = { timestamp: new Date().toISOString(), title: 'private_label', status: 'done' as const };
    const noop = () => {};
    act(() => root.render(<AgentPlanPanel
      session={{ actor: 'Cursor', sessionId: 's', goal: '', status: 'completed', takeoverActive: false, messages: [],
        steps: [
          { ...step, actor: 'Cursor', id: 'a', principalId: 'one', action: 'click', targetRef: '@1' },
          { ...step, actor: 'Cursor', id: 'b', principalId: 'two', action: 'fill', targetRef: '@2' },
        ] }}
      onTakeOver={noop} onResume={noop} onStop={noop} onRewind={noop} onClear={noop}
    />));
    expect(host.textContent).not.toContain('private_label');
    await select('client:one');
    expect(host.textContent).toContain('@1');
    expect(host.textContent).not.toContain('@2');
    await select('');
    expect(host.textContent).toContain('@2');
  });
});
