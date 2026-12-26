import { ChevronRight, Copy, FileDown, ShieldCheck, Trash2, Unplug } from 'lucide-react';
import { useEffect, useState } from 'react';
import { clientIdentityLabel } from '@/lib/agent-activity';
import { evidenceLabel, isEvidenceId } from '@/lib/evidence';
import { Select } from '@/components/ui/select';
import { TabAssignmentSelect } from '../TabAssignmentSelect';
import { HOST_PROBE_TIMEOUT_MS } from '../../../shared/ipc-types.ts';
import type { AccessControlStateView, AgentConnectionCheck, BrowserTabInfo, ModelSettingsView } from '../../../shared/ipc-types.ts';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { toast } from '@/components/ui/toaster';
import { useI18n } from '@/i18n/index.tsx';

export interface Confirmation {
  title: string;
  description: string;
  action: string;
  destructive?: boolean;
  run: () => void | Promise<void>;
}

interface AccessProps {
  state: AccessControlStateView;
  confirm: (question: Confirmation) => void;
}

type Client = AccessControlStateView['pairedClients'][number];

type CheckReason = 'online' | 'ipc_timeout' | 'ipc_error' | NonNullable<AgentConnectionCheck['reason']>;

function useConnectionCheck(state: AccessControlStateView) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; reason: CheckReason; check?: AgentConnectionCheck }>();
  // The initial state has no frozen flag. Receiving false on startup is not a grant change.
  const key = JSON.stringify([attempt, Boolean(state.frozen), state.pairedClients.map(
    ({ clientId, scopes, assignedTabId }) => [clientId, scopes, assignedTabId],
  )]);
  useEffect(() => {
    let settled = false;
    const finish = (reason: CheckReason, check?: AgentConnectionCheck) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      setResult({ key, reason, check });
    };
    // IPC can stall outside the socket's deadline. End the UI attempt even if
    // invoke never settles, and never let a late reply overwrite a newer one.
    const timer = setTimeout(() => finish('ipc_timeout'), HOST_PROBE_TIMEOUT_MS + 500);
    const run = async () => {
      try {
        const check = await window.intra.accessControl.checkConnection();
        finish(check.hostOnline ? 'online' : check.reason ?? 'socket_error', check);
      } catch {
        finish('ipc_error');
      }
    };
    void run();
    return () => { settled = true; clearTimeout(timer); };
  }, [key]);
  const completed = result?.key === key ? result : undefined;
  return {
    check: completed?.check,
    reason: completed?.reason ?? 'checking',
    completedAttempt: completed ? attempt : undefined,
    retry: () => setAttempt((n) => n + 1),
  };
}

