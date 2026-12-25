import React, { useEffect, useState } from 'react';
import { Check, KeyRound, RefreshCw, ShieldAlert, SlidersHorizontal, Square } from 'lucide-react';
import type { CandidatePreviewView } from '@intra/runtime';
import type { AccessControlStateView, BrowserTabInfo } from '../../shared/ipc-types.ts';
import { Badge } from '@/components/ui/badge-clean';
import { Button } from '@/components/ui/button-clean';
import { toast } from '@/components/ui/toaster-clean';

export interface ApprovalPreviewDrawerProps {
  state: AccessControlStateView;
  tabs: BrowserTabInfo[];
  activeTabId: string | null;
}

const REDACTED_TOKEN_RE = /\[REDACTED(?:_[A-Z0-9_]+)?\]/g;

function countRedactedTokens(fields: Array<{ value: string }>): number {
  let count = 0;
  for (const f of fields) {
    const matches = f.value.match(REDACTED_TOKEN_RE);
    if (matches) count += matches.length;
  }
  return count;
}

function renderSanitizedTextWithPills(text: string): React.ReactNode {
  const parts: React.ReactNode[] = [];
  let lastIdx = 0;
  REDACTED_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;
  while ((match = REDACTED_TOKEN_RE.exec(text)) !== null) {
    if (match.index > lastIdx) {
      parts.push(text.slice(lastIdx, match.index));
    }
    keyIdx += 1;
    parts.push(
      <span
        key={`red_${keyIdx}`}
        style={{
          display: 'inline-block',
          background: 'rgba(239, 68, 68, 0.12)',
          color: '#b91c1c',
          border: '1px solid rgba(239, 68, 68, 0.35)',
          borderRadius: 4,
          padding: '0 4px',
          margin: '0 1px',
          fontSize: 10.5,
          fontWeight: 600,
          lineHeight: '15px',
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        }}
      >
        {match[0]}
      </span>,
    );
    lastIdx = match.index + match[0].length;
  }
  if (lastIdx < text.length) {
    parts.push(text.slice(lastIdx));
  }
  return parts.length > 0 ? parts : text;
}

/**
 * Section 3.3 Approval Preview Card & Explicit Client Pairing Confirmation.
 * Always expands 100% of actual sanitized payload fields before "仅允许本次" (`approveOnce`).
 */
