import React, { useMemo, useState } from 'react';
import { Crosshair, ListFilter } from 'lucide-react';
import type { ActivityEvent, PairedClientRecord } from '@intra/runtime';
import { resolveAgentBrand } from '@/components/ui/agent-brand-logos';
import type { MessageKey } from '@/i18n/core';
import { useI18n } from '@/i18n/index.tsx';
import { buildOperationTimeline, type OperationStatus } from '@/lib/activity-timeline';
import { evidenceLabel } from '@/lib/evidence';

const STATUS_TONE: Record<OperationStatus, 'normal' | 'good' | 'warning' | 'blocked' | 'active'> = {
  in_progress: 'active',
  approved: 'warning',
  released: 'good',
  executed: 'normal',
  observed: 'normal',
  blocked: 'blocked',
  withheld: 'blocked',
  unknown: 'warning',
  done: 'normal',
};

export interface OperationTimelineProps {
  events: ActivityEvent[];
  gap: boolean;
  clients: PairedClientRecord[];
  onLocateEvidence?: (evidenceId: string) => void;
  maxGroups?: number;
}

function formatClock(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toTimeString().slice(0, 8);
}

/**
 * One timeline built from the unified zero-body event stream: per-operation cards that show
 * who acted, on what authority, whether it happened, and what left the browser to whom.
 */
export const OperationTimeline: React.FC<OperationTimelineProps> = ({
  events,
  gap,
  clients,
  onLocateEvidence,
  maxGroups = 30,
}) => {
  const { t } = useI18n();
  const [filter, setFilter] = useState('');

  const groups = useMemo(() => {
    const labels = new Map(clients.map((c) => [c.clientId, c.label]));
    const labelFor = (id: string) =>
      id === 'unknown' ? t('timeline.unknownActor') : (labels.get(id) ?? id);
    return buildOperationTimeline(events, labelFor, t);
  }, [events, clients, t]);

  const principals = useMemo(() => {
    const map = new Map<string, string>();
    for (const g of groups) if (!map.has(g.principalId)) map.set(g.principalId, g.actor);
    return map;
  }, [groups]);
  const selected = principals.has(filter) ? filter : '';
  const visible = (selected ? groups.filter((g) => g.principalId === selected) : groups).slice(0, maxGroups);

  if (groups.length === 0 && !gap) return null;

  return (
    <section className="op-timeline" aria-label={t('timeline.title')}>
      <header className="op-timeline-head">
        <strong>{t('timeline.title')}</strong>
        {principals.size > 1 && (
          <label className="activity-filter">
            <ListFilter size={13} />
            <select
              aria-label={t('timeline.filter')}
              value={selected}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="">{t('timeline.all')}</option>
              {Array.from(principals, ([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
      </header>

      {gap && <div className="op-timeline-gap">{t('timeline.gap')}</div>}

      <ol className="op-timeline-list">
        {visible.map((g) => {
          const brand = resolveAgentBrand(g.actor);
          return (
            <li key={g.operationId} className="op-card" data-tone={STATUS_TONE[g.status]}>
              <div className="op-card-head">
                <span className="op-card-icon" aria-hidden="true" style={{ color: brand.color }}>
                  {brand.logo}
                </span>
                <bdi className="op-card-actor">{g.actor}</bdi>
                <span className="op-card-category">{g.summary}</span>
                <span className="op-card-status" data-tone={STATUS_TONE[g.status]}>
                  {t(`timeline.status.${g.status}` as MessageKey)}
                </span>
                <time dateTime={g.lastAt}>{formatClock(g.lastAt)}</time>
              </div>
              <ol className="op-card-stages">
                {g.stages.map((s) => (
                  <li key={s.eventId} data-tone={s.tone}>
                    {s.label}
                  </li>
                ))}
              </ol>
              {g.status === 'released' && g.category === 'read' && (
                <div className="op-card-note">{t('timeline.releasedNote')}</div>
              )}
              {g.evidenceId && g.category === 'read' && onLocateEvidence && (
                <button
                  type="button"
                  className="activity-locate-btn"
                  title={g.evidenceId}
                  onClick={() => onLocateEvidence(g.evidenceId!)}
                >
                  <Crosshair size={11} />
                  {t('activity.locateSource', { evidenceId: evidenceLabel(g.evidenceId) })}
                </button>
              )}
            </li>
          );
        })}
      </ol>
      <div className="activity-note">{t('timeline.privacy')}</div>
    </section>
  );
};
