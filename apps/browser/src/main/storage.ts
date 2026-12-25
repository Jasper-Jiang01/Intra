import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { safeStorage } from 'electron';
import { DEMO_CLIENT_ID } from '../shared/ipc-types.ts';
import { FixtureModelAdapter, OpenAICompatibleModelAdapter, type ModelAdapter } from '@intra/models';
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
    return {
      mode: raw.mode,
      baseUrl: raw.baseUrl,
      modelId: raw.modelId,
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
    (!settings.legacyApiKeyEndpoint || settings.legacyApiKeyEndpoint === endpointKey)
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

export function buildAgentLlmChat(
  settings: PersistedSettingsFile,
): SafeBrowserAgentControllerOptions['callLlmChat'] {
  const baseUrl = settings.baseUrl.trim();
  const modelId = settings.modelId.trim();
  if (settings.mode !== 'byok' || !baseUrl || !modelId) {
    return undefined;
  }
  return async (systemPrompt, userPrompt) => {
    const apiKey = decryptApiKey(settings, baseUrl);
    if (!apiKey && !isLocalLlmBaseUrl(baseUrl)) {
      throw new Error('请先在模型设置中填写 API Key。');
    }
    const normalizedBaseUrl = baseUrl.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
    const url = `${normalizedBaseUrl}/chat/completions`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) {
      headers['Authorization'] = `Bearer ${apiKey}`;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          model: modelId,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          temperature: 0.1,
        }),
      });
      if (!resp.ok) {
        const rawErr = await resp.text().catch(() => '');
        let detail = rawErr;
        try {
          const parsedErr = JSON.parse(rawErr) as { error?: { message?: string } };
          if (typeof parsedErr?.error?.message === 'string') {
            detail = parsedErr.error.message;
          }
        } catch {
          // Keep raw text snippet
        }
        throw new Error(`模型请求失败 (HTTP ${resp.status}): ${detail.slice(0, 180)}`);
      }
      const data = (await resp.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = data.choices?.[0]?.message?.content;
      if (!content || !content.trim()) {
        throw new Error('模型返回了空响应，请检查 Model ID 与接口地址。');
      }
      return content;
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error('模型请求超时（30s），请检查网络或切换模型。');
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };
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
