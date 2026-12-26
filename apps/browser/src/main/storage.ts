import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { safeStorage } from 'electron';
import { DEMO_CLIENT_ID } from '../shared/ipc-types.ts';
import {
  chatProviderOptions, DEEPSEEK_FLASH, DEEPSEEK_URL, modelHttpError, modelKeyIssue,
  FixtureModelAdapter, OpenAICompatibleModelAdapter, type ModelAdapter,
} from '@intra/models';
import type { DeclarativePolicyRule } from '@intra/permissions';
import {
  RuntimeStore,
  type ClientScope,
  type SafeBrowserAgentControllerOptions,
} from '@intra/runtime';

export interface PersistedSettingsFile {
  mode: 'fixture' | 'byok';
  baseUrl: string;
  modelId: string;
  temperature?: number;
  customSystemPrompt?: string;
  encryptedApiKeyBase64?: string;
  encryptedApiKeysByEndpoint?: Record<string, string>;
  legacyApiKeyEndpoint?: string;
}

export function normalizeEndpointKey(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  try {
    return new URL(trimmed).origin.toLowerCase();
  } catch {
    return trimmed
      .toLowerCase()
      .replace(/\/+$/, '')
      .replace(/\/chat\/completions$/i, '');
  }
}

interface EncryptedPairedClientsFile {
  encryptedBase64: string;
}

export interface StoredPairedClient {
  clientId: string;
  label: string;
  token: string;
  scopes?: ClientScope[];
  pairedAt: string;
}

export async function createPersistentStore(userDataDir: string): Promise<RuntimeStore> {
  mkdirSync(userDataDir, { recursive: true });
  try {
    const mod = await import('@intra/runtime');
    const dbPath = path.join(userDataDir, 'intra-runtime.sqlite');
    const store = new mod.SqliteRuntimeStore(dbPath);
    store.purgeExpiredSnapshots();
    return store;
  } catch (err) {
    console.warn('[Intra] Falling back to in-memory RuntimeStore:', err);
    return new RuntimeStore();
  }
}

export function loadSettings(settingsPath: string): PersistedSettingsFile {
  if (!existsSync(settingsPath)) {
    return {
      mode: 'fixture',
      baseUrl: 'https://api.openai.com/v1',
      modelId: 'gpt-4o-mini',
    };
  }
  try {
    const raw = JSON.parse(readFileSync(settingsPath, 'utf8')) as PersistedSettingsFile;
    // Only upgrade the exact legacy built-in preset, never a custom gateway.
    const oldPreset = raw.baseUrl === DEEPSEEK_URL + '/v1' && raw.modelId === 'deepseek-chat';
    const temp =
      typeof raw.temperature === 'number' && Number.isFinite(raw.temperature)
        ? Math.max(0, Math.min(2, raw.temperature))
        : undefined;
    return {
      mode: raw.mode,
      baseUrl: oldPreset ? DEEPSEEK_URL : raw.baseUrl,
      modelId: oldPreset ? DEEPSEEK_FLASH : raw.modelId,
      temperature: temp,
      customSystemPrompt:
        typeof raw.customSystemPrompt === 'string' ? raw.customSystemPrompt : undefined,
      encryptedApiKeyBase64: raw.encryptedApiKeyBase64,
      encryptedApiKeysByEndpoint: raw.encryptedApiKeysByEndpoint,
      legacyApiKeyEndpoint: raw.legacyApiKeyEndpoint,
    };
  } catch {
    return {
      mode: 'fixture',
      baseUrl: 'https://api.openai.com/v1',
      modelId: 'gpt-4o-mini',
    };
  }
}

export function saveSettings(settingsPath: string, settings: PersistedSettingsFile): void {
  mkdirSync(path.dirname(settingsPath), { recursive: true });
  writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf8');
}

