import { useRef, useState } from 'react';
import type { ModelConnectionTestResult, ModelSettingsView, UpdateModelSettingsInput } from '../../../shared/ipc-types.ts';
import { toast } from '@/components/ui/toaster';
import { useI18n } from '@/i18n/index.tsx';
import type { ModelPreset } from '@/lib/app-helpers';

function initialValues(settings: ModelSettingsView | null, preset?: ModelPreset) {
  const source = preset ?? settings;
  return {
    mode: source?.mode ?? 'fixture',
    baseUrl: source?.baseUrl ?? '',
    modelId: source?.modelId ?? '',
    temperature: settings?.temperature ?? 0.1,
    customSystemPrompt: settings?.customSystemPrompt ?? '',
    apiKey: '',
  };
}

// Own the draft for the lifetime of the dialog. Chat always reads the saved settings.
export function useModelDraft(settings: ModelSettingsView | null, preset?: ModelPreset) {
  const { t } = useI18n();
  const [edited, setEdited] = useState<ReturnType<typeof initialValues> | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<ModelConnectionTestResult | null>(null);
  const attempt = useRef(0);
  const draft = edited ?? initialValues(settings, preset);
  const saved = initialValues(settings);
  const changedFields = draft.baseUrl !== saved.baseUrl || draft.modelId !== saved.modelId ||
    draft.temperature !== saved.temperature || draft.customSystemPrompt !== saved.customSystemPrompt ||
    Boolean(draft.apiKey.trim());
  const dirty = changedFields || draft.mode !== saved.mode;

  function change(patch: Partial<typeof draft>) {
    const next = { ...draft, ...patch };
    if (next.baseUrl !== draft.baseUrl) next.apiKey = '';
    if (next.mode !== draft.mode || next.baseUrl !== draft.baseUrl ||
        next.modelId !== draft.modelId || next.apiKey !== draft.apiKey) {
      attempt.current++;
      setTesting(false);
      setResult(null);
    }
    setEdited(next);
  }

  async function test() {
    const id = ++attempt.current;
    setTesting(true);
    setResult(null);
    try {
      const response = await window.intra.settings.testConnection({
        baseUrl: draft.baseUrl.trim(), modelId: draft.modelId.trim(), apiKey: draft.apiKey.trim() || undefined,
      });
      if (attempt.current === id) setResult(response);
    } catch {
      if (attempt.current === id) setResult({ ok: false, latencyMs: 0, message: t('settings.testFailed') });
    } finally {
      if (attempt.current === id) setTesting(false);
    }
  }

  async function save(onSaved: (updated: ModelSettingsView) => void) {
    if (saving || !dirty || !settings) return;
    setSaving(true);
    try {
      const input: UpdateModelSettingsInput = draft.mode === 'fixture'
        ? { mode: 'fixture', baseUrl: saved.baseUrl, modelId: saved.modelId }
        : { ...draft, apiKey: draft.apiKey.trim() || undefined };
      const updated = await window.intra.settings.update(input);
      onSaved(updated);
      toast.success(updated.mode === 'byok'
        ? t('toast.enabledModel', { model: updated.modelId })
        : t('toast.switchedFixture'));
    } catch (err) {
      const message = err instanceof Error && err.message.includes('DeepSeek API Key')
        ? t('settings.deepSeekKey') : t('settings.saveFailed');
      setResult({ ok: false, latencyMs: 0, message });
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  return { draft, saved, change, changedFields, dirty, saving, testing, result, test, save };
}
