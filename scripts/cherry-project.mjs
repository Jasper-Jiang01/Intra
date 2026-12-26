import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { codexSession } from './issue-codex.mjs';
import { cases, regressions } from './cherry-regression.mjs';
import { validateCondition } from './cherry-edit.mjs';
import { revision } from './cherry-workspace.mjs';

const issue = 'https://github.com/CherryHQ/cherry-studio/issues/29699';
const source = 'src/main/services/AppUpdaterService.ts';
const tests = 'src/main/services/__tests__/AppUpdaterService.test.ts';
const hash = value => createHash('sha256').update(value).digest('hex');
const brief = 'Cherry Studio #29699: Chromium updater transport failures arrive as plain Error objects without code. Avoid reporting expected network failures. Preserve actual application defects and invalid packages. No tools. Answer only JSON.';
const exec = promisify(execFile);

export function cherryProject(profile, env) {
  const cwd = path.join(profile, 'cherry');
  const output = env.INTRA_ISSUE_OUTPUT;
  const node = env.INTRA_ISSUE_NODE;
  assert.ok(cwd === env.INTRA_ISSUE_WORKSPACE && path.isAbsolute(output) && path.isAbsolute(node));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(git('rev-parse', 'HEAD').trim(), revision);
  const original = git('show', 'HEAD:' + source);
  const originalTests = git('show', 'HEAD:' + tests);
  const slice = text => text.slice(text.indexOf('export function classifyUpdateFailure'), text.indexOf('type ReleaseRegion'));
  const sessions = new Map();
  let observations = [];
  const snapshot = file => readFileSync(path.join(cwd, file), 'utf8');
  return {
    url: issue, recipient: 'codex-cli:openai',
    accepts: goal => ['修复 ' + issue, '修复 Cherry Studio #29699', 'Fix ' + issue].includes(goal),
    matches(title, text) {
      // Only project-approved identifiers may cross from GitHub into the prompt.
      observations = cases.filter(code => text.includes('net::' + code));
      return /Updater misclassifies Chromium/i.test(title) && observations.length > 0 && text.includes('update_failed');
    },
    invoke: codexSession(profile, sessions),
    async run({ signal, step: runStep, ask, steering }) {
      const step = (actor, title, fn) => runStep(actor, title, async () => {
        try { return await fn(); } catch (err) {
          // No provider responses, test output, error messages or user input.
          console.error('Issue stage failed', actor, err.name, err.code ?? '', err.stack?.match(/cherry-[a-z]+\.mjs:\d+/)?.[0]);
          throw err;
        }
      });
      const reported = [...observations];
      const start = sessions.size;
      const run = randomUUID();
      const options = { cwd, signal, timeout: 90_000, maxBuffer: 4 * 1024 * 1024 };
      const format = (...files) => exec(node, ['node_modules/oxfmt/bin/oxfmt', '--write', ...files], options);
      const write = (file, text) => {
        signal.throwIfAborted();
        writeFileSync(path.join(cwd, file), text);
      };
      const test = async (red, extended) => {
        const report = path.join(profile, randomUUID() + '.json');
        let exit = 0;
        await exec(node, ['node_modules/vitest/vitest.mjs', 'run', '--project', 'main', tests,
          '--reporter=json', '--outputFile=' + report], options).catch(error => { exit = error.code; });
        const r = JSON.parse(readFileSync(report, 'utf8'));
        const rows = r.testResults.flatMap(t => t.assertionResults);
        const failures = rows.filter(t => t.status === 'failed');
        const wanted = red ? cases.map(c => 'keeps Chromium network failure local: net::' + c) : [];
        assert.equal(exit, red ? 1 : 0);
        assert.deepEqual(failures.map(t => t.title).sort(), wanted.sort());
        assert.ok(failures.every(t => t.failureMessages[0].includes('AssertionError')));
        assert.equal(rows.length, 41 + cases.length + (extended ? 5 : 0));
        assert.equal(rows.filter(t => t.status === 'passed').length, rows.length - wanted.length);
        console.log('✓ Cherry Vitest', { run: red ? 'before' : 'after', total: rows.length, failed: failures.length });
        return { total: rows.length, failed: failures.length };
      };
      let extended = false;
      const requirements = () => {
        for (const hint of steering()) {
          // Never concatenate arbitrary user text into processes or tests.
          assert.ok(/^(?:增加|补充|验证|检查|加测).*(?:未知错误|签名错误)/.test(hint), 'Unsupported requirement');
          extended = true;
        }
      };
      const red = await step('Intra', '在独立副本复现更新器误报', async () => {
        write(source, original);
        write(tests, originalTests + regressions(false));
        return test(true, false);
      });
      const diagnosis = await step('Codex · 诊断', '诊断 Chromium 更新器网络误报', async () => {
        const reply = JSON.parse(await ask('diagnose', [brief, slice(original), JSON.stringify({ red, reported, failing: cases }),
          'Identify the failed branch and a minimal fix. Return {"cause":"...","strategy":"..."} in English.'].join('\n')));
        assert.ok([reply.cause, reply.strategy].every(s => typeof s === 'string' && s.trim() && s.length < 1000));
        return { cause: reply.cause, strategy: reply.strategy };
      });
      requirements();
      let green, patch, review, feedback;
      const diff = () => git('diff', '--no-ext-diff', '--', source, tests);
      for (let round = 0; round < 2; round++) {
        const implementation = await step('Codex · 编程', feedback ? '根据复核意见修改补丁' : '接收诊断，生成受限 TypeScript 修改', async () => {
          const answer = JSON.parse(await ask('implement', [brief, slice(original), JSON.stringify({ diagnosis, cases, extended, feedback }), regressions(extended),
            'Choose which existing if branch to extend from classifyUpdateFailure. Return {"branch":"the reason literal from that branch","condition":"an additional TypeScript predicate to OR into that branch"}. You own the predicate. Allowed syntax: comparisons using ===, !==, &&, ||, parentheses, code, undefined, error instanceof Error, error.name, error.message, string literals, and .includes on literal string lists. Use exact net::ERR_* messages. Preserve typed defects and existing error codes. Do not include a leading or trailing OR. No functions or imports.'].join('\n')));
          const condition = validateCondition(answer.condition);
          console.log('✓ TypeScript edit constrained to a predicate');
          return { condition, branch: answer.branch };
        });
        requirements();
        green = await step('Intra', extended ? '运行回归，额外核对未知错误和签名错误' : '运行更新器回归', async () => {
          const body = slice(original);
          const branches = [...body.matchAll(/^  if \(([\s\S]*?)\) \{\n    return \{[^\n]*?reason: '([a-z_]+)'/gm)];
          const target = branches.find(match => match[2] === implementation.branch);
          assert.ok(target, 'Unknown classifier branch');
          const offset = original.indexOf(body) + target.index + '  if ('.length;
          write(source, original.slice(0, offset) + '(' + implementation.condition + ') || ' + original.slice(offset));
          write(tests, originalTests + regressions(extended));
          await format(source, tests);
          return test(false, extended);
        });
        patch = diff();
        assert.ok(patch.includes('diff --git a/' + source) && patch.includes('diff --git a/' + tests));
        const edited = slice(snapshot(source));
        const decision = await step('Codex · 复核', '独立审查实际变更与测试结果', async () => {
          const result = JSON.parse(await ask('verify', [brief, patch, edited, JSON.stringify({ red, green }),
            'Review the diff independently. Reject unsafe broad matching, lost defect reporting or incorrect handling of tested transport cases. Return {"verdict":"approve" or "reject","reason":"short explanation"}.'].join('\n')));
          assert.ok(['approve', 'reject'].includes(result.verdict) && typeof result.reason === 'string' && result.reason.trim());
          return result;
        });
        assert.ok(edited !== slice(original));
        review = decision.verdict;
        if (review === 'approve') break;
        feedback = { previous: implementation, requestedChanges: decision.reason.slice(0, 600) };
      }
      assert.equal(review, 'approve');
      const roles = [...sessions.values()].slice(start);
      assert.deepEqual(roles, ['diagnose', 'implement', 'verify', ...(feedback ? ['implement', 'verify'] : [])]);
      return { publish() {
        signal.throwIfAborted();
        assert.equal(hash(diff()), hash(patch));
        const file = path.join(output, run + '.patch');
        const evidence = { issue, revision, roles, red, green, extended, review,
          observedErrorCount: reported.length, sha256: hash(patch) };
        writeFileSync(file + '.json', JSON.stringify(evidence, null, 2), { flag: 'wx', mode: 0o600 });
        writeFileSync(file, patch, { flag: 'wx', mode: 0o600 });
        return 'Cherry Studio #29699 已通过独立复核。修复前 ' + red.failed + ' 项失败，修复后 ' +
          green.total + ' 项通过。未推送。补丁：' + file;
      } };
    },
  };
}
