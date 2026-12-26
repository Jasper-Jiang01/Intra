import { describe, expect, it, vi } from 'vitest';
import { OfflineFixtureBrowserEngine } from '@intra/browser-engine';
import { FixtureModelAdapter } from '@intra/models';
import { PermissionGateway, DeclarativePolicyEngine } from '@intra/permissions';
import { LocalIpcServer, TaskService } from '@intra/runtime';

async function setup(policyEngine = new DeclarativePolicyEngine()) {
  const browserEngine = new OfflineFixtureBrowserEngine();
  for (const sourceId of ['front', 'work', 'local']) {
    browserEngine.registerPage({
      sourceId,
      url: sourceId === 'local' ? 'file:///tmp/local.html' : 'https://example.org/' + sourceId,
      html: '<main>PRIVATE_' + sourceId + '<input type="text" aria-label="draft"><button type="button">Next</button></main>',
      documentVersion: 'v1',
    });
  }
  const server = new LocalIpcServer({
    service: new TaskService({
      browserEngine, permissions: new PermissionGateway({ policyEngine }), modelAdapter: new FixtureModelAdapter(),
    }),
    socketPath: '/tmp/intra-tab-grant-unused.sock',
    requireAuthToken: true,
  });
  const { broker } = server;
  async function pair() {
    const req = await broker.requestPairing({ clientLabel: 'Cursor' });
    const result = broker.confirmPairing(req.pairingId, true, undefined, {
      scopes: ['read_airlock', 'browser_actions', 'page_content'],
    });
    const id = result.clientId!;
    const call = async (method: string, params: Record<string, unknown> = {}) => {
      const raw = await server.handleRawJsonLine(JSON.stringify({
        id: 'req', method, authToken: result.token, params,
        principal: { id: 'spoofed', label: 'Cursor' },
      }));
      return JSON.parse(raw);
    };
    return { id, call };
  }
  return { broker, browserEngine, server, first: await pair(), second: await pair() };
}

