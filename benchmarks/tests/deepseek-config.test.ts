import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerTasksAndSettingsIpc } from '../../apps/browser/src/main/ipc/register-tasks-ipc.ts';
import { DEEPSEEK_FLASH, DEEPSEEK_URL, modelKeyIssue } from '@intra/models';
import {
  buildAgentLlmChat,
  buildAgentStructuredChat,
  loadSettings,
  testAgentLlmConnection,
  type PersistedSettingsFile,
} from '../../apps/browser/src/main/storage.ts';

// Electron is an app dependency, so resolve it from the same workspace as storage.
const electronId = vi.hoisted(async () => {
  const { createRequire } = await import('node:module');
  return createRequire(new URL('../../apps/browser/package.json', import.meta.url)).resolve('electron');
});
const decryptString = vi.hoisted(() => vi.fn(() => 'invalid-id'));
vi.mock(await electronId, () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    decryptString,
  },
}));

const config: PersistedSettingsFile = {
  mode: 'byok',
  baseUrl: DEEPSEEK_URL,
  modelId: DEEPSEEK_FLASH,
  encryptedApiKeysByEndpoint: { [DEEPSEEK_URL]: 'dGVzdA==' },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('DeepSeek connection and chat', () => {
  it('upgrades only the old official preset and keeps its origin-scoped settings', () => {
    const dir = mkdtempSync(join(tmpdir(), 'intra-deepseek-'));
    try {
      const file = join(dir, 'settings.json');
      const old = { ...config, baseUrl: DEEPSEEK_URL + '/v1', modelId: 'deepseek-chat' };
      writeFileSync(file, JSON.stringify(old));
      expect(loadSettings(file)).toMatchObject(config);
      const custom = { ...old, baseUrl: 'https://gateway.example/v1' };
      writeFileSync(file, JSON.stringify(custom));
      expect(loadSettings(file)).toMatchObject(custom);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not save an invalid ID or mark it as usable in settings', () => {
    const handlers = new Map<string, (event: unknown, input?: unknown) => unknown>();
    const setSettings = vi.fn();
    registerTasksAndSettingsIpc({
      handleTrusted: (key: string, callback: (event: unknown, input?: unknown) => unknown) => handlers.set(key, callback),
      assertTrustedSender: vi.fn(), getSettings: () => config, setSettings,
    } as unknown as Parameters<typeof registerTasksAndSettingsIpc>[0]);
    expect(handlers.get('settings:get')!({})).toMatchObject({ hasApiKey: false });
    const save = handlers.get('settings:update')!;
    expect(() => save({}, { ...config, apiKey: 'invalid-id' })).toThrow('DeepSeek API Key');
    expect(() => save({}, config)).toThrow('DeepSeek API Key');
    expect(setSettings).not.toHaveBeenCalled();
  });

  it('blocks a saved ID or masked key before any connection or chat request', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const result = await testAgentLlmConnection({ ...config, persistedSettings: config });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('sk-');
    expect(result.message).not.toContain('invalid-id');
    expect(modelKeyIssue(DEEPSEEK_URL, 'sk-***')).toContain('打码');
    await expect(buildAgentStructuredChat(config)!({ messages: [] })).rejects.toThrow(result.message);
    await expect(buildAgentLlmChat(config)!('test', 'ping')).rejects.toThrow(result.message);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('streams a reply using the same endpoint and non-thinking mode as the test', async () => {
    const body = 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n';
    const fetch = vi.fn().mockResolvedValue(new Response(body, {
      headers: { 'Content-Type': 'text/event-stream' },
    }));
    vi.stubGlobal('fetch', fetch);
    decryptString.mockReturnValueOnce('sk-test-only');
    const response = await buildAgentStructuredChat(config)!({
      messages: [{ role: 'user', content: 'ping' }],
    });
    expect(response.content).toBe('ok');
    expect(fetch.mock.calls[0]?.[0]).toBe(DEEPSEEK_URL + '/chat/completions');
    expect(JSON.parse(fetch.mock.calls[0]?.[1].body)).toMatchObject({
      stream: true, model: 'deepseek-flash', thinking: { type: 'disabled' },
    });
  });

  it('never reuses a legacy key at a different provider during a connection test', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const result = await testAgentLlmConnection({
      baseUrl: 'https://another.example/v1', modelId: 'custom',
      persistedSettings: {
        ...config, encryptedApiKeysByEndpoint: undefined, encryptedApiKeyBase64: 'dGVzdA==',
      },
    });
    expect(result.ok).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('uses the official Flash request format for a connection test', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ choices: [{ message: { content: 'ok' } }] }));
    vi.stubGlobal('fetch', fetch);
    const result = await testAgentLlmConnection({
      ...config, persistedSettings: config, apiKey: 'sk-test-only',
    });
    expect(result.ok).toBe(true);
    expect(fetch.mock.calls[0]?.[0]).toBe('https://api.deepseek.com/chat/completions');
    expect(JSON.parse(fetch.mock.calls[0]?.[1].body)).toMatchObject({
      model: 'deepseek-flash', thinking: { type: 'disabled' },
    });
  });

  it('does not apply official format checks to compatible gateways', async () => {
    const baseUrl = 'https://gateway.example/api.deepseek.com';
    const fetch = vi.fn().mockResolvedValue(Response.json({ choices: [{ message: { content: 'ok' } }] }));
    vi.stubGlobal('fetch', fetch);
    const result = await testAgentLlmConnection({
      baseUrl, modelId: DEEPSEEK_FLASH, apiKey: 'gateway-test-id', persistedSettings: config,
    });
    expect(result.ok).toBe(true);
    expect(JSON.parse(fetch.mock.calls[0]?.[1].body)).not.toHaveProperty('thinking');
  });

  it('reports a rejected Chat request without exposing the server response', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      error: { message: 'server-echo-not-for-display' },
    }, { status: 401 })));
    decryptString.mockReturnValueOnce('sk-test-only');
    const call = buildAgentStructuredChat(config)!({ messages: [{ role: 'user', content: 'ping' }] });
    await expect(call).rejects.toThrow('HTTP 401');
    await expect(call).rejects.not.toThrow('server-echo');
  });

  it('does not report a login page or other HTML response as a successful test', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>Sign in</html>')));
    const result = await testAgentLlmConnection({
      ...config, persistedSettings: config, apiKey: 'sk-test-only',
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('响应格式');
  });

  it.each([401, 402, 429])('reports HTTP %s without echoing provider data', async status => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      error: { message: 'server-echo-not-for-display' },
    }, { status })));
    const result = await testAgentLlmConnection({
      ...config, persistedSettings: config, apiKey: 'sk-test-only',
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('HTTP ' + status);
    expect(result.message).not.toContain('server-echo');
  });
});