export function decryptApiKey(settings: PersistedSettingsFile, targetBaseUrl?: string): string {
  if (!safeStorage.isEncryptionAvailable()) {
    return '';
  }
  const effectiveUrl = targetBaseUrl ?? settings.baseUrl;
  const endpointKey = normalizeEndpointKey(effectiveUrl);
  const scopedEncrypted = settings.encryptedApiKeysByEndpoint?.[endpointKey];
  if (scopedEncrypted) {
    try {
      return safeStorage.decryptString(Buffer.from(scopedEncrypted, 'base64'));
    } catch {
      return '';
    }
  }
  if (isLocalLlmBaseUrl(effectiveUrl)) {
    return '';
  }
  if (
    !settings.encryptedApiKeysByEndpoint &&
    settings.encryptedApiKeyBase64 &&
    (settings.legacyApiKeyEndpoint ?? normalizeEndpointKey(settings.baseUrl)) === endpointKey
  ) {
    try {
      return safeStorage.decryptString(Buffer.from(settings.encryptedApiKeyBase64, 'base64'));
    } catch {
      return '';
    }
  }
  return '';
}

export function loadEncryptedPairedClients(filePath: string): StoredPairedClient[] {
  if (!existsSync(filePath) || !safeStorage.isEncryptionAvailable()) {
    return [];
  }
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as EncryptedPairedClientsFile;
    if (!parsed.encryptedBase64) return [];
    const plain = safeStorage.decryptString(Buffer.from(parsed.encryptedBase64, 'base64'));
    // Older builds could include a previous process's local demo identity.
    return (JSON.parse(plain) as StoredPairedClient[]).filter((c) => c.clientId !== DEMO_CLIENT_ID);
  } catch {
    return [];
  }
}

export function saveEncryptedPairedClients(filePath: string, clients: StoredPairedClient[]): void {
  if (!safeStorage.isEncryptionAvailable()) {
    // Refuse plaintext disk persistence of client credentials
    return;
  }
  mkdirSync(path.dirname(filePath), { recursive: true });
  const external = clients.filter((c) => c.clientId !== DEMO_CLIENT_ID);
  const encryptedBase64 = safeStorage.encryptString(JSON.stringify(external)).toString('base64');
  writeFileSync(filePath, JSON.stringify({ encryptedBase64 }, null, 2), 'utf8');
}

export function loadEnterprisePolicyRules(filePath: string): DeclarativePolicyRule[] {
  if (!existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
    return Array.isArray(parsed) ? (parsed as DeclarativePolicyRule[]) : [];
  } catch {
    return [];
  }
}

export function buildModelAdapter(settings: PersistedSettingsFile): ModelAdapter {
  const apiKey = decryptApiKey(settings, settings.baseUrl);
  if (settings.mode === 'byok' && settings.baseUrl && settings.modelId) {
    return new OpenAICompatibleModelAdapter({
      baseUrl: settings.baseUrl,
      apiKey,
      modelId: settings.modelId,
    });
  }
  return new FixtureModelAdapter();
}

export function isLocalLlmBaseUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    return false;
  }
}

function chatKeyIssue(baseUrl: string, apiKey: string): string | undefined {
  if (!apiKey && !isLocalLlmBaseUrl(baseUrl)) return '请先在模型设置中填写 API Key。';
  return modelKeyIssue(baseUrl, apiKey);
}

