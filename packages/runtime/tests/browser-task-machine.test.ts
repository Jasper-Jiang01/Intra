import { expect, it } from 'vitest';
import { transitionTask } from '../src/browser-task-machine.ts';

it('serializes work and preserves human control through freeze', () => {
  const ready = { status: 'ready' } as const;
  const running = transitionTask(ready, { type: 'start' });
  expect(transitionTask(running, { type: 'settle' })).toEqual(ready);
  expect(transitionTask(running, { type: 'freeze' })).toEqual(ready);
  const paused = transitionTask(running, { type: 'pause', reason: 'manual' });
  expect(transitionTask(paused, { type: 'freeze' })).toEqual(paused);
  for (const state of [running, paused]) {
    expect(() => transitionTask(state, { type: 'transferred' })).toThrow();
    expect(() => transitionTask(state, { type: 'start' })).toThrow();
    expect(transitionTask(state, { type: 'revoked' }).type).toBe('revoked');
  }
  expect(transitionTask(paused, { type: 'resume' })).toEqual(ready);
  expect(() => transitionTask(ready, { type: 'resume' })).toThrow();
});
