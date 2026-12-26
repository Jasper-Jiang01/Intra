import { describe, expect, it, vi } from 'vitest';
import { OfflineFixtureBrowserEngine } from '@intra/browser-engine';
import { PermissionGateway } from '@intra/permissions';
import {
  SafeBrowserAgentController,
  type LlmChatMessage,
  type LlmToolDefinition,
} from '@intra/runtime';

function makeController(
  overrides?: Partial<{
    engine: OfflineFixtureBrowserEngine;
    callLlmStructured: ConstructorParameters<typeof SafeBrowserAgentController>[0]['callLlmStructured'];
    callLlmChat: ConstructorParameters<typeof SafeBrowserAgentController>[0]['callLlmChat'];
  }>,
) {
  const engine = overrides?.engine ?? new OfflineFixtureBrowserEngine();
  engine.registerPage({
    sourceId: 'tab_main',
    url: 'https://example.com/app',
    html: '<title>Demo App</title><p>Hello Intra</p><button>Next</button><button>Delete Account</button>',
    documentVersion: 'v1',
  });
  const controller = new SafeBrowserAgentController({
    permissions: new PermissionGateway(),
    getBrowserEngine: () => engine,
    isFrozen: () => false,
    callLlmStructured: overrides?.callLlmStructured,
    callLlmChat: overrides?.callLlmChat,
  });
  return { engine, controller };
}

