import { describe, expect, it, vi } from 'vitest';
import { OfflineFixtureBrowserEngine } from '@intra/browser-engine';
import { PermissionGateway } from '@intra/permissions';
import { SafeBrowserAgentController, type IssueProject } from '@intra/runtime';

function setup(prompt = 'approved public code') {
  const browser = new OfflineFixtureBrowserEngine();
  const permissions = new PermissionGateway();
  const url = 'https://example.org/issues/1';
  browser.registerPage({ sourceId: 'tab', documentVersion: 'doc1', url,
    html: '<main data-record-id="1">Private body never included</main>' });
  const publish = vi.fn(() => 'patch delivered');
  const invoke = vi.fn<IssueProject['invoke']>(async () => 'analysis');
  const project: IssueProject = {
    url, accepts: goal => goal === 'fix issue', recipient: 'codex-cli:openai',
    matches: (_title, text) => text.includes('Private body'), invoke,
    async run({ ask, step }) {
      const result = await step('Inspector', 'Inspect', () => ask('diagnose', prompt));
      await step('Engineer', 'Implement', () => ask('implement', result));
      return { publish };
    },
  };
  const controller = new SafeBrowserAgentController({
    permissions, getBrowserEngine: () => browser, isFrozen: () => false, issueProject: project,
  });
  return { controller, permissions, browser, invoke, publish, run: () => controller.runChatGoal('fix issue', 'tab') };
}

describe('Issue task lifecycle', () => {
  it('isolates raw page content and passes the first result to the next principal', async () => {
    const { run, invoke, publish, controller } = setup();
    expect((await run()).status).toBe('completed');
    expect(invoke.mock.calls.map(([role, prompt]) => [role, prompt])).toEqual([
      ['diagnose', 'approved public code'], ['implement', 'analysis'],
    ]);
    expect(publish).toHaveBeenCalledOnce();
    expect(JSON.stringify(controller.getActivityEvents())).not.toMatch(/Private body|approved public code|analysis/);
  });

  it('denies egress for the exact role, without delivering an unverified patch', async () => {
    const { run, permissions, invoke, publish } = setup();
    vi.spyOn(permissions, 'evaluatePolicy').mockImplementation(({ principal, action }) =>
      principal.id === 'issue_implement' && action === 'model:send_excerpts' ? 'deny' : 'abstain');
    expect((await run()).status).toBe('stopped');
    expect(invoke).toHaveBeenCalledOnce();
    expect(publish).not.toHaveBeenCalled();
  });

  it('blocks credential-like input before spawning a model', async () => {
    const { run, invoke, publish } = setup('Bearer ' + 'x'.repeat(24));
    expect((await run()).status).toBe('stopped');
    expect(invoke).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it.each(['stop', 'switch', 'pause'] as const)('guards the in-flight handoff on %s', async mode => {
    const { run, controller, invoke, browser, publish } = setup();
    let release!: (reply: string) => void;
    invoke.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const result = run();
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledOnce());
    if (mode === 'stop') controller.stopSession();
    if (mode === 'switch') browser.updatePage('tab', '<main data-record-id="2">Other</main>', 'doc3');
    if (mode === 'pause') controller.takeOver();
    release('analysis');
    if (mode === 'pause') {
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(invoke).toHaveBeenCalledOnce();
      expect(publish).not.toHaveBeenCalled();
      await controller.resumeAndContinue();
    }
    expect((await result).status).toBe(mode === 'pause' ? 'completed' : 'stopped');
    expect(publish).toHaveBeenCalledTimes(mode === 'pause' ? 1 : 0);
  });
});