function classifyLlmNetworkError(err: unknown, baseUrl: string, externalAborted?: boolean): Error {
  if (err instanceof Error && err.name === 'AbortError') {
    return new Error(
      externalAborted ? '已取消本次模型请求。' : '模型请求超时（60s），请检查网络或切换模型。',
    );
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (/ECONNREFUSED|fetch failed|ENOTFOUND|ETIMEDOUT/i.test(msg)) {
    return new Error(isLocalLlmBaseUrl(baseUrl)
      ? '无法连接本地模型服务，请确认 Ollama 等服务已启动。'
      : '无法连接模型服务，请检查 API Base URL 和网络连接。');
  }
  if (err instanceof SyntaxError) {
    return new Error('模型响应格式不兼容，请检查 API Base URL 和 Model ID。');
  }
  return err instanceof Error ? err : new Error(msg);
}

async function parseErrorDetail(resp: Response): Promise<string> {
  const rawErr = await resp.text().catch(() => '');
  try {
    const parsedErr = JSON.parse(rawErr) as { error?: { message?: string } };
    if (typeof parsedErr?.error?.message === 'string') {
      return parsedErr.error.message;
    }
  } catch {
    // Keep raw text snippet
  }
  return rawErr;
}

export function buildAgentStructuredChat(
  settings: PersistedSettingsFile,
): SafeBrowserAgentControllerOptions['callLlmStructured'] {
  const baseUrl = settings.baseUrl.trim();
  const modelId = settings.modelId.trim();
  if (settings.mode !== 'byok' || !baseUrl || !modelId) {
    return undefined;
  }
  return async ({ messages, tools, signal, temperature: reqTemp, onChunk }) => {
    const apiKey = decryptApiKey(settings, baseUrl);
    const issue = chatKeyIssue(baseUrl, apiKey);
    if (issue) throw new Error(issue);
    const normalizedBaseUrl = baseUrl.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
    const url = `${normalizedBaseUrl}/chat/completions`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) {
      headers['Authorization'] = `Bearer ${apiKey}`;
    }
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) {
        controller.abort();
      } else {
        signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    const timer = setTimeout(() => controller.abort(), 60_000);
    const temperature =
      typeof reqTemp === 'number' && Number.isFinite(reqTemp)
        ? Math.max(0, Math.min(2, reqTemp))
        : typeof settings.temperature === 'number' && Number.isFinite(settings.temperature)
          ? Math.max(0, Math.min(2, settings.temperature))
          : 0.1;

    const sendRequest = async (includeStreamOptions: boolean): Promise<Response> => {
      const body: Record<string, unknown> = {
        model: modelId,
        ...chatProviderOptions(baseUrl, modelId),
        messages,
        temperature,
        stream: true,
      };
      if (includeStreamOptions) {
        body['stream_options'] = { include_usage: true };
      }
      if (tools && tools.length > 0) {
        body['tools'] = tools;
        body['tool_choice'] = 'auto';
      }
      return fetch(url, {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify(body),
      });
    };

    try {
      let resp = await sendRequest(true);
      if (!resp.ok && (resp.status === 400 || resp.status === 422)) {
        const detail = await parseErrorDetail(resp);
        if (/stream_options/i.test(detail)) {
          resp = await sendRequest(false);
        } else if (tools && tools.length > 0 && /\b(tools?|function)/i.test(detail)) {
          return { content: '', toolCalls: [], unsupportedTools: true };
        } else {
          throw new Error(modelHttpError(resp.status));
        }
      }
      if (!resp.ok) {
        const detail = await parseErrorDetail(resp);
        if (
          tools &&
          tools.length > 0 &&
          (resp.status === 400 || resp.status === 422) &&
          /\b(tools?|function)/i.test(detail)
        ) {
          return { content: '', toolCalls: [], unsupportedTools: true };
        }
        throw new Error(modelHttpError(resp.status));
      }

      const contentType = resp.headers.get('content-type') ?? '';
      if (contentType.includes('text/event-stream') && resp.body) {
        const reader = resp.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        let fullContent = '';
        let fullReasoning = '';
        const toolCallAcc = new Map<number, { id: string; name: string; arguments: string }>();
        let usage:
          | { promptTokens: number; completionTokens: number; totalTokens: number }
          | undefined;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? '';
          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line.startsWith('data:')) continue;
            const payload = line.slice(5).trim();
            if (!payload || payload === '[DONE]') continue;
            try {
              const chunk = JSON.parse(payload) as {
                choices?: Array<{
                  delta?: {
                    content?: string;
                    reasoning_content?: string;
                    reasoning?: string;
                    tool_calls?: Array<{
                      index?: number;
                      id?: string;
                      function?: { name?: string; arguments?: string };
                    }>;
                  };
                }>;
                usage?: {
                  prompt_tokens?: number;
                  completion_tokens?: number;
                  total_tokens?: number;
                };
              };
              if (chunk.usage && typeof chunk.usage.total_tokens === 'number') {
                usage = {
                  promptTokens: chunk.usage.prompt_tokens ?? 0,
                  completionTokens: chunk.usage.completion_tokens ?? 0,
                  totalTokens: chunk.usage.total_tokens,
                };
              }
              const delta = chunk.choices?.[0]?.delta;
              if (!delta) continue;
              const contentDelta = typeof delta.content === 'string' ? delta.content : undefined;
              const reasoningDelta =
                typeof delta.reasoning_content === 'string'
                  ? delta.reasoning_content
                  : typeof delta.reasoning === 'string'
                    ? delta.reasoning
                    : undefined;
              if (contentDelta) fullContent += contentDelta;
              if (reasoningDelta) fullReasoning += reasoningDelta;
              let toolCallName: string | undefined;
              if (Array.isArray(delta.tool_calls)) {
                for (const tcDelta of delta.tool_calls) {
                  const idx = typeof tcDelta.index === 'number' ? tcDelta.index : 0;
                  const entry = toolCallAcc.get(idx) ?? {
                    id: tcDelta.id || `call_${Date.now()}_${idx}`,
                    name: '',
                    arguments: '',
                  };
                  if (tcDelta.id) entry.id = tcDelta.id;
                  if (tcDelta.function?.name) {
                    entry.name += tcDelta.function.name;
                    toolCallName = entry.name;
                  }
                  if (tcDelta.function?.arguments) {
                    entry.arguments += tcDelta.function.arguments;
                  }
                  toolCallAcc.set(idx, entry);
                }
              }
              if (contentDelta || reasoningDelta || toolCallName) {
                onChunk?.({ contentDelta, reasoningDelta, toolCallName });
              }
            } catch {
              // Ignore malformed SSE keepalive frames
            }
          }
        }

        const toolCalls = [...toolCallAcc.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([, tc]) => tc)
          .filter((tc) => tc.name.trim().length > 0);
        if (!fullContent.trim() && toolCalls.length === 0) {
          throw new Error('模型返回了空流式响应，请检查 Model ID 与接口地址。');
        }
        return {
          content: fullContent,
          reasoning: fullReasoning || undefined,
          toolCalls,
          usage,
        };
      }

      const data = (await resp.json()) as {
        choices?: Array<{
          message?: {
            content?: string | null;
            reasoning_content?: string;
            reasoning?: string;
            tool_calls?: Array<{
              id?: string;
              function?: { name?: string; arguments?: string };
            }>;
          };
        }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          total_tokens?: number;
        };
      };
      const message = data.choices?.[0]?.message;
      const content = typeof message?.content === 'string' ? message.content : '';
      const reasoning = message?.reasoning_content ?? message?.reasoning;
      const toolCalls = Array.isArray(message?.tool_calls)
        ? message.tool_calls
            .filter((tc) => Boolean(tc.function?.name))
            .map((tc, idx) => ({
              id: tc.id || `call_${Date.now()}_${idx}`,
              name: tc.function!.name!,
              arguments: tc.function!.arguments ?? '{}',
            }))
        : [];
      const usage =
        data.usage && typeof data.usage.total_tokens === 'number'
          ? {
              promptTokens: data.usage.prompt_tokens ?? 0,
              completionTokens: data.usage.completion_tokens ?? 0,
              totalTokens: data.usage.total_tokens,
            }
          : undefined;
      if (reasoning || content) {
        onChunk?.({
          contentDelta: content || undefined,
          reasoningDelta: reasoning || undefined,
        });
      }
      if (!content.trim() && toolCalls.length === 0) {
        throw new Error('模型返回了空响应，请检查 Model ID 与接口地址。');
      }
      return { content, reasoning: reasoning || undefined, toolCalls, usage };
    } catch (err) {
      throw classifyLlmNetworkError(err, baseUrl, signal?.aborted);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onExternalAbort);
    }
  };
}