describe('Explicit per-client tab grants', () => {
  it('simulates exact principal and URL deny overrides without assigning or reading', async () => {
    const engine = new DeclarativePolicyEngine();
    const { broker, first, second, browserEngine } = await setup(engine);
    engine.addRule({ id: 'tab', effect: 'allow', resourceUriPrefixes: ['browser://work'] });
    engine.addRule({ id: 'url', effect: 'deny', principalIds: [first.id],
      actions: ['resource:read'], resourceUriPrefixes: ['https://example.org/'] });
    expect(broker.simulatePolicy(first.id, 'work', 'v1')).toEqual({
      decision: 'deny', deniedBy: ['url'], allowedBy: ['tab'],
    });
    expect(broker.simulatePolicy(second.id, 'work', 'v1')?.decision).toBe('allow');
    expect(broker.simulatePolicy(second.id, 'front', 'v1')?.decision).toBe('abstain');
    expect(broker.simulatePolicy(first.id, 'work', 'stale')).toBeNull();
    expect(broker.simulatePolicy('Cursor', 'work', 'v1')).toBeNull();
    expect(broker.listActiveRequests()).toEqual([]);
    expect(browserEngine.actionHistory).toEqual([]);
    expect(broker.listPairedClients().every(c => !c.task)).toBe(true);
    expect((await first.call('ac:simulatePolicy', { tabId: 'work' })).ok).toBe(false);
  });

  it('requires a trusted assignment for all five methods, even with page_content', async () => {
    const { first, second, broker, browserEngine } = await setup();
    const methods = ['observePage', 'navigate', 'clickRef', 'fillRef', 'scrollPage'];
    const denied = { ok: false, error: { code: 'TAB_NOT_ASSIGNED' } };
    for (const name of methods) expect(await first.call('browser.' + name)).toMatchObject(denied);
    expect((await first.call('ac:assignClientTab', { clientId: first.id, tabId: 'front' })).ok).toBe(false);
    expect(broker.assignClientTab(first.id, 'local')).toBe(false);
    expect(broker.assignClientTab(first.id, 'missing')).toBe(false);
    expect(broker.assignClientTab(first.id, 'work')).toBe(true);
    expect(broker.assignClientTab(second.id, 'front')).toBe(true);
    expect(broker.assignClientTab(second.id, 'work')).toBe(false);
    for (const name of methods) {
      const response = await first.call('browser.' + name, { tabId: 'front', url: 'https://example.org' });
      expect(response).toMatchObject(denied);
      expect(JSON.stringify(response)).not.toContain('PRIVATE_');
    }
    expect(await first.call('browser.observePage', { tabId: null })).toMatchObject(denied);
    expect(browserEngine.actionHistory).toEqual([]);
    expect((await second.call('browser.observePage')).result.tabId).toBe('front');
    const obs = (await first.call('browser.observePage')).result;
    expect(obs.tabId).toBe('work');
    expect(obs.visibleText).toContain('PRIVATE_work');
    expect(obs.recentAgentSteps).toHaveLength(1);
    await first.call('browser.scrollPage');
    expect(browserEngine.actionHistory.at(-1)?.sourceId).toBe('work');
    expect(broker.listPairedClients().find((c) => c.clientId === first.id)?.assignedTabId).toBe('work');
    expect(broker.exportPairedClientsForKeychain()[0]).not.toHaveProperty('assignedTabId');
  });

  it('also rejects a missing, borrowed or mismatched grant at the controller boundary', async () => {
    const { first, second, broker, server } = await setup();
    broker.assignClientTab(first.id, 'work');
    const grant = broker.authorizeTabAction(first.id, 'work');
    const principal = { id: first.id, type: 'external_agent' as const, ownerUserId: 'user_local' };
    const denied = { code: 'PERMISSION_DENIED' };
    await expect(server.agentSession.observePage(principal, 'work')).rejects.toMatchObject(denied);
    await expect(server.agentSession.observePage(principal, 'front', grant)).rejects.toMatchObject(denied);
    await expect(server.agentSession.observePage({ ...principal, id: second.id }, 'work', grant))
      .rejects.toMatchObject(denied);
  });

  it('clears assignments on tab close, scope removal, restore and revocation', async () => {
    const { first, second, broker } = await setup();
    const assign = () => expect(broker.assignClientTab(first.id, 'work')).toBe(true);
    const denied = async () => expect((await first.call('browser.observePage')).error.code).toBe('TAB_NOT_ASSIGNED');
    assign();
    broker.releaseClosedTab('work');
    await denied();
    assign();
    broker.updatePairedClientScopes(first.id, ['read_airlock']);
    expect(broker.assignClientTab(first.id, 'work')).toBe(false);
    broker.updatePairedClientScopes(first.id, ['read_airlock', 'browser_actions']);
    await denied();
    assign();
    broker.restorePairedClient(broker.exportPairedClientsForKeychain().find((c) => c.clientId === first.id)!);
    await denied();
    assign();
    broker.revokePairedClient(first.id);
    expect((await first.call('browser.observePage')).ok).toBe(false);
    expect(broker.assignClientTab(second.id, 'work')).toBe(true);
  });

  it('invalidates both pending observations and queued writes across unbind/rebind', async () => {
    const { first, broker, browserEngine } = await setup();
    broker.assignClientTab(first.id, 'work');
    const original = browserEngine.observePage.bind(browserEngine);
    let notify!: () => void;
    let resume!: () => void;
    const started = new Promise<void>((resolve) => { notify = resolve; });
    const release = new Promise<void>((resolve) => { resume = resolve; });
    vi.spyOn(browserEngine, 'observePage').mockImplementationOnce(async (id) => {
      notify();
      await release;
      return original(id);
    });
    const observe = first.call('browser.observePage');
    await started;
    const navigate = first.call('browser.navigate', { url: 'https://example.org/other' });
    broker.assignClientTab(first.id, null);
    broker.assignClientTab(first.id, 'work');
    resume();
    for (const response of await Promise.all([observe, navigate])) {
      expect(response.error.code).toBe('TAB_NOT_ASSIGNED');
      expect(JSON.stringify(response)).not.toContain('PRIVATE_');
    }
    expect(browserEngine.actionHistory).toEqual([]);
  });

  it('applies a body downgrade before returning the result and reports zero body characters', async () => {
    const { first, broker, browserEngine, server } = await setup();
    broker.assignClientTab(first.id, 'work');
    const original = browserEngine.observePage.bind(browserEngine);
    vi.spyOn(browserEngine, 'observePage').mockImplementationOnce(async (id) => {
      const snap = await original(id);
      broker.updatePairedClientScopes(first.id, ['read_airlock', 'browser_actions']);
      return snap;
    });
    const response = await first.call('browser.observePage');
    expect(response.result).toMatchObject({ contentWithheld: true, visibleText: '' });
    expect(JSON.stringify(response)).not.toContain('PRIVATE_work');
    expect(server.agentSession.getState().steps.at(-1)).toMatchObject({
      principalId: first.id, observedChars: 0, observedRefs: 2,
    });
  });

  it('stops a draft write when access is removed during the async taint check', async () => {
    const { first, broker, browserEngine } = await setup();
    broker.assignClientTab(first.id, 'work');
    const snap = (await first.call('browser.observePage')).result;
    vi.spyOn(browserEngine, 'getSessionTaints').mockImplementationOnce(() => {
      broker.assignClientTab(first.id, null);
      return [];
    });
    const response = await first.call('browser.fillRef', {
      ref: '@1', value: 'draft', stateFingerprint: snap.stateFingerprint,
    });
    expect(response.error.code).toBe('TAB_NOT_ASSIGNED');
    expect(browserEngine.actionHistory).toEqual([]);
  });
});

