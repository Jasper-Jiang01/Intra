import { fixtureTabGrant } from './fixture-tab-grant.ts';
import { describe, expect, it, vi } from 'vitest';
import { OfflineFixtureBrowserEngine } from '@intra/browser-engine';
import { PermissionGateway, type Principal } from '@intra/permissions';
import { SafeBrowserAgentController, type AgentSessionState } from '@intra/runtime';
import { actionFocusKey } from '../../apps/browser/src/renderer/lib/action-focus.ts';

const client: Principal = {
  type: 'external_agent', id: 'client-42', label: 'Codex', ownerUserId: 'user_local',
};

function fixture(callLlmStructured?: ConstructorParameters<typeof SafeBrowserAgentController>[0]['callLlmStructured']) {
  const engine = new OfflineFixtureBrowserEngine();
  for (const tab of ['a', 'b']) {
    engine.registerPage({
      sourceId: tab, url: 'https://example.test/issues/42', documentVersion: 'v1',
      html: '<title>Issue 42</title><button>Details</button><textarea></textarea><button>Delete issue</button>',
    });
  }
  const updates: AgentSessionState[] = [];
  const controller = new SafeBrowserAgentController({
    permissions: new PermissionGateway(), getBrowserEngine: () => engine,
    isFrozen: () => false, onStateChanged: (state) => updates.push(state), callLlmStructured,
  });
  return { engine, controller, updates };
}

describe('Chat and paired agents share Action', () => {
  it('opens on task planning, keeps conversation in Chat, and follows actual tools for any prompt', async () => {
    let calls = 0;
    const { controller, updates } = fixture(async () => {
      calls++;
      if (calls === 3 || calls === 5) {
        return { content: '', toolCalls: [{ name: 'browser_observe', id: 'c', arguments: '{}' }] };
      }
      return { content: 'OK', toolCalls: [] };
    });
    await controller.runChatGoal('How do I fix an issue?', 'a');
    await controller.runChatGoal('什么是 issue？', 'a');
    expect(updates.some(actionFocusKey)).toBe(false);
    updates.length = 0;
    const goal = '帮我修复 issue #42';
    const state = await controller.runChatGoal(goal, 'a');
    const focused = updates.filter(actionFocusKey);
    expect(focused[0]?.steps.at(-1)).toMatchObject({ action: 'reply', taskGoal: goal });
    expect(new Set(focused.map(actionFocusKey)).size).toBe(1);
    expect(state.steps.at(-1)?.taskGoal).toBe(goal);
    expect(actionFocusKey(state)).toBeUndefined();
    updates.length = 0;
    await controller.runChatGoal('What do you see?', 'a');
    expect(updates.find(actionFocusKey)?.steps.at(-1)).toMatchObject({ action: 'observe', tabId: 'a' });
  });

  it('asks for the missing page in local mode without simulating a fix', async () => {
    const updates: AgentSessionState[] = [];
    const engine = new OfflineFixtureBrowserEngine();
    const controller = new SafeBrowserAgentController({
      permissions: new PermissionGateway(), getBrowserEngine: () => engine,
      isFrozen: () => false, onStateChanged: (state) => updates.push(state),
    });
    const state = await controller.runChatGoal('帮我修复某个 issue');
    expect(updates.some(actionFocusKey)).toBe(true);
    expect(state.steps.at(-1)?.title).toContain('链接');
    expect(engine.actionHistory).toEqual([]);
  });

  it('publishes running and settled states for standalone MCP actions and preserves human locks', async () => {
    const { controller, updates, engine } = fixture();
    const grant = fixtureTabGrant(engine, client.id, 'b');
    await controller.runChatGoal('查看页面', 'a');
    updates.length = 0;
    const snap = await controller.observePage(client, 'b', grant);
    const fp = snap.stateFingerprint;
    await controller.scroll(client, 'down', 100, 'b', grant);
    await controller.fill(client, '@2', 'draft', fp, 'b', grant);
    await controller.click(client, '@1', fp, 'b', grant);
    const live = updates.filter((s) => s.steps.at(-1)?.status === 'running');
    expect(live.map((s) => s.steps.at(-1)?.action)).toEqual(['observe', 'scroll', 'fill', 'click']);
    for (const state of live) {
      expect(actionFocusKey(state)).toBeUndefined();
      expect(state).toMatchObject({ actor: 'Codex', status: 'running', activeTabId: 'b' });
      expect(state.steps.at(-1)?.principalId).toBe(client.id);
      expect(state.steps.at(-1)?.taskGoal).toBeUndefined();
    }
    expect(updates.at(-1)?.status).toBe('completed');
    expect(updates.at(-1)?.activeTabLeases).toBeUndefined();
    const fresh = await controller.observePage(client, 'b', grant);
    const locked = await controller.click(client, '@3', fresh.stateFingerprint, 'b', grant);
    expect(locked.code).toBe('REF_LOCKED_HUMAN_ONLY');
    expect(controller.getState().steps.at(-1)).toMatchObject({ status: 'paused_human', browserTaskId: grant.taskId });
    expect(controller.getState().takeoverActive).toBe(false);
    expect(actionFocusKey(controller.getState())).toBeUndefined();
    expect(() => grant.assertCurrent()).toThrowError(/hand back/);
  });

  it('does not attach external work to an in-flight Chat task or end it early', async () => {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => { release = resolve; });
    const { controller, engine } = fixture(async () => {
      await wait;
      return { content: 'OK', toolCalls: [] };
    });
    const grant = fixtureTabGrant(engine, client.id, 'b');
    const chat = controller.runChatGoal('Fix issue #42');
    await controller.observePage(client, 'b', grant);
    const current = controller.getState();
    expect(current.status).toBe('running');
    expect(current.steps.at(-1)?.taskId).toBeUndefined();
    release();
    expect((await chat).status).toBe('completed');
  });

  it('settles failed external actions even if the engine throws', async () => {
    const { engine, controller } = fixture();
    vi.spyOn(engine, 'scrollPage').mockRejectedValueOnce(new Error('closed'));
    await expect(controller.scroll(client, 'down', 100, 'a', fixtureTabGrant(engine, client.id, 'a'))).rejects.toThrow('closed');
    expect(controller.getState().status).toBe('stopped');
    expect(controller.getState().steps.at(-1)?.status).toBe('failed');
  });
});