export const ApprovalPreviewDrawer: React.FC<ApprovalPreviewDrawerProps> = ({
  state,
  tabs,
  activeTabId,
}) => {
  const [editingFields, setEditingFields] = useState(false);
  const [livePreview, setLivePreview] = useState<CandidatePreviewView | null>(state.activePreview);
  const [busy, setBusy] = useState(false);

  const currentReq = state.waitingRequests[0];
  const realTabs = tabs.filter((t) => !t.isNewTab);
  const redactedCount = livePreview?.payload
    ? countRedactedTokens(livePreview.payload.fieldItems)
    : 0;

  useEffect(() => {
    setLivePreview(state.activePreview);
  }, [state.activePreview]);

  // Live freshness watchdog (`T15` / Sprint 3.1): freezes "仅允许本次" if SPA record/tenant/DOM changes
  useEffect(() => {
    if (!currentReq || !livePreview || livePreview.stale || livePreview.extractionError) {
      return;
    }
    const timer = setInterval(async () => {
      const checked = await window.intra.accessControl.checkFreshness(currentReq.requestId);
      if (checked && checked.stale) {
        setLivePreview(checked);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [currentReq, livePreview]);

  const handleRefreshPreview = async (tabId: string, mode: 'auto' | 'landmark' = 'auto') => {
    if (!currentReq) return;
    setBusy(true);
    try {
      await window.intra.tabs.activate(tabId);
      const next = await window.intra.accessControl.preparePreview(
        currentReq.requestId,
        tabId,
        mode,
      );
      setLivePreview(next);
    } finally {
      setBusy(false);
    }
  };

  const handleToggleField = async (fieldKey: string) => {
    if (!currentReq || !livePreview) return;
    const currentSet = new Set(livePreview.selectedFieldKeys);
    if (currentSet.has(fieldKey)) {
      if (currentSet.size <= 1) {
        toast('至少需保留 1 个交付字段，或直接点击拒绝');
        return;
      }
      currentSet.delete(fieldKey);
    } else {
      currentSet.add(fieldKey);
    }
    const updated = await window.intra.accessControl.updateFields(currentReq.requestId, [
      ...currentSet,
    ]);
    setLivePreview(updated);
  };

  const handleApproveOnce = async () => {
    if (!currentReq || !livePreview || !livePreview.previewHash) return;
    setBusy(true);
    try {
      const res = await window.intra.accessControl.approveOnce(
        currentReq.requestId,
        livePreview.previewHash,
      );
      if (!res.ok) {
        if (res.preview) setLivePreview(res.preview);
        toast('页面记录或内容已发生变化，旧预览已失效，请重新生成预览后再确认');
        return;
      }
      if (livePreview.tabId) {
        void window.intra.tabs.setAirlockOverlay(livePreview.tabId, 'clear');
      }
      setEditingFields(false);
      toast.success(`已锁定本次快照（证据 ${livePreview.payload?.evidenceId ?? 'E1'}），仅允许单次消费`);
    } finally {
      setBusy(false);
    }
  };

  const handleReject = async () => {
    if (!currentReq) return;
    if (livePreview?.tabId) {
      void window.intra.tabs.setAirlockOverlay(livePreview.tabId, 'clear');
    }
    await window.intra.accessControl.rejectOrStop(currentReq.requestId, 'rejected');
    setEditingFields(false);
    toast('已拒绝本次读取请求并清空内存待发快照');
  };

  // Fast 3-second keyboard approval shortcuts (`⌘↩` approve once, `Esc` reject)
  useEffect(() => {
    if (!currentReq) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (busy) return;
      const canApprove = Boolean(
        livePreview?.payload && !livePreview.stale && !livePreview.extractionError,
      );
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && canApprove) {
        e.preventDefault();
        void handleApproveOnce();
        return;
      }
      if (e.key === 'Escape') {
        const tag = (document.activeElement?.tagName || '').toUpperCase();
        if (tag === 'SELECT' || tag === 'INPUT' || tag === 'TEXTAREA') return;
        e.preventDefault();
        void handleReject();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentReq, livePreview, busy]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {/* 1. Explicit First-Connection Client Pairing Prompt (`T13`) */}
      {state.pendingPairings.map((pair) => (
        <div
          key={pair.pairingId}
          style={{
            padding: 13,
            borderRadius: 12,
            border: '1px solid var(--border)',
            background: 'var(--surface-elevated, #ffffff)',
            boxShadow: '0 6px 20px -8px rgba(15, 23, 42, 0.12)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 13, fontWeight: 700 }}>
              {pair.requestedLabel} 请求连接 Intra
            </span>
            <Badge>首次连接</Badge>
          </div>
          <div className="muted" style={{ fontSize: 12, lineHeight: 1.5 }}>
            同意后仅建立连接（可随时断开），不会自动允许它查看任何网页。
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void window.intra.accessControl.confirmPairing(pair.pairingId, false)}
            >
              拒绝
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={async () => {
                const res = await window.intra.accessControl.confirmPairing(pair.pairingId, true);
                if (res.approved) {
                  toast.success(`已连接 ${pair.requestedLabel}`);
                }
              }}
            >
              允许连接
            </Button>
          </div>
        </div>
      ))}

      {/* 1.5 Approved & Locked Requests Awaiting Client Consumption (Early Stop `T18`) */}
      {state.lockedRequests?.map((locked) => (
        <div
          key={locked.requestId}
          style={{
            padding: '10px 12px',
            borderRadius: 11,
            border: '1px solid rgba(16, 185, 129, 0.45)',
            background: 'rgba(16, 185, 129, 0.08)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            fontSize: 12,
          }}
        >
          <div>
            <strong>已同意发送 ({locked.evidenceId ?? 'E1'})</strong> · 等待 {locked.clientLabel} 读取
          </div>
          <Button
            size="sm"
            variant="secondary"
            onClick={async () => {
              await window.intra.accessControl.rejectOrStop(locked.requestId, 'cancelled');
              toast('已撤销本次发送并清除待发内容');
            }}
          >
            <Square size={11} />
            <span>撤销</span>
          </Button>
        </div>
      ))}

      {/* 2. Section 3.3 Full-Content Single-Use Approval Preview */}
      {currentReq && (
        <div
          style={{
            padding: 14,
            borderRadius: 13,
            border: '1.5px solid #0284c7',
            background: 'var(--surface-elevated, #ffffff)',
            boxShadow: '0 10px 28px -10px rgba(2, 132, 199, 0.18)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 13.5, fontWeight: 700 }}>
                {currentReq.clientLabel} 想查看当前页面
              </span>
              <ShieldAlert size={15} style={{ color: '#0284c7', flexShrink: 0 }} />
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span className="muted" style={{ fontSize: 11.5 }}>
                仅本次有效 · 发完即清除
              </span>
              <button
                type="button"
                onClick={async () => {
                  await window.intra.accessControl.pauseForLogin(currentReq.requestId);
                  setLivePreview(null);
                  toast('已暂停读取，请在左侧完成登录后重新确认');
                }}
                style={{
                  border: 'none',
                  background: 'none',
                  color: '#b45309',
                  fontSize: 11.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                }}
              >
                <KeyRound size={11.5} />
                <span>我来登录</span>
              </button>
            </div>
          </div>

          {/* Tab selector / simulator helper */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {realTabs.length === 0 ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={async () => {
                  const tab = await window.intra.tabs.openErrorConsoleSample();
                  setTimeout(() => void handleRefreshPreview(tab.id), 350);
                }}
              >
                打开模拟内部报错页 (E-1842)
              </Button>
            ) : (
              <>
                <select
                  aria-label="选择要提取的标签页"
                  value={livePreview?.tabId ?? activeTabId ?? realTabs[0]?.id ?? ''}
                  onChange={(e) => void handleRefreshPreview(e.target.value)}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    fontSize: 12,
                    padding: '4px 8px',
                    borderRadius: 7,
                    border: '1px solid var(--border)',
                    background: 'transparent',
                  }}
                >
                  {realTabs.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title} ({t.documentVersion})
                    </option>
                  ))}
                </select>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() =>
                    void handleRefreshPreview(
                      livePreview?.tabId ?? activeTabId ?? realTabs[0]!.id,
                    )
                  }
                >
                  <RefreshCw size={12} />
                </Button>
              </>
            )}
          </div>

          {/* Metadata header */}
          <div
            style={{
              fontSize: 12,
              display: 'grid',
              gridTemplateColumns: '48px 1fr',
              rowGap: 4,
              padding: '8px 10px',
              borderRadius: 8,
              background: 'rgba(15, 23, 42, 0.035)',
            }}
          >
            <span className="muted">来源</span>
            <span style={{ fontWeight: 600 }}>
              {livePreview?.payload?.source ?? '请选择并加载目标报错详情页'}
            </span>
            <span className="muted">任务</span>
            <span>{currentReq.purpose}</span>
          </div>

          {/* Login Takeover Paused Notice (Sprint 4.1: no auto-renewal, forces fresh preview) */}
          {currentReq.loginPaused && (
            <div
              style={{
                padding: '9px 10px',
                borderRadius: 8,
                background: 'rgba(245, 158, 11, 0.12)',
                border: '1px solid rgba(245, 158, 11, 0.45)',
                fontSize: 12,
                lineHeight: 1.5,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <span>
                <strong>登录期间已暂停采集：</strong>
                旧快照已清空。请在左侧网页完成企业登录/验证并停留在目标报错页后，点击下方重新提取完整预览（不会自动放行旧授权）。
              </span>
              {realTabs[0] && (
                <div>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      void handleRefreshPreview(activeTabId ?? realTabs[0]!.id)
                    }
                  >
                    已完成登录，重新提取预览
                  </Button>
                </div>
              )}
            </div>
          )}

          {/* Extraction / Auth Wall / Policy / Staleness warnings */}
          {livePreview?.extractionError && (
            <div
              style={{
                padding: '9px 10px',
                borderRadius: 8,
                background: livePreview.policyBlocked
                  ? 'rgba(239, 68, 68, 0.1)'
                  : 'rgba(245, 158, 11, 0.12)',
                border: livePreview.policyBlocked
                  ? '1px solid rgba(239, 68, 68, 0.45)'
                  : '1px solid rgba(245, 158, 11, 0.4)',
                fontSize: 12,
                lineHeight: 1.5,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <span>
                <strong>
                  {livePreview.policyBlocked
                    ? '安全规则已禁止 AI 读取此网页：'
                    : livePreview.extractionError.code === 'MISSING_IDENTITY_ANCHOR'
                      ? '这个网页没有固定格式：'
                      : '已暂停读取：'}
                </strong>
                {livePreview.extractionError.code === 'MISSING_IDENTITY_ANCHOR' &&
                !livePreview.policyBlocked
                  ? '你可以用鼠标选中想给 AI 看的文字，或直接提取正文区。'
                  : livePreview.extractionError.message}
              </span>
              {livePreview.extractionError.code === 'MISSING_IDENTITY_ANCHOR' &&
                !livePreview.policyBlocked &&
                (livePreview.tabId || activeTabId || realTabs[0]) && (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={() =>
                        void handleRefreshPreview(
                          livePreview.tabId || activeTabId || realTabs[0]!.id,
                          'auto',
                        )
                      }
                    >
                      发送我选中的文字
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={() =>
                        void handleRefreshPreview(
                          livePreview.tabId || activeTabId || realTabs[0]!.id,
                          'landmark',
                        )
                      }
                    >
                      自动提取页面正文
                    </Button>
                  </div>
                )}
            </div>
          )}

          {livePreview?.stale && (
            <div
              style={{
                padding: '9px 10px',
                borderRadius: 8,
                background: 'rgba(239, 68, 68, 0.09)',
                border: '1px solid rgba(239, 68, 68, 0.4)',
                fontSize: 12,
                lineHeight: 1.5,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <span>
                <strong>⚠ 旧预览已失效：</strong>
                {livePreview.staleReason ?? '页面内容已变化，请重新生成预览。'}
              </span>
              <div>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void handleRefreshPreview(livePreview.tabId)}
                >
                  重新生成预览
                </Button>
              </div>
            </div>
          )}

          {/* High-entropy suspicious token alert (masked previews only) */}
          {livePreview?.suspiciousSpans && livePreview.suspiciousSpans.length > 0 && (
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 8,
                background: 'rgba(245, 158, 11, 0.14)',
                border: '1px solid rgba(245, 158, 11, 0.5)',
                fontSize: 11.5,
                lineHeight: 1.5,
              }}
            >
              <strong>⚠ 发现疑似密码或密钥：</strong>
              {livePreview.suspiciousSpans
                .map(
                  (s) =>
                    `${s.fieldLabel} (${s.maskedPreview}${s.entropy !== undefined ? `, 熵 ${s.entropy}` : ''})`,
                )
                .join('、')}
              。建议核对后再发，或点「选择内容」取消勾选。
            </div>
          )}

          {/* Prompt injection warning banner */}
          {livePreview?.payload?.promptInjectionFlagged && (
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 8,
                background: 'rgba(239, 68, 68, 0.1)',
                border: '1px solid rgba(239, 68, 68, 0.45)',
                fontSize: 11.5,
                lineHeight: 1.5,
              }}
            >
              <strong>⚠ 页面中夹杂了试图操控 AI 的可疑文字：</strong>
              已自动转为普通文本，不会生效。
            </div>
          )}

          {/* Default-expanded exact delivery payload */}
          {livePreview?.payload && (
            <>
              {redactedCount > 0 && (
                <div
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    alignSelf: 'flex-start',
                    gap: 5,
                    padding: '3px 8px',
                    borderRadius: 999,
                    background: 'rgba(16, 185, 129, 0.12)',
                    border: '1px solid rgba(16, 185, 129, 0.4)',
                    color: '#047857',
                    fontSize: 11,
                    fontWeight: 600,
                  }}
                >
                  <span>✓ 第二遍脱敏已自动拦截 {redactedCount} 处敏感项</span>
                </div>
              )}

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                  }}
                >
                  <span style={{ fontSize: 12, fontWeight: 700 }}>
                    即将发给 {currentReq.clientLabel} 的内容
                  </span>
                  <button
                    type="button"
                    onClick={() => setEditingFields((v) => !v)}
                    style={{
                      border: 'none',
                      background: 'none',
                      color: '#0284c7',
                      fontSize: 11.5,
                      fontWeight: 600,
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                    }}
                  >
                    <SlidersHorizontal size={11.5} />
                    <span>{editingFields ? '完成' : '选择内容'}</span>
                  </button>
                </div>

                <div
                  style={{
                    border: '1px solid var(--border)',
                    borderRadius: 9,
                    padding: '8px 10px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 7,
                    fontSize: 12,
                  }}
                >
                  {(editingFields ? livePreview.availableFields : livePreview.payload.fieldItems).map(
                    (f) => {
                      const checked = livePreview.selectedFieldKeys.includes(f.key);
                      return (
                        <div
                          key={f.key}
                          style={{
                            display: 'grid',
                            gridTemplateColumns: editingFields ? '20px 66px 1fr' : '66px 1fr',
                            columnGap: 8,
                            alignItems: 'start',
                            opacity: checked ? 1 : 0.45,
                          }}
                        >
                          {editingFields && (
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => void handleToggleField(f.key)}
                              aria-label={`勾选字段 ${f.label}`}
                            />
                          )}
                          <span className="muted" style={{ fontWeight: 600 }}>
                            {f.label}
                          </span>
                          <span
                            style={{
                              fontFamily:
                                f.key === 'stackSummary'
                                  ? 'ui-monospace, SFMono-Regular, Menlo, monospace'
                                  : 'inherit',
                              fontSize: f.key === 'stackSummary' ? 11 : 12,
                              whiteSpace: 'pre-wrap',
                              wordBreak: 'break-word',
                            }}
                          >
                            {renderSanitizedTextWithPills(f.value)}
                          </span>
                        </div>
                      );
                    },
                  )}
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '66px 1fr',
                      columnGap: 8,
                      borderTop: '1px dashed var(--border)',
                      paddingTop: 5,
                    }}
                  >
                    <span className="muted" style={{ fontWeight: 600 }}>
                      来源标记
                    </span>
                    <span style={{ fontWeight: 600 }}>{livePreview.payload.evidenceId}</span>
                  </div>
                </div>
              </div>

              <div style={{ fontSize: 11.5, lineHeight: 1.5 }}>
                <span className="muted" style={{ fontWeight: 600 }}>
                  已自动隐藏：
                </span>{' '}
                <span>{livePreview.payload.excludedCategories.join('、')}</span>
              </div>

              {livePreview.payload.missingFields.length > 0 && (
                <div className="muted" style={{ fontSize: 11.5 }}>
                  页面未包含可选字段：{livePreview.payload.missingFields.join('、')}
                </div>
              )}
            </>
          )}

          <div className="muted" style={{ fontSize: 11, lineHeight: 1.45 }}>
            同意后内容将发给 AI 工具处理；之后撤销只能阻止后续查看，无法撤回已发出的内容。
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button size="sm" variant="secondary" onClick={() => void handleReject()}>
              拒绝 (Esc)
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={
                busy ||
                !livePreview?.payload ||
                livePreview.stale ||
                Boolean(livePreview.extractionError)
              }
              onClick={() => void handleApproveOnce()}
            >
              <Check size={13} />
              <span>同意本次发送 (⌘↩)</span>
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};
