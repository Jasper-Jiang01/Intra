import { fixtureTabGrant } from './fixture-tab-grant.ts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OfflineFixtureBrowserEngine } from '@intra/browser-engine';
import { PermissionGateway } from '@intra/permissions';
import { SafeBrowserAgentController } from '@intra/runtime';

const url = 'https://example.test/demo';
const reply = (type: string) => JSON.stringify({ nextAction: { type, url }, reply: 'OK' });

function fixture(isFrozen = () => false) {
  const engine = new OfflineFixtureBrowserEngine();
  for (const tab of ['a', 'b']) {
    engine.registerPage({
      sourceId: tab,
      documentVersion: 'doc_v1',
      url,
      html: `<html><title>Page ${tab}</title><body>
        <p>Report ${tab}</p><button type="button">Expand Trace</button>
        <textarea aria-label="draft"></textarea><button type="button">Delete Issue</button>
      </body></html>`,
    });
  }
  const session = new SafeBrowserAgentController({
    permissions: new PermissionGateway(),
    getBrowserEngine: () => engine,
    isFrozen,
    resolveStarterErrorUrl: () => url,
  });
  return { engine, session };
}

// Release a single in-flight operation explicitly. No real network or timer races.
function hold<A extends unknown[], R>(fn: (...args: A) => Promise<R>) {
  let release!: () => void;
  let enter!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  const started = new Promise<void>((resolve) => { enter = resolve; });
  const run = async (...args: A) => {
    enter();
    await waiting;
    return fn(...args);
  };
  return { run, started, release };
}

