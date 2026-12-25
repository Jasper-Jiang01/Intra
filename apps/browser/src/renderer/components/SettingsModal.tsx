import { X } from 'lucide-react';
import type { FormEvent } from 'react';
import type {
  AccessControlStateView,
  AppUpdateCheckResult,
  BrowserTabInfo,
  ModelSettingsView,
} from '../../shared/ipc-types.ts';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Select } from '@/components/ui/select';
import { TextField } from '@/components/ui/text-field';
import { toast } from '@/components/ui/toaster';
import { SUPPORTED_LOCALES, useI18n, type Locale } from '@/i18n/index.tsx';
import { MODEL_PRESETS } from '@/lib/app-helpers';

export interface SettingsModalProps {
  open: boolean;
  settingsTab: 'model' | 'dev';
  setSettingsTab: (tab: 'model' | 'dev') => void;
  settings: ModelSettingsView | null;
  selectedPresetId: string;
  setSelectedPresetId: (id: string) => void;
  settingsMode: 'fixture' | 'byok';
  setSettingsMode: (mode: 'fixture' | 'byok') => void;
  settingsBaseUrl: string;
  setSettingsBaseUrl: (val: string) => void;
  settingsModelId: string;
  setSettingsModelId: (val: string) => void;
  settingsApiKey: string;
  setSettingsApiKey: (val: string) => void;
  accessControl: AccessControlStateView;
  activeWebTab: BrowserTabInfo | null;
  updateInfo: AppUpdateCheckResult | null;
  checkingUpdate: boolean;
  onCheckUpdate: () => void;
  onOpenUpdateDownload: (url?: string) => void;
  onClose: () => void;
  onSaveSettings: (e: FormEvent) => void;
  onOpenAirlockSidebar: () => void;
}

