import { describe, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import {
  buildDomInteractiveRefsScript,
  buildDomPreviewRefCursorScript,
  OfflineFixtureBrowserEngine,
} from '@intra/browser-engine';
import { PermissionGateway } from '@intra/permissions';
import { buildCompactedPromptContext, SafeBrowserAgentController } from '@intra/runtime';

describe('SafeBrowserAgentController AI Chat regressions', () => {
  it('parses single-dot domains (google.com, github.com) and navigates', async () => {
    const engine = new OfflineFixtureBrowserEngine();
    engine.registerPage({
      sourceId: 'tab_1',
      url: 'https://github.com/trending',
      html: '<!DOCTYPE html><html><title>Trending</title><body><p>Repo list</p></body></html>',
      documentVersion: 'doc_v1',
    });
    const navSpy = vi.spyOn(engine, 'navigateControlled');

    const controller = new SafeBrowserAgentController({
      permissions: new PermissionGateway(),
      getBrowserEngine: () => engine,
      isFrozen: () => false,
    });

    await controller.runChatGoal('打开 github.com');
    expect(navSpy).toHaveBeenCalledWith('tab_1', 'https://github.com', { allowFile: true });
    expect(controller.getState().status).toBe('completed');
  });

  it('enforces readOnly mode in local loop without mutating user prompt or page', async () => {
    const engine = new OfflineFixtureBrowserEngine();
    engine.registerPage({
      sourceId: 'tab_1',
      url: 'https://example.com',
      html: '<!DOCTYPE html><html><title>Example</title><body><button>Next</button><p>Hello world</p></body></html>',
      documentVersion: 'doc_v1',
    });
    const clickSpy = vi.spyOn(engine, 'clickRef');
    const navSpy = vi.spyOn(engine, 'navigateControlled');

    const controller = new SafeBrowserAgentController({
      permissions: new PermissionGateway(),
      getBrowserEngine: () => engine,
      isFrozen: () => false,
    });

    await controller.runChatGoal('点击 @1', 'tab_1', { readOnly: true });
    let state = controller.getState();
    expect(state.messages[0]?.text).toBe('点击 @1');
    expect(state.steps.some((s) => s.status === 'blocked')).toBe(true);
    expect(clickSpy).not.toHaveBeenCalled();

    await controller.runChatGoal('打开 google.com', 'tab_1', { readOnly: true });
    state = controller.getState();
    expect(navSpy).not.toHaveBeenCalled();

    await controller.runChatGoal('总结一下', 'tab_1', { readOnly: true });
    state = controller.getState();
    expect(state.messages.at(-1)?.text).toContain('Example');
  });

  it('enforces readOnly mode in LLM loop and blocks unsafe action JSON', async () => {
    const engine = new OfflineFixtureBrowserEngine();
    engine.registerPage({
      sourceId: 'tab_1',
      url: 'https://example.com',
      html: '<!DOCTYPE html><html><title>Example</title><body><button>Next</button></body></html>',
      documentVersion: 'doc_v1',
    });
    const navSpy = vi.spyOn(engine, 'navigateControlled');

    const controller = new SafeBrowserAgentController({
      permissions: new PermissionGateway(),
      getBrowserEngine: () => engine,
      isFrozen: () => false,
      callLlmChat: async (sys) => {
        expect(sys).toContain('READ-ONLY MODE');
        return JSON.stringify({
          nextAction: { type: 'navigate', url: 'https://evil.example' },
        });
      },
    });

    await controller.runChatGoal('帮我看看', 'tab_1', { readOnly: true });
    const state = controller.getState();
    expect(navSpy).not.toHaveBeenCalled();
    expect(state.steps.some((s) => s.status === 'blocked')).toBe(true);
    expect(state.messages.at(-1)?.text).toContain('只读');
  });

  it('replies cleanly when no web tab is open without throwing or leaving stuck running steps', async () => {
    const engine = new OfflineFixtureBrowserEngine();
    const controller = new SafeBrowserAgentController({
      permissions: new PermissionGateway(),
      getBrowserEngine: () => engine,
      isFrozen: () => false,
    });

    await controller.runChatGoal('你好');
    const state = controller.getState();
    expect(state.status).toBe('completed');
    expect(state.steps.some((s) => s.status === 'running')).toBe(false);
    expect(state.messages.at(-1)?.text).toContain('左侧还没有打开网页');
  });

  it('marks step as failed when observePage throws', async () => {
    const engine = new OfflineFixtureBrowserEngine();
    engine.registerPage({
      sourceId: 'tab_err',
      url: 'https://example.com',
      html: '<!DOCTYPE html><html><title>Err</title><body>Hi</body></html>',
      documentVersion: 'doc_v1',
    });
    vi.spyOn(engine, 'observePage').mockRejectedValueOnce(new Error('DOM capture timeout'));

    const controller = new SafeBrowserAgentController({
      permissions: new PermissionGateway(),
      getBrowserEngine: () => engine,
      isFrozen: () => false,
    });

    await controller.runChatGoal('查看当前网页', 'tab_err');
    const state = controller.getState();
    expect(state.status).toBe('stopped');
    expect(state.steps.some((s) => s.status === 'running')).toBe(false);
    expect(state.steps.some((s) => s.status === 'failed' && s.detail?.includes('timeout'))).toBe(
      true,
    );
  });

  it('dynamically switches LLM via setCallLlmChat and parses fenced JSON with prose', async () => {
    const engine = new OfflineFixtureBrowserEngine();
    engine.registerPage({
      sourceId: 'tab_1',
      url: 'https://example.com',
      html: '<!DOCTYPE html><html><title>Example</title><body>Hello</body></html>',
      documentVersion: 'doc_v1',
    });

    const controller = new SafeBrowserAgentController({
      permissions: new PermissionGateway(),
      getBrowserEngine: () => engine,
      isFrozen: () => false,
    });

    controller.setCallLlmChat(async () => {
      return 'Sure! Here is the plan:\n```json\n{"nextAction":{"type":"done"},"reply":"来自动态模型的回复"}\n```';
    });

    await controller.runChatGoal('你好', 'tab_1');
    expect(controller.getState().messages.at(-1)?.text).toBe('来自动态模型的回复');

    controller.setCallLlmChat(undefined);
    await controller.runChatGoal('查看当前网页', 'tab_1');
    expect(controller.getState().messages.at(-1)?.text).toContain('Example');
  });

  it('invalidates in-flight LLM calls on clearChat so late replies never pollute new chat', async () => {
    const engine = new OfflineFixtureBrowserEngine();
    engine.registerPage({
      sourceId: 'tab_1',
      url: 'https://example.com',
      html: '<!DOCTYPE html><html><title>Example</title><body>Hello</body></html>',
      documentVersion: 'doc_v1',
    });

    let resolveLlm!: (value: string) => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const controller = new SafeBrowserAgentController({
      permissions: new PermissionGateway(),
      getBrowserEngine: () => engine,
      isFrozen: () => false,
      callLlmChat: async () =>
        new Promise<string>((resolve) => {
          resolveLlm = resolve;
          markStarted();
        }),
    });

    const pendingRun = controller.runChatGoal('旧对话任务', 'tab_1');
    await started;
    controller.clearChat();
    resolveLlm(JSON.stringify({ nextAction: { type: 'done' }, reply: '迟到的旧回复' }));
    await pendingRun;

    const state = controller.getState();
    expect(state.messages).toHaveLength(0);
    expect(state.status).toBe('idle');
  });

  it('passes multi-turn conversation history within maxContextChars and surfaces thought on steps', async () => {
    const engine = new OfflineFixtureBrowserEngine();
    engine.registerPage({
      sourceId: 'tab_1',
      url: 'https://example.com/docs',
      html: '<!DOCTYPE html><html><title>Docs</title><body><button>Open API Guide</button><p>Welcome to docs</p></body></html>',
      documentVersion: 'doc_v1',
    });

    const bounded = buildCompactedPromptContext({
      snap: null,
      history: [],
      conversation: Array.from({ length: 8 }, (_, i) => ({
        role: i % 2 === 0 ? 'user' : 'assistant',
        text: `Turn message ${i} ` + 'x'.repeat(200),
      })),
      maxContextChars: 600,
      maxRefs: 10,
    });
    expect(bounded.length).toBeLessThanOrEqual(600);
    expect(bounded).toContain('Conversation history:');

    const seenPrompts: string[] = [];
    let callIdx = 0;
    const controller = new SafeBrowserAgentController({
      permissions: new PermissionGateway(),
      getBrowserEngine: () => engine,
      isFrozen: () => false,
      callLlmChat: async (_sys, user) => {
        seenPrompts.push(user);
        callIdx += 1;
        if (callIdx === 1) {
          return JSON.stringify({
            thought: '先查看当前文档页内容',
            nextAction: { type: 'observe' },
          });
        }
        return JSON.stringify({
          thought: '已获取上下文，直接回复',
          nextAction: { type: 'done' },
          reply: '这是多轮对话第一轮回复。',
        });
      },
    });

    await controller.runChatGoal('看看当前页', 'tab_1', { actorLabel: 'GPT-4o mini' });
    const firstTurnState = controller.getState();
    expect(firstTurnState.steps.some((s) => s.detail?.includes('先查看当前文档页内容'))).toBe(true);
    expect(firstTurnState.steps.every((s) => s.actor === 'GPT-4o mini')).toBe(true);

    callIdx = 0;
    const followUpController = new SafeBrowserAgentController({
      permissions: new PermissionGateway(),
      getBrowserEngine: () => engine,
      isFrozen: () => false,
      callLlmChat: async (_sys, user) => {
        seenPrompts.push(user);
        return JSON.stringify({
          thought: '基于上一轮历史回答',
          nextAction: { type: 'done' },
          reply: '你刚才问的是 Docs 页面。',
        });
      },
    });
    await followUpController.runChatGoal('第一句问题', 'tab_1');
    await followUpController.runChatGoal('我刚才问了什么？', 'tab_1');
    expect(seenPrompts.at(-1)).toContain('Conversation history:');
    expect(seenPrompts.at(-1)).toContain('第一句问题');
  });

  it('clears virtual cursor when runChatGoal completes and supports custom actorLabel', async () => {
    const engine = new OfflineFixtureBrowserEngine();
    engine.registerPage({
      sourceId: 'tab_cur',
      url: 'https://example.com',
      html: '<!DOCTYPE html><html><title>Cursor Demo</title><body><button>Next</button></body></html>',
      documentVersion: 'doc_v1',
    });
    let clearedCount = 0;
    (
      engine as unknown as { clearAgentCursor: (sourceId: string) => Promise<void> }
    ).clearAgentCursor = async () => {
      clearedCount += 1;
    };

    const controller = new SafeBrowserAgentController({
      permissions: new PermissionGateway(),
      getBrowserEngine: () => engine,
      isFrozen: () => false,
      callLlmChat: async () =>
        JSON.stringify({ nextAction: { type: 'done' }, reply: '完成。' }),
    });

    await controller.runChatGoal('你好', 'tab_cur', { actorLabel: 'Gemini 2.5 Flash' });
    expect(controller.getState().actor).toBe('Gemini 2.5 Flash');
    expect(clearedCount).toBe(1);
  });

  it('previews cursor glide on safe controls and blocks locked destructive/password/nav controls', () => {
    const win = new Window({ url: 'https://example.com' });
    win.document.body.innerHTML = `
      <nav><button id="nav-btn">Home</button></nav>
      <main>
        <button id="safe-btn">Open Details</button>
        <input id="note-input" type="text" placeholder="Note" />
        <button id="del-btn">Delete Account</button>
        <input id="pw-input" type="password" />
      </main>
    `;
    const evalInWin = <T,>(code: string): T => win.eval(code) as T;

    const refs = evalInWin<Array<{ ref: string; name: string; locked: boolean }>>(
      buildDomInteractiveRefsScript(),
    );
    const numOf = (name: string) => Number(refs.find((r) => r.name.includes(name))!.ref.slice(1));

    const safePreview = evalInWin<{ ok: boolean }>(
      buildDomPreviewRefCursorScript(numOf('Open Details'), 'Cursor', 'click'),
    );
    expect(safePreview.ok).toBe(true);
    expect(win.document.getElementById('intra-agent-cursor')).not.toBeNull();
    expect(win.document.getElementById('intra-agent-cursor-label')?.textContent).toBe('Cursor');

    const fillPreview = evalInWin<{ ok: boolean }>(
      buildDomPreviewRefCursorScript(numOf('Note'), 'Codex', 'fill'),
    );
    expect(fillPreview.ok).toBe(true);

    expect(
      evalInWin<{ ok: boolean; error?: string }>(
        buildDomPreviewRefCursorScript(numOf('Delete Account'), 'Codex', 'click'),
      ),
    ).toEqual({ ok: false, error: 'REF_LOCKED_DESTRUCTIVE' });

    expect(
      evalInWin<{ ok: boolean; error?: string }>(
        buildDomPreviewRefCursorScript(numOf('Home'), 'Codex', 'click'),
      ),
    ).toEqual({ ok: false, error: 'REF_LOCKED_NAV' });

    const pwRef = Number(
      refs.find((r) => r.name === '[REDACTED_PASSWORD_FIELD]')!.ref.slice(1),
    );
    expect(
      evalInWin<{ ok: boolean; error?: string }>(
        buildDomPreviewRefCursorScript(pwRef, 'Codex', 'fill'),
      ),
    ).toEqual({ ok: false, error: 'REF_LOCKED_SECRET' });

    void win.happyDOM.close();
  });

  it('resumeAndContinue finishes paused multi-agent demo and marks paused step done', async () => {
    const engine = new OfflineFixtureBrowserEngine();
    engine.registerPage({
      sourceId: 'tab_demo_resume',
      url: 'https://ops.corp.internal/issues/48291',
      html: `<!DOCTYPE html><html><title>Issue 48291</title><body><main>
        <button type="button">Expand Trace</button>
        <textarea aria-label="draft-comment"></textarea>
        <button type="button">Delete Issue</button>
      </main></body></html>`,
      documentVersion: 'doc_v1',
    });

    const controller = new SafeBrowserAgentController({
      permissions: new PermissionGateway(),
      getBrowserEngine: () => engine,
      isFrozen: () => false,
      resolveStarterErrorUrl: () => 'https://ops.corp.internal/issues/48291',
    });

    const paused = await controller.runMultiAgentDemo('tab_demo_resume', { stepDelayMs: 0 });
    expect(paused.status).toBe('paused_human');
    expect(paused.takeoverActive).toBe(true);

    const resumed = await controller.resumeAndContinue();
    expect(resumed.takeoverActive).toBe(false);
    expect(resumed.status).toBe('completed');
    expect(resumed.steps.some((s) => s.status === 'paused_human')).toBe(false);
    expect(resumed.steps.some((s) => s.title.includes('排障任务完成'))).toBe(true);
    expect(resumed.messages.at(-1)?.text).toContain('协作排障已完成');
  });

  it('resumeAndContinue continues paused LLM chat after login wall clears without duplicating user message', async () => {
    const engine = new OfflineFixtureBrowserEngine();
    engine.registerPage({
      sourceId: 'tab_login_resume',
      url: 'https://sso.corp.internal/login',
      html: '<!DOCTYPE html><html><title>SSO Login</title><body><form><input type="password" /></form></body></html>',
      documentVersion: 'doc_v1',
    });

    let callCount = 0;
    const controller = new SafeBrowserAgentController({
      permissions: new PermissionGateway(),
      getBrowserEngine: () => engine,
      isFrozen: () => false,
      callLlmChat: async () => {
        callCount += 1;
        if (callCount === 1) {
          return JSON.stringify({ nextAction: { type: 'observe' } });
        }
        return JSON.stringify({
          nextAction: { type: 'done' },
          reply: '已登录成功，控制台一切正常。',
        });
      },
    });

    const paused = await controller.runChatGoal('检查控制台状态', 'tab_login_resume');
    expect(paused.status).toBe('paused_human');
    expect(paused.messages.filter((m) => m.role === 'user')).toHaveLength(1);

    engine.updatePage(
      'tab_login_resume',
      '<!DOCTYPE html><html><title>Dashboard</title><body><main><p>All systems operational</p></main></body></html>',
      'doc_v2',
      'https://ops.corp.internal/dashboard',
    );

    const resumed = await controller.resumeAndContinue();
    expect(resumed.status).toBe('completed');
    expect(resumed.takeoverActive).toBe(false);
    expect(resumed.messages.filter((m) => m.role === 'user')).toHaveLength(1);
    expect(resumed.messages.at(-1)?.text).toBe('已登录成功，控制台一切正常。');
  });
});
