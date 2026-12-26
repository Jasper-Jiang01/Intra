// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsModal, type SettingsModalProps, type SettingsTab } from './SettingsModal';

const settings = {
  mode: 'byok', baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-4o-mini', hasApiKey: true,
  pairClaudeCmd: 'pair claude', pairCursorCmd: 'pair cursor', ipcSocketPath: '',
} as const;

describe('Settings dialog', () => {
  let root: Root;
  let host: HTMLDivElement;
  const update = vi.fn().mockResolvedValue(settings);
  const testConnection = vi.fn();
  const updateClientScopes = vi.fn().mockResolvedValue({ clientId: 'client' });
  const revokeClient = vi.fn().mockResolvedValue(true);
  const clearLocalRecords = vi.fn().mockResolvedValue(undefined);
  const locateEvidence = vi.fn().mockResolvedValue({ located: false, stale: true, message: 'Expired' });
  const onClose = vi.fn();
  const onSaved = vi.fn();
  const onRunDemo = vi.fn();

  function render(initialTab: SettingsTab = 'general') {
    const props: SettingsModalProps = {
      initialTab, settings, onSaved, onClose, onRunDemo, tabs: [],
      updateInfo: null, checkingUpdate: false, onCheckUpdate: vi.fn(), onOpenUpdateDownload: vi.fn(),
      onOpenAirlockSidebar: vi.fn(), onReviewPending: vi.fn(),
      accessControl: {
        pairedClients: [{ clientId: 'client', label: 'Cursor', pairedAt: '', scopes: ['read_airlock'], tokenPreview: 'masked' }],
        deliveryAudits: [{
          id: 'audit', requestId: 'request', principalId: 'client', clientLabel: 'Cursor',
          decision: 'pairing_approved', timestamp: '2026-01-01', sourceAnchorRef: '', fieldCategories: [],
        }, {
          id: 'delivery', requestId: 'read', principalId: 'client', clientLabel: 'Cursor',
          decision: 'delivered_once', timestamp: '2026-01-01', sourceAnchorRef: 'E1-abc_d-1234567890', fieldCategories: ['Type'],
        }],
        pendingPairings: [], waitingRequests: [], lockedRequests: [], activePreview: null,
        pairClaudeCmd: '', pairCursorCmd: '',
      },
    };
    act(() => root.render(<SettingsModal {...props} />));
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('intra', {
      settings: { update, testConnection },
      accessControl: { updateClientScopes, revokeClient, clearLocalRecords, locateEvidence },
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  async function click(text: string) {
    const dialog = host.querySelector('.settings-confirm') ?? host;
    const button = [...dialog.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
    if (!button) throw new Error('Missing button ' + text);
    await act(async () => button.click());
  }

  function fill(selector: string, value: string) {
    const input = host.querySelector<HTMLInputElement>(selector)!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  it('keeps drafts across sections, protects dismissal and applies only an explicit save', async () => {
    render();
    await click('对话模型');
    fill('input[placeholder="gpt-4o-mini"]', 'my-model');
    await click('通用');
    expect(host.textContent).toContain('GPT-4o mini');
    expect(host.textContent).not.toContain('my-model');
    act(() => { host.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true })); });
    expect(host.querySelector('.settings-confirm')).toBeTruthy();
    await click('取消');
    expect(onClose).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    await click('模型与 API');
    await click('保存并应用');
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ modelId: 'my-model', apiKey: undefined }));
    expect(onSaved).toHaveBeenCalledWith(settings);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('clears typed keys and ignores a stale connection response after changing the endpoint', async () => {
    render('model');
    let complete!: () => void;
    testConnection.mockReturnValueOnce(new Promise((resolve) => {
      complete = () => resolve({ ok: true, message: 'previous endpoint', latencyMs: 12 });
    }));
    fill('input[type=password]', 'test-value');
    await click('测试连接');
    expect(testConnection).toHaveBeenCalledOnce();
    fill('input[placeholder="https://api.openai.com/v1"]', 'https://other.example/v1');
    await act(async () => complete());
    const key = host.querySelector<HTMLInputElement>('input[type=password]')!;
    expect(key.value).toBe('');
    expect(key.placeholder).not.toContain('已保存');
    expect(host.textContent).not.toContain('previous endpoint');
    expect(update).not.toHaveBeenCalled();
  });

  it('requires confirmation before expanding access, revoking a tool or clearing records', async () => {
    render('tools');
    act(() => host.querySelector('summary')!.click());
    await click('网页操作与正文读取');
    expect(host.querySelector('.settings-confirm')?.textContent).toContain('6,000');
    expect(updateClientScopes).not.toHaveBeenCalled();
    await click('确认更改');
    expect(updateClientScopes).toHaveBeenCalledWith('client', ['read_airlock', 'browser_actions', 'page_content']);
    await click('解除配对');
    await click('取消');
    expect(revokeClient).not.toHaveBeenCalled();
    await click('安全记录');
    await click('清空记录');
    expect(clearLocalRecords).not.toHaveBeenCalled();
    await click('清空记录');
    expect(clearLocalRecords).toHaveBeenCalledOnce();
  });

  it('warns before a demo would replace the current conversation', async () => {
    render('demos');
    await click('开始演示');
    expect(host.querySelector('.settings-confirm')?.textContent).toContain('清空当前对话');
    await click('取消');
    expect(onRunDemo).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows a compact audit label but locates the exact full evidence ID', async () => {
    render('audit');
    await click('回查 E1·abc_d');
    expect(locateEvidence).toHaveBeenCalledWith('E1-abc_d-1234567890');
  });
});
