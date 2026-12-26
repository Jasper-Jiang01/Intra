import type { BrowserTaskState } from './broker-types.ts';

type Reason = NonNullable<BrowserTaskState['pauseReason']>;
export type TaskState = { status: 'ready' } | { status: 'running' } |
  { status: 'paused_human'; pauseReason: Reason };
type ActiveEvent = { type: 'start' | 'settle' | 'resume' | 'freeze' } | { type: 'pause'; reason: Reason };
type FinalEvent = { type: 'ended' | 'transferred' | 'revoked' };

// A terminal transition removes the grant. A pending handoff remains a separate
// receipt requirement even if the user freezes or pauses the recipient.
export function transitionTask(state: TaskState, event: ActiveEvent): TaskState;
export function transitionTask(state: TaskState, event: FinalEvent): FinalEvent;
export function transitionTask(state: TaskState, event: ActiveEvent | FinalEvent): TaskState | FinalEvent {
  switch (event.type) {
    case 'ended':
    case 'revoked': return event;
    case 'transferred':
      if (state.status === 'ready') return event;
      break;
    case 'start':
      if (state.status === 'ready') return { status: 'running' };
      break;
    case 'settle':
      if (state.status === 'running') return { status: 'ready' };
      break;
    case 'freeze': return state.status === 'running' ? { status: 'ready' } : state;
    case 'pause':
      if (state.status !== 'paused_human') return { status: 'paused_human', pauseReason: event.reason };
      break;
    case 'resume':
      if (state.status === 'paused_human') return { status: 'ready' };
      break;
  }
  throw new Error('Invalid browser task transition');
}
