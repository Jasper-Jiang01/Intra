import { once } from 'node:events';
import { prepareCherry } from './cherry-workspace.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const browser = new URL('../apps/browser/', import.meta.url);
const electron = createRequire(new URL('package.json', browser))('electron');
const enterprise = process.argv.includes('--sso') || process.argv.includes('--models');
const issue = process.argv.includes('--issue') || process.argv.includes('--issue-interactive');
const interactive = process.argv.includes('--issue-interactive');
const live = issue || enterprise || process.argv.includes('--live');
const suite = fileURLToPath(new URL(issue ? './issue-browser.mjs' : enterprise ? './e2e-enterprise.mjs' : live ? './e2e-live-sites.mjs' : './e2e-electron-security.mjs', import.meta.url));
// All desktop suites use the same build output and OS keyboard focus. Hold a
// process lock across build + launch. SQLite releases it even on abnormal exit.
const lock = new DatabaseSync(fileURLToPath(new URL('../node_modules/.intra-electron-e2e.lock', import.meta.url)));
lock.exec('PRAGMA busy_timeout = 300000; BEGIN EXCLUSIVE');
// Chromium can still write session files after Electron's quit event. The parent
// owns the disposable profile and removes it only once the process has exited.
const profile = mkdtempSync(path.join(os.tmpdir(), 'intra-e2e-'));
try {
  if (process.argv.includes('--build')) {
    const build = spawnSync(process.execPath, [process.env.npm_execpath, 'run', 'build'], {
      cwd: fileURLToPath(new URL('../', import.meta.url)),
      stdio: 'inherit',
    });
    if (build.error) throw build.error;
    if (build.status !== 0) throw new Error('Could not build the Intra desktop test host');
  }
  const project = issue ? prepareCherry(process.env.INTRA_CHERRY_ROOT, profile) : {};
  for (const phase of live ? [process.argv.includes('--models') ? 'models' : 'live'] : ['initial', 'restart']) {
    const options = {
      cwd: fileURLToPath(browser),
      env: {
        ...process.env, ...project, INTRA_E2E_PROFILE: profile, INTRA_E2E_PHASE: interactive ? 'interactive' : phase,
        // The desktop is launched from apps/browser. Resolve caller-relative paths before changing cwd.
        INTRA_TEST_SETTINGS_DIR: phase === 'models' && (process.env.INTRA_TEST_SETTINGS_DIR || process.env.INTRA_USER_DATA_DIR)
          ? path.resolve(process.env.INTRA_TEST_SETTINGS_DIR || process.env.INTRA_USER_DATA_DIR) : '',
      },
      stdio: 'inherit',
      timeout: issue ? 720_000 : enterprise ? 240_000 : live ? 180_000 : 90_000,
    };
    if (interactive || (issue && process.env.INTRA_KEEP_ISSUE_OPEN === '1')) {
      // Once the user owns the window, it must not hold up later desktop tests.
      const child = spawn(electron, [suite], { ...options, timeout: 0, stdio: ['inherit', 'inherit', 'inherit', 'ipc'] });
      child.once('message', message => {
        if (message === 'intra:interactive') lock.exec('COMMIT');
      });
      const [status] = await once(child, 'exit');
      process.exitCode = status ?? 1;
      break;
    }
    const result = spawnSync(electron, [suite], options);
    if (result.error) throw result.error;
    if (result.status !== 0) {
      process.exitCode = result.status ?? 1;
      break;
    }
  }
} finally {
  lock.close();
  rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
}
