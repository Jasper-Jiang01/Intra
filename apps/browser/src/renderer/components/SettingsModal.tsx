import {
  AppWindow, ArrowUpCircle, Bot, ChevronRight, Globe2, MonitorPlay, Plug,
  ShieldCheck, SlidersHorizontal, X,
} from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import type { AccessControlStateView, AppUpdateCheckResult, BrowserTabInfo, ModelSettingsView } from '../../shared/ipc-types.ts';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { toast, Toaster } from '@/components/ui/toaster';
import { SUPPORTED_LOCALES, useI18n, type Locale } from '@/i18n/index.tsx';
import { detectPresetId, MODEL_PRESETS, type ModelPreset } from '@/lib/app-helpers';
import { AuditSettings, ToolSettings, type Confirmation } from './settings/AccessSettings';
import { ModelSettings } from './settings/ModelSettings';
import { useModelDraft } from './settings/useModelDraft';
import './settings/settings.css';

const sections = {
  general: { label: 'settings.general', icon: SlidersHorizontal },
  model: { label: 'settings.tabModel', icon: Bot },
  tools: { label: 'settings.tabTools', icon: Plug },
  audit: { label: 'settings.tabAudit', icon: ShieldCheck },
  demos: { label: 'settings.tabDemos', icon: MonitorPlay },
} as const;

export type SettingsTab = keyof typeof sections;

export interface SettingsModalProps {
  initialTab: SettingsTab;
  initialPreset?: ModelPreset;
  settings: ModelSettingsView | null;
  onSaved: (settings: ModelSettingsView) => void;
  accessControl: AccessControlStateView;
  tabs: BrowserTabInfo[];
  updateInfo: AppUpdateCheckResult | null;
  checkingUpdate: boolean;
  onCheckUpdate: () => void;
  onOpenUpdateDownload: (url?: string) => void;
  onClose: () => void;
  onOpenAirlockSidebar: () => void;
  onReviewPending: () => void;
  onRunDemo?: () => Promise<void>;
}

function useModal() {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return ref;
}

function ConfirmDialog({ question, dismiss }: { question: Confirmation; dismiss: () => void }) {
  const { t } = useI18n();
  const ref = useModal();
  const [busy, setBusy] = useState(false);
  return (
    <dialog className="settings-confirm" ref={ref} aria-labelledby="settings-confirm-title"
      aria-describedby="settings-confirm-description"
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!busy) dismiss();
      }}>
      <h2 id="settings-confirm-title">{question.title}</h2>
      <p id="settings-confirm-description">{question.description}</p>
      <footer className="settings-footer">
        <Button disabled={busy} onClick={dismiss}>{t('common.cancel')}</Button>
        <Button variant={question.destructive ? 'danger' : 'primary'} loading={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await question.run();
            } catch {
              toast.error(t('settings.actionFailed'));
            } finally {
              dismiss();
            }
          }}>{question.action}</Button>
      </footer>
    </dialog>
  );
}

