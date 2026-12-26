import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readModelConfig, selectModelProfile } from './model-test-profile.mjs';

describe('Live model acceptance profile', () => {
  let root;
  beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'intra-profile-test-')); });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function profile(name, { running = false, saved = true, overrides = {} } = {}) {
    const dir = path.join(root, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'intra-runtime.sqlite'), '');
    if (running) writeFileSync(path.join(dir, 'intra-runtime.sock'), '');
    if (saved) writeFileSync(path.join(dir, 'model-settings.json'), JSON.stringify({
      baseUrl: 'https://example.org/api', mode: 'byok', modelId: 'review',
      encryptedApiKeysByEndpoint: { 'https://example.org': 'selected', 'https://other.invalid': 'excluded' },
      customSystemPrompt: 'excluded', ...overrides,
    }));
    return dir;
  }

  it('never falls back to an old provider when the open profile is unsaved', () => {
    profile('Electron');
    profile('@intra/browser', { running: true, saved: false });
    expect(() => selectModelProfile(root)).toThrow('no saved settings');
  });

  it('prefers the instance with a socket over the first saved configuration', () => {
    profile('@intra/browser');
    const active = profile('Electron', { running: true });
    expect(selectModelProfile(root)).toBe(path.join(active, 'model-settings.json'));
  });

  it('requires an explicit choice when discovery is ambiguous', () => {
    const selected = profile('@intra/browser');
    profile('Electron');
    expect(() => selectModelProfile(root)).toThrow('Multiple Intra profiles');
    expect(selectModelProfile(root, selected)).toBe(path.join(selected, 'model-settings.json'));
    expect(() => selectModelProfile(root, path.join(root, 'missing'))).toThrow('No Intra profile');
  });

  it('copies only the active origin and never a prompt or another provider key', () => {
    profile('Intra');
    expect(readModelConfig(selectModelProfile(root))).toEqual({
      baseUrl: 'https://example.org/api', mode: 'byok', modelId: 'review',
      encryptedApiKeysByEndpoint: { 'https://example.org': 'selected' },
    });
  });

  it('rejects an endpoint without a matching encrypted key', () => {
    profile('Intra', { overrides: { baseUrl: 'https://unconfigured.invalid' } });
    expect(() => readModelConfig(selectModelProfile(root))).toThrow('Missing encrypted key');
  });
});
