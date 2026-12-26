import React, { useState } from 'react';
import { ArrowUpRight, Crosshair, ListFilter, Play, ShieldCheck } from 'lucide-react';
import type { AgentActivityStep, AgentSessionState, PairedClientRecord } from '@intra/runtime';
import { resolveAgentBrand } from '@/components/ui/agent-brand-logos';
import { useI18n } from '@/i18n/index.tsx';
import { buildActivity } from '@/lib/agent-activity';
import { evidenceLabel } from '@/lib/evidence';

interface AgentActivityTimelineProps {
  session: AgentSessionState;
  steps: AgentActivityStep[];
  clients: PairedClientRecord[];
  onLocateEvidence: (evidenceId: string) => void;
  onManageAccess: () => void;
  onRunDemo?: () => void;
}

function formatClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toTimeString().slice(0, 8);
}

export function AgentActivityTimeline({
  session, steps, clients, onLocateEvidence, onManageAccess, onRunDemo,
}: AgentActivityTimelineProps) {
  const { t } = useI18n();
  const [filter, setFilter] = useState('');
  const rows = buildActivity(session.steps, session.actor, steps, t);
  const actors = new Map(rows.map((row) => [row.actorKey, row.actor]));
  const selected = actors.has(filter) ? filter : '';
  const visible = selected ? rows.filter((row) => row.actorKey === selected) : rows;
  const operators = clients.filter((client) => client.scopes?.includes('browser_actions'));

  return (
    <section className="activity-panel" aria-label={t('activity.title')}>
      <div className="activity-access">
        <button type="button" onClick={onManageAccess}>
          <ShieldCheck size={15} />
          {t('activity.access')}
          <ArrowUpRight size={13} />
        </button>
        {operators.length > 0 && (
          <div className="activity-operators">
            {operators.map((client) => <bdi key={client.clientId}>{client.label}</bdi>)}
          </div>
        )}
        <p>{operators.length
          ? t('activity.operators', { count: operators.length })
          : t('activity.defaultRead')}</p>
      </div>

      <div className="activity-panel-header">
        <strong>{t('activity.title')}</strong>
        {actors.size > 1 && (
          <label className="activity-filter">
            <ListFilter size={13} />
            <select
              aria-label={t('activity.filter')}
              value={selected}
              onChange={(event) => setFilter(event.target.value)}
            >
              <option value="">{t('activity.all')}</option>
              {Array.from(actors, ([key, name]) => <option key={key} value={key}>{name}</option>)}
            </select>
          </label>
        )}
      </div>

      {visible.length === 0 ? (
        <div className="activity-empty">
          <strong>{t('activity.idle')}</strong>
          {onRunDemo && <p>{t('activity.empty')}</p>}
          {onRunDemo && (
            <button type="button" className="activity-demo" onClick={onRunDemo}>
              <Play size={12} />{t('plan.runMultiAgentDemo')}
            </button>
          )}
        </div>
      ) : (
        <ol className="activity-list" key={selected}>
          {visible.map((row) => {
            const brand = resolveAgentBrand(row.actor);
            return (
              <li key={row.id} className="activity-row" data-tone={row.tone}>
                <span className="activity-rail" aria-hidden="true">
                  <span style={{ color: brand.color }}>{brand.logo}</span>
                </span>
                <div className="activity-content">
                  <div className="activity-title-row">
                    <bdi>{row.actor}</bdi>
                    <time dateTime={row.timestamp}>{formatClock(row.timestamp)}</time>
                  </div>
                  <div className="activity-title">
                    {row.title}
                    {row.evidenceId && !row.canLocate && <small title={row.evidenceId}>{evidenceLabel(row.evidenceId)}</small>}
                  </div>
                  {row.detail && <div className="activity-detail">{row.detail}</div>}
                  {row.canLocate && row.evidenceId && (
                    <button
                      type="button"
                      className="activity-locate-btn"
                      title={row.evidenceId}
                      onClick={() => onLocateEvidence(row.evidenceId!)}
                    >
                      <Crosshair size={11} />
                      {t('activity.locateSource', { evidenceId: evidenceLabel(row.evidenceId) })}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
      <div className="activity-note">{t('activity.privacy')}</div>
    </section>
  );
}