export function SettingsModal({
  open,
  settingsTab,
  setSettingsTab,
  settings,
  selectedPresetId,
  setSelectedPresetId,
  settingsMode,
  setSettingsMode,
  settingsBaseUrl,
  setSettingsBaseUrl,
  settingsModelId,
  setSettingsModelId,
  settingsApiKey,
  setSettingsApiKey,
  accessControl,
  activeWebTab,
  updateInfo,
  checkingUpdate,
  onCheckUpdate,
  onOpenUpdateDownload,
  onClose,
  onSaveSettings,
  onOpenAirlockSidebar,
}: SettingsModalProps) {
  const { locale, setLocale, t } = useI18n();

  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-box" role="dialog" aria-modal="true" aria-label={t('settings.dialogAria')}>
        <div
          style={{
            padding: '12px 16px',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
          }}
        >
          <SegmentedControl
            aria-label={t('settings.tabsAria')}
            kind="tabs"
            size="sm"
            variant="tray"
            value={settingsTab}
            onChange={(v) => setSettingsTab(v as 'model' | 'dev')}
            options={[
              { value: 'model', label: t('settings.tabModel') },
              { value: 'dev', label: t('settings.tabDev') },
            ]}
          />
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label={t('settings.closeAria')}
          >
            <X size={14} />
          </button>
        </div>

        <div
          style={{
            padding: '8px 16px',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: 12,
          }}
        >
          <span style={{ fontWeight: 600 }}>{t('common.language')}</span>
          <SegmentedControl
            aria-label={t('common.language')}
            size="sm"
            variant="tray"
            value={locale}
            onChange={(v) => setLocale(v as Locale)}
            options={SUPPORTED_LOCALES.map((loc) => ({
              value: loc.code,
              label: loc.label,
            }))}
          />
        </div>

        <div
          style={{
            padding: '8px 16px',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            fontSize: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 600 }}>{t('update.versionLabel')}</span>
            <code
              className="muted"
              style={{ fontSize: 11, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}
            >
              v{updateInfo?.currentVersion ?? '0.1.0'}
            </code>
            {updateInfo?.status === 'update-available' && updateInfo.latestVersion ? (
              <Badge tone="info">
                {t('update.available', { version: updateInfo.latestVersion })}
              </Badge>
            ) : updateInfo?.status === 'up-to-date' ? (
              <Badge tone="neutral">{t('update.upToDate')}</Badge>
            ) : updateInfo?.status === 'error' ? (
              <Badge tone="warning">{t('update.checkFailed')}</Badge>
            ) : null}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            {updateInfo?.status === 'update-available' && (
              <Button
                size="sm"
                variant="primary"
                onClick={() => onOpenUpdateDownload(updateInfo.downloadUrl)}
              >
                {t('update.downloadBtn')}
              </Button>
            )}
            <Button
              size="sm"
              variant="secondary"
              disabled={checkingUpdate}
              onClick={onCheckUpdate}
            >
              {checkingUpdate ? t('update.checking') : t('update.checkBtn')}
            </Button>
          </div>
        </div>

        {settingsTab === 'model' ? (
          <form
            style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 13 }}
            onSubmit={onSaveSettings}
          >
            <SegmentedControl
              aria-label={t('settings.modeAria')}
              size="sm"
              variant="tray"
              fullWidth
              value={settingsMode}
              onChange={(v) => {
                const nextMode = v as 'fixture' | 'byok';
                setSettingsMode(nextMode);
                if (nextMode === 'fixture') setSelectedPresetId('fixture');
              }}
              options={[
                { value: 'fixture', label: t('settings.modeFixture') },
                { value: 'byok', label: t('settings.modeByok') },
              ]}
            />

            {settingsMode === 'byok' && (
              <>
                <Select
                  label={t('settings.presetLabel')}
                  value={selectedPresetId === 'fixture' ? 'openai' : selectedPresetId}
                  options={MODEL_PRESETS.filter((p) => p.mode === 'byok').map((p) => ({
                    value: p.id,
                    label: p.name,
                    description: p.baseUrl,
                  }))}
                  onChange={(id) => {
                    setSelectedPresetId(id);
                    const found = MODEL_PRESETS.find((p) => p.id === id);
                    if (found) {
                      setSettingsBaseUrl(found.baseUrl);
                      if (found.modelId) setSettingsModelId(found.modelId);
                    }
                  }}
                />
                <TextField
                  label="API Base URL"
                  value={settingsBaseUrl}
                  onChange={(e) => setSettingsBaseUrl(e.target.value)}
                  placeholder="https://api.openai.com/v1"
                />
                <TextField
                  label="Model ID"
                  value={settingsModelId}
                  onChange={(e) => setSettingsModelId(e.target.value)}
                  placeholder="gpt-4o-mini / gemini-2.5-flash / deepseek-chat"
                />
                <TextField
                  label={t('settings.apiKeyLabel')}
                  type="password"
                  value={settingsApiKey}
                  onChange={(e) => setSettingsApiKey(e.target.value)}
                  placeholder={
                    settings?.hasApiKey
                      ? t('settings.apiKeyPlaceholderSaved')
                      : t('settings.apiKeyPlaceholderNew')
                  }
                />
              </>
            )}

            <div
              style={{
                padding: '9px 11px',
                borderRadius: 9,
                border:
                  settingsMode === 'byok'
                    ? '1px solid rgba(2, 132, 199, 0.25)'
                    : '1px solid rgba(16, 185, 129, 0.28)',
                background:
                  settingsMode === 'byok'
                    ? 'rgba(2, 132, 199, 0.055)'
                    : 'rgba(16, 185, 129, 0.07)',
                fontSize: 11.5,
                lineHeight: 1.5,
                display: 'flex',
                flexDirection: 'column',
                gap: 3,
              }}
            >
              <strong
                style={{
                  color: settingsMode === 'byok' ? '#0369a1' : '#065f46',
                  fontSize: 11.5,
                }}
              >
                {t('settings.modelDestTitle')}
              </strong>
              <span style={{ color: 'var(--text-secondary)' }}>
                {(() => {
                  if (settingsMode !== 'byok') {
                    return t('settings.modelDestOffline');
                  }
                  let host = settingsBaseUrl || 'API';
                  let isLocal = false;
                  try {
                    const parsed = new URL(settingsBaseUrl);
                    host = parsed.host;
                    isLocal =
                      parsed.hostname === 'localhost' ||
                      parsed.hostname === '127.0.0.1' ||
                      parsed.hostname === '::1' ||
                      parsed.hostname === '[::1]';
                  } catch {
                    isLocal = /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\])/i.test(
                      settingsBaseUrl,
                    );
                  }
                  return isLocal
                    ? t('settings.modelDestLocal', { host })
                    : t('settings.modelDestCloud', {
                        model: settingsModelId || 'model',
                        host,
                      });
                })()}
              </span>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
              <Button type="button" variant="secondary" onClick={onClose}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" variant="primary">
                {t('common.save')}
              </Button>
            </div>
          </form>
        ) : (
          <div
            style={{
              padding: 16,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
              maxHeight: '72vh',
              overflowY: 'auto',
            }}
          >
            <div style={{ fontSize: 12.5, lineHeight: 1.5, color: 'var(--text-secondary)' }}>
              {t('settings.devIntro')}
            </div>
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 8,
                border: '1px solid var(--border)',
                fontSize: 11.5,
                lineHeight: 1.5,
              }}
            >
              {t('settings.policySummary', {
                rules: accessControl.policyRuleCount ?? 0,
                profiles: accessControl.registeredProfileCount ?? 5,
              })}
            </div>
            <TextField
              label={t('settings.pairClaudeLabel')}
              value={settings?.pairClaudeCmd ?? accessControl.pairClaudeCmd}
              readOnly
              copyable
            />
            <TextField
              label={t('settings.pairCursorLabel')}
              value={settings?.pairCursorCmd ?? accessControl.pairCursorCmd}
              readOnly
              copyable
            />

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Button
                size="sm"
                variant="secondary"
                onClick={async () => {
                  await window.intra.tabs.openErrorConsoleSample();
                  onClose();
                  toast.success(t('toast.openedErrorSample'));
                }}
              >
                {t('settings.demoOpenError')}
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={async () => {
                  onClose();
                  const result = await window.intra.accessControl.triggerSimulatedRead().catch(() => null);
                  if (!result?.ok) toast.error(t('approval.demoFailed'));
                  onOpenAirlockSidebar();
                }}
              >
                {t('settings.demoTriggerRead')}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  onClose();
                  onOpenAirlockSidebar();
                  void window.intra.agentSession.runMultiAgentDemo(
                    activeWebTab?.isNewTab ? undefined : activeWebTab?.id,
                  );
                }}
              >
                {t('settings.demoMultiAgent')}
              </Button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={{ fontSize: 12, fontWeight: 600 }}>
                {t('settings.pairedClients', { count: accessControl.pairedClients.length })}
              </span>
              {accessControl.pairedClients.length === 0 ? (
                <div className="muted" style={{ fontSize: 12 }}>
                  {t('settings.noPairedClients')}
                </div>
              ) : (
                accessControl.pairedClients.map((c) => (
                  <div
                    key={c.clientId}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '6px 10px',
                      borderRadius: 8,
                      border: '1px solid var(--border)',
                      fontSize: 12,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 3,
                        minWidth: 0,
                      }}
                    >
                      <span
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}
                      >
                        <strong>{c.label}</strong>
                        <span className="muted">({c.tokenPreview})</span>
                        <Badge tone={c.scopes?.includes('browser_actions') ? 'warning' : 'neutral'}>
                          {c.scopes?.includes('browser_actions')
                            ? t('settings.scopeActions')
                            : t('settings.scopeReadOnly')}
                        </Badge>
                      </span>
                      <code
                        className="muted"
                        title={t('approval.techScopeLabel')}
                        style={{
                          fontSize: 10.5,
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                        }}
                      >
                        {t('approval.techScopeLabel')}: {(c.scopes && c.scopes.length > 0 ? c.scopes : ['read_airlock']).join(', ')}
                      </code>
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={async () => {
                        await window.intra.accessControl.revokeClient(c.clientId);
                        toast.success(t('toast.revokedClientFull', { label: c.label }));
                      }}
                    >
                      {t('settings.revokeCredential')}
                    </Button>
                  </div>
                ))
              )}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontSize: 12, fontWeight: 600 }}>
                  {t('settings.auditHeading', { count: accessControl.deliveryAudits.length })}
                </span>
                {accessControl.deliveryAudits.length > 0 && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={async () => {
                      await window.intra.accessControl.clearLocalRecords();
                      toast.success(t('toast.clearedRecords'));
                    }}
                  >
                    {t('settings.clearRecords')}
                  </Button>
                )}
              </div>
              <div
                style={{
                  maxHeight: 140,
                  overflowY: 'auto',
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  padding: '6px 10px',
                  fontSize: 11.5,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                }}
              >
                {accessControl.deliveryAudits.length === 0 ? (
                  <span className="muted">{t('settings.noAuditRecords')}</span>
                ) : (
                  accessControl.deliveryAudits.slice(0, 12).map((a) => (
                    <div
                      key={a.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <span>
                        [{a.decision}] <strong>{a.clientLabel}</strong> ·{' '}
                        {a.fieldCategories.length > 0
                          ? a.fieldCategories.join('/')
                          : a.sourceAnchorRef}
                      </span>
                      {a.decision === 'delivered_once' && a.sourceAnchorRef.startsWith('E') && (
                        <button
                          type="button"
                          style={{
                            border: 'none',
                            background: 'none',
                            color: '#0284c7',
                            fontSize: 11,
                            cursor: 'pointer',
                            flexShrink: 0,
                          }}
                          onClick={async () => {
                            const loc = await window.intra.accessControl.locateEvidence(
                              a.sourceAnchorRef,
                            );
                            onClose();
                            toast(loc.message);
                          }}
                        >
                          {t('sidebar.locateRef', { ref: a.sourceAnchorRef })}
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>

            {accessControl.funnelMetrics && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                  fontSize: 11.5,
                }}
              >
                <span>
                  {t('settings.metricsLine', {
                    delivered: accessControl.funnelMetrics.counters.deliveredOnceCount,
                    rejected:
                      accessControl.funnelMetrics.counters.rejectedCount +
                      accessControl.funnelMetrics.counters.cancelledCount,
                    stale: accessControl.funnelMetrics.counters.staleBlockedCount,
                  })}
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={async () => {
                    const res = await window.intra.accessControl.exportDiagnostics();
                    if (res.saved) {
                      toast.success(t('toast.exportedMetrics'));
                    }
                  }}
                >
                  {t('settings.exportMetrics')}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
