// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccessControlStateView, AgentConnectionCheck } from '../../shared/ipc-types.ts';
import { StartActions } from './StartActions';
import { ToolSettings } from './settings/AccessSettings';

const state: AccessControlStateView = {
  pendingPairings: [], waitingRequests: [], lockedRequests: [], activePreview: null,
  deliveryAudits: [], pairClaudeCmd: '', pairCursorCmd: '', pairedClients: [],
};

describe('First run and local connection check', () => {
  let host: HTMLDivElement;
  let root: Root;
  const triggerSimulatedRead = vi.fn().mockResolvedValue({ ok: true });
  const checkConnection = vi.fn<() => Promise<AgentConnectionCheck>>();
  const button = (action: string) => host.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('intra', { accessControl: { checkConnection, triggerSimulatedRead } });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
    host.remove();
    vi.unstubAllGlobals();
    checkConnection.mockReset();
    vi.clearAllMocks();
  });

  it('keeps setup separate from the sample and never starts a read when frozen or busy', async () => {
    const connect = vi.fn();
    const render = (frozen: boolean, pending: boolean) => act(() => {
      root.render(<StartActions onConnect={connect} frozen={frozen} pending={pending} />);
    });
    render(true, false);
    button('connect-agent').click();
    expect(connect).toHaveBeenCalledOnce();
    expect(button('try-sample').disabled).toBe(true);
    render(false, true);
    expect(button('try-sample').disabled).toBe(true);
    render(false, false);
    expect(triggerSimulatedRead).not.toHaveBeenCalled();
    await act(async () => button('try-sample').click());
    expect(triggerSimulatedRead).toHaveBeenCalledWith('sample');
  });

  it('handles a failed check without leaking the IPC error and supports retry', async () => {
    checkConnection.mockRejectedValueOnce(new Error('PRIVATE_PATH'))
      .mockResolvedValueOnce({ hostOnline: true, frozen: false, clients: [] });
    await act(async () => root.render(<ToolSettings tabs={[]} settings={null} confirm={vi.fn()} state={state} />));
    expect(host.textContent).toContain('重启 Intra');
    expect(host.querySelector('[data-attempt="0"][data-reason="ipc_error"]')).toBeTruthy();
    expect(host.textContent).not.toContain('PRIVATE_PATH');
    await act(async () => button('check-connection').click());
    expect(host.querySelector('[data-online="true"][data-paired="0"]')).toBeTruthy();
    expect(host.textContent).toContain('尚未配对');
  });

  it('preserves a manual probe when initial unfrozen state arrives during startup', async () => {
    let release!: (value: AgentConnectionCheck) => void;
    checkConnection.mockResolvedValueOnce({ hostOnline: true, frozen: false, clients: [] })
      .mockReturnValueOnce(new Promise((done) => { release = done; }));
    const render = (next: AccessControlStateView) => act(async () => {
      root.render(<ToolSettings tabs={[]} settings={null} confirm={vi.fn()} state={next} />);
    });
    await render(state);
    await act(async () => button('check-connection').click());
    await render({ ...state, frozen: false });
    expect(checkConnection).toHaveBeenCalledTimes(2);
    await act(async () => release({ hostOnline: false, frozen: false, reason: 'socket_timeout', clients: [] }));
    expect(host.querySelector('[data-attempt="1"][data-reason="socket_timeout"]')).toBeTruthy();
    expect(host.textContent).toContain('超时');
    expect(button('check-connection').disabled).toBe(false);
  });

  it('ends a stuck recheck, accepts a new attempt and ignores a late reply', async () => {
    vi.useFakeTimers();
    const online = { hostOnline: true, frozen: false, clients: [] };
    let release!: (value: AgentConnectionCheck) => void;
    checkConnection.mockResolvedValueOnce(online)
      .mockReturnValueOnce(new Promise((done) => { release = done; }))
      .mockResolvedValueOnce(online);
    const run = () => act(async () => button('check-connection').click());
    await act(async () => root.render(<ToolSettings tabs={[]} settings={null} confirm={vi.fn()} state={state} />));
    await run();
    expect(button('check-connection').disabled).toBe(true);
    expect(host.querySelector('[data-online="true"]')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(button('check-connection').disabled).toBe(false);
    expect(host.querySelector('[data-attempt="1"][data-reason="ipc_timeout"]')).toBeTruthy();
    expect(host.textContent).toContain('超时');
    await run();
    await act(async () => release({ ...online, hostOnline: false }));
    expect(host.querySelector('[data-attempt="2"][data-online="true"]')).toBeTruthy();
    expect(checkConnection).toHaveBeenCalledTimes(3);
  });

  it('keeps a newer grant when an older check resolves late and separates pairing from activity', async () => {
    let resolve!: (result: AgentConnectionCheck) => void;
    checkConnection.mockReturnValueOnce(new Promise((done) => { resolve = done; }))
      .mockResolvedValueOnce({ hostOnline: true, frozen: true, clients: [
        { clientId: 'one', toolCount: 10, pageContent: false },
      ] });
    const render = (next: AccessControlStateView) => act(async () => {
      root.render(<ToolSettings tabs={[]} settings={null} confirm={vi.fn()} state={next} />);
    });
    await render(state);
    const paired: AccessControlStateView = { ...state, frozen: true, pairedClients: [
      { label: 'Cursor', clientId: 'one', scopes: ['read_airlock', 'browser_actions'], tokenPreview: 'PRIVATE', pairedAt: '' },
    ] };
    await render(paired);
    await act(async () => resolve({ hostOnline: false, frozen: false, clients: [] }));
    expect(host.querySelector('[data-online="true"][data-paired="1"]')).toBeTruthy();
    expect(host.querySelector('[data-tools="10"][data-page-content="false"]')).toBeTruthy();
    expect(host.textContent).toContain('已冻结');
    expect(host.textContent).toContain('未绑定页面');
    expect(host.textContent).toContain('尚无已认证调用');
    expect(host.textContent).not.toContain('PRIVATE');
    await render({ ...paired, pairedClients: [{ ...paired.pairedClients[0], lastSeenAt: '2025-05-01T00:00:00Z' }] });
    expect(host.textContent).toContain('最近调用 2025');
    checkConnection.mockResolvedValueOnce({ hostOnline: true, frozen: true, clients: [
      { clientId: 'one', toolCount: 10, pageContent: false, lastSeenAt: '2026-05-01T00:00:00Z' },
    ] });
    await act(async () => button('check-connection').click());
    expect(host.textContent).toContain('最近调用 2026');
  });
});