function PolicyPreview({ clientId, tabs }: { clientId: string; tabs: BrowserTabInfo[] }) {
  const { t } = useI18n();
  const [chosen, setChosen] = useState('');
  const pages = tabs.filter(tab => !tab.crashed && !tab.isLoading && /^https?:\/\//i.test(tab.sanitizedUrl));
  const page = pages.find(tab => tab.id === chosen) ?? pages[0];
  const [result, setResult] = useState<import('@intra/permissions').PolicyExplanation | null>();
  const tabId = page?.id;
  const version = page?.documentVersion;
  useEffect(() => {
    let current = true;
    setResult(undefined);
    if (tabId && version) {
      void window.intra.accessControl.simulatePolicy(clientId, tabId, version)
        .then(value => { if (current) setResult(value); })
        .catch(() => { if (current) setResult(null); });
    }
    return () => { current = false; };
  }, [clientId, tabId, version]);
  if (!page) return null;
  return (
    <div className="settings-tab-assignment">
      <strong>{t('policy.title')}</strong>
      <Select label={t('policy.title')} value={page.id} onChange={setChosen}
        options={pages.map(tab => ({ value: tab.id, label: tab.id + ' · ' + new URL(tab.sanitizedUrl).host }))} />
      <small role="status" data-testid="policy-decision">
        {result ? t(`policy.${result.decision}`) : result === null ? t('access.changeFailed') : '…'}
        {result?.deniedBy.length ? <span><br />{t('policy.deny')} · {result.deniedBy.join(', ')}</span> : null}
        {result?.allowedBy.length ? <span><br />{t('policy.allow')} · {result.allowedBy.join(', ')}</span> : null}
      </small>
      <small>{t('policy.hint')}</small>
    </div>
  );
}

function PairedTool({ client, confirm, tabs, clients, check }: Pick<AccessProps, 'confirm'> & {
  client: Client;
  tabs: BrowserTabInfo[];
  clients: Client[];
  check?: AgentConnectionCheck['clients'][number];
}) {
  const [assigning, setAssigning] = useState(false);
  const { t, locale } = useI18n();
  // MCP discovery authenticates without triggering a state broadcast. Either
  // the check or an activity update may carry the newer UTC timestamp.
  const lastSeen = [client.lastSeenAt, check?.lastSeenAt].filter(Boolean).sort().at(-1);
  const { clientId, scopes } = client;
  const peers = clients.filter((peer) => peer.label === client.label);
  const label = peers.length > 1
    ? clientIdentityLabel(client.label, clientId, peers.map((peer) => peer.clientId))
    : client.label;
  const actions = scopes?.includes('browser_actions');
  const content = scopes?.includes('page_content');
  const levels = [
    {
      scope: 'settings.scopeReadOnly', hint: 'settings.readHint', done: 'toast.updatedClientScopeReadOnly',
      grants: ['read_airlock'], selected: !actions,
    },
    {
      scope: 'settings.scopeActions', hint: 'settings.actionsHint',
      done: content ? 'toast.updatedClientScopeNoContent' : 'toast.updatedClientScopeActions',
      grants: ['read_airlock', 'browser_actions'], selected: actions && !content,
    },
    {
      scope: 'settings.scopeActionsContent', hint: 'settings.contentHint', done: 'toast.updatedClientScopeContent',
      grants: ['read_airlock', 'browser_actions', 'page_content'], selected: actions && content,
    },
  ] as const;
  const current = levels.find((level) => level.selected) ?? levels[0];

  return (
    <details className="settings-tool">
      <summary>
        <span className="settings-copy">
          <strong><bdi>{label}</bdi></strong>
          {check ? (
            <>
              <small data-testid="client-check" data-client-id={clientId} data-tools={check.toolCount}
                data-tab-id={check.assignedTabId ?? ''} data-page-content={check.pageContent}>
                {t('onboarding.tools', { count: check.toolCount })} · {t(check.pageContent ? 'onboarding.bodyOn' : 'onboarding.bodyOff')}
                {' · '}{!actions ? t('onboarding.readOnly') : check.assignedTabId
                  ? t('onboarding.bound', { id: check.assignedTabId }) : t('onboarding.unbound')}
              </small>
              <small>{lastSeen ? t('onboarding.lastSeen', { time: new Date(lastSeen).toLocaleString(locale) })
                : t('onboarding.noCalls')}</small>
              {client.task?.status === 'paused_human' && <small>{t('onboarding.paused')}</small>}
            </>
          ) : actions && <small>{client.assignedTabId ?? t('access.unassigned')}</small>}
        </span>
        <Badge tone={actions ? 'warning' : 'neutral'}>{t(current.scope)}</Badge>
        <ChevronRight size={15} />
      </summary>
      <div className="settings-permissions">
        {levels.map(({ scope, hint, done, grants, selected }) => (
          <button key={scope} type="button" disabled={selected || assigning} aria-pressed={selected}
            onClick={() => confirm({
              title: t('settings.changeAccess', { label, level: t(scope) }),
              description: t(hint),
              action: t('settings.confirmAccess'),
              run: async () => {
                const result = await window.intra.accessControl.updateClientScopes(clientId, [...grants]);
                if (!result) throw new Error('Client unavailable');
                toast.success(t(done, { label }));
              },
            })}>
            <span className="settings-radio" />
            <span className="settings-copy"><strong>{t(scope)}</strong><small>{t(hint)}</small></span>
          </button>
        ))}
        {actions && (
          <div className="settings-tab-assignment">
            <TabAssignmentSelect
              tabs={tabs}
              clients={clients}
              clientId={clientId}
              value={client.assignedTabId}
              disabled={assigning}
              onChange={async (id) => {
                setAssigning(true);
                const ok = await window.intra.accessControl
                  .assignClientTab(clientId, id || null).catch(() => false);
                setAssigning(false);
                if (!ok) toast.error(t('access.changeFailed'));
              }}
            />
            <small>{t('access.tabHint')}</small>
          </div>
        )}
        <PolicyPreview key={clientId} clientId={clientId} tabs={tabs} />
        <div className="settings-row">
          <code title={t('approval.techScopeLabel')}>{scopes?.join(', ') || 'read_airlock'}</code>
          <Button className="settings-danger" disabled={assigning} size="sm" variant="ghost" icon={<Unplug size={13} />}
            onClick={() => confirm({
              title: t('settings.revokeTitle', { label }),
              description: t('settings.revokeHint'),
              action: t('settings.revokeCredential'),
              destructive: true,
              run: async () => {
                if (!await window.intra.accessControl.revokeClient(clientId)) throw new Error('Client unavailable');
                toast.success(t('toast.revokedClientFull', { label }));
              },
            })}>
            {t('settings.revokeCredential')}
          </Button>
        </div>
      </div>
    </details>
  );
}

export function ToolSettings({ state, settings, confirm, tabs }: AccessProps & { tabs: BrowserTabInfo[]; settings: ModelSettingsView | null }) {
  const { t } = useI18n();
  const { check, reason, completedAttempt, retry } = useConnectionCheck(state);
  const checking = reason === 'checking';
  const [tool, setTool] = useState('claude');
  const command = tool === 'claude'
    ? settings?.pairClaudeCmd ?? state.pairClaudeCmd
    : settings?.pairCursorCmd ?? state.pairCursorCmd;
  return (
    <div className="settings-stack">
      <section>
        <div className="settings-row">
          <h3>{t('onboarding.check')}</h3>
          <Button data-action="check-connection" loading={checking} size="sm" onClick={retry}>
            {t('onboarding.retry')}
          </Button>
        </div>
        <div className="settings-group">
          <div className="settings-row" role="status" data-testid="connection-check"
            data-attempt={completedAttempt} data-reason={reason}
            data-online={checking ? undefined : Boolean(check?.hostOnline)}
            data-paired={check?.clients.length}>
            <span className="settings-copy">
              <strong>{t(checking ? 'onboarding.checking'
                : reason === 'ipc_timeout' || reason === 'socket_timeout' ? 'onboarding.timeout'
                : check?.hostOnline ? 'onboarding.online' : 'onboarding.offline')}</strong>
              {check?.frozen && <small>{t('onboarding.frozen')}</small>}
              {check?.hostOnline && <small>{check.clients.length
                ? t('onboarding.paired', { count: check.clients.length }) : t('onboarding.pair')}</small>}
            </span>
          </div>
        </div>
      </section>
      <section>
        <h3>{t('settings.pairedClients', { count: state.pairedClients.length })}</h3>
        <div className="settings-group">
          {state.pairedClients.length ? state.pairedClients.map((client) => (
            <PairedTool tabs={tabs} clients={state.pairedClients} key={client.clientId} client={client} confirm={confirm}
              check={check?.clients.find((item) => item.clientId === client.clientId)} />
          )) : <p className="settings-empty">{t('settings.noPairedClients')}</p>}
        </div>
      </section>
      <section>
        <h3>{t('settings.addTool')}</h3>
        <div className="settings-group settings-pair">
          <SegmentedControl value={tool} onChange={setTool} aria-label={t('settings.addTool')}
            options={[{ value: 'claude', label: 'Claude Code' }, { value: 'cursor', label: 'Cursor' }]} />
          <p>{t('settings.devIntro')}</p>
          <div className="settings-command">
            <code>{command}</code>
            <Button size="sm" variant="primary" icon={<Copy size={13} />} disabled={!command}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(command);
                  toast.success(t('settings.copied'));
                } catch {
                  toast.error(t('settings.copyFailed'));
                }
              }}>{t('settings.copyCommand')}</Button>
          </div>
        </div>
      </section>
      <p className="settings-note"><ShieldCheck size={15} />{t('settings.readHint')}</p>
    </div>
  );
}