export function buildAgentLlmChat(
  settings: PersistedSettingsFile,
): SafeBrowserAgentControllerOptions['callLlmChat'] {
  const baseUrl = settings.baseUrl.trim();
  const modelId = settings.modelId.trim();
  if (settings.mode !== 'byok' || !baseUrl || !modelId) {
    return undefined;
  }
  return async (systemPrompt, userPrompt, options) => {
    const apiKey = decryptApiKey(settings, baseUrl);
    const issue = chatKeyIssue(baseUrl, apiKey);
    if (issue) throw new Error(issue);
    const normalizedBaseUrl = baseUrl.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
    const url = `${normalizedBaseUrl}/chat/completions`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) {
      headers['Authorization'] = `Bearer ${apiKey}`;
    }
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    if (options?.signal) {
      if (options.signal.aborted) {
        controller.abort();
      } else {
        options.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    const timer = setTimeout(() => controller.abort(), 60_000);
    const temperature =
      typeof options?.temperature === 'number' && Number.isFinite(options.temperature)
        ? Math.max(0, Math.min(2, options.temperature))
        : typeof settings.temperature === 'number' && Number.isFinite(settings.temperature)
          ? Math.max(0, Math.min(2, settings.temperature))
          : 0.1;
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          model: modelId,
          ...chatProviderOptions(baseUrl, modelId),
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          temperature,
          stream: true,
        }),
      });
      if (!resp.ok) {
        await resp.body?.cancel().catch(() => undefined);
        throw new Error(modelHttpError(resp.status));
      }
      const contentType = resp.headers.get('content-type') ?? '';
      if (contentType.includes('text/event-stream') && resp.body) {
        const reader = resp.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        let fullContent = '';
        let sawStream = false;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? '';
          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line.startsWith('data:')) continue;
            const payload = line.slice(5).trim();
            if (!payload || payload === '[DONE]') continue;
            try {
              const chunk = JSON.parse(payload) as {
                choices?: Array<{
                  delta?: { content?: string; reasoning_content?: string; reasoning?: string };
                }>;
              };
              const delta = chunk.choices?.[0]?.delta;
              if (!delta) continue;
              sawStream = true;
              const contentDelta = typeof delta.content === 'string' ? delta.content : undefined;
              const reasoningDelta =
                typeof delta.reasoning_content === 'string'
                  ? delta.reasoning_content
                  : typeof delta.reasoning === 'string'
                    ? delta.reasoning
                    : undefined;
              if (contentDelta) fullContent += contentDelta;
              if (contentDelta || reasoningDelta) {
                options?.onChunk?.({ contentDelta, reasoningDelta });
              }
            } catch {
              // Ignore malformed SSE keepalive frames
            }
          }
        }
        if (sawStream && fullContent.trim()) {
          return fullContent;
        }
        throw new Error('模型返回了空流式响应，请检查 Model ID 与接口地址。');
      }

      const data = (await resp.json()) as {
        choices?: Array<{
          message?: { content?: string; reasoning_content?: string; reasoning?: string };
        }>;
      };
      const message = data.choices?.[0]?.message;
      const content = message?.content;
      const reasoning = message?.reasoning_content ?? message?.reasoning;
      if (reasoning || content) {
        options?.onChunk?.({
          contentDelta: content ?? undefined,
          reasoningDelta: reasoning ?? undefined,
        });
      }
      if (!content || !content.trim()) {
        throw new Error('模型返回了空响应，请检查 Model ID 与接口地址。');
      }
      return content;
    } catch (err) {
      throw classifyLlmNetworkError(err, baseUrl, options?.signal?.aborted);
    } finally {
      clearTimeout(timer);
      options?.signal?.removeEventListener('abort', onExternalAbort);
    }
  };
}

