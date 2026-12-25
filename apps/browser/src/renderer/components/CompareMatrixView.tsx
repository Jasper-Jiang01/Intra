import { Copy, Download, ExternalLink, Quote } from 'lucide-react';
import { useState } from 'react';
import type { Artifact, Evidence, Run } from '@intra/runtime';
import type { BrowserTabInfo, ModelSettingsView, TaskListEntry } from '../../shared/ipc-types.ts';
import { matchResearchTabs } from '../../shared/research-recovery.ts';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DeepResearchProgress,
  type ResearchSection,
  type ResearchSource,
} from '@/components/ui/deep-research-progress';
import { toast } from '@/components/ui/toaster';
import { useI18n } from '@/i18n/index.tsx';
import { parseSiteDomain } from '@/lib/app-helpers';

export interface CompareMatrixViewProps {
  tabs: BrowserTabInfo[];
  frozen: boolean;
  onRunStarted: (runId: string) => Promise<void>;
  currentTaskEntry: TaskListEntry;
  currentRun: Run | null;
  activeArtifact: Artifact | null;
  settings: ModelSettingsView | null;
  researchProgressModel: {
    sources: ResearchSource[];
    sections: ResearchSection[];
  };
  elapsedSeconds: number;
  isRunning: boolean;
  inspectedEvidence: { evidence: Evidence; contextNote?: string } | null;
  onDismissEvidence: () => void;
  onInspectEvidence: (evidenceRefs: string[], label: string) => void;
  onJumpToSourceQuote: (sourceId: string, exactText?: string) => void;
}

