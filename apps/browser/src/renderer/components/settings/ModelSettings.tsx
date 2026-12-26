import { isDeepSeekEndpoint, modelKeyIssue } from '@intra/models';
import { ChevronRight, HardDrive, PlugZap, ShieldCheck } from 'lucide-react';
import type { ModelSettingsView } from '../../../shared/ipc-types.ts';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Select } from '@/components/ui/select';
import { TextField } from '@/components/ui/text-field';
import { useI18n } from '@/i18n/index.tsx';
import { detectPresetId, MODEL_PRESETS } from '@/lib/app-helpers';
import type { Confirmation } from './AccessSettings';
import type { useModelDraft } from './useModelDraft';

interface ModelSettingsProps {
  settings: ModelSettingsView | null;
  model: ReturnType<typeof useModelDraft>;
  onClose: () => void;
  onSaved: (updated: ModelSettingsView) => void;
  confirm: (question: Confirmation) => void;
}

function endpoint(value: string) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    return url;
  } catch {
    return null;
  }
}

export function ModelSettings({ settings, model, onClose, onSaved, confirm }: ModelSettingsProps) {
  const { locale, t } = useI18n();
  const { draft, saved, change, saving, dirty, testing, result } = model;
  const { mode, baseUrl, modelId, apiKey, temperature, customSystemPrompt } = draft;
  const online = mode === 'byok';
  const url = endpoint(baseUrl);
  const local = url && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const hasSavedKey = settings?.hasApiKey && url && endpoint(settings.baseUrl)?.origin === url.origin;
  const presetId = settings ? detectPresetId({ ...settings, mode: 'byok', baseUrl, modelId }) : 'custom';
  const officialDeepSeek = isDeepSeekEndpoint(baseUrl);
  const keyIssue = mode === 'byok' && apiKey.trim()
    ? modelKeyIssue(baseUrl, apiKey.trim())
    : undefined;
  // The stored key flag only describes the current origin. A test can verify another saved key.
  const needsKey = online && url && !local && !apiKey.trim() && !hasSavedKey && !result?.ok;
  const invalid = online && (!url || !modelId.trim() || Boolean(keyIssue));
  const blocked = saving || testing || invalid || !settings;

  return (
    <form className="settings-model" onSubmit={(e) => {
      e.preventDefault();
      if (!blocked && !needsKey && dirty) void model.save(onSaved);
    }}>
      <div className="settings-scroll">
        <fieldset disabled={saving || !settings} className="settings-stack">
          <SegmentedControl
            aria-label={t('settings.modeAria')}
            fullWidth size="md"
            value={mode}
            onChange={(next) => {
              if (next === mode) return;
              if (next === 'fixture' && model.changedFields) {
                confirm({
                  title: t('settings.discardTitle'), description: t('settings.offlineDiscard'),
                  action: t('settings.discard'), destructive: true,
                  run: () => change({ ...saved, mode: 'fixture' }),
                });
              } else change({ mode: next === 'byok' ? 'byok' : 'fixture' });
            }}
            options={[
              { value: 'fixture', label: t('settings.modeFixture') },
              { value: 'byok', label: t('settings.modeByok') },
            ]}
          />
          {!online ? (
            <div className="settings-offline">
              <HardDrive size={24} />
              <strong>{t('settings.offlineTitle')}</strong>
              <p>{t('settings.modelDestOffline')}</p>
              <Button onClick={() => change({ mode: 'byok' })}>{t('settings.setupModel')}</Button>
            </div>
          ) : (
            <>
              <div className="settings-fields">
                <Select
                  label={t('settings.presetLabel')}
                  value={presetId}
                  options={MODEL_PRESETS.filter((p) => p.mode === 'byok').map((p) => ({
                    value: p.id,
                    label: p.id === 'custom' ? t('models.custom.name') : p.id === 'ollama' ? t('models.ollama.name') : p.name,
                  }))}
                  onChange={(id) => {
                    const preset = MODEL_PRESETS.find((p) => p.id === id);
                    if (!preset) return;
                    change({ baseUrl: preset.baseUrl, modelId: preset.modelId });
                  }}
                />
                <TextField label="Model ID" value={modelId} required spellCheck={false}
                  onChange={(e) => change({ modelId: e.target.value })}
                  error={!modelId.trim() ? t('settings.enterModel') : undefined}
                  placeholder="gpt-4o-mini" />
              </div>
              <TextField label="API Base URL" value={baseUrl} required spellCheck={false}
                onChange={(e) => change({ baseUrl: e.target.value })}
                error={!url ? t('settings.invalidUrl') : undefined}
                placeholder="https://api.openai.com/v1" />
              <TextField
                key={baseUrl}
                label={t('settings.apiKeyLabel')}
                type="password" autoComplete="off" spellCheck={false}
                error={keyIssue && locale === 'en' ? t(officialDeepSeek ? 'settings.deepSeekKey' : 'settings.fullKey') : keyIssue}
                hint={needsKey ? t('settings.keyNeeded') :
                  officialDeepSeek && !keyIssue ? t('settings.deepSeekKey') : undefined}
                value={apiKey}
                onChange={(e) => change({ apiKey: e.target.value })}
                placeholder={t(hasSavedKey ? 'settings.apiKeyPlaceholderSaved' : 'settings.apiKeyPlaceholderNew')}
              />
              {url && (
                <p className="settings-note">
                  <ShieldCheck size={15} />
                  {t(local ? 'settings.modelDestLocal' : 'settings.modelDestCloud', { host: url.host })}
                </p>
              )}
              <div className="settings-test-row">
                <Button loading={testing} disabled={blocked} onClick={model.test}
                  icon={<PlugZap size={14} />}>
                  {t(testing ? 'settings.testingConnection' : 'settings.testConnection')}
                </Button>
                {result && (
                  <span role="status" className={result.ok ? 'is-ok' : 'is-err'}>
                    {t(result.ok ? 'settings.testConnectionOk' : 'settings.testConnectionFail',
                      { message: result.message })}
                  </span>
                )}
              </div>
              <details className="settings-advanced">
                <summary><ChevronRight size={14} />{t('settings.advanced')}</summary>
                <label className="settings-slider-field">
                  {t('settings.temperatureLabel', { value: temperature.toFixed(1) })}
                  <input type="range" min={0} max={2} step={0.1} value={temperature}
                    onChange={(e) => change({ temperature: Number(e.target.value) })} />
                </label>
                <label className="settings-textarea-field">
                  {t('settings.systemPromptLabel')}
                  <textarea rows={3} maxLength={1200} value={customSystemPrompt}
                    onChange={(e) => change({ customSystemPrompt: e.target.value })}
                    placeholder={t('settings.systemPromptPlaceholder')} />
                </label>
              </details>
            </>
          )}
        </fieldset>
      </div>
      <footer className="settings-footer">
        {dirty && <span className="muted">{t('settings.unsaved')}</span>}
        <Button disabled={saving} onClick={onClose}>{t(dirty ? 'common.cancel' : 'common.close')}</Button>
        <Button type="submit" variant="primary" disabled={blocked || Boolean(needsKey) || !dirty} loading={saving}>
          {t('settings.apply')}
        </Button>
      </footer>
    </form>
  );
}
