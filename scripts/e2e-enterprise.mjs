import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { app, BrowserWindow, webContents } from 'electron';
import { pair, startMcp, until } from './e2e-electron-tasks.mjs';
import { selectModelProfile, readModelConfig } from './model-test-profile.mjs';
import { startPrivateSite } from './private-oidc-site.mjs';

const profile = process.env.INTRA_E2E_PROFILE;
const settingsDir = process.env.INTRA_TEST_SETTINGS_DIR || process.env.INTRA_USER_DATA_DIR;
const useModels = process.env.INTRA_E2E_PHASE === 'models';
assert.ok(profile, 'Use the E2E runner');
if (process.platform === 'win32') process.env.USERNAME = path.basename(profile);
app.setPath('userData', profile);
app.setPath('sessionData', profile);
delete process.env.INTRA_USER_DATA_DIR;
delete process.env.INTRA_AUTO_DEMO;
delete process.env.ELECTRON_RENDERER_URL;

function configureProvider() {
  const file = selectModelProfile(app.getPath('appData'), settingsDir);
  const config = readModelConfig(file);
  writeFileSync(path.join(profile, 'model-settings.json'), JSON.stringify(config), { mode: 0o600, flag: 'wx' });
}

// Only --sso uses this local protocol fixture. --models must reach the actual provider.
async function startModelFixture() {
  let calls = 0;
  const server = http.createServer(async (req, res) => {
    try {
      assert.ok(req.url === '/v1/chat/completions' && req.method === 'POST' && !req.headers.authorization);
      let body = '';
      for await (const part of req) body += part;
      const { messages } = JSON.parse(body);
      const counts = { protected: 1, editable: 1, navigation: 0, other: 0 };
      const finding = { focus: 'protected', count: 1 };
      assert.equal(messages.length, 2);
      assert.ok(messages[0].content.startsWith(calls ? 'You independently verify' : 'You inspect'));
      assert.ok(!/private-|case 42|test-company|localhost|127\.0\.0\.1|Submit|Draft/.test(body));
      const locks = { credentials: 0, submission: 1, navigation: 0, other: 0 };
      assert.deepEqual(JSON.parse(messages[1].content), calls
        ? { counts, proposal: finding, ...(calls === 2 ? { locks } : {}) } : counts);
      const content = JSON.stringify([finding, { verdict: 'recount' }, { verdict: 'confirm' }][calls++]);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    } catch {
      res.writeHead(400).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1';
  writeFileSync(path.join(profile, 'model-settings.json'), JSON.stringify({
    mode: 'byok', baseUrl, modelId: 'local-protocol-fixture',
  }), { mode: 0o600, flag: 'wx' });
  return { server, calls: () => calls };
}

async function review(ui, shell, tab) {
  const { lastSeq } = await shell('agentSession.getActivityEvents');
  await ui('document.querySelector(".chat-header .intra-segmented__item").click()');
  await until('visible review action', () => ui(`
    (() => {
      const button = document.querySelector('[data-action="review-controls"]');
      if (!button || button.disabled || button.closest('[inert]') || !button.offsetWidth) return false;
      button.click();
      return true;
    })()
  `));
  const result = await until('independent verdict', async () => {
    const { controlReview: row } = await shell('agentSession.getState');
    return row && !['inspect', 'verify', 'recount'].includes(row.stage) && row;
  }, 190000);
  assert.equal(result.stage, 'confirmed');
  assert.equal(result.tabId, tab.id);
  assert.equal(result.focus, 'protected');
  assert.equal(result.count, 1);
  await until('review result in Action', () => ui(`!!document.querySelector('[data-review="confirmed"]')`));
  const { events } = await shell('agentSession.getActivityEvents', lastSeq);
  const releases = events.filter((e) => e.kind === 'egress.released');
  assert.ok(releases.length === 2 || releases.length === 3);
  assert.equal(releases[0].principalId, 'review_inspector');
  assert.ok(releases.slice(1).every((event) => event.principalId === 'review_reviewer'));
  assert.ok(releases.every((e) => e.tabRef === tab.id && e.byteCount > 0));
  console.log(useModels ? '✓ Live provider inspector → reviewer' : '✓ Local protocol fixture inspector → reviewer',
    { calls: releases.length, verdict: result.stage, focus: result.focus, count: result.count });
}

// Only in the disposable local fixture, after all provider requests have finished.
// Exercise the same preset, form, keychain and profile lookup as a live run.
async function verifyModelSave(ui, shell) {
  await ui('document.querySelector(".settings-launcher").click()');
  await until('model settings shortcut', () => ui('!!document.querySelector(".settings-dialog button.settings-row")'));
  await ui('document.querySelector(".settings-dialog button.settings-row").click()');
  await until('provider presets', () => ui('!!document.querySelector(".settings-model select")'));
  await ui(`
    (() => {
      const preset = document.querySelector('.settings-model select');
      preset.value = 'deepseek';
      preset.dispatchEvent(new Event('change', { bubbles: true }));
    })()
  `);
  const submit = '.settings-model button[type=submit]';
  assert.ok(await ui(`document.querySelector('${submit}').disabled`));
  const marker = 'sk-intra-local-only-' + crypto.randomUUID();
  await ui(`
    (() => {
      const field = document.querySelector('.settings-model input[type=password]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(marker)});
      field.dispatchEvent(new Event('input', { bubbles: true }));
    })()
  `);
  await until('enabled save button', () => ui(`!document.querySelector('${submit}').disabled`));
  await ui(`document.querySelector('${submit}').click()`);
  await until('model settings saved', () => ui('!document.querySelector(".settings-dialog")'));
  const saved = await shell('settings.get');
  assert.ok(saved.hasApiKey && !JSON.stringify(saved).includes(marker));
  const file = selectModelProfile(app.getPath('appData'), profile);
  assert.ok(!readFileSync(file).includes(marker), 'Model key persisted in plaintext');
  const config = readModelConfig(file);
  assert.equal(config.baseUrl, 'https://api.deepseek.com');
  assert.equal(config.modelId, saved.modelId);
  console.log('✓ DeepSeek preset saved and rediscovered with an encrypted test value (no live call)');
}

async function run() {
  if (useModels) configureProvider();
  const socket = process.platform === 'win32'
    ? `\\\\.\\pipe\\intra-runtime-${process.env.USERNAME}`
    : path.join(profile, 'intra-runtime.sock');
  const site = await startPrivateSite();
  const fixture = useModels ? null : await startModelFixture();
  const clients = [];
  let host;
  try {
    await import('../apps/browser/out/main/index.js');
    const trusted = new URL('../apps/browser/out/renderer/index.html', import.meta.url).href;
    host = await until('desktop shell', () => BrowserWindow.getAllWindows().find(
      (win) => win.webContents.getURL() === trusted && !win.webContents.isLoading(),
    ));
    const ui = (code) => {
      assert.ok(host.webContents.getURL() === trusted);
      return host.webContents.executeJavaScript(code);
    };
    const shell = (method, ...args) => ui(`window.intra.${method}(...${JSON.stringify(args)})`);
    if (useModels) {
      const { baseUrl, modelId } = await shell('settings.get');
      const probe = await shell('settings.testConnection', { baseUrl, modelId });
      assert.ok(probe.ok, probe.message);
      console.log('✓ Configured provider reachable', new URL(baseUrl).hostname, modelId);
    }
    const tab = await shell('tabs.create', site.url, 'prod');
    const login = () => webContents.getAllWebContents().find((wc) =>
      wc.getURL().startsWith(site.login) && !wc.isLoading() && wc.getTitle() === 'Test SSO');
    const firstLogin = await until('SSO challenge', login);
    const agent = startMcp(await pair(socket, 'Case reader', tab, shell));
    clients.push(agent);
    await agent.initialize();
    const { requestId } = await agent.call('request_read', {
      purpose: 'Verify a synthetic support case', waitTimeoutMs: 0,
    });
    const ready = async () => (await shell('accessControl.getState')).waitingRequests.find((r) => r.requestId === requestId);
    await until('login pause', async () => (await ready())?.loginPaused);
    assert.equal((await agent.call('get_status', { requestId })).handoffReason, 'need_login');
    assert.ok(!(await shell('accessControl.getState')).activePreview?.payload);
    assert.deepEqual(site.counters(), { logins: 0, grants: 0 });
    const challenge = (await shell('tabs.list')).tabs.find((row) => row.id === tab.id);
    assert.equal((await shell('agentSession.reviewControls', tab.id, challenge.documentVersion)).stage, 'blocked');
    if (fixture) assert.equal(fixture.calls(), 0);
    console.log('✓ Anonymous access stopped at the identity provider');
    // Synthetic user gesture, independent of all agent and model tools.
    site.permitSyntheticLogin();
    await firstLogin.executeJavaScriptInIsolatedWorld(9471, [{ code: 'document.querySelector("button").click()' }]);
    const privatePage = () => firstLogin.getURL() === site.url && !firstLogin.isLoading() &&
      firstLogin.getTitle() === 'Private case 42';
    await until('OIDC callback', privatePage);
    assert.deepEqual(site.counters(), { logins: 1, grants: 1 });
    const preview = await shell('accessControl.preparePreview', requestId, tab.id, 'landmark');
    assert.ok(preview.payload, preview.extractionError?.code);
    assert.ok(JSON.stringify(preview.payload.fields).includes(site.secretMarker));
    assert.ok((await shell('accessControl.approveOnce', requestId, preview.previewHash)).ok);
    const result = await agent.call('get_result', { requestId });
    assert.ok(JSON.stringify(result.fields).includes(site.secretMarker));
    await agent.call('get_result', { requestId }, 'PERMISSION_DENIED');
    console.log('✓ OIDC code + PKCE, private preview, approved read and replay denial');
    const snap = await agent.call('observe_page');
    assert.ok(snap.contentWithheld && !snap.visibleText && snap.refs.some((r) => r.locked));
    await review(ui, shell, tab);
    if (fixture) assert.equal(fixture.calls(), 3);
    const peer = startMcp(await pair(socket, 'Case reviewer', null, shell));
    clients.push(peer);
    await peer.initialize();
    const paired = (await shell('accessControl.getState')).pairedClients;
    const owner = paired.find((client) => client.assignedTabId === tab.id);
    const recipient = paired.find((client) => client.clientId !== owner.clientId);
    const offer = await agent.call('observe_page', { handoffTask: 'verify' });
    assert.ok(await shell('accessControl.transferTask', owner.clientId, owner.task.taskId,
      offer.handoff.handoffId, recipient.clientId));
    await agent.call('observe_page', {}, 'TAB_NOT_ASSIGNED');
    const received = await peer.call('observe_page');
    assert.equal(received.handoff.stage, 'accepted');
    assert.ok(received.contentWithheld && !JSON.stringify(received).includes(site.secretMarker));
    await peer.call('get_result', { requestId }, 'PERMISSION_DENIED');
    assert.equal(received.handoff.workflowId, offer.handoff.workflowId);
    console.log('✓ Paired MCP task transfer preserved the SSO tab without transferring the approved read');
    const other = await shell('tabs.create', site.url, 'staging');
    const otherLogin = await until('independent partition challenge', login);
    assert.notEqual(otherLogin.session, firstLogin.session);
    assert.ok(!JSON.stringify(await shell('tabs.list')).includes(site.secretMarker));
    await shell('tabs.close', other.id);
    site.expireApplicationSession();
    firstLogin.reloadIgnoringCache();
    await until('SSO session reuse', () => site.counters().grants === 2 && privatePage());
    assert.deepEqual(site.counters(), { logins: 1, grants: 2 });
    console.log('✓ Separate workspace challenged, original workspace reauthenticated without a second login');
    await shell('tabs.activate', tab.id);
    const expired = await peer.call('request_read', { purpose: 'Check expiration', waitTimeoutMs: 0 });
    const pending = await shell('accessControl.preparePreview', expired.requestId, tab.id, 'landmark');
    assert.ok(pending.payload && pending.previewHash);
    // Only the synthetic test partition is cleared. The user's existing sessions are never opened.
    await firstLogin.session.clearStorageData({ storages: ['cookies'] });
    site.expireApplicationSession();
    firstLogin.reloadIgnoringCache();
    await until('expired identity provider session', () => login() === firstLogin);
    const stale = await shell('accessControl.checkFreshness', expired.requestId);
    assert.ok(stale?.stale);
    assert.equal((await peer.call('get_status', { requestId: expired.requestId })).handoffReason, 'need_login');
    assert.equal((await shell('accessControl.approveOnce', expired.requestId, pending.previewHash)).ok, false);
    await peer.call('get_result', { requestId: expired.requestId }, 'PERMISSION_DENIED');
    await peer.call('cancel_request', { requestId: expired.requestId });
    assert.ok(existsSync(path.join(profile, 'intra-runtime.sqlite')), 'SQLite not initialized');
    for (const name of ['intra-runtime.sqlite', 'intra-runtime.sqlite-wal', 'audit-stream.jsonl']) {
      const file = path.join(profile, name);
      if (existsSync(file)) assert.ok(!readFileSync(file).includes(site.secretMarker), 'Private marker persisted');
    }
    console.log('✓ Expired SSO invalidated the private preview. No private marker in SQLite, WAL or audit.');
    if (fixture) await verifyModelSave(ui, shell);

  } finally {
    for (const client of clients) client.close();
    site.close();
    fixture?.server.closeAllConnections();
    fixture?.server.close();
  }
}

app.whenReady().then(run).then(() => app.exit(0), (error) => {
  // Do not print provider responses, interaction URLs, cookies, claims or stack traces.
  console.error(error.code === 'ERR_ASSERTION' || error.message?.startsWith('Timed out waiting for ')
    ? error.message.slice(0, 150) : 'Enterprise acceptance failed: ' + error.name);
  app.exit(1);
});
