import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

// Never borrow another installation's credential when the current desktop has
// an unsaved draft. An explicit test directory takes precedence over discovery.
export function selectModelProfile(appData, requested) {
  const candidates = requested ? [requested] :
    ['@intra/browser', 'Intra', 'Electron'].map((name) => path.join(appData, name));
  const profiles = candidates.filter((dir) => existsSync(path.join(dir, 'intra-runtime.sqlite')));
  const sockets = profiles.filter((dir) => existsSync(path.join(dir, 'intra-runtime.sock')));
  const choices = requested || sockets.length === 0 ? profiles : sockets;
  assert.ok(choices.length, 'No Intra profile found. Set INTRA_TEST_SETTINGS_DIR to the Intra user data directory.');
  assert.equal(choices.length, 1, 'Multiple Intra profiles found. Select one with INTRA_TEST_SETTINGS_DIR.');
  const file = path.join(choices[0], 'model-settings.json');
  assert.ok(existsSync(file), 'Selected Intra profile has no saved settings. Use Model & API → Save and apply.');
  return file;
}

// Only the selected HTTPS endpoint and its encrypted key enter the disposable
// profile. Never copy history, custom prompts, pairing records or other keys.
export function readModelConfig(file) {
  const settings = JSON.parse(readFileSync(file, 'utf8'));
  const { baseUrl, modelId, mode } = settings;
  const url = new URL(baseUrl);
  assert.ok(mode === 'byok' && modelId && url.protocol === 'https:' &&
    !url.username && !url.password && !url.search && !url.hash, 'Select an HTTPS provider in Intra');
  const encrypted = settings.encryptedApiKeysByEndpoint?.[url.origin] ??
    (!settings.encryptedApiKeysByEndpoint && (settings.legacyApiKeyEndpoint ?? url.origin) === url.origin
      ? settings.encryptedApiKeyBase64 : undefined);
  assert.ok(encrypted, 'Missing encrypted key for the selected provider');
  return { baseUrl, modelId, mode, encryptedApiKeysByEndpoint: { [url.origin]: encrypted } };
}
