import { Copy, Download, ExternalLink, Quote } from 'lucide-react';
import type { Artifact, Evidence, Run } from '@intra/runtime';
import type { ModelSettingsView, TaskListEntry } from '../../shared/ipc-types.ts';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DeepResearchProgress,
  type ResearchSection,
  type ResearchSource,
} from '@/components/ui/deep-research-progress';
import { toast } from '@/components/ui/toaster';
import { useI18n } from '@/i18n/index.tsx';

export interface CompareMatrixViewProps {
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

  return (
    <div className="task-stage">
      <div className="task-stage-inner">
        <div className="field-row" style={{ flexWrap: 'wrap', gap: 12 }}>
          <div>
            <h2 style={{ fontSize: 19, fontWeight: 700 }}>{currentTaskEntry.task.goal}</h2>
            {currentRun && (
              <p className="muted" style={{ marginTop: 4 }}>
                {t('compare.metaLine', {
                  version: currentRun.version,
                  count: currentTaskEntry.task.sources.length,
                })}
              </p>
            )}
          </div>

          {activeArtifact && (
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

        {inspectedEvidence && (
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

        {!activeArtifact ? (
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
                    <td style={{ fontWeight: 600 }}>{cand.plan_name}</td>
                    <td>{t('compare.seatsUnit', { count: cand.effective_seats })}</td>
                    <td>
                      <div style={{ fontWeight: 600 }}>
                        {cand.monthly_cny !== null
                          ? t('compare.priceMonthly', {
                              price: cand.monthly_cny.toLocaleString(),
                            })
                          : cand.annual_cny !== null
                            ? t('compare.priceAnnual', {
                                price: cand.annual_cny.toLocaleString(),
                              })
                            : t('compare.priceUnlisted')}
                      </div>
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
                      {cand.billing_supported === 'annual_only'
                        ? t('compare.annualOnly')
                        : cand.billing_supported === 'unknown'
                          ? t('compare.unknown')
                          : t('compare.monthlySupported')}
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
