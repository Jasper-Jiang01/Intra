import { useState } from 'react';
import type { BrowserTaskState, PairedClientRecord } from '@intra/runtime';
import { Select } from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/index.tsx';
import { clientIdentityLabel } from '@/lib/agent-activity';

interface Props {
  clients: PairedClientRecord[];
  frozen: boolean;
  onFollow: (tabId: string) => void;
}

function displayName(client: PairedClientRecord, clients: PairedClientRecord[]) {
  const peers = clients.filter((c) => c.label === client.label).map((c) => c.clientId);
  return peers.length > 1 ? clientIdentityLabel(client.label, client.clientId, peers) : client.label;
}

function TaskRow({ clientId, name, task, clients, frozen, onFollow }: Props & {
  clientId: string;
  name: string;
  task: BrowserTaskState;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const paused = task.status === 'paused_human';
  const [recipient, setRecipient] = useState('');
  const { handoff } = task;
  const candidates = clients.filter((c) => c.clientId !== clientId && !c.assignedTabId && !c.task &&
    c.scopes.includes('browser_actions'));
  const target = candidates.find((c) => c.clientId === recipient);
  const change = async (action: 'end' | 'pause' | 'transfer') => {
    setBusy(true);
    try {
      const api = window.intra.accessControl;
      let ok: boolean;
      if (action === 'transfer') {
        if (!target || handoff?.stage !== 'offered') return;
        ok = await api.transferTask(clientId, task.taskId, handoff.handoffId, target.clientId);
      } else {
        ok = action === 'end'
          ? await api.endTask(clientId, task.taskId)
          : await api.setTaskPaused(clientId, task.taskId, !paused);
      }
      setFailed(!ok);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="browser-task" data-status={task.status} data-tab-id={task.tabId}>
      <div className="browser-task-title">
        <strong><bdi>{name}</bdi></strong>
        <span>{task.tabId}</span>
        <span>{frozen ? t('toolbar.pausedBadge') : t(`spaceTask.${task.pauseReason ?? task.status}`)}</span>
      </div>
      <div className="browser-task-controls">
        <Button size="xs" data-action="follow" variant="ghost" onClick={() => onFollow(task.tabId)}>{t('spaceTask.follow')}</Button>
        <Button size="xs" data-action={paused ? 'resume' : 'pause'} disabled={busy || (paused && frozen)} onClick={() => void change('pause')}>
          {t(paused ? 'spaceTask.resume' : 'spaceTask.pause')}
        </Button>
        <Button size="xs" data-action="end" variant="ghost" title={t('spaceTask.endHint')} disabled={busy}
          onClick={() => void change('end')}>{t('spaceTask.end')}</Button>
      </div>
      {handoff && (
        <div className="browser-task-handoff" data-stage={handoff.stage}>
          <strong>{t(`spaceTask.${handoff.stage}`)} · {t(`spaceTask.${handoff.nextTask}`)}</strong>
          {handoff.stage === 'offered' && (candidates.length ? (
            <>
              <Select
                label={t('spaceTask.recipient')}
                value={target?.clientId ?? ''}
                options={[
                  { value: '', label: t('spaceTask.choose') },
                  ...candidates.map((c) => ({
                    value: c.clientId, label: displayName(c, clients),
                    description: t(c.scopes.includes('page_content') ? 'spaceTask.body' : 'spaceTask.structure'),
                  })),
                ]}
                onChange={setRecipient}
                disabled={busy || frozen}
              />
              <Button size="xs" data-action="transfer" disabled={!target || busy || frozen || task.status !== 'ready'}
                onClick={() => void change('transfer')}>{t('spaceTask.transfer')}</Button>
            </>
          ) : <span>{t('spaceTask.noRecipient')}</span>)}
          {handoff.stage === 'pending' && <span>{t('spaceTask.observe')}</span>}
        </div>
      )}
      {failed && <small role="alert">{t('spaceTask.reassign')}</small>}
    </div>
  );
}

export function BrowserTaskSpaces({ clients, frozen, onFollow }: Props) {
  const { t } = useI18n();
  if (!clients.some((c) => c.task)) return null;
  return (
    <section className="browser-tasks" aria-label={t('spaceTask.title')}>
      {clients.map((client) => {
        const { clientId, task } = client;
        if (!task) return null;
        return <TaskRow key={task.taskId + (task.handoff?.handoffId ?? '')} name={displayName(client, clients)}
          {...{ clientId, clients, task, frozen, onFollow }} />;
      })}
    </section>
  );
}
