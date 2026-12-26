import React, { useEffect, useState } from 'react';
import { Check, KeyRound, RefreshCw, ShieldAlert, ShieldCheck, SlidersHorizontal, Square } from 'lucide-react';
import type { RedactionDiffEntry } from '@intra/browser-engine';
import type { CandidatePreviewView, ClientScope } from '@intra/runtime';
import type { AccessControlStateView, BrowserTabInfo } from '../../shared/ipc-types.ts';
import { DEMO_CLIENT_ID } from '../../shared/ipc-types.ts';
import { TabAssignmentSelect } from './TabAssignmentSelect';
import { ChatIcon } from './ui/chat-icon';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toaster';
import { useI18n } from '@/i18n/index.tsx';
import { evidenceLabel } from '@/lib/evidence';

export interface ApprovalPreviewDrawerProps {
  state: AccessControlStateView;
  tabs: BrowserTabInfo[];
  activeTabId: string | null;
  onBack?: () => void;
  onRejected?: (id: string, client: string, fields?: number) => void;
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

function formatLocalizedAfter(entry: RedactionDiffEntry, hiddenToken: string): string {
  return entry.after.replace(REDACTED_TOKEN_RE, hiddenToken);
}

function getSpaceDisplayLabel(
  partition: string | undefined,
  t: ReturnType<typeof useI18n>['t'],
): string {
  if (partition === 'persist:intra-prod') return t('spaces.prod.label');
  if (partition === 'persist:intra-staging') return t('spaces.staging.label');
  return t('spaces.browsing.label');
}

/**
 * Section 3.3 Approval Preview Card & Explicit Client Pairing Confirmation.
 * Always expands 100% of actual sanitized payload fields before "仅允许本次" (`approveOnce`).
 */
export const ApprovalPreviewDrawer: React.FC<ApprovalPreviewDrawerProps> = ({
  state,
  tabs,
  activeTabId,
  onBack,
  onRejected,
}) => {
  const [advanced, setAdvanced] = useState(false);
  const [editingFields, setEditingFields] = useState(false);
  const [livePreview, setLivePreview] = useState<CandidatePreviewView | null>(state.activePreview);
  const [busy, setBusy] = useState(false);
  const [pairTabs, setPairTabs] = useState<Record<string, string>>({});
  const [allowActionsByPairing, setAllowActionsByPairing] = useState<Record<string, boolean>>({});
  const [allowContentByPairing, setAllowContentByPairing] = useState<Record<string, boolean>>({});
  const { locale, t } = useI18n();

  const currentReq = state.waitingRequests[0];
  const canApprove = !!(currentReq && !state.frozen && !currentReq.loginPaused &&
    livePreview && livePreview.requestId === currentReq.requestId && livePreview.previewHash &&
    livePreview.payload?.fieldItems.length && !livePreview.stale && !livePreview.extractionError &&
    !livePreview.policyBlocked && !livePreview.authWallDetected);
  const isDemo = currentReq?.principalId === DEMO_CLIENT_ID;
  const realTabs = tabs.filter((t) => !t.isNewTab);
  const selectedTab = realTabs.find(
    (tab) => tab.id === (livePreview?.tabId ?? activeTabId ?? realTabs[0]?.id),
  );
  const needsLoginAction = Boolean(
    currentReq &&
      !currentReq.loginPaused &&
      (livePreview?.authWallDetected ||
        livePreview?.extractionError?.code === 'AUTH_WALL_PAUSED' ||
        currentReq.handoffReason === 'need_login'),
  );
  const redactedCount = livePreview?.payload
    ? countRedactedTokens(livePreview.payload.fieldItems)
    : 0;
  const redactionDiffs = livePreview?.redactionDiffs ?? [];
  const contextLines = livePreview?.payload
    ? livePreview.payload.fieldItems
        .filter((f) => {
          const val = f.value.trim();
          return (
            val.length > 0 &&
            val.length <= 72 &&
            !val.includes('\n') &&
            !val.includes('[REDACTED')
          );
        })
        .slice(0, 3)
        .map((f) => `${f.label}: ${f.value.trim()}`)
    : [];

  useEffect(() => {
    setLivePreview(state.activePreview);
  }, [state.activePreview]);

  // Broadcasts replace the request and tabs arrays while extraction is in flight.
  // Cancel only when the actual request, document or user choice changes.
  const activeRealTab = realTabs.find((tab) => tab.id === activeTabId);
  const initialRequest = currentReq && !currentReq.loginPaused && !busy &&
    livePreview?.requestId !== currentReq.requestId && state.activePreview?.requestId !== currentReq.requestId
    ? currentReq.requestId : undefined;
  const initialTab = !activeRealTab?.isLoading ? activeRealTab?.id : undefined;
  useEffect(() => {
    if (!initialRequest || !initialTab) return;
    let mounted = true;
    void window.intra.accessControl
      .preparePreview(initialRequest, initialTab, 'initial')
      .then((next) => {
        if (mounted && next.extractionError?.code !== 'CANCELLED') setLivePreview(next);
      })
      .catch(() => { /* A closed or revoked source has no approvable preview. */ });
    return () => { mounted = false; };
  }, [initialRequest, initialTab, activeRealTab?.documentVersion]);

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
        toast(t('approval.minOneFieldToast'));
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
    if (!canApprove || busy || !currentReq || !livePreview?.previewHash) return;
    setBusy(true);
    try {
      const res = await window.intra.accessControl.approveOnce(
        currentReq.requestId,
        livePreview.previewHash,
      );
      if (!res.ok) {
        if (res.preview) setLivePreview(res.preview);
        if (res.reason === 'DEMO_DELIVERY_FAILED') toast.error(t('approval.demoFailed'));
        else toast(t('approval.staleApproveToast'));
        return;
      }
      if (livePreview.tabId) {
        void window.intra.tabs.setAirlockOverlay(livePreview.tabId, 'clear');
      }
      setEditingFields(false);
      toast.success(
        t(res.simulatedRead ? 'approval.demoConsumed' : 'approval.approvedLockedToast', {
          evidenceId: evidenceLabel(livePreview.payload?.evidenceId),
        }),
      );
    } finally {
      setBusy(false);
    }
  };

