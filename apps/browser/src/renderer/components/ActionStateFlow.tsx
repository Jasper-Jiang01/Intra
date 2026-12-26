import React, { useMemo } from 'react';
import type { ActionGraphAlert, ActionGraphEdge, ActionStateGraphSnapshot } from '@intra/runtime';
import type { MessageKey } from '@/i18n/core';
import { useI18n } from '@/i18n/index.tsx';

const RULE_LABEL_KEYS: Record<ActionGraphAlert['kind'], MessageKey> = {
  repeat_action: 'flow.rule.repeat',
  state_oscillation: 'flow.rule.oscillation',
  cross_origin_burst: 'flow.rule.crossOrigin',
  failure_burst: 'flow.rule.failure',
};

type EdgeTag = 'revisit' | 'noChange' | 'failed' | 'human' | 'crossOrigin' | 'pending';

const TAG_KEYS: Record<EdgeTag, MessageKey> = {
  revisit: 'flow.revisit',
  noChange: 'flow.noChange',
  failed: 'flow.failed',
  human: 'flow.human',
  crossOrigin: 'flow.crossOrigin',
  pending: 'flow.pending',
};

function tagsForEdge(edge: ActionGraphEdge, seenFrom: ReadonlySet<string>): EdgeTag[] {
  const tags: EdgeTag[] = [];
  if (edge.outcome === 'locked_human') tags.push('human');
  else if (edge.outcome !== 'ok') tags.push('failed');
  else if (edge.to === undefined) tags.push('pending');
  else if (!edge.stateChanged && edge.action !== 'scroll') tags.push('noChange');
  else if (edge.stateChanged && seenFrom.has(edge.to)) tags.push('revisit');
  if (edge.crossOrigin) tags.push('crossOrigin');
  return tags;
}

export interface ActionStateFlowProps {
  graph: ActionStateGraphSnapshot | null;
  maxRows?: number;
}

/**
 * Skydive-style live state-transition view of agent web actions.
 * Renders only zero-body graph metadata: short state labels (S1, S2…), action + @ref,
 * and guardrail tags. Never shows page text, URL paths or filled values.
 */
export const ActionStateFlow: React.FC<ActionStateFlowProps> = ({ graph, maxRows = 8 }) => {
  const { t } = useI18n();

  const model = useMemo(() => {
    if (!graph || graph.edges.length === 0) return null;
    const labels = new Map<string, string>();
    const labelOf = (id: string | undefined) => {
      if (!id) return '…';
      let label = labels.get(id);
      if (!label) {
        label = `S${labels.size + 1}`;
        labels.set(id, label);
      }
      return label;
    };
    const seenFrom = new Set<string>();
    const rows = graph.edges.map((edge) => {
      const from = labelOf(edge.from);
      const to = edge.to !== undefined ? labelOf(edge.to) : '…';
      const tags = tagsForEdge(edge, seenFrom);
      seenFrom.add(edge.from);
      return { edge, from, to, tags };
    });
    return {
      rows: rows.slice(-maxRows),
      stateCount: labels.size,
      stepCount: graph.edges.length,
      alerts: graph.alerts.slice(-3).reverse(),
    };
  }, [graph, maxRows]);

  if (!model) return null;

  return (
    <section className="action-flow" aria-label={t('flow.title')}>
      <header className="action-flow-head">
        <span className="action-flow-title">{t('flow.title')}</span>
        <span className="action-flow-summary">
          {t('flow.summary', { states: model.stateCount, steps: model.stepCount })}
        </span>
      </header>

      <ol className="action-flow-rows">
        {model.rows.map(({ edge, from, to, tags }) => (
          <li
            key={edge.id}
            className={`action-flow-row${tags.includes('failed') ? ' is-failed' : ''}${
              tags.includes('revisit') || tags.includes('human') ? ' is-warn' : ''
            }`}
          >
            <span className="action-flow-node">{from}</span>
            <span className="action-flow-arrow">
              {edge.action}
              {edge.targetRef ? ` ${edge.targetRef}` : ''} →
            </span>
            <span className="action-flow-node">{to}</span>
            {tags.map((tag) => (
              <span key={tag} className={`action-flow-tag tag-${tag}`}>
                {t(TAG_KEYS[tag])}
              </span>
            ))}
          </li>
        ))}
      </ol>

      {model.alerts.length > 0 && (
        <div className="action-flow-alerts">
          <span className="action-flow-alerts-title">{t('flow.alertsTitle')}</span>
          {model.alerts.map((alert) => (
            <span key={alert.id} className={`action-flow-alert sev-${alert.severity}`}>
              {t(RULE_LABEL_KEYS[alert.kind])} ·{' '}
              {alert.response === 'pause_human' ? t('flow.paused') : t('flow.alertOnly')}
            </span>
          ))}
        </div>
      )}
    </section>
  );
};