export function CompareMatrixView({
  tabs,
  frozen,
  onRunStarted,
  currentTaskEntry,
  currentRun,
  activeArtifact,
  settings,
  researchProgressModel,
  elapsedSeconds,
  isRunning,
  inspectedEvidence,
  onDismissEvidence,
  onInspectEvidence,
  onJumpToSourceQuote,
}: CompareMatrixViewProps) {
  const { t } = useI18n();
  const [recovering, setRecovering] = useState(false);
  const { task } = currentTaskEntry;
  const needsResearch = task.template === 'web_research.v1' && (
    (activeArtifact && !activeArtifact.researchJson) || currentRun?.status === 'failed'
  );
  const ready = needsResearch ? matchResearchTabs(task.sources, tabs) : null;

  const recoverResearch = async () => {
    if (!ready || frozen || recovering) return;
    setRecovering(true);
    try {
      const { runId } = await window.intra.tasks.rerun({
        taskId: task.id,
        changes: {},
        reuseFacts: false,
        researchTabs: ready.map(({ id, documentVersion }) => ({ id, documentVersion })),
      });
      await onRunStarted(runId);
    } catch {
      toast.error(t('compare.researchRetryFailed'));
    } finally {
      setRecovering(false);
    }
  };

  return (
    <div className="task-stage">
      <div className="task-stage-inner">
        <div className="field-row" style={{ flexWrap: 'wrap', gap: 12 }}>
          <div>
            <h2 style={{ fontSize: 19, fontWeight: 700 }}>{currentTaskEntry.task.goal}</h2>
            {currentRun && (
              <p className="muted" style={{ marginTop: 4 }}>
                {t(task.template === 'web_research.v1' ? 'compare.researchMeta' : 'compare.metaLine', {
                  version: currentRun.version,
                  count: currentTaskEntry.task.sources.length,
                })}
              </p>
            )}
          </div>

          {activeArtifact?.markdown.trim() && !needsResearch && (
            <div style={{ display: 'flex', gap: 8 }}>
              <Button
                size="sm"
                variant="secondary"
                icon={<Copy size={13} />}
                onClick={() => {
                  void navigator.clipboard.writeText(activeArtifact.markdown);
                  toast.success(t('toast.copiedMarkdown'));
                }}
              >
                {t('common.copy')}
              </Button>
              <Button
                size="sm"
                variant="primary"
                icon={<Download size={13} />}
                onClick={async () => {
                  const res = await window.intra.artifacts.exportMarkdown(activeArtifact.id);
                  if (res.saved) {
                    toast.success(t('toast.exportedMarkdown'), {
                      description: res.filePath,
                    });
                  }
                }}
              >
                {t('compare.exportReport')}
              </Button>
            </div>
          )}
        </div>

        {inspectedEvidence && !needsResearch && (
          <div className="panel-section" style={{ background: 'var(--surface-subtle)' }}>
            <div className="field-row">
              <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                <Quote size={13.5} />
                <span>{t('compare.evidenceHeading')}</span>
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <Button
                  size="sm"
                  variant="primary"
                  iconRight={<ExternalLink size={12} />}
                  onClick={() =>
                    onJumpToSourceQuote(
                      inspectedEvidence.evidence.sourceId,
                      inspectedEvidence.evidence.locator.exactText,
                    )
                  }
                >
                  {t('compare.highlightSource')}
                </Button>
                <Button size="sm" variant="secondary" onClick={onDismissEvidence}>
                  {t('common.collapse')}
                </Button>
              </div>
            </div>
            <blockquote
              style={{
                paddingLeft: 10,
                borderLeft: '2.5px solid var(--accent)',
                fontSize: 13,
              }}
            >
              “{inspectedEvidence.evidence.quote}”
            </blockquote>
          </div>
        )}

        {needsResearch ? (
          <div className="panel-section">
            <strong>{t(currentRun?.status === 'failed' ? 'compare.researchRetryFailed' : 'compare.researchExpired')}</strong>
            <p className="muted">{t('compare.reopenSources')}</p>
            <ul>
              {task.sources.map((source, index) => (
                <li key={source.sourceId} style={{ overflowWrap: 'anywhere' }}>
                  {ready?.[index]?.title ?? source.title} · {source.url}
                </li>
              ))}
            </ul>
            {ready && settings?.mode === 'byok' && (
              <p>{t('compare.researchDestination', {
                model: settings.modelId,
                host: parseSiteDomain(settings.baseUrl, settings.modelId),
              })}</p>
            )}
            <Button size="sm" variant="primary" disabled={!ready || frozen || !settings}
              loading={recovering} onClick={() => void recoverResearch()}>
              {t('compare.confirmResearch')}
            </Button>
          </div>
        ) : !activeArtifact ? (
          <DeepResearchProgress
            question={currentTaskEntry.task.goal}
            agent={{
              id: 'intra-agent',
              name: 'Intra',
              model:
                currentRun?.modelId ||
                (settings?.mode === 'byok' ? settings.modelId : t('compare.offlineEngine')),
            }}
            sources={researchProgressModel.sources}
            sections={researchProgressModel.sections}
            elapsed={elapsedSeconds}
            status={isRunning ? 'running' : 'done'}
          />
        ) : activeArtifact.researchJson ? (
          <div className="matrix-card">
            <table className="matrix-table">
              <thead>
                <tr>
                  <th style={{ width: 140 }}>{t('compare.dimCol')}</th>
                  {activeArtifact.researchJson.pages.map((p) => (
                    <th key={p.source}>{p.title}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {activeArtifact.researchJson.dimensions.map((dim) => (
                  <tr key={dim}>
                    <td style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>{dim}</td>
                    {activeArtifact.researchJson!.pages.map((p) => {
                      const f = p.findings.find((x) => x.dimension === dim);
                      return (
                        <td key={p.source}>
                          <div>{f?.summary ?? '—'}</div>
                          {f && f.evidence_refs.length > 0 && (
                            <button
                              type="button"
                              className="evidence-trigger"
                              onClick={() => onInspectEvidence(f.evidence_refs, p.title)}
                            >
                              <Quote size={10.5} />
                              <span>{t('compare.locateShort')}</span>
                            </button>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="matrix-card">
            <table className="matrix-table">
              <thead>
                <tr>
                  <th>{t('compare.colPlan')}</th>
                  <th>{t('compare.colSeats')}</th>
                  <th>{t('compare.colCost')}</th>
                  <th>{t('compare.colCycle')}</th>
                  <th>{t('compare.colGuests')}</th>
                  <th>{t('compare.colResult')}</th>
                </tr>
              </thead>
              <tbody>
                {activeArtifact.summaryJson.candidates.map((cand) => (
                  <tr key={cand.source}>
                    <td style={{ fontWeight: 600 }}>
                      {cand.plan_name}
                      {activeArtifact.summaryJson.recommendation?.source === cand.source && (
                        <Badge tone="success" style={{ marginLeft: 6 }}>{t('compare.recommended')}</Badge>
                      )}
                    </td>
                    <td>{t('compare.seatsUnit', { count: cand.effective_seats })}</td>
                    <td>
                      <div style={{ fontWeight: 600 }}>
                        {cand.selected_billing !== 'annual' && cand.monthly_cny !== null
                          ? t('compare.priceMonthly', {
                              price: cand.monthly_cny.toLocaleString(),
                            })
                          : cand.annual_cny !== null
                            ? t('compare.priceAnnual', {
                                price: cand.annual_cny.toLocaleString(),
                              })
                            : t('compare.priceUnlisted')}
                      </div>
                      {cand.selected_billing === 'annual' && cand.annual_cny !== null && (
                        <div className="muted">
                          {t('compare.annualMonthlyEquivalent', {
                            price: (cand.annual_cny / 12).toLocaleString(undefined, { maximumFractionDigits: 2 }),
                          })}
                        </div>
                      )}
                      {cand.evidence_refs.length > 0 && (
                        <button
                          type="button"
                          className="evidence-trigger"
                          onClick={() =>
                            onInspectEvidence(
                              cand.evidence_refs,
                              t('compare.formulaPrefix', { calc: cand.calculation }),
                            )
                          }
                        >
                          <Quote size={10.5} />
                          <span>{t('compare.locateQuote')}</span>
                        </button>
                      )}
                    </td>
                    <td>
                      {{
                        monthly_and_annual: t('compare.monthlyAndAnnual'),
                        annual_only: t('compare.annualOnly'),
                        monthly_only: t('compare.monthlySupported'),
                        unknown: t('compare.unknown'),
                      }[cand.billing_supported]}
                    </td>
                    <td>
                      {cand.supports_guests === true ? (
                        <Badge tone="neutral">{t('compare.supported')}</Badge>
                      ) : cand.supports_guests === false ? (
                        <Badge tone="danger">{t('compare.unsupported')}</Badge>
                      ) : (
                        <Badge tone="warning">{t('compare.unspecified')}</Badge>
                      )}
                    </td>
                    <td>
                      <Badge
                        tone={
                          cand.verdict === 'eligible'
                            ? 'info'
                            : cand.verdict === 'unknown'
                              ? 'warning'
                              : 'neutral'
                        }
                      >
                        {cand.reason}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
