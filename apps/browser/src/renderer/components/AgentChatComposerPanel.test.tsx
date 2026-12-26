// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentPlanStep, AgentSessionState } from '@intra/runtime';
import { AgentChatComposerPanel, type AgentChatComposerPanelProps } from './AgentChatComposerPanel';

const timestamp = '2026-01-01T00:00:00Z';
const idle: AgentSessionState = {
  actor: 'Intra AI', sessionId: 'one', goal: '', status: 'idle',
  takeoverActive: false, messages: [], steps: [],
};
const turn: AgentSessionState = {
  ...idle, status: 'running', messages: [{ id: 'u', timestamp, role: 'user', text: 'Find the issue' }],
};
const read: AgentPlanStep = { id: 'r', timestamp, action: 'read', title: 'Check record', status: 'running' };
const tab = { id: 'a', documentVersion: 'd1', title: 'Sample', url: 'https://example.test',
  sanitizedUrl: 'https://example.test', isNewTab: false, isLoading: false, canGoBack: false,
  canGoForward: false, selectedForTask: false };
const request = { requestId: 'a', clientLabel: 'Example', pageTitle: 'One', reason: 'Review' };

describe('Chat panel', () => {
  let root: Root;
  let host: HTMLDivElement;
  const callbacks = {
    onSelectModel: vi.fn(), onSend: vi.fn(), onStop: vi.fn(), onResume: vi.fn(), onClear: vi.fn(),
    onTakeOver: vi.fn(), onReviewReadRequest: vi.fn(), onRejectReadRequest: vi.fn(), onResumeAccess: vi.fn(),
  };
  const render = (session = idle, overrides: Partial<AgentChatComposerPanelProps> = {}) =>
    act(() => root.render(<AgentChatComposerPanel session={session} frozen={false}
      models={[{ id: 'fixture', name: 'Local' }, { id: 'model', name: 'Remote' }]} selectedModelId="fixture"
      activeTab={tab} tabs={[tab]} {...callbacks} {...overrides} />));
  const find = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!;
  const click = (selector: string) => act(() => find(selector).click());
  const input = (text: string, selector = 'textarea') => act(() => {
    const field = document.querySelector<HTMLInputElement>(selector)!;
    const proto = field.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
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

  it('attaches a tab and routes the draft only on send', () => {
    render();
    click('[data-uistack-plus]');
    click('.chat-plus [data-choice="current"]');
    expect(find('.intra-attach-chip').textContent).toContain('Sample');
    input('Inspect');
    expect(callbacks.onSend).not.toHaveBeenCalled();
    click('.uistack-send-btn');
    expect(callbacks.onSend).toHaveBeenCalledWith('Inspect', expect.objectContaining({ targetTabId: 'a' }));
  });

  it('keeps model selection available from the context menu', () => {
    render();
    click('[data-uistack-plus]');
    click('.chat-plus [data-choice="model"]');
    click('.chat-model [data-choice="providers"]');
    click('.chat-model [data-choice="model"]');
    expect(callbacks.onSelectModel).toHaveBeenCalledWith('model');
  });

  it('archives a conversation in memory and filters history by title', () => {
    render({ ...turn, status: 'completed' });
    click('[data-uistack-plus]');
    click('.chat-plus [data-choice="new-chat"]');
    expect(callbacks.onClear).toHaveBeenCalledOnce();
    render({ ...idle, sessionId: 'two' });
    click('[data-uistack-plus]');
    click('.chat-plus [data-choice="chats"]');
    input('unrelated', '.chat-history input');
    expect(find('.chat-history [data-choice^=arch_]')).toBeNull();
    input('issue', '.chat-history input');
    click('.chat-history [data-choice^=arch_]');
    expect(find('.uistack-msg-user-bubble').textContent).toBe('Find the issue');
    click('.uistack-archive-return');
    expect(find('.uistack-chat-empty')).toBeTruthy();
  });

  it('separates thinking, live browser steps and streaming text', () => {
    render(turn);
    expect(find('[data-glyph=Think]')).toBeTruthy();
    render({ ...turn, steps: [read] });
    click('.chat-live button');
    expect(callbacks.onTakeOver).toHaveBeenCalledOnce();
    expect(find('[data-glyph=Busy]')).toBeTruthy();
    render({ ...turn, streamingReply: { text: 'Partial result', reasoning: '', startedAt: timestamp } });
    expect(find('.is-streaming').textContent).toContain('Partial result');
    expect(find('.chat-live')).toBeNull();
  });

  it('queues follow-ups exactly once after a successful turn', () => {
    render(turn);
    input('Next');
    click('.uistack-queue-btn');
    expect(find('.intra-queue-card').textContent).toContain('Next');
    expect(callbacks.onSend).not.toHaveBeenCalled();
    render({ ...turn, status: 'completed' });
    render({ ...turn, status: 'completed' });
    expect(callbacks.onSend).toHaveBeenCalledTimes(1);
    expect(find('.intra-queue-card')).toBeNull();
  });

  it('pauses queued work after navigation and waits for explicit confirmation', () => {
    render(turn);
    input('Later');
    click('.uistack-queue-btn');
    render({ ...turn, status: 'completed' }, { activeTab: { ...tab, documentVersion: 'd2' } });
    expect(callbacks.onSend).not.toHaveBeenCalled();
    click('.intra-queue-resume');
    expect(callbacks.onSend).toHaveBeenCalledOnce();
  });

  it('routes review and rejection to the selected request without granting access', () => {
    render(idle, { pendingReadRequests: [request, { ...request, requestId: 'b', pageTitle: 'Two' }] });
    expect(find('textarea').disabled).toBe(true);
    click('.chat-pages button:last-child');
    expect(find('.chat-box').textContent).toContain('Two');
    click('.chat-buttons button:last-child');
    expect(callbacks.onReviewReadRequest).toHaveBeenCalledWith('b');
    click('.chat-buttons button:first-child');
    expect(callbacks.onRejectReadRequest).toHaveBeenCalledWith('b');
    expect(callbacks.onSend).not.toHaveBeenCalled();
  });

  it('does not auto-send queued work when a review interrupts completion', () => {
    render(turn);
    input('Follow up');
    click('.uistack-queue-btn');
    render({ ...turn, status: 'completed' }, { pendingReadRequests: [request] });
    render({ ...turn, status: 'completed' }, { denial: { client: 'Example', fields: 8 } });
    expect(host.textContent).toContain('0 / 8');
    expect(callbacks.onSend).not.toHaveBeenCalled();
    expect(find('.intra-queue-resume')).toBeTruthy();
  });

  it('does not dispatch queued follow-ups on a failed or blocked turn', () => {
    render(turn);
    input('Only after success');
    click('.uistack-queue-btn');
    render({ ...turn, status: 'completed', steps: [{ ...read, status: 'blocked' }] });
    expect(callbacks.onSend).not.toHaveBeenCalled();
    expect(find('.intra-queue-resume')).toBeTruthy();
  });

  it('preserves drafts while access is frozen without resending', () => {
    render();
    input('Draft');
    render(idle, { frozen: true });
    click('.uistack-send-btn');
    click('.chat-primary');
    expect(callbacks.onResumeAccess).toHaveBeenCalledOnce();
    render();
    expect(find('textarea').value).toBe('Draft');
    expect(callbacks.onSend).not.toHaveBeenCalled();
  });

  it('requires deliberate handback and offers editing after a stop', () => {
    render({ ...turn, status: 'paused_human', takeoverActive: true, steps: [{ ...read, status: 'paused_human', checkpointStale: true }] });
    expect(find('[data-glyph=Refresh]')).toBeTruthy();
    expect(find('textarea').disabled).toBe(true);
    click('.chat-buttons button:first-child');
    expect(callbacks.onStop).toHaveBeenCalledOnce();
    expect(callbacks.onResume).not.toHaveBeenCalled();
    render({ ...turn, status: 'stopped' });
    click('.chat-box button');
    expect(find('textarea').value).toBe('Find the issue');
    expect(callbacks.onSend).not.toHaveBeenCalled();
  });

  it('keeps external steps out of chat and masks local sample paths', () => {
    render({ ...turn, status: 'completed', steps: [
      { ...read, action: 'navigate', title: 'Open file:///private/test', status: 'done' },
      { ...read, id: 'external', principalId: 'sdk', title: 'External only' },
    ] });
    expect(host.textContent).not.toMatch(/private|External only/);
    expect(find('.intra-th-tools__head').getAttribute('aria-expanded')).toBe('false');
  });

  it('provides a recovery draft on failure without retrying a protected operation', () => {
    render({ ...turn, status: 'completed', steps: [{ ...read, status: 'failed' }] });
    click('.chat-buttons button:last-child');
    expect(find('textarea').value).toBeTruthy();
    render({ ...turn, status: 'completed', steps: [{ ...read, status: 'failed', humanOnly: 'protected' }] });
    expect(find('.chat-buttons')).toBeNull();
    expect(callbacks.onSend).not.toHaveBeenCalled();
  });
});
