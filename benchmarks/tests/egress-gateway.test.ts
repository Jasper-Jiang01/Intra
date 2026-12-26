import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { OfflineFixtureBrowserEngine } from '@intra/browser-engine';
import { FixtureModelAdapter } from '@intra/models';
import { PermissionGateway, type Principal } from '@intra/permissions';
import {
  ActivityEventLog,
  EgressGateway,
  modelRecipientAlias,
  SafeBrowserAgentController,
  TaskService,
  type SourceRef,
} from '@intra/runtime';

const fixturesDir = path.resolve(process.cwd(), 'benchmarks/fixtures');
const FAKE_JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyXzEyMyJ9.c2lnbmF0dXJlX3ZhbHVlX3h5eg';
const PAYLOAD_MARKER = 'PROMPT_BODY_MARKER_4410';

describe('EgressGateway — final outbound check for model prompts and page writes (design doc §5)', () => {
  it('binds one model recipient per slot, revokes on switch, honours freeze, and blocks credentials', () => {
    const log = new ActivityEventLog();
    let frozen = false;
    const gw = new EgressGateway({ activityLog: log, isFrozen: () => frozen });
    const key = 'byok:https://api.example.com:gpt-x';
    const base = { channel: 'model' as const, slot: 'agent_model' as const, principalId: 'Intra AI', operationId: 'op_1' };

    expect(gw.check({ ...base, recipientKey: key, payload: PAYLOAD_MARKER })).toMatchObject({
      allowed: false,
      reasonCode: 'RECIPIENT_NOT_AUTHORIZED',
    });
    gw.bindRecipient('agent_model', key);
    const ok = gw.check({ ...base, recipientKey: key, payload: [PAYLOAD_MARKER, 'goal'] });
    expect(ok).toMatchObject({ allowed: true, recipientId: 'model:api.example.com:gpt-x' });
    expect(ok.byteCount).toBeGreaterThan(PAYLOAD_MARKER.length);

    // Switching endpoints revokes the old binding: a call still bound to the old key is refused
    gw.bindRecipient('agent_model', 'byok:https://other.example:gpt-y');
    expect(gw.check({ ...base, recipientKey: key, payload: 'x' }).reasonCode).toBe('RECIPIENT_NOT_AUTHORIZED');
    gw.bindRecipient('agent_model', key);

    for (const secret of [
      `Authorization: Bearer ${'A'.repeat(24)}`,
      FAKE_JWT,
      'sk-live-ABCDEFGHIJKLMNOPQRSTUV',
      'AKIAABCDEFGHIJKLMNOP',
      '-----BEGIN RSA PRIVATE KEY-----',
    ]) {
      expect(gw.check({ ...base, recipientKey: key, payload: `ctx ${secret}` }).reasonCode).toBe('CREDENTIAL_PATTERN');
    }
    expect(
      gw.check({ ...base, recipientKey: key, payload: 'cookie value live_sess_abcdef123456', sessionTaints: ['live_sess_abcdef123456'] })
        .reasonCode,
    ).toBe('SESSION_TAINT_LEAK');
    expect(
      gw.check({ ...base, recipientKey: key, payload: 'token intra_pair_0123456789abcdef0123' }).reasonCode,
    ).toBe('PAIRED_TOKEN_LEAK');

    frozen = true;
    expect(gw.check({ ...base, recipientKey: key, payload: 'hello' }).reasonCode).toBe('EGRESS_FROZEN');
    expect(
      gw.check({ channel: 'page_write', principalId: 'a', operationId: 'op_w', recipientKey: 'https://app.example', payload: 'hi' })
        .reasonCode,
    ).toBe('EGRESS_FROZEN');

    // Evidence is zero-body: channel, alias, bytes, reason — never the payload or endpoint URL path
    const events = log.list().events;
    expect(events.some((e) => e.kind === 'egress.released' && e.recipientId === 'model:api.example.com:gpt-x')).toBe(true);
    expect(events.filter((e) => e.kind === 'egress.blocked').every((e) => e.effect === 'withheld' && e.reasonCode)).toBe(true);
    const json = JSON.stringify(events);
    for (const banned of [PAYLOAD_MARKER, FAKE_JWT, 'sk-live-ABCDEFGHIJKLMNOPQRSTUV', 'live_sess_abcdef123456', 'intra_pair_0123']) {
      expect(json).not.toContain(banned);
    }
    expect(modelRecipientAlias('byok:https://api.openai.com:gpt-4o-mini')).toBe('model:api.openai.com:gpt-4o-mini');
    expect(modelRecipientAlias(undefined)).toBe('model:offline');
  });

  it('gates the built-in planner: allowed prompts reach the bound endpoint; prompts with credentials never leave', async () => {
    const engine = new OfflineFixtureBrowserEngine();
    engine.registerPage({
      sourceId: 'tab_llm',
      url: 'https://app.example/console',
      html: '<!DOCTYPE html><html><title>Console</title><body><p>Status ok</p></body></html>',
      documentVersion: 'doc_v1',
    });
    const log = new ActivityEventLog();
    const llm = vi.fn(async () => JSON.stringify({ nextAction: { type: 'done' }, reply: 'All good' }));
    const controller = new SafeBrowserAgentController({
      permissions: new PermissionGateway(),
      getBrowserEngine: () => engine,
      isFrozen: () => false,
      activityLog: log,
    });
    controller.setCallLlmChat(llm, 'byok:https://api.example.com:gpt-x');

    await controller.runChatGoal('看看页面状态', 'tab_llm');
    expect(llm).toHaveBeenCalledTimes(1);
    const released = log.list().events.find((e) => e.kind === 'egress.released')!;
    expect(released).toMatchObject({ channel: 'model', recipientId: 'model:api.example.com:gpt-x', effect: 'released' });

    // The user accidentally pastes a credential into the goal: the prompt is blocked before sending
    llm.mockClear();
    await controller.runChatGoal(`用这个 token 登录 ${FAKE_JWT}`, 'tab_llm');
    expect(llm).not.toHaveBeenCalled();
    const state = controller.getState();
    expect(state.status).toBe('paused_human');
    expect(state.pauseReason).toContain('凭据或密钥');
    const blocked = log.list().events.find((e) => e.kind === 'egress.blocked')!;
    expect(blocked).toMatchObject({ reasonCode: 'CREDENTIAL_PATTERN', effect: 'withheld' });
    expect(JSON.stringify(log.list().events)).not.toContain(FAKE_JWT);
    expect(
      controller.getExecutionTrace().some((t) => t.guardrail === 'egress_CREDENTIAL_PATTERN' && t.outcome === 'policy_denied'),
    ).toBe(true);

    // Removing the model revokes the recipient binding
    controller.setCallLlmChat(undefined);
  });

  it('treats page writes as outbound data: credential / live-session values are never filled', async () => {
    const engine = new OfflineFixtureBrowserEngine();
    engine.registerPage({
      sourceId: 'tab_form',
      url: 'https://app.example/tickets/7',
      html: '<!DOCTYPE html><html><title>Reply</title><body><textarea aria-label="Reply"></textarea></body></html>',
      documentVersion: 'doc_v1',
    });
    engine.setSessionTaints('tab_form', ['live_cookie_value_998877']);
    const log = new ActivityEventLog();
    const controller = new SafeBrowserAgentController({
      permissions: new PermissionGateway(),
      getBrowserEngine: () => engine,
      isFrozen: () => false,
      activityLog: log,
    });
    const fillSpy = vi.spyOn(engine, 'fillRef');

    const snap = await controller.observePage('Claude Code', 'tab_form');
    const box = snap.refs.find((r) => r.tag === 'textarea')!;

    const leakCookie = await controller.fill('Claude Code', box.ref, 'session=live_cookie_value_998877', snap.stateFingerprint, 'tab_form');
    expect(leakCookie).toMatchObject({ ok: false, code: 'EGRESS_BLOCKED' });
    const leakKey = await controller.fill('Claude Code', box.ref, 'key sk-live-ABCDEFGHIJKLMNOPQRSTUV', snap.stateFingerprint, 'tab_form');
    expect(leakKey).toMatchObject({ ok: false, code: 'EGRESS_BLOCKED' });
    expect(fillSpy).not.toHaveBeenCalled();

    const okFill = await controller.fill('Claude Code', box.ref, '收到，正在排查', snap.stateFingerprint, 'tab_form');
    expect(okFill.ok).toBe(true);
    expect(fillSpy).toHaveBeenCalledTimes(1);

    const events = log.list().events.filter((e) => e.channel === 'page_write');
    expect(events.map((e) => e.kind)).toEqual(['egress.blocked', 'egress.blocked', 'egress.released']);
    expect(events.every((e) => e.recipientId === 'https://app.example')).toBe(true);
    const json = JSON.stringify(log.list().events);
    for (const banned of ['live_cookie_value_998877', 'sk-live-ABCDEFGHIJKLMNOPQRSTUV', '收到，正在排查', '/tickets/7']) {
      expect(json).not.toContain(banned);
    }
    // Blocked writes also show up in the action-state graph as policy-denied, not executed
    const graphFills = controller.getActionGraph().edges.filter((e) => e.action === 'fill');
    expect(graphFills.map((e) => e.outcome)).toEqual(['policy_denied', 'policy_denied', 'ok']);
  });

  it('gates the task model path: a source whose text carries a live session credential is never sent to the model', async () => {
    const browserEngine = new OfflineFixtureBrowserEngine();
    const source: SourceRef = {
      sourceId: 'page_a',
      url: 'https://alpha.example/pricing',
      title: '甲协作',
      documentVersion: 'doc_v1',
    };
    browserEngine.registerPage({
      sourceId: 'page_a',
      url: source.url,
      html: readFileSync(path.join(fixturesDir, 'page_a.html'), 'utf8'),
      documentVersion: 'doc_v1',
    });
    const permissions = new PermissionGateway();
    const user: Principal = { id: 'user_pm', type: 'user', ownerUserId: 'user_pm', label: 'PM' };
    permissions.addGrant({
      id: 'grant_a',
      principalId: user.id,
      taskId: '*',
      resourceRef: 'page_a',
      documentVersion: 'doc_v1',
      actions: ['page:read_visible_text', 'model:send_excerpts'],
      purpose: 'egress test',
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    const modelAdapter = new FixtureModelAdapter();
    const log = new ActivityEventLog();
    const gateway = new EgressGateway({ activityLog: log });
    const service = new TaskService({ permissions, browserEngine, modelAdapter, egressGateway: gateway });
    expect(gateway.getBoundRecipient('task_model')).toBe(modelAdapter.modelId);

    // A goal carrying a credential must not be shipped to the model with the page text
    const { runId } = await service.createTask(
      {
        requestId: 'egress-req',
        template: 'compare_plans.v1',
        goal: `挑方案 ${FAKE_JWT}`,
        sources: [source],
        constraints: { seats: 12, monthly_budget_cny: 1200, billing: 'monthly', required_features: [] },
      },
      user,
    );
    await service.waitForRun(runId);
    expect(modelAdapter.callCount).toBe(0);
    const blocked = log.list().events.find((e) => e.kind === 'egress.blocked')!;
    expect(blocked).toMatchObject({ channel: 'model', recipientId: 'model:local', reasonCode: 'CREDENTIAL_PATTERN' });
    expect(JSON.stringify(log.list().events)).not.toContain(FAKE_JWT);
  });
});
