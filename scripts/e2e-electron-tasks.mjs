import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow, webContents } from 'electron';

export async function until(description, check, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  do {
    const result = await check();
    if (result) return result;
    await delay(30);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${description}`);
}

function createTaskServer() {
  const waiting = new Map();
  const server = http.createServer((req, res) => {
    const route = /^\/(start|work|popup)\/([ABC])$/.exec(req.url);
    if (!route) return res.writeHead(404).end();
    const [, page, id] = route;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (page === 'popup') {
      const matched = req.headers.cookie === 'workspace=' + id;
      return res.end(`<title>${matched ? 'correct account' : 'wrong account'}</title>`);
    }
    if (page === 'start') res.setHeader('Set-Cookie', `workspace=${id}; HttpOnly; Path=/`);
    const render = () => res.end(`<!DOCTYPE html>
      <title>Workspace ${id}</title>
      <style>html { scroll-behavior: smooth }</style>
      <nav>${Array.from({ length: 15 }, (_, i) => `<button type="button">Page ${i}</button>`).join('')}</nav>
      <main data-intra-tenant="${id}" data-intra-record-id="case-${id}" style="height:3000px">
        <h1>Case ${id}</h1>
        <form><input id="draft" aria-label="Draft ${id}"></form>
        <a href="/popup/${id}" target="_blank">Details</a>
      </main><footer><button type="button">Outside the case</button></footer>`);
    // Neither navigation can finish until both real clients have reached the server.
    if (page === 'work') waiting.set(id, render);
    else render();
  });
  return { server, waiting };
}

export async function pair(socketPath, label, tab, shell, scopes = ['read_airlock', 'browser_actions']) {
  const socket = net.createConnection(socketPath);
  const lines = createInterface({ input: socket });
  try {
    await once(socket, 'connect');
    const response = once(lines, 'line', { signal: AbortSignal.timeout(5000) });
    socket.write(JSON.stringify({ id: label, method: 'pairing.request', params: { clientLabel: label } }) + '\n');
    const [line] = await response;
    const { result } = JSON.parse(line);
    assert.equal(result.status, 'pending_user');
    const approval = await shell('accessControl.confirmPairing', result.pairingId, true,
      scopes, tab?.id);
    assert.equal(approval.approved, true);
    assert.equal(!!approval.tabAssigned, !!tab);
    const config = JSON.parse(approval.mcpConfigJson).mcpServers.intra;
    assert.equal(config.env.INTRA_SOCKET_PATH, socketPath);
    return config;
  } finally {
    lines.close();
    socket.destroy();
  }
}

// One stdio process per client, with the exact configuration returned by the desktop host.
// The pairing credentials stay in memory. Never include config or wire payloads in failures.
export function startMcp(config) {
  const child = spawn(config.command, config.args, {
    env: { PATH: process.env.PATH, ...config.env },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const lines = createInterface({ input: child.stdout });
  let seq = 0;
  async function rpc(method, params = {}) {
    const id = ++seq;
    const response = once(lines, 'line', { signal: AbortSignal.timeout(12000) });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params, id }) + '\n');
    const [line] = await response;
    const reply = JSON.parse(line);
    assert.equal(reply.id, id);
    assert.ok(reply.result, method);
    return reply.result;
  }
  return {
    async initialize(toolCount = 10, protocolVersion = '2024-11-05', expected = protocolVersion) {
      const hello = await rpc('initialize', { protocolVersion });
      assert.equal(hello.protocolVersion, expected);
      assert.deepEqual(hello.capabilities, { tools: {} });
      child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
      await this.checkTools(toolCount);
    },
    async checkTools(toolCount) {
      const tools = (await rpc('tools/list')).tools;
      assert.equal(tools.length, toolCount);
      assert.equal(tools.some((t) => t.name === 'intra_observe_page'), toolCount === 10);
    },
    async call(name, args = {}, expectedError) {
      const result = await rpc('tools/call', { name: 'intra_' + name, arguments: args });
      const value = JSON.parse(result.content[0].text);
      if (expectedError && value.ok === false) {
        assert.equal(value.code, expectedError, name);
        return value;
      }
      assert.equal(value.error, expectedError, name);
      assert.equal(Boolean(result.isError), Boolean(expectedError), name);
      if (!expectedError) assert.notEqual(value.ok, false, `${name}: ${value.code}`);
      return value;
    },
    close() {
      lines.close();
      child.stdin.end();
      child.kill();
    },
  };
}

function guestPage(url) {
  return until(url, () => webContents.getAllWebContents().find(
    (wc) => wc.getURL() === url && !wc.isLoading(),
  ));
}

function inspect(wc, code) {
  return wc.executeJavaScriptInIsolatedWorld(9471, [{ code }]);
}

async function observe(client, tab, options) {
  const snapshot = await client.call('observe_page', options);
  assert.equal(snapshot.tabId, tab.id);
  assert.equal(snapshot.contentWithheld, true);
  assert.equal(snapshot.visibleText, '');
  const target = (tag) => {
    const ref = snapshot.refs.find((r) => r.tag.toLowerCase() === tag && !r.locked)?.ref;
    assert.ok(ref, `Expected an unlocked ${tag}`);
    return { ref, stateFingerprint: snapshot.stateFingerprint };
  };
  return { draft: target('input'), popup: target('a') };
}

// Use the trusted React shell for UI gestures. Inspect web content only in an isolated world.
async function control(host, selector, click = false) {
  await until('visible ' + selector, () => host.webContents.executeJavaScript(`
    (() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el || el.disabled || !el.checkVisibility({visibilityProperty: true}) ||
          el.closest('[inert]') || !el.offsetWidth) return false;
      if (${click}) { el.scrollIntoView({block:'nearest'}); el.click(); }
      return true;
    })()
  `));
}

async function settingsControl(host, selector, labels) {
  await until('visible ' + labels[0], () => host.webContents.executeJavaScript(`
    (() => {
      const button = [...document.querySelectorAll(${JSON.stringify(selector)})].find(
        el => ${JSON.stringify(labels)}.includes(el.textContent.trim()));
      if (!button || button.disabled || !button.offsetWidth || button.closest('[inert]')) return false;
      button.scrollIntoView({ block: 'nearest' });
      button.click();
      return true;
    })()
  `));
}

async function openTools(host) {
  await control(host, '.settings-launcher', true);
  await settingsControl(host, '.settings-dialog nav button', ['工具与权限', 'Tools & access']);
}

async function exerciseConnectionCheck(host) {
  const view = host.webContents;
  const button = '[data-action="check-connection"]';
  const status = '[data-testid="connection-check"]';
  const current = () => view.executeJavaScript(`(() => {
    const row = document.querySelector('${status}');
    if (!row) return null;
    const {attempt, reason, online, paired} = row.dataset;
    return {attempt, reason, online, paired, disabled: document.querySelector('${button}').disabled};
  })()`);
  async function completed(attempt, expected = 'online') {
    let last;
    await until('connection check #' + attempt, async () => {
      last = await current();
      return last?.attempt === String(attempt);
    }).catch((error) => {
      console.error('Last self-check state', last);
      throw error;
    });
    assert.equal(last.reason, expected, 'connection check #' + attempt + ' returned ' + last.reason);
    assert.equal(last.disabled, false);
    assert.equal(last.online, String(expected === 'online'));
    if (expected === 'online') assert.equal(last.paired, '0');
    await control(host, status);
  }
  await openTools(host);
  await completed(0);
  // Match each attempt, even if the previous result was also online.
  for (let attempt = 1; attempt <= 5; attempt++) {
    await control(host, button, true);
    await completed(attempt);
  }

  // Hold one reply on the trusted test shell only. The following attempt must
  // traverse the real IPC handler and socket before we release the late failure.
  let release;
  view.ipc.handleOnce('ac:checkConnection', () => new Promise((resolve) => { release = resolve; }));
  try {
    await control(host, button, true);
    await until('held self-check', async () => release && (await current())?.disabled);
    await completed(6, 'ipc_timeout');
    await control(host, button, true);
    await completed(7);
  } finally {
    release?.({ hostOnline: false, reason: 'socket_timeout', frozen: false, clients: [] });
  }
  // Flush the IPC round trip and allow React to commit before checking for stale updates.
  assert.equal(await view.executeJavaScript(`
    window.intra.accessControl.checkConnection().then(({hostOnline}) =>
      new Promise(resolve => setTimeout(() => resolve(hostOnline), 0)))
  `), true);
  await completed(7);
  console.log('✓ Socket check, five rechecks, stalled IPC timeout, real retry and late-reply isolation');
}

async function exerciseOnboarding(host, shell) {
  await exerciseConnectionCheck(host);
  await control(host, '.settings-pane header button.icon-btn', true);
  await control(host, '.settings-launcher', true);
  await settingsControl(host, '.settings-dialog nav button', ['功能演示', 'Demos']);
  await settingsControl(host, '.settings-pane button', ['模拟请求', 'Simulate read']);
  const state = () => shell('accessControl.getState');
  const preview = await until('sample approval', async () => {
    const view = (await state()).activePreview;
    return view?.payload && view;
  });
  const tab = (await shell('tabs.list')).tabs.find((t) => t.id === preview.tabId);
  assert.ok(tab.url.includes('fixture-error-dashboard-sanitized.html'));
  const count = preview.selectedFieldKeys.length;
  assert.ok(count > 1);
  await control(host, '[data-action="edit-fields"]', true);
  await control(host, '[data-action="include-field"]:checked', true);
  await until('one fewer field', async () => (await state()).activePreview?.selectedFieldKeys.length === count - 1);
  assert.equal((await state()).taskResults.length, 0);
  await control(host, '[data-action="approve-once"]', true);
  const card = `.task-result-card[data-request-id="${preview.requestId}"][data-status="consumed"]`;
  await control(host, card + ' [data-action="locate-result"]', true);
  const receipt = (await state()).taskResults[0];
  assert.equal(receipt.approvedFields, count - 1);
  const page = await guestPage(tab.url);
  await until('highlighted example evidence', () => inspect(page, '!!document.querySelector("[data-intra-evidence-ring]")'));
  assert.equal((await shell('accessControl.checkConnection')).clients.length, 0);
  await shell('tabs.close', tab.id);
  await control(host, card + ' [role="status"]');
  assert.equal((await state()).taskResults[0].stale, true);
  console.log('✓ Cold start, socket self-check, sample review, field removal, one-time delivery and result-card highlight');
}

async function exerciseEvidence(host, shell, socket, restart) {
  const before = await shell('accessControl.getState');
  const previous = before.deliveryAudits.find((entry) => entry.decision === 'delivered_once');
  assert.equal(Boolean(previous), restart, 'expected the previous delivery receipt only after restart');
  if (!restart) await exerciseOnboarding(host, shell);
  const sample = await shell('tabs.openErrorConsoleSample');
  await guestPage(sample.url);
  const reader = startMcp(await pair(socket, 'Evidence reader', null, shell, ['read_airlock']));
  try {
    await reader.initialize(5, '2099-01-01', '2025-11-25');
    const { requestId } = await reader.call('request_read', { purpose: 'Review issue', waitTimeoutMs: 0 });
    const preview = await until('approval preview', async () => {
      const { activePreview } = await shell('accessControl.getState');
      return activePreview?.requestId === requestId && activePreview.payload && activePreview;
    });
    assert.equal(preview.tabId, sample.id);
    const approved = await shell('accessControl.approveOnce', requestId, preview.previewHash);
    assert.equal(approved.ok, true);
    await control(host, '.chat-header .intra-segmented__item', true);
    const card = `.task-result-card[data-request-id="${requestId}"]`;
    await control(host, card + '[data-status="approved_ready"]');
    assert.ok(!await host.webContents.executeJavaScript(`!!document.querySelector('${card} [data-action="locate-result"]')`));
    const check = await shell('accessControl.checkConnection');
    assert.ok(check.hostOnline && check.clients.some((c) => c.toolCount === 5 && c.lastSeenAt && !c.pageContent && !c.assignedTabId));
    const { evidenceId } = await reader.call('get_result', { requestId });
    assert.equal(evidenceId, preview.payload.evidenceId);
    await control(host, card + '[data-status="consumed"] [data-action="locate-result"]');
    await reader.call('get_result', { requestId }, 'PERMISSION_DENIED');
    assert.equal((await reader.call('locate_evidence', { evidenceId })).located, true);
    if (restart) {
      assert.ok(previous.sourceAnchorRef);
      assert.notEqual(previous.sourceAnchorRef, evidenceId);
      const stale = await shell('accessControl.locateEvidence', previous.sourceAnchorRef);
      assert.equal(stale.located, false);
      assert.equal(stale.stale, true);
      assert.equal(stale.source, undefined);
      process.stdout.write('✓ Electron restart passed (SQLite receipt, same source, distinct evidence ID, stale old anchor, live new anchor).\n');
    }
  } finally {
    reader.close();
  }
}

async function exerciseSnapshots(shell, first, second, tab) {
  const page = await guestPage(tab.url);
  const check = async () => (await shell('accessControl.checkConnection')).clients.find((c) => c.assignedTabId === tab.id);
  const client = await check();
  assert.ok(client.toolCount === 10 && !client.pageContent);
  const read = (region, sinceFingerprint) => first.call('observe_page', { region, sinceFingerprint });
  const full = await read('full');
  const main = await read('main');
  assert.ok(main.contentWithheld && !main.visibleText && main.refs.length === 2);
  assert.ok(main.refs.length < full.refs.length);
  assert.deepEqual(main.refs, full.refs.filter((r) => ['input', 'a'].includes(r.tag.toLowerCase())));
  assert.ok(!JSON.stringify(main).includes('nodeToken'));
  await second.call('observe_page', { region: 'main', sinceFingerprint: main.stateFingerprint }, 'STALE_OBSERVATION');
  const steady = await read('main', main.stateFingerprint);
  assert.deepEqual(steady.delta, { added: [], changed: [], removed: [] });
  assert.equal(steady.refs.length, 0);
  const sizes = [full, main, steady].map((data) => Buffer.byteLength(JSON.stringify(data)));
  assert.ok(sizes[0] > sizes[1] && sizes[1] > sizes[2]);
  await inspect(page, `document.querySelector('main').insertAdjacentHTML('beforeend', '<button type="button" id="local">Filter</button>')`);
  const added = await read('main', steady.stateFingerprint);
  assert.equal(added.delta.added.length, 1);
  const ref = added.delta.added[0];
  assert.equal(added.refs[0].ref, ref);
  await inspect(page, `document.querySelector('#local').textContent = 'Show more'`);
  const changed = await read('main', added.stateFingerprint);
  assert.deepEqual(changed.delta.changed, [ref]);
  await inspect(page, `document.querySelector('#local').remove()`);
  const removed = await read('main', changed.stateFingerprint);
  assert.deepEqual(removed.delta.removed, [ref]);
  assert.equal(removed.refs.length, 0);
  await first.call('observe_page', { region: 'dialog' }, 'REGION_UNAVAILABLE');
  const form = await read('form');
  assert.equal(form.refs.length, 1);
  await inspect(page, `const draft = document.querySelector('#draft'); draft.replaceWith(draft.cloneNode(true))`);
  await first.call('fill', { ref: form.refs[0].ref, stateFingerprint: form.stateFingerprint, value: 'wrong node' },
    'STALE_REF_FINGERPRINT_MISMATCH');
  assert.equal(await inspect(page, 'document.querySelector("#draft").value'), '');
  await inspect(page, `document.querySelector('form').insertAdjacentHTML('beforeend', '<button>Continue</button>')`);
  const withSubmit = await read('form');
  assert.equal(withSubmit.refs.at(-1).lockReason, 'destructive_or_submit');
  await inspect(page, `document.querySelector('form button').remove()`);
  await inspect(page, `document.body.insertAdjacentHTML('beforeend', '<dialog open><button type="button">Details</button></dialog>')`);
  const dialog = await read('dialog');
  assert.equal(dialog.refs.length, 1);
  await inspect(page, `document.querySelector('dialog').remove()`);
  const viewport = await read('viewport');
  assert.ok(viewport.refs.length && viewport.refs.length < full.refs.length);

  const changeScopes = async (scopes) => {
    assert.ok(await shell('accessControl.updateClientScopes', client.clientId, scopes));
    await first.checkTools(scopes.includes('browser_actions') ? 10 : 5);
  };
  const actions = ['read_airlock', 'browser_actions'];
  await changeScopes([...actions, 'page_content']);
  assert.equal((await check()).pageContent, true);
  const permitted = await read('main');
  assert.ok(permitted.visibleText.includes('Case A') && !permitted.visibleText.includes('Outside the case'));
  const unchanged = await read('main', permitted.stateFingerprint);
  assert.ok(!unchanged.delta.textChanged && !unchanged.visibleText);
  await inspect(page, `document.querySelector('h1').textContent = 'Updated title'`);
  const updated = await read('main', unchanged.stateFingerprint);
  assert.ok(updated.delta.textChanged && updated.visibleText.includes('Updated title'));
  await changeScopes(actions);
  await first.call('observe_page', { region: 'main', sinceFingerprint: updated.stateFingerprint }, 'STALE_OBSERVATION');
  assert.equal((await read('main')).visibleText, '');
  assert.equal((await check()).pageContent, false);
  await changeScopes(['read_airlock']);
  assert.equal(await check(), undefined);
  await first.call('observe_page', {}, 'SCOPE_DENIED');
  await changeScopes(actions);
  await first.call('observe_page', {}, 'TAB_NOT_ASSIGNED');
  assert.ok(await shell('accessControl.assignClientTab', client.clientId, tab.id));
  console.log('✓ Scoped snapshots, DOM deltas, node replacement, permissions and downgrade. Compact JSON bytes (full / main / unchanged)', sizes.join(' / '));
}

// The selected tab is still A, but another native window now owns the keyboard.
// No production code should bring Intra back to the front for background work.
async function exerciseInactiveHost(host, shell, client, tab) {
  const peer = new BrowserWindow({
    width: 360, height: 160, show: false, title: 'Intra focus test',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  try {
    await peer.loadURL('about:blank');
    peer.show();
    peer.focus();
    await until('another window owns keyboard focus', () => peer.isFocused() && !host.isFocused());
    let unexpectedFocus = false;
    const onFocus = () => { unexpectedFocus = true; };
    host.on('focus', onFocus);
    try {
      const page = await guestPage(tab.url);
      const refs = await observe(client, tab);
      await client.call('fill', { ...refs.draft, value: 'inactive draft' });
      assert.equal(await inspect(page, 'document.getElementById("draft").value'), 'inactive draft');
      await client.call('scroll', { direction: 'down', amount: 250 });
      assert.equal(await inspect(page, 'scrollY'), 250);
      assert.equal((await shell('tabs.list')).activeTabId, tab.id);
      assert.ok(peer.isFocused() && !host.isFocused() && !unexpectedFocus);
    } finally {
      host.off('focus', onFocus);
    }
    console.log('✓ Inactive window stayed inactive while the selected task tab filled and scrolled');
  } finally {
    // End the inactive-window measurement before returning focus in test teardown.
    if (!host.isDestroyed() && peer.isFocused()) {
      host.focus();
      await until('test shell owns focus again', () => host.isFocused() && !peer.isFocused());
    }
    peer.destroy();
  }
}

async function exerciseSafeActions(shell, client, tab) {
  const page = await guestPage(tab.url);
  const assigned = async () => (await shell('accessControl.getState')).pairedClients.find(c => c.assignedTabId === tab.id);
  const owner = await assigned();
  const version = (await shell('tabs.list')).tabs.find(t => t.id === tab.id).documentVersion;
  assert.equal((await shell('accessControl.simulatePolicy', owner.clientId, tab.id, version)).decision, 'abstain');
  assert.equal(await shell('accessControl.simulatePolicy', owner.clientId, tab.id, 'stale'), null);
  const resume = async () => {
    const { task } = await assigned();
    assert.equal(task.status, 'paused_human');
    assert.equal(task.pauseReason, 'unknown');
    await client.call('observe_page', {}, 'HUMAN_TAKEOVER_ACTIVE');
    assert.ok(await shell('accessControl.setTaskPaused', owner.clientId, task.taskId, false));
  };
  const draft = (await observe(client, tab)).draft;
  await inspect(page, `document.querySelector('main').insertAdjacentHTML('beforeend',
    '<div id="cover" style="position:fixed;inset:0;z-index:9999;background:white"></div>')`);
  await client.call('fill', { ...draft, value: 'blocked' }, 'CONTROL_OBSCURED');
  assert.equal(await inspect(page, 'document.querySelector("#draft").value'), '');
  await inspect(page, `document.querySelector('#cover').remove();
    document.querySelector('#draft').setAttribute('aria-disabled','true');
    setTimeout(() => document.querySelector('#draft').removeAttribute('aria-disabled'), 550);`);
  await client.call('fill', { ...draft, value: 'after wait' });
  await inspect(page, `document.querySelector('#draft').addEventListener('input', e => {
    setTimeout(() => { e.target.value = ''; }, 20);
  }, { once: true })`);
  await client.call('fill', { ...(await observe(client, tab)).draft, value: 'rollback' }, 'ACTION_OUTCOME_UNKNOWN');
  await resume();
  await inspect(page, `window.clicks = 0;
    document.querySelector('a').addEventListener('click', e => { e.preventDefault(); window.clicks++; })`);
  const link = (await observe(client, tab)).popup;
  await client.call('click', link, 'ACTION_OUTCOME_UNKNOWN');
  await client.call('click', link, 'HUMAN_TAKEOVER_ACTIVE');
  assert.equal(await inspect(page, 'window.clicks'), 1);
  await resume();
  console.log('✓ Policy preview, covered and temporary disabled controls, rollback and single click with unknown outcome');
}

const foregroundRounds = 200;

async function exerciseTasks(host, shell, base, waiting, socketPath, clients) {
  const create = async (id, partition) => {
    const url = base + '/start/' + id;
    const tab = await shell('tabs.create', url, partition);
    await guestPage(url);
    return tab;
  };
  const a = await create('A', 'prod');
  const b = await create('B', 'staging');
  assert.notEqual(a.partition, b.partition);
  for (const [label, tab] of [['Agent A', a], ['Agent B', b]]) {
    const client = startMcp(await pair(socketPath, label, tab, shell));
    clients.push(client);
    await client.initialize();
  }
  const [first, second] = clients;
  // Exercise the actual Action panel and preload path before measuring foreground input.
  const clickControl = async (tab, action) => {
    const selector = '.browser-task[data-tab-id="' + tab.id + '"] [data-action="' + action + '"]';
    await control(host, selector, true);
  };
  await host.webContents.executeJavaScript('document.querySelector(".chat-header .intra-segmented__item").click()');
  await clickControl(a, 'follow');
  await until('follow switches to A', async () => (await shell('tabs.list')).activeTabId === a.id);
  await clickControl(a, 'pause');
  await clickControl(a, 'resume');
  await until('handback from Action', async () => (await shell('accessControl.getState')).pairedClients
    .some((client) => client.assignedTabId === a.id && client.task?.status === 'ready'));
  await exerciseSnapshots(shell, first, second, a);
  await exerciseSafeActions(shell, first, a);
  const landing = await shell('tabs.create');
  await openTools(host);
  await control(host, '[data-testid="client-check"][data-tools="5"][data-tab-id=""][data-page-content="false"]');
  await control(host, `[data-testid="client-check"][data-tools="10"][data-tab-id="${a.id}"][data-page-content="false"]`);
  await control(host, '.settings-pane header button.icon-btn', true);
  await shell('tabs.close', landing.id);
  const c = await create('C', 'browsing');
  const editor = await guestPage(base + '/start/C');
  await until('active editor view', () => host.contentView.children.some(
    (view) => view.webContents === editor && view.getVisible(),
  ));
  // Establish native activation before selecting the guest responder. Never
  // reactivate the app or refocus any view once the measurement has started.
  host.show();
  host.focus();
  await until('native host activation', () => host.isFocused() && BrowserWindow.getFocusedWindow() === host);
  editor.focus();
  await inspect(editor, 'document.querySelector("#draft").focus()');
  await until('keyboard focus in C', () => host.isFocused() && editor.isFocused() &&
    inspect(editor, 'document.hasFocus() && document.activeElement === document.getElementById("draft")'));
  await inspect(editor, `
    window.blurs = 0;
    window.addEventListener('blur', () => window.blurs++, true);
  `);
  await host.webContents.executeJavaScript(`
    window.switches = 0;
    window.stopCounting = window.intra.tabs.onUpdated(({activeTabId}) => {
      if (activeTabId !== ${JSON.stringify(c.id)}) window.switches++;
    });
    true;
  `);
  let typed = '';
  const start = performance.now();
  const timeline = [];
  const watch = (emitter, event, label) => {
    const callback = () => timeline.push([label, Math.round(performance.now() - start)]);
    emitter.on(event, callback);
    return () => emitter.off(event, callback);
  };
  const unsubscribe = [
    watch(app, 'did-resign-active', 'app-inactive'),
    watch(app, 'did-become-active', 'app-active'),
    watch(host, 'blur', 'host-blur'),
    watch(host, 'focus', 'host-focus'),
    watch(editor, 'blur', 'editor-blur'),
    watch(editor, 'focus', 'editor-focus'),
  ];
  const checkFocus = (stage) => {
    if (timeline.length || !host.isFocused() || !editor.isFocused()) {
      console.error('Focus diagnostics', {
        stage,
        elapsedMs: Math.round(performance.now() - start),
        appDeactivated: timeline.some(([label]) => label === 'app-inactive'),
        anyHostWindowFocused: !!BrowserWindow.getFocusedWindow(),
        editorFocused: editor.isFocused(),
        hostVisible: host.isVisible(),
        timeline,
      });
    }
    assert.ok(host.isFocused(), 'Desktop window lost OS focus during ' + stage);
    assert.ok(editor.isFocused(), 'C lost keyboard focus during ' + stage);
    assert.equal(timeline.length, 0, 'Focus changed during ' + stage);
  };
  const type = () => {
    checkFocus('background work');
    typed += 'x';
    editor.sendInputEvent({ type: 'char', keyCode: 'x' });
  };
  const navigating = Promise.all([
    first.call('navigate', { url: base + '/work/A' }),
    second.call('navigate', { url: base + '/work/B' }),
  ]);
  await Promise.race([until('simultaneous navigations', () => waiting.size === 2), navigating]);
  assert.equal(waiting.size, 2);
  type();
  for (const render of waiting.values()) render();
  const [navA, navB] = await navigating;
  assert.equal(navA.tabId, a.id);
  assert.equal(navB.tabId, b.id);
  const pageA = await guestPage(base + '/work/A');
  const pageB = await guestPage(base + '/work/B');
  let refsA, refsB;
  for (let i = 0; i < foregroundRounds; ++i) {
    const observing = Promise.all([observe(first, a), observe(second, b)]);
    type();
    [refsA, refsB] = await observing;
  }
  refsA = await observe(first, a, { region: 'main' });
  const writing = Promise.all([
    first.call('fill', { ...refsA.draft, value: 'draft one' }),
    second.call('fill', { ...refsB.draft, value: 'draft two' }),
  ]);
  type();
  await writing;
  checkFocus('concurrent fill');
  const draft = 'document.querySelector("#draft").value';
  assert.equal(await inspect(pageA, draft), 'draft one');
  assert.equal(await inspect(pageB, draft), 'draft two');
  await first.call('observe_page', { tabId: b.id }, 'TAB_NOT_ASSIGNED');

  const assigned = async (tab) => (await shell('accessControl.getState')).pairedClients
    .find((client) => client.assignedTabId === tab.id);
  const { clientId, task } = await assigned(a);
  const pause = (paused) => shell('accessControl.setTaskPaused', clientId, task.taskId, paused);
  assert.equal(await pause(true), true);
  assert.equal((await assigned(a)).task.status, 'paused_human');
  await first.call('fill', { ...refsA.draft, value: 'blocked' }, 'HUMAN_TAKEOVER_ACTIVE');
  await first.call('observe_page', {}, 'HUMAN_TAKEOVER_ACTIVE');
  checkFocus('blocked actions');
  await second.call('scroll', { direction: 'down', amount: 250 });
  checkFocus('background scroll dispatch');
  assert.equal(await inspect(pageB, 'scrollY'), 250, 'background scroll must finish before returning');
  assert.equal(await inspect(pageA, draft), 'draft one');
  checkFocus('background scroll completion');
  assert.equal(await pause(false), true);
  checkFocus('handback');
  refsA = await observe(first, a);
  await first.call('click', refsA.popup);
  const popup = await guestPage(base + '/popup/A');
  checkFocus('background popup');
  assert.equal(popup.getTitle(), 'correct account');
  assert.equal(popup.session, pageA.session);
  const child = (await shell('tabs.list')).tabs.find((tab) => tab.url === popup.getURL());
  assert.equal(child.partition, a.partition);
  await first.call('observe_page', { tabId: child.id }, 'TAB_NOT_ASSIGNED');
  // Transfer a real, already edited document. The draft stays in the tab, out of the envelope.
  const reviewer = await assigned(b);
  assert.ok(await shell('accessControl.endTask', reviewer.clientId, reviewer.task.taskId));
  await control(host, `.task-result-card[data-task-id="${reviewer.task.taskId}"][data-status="ended"]`);
  const summary = (await shell('accessControl.getState')).taskResults[0];
  assert.equal(summary.drafts, 1);
  assert.ok(summary.completed > 0 && !JSON.stringify(summary).includes('draft two'));
  const offer = await first.call('observe_page', { handoffTask: 'draft' });
  assert.equal(offer.handoff.stage, 'offered');
  assert.ok(!JSON.stringify(offer.handoff).includes('draft one'));
  assert.ok(await shell('accessControl.transferTask', clientId, task.taskId,
    offer.handoff.handoffId, reviewer.clientId));
  await first.call('observe_page', {}, 'TAB_NOT_ASSIGNED');
  await second.call('scroll', { direction: 'down' }, 'HANDOFF_OBSERVE_REQUIRED');
  const accepted = await second.call('observe_page');
  assert.equal(accepted.handoff.stage, 'accepted');
  assert.equal(accepted.handoff.workflowId, offer.handoff.workflowId);
  assert.equal(accepted.handoff.nextTask, 'draft');
  assert.ok(accepted.contentWithheld && !accepted.visibleText);
  assert.notEqual(accepted.stateFingerprint, offer.stateFingerprint);
  assert.equal(await inspect(pageA, draft), 'draft one');
  const field = accepted.refs.find((r) => r.tag.toLowerCase() === 'input' && !r.locked);
  await second.call('fill', { ref: field.ref, stateFingerprint: accepted.stateFingerprint, value: 'reviewed' });
  assert.equal(await inspect(pageA, draft), 'reviewed');
  assert.equal(await inspect(pageB, draft), 'draft two');
  const back = await second.call('observe_page', { handoffTask: 'verify' });
  assert.ok(await shell('accessControl.transferTask', reviewer.clientId, (await assigned(a)).task.taskId,
    back.handoff.handoffId, clientId));
  await inspect(pageA, 'document.querySelector("main").dataset.intraRecordId = "case-other"');
  await first.call('observe_page', {}, 'SOURCE_STATE_CHANGED');
  assert.ok(!(await assigned(a)));
  checkFocus('task transfer');
  assert.ok(await shell('accessControl.assignClientTab', reviewer.clientId, b.id));
  process.stdout.write('✓ Two-way MCP handoff passed (draft continuity, new refs, stale SPA record rejection).\n');
  assert.equal(await shell('accessControl.revokeClient', clientId), true);
  await first.call('observe_page', {}, 'PERMISSION_DENIED');
  await observe(second, b);
  checkFocus('revocation');

  // Changing only a tenant anchor in a live SPA must invalidate a handback.
  const peer = await assigned(b);
  const peerControl = [peer.clientId, peer.task.taskId];
  assert.equal(await shell('accessControl.setTaskPaused', ...peerControl, true), true);
  await inspect(pageB, 'document.querySelector("main").dataset.intraTenant = "new-account"');
  assert.equal(await shell('accessControl.setTaskPaused', ...peerControl, false), false);
  await second.call('observe_page', {}, 'HUMAN_TAKEOVER_ACTIVE');
  checkFocus('rejecting cross-tenant handback');
  await clickControl(b, 'end');
  await control(host, `.task-result-card[data-task-id="${peer.task.taskId}"][data-status="ended"]`);
  await until('task removed from Action', async () => !(await assigned(b)));
  await second.call('observe_page', {}, 'TAB_NOT_ASSIGNED');
  assert.equal(await inspect(pageB, draft), 'draft two', 'ending a task must preserve the draft');
  type();
  await until('all foreground input', async () => await inspect(editor, draft) === typed);
  assert.equal(await inspect(editor, 'window.blurs'), 0);
  assert.equal(await host.webContents.executeJavaScript('window.stopCounting(); window.switches'), 0);
  assert.equal((await shell('tabs.list')).activeTabId, c.id);
  checkFocus('last foreground keystroke');
  for (const stop of unsubscribe) stop();

  // An explicit user switch is allowed. Closing the popup returns to its parent account.
  await shell('tabs.activate', child.id);
  await shell('tabs.close', child.id);
  assert.equal((await shell('tabs.list')).activeTabId, a.id);

  const recovery = await create('B', 'staging');
  const assign = () => shell('accessControl.assignClientTab', reviewer.clientId, recovery.id);
  assert.ok(await assign());
  const before = await observe(second, recovery);
  const current = async () => (await shell('tabs.list')).tabs.find(tab => tab.id === recovery.id);
  const failed = await guestPage(recovery.url);
  failed.forcefullyCrashRenderer();
  await until('renderer crash and task revocation', async () => (await current()).crashed && !(await assigned(recovery)));
  assert.equal(await assign(), false);
  await second.call('observe_page', {}, 'TAB_NOT_ASSIGNED');
  await control(host, '.tab-crash-recovery button', true);
  await until('manual recovery', async () => !(await current()).crashed);
  await second.call('observe_page', {}, 'TAB_NOT_ASSIGNED');
  assert.ok(await assign());
  await second.call('fill', { ...before.draft, value: 'stale' }, 'REF_SNAPSHOT_MISSING');
  await observe(second, recovery);
  assert.equal(await inspect(await guestPage(recovery.url), 'document.querySelector("#draft").value'), '');
  console.log('✓ Real renderer crash revoked assignment, manual reload required a new grant and observation');

  // A second native window deliberately changes OS focus. Run that scenario last
  // so destroying the key window cannot race the foreground typing measurement.
  await exerciseInactiveHost(host, shell, second, recovery);
}

export async function runPairedTaskE2E(profile, restart = false) {
  const { server, waiting } = createTaskServer();
  const clients = [];
  let host;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    const socket = process.platform === 'win32'
      ? `\\\\.\\pipe\\intra-runtime-${process.env.USERNAME}`
      : path.join(profile, 'intra-runtime.sock');
    assert.equal(app.getPath('userData'), profile);
    await import('../apps/browser/out/main/index.js');
    host = await until('desktop shell', () => BrowserWindow.getAllWindows().find(
      (win) => win.webContents.getURL().endsWith('/renderer/index.html') && !win.webContents.isLoading(),
    ));
    // Only the trusted local React shell can invoke the preload bridge. Web pages use world 9471.
    const shell = (method, ...args) => {
      assert.equal(host.webContents.getURL(), new URL('../apps/browser/out/renderer/index.html', import.meta.url).href);
      return host.webContents.executeJavaScript(`window.intra.${method}(...${JSON.stringify(args)})`);
    };
    await exerciseEvidence(host, shell, socket, restart);
    if (restart) return;
    await exerciseTasks(host, shell, base, waiting, socket, clients);
    console.log(`✓ Electron + 2 paired stdio MCP clients passed (parallel navigation, ${foregroundRounds} foreground typing rounds, zero blur or tab switches, draft isolation, takeover, popup, revocation, SPA tenant change, task release).`);
  } finally {
    for (const client of clients) client.close();
    host?.destroy();
    server.closeAllConnections();
    server.close();
  }
}