function GeneralSettings({
  settings, accessControl, updateInfo, checkingUpdate, onCheckUpdate, onOpenUpdateDownload, setSettingsTab,
}: SettingsModalProps & { setSettingsTab: (tab: SettingsTab) => void }) {
  const { t, locale, setLocale } = useI18n();
  const preset = MODEL_PRESETS.find((p) => p.id === detectPresetId(settings));
  const model = !settings ? '—' : settings.mode === 'fixture' ? t('settings.modeFixture')
    : preset?.id === 'ollama' ? t('models.ollama.name')
    : preset && preset.id !== 'custom' ? preset.name : settings.modelId;
  const count = accessControl.pairedClients.length;
  const tools = accessControl.pairedClients.map((client) => client.label).join(locale === 'en' ? ', ' : '、');
  return (
    <div className="settings-stack">
      <section>
        <h3>{t('settings.preferences')}</h3>
        <div className="settings-group">
          <div className="settings-row">
            <Globe2 size={17} />
            <div className="settings-copy">
              <strong>{t('common.language')}</strong>
              <small>{t('settings.immediate')}</small>
            </div>
            <SegmentedControl aria-label={t('common.language')} value={locale}
              onChange={(value) => setLocale(value as Locale)}
              options={SUPPORTED_LOCALES.map(({ code, label }) => ({ value: code, label }))} />
          </div>
        </div>
      </section>
      <section>
        <h3>{t('settings.connections')}</h3>
        <div className="settings-group">
          <button className="settings-row" onClick={() => setSettingsTab('model')}>
            <Bot size={17} />
            <span className="settings-copy">
              <strong>{t('settings.chatModel')}</strong>
              <small>{t('settings.modelHint')}</small>
            </span>
            <span className="settings-value">{model}</span>
            <ChevronRight size={15} />
          </button>
          <button className="settings-row" onClick={() => setSettingsTab('tools')}>
            <Plug size={17} />
            <span className="settings-copy">
              <strong>{t('settings.tabTools')}</strong>
              <small className="settings-truncate">{tools || t('settings.toolsHint')}</small>
            </span>
            <span className="settings-value">{count ? t('settings.connected', { count }) : t('settings.connect')}</span>
            <ChevronRight size={15} />
          </button>
        </div>
      </section>
      <section>
        <h3>{t('settings.about')}</h3>
        <div className="settings-group">
          <div className="settings-row">
            <ArrowUpCircle size={17} />
            <div className="settings-copy">
              <strong>Intra {updateInfo && `v${updateInfo.currentVersion}`}</strong>
              <small>{updateInfo?.status === 'update-available' && updateInfo.latestVersion
                ? t('update.available', { version: updateInfo.latestVersion })
                : updateInfo?.status === 'up-to-date' ? t('update.upToDate')
                : updateInfo?.status === 'error' ? t('update.checkFailed') : t('update.versionLabel')}</small>
            </div>
            {updateInfo?.status === 'update-available' && (
              <Button size="sm" variant="primary" onClick={() => onOpenUpdateDownload(updateInfo.downloadUrl)}>
                {t('update.downloadBtn')}
              </Button>
            )}
            <Button size="sm" loading={checkingUpdate} onClick={onCheckUpdate}>
              {t(checkingUpdate ? 'update.checking' : 'update.checkBtn')}
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}

export function SettingsModal(props: SettingsModalProps) {
  const { settings, accessControl, onClose, onRunDemo } = props;
  const [settingsTab, setSettingsTab] = useState(props.initialTab);
  const { t } = useI18n();
  const dialog = useModal();
  const [question, confirm] = useState<Confirmation | null>(null);
  const model = useModelDraft(settings, props.initialPreset);
  const { dirty, saving } = model;
  const pending = accessControl.pendingPairings.length + accessControl.waitingRequests.length;

  const leave = (after?: () => void) => {
    if (saving) return;
    const run = () => {
      onClose();
      after?.();
    };
    if (dirty) {
      confirm({
        title: t('settings.discardTitle'), description: t('settings.discardHint'),
        action: t('settings.discard'), destructive: true, run,
      });
    } else run();
  };

  const demos = [
    {
      title: 'settings.demoOpenError', hint: 'settings.sampleHint', icon: AppWindow,
      action: 'settings.openSample', disabled: false,
      run: async () => {
        await window.intra.tabs.openErrorConsoleSample();
        toast.success(t('toast.openedErrorSample'));
      },
    },
    {
      title: 'settings.demoTriggerRead', hint: 'settings.demoReadHint', icon: ShieldCheck,
      action: 'settings.startRead', disabled: accessControl.frozen,
      run: async () => {
        props.onOpenAirlockSidebar();
        const result = await window.intra.accessControl.triggerSimulatedRead();
        if (!result.ok) toast.error(t('approval.demoFailed'));
      },
    },
    {
      title: 'settings.demoMultiAgent', hint: 'settings.demoMultiHint', icon: MonitorPlay,
      action: 'settings.startDemo', disabled: !onRunDemo,
      run: async () => {
        props.onOpenAirlockSidebar();
        await onRunDemo?.();
      },
    },
  ] as const;

  return (
    <dialog className="settings-dialog" ref={dialog} aria-label={t('settings.dialogAria')}
      onCancel={(e) => {
        e.preventDefault();
        if (!question) leave();
      }}
      onClick={(e) => { if (e.target === e.currentTarget && !question) leave(); }}>
      <div className="settings-layout">
        <nav aria-label={t('settings.tabsAria')}>
          <h1>{t('settings.dialogAria')}</h1>
          {(Object.keys(sections) as SettingsTab[]).map((tab) => {
            const { label, icon: Icon } = sections[tab];
            return (
              <button key={tab} type="button" disabled={saving}
                aria-current={settingsTab === tab ? 'page' : undefined} onClick={() => setSettingsTab(tab)}>
                <Icon size={16} />{t(label)}
                {tab === 'model' && dirty && <span className="settings-dot" title={t('settings.unsaved')} />}
                {tab === 'general' && props.updateInfo?.status === 'update-available' && <span className="settings-dot" />}
              </button>
            );
          })}
        </nav>
        <div className="settings-pane">
          <header>
            <h2>{t(sections[settingsTab].label)}</h2>
            {pending > 0 && (
              <Button size="sm" disabled={saving} onClick={() => leave(props.onReviewPending)}>
                {t('settings.review')} <Badge tone="warning">{pending}</Badge>
              </Button>
            )}
            <button className="icon-btn" disabled={saving} aria-label={t('settings.closeAria')} onClick={() => leave()}>
              <X size={16} />
            </button>
          </header>
          {settingsTab === 'model' ? (
            <ModelSettings settings={settings} model={model} confirm={confirm} onClose={() => leave()}
              onSaved={(updated) => { props.onSaved(updated); onClose(); }} />
          ) : (
            <div className="settings-scroll" key={settingsTab}>
              {settingsTab === 'general' && <GeneralSettings {...props} setSettingsTab={setSettingsTab} />}
              {settingsTab === 'tools' && <ToolSettings tabs={props.tabs} state={accessControl} settings={settings} confirm={confirm} />}
              {settingsTab === 'audit' && <AuditSettings state={accessControl} confirm={confirm} leave={leave} />}
              {settingsTab === 'demos' && (
                <div className="settings-stack">
                  <div className="settings-group">
                    {demos.map(({ title, hint, icon: Icon, action, disabled, run }) => (
                      <div className="settings-row" key={title}>
                        <Icon size={17} />
                        <div className="settings-copy"><strong>{t(title)}</strong><small>{t(hint)}</small></div>
                        <Button size="sm" disabled={disabled} onClick={() => {
                          const start = () => void run().catch(() => toast.error(t('settings.actionFailed')));
                          if (title === 'settings.demoMultiAgent') {
                            confirm({
                              title: t('settings.startDemoTitle'),
                              description: t(hint) + (dirty ? ' ' + t('settings.discardHint') : ''),
                              action: t(action), destructive: true, run: () => { onClose(); start(); },
                            });
                          } else leave(start);
                        }}>{t(action)}</Button>
                      </div>
                    ))}
                  </div>
                  {!onRunDemo && <p>{t('settings.demoBlocked')}</p>}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      {question && <ConfirmDialog question={question} dismiss={() => confirm(null)} />}
      <Toaster />
    </dialog>
  );
}