describe('agent session ownership across asynchronous boundaries', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('measures each Chat action independently of previous turns and idle time', async () => {
    vi.useFakeTimers();
    const { session, engine } = fixture();
    await session.runChatGoal('查看当前网页', 'a');
    await vi.advanceTimersByTimeAsync(15_000);
    const scroll = hold(engine.scrollPage.bind(engine));
    engine.scrollPage = scroll.run;
    const run = session.runChatGoal('向下滚动', 'a');
    await scroll.started;
    expect(session.getState().steps.at(-1)?.elapsedMs).toBeUndefined();
    await vi.advanceTimersByTimeAsync(420);
    scroll.release();
    const result = await run;
    expect(result.steps.find(s => s.action === 'scroll')?.elapsedMs).toBe(420);
  });

  it('disables steering on scripted runs and stops on freeze between steps', async () => {
    vi.useFakeTimers();
    let frozen = false;
    const { session, engine } = fixture(() => frozen);
    const demo = session.runMultiAgentDemo('a');
    await vi.advanceTimersByTimeAsync(100);
    const before = session.getState();
    expect(before.canSteer).toBe(false);
    expect(session.steer('do not write')).toEqual(before);
    frozen = true;
    await vi.runAllTimersAsync();
    expect((await demo).status).toBe('stopped');
    frozen = false;
    expect((await session.runChatGoal('查看当前网页', 'a')).status).toBe('completed');
    expect(engine.actionHistory.map((a) => a.type)).toEqual(['navigate']);
  });

  it.each(['clearChat', 'stopSession', 'supersede'] as const)(
    'does not restart a delayed demo after %s and a new read-only request',
    async (interrupt) => {
      vi.useFakeTimers();
      const { engine, session } = fixture();
      const demo = session.runMultiAgentDemo('a');
      await vi.advanceTimersByTimeAsync(200);
      expect(engine.actionHistory.map((action) => action.type)).toEqual(['navigate']);
      if (interrupt !== 'supersede') session[interrupt]();
      const next = await session.runChatGoal('查看乙页', 'b', { readOnly: true });
      await vi.runAllTimersAsync();
      await demo;
      expect(engine.actionHistory.map((action) => action.type)).toEqual(['navigate']);
      expect(session.getState()).toEqual(next);
      expect(next.activeTabId).toBe('b');
      expect(next.goal).toBe('查看乙页');
      expect(next.status).toBe('completed');
    },
  );

  it.each(['offline', 'provider B'])('stops an in-flight model turn when switching to %s', async (mode) => {
    const { session, engine } = fixture();
    const first = hold(async () => reply('observe'));
    const second = vi.fn(async (_system: string, _prompt: string) => reply('done'));
    const observe = vi.spyOn(engine, 'observePage');
    session.setCallLlmChat(first.run, 'provider A');
    const task = session.runChatGoal('旧目标', 'a');
    await first.started;
    session.setCallLlmChat(mode === 'offline' ? undefined : second, mode);
    first.release();
    await task;
    expect(session.getState().status).toBe('stopped');
    expect(session.getState().messages.at(-1)?.text).not.toContain('callLlmChat');
    expect(observe).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
    const next = await session.runChatGoal('新目标', 'b');
    expect(next.status).toBe('completed');
    if (mode === 'provider B') {
      expect(second).toHaveBeenCalledOnce();
      expect(second.mock.calls[0]?.[1]).not.toContain('旧目标');
    } else {
      expect(next.messages.at(-1)?.text).toContain('Page b');
    }
  });

  it.each(['stopSession', 'clearChat'] as const)(
    'drops delayed navigation, follow-up observation and trace after %s',
    async (interrupt) => {
      const { session, engine } = fixture();
      const nav = hold(engine.navigateControlled.bind(engine));
      engine.navigateControlled = nav.run;
      const observe = vi.spyOn(engine, 'observePage');
      session.setCallLlmChat(async () => reply('navigate'));
      const task = session.runChatGoal('打开页面', 'a');
      await nav.started;
      const stopped = session[interrupt]();
      nav.release();
      await task;
      expect(observe).not.toHaveBeenCalled();
      expect(session.getState()).toEqual(stopped);
      expect(session.getExecutionTrace()).toEqual([]);
    },
  );

  it('drops a delayed observation when the next provider already has a new task', async () => {
    const { session, engine } = fixture();
    const observation = hold(engine.observePage.bind(engine));
    engine.observePage = observation.run;
    session.setCallLlmChat(async () => reply('observe'), 'provider A');
    const task = session.runChatGoal('旧目标', 'a');
    await observation.started;
    const nextModel = vi.fn(async (_system: string, _prompt: string) => reply('done'));
    session.setCallLlmChat(nextModel, 'provider B');
    const next = await session.runChatGoal('新目标', 'b');
    const trace = session.getExecutionTrace();
    observation.release();
    await task;
    expect(nextModel).toHaveBeenCalledOnce();
    expect(nextModel.mock.calls[0]?.[1]).not.toContain('旧目标');
    expect(session.getState()).toEqual(next);
    expect(session.getExecutionTrace()).toEqual(trace);
  });

  it('rejects superseded external observations before returning unverified data', async () => {
    const { session, engine } = fixture();
    const observation = hold(engine.observePage.bind(engine));
    engine.observePage = observation.run;
    const grant = fixtureTabGrant(engine, 'client', 'a');
    const task = session.observePage({ id: 'client', type: 'external_agent', ownerUserId: 'local' }, 'a', grant);
    await observation.started;
    const stopped = session.stopSession();
    observation.release();
    await expect(task).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(session.getState()).toEqual(stopped);
  });

  it('does not let an old demo failure stop a newer pending chat', async () => {
    const { session, engine } = fixture();
    const failure = hold(async () => { throw new Error('cancelled navigation'); });
    engine.navigateControlled = failure.run;
    const demo = session.runMultiAgentDemo('a');
    await failure.started;
    session.stopSession();
    const model = hold(async () => reply('done'));
    session.setCallLlmChat(model.run);
    const task = session.runChatGoal('新目标', 'b');
    await model.started;
    failure.release();
    await demo;
    expect(session.getState().status).toBe('running');
    model.release();
    expect((await task).status).toBe('completed');
  });

  it.each(['向下滚动', '点击 @1', '填写 @2 草稿'])('drops stale local responses for %s', async (goal) => {
    const { session, engine } = fixture();
    await session.runChatGoal('查看页面', 'a');
    const scroll = hold(engine.scrollPage.bind(engine));
    const click = hold(engine.clickRef.bind(engine));
    const fill = hold(engine.fillRef.bind(engine));
    engine.scrollPage = scroll.run;
    engine.clickRef = click.run;
    engine.fillRef = fill.run;
    const action = goal.startsWith('点击') ? click : goal.startsWith('填写') ? fill : scroll;
    const task = session.runChatGoal(goal, 'a');
    await action.started;
    session.clearChat();
    const next = await session.runChatGoal('仅查看乙页', 'b', { readOnly: true });
    action.release();
    await task;
    expect(session.getState()).toEqual(next);
  });

  it.each(['local', 'model'])('settles interrupted %s observations across repeated takeovers', async (mode) => {
    const { session, engine } = fixture();
    const observe = engine.observePage.bind(engine);
    if (mode === 'model') {
      let turns = 0;
      session.setCallLlmChat(async () => reply(++turns <= 3 ? 'observe' : 'done'));
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const pending = hold(observe);
      engine.observePage = pending.run;
      const task = attempt === 0
        ? session.runChatGoal('查看网页', 'a')
        : session.resumeAndContinue();
      await pending.started;
      session.takeOver();
      pending.release();
      const paused = await task;
      expect(paused.status).toBe('paused_human');
      expect(paused.steps.some((step) => step.status === 'running')).toBe(false);
      expect(paused.steps.filter((step) => step.status === 'interrupted')).toHaveLength(attempt + 1);
      expect(paused.steps.some((step) => step.status === 'blocked')).toBe(false);
      expect(paused.messages.at(-1)?.text).not.toContain('Human user has taken over');
    }
    const resumed = await session.resumeAndContinue();
    expect(resumed.status).toBe('completed');
    expect(resumed.steps.some((step) => step.status === 'running')).toBe(false);
    expect(resumed.messages.filter((m) => m.role === 'user')).toHaveLength(1);
    expect(resumed.messages.at(-1)?.text).toContain(mode === 'local' ? 'Page a' : 'OK');
  });
});
