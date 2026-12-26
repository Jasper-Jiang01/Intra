import { useState } from 'react';
import { ChevronLeft, ChevronRight, LocateFixed, ReceiptText } from 'lucide-react';
import type { TaskResult } from '@intra/runtime';
import { useI18n } from '@/i18n/index.tsx';
import { clientIdentityLabel } from '@/lib/agent-activity';
import { evidenceLabel, isEvidenceId } from '@/lib/evidence';
import { Button } from './ui/button';
import './task-result-card.css';

interface Props {
  results: TaskResult[];
  actorId?: string;
  onLocateEvidence?: (id: string) => void;
}

export function TaskResultCard({ results, actorId, onLocateEvidence }: Props) {
  const filtered = results.filter((row) => !actorId || 'client:' + row.clientId === actorId);
  const first = filtered[0];
  if (!first) return null;
  // New results and actor changes return to the latest receipt.
  return <ResultPage
    key={JSON.stringify([actorId, first.kind === 'task' ? first.taskId : first.requestId])}
    results={filtered} onLocateEvidence={onLocateEvidence}
    peers={results.map((row) => row.clientId)}
  />;
}

function ResultPage({ results, peers, onLocateEvidence }: Props & { peers: string[] }) {
  const { t, locale } = useI18n();
  const [page, setPage] = useState(0);
  const index = Math.min(page, results.length - 1);
  const row = results[index]!;
  const task = row.kind === 'task';
  const client = clientIdentityLabel(row.clientLabel, row.clientId, peers);
  const evidenceId = row.kind === 'delivery' && row.status === 'consumed' ? row.evidenceId : undefined;
  return (
    <section
      className="task-result-card" data-kind={row.kind} data-status={row.status}
      data-client-id={row.clientId} data-task-id={task ? row.taskId : undefined}
      data-request-id={task ? undefined : row.requestId}
      aria-label={t('taskResult.title')}
    >
      <div className="task-result-heading">
        <ReceiptText size={14} aria-hidden />
        <strong>{t(`taskResult.${row.status}`)}</strong>
        {row.updatedAt && <time dateTime={row.updatedAt}>
          {new Date(row.updatedAt).toLocaleTimeString(locale, { hour12: false })}
        </time>}
        {results.length > 1 && (
          <div className="task-result-pages">
            <Button size="xs" variant="ghost" disabled={!index} aria-label={t('taskResult.newer')}
              onClick={() => setPage(index - 1)} icon={<ChevronLeft size={14} />} />
            {index + 1}/{results.length}
            <Button size="xs" variant="ghost" disabled={index === results.length - 1} aria-label={t('taskResult.older')}
              onClick={() => setPage(index + 1)} icon={<ChevronRight size={14} />} />
          </div>
        )}
      </div>
      <div className="task-result-client" title={client}>
        {task ? client : t(row.status === 'consumed' ? 'taskResult.recipient' : 'taskResult.requester', { client })}
      </div>
      {task ? (
        <>
          <div>{t('taskResult.counts', { completed: row.completed, failed: row.failed, unfinished: row.unfinished })}</div>
          {row.drafts > 0 && <div>{t('taskResult.drafts', { count: row.drafts })}</div>}
        </>
      ) : (
        <div className="task-result-delivery">
          <span>{t('taskResult.fields', { count: row.approvedFields })}
            {row.fieldCategories.length > 0 && ' · ' + row.fieldCategories
              .map((field) => t(`taskResult.field.${field}`)).join(locale === 'zh-CN' ? '、' : ', ')}
          </span>
          {isEvidenceId(evidenceId) && onLocateEvidence && (
            <Button data-action="locate-result" size="xs" icon={<LocateFixed size={12} />}
              onClick={() => onLocateEvidence(evidenceId)}>
              {t('activity.locateSource', { evidenceId: evidenceLabel(evidenceId) })}
            </Button>
          )}
          {row.stale && <span role="status">{t('taskResult.expired')}</span>}
        </div>
      )}
    </section>
  );
}