export async function testAgentLlmConnection(input: {
  baseUrl: string;
  modelId: string;
  apiKey?: string;
  persistedSettings: PersistedSettingsFile;
}): Promise<{ ok: boolean; latencyMs: number; message: string }> {
  const startedAt = Date.now();
  const baseUrl = input.baseUrl.trim();
  const modelId = input.modelId.trim();
  if (!baseUrl || !modelId) {
    return { ok: false, latencyMs: 0, message: '请先填写 API Base URL 与 Model ID。' };
  }
  const apiKey = input.apiKey?.trim() || decryptApiKey(input.persistedSettings, baseUrl);
  const issue = chatKeyIssue(baseUrl, apiKey);
  if (issue) return { ok: false, latencyMs: 0, message: issue };
  const normalizedBaseUrl = baseUrl.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
  const url = `${normalizedBaseUrl}/chat/completions`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model: modelId,
        ...chatProviderOptions(baseUrl, modelId),
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 8,
        temperature: 0,
      }),
    });
    const latencyMs = Math.max(1, Date.now() - startedAt);
    if (!resp.ok) {
      await resp.body?.cancel().catch(() => undefined);
      return { ok: false, latencyMs, message: modelHttpError(resp.status) };
    }
    const data = (await resp.json().catch(() => null)) as { choices?: unknown[] } | null;
    if (!Array.isArray(data?.choices) || !data.choices.length) {
      return { ok: false, latencyMs, message: '响应格式不兼容，请检查 API Base URL 和 Model ID。' };
    }
    return { ok: true, latencyMs, message: `${modelId} (${latencyMs}ms)` };
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - startedAt);
    if (err instanceof Error && err.name === 'AbortError') {
      return { ok: false, latencyMs, message: '连接超时（12s）' };
    }
    return {
      ok: false,
      latencyMs,
      message: '无法连接模型服务，请检查接口地址和网络。',
    };
  } finally {
    clearTimeout(timer);
  }
}