describe('Independent browser tasks', () => {
  it('retires old calls and refs across takeover, scope freeze and end without touching a peer', async () => {
    const { broker, first, second, browserEngine } = await setup();
    broker.assignClientTab(first.id, 'work');
    broker.assignClientTab(second.id, 'front');
    const task = () => broker.listPairedClients().find((c) => c.clientId === first.id)!.task!;
    const { taskId } = task();
    const control = (paused: boolean) => broker.setTaskPaused(first.id, taskId, paused);
    expect(broker.exportPairedClientsForKeychain()[0]).not.toHaveProperty('task');
    expect(await broker.setTaskPaused(second.id, taskId, true)).toBe(false);
    expect((await first.call('ac:setTaskPaused', { clientId: first.id, taskId, paused: true })).ok).toBe(false);
    const snap = (await first.call('browser.observePage')).result;
    const write = () => first.call('browser.fillRef', { ref: '@1', stateFingerprint: snap.stateFingerprint, value: 'draft' });
    const grant = broker.authorizeTabAction(first.id, 'work');
    expect(await control(true)).toBe(true);
    expect(task().status).toBe('paused_human');
    expect(broker.assignClientTab(first.id, 'work')).toBe(true);
    for (const method of ['observePage', 'navigate', 'clickRef', 'fillRef', 'scrollPage']) {
      expect((await first.call('browser.' + method)).error.code).toBe('HUMAN_TAKEOVER_ACTIVE');
    }
    expect((await second.call('browser.observePage')).result.tabId).toBe('front');
    broker.setFrozen(true);
    expect(await control(false)).toBe(false);
    expect((await second.call('browser.observePage')).ok).toBe(false);
    broker.setFrozen(false);
    expect(task().status).toBe('paused_human');
    expect(await control(false)).toBe(true);
    expect(() => grant.assertCurrent()).toThrow();
    expect((await write()).result.code).toBe('REF_SNAPSHOT_MISSING');
    expect((await first.call('browser.observePage')).result.stateFingerprint).not.toBe(snap.stateFingerprint);
    expect((await write()).result.code).toBe('STALE_REF_FINGERPRINT_MISMATCH');
    expect(browserEngine.actionHistory).toEqual([]);
    expect(broker.endTask(first.id, taskId)).toBe(true);
    expect((await first.call('browser.observePage')).error.code).toBe('TAB_NOT_ASSIGNED');
    broker.assignClientTab(first.id, 'work');
    expect(task().taskId).not.toBe(taskId);
    expect(broker.endTask(first.id, taskId)).toBe(false);
    expect(await control(true)).toBe(false);
    expect(task().status).toBe('ready');
  });

  it('does not revive a draft queued behind an observation after a rapid handback', async () => {
    const { broker, browserEngine, first, second } = await setup();
    broker.assignClientTab(first.id, 'work');
    broker.assignClientTab(second.id, 'front');
    const task = () => broker.listPairedClients().find((c) => c.clientId === first.id)!.task!;
    const original = browserEngine.observePage.bind(browserEngine);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    vi.spyOn(browserEngine, 'observePage').mockImplementationOnce(async (id) => {
      await gate;
      return original(id);
    });
    const pending = first.call('browser.observePage');
    await vi.waitFor(() => expect(task().status).toBe('running'));
    const queued = first.call('browser.navigate', { url: 'https://example.org/other' });
    await broker.setTaskPaused(first.id, task().taskId, true);
    expect((await second.call('browser.observePage')).ok).toBe(true);
    expect(await broker.setTaskPaused(first.id, task().taskId, false)).toBe(true);
    release();
    for (const res of await Promise.all([pending, queued])) {
      expect(res.ok).toBe(false);
      expect(JSON.stringify(res)).not.toContain('PRIVATE_');
    }
    expect(browserEngine.actionHistory).toEqual([]);
  });

  it('locks only the protected task and rejects handback across a tenant switch or lost identity', async () => {
    const { first, second, broker, browserEngine, server } = await setup();
    const register = (tenant: string) => browserEngine.registerPage({
      sourceId: 'work', url: 'https://example.org/work', documentVersion: 'v1',
      html: '<main data-intra-tenant="' + tenant + '"><button type="submit">Submit</button></main>',
    });
    register('one');
    broker.assignClientTab(first.id, 'work');
    broker.assignClientTab(second.id, 'front');
    const { stateFingerprint } = (await first.call('browser.observePage')).result;
    expect((await first.call('browser.clickRef', { ref: '@1', stateFingerprint })).result.code).toBe('REF_LOCKED_HUMAN_ONLY');
    const task = broker.listPairedClients().find((c) => c.clientId === first.id)!.task!;
    expect(task).toMatchObject({ status: 'paused_human', pauseReason: 'protected' });
    await server.agentSession.runChatGoal('查看网页', 'front');
    expect((await second.call('browser.scrollPage')).result.ok).toBe(true);
    register('two');
    expect(await broker.setTaskPaused(first.id, task.taskId, false)).toBe(false);
    register('one');
    vi.spyOn(browserEngine, 'getTaskIdentity').mockRejectedValueOnce(new Error('closed'));
    expect(await broker.setTaskPaused(first.id, task.taskId, false)).toBe(false);
    expect((await first.call('browser.observePage')).error.code).toBe('HUMAN_TAKEOVER_ACTIVE');
    expect(await broker.setTaskPaused(first.id, task.taskId, false)).toBe(true);
  });
});

