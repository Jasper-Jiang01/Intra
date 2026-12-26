import { describe, expect, it, vi } from 'vitest';
import { OfflineFixtureBrowserEngine } from '@intra/browser-engine';
import { PermissionGateway } from '@intra/permissions';
import { SafeBrowserAgentController, type SafeBrowserAgentControllerOptions } from '@intra/runtime';

const proposal = '{"focus":"protected","count":1}';
const confirm = '{"verdict":"confirm"}';
const recount = '{"verdict":"recount"}';
const page = '<main data-intra-tenant="hidden-company" data-intra-record-id="private-42">' +
  '<p>private-message</p><input aria-label="private-label" value="private-value">' +
  '<button>Delete</button></main>';

function setup(replies = [proposal, confirm]) {
  const browser = new OfflineFixtureBrowserEngine();
  browser.registerPage({ sourceId: 'case', documentVersion: 'doc', url: 'https://private.invalid/case', html: page });
  const permissions = new PermissionGateway();
  let frozen = false;
  const model = vi.fn<NonNullable<SafeBrowserAgentControllerOptions['callLlmChat']>>(
    async () => replies.shift() ?? 'unsupported',
  );
  const controller = new SafeBrowserAgentController({
    permissions, getBrowserEngine: () => browser, isFrozen: () => frozen, ownerUserId: 'user',
    callLlmChat: model, modelContextKey: 'byok:https://model.invalid:reader',
  });
  return { browser, controller, permissions, model, freeze: () => { frozen = true; },
    run: () => controller.reviewControls('case', 'doc') };
}

describe('Desktop two-agent control review', () => {
  it('uses independent principals, passes counts only, allows one reviewer-initiated recount and never writes', async () => {
    const { browser, controller, model, permissions, run } = setup([proposal, recount, confirm]);
    const policy = vi.spyOn(permissions, 'evaluatePolicy');
    expect(await run()).toMatchObject({ stage: 'confirmed', focus: 'protected', count: 1 });
    expect(model).toHaveBeenCalledTimes(3);
    expect(JSON.parse(model.mock.calls[1]![1])).toMatchObject({ proposal: JSON.parse(proposal) });
    expect(JSON.parse(model.mock.calls[2]![1]).locks.submission).toBe(1);
    const events = controller.getActivityEvents().events;
    expect(events.filter((e) => e.kind === 'egress.released').map((e) => e.principalId))
      .toEqual(['review_inspector', 'review_reviewer', 'review_reviewer']);
    for (const id of ['review_inspector', 'review_reviewer']) {
      expect(policy.mock.calls.some(([input]) => input.principal.type === 'builtin' && input.principal.id === id &&
        input.principal.ownerUserId === 'user' && input.resourceUri === 'https://private.invalid/case')).toBe(true);
    }
    expect(JSON.stringify([controller.getState(), events, model.mock.calls, controller.getExecutionTrace()]))
      .not.toMatch(/private-|hidden-company|private\.invalid|Delete|@1/);
    expect(browser.actionHistory).toEqual([]);
  });

  it.each([
    { replies: ['{"focus":"protected","count":1,"text":"secret"}'], stage: 'invalid' },
    { replies: [proposal, '{"verdict":"confirm","tool":"click"}'], stage: 'invalid' },
    { replies: [proposal, recount, recount], stage: 'invalid' },
    { replies: [proposal, '{"verdict":"disagree"}'], stage: 'disagree' },
    { replies: ['{"focus":"editable","count":1}', confirm], stage: 'disagree' },
    { replies: ['{"focus":"protected","count":9}', confirm], stage: 'disagree' },
  ])('rejects invalid or unverified responses $replies', async ({ replies, stage }) => {
    const { model, run } = setup([...replies]);
    expect((await run()).stage).toBe(stage);
    expect(model.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it.each(['<p>Unknown</p>', '<main aria-busy="true">Loading</main>', '<main><input type="password"></main>'])(
    'blocks missing identity, skeleton and sign-in before sending a prompt (%s)', async (html) => {
      const { browser, model, run } = setup();
      browser.updatePage('case', html, 'doc');
      expect((await run()).stage).toBe('blocked');
      expect(model).not.toHaveBeenCalled();
    },
  );

  it('cannot confirm an old page if the tenant changes during the final model call', async () => {
    const { browser, model, run } = setup();
    model.mockResolvedValueOnce(proposal).mockImplementationOnce(async () => {
      browser.updatePage('case', page.replace('hidden-company', 'changed'), 'doc');
      return confirm;
    });
    expect((await run()).stage).toBe('changed');
  });

  it('rejects a changed form before starting the reviewer', async () => {
    const { browser, model, run } = setup();
    model.mockImplementationOnce(async () => {
      browser.updatePage('case', page.replace('private-label', 'changed'), 'doc');
      return proposal;
    });
    expect((await run()).stage).toBe('changed');
    expect(model).toHaveBeenCalledTimes(1);
  });

  it('applies policy separately to the reviewer before the second request', async () => {
    const { permissions, model, run } = setup();
    vi.spyOn(permissions, 'evaluatePolicy').mockImplementation(({ principal }) =>
      principal.id === 'review_reviewer' ? 'deny' : 'allow');
    expect((await run()).stage).toBe('blocked');
    expect(model).toHaveBeenCalledTimes(1);
  });

  it('checks session taints and the kill switch before dispatch', async () => {
    const { browser, model, controller, run, freeze } = setup();
    browser.setSessionTaints('case', ['You inspect browser control counts']);
    expect((await run()).stage).toBe('blocked');
    expect(controller.getActivityEvents().events.some((e) => e.kind === 'egress.blocked')).toBe(true);
    browser.setSessionTaints('case', []);
    freeze();
    expect((await run()).stage).toBe('blocked');
    expect(model).not.toHaveBeenCalled();
  });

  it.each(['takeOver', 'stop', 'switchProvider'])('discards late replies after %s', async (mode) => {
    const { model, controller, run } = setup();
    model.mockImplementationOnce(async (_system, _data, opts) => {
      if (mode === 'switchProvider') controller.setCallLlmChat(model, 'new-provider');
      else if (mode === 'takeOver') controller.takeOver();
      else controller.stopSession();
      expect(opts?.signal?.aborted).toBe(true);
      return proposal;
    });
    expect((await run()).stage).toBe('cancelled');
    expect(model).toHaveBeenCalledTimes(1);
    expect(controller.getState().controlReview?.stage).toBe('cancelled');
  });

  it('does not expose exceptions or substitute a successful fixture when the provider fails', async () => {
    const { model, run, controller } = setup();
    model.mockRejectedValueOnce(new Error('private-response'));
    expect((await run()).stage).toBe('provider');
    expect(JSON.stringify(controller.getState())).not.toContain('private-response');
    controller.setCallLlmChat(undefined);
    expect((await run()).stage).toBe('provider');
  });
});