  const handleReject = async () => {
    if (!currentReq) return;
    if (livePreview?.tabId) {
      void window.intra.tabs.setAirlockOverlay(livePreview.tabId, 'clear');
    }
    const rejected = await window.intra.accessControl.rejectOrStop(currentReq.requestId, 'rejected');
    if (!rejected) return;
    onRejected?.(currentReq.requestId, currentReq.clientLabel, livePreview?.payload?.fieldItems.length);
    setEditingFields(false);
    toast(t('approval.rejectedToast'));
  };

  // Fast 3-second keyboard approval shortcuts (`⌘↩` approve once, `Esc` reject)
  useEffect(() => {
    if (!currentReq || onBack) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (busy) return;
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
  }, [currentReq, livePreview, busy, onBack, canApprove]);

  if (
    state.pendingPairings.length === 0 &&
    (state.lockedRequests?.length ?? 0) === 0 &&
    !currentReq
  ) {
    return null;
  }

  // Keep the full review controls for warnings, sign-in, source changes and field editing.
  const en = locale === 'en';
  if (onBack && currentReq && !advanced && livePreview?.requestId === currentReq.requestId) {
    if (livePreview.stale) return (
      <section className="chat-box" role="alert">
        <h3><ChatIcon name="Refresh" />{en ? 'Page changed' : '页面已更新'}</h3>
        <p>{livePreview.staleReason || t('approval.staleDefaultReason')}</p>
        <div className="chat-buttons">
          <button disabled={busy} onClick={handleReject}>{en ? 'Reject' : '拒绝读取'}</button>
          <button disabled={busy} onClick={() => handleRefreshPreview(livePreview.tabId)}>
            {en ? 'Review again' : '重新查看页面'}
          </button>
        </div>
        <button className="chat-link" onClick={onBack}>{en ? 'Back to request' : '返回申请详情'}</button>
      </section>
    );
    const payload = livePreview.payload;
    if (canApprove && payload && !payload.promptInjectionFlagged && !livePreview.suspiciousSpans?.length &&
      !needsLoginAction && selectedTab && !payload.missingFields.length) return (
      <section className="chat-box chat-review">
        <h3><ChatIcon name="Verified" />{en ? 'Review before sending' : '核对发送内容'}
          <small>{payload.fieldItems.length}{en ? ' fields' : ' 个字段'}</small>
        </h3>
        <p>{isDemo ? t('approval.demoBody') : en ? 'Send once to ' + currentReq.clientLabel : '发送给 ' + currentReq.clientLabel + ' · 仅本次有效'}</p>
        <p>{selectedTab.title} · {getSpaceDisplayLabel(selectedTab.partition, t)}</p>
        <dl>{payload.fieldItems.map(f => <React.Fragment key={f.key}>
          <dt>{f.label}</dt><dd>{renderSanitizedTextWithPills(f.value)}</dd>
        </React.Fragment>)}</dl>
        <p className="chat-mask"><ChatIcon name="Mask" />{payload.excludedCategories.length
          ? (en ? 'Excluded: ' : '已排除 ') + payload.excludedCategories.join(en ? ', ' : '、')
          : en ? 'Only the fields above are included' : '仅包含以上字段'}</p>
        <div className="chat-buttons">
          <button disabled={busy} onClick={handleReject}>{en ? 'Reject' : '拒绝'}</button>
          <button data-action="approve-once" disabled={busy} onClick={handleApproveOnce}>
            {isDemo ? (en ? 'Confirm demo' : '确认本次演示') : en ? 'Send once' : '同意本次发送'}
          </button>
        </div>
        <div className="chat-between">
          <button className="chat-link" onClick={onBack}>{en ? 'Back to request' : '返回申请详情'}</button>
          <button className="chat-link" onClick={() => setAdvanced(true)}>{t('approval.editFields')}</button>
        </div>
      </section>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {onBack && <button className="chat-link" onClick={onBack}>{en ? 'Back to request' : '返回申请详情'}</button>}
      {/* 1. Explicit First-Connection Client Pairing Prompt (`T13`) */}
      {state.pendingPairings.map((pair) => (
        <div
          key={pair.pairingId}
          style={{
            padding: 14,
            borderRadius: 12,
            border: 'none',
            background: 'var(--surface-elevated, #ffffff)',
            boxShadow: '0 0 0 0.5px rgba(9, 9, 11, 0.09), 0 8px 24px -10px rgba(9, 9, 11, 0.1)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 13, fontWeight: 700 }}>
              {t('approval.pairTitle', { label: pair.requestedLabel })}
            </span>
            <Badge>{t('approval.pairFirstBadge')}</Badge>
          </div>
          <div className="muted" style={{ fontSize: 12, lineHeight: 1.5 }}>
            {t('approval.pairDesc')}
          </div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              padding: '7px 10px',
              borderRadius: 8,
              background: 'rgba(16, 185, 129, 0.08)',
              border: '1px solid rgba(16, 185, 129, 0.28)',
              fontSize: 11.5,
            }}
          >
            <span style={{ fontWeight: 600, color: '#065f46' }}>{t('perm.readAirlock')}</span>
            <code
              className="muted"
              style={{ fontSize: 10.5, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}
            >
              read_airlock
            </code>
          </div>
          <label
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: 8,
              padding: '8px 10px',
              borderRadius: 8,
              background: 'rgba(9, 9, 11, 0.03)',
              border: '1px solid rgba(9, 9, 11, 0.08)',
              fontSize: 11.5,
              lineHeight: 1.45,
              cursor: 'pointer',
            }}
          >
            <input
              type="checkbox"
              checked={Boolean(allowActionsByPairing[pair.pairingId])}
              onChange={(e) => {
                const enabled = e.target.checked;
                setAllowActionsByPairing((prev) => ({ ...prev, [pair.pairingId]: enabled }));
                if (!enabled) {
                  setAllowContentByPairing((prev) => ({ ...prev, [pair.pairingId]: false }));
                  setPairTabs((prev) => ({ ...prev, [pair.pairingId]: '' }));
                }
              }}
              style={{ marginTop: 2 }}
            />
            <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ fontWeight: 600 }}>{t('approval.pairScopeActionsLabel')}</span>
              <span className="muted" style={{ fontSize: 11 }}>
                {t('approval.pairScopeReadOnlyHint')}
              </span>
            </span>
          </label>
          {allowActionsByPairing[pair.pairingId] && (
            <>
              <TabAssignmentSelect
                tabs={tabs}
                clients={state.pairedClients}
                value={pairTabs[pair.pairingId]}
                onChange={(id) => setPairTabs((prev) => ({ ...prev, [pair.pairingId]: id }))}
              />
              <span className="muted" style={{ fontSize: 11 }}>{t('access.tabHint')}</span>
            </>
          )}
          {allowActionsByPairing[pair.pairingId] && (
            <label
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 8,
                padding: '8px 10px',
                borderRadius: 8,
                background: 'rgba(245, 158, 11, 0.07)',
                border: '1px solid rgba(245, 158, 11, 0.3)',
                fontSize: 11.5,
                lineHeight: 1.45,
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={Boolean(allowContentByPairing[pair.pairingId])}
                onChange={(e) =>
                  setAllowContentByPairing((prev) => ({
                    ...prev,
                    [pair.pairingId]: e.target.checked,
                  }))
                }
                style={{ marginTop: 2 }}
              />
              <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span style={{ fontWeight: 600 }}>{t('approval.pairScopeContentLabel')}</span>
                <span className="muted" style={{ fontSize: 11 }}>
                  {t('approval.pairScopeContentHint')}
                </span>
              </span>
            </label>
          )}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setAllowActionsByPairing((prev) => {
                  const next = { ...prev };
                  delete next[pair.pairingId];
                  return next;
                });
                void window.intra.accessControl.confirmPairing(pair.pairingId, false);
              }}
            >
              {t('common.reject')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={async () => {
                const allowActions = Boolean(allowActionsByPairing[pair.pairingId]);
                const allowContent = allowActions && Boolean(allowContentByPairing[pair.pairingId]);
                const scopes: ClientScope[] = allowActions
                  ? allowContent
                    ? ['read_airlock', 'browser_actions', 'page_content']
                    : ['read_airlock', 'browser_actions']
                  : ['read_airlock'];
                setAllowActionsByPairing((prev) => {
                  const next = { ...prev };
                  delete next[pair.pairingId];
                  return next;
                });
                setAllowContentByPairing((prev) => {
                  const next = { ...prev };
                  delete next[pair.pairingId];
                  return next;
                });
                const tabId = allowActions ? pairTabs[pair.pairingId] : undefined;
                const res = await window.intra.accessControl
                  .confirmPairing(pair.pairingId, true, scopes, tabId)
                  .catch(() => null);
                if (res?.approved && tabId && !res.tabAssigned) {
                  toast.error(t('access.pairedUnassigned'));
                } else if (res?.approved) {
                  toast.success(t('approval.pairConnectedToast', { label: pair.requestedLabel }));
                } else {
                  toast.error(t('approval.pairFailedToast', { label: pair.requestedLabel }));
                }
              }}
            >
              {t('approval.pairAllow')}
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
            borderRadius: 10,
            border: 'none',
            boxShadow: 'inset 0 0 0 0.5px rgba(16, 185, 129, 0.35)',
            background: 'rgba(16, 185, 129, 0.07)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            fontSize: 12,
          }}
        >
          <div>
            <strong title={locked.evidenceId}>{t('approval.lockedTitle', { evidenceId: evidenceLabel(locked.evidenceId) })}</strong> ·{' '}
            {t('approval.lockedWaiting', { client: locked.clientLabel })}
          </div>
          <Button
            size="sm"
            variant="secondary"
            onClick={async () => {
              await window.intra.accessControl.rejectOrStop(locked.requestId, 'cancelled');
              toast(t('approval.lockedRevokedToast'));
            }}
          >
            <Square size={11} />
            <span>{t('common.revoke')}</span>
          </Button>
        </div>
      ))}

      {/* 2. Section 3.3 Full-Content Single-Use Approval Preview */}
      {currentReq && (
        <div
          style={{
            padding: 14,
            borderRadius: 12,
            border: 'none',
            background: 'var(--surface-elevated, #ffffff)',
            boxShadow: '0 0 0 0.5px rgba(9, 9, 11, 0.1), 0 10px 28px -10px rgba(9, 9, 11, 0.12)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 13.5, fontWeight: 700, letterSpacing: '-0.01em' }}>
                {t('approval.requestTitle', { client: currentReq.clientLabel })}
              </span>
              <ShieldAlert size={15} style={{ color: '#18181b', flexShrink: 0 }} />
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span className="muted" style={{ fontSize: 11.5 }}>
                {t('approval.requestMeta')}
              </span>
              {needsLoginAction && (
                <button
                  type="button"
                  title={t('perm.humanTakeover')}
                  aria-label={t('perm.humanTakeover')}
                  onClick={async () => {
                    await window.intra.accessControl.pauseForLogin(currentReq.requestId);
                    setLivePreview(null);
                    toast(t('approval.loginPausedToast'));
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
                  <span>{t('approval.iWillLogin')}</span>
                </button>
              )}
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
                {t('approval.openSampleError')}
              </Button>
            ) : (
              <>
                <select
                  aria-label={t('approval.selectTabAria')}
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

          {/* 5-Question Decision Summary Card */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              padding: '9px 11px',
              borderRadius: 9,
              background: 'rgba(15, 23, 42, 0.035)',
              border: '1px solid rgba(15, 23, 42, 0.07)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '2px 7px',
                  borderRadius: 999,
                  background: 'rgba(16, 185, 129, 0.12)',
                  color: '#065f46',
                  fontSize: 10.5,
                  fontWeight: 600,
                }}
              >
                <ShieldCheck size={11} />
                <span>{t('perm.readAirlock')}</span>
              </span>
            </div>

            <div
              style={{
                fontSize: 11.5,
                display: 'grid',
                gridTemplateColumns: '86px 1fr',
                columnGap: 8,
                rowGap: 5,
                lineHeight: 1.45,
              }}
            >
              <span className="muted">{t('approval.qWho')}</span>
              <span style={{ fontWeight: 600 }}>
                {isDemo ? currentReq.clientLabel : t('approval.qWhoPaired', { client: currentReq.clientLabel })}
              </span>

              <span className="muted">{t('approval.qWhy')}</span>
              <span>{currentReq.purpose}</span>

              <span className="muted">{t('approval.qPage')}</span>
              <span style={{ fontWeight: 600, wordBreak: 'break-word' }}>
                {getSpaceDisplayLabel(selectedTab?.partition, t)} ·{' '}
                {livePreview?.anchor?.recordId || selectedTab?.title || t('approval.sourcePlaceholder')}
              </span>

              <span className="muted">{t('approval.qPayload')}</span>
              <span>
                {livePreview?.payload
                  ? t('approval.qPayloadValue', { count: livePreview.payload.fieldItems.length })
                  : t('approval.sourcePlaceholder')}
              </span>

              <span className="muted">{t('approval.qDuration')}</span>
              <span style={{ fontWeight: 600, color: '#0f766e' }}>
                {t('approval.qDurationValue')}
              </span>
            </div>

            <details style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              <summary style={{ cursor: 'pointer', userSelect: 'none' }}>
                {t('approval.techDetailsSummary')}
              </summary>
              <div
                style={{
                  marginTop: 5,
                  paddingTop: 5,
                  borderTop: '1px dashed var(--border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  fontSize: 10.5,
                }}
              >
                <span>
                  {t('approval.techScopeLabel')}: read_airlock
                </span>
                {livePreview?.profileId && <span>profile: {livePreview.profileId}</span>}
                {livePreview?.payload?.evidenceId && (
                  <span>evidenceId: {livePreview.payload.evidenceId}</span>
                )}
                {livePreview?.previewHash && <span>previewHash: {livePreview.previewHash}</span>}
              </div>
            </details>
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
                <strong>{t('approval.loginPausedHeading')}</strong>
                {t('approval.loginPausedBody')}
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
                    {t('approval.loginDoneRefresh')}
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
                    ? t('approval.errPolicyHeading')
                    : livePreview.extractionError.code === 'MISSING_IDENTITY_ANCHOR'
                      ? t('approval.errNoTemplateHeading')
                      : t('approval.errPausedHeading')}
                </strong>
                {livePreview.extractionError.code === 'MISSING_IDENTITY_ANCHOR' &&
                !livePreview.policyBlocked
                  ? t('approval.errNoTemplateBody')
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
                      {t('approval.extractSelection')}
                    </Button>
                    <Button
                      size="sm"
                      data-action="extract-landmark"
                      variant="secondary"
                      disabled={busy}
                      onClick={() =>
                        void handleRefreshPreview(
                          livePreview.tabId || activeTabId || realTabs[0]!.id,
                          'landmark',
                        )
                      }
                    >
                      {t('approval.extractLandmark')}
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
                <strong>{t('approval.staleHeading')}</strong>
                {livePreview.staleReason ?? t('approval.staleDefaultReason')}
              </span>
              <div>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void handleRefreshPreview(livePreview.tabId)}
                >
                  {t('approval.regeneratePreview')}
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
              <strong>{t('approval.suspiciousHeading')}</strong>
              {livePreview.suspiciousSpans
                .map(
                  (s) =>
                    `${s.fieldLabel} (${s.maskedPreview}${s.entropy !== undefined ? `, ${t('approval.suspiciousEntropy', { entropy: s.entropy })}` : ''})`,
                )
                .join(locale === 'en' ? ', ' : '、')}
              {t('approval.suspiciousTail')}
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
              <strong>{t('approval.injectionHeading')}</strong>
              {t('approval.injectionBody')}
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
                  <span>{t('approval.redactedCount', { count: redactedCount })}</span>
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
                    {t('approval.previewTitle', { client: currentReq.clientLabel })}
                  </span>
                  <button
                    type="button"
                    data-action="edit-fields"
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
                    <span>{editingFields ? t('common.done') : t('approval.editFields')}</span>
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
                              data-action="include-field"
                              checked={checked}
                              onChange={() => void handleToggleField(f.key)}
                              aria-label={t('approval.fieldCheckboxAria', { label: f.label })}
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
                      {t('approval.evidenceIdLabel')}
                    </span>
                    <span style={{ fontWeight: 600 }} title={livePreview.payload.evidenceId}>{evidenceLabel(livePreview.payload.evidenceId)}</span>
                  </div>
                </div>
              </div>

              <div style={{ fontSize: 11.5, lineHeight: 1.5 }}>
                <span className="muted" style={{ fontWeight: 600 }}>
                  {t('approval.excludedLabel')}
                </span>{' '}
                <span>{livePreview.payload.excludedCategories.join(locale === 'en' ? ', ' : '、')}</span>
              </div>

              {/* Masked Redaction Diff View */}
              {redactionDiffs.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <span style={{ fontSize: 12, fontWeight: 700 }}>{t('approval.diffTitle')}</span>
                    <span
                      style={{
                        padding: '1px 7px',
                        borderRadius: 999,
                        background: 'rgba(16, 185, 129, 0.12)',
                        color: '#047857',
                        fontSize: 10.5,
                        fontWeight: 600,
                      }}
                    >
                      {t('approval.diffProtectedBadge', { count: redactionDiffs.length })}
                    </span>
                  </div>

                  <div
                    style={{
                      border: '1px solid var(--border)',
                      borderRadius: 9,
                      background: 'rgba(15, 23, 42, 0.025)',
                      maxHeight: 330,
                      overflowY: 'auto',
                      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                      fontSize: 11,
                      lineHeight: 1.55,
                      padding: '6px 0',
                    }}
                  >
                    {contextLines.map((line, idx) => (
                      <div
                        key={`ctx_${idx}`}
                        style={{
                          padding: '1px 10px',
                          color: 'var(--text-secondary)',
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-word',
                        }}
                      >
                        {'  '}
                        {line}
                      </div>
                    ))}
                    {redactionDiffs.map((entry) => (
                      <div key={entry.id} style={{ marginTop: 4 }}>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'flex-start',
                            justifyContent: 'space-between',
                            gap: 8,
                            padding: '1px 10px',
                            background: 'rgba(239, 68, 68, 0.09)',
                            color: '#991b1b',
                            wordBreak: 'break-word',
                          }}
                        >
                          <span>- {entry.maskedBefore}</span>
                          <span
                            style={{
                              flexShrink: 0,
                              fontSize: 9.5,
                              opacity: 0.75,
                              fontFamily: 'inherit',
                            }}
                          >
                            {entry.source === 'inline_value'
                              ? t('approval.diffInlineTag')
                              : t('approval.diffZoneTag')}
                          </span>
                        </div>
                        <div
                          style={{
                            padding: '1px 10px',
                            background: 'rgba(16, 185, 129, 0.1)',
                            color: '#065f46',
                            wordBreak: 'break-word',
                          }}
                        >
                          + {formatLocalizedAfter(entry, t('approval.diffHiddenToken'))}
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="muted" style={{ fontSize: 10.5, lineHeight: 1.4 }}>
                    {t('approval.diffMaskFootnote')}
                  </div>
                </div>
              )}

              {livePreview.payload.missingFields.length > 0 && (
                <div className="muted" style={{ fontSize: 11.5 }}>
                  {t('approval.missingFields', {
                    fields: livePreview.payload.missingFields.join(locale === 'en' ? ', ' : '、'),
                  })}
                </div>
              )}
            </>
          )}

          {/* Show the actual destination before approval. */}
          <div
            style={{
              padding: '8px 10px',
              borderRadius: 9,
              border: '1px solid rgba(2, 132, 199, 0.25)',
              background: 'rgba(2, 132, 199, 0.055)',
              fontSize: 11,
              lineHeight: 1.5,
              display: 'flex',
              flexDirection: 'column',
              gap: 3,
            }}
          >
            <strong style={{ color: '#0369a1', fontSize: 11.5 }}>
              {t(isDemo ? 'approval.demoTitle' : 'approval.destTitle')}
            </strong>
            <span style={{ color: 'var(--text-secondary)' }}>
              {isDemo ? t('approval.demoBody') : t('approval.destExternalBody', { client: currentReq.clientLabel })}
            </span>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button size="sm" variant="secondary" onClick={() => void handleReject()}>
              {t('approval.rejectShortcut')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={busy || !canApprove}
              data-action="approve-once"
              onClick={() => void handleApproveOnce()}
            >
              <Check size={13} />
              <span>{t('approval.approveShortcut')}</span>
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};