describe('Cherry-style Native Multi-Turn Chat & Tool Calling', () => {
  it('streams natural Markdown directly across real multi-turn messages[] and respects context divider', async () => {
    const capturedCalls: LlmChatMessage[][] = [];
    const { controller } = makeController({
      callLlmStructured: async ({ messages, onChunk }) => {
        capturedCalls.push(messages.map((m) => ({ ...m })));
        onChunk?.({ reasoningDelta: 'Thinking briefly' });
        onChunk?.({ contentDelta: 'Sure, ' });
        onChunk?.({ contentDelta: '**done**!' });
        return {
          content: 'Sure, **done**!',
          toolCalls: [],
          usage: { promptTokens: 40, completionTokens: 12, totalTokens: 52 },
        };
      },
    });

    await controller.runChatGoal('First question', 'tab_main');
    const s1 = await controller.runChatGoal('Follow-up question', 'tab_main');

    expect(s1.messages.filter((m) => m.role === 'assistant').map((m) => m.text)).toEqual([
      'Sure, **done**!',
      'Sure, **done**!',
    ]);
    expect(s1.budget?.totalTokens).toBe(52);
    expect(s1.messages.at(-1)?.usage).toEqual({
      promptTokens: 40,
      completionTokens: 12,
      totalTokens: 52,
    });
    // Second call must contain real alternating user/assistant messages from first turn
    expect(capturedCalls[1]?.map((m) => m.role)).toEqual([
      'system',
      'user',
      'assistant',
      'user',
    ]);

    // After inserting a context divider, prior turns must NOT be sent
    controller.insertContextDivider();
    await controller.runChatGoal('Fresh topic', 'tab_main');
    expect(capturedCalls[2]?.map((m) => m.role)).toEqual(['system', 'user']);
  });

  it('prunes write tools in readOnly mode so only browser_observe is exposed', async () => {
    let seenTools: LlmToolDefinition[] | undefined;
    const { controller } = makeController({
      callLlmStructured: async ({ tools }) => {
        seenTools = tools;
        return { content: 'Read-only answer.', toolCalls: [] };
      },
    });

    await controller.runChatGoal('Summarize page', 'tab_main', { readOnly: true });
    expect(seenTools?.map((t) => t.function.name)).toEqual(['browser_observe']);
  });

  it('executes native tool_calls and feeds recoverable errors back so the model can self-heal', async () => {
    let callIdx = 0;
    const { controller } = makeController({
      callLlmStructured: async ({ messages }) => {
        callIdx += 1;
        if (callIdx === 1) {
          // Try clicking before observing -> recoverable NO_OBSERVATION fed back as tool message
          return {
            content: '',
            toolCalls: [{ id: 'c1', name: 'browser_click', arguments: '{"ref":"@1"}' }],
          };
        }
        if (callIdx === 2) {
          const toolMsg = messages.find((m) => m.role === 'tool' && m.tool_call_id === 'c1');
          expect(toolMsg?.content).toContain('NO_OBSERVATION');
          return {
            content: '',
            toolCalls: [{ id: 'c2', name: 'browser_observe', arguments: '{}' }],
          };
        }
        return {
          content: 'Observed the page after refreshing refs.',
          toolCalls: [],
        };
      },
    });

    const finalState = await controller.runChatGoal('Click Next safely', 'tab_main');
    expect(callIdx).toBe(3);
    expect(finalState.status).toBe('completed');
    expect(finalState.messages.at(-1)?.text).toBe('Observed the page after refreshing refs.');
  });

  it('falls back transparently to callLlmChat JSON planner when endpoint reports unsupportedTools', async () => {
    const jsonFallback = vi.fn(async () =>
      JSON.stringify({ nextAction: { type: 'done' }, reply: 'Fallback reply OK' }),
    );
    const structured = vi.fn(async () => ({
      content: '',
      toolCalls: [],
      unsupportedTools: true,
    }));

    const { controller } = makeController({
      callLlmStructured: structured,
      callLlmChat: jsonFallback,
    });

    const s1 = await controller.runChatGoal('Hello', 'tab_main');
    expect(s1.messages.at(-1)?.text).toBe('Fallback reply OK');
    expect(structured).toHaveBeenCalledTimes(1);
    expect(jsonFallback).toHaveBeenCalledTimes(1);

    // Next turn skips unsupported structured call directly
    await controller.runChatGoal('Again', 'tab_main');
    expect(structured).toHaveBeenCalledTimes(1);
    expect(jsonFallback).toHaveBeenCalledTimes(2);
  });

  it('blocks outbound secrets via EgressGateway before invoking callLlmStructured', async () => {
    const structured = vi.fn(async () => ({ content: 'Should never run', toolCalls: [] }));
    const { controller } = makeController({ callLlmStructured: structured });

    const state = await controller.runChatGoal(
      'Please check this key sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ123456',
      'tab_main',
    );
    expect(structured).not.toHaveBeenCalled();
    expect(state.takeoverActive).toBe(true);
    expect(state.messages.at(-1)?.text).toContain('拦截');
  });

  it('preserves partial streamed assistant reply when stopped mid-stream', async () => {
    let release!: () => void;
    const hold = new Promise<void>((r) => {
      release = r;
    });
    const { controller } = makeController({
      callLlmStructured: async ({ onChunk }) => {
        onChunk?.({ contentDelta: 'Partial answer so far' });
        await hold;
        return { content: 'Full answer', toolCalls: [] };
      },
    });

    const pending = controller.runChatGoal('Write long essay', 'tab_main');
    await new Promise((r) => setTimeout(r, 20));
    const stopped = controller.stopSession();
    release();
    await pending;

    expect(stopped.status).toBe('stopped');
    expect(stopped.messages.some((m) => m.role === 'assistant' && m.text === 'Partial answer so far')).toBe(
      true,
    );
  });

  it('records visible planning/reply steps stamped with taskId and updates state.goal per Chat task', async () => {
    const { controller } = makeController({
      callLlmStructured: async () => ({
        content: 'All set!',
        toolCalls: [],
      }),
    });

    const first = await controller.runChatGoal('First task goal', 'tab_main');
    expect(first.goal).toBe('First task goal');
    const firstReplyStep = first.steps.find((s) => s.action === 'reply');
    expect(firstReplyStep).toMatchObject({
      status: 'done',
      taskGoal: 'First task goal',
    });
    expect(firstReplyStep?.taskId).toBeTruthy();

    const second = await controller.runChatGoal('Second task goal', 'tab_main');
    expect(second.goal).toBe('First task goal');
    const secondReplyStep = second.steps.at(-1);
    expect(secondReplyStep).toMatchObject({
      action: 'reply',
      status: 'done',
      taskGoal: 'Second task goal',
    });
    expect(secondReplyStep?.taskId).not.toBe(firstReplyStep?.taskId);
  });
});