export function AuditSettings({ state, confirm, leave }: AccessProps & { leave: (run: () => void) => void }) {
  const { t, locale } = useI18n();
  const counters = state.funnelMetrics?.counters;
  const audits = state.deliveryAudits;
  const [exporting, setExporting] = useState(false);
  return (
    <div className="settings-stack">
      {counters && (
        <section>
          <div className="settings-row">
            <h3>{t('settings.summary')}</h3>
            <Button size="sm" icon={<FileDown size={14} />} loading={exporting} onClick={async () => {
              setExporting(true);
              try {
                const res = await window.intra.accessControl.exportDiagnostics();
                if (res.saved) toast.success(t('toast.exportedMetrics'));
              } catch {
                toast.error(t('settings.actionFailed'));
              } finally {
                setExporting(false);
              }
            }}>{t('settings.exportMetrics')}</Button>
          </div>
          <div className="settings-group settings-counts">
            <div><strong>{counters.deliveredOnceCount}</strong>{t('settings.delivered')}</div>
            <div><strong>{counters.rejectedCount + counters.cancelledCount}</strong>{t('settings.rejected')}</div>
            <div><strong>{counters.staleBlockedCount}</strong>{t('settings.blocked')}</div>
          </div>
        </section>
      )}
      <p className="settings-note">
        <ShieldCheck size={15} />{t('settings.policySummary', {
          rules: state.policyRuleCount ?? '—', profiles: state.registeredProfileCount ?? '—',
        })}
      </p>
      <section>
        <div className="settings-row">
          <h3>{t('settings.auditHeading', { count: audits.length })}</h3>
          {audits.length > 0 && (
            <Button size="sm" variant="ghost" className="settings-danger" icon={<Trash2 size={13} />}
              onClick={() => confirm({
                title: t('settings.clearTitle'),
                description: t('settings.clearHint'),
                action: t('settings.clearRecords'),
                destructive: true,
                run: async () => {
                  await window.intra.accessControl.clearLocalRecords();
                  toast.success(t('toast.clearedRecords'));
                },
              })}>{t('settings.clearRecords')}</Button>
          )}
        </div>
        <div className="settings-group">
          {!audits.length && <p className="settings-empty">{t('settings.noAuditRecords')}</p>}
          {audits.map((a) => (
            <div className="settings-row" key={a.id}>
              <div className="settings-copy">
                <strong>{a.clientLabel} · {t(`settings.audit.${a.decision}`)}</strong>
                <small>{new Date(a.timestamp).toLocaleString(locale)} · {a.fieldCategories.join(' / ') || a.sourceAnchorRef}</small>
              </div>
              {a.decision === 'delivered_once' && isEvidenceId(a.sourceAnchorRef) && (
                <Button size="sm" title={a.sourceAnchorRef} onClick={() => leave(async () => {
                  try {
                    const loc = await window.intra.accessControl.locateEvidence(a.sourceAnchorRef);
                    toast(loc.message);
                  } catch {
                    toast.error(t('settings.actionFailed'));
                  }
                })}>{t('sidebar.locateRef', { ref: evidenceLabel(a.sourceAnchorRef, true) })}</Button>
              )}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
