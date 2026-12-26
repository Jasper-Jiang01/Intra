import type { AgentPlanStep, AgentSessionState } from '@intra/runtime';

// An early UI hint for imperative prompts. It never grants tools or initiates a browser action.
function isActionCommand(text: string): boolean {
  const command = text.trim();
  return (
    /^(?:(?:请|麻烦|帮我|帮忙|你能|能否|可以)\s*)*(?:修复|修好|解决|排查|定位|打开|访问|点击|填写|滚动|向[上下]滚|查看|检查|读取|提取|总结当前)/.test(command) ||
    /^(?:(?:please|can you|could you|help me)\s+)*(?:fix|resolve|debug|investigate|triage|open|visit|click|fill|scroll|inspect|navigate)\b/i.test(command)
  );
}

export function isPageStep(step: AgentPlanStep): boolean {
  return step.action !== 'reply' && step.action !== 'read';
}

// Only a locally initiated Chat turn can open the panel automatically.
export function actionFocusKey(session: AgentSessionState): string | undefined {
  const step = session.steps.at(-1);
  if (!step || step.principalId || step.id !== session.headStepId) return;
  if (step.status === 'paused_human') return 'pause:' + step.id;
  if (step.status !== 'running' && step.status !== 'blocked') return;
  if (isPageStep(step)) return step.taskId ?? step.id;
  if (step.taskGoal && isActionCommand(step.taskGoal)) return step.taskId;
}
