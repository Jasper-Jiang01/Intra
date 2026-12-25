import React from 'react';
import {
  ArrowDownUp,
  Eye,
  Globe,
  Hand,
  MessageSquare,
  MousePointerClick,
  PenLine,
  Play,
  Square,
  Trash2,
} from 'lucide-react';
import type { AgentPlanStep, AgentSessionState } from '@intra/runtime';
import {
  AgentCheckpoints,
  type Checkpoint,
  type CheckpointStatus,
} from '@/components/ui/agent-checkpoints-clean';
import { Button } from '@/components/ui/button-clean';

export interface AgentPlanPanelProps {
  session: AgentSessionState;
  onTakeOver: () => void;
  onResume: () => void;
  onStop: () => void;
  onRewind: (stepId: string) => void;
  onClear: () => void;
}

function mapStepStatus(status: AgentPlanStep['status']): CheckpointStatus {
  if (status === 'pending' || status === 'running') return 'running';
  if (status === 'paused_human') return 'paused';
  if (status === 'blocked' || status === 'failed') return 'failed';
  return 'done';
}

function renderStepIcon(step: AgentPlanStep): React.ReactNode {
  if (step.status === 'paused_human') return <Hand size={11} />;
  switch (step.action) {
    case 'navigate':
      return <Globe size={11} />;
    case 'observe':
    case 'read':
      return <Eye size={11} />;
    case 'click':
      return <MousePointerClick size={11} />;
    case 'fill':
      return <PenLine size={11} />;
    case 'scroll':
      return <ArrowDownUp size={11} />;
    case 'reply':
      return <MessageSquare size={11} />;
    default:
      return <Eye size={11} />;
  }
}

/**
 * Module 1 of the Right Pane: Live Agent Checkpoints Graph, Branch/Rewind, and Instant Human Takeover.
 * Updated in real time by BOTH built-in AI Chat and external paired MCP clients (Claude Code / Cursor).
 */
export const AgentPlanPanel: React.FC<AgentPlanPanelProps> = ({
  session,
  onTakeOver,
  onResume,
  onStop,
  onRewind,
  onClear,
}) => {
  const isRunning = session.status === 'running';
  const isPaused = session.takeoverActive || session.status === 'paused_human';

  const checkpoints: Checkpoint[] = session.steps.map((step) => ({
    id: step.id,
    title: step.title,
    parent: step.parentId,
    status: mapStepStatus(step.status),
    at: step.elapsedMs,
    icon: renderStepIcon(step),
  }));

  return (
    <section className="plan-panel" aria-label="执行过程与接管">
      <AgentCheckpoints
        checkpoints={checkpoints}
        head={session.headStepId}
        title="执行过程"
        task={session.actor}
        onRewind={(cp) => onRewind(cp.id)}
      />

      {isPaused && session.pauseReason && (
        <div className="plan-pause-banner">
          <span>{session.pauseReason}</span>
        </div>
      )}

      <div className="plan-actions-row">
        {isPaused ? (
          <Button size="sm" variant="primary" onClick={onResume}>
            <Play size={11.5} />
            <span>交还 AI 继续</span>
          </Button>
        ) : (
          <Button size="sm" variant="secondary" onClick={onTakeOver}>
            <Hand size={12} />
            <span>我来接管</span>
          </Button>
        )}

        {(isRunning || isPaused) && (
          <Button size="sm" variant="secondary" onClick={onStop}>
            <Square size={10.5} />
            <span>停止</span>
          </Button>
        )}

        {(session.steps.length > 0 || session.messages.length > 0) && !isRunning && (
          <button
            type="button"
            className="icon-btn"
            style={{ width: 26, height: 26, marginLeft: 'auto' }}
            title="清空记录"
            aria-label="清空执行过程和对话"
            onClick={onClear}
          >
            <Trash2 size={12} />
          </button>
        )}
      </div>
    </section>
  );
};
