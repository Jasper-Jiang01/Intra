import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const revision = '0d09a79b0df0103ced78cc6da478f8800e34d6eb';

// Never edit the supplied checkout. Only a pinned, public Git tree is copied.
// The caller supplies a trusted installation of the dependencies for that tree.
export function prepareCherry(root, profile) {
  if (!root) throw new Error('Set INTRA_CHERRY_ROOT to a Cherry Studio checkout with installed dependencies.');
  const source = realpathSync(root);
  if (!existsSync(path.join(source, 'node_modules/vitest/vitest.mjs'))) throw new Error('Missing Cherry Vitest');
  const isolated = path.join(profile, 'cherry');
  execFileSync('git', ['clone', '--quiet', '--no-hardlinks', '--no-checkout', '--', source, isolated]);
  execFileSync('git', ['checkout', '--quiet', '--detach', revision], { cwd: isolated });
  for (const rel of ['.', ...readdirSync(path.join(isolated, 'packages')).map(p => 'packages/' + p)]) {
    const deps = path.join(source, rel, 'node_modules');
    if (existsSync(deps)) symlinkSync(deps, path.join(isolated, rel, 'node_modules'), 'dir');
  }
  const output = fileURLToPath(new URL('../dist/issues/', import.meta.url));
  mkdirSync(output, { recursive: true });
  return {
    INTRA_ISSUE_WORKSPACE: isolated,
    INTRA_ISSUE_OUTPUT: mkdtempSync(path.join(output, 'cherry-29699-')),
    INTRA_ISSUE_NODE: process.execPath,
  };
}