describe('User-confirmed multi-client task handoff', () => {
  async function offer() {
    const state = await setup();
    const { first, second, broker } = state;
    broker.assignClientTab(first.id, 'work');
    const task = (id: string) => broker.listPairedClients().find((client) => client.clientId === id)?.task;
    const source = task(first.id)!;
    const old = (await first.call('browser.observePage')).result;
    await first.call('browser.fillRef', { ref: '@1', stateFingerprint: old.stateFingerprint, value: 'DRAFT_SECRET' });
    const proposed = (await first.call('browser.observePage', { handoffTask: 'verify' })).result;
    const args = [first.id, source.taskId, proposed.handoff.handoffId, second.id] as const;
    return { ...state, task, source, proposed, args, transfer: () => broker.transferTask(...args) };
  }

  it('moves control exactly once, rotates fingerprints and carries only typed context across hops', async () => {
    const { broker, first, second, task, proposed, transfer, source } = await offer();
    expect(proposed.handoff).toMatchObject({ stage: 'offered', nextTask: 'verify', workflowId: source.taskId });
    expect(proposed.handoff.previousSteps).toContainEqual({ action: 'fill', status: 'done' });
    expect(JSON.stringify(task(first.id))).not.toMatch(/PRIVATE_|DRAFT_SECRET|@1|https:/);
    broker.updatePairedClientScopes(second.id, ['browser_actions']);
    expect((await first.call('ac:transferTask', { to: second.id })).ok).toBe(false);
    expect((await Promise.all([transfer(), transfer()])).sort()).toEqual([false, true]);
    expect(task(first.id)).toBeUndefined();
    expect((await first.call('browser.observePage')).error.code).toBe('TAB_NOT_ASSIGNED');
    expect(task(second.id)?.handoff?.stage).toBe('pending');
    for (const method of ['navigate', 'clickRef', 'fillRef', 'scrollPage']) {
      const reply = await second.call('browser.' + method, { url: 'https://example.org/', ref: '@1' });
      expect(reply.error.code).toBe('HANDOFF_OBSERVE_REQUIRED');
    }
    const received = (await second.call('browser.observePage')).result;
    expect(received.handoff).toEqual({ ...proposed.handoff, stage: 'accepted' });
    expect(received.contentWithheld).toBe(true);
    expect(JSON.stringify(received)).not.toMatch(/PRIVATE_|DRAFT_SECRET/);
    expect(received.recentAgentSteps).toHaveLength(1);
    const fill = (stateFingerprint: string) => second.call('browser.fillRef', { ref: '@1', stateFingerprint, value: 'ok' });
    expect((await fill(proposed.stateFingerprint)).result.code).toBe('STALE_REF_FINGERPRINT_MISMATCH');
    expect((await fill(received.stateFingerprint)).result.ok).toBe(true);
    expect((await second.call('browser.observePage')).result.handoff).toBeUndefined();
    const back = (await second.call('browser.observePage', { handoffTask: 'draft' })).result.handoff;
    expect(back.workflowId).toBe(source.taskId);
    expect(await broker.transferTask(second.id, task(second.id)!.taskId, back.handoffId, first.id)).toBe(true);
    expect((await first.call('browser.observePage')).result.handoff.nextTask).toBe('draft');
    expect(broker.exportPairedClientsForKeychain().some((c) => 'task' in c)).toBe(false);
  });

  it('rejects spoofed, superseded, busy, ineligible and paused transfers', async () => {
    const { broker, first, second, task, transfer, args, source } = await offer();
    expect(await broker.transferTask(first.id, source.taskId, 'bogus', second.id)).toBe(false);
    expect(await broker.transferTask(first.id, source.taskId, args[2], first.id)).toBe(false);
    broker.assignClientTab(second.id, 'front');
    expect(await transfer()).toBe(false);
    broker.assignClientTab(second.id, null);
    broker.updatePairedClientScopes(second.id, ['read_airlock']);
    expect(await transfer()).toBe(false);
    broker.updatePairedClientScopes(second.id, ['browser_actions']);
    await broker.setTaskPaused(first.id, source.taskId, true);
    expect(await transfer()).toBe(false);
    await broker.setTaskPaused(first.id, source.taskId, false);
    expect(await transfer()).toBe(false);
    expect(task(first.id)?.handoff).toBeUndefined();
    const invalid = await first.call('browser.observePage', { handoffTask: 'copy secret text' });
    expect(invalid.error.code).toBe('INVALID_ARGUMENT');
    const next = (await first.call('browser.observePage', { handoffTask: 'draft' })).result.handoff;
    await first.call('browser.scrollPage');
    expect(await broker.transferTask(first.id, source.taskId, next.handoffId, second.id)).toBe(false);
  });

  it('rechecks the recipient after asynchronous identity validation', async () => {
    const { broker, first, second, transfer, task } = await offer();
    const pending = transfer();
    broker.updatePairedClientScopes(second.id, ['read_airlock']);
    expect(await pending).toBe(false);
    expect(task(first.id)?.handoff?.stage).toBe('offered');
    expect(task(second.id)).toBeUndefined();
  });

  it('burns an incoming grant before any result escapes on a same-URL DOM change', async () => {
    const { browserEngine, second, transfer, task } = await offer();
    expect(await transfer()).toBe(true);
    browserEngine.registerPage({ sourceId: 'work', documentVersion: 'v1',
      url: 'https://example.org/work', html: '<main>CHANGED_BODY</main>' });
    const response = await second.call('browser.observePage');
    expect(response.error.code).toBe('SOURCE_STATE_CHANGED');
    expect(JSON.stringify(response)).not.toContain('CHANGED_BODY');
    expect(task(second.id)).toBeUndefined();
    expect((await second.call('browser.observePage')).error.code).toBe('TAB_NOT_ASSIGNED');
  });

  it('requires an identity anchor and rejects a changed tenant before transfer', async () => {
    const { browserEngine, first, transfer } = await offer();
    const replace = (html: string) => browserEngine.registerPage({ sourceId: 'work', html,
      documentVersion: 'v1', url: 'https://example.org/work' });
    replace('<main data-intra-tenant="other">PRIVATE_work</main>');
    expect(await transfer()).toBe(false);
    for (const page of ['<p>Unknown</p>', '<main><input type="password"></main>', '<main aria-busy="true">Wait</main>']) {
      replace(page);
      expect((await first.call('browser.observePage', { handoffTask: 'verify' })).error?.code).toBe('SOURCE_STATE_CHANGED');
    }
  });
});