export function resolveIntraIpcPath(
  userDataDir: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (platform === 'win32') {
    const rawUser =
      env['USERNAME'] ||
      env['USER'] ||
      (() => {
        try {
          return os.userInfo().username;
        } catch {
          return 'local';
        }
      })();
    const userSlug = rawUser.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32) || 'local';
    return `\\\\.\\pipe\\intra-runtime-${userSlug}`;
  }
  return path.join(userDataDir, 'intra-runtime.sock');
}

export function resolveTrayIconPath(baseDir: string): string | null {
  const candidates = [
    ...(process.resourcesPath ? [path.join(process.resourcesPath, 'tray-icon.png')] : []),
    path.resolve(baseDir, '../../build/tray-icon.png'),
    path.resolve(process.cwd(), 'apps/browser/build/tray-icon.png'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function resolveStarterFixtureUrl(baseDir: string, fileName: string): string {
  const candidates = [
    ...(process.resourcesPath ? [path.join(process.resourcesPath, 'fixtures', fileName)] : []),
    path.resolve(baseDir, '../../../../benchmarks/fixtures', fileName),
    path.resolve(process.cwd(), '../../benchmarks/fixtures', fileName),
    path.resolve(process.cwd(), 'benchmarks/fixtures', fileName),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return pathToFileURL(candidate).toString();
    }
  }
  return 'https://example.com';
}

export function resolveMcpCliScriptPath(baseDir: string): string {
  const candidates = [
    ...(process.resourcesPath
      ? [
          path.join(process.resourcesPath, 'mcp-server', 'dist', 'cli.js'),
          path.join(process.resourcesPath, 'mcp-server', 'src', 'cli.ts'),
        ]
      : []),
    path.resolve(baseDir, '../../../../packages/mcp-server/dist/cli.js'),
    path.resolve(baseDir, '../../../../packages/mcp-server/src/cli.ts'),
    path.resolve(process.cwd(), '../../packages/mcp-server/dist/cli.js'),
    path.resolve(process.cwd(), '../../packages/mcp-server/src/cli.ts'),
    path.resolve(process.cwd(), 'packages/mcp-server/dist/cli.js'),
    path.resolve(process.cwd(), 'packages/mcp-server/src/cli.ts'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0]!;
}
