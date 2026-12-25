import React from 'react';
import { CheckCircle2, Crosshair, Radio, ShieldAlert } from 'lucide-react';
import type { AgentActivityStep } from '@intra/runtime';

export interface AgentActivityTimelineProps {
  steps: AgentActivityStep[];
  onLocateEvidence: (evidenceId: string) => void;
}

function formatClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toTimeString().slice(0, 8);
}

/**
 * Real-time zero-body AI operation trace inspired by ego (lite) transparency.
 * Displays strictly sanitized phase metadata (never raw page bodies, stack traces, or secrets).
 */
export const AgentActivityTimeline: React.FC<AgentActivityTimelineProps> = ({
  steps,
  onLocateEvidence,
}) => {
  const visibleSteps = steps.slice(0, 16);
  const hasActive = visibleSteps.some((s) => s.status === 'active');

  return (
    <section className="activity-panel" aria-label="AI 正在做什么">
      <div className="activity-panel-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
          {hasActive ? (
            <span className="activity-live-dot" aria-hidden="true" />
          ) : (
            <span className="activity-idle-dot" aria-hidden="true" />
          )}
          <span style={{ fontSize: 12, fontWeight: 700 }}>AI 正在做什么</span>
        </div>
        <span className="activity-count-pill">{steps.length}</span>
      </div>

      {visibleSteps.length === 0 ? (
        <div className="activity-empty">
          暂时没有 AI 请求。当 Claude Code 或 Cursor 需要查看网页时，每一步都会实时显示在这里。
        </div>
      ) : (
        <div className="activity-list">
          {visibleSteps.map((step, index) => (
            <div key={step.id} className="activity-row">
              <div className="activity-rail" aria-hidden="true">
                {step.status === 'done' ? (
                  <CheckCircle2 size={13} style={{ color: '#059669', flexShrink: 0 }} />
                ) : step.status === 'active' ? (
                  <Radio size={13} className="activity-pulse-icon" style={{ color: '#0284c7', flexShrink: 0 }} />
                ) : (
                  <ShieldAlert size={13} style={{ color: '#dc2626', flexShrink: 0 }} />
                )}
                {index < visibleSteps.length - 1 && <span className="activity-line" />}
              </div>

              <div className="activity-content">
                <div className="activity-title-row">
                  <span className="activity-title">{step.title}</span>
                  <span className="activity-time">{formatClock(step.timestamp)}</span>
                </div>

                <div className="activity-meta-row">
                  <span className="activity-client-pill">{step.clientLabel}</span>
                  <span className="activity-detail">{step.detail}</span>
                </div>

                {step.evidenceId && (
                  <div style={{ marginTop: 3 }}>
                    <button
                      type="button"
                      className="activity-locate-btn"
                      onClick={() => onLocateEvidence(step.evidenceId!)}
                    >
                      <Crosshair size={10.5} />
                      <span>回到原位置 ({step.evidenceId})</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
