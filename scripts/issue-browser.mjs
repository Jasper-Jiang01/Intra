import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow, nativeImage } from 'electron';
import { until } from './e2e-electron-tasks.mjs';

const profile = process.env.INTRA_E2E_PROFILE;
const output = process.env.INTRA_ISSUE_OUTPUT;
const interactive = process.env.INTRA_E2E_PHASE === 'interactive';
const hold = process.env.INTRA_KEEP_ISSUE_OPEN === '1';
app.setPath('userData', profile);
app.setPath('sessionData', profile);
delete process.env.INTRA_USER_DATA_DIR;
delete process.env.INTRA_AUTO_DEMO;
delete process.env.ELECTRON_RENDERER_URL;

async function run() {
  await import('../apps/browser/out/main/index.js');
  const trusted = new URL('../apps/browser/out/renderer/index.html', import.meta.url).href;
  const host = await until('Intra', () => BrowserWindow.getAllWindows().find(w =>
    w.webContents.getURL() === trusted && !w.webContents.isLoading()));
  host.show();
  host.focus();
  console.log('Intra ·', output);
  if (interactive) {
    process.send?.('intra:interactive');
    console.log('在 Chat 中发送「修复 Cherry Studio #29699」。使用已登录的 Codex CLI，可能消耗用量。');
    return;
  }
  const ui = script => {
    assert.equal(host.webContents.getURL(), trusted);
    return host.webContents.executeJavaScript(script);
  };
  const state = () => ui('window.intra.agentSession.getState()');
  const events = () => ui('window.intra.agentSession.getActivityEvents(0)');
  const click = selector => until(selector, () => ui(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element || !element.offsetWidth || element.disabled || element.closest('[inert]')) return false;
    element.click(); return true;
  })()`));
  const fill = text => ui(`(() => {
    const input = document.querySelector('.uistack-composer-textarea');
    if (input.disabled || !input.offsetWidth) throw Error('Chat unavailable');
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(text)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const capture = async () => {
    // Electron captures the shell and native guest surfaces separately.
    const img = await host.webContents.capturePage();
    const [width, height] = host.getContentSize();
    const bitmap = img.toBitmap({ scaleFactor: 1 });
    const scale = Math.round(Math.sqrt(bitmap.length / (width * height * 4)));
    const view = host.contentView.children.find(v => v.getVisible() &&
      v.webContents?.getURL() === 'https://github.com/CherryHQ/cherry-studio/issues/29699');
    if (!view) return img.resize({ width }).toPNG();
    const { x, y, width: w, height: h } = view.getBounds();
    const page = (await view.webContents.capturePage()).toBitmap({ scaleFactor: 1 });
    assert.equal(page.length, w * h * scale * scale * 4);
    const stride = w * scale * 4;
    for (let i = 0; i < h * scale; i++) {
      page.copy(bitmap, ((y * scale + i) * width + x) * scale * 4, i * stride, (i + 1) * stride);
    }
    const frame = nativeImage.createFromBitmap(bitmap, { width: width * scale, height: height * scale });
    return frame.resize({ width }).toPNG();
  };
  const proof = async name => writeFileSync(path.join(output, name + '.png'), await capture());
  const frames = [];
  const framesDir = path.join(output, 'frames');
  const start = Date.now();
  let recording = process.env.INTRA_ISSUE_RECORD === '1';
  const record = async () => {
    if (!recording) return;
    mkdirSync(framesDir);
    while (recording && !host.isDestroyed() && frames.length < 1500) {
      const [windowWidth, windowHeight] = host.getContentSize();
      const index = frames.length;
      const timeMs = Date.now() - start;
      try {
        const frame = await capture();
        writeFileSync(path.join(framesDir, 'frame_' + String(index).padStart(4, '0') + '.shell.png'), frame);
        frames.push({ index, timeMs, windowWidth, windowHeight, hasView: false });
      } catch { /* A live surface may disappear during navigation. */ }
      await delay(310);
    }
    writeFileSync(path.join(framesDir, 'manifest.json'), JSON.stringify({ frames, frameCount: frames.length }));
  };
  const stage = (title, timeout = 60000) => until(title, async () => {
    const s = await state();
    if (s.status === 'stopped') throw Error(s.messages.at(-1)?.text?.split('失败阶段：').pop()?.slice(0,60));
    return s.steps.find(step => step.title.includes(title));
  }, timeout);
  await until('Chat', () => ui('!!document.querySelector(".uistack-composer-textarea")?.offsetWidth'));
  const recorded = record();
  await fill('修复 https://github.com/CherryHQ/cherry-studio/issues/29699');
  await delay(900);
  await click('.uistack-send-btn');
  await stage('独立副本');
  await click('.live-scanning .agent-live-actions > button[title]');
  await until('takeover', async () => (await state()).takeoverActive);
  const paused = (await state()).steps.length;
  await delay(2300);
  assert.equal((await state()).steps.length, paused);
  assert.ok(!(await events()).events.some(e => e.kind === 'egress.released'));
  await proof('01-pause');
  await click('.live-frozen .agent-live-actions > button');
  await until('resume', async () => (await state()).canSteer && (await state()).status === 'running');
  await fill('增加未知错误和签名错误的回归测试');
  await delay(650);
  await click('.uistack-steer-btn');
  await stage('实时纠偏');
  console.log('✓ Single Chat goal → takeover → hand back → update acceptance criteria');
  await click('.chat-header .intra-segmented__item');
  await stage('接收诊断', 180000);
  await delay(400);
  await proof('02-implementation');
  assert.ok(await ui('document.querySelector("[data-active=true]") && document.body.innerText.includes("接收诊断")'));
  await stage('独立审查', 240000);
  await delay(500);
  await proof('03-review');
  const final = await until('completion', async () => {
    const s = await state();
    if (s.status === 'stopped') throw Error('Review or delivery failed');
    return s.status === 'completed' && s;
  }, 150000);
  assert.equal(final.messages.filter(m => m.role === 'user').length, 2);
  assert.ok(final.steps.every(step => step.status === 'done'));
  assert.ok(final.steps.some(step => step.title.includes('额外核对')));
  assert.ok(final.steps.some(step => step.actor === 'Codex · 诊断'));
  assert.ok(final.steps.some(step => step.actor === 'Codex · 编程'));
  assert.ok(final.steps.some(step => step.actor === 'Codex · 复核'));
  const releases = (await events()).events.filter(e => e.kind === 'egress.released');
  assert.ok([3, 5].includes(releases.length));
  assert.deepEqual(releases.map(e => e.principalId), ['issue_diagnose', 'issue_implement', 'issue_verify',
    'issue_implement', 'issue_verify'].slice(0, releases.length));
  assert.ok(releases.every(e => e.byteCount > 0 && e.tabRef === final.activeTabId));
  const patches = readdirSync(output).filter(name => name.endsWith('.patch'));
  assert.equal(patches.length, 1);
  const patch = path.join(output, patches[0]);
  const report = JSON.parse(readFileSync(patch + '.json', 'utf8'));
  assert.ok(report.observedErrorCount > 0);
  assert.deepEqual(report.roles, releases.map(e => e.principalId.slice('issue_'.length)));
  assert.equal(report.sha256, createHash('sha256').update(readFileSync(patch)).digest('hex'));
  assert.ok(report.extended && report.red.failed === 9 && report.green.failed === 0 && report.green.total === 55);
  await delay(600);
  await proof('04-action');
  console.log('✓ Distinct audited roles, local patch verified', releases.length, patch);
  await click('.chat-header .intra-segmented__item:last-child');
  await until('Chat delivery', () => ui('document.body.innerText.includes("55 项通过")'));
  await delay(500);
  await proof('05-delivery');
  recording = false;
  await recorded;
  console.log('✓ Chat delivery visible');
  if (!hold) app.exit(0);
  else {
    await click('.chat-header .intra-segmented__item');
    process.send?.('intra:interactive');
  }
}

app.whenReady().then(run).catch(error => {
  console.error('Issue run failed:', String(error.message).slice(0, 150), error.stack?.split('\n').find(l => l.includes('issue-browser.mjs:'))?.trim());
  app.exit(1);
});
