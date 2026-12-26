// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { TaskResult } from '@intra/runtime';
import { TaskResultCard } from './TaskResultCard';

it('filters by principal, pages through receipts and sends the full evidence ID only after pickup', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  const locate = vi.fn();
  const evidenceId = 'E1-abcdefghijklmnop';
  const base = { clientLabel: 'Claude', updatedAt: '', clientId: 'client_1_1' };
  const task: TaskResult = {
    ...base, kind: 'task', taskId: 'task', tabId: 'form', status: 'ended', completed: 3, failed: 2, unfinished: 1, drafts: 1,
  };
  const read: TaskResult = {
    ...base, kind: 'delivery', requestId: 'read', clientId: 'client_1_2', status: 'approved_ready', approvedFields: 2,
    fieldCategories: ['errorType', 'occurredAt'],
  };
  const render = (row: TaskResult, actorId?: string) => act(() => root.render(
    <TaskResultCard results={[row, task]} actorId={actorId} onLocateEvidence={locate} />,
  ));
  const source = () => host.querySelector<HTMLButtonElement>('[data-action="locate-result"]');
  try {
    render(read);
    expect(host.textContent).toContain('待领取');
    expect(host.textContent).toContain('错误类型、发生时间');
    expect(source()).toBeNull();
    const claimed = { ...read, status: 'consumed' as const, evidenceId };
    render(claimed);
    expect(host.textContent).toContain('领取方 Claude · #2');
    expect(host.textContent).toContain('E1');
    expect(host.textContent).not.toContain(evidenceId);
    act(() => source()!.click());
    expect(locate).toHaveBeenCalledWith(evidenceId);
    render({ ...claimed, stale: true });
    expect(host.textContent).toContain('证据已失效');
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="查看较早的结果"]')!.click());
    expect(host.textContent).toContain('完成 3 步 · 失败 2 步 · 未完成 1 步');
    expect(host.textContent).toContain('AI 未执行提交');
    render(claimed, 'client:client_1_1');
    expect(host.textContent).not.toContain('#2');
    expect(source()).toBeNull();
    render(claimed, 'host');
    expect(host.textContent).toBe('');
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
