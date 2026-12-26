import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Only a prompt on stdin and one JSON answer cross the boundary. Never inherit
// project credentials, run tools, log CLI transcripts, or resume another role.
export function codexSession(profile, sessions) {
  const cwd = path.join(profile, 'empty');
  mkdirSync(cwd, { recursive: true });
  const env = Object.fromEntries(['HOME', 'PATH', 'LANG', 'TMPDIR', 'USER'].flatMap(key =>
    process.env[key] ? [[key, process.env[key]]] : []));
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY']) {
    if (!process.env[key]) continue;
    const url = new URL(process.env[key]);
    if (!url.username && !url.password && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
      env[key] = process.env[key];
  }
  return async (role, prompt, signal) => {
    const keys = { diagnose: ['cause', 'strategy'], implement: ['condition', 'branch'], verify: ['verdict', 'reason'] }[role];
    const schema = path.join(profile, role + '.schema.json');
    writeFileSync(schema, JSON.stringify({ type: 'object', additionalProperties: false, required: keys,
      properties: Object.fromEntries(keys.map(key => [key, key === 'verdict'
        ? { type: 'string', enum: ['approve', 'reject'] } : { type: 'string' }])) }));
    const raw = await new Promise((resolve, reject) => {
      const child = execFile('codex', [
        'exec', '--ignore-user-config', '--ephemeral', '--no-subagents', '--no-read-memories',
        '--disable', 'shell_tool', '--disable', 'apps', '--disable', 'plugins',
        '--web-search', 'disabled', '--sandbox', 'read-only', '--skip-git-repo-check',
        '--effort', 'low', '--output-schema', schema, '--json', '-',
      ], { cwd, env, signal, timeout: 120_000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
        if (error) reject(new Error('Codex unavailable'));
        else resolve(stdout);
      });
      child.stdin.on('error', () => reject(new Error('Codex input closed')));
      child.stdin.end(prompt);
    });
    const events = raw.trim().split('\n').map(line => JSON.parse(line));
    const id = events.find(e => e.type === 'thread.started')?.thread_id;
    const items = events.filter(e => e.type === 'item.completed').map(e => e.item);
    assert.ok(id && !sessions.has(id) && events.some(e => e.type === 'turn.completed'));
    assert.ok(!events.some(e => e.type === 'turn.failed'));
    assert.ok(items.every(i => ['agent_message', 'reasoning', 'error'].includes(i.type)));
    const answer = items.filter(i => i.type === 'agent_message').at(-1)?.text;
    assert.ok(answer && answer.length < 6000);
    sessions.set(id, role);
    console.log('✓ Codex completed isolated session', role);
    return answer.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/g, '');
  };
}
