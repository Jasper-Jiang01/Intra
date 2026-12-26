import assert from 'node:assert/strict';
import path from 'node:path';
import { app, BrowserWindow, webContents } from 'electron';
import { pair, startMcp, until } from './e2e-electron-tasks.mjs';

const profile = process.env.INTRA_E2E_PROFILE;
assert.ok(profile, 'Use pnpm test:e2e:live');
if (process.platform === 'win32') process.env.USERNAME = path.basename(profile);
app.setPath('userData', profile);
app.setPath('sessionData', profile);
delete process.env.INTRA_USER_DATA_DIR;
delete process.env.INTRA_AUTO_DEMO;
delete process.env.ELECTRON_RENDERER_URL;

async function run() {
  const socket = process.platform === 'win32'
    ? `\\\\.\\pipe\\intra-runtime-${process.env.USERNAME}`
    : path.join(profile, 'intra-runtime.sock');
  const clients = [];
  await import('../apps/browser/out/main/index.js');
  const host = await until('desktop shell', () => BrowserWindow.getAllWindows().find(
    (win) => win.webContents.getURL().endsWith('/renderer/index.html') && !win.webContents.isLoading(),
  ));
  const shell = (method, ...args) => {
    assert.equal(host.webContents.getURL(), new URL('../apps/browser/out/renderer/index.html', import.meta.url).href);
    return host.webContents.executeJavaScript(`window.intra.${method}(...${JSON.stringify(args)})`);
  };
  try {
    const open = async (url, title) => {
      console.log('Opening', url);
      const tab = await shell('tabs.create', url, 'browsing');
      const page = await until('HTTPS load', () => webContents.getAllWebContents().find(
        (wc) => wc.getURL() === url && !wc.isLoading(),
      ), 20000);
      assert.ok(title.test(page.getTitle()), 'Unexpected page or network error');
      return tab;
    };
    const simple = await open('https://example.com/', /Example Domain/);
    const first = startMcp(await pair(socket, 'Research', simple, shell));
    clients.push(first);
    await first.initialize();
    const snapshot = await first.call('observe_page');
    assert.equal(snapshot.tabId, simple.id);
    assert.ok(snapshot.contentWithheld && !snapshot.visibleText);
    const request = async () => (await first.call('request_read', {
      purpose: 'Review public documentation for acceptance testing', waitTimeoutMs: 0,
    })).requestId;
    const blocked = await request();
    const denied = await shell('accessControl.preparePreview', blocked, simple.id, 'initial');
    assert.equal(denied.extractionError?.code, 'MISSING_IDENTITY_ANCHOR');
    assert.ok(!denied.payload, 'Unknown page must fail closed');
    await first.call('cancel_request', { requestId: blocked });
    console.log('✓ Unknown page blocked and request cancelled');
    const docs = await open('https://docs.python.org/3/tutorial/index.html', /Python Tutorial/);
    const second = startMcp(await pair(socket, 'Review', null, shell));
    clients.push(second);
    await second.initialize();
    const paired = async () => (await shell('accessControl.getState')).pairedClients;
    const source = (await paired()).find((client) => client.assignedTabId === simple.id);
    const target = (await paired()).find((client) => client.clientId !== source.clientId);
    assert.ok(await shell('accessControl.assignClientTab', source.clientId, docs.id));
    await second.call('observe_page', {}, 'TAB_NOT_ASSIGNED');
    const offer = await first.call('observe_page', { handoffTask: 'verify' });
    assert.equal(offer.handoff.stage, 'offered');
    // Drive the actual transfer controls in the trusted desktop, never the remote document.
    await host.webContents.executeJavaScript('document.querySelector(".chat-header .intra-segmented__item").click()');
    await until('visible recipient selector', () => host.webContents.executeJavaScript(`
      (() => {
        const select = document.querySelector('.browser-task-handoff select');
        if (!select || select.closest('[inert]') || !select.offsetWidth || select.disabled) return false;
        select.value = ${JSON.stringify(target.clientId)};
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()
    `));
    await until('enabled transfer button', () => host.webContents.executeJavaScript(`
      (() => {
        const button = document.querySelector('[data-action="transfer"]');
        if (!button || button.disabled || !button.offsetWidth) return false;
        button.scrollIntoView({ block: 'nearest' });
        button.click();
        return true;
      })()
    `));
    await until('pending observation', async () => (await paired()).some(
      (c) => c.clientId === target.clientId && c.task?.handoff?.stage === 'pending',
    ));
    await first.call('observe_page', {}, 'TAB_NOT_ASSIGNED');
    await second.call('scroll', { direction: 'down' }, 'HANDOFF_OBSERVE_REQUIRED');
    const receipt = await second.call('observe_page');
    assert.equal(receipt.handoff.stage, 'accepted');
    await until('receipt on task card', () => host.webContents.executeJavaScript(
      `!!document.querySelector('.browser-task-handoff[data-stage="accepted"]')`,
    ));
    assert.equal(receipt.handoff.nextTask, 'verify');
    assert.equal(receipt.handoff.workflowId, offer.handoff.workflowId);
    assert.equal(receipt.tabId, docs.id);
    assert.ok(receipt.contentWithheld && !receipt.visibleText && receipt.refs.length > 0);
    const guest = webContents.getAllWebContents().find((wc) =>
      wc.getURL() === 'https://docs.python.org/3/tutorial/index.html');
    const local = await second.call('observe_page', { region: 'viewport' });
    assert.ok(local.region === 'viewport' && local.contentWithheld && !local.visibleText);
    const diff = await second.call('observe_page', { region: 'viewport', sinceFingerprint: local.stateFingerprint });
    assert.ok(diff.delta && diff.contentWithheld && !diff.visibleText && diff.delta.textChanged === undefined);
    console.log('✓ Python docs viewport and follow-up delta without page body');
    await second.call('scroll', { direction: 'down', amount: 160 });
    assert.equal(await guest.executeJavaScriptInIsolatedWorld(9471, [{ code: 'scrollY' }]), 160,
      'foreground scroll must settle before the next observation');
    console.log('✓ Research → Review on Python docs, new authorization, observation and scroll');
    const requestId = await request();
    const clickApproval = (action) => until(action, () => host.webContents.executeJavaScript(`
      (() => {
        const button = document.querySelector('[data-action="${action}"]');
        if (!button || button.disabled || !button.offsetWidth || button.closest('[inert]')) return false;
        button.scrollIntoView({ block: 'nearest' });
        button.click();
        return true;
      })()
    `));
    await clickApproval('extract-landmark');
    const preview = await until('landmark preview', async () => {
      const { activePreview: p } = await shell('accessControl.getState');
      return p?.requestId === requestId && p.tabId === docs.id && p.extractionMode === 'landmark' && p.payload;
    });
    await clickApproval('approve-once');
    await until('approval', async () => (await first.call('get_status', { requestId })).status === 'approved_ready');
    await second.call('get_result', { requestId }, 'PERMISSION_DENIED');
    const result = await first.call('get_result', { requestId });
    assert.equal(result.evidenceId, preview.evidenceId);
    assert.ok(result.fieldItems.length > 0);
    assert.equal((await first.call('locate_evidence', { evidenceId: result.evidenceId })).located, true);
    await first.call('get_result', { requestId }, 'PERMISSION_DENIED');
    console.log('✓ Landmark preview, approval, cross-client denial, one-time read, evidence and replay denial');

    // A real navigation between approval and receipt must invalidate the return trip.
    const back = await second.call('observe_page', { handoffTask: 'investigate' });
    assert.equal(back.handoff.workflowId, receipt.handoff.workflowId);
    const owner = (await paired()).find((client) => client.clientId === target.clientId);
    assert.ok(await shell('accessControl.transferTask', target.clientId, owner.task.taskId,
      back.handoff.handoffId, source.clientId));
    const issue = 'https://github.com/facebook/react/issues/11538';
    console.log('Opening', issue);
    let status;
    guest.once('did-navigate', (_event, url, code) => {
      status = code;
      console.log('GitHub navigation', code, new URL(url).origin, new URL(url).pathname.match(/^\/[a-z0-9-]+\/react\/issues\/11538$/i)?.[0] ?? 'unrecognized path');
    });
    guest.once('did-fail-load', (_event, code) => { status = code; });
    await shell('tabs.navigate', docs.id, issue);
    await until('GitHub issue response', () => status !== undefined, 30000);
    assert.equal(status, 200);
    const final = new URL(guest.getURL());
    assert.equal(final.origin, 'https://github.com');
    assert.ok(/^\/(facebook|react)\/react\/issues\/11538$/.test(final.pathname));
    await until('GitHub document', () => !guest.isLoadingMainFrame() && guest.getTitle().length > 0, 30000);
    await first.call('observe_page', {}, 'SOURCE_STATE_CHANGED');
    await first.call('observe_page', {}, 'TAB_NOT_ASSIGNED');
    assert.ok(!(await paired()).some((client) => client.assignedTabId === docs.id));
    console.log('✓ GitHub issue replaced the document before receipt, stale transfer denied and grant removed');
  } finally {
    for (const client of clients) client.close();
    host.destroy();
  }
}

app.whenReady().then(run).then(() => app.exit(0), (error) => {
  console.error(error.message);
  app.exit(1);
});
